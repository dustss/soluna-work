import {createHash,createCipheriv,createDecipheriv,hkdfSync,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {provider,validId} from './provider.mjs';
import {verifiedProfile} from './directory.mjs';
import {createLogin} from './login.mjs';
import {callbackHost} from './protocol.mjs';

export const site='https://'+callbackHost;
const now=()=>Math.floor(Date.now()/1000);
const hash=value=>createHash('sha256').update(value).digest('hex');
function check(ok){if(!ok)throw Error('WeCom unavailable')}

// Opt in explicitly. No default credential file, key discovery or requests on startup.
export function configuredSuite(s,{appMode='off',stage=process.env.STATION_IDENTITY,background=true}={}){
  const firstLink=process.env.STATION_LOGIN_MODE==='wecom';
  const path=process.env.STATION_WECOM_CONFIG_FILE;
  if(firstLink&&!path)throw Error('WeCom login not configured');
  if(!path)return null;
  try{
    check(isAbsolute(path));
    const config=JSON.parse(readFileSync(path,'utf8'));
    // Installing the unified site never opts the application into template keys.
    // A configured file alone must not open the application callback either.
    let appKeys;
    if(appMode==='shared')appKeys=config;
    else if(appMode==='dedicated'){
      const appPath=process.env.STATION_WECOM_APP_CONFIG_FILE;
      check(appPath&&isAbsolute(appPath)&&appPath!==path);
      appKeys=JSON.parse(readFileSync(appPath,'utf8'));
      check(appKeys&&typeof appKeys==='object');
    }else check(appMode==='off');
    const roster=process.env.STATION_WECOM_CHECK_MEMBERS_FILE;
    if(roster)check(isAbsolute(roster));
    const checkMembers=roster?JSON.parse(readFileSync(roster,'utf8')):undefined;
    if(stage)check(firstLink&&['prepare','direct'].includes(stage));
    return createSuite(s,config,{appKeys,checkMembers,firstLink,stage,background,primary:Number(process.env.STATION_ADMIN_PERSON_ID)});
  }catch{throw Error('Invalid WeCom configuration')}
}

function vault(config){
  const key=hkdfSync('sha256',Buffer.from(config.encodingAESKey+'=','base64'),
    config.suiteId,'soluna/work/wecom/records/v1',32);
  return {
    seal(name,value){
      const iv=randomBytes(12);
      const cipher=createCipheriv('aes-256-gcm',key,iv);
      cipher.setAAD(Buffer.from(name));
      const body=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
      return Buffer.concat([iv,cipher.getAuthTag(),body]);
    },
    open(name,data){
      const decipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
      decipher.setAAD(Buffer.from(name));
      decipher.setAuthTag(data.subarray(12,28));
      return Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString();
    }
  };
}

export function createSuite(s,config,{fetcher=fetch,background=true,appKeys,checkMembers,firstLink=false,stage,primary}={}){
  const {suiteId,corpId,suiteSecret,agentId}=config;
  const mode=firstLink?'wecom':config.mode??'account';
  for(const pair of appKeys===undefined?[config]:[config,appKeys]){
    check(typeof pair.token==='string'&&pair.token.length>0&&pair.token.length<=256);
    check(typeof pair.encodingAESKey==='string'&&/^[a-zA-Z0-9+/]{43}$/.test(pair.encodingAESKey));
  }
  check(['account','wecom'].includes(mode));
  for(const id of [suiteId,corpId])if(id)check(typeof id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(id));
  if(suiteSecret)check(typeof suiteSecret==='string'&&suiteSecret.length<=512);
  if(config.openCorpId)check(validId(config.openCorpId));
  if(config.providerCorpId||config.providerSecret)check(validId(config.providerCorpId)&&typeof config.providerSecret==='string'&&config.providerSecret.length);
  if(config.verifyCorpPair!==undefined)check(typeof config.verifyCorpPair==='boolean');
  if(agentId)check(/^[1-9]\d{0,15}$/.test(String(agentId)));
  if(mode!=='account')check(suiteId&&corpId&&suiteSecret);
  if(checkMembers!==undefined)check(mode==='account'&&suiteId&&corpId&&suiteSecret);
  if(!suiteId)return {config}; // Only the initial, signed GET handshake.
  const scope=suiteId+'/'+(corpId||''),crypt=vault(config);
  s.db.exec(`
    CREATE TABLE IF NOT EXISTS wx_ticket(suite TEXT PRIMARY KEY,at INTEGER NOT NULL,data BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS wx_grant(scope TEXT PRIMARY KEY,at INTEGER NOT NULL,agent TEXT,data BLOB);
    CREATE TABLE IF NOT EXISTS wx_inbox(
      id TEXT PRIMARY KEY,scope TEXT NOT NULL,kind TEXT NOT NULL,at INTEGER NOT NULL,data BLOB);
    CREATE TABLE IF NOT EXISTS wx_cancelled(tenant_hash TEXT PRIMARY KEY,at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS wx_progress(
      scope TEXT NOT NULL,stage TEXT NOT NULL,at INTEGER NOT NULL,result TEXT NOT NULL,code INTEGER,
      PRIMARY KEY(scope,stage));
    CREATE TABLE IF NOT EXISTS wx_session(digest TEXT PRIMARY KEY REFERENCES sessions(digest) ON DELETE CASCADE,
      scope TEXT NOT NULL,member TEXT NOT NULL);
  `);
  const client=provider(config,fetcher);
  const tenantKey=tenant=>hash(scope+'/'+tenant);
  const cancelled=(tenant,at)=>!!s.get('SELECT 1 FROM wx_cancelled WHERE tenant_hash=? AND at>=?',tenantKey(tenant),at);
  function progress(stage,result,err){
    s.run('INSERT OR REPLACE INTO wx_progress VALUES(?,?,?,?,?)',
      scope,stage,now(),result,err?.providerCode??null);
  }
  function stored(){
    const row=s.get('SELECT at,agent,data FROM wx_grant WHERE scope=?',scope);
    if(!row?.agent)return row;
    const value=crypt.open(scope,row.data);
    const record=value.startsWith('{')?JSON.parse(value):{tenant:corpId,secret:value};
    check(validId(record.tenant)&&typeof record.secret==='string'&&record.secret.length);
    return {at:row.at,agent:row.agent,tenant:record.tenant,secret:record.secret};
  }
  function grant(){
    const g=stored();
    if(!g?.agent||config.openCorpId&&g.tenant!==config.openCorpId||agentId&&g.agent!==String(agentId))return;
    return {at:g.at,agent:g.agent,tenant:g.tenant};
  }
  function revoke(time){
    s.run('INSERT OR REPLACE INTO wx_grant(scope,at) VALUES(?,?)',scope,time);
    s.run('DELETE FROM sessions WHERE digest IN (SELECT digest FROM wx_session WHERE scope=?)',scope);
    client.invalidate();
    progress('grant','revoked');
  }
  function cancel(tenant,time){
    // A cancellation may precede the completion of get_permanent_code.
    s.run(`INSERT INTO wx_cancelled VALUES(?,?) ON CONFLICT(tenant_hash)
      DO UPDATE SET at=MAX(wx_cancelled.at,excluded.at)`,tenantKey(tenant),time);
    const current=stored();
    if(current?.tenant===tenant&&current.at<=time)revoke(time);
    for(const job of s.all("SELECT id,data FROM wx_inbox WHERE scope=? AND at<=? AND kind='resolve' AND data IS NOT NULL",scope,time)){
      if(JSON.parse(crypt.open(job.id,job.data)).tenant===tenant)complete(job.id);
    }
    if(current?.tenant===tenant)s.run("UPDATE wx_inbox SET data=NULL WHERE scope=? AND kind='change_auth' AND at<=?",scope,time);
  }
  let suiteToken,working=false,nextSuiteAttempt=0;
  const waitUntil=new Map();
  function record({kind,time,payload}){
    if(kind==='suite_ticket'){
      if(time<=now()-1800)return;
      const saved=s.run(`INSERT INTO wx_ticket VALUES(?,?,?) ON CONFLICT(suite) DO UPDATE
        SET at=excluded.at,data=excluded.data WHERE excluded.at>wx_ticket.at`,
        suiteId,time,crypt.seal('ticket',payload));
      if(saved.changes)nextSuiteAttempt=0;
    }else{
      const named=kind==='cancel_auth'||kind==='change_auth';
      if(named&&!corpId)return;
      if(named&&kind==='change_auth'&&stored()?.tenant!==payload)return;
      if(!corpId||!suiteSecret)throw Error('Authorization not configured');
      if(!named&&time<=now()-600)return;
      const id=hash(JSON.stringify([scope,kind,time,payload]));
      s.tx(()=>{
        if(kind==='cancel_auth')return cancel(payload,time);
        const old=stored();
        if(old&&(time<old.at||time===old.at&&!old.agent))return;
        s.run('INSERT OR IGNORE INTO wx_inbox VALUES(?,?,?,?,?)',id,scope,kind,time,crypt.seal(id,payload));
      });
    }
    if(background)setImmediate(drain);
  }
  async function access(){
    if(suiteToken?.expires>Date.now())return suiteToken.value;
    if(nextSuiteAttempt>now())return;
    const ticket=s.get('SELECT data FROM wx_ticket WHERE suite=? AND at>?',suiteId,now()-1800);
    if(!ticket||!suiteSecret)return;
    try{
      suiteToken=await client.suiteAccess(crypt.open('ticket',ticket.data));
      progress('suite','ok');
      return suiteToken.value;
    }catch(e){
      progress('suite','retry',e);nextSuiteAttempt=now()+60;
    }
  }
  const pending=id=>!!s.get('SELECT 1 FROM wx_inbox WHERE id=? AND data IS NOT NULL',id);
  function complete(id){
    s.run('UPDATE wx_inbox SET data=NULL WHERE id=?',id);
    waitUntil.delete(id);
  }
  function stale(job,tenant){
    const g=stored();
    return !pending(job.id)||cancelled(tenant,job.at)||g&&(g.at>job.at||g.at===job.at&&!g.agent);
  }
  async function resolve(job,accessToken){
    const change=job.kind==='change_auth';
    let record;
    if(change){
      const g=stored();
      if(!g?.agent||g.tenant!==crypt.open(job.id,job.data))return complete(job.id);
      record={tenant:g.tenant,secret:g.secret};
    }else if(job.kind==='resolve'){
      record=JSON.parse(crypt.open(job.id,job.data));
    }else{
      if(job.at<=now()-600)return complete(job.id);
      record=await client.exchange(accessToken,crypt.open(job.id,job.data));
      if(stale(job,record.tenant))return complete(job.id);
      // Replace the consumed one-use authorization code before the next network call.
      // A restart, timeout or missing agent list can now resume with the saved secret.
      s.run("UPDATE wx_inbox SET kind='resolve',data=? WHERE id=?",
        crypt.seal(job.id,JSON.stringify(record)),job.id);
      progress('exchange','saved');
    }
    const {tenant}=record;
    if(stale(job,tenant))return complete(job.id);
    const old=stored();
    if(old?.agent&&old.tenant!==tenant){
      progress('identity','mismatch');return complete(job.id);
    }
    if(!change&&old?.tenant!==tenant){
      let verified;
      try{verified=await client.verify(record)}
      catch(e){
        progress('identity','pending',e);
        waitUntil.set(job.id,now()+600);
        return;
      }
      if(!verified){progress('identity','mismatch');return complete(job.id)}
      progress('identity','verified');
    }
    if(stale(job,tenant))return complete(job.id);
    const agent=await client.details(accessToken,record);
    s.tx(()=>{
      // Do not resurrect a revoked grant or overwrite a more recent installation.
      if(stale(job,tenant))return complete(job.id);
      if(!agent){
        if(change&&old?.agent)revoke(job.at);
        progress('details','no_unique_agent');
        waitUntil.set(job.id,now()+120);
        return;
      }
      if(old?.agent&&old.agent!==agent)revoke(job.at);
      s.run('INSERT OR REPLACE INTO wx_grant VALUES(?,?,?,?)',scope,job.at,agent,
        crypt.seal(scope,JSON.stringify(record)));
      if(stage==='direct'&&old?.at!==job.at)
        s.run('UPDATE sessions SET expires=0 WHERE digest IN (SELECT digest FROM wx_session WHERE scope=?)',scope);
      client.invalidate();progress('grant','active');progress('details','ok');
      complete(job.id);
    });
  }
  async function drain(){
    if(working)return;
    working=true;
    try{
      for(const [id,until] of waitUntil)if(until<=now())waitUntil.delete(id);
      s.run('DELETE FROM wx_ticket WHERE at<=?',now()-1800);
      s.run("DELETE FROM wx_inbox WHERE at<=? OR (kind IN ('create_auth','reset_permanent_code') AND at<=?)",now()-86400,now()-600);
      s.run('DELETE FROM wx_cancelled WHERE at<=?',now()-90000);
      if(!corpId||!suiteSecret)return;
      const accessToken=await access();
      if(!accessToken)return;
      const jobs=s.all(`SELECT * FROM wx_inbox WHERE scope=? AND data IS NOT NULL
        ORDER BY kind IN ('create_auth','reset_permanent_code') DESC,at`,scope);
      for(const job of jobs){
        if(waitUntil.has(job.id)||!pending(job.id))continue;
        try{await resolve(job,accessToken)}
        catch(e){
          const phase=s.get('SELECT kind FROM wx_inbox WHERE id=?',job.id)?.kind;
          progress(phase==='resolve'||phase==='change_auth'?'details':'exchange','retry',e);
          if([40014,42001,40082,42009].includes(e.providerCode)){
            suiteToken=undefined;break;
          }
        }
      }
    }catch{console.error('WeCom queue unavailable')}
    finally{working=false}
  }
  async function identify(code,original,verifyMember){
    const match=()=>{
      const current=grant();
      check(current?.agent&&current.agent===original.agent&&current.at===original.at&&current.tenant===original.tenant);
    };
    return client.identify(code,stored(),match,verifyMember);
  }
  async function directory(g){
    const match=()=>{
      const cur=grant();
      check(cur?.agent&&cur.agent===g.agent&&cur.at===g.at&&cur.tenant===g.tenant);
    };
    match();
    return client.directory(stored(),match);
  }
  if(background){
    setInterval(drain,20000).unref();
    setImmediate(drain);
  }
  // Application messages are scoped to the verified enterprise and agent. They
  // can arrive in password mode. Never pass an application event to record().
  function application(){
    const active=grant();
    if(!active?.agent||!validId(active.tenant)||active.tenant===suiteId)return;
    return {token:appKeys.token,encodingAESKey:appKeys.encodingAESKey,receiver:active.tenant,agent:active.agent};
  }
  const login=createLogin(s,{scope,mode,corpId,site,grant,identify,members:config.members,checkMembers,firstLink,stage,primary,directory,crypt});
  // Recheck only the already bound person. This path cannot enroll a member
  // or assign a role, even if the directory changes during the network calls.
  async function recheck(id){
    const g=grant(),uid=login.identity?.recipient(id,g);
    check(uid);
    const match=()=>{
      const cur=grant();
      check(cur?.at===g.at&&cur.tenant===g.tenant&&cur.agent===g.agent&&login.identity.recipient(id,cur)===uid);
    };
    const read=(path,query,body)=>client.request(stored(),match,path,query,body);
    await verifiedProfile(read,g,uid);
    match();
  }
  function channel(){
    check(login.identity?.direct&&login.ready());
    const g=grant(),agentid=Number(g.agent);
    check(Number.isSafeInteger(agentid)&&agentid>0);
    const recipient=id=>login.identity.recipient(id,g);
    async function call(path,fields={},person=null,guard=()=>true){
      const uid=person===null?null:recipient(person),menu=path.startsWith('menu/');
      check(person===null||uid);
      const match=()=>{
        const cur=grant();
        check(cur?.agent===g.agent&&cur.at===g.at&&cur.tenant===g.tenant&&
          login.identity.ready(cur)&&(!uid||recipient(person)===uid)&&guard());
      };
      const query=menu?{agentid}:{};
      let body;
      switch(path){
        case 'menu/get':case 'menu/delete':break;
        case 'menu/create':body={button:fields.button};break;
        case 'agent/get_workbench_template':body={agentid};break;
        case 'agent/set_workbench_template':body={...fields,agentid,replace_user_data:false};break;
        case 'agent/get_workbench_data':check(uid);body={agentid,userid:uid};break;
        case 'agent/set_workbench_data':check(uid);body={...fields,agentid,userid:uid};break;
        case 'message/send':
          check(uid);
          body={msgtype:'textcard',agentid,touser:uid,textcard:fields,
            enable_duplicate_check:1,duplicate_check_interval:14400};
          break;
        default:throw Error('Unsupported WeCom operation');
      }
      return client.request(stored(),match,path,query,body);
    }
    return {agentid,at:g.at,eligible:id=>!!recipient(id),call};
  }
  return {config,record,drain,application:appKeys?application:undefined,channel,recheck,...login};
}
