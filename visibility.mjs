import {check,requireThat} from './checks.mjs';
import {stamp} from './db.mjs';

// Use the current roster on every read. A department grant follows transfers,
// not a snapshot of names. Local demo/password teams have no WeCom identifiers.
export function taskDepartments(s,me){
  const groups=new Map();
  if(me.direct){
    for(const d of s.all('SELECT id,parent,name FROM wx_departments ORDER BY id')){
      groups.set(d.id,{key:'wx:'+d.id,name:d.id===1?'公司直属':d.name,parent:d.parent,members:new Set(),mine:false});
    }
    for(const {person,departments} of s.all('SELECT person,departments FROM wx_current_members')){
      for(const id of JSON.parse(departments)){
        const own=groups.get(id);
        if(!own)continue;
        if(person===me.id)own.mine=true;
        // A direct assignment at the corporate root must not grant every department.
        for(let d=own;d&&!d.members.has(person);d=d.parent===1?null:groups.get(d.parent)){
          d.members.add(person);
        }
      }
    }
    for(const d of groups.values()){
      if(d.parent!==1&&groups.has(d.parent))groups.get(d.parent).branch=true;
    }
  }else{
    for(const {id,team} of s.all("SELECT id,trim(team) team FROM people WHERE active=1 AND trim(team)<>'' ORDER BY id")){
      if(!groups.has(team))groups.set(team,{key:'team:'+encodeURIComponent(team),name:team,members:new Set(),mine:false});
      const d=groups.get(team);
      d.members.add(id);
      if(id===me.id)d.mine=true;
    }
  }
  const names=new Set(),duplicates=new Set();
  for(const d of groups.values()){
    if(names.has(d.name))duplicates.add(d.name);
    names.add(d.name);
  }
  return [...groups.values()].filter(d=>me.manager||d.mine).map(d=>({
    key:d.key,name:d.name+(duplicates.has(d.name)?' #'+d.key.slice(3):'')+(d.branch?'（含下级）':''),
    mine:d.mine,members:[...d.members]
  })).sort((a,b)=>Number(b.mine)-Number(a.mine)||a.name.localeCompare(b.name,'zh-CN'));
}

// A single read policy for lists, details, attachments, assistant and exports.
// Filtering a panel by department or employee never changes these permissions.
export function taskAccess(s,me,groups){
  const hidden=new Set(),restricted=new Map();
  const rules=s.all(`SELECT v.task,v.audience,t.owner,t.creator,t.reviewer,
    EXISTS(SELECT 1 FROM helpers h WHERE h.task=t.id AND h.person=?) helper
    FROM task_visibility v JOIN tasks t ON t.id=v.task`,me.id);
  let departments;
  for(const row of rules){
    const rule=JSON.parse(row.audience);
    restricted.set(row.task,rule);
    if(me.manager||row.helper||[row.owner,row.creator,row.reviewer].includes(me.id)||rule.people.includes(me.id))continue;
    if(rule.departments.length){
      departments??=new Set((groups||taskDepartments(s,{...me,manager:true})).filter(d=>d.members.includes(me.id)).map(d=>d.key));
      if(rule.departments.some(key=>departments.has(key)))continue;
    }
    hidden.add(row.task);
  }
  // Only integer database primary keys can enter this SQL fragment.
  const table=hidden.size?'(SELECT * FROM live_tasks WHERE id NOT IN ('+[...hidden].join(',')+'))':'live_tasks';
  return {table,hidden,restricted};
}

// Always decide from the stored task, before applying any handoff in the request.
export function canManageTask(me,t){
  return !!me.manager||!!t&&(t.owner===me.id||t.creator===me.id);
}

export function validateAudience(s,me,rule){
  check(rule&&['all','related','custom'].includes(rule.mode),'请选择任务可见范围');
  if(rule.mode!=='custom')return {mode:rule.mode,people:[],departments:[]};
  const {people=[],departments=[]}=rule;
  const valid=new Set(taskDepartments(s,{...me,manager:true}).map(d=>d.key));
  check(Array.isArray(departments)&&departments.every(key=>valid.has(key)),'部门已变更，请刷新后重新选择');
  const active=new Set(s.all('SELECT id FROM people WHERE active=1'+
    (me.direct?' AND id IN (SELECT person FROM wx_current_members WHERE status=1)':'')).map(r=>r.id));
  check(Array.isArray(people)&&people.every(id=>active.has(id)),'成员已变更，请刷新后重新选择');
  check(people.length+departments.length,'请至少选择一个部门或一名员工');
  return {mode:'custom',people:[...new Set(people)].sort((a,b)=>a-b),departments:[...new Set(departments)].sort()};
}

// The caller advances the task version once, including when other fields change.
export function changeAudience(s,me,task,rule,version){
  const current=s.get('SELECT t.owner,t.creator,t.version,v.audience FROM live_tasks t LEFT JOIN task_visibility v ON v.task=t.id WHERE t.id=?',task);
  requireThat(canManageTask(me,current),'仅创建人、当前负责人和管理员可设置可见范围');
  requireThat(current&&current.version===version,'任务已更新，请刷新后重新设置',409);
  const audience=validateAudience(s,me,rule);
  const value=audience.mode==='all'?null:JSON.stringify(audience);
  if(current.audience===value)return false;
  if(value)s.run('INSERT OR REPLACE INTO task_visibility(task,audience) VALUES(?,?)',task,value);
  else s.run('DELETE FROM task_visibility WHERE task=?',task);
  s.event(task,me.id,'visibility',({all:'全员可见',related:'仅任务相关人和管理员可见',custom:'已指定可见的部门或员工'})[audience.mode]);
  return true;
}

export function setAudience(s,me,task,rule,version){
  if(changeAudience(s,me,task,rule,version)){
    s.run('UPDATE tasks SET version=version+1,updated=? WHERE id=?',stamp(),task);
  }
  return {task};
}

// Old snapshots predate taskRefs. Recheck their structured references too,
// including multi-task publications and files generated before a scope change.
export function sourceTasks(sources=[]){
  return [...new Set(sources.flatMap(r=>[r.kind==='task'?r.id:null,...(r.taskRefs||[])]).filter(Number.isSafeInteger))];
}
export function proposalTasks(plan){
  const artifact=plan.artifact;
  return [...new Set([
    ...(plan.taskRefs||[]),plan.taskId,plan.receipt?.result?.task,...(plan.receipt?.result?.tasks||[]),
    ...sourceTasks(plan.sources),
    ...(plan.choices||[]).map(r=>r.id),
    ...(artifact?.style==='ledger'?artifact.rows.map(r=>r[0]):[]),
    ...(artifact?.edges||[]).flatMap(e=>[e.src,e.dst])
  ].filter(Number.isSafeInteger))];
}
export function readableThread(s,c,hidden){
  if(!hidden.size)return true;
  if(hidden.has(c.target)||hidden.has(c.parent))return false;
  if(s.all('SELECT task FROM conversation_tasks WHERE thread=?',c.id).some(r=>hidden.has(r.task)))return false;
  return !s.all('SELECT proposal FROM conversation_turns WHERE thread=?',c.id)
    .some(r=>proposalTasks(JSON.parse(r.proposal)).some(id=>hidden.has(id)));
}
