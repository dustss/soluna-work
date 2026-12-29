let meetingFilter='all',teamFilter='',wordFilter='',meetingPicks=new Set();
function resetMinutes(){meetingFilter='all';teamFilter=wordFilter='';meetingPicks.clear()}
function meetingItems(){
  const trashed=new Set(S.trash?.map(t=>t.id));
  return (S.meetings||[]).map(m=>({...m.versions[0].record,...m,inTrash:trashed.has(m.task)}));
}
function meetingMatches(m,key){
  if(key==='all')return true;
  if(key==='published')return !!m.task;
  if(key==='review')return !!m.flags.length;
  if(key==='untitled')return !m.title;
  if(key==='active')return m.title&&!m.task&&['进行中','未开始'].includes(m.status);
  return m.title&&m.status===key;
}
function filteredMinutes(){
  return meetingItems().filter(m=>meetingMatches(m,meetingFilter)&&(!teamFilter||m.team===teamFilter)&&
    (!wordFilter||[m.title,m.team,m.status,m.due,m.owner,...m.versions.flatMap(v=>v.record.notes.map(n=>n.body)),...m.notes.map(n=>n.body)].join('\n').toLowerCase().includes(wordFilter.toLowerCase())));
}
function eligible(m){return m.title&&!m.flags.length&&!m.task&&['未开始','进行中'].includes(m.status)}
function minuteSource(m){
  return m.fromText?'会议全文':m.sheet?esc(m.sheet)+' · 第 '+m.row+' 行':'手动新增';
}
function minuteUploadButton(){
  return S.demo?'':btn('导入 Excel','meetingUpload','','outline','FileUp');
}
function minutesPage(){
  const list=meetingItems(),n=list.filter(m=>m.title).length;
  meetingPicks=new Set(list.filter(m=>meetingPicks.has(m.id)&&eligible(m)).map(m=>m.id));
  const filters={all:'全部记录',active:'待派发',published:'已转任务','已完成':'历史完成',review:'需核对',untitled:'无标题'};
  const teams=[...new Set(list.map(m=>m.team).filter(Boolean))];
  return title('会议事项',`仅管理员可见 · ${n} 条事项，${list.length-n} 条未归类资料。发布后员工只看到任务约定。`,
    '<div class="wrap">'+(S.meetingTextLimit?btn('从全文提取','meetingText','','primary','FileText'):'')+
    minuteUploadButton()+btn('新增事项','meetingNew','',S.meetingTextLimit?'outline':'primary','Plus')+'</div>')+
    `<section class="card meetingCard"><div class="meetingFilters"><div class="filters">${Object.entries(filters).map(([key,l])=>btn(l+' '+list.filter(m=>meetingMatches(m,key)).length,'meetingFilter',key,meetingFilter===key?'chosen':'')).join('')}</div>
    <div class="wrap"><select id="teamFilter" aria-label="筛选岗位">${option('','全部岗位')}${teams.map(name=>option(esc(name),name,esc(teamFilter))).join('')}</select>
    <input type="search" id="wordFilter" placeholder="搜索事项、详情或结果" aria-label="搜索事项" value="${esc(wordFilter)}">
    ${S.batches.length?btn('导入历史','meetingHistory','','ghost','Archive'):''}</div></div><div id="minutesBody">${minutesBody()}</div></section>`;
}
function minutesBody(){
  const list=filteredMinutes();
  if(!list.length)return empty(S.meetings.length?'没有匹配的记录':S.meetingTextLimit?'粘贴会议全文，提取待跟进事项':'导入会议纪要或直接新增一条事项','NotebookPen');
  const eligibleRows=list.filter(eligible);
  return `<div class="pickBar between"><label class="check"><input type="checkbox" id="pickAll" ${eligibleRows.length&&eligibleRows.every(m=>meetingPicks.has(m.id))?'checked':''} ${eligibleRows.length?'':'disabled'}>选中可批量派发的 ${eligibleRows.length} 项</label>
    ${meetingPicks.size?btn('派发所选 '+meetingPicks.size+' 项','meetingBatch','','primary','Send'):'<small>隐藏行、图片及异常记录请逐项核对</small>'}</div>`+
    list.map(m=>{
      const t=m.task&&task(m.task),note=m.notes[0],last=m.versions[0].record.notes.at(-1);
      const state=t?stages[t.status]:m.inTrash?stages.discarded:m.task?'已转任务':m.status||'待核对';
      return `<article class="minuteRow">
        <input type="checkbox" data-pick="${m.id}" aria-label="选择第 ${m.row||m.id} 行" ${meetingPicks.has(m.id)?'checked':''} ${eligible(m)?'':'disabled'}>
        <button data-a="meetingView" data-id="${m.id}" class="minuteBody">
          <span class="minuteTeam">${esc(m.team||'待核对')}<small>${minuteSource(m)}</small></span>
          <span class="minuteTitle"><b>${esc(m.title||'未归类资料')}</b> ${m.flags.map(l=>'<small class="warning">'+esc(l)+'</small>').join(' ')}
          <p>${note?(note.kind==='result'?'交付结果 · ':'事件 · ')+esc(note.body):esc(last?.body||m.owner||'')}</p></span>
          <span class="minuteDue">${t?dueLabel(t.due):esc(m.due||'未约定')}<small>${t?nameOf(t.owner):esc(m.owner||'原时限')}</small></span>
          <span class="tag ${t?t.status:m.inTrash?'discarded':m.status==='已完成'?'done':m.status==='进行中'?'doing':'todo'}">${esc(state)}</span>${ic('ChevronRight')}</button>
        ${btn('删除','meetingDelete',m.id,'ghost urgent minuteDelete')}</article>`;
    }).join('');
}
function archiveLink(f){
  return `<a class="file" href="/archive/file/${f.id}" download>${ic('Lock')} ${esc(f.label||'附件')} · ${esc(f.file)} ${ic('Download')}</a>`;
}
function sourceBlock(v){
  const r=v.record,source=v.batch||r.sourceBatch,images=source?S.meetingFiles.filter(f=>f.batch===source):[];
  const transcript=r.fromText&&S.batches.find(b=>b.id===source);
  return `${r.correction?'<p class="warning">'+nameOf(v.actor)+' 修订 · '+esc(r.correction)+'</p>':''}<p class="bodytext">${minuteSource(r)}　${esc(r.team)}　${esc(r.owner)}<br>原状态　${esc(r.status||'空')}　　 原时限　${esc(r.due||'空')}</p>
    ${r.notes.map(n=>`<div class="event"><small>${esc(n.cell)}</small><div class="bodytext">${esc(n.body)}</div></div>`).join('')}
    ${transcript?`<a class="file" href="/archive/batch/${transcript.id}" download>${ic('Download')} 下载会议全文 · ${esc(transcript.original)}</a>`:''}
    ${r.pictures.map(n=>images[n-1]?archiveLink(images[n-1]):'').join('')}
    ${r.pictures.length?'<p>图片按原锚点保留，发布任务时不会自动公开。</p>':''}`;
}
function openMinute(id){
  const m=meetingItems().find(r=>r.id===id);
  if(!m)return;
  const [v,...history]=m.versions;
  cur=0;
  show(`<div class="dialogtop"><span class="tag todo">仅管理员</span><small>${minuteSource(m)}</small><div class="grow"></div>${ico('关闭','close','X')}</div><div class="inside">
    <h1>${esc(m.title||'未归类资料')}</h1>
    ${m.flags.length?'<p class="warning">'+m.flags.map(esc).join(' · ')+'</p>':''}
    <div class="wrap tools">${m.inTrash?btn('查看已废弃任务','discarded',m.task,'outline','Archive'):m.task?btn('查看正式任务','task',m.task,'primary','ArrowUpRight'):m.title?btn(m.status==='已完成'?'发起后续任务':'转为任务','meetingPublish',id,'primary','Send'):''}
    ${btn('核对修订','meetingRevise',id,'outline','Pencil')}${btn('补充事件','meetingEvent',id,'outline','Plus')}${btn('补充交付结果','meetingResult',id,'outline','FolderCheck')}
    ${btn('删除事项','meetingDelete',id,'outline urgent')}</div>
    ${m.task&&task(m.task)?'<div class="goodbox">当前任务 · '+nameOf(task(m.task).owner)+' · '+stages[task(m.task).status]+'<p>'+esc(S.events.find(e=>e.task===m.task&&e.kind==='output')?.body||task(m.task).deliverable)+'</p></div>':''}
    ${m.task?S.events.filter(e=>e.task===m.task&&['progress','material','return','accept','complete','help','extension'].includes(e.kind)).slice(0,4).map(e=>'<div class="event"><small>'+when(e.at)+'</small><div class="grow"><b>'+nameOf(e.actor)+' · '+labels[e.kind]+'</b><p>'+esc(e.body)+'</p>'+files(e)+'</div></div>').join(''):''}
    <h3>新增记录 · ${m.notes.length}</h3>${m.notes.map(n=>`<div class="event">${ic(n.kind==='result'?'FolderCheck':'NotebookPen')}<div><b>${n.kind==='result'?'交付结果':'事件'}</b> <small>${esc(n.happened.replace('T',' '))} · ${nameOf(n.actor)} 记录</small><p>${pretty(n.body)}</p>
    ${S.meetingFiles.filter(f=>f.note===n.id).map(archiveLink).join('')}</div></div>`).join('')||'<p>可以继续记录发生的事情和实际交付，补录不会改变正式任务的验收结果。</p>'}
    <h3>${v.record.correction?'核对后的记录':'原始记录'}</h3>${sourceBlock(v)}
    ${history.map(old=>disclosure('之前的版本 · '+when(old.at),'<b>'+esc(old.record.title)+'</b>'+sourceBlock(old))).join('')}
    </div>`,true);
}
function publishMinutes(list){
  const items=list.map(m=>m.id),versions=Object.fromEntries(list.map(m=>[m.id,m.versions[0].id]));
  const single=items.length===1;
  cur=0;
  compose();
  const f=dialog.querySelector('form'),fields=f.querySelector('.fields');
  f.dataset.action='meetingPublish';
  f.meta={...f.meta,items,versions};
  f.querySelector('h2').textContent=single?'从会议事项发布任务':'批量派发 '+items.length+' 项任务';
  const el=f.elements;
  el.owner.insertAdjacentHTML('afterbegin','<option value="">请选择负责人</option>');
  el.owner.value='';el.owner.required=true;
  el.owner.dispatchEvent(new Event('change',{bubbles:true}));
  if(single){
    const m=list[0];
    el.title.value=m.title;
    el.brief.value=m.title;
    fields.insertAdjacentHTML('afterbegin',`<div class="warnbox">${esc(m.team)} · ${esc(m.status||'状态待核')} · 原时限 ${esc(m.due||'空')}<p>${esc(m.detail)}</p>请核对公开标题、目标、人员和时间。原始详情、历史状态和图片仅管理员可见。</div>`);
  }else{
    el.title.parentElement.remove();el.brief.parentElement.remove();
    fields.insertAdjacentHTML('afterbegin',`<div class="warnbox">以下事项分别按原标题和同名目标发布，共用本次填写的交付约定。请确认适合相同负责人、时限和完成标准。${list.map(m=>'<p>'+esc(m.title)+' · 原时限 '+esc(m.due||'空')+'</p>').join('')}</div>`);
    f.querySelector('[type=file]').closest('label').remove();
  }
  fields.insertAdjacentHTML('beforeend','<label class="check"><input type="checkbox" required>已核实任务内容、可见范围、负责人、期限与验收方式</label>');
}
function meetingClick(a,id){
  if(!me.manager)return;
  const list=meetingItems();
  switch(a){
    case 'meetingFilter':meetingFilter=id;meetingPicks.clear();render();break;
    case 'meetingView':return openMinute(+id);
    case 'meetingPublish':return publishMinutes(list.filter(m=>m.id===+id));
    case 'meetingBatch':return publishMinutes(list.filter(m=>meetingPicks.has(m.id)));
    case 'meetingText':return meetingTextForm();
    case 'meetingTextBack':return meetingTextForm(dialog.querySelector('form').transcript);
    case 'meetingNew':return form(a,'新增会议事项',input('岗位或部门','team',teamFilter)+input('要做的事','title')+
      area('详情（选填）','detail','',false)+input('原时限或阶段（选填）','dueText','','text',false)+
      '<p>可以先记录下来，明确交付约定后再派发给同事。</p>',{},'保存事项');
    case 'meetingDelete':{
      const m=list.find(m=>m.id===+id);
      if(!m)return notify('事项已变更，请刷新查看');
      return form(a,'删除会议事项',`<div class="warnbox"><b>确认删除「${esc(m.title||'未归类资料')}」？</b>
        <p>删除后，条目和补记将从会议事项移除。原始导入文件和已派发的任务会保留。</p></div>`,
        {meeting:m.id,version:m.versions[0].id,confirmed:true},'确认删除');
    }
    case 'meetingRevise':{
      const m=list.find(m=>m.id===+id);
      return form(a,'核对会议记录',input('岗位或部门','team',m.team)+area('事项标题','title',m.title)+
        input('原表责任人（仅作备注）','ownerText',m.owner,'text',false)+
        input('原时限或阶段','dueText',m.due,'text',false)+input('原状态','originalStatus',m.status,'text',false)+
        area('修订原因','reason')+'<p>另存版本，保留原表和历史。只修订会议记录，不会更改已派任务。</p>',
        {meeting:m.id,version:m.versions[0].id},'保存修订');
    }
    case 'meetingEvent':case 'meetingResult':{
      const result=a==='meetingResult';
      const m=list.find(m=>m.id===+id);
      return form('meetingNote',result?'补充交付结果':'补充事件','<b>'+esc(m.title||'未归类资料')+'</b>'+
        input('实际发生时间 · 北京时间','happened',S.now.slice(0,16),'datetime-local')+
        area(result?'交付的内容、去向与证明':'发生了什么，后续需要谁跟进？','body')+
        `<label>${uploadLimits.summary} · 仅管理员可见<input type="file" name="files" multiple></label><p>记入会议历史。正式任务仍需按约定提交成果。</p>`,
        {meeting:m.id,kind:result?'result':'event'},'添加记录');
    }
    case 'meetingHistory':return pop('导入历史',S.batches.map(b=>`<article class="entry"><b>${esc(b.original)}</b><p>${esc(b.imported.replace('T',' '))} · ${b.actor?nameOf(b.actor):'本机初始化'}</p>
      <a class="file" href="/archive/batch/${b.id}" download>${ic('Download')} 下载原件</a></article>`).join(''));
    case 'meetingUpload':return form(a,'导入 Excel 会议纪要','<label>选择 .xlsx 文件 · 最大 12 MB<input type="file" name="files" accept=".xlsx" required></label><p>自动识别岗位、要做的事、详情、完成时限和状态。原始文件及导入记录仅管理员可见。</p>',{},'预览识别结果');
  }
}
function meetingTextForm({name='',text=''}={}){
  form('meetingText','从会议全文提取事项',input('会议名称（选填）','name',name,'text',false)+
    `<div class="meetingTranscript">${area('会议全文','text','',true,'粘贴会议转写稿或完整纪要')}</div>
    <small>最多 10 万字符。点击提取会将全文发送给 DeepSeek，保存后的原文仅管理员可见。</small>
    <p class="meetingTextProgress" role="status"></p>`,{},'提取事项');
  const fields=dialog.querySelector('form').elements;
  fields.namedItem('name').maxLength=80;
  fields.namedItem('text').value=text;
}

const transcriptFields={title:['事项标题',120],team:['岗位或部门',60],owner:['负责人',60],due:['原约定时限',150]};
function transcriptPreview(transcript,result){
  const rows=result.rows;
  form('meetingTextSave','核对提取的会议事项',`<p>提取到 ${rows.length} 条事项。核对原文，勾选要保存的事项。</p>
    ${rows.map((r,i)=>`<article class="transcriptItem" data-text-row="${i}">
      <label class="check transcriptPick"><input type="checkbox" data-text-pick checked><b>${esc(r.title)}</b></label>
      <small>${esc([r.team,r.owner||'负责人待确认',r.due||'时限待确认'].filter(Boolean).join(' · '))}</small>
      <details><summary>核对原文与编辑</summary>
        ${r.quotes.map(q=>`<blockquote>${esc(q)}</blockquote>`).join('')}
        <div class="transcriptFields">${Object.entries(transcriptFields).map(([key,[label,max]])=>
          `<label>${label}<input name="${key}" value="${esc(r[key])}" maxlength="${max}"></label>`).join('')}
        ${sel('事项状态','status',['未开始','进行中','已完成'].map(s=>option(s,s,r.status)).join(''))}
        <label>事项说明<textarea name="detail" maxlength="1000">${esc(r.detail)}</textarea></label></div>
      </details></article>`).join('')}`,{},`保存 ${rows.length} 条事项`);
  const f=dialog.querySelector('form'),back=f.querySelector('.footer [data-a=close]');
  f.transcript=transcript;f.extracted=result;
  back.dataset.a='meetingTextBack';back.textContent='返回全文';
  f.addEventListener('input',e=>{
    const row=e.target.closest('[data-text-row]');
    if(e.target.name==='title')row.querySelector('.transcriptPick b').textContent=e.target.value.trim()||'事项标题待填写';
    if(['team','owner','due'].includes(e.target.name)){
      row.querySelector('small').textContent=[row.querySelector('[name=team]').value.trim(),
        row.querySelector('[name=owner]').value.trim()||'负责人待确认',row.querySelector('[name=due]').value.trim()||'时限待确认'].filter(Boolean).join(' · ');
    }
    if(e.target.matches('[data-text-pick]')){
      const count=f.querySelectorAll('[data-text-pick]:checked').length,save=f.querySelector('.footer .primary');
      save.textContent=count?`保存 ${count} 条事项`:'保存所选事项';
      save.disabled=!count;
    }
  });
}

async function showSavedTranscript(batch,message){
  close();resetMinutes();await refresh();
  const first=S?.meetings?.find(m=>m.versions[0].batch===batch);
  if(first)$(`[data-a=meetingView][data-id="${first.id}"]`)?.scrollIntoView({block:'center'});
  notify(message);
}

async function submitMeetingText(f,action,err){
  const preview=action==='meetingText',button=f.querySelector('.footer .primary');
  const field=f.elements.namedItem('text'),name=f.elements.namedItem('name');
  const transcript=preview?{text:field.value,name:name.value}:f.transcript;
  let payload={...transcript,asUser:me.id};
  err.setAttribute('role','alert');err.textContent='';
  if(preview&&(!transcript.text.trim()||transcript.text.length>S.meetingTextLimit)){
    err.textContent='请粘贴会议全文，单次最多 10 万字符。';field.focus();return;
  }
  if(!preview){
    const rows=[];
    for(const pick of f.querySelectorAll('[data-text-pick]:checked')){
      const row=pick.closest('[data-text-row]');
      const fields=Object.fromEntries([...row.querySelectorAll('[name]')].map(el=>[el.name,el.value.trim()]));
      if(!fields.title){
        row.querySelector('details').open=true;row.querySelector('[name=title]').focus();
        err.textContent='请填写所选事项的标题。';return;
      }
      rows.push({...fields,quotes:f.extracted.rows[+row.dataset.textRow].quotes});
    }
    if(!rows.length){err.textContent='请至少勾选一条会议事项。';return;}
    payload={...payload,hash:f.extracted.hash,rows};
  }
  const cancel=preview?new AbortController():null;
  const stop=f.querySelector('.footer [data-a=close]'),progress=f.querySelector('.meetingTextProgress');
  if(preview){
    stop.textContent='停止提取';
    stop.onclick=e=>{e.stopPropagation();cancel.abort();};
    progress.textContent='正在通读会议全文，较长的会议需要多等一会儿。';
    field.readOnly=name.readOnly=true;
  }
  saving=true;button.disabled=true;
  try{
    const result=await request('meeting-text/'+(preview?'preview':'confirm'),payload,cancel?.signal);
    if(!result)return;
    if(result.previous)return await showSavedTranscript(result.previous,'这份会议全文已经整理过。');
    if(preview){
      if(!result.rows.length){err.textContent='没有提取到明确的待跟进事项。';return;}
      transcriptPreview(transcript,result);
    }else{
      await showSavedTranscript(result.batch,`已保存 ${result.saved} 条会议事项`);
    }
  }catch(e){
    if(cancel?.signal.aborted)return;
    if(err.isConnected){err.textContent=e.message;err.scrollIntoView({block:'nearest'});}
    else notify(e.message);
  }finally{
    saving=false;button.disabled=false;
    if(preview){
      stop.onclick=null;stop.textContent='取消';progress.textContent='';field.readOnly=name.readOnly=false;
    }
  }
}

async function confirmWorkbook(f,action,err){
  const preview=action==='meetingUpload';
  const file=preview?f.querySelector('input[type=file]').files[0]:f.source;
  const data=new FormData();
  data.set('data',JSON.stringify({hash:f.hash}));data.set('files',file);
  saving=true;
  try{
    const result=await request('import/'+(preview?'preview':'confirm'),data);
    if(!result)return;
    if(result.previous){close();notify('这份文件已经导入，没有新增或覆盖记录');return}
    const {fresh,revision,same,deleted}=result.counts;
    if(preview){
      const list=result.rows;
      form('meetingImport','核对导入内容',`<div class="goodbox"><b>${esc(file.name)}</b>
      <p>新增 ${fresh} 条 · 变更 ${revision} 条 · 相同 ${same} 条${deleted?' · 跳过已删除 '+deleted+' 条':''}</p>
      <p>${list.filter(r=>r.title).length} 条事项 · ${list.filter(r=>!r.title).length} 条未归类 · ${result.pictures} 张图片</p></div>
      <p>导入至管理员的会议事项。隐藏行保留标记，原表状态仅作历史记录，不会自动验收任务。同工作表、岗位和同名事项的变更保留为历史版本，不改动已发布任务。</p>
      <div class="previewList">${list.map(r=>`<article><small>${minuteSource(r)} · ${esc(r.team)} · ${({fresh:'新增',revision:'变更',same:'相同',deleted:'已删除，跳过'})[r.change]}</small><br><b>${esc(r.title||'未归类资料')}</b><p>${esc(r.status)} ${esc(r.due)} <span class="warning">${r.flags.map(esc).join(' · ')}</span></p></article>`).join('')}</div>`,{},'确认导入');
      const confirm=dialog.querySelector('form');confirm.source=file;confirm.hash=result.hash;
    }else{
      close();resetMinutes();await refresh();notify('已导入 · 新增 '+fresh+' 条，变更 '+revision+' 条'+(deleted?'，跳过已删除 '+deleted+' 条':''));
    }
  }catch(e){err.textContent=e.message}finally{saving=false}
}
document.addEventListener('change',e=>{
  const t=e.target;
  if(t.id==='teamFilter'){teamFilter=t.value;meetingPicks.clear();render()}
  if(t.id==='pickAll'||t.dataset.pick){
    const list=t.id==='pickAll'?filteredMinutes().filter(eligible).map(m=>m.id):[+t.dataset.pick];
    list.forEach(id=>t.checked?meetingPicks.add(id):meetingPicks.delete(id));
    $('#minutesBody').innerHTML=minutesBody();
  }
});
document.addEventListener('input',e=>{
  if(e.target.id==='wordFilter'){
    wordFilter=e.target.value.trim().toLowerCase();meetingPicks.clear();
    $('#minutesBody').innerHTML=minutesBody();
  }
});
