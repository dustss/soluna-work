// Personal views are projections of the same tasks and receipts as the team views.
let boardTab='today',arranging=false;
function celebrate(){
  notify('任务完成！成果已归档。');
  const el=$('#toast');
  el.classList.add('celebrate');
  el.prepend(Object.assign(document.createElement('span'),{textContent:'✦　'}));
  setTimeout(()=>el.classList.remove('celebrate'),3100);
}
function resetBoard(){boardTab='today';arranging=false;resetHomeTalk();issuePage.reset()}
function demoGate(){
  const role=(id,name,label,hint)=>`<button type="button" class="demoRole" data-a="demo" data-id="${id}">
    <span class="demoIcon">${ic(id==='lin'?'Compass':'BriefcaseBusiness')}</span>
    <span><b>${name} · ${label}</b><small>${hint}</small></span>${ic('ArrowRight')}</button>`;
  return `<span class="localTag">本机演示</span><h1>欢迎来到任务驿站</h1><p>选择一个演示账号，体验任务协作。</p>
    ${role('lin','林晓','员工','排今天的工作、更新进展、提交成果')}
    ${role('chen','陈川','主管','发布任务、调配资源、验收交付')}
    <details class="others"><summary>其他协作同事</summary><div class="wrap">${[['zhou','周宁 · 仓库'],['xu','许言 · 销售'],['he','何望 · 设计'],['tang','唐青 · 品质']].map(([id,l])=>btn(l,'demo',id,'outline')).join('')}</div></details>
    <p class="fine">本机样例数据独立保存，请勿录入真实客户资料。</p>`;
}
function stationShell(views){
  const pending=issuePage.pending();
  const unread=alerts().filter(e=>e.id>S.last).length+pending;
  const links=[
    ['home','House','我的驿站'],['tasks','ListChecks','全部任务'],['issues','Headphones','售后问题单',pending],['goals','Target','经营目标'],
    ['outputs','FolderOpen',S.draftEnabled?'成果与知识':'成果库'],['team','Users','团队成员',S.applications?.length],
    ['hrm','UserRound','HRM'],
    ...(me.manager?[['minutes','NotebookPen','会议事项']]:[])
  ];
  const taskViews=me.manager?{tasks:'任务列表',gantt:'甘特图',workflows:'任务编排'}:{};
  const knowledge=page==='knowledge'&&S.draftEnabled;
  if(!views[page]||!links.some(n=>n[0]===page)&&!taskViews[page]&&!knowledge)page='home';
  const selected=taskViews[page]?'tasks':page;
  const pageTitle=knowledge?'团队知识库':links.find(n=>n[0]===selected)[2];
  const link=([p,i,l,count])=>`<button type="button" data-a="nav" aria-label="${l}" data-id="${p}" ${selected===p?'class="active" aria-current="page"':''}>${ic(i)}<span>${l}</span>${count?'<em>'+count+'</em>':''}</button>`;
  const viewsMenu=taskViews[page]?`<div class="viewSwitch" role="group" aria-label="任务视图">${Object.entries(taskViews).map(([id,label])=>
    `<button type="button" data-a="taskView" data-id="${id}" aria-pressed="${id===page}">${label}</button>`).join('')}</div>`:'';
  const create=['home','tasks','workflows','gantt'].includes(page)?
    btn('新建任务','create','','primary','Plus').replace('>新建任务','><span>新建</span><span class="createSuffix">任务</span>').replace('<button ','<button aria-label="新建任务" '):'';
  document.title=(taskViews[page]&&page!=='tasks'?taskViews[page]:pageTitle)+' · 任务驿站';
  app.innerHTML=`<div class="shell"><aside>${logo}
    <nav class="stationActions" aria-label="主导航">${links.map(link).join('')}</nav>
    ${S.draftEnabled?btn('工作对话','talkHub','','talkNav','MessagesSquare').replace('<button ','<button aria-label="工作对话" '):''}
    <div class="railbottom">
    <button class="profile" data-a="profile" data-id="${me.id}">${avatar(me.id)}<span>${nameOf(me.id)}<small>${S.direct?'站内 #'+me.id:esc(me.team)} · ${me.manager?'管理员':'成员'}</small></span>${ic('ChevronsUpDown')}</button></div></aside>
    <div class="main"><header>${ico('菜单','menu','Menu')}<b>${pageTitle}</b>${viewsMenu}
      ${S.demo?btn('本机演示','demoRoles','','localTag'):''}<div class="grow"></div>
      ${page==='outputs'?'':taskTableActive()?taskSearchBox():'<button type="button" class="quickSearch" aria-label="搜索任务和成果" data-a="search">'+ic('Search')+'<span>搜索任务、成果</span><kbd>/</kbd></button>'}
      ${create}
      <div class="notice">${ico('工作消息','inbox','Bell')}${unread?'<i></i>':''}</div>
      <button type="button" aria-label="${S.direct?'企业微信资料':'个人说明书'}" class="mepic" data-a="profile" data-id="${me.id}">${avatar(me.id)}</button></header>
      <main class="body">${views[page]()}</main></div></div>`;
}
function eventOf(id){return S.events.find(e=>e.id===id)}
function finalized(e){return e?.kind==='output'&&S.events.some(a=>a.source===e.id&&a.task===e.task&&['accept','complete'].includes(a.kind))}
function planOf(id){return S.plans.find(p=>p.task===id)||{}}
function reviewerOf(t){return t.mode==='publisher'?t.creator:t.reviewer}
function canReview(t){return t.status==='review'&&reviewerOf(t)===me.id&&t.owner!==me.id}
function canHandoffReviewer(t){
  if(t?.status==='review')return me.manager||t.creator===me.id&&t.owner===me.id&&!t.visibility;
  return open(t)&&t.pendingReviewer&&S.direct&&me.manager;
}
function materialFrom(id){return S.adoptions.filter(a=>a.task===id)}
function neededBy(t){return S.links.filter(l=>l.src===t.id&&l.kind==='before'&&open(task(l.dst))&&!adopted(l))}
function adopted(l){return materialFrom(l.dst).some(a=>eventOf(a.output)?.task===l.src)}
function waiting(t){return S.links.filter(l=>l.dst===t.id&&l.kind==='before'&&!adopted(l))}
function children(t){return S.tasks.filter(z=>z.parents.includes(t.id))}
function blockers(t){
  return [...(t.restrictedInput?['有受限的前置任务待处理，请联系管理员核对']:[]),
    ...(open(t)&&t.mode==='self'&&!t.parents.length&&!t.hiddenParent?['自验需要有效的上级任务，请联系发布人核对关联或验收方式']:[]),
    ...children(t).filter(z=>z.status!=='done').map(z=>'待完成「'+z.title+'」'),
    ...waiting(t).map(l=>(task(l.src).status==='done'?'待采用':'等候')+'「'+task(l.src).title+'」')];
}
function board(){
  const byId=new Map(S.tasks.map(t=>[t.id,t]));
  // Carry over the tasks from the five events the collaboration panel showed.
  const recentTasks=new Set(S.events.filter(e=>{
    const t=byId.get(e.task);
    return t&&e.actor!==me.id&&(me.manager||mine(t)||e.target===me.id);
  }).slice(0,5).map(e=>e.task));
  const tasks=S.tasks.filter(t=>mine(t)||recentTasks.has(t.id));
  const groups={today:[],later:[],checking:[],done:[]};
  // Starting every task in doing must not move all future work to today's plan.
  const underway=new Set(S.events.filter(e=>e.kind==='progress'||e.kind==='return').map(e=>e.task));
  for(const t of tasks){
    const d=planOf(t.id).day;
    const bucket=t.status==='done'?'done':t.status==='review'?'checking':
      (t.due.slice(0,10)<=date()||(d?d<=date():underway.has(t.id)))?'today':'later';
    if(bucket!=='checking'||mine(t)&&!canReview(t))groups[bucket].push(t);
  }
  // On mobile keep the same priority, deadline and ID order as 全部任务 (work.mjs).
  if(!desktopTasks.matches)return groups;
  groups.today.sort((a,b)=>Number(mine(b))-Number(mine(a))||
    (planOf(a.id).position??1e6)-(planOf(b.id).position??1e6));
  groups.later.sort((a,b)=>(planOf(a.id).day||'9999').localeCompare(planOf(b.id).day||'9999'));
  groups.done.sort((a,b)=>b.finished.localeCompare(a.finished));
  return groups;
}
function personalRows(list){
  if(!list.length)return empty(({today:'今天的安排已清空。可以看看后续任务。',later:'没有待安排的工作',checking:'暂时没有待验收的成果',done:'已完成的工作会保存在这里'})[boardTab],'CircleCheck');
  return list.map((t,index)=>{
    const plan=planOf(t.id),last=S.events.find(e=>e.task===t.id&&['return','progress','output','material','adopt'].includes(e.kind));
    const owner=t.owner===me.id,assigned=mine(t);
    const blocked=open(t)&&blockers(t)[0];
    const state=(last?.kind==='return'&&open(t))?'<span class="tag attentiontag">待补充</span>':status(t);
    const label=owner?'负责人':assigned?'协作人':t.creator===me.id?'发起人':
      reviewerOf(t)===me.id?'验收人':nameOf(t.owner)+' 负责';
    const reviewMode=owner&&(t.mode==='self'?'清单自验':t.mode==='publisher'?'发布人亲审':'');
    const deadline=boardTab==='done'?when(t.finished)+' 完成':boardTab==='checking'?
      taskNext(t):
      boardTab==='later'&&assigned?(plan.day?short(plan.day)+' 开始':'待排期')+' · '+dueLabel(t.due)+' 截止':
        dueLabel(t.due)+(late(t)?' 已逾期':' 截止');
    const next=blocked||last?.body||t.deliverable;
    const quick=open(t)&&assigned&&!arranging;
    const progress=last?.kind==='progress'?last.body:'';
    const badge=t.status==='done'?'CircleCheck':t.status==='review'?'Hourglass':blocked?'ClockAlert':'CircleDot';
    return `<article class="workRow ${t.status}Row">
      ${arranging&&boardTab==='today'&&assigned?`<span class="move">${index?ico('上移','up','ArrowUp',t.id):''}${list[index+1]&&mine(list[index+1])?ico('下移','down','ArrowDown',t.id):''}</span>`:''}
      <button class="workItem" data-a="task" data-id="${t.id}" title="${esc(next)}">
        ${ic(badge,'workState '+(blocked?'waiting':'')+' '+t.status+'Icon')}
        <span class="workLabel"><span class="workTitle"><b>${esc(t.title)}</b>${t.priority===1&&open(t)?'<span class="urgentMark">'+ic('Flag')+'紧急</span>':''}</span>
          <span class="subline">${quick?state:''}<span class="${late(t)?'urgent':''}">${ic('Clock3')}${deadline}</span><span>${label}</span>${reviewMode?'<span>'+reviewMode+'</span>':''}${t.goals.length?'<span class="contextName">'+esc(S.goals.find(g=>g.id===t.goals[0])?.name)+'</span>':''}</span>
          ${blocked||last?.kind==='return'?'<span class="nextStep">'+esc(next)+'</span>':''}
          ${progress?'<span class="recentProgress">'+esc(progress)+'</span>':''}</span>${quick?'':state}</button>
      ${quick?'<div class="workActions">'+quickButtons(t)+'</div>':''}
      ${open(t)&&assigned?ico('安排时间','plan','CalendarDays',t.id):ico('打开任务','task','ChevronRight',t.id)}</article>`;
  }).join('');
}
function personalPanel(groups){
  const tabs=Object.entries({today:'今日推进',later:'后续安排',checking:'等对方验收',done:'已完成'}).map(([k,n])=>
    `<button type="button" data-a="boardTab" data-id="${k}" class="${k===boardTab?'current':''}" aria-pressed="${k===boardTab}">${n} ${groups[k].length?'<small>'+groups[k].length+'</small>':''}</button>`).join('');
  const sort=desktopTasks.matches&&boardTab==='today'&&groups.today.filter(mine).length>1?`<div class="workFoot">${btn(arranging?'完成排序':'调整顺序','arrange','','ghost',arranging?'Check':'ChevronsUpDown')}</div>`:'';
  const links='<div class="boardLinks">'+btn('我派出的','myScope','sent','ghost')+btn('手头任务','myScope','assigned','ghost','ListChecks')+'</div>';
  return panel('我的任务',`<div class="boardTabs">${tabs}</div>${personalRows(groups[boardTab])}${boardTab==='done'?more():''}
    ${sort}`,links,'personal');
}
function home(){
  const review=S.tasks.filter(canReview);
  const groups=board(),active=groups.today.filter(mine);
  const done=S.tasks.filter(t=>t.status==='done'&&t.owner===me.id&&t.finished.startsWith(date()));
  const due=active.filter(t=>t.due.slice(0,10)<=date()).length;
  const hour=+S.now.slice(11,13);
  const greeting=hour<6?'夜深了':hour<12?'早上好':hour<18?'下午好':'晚上好';
  const onboarding=!S.direct&&!S.preparing&&me.manager&&!S.tasks.length&&!S.goals.length&&S.accounts;
  const stats=[['doing','Compass','进行中',active.length+groups.later.filter(mine).length],
    ['reviewMe','Hourglass','待我验收',review.length],['dayDone','CircleCheck','今日完成',done.length]];
  return `<section class="hero">
    <div class="welcome"><h1>${greeting}，${nameOf(me.id)}！</h1>
      <div class="dateLine">${ic('CalendarDays')} ${+date().slice(5,7)} 月 ${+date().slice(8)} 日　星期${'日一二三四五六'[new Date(date()).getUTCDay()]}</div>
      ${due?`<p class="dueSummary">${ic('Clock3')}${due} 项今天到期或已逾期</p>`:''}</div>
    <div class="tripStats">${stats.map(([k,i,l,n])=>`<button data-a="stat" data-id="${k}"><span>${ic(i)}${l}</span><b>${n}</b></button>`).join('')}</div></section>
    ${S.draftEnabled?'<section class="card" id="homeTalk" aria-label="工作对话"></section>':''}
    ${registrationNotice()}
    ${issuePage.reminder()}
    ${onboarding?`<div class="guide"><b>开始团队协作</b>${btn('添加成员','member','','outline','UserRoundPlus')}${btn('设定目标','goal','','outline','Target')}</div>`:''}
    <div class="cols homeBoard">${personalPanel(groups)}
    ${panel('待我验收 <small class="num">'+review.length+'</small>',attention(review),ic('Inbox','faded'),'responses'+(review.length?'':' isEmpty'))}</div>`;
}

function outputs(){
  const query=$('#fileSearch')?.value||'';
  const tabs=[['all','全部附件'],['mine','我上传的']];
  return `<section class="card fileLibrary" aria-label="任务附件">
    <div class="fileTools"><div class="viewSwitch libraryTabs" role="group" aria-label="附件范围">${tabs.map(([id,label])=>
      `<button type="button" data-a="tab" data-id="${id}" aria-pressed="${tab===id}">${label}</button>`).join('')}</div>
      <small id="fileCount" role="status"></small>
      <label class="pageSearch">${ic('Search')}<input id="fileSearch" type="search" value="${esc(query)}"
        placeholder="文件名、上传人或来源任务" aria-label="搜索任务附件"></label>
    </div>
    <div id="fileResults"></div>${more()}</section>`;
}
function mountTaskFiles(){
  // Index only the attachments returned for this viewer. Reusing an output does not create another file.
  const events=new Map(S.events.map(e=>[e.id,e])),tasks=new Map(S.tasks.map(t=>[t.id,t]));
  const rows=[];
  for(const f of S.files){
    const e=events.get(f.event),t=tasks.get(e?.task);
    if(!t||tab==='mine'&&e.actor!==me.id)continue;
    rows.push({f,e,t,terms:[f.filename,fullName(personOf(e.actor)),t.title,'#'+t.id].join('\n').toLowerCase()});
  }
  rows.sort((a,b)=>b.e.at.localeCompare(a.e.at)||b.e.id-a.e.id||a.f.id-b.f.id);
  const box=$('#fileSearch'),results=$('#fileResults'),count=$('#fileCount');
  box.oninput=()=>{
    const term=box.value.trim().toLowerCase(),list=rows.filter(row=>row.terms.includes(term));
    count.textContent=list.length+' 个文件';
    results.innerHTML=list.length?`<div class="fileGrid fileColumns" aria-hidden="true">
      <span>文件名</span><span>上传人</span><span>上传时间 ${ic('ArrowDown')}</span><span>大小</span></div>`+list.map(taskFileRow).join(''):
      empty(term?'没有匹配的附件':tab==='mine'?'你还没有上传任务附件':'暂无附件。在任务中上传文件后，可以在这里找到。','FolderOpen');
  };
  box.oninput();
}
function taskFileRow({f,e,t}){
  const ext=f.filename.match(/\.([a-z0-9]{1,4})$/i)?.[1].toUpperCase();
  const lock=f.restricted||t.visibility?'<span class="fileLock" title="仅授权成员可见">'+ic('Lock')+'受限</span>':'';
  const at=e.at.slice(0,16).replace('T',' ');
  return `<article class="fileGrid fileRow">
    <div class="fileInfo"><span class="fileType" aria-hidden="true">${ext||ic('FileText')}</span>
      <div><b>${esc(f.filename)}</b>${lock}
        <button class="fileOrigin" data-a="task" data-id="${t.id}" title="查看来源任务 #${t.id} · ${esc(t.title)}"><span>${esc(t.title)}</span>${ic('ArrowUpRight')}</button>
      </div></div>
    <div class="fileMeta"><span>${nameOf(e.actor)}</span><time datetime="${e.at}+08:00">${at}</time><span>${fileSize(f.bytes)}</span></div>
    <a class="btn ghost" href="/files/${f.id}" download aria-label="下载 ${esc(f.filename)}">${ic('Download')}<span>下载</span></a>
  </article>`;
}
function resultActions(t,out){
  if(t.status!=='done'||!finalized(out))return '';
  const publish=S.draftEnabled&&!t.visibility&&!S.files.some(f=>f.event===out.id&&f.restricted);
  const uses=S.adoptions.filter(a=>a.output===out.id);
  return `<div class="wrap reviewActions">${btn('用作输入','adoptTo',out.id,'outline','Link')}
    ${publish?btn('整理为知识','fromOutput',out.id,'ghost','BookOpen'):''}</div>
    ${uses.map(a=>btn('已用于 · '+task(a.task).title,'task',a.task,'tiny','GitBranch')).join('')}`;
}
function relationList(t){
  const connected=S.links.filter(l=>l.src===t.id||l.dst===t.id);
  return connected.map(l=>{
    const source=l.src===t.id,other=task(source?l.dst:l.src);
    const role=l.kind==='part'?(source?'上级':'子任务'):l.kind==='related'?'参考':source?'提供给':'必需输入';
    const flow=l.kind==='before'?(adopted(l)?' · 已采用':task(l.src).status==='done'?' · 待采用':' · 待交付'):'';
    const canRemove=open(t)&&(l.kind==='part'?
      source&&open(other)&&(me.manager||t.owner===me.id&&other.owner===me.id)&&
        (t.mode!=='self'||me.manager&&me.id===t.grantedBy&&t.parents.length>1):
      !source&&(me.manager||t.owner===me.id));
    const out=!source&&l.kind==='before'&&S.events.find(e=>e.task===l.src&&finalized(e));
    return `<div class="relation"><button class="grow" data-a="task" data-id="${other.id}"><small>${role}${flow}${l.needed?' · '+when(l.needed)+' 前需要':''}</small><br>
      <b>${esc(other.title)}</b><p>${nameOf(other.owner)} · ${stages[other.status]} ${esc(l.purpose)}</p></button>
      ${out&&!adopted(l)&&t.owner===me.id&&open(t)?btn('采用','adoptHere',out.id,'outline'):''}
      ${canRemove?btn('解除','unlink',S.links.indexOf(l),'tiny'):''}${ico('打开关联任务','task','ChevronRight',other.id)}</div>`;
  }).join('');
}
function journalRow(e,latest=false){
  const snapshot=S.submissions.find(r=>r.event===e.id);
  const criteria=snapshot?.criteria.join('\n');
  return `<div class="event${latest?' latestResult':''}">${avatar(e.actor)}<div class="grow"><b>${nameOf(e.actor)}</b> ${labels[e.kind]} <small>${when(e.at)}</small>
    ${e.target&&['thanks','recognize','comment','help','dispatch'].includes(e.kind)?'<p>给 '+nameOf(e.target)+'</p>':''}<p>${pretty(e.body)}</p>${files(e)}
    ${snapshot?`<details class="snapshot"><summary>当次交付依据</summary><p>${snapshot.mode==='none'?'无需验收':'提交时的验收人 '+nameOf(snapshot.reviewer)} · ${deadlines.passed(snapshot.due,e.at)?'逾期提交':'按时提交'}<br>${esc(snapshot.deliverable)}${criteria===snapshot.deliverable?'':'<br>'+esc(criteria)}</p>
    ${snapshot.sources.map(id=>eventOf(id)?btn('查看输入 #'+id,'task',eventOf(id).task,'tiny'):'<small>输入 #'+esc(id)+' 暂不可用</small>').join('')}</details>`:''}</div></div>`;
}
async function copyTaskLink(id){
  if(!dialog.open||cur!==id||!task(id))return;
  const link=location.origin+'/?entry=task-'+id;
  try{
    await navigator.clipboard.writeText(link);
    notify('已复制任务链接，查看权限不变');
  }catch{
    // Embedded browsers may not expose Clipboard. Keep any draft intact.
    if(!dialog.open||cur!==id)return;
    const field=dialog.querySelector('.taskShare');
    if(!field)return;
    field.hidden=false;
    const input=field.querySelector('input');
    input.value=link;input.focus();input.select();
    field.scrollIntoView({block:'center'});
  }
}
function deliveryTerms(t,review=false){
  const same=t.deliverable===t.criteria,parts=[];
  const add=(label,value)=>{
    if(value&&value!==t.title)parts.push('<h3>'+label+'</h3><p class="bodytext">'+pretty(value)+'</p>');
  };
  add(same?t.mode==='none'?'交付要求':'验收标准':'交付物',t.deliverable);
  if(!same)add(t.mode==='none'?'完成标准':'验收标准',t.criteria);
  if(review&&t.criteria===t.title)parts.push('<h3>验收标准</h3><p>按任务名称核对</p>');
  if(t.fileRequired)parts.push('<h3>附件</h3><p>须附交付文件</p>');
  return parts.length?'<section class="taskBrief deliveryTerms">'+parts.join('')+'</section>':'';
}
function detail(id){
  const t=task(id);if(!t)return notify(S.more?'请先加载更早的记录':'任务不存在或已废弃');
  cur=t.id;
  const events=S.events.filter(e=>e.task===cur),owner=t.owner===me.id;
  const canHandoff=canHandoffReviewer(t);
  const editable=canManageTable()||me.manager&&canHandoff||!t.pendingReviewer&&open(t)&&(me.manager||owner&&t.creator===me.id);
  const canUpdate=open(t)&&mine(t),canLink=open(t)&&(me.manager||owner);
  const out=events.find(e=>e.kind==='output'),inputEvent=events.find(e=>e.kind==='input');
  const acceptedAt=events.find(e=>e.kind==='accept'),reviewLate=t.reviewDue&&(acceptedAt?.at||S.now).slice(0,16)>t.reviewDue;
  const review=out&&canReview(t)?btn('验收通过','accept',out.id,'primary','Check')+btn('退回补充','return',out.id,'outline'):'';
  const goals=t.goals.map(i=>S.goals.find(g=>g.id===i)?.name).filter(Boolean).join('、');
  const optional=[['关联目标',goals],['工作范围',t.scope],['输入资料',t.materials],['资源与约束',t.limits]].filter(([,v])=>v);
  const uses=materialFrom(id),rels=relationList(t);
  const objective=[t.title,t.deliverable,t.criteria].includes(t.brief)?'':t.brief;
  const blocked=canUpdate&&blockers(t);
  const history=events.filter(e=>e!==out&&e!==inputEvent);
  show(`<div class="dialogtop">${status(t)}<small>任务 #${id}${t.priority===1?' · 紧急':''}</small><div class="grow"></div>${editable?ico('编辑任务','edit','Pencil',id):''}${ico('关闭','close','X')}</div>
    <div class="inside taskDetail">
    <div class="taskSharing"><h1>${esc(t.title)}</h1>${btn('复制链接','copyTaskLink',t.id,'ghost','Link')}</div>
    <label class="taskShare" hidden>请手动复制链接，查看权限不变<input readonly></label>
    ${visibilityButton(t)}
    <div class="facts"><div>负责人<b>${nameOf(t.owner)}</b></div><div>${t.mode==='self'?'清单自验':'验收人'}<b>${t.mode==='none'?'无需验收':t.mode==='unconfirmed'?'待指定':nameOf(t.reviewer)}</b></div><div>提交截止<b class="${late(t)?'urgent':''}">${dueLabel(t.due)}</b></div></div>
    ${t.due!==t.originalDue?'<p>原定截止 '+deadlines.day(t.originalDue)+'</p>':''}
    ${t.reviewDue?'<p class="'+(reviewLate?'urgent':'')+'">验收期限 '+when(t.reviewDue)+(reviewLate?' · 验收超时':'')+'</p>':''}
    ${t.pendingReviewer?'<div class="warnbox">验收人待交接，请管理员指定新验收人。</div>':''}
    ${t.mode==='unconfirmed'?'<div class="warnbox">请发布人或主管编辑任务，指定验收人。</div>':''}
    ${canHandoff?'<div class="wrap reviewActions">'+btn('更换验收人','handoffReviewer',t.id,'outline','Pencil')+'</div>':''}
    ${out?`<h3>${t.status==='doing'?'上次提交 · 已退回':t.mode==='none'?'已归档成果':acceptedAt?'已验收成果':'待验收成果'}</h3>${journalRow(out,true)}${review?deliveryTerms(t,true)+'<div class="wrap reviewActions">'+review+'</div>':resultActions(t,out)}`:''}
    ${blocked.length?'<div class="warnbox blockedNote"><b>提交前请先处理</b>'+blocked.map(x=>'<p>'+esc(x)+'</p>').join('')+blockerLinks(t)+'</div>':''}
    ${canUpdate?updateForm(t):''}
    ${objective||t.context?`<section class="taskBrief">
      ${objective?'<h3>任务目标</h3><p class="bodytext">'+pretty(objective)+'</p>':''}
      ${t.context?'<h3>任务背景</h3><p class="bodytext">'+pretty(t.context)+'</p>':''}
    </section>`:''}
    ${review?'':deliveryTerms(t)}
    ${inputEvent?files(inputEvent):''}
    ${optional.length?'<details class="taskMore"><summary>任务补充信息</summary>'+optional.map(([label,val])=>'<h3>'+label+'</h3><p class="bodytext">'+pretty(val)+'</p>').join('')+'</details>':''}
    ${uses.map(a=>{const e=eventOf(a.output);return `<div class="goodbox">${btn('已采用 · '+task(e.task).title,'task',e.task,'tiny','ArrowUpRight')}<p>${pretty(e.body)}</p>${files(e)}<small>${nameOf(e.actor)} · 版本 #${e.id} · ${esc(a.note)}</small></div>`}).join('')}
    ${canLink?'<div class="wrap taskLinks">'+btn('拆分任务','split',id,'ghost','Plus')+btn('关联任务','link',id,'ghost','GitBranch')+'</div>':''}
    ${rels}
    ${history.length?'<h3>进展记录</h3>'+history.map(e=>journalRow(e)).join(''):''}
    ${inputEvent&&inputEvent.body!==t.brief?'<details class="taskMore"><summary>初始任务目标</summary><p class="bodytext">'+pretty(inputEvent.body)+'</p></details>':''}
    <p class="taskBy">${nameOf(t.creator)} 发起${inputEvent?' · '+when(inputEvent.at):''}${t.helpers.length?'　协作人 '+t.helpers.map(nameOf).join('、'):''}</p>
    </div>`,true);
  if(canUpdate)bindUpdate(t);
}

function hrmPage(){
  if(S.direct&&S.hrmEntry&&me.active){
    location.replace('/hrm/');
    return '<a href="/hrm/">进入简人力工作台</a>';
  }
  const admin=me.manager&&S.accounts;
  return title('HRM','人力资源 · '+(admin?'个人资料与成员管理':'个人资料与团队通讯录'))+
    '<div class="people"><section class="card bio">'+avatar(me.id)+'<h2>'+esc(me.name)+'</h2><p>'+esc(me.team||'未设置部门')+'</p>'+
    btn('我的资料','profile',me.id,'outline','UserRound')+'</section>'+
    '<section class="card bio"><h2>'+(admin?'成员管理':'团队通讯录')+'</h2><p>查看任务驿站团队成员</p>'+
    btn(admin?'管理成员':'查看同事','nav','team','outline','Users')+'</section>'+
    '<section class="card bio"><h2>请假与调休</h2><p>请在企业微信「工作台 → 审批」提交或查看申请。</p><small>尚未同步审批记录</small></section></div>';
}
