// Each task has one identity. Edges and adopted, immutable submission events
// are independent of the legacy tree projection. Never infer consent from depth.
export function migrateStation({db,tx,get}){
  const version=get('PRAGMA user_version').user_version;
  if(version>10)throw Error('请使用匹配此数据库版本的任务驿站服务');
  if(version<4)tx(()=>db.exec(`
    CREATE TABLE task_goals(
      task INTEGER NOT NULL REFERENCES tasks, goal INTEGER NOT NULL REFERENCES goals,
      PRIMARY KEY(task,goal)
    );
    CREATE TABLE links(
      src INTEGER NOT NULL REFERENCES tasks, dst INTEGER NOT NULL REFERENCES tasks,
      kind TEXT NOT NULL CHECK(kind IN('part','before','related')),
      needed TEXT, purpose TEXT NOT NULL DEFAULT '', CHECK(src<>dst),
      PRIMARY KEY(src,dst,kind)
    );
    CREATE INDEX links_to ON links(dst,kind);
    CREATE TABLE agreements(
      task INTEGER PRIMARY KEY REFERENCES tasks,
      deliverable TEXT NOT NULL, context TEXT NOT NULL DEFAULT '', scope TEXT NOT NULL DEFAULT '',
      materials TEXT NOT NULL DEFAULT '', limits TEXT NOT NULL DEFAULT '',
      mode TEXT NOT NULL CHECK(mode IN('publisher','assigned','self','unconfirmed')),
      risk TEXT NOT NULL CHECK(risk IN('low','normal','high')),
      grantedBy INTEGER REFERENCES people, fileRequired INTEGER NOT NULL DEFAULT 0,
      reviewDue TEXT
    );
    CREATE TABLE plans(
      task INTEGER NOT NULL REFERENCES tasks, person INTEGER NOT NULL REFERENCES people,
      day TEXT, position INTEGER, PRIMARY KEY(task,person)
    );
    CREATE TABLE adoptions(
      task INTEGER NOT NULL REFERENCES tasks, output INTEGER NOT NULL REFERENCES events,
      actor INTEGER NOT NULL REFERENCES people, note TEXT NOT NULL, receipt INTEGER UNIQUE REFERENCES events,
      PRIMARY KEY(task,output)
    );
    CREATE INDEX source_adopted ON adoptions(output);
    CREATE TABLE submissions(
      event INTEGER PRIMARY KEY REFERENCES events, snapshot TEXT NOT NULL
    );
    CREATE TABLE support(
      request INTEGER PRIMARY KEY REFERENCES requests, needed TEXT, provider INTEGER REFERENCES people,
      promised TEXT, commitment INTEGER REFERENCES events
    );
    INSERT INTO task_goals SELECT id,goal FROM tasks WHERE goal IS NOT NULL;
    INSERT INTO links(src,dst,kind) SELECT id,parent,'part' FROM tasks WHERE parent IS NOT NULL;
    INSERT INTO agreements(task,deliverable,mode,risk)
      SELECT id,criteria,CASE WHEN reviewer=owner THEN 'unconfirmed'
        WHEN reviewer=creator THEN 'publisher' ELSE 'assigned' END,'normal' FROM tasks;
    INSERT INTO plans SELECT task,person,max(day),NULL FROM focus GROUP BY task,person;
    PRAGMA user_version=4;
  `));
  // Trash is independent of the workflow status. Keep the original records and
  // foreign keys intact, including requests, meeting sources and delivery proof.
  if(version<5)tx(()=>db.exec(`
    CREATE TABLE task_trash(
      task INTEGER PRIMARY KEY REFERENCES tasks,
      actor INTEGER NOT NULL REFERENCES people, deletedAt TEXT NOT NULL
    );
    CREATE VIEW live_tasks AS SELECT * FROM tasks WHERE id NOT IN (SELECT task FROM task_trash);
    CREATE VIEW live_adoptions AS SELECT a.* FROM adoptions a
      JOIN live_tasks dst ON dst.id=a.task JOIN events e ON e.id=a.output JOIN live_tasks src ON src.id=e.task;
    -- Restoring an unmet dependency cannot retroactively change a submission.
    -- If the downstream task is returned for revision it must meet the requirement again.
    CREATE VIEW live_links AS SELECT l.* FROM links l
      JOIN live_tasks src ON src.id=l.src JOIN live_tasks dst ON dst.id=l.dst
      WHERE l.kind='related' OR dst.status IN ('todo','doing')
        OR (src.status='done' AND (l.kind='part' OR EXISTS (
          SELECT 1 FROM adoptions a JOIN events e ON e.id=a.output WHERE a.task=l.dst AND e.task=l.src
        )));
    PRAGMA user_version=5;
  `));
  // An instance keeps its own graph. Only fired steps have a task ID.
  if(version<6)tx(()=>db.exec(`
    CREATE TABLE workflows(
      id INTEGER PRIMARY KEY, definition TEXT NOT NULL, editor INTEGER NOT NULL REFERENCES people,
      version INTEGER NOT NULL DEFAULT 1, updated TEXT NOT NULL, nextAt TEXT,
      fault TEXT NOT NULL DEFAULT '', archived INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX workflows_due ON workflows(nextAt) WHERE nextAt IS NOT NULL;
    CREATE TABLE workflow_runs(
      id INTEGER PRIMARY KEY, flow INTEGER NOT NULL REFERENCES workflows,
      version INTEGER NOT NULL, actor INTEGER NOT NULL REFERENCES people, dispatcher INTEGER NOT NULL REFERENCES people,
      label TEXT NOT NULL, note TEXT NOT NULL, at TEXT NOT NULL, slot TEXT, request TEXT,
      snapshot TEXT NOT NULL, initial INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
      fault TEXT NOT NULL DEFAULT '', stopped INTEGER NOT NULL DEFAULT 0,
      UNIQUE(flow,slot), UNIQUE(actor,request)
    );
    CREATE TABLE workflow_steps(
      run INTEGER NOT NULL REFERENCES workflow_runs, node INTEGER NOT NULL,
      task INTEGER NOT NULL UNIQUE REFERENCES tasks, PRIMARY KEY(run,node)
    );
    PRAGMA user_version=6;
  `));
  // Preserve the exact state to restore, including submissions awaiting review.
  // No synthetic progress, completion or deletion events during conversion.
  if(version<7)tx(()=>db.exec(`
    UPDATE tasks SET status='doing' WHERE status='todo';
    ALTER TABLE task_trash ADD COLUMN previousStatus TEXT NOT NULL DEFAULT 'doing'
      CHECK(previousStatus IN ('doing','review','done'));
    UPDATE task_trash SET previousStatus=(SELECT status FROM tasks WHERE id=task_trash.task);
    UPDATE tasks SET status='discarded' WHERE id IN (SELECT task FROM task_trash);
    DROP VIEW live_tasks;
    CREATE VIEW live_tasks AS SELECT * FROM tasks WHERE status!='discarded';
    PRAGMA user_version=7;
  `));
  // An explicit no-review agreement is different from a legacy task awaiting
  // confirmation or a reviewer who has left the company. Keep every old mode.
  if(version<8)tx(()=>db.exec(`
    CREATE TABLE agreements_v8(
      task INTEGER PRIMARY KEY REFERENCES tasks,
      deliverable TEXT NOT NULL, context TEXT NOT NULL DEFAULT '', scope TEXT NOT NULL DEFAULT '',
      materials TEXT NOT NULL DEFAULT '', limits TEXT NOT NULL DEFAULT '',
      mode TEXT NOT NULL CHECK(mode IN('none','publisher','assigned','self','unconfirmed')),
      risk TEXT NOT NULL CHECK(risk IN('low','normal','high')),
      grantedBy INTEGER REFERENCES people, fileRequired INTEGER NOT NULL DEFAULT 0,
      reviewDue TEXT
    );
    INSERT INTO agreements_v8 SELECT task,deliverable,context,scope,materials,limits,mode,risk,grantedBy,fileRequired,reviewDue FROM agreements;
    DROP TABLE agreements;
    ALTER TABLE agreements_v8 RENAME TO agreements;
    PRAGMA user_version=8;
  `));
  // The previous server must refuse to open a database with private tasks.
  // Absence of a row keeps existing and newly created tasks public to the team.
  if(version<9)tx(()=>db.exec(`
    CREATE TABLE IF NOT EXISTS task_visibility(
      task INTEGER PRIMARY KEY REFERENCES tasks,
      audience TEXT NOT NULL CHECK(json_valid(audience))
    );
    PRAGMA user_version=9;
  `));
  // Original task uploads remain immutable. Independent files have no event.
  // Older servers must refuse this store because they ignore file-level grants.
  if(version<10)tx(()=>db.exec(`
    CREATE TABLE IF NOT EXISTS file_versions(
      file INTEGER NOT NULL REFERENCES attachments, version INTEGER NOT NULL CHECK(version>0),
      action TEXT NOT NULL CHECK(action IN ('upload','edit','replace','delete','restore')),
      editor INTEGER NOT NULL REFERENCES people, at TEXT NOT NULL,
      filename TEXT NOT NULL, bytes INTEGER NOT NULL, key TEXT NOT NULL,
      uploader INTEGER NOT NULL REFERENCES people, uploaded TEXT NOT NULL,
      audience TEXT NOT NULL CHECK(json_valid(audience)),
      PRIMARY KEY(file,version)
    );
    CREATE VIEW IF NOT EXISTS current_files AS
      SELECT a.id,a.event,a.restricted AS originalRestricted,
        coalesce(v.version,0) AS version,v.editor,v.at AS updated,v.audience,
        coalesce(v.action='delete',0) AS deleted,
        coalesce(v.filename,a.filename) AS filename,coalesce(v.key,a.key) AS key,
        coalesce(v.bytes,a.bytes) AS bytes,coalesce(v.key<>a.key,0) AS replaced,
        coalesce(v.uploader,e.actor) AS uploader,coalesce(v.uploaded,e.at) AS uploaded,
        (a.restricted OR v.action='delete' OR json_extract(v.audience,'$.mode') IN ('admins','custom')) IS TRUE AS privateEvent
      FROM attachments a LEFT JOIN events e ON e.id=a.event
      LEFT JOIN file_versions v ON v.file=a.id AND v.version=(
        SELECT max(h.version) FROM file_versions h WHERE h.file=a.id
      )
      WHERE a.event IS NOT NULL OR v.file IS NOT NULL;
    PRAGMA user_version=10;
  `));
}

// Keep the existing agreement column for old data and self-review checks.
export const priorityRisk=priority=>[null,'high','normal','low'][priority];

export function saveAgreement(run,id,a){
  const {deliverable,context='',scope='',materials='',limits='',mode,risk=priorityRisk(a.priority),
    grantedBy=null,fileRequired=false,reviewDue=null}=a;
  run(`INSERT INTO agreements(task,deliverable,context,scope,materials,limits,mode,risk,grantedBy,fileRequired,reviewDue)
       VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(task) DO UPDATE SET
       deliverable=excluded.deliverable,context=excluded.context,scope=excluded.scope,
       materials=excluded.materials,limits=excluded.limits,mode=excluded.mode,risk=excluded.risk,
       grantedBy=excluded.grantedBy,fileRequired=excluded.fileRequired,reviewDue=excluded.reviewDue`,
       id,deliverable,context,scope,materials,limits,mode,risk,grantedBy,Number(!!fileRequired),reviewDue);
}
