const tomorrow=()=>deadlines.next(date());
let deadlineTimer;
function scheduleDeadlineCheck(){
  clearTimeout(deadlineTimer);
  const now=stationNow(),cutoff=deadlines.at(deadlines.earliest(now));
  deadlineTimer=setTimeout(()=>{
    const fields=dialog.querySelectorAll('input[name=due]');
    if(!fields.length)return;
    for(const field of fields)field.dispatchEvent(new Event('input',{bubbles:true}));
    scheduleDeadlineCheck();
  },Date.parse(cutoff+'Z')-Date.parse(now+'Z'));
}
function bindDeadline(root,allowBlank=false){
  const field=root.querySelector('input[name=due]');
  const review=root.querySelector('input[name=reviewDue]');
  let last='',typing=false;
  field.max='9999-12-31';
  function sync(e){
    if(field.disabled)return;
    const min=deadlines.earliest(stationNow());
    const expired=field.min&&field.min<min&&field.value&&field.value<min;
    // Reassigning even an unchanged min resets Chrome's digit buffer.
    if(field.min!==min)field.min=min;
    if(allowBlank&&!field.value)return;
    const editing=e?.type==='input'||e?.type==='change';
    // Chrome emits both events for intermediate years such as 0002 and 0020.
    // Keep the native minimum in force while a user types a complete year.
    if(typing&&editing&&!expired&&!field.validity.valid)return;
    if(!field.value||field.validity.rangeUnderflow||field.validity.rangeOverflow){
      field.value=last>=min?last:min;
      if(e&&!editing)field.dispatchEvent(new Event('input',{bubbles:true}));
    }
    last=field.value;
    if(review)review.min=deadlines.at(last);
    if(expired)notify('已过原提交期限，截止日期已调整为 '+last+'，请核对');
    return expired;
  }
  field.addEventListener('keydown',e=>{
    typing=/^\d$/.test(e.key);
    if(e.key==='Enter')sync(e);
  });
  field.addEventListener('keyup',()=>{typing=false});
  for(const type of ['focus','pointerdown','input','change','blur'])field.addEventListener(type,sync);
  field.form.addEventListener('submit',e=>{
    // A tab may have been suspended across the cutoff. Never publish a
    // different day without letting the user see the change first.
    if(sync()){
      e.preventDefault();e.stopImmediatePropagation();
      field.dispatchEvent(new Event('input',{bubbles:true}));
    }
  },true);
  sync();
  field.defaultValue=field.value;
  scheduleDeadlineCheck();
}
const disclosure=(summary,fields,expanded=false)=>`<details class="optional" ${expanded?'open':''}><summary>${summary}</summary><div class="optFields">${fields}</div></details>`;
function choices(key,rows,chosen=[]){
  return '<div class="wrap">'+rows.map(([id,title])=>`<label class="check"><input name="${key}" type="checkbox" value="${id}" ${chosen.includes(id)?'checked':''}>${esc(title)}</label>`).join('')+'</div>';
}
const priorityField=priority=>sel('优先级','priority',['紧急 · 影响大','常规 · 影响一般','较低 · 影响小']
  .map((n,i)=>option(i+1,n,priority||2)).join(''));
const requirementsLabel='交付物与验收标准';
const audienceLabels={all:'全员可见',related:'仅任务相关人',custom:'指定部门或员工',restricted:'部分成员可见'};
function audienceChoices(value,hint){
  const custom=value?.mode==='custom';
  const departments=S.audienceDepartments||S.taskDepartments||[],people=S.people.filter(p=>p.active);
  const gone=value?.departments?.some(key=>!departments.some(d=>d.key===key))||
    value?.people?.some(id=>!people.some(p=>p.id===id));
  return `<div class="audienceMore" ${custom?'':'hidden'}>
      <small>${hint}部门成员跟随通讯录更新。</small>
      ${gone?'<p class="warning">部分部门或成员已失效，保存前请重新核对。</p>':''}
      ${departments.length?'<b>部门</b>'+choices('viewDepartments',departments.map(d=>[d.key,d.name]),value?.departments):''}
      <b>员工</b>${choices('viewPeople',people.map(p=>[p.id,fullName(p)+(S.direct?' · #'+p.id:' · '+p.team)]),value?.people)}
    </div>`;
}
function audienceFields(value){
  const mode=value?.mode||'all';
  return `<div class="audience">
    <label>可见范围<select name="audienceMode">${['all','related','custom'].map(k=>option(k,audienceLabels[k],mode)).join('')}</select></label>
    <p class="audienceNote" ${mode==='all'?'hidden':''}>管理员、发起人、负责人、协作人和验收人始终能看任务。单独设置过权限的文件不随任务范围变化。</p>
    ${audienceChoices(value,'额外开放给所选部门或员工，可多选。')}</div>`;
}
document.addEventListener('change',e=>{
  if(e.target.name!=='audienceMode')return;
  const box=e.target.closest('.audience');
  box.querySelector('.audienceMore').hidden=e.target.value!=='custom';
  if(box.classList.contains('fileAudience'))return explainFileScope(box);
  box.querySelector('.audienceNote').hidden=e.target.value==='all';
});
function readAudience(root){
  const mode=root.querySelector('[name=audienceMode]').value;
  const checked=key=>Array.from(root.querySelectorAll('[name='+key+']:checked'),el=>el.value);
  return mode==='custom'?{mode,departments:checked('viewDepartments'),people:checked('viewPeople').map(Number)}:{mode};
}
function visibilityButton(t){
  const label=audienceLabels[t.visibility?.mode||'all'];
  if(!t.canSetVisibility)return t.visibility?'<p class="audienceStatus">'+ic('Lock')+label+'</p>':'';
  return `<button type="button" class="audienceStatus" data-a="visibility" data-id="${t.id}">
    ${ic(t.visibility?'Lock':'Users')}可见范围　<b>${label}</b>${ic('ChevronRight')}</button>`;
}
function editAudience(t){
  if(!t?.canSetVisibility)return;
  form('visibility','任务可见范围','<b>'+esc(t.title)+'</b>'+audienceFields(t.visibility)+
    '<small>只调整本任务。已下载的文件和已复制的内容无法收回。</small>',{task:t.id,version:t.version},'保存范围');
}
const requirementsField=value=>area(requirementsLabel,'requirements',value,true,
  '例如　提交一份库存清单，按型号列明现货、预留量和缺口，并注明盘点日期。');
// Manual forms, draft cards and workflow steps use the same opt-in control.
function reviewChoice(t,suffix='',allowSelf=false){
  const checked=t?.needsReview??Boolean(t?.reviewer||t?.mode==='unconfirmed');
  const reviewer=t?.mode==='self'?'self':t?.reviewer;
  const unavailable=reviewer&&reviewer!=='self'&&!personOf(reviewer).active;
  return `<div class="reviewChoice" data-suffix="${suffix}">
    <label class="check"><input type="checkbox" name="needsReview${suffix}" ${checked?'checked':''}>需要验收</label>
    <small>提交成果后直接完成</small>
    <label>验收人<select name="reviewer${suffix}">
      ${option('',unavailable?'原验收人已停用，请重新选择':'请选择验收人')}${peopleOptions(reviewer)}
      ${allowSelf?option('self','授权自验（限较低优先级）',reviewer):''}
    </select></label>
  </div>`;
}
function syncReview(choice,owner,keepSelf=false){
  const toggle=choice.querySelector('input'),select=choice.querySelector('select');
  const enabled=toggle.checked;
  select.disabled=!enabled;
  select.required=enabled;
  select.parentElement.hidden=!enabled;
  choice.querySelector('small').hidden=enabled;
  const owners=Array.isArray(owner)?owner:[owner];
  for(const opt of select.options){
    opt.disabled=opt.value==='self'?!keepSelf&&owners.includes(me.id):!!opt.value&&owners.includes(+opt.value);
  }
  if(select.selectedOptions[0]?.disabled)select.value='';
  return enabled;
}
function compose(t=null,parent=null,goal=null,wide=false){
  const owner=t?.owner??me.id,creator=t?.creator??me.id;
  const goals=t?.goals??(parent?task(parent).goals:goal?[goal]:[]);
  const parents=t?.parents??(parent?[parent]:[]);
  const canGrant=me.manager&&me.id===creator&&parents.length&&parents.every(id=>task(id)?.creator===me.id);
  const keepGrant=t?.mode==='self'&&!canGrant;
  const terms=t&&t.deliverable!==t.criteria?
    area('交付物','deliverable',t.deliverable)+area('验收标准 · 每行一项','criteria',t.criteria):requirementsField(t?.criteria);
  const due=parent?deadlines.day(task(parent).due):'';
  const fields=`${wide?'<div class="taskFields">':''}${parents.length?'<p>上级任务　'+parents.map(id=>esc(task(id).title)).join('、')+'</p>':''}
    ${input('任务名称','title',t?.title,'text',true,'例如　核算本周样品可发数量')}
    ${input('任务目标','brief',t?.brief,'text',true,'解决什么问题，结果交给谁使用？')}
    ${terms}
    ${wide?'</div><div class="taskFields">':''}
    <div class="pair">${sel('负责人','owner',peopleOptions(owner))}
    ${t?'<label>提交截止日期<span class="fixedDue">'+dueLabel(t.due)+'</span></label>':input('提交截止日期（北京时间）','due',due,'date')}</div>
    ${t&&!me.manager?'<small class="ownerNote" aria-live="polite"></small>':''}
    ${!t||t.canSetVisibility?audienceFields(t?.visibility):''}
    ${priorityField(t?.priority)}
    ${reviewChoice(t,'',canGrant||keepGrant)}
    ${keepGrant?'<small class="selfNote">保留自验时沿用原负责人、优先级和验收清单。修改这些内容前，请更换验收方式。</small>':''}
    ${canGrant?`<p id="grantWarning" class="warnbox" role="alert" hidden>自验仅限较低优先级，请调整优先级或改选验收人。</p>
      <div id="grantBox">${tick('grant','我已确认任务影响小，授权负责人按以上清单逐项自验')}</div>`:''}
    ${choices('fileRequired',[[1,'完成时必须提交附件']],t?.fileRequired?[1]:[])}
    ${wide?'</div>':''}
    ${disclosure('关联目标与协作人',`${S.goals.length?'<b>支持的目标</b>'+choices('goals',S.goals.map(g=>[g.id,g.name]),goals):''}
      <b>共同参与的同事</b>${choices('helpers',S.people.filter(p=>p.active).map(p=>[p.id,fullName(p)]),t?.helpers)}`,!!goal)}
    ${disclosure('背景、范围、输入与资源',area('任务背景','context',t?.context,false)+area('包含和不包含的事项','scope',t?.scope,false)+
      area('输入资料与依赖','materials',t?.materials,false,'已有材料、参考链接、需要谁提供什么')+
      area('资源与约束','limits',t?.limits,false,'人手、时间、预算、设备或使用权限')+(t?'<p>补充附件可在任务详情的「更新进展」中添加。</p>':uploads()))}
    ${t?.reviewDue?disclosure('单独约定验收时间',input('最晚通过验收 · 北京时间','reviewDue',t.reviewDue,'datetime-local',false),true):''}`;
  form(t?'edit':'create',t?'调整任务':parent?'拆分子任务':'新建任务',fields,{parent,version:t?.version},t?'保存变更':'发布任务');
  dialog.classList.add('compose');
  const f=dialog.querySelector('form'),el=f.elements;
  if(!t){
    bindDeadline(f);
    f.querySelector('.footer').insertAdjacentHTML('afterbegin','<small class="ownerNote publishSummary" aria-live="polite"></small>');
  }
  else if(el.reviewDue)el.reviewDue.min=deadlines.at(t.due);
  function sync(e){
    const own=f.owners?.[0]??+el.owner.value,owners=f.owners||[own];
    const note=f.querySelector('.ownerNote');
    if(note&&t){
      note.textContent=own!==t.owner&&own!==me.id?'交接后由'+preferred(personOf(own))+'负责并提交成果。'+
        (creator===me.id?'你是创建人，仍可在「全部任务」中编辑和删除。':'你将失去编辑和删除权限。'):'';
      note.hidden=!note.textContent;
    }
    for(const box of f.querySelectorAll('[name=helpers]')){
      box.disabled=owners.includes(+box.value);
      if(box.disabled)box.checked=false;
    }
    const enabled=syncReview(f.querySelector('.reviewChoice'),owners,keepGrant);
    const self=enabled&&el.reviewer.value==='self';
    const reviewer=enabled?(self?own:+el.reviewer.value||null):null;
    const mode=!enabled?'none':self?'self':reviewer===creator&&!(t?.mode==='assigned'&&t.reviewer===reviewer)?'publisher':'assigned';
    Object.assign(f.meta,{needsReview:enabled,mode,reviewer});
    if(keepGrant){
      f.querySelector('.selfNote').hidden=!self;
      // Preserve the original authorization. Changing the terms requires leaving self-review.
      const original=task(t.id);
      const changed=own!==original.owner||+el.priority.value!==original.priority||
        (el.requirements?.value??el.criteria?.value)!==original.criteria||
        (el.requirements?.value??el.deliverable?.value)!==original.deliverable||
        el.fileRequired.checked!==!!original.fileRequired;
      el.reviewer.setCustomValidity(self&&changed?'请先更换验收方式，或保留原自验约定。':'');
    }
    if(!t){
      const who=id=>id===me.id?'我':preferred(personOf(id));
      const review=!enabled?'提交即完成':self?'清单自验':el.reviewer.value?who(+el.reviewer.value)+'验收':'请选择验收人';
      const repeat=f.readRepeat?.();
      const person=f.owners?owners.length+' 人各 1 项':who(own)+'负责';
      note.textContent=[person,repeat?repeatText(repeat):dueLabel(el.due.value)+' 截止',review,
        audienceLabels[el.audienceMode?.value||'all']].join(' · ');
      f.querySelector('.footer .primary').textContent=repeat?(f.meta.schedule?'保存并启用计划':'启用定时创建'):
        f.owners?'发布 '+owners.length+' 项任务':'发布任务';
    }
    if(el.grant){
      const original=t&&task(t.id);
      const keep=original?.mode==='self'&&original.owner===own&&original.priority===+el.priority.value;
      const warning=f.querySelector('#grantWarning');
      const invalid=self&&!keep&&el.priority.value!=='3';
      warning.hidden=!invalid;
      el.priority.setCustomValidity(invalid?warning.textContent:'');
      el.grant.closest('#grantBox').hidden=!self||invalid;
      el.grant.required=self&&!invalid;
      if([el.owner,el.reviewer,el.needsReview,el.priority].includes(e?.target))el.grant.checked=false;
    }
    if(el.reviewDue){
      el.reviewDue.closest('details').hidden=!enabled||self;
      el.reviewDue.disabled=!enabled||self;
    }
  }
  if(!t)el.due.addEventListener('input',sync);
  f.addEventListener('change',sync);
  ownerPicker(f);
  if(!t&&!parents.length&&!goal)fastCreate(f);
  if(!t&&!parents.length)bindRepeat(f,sync);
  if(!t)f.creationRequest={asUser:me.id,request:crypto.randomUUID()};
  sync();
  if(!t)attachmentPaste.bind(f);
}
// Drafts are independent. Switching never publishes or silently copies a progress note.
function updateForm(t,lockedMode=''){
  const canSubmit=t.owner===me.id&&!t.pendingReviewer&&t.mode!=='unconfirmed';
  const heading=lockedMode?'':canSubmit?
    '<div class="updateModes" role="group" aria-label="更新类型">'+btn('更新进展','progress')+
      btn(t.mode==='self'?'按清单自验':'提交成果','output')+'</div>':'<h3>更新进展</h3>';
  const checks=canSubmit&&t.mode==='self'?t.criteria.split('\n').map(item=>
    `<label class="check"><input name="checked" type="checkbox" value="${esc(item)}" required>${esc(item)}</label>`).join(''):'';
  return `<form class="taskUpdate">
    ${heading}<div class="fields">
    <div class="resultHint" hidden></div>
    ${checks?'<fieldset class="checkList" hidden disabled><legend>逐项确认</legend>'+checks+'</fieldset>':''}
    <textarea name="body" rows="3"></textarea>
    <div class="draftTools"><small role="status"></small><button type="button" class="btn ghost reuseProgress" hidden>带入上次进展</button></div>
    <div class="selectedFiles" aria-live="polite" hidden></div>
    <label class="check" hidden><input type="checkbox" name="restricted">附件仅任务相关成员与管理者可见</label>
    <div class="error" role="alert"></div>
    <div class="between updateBar">
      <label class="btn ghost attachFile" title="${uploadLimits.summary}">${ic('Paperclip')}添加附件<input type="file" name="files" multiple></label>
      <button class="btn primary" type="submit"></button>
    </div></div></form>`;
}
function bindUpdate(t,mode='progress',persist=true){
  const f=dialog.querySelector('.taskUpdate'),el=f.elements,submit=f.querySelector('[type=submit]');
  const list=f.querySelector('.selectedFiles'),hint=f.querySelector('.resultHint'),error=f.querySelector('.error');
  const checks=f.querySelector('.checkList'),self=t.mode==='self',direct=t.mode==='none';
  f.meta={task:t.id,version:t.version};
  const info=f.querySelector('.draftTools small'),reuse=f.querySelector('.reuseProgress');
  const existing=S.events.find(e=>e.task===t.id&&e.kind==='progress'&&e.body?.trim());
  const modes=new Map();
  f.attachments=[];
  const remember=()=>{
    if(!persist||!f.dataset.action)return;
    const text=el.body.value;
    workNotes.put(t,f.dataset.action,text,!!f.attachments.length);
    info.textContent=(text?'草稿已保留在本页':'')+(f.attachments.length?' · 关闭后需重选附件':'');
    reuse.hidden=f.dataset.action!=='output'||!existing||!!text;
  };
  el.body.oninput=remember;
  reuse.onclick=()=>{
    if(!existing||el.body.value||saving)return;
    el.body.value=existing.body;
    remember();el.body.focus();
  };
  f.setMode=action=>{
    const result=action==='output',missing=result?blockers(t):[];
    if(result&&!finishName(t)||f.dataset.action===action)return;
    clearPaste();
    if(f.dataset.action)modes.set(f.dataset.action,{files:f.attachments,restricted:el.restricted.checked});
    const saved=modes.get(action),draft=persist?workNotes.read(t,action):{text:''};
    f.attachments=saved?.files||[];
    el.restricted.checked=saved?.restricted||false;
    el.body.value=draft.text;
    info.textContent=(draft.text?'已恢复草稿':'')+(draft.attached?(f.attachments.length?' · 关闭后需重选附件':' · 请重新添加附件'):'');
    reuse.hidden=!persist||!result||!existing||!!draft.text;
    draw();
    f.dataset.action=action;
    for(const b of f.querySelectorAll('.updateModes button'))b.setAttribute('aria-pressed',String(b.dataset.a===action));
    el.body.setAttribute('aria-label',result?'成果说明':'进展说明');
    el.body.maxLength=result?6000:3000;
    el.body.placeholder=result?'填写成果、粘贴链接或添加交付附件':'写下进展、阻塞或需要的帮助。延期请说明原因和预计天数。';
    if(checks)checks.hidden=checks.disabled=!result;
    hint.hidden=!result;
    hint.classList.toggle('warning',!!missing.length);
    hint.innerHTML=missing.length?missing.map(esc).join(' · '):result?
      (direct?'无需验收，提交成果后直接完成':self?'按实际结果确认，完成后直接归档':'提交后将通知 '+nameOf(t.reviewer)+' 验收')+(t.fileRequired?' · 必须添加交付附件':''):'';
    if(missing.length)hint.insertAdjacentHTML('beforeend',blockerLinks(t));
    submit.disabled=!!missing.length;
    submit.textContent=result?direct?'提交并完成':self?'确认完成':'提交验收':'保存进展';
    error.textContent='';
  };
  const draw=()=>{
    list.hidden=el.restricted.parentElement.hidden=!f.attachments.length;
    el.restricted.disabled=!f.attachments.length;
    list.innerHTML=f.attachments.map((file,i)=>`<div>${ic('FileText')}<span class="grow">${esc(file.name)}</span>
      <button type="button" class="icon" data-remove-file="${i}" aria-label="移除 ${esc(file.name)}">${ic('X')}</button></div>`).join('');
    error.textContent='';
  };
  const addFiles=selected=>{
    const files=[...f.attachments,...selected];
    if(uploadLimits.exceeded(files)){
      error.textContent='本次选择未添加。'+uploadLimits.summary+'。';return;
    }
    if(files.some(file=>!file.size)){error.textContent='本次选择含空文件，请重新选择。';return}
    f.attachments=files;
    draw();remember();
  };
  el.files.onchange=()=>{addFiles(el.files.files);el.files.value=''};
  const clearPaste=attachmentPaste.bind(f,addFiles);
  list.onclick=e=>{
    const b=e.target.closest('[data-remove-file]');if(!b||saving)return;
    f.attachments.splice(+b.dataset.removeFile,1);
    draw();remember();
  };
  f.onsubmit=e=>{
    const output=f.dataset.action==='output';
    if(output&&blockers(t).length)error.textContent='请先完成前置要求。';
    else if(el.body.value.length>el.body.maxLength)error.textContent='内容太长，最多可填写 '+el.body.maxLength+' 个字符。';
    else if(output&&t.fileRequired&&!f.attachments.length)error.textContent='请添加约定的交付附件。';
    else if(!el.body.value.trim()&&!f.attachments.length&&!(output&&self))
      error.textContent=output?'请填写成果说明或添加交付附件。':'请填写进展或添加附件。';
    else return;
    e.preventDefault();e.stopPropagation();
  };
  if(persist)f.afterSave=()=>workNotes.put(t,f.dataset.action,'');
  f.setMode(mode);
}
function confirmUpdate(t,action){
  show(`<div class="dialogtop"><h2>${labels[action]}</h2><div class="grow"></div>${ico('关闭','close','X')}</div>
    <div class="inside">${updateForm(t,action)}</div>`);
  bindUpdate(t,action,false);
}
function planForm(id){
  const t=task(id),day=planOf(id).day||'';
  const promises=neededBy(t).map(l=>({title:task(l.dst).title,by:l.needed||deadlines.day(task(l.dst).due)}));
  const preview=promises.map(({title,by})=>'「'+esc(title)+'」需要输入 · '+(by.length===10?dueLabel(by):when(by))).join('<br>');
  form('plan','个人安排',`<b>${esc(t.title)}</b><p>正式提交截止 ${dueLabel(t.due)}。个人安排仅自己可见，不改变交付承诺。</p>${preview?'<p>'+preview+'</p>':''}
    <div class="wrap">${btn('今天','pickDay',date(),'outline')}${btn('明天','pickDay',tomorrow(),'outline')}${btn('清除计划日','pickDay','','ghost')}</div>`+
    input('计划推进日','day',day,'date',false)+
    '<div id="planWarning" class="warnbox" hidden>计划晚于提交或下游需要时间。如有延期，请在进展中说明原因和预计天数。</div>',{task:id},'保存安排');
  const field=dialog.querySelector('[name=day]');field.min=date();
  field.oninput=()=>{$('#planWarning').hidden=![t.due,...promises.map(p=>p.by)].some(time=>time.slice(0,10)<field.value)};
  field.oninput();
}
async function reorder(id,delta){
  if(!arranging||!taskFocus?.today||search.trim())return;
  const list=S.tasks.filter(t=>open(t)&&mine(t)&&taskFocus.matches(t)).sort(todayOrder).map(t=>t.id),idx=list.indexOf(id);
  if(idx<0||!list[idx+delta])return;
  [list[idx],list[idx+delta]]=[list[idx+delta],list[idx]];
  saving=true;
  try{if(await request('action',{action:'order',tasks:list}))await refresh()}finally{saving=false}
}
function linkForm(id){
  const ts=S.tasks.filter(t=>t.id!==id);
  if(!ts.length)return notify('需要先有另一项任务');
  form('link','关联任务',sel('关联方式','kind',option('before','我需要对方已归档的成果')+option('part','把当前任务挂到另一个上级')+option('related','普通参考，不阻止交付'))+
    sel('关联到','other',ts.map(t=>option(t.id,t.title+' · '+stages[t.status])).join(''))+
    input('最晚何时需要输入（可选）','needed','','datetime-local',false)+area('用途或影响','purpose','',false)+
    '<p id="impact"></p>',{},'确认关联');
  const f=dialog.querySelector('form'),fields=f.elements;
  function update(){
    const kind=fields.kind.value;
    fields.needed.parentElement.hidden=kind!=='before';
    for(const op of fields.other.options){
      const other=task(op.value);
      op.disabled=kind==='part'&&(!open(other)||!other.canEdit);
    }
    if(fields.other.selectedOptions[0]?.disabled)fields.other.value=[...fields.other.options].find(o=>!o.disabled)?.value||'';
    const dest=kind==='part'?task(fields.other.value):task(id);
    $('#impact').textContent=kind==='related'?'仅建立参考关系。':!dest?'没有可挂接的上级。':
      '影响 '+preferred(personOf(dest.owner))+' 负责的「'+dest.title+'」。'+(kind==='before'?'须由负责人采用该成果后再提交。':'当前任务完成后，上级才能提交。');
  }
  f.onchange=update;update();
}
function removeLink(index){
  const l=S.links[index],other=l.src===cur?l.dst:l.src;
  form('unlink','解除关联','<p>'+esc(task(l.src).title)+' → '+esc(task(l.dst).title)+'</p><p>不再通过这条关系限制交付。已有任务、成果与采用记录仍保留。</p>',{kind:l.kind,other},'解除关联');
}
function adoptForm(source,dest){
  const e=eventOf(source);
  const options=S.tasks.filter(t=>t.owner===me.id&&open(t)&&t.id!==e.task&&!materialFrom(t.id).some(a=>a.output===source));
  if(!options.length)return notify('目前没有你负责且可采用此版本的任务');
  form('adopt','确认采用成果',`<div class="goodbox"><b>${esc(task(e.task).title)}</b><p>${pretty(e.body)}</p>${files(e)}<small>${nameOf(e.actor)} · 已归档版本 #${source}</small></div>`+
    sel('用作哪项任务的输入','destination',options.map(t=>option(t.id,t.title,dest)).join(''))+
    input('用途（选填）','body','','text',false,'例如　更新本周出货表')+'<p>引用原件，保持原作者和附件权限。</p>',{source},'确认采用');
}
