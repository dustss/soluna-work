import {stamp} from './db.mjs';
import {InputError,check,requireThat,str,dateValue,criteriaList} from './checks.mjs';
import {publish,changeLink} from './tasks.mjs';

const isRecord=v=>v&&typeof v==='object'&&!Array.isArray(v);
const positive=v=>Number.isSafeInteger(v)&&v>0;
const wallTime=ms=>new Date(ms).toISOString().slice(0,16);
const ms=v=>Date.parse(v+'Z'); // Both operands are Beijing wall-clock values, as in tasks.due.
const oneDay=86400000;

function schedule(rule){
  check(isRecord(rule)&&['manual','once','daily','weekly','interval'].includes(rule.kind),'请选择派发周期');
  const {kind}=rule;
  if(kind==='manual')return {kind};
  const start=dateValue(rule.start);
  check(start>='2000'&&start<'2100','请设置有效的首次派发日期');
  if(kind==='once')return {kind,start};
  const days=kind==='weekly'?7:kind==='daily'?1:rule.days;
  check(positive(days)&&days<=365,'自定义周期为 1 至 365 天');
  return {kind,start,days};
}

// Never walk a missed schedule one day at a time. New or resumed schedules
// start strictly in the future. An overdue tick dispatches only the latest slot.
export function nextSlot(rule,now){
  if(rule.kind==='manual')return null;
  if(rule.kind==='once')return rule.start>now?rule.start:null;
  const step=rule.days*oneDay;
  return wallTime(ms(rule.start)+Math.max(0,Math.floor((ms(now)-ms(rule.start))/step)+1)*step);
}

function definition(input){
  check(isRecord(input)&&Array.isArray(input.nodes)&&input.nodes.length>=1&&input.nodes.length<=50,
    '每个流程可编排 1 至 50 项任务');
  check(Array.isArray(input.edges)&&input.edges.length<=200,'每个流程最多 200 条连线');
  const graph=new Map();
  const nodes=input.nodes.map(n=>{
    check(isRecord(n)&&positive(n.id)&&!graph.has(n.id),'流程内任务编号无效或重复');
    graph.set(n.id,new Set());
    const title=str(n,'title',120);
    const criteria=criteriaList(str(n,'criteria',1500));
    check(criteria.length&&criteria.length<=30&&new Set(criteria).size===criteria.length,'「'+title+'」请填写 1 至 30 条不重复的完成标准');
    check(positive(n.hours)&&n.hours<=8760,'「'+title+'」请设置 1 至 8760 小时内提交');
    check([1,2,3].includes(n.priority),'优先级无效');
    check(positive(n.owner)||n.owner===0,'请选择负责人');
    const reviewer=n.reviewer==null||n.reviewer===0||n.reviewer===''?null:n.reviewer;
    check(positive(reviewer)||reviewer===null&&!n.needsReview,'「'+title+'」请选择验收人');
    check(n.owner!==reviewer,'「'+title+'」负责人和验收人不能是同一人');
    const node={id:n.id,title,brief:str(n,'brief'),deliverable:str(n,'deliverable',1500),
      criteria:criteria.join('\n'),materials:str(n,'materials',2000,false),priority:n.priority,
      owner:n.owner,reviewer,hours:n.hours,fileRequired:n.fileRequired===true};
    if(n.x!==undefined||n.y!==undefined){
      for(const key of ['x','y']){
        check(Number.isInteger(n[key])&&Math.abs(n[key])<=50000,'请重新整理任务布局');
        node[key]=n[key];
      }
    }
    return node;
  });
  const edges=input.edges.map(e=>{
    check(isRecord(e)&&graph.has(e.src)&&graph.has(e.dst)&&e.src!==e.dst,'请选择两个不同的任务');
    const out=graph.get(e.src);
    check(!out.has(e.dst),'同一项输入已连接');
    out.add(e.dst);
    return {src:e.src,dst:e.dst,handoff:e.handoff!==false,purpose:str(e,'purpose',300,false)};
  });
  const visiting=new Set(),seen=new Set();
  function visit(id){
    if(seen.has(id))return;
    check(!visiting.has(id),'连线会导致循环等待，请调整输入方向');
    visiting.add(id);
    for(const child of graph.get(id))visit(child);
    visiting.delete(id);
    seen.add(id);
  }
  for(const id of graph.keys())visit(id);
  return {name:str(input,'name',60),schedule:schedule(input.schedule),nodes,edges};
}

function member(s,direct,id){
  return s.get('SELECT id,manager FROM people WHERE active=1 AND id=?'+
    (direct?' AND EXISTS(SELECT 1 FROM wx_directory d WHERE d.person=people.id AND d.status=1)':''),id);
}
function checkRoster(s,me,def){
  requireThat(member(s,me.direct,me.id)?.manager,'派发人已停用或无管理权限，请由管理员重新启用');
  for(const node of def.nodes){
    check(member(s,me.direct,node.owner),'请为「'+node.title+'」指定有效的负责人');
    if(node.reviewer)check(member(s,me.direct,node.reviewer),'请为「'+node.title+'」指定有效的验收人');
  }
}

export function workflowState(s,me){
  requireThat(me.manager);
  const templates=s.all('SELECT * FROM workflows WHERE archived=0 ORDER BY updated DESC,id DESC')
    .map(({definition,archived,...r})=>({...r,...JSON.parse(definition)}));
  const steps=new Map();
  for(const {run,node,task} of s.all('SELECT * FROM workflow_steps')){
    if(!steps.has(run))steps.set(run,new Map());
    steps.get(run).set(node,task);
  }
  const runs=s.all('SELECT id,flow,actor,dispatcher,at,label,slot,snapshot,fault,revision,stopped FROM workflow_runs ORDER BY id DESC')
    .map(({snapshot,...r})=>{
      const def=JSON.parse(snapshot);
      const nodes=def.nodes.map(({id,title,deliverable,owner,reviewer,hours,x,y})=>
        ({id,title,deliverable,owner,reviewer,hours,x,y,task:steps.get(r.id)?.get(id)??null}));
      return {...r,name:def.name,nodes,edges:def.edges};
    });
  return {templates,runs};
}

function withAssignments(def,assignments){
  if(assignments===undefined)return def;
  check(Array.isArray(assignments)&&assignments.length<=def.nodes.length,'请核对本次分工');
  const overrides=new Map(assignments.map(n=>{
    check(isRecord(n)&&positive(n.id),'请核对本次分工');
    return [n.id,n];
  }));
  return definition({...def,nodes:def.nodes.map(n=>{
    const a=overrides.get(n.id);
    return a?{...n,owner:a.owner,reviewer:Object.hasOwn(a,'reviewer')?a.reviewer:n.reviewer,needsReview:a.needsReview}:n;
  })});
}

const stepsFor=(s,id)=>new Map(s.all(`SELECT w.node,w.task,t.status FROM workflow_steps w
  LEFT JOIN live_tasks t ON t.id=w.task WHERE w.run=?`,id).map(r=>[r.node,r]));

// A firing creates just the newly eligible tasks. The primary key also covers
// deleted steps. A missing live predecessor must be restored, never reissued.
function issueReady(s,run,direct,now){
  const def=JSON.parse(run.snapshot),steps=stepsFor(s,run.id);
  const me={id:run.dispatcher,manager:1,direct};
  const ready=def.nodes.filter(n=>!steps.has(n.id)&&def.edges.every(e=>
    e.dst!==n.id||steps.get(e.src)?.status==='done'));
  if(!ready.length)return 0;
  checkRoster(s,me,{nodes:ready});
  const context=['流程 · '+def.name+' / '+run.label,run.note].filter(Boolean).join('\n');
  for(const n of ready){
    const suffix=' · '+run.label;
    const {task}=publish(s,me,{...n,action:'create',reviewer:n.reviewer||null,
      title:n.title.length+suffix.length<=120?n.title+suffix:n.title,
      context},id=>member(s,me.direct,id),()=>{},{workflowDue:wallTime(ms(now)+n.hours*3600000)});
    s.run('INSERT INTO workflow_steps(run,node,task) VALUES(?,?,?)',run.id,n.id,task);
    const dst=s.get('SELECT * FROM live_tasks WHERE id=?',task);
    for(const edge of def.edges.filter(e=>e.dst===n.id&&e.handoff)){
      changeLink(s,me,{action:'link',kind:'before',other:steps.get(edge.src).task,purpose:edge.purpose},dst);
    }
  }
  return ready.length;
}

function dispatch(s,me,row,now,{slot=null,request=null,label,note='',assignments}){
  const def=withAssignments(JSON.parse(row.definition),assignments);
  checkRoster(s,me,def);
  const initial=def.nodes.filter(n=>!def.edges.some(e=>e.dst===n.id)).length;
  const id=s.insert(`INSERT INTO workflow_runs(flow,version,actor,dispatcher,label,note,at,slot,request,snapshot,initial)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`,row.id,row.version,me.id,me.id,label,note,now,slot,request,JSON.stringify(def),initial);
  const count=issueReady(s,s.get('SELECT * FROM workflow_runs WHERE id=?',id),me.direct,now);
  return {id:row.id,run:id,count};
}

// Runs inside the acceptance / restore transaction. A personnel change must
// not undo a valid acceptance. Record the fault for a manager to resolve.
export function advanceWorkflow(s,task,direct=false){
  const run=s.get(`SELECT r.* FROM workflow_runs r JOIN workflow_steps w ON w.run=r.id
    JOIN live_tasks t ON t.id=w.task WHERE w.task=? AND t.status='done' AND r.stopped=0 AND r.fault=''`,task);
  if(!run)return;
  s.db.exec('SAVEPOINT advance_workflow');
  try{
    if(issueReady(s,run,direct,stamp().slice(0,16)))
      s.run('UPDATE workflow_runs SET revision=revision+1 WHERE id=?',run.id);
  }catch(e){
    if(!(e instanceof InputError))throw e;
    s.db.exec('ROLLBACK TO advance_workflow');
    s.run('UPDATE workflow_runs SET fault=?,revision=revision+1 WHERE id=?',e.message,run.id);
  }
  s.db.exec('RELEASE advance_workflow');
}

function manageRun(s,me,p){
  check(positive(p.run),'请选择运行记录');
  const run=s.get('SELECT * FROM workflow_runs WHERE id=?',p.run);
  requireThat(run&&!run.stopped&&run.revision===p.revision,'流程进度已更新，请重新打开',409);
  const steps=stepsFor(s,run.id),def=JSON.parse(run.snapshot);
  const pending=def.nodes.filter(n=>!steps.has(n.id));
  check(pending.length,'本次流程已全部派发');
  if(p.action==='stop'){
    check(p.confirmed===true,'请确认停止本次后续派发');
    s.run("UPDATE workflow_runs SET stopped=1,fault='',revision=revision+1 WHERE id=?",run.id);
    return {stopped:run.id};
  }
  check(run.fault&&Array.isArray(p.assignments)&&p.assignments.every(n=>isRecord(n)&&!steps.has(n.id)),'仅可调整待派发节点');
  const next=withAssignments(def,p.assignments);
  checkRoster(s,me,{nodes:next.nodes.filter(n=>!steps.has(n.id))});
  const snapshot=JSON.stringify(next);
  const count=issueReady(s,{...run,dispatcher:me.id,snapshot},me.direct,stamp().slice(0,16));
  s.run("UPDATE workflow_runs SET dispatcher=?,snapshot=?,fault='',revision=revision+1 WHERE id=?",me.id,snapshot,run.id);
  return {resumed:run.id,count};
}

function wire(s,me,p){
  const src=s.get('SELECT * FROM live_tasks WHERE id=?',+p.src||0);
  const dst=s.get('SELECT * FROM live_tasks WHERE id=?',+p.dst||0);
  requireThat(src&&dst&&src.version===p.srcVersion&&dst.version===p.dstVersion,'任务有更新，请刷新后再连接',409);
  const remove=p.action==='disconnect';
  const kind=p.kind||'related';
  check(remove||['before','related'].includes(kind),'请选择关联方式');
  if(!remove&&kind==='related')check(!s.get("SELECT 1 FROM links WHERE kind='related' AND src=? AND dst=?",dst.id,src.id),'已有这条普通关联');
  return changeLink(s,me,{action:remove?'unlink':'link',kind,other:kind==='part'?dst.id:src.id,
    purpose:p.purpose,needed:p.needed},kind==='part'?src:dst);
}

export function workflowAction(s,me,p){
  requireThat(me.manager&&!me.employeeView&&me.id===p?.asUser,'请切换到管理视角后重试');
  if(['retry','stop'].includes(p.action))return manageRun(s,me,p);
  if(['connect','disconnect'].includes(p.action))return wire(s,me,p);
  check(['save','start','pause','archive'].includes(p.action),'请选择编排操作');
  const start=p.action==='start',now=stamp().slice(0,16);
  if(start){
    check(typeof p.request==='string'&&/^[a-f0-9-]{36}$/i.test(p.request),'请重新确认派发');
    const prior=s.get('SELECT id run,flow id,initial count FROM workflow_runs WHERE actor=? AND request=?',me.id,p.request);
    if(prior)return prior;
  }
  let row;
  if(p.id){
    check(positive(p.id),'请选择流程');
    row=s.get('SELECT * FROM workflows WHERE id=? AND archived=0',p.id);
    requireThat(row&&row.version===p.version,'流程已更新，请重新打开后再操作',409);
  }
  if(['archive','pause'].includes(p.action)){
    check(row,'请选择已保存的流程');
    s.run(`UPDATE workflows SET nextAt=NULL,archived=?,fault='',updated=?,editor=?,version=version+1 WHERE id=?`,
      Number(p.action==='archive'),now,me.id,row.id);
    return {id:row.id};
  }
  if(p.action==='save'||p.definition){
    const def=definition(p.definition);
    const enabled=p.enabled===true;
    if(enabled){
      check(def.schedule.kind!=='manual','请先设置派发周期');
      checkRoster(s,me,def);
    }
    const nextAt=enabled?nextSlot(def.schedule,now):null;
    if(enabled)check(nextAt,'请设置将来的触发时间');
    const values=[JSON.stringify(def),me.id,now,nextAt];
    let id=row?.id;
    if(row)s.run(`UPDATE workflows SET definition=?,editor=?,updated=?,nextAt=?,fault='',version=version+1 WHERE id=?`,...values,id);
    else id=s.insert('INSERT INTO workflows(definition,editor,updated,nextAt) VALUES(?,?,?,?)',...values);
    row=s.get('SELECT * FROM workflows WHERE id=?',id);
  }
  check(row,'请先保存流程');
  if(!start)return {id:row.id,nextAt:row.nextAt};
  return dispatch(s,me,row,now,{request:p.request,label:str(p,'label',48),note:str(p,'note',1600,false),assignments:p.assignments});
}

export function dispatchDue(s,direct=false,now=stamp().slice(0,16)){
  let changed=0;
  const due=s.all('SELECT id FROM workflows WHERE nextAt<=? ORDER BY nextAt,id LIMIT 20',now);
  for(const {id} of due){
    changed+=s.tx(()=>{
      const row=s.get('SELECT * FROM workflows WHERE id=? AND nextAt<=? AND archived=0',id,now);
      if(!row)return 0;
      const {schedule:rule}=JSON.parse(row.definition);
      const next=nextSlot(rule,now);
      const slot=rule.kind==='once'?rule.start:wallTime(ms(next)-rule.days*oneDay);
      const actor={id:row.editor,manager:1,direct};
      // Roll back even a partially materialized run before recording a
      // validation failure. Infrastructure errors roll back the entire tick.
      s.db.exec('SAVEPOINT issue');
      try{
        if(!s.get('SELECT 1 FROM workflow_runs WHERE flow=? AND slot=?',id,slot))
          dispatch(s,actor,row,now,{slot,label:slot.slice(0,10)});
        s.run('UPDATE workflows SET nextAt=?,version=version+? WHERE id=?',next,Number(!next),id);
      }catch(e){
        if(!(e instanceof InputError))throw e;
        s.db.exec('ROLLBACK TO issue');
        s.run('UPDATE workflows SET nextAt=NULL,fault=?,version=version+1 WHERE id=?',e.message,id);
      }
      s.db.exec('RELEASE issue');
      return 1;
    });
  }
  return changed;
}
