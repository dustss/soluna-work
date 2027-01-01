// One address book with independent permissions for sync and role changes.
const wecomBook=(()=>{
  const dept=id=>S.departments.find(d=>d.id===id);
  const departmentName=id=>dept(id)?.name||'企微部门 #'+id;
  const label=(row,p)=>({2:'已禁用',4:'未激活'})[row.status]||(!p.active?'暂停访问':'');
  const role=(p,a)=>a?.primary?'主管理员':p.manager?'管理员':'成员';
  const names=ids=>ids.map(id=>personOf(id).name).join('、');
  const leader=(row,id)=>row.is_leader_in_dept?.[row.department.indexOf(id)]===1||dept(id)?.department_leader.includes(row.id);
  function detail(id){
    const row=S.directory.find(r=>r.id===id);
    if(!row)return;
    const p=personOf(id),own=id===me.id;
    const values=[
      ['姓名',p.name],['别名',row.alias],['英文名',row.english_name],['职务',row.position],
      ['主部门',row.main_department?departmentName(row.main_department):''],
      [row.main_department?'其他部门':'所属部门',row.department.filter(v=>v!==row.main_department).map(departmentName).join('、')],
      ['负责部门',row.department.filter(v=>leader(row,v)).map(departmentName).join('、')],
      ['直属上级',names(row.direct_leader)],['企微状态',label(row,p)]
    ];
    if(own){
      const c=S.myContact;
      values.push(['对外职务',c.external_position],['手机',c.mobile],['座机',c.telephone],
        ['企业邮箱',c.biz_mail],['邮箱',c.email],['办公地址',c.address]);
    }
    const fields=values.filter(([,v])=>v).map(([key,value])=>'<dt>'+key+'</dt><dd>'+esc(value)+'</dd>').join('');
    pop('企业微信资料',`<div class="wxIdentity">${avatar(id)}<div><h2>${esc(p.name)}</h2>
      <small>站内编号 #${id} · ${role(p,acct(id))}</small></div></div>
      <dl class="wxFacts">${fields}</dl>
      <p class="wxOrigin">${ic('RefreshCw')}资料来自企业微信，更新后由平台同步。</p>
      ${own&&S.remembered?'<p class="wxOrigin">此浏览器已开启保持登录，每次使用自动续期 30 天。退出登录后需重新扫码。</p>':''}
      <div class="wrap wxActions">${profileTasksButton(id)}
      ${own?btn('退出登录','logout','','ghost','LogOut'):''}</div>`);
  }
  function navigation(){
    const children=new Map(),groups=new Map([[0,new Set(S.directory.map(p=>p.id))]]);
    for(const d of S.departments){
      if(!children.has(d.parentid))children.set(d.parentid,[]);
      children.get(d.parentid).push(d);
      groups.set(d.id,new Set());
    }
    for(const row of S.directory)for(const id of row.department){
      let d=dept(id);
      while(d&&!groups.get(d.id).has(row.id)){
        groups.get(d.id).add(row.id);
        d=dept(d.parentid);
      }
    }
    const menu=[];
    const branch=(id,depth)=>{
      const name=id?departmentName(id):'全部成员',size=groups.get(id).size;
      const rows=children.get(id)||[];
      menu.push(option(id,'　'.repeat(Math.min(depth,6))+name+'（'+size+'）',0));
      const button=`<button type="button" data-dept="${id}" aria-pressed="${id===0}">
        ${ic(id?'FolderOpen':'Users')}<span>${esc(name)}</span><small>${size}</small></button>`;
      return '<li>'+button+(rows.length?'<ul>'+rows.map(d=>branch(d.id,depth+1)).join('')+'</ul>':'')+'</li>';
    };
    const tree=branch(0,0);
    return {tree,options:menu.join(''),groups};
  }
  function list(manage,ids,scope=0,query=''){
    const term=query.trim().toLowerCase();
    const members=S.directory.filter(row=>{
      const p=personOf(row.id);
      return ids.has(p.id)&&[p.name,p.team,row.alias,row.english_name,row.position,'#'+p.id]
        .some(v=>v&&String(v).toLowerCase().includes(term));
    });
    const rank=row=>row.order?.[row.department.indexOf(scope||row.main_department)]??0;
    members.sort((a,b)=>rank(b)-rank(a)||personOf(a.id).name.localeCompare(personOf(b.id).name,'zh-Hans-CN')||a.id-b.id);
    const rows=members.map(row=>{
      const p=personOf(row.id),a=manage?acct(p.id):null;
      const state=label(row,p);
      const access=manage?[role(p,a),state||(a.signed?'已登录':'未登录')].join(' · '):state;
      const tools=manage&&S.canAssign&&p.active&&!a.primary&&a.signed?
        btn(p.manager?'取消管理员':'设为管理员','directRole',p.id,'outline'):'';
      const title=[row.position,p.team].filter(Boolean).join(' · ');
      return `<div class="accountRow wxRow"><button type="button" class="wxMember" data-a="profile" data-id="${p.id}">
        ${avatar(p.id)}<span><b>${esc(p.name)}${p.id===me.id?'（我）':''}</b>
        ${manage?'<small class="wxNumber">#'+p.id+'</small>':''}
        ${title?'<small>'+esc(title)+'</small>':''}</span>
        ${access?'<span class="wxAccess">'+esc(access)+'</span>':''}${ic('ChevronRight')}</button>${tools}</div>`;
    }).join('');
    const leaders=dept(scope)?.department_leader;
    return `<div class="wxSection"><b>${scope?esc(departmentName(scope)):'全部成员'}</b><span>${members.length} 人</span>
      ${leaders?.length?'<small>部门负责人　'+esc(names(leaders))+'</small>':''}</div>`+
      (rows||empty('没有找到匹配的成员','Search'));
  }
  function summary(){
    const last=S.lastSync;
    if(!last)return '<p class="wxOrigin">同步后将显示企业微信最新通讯录。</p>';
    const info=last.full?'已核对全员':'仅核对了应用可见范围';
    const warning=last.unverified?' · 范围待核实 '+last.unverified+' 人':'';
    const skipped=last.skipped?' · 跳过 '+last.skipped+' 人':'';
    return `<div class="wxSync ${last.full?'':'wxPartial'}">${ic(last.full?'CircleCheck':'AlertCircle')}
      <span>${info} · ${when(last.at)}同步 · 新增 ${last.added} 人 · 移除 ${last.archived} 人${warning}${skipped}</span></div>`;
  }
  let groups,management;
  function page(){
    const manage=!!me.manager&&!!S.accounts;
    const nav=navigation();
    groups=nav.groups;management=manage;
    const sync=manage&&S.canSync?btn('同步企业微信','syncDirectory','','primary','RefreshCw'):'';
    const active=S.directory.filter(r=>personOf(r.id).active).length;
    const heading=title('团队成员',`企业微信 · ${S.directory.length} 人 · ${S.departments.length} 个部门`+
      (manage&&active!==S.directory.length?' · 可接任务 '+active+' 人':''),sync);
    return heading+(manage?summary():'')+`<div class="wxBook ${!S.departments.length?'wxFlat':''}">
      <section class="card wxTree"><h2>${ic('ListTree')}组织架构</h2><ul>${nav.tree}</ul></section>
      <section class="card accountCard wxList"><div class="wxSearch"><label>${ic('Search')}
      <input id="wxLookup" type="search" autocomplete="off" placeholder="搜索姓名、部门或职务" aria-label="搜索企微成员"></label>
      <select id="wxDepartment" aria-label="选择部门">${nav.options}</select></div>
      <div id="wxResults">${list(manage,groups.get(0))}</div></section></div>`+
      (manage?'<p class="wxNote">全员同步会自动移除企微中已不存在的成员，保留历史任务。部门负责人不自动获得平台管理权限。</p>':'');
  }
  function filter(){
    const id=Number($('#wxDepartment').value);
    for(const b of app.querySelectorAll('[data-dept]'))b.setAttribute('aria-pressed',String(+b.dataset.dept===id));
    $('#wxResults').innerHTML=list(management,groups.get(id),id,$('#wxLookup').value);
  }
  document.addEventListener('input',e=>{if(e.target.id==='wxLookup')filter()});
  document.addEventListener('change',e=>{if(e.target.id==='wxDepartment')filter()});
  document.addEventListener('click',e=>{
    const item=e.target.closest('[data-dept]');
    if(item){$('#wxDepartment').value=item.dataset.dept;filter()}
  });
  return {page,detail};
})();
