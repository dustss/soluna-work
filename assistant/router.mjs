// Decisions are suggestions. Resolve identities, targets and public search terms here.
import {check} from '../checks.mjs';
import {taskAccess} from '../visibility.mjs';
const trim=(v,n=100)=>typeof v==='string'?v.trim().slice(0,n):'';
const normalize=v=>v.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const taskRefs=text=>[...new Set([...text.matchAll(/(?:[#＃]|任务(?:编号|号)?\s*[:：]?\s*第?)(\d{1,9})(?![\d件箱套分钟小时])/g)].map(m=>+m[1]))];
const noWeb=/(?:不要|不必|不用|无需|禁止|别|不准|不)(?:去|再|上网)?(?:联网|上网|外搜|查网|查外网|搜外网|搜索网页|网络搜索|查公开资料)|只(?:看|查|用)(?:内部|公司|知识库)/;
const noChange=/(?:暂不|先别|不要|不用|无需|不必|不想|禁止|请勿|别)(?:帮我|自动|先|直接|实际)?(?:写|记|更新|建|创建|发布|修改|操作|提交|保存|变更|派发)|只(?:是|想)?(?:问|看看|咨询|查一下)|假设|假如/;
const secret=/密码|口令|账号|验证码|密钥|保密|内部|客户|机密|手机号|通讯录|我司|本公司|我们|员工|报价单|合同号|订单号|私有|api.?key|token|secret|sk-[\w-]+|@|[#＃]|[=&\\]|https?:|(?:\d[ -]?){7}/i;
const generic=/官方文档|官方网站|如何|官网|官方|文档|规则|政策|最新|搜索|查询|指南|使用|说明|教程|时间|天气|预报|今天|明天|资料|公开|标准|信息|最新消息|最新规定|接口|限制|参数|价格|要求|新闻|日期|发布|更新|动态|规定|方法|来源|步骤|案例|介绍|中文|www|official|documentation/gi;
function publicQuery(s,text,query,previous){
  if(!query||noWeb.test(text)||[...query].length>128||secret.test(query)||/[?？]/.test(query)||/[\r\n]/.test(query))return '';
  const q=normalize(query);
  if(!q)return '';
  const people=s.all("SELECT name,nickname FROM people WHERE active=1");
  if(people.some(p=>[p.name,p.nickname].some(n=>n&&n.length>=2&&q.includes(normalize(n)))))return '';
  // Only terms grounded in user-supplied public text or a previously checked
  // search can reach Search. Never accept words from task context or model replies.
  const publicParts=text.split(/[，。；,;\n！!]/).filter(s=>!secret.test(s)&&!/本周任务|任务[编号]|同事|项目代号|内部代号|代号为|邮箱/.test(s));
  const allowed=normalize([...publicParts,previous].join(' '));
  const terms=query.replace(generic,' ').match(/[a-zA-Z0-9._-]+|[\p{Script=Han}]+/gu)||[];
  for(const word of terms){
    const part=normalize(word);
    if(!part||allowed.includes(part))continue;
    if(!/^[\p{Script=Han}]+$/u.test(part)||part.length<3)return '';
    for(let i=1;i<part.length;i++)if(!allowed.includes(part.slice(i-1,i+1)))return '';
  }
  if(!terms.length&&!allowed.includes(q))return '';
  return query;
}

function chooseTask(s,me,text,hint,anchor){
  const refs=taskRefs(text);
  const tasks=s.all(`SELECT t.id,t.title,t.status,t.due,t.owner,p.name AS ownerName,
    t.owner=? OR t.reviewer=? OR EXISTS(SELECT 1 FROM helpers h WHERE h.person=? AND h.task=t.id) AS related
    FROM ${taskAccess(s,me).table} t JOIN people p ON t.owner=p.id ORDER BY related DESC, t.updated DESC,t.id DESC`,me.id,me.id,me.id);
  const candidates=(rows,body)=>({scope:'clarify',body,choices:rows.slice(0,6).map(({id,title,status,owner})=>({id,title,status,owner}))});
  if(refs.length>1)return candidates(tasks.filter(t=>refs.includes(t.id)),'这次想先处理哪一项？');
  if(refs.length===1){
    const task=tasks.find(t=>t.id===refs[0]);
    return task?{taskId:task.id,explicit:true}:candidates([],'没有找到这个编号。请告诉我任务名称或正确的编号。');
  }
  const msg=normalize(text),term=normalize(hint);
  const exact=tasks.filter(t=>normalize(t.title).length>1&&msg.includes(normalize(t.title)));
  const anchored=tasks.find(t=>t.id===anchor);
  if(exact.length===1)return {taskId:exact[0].id,explicit:true};
  const match=term.length>=2&&msg.includes(term)?tasks.filter(t=>normalize(t.title).includes(term)):[];
  if(!exact.length&&anchored&&!match.length&&(!term||/^(这个|刚才|当前|本项|上面|原来|该任务|这项|这件)/.test(term))){
    return {taskId:anchor,explicit:true,fromContext:true};
  }
  if(!exact.length&&match.length===1)return {taskId:match[0].id,explicit:term.length>=4};
  let rows=exact.length?exact:match;
  if(!rows.length){
    const terms=new Set();
    for(let i=1;i<msg.length;i++)terms.add(msg.slice(i-1,i+1));
    rows=tasks.map(t=>({...t,score:[...terms].filter(w=>normalize(t.title).includes(w)).length}))
      .filter(t=>t.score>0).sort((a,b)=>b.score-a.score);
    if(!rows.length)rows=tasks.filter(t=>t.related&&t.status!=='done');
  }
  return candidates(rows,'你指的是哪项任务？可以直接说名称或编号。');
}

const operationOf=p=>p?.items?'create':p?.scope;
export async function routeTurn(s,me,session,input,past,model,ask,signal,selected){
  const last=past.at(-1)?.proposal, text=input.text;
  const pending=last&&!last.receipt&&last.action!=='answer'&&['create','task','daily'].includes(operationOf(last));
  const latestIds=last?.receipt?.result?.tasks;
  const target=last?.taskId||(latestIds?.length===1?latestIds[0]:null)||
    (last?.sources?.filter(x=>x.kind==='task').length===1?last.sources.find(x=>x.kind==='task').id:null)||
    (!last||last.scope==='task'?session.target:null);
  const replies=past.slice(-5).map(({input,proposal:p})=>({
    text:input.text.slice(0,400),intent:p.scope||'ask',posted:!!p.receipt,
    questions:p.questions?.map(q=>q.question),waitingForTask:p.scope==='clarify'&&!!p.choices
  }));
  const pick=last?.scope==='clarify'&&last.choices;
  let pickId;
  if(selected!=null){
    check(pick&&pick.some(t=>t.id===selected)&&text==='#'+selected,'请重新选择任务');
    pickId=selected;
  }else if(pick&&/^\s*[#＃]?\d+\s*$/.test(text))pickId=Number(text.replace(/\D/g,''));
  const choice=pick&&pick.find(t=>t.id===pickId||t.title===text.trim());
  const route=choice?{intent:'task',follow:true}:await ask(model,{
    text,history:replies,now:input.now,weekday:input.weekday,
    context:{kind:'route',focusedTask:!!target,pending:pending?operationOf(last):null,
      hint:past.length?null:input.hint,waitingForTask:!!pick}
  },signal);
  check(['ask','task','create','daily','clarify','visual','document','ledger'].includes(route?.intent),'没能理解这句话，请再说一次。');
  const readonly=noChange.test(text);
  const answeringDraft=pending&&last.items&&last.questions?.length&&!/另外|另建|新建另|再建|新任务|换[一个]*话题|先不|重新开始|取消|[?？]/.test(text)&&
    (/^\s*(?:今天|明天|后天|本周|下周|周[一二三四五六日天]|\d{1,4}[月年日点号:\-]|[上下]午|由|负责人|交付物|验收|截止|协作|标准)/.test(text)||route.follow===true);
  let intent=readonly&&!['document','visual','ask','ledger'].includes(route.intent)?'ask':route.intent;
  const exportTable=intent!=='create'&&intent!=='task'&&/任务|待办|工作台账/.test(text)&&/Excel|xlsx|电子表格|台账/i.test(text)&&/导出|生成|下载|做[一个份成]|整理成|给我/.test(text);
  if((intent==='ledger'||exportTable)&&!/怎么|如何|能否|支持吗/.test(text))return {scope:'ledger'};
  if(intent==='ledger')intent='ask';
  const subject=trim(route.subject);
  const ids=taskRefs(text);
  if(!readonly&&ids.length&&intent==='ask'&&/改成|变更|申请|提交|验收通过|记录|更新进展/.test(text))intent='task';
  if(!readonly&&pending&&last.items&&!ids.length&&(route.follow===true&&intent==='task'||answeringDraft&&['clarify','create','task','ask'].includes(intent)&&!route.query))intent='create';
  if(!readonly&&pick&&ids.length===1&&/^.{0,6}[#＃]\d+.{0,3}$/.test(text))intent='task';
  if(intent==='clarify'){
    const question=trim(route.question,150);
    return {scope:'clarify',body:question&&!/口令|验证码|令牌|密钥|密码|token|https?:|手机号/i.test(question)?question:'请再说具体一点，你希望我帮你完成什么？'};
  }
  const company=route.company===true||/公司|我们(?:的)?任务|知识库|我的任务|全员|团队|哪些任务|进度如何/.test(text);
  let query=trim(route.query,200);
  if(noWeb.test(text))query='';
  if(query){
    const safe=publicQuery(s,text,query,last?.search||'');
    if(!safe)return {scope:'clarify',body:'请给我一个可以公开搜索的名称或关键词。为保护内部资料，这次没有联网。'};
    query=safe;
  }
  if(intent==='ask'&&target&&!query&&!company&&/这项任务|这个任务|刚才的任务/.test(text))intent='task';
  if(intent==='ask')return {scope:company?'chat':query?'web':'plain',query};
  if(['visual','document'].includes(intent))return {scope:intent,query,company,style:trim(route.style,20)};
  if(intent==='task'){
    const resolved=chooseTask(s,me,choice?'#'+choice.id:text,subject,target);
    if(resolved.choices)return resolved;
    // A single task citation in a general answer is a hint, not consent to post there.
    if(resolved.fromContext&&last&&!last.taskId&&!latestIds?.length)resolved.explicit=false;
    const selectedAfterQuestion=!!pick&&(!!choice||ids.length||route.follow===true);
    return {scope:'task',...resolved,prior:selectedAfterQuestion||pending&&last.taskId===resolved.taskId&&route.follow===true?session.revision:null,
      readonly,query};
  }
  const prior=pending&&operationOf(last)===intent&&(route.follow===true||answeringDraft)?session.revision:null;
  return {scope:intent,prior,query};
}
