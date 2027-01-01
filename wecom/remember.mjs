export const sessionSeconds=12*60*60;
export const rememberSeconds=30*24*60*60;
const rememberMs=rememberSeconds*1000;

// sessions.expires is still the short authorization window used throughout
// the app. Zero is an explicit revocation, never an invitation to renew.
export function rememberedLogins(s,wx){
  s.db.exec(`CREATE TABLE IF NOT EXISTS wx_remembered(
    digest TEXT PRIMARY KEY REFERENCES wx_session(digest) ON DELETE CASCADE,
    bindingVersion TEXT NOT NULL,grantAt INTEGER NOT NULL,
    idleUntil INTEGER NOT NULL,absoluteUntil INTEGER NOT NULL CHECK(idleUntil<=absoluteUntil))`);
  const binding=`FROM sessions a JOIN wx_session w USING(digest)
    JOIN wx_cutover c ON c.slot=1 AND c.phase='live'
    JOIN wx_binding b ON b.realm=c.realm AND b.person=a.person AND b.member=w.member
    JOIN wx_grant g ON g.scope=w.scope`;
  // Keep both columns for compatibility. An unexpired legacy browser already
  // has a 30-day cookie. Honor it, without reviving expired or revoked logins.
  const matches=`a.digest=r.digest AND b.version=r.bindingVersion AND g.at=r.grantAt`;
  s.run(`UPDATE wx_remembered AS r SET idleUntil=absoluteUntil
    WHERE idleUntil>? AND idleUntil<absoluteUntil
    AND EXISTS(SELECT 1 ${binding} WHERE ${matches} AND a.expires>0)`,Date.now());
  function save(sid,now){
    const until=now+rememberMs;
    const result=s.run(`INSERT INTO wx_remembered(digest,bindingVersion,grantAt,idleUntil,absoluteUntil)
      SELECT a.digest,b.version,g.at,?,? ${binding} WHERE a.digest=?`,until,until,sid);
    if(result.changes!==1)throw Error('WeCom binding unavailable');
  }
  function purge(now){
    s.run(`DELETE FROM sessions WHERE expires<=? AND (expires<=0 OR NOT EXISTS
      (SELECT 1 FROM wx_remembered r WHERE r.digest=sessions.digest AND r.idleUntil>?))`,now,now);
  }
  function touch(sid,now){
    // Slide the browser and server deadlines together. This cannot lengthen
    // the separate 12-hour WeCom authorization or skip its next recheck.
    const until=now+rememberMs;
    return s.run(`UPDATE wx_remembered AS r SET idleUntil=?,absoluteUntil=?
      WHERE digest=? AND idleUntil>? AND idleUntil<?
      AND EXISTS(SELECT 1 ${binding} WHERE ${matches} AND a.expires>?)`,
      until,until,sid,now,until,now).changes===1;
  }
  function candidate(sid){
    const now=Date.now();
    const row=s.get(`SELECT a.person,a.expires,w.scope,w.member,r.idleUntil ${binding}
      JOIN wx_remembered r ON ${matches}
      WHERE a.digest=? AND a.expires>0 AND a.expires<=? AND r.idleUntil>?`,sid,now,now);
    if(row&&wx.permits(row,row.person))return row;
  }
  const pending=new Map();
  async function verify(sid,row){
    try{await wx.recheck(row.person)}
    catch{
      // No access on a failed directory check. Require a fresh WeCom login.
      s.run('DELETE FROM sessions WHERE digest=? AND expires=?',sid,row.expires);
      return;
    }
    s.tx(()=>{
      // Logout, revocation, a role change or expiry can race the remote read.
      const live=candidate(sid);
      if(!live||live.person!==row.person||live.member!==row.member||live.expires!==row.expires)return;
      const until=Math.min(Date.now()+sessionSeconds*1000,live.idleUntil);
      s.run('UPDATE sessions SET expires=? WHERE digest=? AND expires=?',until,sid,row.expires);
    });
  }
  function renew(sid){
    if(pending.has(sid))return pending.get(sid);
    const row=candidate(sid);
    if(!row)return;
    const work=verify(sid,row).finally(()=>pending.delete(sid));
    pending.set(sid,work);
    return work;
  }
  const enabled=sid=>!!s.get('SELECT 1 FROM wx_remembered WHERE digest=?',sid);
  return {save,purge,touch,renew,enabled};
}
