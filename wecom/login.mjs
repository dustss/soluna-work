import {createHash} from 'node:crypto';
import {token} from '../db.mjs';
import {createLinks} from './link.mjs';
import {directIdentity} from './direct.mjs';
import {panelReader} from './panel.mjs';

const name='__Host-soluna-wx';
const cookie=(value,age)=>name+'='+value+'; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age='+age;
export const clearFlow=cookie('',0);
export function createLogin(s,{scope,mode,corpId,site,grant,identify,members,checkMembers,firstLink=false,stage,primary,directory,crypt}){
  // Only explicit enterprise directory IDs can resolve to existing employees.
  const flows=new Map(),mapping=new Map(),assigned=new Set();
  const only=mode==='wecom',checking=mode==='account'&&checkMembers!==undefined;
  const roster=checking?checkMembers:(members??[]);
  const memberId=uid=>createHash('sha256').update(scope+'/'+uid).digest('hex');
  if(checking||only){
    if(!Array.isArray(roster)||(!roster.length&&!firstLink))throw Error('Missing WeCom members');
    for(const {userId,personId} of roster){
      if(typeof userId!=='string'||!userId.trim()||userId.length>128||!Number.isSafeInteger(personId)||
        mapping.has(memberId(userId))||assigned.has(personId)||!s.get('SELECT 1 FROM people WHERE id=?',personId))
        throw Error('Invalid WeCom mapping');
      mapping.set(memberId(userId),personId);assigned.add(personId);
    }
  }
  if(stage&&(!only||!firstLink||mapping.size))throw Error('Direct mode requires an unambiguous live binding');
  const identity=stage?directIdentity(s,{stage,primary,scope,grant,directory,memberId,crypt}):null;
  const links=only&&firstLink&&!identity?.direct?createLinks(s,{scope,grant,mapping,assigned}):undefined;
  const person=(member,g)=>identity?.direct?identity.lookup(member,g):links?links.lookup(member,g):mapping.get(member);
  const available=()=>(only||checking)&&!!grant()?.agent;
  const ready=()=>only&&available()&&(!identity||identity.ready(grant()));
  function start(ua,account,proof,entry,remember=false){
    for(const [key,item] of flows)if(item.expires<=Date.now())flows.delete(key);
    if(!(account?checking&&eligible(account):ready())||flows.size>=2000)throw Error('Login unavailable');
    const state=token(),browser=token(),initial=grant();
    flows.set(state,{browser,expires:Date.now()+300000,initial,account,proof,entry,remember});
    const inside=/wxwork/i.test(ua||'');
    const url=new URL(inside?'https://open.weixin.qq.com/connect/oauth2/authorize':'https://login.work.weixin.qq.com/wwlogin/sso/login');
    url.search=new URLSearchParams({
      ...(inside?{response_type:'code',scope:'snsapi_base'}:{login_type:'CorpApp'}),
      appid:initial.tenant||corpId,agentid:initial.agent,redirect_uri:site+'/auth/callback',state
    }).toString();
    if(inside)url.hash='wechat_redirect';
    return {url:url.href,cookie:cookie(browser,300)};
  }
  function consume(url,cookies){
    const states=url.searchParams.getAll('state');
    const flow=flows.get(states[0]);
    if(!flow||states.length!==1||!cookies.split(/;\s*/).includes(name+'='+flow.browser))return;
    flows.delete(states[0]);
    if(flow.expires>Date.now())return flow;
  }
  async function resolve(url,flow){
    const codes=url.searchParams.getAll('code');
    if(!flow||!available()||codes.length!==1||!codes[0]||codes[0].length>1024)return;
    const verified=!!(identity?.direct||flow.proof);
    const epoch=identity?.epoch();
    const info=await identify(codes[0],flow.initial,verified);
    const member=memberId(verified?info.uid:info);
    const current=grant();
    if(flow.expires<=Date.now()||current?.at!==flow.initial.at||current?.agent!==flow.initial.agent||
        current?.tenant!==flow.initial.tenant)return;
    if(flow.proof)return identity.confirm(flow.proof,member,current);
    if(identity?.direct)return identity.signIn(member,current,info,epoch);
    const id=person(member,current);
    if(!id)return links?.issue(member,current);
    if(!s.get('SELECT 1 FROM people WHERE id=? AND active=1',id))return;
    if(!links&&s.get('SELECT 1 FROM temporary_passwords WHERE person=?',id))return;
    return {id,member};
  }
  const begin=(ua,entry,remember=false)=>start(ua,undefined,undefined,entry,remember===true&&!!identity?.direct);
  async function finish(url,cookies){
    if(!only)return;
    const flow=consume(url,cookies);
    const result=await resolve(url,flow);
    if(result?.id&&flow.entry)result.entry=flow.entry;
    if(result?.id&&flow.remember)result.remember=true;
    return result;
  }

  // A check can only attest to the person already signed in by password.
  // Strict cookies may be absent on the cross-site redirect. Bind the result to
  // the original session and return it once on a subsequent same-origin request.
  const reports=new Map();
  function eligible({id,sid}){
    return checking&&assigned.has(id)&&available()&&!!s.get(`SELECT 1 FROM sessions a
      JOIN people p ON p.id=a.person WHERE a.digest=? AND a.person=? AND a.expires>? AND p.active=1
      AND NOT EXISTS(SELECT 1 FROM temporary_passwords WHERE person=p.id)
      AND NOT EXISTS(SELECT 1 FROM wx_session WHERE digest=a.digest)`,sid,id,Date.now());
  }
  const check=checking?{
    eligible,
    begin(ua,account){
      const flow=start(ua,account);
      reports.delete(account.sid);
      return flow;
    },
    async finish(url,cookies){
      const flow=consume(url,cookies),account=flow?.account;
      if(!account||!eligible(account))return;
      let ok=false;
      try{ok=(await resolve(url,flow))?.id===account.id}catch{}
      if(!eligible(account))return;
      for(const [key,r] of reports)if(r.until<=Date.now())reports.delete(key);
      if(reports.size<2000)reports.set(account.sid,{ok,until:Date.now()+60000});
    },
    take(sid){
      const report=reports.get(sid);
      reports.delete(sid);
      if(report?.until>Date.now())return report.ok;
    }
  }:undefined;
  const mark=(digest,member)=>s.run('INSERT INTO wx_session VALUES(?,?,?)',digest,scope,member);
  const permits=(row,id)=>row?.scope===scope&&ready()&&person(row.member,grant())===id;
  const attest=(ua,sid)=>start(ua,undefined,identity.prepare(sid));
  const panel=identity?.direct?panelReader(s,{grant,identity,memberId,identify,site,ready}):null;
  return {ready,begin,finish,mark,permits,only,check,links,identity,attest,panel};
}
