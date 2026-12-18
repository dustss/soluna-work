import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {check,InputError,requireThat} from '../checks.mjs';
import deadlines from '../web/deadlines.js';
import {WorkQueue} from './capacity.mjs';
import {taskAccess,readableThread} from '../visibility.mjs';

const statuses={doing:'进行中',review:'待验收',done:'已完成'};
const exportsQueue=new WorkQueue(2,16,30000);
const types={document:['docx','wordprocessingml.document'],ledger:['xlsx','spreadsheetml.sheet']};

function dueWindow(text,now){
  const period=text.match(/今天|今日|昨天|明天|本周|这周|下周|上周|本月|下月|上月/)?.[0];
  if(!period)return null;
  const date=new Date(now.slice(0,10)+'T00:00:00Z');
  const day=offset=>new Date(date.getTime()+86400000*offset).toISOString().slice(0,10);
  const month=offset=>new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+offset,1)).toISOString().slice(0,10);
  if(period.endsWith('月')){
    const n=period==='上月'?-1:period==='下月'?1:0;
    return [period,month(n),month(n+1)];
  }
  if(period.endsWith('周')){
    const n=1-(date.getUTCDay()||7)+(period==='上周'?-7:period==='下周'?7:0);
    return [period,day(n),day(n+7)];
  }
  const n=period==='昨天'?-1:period==='明天'?1:0;
  return [period,day(n),day(n+1)];
}

// The model cannot choose SQL, formulas, file paths or the columns in a report.
export function taskLedger(s,me,input){
  const {text,now}=input;
  const people=s.all("SELECT id,name,nickname FROM people WHERE active=1"+
    (me.direct?' AND id IN (SELECT person FROM wx_current_members WHERE status=1)':''));
  const matches=people.filter(p=>[p.name,p.nickname].some(n=>n&&n.length>1&&text.includes(n)));
  const reply=body=>({action:'answer',body,questions:[],warnings:[]});
  if(matches.length>1)return reply('有多位同事符合这个称呼。请换用唯一的姓名，或导出全公司清单后筛选。');
  if(/废弃|已删除|回收站/.test(text)&&!/(?:不含|不包括|排除|去掉)(?:已)?(?:废弃|删除|回收站)/.test(text))
    return reply('已废弃任务不计入导出，管理员可在「全部任务」的「已废弃」中查看。');
  if(/求助|需要协助|待协助|阻塞|延期/.test(text))
    return reply('延期、阻塞和求助写在任务进展里，可在「全部任务」中搜索关键词。逾期按正式截止日期计算。');
  if(/本季度|指定项目|只要.*项目|(?:本周|上周|昨天|本月|今天|今日)(?:新建|完成|发布|创建)的/.test(text))
    return reply('当前可按负责人、任务状态或逾期筛选。导出的表格可以按截止日期和目标继续筛选。');
  const window=dueWindow(text,now);
  const owner=matches[0]?.id||(/我(?:的|负责|手头|名下)/.test(text)?me.id:null);
  const {table,hidden}=taskAccess(s,me);
  const name=matches[0]?.name||(owner?'我':hidden.size?'可见范围内的':'全公司');
  const noReview=/无需验收|不需要验收/.test(text);
  const accepted=!noReview&&/已验收|验收通过/.test(text);
  const scope=/未完成|未结束|待办|在手|没完成|未关闭/.test(text)?'未完成':
    accepted||/已完成/.test(text)?'已完成':/待验收/.test(text)?'待验收':/进行中|未开始|待开始/.test(text)?'进行中':'';
  const overdue=/逾期|超期/.test(text);
  const title=name+(owner?'负责的':'')+(window?window[0]+'到期的':'')+(noReview?'无需验收的':'')+(accepted?'已验收':scope)+(overdue?'逾期':'')+'任务清单';
  const records=s.all(`SELECT t.id,t.title,coalesce(nullif(p.nickname,''),p.name) ownerName,t.priority,t.status,t.due,agreement.mode,
    (SELECT group_concat(g.name,'、') FROM task_goals a JOIN goals g ON g.id=a.goal WHERE a.task=t.id) goals
    FROM ${table} t JOIN people p ON p.id=t.owner JOIN agreements agreement ON agreement.task=t.id WHERE (? IS NULL OR t.owner=?)
    ORDER BY ownerName,t.priority,t.due,t.id`,owner,owner);
  const rows=[];
  for(const r of records){
    if(noReview&&r.mode!=='none'||accepted&&r.mode==='none')continue;
    if(window&&(r.due<window[1]||r.due>=window[2]))continue;
    const late=r.status==='doing'&&deadlines.passed(r.due,now);
    if(overdue&&!late)continue;
    if(scope==='未完成'?r.status==='done':scope&&scope!==statuses[r.status])continue;
    rows.push([r.id,r.title,r.ownerName,statuses[r.status],['','紧急','常规','较低'][r.priority],deadlines.day(r.due),
      late?'逾期':'—',r.goals||'']);
  }
  if(!rows.length)return reply(title+'为空。');
  if(rows.length>1000)return reply('符合条件的任务超过 1000 项，请按负责人或状态缩小范围。');
  return {...reply(title+'，共 '+rows.length+' 项。'),engine:'本机数据',
    artifact:{style:'ledger',title,at:now.replace('T',' '),columns:['编号','任务名称','负责人','状态','优先级','截止日期','逾期情况','关联目标'],rows}};
}

export async function officeFile(s,me,id,revision,signal){
  check(typeof id==='string'&&id.length===36&&Number.isInteger(revision),'请选择一份有效的文件');
  const row=s.get(`SELECT c.id,c.target,c.parent,m.proposal FROM conversations c JOIN conversation_turns m ON c.id=m.thread
    WHERE c.id=? AND c.author=? AND m.revision=? AND c.kind='assistant'`,id,me.id,revision);
  const art=row&&JSON.parse(row.proposal).artifact;
  const accessible=()=>readableThread(s,row,taskAccess(s,me).hidden);
  requireThat(art&&Object.hasOwn(types,art.style)&&accessible(),'没有找到这份文件',404);
  const python=resolve('.local/dsh-venv/bin/python');
  requireThat(existsSync(python),'请先安装本机文档导出依赖。',503);
  const [ext,type]=types[art.style];
  const bytes=await exportsQueue.run(me.id,signal,()=>new Promise((done,fail)=>{
    const child=execFile(python,['-I','-B',resolve('assistant/export.py')],{signal,encoding:'buffer',timeout:15000,
      maxBuffer:4*1024*1024,env:{PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8'}},(err,data)=>{
      if(err)return fail(new InputError('生成文件失败，请检查文档导出依赖后重试。',503));
      done(data);
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(JSON.stringify(art));
  }));
  requireThat(accessible(),'没有找到这份文件',404);
  return {bytes,ext,type:'application/vnd.openxmlformats-officedocument.'+type};
}
