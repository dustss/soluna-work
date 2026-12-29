// Standalone large-file test. Use a sparse input and an isolated loopback demo.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,openAsBlob,readdirSync,rmSync,truncateSync,writeFileSync,appendFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

async function digest(stream){
  const hash=createHash('sha256');
  for await(const chunk of stream)hash.update(chunk);
  return hash.digest('hex');
}

test('200 MB 附件实际上传和下载一致，超限整批拒绝，失败不留文件',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'station-upload-'));
  const probe=createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port=String(probe.address().port),origin='http://127.0.0.1:'+port;
  await new Promise(done=>probe.close(done));
  const server=spawn(process.execPath,['--disable-warning=ExperimentalWarning','server.mjs','--demo'],{
    cwd:join(import.meta.dirname,'..'),env:{WORK_DIR:dir,PORT:port,SITE_ORIGIN:origin},stdio:['ignore','pipe','inherit']});
  t.after(async()=>{
    if(server.exitCode===null){server.kill();await once(server,'exit')}
    rmSync(dir,{recursive:true,force:true});
  });
  await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('startup failed')})]);
  const login=async login=>{
    const r=await fetch(origin+'/api/login',{method:'POST',headers:{origin,'X-Soluna':'1','Content-Type':'application/json'},
      body:JSON.stringify({login})});
    assert.equal(r.status,200);
    return r.headers.get('set-cookie').split(';')[0];
  };
  const user=await login('lin'),admin=await login('chen');
  async function post(path,cookie,data,files,status=200){
    const body=new FormData();
    for(const [i,file] of files.entries())body.append('files',file,'测试-'+i+'.bin');
    body.set('data',JSON.stringify(data));
    const r=await fetch(origin+'/api/'+path,{method:'POST',headers:{origin,cookie,'X-Soluna':'1'},body});
    const result=await r.json();
    assert.equal(r.status,status,path+' '+(result.error||''));
    if(status===413)assert.match(result.error,/200 MB/);
    return result;
  }
  const max=200*1024**2,input=join(dir,'input.bin');
  writeFileSync(input,'start');
  truncateSync(input,max-3);
  appendFileSync(input,'end');
  const file=await openAsBlob(input),one=new Blob(['x']);
  const progress={action:'progress',task:2,body:'附件测试'};
  await post('action',user,progress,[file]);
  const state=await (await fetch(origin+'/api/state',{headers:{cookie:user}})).json();
  const saved=state.files.find(f=>f.filename==='测试-0.bin');
  assert.equal(saved.bytes,max);
  const download=await fetch(origin+'/files/'+saved.id,{headers:{cookie:user}});
  assert.equal(download.status,200);
  assert.equal(await digest(download.body),await digest(file.stream()));
  const files=()=>readdirSync(join(dir,'files')).sort();
  const before=files();
  const upload={action:'file-upload',asUser:2,visibility:{mode:'admins'}};
  await post('files',admin,upload,[file,one],413);
  await post('action',user,progress,Array(7).fill(one),413);
  await post('action',user,{action:'invalid'},[one],400);
  assert.deepEqual(files(),before);
  const issue={action:'issue-create',asUser:1,policyVersion:1,body:'样品包装情况',original:'包装检查'};
  const {issue:id}=await post('issues',user,issue,[file.slice(0,max-5),...Array(5).fill(one)]);
  const result=await (await fetch(origin+'/api/issues?id='+id,{headers:{cookie:user}})).json();
  const batch=result.issue.events[0].files;
  assert.equal(batch.length,6);
  assert.equal(batch.reduce((n,f)=>n+f.bytes,0),max);
  const {ids}=await post('files',admin,upload,[one]);
  await post('files',admin,{action:'file-edit',id:ids[0],asUser:2,version:1},[file]);
  const res=await fetch(origin+'/files/'+ids[0],{headers:{cookie:admin}});
  assert.equal(res.status,200);
  assert.equal(await digest(res.body),await digest(file.stream()));
  assert.equal((await fetch(origin+'/files/'+ids[0],{headers:{cookie:user}})).status,404);
});
