import {randomUUID} from 'node:crypto';
import {stamp} from '../db.mjs';
import {requireThat} from '../checks.mjs';
import {setupProfiles} from './profiles.mjs';

export function setupRoster(s){
  s.db.exec(`CREATE TABLE wx_directory(
      person INTEGER PRIMARY KEY REFERENCES people, status INTEGER NOT NULL, departments TEXT NOT NULL,
      signed INTEGER NOT NULL DEFAULT 0, checked TEXT NOT NULL);
    CREATE TABLE wx_departments(id INTEGER PRIMARY KEY,parent INTEGER NOT NULL,name TEXT NOT NULL);
    CREATE TABLE wx_sync(id INTEGER PRIMARY KEY,at TEXT NOT NULL,result TEXT NOT NULL);`);
  setupProfiles(s);
}
const alias=id=>'企微成员 #'+id;
function profile(s,cache,person,row,signed){
  const labels=row.departments.map(id=>s.get('SELECT name FROM wx_departments WHERE id=?',id)?.name||'企微部门 #'+id);
  s.run("UPDATE people SET name=?,nickname='',team=? WHERE id=?",row.display||alias(person),labels.join(' / '),person);
  s.run(`INSERT INTO wx_directory VALUES(?,?,?,?,?) ON CONFLICT(person) DO UPDATE SET
      status=excluded.status,departments=excluded.departments,signed=max(signed,excluded.signed),checked=excluded.checked`,
      person,row.status,JSON.stringify(row.departments),+signed,stamp());
  cache.member(person,row.record);
}
function createMember(s,realm,member,active,former){
  const id=s.insert("INSERT INTO people(login,name,team,manager,password,active) VALUES(?,'','',0,'',?)",
    'wecom-'+randomUUID(),+active);
  if(former){
    // A departed userid can be reused. Only a verified full sync may issue a
    // fresh identity, with no inherited role, private records, or session.
    requireThat(s.run('UPDATE wx_binding SET person=?,created=?,version=? WHERE realm=? AND member=? AND person=?',
      id,stamp(),randomUUID(),realm,member,former).changes===1);
  }else s.run('INSERT INTO wx_binding VALUES(?,?,?,?,?)',realm,member,id,stamp(),randomUUID());
  return id;
}
export function enroll(s,realm,member,row,cache){
  requireThat(row.status===1);
  const b=s.get(`SELECT p.id,p.active,d.status FROM people p JOIN wx_binding b ON p.id=b.person
    LEFT JOIN wx_directory d ON d.person=p.id WHERE b.realm=? AND b.member=?`,realm,member);
  if(b)requireThat(b.active===1&&[0,1].includes(b.status),'账号尚未启用，请联系主管理员同步企微成员。');
  const id=b?.id??createMember(s,realm,member,true);
  profile(s,cache,id,row,true);
  return {id,member};
}

export function applyRoster(s,{realm,memberId,primary,owner,cache},data){
  const seen=new Set(),at=stamp();
  const summary={full:data.full,visible:data.rows.length,total:0,active:0,departments:data.nodes.length,
    added:0,updated:0,archived:0,suspended:0,unverified:0,skipped:0,named:0};
  requireThat(data.rows.some(r=>r.status===1&&memberId(r.uid)===owner),'无法核实主管理员，本次同步未写入。',409);
  const old=s.all(`SELECT b.member,b.person,p.active,p.manager,d.status FROM wx_binding b JOIN people p ON b.person=p.id
    LEFT JOIN wx_directory d ON d.person=p.id WHERE b.realm=?`,realm);
  const existing=new Map(old.map(b=>[b.member,b]));
  requireThat(existing.get(owner)?.person===primary);
  s.run('DELETE FROM wx_departments');
  for(const d of data.nodes){
    s.run('INSERT INTO wx_departments VALUES(?,?,?)',d.id,d.parent,d.name);
    cache.department(d.id,d.record);
  }
  const audit=(person,action)=>s.run('INSERT INTO account_history(actor,person,action,label,at) VALUES(NULL,?,?,?,?)',
    person,action,'站内成员 #'+person,at);
  function disable(b,reason){
    s.run('UPDATE sessions SET expires=0 WHERE person=? AND expires>0',b.person);
    s.run('UPDATE people SET active=0,manager=0 WHERE id=?',b.person);
    s.run(`INSERT INTO wx_role_revision VALUES(?,1) ON CONFLICT(person) DO UPDATE SET revision=revision+1`,b.person);
    audit(b.person,reason);
  }
  function remove(b,confirmed){
    if(!b||b.status===5)return;
    if(!confirmed)summary.unverified++;
    if(!confirmed&&b.status===0)return;
    if(confirmed)disable(b,'企微通讯录已移除，保留历史引用');
    else{
      // A smaller application range cannot prove that the person left.
      s.run('UPDATE sessions SET expires=0 WHERE person=? AND expires>0',b.person);
      audit(b.person,'企微范围待核实，暂停访问');
    }
    s.run('DELETE FROM wx_member_profiles WHERE person=?',b.person);
    s.run(`UPDATE wx_directory SET status=?,departments='[]',signed=0,checked=? WHERE person=?`,
      confirmed?5:0,at,b.person);
    if(confirmed){
      s.run("UPDATE people SET name=?,team='',nickname='' WHERE id=?",'历史成员 #'+b.person,b.person);
      summary.archived++;
    }
  }
  for(const row of data.rows){
    const member=memberId(row.uid),b=existing.get(member);
    requireThat(!seen.has(member));seen.add(member);
    if(row.status===5){remove(b,true);continue}
    if(b?.status===5&&!data.full){summary.skipped++;continue}
    const active=row.status===1;
    let id=b?.person;
    if(!b||b.status===5){
      id=createMember(s,realm,member,active,b?.person);
      if(b)audit(id,'企微成员重新出现，建立独立账号');
      summary.added++;
    }else{
      if(!active&&(b.active||b.manager||b.status!==row.status))disable(b,'企微未激活或已禁用，暂停访问');
      if(active&&!b.active&&[0,2,4].includes(b.status))s.run('UPDATE people SET active=1,manager=0 WHERE id=?',id);
      summary.updated++;
    }
    profile(s,cache,id,row,false);
    if(row.display)summary.named++;
    if(!active)summary.suspended++;
    summary.total++;
  }
  // Missing from an application subset is different from missing from the
  // independently checked root directory. Reconcile previous holds as well.
  for(const b of old)if(!seen.has(b.member))remove(b,data.full);
  const current=s.all(`SELECT b.member,p.active,d.status FROM wx_binding b JOIN wx_current_members d ON d.person=b.person
    JOIN people p ON p.id=b.person WHERE b.realm=?`,realm);
  summary.active=current.filter(r=>r.active&&r.status===1).length;
  requireThat(current.length===summary.total&&current.every(r=>seen.has(r.member))&&
    (!data.full||summary.total===data.rows.filter(r=>r.status!==5).length),'企微名册不一致，本次同步未写入。',409);
  s.run('INSERT INTO wx_sync(at,result) VALUES(?,?)',at,JSON.stringify(summary));
  return summary;
}
