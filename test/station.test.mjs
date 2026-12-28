import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {openStore,today,stamp} from '../db.mjs';
import {act,state} from '../work.mjs';
import {companyContext,saveKnowledge} from '../knowledge.mjs';
import {taskLedger} from '../assistant/ledger.mjs';
import deadlines from '../web/deadlines.js';
import {setupMinutes,meetingState,prepareImport,readMinutes} from '../minutes.mjs';

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'station-'));
  const s=openStore(dir,true);setupMinutes(s);
  t.after(()=>{s.db.close();rmSync(dir,{recursive:true})});
  for(const id of [1,2,3,4])s.run("INSERT INTO people(id,name,login,team,password,manager) VALUES(?,?,?,'组','',?)",id,'成员'+id,'u'+id,+[2,4].includes(id));
  s.run("INSERT INTO goals VALUES(1,'目标1','a',2),(2,'目标2','b',2)");
  const user=id=>s.get('SELECT * FROM people WHERE id=?',id);
  const view=id=>state(s,user(id),true);
  const go=(id,action,p={},f=[],uploads=[])=>s.tx(()=>act(s,user(id),{action,...p},f,false,uploads));
  const task=id=>view(1).tasks.find(t=>t.id===id);
  const spec={title:'核对资料',brief:'供销售发送',deliverable:'清单',criteria:'规格正确\n附件齐全',owner:1,reviewer:2,mode:'publisher',priority:2,due:today(1)};
  const create=(p={})=>go(2,'create',{...spec,...p}).task;
  const submit=(id,p={},f=[])=>go(1,'output',{task:id,version:task(id).version,body:'清单已交',...p},f);
  const out=id=>s.get("SELECT * FROM events WHERE task=? AND kind='output' ORDER BY id DESC LIMIT 1",id);
  const accept=id=>go(2,'accept',{task:id,source:out(id).id});
  return {s,user,view,go,task,spec,create,submit,out,accept};
}

test('创建人、负责人和管理员能交接任务，受限任务沿用原可见范围',t=>{
  const {s,go,task,spec,view,out,create}=fixture(t);
  const data={...spec,owner:3,helpers:[3],reviewer:1};
  const id=go(1,'create',data).task;
  assert.deepEqual(task(id).helpers,[]);
  assert.equal(task(id).creator,1);
  assert.equal(task(id).owner,3);
  assert.equal(task(id).mode,'publisher');
  assert.ok(view(3).events.some(e=>e.task===id&&e.kind==='input'&&e.target===3&&e.actor===1));
  assert.throws(()=>go(1,'output',{task:id,body:'代交',version:1}),/负责人/);
  go(1,'edit',{...data,task:id,version:1,owner:4});
  assert.equal(task(id).owner,4);
  assert.throws(()=>go(3,'edit',{...data,task:id,version:2,creator:3}),{status:403});
  go(1,'edit',{...data,task:id,version:2,creator:4});
  assert.equal(task(id).creator,1);
  go(3,'output',{task:id,body:'已交付',version:3});
  assert.equal(task(id).status,'review');
  go(1,'accept',{task:id,source:out(id).id});
  assert.equal(task(id).status,'done');
  const parent=create();
  assert.throws(()=>go(3,'create',{...data,parent}),/只能拆分/);
  const child=go(1,'create',{...data,parent}).task;
  assert.equal(task(child).owner,3);
  assert.throws(()=>go(1,'create',{...data,parent,mode:'self',grant:true,risk:'low',reviewer:3}),/自验/);
  const plain={...data,owner:1,helpers:[],reviewer:null,mode:'none'};
  const own=go(1,'create',plain).task;
  go(1,'edit',{...plain,owner:3,task:own,version:1});
  assert.equal(task(own).owner,3);
  go(1,'edit',{...plain,task:own,version:2});
  assert.equal(task(own).owner,1);
  const closed=go(1,'create',plain).task;
  go(2,'visibility',{task:closed,visibility:{mode:'related'},version:1});
  go(1,'edit',{...plain,owner:3,task:closed,version:task(closed).version});
  assert.equal(task(closed).owner,3);
  assert.equal(task(closed).visibility.mode,'related');
  assert.equal(view(3).tasks.find(t=>t.id===closed).visibility.mode,'related');
  s.run('UPDATE people SET active=0 WHERE id=3');
  assert.throws(()=>go(1,'create',data),/有效成员/);
});

test('新建任务只需合并的交付要求、指定验收人和提交截止日期，改派后按新验收人确认',t=>{
  const {go,task,spec,submit,view,out}=fixture(t);
  const {title,brief,priority,owner,due}=spec;
  const form={title,brief,priority,owner,due,reviewer:2,requirements:'  提交清单  \n\n 按型号汇总  '};
  for(const invalid of [{requirements:''},{requirements:'  '},{reviewer:owner},{reviewer:undefined,needsReview:true},{due:''}])
    assert.throws(()=>go(2,'create',{...form,...invalid}));
  const id=go(2,'create',form).task;
  const first=task(id);
  assert.equal(first.criteria,'提交清单\n按型号汇总');
  assert.equal(first.deliverable,first.criteria);
  assert.equal(first.mode,'publisher');
  assert.equal(first.due,due);
  assert.equal(first.reviewDue,null);
  const edited={...form,task:id,version:first.version,reviewer:3,requirements:'出库清单，按型号列明数量'};
  go(4,'edit',edited);
  assert.equal(task(id).criteria,edited.requirements);
  assert.equal(task(id).reviewer,3);
  assert.equal(task(id).mode,'assigned');
  assert.equal(task(id).reviewDue,null);
  const log=view(1).events.find(e=>e.task===id&&e.kind==='edit');
  assert.equal(log.body.split(edited.requirements).length,2);
  submit(id);
  const snapshot=view(3).submissions[0];
  assert.equal(snapshot.deliverable,edited.requirements);
  assert.deepEqual(snapshot.criteria,[edited.requirements]);
  const approval={task:id,source:out(id).id};
  assert.throws(()=>go(2,'accept',approval));
  go(3,'accept',approval);
  assert.equal(task(id).status,'done');
});

test('旧任务分开记录的交付物、验收清单和验收期限在普通编辑后保留',t=>{
  const {s,spec,go,task}=fixture(t);
  const due=today(1)+'T21:30',reviewDue=today(2)+'T17:00';
  // Seed the exact timestamp that would have been saved by a v5 client.
  const {id}=s.createTask({...spec,due,reviewDue},2);
  go(2,'edit',{...spec,due,task:id,version:1,title:'更新标题'});
  assert.equal(task(id).due,due);
  assert.equal(task(id).originalDue,due);
  assert.equal(deadlines.passed(task(id).due,today(1)+'T19:30:00'),false);
  assert.equal(deadlines.passed(task(id).due,today(1)+'T21:31:00'),true);
  assert.equal(task(id).criteria,spec.criteria);
  assert.equal(task(id).deliverable,spec.deliverable);
  assert.equal(task(id).reviewDue,reviewDue);
});

test('北京 19 点切换可选日期，跨年和闰日均按自然日计算',()=>{
  assert.equal(deadlines.earliest('2026-12-31T18:59:59'),'2026-12-31');
  assert.equal(deadlines.earliest('2026-12-31T19:00:00'),'2027-01-01');
  assert.equal(deadlines.earliest('2028-02-28T23:59:59'),'2028-02-29');
  assert.equal(deadlines.earliest('2028-02-29T00:01:00'),'2028-02-29');
  assert.equal(deadlines.next('2028-02-29T12:00'),'2028-03-01');
  assert(!deadlines.passed('2026-12-31','2026-12-31T18:59:59'));
  assert(deadlines.passed('2026-12-31','2026-12-31T19:00:00'));
  assert(!deadlines.passed('2026-12-31T21:00','2026-12-31T19:30:00'));
});

test('手动输入只保存日期，发布、验收、逾期统计和导出采用同一截止规则',t=>{
  let time='18:59:59';
  t.mock.method(Date,'now',()=>Date.parse('2028-02-29T'+time+'+08:00'));
  const {s,user,create,task,submit,out}=fixture(t);
  const due=today();
  for(const value of [today(-1),'2028-02-30','2028-13-01','2028-03-01T27:00',null,'',[]])
    assert.throws(()=>create({due:value}),e=>e.status===400);
  assert.throws(()=>create({due,reviewDue:due+'T18:59'}),/验收时间/);
  const id=create({due:due+'T11:10',reviewDue:due+'T20:15'});
  assert.equal(task(id).due,due);
  assert.equal(task(id).originalDue,due);
  assert.equal(task(id).reviewDue,due+'T20:15');
  const totals=()=>companyContext(s,'逾期',user(2))[0].facts.totals;
  const ledger=()=>taskLedger(s,user(2),{text:'今天到期的任务',now:stamp().slice(0,16)}).artifact;
  assert.equal(totals().overdue,0);
  assert.equal(ledger().rows[0][5],due);
  assert.doesNotMatch(ledger().rows[0][6],/逾期/);
  time='19:00:00';
  assert.equal(totals().overdue,1);
  assert.match(ledger().rows[0][6],/逾期/);
  assert.throws(()=>create({due}),/截止日期/);
  assert.throws(()=>create({due:due+'T23:59',workflowDue:due+'T23:59'}),/截止日期/);
  assert.equal(task(create({due:today(1)})).due,'2028-03-01');
  submit(id);
  assert.equal(JSON.parse(s.get('SELECT snapshot FROM submissions WHERE event=?',out(id).id).snapshot).due,due);
  assert.equal(totals().overdue,0);
});

function oldExtension(s,id){
  const event=s.event(id,1,'extension','补充资料');
  const request=s.insert("INSERT INTO requests(task,event,applicant,kind,proposed) VALUES(?,?,1,'extension',?)",id,event,today(2));
  return s.get('SELECT * FROM requests WHERE id=?',request);
}

test('延期只记进展，历史申请不可处理，不改截止、验收时间或阻止交付',t=>{
  const {go,create,task,view,s,spec,submit,accept}=fixture(t);
  const id=create({reviewDue:today(2)+'T12:00'});
  const pending=oldExtension(s,id);
  const before=task(id),events=view(1).events;
  for(const [user,action] of [[1,'extension'],[1,'withdraw'],[2,'resolve'],[2,'reject']])
    assert.throws(()=>go(user,action,{task:id,request:pending.id,body:'补充',proposed:today(3)}),/更新进展/);
  assert.throws(()=>go(2,'edit',{...spec,task:id,version:before.version,due:today(3)}),/不能直接修改/);
  assert.deepEqual(view(1).events,events);
  assert.deepEqual(task(id),before);
  const body='仓库停电，预计延期 2 天。';
  go(1,'progress',{task:id,body});
  assert.equal(view(2).events[0].kind,'progress');
  assert.equal(view(2).events[0].body,body);
  assert.deepEqual(view(2).requests,[]);
  assert.deepEqual(view(1).requests,[]);
  submit(id);accept(id);
  assert.equal(task(id).status,'done');
  for(const key of ['due','originalDue','reviewDue'])assert.equal(task(id)[key],before[key]);
  assert.deepEqual(s.get('SELECT * FROM requests WHERE id=?',pending.id),pending);
});

test('进展和交付都能只上传文件，仍遵守必交附件约定',t=>{
  const {go,create,view,submit,out}=fixture(t);
  const id=create({fileRequired:true});
  go(1,'progress',{task:id},[{filename:'现场.jpg',bytes:4,key:'initial'}]);
  assert.equal(view(1).events[0].body,'已添加进展附件');
  assert.throws(()=>submit(id),/约定的成果文件/);
  submit(id,{body:''},[{filename:'结果.pdf',bytes:8,key:'final'}]);
  assert.equal(out(id).body,'已提交成果附件');
  assert.equal(view(2).files.length,2);
});

test('无验收人时提交即完成，保留交付约束、文件和可采用版本，不生成验收通过记录',t=>{
  const {s,go,create,task,submit,out,view,user,spec}=fixture(t);
  const {reviewer,mode,...data}=spec;
  const id=go(1,'create',{...data,helpers:[3],goals:[1],fileRequired:true}).task;
  const before=task(id);
  assert.equal(before.status,'doing');
  assert.equal(before.mode,'none');
  assert.equal(before.reviewer,null);
  const dst=create({title:'使用核对结果',reviewer:null,reviewDue:today(2)+'T12:00'});
  assert.equal(task(dst).mode,'none');
  assert.equal(task(dst).reviewDue,null);
  go(2,'link',{task:dst,kind:'before',other:id});
  go(3,'progress',{task:id,body:'清点完毕'});
  assert.equal(task(id).status,'doing');
  assert.throws(()=>go(3,'output',{task:id,version:task(id).version,body:'替交'}),/负责人/);
  assert.throws(()=>submit(id),/成果文件/);
  assert.throws(()=>submit(dst),/请先采用/);
  submit(id,{body:''},[{filename:'核对结果.txt',bytes:9,key:'final-direct'}]);
  const done=task(id),event=out(id),v=view(1);
  assert.equal(done.status,'done');
  assert.ok(done.submitted&&done.finished);
  assert.equal(event.target,null);
  assert.equal(v.goals[0].done,1);
  assert.equal(v.files[0].event,event.id);
  assert.equal(v.submissions[0].mode,'none');
  assert.equal(v.submissions[0].reviewer,null);
  assert.deepEqual(v.events.filter(e=>e.task===id&&e.source===event.id).map(e=>e.kind),['complete']);
  assert(!v.events.some(e=>e.kind==='accept'));
  assert.throws(()=>go(2,'accept',{task:id,source:event.id}));
  assert.throws(()=>submit(id));
  go(1,'adopt',{task:dst,source:event.id});
  assert.throws(()=>submit(dst,{body:'',onsite:true}),/成果说明/);
  submit(dst);
  assert.equal(task(dst).status,'done');
  assert.deepEqual(view(1).submissions.find(r=>r.event===out(dst).id).sources,[event.id]);
  assert.ok(saveKnowledge(s,user(1),{asUser:1,confirmed:true,title:'核对方式',body:'逐一复核',output:event.id}).id);
});

test('勾选须指定验收人，当前负责人和其他管理员均可调整验收方式',t=>{
  const {go,task,create,spec,view,submit,out}=fixture(t);
  assert.throws(()=>create({needsReview:true,reviewer:null,mode:'assigned'}),/验收人/);
  assert.throws(()=>create({needsReview:true,reviewer:null,mode:'publisher'}),/验收人/);
  assert.throws(()=>create({mode:'none',reviewer:2}),/验收人/);
  assert.throws(()=>create({mode:'assigned',reviewer:88}),/有效成员/);
  const id=create({mode:'none',reviewer:null});
  const review={...spec,mode:'assigned',reviewer:3,needsReview:true,reviewDue:today(2)+'T12:00'};
  go(2,'edit',{...review,task:id,version:1});
  assert.equal(task(id).reviewer,3);
  assert.throws(()=>submit(id,{version:1}),e=>e.status===409);
  const clear={...spec,mode:'none',reviewer:null,needsReview:false,task:id,version:2};
  assert.throws(()=>go(3,'edit',clear),{status:403});
  const second=create();
  go(4,'edit',{...clear,task:second,version:1});
  assert.equal(task(second).mode,'none');
  const {reviewer,mode,...unchanged}=spec;
  go(2,'edit',{...unchanged,task:id,version:2,title:'标题调整'});
  assert.equal(task(id).reviewer,3);
  assert.equal(task(id).reviewDue,review.reviewDue);
  submit(id,{mode:'none',reviewer:null});
  assert.equal(task(id).status,'review');
  assert.equal(out(id).target,3);
  assert.throws(()=>go(2,'accept',{task:id,source:out(id).id}));
  go(3,'return',{task:id,source:out(id).id,body:'请重新核对'});
  assert.equal(task(id).status,'doing');
  go(1,'edit',{...clear,version:task(id).version});
  assert.equal(task(id).reviewDue,null);
  assert.match(view(1).events[0].body,/无需验收/);
  submit(id);
  assert.equal(task(id).status,'done');
  assert.deepEqual(view(1).submissions.map(r=>r.reviewer),[3,null]);
});

test('待验收成果可交接给另一位同事，保留交付快照并按当前验收人授权',t=>{
  const {s,go,task,create,submit,out,view}=fixture(t);
  s.run("INSERT INTO people(id,name,login,team,password) VALUES(5,'成员5','u5','组','')");
  const id=create({reviewer:3,mode:'assigned',fileRequired:true,visibility:{mode:'related'}});
  submit(id,{restricted:true},[{filename:'交付清单.txt',bytes:42,key:'handoff-file'}]);
  const before=task(id),original=out(id),snapshot=view(1).submissions[0];
  const transfer={task:id,previous:3,version:before.version,reviewer:5,confirmed:true};
  for(const change of [{version:1},{previous:4},{reviewer:1},{reviewer:3},{reviewer:8},{confirmed:false}]){
    assert.throws(()=>go(4,'handoffReviewer',{...transfer,...change}));
  }
  assert.throws(()=>go(1,'handoffReviewer',{...transfer,reviewer:1}),e=>e.status===403);
  assert.throws(()=>go(3,'handoffReviewer',transfer),e=>e.status===403);
  assert.equal(view(5).tasks.length,0);
  go(1,'handoffReviewer',transfer);
  assert.throws(()=>go(4,'handoffReviewer',transfer),e=>e.status===409);
  assert.equal(task(id).reviewer,5);
  assert.equal(task(id).status,'review');
  assert.equal(task(id).submitted,before.submitted);
  assert.deepEqual(out(id),original);
  assert.deepEqual(view(5).submissions[0],snapshot);
  assert.equal(view(5).files[0].event,original.id);
  assert.equal(view(3).tasks.length,0);
  assert(view(5).events.some(e=>e.kind==='reviewHandoff'&&e.source===original.id&&e.target===5));
  const decision={task:id,source:original.id,body:'补齐签字'};
  assert.throws(()=>go(3,'accept',decision));
  assert.throws(()=>go(3,'return',decision));
  go(5,'return',decision);
  submit(id,{},[{filename:'更新清单.txt',bytes:12,key:'handoff-followup'}]);
  assert.throws(()=>go(5,'accept',decision),e=>e.status===409);
  go(5,'accept',{task:id,source:out(id).id});
  assert.equal(task(id).status,'done');
  assert.throws(()=>go(4,'handoffReviewer',{...transfer,version:task(id).version,previous:5,reviewer:3}));
});

test('已完成清单包含两种流程，已验收清单只包含实际验收的任务',t=>{
  const {s,user,create,submit,accept}=fixture(t);
  const direct=create({reviewer:''}),reviewed=create();
  submit(direct);submit(reviewed);accept(reviewed);
  const ids=text=>taskLedger(s,user(2),{text,now:stamp()}).artifact.rows.map(r=>r[0]);
  assert.deepEqual(ids('导出已完成任务，不含已废弃'),[direct,reviewed]);
  assert.deepEqual(ids('导出已验收任务'),[reviewed]);
  assert.deepEqual(ids('导出无需验收的任务'),[direct]);
});

test('优先级是唯一的等级输入，调整时同步影响并只写一条变更',t=>{
  const {create,task,go,spec,view}=fixture(t);
  const id=create({risk:'high'});
  assert.equal(task(id).risk,'normal');
  go(4,'edit',{...spec,task:id,version:1,priority:'1',risk:'low'});
  assert.equal(task(id).risk,'high');
  assert.equal(view(1).events.find(e=>e.task===id&&e.kind==='edit').body,'优先级从「常规」改为「紧急」');
  const {title,brief}=spec;
  go(4,'editBasics',{task:id,version:2,title,brief,priority:3});
  assert.deepEqual([task(id).priority,task(id).risk,task(id).mode],[3,'low','publisher']);
  assert.throws(()=>go(4,'editBasics',{task:id,version:3,title,brief,priority:2,risk:'low'}),/仅可修改/);
  assert.throws(()=>create({priority:0}),/优先级/);
});

test('只改文字会保留旧任务影响和既有自验，换人或改优先级时重新核对',t=>{
  const {s,create,task,go,spec,submit}=fixture(t);
  const parent=create({priority:1});
  s.run("UPDATE agreements SET risk='low' WHERE task=?",parent);
  go(2,'edit',{...spec,task:parent,version:1,priority:1,title:'新标题'});
  assert.equal(task(parent).risk,'low');
  go(2,'edit',{...spec,task:parent,version:2});
  assert.equal(task(parent).risk,'normal');
  const id=create({parent,mode:'self',priority:3,grant:true});
  s.run('UPDATE tasks SET priority=2 WHERE id=?',id);
  const edit={...spec,task:id,version:1,mode:'self',grant:true,title:'旧自验任务'};
  assert.throws(()=>go(2,'edit',{...edit,owner:3}),/优先级/);
  assert.throws(()=>go(2,'edit',{...edit,priority:1,risk:'low'}),/优先级/);
  go(2,'edit',edit);
  assert.equal(task(id).risk,'low');
  submit(id,{checked:spec.criteria.split('\n')});
  assert.equal(task(id).status,'done');
});

test('本人验收必须有发布人明确授权、低风险、上级和完整清单，换人后原授权失效',t=>{
  const {go,task,spec,create,submit,view}=fixture(t);
  const parent=create(),self={parent,mode:'self',priority:3,grant:true};
  for(const invalid of [{grant:false},{risk:'normal'},{priority:2},{priority:1,risk:'low'},{parent:null},{owner:2}])assert.throws(()=>create({...self,...invalid}));
  assert.throws(()=>go(1,'create',{...spec,...self}));
  const id=create(self),checked=spec.criteria.split('\n');
  assert.throws(()=>go(4,'editBasics',{task:id,version:1,title:spec.title,brief:spec.brief,priority:1}),/自验/);
  assert.equal(task(id).priority,3);
  assert.throws(()=>submit(id,{checked:checked.slice(0,1)}));
  assert.throws(()=>submit(id,{checked:['任意','描述']}));
  assert.throws(()=>go(4,'unlink',{task:id,other:parent,kind:'part'}));
  assert.throws(()=>go(2,'unlink',{task:id,other:parent,kind:'part'}));
  go(2,'edit',{...spec,...self,task:id,owner:3,version:1});
  assert.throws(()=>submit(id,{checked}));
  go(3,'output',{task:id,checked,version:2});
  assert.equal(task(id).status,'done');
  assert.equal(task(parent).status,'doing');
  assert.equal(view(1).submissions[0].owner,3);
  assert.equal(view(3).events.find(e=>e.kind==='accept').target,3);
  assert.deepEqual(view(1).submissions[0].checked,checked);
  assert.throws(()=>go(3,'output',{task:id,checked,version:2}));
});

test('负责人可改他人派发的自验任务，不能借编辑把原授权用于新清单或其他负责人',t=>{
  const {go,task,spec,create}=fixture(t);
  const id=create({parent:create(),mode:'self',priority:3,grant:true});
  const edit={...spec,task:id,version:1,reviewer:1,mode:'self',priority:3,title:'修改标题'};
  for(const actor of [1,4]){
    for(const extra of [{criteria:'换清单'},{fileRequired:true},{priority:2},{owner:3,reviewer:3}]){
      assert.throws(()=>go(actor,'edit',{...edit,...extra,grant:true}),{status:403});
    }
  }
  go(1,'edit',edit);
  assert.equal(task(id).title,edit.title);
  assert.equal(task(id).grantedBy,2);
  go(1,'edit',{...edit,mode:'assigned',reviewer:3,version:2,criteria:'换清单'});
  assert.equal(task(id).grantedBy,null);
  assert.equal(task(id).criteria,'换清单');
});

test('亲审限制、文件约定、退回改版、计时和旧版重复审核',t=>{
  const {go,task,create,submit,spec,out,accept,view}=fixture(t);
  const id=create({fileRequired:true});
  assert.throws(()=>go(3,'edit',{...spec,mode:'assigned',reviewer:4,fileRequired:false,version:1,task:id}),{status:403});
  assert.throws(()=>submit(id,{onsite:true}));
  const file=[{filename:'清单.pdf',bytes:15,key:'v1'}];
  submit(id,{body:'',restricted:true},file);
  assert.equal(task(id).finished,null);
  assert.equal(view(3).files.length,0);
  const old=out(id).id;
  for(const who of [1,3,4])assert.throws(()=>go(who,'accept',{task:id,source:old}));
  assert.throws(()=>go(2,'edit',{...spec,task:id,version:task(id).version}));
  go(2,'return',{task:id,source:old,body:'补充规格'});
  assert.throws(()=>submit(id,{version:1},file));
  submit(id,{},[{...file[0],key:'v2'}]);
  assert.throws(()=>go(2,'accept',{task:id,source:old}));
  accept(id);
  assert(task(id).finished>=task(id).submitted);
  assert.equal(view(1).events.find(e=>e.kind==='accept').source,out(id).id);
  assert.equal(view(1).submissions.length,2);
});

test('同一个任务挂两个上级和目标，可双向参考，阻止混合依赖环，验收后按版本引用两次',t=>{
  const {s,go,task,create,submit,accept,out,view}=fixture(t);
  const a=create(),b=create(),c=create({parents:[a,b],goals:[1,2]});
  assert.deepEqual(task(c).parents,[a,b]);assert.deepEqual(task(c).goals,[1,2]);
  assert.throws(()=>submit(a));
  assert.throws(()=>go(2,'link',{task:c,other:b,kind:'before'}),/循环/);
  go(2,'link',{task:c,other:a,kind:'related'});
  go(2,'link',{task:a,other:c,kind:'related'});
  go(2,'link',{task:a,other:c,kind:'before'});
  submit(c);
  assert.throws(()=>go(1,'adopt',{task:a,source:out(c).id}));
  accept(c);assert.throws(()=>submit(a),/必需输入/);
  assert.throws(()=>go(2,'adopt',{task:a,source:out(c).id}));
  for(const dest of [a,b])go(1,'adopt',{task:dest,source:out(c).id});
  assert.throws(()=>go(1,'adopt',{task:a,source:out(c).id}));
  submit(a);
  assert.equal(view(1).events.filter(e=>e.kind==='adopt'&&e.source===out(c).id&&e.target===1).length,2);
  assert.equal(view(3).adoptions.length,2);
  assert.deepEqual(view(3).submissions.find(x=>x.event===out(a).id).sources,[out(c).id]);
  assert.equal(s.get("SELECT count(*) n FROM tasks WHERE status='done'").n,1);
});

test('个人排序、计划和进展不改期限，历史求助和延期不计入待办或导出',t=>{
  const {go,task,create,submit,spec,view,s,user}=fixture(t);
  const a=create(),b=create();
  go(1,'plan',{task:a,day:today(3)});go(1,'order',{tasks:[b,a]});
  assert.equal(view(2).plans.length,0);
  assert.equal(view(1).plans.find(r=>r.task===a).position,1);
  assert.equal(task(a).due,spec.due);
  assert.throws(()=>go(4,'plan',{task:a,day:today()}));
  const old=s.event(a,1,'help','请确认物料');
  const legacy=s.insert("INSERT INTO requests(task,event,applicant,kind) VALUES(?,?,1,'help')",a,old);
  go(1,'progress',{task:a,body:'还缺一批物料，需要同事一起复核。'});
  const context=()=>companyContext(s,'有哪些卡点',user(2));
  const ledger=()=>taskLedger(s,user(2),{text:'公司任务清单',now:stamp()}).artifact.rows.find(r=>r[0]===a);
  oldExtension(s,a);
  assert(!('waiting' in context()[0].facts.totals));
  assert(!('waiting' in context().find(r=>r.kind==='task'&&r.id===a).facts));
  assert.equal(ledger()[6],'—');
  assert.equal(view(1).requests.length,0);
  assert.equal(task(a).due,spec.due);
  assert.throws(()=>go(2,'resolve',{task:a,request:legacy,body:'误点旧申请'}),/更新进展/);
  submit(a);
});

test('会议预览不写入，按来源去重，更新保留旧值，补录不触发验收，批量发布可回滚且不带出备注',t=>{
  const {s,go,user,spec,view}=fixture(t);
  const row={sheet:'表1',team:'仓库',title:'任务A',row:3,cells:{D:'内部详情'},pictures:[],status:'进行中',flags:[]};
  const book={sheets:[],pictures:[],rows:[row,{...row,title:'任务B',row:4},{...row,title:'任务C',row:5,flags:['隐藏'],status:'已完成'}]};
  const load=(k,confirm=false)=>s.tx(()=>{
    const input=[s,user(2),book,'来源.xlsx',Buffer.from(k)];
    const preview=prepareImport(...input);
    return confirm?prepareImport(...input,preview.hash):preview;
  });
  const list=()=>meetingState(s,user(2)).meetings;
  assert.equal(load('原始').counts.fresh,3);assert.deepEqual(list(),[]);
  load('原始',true);assert.equal(load('原始',true).counts.same,3);
  assert.equal(list().length,3);
  assert.throws(()=>meetingState(s,user(1)));
  row.cells={D:'新详情'};
  assert.equal(load('第二版',true).counts.revision,1);
  assert.equal(list()[0].versions.length,2);
  assert.equal(list()[0].versions[1].record.cells.D,'内部详情');
  go(2,'meetingRevise',{meeting:1,version:list()[0].versions[0].id,title:'修订标题',team:'仓库',originalStatus:'进行中',reason:'核实标题'});
  load('另存表格',true);
  assert.equal(list()[0].versions[0].record.title,'修订标题');
  assert.equal(list()[0].versions.length,3);
  const note={meeting:1,happened:stamp().slice(0,16),kind:'result',body:'补录附件'};
  assert.throws(()=>go(1,'meetingNote',note));
  go(2,'meetingNote',note,[],[{name:'内部.txt',bytes:Buffer.from('test')}]);
  assert.equal(list()[0].notes.length,1);
  assert.deepEqual(view(1).events,[]);
  const plan={...spec,items:[1,3],versions:Object.fromEntries(list().map(m=>[m.id,m.versions[0].id]))};
  assert.throws(()=>go(2,'meetingPublish',plan));
  assert.equal(list()[0].task,null);assert.equal(view(1).tasks.length,0);
  plan.items=[1,2];
  assert.throws(()=>go(1,'meetingPublish',plan));
  assert.equal(go(2,'meetingPublish',plan).created,2);
  assert.equal(view(1).tasks.length,2);
  assert(view(1).tasks.every(t=>t.due===spec.due&&t.originalDue===spec.due));
  assert(!/新详情|内部详情|补录附件/.test(JSON.stringify(view(1))));
  assert.throws(()=>go(2,'meetingPublish',plan));
  const first=list()[0].task;
  go(2,'delete',{task:first,version:1,confirmed:true});
  assert.equal(list()[0].task,first);
  assert.equal(view(1).tasks.length,1);
  assert.throws(()=>go(2,'meetingPublish',{...plan,items:[1]}));
  go(2,'restore',{task:first,version:view(2).trash[0].version});
  assert.equal(list()[0].task,first);
  assert.equal(view(1).tasks.find(t=>t.id===first).status,'doing');
  const followup=go(2,'meetingPublish',{...plan,items:[3],reviewer:null,needsReview:false}).task;
  assert.equal(view(1).tasks.find(t=>t.id===followup).reviewer,null);
  go(1,'output',{task:followup,version:1,body:'后续资料已补齐'});
  assert.equal(view(1).tasks.find(t=>t.id===followup).status,'done');
});

test('管理员可删除会议事项，原文件与已派发任务保留，重导跳过已删除记录',t=>{
  const {s,go,user,spec,view}=fixture(t);
  const row={sheet:'表1',team:'仓库',title:'核对样品',row:3,cells:{D:'原始说明'},pictures:[],status:'进行中',flags:[]};
  const load=(source,record)=>s.tx(()=>{
    const input=[s,user(2),{sheets:[],pictures:[],rows:[record]},'来源.xlsx',Buffer.from(source)];
    return prepareImport(...input,prepareImport(...input).hash);
  });
  const minutes=()=>meetingState(s,user(2));
  const original=load('原文件',row);
  const [{id,versions}]=minutes().meetings;
  const pending=go(2,'meetingNew',{title:'临时事项',team:'仓库'}).meeting;
  const publish={...spec,items:[id],versions:{[id]:versions[0].id}};
  const note={meeting:id,happened:stamp().slice(0,16),kind:'event',body:'现场补记'};
  go(2,'meetingNote',note,[],[{name:'现场记录.txt',bytes:Buffer.from('说明')}]);
  const linked=go(2,'meetingPublish',publish).task;
  const priorTask=view(1).tasks.find(task=>task.id===linked);
  const deletion={meeting:id,version:versions[0].id,confirmed:true};
  assert.throws(()=>go(1,'meetingDelete',deletion),e=>e.status===403);
  assert.throws(()=>go(2,'meetingDelete',{...deletion,confirmed:false}),e=>e.status===400);
  assert.throws(()=>go(2,'meetingDelete',{...deletion,version:0}),e=>e.status===409);
  assert.equal(minutes().meetings.length,2);

  go(2,'meetingDelete',deletion);
  assert.deepEqual(minutes().meetings.map(item=>item.id),[pending]);
  assert.deepEqual(minutes().meetingFiles,[]);
  assert.equal(minutes().batches[0].id,original.batch);
  assert.equal(s.get('SELECT actor FROM meeting_deletions WHERE item=?',id).actor,2);
  assert.equal(s.get('SELECT task FROM meeting_items WHERE id=?',id).task,linked);
  assert.deepEqual(view(1).tasks.find(task=>task.id===linked),priorTask);
  assert.throws(()=>go(2,'meetingDelete',deletion),e=>e.status===409);
  assert.throws(()=>go(2,'meetingNote',note),e=>e.status===409);
  assert.throws(()=>go(2,'meetingRevise',deletion),e=>e.status===409);
  assert.throws(()=>go(2,'meetingPublish',publish),e=>e.status===409);
  const reimport=load('更新文件',{...row,cells:{D:'更新说明'}});
  assert.deepEqual(reimport.counts,{fresh:0,revision:0,same:0,deleted:1});
  assert.equal(s.get('SELECT count(*) n FROM meeting_versions WHERE item=?',id).n,1);
  assert.deepEqual(minutes().meetings.map(item=>item.id),[pending]);

  go(2,'meetingDelete',{meeting:pending,version:minutes().meetings[0].versions[0].id,confirmed:true});
  assert.deepEqual(minutes().meetings,[]);
});

test('负责人和管理员对送审和完成任务只改基本信息，不能更改原约定、归属和交付快照',t=>{
  const {s,go,task,create,submit,accept,out,view,spec}=fixture(t);
  const id=create({helpers:[3],goals:[1]}),before=task(id);
  submit(id);
  const proof=out(id),snapshot=view(1).submissions[0];
  const edit=(p={},user=4)=>go(user,'editBasics',{task:id,version:task(id).version,title:'校对新样品清单',brief:'供采购核对',priority:1,...p});
  assert.throws(()=>edit({},3),e=>e.status===403);
  assert.throws(()=>edit({version:before.version}),e=>e.status===409);
  for(const extra of [{title:''},{priority:9},{criteria:'替换'},{owner:3},{status:'done'},{reviewer:4},{due:'2099-01-01T00:00'}])
    assert.throws(()=>edit(extra),e=>e.status===400);
  assert.throws(()=>go(2,'edit',{...spec,task:id,version:task(id).version}));
  edit({},1);
  assert.equal(task(id).status,'review');
  assert.equal(task(id).brief,'供采购核对');
  assert.equal(task(id).priority,1);
  assert.throws(()=>go(4,'accept',{task:id,source:proof.id}));
  accept(id);
  const done=task(id);
  edit({title:'已核实的样品清单'});
  assert.equal(task(id).title,'已核实的样品清单');
  for(const key of ['status','finished','submitted','creator','owner','reviewer','due','criteria','deliverable','helpers','goals'])
    assert.deepEqual(task(id)[key],done[key],key);
  assert.deepEqual(view(1).submissions[0],snapshot);
  assert.deepEqual(out(id),proof);
  assert.deepEqual(view(1).events.filter(e=>e.kind==='edit').map(e=>e.actor),[4,1]);
  assert.equal(s.all('PRAGMA foreign_key_check').length,0);
});

test('交接后创建人和新负责人都可管理任务，仅协作或验收不能越权',t=>{
  const {go,view,task,spec,create}=fixture(t);
  const own={...spec,mode:'none',reviewer:null};
  const id=go(1,'create',own).task;
  const remove={task:id,version:task(id).version,confirmed:true};
  assert.equal(task(id).canDelete,true);
  assert.equal(view(3).tasks[0].canDelete,false);
  assert.throws(()=>go(1,'delete',{...remove,confirmed:false}),{status:400});
  assert.throws(()=>go(1,'delete',{...remove,version:0}),{status:409});
  assert.throws(()=>go(1,'editBasics',remove),{status:400});
  go(1,'edit',{...own,...remove,owner:3});
  assert(task(id).canEdit&&task(id).canSetVisibility&&task(id).canDelete);
  assert.throws(()=>go(1,'delete',remove),{status:409});
  const assigned=create(),helper=create({owner:3,helpers:[1]}),review=create({owner:3,mode:'assigned',reviewer:1});
  for(const [user,target] of [[1,helper],[1,review]]){
    const row=view(user).tasks.find(t=>t.id===target);
    assert(!row.canEdit&&!row.canSetVisibility&&!row.canDelete);
    assert.throws(()=>go(user,'editBasics',{task:target,version:row.version,title:'改标题',priority:2,brief:'新目标'}),{status:403});
    assert.throws(()=>go(user,'link',{task:target,kind:'related',other:assigned}),{status:403});
    assert.throws(()=>go(user,'delete',{task:target,version:row.version,confirmed:true,
      creator:user,owner:user,canDelete:true,manager:true}),{status:403});
  }
  assert.equal(view(2).trash.length,0);
  for(const [user,target] of [[3,id],[1,assigned]]){
    const row=view(user).tasks.find(t=>t.id===target);
    assert(row.canEdit&&row.canSetVisibility&&row.canDelete);
    go(user,'edit',{...own,owner:user,task:target,version:row.version,brief:'核对目标'});
    assert.equal(task(target).creator,row.creator);
    assert.throws(()=>go(user,'delete',{task:target,version:row.version,confirmed:true}),{status:409});
    go(user,'delete',{task:target,version:row.version+1,confirmed:true});
    assert(!task(target));
  }
  assert.equal(view(2).trash.length,2);
});

test('创建人可持续维护派给同事的任务，不能代交或代验，归档后保留交付记录',t=>{
  const {go,spec,view,out,task}=fixture(t);
  for(const status of ['doing','review','done']){
    const data={...spec,owner:3,mode:'assigned',visibility:{mode:'related'}};
    const id=go(1,'create',data).task,first=task(id);
    assert.equal(first.creator,1);
    assert.equal(first.owner,3);
    assert.throws(()=>go(1,'output',{task:id,body:'代交',version:1}),{status:403});
    go(1,'edit',{...data,task:id,title:'已核对',version:1,criteria:'核对颜色'});
    assert.equal(task(id).criteria,'核对颜色');
    if(status!=='doing'){
      go(3,'output',{task:id,version:2,body:'核对完成'});
      const source=out(id).id;
      assert.throws(()=>go(1,'accept',{task:id,source}),{status:403});
      if(status==='done')go(2,'accept',{task:id,source});
      go(1,'editBasics',{task:id,version:task(id).version,title:'补充标题',priority:2,brief:'核对目标'});
      assert.equal(task(id).title,'补充标题');
      assert.equal(out(id).body,'核对完成');
    }
    const row=task(id);
    assert.equal(row.status,status);
    assert(row.canEdit&&row.canDelete&&row.canSetVisibility);
    const owner=view(3).tasks.find(t=>t.id===id);
    assert(owner.canDelete&&owner.canEdit&&owner.canSetVisibility);
    go(1,'delete',{task:id,confirmed:true,version:row.version});
    assert(!task(id)&&!view(3).tasks.some(t=>t.id===id));
    assert.equal(view(2).trash.find(t=>t.id===id).actor,1);
    assert.throws(()=>go(1,'restore',{task:id,version:row.version+1}),{status:403});
  }
});

test('拆分和关联时按创建人、当前负责人或管理员核对涉及的上下级任务',t=>{
  const {go,spec,task,create}=fixture(t);
  const data={...spec,owner:3,mode:'none',reviewer:null};
  const parent=go(1,'create',data).task,child=go(1,'create',{...data,parent}).task;
  assert.deepEqual(task(child).parents,[parent]);
  assert.throws(()=>go(1,'link',{task:child,kind:'part',other:create({owner:3})}),{status:403});
  go(1,'unlink',{task:child,kind:'part',other:parent});
  assert.deepEqual(task(child).parents,[]);
});

test('个人删除保留原状态和操作人，只有管理员可查看已废弃列表并恢复',t=>{
  const {go,view,task,spec,submit,accept}=fixture(t);
  const id=go(1,'create',{...spec,mode:'assigned',helpers:[3],goals:[1]}).task;
  for(const status of ['doing','review','done']){
    if(status==='review')submit(id);
    if(status==='done')accept(id);
    const before=task(id);
    assert.equal(before.status,status);
    assert.equal(before.canDelete,true);
    const remove={task:id,version:before.version,confirmed:true};
    assert.deepEqual(go(1,'delete',remove),{deleted:id});
    assert.throws(()=>go(1,'delete',remove),{status:409});
    for(const user of [1,3]){
      const current=view(user);
      assert.equal(current.tasks.length,0);
      assert.equal(current.goals[0].total,0);
      assert(!('trash' in current));
    }
    const [item]=view(2).trash;
    assert.deepEqual([item.id,item.previousStatus,item.actor],[id,status,1]);
    const restore={task:id,version:item.version};
    assert.throws(()=>go(1,'restore',restore),{status:403});
    go(2,'restore',restore);
    assert.equal(task(id).status,status);
    assert.deepEqual(view(1).events.slice(0,2).map(e=>[e.kind,e.actor]),[['restore',2],['delete',1]]);
  }
});

test('删除必须确认并核对权限和版本，历史查询、待办、附件、统计与导出一起移除，恢复后可继续',t=>{
  const {s,go,task,user,view,spec,create}=fixture(t);
  const id=create({title:'旧样品复核',helpers:[3],goals:[1]});
  const other=create({title:'保留任务'});
  go(1,'focus',{task:id,on:true});
  go(1,'progress',{task:id,body:'复核中',restricted:true},[{filename:'图纸.pdf',bytes:123,key:'one'}]);
  const request=oldExtension(s,id);
  const current=task(id),p={task:id,version:current.version,confirmed:true};
  assert.throws(()=>go(3,'delete',p),e=>e.status===403);
  assert.throws(()=>go(2,'delete',{...p,confirmed:false}),/确认/);
  assert.throws(()=>go(2,'delete',{...p,version:1}),e=>e.status===409);
  assert.deepEqual(go(2,'delete',p),{deleted:id});
  for(const history of [true,false]){
    const v=state(s,user(1),true,history);
    assert.deepEqual(v.tasks.map(t=>t.id),[other]);
    assert(!('trash' in v));
    assert(!v.more&&!v.requests.length&&!v.plans.length&&!v.focus.length&&!v.files.length);
    assert(!v.events.some(e=>e.task===id));
    assert.equal(v.goals[0].total,0);
  }
  const context=companyContext(s,'全公司任务进展',user(2));
  assert(!('waiting' in context[0].facts.totals));
  assert.equal(context[0].facts.totals.total,1);
  assert(!context.some(r=>r.kind==='task'&&r.id===id));
  assert.deepEqual(taskLedger(s,user(2),{text:'公司任务清单',now:stamp()}).artifact.rows.map(r=>r[0]),[other]);
  const bin=view(2).trash;
  assert.equal(bin.length,1);
  assert.equal(bin[0].status,'discarded');
  assert.equal(s.get('SELECT status FROM tasks WHERE id=?',id).status,'discarded');
  assert.equal(bin[0].previousStatus,'doing');
  assert.deepEqual(bin[0].helpers,[3]);
  assert.equal(bin[0].actor,2);
  assert.equal(bin[0].title,current.title);
  assert(!('brief' in bin[0]));
  const restore={task:id,version:bin[0].version};
  assert.throws(()=>go(3,'restore',restore),e=>e.status===403);
  assert.throws(()=>go(2,'restore',p),e=>e.status===409);
  for(const [action,data] of [
    ['progress',{body:'无效进展'}],['comment',{body:'不能追加'}],['resolve',{request:request.id,body:'已完成'}],
    ['order',{tasks:[id]}],['edit',{...spec,version:restore.version}],['editBasics',restore],
    ['create',{...spec,parent:id}],['link',{task:other,other:id,kind:'related'}],['delete',p]
  ])assert.throws(()=>go(2,action,{task:id,...data}));
  assert.deepEqual(go(4,'restore',restore),{restored:id});
  assert.throws(()=>go(2,'restore',restore),e=>e.status===409);
  assert.throws(()=>go(2,'delete',p),e=>e.status===409);
  assert.equal(view(2).trash.length,0);
  assert.deepEqual(view(1).focus,[id]);
  assert.equal(view(1).files.length,1);
  assert.equal(view(1).goals[0].total,1);
  assert.deepEqual(view(1).requests,[]);
  assert(view(1).events.some(e=>e.id===request.event&&e.kind==='extension'));
  assert.equal(task(id).status,current.status);
  assert.deepEqual(view(1).events.slice(0,2).map(e=>[e.kind,e.actor]),[['restore',4],['delete',2]]);
  assert.throws(()=>go(2,'resolve',{task:id,request:request.id,body:'已确认'}),/更新进展/);
  assert.deepEqual(s.get('SELECT * FROM requests WHERE id=?',request.id),request);
});

test('删除上级暂停自验，删除子任务暂停依赖，恢复不会追溯改变已送审版本',t=>{
  const {go,create,task,submit,spec,accept,view}=fixture(t);
  const parent=create(),child=create({parent,mode:'self',priority:3,grant:true});
  const trash=id=>go(2,'delete',{task:id,confirmed:true,version:task(id).version});
  const restore=id=>go(2,'restore',{task:id,version:view(2).trash.find(t=>t.id===id).version});
  trash(parent);
  assert.deepEqual(task(child).parents,[]);
  assert.throws(()=>submit(child,{checked:spec.criteria.split('\n')}),/自验授权/);
  restore(parent);
  assert.deepEqual(task(child).parents,[parent]);
  assert.throws(()=>submit(parent),/子任务/);
  const version=task(parent).version;
  trash(child);
  assert.throws(()=>submit(parent,{version}),e=>e.status===409);
  submit(parent);
  restore(child);
  accept(parent);
  assert.equal(task(parent).status,'done');
  assert.equal(task(child).status,'doing');
  assert.throws(()=>submit(child,{checked:spec.criteria.split('\n')}),/自验授权/);
});

test('回收已验收的来源任务后不能再引用，恢复后重现原成果、采用记录、关联和快照',t=>{
  const {go,create,submit,accept,out,view,task,s}=fixture(t);
  const src=create({title:'尺寸记录',goals:[2]}),dst=create(),next=create();
  go(2,'link',{task:dst,other:src,kind:'before'});
  submit(src);
  accept(src);
  const source=out(src).id;
  go(1,'adopt',{task:dst,source});
  submit(dst);
  const old=view(1),snapshot=old.submissions.find(x=>x.event===out(dst).id);
  assert.deepEqual(snapshot.sources,[source]);
  go(4,'delete',{task:src,version:task(src).version,confirmed:true});
  assert.equal(view(2).adoptions.length,0);
  assert.equal(view(2).links.length,0);
  assert.equal(view(2).goals[1].done,0);
  assert(!view(1).events.some(e=>e.id===source));
  assert.throws(()=>go(1,'adopt',{task:next,source}),/已完成/);
  assert.deepEqual(view(1).submissions,[snapshot]);
  go(2,'restore',{task:src,version:view(2).trash[0].version});
  assert.deepEqual(view(1).adoptions,old.adoptions);
  assert.deepEqual(view(1).links,old.links);
  assert.deepEqual(view(1).submissions,old.submissions);
  assert.equal(view(2).goals[1].done,1);
  assert.equal(out(src).id,source);
  assert.equal(s.all('PRAGMA foreign_key_check').length,0);
});

test('旧库升级合并待开始，废弃任务按原状态恢复，重复启动保留版本和送审快照',t=>{
  const dir=mkdtempSync(join(tmpdir(),'station-status-'));
  let s=openStore(dir,true);
  t.after(()=>{s.db.close();rmSync(dir,{recursive:true})});
  const member={id:1,manager:0},admin={id:2,manager:1};
  const call=(me,p)=>s.tx(()=>act(s,me,p));
  const create=()=>call(admin,{action:'create',owner:1,reviewer:2,title:'旧任务',brief:'目标',criteria:'齐全',deliverable:'清单',priority:2,due:today(2)}).task;
  s.run("INSERT INTO people(id,name,login,team,password,manager) VALUES(1,'员工','a','组','',0),(2,'主管','b','组','',1)");
  const active=create(),waiting=create(),review=create(),done=create();
  for(const id of [review,done])call(member,{action:'output',task:id,version:1,body:'核实完毕'});
  const source=id=>s.get("SELECT id FROM events WHERE task=? AND kind='output'",id).id;
  call(admin,{action:'accept',task:done,source:source(done)});
  const snapshots=s.all('SELECT * FROM submissions');
  // Simulate the old v6 representation: the workflow state stayed on each
  // task and deletion was only a row in task_trash.
  s.db.exec(`ALTER TABLE task_trash DROP COLUMN previousStatus;
    DROP VIEW live_tasks;
    CREATE VIEW live_tasks AS SELECT * FROM tasks WHERE id NOT IN (SELECT task FROM task_trash);
    UPDATE tasks SET status='todo' WHERE status='doing';
    PRAGMA user_version=6;`);
  for(const id of [waiting,review,done])s.run('INSERT INTO task_trash VALUES(?,?,?)',id,2,stamp());
  const events=s.all('SELECT * FROM events');
  for(let i=0;i<2;i++){
    s.db.close();s=openStore(dir,true);
    assert.equal(s.get('PRAGMA user_version').user_version,10);
    const v=state(s,admin,true,true);
    assert.deepEqual(v.tasks.map(t=>[t.id,t.status,t.version]),[[active,'doing',1]]);
    assert.deepEqual(v.trash.sort((a,b)=>a.id-b.id).map(t=>[t.status,t.previousStatus]),
      [['discarded','doing'],['discarded','review'],['discarded','done']]);
    assert.deepEqual(s.all('SELECT * FROM events'),events);
    assert.deepEqual(s.all('SELECT * FROM submissions'),snapshots);
  }
  for(const item of state(s,admin,true).trash)call(admin,{action:'restore',task:item.id,version:item.version});
  assert.deepEqual(state(s,admin,true).tasks.map(t=>t.status),['doing','doing','review','done']);
  call(admin,{action:'accept',task:review,source:source(review)});
  assert.equal(s.get('SELECT status FROM tasks WHERE id=?',review).status,'done');
  assert.equal(s.get('SELECT status FROM tasks WHERE id=?',create()).status,'doing');
  assert.deepEqual(s.all('PRAGMA foreign_key_check'),[]);
});

test('原始会议表识别、合并岗位、三张图、隐藏行和无标题资料', {skip:!process.env.MINUTES_SAMPLE},async()=>{
  const data=await readMinutes(readFileSync(process.env.MINUTES_SAMPLE));
  assert.deepEqual(data.sheets.map(s=>s.count),[106,0]);
  assert.equal(data.rows.filter(r=>r.title&&r.status==='已完成').length,43);
  assert.equal(data.rows.filter(r=>r.title&&r.status==='进行中').length,55);
  assert.equal(data.rows.filter(r=>r.flags.includes('隐藏')).length,15);
  assert.equal(data.rows.reduce((n,r)=>n+r.notes.length,0),59);
  assert.equal(new Set(data.rows.filter(r=>r.title).map(r=>r.team)).size,13);
  assert.deepEqual(data.rows.filter(r=>!r.title).map(r=>r.row),[73,74,106]);
  assert.deepEqual(data.pictures.map(r=>r.cell).sort(),['C73','G65','G66']);
});

test('旧数据迁移保留关联，旧本人确认不会被误授权，重复打开不重新建边',t=>{
  const dir=mkdtempSync(join(tmpdir(),'station-legacy-'));
  const db=new DatabaseSync(join(dir,'work.sqlite'));
  db.exec(`CREATE TABLE tasks(
    id INTEGER PRIMARY KEY,title TEXT,brief TEXT,criteria TEXT,goal INTEGER,parent INTEGER,creator INTEGER,owner INTEGER,reviewer INTEGER,
    priority INTEGER,originalDue TEXT,due TEXT,status TEXT,created TEXT,updated TEXT,submitted TEXT,finished TEXT,version INTEGER DEFAULT 1);
    CREATE TABLE people(id INTEGER PRIMARY KEY, login TEXT UNIQUE,name TEXT,team TEXT,manager INTEGER,password TEXT,active INTEGER);
    INSERT INTO people VALUES(1,'old','原执行人','小组',0,'',1),(2,'lead','原发布人','小组',1,'',1);
    CREATE TABLE goals(id INTEGER PRIMARY KEY,name TEXT,metric TEXT,owner INTEGER);
    INSERT INTO goals VALUES(1,'原目标','说明',2);
    INSERT INTO tasks(id,title,criteria,goal,parent,creator,owner,reviewer,status) VALUES
      (1,'旧任务','旧要求',1,null,2,1,2,'todo'),(2,'旧子任务','子要求',1,1,2,1,1,'todo');
    PRAGMA user_version=3;`);
  db.close();
  const first=openStore(dir);
  assert.deepEqual(first.all('SELECT status FROM tasks ORDER BY id').map(t=>t.status),['doing','doing']);
  assert.equal(first.get('SELECT mode FROM agreements WHERE task=1').mode,'publisher');
  assert.equal(first.get('SELECT mode FROM agreements WHERE task=2').mode,'unconfirmed');
  assert.throws(()=>first.tx(()=>act(first,{id:1},{action:'output',task:2,version:1,body:'旧内容'})),/自验授权/);
  first.db.close();
  const second=openStore(dir);
  t.after(()=>{second.db.close();rmSync(dir,{recursive:true})});
  assert.equal(second.get('SELECT count(*) n FROM task_goals').n,2);
  assert.equal(second.get("SELECT count(*) n FROM links WHERE src=2 AND dst=1 AND kind='part'").n,1);
  assert.equal(second.all('PRAGMA foreign_key_check').length,0);
});

test('经营目标仅管理员可维护，检查负责人、内容及并发修改',t=>{
  const {s,go,view}=fixture(t);
  const fields={name:' 交付准时率 ',metric:' 按时签收 ',owner:'1'};
  assert.throws(()=>go(1,'goal',fields),{status:403});
  assert.throws(()=>go(2,'goal',{...fields,owner:99}),{status:400});
  assert.throws(()=>go(2,'goal',{...fields,name:' '}),{status:400});
  assert.throws(()=>go(2,'goal',{...fields,metric:'甲'.repeat(501)}),{status:400});
  const {goal}=go(2,'goal',fields);
  const current=id=>view(id).goals.find(g=>g.id===goal);
  const previous=current(2);
  assert.equal(previous.name,'交付准时率');
  assert.equal(previous.owner,1);
  assert.equal(current(1).metric,'按时签收');
  assert(!Object.hasOwn(current(1),'linked'));
  const edit={goal,previous,...fields,name:'提高交付准时率',owner:2};
  assert.throws(()=>go(1,'editGoal',edit),{status:403});
  assert.throws(()=>go(1,'deleteGoal',{goal,previous,linked:0,confirmed:true}),{status:403});
  go(4,'editGoal',edit);
  assert.equal(current(1).owner,2);
  assert.throws(()=>go(2,'editGoal',edit),{status:409});
  assert.throws(()=>go(2,'deleteGoal',{goal,previous,linked:0,confirmed:true}),{status:409});
  assert.equal(current(2).name,'提高交付准时率');
  assert.equal(s.get('PRAGMA foreign_key_check'),undefined);
});

test('删除经营目标先核对关联数量，保留其他目标、任务、废弃记录、交付和对话，不复用旧编号',t=>{
  const {s,go,view,create,task,submit,accept}=fixture(t);
  const {goal}=go(2,'goal',{name:'完成交付',metric:'目标 A'});
  const previous=view(2).goals.find(g=>g.id===goal);
  assert.equal(previous.owner,2);
  const del={goal,previous,linked:0,confirmed:true};
  assert.throws(()=>go(2,'deleteGoal',{...del,confirmed:false}),{status:403});
  const id=create({goals:[1,goal]});
  submit(id);accept(id);
  const discarded=create({goals:[goal]});
  go(2,'delete',{task:discarded,version:task(discarded).version,confirmed:true});
  s.run('UPDATE tasks SET goal=? WHERE id=?',goal,id);
  s.run("INSERT INTO conversations(id,author,goal,kind,revision,updated) VALUES('g',1,?,'create',1,?)",goal,stamp());
  s.run("INSERT INTO conversation_turns VALUES('g',1,'{}','{}',?)",stamp());
  const events=s.all('SELECT * FROM events'),receipts=s.all('SELECT * FROM submissions');
  assert.throws(()=>go(2,'deleteGoal',del),{status:409});
  const g=view(2).goals.find(g=>g.id===goal);
  assert.equal(g.total,1);assert.equal(g.linked,2);
  go(2,'deleteGoal',{...del,linked:g.linked});
  assert(!view(2).goals.some(g=>g.id===goal));
  assert.deepEqual(task(id).goals,[1]);
  assert.equal(task(id).status,'done');
  assert.equal(view(2).trash[0].id,discarded);
  assert.deepEqual(s.all('SELECT * FROM events'),events);
  assert.deepEqual(s.all('SELECT * FROM submissions'),receipts);
  assert.equal(s.get("SELECT goal FROM conversations WHERE id='g'").goal,null);
  assert.equal(s.get("SELECT count(*) n FROM conversation_turns WHERE thread='g'").n,1);
  assert.equal(s.get('PRAGMA foreign_key_check'),undefined);
  assert.throws(()=>go(2,'deleteGoal',del),{status:409});
  const next=go(2,'goal',{name:'新计划',metric:'目标 B'}).goal;
  assert(next>goal);
  assert.throws(()=>create({goals:[goal]}),/未找到目标/);
});
