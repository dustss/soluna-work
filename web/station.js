// Personal views are projections of the same tasks and receipts as the team views.
let boardTab='today',roleFilter='all',arranging=false;
function celebrate(){
  notify('任务完成！成果已归档。');
  const el=$('#toast');
  el.classList.add('celebrate');
  el.prepend(Object.assign(document.createElement('span'),{textContent:'✦　'}));
  setTimeout(()=>el.classList.remove('celebrate'),3100);
}
function resetBoard(){boardTab='today';roleFilter='all';arranging=false;resetHomeTalk()}
function demoGate(){
  const role=(id,name,label,hint)=>`<button type="button" class="demoRole" data-a="demo" data-id="${id}">
    <span class="demoIcon">${ic(id==='lin'?'Compass':'BriefcaseBusiness')}</span>
    <span><b>${name} · ${label}</b><small>${hint}</small></span>${ic('ArrowRight')}</button>`;
  return `<span class="localTag">本机演示</span><h1>欢迎来到任务驿站</h1><p>选择身份，体验同一份工作的不同视角。</p>
    ${role('lin','林晓','员工','排今天的工作、更新进展、提交成果')}
    ${role('chen','陈川','主管','发布任务、调配资源、验收交付')}
    <details class="others"><summary>其他协作同事</summary><div class="wrap">${[['zhou','周宁 · 仓库'],['xu','许言 · 销售'],['he','何望 · 设计'],['tang','唐青 · 品质']].map(([id,l])=>btn(l,'demo',id,'outline')).join('')}</div></details>
    <p class="fine">本机样例数据独立保存，请勿录入真实客户资料。</p>`;
}
function stationShell(views){
  const unread=alerts().filter(e=>e.id>S.last).length;
  const queue=S.tasks.filter(t=>t.status==='review'&&t.reviewer===me.id).length;
  const links=[
    ['home','House','我的驿站'],['tasks','ListChecks','全部任务'],['goals','Target','经营目标'],
    ['outputs','FolderOpen','成果库'],['team','Users','团队成员'],
    ...(me.manager?[['manage','SlidersHorizontal','管理中心',queue],['gantt','CalendarDays','任务甘特图'],
      ['workflows','GitBranch','任务编排'],['minutes','NotebookPen','会议事项']]:[]),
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
      ${S.demo?btn('本机演示','demoRoles','','localTag'):''}<div class="grow"></div>
      ${toggle}${taskTableActive()?taskSearchBox():'<button class="quickSearch" aria-label="搜索任务和成果" data-a="search">'+ic('Search')+'<span>搜索任务、成果</span><kbd>/</kbd></button>'}
      <div class="notice">${ico('工作消息','inbox','Bell')}${unread?'<i></i>':''}</div>${btn('新建任务','create','','primary','Plus')}
      <button aria-label="个人说明书" class="mepic" data-a="profile" data-id="${me.id}">${avatar(me.id)}</button></header>
      <main class="body">${views[page]()}</main></div></div>`;
}
function eventOf(id){return S.events.find(e=>e.id===id)}
function finalized(e){return e?.kind==='output'&&S.events.some(a=>a.source===e.id&&a.task===e.task&&['accept','complete'].includes(a.kind))}
function planOf(id){return S.plans.find(p=>p.task===id)||{}}
function reviewerOf(t){return t.mode==='publisher'?t.creator:t.reviewer}
function canReview(t){return t.status==='review'&&reviewerOf(t)===me.id&&t.owner!==me.id}
function materialFrom(id){return S.adoptions.filter(a=>a.task===id)}
function neededBy(t){return S.links.filter(l=>l.src===t.id&&l.kind==='before'&&open(task(l.dst))&&!adopted(l))}
function adopted(l){return materialFrom(l.dst).some(a=>eventOf(a.output)?.task===l.src)}
function waiting(t){return S.links.filter(l=>l.dst===t.id&&l.kind==='before'&&!adopted(l))}
function children(t){return S.tasks.filter(z=>z.parents.includes(t.id))}
function blockers(t){
  return [...(open(t)&&t.mode==='self'&&!t.parents.length?['自验需要有效的上级任务，请联系发布人核对关联或验收方式']:[]),
    ...children(t).filter(z=>z.status!=='done').map(z=>'待完成「'+z.title+'」'),
    ...waiting(t).map(l=>(task(l.src).status==='done'?'待采用':'等候')+'「'+task(l.src).title+'」')];
}
function board(role=roleFilter){
  const tasks=S.tasks.filter(t=>role==='owner'?t.owner===me.id:role==='helper'?t.helpers.includes(me.id):mine(t));
  const groups={today:[],later:[],checking:[],done:[]};
  // Starting every task in doing must not move all future work to today's plan.
  const underway=new Set(S.events.filter(e=>e.kind==='progress'||e.kind==='return').map(e=>e.task));
  for(const t of tasks){
    const d=planOf(t.id).day;
    const bucket=t.status==='done'?'done':t.status==='review'?'checking':
      (t.due.slice(0,10)<=date()||(d?d<=date():underway.has(t.id)))?'today':'later';
    groups[bucket].push(t);
  }
  groups.today.sort((a,b)=>(planOf(a.id).position??1e6)-(planOf(b.id).position??1e6));
  groups.later.sort((a,b)=>(planOf(a.id).day||'9999').localeCompare(planOf(b.id).day||'9999'));
  groups.done.sort((a,b)=>b.finished.localeCompare(a.finished));
  return groups;
}
function personalRows(list){
  if(!list.length)return empty(({today:'今天的安排已清空。可以看看后续任务。',later:'没有待安排的工作',checking:'暂时没有待验收的成果',done:'已完成的工作会保存在这里'})[boardTab],'CircleCheck');
  return list.map((t,index)=>{
    const plan=planOf(t.id),last=S.events.find(e=>e.task===t.id&&['return','progress','output','material','adopt'].includes(e.kind));
    const owner=t.owner===me.id;
    const blocked=waiting(t).length;
    const state=(last?.kind==='return'&&open(t))?'<span class="tag attentiontag">待补充</span>':status(t);
    const label=owner?'负责人':'协作人';
    const reviewMode=owner&&(t.mode==='self'?'清单自验':t.mode==='publisher'?'发布人亲审':'');
    const deadline=boardTab==='done'?when(t.finished)+' 完成':boardTab==='checking'?('等'+nameOf(t.reviewer)+'验收'):
      boardTab==='later'?(plan.day?short(plan.day)+' 开始':'待排期')+' · '+dueLabel(t.due)+' 截止':dueLabel(t.due)+(late(t)?' 已逾期':' 截止');
    const next=blockers(t)[0]||last?.body||t.deliverable;
    const quick=open(t)&&mine(t)&&!arranging;
    const progress=last?.kind==='progress'&&last.at.startsWith(date())?last.body:'';
    const badge=t.status==='done'?'CircleCheck':t.status==='review'?'Hourglass':blocked?'ClockAlert':'CircleDot';
    return `<article class="workRow ${t.status}Row">
      ${arranging&&boardTab==='today'?`<span class="move">${index?ico('上移','up','ArrowUp',t.id):''}${index<list.length-1?ico('下移','down','ArrowDown',t.id):''}</span>`:''}
      <button class="workItem" data-a="task" data-id="${t.id}" title="${esc(next)}">
        ${ic(badge,'workState '+(blocked?'waiting':'')+' '+t.status+'Icon')}
        <span class="workLabel"><span class="workTitle"><b>${esc(t.title)}</b>${t.priority===1&&open(t)?'<span class="urgentMark">'+ic('Flag')+'紧急</span>':''}</span>
          <span class="subline">${quick?state:''}<span class="${late(t)?'urgent':''}">${ic('Clock3')}${deadline}</span><span>${label}</span>${reviewMode?'<span>'+reviewMode+'</span>':''}${t.goals.length?'<span class="contextName">'+esc(S.goals.find(g=>g.id===t.goals[0])?.name)+'</span>':''}</span>
          ${blocked||last?.kind==='return'?'<span class="nextStep">'+esc(next)+'</span>':''}
          ${progress?'<span class="recentProgress">'+esc(progress)+'</span>':''}</span>${quick?'':state}</button>
      ${quick?btn('更新进展','progressTalk',t.id,'rowProgress'):''}
      ${open(t)&&mine(t)?ico('安排时间','plan','CalendarDays',t.id):ico('打开任务','task','ChevronRight',t.id)}</article>`;
  }).join('');
}
function personalPanel(groups){
  const tabs=Object.entries({today:'今日推进',later:'后续安排',checking:'待验收',done:'已完成'}).map(([k,n])=>
    `<button data-a="boardTab" data-id="${k}" class="${k===boardTab?'current':''}">${n} ${groups[k].length?'<small>'+groups[k].length+'</small>':''}</button>`).join('');
  const filter=`<select aria-label="参与身份" id="roleFilter">${Object.entries({all:'全部',owner:'负责人',helper:'协作人'}).map(([k,n])=>option(k,n,roleFilter)).join('')}</select>`;
  return panel('我的任务',`<div class="boardTabs">${tabs}</div>${personalRows(groups[boardTab])}${boardTab==='done'?more():''}
    <div class="workFoot">${btn('添加任务','create','','ghost','Plus')}${boardTab==='today'&&roleFilter==='all'&&groups.today.length>1?btn(arranging?'完成排序':'调整顺序','arrange','','ghost',arranging?'Check':'ChevronsUpDown'):''}</div>`,filter,'personal');
}
function dailyRecap(done){
  const today=S.events.filter(e=>e.at.startsWith(date())&&e.actor===me.id);
  const count=kind=>today.filter(e=>e.kind===kind).length;
  const minutes=today.reduce((n,e)=>n+e.minutes,0);
  const saved=S.reviews.find(r=>r.day===date())?.note;
  const record=e=>`<button class="recapRow" data-a="task" data-id="${e.task}">
    <span><small>${esc(labels[e.kind]||'任务动态')}</small>${esc(task(e.task)?.title)}</span>
    <time>${esc(e.at.slice(11,16))}</time>
    ${e.body?'<p>'+esc(e.body)+'</p>':''}</button>`;
  const records=today.slice(0,3).map(record).join('')+(today.length>3?
    `<details><summary>其余 ${today.length-3} 条记录</summary>${today.slice(3).map(record).join('')}</details>`:'');
  return panel('今日回顾',`<div class="recap">
    <div class="recapStats"><span>进展 ${count('progress')} 次</span><span>提交 ${count('output')} 份</span><span>已完成 ${done} 份</span>${minutes?'<span>'+minutes+' 分钟</span>':''}</div>
    ${saved?'<div class="recapNote"><small>'+ic('Lock')+'仅自己可见</small><p>'+esc(saved)+'</p></div>':''}
    ${records||'<p>今天的进展和成果会自动汇总在这里。</p>'}
    <div class="recapActions">${S.draftEnabled?btn('整理今日汇报','myReport','','ghost','Sparkles'):''}
    ${btn(saved?'修改备注':'留给明天','evening','','ghost','NotebookPen')}</div></div>`,ic('Sunset','faded'),'reviewCard');
}
function home(){
  const review=S.tasks.filter(canReview);
  const groups=board('all'),active=groups.today;
  const done=S.tasks.filter(t=>t.status==='done'&&t.owner===me.id&&t.finished.startsWith(date()));
  const due=active.filter(t=>t.due.slice(0,10)<=date()).length;
  const feed=S.events.filter(e=>e.actor!==me.id&&task(e.task)&&(me.manager||mine(task(e.task))||e.target===me.id)).slice(0,5);
  const hour=+S.now.slice(11,13);
  const greeting=hour<6?'夜深了':hour<12?'早上好':hour<18?'下午好':'晚上好';
  const summary=due?`今天有 ${due} 项到期或逾期${review.length?'，还有 '+review.length+' 项等你验收':'，记得留好交付时间'}。`:
    active.length?`今天有 ${active.length} 项安排，按自己的节奏出发吧。`:'歇歇脚，再出发。';
  const onboarding=!S.direct&&!S.preparing&&me.manager&&!S.tasks.length&&!S.goals.length&&S.accounts;
  const stats=[['doing','Compass','进行中',active.length+groups.later.length],['review','Hourglass','待验收',groups.checking.length],['dayDone','CircleCheck','今日完成',done.length]];
  return `<section class="hero">
    <div class="welcome"><h1>${greeting}，${nameOf(me.id)}！</h1>
      <div class="dateLine">${ic('CalendarDays')} ${+date().slice(5,7)} 月 ${+date().slice(8)} 日　星期${'日一二三四五六'[new Date(date()).getUTCDay()]}</div>
      <p>${summary}</p></div>
    <div class="tripStats">${stats.map(([k,i,l,n])=>`<button data-a="stat" data-id="${k}"><span>${ic(i)}${l}</span><b>${n}</b></button>`).join('')}</div></section>
    ${registrationNotice()}
    ${onboarding?`<div class="guide"><b>开始团队协作</b>${btn('添加成员','member','','outline','UserRoundPlus')}${btn('设定目标','goal','','outline','Target')}${btn('发起首个任务','create','','primary','Plus')}</div>`:''}
    <div class="cols"><div class="stack">
    ${S.draftEnabled?'<section class="card" id="homeTalk" aria-label="工作对话"></section>':''}
    ${personalPanel(roleFilter==='all'?groups:board())}</div><div class="stack">
    ${dailyRecap(done.length)}
    ${panel('等我回应 <small class="num">'+review.length+'</small>',attention(review),me.manager?btn('管理中心','nav','manage','ghost','ArrowUpRight'):ic('Inbox','faded'),'responses')}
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
  const risky=S.tasks.filter(t=>open(t)&&(late(t)||t.due.startsWith(date())||waiting(t).length)||
    t.status==='review'&&t.reviewDue&&t.reviewDue<S.now.slice(0,16));
  const roots=[...new Set(S.links.filter(l=>l.kind==='before'&&!adopted(l)).map(l=>l.src))]
    .map(id=>({t:task(id),affected:downstream(id)})).filter(v=>v.t).sort((a,b)=>b.affected.length-a.affected.length);
  const impacts=roots.map(({t,affected})=>`<article class="entry"><button class="focusLink" data-a="task" data-id="${t.id}"><b>${esc(t.title)}</b> ${ic('ArrowUpRight')}</button>
    <p>${nameOf(t.owner)} · ${status(t)} · ${affected.length?'影响 '+affected.length+' 项后续工作':'暂未关联后续工作'}</p>
    ${affected.map(n=>btn(n.title+' · '+dueLabel(n.due),'task',n.id,'tiny','GitBranch')).join('')}</article>`).join('');
  const tools=btn('任务甘特图','nav','gantt','outline','CalendarDays')+btn('会议事项','nav','minutes','primary','NotebookPen');
  return title('管理中心','查看任务进展、依赖和验收情况。','<div class="wrap">'+tools+'</div>')+registrationNotice()+
    `<div class="cols"><div class="stack">${panel('任务依赖',impacts||empty('暂无未采用的必需输入'))}
    ${panel('需要关注的工作',rows(risky))}</div><div class="stack">${panel('等我验收',attention(review))}
    ${panel('成员安排',S.people.filter(p=>p.active).map(p=>{
      const ts=S.tasks.filter(t=>t.owner===p.id&&open(t));
      return `<button class="feedrow" data-a="filter" data-id="${p.id}">${avatar(p.id)}<div><b>${nameOf(p.id)}</b> · ${ts.length} 项待推进
        <p>${ts.length?'最早截止 '+dueLabel(ts.map(t=>t.due).sort()[0]):'暂无待推进的主责任务'}</p>
        </div>${ic('ChevronRight')}</button>`;
    }).join(''))}</div></div>`;
}
function resultItem(e){
  const final=e.kind==='output',uses=S.adoptions.filter(a=>a.output===e.id);
  return `<article class="entry"><div class="between"><button class="focusLink" data-a="task" data-id="${e.task}"><b>${esc(task(e.task)?.title)}</b> ${ic('ArrowUpRight')}</button>
    <span class="tag ${final?'done':'doing'}">${final?(task(e.task)?.mode==='none'?'已完成':'已验收'):'材料'}</span></div><p>${pretty(e.body)}</p>${files(e)}
    <div class="between"><small>${nameOf(e.actor)} · ${when(e.at)} ${final?'· 已用于 '+uses.length+' 项任务':''}</small>
    ${final?btn('用作输入','adoptTo',e.id,'outline','Link')+(S.draftEnabled&&!S.files.some(f=>f.event===e.id&&f.restricted)?btn('整理为知识','fromOutput',e.id,'ghost','BookOpen'):''):''}</div>
    ${uses.map(a=>btn(task(a.task)?.title||'查看历史任务','task',a.task,'tiny','GitBranch')).join('')}</article>`;
}
function outputs(){
  const personal=tab==='mine';
  const goods=S.events.filter(e=>personal?e.actor===me.id&&finalized(e):
    finalized(e)||e.kind==='material'||e.kind==='input'&&S.files.some(f=>f.event===e.id));
  const filters='<div class="filters">'+btn('全部成果与材料','tab','all',personal?'':'chosen')+
    btn('我的成果','tab','mine',personal?'chosen':'')+'</div>';
  const heading=title('成果库','保留原件和作者，把已归档的版本用作新任务的输入。',filters);
  const list=panel((personal?'我的成果':'成果与材料')+' <small>'+goods.length+'</small>',
    (goods.map(resultItem).join('')||empty('完成后，成果会按实际提交人归档','FolderCheck'))+more());
  if(!personal)return heading+list;
  const receipts=S.events.filter(e=>e.kind==='adopt'&&e.target===me.id);
  return heading+`<div class="cols">${list}${panel('采用记录',receipts.map(item).join('')||
    empty('成果被其他任务采用时会在这里留下记录。','Link'))}</div>`;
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
    ${snapshot?`<details class="snapshot"><summary>当次交付依据</summary><p>${snapshot.mode==='none'?'无需验收':nameOf(snapshot.reviewer)+' 验收'} · ${deadlines.passed(snapshot.due,e.at)?'逾期提交':'按时提交'}<br>${esc(snapshot.deliverable)}${criteria===snapshot.deliverable?'':'<br>'+esc(criteria)}</p>
    ${snapshot.sources.map(id=>eventOf(id)?btn('查看输入 #'+id,'task',eventOf(id).task,'tiny'):'<small>输入 #'+esc(id)+' 暂不可用</small>').join('')}</details>`:''}</div></div>`;
}
function detail(id){
  const t=task(id);if(!t)return notify(S.more?'请先加载更早的记录':'任务不存在或已废弃');
  cur=t.id;
  const events=S.events.filter(e=>e.task===cur),owner=t.owner===me.id,editable=taskTableActive()||!t.pendingReviewer&&open(t)&&(me.manager||owner&&t.creator===me.id);
  const canUpdate=open(t)&&mine(t),canLink=open(t)&&(me.manager||owner);
  const out=events.find(e=>e.kind==='output'),inputEvent=events.find(e=>e.kind==='input');
  const acceptedAt=events.find(e=>e.kind==='accept'),reviewLate=t.reviewDue&&(acceptedAt?.at||S.now).slice(0,16)>t.reviewDue;
  const review=out&&canReview(t)?btn('验收通过','accept',out.id,'primary','Check')+btn('退回补充','return',out.id,'outline'):'';
  const goals=t.goals.map(i=>S.goals.find(g=>g.id===i)?.name).filter(Boolean).join('、');
  const optional=[['关联目标',goals],['工作范围',t.scope],['输入资料',t.materials],['资源与约束',t.limits]].filter(([,v])=>v);
  const combined=t.deliverable===t.criteria,uses=materialFrom(id),rels=relationList(t);
  const history=events.filter(e=>e!==out&&e!==inputEvent);
  show(`<div class="dialogtop">${status(t)}<small>任务 #${id}${t.priority===1?' · 紧急':''}</small><div class="grow"></div>${editable?ico('编辑任务','edit','Pencil',id):''}${ico('关闭','close','X')}</div>
    <div class="inside taskDetail">
    <h1>${esc(t.title)}</h1>
    <div class="facts"><div>负责人<b>${nameOf(t.owner)}</b></div><div>${t.mode==='self'?'清单自验':'验收人'}<b>${t.mode==='none'?'无需验收':t.mode==='unconfirmed'?'待指定':nameOf(t.reviewer)}</b></div><div>提交截止<b class="${late(t)?'urgent':''}">${dueLabel(t.due)}</b></div></div>
    ${t.due!==t.originalDue?'<p>原定截止 '+deadlines.day(t.originalDue)+'</p>':''}
    ${t.reviewDue?'<p class="'+(reviewLate?'urgent':'')+'">验收期限 '+when(t.reviewDue)+(reviewLate?' · 验收超时':'')+'</p>':''}
    ${t.pendingReviewer?'<div class="warnbox">验收人待交接。原验收人已保留，可先更新进展。提交前请发布人核对新验收人。'+
      (me.manager&&me.id===t.creator&&open(t)?btn('交接验收','handoffReviewer',t.id,'outline'):'')+'</div>':''}
    ${t.mode==='unconfirmed'?'<div class="warnbox">请发布人或主管编辑任务，指定验收人。</div>':''}
    ${out?`<h3>${t.status==='doing'?'上次提交 · 已退回':t.mode==='none'?'已归档成果':acceptedAt?'已验收成果':'待验收成果'}</h3>${journalRow(out,true)}${review?'<div class="wrap reviewActions">'+review+'</div>':''}`:''}
    ${canUpdate?updateForm(t):''}
    <section class="taskBrief">
      <h3>任务目标</h3><p class="bodytext">${pretty(t.brief)}</p>
      ${t.context?'<h3>任务背景</h3><p class="bodytext">'+pretty(t.context)+'</p>':''}
      <h3>${combined?(t.mode==='none'?'交付要求':'交付物与验收标准'):'交付物'}</h3><p class="bodytext">${pretty(t.deliverable)}${t.fileRequired?' <small>（须附文件）</small>':''}</p>
      ${combined?'':'<h3>'+(t.mode==='none'?'完成标准':'验收标准')+'</h3><p class="bodytext">'+pretty(t.criteria)+'</p>'}
    </section>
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
