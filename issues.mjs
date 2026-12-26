import {check,requireThat} from './checks.mjs';
import {stamp} from './db.mjs';
import {available,allocateIssue,issuePolicy} from './issue-policy.mjs';

// The register is independent of tasks. Task deletion, optional review, drafts
// and the task assistant must never alter the record or its approval policy.
export function setupIssues(s){
  s.tx(()=>s.db.exec(`
    CREATE TABLE IF NOT EXISTS issue_policies(
      version INTEGER PRIMARY KEY, actor INTEGER REFERENCES people, at TEXT NOT NULL,
      mode TEXT NOT NULL CHECK(mode IN ('creator','fixed','random')), owner INTEGER REFERENCES people,
      reviewer INTEGER NOT NULL REFERENCES people, people TEXT NOT NULL, departments TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS issues(
      id INTEGER PRIMARY KEY, creator INTEGER NOT NULL REFERENCES people,
      owner INTEGER NOT NULL REFERENCES people, reviewer INTEGER NOT NULL REFERENCES people,
      policyVersion INTEGER NOT NULL REFERENCES issue_policies, allocation TEXT NOT NULL,
      title TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('doing','review','closed')),
      version INTEGER NOT NULL DEFAULT 1, seen TEXT, returned INTEGER NOT NULL DEFAULT 0,
      submission INTEGER REFERENCES issue_events, closed TEXT,
      CHECK(owner<>reviewer), CHECK((status='doing')=(submission IS NULL)), CHECK((status='closed')=(closed IS NOT NULL))
    );
    CREATE INDEX IF NOT EXISTS issues_owner ON issues(owner,status);
    CREATE INDEX IF NOT EXISTS issues_reviewer ON issues(reviewer,status,seen);
    CREATE TABLE IF NOT EXISTS issue_events(
      id INTEGER PRIMARY KEY, issue INTEGER NOT NULL REFERENCES issues,
      actor INTEGER NOT NULL REFERENCES people, at TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('create','ack','supplement','progress','handoff','submit','return','accept','reopen')),
      owner INTEGER NOT NULL REFERENCES people, body TEXT NOT NULL,
      original TEXT NOT NULL, source INTEGER REFERENCES issue_events
    );
    CREATE UNIQUE INDEX IF NOT EXISTS issue_origin ON issue_events(issue) WHERE kind='create';
    CREATE INDEX IF NOT EXISTS issue_journal ON issue_events(issue,id);
    CREATE TABLE IF NOT EXISTS issue_files(
      id INTEGER PRIMARY KEY, event INTEGER NOT NULL REFERENCES issue_events,
      filename TEXT NOT NULL, bytes INTEGER NOT NULL, key TEXT UNIQUE NOT NULL
    );
    CREATE INDEX IF NOT EXISTS issue_attachments ON issue_files(event);
  `));
}

export function issueDesk(s,me,list=false){
  const counts=s.get(`SELECT
    count(*) FILTER(WHERE owner=? AND status='doing') handling,
    count(*) FILTER(WHERE reviewer=? AND status='doing' AND seen IS NULL) unseen,
    count(*) FILTER(WHERE reviewer=? AND status='review') reviewing
    FROM issues WHERE owner=? OR reviewer=?`,me.id,me.id,me.id,me.id,me.id);
  const desk={...counts};
  if(list){
    desk.policy=issuePolicy(s,me);
    desk.reviewer=desk.policy.reviewer;
  }
  // Only load the company register on its own page. Details and files are
  // retrieved separately, not included in task exports or assistant context.
  if(list)desk.rows=s.all(`SELECT i.*,substr(e.body,length(i.title)+1,150) excerpt
    FROM issues i JOIN issue_events e ON e.issue=i.id AND e.kind='create'
    ORDER BY i.status='closed',i.updated DESC,i.id DESC`);
  return desk;
}

export function findIssues(s,query){
  check(typeof query==='string'&&query.trim()&&query.length<=100,'搜索内容限 100 字');
  const term=query.toLowerCase().trim();
  return s.all(`SELECT DISTINCT issue FROM issue_events WHERE instr(lower(body),?)>0
    OR instr(lower(original),?)>0`,term,term).map(row=>row.issue);
}

function readIssue(s,id){
  check(Number.isSafeInteger(id)&&id>0,'请选择问题单');
  const row=s.get('SELECT * FROM issues WHERE id=?',id);
  requireThat(row,'问题单不存在',404);
  return row;
}
export function issueDetail(s,id){
  const row=readIssue(s,id);
  const events=s.all('SELECT * FROM issue_events WHERE issue=? ORDER BY id DESC',id);
  const byId=new Map(events.map(e=>[e.id,{...e,files:[]}]));
  for(const f of s.all(`SELECT f.id,f.event,f.filename,f.bytes FROM issue_files f
    JOIN issue_events e ON e.id=f.event WHERE e.issue=? ORDER BY f.id`,id))byId.get(f.event).files.push(f);
  return {...row,events:[...byId.values()]};
}

function field(p,key,label,limit,required=false){
  const value=p[key]??'';
  check(typeof value==='string'&&(!required||value.trim()),'请填写'+label);
  check(value.trim().length<=limit,label+'最多 '+limit+' 字');
  return value.trim();
}
function assignment(s,me,p,reviewer){
  check(available(s,p.owner,me.direct),'请选择在用的负责人');
  check(p.owner!==reviewer,'负责人和验收人须由不同的人担任');
  return p.owner;
}

function subject(body){
  const line=body.split(/[\r\n。！？]/).find(part=>part.trim())?.trim()||body;
  return Array.from(line).slice(0,60).join('');
}

// Always execute in the same write transaction as attachment registration.
export function issueAction(s,me,p,files=[]){
  requireThat(p.asUser===me.id,'登录账号已变化，请刷新后重试',409);
  requireThat(available(s,me.id,me.direct),'当前账号不可用');
  const kind=p.action.slice('issue-'.length),at=stamp();
  check(p.action==='issue-'+kind&&['create','ack','supplement','progress','handoff','submit','return','accept','reopen'].includes(kind),'不支持此操作');
  const body=field(p,'body',({create:'问题描述',handoff:'转交原因',return:'退回原因',submit:'处理结果',reopen:'重开原因'})[kind]||'记录内容',
    ['create','supplement'].includes(kind)?60000:4000,
    !['ack','accept'].includes(kind)&&!(kind==='supplement'&&files.length));
  const original=kind==='create'?field(p,'original','原始描述',60000):'';
  function record(id,owner,source=null){
    const event=s.insert(`INSERT INTO issue_events(issue,actor,at,kind,owner,body,original,source)
      VALUES(?,?,?,?,?,?,?,?)`,id,me.id,at,kind,owner,body,original===body?'':original,source);
    for(const f of files)s.run('INSERT INTO issue_files(event,filename,bytes,key) VALUES(?,?,?,?)',event,f.filename,f.bytes,f.key);
    return event;
  }
  if(kind==='create'){
    const {owner,reviewer,policyVersion,mode}=allocateIssue(s,me,p);
    const id=s.insert(`INSERT INTO issues(creator,owner,reviewer,policyVersion,allocation,title,created,updated,status,seen)
      VALUES(?,?,?,?,?,?,?,?,'doing',?)`,me.id,owner,reviewer,policyVersion,mode,subject(body),at,at,me.id===reviewer?at:null);
    record(id,owner);
    return {issue:id};
  }

  const row=readIssue(s,p.issue);
  const owner=me.id===row.owner,creator=me.id===row.creator,reviewer=me.id===row.reviewer;
  requireThat(owner||creator||reviewer||me.manager&&kind==='handoff','没有权限执行此操作');
  // A long paste or upload can overlap a handoff, progress note or submission.
  // Only append across those changes, never across a close or another upload.
  const canAppend=kind==='supplement'&&creator&&Number.isSafeInteger(p.version)&&p.version>0&&p.version<row.version&&
    !s.get(`SELECT 1 FROM (SELECT kind FROM issue_events WHERE issue=? ORDER BY id DESC LIMIT ?)
      WHERE kind IN ('supplement','accept','reopen')`,row.id,row.version-p.version);
  requireThat(p.version===row.version||canAppend,'问题单已有新记录，请重新打开后再提交',409);
  const doing=row.status==='doing';
  let {status,seen,returned,submission,closed}=row;
  let next=row.owner,source=null;
  switch(kind){
    case 'ack':
      requireThat(reviewer&&doing&&!seen,'仅验收人可确认待知悉的问题单');
      break;
    case 'supplement':
      requireThat(creator&&status!=='closed','只有创建者可在关单前补充问题信息');
      if(!reviewer)seen=null;
      source=submission;
      break;
    case 'progress':
      requireThat(doing&&(owner||reviewer),'仅处理人和验收人可以记录处理进展');
      break;
    case 'handoff':
      requireThat(doing,'仅处理中的问题单可转交');
      next=assignment(s,me,p,row.reviewer);
      check(next!==row.owner,'请选择新的负责人');
      break;
    case 'submit':
      requireThat(doing&&owner,'只有当前负责人可提交关单');
      requireThat(available(s,row.reviewer,me.direct),'原验收账号不可用，请联系管理员核实',409);
      status='review';returned=0;
      break;
    case 'return':
    case 'accept':
      requireThat(reviewer&&status==='review','只有指定验收人可处理待验收的问题单');
      requireThat(p.source===submission,'待验收的处理结果已变化，请重新核对',409);
      source=submission;
      if(kind==='return'){status='doing';returned=1;submission=null}
      else{status='closed';closed=at}
      break;
    case 'reopen':
      requireThat(status==='closed'&&(creator||reviewer),'仅发起人或验收人可以重开已关闭的问题单');
      source=submission;submission=null;closed=null;status='doing';seen=null;
      break;
  }
  if(reviewer&&!seen)seen=at;
  const event=record(row.id,next,source);
  if(kind==='submit')submission=event;
  s.run(`UPDATE issues SET owner=?,updated=?,status=?,seen=?,returned=?,submission=?,closed=?,
    version=version+1 WHERE id=?`,next,at,status,seen,returned,submission,closed,row.id);
  return {issue:row.id};
}
