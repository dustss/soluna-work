import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import {execFileSync} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import {join} from 'node:path';
import {openVerification,interpretCheck,checkSignature} from '../invoice-verify.mjs';
import {createHash,randomBytes,createCipheriv} from 'node:crypto';
import {readFileSync,writeFileSync,existsSync,readdirSync} from 'node:fs';
import {site} from '../wecom/suite.mjs';
import {today} from '../db.mjs';
import {createServer,request} from 'node:http';
import {once} from 'node:events';
import {splitMail,openInvoices} from '../invoices.mjs';

export function invoiceCases(armed,serve){
  const email='inbox@example.test',secret='offline-pass-value',to='dest@example.test';
  async function inbox(t){
    const {s}=await armed(t);
    const pin=s.get('SELECT person,realm,member,version FROM wx_binding WHERE person=1');
    writeFileSync(join(s.dir,'invoice-owner.json'),JSON.stringify({...pin,initial:email}));
    const python=execFileSync('python3',['-c','import sys;print(sys.executable)'],{encoding:'utf8'}).trim();
    writeFileSync(join(s.dir,'python3'),'#!'+python+'\n'+readFileSync(join(import.meta.dirname,'invoice-offline.py')),{mode:0o700});
    const server=await serve(t,s,undefined,s.dir);
    const owner=await server.login('owner'),directory=join(s.dir,'invoices');
    const call=async(body,path='',cookie=owner)=>server.http('/api/invoices'+path,body?{asUser:1,revision:1,...body}:null,cookie);
    const list=async(path='')=>(await call(null,path)).data;
    async function upload(name,bytes,options={}){
      const form=new FormData();
      form.append('data',JSON.stringify({asUser:options.asUser??1}));
      form.append('files',new Blob([bytes],{type:'application/pdf'}),name);
      const payload=new Response(form),body=Buffer.from(await payload.arrayBuffer());
      return new Promise((resolve,reject)=>{
        const headers={Host:new URL(site).host,Origin:site,'X-Soluna':'1',Cookie:options.cookie??owner,
          'Content-Type':payload.headers.get('content-type'),'Content-Length':body.length,...options.headers};
        const req=request({host:'127.0.0.1',port:server.port,path:'/api/invoices/upload',method:'POST',headers},res=>{
          let data='';res.on('data',chunk=>data+=chunk);
          res.on('end',()=>resolve({code:res.statusCode,data:JSON.parse(data)}));
        });
        req.on('error',reject);req.end(body);
      });
    }
    return {...server,call,list,owner,s,directory,upload,sent:join(directory,'sent.jsonl')};
  }
  test('发票归档 · 票面字段、行程单、无文字附件、大邮件分块与图片访问边界',()=>{
    execFileSync('python3',['-B','-c',String.raw`
from invoice_pdf import fields, capitals
from invoice_content import name_for, public_url, load_remote, image_type
import invoice_mail, socket
from unittest.mock import patch
sample="电子发票（普通发票）\n发票号码：01234567890123456789\n开票日期：2026年12月30日\n*运输服务*网约车\n合计 ¥65.00 ¥3.50\n价税合计（大写）陆拾捌圆伍角整（小写）￥68.50"
r=fields(sample,"1.pdf")
assert name_for(r)=="交通出行_2026-12-30_68.50元_01234567890123456789.pdf"
assert capitals("壹万零伍佰肆拾叁圆零壹分")=="10543.01"
assert capitals("负贰佰圆整")=="-200.00"
assert fields("", "电子发票.pdf")["kind"]=="other"
assert fields("电子发票 开票日期：2026年12月30日","1.pdf")["kind"]=="other"
for n in ["滴滴出行行程单.pdf", "发票报销单.pdf"]:
    assert fields(sample,n)["kind"]=="other"
r=fields("电子发票(普通发票) 发票号码：00000001 *餐饮服务*餐费 价税合计（小写）￥1,234.56", "1.pdf")
assert name_for(r)=="餐饮_日期待核对_1234.56元_00000001.pdf"
assert not public_url("https://user:password@example.test") and not public_url("javascript:alert(1)")
assert not image_type(b"<svg></svg>")
with patch.object(socket,"getaddrinfo",return_value=[(None,None,None,None,("127.0.0.1",443))]), patch.object(socket,"create_connection",side_effect=AssertionError):
    assert load_remote("https://example.test/qr.png") is None
    assert load_remote("https://example.test:8080/qr.png") is None
class Client:
    raw=b"Content-Type: text/plain\r\n\r\nbody"
    def uid(self,action,uid,arg):
        if "SIZE" in arg:
            return "OK", [b'7 (RFC822.SIZE %d INTERNALDATE "01-Dec-2026 18:30:00 +0000")' % len(self.raw)]
        assert arg.startswith("(BODY.PEEK[]<")
        start,size=map(int,arg.split("<")[1].split(">")[0].split("."))
        return "OK", [(b"MSG",self.raw[start:start+size])]
invoice_mail.CHUNK=8
assert invoice_mail.fetch(Client(),"4")[0].get_content()=="body"
`]);
  });
  test('发票归档 · 升级保留旧编号与已扫描历史，暂停期间只分类，重启不覆盖人工核对',async t=>{
    const {s}=await armed(t);
    const opts={live:()=>true,can:()=>true};
    openInvoices(s.dir,opts).close();
    const folder=join(s.dir,'invoices'),db=new DatabaseSync(join(folder,'archive.sqlite'));
    const body='%PDF-1.7\\n%%EOF',sha=createHash('sha256').update(body).digest('hex');
    writeFileSync(join(folder,'pdf',sha+'.pdf'),body);
    db.exec("DROP TABLE entries; DROP TABLE mail_scans; INSERT INTO scanned VALUES('old',22,0)");
    db.prepare('INSERT INTO pdfs VALUES(?,?,?,?,?,?,?)').run(17,'2026-10-02T09:05:00','sender','行程单.pdf',body.length,sha,email);
    let archive=openInvoices(s.dir,opts);
    await archive.collect();
    assert.equal(db.prepare("SELECT count(*) n FROM scanned").get().n,1);
    assert.equal(db.prepare("SELECT count(*) n FROM mail_scans").get().n,0);
    assert.equal(db.prepare("SELECT kind FROM entries WHERE id=17").get().kind,'other');
    const edit={action:'edit',id:17,revision:0,rev:0,kind:'invoice',category:'餐饮',issued:'2026-10-02',amount:'5',number:''};
    await archive.change(edit);
    archive.close();archive=openInvoices(s.dir,opts);await archive.collect();
    const {rows}=archive.list(new URLSearchParams());
    assert.equal(rows.length,1);assert.equal(rows[0].filename,'餐饮_2026-10-02_5.00元_编号17.pdf');
    archive.close();db.close();
  });
  test('发票归档 · 精确绑定，读写和下载均隔离其他管理员，撤销绑定失效',async t=>{
    const {http,login,list,owner,call,s}=await inbox(t);
    const first=await list();
    assert.equal(first.email,email);assert.equal(first.configured,false);
    assert.equal((await http('/api/state',null,owner)).data.invoiceAccess,true);
    assert.equal((await call(null,'','')).code,401);
    const peer=await login('new');
    assert.equal((await call(null,'',peer)).code,403);
    assert.equal((await http('/api/account',{action:'directRole',manager:true,person:4,confirmed:true,revision:0},owner)).code,200);
    const admin=await login('new');
    const view=(await http('/api/state',null,admin)).data;
    assert(!view.invoiceAccess&&view.canSync);
    for(const path of ['','/download?ids=1','/download?ids=1,2&zip=1'])assert.equal((await call(null,path,admin)).code,403);
    for(const action of ['save','send','prepare','collect','pause','remove','rescan','deleteOther','edit','image','auditAdvice','auditDecision','auditHistory','retryAudit','checkHistory','checkNow'])assert.equal((await call({action},'',admin)).code,403);
    assert.equal((await call({action:'save',asUser:4})).code,409);
    s.run("UPDATE wx_binding SET version='new' WHERE person=1");
    assert([401,403].includes((await call()).code));
  });
  test('发票归档 · 回执丢失后核对内容、同票异版、票面冲突和失败原因',async t=>{
    const {upload,call,list,login,directory}=await inbox(t);
    const token=i=>String(i).padStart(32,'0');
    const attempt=i=>({headers:{'X-Invoice-Attempt':token(i)}});
    const status=(i,extra={},user)=>call({attempt:token(i),...extra},'/upload/status',user);
    const data=name=>Buffer.from('%PDF-1.7\nreissued-'+name+'\n%%EOF\n');
    const a=await upload('原始文件.pdf',data('a'),attempt(1));
    assert.equal(a.code,200);assert.equal(a.data.match,'new');
    assert.deepEqual((await status(1)).data,a.data);
    assert.equal((await status(1,{},await login('new'))).code,403);
    assert.equal((await status(1,{asUser:3})).code,409);
    assert.equal((await status(1,{attempt:'invalid'})).code,400);
    assert.equal((await status(2)).data.found,false);
    const b=await upload('改名.pdf',data('a'),attempt(2));
    assert(b.data.duplicate);assert.equal(b.data.match,'content');
    const c=await upload('重新导出.pdf',data('b'),attempt(3));
    assert(c.data.duplicate);assert.equal(c.data.match,'invoice');
    assert.equal(c.data.row.id,a.data.row.id);
    assert.equal((await status(3)).data.match,'invoice');
    const wrong=await upload('冲突.pdf',data('conflict'),attempt(4));
    assert.equal(wrong.code,409);assert.match(wrong.data.error,/金额/);
    assert.match((await status(4)).data.error,/金额/);
    const hint=(await status(8,{number:'01234567890123456789'})).data;
    assert(hint.hint.id===a.data.row.id&&!hint.row);
    const digest=createHash('sha256').update(data('a')).digest('hex');
    assert.equal((await status(9,{sha:digest})).data.match,'content');
    assert.equal((await list()).count,1);
    assert.equal(readdirSync(join(directory,'pdf')).length,1);
    assert.equal((await upload('空.pdf',Buffer.alloc(0),attempt(5))).code,400);
    assert.match((await status(5)).data.error,/0 字节/);
    assert.equal((await upload('坏.pdf','missing',attempt(6))).code,400);
    assert.match((await status(6)).data.error,/完整的 PDF/);
    assert.equal((await upload('坏.pdf','missing',attempt(6))).code,409);
  });
  test('发票归档 · 上传无需配置邮箱，复用邮件分类命名，重复导入保留核对结果并支持打包发送',async t=>{
    const {upload,list,call,login,http,owner,sent,directory}=await inbox(t);
    const raw=n=>Buffer.from('%PDF-1.7\n'+n+'\n%%EOF\n');
    assert.equal((await upload('原件.pdf',raw(5),{cookie:''})).code,401);
    const peer=await login('new');
    assert.equal((await upload('原件.pdf',raw(5),{cookie:peer})).code,403);
    assert.equal((await http('/api/account',{action:'directRole',manager:true,person:4,confirmed:true,revision:0},owner)).code,200);
    assert.equal((await upload('原件.pdf',raw(5),{cookie:await login('new')})).code,403);
    assert.equal((await upload('原件.pdf',raw(5),{asUser:4})).code,409);
    assert.equal((await upload('原件.pdf',raw(5),{headers:{Origin:'https://wrong.example.test'}})).code,403);
    assert.equal((await call(null,'/upload')).code,405);
    for(const [name,contents] of [['假.pdf','not a PDF'],['empty.pdf',''],['a.xml',raw(1)],['bad.pdf','%PDF-1.7\n1\n']]){
      assert.equal((await upload(name,contents)).code,400);
    }
    assert.equal((await list()).counts.all,0);
    assert.deepEqual(readdirSync(join(directory,'pdf')),[]);
    const [first,again]=await Promise.all([upload('原件.PDF',raw(1)),upload('同一份.pdf',raw(1))]);
    assert.equal(first.code,200);assert.equal(again.code,200);
    assert.deepEqual([first.data.duplicate,again.data.duplicate].sort(),[false,true]);
    const {row}=first.data;
    assert.equal(row.id,again.data.row.id);
    assert.equal(row.filename,'交通出行_2026-11-01_68.50元_12345671.pdf');
    assert.equal(row.sender,'手动上传');assert.equal(row.kind,'invoice');assert(!row.sha&&!row.account);
    assert.equal((await list('?q='+encodeURIComponent('手动上传'))).count,1);
    assert.equal((await upload('滴滴行程单.pdf',raw(6))).data.row.kind,'other');
    assert(!existsSync(sent));assert.equal((await list()).configured,false);
    assert.equal((await call({action:'edit',revision:0,id:row.id,rev:row.rev,kind:'invoice',category:'交通费',amount:'68.50',issued:row.issued,number:row.number})).code,200);
    const duplicate=await upload('重传.pdf',raw(1));
    assert(duplicate.data.duplicate);assert.equal(duplicate.data.row.filename,'交通费_2026-11-01_68.50元_12345671.pdf');
    assert.equal((await call({action:'save',revision:0,email,secret})).code,200);
    let after;
    for(let k=0;k<100;k++){after=await list();if(!after.collecting)break;await wait(100)}
    assert.equal(after.failure,null);assert.equal(after.count,5);
    assert.equal(after.rows.find(x=>x.id===row.id).category,'交通费');
    const mail=await upload('邮件重复.pdf',raw(2));
    assert(mail.data.duplicate);assert.match(mail.data.row.sender,/issuer/);
    const extra=await upload('原件.PDF',raw(5));
    assert(!extra.data.duplicate);assert.equal((await list()).count,6);
    const state=JSON.stringify((await http('/api/state',null,owner)).data);
    assert(!state.includes('12345671.pdf')&&!state.includes('原件.PDF'));
    const ready=await call({action:'prepare',ids:[extra.data.row.id,mail.data.row.id],to});
    assert.equal(ready.data.packed,true);assert(!existsSync(sent));
    assert.equal((await call({action:'send',to,ticket:ready.data.ticket,confirmed:true})).code,200);
    assert.deepEqual(JSON.parse(readFileSync(sent,'utf8'))[1].sort(),[raw(2).toString(),raw(5).toString()]);
  });

  test('发票归档 · 删除非电子发票后仅增量收取，换名重寄、重启和重新绑定不回填',async t=>{
    const {call,login,list,directory,sent}=await inbox(t);
    const events=name=>readFileSync(join(directory,name+'.log'),'utf8').trim().split('\n').map(Number);
    const settle=async()=>{
      for(let i=0;i<150;i++){
        const data=await list('?kind=other');
        if(!data.collecting)return data;
        await wait(80);
      }
      assert.fail('收取超时');
    };
    const cycle=async (action='collect',revision=1)=>{
      assert.equal((await call({action,revision,...(action==='save'?{email,secret}:{})})).code,200);
      return settle();
    };
    const first=await cycle('save',0);
    assert.deepEqual(first.counts,{all:15,invoice:5,other:10});
    const find=(type,name)=>first.rows.find(r=>r.type===type&&(!name||r.name===name));
    const pdf=find('pdf','报销单.pdf'),xml=find('file','invoice.xml'),other=find('pdf','滴滴出行行程单.pdf');
    const remote=find('remote'),bill=(await list()).rows[0];
    const action=rows=>({action:'deleteOther',confirmed:true,ids:rows.map(r=>r.id),revs:rows.map(r=>r.rev)});
    const chosen=action([pdf,xml]);
    assert.equal((await call(chosen,'',await login('new'))).code,403);
    for(const params of [{confirmed:false},{revs:[]},{ids:[pdf.id,pdf.id]},action([pdf,bill])]){
      assert.equal((await call({...chosen,...params})).code,400);
    }
    assert.equal((await call({...chosen,revs:[0,1]})).code,409);
    assert.equal((await call({...chosen,revision:0})).code,409);
    assert.equal((await call({action:'image',id:remote.id})).code,200);
    assert.equal((await call(action([remote,xml]))).code,409);
    const data=await list('?kind=other');
    assert.equal(data.count,10);
    const victims=data.rows.filter(r=>r.id!==other.id);
    assert.equal((await call(action(victims))).data.deleted,9);
    assert.equal((await call(action(victims))).code,409);
    assert.equal((await call(null,'/download?ids='+pdf.id)).code,404);
    assert.equal((await call(null,'/download?preview=1&ids='+remote.id)).code,404);
    assert.equal((await call(null,'/download?ids='+bill.id+','+xml.id+'&zip=1')).code,404);
    assert.equal((await call({action:'rescan'})).code,409);
    assert.deepEqual((await cycle()).counts,{all:6,invoice:5,other:1});
    assert.deepEqual(events('fetched'),[1,2,3,4,5]);
    writeFileSync(join(directory,'mail-tail'),'7');
    const next=await cycle();
    assert.deepEqual(next.counts,{all:7,invoice:5,other:2});
    assert.equal(next.skipped,0);assert.match(next.note,/已删除不再收取/);
    assert.deepEqual(next.rows.map(r=>r.name).sort(),['invoice.xml','滴滴出行行程单.pdf'].sort());
    assert.equal(next.rows.find(r=>r.name===xml.name).bytes,6);
    assert.deepEqual(events('fetched'),[1,2,3,4,5,6,7]);
    assert.deepEqual(events('search'),[1,6,6]);
    assert.equal((await call({action:'pause'})).code,200);
    await cycle('resume',2);
    await cycle('pause',3);
    assert.equal((await call({action:'remove',revision:4,confirmed:true})).code,200);
    assert.deepEqual((await cycle('save',5)).counts,next.counts);
    assert.deepEqual(events('search'),[1,6,6,8,8]);
    writeFileSync(join(directory,'epoch'),'99');
    assert.match((await cycle('collect',6)).failure,/邮件编号已重置/);
    assert.deepEqual(events('fetched'),[1,2,3,4,5,6,7]);
    assert(!existsSync(sent));
    const db=new DatabaseSync(join(directory,'archive.sqlite'));
    assert.equal(db.prepare('SELECT count(*) n FROM ignored_sources').get().n,10);
    assert.equal(db.prepare('SELECT count(*) n FROM mail_scans').get().n,7);
    db.close();
  });
  test('发票归档 · 旧 PDF 不会重建，文件回收保留共享内容，增量进度跨重启延续',async t=>{
    const {s}=await armed(t);
    const opts={live:()=>true,can:()=>true};
    let archive=openInvoices(s.dir,opts);
    const root=join(s.dir,'invoices'),db=new DatabaseSync(join(root,'archive.sqlite'));
    const body=Buffer.from('%PDF-1.7\ntrip\n%%EOF'),sha=createHash('sha256').update(body).digest('hex');
    const path=join(root,'pdf',sha+'.pdf');
    writeFileSync(path,body);
    db.prepare('INSERT INTO pdfs VALUES(?,?,?,?,?,?,?)').run(83,'2026-11-01T11:00:00','a','行程单.pdf',body.length,sha,email);
    db.exec("INSERT INTO scanned VALUES('inbox@example.test/3',1,0); INSERT INTO mail_scans VALUES('inbox@example.test/3',3,0)");
    archive.close();archive=openInvoices(s.dir,opts);
    await archive.collect();
    const pic=Buffer.from('shared'),hash=createHash('sha256').update(pic).digest('hex');
    const image=join(root,'objects',hash);
    writeFileSync(image,pic);
    for(const url of ['a','b'])db.prepare("INSERT INTO entries(received,name,type,kind,rule,source,bytes,sha) VALUES('2026-12-01','图片','image','other','图片附件',?,6,?)").run(url,hash);
    const id=db.prepare("SELECT id FROM entries WHERE source='a'").get().id;
    await archive.change({action:'deleteOther',ids:[83,id],revs:[0,0],confirmed:true,revision:0});
    assert(existsSync(path));
    db.exec('UPDATE discarded_files SET expires=0');
    archive.close();archive=openInvoices(s.dir,opts);
    await archive.collect();
    assert(!existsSync(path)&&existsSync(image));
    assert.equal(db.prepare('SELECT count(*) n FROM pdfs').get().n,0);
    assert.equal(db.prepare('SELECT count(*) n FROM entries').get().n,1);
    assert.equal(db.prepare('SELECT count(*) n FROM ignored_sources').get().n,2);
    archive.close();db.close();
    execFileSync('python3',['-B','-c',String.raw`
import os,sqlite3,sys
from unittest.mock import patch
import invoice_mail as m
os.chdir(sys.argv[1])
class Client:
    def response(self,arg):return arg,[b'3']
    def uid(self,op,a,q):
        assert op=='SEARCH'
        searches.append(q)
        return 'OK',[b'1 2 3 4 5']
seen=[]
searches=[]
def fake(client,uid):
    seen.append(int(uid))
    return (None,None)
m.BATCH=1
with patch.object(m,'pdf_parts',lambda *a:None),patch.object(m,'fetch',fake),patch.object(m,'archive',lambda *a:(0,0,0,0)):
    for _ in range(4):
        db=sqlite3.connect('archive.sqlite')
        m.sync(Client(),db,'inbox@example.test')
        db.close()
assert seen==[2,4,5] and searches==['UID 1:*','UID 3:*','UID 5:*','UID 6:*'],(seen,searches)
`,root]);
  });
  test('发票归档 · 历史多附件、同名去重、私密配置、打包、单一收件人及一次性确认',async t=>{
    const {call,list,sent,directory,http,owner,s}=await inbox(t);
    const save={action:'save',revision:0,email,secret};
    const bad=await call({...save,secret:'do-not-echo'});
    assert.equal(bad.code,502);assert(!JSON.stringify(bad).includes('do-not-echo'));
    assert.equal((await call(save)).code,200);
    let data;
    for(let k=0;k<80;k++){data=await list();if(!data.collecting)break;await wait(100)}
    assert.equal(data.failure,null);assert.equal(data.count,5);
    assert.equal(data.skipped,0);assert.match(data.note,/重复 2/);assert.match(data.note,/仅取发票 1 封/);
    // UID 4 now precedes UID 5, so the link common to both keeps sender 4.
    assert.equal((await list('?kind=other&q=issuer5')).count,5);
    assert.equal((await list('?kind=other&q=issuer4')).count,5);
    for(const value of ['skip','%PDF-1.7\n9\n%%EOF\n','GIF89a-skip','do-not-store']){
      const sha=createHash('sha256').update(value).digest('hex');
      assert(!existsSync(join(directory,'pdf',sha+'.pdf'))&&!existsSync(join(directory,'objects',sha)));
    }
    assert.deepEqual(data.counts,{all:15,invoice:5,other:10});
    assert.deepEqual(data.selection.map(r=>r.amount),Array(5).fill('68.50'));
    assert(data.rows.every(i=>/^交通出行_2026-11-01_68\.50元_1234567\d\.pdf$/.test(i.filename)));
    const other=await list('?kind=other');
    assert.deepEqual(other.rows.filter(i=>i.type==='link').map(i=>i.href).sort(),
      ['https://example.test/receipt?id=9','https://example.test/view?n=1&a=2']);
    assert.deepEqual(other.rows.filter(i=>i.type==='pdf').map(i=>i.name).sort(),['报销单.pdf','滴滴出行行程单.pdf']);
    assert.equal(other.rows.filter(i=>i.type==='image').length,2);
    assert.equal(other.rows.filter(i=>i.type==='file').length,3);
    assert.equal((await call({action:'prepare',to,ids:[data.rows[0].id,other.rows[0].id]})).code,400);
    assert.equal((await call(null,'/download?preview=1&ids='+data.rows[0].id)).code,400);
    const remote=other.rows.find(i=>i.type==='remote');
    assert.equal((await call({action:'image',id:remote.id})).code,200);
    assert.equal((await list('?kind=other')).rows.filter(i=>i.type==='image').length,3);
    const pdf=other.rows.find(i=>i.type==='pdf');
    const edit={action:'edit',id:pdf.id,rev:0,kind:'invoice',category:'住宿',amount:'105.1',issued:'2026-10-01',number:'01234567'};
    for(const invalid of [{category:'../'}, {amount:'1.999'}, {issued:'2026-02-30'}, {id:remote.id}]){
      assert([400,409].includes((await call({...edit,...invalid})).code));
    }
    assert.equal((await call(edit)).data.filename,'住宿_2026-10-01_105.10元_01234567.pdf');
    assert.equal((await call(edit)).code,409);
    const expired=await call({action:'prepare',to,ids:[pdf.id]});
    assert.equal((await call({...edit,rev:1,kind:'other'})).data.filename,pdf.name);
    assert.equal((await call({action:'send',ticket:expired.data.ticket,to,confirmed:true})).code,409);
    assert.equal((await call({action:'rescan'})).code,409);
    assert.equal((await call({action:'collect'})).code,200);
    for(let k=0;k<80;k++){data=await list();if(!data.collecting)break;await wait(100)}
    assert.equal(data.counts.all,15);
    assert.equal((await list('?kind=other')).rows.find(r=>r.id===pdf.id).rule,'人工核对');
    assert.equal((await list('?month=2026-11')).count,2);
    // UID 3 repeats the last invoice from UID 2.
    assert.equal((await list('?q=issuer2')).count,3);
    assert.equal((await list('?q=issuer3')).count,0);
    assert(data.rows.every(i=>i.received.endsWith('02T02:30:00')&&!i.name.includes('/')));
    assert(!JSON.stringify(data).includes(secret));
    const state=JSON.stringify((await http('/api/state',null,owner)).data);
    assert(!state.includes(email)&&!state.includes('issuer2')&&!state.includes('电子发票.PDF'));
    for(const name of readdirSync(directory).filter(i=>i.startsWith('archive.sqlite')))assert(!readFileSync(join(directory,name)).includes(secret));
    const ids=data.rows.map(r=>r.id);
    assert.equal((await call(null,'/download?ids=1,1')).code,400);
    assert.equal((await call(null,'/download?ids=1,900')).code,404);
    assert.equal((await call({action:'collect'})).code,200);
    for(let k=0;k<80;k++){data=await list();if(!data.collecting)break;await wait(100)}
    assert.match(data.note,/检查 0 封/);
    assert.equal(data.count,5);
    for(const dest of ['bad@example.test,a@example.test','a@example.test\r\nBcc:b@c.test','','#','a@example.test\n']){
      assert.equal((await call({action:'prepare',ids,to:dest})).code,400);
    }
    const ready=await call({action:'prepare',ids,to});
    assert(ready.data.packed);assert.equal(ready.data.parts[0].length,5);assert(!existsSync(sent));
    const send={action:'send',ticket:ready.data.ticket,to,confirmed:true};
    for(const edit of [{to:'other@example.test'},{confirmed:false}]){
      assert.equal((await call({...send,...edit})).code,409);
    }
    assert(!existsSync(sent));
    assert.deepEqual((await list()).deliveryCounts,{all:5,sent:0,unsent:5});
    assert.equal((await call(send)).code,200);
    assert.equal((await call(send)).code,409);
    assert.deepEqual((await list('?delivery=sent')).deliveryCounts,{all:5,sent:5,unsent:0});
    assert.equal((await list('?delivery=unsent')).count,0);
    assert.equal((await call({action:'prepare',ids,to,onlyUnsent:true})).code,409);
    const values=JSON.parse(readFileSync(sent,'utf8').trim());
    assert.equal(values[0],to);assert.equal(new Set(values[1]).size,5);
    const db=new DatabaseSync(join(directory,'archive.sqlite'));
    for(let i=10;i<=42;i++){
      const body='%PDF-1.7\n'+i+'\n%%EOF\n',sha=createHash('sha256').update(body).digest('hex');
      writeFileSync(join(directory,'pdf',sha+'.pdf'),body);
      db.prepare("INSERT INTO entries(received,sender,name,bytes,sha,account,source,type,kind,filename,rule) VALUES(?,?,?,?,?,?,?,'pdf','invoice','发票.pdf','人工核对')")
        .run('2026-10-02T09:05:00','sender','发票.pdf',body.length,sha,email,sha);
    }
    db.close();
    const more=await call({action:'prepare',packed:false,ids:(await list()).rows.map(r=>r.id),to:'partial@example.test'});
    assert.deepEqual(more.data.parts.map(a=>a.length),[30,8]);
    const part=await call({...send,to:more.data.to,ticket:more.data.ticket});
    assert.equal(part.code,502);assert.match(part.data.error,/已确认提交 1\/2/);
    const log=(await list()).deliveries[0];
    assert.equal(log.sent,30);assert.equal(log.status,'unknown');
    assert.equal(log.check.length,8);
    const confirmed=await list('?delivery=sent'),remaining=await list('?delivery=unsent');
    assert.deepEqual(confirmed.deliveryCounts,{all:38,sent:30,unsent:8});
    assert(confirmed.rows.every(r=>r.sentAt&&!r.needsCheck));
    assert.equal(remaining.count,8);
    assert(remaining.rows.every(r=>!r.sentAt&&r.needsCheck));
    assert.deepEqual(remaining.rows.map(r=>'#'+r.id+' '+r.filename),log.check);
    const resend=await call({action:'prepare',ids:[confirmed.rows[0].id,remaining.rows[0].id],to});
    assert.deepEqual(resend.data.prior,{sent:1,uncertain:1});
    const draft=await call({action:'prepare',ids:[remaining.rows[0].id],to,onlyUnsent:true});
    assert.equal(draft.code,200);
    // Another window submits the same invoice between preparation and confirmation.
    const parallel=new DatabaseSync(join(directory,'archive.sqlite'));
    parallel.prepare("INSERT INTO deliveries(at,recipient,ids,parts,count,done,sent,status) VALUES(?,?,?,1,1,1,1,'sent')")
      .run('2026-12-30T19:00:00',to,JSON.stringify([remaining.rows[0].id]));
    parallel.close();
    assert.equal((await call({...send,ticket:draft.data.ticket})).code,409);
    assert.equal((await list('?delivery=unsent')).count,7);
    assert.equal((await call({action:'pause'})).code,200);
    assert.equal((await call(save)).code,409);
    assert.equal((await call({action:'remove',revision:2,confirmed:true})).code,200);
    assert.equal((await list()).configured,false);assert.equal((await list()).count,38);
    execFileSync(process.execPath,['--disable-warning=ExperimentalWarning','ops/backup.mjs'],{env:{...process.env,WORK_DIR:s.dir}});
    assert(readdirSync(join(s.dir,'snapshot')).some(i=>i.startsWith('invoice-')));
    assert.deepEqual(splitMail([{bytes:12*1024**2},{bytes:1}]).map(r=>r.length),[1,1]);
  });
  test('发票归档 · 全量发送筛选跨页、跨最近十批，重复发送和更名仍按文件标记',async t=>{
    const {directory,list,call}=await inbox(t);
    const db=new DatabaseSync(join(directory,'archive.sqlite'));
    const add=db.prepare("INSERT INTO entries(received,sender,name,filename,bytes,sha,source,type,kind,rule) VALUES(?,?,?,?,?,?,?,'pdf','invoice','人工核对')");
    const log=db.prepare("INSERT INTO deliveries(at,recipient,ids,parts,count,done,sent,status) VALUES(?,?,?,1,?,1,?,'sent')");
    const fileIds=[];
    for(let i=0;i<83;i++){
      const sha=createHash('sha256').update(String(i)).digest('hex');
      const name='打车'+i+'.pdf',month=i<64?'11':'12';
      fileIds.push(add.run('2026-'+month+'-09T09:00:00','测试',name,name,12,sha,sha).lastInsertRowid);
    }
    log.run('2026-12-01T10:22:00',to,JSON.stringify(fileIds.slice(0,57)),57,57);
    for(let i=0;i<12;i++)log.run('2026-12-02T10:'+String(20+i)+':00',to,JSON.stringify([fileIds[0]]),1,1);
    db.close();
    const all=await list(),sentList=await list('?delivery=sent'),next=await list('?delivery=sent&page=2');
    assert.equal(all.deliveries.length,10);
    assert.deepEqual(all.deliveryCounts,{all:83,sent:57,unsent:26});
    assert.equal(sentList.rows.length,50);assert.equal(next.rows.length,7);
    assert.equal(sentList.selection.length,57);assert.equal(sentList.bytes,57*12);
    assert.deepEqual(sentList.selection.map(x=>x.id),fileIds.slice(0,57).reverse());
    assert.equal(next.rows.at(-1).sentAt,'2026-12-02T10:31:00');
    assert.equal((await list('?delivery=unsent&month=2026-11')).count,7);
    assert.equal((await list('?delivery=unsent&month=2026-12')).count,19);
    assert.equal((await list('?delivery=sent&q='+encodeURIComponent('打车3.pdf'))).count,1);
    assert.equal((await call(null,'?delivery=wrong')).code,400);
    assert.equal((await call(null,'?kind=other&delivery=sent')).code,400);
    const change={action:'edit',revision:0,id:fileIds[0],category:'餐饮',issued:'2026-12-09',amount:'80',number:'12345678'};
    assert.equal((await call({...change,rev:0,kind:'other'})).code,200);
    assert.equal((await list('?delivery=sent')).count,56);
    assert.equal((await call({...change,rev:1,kind:'invoice'})).code,200);
    const corrected=await list('?delivery=sent&q=12345678');
    assert.equal(corrected.rows[0].sentAt,'2026-12-02T10:31:00');
    assert.equal(corrected.selection[0].amount,'80.00');
  });
  test('发票归档 · 链接和二维码分流、跨站限制、购方候选和验证码边界',()=>{
    execFileSync('python3',['-IB','-c',String.raw`
from pathlib import Path
import sys, socket
sys.path.insert(0,str(Path.cwd()))
from unittest.mock import patch
from invoice_content import Body
from invoice_sources import classify, host_of, route, request, Stop, Page, fetch, STORE
from invoice_decode import buyer, buyer_details
from invoice_sources import suggest, save_pdf
from invoice_pdf import fields
from unittest.mock import Mock
tax='T'*18
sample='购买方信息 名称：测试购方有限公司 统一社会信用代码/纳税人识别号：'+tax+' 销售方信息 名称：销售公司'
assert buyer(sample)==('测试购方有限公司',tax)
assert buyer(sample.replace('购买方','销售方')) is None
# Only older records carry a clear buyer, after a damaged document.
def read_doc(n):
    if n==23: raise ValueError()
    return sample if n>=34 else '电子发票'
expected=dict(title='测试购方有限公司',tax=tax,evidence=6)
assert buyer_details(list(range(40)),read_doc)==expected
assert not buyer_details([34,34],read_doc)
assert not buyer_details([0,1,2],lambda n:sample.replace(tax,'X'*18) if n==2 else sample)
db=Mock()
db.execute.return_value=[{'sha':format(i,'064x')} for i in range(40)]
with patch('invoice_sources.inspect_file',return_value=expected) as inspect:
    assert suggest(db)==expected
    assert inspect.call_count==1 and len(inspect.call_args.kwargs['paths'])==40
with patch('invoice_sources.inspect_file',return_value={'error':'timeout'}):
    assert suggest(db)['incomplete'] and not suggest(db)['tax']
assert fields('','test.pdf')['noText']
assert not fields('交易记录','test.pdf')['noText']
for outcome,reason in [('ignored','此前已删除'),('noText','未能读取 PDF 文字'),('notInvoice','未找到足够的发票字段')]:
    with patch('invoice_content.pdf_result',return_value={'kind':'other','ignored':outcome=='ignored','noText':outcome=='noText'}):
        try: save_pdf(db,{},b'%PDF-1.4 ... %%EOF')
        except Stop as e: assert reason in str(e)
        else: raise AssertionError('unexpected filing')
site='merchant.example.test'
url='https://'+site+'/invoice/view'
for bad in ['http://merchant.example.test/','https://a:b@example.test/', 'https://127.0.0.1/',
            'https://example.test:8080/', 'https://example.test/unsubscribe', 'https://example.test/%E9%80%80%E8%AE%A2']:
    assert host_of(bad)==''
assert host_of('https://dppt.jiangsu.chinatax.gov.cn:8443/v/x')=='dppt.jiangsu.chinatax.gov.cn'
assert host_of('https://dppt.jiangsu.chinatax.gov.cn.example.test:8443/v/x')==''
assert route('https://example.test/offer')[0]=='misc'
assert route('https://example.test/invoice/scan/k.do?s=abc')[0]=='apply'
body=Body()
body.feed('<a href="https://example.test/one">申请开票</a><a href="https://example.test/two">下载 PDF</a><a href="https://example.test/three">退订</a>')
assert list(body.intent.values())==['apply','get','ignore']
for value,stage in [({'codes':[url]},'get'),({'codes':['01,10,123']},'review'),({'codes':['javascript:x']},'review'),
                    ({'codes':[url,url+'extra']},'review'),({'error':'failed'},'review'),({'codes':['http://weixin.qq.com/x']},'misc')]:
    with patch('invoice_sources.inspect_file',return_value=value):
        assert classify(dict(type='image',rule='图片',bytes=3000,sha='a'*64))[0]==stage
def denied(action):
    try: action()
    except Stop: return
    raise AssertionError('allowed unexpectedly')
with patch.object(socket,'getaddrinfo',return_value=[(None,None,None,None,('169.254.169.254',443))]),patch.object(socket,'create_connection',side_effect=AssertionError):
    denied(lambda:request(url,site))
with patch('invoice_sources.request',return_value=('https://another.example.test/abc',b'')) as req:
    denied(lambda:fetch(url,site))
    assert req.call_count==1
denied(lambda:Page(url,'输入验证码'.encode()))
denied(lambda:Page(url,b'<a href="a.pdf">PDF</a><a href="b.pdf">PDF</a>').pdf(site))
form='<form method=post action="/invoice/issue">申请开票<input type=hidden name=orderId value=1234><input name=buyerName><input name=taxId></form>'
assert Page(url,form.encode()).fields(site)['order']=='1234'
for changed in [form.replace('/invoice/issue','https://x.test/invoice/issue'), form.replace('taxId','unknown'),
                form.replace('orderId','password'),form.replace('method=post','method=get'),form.replace('申请开票','申请开票 同意条款')]:
    assert not Page(url,changed.encode()).fields(site)
`]);
  });
  const merchant='merchant.example.test';
  async function newSources(box,paths){
    const {directory,call,list}=box;
    const db=new DatabaseSync(join(directory,'archive.sqlite'));
    const add=db.prepare("INSERT INTO entries(received,sender,name,filename,bytes,sha,account,source,type,kind,rule,href) "+
      "VALUES('2026-12-25T09:01:00','测试商户',?,?,?,?,?,?,'link','other','正文链接',?)");
    for(const path of paths){
      const url='https://'+merchant+'/'+path,bytes=Buffer.from(url+'\n'),name=path.replaceAll('/','_')+'.txt';
      const sha=createHash('sha256').update(bytes).digest('hex');
      writeFileSync(join(directory,'objects',sha),bytes);
      add.run(name,name,bytes.length,sha,email,sha,url);
    }
    db.close();
    assert.equal((await call({action:'save',revision:0,email,secret})).code,200);
    for(let i=0;i<120;i++){
      const result=await list('?kind=other');
      if(!result.processing&&!result.collecting)return result;
      await wait(100);
    }
    assert.fail('来源初始化超时');
  }
  test('发票归档 · 指定网站只读取票、来源关联、加密抬头、一次确认和提交中断不重发',async t=>{
    const box=await inbox(t);
    const {directory,call,list,login}=box;
    const states=await newSources(box,['invoice/view','download/two.pdf','invoice/apply/order1','invoice/apply/order2','invoice/verify','news']);
    const log=join(directory,'portal.log'),requests=()=>readFileSync(log,'utf8').trim().split('\n');
    assert(!existsSync(log));assert.equal(states.states.apply,2);
    const apply=await list('?kind=other&state=apply');
    assert.equal(apply.count,2);assert.equal(apply.selection.length,2);
    const source=n=>apply.rows.find(x=>x.sourceUrl.endsWith(n));
    const action=n=>({id:source(n).id,rev:source(n).rev});
    assert.equal((await call({action:'form',...action('order1')})).code,409);
    const pref={action:'storePreferences',title:'测试购方有限公司',tax:'T'.repeat(18),sites:[merchant],approved:true,confirmed:true,version:0};
    assert.equal((await call({...pref,sites:['unrelated.example.test']})).code,400);
    assert.equal((await call({...pref,confirmed:false})).code,400);
    assert.equal((await call(pref,'',await login('new'))).code,403);
    assert.equal((await call(pref)).code,200);
    async function settle(){
      for(let i=0;i<100;i++){
        const a=await list('?kind=other');
        if(!a.processing&&!a.collecting)return a;
        await wait(80);
      }
      assert.fail('取票未结束');
    }
    const results=await settle();
    assert(!results.sourceError);assert.equal(results.states.done,2);
    assert(!JSON.stringify(results).includes(pref.tax));
    const done=await list('?kind=other&state=done');
    assert.equal(done.rows[0].resultId,done.rows[1].resultId);
    assert.equal((await list()).count,6);
    assert(!requests().some(x=>x.includes('news')||x.startsWith('POST')));
    assert.match(results.rows.find(x=>x.sourceUrl?.endsWith('verify')).detail,/验证码/);
    const before=requests().length;
    await call({action:'collect'});await settle();
    assert.equal(requests().length,before);
    assert.equal((await call({action:'preferences'})).data.buyer.tax,pref.tax);
    assert(!readFileSync(join(directory,'archive.sqlite')).includes(pref.tax));
    assert.equal((await call({action:'storePreferences',...pref})).code,409);
    for(const n of ['order1','order2']){
      const preview=await call({action:'form',...action(n)});
      assert.equal(preview.data.order,n);
      assert.equal(preview.data.values.title,pref.title);
      const submit={action:'issue',...action(n),ticket:preview.data.ticket,confirmed:true};
      assert.equal((await call({...submit,confirmed:false})).code,409);
      const issued=await call(submit);
      assert.equal(issued.data.state,n==='order1'?'done':'pending');
      assert.equal((await call(submit)).code,409);
    }
    await call({action:'collect'});await settle();
    assert.equal(requests().filter(s=>s.startsWith('POST')).length,2);
    assert.equal((await list('?kind=other&state=pending')).count,1);
    assert.equal((await list()).count,7);
    const invoiceId=(await list()).rows[0].id;
    assert.equal((await call({action:'associate',...action('order2'),invoiceId,confirmed:true})).code,200);
    assert.equal((await list('?kind=other&state=pending')).count,0);
  });
  const buyer={title:'测试企业有限公司',tax:'91'+'0'.repeat(15)+'A'};
  function doc(index,line,amount='68.50',name=buyer.title,issued='2026年11月1日'){
    return Buffer.from(['%PDF-1.7','audit','电子发票（普通发票）','发票号码：'+String(index).padStart(20,'7'),
      '开票日期：'+issued,'购买方信息 名称：'+name+' 统一社会信用代码/纳税人识别号：'+(name===buyer.title?buyer.tax:''),
      '销售方信息 名称：虚构商户有限公司 统一社会信用代码/纳税人识别号：91'+'0'.repeat(15)+'B',
      line,'价税合计（小写）￥'+amount,'%%EOF'].join('\n'));
  }
  const auditUpload=async(box,index,line,amount,name)=>{
    // Uploads receive today's Beijing timestamp. Keep ordinary cases in that same year.
    const issued=today().slice(0,4)+'年1月1日';
    const v=await box.upload('审核样例'+index+'.pdf',doc(index,line,amount,name,issued));
    assert.equal(v.code,200);return v.data.row;
  };
  const buyerSet=async(box,revision=0)=>{
    assert.equal((await box.call({action:'storePreferences',version:0,revision,sites:[],confirmed:true,...buyer})).code,200);
  };
  test('发票归档 · 税务风险看购方与票面，抵扣提示独立于报销结论，修复混合类目',()=>{
    execFileSync('python3',['-IB','-c',String.raw`
import sys
from pathlib import Path
sys.path.insert(0,str(Path.cwd()))
from invoice_review import evidence
from invoice_pdf import fields
buyer=dict(title='测试企业有限公司',tax='91'+'0'*15+'A')
def case(item,kind=None,head='测试企业有限公司',tax=buyer['tax'],suffix='',received='2026-12-25'):
    text='电子发票 发票号码：12345678 开票日期：2026年12月20日\n购买方信息 名称：'+head+' 纳税人识别号：'+tax+'\n销售方信息 名称：商家有限公司 纳税人识别号：91'+'0'*15+'B\n'+item+'\n价税合计（小写）￥72.20\n'+suffix
    f=fields(text,'餐饮.pdf')
    if kind:assert f['category']==kind,f
    return evidence(text,dict(f,received=received),buyer)
assert case('*交通运输服务*客运服\n务费\n快递','交通出行')['level']==0
assert case('*物流服务*快递','物流快递')['level']==0
assert case('*纸制品*纸袋\n*美容护肤品*防晒','美容护肤')['level']==2
assert case('*生产生活服务*代订机票','机票')['level']==0
assert case('*生产生活服务*配送服务','配送服务')['level']==0
assert case('*生产生活服务*住宿费','住宿')['level']==0
food=case('*生产生活服务*餐饮','餐饮')
assert food['level']==0 and any('不得抵扣' in tip for tip in food['tips'])
assert case('*生产生活服务*餐饮',received='2027-01-01')['level']==1
assert case('*电信服务*话费',suffix='账期 202512-202609')['level']==1
assert case('*服装*羽绒服')['level']==2
assert case('*水果*水果\n*肉及肉制品*肉类')['level']==2
assert case('*生活服务*餐费',head='其他单位有限公司')['level']==3
assert case('*生活服务*餐费',tax='9'*18)['level']==3
assert case('*生活服务*餐费',head='顾客(个人)',tax='')['level']==3
assert case('*软件*开发',suffix='已作废')['level']==3
`]);
  });
  test('发票归档 · 全量审核、追加、人工优先、重复线索、风险与发送联动',async t=>{
    const box=await inbox(t),{list,call,directory,sent}=box;
    assert.equal((await call({action:'save',revision:0,email,secret})).code,200);
    for(let k=0;k<100;k++){const r=await list();if(!r.collecting&&!r.processing)break;await wait(100)}
    await buyerSet(box,1);
    const first=await auditUpload(box,1,'*餐饮服务*餐费');
    const item=async id=>(await list()).rows.find(r=>r.id===id);
    const decide=(r,decision,note='')=>({action:'auditDecision',confirmed:true,id:r.id,auditRevision:r.audit.revision,decision,note});
    const r=await item(first.id);
    assert.equal(r.audit.risk,'normal');
    assert((await list('?decision=eligible')).rows.some(v=>v.id===first.id));
    const accept=decide(r,'approved');
    assert.equal((await call({...accept,confirmed:false})).code,400);
    assert.equal((await call(accept)).code,200);
    assert.equal((await call(accept)).code,409);
    assert.equal((await list('?decision=approved&risk=normal&delivery=unsent')).count,1);
    const second=await auditUpload(box,2,'*餐饮服务*餐费');
    const similar=await item(first.id);
    assert.equal(similar.audit.risk,'normal');assert.equal(similar.audit.state,'approved');assert(similar.audit.manual);
    assert.equal(similar.audit.autoRisk,'high');
    assert.deepEqual(similar.audit.peers,[second.id]);
    assert((await list('?decision=eligible')).rows.some(v=>v.id===first.id));
    assert(!(await list('?decision=attention')).rows.some(v=>v.id===first.id));
    assert.match(similar.audit.autoReasons[0],/同一销方/);
    assert(!similar.audit.reasons[0].includes('同一销方'));
    assert.equal((await item(second.id)).audit.risk,'high');
    assert.deepEqual((await call({action:'prepare',to,ids:[first.id]})).data.warnings,[]);
    assert.equal((await call(decide(similar,'pending'))).code,200);
    assert.equal((await item(first.id)).audit.risk,'high');
    const blocked=await auditUpload(box,3,'*美容护肤品*面霜\n*纸制品*包装','58.00','顾客(个人)');
    const b=await item(blocked.id);
    assert.equal(b.audit.risk,'block');assert.equal(b.category,'美容护肤');
    assert.equal((await call(decide(b,'unrecognized'))).code,400);
    const mail=await call({action:'prepare',to,ids:[first.id,blocked.id]});
    assert.equal(mail.data.attention,true);assert.equal(mail.data.warnings.length,2);
    const send={action:'send',to,ticket:mail.data.ticket,confirmed:true};
    assert.equal((await call(send)).code,409);
    assert.equal((await call(decide(b,'excluded','个人消费'))).code,200);
    assert.equal((await call({...send,risksConfirmed:true})).code,409);assert(!existsSync(sent));
    const selected=await list('?risk=block&decision=excluded&delivery=unsent');
    assert.equal(selected.count,1);assert.equal(selected.riskCounts.block,1);assert.equal(selected.selection[0].amount,'58.00');
    const latest=selected.rows[0];
    const log=await call({action:'auditHistory',id:latest.id,auditRevision:latest.audit.revision});
    assert.equal(log.data.rows[0].actor,1);assert.equal(log.data.rows[0].note,'个人消费');
    assert.equal((await call(decide(latest,'approved'))).code,200);
    const approved=await item(blocked.id);
    assert.equal(approved.audit.risk,'normal');assert.equal(approved.audit.autoRisk,'block');
    assert.equal(approved.audit.note,'');
    assert.equal((await list('?decision=manual&risk=normal')).count,1);
    assert.equal((await list('?decision=approved&risk=block')).count,0);
    const safe=await call({action:'prepare',to,ids:[blocked.id]});
    assert.deepEqual(safe.data.warnings,[]);assert(!safe.data.attention);
    assert.equal((await call(decide(approved,'high'))).code,200);
    const changed=await call({action:'prepare',to,ids:[blocked.id]});
    assert.equal(changed.data.attention,true);
    assert.equal(changed.data.warnings[0].risk,'high');
    assert.equal(changed.data.warnings[0].reason,'人工标为高风险');
    assert.equal((await call({action:'send',to,ticket:safe.data.ticket,confirmed:true})).code,409);
    assert(!existsSync(sent));
    assert.equal((await call(decide(await item(blocked.id),'pending'))).code,200);
    assert.equal((await item(blocked.id)).audit.risk,'block');
    assert.equal((await call({action:'edit',id:second.id,rev:second.rev,kind:'other'})).code,200);
    assert.equal((await item(first.id)).audit.risk,'normal');
    assert.equal((await call(null,'?risk=untrusted')).code,400);
    assert.equal((await call(null,'?kind=other&decision=approved')).code,400);
    const db=new DatabaseSync(join(directory,'archive.sqlite'));
    assert.equal(db.prepare("SELECT count(*) AS n FROM invoice_decisions").get().n,6);
    assert(!JSON.stringify(db.prepare("SELECT * FROM invoice_evidence").all()).includes(buyer.tax));
    db.close();
  });
  test('发票归档 · 历史全量、跨页筛选、脱敏建议和确认历史跨重启保留',async t=>{
    const {s}=await armed(t);
    let asked,reads=0;
    const opts={live:()=>true,can:()=>true,advise:async v=>{asked=v;return {advice:'查看审批单'}},
      run:async(root,job)=>{
        assert.equal(job.action,'audit');reads+=job.items.length;
        return {results:job.items.map(i=>({category:'交通出行',level:2,reasons:['模拟核对'],tags:['交通出行'],tips:[]}))};
      }};
    const open=()=>openInvoices(s.dir,opts);
    let archive=open();
    const db=new DatabaseSync(join(s.dir,'invoices','archive.sqlite'));
    const add=db.prepare("INSERT INTO entries(received,sha,source,name,filename,amount,type,kind,category,rule) VALUES('2026-12-01',?,?,'a.pdf','a.pdf','1.20','pdf','invoice','物流快递',?)");
    for(let i=0;i<58;i++)add.run(String(i).padStart(64,'0'),'item'+i,i===0?'人工核对':'票面文字');
    await archive.audit();assert.equal(reads,58);
    const list=()=>archive.list(new URLSearchParams('risk=high&decision=pending'));
    assert.equal(list().selection.length,58);assert.equal(list().rows.length,50);
    assert.equal(db.prepare('SELECT category FROM entries WHERE id=1').get().category,'物流快递');
    assert.equal(db.prepare('SELECT count(*) n FROM entries WHERE category=?').get('交通出行').n,57);
    const target=list().rows[0];
    const call=p=>archive.change({asUser:1,revision:0,id:target.id,auditRevision:target.audit.revision,...p},'sid',()=>{});
    await assert.rejects(call({action:'auditAdvice',scene:'客户接待'}));
    await assert.rejects(call({action:'auditAdvice',scene:'任意资料',consent:true}));
    assert.equal(asked,undefined);
    await call({action:'auditAdvice',scene:'日常办公',consent:true,note:'切勿传送这段文字'});
    assert.deepEqual(asked,{场景:'日常办公',费用类型:['交通出行'],风险等级:'high',存在相近票据:false});
    await call({action:'auditDecision',confirmed:true,decision:'hold',note:'缺少订单'});
    archive.close();archive=open();await archive.audit();assert.equal(reads,58);
    assert.equal(list().count,57);
    const held=archive.list(new URLSearchParams('decision=hold')).rows[0];
    assert.equal(held.audit.note,'缺少订单');assert.equal(held.audit.risk,'explain');assert.equal(held.audit.autoRisk,'high');
    archive.close();db.close();
  });

  test('发票归档 · 人工分类无需意见，历史记录优先且重审、刷新、重启保留，恢复使用最新自动判断',async t=>{
    const {s}=await armed(t);
    let level=1;
    const open=()=>openInvoices(s.dir,{live:()=>true,can:()=>true,run:async(root,job)=>({
      results:job.items.map(()=>({level,tags:[],reasons:['自动依据 '+level],tips:[]}))
    })});
    let archive=open();
    const db=new DatabaseSync(join(s.dir,'invoices','archive.sqlite'));
    db.exec("INSERT INTO entries(received,sha,source,name,filename,amount,type,kind,category,rule) "+
      "VALUES('2026-12-01','abc','item','a.pdf','a.pdf','12.00','pdf','invoice','通讯','票面文字')");
    // Simulate an existing confirmation that predates this release.
    db.exec("INSERT INTO invoice_decisions(item,basis,actor,at,decision,note,risk,reasons) "+
      "VALUES(1,'old',1,'2026-12-01','approved','旧说明','explain','[]')");
    const list=(params='')=>archive.list(new URLSearchParams(params));
    const current=()=>list().rows[0].audit;
    const set=decision=>archive.change({asUser:1,revision:0,id:1,confirmed:true,
      action:'auditDecision',auditRevision:current().revision,decision},'sid',()=>{});
    await archive.audit();
    assert.equal(current().risk,'normal');assert.equal(current().note,'旧说明');
    assert.equal(list('decision=eligible').count,1);
    for(const [choice,risk,state] of [['block','block','pending'],['explain','explain','pending'],['hold','explain','hold'],
      ['excluded','block','excluded'],['approved','normal','approved'],['high','high','pending']]){
      await set(choice);
      const a=current();
      assert(a.manual);assert.equal(a.state,state);assert.equal(a.risk,risk);assert.equal(a.note,'');
      assert.equal(list('risk='+risk+'&decision=manual').count,1);
      assert.equal(list('decision=eligible').count,Number(choice==='approved'));
      assert.equal(list('decision=attention').count,Number(state==='pending'));
    }
    const prev=current().revision;
    level=0;
    db.exec("UPDATE entries SET category='交通出行',rev=rev+1 WHERE id=1");
    assert.equal(current().risk,'high');
    assert.equal(current().autoRisk,'waiting');
    await archive.audit();
    archive.close();archive=open();await archive.audit();
    assert.equal(current().risk,'high');assert.equal(current().autoRisk,'normal');
    assert.notEqual(current().revision,prev);
    assert.equal(list('risk=normal').count,0);
    assert.equal(list('risk=high').selection[0].amount,'12.00');
    await set('pending');
    assert.equal(current().risk,'normal');assert(!current().manual);
    assert.equal(list('decision=manual').count,0);
    assert.equal(list('decision=eligible').count,1);
    const history=db.prepare('SELECT * FROM invoice_decisions ORDER BY seq').all();
    assert.equal(history.length,8);assert.equal(history[0].note,'旧说明');
    assert(history.slice(1).every(row=>row.note===''));
    archive.close();db.close();
  });

  function verifyBox(t,n=3){
    const db=new DatabaseSync(':memory:');
    t.after(()=>db.close());
    db.exec("CREATE TABLE entries(id INTEGER PRIMARY KEY,sha TEXT,number TEXT,issued TEXT,amount TEXT,kind TEXT,type TEXT,rev INTEGER)");
    const add=(id,kind='invoice')=>db.prepare("INSERT INTO entries VALUES(?,?,?,'2026-11-01','68.50',?,'pdf',0)")
      .run(id,'test'+id,String(id).padStart(20,'7'),kind);
    for(let i=1;i<=n;i++)add(i);
    add(n+1,'other');
    const state={live:true,at:Date.parse('2026-12-30T08:00:00Z'),key:'mock-verification-only',calls:[],limit:100};
    const open=()=>openVerification(db,{live:()=>state.live,config:()=>({monthly:state.limit,key:state.key,through:'2027-12-31'}),
      delay:0,now:()=>state.at,request:async (url,opts)=>{
        const data=JSON.parse(opts.body);
        state.calls.push({url,opts,data});
        if(state.reply)return await state.reply(data);
        return Response.json({code:0,data:{fpztDm:'01',fppmxx:data}});
      }});
    const records=()=>db.prepare('SELECT * FROM invoice_checks ORDER BY seq').all();
    return {state,db,open,add,records};
  }
  test('发票归档 · 柠檬云仅发送查验要素，逐项比对回执和红冲作废，不回显敏感信息',async t=>{
    const {open,state,records,db}=verifyBox(t,5),engine=open();
    db.exec("UPDATE entries SET number='123' WHERE id=4; UPDATE entries SET issued='2026-02-30' WHERE id=5");
    state.reply=d=>Response.json({code:0,data:{fpztDm:['01','02','03'][state.calls.length-1],fppmxx:{...d,jshj:68.5,bz:'secret-note'}}});
    state.live=false;await engine.kick();assert.equal(state.calls.length,0);
    state.live=true;await engine.kick();assert.equal(state.calls.length,3);
    const {url,opts,data}=state.calls[0];
    assert.equal(url,'https://openapi.nmy.cn/api/v1/skill/national-invoice-check');
    assert.equal(opts.method,'POST');assert.equal(opts.redirect,'error');
    assert.equal(opts.headers.Authorization,'apikey='+state.key+'; capabilityCode=invoice_check');
    assert.deepEqual(data,{fpdm:'',fphm:'1'.padStart(20,'7'),kprq:'2026-11-01',jym:'',jshj:'68.50',bhsje:'',bswjlx:[]});
    assert.deepEqual(records().map(r=>r.state),['normal','void','red']);
    assert(!JSON.stringify(records()).includes('secret-note'));
    const row={number:data.fphm,issued:data.kprq,amount:data.jshj};
    for(const [patch,expected] of [[{jshj:68.51},'mismatch'],[{kprq:'2026-01-01'},'mismatch'],[{fphm:'bad'},'mismatch'],
      [{fphm:null},'failed'],[{jshj:''},'failed'],[{kprq:''},'failed']])
      assert.equal(interpretCheck(200,{code:0,data:{fpztDm:'01',fppmxx:{...data,...patch}}},row).state,expected);
    for(const [status,body,expected] of [[200,{code:0,data:{fpztDm:'99',fppmxx:data}},'failed'],[200,{code:0,data:{fpztDm:'01'}},'failed'],
      [200,{code:0,data:{fpztDm:'01',fppmxx:data,cyjgMsg:'不一致'}},'mismatch'],[200,{code:-1,message:'查无此票'},'absent'],
      [200,{code:-2,message:'不一致'},'mismatch'],[500,{code:0,data:{fpztDm:'01',fppmxx:data}},'failed']])
      assert.equal(interpretCheck(status,body,row).state,expected);
    const f=engine.filters(new URLSearchParams(),'invoice'),rows=[1,2,3,4,5].map(id=>({id}));
    for(const {id} of rows)f.include(id,true);
    assert.deepEqual(f.attach(rows).verification.counts,{all:5,normal:1,void:1,red:1,incomplete:2});
    assert.deepEqual(engine.selection([1,2,3],true).warnings.map(x=>x.id),[2,3]);
  });
  test('发票归档 · 柠檬云免费用量先记账，跨进程限额、崩溃、超时和跨月自动恢复',async t=>{
    const {state,open,records,db}=verifyBox(t);
    state.limit=2;
    let unblock;
    state.reply=()=>new Promise(resolve=>{unblock=resolve});
    const a=open(),b=open(),task=a.kick();
    await b.kick();assert.equal(state.calls.length,1);
    assert.equal(records()[0].state,'running');
    a.close();unblock(Response.json({code:0}));await task;
    state.at+=61000;
    state.reply=()=>{throw Error('must never expose '+state.key)};
    await b.kick();assert.equal(state.calls.length,2);
    assert.equal(records()[1].state,'failed');
    assert(!JSON.stringify(records()).includes(state.key));
    db.exec('DELETE FROM entries WHERE id=1');
    const fresh=open();
    await fresh.kick();
    assert.equal(state.calls.length,2);
    assert.throws(()=>fresh.change({action:'checkNow',id:2,version:0,rev:0}),/免费额度/);
    state.at=Date.parse('2026-12-31T15:59:35Z');
    await fresh.kick();assert.equal(state.calls.length,2);
    state.at+=26000;state.reply=null;await fresh.kick();
    assert.deepEqual(records().map(r=>r.month),['2026-12','2026-12','2027-01','2027-01']);
    assert.deepEqual(records().slice(-2).map(r=>r.item).sort(),[2,3]);
    state.at=Date.parse('2027-12-31T00:00Z');await fresh.kick();assert.equal(state.calls.length,4);
  });
  test('发票归档 · 柠檬云平台拒绝时停止，未开通、限流、超限和未核定额度不继续扣次',async t=>{
    for(const [status,message,halt] of [[403,'拒绝','auth'],[429,'频繁','rate'],[200,'每月免费额度不足','quota'],[402,'payment','quota']]){
      const {state,open,records}=verifyBox(t);
      state.reply=()=>Response.json({code:-1,message:message+state.key},{status});
      const engine=open();
      await engine.kick();await open().kick();assert.equal(state.calls.length,1);
      assert.equal(records()[0].halt,halt);
      assert(!JSON.stringify(records()).includes(state.key));
      state.at+=610000;state.reply=null;
      await engine.kick();assert.equal(state.calls.length,halt==='rate'?4:1);
    }
    for(const limit of [0,20001,-1,1.5,null]){
      const {state,open}=verifyBox(t);state.limit=limit;
      await open().kick();assert.equal(state.calls.length,0);
    }
  });
  test('发票归档 · 柠檬云增量、修改要素、转发前复查及查验历史互不覆盖',async t=>{
    const {state,open,records,db,add}=verifyBox(t,1),a=open();
    await a.kick();await a.kick();
    db.exec("UPDATE entries SET rev=1 WHERE id=1");await a.kick();assert.equal(records().length,1);
    add(3);await a.kick();assert.equal(records().length,2);
    db.exec("UPDATE entries SET amount='55.00' WHERE id=1");await a.kick();assert.equal(records().length,3);
    assert.equal(a.change({action:'checkHistory',id:1}).history.filter(r=>r.current).length,1);
    const initial=a.selection([1],false);
    state.at+=86400001;
    state.reply=d=>Response.json({code:0,data:{fpztDm:'03',fppmxx:d}});
    assert.equal(a.selection([1],true).rechecking,1);
    await a.kick();const red=a.selection([1],true);
    assert.equal(red.rechecking,0);assert.notEqual(red.digest,initial.digest);assert.equal(red.warnings[0].verification,'red');
    assert.throws(()=>a.change({action:'checkNow',id:1,rev:1,version:3}),/变化/);
    state.at+=61000;state.reply=null;
    a.change({action:'checkNow',id:1,rev:1,version:4});await a.kick();
    assert.equal(a.selection([1],false).warnings.length,0);
    state.at+=30*86400000;await a.kick();
    assert.equal(records().length,7);
    state.at+=60*86400000;await a.kick();assert.equal(records().length,9);
    state.at+=100*86400000;await a.kick();assert.equal(records().length,9);
  });
  test('发票归档 · 柠檬云加密配置、上传自动查验、人工优先和发送确认绑定同一回执',async t=>{
    const {s}=await armed(t);
    const key='local-only-fake-value',cKey=randomBytes(32),iv=randomBytes(12);
    writeFileSync(join(s.dir,'invoice.key'),cKey);
    let current='03',at=Date.parse('2026-12-31T09:00:00Z'),sent=0,calls=0;
    const archive=openInvoices(s.dir,{live:()=>true,can:()=>true,verification:{delay:0,now:()=>at,request:async (url,opts)=>{
      calls++;return Response.json({code:0,data:{fpztDm:current,fppmxx:JSON.parse(opts.body)}});
    }},run:async (root,job,stream,file)=>{
      if(job.action==='verify')return {smtp:true};
      if(job.action==='upload'){
        const bytes=Buffer.from(await file.arrayBuffer()),sha=createHash('sha256').update(bytes).digest('hex');
        writeFileSync(join(root,'pdf',sha+'.pdf'),bytes);
        const {lastInsertRowid:id}=db.prepare("INSERT INTO entries(received,sha,source,name,filename,amount,issued,number,bytes,type,kind,category,rule) VALUES(?,?,?,?,?,'68.50','2026-11-01',?,?,'pdf','invoice','餐饮','票面文字')")
          .run(job.received,sha,sha,job.name,job.name,String(12).padStart(20,'7'),bytes.length);
        return {id};
      }
      if(job.action==='audit')return {results:job.items.map(()=>({category:'餐饮',level:0,reasons:['模拟'],tips:[]}))};
      if(job.action==='send'){sent++;return {}}
      return {};
    }});
    const path=join(s.dir,'invoices'),db=new DatabaseSync(join(path,'archive.sqlite'));
    const cipher=createCipheriv('aes-256-gcm',cKey,iv);
    cipher.setAAD(Buffer.from('invoice-verify:v1'));
    const body=Buffer.concat([cipher.update(JSON.stringify({key,monthly:100,through:'2027-12-31'})),cipher.final()]);
    writeFileSync(join(path,'verification.sealed'),Buffer.concat([iv,cipher.getAuthTag(),body]));
    const call=p=>archive.change({asUser:1,revision:1,...p},'owner',()=>{});
    await call({action:'save',email,secret,revision:0});
    for(let i=0;i<50&&archive.list(new URLSearchParams()).collecting;i++)await wait(10);
    const bytes=doc(11,'*餐饮服务*餐费'),sha=createHash('sha256').update(bytes).digest('hex');
    writeFileSync(join(path,'pdf',sha+'.pdf'),bytes);
    db.prepare("INSERT INTO entries(received,sha,source,name,filename,amount,issued,number,bytes,type,kind,category,rule) VALUES('2026-12-01',?,?,'a.pdf','a.pdf','68.50','2026-11-01',?,?,'pdf','other','','手动上传')")
      .run(sha,'test',String(11).padStart(20,'7'),bytes.length);
    const list=v=>archive.list(new URLSearchParams(v));
    await call({action:'edit',id:1,kind:'invoice',category:'餐饮',rev:0,issued:'2026-11-01',number:String(11).padStart(20,'7'),amount:'68.50'});
    for(let i=0;i<50&&(list().verification.running||list().auditing);i++)await wait(10);
    assert.equal(calls,1);
    const item=list('verification=red').rows[0];
    assert.equal(item.verification.state,'red');
    await call({action:'auditDecision',confirmed:true,id:1,decision:'approved',auditRevision:item.audit.revision});
    assert.equal(list('decision=approved&verification=red').count,1);
    assert.equal(list('verification=normal').count,0);
    assert(!JSON.stringify(list()).includes(key));
    const prep=()=>call({action:'prepare',ids:[1],to});
    const a=await prep();assert(a.attention);assert.equal(a.warnings[0].verification,'red');
    const send=risksConfirmed=>call({action:'send',ticket:a.ticket,confirmed:true,to,risksConfirmed});
    await assert.rejects(send(false),/核对报销/);
    current='01';at+=61000;
    await call({action:'checkNow',id:1,rev:item.rev,version:item.verification.version});
    for(let i=0;i<50&&list().verification.running;i++)await wait(10);
    await assert.rejects(send(true),/已变化/);assert.equal(sent,0);
    assert.equal((await prep()).attention,false);assert.equal(list('decision=manual&verification=normal').count,1);
    await archive.upload(new File([doc(12,'餐饮')],'b.pdf'),()=>{});
    for(let i=0;i<50&&list().verification.running;i++)await wait(10);
    assert.equal(calls,3);assert.equal(list('verification=normal').count,2);
    archive.close();db.close();
  });

  async function browserInbox(t){
    const box=await inbox(t);
    const {port,owner}=box;
    const {chromium}=createRequire(import.meta.url)(process.env.STATION_TEST_PLAYWRIGHT);
    const browser=await chromium.launch({headless:true,executablePath:process.env.STATION_TEST_BROWSER});
    t.after(()=>browser.close());
    // Use a real browser download over localhost. Chromium cannot persist
    // an attachment through the offline route.fulfill() test transport.
    const local=createServer((req,res)=>{
      const upstream=request({host:'127.0.0.1',port,path:req.url,method:req.method,
        headers:{...req.headers,host:new URL(site).host,origin:site,cookie:owner}},r=>{
          res.writeHead(r.statusCode,r.headers);r.pipe(res);
        });
      req.pipe(upstream);
    }).listen(0,'127.0.0.1');
    await once(local,'listening');t.after(()=>local.close());
    const origin='http://127.0.0.1:'+local.address().port;
    return {...box,browser,origin};
  }
  if(process.env.STATION_TEST_PLAYWRIGHT)test('发票归档 · 电脑手机税务风险筛选、人工确认、复核和撤回',async t=>{
    const box=await browserInbox(t),{browser,origin}=box;
    await buyerSet(box);
    const blocked=await auditUpload(box,1,'*美容护肤品*面霜','88.00','个人(个人)');
    await auditUpload(box,2,'*餐饮服务*餐费','25.00');
    await auditUpload(box,3,'*服装*外套','126.00');
    await auditUpload(box,4,'*电信服务*话费\n账期202512-202609','155.00');
    const errors=[];
    for(const width of [1366,390,320]){
      const p=await browser.newPage({viewport:{width,height:900},isMobile:width<640,hasTouch:width<640,serviceWorkers:'block'});
      p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(12000);
      await p.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      const loc=x=>p.locator(x),click=x=>loc(x).first().click();
      const btn='[data-invoice="audit-'+blocked.id+'"]';
      const shot=async name=>{
        assert.deepEqual(errors,[]);
        assert.deepEqual(await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('#invoiceDesk,.ivRow,.ivAuditBar,.ivAuditRow,dialog[open],.ivForm')].
          filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+1).map(e=>e.className)),[]);
        if(process.env.STATION_PREVIEW_DIR)await p.screenshot({path:join(process.env.STATION_PREVIEW_DIR,'invoice-'+name+'-'+width+'.png')});
      };
      await p.goto(origin+'/?entry=invoices');
      await loc(btn).waitFor();
      await shot('tax-overview');
      await loc('#ivRisk').selectOption('normal');
      await p.waitForFunction(()=>document.querySelectorAll('[data-pdf]').length===1&&document.querySelector('.ivRisk.normal'));
      await click('[data-invoice^=audit-]');
      await loc('.ivTaxTips').waitFor();assert.match(await loc('.ivTaxTips').innerText(),/不得抵扣/);
      await shot('tax-tips');await click('dialog [data-a=close]');
      await loc('#ivRisk').selectOption('block');
      await loc(btn).waitFor();await loc('#ivAll').check();
      assert.equal(await loc('#ivCount .ivAmount').innerText(),'合计 ¥88.00');
      await click(btn);await loc('.ivAuditEvidence').waitFor();
      assert.match(await loc('.ivAuditEvidence').innerText(),/个人购方/);
      assert.equal(await loc('dialog [name=note],dialog textarea').count(),0);
      const choose=async value=>loc('dialog [name=decision][value='+value+']').check();
      await choose('approved');
      const sameRow=await loc('.ivChoices').evaluate(group=>{
        const rows=[...group.querySelectorAll('label')].map(e=>e.getBoundingClientRect().top);
        return rows.length===6&&rows.every((y,i)=>i%2===0||y===rows[i-1]);
      });
      assert(sameRow);await shot('tax-check');
      await click('dialog [type=submit]');
      await loc('#invoiceDesk [data-pdf]').waitFor({state:'detached'});
      await loc('#ivRisk').selectOption('normal');
      await loc(btn).waitFor();
      await loc('#ivDecision').selectOption('manual');
      await p.waitForFunction(()=>document.querySelectorAll('[data-pdf]').length===1&&document.querySelector('.ivVerdict.approved'));
      assert.equal(await loc('.ivRisk').innerText(),'未见异常');
      assert.match(await loc('.ivReason').innerText(),/人工调整/);
      await shot('tax-manual');
      await click(btn);await loc('.ivTrail summary').click();
      assert.match(await loc('.ivTrail').innerText(),/未见异常 · 可报销/);
      assert.match(await loc('.ivTrail').innerText(),/当时自动判断 · 建议拦截/);
      assert.equal(await loc('.ivAuditEvidence[open]').count(),0);
      await shot('tax-history');
      await choose('excluded');await click('dialog [type=submit]');
      await loc('#invoiceDesk [data-pdf]').waitFor({state:'detached'});
      await loc('#ivRisk').selectOption('block');
      await loc('.ivVerdict.excluded').waitFor();
      await click(btn);await choose('pending');await click('dialog [type=submit]');
      await loc('#invoiceDesk [data-pdf]').waitFor({state:'detached'});
      await loc('#ivDecision').selectOption('all');
      await loc(btn).waitFor();
      assert.equal(await loc('.ivRisk').innerText(),'建议拦截');
      assert.doesNotMatch(await loc('.ivReason').innerText(),/人工调整/);
      await p.close();
    }
  });

  if(process.env.STATION_TEST_PLAYWRIGHT)test('发票归档 · 自动取票设置、办理进度、预填核对和来源回链',async t=>{
    const box=await browserInbox(t),{browser,origin,directory}=box;
    await newSources(box,['invoice/apply/order1','invoice/view','invoice/verify']);
    const errors=[];
    for(const width of [1366,390,320]){
      const p=await browser.newPage({viewport:{width,height:880},isMobile:width<640,hasTouch:width<640,serviceWorkers:'block'});
      p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(12000);
      await p.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      const loc=x=>p.locator(x),click=x=>loc(x).first().click();
      async function shot(label){
        assert.deepEqual(errors,[]);
        assert.deepEqual(await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('#invoiceDesk,.ivSource,.ivOriginTools,dialog[open],.ivForm,.ivSites')].
          filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+1).map(e=>e.className)),[]);
        if(process.env.STATION_PREVIEW_DIR)await p.screenshot({path:join(process.env.STATION_PREVIEW_DIR,'invoice-'+label+'-'+width+'.png')});
      }
      await p.goto(origin+'/?entry=invoices');
      await click('[data-invoice=tab-other]');
      await click('[data-invoice=preferences]');
      await loc('.ivSites').waitFor();
      if(width===1366){
        await loc('input[name=site][value="merchant.example.test"]').check();
        await click('.ivBuyer summary');
        await loc('input[name=title]').fill('测试购方有限公司');
        await loc('input[name=tax]').fill('T'.repeat(18));
        await loc('input[name=approvedBuyer]').check();
        await shot('auto');
        await click('.ivForm [type=submit]');
        await loc('[data-invoice=state-done]').waitFor();
      }else{
        assert.equal(await loc('input[name=title]').inputValue(),'测试购方有限公司');
        await shot('auto');await click('dialog [data-a=close]');
      }
      await click('[data-invoice=state-done]');
      await loc('.ivSource a[download]').waitFor();
      await shot('retrieved');
      await click('[data-invoice=state-apply]');
      await loc('.ivSource [data-invoice^=source-]').waitFor();
      await shot('work');
      await click('[data-invoice^=source-]');
      await shot('handling');
      await click('[data-invoice=fill]');
      await loc('.ivSummary').waitFor();
      assert.match(await loc('.ivSummary').innerText(),/测试购方有限公司/);
      assert(!readFileSync(join(directory,'portal.log'),'utf8').includes('POST'));
      await shot('form');
      if(width===320){
        await loc('.ivOpt input').check();await click('.ivForm [type=submit]');
        await p.waitForFunction(()=>document.querySelector('[data-invoice=state-done] b')?.textContent==='2');
        assert.equal(readFileSync(join(directory,'portal.log'),'utf8').split('POST').length,2);
      }
      await p.close();
    }
  });
  if(process.env.STATION_TEST_PLAYWRIGHT)test('发票归档 · 柠檬云电脑手机状态筛选、跨页全选和历史详情',async t=>{
    const {browser,origin,directory,list}=await browserInbox(t);
    const db=new DatabaseSync(join(directory,'archive.sqlite'));
    const insert=db.prepare("INSERT INTO entries(received,sender,name,filename,number,issued,amount,bytes,sha,source,type,kind,rule) VALUES('2026-12-12','模拟上传','测试.pdf',?,?,'2026-11-01','10.00',25,?,?,'pdf','invoice','人工核对')");
    const save=db.prepare("INSERT INTO invoice_checks(item,basis,month,started,finished,state,note) VALUES(?,?,'2026-12',?,?,?,?)");
    const at=Date.parse('2026-12-22T11:20:00Z');
    for(let i=1;i<=54;i++){
      const number=String(i).padStart(20,'7'),sha=createHash('sha256').update(number).digest('hex');
      insert.run('交通出行_2026-11-01_10.00元_'+number+'.pdf',number,sha,sha);
      const state=['red','void','mismatch'][54-i]||'normal';
      save.run(i,checkSignature({number,sha,issued:'2026-11-01',amount:'10.00'}),at,at,state,
        state==='red'?'原票已红冲，请核对红字发票和剩余可用金额。':'测试回执');
    }
    db.close();
    assert.equal((await list('?verification=normal')).selection.length,51);
    for(const width of [1366,390,320]){
      const p=await browser.newPage({viewport:{width,height:860},isMobile:width<640,hasTouch:width<640,serviceWorkers:'block'});
      const errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(8500);
      await p.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      await p.goto(origin+'/?entry=invoices');
      const select=p.locator('#ivVerification');
      await select.waitFor();
      if(process.env.STATION_PREVIEW_DIR)await p.screenshot({path:join(process.env.STATION_PREVIEW_DIR,'invoice-verify-'+width+'.png')});
      const overflow=()=>p.evaluate(()=>[document.documentElement,...document.querySelectorAll('.ivVerifyBar,.ivAuditRow,.ivRow,dialog[open],.ivForm')]
        .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+1).map(e=>e.className).slice(0,3));
      assert.deepEqual(await overflow(),[]);
      await select.selectOption('normal');
      await p.getByText('1 / 2',{exact:true}).waitFor();
      await p.waitForFunction(()=>!document.querySelector('.ivCheckReason'));
      await p.locator('#ivAll').check();
      assert.equal(await p.locator('#ivCount .ivAmount').innerText(),'合计 ¥510.00');
      await select.selectOption('red');
      await p.waitForFunction(()=>document.querySelectorAll('.ivCheckResult').length===1);
      assert.equal(await p.locator('#ivCount').innerText(),'未选择');
      const details=p.getByRole('button',{name:'查看查验详情 · 已红冲'});
      await details.scrollIntoViewIfNeeded();
      if(process.env.STATION_PREVIEW_DIR)await p.screenshot({path:join(process.env.STATION_PREVIEW_DIR,'invoice-results-'+width+'.png')});
      await details.click();
      await p.locator('dialog .ivTrail summary').click();
      assert.match(await p.locator('.ivTrail').innerText(),/已红冲/);
      assert.deepEqual(await overflow(),[]);assert.deepEqual(errors,[]);
      await p.close();
    }
  });
  if(process.env.STATION_TEST_PLAYWRIGHT)test('发票归档 · 勾选合计精确到分，跨页、负数、缺金额和补填后实时更新',async t=>{
    const {directory,browser,origin}=await browserInbox(t);
    const db=new DatabaseSync(join(directory,'archive.sqlite'));
    const add=db.prepare("INSERT INTO entries(received,sender,name,filename,bytes,sha,source,type,kind,rule,amount) VALUES('2026-12-10','测试',?,?,12,?,?,'pdf','invoice','人工核对',?)");
    db.exec('BEGIN');
    const prices=['0.10','0.20',...Array(49).fill('0.00'),'-0.09','','12.345',...Array(1000).fill('999999999999.99')];
    for(const [i,price] of prices.entries()){
      const name=(i<52?'零散':i<54?'待填':'大额')+i+'.pdf';
      const sha=createHash('sha256').update(name).digest('hex');
      add.run(name,name,sha,sha,price);
    }
    db.exec('COMMIT');db.close();
    const p=await browser.newPage({viewport:{width:320,height:740},isMobile:true,hasTouch:true,serviceWorkers:'block'});
    p.setDefaultTimeout(7000);
    await p.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    await p.goto(origin+'/?entry=invoices');
    const all=p.locator('#ivAll'),boxes=p.locator('[data-pdf]'),money=p.locator('#ivCount .ivAmount');
    const search=async (q,n)=>{
      await p.locator('#ivQuery').fill(q);
      await p.waitForFunction(n=>document.querySelector('[data-invoice=tab-invoice] span')?.textContent===String(n),n);
      assert.equal(await p.locator('#ivCount').innerText(),'未选择');
    };
    await all.check();
    assert.equal(await money.innerText(),'合计 ¥49,999,999,999,999.50');
    await p.locator('[data-invoice=next]').click();
    await p.getByText('2 / 22',{exact:true}).waitFor();
    await boxes.first().check();
    assert.equal(await money.innerText(),'合计 ¥50,999,999,999,999.49');
    await search('大额',1000);await all.check();
    assert.equal(await money.innerText(),'合计 ¥999,999,999,999,990.00');
    assert(await p.locator('.ivToolbar').evaluate(e=>e.scrollWidth<=e.clientWidth));
    await search('零散',52);await boxes.first().check();
    assert.equal(await money.innerText(),'合计 -¥0.09');
    await boxes.last().check();
    assert(await money.evaluate(e=>e.getBoundingClientRect().top>=document.querySelector('header').getBoundingClientRect().bottom&&e.getBoundingClientRect().bottom<innerHeight));
    if(process.env.STATION_PREVIEW_DIR)await p.screenshot({path:join(process.env.STATION_PREVIEW_DIR,'invoice-scroll-320.png')});
    await all.check();
    assert.equal(await money.innerText(),'合计 ¥0.21');
    await p.locator('[data-invoice=next]').click();
    await p.waitForFunction(()=>document.querySelectorAll('[data-pdf]:checked').length===2);
    assert.equal(await money.innerText(),'合计 ¥0.21');
    await boxes.last().uncheck();
    assert.equal(await money.innerText(),'合计 ¥0.11');
    await search('待填',2);await all.check();
    assert.equal(await money.count(),0);
    assert.equal(await p.locator('.ivMissing').innerText(),'2 份金额待核对');
    const correct=async (index,value,expected)=>{
      await p.locator('[data-invoice^=edit-]').nth(index).click();
      await p.locator('.ivForm [name=amount]').fill(value);
      await p.locator('.ivForm [type=submit]').click();
      await p.getByText(expected,{exact:true}).waitFor();
      assert.equal(await p.locator('[data-pdf]:checked').count(),2);
    };
    await correct(0,'0','已知小计 ¥0.00');
    assert.equal(await p.locator('.ivMissing').innerText(),'1 份金额待核对');
    if(process.env.STATION_PREVIEW_DIR)await p.screenshot({path:join(process.env.STATION_PREVIEW_DIR,'invoice-missing-320.png')});
    await correct(1,'1234.5','合计 ¥1,234.50');
    assert.equal(await p.locator('.ivMissing').count(),0);
    await p.close();
  });
  if(process.env.STATION_TEST_PLAYWRIGHT)test('发票归档 · 电脑与手机验证配置、全选、ZIP 字节一致与发送确认',async t=>{
    const {browser,origin,sent,s}=await browserInbox(t);
    const errors=[];
    for(const width of [1366,390,320]){
      const p=await browser.newPage({viewport:{width,height:850},isMobile:width<640,hasTouch:width<640,serviceWorkers:'block'});
      p.setDefaultTimeout(9000);p.on('pageerror',e=>errors.push(e.message));
      await p.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      const loc=selector=>p.locator(selector),click=selector=>loc(selector).first().click();
      const shot=async name=>{
        assert.deepEqual(errors,[]);
        assert.deepEqual(await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('#invoiceDesk,dialog[open],.ivForm,.ivToolbar,.ivRow')].filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+1).map(e=>e.className)),[]);
        if(process.env.STATION_PREVIEW_DIR)await p.screenshot({path:join(process.env.STATION_PREVIEW_DIR,'invoice-'+name+'-'+width+'.png')});
      };
      await p.goto(origin+'/?entry=invoices');
      if(width===1366){
        await click('[data-invoice=settings]');
        assert.equal(await loc('.ivForm [name=email]').inputValue(),email);
        await shot('settings');
        await loc('.ivForm [name=secret]').fill(secret);
        await click('.ivForm [type=submit]');
      }
      await loc('#ivAll').waitFor();
      await loc('#ivMonth').selectOption('2026-11');
      await p.waitForFunction(()=>document.querySelectorAll('[data-pdf]').length===2);
      await loc('#ivAll').check();
      assert.equal(await loc('[data-invoice^=delete-]').count(),0);
      const money=loc('#ivCount .ivAmount');
      assert.equal(await money.innerText(),'合计 ¥137.00');
      await shot('files');
      await loc('[data-pdf]').first().uncheck();
      assert.equal(await money.innerText(),'合计 ¥68.50');
      await loc('[data-pdf]').last().uncheck();
      assert.equal(await loc('#ivCount').innerText(),'未选择');
      await loc('#ivAll').check();
      if(width===1366){
        const read=sel=>loc(sel).first().evaluate(async a=>{
          const r=await fetch(a.href);
          return {bytes:Array.from(new Uint8Array(await r.arrayBuffer())),status:r.status,type:r.headers.get('content-type'),disposition:r.headers.get('content-disposition')};
        });
        const result=await read('#ivActions a'),pdf=await read('.ivRow a');
        assert.equal(result.status,200);assert.equal(result.type,'application/zip');
        assert.match(result.disposition,/^attachment/);assert.equal(pdf.type,'application/pdf');
        assert.match(Buffer.from(pdf.bytes).toString(),/^%PDF-1\.7/);
        const path=join(s.dir,'test.zip');
        const download=p.waitForEvent('download');
        await click('#ivActions a');
        await (await download).saveAs(path);
        assert.deepEqual(readFileSync(path),Buffer.from(result.bytes));
        execFileSync('python3',['-c',"import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert len(z.namelist())==2 and all(n.startswith('2026-11/') for n in z.namelist()); assert {z.read(n) for n in z.namelist()}=={b'%PDF-1.7\\n0\\n%%EOF\\n',b'%PDF-1.7\\n1\\n%%EOF\\n'}",path]);
      }
      await click('[data-invoice=mail]');
      await loc('.ivForm [name=recipient]').fill(to);await click('.ivForm [type=submit]');
      await p.getByText('确认发送发票',{exact:true}).waitFor();await shot('confirm');
      if(width===390){
        assert(!existsSync(sent));await click('.ivForm [type=submit]');
        await loc('.ivHistory').waitFor();assert.equal(JSON.parse(readFileSync(sent,'utf8'))[1].length,2);
      }else await click('dialog [data-a=close]');
      await loc('#ivMonth').selectOption('');
      await p.waitForFunction(()=>document.querySelectorAll('[data-pdf]').length===5);
      if(width!==1366){
        await click('[data-invoice=delivery-sent]');
        await p.waitForFunction(()=>document.querySelectorAll('[data-pdf]').length===2);
        assert.equal(await loc('.ivDeliveryMark.sent').count(),2);
        assert.equal(await loc('[data-invoice=delivery-unsent] b').innerText(),'3');
        await loc('#ivAll').check();await shot('sent');
        assert.equal(await money.innerText(),'合计 ¥137.00');
        await click('[data-invoice=delivery-unsent]');
        await p.waitForFunction(()=>document.querySelectorAll('[data-pdf]').length===3);
        assert.equal(await loc('[data-pdf]:checked').count(),0);
        assert.equal(await loc('.ivDeliveryMark.sent').count(),0);
        await loc('#ivAll').check();
        assert.match(await loc('#ivCount').innerText(),/已选 3 份/);
        assert.equal(await money.innerText(),'合计 ¥205.50');
        await shot('unsent');await click('[data-invoice=delivery-all]');
        await p.waitForFunction(()=>document.querySelectorAll('[data-pdf]').length===5);
      }
      await click('[data-invoice^=edit-]');
      assert.equal(await loc('.ivForm [name=category]').inputValue(),'交通出行');
      await shot('edit');await click('dialog [data-a=close]');
      await click('[data-invoice=tab-other]');
      await loc('.ivExternal').first().waitFor();await shot('other');
      assert.equal(await loc('.ivDelivery,.ivDeliveryMark').count(),0);
      assert.equal(await loc('[data-invoice=mail]').count(),0);
      assert.equal(await loc('[data-invoice^=delete-row-]').count(),10);
      assert(await loc('[data-invoice=delete-selected]').isDisabled());
      await click('[data-invoice^=delete-row-]');
      assert.match(await loc('.ivForm').innerText(),/即将删除 1 项资料/);
      await click('dialog [data-a=close]');
      await loc('#ivAll').check();
      assert.equal(await money.count(),0);
      await click('[data-invoice=delete-selected]');
      assert.equal(await loc('.ivForm .ivQueue>div').count(),10);
      if(process.env.STATION_PREVIEW_DIR)await wait(260);
      await shot('delete');await click('dialog [data-a=close]');
      assert.equal(await loc('.ivRow[data-type=link] a').first().getAttribute('rel'),'noopener noreferrer');
      await click('.ivRow[data-type=image] [data-invoice^=view-]');
      await p.waitForFunction(()=>document.querySelector('.ivPicture img')?.naturalWidth>0);
      await shot('preview');await click('dialog [data-a=close]');
      await click('[data-invoice=tab-all]');
      await p.waitForFunction(()=>document.querySelectorAll('[data-pdf]').length===15);
      await loc('#ivAll').check();
      assert(await loc('[data-invoice=mail]').isDisabled());
      assert.match(await loc('#ivCount').innerText(),/其中 5 份发票/);
      assert.equal(await money.innerText(),'合计 ¥342.50');
      assert.equal(await loc('[data-invoice^=delete-]').count(),0);
      if(width===1366){
        const path=join(s.dir,'all.zip'),download=p.waitForEvent('download');
        await click('#ivActions a');await (await download).saveAs(path);
        execFileSync('python3',['-c',"import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert len(z.namelist())==len(set(z.namelist()))==15; assert z.read('非电子发票/2026-12/invoice.xml')==b'<xml/>'; assert any(n.startswith('电子发票/2026-11/交通出行_') for n in z.namelist()); assert all(i.compress_type==zipfile.ZIP_DEFLATED for i in z.infolist()); assert z.testzip() is None",path]);
      }
      if(width===320){
        await click('[data-invoice=tab-other]');
        await click('.ivRow[data-type=link] [data-invoice^=delete-row-]');
        await click('.ivConfirmDelete');
        await p.waitForFunction(()=>document.querySelectorAll('[data-pdf]').length===9);
        await loc('#ivAll').check();await click('[data-invoice=delete-selected]');
        await click('.ivConfirmDelete');
        await p.waitForFunction(()=>document.querySelector('[data-invoice=tab-other] span')?.textContent==='0');
        assert.equal(await loc('[data-invoice=tab-invoice] span').innerText(),'5');
        await click('[data-invoice=settings]');
        assert.equal(await loc('[data-invoice=rescan]').count(),0);
        assert.match(await loc('.ivForm').innerText(),/仅收取未处理/);
        await click('dialog [data-a=close]');
        await click('[data-invoice=collect]');
        await p.waitForFunction(()=>document.querySelector('.ivMeta p')?.textContent.includes('检查 0 封'));
        assert.equal(await loc('[data-invoice=tab-other] span').innerText(),'0');
      }
      await p.close();
    }
    for(const [i,width] of [1366,390,320].entries()){
      const p=await browser.newPage({viewport:{width,height:850},isMobile:width<640,hasTouch:width<640,serviceWorkers:'block'});
      p.setDefaultTimeout(10000);p.on('pageerror',e=>errors.push(e.message));
      await p.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      const loc=selector=>p.locator(selector);
      const shot=async name=>{
        assert.deepEqual(errors,[]);
        assert.deepEqual(await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('#invoiceDesk,dialog[open],.ivForm,.ivQueue,.ivPicker,.ivTools')].filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+1).map(e=>e.className)),[]);
        if(process.env.STATION_PREVIEW_DIR)await p.screenshot({path:join(process.env.STATION_PREVIEW_DIR,'invoice-'+name+'-'+width+'.png')});
      };
      await p.goto(origin+'/?entry=invoices');await loc('[data-invoice=upload]').waitFor();
      if(width===1366){
        assert.equal(await loc('.ivDeliveryMark.sent').count(),2);await shot('delivery');
      }
      await loc('[data-invoice=upload]').click();
      const doc=(name,n)=>({name,mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.7\n'+n+'\n%%EOF\n')});
      const files=[doc('十二月出差.pdf',i+5),doc('邮件已有发票.pdf',1),doc('滴滴行程单.pdf',8)];
      if(width===320)files.push({name:'错误文件.pdf',mimeType:'application/pdf',buffer:Buffer.from('abcd')});
      if(width===1366){
        await loc('.ivPicker').evaluate((target,docs)=>{
          const dt=new DataTransfer();
          for(const f of docs)dt.items.add(new File([f.raw],f.name,{type:'application/pdf'}));
          target.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));
        },files.map(f=>({raw:f.buffer.toString(),name:f.name})));
      }else await loc('.ivPicker input').setInputFiles(files);
      await shot('upload');await loc('.ivForm [type=submit]').click();
      await loc('.ivResults').waitFor();await shot('uploaded');
      const result=await loc('.ivResults').innerText();
      assert(result.includes('交通出行_2026-11-01_68.50元_1234567'+(i+5)+'.pdf'));
      assert(result.includes('非电子发票')&&result.includes('重复')&&result.includes('PDF 内容完全相同'));
      if(width===320){
        assert(result.includes('失败 1 份'));
        await loc('.ivResults [data-review="2"]').click();
        assert.equal(await loc('.ivForm [name=kind]').inputValue(),'other');
        await loc('.ivForm [name=kind]').selectOption('invoice');
        await loc('.ivForm [name=category]').fill('办公用品');
        await loc('.ivForm [name=issued]').fill('2026-11-20');
        await loc('.ivForm [name=amount]').fill('75.8');
        await loc('.ivForm [name=number]').fill('00010002');
        await loc('.ivForm [type=submit]').click();
        await p.getByText('办公用品_2026-11-20_75.80元_00010002.pdf',{exact:true}).waitFor();
      }else{
        await loc('.ivResults [data-invoice=choose]').click();
        await p.waitForFunction(()=>document.querySelector('#ivCount')?.innerText.includes('已选 2 份'));
        const download=p.waitForEvent('download');
        await loc('#ivActions a').click();
        const path=join(s.dir,'uploads-'+width+'.zip');await (await download).saveAs(path);
        execFileSync('python3',['-c',"import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert len(z.namelist())==2 and all('交通出行_' in n for n in z.namelist()); assert z.testzip() is None",path]);
        assert.equal(await loc('#ivCount .ivAmount').innerText(),'合计 ¥137.00');
        await shot('selected');
      }
      if(width===390){
        const send=async files=>{
          await loc('[data-invoice=upload]').click();
          await loc('.ivPicker input').setInputFiles(files);
          await loc('.ivForm [type=submit]').click();await loc('.ivResults').waitFor();
          return loc('.ivResults').innerText();
        };
        let dropped=false;
        await p.route('**/api/invoices/upload',async route=>{
          if(dropped)return route.continue();
          dropped=true;
          const response=await route.fetch();
          assert.equal(response.status(),200);
          await route.abort('failed');
        });
        const lost=await send([doc('回执丢失.pdf',9)]);
        assert.match(lost,/新增 1 份/);assert.match(lost,/已自动查库核实/);
        await shot('receipt');await loc('dialog [data-a=close]').first().click();
        await p.unroute('**/api/invoices/upload');
        let bad=true;
        await p.route('**/api/invoices/upload',route=>{
          if(bad){bad=false;return route.fulfill({status:502,contentType:'text/html',body:'<b>gateway</b>'})}
          return route.continue();
        });
        const fail=await send([doc('传输中断.pdf',0.1),doc('同一张票.pdf',1)]);
        assert.match(fail,/HTTP 502/);assert.match(fail,/重复 1 份/);
        assert(!fail.includes('gateway')&&!fail.includes('结果未确认'));
        await shot('bad-gateway');
        await loc('.ivResults [data-invoice=retry]').click();
        assert.equal(await loc('.ivQueue>div').count(),1);
        await loc('.ivForm [type=submit]').click();await loc('.ivResults').waitFor();
        assert.match(await loc('.ivResults').innerText(),/新增 1 份/);
        await loc('dialog [data-a=close]').first().click();
        const empty=await send([{name:'空文件.pdf',mimeType:'application/pdf',buffer:Buffer.alloc(0)},
          {name:'损坏.pdf',mimeType:'application/pdf',buffer:Buffer.from('wrong')}]);
        assert.match(empty,/0 字节/);assert.match(empty,/完整的 PDF/);
        await shot('reasons');
      }
      await p.close();
    }
    assert.equal(readFileSync(sent,'utf8').trim().split('\n').length,1);
  });
}
