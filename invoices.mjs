import {createHash,createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {spawn} from 'node:child_process';
import {createReadStream,lstatSync,mkdirSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import {join} from 'node:path';
import {check,InputError,requireThat} from './checks.mjs';
import {stamp,token} from './db.mjs';
import {openVerification} from './invoice-verify.mjs';
import {openReview,invoiceName} from './invoice-review.mjs';

const limit=1000,partMax=12*1024**2,interval=600000;
const errors={
  login:'邮箱登录失败，请检查邮箱地址、客户端专用授权码及 IMAP/SMTP 权限。',
  connection:'暂时无法连接腾讯企业邮箱，请稍后重试。',
  mailboxReset:'邮箱的邮件编号已重置，为避免重复导入，本轮未收取。请联系管理员核对收取进度。',
  storage:'操作未完成，请检查网络、归档目录或剩余空间。',
  full:'归档服务器可用空间不足，无法写入文件。请联系管理员释放空间。',
  readOnly:'归档目录或数据库没有写入权限，请联系管理员。',
  integrity:'服务器上的原件与归档记录不一致，请联系管理员核对文件。',
  write:'服务器写入 PDF 时发生文件系统错误，请稍后重试。',
  busy:'归档数据库正在写入其他记录，请稍后重试。',
  index:'服务器写入归档记录失败，请联系管理员检查数据库。',
  pdfProcess:'服务器处理 PDF 时发生异常，请检查文件能否正常打开。',
  invoiceConflict:'已有相同的 20 位发票号码，但开票日期或金额不同或不完整。请先在归档中搜索票号并核对。',
  invalidPdf:'文件不是完整的 PDF，请选择原始电子发票 PDF。',
  image:'图片暂时无法保存，请核对来源或在原邮件中查看。',
  smtp:'发件服务器未接受邮件，请核对收件地址或发信限制。',
  sourceChanged:'该入口、网站授权或办理进度已变化，请刷新后重试。',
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
function worker(root,job,res,file){
  const child=spawn('python3',['-I','-B',join(import.meta.dirname,'invoice_mail.py')],{
    cwd:root,env:{PATH:process.env.PATH,LANG:'C.UTF-8'},stdio:['pipe','pipe','ignore'],
    timeout:job.action==='audit'?15000:job.action==='verify'?55000:job.action==='image'?35000:['zip','upgrade','sync'].includes(job.action)?600000:180000
  });
  child.stdin.on('error',()=>{});
  if(file){
    child.stdin.write(JSON.stringify(job)+'\n');
    pipeline(file.stream(),child.stdin).catch(()=>child.kill());
  }else child.stdin.end(JSON.stringify(job));
  return new Promise((resolve,reject)=>{
    let output='';
    const fail=()=>reject(new InputError(job.action==='upload'?
      (child.killed?'服务器处理上传超时或被中断。':'服务器未能完成 PDF 归档进程。'):errors.worker,502));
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
        if(r.error)reject(new InputError(errors[r.error]||errors.worker,({invalidPdf:400,invoiceConflict:409,full:507,busy:503})[r.error]||502));else resolve(r);
      }catch{fail()}
    });
  });
}

export function splitMail(items,packed=false){
  const parts=[];
  let size=0;
  for(const item of items){
    check(item.bytes<=partMax,'单个附件超过 12 MB，请单独下载后发送。');
    if(!parts.length||size+item.bytes>partMax||(!packed&&parts.at(-1).length===30)){
      parts.push([]);size=0;
    }
    parts.at(-1).push(item);size+=item.bytes;
  }
  check(parts.length<=40,'邮件超过 40 封，请分批选择。');
  return parts;
}

export function openInvoices(dir,{live,can,initial='',run=worker,advise,verification}){
  const root=join(dir,'invoices'),pdf=join(root,'pdf'),box=vault(join(dir,'invoice.key'));
  mkdirSync(pdf,{recursive:true,mode:0o700});
  const objects=join(root,'objects');
  mkdirSync(objects,{recursive:true,mode:0o700});
  const db=new DatabaseSync(join(root,'archive.sqlite'));
  db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;"+
    "CREATE TABLE IF NOT EXISTS inbox(id INTEGER PRIMARY KEY CHECK(id=1),email TEXT,sealed BLOB,enabled INTEGER DEFAULT 0,smtp INTEGER DEFAULT 0,revision INTEGER DEFAULT 0,checked TEXT,note TEXT,failure TEXT);"+
    "INSERT OR IGNORE INTO inbox(id) VALUES(1);"+
    "CREATE TABLE IF NOT EXISTS scanned(box TEXT,uid INTEGER,skipped INTEGER,PRIMARY KEY(box,uid));"+
    "CREATE TABLE IF NOT EXISTS pdfs(id INTEGER PRIMARY KEY,received TEXT NOT NULL,sender TEXT,name TEXT,bytes INTEGER,sha TEXT UNIQUE,account TEXT);"+
    "CREATE INDEX IF NOT EXISTS received ON pdfs(received DESC,id DESC);"+
    "CREATE TABLE IF NOT EXISTS deliveries(id INTEGER PRIMARY KEY,at TEXT,recipient TEXT,ids TEXT,parts INTEGER,count INTEGER,done INTEGER DEFAULT 0,sent INTEGER DEFAULT 0,status TEXT);"+
    "UPDATE deliveries SET status='unknown' WHERE status='sending'");
  // Preserve both generations of scan history. Deleting an entry never resets a mailbox.
  db.exec(`
    -- The SMTP worker records the accepted prefix of the ordered file IDs
    -- after each message, even when a later part fails. Include all history.
    CREATE TEMP VIEW invoice_delivery AS
      SELECT item.value AS entry_id,
        max(CASE WHEN item.key<d.sent THEN d.at END) AS sentAt,
        max(CASE WHEN item.key>=d.sent AND d.status='unknown' THEN 1 ELSE 0 END) AS needsCheck,
        max(CASE WHEN item.key>=d.sent AND d.status='sending' THEN 1 ELSE 0 END) AS inFlight
      FROM deliveries d, json_each(d.ids) item GROUP BY item.value;
    CREATE TABLE IF NOT EXISTS mail_scans(box TEXT,uid INTEGER,skipped INTEGER,PRIMARY KEY(box,uid));
    CREATE TABLE IF NOT EXISTS mail_progress(box TEXT PRIMARY KEY,last_uid INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS ignored_sources(source TEXT PRIMARY KEY,removed TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS discarded_files(sha TEXT,ispdf INTEGER,expires INTEGER NOT NULL,PRIMARY KEY(sha,ispdf));
    CREATE TABLE IF NOT EXISTS entries(
      id INTEGER PRIMARY KEY AUTOINCREMENT,received TEXT NOT NULL,sender TEXT,name TEXT,filename TEXT,bytes INTEGER,
      sha TEXT NOT NULL,account TEXT,type TEXT NOT NULL,mime TEXT,href TEXT DEFAULT '',subject TEXT DEFAULT '',
      kind TEXT NOT NULL,rule TEXT NOT NULL,source TEXT UNIQUE NOT NULL,category TEXT DEFAULT '',issued TEXT DEFAULT '',
      amount TEXT DEFAULT '',number TEXT DEFAULT '',rev INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS invoice_work(
      item INTEGER PRIMARY KEY,mail_key TEXT DEFAULT '',intent TEXT DEFAULT '',state TEXT NOT NULL DEFAULT 'new',
      detail TEXT DEFAULT '',link TEXT DEFAULT '',site TEXT DEFAULT '',checked INTEGER DEFAULT 0,result_id INTEGER);
    CREATE INDEX IF NOT EXISTS invoice_work_state ON invoice_work(state,checked);
    CREATE INDEX IF NOT EXISTS invoice_work_result ON invoice_work(result_id);
    CREATE TABLE IF NOT EXISTS invoice_requests(fingerprint TEXT PRIMARY KEY,item INTEGER UNIQUE);
    CREATE TABLE IF NOT EXISTS invoice_preferences(
      account TEXT PRIMARY KEY,buyer BLOB,sites TEXT NOT NULL DEFAULT '[]',version INTEGER NOT NULL DEFAULT 0);
    CREATE TRIGGER IF NOT EXISTS invoice_work_drop AFTER DELETE ON entries BEGIN
      DELETE FROM invoice_work WHERE item=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS invoice_work_kind AFTER UPDATE OF kind ON entries WHEN OLD.kind<>NEW.kind BEGIN
      DELETE FROM invoice_work WHERE item=OLD.id;
      UPDATE invoice_work SET result_id=NULL,state='review',detail='关联的原件分类已更改，请重新核对。'
        WHERE result_id=OLD.id;
    END;
    CREATE INDEX IF NOT EXISTS entry_received ON entries(received DESC,id DESC);
    CREATE INDEX IF NOT EXISTS entry_sha ON entries(sha,type);
    INSERT OR IGNORE INTO entries(id,received,sender,name,filename,bytes,sha,account,source,type,mime,kind,rule)
      SELECT id,received,sender,name,name,bytes,sha,account,sha,'pdf','application/pdf','other','待分类' FROM pdfs
      WHERE NOT EXISTS(SELECT 1 FROM ignored_sources i WHERE i.source=pdfs.sha);
    INSERT OR IGNORE INTO entries(received,sender,name,filename,bytes,sha,account,source,type,mime,kind,rule)
      SELECT received,sender,name,name,bytes,sha,account,sha,'pdf','application/pdf','other','待分类' FROM pdfs
      WHERE NOT EXISTS(SELECT 1 FROM ignored_sources i WHERE i.source=pdfs.sha);
  `);
  const query=sql=>db.prepare(sql);
  const config=()=>query('SELECT * FROM inbox').get();
  const auth=c=>({address:c.email,secret:box.open(c)});
  const pending=new Map(),forms=new Map();
  const preference=account=>query('SELECT * FROM invoice_preferences WHERE account=?').get(account)||{sites:'[]',version:0};
  function accountFor(c){return (c.email||'').toLowerCase()}
  const sourceOptions=c=>{
    const account=accountFor(c);
    return {account,sites:account?JSON.parse(preference(account).sites):[]};
  };
  const openBuyer=(pref,account)=>pref.buyer?JSON.parse(box.open({email:'buyer:'+account,sealed:pref.buyer})):null;
  const review=openReview(db,{live,advise,inspect:job=>run(root,job),profile(){
    const account=accountFor(config());
    return {account,buyer:openBuyer(preference(account),account)};
  }});
  const checks=openVerification(db,{...verification,live,config(){
    let sealed;
    try{sealed=readFileSync(join(root,'verification.sealed'))}
    catch(e){if(e.code==='ENOENT')return null;throw e}
    return JSON.parse(box.open({email:'invoice-verify:v1',sealed}));
  }});
  let processing=false,sourceError='';
  function sitesFor(account){
    const available=query("SELECT site,count(*) n FROM invoice_work w JOIN entries e ON item=e.id WHERE e.kind='other' "+
      "AND lower(e.account)=? AND site<>'' GROUP BY site ORDER BY n DESC,site LIMIT 100").all(account);
    const store='aliyun-finance-invoice-prd.oss-cn-shanghai.aliyuncs.com';
    if(available.some(x=>x.site==='t.aliyun.com')&&!available.some(x=>x.site===store))available.push({site:store,n:0});
    return available;
  }
  async function processSources(c,ids=[],local=false){
    if(processing||!allowed())return;
    const options=sourceOptions(c);
    if(local)options.sites=[];
    if(!ids.length&&!options.sites.length&&!query("SELECT 1 FROM entries e LEFT JOIN invoice_work w ON w.item=e.id "+
      "WHERE kind='other' AND rule<>'待分类' AND coalesce(w.state,'new')='new' LIMIT 1").get())return;
    processing=true;sourceError='';
    try{
      for(let i=0;i<4;i++){
        const batch=await run(root,{action:'sources',...options,ids});
        if(!batch.more||!allowed()||!config().enabled||c.revision!==config().revision)break;
      }
    }catch(e){sourceError='来源处理未完成。'+safeError(e)}
    finally{processing=false;await review.refresh();checks.kick()}
  }
  const backgroundSources=(c,ids,local)=>processSources(c,ids,local).catch(()=>{sourceError='归档暂时无法读取，请稍后再试。'});
  let collecting=false,updating=false,sending=false,next=0,timer;
  const allowed=()=>{try{return live()}catch{return false}};
  const safeError=e=>e instanceof InputError?e.message:errors.worker;
  async function collect(){
    if(collecting||updating||processing||!allowed())return;
    const c=config();
    collecting=true;
    let added=0,duplicates=0,skipped=0,count=0,selective=0,ignored=0;
    try{
      if(!importing&&!loading&&!downloading&&!sending)expireDeleted();
      if(query("SELECT 1 FROM entries WHERE rule='待分类' LIMIT 1").get())await run(root,{action:'upgrade'});
      if(!c.enabled||!config().enabled||!allowed())return;
      let left;
      do{
        const batch=await run(root,{action:'sync',...auth(c)});
        added+=batch.added;duplicates+=batch.duplicates;skipped+=batch.skipped;count+=batch.count;left=batch.left;
        selective+=batch.selective||0;ignored+=batch.ignored||0;
        const note='检查 '+count+' 封，新增 '+added+' 份，重复 '+duplicates+' 份'+
          (ignored?'，已删除不再收取 '+ignored+' 项':'')+(selective?'，仅取发票 '+selective+' 封':'')+(skipped?'，解析异常 '+skipped+' 项':'')+(left?'，剩余 '+left+' 封':'');
        query('UPDATE inbox SET checked=?,note=?,failure=NULL WHERE id=1').run(stamp(),note);
      }while(left&&allowed()&&config().enabled);
    }catch(e){
      query('UPDATE inbox SET checked=?,failure=? WHERE id=1').run(stamp(),safeError(e));
    }finally{
      if(allowed())await backgroundSources(c,[],!c.enabled||!config().enabled||config().revision!==c.revision);
      await review.refresh();checks.kick();
      collecting=false;next=Date.now()+interval;
    }
  }
  const kick=()=>collect().catch(()=>{next=Date.now()+interval;console.error('Invoice sync unavailable')});
  function start(){
    if(timer)return;
    timer=setInterval(()=>{checks.kick();if(Date.now()>=next)kick()},30000);
    timer.unref();review.refresh();checks.kick();kick();
  }
  const publicFields="id,received,sender,name,filename,bytes,kind,type,rule,subject,category,issued,amount,number,rev";
  // A short-lived receipt lets the owner recover the result if the proxy or
  // browser loses the response. Never log filenames, digests or document data.
  const receipts=new Map();
  function receiptKey(attempt){
    check(typeof attempt==='string'&&/^[a-f0-9]{32}$/.test(attempt),'上传请求编号无效，请重新选择文件。');
    const now=Date.now();
    for(const [id,r] of receipts)if(r.until<now)receipts.delete(id);
    return attempt;
  }
  function entry(id){
    const row=query("SELECT "+publicFields+" FROM entries WHERE id=? AND type='pdf'").get(id);
    requireThat(row,'服务器没有找到已写入的归档记录。',409);
    resolveItems([id]);
    return row;
  }
  function uploadStatus({attempt,sha,number}){
    const record=receipts.get(receiptKey(attempt));
    if(record?.id)return {row:entry(record.id),duplicate:record.duplicate,match:record.match};
    if(record?.processing)return {processing:true};
    if(sha&&!record?.error){
      check(typeof sha==='string'&&/^[a-f0-9]{64}$/.test(sha),'文件摘要格式不正确。');
      const row=query("SELECT id FROM entries WHERE type='pdf' AND sha=?").get(sha);
      if(row)return {row:entry(row.id),duplicate:true,match:'content'};
    }
    const hint=typeof number==='string'&&/^\d{20}$/.test(number)?
      query("SELECT id,received FROM entries WHERE kind='invoice' AND number=? ORDER BY id LIMIT 1").get(number):null;
    return {found:false,hint,error:record?.error,status:record?.status};
  }
  async function receive(attempt,processFile){
    if(attempt===undefined)return processFile(); // existing clients
    const key=receiptKey(attempt);
    requireThat(!receipts.has(key),'同一上传请求已经提交，请查看归档结果。',409);
    const record={processing:true,until:Date.now()+30*60000};
    receipts.set(key,record);
    try{
      const result=await processFile();
      Object.assign(record,{id:result.row.id,duplicate:result.duplicate,match:result.match});
      console.info('invoice.upload',key.slice(0,12),result.match);
      return result;
    }catch(e){
      record.status=e instanceof InputError?e.status:500;
      record.error=e instanceof InputError?e.message:'服务器处理上传请求时出错。';
      console.warn('invoice.upload',key.slice(0,12),record.status,e instanceof InputError?record.error:'internal');
      throw e;
    }finally{record.processing=false}
  }
  let importing=0;
  async function upload(file,verify){
    check(file?.size>0&&/\.pdf$/i.test(file.name),'请选择非空的 PDF 文件。');
    requireThat(file.size<=25*1024**2,'单份发票最大 25 MB。',413);
    requireThat(importing<2,'正在归档其他文件，请稍后重试。',429);
    importing++;
    try{
      verify();
      const {id,duplicate,match}=await run(root,{action:'upload',name:file.name,bytes:file.size,received:stamp()},null,file);
      await review.refresh();checks.kick();verify();
      return {row:entry(id),duplicate,match};
    }finally{importing--}
  }
  function list(params){
    // Rows, counters and select-all share one snapshot while SMTP progresses.
    db.exec('BEGIN');
    try{return readList(params)}finally{db.exec('COMMIT')}
  }
  function readList(params){
    const month=params.get('month')||'',search=(params.get('q')||'').trim().toLowerCase();
    const page=Number(params.get('page')||1);
    check((!month||/^\d{4}-\d\d$/.test(month))&&search.length<=100&&Number.isSafeInteger(page)&&page>0&&page<=100000,'查询条件无效');
    const kind=params.get('kind')||'invoice';
    check(['all','invoice','other'].includes(kind),'文件分类无效');
    const delivery=params.get('delivery')||'all';
    check(delivery==='all'||(kind==='invoice'&&['sent','unsent'].includes(delivery)),'发送状态筛选无效');
    const state=params.get('state')||'all';
    check(state==='all'||(kind==='other'&&['new','get','apply','pending','review','done','misc'].includes(state)),'办理进度无效');
    const statusFilter=delivery==='sent'?' AND sentAt IS NOT NULL':delivery==='unsent'?' AND sentAt IS NULL':'';
    const base=" FROM entries LEFT JOIN invoice_work w ON w.item=entries.id LEFT JOIN invoice_delivery ON entry_id=entries.id WHERE (?='' OR substr(received,1,7)=?) AND instr(lower(name||' '||filename||' '||coalesce(sender,'')||' '||coalesce(subject,'')),?)>0";
    let where=base+" AND (?='all' OR kind=?)"+statusFilter+(state==='all'?'':" AND coalesce(w.state,'new')=?"),order=' ORDER BY received DESC,id DESC';
    const args=[month,month,search];
    const {sent,...counts}=query("SELECT count(*) AS 'all',count(*) FILTER(WHERE kind='invoice') invoice,"+
      "count(*) FILTER(WHERE kind='other') other,count(*) FILTER(WHERE kind='invoice' AND sentAt IS NOT NULL) sent"+base).get(...args);
    const deliveryCounts={all:counts.invoice,sent,unsent:counts.invoice-sent};
    const states=kind==='other'?Object.fromEntries(query("SELECT coalesce(w.state,'new') stage,count(*) n"+base+
      " AND kind='other' GROUP BY stage").all(...args).map(x=>[x.stage,x.n])):{};
    const audit=review.filters(params,kind),results=checks.filters(params,kind);
    const matched=kind==='invoice'?audit.scope(query('SELECT id'+base+" AND kind='invoice'"+statusFilter).all(...args),results.include):null;
    args.push(kind,kind);
    if(matched){where+=' AND id IN (SELECT value FROM json_each(?))';args.push(matched)}
    if(state!=='all')args.push(state);
    const totals=query('SELECT count(*) count,coalesce(sum(bytes),0) bytes'+where).get(...args);
    const rows=query("SELECT "+publicFields+",CASE WHEN kind='invoice' THEN sentAt END sentAt,"+
      "CASE WHEN kind='invoice' AND sentAt IS NULL THEN needsCheck END needsCheck,"+
      "CASE WHEN kind='invoice' AND sentAt IS NULL THEN inFlight END inFlight,"+
      "CASE WHEN type IN ('link','remote') THEN href ELSE '' END href,coalesce(w.state,'new') stage,"+
      "w.site,w.detail,w.link sourceUrl,w.result_id resultId,coalesce(w.checked,0) attempted,"+
      "CASE WHEN lower(account)=lower((SELECT email FROM inbox)) THEN 1 ELSE 0 END currentAccount"+where+order+' LIMIT 50 OFFSET ?').all(...args,(page-1)*50);
    const selectedFields=kind==='other'?'id,bytes,kind,rev,filename':'id,bytes,kind,amount';
    const selection=totals.count<=limit?query('SELECT '+selectedFields+where+order).all(...args):null;
    const months=query('SELECT substr(received,1,7) month,count(*) count FROM entries GROUP BY month ORDER BY month DESC').all();
    const c=config();
    const deliveries=query('SELECT at,recipient,parts,count,done,sent,status,ids FROM deliveries ORDER BY id DESC LIMIT 10').all()
      .map(({ids,...log})=>{
        if(log.status==='unknown'){
          const names=query('SELECT p.filename name,p.id FROM json_each(?) x JOIN entries p ON p.id=x.value ORDER BY x.key')
            .all(ids).map(r=>'#'+r.id+' '+r.name);
          log.check=names.slice(log.sent);
        }
        return log;
      });
    const skipped=query('SELECT coalesce(sum(skipped),0) n FROM mail_scans WHERE substr(box,1,instr(box,\'/\')-1)=lower(?)').get(c.email).n;
    return {...audit.attach(rows),...results.attach(rows),rows,selection,months,kind,counts,delivery,deliveryCounts,...totals,limit,skipped,deliveries,collecting,sending,configured:!!c.sealed,
      states,state,processing,sourceError,sites:kind==='other'?sourceOptions(c).sites:[],
      enabled:!!c.enabled,email:c.email||initial,smtp:!!c.smtp,checked:c.checked,note:c.note,failure:c.failure,revision:c.revision};
  }

  function resolveItems(ids){
    check(Array.isArray(ids)&&ids.length&&ids.length<=limit&&ids.every(id=>Number.isSafeInteger(id)&&id>0)&&
      new Set(ids).size===ids.length,'请选择有效的文件');
    const all=query('SELECT * FROM entries WHERE id IN (SELECT value FROM json_each(?)) ORDER BY received DESC,id DESC').all(JSON.stringify(ids));
    requireThat(all.length===ids.length,'部分文件已不可用，请刷新重试。',404);
    const names=new Set();
    return all.map(r=>{
      const path=r.type==='pdf'?join(pdf,r.sha+'.pdf'):join(objects,r.sha);
      const stat=/^[a-f0-9]{64}$/.test(r.sha)&&lstatSync(path,{throwIfNoEntry:false});
      requireThat(stat?.isFile()&&stat.size===r.bytes,'归档文件缺失，请联系管理员。',409);
      const orig=r.filename.replace(/[\\/\x00-\x1f\x7f]/g,'_');
      let file=orig,i=1;
      while(names.has(file.normalize().toLowerCase())){
        const at=orig.lastIndexOf('.');
        const stem=at<1?orig:orig.slice(0,at),ext=at<1?'':orig.slice(at);
        file=stem+'_'+r.id+(i>1?'_'+i:'')+ext;i++;
      }
      names.add(file.normalize().toLowerCase());
      return {id:r.id,bytes:r.bytes,sha:r.sha,type:r.type,kind:r.kind,mime:r.mime,month:r.received.slice(0,7),file};
    });
  }
  let downloading=0;
  async function download(params,res,head){
    const value=params.get('ids')||'';
    check(/^\d+(,\d+)*$/.test(value),'请选择要下载的文件');
    const items=resolveItems(value.split(',').map(Number)),zip=params.get('zip')==='1'||items.length>1;
    const first=items[0],preview=params.get('preview')==='1';
    check(!preview||(!zip&&first.type==='image'&&/^image\/(gif|jpeg|png|bmp|webp|x-icon|avif)$/.test(first.mime)),'仅支持预览单张图片');
    const name=zip?(items.every(r=>r.kind==='invoice')?'电子发票':'邮件归档')+'_'+items.length+'份.zip':first.file;
    requireThat(downloading<4,'同时下载的文件较多，请稍后再试。',429);
    res.writeHead(200,{'Content-Type':zip?'application/zip':preview?first.mime:first.type==='pdf'?'application/pdf':'application/octet-stream',
      'Content-Disposition':(preview?'inline':'attachment')+"; filename*=UTF-8''"+encodeURIComponent(name).replace(/'/g,'%27'),
      'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox",
      ...(zip?{}:{'Content-Length':first.bytes})});
    if(head)return res.end();
    downloading++;
    try{
      if(zip)await worker(root,{action:'zip',items},res);
      else await pipeline(createReadStream(first.type==='pdf'?join(pdf,first.sha+'.pdf'):join(objects,first.sha)),res);
    }catch{res.destroy()}finally{downloading--}
  }

  function edit(p){
    const {id,rev,kind}=p;
    check(Number.isSafeInteger(id)&&Number.isSafeInteger(rev)&&['invoice','other'].includes(kind),'请选择一份 PDF');
    const row=query("SELECT name,rev,rule FROM entries WHERE id=? AND type='pdf'").get(id);
    requireThat(row&&row.rev===rev&&row.rule!=='待分类','文件已更新，请刷新后重新核对。',409);
    let filename=row.name,category='',issued='',amount='',number='';
    if(kind==='invoice'){
      check([p.category,p.issued,p.amount,p.number].every(v=>typeof v==='string'),'请核对发票信息');
      category=p.category.trim();issued=p.issued;number=p.number.trim();amount=p.amount.trim();
      check(!category||/^[\p{L}\p{N}（）()、· -]{1,24}$/u.test(category),'类目请使用 24 字以内的文字、数字或常用括号');
      check(!issued||(/^20\d\d-\d\d-\d\d$/.test(issued)&&Number.isFinite(Date.parse(issued))&&new Date(issued).toISOString().startsWith(issued)),'开票日期无效');
      check(!amount||/^-?\d{1,12}(?:\.\d{1,2})?$/.test(amount),'金额最多保留两位小数');
      check(!number||/^\d{1,30}$/.test(number),'发票号码请填写数字');
      if(amount){
        const [whole,cents='']=amount.split('.');
        amount=whole.replace(/^(-?)0+(?=\d)/,'$1')+'.'+cents.padEnd(2,'0');
      }
      filename=invoiceName({category,issued,amount,number,id});
    }
    query("UPDATE entries SET kind=?,filename=?,category=?,issued=?,amount=?,number=?,rule='人工核对',rev=rev+1 WHERE id=?")
      .run(kind,filename,category,issued,amount,number,id);
    pending.clear();
    return {ok:true,filename};
  }
  // Daily index snapshots live for 14 calendar days and share these files.
  // Drop access immediately, reclaim only after the last old snapshot expires.
  function expireDeleted(){
    const due=query('SELECT sha,ispdf FROM discarded_files WHERE expires<=? LIMIT 250').all(Date.now());
    if(!due.length)return;
    const referenced=query("SELECT 1 FROM entries WHERE sha=? AND (type='pdf')=? LIMIT 1");
    const forget=query('DELETE FROM discarded_files WHERE sha=? AND ispdf=?');
    for(const {sha,ispdf} of due){
      if(!/^[a-f0-9]{64}$/.test(sha))continue;
      if(!referenced.get(sha,ispdf)&&!(ispdf&&query('SELECT 1 FROM pdfs WHERE sha=?').get(sha))){
        try{unlinkSync(ispdf?join(pdf,sha+'.pdf'):join(objects,sha))}
        catch(e){if(e.code!=='ENOENT'){console.warn('Invoice cleanup delayed',e.code);continue}}
      }
      forget.run(sha,ispdf);
    }
  }
  function deleteOther({ids,revs,confirmed}){
    check(confirmed===true,'请确认删除所选的非电子发票资料。');
    check(Array.isArray(ids)&&ids.length>0&&ids.length<=limit&&ids.every(id=>Number.isSafeInteger(id)&&id>0)&&
      new Set(ids).size===ids.length&&Array.isArray(revs)&&revs.length===ids.length&&
      revs.every(rev=>Number.isSafeInteger(rev)&&rev>=0),'请重新选择要删除的资料。');
    requireThat(!collecting&&!loading&&!importing&&!downloading&&!sending&&!updating&&!processing,
      '正在收取或使用归档文件，请稍后再删除。',409);
    const at=stamp(),expires=Date.now()+15*86400000;
    db.exec('BEGIN IMMEDIATE');
    try{
      const rows=query("SELECT e.id,e.kind,e.type,e.rule,e.rev,e.source,e.sha,e.href "+
        "FROM json_each(?) s JOIN entries e ON e.id=s.value ORDER BY s.key").all(JSON.stringify(ids));
      requireThat(rows.length===ids.length&&rows.every((r,i)=>r.id===ids[i]&&r.rev===revs[i]&&r.rule!=='待分类'),
        '所选资料已更新或已删除，请刷新后重新选择。',409);
      check(rows.every(r=>r.kind==='other'),'只允许删除非电子发票资料。');
      const ignore=query('INSERT OR REPLACE INTO ignored_sources(source,removed) VALUES(?,?)');
      const discard=query('INSERT OR REPLACE INTO discarded_files(sha,ispdf,expires) VALUES(?,?,?)');
      const drop=query("DELETE FROM entries WHERE id=? AND kind='other'");
      const legacy=query("DELETE FROM pdfs WHERE sha=? AND NOT EXISTS(SELECT 1 FROM entries WHERE type='pdf' AND sha=?)");
      for(const r of rows){
        ignore.run(r.source,at);
        drop.run(r.id);
        if(r.type==='pdf')legacy.run(r.sha,r.sha);
        discard.run(r.sha,+(r.type==='pdf'),expires);
        if(r.type==='image'&&r.href){
          ignore.run(r.sha,at);
          // A cached remote image may also have had a text URL placeholder.
          discard.run(createHash('sha256').update(r.href+'\n').digest('hex'),0,expires);
        }
      }
      db.exec('COMMIT');
    }catch(e){
      db.exec('ROLLBACK');
      if(e instanceof InputError)throw e;
      throw new InputError('归档数据库未能保存删除操作，本次没有删除任何资料。',503);
    }
    return {deleted:ids.length};
  }
  function priorDelivery(ids,onlyUnsent){
    const counts=query("SELECT count(sentAt) sent,count(*) FILTER(WHERE sentAt IS NULL AND needsCheck=1) uncertain "+
      "FROM invoice_delivery WHERE entry_id IN (SELECT value FROM json_each(?))").get(JSON.stringify(ids));
    requireThat(!onlyUnsent||!counts.sent,'所选发票中已有文件刚刚发出，请刷新未发送列表后重新选择。',409);
    return counts;
  }
  async function sourceAction(p,c,sid,verify){
    const options=sourceOptions(c),{account,sites}=options,pref=preference(account);
    verify();
    if(p.action==='buyerCopy'){
      const buyer=openBuyer(pref,account);
      requireThat(buyer,'请在自动取票中确认并保存购方资料。',409);
      return {...buyer,email:c.email||''};
    }
    if(p.action==='preferences'){
      const saved=openBuyer(pref,account);
      const buyer=saved||await run(root,{action:'buyer'});
      verify();
      return {buyer,saved:!!saved,version:pref.version,sites,available:sitesFor(account)};
    }
    requireThat(!processing&&!collecting&&!updating&&!loading,'正在收取或处理文件，请稍后重试。',409);
    if(p.action==='storePreferences'){
      requireThat(pref.version===p.version,'开票资料已修改，请重新打开。',409);
      const allowed=new Set([...sites,...sitesFor(account).map(x=>x.site)]);
      check(Array.isArray(p.sites)&&p.sites.length<=100&&p.sites.every(x=>allowed.has(x)),'请选择已识别的取票网站');
      check(!p.sites.length||(account&&p.approved===true),'请确认允许访问所选取票网站');
      const title=String(p.title||'').trim(),tax=String(p.tax||'').trim().toUpperCase();
      let buyer=null;
      if(title||tax){
        check(p.confirmed===true&&/^[\p{L}\p{N}（）()·& .-]{2,90}$/u.test(title)&&/^(?:[A-Z0-9]{15}|[A-Z0-9]{18}|[A-Z0-9]{20})$/.test(tax),
          '请核实完整抬头和纳税人识别号，并确认购方信息。');
        buyer=box.seal('buyer:'+account,JSON.stringify({title,tax}));
      }
      query("INSERT INTO invoice_preferences(account,buyer,sites,version) VALUES(?,?,?,1) ON CONFLICT(account) "+
        "DO UPDATE SET buyer=excluded.buyer,sites=excluded.sites,version=version+1").run(account,buyer,JSON.stringify([...new Set(p.sites)]));
      forms.clear();review.refresh();
      if(c.enabled)backgroundSources(c);
      return {ok:true};
    }
    if(p.action==='processSources'){
      check(Array.isArray(p.ids)&&p.ids.length<=25&&p.ids.every(id=>Number.isSafeInteger(id)&&id>0),'一次最多重试 25 项');
      if(p.ids.length){
        const {n}=query("SELECT count(*) n FROM invoice_work w JOIN entries e ON e.id=w.item WHERE e.kind='other' "+
          "AND lower(e.account)=? AND w.site IN (SELECT value FROM json_each(?)) AND item IN (SELECT value FROM json_each(?)) "+
          "AND w.state IN ('get','apply','review')").get(account,JSON.stringify(sites),JSON.stringify(p.ids));
        check(n===p.ids.length,'请在「自动取票」中授权对应的网站。');
      }
      backgroundSources(c,p.ids);
      return {ok:true};
    }
    const source=Number.isSafeInteger(p.id)&&query("SELECT e.id,e.rev,e.account,w.state,w.site,w.link FROM entries e "+
      "JOIN invoice_work w ON w.item=e.id WHERE e.kind='other' AND e.id=?").get(p.id);
    requireThat(source&&source.rev===p.rev&&source.state!=='done',errors.sourceChanged,409);
    if(p.action==='associate'){
      check(p.confirmed===true&&Number.isSafeInteger(p.invoiceId),'请确认对应的电子发票');
      const invoice=entry(p.invoiceId);
      check(invoice.kind==='invoice','请关联已确认为电子发票的 PDF');
      query("UPDATE invoice_work SET state='done',result_id=?,checked=1,site='',detail='已手动关联归档发票。' WHERE item=?")
        .run(invoice.id,source.id);
      return {ok:true};
    }
    requireThat(source.state==='apply'&&source.site&&sites.includes(source.site)&&account===source.account?.toLowerCase(),
      '请先核对该入口并授权对应的开票网站。',409);
    const values=openBuyer(pref,account);
    requireThat(values,'请先在「自动取票」中核对并保存购方抬头和税号。',409);
    const job={action:p.action,...options,id:p.id,link:source.link};
    processing=true;
    try{
      if(p.action==='form'){
        const {proposal,refused}=await run(root,job);verify();
        if(refused)throw new InputError(refused,409);
        const ticket=token(),email=proposal.fields.email?c.email:'';
        for(const [key,f] of forms)if(f.sid===sid||f.until<Date.now())forms.delete(key);
        forms.set(ticket,{sid,id:p.id,rev:p.rev,version:pref.version,revision:c.revision,proposal,until:Date.now()+300000});
        return {ticket,site:source.site,order:proposal.order,values:{...values,email}};
      }
      const f=forms.get(p.ticket);
      requireThat(p.confirmed===true&&f&&f.id===p.id&&f.rev===p.rev&&f.sid===sid&&
        f.until>Date.now()&&pref.version===f.version&&c.revision===f.revision,'开票确认已失效，请重新核对。',409);
      forms.delete(p.ticket);
      const result=await run(root,{...job,proposal:f.proposal,values:{...values,email:c.email}});
      verify();
      if(result.refused)throw new InputError(result.refused,409);
      return result;
    }finally{processing=false;if(p.action==='issue')await review.refresh();checks.kick()}
  }
  let loading=false;
  async function change(p,sid,verify){
    const c=config();
    requireThat(c.revision===p.revision,'邮箱配置已变更，请刷新后重试。',409);
    if(p.action==='buyerCopy'||p.action==='preferences'||p.action==='storePreferences'||p.action==='processSources'||p.action==='form'||
       p.action==='issue'||p.action==='associate')return sourceAction(p,c,sid,verify);
    if(processing&&['edit','save','remove','image','pause','resume'].includes(p.action))throw new InputError('正在处理取票来源，请稍后再试。',409);
    if(p.action==='checkNow'||p.action==='checkHistory'){verify();return checks.change(p)}
    if(p.action==='deleteOther')return deleteOther(p);
    if(['auditDecision','auditHistory','auditAdvice','retryAudit'].includes(p.action))return review.change(p,verify);
    if(p.action==='edit'){const result=edit(p);review.refresh();checks.kick();return result}
    if(p.action==='image'){
      check(Number.isSafeInteger(p.id),'请选择一张图片');
      requireThat(!loading,'正在保存另一张图片，请稍候。',409);
      loading=true;
      try{
        const result=await run(root,{action:'image',id:p.id});
        verify();
        query('DELETE FROM invoice_work WHERE item=?').run(p.id);
        await backgroundSources(c,[],true);return result;
      }finally{loading=false}
    }
    if(p.action==='prepare'){
      requireThat(c.sealed,'请先配置发件邮箱。',409);
      const to=address(p.to),items=resolveItems(p.ids),packed=p.packed!==false;
      check(items.every(i=>i.type==='pdf'&&i.kind==='invoice'),'只可发送电子发票，请重新选择。');
      const parts=splitMail(items,packed);
      const onlyUnsent=p.onlyUnsent===true;
      const prior=priorDelivery(p.ids,onlyUnsent);
      for(const [key,data] of pending)if(data.expires<Date.now()||data.sid===sid)pending.delete(key);
      requireThat(pending.size<20,'请稍后重试。',429);
      const ticket=token();
      const ids=items.map(i=>i.id),audit=review.selection(ids),result=checks.selection(ids,true);
      if(result.rechecking)return {rechecking:result.rechecking};
      const warnings=[...audit.warnings,...result.warnings],attention=audit.attention||result.warnings.length>0;
      const digest=audit.digest+result.digest;
      const files=new Map(items.map(i=>[i.id,i.file]));
      for(const w of warnings)w.filename=files.get(w.id);
      pending.set(ticket,{sid,revision:c.revision,to,parts,packed,onlyUnsent,digest,attention,expires:Date.now()+300000});
      return {ticket,to,from:c.email,prior,packed,warnings,attention,parts:parts.map(rows=>rows.map(r=>r.file)),bytes:items.reduce((n,i)=>n+i.bytes,0)};
    }
    if(p.action==='send'){
      const ready=pending.get(p.ticket);
      requireThat(ready&&ready.sid===sid&&ready.expires>Date.now()&&ready.revision===c.revision&&
        p.confirmed===true&&ready.to===p.to,'发送确认已失效，请重新核对收件邮箱。',409);
      requireThat(!sending&&!updating,'正在发送或修改邮箱，请稍后再试。',409);
      requireThat(!ready.attention||p.risksConfirmed===true,'请核对报销风险后再发送。',409);
      pending.delete(p.ticket);
      const {parts,to}=ready,ids=parts.flat().map(r=>r.id);
      requireThat(ready.digest===review.selection(ids).digest+checks.selection(ids,false).digest,'报销审核结果已变化或发票查验已更新，请重新核对后发送。',409);
      if(ready.onlyUnsent)priorDelivery(ids,true);
      const credentials=auth(c);
      verify();
      const delivery=query("INSERT INTO deliveries(at,recipient,ids,parts,count,status) VALUES(?,?,?,?,?,'sending')")
        .run(stamp(),to,JSON.stringify(ids),parts.length,ids.length).lastInsertRowid;
      sending=true;
      try{
        await run(root,{action:'send',...credentials,to,parts,packed:ready.packed,delivery});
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
    if(p.action==='rescan')throw new InputError('已改为增量收取，不再重新处理历史邮件。请刷新页面。',409);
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
    pending.clear();forms.clear();review.refresh();
    if(p.action==='save'||p.action==='resume')kick();
    return {ok:true,smtp:!!config().smtp};
  }
  return {start,can,list,download,upload,uploadStatus,receive,change,collect,audit:review.refresh,close(){clearInterval(timer);checks.close();review.close();db.close()}};
}

export function stationInvoices(dir,s,wx,advise){
  if(!wx?.identity?.direct)return;
  try{
    const pin=JSON.parse(readFileSync(join(dir,'invoice-owner.json'),'utf8'));
    const access=ownerAccess(s,wx,pin);
    if(!access.live())throw Error();
    return openInvoices(dir,{...access,advise,initial:address(pin.initial)});
  }catch(e){
    if(e.code!=='ENOENT')console.warn('Private invoice service unavailable');
  }
}
