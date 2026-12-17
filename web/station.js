// Personal views are projections of the same tasks and receipts as the team views.
let boardTab='today',roleFilter='all',arranging=false;
function celebrate(){
  notify('任务完成！成果已归档。');
  const el=$('#toast');
  el.classList.add('celebrate');
  el.prepend(Object.assign(document.createElement('span'),{textContent:'✦　'}));
  setTimeout(()=>el.classList.remove('celebrate'),3100);
}
function resetBoard(){boardTab='today';roleFilter='all';arranging=false;period='morning'}
function demoGate(){
  const role=(id,name,label,hint)=>`<button type="button" class="demoRole" data-a="demo" data-id="${id}">
    <span class="demoIcon">${ic(id==='lin'?'Compass':'BriefcaseBusiness')}</span>
    <span><b>${name} · ${label}</b><small>${hint}</small></span>${ic('ArrowRight')}</button>`;
  return `<span class="localTag">本机演示</span><h1>欢迎来到任务驿站</h1><p>选择身份，体验同一份工作的不同视角。</p>
    ${role('lin','林晓','员工','排今天的工作、提交成果、寻求帮助')}
    ${role('chen','陈川','主管','发布任务、调配资源、验收交付')}
    <details class="others"><summary>其他协作同事</summary><div class="wrap">${[['zhou','周宁 · 仓库'],['xu','许言 · 销售'],['he','何望 · 设计'],['tang','唐青 · 品质']].map(([id,l])=>btn(l,'demo',id,'outline')).join('')}</div></details>
    <p class="fine">本机样例数据独立保存，请勿录入真实客户资料。</p>`;
}
function stationShell(views){
  const unread=alerts().filter(e=>e.id>S.last).length;
  const queue=pending().length+S.tasks.filter(t=>t.status==='review'&&t.reviewer===me.id).length;
  const links=[
    ['home','House','我的驿站'],['tasks','ListChecks','全部任务'],['goals','Target','经营目标'],
    ['outputs','FolderOpen','成果库'],['team','Users','团队成员'],
    ...(me.manager?[['manage','SlidersHorizontal','管理中心',queue],['workflows','GitBranch','任务编排'],['minutes','NotebookPen','会议事项']]:[]),
    ...(S.accounts?[['accounts','ShieldCheck','员工管理',S.applications.length]]:[])
  ];
  if(!views[page]||!links.some(n=>n[0]===page))page='home';
  const toggle=S.canSwitch?btn(S.employeeView?'返回管理视角':'切换员工视角','toggleView','',S.employeeView?'viewToggle asStaff':'viewToggle outline',S.employeeView?'ShieldCheck':'UserRound'):'';
  document.title=links.find(n=>n[0]===page)[2]+' · 任务驿站';
  app.innerHTML=`<div class="shell"><aside>${logo}<nav aria-label="主导航">${links.map(([p,i,l,count])=>`${p==='home'?'<small>工作空间</small>':p==='manage'?'<small>管理</small>':''}
    <button data-a="nav" data-id="${p}" ${page===p?'class="active" aria-current="page"':''}>${ic(i)}${l}${count?'<em>'+count+'</em>':''}</button>`).join('')}</nav>
    ${S.draftEnabled?btn('工作对话','talkHub','','talkNav','MessagesSquare')+btn('知识库','knowledge','','libraryNav','BookOpen'):''}
    <div class="railbottom">
    <button class="profile" data-a="profile" data-id="${me.id}">${avatar(me.id)}<span>${nameOf(me.id)}<small>${S.direct?'站内 #'+me.id:esc(me.team)} · ${me.manager?'管理员':'成员'}</small></span>${ic('ChevronsUpDown')}</button></div></aside>
    <div class="main"><header>${ico('菜单','menu','Menu')}<b>${links.find(n=>n[0]===page)[2]}</b>
      ${page==='home'?'<div class="switch">'+btn('今日计划','period','morning',period==='morning'?'selected':'','SunMedium')+btn('下班回顾','period','evening',period==='evening'?'selected':'','Moon')+'</div>':''}
      ${S.demo?btn('本机演示','demoRoles','','localTag'):''}<div class="grow"></div>
      ${toggle}${taskTableActive()?taskSearchBox():'<button class="quickSearch" aria-label="搜索任务和成果" data-a="search">'+ic('Search')+'<span>搜索任务、成果</span><kbd>/</kbd></button>'}
      <div class="notice">${ico('工作消息','inbox','Bell')}${unread?'<i></i>':''}</div>${btn('新建任务','create','','primary','Plus')}
      <button aria-label="个人说明书" class="mepic" data-a="profile" data-id="${me.id}">${avatar(me.id)}</button></header>
      <main class="body">${views[page]()}</main></div></div>`;
}
function eventOf(id){return S.events.find(e=>e.id===id)}
function accepted(e){return e?.kind==='output'&&S.events.some(a=>a.kind==='accept'&&a.source===e.id)}
function planOf(id){return S.plans.find(p=>p.task===id)||{}}
function reviewerOf(t){return t.mode==='publisher'?t.creator:t.reviewer}
function canReview(t){return t.status==='review'&&reviewerOf(t)===me.id&&t.owner!==me.id}
function assignedTo(r){return r.provider||eventOf(r.event)?.target}
function materialFrom(id){return S.adoptions.filter(a=>a.task===id)}
function neededBy(t){return S.links.filter(l=>l.src===t.id&&l.kind==='before'&&open(task(l.dst))&&!adopted(l))}
function adopted(l){return materialFrom(l.dst).some(a=>eventOf(a.output)?.task===l.src)}
function waiting(t){return S.links.filter(l=>l.dst===t.id&&l.kind==='before'&&!adopted(l))}
function children(t){return S.tasks.filter(z=>z.parents.includes(t.id))}
function blockers(t){
  return [...(open(t)&&t.mode==='self'&&!t.parents.length?['自验需要有效的上级任务，请联系发布人核对关联或验收方式']:[]),
    ...children(t).filter(z=>z.status!=='done').map(z=>'待完成「'+z.title+'」'),
    ...waiting(t).map(l=>(task(l.src).status==='done'?'待采用':'等候')+'「'+task(l.src).title+'」'),
    ...pending(t.id).map(r=>r.kind==='extension'?'延期申请待批':r.promised?'资源已承诺，待到位':'等待协助')];
}
function board(){
  const tasks=S.tasks.filter(t=>roleFilter==='owner'?t.owner===me.id:roleFilter==='helper'?t.helpers.includes(me.id):roleFilter==='sent'?t.creator===me.id&&t.owner!==me.id:mine(t));
  const groups={today:[],later:[],help:[],checking:[],done:[]};
  for(const t of tasks){
    const d=planOf(t.id).day;
    const bucket=t.status==='done'?'done':t.status==='review'?'checking':pending(t.id).length?'help':
      (t.due.slice(0,10)<=date()||(d?d<=date():t.status==='doing'))?'today':'later';
    groups[bucket].push(t);
  }
  groups.today.sort((a,b)=>(planOf(a.id).position??1e6)-(planOf(b.id).position??1e6));
  groups.later.sort((a,b)=>(planOf(a.id).day||'9999').localeCompare(planOf(b.id).day||'9999'));
  groups.done.sort((a,b)=>b.finished.localeCompare(a.finished));
  return groups;
}
function personalRows(list){
  if(!list.length)return empty(({today:'今天的安排已清空。可以看看后续任务。',later:'没有待安排的工作',help:'没有待解决的求助或延期',checking:'暂时没有待验收的成果',done:'通过验收的工作会保存在这里'})[boardTab],'CircleCheck');
  return list.map((t,index)=>{
    const plan=planOf(t.id),requests=pending(t.id),last=S.events.find(e=>e.task===t.id&&['return','progress','output','material','adopt'].includes(e.kind));
    const self=t.mode==='self'&&t.owner===me.id,assist=t.owner!==me.id;
    const blocked=requests.length||waiting(t).length;
    const state=requests.length?'<span class="tag attentiontag">'+(requests.some(r=>r.kind==='extension')?'延期待批':'等待协助')+'</span>':
      (last?.kind==='return'&&open(t))?'<span class="tag attentiontag">待补充</span>':status(t);
    const label=assist?(t.helpers.includes(me.id)?'我协作':'我跟进'):self?'清单自验':t.mode==='publisher'?'发布人亲审':'我负责';
    const deadline=boardTab==='done'?when(t.finished)+' 完成':boardTab==='checking'?('等'+nameOf(t.reviewer)+'验收'):
      boardTab==='later'?(plan.day?short(plan.day)+' 开始':'待排期')+' · '+dueLabel(t.due)+' 截止':dueLabel(t.due)+(late(t)?' 已逾期':' 截止');
    const next=blockers(t)[0]||last?.body||t.deliverable;
    const badge=t.status==='done'?'CircleCheck':t.status==='review'?'Hourglass':blocked?'ClockAlert':t.status==='doing'?'CircleDot':'Circle';
    return `<article class="workRow ${t.status}Row">
      ${arranging&&boardTab==='today'?`<span class="move">${index?ico('上移','up','ArrowUp',t.id):''}${index<list.length-1?ico('下移','down','ArrowDown',t.id):''}</span>`:''}
      <button class="workItem" data-a="task" data-id="${t.id}" title="${esc(next)}">
        ${ic(badge,'workState '+(blocked?'waiting':'')+' '+t.status+'Icon')}
        <span class="workLabel"><span class="workTitle"><b>${esc(t.title)}</b>${t.priority===1&&open(t)?'<span class="urgentMark">'+ic('Flag')+'紧急</span>':''}</span>
          <span class="subline"><span class="${late(t)?'urgent':''}">${ic('Clock3')}${deadline}</span><i></i>${label}${t.goals.length?'<i></i><span class="contextName">'+esc(S.goals.find(g=>g.id===t.goals[0])?.name)+'</span>':''}</span>
          ${blocked||last?.kind==='return'?'<span class="nextStep">'+esc(next)+'</span>':''}</span>${state}</button>
      ${open(t)&&mine(t)?ico('安排时间','plan','CalendarDays',t.id):ico('打开任务','task','ChevronRight',t.id)}</article>`;
  }).join('');
}
function personalPanel(){
  const groups=board();
  const tabs=Object.entries({today:'今日推进',later:'后续安排',help:'需要帮助',checking:'待验收',done:'已完成'}).map(([k,n])=>
    `<button data-a="boardTab" data-id="${k}" class="${k===boardTab?'current':''}">${n} ${groups[k].length?'<small>'+groups[k].length+'</small>':''}</button>`).join('');
  const filter=`<select aria-label="任务角色" id="roleFilter">${Object.entries({all:'我参与的',owner:'我负责的',helper:'我协作的',sent:'我跟进的'}).map(([k,n])=>option(k,n,roleFilter)).join('')}</select>`;
  return panel('我的任务',`<div class="boardTabs">${tabs}</div>${personalRows(groups[boardTab])}${boardTab==='done'?more():''}
    <div class="workFoot">${btn('添加任务','create','','ghost','Plus')}${boardTab==='today'&&roleFilter==='all'&&groups.today.length>1?btn(arranging?'完成排序':'调整顺序','arrange','','ghost',arranging?'Check':'ChevronsUpDown'):''}</div>`,filter,'personal');
}
function home(){
  const evening=period==='evening';
  const review=S.tasks.filter(canReview);
  const reqs=pending().filter(r=>assignedTo(r)===me.id||me.manager&&r.applicant!==me.id);
  const own=S.tasks.filter(t=>mine(t)&&open(t));
  const active=own.filter(t=>t.due.slice(0,10)<=date()||(planOf(t.id).day?planOf(t.id).day<=date():t.status==='doing'));
  const newOnes=own.filter(t=>t.status==='todo');
  const done=S.tasks.filter(t=>t.status==='done'&&t.owner===me.id&&t.finished.startsWith(date()));
  const due=active.filter(t=>t.due.slice(0,10)<=date()).length;
  const feed=S.events.filter(e=>e.actor!==me.id&&task(e.task)&&(me.manager||mine(task(e.task))||e.target===me.id)).slice(0,5);
  const today=S.events.filter(e=>e.at.startsWith(date())&&e.actor===me.id);
  const result=today.filter(e=>e.kind==='output'),minutes=today.reduce((n,e)=>n+e.minutes,0);
  const saved=S.reviews.find(r=>r.day===date());
  const hour=+S.now.slice(11,13);
  const greeting=evening?'今天辛苦了':hour<6?'夜深了':hour<12?'早上好':hour<18?'下午好':'晚上好';
  const summary=evening?`今天提交 ${result.length} 份成果，获验收 ${done.length} 份。`:
    due?`今天有 ${due} 项到期或逾期${review.length?'，还有 '+review.length+' 项等你验收':'，记得留好交付时间'}。`:
    active.length?`今天有 ${active.length} 项安排，按自己的节奏出发吧。`:'歇歇脚，再出发。';
  const onboarding=!S.direct&&!S.preparing&&me.manager&&!S.tasks.length&&!S.goals.length&&S.accounts;
  const stats=[['todo','Inbox','待开始',newOnes.length],['doing','Compass','进行中',own.length-newOnes.length],['dayDone','CircleCheck','今日完成',done.length]];
  return `<section class="hero">
    <div class="welcome"><h1>${greeting}，${nameOf(me.id)}！</h1>
      <div class="dateLine">${ic('CalendarDays')} ${+date().slice(5,7)} 月 ${+date().slice(8)} 日　星期${'日一二三四五六'[new Date(date()).getUTCDay()]}</div>
      <p>${summary}</p></div>
    <div class="tripStats">${stats.map(([k,i,l,n])=>`<button data-a="stat" data-id="${k}"><span>${ic(i)}${l}</span><b>${n}</b></button>`).join('')}</div></section>
    ${registrationNotice()}
    ${onboarding?`<div class="guide"><b>开始团队协作</b>${btn('添加成员','member','','outline','UserRoundPlus')}${btn('设定目标','goal','','outline','Target')}${btn('发起首个任务','create','','primary','Plus')}</div>`:''}
    <div class="cols"><div class="stack">
    ${evening?panel('今日回顾',`<div class="recap">${S.draftEnabled?btn('整理今日汇报','myReport','','outline','Sparkles'):''} 提交 ${result.length} 份成果 · 已验收 ${done.length} 份 · ${minutes?'记录 '+minutes+' 分钟':'工时未填写'}${saved?.note?'<p>'+esc(saved.note)+'</p>':''}</div>`+(today.length?today.map(item).join(''):empty('今天还没有提交记录','NotebookPen')),btn(saved?'修改备注':'留给明天','evening','','outline','NotebookPen')):''}
    ${personalPanel()}</div><div class="stack">
    ${panel('等我回应 <small class="num">'+(review.length+reqs.length)+'</small>',attention(review,reqs),me.manager?btn('管理中心','nav','manage','ghost','ArrowUpRight'):ic('Inbox','faded'),'responses')}
    ${panel('协作动态',feed.length?feed.map(item).join(''):empty('同事的交付和反馈会出现在这里','MessagesSquare'),btn('消息','inbox','','ghost','ChevronRight'),'activity')}</div></div>`;
}

function downstream(id){
  const seen=new Set([id]);
  for(const start of seen)for(const l of S.links)
    if(l.src===start&&l.kind!=='related'&&task(l.dst)?.status!=='done')seen.add(l.dst);
  seen.delete(id);
  return Array.from(seen,task).filter(Boolean);
}
function manage(){
  const review=S.tasks.filter(canReview);
  const risky=S.tasks.filter(t=>open(t)&&(late(t)||t.due.startsWith(date())||pending(t.id).length||waiting(t).length)||
    t.status==='review'&&t.reviewDue&&t.reviewDue<S.now.slice(0,16));
  const roots=[...new Set([...pending().map(r=>r.task),...S.links.filter(l=>l.kind==='before'&&!adopted(l)).map(l=>l.src)])]
    .map(id=>({t:task(id),affected:downstream(id)})).filter(v=>v.t).sort((a,b)=>b.affected.length-a.affected.length);
  const impacts=roots.map(({t,affected})=>`<article class="entry"><button class="focusLink" data-a="task" data-id="${t.id}"><b>${esc(t.title)}</b> ${ic('ArrowUpRight')}</button>
    <p>${nameOf(t.owner)} · ${status(t)} · ${affected.length?'影响 '+affected.length+' 项后续工作':'暂未关联后续工作'}</p>
    ${affected.map(n=>btn(n.title+' · '+dueLabel(n.due),'task',n.id,'tiny','GitBranch')).join('')}</article>`).join('');
  const times=new Map();
  for(const r of pending()){
    if(!assignedTo(r))continue;
    const id=assignedTo(r),group=times.get(id)||[];
    group.push(task(r.task).title+' · '+(r.promised?'承诺 '+when(r.promised):r.needed?'需 '+when(r.needed)+' 前回应':'待回应'));
    times.set(id,group);
  }
  return title('管理中心','按影响范围协调资源，分别查看提交和验收。',btn('会议事项','nav','minutes','primary','NotebookPen'))+registrationNotice()+
    `<div class="cols"><div class="stack">${panel('协作与延期申请 · '+pending().length,attention([],pending()))}
    ${panel('卡点与影响',impacts||empty('没有未解决的求助或必需输入'))}
    ${panel('需要关注的工作',rows(risky))}</div><div class="stack">${panel('等我验收',attention(review,[]))}
    ${panel('成员安排',S.people.filter(p=>p.active).map(p=>{
      const ts=S.tasks.filter(t=>t.owner===p.id&&open(t)),list=times.get(p.id)||[];
      return `<button class="feedrow" data-a="filter" data-id="${p.id}">${avatar(p.id)}<div><b>${nameOf(p.id)}</b> · ${ts.length} 项待推进
        <p>${ts.length?'最早截止 '+dueLabel(ts.map(t=>t.due).sort()[0]):'暂无待推进的主责任务'}</p>
        ${list.map(label=>'<div class="warning">'+esc(label)+'</div>').join('')}</div>${ic('ChevronRight')}</button>`;
    }).join(''))}</div></div>`;
}
function resultItem(e){
  const final=e.kind==='output',uses=S.adoptions.filter(a=>a.output===e.id);
  return `<article class="entry"><div class="between"><button class="focusLink" data-a="task" data-id="${e.task}"><b>${esc(task(e.task)?.title)}</b> ${ic('ArrowUpRight')}</button>
    <span class="tag ${final?'done':'doing'}">${final?'已验收':'材料'}</span></div><p>${pretty(e.body)}</p>${files(e)}
    <div class="between"><small>${nameOf(e.actor)} · ${when(e.at)} ${final?'· 已用于 '+uses.length+' 项任务':''}</small>
    ${final?btn('用作输入','adoptTo',e.id,'outline','Link')+(S.draftEnabled&&!S.files.some(f=>f.event===e.id&&f.restricted)?btn('整理为知识','fromOutput',e.id,'ghost','BookOpen'):''):''}</div>
    ${uses.map(a=>btn(task(a.task)?.title||'查看历史任务','task',a.task,'tiny','GitBranch')).join('')}</article>`;
}
function outputs(){
  const personal=tab==='mine';
  const goods=S.events.filter(e=>personal?e.actor===me.id&&accepted(e):
    accepted(e)||e.kind==='material'||e.kind==='input'&&S.files.some(f=>f.event===e.id));
  const filters='<div class="filters">'+btn('全部成果与材料','tab','all',personal?'':'chosen')+
    btn('我的成果','tab','mine',personal?'chosen':'')+'</div>';
  const heading=title('成果库','保留原件和作者，把已验收的版本用作新任务的输入。',filters);
  const list=panel((personal?'我的成果':'成果与材料')+' <small>'+goods.length+'</small>',
    (goods.map(resultItem).join('')||empty('验收后，成果会按实际提交人归档','FolderCheck'))+more());
  if(!personal)return heading+list;
  const receipts=S.events.filter(e=>e.kind==='adopt'&&e.target===me.id);
  return heading+`<div class="cols">${list}${panel('采用记录',receipts.map(item).join('')||
    empty('成果被其他任务采用时会在这里留下记录。','Link'))}</div>`;
}
function requestBox(r){
  const e=eventOf(r.event),help=r.kind==='help',applicant=r.applicant===me.id;
  const canDecide=me.manager&&(help||!applicant);
  const action=(n,a,primary=false)=>btn(n,a,r.id,primary?'primary':'outline');
  return `<div class="warnbox"><b>${nameOf(r.applicant)} · ${help?r.promised?'已承诺，等待到位':'请求协作':'延期申请待批'}</b>
    <p>${pretty(e.body)}</p>${files(e)}
    ${help?`${assignedTo(r)?'协助人 '+nameOf(assignedTo(r)):''} ${r.needed?'· 需要时间 '+when(r.needed):''}
    ${r.promised?'<p>'+pretty(eventOf(r.commitment)?.body)+'</p>':''}`:'申请延至 '+dueLabel(r.proposed)+' · 审批前原期限不变'}
    <div class="wrap">${help&&!applicant&&(me.manager||assignedTo(r)===me.id)?action(r.promised?'调整安排':'承诺支持','commit',true):''}
    ${canDecide||help&&applicant?action(help?'确认已到位':'同意延期','resolve',!help):''}
    ${canDecide?action('退回申请','reject'):''}${applicant?action('撤回','withdraw'):''}</div></div>`;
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
    const out=!source&&l.kind==='before'&&S.events.find(e=>e.task===l.src&&accepted(e));
    return `<div class="relation"><button class="grow" data-a="task" data-id="${other.id}"><small>${role}${flow}${l.needed?' · '+when(l.needed)+' 前需要':''}</small><br>
      <b>${esc(other.title)}</b><p>${nameOf(other.owner)} · ${stages[other.status]} ${esc(l.purpose)}</p></button>
      ${out&&!adopted(l)&&t.owner===me.id&&open(t)?btn('采用','adoptHere',out.id,'outline'):''}
      ${canRemove?btn('解除','unlink',S.links.indexOf(l),'tiny'):''}${ico('打开关联任务','task','ChevronRight',other.id)}</div>`;
  }).join('');
}
function journalRow(e,t){
  const other=e.actor!==me.id;
  const thanks=other&&['question','help','comment','progress','material','output','decision','commit'].includes(e.kind)&&!S.events.some(r=>r.kind==='thanks'&&r.actor===me.id&&r.source===e.id);
  const recognize=(me.manager||t.reviewer===me.id||t.owner===me.id)&&other&&['material','question','help','extension','progress','input','comment'].includes(e.kind)&&!S.events.some(r=>r.kind==='recognize'&&r.source===e.id);
  const snapshot=S.submissions.find(r=>r.event===e.id);
  return `<div class="event">${avatar(e.actor)}<div class="grow"><b>${nameOf(e.actor)}</b> ${labels[e.kind]} <small>${when(e.at)} ${e.minutes?e.minutes+' 分钟':''}</small>
    ${e.target&&['thanks','recognize','comment'].includes(e.kind)?'<p>给 '+nameOf(e.target)+'</p>':''}<p>${pretty(e.body)}</p>${files(e)}
    ${snapshot?`<details class="snapshot"><summary>当次交付依据</summary><p>${nameOf(snapshot.reviewer)} 验收<br>${snapshot.deliverable===snapshot.criteria.join('\n')?'':esc(snapshot.deliverable)+'<br>'}${snapshot.criteria.map(esc).join('<br>')}</p>
    ${snapshot.sources.map(id=>eventOf(id)?btn('查看输入 #'+id,'task',eventOf(id).task,'tiny'):'<small>输入 #'+esc(id)+' 暂不可用</small>').join('')}</details>`:''}
    <div class="wrap">${thanks?btn('感谢','thanks',e.id,'tiny','Heart'):''}${recognize?btn(e.kind==='question'?'采纳问题':'认可协作','recognize',e.id,'tiny'):''}</div></div></div>`;
}
function detail(id){
  const t=task(id);if(!t)return notify(S.more?'请先加载更早的记录':'任务不存在或已删除');
  cur=t.id;
  const events=S.events.filter(e=>e.task===cur),owner=t.owner===me.id,editable=taskTableActive()||!t.pendingReviewer&&open(t)&&(me.manager||owner&&t.creator===me.id);
  const combined=t.deliverable===t.criteria;
  const out=events.find(e=>e.kind==='output'),mode={publisher:'发布人亲审',assigned:'指定确认',self:'获授权自验',unconfirmed:'需重新指定验收人'}[t.mode];
  const acceptedAt=events.find(e=>e.kind==='accept'),reviewLate=t.reviewDue&&(acceptedAt?.at||S.now).slice(0,16)>t.reviewDue;
  const inputEvent=events.find(e=>e.kind==='input');
  const actions=canReview(t)?btn('验收通过','accept',out.id,'primary','Check')+btn('退回补充','return',out.id,'outline'):
    open(t)&&mine(t)?(owner&&!t.pendingReviewer&&t.mode!=='unconfirmed'?btn(t.mode==='self'?'按清单自验':'提交成果','output','','primary','Send'):'')+
    btn('更新进展','progress','','outline')+btn('阻塞求助','help','','outline')+(owner?btn('申请延期','extension','','outline'):'')+btn('个人安排','plan',id,'ghost','CalendarDays'):'';
  const optional=[['背景',t.context],['工作范围',t.scope],['输入资料',t.materials],['资源与约束',t.limits]].filter(([,v])=>v);
  const msg=blockers(t),uses=materialFrom(id),rels=relationList(t);
  show(`<div class="dialogtop">${status(t)}<small>任务 #${id}</small><div class="grow"></div>${editable?btn('编辑','edit',id,'ghost','Pencil'):''}${ico('关闭','close','X')}</div><div class="inside">
    <h1>${esc(t.title)}</h1><p>${t.goals.map(i=>esc(S.goals.find(g=>g.id===i)?.name)).join('、')||'独立任务'}　·　${['','紧急','常规','较低'][t.priority]}优先级</p>
    <div class="facts"><div>负责人<b>${nameOf(t.owner)}</b></div><div>${mode}<b>${nameOf(t.reviewer)}</b></div><div>提交截止<b class="${late(t)?'urgent':''}">${dueLabel(t.due)}</b></div><div>累计投入<b>${events.reduce((n,e)=>n+e.minutes,0)} 分钟</b></div></div>
    <p>发起人　${nameOf(t.creator)}　　协作者　${t.helpers.map(nameOf).join('、')||'无'}</p>
    ${t.due!==t.originalDue?'<p>原定截止 '+deadlines.day(t.originalDue)+'</p>':''}
    ${t.reviewDue?'<p class="'+(reviewLate?'urgent':'')+'">验收期限 '+when(t.reviewDue)+(reviewLate?' · 验收超时':'')+'</p>':''}
    ${out?`<div class="goodbox"><b>${t.status==='doing'?'上次提交 · 已退回':acceptedAt?'验收通过':'等待 '+nameOf(t.reviewer)+' 验收'}</b>
      <p>${pretty(out.body)}</p>${files(out)}<small>${nameOf(out.actor)} · ${when(out.at)} ${deadlines.passed(t.due,out.at)?'逾期提交':'按时提交'}${acceptedAt?' · '+when(acceptedAt.at)+' 通过':''}</small>
      ${acceptedAt?btn('用作其他任务的输入','adoptTo',out.id,'ghost','Link'):''}</div>`:''}
    ${t.pendingReviewer?'<div class="warnbox">验收人待交接。原验收人已保留，可先更新进展。提交前请发布人核对新验收人。'+
      (me.manager&&me.id===t.creator&&open(t)?btn('交接验收','handoffReviewer',t.id,'outline'):'')+'</div>':''}
    ${t.mode==='unconfirmed'?'<div class="warnbox">旧任务没有明确授权，请发布人或主管编辑验收约定。</div>':''}
    ${pending(cur).map(requestBox).join('')}
    ${S.draftEnabled?'<div class="talkActions">'+btn('对话更新','conversation',id,'outline','Sparkles')+btn('对话记录','talks',id,'ghost','MessagesSquare')+'</div>':''}
    <div class="wrap tools">${actions}</div>
    ${msg.length?'<p class="warning">'+msg.map(esc).join(' · ')+'</p>':''}
    <h3>任务目标</h3><p class="bodytext">${pretty(t.brief)}</p>
    <h3>${combined?requirementsLabel:'交付物'}${t.fileRequired?' · 必须附文件':''}</h3><p class="bodytext">${pretty(t.deliverable)}</p>
    ${combined?'':'<h3>验收标准</h3>'+t.criteria.split('\n').map(i=>'<div class="criterion">'+ic(acceptedAt?'CircleCheck':'Circle')+esc(i)+'</div>').join('')}
    ${optional.map(([label,val])=>'<h3>'+label+'</h3><p class="bodytext">'+pretty(val)+'</p>').join('')}${inputEvent?files(inputEvent):''}
    <div class="between sectionTitle"><h3>采用的成果 · ${uses.length}</h3>${owner&&open(t)?btn('引用成果','chooseInput',id,'ghost','Link'):''}</div>
    ${uses.map(a=>{const e=eventOf(a.output);return `<div class="goodbox">${btn(task(e.task).title,'task',e.task,'tiny','ArrowUpRight')}<p>${pretty(e.body)}</p>${files(e)}<small>${nameOf(e.actor)} · 版本 #${e.id} · ${esc(a.note)}</small></div>`}).join('')}
    <div class="between sectionTitle"><h3>任务关联</h3><div class="wrap">${open(t)&&(me.manager||owner)?btn('拆分','split',id,'ghost','Plus')+btn('关联任务','link',id,'ghost','GitBranch'):''}</div></div>
    ${rels||'<p>暂无关联</p>'}
    <h3>协作记录</h3><div class="wrap">${['comment','material','question',...(owner||me.manager||t.reviewer===me.id?['decision']:[])].map(k=>btn(labels[k],k,'','outline')).join('')}</div>
    ${events.map(e=>journalRow(e,t)).join('')}</div>`,true);
}
