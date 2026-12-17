// The desktop manager works in place. Other task lists share the original rows.
const desktopTasks=window.matchMedia('(min-width: 881px)');
function taskTableActive(){
  return page==='tasks'&&S&&me?.manager&&!S.employeeView&&desktopTasks.matches;
}
desktopTasks.addEventListener('change',()=>{
  if(!S||!me.manager||page!=='tasks')return;
  render();
  if(taskTableActive()&&S.more)refresh().catch(e=>notify(e.message));
});
function rememberTaskTable(){
  const list=$('.taskScroll'),field=$('#taskSearch');
  if(!list||!field)return;
  const top=list.scrollTop,focused=document.activeElement===field;
  const start=field.selectionStart,end=field.selectionEnd;
  return ()=>{
    const next=$('#taskSearch');
    if(!next)return;
    $('.taskScroll').scrollTop=top;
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
function taskTable(){
  const {tabs,body}=taskResults();
  return `<section class="card taskPanel" aria-label="任务管理">
    <div class="taskToolbar">
      <div class="boardTabs" id="taskTabs">${tabs}</div>
      <div class="taskFilters">
        <select id="person" aria-label="筛选负责人或协作者"><option value="0">全部成员</option>${peopleOptions(person)}</select>
        ${btn('回收站'+(S.trash?.length?' '+S.trash.length:''),'trash','','ghost','Archive')}
      </div>
    </div>
    <div class="taskScroll">${body}</div></section>`;
}
function taskResults(){
  const q=search.trim().toLowerCase(),byNumber=q.match(/^[#＃](\d+)$/);
  const latest=new Map(),discussion=new Set(),issues=new Map();
  for(const e of S.events){
    if(!latest.has(e.task)&&['progress','material','return','output'].includes(e.kind))latest.set(e.task,e.body);
    if(q&&!byNumber&&e.body?.toLowerCase().includes(q))discussion.add(e.task);
  }
  for(const r of S.requests)if(r.status==='open'&&!issues.has(r.task))issues.set(r.task,r.kind==='extension'?'延期申请':'待协助');
  const names=new Map(S.people.map(p=>[p.id,fullName(p)])),goals=new Map(S.goals.map(g=>[g.id,g.name]));
  const found=S.tasks.filter(t=>{
    if(person&&t.owner!==person&&!t.helpers.includes(person))return false;
    if(byNumber)return t.id===+byNumber[1];
    return !q||String(t.id)===q||discussion.has(t.id)||[t.title,t.brief,t.deliverable,t.criteria,t.materials,t.context,t.scope,t.limits,
      names.get(t.owner),names.get(t.reviewer),...t.helpers.map(id=>names.get(id)),...t.goals.map(id=>goals.get(id))]
      .join(' ').toLowerCase().includes(q);
  });
  const tabs=Object.entries(taskFilters()).map(([key,label])=>{
    const count=found.filter(t=>taskInTab(t,key)).length;
    return `<button type="button" data-a="tab" data-id="${key}" class="${key===tab?'current':''}" aria-pressed="${key===tab}">${label}<small>${count}</small></button>`;
  }).join('');
  const list=found.filter(t=>taskInTab(t,tab));
  const filtered=q||person||tab!=='all';
  const body=list.length?`<table class="taskTable" aria-label="全部任务">
    <thead><tr><th scope="col">任务名称与进展</th><th class="taskOwner" scope="col">负责人</th>
      <th class="taskReviewer" scope="col">验收人</th><th class="taskPriority" scope="col">优先级</th>
      <th class="taskDeadline" scope="col">提交截止</th><th class="taskStatus" scope="col">状态</th>
      <th class="taskActions" scope="col">操作</th></tr></thead>
    <tbody>${list.map(t=>taskTableRow(t,latest.get(t.id)||t.brief,issues.get(t.id))).join('')}</tbody>
  </table>`:empty(filtered?'没有匹配的任务':'暂无任务，点击右上角「新建任务」开始派发','ListChecks',
    filtered?btn('清除筛选','clearTaskFilters','','outline'):'');
  return {tabs,body:body+more()};
}
function taskTableRow(t,progress,issue){
  const id=t.id,overdue=late(t);
  const priority=['','紧急','常规','较低'][t.priority];
  const reviewLate=t.status==='review'&&t.reviewDue&&t.reviewDue<S.now.slice(0,16);
  const due=t.due.startsWith(date())?'今天 '+t.due.slice(11,16):t.due.slice(0,4)===date().slice(0,4)?short(t.due):t.due.replace('T',' ');
  return `<tr data-task="${id}">
    <td><button type="button" class="taskSubject" data-a="task" data-id="${id}" title="${esc(t.title)}">
      <b>${esc(t.title)}</b><small>#${id}　${issue?'<span class="warning">'+issue+' · </span>':''}${esc(progress)}</small>
    </button></td>
    <td><div class="taskPerson" title="${esc(fullName(personOf(t.owner)))}">${avatar(t.owner)}<span>${nameOf(t.owner)}</span></div></td>
    <td class="taskReviewer" title="${esc(fullName(personOf(t.reviewer)))}">${t.pendingReviewer?'<span class="warning">待交接</span>':t.mode==='unconfirmed'?'待指定':t.mode==='self'?'自验':nameOf(t.reviewer)}</td>
    <td class="taskPriority">${t.priority===1?'<span class="urgentMark">'+ic('Flag')+priority+'</span>':priority}</td>
    <td class="taskDeadline ${overdue?'urgent':''}" title="${esc(t.due.replace('T',' '))}">${esc(due)}
      ${overdue?'<small>已逾期</small>':reviewLate?'<small class="urgent">验收逾期</small>':t.finished?'<small>'+when(t.finished)+' 完成</small>':''}</td>
    <td>${status(t)}</td>
    <td><div class="taskActions" role="group" aria-label="${esc(t.title)}">
      ${btn('查看','task',id,'ghost')}${btn('编辑','edit',id,'ghost')}${btn('删除','deleteTask',id,'removeTask')}
    </div></td></tr>`;
}
function updateTaskTable(){
  const {tabs,body}=taskResults();
  $('#taskTabs').innerHTML=tabs;
  const container=$('.taskScroll');
  container.innerHTML=body;
  container.scrollTop=0;
}
document.addEventListener('input',e=>{
  if(e.target.id==='taskSearch'){
    search=e.target.value;
    updateTaskTable();
  }
  if(e.target.id==='trashSearch')$('#trashRows').innerHTML=trashRows(e.target.value);
});
function tableEditor(t=null){
  const basic=t&&(!open(t)||t.pendingReviewer||t.mode==='self'&&t.creator!==me.id);
  if(basic){
    const note=t.pendingReviewer?'原验收人待交接。可先修改基本信息，交接请由发布人进入任务详情处理。':
      open(t)?'自验约定由发布人管理。':'原交付内容、负责人和验收记录保持不变。';
    form('editBasics','编辑任务 · #'+t.id,
      `<div class="taskNote">${status(t)}<p>${note}</p></div>`+
      input('任务名称','title',t.title)+area('任务目标','brief',t.brief)+sel('优先级','priority',priorityOptions(t.priority)),
      {version:t.version},'保存变更');
  }else{
    compose(t,null,null,true);
    dialog.classList.add('tableEditor');
  }
  const f=dialog.querySelector('form');
  if(t)f.meta.task=t.id;
  f.returnToList=!cur;
  f.elements.title.maxLength=120;
  f.elements.title.focus({preventScroll:true});
}
function confirmTaskDelete(id){
  const t=task(id);
  if(!taskTableActive()||!t)return;
  const links=S.links.filter(l=>l.src===id||l.dst===id);
  const uses=S.adoptions.filter(a=>eventOf(a.output)?.task===id);
  const paused=children(t).filter(c=>open(c)&&c.mode==='self'&&c.parents.length===1);
  const notes=[
    links.length&&'与其他任务的 '+links.length+' 条关联将暂停，关联任务不会被删除。',
    links.some(l=>l.src===id&&l.kind!=='related'&&open(task(l.dst)))&&'删除期间，后续任务可跳过这项前置条件提交。',
    paused.length&&paused.length+' 项子任务将暂停自验，直至恢复上级或调整验收方式。',
    uses.length&&uses.length+' 项任务已采用这里的成果，恢复前无法打开原件。',
    pending(id).length&&pending(id).length+' 条待处理申请也将暂停。'
  ].filter(Boolean);
  form('delete','删除任务',
    `<div class="taskNote">${status(t)}<p>#${id} · ${nameOf(t.owner)} 负责</p></div><b>${esc(t.title)}</b>
      <p>这项任务将从团队列表、待办和统计中移除。管理员可从回收站恢复，原进度、附件和验收记录都会保留。</p>
      ${notes.length?'<div class="warnbox">'+notes.map(n=>'<p>'+n+'</p>').join('')+'</div>':''}`,
    {task:id,version:t.version,confirmed:true},'确认删除');
  dialog.querySelector('form').returnToList=true;
  dialog.querySelector('.footer .outline').focus();
}
function trashRows(word=''){
  const q=word.trim().toLowerCase().replace(/^＃/,'#');
  const list=S.trash.filter(t=>/^#\d+$/.test(q)?t.id===+q.slice(1):
    [t.id,t.title,fullName(personOf(t.owner)),fullName(personOf(t.actor))].join(' ').toLowerCase().includes(q));
  return list.map(t=>`<article class="trashRow">
    <div class="grow"><b>${esc(t.title)}</b>
      <p>#${t.id} · ${nameOf(t.owner)} 负责 · ${stages[t.status]}</p>
      <small>${nameOf(t.actor)} 于 ${esc(t.deletedAt.slice(0,16).replace('T',' '))} 删除</small>
    </div>${btn('恢复','restoreTask',t.id,'outline','RefreshCcw')}</article>`).join('')||
    empty(S.trash.length?'没有匹配的任务':'回收站是空的','Archive');
}
function openTrash(id){
  if(!me.manager)return;
  const query=id?'#'+id:'';
  pop('回收站 · '+S.trash.length,
    (S.trash.length?'<input type="search" id="trashSearch" value="'+esc(query)+'" placeholder="搜索任务、编号或成员" aria-label="搜索回收站">':'')+
    '<div id="trashRows">'+trashRows(query)+'</div>');
  dialog.classList.add('trashDialog');
}
async function restoreTask(id){
  const t=S.trash?.find(t=>t.id===id);
  if(!me.manager||!t)return;
  saving=true;
  try{
    const r=await request('action',{action:'restore',task:id,version:t.version});
    if(!r)return;
    close();await refresh();
    if(taskTableActive())tableSaved(r,'restore');
    else notify('任务已恢复');
  }catch(e){
    if(e.status===409){close();await refresh();return notify('回收站已更新，请重新查看')}
    throw e;
  }finally{saving=false}
}
function tableSaved(r,action){
  if(r.deleted)return notify('任务 #'+r.deleted+' 已移入回收站');
  const id=r.restored||r.task,row=$('.taskTable tr[data-task="'+id+'"]');
  const message=action==='create'?'已发布':r.restored?'已恢复':'已保存';
  if(row){
    row.scrollIntoView({block:'nearest'});
    row.classList.add('taskSaved');
  }
  notify('任务 #'+id+' '+message+(row?'':'，当前筛选下不可见'));
}
