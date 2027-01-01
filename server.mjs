import {createServer} from 'node:http';
import {randomUUID,createHash} from 'node:crypto';
import {createReadStream,readFileSync,unlinkSync,statSync,statfsSync} from 'node:fs';
import {open} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {openStore,token} from './db.mjs';
import {callbackHost,callbackPath,appCallbackPath,receive,receiveApplication} from './wecom/protocol.mjs';
import {configuredSuite,site} from './wecom/suite.mjs';
import {startDelivery} from './wecom/delivery.mjs';
import {panelRedirect,panelData} from './wecom/panel.mjs';
import {clearFlow} from './wecom/login.mjs';
import {rememberedLogins,rememberSeconds,sessionSeconds} from './wecom/remember.mjs';
import stationEntry from './web/entries.js';
import uploadLimits from './web/upload-limits.js';
import {directInUse,directPhase} from './wecom/direct.mjs';
import {clearLink} from './wecom/link.mjs';
import {act,state,InputError,requireThat} from './work.mjs';
import {downloadFile,manageFiles} from './library.mjs';
import {stationInvoices} from './invoices.mjs';
import {provisionIssueReviewer,changeIssuePolicy} from './issue-policy.mjs';
import {setupIssues,issueDesk,issueDetail,issueAction,findIssues} from './issues.mjs';
import {previewIssue} from './issue-draft.mjs';
import {workflowState,workflowAction,dispatchDue} from './workflows.mjs';
import {dispatchSchedules} from './recurring.mjs';
import {setupMinutes,prepareImport,readMinutes,meetingState,maxMeetingText,transcriptInput,previewTranscript,confirmTranscript} from './minutes.mjs';
import {seed} from './demo.mjs';
import {knowledge,saveKnowledge} from './knowledge.mjs';
import {officeFile} from './assistant/ledger.mjs';
import {modelConfig,queryStructuredModel} from './draft-model.mjs';
import {WorkQueue} from './assistant/capacity.mjs';
import {converse,applyProposal,history} from './conversation.mjs';
import {staffImports,readStaff} from './staff.mjs';
import {register,authenticate,loginKey,accountData,administer,changePassword,expireRequests,accepting,recoverAdmin,provisionAccounts} from './accounts.mjs';
process.umask(0o077);
const demo=process.argv.includes('--demo'),port=Number(process.env.PORT||8721);
const origin=process.env.SITE_ORIGIN||'http://127.0.0.1:'+port;
const secure=origin.startsWith('https://');
const localOrigin=origin==='http://127.0.0.1:'+port;
const production=!demo&&origin===site;
const teamAssistant=production&&process.argv.includes('--team-assistant');
const draftEnabled=localOrigin&&process.argv.includes('--drafts')||
  teamAssistant&&!!process.env.STATION_DEEPSEEK_KEY_FILE&&!!modelConfig()?.key;
if(teamAssistant&&!draftEnabled)console.error('Team assistant disabled: verify the service credential.');
// Waiting for a heavy document job leaves room for colleagues to chat.
const drafting=new WorkQueue(15,20,150000);
if(demo&&!localOrigin)throw Error('演示账号只允许本机测试');
const dir=resolve(process.env.WORK_DIR||(demo?'.local/station-demo':'.local/live'));
const s=openStore(dir,demo);
setupMinutes(s);
const phase=directPhase(s);
const stage=process.env.STATION_IDENTITY||(['armed','live'].includes(phase)?'direct':undefined);
if((stage||directInUse(s))&&(!production||process.env.STATION_LOGIN_MODE!=='wecom'||
   !['prepare','direct'].includes(stage)||directInUse(s)&&stage!=='direct'||
   process.argv.some(a=>['--bootstrap','--migrate-accounts','--recover-admin','--candidates'].includes(a))))
  throw Error('Identity mode or maintenance command is inconsistent');
if(demo)seed(s);
if(process.argv.includes('--bootstrap')||process.argv.includes('--migrate-accounts')){
  if(demo)throw Error('演示环境不允许此操作');
  let inputs;
  try{inputs=JSON.parse(readFileSync(0,'utf8'))}catch{throw Error('管理员数据格式有误。')}
  const result=provisionAccounts(s,inputs,process.argv.includes('--migrate-accounts'));
  console.log(JSON.stringify(result));s.db.close();process.exit();
}
if(!s.get('SELECT 1 FROM people')) throw Error('请先通过 --bootstrap 从标准输入初始化管理员');
if(process.argv.includes('--recover-admin')){
  if(demo||!process.stdin.isTTY||!process.stdout.isTTY)throw Error('仅允许交互终端执行恢复');
  const {createInterface}=await import('node:readline/promises');
  const reader=createInterface({input:process.stdin,output:process.stdout});
  const number=await reader.question('需要恢复的管理员手机号 > ');reader.close();
  const r=recoverAdmin(s,number);
  console.log('管理员临时密码仅本次显示，24 小时有效，首次登录时请立即更改。');
  console.log(r.temporary);
  s.db.close();process.exit();
}
if(process.argv.includes('--candidates')){
  const members=JSON.parse(readFileSync(0,'utf8'));
  s.tx(()=>{for(const p of members){
    if(!p.name||!p.team||p.name.length>30||p.team.length>50)throw Error('名单格式有误');
    s.run('INSERT OR IGNORE INTO candidates(name,team) VALUES(?,?)',p.name,p.team)
  }});
  console.log('pending',s.get('SELECT count(*) n FROM candidates WHERE linked IS NULL').n);
  s.db.close();process.exit();
}
const appFlags=process.argv.slice(2).filter(arg=>arg.startsWith('--wecom-app-callback='));
const appMode=production&&appFlags.length===1&&['--wecom-app-callback=shared','--wecom-app-callback=dedicated'].includes(appFlags[0])
  ?appFlags[0].split('=')[1]:'off';
const wx=production?configuredSuite(s,{appMode,stage}):null;
const direct=!!wx?.identity?.direct;
// This optional site-local menu preference only selects a landing page.
// The HRM service handles its own access checks.
let hrmMenu;
if(direct){
  try{hrmMenu=JSON.parse(readFileSync(join(dir,'hrm-menu.json'),'utf8'))}
  catch(e){if(e.code!=='ENOENT')console.warn('HRM menu preference unavailable')}
}
if(wx?.identity?.armed){
  try{await wx.identity.synchronize(undefined,true)}
  catch{throw Error('Guarded initial directory sync failed')}
}
if(stage&&!wx?.identity)throw Error('WeCom mode unavailable');
const invoices=stationInvoices(dir,s,wx,draftEnabled&&modelConfig()?.key?input=>drafting.run('invoice-advice',null,()=>
  queryStructuredModel(modelConfig(),'你是企业报销材料整理助手。只根据枚举场景、费用类型和风险提示，列出应核对的真实凭证及业务问题，限120字。禁止编造用途、建议变更真实品名、认定合规或给出税务结论。仅输出 JSON 对象 {"advice":"核对建议"}。',
    input,null,{maxTokens:500,timeoutMs:20000})):null);
setupIssues(s);
if(demo){
  const sample=s.get("SELECT id FROM people WHERE login='chen' AND active=1 AND manager=1");
  if(sample)provisionIssueReviewer(s,sample.id,false);
}
const issueAI=draftEnabled&&!!modelConfig()?.key;
const adminId=wx?.links?Number(process.env.STATION_ADMIN_PERSON_ID):0;
if(wx?.links&&(!Number.isSafeInteger(adminId)||adminId<1||!s.get(`SELECT 1 FROM people
  WHERE id=? AND active=1 AND manager=1 AND login GLOB '1[3-9]*' AND length(login)=11
    AND NOT EXISTS(SELECT 1 FROM temporary_passwords WHERE person=people.id)`,adminId)))
  throw Error('An activated primary administrator is required');
const staff=staffImports(s,!!wx?.links);
if(production&&direct)startDelivery(s,wx);
setInterval(staff.purge,60000).unref();
const hasWecomSessions=!!s.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wx_session'");
const remembered=direct?rememberedLogins(s,wx):null;
const types={'/workbench.html':'text/html','/workbench.css':'text/css','/workbench.js':'text/javascript',
  '/upload-limits.js':'text/javascript','/attachments.js':'text/javascript',
  '/invoices.js':'text/javascript','/invoices.css':'text/css',
  '/library.js':'text/javascript','/issues.js':'text/javascript','/issues.css':'text/css',
  '/directory.js':'text/javascript','/staff.js':'text/javascript','/staff.css':'text/css','/':'text/html','/station.js':'text/javascript','/minutes.js':'text/javascript','/forms.js':'text/javascript',
  '/entries.js':'text/javascript','/deadlines.js':'text/javascript','/task-table.js':'text/javascript','/task-table.css':'text/css',
  '/gantt.js':'text/javascript','/gantt.css':'text/css',
  '/quick.js':'text/javascript','/quick.css':'text/css','/schedules.js':'text/javascript',
  '/workflows.js':'text/javascript','/flow-canvas.js':'text/javascript','/workflows.css':'text/css',
  '/conversation.js':'text/javascript','/office.js':'text/javascript','/draft.js':'text/javascript','/draft.css':'text/css',
  '/station.svg':'image/svg+xml','/station.css':'text/css','/style.css':'text/css','/accounts.js':'text/javascript','/app.js':'text/javascript','/icons.svg':'image/svg+xml','/LICENSE-lucide.txt':'text/plain'};
const digest=v=>createHash('sha256').update(v).digest('hex');
const sessionName=secure?'__Host-sid':demo?'station-demo'+(port===8732?'':'-'+port):'sid';
const opts='; HttpOnly; SameSite=Strict; Path=/'+(secure?'; Secure':'');
const sessionCookieFor=(key,seconds)=>sessionName+'='+key+opts+'; Max-Age='+seconds;
const clients=new Map();
function limit(key,max,window=600000){
  const now=Date.now();
  let r=clients.get(key);
  if(!r||r.until<=now){
    r={count:0,until:now+window};
    requireThat(clients.size<15000||clients.has(key),'请稍后再试。',429);
    clients.set(key,r);
  }
  requireThat(++r.count<=max,'尝试较多，请稍后再试。',429);
  return r;
}
let passwordJobs=0;
async function credentialWork(fn){
  requireThat(passwordJobs<12,'当前登录人数较多，请稍后重试。',429);
  passwordJobs++;
  try{return await fn()}finally{passwordJobs--}
}
if(!direct)expireRequests(s);
// FormData buffers files. Bound the total in flight as well as the request count.
const formOverhead=1024**2,uploadCap=uploadLimits.bytes+formOverhead;
const uploadBudget=256*1024**2;
let uploading=0,uploadBytes=0,revision=Date.now();
function runSchedules(){
  try{if(dispatchDue(s,!!wx?.identity?.direct))revision++}
  catch(e){console.error('定时派发失败，将重试',e.code||e.name)}
  try{if(dispatchSchedules(s,direct))revision++}
  catch(e){console.error('定时任务检查失败，将重试',e.code||e.name)}
}
setInterval(()=>{
  if(remembered)remembered.purge(Date.now());
  else s.run('DELETE FROM sessions WHERE expires<?',Date.now());
  if(!direct&&expireRequests(s))revision++;
  for(const [ip,v] of clients) if(v.until<Date.now())clients.delete(ip);
},900000).unref();
async function decode(req,jsonCap=req.url==='/api/workflows'?524288:65536,formCap=0){
  const size=Number(req.headers['content-length']);
  const type=req.headers['content-type']||'';
  const multipart=type.startsWith('multipart/form-data');
  requireThat(size>0&&(multipart?size<=formCap:size<jsonCap),
    multipart&&formCap===uploadCap?'每批'+uploadLimits.summary:'请求为空或内容过大',413);
  try{
    if(type.startsWith('application/json'))return [await new Response(req).json(),[]];
    if(multipart){
      // Node enforces Content-Length on the incoming stream. Avoid another full body copy.
      const form=await new Response(req,{headers:{'content-type':type}}).formData();
      const data=form.get('data');
      requireThat(typeof data==='string'&&Buffer.byteLength(data)<=formOverhead,'请缩短表单内容',413);
      const selected=form.getAll('files');
      requireThat(selected.every(f=>f instanceof File),'请选择文件',400);
      if(req.url.split('?')[0]==='/api/files')requireThat(selected.every(f=>f.size>0),'不能上传空文件',400);
      if(req.url.split('?')[0]==='/api/invoices/upload')
        requireThat(selected.every(f=>f.size>0),'文件大小为 0 字节，请重新下载原件。',400);
      const files=selected.filter(f=>f.size);
      requireThat(!uploadLimits.exceeded(files),'每批'+uploadLimits.summary,413);
      return [JSON.parse(data),files];
    }
  }catch(e){if(e instanceof InputError)throw e}
  throw new InputError('无法识别请求内容');
}
const server=createServer(async(req,res)=>{
  let extendLogin;
  const send=(data,status=200)=>{
    if(extendLogin&&status>=200&&status<300&&!res.hasHeader('Set-Cookie')){
      // A failed refresh must not turn a completed business action into a retry.
      try{extendLogin()}catch{console.error('未能延长本次登录')}
    }
    res.writeHead(status,{'content-type':'application/json; charset=utf-8'});
    res.end(JSON.stringify(data));
  };
  const created=[];
  let reserved=0;
  const decodeUpload=jsonCap=>{
    const size=Number(req.headers['content-length']);
    requireThat(size>0&&size<=uploadCap,'每批'+uploadLimits.summary,413);
    requireThat(uploading<8&&uploadBytes+size<=uploadBudget,'正在处理其他上传，请稍后重试。',429);
    reserved=size;uploadBytes+=size;uploading++;
    return decode(req,jsonCap,uploadCap);
  };
  try{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' blob:; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const url=new URL(req.url,origin),path=url.pathname;
    const post=req.method==='POST';
    // Only these exact endpoints authenticate WeCom signatures in place of CSRF.
    if(production&&[callbackHost,callbackHost+':443'].includes(req.headers.host)&&req.url.split('?')[0]===path){
      if(path===callbackPath)return await receive(req,res,url,wx);
      if(path===appCallbackPath){
        if(appMode==='off'){res.writeHead(404);return res.end()}
        return await receiveApplication(req,res,url,wx);
      }
    }
    requireThat(req.headers.host===new URL(origin).host&&url.origin===origin,'访问地址不匹配');
    if(post)requireThat(req.headers.origin===origin&&req.headers['x-soluna']==='1','请从本站提交');
    else requireThat(req.method==='GET'||req.method==='HEAD','请求方式不支持',405);
    if(!post&&path==='/healthz'){
      res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});
      return res.end('SOLUNA OK');
    }
    const asset=adminId&&path==='/admin'?'/':path;
    if(!post&&Object.hasOwn(types,asset)){
      const content=readFileSync(join(import.meta.dirname,'web',asset==='/'?'index.html':asset.slice(1)));
      res.writeHead(200,{'Content-Type':types[asset]+(types[asset].startsWith('text/')?'; charset=utf-8':''),'Content-Length':content.length});
      return res.end(content);
    }
    const raw=(req.headers.cookie||'').split(/;\s*/).find(x=>x.startsWith(sessionName+'='))?.slice(sessionName.length+1);
    const sid=digest(raw||'');
    const startSession=(id,member,remember=false)=>{
      const key=token(),next=digest(key),now=Date.now();
      const keep=remembered&&member&&remember;
      s.tx(()=>{
        s.run('DELETE FROM sessions WHERE digest=?',sid);
        s.run('INSERT INTO sessions VALUES(?,?,?)',next,id,now+sessionSeconds*1000);
        if(member)wx.mark(next,member);
        if(keep)remembered.save(next,now);
      });
      return sessionCookieFor(key,keep?rememberSeconds:sessionSeconds);
    };
    const ip=secure?(req.headers['x-real-ip']||req.socket.remoteAddress):req.socket.remoteAddress;
    if(!post&&(path==='/auth/workbench'||path==='/auth/workbench/callback'))
      return await panelRedirect(req,res,url,wx?.panel,()=>limit('panel:'+ip,300));
    if(!post&&(path==='/auth/wecom'||path==='/auth/callback')){
      let location='/';
      if(req.method==='GET'&&path==='/auth/callback'&&wx?.check){
        // A password-mode identity check cannot issue or replace a session.
        try{
          limit('wecom:'+ip,80);
          await wx.check.finish(url,req.headers.cookie||'');
        }catch{}
        res.setHeader('Set-Cookie',clearFlow);
      }else if(req.method==='GET'&&wx?.ready?.()){
        try{
          limit('wecom:'+ip,80);
          if(path==='/auth/wecom'){
            const flow=wx.begin(req.headers['user-agent'],stationEntry(url.searchParams));
            if(wx.links)wx.links.discard(req.headers.cookie||'');
            res.setHeader('Set-Cookie',wx.links?[flow.cookie,clearLink]:flow.cookie);location=flow.url;
          }else{
            const result=await wx.finish(url,req.headers.cookie||'');
            if(result?.attested){
              res.setHeader('Set-Cookie',clearFlow);location='/#employees';revision++;
            }else if(result?.id){
              res.setHeader('Set-Cookie',[clearFlow,startSession(result.id,result.member,result.remember)]);
              if(result.entry)location='/?entry='+encodeURIComponent(result.entry);
              if(direct)revision++;
            }
            else if(result?.linkCookie)res.setHeader('Set-Cookie',[clearFlow,result.linkCookie]);
            else location='/?wecom=failed';
          }
        }catch{location='/?wecom=failed'}
      }else if(wx?.only)location='/?wecom=failed';
      res.writeHead(303,{Location:location});return res.end();
    }
    const readForm=async()=>{
      requireThat(+req.headers['content-length']<=4096&&req.headers['content-type']?.startsWith('application/json'),'无效的账号请求。',400);
      const [p]=await decode(req);
      requireThat(p&&typeof p==='object'&&!Array.isArray(p),'无效的账号请求。',400);
      return p;
    };
    // Only the same-origin login form can opt in. Links and OAuth
    // callback parameters never select a persistent session.
    if(post&&path==='/api/wecom/start'){
      requireThat(remembered&&wx.ready(),'企业微信登录暂不可用。',403);
      limit('wecom:'+ip,80);
      const p=await readForm();
      requireThat(p.remember===true,'请确认是否在此设备保持登录。',400);
      const flow=wx.begin(req.headers['user-agent'],stationEntry(url.searchParams),true);
      res.setHeader('Set-Cookie',flow.cookie);
      return send({url:flow.url});
    }
    if(post&&(path==='/api/login'&&!adminId||path==='/api/register'))requireThat(!wx?.only,'请使用企业微信登录。');
    if(path==='/api/register'&&post){
      requireThat(!demo,'演示环境不开放注册。');
      const p=await readForm();
      limit('signup:'+ip,35);
      const created=await credentialWork(()=>register(s,p));
      if(created)revision++;
      return send({submitted:true},202);
    }
    if(path==='/api/login'&&post){
      const p=await readForm();
      const src=limit('signin:'+ip,36);
      const account=limit('login:'+digest(loginKey(p.login)),12);
      const result=await credentialWork(()=>authenticate(s,p,demo,adminId));
      src.count=Math.max(0,src.count-1);account.count=0;
      if(!result.id)return send(result);
      if(p.newPassword!==undefined)revision++;
      wx?.links?.discard(req.headers.cookie||'');
      const sessionCookie=startSession(result.id);
      res.setHeader('Set-Cookie',adminId?[sessionCookie,clearLink,clearFlow]:sessionCookie);
      return send({ok:true});
    }
    // Permissions always come from the current account, even for pre-upgrade sessions.
    const current=()=>{
      const row=s.get(`SELECT p.* FROM sessions a JOIN people p ON a.person=p.id
        WHERE a.digest=? AND a.expires>? AND p.active=1`,sid,Date.now());
      if(!row)return;
      if(hasWecomSessions){
        const session=s.get('SELECT scope,member FROM wx_session WHERE digest=?',sid);
        if(session){
          if(!wx?.only||!wx.permits(session,row.id))return;
        }else if(wx?.only){
          if(!adminId||row.id!==adminId||!row.manager)return;
          row.localAdmin=true;
        }
      }
      if(direct)row.direct=true;
      return row;
    };
    let me=current();
    // Logout must work during the gap between two short authorization windows,
    // even when the directory is unavailable or another tab is renewing.
    if(path==='/api/logout'&&post&&(me||remembered?.enabled(sid))){
      staff.discard(sid);
      s.run('DELETE FROM sessions WHERE digest=?',sid);
      const expired=sessionCookieFor('',0);
      res.setHeader('Set-Cookie',wx?.panel?[expired,clearFlow,wx.panel.forget(req.headers.cookie||'')]:
        adminId?[expired,clearFlow,clearLink]:expired);
      return send({ok:true});
    }
    if(!post&&path==='/api/workbench'){
      const result=panelData(s,me,wx?.panel,req.headers.cookie||'',url.searchParams);
      return result?send(result):send({wecom:!!wx?.panel&&wx.ready()},401);
    }
    if(!me&&remembered&&raw&&req.headers['x-soluna']==='1'&&path.startsWith('/api/')){
      await remembered.renew(sid);
      me=current();
    }
    if(!me)return send({error:'请登录后继续',demo,accepting:!demo&&!wx?.only&&accepting(s),
      ...(wx?.only?{wecomOnly:true,wecom:wx.ready(),direct}:{}),
      ...(adminId?{adminLogin:true,wecomPair:wx.links.read(req.headers.cookie||'')}:{})},401);
    if(remembered&&req.method!=='HEAD'&&req.headers['x-soluna']==='1'&&req.headers['x-soluna-active']==='1'
        &&/^[a-f0-9]{64}$/.test(raw)){
      // Recheck on response: a slow request may have overlapped a logout.
      extendLogin=()=>{
        if(current()?.id===me.id&&remembered.touch(sid,Date.now()))
          res.setHeader('Set-Cookie',sessionCookieFor(raw,rememberSeconds));
      };
    }
    if(path==='/api/invoices'||path==='/api/invoices/download'||path==='/api/invoices/upload'||path==='/api/invoices/upload/status'){
      const verify=()=>requireThat(invoices?.can(current(),sid),'无发票归档权限');
      verify();
      if(path==='/api/invoices/upload/status'){
        requireThat(post,'请求方式不支持',405);
        limit('invoice-status:'+me.id,6000);
        const [p]=await decode(req,4096);
        verify();
        requireThat(p?.asUser===me.id,'登录账号已更改，请重新登录。',409);
        return send(invoices.uploadStatus(p));
      }
      if(path==='/api/invoices/upload'){
        requireThat(post,'请求方式不支持',405);
        limit('invoice-upload:'+me.id,1000);
        const result=await invoices.receive(req.headers['x-invoice-attempt'],async()=>{
          requireThat(req.headers['content-type']?.startsWith('multipart/form-data'),'请选择 PDF 文件。',400);
          requireThat(+req.headers['content-length']>0,'未收到上传文件的大小，请重新选择文件。',400);
          requireThat(+req.headers['content-length']<=25*1024**2+formOverhead,'单份发票最大 25 MB。',413);
          const [p,files]=await decodeUpload();
          verify();
          requireThat(p?.asUser===me.id,'登录账号已更改，请重新登录。',409);
          requireThat(files.length===1,'每次请求请提交一份 PDF。',400);
          return invoices.upload(files[0],verify);
        });
        return send(result);
      }
      if(path==='/api/invoices/download'){
        requireThat(!post,'请求方式不支持',405);
        return await invoices.download(url.searchParams,res,req.method==='HEAD');
      }
      if(!post)return send(invoices.list(url.searchParams));
      requireThat(req.headers['content-type']?.startsWith('application/json'),'请从发票归档页面提交。',400);
      const [p]=await decode(req,32768);
      verify();
      requireThat(p?.asUser===me.id,'登录账号已更改，请重新登录。',409);
      limit('invoice:'+me.id,80);
      if(p.action==='save')limit('mail-check:'+me.id,10);
      if(p.action==='send')limit('mail-send:'+me.id,15);
      if(p.action==='image')limit('mail-image:'+me.id,20);
      if(p.action==='collect')limit('mail-collect:'+me.id,12);
      if(p.action==='checkNow')limit('invoice-verify:'+me.id,10);
      if(p.action==='auditAdvice'||p.action==='retryAudit')limit('invoice-review:'+me.id,10);
      if(['preferences','storePreferences','processSources','form','issue'].includes(p.action))limit('invoice-sites:'+me.id,18);
      return send(await invoices.change(p,sid,verify));
    }
    if(post&&path==='/api/wecom/check'){
      requireThat(wx?.check?.eligible({id:me.id,sid}),'未开放身份核对',403);
      limit('wecom-check:'+me.id,10);
      const flow=wx.check.begin(req.headers['user-agent'],{id:me.id,sid});
      res.setHeader('Set-Cookie',flow.cookie);
      return send({url:flow.url});
    }
    if(path==='/api/knowledge'){
      requireThat(draftEnabled,'当前环境未开启知识库',404);
      if(!post)return send(knowledge(s,url.searchParams.get('id'),me));
      requireThat(req.headers['content-type']?.startsWith('application/json')&&+req.headers['content-length']<32768,'请缩短条目内容',413);
      const [p]=await decode(req),who=current();
      requireThat(who?.id===me.id&&p&&typeof p==='object','请重新登录');
      const result=s.tx(()=>saveKnowledge(s,who,p));
      revision++;
      return send(result);
    }
    if(!post&&path==='/api/conversations'){
      requireThat(draftEnabled,'当前环境未开启任务对话',404);
      return send(history(s,me,url.searchParams.get('id'),url.searchParams.get('task')));
    }
    if(post&&path==='/api/office'){
      requireThat(draftEnabled,'当前环境未开启工作对话',404);
      const p=await readForm();
      requireThat(p.asUser===me.id&&current()?.id===me.id,'请重新登录',401);
      limit('office:'+me.id,40);
      const cancel=new AbortController();
      res.on('close',()=>cancel.abort());
      const file=await officeFile(s,me,p.id,p.revision,cancel.signal);
      requireThat(current()?.id===me.id,'登录已失效',401);
      res.writeHead(200,{'Content-Type':file.type,'Content-Disposition':'attachment; filename="station.'+file.ext+'"','Content-Length':file.bytes.length});
      return res.end(file.bytes);
    }
    if(post&&path==='/api/draft'){
      requireThat(draftEnabled,'当前环境未开启 AI 整理',404);
      requireThat(req.headers['content-type']?.startsWith('application/json')&&+req.headers['content-length']<65536,'请缩短工作描述',413);
      const [p]=await decode(req);
      requireThat(p&&typeof p==='object'&&p.asUser===me.id,'登录账号已更改，请重新打开任务。',409);
      limit('draft:'+me.id,40);
      limit('draft-total',900,3600000);
      const cancel=new AbortController();
      res.on('close',()=>cancel.abort());
      const proposal=await drafting.run(me.id,cancel.signal,()=>{
        const person=current();
        requireThat(person?.id===me.id&&person.manager===me.manager,'登录状态或权限已变化，请重新打开对话',409);
        return converse(s,person,p,current,cancel.signal);
      });
      if(proposal.applied)revision++;
      return send(proposal);
    }
    if(post&&path==='/api/view')return send({error:'面板已统一，请刷新后在「全部任务」选择范围。'},410);
    if(post&&path==='/api/workflows'){
      requireThat(me.manager,'仅管理员可操作任务编排');
      requireThat(req.headers['content-type']?.startsWith('application/json')&&+req.headers['content-length']<524288,'请缩短流程内容',413);
      const [p]=await decode(req),person=current();
      requireThat(person?.id===me.id&&person.manager,'登录账号或权限已变更');
      const result=s.tx(()=>workflowAction(s,person,p));
      revision++;
      return send(result);
    }
    if(post&&path==='/api/issues/policy'){
      requireThat(me.manager,'仅管理员可修改问题单设置');
      const [p]=await decode(req);
      const actor=current();
      requireThat(actor?.id===me.id&&actor.manager&&p?.asUser===me.id,'账号或权限已变更',409);
      const result=s.tx(()=>changeIssuePolicy(s,actor,p));
      revision++;
      return send(result);
    }
    if(post&&path==='/api/issues/search'){
      const p=await readForm();
      requireThat(current()?.id===me.id&&p.asUser===me.id,'请重新登录',409);
      return send({ids:findIssues(s,p.query)});
    }
    if(post&&path==='/api/issues/preview'){
      requireThat(issueAI,'当前未连接 AI，可以先按原文建单。',503);
      limit('draft:'+me.id,40);
      limit('draft-total',900,3600000);
      const [p,files]=await decodeUpload(512000);
      const verify=()=>requireThat(current()?.id===me.id&&p?.asUser===me.id,'账号已变化，请重新打开问题单。',409);
      verify();
      const cancel=new AbortController();
      res.on('close',()=>cancel.abort());
      const result=await drafting.run(me.id,cancel.signal,()=>previewIssue(p,files,me.id,cancel.signal));
      if(cancel.signal.aborted)return;
      verify();
      return send(result);
    }
    if(!post&&path==='/api/issues'){
      const id=Number(url.searchParams.get('id'));
      return send({me:me.id,issue:issueDetail(s,id)});
    }
    if(!post&&path==='/api/state'){
      const includeIssues=url.searchParams.get('issues')==='1';
      const ver=[revision,me.id,me.manager,url.searchParams.get('history')==='all'?'all':'recent',+includeIssues].join('-')+'-'+new Date(Date.now()+28800000).toISOString().slice(0,16);
      if(url.searchParams.get('v')===ver)return send({same:true});
      const info={...(stage?{}:accountData(s,me,demo)),...wx?.identity?.view(me,sid)};
      if(remembered?.enabled(sid))info.remembered=true;
      if(invoices?.can(me,sid))info.invoiceAccess=true;
      if(direct&&me.active&&hrmMenu?.id===me.id&&hrmMenu.team===me.team&&hrmMenu.name===me.name)info.hrmEntry=true;
      if(adminId&&me.manager&&!stage){
        info.accepting=false;
        info.applications=[];
        info.accounts=info.accounts.map(({id,login})=>({id,login,primary:id===adminId,...wx.links.status(id)}));
      }
      return send({...state(s,me,demo,url.searchParams.get('history')==='all'),ver,draftEnabled,...info,
        issueDesk:{...issueDesk(s,me,includeIssues),ai:issueAI},
        ...(me.manager&&url.searchParams.get('workflows')==='1'?{workflows:workflowState(s,me)}:{}),
        ...(adminId?{wecomTeam:true,localAdmin:!!me.localAdmin}:{}),
        ...(wx?.only?{wecomOnly:true}:{}),
        ...(wx?.check?.eligible({id:me.id,sid})?{canCheckWecom:true,wecomMatched:wx.check.take(sid)}:{}),
        ...(me.manager?{...meetingState(s,me),meetingTextLimit:draftEnabled?maxMeetingText:0}:{})});
    }
    if(post&&['/api/meeting-text/preview','/api/meeting-text/confirm'].includes(path)){
      requireThat(me.manager,'仅管理员可从会议全文提取事项。');
      const cap=2*1024**2;
      requireThat(req.headers['content-type']?.startsWith('application/json'),'请提交会议文本。',400);
      requireThat(+req.headers['content-length']<cap,'会议内容过长，请按议题分次提取。',413);
      const [p]=await decode(req,cap);
      const actor=()=>{
        const person=current();
        requireThat(person?.manager&&person.id===me.id&&p?.asUser===me.id,'登录账号或权限已变化，请重新打开会议事项。',409);
        return person;
      };
      const person=actor(),input=transcriptInput(p);
      if(path.endsWith('/confirm')){
        const result=s.tx(()=>confirmTranscript(s,person,input,p));
        if(result.saved)revision++;
        return send(result);
      }
      requireThat(draftEnabled,'当前环境未开启 AI 整理。',503);
      limit('draft:'+me.id,40);
      limit('draft-total',900,3600000);
      const cancel=new AbortController();
      res.on('close',()=>cancel.abort());
      const result=await drafting.run(me.id,cancel.signal,()=>previewTranscript(s,actor(),input,modelConfig(),cancel.signal));
      if(cancel.signal.aborted)return;
      actor();
      return send(result);
    }
    if(post&&(path==='/api/import/preview'||path==='/api/import/confirm')){
      requireThat(me.manager&&!demo,'真实会议纪要仅限独立工作区管理员导入');
      const [p,files]=await decode(req,undefined,12_000_000+formOverhead);
      requireThat(files.length===1&&/\.xlsx$/i.test(files[0].name),'请选择一份 .xlsx 文件',400);
      const bytes=Buffer.from(await files[0].arrayBuffer()),book=await readMinutes(bytes);
      const actor=current();
      requireThat(actor?.manager&&actor.id===me.id);
      const confirmation=path.endsWith('confirm');
      if(confirmation)requireThat(typeof p?.hash==='string'&&p.hash.length===64,'请先预览文件',400);
      const output=s.tx(()=>prepareImport(s,actor,book,files[0].name.slice(0,160),bytes,confirmation?p.hash:null));
      if(confirmation)revision++;
      return send(output);
    }
    const archive=path.match(/^\/archive\/(batch|file)\/(\d+)$/);
    if(!post&&archive){
      requireThat(me.manager);
      const row=s.get(archive[1]==='batch'?'SELECT original name,source content FROM meeting_batches WHERE id=?':
        `SELECT f.file name,f.content FROM meeting_files f LEFT JOIN meeting_notes n ON n.id=f.note
          LEFT JOIN meeting_deletions d ON d.item=n.item WHERE f.id=? AND d.item IS NULL`,Number(archive[2]));
      requireThat(row,'资料不存在',404);
      res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(row.name)});
      return res.end(row.content);
    }
    if(!post&&/^\/(?:issue-files\/\d+|files\/\d+(?:\/original)?)$/.test(path)){
      const row=path.startsWith('/issue-files/')?
        s.get('SELECT * FROM issue_files WHERE id=?',Number(path.split('/').at(-1))):
        downloadFile(s,me,Number(path.split('/')[2]),path.endsWith('/original'));
      requireThat(row,'附件不存在或没有权限',404);
      const filename=join(dir,'files',row.key);statSync(filename);
      res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(row.filename),'Content-Length':row.bytes});
      return createReadStream(filename).on('error',()=>res.destroy()).pipe(res);
    }
    if(post&&['/api/staff/preview','/api/staff/revise','/api/staff/confirm'].includes(path)){
      requireThat(!stage&&!demo&&me.manager,'当前模式不允许导入员工。');
      const upload=path.endsWith('/preview');
      limit('staff:'+me.id,60);
      requireThat(+req.headers['content-length']<=(upload?4*1024**2+16384:65535),'文件过大或修改内容过长。',413);
      requireThat(req.headers['content-type']?.startsWith(upload?'multipart/form-data':'application/json'),'请求格式不正确。',400);
      const [p,files]=await decode(req,undefined,4*1024**2+16384);
      if(upload){
        requireThat(files.length===1,'请选择一份员工通讯录。',400);
        const book=await readStaff(files[0].name,Buffer.from(await files[0].arrayBuffer()));
        const actor=current();
        requireThat(actor?.manager&&actor.id===me.id);
        return send(staff.preview(sid,book));
      }
      const actor=current();
      requireThat(actor?.manager&&actor.id===me.id);
      requireThat(p&&typeof p.id==='string','请先上传预览。',400);
      if(path.endsWith('/revise'))return send(staff.revise(sid,p));
      const result=await credentialWork(()=>staff.confirm(sid,p,current));
      revision++;
      return send(result);
    }
    if(post&&path==='/api/account'){
      requireThat(!demo);
      const p=await readForm();
      const person=current();
      requireThat(person,'登录已失效，请重新登录。');
      if(direct&&p.action==='syncDirectory'){
        requireThat(person.manager===1&&p.confirmed===true&&Object.keys(p).length===2);
        limit('directory:'+person.id,6);
        try{
          const result=await wx.identity.synchronize(sid);
          revision++;return send(result);
        }catch(e){
          if(e instanceof InputError)throw e;
          throw new InputError('未能完整核对通讯录，本次未写入。请核对应用范围后重试。',503);
        }
      }
      if(direct){
        limit('direct:'+person.id,30);
        const result=s.tx(()=>wx.identity.manage(person,sid,p));
        revision++;return send(result);
      }
      if(stage==='prepare'){
        requireThat(person.manager===1&&!person.localAdmin&&person.id===adminId&&
          p.action==='prepareDirect'&&p.confirmed===true,'当前仅允许主管理员核对本人的企微身份。');
        limit('attest:'+person.id,10);
        const flow=wx.attest(req.headers['user-agent'],sid);
        res.setHeader('Set-Cookie',flow.cookie);
        return send({url:flow.url});
      }
      if(p.action==='password'){
        requireThat(!wx?.only||person.localAdmin,'请使用主管理员的密码登录后修改。');
        limit('pw:'+person.id,10);
        const result=await credentialWork(()=>changePassword(s,person,p,current));
        res.setHeader('Set-Cookie',sessionCookieFor('',0));
        revision++;return send(result);
      }
      if(adminId&&['bindWx','unbindWx','wxManager'].includes(p.action)){
        requireThat(person.manager===1&&person.localAdmin,'请使用主管理员的密码登录后管理企微身份。');
        limit('link:'+person.id,60);
        const result=s.tx(()=>wx.links.manage(person.id,p));
        revision++;return send(result);
      }
      const result=s.tx(()=>administer(s,person,p,adminId));
      revision++;return send(result);
    }
    if(post&&['/api/action','/api/issues','/api/files'].includes(path)){
      const library=path==='/api/files';
      if(library)requireThat(me.manager,'仅管理员可以管理文件');
      const [p,attachments]=await decodeUpload();
      requireThat(p&&typeof p==='object'&&typeof p.action==='string','请填写操作内容',400);
      const issue=path==='/api/issues';
      if(library)requireThat(p.action.startsWith('file-')&&!p.dialogue&&p.asUser===me.id,'请重新打开文件库',409);
      if(issue)requireThat(p.action.startsWith('issue-')&&!p.dialogue&&p.asUser===me.id,'请重新打开问题单',409);
      if(p.action==='publishDrafts'||p.dialogue)requireThat(draftEnabled,'当前环境未开启草稿发布',404);
      if(p.action==='publishDrafts')requireThat(p.dialogue?.id,'请先整理并核对任务');
      if(p.dialogue)requireThat(!['meetingNote','meetingPublish','meetingRevise','meetingNew','meetingDelete'].includes(p.action));
      if(attachments.length){
        const disk=statfsSync(dir);
        requireThat(disk.bavail*disk.bsize>2*1024**3+uploadBytes,'磁盘可用容量不足，请联系管理员',507);
      }
      if(p.action==='meetingNote'){
        requireThat(me.manager);
        const uploads=[];
        for(const file of attachments)uploads.push({name:file.name.slice(0,150),bytes:Buffer.from(await file.arrayBuffer())});
        const person=current();
        requireThat(person?.manager);
        const result=s.tx(()=>act(s,person,p,[],demo,uploads));
        revision++;return send(result);
      }
      for(const file of attachments){
        if(library)requireThat(file.name.length<=160,'文件名最多 160 字，请缩短后上传',400);
        const key=randomUUID(),filename=file.name.replace(/[\\/\x00-\x1f\x7f]/g,'_').slice(0,160);
        const output=await open(join(dir,'files',key),'wx');
        created.push({filename,key,bytes:file.size});
        try{await output.writeFile(file.stream())}finally{await output.close()}
      }
      const person=current();requireThat(person,'请重新登录',401);
      if(p.dialogue&&created.length)requireThat(!s.get(`SELECT 1 FROM conversations c JOIN conversation_turns m ON m.thread=c.id AND m.revision=c.revision
          WHERE c.id=? AND c.author=? AND (c.confirmed IS NOT NULL OR json_extract(m.proposal,'$.receipt') IS NOT NULL)`,String(p.dialogue.id),person.id),'本次提交已完成，请勿重复上传',409);
      const result=s.tx(()=>library?manageFiles(s,person,p,created):
        issue?issueAction(s,person,p,created):applyProposal(s,person,p,created,demo));
      created.length=0;revision++;return send(result);
    }
    return send({error:'没有这个页面'},404);
  }catch(e){
    for(const f of created)try{unlinkSync(join(dir,'files',f.key))}catch{}
    if(!(e instanceof InputError))console.error(e.code||e.name);
    if(!res.headersSent)send({error:e instanceof InputError?e.message:'操作未完成，请刷新重试'},e.status||500);
  }finally{if(reserved){uploading--;uploadBytes-=reserved}}
});
server.listen(port,'127.0.0.1',()=>{
  invoices?.start();
  runSchedules();
  setInterval(runSchedules,15000).unref();
  console.log('任务驿站',origin,demo?'local demo':'team',draftEnabled?'assistant=on':'assistant=off');
});
