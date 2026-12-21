import {applyRoster,setupRoster,enroll} from './roster.mjs';
import {profiles,setupProfiles} from './profiles.mjs';
import {createHash} from 'node:crypto';
import {stamp} from '../db.mjs';
import {requireThat} from '../checks.mjs';

const hash=text=>createHash('sha256').update(text).digest('hex');
const must=ok=>requireThat(ok,'企微身份或授权已变化，请重新核实。',409);
const pin=s=>s.get('SELECT * FROM wx_cutover WHERE slot=1');
export function directPhase(s){
  if(s.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wx_cutover'"))return pin(s)?.phase;
}
export function directInUse(s){
  return directPhase(s)==='live';
}

export function setupProof(s){
  s.db.exec(`CREATE TABLE IF NOT EXISTS wx_cutover(
    slot INTEGER PRIMARY KEY CHECK(slot=1),phase TEXT NOT NULL,realm TEXT NOT NULL,member TEXT NOT NULL,
    person INTEGER NOT NULL REFERENCES people,bindingVersion TEXT NOT NULL,grantAt INTEGER NOT NULL,
    expires INTEGER NOT NULL,sid TEXT)`);
}

// A dormant installation must not grant privileges to the first person to log in.
// Both stages require the existing, configured, bound administrator.
export function directIdentity(s,{stage,primary,scope,grant,directory,memberId,crypt}){
  must(['prepare','direct'].includes(stage)&&Number.isSafeInteger(primary)&&primary>0);
  const direct=stage==='direct';
  const realm=g=>g?.tenant&&g.agent?hash(JSON.stringify([scope,g.tenant,g.agent])):null;
  const find=(r,member)=>s.get(`SELECT b.person,b.version,p.active,p.manager FROM wx_binding b
    JOIN people p ON p.id=b.person WHERE b.realm=? AND b.member=?`,r,member);
  const liveOwner=(g,proof=pin(s))=>{
    if(!proof||proof.phase!=='live'||proof.person!==primary||proof.realm!==realm(g))return false;
    const b=find(proof.realm,proof.member);
    return b?.person===primary&&b.active===1&&b.manager===1&&b.version===proof.bindingVersion;
  };
  const managerSession=(sid,g)=>g?.agent&&s.get(`SELECT p.id,b.member,b.version FROM wx_session w
    JOIN sessions a ON w.digest=a.digest JOIN people p ON p.id=a.person
    JOIN wx_binding b ON b.person=p.id AND b.member=w.member
    WHERE a.digest=? AND a.expires>? AND p.active=1 AND p.manager=1
      AND w.scope=? AND b.realm=?
      AND (? OR NOT EXISTS(SELECT 1 FROM employee_sessions WHERE digest=a.digest))
      AND NOT EXISTS(SELECT 1 FROM temporary_passwords WHERE person=p.id)`,sid,Date.now(),scope,realm(g),+directInUse(s));
  const ownerSession=(sid,g)=>{
    const session=managerSession(sid,g);
    return session?.id===primary?session:null;
  };
  // A sync may be started by any active WeCom administrator. Cutover and
  // role changes still require the configured primary account.
  const syncSession=(sid,g)=>{
    const session=direct&&liveOwner(g)&&managerSession(sid,g);
    return session&&lookup(session.member,g)===session.id?session:null;
  };
  function prepare(sid){
    const g=grant(),b=ownerSession(sid,g);
    must(!direct&&b);
    return {sid,member:b.member,version:b.version,realm:realm(g),at:g.at};
  }
  // The old, Strict session cookie need not be sent on the OAuth redirect.
  // Its server-side record, binding version and a fresh OAuth identity must agree.
  function confirm(expected,member,g){
    s.tx(()=>{
      const now=prepare(expected.sid);
      must(now.member===member&&now.member===expected.member&&now.version===expected.version&&
        now.realm===expected.realm&&realm(g)===now.realm&&now.at===expected.at&&now.at===g.at);
      must(!pin(s)||pin(s).phase==='pending');
      s.run(`INSERT OR REPLACE INTO wx_cutover
        VALUES(1,'pending',?,?,?,?,?,?,?)`,now.realm,member,primary,now.version,g.at,Date.now()+600000,now.sid);
    });
    return {attested:true};
  }
  function pending(sid){
    const p=pin(s),g=grant(),b=ownerSession(sid,g);
    return !!(['armed','pending'].includes(p?.phase)&&p.person===primary&&p.sid===sid&&p.expires>Date.now()&&
      p.realm===realm(g)&&p.grantAt===g?.at&&b?.member===p.member&&b.version===p.bindingVersion);
  }
  function activate(){
    const p=pin(s),g=grant();
    if(p?.phase==='live'){must(liveOwner(g,p));setupProfiles(s);return}
    must(p&&pending(p.sid));
    must(!s.get('SELECT 1 FROM wx_binding WHERE realm<>?',p.realm));
    must(!s.get("SELECT 1 FROM sqlite_master WHERE name='wx_before_direct'"));
    must(!s.get('PRAGMA foreign_key_check'));
    setupRoster(s);
    s.run("INSERT INTO wx_directory SELECT person,1,'[]',1,? FROM wx_binding",stamp());
    // Preserve all primary keys, task references, historic audit records and old
    // personnel. No automatic reassignment or copying of legacy roles.
    s.db.exec(`CREATE TABLE wx_before_direct AS SELECT id,active,manager,name,nickname,team FROM people;
      CREATE TABLE wx_role_revision(person INTEGER PRIMARY KEY REFERENCES people, revision INTEGER NOT NULL);
      UPDATE people SET manager=0,active=0 WHERE id NOT IN (SELECT person FROM wx_binding);
      UPDATE people SET manager=0,team='',nickname='',name='企微成员 #'||id
        WHERE id IN (SELECT person FROM wx_binding);`);
    s.run('UPDATE people SET manager=1 WHERE id=? AND active=1',primary);
    s.run("UPDATE wx_cutover SET phase='live',sid=NULL,expires=0 WHERE slot=1");
    must(liveOwner(g)&&s.get('SELECT count(*) n FROM people WHERE manager=1').n===1);
    if(p.phase==='armed')s.run('UPDATE sessions SET expires=0 WHERE digest<>?',p.sid);
    else s.run('UPDATE sessions SET expires=0');
    audit(primary,'启用企微直登');
  }
  function audit(id,action){
    s.run('INSERT INTO account_history(actor,person,action,label,at) VALUES(?,?,?,?,?)',
      primary,id,action,'站内成员 #'+id,stamp());
  }
  const armed=direct&&directPhase(s)==='armed';
  if(direct&&!armed)s.tx(activate);
  else if(!direct){
    setupProof(s);
    must(!pin(s)||pin(s).phase==='pending');
  }
  function lookup(member,g){
    if(!direct||!liveOwner(g))return;
    const b=find(realm(g),member);
    if(b?.active===1&&s.get('SELECT status FROM wx_directory WHERE person=?',b.person)?.status===1)return b.person;
  }
  let loginGeneration=0,syncGeneration=0;
  const cache=g=>profiles(s,crypt,realm(g));
  // One live binding only. Never substitute a name, phone number or legacy account.
  function recipient(id,g){
    if(!direct||!liveOwner(g))return;
    const uid=cache(g).userId(id);
    if(typeof uid==='string'&&uid.length<=128&&uid&&!/[|\s\x00-\x1f]/.test(uid)&&
      uid.toLowerCase()!=='@all'&&lookup(memberId(uid),g)===id)return uid;
  }
  function signIn(member,g,profile,epoch){
    const result=s.tx(()=>{
      must(epoch===syncGeneration);
      const current=grant();
      must(direct&&liveOwner(current)&&realm(g)===realm(current)&&current.at===g.at&&member===memberId(profile.uid));
      return enroll(s,realm(g),member,profile,cache(g));
    });
    loginGeneration++;
    return result;
  }
  let syncing=false;
  async function synchronize(sid,initial=false){
    const g=grant(),p=pin(s);
    must(!syncing&&direct&&g?.agent);
    const actor=initial?null:syncSession(sid,g);
    if(initial)must(armed&&p.phase==='armed'&&pending(p.sid));
    else requireThat(actor);
    syncing=true;
    try{
      const epoch=loginGeneration;
      const data=await directory(g);
      const summary=s.tx(()=>{
        requireThat(epoch===loginGeneration,'同步期间有成员登录，请重新同步。',409);
        const now=grant();
        must(now?.at===g.at&&realm(now)===realm(g));
        if(initial){
          // The authorised initial import is limited to the inspected two-person scope.
          must(data.explicit===2&&data.roots===0&&data.rows.length===2&&data.nodes.length===0);
          must(pin(s).phase==='armed'&&pending(p.sid));
          activate();
        }else{
          const current=syncSession(sid,now);
          requireThat(current?.id===actor.id&&current.member===actor.member&&current.version===actor.version);
        }
        const result=applyRoster(s,{realm:realm(g),memberId,primary,owner:p.member,cache:cache(now)},data);
        must(liveOwner(now)&&!s.get('PRAGMA foreign_key_check'));
        return result;
      });
      syncGeneration++;
      return summary;
    }finally{syncing=false}
  }
  function view(me,sid){
    if(!direct){
      const canPrepareDirect=me.id===primary&&!!me.manager&&!!ownerSession(sid,grant());
      return {preparing:true,...(me.manager?{applications:[],accounts:[]}:{}),
        canPrepareDirect,prepared:canPrepareDirect&&pending(sid)};
    }
    const data={direct:true,...cache(grant()).view(me)};
    if(!me.manager)return data;
    const people=s.all(`SELECT p.id,coalesce(v.revision,0) revision,d.signed,d.status FROM people p
      JOIN wx_current_members d ON d.person=p.id LEFT JOIN wx_role_revision v ON v.person=p.id
      WHERE d.realm=? ORDER BY p.id`,realm(grant()));
    const last=s.get('SELECT at,result FROM wx_sync ORDER BY id DESC LIMIT 1');
    const counts=s.get('SELECT count(*) archived FROM wx_directory WHERE status=5');
    return {...data,...counts,lastSync:last&&{at:last.at,...JSON.parse(last.result)},
      applications:[],accounts:people.map(p=>({...p,primary:p.id===primary})),
      canSync:syncSession(sid,grant())?.id===me.id,
      canAssign:me.id===primary&&!!ownerSession(sid,grant())};
  }
  function manage(me,sid,p){
    const g=grant();
    requireThat(direct&&me.manager===1&&me.id===primary&&liveOwner(g)&&ownerSession(sid,g));
    requireThat(p.action==='directRole'&&p.confirmed===true&&Number.isSafeInteger(p.person)&&
      p.person!==primary&&typeof p.manager==='boolean'&&Number.isSafeInteger(p.revision));
    const person=s.get(`SELECT a.manager,coalesce(v.revision,0) revision FROM people a
      JOIN wx_binding b ON b.person=a.id LEFT JOIN wx_role_revision v ON v.person=a.id
      WHERE a.active=1 AND a.id=? AND b.realm=? AND EXISTS(SELECT 1 FROM wx_directory d WHERE d.person=a.id AND d.status=1 AND d.signed=1)`, p.person,realm(g));
    must(person&&person.revision===p.revision&&person.manager!==+p.manager);
    s.run('UPDATE people SET manager=? WHERE id=?',+p.manager,p.person);
    s.run('INSERT OR REPLACE INTO wx_role_revision VALUES(?,?)',p.person,p.revision+1);
    s.run('UPDATE sessions SET expires=0 WHERE person=?',p.person);
    audit(p.person,p.manager?'指定企微管理员':'撤销企微管理员');
    return {};
  }
  return {direct,recipient,epoch:()=>syncGeneration,prepare,confirm,view,manage,lookup,signIn,synchronize,armed,ready:g=>!direct||liveOwner(g)};
}

// Offline only. Keep all post-cutover work and bindings, disable new accounts,
// and never reactivate stale sessions. A second switch requires explicit review.
export function revertIdentity(s){
  s.tx(()=>{
    must(directInUse(s)&&!s.get('PRAGMA foreign_key_check'));
    const p=pin(s);
    must(s.get('SELECT 1 FROM wx_before_direct WHERE id=? AND manager=1 AND active=1',p.person));
    s.db.exec(`UPDATE people SET active=0,manager=0 WHERE id NOT IN (SELECT id FROM wx_before_direct);
      UPDATE people SET (active,manager,name,nickname,team)=
       (SELECT active,manager,name,nickname,team FROM wx_before_direct old WHERE old.id=people.id)
       WHERE id IN (SELECT id FROM wx_before_direct);
      UPDATE sessions SET expires=0;
      UPDATE wx_cutover SET phase='reverted' WHERE slot=1;`);
    must(!s.get('PRAGMA foreign_key_check'));
    s.run("INSERT INTO account_history(actor,person,action,label,at) VALUES(NULL,?,'回退企微直登','保留业务引用',?)",p.person,stamp());
  });
}
