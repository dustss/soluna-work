// This view never posts an action. A link opens a normal authenticated form
// in the app, where the current version, role and submission rules apply.
(()=>{
  const query=new URLSearchParams(location.search);
  const inside=/wxwork/i.test(navigator.userAgent);
  const embedded=inside||query.has('m');
  const list=document.querySelector('ol'),empty=document.querySelector('#empty');
  const doing=document.querySelector('#doing'),review=document.querySelector('#review');
  const labels={progress:'记进展',detail:'看详情',complete:'去完成',review:'提交验收',self:'清单自验'};
  let previous='',reading=false,attempted=query.has('checked');
  const shown=n=>String(n);
  function link(entry){
    const url=location.origin+'/?entry='+entry;
    return embedded?'wxwork://openurl?url='+encodeURIComponent(url):url;
  }
  for(const a of document.querySelectorAll('[data-entry]'))a.href=link(a.dataset.entry);
  function fallback(){
    for(const [key,target] of [['d',doing],['r',review]]){
      const value=query.get(key);
      target.textContent=/^\d{1,8}$/.test(value)?shown(+value):'–';
    }
    previous='';
    list.replaceChildren();list.hidden=true;empty.hidden=false;
    empty.href=link('doing');
    empty.textContent='打开手头任务';
  }
  function row(item,index){
    const li=document.createElement('li'),name=document.createElement('a'),action=document.createElement('a');
    const n=document.createElement('em'),title=document.createElement('span');
    n.textContent=index+1;title.textContent=item.title;
    name.href=link('work-'+item.id);
    name.setAttribute('aria-label','更新进展 · '+item.title);
    name.append(n,title);
    const mode=item.action==='detail'?'task':item.action==='progress'?'work':'finish';
    action.href=link(mode+'-'+item.id);
    action.textContent=labels[item.action];action.append(document.createElement('i'));
    li.append(name,action);
    return li;
  }
  function draw(data){
    const key=JSON.stringify(data);
    if(key===previous)return;
    previous=key;
    doing.textContent=shown(data.doing);review.textContent=shown(data.review);
    const scroll=list.scrollTop;
    list.replaceChildren(...data.items.map(row));
    empty.hidden=!!data.items.length;list.hidden=!empty.hidden;
    list.scrollTop=scroll;
    empty.textContent=data.review?'手头任务已清空，去验收':'手头任务已清空';
    empty.href=link(data.review?'review':'doing');
  }
  async function update(){
    if(reading||document.hidden)return;
    reading=true;
    try{
      const marker=query.get('m');
      const res=await fetch('/api/workbench'+(marker?'?m='+encodeURIComponent(marker):''),{cache:'no-store'});
      const data=await res.json();
      if(document.hidden)return;
      if(res.ok){draw(data);attempted=false}
      else{
        fallback();
        if(res.status===401&&data.wecom&&inside&&!attempted){
          attempted=true;
          location.replace('/auth/workbench?'+query.toString());
        }
      }
    }catch{fallback()}
    finally{reading=false}
  }
  fallback();
  document.addEventListener('visibilitychange',()=>document.hidden?fallback():update());
  window.addEventListener('pageshow',update);
  window.addEventListener('pagehide',fallback);
  window.addEventListener('focus',update);
  setInterval(update,15000);
  update();
})();
