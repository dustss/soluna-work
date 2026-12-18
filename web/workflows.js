// The live canvas edits actual links. The template canvas stays in memory until
// the manager explicitly saves it or confirms an issue to the team.
const workflowPage=(()=>{
  let mode,scope,runId,draft,dirty,viewport,canvas,graph;
  function reset(){
    mode='templates';scope='active';runId=0;draft=null;dirty=false;clearCanvas();
  }
  function clearCanvas(){viewport={};canvas=null;graph=null}
  reset();
  const state=()=>S.workflows;
  const template=()=>mode==='templates';
  const shortTime=at=>at?.slice(0,16).replace('T',' ');
  const byId=id=>draft.nodes.find(n=>n.id===id);
  const newNode=()=>Math.max(0,...draft.nodes.map(n=>n.id))+1;
  const copy=value=>structuredClone(value);
  const names={templates:'自动触发',live:'已有任务'};
  const week='日一二三四五六';
  const presets=[
    ['case','售后问题单','Headphones','登记问题，分别核查质量与订单，处理后回访'],
    ['daily','每日库存盘点','Package','每天核对可发库存，记录差异和缺口'],
    ['weekly','每周交付复盘','CalendarDays','汇总本周交付和未结问题，排定下一周计划']
  ];
  const example=key=>{
    const flow={name:presets.find(p=>p[0]===key)[1],preset:key,nodes:[],edges:[],schedule:{kind:'manual'}};
    function add(title,brief,deliverable,criteria,hours,owner,sources=[]){
      const id=flow.nodes.length+1;
      flow.nodes.push({id,title,brief,deliverable,criteria,hours,priority:2,materials:'',owner:S.demo?owner:0,reviewer:null});
      for(const src of sources)flow.edges.push({src,dst:id,purpose:''});
    }
    if(key==='case'){
      add('登记售后问题','核实反馈内容、产品型号、批次和问题发生时间。','售后问题登记单','写明问题现象、数量和批次\n注明复现条件或现有证据',2,4);
      add('核实问题原因','根据登记单复现问题，确认影响范围。','原因分析与处理建议','注明核查依据、影响范围和处理建议',12,5,[1]);
      add('核对订单与备件','核查订单、发货记录和备件可用量。','订单与备件核对表','订单与批次吻合\n写明可用备件和最早发出时间',8,3,[1]);
      add('执行处理方案','结合核查结果确认方案，记录执行和反馈情况。','处理结果与凭证','方案已确认\n记录实际处理结果及待跟进事项',36,1,[2,3]);
      add('回访并结单','核实客户是否收到处理结果，记录后续安排。','回访与结单记录','注明回访日期和反馈\n未解决的问题已安排跟进',72,4,[4]);
    }else if(key==='daily'){
      flow.schedule={kind:'daily',start:tomorrow()+'T09:00',days:1};
      add('盘点可发库存','按型号核对现货、已预留和冻结数量。','当日可发库存清单','列明型号、实盘数量、可发数量和差异原因',3,3);
    }else{
      const monday=new Date(date()+'T00:00Z');
      monday.setUTCDate(monday.getUTCDate()+7-(monday.getUTCDay()+6)%7);
      flow.schedule={kind:'weekly',start:monday.toISOString().slice(0,10)+'T09:00',days:7};
      add('汇总交付情况','逐项核对上周承诺与实际交付。','交付差异清单','逐项记录承诺日期、实发数量和延期原因',3,3);
      add('梳理未结问题','汇总仍待协调的客户问题。','待跟进问题清单','注明当前进度、需协助事项和答复时间',3,4);
      add('确认本周交付计划','根据差异与客户反馈安排本周工作。','本周交付计划','每项安排有负责人、时间和交付物',8,1,[1,2]);
    }
    return flow;
  };
  function cadence(rule){
    if(rule.kind==='manual')return '手动启动';
    if(rule.kind==='once')return shortTime(rule.start)+' 触发一次';
    const when=rule.kind==='weekly'?'每周'+week[new Date(rule.start+'Z').getUTCDay()]:
      rule.kind==='interval'?'每 '+rule.days+' 天':'每天';
    return when+' '+rule.start.slice(11);
  }
  function fresh(flow,changed=false){
    draft=copy(flow);dirty=changed;mode='templates';clearCanvas();
  }
  function mark(){
    dirty=true;
    const flag=$('.wfDirty');
    if(flag)flag.hidden=false;
  }
  function restore(){
    if(!draft)fresh(state().templates[0]||example('case'));
    if(!dirty&&draft.id){
      const found=state().templates.find(t=>t.id===draft.id);
      if(!found)fresh(state().templates[0]||example('case'));
      else if(found.version!==draft.version)fresh(found);
      else draft=copy(found);
    }
  }
  function liveGraph(){
    let nodes;
    if(scope==='all')nodes=S.tasks;    else{
      const ids=new Set(S.tasks.filter(t=>scope==='active'?t.status!=='done':t.goals.includes(+scope)).map(t=>t.id));
      // Keep direct upstream inputs visible even when they are already complete.
      const base=new Set(ids),events=new Map(S.events.map(e=>[e.id,e.task]));
      for(const l of S.links)if(base.has(l.dst))ids.add(l.src);
      for(const a of S.adoptions)if(base.has(a.task))ids.add(events.get(a.output));
      nodes=S.tasks.filter(t=>ids.has(t.id));
    }
    const ids=new Set(nodes.map(n=>n.id));
    const edges=S.links.filter(l=>ids.has(l.src)&&ids.has(l.dst));
    const source=new Map(S.events.map(e=>[e.id,e.task]));
    const existing=new Set(edges.filter(l=>l.kind==='before').map(l=>l.src+'-'+l.dst));
    for(const a of S.adoptions){
      const src=source.get(a.output),dst=a.task;
      if(ids.has(src)&&ids.has(dst)&&!existing.has(src+'-'+dst))edges.push({src,dst,kind:'used',purpose:a.note});
    }
    return {nodes,edges};
  }

  const upstream=(g,id)=>g.edges.filter(e=>e.dst===id);
  const initial=g=>g.nodes.filter(n=>!upstream(g,n.id).length);
  function runGraph(){
    const run=state().runs.find(r=>r.id===runId)||state().runs[0];
    runId=run?.id||0;
    return {run,nodes:run?.nodes||[],edges:run?.edges||[]};
  }
  function nodeCard(n){
    const tpl=template(),tracked=mode==='runs',issued=tracked?task(n.task):n;
    const owner=personOf(issued?.owner||n.owner);
    const ins=upstream(graph,n.id),out=graph.edges.some(e=>e.src===n.id);
    const waits=tpl||!issued?[]:waiting(issued);
    const ready=waits.some(l=>task(l.src)?.status==='done');
    let stage,color;
    if(tpl){
      stage=!ins.length?'启动时创建':ins.length===1?'上游完成后':ins.length+' 项全部完成后';
      color=!ins.length?'start':!out?'finish':'step';
    }else if(!issued){
      const done=ins.filter(e=>task(graph.nodes.find(t=>t.id===e.src).task)?.status==='done').length;
      stage=n.task?'已废弃':graph.run.stopped?'已停止':graph.run.fault?'已暂停':'待触发 '+done+'/'+ins.length;
      color='pending';
    }else{
      stage=waits.length?(ready?'待采用':'等输入'):stages[issued.status];
      color=waits.length?'wait':issued.status;
    }
    const step=tpl||!issued,role=step?String(graph.nodes.indexOf(n)+1).padStart(2,'0'):'#'+issued.id;
    return `<span class="wfLine"><span class="wfNumber">${step?ic('Layers3'):''}${role}</span>
      <span class="wfBadge ${color}">${stage}</span></span>
      <strong>${esc(n.title)}</strong>
      <span class="wfOutput">${ic('Box')}<span>${esc(issued?.deliverable||n.deliverable)}</span></span>
      <span class="wfLine wfMeta">${owner.active?avatar(owner.id):ic('UserRound')}
        <span class="wfPerson">${owner.active?nameOf(owner.id):n.owner?'待交接':'待分配'}</span>
        <span class="${!step&&late(issued)?'urgent':''}">${ic('Clock3')}${step?n.hours+' 小时内':issued.finished?when(issued.finished):dueLabel(issued.due)}</span>
      </span>`;
  }
  function templatePicker(){
    const items=state().templates;
    const extra=!draft.id&&!draft.preset?option('draft',draft.name,'draft'):'';
    return `<select id="wfPicker" aria-label="选择流程模板">${extra}
      ${items.length?'<optgroup label="已保存">'+items.map(t=>option(t.id,t.name+(t.nextAt?' · 定时中':t.fault?' · 异常':''),draft.id)).join('')+'</optgroup>':''}
      <optgroup label="内置示例">${presets.map(([k,name])=>option(k,name+' · 示例',draft.preset)).join('')}</optgroup></select>`;
  }
  function toolbar(){
    const {run,nodes,edges}=graph;
    if(template()){
      const pending=draft.id&&state().templates.find(t=>t.id===draft.id);
      const stale=draft.id&&pending?.version!==draft.version;
      const first=initial(draft).length;
      const rule=draft.schedule;
      const timing=draft.nextAt?'下次 '+shortTime(draft.nextAt)+'（北京时间）':
        rule.kind==='manual'?'':rule.kind==='once'&&rule.start<S.now?'此时间已过':'定时未启用';
      const info=stale?'模板已被更新，当前修改可另存为新流程':draft.fault?'自动派发已暂停。'+draft.fault:
        nodes.length?'启动时创建 '+first+' 项'+(nodes.length>first?'，其余 '+(nodes.length-first)+' 项等上游完成后自动创建':''):'请先添加一项任务';
      return `<div class="wfBar"><div class="wfDoc">${templatePicker()}
        <span class="wfDirty" ${dirty?'':'hidden'}>未保存</span>
        ${ico('更多流程操作','wf-more','Ellipsis')}</div>
        <div class="grow"></div><div class="wfButtons">
          ${btn('添加任务','wf-add','','outline','Plus')}
          ${btn('保存流程','wf-save','','outline','Save')}
          ${btn('启动一次','wf-start','','primary','Play')}</div></div>
        <div class="wfRule ${stale||draft.fault?'problem':''}">
          <button data-a="wf-settings" class="wfTrigger">${ic('CalendarClock')}<span>触发方式</span><b>${esc(cadence(rule))}</b>${ic('ChevronRight')}</button>
          ${timing?'<span>'+esc(timing)+'</span>':''}${stale?btn('另存为','wf-copy','','tiny'):draft.nextAt?btn('暂停','wf-pause','','tiny'):''}
          <span class="wfExplain">${esc(info)}</span>
        </div>`;
    }
    if(mode==='runs'){
      if(!run)return '';
      const count=nodes.filter(n=>n.task).length,done=nodes.filter(n=>task(n.task)?.status==='done').length;
      const picker=`<select id="wfRun" aria-label="选择运行记录">${state().runs.map(r=>option(r.id,(r.fault?'待处理 · ':r.stopped?'已停止 · ':'')+r.name+' · '+r.label+' · '+shortTime(r.at),runId)).join('')}</select>`;
      return `<div class="wfBar"><div class="wfDoc">${picker}</div>
        <small>${run.slot?'定时':'手动'}启动 · 已派发 ${count}/${nodes.length} · 已完成 ${done}${run.stopped?' · 已停止后续派发':''}</small>
        <div class="grow"></div>
        ${!run.stopped&&count<nodes.length?btn('停止后续派发','wf-stop','','wfRed'):''}</div>
        ${run.fault?'<div class="wfInfo problem">'+ic('CircleAlert')+'本次派发已暂停。'+esc(run.fault)+btn('修正并重试','wf-retry','','outline')+'</div>':''}`;
    }
    const picker=`<select id="wfScope" aria-label="任务范围">${option('active','未完成与上游任务',scope)+option('all','全部任务',scope)+
        (S.goals.length?'<optgroup label="经营目标">'+S.goals.map(g=>option(g.id,g.name,scope)).join('')+'</optgroup>':'')}</select>`;
    return `<div class="wfBar"><div class="wfDoc">${picker}</div><small>${nodes.length} 项任务 · ${edges.length} 条连线</small><div class="grow"></div>
      ${nodes.length?`<div class="wfButtons">${btn('定位任务','wf-find','','ghost','Search')}
        ${btn('提取为模板','wf-extract','','outline','Layers3')}
        ${nodes.length>1?btn('关联任务','wf-connect','','primary','Link'):''}</div>`:''}</div>`;
  }
  function view(){
    if(!state())return '<div class="loading">正在读取任务关系…</div>';
    if(template())restore();
    const live=mode==='live',runs=mode==='runs';
    graph=template()?draft:runs?runGraph():liveGraph();
    const faulty=state().templates.filter(t=>t.fault).length+state().runs.filter(r=>r.fault).length;
    const note=runs?'点击任务查看派发进度':live?'拖动圆点建立普通关联，不影响交付':'拖动圆点连线，点击连线可调整触发规则';
    return `<div class="wfPage ${live?'wfLive':runs?'wfRuns':'wfAuto'}">
      <div class="wfTop"><div class="wfTabs">${Object.entries(names).map(([k,name])=>
        `<button data-a="wf-tab" data-id="${k}" aria-pressed="${k===(live?'live':'templates')}">${ic(k==='live'?'LayoutGrid':'GitBranch')}${name}${k==='templates'&&faulty?'<em>'+faulty+' 异常</em>':''}</button>`).join('')}</div>
      <div class="wfButtons">${live?'<span class="muted">这里的连线不会创建新任务</span>':
        btn(runs?'返回编排':'运行记录','wf-tab',runs?'templates':'runs','outline',runs?'ArrowLeft':'Clock3')+
        btn('新建流程','wf-new','','primary','Plus')}</div></div>
      <section class="wfBoard">
        ${toolbar()}
        <div class="wfStage">${flowCanvas.surface()}</div>
        <div class="wfGuide"><div class="wfKeys">
          ${live?'<span><i class="related"></i>普通关联</span><span><i></i>必需输入</span>'+
            [['part','子任务 → 上级'],['used','已采用成果']].map(([kind,label])=>
              graph.edges.some(e=>e.kind===kind)?'<span><i class="'+kind+'"></i>'+label+'</span>':'').join(''):
            '<span><i></i>触发并传递成果</span><span><i class="order"></i>仅触发</span>'}</div>
          <span>${note}</span>
        </div>
      </section></div>`;
  }
  function openNode(id){
    if(template())return nodeForm(byId(id));
    if(mode==='live')return detail(id);
    const n=graph.nodes.find(n=>n.id===id);
    if(n.task)return task(n.task)?detail(n.task):act('discarded',n.task);
    const parents=upstream(graph,id).map(e=>graph.nodes.find(n=>n.id===e.src));
    const info=graph.run.stopped?'已停止后续派发。':graph.run.fault?'请先修正本次派发异常。':'下列任务全部完成后，系统会自动创建这项任务。';
    pop(n.title,'<p>'+info+'</p>'+parents.map(p=>'<div class="entry">'+esc(p.title)+' · '+
      (p.task?task(p.task)?status(task(p.task)):'已废弃':'待触发')+'</div>').join('')+
      '<div class="wfPreview">'+nameOf(n.owner)+' 负责 · '+(n.reviewer?nameOf(n.reviewer)+' 验收':'无需验收')+' · 派发后 '+n.hours+' 小时内提交<p>'+esc(n.deliverable)+'</p></div>');
  }
  function mount(){
    if(!graph||!$('.wfViewport'))return;
    const picker=$('#wfPicker');
    if(picker)picker.onchange=()=>{
      const key=picker.value;
      if(key==='draft')return;
      if(!canReplace())return render();
      fresh(state().templates.find(t=>t.id===+key)||example(key));render();
    };
    const scopeBox=$('#wfScope'),runBox=$('#wfRun');
    if(scopeBox)scopeBox.onchange=()=>{scope=scopeBox.value;clearCanvas();render()};
    if(runBox)runBox.onchange=()=>{runId=+runBox.value;clearCanvas();render()};
    const emptyText=template()?empty('添加第一项任务，设置交付物和负责人。','GitBranch',btn('添加任务','wf-add','','primary','Plus')):
      mode==='runs'?empty(graph.run?'本次任务均已废弃':'启动流程后，可在这里逐次查看交付进度。','Clock3',btn('查看流程模板','wf-tab','templates','outline')):
      empty('当前范围内没有任务','ListChecks',btn('新建任务','create','','outline','Plus'));
    canvas=flowCanvas.mount({...graph,view:viewport,card:nodeCard,emptyText,wire,inspect,
      edit:openNode,readonly:mode==='runs',
      moved:positions=>{
        if(!template())return;
        for(const p of positions)Object.assign(byId(p.id),p);
        mark();
      }});
  }
  let resizeTimer;
  window.addEventListener('resize',()=>{
    clearTimeout(resizeTimer);
    resizeTimer=setTimeout(()=>{
      if(!$('.wfViewport')||dialog.open||saving||canvas?.busy())return;
      viewport.z=0;
      render();
    },100);
  });
  function canReplace(){return !dirty||window.confirm('当前流程有未保存的修改，放弃这些修改并切换？')}
  window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue=''}});

  function editor(title,fields,submit,handler,{extra='',large=false}={}){
    show(`<form class="wfEditor"><div class="dialogtop"><h2>${esc(title)}</h2><div class="grow"></div>${ico('关闭','close','X')}</div>
      <div class="fields">${fields}<div role="alert" class="error"></div></div>
      <div class="footer">${extra}<div class="grow"></div>${btn('取消','close','','outline')}<button class="btn primary">${esc(submit)}</button></div></form>`);
    if(large)dialog.classList.add('wfLarge');
    const f=dialog.querySelector('form'),err=f.querySelector('.error');
    for(const choice of f.querySelectorAll('.reviewChoice')){
      const owner=f.elements['owner'+choice.dataset.suffix];
      const update=()=>syncReview(choice,+owner.value);
      owner.addEventListener('change',update);
      choice.addEventListener('change',update);
      update();
    }
    f.onsubmit=async e=>{
      e.preventDefault();e.stopPropagation();
      if(saving)return;
      const data=new FormData(f);
      saving=true;e.submitter?.setAttribute('disabled','');err.textContent='';
      try{await handler(Object.fromEntries(data),data)}
      catch(ex){
        if(ex.status===409){
          try{await refresh()}catch{}
        }
        if(err.isConnected){err.textContent=ex.message;err.scrollIntoView({block:'center'})}
        else notify(ex.message);
      }finally{saving=false;e.submitter?.removeAttribute('disabled')}
    };
    return f;
  }
  function chooser(){
    const card=(key,icon,name,desc)=>`<button class="wfChoice" data-a="wf-preset" data-id="${key}">${ic(icon)}
      <span><b>${esc(name)}</b><small>${esc(desc)}</small></span>${ic('ChevronRight')}</button>`;
    pop('新建流程',card('empty','Plus','空白流程','可从一项日常任务开始，自由设置派发周期')+
      presets.map(([key,name,icon,desc])=>card(key,icon,name,desc)).join('')+
      (S.tasks.length?card('extract','Layers3','从已有任务提取','勾选任务和交付关系，保存为新模板'):''));
  }
  function extract(all=false){
    if(!canReplace())return;
    const selected=new Set(all?[]:graph.nodes.map(n=>n.id));
    const rows=S.tasks.map(n=>`<label class="check"><input type="checkbox" name="selected" value="${n.id}" ${selected.has(n.id)?'checked':''}>
      <span>#${n.id}　${esc(n.title)} · ${nameOf(n.owner)}</span></label>`).join('');
    const f=editor('提取为流程模板',input('流程名称','name',mode==='runs'&&graph.run?graph.run.name:'')+
      '<p>带入任务目标、交付物、完成标准和所选任务间的必需输入。请重新核对负责人、验收方式和时限。历史成果、讨论和附件保留在原任务中。</p>'+
      input('查找任务','query','','search',false,'输入编号、名称或负责人')+
      '<div class="wfChecklist">'+rows+'</div>','生成草稿',(p,fd)=>{
        const ids=new Set(fd.getAll('selected').map(Number));
        if(!ids.size||ids.size>50)throw Error('请选择 1 至 50 项任务');
        const nodes=S.tasks.filter(t=>ids.has(t.id)).map(t=>({
          id:t.id,title:t.title,brief:t.brief,deliverable:t.deliverable,criteria:t.criteria,materials:t.materials||'',
          owner:personOf(t.owner).active?t.owner:0,reviewer:t.mode==='none'?null:t.reviewer,
          priority:t.priority,fileRequired:!!t.fileRequired,hours:Math.max(1,Math.min(8760,Math.ceil((Date.parse(deadlines.at(t.due)+'Z')-Date.parse(t.created+'Z'))/3600000)||24))
        }));
        const edges=S.links.filter(l=>l.kind==='before'&&ids.has(l.src)&&ids.has(l.dst)).map(({src,dst,purpose})=>({src,dst,purpose}));
        fresh({name:p.name.trim(),nodes,edges,schedule:{kind:'manual'}},true);close();render();
      });
    f.elements.query.oninput=()=>{
      const q=f.elements.query.value.trim().toLowerCase();
      for(const label of f.querySelectorAll('.wfChecklist label'))label.hidden=!label.textContent.toLowerCase().includes(q);
    };
  }

  function assignment(n,mandatory=false){
    const id=n.owner,valid=personOf(id).active;
    return `<label>负责人<select name="owner${n.id}" ${mandatory?'required':''}>
      ${option('',id&&!valid?'待交接，请重新指定':'待分配',!valid?'':null)}${peopleOptions(id)}</select></label>`;
  }
  function assignments(nodes,required=false){
    return `<div class="wfAssignments">${nodes.map(n=>`<div class="wfAssign"><div><b>${esc(n.title)}</b>
      <small>派发后 ${n.hours} 小时内提交</small></div>${assignment(n,required)}${reviewChoice(n,n.id)}</div>`).join('')}</div>`;
  }
  function assigned(nodes,p,required){
    return nodes.map(n=>{
      const owner=+p['owner'+n.id],reviewer=p['needsReview'+n.id]?+p['reviewer'+n.id]:null;
      if(required&&!owner)throw Error('请为「'+n.title+'」分配负责人');
      if(reviewer!==null&&!reviewer)throw Error('请为「'+n.title+'」选择验收人');
      if(owner&&owner===reviewer)throw Error('「'+n.title+'」请指定另一位同事验收');
      return {...n,owner,reviewer};
    });
  }
  function nodeForm(current){
    if(!current&&draft.nodes.length>=50)return notify('每个模板最多 50 项任务');
    const n=current||{id:newNode(),owner:0,reviewer:null,hours:24,priority:2};
    const parents=draft.edges.filter(e=>e.dst===n.id).map(e=>e.src);
    const options=draft.nodes.filter(t=>t.id!==n.id);
    const upstream=options.length?'<div class="wfSources"><b>上游任务</b><small>上游全部完成后才创建本任务。默认传递成果，点击连线可改为仅触发。</small>'+
      choices('parents',options.map(t=>[t.id,t.title+' · '+t.deliverable]),parents)+'</div>':'';
    editor(current?'编辑流程任务':'添加流程任务',
      input('任务名称','title',n.title,'text',true,'例如　核对备件库存')+
      input('任务目标','brief',n.brief,'text',true,'这一步要解决什么问题？')+
      '<div class="pair">'+assignment(n)+reviewChoice(n,n.id)+'</div>'+
      '<div class="pair"><label>派发后几小时内提交<input type="number" name="hours" min="1" max="8760" required value="'+n.hours+'"></label>'+
      sel('优先级','priority',priorityOptions(n.priority))+'</div>'+
      input('交付物 · 可提供给下游','deliverable',n.deliverable,'text',true,'例如　可发备件清单')+
      area('完成标准 · 每行一项','criteria',n.criteria)+
      choices('fileRequired',[[1,'提交时必须附上文件']],n.fileRequired?[1]:[])+
      upstream+disclosure('补充输入资料',area('资料说明或链接','materials',n.materials,false),!!n.materials),
      current?'应用修改':'添加到画布',(p,fd)=>{
        const [base]=assigned([n],p,false);
        const node={...base,hours:+p.hours,priority:+p.priority,fileRequired:fd.has('fileRequired')};
        for(const key of ['title','brief','deliverable','criteria','materials'])node[key]=p[key].trim();
        if(!node.title||!node.brief||!node.deliverable||!node.criteria)throw Error('请填写任务名称、目标、交付物和完成标准');
        if(node.title.length>120)throw Error('任务名称最多 120 字');
        const sources=fd.getAll('parents').map(Number);
        const edges=draft.edges.filter(e=>e.dst!==node.id||sources.includes(e.src));
        for(const src of sources)if(!parents.includes(src)){
          validateWire(src,node.id,edges);
          edges.push({src,dst:node.id,purpose:''});
        }
        if(current)Object.assign(current,node);else draft.nodes.push(node);
        draft.edges=edges;
        mark();
        if(!current||sources.length!==parents.length||sources.some(id=>!parents.includes(id)))relayout();
        close();render();
      },{extra:current?btn('移除任务','wf-remove',n.id,'wfRed'):''});
  }
  function relayout(){
    for(const n of draft.nodes){delete n.x;delete n.y}
    clearCanvas();
  }
  function validateWire(src,dst,edges){
    if(src===dst)throw Error('不能连接同一项任务');
    const seen=new Set([dst]);
    for(const id of seen)for(const e of edges)if(e.src===id&&!['related','used'].includes(e.kind))seen.add(e.dst);
    if(seen.has(src))throw Error('这条连线会造成循环等待');
    if(edges.some(l=>l.src===src&&l.dst===dst&&(!l.kind||l.kind==='before')))throw Error('已连接这项输入');
  }
  function wire(src,dst){
    if(!template())return connect(src,dst);
    try{validateWire(src,dst,graph.edges)}catch(e){return notify(e.message)}
    draft.edges.push({src,dst,purpose:''});mark();render();
    notify('已设为完成后触发并传递成果，点击连线可修改');
  }
  function payload(src,dst){
    return {src,dst,srcVersion:task(src).version,dstVersion:task(dst).version};
  }
  async function send(body,success){
    const r=await request('workflows',{...body,asUser:me.id});
    if(!r)return;
    close();
    if(r.run){
      dirty=false;draft={id:r.id,version:0};mode='runs';runId=r.run;clearCanvas();
    }else if(r.id){
      dirty=false;
      draft=body.action==='archive'?null:{id:r.id,version:0};
      if(!draft)clearCanvas();
    }else clearCanvas();
    await refresh();
    notify(r.run?'已派发 '+r.count+' 项任务':r.nextAt?'已启用，下次派发 '+shortTime(r.nextAt):success);
  }
  function connect(src,dst){
    const nodes=graph.nodes;
    const opts=id=>nodes.map(t=>option(t.id,'#'+t.id+' '+t.title,id)).join('');
    const f=editor('关联已有任务',sel('关联方式','kind',option('related','普通关联 · 互相参考')+option('before','必需输入 · 采用上游成果后才能提交'))+
      sel('任务 A','src',opts(src))+
      '<div class="wfPreview" hidden></div>'+sel('任务 B','dst',opts(dst))+
      input('用途（选填）','purpose','','text',false,'例如　两项任务对应同一批订单')+
      '<p class="wfHelp"></p>','确认关联',p=>{
        if(p.kind==='before')validateWire(+p.src,+p.dst,S.links);
        return send({action:'connect',...payload(+p.src,+p.dst),kind:p.kind,purpose:p.purpose},
          p.kind==='related'?'已建立普通关联':'已设为必需输入');
      });
    const sync=()=>{
      const a=task(f.elements.src.value),required=f.elements.kind.value==='before';
      for(const op of f.elements.dst.options)op.disabled=+op.value===a.id;
      if(f.elements.dst.selectedOptions[0]?.disabled)f.elements.dst.value=[...f.elements.dst.options].find(o=>!o.disabled)?.value||'';
      const b=task(f.elements.dst.value),preview=f.querySelector('.wfPreview');
      f.elements.src.parentElement.firstChild.textContent=required?'上游任务 · 提供交付物':'任务 A';
      f.elements.dst.parentElement.firstChild.textContent=required?'下游任务 · 接收成果':'任务 B';
      preview.hidden=!required;
      preview.innerHTML=ic('Box')+esc(a.deliverable)+(deadlines.at(a.due)>deadlines.at(b.due)&&open(a)?'<p class="warning">上游截止晚于下游，请协调交付时间。</p>':'');
      f.querySelector('.wfHelp').textContent=!required?'两项任务可以互相查看，不影响提交，也不会创建新任务。':
        !open(b)?'已送审或已完成的任务不能新增必需输入。':'上游完成后，下游负责人需确认采用该版本才能提交。附件沿用原权限。';
      f.querySelector('.footer .primary').disabled=required&&!open(b);
    };
    f.onchange=sync;sync();
  }
  function inspect(edge){
    const {src,dst,kind,purpose}=edge;
    const a=graph.nodes.find(n=>n.id===src),b=graph.nodes.find(n=>n.id===dst);
    const pair='<div class="wfPreview"><b>'+esc(a.title)+'</b>'+(kind==='related'?'　↔　':'<p>'+esc(a.deliverable)+'</p>'+ic('ArrowDown'))+'<b>'+esc(b.title)+'</b></div>';
    if(template()){
      const handoff=edge.handoff!==false;
      const f=editor('上游完成后',pair+
        sel('触发规则','rule',option('input','创建下游任务，并把成果作为必需输入',handoff?'input':'')+option('order','仅触发下游任务',handoff?'':'order'))+
        '<p class="wfHelp"></p>'+area('用途（选填）','purpose',purpose,false),'应用规则',
        p=>{
          if(p.purpose.length>300)throw Error('用途最多 300 字');
          edge.handoff=p.rule==='input';edge.purpose=p.purpose.trim();mark();close();render();
        },{extra:btn('移除连线','wf-unwire',draft.edges.indexOf(edge),'wfRed')});
      f.elements.rule.onchange=()=>{f.querySelector('.wfHelp').textContent=f.elements.rule.value==='input'?
        '下游负责人提交前需要确认采用上游成果。若有多个上游，全部完成后才创建下游任务。':
        '只等待上游完成，不要求下游采用该成果。若有多个上游，仍要等全部完成。'};
      f.elements.rule.onchange();
      return;
    }
    if(mode==='runs')return pop(edge.handoff?'触发并传递成果':'仅触发',pair+'<p>'+esc(purpose)+'</p>');
    const title={before:'必需输入',part:'子任务与上级',related:'普通关联',used:'已采用成果'}[kind];
    const desc=pair+'<p>'+esc(purpose)+'</p>'+btn('查看任务','task',dst,'ghost','ArrowUpRight');
    if(kind==='used'||kind!=='related'&&(!open(b)||kind==='part'&&!open(a)))
      return pop(title,desc+'<p>已提交的交付依据和采用记录会保留。</p>');
    editor(title,desc+'<p>解除后，原任务、成果和采用记录都会保留。</p>',
      '解除关联',()=>send({action:'disconnect',kind,...payload(src,dst)},'已解除关联'));
  }
  const ref=()=>({id:draft.id,version:draft.version});
  const options=()=>[['manual','手动启动'],['once','指定时间触发一次'],['daily','每日'],['weekly','每周'],['interval','自定义周期']]
    .map(([k,name])=>option(k,name,draft.schedule.kind)).join('');
  function scheduleFields(){
    const rule=draft.schedule,start=rule.start||tomorrow()+'T09:00';
    return `<div class="pair">${input('流程名称','name',draft.name)}${sel('触发方式','kind',options())}</div>
      <div class="wfSchedule">
        <div class="wfDates">${input('首次派发日期','day',start.slice(0,10),'date')}
          ${input('北京时间','time',start.slice(11),'time')}
          <label>每隔几天<input type="number" name="days" min="1" max="365" value="${rule.kind==='interval'?rule.days:3}" required></label>
          ${sel('每周几','weekday',[1,2,3,4,5,6,0].map(i=>option(i,'周'+week[i],new Date(start+'Z').getUTCDay())).join(''))}
        </div>
        <label class="check"><input type="checkbox" name="enabled" ${draft.nextAt?'checked':''}>启用定时派发</label>
        <p id="wfNext"></p>
      </div>`;
  }
  function scheduleForm(f){
    const m=f.elements;
    function rule(){
      const kind=m.kind.value;
      if(kind==='manual')return {kind};
      const date=new Date(m.day.value+'T00:00Z');
      if(!Number.isFinite(+date)||!m.time.value)return;
      if(kind==='weekly')date.setUTCDate(date.getUTCDate()+(7+(+m.weekday.value)-date.getUTCDay())%7);
      return {kind,start:date.toISOString().slice(0,10)+'T'+m.time.value,days:kind==='interval'?+m.days.value:kind==='weekly'?7:1};
    }
    function update(e){
      const manual=m.kind.value==='manual';
      f.querySelector('.wfSchedule').hidden=manual;
      for(const [el,visible] of [[m.days,m.kind.value==='interval'],[m.weekday,m.kind.value==='weekly']]){
        el.closest('label').hidden=!visible;el.disabled=!visible;
      }
      m.day.disabled=m.time.disabled=manual;
      if(manual)m.enabled.checked=false;
      if(e?.target===m.weekday||e?.target===m.kind){
        if(m.kind.value==='weekly'&&rule())m.day.value=rule().start.slice(0,10);
      }
      if(e?.target===m.day&&m.day.value)m.weekday.value=new Date(m.day.value+'T00:00Z').getUTCDay();
      const next=rule();
      let preview='仅保存计划，当前不会自动派发。';
      if(next?.kind==='once'&&m.enabled.checked){
        preview=next.start>S.now?'将在 '+shortTime(next.start)+' 触发一次。':'请选择将来的时间。';
      }else if(!manual&&m.enabled.checked&&next&&next.days>=1&&next.days<=365&&Number.isInteger(next.days)){
        const start=Date.parse(next.start+'Z'),ms=next.days*86400000;
        const at=start+Math.max(0,Math.floor((Date.parse(S.now+'Z')-start)/ms)+1)*ms;
        preview=cadence(next)+' · 预计下次 '+shortTime(new Date(at).toISOString())+'。每期启动一次流程，停机后只补最近一期。';
      }
      f.querySelector('#wfNext').textContent=preview;
      f.querySelector('.footer .primary').textContent=m.enabled.checked?'保存并启用':draft.nextAt?'保存并暂停':'保存模板';
    }
    f.oninput=update;
    update();
    return rule;
  }
  function settings(){
    if(!draft.nodes.length)return notify('请先添加至少一项任务');
    const f=editor('触发与分工',scheduleFields()+'<b>任务分工 · 时限从各自派发时算起</b>'+assignments(draft.nodes)+
      '<p>每项任务可单独勾选验收。启动或启用定时前，请补齐负责人。变更只影响后续派发。</p>',
      '保存模板',(p,fd)=>{
        const enabled=fd.has('enabled');
        const def={...draft,name:p.name.trim(),schedule:rule(),nodes:assigned(draft.nodes,p,enabled)};
        return send({action:'save',...ref(),definition:def,enabled},draft.nextAt?'已保存并暂停定时派发':'模板已保存');
      },{large:true});
    const rule=scheduleForm(f);
  }
  function start(){
    if(!draft.nodes.length)return notify('请先添加至少一项任务');
    const requestId=crypto.randomUUID(),save=dirty||!draft.id,roots=initial(draft);
    const tip=!draft.id?'本次会一并保存流程及分工。':(save?'会保存画布上的改动。':'')+'本次临时调整分工只对这一次有效。';
    const active=draft.nextAt?'定时触发仍会继续。':'本次启动不会启用定时触发。';
    const caseFlow=draft.preset==='case'||draft.name.includes('售后');
    const f=editor('启动「'+draft.name+'」',
      input(caseFlow?'售后单号或问题简称':'本次名称','label',caseFlow?'':shortTime(S.now),'text',true,caseFlow?'例如　SH-001':'例如　12 月第 3 周')+
      area('本次输入说明（选填，团队可见）','note','',false,'只填写本次处理所需的信息，请勿录入客户隐私。')+
      '<div class="wfPreview">立即创建　'+roots.map(n=>esc(n.title)).join('、')+
        (roots.length<draft.nodes.length?'<p>其余 '+(draft.nodes.length-roots.length)+' 项等上游全部完成后再创建，时限从各自派发时起算。</p>':'')+'</div>'+
      assignments(draft.nodes,true)+'<p>'+tip+active+'</p>',
      '启动并派发 '+roots.length+' 项',p=>{
        const nodes=assigned(draft.nodes,p,true);
        return send({action:'start',...ref(),request:requestId,label:p.label,note:p.note,
          ...(save?{definition:draft.id?draft:{...draft,nodes},enabled:!!draft.nextAt}:{}),
          assignments:nodes.map(({id,owner,reviewer})=>({id,owner,reviewer}))});
      },{large:true});
    f.elements.label.maxLength=48;f.elements.note.maxLength=1600;
  }
  function manageRun(action){
    const run=graph.run,pending=run.nodes.filter(n=>!n.task);
    const ref={run:run.id,revision:run.revision};
    if(action==='stop')return editor('停止本次后续派发',
      '<p>「'+esc(run.label)+'」还有 '+pending.length+' 项未触发，确认停止后不会再创建。已派发的任务继续执行，其他批次和定时计划不受影响。</p>',
      '确认停止',()=>send({action,...ref,confirmed:true},'本次后续派发已停止'));
    editor('修正本次待派发任务','<p>由你接手本次后续派发。只调整尚未创建的任务，已派发任务和其他批次不变。</p>'+
      assignments(pending,true),'确认并重试',p=>send({action,...ref,assignments:assigned(pending,p,true).map(({id,owner,reviewer})=>({id,owner,reviewer}))},
        '本次派发已恢复'),{large:true});
  }
  function finder(){
    pop('定位任务',input('搜索当前画布','query','','search',false,'任务名称、编号或负责人')+'<div class="wfResults"></div>');
    const q=dialog.querySelector('[name=query]');
    q.oninput=()=>{
      const key=q.value.trim().toLowerCase();
      const matches=graph.nodes.filter(t=>('#'+t.id+' '+t.title+' '+fullName(personOf(t.owner))).toLowerCase().includes(key));
      dialog.querySelector('.wfResults').innerHTML=matches.map(t=>btn('#'+t.id+'　'+t.title+' · '+preferred(personOf(t.owner)),'wf-locate',t.id,'ghost')).join('')||empty('没有匹配的任务','Search');
    };
    q.oninput();q.focus();
  }
  function click(action,id){
    if(!me?.manager||page!=='workflows'||!state())return;
    if(['plus','minus','fit','layout','reset','cancel'].includes(action))return canvas[action]();
    canvas?.cancel();
    switch(action){
      case 'tab':
        if(mode===id)return;
        mode=id;clearCanvas();return render();
      case 'find':return finder();
      case 'locate':close();return canvas.center(+id);
      case 'connect':return connect();
      case 'new':return chooser();
      case 'preset':
        if(id==='extract')return extract(true);
        if(!canReplace())return;
        if(id==='empty'){
          return editor('新建流程',input('流程名称','name','','text',true,'例如　每日发货核对')+
            '<p>先添加任务和交付物，再通过连线指定上下游。保存模板时可以设置派发周期。</p>','创建草稿',p=>{
              if(!p.name.trim()||p.name.trim().length>60)throw Error('请填写 60 字以内的流程名称');
              fresh({name:p.name.trim(),schedule:{kind:'manual'},nodes:[],edges:[]},true);
              close();render();nodeForm();
            });
        }
        fresh(example(id));close();return render();
      case 'extract':return extract();
      case 'add':return nodeForm();
      case 'remove':
        return editor('从模板中移除任务','<p>将移除「'+esc(byId(+id).title)+'」和与它相连的线。已派发的任务不受影响。</p>','确认移除',()=>{
          draft.nodes=draft.nodes.filter(n=>n.id!==+id);draft.edges=draft.edges.filter(e=>e.src!==+id&&e.dst!==+id);
          mark();relayout();close();render();
        });
      case 'unwire':draft.edges.splice(+id,1);mark();close();render();return;
      case 'save':case 'settings':return settings();
      case 'start':return start();
      case 'retry':case 'stop':return manageRun(action);
      case 'more':return pop('流程操作','<div class="wfMore">'+btn('流程名称、周期和分工','wf-settings','','ghost','Settings')+
        btn('另存为新流程','wf-copy','','ghost','Layers3')+
        (dirty?btn('放弃未保存的修改','wf-discard','','ghost','RefreshCcw'):'')+
        (draft.id?btn('归档流程','wf-archive','','wfRed','Archive'):'')+'</div>');
      case 'discard':
        if(!canReplace())return;
        fresh(state().templates.find(t=>t.id===draft.id)||example(draft.preset||'case'));close();return render();
      case 'copy':
        fresh({name:draft.name.slice(0,55)+' · 副本',schedule:draft.schedule,nodes:draft.nodes,edges:draft.edges},true);
        close();render();return settings();
      case 'pause':case 'archive':{
        const archive=action==='archive';
        if(!canReplace())return;
        return editor(archive?'归档流程':'暂停定时派发','<p>「'+esc(draft.name)+'」将停止定时派发。'+
          (archive?'模板从可用列表移除。':'可在触发与分工里重新启用。')+'已启动的流程会继续运行。</p>',
          archive?'确认归档':'确认暂停',()=>send({action,...ref()},archive?'模板已归档':'已暂停定时派发'));
      }
    }
  }
  return {view,mount,click,reset,busy:()=>page==='workflows'&&canvas?.busy()};
})();
