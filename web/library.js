const fileFeedback={'file-upload':'文件已上传','file-edit':'文件已更新','file-delete':'已移到回收站','file-restore':'文件已恢复'};
const fileScopes={inherit:'沿用原权限',all:'全员可见',custom:'指定部门或员工',admins:'仅管理员'};
function outputs(){
  const query=$('#fileSearch')?.value||'';
  const tabs=[['all','全部文件'],['mine','我上传的']];
  if(me.manager)tabs.push(['deleted','回收站']);
  else if(tab==='deleted')tab='all';
  return `<section class="card fileLibrary${me.manager?' fileAdmin':''}" aria-label="文件库">
    <div class="fileTools"><div class="viewSwitch libraryTabs" role="group" aria-label="文件范围">${tabs.map(([id,label])=>
      `<button type="button" data-a="tab" data-id="${id}" aria-pressed="${tab===id}">${label}</button>`).join('')}</div>
      <small id="fileCount" role="status"></small>
      <label class="pageSearch">${ic('Search')}<input id="fileSearch" type="search" value="${esc(query)}"
        placeholder="文件名、上传人或来源任务" aria-label="搜索文件"></label>
      ${me.manager&&tab!=='deleted'?btn('上传文件','file-upload','','primary','FileUp'):''}
    </div>
    <div id="fileResults"></div>${more()}</section>`;
}
function mountLibrary(){
  const events=new Map(S.events.map(e=>[e.id,e])),tasks=new Map(S.tasks.map(t=>[t.id,t]));
  const deleted=tab==='deleted',rows=[];
  for(const f of deleted?S.deletedFiles:S.files){
    if(tab==='mine'&&f.uploader!==me.id)continue;
    const t=tasks.get(events.get(f.event)?.task);
    const fields=[f.filename,fullName(personOf(f.uploader))];
    if(t)fields.push(t.title,'#'+t.id);
    rows.push({f,t,deleted,at:deleted?f.updated:f.uploaded,terms:fields.join('\n').toLowerCase()});
  }
  rows.sort((a,b)=>b.at.localeCompare(a.at)||(b.f.event||0)-(a.f.event||0)||a.f.id-b.f.id);
  const box=$('#fileSearch'),results=$('#fileResults'),count=$('#fileCount');
  box.oninput=()=>{
    const term=box.value.trim().toLowerCase(),list=rows.filter(row=>row.terms.includes(term));
    count.textContent=list.length+' 个文件';
    results.innerHTML=list.length?`<div class="fileGrid fileColumns" aria-hidden="true">
      <span>文件名</span><span>上传人</span><span>${deleted?'删除':'上传'}时间 ${ic('ArrowDown')}</span><span>大小</span></div>`+list.map(libraryRow).join(''):
      empty(term?'没有匹配的文件':deleted?'回收站为空':tab==='mine'?'你还没有上传文件':'暂无文件','FolderOpen');
  };
  box.oninput();
}
function fileScopeLabel(f){
  if(!me.manager)return f.restricted?'受限':'';
  if(f.visibility.mode==='inherit')return f.originalRestricted?'原附件受限':f.restricted?'跟随任务':'';
  return fileScopes[f.visibility.mode];
}
function libraryRow({f,t,deleted,at}){
  const ext=f.filename.match(/\.([a-z0-9]{1,4})$/i)?.[1].toUpperCase();
  const scope=fileScopeLabel(f);
  const label=scope?`<span class="${f.restricted?'fileLock':'fileShared'}">${f.restricted?ic('Lock'):''}${scope}</span>`:'';
  const name=`<b>${esc(f.filename)}</b>`;
  return `<article class="fileGrid fileRow">
    <div class="fileInfo"><span class="fileType" aria-hidden="true">${ext||ic('FileText')}</span>
      <div>${deleted?name:`<button class="fileName" data-a="viewFile" data-id="${f.id}" title="查看文件">${name}</button>`}${label}
        ${t?`<button class="fileOrigin" data-a="task" data-id="${t.id}" title="查看来源任务 #${t.id} · ${esc(t.title)}"><span>${esc(t.title)}</span>${ic('ArrowUpRight')}</button>`:''}
      </div></div>
    <div class="fileMeta"><span>${nameOf(f.uploader)}</span><time datetime="${at}+08:00">${at.slice(0,16).replace('T',' ')}</time><span>${fileSize(f.bytes)}</span></div>
    <div class="fileActions">${deleted?btn('恢复','file-restore',f.id,'ghost','RefreshCcw'):
      `<a class="btn ghost" href="/files/${f.id}" download aria-label="下载 ${esc(f.filename)}">${ic('Download')}<span>下载</span></a>
      ${me.manager?`<button class="btn ghost" aria-label="管理 ${esc(f.filename)}" data-a="file-edit" data-id="${f.id}">${ic('Pencil')}<span>管理</span></button>`:''}`}</div>
  </article>`;
}
function fileSummary(f,showScope=true){
  const t=task(eventOf(f.event)?.task);
  const rule=me.manager&&showScope&&f.visibility;
  const recipients=rule?.mode==='custom'?[
    ...rule.departments.map(key=>esc(S.audienceDepartments.find(d=>d.key===key)?.name||'已失效部门')),
    ...rule.people.map(nameOf)
  ]:[];
  return `<div class="fileSummary"><b>${esc(f.filename)}</b>
    <p>${nameOf(f.uploader)} · ${f.uploaded.slice(0,16).replace('T',' ')} · ${fileSize(f.bytes)}${f.replaced?' · 管理员已替换':''}</p>
    ${rule?`<p>可见范围　${rule.mode==='custom'?['管理员',...recipients].join('、'):fileScopes[rule.mode]}</p>`:''}
    ${f.editor&&f.version&&f.updated?`<p>最近操作　${nameOf(f.editor)} · ${f.updated.slice(0,16).replace('T',' ')}</p>`:''}
    ${t?`<p>来源任务　${esc(t.title)}</p>`:''}</div>`;
}
async function viewFile(id){
  const f=S.files.find(r=>r.id===id);
  if(!f)return;
  pop('文件详情',fileSummary(f)+`<div class="filePreview"></div>
    <div class="wrap">${me.manager?btn('管理文件','file-edit',id,'outline','Pencil'):''}
    <a class="btn primary" href="/files/${id}" download>${ic('Download')}下载文件</a></div>`);
  const preview=dialog.querySelector('.filePreview');
  const text=/\.(txt|md|csv|log|json)$/i.test(f.filename)&&f.bytes<=1024*1024;
  const image=f.filename.match(/\.(png|jpg|jpeg|gif|webp)$/i)?.[1].toLowerCase();
  if(!text&&!image){preview.textContent='请下载后查看文件内容。';return}
  preview.textContent='正在载入预览…';
  try{
    const res=await fetch('/files/'+id);
    if(!res.ok)throw Error();
    if(text){
      const pre=document.createElement('pre');
      pre.textContent=await res.text();
      preview.replaceChildren(pre);
    }else{
      const blob=await res.blob();
      if(!preview.isConnected)return;
      const img=new Image(),url=URL.createObjectURL(blob.slice(0,blob.size,'image/'+(image==='jpg'?'jpeg':image)));
      img.onload=()=>URL.revokeObjectURL(url);
      img.onerror=()=>{URL.revokeObjectURL(url);preview.textContent='图片无法预览，请下载查看。'};
      img.alt=f.filename;img.src=url;
      preview.replaceChildren(img);
    }
  }catch{preview.textContent='文件不可用或权限已变更，请刷新后重试。'}
}

function fileAudienceFields(f){
  const value=f?.visibility||{mode:'admins'};
  const modes=f?.event?['inherit','all','custom','admins']:['admins','custom','all'];
  return `<div class="audience fileAudience" data-related="${f?.originalRestricted||0}">
    ${sel('可见范围','audienceMode',modes.map(k=>option(k,fileScopes[k],value.mode)).join(''))}
    <p class="audienceNote"></p>
    ${audienceChoices(value,'仅管理员和选中的部门或员工可见，可多选。')}</div>`;
}
function explainFileScope(box){
  const mode=box.querySelector('select').value;
  const hasSource=!!box.querySelector('option[value=inherit]');
  const note=box.querySelector('.audienceNote');
  note.textContent=({
    inherit:box.dataset.related==='1'?'沿用原附件限制，同时需要有权查看来源任务。':'随来源任务的可见范围变化。',
    all:hasSource?'所有员工均可下载此文件，包括看不到来源任务的人。':'所有员工均可查看和下载。',
    custom:hasSource?'单独授权文件。未选中的任务相关人也将无法查看，管理员除外。':'文件只对下方所选人员和管理员开放。',
    admins:hasSource?'仅管理员可查看。其他人即使能看任务，也不能查看此文件。':'上传后仅管理员可查看。'
  })[mode];
  note.classList.toggle('warning',mode==='all'&&hasSource);
}
function fileForm(action,id){
  if(!me.manager)return;
  const restore=action==='file-restore';
  const f=(restore?S.deletedFiles:S.files).find(r=>r.id===id);
  const meta={asUser:me.id,id,version:f?.version};
  if(action==='file-upload'){
    form(action,'上传文件',`<label>选择文件<input type="file" name="files" multiple required></label>
      <small>最多 ${uploadLimits.count} 个文件，合计 ${uploadLimits.mb} MB。本次上传共用所选范围，之后可分别调整。</small>`+
      fileAudienceFields(),meta,'上传');
  }else if(!f)return;
  else if(action==='file-edit'){
    form(action,'管理文件',fileSummary(f,false)+
      `<label>文件名<input name="filename" value="${esc(f.filename)}" maxlength="160" required></label>
      <label>替换文件（选填，限 ${uploadLimits.mb} MB）<input type="file" name="files"></label>`+
      (f.event&&f.replaced?`<a href="/files/${id}/original" download>下载任务最初提交的原件</a>`:'')+
      fileAudienceFields(f)+
      (f.event?'<small>仅调整这个文件。单独授权不会公开来源任务，也不会随任务权限变化。替换会同步到任务详情，原件保留。</small>':'')+
      btn('删除文件','file-delete',id,'urgent fileRemove'),meta,'保存修改');
  }else{
    const note=restore?'恢复后将按删除前的可见范围重新开放。':'文件将移到回收站，原下载链接停用。'+
      (f.event?'任务详情中也会隐藏该文件，原任务和交付记录保留。':'');
    return form(action,restore?'恢复文件':'删除文件',fileSummary(f)+'<p>'+note+'</p>',
      {...meta,confirmed:true},restore?'确认恢复':'确认删除');
  }
  const formEl=dialog.querySelector('form'),el=formEl.elements;
  explainFileScope(formEl.querySelector('.fileAudience'));
  let previous=f?.filename;
  el.files.onchange=()=>{
    const files=[...el.files.files];
    const error=files.some(file=>!file.size)?'请选择非空文件。':
      uploadLimits.exceeded(files)?'每次'+uploadLimits.summary+'。':'';
    el.files.setCustomValidity(error);
    formEl.querySelector('.error').textContent=error;
    if(f&&!error&&el.filename.value===previous){
      previous=files[0]?.name||f.filename;
      el.filename.value=previous;
    }
  };
  if(!f)formEl.afterSave=()=>{tab='all';$('#fileSearch').value=''};
}
