// The inbox stays out of the shared station state, search and assistant context.
const invoicePage=(()=>{
  const view=()=>'<div id="invoiceDesk" aria-label="发票归档"><p role="status">正在读取发票…</p></div>';
  const size=n=>n>=1048576?(n/1048576).toFixed(1)+' MB':n>=1024?Math.ceil(n/1024)+' KB':n+' B';
  const time=v=>esc(v?.slice(0,16).replace('T',' '));
  const button=(label,id,icon,style='outline',disabled=false)=>'<button type="button" class="btn '+style+'" data-invoice="'+id+'"'+
    (disabled?' disabled':'')+'>'+(icon?ic(icon):'')+label+'</button>';
  const a=(ids,zip)=>'/api/invoices/download?ids='+ids.join(',')+(zip?'&amp;zip=1':'');
  const link=(ids,zip)=>'<a class="btn outline" href="'+a(ids,zip)+'" download aria-label="'+(zip?'打包下载':'下载 PDF')+'">'+ic('Download')+
    (zip?'打包下载':'<span>下载</span>')+'</a>';
  const field='<label>收件邮箱<input type="email" name="recipient" inputmode="email" autocomplete="off" required maxlength="254" placeholder="填写一个收件地址"></label>';
  function mount(){
    const root=$('#invoiceDesk'),who=me.id;
    const current=()=>root.isConnected&&S?.invoiceAccess&&me?.id===who;
    let chosen=new Map(),month='',q='',num=1,data,timer,serial=0;
    const post=(action,values={})=>request('invoices',{asUser:who,revision:data.revision,action,...values});
    const mark=(id,on,bytes)=>on?chosen.set(id,bytes):chosen.delete(id);
    function totals(){
      const ids=[...chosen.keys()];
      root.querySelectorAll('[data-pdf]').forEach(box=>{box.checked=chosen.has(+box.dataset.pdf)});
      const pick=root.querySelector('#ivAll');
      if(!pick)return;
      const set=data.selection||data.rows;
      const n=set.filter(i=>chosen.has(i.id)).length;
      pick.checked=!!set.length&&n===set.length;
      pick.indeterminate=n>0&&n<set.length;
      root.querySelector('#ivCount').textContent=ids.length?'已选 '+ids.length+' 份 · '+size([...chosen.values()].reduce((s,i)=>s+i,0)):'未选择';
      root.querySelector('#ivActions').innerHTML=(ids.length?link(ids,true):button('打包下载','zip','Download','outline',true))+
        button(data.sending?'发送中…':'批量发送','mail','Send','primary',!ids.length||!data.configured||data.sending);
    }
    function draw(){
      const d=data,sub=d.collecting?'正在收取':d.enabled?'自动收取中':d.configured?'已暂停':'待配置';
      const info=d.configured?'<div class="ivStatus">'+
        '<div class="ivIcon">'+ic('Inbox')+'</div><div class="ivMeta"><div class="ivLine"><strong>'+esc(d.email)+'</strong><small class="ivFlag '+(d.enabled?'on':'')+'">'+sub+'</small></div>'+
        '<p>'+(d.checked?'上次检查 '+time(d.checked)+' · '+esc(d.note||''):'首次收取会从最新邮件开始，逐批补齐历史附件。')+'</p></div>'+
        '<div class="ivLine">'+button(d.enabled?'暂停收取':'恢复收取',d.enabled?'pause':'resume',null,'ghost')+
        button(d.collecting?'正在收取':'立即收取','collect','RefreshCw','outline',d.collecting||!d.enabled)+'</div></div>':
        '<div class="ivWelcome"><div class="ivIcon">'+ic('Inbox')+'</div><div><h2>连接腾讯企业邮箱</h2>'+
        '<p>首次连接会补收收件箱中的历史 PDF，以后每 10 分钟自动收取。邮件和已读状态保持原样。</p></div>'+
        button('配置邮箱','settings','Settings','primary')+'</div>';
      const messages=[d.failure,d.configured&&!d.smtp?'发件服务未验证成功，请检查 SMTP 权限和授权码后重新保存。':'',
        d.skipped?'累计跳过 '+d.skipped+' 项异常附件或超过 40 MB 的邮件，请在原邮箱中核对。':''].filter(Boolean);
      const count=d.count+' 份 · '+size(d.bytes);
      const rows=d.rows.map(r=>'<div class="ivRow"><label><input type="checkbox" data-pdf="'+r.id+'" aria-label="选择 '+esc(r.name)+'">'+
        '<span class="ivDoc">PDF</span><span class="ivNames"><b>'+esc(r.name)+'</b><small>#'+r.id+' · '+esc(r.sender)+'</small></span></label>'+
        '<time>'+time(r.received)+'</time><small>'+size(r.bytes)+'</small>'+link([r.id],false)+'</div>').join('');
      const history=d.deliveries.map(log=>'<div class="ivLog"><div><b>'+esc(log.recipient)+'</b><small>'+time(log.at)+'</small></div>'+
        '<span class="'+(log.status==='unknown'?'ivProblem':'')+'">'+(log.status==='sent'?'已提交':log.status==='sending'?'发送中':'请核对')+
        ' · '+log.sent+'/'+log.count+' 份 · '+log.done+'/'+log.parts+' 封</span></div>'+
        (log.check?.length?'<details class="ivList"><summary>未确认提交的附件（'+log.check.length+'）</summary>'+
          log.check.map(v=>'<small>'+esc(v)+'</small>').join('')+'</details>':'')).join('');
      root.innerHTML=title('发票归档','按收件时间归档 · 北京时间',d.configured?button('邮箱设置','settings','Settings'):'')+
        '<section class="card">'+info+(messages.length?'<div class="ivWarning" role="alert">'+messages.map(esc).join('<br>')+'</div>':'')+'</section>'+
        '<section class="card ivFiles"><div class="ivFilters"><select id="ivMonth" aria-label="按收件月份筛选"><option value="">全部月份</option>'+
        d.months.map(m=>'<option value="'+esc(m.month)+'"'+(month===m.month?' selected':'')+'>'+esc(m.month)+' · '+m.count+' 份</option>').join('')+
        '</select><label class="ivSearch">'+ic('Search')+'<input type="search" maxlength="100" id="ivQuery" placeholder="搜索文件名或发件人" aria-label="搜索发票" value="'+esc(q)+'"></label>'+
        '<span>'+count+'</span></div>'+
        (rows?'<div class="ivToolbar"><div class="ivLine"><label><input type="checkbox" id="ivAll">'+(d.selection?'全选结果':'全选本页')+'</label>'+
          '<span id="ivCount" role="status"></span></div><div class="ivLine" id="ivActions"></div></div>'+
          '<div class="ivRow ivColumns"><span>附件 / 发件人</span><span>收件时间</span><span>大小</span><span>操作</span></div>'+rows+
          (d.count>50?'<div class="ivPager">'+button('上一页','prev',null,'outline',num===1)+'<span>'+num+' / '+Math.ceil(d.count/50)+'</span>'+
            button('下一页','next',null,'outline',num*50>=d.count)+'</div>':''):
          empty(q||month?'没有符合条件的发票':d.configured?'暂未收到 PDF 附件':'连接邮箱后，PDF 附件会出现在这里','FolderOpen'))+'</section>'+
        (history?'<details class="card ivHistory"><summary>最近发送记录</summary>'+history+'<p>已提交表示发件服务器已接收。收件情况请以对方邮箱为准。</p></details>':'');
      totals();
    }
    async function reload(){
      clearTimeout(timer);
      const id=++serial;
      if(!current())return;
      const focus=root.querySelector('#ivQuery')===document.activeElement;
      const start=focus?document.activeElement.selectionStart:null;
      try{
        const result=await request('invoices?'+new URLSearchParams({month,q,page:num}));
        if(!current()||!result||id!==serial)return;
        if(data&&data.revision!==result.revision)chosen.clear();
        data=result;draw();
        if(focus){const f=root.querySelector('#ivQuery');f.focus({preventScroll:true});f.setSelectionRange(start,start)}
        timer=setTimeout(()=>{if(current())poll()},data.collecting||data.sending?3000:60000);
      }catch(e){
        if(!current()||id!==serial)return;
        if(e.status===403){close();root.textContent='无发票归档权限';return}
        root.innerHTML=empty(esc(e.message),'AlertCircle',button('重新加载','refresh','RefreshCw'));
      }
    }
    function poll(){
      if(!current())return;
      if(document.hidden||dialog.open||saving||root.querySelector('#ivQuery')===document.activeElement||root.querySelector('details[open]')){
        timer=setTimeout(poll,4000);return;
      }
      reload();
    }
    function modal(label,body,submit,action,more=''){
      const revision=data.revision;
      pop(label,'<form class="ivForm" autocomplete="off">'+body+'<p class="error" role="alert"></p>'+
        '<div class="ivFoot">'+more+'<div class="grow"></div>'+btn('取消','close','','outline')+
        '<button class="btn primary" type="submit">'+submit+'</button></div></form>');
      const f=dialog.querySelector('.ivForm');
      f.addEventListener('submit',async e=>{
        e.preventDefault();e.stopPropagation();
        if(!current()||saving)return;
        const send=f.querySelector('[type=submit]'),err=f.querySelector('.error');
        err.textContent='';saving=true;send.disabled=true;send.textContent='处理中…';
        try{
          if(revision!==data.revision)throw Error('邮箱配置已变化，请重新打开。');
          await action(f);
        }catch(ex){
          if(f.isConnected){
            err.textContent=ex.message;err.scrollIntoView({block:'nearest'});
            if(submit==='确认发送'){
              send.hidden=true;err.textContent+=' 关闭后可查看最近发送记录。';
              chosen.clear();await reload();
            }
          }
        }finally{saving=false;send.disabled=false;send.textContent=submit}
      });
      return f;
    }
    async function changed(action,fields,message){
      const r=await post(action,fields);
      if(!r||!current())return;
      close();chosen.clear();await reload();notify(message);
    }
    function settings(){
      const f=modal('邮箱设置','<label>腾讯企业邮箱<input type="email" required name="email" maxlength="254" value="'+esc(data.email)+'" placeholder="请输入完整邮箱地址" autocomplete="off"></label>'+
        '<label>客户端专用授权码<input required type="password" name="secret" autocomplete="new-password" maxlength="256" placeholder="'+
        (data.configured?'已加密保存，更新时重新填写':'在腾讯企业邮箱网页端生成')+'"></label>'+
        '<p>请在邮箱网页版的「设置 → 邮箱绑定」中获取授权码，并确认已开启 IMAP 和 SMTP。保存时会验证收发连接，不发送邮件。</p>'+
        '<div class="ivHint">将收取收件箱内所有 PDF，包括没有“发票”字样的附件。原件按内容去重，不读取票面。更换邮箱会保留以前的归档。</div>',
        '验证并启用',async form=>{
          const secret=form.elements.secret.value;form.elements.secret.value='';
          await changed('save',{email:form.elements.email.value.trim(),secret},'邮箱配置已保存');
        },data.configured?button('解除绑定','remove',null,'ghost ivProblem'):'');
      f.querySelector('[data-invoice=remove]')?.addEventListener('click',()=>{if(!saving)modal('解除邮箱绑定',
        '<p>将停止收取，移除已保存的授权码。已归档的 PDF 和发送记录仍然保留。</p>',
        '确认解除',()=>changed('remove',{confirmed:true},'已解除绑定'))});
    }
    function mail(){
      const ids=[...chosen.keys()];
      modal('批量发送',field+'<p>从 '+esc(data.email)+' 发送 '+ids.length+' 份 PDF 原件。每封最多 30 份、合计 12 MB，超过后自动分封。</p>',
        '核对邮件',async f=>{
          const r=await post('prepare',{ids,to:f.elements.recipient.value.trim()});
          if(!r||!current())return;
          const names=r.parts.map((files,i)=>'<details '+(!i?'open':'')+'><summary>第 '+(i+1)+' 封 · '+files.length+' 份</summary>'+
            files.map(name=>'<small>'+esc(name)+'</small>').join('')+'</details>').join('');
          modal('确认发送发票','<div class="ivHint">收件人<strong>'+esc(r.to)+'</strong>发件人　'+esc(r.from)+'</div>'+
            '<b>'+ids.length+' 份 PDF · '+size(r.bytes)+' · '+r.parts.length+' 封邮件</b><div class="ivList">'+names+'</div>'+
            '<p>仅发送上述 PDF，不附带原邮件正文。请核对收件人，发送后无法撤回。</p>',
            '确认发送',async()=>{
              const result=await post('send',{ticket:r.ticket,to:r.to,confirmed:true});
              if(!result||!current())return;
              chosen.clear();close();await reload();
              notify('已提交 '+result.parts+' 封邮件，共 '+result.sent+' 份 PDF');
            });
        });
    }
    root.addEventListener('change',e=>{
      const el=e.target;
      if(el.id==='ivMonth'){month=el.value;chosen.clear();num=1;reload();return}
      if(el.id==='ivAll'){
        if(!el.checked)chosen.clear();
        else for(const row of data.selection||data.rows)mark(row.id,true,row.bytes);
      }else if(el.dataset.pdf){
        const r=data.rows.find(r=>r.id===+el.dataset.pdf);
        mark(r.id,el.checked,r.bytes);
      }else return;
      if(chosen.size>data.limit){chosen=new Map([...chosen].slice(0,data.limit));notify('一次最多选择 '+data.limit+' 份')}
      totals();
    });
    root.addEventListener('input',e=>{
      if(e.target.id!=='ivQuery')return;
      q=e.target.value;chosen.clear();totals();num=1;serial++;clearTimeout(timer);timer=setTimeout(reload,300);
    });
    root.addEventListener('click',async e=>{
      const id=e.target.closest('[data-invoice]')?.dataset.invoice;
      if(saving||!id)return;
      if(id==='settings')return settings();
      if(id==='mail')return mail();
      if(id==='prev'||id==='next')num+=id==='prev'?-1:1;
      if(['pause','resume','collect'].includes(id)){
        saving=true;
        try{await post(id)}catch(ex){notify(ex.message)}finally{saving=false}
      }
      await reload();
    });
    reload();
  }
  return {mount,view};
})();
