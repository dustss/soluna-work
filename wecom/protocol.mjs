import {createDecipheriv,createHash,timingSafeEqual} from 'node:crypto';

export const callbackPath='/wecom/suite/callback';
export const appCallbackPath='/wecom/app/callback';
export const callbackHost='soluna.dusts.me';
const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const maximum=96*1024;
function valid(ok){if(!ok)throw new Error('Invalid callback')}

// Only consume direct scalar children. Nested ExtraInfo is never an identity field.
// No entity resolution, DTDs, attributes, external documents or dynamic object keys.
function xml(source){
  const s=source.trim().replace(/^<\?xml\s[^?<>]{1,160}\?>\s*/,'');
  valid(s.startsWith('<xml>')&&s.endsWith('</xml>')&&s.length<=maximum);
  const obj=Object.create(null),stack=[];
  let i=5,field='',value='',nested=false;
  const end=s.length-6;
  while(i<end){
    if(s.startsWith('<![CDATA[',i)){
      const next=s.indexOf(']]>',i+9);
      valid(stack.length&&next>=0);
      if(stack.length===1)value+=s.slice(i+9,next);
      i=next+3;
    }else if(s[i]==='<'){
      const j=s.indexOf('>',i+1);
      valid(j>i&&j-i<=72);
      const tag=s.slice(i+1,j);
      valid(/^\/?[A-Za-z_][\w.-]*\/?$/.test(tag));
      if(tag.startsWith('/')){
        valid(stack.pop()===tag.slice(1));
        if(!stack.length)obj[field]=nested?null:value.trim();
      }else{
        valid(stack.length<16);
        if(!stack.length){
          field=tag.replace(/\/$/,'');value='';nested=false;
          valid(!Object.hasOwn(obj,field));
          obj[field]='';
        }else nested=true;
        if(!tag.endsWith('/'))stack.push(tag);
      }
      i=j+1;
    }else{
      const j=s.indexOf('<',i);
      valid(j>i);
      const part=s.slice(i,j);
      if(!stack.length)valid(!part.trim());
      if(stack.length===1)value+=part.replace(/&(lt|gt|amp|apos|quot);/g,(_,n)=>({lt:'<',gt:'>',amp:'&',apos:"'",quot:'"'})[n]);
      i=j;
    }
  }
  valid(i===end&&!stack.length);
  return obj;
}
function param(url,name){
  const values=url.searchParams.getAll(name);
  valid(values.length===1&&values[0]);
  return values[0];
}
function decrypt(config,url,encrypted,expected){
  const ts=param(url,'timestamp'),nonce=param(url,'nonce'),sig=param(url,'msg_signature');
  valid(/^\d{10}$/.test(ts)&&Math.abs(Date.now()/1000-Number(ts))<=300&&nonce.length<=128);
  valid(typeof encrypted==='string'&&encrypted.length<=maximum&&/^[A-Za-z0-9+/]+={0,2}$/.test(encrypted));
  const digest=createHash('sha1').update([config.token,ts,nonce,encrypted].sort().join('')).digest();
  valid(/^[a-f0-9]{40}$/i.test(sig)&&timingSafeEqual(digest,Buffer.from(sig,'hex')));
  const ciphertext=Buffer.from(encrypted,'base64');
  valid(ciphertext.length>0&&ciphertext.length%32===0&&ciphertext.toString('base64')===encrypted);
  const key=Buffer.from(config.encodingAESKey+'=','base64');
  const cipher=createDecipheriv('aes-256-cbc',key,key.subarray(0,16));
  cipher.setAutoPadding(false);
  const raw=Buffer.concat([cipher.update(ciphertext),cipher.final()]);
  const pad=raw.at(-1);
  valid(pad>=1&&pad<=32&&raw.subarray(-pad).every(x=>x===pad));
  const n=raw.readUInt32BE(16),end=raw.length-pad;
  valid(n>0&&20+n<=end);
  const receiver=text.decode(raw.subarray(20+n,end));
  valid(expected?receiver===expected:receiver.length<=128);
  return raw.subarray(20,20+n);
}

export function verifyEcho(config,url,expected=config.suiteId){
  // Only a newly created template can be verified before it has a SuiteId.
  const echo=decrypt(config,url,param(url,'echostr'),expected);
  // A captured signed POST must never be usable as a plaintext echo.
  valid(!text.decode(echo).trimStart().startsWith('<'));
  return echo;
}
export function parseEvent(config,url,body){
  valid(config.suiteId&&body.length<=maximum);
  const envelope=xml(text.decode(body));
  if(envelope.ToUserName)valid(envelope.ToUserName===config.suiteId);
  const data=xml(text.decode(decrypt(config,url,envelope.Encrypt,config.suiteId)));
  valid(data.SuiteId===config.suiteId&&typeof data.InfoType==='string'&&/^\d{10}$/.test(data.TimeStamp));
  const time=Number(data.TimeStamp);
  valid(time<=Date.now()/1000+300);
  const kind=data.InfoType;
  let payload;
  if(kind==='suite_ticket')payload=data.SuiteTicket;
  else if(kind==='create_auth'||kind==='reset_permanent_code')payload=data.AuthCode;
  else if(kind==='change_auth'||kind==='cancel_auth')payload=data.AuthCorpId;
  else return null;
  valid(typeof payload==='string'&&payload.length>0&&Buffer.byteLength(payload)<=512);
  return {kind,time,payload};
}

const directoryEvents=new Set(['change_contact','change_external_contact','change_external_chat','change_external_tag']);
function checkApplication(config,url,body){
  valid(config.receiver&&config.agent);
  const envelope=xml(text.decode(body));
  if(Object.hasOwn(envelope,'ToUserName'))valid(envelope.ToUserName===config.receiver);
  if(Object.hasOwn(envelope,'AgentID'))valid(envelope.AgentID===config.agent);
  const data=xml(text.decode(decrypt(config,url,envelope.Encrypt,config.receiver)));
  valid(data.ToUserName===config.receiver&&!Object.hasOwn(data,'InfoType')&&!Object.hasOwn(data,'SuiteId'));
  valid(/^\d{10}$/.test(data.CreateTime)&&typeof data.MsgType==='string'&&data.MsgType);
  const event=data.MsgType==='event';
  if(event)valid(typeof data.Event==='string'&&data.Event);
  // Directory notifications may have no agent. Messages and enter_agent must
  // belong to the active, authorized application, even with shared key material.
  if(Object.hasOwn(data,'AgentID'))valid(data.AgentID===config.agent);
  else valid(event&&directoryEvents.has(data.Event));
}

export const receive=(req,res,url,suite)=>handle(req,res,url,suite,false);
export const receiveApplication=(req,res,url,suite)=>handle(req,res,url,suite,true);
// One fixed marker per method per process for acceptance testing. Never log
// query parameters, request bodies, identifiers, or decrypted content.
const verified=new Set();
function reportOnce(method){
  if(verified.has(method))return;
  verified.add(method);
  console.info(method==='GET'?'WeCom application challenge verified':'WeCom application message verified');
}
async function handle(req,res,url,suite,application){
  const reply=(status,data='')=>{
    res.writeHead(status,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'});
    res.end(data);
  };
  if(!['GET','POST'].includes(req.method))return reply(405);
  if(!suite?.config||req.method==='POST'&&!suite.config.suiteId)return reply(503,'Not configured');
  let event;
  try{
    if(+req.headers['content-length']>maximum)return reply(413);
    const chunks=[];
    let size=0;
    if(req.method==='POST'){
      for await(const chunk of req){
        size+=chunk.length;
        if(size>maximum)return reply(413);
        chunks.push(chunk);
      }
    }
    const config=application?suite.application?.():suite.config;
    if(application&&(!config?.receiver||!config.agent))return reply(503,'Not configured');
    if(req.method==='GET'){
      const echo=verifyEcho(config,url,application?config.receiver:config.suiteId);
      if(application)reportOnce('GET');
      return reply(200,echo);
    }
    const body=Buffer.concat(chunks);
    if(application){
      checkApplication(config,url,body);
      reportOnce('POST');
      return reply(200); // No passive reply and no persistence of employee messages.
    }
    event=parseEvent(config,url,body);
  }catch{return reply(403,'Invalid request')}
  // Persist before acknowledgement. Network calls run outside the callback request.
  try{if(event)suite.record(event)}catch{return reply(503,'Temporarily unavailable')}
  return reply(200,'success');
}
