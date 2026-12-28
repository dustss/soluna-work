import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore,today} from '../db.mjs';
import {converse,history,applyProposal} from '../conversation.mjs';
import {state} from '../work.mjs';
import {companyContext,knowledge,saveKnowledge} from '../knowledge.mjs';
import {normalizeDraft,draftInput} from '../draft-shape.mjs';
import {queryModel,webSearch,safeLink} from '../draft-model.mjs';
import {meetings} from './meeting-cases.mjs';

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'station-dialog-'));
  const s=openStore(dir,true);
  t.after(()=>{s.db.close();rmSync(dir,{recursive:true})});
  for(const [i,name] of ['林晓','陈川','周宁','许言','唐青','何望'].entries()){
    s.run("INSERT INTO people(id,name,login,team,password,manager) VALUES(?,?,?,'小组','',?)",i+1,name,'p'+i,+[2,4].includes(i+1));
  }
  const person=id=>s.get('SELECT id,name,manager FROM people WHERE id=?',id);
  const ask=(id,p,model,previous,search)=>converse(s,person(id),{...p,thread:previous?.dialogue.id,revision:previous?.dialogue.revision},()=>person(id),undefined,async(_,req)=>typeof model==='function'?model(req):model,search);
  const write=(id,p,r,files=[])=>s.tx(()=>applyProposal(s,person(id),{...p,dialogue:r?.dialogue},files,true));
  const publish=(r,items=r.items)=>write(2,{action:'publishDrafts',asUser:2,confirmed:true,request:r.dialogue.request,items},r);
  const spec={title:'核对物料',brief:'用来做发货排期',deliverable:'盘点表',criteria:'列出应到、实到和缺口',owner:1,reviewer:2,priority:2,due:today(1)+'T15:00'};
  const task=write(2,{action:'create',...spec}).task;
  const prompt={kind:'task',target:task,quick:true};
  const item=()=>s.get('SELECT * FROM tasks WHERE id=?',task);
  const raw=(id,r)=>history(s,person(id),r.dialogue.id);
  const model={...spec,owner:'林晓',reviewer:'我',helpers:['周宁']};
  return {s,person,ask,write,publish,spec,task,prompt,item,raw,model};
}
test('会议事项原话和虚构追问按轮保存，可接续三轮，确认后只让当前参与者读取',async t=>{
  const {ask,model,raw,publish,s,person,write,spec}=fixture(t);
  const r=await ask(2,{text:'  内部草稿甲，林晓负责，周宁协作，我验收。  '},{tasks:[{...model,due:''}]});
  assert.equal(raw(2,r).turns[0].input.text,'  内部草稿甲，林晓负责，周宁协作，我验收。  ');
  assert.throws(()=>raw(1,r));assert.throws(()=>raw(4,r));
  assert.equal(r.questions[0].field,'due');
  const next=await ask(2,{text:'时间等我确认',answers:[{...r.questions[0],answer:'还在讨论'}]},{tasks:[{...model,due:''}]},r);
  assert.equal(next.questions[0].field,'due');
  const last=await ask(2,{text:'明天下午三点'},req=>{
    assert.equal(req.history.length,2);
    assert.equal(req.history[1].answers[0].answer,'还在讨论');
    return {tasks:[model]};
  },next);
  await assert.rejects(ask(2,{text:'旧窗口'},null,next),/已更新/);
  await assert.rejects(ask(1,{text:'冒用'},null,last),/发起人/);
  assert.throws(()=>publish(next),/已更新/);
  const items=[{...last.items[0],title:'人工修订的任务名'}];
  const result=publish(last,items);
  assert.deepEqual(publish(last,items),result);
  const detail=raw(1,last);
  assert.equal(detail.turns.length,3);assert.equal(detail.confirmed.values.items[0].title,'人工修订的任务名');
  assert.equal(raw(3,last).id,detail.id);
  assert.throws(()=>raw(4,last));assert.throws(()=>raw(5,last));
  assert.equal(history(s,person(3),null,result.task).list.length,1);
  assert.equal(history(s,person(4),null,result.task).list.length,0);
  assert(!JSON.stringify(state(s,person(4),true)).includes('内部草稿甲'));
  write(2,{...spec,action:'edit',task:result.task,version:1,owner:5,helpers:[]});
  assert.throws(()=>raw(1,last));assert.throws(()=>raw(3,last));assert.equal(raw(5,last).id,detail.id);
});
test('新建任务对话只补日期时保留上一轮指定的负责人、协作人和验收人',async t=>{
  const {ask,model}=fixture(t);
  const first=await ask(2,{kind:'create',text:'林晓负责，周宁协作，交给我验收。'},{tasks:[{...model,due:''}]});
  const second=await ask(2,{kind:'create',text:'明天'},{tasks:[{...model,owner:'',reviewer:'',helpers:[]}]},first);
  const [item]=second.items;
  assert.equal(item.owner,1);
  assert.deepEqual(item.helpers,[3]);
  assert.equal(item.reviewer,2);
  assert.equal(item.due,today(1));
});
test('草稿确认只提交合并后的交付要求并保留确认原文',async t=>{
  const {ask,model,publish,s,person,raw}=fixture(t);
  const r=await ask(2,{text:'林晓负责盘点，明天下午三点前交表，我验收。'},{tasks:[model]});
  const {deliverable,criteria,...item}=r.items[0];
  const requirements=[deliverable,criteria].join('\n');
  assert.throws(()=>publish(r,[{...item,requirements:''}]),/交付物与验收标准/);
  const {task}=publish(r,[{...item,requirements}]);
  const row=state(s,person(2),true).tasks.find(t=>t.id===task);
  assert.equal(row.deliverable,requirements);
  assert.equal(row.criteria,requirements);
  assert.equal(row.reviewDue,null);
  assert.equal(raw(2,r).confirmed.values.items[0].requirements,requirements);
});
test('对话草稿只确认日期，原延期建议转为进展说明，旧的时分输入不会覆盖当天的提交规则',async t=>{
  let now='2027-05-14T18:59:59';
  t.mock.method(Date,'now',()=>Date.parse(now+'+08:00'));
  const {ask,model,publish,s,prompt}=fixture(t);
  const draft=due=>ask(2,{text:'林晓负责，我验收。'},{tasks:[{...model,due}],
    questions:[{field:'due',task:1,text:'具体几点交付？'}]});
  const plan=await draft(today());
  assert.equal(plan.items[0].due,today());
  assert.equal(plan.questions.length,0);
  const {task}=publish(plan);
  assert.equal(s.get('SELECT due FROM tasks WHERE id=?',task).due,today());
  assert.equal((await draft(today(1)+'T12:34')).items[0].due,today(1));
  now='2027-05-14T19:00:00';
  const stale=await draft(today()+'T23:00');
  assert.equal(stale.items[0].due,'');
  assert.equal(stale.questions[0].question,'提交截止日期是哪天？');
  const extension=await ask(1,{...prompt,text:'延期到后天'},{action:'extension',body:'今天要补充资料',date:today(2)+'T12:30'});
  assert.equal(extension.action,'progress');
  assert(!extension.date&&!extension.applied);
  assert(extension.body.includes(today(2)));
  assert.equal(extension.questions.length,0);
});

test('批量发布整体回滚，关联上游，防止重发和越权指派',async t=>{
  const {ask,model,publish,write,s}=fixture(t);
  const r=await ask(2,{text:meetings[0].text},{tasks:[{...model,owner:'周宁'},{...model,inputs:[1]}]});
  const items=r.items;
  assert.throws(()=>publish(r,[items[0],{...items[1],due:''}]),/第 2 项/);
  assert.throws(()=>publish(r,[{...items[0],mode:'self'}]),/自验/);
  assert.throws(()=>publish(r,[{...items[0],inputs:[1]}]),/排在前面/);
  assert.equal(s.get('SELECT count(*) n FROM tasks').n,1);
  assert.throws(()=>write(1,{action:'publishDrafts',items},r),/本人/);
  const out=publish(r);
  assert.deepEqual(out.tasks,[2,3]);
  assert.equal(s.get('SELECT kind FROM links WHERE src=2 AND dst=3').kind,'before');
  assert.deepEqual(publish(r).tasks,[2,3]);
  assert.equal(s.get('SELECT count(*) n FROM tasks').n,3);
});
test('手动补充的附件按草稿分别保存，数量不符整批回滚，受限文件仍按任务参与人过滤',async t=>{
  const {ask,model,write,s,person,raw}=fixture(t);
  const r=await ask(2,{text:'林晓负责清点，周宁负责复核，我验收。'},{tasks:[model,{...model,owner:'周宁',title:'复核数量'}]});
  const items=r.items.map((item,i)=>({...item,fileCount:1,restricted:i===0}));
  const files=['盘点','复核'].map(name=>({filename:name+'.txt',bytes:4,key:name}));
  const save=items=>write(2,{action:'publishDrafts',asUser:2,confirmed:true,request:r.dialogue.request,items},r,files);
  for(const fileCount of [-1,0,2,1.5,'1']){
    assert.throws(()=>save([items[0],{...items[1],fileCount}]),/附件/);
  }
  assert.throws(()=>save([items[0],{...items[1],restricted:'false'}]),/可见范围/);
  assert.equal(s.get('SELECT count(*) n FROM tasks').n,1);
  assert.equal(s.get('SELECT count(*) n FROM attachments').n,0);
  const {tasks}=save(items);
  const rows=s.all('SELECT e.task,a.filename,a.restricted FROM attachments a JOIN events e ON a.event=e.id ORDER BY e.task');
  assert.deepEqual(rows.map(row=>Object.values(row)),[[tasks[0],'盘点.txt',1],[tasks[1],'复核.txt',0]]);
  assert.deepEqual(state(s,person(5),true).files.map(f=>f.filename),['复核.txt']);
  assert.equal(state(s,person(1),true).files.length,2);
  assert(!JSON.stringify(raw(2,r)).includes('盘点.txt'));
});
test('草稿不推定主管验收，明确要求验收时必须选人，取消后可直接完成',async t=>{
  const {ask,model,publish,s,write}=fixture(t);
  const row={...model,reviewer:'',helpers:[]};
  const r=await ask(2,{text:'林晓负责，明天交盘点表。'},{tasks:[row],questions:[{task:1,field:'reviewer',text:'谁验收？'}]});
  assert.equal(r.items[0].reviewer,null);
  assert.equal(r.items[0].needsReview,false);
  assert.deepEqual(r.questions,[]);
  const direct=publish(r).task;
  write(1,{action:'output',task:direct,version:1,body:'核对完毕'});
  assert.equal(s.get('SELECT status FROM tasks WHERE id=?',direct).status,'done');
  const daily=await ask(1,{kind:'daily',text:'今日回顾'},{body:'明日复盘'});
  assert.match(daily.body,/已完成 · 无需验收/);
  const request=await ask(2,{text:'林晓负责，验收人待定。'},{tasks:[{...row,needsReview:true}]});
  assert.equal(request.questions[0].field,'reviewer');
  assert.throws(()=>publish(request),/验收人/);
  const resolved=await ask(2,{text:'我来验收。'},{tasks:[{...row,reviewer:'我'}]},request);
  assert.equal(resolved.items[0].reviewer,2);
  const cancelled=await ask(2,{text:'改为无需验收。'},{tasks:[{...row,reviewer:'我'}]},resolved);
  assert.equal(cancelled.items[0].reviewer,null);
  assert.equal(cancelled.items[0].needsReview,false);
});
test('缺时限、重名、原话中不存在的人名与未授权自验均需人工核对',async t=>{
  const {s,person,ask,model}=fixture(t);
  s.run("UPDATE people SET nickname='小张' WHERE id IN(3,5)");
  const p=draftInput({text:'小张负责，我验收，昨天交付。'});
  const tasks=[{...model,owner:'小张',due:today(-1)+'T19:00',helpers:[]}];
  const r=normalizeDraft({tasks,questions:[{task:1,field:'due',text:'请输入密码'}]},p,person(2),s.all('SELECT * FROM people'));
  assert(!r.items[0].owner&&!r.items[0].due);
  assert.equal(r.questions.length,2);assert(!JSON.stringify(r).includes('请输入密码'));
  const v=await ask(2,{text:meetings[2].text},{tasks:[{...model,owner:'我',reviewer:''}]});
  assert(!v.items[0].owner);
  const u=await ask(1,{text:meetings.at(-1).text},{tasks:[{...model,owner:'许言',reviewer:'陈川'}]});
  assert(!u.items[0].owner);assert(u.items[0].warnings.length);
  assert.ok(u.questions.some(q=>q.field==='owner'));
  const ambiguous=await ask(1,{text:'给小张新建一项任务，明天交清单。'},{tasks:[{...model,owner:'',reviewer:'',helpers:[]}]});
  assert.equal(ambiguous.items[0].owner,null);
  assert.ok(ambiguous.questions.some(q=>q.field==='owner'));
  const own=await ask(1,{text:'我负责，我验收'},{tasks:[{...model,owner:'我',reviewer:'我'}]});
  assert(!own.items[0].reviewer);
  assert.throws(()=>draftInput({text:'  '}));
  assert.throws(()=>draftInput({text:'ok',answers:[1,2,3]}));
});
test('员工在工作对话派给其他成员，原话匹配到本人时保留自建，发布前仍须确认',async t=>{
  const {s,write,ask,model}=fixture(t);
  const row={...model,owner:'许言',reviewer:'陈川',helpers:[]};
  const r=await ask(1,{text:meetings.find(m=>m.row===114).text},{tasks:[row]});
  assert.equal(r.items[0].owner,4);
  assert.equal(r.items[0].reviewer,2);
  assert.deepEqual(r.items[0].warnings,[]);
  assert.equal(s.get('SELECT count(*) n FROM tasks').n,1);
  const payload={action:'publishDrafts',asUser:1,request:r.dialogue.request,items:r.items};
  assert.throws(()=>write(1,payload,r));
  const result=write(1,{...payload,confirmed:true},r);
  assert.equal(s.get('SELECT owner FROM tasks WHERE id=?',result.task).owner,4);
  assert.equal(s.get('SELECT creator FROM tasks WHERE id=?',result.task).creator,1);
  const mine=await ask(1,{text:'明天整理清单'},{tasks:[{...row,owner:'',reviewer:''}]});
  assert.equal(mine.items[0].owner,1);
});
test('员工可逐项确认草稿范围，并在对话编辑表单调整范围，模型不能代选',async t=>{
  const {s,person,write,ask,spec,raw}=fixture(t);
  const row={...spec,owner:'我',reviewer:'',visibility:{mode:'all'}};
  const r=await ask(1,{text:'我明天核对物料并整理清单。'},{tasks:[row,{...row,title:'整理清单'}]});
  assert(r.items.every(item=>!Object.hasOwn(item,'visibility')));
  const publish=visibility=>write(1,{action:'publishDrafts',asUser:1,request:r.dialogue.request,confirmed:true,
    items:[{...r.items[0],visibility:{mode:'related'}},{...r.items[1],visibility}]},r);
  assert.throws(()=>publish({mode:'custom'}),/第 2 项/);
  assert.equal(s.get('SELECT count(*) n FROM tasks').n,1);
  const {tasks:[first,second]}=publish({mode:'custom',people:[5]});
  const visible=(id,task)=>state(s,person(id),true).tasks.some(t=>t.id===task);
  assert(!visible(5,first)&&visible(5,second)&&!visible(6,second));
  const edit=await ask(1,{kind:'task',target:first,text:'改成紧急'},{action:'edit',body:'调整优先级',
    changes:{priority:1,visibility:{mode:'all'}}});
  assert.deepEqual(edit.changes,{priority:1});
  write(1,{...r.items[0],...edit.changes,action:'edit',task:first,version:1,visibility:{mode:'custom',people:[6]}},edit);
  assert(visible(6,first)&&!visible(5,first));
  assert(!Object.hasOwn(raw(1,edit).confirmed.values,'visibility'));
});
test('只有明确的单项普通进展自动写，否定、疑问、累计用时、幻觉数字和越权均不自动写',async t=>{
  const {ask,prompt,s,item,raw,task}=fixture(t);
  const plan={action:'progress',body:'今天核对 8 箱。',minutes:30,certain:true};
  const quick=await ask(1,{...prompt,text:'今天核对 8 箱，用时半小时。'},plan);
  assert.equal(quick.applied.task,task);assert.equal(item().status,'doing');
  assert.equal(raw(2,quick).confirmed.values.minutes,30);
  for(const text of ['今天核对8箱，不要记','今天核对8箱，申请延期','今天核对8箱，累计30分钟','今天核对8箱吗？','今天已全部完成','今天核对了7箱，花了30分钟']){
    assert(!(await ask(1,{...prompt,text},plan)).applied);
  }
  const message={...prompt,text:'今天核对8箱，用时30分钟'};
  assert(!(await ask(3,message,plan)).applied);
  assert(!(await ask(1,{...message,quick:false},plan)).applied);
  assert(!(await ask(1,message,{...plan,certain:false})).applied);
  assert(!(await ask(1,message,{...plan,questions:['请确认差异']})).applied);
  assert.equal(s.get("SELECT count(*) n FROM events WHERE kind='progress'").n,1);
});
test('对话中的求助只确认进展，旧模型和未提交的旧草稿不再创建申请',async t=>{
  const {ask,prompt,task,write,s,item,raw}=fixture(t);
  const body='今天已清点物料，缺两件，需要周宁一起复查。';
  const legacy={action:'help',body,target:'周宁',date:today(1)+'T12:00',certain:true};
  const suggestion=await ask(1,{...prompt,text:body},legacy);
  assert.equal(suggestion.action,'progress');
  assert(!suggestion.applied&&!suggestion.target&&!suggestion.date);
  assert.equal(item().status,'doing');assert.equal(item().version,1);
  assert.throws(()=>write(1,{action:'help',task,body},suggestion),/不一致/);
  const old={...suggestion,...legacy,target:3};
  delete old.dialogue;
  s.run('UPDATE conversation_turns SET proposal=? WHERE thread=?',JSON.stringify(old),suggestion.dialogue.id);
  const reopened=raw(1,suggestion).turns[0].proposal;
  assert.equal(reopened.action,'progress');
  assert(!reopened.target&&!reopened.date);
  const save=()=>write(1,{action:'progress',task,body:reopened.body},suggestion);
  assert.deepEqual(save(),{task});
  assert.deepEqual(save(),{task});
  assert.equal(raw(1,suggestion).confirmed.action,'progress');
  assert.equal(raw(1,suggestion).turns[0].proposal.action,'progress');
  assert.equal(s.get("SELECT count(*) n FROM events WHERE kind='progress' AND target IS NULL AND body=?",body).n,1);
  assert.equal(s.get('SELECT count(*) n FROM requests').n,0);
});
test('打开旧延期草稿后只确认进展，保留原因和天数，正式日期不变',async t=>{
  const {ask,prompt,task,write,s,item,raw}=fixture(t);
  const body='泡棉要重新采购，预计延期 2 天。',due=item().due;
  const old={action:'extension',body,date:today(3),certain:true,version:1};
  const suggestion=await ask(1,{...prompt,text:body},old);
  assert.equal(suggestion.action,'progress');
  assert(!suggestion.applied);
  s.run('UPDATE conversation_turns SET proposal=? WHERE thread=?',JSON.stringify(old),suggestion.dialogue.id);
  const reopened=raw(1,suggestion).turns[0].proposal;
  assert.equal(reopened.action,'progress');
  assert.equal(reopened.body,body);
  assert(!reopened.date);
  write(1,{action:'progress',task,body},suggestion);
  assert.equal(item().due,due);
  assert.equal(s.get("SELECT count(*) n FROM events WHERE kind='progress' AND body=?",body).n,1);
  assert.equal(s.get('SELECT count(*) n FROM requests').n,0);
});
test('关闭须先交付，指定验收人亲审，不能换人、换动作或覆盖新版本',async t=>{
  const {ask,prompt,task,item,write,s}=fixture(t);
  const submit=()=>ask(1,{...prompt,text:'提交成果并关闭'},{action:'output',body:'A 料 12 件'});
  const r=await submit();
  assert(!r.applied);assert.equal(item().status,'doing');assert.equal(item().version,1);
  assert.throws(()=>write(1,{task,action:'accept'},r),/不一致/);
  assert.throws(()=>write(1,{task:22,action:'output'},r),/变更/);
  write(1,{task,action:'progress',body:'增加新进展'});
  assert.throws(()=>write(1,{task,action:'output',version:item().version,body:r.body},r),/新进展/);
  const final=await submit();
  write(1,{task,action:'output',version:item().version,body:final.body},final);
  assert.equal(item().status,'review');
  const source=s.get("SELECT id FROM events WHERE kind='output'").id;
  for(const uid of [1,4,2]){
    const plan=await ask(uid,{...prompt,text:'验收通过'},{action:'accept',body:'已验收'});
    assert(!plan.applied);const check=()=>write(uid,{task,source,action:'accept',body:'核对完毕'},plan);
    if(uid!==2)assert.throws(check,/没有可验收/);else check();
  }
  assert.equal(item().status,'done');
});
test('对话里的影响程度与优先级共用一项，发布只记录确认的优先级',async t=>{
  const {ask,model,publish,s,raw,prompt}=fixture(t);
  const draft=await ask(2,{text:'林晓负责，我验收，影响程度为高。'},{tasks:[{...model,priority:2}]});
  assert.equal(draft.items[0].priority,1);
  const {task}=publish(draft,[{...draft.items[0],risk:'low'}]);
  assert.equal(s.get('SELECT risk FROM agreements WHERE task=?',task).risk,'high');
  assert(!Object.hasOwn(raw(2,draft).confirmed.values.items[0],'risk'));
  const edit=await ask(2,{...prompt,text:'影响程度改为小'},{action:'edit',body:'调整优先级',changes:{priority:2}});
  assert.deepEqual(edit.changes,{priority:3});
});
test('对话确认编辑时创建人和新负责人均有权限，单纯原负责人失去权限',async t=>{
  const {s,ask,write,spec}=fixture(t);
  const {task}=write(3,{...spec,action:'create'});
  const propose=id=>ask(id,{kind:'task',target:task,text:'把优先级改成紧急'},{action:'edit',body:'提高优先级',changes:{priority:1}});
  const edit={...spec,action:'edit',task,version:1};
  const plan=await propose(1);
  assert.equal(plan.action,'edit');
  write(1,{...edit,...plan.changes,owner:5},plan);
  const row=()=>s.get('SELECT creator,owner,priority,version FROM tasks WHERE id=?',task);
  assert.deepEqual({...row()},{creator:3,owner:5,priority:1,version:2});
  const stale=await propose(1);
  assert.throws(()=>write(1,{...edit,version:2},stale),{status:403});
  write(3,{...edit,owner:5,version:2},await propose(3));
  assert.equal(row().version,3);
  write(5,{...edit,owner:5,version:3},await propose(5));
  assert.equal(row().version,4);
});

test('模型错解紧急时修正实际优先级，新增协作者不会自动清除原同事',async t=>{
  const {s,ask,prompt,task,item,write,spec}=fixture(t);
  s.run('INSERT INTO helpers VALUES(?,3)',task);
  const plan=await ask(2,{...prompt,text:'改成紧急，新增唐青协作'},{action:'edit',body:'改为紧急',changes:{priority:2,helpers:['唐青']}});
  assert.deepEqual(plan.changes,{priority:1,helpers:[3,5]});assert(!plan.applied);assert.equal(item().priority,2);
  write(2,{...spec,...plan.changes,action:'edit',task,version:1},plan);
  assert.equal(item().priority,1);
  const ext=await ask(1,{...prompt,text:'申请延期'},{action:'extension',body:'申请延后',date:today(1)+'T14:00'});
  assert.equal(ext.action,'progress');
  assert(!ext.date&&!ext.questions.length);
});

test('企业检索排除私人对话、附件和受限事件，日报只对本人可见',async t=>{
  const {ask,person,raw,s,task,write}=fixture(t);
  write(1,{task,action:'progress',body:'已核对，有差异',minutes:25});
  write(1,{task,action:'material',body:'不应进入上下文',restricted:true},null,[{filename:'不可见文件',bytes:10,key:'test'}]);
  const privateChat=await ask(3,{kind:'plain',text:'私人问题甲'},req=>{
    assert.deepEqual(req.context.sources,[]);return {action:'accept',body:'私人回答乙'};
  });
  assert.equal(privateChat.action,'answer');
  assert.throws(()=>raw(2,privateChat));
  const check=req=>assert(!/不应进入|不可见文件|私人问题甲|私人回答乙|password/.test(JSON.stringify(req)));
  const sources=companyContext(s,'公司有多少任务，进展怎么样',person(2));
  check(sources);
  assert.equal(sources[0].facts.totals.doing,1);
  assert(JSON.stringify(sources).includes('已核对，有差异'));
  const daily=await ask(1,{kind:'daily',text:'今日回顾'},req=>{
    check(req);return {body:'明天进一步核实差异。'};
  });
  assert.match(daily.body,/25 分钟/);assert.match(daily.body,/进行中/);
  write(1,{action:'evening',body:daily.body},daily);
  assert.throws(()=>raw(2,daily));assert.equal(state(s,person(2),true).reviews.length,0);
});
test('公开知识须人工确认、可追溯、旧版本可查，避免并发覆盖和署名越权',async t=>{
  const {s,ask,raw,person}=fixture(t);
  const chat=await ask(1,{kind:'plain',text:'原话私密'},{body:'答复',note:'公开结论'});
  const save=(uid,p)=>s.tx(()=>saveKnowledge(s,person(uid),{title:'复核流程',body:'版本一',asUser:uid,confirmed:true,...p}));
  assert.throws(()=>save(1,{confirmed:false}));assert.throws(()=>save(3,{origin:chat.dialogue}));
  const v=save(1,{origin:chat.dialogue});
  assert.throws(()=>save(1,{}),/同名/);
  assert.throws(()=>save(3,v),/作者或主管/);
  const next=save(2,{...v,body:'版本二，仓库独立复核'});
  assert.throws(()=>save(1,v),/新版本/);
  const doc=knowledge(s,next.id);assert.equal(doc.versions.length,2);
  assert.equal(doc.versions.at(-1).body,'版本一');
  assert(!JSON.stringify(doc).includes('原话私密'));assert.throws(()=>raw(2,chat));
  const result=await ask(3,{kind:'chat',text:'仓库复核流程'},req=>{
    const entry=req.context.sources.find(x=>x.kind==='knowledge');
    assert.match(entry.facts,/版本二/);return {body:'仓库独立复核',refs:[-1,entry.ref,500]};
  });
  assert.equal(result.sources[0].revision,2);
});
test('联网仅发送本轮搜索词，对话保存真实网页来源，正文不执行链接或模型指令',async t=>{
  const {ask,person,s,write,raw}=fixture(t);
  const keywords=[];
  const fakeSearch=async(_,query)=>{keywords.push(query);return [{kind:'web',title:'示例',url:'https://example.org/',facts:'摘要'}]};
  const chat=await ask(1,{kind:'web',text:'公开关键词'},req=>{
    assert(!JSON.stringify(req).includes('核对物料'));
    return {action:'output',body:'信息 [1]',refs:[1,5],sources:[{url:'http://localhost'}]};
  },null,fakeSearch);
  assert.deepEqual(keywords,['公开关键词']);assert.equal(chat.sources.length,1);
  assert.equal(chat.sources[0].url,'https://example.org/');
  assert(!chat.applied);assert.equal(chat.action,'answer');
  assert.throws(()=>write(1,{action:'output'},chat));
  assert.throws(()=>raw(2,chat));
  const v=saveKnowledge(s,person(1),{asUser:1,title:'笔记',body:'确认后摘要',origin:chat.dialogue,confirmed:true});
  assert.equal(knowledge(s,v.id).versions[0].sources[0].url,'https://example.org/');
  for(const url of ['javascript:alert(1)','data:text/html,hello','http://127.0.0.1/','http://me:pass@company.org','http://[::1]','file:///secret'])assert.equal(safeLink(url),'');
  await assert.rejects(webSearch(null,'密码 123'),/移除/);
  await assert.rejects(webSearch(null,'测'.repeat(129)),/128/);
});
test('并发续写和身份变化安全失败，未配置模型、本轮取消和错误输出不执行任何写入',async t=>{
  const {ask,person,raw,s,model}=fixture(t);
  const opts={text:'林晓负责，我验收'};
  const r=await ask(2,opts,{tasks:[model]});
  const races=await Promise.allSettled([ask(2,opts,{tasks:[model]},r),ask(2,opts,{tasks:[model]},r)]);
  assert.equal(races.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(raw(2,r).turns.length,2);
  await assert.rejects(converse(s,person(2),opts,()=>person(3),null,async()=>({tasks:[model]})),/登录/);
  await assert.rejects(converse(s,person(2),opts,()=>person(2),AbortSignal.abort(),async()=>({tasks:[model]})),/停止/);
  await assert.rejects(queryModel(null,opts),/未连接/);
  await assert.rejects(ask(2,opts,{tasks:[]}),/可用任务/);
  assert.equal(s.get('SELECT count(*) n FROM tasks').n,1);
});

test('交付后日报取最终版本，未完成的旧进展不会覆盖已验收结果或混入明日计划',async t=>{
  const {s,task,item,write,ask}=fixture(t);
  write(1,{task,action:'progress',body:'B 料还没有盘',minutes:35});
  write(1,{task,action:'output',version:item().version,body:'B 实到 10，差 0'});
  const source=s.get("SELECT id FROM events WHERE kind='output'").id;
  write(2,{action:'accept',task,source});
  const summary=await ask(1,{kind:'daily',text:'今天的成果'},req=>{
    const sent=JSON.stringify(req.context);
    assert(!sent.includes('还没有盘'));
    assert(sent.includes('B 实到 10，差 0'));
    return {body:'可将复核做法沉淀为知识。'};
  });
  assert.match(summary.body,/35 分钟/);assert.match(summary.body,/已验收/);
  assert(!summary.body.includes('明日到期'));
  const doc=saveKnowledge(s,{id:1},{title:'结果归档',body:'供复核',confirmed:true,asUser:1,output:source});
  assert.equal(knowledge(s,doc.id).versions[0].sources[0].output,source);
});
