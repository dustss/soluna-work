const $=s=>document.querySelector(s),app=$('#app'),dialog=$('#dialog');
let S,me,page='home',cur=0,tab='all',mode='all',timer,historyAll=false,saving=false,seq=0;
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ic=(n,cls='')=>`<svg class="ic ${cls}" aria-hidden="true"><use href="/icons.svg#${n}"/></svg>`;
const btn=(name,a,id='',style='',icon='')=>`<button type="button" class="btn ${style}" data-a="${a}" data-id="${esc(id)}">${icon?ic(icon):''}${esc(name)}</button>`;
const ico=(title,a,n,id='')=>`<button type="button" aria-label="${title}" title="${title}" class="icon" data-a="${a}" data-id="${id}">${ic(n)}</button>`;
const logo='<div class="logo"><img src="/station.svg" alt=""><span>任务驿站<small>QUEST STATION</small></span></div>';
const historicalRequests={help:'历史求助',commit:'历史承诺',dispatch:'历史资源安排',extension:'历史延期说明',resolve:'已处理',reject:'已退回',withdraw:'已撤回'};
const labels={...historicalRequests,report:'总结汇报',grant:'授权自验',relation:'调整关联',adopt:'采用成果',impact:'上游延期',handoff:'任务交接',available:'输入已到位',input:'发起任务',edit:'调整任务',progress:'更新进展',material:'提供材料',output:'提交成果',accept:'验收通过',return:'退回补充',comment:'讨论',decision:'记录决定',thanks:'感谢',recognize:'认可贡献',question:'提出问题'};
Object.assign(labels,{complete:'直接完成',delete:'废弃任务',restore:'恢复任务',visibility:'调整可见范围',reviewHandoff:'更换验收人'});
const stages={doing:'进行中',review:'待验收',done:'已完成',discarded:'已废弃'};
const personOf=id=>S.people.find(p=>p.id===+id)||{name:'未指定',id:0};
const preferred=p=>p.nickname||p.name;
const fullName=p=>p.nickname&&p.nickname!==p.name?p.nickname+'（'+p.name+'）':p.name;
const nameOf=id=>{
  const p=personOf(id),ambiguous=S.people.some(other=>other.id!==p.id&&preferred(other)===preferred(p));
  return esc(ambiguous?fullName(p):preferred(p));
};
const task=id=>S.tasks.find(t=>t.id===+id);
const avatar=id=>`<span class="avatar a${id%6}">${esc(Array.from(preferred(personOf(id))).slice(-2).join(''))}</span>`;
// Continue the server's Beijing clock while refresh is paused by an open form.
let stateReceivedAt;
const stationNow=()=>new Date(Date.parse(S.now+'Z')+Math.max(0,Date.now()-stateReceivedAt)).toISOString().slice(0,19);
const date=()=>S.now.slice(0,10),short=v=>v?.slice(5,16).replace('T',' ')||'';
const when=v=>v?.startsWith(date())?'今天 '+v.slice(11,16):short(v);
function dueDateLabel(value){
  const day=deadlines.day(value);
  if(!day)return '待定';
  return day===date()?'今天':day===deadlines.next(date())?'明天':day.slice(0,4)===date().slice(0,4)?day.slice(5):day;
}
// Only explicitly timed agreements need a clock time in the task detail.
function dueLabel(value){
  return dueDateLabel(value)+(value?.length>10?' '+value.slice(11,16):'');
}
const open=t=>t?.status==='doing',mine=t=>t.owner===me.id||t.helpers.includes(me.id),late=t=>open(t)&&deadlines.passed(t.due,S.now);
const status=t=>{
  const reviewLate=t.status==='review'&&t.reviewDue&&t.reviewDue<S.now.slice(0,16);
  const overdue=late(t)?'已逾期':reviewLate?'验收逾期':'';
  return `<span class="tag ${t.status}${overdue?' taskOverdue':''}">${overdue||stages[t.status]}</span>`;
};
const title=(t,sub,more='')=>`<div class="head"><div><h1>${esc(t)}</h1><p>${esc(sub)}</p></div>${more}</div>`;
const empty=(label,icon='CircleCheck',extra='')=>`<div class="empty">${ic(icon)}<p>${esc(label)}</p>${extra}</div>`;
const panel=(label,body,side='',cls='')=>`<section class="card ${cls}"><div class="between cardtop"><h2>${label}</h2>${side}</div>${body}</section>`;
const item=(e)=>`<button class="feedrow" data-a="task" data-id="${e.task}">${avatar(e.actor)}<div><b>${nameOf(e.actor)}</b> ${labels[e.kind]}<p>${esc(task(e.task)?.title)}</p><small>${when(e.at)}</small></div></button>`;
const notify=msg=>{let el=$('#toast');(dialog.open?dialog:document.body).append(el);el.textContent=msg;el.hidden=false;clearTimeout(timer);timer=setTimeout(()=>el.hidden=true,3500)};
function close(restore=true){
  const origin=taskOrigin;taskOrigin=null;
  document.body.append($('#toast'));dialog.close();dialog.className='';dialog.innerHTML='';cur=0;
  document.querySelector('.activeTask')?.classList.remove('activeTask');
  if(restore)returnToRow(origin);
}
function show(html,drawer=false){
  document.body.append($('#toast'));
  const dock=drawer&&desktopTasks.matches&&['home','tasks'].includes(page);
  if(dialog.open&&dock!==dialog.classList.contains('docked'))dialog.close();
  dialog.className=drawer?'drawer'+(dock?' docked':''):'';
  dialog.innerHTML=html;
  if(!dialog.open){if(dock)dialog.show();else dialog.showModal()}
  dialog.scrollTop=0;
  document.querySelector('.activeTask')?.classList.remove('activeTask');
  if(dock)app.querySelector(`tr[data-task="${cur}"]`)?.classList.add('activeTask');
}
// Keep the 30-second automatic refresh separate from real use of the page.
let usedSinceRefresh=true;
for(const event of ['pointerdown','keydown','visibilitychange'])document.addEventListener(event,e=>{
  if(e.isTrusted&&!document.hidden)usedSinceRefresh=true;
});
async function request(path,body,signal){
  if(body instanceof FormData&&uploadLimits.exceeded(body.getAll('files')))throw Error('每批'+uploadLimits.summary+'。');
  const headers={'X-Soluna':'1',...(body instanceof FormData?{}:{'Content-Type':'application/json'})};
  if(usedSinceRefresh&&!document.hidden){
    headers['X-Soluna-Active']='1';
    usedSinceRefresh=false;
  }
  const res=await fetch('/api/'+path,{signal,method:body?'POST':'GET',headers,body:body instanceof FormData?body:body?JSON.stringify(body):undefined});
  const obj=await res.json();
  if(res.status===401){login(obj.demo,obj.accepting,'',{direct:obj.direct,wecom:obj.wecom,wecomOnly:obj.wecomOnly,wecomPair:obj.wecomPair,adminLogin:obj.adminLogin});return null}
  if(!res.ok)throw Object.assign(Error(obj.error||'请求未完成'),{status:res.status});return obj;
}
// Shortcuts can narrow one status without adding another status to the list.
const entryViews={
  mine:{range:'mine'},doing:{range:'assigned'},sent:{range:'sent'},
  due:{range:'assigned',focus:{label:'今天到期或已逾期',matches:t=>t.due.slice(0,10)<=date()}},
  review:{range:'mine',stage:'review',focus:{label:'由我验收',matches:canReview}},
  dayDone:{range:'assigned',stage:'done',focus:{label:'我今天完成的',matches:t=>t.owner===me.id&&t.finished.startsWith(date())}}
};
const currentEntry=()=>location.pathname==='/'?stationEntry(new URLSearchParams(location.search)):'';
function wecomEntryQuery(){
  const entry=currentEntry();
  return entry?'?entry='+encodeURIComponent(entry):'';
}
async function refresh(quiet=false,followLink=false){
  const n=++seq;
  const route=!S||followLink;
  const entry=route?currentEntry():'';
  const quickEntry=/^(work|finish)-(\d+)$/.exec(entry);
  const issueEntry=entry==='issues'||entry.startsWith('issue-');
  const hash=entry==='invoices'?entry:entry?(issueEntry?'issues':entryViews[entry]||quickEntry?'tasks':'home'):location.hash.slice(1);
  const target=route?hash:page;
  const flows=target==='workflows';
  const all=historyAll||!target||['home','tasks','goals','outputs','knowledge'].includes(target)||flows||entry.startsWith('task-');
  const r=await request('state?history='+(all?'all':'recent')+(flows?'&workflows=1':'')+
    (target==='issues'?'&issues=1':'')+'&v='+(quiet&&S?encodeURIComponent(S.ver):''));
  if(!r||r.same||seq!==n||quiet&&(dialog.open||saving||workflowPage.busy()))return;
  const manager=!!r.people.find(p=>p.id===r.me)?.manager;
  if(route){
    tab='all';
    resetTaskFilters(quickEntry?entryViews.doing:entryViews[entry]);
    if(entry){
      // Consume a shortcut only after authentication. Later refreshes,
      // logout and account switches must not reopen a form or task.
      history.replaceState(null,'',location.pathname);
    }
    page=['tasks','goals','team','hrm','outputs','issues'].includes(hash)?hash:'home';
    if(page==='issues')issuePage.reset();
    if(hash==='employees')page='team';
    if(hash==='knowledge'&&r.draftEnabled)page='knowledge';
    if(hash==='minutes'&&r.meetings)page='minutes';
    if(hash==='invoices'&&r.invoiceAccess)page='invoices';
    if(hash==='gantt'&&manager)page='gantt';
    if(hash==='workflows'&&r.workflows)page='workflows';
    if(followLink)window.scrollTo(0,0);
  }
  if((S&&(S.me!==r.me||!!me.manager!==manager))||page==='minutes'&&!r.meetings||page==='invoices'&&!r.invoiceAccess){
    workflowPage.reset();
    close();page='home';mode='all';resetTaskFilters();historyAll=false;resetMinutes();resetBoard();
  }
  // Leave the keyboard and IME alone while a member is writing on the dashboard.
  if(quiet&&page==='invoices'&&r.invoiceAccess&&S?.me===r.me)return;
  if(quiet&&document.activeElement?.matches('#wxLookup,#goalSearch,#fileSearch,#findEntry,.issueFilters input,.issueFilters select'))return;
  const writing=document.activeElement?.matches('#homeTalk textarea');
  if(quiet&&writing&&document.activeElement.value)return;
  const previousId=S?.events[0]?.id||0;
  const recent=quiet&&S?.me===r.me?r.events.filter(e=>e.id>previousId&&e.actor!==r.me&&e.target===r.me&&
    (['accept','recognize','thanks','adopt'].includes(e.kind)||['output','reviewHandoff'].includes(e.kind)&&r.tasks.some(t=>t.id===e.task&&t.status==='review'&&t.reviewer===r.me))):[];
  S=r;stateReceivedAt=Date.now();me=personOf(r.me);workNotes.sync();if(S.accepting!==undefined)canApply=S.accepting;render();
  if(issueEntry&&page==='issues'&&entry!=='issues')await issuePage.click(entry==='issue-new'?'new':'open',entry.slice(6));
  if((quiet&&writing||route&&(!entry||entry==='today')&&matchMedia('(pointer:fine)').matches)&&!dialog.open)
    $('#homeTalk textarea')?.focus({preventScroll:true});
  if(entry==='new')newTask();
  if(entry==='talk'){
    if(S.draftEnabled)talkHub();
    else notify('当前未启用工作对话，可直接打开任务记录进展。');
  }
  if(quickEntry){
    const t=task(+quickEntry[2]);
    if(!open(t)||!mine(t))notify('这项任务已不在你的手头任务中。');
    else if(quickEntry[1]==='work')openQuick(t,'progress');
    else if(t.owner===me.id&&finishName(t)&&!blockers(t).length)openQuick(t,'output');
    else detail(t.id);
  }
  if(entry.startsWith('task-')){
    const id=Number(entry.slice(5));
    if(task(id))detail(id);
    else notify('任务不可用或你没有查看权限。');
  }
  if(typeof S.wecomMatched==='boolean'){
    pop('企微身份核对',S.wecomMatched?'企微身份与当前账号匹配。你仍在使用账号密码登录。':
      '未能确认企微身份与当前账号匹配，请核对应用可见范围和员工绑定。登录方式未变。');
  }
  if(recent.length>1)notify('收到 '+recent.length+' 条新反馈，可在工作消息中查看');
  if(recent.length===1){
    const e=recent[0],who=preferred(personOf(e.actor)),where='「'+task(e.task).title+'」';
    const feedback={output:who+'已提交'+where+'，请验收',reviewHandoff:where+'已转交给你验收',accept:where+'已通过验收，成果已归档',adopt:who+'将你的成果用于'+where,
      thanks:who+'在'+where+'中向你致谢',recognize:who+'在'+where+'中'+(eventOf(e.source)?.kind==='question'?'采纳了你的问题':'认可了你的协作')};
    notify(feedback[e.kind]);
  }
}
window.addEventListener('hashchange',()=>{
  if(S&&!dialog.open&&!saving)refresh(false,true).catch(e=>notify(e.message));
});
function alerts(){
  return S.events.filter(e=>e.actor!==me.id&&!historicalRequests[e.kind]&&e.target===me.id&&
    (!['output','reviewHandoff'].includes(e.kind)||task(e.task)?.reviewer===me.id));
}
function render(){
  const log=$('#homeTalk .turns');
  if(log&&homeSession)homeSession.scrollTop=log.scrollTop;
  const restoreTable=rememberTaskTable(),ganttTop=$('.ganttScroll')?.scrollTop;
  stationShell({home,hrm:hrmPage,invoices:invoicePage.view,minutes:minutesPage,tasks:taskList,team,goals,outputs,knowledge:knowledgeLibrary,workflows:workflowPage.view,issues:issuePage.view,
    gantt:typeof ganttPage!=='undefined'&&ganttPage.view});
  if(location.hash.slice(1)!==page&&(location.hash||page!=='home'))history.replaceState(null,'','#'+page);
  if(page==='gantt')ganttPage.mount(ganttTop);
  if(page==='outputs')mountLibrary();
  if(page==='invoices')invoicePage.mount();
  if(page==='knowledge')mountKnowledge();
  mountHomeTalk();
  if(page==='workflows')workflowPage.mount();
  restoreTable?.();
}
function rows(ts,{plan=false,actions=false}={}){
  if(!ts.length)return empty('这里暂时没有任务','ListChecks');
  return ts.map(t=>{
    const marked=S.focus.includes(t.id),last=S.events.find(e=>e.task===t.id&&['progress','material','return','output'].includes(e.kind));
    const buttons=actions?quickButtons(t)+taskManageButtons(t):'';
    return `<article class="row" data-task="${t.id}">${plan&&open(t)?ico(marked?'移出今日':'加入今日','focus','Star',t.id).replace('class="icon"','class="icon '+(marked?'gold':'')+'"'):avatar(t.owner)}
    <button class="rowbody" data-a="task" data-id="${t.id}"><div class="rowtitle">${t.visibility?ic('Lock','taskLock'):''}${t.priority===1&&open(t)?ic('Flag','urgent'):''}${esc(t.title)}</div>
    <p>${[!plan?nameOf(t.owner):'',t.slot?short(t.slot)+' 定时创建':'',(last?.body||t.brief)!==t.title?esc(last?.body||t.brief):''].filter(Boolean).join(' · ')}</p>${actions&&taskNext(t)?'<small class="nextLine">'+taskNext(t)+'</small>':''}</button>
    <button class="due" data-a="task" data-id="${t.id}">${status(t)}<small>${t.status==='done'?when(t.finished):dueDateLabel(t.due)}</small></button>
    ${ico('查看任务','task','ChevronRight',t.id)}${buttons?'<div class="mobileRowActions">'+buttons+'</div>':''}</article>`;
  }).join('');
}
function more(){return S.more?`<div class="foot">${btn('加载更早的记录','history','','outline','Archive')}</div>`:''}
function goals(){
  const query=$('#goalSearch')?.value||'';
  const add=me.manager?btn('新增目标','goal','','primary','Plus'):'';
  return title('经营目标',`共 ${S.goals.length} 项目标，进度按你可见的关联任务统计。`,add)+
    `<label class="pageSearch">${ic('Search')}<input id="goalSearch" type="search" value="${esc(query)}"
      placeholder="搜索目标名称、衡量方式或负责人" aria-label="搜索经营目标"></label>
    <div class="stack" id="goalResults">${goalResults(query)}</div>`;
}
function goalResults(query){
  const term=query.trim().toLowerCase();
  const list=S.goals.filter(g=>[g.name,g.metric,fullName(personOf(g.owner))].some(v=>v?.toLowerCase().includes(term)));
  if(!list.length)return empty(term?'没有匹配的经营目标':me.manager?'还没有经营目标，点「新增目标」开始。':'暂无经营目标','Target');
  return list.reverse().map(g=>{
    const ts=S.tasks.filter(t=>t.goals.includes(g.id));
    const tools=me.manager?'<div class="goalTools">'+btn('编辑','editGoal',g.id,'ghost','Pencil')+
      btn('删除','deleteGoal',g.id,'ghost urgent')+'</div>':'';
    const total=g.total?`已完成 ${g.done} / ${g.total} 项任务`:'暂无关联任务';
    const progress=g.total?`<progress aria-label="任务完成进度" value="${g.done}" max="${g.total}"></progress>`:'';
    return panel(ic('Target')+esc(g.name),`<div class="goal"><p>${esc(g.metric)}</p>${progress}
      <small>${nameOf(g.owner)} 负责 · ${total}</small></div>`+(ts.length?rows(ts):''),tools,'goalCard');
  }).join('')+more();
}
document.addEventListener('input',e=>{
  if(e.target.id==='goalSearch')$('#goalResults').innerHTML=goalResults(e.target.value);
});
function goalForm(action,id){
  if(!me.manager)return;
  const g=action==='goal'?null:S.goals.find(g=>g.id===+id);
  if(action!=='goal'&&!g)return notify('目标已变更，请刷新后重试。');
  const meta=g?{goal:g.id,previous:{name:g.name,metric:g.metric,owner:g.owner}}:{};
  if(action==='deleteGoal'){
    const count=g.linked?`将解除与 ${g.linked} 项任务的关联${g.linked>g.total?'（含已废弃任务）':''}。`:'';
    return form(action,'删除经营目标',`<div class="warnbox"><b>确认删除「${esc(g.name)}」？</b>
      <p>${count}任务、成果和历史记录都会保留。删除后无法撤销。</p></div>`,
      {...meta,linked:g.linked,confirmed:true},'确认删除');
  }
  const owner=g?.owner??me.id,old=personOf(owner);
  const options=(!old.active?option(owner,fullName(old)+'（已停用）',owner):'')+peopleOptions(owner);
  form(action,g?'编辑经营目标':'新增经营目标',
    input('目标名称','name',g?.name)+sel('负责人','owner',options)+
    area('预期客户价值与衡量方式','metric',g?.metric),meta,g?'保存修改':'新增目标');
  const f=dialog.querySelector('form');
  f.elements.namedItem('name').maxLength=80;
  f.elements.metric.maxLength=500;
  f.afterSave=()=>{if($('#goalSearch'))$('#goalSearch').value=''};
}
function team(){
  if(S.accounts)return accounts();
  if(S.direct)return wecomBook.page();
  return title('团队成员','按专长、兴趣与协作习惯认识同事。',me.manager&&!S.direct&&!S.preparing?btn('添加成员','member','','primary','UserRoundPlus'):'')+`<div class="people">${S.people.filter(p=>p.active).map(p=>`<button class="card bio" data-a="profile" data-id="${p.id}">${avatar(p.id)}<h2>${nameOf(p.id)}</h2><p>${p.nickname?esc(p.name)+' · ':''}${esc(p.team)} · ${p.manager?'管理员':'成员'}</p><div>${tags(p.skills)}</div><p>${esc(p.intro||'尚未填写个人说明')}</p></button>`).join('')}</div>`;
}
const tags=v=>v.split(/[,，、\n]/).filter(Boolean).map(q=>`<span class="tag doing">${esc(q)}</span> `).join('');
function fileSize(bytes){
  return bytes<1024?bytes+' B':bytes<1024**2?Math.ceil(bytes/1024)+' KB':(bytes/1024**2).toFixed(1)+' MB';
}
function files(e){
  return S.files.filter(f=>f.event===e.id).map(f=>`<a class="file" href="/files/${f.id}" download>${ic(f.restricted?'Lock':'Paperclip')} ${esc(f.filename)} · ${fileSize(f.bytes)}${f.replaced?' · 管理员已替换':''} ${ic('Download')}</a>`).join('')
}
function pretty(v){
  return esc(v).replace(/https?:\/\/[^\s<>"']+/g,x=>`<a target="_blank" rel="noopener noreferrer" href="${x}">${x}</a>`);
}
const input=(label,key,val='',type='text',required=true,placeholder='')=>`<label>${label}<input type="${type}" name="${key}" value="${esc(val)}" placeholder="${esc(placeholder)}" ${required?'required':''} ${type==='number'?'min="0" max="1440"':''} ${type==='password'?'autocomplete="off"':''}></label>`;
const area=(label,key,val='',needed=true,placeholder='')=>`<label>${label}<textarea name="${key}" placeholder="${esc(placeholder)}" ${needed?'required':''}>${esc(val)}</textarea></label>`;
const option=(v,l,selected)=>`<option value="${v}" ${String(v)===String(selected)?'selected':''}>${esc(l)}</option>`;
const peopleOptions=(id,list=S.people)=>list.filter(p=>p.active).map(p=>option(p.id,fullName(p)+(S.direct?' · 站内 #'+p.id:' · '+p.team),id)).join('');
const sel=(label,k,opts)=>`<label>${label}<select name="${k}">${opts}</select></label>`;
const uploads=()=>`<label>${uploadLimits.summary}<input type="file" name="files" multiple></label><label class="check"><input type="checkbox" name="restricted">附件仅任务相关成员与管理者可见</label>`;
const tick=(key,label)=>`<label class="check"><input type="checkbox" name="${key}">${label}</label>`;
function form(a,title,fields,meta={},submit='确认'){
  const previous=cur;
  show(`<form data-action="${a}"><div class="dialogtop"><h2>${esc(title)}</h2><div class="grow"></div>${ico('关闭','close','X')}</div><div class="fields">${fields}<div class="error"></div></div><div class="footer">${btn('取消',previous?'task':'close',previous,'outline')}<button class="btn primary">${esc(submit)}</button></div></form>`);
  const f=dialog.querySelector('form');
  f.meta={task:previous,...meta};
  if(a!=='create'&&!f.querySelector('.issuePaste'))attachmentPaste.bind(f);
  // Unrelated edits must preserve any grants no longer listed in the roster.
  if((a==='edit'||a==='editBasics'||a==='file-edit')&&f.elements.audienceMode)f.initialAudience=JSON.stringify(readAudience(f));
}

function eventForm(a,id){
  const src=eventOf(id),t=task(cur);
  const prompts={question:'这个问题会影响什么决定？',decision:'决定、依据与下一步',material:'说明材料用途',return:'需要补充的内容',accept:'验收意见（选填）'};
  const text=area(prompts[a]||'写下你的想法','body','',!['accept','material','comment'].includes(a));
  const dest=a==='comment'?sel('通知同事（可选）','target',option('','默认通知')+peopleOptions(null,S.people.filter(p=>p.id!==me.id))):'';
  const proof=['accept','return'].includes(a)?'<div class="goodbox"><b>版本 #'+src.id+' · '+nameOf(src.actor)+'</b><p>'+pretty(src.body)+'</p>'+files(src)+'</div><b>验收标准</b><p class="bodytext">'+pretty(t.criteria)+'</p>':'';
  form(a,labels[a],proof+text+dest+(['comment','material','question','decision'].includes(a)?uploads():''),{source:id},a==='accept'?'通过验收':'确认');
}
const pop=(name,body)=>show(`<div class="dialogtop"><h2>${esc(name)}</h2><div class="grow"></div>${ico('关闭','close','X')}</div><div class="inside">${body}</div>`);
function profile(id){
  if(S.direct)return wecomBook.detail(id);
  const p=personOf(id);
  pop('个人说明书',`<div class="bio">${avatar(id)}<h2>${esc(p.name)}</h2>${p.nickname?`<div class="greeting">欢迎同事称呼我为 <b>${esc(p.nickname)}</b></div>`:''}<p>${esc(p.team)} · ${p.manager?'管理员':'成员'} ${S.direct?' · 站内编号 #'+p.id:acct(id)?' · '+esc(acct(id).login):''}</p></div>
  <h3>关于我</h3><p>${esc(p.intro||'还没填写')}</p><h3>专长与技能</h3><div>${tags(p.skills)||'—'}</div><h3>协作习惯</h3><p>${esc(p.habits||'—')}</p><h3>兴趣爱好</h3><p>${esc(p.interests||'—')}</p><div class="wrap foot">${profileTasksButton(id)+(
  id===me.id?btn('编辑资料','editBio','','primary')+(S.demo||S.preparing||S.wecomOnly&&!S.localAdmin?'':btn('改密码','password','','outline'))+
    (S.canCheckWecom?btn('核对企微身份','wecomCheck','','outline'):'')+btn('退出登录','logout','','ghost','LogOut'):S.accounts&&canManage(p)?btn('编辑账号','editAccount',id,'outline')+(S.wecomTeam?'':btn('重置密码','reset',id,'ghost')):'')}</div>`)
}
async function act(a,id){
  if(a.startsWith('issue-'))return issuePage.click(a.slice(6),id);
  if(a.startsWith('wf-'))return workflowPage.click(a.slice(3),id);
  if(a.startsWith('meeting'))return meetingClick(a,id);
  if(adminActions.includes(a)){
    if(S?.demo)return notify('请在正式空间管理成员');
    if(!S?.accounts)return;
    return accountForm(a,id);
  }
  switch(a){
    case 'syncDirectory':{
      if(!S?.canSync||saving)return;
      saving=true;
      const button=app.querySelector('[data-a="syncDirectory"]');
      const label=button?.innerHTML;
      if(button){button.disabled=true;button.textContent='同步中…'}
      try{
        const r=await request('account',{action:'syncDirectory',confirmed:true});
        if(r){await refresh();notify(`同步完成，新增 ${r.added} 人，移除 ${r.archived} 人，${r.full?'全员':'可见范围'}共 ${r.total} 人`)}
      }finally{saving=false;if(button?.isConnected){button.disabled=false;button.innerHTML=label}}
      return;
    }
    case 'handoffReviewer':{
      const t=task(id);
      if(!canHandoffReviewer(t))return;
      const rows=S.people.filter(p=>p.active&&p.id!==t.owner&&p.id!==t.reviewer);
      if(!rows.length)return notify('当前没有其他可选的验收人。');
      form(a,'更换验收人','<p>原验收人 '+nameOf(t.reviewer)+'</p>'+
        (t.status==='review'?'<p>已提交的成果会转交给新验收人。</p>':'')+
        sel('新验收人','reviewer',option('','请选择同事')+peopleOptions(null,rows))+
        '<label class="check"><input name="confirmed" type="checkbox" required>确认交给所选同事验收</label>',
        {task:t.id,previous:t.reviewer,version:t.version},'确认交接');
      const f=dialog.querySelector('form');
      f.elements.reviewer.required=true;
      f.returnToList=!cur;
      return;
    }
    case 'wecomLogin':{
      if(!$('#keepLogin')?.checked)return location.assign('/auth/wecom'+wecomEntryQuery());
      const button=$('[data-a=wecomLogin]');
      button.disabled=true;
      try{
        const flow=await request('wecom/start'+wecomEntryQuery(),{remember:true});
        if(flow?.url)location.assign(flow.url);
      }finally{button.disabled=false}
      return;
    }
    case 'wecomCheck':{
      if(!S?.canCheckWecom)return;
      const flow=await request('wecom/check',{});
      if(flow?.url)location.assign(flow.url);
      return;
    }
    case 'signup':return signup();
    case 'backLogin':return login(localDemo,canApply,id);
    case 'forgot':return pop('忘记密码', '<p>请当面联系公司管理员核对身份，申请临时密码。用手机号和临时密码登录后，按提示设置新密码。临时密码 24 小时有效。</p><div class="foot">'+btn('知道了','close','','primary wide')+'</div>');
    case 'registrations':close();page='team';accountTab='requests';window.scrollTo(0,0);break;
    case 'staffImport':if(S?.accounts)return openStaffImport();return;
    case 'accountTab':accountTab=id;break;
    case 'copyTemporary':{
      const code=dialog.querySelector('.tempBox code');
      const button=dialog.querySelector('[data-a=copyTemporary]');
      try{await navigator.clipboard.writeText(code.textContent);button.textContent='已复制'}
      catch{const range=document.createRange();range.selectNodeContents(code);const sel=getSelection();sel.removeAllRanges();sel.addRange(range);button.textContent='请手动复制'}
      return;
    }
    case 'menu':$('aside').classList.toggle('shown');return;
    case 'close':close();return;
    case 'demoRoles':if(S.demo)return pop('切换演示身份',demoGate());return;
    case 'demo':if(!localDemo&&!S?.demo)return;await request('login',{login:id});close();resetBoard();page='home';historyAll=false;return refresh();
    case 'logout':
      await request('logout',{});
      if(S?.wecomOnly)pauseAutoLogin();
      return refresh();
    case 'nav':
      if(id==='issues')return issuePage.go();
      close();
      if(id==='team')accountTab=S.applications?.length?'requests':'users';
      page=id;tab='all';resetTaskFilters();window.scrollTo(0,0);break;
    case 'taskView':
      if(!me.manager||!['tasks','gantt','workflows'].includes(id))return;
      page=id;window.scrollTo(0,0);
      if(id==='workflows')return refresh();
      break;
    case 'profile':return profile(+id);
    case 'task':
      if(!task(id)&&S.more){historyAll=true;await refresh()}
      return detail(+id);
    case 'plan':return planForm(+id);
    case 'copyTaskLink':return copyTaskLink(+id);
    case 'pickDay':{
      const el=dialog.querySelector('[name=day]');el.value=id;el.oninput();return;
    }
    case 'arrange':arranging=!arranging;break;
    case 'up':case 'down':return reorder(+id,a==='up'?-1:1);
    case 'progress':case 'output':return dialog.querySelector('.taskUpdate')?.setMode(a);
    case 'adoptTo':return adoptForm(+id);
    case 'useResult':{
      const t=task(id);
      if(!open(t)||t.owner!==me.id)return notify('任务状态已变，请重新查看。');
      const src=waiting(t)[0]?.src;
      const out=S.events.find(e=>e.task===src&&finalized(e));
      if(!out)return detail(t.id);
      cur=t.id;return adoptForm(out.id,t.id);
    }
    case 'adoptHere':return adoptForm(+id,cur);
    case 'link':return linkForm(+id);
    case 'unlink':return removeLink(+id);
    case 'toggleFilters':filtersOpen=!filtersOpen;break;
    case 'resetList':resetTaskFilters();break;
    case 'clearTaskFocus':taskFocus=null;arranging=false;break;
    case 'tab':
      if(!hasTaskList()){tab=id;break}
      taskStage=id;filtersOpen=false;arranging=false;
      if(taskFocus){taskFocus=null;break}
      if(taskTableActive())return updateTaskTable();
      break;
    case 'stat':
      resetTaskFilters(id==='reviewMe'?{stage:'review',focus:entryViews.review.focus}:
        id==='dayDone'?{stage:'done',focus:entryViews.dayDone.focus}:{});
      render();
      if(taskTableActive())$('.taskScroll').scrollTop=0;
      $('.personal').scrollIntoView({block:'start'});
      return;
    case 'filter':
      if(+id!==me.id&&!me.manager)return;
      close();page='tasks';resetTaskFilters(+id===me.id?entryViews.mine:{range:'company',member:+id});break;
    case 'search':
      if(page==='outputs')return $('#fileSearch').select();
      if(taskTableActive())return $('#taskSearch').select();
      return form('search','搜索任务和协作记录',input('任务、姓名或讨论关键词','search',search,'search',false),{},'搜索');
    case 'clearTaskSearch':search='';break;
    case 'history':historyAll=true;return refresh();
    case 'edit':{
      const t=task(id);if(!t?.canEdit)return;
      return tableEditor(t);
    }
    case 'visibility':return editAudience(task(id));
    case 'deleteTask':return confirmTaskDelete(+id);
    case 'discarded':if(!me.manager)return;close();page='tasks';resetTaskFilters({stage:'discarded'});search='#'+id;window.scrollTo(0,0);break;
    case 'restoreTask':return restoreTask(+id);
    case 'clearTaskFilters':resetTaskFilters({stage:taskStage});break;
    case 'split':return newTask(+id);
    case 'create':return newTask();
    case 'schedules':case 'schedule-new':case 'schedule-history':case 'schedule-edit':
    case 'schedule-pause':case 'schedule-resume':case 'schedule-end':case 'schedule-confirm':return scheduleControl(a,id);
    case 'talkCreate':return homeSession.focus('toggleCreate');
    case 'progressTalk':return openQuick(task(id),'progress');
    case 'finishTask':return openQuick(task(id),'output');
    case 'talks':return conversationHistory(+id);
    case 'openTalk':return openTalk(id);
    case 'talkHub':return talkHub();
    case 'newTalk':return talkHub('new');
    case 'viewFile':return viewFile(+id);
    case 'file-upload':case 'file-edit':case 'file-delete':case 'file-restore':return fileForm(a,+id);
    case 'knowledge':close();page='knowledge';window.scrollTo(0,0);break;
    case 'addKnowledge':return knowledgeEditor();
    case 'fromOutput':{
      const ev=eventOf(+id),t=task(ev.task);
      return knowledgeEditor(null,{title:t.title,body:ev.body,output:ev.id,sources:[{kind:'task',id:t.id,title:t.title+' · 成果 #'+ev.id}]});
    }
    case 'readKnowledge':return readKnowledge(id);
    case 'goal':case 'editGoal':case 'deleteGoal':return goalForm(a,id);
    case 'focus':await request('action',{action:a,task:+id,on:!S.focus.includes(+id)});return refresh();
    case 'password':return form(a,'修改密码',input('原密码','current','','password')+passwordFields());
    case 'editBio':if(S.direct)return;return form('profile','编辑个人说明书',input('欢迎同事称呼我为','nickname',me.nickname,'text',false,'例如 小林、Alice，留空则显示姓名')+area('个人介绍','intro',me.intro,false)+input('擅长的事 · 用顿号分隔','skills',me.skills,'text',false)+area('偏好的协作方式','habits',me.habits,false)+input('兴趣爱好','interests',me.interests,'text',false));
    case 'inbox':pop('工作消息',issuePage.reminder()+alerts().map(item).join('')||empty('暂时没有消息'));await request('action',{action:'read'});return refresh();
    case 'accept':case 'return':return eventForm(a,+id);
    default:return;
  }
  render();
  if(a==='nav'&&id==='home')await refresh(true);
  if(['home','tasks','goals','outputs','knowledge'].includes(page)&&S.more)await refresh();
}
document.addEventListener('click',e=>{
  if($('aside.shown')&&!dialog.open&&!e.target.closest('aside')&&!e.target.closest('[data-a=menu]')){$('aside').classList.remove('shown');return}
  const b=e.target.closest('[data-a]');if(!b||saving)return;
  if(b.closest('aside'))b.closest('aside').classList.remove('shown');
  if(!dialog.contains(b)){
    if(dialog.classList.contains('docked'))close(false);
    if(['task','progressTalk','finishTask','useResult','edit','deleteTask'].includes(b.dataset.a))rememberRow(b);
  }
  act(b.dataset.a,b.dataset.id).catch(e=>notify(e.message))
});
document.addEventListener('keydown',e=>{
  if(e.isComposing||e.keyCode===229||!S||saving)return;
  if(dialog.open){
    if(e.key==='Escape'&&dialog.classList.contains('docked')){e.preventDefault();close();return}
    if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.altKey&&!e.shiftKey&&dialog.contains(e.target)){
      const f=e.target.closest('form.taskUpdate,form[data-action=create]'),submit=f?.querySelector('button[type=submit],.footer .primary');
      if(submit&&!submit.disabled){e.preventDefault();f.requestSubmit(submit)}
    }
    return;
  }
  if(e.ctrlKey||e.metaKey||e.altKey||e.target.matches('input,select,textarea'))return;
  if(e.key==='/'){e.preventDefault();act('search','')}
  if(e.key==='Escape')$('aside')?.classList.remove('shown');
});
dialog.addEventListener('cancel',e=>{e.preventDefault();if(!saving&&!$('#staffFinish'))close()});
document.addEventListener('submit',async e=>{
  e.preventDefault();if(saving)return;
  const f=e.target,a=f.dataset.action,err=f.querySelector('.error');
  if(a==='meetingText'||a==='meetingTextSave')return submitMeetingText(f,a,err);
  if(a==='issue-create'&&f.organize&&!e.submitter?.hasAttribute('data-raw'))return issuePage.organize(f);
  const fd=new FormData(f);
  const p={...Object.fromEntries(fd),...(f.meta||{}),action:a};
  if(a==='issue-policy')return issuePage.savePolicy(f,fd);
  if(a==='issue-handoff')p.owner=Number(p.owner);
  if(a==='issue-create'){
    if(f.inputStage)p.body=p.original;
    if(p.override)p.override=Number(p.override);
    else delete p.override;
  }
  if(f.simple&&a==='create'){
    p.brief=p.brief.trim()||p.title.trim();
    p.requirements=p.requirements.trim()||p.title.trim();
  }
  if(a==='create'&&(f.owners||f.readRepeat?.())){
    Object.assign(p,f.creationRequest,{owners:f.owners||[+p.owner],
      repeat:f.readRepeat?.()||undefined,keepFiles:fd.has('keepFiles')});
    delete p.owner;
  }
  const success={goal:'目标已新增',editGoal:'目标已更新',deleteGoal:'目标已删除',meetingDelete:'会议事项已删除',visibility:'可见范围已保存',plan:'个人安排已保存，交付日期不变',adopt:'已采用，原作者可以看到这次使用',create:'任务已发布',accept:'验收通过，成果已归档',output:'成果已提交，等待验收',progress:'进展已更新',handoffReviewer:'验收人已更新'};
  if(fd.has('audienceMode')){
    const audience=readAudience(f);
    if(JSON.stringify(audience)!==f.initialAudience)p.visibility=audience;
    delete p.audienceMode;delete p.viewPeople;delete p.viewDepartments;
  }
  if(a==='meetingUpload'||a==='meetingImport')return confirmWorkbook(f,a,err);
  if(a==='handoffReviewer'){p.confirmed=fd.has('confirmed');p.reviewer=Number(p.reviewer)}
  if(a==='adopt')p.task=+p.destination;
  if(a==='output')p.checked=fd.getAll('checked');
  if(a==='search'){
    if(!hasTaskList()){resetTaskFilters();page='tasks'}
    search=p.search.trim();
    historyAll=true;close();await refresh();
    if(page==='home')$('.personal')?.scrollIntoView({block:'start'});
    return;
  }
  if(a==='edit'||a==='create'||a==='meetingPublish'){
    p.helpers=f.meta?.helpers??fd.getAll('helpers').map(Number);
    p.goals=fd.getAll('goals').map(Number);
    p.grant=fd.has('grant');
    p.fileRequired=!!p.fileRequired;
  }
  saving=true;e.submitter?.setAttribute('disabled','');err.textContent='';
  try{
    if(Object.hasOwn(p,'confirm')){
      if(p.confirm!==p.password)throw Error('两次输入的密码不一致。');
      if([...p.password].length<15)throw Error('密码至少需要 15 个字符。');
    }
    if(['login','register','activate'].includes(a))return await signSubmit(f,p);
    if(a==='password'||adminActions.includes(a))return await submitAccount(f,p);
    const body=new FormData();delete p.files;
    body.set('data',JSON.stringify(p));
    for(const file of f.attachments||fd.getAll('files'))if(file.size)body.append('files',file);
    const isIssue=a.startsWith('issue-');
    const isFile=a.startsWith('file-');
    const r=await request(isFile?'files':isIssue?'issues':'action',body);if(!r)return;
    if(a==='meetingPublish'||a==='meetingNew'||a==='meetingRevise')resetMinutes();
    const reopen=cur,origin=taskOrigin;
    f.afterSave?.();
    close();
    try{await refresh()}catch{return notify('已保存，列表刷新失败，请刷新后查看。')}
    if(isFile)return notify(fileFeedback[a]);
    if(isIssue)return await issuePage.saved(r.issue,a.slice(6),p.asUser);
    if(r.schedule&&a==='create'){
      scheduleList(r.schedule);
      return notify((r.created?'首期已创建 '+r.created+' 项':'定时任务已启用')+'，下次创建 '+r.nextAt.replace('T',' '));
    }
    if(a==='create'&&r.tasks?.length>1){
      return pop('已发布 '+r.created+' 项独立任务',rows(r.tasks.map(task).filter(Boolean)));
    }
    const completed=a==='output'&&task(p.task)?.status==='done';
    if(f.returnHome){
      returnToRow(origin);
      if(a==='output'&&task(p.task)?.status==='review')return notify('已提交，等'+preferred(personOf(task(p.task).reviewer))+'验收');
      return completed?celebrate():notify(success[a]||'已保存');
    }
    if(f.returnToList&&(a==='delete'||hasTaskList()))return tableSaved(r,a);
    if(f.resumeTalk){await openTalk(f.resumeTalk);if(completed)celebrate();else notify(success[a]||'已保存');return}
    if(r.task&&task(r.task)){taskOrigin=origin;detail(r.task)}
    if(r.meeting)openMinute(r.meeting);
    if(a==='plan'&&reopen)detail(reopen);
    if(completed)celebrate();else notify(r.created?'已发布 '+r.created+' 项任务':success[a]||'已保存');
  }catch(ex){
    if(a.startsWith('file-')&&[403,409].includes(ex.status)){
      close();
      try{await refresh()}catch{}
      return notify(ex.message);
    }
    if(a.startsWith('issue-')&&ex.status===409){
      try{await refresh()}catch{}
      if(a==='issue-create'&&issuePage.syncPolicy(f))ex.message='管理员刚更新了分配设置，已保留你的内容和附件。请核对新设置后再次确认。';
    }
    if(['edit','editBasics','delete','visibility','handoffReviewer'].includes(a)&&ex.status===403){
      close();
      try{await refresh()}catch{}
      return notify(ex.message);
    }
    if((a==='editGoal'||a==='deleteGoal'||a==='meetingDelete')&&ex.status===409){
      try{await refresh()}catch{}
    }
    if(f.returnToList&&ex.status===409){
      // Keep typed changes available for copying while refreshing the list behind the form.
      try{await refresh();ex.message='任务已更新。请关闭此窗口，在最新列表中重新操作。'}catch{}
    }
    if(err?.isConnected){err.textContent=ex.message;err.scrollIntoView({block:'center'})}else notify(ex.message)
  }
  finally{saving=false;e.submitter?.removeAttribute('disabled')}
});
// Auto-start at most once per five minutes per tab. Manual retry remains available
// after denial, logout, or in a webview without sessionStorage.
const wecomPause='soluna.wx.pauseUntil';
function pauseAutoLogin(){
  try{sessionStorage.setItem(wecomPause,String(Date.now()+300000));return true}catch{return false}
}
setInterval(()=>{if(S&&!dialog.open&&!document.hidden&&!saving)refresh(true).catch(()=>{})},30000);
refresh().then(()=>{
  const result=new URLSearchParams(location.search).get('wecom');
  if(result==='failed')history.replaceState(null,'','/'+location.hash);
  if(S){
    if(S.wecomOnly)try{sessionStorage.removeItem(wecomPause)}catch{}
    return;
  }
  if(!loginMethods.wecomOnly||loginMethods.wecomPair||location.pathname==='/admin')return;
  if(result==='failed'){
    pauseAutoLogin();
    return notify(loginMethods.direct?'企微登录未完成，请核对应用可见范围和成员状态。':'企业微信登录未完成，请重试或联系管理员核对员工绑定。');
  }
  if(!loginMethods.wecom||!/wxwork/i.test(navigator.userAgent))return;
  try{if(Number(sessionStorage.getItem(wecomPause))>Date.now())return}catch{return}
  if(pauseAutoLogin())location.replace('/auth/wecom'+wecomEntryQuery());
}).catch(()=>{app.innerHTML='<main class="signin"><div class="signBox">服务暂时不可用，请稍后刷新。<a class="btn outline" href="">刷新</a></div></main>'});
