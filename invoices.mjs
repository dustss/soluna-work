import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {spawn} from 'node:child_process';
import {createReadStream,lstatSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import {join} from 'node:path';
import {check,InputError,requireThat} from './checks.mjs';
import {stamp,token} from './db.mjs';

const limit=1000,partMax=12*1024**2,interval=600000;
const errors={
  login:'邮箱登录失败，请检查邮箱地址、客户端专用授权码及 IMAP/SMTP 权限。',
  connection:'暂时无法连接腾讯企业邮箱，请稍后重试。',
  storage:'操作未完成，请检查网络、归档目录或剩余空间。',
  smtp:'发件服务器未接受邮件，请核对收件地址或发信限制。',
  worker:'处理未完成，请稍后查看记录。'
};
const address=value=>{
  check(typeof value==='string'&&value.length<=254&&value.split('@')[0].length<=64&&
    /^[a-z0-9_+%-]+(?:\.[a-z0-9_+%-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(value),
    '请填写一个有效的邮箱地址');
  return value;
};

// An operator-created, installation-local grant pins the exact live WeCom
// binding. Do not follow a role, display-name change or future reassignment.
export function ownerAccess(s,wx,pin){
  const live=()=>!!(wx?.identity?.direct&&wx.ready()&&Number.isSafeInteger(pin.person)&&
    s.get('SELECT 1 FROM people p JOIN wx_cutover c ON c.person=p.id JOIN wx_binding b ON b.person=p.id '+
      'AND b.realm=c.realm AND b.member=c.member AND b.version=c.bindingVersion '+
      "WHERE p.active=1 AND p.manager=1 AND c.slot=1 AND c.phase='live' AND p.id=? AND b.realm=? AND b.member=? AND b.version=?",
      pin.person,pin.realm,pin.member,pin.version));
  return {live,can:(person,sid)=>!!(person?.direct&&person.manager===1&&person.id===pin.person&&live()&&
    s.get('SELECT 1 FROM wx_session w JOIN sessions a ON a.digest=w.digest WHERE w.digest=? AND w.member=? AND a.person=? AND a.expires>?',
      sid,pin.member,pin.person,Date.now()))};
}
function vault(path){
  function key(create=false){
    try{return readFileSync(path)}
    catch(e){
      if(!create||e.code!=='ENOENT')throw e;
      const fresh=randomBytes(32);
      writeFileSync(path,fresh,{flag:'wx',mode:0o600});
      return fresh;
    }
  }
  return {
    seal(email,password){
      const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key(true),iv);
      c.setAAD(Buffer.from(email));
      const body=Buffer.concat([c.update(password,'utf8'),c.final()]);
      return Buffer.concat([iv,c.getAuthTag(),body]);
    },
    open({email,sealed}){
      try{
        const c=createDecipheriv('aes-256-gcm',key(),sealed.subarray(0,12));
        c.setAAD(Buffer.from(email));c.setAuthTag(sealed.subarray(12,28));
        return Buffer.concat([c.update(sealed.subarray(28)),c.final()]).toString();
      }catch{throw new InputError('请重新配置邮箱授权码。',409)}
    }
  };
}
function worker(root,job,res){
  const child=spawn('python3',['-I','-B',join(import.meta.dirname,'invoice_mail.py')],{
    cwd:root,env:{PATH:process.env.PATH,LANG:'C.UTF-8'},stdio:['pipe','pipe','ignore'],
    timeout:job.action==='verify'?55000:job.action==='zip'?600000:180000
  });
  child.stdin.on('error',()=>{});
  child.stdin.end(JSON.stringify(job));
  return new Promise((resolve,reject)=>{
    let output='';
    const fail=()=>reject(new InputError(errors.worker,502));
    child.once('error',fail);
    if(res){
      res.once('close',()=>{if(child.exitCode===null)child.kill()});
      child.stdout.pipe(res,{end:false});
    }else child.stdout.setEncoding('utf8').on('data',part=>{output+=part});
    child.once('close',code=>{
      if(code!==0)return fail();
      if(res){res.end();resolve();return}
      try{
        const r=JSON.parse(output);
        if(r.error)reject(new InputError(errors[r.error]||errors.worker,502));else resolve(r);
      }catch{fail()}
    });
  });
}

export function splitMail(items){
  const parts=[];
  let size=0;
  for(const item of items){
    check(item.bytes<=partMax,'单个附件超过 12 MB，请单独下载后发送。');
    if(!parts.length||size+item.bytes>partMax||parts.at(-1).length===30){
      parts.push([]);size=0;
    }
    parts.at(-1).push(item);size+=item.bytes;
  }
  check(parts.length<=40,'邮件超过 40 封，请分批选择。');
  return parts;
}

export function openInvoices(dir,{live,can,initial='',run=worker}){
  const root=join(dir,'invoices'),pdf=join(root,'pdf'),box=vault(join(dir,'invoice.key'));
  mkdirSync(pdf,{recursive:true,mode:0o700});
  const db=new DatabaseSync(join(root,'archive.sqlite'));
  db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;"+
    "CREATE TABLE IF NOT EXISTS inbox(id INTEGER PRIMARY KEY CHECK(id=1),email TEXT,sealed BLOB,enabled INTEGER DEFAULT 0,smtp INTEGER DEFAULT 0,revision INTEGER DEFAULT 0,checked TEXT,note TEXT,failure TEXT);"+
    "INSERT OR IGNORE INTO inbox(id) VALUES(1);"+
    "CREATE TABLE IF NOT EXISTS scanned(box TEXT,uid INTEGER,skipped INTEGER,PRIMARY KEY(box,uid));"+
    "CREATE TABLE IF NOT EXISTS pdfs(id INTEGER PRIMARY KEY,received TEXT NOT NULL,sender TEXT,name TEXT,bytes INTEGER,sha TEXT UNIQUE,account TEXT);"+
    "CREATE INDEX IF NOT EXISTS received ON pdfs(received DESC,id DESC);"+
    "CREATE TABLE IF NOT EXISTS deliveries(id INTEGER PRIMARY KEY,at TEXT,recipient TEXT,ids TEXT,parts INTEGER,count INTEGER,done INTEGER DEFAULT 0,sent INTEGER DEFAULT 0,status TEXT);"+
    "UPDATE deliveries SET status='unknown' WHERE status='sending'");
  const query=sql=>db.prepare(sql);
  const config=()=>query('SELECT * FROM inbox').get();
  const auth=c=>({address:c.email,secret:box.open(c)});
  const pending=new Map();
  let collecting=false,updating=false,sending=false,next=0,timer;
  const allowed=()=>{try{return live()}catch{return false}};
  const safeError=e=>e instanceof InputError?e.message:errors.worker;
  async function collect(){
    if(collecting||updating||!allowed())return;
    const c=config();
    if(!c.enabled)return;
    collecting=true;
    let added=0,duplicates=0,skipped=0,count=0;
    try{
      let left;
      do{
        const batch=await run(root,{action:'sync',...auth(c)});
        added+=batch.added;duplicates+=batch.duplicates;skipped+=batch.skipped;count+=batch.count;left=batch.left;
        const note='检查 '+count+' 封，新增 '+added+' 份，重复 '+duplicates+' 份'+
          (skipped?'，超限或异常 '+skipped+' 项':'')+(left?'，剩余 '+left+' 封':'');
        query('UPDATE inbox SET checked=?,note=?,failure=NULL WHERE id=1').run(stamp(),note);
      }while(left&&allowed()&&config().enabled);
    }catch(e){
      query('UPDATE inbox SET checked=?,failure=? WHERE id=1').run(stamp(),safeError(e));
    }finally{collecting=false;next=Date.now()+interval}
  }
  const kick=()=>collect().catch(()=>{next=Date.now()+interval;console.error('Invoice sync unavailable')});
  function start(){
    if(timer)return;
    timer=setInterval(()=>{if(Date.now()>=next)kick()},30000);
    timer.unref();kick();
  }
  function list(params){
    const month=params.get('month')||'',search=(params.get('q')||'').trim().toLowerCase();
    const page=Number(params.get('page')||1);
    check((!month||/^\d{4}-\d\d$/.test(month))&&search.length<=100&&Number.isSafeInteger(page)&&page>0&&page<=100000,'查询条件无效');
    const where=" FROM pdfs WHERE (?='' OR substr(received,1,7)=?) AND instr(lower(name||' '||sender),?)>0";
    const args=[month,month,search],order=' ORDER BY received DESC,id DESC';
    const totals=query('SELECT count(*) count,coalesce(sum(bytes),0) bytes'+where).get(...args);
    const rows=query('SELECT id,received,sender,name,bytes'+where+order+' LIMIT 50 OFFSET ?').all(...args,(page-1)*50);
    const selection=totals.count<=limit?query('SELECT id,bytes'+where+order).all(...args):null;
    const months=query('SELECT substr(received,1,7) month,count(*) count FROM pdfs GROUP BY month ORDER BY month DESC').all();
    const c=config();
    const deliveries=query('SELECT at,recipient,parts,count,done,sent,status,ids FROM deliveries ORDER BY id DESC LIMIT 10').all()
      .map(({ids,...log})=>{
        if(log.status==='unknown'){
          const names=query('SELECT p.name,p.id FROM json_each(?) x JOIN pdfs p ON p.id=x.value ORDER BY x.key')
            .all(ids).map(r=>'#'+r.id+' '+r.name);
          log.check=names.slice(log.sent);
        }
        return log;
      });
    const skipped=query('SELECT coalesce(sum(skipped),0) n FROM scanned WHERE substr(box,1,instr(box,\'/\')-1)=lower(?)').get(c.email).n;
    return {rows,selection,months,...totals,limit,skipped,deliveries,collecting,sending,configured:!!c.sealed,
      enabled:!!c.enabled,email:c.email||initial,smtp:!!c.smtp,checked:c.checked,note:c.note,failure:c.failure,revision:c.revision};
  }

  function resolveItems(ids){
    check(Array.isArray(ids)&&ids.length&&ids.length<=limit&&ids.every(id=>Number.isSafeInteger(id)&&id>0)&&
      new Set(ids).size===ids.length,'请选择有效的发票');
    const all=query('SELECT * FROM pdfs WHERE id IN (SELECT value FROM json_each(?)) ORDER BY received DESC,id DESC').all(JSON.stringify(ids));
    requireThat(all.length===ids.length,'部分发票已不可用，请刷新重试。',404);
    return all.map(r=>{
      const path=join(pdf,r.sha+'.pdf');
      const stat=/^[a-f0-9]{64}$/.test(r.sha)&&lstatSync(path,{throwIfNoEntry:false});
      requireThat(stat?.isFile()&&stat.size===r.bytes,'归档文件缺失，请联系管理员。',409);
      const file=r.received.slice(0,10)+'_'+r.id+'_'+r.name.replace(/[\\/\x00-\x1f\x7f]/g,'_');
      return {id:r.id,bytes:r.bytes,sha:r.sha,month:r.received.slice(0,7),file};
    });
  }
  let downloading=0;
  async function download(params,res,head){
    const value=params.get('ids')||'';
    check(/^\d+(,\d+)*$/.test(value),'请选择要下载的发票');
    const items=resolveItems(value.split(',').map(Number)),zip=params.get('zip')==='1'||items.length>1;
    const name=zip?'电子发票_'+items.length+'份.zip':items[0].file;
    requireThat(downloading<4,'同时下载的文件较多，请稍后再试。',429);
    res.writeHead(200,{'Content-Type':zip?'application/zip':'application/pdf',
      'Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(name),
      ...(zip?{}:{'Content-Length':items[0].bytes})});
    if(head)return res.end();
    downloading++;
    try{
      if(zip)await worker(root,{action:'zip',items},res);
      else await pipeline(createReadStream(join(pdf,items[0].sha+'.pdf')),res);
    }catch{res.destroy()}finally{downloading--}
  }

  async function change(p,sid,verify){
    const c=config();
    requireThat(c.revision===p.revision,'邮箱配置已变更，请刷新后重试。',409);
    if(p.action==='prepare'){
      requireThat(c.sealed,'请先配置发件邮箱。',409);
      const to=address(p.to),items=resolveItems(p.ids),parts=splitMail(items);
      for(const [key,data] of pending)if(data.expires<Date.now()||data.sid===sid)pending.delete(key);
      requireThat(pending.size<20,'请稍后重试。',429);
      const ticket=token();
      pending.set(ticket,{sid,revision:c.revision,to,parts,expires:Date.now()+300000});
      return {ticket,to,from:c.email,parts:parts.map(rows=>rows.map(r=>r.file)),bytes:items.reduce((n,i)=>n+i.bytes,0)};
    }
    if(p.action==='send'){
      const ready=pending.get(p.ticket);
      requireThat(ready&&ready.sid===sid&&ready.expires>Date.now()&&ready.revision===c.revision&&
        p.confirmed===true&&ready.to===p.to,'发送确认已失效，请重新核对收件邮箱。',409);
      requireThat(!sending&&!updating,'正在发送或修改邮箱，请稍后再试。',409);
      pending.delete(p.ticket);
      const {parts,to}=ready,ids=parts.flat().map(r=>r.id);
      const credentials=auth(c);
      verify();
      const delivery=query("INSERT INTO deliveries(at,recipient,ids,parts,count,status) VALUES(?,?,?,?,?,'sending')")
        .run(stamp(),to,JSON.stringify(ids),parts.length,ids.length).lastInsertRowid;
      sending=true;
      try{
        await run(root,{action:'send',...credentials,to,parts,delivery});
        query("UPDATE deliveries SET status='sent' WHERE id=? AND done=parts").run(delivery);
        query('UPDATE inbox SET smtp=1').run();
      }catch(e){
        query("UPDATE deliveries SET status=CASE WHEN done=parts THEN 'sent' ELSE 'unknown' END WHERE id=?").run(delivery);
        const {done,sent}=query('SELECT done,sent FROM deliveries WHERE id=?').get(delivery);
        if(done!==parts.length)throw new InputError(safeError(e)+' 已确认提交 '+done+'/'+parts.length+' 封（'+sent+' 份附件）。请核对发件记录，未自动重发。',502);
      }finally{sending=false}
      verify();return {sent:ids.length,parts:parts.length};
    }
    requireThat(!updating,'正在验证邮箱，请稍候。',409);
    if(p.action==='collect'){
      requireThat(c.enabled,'请先启用自动收取。',409);
      kick();return {ok:true};
    }
    requireThat(!sending,'正在发送邮件，请稍候。',409);
    if(p.action==='pause'||p.action==='resume'){
      requireThat(c.sealed,'请先配置邮箱。',409);
      query('UPDATE inbox SET enabled=?,revision=revision+1').run(+(p.action==='resume'));
    }else if(p.action==='remove'){
      check(p.confirmed===true,'请确认解除绑定');
      requireThat(!collecting,'请暂停并等待本批完成。',409);
      query('UPDATE inbox SET email=NULL,sealed=NULL,enabled=0,smtp=0,revision=revision+1,checked=NULL,failure=NULL,note=NULL').run();
    }else{
      check(p.action==='save','不支持的发票操作');
      requireThat(!collecting,'请等待收取完成或暂停后再修改。',409);
      const email=address(p.email);
      check(typeof p.secret==='string'&&/^[\x21-\x7e]{1,256}$/.test(p.secret),'请填写客户端专用授权码。');
      updating=true;
      try{
        const {smtp}=await run(root,{action:'verify',address:email,secret:p.secret});
        verify();
        query('UPDATE inbox SET enabled=1,email=?,sealed=?,smtp=?,revision=revision+1,checked=NULL,failure=NULL,note=NULL')
          .run(email,box.seal(email,p.secret),+smtp);
      }finally{updating=false}
    }
    pending.clear();
    if(p.action==='save'||p.action==='resume')kick();
    return {ok:true,smtp:!!config().smtp};
  }
  return {start,can,list,download,change,collect,close(){clearInterval(timer);db.close()}};
}

export function stationInvoices(dir,s,wx){
  if(!wx?.identity?.direct)return;
  try{
    const pin=JSON.parse(readFileSync(join(dir,'invoice-owner.json'),'utf8'));
    const access=ownerAccess(s,wx,pin);
    if(!access.live())throw Error();
    return openInvoices(dir,{...access,initial:address(pin.initial)});
  }catch(e){
    if(e.code!=='ENOENT')console.warn('Private invoice service unavailable');
  }
}
