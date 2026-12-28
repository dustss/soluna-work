import {today,stamp} from './db.mjs';
import {InputError,requireThat,check,str,criteriaList} from './checks.mjs';
import {meetingAction} from './minutes.mjs';
import {publish,changeLink,adopt,orderWork,planWork,manageTask} from './tasks.mjs';
import {publishDrafts} from './drafts.mjs';
import {advanceWorkflow} from './workflows.mjs';
import {createTasks,memberLookup,scheduleAction,scheduleState} from './recurring.mjs';
import {taskAccess,taskDepartments,canManageTask,setAudience} from './visibility.mjs';
import {fileLibrary} from './library.mjs';
export {InputError,requireThat};
export const memberFields='id,name,nickname,team,manager,intro,skills,interests,habits,active';
export function state(s,me,demo,history=false){
  const id=me.id;
  const groups=taskDepartments(s,{...me,manager:true});
  const access=taskAccess(s,me,groups);
  const {table,hidden,restricted}=access;
  const subset=history?'SELECT id FROM '+table:`WITH RECURSIVE readable AS (SELECT id,status,finished,updated FROM ${table}), visible(id) AS (
    SELECT id FROM readable WHERE status!='done' OR finished>=date('now','+8 hours','-7 days')
      OR id IN (SELECT id FROM readable WHERE status='done' ORDER BY updated DESC LIMIT 60)
    UNION SELECT l.src FROM live_links l JOIN visible v ON l.dst=v.id JOIN readable r ON r.id=l.src
    UNION SELECT l.dst FROM live_links l JOIN visible v ON l.src=v.id JOIN readable r ON r.id=l.dst
    UNION SELECT e.task FROM live_adoptions a JOIN visible v ON a.task=v.id JOIN events e ON a.output=e.id JOIN readable r ON r.id=e.task
  ) SELECT id FROM visible`;
  const tasks=s.all('SELECT t.*,a.*,r.schedule,r.slot FROM tasks t JOIN agreements a ON t.id=a.task '+
    'LEFT JOIN scheduled_tasks r ON r.task=t.id WHERE t.id IN ('+subset+') ORDER BY t.priority,t.due,t.id');
  const byId=new Map(tasks.map(t=>{
    delete t.task;delete t.parent;delete t.goal;
    if(!t.slot){delete t.schedule;delete t.slot}
    else if(!me.manager&&t.creator!==id)delete t.schedule;
    t.canEdit=t.canDelete=t.canSetVisibility=canManageTask(me,t);
    if(restricted.has(t.id))t.visibility=t.canSetVisibility?restricted.get(t.id):{mode:'restricted'};
    return [t.id,Object.assign(t,{helpers:[],parents:[],goals:[]})];
  }));
  const trash=me.manager?s.all(`SELECT t.id,t.title,t.owner,t.creator,t.reviewer,t.status,t.version,d.actor,d.deletedAt,d.previousStatus
    FROM task_trash d JOIN tasks t ON t.id=d.task ORDER BY d.deletedAt DESC,t.id DESC`):[];
  const discarded=new Map(trash.map(t=>[t.id,Object.assign(t,{helpers:[]})]));
  for(const h of s.all('SELECT * FROM helpers'))(byId.get(h.task)||discarded.get(h.task))?.helpers.push(h.person);
  for(const g of s.all('SELECT * FROM task_goals'))byId.get(g.task)?.goals.push(g.goal);
  const links=s.all('SELECT * FROM live_links WHERE src IN ('+subset+')').filter(l=>{
    if(byId.has(l.dst))return true;
    if(l.kind==='part'&&byId.get(l.src).mode==='self')byId.get(l.src).hiddenParent=true;
    return false;
  });
  for(const l of links)if(l.kind==='part')byId.get(l.src).parents.push(l.dst);
  const hiddenEvents=new Set();
  if(hidden.size){
    for(const e of s.all('SELECT id,task FROM events'))if(hidden.has(e.task))hiddenEvents.add(e.id);
    // Hidden upstream tasks still enforce their original delivery conditions.
    for(const l of s.all(`SELECT l.src,l.dst FROM live_links l JOIN live_tasks t ON t.id=l.src
      WHERE l.kind IN ('part','before') AND (t.status!='done' OR (l.kind='before' AND NOT EXISTS(
        SELECT 1 FROM live_adoptions a JOIN events e ON a.output=e.id WHERE a.task=l.dst AND e.task=l.src)))`)){
      if(hidden.has(l.src)&&byId.has(l.dst))byId.get(l.dst).restrictedInput=true;
    }
  }
  const events=s.all('SELECT * FROM events WHERE task IN ('+subset+') ORDER BY id DESC');
  if(hidden.size)for(const e of events){
    // Legacy link journal entries embed both task titles, even after unlinking.
    if(['relation','impact'].includes(e.kind))e.body='任务关联已调整';
    if(hiddenEvents.has(e.source)){e.source=null;e.body='涉及受限任务的记录'}
  }
  const plans=s.all('SELECT task,day,position FROM plans WHERE person=?',id).filter(p=>byId.get(p.task)?.helpers.includes(id)||byId.get(p.task)?.owner===id);
  const library=fileLibrary(s,me,byId,access,groups);
  const privateOutputs=new Set(s.all('SELECT DISTINCT event FROM current_files WHERE privateEvent').map(f=>f.event));
  for(const e of events)if(e.kind==='output'&&privateOutputs.has(e.id))e.noPublish=true;
  let people=s.all('SELECT '+memberFields+' FROM people ORDER BY id');
  if(me.direct){
    // Keep stable historic references without exposing the old personnel list.
    const roster=new Map(s.all('SELECT person,status FROM wx_current_members').map(r=>[r.person,r.status]));
    people=people.map(p=>({id:p.id,name:p.name,team:p.team,manager:p.manager,nickname:'',
      active:roster.get(p.id)===1?p.active:0}));
    const referenced=new Set();
    for(const f of [...library.files,...(library.deletedFiles||[])]){
      referenced.add(f.uploader);
      if(f.editor)referenced.add(f.editor);
    }
    for(const t of [...tasks,...trash]){
      for(const person of [t.creator,t.owner,t.reviewer,t.grantedBy,...t.helpers])referenced.add(person);
    }
    for(const t of tasks){
      const skipsReview=t.mode==='none'&&t.reviewer===null;
      if(!skipsReview&&t.status!=='done'&&!people.some(p=>p.id===t.reviewer&&p.active))t.pendingReviewer=true;
    }
    for(const {id} of s.all(`SELECT actor id FROM events UNION SELECT target FROM events
         UNION SELECT owner FROM goals UNION SELECT applicant FROM requests UNION SELECT provider FROM support
         UNION SELECT actor FROM adoptions`))referenced.add(id);
    people=people.filter(p=>roster.has(p.id)||referenced.has(p.id)).map(p=>roster.has(p.id)?p:
      {id:p.id,active:0,manager:0,name:'历史成员 #'+p.id,nickname:'',team:'待交接',skills:'',intro:'',interests:'',habits:''});
  }
  return {me:id,demo,now:stamp(),tasks,more:tasks.length<s.get('SELECT count(*) n FROM '+table).n,
    taskDepartments:groups.filter(d=>me.manager||d.mine),
    audienceDepartments:groups.map(({key,name})=>({key,name})),
    ...(me.manager?{trash}:{}),
    goals:s.all(`SELECT g.*,count(t.id) total,count(t.finished) done${me.manager?',count(tg.task) linked':''}
      FROM goals g LEFT JOIN task_goals tg ON tg.goal=g.id LEFT JOIN ${table} t ON t.id=tg.task
      GROUP BY g.id ORDER BY g.id`),
    links,plans,schedules:scheduleState(s,me),adoptions:s.all('SELECT * FROM live_adoptions WHERE task IN ('+subset+')').filter(a=>!hiddenEvents.has(a.output)),
    submissions:s.all('SELECT event,snapshot FROM submissions WHERE event IN (SELECT id FROM events WHERE task IN ('+subset+'))').map(r=>{
      const receipt={event:r.event,...JSON.parse(r.snapshot)};
      if(receipt.sources)receipt.sources=receipt.sources.filter(id=>!hiddenEvents.has(id));
      return receipt;
    }),
    people:people.map(p=>p.id===me.id?{...p,manager:me.manager}:p),
    events,...library,
    // Older clients read this array. Retired requests remain in storage and the journal only.
    requests:[],
    focus:plans.filter(p=>p.day===today()).map(p=>p.task),
    reviews:s.all('SELECT * FROM reviews WHERE person=? ORDER BY day DESC LIMIT 7',id),
    last:s.get('SELECT last FROM reads WHERE person=?',id)?.last||0};
}
function changeGoal(s,me,p,who){
  requireThat(me.manager&&!p.dialogue,'仅管理员可以维护经营目标');
  const {get,run}=s;
  let current;
  if(p.action!=='goal'){
    check(Number.isSafeInteger(p.goal)&&p.goal>0,'请选择经营目标');
    current=get('SELECT * FROM goals WHERE id=?',p.goal);
    requireThat(current&&['name','metric','owner'].every(k=>current[k]===p.previous?.[k]),
      '目标已变更或删除，请刷新后再操作。',409);
  }
  if(p.action==='deleteGoal'){
    requireThat(p.confirmed===true,'请先确认删除目标');
    const linked=get('SELECT count(*) n FROM task_goals WHERE goal=?',p.goal).n;
    requireThat(linked===p.linked,'关联任务数量已变化，请刷新后重新确认。',409);
    // Preserve tasks (including discarded ones), original messages and receipts.
    // Only detach links, including the legacy single-goal fields.
    run('UPDATE tasks SET version=version+1 WHERE id IN (SELECT task FROM task_goals WHERE goal=?)',p.goal);
    run('DELETE FROM task_goals WHERE goal=?',p.goal);
    run('UPDATE tasks SET goal=NULL WHERE goal=?',p.goal);
    run('UPDATE conversations SET goal=NULL WHERE goal=?',p.goal);
    run('DELETE FROM goals WHERE id=?',p.goal);
    // SQLite would otherwise reuse the last deleted id in a stale task draft.
    run(`INSERT INTO meta(name,value) VALUES('lastDeletedGoal',?)
      ON CONFLICT(name) DO UPDATE SET value=max(CAST(value AS INTEGER),CAST(excluded.value AS INTEGER))`,p.goal);
    return {};
  }
  const name=str(p,'name',80),metric=str(p,'metric',500);
  const requested=Number(p.owner??current?.owner??me.id);
  const owner=current?.owner===requested?requested:who(requested).id;
  if(current){
    run('UPDATE goals SET name=?,metric=?,owner=? WHERE id=?',name,metric,owner,current.id);
    return {goal:current.id};
  }
  const id=get(`SELECT 1+max(coalesce((SELECT max(id) FROM goals),0),
    coalesce((SELECT CAST(value AS INTEGER) FROM meta WHERE name='lastDeletedGoal'),0)) id`).id;
  run('INSERT INTO goals(id,name,metric,owner) VALUES(?,?,?,?)',id,name,metric,owner);
  return {goal:id};
}
export function act(s,me,p,files=[],demo=false,uploads=[]){
  const {get,run,all,event,insert}=s;
  const uid=me.id, admin=!!me.manager, kind=p.action;
  if(kind==='visibility'){
    requireThat(!p.dialogue&&!files.length);
    return setAudience(s,me,Number(p.task),p.visibility,p.version);
  }
  if(Object.hasOwn(p,'visibility'))requireThat(kind==='edit'||!p.dialogue&&['create','editBasics','meetingPublish'].includes(kind));
  const who=memberLookup(s,me);
  const latestOutput=id=>get("SELECT id,actor FROM events WHERE task=? AND kind='output' ORDER BY id DESC LIMIT 1",id);
  const text=(n=3000,req=true)=>str(p,'body',n,req);
  const attach=(ev,selected=files,restricted=p.restricted)=>{
    for(const f of selected)run('INSERT INTO attachments(event,filename,bytes,key,restricted) VALUES(?,?,?,?,?)',ev,f.filename,f.bytes,f.key,restricted?1:0);
  };
  if(['help','commit','extension','resolve','reject','withdraw'].includes(kind))
    throw new InputError('请刷新任务，在「更新进展」中说明困难或延期原因和预计天数。');
  if(kind==='publishDrafts')return publishDrafts(s,me,p,who,files,attach);
  if(files.length)check(['create','meetingPublish','progress','comment','material','output','question','decision'].includes(kind),'此操作不接受附件');
  if(['schedule-pause','schedule-resume','schedule-end'].includes(kind))return scheduleAction(s,me,p);
  if(p.owners!==undefined||p.repeat!==undefined||p.schedule!==undefined){
    check(kind==='create'&&(!p.schedule||p.repeat),'请从新建任务设置批量或定时创建');
    return createTasks(s,me,p,files);
  }
  if(['meetingNew','meetingNote','meetingRevise','meetingPublish','meetingDelete'].includes(kind)){
    if(kind==='meetingPublish'&&files.length)check(p.items?.length===1,'批量发布不支持附同一文件');
    return meetingAction(s,me,p,who,attach,uploads);
  }
  if(kind==='read'){
    run('INSERT OR REPLACE INTO reads VALUES(?,?)',uid,get('SELECT coalesce(max(id),0) n FROM events').n);return {};
  }
  if(kind==='profile'){
    requireThat(!me.direct,'成员资料由企业微信同步，无需在此编辑。');
    const nickname=str(p,'nickname',24,false);
    check(!/[\p{Cc}\p{Cf}]/u.test(nickname),'请使用可显示的称呼');
    run('UPDATE people SET nickname=?,skills=?,intro=?,interests=?,habits=? WHERE id=?',nickname,...['skills','intro','interests','habits'].map(k=>str(p,k,300,false)),uid);return {};
  }
  if(['goal','editGoal','deleteGoal'].includes(kind))return changeGoal(s,me,p,who);
  if(kind==='evening'){
    run('INSERT OR REPLACE INTO reviews VALUES(?,?,?,?)',today(),uid,text(1000,false),stamp());return {};
  }
  if(kind==='handoffReviewer'){
    const {table}=taskAccess(s,me);
    const old=get('SELECT t.*,a.mode FROM '+table+' t JOIN agreements a ON a.task=t.id WHERE t.id=?',Number(p.task));
    requireThat(old&&!p.dialogue&&p.confirmed===true);
    const inReview=old.status==='review';
    requireThat(canManageTask(me,old)&&(inReview||me.direct&&old.status==='doing'));
    requireThat(old.version===p.version&&old.reviewer===p.previous,'验收安排已变化，请重新打开任务。',409);
    if(!inReview){
      const hasReview=old.mode!=='none'||old.reviewer!==null;
      const stillAvailable=get('SELECT 1 FROM people p JOIN wx_directory d ON d.person=p.id WHERE p.id=? AND p.active=1 AND d.status=1',old.reviewer);
      requireThat(hasReview&&!stillAvailable,'验收安排已变化，请重新打开任务。',409);
    }
    const next=who(p.reviewer);
    requireThat(next.id!==old.owner&&next.id!==old.reviewer,'请选择另一位同事验收。');
    if(!inReview)requireThat(get('SELECT 1 FROM wx_binding WHERE person=?',next.id),'请选择已关联企微的同事。');
    const output=inReview?latestOutput(old.id):null;
    requireThat(!inReview||output,'找不到待验收的成果。',409);
    run('UPDATE tasks SET reviewer=?,updated=?,version=version+1 WHERE id=?',next.id,stamp(),old.id);
    run('UPDATE agreements SET mode=?,grantedBy=NULL WHERE task=?',next.id===old.creator?'publisher':'assigned',old.id);
    const nameQuery=me.direct?'SELECT p.name FROM people p JOIN wx_current_members w ON w.person=p.id WHERE p.id=?':
      "SELECT coalesce(nullif(nickname,''),name) name FROM people WHERE id=?";
    const reviewerName=id=>get(nameQuery,id)?.name||(id?'历史成员 #'+id:'未指定');
    const note='验收人从「'+reviewerName(old.reviewer)+'」改为「'+reviewerName(next.id)+'」';
    if(output)event(old.id,uid,'reviewHandoff',note,0,next.id,output.id);
    else{
      const log=event(old.id,uid,'edit',note,0,old.reviewer);
      event(old.id,uid,'handoff','已指定你验收此任务。',0,next.id,log);
    }
    return {task:old.id};
  }
  if(['editBasics','delete','restore'].includes(kind)){
    const result=manageTask(s,me,p);
    if(result.restored)advanceWorkflow(s,result.restored,me.direct);
    return result;
  }
  if(kind==='create'||kind==='edit')return publish(s,me,p,who,attach);
  if(kind==='order')return orderWork(s,me,p);
  const {table,hidden}=taskAccess(s,me);
  const t=get('SELECT t.*,a.* FROM '+table+' t JOIN agreements a ON a.task=t.id WHERE t.id=?',Number(p.task)||0);
  check(!!t,'任务不存在或已废弃');
  if(kind==='link'||kind==='unlink')return changeLink(s,me,p,t);
  if(kind==='adopt')return adopt(s,me,p,t);
  const id=t.id;
  const worker=t.owner===uid||get('SELECT 1 FROM helpers WHERE task=? AND person=?',id,uid);
  const open=t.status==='doing';
  const min=Number(p.minutes||0);
  check(Number.isInteger(min)&&min>=0&&min<=1440,'请输入 0 到 1440 分钟');
  const touch=(status=t.status)=>run('UPDATE tasks SET status=?,updated=?,version=version+1 WHERE id=?',status,stamp(),id);
  const add=(type,body,target=null,source=null,minutes=0)=>{
    const ev=event(id,uid,type,body,minutes,target,source);
    // Automatic completion and self-review refer back to the original output.
    if(type===kind)attach(ev);
    return ev;
  };
  const ready=()=>{
    const missing=get(`SELECT l.kind,t.id,t.title FROM live_links l JOIN live_tasks t ON t.id=l.src
      WHERE dst=? AND kind IN('part','before') AND (t.status!='done' OR
        (kind='before' AND NOT EXISTS(SELECT 1 FROM adoptions a JOIN events e ON a.output=e.id
         WHERE a.task=? AND e.task=l.src))) LIMIT 1`,id,id);
    if(missing)throw new InputError(hidden.has(missing.id)?'存在受限的前置任务，请联系管理员核对。':
      (missing.kind==='part'?'请先完成子任务「':'请先采用必需输入「')+missing.title+'」');
  };
  const complete=outputId=>{
    ready();
    touch('done');run('UPDATE tasks SET finished=? WHERE id=?',stamp(),id);
    for(const next of all("SELECT t.id,t.owner FROM live_links l JOIN live_tasks t ON t.id=l.dst WHERE l.src=? AND l.kind='before' AND t.status!='done'",id))
      event(next.id,uid,'available','「'+t.title+'」已完成，可确认采用',0,next.owner,outputId);
    advanceWorkflow(s,id,me.direct);
  };
  switch(kind){
    case 'plan':case 'focus':
      requireThat(!!worker&&open);return planWork(s,me,p,t);
    case 'progress':
      requireThat(worker&&open);
      add(kind,text(3000,!min&&!files.length)||(files.length?'已添加进展附件':'补充投入记录'),null,null,min);
      touch('doing');break;
    case 'report':
      requireThat(worker||admin||t.creator===uid||t.reviewer===uid);
      add(kind,text(6000),t.owner);break;
    case 'comment':case 'question':case 'material':case 'decision':
      if(kind==='decision')requireThat(admin||uid===t.owner||uid===t.reviewer);
      add(kind,text(3000,!files.length||!['comment','material'].includes(kind))||'补充附件',p.target?who(p.target).id:t.owner);break;
    case 'output':{
      requireThat(uid===t.owner&&open,'只有当前负责人可以提交最终成果');
      requireThat(p.version===t.version,'交付约定或任务状态已变化，请重新打开任务再提交',409);
      if(me.direct&&!(t.mode==='none'&&t.reviewer===null))requireThat(get('SELECT 1 FROM people p JOIN wx_directory d ON d.person=p.id WHERE p.id=? AND p.active=1 AND d.status=1',t.reviewer),
        '原验收人待交接。请创建人、负责人或管理员选择已登录的同事后再提交。',409);
      ready();
      const self=t.mode==='self',direct=t.mode==='none',items=criteriaList(t.criteria);
      requireThat(t.mode!=='unconfirmed','旧任务没有明确自验授权，请创建人、负责人或管理员先指定验收方式');
      if(direct){
        requireThat(t.reviewer===null,'请先核对验收方式');
      }else if(self){
        requireThat(t.risk==='low'&&uid===t.reviewer&&t.grantedBy===t.creator&&t.creator!==uid&&
          get('SELECT 1 FROM people WHERE id=? AND active=1 AND manager=1',t.grantedBy)&&
          get("SELECT 1 FROM live_links WHERE src=? AND kind='part'",id)&&
          !get("SELECT 1 FROM live_links l JOIN live_tasks t ON t.id=l.dst WHERE src=? AND kind='part' AND t.creator<>?",id,t.grantedBy),
          '自验授权已失效，请联系发布人');
        check(Array.isArray(p.checked)&&items.length===p.checked.length&&items.every((item,i)=>item===p.checked[i]),'请逐项确认预设清单');
      }else requireThat(t.reviewer&&t.reviewer!==uid&&(t.mode!=='publisher'||t.reviewer===t.creator),'请由其他人确认');
      check(!t.fileRequired||files.length,'请上传约定的成果文件');
      const body=text(6000,false);
      const proof=self?'已逐项确认\n'+items.map(i=>'✓ '+i).join('\n'):files.length?'已提交成果附件':'已提请验收人现场确认';
      check(self||body||files.length||!direct&&p.onsite===true,'请填写成果说明或添加交付附件');
      const ev=add(kind,self?[proof,body].filter(Boolean).join('\n'):body||proof,t.reviewer,null,min);
      run('INSERT INTO submissions VALUES(?,?)',ev,JSON.stringify({
        version:t.version,owner:uid,reviewer:t.reviewer,mode:t.mode,criteria:items,deliverable:t.deliverable,
        due:t.due,reviewDue:t.reviewDue,grantedBy:t.grantedBy,checked:self?items:[],fileRequired:t.fileRequired,
        sources:all('SELECT output FROM live_adoptions WHERE task=?',id).map(r=>r.output)
      }));
      run('UPDATE tasks SET submitted=? WHERE id=?',stamp(),id);
      if(direct){add('complete','无需验收，提交成果后直接完成',null,ev);complete(ev)}
      else if(self){add('accept','本人确认符合验收要求',uid,ev);complete(ev)}
      else touch('review');
      break;
    }
    case 'accept':case 'return':{
      requireThat(t.reviewer===uid&&t.status==='review'&&t.owner!==uid&&
        (t.mode==='assigned'||t.mode==='publisher'&&t.creator===uid),'当前没有可验收的成果');
      const out=latestOutput(id);
      requireThat(out&&out.id===p.source,'提交版本已更新，请重新查看',409);
      const snapshot=get('SELECT snapshot FROM submissions WHERE event=?',out.id);
      const handoff=get("SELECT target FROM events WHERE task=? AND kind='reviewHandoff' AND source=? ORDER BY id DESC LIMIT 1",id,out.id);
      if(handoff||snapshot)requireThat((handoff?handoff.target:JSON.parse(snapshot.snapshot).reviewer)===uid,'请重新核实验收人');
      add(kind,text(2000,kind==='return')||'符合要求，验收通过',out.actor,out.id);
      if(kind==='accept')complete(out.id);else touch('doing');
      break;
    }
    case 'recognize':case 'thanks':{
      const src=get('SELECT * FROM events WHERE task=? AND id=?',id,+p.source);
      requireThat(src&&src.actor!==uid,'请选择他人的实际贡献');
      if(kind==='recognize'){
        requireThat(admin||t.reviewer===uid||t.owner===uid);
        check(['question','help','extension','comment','material','input','progress'].includes(src.kind),'请选择具体问题或有效协作');
        check(!get("SELECT 1 FROM events WHERE kind='recognize' AND source=?",src.id),'该贡献已得到认可');
      }else{
        check(!get("SELECT 1 FROM events WHERE kind='thanks' AND actor=? AND source=?",uid,src.id),'你已经感谢过这条贡献');
      }
      add(kind,text(200),src.actor,src.id);
      break;
    }
    default:throw new InputError('未知操作');
  }
  return {task:id};
}
