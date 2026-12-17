// Exercise the HTTPS configuration on an ephemeral loopback port only.
// Never start the real workspace, never use a real staff account.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {request} from 'node:http';
import {once} from 'node:events';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {openStore,hashPassword,token} from '../db.mjs';
import {seed} from '../demo.mjs';

const origin='https://soluna.dusts.me';
const formerHost='task.solunahookah.com';
const unit=readFileSync(new URL('../ops/soluna.service',import.meta.url),'utf8');
const caddy=readFileSync(new URL('../ops/Caddyfile',import.meta.url),'utf8');
assert.equal(unit.match(/^Environment=SITE_ORIGIN=(.+)$/m)?.[1],origin);
assert.doesNotMatch(unit,/--wecom-app-callback|STATION_WECOM_APP_CONFIG_FILE|STATION_WECOM_CHECK_MEMBERS_FILE/);
assert.equal(caddy.trimStart().split(/\s/)[0],new URL(origin).host);
const [main,bookmarks]=caddy.split('\n'+formerHost+' {');
assert.match(main,/reverse_proxy 127\.0\.0\.1:8721/);
assert.match(bookmarks,/@home \{\s+method GET HEAD\s+path \/\s+\}\s+redir @home https:\/\/soluna\.dusts\.me\/ 302\s+respond 404/);
assert.doesNotMatch(bookmarks,/reverse_proxy|\{uri\}|\{query\}/);
const runLive=process.argv.includes('--live');
const mixed=process.argv.includes('--mixed');
const functional=process.argv.includes('--functional');
const dir=mkdtempSync(join(tmpdir(),'station-team-'));
let server,exited;
const run=async()=>{
 const key=token(),s=openStore(dir,false);seed(s);
 for(let i=7;i<=15;i++)s.run("INSERT INTO people(login,name,manager,team,password) VALUES(?,?,0,'模拟部门','')",'sim'+i,'模拟同事'+i);
 const members=s.all('SELECT id FROM people ORDER BY id LIMIT 10');
 s.run('UPDATE people SET password=?,login=CAST(13800000000+id AS TEXT)',hashPassword(key));
 s.db.close();
 const probe=createServer().listen(0,'127.0.0.1');
 await once(probe,'listening');const port=probe.address().port;await new Promise(done=>probe.close(done));
 const env={PATH:process.env.PATH,WORK_DIR:dir,PORT:String(port),SITE_ORIGIN:origin};
 if(runLive){
   assert.ok(process.env.STATION_DEEPSEEK_KEY_FILE,'Live tests require an explicit model configuration');
   env.STATION_DEEPSEEK_KEY_FILE=process.env.STATION_DEEPSEEK_KEY_FILE;
 }else{
   env.STATION_DEEPSEEK_KEY_FILE=join(dir,'fixture-only');
   writeFileSync(env.STATION_DEEPSEEK_KEY_FILE,'sk-'+'fixture-only-'.repeat(2),{mode:0o600});
 }
 server=spawn(process.execPath,['server.mjs','--team-assistant'],{
   env,
   stdio:['ignore','pipe','inherit']});
 exited=once(server,'exit');
 const [ready]=await Promise.race([once(server.stdout,'data'),exited.then(()=>{throw Error('service startup')})]);
 assert.match(ready.toString(),/team assistant=on/);
 function api(u,path,body,status=200,headers={}){
   return new Promise((resolve,reject)=>{
     const message=body?Buffer.from(JSON.stringify(body)):null;
     const req=request({host:'127.0.0.1',port,path:'/api/'+path,method:message?'POST':'GET',
       headers:{host:new URL(origin).host,Origin:origin,'X-Soluna':'1','Content-Type':'application/json',
         ...(message?{'Content-Length':message.length}:{}),...(u.cookie?{Cookie:u.cookie}:{}),...headers},
       timeout:170000},res=>{
       const parts=[];
       res.on('data',chunk=>parts.push(chunk));res.on('error',reject);
       res.on('end',()=>{
         try{
           const data=Buffer.concat(parts);
           assert.equal(res.statusCode,status,`${path.split('?')[0]} returned ${res.statusCode}`);
           if(path==='login'){
             const cookie=res.headers['set-cookie'][0];
             for(const flag of ['__Host-sid=','HttpOnly','SameSite=Strict','Secure'])assert.ok(cookie.includes(flag));
             u.cookie=cookie.split(';')[0];
           }
           if(path==='office'&&status===200){assert.equal(data.toString('ascii',0,2),'PK');return resolve(data.length)}
           resolve(JSON.parse(data.toString()));
         }catch(err){reject(err)}
       });
     });
     req.on('timeout',()=>req.destroy(Error('timeout')));req.on('error',reject);req.end(message);
   });
 }
 await api({},'state',null,403,{host:formerHost});
 await api({},'draft',{kind:'assistant',text:'guest'},403,{Origin:'https://'+formerHost});
 await api({},'draft',{kind:'assistant',text:'guest'},401);
 for(const u of members){
   await api(u,'login',{login:String(13800000000+u.id),password:key});
   const state=await api(u,'state');assert.ok(!state.demo&&state.draftEnabled);assert.equal(state.me,u.id);
   if(u.id!==2)assert.ok(!state.accounts&&!state.meetings);
 }
 console.log('15 mock members, 10 password logins verified. Production cookie flags, roles, AI activation and guest denial OK.');
 if(!runLive)return;
 const send=(u,text,prev)=>api(u,'draft',{asUser:u.id,kind:'assistant',text,quick:true,
   ...(prev?{thread:prev.dialogue.id,revision:prev.dialogue.revision}:{})});
 if(functional){
   const [staff,manager]=members;
   const task=await send(manager,'请给周宁新建一项任务，明天下午四点前盘点仓库到货情况，交一张盘点表，验收标准是列出应到、实到和差额，我验收。');
   assert.equal(task.scope,'create');assert.equal(task.items?.[0]?.owner,3);assert.ok(!task.applied);
   const state=await api(manager,'state');assert.equal(state.tasks.length,10);
   const pub=await api(manager,'action',{action:'publishDrafts',asUser:2,confirmed:true,dialogue:task.dialogue,
     request:task.dialogue.request,items:task.items});
   assert.equal(pub.created,1);
   await api(staff,'conversations?id='+task.dialogue.id,null,404);
   console.log('Private draft, explicit confirmation and one task publication OK.');
   const progress=await send(staff,'#5 今天已核对三批发货时间，用了20分钟。');
   assert.equal(progress.action,'progress');assert.equal(progress.taskId,5);
   if(!progress.applied)await api(staff,'action',{action:'progress',task:5,body:progress.body,minutes:20,dialogue:progress.dialogue});
   const next=await send(staff,'帮我整理今天的个人下班总结，列出明天的重点。',progress);
   assert.equal(next.scope,'daily');assert.ok(!next.applied);
   console.log('Progress captured, switched to private daily report.',!!progress.applied);
   const qa=await send(staff,'全公司有哪些任务需要优先协调？请列出来源。');
   assert.equal(qa.scope,'chat');assert.ok(qa.sources.length>0);
   console.log('Company facts and sources OK.');
   const ledger=await send(staff,'请把全公司未完成任务导出为 Excel');
   assert.equal(ledger.artifact?.style,'ledger');
   const file={...ledger.dialogue,asUser:staff.id};
   await api(manager,'office',{...file,asUser:manager.id},404);
   console.log('Private XLSX bytes',await api(staff,'office',file));
   const doc=await send(staff,'请生成可下载的 Word 收货手册，分为盘点和复核两段，每段15字。');
   assert.equal(doc.artifact?.style,'document');
   console.log('Private DOCX bytes',await api(staff,'office',{...doc.dialogue,asUser:staff.id}),'engine',doc.engine);
   const web=await send(staff,'请联网查一下 DeepSeek 官方网页搜索接口的最新参数，提供官方文档来源。');
   assert.ok(web.sources?.some(s=>s.kind==='web'));
   console.log('Public search sources',web.sources.length);
   return;
 }
 const start=Date.now();
 const replies=await Promise.allSettled(members.map(async u=>{
   const tag='TEST'+(100+u.id);
   const text=mixed&&u.id<=4?'把收货、盘点、复核、入库画成一个四步流程图，标题包含 '+tag+'，每一步只需5字以内。':
     mixed&&u.id<=6?'帮我生成可下载的交接清单文档，标题包含 '+tag+'，只列2项共30字以内。':'写一句感谢同事交接的简短话，请原样保留我的标记 '+tag+'。';
   const data=await send(u,text);const ms=Date.now()-start;
   const raw=JSON.stringify(data);
   console.log('member',u.id,ms,data.scope,data.engine||'chat',data.artifact?.style||'',raw.includes(tag));
   assert.ok(raw.includes(tag),'Missing synthetic test marker');
   assert.ok((raw.match(/TEST\d+/g)||[]).every(t=>t===tag),'Unexpected marker');
   if(mixed&&u.id<=6)assert.equal(data.artifact?.style,u.id<=4?'flow':'document');
   u.thread=data.dialogue.id;return ms;
 }));
 const times=replies.filter(r=>r.status==='fulfilled').map(r=>r.value).sort((a,b)=>a-b);
 for(const r of replies)if(r.status==='rejected')console.log('Test failure',r.reason.message.slice(0,110));
 assert.equal(times.length,10);
 await Promise.all(members.map(async(u,i)=>{
   const own=await api(u,'conversations?id='+u.thread);assert.equal(own.author,u.id);
   await api(u,'conversations?id='+members[(i+1)%members.length].thread,null,404);
 }));
 console.log('OK',times.length,'median',(times[4]+times[5])/2,'max',times.at(-1),'denied cross-user',10);
};
try{await run()}finally{
 if(server){server.kill();await exited}
 rmSync(dir,{recursive:true,force:true});
}
