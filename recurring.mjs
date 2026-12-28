import {createHash} from 'node:crypto';
import {stamp} from './db.mjs';
import {check,requireThat,ids,dateValue,InputError} from './checks.mjs';
import {publish} from './tasks.mjs';
import deadlines from './web/deadlines.js';

const minute=()=>stamp().slice(0,16);
const dueFor=(rule,slot)=>deadlines.addDays(slot,rule.dueDays);
const positive=n=>Number.isSafeInteger(n)&&n>0;

export function memberLookup(s,me,current=false){
  const directory=current?'wx_current_members':'wx_directory';
  return v=>{
    const w=s.get("SELECT id,coalesce(nullif(nickname,''),name) name,manager FROM people WHERE id=? AND active=1",Number(v));
    check(w&&(!me.direct||s.get('SELECT 1 FROM '+directory+' WHERE person=? AND status=1',w.id)),'请选择有效成员');
    return w;
  };
}

function ruleFor(input,now){
  check(input&&typeof input==='object','请设置定时创建时间');
  const {unit,interval,dueDays}=input;
  const start=input.immediate===true?now:dateValue(input.start);
  check(start>=now&&start<'2100','首次创建时间已过或超出范围，请重新选择');
  check(['day','week','month'].includes(unit)&&positive(interval)&&interval<=365,'请设置 1 至 365 的重复间隔');
  check(Number.isInteger(dueDays)&&dueDays>=0&&dueDays<=365,'请设置创建后 0 至 365 天内提交');
  check(dueDays||start.slice(11)<'19:00','19 点及以后创建的任务，最早次日截止');
  return {start,unit,interval,dueDays};
}

function ownersOf(p){
  const selected=p.owners===undefined?[p.owner]:p.owners;
  check(Array.isArray(selected)&&selected.length<=100&&selected.every(positive),'请选择 1 至 100 位负责人');
  const owners=ids(selected);
  check(owners.length>0,'请至少选择一位负责人');
  return owners;
}

// Validation, notifications, attachments and all owners share a single transaction.
// An owner isn't silently added as a collaborator on the other copies.
function publishFor(s,me,p,who,files,{preview=false,schedule,slot}={}){
  const owners=ownersOf(p),helpers=ids(p.helpers??[]).filter(id=>!owners.includes(id));
  const tasks=[];
  let terms;
  for(const owner of owners){
    const result=publish(s,me,{...p,owner,helpers,action:'create'},who,ev=>{
      for(const original of files){
        const f=schedule||tasks.length?s.linkUpload(original):original;
        s.run('INSERT INTO attachments(event,filename,bytes,key,restricted) VALUES(?,?,?,?,?)',
          ev,f.filename,f.bytes,f.key,p.restricted?1:0);
      }
    },{preview,scheduled:!!schedule});
    if(preview){terms??=result;continue}
    tasks.push(result.task);
    if(schedule)s.run('INSERT INTO scheduled_tasks(schedule,slot,owner,task) VALUES(?,?,?,?)',schedule,slot,owner,result.task);
  }
  if(preview)return {...terms,owners,restricted:!!p.restricted};
  return {created:tasks.length,tasks,...(tasks.length===1?{task:tasks[0]}:{})};
}

function editable(s,me,id,version){
  check(positive(id),'请选择定时任务');
  const row=s.get('SELECT * FROM task_schedules WHERE id=? AND archived=0',id);
  requireThat(row&&(row.creator===me.id||me.manager),'无权管理该计划');
  requireThat(row.version===version,'计划已更新，请重新打开',409);
  return row;
}

function saveSchedule(s,me,p,who,files,now){
  check(!p.parent&&!ids(p.parents??[]).length&&!p.grant&&p.mode!=='self'&&!p.reviewDue,
    '定时创建请使用独立任务，并为每期选择相同的验收方式');
  const prior=p.schedule?editable(s,me,p.schedule,p.version):null;
  requireThat(!prior||prior.creator===me.id,'仅创建人可以修改计划');
  const old=prior&&JSON.parse(prior.definition);
  const next=prior&&(prior.nextAt&&prior.nextAt>=now?prior.nextAt:deadlines.after(old.rule,now));
  const rule=deadlines.keepMonthDay(ruleFor(p.repeat,now),old?.rule,next);
  const terms=publishFor(s,me,{...p,due:dueFor(rule,rule.start)},who,[],{preview:true});
  // An eventless original is included in normal backups but never listed as a
  // library upload. Only server-created IDs are accepted for future copies.
  const sources=prior&&p.keepFiles===true?old.sources:[];
  check(!sources.length||!files.length,'请确认是否替换计划中的附件');
  for(const f of files)sources.push(s.insert('INSERT INTO attachments(filename,bytes,key) VALUES(?,?,?)',f.filename,f.bytes,f.key));
  const definition=JSON.stringify({rule,terms,sources});
  let id=prior?.id;
  if(prior){
    check(!s.get('SELECT 1 FROM scheduled_tasks WHERE schedule=? AND slot>=?',id,rule.start),'请设置晚于上次创建的时间');
    s.run("UPDATE task_schedules SET definition=?,nextAt=?,fault='',version=version+1,editor=?,updated=? WHERE id=?",
      definition,rule.start,me.id,now,id);
  }else{
    id=s.insert('INSERT INTO task_schedules(creator,definition,nextAt,editor,updated) VALUES(?,?,?,?,?)',
      me.id,definition,rule.start,me.id,now);
  }
  if(rule.start===now)return issue(s,s.get('SELECT * FROM task_schedules WHERE id=?',id),me.direct,now);
  return {schedule:id,nextAt:rule.start,created:0};
}

export function createTasks(s,me,p,files){
  requireThat(!p.dialogue&&p.asUser===me.id,'请用当前账号重新确认任务');
  check(typeof p.request==='string'&&/^[a-f0-9-]{36}$/i.test(p.request),'请重新打开新建任务');
  const request='manual:'+p.request;
  const digest=createHash('sha256').update(JSON.stringify(p)).digest('hex');
  const prior=s.get('SELECT digest,result FROM draft_publications WHERE person=? AND request=?',me.id,request);
  if(prior){
    requireThat(!files.length&&prior.digest===digest,'已经提交过，请先查看任务或定时计划',409);
    return JSON.parse(prior.result);
  }
  const who=memberLookup(s,me,true);
  who(me.id);
  const result=p.repeat!==undefined?saveSchedule(s,me,p,who,files,minute()):publishFor(s,me,p,who,files);
  s.run('INSERT INTO draft_publications VALUES(?,?,?,?)',me.id,request,digest,JSON.stringify(result));
  return result;
}

// Keep plan details private even when its generated tasks are public.
export function scheduleState(s,me){
  const plans=s.all(`SELECT id,creator,nextAt,version,fault,definition,
      (SELECT max(slot) FROM scheduled_tasks WHERE schedule=p.id) lastAt,
      (SELECT count(*) FROM scheduled_tasks WHERE schedule=p.id) issued
    FROM task_schedules p WHERE archived=0 AND (creator=? OR ?)
    ORDER BY fault<>'' DESC,nextAt IS NULL,nextAt,id DESC`,me.id,+!!me.manager);
  return plans.map(({definition,...row})=>{
    const {rule,terms,sources}=JSON.parse(definition);
    const files=sources.map(id=>s.get('SELECT filename,bytes FROM attachments WHERE id=?',id));
    return {...row,rule,terms,files};
  });
}

function actor(s,creator,direct){
  const who=memberLookup(s,{direct},true);
  const me=who(creator);
  return {me:{...me,direct},who};
}

export function scheduleAction(s,me,p){
  requireThat(!p.dialogue&&p.asUser===me.id,'请用当前账号重新确认计划');
  const row=editable(s,me,p.schedule,p.version),now=minute();
  const archive=p.action==='schedule-end';
  let nextAt=null;
  if(archive)check(p.confirmed===true,'请确认结束定时任务');
  else if(p.action==='schedule-resume'){
    check(!row.nextAt,'计划已启用');
    const {rule,terms}=JSON.parse(row.definition);
    const sender=actor(s,row.creator,me.direct);
    nextAt=deadlines.after(rule,now);
    publishFor(s,sender.me,{...terms,due:dueFor(rule,nextAt)},sender.who,[],{preview:true});
  }else check(p.action==='schedule-pause'&&row.nextAt,'计划已暂停');
  s.run(`UPDATE task_schedules SET nextAt=?,archived=?,fault='',version=version+1,editor=?,updated=? WHERE id=?`,
    nextAt,Number(archive),me.id,now,row.id);
  return {schedule:row.id,nextAt};
}

// A slot and its successor commit together. Neither a task's current status nor
// its current owner (including after a handoff) participates in scheduling.
function issue(s,row,direct,now){
  const {rule,terms,sources}=JSON.parse(row.definition);
  const slot=row.nextAt,nextAt=deadlines.after(rule,slot);
  let result={created:0};
  if(!s.get('SELECT 1 FROM scheduled_tasks WHERE schedule=? AND slot=?',row.id,slot)){
    const {me,who}=actor(s,row.creator,direct);
    const files=sources.map(id=>s.get('SELECT filename,bytes,key FROM attachments WHERE id=? AND event IS NULL',id));
    check(files.every(Boolean),'计划附件不存在，请更新附件');
    result=publishFor(s,me,{...terms,due:dueFor(rule,slot)},who,files,{schedule:row.id,slot});
  }
  s.run('UPDATE task_schedules SET nextAt=?,version=version+1,updated=? WHERE id=?',nextAt,now,row.id);
  return {...result,schedule:row.id,nextAt};
}

// Catch up one slot per plan per tick, in order. Re-read under BEGIN IMMEDIATE
// so a restart, a concurrent pause or two workers can't duplicate a batch.
export function dispatchSchedules(s,direct=false,now=minute()){
  let changed=0;
  const due=s.all('SELECT id,version FROM task_schedules WHERE archived=0 AND nextAt<=? ORDER BY nextAt,id LIMIT 20',now);
  for(const {id,version} of due){
    try{
      changed+=s.tx(()=>{
        const row=s.get('SELECT * FROM task_schedules WHERE id=? AND version=? AND archived=0 AND nextAt<=?',id,version,now);
        if(!row)return 0;
        issue(s,row,direct,now);
        return 1;
      });
    }catch(e){
      if(!(e instanceof InputError)&&e.code!=='ENOENT'){
        console.error('定时任务创建失败，将重试',id,e.code||e.name);
        continue;
      }
      const fault=e.code==='ENOENT'?'计划附件不可用，请更新附件':e.message;
      changed+=s.tx(()=>s.run(`UPDATE task_schedules SET nextAt=NULL,fault=?,version=version+1,updated=?
        WHERE id=? AND version=? AND archived=0`,fault,now,id,version).changes);
    }
  }
  return changed;
}
