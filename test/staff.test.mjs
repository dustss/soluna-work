import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync,spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {openStore,hashPassword,token} from '../db.mjs';
import {authenticate,administer,register} from '../accounts.mjs';
import {staffImports,planStaff,readStaff} from '../staff.mjs';

const mobile='13800000001',password=token();
const csv=(str)=>readStaff('员工.CSV',Buffer.from(str));
function workspace(t){
  const dir=mkdtempSync(join(tmpdir(),'staff-test-'));
  const s=openStore(dir);
  s.run("INSERT INTO people(login,name,team,manager,password) VALUES(?,'测试管理员','',1,?)",mobile,hashPassword(password));
  t.after(()=>{s.db.close();rmSync(dir,{recursive:true,force:true})});
  return {dir,s,store:staffImports(s),manager:()=>s.get('SELECT * FROM people WHERE id=1')};
}
function xlsx(){
  // Simulate the multi-line instructions, shared strings and actual WeCom header layout.
  return execFileSync(process.env.STATION_PYTHON||'python3',['-I','-B','-c',`
from zipfile import ZipFile,ZIP_DEFLATED
from io import BytesIO
import sys
out=BytesIO()
with ZipFile(out,'w',ZIP_DEFLATED) as z:
 z.writestr('xl/workbook.xml','<workbook xmlns:r="urn:id"><sheets><sheet name="成员列表" r:id="1"/></sheets></workbook>')
 z.writestr('xl/_rels/workbook.xml.rels','<Relationships><Relationship Id="1" Target="/xl/worksheets/sheet1.xml"/></Relationships>')
 z.writestr('xl/sharedStrings.xml','<sst><si><t>姓名</t></si><si><r><t>手</t></r><r><t>机</t></r></si></sst>')
 z.writestr('xl/worksheets/sheet1.xml','''<worksheet><sheetData>
 <row r="1"><c r="A1" t="inlineStr"><is><t>填写说明</t></is></c></row>
 <row r="10"><c r="A10" t="s"><v>0</v></c><c r="E10" t="str"><v>部门</v></c><c r="G10" t="s"><v>1</v></c><c r="N10" t="str"><v>禁用状态</v></c></row>
 <row r="11"><c r="A11" t="str"><v>示例甲</v></c><c r="B11" t="str"><v>不读取工号</v></c><c r="G11"><v>1.3800000011E10</v></c></row>
 <row r="12"><c r="A12" t="str"><v>示例乙</v></c><c r="G12"><f>1+1</f><v>13800000012</v></c></row>
 <row r="13" hidden="1"><c r="A13" t="str"><v>不读取</v></c></row>
 <row r="14"><c r="A14" t="str"><v>示例丙</v></c><c r="G14"><v>13800000014</v></c><c r="N14" t="str"><v>已禁用</v></c></row>
 </sheetData></worksheet>''')
sys.stdout.buffer.write(out.getvalue())`]);
}
test('企微工作簿识别第十行表头，手机号保真，跳过隐藏行、禁用和公式',async()=>{
  const b=await readStaff('表.xlsx',xlsx());
  assert.equal(b.sheet,'成员列表');
  assert.deepEqual(b.rows.map(r=>r.line),[11,12,14]);
  assert.equal(b.rows[0].login,'13800000011');
  assert.match(b.rows[1].block,/公式/);assert.match(b.rows[2].block,/在职/);
  assert(!JSON.stringify(b).includes('不读取'));
  await assert.rejects(readStaff('corrupt.xlsx',Buffer.from('bad')),/读取失败/);
  assert.throws(()=>readStaff('bad.xls',Buffer.from('bad')),/另存/);
  await assert.rejects(csv('姓名,账号\n同事,13800000000'),/手机号/);
  await assert.rejects(csv('姓名,手机,手机号\n甲,123,123'),/多个/);
  await assert.rejects(csv('姓名,手机\n'+'甲,13800000000\n'.repeat(101)),/100/);
});
test('按完整手机号匹配，区分同名、重复、待审核、停用和缺号，禁止无手机号注册',async t=>{
  const {s,manager}=workspace(t);
  const temp=s.tx(()=>administer(s,manager(),{action:'member',name:'同名',login:'13800000002'}));
  assert(temp.temporary);s.run('UPDATE people SET active=0 WHERE id=2');
  await assert.rejects(register(s,{name:'同事',password}),/手机号/);
  await assert.rejects(register(s,{name:'同事',login:'admin',password}),/手机号/);
  await register(s,{name:'申请',login:'13800000003',password});
  const b=await csv('\uFEFF姓名（必填）,手机号码,所在部门,管理员\n其他,13800000001,运营,是\n同名,13800000002,,否\n申请,13800000003,,否\n无号,,,\n甲,138****0006,,\n乙,13800000007,,\n丙,13800000007,,\n同名,１３８０００００００８,,是\n示例,1.38E+10,,');
  const plan=planStaff(s,b.rows);
  assert.deepEqual(plan.map(r=>r.error),['该号码已绑定其他姓名','已有停用账号','已有待审核申请','缺少手机号','仅限 11 位手机号','表内手机号重复','表内手机号重复','','仅限 11 位手机号']);
  assert.match(plan[7].hint,/同名/);
  const bad=await csv('姓名,手机\n带国际区号,+8613800000017\n特殊前缀,008613800000017\n分隔,138-0000-0017\n空格,138 0000 0017');
  assert(planStaff(s,bad.rows).every(r=>r.error==='仅限 11 位手机号'));
  assert(!('manager' in plan[7]));
});
test('预览绑定会话，修订后旧预览失效，开户需确认，防重放及并发冲突，全批回滚',async t=>{
  const {s,manager,store}=workspace(t);
  const src=await csv('姓名,手机\n甲,13800000007\n乙,');
  const before=store.preview('a',src),p={id:before.id,selected:[0,1],confirmed:true};
  assert.equal(s.get('SELECT COUNT(*) n FROM people').n,1);
  await assert.rejects(store.confirm('b',p,manager),/失效/);
  await assert.rejects(store.confirm('a',p,manager),/只选择/);
  const next=store.revise('a',{id:p.id,changes:[{index:1,login:'13800000008',name:'乙',team:'财务',manager:true}]});
  await assert.rejects(store.confirm('a',p,manager),/失效/);
  p.id=next.id;
  await assert.rejects(store.confirm('a',{...p,confirmed:false},manager),/核对/);
  await assert.rejects(store.confirm('a',{...p,selected:[0,0]},manager),/核对/);
  await assert.rejects(store.confirm('a',p,()=>({manager:0,active:1})),/管理员/);
  const request=store.confirm('a',p,manager);
  await assert.rejects(store.confirm('a',p,manager),/批次/);
  s.run("INSERT INTO registrations(login,name,team,password,submitted) VALUES('13800000008','乙','','',?)",Date.now());
  await assert.rejects(request,/变动/);
  assert.equal(s.get('SELECT COUNT(*) n FROM people').n,1);
  s.run('DELETE FROM registrations');
  const revoke=store.confirm('a',p,manager);
  s.run('UPDATE people SET manager=0 WHERE id=1');
  await assert.rejects(revoke,/管理员/);
  s.run('UPDATE people SET manager=1 WHERE id=1');
  const {issued}=await store.confirm('a',p,manager);
  await assert.rejects(store.confirm('a',p,manager),/失效/);
  assert.equal(issued.length,2);
  assert.notEqual(issued[0].temporary,issued[1].temporary);
  const accounts=s.all('SELECT * FROM people WHERE id>1');
  assert(accounts.every(r=>!r.manager&&r.active));
  assert.equal(accounts[1].team,'财务');
  const audit=s.all('SELECT * FROM account_history');
  assert.equal(audit.length,2);
  for(const row of issued){
    assert(!JSON.stringify(audit).includes(row.login));
    assert(!JSON.stringify([accounts,audit]).includes(row.temporary));
    assert.deepEqual(await authenticate(s,{login:row.login,password:row.temporary}),{changeRequired:true});
  }
  assert(store.preview('a',next).rows.every(row=>row.error==='已开户'));
});
test('员工导入 HTTP 权限、首次改密、手机号去重和管理员视角隔离',async t=>{
  const {dir,s}=workspace(t);
  const probe=createServer().listen(0,'127.0.0.1');await once(probe,'listening');
  const port=String(probe.address().port);
  await new Promise(resolve=>probe.close(resolve));
  const origin='http://127.0.0.1:'+port;
  const child=spawn(process.execPath,['server.mjs'],{cwd:join(import.meta.dirname,'..'),env:{PATH:process.env.PATH,STATION_PYTHON:process.env.STATION_PYTHON,PORT:port,WORK_DIR:dir},stdio:['ignore','pipe','inherit']});
  try{
    await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw Error('failed to start')})]);
    async function api(path,body,cookie='',status=200){
      const form=body instanceof FormData;
      const r=await fetch(origin+'/api/'+path,{method:body?'POST':'GET',headers:{origin,cookie,'X-Soluna':'1',...(!form?{'Content-Type':'application/json'}:{})},body:form?body:body?JSON.stringify(body):undefined});
      const data=await r.json();
      assert.equal(r.status,status,path+' '+(data.error||''));
      assert.equal(r.headers.get('cache-control'),'no-store');
      return {...data,cookie:r.headers.get('set-cookie')?.split(';')[0]};
    }
    const a=(await api('login',{login:mobile,password})).cookie;
    const form=new FormData();
    form.append('files',new Blob([xlsx()]),'企微.xlsx');form.append('data','{}');
    await api('staff/preview',form,'',401);
    await api('view',{employee:true},a);
    await api('staff/preview',form,a,403);
    await api('view',{employee:false},a);
    const b=await api('staff/preview',form,a);
    const q={id:b.id,selected:[0],confirmed:true,login:mobile,manager:true};
    const out=await api('staff/confirm',q,a);
    await api('staff/confirm',q,a,409);
    const creds={login:out.issued[0].login,password:out.issued[0].temporary};
    const first=await api('login',creds);
    assert(first.changeRequired&&!first.cookie);
    const u=(await api('login',{...creds,newPassword:token()})).cookie;
    await api('login',creds,'',400);
    await api('staff/preview',form,u,403);await api('staff/confirm',q,u,403);
    const state=await api('state',null,u);
    assert(!state.accounts&&!JSON.stringify(state).includes(mobile));
    assert.equal(s.get('SELECT manager FROM people WHERE id=2').manager,0);
    assert((await api('staff/preview',form,a)).rows.every(r=>r.error));
  }finally{
    if(child.exitCode===null){child.kill();await once(child,'exit')}
  }
});
