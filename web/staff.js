// Admin-only employee directory and guided workbook import.
function staffFilters(){
  return `<div class="staffFilters">
    <label>${ic('Search')}<input id="staffQuery" type="search" autocomplete="off" placeholder="查找姓名、部门或手机号" aria-label="查找员工"></label>
    <select id="staffMode" aria-label="账号状态"><option value="">全部状态</option><option value="active">${S.wecomTeam?'已关联企微':'已启用'}</option><option value="pending">${S.wecomTeam?'待关联':'待改密或已过期'}</option><option value="off">已停用</option></select>
    <span class="muted" id="staffTotal">${S.accounts.length} 人</span>
  </div>`;
}
function filterStaff(){
  const q=$('#staffQuery').value.trim().toLowerCase(),mode=$('#staffMode').value;
  let count=0;
  for(const row of app.querySelectorAll('.accountRow[data-person]')){
    const p=personOf(row.dataset.person);
    row.hidden=!!(mode&&mode!==row.dataset.mode)||![p.name,p.nickname,p.team,acct(p.id).login].some(v=>v?.toLowerCase().includes(q));
    if(!row.hidden)count++;
  }
  $('#staffTotal').textContent=count+' 人';
  $('#staffEmpty').hidden=count>0;
}
document.addEventListener('input',e=>{if(e.target.id==='staffQuery')filterStaff()});
document.addEventListener('change',e=>{if(e.target.id==='staffMode')filterStaff()});

const staffStep=(n)=>`<ol class="staffSteps">${['选择通讯录','核对员工',S.wecomTeam?'关联企微':'交付密码'].map((v,i)=>`<li class="${n>=i?'current':''}"><span>${n>i?ic('Check'):i+1}</span>${v}</li>`).join('')}</ol>`;
function staffModal(title,step,html,footer){
  const dismiss=step===2?'':ico('关闭','close','X');
  show(`<div class="dialogtop"><h2>${title}</h2><div class="grow"></div>${dismiss}</div>
    <div class="inside">${staffStep(step)}${html}</div>
    <div class="staffBottom"><div class="error" role="alert"></div>${footer}</div>`);
  dialog.className='staffModal stage'+step;
}
async function runStaff(text,fn){
  if(saving)return;
  const node=dialog.querySelector('.staffBottom .error');
  saving=true;
  dialog.setAttribute('aria-busy','true');
  const fields=[...dialog.querySelectorAll('input:not(:disabled),button:not(:disabled)')];
  for(const el of fields)el.disabled=true;
  node.textContent=text;
  node.classList.add('working');
  try{
    await fn();
  }catch(e){
    node.textContent=e.message;
    node.classList.remove('working');
  }finally{
    saving=false;
    dialog.removeAttribute('aria-busy');
    for(const el of fields)el.disabled=false;
  }
}
function openStaffImport(){
  staffModal('导入企微员工',0,`
    <p>在企业微信管理后台导出在职成员通讯录。保留「姓名」「手机」两列即可，部门选填。手机号仅填 11 位数字，无需区号。</p>
    <label class="staffDrop" id="staffDrop">${ic('FileUp')}<b>选择文件或拖到这里</b>
      <small>Excel (.xlsx) 或 CSV · 4 MB 以内 · 最多 100 人</small>
      <input id="staffFile" type="file" accept=".xlsx,.csv" aria-label="选择员工通讯录">
    </label>
    <div class="between"><span class="muted">${ic('Lock')} 原文件不会保存或发送给 AI</span><button class="btn ghost" id="staffTemplate">${ic('Download')}下载模板</button></div>`,
    `<div class="staffEnd">${btn('取消','close','','outline')}<button class="btn primary" disabled id="staffRead">预览名单 ${ic('ArrowRight')}</button></div>`);
  const drop=$('#staffDrop'),read=$('#staffRead');
  let file;
  const select=f=>{
    if(!f)return;
    const ok=/\.(xlsx|csv)$/i.test(f.name)&&f.size>0&&f.size<=4*1024**2;
    file=ok?f:null;
    drop.querySelector('b').textContent=ok?file.name:'请选择非空的 .xlsx 或 .csv 文件，最大 4 MB';
    drop.querySelector('small').textContent='点击重新选择';
    read.disabled=!ok;
    dialog.querySelector('.error').textContent='';
  };
  $('#staffFile').onchange=e=>select(e.target.files[0]);
  drop.ondragover=e=>{e.preventDefault();drop.classList.add('over')};
  drop.ondragleave=()=>drop.classList.remove('over');
  drop.ondrop=e=>{e.preventDefault();drop.classList.remove('over');if(!saving)select(e.dataTransfer.files[0])};
  $('#staffTemplate').onclick=()=>{
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob(['\uFEFF姓名,手机,部门\r\n'],{type:'text/csv;charset=utf-8'}));
    a.download='任务驿站-员工导入模板.csv';a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),3000);
  };
  read.onclick=()=>runStaff('正在检查通讯录…',async()=>{
    const form=new FormData();
    form.append('files',file);form.append('data','{}');
    const data=await request('staff/preview',form);
    if(data)showStaffRows(file.name,data);
  });
}

function showStaffRows(filename,data,excluded=new Set()){
  const {id,rows,sheet}=data,ok=rows.filter(r=>!r.error).length;
  const field=(key,value,label,disabled)=>`<label><small>${label}</small><input autocomplete="off" type="${key==='login'?'tel':'text'}" aria-label="${label}" data-col="${key}" value="${esc(value)}" ${disabled?'disabled':''}></label>`;
  staffModal('核对员工名单',1,`
    <div class="staffSummary"><b>${esc(filename)}${sheet?' · '+esc(sheet):''}</b><span>共 ${rows.length} 人 · <strong>可开通 ${ok}</strong> · 跳过 ${rows.length-ok}</span></div>
    <p class="muted">可直接补充或修改资料，再重新检查。默认开通普通员工账号，已存在的账号和权限保持不变。</p>
    <div class="staffSheet">
      <div class="staffLine captions"><input type="checkbox" id="staffAll" aria-label="全选可开通员工"><span>行</span><span>姓名</span><span>手机号</span><span>部门（选填）</span><span>核对结果</span></div>
      ${rows.map((r,i)=>`<div class="staffLine ${r.error?'skipped':''}" data-index="${i}">
        <input class="staffSelect" type="checkbox" aria-label="选择第 ${r.line} 行" ${r.error?'disabled':excluded.has(i)||r.hint?'':'checked'}>
        <small>${r.line}</small>
        ${field('name',r.name,'姓名',r.block)}${field('login',r.login,'手机号',r.block)}${field('team',r.team,'部门',r.block)}
        <span class="staffReason">${esc(r.error||r.hint||'可开通')}</span>
      </div>`).join('')}
    </div>`,`<div class="staffConfirm"><label class="check"><input id="staffVerified" type="checkbox">我已核实所选员工的在职身份和手机号</label>
     <div class="staffEnd"><button class="btn outline" id="staffBack">重选文件</button>
     <button class="btn primary" id="staffCommit" disabled>确认开户</button></div></div>`);
  const root=dialog.querySelector('.staffSheet'),all=$('#staffAll'),verified=$('#staffVerified'),commit=$('#staffCommit');
  const lines=[...root.querySelectorAll('[data-index]')];
  const boxes=lines.map(l=>l.querySelector('.staffSelect'));
  let selected=[],changes=[];
  function sync(){
    selected=[];changes=[];
    lines.forEach((line,i)=>{
      if(boxes[i].checked&&!rows[i].error)selected.push(i);
      const values={index:i};
      for(const el of line.querySelectorAll('[data-col]'))values[el.dataset.col]=el.value;
      const changed=['name','login','team'].some(k=>values[k]!==rows[i][k]);
      line.classList.toggle('changed',changed);
      if(changed)changes.push(values);
    });
    const changed=changes.length>0;
    all.checked=!!ok&&selected.length===ok;all.indeterminate=!!selected.length&&selected.length<ok;
    all.disabled=!ok||changed;
    verified.disabled=changed||!selected.length;
    commit.disabled=!changed&&(!verified.checked||!selected.length);
    commit.textContent=changed?'重新检查资料':`确认开通 ${selected.length} 人`;
  }
  root.oninput=e=>{
    if(e.target===all)boxes.forEach((box,i)=>box.checked=all.checked&&!rows[i].error);
    verified.checked=false;sync();
  };
  verified.oninput=sync;
  $('#staffBack').onclick=openStaffImport;
  commit.onclick=()=>{
    sync();
    if(changes.length){
      const unchecked=new Set(boxes.flatMap((b,i)=>!b.checked&&!rows[i].error?[i]:[]));
      return runStaff('正在重新检查…',async()=>{
        const next=await request('staff/revise',{id,changes});
        if(next)showStaffRows(filename,next,unchecked);
      });
    }
    if(!verified.checked||!selected.length)return;
    runStaff(S.wecomTeam?'正在创建员工账号…':'正在逐人生成独立临时密码，请勿关闭窗口…',async()=>{
      const data=await request('staff/confirm',{id,selected,confirmed:true});
      if(!data)return;
      accountTab='users';
      if(data.created){
        close();notify('已新增 '+data.created+' 人，请由主管理员关联企微');
        try{await refresh()}catch{notify('已完成，请刷新员工列表')}
        return;
      }
      staffReceipt(data.issued);
      try{await refresh()}catch{notify('开户已完成，请保存密码后刷新列表')}
    });
  };
  sync();
}
function staffReceipt(list){
  staffModal('已开通 '+list.length+' 名员工',2,`
    <div class="staffNotice"><b>请逐人私下交给本人</b>
    <p>每人使用自己的手机号和临时密码登录，首次必须改密。密码有效至 ${showDate(list[0].expires)}（北京时间）。关闭后无法再次查看，可在员工列表重置。</p></div>
    ${list.map((row,i)=>`<div class="staffIssued"><div><b>${esc(row.name)}</b><small>${esc(row.login)}</small></div>
      <code>••••••••••••</code><button class="icon" data-reveal="${i}" aria-label="显示临时密码">${ic('Eye')}</button>
      <button class="btn outline" data-copy="${i}">复制登录信息</button></div>`).join('')}`,
    `<div class="staffConfirm"><label class="check"><input id="staffKept" type="checkbox">我已保存所需的临时密码</label><button class="btn primary" id="staffFinish" disabled>完成</button></div>`);
  dialog.querySelectorAll('[data-reveal]').forEach(button=>{
    button.onclick=()=>{
      const code=button.previousElementSibling;
      const visible=button.getAttribute('aria-label')==='显示临时密码';
      code.textContent=visible?list[+button.dataset.reveal].temporary:'••••••••••••';
      button.setAttribute('aria-label',visible?'隐藏临时密码':'显示临时密码');
      button.innerHTML=ic(visible?'EyeOff':'Eye');
    };
  });
  dialog.querySelectorAll('[data-copy]').forEach(button=>{
    button.onclick=async()=>{
      const r=list[+button.dataset.copy];
      try{
        await navigator.clipboard.writeText(`${r.name}，请登录任务驿站 ${location.origin}/\n手机号 ${r.login}\n临时密码 ${r.temporary}\n请在 ${showDate(r.expires)}（北京时间）前登录并设置个人密码。`);
        button.textContent='已复制';
      }catch{notify('请点击眼睛图标，手动复制此人的临时密码')}
    };
  });
  $('#staffKept').onchange=e=>$('#staffFinish').disabled=!e.target.checked;
  $('#staffFinish').onclick=()=>{if($('#staffKept').checked)close()};
}
