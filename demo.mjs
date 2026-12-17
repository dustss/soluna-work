import {token,hashPassword,today,stamp} from './db.mjs';
export function seed(s){
  if(s.get('SELECT 1 FROM people'))return;
  s.tx(()=>{
    const {run,event,createTask}=s;
    const pass=hashPassword(token());
    [
      ['lin','林晓','项目运营',0,'项目排期、交付协调、产品资料','需要一起梳理交付节点，欢迎找我。','徒步、手冲咖啡','下午适合一起讨论方案，急事请直接说截止时间。'],
      ['chen','陈川','总经理',1,'客户需求、资源协调','优先处理影响客户承诺的事。','骑行','请带着问题和建议方案来。'],
      ['zhou','周宁','仓储物流',0,'库存盘点、包装测试','欢迎来找我核对可发库存。','摄影','上午在仓库，午后集中回复。'],
      ['xu','许言','销售',0,'英文文案、客户沟通','可以一起过英文版本。','羽毛球','资料请发最新版本。'],
      ['tang','唐青','品质',0,'质量检查、样品测试','欢迎带样品来找我。','陶艺','优先看实物和图片。'],
      ['he','何望','产品设计',0,'产品建模、视觉设计','一起把产品讲清楚。','露营','有参考图更好。']
    ].forEach(([login,name,team,manager,...tags])=>run('INSERT INTO people(login,name,team,manager,password,skills,intro,interests,habits) VALUES(?,?,?,?,?,?,?,?,?)',login,name,team,manager,pass,...tags));
    run("INSERT INTO goals VALUES(1,'X1 样品准时交付','每次承诺前都确认可发数量与出库时间',2),(2,'让客户一次拿到完整资料','中英文资料与在售版本一致',2)");
    const when=(d,t)=>today(d)+'T'+t;
    const add=(title,owner,reviewer,goal,day,time,priority,brief,criteria,helpers=[],parent=null)=>createTask({title,owner,reviewer,goal,due:when(day,time),priority,brief,criteria,helpers,parent},2,when(-2,'09:00:00')).id;
    const parent=add('完成 X1 首批样品交付',2,4,1,4,'17:30',1,'销售已确认客户的样品需求。请按颜色整理可发数量、出库时间和随箱资料。','销售确认签收安排并记录发货单号。',[1,3,4]);
    const a=add('确认 X1 灰色样品的可发数量',1,2,1,0,'16:00',1,'请把仓库现货与已预留数量分开统计，交付给销售做本周排期。','提交按颜色拆分的可发清单，标清预留量和最早出库日。',[3],parent);
    const b=add('补齐英文版产品参数表',1,4,2,0,'18:00',2,'沿用现有英文手册，补上尺寸、装箱数和配件清单。','销售核对中英文参数一致，并能直接转发给客户。',[4,6]);
    const c=add('核对样品箱的缓冲材料',1,5,1,1,'12:00',2,'按最新包装方案试装，记录缺料位置。','拍照并给出补料数量。',[5],parent);
    const d=add('更新下一批交付时间表',1,2,1,3,'17:00',3,'结合本周备货反馈更新。','可复用的时间表，含每个节点负责人。');
    const e=add('整理样品外箱尺寸记录',3,1,1,0,'17:30',2,'复测箱体外径。','记录尺寸和误差。',[1]);
    const f=add('确认寄样地址和收件时段',4,2,1,1,'16:00',1,'按最新对接信息确认。','收件信息可供仓库直接使用。',[],parent);
    const g=add('整理 X1 双语配件清单',1,2,2,0,'11:00',2,'以终版样机为准。','列明标准配件与选配件。',[4]);
    const label=add('更新样品柜标识',1,1,2,1,'16:30',2,'方便销售和品质同事准确找到对应的实物样品。','型号与清单一致\n旧标签已移除\n新标签清晰可读',[],parent);
    run("UPDATE agreements SET mode='self',risk='low',grantedBy=2,deliverable='完成样品柜换标，逐项确认即可' WHERE task=?",label);
    event(label,2,'grant','已授权按约定的三项清单自验',0,1,null,when(-1,'16:00:00'));
    run("UPDATE agreements SET deliverable='一份分色可发清单',materials='仓库现货、留样与销售预留明细',reviewDue=? WHERE task=?",when(0,'18:00'),a);
    run("UPDATE agreements SET deliverable='英文版产品参数表',materials='英文手册、双语配件清单、外箱尺寸记录' WHERE task=?",b);
    run("INSERT INTO task_goals VALUES(?,?)",b,1);
    run("INSERT INTO links VALUES(?,?,'before',?,'填写准确的装箱规格')",e,b,when(0,'15:00'));
    run("INSERT INTO links(src,dst,kind) VALUES(?,?,'part')",b,parent);
    const proof=add('核对随箱配件照片',1,2,2,1,'17:00',2,'让首次收货的客户快速识别配件。','检查照片与装箱清单一致，标出配件名称。');
    const at=when(-1,'16:35:00');
    event(a,3,'material','仓库已完成第一次清点，预留件还需与销售交叉核对。',0,null,null,at);
    event(a,1,'progress','已经拆分现货和留样，今天确认最终可发数。',45,null,null,when(-1,'17:15:00'));
    event(b,1,'progress','中英文参数已逐项对齐，还差装箱数。',30,null,null,at);
    const r=event(c,1,'help','试装发现内衬尺寸有偏差，需要品质同事今天一起复测。',0,5,null,at);
    run("INSERT INTO requests(event,task,applicant,kind) VALUES(?,?,1,'help')",r,c);
    run("INSERT INTO support(request,provider,needed) SELECT id,5,? FROM requests WHERE event=?",when(1,'10:00'),r);
    const delay=event(f,4,'extension','客户临时调整仓库，需要重新确认收货时间。',0,2,null,at);
    run("INSERT INTO requests(event,task,applicant,kind,proposed) VALUES(?,?,4,'extension',?)",delay,f,when(2,'15:00'));
    run("UPDATE tasks SET status='doing',updated=? WHERE id IN (1,2,3,4,6,7)",at);
    event(e,3,'output','样品外箱实测 42 × 32 × 28 cm。三箱抽检误差均小于 2 mm。',25,1,null,when(0,'08:30:00'));
    run("UPDATE tasks SET status='review',submitted=?,updated=? WHERE id=?",when(0,'08:30:00'),when(0,'08:30:00'),e);
    const output=event(g,1,'output','双语配件清单 v2 已定稿。标准件、可选配件分列，销售可直接引用。',35,2,null,when(0,'08:40:00'));
    event(g,2,'accept','销售已核对，可以使用。',0,1,output,when(0,'08:46:00'));
    run("UPDATE tasks SET status='done',submitted=?,finished=?,updated=? WHERE id=?",when(0,'08:40:00'),when(0,'08:46:00'),when(0,'08:46:00'),g);
    const receipt=event(b,1,'adopt','英文参数表采用已确认的配件清单',0,1,output,when(0,'09:05:00'));
    run("INSERT INTO adoptions VALUES(?,?,?,?,?)",b,output,1,'核对英文配件名称',receipt);
    event(proof,1,'output','已标注各配件的中英文名称，待销售复核。',0,2,null,when(0,'10:10:00'));
    run("UPDATE tasks SET status='review',submitted=?,updated=? WHERE id=?",when(0,'10:10:00'),when(0,'10:10:00'),proof);
    run('UPDATE agreements SET reviewDue=? WHERE task=?',when(1,'18:00'),proof);
    for(const [pos,id] of [a,b,label,c].entries())run('INSERT INTO plans VALUES(?,1,?,?)',id,today(),pos);
    for(const [i,id] of [d,parent].entries())run('INSERT INTO plans VALUES(?,1,?,NULL)',id,today(i+1));
  });
}
