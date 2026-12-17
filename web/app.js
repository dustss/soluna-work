const $=s=>document.querySelector(s),app=$('#app'),dialog=$('#dialog');
let S,me,page='home',period='morning',cur=0,tab='all',mode='all',person=0,search='',timer,historyAll=false,saving=false,seq=0;
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ic=(n,cls='')=>`<svg class="ic ${cls}" aria-hidden="true"><use href="/icons.svg#${n}"/></svg>`;
const btn=(name,a,id='',style='',icon='')=>`<button type="button" class="btn ${style}" data-a="${a}" data-id="${esc(id)}">${icon?ic(icon):''}${esc(name)}</button>`;
const ico=(title,a,n,id='')=>`<button type="button" aria-label="${title}" title="${title}" class="icon" data-a="${a}" data-id="${id}">${ic(n)}</button>`;
const logo='<div class="logo"><img src="/station.svg" alt=""><span>任务驿站<small>QUEST STATION</small></span></div>';
const labels={report:'总结汇报',commit:'承诺支持',dispatch:'安排资源',grant:'授权自验',relation:'调整关联',adopt:'采用成果',impact:'上游延期',handoff:'任务交接',available:'输入已到位',input:'发起任务',edit:'调整任务',progress:'更新进展',material:'提供材料',output:'提交成果',accept:'验收通过',return:'退回补充',comment:'讨论',decision:'记录决定',help:'请求协作',extension:'申请延期',resolve:'处理完成',reject:'未批准',withdraw:'撤回申请',thanks:'感谢',recognize:'认可贡献',question:'提出问题'};
Object.assign(labels,{delete:'删除任务',restore:'恢复任务'});
const stages={todo:'待开始',doing:'进行中',review:'待验收',done:'已完成'};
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
function dueLabel(value){
  const day=deadlines.day(value);
  if(day===date())return '今天';
  return day.slice(0,4)===date().slice(0,4)?day.slice(5):day;
}
const open=t=>t&&['todo','doing'].includes(t.status),mine=t=>t.owner===me.id||t.helpers.includes(me.id),late=t=>open(t)&&deadlines.passed(t.due,S.now);
const pending=id=>S.requests.filter(r=>r.status==='open'&&(!id||r.task===id));
const status=t=>`<span class="tag ${t.status}">${stages[t.status]}</span>`;
const title=(t,sub,more='')=>`<div class="head"><div><h1>${esc(t)}</h1><p>${esc(sub)}</p></div>${more}</div>`;
const empty=(label,icon='CircleCheck',extra='')=>`<div class="empty">${ic(icon)}<p>${esc(label)}</p>${extra}</div>`;
const panel=(label,body,side='',cls='')=>`<section class="card ${cls}"><div class="between cardtop"><h2>${label}</h2>${side}</div>${body}</section>`;
const item=(e)=>`<button class="feedrow" data-a="task" data-id="${e.task}">${avatar(e.actor)}<div><b>${nameOf(e.actor)}</b> ${labels[e.kind]}<p>${esc(task(e.task)?.title)}</p><small>${when(e.at)}</small></div></button>`;
const notify=msg=>{let el=$('#toast');(dialog.open?dialog:document.body).append(el);el.textContent=msg;el.hidden=false;clearTimeout(timer);timer=setTimeout(()=>el.hidden=true,3500)};
function close(){document.body.append($('#toast'));dialog.close();dialog.className='';dialog.innerHTML='';cur=0}
function show(html,drawer=false){
  document.body.append($('#toast'));dialog.className=drawer?'drawer':'';
  dialog.innerHTML=html;
  if(!dialog.open)dialog.showModal();dialog.scrollTop=0;
}
async function request(path,body,signal){
  const res=await fetch('/api/'+path,{signal,method:body?'POST':'GET',headers:{'X-Soluna':'1',...(body instanceof FormData?{}:{'Content-Type':'application/json'})},body:body instanceof FormData?body:body?JSON.stringify(body):undefined});
  const obj=await res.json();
  if(res.status===401){login(obj.demo,obj.accepting,'',{direct:obj.direct,wecom:obj.wecom,wecomOnly:obj.wecomOnly,wecomPair:obj.wecomPair,adminLogin:obj.adminLogin});return null}
  if(!res.ok)throw Object.assign(Error(obj.error||'请求未完成'),{status:res.status});return obj;
}
async function refresh(quiet=false){
  const n=++seq;
  const flows=page==='workflows'||!S&&location.hash==='#workflows';
  const r=await request('state?history='+(historyAll||taskTableActive()||flows?'all':'recent')+(flows?'&workflows=1':'')+'&v='+(quiet&&S?encodeURIComponent(S.ver):''));
  if(!r||r.same||seq!==n||quiet&&(dialog.open||saving||workflowPage.busy()))return;
  if(!S&&r.workflows&&location.hash==='#workflows')page='workflows';
  if(!S){period='morning';if(r.meetings&&location.hash==='#minutes')page='minutes';if(r.accounts&&location.hash==='#employees')page='accounts'}
  if((S&&(S.employeeView!==r.employeeView||S.me!==r.me))||(['accounts','manage','minutes'].includes(page)&&!r.accounts&&!r.demo)){
    workflowPage.reset();
    close();page='home';tab=mode='all';person=0;search='';historyAll=false;resetMinutes();resetBoard();
  }
  const previousId=S?.events[0]?.id||0;
  const recent=quiet&&S?.me===r.me?r.events.filter(e=>e.id>previousId&&e.actor!==r.me&&e.target===r.me&&
    ['accept','recognize','thanks','adopt'].includes(e.kind)):[];
  S=r;stateReceivedAt=Date.now();me=personOf(r.me);if(S.accepting!==undefined)canApply=S.accepting;render();
  if(typeof S.wecomMatched==='boolean'){
    pop('企微身份核对',S.wecomMatched?'企微身份与当前账号匹配。你仍在使用账号密码登录。':
      '未能确认企微身份与当前账号匹配，请核对应用可见范围和员工绑定。登录方式未变。');
  }
  if(recent.length>1)notify('收到 '+recent.length+' 条新反馈，可在工作消息中查看');
  if(recent.length===1){
    const e=recent[0],who=preferred(personOf(e.actor)),where='「'+task(e.task).title+'」';
    const feedback={accept:where+'已通过验收，成果已归档',adopt:who+'将你的成果用于'+where,
      thanks:who+'在'+where+'中向你致谢',recognize:who+'在'+where+'中'+(eventOf(e.source)?.kind==='question'?'采纳了你的问题':'认可了你的协作')};
    notify(feedback[e.kind]);
  }
}
function alerts(){return S.events.filter(e=>e.actor!==me.id&&(e.target===me.id||me.manager&&['help','extension'].includes(e.kind)))}
function render(){
  const restoreTable=rememberTaskTable();
  stationShell({home,manage,accounts,minutes:minutesPage,tasks:taskList,team,goals,outputs,workflows:workflowPage.view});
  if(page==='workflows')workflowPage.mount();
  restoreTable?.();
}
function rows(ts,plan=false){
  if(!ts.length)return empty('这里暂时没有任务','ListChecks');
  return ts.map(t=>{
    const marked=S.focus.includes(t.id),last=S.events.find(e=>e.task===t.id&&['progress','material','return','output'].includes(e.kind));
    const issues=pending(t.id);
    return `<article class="row">${plan&&open(t)?ico(marked?'移出今日':'加入今日','focus','Star',t.id).replace('class="icon"','class="icon '+(marked?'gold':'')+'"'):avatar(t.owner)}
    <button class="rowbody" data-a="task" data-id="${t.id}"><div class="rowtitle">${t.priority===1&&open(t)?ic('Flag','urgent'):''}${esc(t.title)}</div>
    <p>${issues.length?'<span class="warning">'+(issues.some(r=>r.kind==='extension')?'延期申请':'待协助')+' · </span>':''}${!plan?nameOf(t.owner)+' · ':''}${esc(last?.body||t.brief)}</p></button>
    <button class="due ${late(t)?'urgent':''}" data-a="task" data-id="${t.id}">${status(t)}<small>${t.status==='done'?when(t.finished):dueLabel(t.due)}${late(t)?' 已超期':''}</small></button>
    ${ico('查看任务','task','ChevronRight',t.id)}</article>`;
  }).join('');
}
function attention(review,reqs){
  return [...reqs.map(r=>{const t=task(r.task),e=S.events.find(e=>e.id===r.event);return `<button class="attention" data-a="task" data-id="${r.task}"><span class="tag attentiontag">${r.kind==='help'?(r.promised?'已承诺':'需要协助'):'延期申请'}</span><b>${esc(t?.title)}</b><p>${nameOf(r.applicant)} · ${r.promised?when(r.promised)+' 到位 · ':r.needed?when(r.needed)+' 前需要 · ':''}${esc(e?.body)}</p></button>`}),...review.map(t=>`<button class="attention" data-a="task" data-id="${t.id}">${status(t)}<b>${esc(t.title)}</b><p>${nameOf(t.owner)} · ${when(t.submitted)} 提交${t.reviewDue?' · '+when(t.reviewDue)+' 前验收':''}</p></button>`)].join('')||empty('当前没有待办事项','CircleCheck')
}
function taskInTab(t,key){
  switch(key){
    case 'all':return true;
    case 'due':return open(t)&&t.due.slice(0,10)<=date();
    case 'reviewMe':return t.status==='review'&&t.reviewer===me.id;
    case 'requests':return pending(t.id).some(r=>r.applicant===me.id);
    case 'active':return open(t);
    case 'dayDone':return t.owner===me.id&&t.status==='done'&&t.finished.startsWith(date());
    default:return t.status===key;
  }
}
function taskFilters(){
  const extra={dayDone:'今日完成',requests:'我的求助',reviewMe:'待我验收',active:'待推进'};
  return {all:'全部',todo:'待开始',doing:'进行中',due:'今天及逾期',review:'待验收',done:'已完成',...(extra[tab]?{[tab]:extra[tab]}:{})};
}
function taskList(){
  if(taskTableActive())return taskTable();
  const matches=t=>[t.title,t.brief,t.deliverable,t.criteria,t.materials,fullName(personOf(t.owner)),...S.events.filter(e=>e.task===t.id).map(e=>e.body)].join(' ').toLowerCase().includes(search.toLowerCase());
  const ts=S.tasks.filter(t=>(!person||t.owner===person||t.helpers.includes(person))&&(!search||matches(t))&&taskInTab(t,tab));
  const filters=taskFilters();
  return title('全部任务','浏览团队进度和交付记录。',btn(search?'搜索 · '+search:'搜索任务与讨论','search','','outline','Search'))+
    panel(`<div class="filters">${Object.entries(filters).map(([k,l])=>btn(l,'tab',k,k===tab?'chosen':'')).join('')}</div>`,rows(ts)+more(),`<select id="person" aria-label="筛选成员"><option value="0">全部成员</option>${peopleOptions(person)}</select>`)
}
function more(){return S.more?`<div class="foot">${btn('加载更早的记录','history','','outline','Archive')}</div>`:''}
function goals(){
  return title('经营目标','让每份交付都能找到对应的目标。',me.manager?btn('添加目标','goal','','primary','Plus'):'')+`<div class="stack">${S.goals.map(g=>{
    const ts=S.tasks.filter(t=>t.goals.includes(g.id)),n=g.done;
    return panel(ic('Target')+esc(g.name),`<div class="goal"><p>${esc(g.metric)}</p><progress value="${n}" max="${g.total||1}"></progress><small>${n} / ${g.total} 项关联工作已验收 · ${nameOf(g.owner)} 负责</small></div>`+(ts.length?rows(ts):''),btn('添加任务','forGoal',g.id,'outline','Plus'))
  }).join('')||empty('等待主管设定经营目标','Target')}${more()}</div>`
}
function team(){
  return title('团队成员','按专长、兴趣与协作习惯认识同事。',me.manager&&!S.direct&&!S.preparing?btn('添加成员','member','','primary','UserRoundPlus'):'')+`<div class="people">${S.people.filter(p=>p.active).map(p=>`<button class="card bio" data-a="profile" data-id="${p.id}">${avatar(p.id)}<h2>${nameOf(p.id)}</h2><p>${p.nickname?esc(p.name)+' · ':''}${esc(p.team)} · ${p.manager?'管理员':'成员'}</p><div>${tags(p.skills)}</div><p>${esc(p.intro||'尚未填写个人说明')}</p></button>`).join('')}</div>`;
}
const tags=v=>v.split(/[,，、\n]/).filter(Boolean).map(q=>`<span class="tag doing">${esc(q)}</span> `).join('');
function files(e){
  return S.files.filter(f=>f.event===e.id).map(f=>`<a class="file" href="/files/${f.id}" download>${ic(f.restricted?'Lock':'Paperclip')} ${esc(f.filename)} · ${Math.ceil(f.bytes/1024)} KB ${ic('Download')}</a>`).join('')
}
function pretty(v){
  return esc(v).replace(/https?:\/\/[^\s<>"']+/g,x=>`<a target="_blank" rel="noopener noreferrer" href="${x}">${x}</a>`);
}
const input=(label,key,val='',type='text',required=true,placeholder='')=>`<label>${label}<input type="${type}" name="${key}" value="${esc(val)}" placeholder="${esc(placeholder)}" ${required?'required':''} ${type==='number'?'min="0" max="1440"':''} ${type==='password'?'autocomplete="off"':''}></label>`;
const area=(label,key,val='',needed=true,placeholder='')=>`<label>${label}<textarea name="${key}" placeholder="${esc(placeholder)}" ${needed?'required':''}>${esc(val)}</textarea></label>`;
const option=(v,l,selected)=>`<option value="${v}" ${String(v)===String(selected)?'selected':''}>${esc(l)}</option>`;
const peopleOptions=(id,list=S.people)=>list.filter(p=>p.active).map(p=>option(p.id,fullName(p)+(S.direct?' · 站内 #'+p.id:' · '+p.team),id)).join('');
const sel=(label,k,opts)=>`<label>${label}<select name="${k}">${opts}</select></label>`;
const uploads=()=>`<label>附件 · 最多 6 个，合计 25 MB<input type="file" name="files" multiple></label><label class="check"><input type="checkbox" name="restricted">附件仅任务相关成员与管理者可见</label>`;
const tick=(key,label)=>`<label class="check"><input type="checkbox" name="${key}">${label}</label>`;
function form(a,title,fields,meta={},submit='确认'){
  const previous=cur;
  show(`<form data-action="${a}"><div class="dialogtop"><h2>${esc(title)}</h2><div class="grow"></div>${ico('关闭','close','X')}</div><div class="fields">${fields}<div class="error"></div></div><div class="footer">${btn('取消',previous?'task':'close',previous,'outline')}<button class="btn primary">${esc(submit)}</button></div></form>`);
  dialog.querySelector('form').meta={task:previous,...meta};
}

function eventForm(a,id){
  const src=S.events.find(e=>e.id===id),r=S.requests.find(r=>r.id===id);
  const t=task(cur);
  const prompts={progress:'今天的进展或下一步',output:'成果说明，可直接粘贴链接',help:'遇到什么阻塞，需要怎样的支持？',extension:'延期原因、影响及应对计划',question:'这个问题会影响什么决定？',decision:'决定、依据与下一步',material:'说明材料用途',recognize:'这项贡献带来了什么帮助？',thanks:'具体感谢对方的哪一点？',return:'需要补充的内容',resolve:'协调结果或审批意见',reject:'退回原因',withdraw:'撤回原因',accept:'验收意见（选填）'};
  const text=area(prompts[a]||'写下你的想法','body','',!['accept','material','progress','comment'].includes(a));
  const before=a==='extension'?input('申请延期至','proposed','','date'):['thanks','recognize'].includes(a)?`<div class="goodbox">${nameOf(src.actor)} · ${esc(src.body)}</div>`:['resolve','reject','withdraw'].includes(a)?'<p>'+esc(S.events.find(e=>e.id===r.event)?.body)+'</p>':'';
  const dest=['help','comment'].includes(a)?sel('通知同事（可选）','target',option('','默认通知')+peopleOptions(null,S.people.filter(p=>p.id!==me.id))):'';
  const minutes=['progress','output'].includes(a)?input('本次新增投入分钟数 · 仅供参考','minutes','','number',false,'选填'):'';
  const adjustReview=a==='resolve'&&r.kind==='extension'&&t.reviewDue&&deadlines.at(r.proposed)>t.reviewDue;
  const extra=a==='help'?input('最晚何时需要（可选）','needed','','datetime-local',false):adjustReview?
    input('同步调整验收期限','reviewDue','','datetime-local'):'';
  const proof=['accept','return'].includes(a)?'<div class="goodbox"><b>版本 #'+src.id+' · '+nameOf(src.actor)+'</b><p>'+pretty(src.body)+'</p>'+files(src)+'</div><b>'+(t.deliverable===t.criteria?requirementsLabel:'验收标准')+'</b><p class="bodytext">'+pretty(t.criteria)+'</p>':'';
  form(a,labels[a],proof+before+text+dest+extra+minutes+(['progress','output','comment','help','material','question','decision'].includes(a)?uploads():''),{source:id,request:id},a==='accept'?'通过验收':a==='output'?'确认提交':'确认');
  if(a==='extension')bindDeadline(dialog,t.due);
  if(adjustReview)dialog.querySelector('[name=reviewDue]').min=deadlines.at(r.proposed);
}
const pop=(name,body)=>show(`<div class="dialogtop"><h2>${esc(name)}</h2><div class="grow"></div>${ico('关闭','close','X')}</div><div class="inside">${body}</div>`);
function profile(id){
  const p=personOf(id);
  pop('个人说明书',`<div class="bio">${avatar(id)}<h2>${esc(p.name)}</h2>${p.nickname?`<div class="greeting">欢迎同事称呼我为 <b>${esc(p.nickname)}</b></div>`:''}<p>${esc(p.team)} · ${p.manager?'管理员':'成员'} ${S.direct?' · 站内编号 #'+p.id:acct(id)?' · '+esc(acct(id).login):''}</p></div>
  <h3>关于我</h3><p>${esc(p.intro||'还没填写')}</p><h3>专长与技能</h3><div>${tags(p.skills)||'—'}</div><h3>协作习惯</h3><p>${esc(p.habits||'—')}</p><h3>兴趣爱好</h3><p>${esc(p.interests||'—')}</p><div class="wrap foot">${btn('查看任务','filter',id,'outline')+(
  id===me.id?btn('编辑资料','editBio','','primary')+(S.demo||S.preparing||S.wecomOnly&&!S.localAdmin?'':btn('改密码','password','','outline'))+
    (S.canCheckWecom?btn('核对企微身份','wecomCheck','','outline'):'')+btn('退出登录','logout','','ghost','LogOut'):S.accounts&&canManage(p)?btn('编辑账号','editAccount',id,'outline')+(S.wecomTeam?'':btn('重置密码','reset',id,'ghost')):'')}</div>`)
}
async function act(a,id){
  if(a.startsWith('wf-'))return workflowPage.click(a.slice(3),id);
  if(a.startsWith('meeting'))return meetingClick(a,id);
  if(adminActions.includes(a)){
    if(S?.demo)return notify('请在正式空间管理成员');
    if(!S?.accounts)return;
    return accountForm(a,id);
  }
  switch(a){
    case 'toggleView':{
      if(!S?.canSwitch)return;
      const employee=!S.employeeView;
      saving=true;
      try{
        if(!await request('view',{employee}))return;
        close();page='home';tab=mode='all';person=0;search='';historyAll=false;
        await refresh();window.scrollTo(0,0);
        notify(employee?'已切换到员工视角，操作仍归你本人':'已返回管理视角');
      }finally{saving=false}
      return;
    }
    case 'syncDirectory':{
      if(!S?.canAssign||saving)return;
      saving=true;
      const button=app.querySelector('[data-a="syncDirectory"]');
      if(button){button.disabled=true;button.textContent='同步中…'}
      try{
        const r=await request('account',{action:'syncDirectory',confirmed:true});
        if(r){await refresh();notify(`同步完成，新增 ${r.added} 人，归档 ${r.archived} 人，待核实 ${r.unverified} 人，跳过 ${r.skipped} 人`)}
      }finally{saving=false;if(button){button.disabled=false;button.textContent='同步企微成员'}}
      return;
    }
    case 'handoffReviewer':{
      const t=task(id);
      if(!t?.pendingReviewer||!S.direct||t.creator!==me.id||!me.manager)return;
      const rows=S.people.filter(p=>p.active&&p.id!==t.owner);
      if(!rows.length)return notify('请先同步另一位可用的企微同事。');
      return form(a,'交接验收','<p>原验收人 '+nameOf(t.reviewer)+' 将保留在历史记录里。交接不会授予管理员权限。</p>'+
        sel('新验收人','reviewer',option('','请明确选择同事')+peopleOptions(null,rows))+
        '<label class="check"><input name="confirmed" type="checkbox" required>已核对新验收人的站内编号，确认此次交接</label>',
        {task:t.id,previous:t.reviewer,version:t.version},'确认交接');
    }
    case 'wecomLogin':return location.assign('/auth/wecom');
    case 'wecomCheck':{
      if(!S?.canCheckWecom)return;
      const flow=await request('wecom/check',{});
      if(flow?.url)location.assign(flow.url);
      return;
    }
    case 'signup':return signup();
    case 'backLogin':return login(localDemo,canApply,id);
    case 'forgot':return pop('忘记密码', '<p>请当面联系公司管理员核对身份，申请临时密码。用手机号和临时密码登录后，按提示设置新密码。临时密码 24 小时有效。</p><div class="foot">'+btn('知道了','close','','primary wide')+'</div>');
    case 'registrations':close();page='accounts';accountTab='requests';window.scrollTo(0,0);break;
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
    case 'nav':close();if(id==='accounts')accountTab=S.applications?.length?'requests':'users';page=id;person=0;search='';tab='all';window.scrollTo(0,0);if(id==='workflows')return refresh();break;
    case 'profile':return profile(+id);
    case 'task':
      if(!task(id)&&S.more){historyAll=true;await refresh()}
      return detail(+id);
    case 'plan':return planForm(+id);
    case 'pickDay':{
      const el=dialog.querySelector('[name=day]');el.value=id;el.oninput();return;
    }
    case 'boardTab':boardTab=id;arranging=false;break;
    case 'arrange':arranging=!arranging;break;
    case 'up':case 'down':return reorder(+id,a==='up'?-1:1);
    case 'output':return submitResult();
    case 'adoptTo':return adoptForm(+id);
    case 'adoptHere':return adoptForm(+id,cur);
    case 'chooseInput':return chooseInput(+id);
    case 'commit':return commitment(+id);
    case 'link':return linkForm(+id);
    case 'unlink':return removeLink(+id);
    case 'period':period=id;break;
    case 'tab':tab=id;if(taskTableActive())return updateTaskTable();break;
    case 'stat':page='tasks';person=me.id;search='';tab=id;break;
    case 'filter':close();page='tasks';person=+id;search='';tab='all';break;
    case 'search':if(taskTableActive())return $('#taskSearch').select();return form('search','搜索任务和协作记录',input('任务、姓名或讨论关键词','search',search,'search',false),{},'搜索');
    case 'history':historyAll=true;return refresh();
    case 'edit':return taskTableActive()?tableEditor(task(id)):compose(task(id));
    case 'deleteTask':return confirmTaskDelete(+id);
    case 'trash':return openTrash(+id);
    case 'restoreTask':return restoreTask(+id);
    case 'clearTaskFilters':tab='all';person=0;search='';return render();
    case 'split':return newTask(+id);
    case 'forGoal':return newTask(null,+id);
    case 'create':return taskTableActive()?tableEditor():page==='workflows'?compose():S.draftEnabled?conversationForm(null,null,'create'):compose();
    case 'conversation':return conversationForm(+id);
    case 'talks':return conversationHistory(+id);
    case 'openTalk':return openTalk(id);
    case 'myReport':return conversationForm(null,null,'daily','帮我总结今天的工作，列出已交付、遗留问题和明天的重点。');
    case 'talkHub':return talkHub();
    case 'knowledge':return knowledgeLibrary();
    case 'addKnowledge':return knowledgeEditor();
    case 'fromOutput':{
      const ev=eventOf(+id),t=task(ev.task);
      return knowledgeEditor(null,{title:t.title,body:ev.body,output:ev.id,sources:[{kind:'task',id:t.id,title:t.title+' · 成果 #'+ev.id}]});
    }
    case 'readKnowledge':return readKnowledge(id);
    case 'goal':return form('goal','新增经营目标',input('目标名称','name')+area('预期客户价值与衡量方式','metric'));
    case 'focus':await request('action',{action:a,task:+id,on:!S.focus.includes(+id)});return refresh();
    case 'evening':return form(a,'确认今日成果','提交、进展和工时已自动汇总。'+area('留给明天的备注 · 仅自己可见','body',S.reviews.find(r=>r.day===date())?.note,false,'需要别人协助时，请在任务中发起求助。'));
    case 'password':return form(a,'修改密码',input('原密码','current','','password')+passwordFields());
    case 'editBio':return form('profile','编辑个人说明书',input('欢迎同事称呼我为','nickname',me.nickname,'text',false,'例如 小林、Alice，留空则显示姓名')+area('个人介绍','intro',me.intro,false)+input('擅长的事 · 用顿号分隔','skills',me.skills,'text',false)+area('偏好的协作方式','habits',me.habits,false)+input('兴趣爱好','interests',me.interests,'text',false));
    case 'inbox':pop('工作消息',alerts().map(item).join('')||empty('暂时没有消息'));await request('action',{action:'read'});return refresh();
    default:if(labels[a])eventForm(a,+id);return;
  }
  render();
  if(taskTableActive()&&S.more)await refresh();
}
document.addEventListener('click',e=>{
  if($('aside.shown')&&!dialog.open&&!e.target.closest('aside')&&!e.target.closest('[data-a=menu]')){$('aside').classList.remove('shown');return}
  const b=e.target.closest('[data-a]');if(!b||saving)return;
  if(b.closest('aside'))b.closest('aside').classList.remove('shown');
  act(b.dataset.a,b.dataset.id).catch(e=>notify(e.message))
});
document.addEventListener('change',e=>{if(e.target.id==='person'){person=+e.target.value;taskTableActive()?updateTaskTable():render()}
  if(e.target.id==='roleFilter'){roleFilter=e.target.value;arranging=false;render()}});
document.addEventListener('keydown',e=>{
  if(!S||saving||dialog.open||e.ctrlKey||e.metaKey||e.altKey||e.target.matches('input,select,textarea'))return;
  if(e.key==='/'){e.preventDefault();act('search','')}
  if(e.key==='Escape')$('aside')?.classList.remove('shown');
});
dialog.addEventListener('cancel',e=>{e.preventDefault();if(!saving&&!$('#staffFinish'))close()});
document.addEventListener('submit',async e=>{
  e.preventDefault();if(saving)return;
  const f=e.target,fd=new FormData(f),a=f.dataset.action,err=f.querySelector('.error');
  const p={...Object.fromEntries(fd),...(f.meta||{}),action:a};
  const success={plan:'个人安排已保存，交付日期不变',adopt:'已采用，原作者可以看到这次使用',commit:'已记录承诺，待实际到位',create:'任务已发布',evening:'已保存今日回顾',accept:'验收通过，成果已归档',output:'成果已提交，等待验收',recognize:'已记录认可并通知对方',thanks:'已向对方致谢',help:'求助已发送',extension:'已提交主管审批，原截止日期保留'};
  if(a==='meetingUpload'||a==='meetingImport')return confirmWorkbook(f,a,err);
  if(a==='blocked')return detail(cur);
  if(a==='handoffReviewer'){p.confirmed=fd.has('confirmed');p.reviewer=Number(p.reviewer)}
  if(a==='adopt')p.task=+p.destination;
  if(a==='output'){p.checked=fd.getAll('checked');p.onsite=fd.has('onsite')}
  if(a==='search'){search=p.search.trim();page='tasks';tab='all';person=0;historyAll=true;close();return refresh()}
  if(a==='edit'||a==='create'||a==='meetingPublish'){
    p.helpers=fd.getAll('helpers').map(Number);
    p.goals=fd.getAll('goals').map(Number);
    if(f.elements.grant)p.grant=fd.has('grant');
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
    body.set('data',JSON.stringify(p));fd.getAll('files').filter(f=>f.size).forEach(f=>body.append('files',f));
    const r=await request('action',body);if(!r)return;
    if(a==='meetingPublish'||a==='meetingNew'||a==='meetingRevise')resetMinutes();
    const selfDone=a==='output'&&task(cur)?.mode==='self',reopen=cur;
    close();await refresh();
    if(f.returnToList&&taskTableActive())return tableSaved(r,a);
    if(f.resumeTalk){await openTalk(f.resumeTalk);if(selfDone)celebrate();else notify(success[a]||'已保存');return}
    if(r.task&&task(r.task))detail(r.task);
    if(r.meeting)openMinute(r.meeting);
    if(a==='plan'&&reopen)detail(reopen);
    if(selfDone)celebrate();else notify(r.created?'已发布 '+r.created+' 项任务':success[a]||'已保存');
  }catch(ex){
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
    if(result==='failed')notify('未能核对企微身份，未变更权限。');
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
  if(pauseAutoLogin())location.replace('/auth/wecom');
}).catch(()=>{app.innerHTML='<main class="signin"><div class="signBox">服务暂时不可用，请稍后刷新。<a class="btn outline" href="">刷新</a></div></main>'});
