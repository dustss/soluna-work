import {test} from 'node:test';
import assert from 'node:assert/strict';
import gantt from '../web/gantt.js';

const ms=s=>Date.parse(s+'Z');
const item=(start,end)=>({start:ms(start),end:ms(end),valid:true});

test('甘特图保留小时和分钟，逾期后横条仍在提交截止点结束',()=>{
  const work=item('2026-12-17T09:30','2026-12-17T19:00');
  const now=ms('2026-12-17T21:30');
  const {start,end,cells,percent}=gantt.scale([work],now,8);
  assert.equal(start,ms('2026-12-17T00:00'));
  assert.equal(end,ms('2026-12-18T00:00'));
  assert.equal(cells.length,6);
  assert.equal(percent(work.start),9.5*100/24);
  assert.equal(percent(work.end),19*100/24);
  assert(percent(work.end)<percent(now));
  assert.equal(cells.filter(c=>c.active).length,1);
});

test('多月坐标按实际时间线性计算，跨年、闰日和不同月长不会偏移',()=>{
  const work=item('2027-12-23T08:00','2028-04-13T12:30');
  const {cells,percent}=gantt.scale([work],ms('2028-02-29T18:00'),6);
  assert.equal(cells.length,5);
  assert.deepEqual(cells.find(c=>c.active).label,['2028年','2月']);
  assert.equal(cells[2].b-cells[2].a,29*86400000);
  const gap=iso=>percent(ms(iso)+86400000)-percent(ms(iso));
  assert(Math.abs(gap('2028-02-29T00:00')-gap('2027-12-31T00:00'))<1e-9);
});

test('窄屏、极远期限和缺少时间的记录不应截掉任务或无限生成刻度',()=>{
  const now=ms('2026-12-17T13:00');
  for(const capacity of [6,8,15,24]){
    for(const days of [0,1,4,7,16,45,85,100,365,667,7000,2900000]){
      const start=now-6*3600000,end=now+days*86400000;
      const chart=gantt.scale([{start,end,valid:true},{valid:false,start:NaN,end:NaN}],now,capacity);
      assert(chart.cells.length<=capacity);
      assert.equal(chart.cells.filter(c=>c.active).length,1);
      assert(chart.percent(start)>=0&&chart.percent(end)<=100);
      assert(chart.percent(start)<chart.percent(end));
      assert.equal(chart.cells[0].a,chart.start);
      assert.equal(chart.cells.at(-1).b,chart.end);
      assert(chart.cells.every((cell,i)=>cell.a<cell.b&&(!i||chart.cells[i-1].b===cell.a)));
    }
  }
});
