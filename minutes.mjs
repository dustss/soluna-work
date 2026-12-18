import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {join} from 'node:path';
import {stamp,token} from './db.mjs';
import {check,InputError,requireThat,str,ids,dateValue} from './checks.mjs';
import {publish} from './tasks.mjs';

const digest=v=>createHash('sha256').update(v).digest('hex');
const hash=v=>digest(JSON.stringify(v));
const clean=s=>s.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
export function setupMinutes(s){
  s.db.exec(`
    CREATE TABLE IF NOT EXISTS meeting_batches(
      id INTEGER PRIMARY KEY, hash TEXT UNIQUE NOT NULL, original TEXT NOT NULL,
      actor INTEGER REFERENCES people, imported TEXT NOT NULL, sheets TEXT NOT NULL, source BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS meeting_items(
      id INTEGER PRIMARY KEY, identity TEXT UNIQUE NOT NULL, task INTEGER UNIQUE REFERENCES tasks
    );
    CREATE TABLE IF NOT EXISTS meeting_deletions(
      item INTEGER PRIMARY KEY REFERENCES meeting_items, actor INTEGER NOT NULL REFERENCES people, at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS meeting_versions(
      id INTEGER PRIMARY KEY, item INTEGER NOT NULL REFERENCES meeting_items,
      batch INTEGER REFERENCES meeting_batches, actor INTEGER REFERENCES people,
      fingerprint TEXT NOT NULL, record TEXT NOT NULL, at TEXT NOT NULL,
      UNIQUE(batch,item)
    );
    CREATE INDEX IF NOT EXISTS version_item ON meeting_versions(item,id);
    CREATE TABLE IF NOT EXISTS meeting_notes(
      id INTEGER PRIMARY KEY, item INTEGER NOT NULL REFERENCES meeting_items,
      actor INTEGER NOT NULL REFERENCES people, kind TEXT CHECK(kind IN ('event','result')),
      body TEXT NOT NULL, happened TEXT NOT NULL, at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS meeting_files(
      id INTEGER PRIMARY KEY,batch INTEGER REFERENCES meeting_batches,note INTEGER REFERENCES meeting_notes,
      label TEXT, file TEXT NOT NULL, content BLOB NOT NULL,
      CHECK((batch IS NULL)<>(note IS NULL))
    );
  `);
}

let readers=0;
export function readMinutes(bytes){
  check(bytes.length>0&&bytes.length<=12_000_000,'请选择不超过 12 MB 的 .xlsx 会议纪要');
  requireThat(readers<2,'有其他表格正在读取，请稍后重试',429);
  readers++;
  return new Promise((resolve,reject)=>{
    const child=execFile(process.env.STATION_PYTHON||'python3',['-I','-B',join(import.meta.dirname,'minutes_reader.py')],
      {timeout:15000,maxBuffer:30*1024*1024,encoding:'utf8',env:{PATH:process.env.PATH,LANG:'en_US.UTF-8'}},(err,out)=>{
        readers--;
        if(err)return reject(new InputError(err.code==='ENOENT'?'服务尚未安装 Python 3':'读取失败，请使用未加密的 .xlsx 文件并检查文件大小'));
        try{
          const data=JSON.parse(out);
          check(data.rows.some(r=>r.title),'没有找到事项。请检查“岗位、要做的事、详情、完成时限、状态”表头');
          resolve(data);
        }catch(e){reject(e instanceof InputError?e:new InputError('表格格式无法识别'))}
      });
    child.stdin.on('error',()=>{});
    child.stdin.end(bytes);
  });
}

// Matching never uses the serial column or a broad similarity score. Even identical
// titles in the same section retain separate occurrences. Hidden items stay private.
export function prepareImport(s,me,book,original,bytes,confirmHash=null){
  requireThat(me.manager);
  const key=digest(bytes),seen=new Map();
  if(confirmHash!==null)requireThat(confirmHash===key,'文件已改变，请重新预览',409);
  const previous=s.get('SELECT id FROM meeting_batches WHERE hash=?',key);
  const rows=book.rows.map(r=>{
    const base=hash([clean(r.sheet),clean(r.team),clean(r.title)||'row:'+r.row]);
    const occurrence=seen.get(base)||0;
    seen.set(base,occurrence+1);
    const identity=hash([base,occurrence]);
    const known=s.get(`SELECT i.id,v.fingerprint,d.item deleted FROM meeting_items i JOIN meeting_versions v ON v.item=i.id
      LEFT JOIN meeting_deletions d ON d.item=i.id WHERE identity=? AND v.batch IS NOT NULL ORDER BY v.id DESC LIMIT 1`,identity);
    if(known?.deleted)return {record:r,change:'deleted'};
    const fingerprint=hash([r.title,r.team,r.status,r.owner,r.due,r.cells,r.flags,r.pictures.map(n=>digest(book.pictures[n-1].data))]);
    const change=previous||known?.fingerprint===fingerprint?'same':known?'revision':'fresh';
    return {record:r,identity,fingerprint,change,known:known?.id};
  });
  const counts={fresh:0,revision:0,same:0,deleted:0};
  for(const r of rows)counts[r.change]++;
  const summary={hash:key,counts,sheets:book.sheets,pictures:book.pictures.length,previous:previous?.id};
  if(confirmHash===null)return {...summary,rows:rows.map(({record,change})=>({...record,change}))};
  if(previous)return summary;
  const now=stamp();
  const batch=s.insert('INSERT INTO meeting_batches(hash,original,actor,imported,sheets,source) VALUES(?,?,?,?,?,?)',key,original,me.id,now,JSON.stringify(book.sheets),bytes);
  for(const r of rows){
    if(r.change==='same'||r.change==='deleted')continue;
    const item=r.known||s.insert('INSERT INTO meeting_items(identity) VALUES(?)',r.identity);
    s.run('INSERT INTO meeting_versions(item,batch,actor,fingerprint,record,at) VALUES(?,?,?,?,?,?)',item,batch,me.id,r.fingerprint,JSON.stringify(r.record),now);
  }
  for(const pic of book.pictures)s.run('INSERT INTO meeting_files(batch,label,file,content) VALUES(?,?,?,?)',batch,pic.sheet+'!'+pic.cell,pic.name,Buffer.from(pic.data,'base64'));
  return {...summary,batch};
}

export function meetingState(s,me){
  requireThat(me.manager);
  const meetings=s.all('SELECT id,task FROM meeting_items WHERE id NOT IN (SELECT item FROM meeting_deletions) ORDER BY id')
    .map(({id,task})=>({id,task,versions:[],notes:[]}));
  const byId=new Map(meetings.map(m=>[m.id,m]));
  for(const v of s.all(`SELECT id,item,batch,actor,record,at,fingerprint FROM meeting_versions
    WHERE item NOT IN (SELECT item FROM meeting_deletions) ORDER BY id DESC`)){
    const m=byId.get(v.item);
    if(m.versions.at(-1)?.fingerprint===v.fingerprint)continue;
    m.versions.push({...v,record:JSON.parse(v.record)});
  }
  for(const note of s.all(`SELECT * FROM meeting_notes WHERE item NOT IN (SELECT item FROM meeting_deletions)
    ORDER BY happened DESC,id DESC`))byId.get(note.item).notes.push(note);
  return {meetings,batches:s.all('SELECT id,original,imported,actor FROM meeting_batches ORDER BY id DESC'),
    meetingFiles:s.all(`SELECT f.id,f.batch,f.note,f.label,f.file FROM meeting_files f LEFT JOIN meeting_notes n ON n.id=f.note
      LEFT JOIN meeting_deletions d ON d.item=n.item WHERE d.item IS NULL ORDER BY f.id`)};
}

export function meetingAction(s,me,p,who,attach,uploads){
  requireThat(me.manager);
  if(p.action==='meetingNew'){
    const item=s.insert('INSERT INTO meeting_items(identity) VALUES(?)',token());
    const record={title:str(p,'title',120),team:str(p,'team',60),detail:str(p,'detail',3000,false),owner:'',due:str(p,'dueText',150,false),
      status:'未开始',pictures:[],flags:[],cells:{},notes:[]};
    if(record.detail)record.notes.push({cell:'补充说明',body:record.detail});
    s.run('INSERT INTO meeting_versions(item,actor,record,fingerprint,at) VALUES(?,?,?,?,?)',item,me.id,JSON.stringify(record),hash(record),stamp());
    return {meeting:item};
  }
  const lookup=id=>{
    const v=s.get(`SELECT i.id,i.task,v.id version,v.record FROM meeting_items i JOIN meeting_versions v ON v.item=i.id
      WHERE i.id=? AND i.id NOT IN (SELECT item FROM meeting_deletions) ORDER BY v.id DESC LIMIT 1`,id);
    requireThat(v,'事项已变更，请关闭窗口后重新查看',409);
    return {...v,record:JSON.parse(v.record)};
  };
  if(p.action==='meetingDelete'){
    check(p.confirmed===true,'请先确认删除会议事项');
    const m=lookup(+p.meeting);
    requireThat(m.version===p.version,'事项已更新，请关闭窗口后重新查看',409);
    s.run('INSERT INTO meeting_deletions(item,actor,at) VALUES(?,?,?)',m.id,me.id,stamp());
    return {};
  }
  if(p.action==='meetingRevise'){
    const m=lookup(+p.meeting);
    requireThat(m.version===p.version,'原始事项有更新，请重新打开核对',409);
    const r={...m.record,title:str(p,'title',300),team:str(p,'team',60),owner:str(p,'ownerText',60,false),
      due:str(p,'dueText',150,false),status:str(p,'originalStatus',60,false),correction:str(p,'reason',500)};
    r.flags=r.flags.filter(l=>!['无标题','状态待核'].includes(l));
    if(!['未开始','进行中','已完成'].includes(r.status))r.flags.push('状态待核');
    const base=s.get('SELECT batch FROM meeting_versions WHERE id=?',m.version);
    r.sourceBatch=base.batch||r.sourceBatch||null;
    s.run('INSERT INTO meeting_versions(item,actor,record,fingerprint,at) VALUES(?,?,?,?,?)',m.id,me.id,JSON.stringify(r),hash(r),stamp());
    return {meeting:m.id};
  }
  if(p.action==='meetingNote'){
    const m=lookup(+p.meeting);
    check(['event','result'].includes(p.kind),'请选择事件或交付结果');
    const happened=dateValue(p.happened);
    check(happened<=stamp().slice(0,16),'请填写实际发生时间');
    const note=s.insert('INSERT INTO meeting_notes(item,actor,kind,body,happened,at) VALUES(?,?,?,?,?,?)',m.id,me.id,p.kind,str(p,'body',6000),happened,stamp());
    for(const f of uploads)s.run('INSERT INTO meeting_files(note,file,content) VALUES(?,?,?)',note,f.name,f.bytes);
    return {meeting:m.id};
  }
  const picks=ids(p.items);
  check(picks.length>0,'请勾选待发布事项');
  const tasks=[];
  for(const id of picks){
    const m=lookup(id);
    requireThat(!m.task&&m.version===p.versions?.[id],'事项已更新或已转任务，请刷新核对',409);
    const r=m.record;
    check(r.title,'请核对标题再发布任务');
    if(picks.length>1)check(!r.flags.length&&['未开始','进行中'].includes(r.status),'隐藏、已完成、含图片或需核对的事项请单独处理');
    const body={...p,action:'create',parent:null,parents:[],title:picks.length===1?p.title:r.title,
      brief:picks.length===1?p.brief:r.title};
    // The original notes and workbook never enter the employee-visible task stream.
    const result=publish(s,me,body,who,attach);
    s.run('UPDATE meeting_items SET task=? WHERE id=? AND task IS NULL',result.task,id);
    tasks.push(result.task);
  }
  return {task:tasks.length===1?tasks[0]:undefined,created:tasks.length};
}
