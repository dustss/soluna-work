// Work in the current tab. Never carry a draft across people, tasks or submission modes.
const workNotes=(()=>{
  const memory=new Map(),prefix='station.notes.v1.';
  let user=0;
  function clear(){
    memory.clear();user=0;
    attachmentPaste.forget();
    try{
      const keys=Object.keys(sessionStorage).filter(k=>k.startsWith(prefix));
      for(const key of keys)sessionStorage.removeItem(key);
    }catch{}
  }
  function sync(){
    if(user&&user!==me.id)clear();
    user=me.id;
    const active=new Set(S.tasks.filter(t=>open(t)&&mine(t)).map(t=>t.id));
    const keys=new Set(memory.keys());
    try{for(const k of Object.keys(sessionStorage))if(k.startsWith(prefix))keys.add(k)}catch{}
    for(const k of keys){
      const [uid,id]=k.slice(prefix.length).split('.');
      if(+uid!==user||!active.has(+id))remove(k);
    }
  }
  const key=(t,kind)=>prefix+user+'.'+t.id+'.'+kind;
  function remove(k){
    memory.delete(k);
    try{sessionStorage.removeItem(k)}catch{}
  }
  function read(t,kind){
    const k=key(t,kind);
    if(memory.has(k))return memory.get(k);
    try{
      const v=JSON.parse(sessionStorage.getItem(k));
      if(v&&typeof v.text==='string'&&v.created===t.created&&Date.now()-v.time<86400000)return v;
    }catch{}
    return {text:''};
  }
  function put(t,kind,text,attached=false){
    const k=key(t,kind);
    if(!text&&!attached){remove(k);return}
    const v={text,attached,time:Date.now(),created:t.created};
    memory.set(k,v);
    try{sessionStorage.setItem(k,JSON.stringify(v))}catch{try{sessionStorage.removeItem(k)}catch{}}
  }
  return {clear,sync,read,put};
})();

function finishName(t){
  if(t.owner!==me.id||t.pendingReviewer||t.mode==='unconfirmed')return '';
  return t.mode==='none'?'提交并完成':t.mode==='self'?'清单自验':'提交验收';
}
function quickButtons(t){
  if(!open(t)||!mine(t))return '';
  const progress=btn('记进展','progressTalk',t.id,'rowProgress');
  if(t.owner!==me.id)return progress;
  const finish=finishName(t);
  if(!finish)return progress+btn('查看验收安排','task',t.id,'finishTask');
  if(!blockers(t).length)return progress+btn(finish,'finishTask',t.id,'finishTask');
  if(t.restrictedInput||t.mode==='self'&&!t.parents.length&&!t.hiddenParent)
    return progress+btn('查看原因','task',t.id,'finishTask');
  const child=children(t).find(z=>z.status!=='done');
  if(child)return progress+btn('查看子任务','task',child.id,'finishTask');
  const before=waiting(t)[0]?.src;
  const out=S.events.find(e=>e.task===before&&finalized(e));
  return progress+(out?btn('采用成果','useResult',t.id,'finishTask'):
    btn('查看前置任务','task',before||t.id,'finishTask'));
}
function taskNext(t){
  const reviewTime=t.reviewDue?' · '+when(t.reviewDue)+' 前验收':'';
  if(canReview(t))return '待我验收'+reviewTime;
  if(t.status==='review')return t.pendingReviewer?'验收人待交接':'等'+nameOf(reviewerOf(t))+'验收'+reviewTime;
  if(!open(t))return '';
  if(t.pendingReviewer||t.mode==='unconfirmed')return '请创建人、负责人或管理员指定验收人';
  return esc(blockers(t)[0]||'');
}
function blockerLinks(t){
  const items=[...children(t).filter(z=>z.status!=='done'),...waiting(t).map(l=>task(l.src))];
  return [...new Set(items.filter(Boolean))].map(z=>btn('查看 #'+z.id,'task',z.id,'ghost smallLink')).join('');
}

// The non-modal desktop pane lets the next row be selected without losing list scroll.
let taskOrigin=null;
function rememberRow(b){
  const id=b.dataset.id;
  if(!/^\d+$/.test(id))return;
  taskOrigin={a:b.dataset.a,id,top:$('.taskScroll')?.scrollTop,y:scrollY};
}
function returnToRow(origin){
  if(!origin)return;
  const list=$('.taskScroll');
  if(list&&origin.top!==undefined)list.scrollTop=origin.top;
  if(!list)window.scrollTo(0,origin.y);
  const b=app.querySelector(`[data-a="${origin.a}"][data-id="${origin.id}"]`)||
    app.querySelector(`[data-a=task][data-id="${origin.id}"]`);
  if(b)b.focus({preventScroll:true});
}
function openQuick(t,mode){
  if(!open(t)||!mine(t)||mode==='output'&&!finishName(t))return notify('任务状态已变化，请刷新后重试。');
  cur=t.id;
  const last=S.events.find(e=>e.task===t.id&&e.kind==='progress'&&e.body);
  show(`<div class="dialogtop">${status(t)}<small>任务 #${t.id}</small><div class="grow"></div>${btn('查看详情','task',t.id,'ghost')+ico('关闭','close','X')}</div>
    <div class="inside quickInside"><h2>${esc(t.title)}</h2>
    <p class="quickMeta">${nameOf(t.owner)}负责　·　${dueLabel(t.due)} 截止</p>
    ${updateForm(t)}
    <div class="quickSummary">${deliveryTerms(t)}
    ${last?'<b>最近进展 · '+when(last.at)+'</b><p>'+pretty(last.body)+'</p>':''}</div></div>`,true);
  dialog.classList.add('quickEdit');
  bindUpdate(t,mode);
  const f=dialog.querySelector('.taskUpdate');
  f.returnHome=true;
  f.elements.body.focus({preventScroll:true});
}
function switchPane(){
  if(!dialog.open||!dialog.classList.contains('drawer')||!['home','tasks'].includes(page))return;
  const dock=desktopTasks.matches;
  if(dock===dialog.classList.contains('docked'))return;
  const focus=dialog.querySelector(':focus');
  dialog.close();dialog.classList.toggle('docked',dock);
  if(dock)dialog.show();else dialog.showModal();
  focus?.focus({preventScroll:true});
}
desktopTasks.addEventListener('change',switchPane);

function ownerPicker(f){
  const field=f.elements.owner;
  if(!field||field.disabled)return;
  const people=S.people.filter(p=>p.active);
  const directory=new Map((S.directory||[]).map(d=>[d.id,d]));
  const depts=new Map((S.departments||[]).map(d=>[d.id,d.name]));
  const recent=[...new Set(S.tasks.filter(t=>t.creator===me.id&&t.owner!==me.id)
    .sort((a,b)=>b.id-a.id).map(t=>t.owner))].slice(0,5);
  const members=people.map(p=>{
    const d=directory.get(p.id);
    const dep=d?.department?.map(id=>depts.get(id)).filter(Boolean).join('、')||p.team||'';
    const title=fullName(p)+(p.id===me.id?'（我）':'')+(dep?' · '+dep:'')+' · #'+p.id;
    return {id:p.id,title,search:(title+' '+(d?.alias||'')+' '+(d?.english_name||'')).toLowerCase()};
  });
  const controls=document.createElement('div');
  controls.className='ownerSearch';
  const label=field.closest('label');
  label.hidden=true;
  label.after(controls);
  const creation=f.dataset.action==='create';
  controls.innerHTML=`<div class="ownerHeading"><span>负责人</span>${creation?'<button type="button" class="batchToggle" aria-pressed="false">批量指定</button>':''}</div>
    <button type="button" class="findOwner"><span></span>${ic('ChevronRight')}</button>
    <div class="ownerChips" hidden></div>
    <div class="ownerLookup" hidden><input type="search" aria-label="查找负责人" placeholder="姓名、部门或站内编号" autocomplete="off">
    <button class="btn ghost myself" type="button">自己负责</button>
    <small></small><div class="ownerResults"></div>
    <button type="button" class="btn outline ownerDone" hidden>选好了</button></div>`;
  const panel=controls.querySelector('.ownerLookup'),q=panel.querySelector('input'),results=panel.querySelector('.ownerResults');
  const toggle=controls.querySelector('.findOwner'),self=controls.querySelector('.myself');
  const batch=controls.querySelector('.batchToggle'),chips=controls.querySelector('.ownerChips'),done=controls.querySelector('.ownerDone');
  function list(){
    const term=q.value.trim().toLowerCase();
    const matches=members.filter(p=>p.search.includes(term)&&(f.owners||p.id!==me.id));
    const shown=term?matches:matches.sort((a,b)=>(recent.indexOf(a.id)+1||50)-(recent.indexOf(b.id)+1||50));
    panel.querySelector('small').textContent=term?'找到 '+shown.length+' 位同事':recent.length?'最近安排过的同事优先':'可选同事';
    results.innerHTML=shown.map(p=>`<button type="button" data-owner="${p.id}" ${f.owners?'aria-pressed="'+f.owners.includes(p.id)+'"':''}>${esc(p.title)}</button>`).join('');
  }
  function choose(id){
    if(f.owners){
      const i=f.owners.indexOf(+id);
      if(i>=0)f.owners.splice(i,1);
      else if(f.owners.length<100)f.owners.push(+id);
      else return notify('每批最多 100 位负责人');
      results.querySelector('[data-owner="'+id+'"]')?.setAttribute('aria-pressed',String(i<0));
      field.dispatchEvent(new Event('change',{bubbles:true}));
      return;
    }
    field.value=id;field.dispatchEvent(new Event('change',{bubbles:true}));
    panel.hidden=true;toggle.setAttribute('aria-expanded','false');toggle.focus({preventScroll:true});
  }
  toggle.setAttribute('aria-expanded','false');
  toggle.onclick=()=>{
    panel.hidden=!panel.hidden;toggle.setAttribute('aria-expanded',String(!panel.hidden));
    if(!panel.hidden){q.value='';list();q.focus()}
  };
  q.oninput=list;
  q.onkeydown=e=>{
    if(e.isComposing)return;
    if(e.key==='Enter'){
      e.preventDefault();
      if(results.childElementCount===1)results.firstElementChild.click();
    }
    if(e.key==='Escape'){e.preventDefault();toggle.click();toggle.focus()}
  };
  results.onclick=e=>{const row=e.target.closest('[data-owner]');if(row)choose(row.dataset.owner)};
  self.onclick=()=>choose(me.id);
  done.onclick=()=>toggle.click();
  chips.onclick=e=>{
    const b=e.target.closest('[data-remove-owner]');
    if(b)choose(b.dataset.removeOwner);
  };
  f.setOwners=(ids,expand=false)=>{
    f.owners=ids;
    batch.setAttribute('aria-pressed',String(!!ids));
    batch.textContent=ids?'改为单人':'批量指定';
    chips.hidden=done.hidden=!ids;
    field.dispatchEvent(new Event('change',{bubbles:true}));
    if(!panel.hidden)toggle.click();
    if(expand)toggle.click();
  };
  if(batch)batch.onclick=()=>{
    if(f.owners){
      field.value=f.owners[0]||me.id;
      f.setOwners(null);
    }else f.setOwners(+field.value===me.id?[]:[+field.value],true);
  };
  const selected=()=>{
    if(f.owners){
      self.hidden=true;
      const text=f.owners.length?'已选 '+f.owners.length+' 人，每人一项独立任务':'请选择负责人，每人一项独立任务';
      toggle.querySelector('span').textContent=text;
      toggle.setAttribute('aria-label',text);
      chips.innerHTML=f.owners.map(id=>`<button type="button" data-remove-owner="${id}" aria-label="移除${nameOf(id)}">${nameOf(id)}${ic('X')}</button>`).join('');
      return;
    }
    const mine=+field.value===me.id;
    self.hidden=mine;
    const name=mine?'我 · '+fullName(me):field.selectedOptions[0]?.textContent||'选择同事';
    toggle.querySelector('span').textContent=name;
    toggle.setAttribute('aria-label','更换负责人，当前为'+name);
  };
  field.addEventListener('change',selected);selected();
  f.addEventListener('submit',e=>{
    if(f.owners?.length!==0)return;
    e.preventDefault();e.stopImmediatePropagation();
    if(panel.hidden)toggle.click();
    notify('请至少选择一位负责人');
  },true);
}

// Keep the server's established agreement format, including for a one-line personal task.
function fastCreate(f){
  const el=f.elements;
  dialog.classList.add('fastCreate');
  f.simple=true;
  el.title.maxLength=120;
  el.title.autocomplete='off';
  const title=el.title.closest('label'),terms=el.requirements.closest('label'),goal=el.brief.closest('label');
  goal.firstChild.nodeValue='任务目标（选填）';
  terms.firstChild.nodeValue='交付要求（选填）';
  el.brief.required=el.requirements.required=false;
  el.brief.placeholder='留空时沿用任务名称';
  el.requirements.placeholder='例如，按型号列出箱数和缺口';
  const more=document.createElement('details');
  more.className='optional extraTerms';
  more.innerHTML='<summary>目标与交付要求</summary><div class="optFields"></div>';
  title.after(more);
  more.lastChild.append(goal,terms);
  more.lastChild.insertAdjacentHTML('beforeend','<small>留空时沿用任务名称。</small>');
  const owner=el.owner.closest('label'),holder=owner.closest('.pair');
  const lookup=f.querySelector('.ownerSearch');
  if(title.closest('.taskFields'))more.after(owner,lookup);
  else holder.before(owner,lookup);
  holder.classList.add('dueChoice');
  const settings=document.createElement('details');
  settings.className='optional taskSettings';
  settings.innerHTML='<summary>更多设置 · 优先级、协作人、附件</summary><div class="optFields"></div>';
  const priority=el.priority.closest('label'),file=el.fileRequired.closest('label');
  file.after(settings);
  settings.lastChild.append(priority,file);
  const rest=[...f.querySelectorAll('.fields > details.optional')].filter(d=>d!==settings&&d!==more);
  if(rest.length){
    rest[0].before(settings);
    settings.lastChild.append(...rest);
    if(rest.some(d=>d.open))settings.open=true;
  }
  const upload=el.files?.closest('label');
  if(upload)settings.lastChild.insertBefore(upload,rest[0]||null);
  const privacy=el.restricted?.closest('label');
  if(privacy)upload.after(privacy);
  const dateField=el.due;
  const dates=document.createElement('div');
  dates.className='dateChoices';
  holder.append(dates);
  function refreshDates(){
    const now=stationNow(),today=deadlines.day(now),tomorrow=deadlines.next(today);
    dates.innerHTML=[['今天',today],['明天',tomorrow],['后天',deadlines.next(tomorrow)]]
      .filter(([,d])=>d>=deadlines.earliest(now)).map(([label,d])=>`<button type="button" data-date="${d}" aria-pressed="${dateField.value===d}">${label}</button>`).join('');
  }
  dates.onclick=e=>{
    const choice=e.target.closest('[data-date]');
    if(!choice)return;
    dateField.value=choice.dataset.date;
    dateField.dispatchEvent(new Event('input',{bubbles:true}));
  };
  for(const type of ['input','change','blur'])dateField.addEventListener(type,refreshDates);
  refreshDates();
  if(S.draftEnabled){
    const talk=document.createElement('button');
    talk.className='btn ghost fastTalk';talk.type='button';
    talk.innerHTML=ic('Sparkles')+'对话整理';
    dialog.querySelector('.dialogtop .grow').after(talk);
    talk.onclick=()=>{
      if(f.owners||[...el].some(e=>e.type==='file'?e.files.length:e.type==='checkbox'?e.checked:
        e.tagName==='SELECT'?!e.disabled&&e.value!==e.dataset.initial:e!==el.title&&e.value&&e.value!==e.defaultValue)){
        return notify('已填写其他任务设置，请先保留当前表单或取消后使用工作对话。');
      }
      const text=el.title.value.trim();
      if(homeSession?.abort||homeSession?.draft().text.trim())return notify('工作对话中还有未处理的内容，请先处理。');
      close();talkHub('create');
      if(text){const field=$('#homeTalk textarea');field.value=text;field.dispatchEvent(new Event('input'))}
    };
    for(const select of f.querySelectorAll('select'))select.dataset.initial=select.value;
  }
  el.title.focus({preventScroll:true});
}
