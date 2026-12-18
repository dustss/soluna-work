let canApply=false,localDemo=false,accountTab='users',loginMethods={};
const phoneField=(login='')=>`<label>手机号<input name="login" type="tel" autocomplete="tel" inputmode="numeric" pattern="1[3-9][0-9]{9}" title="仅填 11 位大陆手机号，无需区号" placeholder="11 位手机号" value="${esc(login)}" required></label>`;
const passwordFields=()=>`<label>设置密码<input type="password" autocomplete="new-password" name="password" required maxlength="128" placeholder="至少 15 个字符，可用一句话"></label>
  <label>确认密码<input type="password" autocomplete="new-password" name="confirm" required maxlength="128" placeholder="再次输入密码"></label>`;
function signPage(action,content,button,link=''){
  app.innerHTML=`<main class="signin"><div class="signBox">${logo}
    <form data-action="${action}">${content}<div role="alert" class="error"></div>${button?`<button class="btn primary wide">${button} ${ic('ArrowRight')}</button>`:''}${link}</form></div></main>`;
}
const backToLogin=()=>btn('返回登录','backLogin','','ghost','ArrowLeft');
function login(demo=false,accepting=false,loginValue='',methods=loginMethods){
  workflowPage.reset();
  close();S=me=null;seq++;historyAll=false;page='home';search='';person=null;tab=mode='all';resetBoard();
  localDemo=demo;canApply=accepting;resetMinutes();document.title='登录 · 任务驿站';
  if(demo)return signPage('demo',demoGate(),'');
  loginMethods=methods;
  const primary=methods.adminLogin&&location.pathname==='/admin';
  if(methods.wecomOnly&&!primary){
    const admin=methods.adminLogin?'<a class="btn ghost wide" href="/admin">管理员登录</a>':'';
    if(methods.wecomPair)return signPage('wecom',`<h1>关联员工账号</h1>
      <p>企微身份已验证。请在 10 分钟内将本次关联码当面或通过企微私聊交给主管理员，请勿发到群里。</p>
      <div class="tempBox"><code id="wecomPair">${esc(methods.wecomPair)}</code></div>
      <p>管理员确认后，点击下方按钮。关联码过期也可点击重新获取。</p>`,'',
      btn('重新登录','wecomLogin','','primary wide')+admin);
    const entry=methods.wecom?btn('企业微信登录','wecomLogin','','primary wide'):'';
    const hint=methods.direct?'使用企业微信登录，首次进入会自动建立成员账号。':methods.adminLogin?'请使用企业微信登录。首次使用需要由主管理员关联员工账号。':'请使用已绑定的企业微信账号。';
    return signPage('wecom','<h1>登录工作区</h1><p>'+(entry?hint:'企业微信登录暂不可用，请联系管理员。')+'</p>','',entry+admin);
  }
  signPage('login',`<h1>${primary?'管理员登录':'登录工作区'}</h1><p>${primary?'仅限指定的主管理员使用原手机号和密码。':'使用已开通的手机号和密码'}</p>
    <label>手机号<input name="login" type="tel" autocomplete="username" autocapitalize="off" spellcheck="false" inputmode="numeric" pattern="1[3-9][0-9]{9}" title="仅填 11 位大陆手机号，无需区号" placeholder="11 位手机号" value="${esc(loginValue)}" required></label>
    <label>密码<input type="password" name="password" autocomplete="current-password" maxlength="150" required placeholder="请输入登录密码"></label>`,'登录',
    primary?'<a class="btn ghost wide" href="/">返回企业微信登录</a>':`<div class="between authfoot">${accepting?btn('员工注册','signup','','ghost','UserRoundPlus'):'<small>注册暂时关闭</small>'}${btn('忘记密码？','forgot','','ghost')}</div>`);
}
function signup(){
  if(!canApply||localDemo)return;
  signPage('register',`<h1>员工注册</h1><p>请填写本人信息。管理员核实并通过后，你就可以登录。</p>
    <div class="pair">${input('真实姓名','name','','text',true,'请输入姓名')}${input('部门或职能（选填）','team','','text',false,'例如 采购')}</div>
    ${phoneField()}${passwordFields()}`,'提交注册申请',backToLogin());
}
function waitForApproval(loginValue,submitted=false){
  signPage('waiting',`<div class="statusicon">${ic('Hourglass')}</div><h1>${submitted?'注册请求已提交':'申请正在审核'}</h1>
    <p>${submitted?'新申请由管理员核对后开通。已注册或已申请过的手机号会保留原密码。':'请联系管理员核对本人身份和手机号。审核通过后，使用刚才的手机号和密码登录。'}</p>`,'',
    btn('返回登录','backLogin',loginValue,'primary wide','ArrowLeft'));
}
async function signSubmit(f,p){
  if(p.action==='register'){
    if(await request('register',{login:p.login,password:p.password,name:p.name,team:p.team}))
      waitForApproval(p.login,true);
    return;
  }
  const creds=p.action==='activate'?{...f.temporary,newPassword:p.password,name:p.name}:{login:p.login,password:p.password};
  const response=await request('login',creds);
  if(!response)return;
  if(response.pending)return waitForApproval(creds.login);
  if(response.changeRequired){
    signPage('activate',`<h1>设置新密码</h1><p>临时密码验证通过。请先为自己的账号设置新密码。</p>
      <input type="hidden" autocomplete="username" name="login" value="${esc(creds.login)}">
      ${response.needsProfile?input('姓名','name','','text',true,'请输入你的姓名'):''}${passwordFields()}`,'保存并登录',backToLogin());
    app.querySelector('form').temporary=creds;
    return;
  }
  f.reset();delete f.temporary;
  await refresh();
}
const showDate=t=>new Date(t+28800000).toISOString().slice(0,16).replace('T',' ');
const acct=id=>S.accounts?.find(a=>a.id===Number(id));
const canManage=p=>!S.direct&&!S.preparing&&p.id!==me.id&&(!S.wecomTeam||(!acct(p.id)?.primary&&(!p.manager||S.localAdmin)));
function wecomTools(p,t){
  const actions=[];
  if(S.localAdmin&&t.primary)actions.push(btn('修改密码','password','','ghost','KeyRound'));
  if(S.localAdmin&&!t.pinned){
    if(!t.linked&&p.active)actions.push(btn('关联企微','bindWx',p.id,'outline'));
    if(t.linked){
      if(!t.primary&&p.active)actions.push(btn(p.manager?'取消管理员':'设为管理员','wxManager',p.id,'outline'));
      actions.push(btn('解除关联','unbindWx',p.id,'ghost'));
    }
  }
  if(canManage(p))actions.push(p.active?btn('编辑','editAccount',p.id,'ghost')+btn('停用','disable',p.id,'ghost urgent'):btn('恢复账号','enable',p.id,'outline'));
  return actions.join('')||'<small>受保护</small>';
}
const registrationNotice=()=>S.applications?.length?`<div class="guide requestsBanner">${ic('UserRoundPlus')}<b>${S.applications.length} 份员工注册申请待审核</b>${btn('去审核','registrations','','outline','ArrowRight')}</div>`:'';
function directAccounts(){
  if(S.preparing){
    const detail=S.canPrepareDirect?
      (S.prepared?'已核对本人企微身份，确认在十分钟内有效。切换由运维另行执行。':'请用当前绑定的同一企微账号再次登录，核对主管理员身份。'):
      '账号维护暂时关闭。只有原主管理员使用已绑定的企微身份进入时，才可核对身份。';
    return title('切换前核对',detail)+
      (S.canPrepareDirect?btn('核对本人企微身份','prepareDirect','','primary','ShieldCheck'):'');
  }
  const members=S.accounts.map(a=>{
    const p=personOf(a.id),role=a.primary?'主管理员':p.manager?'管理员':'成员';
    const action=S.canAssign&&!a.primary&&a.signed&&a.status===1?btn(p.manager?'取消管理员':'设为管理员','directRole',p.id,'outline'):'';
    return `<div class="accountRow">${avatar(p.id)}<div class="accountWho"><b>${esc(p.name)}${me.id===p.id?'（我）':''}</b>
      <small>站内编号 #${p.id} · ${role} · ${a.status===0?'范围待核实':a.signed?'已登录':'未登录'}</small>
      <small>${esc(p.team||'未返回部门')}</small></div><div class="accountTools">${action}</div></div>`;
  });
  const sync=S.canAssign?btn('同步企微成员','syncDirectory','','primary','Users'):'';
  const last=S.lastSync;
  const report=last?`<p>最近同步 ${when(last.at)} · 可见 ${last.visible} 人 · 新增 ${last.added} 人 · 已归档 ${S.archived} 人 · 待核实 ${last.unverified} 人</p>`:'';
  const tree=S.departments?.length?'<details class="card"><summary>企微部门 · '+S.departments.length+'</summary>'+
    S.departments.map(d=>'<p>'+esc(d.name||'企微部门 #'+d.id)+(d.parent?' · 上级 '+esc(S.departments.find(p=>p.id===d.parent)?.name||'#'+d.parent):'')+'</p>').join('')+'</details>':'';
  return title('企微成员',`共 ${members.length} 人。已同步的成员可在首次登录前接收任务。`,sync)+
    '<div class="guide"><div>仅同步应用可见成员。明确退出企业的成员将归档，任务历史保留。无姓名时请通过企微核对站内编号。'+report+'</div></div>'+tree+
    '<section class="card accountCard">'+members.join('')+'</section>';
}
function accounts(){
  if(S.direct||S.preparing)return directAccounts();
  const apps=S.applications;
  const tabs=[['users','员工列表',S.accounts.length],['requests','注册审核',apps.length],['candidates','待核对名单',S.candidates.length],['audit','操作记录','']];
  if(S.wecomTeam){
    tabs.splice(1,1);
    if(accountTab==='requests')accountTab='users';
  }
  const active=S.people.filter(p=>p.active),pending=active.filter(p=>S.wecomTeam?!acct(p.id)?.linked:acct(p.id)?.expires);
  const status=S.wecomTeam?`已关联企微 ${active.length-pending.length} 人 · 待关联 ${pending.length} 人`:`已改密 ${active.length-pending.length} 人 · 待改密 ${pending.length} 人`;
  const heading=title('员工管理',`共 ${S.accounts.length} 人 · ${status} · 已停用 ${S.accounts.length-active.length} 人`,
    '<div class="staffButtons">'+btn('导入企微员工','staffImport','','outline','FileUp')+btn('新增员工','member','','primary','UserRoundPlus')+'</div>');
  const options=`<div class="filters">${tabs.map(([key,label,n])=>btn(label+' '+n,'accountTab',key,key===accountTab?'chosen':'')).join('')}</div>`;
  const setting=S.wecomTeam?'':btn(S.accepting?'注册已开启':'注册已关闭','registrationSetting','','ghost','Settings');
  let content='';
  if(accountTab==='requests'){
    content=apps.map(a=>`<div class="accountRow"><span class="avatar">${ic('UserRound')}</span>
      <div class="accountWho"><b>${esc(a.name)}</b><small>${esc(a.team||'未填写部门')} · ${showDate(a.submitted)}</small></div>
      <span>${esc(a.login)}</span><div class="accountTools">${btn('驳回','decline',a.id,'ghost')+btn('审核','approve',a.id,'primary','ShieldCheck')}</div></div>`).join('')||empty('暂无待审核的注册申请','CircleCheck');
  }else if(accountTab==='candidates'){
    content=`<div class="guide subguide"><p class="grow">${S.wecomTeam?'为在职员工创建账号，再关联本人企微。':'名单只供核对。可直接为本人创建账号，也可以等员工注册后关联。'}</p>${btn('补录名单','candidate','','outline','Plus')}</div>`+
      (S.candidates.map(c=>`<div class="accountRow"><span class="avatar">${esc(c.name.slice(-2))}</span><div class="accountWho"><b>${esc(c.name)}</b><small>${esc(c.team)}</small></div>
      <div class="accountTools">${btn('为其开户','member',c.id,'outline','UserRoundPlus')}</div></div>`).join('')||empty('没有待核对人员','CircleCheck'));
  }else if(accountTab==='audit'){
    content=S.audit.map(a=>`<div class="accountRow"><div class="accountWho"><b>${esc(a.action)}</b><small>${esc(a.label)}</small></div>
      <span class="muted">${a.actor?esc(personOf(a.actor).name):'服务器维护'} · ${when(a.at)}</span></div>`).join('')||empty('暂时没有账号变更记录','ClipboardList');
  }else{
    content=staffFilters()+S.people.map(p=>{
      const t=acct(p.id);
      const badge=!p.active?['todo','已停用']:S.wecomTeam?(t.linked?['done','已关联企微']:['attentiontag','待关联']):t.expires?['attentiontag',t.expires>Date.now()?'待改密':'临时密码已过期']:['done','已启用'];
      const kind=t.primary?'主管理员':p.manager?'管理员':'成员';
      const tools=S.wecomTeam?wecomTools(p,t):me.id===p.id?btn('修改密码','password','','ghost','KeyRound'):!canManage(p)?'<small>受保护</small>':
        p.active?btn('编辑','editAccount',p.id,'ghost')+btn('重置密码','reset',p.id,'outline','KeyRound')+btn('停用','disable',p.id,'ghost urgent'):btn('恢复账号','enable',p.id,'outline');
      return `<div class="accountRow" data-person="${p.id}" data-mode="${!p.active?'off':(S.wecomTeam?!t.linked:t.expires)?'pending':'active'}">${avatar(p.id)}<div class="accountWho"><b>${esc(p.name)}${me.id===p.id?'（我）':''}</b><small>${esc(p.team||'未填写部门')} · ${kind}</small></div>
        <span class="accountPhone">${esc(t.login)}</span><span class="tag ${badge[0]}">${badge[1]}</span><div class="accountTools">${tools}</div></div>`;
    }).join('')+'<div class="empty" id="staffEmpty" hidden>未找到匹配的员工</div>';
  }
  return heading+`<section class="card accountCard"><div class="between cardtop">${options}${setting}</div>${content}</section>`;
}
function rosterField(candidate=0){
  if(!S.candidates.length)return '';
  return sel('关联待核对名单（选填）','candidate',option('','不关联')+S.candidates.map(c=>option(c.id,c.name+' · '+c.team,candidate)).join(''));
}
const roleField=p=>`<label class="check"><input type="checkbox" name="manager" ${p?.manager?'checked':''}>设为管理员，可管理所有账号、审核注册及查看受限附件</label>`;
function accountForm(a,id){
  if(a==='prepareDirect'&&S.canPrepareDirect)
    return form(a,'核对本人企微身份','<p>切换后只有当前已绑定的本人企微账号保留管理员权限。旧员工和任务历史会保留。</p>'+
      '<label class="check"><input name="confirmed" type="checkbox" required>确认由本人担任主管理员</label>',{},'用同一企微账号核对');
  if(a==='directRole'&&S.canAssign){
    const row=acct(id),member=personOf(id);
    if(!row||row.primary)return;
    const elevate=!member.manager;
    return form(a,elevate?'设为管理员':'取消管理员',
      '<p>站内编号 #'+member.id+' · '+esc(member.name)+'</p>'+
      (elevate?'<p>管理员可处理团队任务、查看受限附件和会议资料，不能指定其他管理员。</p>':'<p>该成员将恢复普通权限。</p>')+
      '<label class="check"><input name="confirmed" type="checkbox" required>已通过本人企微核对站内编号，确认变更权限并让对方重新登录</label>',
      {person:member.id,manager:elevate,revision:row.revision},'确认变更');
  }
  if(S.direct||S.preparing)return;
  const b=S.applications.find(b=>b.id===+id),p=personOf(id);
  const identity=(name='',team='')=>input('姓名','name',name)+input(a==='candidate'?'部门或职能':'部门或职能（选填）','team',team,'text',a==='candidate');
  if(S.wecomTeam&&['bindWx','unbindWx','wxManager'].includes(a)){
    const row=acct(id),elevate=!p.manager;
    const who=`<div class="verifyBox"><b>${esc(p.name)} · ${esc(row.login)}</b><p>${esc(p.team)} · ${row.primary?'主管理员':p.manager?'管理员':'成员'}</p></div>`;
    const confirm=label=>`<label class="check"><input type="checkbox" name="confirmed" required>${label}</label>`;
    if(a==='bindWx')return form(a,'关联企微',who+
      '<p>请通过已知联系方式核对本人身份和手机号。只接受本人刚刚登录后显示的关联码。</p>'+
      '<label>8 位关联码<input name="code" autocomplete="off" inputmode="numeric" pattern="[0-9]{8}" maxlength="8" required></label>'+
      confirm(row.primary?'这是我本人企微上显示的关联码，确认关联自己的主管理员账号':p.manager?'已核实本人，确认此企微将获得原管理员权限':'已核实本人，确认关联此员工账号'),
      {person:p.id,expectedManager:!!p.manager},'确认关联');
    const meta={person:p.id,version:row.version};
    if(a==='unbindWx')return form(a,'解除企微关联',who+'<p>此人的企微登录会话将立即失效。员工资料、角色和历史任务保留。</p>'+confirm('确认解除当前关联'),meta,'解除关联');
    return form(a,elevate?'设为管理员':'取消管理员',who+
      (elevate?'<p>可管理团队、员工和受限附件。只有主管理员通过密码登录后可关联企微和分配管理员权限。</p>':'<p>将恢复普通成员权限。</p>')+
      confirm('确认修改权限并让该成员重新登录'),{...meta,manager:elevate},'确认修改');
  }
  switch(a){
    case 'registrationSetting':return form(a,S.accepting?'关闭员工注册':'开启员工注册',S.accepting?'登录页将隐藏注册入口。已提交的申请仍可审核，已有账号可正常登录。':'登录页将显示员工注册入口。所有申请均需审核。',{open:!S.accepting},S.accepting?'关闭注册':'开启注册');
    case 'candidate':return form(a,'补录待核对人员',identity());
    case 'member':{
      const c=S.candidates.find(c=>c.id===+id);
      if(S.wecomTeam)return form(a,'新增员工',rosterField(c?.id)+identity(c?.name,c?.team)+phoneField()+
        '<p>创建后由主管理员核实本人身份并关联企微。</p>',{},'创建员工账号');
      return form(a,'新增员工',rosterField(c?.id)+identity(c?.name,c?.team)+phoneField()+roleField()+
        '<p>账号创建后会生成一份 24 小时有效的临时密码。请直接交给本人。</p>',{},'创建并生成临时密码');
    }
    case 'approve':{
      const matching=S.candidates.filter(c=>c.name===b.name);
      const c=matching.length===1?matching[0]:null;
      const hint=matching.length?'名单中有同名人员，请核对是否为同一人。':'名单里没有同名记录，确认在岗后仍可开通。';
      return form(a,'审核注册申请',`<div class="verifyBox"><b>${esc(b.name)} · ${esc(b.login)}</b><p>${esc(b.team||'未填部门')} · ${showDate(b.submitted)}</p></div>
        <p>系统没有发送短信。请当面或通过已知联系方式核实申请人。${hint}</p>`+
        rosterField()+identity(b.name,b.team||c?.team)+
        '<label class="check"><input type="checkbox" name="confirmed" required>我已核对在岗身份、手机号和本次申请</label>',{application:b.id},'通过并开通成员账号');
    }
    case 'decline':return form(a,'驳回注册申请',`<p>确认驳回 ${esc(b.name)}（${esc(b.login)}）的申请？本次申请资料会移除，员工可以重新提交。</p>`,{application:b.id},'确认驳回');
    case 'editAccount':
      if(S.wecomTeam)return form(a,'编辑成员资料',identity(p.name,p.team)+phoneField(acct(id).login)+'<p>编辑资料会保留原有企微关联。人员更替请停用旧账号并新建员工。</p>',{person:p.id},'保存修改');
      return form(a,'编辑成员账号',identity(p.name,p.team)+phoneField(acct(id).login)+roleField(p)+'<p>变更手机号或角色时，系统会退出原有会话并生成新的临时密码。</p>',{person:p.id},'保存修改');
    case 'enable':case 'reset':
      if(S.wecomTeam)return form(a,'恢复账号',`<p>确认恢复 ${esc(p.name)} 的原账号与已有企微关联？</p>`,{person:p.id},'恢复账号');
      return form(a,a==='enable'?'恢复账号':'重置密码',`<b>${esc(p.name)} · ${esc(acct(id).login)}</b><p>旧密码和所有已登录设备会立即失效。请核实本人身份，再单独交付新临时密码。</p>`,{person:+id},'生成临时密码');
    case 'disable':return form(a,'停用账号',`<p>停用后，${esc(p.name)} 将立即退出所有设备，已完成的任务和贡献记录会保留。</p>`,{person:+id},'确认停用');
  }
}
const adminActions=['prepareDirect','directRole','bindWx','unbindWx','wxManager','member','candidate','approve','decline','editAccount','enable','disable','reset','registrationSetting'];
function revealTemporary(r){
  pop('临时密码已生成',`<b>${esc(r.name)} · ${esc(r.login)}</b><div class="tempBox"><code>${esc(r.temporary)}</code>${btn('复制','copyTemporary','','outline')}</div>
    <p>有效期至 ${showDate(r.expires)}（北京时间）。员工请用手机号和此密码登录，设置新的个人密码后方可进入协作台。</p>
    <div class="warnbox">密码仅本次显示，请私下交给本人。关闭后若未保存，需要重新生成。</div><div class="foot">${btn('完成','close','','primary wide')}</div>`);
}
async function submitAccount(f,p){
  const a=p.action;
  if(['prepareDirect','directRole','approve','bindWx','unbindWx','wxManager'].includes(a))p.confirmed=!!p.confirmed;
  if(a==='member'||a==='editAccount')p.manager=!!p.manager;
  if(p.candidate)p.candidate=Number(p.candidate);
  delete p.confirm;
  const r=await request('account',p);
  if(!r)return;
  close();
  if(a==='prepareDirect'&&r.url)return location.assign(r.url);
  if(r.signout){if(S.wecomTeam)return location.replace('/admin');login(false,canApply);notify('密码已更新，请重新登录');return}
  if(a==='member')accountTab='users';
  if(r.temporary)revealTemporary(r);
  else notify(({directRole:'已更新管理员权限，请对方重新登录',bindWx:'已关联，请本人重新通过企微登录',unbindWx:'已解除关联',wxManager:'角色已更新，请本人重新登录',approve:'已通过申请，员工可以登录',decline:'已驳回申请',disable:'账号已停用',enable:'账号已恢复'})[a]||'已保存');
  try{await refresh()}catch{notify('已保存，请稍后刷新查看')}
}
document.addEventListener('change',e=>{
  if(e.target.name!=='candidate'||!e.target.value)return;
  const row=S.candidates.find(c=>c.id===Number(e.target.value)),f=e.target.form;
  if(row&&f.dataset.action==='member')f.elements.name.value=row.name;
  if(row)f.elements.team.value=row.team;
});
