// All directory reads are made with the installed application's own grant.
// Never treat an empty response, a partial range, or a changed grant as proof of departure.
const ensure=ok=>{if(!ok)throw Error('Directory verification unavailable')};
const uidOK=s=>typeof s==='string'&&s.length>0&&s.length<=128&&s.trim()===s&&!/[\p{Cc}\p{Cf}]/u.test(s);
const label=(s,id)=>uidOK(s)&&s!==String(id)&&!/[＊*]/u.test(s)?s:'';
const idOK=n=>Number.isSafeInteger(n)&&n>0;
const ordered=values=>[...new Set(values)].sort((a,b)=>a-b);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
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
async function permissions(read){
  const rights=(await read('agent/get_permissions',{},{})).app_permissions;
  ensure(Array.isArray(rights)&&rights.every(x=>typeof x==='string'));
  return [...new Set(rights)].sort();
}
const can=(rights,key)=>rights.includes('contact:sensitive:'+key);
const sensitive={
  name:'user_name',position:'position',mobile:'mobile',telephone:'telephone',email:'email',
  biz_mail:'biz_mail',avatar:'avatar',thumb_avatar:'avatar',gender:'gender',address:'address',
  qr_code:'qrcode',extattr:'extattr',external_profile:'external_profile',external_position:'external_position'
};
function normalize(user,g,uid,rights){
  ensure(user.userid===uid&&uidOK(uid)&&(!user.corpid||user.corpid===g.tenant));
  const status=user.status;
  ensure([1,2,4,5].includes(status)&&!(status===1&&user.enable!==undefined&&user.enable!==1));
  // Parallel arrays use the *original* department indices, including when the main
  // department isn't first. Never sort or deduplicate just one of these arrays.
  const departments=user.department??[];
  ensure(ids(departments).length===departments.length);
  if(user.main_department)ensure(departments.includes(user.main_department));
  const record={userid:uid,status,department:departments};
  for(const key of ['order','is_leader_in_dept']){
    if(user[key]===undefined)continue;
    const values=user[key];
    ensure(Array.isArray(values)&&(!values.length||values.length===departments.length));
    ensure(values.every(x=>Number.isSafeInteger(x)&&(key==='order'||x===0||x===1)));
    record[key]=values;
  }
  for(const key of ['open_userid','alias','english_name','main_department','enable','hide_mobile','isleader']){
    if(['number','string','boolean'].includes(typeof user[key]))record[key]=user[key];
  }
  if(rights.includes('corp_arch:member:direct_leader')&&user.direct_leader!==undefined){
    ensure(Array.isArray(user.direct_leader)&&user.direct_leader.every(uidOK));
    record.direct_leader=user.direct_leader;
  }
  for(const [key,permission] of Object.entries(sensitive)){
    if(!can(rights,permission))continue;
    const value=user[key];
    if(['extattr','external_profile'].includes(key)){
      if(value&&typeof value==='object'&&!Array.isArray(value))record[key]=value;
    }else if(['number','string'].includes(typeof value))record[key]=value;
  }
  return {uid,status,display:label(record.name,uid),departments,record};
}
async function tree(read,roots,rights){
  if(!roots.length)return [];
  const names=can(rights,'department_name');
  const rows=names?(await read('department/list')).department:(await read('department/simplelist')).department_id;
  ensure(Array.isArray(rows)&&rows.length<=2000&&rows.every(d=>idOK(d.id)&&Number.isSafeInteger(d.parentid)&&d.parentid>=0));
  const index=new Map(rows.map(d=>[d.id,d]));
  ensure(index.size===rows.length&&roots.every(id=>index.has(id)));
  const full=roots.includes(1);
  if(full)ensure(index.get(1).parentid===0);
  const nodes=[];
  for(const d of rows){
    let parent=d.id,included=false;
    const path=new Set();
    while(index.has(parent)){
      ensure(!path.has(parent));
      path.add(parent);
      if(roots.includes(parent))included=true;
      parent=index.get(parent).parentid;
    }
    if(full)ensure(path.has(1));
    if(!included)continue;
    const record={id:d.id,parentid:d.parentid};
    if(d.order!==undefined){ensure(Number.isSafeInteger(d.order));record.order=d.order}
    if(names)for(const key of ['name','name_en'])if(typeof d[key]==='string')record[key]=d[key];
    if(rights.includes('corp_arch:base:base')&&d.department_leader!==undefined){
      ensure(Array.isArray(d.department_leader)&&d.department_leader.every(uidOK));
      record.department_leader=d.department_leader;
    }
    nodes.push({id:d.id,parent:d.parentid,name:label(record.name,d.id),record});
  }
  const allowed=new Set(nodes.map(d=>d.id));
  for(const node of nodes)if(!allowed.has(node.parent))node.parent=0;
  return nodes.sort((a,b)=>a.id-b.id);
}
export async function verifiedProfile(read,g,uid){
  const scope=visibility(await read('agent/get',{agentid:g.agent}),g);
  const rights=await permissions(read);
  const row=normalize(await read('user/get',{userid:uid}),g,uid,rights);
  ensure(row.status===1);
  if(!scope.users.includes(uid)){
    const allowed=await tree(read,scope.roots,[]);
    ensure(row.departments.some(id=>allowed.some(d=>d.id===id)));
  }
  return row;
}
export async function readDirectory(read,g){
  const range=async()=>visibility(await read('agent/get',{agentid:g.agent}),g);
  const scope=await range(),full=scope.roots.includes(1);
  ensure((full||!scope.tags.length)&&(scope.users.length||scope.roots.length));
  const rights=await permissions(read);
  const nodes=await tree(read,scope.roots,rights);
  const rows=new Map(),byDepartment=new Map();
  function add(user,uid,department){
    const item=normalize(user,g,uid,rights);
    if(department)ensure(item.departments.includes(department));
    const old=rows.get(uid);
    if(old){
      ensure(old.status===item.status&&old.display===item.display&&same(old.departments,item.departments));
      item.record={...old.record,...item.record};
    }
    rows.set(uid,item);
  }
  for(const d of nodes){
    const users=(await read('user/list',{department_id:d.id})).userlist;
    ensure(Array.isArray(users));
    const members=new Set();
    for(const u of users){
      ensure(!members.has(u.userid));
      members.add(u.userid);
      add(u,u.userid,d.id);
    }
    byDepartment.set(d.id,members);
  }
  for(const uid of scope.users)if(!rows.has(uid))add(await read('user/get',{userid:uid}),uid);
  if(full){
    // Read individual detail as well, then independently verify every department
    // and member set. Successful but truncated detail lists must never remove staff.
    for(const [uid,row] of rows){
      ensure(row.status===5||row.departments.length);
      ensure(row.departments.every(id=>byDepartment.get(id)?.has(uid)));
      if(row.status!==5)add(await read('user/get',{userid:uid}),uid);
    }
    const check=await tree(read,scope.roots,[]);
    const structure=list=>list.map(d=>[d.id,d.parent]);
    ensure(same(structure(nodes),structure(check)));
    for(const [id,members] of byDepartment){
      const users=(await read('user/simplelist',{department_id:id})).userlist;
      ensure(Array.isArray(users)&&users.length===members.size);
      const unique=new Set(users.map(u=>u.userid));
      ensure(unique.size===members.size&&[...unique].every(uid=>members.has(uid)));
    }
  }
  ensure(rows.size&&same(rights,await permissions(read))&&same(scope,await range()));
  return {rows:[...rows.values()],nodes,full,explicit:scope.users.length,roots:scope.roots.length};
}
