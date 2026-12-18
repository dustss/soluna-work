import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore,today} from '../db.mjs';
import {seed} from '../demo.mjs';
import {act,state} from '../work.mjs';
function run(t){
  const dir=mkdtempSync(join(tmpdir(),'soluna-test-'));
  const s=openStore(dir,true);seed(s);
  t.after(()=>{s.db.close();rmSync(dir,{recursive:true})});
  const user=id=>s.get('SELECT * FROM people WHERE id=?',id);
  const go=(who,action,p={},f=[])=>s.tx(()=>act(s,user(who),{
    ...(action==='output'?{version:s.get('SELECT version FROM tasks WHERE id=?',p.task).version}:{}),...p,action},f,false));
  const sample={title:'提交客户清单',brief:'订单',deliverable:'客户清单',criteria:'列出日期',owner:1,reviewer:2,priority:1,due:today(1),helpers:[3]};
  const id=go(2,'create',sample).task;
  return {s,user,go,sample,id};
}
test('派单、协作、延期说明和验收回执，重复验收无效',t=>{
  const {s,go,user,id,sample}=run(t);
  const delegated=go(3,'create',sample).task;
  assert.equal(s.get('SELECT owner FROM tasks WHERE id=? AND creator=3',delegated).owner,1);
  assert.throws(()=>go(3,'edit',{...sample,task:id,version:1,owner:3}),{status:403});
  const body='物料未到，预计延期 1 天';
  assert.throws(()=>go(1,'extension',{task:id,body,proposed:today(2)}),/更新进展/);
  go(1,'progress',{task:id,body});
  assert(!s.get('SELECT 1 FROM requests WHERE task=?',id));
  assert.equal(s.get('SELECT due FROM tasks WHERE id=?',id).due,sample.due);
  assert.equal(s.get('SELECT originalDue FROM tasks WHERE id=?',id).originalDue,sample.due);
  go(3,'progress',{task:id,body:'备齐材料',minutes:120});
  go(1,'output',{task:id,body:'最终交付'});
  const out=s.get("SELECT * FROM events WHERE task=? AND kind='output'",id);
  assert.throws(()=>go(1,'accept',{task:id,source:out.id}));
  go(2,'accept',{task:id,source:out.id});
  assert.throws(()=>go(2,'accept',{task:id,source:out.id}));
  const view=state(s,user(1),true);
  assert.equal(view.tasks.find(t=>t.id===id).status,'done');
  const receipts=view.events.filter(e=>e.kind==='accept'&&e.source===out.id);
  assert.deepEqual(receipts.map(e=>[e.actor,e.target]),[[2,1]]);
  assert.equal(view.events.find(e=>e.kind==='progress'&&e.task===id).minutes,120);
  assert(!('wallet' in view||'ledger' in view));
  assert.equal(s.get("SELECT 1 FROM sqlite_master WHERE name='credits'"),undefined);
  assert(!s.all('PRAGMA table_info(requests)').some(c=>c.name==='cost'));
});
test('子任务、受限材料和负责人移交',t=>{
  const {s,user,go,id,sample}=run(t);
  const sub=go(2,'create',{...sample,parent:id,owner:3,reviewer:3,mode:'self',risk:'low',grant:true}).task;
  assert.throws(()=>go(1,'output',{task:id,body:'未完成'}));
  go(3,'output',{task:sub,checked:['列出日期']});
  go(3,'material',{task:id,body:'输入',restricted:true},[{filename:'test.pdf',key:'test',bytes:1}]);
  assert.equal(state(s,user(4),true).files.length,0);
  assert.equal(state(s,user(3),true).files.length,1);
  go(2,'edit',{...sample,task:id,owner:4,version:1});
  assert.throws(()=>go(1,'output',{task:id,body:'提交'}));
  assert.equal(s.get('SELECT owner FROM tasks WHERE id=?',id).owner,4);
  assert.equal(s.get("SELECT actor FROM events WHERE task=? AND kind='output'",sub).actor,3);
});
test('阻塞与求助只写入进展，保留协作权限、附件和工时，不生成申请',t=>{
  const {go,s,user,id}=run(t);
  const p={task:id,body:'盘点受阻，需要仓库同事复核数量。',minutes:12,target:4,needed:today(1)+'T10:00'};
  assert.throws(()=>go(1,'help',p),/更新进展/);
  assert.throws(()=>go(4,'progress',p),e=>e.status===403);
  go(3,'progress',p,[{filename:'清点记录.txt',key:'progress',bytes:16}]);
  const view=state(s,user(1),true);
  const e=view.events.find(e=>e.task===id&&e.kind==='progress');
  assert.deepEqual([e.actor,e.body,e.minutes,e.target],[3,p.body,12,null]);
  assert.equal(view.files[0].event,e.id);
  assert.equal(view.tasks.find(t=>t.id===id).status,'doing');
  assert(!s.get("SELECT 1 FROM requests WHERE kind='help'"));
  assert(!s.get('SELECT 1 FROM support'));
  go(1,'output',{task:id,body:'已复核'});
  assert.equal(s.get('SELECT status FROM tasks WHERE id=?',id).status,'review');
});
test('问题采纳和文字感谢保留来源、权限和去重',t=>{
  const {go,s,user,id}=run(t);
  go(3,'question',{task:id,body:'确认数量？'});
  const ev=s.get("SELECT * FROM events WHERE task=? AND kind='question'",id);
  assert.throws(()=>go(4,'recognize',{task:id,source:ev.id,body:'无权认可'}));
  assert.throws(()=>go(3,'thanks',{task:id,source:ev.id,body:'感谢自己'}));
  go(2,'recognize',{task:id,source:ev.id,body:'发现风险'});
  assert.throws(()=>go(1,'recognize',{task:id,source:ev.id,body:'再次认可'}),/已得到认可/);
  go(1,'thanks',{task:id,source:ev.id,body:'感谢协助'});
  assert.throws(()=>go(1,'thanks',{task:id,source:ev.id,body:'重复感谢'}),/已经感谢/);
  const replies=state(s,user(3),true).events.filter(e=>e.source===ev.id);
  assert.deepEqual(replies.map(e=>[e.kind,e.actor,e.target,e.body]),[
    ['thanks',1,3,'感谢协助'],['recognize',2,3,'发现风险']]);
});
test('旧求助和承诺保留在历史中，不产生待办，不可再操作，也不影响提交与验收',t=>{
  const {go,s,user,id}=run(t);
  s.db.exec(`ALTER TABLE requests ADD COLUMN cost INTEGER DEFAULT 0;
    CREATE TABLE credits(id INTEGER PRIMARY KEY,person INTEGER,actor INTEGER,event INTEGER,
      kind TEXT,xp INTEGER,delta INTEGER,note TEXT,at TEXT);
    INSERT INTO credits VALUES(1,1,2,NULL,'完成',10,10,'历史记录','2026-12-01')`);
  const before=s.all('SELECT * FROM credits');
  const ev=s.event(id,1,'help','请协助',0,3);
  const request=s.insert("INSERT INTO requests(task,event,applicant,kind,cost) VALUES(?,?,1,'help',3)",id,ev);
  const commitment=s.event(id,3,'commit','已安排复核',0,1,ev);
  s.run('INSERT INTO support(request,provider,commitment) VALUES(?,3,?)',request,commitment);
  s.run("INSERT INTO attachments(event,filename,key,bytes) VALUES(?,'旧材料.txt','old-file',12)",ev);
  for(const [actor,action] of [[3,'commit'],[1,'withdraw'],[2,'reject'],[2,'resolve'],[1,'resolve']]){
    assert.throws(()=>go(actor,action,{task:id,request,body:'处理',promised:today(1)+'T12:00'}));
  }
  assert.throws(()=>go(1,'help',{task:id,body:'需要复核',cost:99}),/更新进展/);
  assert(!state(s,user(2),true).requests.some(r=>r.task===id));
  go(3,'material',{task:id,body:'资料'});
  const source=s.get("SELECT id FROM events WHERE task=? AND kind='material'",id).id;
  go(1,'thanks',{task:id,source,body:'谢谢复核',coins:20});
  go(2,'recognize',{task:id,source,body:'已使用'});
  go(1,'output',{task:id,body:'最终交付'});
  go(2,'accept',{task:id,source:s.get("SELECT id FROM events WHERE task=? AND kind='output'",id).id});
  const view=state(s,user(1),true,true);
  assert(!('wallet' in view||'ledger' in view));
  assert(view.requests.every(req=>!('cost' in req)));
  assert(view.events.some(e=>e.id===ev&&e.body==='请协助'));
  assert(view.events.some(e=>e.id===commitment&&e.source===ev));
  assert(view.files.some(f=>f.event===ev&&f.filename==='旧材料.txt'));
  assert.equal(s.get('SELECT commitment FROM support WHERE request=?',request).commitment,commitment);
  assert.equal(s.get('SELECT status FROM requests WHERE id=?',request).status,'open');
  assert.equal(view.tasks.find(t=>t.id===id).status,'done');
  assert.deepEqual(s.all('SELECT * FROM credits'),before);
  assert.equal(s.get('SELECT cost FROM requests WHERE id=?',request).cost,3);
});
