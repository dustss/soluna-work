import {createHash} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {check,requireThat} from './checks.mjs';

const endpoint='https://openapi.nmy.cn/api/v1/skill/national-invoice-check';
const day=86400000,minute=60000,freeLimit=20000;
const local=t=>new Date(t+28800000).toISOString().slice(0,19);
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const confirmed=['normal','red','void'];
const states=[...confirmed,'mismatch','absent','failed','incomplete','pending','running'];
const quota='本月免费额度已用完，已停止查验，下月自动继续。';
const busy='查验服务暂不可用，稍后自动继续。';
const money=value=>{
  const m=/^(-?)(\d{1,12})(?:\.(\d{1,2}))?$/.exec(String(value));
  return m?Number(m[1]+m[2]+(m[3]||'').padEnd(2,'0')):null;
};
const dateOk=s=>/^\d{4}-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
export const checkSignature=r=>hash([r.sha,r.number,r.issued,r.amount]);
function missing(r){
  if(!/^\d{20}$/.test(r.number))return '需要 20 位数电发票号码，请核对票号和票种。';
  if(!dateOk(r.issued))return '缺少有效的开票日期，请核对票面。';
  if(money(r.amount)===null)return '缺少有效的价税合计，请核对票面。';
  return '';
}
const failure=(note,halt='')=>({state:'failed',note,halt});

// Only retain a local verdict. The full reply can contain bank details, tax IDs,
// private download URLs and free-form text. Never persist or echo any of them.
export function interpretCheck(status,body,row){
  const data=body?.data,info=data?.fppmxx;
  const msg=[body?.message,body?.msg,data?.cyjgMsg].join(' ');
  if(status===402||/额度|余额|余量|计费|付费|扣费|充值|套餐|用完|用尽|次数.*(?:不足|上限|用光|超限)|超[出过].*次数|quota|insufficient|payment/i.test(msg))
    return failure('柠檬云提示额度或计费限制，本月停止查验。','quota');
  if([401,403].includes(status)||/api.?key|密钥|权限|授权|鉴权|未开通|已过期/i.test(msg))
    return failure('柠檬云授权无效或缺少发票查验权限，请核对密钥。','auth');
  if(status===429||/频繁|限流|过于频密|稍后再试|超频/.test(msg))return failure('柠檬云暂时限制请求频率。','rate');
  if(status>=500)return failure('柠檬云服务异常（HTTP '+status+'）。','retry');
  if(/查无此票|查无此发票|不存在该发票|未查到|未查询到|查无此记录|发票不存在/.test(msg))
    return {state:'absent',note:'柠檬云查无此票，请核对票面或稍后复查。'};
  if(/不一致|不相符|不匹配|不符/.test(msg))return {state:'mismatch',note:'查验结果与票面不一致，请核对原件。'};
  if(status!==200||body?.code!==0){
    const code=Number.isSafeInteger(body?.code)?'，业务码 '+body.code:'';
    if(/参数|格式|校验码|开票日期|票种/.test(msg))return failure('查验参数或票种不受支持，请核对日期、票号及金额。');
    return failure('柠檬云查验失败（HTTP '+status+code+'），请查看平台请求明细。','retry');
  }
  if(!info||typeof info.fphm!=='string'||typeof info.kprq!=='string'||money(info.jshj)===null||!dateOk(info.kprq.slice(0,10)))
    return failure('查验回执缺少可核对的票号、日期或价税合计。');
  const conflicts=[];
  if(info.fphm!==row.number)conflicts.push('票号');
  if(info.kprq.slice(0,10)!==row.issued)conflicts.push('开票日期');
  if(money(info.jshj)!==money(row.amount))conflicts.push('价税合计');
  if(conflicts.length)return {state:'mismatch',note:'回执中的'+conflicts.join('、')+'与归档不一致。'};
  switch(data.fpztDm){
    case '01':return {state:'normal',note:'票号、开票日期及价税合计一致。'};
    case '02':return {state:'void',note:'原票已作废，请核对替代发票。'};
    case '03':return {state:'red',note:'原票已红冲，请核对红字发票和剩余可用金额。'};
    default:return failure('票面信息一致，平台未返回可识别的红冲或作废状态。');
  }
}

async function requestCheck(row,key,request){
  const signal=AbortSignal.timeout(18000);
  try{
    const response=await request(endpoint,{method:'POST',redirect:'error',signal,
      headers:{'Content-Type':'application/json',Authorization:'apikey='+key+'; capabilityCode=invoice_check'},
      body:JSON.stringify({fpdm:'',fphm:row.number,kprq:row.issued,jshj:row.amount,jym:'',bhsje:'',bswjlx:[]})});
    let body;
    try{body=await response.json()}catch{
      if(response.status===200)return failure('柠檬云未返回有效的查验数据。','retry');
    }
    return interpretCheck(response.status,body,row);
  }catch{return failure(signal.aborted?'柠檬云查验超时。':'无法连接柠檬云查验服务。','retry')}
}

// The append-only reservation is committed BEFORE network I/O. A timeout,
// process crash, correction or deletion can never refund a potentially used call.
export function openVerification(db,{live,config,request=fetch,now=Date.now,delay=1050}){
  db.exec("CREATE TABLE IF NOT EXISTS invoice_checks("+
    "seq INTEGER PRIMARY KEY AUTOINCREMENT,item INTEGER NOT NULL,basis TEXT NOT NULL,month TEXT NOT NULL,"+
    "started INTEGER NOT NULL,finished INTEGER,state TEXT NOT NULL DEFAULT 'running',note TEXT NOT NULL DEFAULT '',"+
    "halt TEXT NOT NULL DEFAULT '',next INTEGER NOT NULL DEFAULT 0);"+
    "CREATE INDEX IF NOT EXISTS check_history ON invoice_checks(item,basis,seq);"+
    "CREATE INDEX IF NOT EXISTS check_period ON invoice_checks(month,halt);");
  const q=sql=>db.prepare(sql);
  const archive="SELECT id,sha,number,issued,amount FROM entries WHERE kind='invoice' AND type='pdf'";
  const latest=q('SELECT * FROM invoice_checks WHERE item=? AND basis=? ORDER BY seq DESC LIMIT 1');
  const manual=new Map();
  let running,closed=false,problem='';
  function budget(at){
    const date=local(at),month=date.slice(0,7);
    let cfg;
    try{cfg=config()}catch{return {pause:'无法读取查验配置，已暂停。'}}
    if(!cfg)return null;
    if(typeof cfg.key!=='string'||!/^[A-Za-z0-9+\/=_-]{16,128}$/.test(cfg.key)||!Number.isSafeInteger(cfg.monthly)||cfg.monthly<1||
      cfg.monthly>freeLimit||!dateOk(cfg.through))return {pause:'免费额度或密钥配置无效，已暂停。'};
    const used=q('SELECT count(*) n FROM invoice_checks WHERE month=?').get(month).n;
    const limit=cfg.monthly;
    const last=q("SELECT * FROM invoice_checks WHERE month=? AND halt IN ('quota','auth') ORDER BY seq DESC LIMIT 1").get(month);
    const recent=q('SELECT * FROM invoice_checks ORDER BY seq DESC LIMIT 3').all();
    let pause='';
    if(date.slice(0,10)>=cfg.through)pause='授权已到期，请核对密钥和免费额度后更新。';
    else if(last)pause=last.note;
    else if(used>=limit)pause=quota;
    else if(local(at+minute).slice(0,7)!==month)pause='即将跨月，待新月份开始后继续查验。';
    else if(recent[0]?.halt==='rate'&&recent[0].next>at)pause='柠檬云暂时限流，稍后自动继续。';
    else if(recent.length===3&&recent.every(r=>r.halt==='retry')&&recent[0].finished+10*minute>at)pause=busy;
    return {month,limit,used,pause,expires:cfg.through,key:cfg.key};
  }
  function inspect(row,at){
    const basis=checkSignature(row),reason=missing(row);
    const last=latest.get(row.id,basis);
    const base={row,basis,last};
    if(reason)return {...base,state:'incomplete',note:reason};
    if(!last)return {...base,state:'pending',note:'等待自动查验。',due:true};
    if(!last.finished&&last.started+minute<=at)
      return {...base,state:'failed',note:'上次查验中断，未取得回执。',due:true};
    return {...base,state:last.state,note:last.note,due:!!last.next&&last.next<=at};
  }
  function present(v){
    const {state,note,last}=v;
    const at=last?.finished||last?.started;
    return {state,note,at:at?local(at):'',next:last?.next?local(last.next):'',version:last?.seq||0};
  }
  // Build one batch at a time and re-read each item just before reserving.
  // A correction or reclassification can invalidate work while another call is in flight.
  const one=q(archive+' AND id=?');
  let candidates=[];
  function pick(at){
    for(const [id,version] of manual){
      manual.delete(id);
      const row=one.get(id);
      if(!row)continue;
      const v=inspect(row,at);
      if(version===v.basis+':'+(v.last?.seq||0)&&!['running','incomplete'].includes(v.state))return v;
    }
    while(candidates.length){
      const row=one.get(candidates.pop());
      if(!row)continue;
      const v=inspect(row,at);
      if(v.due)return v;
    }
    const queue=[],follow=[];
    for(const row of q(archive+' ORDER BY id').all()){
      const v=inspect(row,at);
      if(v.due)(v.last?follow:queue).push(row.id);
    }
    candidates=queue.concat(follow).reverse();
    if(candidates.length)return inspect(one.get(candidates.pop()),at);
  }
  function reserve(){
    if(!live())return;
    db.exec('BEGIN IMMEDIATE');
    try{
      const at=now(),b=budget(at);
      if(!b||b.pause||q('SELECT 1 FROM invoice_checks WHERE finished IS NULL AND started>?').get(at-minute))return;
      const job=pick(at);
      if(!job)return;
      const {row,basis}=job;
      const seq=q('INSERT INTO invoice_checks(item,basis,month,started) VALUES(?,?,?,?)').run(row.id,basis,b.month,at).lastInsertRowid;
      return {seq,row,basis,key:b.key};
    }finally{db.exec('COMMIT')}
  }
  function finish({seq,row,basis},result){
    const {state,note,halt=''}=result,at=now();
    const history=q('SELECT started,state FROM invoice_checks WHERE item=? AND basis=? AND seq<? ORDER BY seq DESC').all(row.id,basis,seq);
    let next=0;
    const first=history.findLast(r=>r.state==='normal')?.started||at;
    if(state==='normal'){
      if(at<first+30*day)next=first+30*day;
      else if(at<first+90*day)next=first+90*day;
    }else if(halt==='quota'||halt==='auth')next=at;
    else if(halt==='rate')next=at+10*minute;
    else if(halt==='retry'||state==='absent'){
      const failures=history.findIndex(r=>confirmed.includes(r.state));
      const attempts=failures<0?history.length:failures;
      if(attempts<2)next=at+(attempts?day:10*minute);
    }
    q('UPDATE invoice_checks SET finished=?,state=?,note=?,halt=?,next=? WHERE seq=?').run(at,state,note,halt,next,seq);
  }
  async function drain(){
    while(!closed){
      const job=reserve();
      if(!job)return;
      const result=await requestCheck(job.row,job.key,request);
      if(closed)return;
      finish(job,result);
      if(delay)await wait(delay);
    }
  }
  function kick(){
    if(!running&&!closed){
      problem='';
      running=drain().catch(()=>{problem='查验任务中断，已保留用量记录，请检查归档服务。'}).finally(()=>{running=null});
    }
    return running;
  }
  function snapshot(){
    const at=now(),b=budget(at);
    const items=new Map();
    if(b||q('SELECT 1 FROM invoice_checks LIMIT 1').get()){
      for(const row of q(archive).all())items.set(row.id,inspect(row,at));
    }
    return {items,at,b};
  }
  function filters(params,kind){
    const selected=params.get('verification')||'all';
    check(selected==='all'||(kind==='invoice'&&states.includes(selected)),'查验筛选无效');
    const {items,b}=kind==='other'?{items:new Map()}:snapshot();
    const counts={};
    return {
      include(id,matched){
        const state=items.get(id)?.state;
        if(state&&matched)for(const key of ['all',state])counts[key]=(counts[key]||0)+1;
        return selected==='all'||selected===state;
      },
      attach(rows){
        if(!b&&!items.size)return {};
        for(const r of rows)if(items.has(r.id))r.verification=present(items.get(r.id));
        return {verification:{counts,selected,running:!!running,used:b?.used,limit:b?.limit,expires:b?.expires,
          pause:b?.pause||problem||(!b?'查验配置已移除，保留历史结果。':'')}};
      }
    };
  }
  function change(p){
    check(Number.isSafeInteger(p.id),'请选择一张发票。');
    const row=one.get(p.id);
    requireThat(row&&row.id===p.id,'发票已更改，请刷新。',409);
    const at=now(),v=inspect(row,at);
    if(p.action==='checkHistory'){
      const records=q('SELECT * FROM invoice_checks WHERE item=? ORDER BY seq DESC LIMIT 30').all(row.id);
      return {history:records.map(r=>({...present({state:r.finished?r.state:r.started+minute>at?'running':'failed',
        note:r.finished?r.note:'没有收到完整回执。',last:r}),current:v.basis===r.basis}))};
    }
    const b=budget(at);
    requireThat(b&&!b.pause,b?.pause||'查验尚未配置。',409);
    requireThat(v.state!=='incomplete',v.note,409);
    requireThat(p.version===present(v).version&&p.rev===q('SELECT rev FROM entries WHERE id=?').get(p.id).rev,'票面或结果已变化，请刷新。',409);
    requireThat(!v.last||v.last.started+minute<=at,'刚刚提交过查验，请稍后查看。',409);
    manual.set(row.id,v.basis+':'+(v.last?.seq||0));kick();
    return {ok:true};
  }
  function selection(ids,prepare){
    const {items,b,at}=snapshot(),versions=[],warnings=[];
    let rechecking=0;
    for(const id of ids){
      const v=items.get(id);
      if(!v)continue;
      const stale=v.state==='normal'&&v.last.finished+day<=at;
      if(prepare&&b&&!b.pause&&(stale||v.state==='running'||v.state==='pending')){
        if(v.state!=='running')manual.set(id,v.basis+':'+(v.last?.seq||0));
        rechecking++;
      }
      versions.push([id,v.basis,v.last?.seq,v.state,stale]);
      if(v.state!=='normal'||stale)warnings.push({id,verification:v.state,reason:stale?'上次查验已超过 24 小时。':v.note||'尚未获得查验结果。'});
    }
    if(rechecking)kick();
    return {warnings,rechecking,digest:hash(versions)};
  }
  return {kick,filters,change,selection,close(){closed=true;manual.clear()}};
}
