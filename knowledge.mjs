import {stamp} from './db.mjs';
import deadlines from './web/deadlines.js';
import {check,requireThat,str} from './checks.mjs';
import {taskAccess,readableThread,proposalTasks,sourceTasks} from './visibility.mjs';

const latest=`SELECT k.id,k.author,k.revision,k.updated,v.editor,v.title,v.body,v.sources
 FROM knowledge k JOIN knowledge_versions v ON v.article=k.id AND v.revision=k.revision`;
const permitted=(sources,hidden)=>!hidden.size||!sourceTasks(JSON.parse(sources)).some(id=>hidden.has(id));
const articles=(s,hidden)=>s.all(latest+' ORDER BY k.updated DESC,k.id DESC').filter(r=>permitted(r.sources,hidden));
export function knowledge(s,id,me){
  const hidden=me?taskAccess(s,me).hidden:new Set();
  if(!id)return {list:articles(s,hidden).map(({sources,body,...row})=>({...row,excerpt:body.slice(0,110)}))};
  const doc=s.get('SELECT * FROM knowledge WHERE id=?',Number(id));
  requireThat(doc,'没有找到该条目',404);
  const versions=s.all('SELECT * FROM knowledge_versions WHERE article=? ORDER BY revision DESC',doc.id)
    .filter(r=>permitted(r.sources,hidden)).map(row=>({...row,sources:JSON.parse(row.sources)}));
  requireThat(versions[0]?.revision===doc.revision,'没有找到该条目',404);
  return {...doc,versions};
}

// Citations are copied from server-owned evidence only, never from arbitrary model text.
export function saveKnowledge(s,me,p){
  check(p.confirmed===true&&p.asUser===me.id,'请核对公开内容');
  const {hidden,restricted}=taskAccess(s,me);
  const allowPublic=id=>requireThat(!restricted.has(id),'受限任务不能直接发布到团队知识库');
  const title=str(p,'title',120),body=str(p,'body',6000),at=stamp();
  const existing=p.id?s.get('SELECT * FROM knowledge WHERE id=?',Number(p.id)):null;
  if(p.id){
    requireThat(existing&&(existing.author===me.id||me.manager),'仅作者或主管可更新知识条目');
    requireThat(existing.revision===p.revision,'条目已有新版本，请重新核对',409);
  }
  check(!s.get('SELECT id FROM knowledge WHERE title=? AND id<>?',title,existing?.id||0),'已有同名条目，请核对后更新原条目');
  let sources=existing?JSON.parse(s.get('SELECT sources FROM knowledge_versions WHERE article=? AND revision=?',existing.id,existing.revision).sources):[];
  for(const id of sourceTasks(sources))allowPublic(id);
  if(p.output){
    const out=s.get(`SELECT t.id,t.title,e.id AS output FROM live_tasks t JOIN events e ON e.task=t.id
      WHERE e.kind='output' AND e.id=? AND t.status='done' AND EXISTS(SELECT 1 FROM events a WHERE a.source=e.id AND a.task=t.id AND a.kind IN ('accept','complete'))
      AND NOT EXISTS(SELECT 1 FROM current_files f WHERE f.event=e.id AND f.privateEvent=1)`,Number(p.output));
    requireThat(out,'请使用已归档且无受限附件的成果');
    allowPublic(out.id);
    sources.push({kind:'task',...out});
  }
  if(p.origin){
    const {id,revision}=p.origin;
    const turn=s.get(`SELECT CASE WHEN c.kind='assistant' THEN json_extract(m.proposal,'$.taskId') ELSE c.target END target,m.proposal FROM conversations c JOIN conversation_turns m ON m.thread=c.id
      WHERE c.id=? AND c.author=? AND m.revision=?`,String(id),me.id,Number(revision));
    requireThat(turn,'只能从自己的对话整理知识');
    requireThat(readableThread(s,s.get('SELECT * FROM conversations WHERE id=?',id),hidden),'对话引用的任务已受限');
    const plan=JSON.parse(turn.proposal);
    const evidence=s.all('SELECT proposal FROM conversation_turns WHERE thread=? AND revision<=?',id,Number(revision))
      .flatMap(r=>proposalTasks(JSON.parse(r.proposal)));
    for(const task of evidence)allowPublic(task);
    const refs=plan.sources||[];
    if(turn.target){
      allowPublic(turn.target);
      const source=s.get('SELECT title FROM live_tasks WHERE id=?',turn.target);
      if(source)refs.push({kind:'task',id:turn.target,title:source.title});
    }
    // The visible citation list is bounded. Keep the complete dependency set for future access checks.
    const taskRefs=[...new Set([...sourceTasks(sources),...evidence,...sourceTasks(refs)])];
    sources=[...new Map([...sources,...refs].map(r=>[r.kind+':'+(r.url||r.id||r.title),r])).values()].slice(-15);
    if(taskRefs.length){
      if(!sources.length)sources.push({kind:'summary',title:'对话引用的任务'});
      sources[0].taskRefs=taskRefs;
    }
  }
  const revision=(existing?.revision||0)+1;
  const id=existing?.id||s.insert('INSERT INTO knowledge(author,revision,title,updated) VALUES(?,?,?,?)',me.id,revision,title,at);
  if(existing)s.run('UPDATE knowledge SET title=?,revision=?,updated=? WHERE id=?',title,revision,at,id);
  s.run('INSERT INTO knowledge_versions VALUES(?,?,?,?,?,?,?)',id,revision,me.id,title,body,JSON.stringify(sources),at);
  return {id,revision};
}

function words(value){
  const tokens=new Set();
  for(const part of value.toLowerCase().match(/[a-z0-9]+|[\u3400-\u9fff]+/g)||[]){
    if(/^[a-z0-9]/.test(part)||part.length<2)tokens.add(part);
    else for(let i=0;i<part.length-1;i++)tokens.add(part.slice(i,i+2));
  }
  return [...tokens].slice(0,160);
}
const rank=(text,terms)=>terms.reduce((n,w)=>n+Number(text.toLowerCase().includes(w)),0);
const clip=(text,n=360)=>String(text||'').slice(0,n);
const redact=text=>text.replace(/(?:\+?86[- ]?)?1[3-9]\d{9}\b/g,'[电话]').replace(/\bsk-[a-z0-9_-]{12,}\b/ig,'[密钥]')
  .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi,'[邮箱]').replace(/https?:\/\/\S+/gi,'[链接]');

// Retrieve public facts only. There is intentionally no join to private conversations,
// staff accounts, meeting drafts, personal plans or the contents of attachments.
export function companyContext(s,query,me){
  const {table,hidden}=taskAccess(s,me);
  const terms=words(query);
  const now=stamp().slice(0,16);
  const totals=s.get(`SELECT count(*) total,coalesce(sum(status='done'),0) done,
    coalesce(sum(status='review'),0) review,
    coalesce(sum(status='doing'),0) doing FROM ${table}`);
  totals.overdue=0;
  const goals=s.all('SELECT name,metric FROM goals ORDER BY id DESC LIMIT 20');
  const sources=[{kind:'summary',title:(hidden.size?'可见任务统计':'公司任务统计')+' · '+now,facts:{totals,goals}}];
  const tasks=s.all(`SELECT t.id,t.title,t.status,t.due,t.priority,t.brief,t.updated,t.owner,a.mode,
    coalesce(nullif(p.nickname,''),p.name) AS ownerName,
    (SELECT group_concat(g.name) FROM task_goals a JOIN goals g ON g.id=a.goal WHERE a.task=t.id) goals,
    (SELECT json_group_array(u.id) FROM live_links l JOIN ${table} u ON u.id=l.src WHERE l.dst=t.id AND u.status<>'done' AND l.kind IN ('before','part')) inputIds,
    (SELECT group_concat(u.title) FROM live_links l JOIN ${table} u ON u.id=l.src WHERE l.dst=t.id AND u.status<>'done' AND l.kind IN ('before','part')) pendingInputs
    FROM ${table} t JOIN people p ON t.owner=p.id JOIN agreements a ON a.task=t.id ORDER BY t.updated DESC,t.id DESC`);
  const logs=s.all(`SELECT e.task,e.kind,substr(e.body,1,460) AS text,e.at FROM events e JOIN ${table} t ON t.id=e.task
    WHERE e.kind IN ('progress','report','decision','help','extension','resolve','output','accept','complete','return','material','comment','question')
    AND NOT EXISTS(SELECT 1 FROM current_files a WHERE a.event=e.id AND a.privateEvent=1)
    AND (e.source IS NULL OR e.source IN (SELECT ev.id FROM events ev JOIN ${table} origin ON ev.task=origin.id))
    ORDER BY e.id DESC`);
  const events=new Map();
  for(const e of logs){
    const list=events.get(e.task)||[];
    if(list.length<4||rank(e.text,terms)>0&&list.length<6)list.push({kind:e.kind,text:e.text,at:e.at});
    events.set(e.task,list);
  }
  const risks=/卡[在哪点]|延期|阻塞|延误|逾期|风险|障碍|求助|难点|优先/.test(query);
  for(const t of tasks){
    const notes=events.get(t.id)||[];
    const late=t.status==='doing'&&deadlines.passed(t.due,now);
    if(late)totals.overdue++;
    t.overdue=late;
    t.due=deadlines.day(t.due);
    t.score=rank(t.title,terms)*4+rank([t.brief,t.goals,t.ownerName,...notes.map(x=>x.text)].join(' '),terms)
      +Number(query.includes(t.ownerName))*7+Number(/我的|我负责/.test(query)&&me.id===t.owner)*6
      +(risks?(late?8:0)+(t.pendingInputs?6:0)+(t.priority===1&&t.status!=='done'?2:0):0);
  }
  const docs=articles(s,hidden).map(d=>({...d,score:rank(d.title,terms)*4+rank(d.body,terms)}));
  for(const d of docs.sort((a,b)=>b.score-a.score).filter(d=>d.score||/知识库|条目/.test(query)).slice(0,5))
    sources.push({kind:'knowledge',id:d.id,title:d.title,revision:d.revision,taskRefs:sourceTasks(JSON.parse(d.sources)),facts:clip(d.body,1700)});
  const broad=risks||/公司|全局|概况|概览|手头|团队|进展|今天|明天|验收|汇报/.test(query);
  for(const t of tasks.sort((a,b)=>b.score-a.score).filter(t=>t.score||broad).slice(0,14)){
    const {id,title,owner,score,brief,inputIds,...fields}=t;
    const notes=events.get(id)||[];
    const receipt=['review','done'].includes(t.status)?notes.findIndex(e=>e.kind==='output'):-1;
    sources.push({kind:'task',id,title,taskRefs:JSON.parse(inputIds),facts:{...fields,mine:owner===me.id,brief:clip(brief),events:receipt>=0?notes.slice(0,receipt+1):notes}});
  }
  return sources.map(s=>({...s,title:redact(s.title),facts:JSON.parse(redactSafe(s.facts))}));
}
function redactSafe(facts){
  return JSON.stringify(facts,(_,value)=>typeof value==='string'?redact(value):value);
}

export function chatPlan(data,context){
  const body=clip(data?.body,6000).trim();
  check(body,'没有得到可用回答，请重试。');
  const valid=[...new Set((Array.isArray(data?.refs)?data.refs:[]).filter(i=>Number.isInteger(i)&&i>0&&i<=context.sources.length))];
  const cited=[...body.matchAll(/\[(\d+)\]/g)].map(m=>+m[1]).filter(i=>i>0&&i<=context.sources.length);
  const matched=context.sources.flatMap((s,i)=>['knowledge','task'].includes(s.kind)&&body.includes(s.title)?[i+1]:[]);
  if(/知识库|条目/.test(body)&&!valid.some(i=>context.sources[i-1].kind==='knowledge')){
    const entry=context.sources.findIndex(s=>s.kind==='knowledge');
    if(entry>=0)matched.push(entry+1);
  }
  const indices=[...new Set([...(valid.length?valid:context.kind==='web'?context.sources.map((_,i)=>i+1):[]),...cited,...matched])];
  if(context.kind==='chat'&&/全公司|公司.{0,6}任务|总计|共\s*\d+\s*项/.test(body)&&!indices.includes(1))indices.unshift(1);
  const sources=indices.map(i=>{
    const {facts,...source}=context.sources[i-1];
    if(source.kind==='summary')source.totals=facts.totals;
    return {...source,ref:i};
  });
  return {action:'answer',body,sources,questions:[],warnings:[],title:clip(data.title,120),note:clip(data.note,5000)};
}
