import {verifiedProfile,readDirectory} from './directory.mjs';
// Never include request URLs, bodies, provider messages, or transport errors in logs.
function valid(ok){if(!ok)throw Error('Unexpected WeCom response')}
export const validId=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(id);
export function provider(config,fetcher){
  const {suiteId,suiteSecret,corpId,openCorpId,agentId}=config;
  let appToken;
  async function api(path,params,body){
    const url=new URL('/cgi-bin/'+path,'https://qyapi.weixin.qq.com');
    url.search=new URLSearchParams(params).toString();
    let result;
    try{
      const res=await fetcher(url,{redirect:'error',signal:AbortSignal.timeout(6000),
        ...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
      valid(res.ok);
      result=await res.json();
    }catch{throw Error('WeCom transport unavailable')}
    valid(result&&typeof result==='object');
    if(result.errcode!==undefined&&Number(result.errcode)!==0){
      const error=Error('WeCom declined request');
      const code=Number(result.errcode);
      if(Number.isSafeInteger(code)&&Math.abs(code)<10000000)error.providerCode=code;
      throw error;
    }
    return result;
  }
  function cached(data,field){
    valid(typeof data[field]==='string'&&data[field].length>0);
    return {value:data[field],expires:Date.now()+1000*Math.max(0,Math.min(7200,Number(data.expires_in)||0)-120)};
  }
  async function suiteAccess(ticket){
    return cached(await api('service/get_suite_token',{},{
      suite_id:suiteId,suite_secret:suiteSecret,suite_ticket:ticket
    }),'suite_access_token');
  }
  async function exchange(access,code){
    const result=await api('service/v2/get_permanent_code',{suite_access_token:access},{auth_code:code});
    const tenant=result.auth_corp_info?.corpid,secret=result.permanent_code;
    valid(validId(tenant)&&typeof secret==='string'&&secret.length>0&&secret.length<=2048);
    // The v2 response is not required to include auth_info.agent.
    return {tenant,secret};
  }
  async function details(access,{tenant,secret}){
    const result=await api('service/v2/get_auth_info',{suite_access_token:access},
      {auth_corpid:tenant,permanent_code:secret});
    valid(result.auth_corp_info?.corpid===tenant);
    const agents=result.auth_info?.agent;
    valid(Array.isArray(agents));
    const eligible=agents.filter(a=>a?.is_customized_app===true&&
      /^[1-9]\d{0,15}$/.test(String(a.agentid))&&(!agentId||String(a.agentid)===String(agentId)));
    return eligible.length===1?String(eligible[0].agentid):null;
  }
  async function appAccess(tenant,secret){
    return cached(await api('gettoken',{corpid:tenant,corpsecret:secret}),'access_token');
  }
  async function verify({tenant,secret}){
    // A pinned provider ID is case sensitive and cannot be overridden by a name
    // or a successful code exchange for a different company.
    if(openCorpId)return tenant===openCorpId;
    if(tenant===corpId)return true;
    if(config.providerCorpId){
      const result=await api('service/get_provider_token',{},{
        corpid:config.providerCorpId,provider_secret:config.providerSecret
      });
      const token=cached(result,'provider_access_token');
      const mapped=await api('service/corpid_to_opencorpid',{provider_access_token:token.value},{corpid:corpId});
      valid(validId(mapped.open_corpid));
      return mapped.open_corpid===tenant;
    }
    if(!config.verifyCorpPair)return false;
    // Ask WeCom to validate the *configured original enterprise ID* paired
    // with the app secret. Never retry with the applicant ID as a substitute.
    // If plaintext IDs are unsupported, hold for a verified mapping instead.
    await appAccess(corpId,secret);
    return true;
  }
  async function applicationAccess(grant,match){
    match();
    let access=appToken;
    if(!access||access.expires<=Date.now()||access.tenant!==grant.tenant||access.at!==grant.at){
      const result=await appAccess(grant.tenant,grant.secret);
      match();
      access=appToken={...result,tenant:grant.tenant,at:grant.at};
    }
    return access;
  }
  function reader(access,match){
    return async(path,query={},body)=>{
      match();
      try{
        const res=await api(path,{access_token:access.value,...query},body);
        match();
        return res;
      }catch(e){appToken=undefined;throw e}
    };
  }
  async function directory(grant,match){
    return readDirectory(reader(await applicationAccess(grant,match),match),grant);
  }
  async function identify(code,grant,match,verifyMember=false){
    const access=await applicationAccess(grant,match);
    let info;
    try{info=await api('auth/getuserinfo',{access_token:access.value,code})}
    catch{appToken=undefined;throw Error('WeCom login unavailable')}
    match();
    if(info.corpid||info.CorpId)valid((info.corpid||info.CorpId)===grant.tenant);
    const uid=info.userid||info.UserId;
    valid(typeof uid==='string'&&uid.length>0&&uid.length<=128);
    if(!verifyMember)return uid;
    // Web OAuth can identify enterprise members outside the application.
    valid(!info.userid||!info.UserId||info.userid===info.UserId);
    return verifiedProfile(reader(access,match),grant,uid);
  }
  async function request(grant,match,path,query,body){
    const access=await applicationAccess(grant,match);
    match();
    try{return await api(path,{...query,access_token:access.value},body)}
    catch(err){
      if([40014,42001].includes(err.providerCode))appToken=undefined;
      throw err;
    }
  }
  return {suiteAccess,exchange,details,verify,identify,directory,request,invalidate(){appToken=undefined}};
}
