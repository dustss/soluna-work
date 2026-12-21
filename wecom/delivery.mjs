import {board,counts,sameBoard,taskCard} from './station.mjs';

function failed(topic,e){
  console.error('WeCom '+topic+' unavailable',Number.isSafeInteger(e?.providerCode)?e.providerCode:'');
}
const reviewKinds=['output','reviewHandoff'];
const notices=new Set(['input','assign','return',...reviewKinds]);

// Only this process's future writes can enqueue a message. The queue row
// commits with the task. No history scan or network call in the transaction.
export function delivery(s,wx,now=Date.now){
  s.db.exec(`CREATE TABLE IF NOT EXISTS wx_task_delivery(
    event INTEGER PRIMARY KEY,task INTEGER UNIQUE NOT NULL,kind TEXT NOT NULL,
    person INTEGER NOT NULL,created INTEGER NOT NULL,attempts INTEGER DEFAULT 0,
    retry INTEGER DEFAULT 0)`);
  s.taskNotice=(event,task,kind,person,actor)=>{
    if(!notices.has(kind)&&!['accept','complete','delete'].includes(kind))return;
    s.run('DELETE FROM wx_task_delivery WHERE task=?',task);
    if(notices.has(kind)&&person&&person!==actor)
      s.run('INSERT INTO wx_task_delivery(event,task,kind,person,created) VALUES(?,?,?,?,?)',event,task,kind,person,now());
  };
  function current(job){
    const t=s.get(`SELECT t.id,t.owner,t.status,t.due,a.reviewDue,
        CASE WHEN a.mode='publisher' THEN t.creator ELSE t.reviewer END reviewer
      FROM wx_task_delivery q JOIN live_tasks t ON t.id=q.task JOIN agreements a ON a.task=t.id
      WHERE q.event=?`,job.event);
    if(!t)return;
    if(reviewKinds.includes(job.kind)?
      t.status==='review'&&t.reviewer===job.person&&t.owner!==job.person:
      t.status==='doing'&&t.owner===job.person)return t;
  }
  const forget=id=>s.run('DELETE FROM wx_task_delivery WHERE event=?',id);
  let sending=false,refreshing=false,checkAt=0,enabled=false,epoch;
  async function send(){
    if(sending)return;
    sending=true;
    try{
      for(const job of s.all('SELECT * FROM wx_task_delivery WHERE retry<=? ORDER BY event LIMIT 10',now())){
        try{
          const t=current(job);
          if(!t||now()-job.created>=3600000){forget(job.event);continue}
          const channel=wx.channel();
          if(!channel.eligible(job.person)){forget(job.event);continue}
          const card=taskCard(job,t);
          const result=await channel.call('message/send',card,job.person,()=>!!current(job));
          if(result.invaliduser||result.unlicenseduser||Number(result.errcode)!==0)
            failed('recipient');
          forget(job.event);
        }catch(e){
          failed('notice',e);
          if(job.attempts>=6)forget(job.event);
          else s.run('UPDATE wx_task_delivery SET attempts=attempts+1,retry=? WHERE event=?',
            now()+Math.min(600000,10000*3**job.attempts),job.event);
        }
      }
    }finally{sending=false}
  }
  const cache=new Map();
  async function refresh(){
    if(refreshing)return;
    refreshing=true;
    try{
      const channel=wx.channel();
      const generation=channel.agentid+'/'+channel.at;
      if(epoch!==generation){cache.clear();checkAt=0;enabled=false;epoch=generation}
      if(now()>=checkAt){
        checkAt=now()+60000;
        const next=sameBoard(await channel.call('agent/get_workbench_template'));
        if(!next)cache.clear();
        enabled=next;
        if(enabled)checkAt=now()+900000;
      }
      if(!enabled)return;
      const rows=counts(s),active=new Set(rows.map(r=>r.person));
      for(const id of cache.keys())if(!active.has(id))cache.delete(id);
      for(const row of rows){
        const id=row.person,value=board(row),key=JSON.stringify(value),prev=cache.get(id);
        if(prev&&(prev.retry>now()||prev.key===key&&prev.until>now()))continue;
        try{
          if(!channel.eligible(id))continue;
          await channel.call('agent/set_workbench_data',value,id);
          cache.set(id,{key,until:now()+3600000,retry:now()+7500});
        }catch(e){
          failed('workbench member',e);
          cache.set(id,{retry:now()+60000});
        }
      }
    }finally{refreshing=false}
  }
  return {send,refresh};
}

export function startDelivery(s,wx){
  const {send,refresh}=delivery(s,wx);
  function poll(fn,ms,topic){
    const tick=()=>fn().catch(e=>failed(topic,e));
    setInterval(tick,ms).unref();
    setImmediate(tick);
  }
  poll(send,3000,'notice');
  poll(refresh,8000,'workbench');
}
