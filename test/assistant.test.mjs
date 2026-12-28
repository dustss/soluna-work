import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore,today} from '../db.mjs';
import {seed} from '../demo.mjs';
import {converse,applyProposal,history} from '../conversation.mjs';
import {WorkQueue} from '../assistant/capacity.mjs';
import {officeFile} from '../assistant/ledger.mjs';
import {validateOffice} from '../assistant/office.mjs';
import {queryModel} from '../draft-model.mjs';

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'station-unified-'));
  const s=openStore(dir,true);seed(s);
  t.after(()=>{s.db.close();rmSync(dir,{recursive:true})});
  const who=id=>s.get('SELECT id,name,manager FROM people WHERE id=?',id);
  const searches=[];
  const search=async(_,query)=>{
    searches.push(query);
    return [{kind:'web',title:'公开说明',url:'https://example.org/',facts:'example'}];
  };
  const ask=(user,text,route,value,prior,extra={})=>converse(s,who(user),{kind:'assistant',quick:true,text,...extra,
    thread:prior?.dialogue.id,revision:prior?.dialogue.revision},()=>who(user),undefined,
    async(_,req)=>req.context?.kind==='route'?route:typeof value==='function'?value(req):value,search);
  const apply=(id,msg,p)=>s.tx(()=>applyProposal(s,who(id),{dialogue:msg.dialogue,...p},[],true));
  const draft={title:'盘点到货',brief:'盘点到货',criteria:'',deliverable:'盘点表',owner:'',reviewer:''};
  const events=()=>s.get("SELECT count(*) n FROM events WHERE kind='progress'").n;
  return {s,who,ask,apply,searches,draft,events};
}
test('公司、网页、派发、补充、变更在同一个会话内，私聊和其他话题不进入任务原文',async t=>{
  const {ask,apply,s,who,draft,searches}=fixture(t);
  const first=await ask(2,'私人想法，请看公司卡点',{intent:'ask',company:true},req=>{
    assert.equal(req.context.sources[0].kind,'summary');
    return {body:'有卡点 [1]',refs:[1]};
  });
  const web=await ask(2,'查一下 Excel 最新说明',{intent:'ask',query:'Excel 最新说明'},req=>{
    assert.equal(req.context.sources[0].kind,'web');return {body:'说明 [1]',refs:[1]};
  },first);
  assert.deepEqual(searches,['Excel 最新说明']);
  const draft1=await ask(2,'给周宁新建一项任务，盘点到货情况。',{intent:'create'},req=>{
    assert.equal(req.history.length,0);return {tasks:[draft]};
  },web);
  assert.equal(draft1.items[0].owner,3);
  assert.ok(draft1.questions.length);
  const last=await ask(2,'明天下午四点，交一张表，列出应到、实到和差额，我验收。',{intent:'ask'},req=>{
    assert.equal(req.previous[0].owner,'周宁');
    return {tasks:[{...draft,due:today(1)+'T16:00',reviewer:'我'}]};
  },draft1);
  assert.equal(last.questions.length,0);assert.equal(last.items[0].owner,3);
  const publish=()=>apply(2,last,{action:'publishDrafts',confirmed:true,asUser:2,request:last.dialogue.request,items:last.items});
  const result=publish();
  assert.deepEqual(publish(),result);
  assert.equal(history(s,who(2),last.dialogue.id).turns.length,4);
  assert.throws(()=>history(s,who(3),last.dialogue.id));
  const list=history(s,who(3),null,result.task).list;
  assert.equal(list.length,1);
  const record=history(s,who(3),list[0].id);
  assert.equal(record.turns.length,2);assert.doesNotMatch(JSON.stringify(record),/私人想法|Excel/);
  assert.throws(()=>history(s,who(4),record.id));
  const edited=await ask(2,'改成紧急',{intent:'task'},{action:'edit',body:'升为紧急',changes:{priority:1}},last);
  assert.equal(edited.taskId,result.task);assert.ok(!edited.applied);
  assert.throws(publish,/更新/);
  assert.throws(()=>apply(2,edited,{task:1,action:'edit'}),/任务已变更/);
  assert.throws(()=>apply(2,edited,{task:result.task,action:'accept'}),/不一致/);
});

test('显式新建任务独立于上一轮进展，粘贴含任务编号的描述只生成草稿',async t=>{
  const {ask,events,draft}=fixture(t);
  const progress=await ask(1,'#5 今天已核对三批。',{intent:'task'},{action:'progress',body:'今天已核对三批。',certain:true});
  const before=events();
  const next=await ask(1,'#5 已经完成的部分要另做一份汇总。',{intent:'task'},req=>{
    assert.deepEqual(req.history,[]);
    assert.equal(req.previous,null);
    return {tasks:[draft]};
  },progress,{hint:'create'});
  assert.equal(next.scope,'create');
  assert(!next.applied);
  assert.equal(events(),before);
});

test('已选任务普通进展仅原话入库，提问、否定、猜测、跨账号或高影响操作不自动提交',async t=>{
  const {ask,s,who,apply,events}=fixture(t);
  const start=events();
  const value={action:'progress',body:'核对了三批，明天继续。',certain:true};
  const r=await ask(1,'#5 今天已核对三批。',{intent:'task'},value);
  assert.equal(r.applied.task,5);
  assert.equal(s.get("SELECT body FROM events WHERE task=5 ORDER BY id DESC").body,'今天已核对三批。');
  assert.equal(history(s,who(1),r.dialogue.id).turns[0].proposal.receipt.action,'progress');
  assert.throws(()=>history(s,who(2),r.dialogue.id));
  assert.deepEqual(apply(1,r,{action:'progress',task:5}),r.applied);
  let previous=r;
  for(const text of ['#5 今天已核对，别记录','#5 今天已核对了吗？','#5 今天已完成，申请验收','#5 如果完成了怎么处理']){
    const reply=await ask(1,text,{intent:'task'},value,previous);
    previous=reply;
    assert.ok(!reply.applied);
  }
  assert.ok(!(await ask(6,'#5 今天已核对三批。',{intent:'task'},value)).applied);
  assert.equal(events(),start+1);
});

test('同名片段先澄清，选择候选后保留原话，禁止替换为不在候选中的编号',async t=>{
  const {ask,events}=fixture(t);
  const before=events();
  const r=await ask(1,'样品今天已核对三箱',{intent:'task',subject:'样品'});
  assert.equal(r.scope,'clarify');assert.ok(r.choices.length>=2);
  await assert.rejects(ask(1,'#999',null,null,r,{selected:999}),/重新选择/);
  const id=r.choices[0].id;
  const plan=await ask(1,'#'+id,null,req=>{
    assert.equal(req.history[0].text,'样品今天已核对三箱');
    return {action:'progress',certain:true,body:'已核对三箱'};
  },r,{selected:id});
  assert.equal(plan.taskId,id);assert.equal(events(),before);
});

test('检索只转发与用户公开关键词相符的查询，拒绝私密信息、虚构搜索词和禁止联网的要求',async t=>{
  const {ask,searches,apply}=fixture(t);
  const question={body:'回答',action:'progress',certain:true};
  for(const [text,query] of [['查询项目代号 XZ009','XZ009'],['最新物流','林晓'],['消息','13900001111'],['查一下网站','客户030'],['查 Excel 文档','敏感代号']]){
    const r=await ask(1,text,{intent:'ask',query},question);
    assert.equal(r.scope,'clarify');assert.throws(()=>apply(1,r,{action:'progress'}));
  }
  await ask(1,'不要联网，只看公司记录 Excel',{intent:'ask',query:'Excel'},question);
  assert.deepEqual(searches,[]);
  const result=await ask(1,'结合公司情况，查 Excel 官方文档',{intent:'ask',company:true,query:'Excel 官方文档'},req=>{
    assert.ok(req.context.sources.some(s=>s.kind==='web'));
    assert.ok(req.context.sources.some(s=>s.kind==='summary'));
    return question;
  });
  assert.equal(result.action,'answer');assert.deepEqual(searches,['Excel 官方文档']);
});

test('任务图表按库中真实数据计算，插件只能输出可校验的结构化结果',async t=>{
  const {ask,s,apply}=fixture(t);
  const status=await ask(1,'画任务状态图',{intent:'visual',style:'status'});
  assert.equal(status.artifact.rows.reduce((a,x)=>a+x.value,0),s.get('SELECT count(*) n FROM tasks').n);
  const links=await ask(1,'画任务 #1 关系图',{intent:'visual',style:'relations'});
  assert.ok(links.artifact.edges.every(e=>e.src===1||e.dst===1));
  const doc=await ask(1,'写个短手册',{intent:'document'},req=>{
    assert.equal(req.context.kind,'office');
    return {title:'验收',sections:[{label:'复核',note:'核对数量'}],action:'accept'};
  });
  assert.equal(doc.artifact.style,'document');assert.throws(()=>apply(1,doc,{action:'accept'}));
  const photo=await ask(1,'画个风景照片',{intent:'visual',style:'illustration'});
  assert.match(photo.body,/照片/);assert.ok(!photo.artifact);
  const bad=value=>validateOffice({title:'示例',rows:[{label:'A',value}]},'bars','A 10 件');
  assert.throws(()=>bad(12));assert.throws(()=>bad(-10));assert.equal(bad(10).rows[0].value,10);
});

test('10 个对话同时处理，超限排队，重复发送、取消、队满、超时和异常均释放资源',async()=>{
  const queue=new WorkQueue(10,2,1000),order=[],releases=[];
  const start=id=>new Promise(done=>{order.push(id);releases.push(done)});
  const active=Array.from({length:10},(_,id)=>queue.run(id,null,()=>start(id)));
  assert.equal(order.length,10);
  await assert.rejects(queue.run(1,null,()=>{}),/正在处理/);
  const abort=new AbortController();
  const dropped=queue.run(10,abort.signal,()=>start(10));
  const next=queue.run(11,null,()=>start(11));
  await assert.rejects(queue.run(12,null,()=>{}),/等待/);
  abort.abort();await assert.rejects(dropped,/取消/);
  releases[0]();await active[0];assert.equal(order.at(-1),11);
  releases.forEach(f=>f());await Promise.all([...active,next]);
  assert.equal(queue.users.size,0);assert.equal(queue.working,0);
  const q=new WorkQueue(1,1,20);
  const slow=q.run(21,null,()=>start(21));
  await assert.rejects(q.run(22,null,()=>{}),/超时/);releases.at(-1)();await slow;
  await assert.rejects(q.run(23,null,()=>{throw Error('模拟错误')}),/模拟错误/);
  assert.equal(q.working,0);assert.equal(q.users.size,0);
});

test('仅重试一次不合法的模型 JSON，不重复执行其他操作',async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>Response.json({choices:[{message:{content:++calls===1?'oops':'{"body":"ok"}'}}]}));
  assert.equal((await queryModel({key:'fake',model:'test'},{text:'测试'})).body,'ok');
  assert.equal(calls,2);
});

test('按截止日、负责人和未完成状态导出清单，图表总数与公开记录一致，其他人不能下载',async t=>{
  const {s,ask,who}=fixture(t);
  const exported=await ask(1,'把公司未完成的任务导出到 Excel',{intent:'ledger'});
  const rows=exported.artifact.rows;
  assert.equal(rows.length,s.get("SELECT count(*) n FROM tasks WHERE status<>'done'").n);
  assert.ok(rows.every(r=>r[3]!=='已完成'&&r.length===8));
  assert.ok(rows.every(r=>!r[6].includes('求助')));
  assert.ok(rows.every(r=>['逾期','—'].includes(r[6])));
  const delay=await ask(1,'导出延期申请中的任务',{intent:'ledger'});
  assert.equal(delay.artifact,undefined);
  assert.match(delay.body,/任务进展/);
  const oldFilter=await ask(1,'导出待处理求助的任务',{intent:'ledger'});
  assert.equal(oldFilter.artifact,undefined);
  assert.match(oldFilter.body,/任务进展/);
  const chart=await ask(1,'把未完成任务按负责人画分布图',{intent:'visual',style:'status'});
  for(const bar of chart.artifact.rows)assert.equal(bar.value,rows.filter(r=>r[2]===bar.label).length);
  const personal=await ask(1,'导出今天到期的我的任务到 Excel',{intent:'ledger'});
  assert.ok(personal.artifact.rows.every(r=>r[2]==='林晓'&&r[5].startsWith(today())));
  const {id,revision}=exported.dialogue;
  await assert.rejects(officeFile(s,who(2),id,revision),/没有找到/);
  await assert.rejects(officeFile(s,who(1),id,revision+1),/没有找到/);
  const create=await ask(2,'给周宁建一项任务，要求他导出 Excel 清单',{intent:'create'},{tasks:[{title:'导出表格'}]});
  assert.equal(create.scope,'create');
});

test('对话引用过某一项任务，不能将普通回复直接公开到它的动态',async t=>{
  const {ask,events}=fixture(t);
  const baseline=events();
  const reply=await ask(1,'公司更新交付时间表的任务是哪项？',{intent:'ask',company:true},req=>{
    const task=req.context.sources.find(s=>s.kind==='task'&&s.id===5);
    return {body:'交付时间表',refs:[task.ref]};
  });
  const result=await ask(1,'今天核对了三个数',{intent:'task'},{action:'progress',certain:true,body:'已核对三个数'},reply);
  assert.equal(result.taskId,5);assert.ok(!result.applied);assert.equal(events(),baseline);
});
