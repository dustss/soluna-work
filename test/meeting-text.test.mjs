import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('全文预览读取首尾、核对后批量入库、保留原件与管理员权限',async t=>{
  const beginning='采购周宁下周一交寄样确认表，缺货另标。';
  const ending='最终安排：李青下周三完成包装复核。';
  const text=`${beginning}\n${'这一段只是会上说明的背景，无需跟进。\n'.repeat(2200)}${ending}\n`;
  assert.ok(Buffer.byteLength(text)>65536&&text.length<100000);
  const items=[
    {title:'提交寄样确认表',team:'采购',detail:'缺货另标',owner:'周宁',due:'下周一',quotes:[beginning]},
    {title:'完成包装复核',owner:'原文没有此人',due:'明天',status:'进行中',quotes:[ending]}
  ];
  const module=`import assert from 'node:assert/strict';
    globalThis.fetch=async(url,options)=>{
      assert.equal(url,'https://api.deepseek.com/chat/completions');
      const request=JSON.parse(options.body);
      assert.deepEqual(request.response_format,{type:'json_object'});
      const {text}=JSON.parse(request.messages[1].content);
      if(text==='仅介绍背景')return Response.json({choices:[{message:{content:'{"items":[]}'}}]});
      if(text==='测试模型截断')return Response.json({choices:[{finish_reason:'length',message:{content:'{"items":[]}'}}]});
      assert.equal(text,${JSON.stringify(text)});
      return Response.json({choices:[{message:{content:${JSON.stringify(JSON.stringify({items}))}}}]});
    };`;
  const dir=mkdtempSync(join(tmpdir(),'station-meeting-text-'));
  const keyFile=join(dir,'fixture-key'),modelFixture=join(dir,'model-fixture.mjs');
  writeFileSync(keyFile,'sk-fixture-for-meeting-text');
  writeFileSync(modelFixture,module);
  const probe=createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port=probe.address().port,origin='http://127.0.0.1:'+port;
  await new Promise(resolve=>probe.close(resolve));
  const app=spawn(process.execPath,['--disable-warning=ExperimentalWarning','--import',modelFixture,'server.mjs','--demo','--drafts'],{
    cwd:join(import.meta.dirname,'..'),env:{WORK_DIR:dir,PORT:String(port),STATION_DEEPSEEK_KEY_FILE:keyFile},stdio:['ignore','pipe','inherit']});
  const exited=once(app,'exit');
  t.after(async()=>{
    if(app.exitCode===null){app.kill();await exited;}
    rmSync(dir,{recursive:true,force:true});
  });
  await Promise.race([once(app.stdout,'data'),exited.then(()=>{throw Error('service did not start');})]);

  async function api(path,cookie,payload,status=200){
    const res=await fetch(origin+path,{method:payload?'POST':'GET',
      headers:{cookie,Origin:origin,'X-Soluna':'1','Content-Type':'application/json'},body:payload&&JSON.stringify(payload)});
    assert.equal(res.status,status,`${path} 应返回 ${status}`);
    return res;
  }
  async function signIn(login){
    const res=await api('/api/login','',{login});
    return res.headers.get('set-cookie').split(';')[0];
  }
  const [manager,member]=await Promise.all([signIn('chen'),signIn('lin')]);
  const preview='/api/meeting-text/preview',confirm='/api/meeting-text/confirm';
  const state=async cookie=>await (await api('/api/state',cookie)).json();
  const before=await state(manager);
  const input={asUser:before.me,text,name:'寄样跟进会'};
  const other=await state(member);
  assert.equal(before.meetingTextLimit,100000);
  assert.equal(other.meetingTextLimit,undefined);
  await api(preview,'',input,401);
  await api(preview,member,{...input,asUser:other.me},403);
  await api(confirm,member,{...input,asUser:other.me},403);
  await api(preview,manager,{...input,asUser:other.me},409);
  await api(preview,manager,{...input,text:'甲'.repeat(100001)},400);
  await api(preview,manager,{...input,text:'测试模型截断'},422);
  const empty=await (await api(preview,manager,{...input,text:'仅介绍背景'})).json();
  assert.deepEqual(empty.rows,[]);
  const {hash,rows}=await (await api(preview,manager,input)).json();
  assert.deepEqual(rows.map(r=>[r.owner,r.due,r.quotes]),[['周宁','下周一',[beginning]],['','',[ending]]]);
  assert.deepEqual((await state(manager)).meetings,before.meetings);

  const checked={...input,hash,rows:[rows[0],{...rows[1],title:'复核包装样品',owner:'李青',due:'下周三'}]};
  await api(confirm,manager,{...checked,text:text+'另一场会议'},409);
  await api(confirm,manager,{...checked,rows:[rows[0],{...rows[1],quotes:['原文里没有这句话']}]},400);
  assert.deepEqual((await state(manager)).batches,before.batches);
  const receipts=await Promise.all([checked,checked].map(async p=>await (await api(confirm,manager,p)).json()));
  const saved=receipts.find(r=>r.saved===2);
  assert.ok(saved?.batch);
  assert.equal(receipts.find(r=>r.previous)?.previous,saved.batch);
  const archive='/archive/batch/'+saved.batch;
  assert.equal(await (await api(archive,manager)).text(),text);
  await api(archive,member,undefined,403);
  const after=await state(manager),records=after.meetings.filter(m=>m.versions[0].batch===saved.batch);
  assert.deepEqual(records.map(m=>[m.task,m.versions[0].record.title]),[[null,'提交寄样确认表'],[null,'复核包装样品']]);
  assert.deepEqual(records[1].versions[0].record.notes,[{cell:'会议原文',body:ending}]);
  assert.deepEqual(after.tasks,before.tasks);
  assert.equal((await state(member)).meetings,undefined);
  assert.equal((await (await api(preview,manager,input)).json()).previous,saved.batch);
});
