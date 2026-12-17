import {createHash} from 'node:crypto';
import {check,requireThat,ids,InputError} from './checks.mjs';
import {publish,changeLink} from './tasks.mjs';

export const maxTasks=12;

// Called in the same transaction as ordinary task publication. No model output
// can change an existing task, grant self-review or make the caller a manager.
export function publishDrafts(s,me,p,who){
  const {items,request}=p;
  requireThat(p.confirmed===true&&p.asUser===me.id,'请用当前账号重新确认草稿');
  check(typeof request==='string'&&/^[a-f0-9-]{36}$/i.test(request),'请重新打开草稿');
  check(Array.isArray(items)&&items.length>0&&items.length<=maxTasks,'请确认待发布的任务数量');
  const digest=createHash('sha256').update(JSON.stringify(items)).digest('hex');
  const previous=s.get('SELECT digest,result FROM draft_publications WHERE person=? AND request=?',me.id,request);
  if(previous){
    requireThat(previous.digest===digest,'这批任务已发布，请先查看任务列表',409);
    return JSON.parse(previous.result);
  }
  const tasks=[];
  for(const [index,row] of items.entries()){
    try{
      check(row&&typeof row==='object'&&!Array.isArray(row),'任务内容不完整');
      const {title,brief,requirements,deliverable,criteria,owner,reviewer,due,helpers,goals,parents,priority,
        materials,limits,context,scope,risk,reviewDue,fileRequired}=row;
      check(!row.grant&&(!row.mode||['assigned','publisher'].includes(row.mode)),'自验请在手动表单中明确授权');
      const terms=requirements===undefined?[deliverable,criteria]:[requirements];
      check([title,brief,...terms].every(v=>typeof v==='string'&&v.trim()),'请填写任务名称、目标、交付物与验收标准');
      const mode=Number(reviewer)===me.id?'publisher':'assigned';
      const {task}=publish(s,me,{action:'create',title,brief,requirements,deliverable,criteria,owner,reviewer,mode,due,
        helpers,goals,parents,priority,materials,limits,context,scope,risk,reviewDue,fileRequired:fileRequired===true},who,()=>{});
      // Dependencies use 1-based positions in the confirmed list, never database IDs.
      for(const no of ids(row.inputs??[])){
        check(no<=index,'只能采用排在前面的任务的成果');
        const destination=s.get('SELECT * FROM tasks WHERE id=?',task);
        changeLink(s,me,{action:'link',other:tasks[no-1],kind:'before'},destination);
      }
      tasks.push(task);
    }catch(error){
      if(error instanceof InputError)throw new InputError('第 '+(index+1)+' 项：'+error.message,error.status);
      throw error;
    }
  }
  const result={created:tasks.length,tasks,task:tasks.length===1?tasks[0]:undefined};
  s.run('INSERT INTO draft_publications VALUES(?,?,?,?)',me.id,request,digest,JSON.stringify(result));
  return result;
}
