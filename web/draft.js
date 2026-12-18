// Only explicit confirmation publishes a private draft.
function newTask(parent=null,goal=null,saved=null,prefill=''){
  if(!S.draftEnabled)return compose(null,parent,goal);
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
  let text=saved?.turns[0]?.input.text||prefill,intent=saved?.turns.at(-1)?.input.intent||'auto',answers=[],drafts=[],questions=[];
  let dialogue=saved?{id:saved.id,revision:saved.revision,request:crypto.randomUUID()}:null;
  const turns=saved?.turns.slice()||[];
  function restore(r){
    drafts=r.items.map(x=>{
      const lines=[x.deliverable,x.criteria].join('\n').split('\n').map(s=>s.trim()).filter(Boolean);
      return {...x,requirements:x.requirements??[...new Set(lines)].join('\n'),needsReview:x.needsReview??!!x.reviewer,
        goals:[...seedGoals],parents:parent?[parent]:[],risk:'normal'};
    });
    questions=r.questions;
  }
  function original(){
    return disclosure('查看原始描述和补充',turns.map(t=>'<div class="rawTurn">'+esc(t.input.text)+
      t.input.answers.map(a=>'<small>'+esc(a.question)+'</small>'+esc(a.answer)).join('')+'</div>').join(''));
  }
  const tool=(label,action,icon='')=>`<button type="button" class="btn ghost" data-draft="${action}">${icon?ic(icon):''}${label}</button>`;
  const manual=()=>tool('手动填写','manual','Pencil');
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
          if(f.elements.refine?.value.trim())throw Error('还有补充内容未整理，请先按这句话调整或清空补充。');
          await publishBatch(f);
        }
        else await organize(f,step);
      }catch(ex){
        if(!f.isConnected||ex.name==='AbortError')return;
        error.textContent=ex.message;error.scrollIntoView({block:'nearest'});
      }
    };
    if(step==='review')f.onkeydown=e=>{
      if(e.key==='Enter'&&!e.isComposing&&e.target.tagName==='INPUT'){
        e.preventDefault();if(e.target.name==='refine')f.requestSubmit(f.querySelector('[data-refine]'));
      }
    };
    f.onclick=e=>{
      const button=e.target.closest('[data-draft]');if(!button)return;
      const action=button.dataset.draft;
      if(action==='manual'){
        if(step==='describe')text=f.elements.description.value;
        compose(null,parent,goal);
        if(text.trim()){
          const field=dialog.querySelector('[name=brief]');
          if(text.trim().length<=3000)field.value=text.trim().replace(/\s*\n\s*/g,' ');
          else field.closest('label').before(Object.assign(document.createElement('p'),{textContent:text, className:'bodytext'}));
        }
      }else if(action==='resume')return openTalk(saved.id).catch(e=>notify(e.message));
      else if(action==='back')describe();
      else if(action==='review')review();
    };
    return f;
  }
  function describe(){
    const f=frame('describe',`<label class="draftPrompt" for="workWords">要做什么工作？</label>
      <div class="wordBox"><textarea id="workWords" name="description" maxlength="8000" rows="6" placeholder="直接粘贴一段讨论，或写下你想完成的事。可以带上负责人、交付时间和结果要求。">${esc(text)}</textarea>
      <div class="between"><span>${ic('Sparkles')} DeepSeek</span><small class="wordCount"></small></div></div>
      <div class="sampleLine"><span>试试示例</span>${['一项任务','多人交接','信息待补充'].map((v,i)=>`<button type="button" data-example="${i}">${i===1&&!demoLead?'两项交接':v}</button>`).join('')}</div>
      <p class="draftNote">描述和补充会发送给 DeepSeek 并保留在「工作对话」。发布前仅自己可见。</p>`,
      `<label class="intent"><select aria-label="任务拆分方式" name="intent">${[['auto','自动判断'],['single','保留一项'],['split','拆成多项']].map(([v,l])=>option(v,l,intent)).join('')}</select></label><div class="grow"></div>${submit('整理成草稿','Sparkles')}`,manual());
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
  function clarify(){
    const f=frame('clarify',`<div class="draftHeading">${ic('MessageCircle')}<h3>还需要确认${questions.length===1?'一点':'两点'}</h3></div>
      <p>已整理出 ${drafts.length} 项草稿。可以直接用一句话回答，也可以稍后在草稿里修改。</p>
      ${questions.map((q,i)=>`<label class="question"><small>${drafts.length>1?'任务 '+q.task+' · ':''}${esc(drafts[q.task-1]?.title)}</small>
        ${esc(q.question)}<input name="answer${i}" maxlength="800" placeholder="${q.field==='due'?'例如，明天':'写下补充信息'}" autocomplete="off"></label>`).join('')}
      ${original()}`,
      tool('直接改草稿','review')+'<div class="grow"></div>'+submit('补充后整理','ArrowRight'),tool('修改描述','back'));
    const enable=()=>f.querySelector('.draftGo').disabled=!questions.some((q,i)=>f.elements['answer'+i].value.trim());
    f.oninput=enable;enable();f.elements.answer0.focus();
  }
  async function organize(f,step){
    let message,edits=[];
    answers=[];
    if(step==='describe'){
      text=f.elements.description.value;intent=f.elements.intent.value;
      if(!text.trim())return;
      message=text;
    }else if(step==='review'){
      message=f.elements.refine.value;
      if(!message.trim())return f.elements.refine.focus();
      edits=[...f.querySelectorAll('.draftCard')].map((card,i)=>Object.fromEntries(
        Object.entries(readCard(card)).filter(([k,v])=>k==='due'?v!==card.querySelector('[name=due]').defaultValue:
          JSON.stringify(drafts[i][k]??(v===null?null:typeof v==='boolean'?false:''))!==JSON.stringify(v))));
    }else{
      answers=questions.map((q,i)=>({...q,answer:f.elements['answer'+i].value})).filter(a=>a.answer.trim());
      if(!answers.length)return review();
      message='补充上一轮问题的回答';
    }
    const go=f.querySelector('.draftGo'),original=go.innerHTML;
    const enabled=Array.from(f.elements).filter(el=>!el.disabled&&el.dataset.a!=='close');
    const ctrl=new AbortController(),abort=()=>ctrl.abort();
    dialog.addEventListener('close',abort,{once:true});
    f.setAttribute('aria-busy','true');enabled.forEach(el=>el.disabled=true);
    go.innerHTML=ic('Loader','turning')+'正在整理…';
    const stop=document.createElement('button');stop.type='button';stop.className='btn ghost';stop.textContent='停止';stop.onclick=abort;
    go.before(stop);
    try{
      const r=await request('draft',{kind:'create',text:message,intent,answers,parent,goal,asUser:me.id,
        thread:dialogue?.id,revision:dialogue?.revision},ctrl.signal);
      if(!r||!f.isConnected||ctrl.signal.aborted)return;
      dialogue=r.dialogue;turns.push({input:{text:message,answers}});
      const prior=drafts;
      restore(r);
      for(const [i,changes] of edits.entries()){
        if(!Object.keys(changes).length)continue;
        const d=drafts.length===prior.length&&drafts[i];
        if(d&&(drafts.length===1||prior[i].title===d.title)){
          Object.assign(d,changes);
          d.warnings.push('已保留本轮手动修改，请核对与新指令是否一致。');
        }else drafts[0].warnings.push('任务结构有变化，请重新核对此前的手动修改。');
      }
      if(questions.length)clarify();else review();
    }finally{
      dialog.removeEventListener('close',abort);stop.remove();go.innerHTML=original;f.removeAttribute('aria-busy');enabled.forEach(el=>el.disabled=false);
    }
  }
  const ownerOptions=id=>option('','请选择',id)+peopleOptions(id,me.manager?S.people:[me]);
  function buildCard(d,i){
    const more=sel('优先级','priority', ['紧急','常规','较低'].map((n,j)=>option(j+1,n,d.priority)).join(''))+
      sel('影响范围','risk',[['normal','常规'],['high','高风险'],['low','低风险']].map(([v,n])=>option(v,n,d.risk)).join(''))+
      (S.goals.length?'<b>关联目标</b>'+choices('goals',S.goals.map(g=>[g.id,g.name]),d.goals):'')+
      '<b>协作人</b>'+choices('helpers',S.people.filter(p=>p.active).map(p=>[p.id,fullName(p)]),d.helpers)+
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
      ${disclosure('更多设置 · 协作人、目标、输入与资源',more)}
      ${drafts.length>1?'<button type="button" class="btn ghost urgent dropDraft">移除这一项</button>':''}
      </div></details>`;
  }
  function readCard(card){
    const data={};
    for(const field of card.querySelectorAll('input,textarea,select')){
      if(field.type!=='checkbox')data[field.name]=field.value.trim();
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
    if(me.manager){data.visibility=readAudience(card);delete data.audienceMode}
    return data;
  }
  function review(){
    const f=frame('review',`<div class="draftHeading">${ic('ListChecks')}<h3>核对 ${drafts.length} 项草稿</h3></div>
      <p class="draftIntro">${drafts.length>1?'展开可修改或移除。':''}任务默认全员可见。发起人、负责人和协作人需可见整批任务才可查看本批原话。</p>
      ${saved?.assistant?'':`<div class="refine"><input name="refine" aria-label="补充修改" placeholder="还想调整？例如，第二项改到周五" maxlength="2000">
        <button type="submit" class="btn outline" data-refine="yes">按这句话调整</button></div>`}
      <div class="draftList">${drafts.map(buildCard).join('')}</div>
      ${original()}`,
      (saved?.assistant?tool('回到对话','resume','ArrowLeft'):tool('修改描述','back','ArrowLeft'))+'<div class="grow"></div>'+submit('确认发布 '+drafts.length+' 项','Send'));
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
      const details=[d.visibility&&d.visibility.mode!=='all'?audienceLabels[d.visibility.mode]:'',d.priority===1?'紧急':'',...d.helpers.map(nameOf).map(n=>n+' 协作'),depend].filter(Boolean);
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
      bindDeadline(card);
      const original=deadlines.day(drafts[index].due),field=card.querySelector('[name=due]');
      if(original&&original<field.min){
        field.closest('label').before(Object.assign(document.createElement('p'),{
          className:'warning',textContent:'原截止日期 '+original+' 已过，请核对新日期。'
        }));
      }
      if(refreshCard(card)||drafts[index].warnings.length||original<field.min)card.open=true;
      card.addEventListener('input',()=>refreshCard(card));
      card.addEventListener('change',()=>refreshCard(card));
      const remove=card.querySelector('.dropDraft');
      if(remove)remove.onclick=()=>{
        drafts=cards.map((node,k)=>({...readCard(node),warnings:drafts[k].warnings})).filter((_,k)=>k!==index);
        for(const d of drafts){
          if(d.inputs.includes(index+1))d.warnings.push('已移除这项工作依赖的草稿，请重新核对输入。');
          d.inputs=d.inputs.filter(n=>n!==index+1).map(n=>n>index+1?n-1:n);
        }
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
    body.set('data',JSON.stringify({action:'publishDrafts',asUser:me.id,confirmed:true,items,request:dialogue.request,dialogue}));
    saving=true;f.querySelector('.draftGo').disabled=true;
    try{
      const result=await request('action',body);if(!result)return;
      await refresh();
      close();
      if(saved?.assistant)await openTalk(saved.id);
      else if(result.task)detail(result.task);
      else pop('已发布 '+result.created+' 项任务',rows(result.tasks.map(task).filter(Boolean)));
      notify('已发布 '+result.created+' 项任务');
    }finally{saving=false;f.querySelector('.draftGo').disabled=false}
  }
  if(saved){
    restore(saved.turns.at(-1).proposal);
    if(questions.length&&!saved.assistant)clarify();else review();
  }else describe();
}
