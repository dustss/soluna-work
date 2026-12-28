import {requireThat,check,submissionDate,InputError} from './checks.mjs';
import deadlines from './web/deadlines.js';
import {stamp} from './db.mjs';
import {maxTasks} from './drafts.mjs';

const fields=['due','owner','deliverable','criteria','reviewer','brief'];
const clean=value=>typeof value==='string'?value.trim():'';
const list=value=>Array.isArray(value)?value:[];
const unique=arr=>[...new Set(arr)];
export function draftInput(data,now=stamp()){
  const text=typeof data?.text==='string'?data.text:'',intent=data?.intent??'auto';
  check(text.trim().length>0&&text.length<=8000,'请填写工作描述，最多 8000 字');
  check(['auto','single','split'].includes(intent),'请选择整理方式');
  check(!data.answers||Array.isArray(data.answers)&&data.answers.length<=2,'一次最多补充两个问题');
  const answers=list(data.answers).map(row=>{
    const field=row?.field,task=row?.task,question=clean(row?.question),answer=typeof row?.answer==='string'?row.answer:'';
    check(fields.includes(field)&&Number.isInteger(task)&&task>0&&task<=maxTasks&&question&&question.length<=160&&answer.length<=800,'请检查补充回答');
    return {task,field,question,answer};
  });
  const weekday='日一二三四五六'[new Date(now.slice(0,10)).getUTCDay()];
  // Only accept dialogue fields from the client. The server builds the permitted context.
  return {text,intent,answers,now:now.slice(0,16),weekday:'星期'+weekday};
}

export function priorityOf(text,fallback){
  const ratings={高:'紧急',大:'紧急',一般:'常规',小:'较低',低:'较低'};
  const normalized=text.replace(/(?:影响程度|优先级)(?:改为|改成|调整为|设为|为|是|[：:])?\s*(高|大|一般|小|低)(?=$|[\s，。！？、,])/g,
    (_,rating)=>'优先级'+ratings[rating]);
  const match=[...normalized.matchAll(/(?:改为|改成|调整为|设为|优先级[为是]?|定为|调为|升为|降为|^)(紧急|普通|常规|较低|低优先级)/g)].at(-1);
  return match?({'紧急':1,'普通':2,'常规':2,'较低':3,'低优先级':3})[match[1]]:fallback;
}

export function normalizeDraft(data,request,me,people){
  const tasks=list(data?.tasks);
  requireThat(tasks.length&&tasks.every(t=>t&&typeof t==='object'&&!Array.isArray(t)),'没有整理出可用任务，请再说明要完成的事情。',422);
  check(tasks.length<=maxTasks,'一次可核对 '+maxTasks+' 项任务，请分段整理。');
  check(request.intent!=='single'||tasks.length===1,'没有合并成一项，请重试或切换到自动判断。');
  const roster=people.filter(p=>p.active);
  const source=[...(request.history||[]).flatMap(h=>[h.text,...h.answers.map(a=>a.answer)]),request.text,...request.answers.map(a=>a.answer)].join('\n');
  function resolveName(raw){
    const name=clean(raw);
    if(!name)return null;
    if(['我','本人','我自己'].includes(name))return /我|本人/.test(source)?me.id:null;
    if(!source.includes(name))return null;
    const matches=roster.filter(p=>p.name===name||p.nickname===name);
    return matches.length===1?matches[0].id:null;
  }
  function keep(value,max=1500){
    const text=clean(value);
    if(text.length>max)throw new InputError('有一项内容过长，请分段整理。',422);
    return text;
  }
  const items=tasks.map((t,index)=>{
    const warnings=[];
    let ownerName=keep(t.owner,60);
    const skipReview=tasks.length===1&&/(?:不需要|无需|不用|取消|不必|免去)(?:指定|设置|安排|走)?验收|验收人(?:留空|为空|取消|清空)/.test(request.text);
    const reviewName=skipReview?'':keep(t.reviewer,60);
    const needsReview=!!reviewName||!skipReview&&t.needsReview===true;
    if(!ownerName&&tasks.length===1){
      const explicit=[...source.matchAll(/(?:^|[，。；、：:\s])(?:请|请你|麻烦|帮我)?(?:给|为)\s*([^，。；：:\s]{2,16}?)\s*(?:新建|建|创建|新增|安排|分派)(?:一[项个条])?(?:任务|工作)/gu)];
      const named=explicit.at(-1)?.[1];
      if(named&&!/(?:换人|取消|改派|改由|负责人改|移交|不再)/.test(source))ownerName=named;
    }
    let owner=resolveName(ownerName),reviewer=resolveName(reviewName);
    if(me.manager&&owner===me.id&&['我','本人','我自己'].includes(ownerName)&&
      !/(?:我|本人)(?:自己|来|负责|要|会|先|处理|整理|把|明天|今天|后天|下周|做|跟进|完成|需要)|(?:交给|派给|指派给|安排给|负责人[是为]?|由)(?:我|本人)(?!来?验收)/.test(source))owner=null;
    if(!owner&&ownerName)warnings.push('未能唯一匹配负责人“'+ownerName+'”，请核对。');
    // Only unaddressed personal drafts default to the author. An unmatched
    // or ambiguous name must stay unassigned until the author resolves it.
    if(!me.manager&&!ownerName)owner=me.id;
    if(reviewName&&!reviewer)warnings.push('未能唯一匹配验收人“'+reviewName+'”，请核对。');
    if(reviewer&&reviewer===owner){
      reviewer=null;
      warnings.push('负责人不能直接自验，请另选验收人。');
    }
    let due='';
    if(clean(t.due)){
      try{
        due=submissionDate(clean(t.due));
        if(due<deadlines.earliest(request.now))due='';
      }catch{}
      if(!due)warnings.push('原截止日期已过或无法识别，请核对新的截止日期。');
    }
    const helpers=[];
    for(const name of list(t.helpers).map(n=>keep(n,60)).filter(Boolean)){
      const id=resolveName(name);
      if(id&&id!==owner)helpers.push(id);
      if(!id)warnings.push('协作人“'+name+'”未匹配，请在更多设置中选择。');
    }
    const inputs=unique(list(t.inputs).filter(n=>Number.isSafeInteger(n)&&n>=1&&n<=index));
    if(inputs.length!==list(t.inputs).length)warnings.push('有一处前后依赖无法确认，请核对所需输入。');
    let criteria=unique((Array.isArray(t.criteria)?t.criteria:clean(t.criteria).split('\n')).map(clean).filter(Boolean)).join('\n');
    if(!criteria&&tasks.length===1){
      const required=[...source.matchAll(/(?:^|[，。；\n、,])\s*((?:列出|列清|注明|列明|写清|标明|标清|逐项列明|必须包含|需要包含)[^，。！？；\n,]{2,150})(?=[，。；\n,]|$)/gu)].at(-1)?.[1];
      if(required&&!/不要|取消|无需|不必|去掉/.test(request.text))criteria=required;
    }
    const title=keep(t.title,120),brief=keep(t.brief,3000);
    check(title||brief,'没有可用的任务内容，请补充描述。');
    return {title,brief:brief||title,deliverable:keep(t.deliverable),criteria:keep(criteria),
      owner,reviewer,needsReview,due,helpers:unique(helpers),materials:keep(t.materials,2000),limits:keep(t.limits,2000),
      priority:priorityOf(tasks.length===1?source:'',[1,2,3].includes(t.priority)?t.priority:2),inputs,warnings};
  });
  const questions=[];
  {
    const prompts={due:'提交截止日期是哪天？',owner:'由谁负责这项交付？',deliverable:'最终需要交付什么？',
      reviewer:'请哪位同事验收？',criteria:'达到什么条件才算完成？',brief:'这项工作最终要解决什么问题？'};
    const suggested=list(data.questions);
    for(const field of fields){
      for(const [i,t] of items.entries()){
        const suggestion=suggested.find(q=>q?.field===field&&q.task===i+1);
        if(t[field]&&!(suggestion&&['brief','deliverable','criteria'].includes(field)))continue;
        if(field==='reviewer'&&!t.needsReview)continue;
        const prompt=field==='due'?'':clean(suggestion?.text);
        const question=prompt&&prompt.length<=160&&!/密码|口令|密钥|API.?Key|验证码|https?:/i.test(prompt)?prompt:prompts[field];
        if(t[field]&&request.answers.some(a=>a.question===question&&a.answer))continue;
        questions.push({task:i+1,field,question});
        break;
      }
      if(questions.length===2)break;
    }
  }
  return {items,questions};
}
