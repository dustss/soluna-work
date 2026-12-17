import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {openStore,today,stamp} from '../db.mjs';
import {act,state} from '../work.mjs';
import {companyContext} from '../knowledge.mjs';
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

test('新建任务只需合并的交付要求、指定验收人和提交截止日期，改派后按新验收人确认',t=>{
  const {go,task,spec,submit,view,out}=fixture(t);
  const {title,brief,priority,owner,due}=spec;
  const form={title,brief,priority,owner,due,reviewer:2,requirements:'  提交清单  \n\n 按型号汇总  '};
  for(const invalid of [{requirements:''},{requirements:'  '},{reviewer:owner},{reviewer:undefined},{due:''}])
    assert.throws(()=>go(2,'create',{...form,...invalid}));
  const id=go(2,'create',form).task;
  const first=task(id);
  assert.equal(first.criteria,'提交清单\n按型号汇总');
  assert.equal(first.deliverable,first.criteria);
  assert.equal(first.mode,'publisher');
  assert.equal(first.due,due);
  assert.equal(first.reviewDue,null);
  const edited={...form,task:id,version:first.version,reviewer:3,requirements:'出库清单，按型号列明数量'};
  assert.throws(()=>go(4,'edit',edited),/只有发布人/);
  go(2,'edit',edited);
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

test('北京 19 点切换可选日期，跨年、闰日和延期均按自然日计算',()=>{
  assert.equal(deadlines.earliest('2026-12-31T18:59:59'),'2026-12-31');
  assert.equal(deadlines.earliest('2026-12-31T19:00:00'),'2027-01-01');
  assert.equal(deadlines.earliest('2028-02-28T23:59:59'),'2028-02-29');
  assert.equal(deadlines.earliest('2028-02-29T00:01:00','2028-02-28'),'2028-02-29');
  assert.equal(deadlines.earliest('2028-02-28T13:20:00','2028-02-29T12:00'),'2028-03-01');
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

test('延期须晚于原截止日，审批时复核有效期及另约的验收时刻',t=>{
  let now='2027-01-01T10:00';
  t.mock.method(Date,'now',()=>Date.parse(now+'+08:00'));
  const {go,create,task,view}=fixture(t);
  const id=create({due:today(),reviewDue:today(1)+'T12:00'});
  const request=proposed=>go(1,'extension',{task:id,proposed,body:'补充资料'});
  assert.throws(()=>request(today()+'T23:59'),/原截止日期/);
  request(today(1)+'T08:30');
  const pending=view(1).requests[0];
  assert.equal(pending.proposed,today(1));
  const approve=reviewDue=>go(2,'resolve',{task:id,request:pending.id,body:'同意延期',reviewDue});
  assert.throws(()=>approve(today(1)+'T18:59'),/验收期限/);
  assert.equal(task(id).due,today());
  approve(today(1)+'T20:30');
  assert.equal(task(id).due,today(1));
  assert.equal(task(id).originalDue,today());
  assert.equal(task(id).reviewDue,today(1)+'T20:30');
  request(today(2));
  now='2027-01-03T19:00';
  assert.throws(()=>go(2,'resolve',{task:id,request:view(1).requests[0].id,body:'同意延期'}),/申请日期已过/);
  assert.equal(task(id).due,'2027-01-02');
});

test('本人验收必须有发布人明确授权、低风险、上级和完整清单，换人后原授权失效',t=>{
  const {go,task,spec,create,submit,view}=fixture(t);
  const parent=create(),self={parent,mode:'self',risk:'low',grant:true};
  for(const invalid of [{grant:false},{risk:'normal'},{parent:null},{owner:2}])assert.throws(()=>create({...self,...invalid}));
  assert.throws(()=>go(1,'create',{...spec,...self}));
  const id=create(self),checked=spec.criteria.split('\n');
  assert.throws(()=>submit(id,{checked:checked.slice(0,1)}));
  assert.throws(()=>submit(id,{checked:['任意','描述']}));
  assert.throws(()=>go(4,'unlink',{task:id,other:parent,kind:'part'}));
  assert.throws(()=>go(2,'unlink',{task:id,other:parent,kind:'part'}));
  go(2,'edit',{...spec,...self,task:id,owner:3,version:1});
  assert.throws(()=>submit(id,{checked}));
  go(3,'output',{task:id,checked,version:2});
  assert.equal(task(id).status,'done');
  assert.equal(task(parent).status,'todo');
  assert.equal(view(1).submissions[0].owner,3);
  assert.equal(view(3).events.find(e=>e.kind==='accept').target,3);
  assert.deepEqual(view(1).submissions[0].checked,checked);
  assert.throws(()=>go(3,'output',{task:id,checked,version:2}));
});

test('亲审限制、文件约定、退回改版、计时和旧版重复审核',t=>{
  const {go,task,create,submit,spec,out,accept,view}=fixture(t);
  const id=create({fileRequired:true});
  assert.throws(()=>go(4,'edit',{...spec,mode:'assigned',reviewer:4,version:1,task:id}));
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

test('个人排序、计划、求助承诺、实际到位与延期决策各自独立',t=>{
  const {go,task,create,submit,spec,view}=fixture(t);
  const a=create(),b=create();
  go(1,'plan',{task:a,day:today(3)});go(1,'order',{tasks:[b,a]});
  assert.equal(view(2).plans.length,0);
  assert.equal(view(1).plans.find(r=>r.task===a).position,1);
  assert.equal(task(a).due,spec.due);
  assert.throws(()=>go(4,'plan',{task:a,day:today()}));
  go(1,'help',{task:a,body:'请确认物料',target:3,needed:today(1)+'T10:00'});
  const request=view(1).requests[0].id;
  go(3,'commit',{task:a,request,body:'安排复核',promised:today(1)+'T09:00'});
  assert.equal(view(1).requests[0].status,'open');
  assert.throws(()=>submit(a));
  go(1,'resolve',{task:a,request,body:'已收到'});
  go(1,'extension',{task:a,proposed:today(4),body:'还需整理'});
  assert.equal(task(a).due,spec.due);
  go(2,'resolve',{task:a,request:view(1).requests[0].id,body:'同意'});
  assert.equal(task(a).originalDue,spec.due);assert.equal(task(a).due,today(4));
  assert(view(1).requests.every(r=>r.status==='resolve'));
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
});

test('管理者对送审和完成任务只改基本信息，不能更改原约定、归属和交付快照',t=>{
  const {s,go,task,create,submit,accept,out,view,spec}=fixture(t);
  const id=create({helpers:[3],goals:[1]}),before=task(id);
  submit(id);
  const proof=out(id),snapshot=view(1).submissions[0];
  const edit=(p={},user=4)=>go(user,'editBasics',{task:id,version:task(id).version,title:'校对新样品清单',brief:'供采购核对',priority:1,...p});
  assert.throws(()=>edit({},1),e=>e.status===403);
  assert.throws(()=>edit({version:before.version}),e=>e.status===409);
  for(const extra of [{title:''},{priority:9},{criteria:'替换'},{owner:3},{status:'done'},{reviewer:4},{due:'2099-01-01T00:00'}])
    assert.throws(()=>edit(extra),e=>e.status===400);
  assert.throws(()=>go(2,'edit',{...spec,task:id,version:task(id).version}));
  edit();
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
  assert.equal(view(1).events.filter(e=>e.kind==='edit'&&e.actor===4).length,2);
  assert.equal(s.all('PRAGMA foreign_key_check').length,0);
});

test('删除必须确认并核对权限和版本，历史查询、待办、附件、统计与导出一起移除，恢复后可继续',t=>{
  const {s,go,task,user,view,spec,create}=fixture(t);
  const id=create({title:'旧样品复核',helpers:[3],goals:[1]});
  const other=create({title:'保留任务'});
  go(1,'focus',{task:id,on:true});
  go(1,'progress',{task:id,body:'复核中',restricted:true},[{filename:'图纸.pdf',bytes:123,key:'one'}]);
  go(1,'help',{task:id,body:'确认数量',target:3});
  const current=task(id),p={task:id,version:current.version,confirmed:true};
  const request=view(2).requests[0];
  assert.throws(()=>go(1,'delete',p),e=>e.status===403);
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
  assert.equal(context[0].facts.totals.waiting,0);
  assert.equal(context[0].facts.totals.total,1);
  assert(!context.some(r=>r.kind==='task'&&r.id===id));
  assert.deepEqual(taskLedger(s,user(2),{text:'公司任务清单',now:stamp()}).artifact.rows.map(r=>r[0]),[other]);
  const bin=view(2).trash;
  assert.equal(bin.length,1);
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
  assert.deepEqual(view(1).requests[0],request);
  assert.equal(task(id).status,current.status);
  assert.deepEqual(view(1).events.slice(0,2).map(e=>[e.kind,e.actor]),[['restore',4],['delete',2]]);
  go(2,'resolve',{task:id,request:request.id,body:'已确认'});
  assert.equal(view(1).requests[0].status,'resolve');
});

test('删除上级暂停自验，删除子任务暂停依赖，恢复不会追溯改变已送审版本',t=>{
  const {go,create,task,submit,spec,accept,view}=fixture(t);
  const parent=create(),child=create({parent,mode:'self',risk:'low',grant:true});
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
  assert.equal(task(child).status,'todo');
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
  assert.throws(()=>go(1,'adopt',{task:next,source}),/已验收/);
  assert.deepEqual(view(1).submissions,[snapshot]);
  go(2,'restore',{task:src,version:view(2).trash[0].version});
  assert.deepEqual(view(1).adoptions,old.adoptions);
  assert.deepEqual(view(1).links,old.links);
  assert.deepEqual(view(1).submissions,old.submissions);
  assert.equal(view(2).goals[1].done,1);
  assert.equal(out(src).id,source);
  assert.equal(s.all('PRAGMA foreign_key_check').length,0);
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
