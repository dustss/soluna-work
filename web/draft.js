// Keep the user's own words available even if the model is unavailable.
function fillTaskDescription(text){
  const words=text.trim(),f=dialog.querySelector('form');
  if(!words)return;
  const {title,brief}=f.elements;
  if(words.length<=title.maxLength&&!words.includes('\n'))title.value=words;
  const extra=f.querySelector('.extraTerms');
  if(extra)extra.open=true;
  if(words.length<=3000)brief.value=words.replace(/\s*\n\s*/g,' ');
  else brief.closest('label').before(Object.assign(document.createElement('p'),{textContent:words,className:'bodytext'}));
}

// Only explicit confirmation publishes a private draft.
function newTask(parent=null,goal=null,saved=null,prefill=''){
  function manualTask(text){
    if(!parent&&!goal&&canManageTable())tableEditor();
    else compose(null,parent,goal);
    fillTaskDescription(text);
  }
  if(!S.draftEnabled)return manualTask(prefill);
  const parentTask=parent?task(parent):null;
  const seedGoals=goal?[goal]:parentTask?.goals||[];
  const topic=parentTask?'拆分自「'+parentTask.title+'」':goal?'关联目标「'+S.goals.find(g=>g.id===goal)?.name+'」':'';
  const title=parent?'拆分任务':'新建任务';
  const demoLead=S.demo&&me.manager;
  const examples=[
    '明天我要给销售整理一份灰色样品可发清单，按型号列出库存、预留量和缺口。'+(S.demo?(me.manager?'请林晓验收。':'请陈川验收。'):''),
    demoLead?'请周宁明天盘点灰色样品，交一份库存表，列清现货、预留和缺口。林晓拿到库存表后，后天给销售一份发货排期，列明各批次日期和数量。两项都由我验收。':
    '明天我要先整理一份样品库存表，按型号列出现货和预留量。拿到库存表后，我再给销售做一份发货排期，列明各批次的日期和数量，后天交付。'+(S.demo?'两份都请陈川验收。':''),
    '我想把样品交付前经常漏掉的事情整理一下，方便下次寄样时同事直接照着用。'
  ];
  let intent=saved?.turns.at(-1)?.input.intent||'auto',drafts=[],questions=[];
  let dialogue=saved?{id:saved.id,revision:saved.revision,request:crypto.randomUUID()}:null;
  const turns=saved?.turns.slice()||[];
  function restore(r){
    drafts=r.items.map(x=>{
      const lines=[x.deliverable,x.criteria].join('\n').split('\n').map(s=>s.trim()).filter(Boolean);
      return {...x,requirements:x.requirements??[...new Set(lines)].join('\n'),needsReview:x.needsReview??!!x.reviewer,
        goals:[...seedGoals],parents:parent?[parent]:[]};
    });
    questions=r.questions;
  }
  function original(){
    return disclosure('查看原始描述和补充',turns.map(t=>'<div class="rawTurn">'+esc(t.input.text)+
      t.input.answers.map(a=>'<small>'+esc(a.question)+'</small>'+esc(a.answer)).join('')+'</div>').join(''));
  }
  const tool=(label,action,icon='')=>`<button type="button" class="btn ghost" data-draft="${action}">${icon?ic(icon):''}${label}</button>`;
  const submit=(label,icon)=>`<button class="btn primary draftGo" type="submit">${ic(icon)}${label}</button>`;
  function frame(step,body,footer,head=''){
    show(`<form class="draftFlow" data-step="${step}" novalidate>
      <div class="dialogtop"><h2>${title}</h2><div class="grow"></div>${head}${ico('关闭','close','X')}</div>
      <div class="draftBody">${topic?'<div class="draftTopic">'+esc(topic)+'</div>':''}${body}
        <div class="error" role="alert"></div>
      </div><div class="footer">${footer}</div></form>`);
    dialog.className='taskDraft';
    const f=dialog.querySelector('.draftFlow');
    f.onsubmit=async e=>{
      e.preventDefault();e.stopPropagation();
      if(saving||f.getAttribute('aria-busy')==='true')return;
      const error=f.querySelector('.error');error.textContent='';
      try{
        if(step==='review'&&e.submitter?.dataset.refine!=='yes'){
          if(f.elements.refine?.value.trim())throw Error('还有未发送的补充，请先发送或清空后再发布。');
          await publishBatch(f);
        }
        else await organize(f,step);
      }catch(ex){
        if(!f.isConnected||ex.name==='AbortError')return;
        error.textContent=ex.message;error.scrollIntoView({block:'nearest'});
      }
    };
    f.onkeydown=e=>{
      if(e.key!=='Enter'||e.isComposing||e.keyCode===229)return;
      if(e.target===f.elements.description||e.target===f.elements.refine){
        if(e.shiftKey||!(e.metaKey||e.ctrlKey||matchMedia('(pointer:fine)').matches))return;
        e.preventDefault();
        const send=f.querySelector(step==='describe'?'.draftGo':'[data-refine]');
        if(!send.disabled)f.requestSubmit(send);
      }else if(e.target.tagName==='INPUT')e.preventDefault();
    };
    f.onclick=e=>{
      const action=e.target.closest('[data-draft]')?.dataset.draft;
      if(['manual','batch','repeat'].includes(action)){
        manualTask(f.elements.description.value);
        const form=dialog.querySelector('form');
        if(action==='batch')form.setOwners([],true);
        if(action==='repeat')form.querySelector('.repeatToggle').click();
      }
      if(action==='resume')close();
      if(action==='edit'){
        const cards=[...f.querySelectorAll('.draftCard')];
        const card=cards.find(node=>node.querySelector('.cardDigest em'))||cards[0];
        card.open=true;
        const field=[...card.querySelectorAll('[name=title],[name=owner],[name=due],[name=reviewer],[name=brief],[name=requirements]')]
          .find(el=>!el.disabled&&!el.value.trim())||card.querySelector('[name=title]');
        field.focus();field.scrollIntoView({block:'center'});
      }
    };
    return f;
  }
  function describe(){
    const f=frame('describe',`<div class="draftHeading">${ic('Sparkles')}<label class="draftPrompt" for="workWords">想安排什么任务？</label></div>
      <p class="draftIntro">说说要做的事，生成草稿后可以继续对话，也可以手动补充。</p>
      <div class="wordBox"><textarea id="workWords" name="description" maxlength="8000" rows="4" placeholder="例如，明天我来盘点样品，整理一份按型号分类的库存表。">${esc(prefill)}</textarea>
      <div class="between"><span>只生成草稿，确认后才发布</span><small class="wordCount"></small></div></div>
      <div class="sampleLine"><span>试试示例</span>${['一项任务','多人交接','信息待补充'].map((v,i)=>`<button type="button" data-example="${i}">${i===1&&!demoLead?'两项交接':v}</button>`).join('')}</div>
      <div class="createWays">
        ${tool('批量创建','batch','Users')}
        ${parent?'':tool('定时创建','repeat','RefreshCcw')}
        <small>${parent?'每位负责人各完成一项子任务':'每人一项，可按日、周、月重复'}</small>
      </div>
      <p class="draftNote">对话内容会发送给 DeepSeek，保存在「工作对话」的历史记录里。发布前仅自己可见。</p>`,
      `<label class="intent"><select aria-label="任务拆分方式" name="intent">${[['auto','自动判断'],['single','保留一项'],['split','拆成多项']].map(([v,l])=>option(v,l,intent)).join('')}</select></label><div class="grow"></div>${submit('发送','Send')}`,tool('手动填写','manual','Pencil'));
    const field=f.elements.description;
    function count(){
      f.querySelector('.wordCount').textContent=field.value.length+' / 8000';
      f.querySelector('.draftGo').disabled=!field.value.trim();
      for(const b of f.querySelectorAll('[data-example]'))b.disabled=!!field.value.trim()&&!examples.includes(field.value);
    }
    for(const b of f.querySelectorAll('[data-example]'))b.onclick=()=>{
      field.value=examples[+b.dataset.example];count();field.focus();
    };
    field.oninput=count;count();field.focus();
  }
  // Manual fields are local to the form. Keep them across follow-ups and removals.
  function manualChanges(card,i){
    const changes={...drafts[i].manual};
    for(const [key,value] of Object.entries(readCard(card))){
      if(JSON.stringify(card.initial[key])!==JSON.stringify(value))changes[key]=value;
    }
    return changes;
  }
  async function organize(f,step){
    const start=step==='describe';
    const field=start?f.elements.description:f.elements.refine;
    const message=field.value;
    if(!message.trim())return field.focus();
    if(start)intent=f.elements.intent.value;
    const cards=[...f.querySelectorAll('.draftCard')];
    const edits=cards.map(manualChanges);
    const go=f.querySelector(start?'.draftGo':'[data-refine]'),original=go.innerHTML;
    const enabled=Array.from(f.elements).filter(el=>!el.disabled&&el.dataset.a!=='close');
    const ctrl=new AbortController(),abort=()=>ctrl.abort();
    dialog.addEventListener('close',abort,{once:true});
    f.setAttribute('aria-busy','true');enabled.forEach(el=>el.disabled=true);
    go.innerHTML=ic('Loader','turning')+'正在整理…';
    const stop=document.createElement('button');stop.type='button';stop.className='btn ghost';stop.textContent='停止';stop.onclick=abort;
    go.before(stop);
    try{
      const r=await request('draft',{kind:'create',text:message,intent,parent,goal,asUser:me.id,
        thread:dialogue?.id,revision:dialogue?.revision},ctrl.signal);
      if(!r||!f.isConnected||ctrl.signal.aborted)return;
      dialogue=r.dialogue;turns.push({input:{text:message,answers:[]}});
      if(edits.some((manual,i)=>(Object.keys(manual).length||cards[i].querySelector('[name=files]').files.length)&&
          (r.items.length!==drafts.length||drafts.length>1&&drafts[i].title!==r.items[i].title))){
        // A split or reorder must never move private files or permissions to a different task.
        throw Error('任务数量或顺序变了，已保留原表单和附件。请清空补充输入框，直接在草稿里调整。');
      }
      restore(r);
      for(const [i,manual] of edits.entries()){
        const upload=cards[i].querySelector('[name=files]');
        if(!Object.keys(manual).length&&!upload.files.length)continue;
        const d=drafts[i];
        d.manual=manual;Object.assign(d,manual);
        if(upload.files.length)d.upload=upload;
        d.warnings.push('已保留手动修改，请核对与最新补充是否一致。');
      }
      review();
    }finally{
      dialog.removeEventListener('close',abort);stop.remove();go.innerHTML=original;f.removeAttribute('aria-busy');enabled.forEach(el=>el.disabled=false);
    }
  }
  const ownerOptions=id=>option('','请选择',id)+peopleOptions(id);
  function buildCard(d,i){
    const more=priorityField(d.priority)+
      (S.goals.length?'<b>关联目标</b>'+choices('goals',S.goals.map(g=>[g.id,g.name]),d.goals):'')+
      '<b>协作人</b>'+choices('helpers',S.people.filter(p=>p.active).map(p=>[p.id,fullName(p)]),d.helpers)+
      area('任务背景','context',d.context,false)+area('工作范围','scope',d.scope,false)+
      area('输入资料','materials',d.materials,false)+area('资源与约束','limits',d.limits,false)+
      choices('fileRequired',[[1,'提交时必须有成果附件']],d.fileRequired?[1]:[]);
    return `<details class="draftCard" data-idx="${i}" ${drafts.length===1?'open':''}>
      <summary><span class="draftNumber">${i+1}</span><div class="cardDigest"></div>${ic('ChevronRight')}</summary>
      <div class="cardEdit">
      ${d.warnings.length?'<div class="warning">'+d.warnings.map(esc).join('<br>')+'</div>':''}
      ${input('任务名称','title',d.title)}
      <div class="pair">${sel('负责人','owner',ownerOptions(d.owner))}${input('提交截止日期','due',deadlines.day(d.due||parentTask?.due||''),'date')}</div>
      ${reviewChoice(d)}
      ${audienceFields(d.visibility)}
      ${area('工作目标','brief',d.brief)}
      ${requirementsField(d.requirements)}
      ${i?'<div class="inputChoice"><b>交付前需要采用哪些成果？</b>'+
        choices('inputs',drafts.slice(0,i).map((v,k)=>[k+1,(k+1)+'. '+v.title]),d.inputs)+'</div>':''}
      ${disclosure('更多设置 · 优先级、协作人、目标与背景',more)}
      ${disclosure('添加任务附件',uploads()+'<small>附件仅在确认发布时上传，每批合计最多 6 个、25 MB。</small>',!!d.upload)}
      ${drafts.length>1?'<button type="button" class="btn ghost urgent dropDraft">移除这一项</button>':''}
      </div></details>`;
  }
  function readCard(card){
    const data={};
    for(const field of card.querySelectorAll('input,textarea,select')){
      if(field.name&&field.type!=='checkbox'&&field.type!=='file')data[field.name]=field.value.trim();
    }
    for(const key of ['owner','reviewer','priority'])data[key]=+data[key]||null;
    data.needsReview=card.querySelector('[name=needsReview]').checked;
    if(!data.needsReview)data.reviewer=null;
    for(const key of ['helpers','goals','inputs']){
      data[key]=Array.from(card.querySelectorAll('input[name='+key+']:checked'),v=>+v.value);
    }
    data.helpers=data.helpers.filter(id=>id!==data.owner);
    data.parents=parent?[parent]:[];
    data.fileRequired=card.querySelector('[name=fileRequired]').checked;
    data.restricted=card.querySelector('[name=restricted]').checked;
    data.visibility=readAudience(card);
    delete data.audienceMode;
    return data;
  }
  function review(){
    const latest=turns.at(-1).input.text;
    const chat=saved?.assistant?'':`<div class="draftChat">
      <div class="bubble human"><div class="rawTurn">${esc(latest)}</div></div>
      <div class="bubble response" role="status">
        <small>${ic('Sparkles')} 已整理成 ${drafts.length} 项草稿</small>
        ${questions.map(q=>'<div class="needReply">'+(drafts.length>1?'第 '+q.task+' 项 · ':'')+esc(q.question)+'</div>').join('')}
      </div>
      <div class="refine"><textarea rows="1" name="refine" aria-label="补充修改" placeholder="再补充一句…" maxlength="2000"></textarea>
        <button type="submit" class="btn outline" data-refine="yes">${ic('Send')}发送</button></div>
    </div>`;
    const f=frame('review',chat+`<div class="draftHeading">${ic('ListChecks')}<h3>核对并补充任务</h3></div>
      <p class="draftIntro">${drafts.length>1?'展开可修改或移除。':''}任务默认全员可见。原始对话仅对能查看整批任务的发起人、负责人和协作人开放。</p>
      <div class="draftList">${drafts.map(buildCard).join('')}</div>
      ${original()}`,
      (saved?.assistant?tool('回到对话','resume','ArrowLeft'):tool('手动补充','edit','Pencil'))+'<div class="grow"></div>'+submit('确认发布 '+drafts.length+' 项','Send'));
    if(f.elements.refine){
      const send=f.querySelector('[data-refine]');
      f.elements.refine.oninput=()=>{send.disabled=!f.elements.refine.value.trim()};
      f.elements.refine.oninput();
    }
    const cards=[...f.querySelectorAll('.draftCard')];
    function refreshCard(card){
      const i=+card.dataset.idx,owner=+card.querySelector('[name=owner]').value;
      syncReview(card.querySelector('.reviewChoice'),owner);
      for(const checkbox of card.querySelectorAll('[name=helpers]')){
        checkbox.disabled=+checkbox.value===owner;
        if(checkbox.disabled)checkbox.checked=false;
      }
      const d=readCard(card);
      const missing=!d.owner||d.needsReview&&!d.reviewer||!d.title||!d.due||!d.brief||!d.requirements;
      const warning=missing?'待补充':d.due<deadlines.earliest(stationNow())?'请核对日期':'';
      const depend=d.inputs.map(n=>'需要第 '+n+' 项成果').join('、');
      const files=card.querySelector('[name=files]').files.length;
      const details=[d.visibility&&d.visibility.mode!=='all'?audienceLabels[d.visibility.mode]:'',d.priority===1?'紧急':'',
        ...d.helpers.map(nameOf).map(n=>n+' 协作'),depend,files?files+' 个'+(d.restricted?'受限':'')+'附件':''].filter(Boolean);
      card.querySelector('.cardDigest').innerHTML=`<b>${esc(d.title||'未命名任务')}${warning?'<em>'+warning+'</em>':''}</b>
        <span>${d.owner?nameOf(d.owner):'待指定'}负责 · ${d.due?dueLabel(d.due)+' 截止':'日期待定'} · ${d.reviewer?nameOf(d.reviewer)+'验收':d.needsReview?'验收人待定':'无需验收'}</span>
        <span class="digestOutput">交付　${esc(d.requirements||'待补充')}</span>
        ${details.length?'<small>'+details.join(' · ')+'</small>':''}`;
      for(const node of cards.slice(i+1)){
        const box=node.querySelector('input[name=inputs][value="'+(i+1)+'"]');
        if(box)box.nextSibling.textContent=(i+1)+'. '+(d.title||'未命名任务');
      }
      return missing||!!warning;
    }
    cards.forEach((card,index)=>{
      const d=drafts[index];
      if(d.upload)card.querySelector('[name=files]').replaceWith(d.upload);
      attachmentPaste.bind(card);
      card.querySelector('[name=restricted]').checked=!!d.restricted;
      bindDeadline(card,true);
      const original=deadlines.day(drafts[index].due),field=card.querySelector('[name=due]');
      if(original&&original<field.min){
        field.closest('label').before(Object.assign(document.createElement('p'),{
          className:'warning',textContent:'原截止日期 '+original+' 已过，请核对新日期。'
        }));
      }
      if(refreshCard(card)||drafts[index].warnings.length||original<field.min)card.open=true;
      card.initial=readCard(card);
      card.addEventListener('input',()=>refreshCard(card));
      card.addEventListener('change',()=>refreshCard(card));
      const remove=card.querySelector('.dropDraft');
      if(remove)remove.onclick=()=>{
        if(f.elements.refine?.value.trim())return notify('请先发送或清空未发送的补充。');
        drafts=cards.map((node,k)=>{
          const file=node.querySelector('[name=files]');
          return {...readCard(node),manual:manualChanges(node,k),warnings:drafts[k].warnings,upload:file.files.length?file:null};
        }).filter((_,k)=>k!==index);
        for(const d of drafts){
          if(d.inputs.includes(index+1))d.warnings.push('已移除这项工作依赖的草稿，请重新核对输入。');
          d.inputs=d.inputs.filter(n=>n!==index+1).map(n=>n>index+1?n-1:n);
          d.manual.inputs=d.inputs;
        }
        questions=questions.filter(q=>q.task!==index+1).map(q=>({...q,task:q.task>index+1?q.task-1:q.task}));
        review();
      };
    });
  }
  async function publishBatch(f){
    const cards=[...f.querySelectorAll('.draftCard')],items=cards.map(readCard);
    for(const [i,d] of items.entries()){
      const invalid=['title','owner','reviewer','due','brief','requirements'].find(k=>!d[k]&&(k!=='reviewer'||d.needsReview));
      const error=invalid||d.due<deadlines.earliest(stationNow())&&'due';
      if(error){
        const field=cards[i].querySelector('[name='+error+']');
        cards[i].open=true;
        field.closest('details').open=true;
        field.focus();
        field.setCustomValidity(invalid?'请补充这一项':'请重新选择截止日期');
        field.reportValidity();field.setCustomValidity('');
        return;
      }
    }
    const body=new FormData();
    for(const [i,card] of cards.entries()){
      const files=[...card.querySelector('[name=files]').files];
      if(files.some(file=>!file.size))throw Error('第 '+(i+1)+' 项含空附件，请重新选择。');
      items[i].fileCount=files.length;
      for(const file of files)body.append('files',file);
    }
    body.set('data',JSON.stringify({action:'publishDrafts',asUser:me.id,confirmed:true,items,request:dialogue.request,dialogue}));
    saving=true;f.querySelector('.draftGo').disabled=true;
    try{
      const result=await request('action',body);if(!result)return;
      close();
      try{await refresh()}catch{return notify('任务已发布，列表刷新失败，请刷新后查看。')}
      if(saved?.assistant)await openTalk(saved.id);
      else if(result.task&&canManageTable())return tableSaved(result,'create');
      else if(result.task)detail(result.task);
      else pop('已发布 '+result.created+' 项任务',rows(result.tasks.map(task).filter(Boolean)));
      notify('已发布 '+result.created+' 项任务');
    }finally{saving=false;f.querySelector('.draftGo').disabled=false}
  }
  if(saved){
    restore(saved.turns.at(-1).proposal);
    review();
  }else describe();
}
