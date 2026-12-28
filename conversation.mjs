import {routeTurn} from './assistant/router.mjs';
import {taskLedger} from './assistant/ledger.mjs';
import {runOffice} from './assistant/office.mjs';
import {randomUUID,createHash} from 'node:crypto';
import {stamp,today} from './db.mjs';
import {check,requireThat,dateValue,InputError} from './checks.mjs';
import deadlines from './web/deadlines.js';
import {chatPlan,companyContext} from './knowledge.mjs';
import {draftInput,normalizeDraft,priorityOf} from './draft-shape.mjs';
import {modelConfig,queryModel,webSearch} from './draft-model.mjs';
import {act} from './work.mjs';
import {taskAccess,readableThread,proposalTasks,sourceTasks} from './visibility.mjs';

const clean=(v,n=3000)=>typeof v==='string'?v.trim().slice(0,n):'';
const actions=['progress','report','edit','output','accept','return','plan','material','question','comment','decision','answer'];
// Old, unconfirmed suggestions can be edited as progress. Never rewrite a saved receipt.
function progressDraft(plan){
  if(!['help','extension'].includes(plan?.action)||plan.receipt)return plan;
  let body=clean(plan.body);
  const date=deadlines.day(plan.date);
  if(plan.action==='extension'&&/^\d{4}-\d\d-\d\d$/.test(date)&&!body.includes(date)&&!/[\d一二两三四五六七八九十半几]\s*(?:个?工作)?天/.test(body))
    body+=(body?'\n':'')+'预计提交日期 '+date;
  return {...plan,body,action:'progress',target:null,date:'',questions:[],certain:false};
}
const header=(s,id)=>s.get('SELECT * FROM conversations WHERE id=?',id);
const rows=(s,id)=>s.all('SELECT revision,input,proposal,at FROM conversation_turns WHERE thread=? ORDER BY revision',id)
  .map(t=>({...t,input:JSON.parse(t.input),proposal:JSON.parse(t.proposal)}));
const involved=`EXISTS(SELECT 1 FROM conversation_tasks ct JOIN live_tasks t ON ct.task=t.id
 WHERE ct.thread=c.id AND (t.owner=? OR t.creator=? OR EXISTS(SELECT 1 FROM helpers h WHERE h.task=t.id AND h.person=?)))`;
export function history(s,me,id=null,target=null){
  const {table,hidden}=taskAccess(s,me);
  const task=Number(target)||0;
  if(task)requireThat(s.get('SELECT 1 FROM '+table+' WHERE id=?',task),'任务不存在或已废弃',404);
  const args=[me.id,me.id,me.id,me.id];
  const access='(c.author=? OR c.confirmed IS NOT NULL AND '+involved+')';
  if(id){
    const c=s.get('SELECT c.* FROM conversations c WHERE c.id=? AND '+access,id,...args);
    requireThat(c&&readableThread(s,c,hidden),'此对话不存在或不在可见范围',404);
    const turns=rows(s,c.id),latest=turns.at(-1);
    const confirmed=c.confirmed?JSON.parse(c.confirmed):null;
    if(latest&&(!confirmed||confirmed.action==='progress'))latest.proposal=progressDraft(latest.proposal);
    return {...c,confirmed,turns};
  }
  const list=s.all(`SELECT c.id,c.author,c.kind,c.target,c.parent,c.updated,c.revision,c.confirmed IS NOT NULL AS done,
    substr(json_extract(m.input,'$.text'),1,90) AS title
    FROM conversations c JOIN conversation_turns m ON m.thread=c.id AND m.revision=1
    WHERE ${access} AND ( (?=0 AND c.author=? AND coalesce(json_extract(c.confirmed,'$.snapshot'),0)=0) OR (?<>0 AND
      (c.target=? OR EXISTS(SELECT 1 FROM conversation_tasks u WHERE u.thread=c.id AND u.task=?))))
    ORDER BY c.updated DESC,c.rowid DESC LIMIT 80`,...args,task,me.id,task,task,task);
  return {list:list.filter(c=>readableThread(s,c,hidden)).map(({parent,...row})=>row)};
}
function contextOf(s,me,kind,target,now){
  if(['chat','web','plain'].includes(kind))return {kind,sources:[]};
  if(kind==='create')return null;
  const {table}=taskAccess(s,me);
  if(kind==='daily'){
    const items=s.all(`SELECT t.title,t.status,t.due,a.mode,t.owner=? AS responsible,t.id,
      EXISTS(SELECT 1 FROM events WHERE task=t.id AND actor=? AND at>=?) AS activeToday
      FROM ${table} t JOIN agreements a ON a.task=t.id WHERE (t.owner=? OR EXISTS(SELECT 1 FROM helpers WHERE task=t.id AND person=?)
        OR EXISTS(SELECT 1 FROM events WHERE task=t.id AND actor=? AND at>=?))
      AND (t.status!='done' OR t.finished>=? OR t.updated>=?)
      ORDER BY activeToday DESC,t.updated DESC LIMIT 40`,me.id,me.id,today(),me.id,me.id,me.id,today(),today(),today());
    const minutes=s.get('SELECT coalesce(sum(minutes),0) n FROM events WHERE actor=? AND at>=? AND task IN (SELECT id FROM '+table+')',me.id,today()).n;
    const tasks=items.map(({id,...t})=>{
      // An accepted delivery supersedes earlier "still missing" progress notes.
      const final=['review','done'].includes(t.status);
      const events=final?s.all(`SELECT e.kind,substr(e.body,1,360) AS note,e.actor=? AS mine FROM events e
        WHERE e.task=? AND e.id=(SELECT max(id) FROM events WHERE task=? AND kind='output')
        AND NOT EXISTS(SELECT 1 FROM current_files WHERE event=e.id AND privateEvent=1)`,me.id,id,id):
        s.all(`SELECT kind,substr(body,1,320) AS note,minutes FROM events WHERE task=? AND actor=? AND at>=?
          AND kind NOT IN ('relation','impact','available','adopt')
          AND NOT EXISTS(SELECT 1 FROM current_files WHERE event=events.id AND privateEvent=1) ORDER BY id DESC LIMIT 3`,id,me.id,today());
      return {id,...t,due:deadlines.day(t.due),overdue:!final&&deadlines.passed(t.due,now),events};
    });
    return {kind,minutes,tasks:tasks.filter(t=>t.activeToday||t.status!=='done'&&t.due.slice(0,10)<=today(1)),tomorrow:today(1)};
  }
  const t=s.get(`SELECT t.title,t.brief,t.criteria,a.deliverable,a.mode,t.status,t.due,t.version,
    t.owner=? AS responsible,t.reviewer=? AS reviewer FROM ${table} t JOIN agreements a ON t.id=a.task WHERE t.id=?`,me.id,me.id,target);
  check(t,'没有找到任务');
  const events=s.all(`SELECT e.kind,substr(e.body,1,500) AS text,e.at,e.minutes,e.actor=? AS mine FROM events e
    WHERE e.task=? AND NOT EXISTS(SELECT 1 FROM current_files WHERE event=e.id AND privateEvent=1)
    AND e.kind NOT IN ('relation','impact','available','adopt')
    AND (e.source IS NULL OR e.source IN (SELECT ev.id FROM events ev JOIN ${table} origin ON ev.task=origin.id))
    ORDER BY e.id DESC LIMIT 20`,me.id,target).reverse();
  const helpers=s.all('SELECT person FROM helpers WHERE task=?',target).map(r=>r.person);
  return {kind,...t,due:deadlines.day(t.due),overdue:t.status==='doing'&&deadlines.passed(t.due,now),events,helpers};
}
function reportedMinutes(text){
  if(/总计|累计|一共|总共|预计|还要|还需|计划|上次/.test(text))return null;
  const spans=[...text.matchAll(/(?:(\d+(?:\.\d+)?)\s*(?:小时|h\b)(?:\s*(\d+)\s*分(?:钟)?)?|([0-9]+)\s*(?:分钟|min\b)|半小时)/ig)];
  if(spans.length!==1)return null;
  const [,hours,extra,minutes]=spans[0];
  return hours?Number(hours)*60+Number(extra||0):minutes?+minutes:30;
}
function taskPlan(data,request,me,people){
  data=progressDraft(data);
  let action=clean(data?.action,24);
  if(!actions.includes(action))action='answer';
  if(request.context.kind==='daily')action='report';
  const questions=(Array.isArray(data?.questions)?data.questions:[]).map(q=>clean(q?.text||q,160))
    .filter(q=>q&&!/密码|验证码|密钥|token|https?:/i.test(q)).slice(0,2).map(question=>({question,task:1,field:'brief'}));
  const body=clean(data?.body,request.context.kind==='daily'?1000:action==='report'?6000:action==='output'?6000:3000);
  check(body||questions.length,'未识别出可执行内容，请换一种说法。');
  const warnings=[],patch={};
  const raw=[...request.history,request].flatMap(r=>[r.text,...r.answers.map(q=>q.answer)]).join('\n');
  const resolve=name=>{
    if(!name)return null;
    if(name==='我'||name==='本人')return me.id;
    const matches=people.filter(p=>name===p.name||name===p.nickname);
    if(matches.length===1&&raw.includes(name))return matches[0].id;
    warnings.push('“'+clean(name,50)+'”未能匹配到唯一成员，请手动核对。');
    return null;
  };
  if(action==='edit'){
    const c=data.changes||{};
    for(const k of ['title','brief','deliverable','materials','limits'])if(clean(c[k]))patch[k]=clean(c[k]);
    const priority=priorityOf(request.text,[1,2,3].includes(c.priority)?c.priority:undefined);
    if(priority)patch.priority=priority;
    if(c.owner){const id=resolve(c.owner);if(id)patch.owner=id}
    if(Array.isArray(c.helpers)){
      const helpers=c.helpers.map(resolve);
      if(helpers.every(Boolean)&&helpers.length){
        patch.helpers=/(?:协作[人者]?|协助[人者]?)\s*(?:改成|改为|换为|换成|替换|仅保留)|仅由|只让/.test(request.text)?helpers:[...new Set([...request.context.helpers,...helpers])];
      }else if(!helpers.length&&/清空协作|取消所有协作|不需要协作/.test(request.text))patch.helpers=[];
    }
    if(Array.isArray(c.criteria)&&c.criteria.length)patch.criteria=c.criteria.map(v=>clean(v,1500)).filter(Boolean).join('\n');
    if(!Object.keys(patch).length&&!questions.length)questions.push({field:'brief',task:1,question:'具体要将哪个字段改成什么？'});
  }
  let date=clean(data?.date,20);
  if(action==='plan'){
    try{dateValue(date+'T00:00');if(date<request.now.slice(0,10))date=''}catch{date=''}
  }else date='';
  if(action==='plan'&&!date&&!questions.length)questions.push({field:'due',task:1,question:'你想安排在哪一天？'});
  const minutes=Number.isInteger(data?.minutes)&&data.minutes>0&&data.minutes<=1440?data.minutes:0;
  const target=action==='progress'?null:resolve(clean(data?.target,60));
  if(action==='progress'&&minutes&&reportedMinutes(request.text)!==minutes)warnings.push('请核对本次新增的用时，累计或预计用时不计入。');
  if(action==='progress'&&/\d/.test(body)){
    const figures=request.text.match(/\d+(?:\.\d+)?/g)||[];
    if((body.match(/\d+(?:\.\d+)?/g)||[]).some(n=>!figures.includes(n)&&String(minutes)!==n))
      warnings.push('整理结果出现了原话中没有的数字，请核对。');
  }
  return {action,body,minutes,target,date,changes:patch,warnings,questions,
    certain:action==='progress'&&data.certain===true,version:request.context.version};
}
function loadSession(s,me,p){
  const {table,hidden}=taskAccess(s,me);
  if(p.thread){
    const c=header(s,clean(p.thread,40));
    requireThat(c?.author===me.id,'只有发起人可以继续这段草稿');
    requireThat(readableThread(s,c,hidden),'这段对话引用了已受限的任务，请新建对话');
    requireThat(!c.confirmed&&c.revision===p.revision,'对话已更新，请重新打开',409);
    if(p.kind==='assistant'&&['chat','plain','web','daily','task'].includes(c.kind))c.kind='assistant';
    return c;
  }
  const kind=p.kind||'create';
  check(['create','task','daily','chat','web','plain','assistant'].includes(kind),'请选择对话类型');
  const target=kind==='task'||kind==='assistant'&&p.target!=null?+p.target:null;
  if(target!==null)check(Number.isSafeInteger(target)&&target>0&&s.get('SELECT 1 FROM '+table+' WHERE id=?',target),'请先选择任务');
  const parent=kind==='create'&&+p.parent||null,goal=kind==='create'&&+p.goal||null;
  if(parent)check(s.get('SELECT 1 FROM '+table+' WHERE id=?',parent),'上级任务不存在');
  if(goal)check(s.get('SELECT 1 FROM goals WHERE id=?',goal),'目标不存在');
  return {id:randomUUID(),revision:0,kind,target,parent,goal,author:me.id};
}
function checkLive(s,c){
  const v=header(s,c.id);
  requireThat(!c.revision&&!v||v?.author===c.author&&!v.confirmed&&v.revision===c.revision,'对话已在其他窗口更新，请重新打开',409);
}

// Copy only the turns that led to the confirmed operation. The continuous
// assistant transcript stays personal, even after switching projects or people.
function relatedTurns(past,index){
  const selected=[];
  while(index>0){
    const turn=past[index-1];
    if(!turn)break;
    selected.unshift(turn);
    const previous=turn.proposal.prior;
    if(!previous||previous>=index)break;
    index=previous;
  }
  return selected;
}
function saveSnapshot(s,c,plan,record,targets){
  const id=randomUUID();
  const turns=relatedTurns(rows(s,c.id),c.revision);
  if(targets.length){
    const at=record.at;
    s.run('INSERT INTO conversations(id,author,target,kind,revision,confirmed,updated) VALUES(?,?,?,?,?,?,?)',
      id,c.author,plan.taskId||null,plan.scope,turns.length,JSON.stringify({...record,snapshot:true}),at);
    for(const [i,t] of turns.entries()){
      const {sources,search,choices,receipt,prior,...proposal}=t.proposal;
      s.run('INSERT INTO conversation_turns VALUES(?,?,?,?,?)',id,i+1,JSON.stringify(t.input),JSON.stringify(proposal),t.at);
    }
    for(const task of targets)s.run('INSERT INTO conversation_tasks(task,thread) VALUES(?,?)',task,id);
  }
  s.run('UPDATE conversation_turns SET proposal=? WHERE thread=? AND revision=?',JSON.stringify({...plan,receipt:record}),c.id,c.revision);
  s.run('UPDATE conversations SET updated=? WHERE id=?',record.at,c.id);
}

// Complete one proposal after the normal business rules and the user's confirmation.
// Raw turns never enter /api/state, activity feeds or ordinary task descriptions.
export function applyProposal(s,me,p,files=[],demo=false){
  const d=p.dialogue;
  if(!d)return act(s,me,p,files,demo);
  const c=header(s,clean(d.id,40));
  requireThat(c?.author===me.id,'只能确认本人的对话');
  requireThat(readableThread(s,c,taskAccess(s,me).hidden),'引用的任务已受限，无法继续确认');
  const turn=s.get('SELECT proposal FROM conversation_turns WHERE thread=? AND revision=?',c.id,c.revision);
  const plan=progressDraft(JSON.parse(turn.proposal));
  requireThat(c.revision===d.revision,'对话已更新，请重新核对。',409);
  if(c.confirmed||plan.receipt){
    const saved=plan.receipt||JSON.parse(c.confirmed);
    requireThat(saved.request===d.request,'此操作已完成，请查看最新任务',409);
    return saved.result;
  }
  check(typeof d.request==='string'&&/^[a-f0-9-]{36}$/i.test(d.request),'请重新打开对话');
  const unified=c.kind==='assistant';
  const kind=unified?plan.scope:c.kind;
  const target=unified?plan.taskId:c.target;
  requireThat(['create','task','daily'].includes(kind),'这段对话没有可执行操作');
  const action=kind==='create'?'publishDrafts':kind==='daily'?'evening':plan.action;
  requireThat(action===p.action&&action!=='answer','操作和草稿不一致，请重新整理。');
  if(kind==='task'){
    requireThat(+p.task===target,'任务已变更');
    requireThat(s.get('SELECT version FROM live_tasks WHERE id=?',target)?.version===plan.version,'任务已有新进展，请重新整理再确认',409);
  }
  if(kind==='create')requireThat(p.request===d.request,'请重新核对草稿后再发布');
  if(kind==='daily')requireThat(c.updated.slice(0,10)===today(),'日期已变化，请重新整理今日回顾',409);
  const result=act(s,me,p,files,demo);
  const targets=action==='plan'?[]:result.tasks||[target].filter(Boolean);
  const keys=['title','brief','requirements','deliverable','criteria','owner','reviewer','needsReview','priority','due','reviewDue','mode',
    'goals','parents','helpers','inputs','materials','limits','scope','context','fileRequired'];
  const select=(record,names)=>Object.fromEntries(names.filter(k=>Object.hasOwn(record,k))
    .map(k=>[k,k==='due'?deadlines.day(record[k]):record[k]]));
  const values=action==='publishDrafts'?{items:p.items.map(t=>select(t,keys))}:
    select(p,action==='edit'?keys:action==='progress'?['body','minutes']:['body','minutes','target','source','day','onsite','checked']);
  const record={action,at:stamp(),request:d.request,result,values};
  if(unified){saveSnapshot(s,c,plan,record,targets);return result}
  for(const task of targets)s.run('INSERT INTO conversation_tasks(task,thread) VALUES(?,?)',task,c.id);
  s.run('UPDATE conversations SET confirmed=?,updated=? WHERE id=?',JSON.stringify(record),record.at,c.id);
  return result;
}
export async function converse(s,me,p,current,signal,ask=queryModel,search=webSearch,office=runOffice){
  const c=loadSession(s,me,p);
  const input=draftInput(p),unified=c.kind==='assistant';
  const transcript=c.revision?rows(s,c.id):[];
  const model=modelConfig();
  if(model?.key)model.user='station_'+createHash('sha256').update(s.dir+'|'+me.id).digest('hex').slice(0,24);
  const stillActive=()=>{
    if(signal?.aborted)throw new InputError('已停止整理',409);
    const live=current();
    requireThat(live?.id===me.id&&live.manager===me.manager,'登录状态或权限已变化，请重新打开任务。',409);
    checkLive(s,c);
  };
  // The explicit new-task shortcut starts a fresh draft even in a progress thread.
  const hint=!c.revision&&p.hint==='daily'?p.hint:null;
  const route=!unified?{scope:c.kind,taskId:c.target,query:c.kind==='web'?input.text:'',explicit:true}:
    p.hint==='create'?{scope:'create'}:
    await routeTurn(s,me,c,{...input,hint},transcript,model,ask,signal,p.selected);
  stillActive();
  const {scope:kind,taskId,prior,query}=route;
  const chat=['chat','web','plain'].includes(kind);
  const skill=['visual','document'].includes(kind);
  const past=unified&&!chat&&!skill?relatedTurns(transcript,prior):transcript;
  const context=skill||kind==='clarify'||kind==='ledger'?{kind,sources:[]}:contextOf(s,me,kind,taskId,input.now);
  let sources=[];
  if(kind==='chat'||route.company&&!['status','relations'].includes(route.style)){
    const previousQuery=past.at(-1)?.input.text.slice(0,120)||'';
    sources=companyContext(s,input.text+' '+previousQuery,me);
  }
  if(query){
    check(!input.answers.length,'搜索词不可附带其他回答');
    const found=await search(model,query,signal);
    stillActive();
    sources.push(...found);
  }
  sources=sources.map((row,i)=>({...row,ref:i+1}));
  if(context)context.sources=sources;
  const history=past.slice(-10).map(({input:i,proposal:r})=>({
    text:i.text.slice(0,3200),answers:i.answers,questions:r.questions?.map(q=>q.question),
    ...(chat||skill?{reply:r.body?.slice(0,2600),confirmed:r.receipt?.action,task:r.taskId,
      ...(r.artifact&&r===past.at(-1)?.proposal&&/上面|前面|上述|刚才|这[份张个些]|以上|据此|接着/.test(input.text)?
        {previousFile:JSON.stringify(r.artifact).slice(0,3500)}:{})}:{})
  }));
  const last=past.at(-1)?.proposal;
  const eligible=me.direct?' AND id IN (SELECT person FROM wx_current_members WHERE status=1)':'';
  const previousName=id=>{
    if(!id)return '';
    const person=s.get('SELECT name,nickname FROM people WHERE active=1 AND id=?'+eligible,id);
    const words=history.flatMap(h=>[h.text,...h.answers.map(a=>a.answer)]).join('\n');
    return [person?.name,person?.nickname].find(n=>n&&words.includes(n))||(id===me.id&&/我|本人/.test(words)?'我':'');
  };
  const previous=last?.items?last.items.map(({owner,reviewer,helpers,warnings,...fields})=>({...fields,
    owner:previousName(owner),reviewer:previousName(reviewer),helpers:helpers.map(previousName).filter(Boolean)})):
    last&&kind!=='daily'?{action:last.action,body:last.body,date:last.date}:null;
  const req={...input,context,history,previous};
  if(unified&&kind==='create'&&!prior&&/刚才|上述|上面|这[些个份]|以上|据此|照此|转成|转为/.test(input.text)){
    req.reference=transcript.at(-1)?.proposal.body?.slice(0,3000);
  }
  if(!context&&sources.length)req.sources=sources;
  const payload=kind==='task'?{...req,context:{...context,helpers:undefined}}:req;
  let plan;
  if(kind==='clarify'){
    plan={action:'answer',body:route.body,choices:route.choices,questions:[],warnings:[]};
  }else if(kind==='ledger'){
    plan=taskLedger(s,me,input);
  }else if(skill){
    plan=await office({s,me,model,route,input:payload,signal,ask,allowHarness:ask===queryModel});
  }else{
    const result=await ask(model,payload,signal);
    const people=s.all('SELECT id,name,nickname,active,manager FROM people WHERE active=1'+eligible);
    // A short answer to a missing field must not silently remove the other assignments.
    if(kind==='create'&&Array.isArray(previous)&&result?.tasks?.length===previous.length){
      for(const [i,row] of result.tasks.entries()){
        if(!row||typeof row!=='object')continue;
        const old=previous[i];
        if(previous.length>1&&old.title!==row.title)continue;
        for(const field of ['owner','reviewer','helpers']){
          if(!row[field]?.length&&old[field]?.length&&!/取消|移除|清空|换人|去掉|改派|不再/.test(input.text))row[field]=old[field];
        }
      }
    }
    plan=kind==='create'?normalizeDraft(result,req,me,people):chat?chatPlan(result,context):taskPlan(result,req,me,people);
    if(kind==='task'&&route.readonly)plan={action:'answer',body:plan.body,questions:plan.questions,warnings:[]};
    if(!chat&&sources.length)plan.sources=sources.map(({facts,...r})=>r);
  }
  stillActive();
  // Store the evidence sent to the model even when its answer omits a citation.
  const daily=kind==='daily'?context.tasks.map(t=>t.id):[];
  const refs=[...new Set([taskId,...daily,...(plan.taskRefs||[]),...sourceTasks(sources)].filter(Boolean))];
  if(refs.length)plan.taskRefs=refs;
  const {hidden}=taskAccess(s,me);
  requireThat(readableThread(s,c,hidden)&&!proposalTasks(plan).some(id=>hidden.has(id)),'引用的任务已受限，请重新查询',409);
  if(unified){
    Object.assign(plan,{scope:kind,taskId,prior,search:query||undefined});
    if(kind==='task'&&!route.explicit&&plan.action!=='answer'){
      plan.warnings.push('请核对任务名称，确认后才会写入。');
    }
  }
  if(kind==='daily'){
    const status={doing:'进行中',review:'待验收',done:'已验收'};
    const mine=context.tasks.filter(t=>t.activeToday);
    const facts=mine.map(t=>{
      const event=t.events[0];
      const proof=event&&event.kind==='output'&&event.mine?'　'+event.note.slice(0,82):'';
      const label=t.status==='done'&&t.mode==='none'?'已完成 · 无需验收':status[t.status];
      return '· '+t.title+'（'+label+'）'+proof;
    });
    const next=context.tasks.filter(t=>t.status==='doing'&&t.due.startsWith(context.tomorrow));
    const due=next.length?'\n明日到期\n'+next.slice(0,4).map(t=>'· '+t.title).join('\n'):'';
    const heading=mine.length?'今日有记录的任务'+(context.minutes?' · 已记录 '+context.minutes+' 分钟':'')+'\n'+facts.slice(0,8).join('\n'):'今天还没有我的任务动态';
    const factsBlock=[heading.slice(0,450),due.slice(0,170)].filter(Boolean).join('\n');
    plan.body=factsBlock+'\n\n复盘与建议\n'+plan.body.slice(0,360);
    plan.minutes=0;
  }
  return s.tx(()=>{
    checkLive(s,c);
    const rev=c.revision+1,at=stamp();
    if(!c.revision)s.run('INSERT INTO conversations(id,author,target,parent,goal,kind,revision,updated) VALUES(?,?,?,?,?,?,?,?)',c.id,me.id,c.target,c.parent,c.goal,c.kind,rev,at);
    else s.run('UPDATE conversations SET kind=?,revision=?,updated=? WHERE id=?',c.kind,rev,at,c.id);
    s.run('INSERT INTO conversation_turns VALUES(?,?,?,?,?)',c.id,rev,JSON.stringify(input),JSON.stringify(plan),at);
    const dialogue={id:c.id,revision:rev,request:randomUUID()};
    const response={...plan,dialogue};
    // Only routine, unambiguous facts in the selected task can commit immediately.
    const risky=/[?？]|怎么样|如何|什么|在哪|谁能|哪项|怎样|了吗|怎么办|为什么|别记|暂不|不要|先不|取消|删|改为|改成|换人|截止|延期|交付|验收|提交|关单|关闭|完结|申请|转交|汇报|求助|指派|负责|close|全部完成|结项|改期|假如|如果|假设|麻烦|请帮|帮我|密码|别公开|私下|保密|确定吗|能否|是否|勿发|仅供|别发|别写|不想|别把|关掉|标为|结束任务|做完|完成任务|分派|创建|另建|权限|保留草稿|先别|拒绝|撤回|不同意|不用|打算|能不能|安排给|发给|改一下|给我写|能帮|不记录|请问/i;
    if(kind==='task'&&input.text.length<=3000&&p.quick===true&&(unified?route.explicit&&!prior&&!query:!c.revision)&&plan.certain&&plan.body&&
      !plan.questions.length&&!plan.warnings.length&&!risky.test(input.text)&&!risky.test(plan.body)&&
      /已|今天|完成|正在|正在做|目前|进[展度]|刚刚|做了|核对了|整理了|更新了|还差/.test(input.text)){
      const t=s.get("SELECT * FROM live_tasks WHERE id=? AND status='doing'",taskId);
      if(t&&t.version===plan.version&&(t.owner===me.id||s.get('SELECT 1 FROM helpers WHERE person=? AND task=?',me.id,t.id))){
        const minutes=reportedMinutes(input.text)===plan.minutes?plan.minutes:0;
        if(unified){
          // Auto-record only the author's words. Never publish a model's inferred next step.
          plan.body=input.text.replace(/^\s*[#＃]\d+\s*[:：,，]?\s*/,'').trim();
          response.body=plan.body;
          s.run('UPDATE conversation_turns SET proposal=? WHERE thread=? AND revision=?',JSON.stringify(plan),c.id,rev);
        }
        response.applied=applyProposal(s,me,{action:'progress',task:t.id,body:plan.body,minutes,dialogue});
      }
    }
    return response;
  });
}
