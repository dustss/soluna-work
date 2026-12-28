import {stamp} from './db.mjs';
import {check,requireThat} from './checks.mjs';
import {taskAccess,taskDepartments,validateAudience} from './visibility.mjs';

// Decide file access before projecting the source. A grant on a file never
// grants access to its task, its siblings, or the original submission.
function readableFiles(s,me,{id,access,groups}={}){
  const {hidden,restricted}=access||taskAccess(s,me,groups);
  const rows=s.all('SELECT f.*,e.task,(? IN (t.owner,t.reviewer,t.creator,e.actor) OR '+
    'EXISTS(SELECT 1 FROM helpers h WHERE h.task=t.id AND h.person=?)) AS related '+
    'FROM current_files f LEFT JOIN events e ON f.event=e.id LEFT JOIN live_tasks t ON t.id=e.task '+
    'WHERE (f.event IS NULL OR t.id IS NOT NULL)'+(id===undefined?'':' AND f.id=?'),
    me.id,me.id,...(id===undefined?[]:[id]));
  let departments;
  return rows.filter(f=>{
    f.visibility=f.audience?JSON.parse(f.audience):{mode:'inherit'};
    const rule=f.visibility;
    f.restricted=Number(rule.mode==='inherit'?f.originalRestricted||restricted.has(f.task):rule.mode!=='all');
    if(me.manager)return true;
    if(f.deleted)return false;
    if(rule.mode==='inherit')return f.event!==null&&!hidden.has(f.task)&&(!f.originalRestricted||f.related);
    if(rule.mode==='all')return true;
    if(rule.mode!=='custom')return false;
    if(rule.people.includes(me.id))return true;
    if(!rule.departments.length)return false;
    departments??=new Set((groups||taskDepartments(s,{...me,manager:true}))
      .filter(d=>d.members.includes(me.id)).map(d=>d.key));
    return rule.departments.some(key=>departments.has(key));
  });
}

export function fileLibrary(s,me,byId,access,groups){
  const files=[],deletedFiles=[];
  for(const f of readableFiles(s,me,{access,groups})){
    // Never send a hidden task's ID or event ID, even to a file recipient.
    if(f.event!==null&&!byId.has(f.task)&&!access.hidden.has(f.task))continue; // recent history
    const {id,filename,bytes,restricted,uploader,uploaded,replaced}=f;
    const item={id,filename,bytes,restricted,uploader,uploaded,replaced,event:byId.has(f.task)?f.event:null};
    if(me.manager){
      const {version,visibility,originalRestricted,editor,updated}=f;
      Object.assign(item,{version,visibility,originalRestricted,editor,updated});
    }
    (f.deleted?deletedFiles:files).push(item);
  }
  return me.manager?{files,deletedFiles}:{files};
}

export function downloadFile(s,me,id,original=false){
  if(!Number.isSafeInteger(id)||id<=0||original&&!me.manager)return;
  const [file]=readableFiles(s,me,{id});
  if(!file||file.deleted)return;
  if(original){
    if(file.event===null||!file.replaced)return;
    return s.get('SELECT filename,key,bytes FROM attachments WHERE id=?',id);
  }
  return {filename:file.filename,key:file.key,bytes:file.bytes};
}

function fileAudience(s,me,rule,taskFile){
  if(rule?.mode==='admins'||taskFile&&rule?.mode==='inherit')return {mode:rule.mode};
  check(rule?.mode==='all'||rule?.mode==='custom','请选择文件可见范围');
  return validateAudience(s,me,rule);
}
function fileName(name){
  check(typeof name==='string'&&name.isWellFormed()&&name.trim()&&name.trim().length<=160&&
    !/[\\/\x00-\x1f\x7f]/.test(name)&&!/^\.{1,2}$/.test(name.trim()),'请填写有效的文件名，限 160 字，不含路径或控制字符');
  return name.trim();
}

// Called in the same transaction as the upload's metadata. Replacements use
// new storage keys so an old backup or task receipt still has its exact bytes.
export function manageFiles(s,me,p,uploads=[]){
  requireThat(me.manager,'仅管理员可以管理文件');
  requireThat(p.asUser===me.id,'登录身份已变化，请刷新后重试',409);
  const at=stamp();
  const append=(file,action)=>s.run('INSERT INTO file_versions '+
    '(file,version,action,editor,at,filename,bytes,key,uploader,uploaded,audience) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    file.id,file.version+1,action,me.id,at,file.filename,file.bytes,file.key,file.uploader,file.uploaded,JSON.stringify(file.visibility));
  if(p.action==='file-upload'){
    check(uploads.length>0,'请选择要上传的文件');
    const visibility=fileAudience(s,me,p.visibility,false);
    const ids=uploads.map(upload=>{
      const filename=fileName(upload.filename);
      const id=s.insert('INSERT INTO attachments(filename,bytes,key) VALUES(?,?,?)',filename,upload.bytes,upload.key);
      append({...upload,id,filename,version:0,uploader:me.id,uploaded:at,visibility},'upload');
      return id;
    });
    return {ids};
  }
  check(['file-edit','file-delete','file-restore'].includes(p.action)&&Number.isSafeInteger(p.id)&&p.id>0,'请选择文件和操作');
  const [f]=readableFiles(s,me,{id:p.id});
  requireThat(f&&p.version===f.version&&!!f.deleted===(p.action==='file-restore'),'文件已更新或不可用，请刷新后重试',409);
  if(p.action==='file-edit'){
    check(uploads.length<=1,'一次只能替换一个文件');
    if(p.visibility!==undefined)f.visibility=fileAudience(s,me,p.visibility,f.event!==null);
    if(uploads.length)Object.assign(f,uploads[0],{uploader:me.id,uploaded:at});
    f.filename=fileName(p.filename??f.filename);
    append(f,uploads.length?'replace':'edit');
  }else{
    check(!uploads.length&&p.confirmed===true,'请先确认文件操作');
    append(f,f.deleted?'restore':'delete');
  }
  return {id:f.id};
}
