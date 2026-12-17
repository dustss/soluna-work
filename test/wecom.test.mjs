import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCipheriv,createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {request,createServer} from 'node:http';
import {openStore,hashPassword} from '../db.mjs';
import {parseEvent,verifyEcho,receive,callbackPath,appCallbackPath,callbackHost} from '../wecom/protocol.mjs';
import {createSuite,site} from '../wecom/suite.mjs';
import {mockApi} from './wecom-api-fixture.mjs';

const example={suiteId:'fixture-suite',token:'fake-for-testing',encodingAESKey:Buffer.alloc(32,7).toString('base64').slice(0,43),
  suiteSecret:'mock-only',corpId:'example-org',mode:'wecom',members:[{userId:'mock-employee',personId:1}]};
const at=Math.floor(Date.now()/1000);
function signed(value,receiver=example.suiteId,time=at,pair=example){
  const head=Buffer.alloc(20,33);
  head.writeUInt32BE(Buffer.byteLength(value),16);
  const body=Buffer.concat([head,Buffer.from(value),Buffer.from(receiver)]);
  const n=32-body.length%32;
  const key=Buffer.from(pair.encodingAESKey+'=','base64');
  const c=createCipheriv('aes-256-cbc',key,key.subarray(0,16));
  c.setAutoPadding(false);
  const enc=Buffer.concat([c.update(body),c.update(Buffer.alloc(n,n)),c.final()]).toString('base64');
  const url=new URL('https://'+callbackHost+callbackPath);
  const nonce='fixture',timestamp=String(time);
  const msg_signature=createHash('sha1').update([pair.token,nonce,timestamp,enc].sort().join('')).digest('hex');
  url.search=new URLSearchParams({msg_signature,timestamp,nonce,echostr:enc}).toString();
  return url;
}
function event(kind,value,when=at,receiver=example.suiteId){
  const field=kind==='suite_ticket'?'SuiteTicket':kind==='change_auth'||kind==='cancel_auth'?'AuthCorpId':'AuthCode';
  const url=signed('<xml><SuiteId><![CDATA['+example.suiteId+']]></SuiteId><TimeStamp>'+when+'</TimeStamp><InfoType>'+kind+'</InfoType><'+field+'><![CDATA['+value+']]></'+field+'><ExtraInfo><X>ignored</X></ExtraInfo></xml>',receiver);
  const body=Buffer.from('<xml><Encrypt><![CDATA['+url.searchParams.get('echostr')+']]></Encrypt></xml>');
  url.searchParams.delete('echostr');
  return {url,body};
}
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'soluna-wx-fixture-'));
  const s=openStore(dir);
  t.after(()=>{s.db.close();rmSync(dir,{recursive:true,force:true})});
  s.run("INSERT INTO people(id,name,login,password,team) VALUES(1,'模拟','13800000000',?,'测试')",hashPassword('not-a-real-account'));
  return s;
}
test('GET returns literal plaintext only for a fresh signature and matching receiver',()=>{
  const url=signed('验证+文字');
  assert.equal(verifyEcho(example,url).toString(),'验证+文字');
  assert.throws(()=>verifyEcho(example,signed('x','wrong')));
  assert.throws(()=>verifyEcho(example,signed('x',example.suiteId,at-800)));
  url.searchParams.set('nonce','changed');
  assert.throws(()=>verifyEcho(example,url));
  url.searchParams.append('nonce','fixture');
  assert.throws(()=>verifyEcho(example,url));
});
test('POST validates envelope, event type, template and receiver',()=>{
  for(const kind of ['suite_ticket','create_auth','reset_permanent_code','change_auth','cancel_auth']){
    const {url,body}=event(kind,'sample');
    assert.deepEqual(parseEvent(example,url,body),{kind,time:at,payload:'sample'});
    assert.throws(()=>parseEvent(example,url,Buffer.from('<!DOCTYPE x>'+body)));
    url.searchParams.set('msg_signature','0'.repeat(40));
    assert.throws(()=>parseEvent(example,url,body));
  }
  const bad=event('suite_ticket','sample',at,'different');
  assert.throws(()=>parseEvent(example,bad.url,bad.body));
});
const populate=w=>{
  w.record({kind:'suite_ticket',payload:'fixture-ticket',time:at-2});
  w.record({kind:'create_auth',payload:'fixture-authorize',time:at-1});
};
test('Durable queue, single-tenant grant, exclusive login, one-time state and revocation',async t=>{
  const s=fixture(t),opts={fetcher:mockApi(),background:false};
  const w=createSuite(s,example,opts);
  populate(w);populate(w);
  assert.equal(s.get('SELECT count(*) n FROM wx_inbox').n,1);
  assert(!Buffer.from(s.get('SELECT data FROM wx_ticket').data).includes('fixture-ticket'));
  assert(!Buffer.from(s.get('SELECT data FROM wx_inbox').data).includes('fixture-authorize'));
  await w.drain();assert(w.ready());
  assert(!Buffer.from(s.get('SELECT data FROM wx_grant').data).includes('fixture-permanent'));
  assert(!createSuite(s,{...example,mode:'account'},opts).ready());
  assert.throws(()=>createSuite(s,{...example,mode:'dual'},opts));
  assert.throws(()=>createSuite(s,{...example,members:example.members.concat(example.members)},opts));
  const flow=w.begin('Chrome'),url=new URL(flow.url);
  assert.equal(url.searchParams.get('redirect_uri'),'https://soluna.dusts.me/auth/callback');
  assert.equal(url.searchParams.get('login_type'),'CorpApp');
  const mobile=new URL(w.begin('wxwork').url);
  assert.equal(mobile.origin,'https://open.weixin.qq.com');
  assert.equal(mobile.searchParams.get('scope'),'snsapi_base');
  assert.equal(mobile.searchParams.get('redirect_uri'),'https://soluna.dusts.me/auth/callback');
  assert.equal(mobile.searchParams.get('agentid'),'42');
  url.searchParams.set('code','mock');
  assert(!await w.finish(url,''));
  const row=await w.finish(url,flow.cookie);
  assert.equal(row.id,1);
  assert(!await w.finish(url,flow.cookie));
  s.run("INSERT INTO sessions VALUES('mock-session',1,?)",Date.now()+60000);
  w.mark('mock-session',row.member);
  assert(w.permits(s.get('SELECT * FROM wx_session'),1));
  w.record({kind:'change_auth',time:at,payload:example.corpId});await w.drain();
  assert(w.ready());
  w.record({kind:'cancel_auth',time:at,payload:example.corpId});
  assert(!w.ready());assert(!s.get('SELECT 1 FROM sessions'));
  populate(w);await w.drain();assert(!w.ready());
});
test('Foreign corporation cannot enable employee logins',async t=>{
  const w=createSuite(fixture(t),example,{fetcher:mockApi('another-org'),background:false});
  populate(w);await w.drain();assert(!w.ready());
});
async function launch(t,s,config,{appMode,appPair,checkMembers,primary}={}){
  const svr=createServer();svr.listen(0,'127.0.0.1');await once(svr,'listening');
  const port=svr.address().port;svr.close();await once(svr,'close');
  const env={SITE_ORIGIN:site,PORT:port,WORK_DIR:s.dir,PATH:process.env.PATH};
  if(primary)Object.assign(env,{STATION_LOGIN_MODE:'wecom',STATION_ADMIN_PERSON_ID:String(primary)});
  if(config){
    env.STATION_WECOM_CONFIG_FILE=join(s.dir,'fake.json');
    writeFileSync(env.STATION_WECOM_CONFIG_FILE,JSON.stringify(config));
  }
  if(appPair){
    env.STATION_WECOM_APP_CONFIG_FILE=join(s.dir,'fixture-app.json');
    writeFileSync(env.STATION_WECOM_APP_CONFIG_FILE,JSON.stringify(appPair));
  }
  if(checkMembers){
    env.STATION_WECOM_CHECK_MEMBERS_FILE=join(s.dir,'fixture-roster.json');
    writeFileSync(env.STATION_WECOM_CHECK_MEMBERS_FILE,JSON.stringify(checkMembers));
  }
  const child=spawn(process.execPath,['--disable-warning=ExperimentalWarning','--input-type=module','-e',
    "import {mockApi} from './test/wecom-api-fixture.mjs';globalThis.fetch=mockApi();await import('./server.mjs')",
    '--','server.mjs',...(appMode?['--wecom-app-callback='+appMode]:[])],
    {env,cwd:join(import.meta.dirname,'..')});
  t.after(async()=>{if(child.exitCode===null){child.kill();await once(child,'exit')}});
  await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw Error('startup failed')})]);
  const http=(path,body,host=callbackHost,method=body?'POST':'GET',origin=site)=>new Promise((resolve,reject)=>{
    const headers={Host:host};
    if(path.startsWith('/api/')&&origin)Object.assign(headers,{Origin:origin,'X-Soluna':'1','Content-Type':'application/json'});
    const req=request({host:'127.0.0.1',port,path,headers,method},res=>{
      let data='';res.on('data',x=>data+=x);res.on('end',()=>resolve({status:res.statusCode,data,
        ...(res.headers.location?{location:res.headers.location}:{})}));
    });
    req.on('error',reject);req.end(body);
  });
  http.port=port;
  return http;
}
if(process.env.STATION_TEST_PLAYWRIGHT)test('Offline browser sign-in on the unified site',async t=>{
  const {checkBrowser}=await import('./wecom-browser.mjs');
  await checkBrowser(async(mode,authorized,check,primary)=>{
    const s=fixture(t),cfg={...example,mode};
    if(primary){
      prepareTeam(s);
      cfg.members=[];
    }
    if(authorized){
      const w=createSuite(s,cfg,{fetcher:mockApi(),background:false});
      populate(w);await w.drain();
    }
    return (await launch(t,s,cfg,{checkMembers:check?example.members:undefined,primary})).port;
  });
});
function prepareTeam(s){
  s.run('UPDATE people SET manager=1 WHERE id=1');
  s.run("INSERT INTO people(id,name,login,password,team) SELECT 2,'测试员工','13800000001',password,team FROM people WHERE id=1");
  s.run('INSERT INTO temporary_passwords VALUES(2,?)',Date.now()+86400000);
  s.run("INSERT INTO people(id,name,login,password,team,manager) SELECT 3,'其他管理','13800000002',password,team,1 FROM people WHERE id=1");
}
test('Team login restricts password sessions to the primary admin even when enterprise authorization is down',async t=>{
  const s=fixture(t);
  prepareTeam(s);
  const http=await launch(t,s,{...example,mode:'account',members:[]},{primary:1});
  const attempt=login=>http('/api/login',JSON.stringify({login,password:'not-a-real-account'}));
  const anon=JSON.parse((await http('/api/state')).data);
  assert(anon.wecomOnly&&anon.adminLogin&&!anon.wecom&&!anon.accepting&&!anon.accounts&&!anon.wecomPair);
  assert.equal((await http('/admin')).status,200);
  assert.equal((await http('/api/register','{}')).status,403);
  for(const login of ['admin','13800000001','13800000002'])assert.equal((await attempt(login)).status,400);
  assert.equal((await attempt('13800000000')).status,200);
  assert.equal(s.get('SELECT COUNT(*) n FROM sessions WHERE person!=1').n,0);
  assert.equal(s.get('SELECT COUNT(*) n FROM temporary_passwords').n,1);
});
test('Binding is tenant scoped, single-use, expires, and cannot grant a session by itself',async t=>{
  const s=fixture(t);
  prepareTeam(s);
  const cfg={...example,mode:'account',members:[]};
  const opts={firstLink:true,background:false,fetcher:mockApi()};
  const w=createSuite(s,cfg,opts);
  populate(w);await w.drain();
  const finish=async()=>{
    const flow=w.begin('wxwork'),url=new URL(flow.url);
    url.searchParams.set('code','test-only');
    return w.finish(url,flow.cookie);
  };
  const first=await finish();
  assert(!first.id&&first.linkCookie);
  const original=w.links.read(first.linkCookie);
  assert.ok(/^\d{8}$/.test(original));
  assert(!w.links.read(''));
  const next=await finish();
  assert(!w.links.read(first.linkCookie));
  const code=w.links.read(next.linkCookie);
  const bind={action:'bindWx',person:2,code,confirmed:true,expectedManager:false};
  const write=p=>s.tx(()=>w.links.manage(1,p));
  assert.throws(()=>write({...bind,confirmed:false}));
  assert.throws(()=>write({...bind,person:3}));
  assert.throws(()=>write({...bind,code:original}));
  write(bind);
  assert(!w.links.read(next.linkCookie));
  assert.throws(()=>write({...bind,person:3,expectedManager:true}));
  assert(!s.get('SELECT 1 FROM sessions'));
  assert.equal((await finish()).id,2);
  const other=createSuite(s,cfg,opts);
  assert(other.links.status(2).linked);
  assert(!JSON.stringify(s.all('SELECT * FROM wx_binding')).includes('mock-employee'));
  const unbind={action:'unbindWx',person:2,confirmed:true};
  assert.throws(()=>write({...unbind,version:'stale'}));
  write({...unbind,version:w.links.status(2).version});
  const expiring=await finish();
  const before=Date.now;
  try{
    Date.now=()=>before()+610000;
    assert(!w.links.read(expiring.linkCookie));
  }finally{Date.now=before}
  w.record({kind:'cancel_auth',time:at,payload:example.corpId});
  assert(!w.links.read(expiring.linkCookie));
});
test('Optional verification is password-session bound, one-use and cannot become a login',async t=>{
  const s=fixture(t),cfg={...example,mode:'account'},opts={fetcher:mockApi(),background:false};
  const account={sid:'test-password-digest',id:1};
  const normal=createSuite(s,cfg,opts);
  populate(normal);await normal.drain();
  assert.equal(normal.check,undefined);
  assert.throws(()=>createSuite(s,example,{...opts,checkMembers:example.members}));
  assert.throws(()=>createSuite(s,cfg,{...opts,checkMembers:[]}));
  const w=createSuite(s,cfg,{...opts,checkMembers:example.members});
  assert(!w.ready()&&!w.only);
  assert.throws(()=>w.begin('wxwork'));
  assert.throws(()=>w.check.begin('wxwork',account));
  s.run('INSERT INTO sessions VALUES(?,?,?)',account.sid,1,Date.now()+300000);
  assert(!w.check.eligible({...account,id:99}));
  assert(!w.check.eligible({...account,sid:'other'}));
  function run(service){
    const flow=service.check.begin('wxwork',account);
    const url=new URL(flow.url);
    url.searchParams.set('code','simulated');
    return [url,flow.cookie];
  }
  const [url,cookie]=run(w);
  assert.equal(await w.finish(url,cookie),undefined);
  await w.check.finish(url,'');
  assert.equal(w.check.take(account.sid),undefined);
  assert.equal(await w.check.finish(url,cookie),undefined);
  assert.equal(w.check.take('other'),undefined);
  assert.equal(w.check.take(account.sid),true);
  await w.check.finish(url,cookie);
  assert.equal(w.check.take(account.sid),undefined);
  const wrong=createSuite(s,cfg,{...opts,checkMembers:[{userId:'other-member',personId:1}]});
  await wrong.check.finish(...run(wrong));
  assert.equal(wrong.check.take(account.sid),false);
  const signingOut=run(w);
  s.run('DELETE FROM sessions');
  await w.check.finish(...signingOut);
  assert.equal(w.check.take(account.sid),undefined);
  assert.equal(s.get('SELECT count(*) n FROM sessions').n,0);
  assert.equal(s.get('SELECT count(*) n FROM wx_session').n,0);
});
test('HTTP signed GET/POST pass, incorrect signature fails, password API stays closed in WeCom mode',async t=>{
  const s=fixture(t),http=await launch(t,s,example,{appMode:'shared'});
  const url=signed('fixture-echo');
  assert.deepEqual(await http(callbackPath+url.search),{status:200,data:'fixture-echo'});
  const ticket=event('suite_ticket','local-ticket');
  assert.deepEqual(await http(callbackPath+ticket.url.search,ticket.body),{status:200,data:'success'});
  assert(s.get('SELECT 1 FROM wx_ticket'));
  assert.equal((await http(callbackPath)).status,403);
  assert.equal((await http(callbackPath+'?bad=1',ticket.body)).status,403);
  assert.equal((await http('/api/state')).status,401);
  assert.equal((await http('/api/state',null,'task.solunahookah.com')).status,403);
  assert.equal((await http(appCallbackPath+signed('echo',example.corpId).search)).status,503);
  for(const path of ['/api/login','/api/register'])assert.equal((await http(path,'{}',new URL(site).host)).status,403);
});
test('HTTP default branch has no WeCom credentials, keeps account login and isolated hosts',async t=>{
  const s=fixture(t),http=await launch(t,s);
  assert.equal((await http(callbackPath)).status,503);
  assert.equal((await http(callbackPath,'<xml></xml>')).status,503);
  assert.equal((await http(appCallbackPath)).status,404);
  const host=new URL(site).host;
  assert.equal((await http('/auth/wecom',null,host)).status,303);
  assert.equal((await http('/api/login',JSON.stringify({login:'13800000000',password:'not-a-real-account'}),host)).status,200);
  assert(!s.get("SELECT 1 FROM sqlite_master WHERE name='wx_ticket'"));
});

function applicationEvent(tenant,{agent='42',outerAgent=agent,innerTo=tenant,outerTo=tenant,
  type='event',name='enter_agent',extra='',pair=example}={}){
  const agentTag=id=>id?'<AgentID>'+id+'</AgentID>':'';
  const message='<xml><ToUserName><![CDATA['+innerTo+']]></ToUserName><FromUserName>test-member</FromUserName>'+
    '<CreateTime>'+at+'</CreateTime><MsgType>'+type+'</MsgType>'+
    (type==='event'?'<Event>'+name+'</Event>':'<Content>mock employee message</Content>')+
    agentTag(agent)+extra+'</xml>';
  const url=signed(message,tenant,at,pair),echo=url.search;
  const body='<xml><ToUserName>'+outerTo+'</ToUserName>'+agentTag(outerAgent)+
    '<Encrypt><![CDATA['+url.searchParams.get('echostr')+']]></Encrypt></xml>';
  url.searchParams.delete('echostr');
  return {path:appCallbackPath+url.search,body,echo};
}
test('Unified site keeps password sign-in and CSRF protection with an active grant',async t=>{
  const s=fixture(t),cfg={...example,mode:'account'},w=createSuite(s,cfg,{fetcher:mockApi(),background:false});
  populate(w);await w.drain();
  const http=await launch(t,s,cfg);
  assert.equal(site,'https://soluna.dusts.me');
  assert.equal((await http('/')).status,200);
  assert.deepEqual(await http('/healthz'),{status:200,data:'SOLUNA OK'});
  assert.equal((await http('/healthz',null,callbackHost,'HEAD')).status,200);
  const state=await http('/api/state');
  assert.equal(state.status,401);
  assert(!('wecomOnly' in JSON.parse(state.data)));
  for(const path of ['/auth/wecom','/auth/callback?code=fixture']){
    assert.deepEqual(await http(path),{status:303,data:'',location:'/'});
  }
  const login=JSON.stringify({login:'13800000000',password:'not-a-real-account'});
  for(const origin of [null,'https://task.solunahookah.com']){
    assert.equal((await http('/api/login',login,callbackHost,'POST',origin)).status,403);
  }
  assert.equal((await http('/api/login',login)).status,200);
  assert.equal(s.get('SELECT COUNT(*) n FROM wx_session').n,0);
});
test('Default deployment leaves application callbacks closed with an active grant, valid signatures and an unused app file',async t=>{
  const s=fixture(t),cfg={...example,mode:'account'};
  const w=createSuite(s,cfg,{fetcher:mockApi(),background:false});
  populate(w);await w.drain();
  assert.equal(w.application,undefined);
  assert.equal(s.get('SELECT count(*) n FROM wx_grant WHERE agent IS NOT NULL').n,1);
  // Invalid application configuration would fail startup if it were consumed.
  const http=await launch(t,s,cfg,{appPair:{}});
  const event=applicationEvent(example.corpId);
  for(const r of [await http(appCallbackPath),await http(appCallbackPath+signed('echo',example.corpId).search),
    await http(event.path,event.body),await http(appCallbackPath,'<xml/>')]){
    assert.deepEqual(r,{status:404,data:''});
  }
  assert.deepEqual(await http(callbackPath+signed('template-only').search),{status:200,data:'template-only'});
  assert.equal((await http(callbackPath)).status,403);
  assert.equal((await http('/api/state')).status,401);
  assert.equal(s.get('SELECT count(*) n FROM wx_session').n,0);
});
test('Application challenge binds the verified enterprise and rejects replays, crossed paths and cancellation',async t=>{
  const s=fixture(t),tenant='case-Sensitive-OpenID',cfg={...example,mode:'account',verifyCorpPair:true};
  const w=createSuite(s,cfg,v2({tenant}));populate(w);await w.drain();
  const http=await launch(t,s,cfg,{appMode:'shared'}),good=signed('only+纯文本',tenant);
  const path=appCallbackPath+good.search;
  assert.equal(appCallbackPath,'/wecom/app/callback');
  assert.deepEqual(await http(path),{status:200,data:'only+纯文本'});
  assert.equal((await http(path,null,callbackHost+':443')).status,200);
  assert.equal((await http(path,null,'task.solunahookah.com')).status,403);
  assert.equal((await http(path,null,callbackHost,'PUT')).status,405);
  for(const url of [signed('x'),signed('x',tenant.toLowerCase()),signed('x',example.corpId),signed('x',tenant,at-400)]){
    assert.equal((await http(appCallbackPath+url.search)).status,403);
  }
  for(const bad of [appCallbackPath,path+'&nonce=duplicate',path.replace('nonce=fixture','nonce=x'),
    callbackPath+good.search,appCallbackPath+applicationEvent(tenant).echo]){
    assert.equal((await http(bad)).status,403);
  }
  for(const wrong of [appCallbackPath+'/','/other/..'+appCallbackPath,'/wecom/app/%63allback']){
    assert.notEqual((await http(wrong+good.search)).status,200);
  }
  assert.equal((await http(appCallbackPath,'x'.repeat(96*1024+1))).status,413);
  w.record({kind:'cancel_auth',time:at,payload:tenant});
  assert.equal((await http(path)).status,503);
  assert.equal((await http(callbackPath+signed('ok').search)).status,200);
});
test('Application messages are acknowledged without storing content, changing authorization or signing in',async t=>{
  const s=fixture(t),cfg={...example,mode:'account'},w=createSuite(s,cfg,{fetcher:mockApi(),background:false});
  populate(w);await w.drain();
  const http=await launch(t,s,cfg,{appMode:'shared'});
  const snapshot=()=>['wx_ticket','wx_grant','wx_inbox','wx_session','sessions'].map(table=>s.all('SELECT * FROM '+table));
  const initial=snapshot();
  for(const options of [{},{type:'text'},{name:'change_contact',agent:''}]){
    const {path,body}=applicationEvent(example.corpId,options);
    assert.deepEqual(await http(path,body),{status:200,data:''});
    assert.equal((await http(path.replace(appCallbackPath,callbackPath),body)).status,403);
    assert.equal((await http(path,'<!DOCTYPE bad>'+body)).status,403);
  }
  for(const bad of [{agent:'44'},{outerAgent:'43'},{innerTo:'different'},{outerTo:'different'},
    {agent:''},{type:'text',agent:''},{name:''},{extra:'<InfoType>cancel_auth</InfoType>'},
    {extra:'<AgentID>42</AgentID>'},{extra:'<SuiteId>fixture-suite</SuiteId>'}]){
    const {path,body}=applicationEvent(example.corpId,bad);
    assert.equal((await http(path,body)).status,403);
  }
  const cancel=event('cancel_auth',example.corpId);
  assert.equal((await http(appCallbackPath+cancel.url.search,cancel.body)).status,403);
  assert.deepEqual(snapshot(),initial);
});
test('An explicit application pair is isolated from the template and has no implicit fallback',async t=>{
  const s=fixture(t),cfg={...example,mode:'account'},opts={fetcher:mockApi(),background:false};
  const pair={token:'app-test-only',encodingAESKey:Buffer.alloc(32,5).toString('base64').slice(0,43)};
  assert.throws(()=>createSuite(s,cfg,{...opts,appKeys:{}}));
  const w=createSuite(s,cfg,opts);populate(w);await w.drain();
  const http=await launch(t,s,cfg,{appMode:'dedicated',appPair:pair});
  assert.equal((await http(callbackPath+signed('template').search)).status,200);
  assert.equal((await http(appCallbackPath+signed('app',example.corpId,at,pair).search)).status,200);
  for(const wrong of [example,{...pair,token:example.token},{...example,token:pair.token}]){
    assert.equal((await http(appCallbackPath+signed('app',example.corpId,at,wrong).search)).status,403);
  }
  const {path,body}=applicationEvent(example.corpId,{pair});
  assert.deepEqual(await http(path,body),{status:200,data:''});
});

// Model the two distinct v2 responses. A successful exchange includes no agent list.
function v2({tenant='case-Sensitive-OpenID',retry=false,wrongProof=false,onDetails,converted,ambiguous=false}={}){
  const calls=[];
  const fetcher=async(url,opts)=>{
    const op=url.pathname.split('/').at(-1);
    calls.push(op);
    const input=opts.body?JSON.parse(opts.body):{};
    const ok=data=>({ok:true,json:async()=>({errcode:0,...data})});
    assert.equal(url.origin,'https://qyapi.weixin.qq.com');
    assert.equal(opts.redirect,'error');
    switch(op){
      case 'get_suite_token':
        return ok({suite_access_token:'fake-suite',expires_in:7200});
      case 'get_permanent_code':
        assert(url.pathname.includes('/v2/'));
        return ok({auth_corp_info:{corpid:tenant,corp_name:'同名企业'},permanent_code:'fixture-permanent-only'});
      case 'get_provider_token':
        return ok({provider_access_token:'simulated-provider',expires_in:7200});
      case 'corpid_to_opencorpid':
        assert.equal(input.corpid,example.corpId);return ok({open_corpid:converted});
      case 'gettoken':
        assert.equal(url.searchParams.get('corpsecret'),'fixture-permanent-only');
        if(wrongProof||url.searchParams.get('corpid')!==example.corpId)return ok({errcode:40013});
        return ok({access_token:'fixture-verified',expires_in:7200});
      case 'get_auth_info':{
        assert(url.pathname.includes('/v2/'));
        assert.equal(input.auth_corpid,tenant);
        assert.equal(input.permanent_code,'fixture-permanent-only');
        if(onDetails)onDetails();
        if(retry){retry=false;throw Error('offline')}
        const agent={agentid:42,is_customized_app:true};
        return ok({auth_corp_info:{corpid:tenant},auth_info:{agent:ambiguous?[agent,{...agent,agentid:45}]:[agent]}});
      }
      default:throw Error('Unexpected service request');
    }
  };
  return {calls,fetcher,background:false};
}
test('v2 staged exchange survives restart, retry after consumed code expires, no login switch',async t=>{
  const s=fixture(t),opts=v2({retry:true}),cfg={...example,mode:'account',verifyCorpPair:true};
  const w=createSuite(s,cfg,opts);populate(w);await w.drain();
  assert.deepEqual(opts.calls,['get_suite_token','get_permanent_code','gettoken','get_auth_info']);
  const pending=s.get('SELECT * FROM wx_inbox');
  assert.equal(pending.kind,'resolve');
  assert(!Buffer.from(pending.data).includes('fixture-permanent-only'));
  assert.equal(s.get("SELECT result FROM wx_progress WHERE stage='details'").result,'retry');
  assert(!s.get('SELECT 1 FROM wx_grant'));
  s.run('UPDATE wx_inbox SET at=?',at-700);
  const w2=createSuite(s,cfg,opts);await w2.drain();
  assert.equal(opts.calls.filter(x=>x==='get_permanent_code').length,1);
  assert.equal(s.get('SELECT agent FROM wx_grant').agent,'42');
  assert(!Buffer.from(s.get('SELECT data FROM wx_grant').data).includes('fixture-permanent-only'));
  assert.equal(s.get('SELECT data FROM wx_inbox').data,null);
  assert(!w2.ready()&&!w2.only);
  assert.throws(()=>w2.begin('test'));
  w2.record({kind:'change_auth',time:at,payload:'case-Sensitive-OpenID'});await w2.drain();
  assert.equal(opts.calls.filter(x=>x==='get_auth_info').length,3);
  w2.record({kind:'cancel_auth',time:at,payload:'case-sensitive-openid'});
  assert(s.get('SELECT 1 FROM wx_grant WHERE agent IS NOT NULL'));
  w2.record({kind:'cancel_auth',time:at,payload:'case-Sensitive-OpenID'});
  assert(!s.get('SELECT 1 FROM wx_grant WHERE data IS NOT NULL'));
});
test('An encrypted applicant cannot choose the target enterprise or force a login',async t=>{
  const s=fixture(t),opts=v2({wrongProof:true});
  const w=createSuite(s,{...example,verifyCorpPair:true},opts);
  populate(w);await w.drain();
  assert(!w.ready());assert(!s.get('SELECT 1 FROM wx_grant'));
  assert.equal(s.get("SELECT result FROM wx_progress WHERE stage='identity'").result,'pending');
  assert.equal(s.get("SELECT code FROM wx_progress WHERE stage='identity'").code,40013);
  assert(!opts.calls.includes('get_auth_info'));
  assert.equal(opts.calls.filter(x=>x==='gettoken').length,1);
  w.record({kind:'cancel_auth',time:at,payload:'case-Sensitive-OpenID'});
  assert(!s.get('SELECT 1 FROM wx_inbox WHERE data IS NOT NULL'));
});
test('Provider conversion and a pinned identity compare encrypted IDs case-sensitively',async t=>{
  const s=fixture(t),opts=v2({converted:'case-Sensitive-OpenID'});
  const w=createSuite(s,{...example,providerCorpId:'test-provider',providerSecret:'fake-only'},opts);
  populate(w);await w.drain();
  assert(w.ready());assert(opts.calls.includes('corpid_to_opencorpid'));
  assert.equal(new URL(w.begin('wxwork').url).searchParams.get('appid'),'case-Sensitive-OpenID');
  const mismatch=createSuite(s,{...example,openCorpId:'case-sensitive-openid'},opts);
  assert(!mismatch.ready());
  const other=v2({converted:'case-sensitive-openid'});
  const s2=fixture(t),w2=createSuite(s2,{...example,verifyCorpPair:true,providerCorpId:'test-provider',providerSecret:'fake-only'},other);
  populate(w2);await w2.drain();
  assert(!w2.ready()&&!other.calls.includes('gettoken'));
});
test('Mid-request cancellation and ambiguous applications cannot commit a grant',async t=>{
  for(const ambiguous of [false,true]){
    const s=fixture(t),tenant='org-open';
    const opts=v2({tenant,ambiguous,onDetails:ambiguous?null:()=>w.record({kind:'cancel_auth',time:at,payload:tenant})});
    const w=createSuite(s,{...example,openCorpId:tenant},opts);
    populate(w);await w.drain();
    assert(opts.calls.includes('get_auth_info'));
    assert(!w.ready()&&!s.get('SELECT 1 FROM wx_grant WHERE agent IS NOT NULL'));
  }
});
test('Before template secret, only the most recent ticket is saved and no token is requested',async t=>{
  const s=fixture(t),opts=v2();
  const w=createSuite(s,{...example,mode:'account',suiteSecret:undefined,corpId:undefined},opts);
  w.record({kind:'suite_ticket',time:at,payload:'fresh'});
  w.record({kind:'suite_ticket',time:at-7,payload:'earlier'});
  assert.throws(()=>w.record({kind:'create_auth',time:at,payload:'test-only'}));
  await w.drain();assert.equal(opts.calls.length,0);
  assert.equal(s.get('SELECT at FROM wx_ticket').at,at);
  assert(!w.ready());
});

test('Signed callbacks can arrive before a ticket, authorize once, renew, then revoke without password logout',async t=>{
  const s=fixture(t),opts=v2(),cfg={...example,mode:'account',verifyCorpPair:true};
  const w=createSuite(s,cfg,opts);
  s.run("INSERT INTO sessions VALUES('test-account-session',1,?)",Date.now()+300000);
  async function deliver(kind,value,when){
    const {url,body}=event(kind,value,when);
    let code,reply;
    const req={headers:{'content-length':String(body.length)},method:'POST',
      async *[Symbol.asyncIterator](){yield body.subarray(0,50);yield body.subarray(50)}};
    await receive(req,{writeHead(n){code=n},end(v){reply=v}},url,w);
    assert.equal(code,200);assert.equal(reply,'success');
  }
  await deliver('create_auth','fake-authorization',at-4);
  await w.drain();
  assert.equal(opts.calls.length,0);
  assert.equal(s.get('SELECT count(*) n FROM wx_inbox WHERE data IS NOT NULL').n,1);
  await deliver('suite_ticket','fake-ticket',at-3);
  await w.drain();
  await deliver('create_auth','fake-authorization',at-4);
  await w.drain();
  assert.equal(opts.calls.filter(x=>x==='get_permanent_code').length,1);
  assert.equal(s.get('SELECT agent FROM wx_grant').agent,'42');
  assert(!w.ready()&&!w.only);
  await deliver('reset_permanent_code','fake-reset',at-1);
  await w.drain();
  assert.equal(s.get('SELECT at FROM wx_grant').at,at-1);
  await deliver('cancel_auth','case-Sensitive-OpenID',at);
  assert.equal(s.get('SELECT data FROM wx_grant').data,null);
  assert(s.get("SELECT 1 FROM sessions WHERE digest='test-account-session'"));
});

test('A denied suite exchange stores only a numeric error and a new ticket permits recovery',async t=>{
  const s=fixture(t),base=v2(),opts={background:false};
  let fail=true;
  opts.fetcher=async(url,init)=>{
    if(fail)return {ok:true,json:async()=>({errcode:60020,errmsg:'sensitive provider message'})};
    return base.fetcher(url,init);
  };
  const w=createSuite(s,{...example,mode:'account',verifyCorpPair:true},opts);
  populate(w);await w.drain();
  const result=s.get("SELECT * FROM wx_progress WHERE stage='suite'");
  assert.equal(result.code,60020);assert(!JSON.stringify(result).includes('sensitive'));
  assert(s.get("SELECT 1 FROM wx_inbox WHERE kind='create_auth' AND data IS NOT NULL"));
  fail=false;w.record({kind:'suite_ticket',time:at,payload:'fresh-test-ticket'});await w.drain();
  assert.equal(s.get("SELECT result FROM wx_progress WHERE stage='suite'").result,'ok');
  assert(s.get("SELECT 1 FROM wx_grant WHERE agent='42'"));
});

test('An ambiguous identity is held until a trusted pin is configured, without exchanging the temporary code again',async t=>{
  const s=fixture(t),opts=v2({wrongProof:true}),cfg={...example,mode:'account',verifyCorpPair:true};
  const w=createSuite(s,cfg,opts);populate(w);await w.drain();
  assert(!s.get('SELECT 1 FROM wx_grant'));
  const trusted=createSuite(s,{...cfg,openCorpId:'case-Sensitive-OpenID'},opts);
  await trusted.drain();
  assert.equal(opts.calls.filter(x=>x==='get_permanent_code').length,1);
  assert(s.get("SELECT 1 FROM wx_grant WHERE agent='42'"));
  assert(!trusted.ready()&&!trusted.only);
});
