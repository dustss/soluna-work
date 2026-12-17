// This adapter intentionally drops personal contact details, job titles and superior flags.
const ensure=ok=>{if(!ok)throw Error('Directory verification unavailable')};
const uidOK=s=>typeof s==='string'&&s.length>0&&s.length<=128&&s.trim()===s&&!/[\p{Cc}\p{Cf}]/u.test(s);
const label=(s,id)=>uidOK(s)&&s.length<=64&&s!==String(id)&&!/[＊*]/u.test(s)?s:'';
const idOK=n=>Number.isSafeInteger(n)&&n>0;
const ordered=ids=>[...new Set(ids)].sort((a,b)=>a-b);
function ids(list){
  ensure(Array.isArray(list)&&list.every(idOK));
  return ordered(list);
}
function visibility(agent,g){
  ensure(String(agent.agentid)===g.agent&&agent.close===0&&[2,3].includes(agent.customized_publish_status));
  const list=agent.allow_userinfos?.user??[];
  ensure(Array.isArray(list)&&list.every(p=>uidOK(p?.userid)));
  const users=[...new Set(list.map(u=>u.userid))].sort();
  return {users,roots:ids(agent.allow_partys?.partyid??[]),tags:ids(agent.allow_tags?.tagid??[])};
}
function normalize(user,g,uid){
  ensure(user.userid===uid&&uidOK(uid)&&(!user.corpid||user.corpid===g.tenant));
  const status=user.status;
  ensure([1,2,4,5].includes(status)&&!(status===1&&user.enable!==undefined&&user.enable!==1));
  return {uid,status,display:label(user.name,uid),departments:ids(user.department??[])};
}
async function tree(read,roots,names){
  if(!roots.length)return [];
  const rows=names?(await read('department/list')).department:(await read('department/simplelist')).department_id;
  ensure(Array.isArray(rows)&&rows.length<=2000&&rows.every(d=>idOK(d.id)&&Number.isSafeInteger(d.parentid)));
  const included=new Set(roots);
  for(let i=0;i<rows.length;i++){
    const n=included.size;
    for(const d of rows)if(included.has(d.parentid))included.add(d.id);
    if(n===included.size)break;
  }
  const nodes=rows.filter(d=>included.has(d.id));
  ensure(nodes.length===included.size&&new Set(nodes.map(d=>d.id)).size===nodes.length);
  return nodes.map(d=>({id:d.id,parent:included.has(d.parentid)?d.parentid:0,
    name:names?label(d.name,d.id):''})).sort((a,b)=>a.id-b.id);
}
export async function verifiedProfile(read,g,uid){
  const scope=visibility(await read('agent/get',{agentid:g.agent}),g);
  const row=normalize(await read('user/get',{userid:uid}),g,uid);
  ensure(row.status===1);
  if(!scope.users.includes(uid)){
    const allowed=await tree(read,scope.roots,false);
    ensure(row.departments.some(id=>allowed.some(d=>d.id===id)));
  }
  return row;
}
export async function readDirectory(read,g){
  const range=async()=>visibility(await read('agent/get',{agentid:g.agent}),g);
  const scope=await range();
  // A partial or unhandled range must not be treated as an authoritative list.
  ensure(scope.tags.length===0&&(scope.users.length||scope.roots.length));
  const rights=(await read('agent/get_permissions',{},{})).app_permissions;
  ensure(Array.isArray(rights));
  const names=rights.includes('contact:sensitive:user_name');
  const nodes=await tree(read,scope.roots,rights.includes('contact:sensitive:department_name'));
  const rows=new Map();
  function add(item){
    if(!names)item.display='';
    const old=rows.get(item.uid);
    if(old){
      ensure(old.status===item.status&&old.display===item.display);
      item.departments=ordered([...item.departments,...old.departments]);
    }
    rows.set(item.uid,item);
  }
  for(const d of nodes){
    const users=(await read('user/list',{department_id:d.id})).userlist;
    ensure(Array.isArray(users));
    for(const u of users){
      const row=normalize(u,g,u.userid);
      ensure(row.departments.includes(d.id));
      add(row);
    }
  }
  for(const uid of scope.users)if(!rows.has(uid))add(normalize(await read('user/get',{userid:uid}),g,uid));
  ensure(rows.size&&JSON.stringify(scope)===JSON.stringify(await range()));
  return {rows:[...rows.values()],nodes,explicit:scope.users.length,roots:scope.roots.length};
}
