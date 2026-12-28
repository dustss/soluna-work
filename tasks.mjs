import {stamp,today} from './db.mjs';
import {priorityRisk,saveAgreement} from './station-schema.mjs';
import {check,requireThat,str,dateValue,submissionDate,ids,criteriaList} from './checks.mjs';
import deadlines from './web/deadlines.js';
import {taskAccess,validateAudience,changeAudience} from './visibility.mjs';

const active=t=>t?.status==='doing';
const goalIds=(s,id)=>s.all('SELECT goal FROM task_goals WHERE task=?',id).map(g=>g.goal);
const parentsOf=(s,id)=>s.all("SELECT t.* FROM live_links l JOIN live_tasks t ON l.dst=t.id WHERE l.src=? AND l.kind='part'",id);
const labels={title:'标题',brief:'任务目标',deliverable:'交付物',criteria:'完成标准',context:'背景',scope:'范围',materials:'输入',limits:'约束',
  priority:'优先级',reviewer:'验收人',mode:'确认方式',fileRequired:'必须交附件',reviewDue:'验收期限',goals:'关联目标',helpers:'协作人'};
function readPriority(value){
  const priority=Number(value);
  check([1,2,3].includes(priority),'优先级无效');
  return priority;
}
const modes={none:'无需验收',publisher:'发布人亲审',assigned:'指定确认',self:'获授权自验',unconfirmed:'需重新指定'};
function changes(old,next,person,keys=Object.keys(labels)){
  const combined=old.deliverable===old.criteria&&next.deliverable===next.criteria;
  const display=(k,v)=>{
    if(k==='reviewer')return v==null?'无':person(v);
    if(k==='helpers')return v.map(person).join('、')||'无';
    if(k==='mode')return modes[v];
    if(k==='priority')return ['','紧急','常规','较低'][v];
    if(k==='fileRequired')return v?'是':'否';
    return String(v??'')||'无';
  };
  return keys.flatMap(k=>{
    if(combined&&k==='deliverable')return [];
    const a=display(k,old[k]),b=display(k,next[k]);
    const label=combined&&k==='criteria'?'交付物与验收标准':labels[k];
    return a===b?[]:[label+'从「'+a+'」改为「'+b+'」'];
  });
}

export function canDeleteTask(me,t){
  return !!me.manager||!!t&&t.creator===me.id&&t.owner===me.id;
}

export function manageTask(s,me,p){
  const t=s.get(`SELECT t.*,d.previousStatus FROM tasks t LEFT JOIN task_trash d ON d.task=t.id WHERE t.id=?`,Number(p.task));
  if(p.action==='delete')requireThat(canDeleteTask(me,t),'只能删除由你创建且仍由你负责的任务');
  else requireThat(me.manager,'此操作仅限管理员');
  const restore=p.action==='restore';
  requireThat(t&&(t.status==='discarded')===restore&&!!t.previousStatus===restore&&t.version===p.version,'任务已更新，请刷新后重试',409);
  const at=stamp();
  if(p.action==='editBasics'){
    const keys=['title','brief','priority'];
    check(Object.keys(p).every(k=>[...keys,'action','task','version','visibility'].includes(k)),'仅可修改任务名称、目标、优先级和可见范围');
    const data={title:str(p,'title',120),brief:str(p,'brief'),priority:readPriority(p.priority)};
    const diff=changes(t,data,null,keys);
    if(data.priority!==t.priority){
      const {mode}=s.get('SELECT mode FROM agreements WHERE task=?',t.id);
      check(mode!=='self','请先由发布人调整自验方式，再修改优先级');
      s.run('UPDATE agreements SET risk=? WHERE task=?',priorityRisk(data.priority),t.id);
    }
    const visibilityChanged=p.visibility!==undefined&&changeAudience(s,me,t.id,p.visibility,p.version);
    if(diff.length||visibilityChanged){
      s.run('UPDATE tasks SET title=?,brief=?,priority=?,updated=?,version=version+1 WHERE id=?',
        data.title,data.brief,data.priority,at,t.id);
      if(diff.length)s.event(t.id,me.id,'edit',diff.join('\n'),0,t.owner);
    }
    return {task:t.id};
  }
  if(restore){
    // A direct-login workspace keeps historical identities until explicit handoff.
    // Restoring the task must never reactivate or silently replace a former reviewer.
    if(!me.direct&&t.previousStatus!=='done')check(!s.get('SELECT 1 FROM people WHERE active=0 AND id IN (?,?)',t.owner,t.reviewer),
      '负责人或验收人已停用，请先恢复对应账号');
    s.run('DELETE FROM task_trash WHERE task=?',t.id);
  }else{
    check(p.action==='delete'&&p.confirmed===true,'请确认删除这项任务');
    s.run('INSERT INTO task_trash(task,actor,deletedAt,previousStatus) VALUES(?,?,?,?)',t.id,me.id,at,t.status);
  }
  s.run('UPDATE tasks SET status=?,updated=?,version=version+1 WHERE id=?',restore?t.previousStatus:'discarded',at,t.id);
  // A previously opened form must not silently submit against changed dependencies.
  s.run(`UPDATE tasks SET version=version+1 WHERE status='doing'
    AND id IN (SELECT dst FROM links WHERE src=? AND kind!='related' UNION SELECT src FROM links WHERE dst=? AND kind='part'
      UNION SELECT a.task FROM adoptions a JOIN events e ON e.id=a.output WHERE e.task=?)`,t.id,t.id,t.id);
  s.event(t.id,me.id,restore?'restore':'delete',restore?'任务已恢复':'任务已废弃',0,restore?t.owner:null);
  return restore?{restored:t.id}:{deleted:t.id};
}

export function publish(s,me,p,who,attach,{workflowDue}={}){
  const {run,get,all,event}=s;
  const uid=me.id,admin=!!me.manager,edit=p.action==='edit';
  const {table,restricted}=taskAccess(s,me);
  const t=edit?get('SELECT t.*,a.* FROM '+table+' t JOIN agreements a ON a.task=t.id WHERE t.id=?',Number(p.task)):null;
  const creator=edit?t?.creator:uid;
  if(edit){
    requireThat(active(t)&&(admin||uid===creator&&uid===t.owner));
    requireThat(t.version===p.version,'任务已更新，请重新打开后再编辑',409);
    if(me.direct&&!(t.mode==='none'&&t.reviewer===null))requireThat(get('SELECT 1 FROM people p JOIN wx_directory d ON d.person=p.id WHERE p.id=? AND p.active=1 AND d.status=1',t.reviewer),
      '原验收人待交接，不能通过普通编辑更换。',409);
    check(!p.due||p.due===t.due||submissionDate(p.due)===t.due,'提交截止日期不能直接修改，请在进展中写明延期原因和预计天数');
    t.goals=goalIds(s,t.id);
    t.helpers=all('SELECT person FROM helpers WHERE task=?',t.id).map(h=>h.person);
  }
  const parents=edit?parentsOf(s,t.id):ids(p.parents??(p.parent?[p.parent]:[])).map(id=>get('SELECT * FROM '+table+' WHERE id=?',id));
  if(!edit)for(const parent of parents){
    check(active(parent),'上级任务不可拆分');
    requireThat(admin||parent.owner===uid,'只能拆分你负责的任务');
  }
  const owner=who(p.owner).id;
  const helpers=ids(p.helpers??[]).map(i=>who(i).id).filter(i=>i!==owner);
  // Omitted fields on an edit preserve the existing agreement. Clearing the
  // reviewer explicitly is a change of agreement and uses the same permissions.
  const supplied=Object.hasOwn(p,'reviewer');
  const selected=supplied?p.reviewer:t?.reviewer;
  const empty=selected==null||selected==='';
  let mode=p.mode??(edit&&!supplied?t.mode:empty?'none':creator===Number(selected)?'publisher':'assigned');
  if(empty&&supplied&&['assigned','publisher'].includes(mode))mode='none';
  if(p.needsReview)check(mode!=='none'&&!empty,'已勾选验收，请选择验收人');
  if(mode==='none')check(!supplied||empty,'无需验收时不应指定验收人');
  if(mode==='assigned')check(!empty,'请选择验收人');
  if(mode==='publisher'&&supplied)check(Number(selected)===creator,'请核对发布人和验收人');
  const reviewer=mode==='none'?null:who(mode==='publisher'?creator:mode==='self'?owner:selected).id;
  const priority=readPriority(p.priority);
  // Older tasks could have independent ratings. Only a change of level or
  // self-review terms replaces them. A stale client's risk cannot grant self-review.
  const keepSelf=t?.mode==='self'&&mode==='self'&&t.owner===owner&&t.priority===priority;
  const keepRating=t?.priority===priority&&t.mode!=='self'&&mode!=='self';
  const risk=keepRating||keepSelf?t.risk:priorityRisk(priority);
  check(['none','publisher','assigned','self'].includes(mode),'请指定验收方式');
  if(mode==='self'){
    requireThat(admin&&creator===uid&&owner!==uid&&p.grant===true,'自验需由发布主管明确授予其他负责人');
    check((priority===3||keepSelf)&&(p.risk==null||p.risk==='low'),'自验仅限较低优先级，请调整优先级或改选验收人');
    check(risk==='low'&&parents.length>0&&parents.every(parent=>parent.creator===uid),'仅限同一发布人授权的低风险子任务');
  }else{
    check(reviewer!==owner,'请指定另一位同事验收。自验只开放给已获授权的低风险子任务');
  }
  const goals=ids(p.goals??(p.goal?[p.goal]:t?.goals??parents.flatMap(parent=>goalIds(s,parent.id))));
  for(const g of goals)check(get('SELECT 1 FROM goals WHERE id=?',g),'未找到目标');
  // Only the scheduler can supply an exact deadline, never the user payload.
  const due=edit?t.due:workflowDue?dateValue(workflowDue):submissionDate(p.due);
  if(!edit)check(deadlines.at(due)>stamp().slice(0,16),'截止日期已过，请重新选择');
  const reviewDue=mode==='none'||mode==='self'?null:p.reviewDue?dateValue(p.reviewDue):p.reviewDue===undefined?t?.reviewDue??null:null;
  check(!reviewDue||reviewDue>=deadlines.at(due),'验收时间不能早于提交期限');
  const combined=p.requirements!==undefined;
  const list=criteriaList(str(p,combined?'requirements':'criteria',1500));
  check(list.length>0&&list.length<=30&&new Set(list).size===list.length,'请填写 1 至 30 条不重复的完成标准，每行一条');
  const criteria=list.join('\n');
  const deliverable=combined?criteria:str(p,'deliverable',1500);
  const data={owner,reviewer,helpers,mode,risk,grantedBy:mode==='self'?uid:null,
    fileRequired:p.fileRequired===undefined?!!t?.fileRequired:!!p.fileRequired,
    goals,parents:parents.map(q=>q.id),due,reviewDue,priority,
    title:str(p,'title',120),brief:str(p,'brief'),deliverable,criteria};
  for(const k of ['context','scope','materials','limits'])data[k]=str(p,k,2000,false);
  if(!edit){
    const audience=p.visibility===undefined?null:validateAudience(s,me,p.visibility);
    const out=s.createTask(data,uid);
    if(audience&&audience.mode!=='all')run('INSERT INTO task_visibility VALUES(?,?)',out.id,JSON.stringify(audience));
    attach(out.ev);
    if(mode==='self')event(out.id,uid,'grant','已核定为低风险子任务，授权按以下清单自验\n'+criteria,0,owner);
    return {task:out.id};
  }
  if(!admin&&restricted.has(t.id)){
    requireThat(t.owner===owner&&t.reviewer===reviewer&&helpers.length===t.helpers.length&&helpers.every(id=>t.helpers.includes(id)),
      '受限任务请由管理员调整参与人员');
  }
  // A manager may assign a reviewer without removing another publisher's review requirement.
  if(creator!==uid&&t.mode!=='unconfirmed'){
    const sameTerms=['criteria','deliverable','reviewDue','fileRequired'].every(k=>k==='fileRequired'?!!t[k]===data[k]:t[k]===data[k]);
    const sameReview=t.mode===mode&&t.reviewer===reviewer;
    const assignsReviewer=admin&&t.mode!=='self'&&['publisher','assigned'].includes(mode);
    requireThat(sameTerms&&(sameReview||assignsReviewer),'只有发布人可以修改验收要求、取消验收或调整自验授权');
  }
  const person=id=>get("SELECT coalesce(nullif(nickname,''),name) n FROM people WHERE id=?",id)?.n||'#'+id;
  const diff=changes(t,data,person);
  if(t.owner!==owner)diff.push('负责人从 '+person(t.owner)+' 交接给 '+person(owner));
  if(mode==='self')diff.push('发布人重新确认自验授权及验收清单\n'+criteria);
  const visibilityChanged=p.visibility!==undefined&&changeAudience(s,me,t.id,p.visibility,p.version);
  run('UPDATE tasks SET title=?,brief=?,criteria=?,owner=?,reviewer=?,priority=?,updated=?,version=version+1 WHERE id=?',
    data.title,data.brief,criteria,owner,reviewer,data.priority,stamp(),t.id);
  saveAgreement(run,t.id,data);
  run('DELETE FROM task_goals WHERE task=?',t.id);
  for(const g of goals)run('INSERT INTO task_goals VALUES(?,?)',t.id,g);
  run('DELETE FROM helpers WHERE task=?',t.id);
  for(const i of helpers)run('INSERT INTO helpers VALUES(?,?)',t.id,i);
  run('DELETE FROM plans WHERE task=? AND person<>? AND person NOT IN (SELECT person FROM helpers WHERE task=?)',t.id,owner,t.id);
  const log=diff.length||!visibilityChanged?event(t.id,uid,'edit',diff.join('\n')||'已确认任务约定',0,owner):null;
  if(t.owner!==owner){
    event(t.id,uid,'handoff','任务已交接给 '+person(owner),0,t.owner,log);
    s.taskNotice?.(log,t.id,'assign',owner,uid);
  }
  return {task:t.id};
}

// Directed part and before edges govern completion. Ordinary references never block.
export function changeLink(s,me,p,t){
  const {get,run,event}=s,add=p.action==='link';
  const other=get('SELECT * FROM '+taskAccess(s,me).table+' WHERE id=?',+p.other);
  const kind=p.kind;
  check(other&&t.id!==other.id&&['part','before','related'].includes(kind),'请选择另一项任务与关联方式');
  const [src,dst]=kind==='part'?[t,other]:[other,t];
  requireThat(active(dst)||kind==='related'&&me.manager,'不能更改送审或已完成任务的前置条件');
  if(kind==='part'){
    requireThat(active(src)&&(me.manager||src.owner===me.id&&dst.owner===me.id),'请由主管或双方共同负责人调整上级');
    const auth=get('SELECT mode,grantedBy FROM agreements WHERE task=?',src.id);
    if(auth.mode==='self'){
      requireThat(me.id===auth.grantedBy&&me.manager&&dst.creator===me.id,'请由授权人处理，跨发布人需先取消自验');
      if(!add)check(parentsOf(s,src.id).length>1,'请先取消自验，再移除最后一个上级');
    }
  }else requireThat(me.manager||t.owner===me.id||t.creator===me.id);
  const args=[src.id,dst.id,kind];
  const exists=get('SELECT 1 FROM links WHERE src=? AND dst=? AND kind=?',...args);
  requireThat(add?!exists:exists,add?'已有这条关联':'关联已被移除',409);
  const purpose=str(p,'purpose',300,false);
  const needed=kind==='before'&&p.needed?dateValue(p.needed):null;
  if(add){
    // Include suspended edges so restoring a task cannot introduce a cycle.
    if(kind!=='related')check(!get(`WITH RECURSIVE downstream(id) AS (
        SELECT ? UNION SELECT dst FROM links JOIN downstream d ON src=d.id WHERE kind!='related'
      ) SELECT 1 FROM downstream WHERE id=?`,dst.id,src.id),'这会造成循环等待，请使用普通关联');
    run('INSERT INTO links VALUES(?,?,?,?,?)',...args,needed,purpose);
  }else run('DELETE FROM links WHERE src=? AND dst=? AND kind=?',...args);
  const action=(add?'建立':'解除')+({part:'子任务',before:'必需输入',related:'参考'})[kind]+'关联';
  const log=action+' · '+src.title+' → '+dst.title+(needed?' · '+needed.replace('T',' ')+' 前需要':'')+(purpose?'\n'+purpose:'');
  event(src.id,me.id,'relation',log,0,src.owner);
  event(dst.id,me.id,'relation',log,0,dst.owner);
  run("UPDATE tasks SET version=version+1,updated=? WHERE id IN (?,?) AND status='doing'",stamp(),src.id,dst.id);
  return {task:t.id};
}

export function adopt(s,me,p,t){
  requireThat(active(t)&&me.id===t.owner,'仅当前负责人可以确认采用');
  const out=s.get(`SELECT e.* FROM events e JOIN ${taskAccess(s,me).table} t ON t.id=e.task
      WHERE e.kind='output' AND t.status='done' AND e.id=? AND EXISTS(
      SELECT 1 FROM events a WHERE a.source=e.id AND a.kind IN ('accept','complete') AND a.task=t.id)`,+p.source);
  check(out&&out.task!==t.id,'请选择另一项已完成任务的归档成果');
  check(!s.get('SELECT 1 FROM adoptions WHERE task=? AND output=?',t.id,out.id),'此版本已经采用');
  const note=str(p,'body',300,false)||'用作任务输入';
  const receipt=s.event(t.id,me.id,'adopt',note,0,out.actor,out.id);
  s.run('INSERT INTO adoptions VALUES(?,?,?,?,?)',t.id,out.id,me.id,note,receipt);
  s.run('UPDATE tasks SET updated=?,version=version+1 WHERE id=?',stamp(),t.id);
  return {task:t.id};
}

export function planWork(s,me,p,t){
  const uid=me.id;
  const day=p.action==='focus'?(p.on?today():null):p.day||null;
  if(day)check(dateValue(day+'T00:00').slice(0,10)===day&&day>=today(),'请选择今天或以后的日期');
  s.run('INSERT INTO plans(task,person,day) VALUES(?,?,?) ON CONFLICT(task,person) DO UPDATE SET day=excluded.day',t.id,uid,day);
  return {};
}
export function orderWork(s,me,p){
  const order=ids(p.tasks);
  check(order.length,'请选择要移动的任务');
  order.forEach((id,i)=>{
    requireThat(s.get(`SELECT 1 FROM live_tasks t WHERE t.id=? AND t.status='doing'
      AND (owner=? OR EXISTS(SELECT 1 FROM helpers WHERE task=t.id AND person=?))`,id,me.id,me.id));
    s.run('INSERT INTO plans(task,person,position) VALUES(?,?,?) ON CONFLICT(task,person) DO UPDATE SET position=excluded.position',id,me.id,i);
  });
  return {};
}
