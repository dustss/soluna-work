import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {createServer,request} from 'node:http';
import {spawn,spawnSync} from 'node:child_process';
import {delivery} from '../wecom/delivery.mjs';
import {counts,menu,board,sameBoard,sameMenu} from '../wecom/station.mjs';
import {once} from 'node:events';
import {openStore,stamp,today} from '../db.mjs';
import {act,state} from '../work.mjs';
import {createSuite,site} from '../wecom/suite.mjs';
import {directInUse,revertIdentity} from '../wecom/direct.mjs';
import {rememberedLogins} from '../wecom/remember.mjs';
import {directory} from './direct-fixture.mjs';

const config={suiteId:'mock-suite',agentId:42,corpId:'example-org',suiteSecret:'offline',
  token:'mock',encodingAESKey:Buffer.alloc(32,9).toString('base64').slice(0,43)};
const hash=s=>createHash('sha256').update(s).digest('hex');
const scope=config.suiteId+'/'+config.corpId,realm=hash(JSON.stringify([scope,config.corpId,'42']));
const member=uid=>hash(scope+'/'+uid);
const at=Math.floor(Date.now()/1000);
const resolve=(w,flow,code)=>{
  const back=new URL(site+'/auth/callback');
  back.searchParams.set('code',code);
  back.searchParams.set('state',new URL(flow.url).searchParams.get('state'));
  return w.finish(back,flow.cookie);
};
async function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'soluna-direct-'));
  const s=openStore(dir);
  t.after(()=>{s.db.close();rmSync(dir,{recursive:true,force:true})});
  for(const id of [1,2,3])s.run(`INSERT INTO people(id,name,nickname,login,team,password,manager,intro)
    VALUES(?,'同一称呼','旧昵称',?,'原职位','',?,'原资料')`,id,'1380000000'+id,+(id!==3));
  s.run("INSERT INTO temporary_passwords VALUES(2,?)",Date.now()+60000);
  s.run("INSERT INTO candidates(name,team) VALUES('同一称呼','旧团队')");
  s.createTask({title:'保留记录',brief:'内容',criteria:'确认',owner:1,reviewer:2,due:'2099-01-10T20:00',priority:2},1);
  const build=(stage,opts={},primary=1)=>createSuite(s,config,{background:false,fetcher:directory(opts),firstLink:true,stage,primary});
  const legacy=build();
  legacy.record({kind:'suite_ticket',payload:'offline',time:at-2});
  legacy.record({kind:'create_auth',payload:'offline',time:at-1});
  await legacy.drain();
  const bind=(id,uid)=>s.run('INSERT INTO wx_binding VALUES(?,?,?,?,?)',realm,member(uid),id,stamp(),'v'+id);
  bind(1,'owner');
  const session=(w,id,name,uid)=>{
    s.run('INSERT INTO sessions VALUES(?,?,?)',name,id,Date.now()+600000);
    if(uid)w.mark(name,member(uid));
  };
  session(legacy,1,'primary','owner');
  session(legacy,1,'password');
  const stage=build('prepare');
  const approve=()=>resolve(stage,stage.attest('wxwork','primary'),'owner');
  const go=async()=>{await approve();return build('direct')};
  const person=id=>({...s.get('SELECT id,manager FROM people WHERE id=?',id),direct:true});
  return {s,build,bind,stage,approve,go,session,person};
}
test('No automatic administrator, password, wrong identity, switched view or stale session proof',async t=>{
  const {s,stage,build,approve}=await setup(t);
  assert.throws(()=>build('direct'));
  assert.throws(()=>stage.attest('','password'));
  assert.throws(()=>build('prepare',{},2).attest('','primary'));
  s.run("INSERT INTO employee_sessions VALUES('primary')");
  assert.throws(()=>stage.attest('','primary'));
  s.run('DELETE FROM employee_sessions');
  const flow=stage.attest('Chrome','primary');
  await assert.rejects(resolve(stage,flow,'new'));
  assert.equal(await resolve(stage,flow,'owner'),undefined);
  assert.throws(()=>build('direct'));
  await approve();
  assert.equal(s.get('SELECT sum(manager) n FROM people').n,2);
  s.run("UPDATE sessions SET expires=0 WHERE digest='primary'");
  assert.throws(()=>build('direct'));
  assert(!directInUse(s));
});
test('Proof expires and pins the grant, owner, realm and binding version',async t=>{
  const {s,build,approve}=await setup(t);
  await approve();
  s.run('UPDATE wx_cutover SET expires=1');
  assert.throws(()=>build('direct'));
  await approve();s.run('UPDATE wx_grant SET at=at+1');
  assert.throws(()=>build('direct'));
  await approve();s.run("UPDATE wx_binding SET version='replacement'");
  assert.throws(()=>build('direct'));
  await approve();s.run("UPDATE wx_binding SET realm='different'");
  assert.throws(()=>build('direct'));
  assert.equal(s.get('SELECT sum(active) n FROM people').n,3);
  assert(!s.get("SELECT 1 FROM sqlite_master WHERE name='wx_before_direct'"));
});
test('Only verified active explicit members enter. Same name and multiple clients stay separate',async t=>{
  const {s,go,build,bind,person}=await setup(t);
  bind(3,'former');s.run('UPDATE people SET active=0 WHERE id=3');
  const w=await go();
  const login=(uid,client=w)=>resolve(client,client.begin('Chrome'),uid);
  assert.equal(s.get('SELECT sum(manager) n FROM people').n,1);
  assert.equal(s.get('SELECT sum(active) n FROM people').n,1);
  assert.equal(s.get('SELECT count(*) n FROM sessions WHERE expires>0').n,0);
  for(const who of ['outside','stranger','unknown','left','locked','missing','changed','ambiguous','inactive','exited','former','interrupted']){
    await assert.rejects(login(who));
  }
  for(const agent of [{agentid:41},{close:1},{customized_publish_status:1},{allow_userinfos:null}]){
    await assert.rejects(login('new',build('direct',{agent})));
  }
  assert.equal(s.get('SELECT count(*) n FROM people').n,3);
  assert.equal((await login('owner')).id,1);
  const [a,b]=await Promise.all([login('new'),resolve(w,w.begin('wxwork'),'new')]);
  assert.equal(a.id,b.id);assert(a.id>3);
  const other=await login('same');
  assert.notEqual(a.id,other.id);
  assert.equal(person(a.id).manager,0);
  assert.equal(s.get('SELECT count(*) n FROM people WHERE manager=1').n,1);
  assert.equal(s.get("SELECT count(*) n FROM people WHERE login like 'wecom-%' AND password=''").n,2);
  const hidden=await login('masked');
  assert.equal(s.get('SELECT name FROM people WHERE id=?',hidden.id).name,'企微成员 #'+hidden.id);
  const data=state(s,person(1),false);
  assert(!JSON.stringify(data).includes('not-for-output'));
  assert(!data.people.some(p=>p.id===3));
  assert.equal(data.people.find(p=>p.id===2).name,'历史成员 #2');
  assert(data.tasks[0].pendingReviewer);
  assert.equal(s.get('SELECT count(*) n FROM candidates WHERE linked IS NOT NULL').n,0);
  assert.equal((await login('new',build('direct'))).id,a.id);
  assert(!w.permits({scope:'foreign',member:a.member},a.id));
  assert(!w.permits({scope,member:a.member},1));
});
test('Grant changes during the profile lookup, cancellation and invalid owner fail closed',async t=>{
  const {s,go,build}=await setup(t);
  await go();
  const w=build('direct',{hook:()=>s.run('UPDATE wx_grant SET at=at+1')});
  await assert.rejects(resolve(w,w.begin(''),'new'));
  assert.equal(s.get('SELECT count(*) n FROM people').n,3);
  s.run('UPDATE people SET active=0 WHERE id=1');
  assert(!w.ready());assert.throws(()=>build('direct'));
  s.run('UPDATE people SET active=1 WHERE id=1');
  w.record({kind:'cancel_auth',time:at+3,payload:config.corpId});
  assert(!w.ready());
});
test('Only original WeCom owner grants and revokes, cannot change self, bypass confirmation or replay',async t=>{
  const {s,go,person,session}=await setup(t),w=await go();
  session(w,1,'mine','owner');
  const id=(await resolve(w,w.begin(''),'new')).id;
  session(w,id,'newsession','new');
  const p={action:'directRole',person:id,confirmed:true,manager:true,revision:0};
  const change=(args,actor=person(1),sid='mine')=>s.tx(()=>w.identity.manage(actor,sid,args));
  for(const overrides of [{person:1},{person:2},{confirmed:false},{revision:1},{action:'wxManager'},{manager:1}]){
    assert.throws(()=>change({...p,...overrides}));
  }
  assert.throws(()=>change(p,person(id),'newsession'));
  assert.throws(()=>change(p,{...person(1),manager:0}));
  change(p);assert.equal(person(id).manager,1);
  assert.equal(s.get("SELECT expires FROM sessions WHERE digest='newsession'").expires,0);
  session(w,id,'again','new');
  assert.throws(()=>change({...p,person:1,manager:false},person(id),'again'));
  change({...p,manager:false,revision:1});assert.equal(person(id).manager,0);
  assert.throws(()=>change(p));
  assert.equal(s.get('SELECT count(*) n FROM people WHERE manager=1').n,1);
  assert(!w.identity.view(person(1),'mine').accounts.some(a=>'login' in a||'member' in a));
});
test('PC basic edits, trash and restore keep the original identity and pending handoff',async t=>{
  const {s,go,person}=await setup(t);
  const w=await go(),id=(await resolve(w,w.begin(''),'new')).id;
  const run=p=>s.tx(()=>act(s,person(1),{task:1,...p}));
  run({action:'editBasics',version:1,title:'调整名称',brief:'更新目标',priority:1});
  assert.equal(s.get('SELECT reviewer FROM tasks').reviewer,2);
  run({action:'delete',confirmed:true,version:2});
  const handoff={action:'handoffReviewer',previous:2,reviewer:id,confirmed:true};
  assert.throws(()=>run({...handoff,version:3}));
  assert.equal(state(s,person(1),false).trash[0].version,3);
  assert.equal(state(s,person(id),false).tasks.length,0);
  run({action:'restore',version:3});
  const row=state(s,person(1),false).tasks[0];
  assert(row.pendingReviewer&&row.reviewer===2&&row.version===4&&row.priority===1);
  assert.equal(s.get('SELECT active FROM people WHERE id=2').active,0);
  assert.throws(()=>run({action:'output',version:4,body:'成果'}),/交接/);
  run({...handoff,version:4});
  assert.equal(s.get('SELECT reviewer FROM tasks').reviewer,id);
});
test('企微成员可以编辑和完成明确无需验收的任务',async t=>{
  const {s,go,person}=await setup(t);
  await go();
  const run=p=>s.tx(()=>act(s,person(1),p));
  const form={title:'盘点',brief:'核对样品',requirements:'填写盘点清单',owner:1,
    due:'2099-01-10',priority:2,reviewer:null,needsReview:false};
  const {task}=run({...form,action:'create'});
  const row=()=>state(s,person(1),false).tasks.find(r=>r.id===task);
  assert.equal(row().mode,'none');
  assert.equal(row().reviewer,null);
  assert(!row().pendingReviewer);
  run({...form,action:'edit',task,version:row().version,title:'盘点样品'});
  run({action:'output',task,version:row().version,body:'盘点完成'});
  assert.equal(row().status,'done');
  assert(state(s,person(1),false).tasks.find(r=>r.id===1).pendingReviewer);
});
test('Pending reviewer stays intact, ordinary edits and output blocked, explicit handoff keeps history',async t=>{
  const {s,go,person}=await setup(t);
  const before=s.get('SELECT * FROM tasks');
  const w=await go();
  assert.deepEqual(s.get('SELECT * FROM tasks'),before);
  const run=(p,actor=1)=>s.tx(()=>act(s,person(actor),{task:1,...p}));
  run({action:'progress',body:'推进中'});
  assert.equal(s.get('SELECT reviewer FROM tasks').reviewer,2);
  const next=(await resolve(w,w.begin(''),'new')).id;
  assert.throws(()=>run({action:'edit',version:2,reviewer:next}),/交接/);
  assert.throws(()=>run({action:'output',version:2,body:'成果'}),/交接/);
  const p={action:'handoffReviewer',previous:2,reviewer:next,version:2,confirmed:true};
  for(const fields of [{previous:1},{version:1},{confirmed:false},{reviewer:1},{reviewer:2},{dialogue:{}}]){
    assert.throws(()=>run({...p,...fields}));
  }
  assert.throws(()=>run(p,next));
  run(p);assert.throws(()=>run(p));
  assert.equal(s.get('SELECT reviewer FROM tasks').reviewer,next);
  const logs=s.all("SELECT body FROM events WHERE task=1 AND target=2 AND kind='edit'");
  assert.equal(logs.length,1);
  assert.match(logs[0].body,/历史成员 #2/);
  assert.doesNotMatch(logs[0].body,/旧昵称|同一称呼/);
  assert.equal(person(next).manager,0);
  run({action:'output',version:3,body:'成果'});
  const source=s.get("SELECT id FROM events WHERE kind='output'").id;
  assert.throws(()=>run({action:'accept',source},1));
  run({action:'accept',source},next);
  assert.equal(s.get("SELECT status FROM tasks").status,'done');
  assert(!s.get('PRAGMA foreign_key_check'));
});
test('Rollback after new activity keeps all records, restores legacy access and expires sessions',async t=>{
  const {s,go,person,session,build}=await setup(t),w=await go();
  const id=(await resolve(w,w.begin(''),'new')).id;
  session(w,id,'directperson','new');
  s.tx(()=>act(s,person(id),{task:1,action:'comment',body:'保留业务更新'}));
  revertIdentity(s);
  assert(!directInUse(s));
  assert.equal(s.get('SELECT active FROM people WHERE id=?',id).active,0);
  assert.equal(s.get('SELECT sum(manager) n FROM people').n,2);
  assert.equal(s.get('SELECT sum(active) n FROM people').n,3);
  assert.equal(s.get('SELECT reviewer FROM tasks').reviewer,2);
  assert.equal(s.get('SELECT count(*) n FROM events').n,2);
  assert.equal(s.get('SELECT count(*) n FROM wx_binding').n,2);
  assert.equal(s.get('SELECT count(*) n FROM sessions WHERE expires>0').n,0);
  assert.equal(s.get('SELECT count(*) n FROM temporary_passwords').n,1);
  assert(!s.get('PRAGMA foreign_key_check'));
  assert.throws(()=>revertIdentity(s));assert.throws(()=>build('direct'));
});

import {DatabaseSync,backup as snapshot} from 'node:sqlite';
import {arm} from '../ops/identity.mjs';
import {readDirectory} from '../wecom/directory.mjs';
const scopeFor=(...users)=>({allow_userinfos:{user:users.map(userid=>({userid}))}});
const two=()=>({agent:scopeFor('owner','new')});
const count=(s,t)=>s.get('SELECT count(*) n FROM '+t).n;
async function armed(t){
  const {s,build}=await setup(t);
  const file=join(s.dir,'point.sqlite');
  await snapshot(s.db,file);
  const backup=new DatabaseSync(file,{readOnly:true});
  try{
    assert.throws(()=>arm(s,backup,2,config.corpId,'42',backup));
    s.run("UPDATE wx_binding SET version='changed'");
    assert.throws(()=>arm(s,backup,1,config.corpId,'42',backup));
    s.run("UPDATE wx_binding SET version='v1'");
    arm(s,backup,1,config.corpId,'42',backup);
  }finally{backup.close()}
  return {s,build};
}
test('Guarded rollout checks live scope and owner before atomic migration and imports only once',async t=>{
  const {s,build}=await armed(t);
  const testBad=async opts=>{
    await assert.rejects(build('direct',opts).identity.synchronize(undefined,true));
    assert(!directInUse(s));assert.equal(count(s,'people'),3);
    assert.equal(s.get('SELECT sum(manager) n FROM people').n,2);
    assert(!s.get("SELECT 1 FROM sqlite_master WHERE name='wx_before_direct'"));
  };
  await testBad({agent:scopeFor('owner','new','same')});
  await testBad({agent:scopeFor('new','same')});
  await testBad({agent:scopeFor('owner','missing')});
  const w=build('direct',two());
  const result=await w.identity.synchronize(undefined,true);
  assert.equal(result.added,1);assert.equal(result.updated,1);
  assert.equal(count(s,'people'),4);
  assert.equal(s.get('SELECT sum(manager) n FROM people').n,1);
  assert.equal(s.get("SELECT count(*) n FROM sessions WHERE expires>0").n,1);
  assert.equal(s.get("SELECT reviewer FROM tasks").reviewer,2);
  await assert.rejects(w.identity.synchronize(undefined,true));
  const again=build('direct',two());
  assert.equal(again.identity.armed,false);
  assert.equal((await again.identity.synchronize('primary')).added,0);
});
test('Owner one-click import and first login converge, no credentials or roles inherited',async t=>{
  const {s,go,build,session,person}=await setup(t);await go();
  const opts=two(),w=build('direct',opts);
  session(w,1,'trusted','owner');
  await assert.rejects(w.identity.synchronize('password'));
  const first=await w.identity.synchronize('trusted');
  const view=w.identity.view(person(1),'trusted');
  assert.equal(first.added,1);assert.equal(first.named,0);
  const record=view.accounts.find(a=>!a.primary);
  assert.equal(record.signed,0);
  assert.equal(person(record.id).manager,0);
  assert.equal(s.get('SELECT name FROM people WHERE id=?',record.id).name,'企微成员 #'+record.id);
  assert.throws(()=>w.identity.manage(person(1),'trusted',{action:'directRole',confirmed:true,person:record.id,manager:true,revision:0}));
  const task={action:'create',owner:record.id,reviewer:1,mode:'publisher',title:'仅模拟',brief:'内容',criteria:'核对',
    deliverable:'文档',due:'2099-01-01T00:00',priority:2};
  s.tx(()=>act(s,person(1),task));
  const logged=await resolve(w,w.begin('wxwork'),'new');
  assert.equal(logged.id,record.id);
  session(w,record.id,'ordinary','new');
  await assert.rejects(w.identity.synchronize('ordinary'));
  assert.equal(s.get('SELECT owner FROM tasks WHERE id=2').owner,logged.id);
  const again=await w.identity.synchronize('trusted');
  assert.equal(again.added,0);
  assert.equal(count(s,'people'),4);
  assert.equal(count(s,'wx_binding'),2);
});
test('Missing, disabled, reactivated and explicitly departed members remain distinct and recoverable',async t=>{
  const {s,go,build,session,person}=await setup(t);await go();
  const opts=two(),w=build('direct',opts);
  session(w,1,'trusted','owner');
  const sync=()=>w.identity.synchronize('trusted');
  await sync();
  const id=(await resolve(w,w.begin(''),'new')).id;
  session(w,id,'peer','new');
  s.run('UPDATE tasks SET reviewer=? WHERE id=1',id);
  opts.agent=scopeFor('owner','missing');
  await assert.rejects(sync());
  assert.equal(count(s,'wx_sync'),1);
  opts.agent=scopeFor('owner');
  const partial=await sync();
  assert.equal(partial.unverified,1);assert.equal(partial.archived,0);
  assert.equal(s.get('SELECT active FROM people WHERE id=?',id).active,1);
  assert.equal(s.get("SELECT expires FROM sessions WHERE digest='peer'").expires,0);
  assert(state(s,person(1),false).tasks[0].pendingReviewer);
  opts.agent=scopeFor('owner','new');opts.byId={new:{status:2}};
  const blocked=await sync();assert.equal(blocked.suspended,1);assert.equal(blocked.archived,0);
  opts.byId.new={status:1};await sync();
  assert.equal(s.get('SELECT active FROM people WHERE id=?',id).active,1);
  opts.byId.new={status:5};
  const left=await sync();assert.equal(left.archived,1);
  assert.equal(s.get('SELECT active FROM people WHERE id=?',id).active,0);
  assert.equal(s.get('SELECT reviewer FROM tasks').reviewer,id);
  assert.equal(count(s,'people'),4);
  assert.equal(count(s,'wx_binding'),2);
  opts.byId.new={status:1};await sync();
  await assert.rejects(resolve(w,w.begin(''),'new'));
  assert.equal(s.get('SELECT active FROM people WHERE id=?',id).active,0);
  assert(!s.get('PRAGMA foreign_key_check'));
});
test('Department tree respects root selection, excludes other branches and deduplicates across departments',async t=>{
  const {s,go,build,session}=await setup(t);await go();
  const one={userid:'owner',status:1,department:[2],name:'同名'};
  const other={userid:'new',status:1,department:[2,3],name:'同名'};
  const opts={agent:{...scopeFor(),allow_partys:{partyid:[2]}},
    rights:['contact:sensitive:user_name','contact:sensitive:department_name'],
    nodes:[{id:1,parentid:0,name:'企业'},{id:2,parentid:1,name:'销售'},{id:3,parentid:2,name:'内勤'},{id:4,parentid:1,name:'无关'}],
    lists:{2:[one,other],3:[other]},byId:{new:other}};
  const w=build('direct',opts);session(w,1,'trusted','owner');
  const result=await w.identity.synchronize('trusted');
  assert.equal(result.departments,2);assert.equal(result.visible,2);assert.equal(result.added,1);assert.equal(result.named,2);
  const id=(await resolve(w,w.begin(''),'new')).id;
  assert.equal(s.get('SELECT team FROM people WHERE id=?',id).team,'销售 / 内勤');
  assert.equal(count(s,'wx_departments'),2);
  assert.equal(s.get('SELECT parent FROM wx_departments WHERE id=3').parent,2);
  assert.equal(count(s,'wx_binding'),2);
  opts.lists[3]=[{...other,status:5}];
  await assert.rejects(w.identity.synchronize('trusted'));
  assert.equal(count(s,'wx_sync'),1);
  opts.agent.allow_tags={tagid:[9]};
  await assert.rejects(w.identity.synchronize('trusted'));
});
test('Revoked session while directory is read is rejected without partial writes',async t=>{
  const {go,build,s,session}=await setup(t);await go();
  const w=build('direct',{...two(),hook:()=>s.run("UPDATE sessions SET expires=0 WHERE digest='trusted'")});
  session(w,1,'trusted','owner');
  await assert.rejects(w.identity.synchronize('trusted'));
  assert.equal(count(s,'wx_sync'),0);
  assert.equal(count(s,'people'),3);
});
test('管理员可同步，不能授权，读取企微期间被撤权时取消整批写入',async t=>{
  const {s,go,build,session,person}=await setup(t);await go();
  const opts=two(),w=build('direct',opts);
  session(w,1,'owner-session','owner');
  const {id}=await resolve(w,w.begin(''),'new');
  session(w,id,'ordinary','new');
  assert(!w.identity.view(person(id),'ordinary').canSync);
  const role={action:'directRole',confirmed:true,person:id,manager:true,revision:0};
  const change=p=>s.tx(()=>w.identity.manage(person(1),'owner-session',p));
  change(role);
  await assert.rejects(w.identity.synchronize('ordinary'));
  session(w,id,'manager-session','new');
  const manager=w.identity.view(person(id),'manager-session');
  assert(manager.canSync&&!manager.canAssign);
  assert.throws(()=>w.identity.manage(person(id),'manager-session',{...role,manager:false,revision:1}));
  await w.identity.synchronize('manager-session');
  assert.equal(count(s,'wx_sync'),1);
  opts.hook=()=>{
    delete opts.hook;
    change({...role,manager:false,revision:1});
  };
  await assert.rejects(w.identity.synchronize('manager-session'));
  assert.equal(person(id).manager,0);
  assert.equal(count(s,'wx_sync'),1);
});
async function serve(t,s,opts=two(),path=process.env.PATH){
  const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');
  const port=probe.address().port;probe.close();await once(probe,'close');
  const env={SITE_ORIGIN:site,PORT:port,WORK_DIR:s.dir,PATH:path,DIRECT_MOCK:JSON.stringify(opts),
    STATION_WECOM_CONFIG_FILE:join(s.dir,'fixture.json'),STATION_LOGIN_MODE:'wecom',STATION_ADMIN_PERSON_ID:'1'};
  writeFileSync(env.STATION_WECOM_CONFIG_FILE,JSON.stringify(config));
  const child=spawn(process.execPath,['--disable-warning=ExperimentalWarning','--input-type=module','-e',
    "import {directory} from './test/direct-fixture.mjs';globalThis.fetch=directory(JSON.parse(process.env.DIRECT_MOCK));await import('./server.mjs')",
    '--','server.mjs'],{env,cwd:join(import.meta.dirname,'..')});
  t.after(async()=>{if(child.exitCode===null){child.kill();await once(child,'exit')}});
  await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw Error('startup failed')})]);
  function http(path,body,cookie='',mobile=false,extraHeaders={}){
    return new Promise((resolve,reject)=>{
      const headers={Host:new URL(site).host,Origin:site,'X-Soluna':'1','Content-Type':'application/json',Cookie:cookie,
        'User-Agent':mobile?'wxwork':'Chrome',...extraHeaders};
      const req=request({host:'127.0.0.1',port,path,headers,method:body?'POST':'GET'},r=>{
        let data='';r.on('data',c=>data+=c);r.on('end',()=>resolve({code:r.statusCode,
          data:r.headers['content-type']?.startsWith('application/json')?JSON.parse(data):null,
          cookies:r.headers['set-cookie']||[],url:r.headers.location}));
      });
      req.on('error',reject);req.end(body?JSON.stringify(body):undefined);
    });
  }
  async function login(uid,mobile=false){
    const first=await http('/auth/wecom',null,'',mobile),url=new URL(first.url);
    assert.equal(url.hostname,mobile?'open.weixin.qq.com':'login.work.weixin.qq.com');
    const response=await http('/auth/callback?state='+url.searchParams.get('state')+'&code='+uid,null,first.cookies[0].split(';')[0]);
    assert.equal(response.code,303);
    return response.cookies.find(c=>c.startsWith('__Host-sid='))?.split(';')[0];
  }
  return {port,http,login};
}
const hour=3600000,day=24*hour;
async function browserLogin(http,remember=true,uid='new'){
  const first=remember?await http('/api/wecom/start?entry=sent',{remember:true}):
    await http('/auth/wecom?entry=sent&remember=1');
  const url=new URL(remember?first.data.url:first.url);
  assert.equal(url.hostname,'login.work.weixin.qq.com');
  assert.equal(url.searchParams.get('redirect_uri'),site+'/auth/callback');
  const back='/auth/callback?state='+url.searchParams.get('state')+'&code='+uid+'&remember=1';
  const proof=first.cookies[0].split(';')[0];
  const response=await http(back,null,proof);
  assert.equal(response.url,'/?entry=sent');
  assert.equal((await http(back,null,proof)).url,'/?wecom=failed');
  const header=response.cookies.find(c=>c.startsWith('__Host-sid='));
  assert.match(header,/; HttpOnly; SameSite=Strict; Path=\/; Secure; Max-Age=/);
  assert.ok(header.endsWith('Max-Age='+(remember?2592000:43200)));
  const cookie=header.split(';')[0],sid=hash(cookie.split('=')[1]);
  return {cookie,sid};
}
test('企微保持登录只接受扫码前的同源选择，普通登录、链接和工作台不能续期',async t=>{
  const {s}=await armed(t),{http}=await serve(t,s);
  assert.equal((await http('/api/wecom/start',{remember:true},'',false,{Origin:'https://example.test'})).code,403);
  assert.equal((await http('/api/wecom/start',{remember:true},'',false,{'X-Soluna':'0'})).code,403);
  assert.equal((await http('/api/wecom/start',{remember:'true'})).code,400);
  const ordinary=await browserLogin(http,false),saved=await browserLogin(http);
  assert.equal(count(s,'wx_remembered'),1);
  const row=s.get('SELECT * FROM wx_remembered JOIN sessions USING(digest)');
  assert.equal(row.digest,saved.sid);
  assert.equal(row.absoluteUntil-row.expires,30*day-12*hour);
  assert.equal(row.idleUntil,row.absoluteUntil);
  assert.equal((await http('/api/state',null,ordinary.cookie,false,{'X-Soluna-Active':'1'})).cookies.length,0);
  const past=Date.now()-hour;
  s.run('UPDATE sessions SET expires=? WHERE person=?',past,row.person);
  assert.equal((await http('/api/state',null,ordinary.cookie)).code,401);
  assert.equal((await http('/api/workbench',null,saved.cookie)).code,401);
  assert.equal((await http('/api/state',null,saved.cookie,false,{'X-Soluna':'0'})).code,401);
  assert.equal(s.get('SELECT expires FROM sessions WHERE digest=?',saved.sid).expires,past);
  rememberedLogins(s).purge(Date.now());
  assert(!s.get('SELECT 1 FROM sessions WHERE digest=?',ordinary.sid));
  const reloads=await Promise.all([1,2,3].map(()=>http('/api/state',null,saved.cookie)));
  assert(reloads.every(r=>r.data.me===row.person&&r.data.remembered&&!r.cookies.length));
  assert(s.get('SELECT expires FROM sessions WHERE digest=?',saved.sid).expires>Date.now()+11*hour);
  assert.equal(count(s,'wx_remembered'),1);
  assert.equal((await http('/api/logout',{},saved.cookie)).code,200);
  assert.equal(count(s,'wx_remembered'),0);
  assert.equal((await http('/api/state',null,saved.cookie)).code,401);
});
test('企微保持登录仅在前台请求成功后同步续期 30 天，保留短期授权复核',async t=>{
  const {s}=await armed(t),{http}=await serve(t,s);
  const {cookie,sid}=await browserLogin(http);
  const now=Date.now(),limit=now+4*day;
  const active={'X-Soluna-Active':'1'};
  const use=()=>http('/api/state',null,cookie,false,active);
  const row=()=>s.get('SELECT * FROM wx_remembered JOIN sessions USING(digest) WHERE digest=?',sid);
  const checkRefresh=async()=>{
    const before=Date.now();
    const r=await use();
    assert.equal(r.code,200);
    assert.equal(r.cookies.length,1);
    assert(r.cookies[0]===cookie+'; HttpOnly; SameSite=Strict; Path=/; Secure; Max-Age=2592000');
    const saved=row();
    assert.equal(saved.idleUntil,saved.absoluteUntil);
    assert(saved.idleUntil>=before+30*day&&saved.idleUntil<=Date.now()+30*day);
  };
  const short=row().expires;
  s.run('UPDATE wx_remembered SET idleUntil=?,absoluteUntil=? WHERE digest=?',limit,limit,sid);
  for(const [path,headers,code] of [
    ['/api/state?v=poll',{},200],['/api/state',{...active,'X-Soluna':'0'},200],['/api/unknown',active,404]
  ]){
    const r=await http(path,null,cookie,false,headers);
    assert.equal(r.code,code);
    assert.equal(r.cookies.length,0);
    assert.equal(row().idleUntil,limit);
  }
  await checkRefresh();
  assert.equal(row().expires,short);
  s.run('UPDATE sessions SET expires=? WHERE digest=?',now-hour,sid);
  s.run('UPDATE wx_remembered SET idleUntil=?,absoluteUntil=? WHERE digest=?',now+hour,now+hour,sid);
  await checkRefresh();
  assert.equal(row().expires,now+hour);
  for(const cap of [now,now+day]){
    s.run('UPDATE sessions SET expires=? WHERE digest=?',now-hour,sid);
    s.run('UPDATE wx_remembered SET idleUntil=?,absoluteUntil=? WHERE digest=?',now,cap,sid);
    const r=await use();
    assert.equal(r.code,401);
    assert.equal(r.cookies.length,0);
  }
  rememberedLogins(s).purge(Date.now());
  assert(!row());
  assert(!s.get('PRAGMA foreign_key_check'));
});
test('企微保持登录兼容旧版有效记录，持续使用可跨月续期，连续 30 天未用才失效',async t=>{
  const {s,go,session}=await setup(t),w=await go();
  const start=Date.now();
  t.mock.timers.enable({apis:['Date'],now:start});
  const saved=rememberedLogins(s,w);
  const row=sid=>s.get('SELECT * FROM wx_remembered WHERE digest=?',sid);
  for(const sid of ['using','expired','revoked','rebound']){
    session(w,1,sid,'owner');
    saved.save(sid,start);
    s.run('UPDATE wx_remembered SET idleUntil=? WHERE digest=?',sid==='expired'?start:start+7*day,sid);
  }
  s.run("UPDATE sessions SET expires=0 WHERE digest='revoked'");
  s.run("UPDATE wx_remembered SET bindingVersion='old' WHERE digest='rebound'");
  let checks=0;
  const live=rememberedLogins(s,{...w,recheck:async id=>{assert.equal(id,1);checks++}});
  assert.equal(row('using').idleUntil,start+30*day);
  assert.equal(row('expired').idleUntil,start);
  for(const sid of ['revoked','rebound']){
    assert.equal(row(sid).idleUntil,start+7*day);
    assert(!live.touch(sid,start+1));
  }
  for(const d of [8,29,35,60,89,118]){
    t.mock.timers.setTime(start+d*day);
    live.purge(Date.now());
    await live.renew('using');
    assert(live.touch('using',Date.now()));
    assert.equal(row('using').idleUntil,Date.now()+30*day);
    assert.equal(row('using').absoluteUntil,row('using').idleUntil);
  }
  t.mock.timers.setTime(start+148*day);
  await live.renew('using');
  assert.equal(checks,6);
  assert(!live.touch('using',Date.now()));
  live.purge(Date.now());
  assert(!row('using'));
});
test('企微保持登录复核成员和范围，禁用、撤权、修改角色或复核中退出都不能恢复',async t=>{
  const {s,build}=await armed(t),{http}=await serve(t,s);
  const due=async()=>{
    const saved=await browserLogin(http);
    s.run('UPDATE sessions SET expires=1 WHERE digest=?',saved.sid);
    return saved;
  };
  for(const opts of [{...two(),byId:{new:{status:2}}},{agent:scopeFor('owner')},{...two(),byId:{new:{userid:'someone'}}}]){
    const {sid,cookie}=await due();
    await rememberedLogins(s,build('direct',opts)).renew(sid);
    assert(!s.get('SELECT 1 FROM sessions WHERE digest=?',sid));
    assert.equal((await http('/api/state',null,cookie)).code,401);
  }
  const w=build('direct',two());
  for(const revoke of ['DELETE FROM sessions WHERE digest=?','UPDATE sessions SET expires=0 WHERE digest=?']){
    const {sid,cookie}=await due();
    let reads=0;
    const saved=rememberedLogins(s,{...w,recheck:async id=>{
      reads++;
      await w.recheck(id);
      s.run(revoke,sid);
    }});
    await Promise.all([saved.renew(sid),saved.renew(sid)]);
    assert.equal(reads,1);
    assert.equal((await http('/api/state',null,cookie)).code,401);
    saved.purge(Date.now());
    assert(!s.get('SELECT 1 FROM wx_remembered WHERE digest=?',sid));
  }
  const stopped=await due();
  assert.equal((await http('/api/logout',{},stopped.cookie)).code,200);
  assert(!s.get('SELECT 1 FROM sessions WHERE digest=?',stopped.sid));
  const role=await due(),owner=await browserLogin(http,false,'owner');
  assert.equal((await http('/api/account',{action:'directRole',manager:true,person:4,confirmed:true,revision:0},owner.cookie)).code,200);
  assert.equal((await http('/api/state',null,role.cookie)).code,401);
  const revoked=await due();
  w.record({kind:'cancel_auth',time:at+1,payload:config.corpId});
  assert.equal((await http('/api/state',null,revoked.cookie)).code,401);
  assert.equal(count(s,'wx_remembered'),0);
});
test('Production-style startup and HTTP policy block legacy, ordinary, password and employee-view paths',async t=>{
  const {s}=await armed(t),{login,http}=await serve(t,s);
  const owner=await login('owner'),peer=await login('new',true);
  assert(owner&&peer);
  const data=(await http('/api/state',null,owner)).data;
  assert(data.direct&&data.canAssign);
  assert.equal(data.accounts.length,2);
  assert.equal(count(s,'people'),4);
  assert(!/wx_binding|not-for-output|password|login"|member"|digest"/.test(JSON.stringify(data)));
  for(const path of ['/api/login','/api/register','/api/staff/confirm']){
    assert.equal((await http(path,{},owner)).code,403);
  }
  for(const action of ['bindWx','member','password','reset','wxManager','disable','editAccount']){
    assert.equal((await http('/api/account',{action},owner)).code,403);
  }
  for(const cookie of [peer,owner]){
    assert.equal((await http('/api/action',{action:'profile',nickname:'禁止修改'},cookie)).code,403);
  }
  const sync={action:'syncDirectory',confirmed:true};
  assert.equal((await http('/api/account',sync,peer)).code,403);
  assert.equal((await http('/api/account',sync,owner)).data.added,0);
  assert.equal((await http('/api/view',{employee:true},owner)).code,410);
  s.run('INSERT INTO employee_sessions SELECT digest FROM sessions WHERE person=1 AND expires>?',Date.now());
  assert((await http('/api/state',null,owner)).data.canAssign);
  assert.equal((await http('/api/action',{action:'profile',intro:'禁止修改'},owner)).code,403);
  assert.equal((await http('/api/account',sync,owner)).code,200);
  assert.equal((await http('/api/view',{employee:false},owner)).code,410);
  const role={action:'directRole',manager:true,person:4,confirmed:true,revision:0};
  assert.equal((await http('/api/account',role,owner)).code,200);
  assert.equal((await http('/api/state',null,peer)).code,401);
  const elevated=await login('new');
  const manager=(await http('/api/state',null,elevated)).data;
  assert(manager.canSync&&!manager.canAssign);
  assert.equal((await http('/api/account',sync,elevated)).code,200);
  assert.equal((await http('/api/account',{...sync,confirmed:false},elevated)).code,403);
  assert.equal((await http('/api/account',{...role,person:1,manager:false},elevated)).code,403);
  assert.equal(await login('unknown'),undefined);
});


import {createRequire} from 'node:module';
import {localResponse} from './wecom-browser.mjs';
import {invoiceCases} from './invoice-cases.mjs';
invoiceCases(armed,serve);
if(process.env.STATION_TEST_PLAYWRIGHT)test('企微保持登录在 Chrome 关窗重开后免扫码，主动退出后不再恢复',async t=>{
  const {s}=await armed(t),{port}=await serve(t,s);
  const {chromium}=createRequire(import.meta.url)(process.env.STATION_TEST_PLAYWRIGHT);
  const errors=[];
  let scans=0;
  for(const step of ['login','restart','logout']){
    const ctx=await chromium.launchPersistentContext(join(s.dir,'browser'),{
      headless:true,executablePath:process.env.STATION_TEST_BROWSER,offline:true,serviceWorkers:'block'});
    try{
      const page=ctx.pages()[0];
      page.setDefaultTimeout(7000);
      page.on('pageerror',e=>errors.push(e.name));
      await ctx.route('**/*',async route=>{
        const req=route.request(),url=new URL(req.url());
        if(url.origin===site)return route.fulfill(await localResponse(port,req,url));
        if(url.origin!=='https://login.work.weixin.qq.com'||step!=='login'||++scans>1){
          errors.push('unexpected request');return route.abort();
        }
        const back=new URL('/auth/callback',site);
        back.searchParams.set('state',url.searchParams.get('state'));
        back.searchParams.set('code','owner');
        return route.fulfill({contentType:'text/html',body:'<script>location.replace('+JSON.stringify(back.href)+')</script>'});
      });
      await page.goto(site+'/?entry=sent&remember=1');
      const keep=page.getByRole('checkbox',{name:'在此设备保持登录'});
      if(step==='logout'){
        await keep.waitFor();
        assert(await keep.isChecked());
        assert.equal((await ctx.cookies(site)).filter(c=>c.name==='__Host-sid').length,0);
        continue;
      }
      if(step==='login'){
        assert(await keep.isChecked());
        for(const width of [320,390,1366]){
          await page.setViewportSize({width,height:800});
          assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
          assert((await keep.boundingBox()).width>=16);
        }
        await page.locator('[data-a=wecomLogin]').click();
      }
      const profile=page.locator('[data-a=profile]:visible').first();
      await profile.waitFor();
      assert.equal(await page.locator('#taskScope').inputValue(),'sent');
      assert.equal(scans,1);
      const sid=(await ctx.cookies(site)).find(c=>c.name==='__Host-sid');
      assert(sid?.secure&&sid.httpOnly&&sid.sameSite==='Strict'&&sid.expires*1000>Date.now()+29*day);
      assert(!await page.evaluate(()=>document.cookie.includes('__Host-sid')));
      if(step==='login'){
        // Reopen with one hour left on both sides. Chrome must receive a fresh 30-day cookie.
        const until=Date.now()+hour;
        await ctx.addCookies([{...sid,expires:Math.floor(until/1000)}]);
        assert((await ctx.cookies(site)).find(c=>c.name===sid.name).expires*1000<=until);
        s.run('UPDATE wx_remembered SET idleUntil=?,absoluteUntil=? WHERE digest=?',until,until,hash(sid.value));
        s.run('UPDATE sessions SET expires=? WHERE digest=?',Date.now()-hour,hash(sid.value));
      }else{
        assert(s.get('SELECT idleUntil FROM wx_remembered WHERE digest=?',hash(sid.value)).idleUntil>Date.now()+29*day);
        await profile.click();
        await page.getByText(/已开启保持登录/).waitFor();
        await page.locator('[data-a=logout]').click();
        await keep.waitFor();
        assert.equal(count(s,'wx_remembered'),0);
      }
    }finally{await ctx.close()}
  }
  assert.deepEqual(errors,[]);
});
test('直达入口只保留登录前选定的站内视图，回调参数不能决定去向',async t=>{
  const {s}=await armed(t),{http}=await serve(t,s);
  for(const [search,expected] of [
    ['entry=task-912','/?entry=task-912'],['entry=new&redirect=https://invalid.test','/?entry=new'],
    ['entry=work-7','/?entry=work-7'],['entry=finish-15','/?entry=finish-15'],
    ['entry=issues','/?entry=issues'],['entry=issue-new','/?entry=issue-new'],['entry=invoices','/?entry=invoices'],
    ['entry=issue-18','/?entry=issue-18'],['entry=issue-0','/'],['entry=issue-12&entry=issues','/'],
    ['entry=work-0','/'],['entry=finish-02','/'],['entry=finish-9999999999999999','/'],
    ['entry=review','/?entry=review'],['entry=task-0','/'],['entry=task-9999999999999999','/'],
    ['entry=new&entry=sent','/'],['entry=//invalid.test','/'],['entry=__proto__','/'],['entry=delete','/']
  ]){
    const start=await http('/auth/wecom?'+search,null,'',true);
    const url=new URL(start.url);
    assert.equal(url.searchParams.get('redirect_uri'),site+'/auth/callback');
    const back='/auth/callback?state='+url.searchParams.get('state')+'&code=new&entry=sent';
    const cookie=start.cookies[0].split(';')[0];
    assert.equal((await http(back,null,cookie)).url,expected);
    assert.equal((await http(back,null,cookie)).url,'/?wecom=failed');
  }
});
if(process.env.STATION_TEST_PLAYWRIGHT)test('Offline Chrome: PC owner sync and mobile imported employee use one identity each',async t=>{
  const {s}=await armed(t),{port}=await serve(t,s);
  const {chromium}=createRequire(import.meta.url)(process.env.STATION_TEST_PLAYWRIGHT);
  const browser=await chromium.launch({headless:true,executablePath:process.env.STATION_TEST_BROWSER});
  try{
    for(const mobile of [false,true]){
      const ctx=await browser.newContext({offline:true,serviceWorkers:'block',
        ...(mobile?{viewport:{width:390,height:844},userAgent:'Mobile wxwork'}:{})});
      const page=await ctx.newPage();page.setDefaultTimeout(7000);
      let errors=0,attempts=0;
      page.on('pageerror',()=>errors++);
      await ctx.route('**/*',async route=>{
        const req=route.request(),url=new URL(req.url());
        if(url.origin===site)return route.fulfill(await localResponse(port,req,url));
        if(url.hostname!==(mobile?'open.weixin.qq.com':'login.work.weixin.qq.com')||++attempts>1){
          errors++;return route.abort();
        }
        const back=new URL('/auth/callback',site);
        back.searchParams.set('state',url.searchParams.get('state'));
        back.searchParams.set('code',mobile?'new':'owner');
        return route.fulfill({contentType:'text/html',body:'<script>location.replace('+JSON.stringify(back.href)+')</script>'});
      });
      await page.goto(site+'/?entry='+(mobile?'new':'sent'),{waitUntil:'commit'});
      if(!mobile){
        await page.locator('#keepLogin').uncheck();
        await page.locator('[data-a=wecomLogin]').click();
      }
      await page.locator('[data-a=profile]:visible').first().waitFor();
      assert.equal(await page.locator('#wecomPair,input[type=password],[data-a=member]').count(),0);
      if(mobile){
        assert.equal(await page.locator('#keepLogin').count(),0);
        assert.equal(count(s,'wx_remembered'),0);
        await page.locator('form[data-action=create]').waitFor();
        assert.equal(await page.locator('dialog [name=owner]').inputValue(),'4');
        assert.equal(await page.locator('dialog [name=owner] option').count(),2);
        assert.equal(await page.locator('dialog [name=audienceMode]').inputValue(),'all');
        await page.locator('dialog .findOwner').click();
        await page.locator('dialog [data-owner="1"]').click();
        await page.locator('dialog .ownerNote').filter({hasText:'全员可见'}).waitFor();
        assert.equal(await page.locator('dialog [name=owner]').inputValue(),'1');
        await page.keyboard.press('Escape');
        await page.reload();
        await page.locator('.personal').waitFor();
        assert.equal(await page.locator('dialog[open]').count(),0);
        assert.equal(await page.locator('[data-a=nav][data-id=accounts]').count(),0);
        assert.equal(s.get('SELECT signed FROM wx_directory WHERE person=4').signed,1);
      }else{
        assert.equal(await page.locator('#taskScope').inputValue(),'sent');
        assert.equal(await page.locator('[data-a=nav][data-id=accounts]').count(),0);
        await page.locator('[data-a=nav][data-id=team]').click();
        await page.locator('[data-a=syncDirectory]').click();
        await page.getByText(/同步完成，新增 0/).waitFor();
        assert.equal(await page.locator('.accountRow').count(),2);
        assert.equal(await page.locator('[data-a=staffImport],[data-a=bindWx]').count(),0);
        await page.locator('[data-a=nav][data-id=tasks]').click();
        await page.locator('tr[data-task="1"] [data-a=edit]').click();
        await page.locator('form[data-action=editBasics] [name=title]').fill('核对记录');
        assert.equal(await page.locator('dialog [name=reviewer]').count(),0);
        await page.locator('dialog [name=audienceMode]').selectOption('related');
        await page.locator('dialog .footer .primary').click();
        await page.locator('.taskSubject b').filter({hasText:'核对记录'}).waitFor();
        assert.equal(JSON.parse(s.get('SELECT audience FROM task_visibility WHERE task=1').audience).mode,'related');
        await page.locator('tr[data-task="1"] [data-a=deleteTask]').click();
        await page.locator('dialog .footer .primary').click();
        await page.locator('tr[data-task="1"]').waitFor({state:'detached'});
        await page.locator('#taskTabs [data-id=discarded]').click();
        const discarded=page.locator('.discardedRow').filter({hasText:'核对记录'});
        await discarded.locator('[data-a=restoreTask]').click();
        await discarded.waitFor({state:'detached'});
        await page.locator('#taskTabs [data-id=doing]').click();
        await page.locator('tr[data-task="1"] .taskReviewer').getByText('待交接').waitFor();
        assert.equal(s.get('SELECT reviewer FROM tasks').reviewer,2);
        await page.locator('[data-a=task][data-id="1"]').first().click();
        await page.locator('[data-a=handoffReviewer]').click();
        assert.equal(await page.locator('[name=reviewer]').inputValue(),'');
        await page.locator('[name=reviewer]').selectOption('4');
        await page.locator('[name=confirmed]').check();
        await page.locator('form[data-action=handoffReviewer] button.primary').click();
        await page.locator('[data-a=output]').waitFor();
        assert.equal(s.get('SELECT reviewer FROM tasks').reviewer,4);
      }
      assert.equal(attempts,1);assert.equal(errors,0);
      await ctx.close();
    }
    assert.equal(count(s,'people'),4);
  }finally{await browser.close()}
});

test('Original employee view, separate management checkpoint and live session must be the identical login',async t=>{
  const {s,session,stage}=await setup(t);
  const snap=async n=>{
    const file=join(s.dir,n+'.sqlite');
    await snapshot(s.db,file);
    const db=new DatabaseSync(file,{readOnly:true});
    t.after(()=>db.close());return db;
  };
  s.run("INSERT INTO employee_sessions VALUES('primary')");
  const original=await snap('original');
  const guard=(point,anchor=original)=>arm(s,point,1,config.corpId,'42',anchor);
  assert.throws(()=>guard(original));
  s.run('DELETE FROM employee_sessions');
  assert.throws(()=>guard(original));
  const management=await snap('management');
  s.run("INSERT INTO employee_sessions VALUES('primary')");
  assert.throws(()=>guard(management));
  s.run('DELETE FROM employee_sessions');
  s.run("UPDATE sessions SET expires=expires+1000 WHERE digest='primary'");
  assert.throws(()=>guard(management));
  s.run("UPDATE sessions SET expires=expires-1000 WHERE digest='primary'");
  session(stage,1,'other-browser','owner');
  s.run("INSERT INTO employee_sessions VALUES('primary')");
  const different=await snap('different');
  assert.throws(()=>guard(different));
  s.run("DELETE FROM employee_sessions");
  assert.throws(()=>guard(management,new DatabaseSync(':memory:')));
  guard(management);
  assert.equal(s.get("SELECT phase FROM wx_cutover").phase,'armed');
});
function company(){
  const rights=['user_name','department_name','position','avatar','email','mobile','extattr','external_profile','qrcode']
    .map(k=>'contact:sensitive:'+k).concat(['corp_arch:base:base','corp_arch:member:direct_leader']);
  const owner={userid:'owner',status:1,name:'陈川',department:[1],position:'经理',mobile:'13800000001',main_department:1};
  const staff={userid:'new',status:1,name:'周宁',alias:'Nina',department:[8,3],main_department:3,order:[2,7],
    is_leader_in_dept:[1,0],direct_leader:['owner'],position:'渠道专员',email:'staff@example.invalid',mobile:'13800000002',
    hide_mobile:1,extattr:{attrs:[{name:'测试',value:'保密属性'}]},external_profile:{external_attr:[]},qr_code:'private-code'};
  const locked={userid:'locked',status:2,name:'吴洋',department:[3],main_department:3};
  const inactive={userid:'inactive',status:4,name:'李苏',department:[8],main_department:8};
  return {rights,agent:{...scopeFor('owner'),allow_partys:{partyid:[1]}},
    nodes:[{id:1,parentid:0,name:'示例公司',order:1},{id:3,parentid:1,name:'销售',name_en:'Sales',order:12},
      {id:8,parentid:3,name:'渠道',order:9,department_leader:['new']}],
    byId:{owner,new:staff,locked,inactive},lists:{1:[owner],3:[staff,locked],8:[staff,inactive]}};
}
async function fullRoster(t){
  const fixture=await setup(t);
  await fixture.go();
  const opts=company(),w=fixture.build('direct',opts);
  fixture.session(w,1,'trusted','owner');
  const sync=()=>w.identity.synchronize('trusted');
  const view=(id=1)=>w.identity.view(fixture.person(id),id===1?'trusted':'');
  return {...fixture,opts,w,sync,view};
}
async function taskRoster(t){
  const f=await fullRoster(t),{s,sync,opts,person}=f;
  opts.nodes.push({id:9,parentid:1,name:'设计部'});
  const add=(userid,name,dept)=>{
    const row={userid,name,status:1,department:[dept],main_department:dept};
    opts.byId[userid]=row;
    (opts.lists[dept]??=[]).push(row);
  };
  add('same','许言',8);
  add('former','林晓',9);
  await sync();
  const id=name=>s.get('SELECT id FROM people WHERE name=?',name).id;
  const nina=id('周宁'),xu=id('许言'),lin=id('林晓');
  const create=(owner,title,helpers=[])=>s.tx(()=>act(s,person(1),{action:'create',
    owner,title,helpers,priority:2,due:today(2),brief:'核对产品资料',requirements:'清单'})).task;
  const mine=create(nina,'核对渠道样品');
  const peer=create(xu,'整理渠道清单');
  const shared=create(lin,'确认新包装尺寸',[xu]);
  const other=create(lin,'制作产品图册');
  return {...f,nina,xu,lin,mine,peer,shared,other};
}
async function stationFixture(t){
  const f=await taskRoster(t),{s,person}=f;
  const calls=[],mock=directory(f.opts);
  let clock=Date.now(),fail=false,enabled=true;
  const fetcher=async(url,opts)=>{
    if(url.pathname==='/cgi-bin/gettoken')return mock(url,opts);
    assert.equal(url.origin,'https://qyapi.weixin.qq.com');
    assert.equal(url.searchParams.get('access_token'),'fake-app');
    const body=opts.body?JSON.parse(opts.body):null;
    const path=url.pathname.slice(9);
    calls.push({path,body,agent:url.searchParams.get('agentid')});
    const response=fail?{errcode:42001}:path==='agent/get_workbench_template'&&enabled?board():{errcode:0};
    return {ok:true,json:async()=>response};
  };
  const wx=createSuite(s,config,{fetcher,firstLink:true,primary:1,background:false,stage:'direct'});
  const bus=delivery(s,wx,()=>clock);
  const action=(id,p)=>s.tx(()=>act(s,person(id),p));
  const plan={title:'样品客户保密名称',brief:'私密资料',owner:f.nina,reviewer:1,priority:2,due:today(2),requirements:'不出现在提醒里'};
  const create=(extra={})=>action(1,{action:'create',...plan,...extra}).task;
  const version=task=>s.get('SELECT version FROM tasks WHERE id=?',task).version;
  const output=task=>s.get("SELECT max(id) id FROM events WHERE task=? AND kind='output'",task).id;
  const messages=()=>calls.filter(c=>c.path==='message/send').map(c=>c.body);
  return {...f,calls,wx,bus,action,plan,create,version,output,messages,advance:n=>{clock+=n},fail:b=>{fail=b},enabled:b=>{enabled=b}};
}
test('提醒随任务提交入队，交接给新负责人，提交和退回只发下一位，旧任务和过程不补发',async t=>{
  const {s,wx,bus,action,create,plan,version,output,nina,xu,messages}=await stationFixture(t);
  await bus.send();
  assert.deepEqual(messages(),[]);
  assert.throws(()=>s.tx(()=>{s.createTask(plan,1);throw Error('rollback')}));
  create({owner:1,reviewer:null});
  const task=create();
  assert.equal(s.get('SELECT count(*) n FROM wx_task_delivery').n,1);
  await Promise.all([bus.send(),bus.send()]);
  action(nina,{action:'progress',body:'私密资料',task});
  await bus.send();
  assert.equal(messages().length,1);
  action(1,{...plan,owner:xu,task,action:'edit',version:version(task)});
  await bus.send();
  action(xu,{action:'output',task,body:'私密资料',version:version(task)});
  assert.equal(counts(s).find(r=>r.person===1).review,1);
  await bus.send();
  action(1,{action:'handoffReviewer',task,version:version(task),previous:1,reviewer:nina,confirmed:true});
  await bus.send();
  action(nina,{action:'return',task,source:output(task),body:'私密资料'});
  await bus.send();
  action(xu,{action:'output',task,body:'私密资料',version:version(task)});
  action(nina,{action:'accept',task,source:output(task)});
  await bus.send();
  assert.deepEqual(messages().map(m=>m.touser),['new','same','owner','new','same']);
  assert.match(messages()[2].textcard.title,/验收/);
  assert.match(messages()[4].textcard.title,/退回/);
  assert.match(messages()[0].textcard.description,/19:00/);
  for(const m of messages()){
    assert.equal(m.agentid,42);
    assert.equal(m.msgtype,'textcard');
    assert.equal(m.enable_duplicate_check,1);
    assert.equal(new URL(m.textcard.url).searchParams.get('entry'),'task-'+task);
    assert(!/客户|私密|不出现在|toparty|totag|@all/.test(JSON.stringify(m)));
  }
  const direct=create({reviewer:null});
  action(nina,{action:'output',task:direct,version:version(direct),body:'已完成'});
  await bus.send();
  assert.equal(messages().length,5);
  assert(!wx.channel().eligible(2));
  await assert.rejects(wx.channel().call('message/send',{},2));
  assert.equal(s.get('SELECT count(*) n FROM wx_task_delivery').n,0);
});
test('失败后可恢复，任务废弃、人员停用和授权撤销都阻止旧提醒',async t=>{
  const {s,wx,bus,action,create,version,advance,fail,nina,messages}=await stationFixture(t);
  create();fail(true);
  await bus.send();await bus.send();
  assert.equal(messages().length,1);
  assert.equal(s.get('SELECT attempts FROM wx_task_delivery').attempts,1);
  fail(false);advance(11000);
  const restarted=delivery(s,wx,()=>Date.now()+12000);
  await restarted.send();
  assert.deepEqual(messages()[1],messages()[0]);
  const task=create();
  action(1,{action:'delete',task,confirmed:true,version:version(task)});
  await restarted.send();
  create();
  s.run('UPDATE wx_directory SET status=2 WHERE person=?',nina);
  await restarted.send();
  assert.equal(messages().length,2);
  assert.equal(s.get('SELECT count(*) n FROM wx_task_delivery').n,0);
  const active=wx.channel();
  wx.record({kind:'cancel_auth',time:at+3,payload:config.corpId});
  await assert.rejects(active.call('agent/get_workbench_template'));
});
test('工作台统计全部手头任务，含未来和逾期，协作去重，未变不重发',async t=>{
  const {s,wx,bus,enabled,advance,calls,nina,xu,lin,shared,mine,peer}=await stationFixture(t);
  assert(sameMenu(menu));
  assert.deepEqual(menu.button.map(b=>b.url),['doing','new','sent'].map(k=>site+'/?entry='+k));
  await wx.channel().call('menu/create',menu);
  assert.equal(calls[0].agent,'42');
  assert.deepEqual(calls[0].body,menu);
  await wx.channel().call('agent/set_workbench_template',board());
  assert.equal(calls[1].body.replace_user_data,false);
  assert.deepEqual(calls[1].body.webview,{url:site+'/workbench.html',height:'double_row',
    hide_title:true,enable_webview_click:true});
  enabled(false);await bus.refresh();
  const changes=()=>calls.filter(c=>c.path==='agent/set_workbench_data').map(c=>c.body);
  assert.equal(changes().length,0);
  enabled(true);advance(61000);await bus.refresh();
  assert.equal(changes().length,4);
  const get=id=>counts(s).find(c=>c.person===id);
  assert(sameBoard(changes().find(v=>v.userid==='new'),board(get(nina))));
  assert.equal(get(nina).doing,1);
  assert.equal(get(xu).doing,2);
  assert.equal(get(lin).doing,2);
  s.run('UPDATE tasks SET due=? WHERE id IN (?,?)',today(),shared,mine);
  s.run('UPDATE tasks SET due=? WHERE id=?',today(-1),peer);
  s.run('INSERT INTO helpers VALUES(?,?)',mine,nina);
  assert.equal(get(nina).doing,1);
  assert.equal(get(xu).doing,2);
  advance(8000);await bus.refresh();
  assert.equal(changes().length,4);
  s.run("UPDATE tasks SET status='review',reviewer=? WHERE id=?",nina,shared);
  s.run("UPDATE agreements SET mode='assigned' WHERE task=?",shared);
  assert.equal(get(nina).review,1);
  assert.equal(get(lin).doing,1);
  assert.equal(get(xu).doing,1);
  advance(8000);await bus.refresh();advance(8000);await bus.refresh();
  assert.equal(changes().length,7);
  assert(sameBoard(changes().findLast(v=>v.userid==='same'),board(get(xu))));
  assert.equal(new URL(board(get(nina)).webview.url).searchParams.get('r'),'1');
  assert(!JSON.stringify(changes()).includes('样品'));
});
test('工作台只读授权与站内登录分离，限制为本人范围，回调防重放，失效即停止显示',async t=>{
  const {s,opts,nina,xu,mine}=await taskRoster(t);
  const {http,login}=await serve(t,s,opts);
  const me=counts(s).find(x=>x.person===nina);
  const path='/api/workbench?m='+me.mark;
  const before=s.get('SELECT count(*) n FROM sessions').n;
  assert.equal((await http(path)).code,401);
  assert.equal((await http('/auth/workbench')).url,'/workbench.html?checked=1');
  const start=await http('/auth/workbench'+new URL(board(me).webview.url).search+'&next=https://invalid.test',null,'',true);
  const url=new URL(start.url);
  assert.equal(url.origin,'https://open.weixin.qq.com');
  assert.equal(url.searchParams.get('scope'),'snsapi_base');
  assert.equal(url.searchParams.get('redirect_uri'),site+'/auth/workbench/callback');
  const cb='/auth/workbench/callback?code=new&state='+url.searchParams.get('state');
  const browser=start.cookies[0].split(';')[0];
  assert.equal((await http(cb)).cookies.length,1);
  const back=await http(cb,null,browser);
  assert.match(back.url,/^\/workbench\.html\?checked=1&m=[a-f0-9]{24}&d=1&r=0$/);
  const proof=back.cookies.find(x=>x.startsWith('__Host-station-view=')).split(';')[0];
  assert.equal((await http(cb,null,browser)).cookies.length,1);
  assert.equal(s.get('SELECT count(*) n FROM sessions').n,before);
  assert.equal((await http('/api/state',null,proof)).code,401);
  assert.equal((await http('/api/action',{action:'progress',task:mine,body:'无效'},proof)).code,401);
  const data=(await http(path,null,proof)).data;
  assert.deepEqual(data,{doing:1,review:0,items:[{id:mine,title:'核对渠道样品',action:'complete'}]});
  const other=counts(s).find(x=>x.person===xu);
  assert.equal((await http('/api/workbench?m='+other.mark,null,proof)).code,401);
  const staff=await login('new',true);
  assert.deepEqual((await http(path,null,staff)).data,data);
  assert.equal((await http('/api/workbench?m='+other.mark,null,staff)).code,401);
  s.run('UPDATE wx_directory SET status=2 WHERE person=?',nina);
  assert.equal((await http(path,null,proof)).code,401);
  assert.equal((await http(path,null,staff)).code,401);
});

if(process.env.STATION_TEST_PLAYWRIGHT)test('工作台内嵌卡片双计数、滚动列表、进展、完成、提交与新建，切换账号和过期任务安全返回',async t=>{
  const {s,opts,nina,xu,mine,person}=await taskRoster(t);
  const create=(title,owner,reviewer,helpers=[],priority=2)=>s.tx(()=>act(s,person(1),{
    action:'create',title,owner,reviewer,priority,helpers,due:today(3),brief:'测试目标',requirements:'按清单提交'})).task;
  const review=create('复核海外样品出库清单',nina,1,[],1);
  const helped=create('确认新包装尺寸',xu,null,[nina]);
  create('核对库存与预留量 <img src=x>',nina,null);
  const received=create('清点仓库样品',xu,nina);
  s.tx(()=>act(s,person(xu),{action:'output',task:received,version:1,body:'清点完毕'}));
  const {port,http,login}=await serve(t,s,opts);
  const {chromium}=createRequire(import.meta.url)(process.env.STATION_TEST_PLAYWRIGHT);
  const browser=await chromium.launch({headless:true,executablePath:process.env.STATION_TEST_BROWSER});
  try{
    const ctx=await browser.newContext({offline:true,serviceWorkers:'block',viewport:{width:390,height:212},userAgent:'Mozilla/5.0 Mobile wxwork/test'});
    const errors=[];let checks=0;
    await ctx.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin===site){
        const result=await localResponse(port,req,url);
        // Chromium offline interception can bypass routing on a direct 303.
        // Recreate the same top-level navigation and keep the actual flow cookies.
        if(result.status===303){
          const location=new URL(result.headers.location,site);
          assert([site,'https://open.weixin.qq.com'].includes(location.origin));
          return route.fulfill({contentType:'text/html',headers:{'set-cookie':result.headers['set-cookie']||''},
            body:'<script>location.replace('+JSON.stringify(location.href)+')</script>'});
        }
        return route.fulfill(result);
      }
      if(url.origin!=='https://open.weixin.qq.com'||url.searchParams.get('redirect_uri')!==site+'/auth/workbench/callback'||++checks>1){
        errors.push('unexpected destination');return route.abort();
      }
      const back=new URL('/auth/workbench/callback',site);
      back.searchParams.set('state',url.searchParams.get('state'));back.searchParams.set('code','new');
      return route.fulfill({contentType:'text/html',body:'<script>location.replace('+JSON.stringify(back.href)+')</script>'});
    });
    const page=await ctx.newPage();page.setDefaultTimeout(6000);
    page.on('pageerror',e=>errors.push(e.message));
    const summary=counts(s).find(r=>r.person===nina);
    const card=board(summary).webview.url;
    await page.goto(card,{waitUntil:'commit'});
    await page.locator('li').first().waitFor();
    assert.equal(checks,1);
    assert.equal(await page.locator('li').count(),4);
    assert.equal(await page.locator('li img').count(),0);
    assert.equal(await page.locator('#doing').innerText(),'4');
    assert.equal(await page.locator('#review').innerText(),'1');
    assert.deepEqual(await page.locator('li em').allTextContents(),['1','2','3','4']);
    assert.equal(await page.locator('li span').first().innerText(),'复核海外样品出库清单');
    const target=async l=>{
      const href=new URL(await l.getAttribute('href'));
      assert.equal(href.protocol,'wxwork:');assert.equal(href.hostname,'openurl');
      const url=new URL(href.searchParams.get('url'));
      assert.equal(url.origin,site);return url.searchParams.get('entry');
    };
    assert.equal(await target(page.locator('header a').first()),'doing');
    assert.equal(await target(page.locator('header a').last()),'review');
    assert.equal(await target(page.locator('footer .create')),'new');
    const first=page.locator('li').first(),second=page.locator('li').nth(1),third=page.locator('li').nth(2);
    assert.equal(await target(first.locator('a').first()),'work-'+review);
    assert.equal(await target(first.locator('a').last()),'finish-'+review);
    assert.equal(await target(second.locator('a').last()),'finish-'+mine);
    assert.equal(await target(third.locator('a').last()),'work-'+helped);
    for(const [width,height] of [[320,212],[390,212],[430,212],[320,171]]){
      await page.setViewportSize({width,height});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&
        document.querySelector('footer').getBoundingClientRect().bottom<=innerHeight+1&&
        document.querySelector('ol').scrollHeight>document.querySelector('ol').clientHeight));
      if(process.env.STATION_PREVIEW_DIR)await page.screenshot({path:join(process.env.STATION_PREVIEW_DIR,'panel-'+width+'-'+height+'.png')});
    }
    const sid=await login('new',true);
    await ctx.addCookies([{name:'__Host-sid',value:sid.split('=')[1],secure:true,httpOnly:true,url:site+'/'}]);
    await page.setViewportSize({width:390,height:844});
    const visit=entry=>page.goto(site+'/?entry='+entry);
    const shot=async name=>{
      if(process.env.STATION_PREVIEW_DIR)await page.screenshot({path:join(process.env.STATION_PREVIEW_DIR,'panel-'+name+'.png')});
    };
    await visit('doing');await page.locator('.rowbody').first().waitFor();
    assert.equal(await page.locator('.rowbody').count(),4);
    await visit('review');await page.locator('.rowbody').first().waitFor();
    assert.equal(await page.locator('.rowbody').count(),1);
    await visit('new');await page.locator('form[data-action=create]').waitFor();
    for(const [entry,name,submit] of [['work-'+helped,'progress','保存进展'],['finish-'+review,'review','提交验收'],['finish-'+mine,'finish','提交并完成']]){
      await visit(entry);
      const f=page.locator('dialog.quickEdit .taskUpdate');
      await f.waitFor();
      assert.equal(await f.locator('[type=submit]').innerText(),submit);
      if(name==='progress')assert.equal(await f.locator('[data-a=output]').count(),0);
      await f.locator('textarea').fill(name==='progress'?'已复核样品尺寸':'已按清单确认');
      await shot(name);
      await f.locator('[type=submit]').click();
      await page.locator('dialog[open]').waitFor({state:'hidden'});
    }
    assert.equal(s.get('SELECT status FROM tasks WHERE id=?',mine).status,'done');
    assert.equal(s.get('SELECT status FROM tasks WHERE id=?',review).status,'review');
    assert.equal(s.get("SELECT count(*) n FROM events WHERE task=? AND kind='progress'",helped).n,1);
    await visit('finish-'+mine);await page.locator('#toast').filter({hasText:'不在你的手头任务'}).waitFor();
    assert.equal(await page.locator('dialog[open]').count(),0);
    await page.goto(card);await page.locator('li').first().waitFor();
    assert.equal(await page.locator('#doing').innerText(),'2');
    assert.equal((await http('/api/workbench',null,sid)).data.doing,2);
    assert.deepEqual(errors,[]);
  }finally{await browser.close()}
});
test('运营工具仅访问已启用的绑定，使用只读数据库并通过私有文件描述符保存配置',async t=>{
  const {s}=await taskRoster(t);
  const file=join(s.dir,'fixture.json');
  writeFileSync(file,JSON.stringify(config));
  const env={WORK_DIR:s.dir,STATION_WECOM_CONFIG_FILE:file,STATION_LOGIN_MODE:'wecom',STATION_ADMIN_PERSON_ID:'1'};
  const cli=spawnSync(process.execPath,['--disable-warning=ExperimentalWarning','--input-type=module','-e',
    `import {mockApi} from './test/wecom-api-fixture.mjs';
    globalThis.fetch=async(u,o)=>u.pathname.endsWith('/gettoken')?mockApi()(u,o):
      {ok:true,json:async()=>u.pathname.endsWith('/menu/get')?{errcode:46003}:{type:'normal'}};
    await import('./ops/wecom-station.mjs');`,'--','operator','snapshot','42'],
    {cwd:join(import.meta.dirname,'..'),env,stdio:['ignore','pipe','pipe','pipe'],encoding:'utf8'});
  assert.equal(cli.status,0,cli.stderr);
  assert.equal(JSON.parse(cli.stdout).eligible,4);
  assert.deepEqual(JSON.parse(cli.output[3]).menu.button,[]);
  assert(!/fake-app|example-org|permanent|userid/.test(cli.stdout));
});
test('企微直登普通成员可以跨端指派另一名在职同事，不能指派已禁用或未激活成员',async t=>{
  const {s,opts,nina,xu}=await taskRoster(t);
  const {login,http}=await serve(t,s,opts);
  const staff=await login('new',true),peer=await login('same');
  assert(staff&&peer);
  const task={action:'create',owner:xu,reviewer:nina,title:'安排同事核对样品',brief:'确认样品数量',
    requirements:'提交数量清单',priority:2,due:today(2)};
  const result=await http('/api/action',task,staff);
  assert.equal(result.code,200);
  const read=(await http('/api/state?history=all',null,peer)).data;
  const row=read.tasks.find(t=>t.title===task.title);
  assert.deepEqual([row.creator,row.owner,row.reviewer,row.mode],[nina,xu,nina,'publisher']);
  for(const name of ['吴洋','李苏']){
    const id=s.get('SELECT id FROM people WHERE name=?',name).id;
    const blocked=await http('/api/action',{...task,owner:id},staff);
    assert([400,403,404].includes(blocked.code),String(blocked.code));
  }
  assert.equal(s.get('SELECT COUNT(*) n FROM tasks WHERE title=?',task.title).n,1);
});
test('HRM 菜单仅对匹配站内编号和当前资料的企微成员跳转，不返回本机配置',async t=>{
  const {s,opts,nina}=await taskRoster(t);
  const entry=s.get('SELECT id,name,team FROM people WHERE id=?',nina);
  writeFileSync(join(s.dir,'hrm-menu.json'),JSON.stringify(entry));
  const {login,http}=await serve(t,s,opts);
  const staff=await login('new',true),peer=await login('same');
  const read=async cookie=>(await http('/api/state',null,cookie)).data;
  assert.equal((await read(staff)).hrmEntry,true);
  assert.equal((await read(peer)).hrmEntry,undefined);
  s.run("UPDATE people SET team='调岗' WHERE id=?",nina);
  assert.equal((await read(staff)).hrmEntry,undefined);
  s.run("UPDATE people SET team=?,name='已更名' WHERE id=?",entry.team,nina);
  assert.equal((await read(staff)).hrmEntry,undefined);
});
test('企微直登按当前员工身份校验个人删除，保留管理员恢复权限',async t=>{
  const {s,opts,nina,mine}=await taskRoster(t);
  const {login,http}=await serve(t,s,opts);
  const staff=await login('new',true),peer=await login('same'),admin=await login('owner');
  const read=async cookie=>(await http('/api/state?history=all',null,cookie)).data;
  const write=(cookie,p)=>http('/api/action',p,cookie);
  const {data:{task}}=await write(staff,{action:'create',title:'盘点样品',brief:'核对数量',
    requirements:'记录库存',priority:2,due:today(2),owner:nina});
  const row=(await read(staff)).tasks.find(t=>t.id===task);
  assert.equal(row.canDelete,true);
  assert.equal((await read(peer)).tasks.find(t=>t.id===task).canDelete,false);
  const deletion={action:'delete',task,confirmed:true,version:row.version};
  const assigned=(await read(staff)).tasks.find(t=>t.id===mine);
  assert(assigned.creator!==nina&&assigned.canEdit&&assigned.canDelete&&assigned.canSetVisibility);
  assert.equal((await write(staff,{...deletion,task:mine})).code,200);
  assert.equal((await write(admin,{action:'restore',task:mine,version:assigned.version+1})).code,200);
  assert.equal((await write(peer,{...deletion,owner:nina,creator:nina,canDelete:true})).code,403);
  assert.equal((await write(staff,deletion)).code,200);
  assert(!(await read(peer)).tasks.some(t=>t.id===task));
  const item=(await read(admin)).trash.find(t=>t.id===task);
  assert.equal(item.actor,nina);
  const restore={action:'restore',task,version:item.version};
  assert.equal((await write(staff,restore)).code,403);
  assert.equal((await write(admin,restore)).code,200);
  assert((await read(staff)).tasks.some(t=>t.id===task&&t.canDelete));
  const owner=(await read(peer)).me;
  const data={title:'交给同事核对',brief:'核对记录',requirements:'记录结果',priority:2,
    due:today(2),owner,visibility:{mode:'related'}};
  const sent=(await write(staff,{action:'create',...data})).data.task;
  for(const cookie of [staff,peer]){
    const record=(await read(cookie)).tasks.find(t=>t.id===sent);
    assert.equal(record.creator,nina);
    assert.equal(record.owner,owner);
    assert(record.canEdit&&record.canDelete&&record.canSetVisibility);
  }
  assert.equal((await write(staff,{action:'edit',...data,task:sent,version:1,title:'重新核对记录'})).code,200);
  assert.equal((await write(peer,{...deletion,task:sent,version:1})).code,409);
  assert.equal((await write(staff,{...deletion,task:sent,version:2})).code,200);
  assert(!(await read(peer)).tasks.some(t=>t.id===sent));
});
test('企微主部门、兼任部门和下级部门去重，转部门后重新核对授权，附件还有独立权限',async t=>{
  const {s,sync,opts,nina,xu,lin,other,person}=await taskRoster(t);
  const {login,http}=await serve(t,s,opts);
  const owner=await login('owner'),staff=await login('new',true),peer=await login('same',true);
  assert(owner&&staff&&peer);
  const read=async cookie=>(await http('/api/state?history=all',null,cookie)).data;
  const employee=await read(staff);
  assert.deepEqual(employee.taskDepartments.map(d=>d.key).sort(),['wx:3','wx:8']);
  assert.equal(employee.taskDepartments.find(d=>d.key==='wx:3').members.filter(id=>id===nina).length,1);
  assert.deepEqual((await read(peer)).taskDepartments.map(d=>d.key),['wx:8']);
  const groups=(await read(owner)).taskDepartments;
  assert.deepEqual(groups.find(d=>d.key==='wx:1').members,[1]);
  assert(groups.find(d=>d.key==='wx:3').members.includes(xu));
  assert(!groups.find(d=>d.key==='wx:3').members.includes(lin));
  const write=p=>s.tx(()=>act(s,person(1),p));
  const existing=s.get('SELECT id FROM events WHERE task=?',other).id;
  const attach=restricted=>{
    const key='demo-'+restricted;
    writeFileSync(join(s.dir,'files',key),'ok');
    return s.insert("INSERT INTO attachments(event,filename,bytes,key,restricted) VALUES(?,'demo.txt',2,?,?)",existing,key,restricted);
  };
  const file=attach(0),privateFile=attach(1);
  const download=async(id,cookie=staff)=>(await http('/files/'+id,null,cookie)).code;
  assert.equal(await download(file),200);
  const scope={action:'visibility',task:other,version:1,visibility:{mode:'custom',departments:['wx:3']}};
  assert.equal((await http('/api/action',scope,staff)).code,403);
  assert.equal((await http('/api/action',scope,owner)).code,200);
  assert.equal(await download(file,peer),200);assert.equal(await download(privateFile,peer),404);
  assert.equal(await download(privateFile,owner),200);
  const grant={action:'file-edit',id:privateFile,asUser:1,version:0,visibility:{mode:'custom',departments:['wx:3']}};
  assert.equal((await http('/api/files',grant,staff)).code,403);
  assert.equal((await http('/api/files',grant,owner)).code,200);
  assert.equal(await download(privateFile,peer),200);
  const moved=opts.byId.same;
  opts.lists[8]=opts.lists[8].filter(r=>r!==moved);
  moved.department=[9];moved.main_department=9;opts.lists[9].push(moved);
  await sync();
  assert.equal(await download(file,peer),404);
  assert.equal(await download(privateFile,peer),404);
  assert.equal(await download(privateFile),200);
  assert(!(await read(peer)).tasks.some(t=>t.id===other));
  write({...scope,version:2,visibility:{mode:'custom',people:[xu]}});
  assert.equal(await download(file,peer),200);assert.equal(await download(file),404);
  assert.equal(await download(privateFile,peer),404);
  assert.equal(await download(privateFile),200);
  const standalone=(await read(staff)).files.find(f=>f.id===privateFile);
  assert.equal(standalone.event,null);
  assert(!standalone.visibility&&!standalone.task);
  assert.equal((await http('/api/files',grant,owner)).code,409);
});
if(process.env.STATION_TEST_PLAYWRIGHT)test('统一面板按登录人默认选范围，部门和员工联动，手机与桌面可调整单项可见范围',async t=>{
  const {s,opts,nina,xu,mine,peer,shared,other}=await taskRoster(t);
  const {port,login}=await serve(t,s,opts);
  const {chromium}=createRequire(import.meta.url)(process.env.STATION_TEST_PLAYWRIGHT);
  const browser=await chromium.launch({headless:true,executablePath:process.env.STATION_TEST_BROWSER});
  // Stop polling and finish intercepted requests before the loopback server's cleanup hook runs.
  try{
  const errors=[];
  async function open(uid,width){
    const ctx=await browser.newContext({offline:true,serviceWorkers:'block',viewport:{width,height:844}});
    const cookie=await login(uid);
    await ctx.addCookies([{name:'__Host-sid',value:cookie.split('=')[1],url:site+'/',secure:true,httpOnly:true}]);
    await ctx.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      return url.origin===site?route.fulfill(await localResponse(port,req,url)):route.abort();
    });
    const page=await ctx.newPage();page.setDefaultTimeout(6000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(site+'/#tasks');
    await page.locator('#taskScope').waitFor({state:'attached'});
    assert.equal(await page.locator('[data-a=toggleView]').count(),0);
    return page;
  }
  async function screen(page,name){
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&
      [...document.querySelectorAll('dialog[open],.taskScroll,.audience,.taskFilters')].every(el=>el.scrollWidth<=el.clientWidth+1)));
    if(process.env.STATION_PREVIEW_DIR)await page.screenshot({path:join(process.env.STATION_PREVIEW_DIR,name+'.png')});
  }
  const admin=await open('owner',1440),staff=await open('new',390);
  const scope=page=>page.locator('#taskScope');
  const ids=page=>page.locator('tbody tr[data-task],.taskList .rowbody').evaluateAll(rows=>rows.map(r=>+(r.dataset.task||r.dataset.id)).sort());
  assert.equal(await scope(admin).inputValue(),'company');
  assert.equal(await scope(staff).inputValue(),'mine');
  assert.deepEqual(await ids(admin),[1,mine,peer,shared,other]);
  assert.deepEqual(await ids(staff),[mine]);
  await screen(admin,'scope-admin');
  await screen(staff,'scope-mine');
  await staff.locator('[data-a=toggleFilters]').click();
  await scope(staff).selectOption('wx:3');
  assert.deepEqual(await ids(staff),[mine,peer,shared]);
  assert.equal(await staff.locator('#person,#taskScope option[value="wx:9"]').count(),0);
  await screen(staff,'scope-department');
  await scope(admin).selectOption('wx:8');
  assert.deepEqual(await ids(admin),[mine,peer,shared]);
  await admin.locator('#person').selectOption(String(xu));
  assert.deepEqual(await ids(admin),[peer,shared]);
  await screen(admin,'scope-employee');
  await scope(admin).selectOption('wx:9');
  assert.equal(await admin.locator('#person').inputValue(),'0');
  assert.deepEqual(await ids(admin),[shared,other]);
  await scope(staff).selectOption('company');
  assert.deepEqual(await ids(staff),[1,mine,peer,shared,other]);
  const show=async mode=>{
    await admin.locator('[data-a=visibility]').click();
    await admin.locator('[name=audienceMode]').selectOption(mode);
  };
  const save=async()=>{
    await admin.locator('form[data-action=visibility] .primary').click();
    await admin.locator('dialog [data-a=visibility]').waitFor();
  };
  await admin.locator('tr[data-task="'+other+'"] .taskSubject').click();
  await admin.locator('[data-a=visibility]').waitFor();
  await screen(admin,'visibility-entry');
  await show('related');await save();
  await staff.goto(site+'/?entry=task-'+other);
  await staff.locator('#toast').filter({hasText:'没有查看权限'}).waitFor();
  assert.equal(await staff.locator('dialog[open]').count(),0);
  assert(!await staff.getByText('制作产品图册').count());
  await staff.goto(site+'/#tasks');
  await staff.reload();
  await staff.locator('[data-a=toggleFilters]').click();
  await scope(staff).selectOption('company');
  assert.deepEqual(await ids(staff),[1,mine,peer,shared]);
  await staff.setViewportSize({width:1366,height:800});
  await staff.locator('#taskSearch').fill('图册');
  assert.deepEqual(await ids(staff),[]);
  await staff.locator('#taskSearch').fill('');
  await screen(staff,'scope-staff-desktop');
  await admin.setViewportSize({width:390,height:844});
  await show('custom');
  await admin.locator('[name=viewDepartments][value="wx:3"]').check();
  await admin.locator('[name=viewPeople][value="'+nina+'"]').check();
  await admin.locator('#toast').waitFor({state:'hidden'});
  await screen(admin,'visibility-phone');
  await save();
  await staff.reload();await scope(staff).selectOption('company');
  assert.deepEqual(await ids(staff),[1,mine,peer,shared,other]);
  await staff.locator('tr[data-task="'+other+'"] .taskSubject').click();
  assert.equal(await staff.locator('dialog [data-a=visibility],dialog [data-a=edit]').count(),0);
  await staff.keyboard.press('Escape');
  await show('all');await save();
  assert.equal(s.get('SELECT count(*) n FROM task_visibility').n,0);
  await admin.keyboard.press('Escape');
  for(const width of [320,360,390,430,768,881,1024]){
    await admin.setViewportSize({width,height:844});await screen(admin,'scope-width-'+width);
  }
  await staff.setViewportSize({width:390,height:844});
  await staff.goto(site+'/?entry=new');
  const title='跨部门核对',mode=staff.locator('dialog [name=audienceMode]');
  await staff.locator('dialog [name=title]').fill(title);
  await mode.selectOption('custom');
  const design=staff.locator('dialog [name=viewDepartments][value="wx:9"]');
  await design.check();
  await staff.locator('dialog [name=viewPeople][value="'+xu+'"]').check();
  await screen(staff,'visibility-create');
  await staff.locator('dialog .footer .primary').click();
  await staff.locator('dialog [data-a=visibility]').filter({hasText:'指定部门或员工'}).waitFor();
  const id=s.get('SELECT id FROM tasks WHERE title=?',title).id;
  const visibility=()=>JSON.parse(s.get('SELECT audience FROM task_visibility WHERE task=?',id).audience);
  assert.deepEqual(visibility(),{mode:'custom',people:[xu],departments:['wx:9']});
  await staff.locator('dialog [data-a=edit]').click();
  assert.equal(await mode.inputValue(),'custom');
  assert(await design.isChecked());
  assert(await staff.locator('dialog [name=viewPeople][value="'+xu+'"]').isChecked());
  await staff.keyboard.press('Escape');
  s.run('UPDATE people SET active=0 WHERE id=?',xu);
  await staff.goto(site+'/?entry=task-'+id);
  await staff.locator('dialog [data-a=edit]').click();
  await staff.locator('dialog .audience .warning').waitFor();
  await staff.locator('dialog [name=brief]').fill('补充目标，保留原范围');
  await staff.locator('dialog .footer .primary').click();
  await staff.locator('dialog [data-a=visibility]').waitFor();
  assert.deepEqual(visibility(),{mode:'custom',people:[xu],departments:['wx:9']});
  await staff.locator('dialog [data-a=edit]').click();
  await mode.selectOption('related');
  await screen(staff,'visibility-creator-edit');
  await staff.locator('dialog .footer .primary').click();
  await staff.locator('dialog [data-a=visibility]').filter({hasText:'仅任务相关人'}).waitFor();
  assert.equal(visibility().mode,'related');
  await admin.goto(site+'/#tasks');await admin.reload();
  await admin.locator('tr[data-task="'+id+'"] [data-a=edit]').click();
  const adminMode=admin.locator('form[data-action=edit] [name=audienceMode]');
  assert.equal(await adminMode.inputValue(),'related');
  await adminMode.selectOption('all');
  await screen(admin,'visibility-admin-edit');
  await admin.locator('dialog .footer .primary').click();
  await admin.locator('dialog[open]').waitFor({state:'hidden'});
  assert.equal(s.get('SELECT count(*) n FROM task_visibility WHERE task=?',id).n,0);
  assert.equal(s.get('SELECT version FROM tasks WHERE id=?',id).version,4);
  assert.deepEqual(errors,[]);
  }finally{
    await Promise.all(browser.contexts().map(ctx=>ctx.unrouteAll({behavior:'wait'})));
    await browser.close();
  }
});
test('全员同步保留主部门、原顺序和负责人，分开名册、权限和本人联系方式',async t=>{
  const {opts,s,w,view,sync,person}=await fullRoster(t);
  const data=await readDirectory(async(path,query={})=>{
    const url=new URL('/cgi-bin/'+path,'https://qyapi.weixin.qq.com');url.search=new URLSearchParams(query);
    return (await directory(opts)(url,{redirect:'error'})).json();
  },{agent:'42',tenant:config.corpId});
  assert(data.full);
  const record=data.rows.find(u=>u.uid==='new').record;
  assert.deepEqual(record.extattr,opts.byId.new.extattr);
  assert.deepEqual(record.external_profile,opts.byId.new.external_profile);
  assert.equal(record.qr_code,'private-code');
  assert(!('errcode' in record));
  const r=await sync();
  assert.deepEqual([r.full,r.total,r.added,r.active,r.suspended,r.departments,r.skipped],[true,4,3,2,2,3,0]);
  assert.equal(count(s,'wx_member_profiles'),4);
  assert.equal(count(s,'wx_department_profiles'),3);
  const owner=view(),staff=owner.directory.find(u=>u.alias==='Nina'),id=staff.id;
  assert.deepEqual(staff.department,[8,3]);assert.equal(staff.main_department,3);
  assert.deepEqual(staff.order,[2,7]);assert.deepEqual(staff.is_leader_in_dept,[1,0]);
  assert.deepEqual(staff.direct_leader,[1]);
  assert.equal(owner.departments.find(d=>d.id===3).name_en,'Sales');
  assert.deepEqual(owner.departments.find(d=>d.id===8).department_leader,[id]);
  assert.equal(owner.departments.find(d=>d.id===8).parentid,3);
  assert.equal(person(id).manager,0);
  assert.equal(owner.accounts.length,4);
  assert.deepEqual(owner.myContact,{mobile:'13800000001'});
  assert.deepEqual(view(id).myContact,{mobile:'13800000002',email:'staff@example.invalid'});
  assert(!view(id).accounts);
  assert(!/13800000002|staff@example|private-code|保密属性|userid|external_profile/.test(JSON.stringify(owner)));
  assert(!/原资料|旧昵称|1380000000|保密属性|staff@example/.test(JSON.stringify(state(s,person(id),false))));
  assert(!Buffer.from(s.get('SELECT data FROM wx_member_profiles WHERE person=?',id).data).toString().includes('13800000002'));
  assert.throws(()=>s.tx(()=>act(s,person(id),{action:'profile',nickname:'冒充'})),/企业微信/);
  for(const uid of ['locked','inactive']){
    await assert.rejects(resolve(w,w.begin('Chrome'),uid));
    const other=owner.directory.find(u=>u.status===opts.byId[uid].status);
    assert.equal(state(s,person(1),false).people.find(p=>p.id===other.id).active,0);
    assert.throws(()=>s.tx(()=>act(s,person(1),{task:1,action:'comment',target:other.id,body:'验证'})));
  }
  assert.equal((await sync()).added,0);
  assert.equal(count(s,'people'),6);
  opts.byId.new.name='周宁宁';opts.byId.new.position='内勤';opts.byId.new.mobile='';
  opts.byId.new.department=[3];opts.byId.new.order=[7];opts.byId.new.is_leader_in_dept=[0];
  opts.lists[8]=[opts.byId.inactive];opts.nodes[1].name='市场部';
  await sync();
  assert.equal(s.get('SELECT name FROM people WHERE id=?',id).name,'周宁宁');
  assert.equal(s.get('SELECT team FROM people WHERE id=?',id).team,'市场部');
  assert.equal(view(id).myContact.mobile,undefined);
  assert.equal(view(id).directory.find(u=>u.id===id).position,'内勤');
  opts.rights=[];await sync();
  assert.deepEqual(view(id).myContact,{});
  assert.equal(view().directory.find(u=>u.id===id).position,undefined);
  assert.deepEqual(view().directory.find(u=>u.id===id).direct_leader,[]);
  assert.equal(s.get('SELECT name FROM people WHERE id=?',id).name,'企微成员 #'+id);
  assert.equal((await resolve(w,w.begin('Chrome'),'new')).id,id);
  assert(!JSON.stringify(view(id)).includes('staff@example'));
});
test('完整名册移除不再存在的成员、已停用及旧的待核实名单，不改历史任务或继承管理员权限',async t=>{
  const {s,w,view,sync,opts,session,person}=await fullRoster(t);
  await sync();
  const {id}=await resolve(w,w.begin('Chrome'),'new');
  s.tx(()=>w.identity.manage(person(1),'trusted',{action:'directRole',confirmed:true,person:id,manager:true,revision:0}));
  session(w,id,'old','new');
  s.run('UPDATE tasks SET reviewer=? WHERE id=1',id);
  const before=s.get('SELECT * FROM tasks WHERE id=1');
  const pending=view().directory.find(r=>r.status===4).id;
  s.run('UPDATE wx_directory SET status=0 WHERE person=?',pending);
  s.run('UPDATE people SET active=1 WHERE id=?',pending);
  opts.lists[3]=[];opts.lists[8]=[];opts.nodes.pop();
  const r=await sync();
  assert.deepEqual([r.total,r.archived,r.unverified,r.suspended],[1,3,0,0]);
  assert.equal(view().accounts.length,1);assert.equal(view().directory.length,1);
  assert.equal(count(s,'wx_current_members'),1);
  assert.equal(count(s,'wx_member_profiles'),1);
  assert.equal(count(s,'wx_department_profiles'),2);
  assert.equal(s.get('SELECT count(*) n FROM people WHERE active=1').n,1);
  assert.equal(s.get("SELECT expires FROM sessions WHERE digest='old'").expires,0);
  assert(!w.permits({member:member('new'),scope},id));
  assert.equal(person(id).manager,0);
  assert.equal(state(s,person(1),false).people.find(p=>p.id===id).name,'历史成员 #'+id);
  assert(state(s,person(1),false).tasks[0].pendingReviewer);
  assert.deepEqual(s.get('SELECT * FROM tasks WHERE id=1'),before);
  const audit=count(s,'account_history');
  assert.equal((await sync()).archived,0);assert.equal(count(s,'account_history'),audit);
  Object.assign(opts,company());
  await assert.rejects(resolve(w,w.begin('Chrome'),'new'));
  const fresh=await sync();
  assert.equal(fresh.added,3);assert.equal(fresh.total,4);
  const returning=(await resolve(w,w.begin('Chrome'),'new')).id;
  assert.notEqual(returning,id);assert.equal(person(returning).manager,0);
  assert.deepEqual(s.get('SELECT * FROM tasks WHERE id=1'),before);
  assert(!s.get('PRAGMA foreign_key_check'));
});
test('部门漏读、ID 对不上、上级异常、状态矛盾或授权变化时整批回滚',async t=>{
  const {s,opts,sync,view}=await fullRoster(t);
  await sync();
  const snapshot=()=>JSON.stringify([view(),...['people','sessions','wx_directory','wx_member_profiles','wx_department_profiles','wx_sync']
    .map(table=>s.all('SELECT * FROM '+table))]);
  const before=snapshot();
  for(const mutate of [
    o=>o.idLists={...o.lists,3:[o.byId.locked]},
    o=>o.idLists={...o.lists,8:[o.byId.inactive,o.byId.inactive]},
    o=>o.departmentIds=o.nodes.slice(0,2),
    o=>o.nodes[1].parentid=8,
    o=>o.nodes[2].parentid=999,
    o=>o.byId.new.order=[1],
    o=>o.byId.new={...o.byId.new,status:5},
    o=>o.byId.new={...o.byId.new,department:[3,8]},
    o=>o.hook=()=>{o.agent.allow_partys.partyid=[3]},
    o=>o.hook=()=>{o.rights=[]},
    o=>o.lists[1]=[],
    o=>o.byId.owner.status=2
  ]){
    delete opts.idLists;delete opts.departmentIds;delete opts.hook;
    Object.assign(opts,company());mutate(opts);
    await assert.rejects(sync());
    assert.equal(snapshot(),before);
  }
  Object.assign(opts,company());
  s.db.exec("CREATE TRIGGER abort_profile BEFORE INSERT ON wx_member_profiles BEGIN SELECT RAISE(ABORT,'test abort'); END");
  await assert.rejects(sync());assert.equal(snapshot(),before);
});
if(process.env.STATION_TEST_PLAYWRIGHT)test('企微通讯录桌面与手机展示相同部门与人数，资料只读、支持搜索和部门筛选',async t=>{
  const {s,sync,opts,w,person}=await fullRoster(t);
  await sync();
  const {port}=await serve(t,s,opts);
  const {chromium}=createRequire(import.meta.url)(process.env.STATION_TEST_PLAYWRIGHT);
  const browser=await chromium.launch({headless:true,executablePath:process.env.STATION_TEST_BROWSER});
  try{
    for(const role of ['owner','employee','manager']){
      const mobile=role!=='owner';
      if(role==='manager'){
        const member=s.get("SELECT id FROM people WHERE name='周宁'");
        s.tx(()=>w.identity.manage(person(1),'trusted',{action:'directRole',confirmed:true,
          person:member.id,manager:true,revision:0}));
      }
      const ctx=await browser.newContext({offline:true,serviceWorkers:'block',
        viewport:{width:mobile?390:1350,height:850},userAgent:mobile?'Mobile wxwork':'Chrome'});
      const page=await ctx.newPage();page.setDefaultTimeout(7500);
      const errors=[];
      page.on('pageerror',err=>errors.push(err.message));
      await ctx.route('**/*',async route=>{
        const req=route.request(),url=new URL(req.url());
        if(url.origin===site)return route.fulfill(await localResponse(port,req,url));
        if(!['open.weixin.qq.com','login.work.weixin.qq.com'].includes(url.hostname)){
          errors.push('unexpected request');return route.abort();
        }
        const back=new URL('/auth/callback',site);
        back.searchParams.set('state',url.searchParams.get('state'));
        back.searchParams.set('code',mobile?'new':'owner');
        return route.fulfill({contentType:'text/html',body:'<script>location.replace('+JSON.stringify(back.href)+')</script>'});
      });
      const image=async name=>{
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
        if(process.env.DIRECT_SCREENS)await page.screenshot({path:join(process.env.DIRECT_SCREENS,name+'.png')});
      };
      await page.goto(site,{waitUntil:'commit'});
      if(!mobile)await page.locator('[data-a=wecomLogin]').click();
      await page.locator('[data-a=profile]:visible').first().waitFor();
      if(mobile)await page.locator('[data-a=menu]').click();
      await page.locator('[data-a=nav][data-id=team]').click();
      await page.locator('#wxLookup').waitFor();
      assert.equal(await page.locator('.wxRow').count(),4);
      const syncButton=page.locator('[data-a=syncDirectory]');
      assert.equal(await syncButton.count(),role==='employee'?0:1);
      if(role==='manager'){
        assert.equal(await page.locator('[data-a=directRole]').count(),0);
        await image('mobile-manager');
        await syncButton.click();
        await page.getByText(/同步完成，新增 0/).waitFor();
        assert.deepEqual(errors,[]);
        await ctx.close();
        continue;
      }
      await image(mobile?'mobile-team':'desktop-roster');
      if(mobile){
        for(const width of [320,360,390,430]){
          await page.setViewportSize({width,height:844});
          await image('team-'+width);
        }
        await page.locator('#wxDepartment').selectOption('3');
      }else{
        await page.locator('[data-dept="3"]').click();
      }
      assert.equal(await page.locator('.wxRow').count(),3);
      await page.locator('#wxLookup').fill('nina');
      assert.equal(await page.locator('.wxRow').count(),1);
      await page.locator('.wxMember').click();
      const dialog=page.locator('dialog');
      await dialog.getByText('企业微信资料').waitFor();
      const body=await dialog.innerText();
      assert.match(body,/销售/);assert.match(body,/渠道专员/);assert.match(body,/陈川/);
      assert.equal(body.includes('staff@example.invalid'),mobile);
      assert(!/编辑资料|尚未填写|还没填写|保密属性|private-code|13800000001/.test(body));
      assert.equal(await dialog.locator('input,textarea,[data-a=editBio]').count(),0);
      await image(mobile?'mobile-profile':'desktop-profile');
      await dialog.locator('[data-a=close]').click();
      assert.deepEqual(errors,[]);
      await ctx.close();
    }
  }finally{await browser.close()}
});

test('企微直登的售后问题单独立于任务，可按部门派单，处理中的补充必须先核对再关单',async t=>{
  const {s,opts,nina,xu,lin}=await taskRoster(t);
  const {login,http}=await serve(t,s,opts);
  const admin=await login('owner'),sales=await login('new',true),peer=await login('same'),handler=await login('former');
  const countBefore=count(s,'tasks');
  const policy={asUser:1,version:0,mode:'random',people:[1,lin],departments:['wx:9'],reviewer:1};
  const update=(p,user)=>http('/api/issues/policy',p,user);
  const desk=async user=>(await http('/api/state?issues=1',null,user)).data.issueDesk;
  const submit=(p,user)=>http('/api/issues',p,user);
  assert.equal((await update({...policy,asUser:xu},peer)).code,403);
  assert.equal((await update(policy,admin)).code,200);
  assert.equal((await desk(sales)).policy.count,1);
  const created=await submit({action:'issue-create',asUser:nina,policyVersion:1,body:'包装欠件'},sales);
  assert.equal(created.code,200);
  const issue=created.data.issue;
  assert.equal((await desk(admin)).unseen,1);
  assert.equal((await desk(handler)).handling,1);
  assert.equal((await desk(peer)).rows[0].owner,lin);
  assert.equal((await submit({issue,action:'issue-submit',asUser:lin,body:'已补寄',version:1},handler)).code,200);
  const source=(await desk(admin)).rows[0].submission;
  const accept={issue,action:'issue-accept',source,asUser:1,version:2};
  assert.equal((await submit({issue,action:'issue-supplement',asUser:nina,version:2,body:'客户确认收货'},sales)).code,200);
  assert.equal((await submit(accept,admin)).code,409);
  assert.equal((await submit({...accept,version:3},admin)).code,200);
  const detail=await http('/api/issues?id='+issue,null,peer);
  assert.equal(detail.data.issue.status,'closed');
  assert.equal(detail.data.issue.events[1].body,'客户确认收货');
  assert.equal(count(s,'tasks'),countBefore);
});
