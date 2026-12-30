import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import {execFileSync} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,existsSync,readdirSync} from 'node:fs';
import {site} from '../wecom/suite.mjs';
import {createServer,request} from 'node:http';
import {once} from 'node:events';
import {splitMail} from '../invoices.mjs';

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
    return {...server,call,list,owner,s,directory,sent:join(directory,'sent.jsonl')};
  }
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
    for(const action of ['save','send','prepare','collect','pause','remove'])assert.equal((await call({action},'',admin)).code,403);
    assert.equal((await call({action:'save',asUser:4})).code,409);
    s.run("UPDATE wx_binding SET version='new' WHERE person=1");
    assert([401,403].includes((await call()).code));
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
    assert.equal(data.skipped,4);assert.match(data.note,/重复 1/);
    assert.equal((await list('?month=2026-11')).count,2);
    assert.equal((await list('?q=issuer3')).count,1);
    assert(data.rows.every(i=>i.received.endsWith('02T02:30:00')&&!i.name.includes('/')));
    assert(!JSON.stringify(data).includes(secret));
    const state=JSON.stringify((await http('/api/state',null,owner)).data);
    assert(!state.includes(email)&&!state.includes('issuer3')&&!state.includes('电子发票.PDF'));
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
    assert.equal(ready.data.parts[0].length,5);assert(!existsSync(sent));
    const send={action:'send',ticket:ready.data.ticket,to,confirmed:true};
    for(const edit of [{to:'other@example.test'},{confirmed:false}]){
      assert.equal((await call({...send,...edit})).code,409);
    }
    assert(!existsSync(sent));
    assert.equal((await call(send)).code,200);
    assert.equal((await call(send)).code,409);
    const values=JSON.parse(readFileSync(sent,'utf8').trim());
    assert.equal(values[0],to);assert.equal(new Set(values[1]).size,5);
    const db=new DatabaseSync(join(directory,'archive.sqlite'));
    for(let i=10;i<=42;i++){
      const body='%PDF-1.7\n'+i+'\n%%EOF\n',sha=createHash('sha256').update(body).digest('hex');
      writeFileSync(join(directory,'pdf',sha+'.pdf'),body);
      db.prepare('INSERT INTO pdfs VALUES(?,?,?,?,?,?,?)').run(i,'2026-10-02T09:05:00','sender','发票.pdf',body.length,sha,email);
    }
    db.close();
    const more=await call({action:'prepare',ids:(await list()).rows.map(r=>r.id),to:'partial@example.test'});
    assert.deepEqual(more.data.parts.map(a=>a.length),[30,8]);
    const part=await call({...send,to:more.data.to,ticket:more.data.ticket});
    assert.equal(part.code,502);assert.match(part.data.error,/已确认提交 1\/2/);
    const log=(await list()).deliveries[0];
    assert.equal(log.sent,30);assert.equal(log.status,'unknown');
    assert.equal(log.check.length,8);
    assert.equal((await call({action:'pause'})).code,200);
    assert.equal((await call(save)).code,409);
    assert.equal((await call({action:'remove',revision:2,confirmed:true})).code,200);
    assert.equal((await list()).configured,false);assert.equal((await list()).count,38);
    execFileSync(process.execPath,['--disable-warning=ExperimentalWarning','ops/backup.mjs'],{env:{...process.env,WORK_DIR:s.dir}});
    assert(readdirSync(join(s.dir,'snapshot')).some(i=>i.startsWith('invoice-')));
    assert.deepEqual(splitMail([{bytes:12*1024**2},{bytes:1}]).map(r=>r.length),[1,1]);
  });
  if(process.env.STATION_TEST_PLAYWRIGHT)test('发票归档 · 电脑与手机验证配置、全选、ZIP 字节一致与发送确认',async t=>{
    const {port,owner,sent,s}=await inbox(t);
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
      await shot('files');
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
      await p.close();
    }
  });
}
