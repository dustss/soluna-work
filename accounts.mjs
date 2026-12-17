import {randomBytes} from 'node:crypto';
import {hashPassword,encodePassword,checkPassword,stamp,token} from './db.mjs';
import {requireThat} from './work.mjs';

const day=86400000;
const dummy=hashPassword(token());
const check=(value,message,status=400)=>requireThat(value,message,status);
const invalid='账号或密码不正确，或账号已停用。';
const expired='临时密码已过期，请联系管理员重新生成。';
const text=(v,max=30,required=true)=>{
  const t=typeof v==='string'?v.trim():'';
  check((t||!required)&&t.length<=max&&!/[\p{Cc}\p{Cf}]/u.test(t),'请检查姓名和部门，长度最多 '+max+' 个字符。');
  return t;
};
export {text as accountText};
const mobile=/^1[3-9]\d{9}$/;
export function loginKey(value){
  return typeof value==='string'||Number.isSafeInteger(value)?String(value).toLowerCase():'';
}
export function phone(value){
  const login=loginKey(value);
  check(mobile.test(login),'请填写 11 位大陆手机号，只填数字，无需区号。');
  return login;
}
function newSecret(v,prev){
  check(typeof v==='string'&&v.trim()===v&&[...v].length>=15&&v.length<=128,
    '密码请用 15 至 128 个字符，首尾不留空格。');
  check(v!==prev,'新密码不能与原密码相同。');
  return v;
}
export function record(s,actor,action,row){
  const label=row.name+(row.login?' · 尾号 '+row.login.slice(-4):'');
  s.run('INSERT INTO account_history(actor,person,action,label,at) VALUES(?,?,?,?,?)',
    actor,row.id??null,action,label,stamp());
}
export const accepting=s=>s.get("SELECT value FROM meta WHERE name='registration'")?.value!=='closed';
export function expireRequests(s){
  return s.run('DELETE FROM registrations WHERE submitted<=?',Date.now()-30*day).changes;
}
export function accountData(s,me,demo){
  if(!me.manager||demo)return {};
  return {
    accepting:accepting(s),
    applications:s.all('SELECT id,name,team,login,submitted FROM registrations WHERE submitted>? ORDER BY id',Date.now()-30*day),
    candidates:s.all('SELECT id,name,team FROM candidates WHERE linked IS NULL ORDER BY id'),
    accounts:s.all('SELECT p.id,p.login,t.expires FROM people p LEFT JOIN temporary_passwords t ON t.person=p.id'),
    audit:s.all('SELECT actor,person,action,label,at FROM account_history ORDER BY id DESC LIMIT 60')
  };
}

// No provisioned account or session exists until an administrator approves.
export async function register(s,p){
  const login=phone(p.login),name=text(p.name),team=text(p.team,50,false);
  check(accepting(s),'员工注册暂时关闭，请联系管理员。',403);
  const password=await encodePassword(newSecret(p.password));
  return s.tx(()=>{
    check(accepting(s),'员工注册暂时关闭，请联系管理员。',403);
    expireRequests(s);
    check(s.get('SELECT count(*) AS n FROM registrations').n<120,'待审核申请较多，请联系管理员。',429);
    // Same response for existing, disabled and pending accounts; never replace credentials.
    const result=s.run('INSERT OR IGNORE INTO registrations(login,name,team,password,submitted) '+
      'SELECT ?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM people WHERE login=?)',
      login,name,team,password,Date.now(),login);
    return result.changes===1;
  });
}

export async function authenticate(s,p,demo,adminId=0){
  const login=loginKey(p.login);
  check(demo||mobile.test(login),invalid);
  const password=typeof p.password==='string'?p.password:'';
  check(login.length>0&&login.length<=64&&password.length<=150,invalid);
  const user=s.get('SELECT * FROM people WHERE login=? AND active=1 AND (?=0 OR (id=? AND manager=1))',login,adminId,adminId);
  const pending=!adminId&&!user&&s.get('SELECT * FROM registrations WHERE login=? AND submitted>?',login,Date.now()-30*day);
  const stored=user?.password||pending?.password||dummy;
  const match=await checkPassword(password,stored);
  if(pending&&match&&s.get('SELECT 1 FROM registrations WHERE id=?',pending.id))
    return {pending:true};
  check(user&&(match||demo&&!password),invalid);
  if(adminId)check(!s.get('SELECT 1 FROM temporary_passwords WHERE person=?',user.id),invalid);
  const temporary=s.get('SELECT expires FROM temporary_passwords WHERE person=?',user.id);
  let next;
  if(temporary){
    check(temporary.expires>Date.now(),expired);
    if(p.newPassword===undefined){
      check(s.get('SELECT 1 FROM people WHERE id=? AND active=1 AND password=?',user.id,stored),invalid);
      return {changeRequired:true,...(s.get('SELECT 1 FROM setup_profiles WHERE person=?',user.id)?{needsProfile:true}:{})};
    }
    next=await encodePassword(newSecret(p.newPassword,password));
  }else if(!stored.startsWith('v2:')&&match){
    next=await encodePassword(password);
  }
  // All password operations recheck the credential after asynchronous work.
  return s.tx(()=>{
    check(s.get('SELECT 1 FROM people WHERE id=? AND login=? AND active=1 AND password=?',user.id,login,stored),invalid);
    if(temporary){
      check(s.run('DELETE FROM temporary_passwords WHERE person=? AND expires>?',user.id,Date.now()).changes===1,expired);
      s.run('DELETE FROM sessions WHERE person=?',user.id);
      if(s.get('SELECT 1 FROM setup_profiles WHERE person=?',user.id)){
        user.name=text(p.name);
        s.run('UPDATE people SET name=? WHERE id=?',user.name,user.id);
        s.run('DELETE FROM setup_profiles WHERE person=?',user.id);
      }
      record(s,user.id,'完成改密',user);
    }
    if(next)s.run('UPDATE people SET password=? WHERE id=?',next,user.id);
    if(adminId)check(s.get('SELECT 1 FROM people WHERE id=? AND manager=1 AND active=1',adminId),invalid);
    return {id:user.id};
  });
}

export async function changePassword(s,person,p,current){
  check(await checkPassword(String(p.current??''),person.password),'原密码不正确。');
  const encoded=await encodePassword(newSecret(p.password,p.current));
  return s.tx(()=>{
    const live=current();
    requireThat(live?.id===person.id&&live.password===person.password,'登录状态已变化，请重新登录。');
    s.run('UPDATE people SET password=? WHERE id=?',encoded,person.id);
    s.run('DELETE FROM sessions WHERE person=?',person.id);
    return {signout:true};
  });
}

function issueTemporary(s,actor,user,action){
  const temporary=randomBytes(15).toString('base64url'),expires=Date.now()+day;
  s.run('DELETE FROM sessions WHERE person=?',user.id);
  s.run('UPDATE people SET password=? WHERE id=?',hashPassword(temporary),user.id);
  s.run('INSERT OR REPLACE INTO temporary_passwords(person,expires) VALUES(?,?)',user.id,expires);
  record(s,actor,action,user);
  return {temporary,expires,login:user.login,name:user.name};
}
export function recoverAdmin(s,number){
  const user=s.get("SELECT * FROM people WHERE login=? AND manager=1 AND active=1",phone(number));
  requireThat(user,'没有可恢复的系统管理员。');
  return s.tx(()=>issueTemporary(s,null,user,'服务器恢复管理员密码'));
}

// Provision only from a local server command. No number is special at login time.
export function provisionAccounts(s,inputs,migrate=false){
  check(Array.isArray(inputs)&&inputs.length>0&&inputs[0].manager===true,'请先提供手机号管理员。');
  const people=inputs.map(({login,password,manager,name,team},index)=>{
    check(typeof password==='string'&&password.length>=20,'请使用独立的随机临时密码。');
    check(typeof manager==='boolean','请明确账号角色。');
    return {login:phone(login),manager:+manager,team:text(team||(manager?'管理层':'团队'),50),
      name:text(name||(manager?'管理员 '+String(index+1):'')),editName:!name,password:hashPassword(newSecret(password))};
  });
  check(new Set(people.map(p=>p.login)).size===people.length&&new Set(inputs.map(p=>p.password)).size===people.length,
    '手机号和临时密码均须相互独立。');
  return s.tx(()=>{
    const old=s.all('SELECT id,login,manager FROM people');
    const legacy=migrate&&old.length===1&&old[0].login==='admin'&&old[0].manager===1;
    check((!migrate&&!old.length)||legacy,'已有成员或账号状态已变，未覆盖任何账号。');
    const expires=Date.now()+day;
    for(const [index,user] of people.entries()){
      check(!s.get('SELECT id FROM registrations WHERE login=?',user.login),'存在待审核申请，请先核实。');
      if(legacy&&index===0){
        user.id=old[0].id;
        s.run('DELETE FROM sessions WHERE person=?',user.id);
        s.run("UPDATE people SET login=?,name=?,team=?,password=?,active=1 WHERE id=?",user.login,user.name,user.team,user.password,user.id);
      }else{
        user.id=s.insert("INSERT INTO people(login,name,team,password,manager,active) VALUES(?,?,?,?,?,1)",user.login,user.name,user.team,user.password,user.manager);
      }
      s.run('INSERT INTO temporary_passwords(person,expires) VALUES(?,?)',user.id,expires);
      if(user.editName)s.run('INSERT INTO setup_profiles(person) VALUES(?)',user.id);
      record(s,null,user.manager?'初始化管理员':'初始化员工',user);
    }
    return {admins:people.filter(p=>p.manager).length,accounts:people.length,expires};
  });
}

// Called inside a write transaction, with the current session rechecked after reading the body.
export function administer(s,me,p,adminId=0){
  requireThat(me.manager===1&&me.active===1);
  const actor=me.id,a=p.action;
  if(adminId){
    requireThat(['candidate','member','editAccount','disable','enable'].includes(a)&&!p.manager,
      '企微登录模式下，请通过关联成员单独管理权限。');
  }
  const unique=(login,except=-1)=>{
    check(!s.get('SELECT 1 FROM people WHERE login=? AND id<>?',login,except),'手机号已被使用，请检查成员账号。');
    check(!s.get('SELECT 1 FROM registrations WHERE login=?',login),'此手机号有待审核的注册申请，请先处理。');
  };
  if(a==='registrationSetting'){
    check(typeof p.open==='boolean','请确认注册设置。');
    s.run("INSERT OR REPLACE INTO meta(name,value) VALUES('registration',?)",p.open?'open':'closed');
    record(s,actor,p.open?'开启员工注册':'关闭员工注册',{name:'协作台'});
    return {};
  }
  if(a==='candidate'){
    const name=text(p.name),team=text(p.team,50);
    check(!s.get('SELECT 1 FROM candidates WHERE name=? AND team=?',name,team),'已有同名同部门记录。');
    s.run('INSERT INTO candidates(name,team) VALUES(?,?)',name,team);
    return {};
  }
  if(a==='decline'||a==='approve'||a==='member'){
    const app=a!=='member'&&s.get('SELECT * FROM registrations WHERE id=? AND submitted>?',+p.application,Date.now()-30*day);
    check(a==='member'||app,'该申请已处理或过期，请刷新。');
    if(a==='decline'){
      s.run('DELETE FROM registrations WHERE id=?',app.id);
      record(s,actor,'驳回注册',{name:app.name,login:app.login});
      return {};
    }
    const candidate=p.candidate?s.get('SELECT * FROM candidates WHERE id=? AND linked IS NULL',+p.candidate):null;
    check(!p.candidate||candidate,'这条名单记录已处理，请刷新。');
    const login=phone(app?app.login:p.login);
    const name=text(p.name??app?.name??candidate?.name),team=text(p.team??candidate?.team??app?.team,50,false);
    if(app){
      check(p.confirmed===true,'核对在岗身份和本人手机号后方可通过。');
      s.run('DELETE FROM registrations WHERE id=?',app.id);
    }
    unique(login);
    const manager=!app&&p.manager===true?1:0;
    const id=s.insert('INSERT INTO people(login,name,team,manager,password) VALUES(?,?,?,?,?)',login,name,team,manager,app?app.password:'');
    if(candidate)s.run('UPDATE candidates SET linked=? WHERE id=?',id,candidate.id);
    const user={id,login,name};
    if(adminId){record(s,actor,'新增企微待关联员工',user);return {}}
    if(!app)return issueTemporary(s,actor,user,manager?'新增管理员':'新增成员');
    record(s,actor,'通过注册',user);
    return {};
  }
  const target=s.get('SELECT * FROM people WHERE id=?',+p.person||0);
  requireThat(target&&target.id!==actor&&target.id!==adminId&&(!adminId||!target.manager||actor===adminId&&me.localAdmin),'不能操作此账号。');
  if(a==='disable'){
    check(target.active,'账号已停用。');
    check(!s.get("SELECT 1 FROM live_tasks WHERE status!='done' AND ? IN(owner,reviewer)",target.id),'请先移交未完成的任务和验收工作。');
    s.run('DELETE FROM sessions WHERE person=?',target.id);
    s.run('UPDATE people SET active=0 WHERE id=?',target.id);
    record(s,actor,'停用账号',target);
    return {};
  }
  if(a==='enable'){
    check(!target.active,'账号已启用。');
    s.run('UPDATE people SET active=1 WHERE id=?',target.id);
    if(adminId){record(s,actor,'恢复账号',target);return {}}
    return issueTemporary(s,actor,target,'恢复账号');
  }
  check(target.active,'请先恢复账号。');
  if(a==='reset')return issueTemporary(s,actor,target,'重置密码');
  if(a==='editAccount'){
    const login=phone(p.login),name=text(p.name),team=text(p.team,50,false);
    const manager=adminId?target.manager:p.manager===true?1:0;
    unique(login,target.id);
    s.run('UPDATE people SET login=?,name=?,team=?,manager=? WHERE id=?',login,name,team,manager,target.id);
    if(!adminId&&(login!==target.login||manager!==target.manager)){
      return issueTemporary(s,actor,{id:target.id,name,login},'更改手机号或角色并重置密码');
    }
    record(s,actor,'修改成员资料',{id:target.id,name,login});
    return {};
  }
  check(false,'不支持的账号操作。');
}
