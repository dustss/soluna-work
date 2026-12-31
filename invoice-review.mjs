import {createHash} from 'node:crypto';
import {stamp,token} from './db.mjs';
import {check,requireThat} from './checks.mjs';

const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const version=1;
const levels=['normal','explain','high','block'];
const decisions=['pending','approved','hold','excluded'];
// A decision records the operator's choice. The risk/reasons columns are the
// automatic findings at that time, including for choices made before this UI.
const choices=new Map([
  ['approved',['normal','approved','人工确认可报销']],
  ['explain',['explain','pending','人工标为待核实']],
  ['high',['high','pending','人工标为高风险']],
  ['block',['block','pending','人工标为建议拦截']],
  ['hold',['explain','hold','人工标为待补材料']],
  ['excluded',['block','excluded','人工确认不予报销']]
]);
function eligible(a){
  return a.state==='approved'||(a.state==='pending'&&a.risk==='normal');
}
const fallback='PDF 解析进程超时或中断，请核对原件并重新审核。';
const sceneOptions=['日常办公','差旅出行','员工用餐','客户接待','员工福利','活动物资','其他用途'];
const add=(map,k,id)=>{if(k){if(!map.has(k))map.set(k,[]);map.get(k).push(id)}};
const stale='发票或审核结果已更新，请刷新后重新核对。';

export function invoiceName({category,issued,amount,number,id}){
  return [category||'类目待核对',issued||'日期待核对',amount?amount+'元':'金额待核对',number||'编号'+id].join('_')+'.pdf';
}

export function openReview(db,{profile,inspect,live,advise}){
  db.exec('CREATE TABLE IF NOT EXISTS invoice_evidence('+
    'item INTEGER PRIMARY KEY,revision INTEGER NOT NULL,profile TEXT NOT NULL,record TEXT NOT NULL,checked TEXT NOT NULL,facts TEXT NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS invoice_decisions('+
    'seq INTEGER PRIMARY KEY,item INTEGER NOT NULL,basis TEXT NOT NULL,actor INTEGER NOT NULL,at TEXT NOT NULL,'+
    'decision TEXT NOT NULL,note TEXT NOT NULL,risk TEXT NOT NULL,reasons TEXT NOT NULL);'+
    'CREATE INDEX IF NOT EXISTS invoice_decision_item ON invoice_decisions(item,seq DESC);'+
    'CREATE TRIGGER IF NOT EXISTS invoice_evidence_delete AFTER DELETE ON entries BEGIN '+
    'DELETE FROM invoice_evidence WHERE item=OLD.id; END;'+
    'CREATE TRIGGER IF NOT EXISTS invoice_evidence_change AFTER UPDATE OF kind,rev,sha ON entries '+
    'WHEN NEW.rev<>OLD.rev OR NEW.kind<>OLD.kind OR NEW.sha<>OLD.sha BEGIN DELETE FROM invoice_evidence WHERE item=OLD.id; END;');
  const q=s=>db.prepare(s);
  const context=()=>{
    const {account,buyer}=profile();
    return {key:hash([version,account,buyer?.title,buyer?.tax]),buyer:buyer||{}};
  };
  const todo=q("SELECT e.id,e.sha,e.rev,e.category,e.issued,e.amount,e.number,e.rule,e.received FROM entries e "+
    "LEFT JOIN invoice_evidence a ON a.item=e.id WHERE e.kind='invoice' AND (a.item IS NULL OR a.profile<>? OR a.revision<>e.rev) ORDER BY e.id DESC LIMIT 12");
  const store=q("INSERT OR REPLACE INTO invoice_evidence(item,revision,profile,record,checked,facts) "+
    "SELECT id,rev,?,?,?,? FROM entries WHERE id=? AND rev=? AND kind='invoice' AND sha=?");
  const rename=q("UPDATE entries SET category=?,filename=?,rev=rev+1 WHERE id=? AND rev=0 AND kind='invoice' AND rule='票面文字' AND sha=?");
  let running=null,failure='',closed=false;
  async function read(items,buyer){
    try{
      const {results}=await inspect({action:'audit',items,buyer});
      if(results?.length===items.length)return results;
    }catch{}
    if(items.length===1)return [{level:1,tags:[],reasons:[fallback],failed:true}];
    // Isolate a pathological PDF without leaving the other items unreviewed.
    const results=[];
    for(const item of items){
      if(closed||!live())break;
      results.push(...await read([item],buyer));
    }
    return results;
  }
  async function drain(){
    failure='';
    while(!closed&&live()){
      const {key,buyer}=context(),items=todo.all(key);
      if(!items.length)break;
      const facts=await read(items,buyer);
      if(closed||!live())break;
      if(key!==context().key)continue;
      db.exec('BEGIN IMMEDIATE');
      try{
        items.forEach((row,i)=>{
          const item=facts[i];
          if(item.category&&item.category!==row.category&&row.rev===0&&row.rule==='票面文字'){
            const file=invoiceName({...row,category:item.category});
            if(!rename.run(item.category,file,row.id,row.sha).changes)return;
            row.rev++;
          }
          store.run(key,token(),stamp(),JSON.stringify(item),row.id,row.rev,row.sha);
        });
        db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');throw e}
    }
  }
  function refresh(){
    if(!running)running=drain().catch(()=>{failure='报销审核未完成，请重试。原件和已保存的确认记录已保留。'}).finally(()=>{running=null});
    return running;
  }

  // Recompute both sides of a collision across the entire archive, even when
  // only one month/page of a filtered list is visible.
  function snapshot(){
    const {key}=context();
    const rows=q("SELECT e.id,e.rev,e.issued,e.amount,e.number,a.record,a.facts,a.checked,"+
      "d.seq,d.at,d.actor,d.decision,d.note FROM entries e LEFT JOIN invoice_evidence a "+
      "ON a.item=e.id AND a.revision=e.rev AND a.profile=? LEFT JOIN invoice_decisions d "+
      "ON d.seq=(SELECT max(seq) FROM invoice_decisions WHERE item=e.id) WHERE e.kind='invoice' ORDER BY e.id").all(key);
    const numbers=new Map(),orders=new Map(),bodies=new Map(),out=new Map();
    for(const row of rows){
      row.info=row.facts?JSON.parse(row.facts):null;
      const vendor=row.info?.seller;
      row.order=vendor&&row.issued&&row.amount&&[vendor,row.issued,row.amount].join('/');
      add(numbers,row.number,row.id);
      add(orders,row.order,row.id);
      add(bodies,row.info?.body,row.id);
    }
    for(const row of rows){
      const facts=row.info;
      const reasons=[...(facts?.reasons||['正在核对发票原件与购方信息。'])];
      const matches=(numbers.get(row.number)||[]),similar=(orders.get(row.order)||[]);
      let severity=facts?.level??0;
      const warn=(priority,reason)=>{
        if(severity===0&&facts)reasons.length=0;
        severity=Math.max(priority,severity);reasons.unshift(reason);
      };
      if(similar.length>1){
        const identical=bodies.get(facts?.body)?.length>1;
        warn(identical?2:1,'同一销方在同一天开出 '+similar.length+' 张同金额发票，'+
          (identical?'另有票据除票号外提取文字相同，':'')+'请逐笔核实订单和支付，避免重复列支。');
      }
      if(matches.length>1)warn(row.number.length===20?3:1,'发现相同票号，请核对原票、发票代码和报销台账。');
      const peers=[...new Set([...matches,...similar])].filter(id=>id!==row.id);
      const autoRisk=facts?levels[severity]:'waiting';
      const basis=hash([row.record,row.id,row.rev,autoRisk,peers]);
      // Bind manual priority to the archived item (immutable, non-reused id).
      // A fresh scan changes the revision guard, never the user's decision.
      const manual=choices.get(row.decision);
      const [risk,state,reason]=manual||[autoRisk,'pending'];
      out.set(row.id,{risk,state,manual:!!manual,autoRisk,autoReasons:reasons,reasons:manual?[reason]:reasons,
        peers:peers.slice(0,20),tags:facts?.tags||[],tips:facts?.tips||[],checked:row.checked,
        note:manual?row.note:'',at:manual?row.at:null,actor:manual?row.actor:null,
        revision:hash([basis,row.seq]),basis});
    }
    return out;
  }
  function filters(params,kind){
    const risk=params.get('risk')||'all',decision=params.get('decision')||'all';
    check(risk==='all'||kind==='invoice'&&[...levels,'waiting'].includes(risk),'风险等级无效');
    check(decision==='all'||kind==='invoice'&&[...decisions,'eligible','attention','manual'].includes(decision),'确认状态无效');
    const reviews=kind==='other'?new Map():snapshot();
    const counts={},statuses={},ids=[];
    return {
      scope(rows,include=()=>true){
        for(const {id} of rows){
          const a=reviews.get(id);
          if(!a)continue;
          const keys=['all',a.state];
          if(a.manual)keys.push('manual');
          if(eligible(a))keys.push('eligible');
          else if(a.state==='pending'&&a.risk!=='waiting')keys.push('attention');
          const r=risk==='all'||risk===a.risk,s=keys.includes(decision);
          if(!include(id,r&&s))continue;
          if(s)for(const k of ['all',a.risk])counts[k]=(counts[k]||0)+1;
          if(r)for(const k of keys)statuses[k]=(statuses[k]||0)+1;
          if(r&&s)ids.push(id);
        }
        return risk==='all'&&decision==='all'&&ids.length===rows.length?null:JSON.stringify(ids);
      },
      attach(rows){
        for(const row of rows)if(reviews.has(row.id)){
          const {basis,...audit}=reviews.get(row.id);row.audit=audit;
        }
        return {risk,decision,retryable:!!q("SELECT 1 FROM invoice_evidence WHERE json_extract(facts,'$.failed')=1 LIMIT 1").get(),riskCounts:counts,decisionCounts:statuses,auditing:!!running,auditError:failure};
      }
    };
  }

  function selection(ids){
    const map=snapshot(),warnings=[],versions=[];
    let attention=false;
    for(const id of ids){
      const entry=map.get(id);
      requireThat(entry,stale,409);
      const {risk,state,revision,reasons}=entry;
      versions.push(revision);
      if(eligible(entry))continue;
      if(['high','block'].includes(risk)||['hold','excluded'].includes(state))attention=true;
      warnings.push({id,state,risk,reason:reasons[0]});
    }
    return {warnings,attention,digest:hash(versions)};
  }
  async function change(p,verify){
    verify();
    if(p.action==='retryAudit'){
      q("DELETE FROM invoice_evidence WHERE json_extract(facts,'$.failed')=1").run();
      refresh();return {ok:true};
    }
    check(Number.isSafeInteger(p.id)&&p.id>0,'请先选择电子发票。');
    function current(){
      const record=snapshot().get(p.id);
      requireThat(record&&record.revision===p.auditRevision,stale,409);
      requireThat(record.risk!=='waiting','请等待本张发票完成自动审核。',409);
      return record;
    }
    const record=current();
    if(p.action==='auditHistory'){
      const rows=q('SELECT at,actor,decision,note,risk,reasons FROM invoice_decisions WHERE item=? ORDER BY seq DESC LIMIT 20').all(p.id);
      const trip=record.tags.some(t=>['交通出行','住宿','机票','机票退改'].includes(t))?
        q("SELECT id,issued,category,amount FROM entries WHERE kind='invoice' AND id<>? AND "+
          "category IN ('机票','住宿','交通出行','机票退改') AND abs(julianday(issued)-julianday((SELECT issued FROM entries WHERE id=?)))<=3 "+
          "ORDER BY issued DESC,id DESC LIMIT 12").all(p.id,p.id):[];
      return {trip,rows:rows.map(r=>({...r,reasons:JSON.parse(r.reasons)})),scenes:advise?sceneOptions:[]};
    }
    if(p.action==='auditAdvice'){
      check(advise&&p.consent===true&&sceneOptions.includes(p.scene),'请选择实际场景并确认请求 AI 建议。');
      const response=await advise({场景:p.scene,费用类型:record.tags,风险等级:record.risk,存在相近票据:!!record.peers.length});
      verify();current();
      requireThat(typeof response?.advice==='string'&&response.advice.trim(),'未获得有效建议，请自行核对。',502);
      return {advice:response.advice.slice(0,400)};
    }
    check(p.action==='auditDecision'&&p.confirmed===true&&(p.decision==='pending'||choices.has(p.decision))&&
      Number.isSafeInteger(p.asUser),'请选择有效的报销合规分类。');
    const note=typeof p.note==='string'?p.note.trim():'';
    check(note.length<=500,'审核说明须在 500 字内。');
    verify();
    db.exec('BEGIN IMMEDIATE');
    try{
      current();
      q('INSERT INTO invoice_decisions(item,basis,actor,at,decision,note,risk,reasons) VALUES(?,?,?,?,?,?,?,?)')
        .run(p.id,record.basis,p.asUser,stamp(),p.decision,note,record.autoRisk,JSON.stringify(record.autoReasons));
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e}
    return {ok:true};
  }
  return {refresh,filters,selection,change,close(){closed=true}};
}
