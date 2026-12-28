// Optional wall-clock integration check. No browser and no application requests.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import {openStore} from '../db.mjs';
import {workflowAction} from '../workflows.mjs';
import {act} from '../work.mjs';
import {randomUUID} from 'node:crypto';

test('服务独立计时派发，关闭重开后同一时刻不重复派发', {timeout:115000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'station-clock-')),s=openStore(dir,true);
  let child;
  const stop=async()=>{
    if(child?.exitCode===null&&child.signalCode===null){child.kill();await once(child,'exit')}
  };
  t.after(async()=>{await stop();s.db.close();rmSync(dir,{recursive:true,force:true})});
  const start=async()=>{
    child=spawn(process.execPath,['--disable-warning=ExperimentalWarning','server.mjs','--demo'],{
      cwd:join(import.meta.dirname,'..'),env:{WORK_DIR:dir,PORT:'0'},stdio:['ignore','pipe','inherit']});
    await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw Error('startup failed')})]);
  };
  for(const id of [1,2])s.run("INSERT INTO people(id,login,name,team,password,manager) VALUES(?,?,?,'测试','',?)",id,'u'+id,'成员'+id,+(id===2));
  const admin={id:2,manager:1};
  const n={owner:1,reviewer:2,title:'库存核对',brief:'查实',deliverable:'清单',criteria:'有记录',priority:2,hours:2};
  await start();
  const slot=new Date(Date.now()+28800000+65000).toISOString().slice(0,16);
  const definition={name:'一次触发测试',schedule:{kind:'once',start:slot},nodes:[{...n,id:1},{...n,id:2,title:'复核差异'}],edges:[{src:1,dst:2}]};
  s.tx(()=>workflowAction(s,admin,{action:'save',definition,enabled:true,asUser:2}));
  s.tx(()=>act(s,{id:1},{action:'create',asUser:1,request:randomUUID(),owners:[1,2],title:'日常清点',brief:'盘点',
    requirements:'提交记录',priority:2,repeat:{start:slot,interval:1,unit:'day',dueDays:1}}));
  const count=()=>s.get('SELECT count(*) n FROM tasks').n;
  assert.equal(count(),0);
  const end=Date.parse(slot+'+08:00')+24000;
  while(count()<3&&Date.now()<end)await wait(750);
  assert.equal(count(),3);
  assert.deepEqual(s.all('SELECT owner FROM scheduled_tasks WHERE slot=? ORDER BY owner',slot).map(r=>r.owner),[1,2]);
  assert(s.get('SELECT nextAt FROM task_schedules').nextAt>slot);
  const run=s.get('SELECT * FROM workflow_runs');
  assert.equal(run.slot,slot);
  assert.equal(run.at,slot);
  assert.equal(s.get('SELECT nextAt FROM workflows').nextAt,null);
  await stop();
  await start();
  assert.equal(count(),3);
  assert.equal(s.get('SELECT count(*) n FROM workflow_runs').n,1);
  assert.equal(s.get('SELECT node FROM workflow_steps').node,1);
});
