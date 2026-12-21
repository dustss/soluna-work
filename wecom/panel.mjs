// The embedded workbench may have its own cookie jar. Its read-only proof
// cannot create an app session, enroll a user, or consume an ordinary login.
import {token} from '../db.mjs';
import {marker,personalBoard} from './station.mjs';

const flowName='__Host-station-view-flow',proofName='__Host-station-view';
const cookie=(name,value,age)=>name+'='+value+'; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age='+age;
const read=(raw,name)=>raw.split(/;\s*/).find(x=>x.startsWith(name+'='))?.slice(name.length+1);
const validMark=value=>/^[a-f0-9]{24}$/.test(value||'');
const landing='/workbench.html?checked=1';

export function panelReader(s,{grant,identity,memberId,identify,site,ready}){
  const pending=new Map(),proofs=new Map();
  const trim=map=>{for(const [key,row] of map)if(row.until<=Date.now())map.delete(key)};
  function matches(id,mark){
    if(!id||!ready())return false;
    const row=s.get(`SELECT b.version FROM wx_binding b JOIN wx_current_members m ON m.person=b.person AND b.realm=m.realm
      JOIN people p ON p.id=b.person WHERE b.person=? AND p.active=1 AND m.status=1`,id);
    return !!row&&(!mark||marker(row.version)===mark);
  }
  function start(query){
    trim(pending);
    if(!ready()||pending.size>=1000)throw Error('Panel unavailable');
    const initial=grant(),state=token(),browser=token();
    const mark=query.get('m')||'';
    if(mark&&!validMark(mark))throw Error('Invalid panel');
    const next=new URL(landing,site);
    if(mark)next.searchParams.set('m',mark);
    for(const key of ['d','r'])if(/^\d{1,8}$/.test(query.get(key)))next.searchParams.set(key,query.get(key));
    pending.set(state,{initial,browser,until:Date.now()+300000,mark,location:next.pathname+next.search});
    const url=new URL('https://open.weixin.qq.com/connect/oauth2/authorize');
    url.search=new URLSearchParams({appid:initial.tenant,agentid:initial.agent,response_type:'code',scope:'snsapi_base',
      redirect_uri:site+'/auth/workbench/callback',state}).toString();
    url.hash='wechat_redirect';
    return {location:url.href,cookies:[cookie(flowName,browser,300)]};
  }
  const same=g=>{
    const cur=grant();
    return ready()&&cur?.agent===g.agent&&cur.tenant===g.tenant&&cur.at===g.at;
  };
  async function finish(query,raw){
    const states=query.getAll('state'),codes=query.getAll('code');
    const flow=states.length===1&&pending.get(states[0]);
    const result={location:landing,cookies:[cookie(flowName,'',0)]};
    if(!flow||flow.browser!==read(raw,flowName))return result;
    pending.delete(states[0]);
    result.location=flow.location;
    if(flow.until<=Date.now()||!same(flow.initial)||codes.length!==1||!codes[0]||codes[0].length>1024)return result;
    try{
      const epoch=identity.epoch();
      const profile=await identify(codes[0],flow.initial,true);
      if(epoch!==identity.epoch()||flow.until<=Date.now()||!same(flow.initial))return result;
      const member=memberId(profile.uid),id=identity.lookup(member,flow.initial);
      if(!matches(id,flow.mark))return result;
      trim(proofs);
      if(proofs.size>=4000)return result;
      const key=token();
      proofs.set(key,{id,member,initial:flow.initial,until:Date.now()+1800000});
      result.cookies.push(cookie(proofName,key,1800));
    }catch{/* Keep the two menu links usable even when OAuth is unavailable. */}
    return result;
  }
  function current(raw,mark,session){
    if(mark&&!validMark(mark))return;
    if(session)return session.direct&&matches(session.id,mark)?session.id:undefined;
    const proof=proofs.get(read(raw,proofName));
    if(proof?.until>Date.now()&&same(proof.initial)&&identity.lookup(proof.member,proof.initial)===proof.id&&
      matches(proof.id,mark))return proof.id;
  }
  function forget(raw){
    proofs.delete(read(raw,proofName));
    return cookie(proofName,'',0);
  }
  return {current,start,finish,forget};
}

export async function panelRedirect(req,res,url,panel,allow){
  let next={location:landing,cookies:[]};
  try{
    if(panel&&req.method==='GET'){
      allow();
      if(url.pathname==='/auth/workbench/callback')next=await panel.finish(url.searchParams,req.headers.cookie||'');
      else if(/wxwork/i.test(req.headers['user-agent']||''))next=panel.start(url.searchParams);
    }
  }catch{/* No repeated redirects in a small embedded view. */}
  if(next.cookies.length)res.setHeader('Set-Cookie',next.cookies);
  res.writeHead(303,{Location:next.location});
  res.end();
}

export function panelData(s,me,panel,raw,params){
  const id=panel?panel.current(raw,params.get('m'),me):me?.id;
  return id?personalBoard(s,id,!!panel):null;
}
