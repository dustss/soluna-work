import {today} from '../db.mjs';
import {site} from './suite.mjs';
import deadlines from '../web/deadlines.js';

const link=entry=>site+'/?entry='+entry;
export const menu={button:[['手头任务','doing'],['新建任务','new'],['我派出的','sent']]
  .map(([name,entry])=>({type:'view',name,url:link(entry)}))};
export function board({due='-',review='-'}={}){
  return {type:'keydata',keydata:{items:[
    {key:'今天及逾期',data:String(due),jump_url:link('due')},
    {key:'待我验收',data:String(review),jump_url:link('review')}
  ]}};
}
export function sameBoard(value,expected=board()){
  const items=value?.keydata?.items;
  return value?.type==='keydata'&&items?.length===2&&expected.keydata.items.every(
    ({key,data,jump_url},i)=>items[i].key===key&&items[i].jump_url===jump_url&&items[i].data===data);
}
export function sameMenu(value){
  return value?.button?.length===3&&menu.button.every(
    ({type,name,url},i)=>value.button[i].type===type&&value.button[i].name===name&&value.button[i].url===url);
}

// Match the two filtered views, including collaboration, excluding review work
// from the submission deadline count. Never send enterprise totals as a fallback.
export function counts(s,day=today()){
  return s.all(`WITH due AS (
    SELECT id,owner person FROM live_tasks WHERE status='doing' AND substr(due,1,10)<=?
    UNION SELECT t.id,h.person FROM live_tasks t JOIN helpers h ON h.task=t.id
      WHERE t.status='doing' AND substr(t.due,1,10)<=?
  ), reviews AS (
    SELECT t.id,t.owner,CASE WHEN a.mode='publisher' THEN t.creator ELSE t.reviewer END person
      FROM live_tasks t JOIN agreements a ON a.task=t.id WHERE status='review'
  ) SELECT m.person,(SELECT COUNT(*) FROM due d WHERE d.person=m.person) due,
      (SELECT COUNT(*) FROM reviews r WHERE r.person=m.person AND r.owner!=m.person) review
    FROM wx_current_members m JOIN people p ON p.id=m.person WHERE m.status=1 AND p.active=1 ORDER BY m.person`,day,day);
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
