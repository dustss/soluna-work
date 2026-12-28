import {migrateStation,saveAgreement} from './station-schema.mjs';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync,linkSync,unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, randomUUID, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import {promisify} from 'node:util';

export const today = (offset=0) => new Date(Date.now()+28800000+offset*86400000).toISOString().slice(0,10);
export const stamp = () => new Date(Date.now()+28800000).toISOString().slice(0,19);
export const token = () => randomBytes(32).toString('hex');
const derive=promisify(scrypt);
const settings={N:32768,r:8,p:3,maxmem:64*1024**2};
const newSalt=()=>randomBytes(16).toString('hex');
export function hashPassword(pw){
  const salt=newSalt();
  return 'v2:'+salt+':'+scryptSync(pw,salt,64,settings).toString('hex');
}
export async function encodePassword(pw){
  const salt=newSalt();
  return 'v2:'+salt+':'+(await derive(pw,salt,64,settings)).toString('hex');
}
export async function checkPassword(pw,stored){
  const current=stored.startsWith('v2:');
  const [salt,hex]=(current?stored.slice(3):stored).split(':');
  const hash=await derive(pw,salt,64,current?settings:{});
  const expected=Buffer.from(hex||'','hex');
  return hash.length===expected.length && timingSafeEqual(hash,expected);
}

export function openStore(dir, demo=false){
  mkdirSync(join(dir,'files'),{recursive:true,mode:0o700});
  const db = new DatabaseSync(join(dir,'work.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS meta(name TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS people(
    id INTEGER PRIMARY KEY, login TEXT UNIQUE NOT NULL, name TEXT NOT NULL, team TEXT NOT NULL,
    manager INTEGER NOT NULL DEFAULT 0, password TEXT NOT NULL, active INTEGER DEFAULT 1,
    skills TEXT DEFAULT '', intro TEXT DEFAULT '', interests TEXT DEFAULT '', habits TEXT DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS sessions(
    digest TEXT PRIMARY KEY, person INTEGER REFERENCES people, expires INTEGER
  );
  CREATE TABLE IF NOT EXISTS employee_sessions(
    digest TEXT PRIMARY KEY REFERENCES sessions(digest) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS registrations(
    id INTEGER PRIMARY KEY AUTOINCREMENT, login TEXT UNIQUE NOT NULL, password TEXT NOT NULL,
    name TEXT NOT NULL, team TEXT NOT NULL, submitted INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS temporary_passwords(
    person INTEGER PRIMARY KEY REFERENCES people, expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS setup_profiles(
    person INTEGER PRIMARY KEY REFERENCES people
  );
  CREATE TABLE IF NOT EXISTS account_history(
    id INTEGER PRIMARY KEY, actor INTEGER REFERENCES people, person INTEGER REFERENCES people,
    action TEXT NOT NULL, label TEXT NOT NULL, at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS candidates(
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, team TEXT NOT NULL, linked INTEGER REFERENCES people,
    UNIQUE(name,team)
  );
  CREATE TABLE IF NOT EXISTS goals(
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, metric TEXT, owner INTEGER REFERENCES people
  );
  CREATE TABLE IF NOT EXISTS tasks(
    id INTEGER PRIMARY KEY, title TEXT NOT NULL, brief TEXT NOT NULL, criteria TEXT NOT NULL,
    goal INTEGER REFERENCES goals, parent INTEGER REFERENCES tasks, creator INTEGER REFERENCES people,
    owner INTEGER REFERENCES people, reviewer INTEGER REFERENCES people, priority INTEGER,
    originalDue TEXT NOT NULL, due TEXT NOT NULL, status TEXT DEFAULT 'doing',
    created TEXT, updated TEXT, submitted TEXT, finished TEXT, version INTEGER DEFAULT 1
  );
  CREATE INDEX IF NOT EXISTS by_owner ON tasks(owner,status);
  CREATE TABLE IF NOT EXISTS helpers(
    task INTEGER REFERENCES tasks, person INTEGER REFERENCES people, PRIMARY KEY(task,person)
  );
  CREATE TABLE IF NOT EXISTS events(
    id INTEGER PRIMARY KEY, task INTEGER REFERENCES tasks, actor INTEGER REFERENCES people,
    kind TEXT NOT NULL, body TEXT DEFAULT '', minutes INTEGER DEFAULT 0, at TEXT NOT NULL,
    target INTEGER REFERENCES people, source INTEGER REFERENCES events
  );
  CREATE INDEX IF NOT EXISTS by_task ON events(task,id);
  CREATE TABLE IF NOT EXISTS attachments(
    id INTEGER PRIMARY KEY, event INTEGER REFERENCES events, filename TEXT, bytes INTEGER,
    key TEXT UNIQUE NOT NULL, restricted INTEGER DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS requests(
    id INTEGER PRIMARY KEY, event INTEGER REFERENCES events UNIQUE, task INTEGER REFERENCES tasks,
    applicant INTEGER REFERENCES people, kind TEXT NOT NULL, proposed TEXT, status TEXT DEFAULT 'open',
    resolved INTEGER REFERENCES events
  );
  CREATE UNIQUE INDEX IF NOT EXISTS one_open_extension ON requests(task) WHERE kind='extension' AND status='open';
  CREATE TABLE IF NOT EXISTS focus(
    day TEXT, person INTEGER REFERENCES people, task INTEGER REFERENCES tasks, PRIMARY KEY(day,person,task)
  );
  CREATE TABLE IF NOT EXISTS reviews(
    day TEXT, person INTEGER REFERENCES people, note TEXT DEFAULT '', at TEXT, PRIMARY KEY(day,person)
  );
  CREATE TABLE IF NOT EXISTS reads(person INTEGER PRIMARY KEY REFERENCES people, last INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS draft_publications(
    person INTEGER NOT NULL REFERENCES people, request TEXT NOT NULL, digest TEXT NOT NULL,
    result TEXT NOT NULL, PRIMARY KEY(person,request)
  );
  CREATE TABLE IF NOT EXISTS task_schedules(
    id INTEGER PRIMARY KEY, creator INTEGER NOT NULL REFERENCES people,
    definition TEXT NOT NULL CHECK(json_valid(definition)), nextAt TEXT,
    version INTEGER NOT NULL DEFAULT 1, fault TEXT NOT NULL DEFAULT '', archived INTEGER NOT NULL DEFAULT 0,
    editor INTEGER NOT NULL REFERENCES people, updated TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS task_schedules_due ON task_schedules(nextAt) WHERE nextAt IS NOT NULL;
  CREATE TABLE IF NOT EXISTS scheduled_tasks(
    schedule INTEGER NOT NULL REFERENCES task_schedules, slot TEXT NOT NULL, owner INTEGER NOT NULL REFERENCES people,
    task INTEGER UNIQUE NOT NULL REFERENCES tasks, PRIMARY KEY(schedule,slot,owner)
  );
  CREATE TABLE IF NOT EXISTS conversations(
    id TEXT PRIMARY KEY, author INTEGER NOT NULL REFERENCES people,
    target INTEGER REFERENCES tasks, parent INTEGER REFERENCES tasks, goal INTEGER REFERENCES goals,
    kind TEXT NOT NULL, revision INTEGER NOT NULL, confirmed TEXT, updated TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS conversation_turns(
    thread TEXT NOT NULL REFERENCES conversations, revision INTEGER NOT NULL,
    input TEXT NOT NULL, proposal TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(thread,revision)
  );
  CREATE TABLE IF NOT EXISTS knowledge(
    id INTEGER PRIMARY KEY, author INTEGER NOT NULL REFERENCES people, revision INTEGER NOT NULL,
    title TEXT UNIQUE NOT NULL, updated TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS knowledge_versions(
    article INTEGER NOT NULL REFERENCES knowledge, revision INTEGER NOT NULL,
    editor INTEGER NOT NULL REFERENCES people, title TEXT NOT NULL, body TEXT NOT NULL, sources TEXT NOT NULL,
    at TEXT NOT NULL, PRIMARY KEY(article,revision)
  );
  CREATE INDEX IF NOT EXISTS conversations_author ON conversations(author,updated);
  CREATE TABLE IF NOT EXISTS conversation_tasks(
    task INTEGER NOT NULL REFERENCES tasks, thread TEXT NOT NULL REFERENCES conversations,
    PRIMARY KEY(task,thread)
  );
  CREATE INDEX IF NOT EXISTS conversation_tasks_thread ON conversation_tasks(thread);
  `);
  if(!db.prepare("PRAGMA table_info(people)").all().some(f=>f.name==='nickname')){
    db.exec("ALTER TABLE people ADD COLUMN nickname TEXT NOT NULL DEFAULT ''");
  }
  const all=(s,...a)=>db.prepare(s).all(...a);
  const get=(s,...a)=>db.prepare(s).get(...a);
  const run=(s,...a)=>db.prepare(s).run(...a);
  const insert=(s,...a)=>Number(run(s,...a).lastInsertRowid);
  // Upload bytes are immutable. Each publication has its own attachment key,
  // event, visibility and version history, without copying the bytes N times.
  let linked;
  function linkUpload(file){
    if(!linked)throw Error('Attachment outside transaction');
    const key=randomUUID(),path=join(dir,'files',key);
    linkSync(join(dir,'files',file.key),path);
    linked.push(path);
    return {...file,key};
  }
  function tx(fn){
    db.exec('BEGIN IMMEDIATE');
    linked=[];
    try {const out=fn();db.exec('COMMIT');return out}
    catch(e){
      db.exec('ROLLBACK');
      for(const path of linked)try{unlinkSync(path)}catch{console.error('附件回滚清理失败')}
      throw e;
    }finally{linked=null}
  }
  const mode=demo?'demo':'live';
  run("INSERT OR IGNORE INTO meta VALUES('mode',?)",mode);
  if(get("SELECT value FROM meta WHERE name='mode'").value!==mode) throw Error('演示和正式数据必须使用不同目录');
  migrateStation({db,tx,get});
  function event(task,actor,kind,body='',minutes=0,target=null,source=null,at=stamp()){
    const id=insert('INSERT INTO events(task,actor,kind,body,minutes,target,source,at) VALUES(?,?,?,?,?,?,?,?)',task,actor,kind,body,minutes,target,source,at);
    store.taskNotice?.(id,task,kind,target,actor);
    return id;
  }
  function createTask(data,actor,at=stamp()){
    const {title,brief,criteria,goal,parent,owner,reviewer=null,priority,due,helpers=[],
      goals=goal?[goal]:[],parents=parent?[parent]:[]}=data;
    // Pre-v7 databases still have the old column default.
    const id=insert(`INSERT INTO tasks(title,brief,criteria,creator,owner,reviewer,priority,originalDue,due,created,updated,status)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,'doing')`,title,brief,criteria,actor,owner,reviewer,priority,due,due,at,at);
    for(const g of goals)run('INSERT INTO task_goals VALUES(?,?)',id,g);
    for(const p of parents)run("INSERT INTO links(src,dst,kind) VALUES(?,?,'part')",id,p);
    saveAgreement(run,id,{
      ...data,deliverable:data.deliverable||criteria,
      mode:data.mode||(reviewer===null?'none':reviewer===owner?'unconfirmed':reviewer===actor?'publisher':'assigned')
    });
    for(const p of helpers)run('INSERT INTO helpers VALUES(?,?)',id,p);
    const ev=event(id,actor,'input',brief,0,owner,null,at);
    return {id,ev};
  }
  const store={db,dir,all,get,run,insert,tx,event,createTask,linkUpload};
  return store;
}
