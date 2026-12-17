import {execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {accountText,phone,record} from './accounts.mjs';
import {encodePassword,token} from './db.mjs';
import {check,requireThat,InputError} from './checks.mjs';

let readers=0;
export function readStaff(filename,bytes){
  const ext=/\.(xlsx|csv)$/i.exec(filename)?.[1].toLowerCase();
  check(ext&&bytes.length>0&&bytes.length<=4*1024**2,'请选择不超过 4 MB 的 .xlsx 或 .csv 文件。旧版 .xls 请另存为 .xlsx。');
  requireThat(readers<2,'有其他通讯录正在读取，请稍后重试。',429);
  readers++;
  return new Promise((resolve,reject)=>{
    const child=execFile(process.env.STATION_PYTHON||'python3',['-I','-B',join(import.meta.dirname,'staff_reader.py'),ext],
      {timeout:10000,maxBuffer:1024**2,env:{PATH:process.env.PATH,LANG:'C.UTF-8'}},(err,out)=>{
        readers--;
        try{
          check(!err,'表格读取失败，请检查文件或稍后重试。');
          const data=JSON.parse(out);
          check(!data.error,data.error);
          check(Array.isArray(data.rows)&&data.rows.length>0&&data.rows.length<=100,'一次可导入 1 至 100 人。');
          resolve(data);
        }catch(e){reject(e instanceof InputError?e:new InputError('无法读取通讯录。'))}
      });
    child.stdin.on('error',()=>{});
    child.stdin.end(bytes);
  });
}

export function planStaff(s,source){
  const people=s.all('SELECT login,name,active FROM people');
  const pending=s.all('SELECT login,name FROM registrations WHERE submitted>?',Date.now()-30*86400000);
  const counts=new Map(),names=new Map();
  const normalized=source.map(r=>{
    const row={...r,error:r.block};
    if(!row.error){
      try{
        row.login=phone(r.login);
        counts.set(row.login,(counts.get(row.login)||0)+1);
      }catch{row.error=row.login?'仅限 11 位手机号':'缺少手机号'}
    }
    if(!row.error){
      try{
        row.name=accountText(row.name);
        row.team=accountText(row.team,50,false);
        names.set(row.name,(names.get(row.name)||0)+1);
      }catch{row.error='请核对姓名和部门长度或格式'}
    }
    return row;
  });
  return normalized.map(row=>{
    const {login,name,team}=row;
    const existing=people.find(p=>p.login===login);
    if(!row.error){
      if(existing)row.error=!existing.active?'已有停用账号':existing.name===name?'已开户':'该号码已绑定其他姓名';
      else if(pending.some(p=>p.login===login))row.error='已有待审核申请';
      else if(counts.get(login)>1)row.error='表内手机号重复';
      else if(people.some(p=>p.name===name)||pending.some(p=>p.name===name)||names.get(name)>1)
        row.hint='同名不同号，请核对后勾选';
    }
    return row;
  });
}

// Shared by the web flow and a server operator importing a pre-checked roster.
// Must be called from a transaction. Only the server supplies the actor and hash.
export function addStaff(s,actor,row,hash,expires,wecom=false){
  const {login,name,team}=row;
  check(!row.error&&phone(login)===login&&accountText(name)===name&&accountText(team,50,false)===team,'请重新核对员工资料。');
  check(wecom?hash==='':/^v2:[a-f0-9]{32}:[a-f0-9]{128}$/.test(hash),'无法生成登录凭据。');
  requireThat(!s.get('SELECT 1 FROM registrations WHERE login=? AND submitted>?',login,Date.now()-30*86400000),'已有待审核申请，请重新核对。',409);
  const id=s.insert('INSERT INTO people(login,name,team,manager,password) VALUES(?,?,?,0,?)',login,name,team,hash);
  if(!wecom)s.run('INSERT INTO temporary_passwords(person,expires) VALUES(?,?)',id,expires);
  record(s,actor,'批量新增员工',{id,login,name});
  return id;
}

// Session-bound short-lived previews. The uploaded workbook and generated passwords
// are never retained here. The server is the only source of confirmed rows.
export function staffImports(s,wecom=false){
  const cache=new Map();
  let writing=false;
  const ttl=10*60*1000;
  function purge(){
    for(const [sid,p] of cache)if(p.until<=Date.now())cache.delete(sid);
  }
  function preview(sid,source){
    purge();
    requireThat(cache.has(sid)||cache.size<24,'当前预览较多，请稍后重试。',429);
    const result={id:token(),until:Date.now()+ttl,sheet:source.sheet,rows:planStaff(s,source.rows)};
    cache.set(sid,{...result,source});
    return result;
  }
  function get(sid,id){
    const entry=cache.get(sid);
    requireThat(entry&&entry.id===id&&entry.until>Date.now(),'预览已失效，请重新上传并核对。',409);
    return entry;
  }
  function revise(sid,p){
    const {source}=get(sid,p.id);
    check(Array.isArray(p.changes)&&p.changes.length>0&&p.changes.length<=source.rows.length,'请检查修正内容。');
    const rows=source.rows.slice();
    for(const edit of p.changes){
      const i=edit?.index;
      check(Number.isInteger(i)&&rows[i]&&!rows[i].block,'此行请在原表中修正。');
      const r={...rows[i]};
      for(const k of ['name','login','team']){
        check(typeof edit[k]==='string'&&edit[k].length<=300&&!edit[k].trim().startsWith('='),'请使用文本填写员工资料。');
        r[k]=k==='login'?edit[k]:edit[k].trim();
      }
      rows[i]=r;
    }
    return preview(sid,{...source,rows});
  }
  async function confirm(sid,p,current){
    requireThat(!writing,'另一个批次正在开户，请稍后重新核对。',409);
    const entry=get(sid,p.id);
    const ids=p.selected;
    check(p.confirmed===true&&Array.isArray(ids)&&ids.length&&ids.length<=100&&new Set(ids).size===ids.length,'请核对在职身份、手机号并选择要开户的员工。');
    check(ids.every(i=>Number.isInteger(i)&&entry.rows[i]&&!entry.rows[i].error),'请只选择可以开户的员工。');
    const validate=()=>{
      const actor=current();
      requireThat(actor?.manager===1&&actor.active===1,'请使用管理员身份操作。');
      get(sid,p.id);
      const fresh=planStaff(s,entry.source.rows);
      requireThat(ids.every(i=>JSON.stringify(fresh[i])===JSON.stringify(entry.rows[i])),'人员或申请已变动，本批次未开户。请重新上传核对。',409);
      return actor.id;
    };
    const actor=validate();
    writing=true;
    try{
      // Derive outside SQLite's write lock, one job at a time to keep logins responsive.
      const prepared=[];
      for(const i of ids){
        if(wecom){prepared.push({row:entry.rows[i],hash:''});continue}
        const temporary=randomBytes(15).toString('base64url');
        prepared.push({row:entry.rows[i],temporary,hash:await encodePassword(temporary)});
      }
      const issued=s.tx(()=>{
        requireThat(validate()===actor);
        const expires=Date.now()+86400000;
        return prepared.map(({row,temporary,hash})=>{
          addStaff(s,actor,row,hash,expires,wecom);
          return {name:row.name,login:row.login,temporary,expires};
        });
      });
      cache.delete(sid);
      return wecom?{created:issued.length}:{issued};
    }finally{writing=false}
  }
  return {preview,revise,confirm,purge,discard:sid=>cache.delete(sid)};
}
