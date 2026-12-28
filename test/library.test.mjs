import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore,today} from '../db.mjs';
import {act,state} from '../work.mjs';
import {downloadFile,manageFiles} from '../library.mjs';
import {companyContext,saveKnowledge} from '../knowledge.mjs';

const file=(key,filename=key+'.txt')=>({key,filename,bytes:8});
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'station-library-'));
  const s=openStore(dir,true);
  t.after(()=>{s.db.close();rmSync(dir,{recursive:true,force:true})});
  for(let i=1;i<=7;i++)s.run('INSERT INTO people(id,login,name,team,manager,password) VALUES(?,?,?,?,?,?)',
    i,'test'+i,'同事'+i,i<5?'产品':'仓库',+(i===1||i===7),'');
  const user=id=>s.get('SELECT id,manager FROM people WHERE id=?',id);
  const read=(id,all=true)=>state(s,user(id),true,all);
  const download=(id,key,original)=>downloadFile(s,user(id),key,original);
  const taskAction=(id,p,files=[])=>s.tx(()=>act(s,user(id),p,files,true));
  const save=(p,files=[],id=1)=>s.tx(()=>manageFiles(s,user(id),{asUser:id,...p},files));
  const create=(options,files=[])=>taskAction(2,{action:'create',title:'不公开的任务名称',brief:'保密目标',owner:2,
    priority:2,due:today(2),helpers:[3],requirements:'填写标准',...options},files).task;
  const edit=(id,version,visibility)=>save({action:'file-edit',id,version,visibility});
  return {dir,s,user,read,download,taskAction,save,create,edit};
}

test('文件可跨过来源任务和原附件限制单独授权，也可排除上传人、负责人和协作人，切回沿用可还原',t=>{
  const {s,read,download,taskAction,create,edit}=fixture(t);
  const task=create({restricted:true,visibility:{mode:'related'}},[file('first'),file('second')]);
  const [a,b]=read(1).files;
  assert.equal(a.visibility.mode,'inherit');
  assert.deepEqual(read(5).files,[]);
  assert(!download(5,a.id));
  assert(download(3,a.id));
  edit(a.id,0,{mode:'custom',people:[5]});
  for(const all of [false,true]){
    const r=read(5,all);
    assert.equal(r.files.length,1);
    assert.equal(r.files[0].event,null);
    assert.equal(r.tasks.length+r.events.length,0);
    assert(!/不公开的任务名称|保密目标|second.txt/.test(JSON.stringify(r)));
    assert.deepEqual(Object.keys(r.files[0]).sort(),['bytes','event','filename','id','replaced','restricted','uploaded','uploader']);
  }
  assert.deepEqual(download(5,a.id),file('first'));
  assert(!download(5,b.id)&&!download(6,a.id));
  for(const viewer of [2,3]){
    assert.equal(read(viewer).tasks.length,1);
    assert.deepEqual(read(viewer).files.map(f=>f.id),[b.id]);
    assert(!download(viewer,a.id));
  }
  edit(a.id,1,{mode:'all'});
  assert(download(6,a.id));
  taskAction(2,{action:'visibility',task,version:1,visibility:{mode:'all'}});
  assert.equal(read(5).files[0].event,a.event);
  edit(a.id,2,{mode:'admins'});
  assert(download(1,a.id)&&download(7,a.id)&&!download(2,a.id)&&!download(5,a.id));
  edit(a.id,3,{mode:'inherit'});
  assert(download(2,a.id)&&download(3,a.id)&&!download(5,a.id));
  assert.equal(s.get('SELECT version FROM tasks').version,2);
  assert.deepEqual(read(2).files.map(f=>f.filename),['first.txt','second.txt']);
});
test('独立上传可按部门和员工多选、跟随转岗、单独收紧，管理员名单和存储键不会返回普通成员',t=>{
  const {s,read,download,edit,save}=fixture(t);
  const dept=read(1).audienceDepartments.find(g=>g.name==='仓库').key;
  const visibility={mode:'custom',people:[4],departments:[dept]};
  const {ids:[a,b]}=save({action:'file-upload',visibility},[file('readme'),file('extra')]);
  assert.equal(read(1).tasks.length,0);
  assert.equal(read(1).files[0].uploader,1);
  assert.deepEqual(read(1).files[0].visibility,visibility);
  for(const id of [4,5,6,7])assert(download(id,a)&&download(id,b));
  assert.equal(read(3).files.length,0);
  s.run("UPDATE people SET team='产品' WHERE id=5");
  assert(!download(5,a));
  edit(a,1,{mode:'all'});
  assert(download(5,a)&&!download(5,b));
  assert(!read(4).files.some(f=>f.visibility||f.key||f.editor));
  assert(!Object.hasOwn(read(4),'deletedFiles'));
  assert.throws(()=>edit(a,2,{mode:'inherit'}),{status:400});
});
test('替换、改名、删除与恢复按文件版本校验，保留交付快照和原件，旧链接跟随权限及回收站',t=>{
  const {s,user,read,download,save,create,taskAction}=fixture(t);
  const task=create({fileRequired:true});
  taskAction(2,{action:'output',task,version:1,body:'交付专用说明'},[file('original')]);
  const before=read(1),{id,event}=before.files[0];
  const publish=()=>saveKnowledge(s,user(1),{title:'整理成果',body:'说明',confirmed:true,asUser:1,output:event});
  const update={id,action:'file-edit',version:0,visibility:{mode:'custom',people:[5]}};
  save(update,[file('new')]);
  assert.deepEqual(download(5,id),file('new'));
  assert(!download(5,id,true));
  assert.deepEqual({...download(7,id,true)},file('original'));
  assert.equal(read(5).files[0].replaced,1);
  assert.equal(read(1).files[0].uploader,1);
  assert.throws(()=>save(update,[file('stale')]),{status:409});
  save({action:'file-edit',version:1,id,filename:'改名.txt'});
  assert.deepEqual(download(5,id),file('new','改名.txt'));
  assert(!download(2,id));
  assert.throws(publish,/受限附件/);
  assert(!JSON.stringify(companyContext(s,'交付专用说明',user(5))).includes('交付专用说明'));
  const del={action:'file-delete',version:2,id,confirmed:true};
  assert.throws(()=>save({...del,confirmed:false}),{status:400});
  save(del);
  assert(!download(5,id)&&!download(1,id)&&!download(1,id,true));
  assert.equal(read(1).deletedFiles.length,1);
  assert(!JSON.stringify(read(5)).includes('改名.txt'));
  assert.throws(()=>save({...update,version:3}),{status:409});
  assert.throws(publish,/受限附件/);
  save({action:'file-restore',id,version:3,confirmed:true},[],7);
  assert(download(5,id)&&!download(2,id));
  const after=read(1);
  assert.deepEqual(after.submissions,before.submissions);
  assert.deepEqual(after.tasks,before.tasks);
  assert.deepEqual(s.all('PRAGMA foreign_key_check'),[]);
  taskAction(1,{action:'delete',task,version:2,confirmed:true});
  assert(!download(5,id)&&!download(1,id));
  assert.equal(read(1).files.length,0);
  taskAction(1,{action:'restore',task,version:3});
  assert(download(5,id)&&!download(2,id));
  assert.deepEqual(s.all('SELECT action FROM file_versions ORDER BY version').map(f=>f.action),['replace','edit','delete','restore']);
});
test('仅管理员可以管理文件，拒绝失效名单、错误身份、空范围、无效名称以及多文件替换',t=>{
  const {read,create,save,edit,s}=fixture(t);
  create({},[file('task')]);
  const {id,version}=read(1).files[0];
  s.run('UPDATE people SET active=0 WHERE id=6');
  for(const action of ['file-edit','file-delete','file-restore','file-upload']){
    assert.throws(()=>save({action,id,version,manager:true,confirmed:true},[],2),{status:403});
  }
  for(const visibility of [null,{mode:'bad'},{mode:'related'},{mode:'custom'},{mode:'custom',people:[6]},
    {mode:'custom',departments:['wx:123']}])assert.throws(()=>edit(id,version,visibility),{status:400});
  const p={id,version,action:'file-edit'};
  for(const filename of [' ','../目标','x'.repeat(161)])assert.throws(()=>save({...p,filename}),{status:400});
  assert.throws(()=>save({...p,asUser:2}),{status:409});
  assert.throws(()=>save(p,[file('a'),file('b')]),{status:400});
  assert.throws(()=>save({action:'file-upload',visibility:{mode:'all'}},[file('a'),file('b','..')]),{status:400});
  assert.equal(read(1).files.length,1);
  assert.equal(s.all('SELECT * FROM file_versions').length,0);
});
test('v9 升级与重复打开不改原附件，备份校验覆盖替换后及删除前的文件',t=>{
  const {s,dir,create,read}=fixture(t);
  create({restricted:true},[file('proof')]);
  const {id}=read(1).files[0];
  s.db.exec('DROP VIEW current_files; DROP TABLE file_versions; PRAGMA user_version=9');
  const db=openStore(dir,true);
  try{
    assert.equal(db.get('PRAGMA user_version').user_version,10);
    assert.equal(downloadFile(db,{id:5,manager:0},id),undefined);
    const admin={id:1,manager:1};
    db.tx(()=>manageFiles(db,admin,{action:'file-edit',id,version:0,asUser:1},[file('replacement')]));
    db.tx(()=>manageFiles(db,admin,{action:'file-delete',id,version:1,asUser:1,confirmed:true}));
  }finally{db.db.close()}
  const backup=()=>spawnSync(process.execPath,['--disable-warning=ExperimentalWarning','ops/backup.mjs'],
    {cwd:join(import.meta.dirname,'..'),env:{WORK_DIR:dir},encoding:'utf-8'});
  writeFileSync(join(dir,'files','proof'),'original');
  assert.match(backup().stderr,/Missing files/);
  writeFileSync(join(dir,'files','replacement'),'replaced');
  assert.equal(backup().status,0);
  const reopened=openStore(dir,true);
  try{assert.equal(state(reopened,{id:1,manager:1},true).deletedFiles[0].version,2)}
  finally{reopened.db.close()}
});
