import {createHash} from 'node:crypto';
import {callbackHost} from './protocol.mjs';
import deadlines from '../web/deadlines.js';

const site='https://'+callbackHost;
const link=entry=>site+'/?entry='+entry;
export const menu={button:[['手头任务','doing'],['新建任务','new'],['我派出的','sent']]
  .map(([name,entry])=>({type:'view',name,url:link(entry)}))};
// The URL carries the two fallback counts and a binding check, never a task,
// member ID or login credential. The marker cannot authorize access to a title.
export const marker=version=>createHash('sha256').update('station-panel/'+version).digest('hex').slice(0,24);
export function board(row){
  const url=new URL('/workbench.html',site);
  if(row)url.search=new URLSearchParams({m:row.mark,d:row.doing,r:row.review});
  return {type:'webview',webview:{url:url.href,height:'double_row',hide_title:true,enable_webview_click:true}};
}
export function sameBoard(value,expected=board()){
  const w=value?.webview;
  return value?.type==='webview'&&w?.height==='double_row'&&w.hide_title===true&&
    w.enable_webview_click===true&&w.url===expected.webview.url;
}
export function sameMenu(value){
  return value?.button?.length===3&&menu.button.every(
    ({type,name,url},i)=>value.button[i].type===type&&value.button[i].name===name&&value.button[i].url===url);
}

// Exactly the same owner/helper and reviewer scopes as entry=doing and entry=review.
// There is deliberately no due-date predicate. UNION removes double assignments.
const scopes=`WITH doing AS (
    SELECT id,owner person FROM live_tasks WHERE status='doing'
    UNION SELECT t.id,h.person FROM live_tasks t JOIN helpers h ON h.task=t.id WHERE t.status='doing'
  ), reviews AS (
    SELECT t.id,t.owner,CASE WHEN a.mode='publisher' THEN t.creator ELSE t.reviewer END person
      FROM live_tasks t JOIN agreements a ON a.task=t.id WHERE status='review'
  )`;
export function counts(s){
  const rows=s.all(scopes+` SELECT m.person,b.version,
      (SELECT COUNT(*) FROM doing d WHERE d.person=m.person) doing,
      (SELECT COUNT(*) FROM reviews r WHERE r.person=m.person AND r.owner!=m.person) review
    FROM wx_current_members m JOIN people p ON p.id=m.person JOIN wx_binding b ON b.person=m.person AND b.realm=m.realm
    WHERE m.status=1 AND p.active=1 ORDER BY m.person`);
  return rows.map(({version,...row})=>({...row,mark:marker(version)}));
}

// Only current participants see task names. Do not load organization-wide
// history, notes, attachments or a parent/child title for this small view.
export function personalBoard(s,person,direct=false){
  const active=direct?' AND EXISTS(SELECT 1 FROM wx_current_members m WHERE m.person=p.id AND m.status=1)':'';
  const tasks=s.all(scopes+` SELECT t.id,t.title,t.owner,a.mode,
    (a.mode='unconfirmed' OR (a.mode!='none' AND NOT EXISTS(
      SELECT 1 FROM people p WHERE p.id=t.reviewer AND p.active=1${active}))) waitingReviewer,
    EXISTS(SELECT 1 FROM live_links l JOIN live_tasks prev ON prev.id=l.src
      WHERE l.dst=t.id AND l.kind IN ('before','part') AND (prev.status!='done' OR
        (l.kind='before' AND NOT EXISTS(SELECT 1 FROM live_adoptions x JOIN events e ON e.id=x.output
          WHERE x.task=t.id AND e.task=l.src)))) blocked
    FROM doing d JOIN live_tasks t ON t.id=d.id JOIN agreements a ON a.task=t.id
    WHERE d.person=? ORDER BY t.priority,t.due,t.id`,person);
  const {review}=s.get(scopes+' SELECT count(*) review FROM reviews WHERE person=? AND owner!=?',person,person);
  const items=tasks.map(t=>{
    const action=t.owner!==person?'progress':t.blocked||t.waitingReviewer?'detail':
      t.mode==='none'?'complete':t.mode==='self'?'self':'review';
    return {id:t.id,title:t.title,action};
  });
  return {doing:items.length,review,items};
}

export function taskCard(job,task){
  const review=['output','reviewHandoff'].includes(job.kind),returned=job.kind==='return';
  const title=review?'有成果待你验收':returned?'成果已退回，请补充':'有新任务交给你';
  const due=deadlines.at(review?task.reviewDue:task.due);
  const time=due&&/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(due)?
    '<div class="gray">'+(review?'验收':'提交')+'截止 '+due.replace('T',' ')+'</div>':'';
  const text=review?'查看成果与验收要求，确认通过或退回。':returned?'查看退回意见，补充后重新提交。':'查看要求，记录进展或提交成果。';
  return {title,description:time+'<div class="normal">任务 #'+task.id+' · '+text+'</div>',
    url:link('task-'+task.id)+'&notice='+job.event,btntxt:review?'去验收':returned?'去补充':'查看任务'};
}
