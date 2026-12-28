// Conversation access and every state-changing action are checked again on the server.
const talkNames={create:'新建任务',task:'任务对话',daily:'今日总结',chat:'工作对话',plain:'工作对话',web:'工作对话',assistant:'工作对话'};
const actionNames=a=>({answer:'回答',plan:'个人安排',edit:'变更任务',evening:'今日总结',publishDrafts:'发布任务'}[a]||labels[a]||'建议');
const talkHeader=(title,back=true)=>`<div class="dialogtop">${back?ico('工作对话','talkHub','ArrowLeft'):''}<h2>${esc(title)}</h2><div class="grow"></div>${ico('关闭','close','X')}</div>`;
function wideTalk(html){
  show(html);dialog.classList.add('taskDraft');
}
function renderSources(sources=[]){
  if(!sources.length)return '';
  return '<div class="citations">'+sources.map(s=>{
    const title=(s.ref?'['+s.ref+'] ':'')+s.title+(s.revision?' · v'+s.revision:'')+(s.output?' · 成果 #'+s.output:'');
    if(s.kind==='web'&&/^https?:\/\//i.test(s.url)){
      return `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">${ic('ExternalLink')}<span>${esc(title)}<small>${esc(new URL(s.url).hostname)} ${esc(s.date)}</small></span></a>`;
    }
    if(s.kind==='task')return btn(title,'task',s.id,'tiny','ListChecks');
    if(s.kind==='knowledge')return btn(title,'readKnowledge',s.id+'-'+s.revision,'tiny','BookOpen');
    if(s.totals){
      const n=s.totals;
      return `<div class="statSource"><b>${esc(title)}</b><div>共 ${+n.total} 项　进行中 ${+n.doing+(+n.todo||0)}　待验收 ${+n.review}　已完成 ${+n.done}</div><small>其中逾期 ${+n.overdue} 项。</small></div>`;
    }
    return '<small>'+esc(title)+'</small>';
  }).join('')+'</div>';
}
function changeTable(values){
  const fields={title:'任务名称',brief:'目标',owner:'负责人',reviewer:'验收人',helpers:'协作人',due:'截止日期',priority:'优先级',
    requirements:requirementsLabel,deliverable:'交付物',criteria:'完成标准',materials:'输入',limits:'约束',target:'通知',date:'日期',minutes:'新增用时',
    day:'计划日',needed:'需要时间',proposed:'延期至',checked:'已核对',inputs:'前序任务'};
  return Object.entries(fields).map(([k,label])=>{
    const val=values?.[k];
    if(k==='reviewer'&&values?.needsReview===false)return '<div class="fieldFact"><small>验收人</small><span>无需验收</span></div>';
    if(!val||Array.isArray(val)&&!val.length)return '';
    const content=['owner','reviewer','target'].includes(k)?nameOf(val):k==='helpers'?val.map(nameOf).join('、'):
      k==='due'||k==='proposed'?esc(deadlines.day(val)):
      k==='priority'?['','紧急','常规','较低'][val]:k==='minutes'?esc(val)+' 分钟':
      esc(Array.isArray(val)?val.join('、'):String(val).replace(/(\d)T(\d)/,'$1 $2'));
    return '<div class="fieldFact"><small>'+label+'</small><span>'+content+'</span></div>';
  }).join('');
}
function speak(turn,details=false,current=false,origin=null){
  const p=turn.proposal,i=turn.input,receipt=p.receipt;
  const values=receipt?.values,items=values?.items||p.items;
  const body=values?.body??p.body;
  const verbatim=receipt?.action==='progress'&&body===i.text.replace(/^\s*[#＃]\d+\s*[:：,，]?\s*/,'').trim();
  const content=items?items.map((t,j)=>disclosure(receipt&&items.length===1?'查看发布内容':'第 '+(j+1)+' 项 · '+esc(t.title),changeTable(t)+
    (t.warnings||[]).map(w=>'<p class="warning">'+esc(w)+'</p>').join(''),current&&!receipt)).join(''):
    p.artifact?officePreview(p.artifact,origin):(verbatim?'':'<div class="rawTurn">'+esc(body)+'</div>')+changeTable(values||{...p.changes,target:p.target,date:p.date,minutes:p.minutes});
  const targets=receipt?.result.tasks||(p.taskId?[p.taskId]:[]);
  const topic=items?'任务草稿':p.scope==='daily'?'今日总结':p.engine||actionNames(p.action);
  const saved=receipt&&({publishDrafts:'任务已发布',progress:'进展已记录',evening:'总结已保存 · 仅自己可见'}[receipt.action]||actionNames(receipt.action)+'已保存');
  const heading=receipt?ic('CircleCheck')+' '+esc(saved)+' · '+when(receipt.at):
    ic('Sparkles')+' '+esc(topic)+((details||p.artifact)&&turn.at?' · '+when(turn.at):'');
  return `<div class="bubble human"><div class="rawTurn">${esc(i.text)}</div>${(i.answers||[]).map(a=>'<small>'+esc(a.question)+'</small><div class="rawTurn">'+esc(a.answer)+'</div>').join('')}</div>
    <section class="bubble response${receipt?' posted':''}"><small>${heading}</small>
    ${targets.map(id=>btn('#'+id+' '+(task(id)?.title||'查看任务'),'task',id,'tiny','ListChecks')).join('')}
    ${p.search?'<small>公开搜索 · '+esc(p.search)+'</small>':''}
    ${content}${renderSources(p.sources)}
    ${receipt?'':(p.warnings||[]).map(w=>'<p class="warning">'+esc(w)+'</p>').join('')}
    ${receipt?'':(p.questions||[]).map(q=>'<div class="needReply">'+esc(q.question)+'</div>').join('')}</section>`;
}
function threadList(list){
  return `<div class="threadList">${list.map(row=>`<button data-a="openTalk" data-id="${esc(row.id)}" type="button">
    <span><small>${esc(talkNames[row.kind])} · ${nameOf(row.author)} · ${when(row.updated)} · ${row.revision} 轮 ${row.done?'· 已写入':''}</small>
    <b>${esc(row.title)}</b></span>${ic('ChevronRight')}</button>`).join('')||'<p>还没有可见的对话。</p>'}</div>`;
}
async function conversationHistory(id=0){
  const r=await request('conversations'+(id?'?task='+id:''));
  if(!r)return;
  wideTalk(talkHeader(id?'对话记录':'我的对话')+'<div class="draftBody">'+
    (id?'<b>'+esc(task(id)?.title)+'</b><p>未确认的对话仅本人可见。写入任务后，原文对发起人、负责人及指定协作人开放。</p>':'')+threadList(r.list)+'</div>');
}
async function openTalk(id){
  const owner=me.id,session=homeSession;
  const r=await request('conversations?id='+encodeURIComponent(id));
  if(!r||me?.id!==owner||homeSession!==session)return;
  if(!r.confirmed&&r.author===me.id&&r.kind!=='create'){
    const draft=session?.draft();
    if(draft?.text.trim()&&session.id!==id)return notify('工作对话里还有未发送的内容，请先发送或清空。');
    showTalkHome();
    return conversationForm(homeSession.root,r,session?.id===id?draft:null);
  }
  const done=r.confirmed,values=done?.values;
  const targets=done?.result.tasks||(r.target?[r.target]:[]);
  const applied=done?`<section class="posted"><b>${ic('CircleCheck')} ${actionNames(done.action)} · ${when(done.at)}</b>
    ${values.items?values.items.map((item,j)=>disclosure('任务 '+(j+1)+' · '+esc(item.title),changeTable(item))).join(''):
      '<div class="rawTurn">'+esc(values.body)+'</div>'+changeTable(values)}</section>`:'';
  wideTalk(talkHeader(talkNames[r.kind]+' · '+nameText(r.author))+
    '<div class="draftBody">'+r.turns.map(t=>speak(t,true)).join('')+applied+
    targets.map(t=>btn(task(t)?.title||'查看任务 #'+t,'task',t,'outline','ListChecks')).join('')+'</div>'+
    (!done?'<div class="footer"><button class="btn primary" id="resumeDraft">继续核对草稿</button></div>':''));
  if(!done)$('#resumeDraft').onclick=()=>newTask(r.parent,r.goal,r);
}
function nameText(id){return preferred(personOf(id))}
// Reuse the live form when a board filter or a background refresh rebuilds the shell.
// Keep the thread and unsent text in this tab only, and discard both on identity changes.
let homeSession=null;
function resetHomeTalk(){
  homeSession?.abort?.();
  homeSession=null;
}
function mountHomeTalk(){
  if(!S.draftEnabled)return resetHomeTalk();
  const host=$('#homeTalk');
  if(!host)return;
  if(!homeSession)return conversationForm(host);
  host.replaceWith(homeSession.root);
  homeSession.syncTasks();
  const log=homeSession.root.querySelector('.turns');
  if(log)log.scrollTop=homeSession.scrollTop??log.scrollHeight;
}
function showTalkHome(){
  if(dialog.open)close();
  if(page!=='home'){
    page='home';resetTaskFilters();
    render();
    window.scrollTo(0,0);
  }
}
function talkHub(kind,text=''){
  showTalkHome();
  if(kind==='new'){
    if(homeSession.abort)return notify('正在整理上一条消息，请稍后再试。');
    if(homeSession.draft().text.trim())return notify('输入框里还有内容，请先发送或清空。');
    conversationForm(homeSession.root,null,{text});
  }
  homeSession.focus(kind==='create'?kind:null);
  if(!kind)homeSession.recent?.();
}
function manualProgress(t,text=''){
  cur=t.id;
  confirmUpdate(t,'progress');
  const form=dialog.querySelector('.taskUpdate');
  form.querySelector('.fields').prepend(Object.assign(document.createElement('b'),{textContent:t.title}));
  form.elements.body.value=text;
  form.returnHome=true;
}
function bindShortcuts(session,f,update,draft){
  const field=f.elements.words,placeholder=field.placeholder;
  const pending=session.pending??=new Map();
  const switchTarget=(next)=>{
    if(next===target)return;
    if(field.value)pending.set(target,field.value);else pending.delete(target);
    target=next;field.value=pending.get(next)||'';
    pending.delete(next);update();
  };
  const picker=f.querySelector('.taskPicker select'),tag=f.querySelector('.talkTarget');
  const manual=f.querySelector('#manualDraft'),create=f.querySelector('.talkCreate');
  let target=draft?.target||null,creating=!!draft?.creating;
  const syncManual=()=>{manual.hidden=!target&&!creating&&!field.value.startsWith('新建任务')};
  field.addEventListener('input',syncManual);
  session.draft=()=>({text:field.value,target,creating});
  session.syncTasks=()=>{
    const choices=S.tasks.filter(t=>open(t)&&mine(t));
    picker.innerHTML=option('',choices.length?'选择任务':'暂无可更新的任务','')+
      choices.map(t=>option(t.id,'#'+t.id+' '+t.title)).join('');
    picker.disabled=!choices.length||f.getAttribute('aria-busy')==='true';
    picker.parentElement.hidden=!choices.length;
    tag.hidden=!target;
    if(target){
      const t=choices.find(t=>t.id===target);
      tag.querySelector('b').textContent='#'+target+' '+(t?.title||'任务已不可更新，请重新选择');
    }
    const active=creating&&!target;
    create.setAttribute('aria-pressed',String(active));
    create.innerHTML=active?ic('X')+'取消新建':ic('Plus')+'新建任务';
    manual.textContent=target?'手动更新':'手动填写';
    syncManual();
    field.placeholder=target?'这项任务有什么新进展？也可以说遇到的困难。':
      active?'说说要做的事，生成草稿后可以手动补充…':placeholder;
  };
  session.focus=(kind,taskId)=>{
    if(f.getAttribute('aria-busy')==='true')return notify('正在整理上一条消息');
    if(kind){
      if(kind==='toggleCreate')creating=!!target||!creating;
      if(kind==='create')creating=true;
      if(kind==='sample')creating=false;
      switchTarget(taskId||null);
      session.syncTasks();
      update();
    }
    field.focus({preventScroll:true});
    field.setSelectionRange(field.value.length,field.value.length);
    f.querySelector('.wordBox').scrollIntoView({block:'nearest'});
  };
  picker.onchange=()=>{if(picker.value)session.focus('progress',+picker.value)};
  tag.querySelector('button').onclick=()=>{switchTarget(null);session.syncTasks();session.focus()};
  session.message=()=>{
    const text=field.value;
    if(target){
      if(!open(task(target))||!mine(task(target)))throw Error('任务已不可更新，请重新选择。');
      return {text:'#'+target+' '+text,hint:null};
    }
    return {text,hint:creating?'create':null};
  };
  manual.onclick=()=>{
    if(target){
      if(!open(task(target))||!mine(task(target)))return notify('任务已不可更新，请重新选择。');
      manualProgress(task(target),field.value);
    }else{
      compose();
      fillTaskDescription(field.value.replace(/^新建任务[：:]\s*/,''));
    }
    const form=dialog.querySelector('form');
    form.returnHome=true;
    form.afterSave=()=>{
      if(!target)creating=false;
      field.value='';switchTarget(null);update();session.syncTasks();
    };
  };
  session.syncTasks();
}
function checkAction(t,a){
  if(!t)return '';
  if(['progress','edit','output','plan'].includes(a)&&!open(t))return '任务目前'+stages[t.status]+'，不能执行这项操作。';
  if(['progress','plan'].includes(a)&&!mine(t))return '仅负责人和协作人可执行。';
  if(a==='edit'&&!me.manager&&!(t.owner===me.id&&t.creator===me.id))return '请由主管或自己创建并负责该任务的成员修改。';
  if(['accept','return'].includes(a)&&!canReview(t))return '请由指定验收人在收到成果后确认。';
  if(a==='output'&&t.owner!==me.id)return '仅当前负责人可执行。';
  if(a==='output'&&(t.pendingReviewer||t.mode==='unconfirmed'))return '请在任务中先确认验收人。';
  if(a==='report'&&!mine(t)&&!me.manager&&![t.creator,t.reviewer].includes(me.id))return '仅任务相关成员或主管可以写入汇报。';
  if(a==='decision'&&!me.manager&&![t.owner,t.reviewer].includes(me.id))return '请由主管、负责人或验收人记录决定。';
  return '';
}
function confirmTalk(t,plan,dialogue,resume){
  const a=plan.action;
  cur=t.id;
  if(plan.version!==t.version)return notify('任务已有更新，请在对话里重新整理。');
  if(a==='edit')compose({...t,...plan.changes});
  else if(a==='output'||a==='progress')confirmUpdate(t,a);
  else if(a==='plan')planForm(cur);
  else if(a==='report')form('report','提交任务汇报',area('汇报内容','body',plan.body),{},'写入任务');
  else eventForm(a,['accept','return'].includes(a)?S.events.find(e=>e.task===cur&&e.kind==='output')?.id:0);
  const f=dialog.querySelector('form');
  if(!f||f.dataset.action!==a)return;
  f.meta.dialogue=dialogue;
  if(resume)f.resumeTalk=dialogue.id;
  if(a==='report'){
    f.elements.body.rows=12;
    f.elements.body.maxLength=6000;
  }
  for(const [key,v] of Object.entries({body:plan.body,target:plan.target,minutes:plan.minutes,day:plan.date})){
    const el=f.elements.namedItem(key);
    if(!el||!v)continue;
    el.value=v;
    if(key==='day')el.oninput();
    if(key==='body'&&el.closest('details'))el.closest('details').open=true;
  }
  if(a==='plan')return;
  const note=document.createElement('p');note.className='draftTopic';
  note.textContent='即将写入「'+t.title+'」。正式内容沿用任务的可见范围，原始对话限任务发起人、负责人和指定协作人。';
  f.querySelector('.fields').prepend(note);
}

function conversationForm(host,saved=null,draft=null){
  const id=saved?.target||null;
  const session={root:host};
  resetHomeTalk();
  homeSession=session;
  const turns=saved?.turns.slice()||[];
  let dialogue=saved?{id:saved.id,revision:saved.revision,request:crypto.randomUUID()}:null;
  const prompts=['公司目前有哪些卡点？','画一张任务状态分布图','导出未完成任务到 Excel'];
  function renderTalk(){
    const last=turns.at(-1)?.proposal;
    const daily=last?.scope==='daily'||!last?.scope&&saved?.kind==='daily';
    const plan=last&&!daily&&!last.receipt&&last.action!=='answer'?last:null;
    const t=plan&&!plan.items?task(plan.taskId||id):null;
    const reason=plan&&!plan.items?(t?checkAction(t,plan.action):'请先加载任务，再核对本次操作。'):'';
    const goOn=t&&!reason&&!plan.questions?.length&&plan.body;
    const placeholder=last?.questions?.length?'可以一次回答多个问题，也可以手动补充':
      turns.length?'继续追问、补充进展，或聊下一件事':'说说要安排的任务、工作进展，或直接问我…';
    const actions=last?`<div class="wrap nextActions">
      ${plan?.items?'<button class="btn primary" id="reviewTasks" type="button">'+ic('Pencil')+'核对并补充草稿</button><small>确认后才会发布</small>':''}
      ${goOn?'<button class="btn primary" id="goConfirm" type="button">核对并'+actionNames(plan.action)+'</button>':''}
      ${last.action==='answer'&&last.body&&last.scope!=='clarify'&&(!last.artifact||last.artifact.style==='document')?'<button class="btn outline" id="toKnowledge" type="button">'+ic('BookOpen')+'整理为知识</button>':''}
      </div>${reason?'<p class="warning">'+esc(reason)+'</p>':''}`:'';
    const picks=last?.choices?.length?'<div class="threadList">'+last.choices.map(c=>`<button type="button" data-choose-task="${Number(c.id)}"><span><small>#${Number(c.id)} · ${nameOf(c.owner)} · ${esc(stages[c.status==='todo'?'doing':c.status])}</small><b>${esc(c.title)}</b></span>${ic('ChevronRight')}</button>`).join('')+'</div>':'';
    host.innerHTML=`<form class="conversationForm">
      <div class="talkHeading">
      <h2>${ic('Sparkles')}工作对话</h2><div class="grow"></div>
      <button id="manualDraft" class="btn ghost" type="button" hidden>手动填写</button>
      ${btn('知识库','knowledge','','ghost','BookOpen')}
      ${btn('历史记录','talks','','ghost')}
      ${turns.length?btn('新对话','newTalk','','ghost','Plus'):''}</div>
      <div class="draftBody">
      ${turns.length?'<div class="turns" role="log" aria-label="对话内容">'+turns.map((turn,j)=>speak(turn,false,j===turns.length-1,{id:dialogue.id,revision:j+1})).join('')+'</div>':''}
      ${picks}${actions}
      <div class="wordBox">
        <div class="talkTarget" hidden><b></b>${ico('取消关联任务','clearTarget','X')}</div>
        <textarea name="words" aria-label="工作对话" maxlength="8000" rows="2" placeholder="${esc(placeholder)}"></textarea>
        <div class="between">
        ${btn('新建任务','talkCreate','','talkCreate','Plus')}
        <label class="taskPicker">${ic('Hash')}更新进展<select aria-label="选择要更新进展的任务"></select></label>
        <button class="btn primary draftGo" type="submit">${ic('Send')}发送</button></div>
      </div>
      <div class="talkNotice"><span>新任务先生成草稿，可手动补充。明确的进展会按原话记录到任务。</span>
        <details><summary>对话说明</summary><p>DeepSeek 按需参考你可见的公司记录和公开网页。请勿输入密钥或客户隐私。普通进展写入任务动态，沿用任务的可见范围。派发、变更、交付和验收需你确认。</p>
        <div class="sampleLine">${prompts.map((p,i)=>'<button type="button" data-say="'+i+'">'+esc(p)+'</button>').join('')}</div></details></div>
      <div class="error" role="alert"></div>
      ${!turns.length?'<div class="recentTalks" hidden><b>最近的对话</b><div id="myRecent"></div></div>':''}
      </div></form>`;
    const f=host.querySelector('.conversationForm'),field=f.elements.words,send=f.querySelector('.draftGo'),error=f.querySelector('.error');
    let selected=null;
    const update=()=>{selected=null;error.textContent='';send.disabled=!field.value.trim()};
    session.id=dialogue?.id;
    if(draft)field.value=draft.text;
    field.oninput=update;update();
    bindShortcuts(session,f,update,draft);
    draft=null;
    for(const el of f.querySelectorAll('[data-say]'))el.onclick=()=>{
      if(field.value.trim())return notify('请先发送或清空输入框里的内容。');
      field.value=prompts[+el.dataset.say];el.closest('details').open=false;session.focus('sample');
    };
    for(const el of f.querySelectorAll('[data-choose-task]'))el.onclick=()=>{
      if(field.value.trim())return notify('请先发送或清空输入框里的内容。');
      selected=Number(el.dataset.chooseTask);field.value='#'+selected;send.disabled=false;f.requestSubmit(send);
    };
    if(f.querySelector('#reviewTasks'))f.querySelector('#reviewTasks').onclick=()=>{
      const relevant=[];let index=turns.length;
      while(index>0){
        const turn=turns[index-1];relevant.unshift(turn);
        if(!turn.proposal.prior||turn.proposal.prior>=index)break;
        index=turn.proposal.prior;
      }
      newTask(null,null,{...dialogue,turns:relevant,assistant:true});
    };
    if(f.querySelector('#goConfirm'))f.querySelector('#goConfirm').onclick=()=>confirmTalk(t,plan,dialogue,!!plan.scope);
    if(f.querySelector('#toKnowledge'))f.querySelector('#toKnowledge').onclick=()=>knowledgeEditor(null,{...last,origin:dialogue});
    const recent=f.querySelector('#myRecent');
    const loadRecent=async()=>{
      try{
        const r=await request('conversations');
        if(!r||!recent.isConnected)return;
        recent.parentElement.hidden=false;
        recent.innerHTML=threadList(r.list.slice(0,4));
      }catch(ex){error.textContent=ex.message}
    };
    session.recent=recent?loadRecent:null;
    field.onkeydown=e=>{
      if(!e.isComposing&&e.keyCode!==229&&e.key==='Enter'&&!e.shiftKey&&(e.metaKey||e.ctrlKey||matchMedia('(pointer:fine)').matches)){
        e.preventDefault();if(!send.disabled)f.requestSubmit(send);
      }
    };
    f.onsubmit=async e=>{
      e.preventDefault();e.stopPropagation();
      if(saving||send.disabled||!field.value.trim()||f.getAttribute('aria-busy')==='true')return;
      const ctrl=new AbortController(),abort=()=>ctrl.abort(),html=send.innerHTML;
      const controls=[...f.elements].filter(x=>!x.disabled);
      session.abort=abort;
      controls.forEach(el=>el.disabled=true);f.setAttribute('aria-busy','true');
      send.innerHTML=ic('Loader','turning')+'整理中';
      const stop=document.createElement('button');stop.type='button';stop.className='btn ghost';stop.textContent='停止';stop.onclick=abort;
      send.before(stop);error.textContent='';
      try{
        const message=selected?{text:field.value}:session.message();
        const r=await request('draft',{...message,kind:'assistant',target:id,asUser:me.id,quick:message.hint!=='create',selected,thread:dialogue?.id,revision:dialogue?.revision},ctrl.signal);
        if(!r||ctrl.signal.aborted||session!==homeSession)return;
        dialogue=r.dialogue;
        if(r.applied)r.receipt={action:'progress',at:stationNow(),result:r.applied};
        if(session.draft().target&&session.pending?.has(null)){
          draft={text:session.pending.get(null),target:null,creating:session.draft().creating};
          session.pending.delete(null);
        }
        turns.push({input:{text:message.text,answers:[]},proposal:r,at:S.now});renderTalk();
        if(r.applied){
          notify('进展已记录'+(r.minutes?' · '+r.minutes+' 分钟':''));
          await refresh().catch(()=>notify('进展已记录，任务列表刷新失败，请稍后刷新。'));
        }
      }catch(ex){
        if(ex.name!=='AbortError'){
          if(!session.draft().target){
            const manual=f.querySelector('#manualDraft');
            manual.hidden=false;manual.textContent='手动建任务';
          }
          error.textContent=ex.message;error.scrollIntoView({block:'nearest'});
        }
      }finally{
        if(session.abort===abort)session.abort=null;
        controls.forEach(el=>el.disabled=false);f.removeAttribute('aria-busy');send.innerHTML=html;stop.remove();
      }
    };
    const log=f.querySelector('.turns');
    if(log){
      session.scrollTop=null;
      log.scrollTop=log.scrollHeight;
      if(host.isConnected&&!dialog.open)host.scrollIntoView({block:'nearest'});
    }
  }
  renderTalk();
}

function knowledgeLibrary(){
  const query=$('#findEntry')?.value||'';
  return panel('团队知识库',`<div class="draftBody">
    <label class="pageSearch">${ic('Search')}<input type="search" id="findEntry" value="${esc(query)}"
      placeholder="按标题或摘要查找" aria-label="查找知识"></label>
    <div class="threadList" id="entries" aria-live="polite">正在加载知识条目…</div></div>`,
    btn('新建条目','addKnowledge','','primary','Plus'));
}
async function mountKnowledge(){
  const box=$('#findEntry'),entries=$('#entries');
  if(!box)return;
  try{
    const r=await request('knowledge');
    if(!r||!box.isConnected)return;
    box.oninput=()=>{
      const term=box.value.trim().toLowerCase();
      entries.innerHTML=r.list.filter(x=>(x.title+x.excerpt).toLowerCase().includes(term)).map(x=>
        `<button data-a="readKnowledge" data-id="${x.id}"><span><small>${nameOf(x.editor)} · ${when(x.updated)} · v${x.revision}</small><b>${esc(x.title)}</b><small>${esc(x.excerpt)}</small></span>${ic('ChevronRight')}</button>`
      ).join('')||empty(term?'没有匹配的知识条目。':'暂无知识条目，可以新建条目或从成果整理。','BookOpen');
    };
    box.oninput();
  }catch(error){
    if(box.isConnected)entries.textContent=error.message;
  }
}
async function readKnowledge(key){
  const [id,version]=key.split('-').map(Number);
  const r=await request('knowledge?id='+id);if(!r)return;
  const v=r.versions.find(x=>x.revision===version)||r.versions[0];
  const edit=(me.manager||me.id===r.author)&&v.revision===r.revision;
  wideTalk(talkHeader('知识条目')+`<div class="draftBody"><h2>${esc(v.title)}</h2>
    <small>v${v.revision} · ${nameOf(v.editor)} 更新于 ${esc(v.at.replace('T',' '))}${r.revision!==v.revision?' · 历史版本':''}</small>
    <div class="rawTurn">${esc(v.body)}</div>${renderSources(v.sources)}
    ${r.versions.length>1?disclosure('历史版本',r.versions.map(x=>btn('v'+x.revision+' · '+when(x.at)+' · '+nameText(x.editor),'readKnowledge',id+'-'+x.revision,'ghost')).join('')):''}</div>
    <div class="footer">${btn('返回知识库','knowledge','','outline')}${edit?'<button class="btn outline" id="askRevision">AI 修订</button><button class="btn primary" id="reviseEntry">更新条目</button>':''}</div>`);
  if(edit){
    $('#reviseEntry').onclick=()=>knowledgeEditor(r);
    $('#askRevision').onclick=()=>talkHub('new',
      '根据以下原文和补充要求，提供修订后的完整知识条目。请保留未变更的部分。\n标题：'+v.title+'\n原文：'+v.body+'\n补充要求：');
  }
}
function knowledgeEditor(article=null,draft=null){
  const v=article?.versions[0];
  wideTalk(talkHeader(article?'更新知识条目':'新建知识条目')+`<form id="editEntry"><div class="draftBody">
    <p class="draftTopic">确认后全员可查阅正文和下方来源。请先核对事实，删除个人或客户敏感信息。不会公开原始对话。</p>
    ${draft&&!article?'<div id="updateChoice"></div>':''}
    ${v&&draft?disclosure('对照原文 · v'+v.revision,'<div class="rawTurn">'+esc(v.body)+'</div>',true):''}
    ${input('标题','entryTitle',v?.title||draft?.title||'')}
    ${area('可复用的内容','entryBody',draft?.note||draft?.body||v?.body||'')}
    ${renderSources([...(v?.sources||[]),...(draft?.sources||[])])}
    <div role="alert" class="error"></div></div>
    <div class="footer">${btn('取消','close','','outline')}<button class="btn primary">${article?'确认发布新版本':'确认发布到知识库'}</button></div></form>`);
  const f=$('#editEntry');
  if(draft&&!article)request('knowledge').then(result=>{
    if(!result||!f.isConnected)return;
    const choices=result.list.filter(d=>me.manager||d.author===me.id);
    if(!choices.length)return;
    const box=f.querySelector('#updateChoice');
    box.innerHTML=sel('保存方式','destination',option('','新建独立条目','')+choices.map(d=>option(d.id,'更新「'+d.title+'」 · v'+d.revision)).join(''));
    box.querySelector('select').onchange=async e=>{
      const id=e.target.value;
      f.querySelector('.primary').disabled=!!id;
      if(!id)return;
      try{
        const current=await request('knowledge?id='+id);
        if(!current||!f.isConnected||e.target.value!==id)return;
        knowledgeEditor(current,{...draft,note:f.elements.entryBody.value});
      }catch(error){f.querySelector('.error').textContent=error.message}
    };
  }).catch(error=>f.querySelector('.error').textContent=error.message);
  f.onsubmit=async e=>{
    e.preventDefault();e.stopPropagation();if(saving||f.elements.destination?.value)return;
    saving=true;e.submitter.disabled=true;
    try{
      const r=await request('knowledge',{title:f.elements.entryTitle.value,body:f.elements.entryBody.value,asUser:me.id,confirmed:true,
        origin:draft?.origin,output:draft?.output,id:article?.id,revision:article?.revision});
      if(!r)return;
      if($('#findEntry')){$('#findEntry').value='';render()}
      await readKnowledge(String(r.id));notify('知识条目已保存');
    }catch(ex){f.querySelector('.error').textContent=ex.message}
    finally{saving=false;e.submitter.disabled=false}
  };
}
