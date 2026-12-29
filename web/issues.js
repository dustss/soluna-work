// Keep the register and filters independent of all task views.
const issuePage=(()=>{
  const states={doing:'处理中',review:'待验收',returned:'已退回',closed:'已关闭'};
  const actions={create:'新建问题单',supplement:'补充信息',ack:'确认知悉',progress:'记进展',handoff:'转交处理',
    submit:'提交关单',accept:'通过并关单',return:'退回补充',reopen:'重开问题单'};
  const recorded={create:'发起问题单',supplement:'补充问题信息',ack:'已知悉',progress:'更新进展',handoff:'转交处理',
    submit:'提交关单',accept:'验收通过，自动关闭',return:'退回补充',reopen:'重新打开'};
  const code=id=>'SH-'+String(id).padStart(6,'0');
  const person=id=>personOf(id).id?preferred(personOf(id)):'历史成员 #'+id;
  const name=id=>personOf(id).id?nameOf(id):esc(person(id));
  const time=t=>t.slice(0,16).replace('T',' ');
  const stage=r=>r.returned?'returned':r.status;
  const mineNow=r=>r.status==='doing'&&r.owner===me.id||
    r.reviewer===me.id&&(r.status==='review'||r.status==='doing'&&!r.seen);
  const badge=r=>`<span class="tag ${r.status==='closed'?'done':r.returned?'attentiontag':r.status}">${states[stage(r)]}</span>`;
  const reviewerHint=r=>r.seen?'已知悉':r.status==='review'?'待验收':'待知悉';
  const filters=()=>({state:'all',scope:'all',query:'',hits:[],limit:40});
  let filter=filters(),current,searchTimer,searchSeq=0;
  function reset(){filter=filters();current=null;clearTimeout(searchTimer);searchSeq++}
  function pending(){
    const d=S.issueDesk;
    return d?d.handling+d.unseen+d.reviewing:0;
  }
  function reminder(){
    if(!pending())return '';
    const {handling,unseen,reviewing}=S.issueDesk;
    const info=[unseen&&`${unseen} 单待知悉`,reviewing&&`${reviewing} 单待验收`,handling&&`${handling} 单待处理`].filter(Boolean);
    return `<button type="button" class="issueReminder" data-a="issue-pending">${ic('Headphones')}<b>售后问题单</b>
      <span>${info.join(' · ')}</span>${ic('ChevronRight')}</button>`;
  }
  async function go(scope='all'){
    reset();filter.scope=scope;
    close();page='issues';window.scrollTo(0,0);
    return refresh();
  }
  function view(){
    const {rows=[],reviewer,reviewing,unseen}=S.issueDesk;
    const summary=Object.entries({all:'全部',...states}).map(([k,label])=>{
      const count=rows.filter(r=>k==='all'||stage(r)===k).length;
      return `<button type="button" data-a="issue-state" data-id="${k}" aria-pressed="${filter.state===k}">
        ${label}<b>${count}</b></button>`;
    }).join('');
    const scopes={all:'全公司',pending:`我的待办 (${pending()})`,created:'我发起的',owned:'我负责的'};
    if(me.id===reviewer||reviewing||unseen)Object.assign(scopes,{unseen:`待我知悉 (${unseen})`,review:`待我验收 (${reviewing})`});
    const tips=me.id===reviewer||reviewing||unseen?`<div class="issueInbox">
      ${btn('待我知悉 '+unseen,'issue-scope','unseen',filter.scope==='unseen'?'chosen':'ghost','Eye')}
      ${btn('待我验收 '+reviewing,'issue-scope','review',filter.scope==='review'?'chosen':'ghost','ShieldCheck')}</div>`:
      `<p>${reviewer?`新单默认由${name(reviewer)}验收，通过后自动关闭。`:me.manager?'请在设置中选择默认验收人。':'请联系管理员设置默认验收人。'}</p>`;
    return `<section class="issueBoard">
      <div class="issueHeading"><div><h1>售后问题单</h1>${tips}</div>
      <div class="issueTools">${me.manager?btn('设置','issue-policy','','outline','Settings'):''}
        ${reviewer?btn('新建问题单','issue-new','','primary','Plus'):''}</div></div>
      <div class="card issueRegister">
        <div class="issueTabs" role="group" aria-label="问题单状态">${summary}</div>
        <div class="issueFilters">
          <label>${ic('Search')}<input type="search" maxlength="100" aria-label="搜索问题单" placeholder="搜单号、问题、原文或姓名" value="${esc(filter.query)}"></label>
          <select aria-label="查看范围" name="scope">${Object.entries(scopes).map(([k,l])=>option(k,l,filter.scope)).join('')}</select>
        </div>
        <div id="issueRows">${results(rows)}</div>
      </div>
      <p class="issueAudience">${ic('Users')} 问题单、原文、处理记录和附件对公司全员可见。</p></section>`;
  }
  function results(rows){
    if(!rows.length)return `<div class="issueEmpty">${empty('还没有售后问题单','Headphones',
      '<p>贴上客户反馈和附件，交给 AI 整理。</p>')}</div>`;
    const q=filter.query.trim().toLowerCase(),matched=new Set(filter.hits);
    const scopes={all:()=>true,pending:mineNow,created:r=>r.creator===me.id,owned:r=>r.owner===me.id,
      unseen:r=>r.reviewer===me.id&&!r.seen&&r.status==='doing',review:r=>r.reviewer===me.id&&r.status==='review'};
    const list=rows.filter(r=>(filter.state==='all'||stage(r)===filter.state)&&scopes[filter.scope](r)&&
      (!q||matched.has(r.id)||[code(r.id),r.title,r.excerpt,person(r.creator),person(r.owner)].some(v=>v.toLowerCase().includes(q))));
    if(!list.length)return empty('没有符合条件的问题单','Search',btn('清空筛选','issue-reset','','outline'));
    return `<div class="issueGrid issueLegend"><span>问题 · ${list.length} 单</span><span>负责人</span><span>状态</span><span>最近更新</span></div>`+
      list.slice(0,filter.limit).map(r=>`<button type="button" class="issueGrid issueRow" data-a="issue-open" data-id="${r.id}">
        <span class="issueSubject"><small>${code(r.id)} · ${name(r.creator)} 发起</small>
        <b>${esc(r.title)}</b><small>${esc(r.excerpt.replace(/^[\s。！？]*(?:【问题现象】\s*)?/,'').split(/\n\s*【/)[0])}</small></span>
        <span class="issueOwner">${name(r.owner)}</span>
        <span class="issueStatus">${badge(r)}${r.status==='doing'?`<small>${name(r.reviewer)}${reviewerHint(r)}</small>`:''}</span>
        <span class="issueUpdated">${when(r.updated)}</span>${ic('ChevronRight')}</button>`).join('')+
      (list.length>filter.limit?`<div class="foot">${btn('加载更多','issue-more','','outline')}</div>`:'');
  }
  function redraw(){
    const box=$('#issueRows');
    if(box)box.innerHTML=results(S.issueDesk.rows||[]);
  }
  document.addEventListener('input',e=>{
    if(!e.target.matches('.issueFilters input'))return;
    filter.query=e.target.value;filter.limit=40;filter.hits=[];redraw();
    clearTimeout(searchTimer);
    const n=++searchSeq,query=filter.query.trim(),asUser=me.id;
    if(query)searchTimer=setTimeout(async()=>{
      try{
        const r=await request('issues/search',{asUser,query});
        if(r&&n===searchSeq&&me?.id===asUser){filter.hits=r.ids;redraw()}
      }catch{if(n===searchSeq)notify('暂时只能搜索列表中的文字。')}
    },180);
  });
  document.addEventListener('change',e=>{
    if(!e.target.matches('.issueFilters select'))return;
    filter.scope=e.target.value;filter.limit=40;render();
  });
  const mediaTypes=new Map(Object.entries({jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',gif:'image/gif',
    webp:'image/webp',bmp:'image/bmp',mp4:'video/mp4',mov:'video/quicktime',webm:'video/webm',m4v:'video/mp4'}));
  function downloads(e){
    return e.files.map(f=>{
      const type=mediaTypes.get(f.filename.split('.').pop().toLowerCase());
      const link=`<a class="file" href="/issue-files/${f.id}" download>${ic('Paperclip')}${esc(f.filename)} · ${fileSize(f.bytes)}${ic('Download')}</a>`;
      if(!type)return link;
      return `<div class="issueMedia">${link}<details data-type="${type}"><summary>查看${type.startsWith('image')?'图片':'视频'}</summary></details></div>`;
    }).join('');
  }
  // Only load a requested attachment. Keep downloads opaque to the browser,
  // and only pass the bytes to an image/video element with a known media type.
  document.addEventListener('toggle',async event=>{
    const box=event.target;
    if(!box.matches?.('.issueMedia details'))return;
    box.release?.();
    if(!box.open)return;
    const abort=new AbortController(),view=document.createElement('div');
    const observer=new MutationObserver(()=>{if(!box.isConnected)release()});
    let url;
    function release(){
      observer.disconnect();
      abort.abort();view.remove();
      if(url)URL.revokeObjectURL(url);
      delete box.release;
    }
    box.release=release;
    observer.observe(dialog,{childList:true,subtree:true});
    view.textContent='正在读取…';box.append(view);
    try{
      const a=box.parentElement.querySelector('a'),type=box.dataset.type;
      const response=await fetch(a.href,{signal:abort.signal});
      if(!response.ok)throw Error();
      const bytes=await response.arrayBuffer();
      if(abort.signal.aborted)return;
      url=URL.createObjectURL(new Blob([bytes],{type}));
      const image=type.startsWith('image'),media=document.createElement(image?'img':'video');
      if(image)media.alt=a.textContent;
      else{media.playsInline=true;media.controls=true;media.preload='metadata'}
      media.onerror=()=>{view.textContent='浏览器无法预览，请下载原件查看。'};
      view.replaceChildren(media);media.src=url;
    }catch{view.textContent='附件读取失败，请重新打开或下载原件。'}
  },true);
  function evidence(e){
    return (e.body?`<p class="bodytext">${e.kind==='submit'?'<b>处理结果</b>　':''}${esc(e.body)}</p>`:'')+downloads(e);
  }
  function confirmation(f,original,files,result){
    const report=files.map((file,i)=>`<p class="issueRead ${result.read[i].usable?'':'urgent'}">${ic('Paperclip')} 附件 ${i+1} · ${esc(file.name)} · ${esc(result.read[i].note)}</p>`).join('');
    const fields=`<div class="between issuePreviewTop"><small>${ic('Sparkles')} AI 已整理 · 请核对事实</small>
      <button type="button" class="btn ghost" id="editIssueText">${ic('Pencil')}修改内容</button></div>
      <div class="issueSheet">${formatted(result.body)}</div>
      <label hidden>修改问题单（第一行为标题）<textarea name="body" maxlength="60000"></textarea></label>
      ${report}<details class="issueOriginal"><summary>核对原文 · ${files.length} 个附件将一起保存</summary>
        <p>${esc(original||'本次仅提供了附件。')}</p></details>
      ${allocation()}<small>建单后，原文和附件全员可见。创建者可随时补充信息。</small>`;
    form('issue-create','核对问题单',fields,{...f.meta,original},'确认建单');
    dialog.classList.add('issueEditor','issueConfirm');
    const preview=dialog.querySelector('form'),sheet=preview.querySelector('.issueSheet');
    const body=preview.elements.body,edit=preview.querySelector('#editIssueText');
    body.value=result.body;
    preview.attachments=files;
    edit.onclick=()=>{
      if(saving)return;
      sheet.hidden=!sheet.hidden;
      body.parentElement.hidden=!sheet.hidden;
      edit.textContent=sheet.hidden?'预览排版':'修改内容';
      if(sheet.hidden)body.focus();
      else sheet.innerHTML=formatted(body.value.trim());
    };
    const back=preview.querySelector('.footer .outline');
    back.removeAttribute('data-a');back.textContent='返回补充';
    back.onclick=()=>{if(!saving)composeIssue({original,files})};
  }
  function supplement(r){
    const note=r.status==='review'?'已提交验收，新补充会一起交给验收人核对。':'补充内容会按时间保留，所有同事都能查看。';
    form('issue-supplement','补充信息',`<p>${code(r.id)} · ${esc(r.title)}</p>`+picker(true)+
      `<small>${note} 可以只上传附件，无需重复填写问题。</small>`,
      {asUser:me.id,issue:r.id,version:r.version},'保存补充');
    dialog.classList.add('issueEditor');
    const f=dialog.querySelector('form');
    f.querySelector('.footer .outline').dataset.a='issue-back';
    attachPicker(f);
  }
  function availableActions(r){
    const review=me.id===r.reviewer,own=me.id===r.owner,create=me.id===r.creator;
    if(r.status==='closed')return create||review?['reopen']:[];
    const add=create?['supplement']:[];
    if(r.status==='review')return review?[...add,'return','accept']:add;
    if(!review&&!own&&!create)return me.manager?['handoff']:[];
    return [...add,'handoff',...(own||review?['progress']:[]),...(own?['submit']:review&&!r.seen?['ack']:[])];
  }
  function detail(r){
    current=r;
    const first=r.events.at(-1),buttons=availableActions(r);
    const next=r.status==='closed'?`${name(r.reviewer)} 已验收 · ${time(r.closed)} 关闭`:
      r.status==='review'?`等待 ${name(r.reviewer)} 验收`:`${name(r.owner)} 负责处理`;
    const fact=(label,value)=>`<div><small>${label}</small><span>${value||'—'}</span></div>`;
    const added=r.events.filter(e=>e.kind==='supplement');
    const latest=r.status==='review'&&added.some(e=>e.source===r.submission);
    const log=r.events.slice(0,-1).map(e=>`<article class="issueEvent event-${e.kind}">
      <div class="wrap"><b>${recorded[e.kind]}</b>${e.kind==='handoff'?`<span>交给 ${name(e.owner)}</span>`:''}
        <small>${name(e.actor)} · ${time(e.at)}</small></div>
      ${e.kind==='submit'?`<small>关单申请 #${e.id}</small>`:e.source?`<small>对应关单申请 #${e.source}</small>`:''}
      ${evidence(e)}</article>`).join('');
    show(`<div class="dialogtop">${ic('Headphones')}<h2>${code(r.id)}</h2>${badge(r)}<div class="grow"></div>
      ${ico('复制问题单链接','issue-copy','Link',r.id)}${ico('关闭','close','X')}</div>
      <section class="issueDetail inside">
        <h1>${esc(r.title)}</h1>
        <p>${name(r.creator)} 发起 · ${time(r.created)} · 全员可见</p>
        <div class="issueNext">${ic(r.status==='closed'?'CircleCheck':'ArrowRight')}<b>${next}</b></div>
        <div class="issueFacts">
          ${fact('负责人',name(r.owner))}${fact('统一验收',name(r.reviewer)+' · '+reviewerHint(r))}
        </div>
        <div class="issueSheet">${reportText(first.body.startsWith(r.title+'\n')?first.body.slice(r.title.length).trim():first.body)}</div>
        ${downloads(first)}
        ${first.original?'<details class="issueOriginal"><summary>查看原始描述与上下文</summary><p>'+esc(first.original)+'</p></details>':''}
        ${latest?'<div class="issueCaution">提交关单后，创建者又补充了信息，验收时请一并核对。</div>':''}
        <div class="issueLogHeading"><h3>处理记录 <small>${r.events.length} 条</small></h3>
          ${added.length?`<button type="button" class="btn ghost" aria-pressed="false" id="issueOnlyAdded">只看补充 (${added.length})</button>`:''}</div>
        ${log}<article class="issueEvent"><b>发起问题单</b><small>　${name(r.creator)} · ${time(first.at)}</small>
          <p>${({fixed:'指定分配',random:'随机分配',manual:'单独指定',creator:'发起人处理'})[r.allocation]} · ${name(first.owner)}</p></article>
      </section>
      ${buttons.length?`<div class="footer issueActions">${buttons.map(a=>btn(actions[a],'issue-form',a,
        ['submit','accept','ack'].includes(a)?'primary':'outline')).join('')}</div>`:''}`,true);
    const toggle=$('#issueOnlyAdded');
    if(toggle)toggle.onclick=()=>{
      const filtered=toggle.getAttribute('aria-pressed')!=='true';
      toggle.setAttribute('aria-pressed',String(filtered));
      toggle.textContent=filtered?'查看全部记录':`只看补充 (${added.length})`;
      for(const event of dialog.querySelectorAll('.issueEvent:not(.event-supplement)')){
        if(filtered)for(const box of event.querySelectorAll('.issueMedia details[open]'))box.open=false;
        event.hidden=filtered;
      }
    };
  }
  async function openIssue(id){
    if(!Number.isSafeInteger(id)||id<1)return;
    show('<div class="inside" id="issueLoading">正在读取问题单…</div>');
    const loading=$('#issueLoading');
    try{
      const result=await request('issues?id='+id);
      if(!result||!loading.isConnected)return;
      if(me.id!==result.me){close();return refresh()}
      detail(result.issue);
    }catch(e){if(loading.isConnected){close();notify(e.message)}}
  }
  function assignment(r,reviewer,selected=me.id){
    const owner=r?'':selected;
    const opts=S.people.filter(p=>p.active&&p.id!==reviewer&&p.id!==r?.owner).map(p=>
      option(p.id,fullName(p)+(p.id===me.id?'（我）':'')+' · '+(p.team||'站内')+' #'+p.id,owner)).join('');
    return `<label class="issueAssign">${r?'新负责人':'负责人'}<select name="owner" required>${option('','请选择负责人')+opts}</select></label>`;
  }
  const upload=`<label>附件（选填）<input type="file" name="files" multiple>
    <small>${uploadLimits.summary}。问题单和附件全员可见，请隐去客户隐私。</small></label>`;
  const audience=reviewer=>`<div class="issueNotice">${ic('Users')}全员可见<span>${ic('ShieldCheck')} ${name(reviewer)}验收</span></div>`;
  function personOptions(selected,exclude){
    return S.people.filter(p=>p.active&&p.id!==exclude).map(p=>
      option(p.id,fullName(p)+' · '+(p.team||'站内')+' #'+p.id,selected)).join('');
  }
  function policyEditor(){
    if(!me.manager)return;
    const policy=S.issueDesk.policy;
    const choices=(key,items,chosen)=>items.map(([id,label])=>`<label class="check">
      <input type="checkbox" name="${key}" value="${esc(id)}" ${chosen.includes(id)?'checked':''}>${esc(label)}</label>`).join('');
    const people=S.people.filter(p=>p.active).map(p=>[p.id,fullName(p)+' · '+(p.team||'站内')+' #'+p.id]);
    const groups=S.taskDepartments.map(g=>[g.key,g.name]);
    const fields=sel('新问题单的处理方式','mode',
      option('fixed','指定处理人',policy.mode)+option('random','从人员或部门中随机分配',policy.mode)+option('creator','由发起人处理',policy.mode))+
      `<div class="issueFixed">${sel('默认处理人','owner',option('','请选择处理人')+personOptions(policy.owner))}</div>
      <section class="issuePool">
        <p>可同时选人和部门。按当前在用成员去重，排除验收人，每张新单随机分给一人。</p>
        <h3>按部门</h3><div>${choices('departments',groups,policy.departments)}</div>
        <h3>按人员</h3><div>${choices('people',people,policy.people)}</div>
        <p class="issuePoolCount" role="status"></p>
      </section>`+
      sel('默认验收人','reviewer',option('','请选择验收人')+personOptions(policy.reviewer))+
      `<div class="issuePolicyHint">${ic('ShieldCheck')}<span>设置仅影响新单。已有问题单保留原处理人和验收人，处理中可单独转交。</span></div>`;
    form('issue-policy','问题单设置',fields,{asUser:me.id,version:policy.version},'保存设置');
    dialog.classList.add('issueEditor','issuePolicy');
    const f=dialog.querySelector('form'),el=f.elements;
    function update(){
      const mode=el.mode.value,reviewer=+el.reviewer.value;
      f.querySelector('.issueFixed').hidden=mode!=='fixed';
      f.querySelector('.issuePool').hidden=mode!=='random';
      el.owner.required=mode==='fixed';el.reviewer.required=true;
      for(const opt of el.owner.options)opt.disabled=!!reviewer&&+opt.value===reviewer;
      for(const item of f.querySelectorAll('[name=people]')){
        item.disabled=+item.value===reviewer;
        if(item.disabled)item.checked=false;
      }
      const data=new FormData(f),picked=new Set(data.getAll('people').map(Number));
      for(const group of S.taskDepartments){
        if(data.getAll('departments').includes(group.key))for(const id of group.members)picked.add(id);
      }
      const count=S.people.filter(p=>p.active&&p.id!==reviewer&&picked.has(p.id)).length;
      f.querySelector('.issuePoolCount').textContent=`当前可分配 ${count} 人`;
    }
    f.onchange=update;update();
  }
  async function savePolicy(f,fd){
    if(!me.manager)return;
    const data={...f.meta,mode:fd.get('mode'),owner:+fd.get('owner'),reviewer:+fd.get('reviewer'),
      people:fd.getAll('people').map(Number),departments:fd.getAll('departments')};
    saving=true;
    const button=f.querySelector('.primary');
    button.disabled=true;
    try{
      const r=await request('issues/policy',data);
      if(!r)return;
      close();await refresh();notify('默认分配和验收设置已更新，仅对新单生效');
    }catch(e){
      if(e.status===409)await refresh().catch(()=>{});
      const error=f.querySelector('.error');
      error.textContent=e.message;error.scrollIntoView({block:'nearest'});
    }finally{button.disabled=false;saving=false}
  }
  function allocation(){
    const p=S.issueDesk.policy;
    const label=p.mode==='random'?`建单时从 ${p.count} 人中随机分配`:
      p.mode==='creator'?name(me.id)+'（发起人）':name(p.owner);
    return `<div class="issueAllocation">
      <span><small>处理人</small><b>${p.ready?label:'需调整默认处理人'}</b></span>
      <span><small>验收人</small><b>${name(p.reviewer)}</b></span>
      ${me.manager?`<details ${p.ready?'':'open'}><summary>仅本单改派</summary><label>指定处理人<select name="override" ${p.ready?'':'required'}>
        ${option('',p.ready?'沿用默认策略':'请选择其他同事')+personOptions(null,p.reviewer)}</select></label></details>`:''}</div>`;
  }
  function syncPolicy(form){
    const p=S?.issueDesk?.policy;
    if(!form.isConnected||!p?.reviewer||me.id!==form.meta.asUser||p.version===form.meta.policyVersion)return false;
    const box=form.querySelector('.issueAllocation,.issueNotice');
    if(!box)return false;
    box.outerHTML=allocation();
    form.meta.policyVersion=p.version;
    return true;
  }
  function reportText(text){
    return text.split(/\n{2,}(?=【)/).map(part=>{
      const m=/^【(问题现象|客户与产品|影响范围|沟通与排查|客户诉求|待确认)】\s*([\s\S]*)$/.exec(part);
      return m?`<div class="issueSection ${m[1]==='待确认'?'needInfo':''}"><b>${m[1]}</b><p>${esc(m[2])}</p></div>`:
        `<p class="bodytext">${esc(part)}</p>`;
    }).join('');
  }
  function formatted(text){
    const [first,...rest]=text.split('\n');
    return `<h2>${esc(first)}</h2>${reportText(rest.join('\n').trim())}`;
  }
  function picker(supplement=false){
    const sample=S.demo&&!supplement;
    return `<div class="issuePaste">
      <div class="between"><label for="issueSource">${supplement?'补充内容或附件':'问题描述与上下文'}</label>${sample?'<button type="button" class="btn ghost" id="issueSample">填入示例</button>':''}</div>
      <textarea id="issueSource" name="${supplement?'body':'original'}" maxlength="60000"
        placeholder="把客户原话、聊天记录和已尝试的处理办法贴在这里，也可以直接粘贴截图。"></textarea>
      <div class="issuePicked"></div>
      <div class="between issueAdd"><label class="btn outline">${ic('Paperclip')}添加附件<input type="file" multiple aria-label="添加附件" name="files"></label><small>图片、视频、文档等 · ${uploadLimits.summary}</small></div>
    </div>`;
  }
  function composeIssue(draft={}){
    const {reviewer,ai,policy}=S.issueDesk;
    if(!reviewer)return notify('请先联系管理员核实统一验收账号。');
    const fields=picker()+
      `<small class="issueDisclosure">${ai?'AI 整理会把原文和附件中提取的文字发送给 DeepSeek。视频仅随单保存。请隐去客户隐私，核对后再建单。':'当前未连接 AI，可直接按原文建单。'}</small>
      <div class="issueBusy" role="status" hidden>${ic('Loader')} 正在整理问题与附件…<button type="button" class="btn outline">停止整理</button></div>`+
      (ai?audience(reviewer):allocation()+'<small>问题单和附件对公司全员可见。</small>');
    form('issue-create',actions.create,fields,{asUser:me.id,policyVersion:policy.version},ai?'AI 整理问题':'按原文建单');
    dialog.classList.add('issueEditor','issueComposer');
    const f=dialog.querySelector('form');
    f.organize=ai;f.inputStage=true;
    if(ai){
      f.querySelector('.footer .primary').insertAdjacentHTML('afterbegin',ic('Sparkles'));
      f.querySelector('.footer .primary').insertAdjacentHTML('beforebegin','<button type="submit" hidden class="btn outline" data-raw>按原文建单</button>');
    }
    attachPicker(f,draft);
  }
  function attachPicker(f,draft={}){
    const source=f.querySelector('#issueSource'),input=f.elements.files;
    source.value=draft.original||'';
    f.attachments=[...(draft.files||[])];
    const showFiles=()=>{
      f.querySelector('.issuePicked').innerHTML=f.attachments.map((file,i)=>`<div>
        ${ic('Paperclip')}<span>${esc(file.name)}<small>${fileSize(file.size)}</small></span>
        <button type="button" class="icon" aria-label="移除附件 ${i+1}" data-remove="${i}">${ic('X')}</button></div>`).join('');
    };
    const add=files=>{
      const next=f.attachments.concat([...files].filter(file=>file.size));
      if(uploadLimits.exceeded(next))return notify(uploadLimits.summary+'。请分批补充。');
      f.attachments=next;showFiles();
    };
    showFiles();
    input.onchange=()=>{add(input.files);input.value=''};
    f.querySelector('.issuePicked').onclick=e=>{
      const button=e.target.closest('[data-remove]');
      if(button&&!saving){f.attachments.splice(+button.dataset.remove,1);showFiles()}
    };
    attachmentPaste.bind(f,add);
    source.onpaste=e=>{
      if(e.defaultPrevented)return;
      const text=e.clipboardData?.getData('text/plain')||'';
      if(text.length+source.value.length-(source.selectionEnd-source.selectionStart)>source.maxLength){
        e.preventDefault();
        return notify('粘贴后超过 6 万字，请分批提交或将原文作为附件保存。');
      }
      if(!saving&&e.clipboardData?.files.length)add(e.clipboardData.files);
    };
    const sampleButton=f.querySelector('#issueSample');
    if(sampleButton)sampleButton.onclick=()=>{
      if(source.value.trim())return notify('原文已填写，清空后可使用示例。');
      source.value='客户 A 上午发消息说，L3 这批 24 盒里少了 3 个连接件，批次 CX-017。下午又说在纸板下面找到一个，所以实际少 2 个。仓库已查过留样，暂时没发现缺件。客户想这周拿到答复，还没有补发。';
    };
  }
  async function organize(f){
    const original=f.elements.original.value;
    if(!original.trim()&&!f.attachments.length){f.elements.original.focus();return notify('请填写问题描述或添加有文字的附件。')}
    const files=f.attachments,body=new FormData(),cancel=new AbortController();
    const fileNumbers=[];
    for(const [i,file] of files.entries()){
      if(!uploadLimits.forIssueText(file))continue;
      fileNumbers.push(i+1);
      body.append('files',file);
    }
    body.set('data',JSON.stringify({original,asUser:f.meta.asUser,fileNumbers}));
    const busy=f.querySelector('.issueBusy'),error=f.querySelector('.error');
    const controls=[...f.elements].filter(el=>!busy.contains(el));
    busy.hidden=false;error.textContent='';saving=true;
    for(const el of controls)el.disabled=true;
    busy.querySelector('button').onclick=()=>cancel.abort();
    busy.scrollIntoView({block:'nearest'});
    try{
      const result=await request('issues/preview',body,cancel.signal);
      if(!result||!f.isConnected)return;
      const read=files.map((_,i)=>result.read[fileNumbers.indexOf(i+1)]||{usable:false,note:'仅保存原件，不参与文字提取'});
      confirmation(f,original,files,{...result,read});
    }catch(e){
      if(cancel.signal.aborted)return;
      error.textContent=e.message;
      const notice=f.querySelector('.issueNotice');
      if(notice&&original.trim()&&me.manager){
        notice.outerHTML=allocation()+'<small>问题单和附件对公司全员可见。</small>';
        f.querySelector('.footer .primary').formNoValidate=true;
      }
      f.querySelector('[data-raw]').hidden=!original.trim();
      error.scrollIntoView({block:'nearest'});
    }finally{
      saving=false;busy.hidden=true;
      for(const el of controls)el.disabled=false;
    }
  }
  function edit(kind,r){
    if(!r||!availableActions(r).includes(kind))return;
    if(kind==='supplement')return supplement(r);
    const head=`<p>${code(r.id)} · ${esc(r.title)}</p>`;
    let fields='';
    if(kind==='handoff'){
      fields=assignment(r,r.reviewer)+area('转交原因','body','',true,'说明已经做了什么，还需要对方处理什么。');
    }else if(kind==='submit'){
      fields=area('处理结果','body','',true,'写下解决措施、验证情况和客户反馈。')+audience(r.reviewer);
    }else if(kind==='accept'||kind==='return'){
      const proof=r.events.find(e=>e.id===r.submission);
      const additions=r.events.filter(e=>e.kind==='supplement'&&e.source===r.submission);
      const notes=additions.map(e=>`<div class="issueCaution"><b>提交后补充 · ${name(e.actor)} · ${time(e.at)}</b>${evidence(e)}</div>`).join('');
      fields=notes+`<div class="issueProof"><b>${name(proof.actor)} · 关单申请 #${proof.id}</b>${evidence(proof)}</div>`+
        (kind==='accept'?area('验收意见（选填）','body','',false,'确认后问题单自动关闭。'):
          area('退回原因','body','',true,'写清楚还需补充的内容，将退回给当前负责人。'));
    }else if(kind==='ack'){
      fields='<p>只确认已了解情况，处理完成后仍需验收。</p>'+area('给负责人的意见（选填）','body','',false);
    }else if(kind==='reopen'){
      fields=area('重开原因','body','',true,'原记录保留，重开后需重新提交和验收。');
    }else fields=area('处理进展','body','',true,'记录排查、客户沟通或下一步安排。');
    const meta={asUser:me.id,issue:r.id,version:r.version,source:r.submission};
    form('issue-'+kind,actions[kind],head+fields+upload,meta,actions[kind]);
    dialog.classList.add('issueEditor');
    const f=dialog.querySelector('form');
    f.querySelector('.footer .outline').dataset.a='issue-back';
    f.elements.body.maxLength=4000;
  }
  async function click(a,id){
    switch(a){
      case 'policy':return policyEditor();
      case 'pending':return go('pending');
      case 'new':return composeIssue();
      case 'scope':filter.state='all';filter.scope=filter.scope===id?'all':id;filter.limit=40;return render();
      case 'open':return openIssue(+id);
      case 'form':if(current)return edit(id,current);return;
      case 'back':if(current)return openIssue(current.id);return;
      case 'reset':reset();return render();
      case 'state':filter.state=id;filter.limit=40;return render();
      case 'more':filter.limit+=40;return redraw();
      case 'copy':{
        const link=location.origin+'/?entry=issue-'+Number(id);
        try{await navigator.clipboard.writeText(link);notify('问题单链接已复制')}
        catch{
          if(!$('.issueDetail'))return;
          if(!$('#issueLink'))$('.issueDetail').insertAdjacentHTML('afterbegin',`<input id="issueLink" aria-label="问题单链接" readonly value="${esc(link)}">`);
          $('#issueLink').select();notify('请手动复制链接');
        }
      }
    }
  }
  async function saved(id,kind,user){
    if(!S||me.id!==user||page!=='issues')return;
    if(kind==='create'){reset();render()}
    await openIssue(id);
    notify(({create:'已创建 '+code(id),submit:'已提交，等待验收',accept:'验收通过，问题单已关闭',return:'已退回负责人'})[kind]||'记录已保存');
  }

  return {view,pending,reminder,go,reset,click,saved,organize,savePolicy,syncPolicy};
})();
