const tomorrow=()=>deadlines.next(date());
let deadlineTimer;
function scheduleDeadlineCheck(){
  clearTimeout(deadlineTimer);
  const now=stationNow(),cutoff=deadlines.at(deadlines.earliest(now));
  deadlineTimer=setTimeout(()=>{
    const fields=dialog.querySelectorAll('input[name=due],input[name=proposed]');
    if(!fields.length)return;
    for(const field of fields)field.dispatchEvent(new Event('input',{bubbles:true}));
    scheduleDeadlineCheck();
  },Date.parse(cutoff+'Z')-Date.parse(now+'Z'));
}
function bindDeadline(root,previous=''){
  const field=root.querySelector('input[name=due],input[name=proposed]');
  const review=root.querySelector('input[name=reviewDue]');
  let last='',typing=false;
  field.max='9999-12-31';
  function sync(e){
    const min=deadlines.earliest(stationNow(),previous);
    const expired=field.min&&field.min<min&&field.value&&field.value<min;
    // Reassigning even an unchanged min resets Chrome's digit buffer.
    if(field.min!==min)field.min=min;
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
const priorityOptions=priority=>['紧急','常规','较低'].map((n,i)=>option(i+1,n,priority||2)).join('');
const requirementsLabel='交付物与验收标准';
const requirementsField=value=>area(requirementsLabel,'requirements',value,true,
  '例如　提交一份库存清单，按型号列明现货、预留量和缺口，并注明盘点日期。');
function compose(t=null,parent=null,goal=null,wide=false){
  const owner=t?.owner??me.id,creator=t?.creator??me.id;
  const goals=t?.goals??(parent?task(parent).goals:goal?[goal]:[]);
  const parents=t?.parents??(parent?[parent]:[]);
  const canGrant=me.manager&&me.id===creator&&parents.length&&parents.every(id=>task(id)?.creator===me.id);
  // Keep separate historical terms and explicit subtask authorizations editable.
  const combined=!t||t.deliverable===t.criteria;
  const reviewOptions=canGrant||t&&(!combined||t.reviewDue||t.mode==='self'||t.mode==='unconfirmed');
  const modes=[['assigned','指定同事确认'],['publisher','发布人亲审'],...(canGrant||t?.mode==='self'?[['self','授权低风险子任务自验']]:[])];
  const reviewer=t?.reviewer??S.people.find(p=>p.active&&p.manager&&p.id!==owner)?.id;
  const reviewerField=sel('指定验收人','reviewer',peopleOptions(reviewer));
  const reviewFields=reviewOptions?`<div class="pair">
    ${sel('验收方式','mode',modes.map(([id,n])=>option(id,n,t?.mode)).join(''))}
    ${reviewerField}<p id="reviewHint"></p></div>
    <div id="grantBox">${tick('grant','我已确认影响范围，并授权该负责人按以上清单逐项自验')}</div>`:reviewerField;
  const due=parent?deadlines.day(task(parent).due):'';
  const fields=`${wide?'<div class="taskFields">':''}${parents.length?'<p>上级任务　'+parents.map(id=>esc(task(id).title)).join('、')+'</p>':''}
    ${input('任务名称','title',t?.title,'text',true,'例如　核算本周样品可发数量')}
    ${input('任务目标','brief',t?.brief,'text',true,'解决什么问题，结果交给谁使用？')}
    ${combined?requirementsField(t?.criteria):
      area('交付物','deliverable',t.deliverable)+area('验收标准 · 每行一项','criteria',t.criteria)}
    ${wide?'</div><div class="taskFields">':''}
    <div class="pair">${sel('负责人','owner',peopleOptions(owner,me.manager?S.people:[me]))}
    ${t?'<label>提交截止日期<span class="fixedDue">'+dueLabel(t.due)+' · 改期需申请延期</span></label>':input('提交截止日期','due',due,'date')}</div>
    ${reviewFields}
    <div class="pair">${sel('优先级','priority',priorityOptions(t?.priority))}
    ${sel('任务影响','risk',[['normal','常规'],['low','低风险'],['high','高风险']].map(([id,n])=>option(id,n,t?.risk)).join(''))}</div>
    ${choices('fileRequired',[[1,'完成时必须提交附件']],t?.fileRequired?[1]:[])}
    ${wide?'</div>':''}
    ${disclosure('关联目标与协作人',`${S.goals.length?'<b>支持的目标</b>'+choices('goals',S.goals.map(g=>[g.id,g.name]),goals):''}
      <b>共同参与的同事</b>${choices('helpers',S.people.filter(p=>p.active).map(p=>[p.id,fullName(p)]),t?.helpers)}`,!!goal)}
    ${disclosure('背景、范围、输入与资源',area('任务背景','context',t?.context,false)+area('包含和不包含的事项','scope',t?.scope,false)+
      area('输入资料与依赖','materials',t?.materials,false,'已有材料、参考链接、需要谁提供什么')+
      area('资源与约束','limits',t?.limits,false,'人手、时间、预算、设备或使用权限')+(t?'<p>补充附件请在任务详情中选择“提供材料”。</p>':uploads()))}
    ${t?.reviewDue?disclosure('单独约定验收时间',input('最晚通过验收 · 北京时间','reviewDue',t.reviewDue,'datetime-local',false),true):''}`;
  form(t?'edit':'create',t?'调整任务':parent?'拆分子任务':'新建任务',fields,{parent,version:t?.version},t?'保存变更':'发布任务');
  dialog.classList.add('compose');
  const f=dialog.querySelector('form'),el=f.elements;
  if(!t)bindDeadline(f);
  else if(el.reviewDue)el.reviewDue.min=deadlines.at(t.due);
  const locked=t&&t.creator!==me.id&&t.mode!=='unconfirmed';
  if(locked){
    for(const k of ['mode','reviewer','requirements','criteria','deliverable','risk','fileRequired','reviewDue'])if(el[k])el[k].disabled=true;
    f.meta={...f.meta,mode:t.mode,reviewer:t.reviewer,criteria:t.criteria,deliverable:t.deliverable,risk:t.risk,fileRequired:t.fileRequired,reviewDue:t.reviewDue};
  }
  if(!reviewOptions){
    if(locked){
      el.reviewer.closest('label').insertAdjacentHTML('afterend','<p>验收约定仅发布人可改</p>');
      return;
    }
    el.reviewer.required=true;
    let chosen=t?.reviewer;
    el.reviewer.onchange=()=>{chosen=+el.reviewer.value};
    const updateReviewer=()=>{
      const own=+el.owner.value,options=S.people.filter(p=>p.active&&p.id!==own);
      if(!options.some(p=>p.id===chosen))chosen=null;
      const fallback=own!==creator?creator:options.find(p=>p.manager)?.id;
      const placeholder=options.length?'请选择验收人':'暂无其他可选验收人';
      el.reviewer.innerHTML=option('',placeholder)+peopleOptions(chosen??fallback,options);
    };
    el.owner.onchange=updateReviewer;
    updateReviewer();
    return;
  }
  function sync(e){
    const own=+el.owner.value;
    if(!locked&&e?.target===el.owner){
      if(creator===own)el.mode.value='assigned';
      else if(!t&&creator===me.id&&me.manager)el.mode.value='publisher';
    }
    const m=el.mode.value,self=m==='self';
    const chosen=+el.reviewer.value;
    const options=S.people.filter(p=>p.active&&p.id!==own);
    el.reviewer.innerHTML=peopleOptions(options.some(p=>p.id===chosen)?chosen:options.find(p=>p.manager)?.id,options);
    el.reviewer.parentElement.hidden=m!=='assigned';
    el.reviewer.required=m==='assigned';
    el.mode.querySelector('[value=publisher]').disabled=own===creator;
    const opt=el.mode.querySelector('[value=self]');
    if(opt)opt.disabled=own===creator||!canGrant;
    $('#reviewHint').hidden=m==='assigned'&&!locked;
    $('#reviewHint').textContent=locked?'验收约定仅发布人可改':self?'按上方清单确认，主管需明确授权。':'由 '+preferred(personOf(creator))+' 最终确认';
    $('#grantBox').hidden=!self;
    el.grant.required=self;
    if(self&&e?.target===el.mode)el.risk.value='low';
    if(e?.target===el.owner||e?.target===el.mode)el.grant.checked=false;
    if(el.reviewDue){
      el.reviewDue.closest('details').hidden=self;
      el.reviewDue.disabled=self||!!locked;
    }
  }
  f.addEventListener('change',sync);sync();
}
function submitResult(){
  const t=task(cur),self=t.mode==='self',items=t.criteria.split('\n');
  const blocked=blockers(t);
  if(blocked.length)return form('blocked','交付前还需要处理',`<div class="warnbox">${blocked.map(esc).join('<br>')}</div>`,{},'返回任务');
  const checks=items.map(item=>`<label class="check"><input name="checked" type="checkbox" required value="${esc(item)}">${esc(item)}</label>`).join('');
  form('output',self?'按清单自验':'提交成果',
    `<div class="goodbox"><b>${esc(t.deliverable)}</b><p>${self?'本人已获授权，请按实际结果逐项确认。':'将提交给 '+nameOf(t.reviewer)+' 验收。'}</p></div>`+
    (self?`<div class="checkList">${checks}</div>`:area('成果说明或链接','body','',false,'有附件或由验收人现场确认时可留空'))+
    (t.fileRequired?'<b>必须上传约定的文件</b>'+uploads():self?disclosure('补充附件或说明（选填）',area('补充说明','body','',false)+uploads()):tick('onsite','由验收人现场确认，无需文件')+uploads())+
    input('本次新增用时（分钟，选填）','minutes','','number',false,'工时仅供参考'),
    {version:t.version},self?'确认完成':'提交验收');
  if(t.fileRequired)dialog.querySelector('[type=file]').required=true;
}
function planForm(id){
  const t=task(id),day=planOf(id).day||'';
  const promises=neededBy(t).map(l=>({title:task(l.dst).title,by:l.needed||deadlines.day(task(l.dst).due)}));
  const preview=promises.map(({title,by})=>'「'+esc(title)+'」需要输入 · '+(by.length===10?dueLabel(by):when(by))).join('<br>');
  form('plan','个人安排',`<b>${esc(t.title)}</b><p>正式提交截止 ${dueLabel(t.due)}。个人安排仅自己可见，不改变交付承诺。</p>${preview?'<p>'+preview+'</p>':''}
    <div class="wrap">${btn('今天','pickDay',date(),'outline')}${btn('明天','pickDay',tomorrow(),'outline')}${btn('清除计划日','pickDay','','ghost')}</div>`+
    input('计划推进日','day',day,'date',false)+
    '<div id="planWarning" class="warnbox" hidden>计划晚于承诺时间或下游需要时间，请提前协调，必要时发起延期申请。</div>',{task:id},'保存安排');
  const field=dialog.querySelector('[name=day]');field.min=date();
  field.oninput=()=>{$('#planWarning').hidden=![t.due,...promises.map(p=>p.by)].some(time=>time.slice(0,10)<field.value)};
  field.oninput();
}
async function reorder(id,delta){
  const list=board().today.map(t=>t.id),idx=list.indexOf(id);
  if(idx<0||!list[idx+delta])return;
  [list[idx],list[idx+delta]]=[list[idx+delta],list[idx]];
  saving=true;
  try{if(await request('action',{action:'order',tasks:list}))await refresh()}finally{saving=false}
}
function linkForm(id){
  const ts=S.tasks.filter(t=>t.id!==id);
  if(!ts.length)return notify('需要先有另一项任务');
  form('link','关联任务',sel('关联方式','kind',option('before','我需要对方已验收的成果')+option('part','把当前任务挂到另一个上级')+option('related','普通参考，不阻止交付'))+
    sel('关联到','other',ts.map(t=>option(t.id,t.title+' · '+stages[t.status])).join(''))+
    input('最晚何时需要输入（可选）','needed','','datetime-local',false)+area('用途或影响','purpose','',false)+
    '<p id="impact"></p>',{},'确认关联');
  const f=dialog.querySelector('form'),fields=f.elements;
  function update(){
    const kind=fields.kind.value;
    fields.needed.parentElement.hidden=kind!=='before';
    for(const op of fields.other.options)op.disabled=kind==='part'&&!open(task(op.value));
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
  form('adopt','确认采用成果',`<div class="goodbox"><b>${esc(task(e.task).title)}</b><p>${pretty(e.body)}</p>${files(e)}<small>${nameOf(e.actor)} · 已验收版本 #${source}</small></div>`+
    sel('用作哪项任务的输入','destination',options.map(t=>option(t.id,t.title,dest)).join(''))+
    input('用途（选填）','body','','text',false,'例如　更新本周出货表')+'<p>引用原件，保持原作者和附件权限。</p>',{source},'确认采用');
}
function chooseInput(id){
  const options=S.events.filter(e=>accepted(e)&&e.task!==id&&!materialFrom(id).some(a=>a.output===e.id));
  pop('引用已验收成果',options.map(e=>`<button class="feedrow" data-a="adoptHere" data-id="${e.id}"><div><b>${esc(task(e.task).title)}</b><p>${nameOf(e.actor)} · ${esc(e.body)}</p></div>${ic('ChevronRight')}</button>`).join('')||empty('暂时没有其他可用的成果','FolderCheck'));
}
function commitment(id){
  const r=S.requests.find(r=>r.id===id);
  form('commit','安排资源',`<div class="warnbox">${pretty(eventOf(r.event).body)}${r.needed?'<p>需要时间 '+when(r.needed)+'</p>':''}</div>`+
    sel('协助人','provider',peopleOptions(assignedTo(r),me.manager?S.people.filter(p=>p.id!==r.applicant):[me]))+
    input('承诺到位时间','promised',r.promised||r.needed||'','datetime-local')+
    area('协调方案','body','',true,'分配什么资源，原有安排怎样调整？')+
    '<p>承诺后保留卡点，实际解决时再确认到位。</p>',{request:id},'确认安排');
}
