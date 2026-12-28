// A path is only a local lookup key. Never serialize it or ask the server to open it.
const attachmentPaste=(()=>{
  let grant;
  function forget(){grant=null}

  function parse(text,explicit=false){
    let value=text.trim();
    const quote=value[0];
    if((quote==="'"||quote==='"')&&value.endsWith(quote)){
      value=value.slice(1,-1);
      if(quote==="'")value=value.replaceAll("'\\''","'");
    }else if(value.startsWith('/'))value=value.replaceAll('\\ ',' ');
    const uri=/^file:\/\//i.test(value);
    if(uri){
      if(!/^file:\/\/(?:localhost)?\//i.test(value)||/[?#]|%2f|%5c/i.test(value))return null;
      try{value=decodeURIComponent(value.replace(/^file:\/\/(?:localhost)?/i,''))}catch{return null}
      if(/^\/[A-Za-z]:\//.test(value))value=value.slice(1);
    }
    const win=/^[A-Za-z]:[\\/]/.test(value);
    if(!win&&!value.startsWith('/'))return null;
    if(!explicit&&!win&&!uri&&!/^\/(Users|Volumes|home|tmp|private|mnt|media)\//.test(value))return null;
    if(/[\x00-\x1f\x7f]/.test(value))return null;
    const parts=win?value.split(/[\\/]/):value.split('/');
    if(parts.length<3||parts.slice(1).some(p=>!p||p==='.'||p==='..'||p.includes('\\')))return null;
    const name=parts.at(-1);
    if(!explicit&&!uri&&!/\.[^\s./]+$/.test(name))return null;
    return {parts,name,separator:win?'\\':'/'};
  }

  // Only descend from a directory chosen by this user. Never enumerate or search by basename.
  function match(path,handle){
    const dirs=path.parts.slice(1,-1);
    const i=dirs.indexOf(handle.name);
    if(i<0||dirs.lastIndexOf(handle.name)!==i)return null;
    return {handle,prefix:path.parts.slice(0,i+2)};
  }
  const covers=(folder,path)=>folder&&folder.prefix.length<path.parts.length&&
    folder.prefix.every((part,i)=>part===path.parts[i]);
  async function read(folder,path){
    let dir=folder.handle;
    for(const segment of path.parts.slice(folder.prefix.length,-1))dir=await dir.getDirectoryHandle(segment);
    const file=await (await dir.getFileHandle(path.name)).getFile();
    if(file.name!==path.name)throw Error();
    return file;
  }

  function bind(root,add){
    const input=root.querySelector('input[type=file][name=files][multiple]');
    if(!input)return;
    const form=input.form,box=document.createElement('div');
    const canPick=typeof window.showDirectoryPicker==='function';
    box.className='attachmentPaste';
    // Unnamed and cleared on paste, including when the browser declines access.
    box.innerHTML='<input class="pastePath" type="text" autocomplete="off" spellcheck="false" aria-label="粘贴文件或完整路径" placeholder="粘贴文件或完整路径，也可拖入文件">'+
      '<div class="pathPrompt" hidden><strong></strong><small role="status"></small><div class="wrap">'+
      (canPick?'<button type="button" class="btn outline pickFolder">授权文件夹</button>':'')+
      '<button type="button" class="btn ghost copyPath"></button>'+
      '<button type="button" class="btn ghost pickFile">选文件</button>'+
      '<button type="button" class="btn ghost dismissPath">取消</button></div></div>';
    const bar=input.closest('.updateBar');
    if(bar)bar.before(box);
    else (input.closest('.issueAdd')||input.closest('label')).after(box);
    const field=box.querySelector('input'),prompt=box.querySelector('.pathPrompt');
    const message=prompt.querySelector('small'),folderButton=prompt.querySelector('.pickFolder');
    const copy=prompt.querySelector('.copyPath'),canCopy=!!navigator.clipboard?.writeText;
    copy.textContent=canPick?'复制目录':'复制路径';
    copy.hidden=!canCopy;
    let pending;
    const busy=()=>saving||input.disabled||form.getAttribute('aria-busy')==='true';
    const current=path=>pending===path&&root.isConnected&&root.contains(input)&&!busy();
    function reveal(){
      for(let el=box.parentElement;el&&el!==form;el=el.parentElement)if(el.tagName==='DETAILS')el.open=true;
    }
    function clear(){
      pending=null;prompt.hidden=true;field.value='';
      prompt.querySelector('strong').textContent=message.textContent='';
    }
    function explain(text){
      message.textContent=text;
      prompt.hidden=false;
      if(folderButton)folderButton.disabled=false;
      box.scrollIntoView({block:'nearest'});
    }
    function append(files){
      if(busy())return;
      reveal();
      const all=[...(form.attachments||input.files),...files];
      if(all.length>6||all.reduce((sum,f)=>sum+f.size,0)>25*1024**2)return notify('未添加。最多 6 个附件，合计 25 MB。');
      if(all.some(f=>!f.size))return notify('未添加。请选择非空文件。');
      if(add)add(files);
      else{
        try{
          const transfer=new DataTransfer();
          for(const file of all)transfer.items.add(file);
          input.files=transfer.files;
        }catch{return notify('当前浏览器无法粘贴文件，请通过文件选择框添加。')}
        input.dispatchEvent(new Event('change',{bubbles:true}));
      }
      clear();
      notify('已添加 '+(files.length===1?files[0].name:files.length+' 个附件'));
    }
    async function attach(path,choose=false){
      if(busy())return;
      reveal();pending=path;field.value='';
      prompt.querySelector('strong').textContent='待添加 · '+path.name;
      const hint=canPick?'选择文件所在的文件夹或上级文件夹，只读授权后，本页可按路径自动添加。':
        '当前浏览器不支持按路径读取。请直接选文件，或将原文件拖进来。';
      const mac=canCopy&&path.parts[1]==='Users'?' Mac 可先点「'+copy.textContent+'」，在选择窗口按 ⇧⌘G 再粘贴。':'';
      if(!choose&&!covers(grant,path))return explain(hint+mac);
      explain('正在读取文件…');
      if(folderButton)folderButton.disabled=true;
      try{
        const folder=choose?match(path,await window.showDirectoryPicker({mode:'read'})):grant;
        if(!current(path))return;
        if(!folder)return explain('文件夹和路径不匹配，请选文件所在的文件夹，或直接选文件。');
        const file=await read(folder,path);
        if(!current(path))return;
        grant=folder;
        if(folderButton)folderButton.disabled=false;
        message.textContent='附件尚未添加，请重新选择或取消。';
        append([file]);
      }catch(error){
        if(!current(path))return;
        explain(error.name==='AbortError'?'已取消授权。可重新选择，或直接选文件。':
          '无法读取该文件，请检查路径和读取权限，或直接选文件。');
      }
    }
    if(folderButton)folderButton.onclick=()=>attach(pending,true);
    copy.onclick=async()=>{
      const path=pending;
      const parts=canPick?path.parts.slice(0,-1):path.parts;
      try{
        await navigator.clipboard.writeText(parts.join(path.separator));
        if(current(path))message.textContent=(canPick?'已复制目录。点「授权文件夹」':'已复制完整路径。点「选文件」')+
          (parts[1]==='Users'?'，在窗口按 ⇧⌘G 再粘贴。':'，在窗口粘贴。');
      }catch{if(current(path))message.textContent='未能复制，请直接选文件或拖入原件。'}
    };
    prompt.querySelector('.pickFile').onclick=()=>input.click();
    prompt.querySelector('.dismissPath').onclick=()=>{clear();field.focus()};
    root.addEventListener('change',e=>{if(e.target===input&&input.files.length)clear()},true);
    function acceptField(){
      const path=parse(field.value,true);
      if(path)attach(path);
      else notify('请粘贴一条包含文件名的完整路径。');
    }
    field.onkeydown=e=>{
      if(e.key!=='Enter'||e.isComposing)return;
      e.preventDefault();e.stopPropagation();
      acceptField();
    };
    field.oninput=e=>{
      if(pending){const value=field.value;clear();field.value=value}
      // Some embedded browsers only deliver an input event for paste.
      if(e.inputType==='insertFromPaste')acceptField();
    };
    function receive(e,data){
      if(!data||e.defaultPrevented)return;
      const files=[...data.files],text=data.getData('text/plain')||data.getData('text/uri-list');
      const explicit=e.target===field||e.target===input;
      const path=parse(text,explicit);
      if(!files.length&&!path&&!explicit)return;
      // A clipboard may carry both a file and a textual representation of it.
      if(e.type==='paste'&&text&&!explicit&&!path&&e.target.id==='issueSource')return;
      e.preventDefault();
      if(busy())return;
      if(files.length)append(files);
      else if(path)attach(path);
      else notify('请粘贴一条包含文件名的完整路径，或直接粘贴文件。');
    }
    root.addEventListener('paste',e=>receive(e,e.clipboardData),true);
    root.addEventListener('dragover',e=>{if(e.dataTransfer?.types.includes('Files')||e.target===field)e.preventDefault()});
    root.addEventListener('drop',e=>receive(e,e.dataTransfer));
    form.addEventListener('submit',e=>{
      if(!pending&&!field.value.trim())return;
      e.preventDefault();e.stopImmediatePropagation();
      reveal();field.focus();
      notify('文件还未添加，请完成选择或取消路径。');
    },true);
    return clear;
  }
  return {bind,forget,parse};
})();
if(typeof module!=='undefined')module.exports=attachmentPaste;
