import {randomUUID} from 'node:crypto';
import {stamp} from '../db.mjs';
import {requireThat} from '../checks.mjs';

export function setupRoster(s){
  s.db.exec(`CREATE TABLE wx_directory(
      person INTEGER PRIMARY KEY REFERENCES people, status INTEGER NOT NULL, departments TEXT NOT NULL,
      signed INTEGER NOT NULL DEFAULT 0, checked TEXT NOT NULL);
    CREATE TABLE wx_departments(id INTEGER PRIMARY KEY,parent INTEGER NOT NULL,name TEXT NOT NULL);
    CREATE TABLE wx_sync(id INTEGER PRIMARY KEY,at TEXT NOT NULL,result TEXT NOT NULL);`);
}
const alias=id=>'企微成员 #'+id;
function profile(s,person,row,signed){
  const prev=s.get('SELECT status FROM wx_directory WHERE person=?',person);
  requireThat(!prev||prev.status!==5,'离职记录不可自动复用。',409);
  const labels=row.departments.map(id=>s.get('SELECT name FROM wx_departments WHERE id=?',id)?.name||'企微部门 #'+id);
  s.run('UPDATE people SET name=?,team=? WHERE id=?',row.display||alias(person),labels.join(' / '),person);
  s.run(`INSERT INTO wx_directory VALUES(?,?,?,?,?) ON CONFLICT(person) DO UPDATE SET
      status=excluded.status,departments=excluded.departments,signed=max(signed,excluded.signed),checked=excluded.checked`,
      person,1,JSON.stringify(row.departments),+signed,stamp());
}
// The enrollment key and transaction are shared by login and bulk sync.
export function enroll(s,realm,member,row,signed){
  requireThat(row.status===1);
  const b=s.get(`SELECT p.id,p.active FROM people p JOIN wx_binding b ON p.id=b.person
    WHERE b.realm=? AND b.member=?`,realm,member);
  if(b)requireThat(b.active===1,'账号尚未启用，请联系主管理员。');
  let id=b?.id;
  if(!b){
    id=s.insert("INSERT INTO people(login,name,team,manager,password,active) VALUES(?,'','',0,'',1)",'wecom-'+randomUUID());
    s.run('INSERT INTO wx_binding VALUES(?,?,?,?,?)',realm,member,id,stamp(),randomUUID());
  }
  profile(s,id,row,signed);
  return {id,member};
}
export function applyRoster(s,{realm,memberId,primary,owner},data){
  const seen=new Set(),at=stamp();
  const summary={visible:data.rows.length,departments:data.nodes.length,added:0,updated:0,archived:0,
    suspended:0,unverified:0,skipped:0,named:0};
  requireThat(data.rows.some(r=>r.status===1&&memberId(r.uid)===owner),'无法核实主管理员，本次同步未写入。',409);
  const old=s.all(`SELECT b.member,b.person,p.active,d.status FROM wx_binding b JOIN people p ON b.person=p.id
    LEFT JOIN wx_directory d ON d.person=p.id WHERE b.realm=?`,realm);
  const existing=new Map(old.map(b=>[b.member,b]));
  requireThat(existing.get(owner)?.person===primary);
  // The department table is a cache. Keep history in business records and projections.
  s.run('DELETE FROM wx_departments');
  for(const d of data.nodes)s.run('INSERT INTO wx_departments VALUES(?,?,?)',d.id,d.parent,d.name);
  const audit=(person,action)=>s.run('INSERT INTO account_history(actor,person,action,label,at) VALUES(NULL,?,?,?,?)',
    person,action,'站内成员 #'+person,at);
  function hold(b,status){
    const left=status===5;
    s.run('UPDATE sessions SET expires=0 WHERE person=?',b.person);
    s.run(`INSERT INTO wx_directory VALUES(?,?,'[]',0,?) ON CONFLICT(person) DO UPDATE SET
      status=excluded.status,checked=excluded.checked`,b.person,status,at);
    if(status===0){
      // Missing or no longer visible. Preserve the employee, role and task references.
      summary.unverified++;
      return;
    }
    s.run('UPDATE people SET active=0,manager=0 WHERE id=?',b.person);
    s.run(`INSERT INTO wx_role_revision VALUES(?,1) ON CONFLICT(person) DO UPDATE SET revision=revision+1`,b.person);
    if(left)summary.archived++;else summary.suspended++;
    audit(b.person,left?'企微已退出，归档成员':'企微未激活或已禁用，暂停访问');
  }
  for(const row of data.rows){
    const member=memberId(row.uid),b=existing.get(member);
    requireThat(!seen.has(member));seen.add(member);
    if(row.display)summary.named++;
    if(b?.status===5||b&&!b.active&&![2,4].includes(b.status)){summary.skipped++;continue}
    if(row.status!==1){
      if(b&&b.status!==row.status)hold(b,row.status);else summary.skipped++;
      continue;
    }
    if(b&&!b.active)s.run('UPDATE people SET active=1,manager=0 WHERE id=?',b.person);
    enroll(s,realm,member,row,false);
    if(b)summary.updated++;else summary.added++;
  }
  for(const b of old)if(b.active&&!seen.has(b.member))hold(b,0);
  s.run('INSERT INTO wx_sync(at,result) VALUES(?,?)',at,JSON.stringify(summary));
  return summary;
}
