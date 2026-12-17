import {createHash,randomInt} from 'node:crypto';
import {token,stamp} from '../db.mjs';
import {requireThat} from '../checks.mjs';
import {record} from '../accounts.mjs';

const cookieName='__Host-soluna-link';
const cookie=(value,ttl)=>cookieName+'='+value+'; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age='+ttl;
export const clearLink=cookie('',0);
const hash=value=>createHash('sha256').update(value).digest('hex');

// Only a successful OAuth flow can issue an invitation. A code cannot start
// a session. The designated administrator must independently identify its owner.
export function createLinks(s,{scope,grant,mapping,assigned}){
  s.db.exec(`CREATE TABLE IF NOT EXISTS wx_binding(
    realm TEXT NOT NULL, member TEXT NOT NULL, person INTEGER NOT NULL REFERENCES people(id),
    created TEXT NOT NULL, version TEXT NOT NULL, PRIMARY KEY(realm,member), UNIQUE(realm,person))`);
  const pending=new Map();
  const realm=g=>hash(JSON.stringify([scope,g.tenant,g.agent]));
  function lookup(member,g){
    if(!g?.agent)return;
    if(mapping.has(member))return mapping.get(member);
    const id=s.get('SELECT person FROM wx_binding WHERE realm=? AND member=?',realm(g),member)?.person;
    return assigned.has(id)?undefined:id;
  }
  function valid(t,g){
    return t&&t.until>Date.now()&&g?.agent&&g.at===t.initial.at&&g.agent===t.initial.agent&&g.tenant===t.initial.tenant;
  }
  function issue(member,initial){
    for(const [code,t] of pending)if(!valid(t,initial)||t.member===member)pending.delete(code);
    if(pending.size>=1000)return;
    const key=token();
    let code;
    do{code=String(randomInt(10000000,100000000))}while(pending.has(code));
    pending.set(code,{member,initial,until:Date.now()+600000,key:hash(key)});
    return {linkCookie:cookie(key,600)};
  }
  function read(cookies){
    const part=cookies.split(/;\s*/).filter(c=>c.startsWith(cookieName+'='));
    if(part.length!==1)return;
    const key=hash(part[0].slice(cookieName.length+1));
    for(const [code,t] of pending)if(t.key===key&&valid(t,grant()))return code;
  }
  function status(id,g=grant()){
    if(!g?.agent)return {};
    if(assigned.has(id))return {linked:true,pinned:true};
    const row=s.get('SELECT version,member FROM wx_binding WHERE realm=? AND person=?',realm(g),id);
    return row&&!mapping.has(row.member)?{linked:true,version:row.version}:{};
  }
  // The caller checks a fresh primary password session and holds the write lock.
  function manage(actor,p){
    const g=grant();
    requireThat(g?.agent,'企业授权暂不可用，请稍后重试。',409);
    requireThat(p.confirmed===true&&Number.isSafeInteger(p.person),'请核对员工身份并确认。',400);
    const person=s.get('SELECT id,name,login,manager,active FROM people WHERE id=?',p.person);
    requireThat(person,'未找到该员工。',404);
    const existing=status(person.id,g);
    const key=realm(g);
    if(p.action==='bindWx'){
      const t=typeof p.code==='string'&&pending.get(p.code);
      requireThat(valid(t,g),'关联码无效或已过期，请本人重新通过企微登录。',400);
      requireThat(person.active&&!existing.linked&&!lookup(t.member,g)&&person.manager===+p.expectedManager,
        '员工状态或关联已变化，请刷新后核对。',409);
      s.run('INSERT INTO wx_binding VALUES(?,?,?,?,?)',key,t.member,person.id,stamp(),token());
      record(s,actor,'关联企业微信',person);
      pending.delete(p.code);
      return {};
    }
    requireThat(existing.linked&&!existing.pinned&&p.version===existing.version,'关联已变化，请刷新后再操作。',409);
    if(p.action==='unbindWx'){
      s.run('DELETE FROM wx_binding WHERE realm=? AND person=?',key,person.id);
      s.run('DELETE FROM sessions WHERE person=? AND digest IN (SELECT digest FROM wx_session)',person.id);
      record(s,actor,'解除企业微信关联',person);
      return {};
    }
    requireThat(p.action==='wxManager'&&person.id!==actor&&person.active&&typeof p.manager==='boolean'&&person.manager!==+p.manager,
      '此账号不可变更角色或状态已变化。',403);
    s.run('UPDATE people SET manager=? WHERE id=?',+p.manager,person.id);
    s.run('DELETE FROM sessions WHERE person=?',person.id);
    record(s,actor,p.manager?'设为企微管理员':'取消企微管理员',person);
    return {};
  }
  return {lookup,issue,read,status,manage,discard:cookies=>pending.delete(read(cookies))};
}
