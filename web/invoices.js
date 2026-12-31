// The inbox stays out of the shared station state, search and assistant context.
const invoicePage=(()=>{
  const view=()=>'<div id="invoiceDesk" aria-label="发票归档"><p role="status">正在读取发票…</p></div>';
  const size=n=>n>=1048576?(n/1048576).toFixed(1)+' MB':n>=1024?Math.ceil(n/1024)+' KB':n+' B';
  const time=v=>esc(v?.slice(0,16).replace('T',' '));
  const button=(label,id,icon,style='outline',disabled=false)=>'<button type="button" class="btn '+style+'" data-invoice="'+id+'"'+
    (disabled?' disabled':'')+'>'+(icon?ic(icon):'')+label+'</button>';
  const a=(ids,zip)=>'/api/invoices/download?ids='+ids.join(',')+(zip?'&amp;zip=1':'');
  const link=(ids,zip)=>'<a class="btn outline" href="'+a(ids,zip)+'" download aria-label="'+(zip?'打包下载':'下载原件')+'">'+ic('Download')+
    (zip?'打包下载':'<span>下载</span>')+'</a>';
  const field='<label>收件邮箱<input type="email" name="recipient" inputmode="email" autocomplete="off" required maxlength="254" placeholder="填写一个收件地址"></label>';
  function amountSummary(rows){
    const bills=rows.filter(r=>r.kind==='invoice');
    if(!bills.length)return '';
    // Accumulate integer fen. A batch of valid invoices can exceed Number.MAX_SAFE_INTEGER.
    let fen=0n,missing=0;
    for(const bill of bills){
      const match=/^(-?)(\d{1,12})(?:\.(\d{1,2}))?$/.exec(bill.amount);
      if(!match){missing++;continue}
      const cents=BigInt(match[2]+(match[3]||'').padEnd(2,'0'));
      fen+=match[1]?-cents:cents;
    }
    const absolute=fen<0n?-fen:fen;
    const money=(fen<0n?'-¥':'¥')+(absolute/100n).toLocaleString('zh-CN')+'.'+String(absolute%100n).padStart(2,'0');
    return (bills.length<rows.length?'<span>其中 '+bills.length+' 份发票</span>':'')+
      (missing<bills.length?'<strong class="ivAmount">'+(missing?'已知小计':'合计')+' '+money+'</strong>':'')+
      (missing?'<span class="ivMissing">'+missing+' 份金额待核对</span>':'');
  }
  function mount(){
    const root=$('#invoiceDesk'),who=me.id;
    const current=()=>root.isConnected&&S?.invoiceAccess&&me?.id===who;
    const stages={all:'全部',new:'待识别',get:'待取票',apply:'待开票',pending:'待回票',review:'待核对',done:'已归档',misc:'其他资料'};
    let chosen=new Map(),month='',q='',kind='invoice',delivery='all',state='all',risk='all',decision='all',verification='all',num=1,data,timer,serial=0;
    const post=(action,values={})=>request('invoices',{asUser:who,revision:data.revision,action,...values});
    const mark=(row,on)=>on?chosen.set(row.id,row):chosen.delete(row.id);
    function totals(){
      const ids=[...chosen.keys()],rows=[...chosen.values()];
      root.querySelectorAll('[data-pdf]').forEach(box=>{box.checked=chosen.has(+box.dataset.pdf)});
      const pick=root.querySelector('#ivAll');
      if(!pick)return;
      const set=data.selection||data.rows;
      const n=set.filter(i=>chosen.has(i.id)).length;
      pick.checked=!!set.length&&n===set.length;
      pick.indeterminate=n>0&&n<set.length;
      root.querySelector('#ivCount').innerHTML=ids.length?
        '<span>已选 '+ids.length+' 份 · '+size(rows.reduce((s,i)=>s+i.bytes,0))+'</span>'+amountSummary(rows):'未选择';
      root.querySelector('#ivActions').innerHTML=(ids.length?link(ids,true):button('打包下载','zip','Download','outline',true))+
        (kind==='other'?button('删除所选','delete-selected',null,'outline ivDelete',!ids.length):button(data.sending?'发送中…':'批量发送','mail','Send','primary',
          !ids.length||!data.configured||data.sending||rows.some(r=>r.kind!=='invoice')));
    }
    function external(r,label='打开链接'){
      try{
        const url=new URL(r.href);
        if(!['https:','http:'].includes(url.protocol)||url.username||url.password)return '';
        return '<a class="btn outline ivExternal" href="'+esc(url.href)+'" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">'+label+'</a>';
      }catch{return ''}
    }
    const risks={all:'全部税务风险',block:'建议拦截',high:'高风险',explain:'待核实',normal:'未见异常',waiting:'审核中'};
    const decisions={all:'全部确认状态',pending:'未确认',approved:'确认可报销',hold:'待补材料',excluded:'不予报销'};
    const statusFilters={all:'全部审核状态',eligible:'可报销',attention:'待人工复核',manual:'已人工调整',approved:'已确认可报销',hold:'待补材料',excluded:'不予报销'};
    const classifications={approved:'未见异常 · 可报销',explain:'待核实',high:'高风险',block:'建议拦截',hold:'待补材料',excluded:'不予报销'};
    const badge=r=>'<span class="ivRisk '+r+'">'+risks[r]+'</span>';
    const verdicts={all:'全部查验状态',normal:'查验正常',red:'已红冲',void:'已作废',mismatch:'信息不一致',absent:'查无此票',
      failed:'查验失败',incomplete:'待补票面',pending:'待查验',running:'查验中'};
    function checkBar(v){
      if(!v)return '';
      const options=Object.entries(verdicts).map(([k,label])=>'<option value="'+k+'"'+(k===verification?' selected':'')+'>'+
        label+' · '+(v.counts[k]||0)+'</option>').join('');
      const usage=v.limit?'本站本月已用 '+v.used.toLocaleString('zh-CN')+' / '+v.limit.toLocaleString('zh-CN')+' 次':'';
      return '<div class="ivAuditBar ivVerifyBar"><b>柠檬云查验</b><select id="ivVerification" aria-label="发票查验状态">'+options+
        '</select><small>'+(usage?usage+' · ':'')+'仅用免费额度</small>'+(v.pause?'<span class="ivProblem" role="status">'+esc(v.pause)+'</span>':
          v.running?'<span role="status">正在查验…</span>':'')+'</div>';
    }
    function checkBadge(v){
      const color=v.state==='normal'?'normal':['red','void','mismatch'].includes(v.state)?'block':
        ['pending','running'].includes(v.state)?'waiting':'explain';
      return '<span class="ivRisk '+color+'">'+verdicts[v.state]+'</span>';
    }
    async function checkDialog(r){
      saving=true;
      try{
        const result=await post('checkHistory',{id:r.id});
        if(!current()||!result)return;
        const v=r.verification,b=data.verification;
        const history=result.history.map(x=>'<div>'+checkBadge(x)+' <small>'+time(x.at)+(x.current?'':' · 修改票面前')+'</small>'+esc(x.note)+'</div>').join('');
        const info='<div class="ivAuditHead">'+esc(r.filename)+'</div><div class="ivAuditEvidence">'+checkBadge(v)+
          (v.at?'<small>'+time(v.at)+'</small>':'')+'<p>'+esc(v.note)+'</p>'+
          (b.pause?'<p class="ivProblem">'+esc(b.pause)+'</p>':v.next?'<p>计划复查　'+time(v.next)+'</p>':'')+'</div>'+
          '<p>只将 20 位票号、开票日期和价税合计提交至柠檬云。查验结果反映当时的发票状态，报销合规分类另行保留。</p>'+
          (history?'<details class="ivTrail"><summary>最近查验记录 · '+result.history.length+' 次</summary>'+history+'</details>':'')+
          '<small>仅用免费额度。本站按请求计数，包含失败和重试。'+(b.expires?'授权到期日 '+esc(b.expires)+'。':'')+'</small>';
        if(b.pause||['running','incomplete'].includes(v.state)){
          pop('发票查验','<div class="ivForm">'+info+'<div class="ivFoot">'+btn('关闭','close','','outline')+'</div></div>');return;
        }
        modal('发票查验',info,v.at?'重新查验':'立即查验',async()=>{
          await post('checkNow',{id:r.id,rev:r.rev,version:v.version});close();await reload();notify('已加入查验队列');
        });
      }catch(e){notify(e.message)}finally{saving=false}
    }
    function auditBar(d){
      if(kind!=='invoice')return '';
      const options=(items,counts,now)=>Object.entries(items).filter(([k])=>k!=='waiting'||counts?.waiting||now===k)
        .map(([k,v])=>'<option value="'+k+'"'+(now===k?' selected':'')+'>'+v+' · '+(counts?.[k]||0)+'</option>').join('');
      return '<div class="ivAuditBar"><b>报销合规审核</b><select id="ivRisk" aria-label="风险等级">'+
        options(risks,d.riskCounts,risk)+'</select><select id="ivDecision" aria-label="人工确认状态">'+
        options(statusFilters,d.decisionCounts,decision)+'</select>'+
        (d.auditing?'<small role="status">正在自动审核…</small>':d.auditError||d.riskCounts?.waiting||d.retryable?
          button('重试审核','retryAudit',null,'outline'):'')+'</div>';
    }
    function auditRow(r){
      const a=r.audit;
      if(!a)return '';
      const v=r.verification,problem=v&&!['normal','pending','running'].includes(v.state);
      const check=v?'<button type="button" class="ivCheckResult" data-invoice="check-'+r.id+'" aria-label="查看查验详情 · '+verdicts[v.state]+'">'+
        checkBadge(v)+'<span aria-hidden="true">›</span></button>':'';
      const status=a.state!=='pending'?decisions[a.state]:problem?'待复核':a.risk==='normal'?'可正常报销':a.risk==='waiting'?'':'待人工复核';
      const summary=a.manual?'人工调整 · '+time(a.at):a.risk==='normal'&&a.tips.length?'税务提示 · '+esc(a.tips[0]):
        esc(a.reasons[0])+(a.reasons.length>1?' <b>另 '+(a.reasons.length-1)+' 项</b>':'');
      return '<div class="ivAuditRow">'+check+badge(a.risk)+'<span class="ivVerdict '+a.state+'">'+status+'</span>'+
        '<span class="ivReason">'+summary+'</span>'+button('调整分类','audit-'+r.id,null,'outline',a.risk==='waiting')+'</div>'+
        (problem?'<small class="ivCheckReason">'+esc(v.note)+'</small>':'');
    }
    function auditChoices(audit){
      const selected=audit.manual?(audit.state==='pending'?audit.risk:audit.state):'';
      const options={...classifications};
      if(audit.manual)options.pending='恢复自动判断 · '+risks[audit.autoRisk];
      return '<fieldset class="ivChoices"><legend>报销合规分类</legend>'+
        Object.entries(options).map(([key,label])=>'<label><input type="radio" name="decision" value="'+key+'" required'+
          (key===selected?' checked':'')+'><span>'+label+'</span></label>').join('')+'</fieldset>'+
        '<p>以人工分类为准，自动重审不会覆盖。保存后不会发送邮件或入账。</p>';
    }
    async function auditDialog(r){
      const audit=r.audit,base={id:r.id,auditRevision:audit.revision};
      saving=true;
      try{
        const h=await post('auditHistory',base);
        if(!current()||!h)return;
        const file=(id,label)=>'<a class="ivAuditLink" download href="'+a([id],false)+'">'+esc(label)+'</a>';
        const history=h.rows.length?'<details class="ivTrail"><summary>人工记录 · 最近 '+h.rows.length+' 次</summary>'+
          h.rows.map(x=>'<div><b>'+(x.decision==='pending'?'恢复自动判断':classifications[x.decision])+'</b><small>'+
            time(x.at)+' · '+esc(x.actor===who?(me.name||'本人'):'审核人 #'+x.actor)+'</small>'+
            (x.note?'<p>'+esc(x.note)+'</p>':'')+'<small>当时自动判断 · '+risks[x.risk]+'　'+
            esc(x.reasons.join(' '))+'</small></div>').join('')+'</details>':'';
        const helper=h.scenes.length?'<details class="ivAdvice"><summary>AI 辅助核对税务材料</summary>'+
          '<p>仅向 DeepSeek 发送所选场景、费用类型标签、风险等级及有无相近票据。建议供参考，不改变审核记录。</p>'+
          '<div class="ivLine"><select name="scene" aria-label="实际用途场景">'+h.scenes.map(s=>'<option>'+esc(s)+'</option>').join('')+
          '</select>'+button('获取建议','askAudit',null,'outline')+'</div><p role="status"></p></details>':'';
        const automatic=badge(audit.autoRisk)+'<small>自动判断 · '+time(audit.checked)+'</small>';
        const form=modal('税务风险审核','<div class="ivAuditHead">'+file(r.id,r.filename)+'<p>档案 #'+r.id+
          ' · 开票日 '+esc(r.issued||'待核对')+' · '+(r.amount?'¥'+esc(r.amount):'金额待核对')+'</p></div>'+
          auditChoices(audit)+
          '<details class="ivAuditEvidence"'+(audit.manual?'':' open')+'><summary>'+
          (audit.manual?'查看自动判断 · 仅供参考</summary>'+automatic:automatic+'</summary>')+
          '<ul>'+audit.autoReasons.map(v=>'<li>'+esc(v)+'</li>').join('')+'</ul>'+
          (audit.tips.length?'<div class="ivTaxTips"><b>税务与留档提示</b><p>'+audit.tips.map(esc).join('</p><p>')+'</p></div>':'')+
          (audit.peers.length?'<p>相近原票　'+audit.peers.map(i=>file(i,'下载 #'+i)).join('　')+'</p>':'')+
          (h.trip?.length?'<details><summary>相近开票日的差旅票据</summary><p>请按实际行程核对，开票日期可能晚于出行。</p>'+
           h.trip.map(t=>'<div>'+file(t.id,t.issued+' · '+t.category+' · ¥'+t.amount)+'</div>').join('')+'</details>':'')+
          '<p>仅核对票面和归档数据。未联网验真，无法确认实际付款、红冲状态或账外报销。</p></details>'+
          history+helper,'保存分类',async f=>{
            const decision=f.elements.decision.value;
            await changed('auditDecision',{...base,decision,confirmed:true},decision==='pending'?'已恢复自动判断':'已保存人工分类');
          });
        const submit=form.querySelector('[type=submit]');
        submit.disabled=true;
        form.querySelector('.ivChoices').onchange=()=>{submit.disabled=saving};
        const ask=form.querySelector('[data-invoice=askAudit]');
        if(ask)ask.onclick=async()=>{
          const msg=form.querySelector('.ivAdvice [role=status]');
          ask.disabled=true;msg.textContent='正在整理核对建议…';
          try{
            const result=await post('auditAdvice',{...base,scene:form.elements.scene.value,consent:true});
            if(current()&&form.isConnected)msg.textContent=result.advice;
          }catch(e){msg.textContent=e.message}finally{ask.disabled=false}
        };
      }catch(e){notify(e.message);await reload()}finally{saving=false}
    }
    function auditWarnings(r){
      if(!r.warnings?.length)return '';
      return '<div class="ivAuditWarn"><details'+(r.attention?' open':'')+'><summary>税务审核提醒 · '+r.warnings.length+' 项</summary>'+
        '<div class="ivList">'+r.warnings.map(w=>'<p><b>#'+w.id+' · '+(w.verification?verdicts[w.verification]:
          risks[w.risk]+' · '+(w.state==='pending'?'待复核':decisions[w.state]))+'</b> '+
          esc(w.filename)+'<br>'+esc(w.reason)+'</p>').join('')+'</div></details>'+
        (r.attention?'<label class="ivOpt"><input required type="checkbox" name="riskAck">我已核对以上风险，仍需转发原票</label>':'')+'</div>';
    }

    function sourceDetail(r){
      if(r.detail==='取票网站返回 HTTP 511。')return '取票网站要求网络认证（HTTP 511），请打开原站核对。';
      return r.detail||'正在等待本地识别。';
    }
    function row(r){
      const label=({pdf:'PDF',image:'图片',link:'链接',remote:'外图'})[r.type]||
        (r.name.includes('.')?r.name.split('.').pop().toUpperCase().slice(0,4):'文件');
      const isBill=r.kind==='invoice';
      const incomplete=isBill&&(!r.category||!r.issued||!r.amount||!r.number);
      const warn=incomplete||r.rule.includes('待核对');
      const tag=warn?'待核对':isBill?(kind==='all'?'电子发票':''):r.rule;
      const control=r.type==='pdf'?button('核对','edit-'+r.id,null,'ghost',r.rule==='待分类'):
        ['image','remote'].includes(r.type)?button(r.type==='remote'?'保存预览':'预览','view-'+r.id,null,'ghost'):'';
      const mark=isBill?(r.sentAt?'<span class="ivDeliveryMark sent" title="最近发送 '+time(r.sentAt)+'">已发送</span>':
        '<span class="ivDeliveryMark'+(r.needsCheck?' review':'')+'">'+(r.inFlight?'发送中':r.needsCheck?'未发送 · 待核对':'未发送')+'</span>'):'';
      const detail=mark+(r.sentAt?time(r.sentAt)+' · ':'')+(tag?'<em class="'+(warn?'ivCheck':'')+'">'+esc(tag)+'</em>':'')+esc(r.sender)+(r.subject?' · '+esc(r.subject):'');
      const stage=r.stage||'new';
      const source=!isBill&&kind==='other'?'<div class="ivSource"><span class="ivFlag '+(stage==='review'?'':'on')+'">'+stages[stage]+'</span>'+
        '<small>'+esc(sourceDetail(r))+(r.site?' · '+esc(r.site):'')+'</small>'+
        (r.type==='image'&&r.sourceUrl&&stage!=='done'?external({href:r.sourceUrl},'扫码链接'):'')+
        (r.resultId?'<a class="btn outline" download href="'+a([r.resultId],false)+'">发票原件</a>':
          stage!=='misc'&&stage!=='new'?button('办理','source-'+r.id,null,'outline'):'')+'</div>':'';
      return '<div class="ivRow" data-type="'+r.type+'"><label><input type="checkbox" data-pdf="'+r.id+'" aria-label="选择 '+esc(r.filename)+'">'+
        '<span class="ivDoc'+(isBill?'':' ivOther')+'">'+esc(label)+'</span><span class="ivNames"><b title="'+esc(r.filename)+'">'+esc(r.filename)+
        '</b><small>'+detail+'</small></span></label><time>'+time(r.received)+'</time><small>'+size(r.bytes)+'</small>'+
        '<div class="ivControls">'+control+(r.href?external(r):link([r.id],false))+
        (kind==='other'&&r.kind==='other'?button('删除','delete-row-'+r.id,null,'ghost ivDelete',r.rule==='待分类'):'')+'</div>'+source+auditRow(r)+'</div>';
    }
    function draw(){
      const d=data,sub=d.collecting?'正在收取':d.enabled?'自动收取中':d.configured?'已暂停':'待配置';
      const info=d.configured?'<div class="ivStatus">'+
        '<div class="ivIcon">'+ic('Inbox')+'</div><div class="ivMeta"><div class="ivLine"><strong>'+esc(d.email)+'</strong><small class="ivFlag '+(d.enabled?'on':'')+'">'+sub+'</small></div>'+
        '<p>'+(d.checked?'上次检查 '+time(d.checked)+' · '+esc(d.note||''):'只收取尚未处理的邮件。')+'</p></div>'+
        '<div class="ivLine">'+button(d.enabled?'暂停收取':'恢复收取',d.enabled?'pause':'resume',null,'ghost')+
        button(d.collecting?'正在收取':'立即收取','collect','RefreshCw','outline',d.collecting||!d.enabled)+'</div></div>':
        '<div class="ivWelcome"><div class="ivIcon">'+ic('Inbox')+'</div><div><h2>连接腾讯企业邮箱</h2>'+
        '<p>每封邮件优先收取发票 PDF，没有发票 PDF 时保存其他附件、链接和图片。每 10 分钟增量收取，已处理的邮件不会重复收取。邮件和已读状态保持原样。</p></div>'+
        button('配置邮箱','settings','Settings','primary')+'</div>';
      const messages=[d.failure,d.sourceError,d.auditError,d.configured&&!d.smtp?'发件服务未验证成功，请检查 SMTP 权限和授权码后重新保存。':'',
        d.skipped?'累计有 '+d.skipped+' 项内容未能解析，请在原邮箱中核对。已处理邮件不会重复收取。':''].filter(Boolean);
      const count=d.count+' 份 · '+size(d.bytes);
      const rows=d.rows.map(row).join('');
      const tabs=[['invoice','电子发票'],['other','非电子发票'],['all','全部文件']].map(([key,label])=>
        '<button type="button" data-invoice="tab-'+key+'" aria-pressed="'+(key===kind)+'">'+label+' <span>'+d.counts[key]+'</span></button>').join('');
      const deliveryTabs=kind==='invoice'?'<div class="ivDelivery"><div role="group" aria-label="发送状态">'+
        [['all','全部'],['sent','已发送'],['unsent','未发送']].map(([v,label])=>
          '<button type="button" data-invoice="delivery-'+v+'" aria-pressed="'+(delivery===v)+'">'+label+
          ' <b>'+d.deliveryCounts[v]+'</b></button>').join('')+'</div>'+
          (month||q?button('清除月份和搜索','clear-query',null,'ghost'):'')+'</div>':'';
      const sourceTabs=kind==='other'?'<div class="ivOriginTools"><div role="group" aria-label="办理进度">'+
        Object.entries(stages).filter(([k])=>k==='all'||d.states[k]||k===state).map(([k,label])=>
          '<button type="button" data-invoice="state-'+k+'" aria-pressed="'+(state===k)+'">'+label+
          ' <b>'+(k==='all'?d.counts.other:d.states[k]||0)+'</b></button>').join('')+'</div>'+
        button('自动取票','preferences','Settings','outline')+'</div>':'';
      const hint=kind==='invoice'?'可直接调整报销合规分类，人工分类优先。'+(d.verification?'点查验状态可查看时间和复查记录。':'')+'已发送仅指发件服务器已接收。':
        kind==='other'?(d.processing?'正在识别和处理取票入口…':'二维码在本地识别。可在「自动取票」核对抬头、授权网站。删除来源不会删除已归档的发票。'):
        '全选可打包下载两类文件及链接文本。批量发送只支持电子发票。';
      const history=d.deliveries.map(log=>'<div class="ivLog"><div><b>'+esc(log.recipient)+'</b><small>'+time(log.at)+'</small></div>'+
        '<span class="'+(log.status==='unknown'?'ivProblem':'')+'">'+(log.status==='sent'?'已提交':log.status==='sending'?'发送中':'请核对')+
        ' · '+log.sent+'/'+log.count+' 份 · '+log.done+'/'+log.parts+' 封</span></div>'+
        (log.check?.length?'<details class="ivList"><summary>未确认提交的附件（'+log.check.length+'）</summary>'+
          log.check.map(v=>'<small>'+esc(v)+'</small>').join('')+'</details>':'')).join('');
      const tools='<div class="ivLine ivTools">'+button('上传发票','upload','FileUp','primary')+
        (d.configured?button('邮箱设置','settings','Settings'):'')+'</div>';
      root.innerHTML=title('发票归档','收件或上传时间 · 北京时间',tools)+
        '<section class="card">'+info+(messages.length?'<div class="ivWarning" role="alert">'+messages.map(esc).join('<br>')+'</div>':'')+'</section>'+
        '<section class="card ivFiles'+(kind==='other'?' ivOtherFiles':'')+'"><div class="ivTabs" role="group" aria-label="文件分类">'+tabs+'</div>'+
        (kind==='invoice'?'<div class="ivAuditTools">'+deliveryTabs+auditBar(d)+checkBar(d.verification)+'</div>':sourceTabs)+'<p class="ivNote">'+hint+'</p><div class="ivFilters"><select id="ivMonth" aria-label="按收件或上传月份筛选"><option value="">全部月份</option>'+
        d.months.map(m=>'<option value="'+esc(m.month)+'"'+(month===m.month?' selected':'')+'>'+esc(m.month)+' · '+m.count+' 份</option>').join('')+
        '</select><label class="ivSearch">'+ic('Search')+'<input type="search" maxlength="100" id="ivQuery" placeholder="搜索文件名、来源或邮件主题" aria-label="搜索发票" value="'+esc(q)+'"></label>'+
        '<span>'+count+'</span></div>'+
        (rows?'<div class="ivToolbar"><div class="ivLine"><label><input type="checkbox" id="ivAll">'+(d.selection?'全选结果':'全选本页')+'</label>'+
          '<span id="ivCount" role="status" aria-atomic="true"></span></div><div class="ivLine" id="ivActions"></div></div>'+
          '<div class="ivRow ivColumns"><span>文件 / 来源</span><span>收件或上传时间</span><span>大小</span><span>操作</span></div>'+rows+
          (d.count>50?'<div class="ivPager">'+button('上一页','prev',null,'outline',num===1)+'<span>'+num+' / '+Math.ceil(d.count/50)+'</span>'+
            button('下一页','next',null,'outline',num*50>=d.count)+'</div>':''):
          empty(q||month||risk!=='all'||decision!=='all'||kind==='other'&&state!=='all'?'没有符合条件的文件':delivery==='sent'?'暂无已发送的电子发票':delivery==='unsent'?'暂无未发送的电子发票':d.configured?'本分类暂无文件':'可上传发票，也可以连接邮箱自动收取','FolderOpen'))+'</section>'+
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
        const result=await request('invoices?'+new URLSearchParams({kind,delivery,risk,decision,verification,state:kind==='other'?state:'all',month,q,page:num}));
        if(!current()||!result||id!==serial)return;
        if(num>1&&(num-1)*50>=result.count){num=Math.max(1,Math.ceil(result.count/50));return reload()}
        if(month&&!result.months.some(m=>m.month===month)){month='';num=1;chosen.clear();return reload()}
        if(data&&(data.revision!==result.revision||data.delivery!==result.delivery||data.state!==result.state))chosen.clear();
        if(chosen.size){
          const available=new Map((result.selection||result.rows).map(r=>[r.id,r]));
          for(const key of chosen.keys()){
            if(available.has(key))chosen.set(key,available.get(key));
            else if(result.selection)chosen.delete(key);
          }
        }
        data=result;draw();
        if(focus){const f=root.querySelector('#ivQuery');f.focus({preventScroll:true});f.setSelectionRange(start,start)}
        timer=setTimeout(()=>{if(current())poll()},data.collecting||data.sending||data.processing||data.auditing||data.verification?.running?2500:60000);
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
            if(submit==='确认申请开票'){send.hidden=true;err.textContent+=' 请在原网站核对结果，勿重复申请。';await reload()}
            if(submit==='确认发送'){
              send.hidden=true;err.textContent+=' 关闭后可查看最近发送记录。';
              chosen.clear();await reload();
            }
          }
        }finally{saving=false;send.disabled=false;send.textContent=submit}
      });
      return f;
    }
    async function changed(action,fields,message,nextKind){
      const r=await post(action,fields);
      if(!r||!current())return;
      if(nextKind){kind=nextKind;delivery=state=risk=decision='all'}
      // Refresh the selection against the full filtered result after edits or risk changes.
      if(!data.selection||nextKind||!(action==='auditDecision'||action==='edit'&&fields.kind==='invoice'))chosen.clear();
      close();await reload();notify(message);
    }
    const hex=bytes=>Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
    function fileError(e){
      const causes={
        NotFoundError:'原文件已移动或删除，请重新选择文件。',
        NotReadableError:'浏览器读不到文件，文件可能已被修改、尚未下载完成或已失去读取权限。请保存到本机后重新选择。',
        SecurityError:'浏览器阻止读取该文件，请检查文件访问权限。',
        NotAllowedError:'没有读取文件的权限，请重新授权后选择文件。',
        AbortError:'读取文件时被中断，请重新选择文件。'
      };
      return Error((causes[e.name]||'浏览器未能读取 PDF，请先保存到本机再重新选择。')+'（'+(e.name||'FileReader')+'）');
    }
    async function transfer(payload,attempt,query=false){
      const path='/api/invoices/upload'+(query?'/status':'');
      const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),query?6000:90000);
      const statusText={401:'登录已过期，请重新登录。',403:'当前账号没有发票归档权限。',409:'登录状态或归档记录已变化，请刷新页面。',
        413:'文件超过服务器接收上限。',429:'短时间内请求过多，请稍后重试。',500:'服务器内部处理出错。',
        502:'网关没有收到归档服务的有效响应。',503:'归档服务暂时不可用。',504:'等待归档服务器响应超时。',507:'服务器可用空间不足。'};
      let res;
      try{
        res=await fetch(path,{method:'POST',signal:controller.signal,body:query?JSON.stringify(payload):payload,
          headers:{'X-Soluna':'1',...(query?{'Content-Type':'application/json'}:{'X-Invoice-Attempt':attempt})}});
        const body=await res.json().catch(()=>null);
        if(!res.ok){
          const reason=typeof body?.error==='string'?body.error:statusText[res.status]||'服务器拒绝了此次请求。';
          throw Object.assign(Error(reason+'（HTTP '+res.status+'）'),{status:res.status});
        }
        if(!(body?.row&&typeof body.duplicate==='boolean')&&!(query&&(body?.processing===true||body?.found===false))){
          throw Error('服务器返回的上传回执格式错误（HTTP '+res.status+'）。');
        }
        return body;
      }catch(e){
        if(e.status)throw e;
        if(controller.signal.aborted)throw Error(query?'查询归档超时。':'上传超过 90 秒，浏览器已中止请求。');
        if(res)throw e;
        if(navigator.onLine===false)throw Error('当前设备已离线，请恢复网络后重试。');
        const detail=/^(Failed to fetch|Load failed|Network request failed|NetworkError when attempting to fetch resource\.?)$/i.test(e.message)?e.message:e.name;
        throw Error('浏览器与归档服务器通信失败（'+(detail||'网络错误')+'），请检查网络连接。');
      }finally{clearTimeout(timeout)}
    }
    async function uploadFile(file){
      const attempt=hex(crypto.getRandomValues(new Uint8Array(16)));
      const number=file.name.match(/(?:^|\D)(\d{20})(?!\d)/)?.[1];
      let sha,submitted=false;
      try{
        if(!/\.pdf$/i.test(file.name))throw Error('文件格式不支持，请选择扩展名为 .pdf 的文件。');
        if(!file.size)throw Error('文件大小为 0 字节，请重新下载 PDF 原件。');
        if(file.size>25*1024**2)throw Error('文件大小为 '+size(file.size)+'，超过单份 25 MB 的上限。');
        let bytes;
        try{
          bytes=typeof file.arrayBuffer==='function'?await file.arrayBuffer():await new Response(file).arrayBuffer();
        }catch(e){throw fileError(e)}
        if(bytes.byteLength!==file.size)throw Error('读取到的文件大小发生变化，请重新选择 PDF 原件。');
        if(crypto.subtle){
          try{sha=hex(await crypto.subtle.digest('SHA-256',bytes))}catch{}
        }
        const body=new FormData();
        body.append('data',JSON.stringify({asUser:who}));
        // Use the bytes we actually read, even if a temporary source changes.
        body.append('files',new Blob([bytes],{type:'application/pdf'}),file.name);
        submitted=true;
        return await transfer(body,attempt);
      }catch(e){
        let reason=e.message, hint;
        if(current()&&![401,403].includes(e.status)&&(submitted||number)){
          try{
            for(let i=0;i<7;i++){
              const receipt=await transfer({attempt,sha,number,asUser:who},attempt,true);
              if(receipt.row)return {...receipt,recovered:true};
              if(!receipt.processing){
                hint=receipt.hint;
                if(receipt.error)reason=receipt.error+'（HTTP '+receipt.status+'）';
                else if(submitted&&sha&&!hint)reason+=' 归档中未找到相同文件。';
                break;
              }
              if(i===6){reason+=' 服务器仍在处理，请稍后重试以核对结果。';break}
              await new Promise(resolve=>setTimeout(resolve,350*(i+1)));
            }
          }catch(checkError){reason+=' 查库失败，'+checkError.message}
        }
        return {error:reason,hint,trace:submitted?attempt.slice(0,12):'',status:e.status};
      }
    }
    function uploadResults(results){
      const rows=results.filter(r=>r.row),bills=new Map();
      for(const {row} of rows)if(row.kind==='invoice')bills.set(row.id,row);
      const added=rows.filter(r=>!r.duplicate).length;
      const summary='新增 '+added+' 份 · 重复 '+(rows.length-added)+' 份 · 失败 '+(results.length-rows.length)+' 份';
      const order=results.map((_,index)=>index).sort((a,b)=>Number(!!results[a].row)-Number(!!results[b].row));
      const items=order.map(index=>{
        const {file,row,duplicate,error,trace,hint,match,recovered}=results[index];
        const origin='<small>'+esc(file)+'</small>';
        if(!row)return '<div>'+origin+'<b class="ivProblem">上传失败　'+esc(error)+'</b>'+
          (hint?'<small>文件名中的票号已于 '+time(hint.received)+' 归档，可下载已有发票核对。</small>'+link([hint.id],false):'')+
          (trace?'<small>请求编号　'+esc(trace)+'</small>':'')+'</div>';
        const detail=match==='invoice'?'20 位发票号码、开票日期和价税合计相同':'PDF 内容完全相同';
        const bill=row.kind==='invoice',review=!bill||!row.category||!row.issued||!row.amount||!row.number;
        return '<div>'+origin+'<b>'+esc(row.filename)+'</b>'+
          (duplicate?'<small>'+detail+'，已有文件归档于 '+time(row.received)+'，保留原记录。</small>':'')+
          (recovered?'<small>已自动查库核实</small>':'')+
          '<div class="ivLine"><span class="'+(review?'ivCheck':'')+'">'+
          (duplicate?'重复 · ':'新增 · ')+(bill?'电子发票':'非电子发票')+(bill&&review?' · 待核对':'')+'</span>'+
          '<button type="button" class="btn ghost" data-review="'+index+'">核对</button>'+link([row.id],false)+'</div></div>';
      }).join('');
      pop('上传结果','<div class="ivForm ivResults"><strong role="status">'+summary+'</strong>'+
        (rows.some(r=>r.row.kind==='other')?'<p>未识别为电子发票的 PDF 已放入「非电子发票」，可点「核对」修正。</p>':'')+
        '<div class="ivQueue">'+items+'</div><div class="ivFoot">'+
        (rows.length<results.length?button('重试失败项','retry',null,'outline'):button('继续上传','more',null,'outline'))+
        '<div class="grow"></div>'+(bills.size?button('选中本批发票（'+bills.size+'）','choose',null,'primary'):btn('完成','close','','primary'))+
        '</div></div>');
      const box=dialog.querySelector('.ivResults');
      box.querySelector('[data-invoice=more]')?.addEventListener('click',()=>upload());
      box.querySelector('[data-invoice=retry]')?.addEventListener('click',()=>upload(results.filter(r=>!r.row).map(r=>r.source)));
      box.querySelector('[data-invoice=choose]')?.addEventListener('click',()=>{
        if(!current())return;
        kind='invoice';month=q='';delivery=risk=decision=verification='all';num=1;chosen=bills;close();reload();
      });
      box.querySelectorAll('[data-review]').forEach(b=>{
        b.onclick=()=>edit(results[+b.dataset.review].row,true);
      });
    }
    function upload(initial=[]){
      let files=[],stopped=false,blocked='';
      const f=modal('上传电子发票','<label class="ivPicker">'+ic('FileUp')+'<b>选择 PDF 或拖到这里</b>'+
        '<small>可多选，单份最大 25 MB</small><input type="file" accept=".pdf,application/pdf" multiple aria-label="选择发票 PDF"></label>'+
        '<p>按票面文字自动命名，保留 PDF 原件。与邮箱归档一起去重，不会发送邮件。</p>'+
        '<div class="ivQueue" hidden></div><div class="ivProgress" role="status"></div>',
        '上传并归档',async form=>{
          if(!files.length||files.length>data.limit)throw Error('请选择 1 至 '+data.limit+' 份 PDF。');
          const results=[],input=form.querySelector('input'),cancel=form.querySelector('.ivFoot [data-a=close]');
          input.disabled=true;cancel.hidden=true;
          const stop=form.querySelector('[data-invoice=stop]');
          stop.hidden=files.length<2;stop.onclick=()=>{stopped=true;stop.disabled=true;stop.textContent='正在停止…'};
          for(const file of files){
            if(!current())return;
            if(stopped||blocked){
              results.push({file:file.name,source:file,error:blocked||'你已停止后续上传，这份文件未提交。'});
              continue;
            }
            form.querySelector('.ivProgress').textContent='正在归档 '+(results.length+1)+' / '+files.length+'　'+file.name;
            let result;
            try{result=await uploadFile(file)}
            catch(e){result={error:'浏览器准备上传时出错（'+e.name+'），请重新选择文件。'}}
            if(!current())return;
            results.push({file:file.name,...result,...(result.error?{source:file}:{})});
            if([401,403].includes(result.status)){
              blocked='因登录或权限错误，未提交这份文件。请重新登录后上传。';
            }
          }
          const ok=results.filter(r=>r.row);
          if(ok.length){
            kind=ok.every(r=>r.row.kind==='other')?'other':ok.every(r=>r.row.kind==='invoice')?'invoice':'all';
            month=q='';delivery=state=risk=decision=verification='all';num=1;chosen.clear();
            await reload();
          }
          if(current()&&form.isConnected)uploadResults(results);
        },button('停止后续上传','stop',null,'outline'));
      const picker=f.querySelector('.ivPicker'),input=picker.querySelector('input'),queue=f.querySelector('.ivQueue');
      const submit=f.querySelector('[type=submit]');
      f.querySelector('[data-invoice=stop]').hidden=true;
      function select(list){
        if(saving)return;
        files=[...list];
        const tooMany=files.length>data.limit;
        submit.disabled=tooMany||!files.length;
        f.querySelector('.error').textContent=tooMany?'一次最多选择 '+data.limit+' 份。':'';
        f.querySelector('.ivProgress').textContent=files.length?'已选择 '+files.length+' 份 · '+size(files.reduce((n,i)=>n+i.size,0)):'';
        queue.hidden=tooMany||!files.length;
        queue.innerHTML=tooMany?'':files.map(file=>'<div>'+esc(file.name)+'</div>').join('');
      }
      input.onchange=()=>select(input.files);select(initial);
      picker.ondragover=e=>{e.preventDefault();picker.classList.add('over')};
      picker.ondragleave=()=>picker.classList.remove('over');
      picker.ondrop=e=>{e.preventDefault();picker.classList.remove('over');select(e.dataTransfer.files)};
    }
    async function preferences(){
      saving=true;
      try{
        notify('正在本地核对历史购方信息…');
        const p=await post('preferences');
        if(!p||!current())return;
        const available=new Map(p.available.map(x=>[x.site,x.n]));
        for(const site of p.sites)if(!available.has(site))available.set(site,0);
        const fields=[['title','企业抬头',90],['tax','纳税人识别号',20]].map(([key,label,n])=>
          '<label>'+label+'<input name="'+key+'" maxlength="'+n+'" value="'+esc(p.buyer[key]||'')+'"></label>').join('');
        const hint=p.saved?'已保存的资料仅供本账号办理开票。':p.buyer.evidence?
          '根据 '+p.buyer.evidence+' 张购买方信息一致的发票建议，请核对后保存。':
          p.buyer.incomplete?'本次未能完整读取近期发票，可稍后重试或手动填写。':'未找到唯一、可靠的购方组合，可手动填写。';
        const services=[...available].map(([site,n])=>'<label class="ivOpt"><input type="checkbox" name="site" value="'+esc(site)+'"'+
          (p.sites.includes(site)?' checked':'')+'><span>'+esc(site)+(n?' · '+n+' 项':'')+'</span></label>').join('');
        const form=modal('自动取票','<div class="ivHint">二维码在本地识别。授权网站后，自动读取现有和新邮件的取票链接，下载、核对并归档发票 PDF。访问会将链接参数发给对应网站。不会自动申请开票。</div>'+
          '<div class="ivSites"><b>允许只读取票的网站</b>'+(services||'<p>暂无可授权的网站</p>')+'</div>'+
          '<details class="ivBuyer"'+(p.buyer.title?' open':'')+'><summary>开票资料（可选）</summary><p>'+hint+'</p>'+fields+
          '<label class="ivOpt"><input type="checkbox" name="approvedBuyer"'+(p.saved?' checked':'')+'>我已核对，保存以上购方信息</label></details>'+
          '<p>取消勾选网站可停止后续访问。清空两项购方资料并保存可移除已存抬头。开票前需单独核对并确认提交。</p>',
          '保存设置',async f=>{
            const fd=new FormData(f),sites=fd.getAll('site'),confirmed=fd.has('approvedBuyer');
            const title=fd.get('title').trim(),tax=fd.get('tax').trim();
            if(!confirmed&&((p.saved&&(title||tax))||title!==p.buyer.title||tax!==p.buyer.tax))throw Error('若要保存购方资料，请先勾选确认。');
            await post('storePreferences',{sites,approved:true,version:p.version,confirmed,title:confirmed?title:'',tax:confirmed?tax:''});
            close();await reload();notify('自动取票设置已保存');
          });
        form.querySelectorAll('.ivBuyer input:not([type=checkbox])').forEach(x=>x.oninput=()=>{form.elements.approvedBuyer.checked=false});
      }catch(ex){notify(ex.message)}finally{saving=false}
    }
    function sourceDialog(r){
      const authorized=r.currentAccount&&data.sites.includes(r.site);
      const info='<div class="ivHint"><b>'+esc(r.filename)+'</b><br>'+esc(r.subject||r.sender)+'<br>'+esc(sourceDetail(r))+'</div>';
      const item={id:r.id,rev:r.rev};
      const addr=r.sourceUrl?'<p>目标网站　'+esc(new URL(r.sourceUrl).host)+'</p>'+external({href:r.sourceUrl},'打开原站'):'';
      const actions=authorized?button('重新取票','fetch',null,'outline',data.processing||data.collecting)+
        (r.stage==='apply'?button('预填开票表单','fill',null,'primary',data.processing||data.collecting):''):'';
      pop(stages[r.stage],'<div class="ivForm ivHandle">'+info+'<div class="ivLine">'+addr+actions+'</div>'+
        (r.site&&!authorized?'<p>该网站尚未授权，自动取票前请核对域名。</p>':'')+
        '<div class="ivLine">'+button('自动取票设置','config',null,'ghost')+button('快捷复制','copy',null,'ghost')+'</div>'+
        '<p>如果已从原站取得发票，可在这里上传 PDF，或关联已收取的发票。原始资料会保留。</p>'+
        '<div class="ivFoot">'+button('上传并关联','add',null,'outline')+button('关联已有发票','match',null,'outline')+'</div>'+
        '<p class="error" role="alert"></p></div>');
      const box=dialog.querySelector('.ivHandle');
      box.onclick=async e=>{
        const action=e.target.closest('[data-invoice]')?.dataset.invoice;
        if(!action||saving||!current())return;
        if(action==='config')return preferences();
        if(action==='add'||action==='match')return associate(r,action==='add');
        const err=box.querySelector('.error');err.textContent='正在办理…';saving=true;
        try{
          if(action==='fetch'){
            await post('processSources',{ids:[r.id]});
            if(!box.isConnected)return;
            close();await reload();notify('取票已开始，结果将显示在来源下方。');
          }
          if(action==='copy'){
            const values=await post('buyerCopy');
            if(!values||!box.isConnected)return;
            err.textContent='';
            const valuesBox=document.createElement('div');valuesBox.className='ivCopy';
            for(const [key,label] of [['title','抬头'],['tax','税号'],['email','邮箱']]){
              if(!values[key])continue;
              const field=document.createElement('input'),copy=document.createElement('button');
              field.readOnly=true;field.setAttribute('aria-label',label);field.value=values[key];
              copy.type='button';copy.className='btn outline';copy.textContent='复制'+label;
              copy.onclick=async()=>{
                try{await navigator.clipboard.writeText(values[key]);notify('已复制'+label)}
                catch{field.focus();field.select();notify('请复制选中的'+label)}
              };
              valuesBox.append(field,copy);
            }
            e.target.closest('.ivLine').after(valuesBox);e.target.closest('button').remove();
          }
          if(action==='fill'){
            const f=await post('form',item);
            if(!f||!current()||!box.isConnected)return;
            const {values}=f;
            modal('核对开票申请','<div class="ivHint">提交到 <strong>'+esc(f.site)+'</strong>订单号　'+esc(f.order)+'</div>'+
              '<div class="ivSummary">企业抬头<b>'+esc(values.title)+'</b>纳税人识别号<b>'+esc(values.tax)+'</b>'+
              (values.email?'收票邮箱<b>'+esc(values.email)+'</b>':'')+'</div>'+
              '<p>请到原站核对商户、订单和金额。确认后会向上述网站提交一次真实开票申请，无法通过本页撤回。</p>'+
              '<label class="ivOpt"><input required type="checkbox">已核对本次订单、网站和购方信息</label>',
              '确认申请开票',async()=>{
                const result=await post('issue',{...item,ticket:f.ticket,confirmed:true});
                close();await reload();notify(result.detail);
              });
          }
        }catch(ex){err.textContent=ex.message}finally{saving=false}
      };
    }
    function associate(r,uploading){
      const f=modal('关联电子发票','<div class="ivHint">来源　'+esc(r.filename)+'<br>'+esc(r.subject)+'</div>'+
        (uploading?'<label>取得的 PDF<input type="file" name="doc" accept=".pdf,application/pdf" required></label>':
          '<label>搜索发票号码或文件名<input type="search" name="term" maxlength="100"></label>'+
          '<label>已归档的电子发票<select name="bill" required></select></label>')+
        '<p>请核对订单与发票。关联后本项会移到「已归档」。</p>',
        uploading?'上传并关联':'确认关联',async form=>{
          let invoiceId;
          if(uploading){
            const result=await uploadFile(form.elements.doc.files[0]);
            if(!result.row)throw Error(result.error);
            if(result.row.kind!=='invoice')throw Error('该 PDF 尚未确认为电子发票，已放入非电子发票，请先核对。');
            invoiceId=result.row.id;
          }else invoiceId=Number(form.elements.bill.value);
          await post('associate',{id:r.id,rev:r.rev,invoiceId,confirmed:true});
          chosen.delete(r.id);close();await reload();notify('电子发票已关联');
        });
      if(uploading)return;
      let n=0;
      const search=async()=>{
        const id=++n;
        f.elements.bill.innerHTML='<option value="">请选择发票</option>';
        try{
          const result=await request('invoices?kind=invoice&q='+encodeURIComponent(f.elements.term.value));
          if(id!==n||!current()||!f.isConnected||!result)return;
          for(const x of result.rows)f.elements.bill.add(new Option(x.filename,x.id));
        }catch(ex){f.querySelector('.error').textContent=ex.message}
      };
      f.elements.term.oninput=search;search();
    }
    function settings(){
      const f=modal('邮箱设置','<label>腾讯企业邮箱<input type="email" required name="email" maxlength="254" value="'+esc(data.email)+'" placeholder="请输入完整邮箱地址" autocomplete="off"></label>'+
        '<label>客户端专用授权码<input required type="password" name="secret" autocomplete="new-password" maxlength="256" placeholder="'+
        (data.configured?'已加密保存，更新时重新填写':'在腾讯企业邮箱网页端生成')+'"></label>'+
        '<p>请在邮箱网页版的「设置 → 邮箱绑定」中获取授权码，并确认已开启 IMAP 和 SMTP。保存时会验证收发连接，不发送邮件。</p>'+
        '<div class="ivHint">仅收取未处理的新邮件，立即收取也不会重复处理历史邮件。同一封邮件有电子发票 PDF 时只保留发票。没有时才保存其他附件、链接和图片。外部二维码图片会尝试自动保存。只读 PDF 自带文字，不做 OCR。更换邮箱保留旧归档。</div>',
        '验证并启用',async form=>{
          const secret=form.elements.secret.value;form.elements.secret.value='';
          await changed('save',{email:form.elements.email.value.trim(),secret},'邮箱配置已保存');
        },data.configured?button('解除绑定','remove',null,'ghost ivProblem'):'');
      f.querySelector('[data-invoice=remove]')?.addEventListener('click',()=>{if(!saving)modal('解除邮箱绑定',
        '<p>将停止收取，移除已保存的授权码。已归档的文件和发送记录仍然保留。</p>',
        '确认解除',()=>changed('remove',{confirmed:true},'已解除绑定'))});
    }
    function confirmDelete(rows){
      if(kind!=='other'||!rows.length||rows.some(r=>r.kind!=='other'))return;
      const ids=rows.map(r=>r.id),revs=rows.map(r=>r.rev);
      const form=modal('删除非电子发票资料','<b>即将删除 '+ids.length+' 项资料</b>'+
        '<div class="ivQueue">'+rows.map(r=>'<div>'+esc(r.filename)+'</div>').join('')+'</div>'+
        '<p>删除后，所选资料不能再从任务驿站下载，相同附件或链接也不会再次自动归档。腾讯企业邮箱中的原邮件和附件保留。</p>',
        '确认删除',async()=>{
          const result=await post('deleteOther',{ids,revs,confirmed:true});
          if(!current()||!result)return;
          for(const id of ids)chosen.delete(id);
          close();await reload();
          notify('已删除 '+result.deleted+' 项资料，以后不再自动收取');
        });
      form.querySelector('[type=submit]').classList.replace('primary','ivConfirmDelete');
    }
    function edit(r,fromUpload=false){
      const bill=r.kind==='invoice';
      const input=(name,label,extra='')=>'<label>'+label+'<input autocomplete="off" name="'+name+'" '+extra+' value="'+esc(r[name])+'"></label>';
      const form=modal('核对文件','<div class="ivHint">原文件名　'+esc(r.name)+'<br>归档依据　'+esc(r.rule)+'</div>'+
        '<label>文件分类<select name="kind"><option value="invoice"'+(bill?' selected':'')+'>电子发票</option>'+
        '<option value="other"'+(!bill?' selected':'')+'>非电子发票</option></select></label>'+
        '<div class="ivFields">'+input('category','费用类目','maxlength="24" placeholder="如交通出行"')+
        input('issued','开票日期','type="date"')+input('amount','价税合计（元）','inputmode="decimal" placeholder="0.00"')+
        input('number','发票号码','inputmode="numeric" maxlength="30"')+'</div><p class="ivExample"></p>'+
        '<p>保存后同步更新下载和发送时的文件名，保留 PDF 原件。</p>',
        '保存核对结果',async f=>{
          const values=Object.fromEntries(new FormData(f));
          await changed('edit',{...values,id:r.id,rev:r.rev},'已保存到「'+(values.kind==='invoice'?'电子发票':'非电子发票')+'」',fromUpload?values.kind:null);
        },link([r.id],false));
      const update=()=>{
        const {kind,category,issued,amount,number}=Object.fromEntries(new FormData(form));
        const other=kind==='other';
        form.querySelector('.ivFields').hidden=other;
        const total=amount.trim()&&Number.isFinite(+amount)?(+amount).toFixed(2)+'元':'金额待核对';
        form.querySelector('.ivExample').textContent='归档文件名　'+(other?r.name:
          [category.trim()||'类目待核对',issued||'日期待核对',total,number.trim()||'编号'+r.id].join('_')+'.pdf');
      };
      form.addEventListener('input',update);form.addEventListener('change',update);update();
    }
    async function preview(r){
      if(r.type==='remote'){
        saving=true;
        try{
          notify('正在保存邮件图片…');
          await post('image',{id:r.id});
          chosen.delete(r.id);await reload();
        }catch(ex){notify(ex.message);return}finally{saving=false}
      }
      if(!current())return;
      pop('图片预览','<div class="ivPicture"><img alt="邮件图片" src="'+a([r.id],false)+'&amp;preview=1">'+
        '<p>'+esc(r.sender)+' · '+time(r.received)+'</p>'+link([r.id],false)+'</div>');
      dialog.querySelector('.ivPicture img').addEventListener('error',()=>notify('浏览器无法预览，请下载原图查看。'));
    }
    function mail(){
      const ids=[...chosen.keys()];
      modal('批量发送',field+'<label>发送方式<select name="method"><option value="zip">自动压缩为 ZIP</option>'+
        '<option value="raw">逐份附上 PDF 原件</option></select></label><p>从 '+esc(data.email)+' 发送 '+ids.length+
        ' 份发票。按原件合计 12 MB 自动分封，直接附 PDF 时每封最多 30 份。</p>',
        '核对邮件',async f=>{
          const fields={ids,onlyUnsent:delivery==='unsent',packed:f.elements.method.value==='zip',to:f.elements.recipient.value.trim()};
          let r=await post('prepare',fields),lastCount,progress=Date.now();
          while(r?.rechecking&&current()&&f.isConnected&&dialog.open){
            if(r.rechecking!==lastCount){lastCount=r.rechecking;progress=Date.now()}
            if(Date.now()-progress>90000)throw Error('查验尚未完成，请稍后重试。尚未发送邮件。');
            f.querySelector('[type=submit]').textContent='发送前查验中 · 剩余 '+r.rechecking+' 份';
            await new Promise(resolve=>setTimeout(resolve,3000));
            if(!current()||!f.isConnected||!dialog.open)return;
            r=await post('prepare',fields);
          }
          if(!r||!current()||!f.isConnected||!dialog.open)return;
          const names=r.parts.map((files,i)=>'<details '+(!i?'open':'')+'><summary>第 '+(i+1)+' 封 · '+files.length+' 份</summary>'+
            files.map(name=>'<small>'+esc(name)+'</small>').join('')+'</details>').join('');
          modal('确认发送发票','<div class="ivHint">收件人<strong>'+esc(r.to)+'</strong>发件人　'+esc(r.from)+'</div>'+
            auditWarnings(r)+(r.prior?.sent?'<p class="ivProblem">其中 '+r.prior.sent+' 份已发送过，继续将再次发送。</p>':'')+
            (r.prior?.uncertain?'<p class="ivProblem">其中 '+r.prior.uncertain+' 份此前发送中断，请先核对发件箱，避免重复发送。</p>':'')+
            '<b>'+ids.length+' 份 PDF · '+(r.packed?'ZIP 打包':'原件附件')+' · 原件 '+size(r.bytes)+' · '+r.parts.length+' 封邮件</b><div class="ivList">'+names+'</div>'+
            '<p>仅发送上述 PDF，不附带原邮件正文。请核对收件人，发送后无法撤回。</p>',
            '确认发送',async f=>{
              const result=await post('send',{ticket:r.ticket,to:r.to,confirmed:true,risksConfirmed:!!f.elements.riskAck?.checked});
              if(!result||!current())return;
              chosen.clear();close();await reload();
              notify('已提交 '+result.parts+' 封邮件，共 '+result.sent+' 份 PDF');
            });
        });
    }
    root.addEventListener('change',e=>{
      const el=e.target;
      if(el.id==='ivRisk'||el.id==='ivDecision'||el.id==='ivVerification'){
        if(el.id==='ivVerification')verification=el.value;else if(el.id==='ivRisk')risk=el.value;else decision=el.value;
        chosen.clear();totals();num=1;reload();return;
      }
      if(el.id==='ivMonth'){month=el.value;chosen.clear();totals();num=1;reload();return}
      if(el.id==='ivAll'){
        if(!el.checked)chosen.clear();
        else for(const row of data.selection||data.rows)mark(row,true);
      }else if(el.dataset.pdf){
        const r=data.rows.find(r=>r.id===+el.dataset.pdf);
        mark(r,el.checked);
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
      if(id==='clear-query'){month=q='';num=1;chosen.clear();totals();return reload()}
      if(id.startsWith('delivery-')&&kind==='invoice'){
        delivery=id.slice(9);num=1;chosen.clear();totals();return reload();
      }
      if(id.startsWith('tab-')){
        kind=id.slice(4);delivery=state=risk=decision=verification='all';num=1;chosen.clear();totals();return reload();
      }
      if(id.startsWith('state-')){
        state=id.slice(6);num=1;chosen.clear();totals();return reload();
      }
      if(id.startsWith('check-')){
        const r=data.rows.find(x=>x.id===+id.slice(6));
        if(r?.verification)return checkDialog(r);
      }
      if(id.startsWith('audit-')){
        const r=data.rows.find(x=>x.id===+id.slice(6));
        if(r?.audit)return auditDialog(r);
      }
      if(id==='retryAudit'){
        try{await post(id);await reload()}catch(ex){notify(ex.message)}
        return;
      }
      if(id==='preferences')return preferences();
      if(id.startsWith('source-')){
        const r=data.rows.find(x=>x.id===+id.slice(7));
        if(r)return sourceDialog(r);
      }
      if(id.startsWith('edit-')||id.startsWith('view-')){
        const r=data.rows.find(i=>i.id===+id.split('-')[1]);
        if(r)return id.startsWith('edit-')?edit(r):preview(r);
      }
      if(id==='delete-selected')return confirmDelete([...chosen.values()]);
      if(id.startsWith('delete-row-'))return confirmDelete(data.rows.filter(r=>r.id===+id.slice(11)));
      if(id==='upload')return upload();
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
