// One filter and search pipeline for both layouts. Privileged actions check the account.
const desktopTasks=window.matchMedia('(min-width: 881px)');
let taskStage='doing',taskRange='',taskFocus=null,person=0,search='',filtersOpen=false,arranging=false;
function resetTaskFilters({range='',member=0,stage='doing',focus=null}={}){
  taskRange=range;person=member;search='';taskStage=stage;taskFocus=focus;filtersOpen=false;arranging=false;
}
function hasTaskList(){return page==='home'||page==='tasks'}
function taskTableActive(){return hasTaskList()&&S&&desktopTasks.matches}
function canManageTable(){return page==='tasks'&&taskTableActive()&&me.manager}
function profileTasksButton(id){
  return me.manager||id===me.id?btn('查看任务','filter',id,'outline'):'';
}
desktopTasks.addEventListener('change',()=>{
  if(!S)return;
  arranging=false;
  if(hasTaskList())render();
});
function rememberTaskTable(){
  const list=$('.taskScroll'),field=$('#taskSearch');
  if(!list||!field)return;
  const top=list.scrollTop,focused=document.activeElement===field,home=!!list.closest('.personal');
  const currentScope=$('#taskScope')?.value??'',stage=$('#taskTabs .current')?.dataset.id;
  const start=field.selectionStart,end=field.selectionEnd;
  return ()=>{
    const next=$('#taskSearch');
    if(!next||home!==(page==='home'))return;
    if(currentScope===taskRange&&stage===taskStage)$('.taskScroll').scrollTop=top;
    if(focused){
      next.focus({preventScroll:true});
      next.setSelectionRange(start,end);
    }
  };
}
function taskSearchBox(){
  return `<label class="taskSearch">${ic('Search')}<input type="search" id="taskSearch" value="${esc(search)}"
    placeholder="任务、编号、成员、讨论" aria-label="搜索任务、编号、成员或讨论"><kbd>/</kbd></label>`;
}
function taskScope(){
  if(page==='home'){
    // The review shortcut can include tasks we neither own nor help with.
    const includes=t=>taskFocus&&t.status===taskStage?taskFocus.matches(t):mine(t);
    return {includes,controls:'',byRole:!taskFocus};
  }
  const groups=S.taskDepartments||[],initial=me.manager?'company':'mine';
  const group=groups.find(d=>d.key===taskRange);
  const ranges={owned:'我负责的',reviewer:'我验收的',assigned:'我负责或协作',sent:'我派出的',mine:'与我相关',company:'全公司'};
  if(!group&&!Object.hasOwn(ranges,taskRange))taskRange=initial;
  const ids=group&&new Set(group.members);
  const byPerson=me.manager&&(taskRange==='company'||!!group);
  const roster=S.direct?new Set(S.directory.map(r=>r.id)):null;
  const members=byPerson?S.people.filter(p=>(roster?roster.has(p.id):p.active)&&(!ids||ids.has(p.id))):[];
  if(!members.some(p=>p.id===person))person=0;
  const involved=(t,id)=>t.owner===id||t.helpers.includes(id)||t.creator===id||reviewerOf(t)===id;
  const includes=t=>{
    if(t.status===taskStage&&taskFocus&&!taskFocus.matches(t))return false;
    if(taskRange==='owned')return t.owner===me.id;
    if(taskRange==='reviewer')return reviewerOf(t)===me.id&&t.owner!==me.id;
    if(taskRange==='assigned')return mine(t);
    if(taskRange==='sent')return t.creator===me.id&&t.owner!==me.id;
    if(taskRange==='mine')return involved(t,me.id);
    if(ids&&!ids.has(t.owner)&&!t.helpers.some(id=>ids.has(id)))return false;
    return !person||involved(t,person);
  };
  const departmentOptions=(items,title)=>items.length?'<optgroup label="'+title+'">'+
    items.map(d=>option(d.key,d.name,taskRange)).join('')+'</optgroup>':'';
  const controls=`<div class="taskFilters">
    <select id="taskScope" aria-label="任务范围">${Object.entries(ranges).map(([key,label])=>option(key,label,taskRange)).join('')}
      <optgroup label="个人安排"><option value="today">今日推进</option><option value="later">后续安排</option></optgroup>
      ${departmentOptions(groups.filter(d=>d.mine),'所属部门')}${departmentOptions(groups.filter(d=>!d.mine),'其他部门')}</select>
    ${byPerson?`<select id="person" aria-label="选择员工">${option(0,'全部员工',person)}${members.map(p=>
      option(p.id,fullName(p)+(p.id===me.id?'（我）':'')+(S.direct?' · #'+p.id:' · '+p.team),person)).join('')}</select>`:''}
  </div>`;
  const label=group?.name||ranges[taskRange];
  return {includes,controls,filtered:taskRange!==initial||!!person,label};
}
document.addEventListener('change',e=>{
  if(!S||!hasTaskList())return;
  if(e.target.id==='taskScope'){
    taskRange=e.target.value;person=0;taskFocus=null;arranging=false;
    if(taskRange==='reviewer')taskStage='review';
    if(taskRange==='today'||taskRange==='later'){
      taskStage='doing';taskFocus=planFocus(taskRange);taskRange='assigned';
    }
    if(taskTableActive())$('.taskScroll').scrollTop=0;
    render();
  }else if(e.target.id==='person'&&me.manager){
    person=+e.target.value;
    taskTableActive()?updateTaskTable():render();
  }
});
function planFocus(key){
  const today=key==='today';
  return {label:today?'今日推进':'后续安排',today,matches(t){
    const day=planOf(t.id).day;
    const underway=day?day<=date():S.events.some(e=>e.task===t.id&&['progress','return'].includes(e.kind));
    return (t.due.slice(0,10)<=date()||underway)===today;
  }};
}
function todayOrder(a,b){return (planOf(a.id).position??1e6)-(planOf(b.id).position??1e6)}
function taskList(){
  const scope=taskScope(),{tabs,body,count}=taskResults(scope);
  const personal=page==='home',name=personal?'我的任务':'全部任务';
  const extraClass=personal?' personal':'';
  const schedules=personal?'':scheduleButton();
  const statuses=`<div id="taskTabs" class="boardTabs" role="group" aria-label="任务状态">${tabs}</div>`;
  const focus=taskFocus?`<button type="button" class="btn outline taskQuery" data-a="clearTaskFocus"
    aria-label="清除筛选 · ${esc(taskFocus.label)}">${ic('X')}${esc(taskFocus.label)}</button>`:'';
  if(!taskTableActive()){
    const selected=[filtersOpen?'':scope.label,!filtersOpen&&person?fullName(personOf(person)):'',
      count+' 项任务'].filter(Boolean).join(' · ');
    const reset=scope.filtered||taskFocus||search?btn('重置','resetList','','ghost'):'';
    const filters=personal?'':`
        <div class="filterSummary"><span>${esc(selected)}</span>${reset}${schedules}
          <button type="button" class="btn ghost openFilters" data-a="toggleFilters" aria-controls="moreFilters"
            aria-expanded="${filtersOpen}">${filtersOpen?'收起':'筛选'}${ic('ChevronRight')}</button>
        </div>
        <div id="moreFilters" ${filtersOpen?'':'hidden'}>${scope.controls}</div>`;
    return `<section class="card taskList${extraClass}" aria-label="${name}">
      <div class="taskListToolbar">${statuses}${filters}
        ${focus}${search?btn('清除搜索 · '+search,'clearTaskSearch','','outline taskQuery','X'):''}
      </div>${body}</section>`;
  }
  const sort=taskFocus?.today?btn(arranging?'完成排序':'调整顺序','arrange','','ghost',arranging?'Check':'ChevronsUpDown')
    .replace('<button ',search.trim()?'<button hidden ':'<button '):'';
  return `<section class="card taskPanel${extraClass}" aria-label="${name}">
    <div class="taskToolbar">${personal?'<h2>我的任务</h2>':''}${statuses}${schedules}${focus}${sort}${scope.controls}</div>
    <div class="taskScroll">${body}</div></section>`;
}
function taskResults(scope=taskScope()){
  const q=search.trim().toLowerCase(),byNumber=q.match(/^[#＃](\d+)$/);
  const latest=new Map(),discussion=new Set();
  for(const e of S.events){
    if(!latest.has(e.task)&&['progress','material','return','output'].includes(e.kind))latest.set(e.task,e.body);
    if(q&&!byNumber&&e.body?.toLowerCase().includes(q))discussion.add(e.task);
  }
  const names=new Map(S.people.map(p=>[p.id,fullName(p)])),goals=new Map(S.goals.map(g=>[g.id,g.name]));
  const found=S.tasks.filter(t=>{
    if(!scope.includes(t))return false;
    if(byNumber)return t.id===+byNumber[1];
    return !q||String(t.id)===q||discussion.has(t.id)||[t.title,t.brief,t.deliverable,t.criteria,t.materials,t.context,t.scope,t.limits,
      names.get(t.owner),names.get(t.reviewer),names.get(t.creator),...t.helpers.map(id=>names.get(id)),...t.goals.map(id=>goals.get(id))]
      .join(' ').toLowerCase().includes(q);
  });
  const groups={doing:[],review:[],done:[]};
  for(const t of found){
    if(!Object.hasOwn(groups,t.status))continue;
    groups[t.status].push(t);
  }
  if(me.manager)groups.discarded=discardedTasks(scope);
  const tabs=Object.entries(groups).map(([key,items])=>
    `<button type="button" data-a="tab" data-id="${key}" class="${key===taskStage?'current':''}" aria-pressed="${key===taskStage}">${stages[key]}<small>${items.length}</small></button>`
  ).join('');
  const list=groups[taskStage];
  const discarded=taskStage==='discarded',table=taskTableActive()&&!discarded;
  if(!scope.byRole&&discarded)return {tabs,count:list.length,body:discardedRows(list,scope.filtered)};
  const filtered=q||scope.filtered||taskFocus;
  if(!list.length&&!scope.byRole)return {tabs,count:0,body:empty(filtered?'没有匹配的任务':'暂无'+stages[taskStage]+'的任务','ListChecks',
    filtered?btn('清除筛选','clearTaskFilters','','outline'):'')+more()};
  if(table&&taskFocus?.today)list.sort(todayOrder);
  const renderRows=items=>{
    if(!items.length)return '';
    if(discarded)return discardedRows(items);
    if(!table)return rows(items,{actions:true});
    return items.map((t,i)=>taskTableRow(t,latest.get(t.id)||t.brief,i,items.length)).join('');
  };
  let body;
  if(scope.byRole){
    const owned=[],helping=[];
    for(const t of list)(t.owner===me.id?owned:helping).push(t);
    const section=(label,icon,items)=>{
      const hint=items.length?'':'<span>'+(q?'无匹配任务':'暂无任务')+'</span>';
      const heading=`<h3>${ic(icon)}${label}<small>${items.length} 项</small>${hint}</h3>`;
      return table?
        `<tbody class="taskGroup" aria-label="${label}"><tr><th scope="rowgroup">${heading}</th></tr>${renderRows(items)}</tbody>`:
        `<section class="taskGroup" aria-label="${label}">${heading}${renderRows(items)}</section>`;
    };
    body=section('我负责的任务','UserRound',owned)+section('需要我协作的任务','Users',helping);
  }else{
    body=table?'<tbody>'+renderRows(list)+'</tbody>':renderRows(list);
  }
  if(table)body=`<table class="taskTable" aria-label="${page==='home'?'我的任务':'全部任务'}">
    <thead><tr><th scope="col">任务名称与进展</th><th class="taskOwner" scope="col">负责人</th>
      <th class="taskReviewer" scope="col">验收人</th><th class="taskPriority" scope="col">优先级</th>
      <th class="taskDeadline" scope="col">提交截止</th><th class="taskStatus" scope="col">状态</th>
      <th class="taskActions" scope="col">操作</th></tr></thead>
    ${body}</table>`;
  return {tabs,count:list.length,body:body+(discarded?'':more())};
}
function taskManageButtons(t){
  return (t.canEdit?btn('编辑','edit',t.id,'ghost'):'')+(t.canDelete?btn('删除','deleteTask',t.id,'removeTask'):'');
}
function taskTableRow(t,progress,index,count){
  const id=t.id;
  const priority=['','紧急','常规','较低'][t.priority];
  const next=taskNext(t);
  if(progress===t.title)progress='';
  const quick=quickButtons(t);
  const main=quick||btn(canReview(t)?'处理验收':t.creator===me.id&&open(t)?'跟进':'查看','task',id,'ghost');
  const manage=taskManageButtons(t);
  const move=taskFocus?.today&&arranging&&!search.trim()?
    (index?ico('上移','up','ArrowUp',id):'')+(index+1<count?ico('下移','down','ArrowDown',id):''):'';
  return `<tr data-task="${id}">
    <td><button type="button" class="taskSubject" data-a="task" data-id="${id}" title="${esc(t.title)}">
      <b>${t.visibility?ic('Lock','taskLock'):''}${esc(t.title)}</b><small>#${id}　${t.slot?short(t.slot)+' 定时创建 · ':''}${next?'<span class="nextLine">'+next+(progress?' · ':'')+'</span>':''}${esc(progress)}</small>
    </button></td>
    <td><div class="taskPerson" title="${esc(fullName(personOf(t.owner)))}">${avatar(t.owner)}<span>${nameOf(t.owner)}</span></div></td>
    <td class="taskReviewer" title="${t.mode==='none'?'无需验收':esc(fullName(personOf(t.reviewer)))}">${t.mode==='none'?'无需验收':t.pendingReviewer?'<span class="warning">待交接</span>':t.mode==='unconfirmed'?'待指定':t.mode==='self'?'自验':nameOf(t.reviewer)}</td>
    <td class="taskPriority">${t.priority===1?'<span class="urgentMark">'+ic('Flag')+priority+'</span>':priority}</td>
    <td class="taskDeadline" title="${esc(deadlines.day(t.due))}">${esc(dueDateLabel(t.due))}</td>
    <td class="taskStatus">${status(t)}${t.finished?'<small>'+when(t.finished)+' 完成</small>':''}</td>
    <td><div class="taskActions" role="group" aria-label="${esc(t.title)}">
      ${move||main+(manage?'<div class="manageActions">'+manage+'</div>':'')}
    </div></td></tr>`;
}
function updateTaskTable(){
  const {tabs,body}=taskResults();
  $('#taskTabs').innerHTML=tabs;
  const sort=$('.taskToolbar [data-a=arrange]');
  if(sort)sort.hidden=!!search.trim();
  const container=$('.taskScroll');
  container.innerHTML=body;
  container.scrollTop=0;
}
document.addEventListener('input',e=>{
  if(e.target.id==='taskSearch'){
    search=e.target.value;
    updateTaskTable();
  }
});
function editBasicsOnly(t){
  return t&&(!open(t)||t.pendingReviewer);
}
function tableEditor(t=null){
  if(editBasicsOnly(t)){
    const note=t.pendingReviewer?'原验收人待交接。':'原交付和验收记录保留。';
    const reviewer=canHandoffReviewer(t)?btn('更换验收人','handoffReviewer',t.id,'outline','Pencil'):'';
    form('editBasics','编辑任务 · #'+t.id,
      `<div class="taskNote">${status(t)}${reviewer}${note?'<p>'+note+'</p>':''}</div>`+
      input('任务名称','title',t.title)+area('任务目标','brief',t.brief)+priorityField(t.priority)+audienceFields(t.visibility),
      {version:t.version},'保存变更');
  }else{
    compose(t,null,null,desktopTasks.matches);
    if(desktopTasks.matches)dialog.classList.add('tableEditor');
  }
  const f=dialog.querySelector('form');
  if(t)f.meta.task=t.id;
  if(t?.mode==='self'&&editBasicsOnly(t)){
    f.elements.priority.disabled=true;
    f.meta.priority=t.priority;
  }
  f.returnToList=!cur;
  f.elements.title.maxLength=120;
  f.elements.title.focus({preventScroll:true});
}
function confirmTaskDelete(id){
  const t=task(id);
  if(!t?.canDelete)return;
  const links=S.links.filter(l=>l.src===id||l.dst===id);
  const uses=S.adoptions.filter(a=>eventOf(a.output)?.task===id);
  const paused=children(t).filter(c=>open(c)&&c.mode==='self'&&c.parents.length===1);
  const notes=[
    t.slot&&'仅删除这一项，不影响其他负责人或之后的定时创建。',
    links.length&&'与其他任务的 '+links.length+' 条关联将暂停，关联任务不会被删除。',
    links.some(l=>l.src===id&&l.kind!=='related'&&open(task(l.dst)))&&'任务废弃期间，后续任务可跳过这项前置条件提交。',
    paused.length&&paused.length+' 项子任务将暂停自验，直至恢复上级或调整验收方式。',
    uses.length&&uses.length+' 项任务已采用这里的成果，恢复前无法打开原件。'
  ].filter(Boolean);
  form('delete','删除任务',
    `<div class="taskNote">${status(t)}<p>#${id} · ${nameOf(t.owner)} 负责</p></div><b>${esc(t.title)}</b>
      <p>删除后，这项任务将从所有人的任务列表和统计中移除。进展、附件和验收记录都会保留，管理员可在「已废弃」中恢复到「${stages[t.status]}」。</p>
      ${notes.length?'<div class="warnbox">'+notes.map(n=>'<p>'+n+'</p>').join('')+'</div>':''}`,
    {task:id,version:t.version,confirmed:true},'确认删除');
  dialog.querySelector('form').returnToList=true;
  dialog.querySelector('.footer .outline').focus();
}
function discardedTasks(scope){
  const q=search.trim().toLowerCase().replace(/^＃/,'#');
  return (S.trash||[]).filter(t=>{
    if(!scope.includes(t))return false;
    if(/^#\d+$/.test(q))return t.id===+q.slice(1);
    return !q||[t.id,t.title,...[t.owner,t.actor,...t.helpers].map(id=>fullName(personOf(id)))].join(' ').toLowerCase().includes(q);
  });
}
function discardedRows(list,filtered){
  if(!list.length)return empty(S.trash?.length?'没有匹配的已废弃任务':'暂无已废弃任务','Archive',
    search||filtered?btn('清除筛选','clearTaskFilters','','outline'):'');
  return list.map(t=>`<article class="discardedRow" data-task="${t.id}">
    <div class="grow"><b>${esc(t.title)}</b>
      <p>#${t.id} · ${nameOf(t.owner)} 负责 · 废弃前为${stages[t.previousStatus]}</p>
      <small>${nameOf(t.actor)} 于 ${esc(t.deletedAt.slice(0,16).replace('T',' '))} 废弃</small>
    </div>${status(t)}${btn('恢复','restoreTask',t.id,'outline','RefreshCcw')}</article>`).join('');
}
async function restoreTask(id){
  const t=S.trash?.find(t=>t.id===id);
  if(!me.manager||!t)return;
  saving=true;
  try{
    const r=await request('action',{action:'restore',task:id,version:t.version});
    if(!r)return;
    close();await refresh();
    notify('任务 #'+id+' 已恢复到「'+stages[t.previousStatus]+'」');
  }catch(e){
    if(e.status===409){close();await refresh();return notify('任务已更新，请重新查看')}
    throw e;
  }finally{saving=false}
}
function tableSaved(r,action){
  if(r.deleted)return notify('任务 #'+r.deleted+' 已移入「已废弃」');
  const id=r.task,row=$('.taskTable tr[data-task="'+id+'"],.taskList .row[data-task="'+id+'"]');
  const message=action==='create'?'已发布':'已保存';
  if(row){
    row.scrollIntoView({block:'nearest'});
    row.classList.add('taskSaved');
  }
  notify('任务 #'+id+' '+message+(row?'':'，当前筛选下不可见'));
}
