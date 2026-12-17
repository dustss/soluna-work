// Offline operator tool. Run as the service account under the release lock,
// with the server stopped. No HTTP path can arm or revert an installation.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,lstatSync,realpathSync} from 'node:fs';
import {resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {setupProof,revertIdentity,directPhase} from '../wecom/direct.mjs';
const must=ok=>{if(!ok)throw Error('Precondition failed')};
export function offline(db){
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000');
  const get=(sql,...a)=>db.prepare(sql).get(...a);
  const run=(sql,...a)=>db.prepare(sql).run(...a);
  function tx(fn){
    db.exec('BEGIN IMMEDIATE');
    try{fn();db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}
  }
  return {db,get,run,tx};
}
export function arm(s,backup,primary,enterprise,agent,original){
  // Match all four immutable binding attributes, the independently configured
  // administrator, the grant, and an actual active WeCom session at both points.
  s.tx(()=>{
    must(!directPhase(s)&&!s.get('PRAGMA foreign_key_check'));
    for(const db of [original,backup])must(db.prepare('PRAGMA integrity_check').get().integrity_check==='ok'&&
      !db.prepare('PRAGMA foreign_key_check').get()&&db.prepare('SELECT count(*) n FROM wx_binding').get().n===1);
    const select=`SELECT b.realm,b.member,b.person,b.version,g.scope,g.at
      FROM wx_binding b JOIN people p ON b.person=p.id JOIN wx_grant g
        ON substr(g.scope,instr(g.scope,'/')+1)=? AND g.agent=?
      WHERE p.id=? AND p.active=1 AND p.manager=1
      AND NOT EXISTS(SELECT 1 FROM temporary_passwords WHERE person=p.id)`;
    const first=original.prepare(select).all(enterprise,agent,primary);
    const before=backup.prepare(select).all(enterprise,agent,primary);
    const rows=s.db.prepare(select).all(enterprise,agent,primary);
    must(rows.length===1&&before.length===1&&Object.keys(rows[0]).every(k=>rows[0][k]===before[0][k]));
    must(first.length===1&&Object.keys(rows[0]).every(k=>rows[0][k]===first[0][k]));
    must(s.get('SELECT count(*) n FROM wx_binding').n===1);
    const p=rows[0];
    // Original checkpoint proves identity/session continuity. Both the management
    // checkpoint and live database independently require the management view.
    const valid=`SELECT a.digest,a.expires FROM sessions a JOIN wx_session w ON w.digest=a.digest
      WHERE a.person=? AND w.member=? AND w.scope=? AND a.expires>?`;
    const q=valid+` AND NOT EXISTS (SELECT 1 FROM employee_sessions v WHERE v.digest=a.digest) ORDER BY a.expires DESC`;
    const args=[primary,p.member,p.scope,Date.now()+120000];
    const initial=original.prepare(valid).all(...args);
    const prior=backup.prepare(q).all(...args);
    const matches=s.db.prepare(q).all(...args).filter(row=>[initial,prior].every(list=>
      list.some(old=>row.digest===old.digest&&row.expires===old.expires)));
    must(matches.length===1);
    const proof=matches[0];
    setupProof(s);
    s.run("INSERT INTO wx_cutover VALUES(1,'armed',?,?,?,?,?,?,?)",p.realm,p.member,p.person,p.version,p.at,Date.now()+300000,proof.digest);
  });
}
if(process.argv[1]&&resolve(process.argv[1])===import.meta.filename){
  let db,backup,original;
  try{
    must(process.getuid()!==0&&process.argv.length===3);
    const op=process.argv[2];
    must(['arm','rollback','cancel'].includes(op));
    const pid=execFileSync('systemctl',['show','soluna.service','--property=MainPID','--value'],{encoding:'utf8'}).trim();
    must(pid==='0');
    const dir='/var/lib/soluna',database=dir+'/work.sqlite';
    must(realpathSync(database)===database&&lstatSync(database).uid===process.getuid());
    db=new DatabaseSync(database);
    const s=offline(db);
    if(op==='arm'){
      const cfg='/etc/systemd/system/soluna.service.d/80-wecom-login.conf';
      must(lstatSync(cfg).isFile()&&lstatSync(cfg).uid===0);
      const raw=readFileSync(cfg,'utf8').match(/^\s*Environment=["']?STATION_ADMIN_PERSON_ID=(\d+)["']?\s*$/m);
      const anchor=dir+'/snapshot/2026-12-16T13-49-06.056Z.sqlite';
      must(realpathSync(anchor)===anchor);
      original=new DatabaseSync(anchor,{readOnly:true});
      const snapshot=dir+'/snapshot/2026-12-16T14-13-32.039Z.sqlite';
      must(realpathSync(snapshot)===snapshot);
      backup=new DatabaseSync(snapshot,{readOnly:true});
      must(s.get('SELECT count(*) n FROM people').n===21&&s.get('SELECT count(*) n FROM tasks').n===1&&
        s.get("SELECT count(*) n FROM tasks WHERE status='todo' AND owner=creator AND owner=? AND reviewer NOT IN (SELECT person FROM wx_binding)",+raw[1]).n===1);
      arm(s,backup,+raw[1],'ww006b70b93235c4b0','1000004',original);
    }else if(op==='rollback'){
      revertIdentity(s);
    }else{
      s.tx(()=>{
        must(directPhase(s)==='armed');
        s.run("UPDATE wx_cutover SET phase='cancelled',sid=NULL,expires=0 WHERE slot=1");
      });
    }
    console.log('identity_operation=ok');
  }catch{console.log('identity_operation=stop');process.exitCode=1}
  finally{original?.close();backup?.close();db?.close()}
}
