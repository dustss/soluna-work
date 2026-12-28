import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openStore,today} from '../db.mjs';
import {act,state} from '../work.mjs';
import {companyContext,knowledge,saveKnowledge} from '../knowledge.mjs';
import {converse,history} from '../conversation.mjs';
import {taskLedger,officeFile} from '../assistant/ledger.mjs';
import {runOffice} from '../assistant/office.mjs';

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'station-privacy-'));
  const s=openStore(dir,true);
  t.after(()=>{s.db.close();rmSync(dir,{recursive:true,force:true})});
  for(const id of [1,2,3,4,5,6,7])s.run('INSERT INTO people(id,login,name,team,password,manager) VALUES(?,?,?,?,?,?)',
    id,'p'+id,'同事'+id,id<5?'营销部':'交付部','',+(id===1||id===7));
  s.run("INSERT INTO goals VALUES(1,'目标','交付',1)");
  const member=id=>s.get('SELECT * FROM people WHERE id=?',id);
  const write=(id,p,files=[])=>s.tx(()=>act(s,member(id),p,files,true));
  const read=(id,all=true)=>state(s,member(id),true,all);
  const spec={action:'create',title:'分组核对',owner:2,reviewer:3,helpers:[4],brief:'需核对',requirements:'清单',priority:2,due:today(2),goals:[1]};
  const create=(p={},files=[])=>write(1,{...spec,...p},files).task;
  const set=(task,visibility,version=s.get('SELECT version FROM tasks WHERE id=?',task).version)=>
    write(1,{action:'visibility',task,version,visibility});
  return {s,read,write,member,spec,create,set};
}
test('默认全员可见，管理员可在创建时或完成后限制单项任务，成员和部门按当前名册计算',t=>{
  const {s,read,write,create,set}=fixture(t);
  const id=create();
  const has=(member,task=id)=>read(member).tasks.some(t=>t.id===task);
  assert(has(6));
  assert.throws(()=>write(4,{action:'visibility',task:id,version:1,visibility:{mode:'all'}}),e=>e.status===403);
  for(const v of [null,{mode:'wrong'},{mode:'custom'},{mode:'custom',people:[88]},{mode:'custom',departments:['wx:888']}]){
    assert.throws(()=>set(id,v));
  }
  set(id,{mode:'related'});
  assert.throws(()=>set(id,{mode:'all'},1),e=>e.status===409);
  for(const who of [1,2,3,4,7])assert(has(who));
  assert(!has(5)&&!has(6));
  assert.deepEqual(read(4).tasks[0].visibility,{mode:'restricted'});
  assert.equal(read(6).goals[0].total,0);
  const key=read(1).taskDepartments.find(g=>g.name==='交付部').key;
  set(id,{mode:'custom',departments:[key]});
  assert(has(5)&&has(6));
  s.run("UPDATE people SET team='其他部门' WHERE id=5");
  assert(!has(5)&&has(6));
  set(id,{mode:'custom',people:[5]});
  assert(has(5)&&!has(6));
  const hidden=create({visibility:{mode:'related'},reviewer:null});
  assert(!has(5,hidden));
  write(2,{action:'output',task:hidden,version:1,body:'按时交付'});
  set(hidden,{mode:'all'});
  assert(has(6,hidden));
  set(hidden,{mode:'related'});
  write(1,{action:'delete',task:hidden,version:4,confirmed:true});
  write(1,{action:'restore',task:hidden,version:5});
  assert(!has(6,hidden)&&has(7,hidden));
  assert.equal(read(1).tasks.find(t=>t.id===hidden).status,'done');
  set(id,{mode:'all'});
  assert(has(6)&&!has(6,hidden));
  assert.equal(s.get('PRAGMA foreign_key_check'),undefined);
});
test('创建人、负责人和管理员能调整可见范围，仅协作、验收或获准查看不能读取名单',t=>{
  const {read,write,spec}=fixture(t);
  const visibility={mode:'custom',people:[6],departments:[]};
  const {task}=write(5,{...spec,visibility,restricted:true},[{filename:'核对附件',bytes:5,key:'demo'}]);
  const row=id=>read(id).tasks.find(r=>r.id===task);
  const change={action:'visibility',task,version:1,visibility:{mode:'related'}};
  for(const id of [1,2,5,7]){
    assert(row(id).canSetVisibility);
    assert.deepEqual(row(id).visibility,visibility);
  }
  for(const id of [3,4,6]){
    assert.equal(row(id).canSetVisibility,false);
    assert.deepEqual(row(id).visibility,{mode:'restricted'});
    assert.throws(()=>write(id,{...change,creator:id,manager:true}),{status:403});
    assert.throws(()=>write(id,{...spec,...change,action:'edit'}),{status:403});
  }
  assert.equal(read(6).files.length,0);
  assert.throws(()=>write(5,{...change,action:'progress',body:'核对'}),{status:403});
  write(5,change);
  assert(!row(6));
  assert.equal(row(5).version,2);
  assert.throws(()=>write(1,{...change,visibility:{mode:'all'}}),{status:409});
  write(2,{action:'output',task,version:2,body:'交付清单'});
  assert.equal(row(5).status,'review');
  write(2,{...change,version:3,visibility:{mode:'all'}});
  assert.equal(row(6).status,'review');
  assert.equal(read(6).files.length,0);
  const source=read(3).events.find(e=>e.kind==='output').id;
  write(3,{action:'accept',task,source});
  write(2,{...change,version:row(5).version});
  assert.equal(row(5).status,'done');
  assert(!row(6));
  assert.deepEqual(read(5).events.filter(e=>e.kind==='visibility').map(e=>e.actor),[2,2,5]);
});
test('可见范围与任务编辑一起保存，版本只递增一次，遗漏字段保留原范围，错误整笔回滚',t=>{
  const {read,write,spec}=fixture(t);
  const staff=read(2),key=staff.audienceDepartments.find(d=>d.name==='交付部').key;
  assert(!staff.taskDepartments.some(d=>d.key===key));
  assert(staff.audienceDepartments.every(d=>!Object.hasOwn(d,'members')));
  const {task}=write(2,{...spec,visibility:{mode:'related'}}),row=id=>read(id).tasks[0];
  assert(!row(5));
  const edit={...spec,action:'edit',task,title:'已核对',version:1};
  const custom={mode:'custom',people:[],departments:[key]};
  assert.throws(()=>write(2,{...edit,visibility:{mode:'custom'}}),{status:400});
  assert.throws(()=>write(4,{...edit,visibility:custom,owner:5}),{status:403});
  assert.equal(row(2).title,spec.title);
  write(2,{...edit,visibility:custom});
  assert.deepEqual(row(2).visibility,custom);
  assert.equal(row(5).title,edit.title);
  assert.equal(row(5).version,2);
  assert.throws(()=>write(7,{...edit,visibility:{mode:'all'}}),{status:409});
  write(2,{...edit,version:2,brief:'补充说明'});
  assert.deepEqual(row(7).visibility,custom);
  write(7,{...edit,version:3,visibility:{mode:'related'}});
  assert(!row(5));
  const basics={action:'editBasics',task,version:4,title:edit.title,brief:edit.brief,priority:edit.priority};
  assert.throws(()=>write(3,{...basics,visibility:{mode:'all'}}),{status:403});
  assert.throws(()=>write(7,{...basics,priority:1,visibility:{mode:'custom',people:[999]}}),{status:400});
  assert.equal(row(2).risk,'normal');
  write(7,{...basics,visibility:{mode:'all'}});
  assert.equal(row(5).version,5);
  assert.equal(row(2).visibility,undefined);
  write(7,{...basics,version:5,visibility:{mode:'all'}});
  assert.equal(row(2).version,5);
  assert.deepEqual(read(2).events.filter(e=>e.kind==='visibility').map(e=>e.actor),[7,7,2]);
});
test('受限任务交接时可同步设置协作、验收人与可见范围，旧负责人立即失去管理权限',t=>{
  const {write,read,spec}=fixture(t);
  const {task}=write(5,{...spec,visibility:{mode:'related'}});
  const edit={...spec,action:'edit',task,owner:6,helpers:[],reviewer:4,requirements:'新标准',version:1,
    visibility:{mode:'custom',people:[3]}};
  write(2,edit);
  const row=id=>read(id).tasks.find(t=>t.id===task);
  assert.equal(row(2),undefined);
  assert.equal(row(6).creator,5);
  assert.equal(row(6).criteria,'新标准');
  assert.deepEqual(row(6).visibility.people,[3]);
  assert(row(6).canEdit&&row(6).canDelete&&row(6).canSetVisibility);
  assert(row(5).canEdit&&row(5).canDelete&&row(5).canSetVisibility);
  assert.deepEqual(row(5).visibility.people,[3]);
  for(const id of [2,3,4]){
    assert.throws(()=>write(id,{...edit,owner:id,version:2}),{status:403});
    assert.throws(()=>write(id,{action:'visibility',task,visibility:{mode:'all'},version:2}),{status:403});
    assert.throws(()=>write(id,{action:'delete',task,confirmed:true,version:2}),{status:403});
  }
  write(6,{action:'delete',task,confirmed:true,version:2});
  assert(!row(1));
});

test('关联任务、送审快照、目标、成果、历史搜索和跨任务日志均按可见范围返回',async t=>{
  const {s,read,write,create,set,member}=fixture(t);
  const src=create({title:'受限方案甲',reviewer:null},[{filename:'受限方案附件',bytes:15,key:'proof'}]);
  const dst=create({title:'公开交接',owner:5,reviewer:null,helpers:[]});
  write(1,{action:'link',kind:'before',task:dst,other:src,purpose:'受限方案说明'});
  write(2,{action:'output',task:src,version:2,body:'受限方案原文'});
  const output=s.get("SELECT id FROM events WHERE task=? AND kind='output'",src).id;
  const doc=saveKnowledge(s,member(1),{confirmed:true,title:'受限方案知识',body:'摘要',asUser:1,output});
  assert(knowledge(s,doc.id,member(6)));
  set(src,{mode:'related'});
  for(const all of [false,true]){
    const v=read(5,all);
    assert.deepEqual(v.tasks.map(t=>t.id),[dst]);
    assert(!v.more&&v.tasks[0].restrictedInput);
    assert.equal(v.files.length+v.links.length+v.adoptions.length+v.submissions.length,0);
    assert.equal(v.goals[0].total,1);
    assert(!JSON.stringify(v).includes('受限方案'));
  }
  assert.throws(()=>write(5,{action:'output',task:dst,version:2,body:'尝试提交'}),/受限的前置/);
  assert.throws(()=>write(5,{action:'comment',task:src,body:'尝试评论'}));
  assert.throws(()=>write(5,{action:'link',kind:'related',task:dst,other:src}));
  assert.throws(()=>write(5,{action:'adopt',task:dst,source:output}));
  assert.throws(()=>saveKnowledge(s,member(2),{confirmed:true,title:'追加知识',body:'摘要',asUser:2,output}));
  assert.throws(()=>knowledge(s,doc.id,member(5)));
  assert.equal(knowledge(s,null,member(6)).list.length,0);
  assert(!JSON.stringify(companyContext(s,'公司受限方案进展',member(5))).includes('受限方案'));
  const input={text:'全公司任务',now:today()+'T10:00',context:{sources:[]}};
  assert.deepEqual(taskLedger(s,member(5),input).artifact.rows.map(r=>r[0]),[dst]);
  assert.equal((await runOffice({s,me:member(5),route:{style:'relations'},input})).artifact,undefined);
  set(src,{mode:'custom',people:[5]});
  write(5,{action:'adopt',task:dst,source:output,body:'受限方案收据'});
  write(5,{action:'output',task:dst,version:3,body:'已交接'});
  assert(!JSON.stringify(read(6)).includes('受限方案'));
  assert.deepEqual(read(6).submissions[0].sources,[]);
  assert.deepEqual(read(5).submissions.find(v=>v.owner===5).sources,[output]);
});
test('收窄范围后，已有台账不能重新下载，旧对话、编号直达和生成中的回复会重新检查权限',async t=>{
  const {s,member,create,set}=fixture(t);
  const target=create();
  const me=member(5);
  const ask=(p,answer)=>converse(s,me,p,()=>me,null,async()=>answer);
  const {dialogue}=await ask({kind:'assistant',text:'导出任务清单到 Excel'},{intent:'ledger'});
  assert.equal(history(s,me,dialogue.id).turns[0].proposal.artifact.rows[0][0],target);
  await assert.rejects(converse(s,me,{kind:'task',target,text:'查询任务'},()=>me,null,async()=>{
    set(target,{mode:'related'});return {action:'answer',body:'过时答复'};
  }),/受限/);
  assert.throws(()=>history(s,me,dialogue.id));
  assert.equal(history(s,me).list.length,0);
  await assert.rejects(officeFile(s,me,dialogue.id,1),/没有找到/);
  await assert.rejects(ask({kind:'task',target,text:'查询内容'},{}),/选择任务/);
  await assert.rejects(ask({thread:dialogue.id,revision:1,text:'继续'},{}),/受限/);
  const reply=await ask({kind:'assistant',text:'#'+target+' 更新进展'},{intent:'task'});
  assert.deepEqual(reply.choices,[]);
});
test('个人日报和未显式引用来源的知识条目仍跟随任务的可见范围',async t=>{
  const {s,member,create,write,set}=fixture(t);
  const target=create(),me=member(5);
  write(5,{action:'comment',task:target,body:'核对信息'});
  const daily=await converse(s,me,{kind:'daily',text:'今日回顾'},()=>me,null,async()=>({body:'已记录'}));
  assert(daily.taskRefs.includes(target));
  const entry=saveKnowledge(s,me,{confirmed:true,asUser:5,title:'今日整理',body:'摘要',origin:daily.dialogue});
  assert(knowledge(s,entry.id,member(6)));
  set(target,{mode:'related'});
  assert.throws(()=>history(s,me,daily.dialogue.id));
  assert.throws(()=>knowledge(s,entry.id,member(6)));
  set(target,{mode:'all'});
  assert(knowledge(s,entry.id,member(6)));
});
