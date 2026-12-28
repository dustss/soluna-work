import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore,today,stamp} from '../db.mjs';
import {act,state} from '../work.mjs';
import {scheduleState,dispatchSchedules} from '../recurring.mjs';
import {downloadFile,manageFiles} from '../library.mjs';
import {delivery} from '../wecom/delivery.mjs';
import deadlines from '../web/deadlines.js';

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'station-recurring-')),s=openStore(dir,true);
  t.after(()=>{s.db.close();rmSync(dir,{recursive:true,force:true})});
  for(let id=1;id<=6;id++)s.run("INSERT INTO people(id,login,name,team,password,manager) VALUES(?,?,?,'组','',?)",
    id,'user'+id,'员工'+id,+(id===2));
  s.run("INSERT INTO goals VALUES(1,'交付','按时',2)");
  delivery(s,{});
  const user=id=>s.get('SELECT * FROM people WHERE id=?',id);
  const send=(id,p,files=[])=>s.tx(()=>act(s,user(id),{asUser:id,...p},files));
  const view=id=>state(s,user(id),true,true);
  const plan=(id=1)=>scheduleState(s,user(id))[0];
  const batch={action:'create',request:randomUUID(),title:'清点样品',brief:'核对库存',requirements:'按品种给出数量',
    owners:[3,4],due:today(2),priority:2,visibility:{mode:'related'},goals:[1]};
  const repeat={start:today(1)+'T09:15',unit:'day',interval:1,dueDays:2};
  const file={key:randomUUID(),filename:'清单.txt',bytes:3};
  writeFileSync(join(dir,'files',file.key),'abc');
  return {s,user,send,view,plan,batch,repeat,file};
}

test('普通成员多人发布，去重后每人一项，独立通知、权限、进度、交付与验收',t=>{
  const {s,send,view,batch}=fixture(t);
  const data={...batch,owners:[3,4,3],helpers:[3,4,5],reviewer:1};
  const result=send(1,data),[a,b]=result.tasks;
  assert.equal(result.created,2);
  assert.deepEqual(send(1,data),result);
  assert.throws(()=>send(1,{...data,title:'更改'}),/已经提交/);
  assert.deepEqual(s.all('SELECT person FROM wx_task_delivery ORDER BY task').map(x=>x.person),[3,4]);
  assert.deepEqual(view(3).tasks.map(t=>t.id),[a]);
  assert.deepEqual(view(4).tasks.map(t=>t.id),[b]);
  assert.equal(view(6).tasks.length,0);
  assert.equal(view(1).goals[0].total,2);
  assert.equal(view(5).tasks.length,2);
  assert.deepEqual(view(3).tasks[0].helpers,[5]);
  assert.throws(()=>send(4,{action:'progress',task:a,body:'跨任务'}));
  send(3,{action:'progress',task:a,body:'记录'});
  send(3,{action:'output',task:a,version:2,body:'已清点'});
  assert.equal(view(3).tasks[0].status,'review');
  const source=view(1).events.find(e=>e.kind==='output').id;
  send(1,{action:'accept',source,task:a});
  assert.equal(view(3).tasks[0].status,'done');
  assert.equal(view(4).tasks[0].status,'doing');
  assert.equal(view(4).tasks[0].version,1);
  assert.equal(view(4).events.length,1);
  send(4,{action:'delete',task:b,version:1,confirmed:true});
  assert.equal(view(1).tasks[0].status,'done');
});

test('整批校验及附件回滚，账号切换、无效成员、自我验收均不产生部分任务',t=>{
  const {s,send,batch,file}=fixture(t);
  for(const invalid of [{owners:[]},{owners:[3,4,99]},{reviewer:4},{asUser:2},{owners:[0]},{owners:[3,4,5],reviewer:5}]){
    assert.throws(()=>send(1,{...batch,...invalid},[file]));
    for(const table of ['tasks','events','attachments','wx_task_delivery','draft_publications'])
      assert.equal(s.get('SELECT count(*) n FROM '+table).n,0);
    assert.deepEqual(readdirSync(join(s.dir,'files')),[file.key]);
  }
  const {created}=send(1,batch,[file]);
  assert.equal(created,2);
  assert.throws(()=>send(1,batch,[file]),/已经提交/);
});

test('定时多人任务不等待上期，独立保存历史，重启、重复扫描和删除不重发',t=>{
  const {s,send,view,plan,batch,repeat}=fixture(t);
  const data={...batch,repeat,reviewer:2,helpers:[5],context:'背景',limits:'限制',materials:'原料'};
  const {schedule}=send(1,data);
  assert.equal(send(1,data).schedule,schedule);
  assert.equal(view(1).tasks.length,0);
  assert.equal(view(3).schedules.length,0);
  assert.equal(dispatchSchedules(s,false,today(1)+'T09:14'),0);
  assert.equal(dispatchSchedules(s,false,repeat.start),1);
  const [a,b]=view(1).tasks;
  assert.equal(a.schedule,schedule);
  assert.equal(a.context,'背景');
  assert.equal(a.slot,repeat.start);
  assert.equal(view(3).tasks[0].schedule,undefined);
  assert.equal(a.due,today(3));
  send(3,{action:'output',task:a.id,version:1,body:'记录'});
  const again=openStore(s.dir,true);
  try{
    assert.equal(dispatchSchedules(again,false,repeat.start),0);
    assert.equal(dispatchSchedules(again,false,today(2)+'T09:15'),1);
  }finally{again.db.close()}
  assert.deepEqual(view(1).tasks.map(x=>[x.owner,x.status,x.due]),[
    [3,'review',today(3)],[4,'doing',today(3)],[3,'doing',today(4)],[4,'doing',today(4)]]);
  send(4,{action:'delete',task:b.id,version:1,confirmed:true});
  s.run('UPDATE task_schedules SET nextAt=?',repeat.start);
  dispatchSchedules(s,false,repeat.start);
  assert.equal(plan().issued,4);
  dispatchSchedules(s,false,today(3)+'T09:15');
  dispatchSchedules(s,false,today(3)+'T09:15');
  assert.equal(plan().issued,6);
  assert.equal(view(4).tasks.length,2);
  assert.equal(view(1).tasks.length,5);
});

test('模板附件不进入成果库，各项附件独立授权、替换和下载，后续仍使用初始原件',t=>{
  const {s,send,user,view,batch,repeat,file}=fixture(t);
  send(1,{...batch,repeat,restricted:true},[file]);
  assert.equal(view(2).files.length,0);
  assert.equal(downloadFile(s,user(1),1),undefined);
  dispatchSchedules(s,false,repeat.start);
  const a=view(3).files[0],b=view(4).files[0];
  assert.notEqual(a.id,b.id);
  assert.equal(downloadFile(s,user(3),b.id),undefined);
  assert.equal(view(6).files.length,0);
  assert.equal(JSON.stringify(view(1)).includes(file.key),false);
  s.tx(()=>manageFiles(s,user(2),{action:'file-edit',id:a.id,version:0,asUser:2,visibility:{mode:'admins'}},
    [{filename:'修改.txt',bytes:1,key:randomUUID()}]));
  assert.equal(view(3).files.length,0);
  dispatchSchedules(s,false,today(2)+'T09:15');
  assert.equal(view(4).files.length,2);
  const keys=new Set();
  for(const id of [3,4])for(const f of view(id).files){
    const original=downloadFile(s,user(id),f.id);
    assert.equal(readFileSync(join(s.dir,'files',original.key),'utf8'),'abc');
    keys.add(original.key);
  }
  assert.equal(keys.size,3);
});

test('定时计划只能本人或管理员管理，暂停跳过错过的时段，编辑与结束不影响历史',t=>{
  const {s,send,plan,view,batch,repeat}=fixture(t);
  const {schedule}=send(1,{...batch,repeat});
  const pause={action:'schedule-pause',schedule,version:1};
  assert.throws(()=>send(3,pause),/无权/);
  send(2,pause);
  assert.throws(()=>send(1,pause),/更新/);
  assert.equal(dispatchSchedules(s,false,today(2)+'T09:15'),0);
  assert.equal(plan().nextAt,null);
  send(1,{action:'schedule-resume',schedule,version:2});
  dispatchSchedules(s,false,repeat.start);
  const edit={...batch,owners:[5],title:'更改计划',repeat:{...repeat,start:today(2)+'T10:30'},schedule,
    version:plan().version,request:randomUUID()};
  assert.throws(()=>send(2,edit),/仅创建人/);
  send(1,edit);
  dispatchSchedules(s,false,edit.repeat.start);
  assert.deepEqual(view(1).tasks.map(t=>t.title),[batch.title,batch.title,edit.title]);
  const end={action:'schedule-end',schedule,version:plan().version};
  assert.throws(()=>send(1,end),/确认/);
  send(1,{...end,confirmed:true});
  assert.equal(dispatchSchedules(s,false,today(4)+'T09:15'),0);
  assert.equal(view(1).schedules.length,0);
  assert.equal(view(1).tasks.length,3);
});

test('企微失效或目标删除会暂停计划，其他计划继续逐期补建，不沿用失效授权',t=>{
  const {s,send,batch,repeat,view}=fixture(t);
  s.db.exec('CREATE TABLE wx_current_members(person INTEGER PRIMARY KEY,status INTEGER); INSERT INTO wx_current_members SELECT id,1 FROM people;');
  const {schedule}=send(1,{...batch,repeat});
  send(1,{...batch,owners:[5],goals:[],repeat,request:randomUUID()});
  s.run('UPDATE wx_current_members SET status=2 WHERE person=4');
  for(let i=0;i<3;i++)dispatchSchedules(s,true,today(3)+'T09:15');
  assert.deepEqual(view(1).tasks.map(t=>t.owner),[5,5,5]);
  const failed=view(1).schedules.find(p=>p.id===schedule);
  assert.equal(failed.nextAt,null);
  assert.match(failed.fault,/有效成员/);
  s.run('DELETE FROM goals');
  assert.throws(()=>send(1,{action:'schedule-resume',schedule,version:failed.version}),/目标/);
  s.run('UPDATE people SET active=0 WHERE id=1');
  dispatchSchedules(s,true,today(4)+'T09:15');
  assert.equal(view(2).tasks.length,3);
  assert(view(2).schedules.every(p=>p.fault));
});

test('北京时间按月锚定月底，闰年和跨年不漂移，支持自定义天、周间隔',()=>{
  const month={unit:'month',interval:1,start:'2028-01-31T08:45'};
  const next=time=>deadlines.after(month,time);
  assert.equal(next('2028-01-10T10:00'),month.start);
  assert.equal(next(month.start),'2028-02-29T08:45');
  assert.equal(next('2028-02-29T08:45'),'2028-03-31T08:45');
  assert.equal(next('2028-12-31T08:45'),'2029-01-31T08:45');
  assert.equal(next('2029-02-28T08:44'),'2029-02-28T08:45');
  assert.equal(deadlines.after({...month,unit:'week',interval:2},month.start),'2028-02-14T08:45');
  assert.equal(deadlines.after({...month,unit:'day',interval:3},month.start),'2028-02-03T08:45');
});

test('首次立即创建并按期继续，非法周期、已经过期的时间和无效的截止日被拒绝',t=>{
  const {s,send,batch,repeat,view,plan}=fixture(t);
  for(const bad of [{unit:'other'},{interval:0},{interval:1.5},{interval:366},{start:today(-1)+'T09:00'},
    {start:today(1)+'T19:00',dueDays:0},{start:'2029-02-29T10:00'},{dueDays:-1}]){
    assert.throws(()=>send(1,{...batch,repeat:{...repeat,...bad}}));
  }
  assert.equal(plan(),undefined);
  const {created,nextAt}=send(1,{...batch,repeat:{...repeat,immediate:true}});
  assert.equal(created,2);
  assert.equal(nextAt.slice(0,10),today(1));
  assert.equal(dispatchSchedules(s,false,stamp().slice(0,16)),0);
  assert.equal(view(1).tasks.length,2);
});

test('仅修改计划内容时保留月底规则和当前生效的验收人，停用发布人不会继续创建',t=>{
  const {s,send,batch,plan,view}=fixture(t);
  const initial={...batch,reviewer:1,repeat:{unit:'month',interval:1,dueDays:0,start:'2096-01-31T10:15'}};
  const {schedule}=send(1,initial);
  dispatchSchedules(s,false,initial.repeat.start);
  const {version,nextAt}=plan();
  assert.equal(nextAt,'2096-02-29T10:15');
  send(1,{...initial,request:randomUUID(),schedule,version,title:'核对样品',repeat:{...initial.repeat,start:nextAt}});
  dispatchSchedules(s,false,nextAt);
  assert.equal(plan().nextAt,'2096-03-31T10:15');
  assert(view(1).tasks.every(t=>t.reviewer===1&&t.mode==='publisher'));
  s.run('UPDATE people SET active=0 WHERE id=1');
  dispatchSchedules(s,false,plan(2).nextAt);
  assert.equal(plan(2).issued,4);
  assert.match(plan(2).fault,/有效成员/);
});

test('定时创建不会承接旧子任务的自验或依赖，普通批量拆分按每个人分别阻塞上级',t=>{
  const {s,send,batch,repeat,view}=fixture(t);
  const {task:parent}=send(1,{...batch,owners:undefined,owner:1});
  assert.throws(()=>send(1,{...batch,repeat,parent}),/独立任务/);
  assert.throws(()=>send(1,{...batch,repeat,mode:'self',grant:true}),/独立任务/);
  const result=send(1,{...batch,parent});
  assert.equal(s.get('SELECT count(*) n FROM links WHERE dst=?',parent).n,2);
  send(3,{action:'output',version:1,task:result.tasks[0],body:'完成'});
  assert.throws(()=>send(1,{action:'output',version:1,task:parent,body:'完成'}),/子任务/);
  send(4,{action:'output',version:1,task:result.tasks[1],body:'完成'});
  send(1,{action:'output',version:1,task:parent,body:'完成'});
  assert(view(1).tasks.every(t=>t.status==='done'));
});
