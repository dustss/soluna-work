export class InputError extends Error {
  constructor(msg,status=400){super(msg);this.status=status}
}
export function requireThat(ok,message='没有权限执行此操作',status=403){
  if(!ok)throw new InputError(message,status);
}
export const check=(ok,msg)=>requireThat(ok,msg,400);
export const str=(p,key,n=3000,mandatory=true)=>{
  const v=String(p[key]??'').trim();
  check((!mandatory||v.length)&&v.length<=n,'请填写完整内容，单项最多 '+n+' 字');
  return v;
};
export function dateValue(v,message='请填写有效的日期和时间'){
  check(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(v)&&Number.isFinite(Date.parse(v+'Z')) &&
    new Date(v+'Z').toISOString().slice(0,16)===v,message);
  return v;
}

// Older clients and saved drafts may still send a time. Validate the entire
// input before retaining only the chosen calendar date.
export function submissionDate(value){
  const message='请填写有效的截止日期';
  check(typeof value==='string'&&!value.startsWith('0000-'),message);
  return dateValue(value.length===10?value+'T00:00':value,message).slice(0,10);
}

export function ids(list){
  check(Array.isArray(list)&&list.length<=100&&list.every(i=>Number.isSafeInteger(+i)&&+i>0),'请选择有效的关联项');
  return [...new Set(list.map(Number))];
}
export function criteriaList(v){
  return v.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
}
