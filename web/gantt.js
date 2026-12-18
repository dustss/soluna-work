// Work with Beijing wall-clock values on a uniform scale, independent of the browser's time zone.
const ganttPage=(()=>{
  const day=86400000;
  const instant=value=>typeof value==='string'?Date.parse(value+'Z'):NaN;
  const midnight=time=>Math.floor(time/day)*day;
  const md=d=>(d.getUTCMonth()+1)+'/'+d.getUTCDate();
  const kinds={overdue:'已逾期',today:'今日截止',later:'后续截止'};

  function interval(t){
    const start=instant(t.created),end=instant(deadlines.at(t.due));
    return {t,start,end,valid:Number.isFinite(start)&&Number.isFinite(end)&&end>=start,
      kind:late(t)?'overdue':deadlines.day(t.due)===date()?'today':'later'};
  }

  // Bound the number of ticks, even when a single deadline is years away.
  // Every bar uses elapsed time, including across months of differing lengths.
  function scale(items,now,capacity){
    let first=now,last=now;
    for(const item of items)if(item.valid){
      first=Math.min(first,item.start);
      last=Math.max(last,item.end);
    }
    let start=midnight(first),end=midnight(last)+day;
    const days=(end-start)/day,cells=[];
    if(days<=capacity*14){
      const step=days===1?1/6:days===2?1/3:[1,2,3,7,14].find(n=>days<=capacity*n);
      const width=day*step;
      end=start+Math.ceil((end-start)/width)*width;
      for(let a=start;a<end;a+=width){
        const d=new Date(a),b=a+width,active=a<=now&&now<b;
        const label=step<1?[md(d),d.getUTCHours()+'–'+(d.getUTCHours()+step*24)+'时']:
          step===1?[md(d),active?'今天':'周'+'日一二三四五六'[d.getUTCDay()]]:[md(d),'至 '+md(new Date(b-day))];
        cells.push({a,b,label,active,weekend:step===1&&[0,6].includes(d.getUTCDay())});
      }
    }else{
      const from=new Date(start),to=new Date(end-1);
      const months=(to.getUTCFullYear()-from.getUTCFullYear())*12+to.getUTCMonth()+1;
      const step=[1,3,6,12].find(n=>Math.ceil(months/n)-Math.floor(from.getUTCMonth()/n)<=capacity)
        ||12*Math.ceil(months/(capacity*12));
      from.setUTCDate(1);
      from.setUTCMonth(Math.floor(from.getUTCMonth()/step)*step);
      start=from.getTime();
      while(from.getTime()<end){
        const a=from.getTime(),year=from.getUTCFullYear(),month=from.getUTCMonth()+1;
        from.setUTCMonth(from.getUTCMonth()+step);
        const b=from.getTime();
        const label=[year+'年',step>12?'至 '+(year+step/12-1):step===12?'全年':
          step===1?month+'月':month+'–'+(month+step-1)+'月'];
        cells.push({a,b,label,active:a<=now&&now<b});
      }
      end=from.getTime();
    }
    return {start,end,cells,percent:time=>(time-start)*100/(end-start)};
  }

  function axis({cells,percent},now){
    let grid='',labels='';
    for(const {a,b,label,active,weekend} of cells){
      const x=percent(a),width=percent(b)-x,mid=x+width/2;
      if(active||weekend)grid+='<rect class="'+(active?'ganttCurrent':'ganttWeekend')+'" x="'+x+'%" width="'+width+'%" height="100%"/>';
      if(x)grid+='<line class="ganttTick" x1="'+x+'%" x2="'+x+'%" y2="100%"/>';
      labels+=`<text x="${mid}%" y="24" class="${active?'ganttActive':''}">${label[0]}</text>
        <text x="${mid}%" y="44" class="ganttSub ${active?'ganttActive':''}">${label[1]}</text>`;
    }
    const x=percent(now)+'%';
    return `<defs><g id="ganttGrid">${grid}</g>
      <line id="ganttNow" x1="${x}" x2="${x}" y2="100%"/></defs>
      <use href="#ganttGrid"/>${labels}<circle class="ganttMarker" cx="${x}" cy="100%" r="4"/>`;
  }

  function row({t,start,end,valid,kind},percent){
    const created=t.created,due=deadlines.at(t.due);
    const crossYear=[created,due].some(v=>v&&v.slice(0,4)!==date().slice(0,4));
    const time=value=>value?value.slice(crossYear?0:5,16).replace('T',' ').replaceAll('-','/'):'未记录';
    const caption=`#${t.id} ${t.title}\n负责人 ${fullName(personOf(t.owner))} · ${kinds[kind]}\n创建 ${created?.replace('T',' ')||'未记录'}\n提交截止 ${due?.replace('T',' ')||'未记录'}（北京时间）`;
    const width=percent(end)-percent(start);
    const bar=valid?`<rect class="ganttBar" x="${percent(start)}%" width="${width}%" y="-9" height="18" rx="5"/>
      ${width<1?`<line class="ganttEnd" x1="${percent(end)}%" x2="${percent(end)}%" y1="-6" y2="6"/>`:''}`:'';
    return `<button type="button" class="ganttRow ${kind}" data-a="task" data-id="${t.id}" title="${esc(caption)}" aria-label="${esc(caption)}">
      <span class="ganttInfo">
        <span class="ganttTask"><b>${esc(t.title)}</b>
          <small><time>${esc(time(created))}</time> → <time>${esc(time(due))}</time></small></span>
        <span class="ganttOwner">${avatar(t.owner)}<span>${nameOf(t.owner)}</span></span>
      </span>
      <span class="ganttPlot"><svg class="ganttLane" aria-hidden="true">
        <use href="#ganttGrid"/><svg y="50%" height="1" overflow="visible">${bar}</svg>
        <use href="#ganttNow"/>${valid?'':'<text x="50%" y="55%">请核对任务时间</text>'}
      </svg></span>
    </button>`;
  }

  function view(){
    if(!me.manager||S.employeeView)return '';
    return '<section class="gantt" aria-label="全员进行中任务甘特图"></section>';
  }

  function chart(items){
    if(!items.length)return '<div class="card ganttEmpty">'+empty('全员暂无进行中的任务','CalendarDays')+'</div>';
    const legend=Object.entries(kinds).map(([key,label])=>`<span class="${key}">${label} <b>${items.filter(r=>r.kind===key).length}</b></span>`).join('');
    return `<div class="ganttSummary">
        <div><h1>全员进行中任务 <span>${items.length} 项</span></h1>
          <p>创建时间 → 提交截止 <span>·</span> 按截止时间排序</p></div>
        <div class="ganttLegend">${legend}</div>
      </div>
      <div class="card ganttCard">
        <div class="ganttScroll">
          <div class="ganttHead">
            <div class="ganttInfo"><b>任务名称</b><b>负责人</b></div>
            <svg class="ganttAxis" aria-hidden="true"></svg>
          </div>
          <div class="ganttRows"></div>
        </div>
        <div class="ganttFoot"><span>北京时间 ${esc(S.now.slice(0,16).replace('T',' '))}</span>点击任务查看详情</div>
      </div>`;
  }

  function mount(top){
    const panel=$('.gantt');
    if(!panel)return;
    const items=S.tasks.filter(t=>taskInTab(t,'doing')).map(interval)
      .sort((a,b)=>a.end-b.end||a.start-b.start||a.t.id-b.t.id);
    panel.innerHTML=chart(items);
    if(!items.length)return;
    const now=instant(S.now),header=$('.ganttAxis'),list=$('.ganttRows');
    let columns=0;
    function draw(){
      if(!header.isConnected)return observer.disconnect();
      const capacity=Math.max(6,Math.floor(header.clientWidth/46));
      if(columns===capacity)return;
      columns=capacity;
      const range=scale(items,now,capacity);
      header.innerHTML=axis(range,now);
      list.innerHTML=items.map(item=>row(item,range.percent)).join('');
    }
    const observer=new ResizeObserver(draw);
    draw();
    $('.ganttScroll').scrollTop=top||0;
    observer.observe(header);
  }
  return {view,mount,scale};
})();
if(typeof module!=='undefined')module.exports=ganttPage;
