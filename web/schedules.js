// Simple repeated tasks use the same editor and permissions as a single task.
function repeatText(rule){
  const {interval:n,unit}=rule;
  const suffix={day:'天',week:'周',month:'个月'}[unit];
  return n===1?{day:'每天',week:'每周',month:'每月'}[unit]:'每 '+n+' '+suffix;
}
function dueOffset(days){
  return (days===0?'当天':days===1?'次日':days+' 天后')+' 19:00 截止';
}
function bindRepeat(f,sync){
  const due=f.elements.due;
  const holder=due.closest('.pair');
  const box=document.createElement('section');
  box.className='repeatSettings';
  const now=stationNow().slice(0,16);
  const first=(now.slice(11)<'09:00'?deadlines.day(now):deadlines.next(now))+'T09:00';
  box.innerHTML=`<label class="check"><input type="checkbox" class="repeatToggle">定时创建
    <small>按周期重复，上一期未完成也会继续</small></label>
    <fieldset class="repeatFields" hidden disabled>
      <div class="repeatGrid">
        <label>首次创建（北京时间）<input type="datetime-local" class="repeatStart" value="${first}" min="${now}" max="2099-12-31T23:59" required></label>
        <label class="check"><input type="checkbox" class="immediate">立即创建首期</label>
        <label>每隔<span class="repeatPair">
          <input type="number" min="1" max="365" value="1" class="repeatInterval" required aria-label="重复间隔">
          <select class="repeatUnit" aria-label="周期单位"><option value="day">天</option><option value="week">周</option><option value="month">个月</option></select>
        </span></label>
        <label>每期截止<span class="repeatPair">
          <input type="number" class="dueDays" min="0" max="365" value="0" required aria-label="创建几天后截止">
          <span>天后 19:00</span>
        </span></label>
      </div>
      <div class="repeatPreview" aria-live="polite"></div>
    </fieldset>`;
  holder.before(box);
  const toggle=box.querySelector('.repeatToggle'),fields=box.querySelector('fieldset');
  const start=box.querySelector('.repeatStart'),immediate=box.querySelector('.immediate');
  const interval=box.querySelector('.repeatInterval'),unit=box.querySelector('.repeatUnit'),days=box.querySelector('.dueDays');
  const preview=box.querySelector('.repeatPreview');
  f.readRepeat=()=>toggle.checked?{immediate:immediate.checked,start:immediate.checked?stationNow().slice(0,16):start.value,
    interval:interval.valueAsNumber,unit:unit.value,dueDays:days.valueAsNumber}:null;
  function update(){
    const rule=f.readRepeat();
    fields.hidden=fields.disabled=!rule;
    due.disabled=!!rule;
    (holder.classList.contains('dueChoice')?holder:due.closest('label')).hidden=!!rule;
    if(!rule)return;
    start.disabled=immediate.checked;
    days.min=rule.start.slice(11)>='19:00'?'1':'0';
    if(days.min==='1'&&days.value==='0')days.value='1';
    const {start:at,dueDays}=f.readRepeat();
    preview.textContent='';
    if(!at||!start.validity.valid&&!start.disabled||!interval.validity.valid||!days.validity.valid)return;
    const anchored=deadlines.keepMonthDay(rule,f.previousRule,f.expectedSlot);
    const next=deadlines.after(anchored,at);
    const weekday=unit.value==='week'?'（周'+'日一二三四五六'[new Date(at+'Z').getUTCDay()]+'）':'';
    const end=deadlines.addDays(at,dueDays);
    preview.innerHTML=`<b>首期　${at.replace('T',' ')}${weekday}</b><br>截止　${end} 19:00
      <br>下期　${next.replace('T',' ')}
      ${unit.value==='month'&&(anchored.monthDay||+at.slice(8,10))>28?'<br>当月没有这一天时，在当月最后一天创建。':''}`;
  }
  for(const type of ['input','change'])box.addEventListener(type,()=>{update();sync()});
  f.fillRepeat=rule=>{
    toggle.checked=true;
    start.value=rule.start;
    interval.value=rule.interval;
    unit.value=rule.unit;
    days.value=rule.dueDays;
    update();sync();
  };
}

function scheduleButton(){
  const fault=S.schedules?.filter(p=>p.fault).length;
  return btn('定时任务'+(fault?' · '+fault+' 异常':''),'schedules','','ghost scheduleLink'+(fault?' urgent':''),'RefreshCcw');
}
function scheduleList(focus){
  const plans=S.schedules||[];
  const card=row=>{
    const {id,terms,rule,nextAt,fault}=row;
    const manage=btn(nextAt?'暂停':'恢复',nextAt?'schedule-pause':'schedule-resume',id,'outline')+
      (row.creator===me.id?btn('编辑','schedule-edit',id,'ghost'):'')+
      btn('结束','schedule-end',id,'ghost urgent');
    return `<article class="scheduleCard" data-schedule="${id}">
      <div class="between"><b>${esc(terms.title)}</b><span class="tag ${nextAt?'green':'orange'}">${nextAt?'已启用':fault?'异常暂停':'已暂停'}</span></div>
      <p>${repeatText(rule)}　${dueOffset(rule.dueDays)} · 每期 ${terms.owners.length} 项</p>
      <p>负责人　${terms.owners.map(nameOf).join('、')}</p>
      <small>${nameOf(row.creator)} 创建 · ${terms.reviewer?nameOf(terms.reviewer)+'验收':'无需验收'} · ${audienceLabels[terms.visibility.mode]}${row.files.length?' · '+row.files.length+' 个附件':''}</small>
      ${nextAt?'<strong>下次创建　'+nextAt.replace('T',' ')+'</strong>':'<small>恢复后从 '+deadlines.after(rule,stationNow().slice(0,16)).replace('T',' ')+' 开始</small>'}
      ${fault?'<p class="warning">'+esc(fault)+'。请核对后重新启用。</p>':''}
      <div class="scheduleActions">${row.issued?btn('已创建 '+row.issued+' 项','schedule-history',id,'ghost'):'<small>尚未创建任务</small>'}
        <div class="grow"></div>${manage}</div>
    </article>`;
  };
  pop('定时任务',`<div class="scheduleIntro"><small>${me.manager?'管理员可暂停、恢复或结束团队计划。':'这里列出你创建的计划。'}时间均为北京时间。暂停和结束都保留已创建的任务。</small>
    ${btn('新建计划','schedule-new','','primary','Plus')}</div>
    ${plans.map(card).join('')||empty('暂无定时任务','RefreshCcw')}`);
  dialog.classList.add('scheduleList');
  const target=focus&&dialog.querySelector('[data-schedule="'+focus+'"]');
  if(target){
    target.classList.add('highlight');
    target.scrollIntoView({block:'center'});
  }
}

function editSchedule(row){
  compose();
  const f=dialog.querySelector('form'),el=f.elements;
  const {terms:d,rule,files}=row;
  Object.assign(f.meta,{schedule:row.id,version:row.version});
  dialog.querySelector('h2').textContent='编辑定时任务';
  f.querySelector('.repeatToggle').closest('label').hidden=true;
  f.querySelector('.fastTalk')?.remove();
  const now=stationNow().slice(0,16);
  const next=row.nextAt&&row.nextAt>=now?row.nextAt:deadlines.after(rule,now);
  f.previousRule=rule;f.expectedSlot=next;
  f.fillRepeat({...rule,start:next});
  const valid=d.owners.filter(id=>personOf(id).active);
  if(valid.length===1&&valid.length===d.owners.length){
    el.owner.value=valid[0];el.owner.dispatchEvent(new Event('change',{bubbles:true}));
  }else f.setOwners(valid);
  for(const key of ['title','brief','priority','materials','scope','context','limits'])el[key].value=d[key];
  el.requirements.value=d.criteria;
  el.needsReview.checked=!!d.reviewer;
  el.reviewer.value=d.reviewer||'';
  el.fileRequired.checked=d.fileRequired;
  el.restricted.checked=d.restricted;
  for(const [key,ids] of Object.entries({helpers:d.helpers,goals:d.goals,viewPeople:d.visibility.people||[],viewDepartments:d.visibility.departments||[]})){
    for(const input of f.querySelectorAll('[name='+key+']'))input.checked=ids.some(v=>String(v)===input.value);
  }
  el.audienceMode.value=d.visibility.mode;
  el.audienceMode.dispatchEvent(new Event('change',{bubbles:true}));
  const changed=valid.length!==d.owners.length||d.helpers.some(id=>!personOf(id).active)||
    d.reviewer&&!el.reviewer.value||d.goals.some(id=>!S.goals.some(g=>g.id===id))||
    d.visibility.people?.some(id=>!personOf(id).active)||d.visibility.departments?.some(key=>!S.audienceDepartments.some(g=>g.key===key));
  f.querySelector('.fields').insertAdjacentHTML('afterbegin',`<small class="${changed?'warning':''}">
    ${changed?'已移除失效的成员、部门或目标，请重新核对。':''}保存后启用新设置，仅影响之后的任务。</small>`);
  if(files.length){
    f.querySelector('.taskSettings').open=true;
    el.files.closest('label').before(Object.assign(document.createElement('div'),{
      innerHTML:`<label class="check"><input type="checkbox" name="keepFiles" checked>继续使用原附件</label>
        <small>${files.map(x=>esc(x.filename)).join('、')}。换文件或移除全部附件时，请先取消勾选。</small>`
    }));
  }
}

async function scheduleControl(action,id){
  if(action==='schedules')return scheduleList();
  if(action==='schedule-new'){
    compose();dialog.querySelector('.repeatToggle').click();return;
  }
  const row=S.schedules.find(r=>r.id===+id);
  if(!row)return notify('计划已更新，请刷新');
  if(action==='schedule-edit')return editSchedule(row);
  if(action==='schedule-history'){
    const list=S.tasks.filter(t=>t.schedule===row.id).sort((a,b)=>b.id-a.id);
    return pop('定时创建记录',btn('返回计划','schedules','','ghost','ArrowLeft')+
      '<p>共创建 '+row.issued+' 项，以下仅列出未废弃的任务。</p>'+rows(list));
  }
  if(action==='schedule-end'){
    pop('结束定时任务',`<b>${esc(row.terms.title)}</b><p>结束后无法恢复此计划。已经创建的任务不受影响。</p>
      <div class="scheduleActions">${btn('返回','schedules','','outline')+btn('确认结束','schedule-confirm',id,'primary')}</div>`);
    return;
  }
  saving=true;
  try{
    const confirmed=action==='schedule-confirm';
    const result=await request('action',{action:confirmed?'schedule-end':action,schedule:row.id,version:row.version,asUser:me.id,confirmed});
    if(!result)return;
    close();await refresh();
    if(!S)return;
    scheduleList(row.id);
    notify(confirmed?'定时任务已结束':result.nextAt?'已恢复，下次创建 '+result.nextAt.replace('T',' '):'已暂停，已有任务保留');
  }catch(e){
    if(e.status===409){close();await refresh();if(S)scheduleList()}
    notify(e.message);
  }finally{saving=false}
}
