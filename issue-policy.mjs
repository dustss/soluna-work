import {randomInt} from 'node:crypto';
import {check,requireThat} from './checks.mjs';
import {stamp} from './db.mjs';
import {taskDepartments} from './visibility.mjs';

export function available(s,id,direct){
  return Number.isSafeInteger(id)&&id>0&&!!s.get('SELECT 1 FROM people p WHERE p.id=? AND p.active=1'+
    (direct?' AND EXISTS(SELECT 1 FROM wx_current_members m WHERE m.person=p.id AND m.status=1)':''),id);
}

function pool(s,me,rule,validate=false){
  const departments=new Map(taskDepartments(s,{...me,manager:true}).map(d=>[d.key,d.members]));
  const active=new Set(s.all('SELECT id FROM people WHERE active=1'+
    (me.direct?' AND id IN (SELECT person FROM wx_current_members WHERE status=1)':'')).map(p=>p.id));
  if(validate){
    check(rule.people.every(id=>active.has(id)),'所选人员已变动，请刷新后重选');
    check(rule.departments.every(key=>departments.has(key)),'所选部门已变动，请刷新后重选');
  }
  const ids=new Set(rule.people);
  for(const key of rule.departments)for(const id of departments.get(key)||[])ids.add(id);
  return [...ids].filter(id=>id!==rule.reviewer&&active.has(id));
}
function latest(s){
  const p=s.get('SELECT * FROM issue_policies ORDER BY version DESC LIMIT 1');
  return p?{version:p.version,mode:p.mode,owner:p.owner,reviewer:p.reviewer,
    people:JSON.parse(p.people),departments:JSON.parse(p.departments)}:
    {version:0,mode:'creator',owner:null,reviewer:null,people:[],departments:[]};
}
function insert(s,actor,rule){
  const {mode,owner,reviewer,people,departments}=rule;
  return s.insert('INSERT INTO issue_policies(actor,at,mode,owner,reviewer,people,departments) VALUES(?,?,?,?,?,?,?)',
    actor,stamp(),mode,owner,reviewer,JSON.stringify(people),JSON.stringify(departments));
}
// Seed only once. No login or restart reassigns a configured default.
export function provisionIssueReviewer(s,id,direct){
  if(latest(s).version)return;
  check(available(s,id,direct),'请核实在用验收账号');
  insert(s,null,{mode:'creator',owner:null,reviewer:id,people:[],departments:[]});
}
export function changeIssuePolicy(s,me,p){
  requireThat(me.manager&&available(s,me.id,me.direct),'仅管理员可修改问题单设置');
  requireThat(p.asUser===me.id&&latest(s).version===p.version,'配置已更新，请刷新后重新设置',409);
  const {mode,reviewer}=p;
  check(['fixed','random','creator'].includes(mode),'请选择处理策略');
  check(available(s,reviewer,me.direct),'请选择在用的默认验收人');
  const owner=mode==='fixed'?p.owner:null;
  if(mode==='fixed'){
    check(available(s,owner,me.direct),'请选择在用的默认处理人');
    check(owner!==reviewer,'处理人与验收人不能相同');
  }
  const rule={mode,owner,reviewer,people:[],departments:[]};
  if(mode==='random'){
    for(const key of ['people','departments']){
      check(Array.isArray(p[key])&&p[key].length<=500,'请重新选择随机分配范围');
      rule[key]=[...new Set(p[key])];
    }
    check(pool(s,me,rule,true).length,'请至少选择一位可处理的同事或所在部门，验收人不参与分配');
  }
  return {version:insert(s,me.id,rule)};
}

export function issuePolicy(s,me){
  const p=latest(s),reviewer=available(s,p.reviewer,me.direct)?p.reviewer:null;
  const owner=p.mode==='creator'?me.id:p.owner;
  const count=p.mode==='random'?pool(s,me,p).length:0;
  return {version:p.version,mode:p.mode,reviewer,owner,count,
    ready:!!reviewer&&(p.mode==='random'?count>0:owner!==reviewer&&available(s,owner,me.direct)),
    ...(me.manager?{people:p.people,departments:p.departments}:{})};
}

export function allocateIssue(s,me,input){
  const p=latest(s);
  requireThat(p.version&&available(s,p.reviewer,me.direct),'默认验收账号不可用，请联系管理员更新配置',409);
  requireThat(p.version===input.policyVersion,'处理策略已变更，请刷新后核对新配置',409);
  let mode=p.mode,owner=mode==='creator'?me.id:p.owner;
  if(input.override!=null){
    requireThat(me.manager,'仅管理员可单独指定处理人');
    owner=input.override;mode='manual';
  }else if(mode==='random'){
    const ids=pool(s,me,p);
    requireThat(ids.length,'当前分配范围内没有可用处理人，请联系管理员',409);
    owner=ids[randomInt(ids.length)];
  }
  check(available(s,owner,me.direct)&&owner!==p.reviewer,'默认处理人不可用或与验收人相同，请联系管理员调整');
  return {owner,reviewer:p.reviewer,mode,policyVersion:p.version};
}
