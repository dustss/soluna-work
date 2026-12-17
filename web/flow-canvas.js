// All coordinates are in graph space. Only the viewport transform changes on pan/zoom.
const flowCanvas=(()=>{
  const W=226,H=130,DX=W+80,DY=H+30;
  function layout(nodes,edges,columns,vertical){
    const adjacent=new Map(),out=new Map(),incoming=new Map();
    for(const {id} of nodes){adjacent.set(id,[]);out.set(id,[]);incoming.set(id,0)}
    for(const {src,dst,kind} of edges){
      adjacent.get(src).push(dst);
      adjacent.get(dst).push(src);
      if(kind==='related')continue;
      out.get(src).push(dst);
      incoming.set(dst,incoming.get(dst)+1);
    }
    const points=new Map(),rank=new Map();
    const loose=nodes.filter(n=>!adjacent.get(n.id).length).map(n=>n.id);
    let y=0;
    for(const {id} of nodes){
      if(!adjacent.get(id).length)continue;
      if(points.has(id))continue;
      const group=new Set([id]);
      for(const key of group)for(const other of adjacent.get(key))group.add(other);
      const queue=[...group].filter(key=>!incoming.get(key));
      const roots=new Set(queue);
      for(const key of queue){
        for(const child of out.get(key)){
          rank.set(child,Math.max(rank.get(child)||0,(rank.get(key)||0)+1));
          incoming.set(child,incoming.get(child)-1);
          if(!incoming.get(child))queue.push(child);
        }
      }
      // Put short branches next to their first consumer. Otherwise a direct
      // child of a deep parent can be hidden behind its longer siblings.
      for(let i=queue.length-1;i>=0;i--){
        const key=queue[i],children=out.get(key);
        if(children.length)rank.set(key,Math.min(...children.map(child=>rank.get(child)))-1);
      }
      const levels=[];
      for(const key of group){
        const col=rank.get(key)||0;
        (levels[Math.max(0,col)]??=[]).push(key);
      }
      // A group containing only references still gets distinct horizontal lanes.
      if(levels.length===1&&levels[0].length>1)levels.push(levels[0].splice(Math.ceil(levels[0].length/2)));
      const rows=Math.max(...levels.map(level=>level.length));
      if(rows>=4&&levels[0].length<rows)levels[0].push(...loose.splice(0,rows-levels[0].length));
      levels.forEach((col,i)=>{
        if(i)col.sort((a,b)=>Number(roots.has(a))-Number(roots.has(b)));
        col.forEach((key,j)=>{
          const row=j+(rows-col.length)/2;
          points.set(key,vertical?{x:row*(W+30),y:y+i*(H+60)}:{x:i*DX,y:y+row*DY});
        });
      });
      y+=(vertical?levels.length*(H+60):rows*DY)+14;
    }
    loose.forEach((id,i)=>points.set(id,{x:i%columns*DX,y:y+Math.floor(i/columns)*DY}));
    return points;
  }

  function surface(){
    return `<div class="wfViewport" tabindex="0" role="region" aria-label="任务画布，可拖动空白处或用方向键移动">
      <div class="wfScene">
        <svg class="wfPaths" width="1" height="1" aria-label="任务连线">
          <defs>${['before','part','order','used'].map(k=>`<marker id="wf-${k}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="wfArrow ${k}" d="M0 0L10 5L0 10L2 5Z"/></marker>`).join('')}</defs>
          <g class="wfWires"></g><path class="wfRubber" hidden></path>
        </svg>
        <div class="wfNodes"></div>
      </div>
    </div>
    <div class="wfPending" hidden role="status"><span></span>${btn('取消','wf-cancel','','ghost','X')}</div>
    <div class="wfZoom">
      <button type="button" data-a="wf-minus" title="缩小" aria-label="缩小">−</button>
      <button type="button" data-a="wf-reset" title="恢复原始大小" aria-label="恢复原始大小" class="wfScale">100%</button>
      <button type="button" data-a="wf-plus" title="放大" aria-label="放大">＋</button><i></i>
      ${ico('适应画布','wf-fit','LayoutGrid')}${ico('自动布局','wf-layout','RefreshCw')}
    </div>`;
  }
  function bezier(x,y,u,v){
    const bend=Math.max(44,Math.min(160,Math.abs(u-x)*.47));
    if(u-x>12)return `M${x} ${y}C${x+bend} ${y} ${u-bend} ${v} ${u} ${v}`;
    const mid=Math.abs(v-y)>H?(y+v)/2:Math.min(y,v)-H/2-18;
    return `M${x} ${y}C${x+52} ${y} ${x+52} ${mid} ${x+12} ${mid}L${u-12} ${mid}C${u-52} ${mid} ${u-52} ${v} ${u} ${v}`;
  }
  function mount({nodes,edges,card,edit,wire,inspect,moved,view,emptyText,readonly}){
    const box=$('.wfViewport'),scene=$('.wfScene'),rubber=$('.wfRubber'),pendingEl=$('.wfPending');
    const titles=new Map(nodes.map(n=>[n.id,n.title]));
    const vertical=box.clientWidth<600;
    box.classList.toggle('verticalFlow',vertical);
    if(view.vertical!==vertical){view.z=0;view.positions=null;view.vertical=vertical}
    const auto=()=>layout(nodes,edges,vertical?1:Math.max(2,Math.min(5,Math.round(box.clientWidth/DX))),vertical);
    const wirePath=(a,b)=>vertical
      ?bezier(a.y+H+5,a.x+W/2,b.y-8,b.x+W/2)
      :bezier(a.x+W+5,a.y+H/2,b.x-8,b.y+H/2);
    // The same Bézier routing in transposed axes for a narrow screen.
    if(vertical)box.querySelector('.wfPaths').style.transform='matrix(0,1,1,0,0,0)';
    let points=auto(),drag=null,pending=null;
    const port=(n,side)=>`<button class="wfPort ${side}" data-port="${side}" aria-label="${esc(n.title)}的${side==='out'?'输出':'输入'}" title="${side==='out'?'从这里拖出交付物，或点击后选择下游':'接收上游成果，或点击后选择上游'}"></button>`;
    $('.wfNodes').innerHTML=nodes.map(n=>`<div class="wfNode" data-node="${n.id}">
      <button type="button" class="wfCard" title="${esc(n.title)}\n${esc(n.deliverable)}">${card(n)}</button>
      ${readonly?'':port(n,'in')+port(n,'out')}</div>`).join('');
    if(!nodes.length)box.insertAdjacentHTML('beforeend',emptyText);
    const cards=new Map([...box.querySelectorAll('.wfNode')].map(el=>[+el.dataset.node,el]));
    const names={before:'必需输入',part:'子任务',related:'普通关联',used:'已采用成果',order:'仅触发'};
    $('.wfWires').innerHTML=edges.map(({src,dst,handoff,kind=handoff===false?'order':'before',purpose},i)=>{
      const desc=names[kind]+' · '+titles.get(src)+' → '+titles.get(dst)+(purpose?' · '+purpose:'');
      return `<g class="wfWire ${kind}" data-edge="${i}" role="button" tabindex="0" aria-label="${esc(desc)}"><title>${esc(desc)}</title><path class="wfHit"/><path class="wfStroke" ${kind==='related'?'':'marker-end="url(#wf-'+kind+')"'} /></g>`;
    }).join('');
    const wires=[...box.querySelectorAll('.wfWire')];
    function place(id){
      const {x,y}=points.get(id);
      cards.get(id).style.transform='translate('+x+'px,'+y+'px)';
    }
    function draw(id){
      edges.forEach(({src,dst},i)=>{
        if(id&&id!==src&&id!==dst)return;
        const a=points.get(src),b=points.get(dst);
        const path=wirePath(a,b);
        for(const p of wires[i].querySelectorAll('path'))p.setAttribute('d',path);
      });
    }
    function renderPoints(){for(const id of cards.keys())place(id);draw()}
    for(const n of nodes){
      const saved=view.positions?.get(n.id)??(vertical?{}:n);
      if(Number.isFinite(saved.x)&&Number.isFinite(saved.y))points.set(n.id,{x:saved.x,y:saved.y});
    }
    renderPoints();
    function transform(){
      const {x,y,z}=view;
      scene.style.transform=`translate(${x}px,${y}px) scale(${z})`;
      box.style.backgroundPosition=x+'px '+y+'px';
      box.style.backgroundSize=22*z+'px '+22*z+'px';
      $('.wfScale').textContent=Math.round(z*100)+'%';
    }
    function fit(initial=false){
      const all=[...points.values()],bw=box.clientWidth,bh=box.clientHeight;
      if(!all.length){Object.assign(view,{z:1,x:0,y:0});transform();return}
      const xs=all.map(p=>p.x),ys=all.map(p=>p.y);
      const x=Math.min(...xs),y=Math.min(...ys),w=Math.max(...xs)+W-x,h=Math.max(...ys)+H-y;
      const inset=vertical?16:32;
      const z=Math.max(initial?(vertical?.66:.74):.12,Math.min(1,(bw-2*inset)/w,(bh-78)/h));
      Object.assign(view,{z,x:Math.max(inset,(bw-w*z)/2)-x*z,y:Math.max(20,(bh-40-h*z)/2)-y*z});
      transform();
    }
    function zoom(z,x=box.clientWidth/2,y=box.clientHeight/2){
      z=Math.min(1.65,Math.max(.12,z));
      view.x=x-(x-view.x)*z/view.z;
      view.y=y-(y-view.y)*z/view.z;
      view.z=z;transform();
    }
    function center(id){
      const p=points.get(id);
      if(!p)return;
      const z=Math.max(.9,view.z);
      Object.assign(view,{z,x:box.clientWidth/2-(p.x+W/2)*z,y:box.clientHeight/2-(p.y+H/2)*z});
      transform();
      cards.get(id).querySelector('.wfCard').focus({preventScroll:true});
    }
    const remember=()=>{
      view.positions=points;
      if(!vertical)moved([...points].map(([id,p])=>({id,x:Math.round(p.x),y:Math.round(p.y)})));
    };
    function cancel(){
      pending=null;
      pendingEl.hidden=true;
      box.classList.remove('connecting');
      rubber.setAttribute('hidden','');
      for(const el of cards.values())el.classList.remove('source','target');
    }
    function begin(id,side){
      cancel();
      pending={id,side};
      cards.get(id).classList.add('source');
      box.classList.add('connecting');
      pendingEl.hidden=false;
      pendingEl.querySelector('span').textContent=side==='out'?'点击要接收成果的下游任务':'点击提供成果的上游任务';
    }
    function finish(id){
      if(!pending)return;
      const start=pending;
      cancel();
      if(id&&id!==start.id)wire(...(start.side==='out'?[start.id,id]:[id,start.id]));
    }
    function activate(el){
      const node=el?.closest('[data-node]'),edge=el?.closest('[data-edge]');
      const id=+node?.dataset.node;
      if(pending)return finish(id);
      if(el?.dataset.port)return begin(id,el.dataset.port);
      if(node)return edit(id);
      if(edge)return inspect(edges[+edge.dataset.edge]);
    }
    const coord=e=>{
      const rect=box.getBoundingClientRect();
      return {x:(e.clientX-rect.left-view.x)/view.z,y:(e.clientY-rect.top-view.y)/view.z};
    };
    function line(e){
      if(!pending)return;
      const p=points.get(pending.id),q=coord(e);
      const path=vertical?(pending.side==='out'?bezier(p.y+H,p.x+W/2,q.y,q.x):bezier(q.y,q.x,p.y,p.x+W/2)):
        (pending.side==='out'?bezier(p.x+W,p.y+H/2,q.x,q.y):bezier(q.x,q.y,p.x,p.y+H/2));
      rubber.setAttribute('d',path);
      rubber.removeAttribute('hidden');
      const hit=document.elementFromPoint(e.clientX,e.clientY)?.closest('.wfNode');
      const prev=box.querySelector('.target');
      if(prev!==hit){prev?.classList.remove('target');hit?.classList.add('target')}
    }
    box.onpointerdown=e=>{
      if(saving||e.button!==0||!e.isPrimary||!nodes.length)return;
      const el=e.target,node=el.closest('.wfNode'),id=+node?.dataset.node;
      if(el.closest('[data-a]'))return;
      const type=pending?'end':el.dataset.port?'link':node?'move':el.closest('.wfWire')?'edge':'pan';
      drag={type,id,el,startX:e.clientX,startY:e.clientY,px:view.x,py:view.y,p:points.get(id),pointer:e.pointerId};
      box.setPointerCapture(e.pointerId);
    };
    box.onpointermove=e=>{
      if(!drag){line(e);return}
      if(e.pointerId!==drag.pointer)return;
      const dx=e.clientX-drag.startX,dy=e.clientY-drag.startY;
      if(!drag.moving&&Math.hypot(dx,dy)<5)return;
      if(!drag.moving){
        drag.moving=true;
        if(drag.type==='link')begin(drag.id,drag.el.dataset.port);
        if(drag.type==='move')cards.get(drag.id).classList.add('dragging');
        if(drag.type==='pan')box.classList.add('panning');
      }
      if(pending)return line(e);
      if(drag.type==='move'){
        const snap=v=>Math.round(v/4)*4;
        points.set(drag.id,{x:snap(drag.p.x+dx/view.z),y:snap(drag.p.y+dy/view.z)});
        place(drag.id);draw(drag.id);
      }else if(drag.type==='pan'){
        view.x=drag.px+dx;view.y=drag.py+dy;transform();
      }
    };
    function stop(e){
      if(!drag||e.pointerId!==drag.pointer)return;
      const d=drag;drag=null;
      box.classList.remove('panning');
      cards.get(d.id)?.classList.remove('dragging');
      if(e.type==='pointercancel'){cancel();if(d.type==='move'){points.set(d.id,d.p);renderPoints()}return}
      if(!d.moving)return activate(d.el);
      if(pending)return finish(+document.elementFromPoint(e.clientX,e.clientY)?.closest('.wfNode')?.dataset.node);
      if(d.type==='move')remember();
    }
    box.onpointerup=box.onpointercancel=stop;
    box.onclick=e=>{if(e.detail===0&&!saving)activate(e.target)};
    box.onkeydown=e=>{
      if(e.key==='Escape')cancel();
      if(e.target.closest('[data-edge]')&&[' ','Enter'].includes(e.key)){e.preventDefault();activate(e.target)}
      const dir={ArrowLeft:[1,0],ArrowUp:[0,1],ArrowRight:[-1,0],ArrowDown:[0,-1]}[e.key];
      if(dir){e.preventDefault();view.x+=dir[0]*70;view.y+=dir[1]*70;transform()}
    };
    box.onfocusin=e=>{
      if(drag)return;
      const node=e.target.closest('.wfNode');
      if(!node)return;
      const rect=node.getBoundingClientRect(),frame=box.getBoundingClientRect();
      if(rect.left<frame.left||rect.right>frame.right||rect.top<frame.top||rect.bottom>frame.bottom){
        const p=points.get(+node.dataset.node);
        view.x=box.clientWidth/2-(p.x+W/2)*view.z;view.y=box.clientHeight/2-(p.y+H/2)*view.z;transform();
      }
    };
    box.addEventListener('wheel',e=>{
      if(!nodes.length)return;
      e.preventDefault();
      if(e.ctrlKey||e.metaKey){
        const r=box.getBoundingClientRect();
        zoom(view.z*Math.exp(-e.deltaY*.008),e.clientX-r.left,e.clientY-r.top);
      }else{
        view.x-=e.shiftKey?e.deltaY:e.deltaX;view.y-=e.shiftKey?0:e.deltaY;transform();
      }
    },{passive:false});
    if(view.z)transform();else fit(true);
    return {busy:()=>!!(drag||pending),center,cancel,fit:()=>fit(),reset:()=>zoom(1),plus:()=>zoom(view.z*1.18),
      minus:()=>zoom(view.z/1.18),layout:()=>{cancel();points=auto();renderPoints();remember();fit(true)}};
  }
  return {surface,mount};
})();
