import {today,stamp} from './db.mjs';
import {InputError,requireThat,check,str,dateValue,submissionDate,criteriaList} from './checks.mjs';
import deadlines from './web/deadlines.js';
import {meetingAction} from './minutes.mjs';
import {publish,changeLink,adopt,orderWork,planWork,manageTask} from './tasks.mjs';
import {publishDrafts} from './drafts.mjs';
import {advanceWorkflow} from './workflows.mjs';
export {InputError,requireThat};
export const memberFields='id,name,nickname,team,manager,intro,skills,interests,habits,active';
export function state(s,me,demo,history=false){
  const id=me.id;
  const subset=history?'SELECT id FROM live_tasks':`WITH RECURSIVE visible(id) AS (
    SELECT id FROM live_tasks WHERE status!='done' OR finished>=date('now','+8 hours','-7 days')
      OR id IN (SELECT id FROM live_tasks WHERE status='done' ORDER BY updated DESC LIMIT 60)
    UNION SELECT l.src FROM live_links l JOIN visible v ON l.dst=v.id
    UNION SELECT l.dst FROM live_links l JOIN visible v ON l.src=v.id
    UNION SELECT e.task FROM live_adoptions a JOIN visible v ON a.task=v.id JOIN events e ON a.output=e.id
  ) SELECT id FROM visible`;
  const tasks=s.all('SELECT t.*,a.* FROM tasks t JOIN agreements a ON t.id=a.task WHERE t.id IN ('+subset+') ORDER BY priority,due,id');
  const byId=new Map(tasks.map(t=>{
    delete t.task;delete t.parent;delete t.goal;
    return [t.id,Object.assign(t,{helpers:[],parents:[],goals:[]})];
  }));
  for(const h of s.all('SELECT * FROM helpers'))byId.get(h.task)?.helpers.push(h.person);
  for(const g of s.all('SELECT * FROM task_goals'))byId.get(g.task)?.goals.push(g.goal);
  const links=s.all('SELECT * FROM live_links WHERE src IN ('+subset+')');
  for(const l of links)if(l.kind==='part')byId.get(l.src).parents.push(l.dst);
  const plans=s.all('SELECT task,day,position FROM plans WHERE person=?',id).filter(p=>byId.get(p.task)?.helpers.includes(id)||byId.get(p.task)?.owner===id);
  const files=s.all(`SELECT a.id,a.event,a.filename,a.bytes,a.restricted FROM attachments a JOIN events e ON e.id=a.event
    JOIN tasks t ON t.id=e.task WHERE t.id IN (${subset}) AND (? OR NOT a.restricted OR ? IN(t.owner,t.reviewer,t.creator,e.actor) OR
    EXISTS(SELECT 1 FROM helpers h WHERE h.task=t.id AND h.person=?))`,me.manager,id,id);
  let people=s.all('SELECT '+memberFields+' FROM people ORDER BY id');
  if(me.direct){
    // Keep stable historic references without exposing the old personnel list.
    const holds=new Set(s.all('SELECT person FROM wx_directory WHERE status=0').map(r=>r.person));
    people=people.map(p=>holds.has(p.id)?{...p,active:0,unverified:true}:p);
    const referenced=new Set(holds);
    for(const t of tasks){
      for(const person of [t.creator,t.owner,t.reviewer,t.grantedBy,...t.helpers])referenced.add(person);
      if(t.status!=='done'&&!people.some(p=>p.id===t.reviewer&&p.active))t.pendingReviewer=true;
    }
    for(const {id} of s.all(`SELECT actor id FROM events UNION SELECT target FROM events
         UNION SELECT owner FROM goals UNION SELECT applicant FROM requests UNION SELECT provider FROM support
         UNION SELECT actor FROM adoptions`))referenced.add(id);
    people=people.filter(p=>p.active||referenced.has(p.id)).map(p=>p.active||p.unverified?p:
      {id:p.id,active:0,manager:0,name:'历史成员 #'+p.id,nickname:'',team:'待交接',skills:'',intro:'',interests:'',habits:''});
  }
  return {me:id,demo,now:stamp(),tasks,more:tasks.length<s.get('SELECT count(*) n FROM live_tasks').n,
    ...(me.manager?{trash:s.all(`SELECT t.id,t.title,t.owner,t.status,t.version,d.actor,d.deletedAt
      FROM task_trash d JOIN tasks t ON t.id=d.task ORDER BY d.deletedAt DESC,t.id DESC`)}:{}),
    goals:s.all(`SELECT g.*,count(t.id) total,count(t.finished) done FROM goals g
      LEFT JOIN task_goals tg ON tg.goal=g.id LEFT JOIN live_tasks t ON t.id=tg.task GROUP BY g.id`),
    links,plans,adoptions:s.all('SELECT * FROM live_adoptions WHERE task IN ('+subset+')'),
    submissions:s.all('SELECT event,snapshot FROM submissions WHERE event IN (SELECT id FROM events WHERE task IN ('+subset+'))').map(r=>({event:r.event,...JSON.parse(r.snapshot)})),
    people:people.map(p=>p.id===me.id?{...p,manager:me.manager}:p),
    events:s.all('SELECT * FROM events WHERE task IN ('+subset+') ORDER BY id DESC'),files,
    requests:s.all(`SELECT r.id,r.event,r.task,r.applicant,r.kind,r.proposed,r.status,r.resolved,
      s.needed,s.promised,s.provider,s.commitment FROM requests r LEFT JOIN support s ON s.request=r.id
      WHERE r.task IN (${subset}) ORDER BY r.id DESC`),
    focus:plans.filter(p=>p.day===today()).map(p=>p.task),
    reviews:s.all('SELECT * FROM reviews WHERE person=? ORDER BY day DESC LIMIT 7',id),
    last:s.get('SELECT last FROM reads WHERE person=?',id)?.last||0};
}
export function act(s,me,p,files=[],demo=false,uploads=[]){
  const {get,run,all,event,insert}=s;
  const uid=me.id, admin=!!me.manager, kind=p.action;
  const who=v=>{
    const w=get("SELECT id,coalesce(nullif(nickname,''),name) name,manager FROM people WHERE id=? AND active=1",Number(v));
    check(w&&(!me.direct||get('SELECT 1 FROM wx_directory WHERE person=? AND status=1',w.id)),'请选择有效成员');return w;
  };
  const text=(n=3000,req=true)=>str(p,'body',n,req);
  const attach=ev=>{
    for(const f of files)run('INSERT INTO attachments(event,filename,bytes,key,restricted) VALUES(?,?,?,?,?)',ev,f.filename,f.bytes,f.key,p.restricted?1:0);
  };
  if(files.length)check(['create','meetingPublish','progress','comment','help','material','output','question','decision'].includes(kind),'此操作不接受附件');
  if(['meetingNew','meetingNote','meetingRevise','meetingPublish'].includes(kind)){
    if(kind==='meetingPublish'&&files.length)check(p.items?.length===1,'批量发布不支持附同一文件');
    return meetingAction(s,me,p,who,attach,uploads);
  }
  if(kind==='read'){
    run('INSERT OR REPLACE INTO reads VALUES(?,?)',uid,get('SELECT coalesce(max(id),0) n FROM events').n);return {};
  }
  if(kind==='profile'){
    const nickname=str(p,'nickname',24,false);
    check(!/[\p{Cc}\p{Cf}]/u.test(nickname),'请使用可显示的称呼');
    run('UPDATE people SET nickname=?,skills=?,intro=?,interests=?,habits=? WHERE id=?',nickname,...['skills','intro','interests','habits'].map(k=>str(p,k,300,false)),uid);return {};
  }
  if(kind==='goal'){
    requireThat(admin);insert('INSERT INTO goals(name,metric,owner) VALUES(?,?,?)',str(p,'name',80),str(p,'metric',500),uid);return {};
  }
  if(kind==='evening'){
    run('INSERT OR REPLACE INTO reviews VALUES(?,?,?,?)',today(),uid,text(1000,false),stamp());return {};
  }
  if(kind==='handoffReviewer'){
    const old=get('SELECT * FROM live_tasks WHERE id=?',Number(p.task));
    requireThat(me.direct&&admin&&old?.creator===uid&&['todo','doing'].includes(old.status)&&!p.dialogue&&p.confirmed===true);
    requireThat(old.version===p.version&&old.reviewer===p.previous&&
      get('SELECT 1 FROM people p LEFT JOIN wx_directory d ON d.person=p.id WHERE p.id=? AND (p.active=0 OR d.status=0)',old.reviewer),'验收安排已变化，请刷新。',409);
    const next=who(p.reviewer).id;
    requireThat(next!==old.owner&&next!==old.reviewer&&get('SELECT 1 FROM wx_binding WHERE person=?',next),
      '请选择已通过企微登录的另一位同事。');
    run('UPDATE tasks SET reviewer=?,updated=?,version=version+1 WHERE id=?',next,stamp(),old.id);
    run("UPDATE agreements SET mode='assigned',grantedBy=NULL WHERE task=?",old.id);
    const log=event(old.id,uid,'edit','验收交接，原验收人保留在任务历史中。',0,old.reviewer);
    event(old.id,uid,'handoff','发布人已明确指定新的验收人。',0,next,log);
    return {task:old.id};
  }
  if(['editBasics','delete','restore'].includes(kind)){
    const result=manageTask(s,me,p);
    if(result.restored)advanceWorkflow(s,result.restored,me.direct);
    return result;
  }
  if(kind==='create'||kind==='edit')return publish(s,me,p,who,attach);
  if(kind==='publishDrafts')return publishDrafts(s,me,p,who);
  if(kind==='order')return orderWork(s,me,p);
  const t=get('SELECT t.*,a.* FROM live_tasks t JOIN agreements a ON a.task=t.id WHERE t.id=?',Number(p.task)||0);
  check(!!t,'任务不存在或已删除');
  if(kind==='link'||kind==='unlink')return changeLink(s,me,p,t);
  if(kind==='adopt')return adopt(s,me,p,t);
  const id=t.id;
  const worker=t.owner===uid||get('SELECT 1 FROM helpers WHERE task=? AND person=?',id,uid);
  const open=['todo','doing'].includes(t.status);
  const min=Number(p.minutes||0);
  check(Number.isInteger(min)&&min>=0&&min<=1440,'请输入 0 到 1440 分钟');
  const touch=(status=t.status)=>run('UPDATE tasks SET status=?,updated=?,version=version+1 WHERE id=?',status,stamp(),id);
  const add=(type,body,target=null,source=null,minutes=0)=>{
    const ev=event(id,uid,type,body,minutes,target,source);attach(ev);return ev;
  };
  const ready=()=>{
    const missing=get(`SELECT l.kind,t.title FROM live_links l JOIN live_tasks t ON t.id=l.src
      WHERE dst=? AND kind IN('part','before') AND (t.status!='done' OR
        (kind='before' AND NOT EXISTS(SELECT 1 FROM adoptions a JOIN events e ON a.output=e.id
         WHERE a.task=? AND e.task=l.src))) LIMIT 1`,id,id);
    if(missing)throw new InputError((missing.kind==='part'?'请先完成子任务「':'请先采用必需输入「')+missing.title+'」');
    check(!get("SELECT id FROM requests WHERE task=? AND status='open'",id),'请先处理未关闭的求助或延期申请');
  };
  const complete=outputId=>{
    ready();
    touch('done');run('UPDATE tasks SET finished=? WHERE id=?',stamp(),id);
    for(const next of all("SELECT t.id,t.owner FROM live_links l JOIN live_tasks t ON t.id=l.dst WHERE l.src=? AND l.kind='before' AND t.status!='done'",id))
      event(next.id,uid,'available','「'+t.title+'」已通过验收，可确认采用',0,next.owner,outputId);
    advanceWorkflow(s,id,me.direct);
  };
  switch(kind){
    case 'plan':case 'focus':
      requireThat(!!worker&&open);return planWork(s,me,p,t);
    case 'progress':
      requireThat(worker&&open);add(kind,text(3000,!min&&!files.length)||'补充投入记录',null,null,min);touch('doing');break;
    case 'report':
      requireThat(worker||admin||t.creator===uid||t.reviewer===uid);
      add(kind,text(6000),t.owner);break;
    case 'comment':case 'question':case 'material':case 'decision':
      if(kind==='decision')requireThat(admin||uid===t.owner||uid===t.reviewer);
      add(kind,text(3000,!files.length||!['comment','material'].includes(kind))||'补充附件',p.target?who(p.target).id:t.owner);break;
    case 'help':case 'extension':{
      requireThat(worker&&open);
      const ext=kind==='extension';
      if(ext)requireThat(t.owner===uid);
      const next=ext?submissionDate(p.proposed):null;
      if(ext){
        check(next>=deadlines.earliest(stamp(),t.due),'请延期到原截止日期之后的可用日期');
        check(!get("SELECT 1 FROM requests WHERE task=? AND kind='extension' AND status='open'",id),'已有待审批的延期申请');
      }
      const provider=!ext&&p.target?who(p.target).id:null;
      const needed=!ext&&p.needed?dateValue(p.needed):null;
      if(provider)check(provider!==uid,'请选择其他同事协助');
      if(needed)check(needed>stamp().slice(0,16),'请填写将来的答复时间');
      const ev=add(kind,text(),provider);
      const req=insert('INSERT INTO requests(event,task,applicant,kind,proposed) VALUES(?,?,?,?,?)',ev,id,uid,kind,next);
      if(!ext)run('INSERT INTO support(request,needed,provider) VALUES(?,?,?)',req,needed,provider);
      touch('doing');break;
    }
    case 'commit':{
      const r=get("SELECT r.id,r.applicant,r.event,s.provider FROM requests r LEFT JOIN support s ON r.id=s.request WHERE r.id=? AND r.task=? AND kind='help' AND status='open'",+p.request,id);
      requireThat(r&&open&&(admin||r.provider===uid),'请由主管或被请求人确认资源安排');
      const provider=admin?who(p.provider).id:uid;
      check(provider!==r.applicant,'协助人不能是申请人本人');
      const promised=dateValue(p.promised);
      check(promised>stamp().slice(0,16),'承诺时间必须在将来');
      const body=who(provider).name+' · 预计 '+promised.replace('T',' ')+' 到位\n'+text(500);
      const ev=add('commit',body,r.applicant,r.event);
      if(provider!==uid)event(id,uid,'dispatch',body,0,provider,ev);
      run(`INSERT INTO support(request,provider,promised,commitment) VALUES(?,?,?,?)
        ON CONFLICT(request) DO UPDATE SET provider=excluded.provider,promised=excluded.promised,commitment=excluded.commitment`,
        r.id,provider,promised,ev);
      touch();break;
    }
    case 'resolve':case 'reject':case 'withdraw':{
      const r=get("SELECT id,applicant,event,kind,proposed FROM requests WHERE id=? AND task=? AND status='open'",Number(p.request),id);
      requireThat(r,'申请已处理，请刷新',409);
      if(kind==='withdraw')requireThat(uid===r.applicant);
      else requireThat(admin||(r.kind==='help'&&uid===r.applicant));
      if(r.kind==='extension'&&kind!=='withdraw')requireThat(uid!==r.applicant,'请另一名主管处理本人的延期申请');
      const ok=kind==='resolve';
      const change=r.kind==='extension'&&ok;
      if(change)check(deadlines.at(r.proposed)>stamp().slice(0,16),'申请日期已过，请退回后重新申请');
      const ev=add(kind,(change?'原截止 '+deadlines.day(t.due)+' → '+deadlines.day(r.proposed)+'\n':'')+text(),r.applicant,r.event);
      if(change){
        run('UPDATE tasks SET due=? WHERE id=?',r.proposed,id);
        if(t.reviewDue&&deadlines.at(r.proposed)>t.reviewDue){
          const reviewDue=dateValue(p.reviewDue);
          check(reviewDue>=deadlines.at(r.proposed),'请一起确认新的验收期限');
          run('UPDATE agreements SET reviewDue=? WHERE task=?',reviewDue,id);
          event(id,uid,'edit','验收期限从 '+t.reviewDue+' 调整至 '+reviewDue,0,t.reviewer,ev);
        }
        for(const next of all("SELECT DISTINCT t.id,t.owner FROM live_links l JOIN live_tasks t ON t.id=l.dst WHERE src=? AND kind!='related' AND t.status!='done'",id))
          event(next.id,uid,'impact','上游「'+t.title+'」已延至 '+deadlines.day(r.proposed)+'，请检查安排',0,next.owner,ev);
      }
      run('UPDATE requests SET status=?,resolved=? WHERE id=?',kind,ev,r.id);touch();break;
    }
    case 'output':{
      requireThat(uid===t.owner&&open,'只有当前负责人可以提交最终成果');
      requireThat(p.version===t.version,'交付约定或任务状态已变化，请重新打开任务再提交',409);
      if(me.direct)requireThat(get('SELECT 1 FROM people p JOIN wx_directory d ON d.person=p.id WHERE p.id=? AND p.active=1 AND d.status=1',t.reviewer),
        '原验收人待交接。请发布人明确选择已登录的同事后再提交。',409);
      ready();
      const self=t.mode==='self',items=criteriaList(t.criteria);
      requireThat(t.mode!=='unconfirmed','旧任务没有明确自验授权，请发布人或主管先指定验收方式');
      if(self){
        requireThat(t.risk==='low'&&uid===t.reviewer&&t.grantedBy===t.creator&&t.creator!==uid&&
          get('SELECT 1 FROM people WHERE id=? AND active=1 AND manager=1',t.grantedBy)&&
          get("SELECT 1 FROM live_links WHERE src=? AND kind='part'",id)&&
          !get("SELECT 1 FROM live_links l JOIN live_tasks t ON t.id=l.dst WHERE src=? AND kind='part' AND t.creator<>?",id,t.grantedBy),
          '自验授权已失效，请联系发布人');
        check(Array.isArray(p.checked)&&items.length===p.checked.length&&items.every((item,i)=>item===p.checked[i]),'请逐项确认预设清单');
      }else requireThat(t.reviewer!==uid&&(t.mode!=='publisher'||t.reviewer===t.creator),'请由其他人确认');
      check(!t.fileRequired||files.length,'请上传约定的成果文件');
      const body=text(6000,false);
      const proof=self?'已逐项确认\n'+items.map(i=>'✓ '+i).join('\n'):files.length?'已提交成果附件':'已提请验收人现场确认';
      check(self||body||files.length||p.onsite===true,'请提交成果、附件或选择现场确认');
      const ev=add(kind,self?[proof,body].filter(Boolean).join('\n'):body||proof,t.reviewer,null,min);
      run('INSERT INTO submissions VALUES(?,?)',ev,JSON.stringify({
        version:t.version,owner:uid,reviewer:t.reviewer,mode:t.mode,criteria:items,deliverable:t.deliverable,
        due:t.due,reviewDue:t.reviewDue,grantedBy:t.grantedBy,checked:self?items:[],fileRequired:t.fileRequired,
        sources:all('SELECT output FROM live_adoptions WHERE task=?',id).map(r=>r.output)
      }));
      run('UPDATE tasks SET submitted=? WHERE id=?',stamp(),id);
      if(self){add('accept','本人确认符合验收要求',uid,ev);complete(ev)}
      else touch('review');
      break;
    }
    case 'accept':case 'return':{
      requireThat(t.reviewer===uid&&t.status==='review'&&t.owner!==uid&&
        (t.mode==='assigned'||t.mode==='publisher'&&t.creator===uid),'当前没有可验收的成果');
      const out=get("SELECT id,actor FROM events WHERE task=? AND kind='output' ORDER BY id DESC LIMIT 1",id);
      requireThat(out&&out.id===p.source,'提交版本已更新，请重新查看',409);
      const snapshot=get('SELECT snapshot FROM submissions WHERE event=?',out.id);
      if(snapshot)requireThat(JSON.parse(snapshot.snapshot).reviewer===uid,'请重新核实验收人');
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
