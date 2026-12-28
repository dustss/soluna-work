import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore,stamp,today} from '../db.mjs';
import {act} from '../work.mjs';
import {workflowAction,workflowState,nextSlot,dispatchDue} from '../workflows.mjs';

function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'station-flow-'));
  const s=openStore(dir,true);
  t.after(()=>{s.db.close();rmSync(dir,{recursive:true,force:true})});
  for(const id of [1,2,3,4])s.run("INSERT INTO people(id,login,name,team,password,manager) VALUES(?,?,?,'组','',?)",id,'u'+id,'成员'+id,+(id===2));
  const who=id=>s.get('SELECT * FROM people WHERE id=?',id);
  const admin=who(2),view=()=>workflowState(s,admin);
  const doFlow=(p,me=admin)=>s.tx(()=>workflowAction(s,me,{asUser:me.id,...p}));
  const action=(uid,p)=>s.tx(()=>act(s,who(uid),p));
  const task=id=>s.get('SELECT * FROM live_tasks WHERE id=?',id);
  const submit=id=>action(task(id).owner,{action:'output',version:task(id).version,task:id,body:'成果'+id});
  const accept=id=>{
    submit(id);
    const source=s.get("SELECT id FROM events WHERE task=? AND kind='output'",id).id;
    action(task(id).reviewer,{action:'accept',source,task:id});
    return source;
  };
  const node={title:'问题登记',brief:'复现客户问题',deliverable:'问题记录',criteria:'已写明批次和问题',materials:'来料记录',
    owner:1,reviewer:2,hours:2,priority:1};
  const def={name:'售后问题单',schedule:{kind:'manual'},
    nodes:[{...node,id:1,x:10,y:0},{...node,id:2,owner:3,title:'核对订单'},
      {...node,id:3,owner:4,hours:8,title:'处理并回访',reviewer:1}],
    edges:[{src:1,dst:3,purpose:'核对客户原话'},{src:2,dst:3}]};
  const start={action:'start',request:randomUUID(),definition:def,label:'SH-01',note:'白色样机'};
  return {s,dir,admin,doFlow,action,def,start,view,task,submit,accept};
}

test('汇合节点在所有上游验收后才创建，需采用正确成果，重试和多次运行互不串单',t=>{
  const {s,doFlow,action,start,view,task,submit,accept}=setup(t);
  const r=doFlow(start);
  assert.deepEqual({...doFlow(start)},r);
  assert.equal(view().runs.length,1);
  assert.equal(r.count,2);
  const [a,b,waiting]=view().runs[0].nodes.map(n=>n.task);
  assert.equal(waiting,null);
  assert.equal(view().runs[0].nodes[0].x,10);
  assert.match(s.get('SELECT context FROM agreements WHERE task=?',a).context,/SH-01\n白色样机/);
  assert.equal(s.get('SELECT count(*) n FROM tasks').n,2);
  const x=accept(a);
  assert.equal(view().runs[0].nodes[2].task,null);
  const y=accept(b),c=view().runs[0].nodes[2].task;
  assert.equal(task(c).title,'处理并回访 · SH-01');
  assert.equal(s.get('SELECT risk FROM agreements WHERE task=?',c).risk,'high');
  assert.equal(s.get('SELECT mode FROM agreements WHERE task=?',c).mode,'assigned');
  assert.equal(s.get("SELECT count(*) n FROM links WHERE kind='before'").n,2);
  assert.throws(()=>submit(c),/请先采用/);
  action(4,{action:'adopt',source:x,task:c});
  assert.throws(()=>submit(c),/请先采用/);
  action(4,{action:'adopt',source:y,task:c});
  const output=accept(c);
  const snapshot=JSON.parse(s.get('SELECT snapshot FROM submissions WHERE event=?',output).snapshot);
  assert.deepEqual(snapshot.sources.sort(),[x,y].sort());
  const second=doFlow({action:'start',id:r.id,version:1,label:'SH-02',request:randomUUID()});
  assert.notEqual(second.run,r.run);
  assert.equal(view().runs.length,2);
  assert.equal(s.get('SELECT count(*) n FROM tasks').n,5);
  assert.equal(s.get('SELECT count(*) n FROM links WHERE src<=3 AND dst>3').n,0);
  assert.equal(s.all('PRAGMA foreign_key_check').length,0);
});

test('编排每步独立选择验收，无需验收的上游直接完成，后续可采用且仅派发一次',t=>{
  const {s,doFlow,start,view,task,action,submit,accept}=setup(t);
  start.definition.nodes[0].reviewer=null;
  delete start.definition.nodes[2].reviewer;
  doFlow(start);
  assert.equal(task(1).reviewer,null);
  assert.equal(task(1).status,'doing');
  submit(1);
  assert.equal(task(1).status,'done');
  const first=s.get("SELECT id FROM events WHERE kind='output' AND task=1").id;
  assert.equal(view().runs[0].nodes[2].task,null);
  const second=accept(2);
  const next=view().runs[0].nodes[2].task;
  assert.equal(task(next).reviewer,null);
  assert.throws(()=>submit(next),/请先采用/);
  for(const source of [first,second])action(4,{action:'adopt',source,task:next});
  submit(next);
  assert.equal(task(next).status,'done');
  assert.equal(s.get('SELECT count(*) n FROM workflow_steps').n,3);
  assert.equal(s.get("SELECT count(*) n FROM events WHERE kind='accept'").n,1);
});

test('已有任务默认普通关联，不限制提交。必需输入检查版本、环路和验收状态',t=>{
  const {s,doFlow,start,view,task,action,accept,submit}=setup(t);
  start.definition.edges=[];
  doFlow(start);
  const [a,b,c]=view().runs[0].nodes.map(n=>n.task);
  const edge=(src,dst)=>({action:'connect',src,dst,kind:'before',srcVersion:task(src).version,dstVersion:task(dst).version});
  const p=edge(a,b);
  doFlow(p);
  assert.throws(()=>doFlow(edge(b,a)),/循环/);
  assert.throws(()=>doFlow({...p,action:'disconnect',kind:'before'}),e=>e.status===409);
  const x=accept(a);
  assert.throws(()=>doFlow(edge(b,a)),/送审/);
  action(3,{action:'adopt',task:b,source:x});
  doFlow({...edge(a,b),action:'disconnect',kind:'before'});
  assert.equal(s.get('SELECT count(*) n FROM live_adoptions').n,1);
  assert.equal(s.get('SELECT count(*) n FROM live_links').n,0);
  doFlow({...edge(b,c),kind:undefined});
  assert.throws(()=>doFlow({...edge(c,b),kind:'related'}),/已有/);
  submit(c);
  doFlow({...edge(c,a),kind:'related'});
  assert.equal(s.get("SELECT count(*) n FROM live_links WHERE kind='related'").n,2);
});

test('退回不触发，验收后并行派发，模板变更不影响本次。仅触发可以不要求成果',t=>{
  const {s,doFlow,action,start,view,task,submit}=setup(t);
  start.definition.edges=[{src:1,dst:2,handoff:false},{src:1,dst:3}];
  const {id}=doFlow(start);
  const a=view().runs[0].nodes[0].task;
  const source=()=>s.get("SELECT id FROM events WHERE task=? AND kind='output' ORDER BY id DESC",a).id;
  submit(a);
  action(2,{action:'return',task:a,source:source(),body:'请补充'});
  assert.equal(s.all('SELECT * FROM tasks').length,1);
  start.definition.nodes[2].title='次版标题';
  doFlow({action:'save',id,version:1,definition:start.definition});
  doFlow({action:'archive',id,version:2});
  submit(a);
  assert.equal(s.all('SELECT * FROM tasks').length,1);
  action(2,{action:'accept',task:a,source:source()});
  const [,b,c]=view().runs[0].nodes.map(n=>n.task);
  assert.equal(task(c).title,'处理并回访 · SH-01');
  assert.equal(Date.parse(task(c).due+'Z')-Date.parse(task(c).created.slice(0,16)+'Z'),8*3600000);
  submit(b);
  assert.throws(()=>submit(c),/采用/);
  assert.throws(()=>action(2,{action:'accept',task:a,source:source()}));
  assert.equal(s.all('SELECT * FROM tasks').length,3);
});

test('启动时的换人仅本次有效。人员失效不撤销上游验收，管理员修正后可重试',t=>{
  const {s,doFlow,start,view,task,accept}=setup(t);
  const {id}=doFlow(start);
  s.run('UPDATE people SET active=0 WHERE id=4');
  accept(1);accept(2);
  const run=view().runs[0];
  assert.equal(task(2).status,'done');
  assert.match(run.fault,/有效/);
  assert.equal(task(3),undefined);
  const retry={action:'retry',run:run.id,revision:run.revision,assignments:[{id:3,owner:3,reviewer:2}]};
  assert.equal(doFlow(retry).count,1);
  assert.throws(()=>doFlow(retry),e=>e.status===409);
  assert.equal(task(3).owner,3);
  s.run('UPDATE people SET active=1 WHERE id=4');
  doFlow({action:'start',id,version:1,request:randomUUID(),label:'临时调班',assignments:[{id:1,owner:3,reviewer:2}]});
  assert.equal(task(4).owner,3);
  assert.equal(view().templates[0].nodes[0].owner,1);
  assert.equal(view().templates[0].nodes[2].owner,4);
});

test('上游任务已废弃时等待恢复，恢复不重复创建。停止某次只阻止本次后续派发',t=>{
  const {s,start,doFlow,action,task,accept,view}=setup(t);
  const {id}=doFlow(start);
  const trash=()=>action(2,{action:'delete',task:1,version:task(1).version,confirmed:true});
  const restore=()=>action(2,{action:'restore',task:1,version:s.get('SELECT version FROM tasks WHERE id=1').version});
  accept(1);trash();accept(2);
  assert.equal(task(3),undefined);
  restore();assert(task(3));
  trash();restore();assert.equal(task(4),undefined);
  const {run}=doFlow({action:'start',id,version:1,label:'下次',request:randomUUID()});
  doFlow({action:'stop',run,revision:1,confirmed:true});
  accept(4);accept(5);
  assert.equal(view().runs[0].stopped,1);
  assert.equal(task(6),undefined);
});

test('指定时刻仅触发一次，晚启动不漏派，不重复运行',t=>{
  const {s,def,doFlow,view}=setup(t);
  def.schedule={kind:'once',start:today(-1)+'T18:00'};
  assert.throws(()=>doFlow({action:'save',definition:def,enabled:true}),/将来/);
  def.schedule.start=today(1)+'T18:00';
  doFlow({action:'save',definition:def,enabled:true});
  assert.equal(dispatchDue(s,false,today(1)+'T17:59'),0);
  assert.equal(dispatchDue(s,false,today(2)+'T01:01'),1);
  assert.equal(dispatchDue(s,false,today(3)+'T18:00'),0);
  assert.equal(view().templates[0].nextAt,null);
  assert.equal(view().runs[0].slot,def.schedule.start);
  assert.equal(view().runs[0].nodes[2].task,null);
});

test('模板拒绝越权、无效连线、重复节点和自验，未分派草稿不能启动或启用',t=>{
  const {s,admin,doFlow,start,def,view}=setup(t);
  assert.throws(()=>doFlow(start,{...admin,manager:0}),e=>e.status===403);
  assert.throws(()=>doFlow(start,{id:1,manager:0}),e=>e.status===403);
  assert.throws(()=>doFlow({...start,asUser:3}),e=>e.status===403);
  assert.throws(()=>workflowState(s,{id:1}),e=>e.status===403);
  for(const edge of [{src:3,dst:1},{src:2,dst:2},{src:1,dst:3},{src:1,dst:6}]){
    assert.throws(()=>doFlow({...start,definition:{...def,edges:[...def.edges,edge]}}));
  }
  for(const patch of [{reviewer:1},{owner:0},{owner:88},{id:2},{hours:-1},{criteria:'a\na'}]){
    assert.throws(()=>doFlow({...start,definition:{...def,nodes:[{...def.nodes[0],...patch},...def.nodes.slice(1)]}}));
  }
  assert.equal(view().templates.length,0);
  def.nodes[0].owner=0;
  def.schedule={kind:'daily',start:today()+'T09:00'};
  assert.throws(()=>doFlow({action:'save',definition:def,enabled:true}));
  const {id}=doFlow({action:'save',definition:def});
  assert.equal(view().templates[0].nextAt,null);
  assert.throws(()=>doFlow({action:'start',id,version:1,label:'测试',request:randomUUID()}));
  assert.equal(s.get('SELECT count(*) n FROM tasks').n,0);
});

test('按北京时间计算每日、每周和任意天数，在周界、跨年及闰日不漂移',()=>{
  const at=(start,days,now)=>nextSlot({kind:'interval',start,days},now);
  assert.equal(at('2026-12-31T09:00',1,'2026-12-31T09:00'),'2027-01-01T09:00');
  assert.equal(at('2026-12-31T09:00',7,'2027-01-06T23:59'),'2027-01-07T09:00');
  assert.equal(at('2028-02-26T23:30',3,'2028-02-27T00:00'),'2028-02-29T23:30');
  assert.equal(at('2028-02-26T23:30',3,'2026-01-01T00:00'),'2028-02-26T23:30');
});

test('离线只补最新一期，重开数据库、并发检查、暂停、改版及归档都不影响已派发任务',t=>{
  const {s,dir,doFlow,def,view,task}=setup(t);
  const day=i=>today(i)+'T09:00';
  def.schedule={kind:'interval',start:day(1),days:3};
  const {id,nextAt}=doFlow({action:'save',definition:def,enabled:true});
  assert.equal(nextAt,day(1));
  const other=openStore(dir,true);
  t.after(()=>other.db.close());
  assert.equal(dispatchDue(s,false,stamp().slice(0,16)),0);
  assert.equal(dispatchDue(other,false,day(8)),1);
  assert.equal(dispatchDue(s,false,day(8)),0);
  assert.equal(view().runs[0].slot,day(7));
  assert.equal(view().templates[0].nextAt,day(10));
  assert.equal(task(1).due,today(8)+'T11:00');
  doFlow({action:'pause',id,version:1});
  assert.equal(dispatchDue(s,false,day(10)),0);
  assert.throws(()=>doFlow({action:'save',id,version:1,definition:def}),e=>e.status===409);
  def.name='第二版';
  def.schedule={kind:'weekly',start:day(13)};
  doFlow({action:'save',id,version:2,definition:def,enabled:true});
  assert.equal(dispatchDue(s,false,day(13)),1);
  assert.equal(view().templates[0].nextAt,day(20));
  doFlow({action:'archive',id,version:3});
  assert.equal(dispatchDue(s,false,day(20)),0);
  assert.equal(view().templates.length,0);
  assert.deepEqual(view().runs.map(r=>r.name),['第二版','售后问题单']);
  assert.equal(task(1).title,'问题登记 · '+today(7));
});

test('定时派发重新核对管理员、成员及企微目录，失效时整组暂停，其他流程正常派发',t=>{
  const {s,doFlow,def,view}=setup(t);
  s.db.exec('CREATE TABLE wx_directory(person INTEGER PRIMARY KEY,status INTEGER); INSERT INTO wx_directory SELECT id,1 FROM people');
  def.schedule={kind:'daily',start:today(1)+'T11:00'};
  doFlow({action:'save',definition:def,enabled:true});
  doFlow({action:'save',definition:{...def,nodes:def.nodes.slice(0,1),edges:[]},enabled:true});
  s.run('UPDATE wx_directory SET status=0 WHERE person=4');
  assert.equal(dispatchDue(s,true,def.schedule.start),2);
  assert.equal(view().runs.length,1);
  assert.equal(s.get('SELECT count(*) n FROM tasks').n,1);
  assert.match(view().templates.find(r=>r.id===1).fault,/有效的负责人/);
  s.run('UPDATE people SET manager=0 WHERE id=2');
  dispatchDue(s,true,today(2)+'T11:00');
  assert.equal(view().runs.length,1);
  assert.match(view().templates.find(r=>r.id===2).fault,/管理权限/);
  assert.equal(view().templates.filter(r=>r.nextAt).length,0);
});
