// Run against an isolated demo. The chart must match the server even if the
// previous screen only showed one member, or older history wasn't loaded.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,rmSync} from 'node:fs';
import {openStore,today} from '../db.mjs';
import {seed} from '../demo.mjs';
import {act} from '../work.mjs';

test('全员进行中任务甘特图使用创建和提交截止时间，且仅限管理视角',async t=>{
  const {chromium}=createRequire(import.meta.url)(process.env.STATION_TEST_PLAYWRIGHT||'playwright');
  const dir=mkdtempSync(join(tmpdir(),'station-gantt-'));
  const store=openStore(dir,true);
  let timed,deleted;
  const created=today(-4)+'T09:30:00',due=today(-1)+'T13:15';
  try{
    seed(store);
    store.tx(()=>{
      const add=(title,deadline,start=created)=>store.createTask({title,owner:3,reviewer:2,priority:2,
        brief:'完成盘点',criteria:'数量一致',due:deadline},2,start).id;
      timed=add('计时盘点 <样品> & 备件',due);
      store.run('UPDATE tasks SET originalDue=?,updated=? WHERE id=?',today(4),today()+'T08:00:00',timed);
      store.run('UPDATE agreements SET reviewDue=? WHERE task=?',today(4)+'T22:00',timed);
      deleted=add('已移除的任务',today(1));
      for(let i=0;i<65;i++){
        const id=add('团队进度 '+i,today(2));
        const old=add('早期完成 '+i,today(-8),today(-15)+'T08:00:00');
        store.run("UPDATE tasks SET status='done',finished=? WHERE id=?",today(-10)+'T10:00',old);
        store.run("UPDATE tasks SET status='doing' WHERE id=?",id);
      }
      store.run("UPDATE tasks SET status='doing' WHERE id IN (?,?)",timed,deleted);
      act(store,{id:2,manager:1},{action:'delete',task:deleted,version:1,confirmed:true});
    });
  }finally{store.db.close()}

  const probe=createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port=probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const origin='http://127.0.0.1:'+port;
  const app=spawn(process.execPath,['--disable-warning=ExperimentalWarning','server.mjs','--demo'],{
    cwd:join(import.meta.dirname,'..'),env:{WORK_DIR:dir,PORT:String(port),SITE_ORIGIN:origin},stdio:['ignore','pipe','inherit']});
  t.after(async()=>{
    if(app.exitCode===null){app.kill();await once(app,'exit')}
    rmSync(dir,{recursive:true,force:true});
  });
  await Promise.race([once(app.stdout,'data'),once(app,'exit').then(()=>{throw Error('server did not start')})]);
  const browser=await chromium.launch({headless:true,executablePath:process.env.STATION_TEST_BROWSER});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',timezoneId:'America/Los_Angeles',serviceWorkers:'block'});
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error'&&m.text().includes('Content Security Policy'))errors.push(m.text())});
  const loc=s=>page.locator(s),click=s=>loc(s).click();
  const row=id=>loc('.ganttRow[data-id="'+id+'"]');
  const link='nav [data-id=gantt]';
  await page.goto(origin+'/#gantt');
  await click('[data-a=demo][data-id=chen]');
  await row(timed).waitFor();
  assert(await loc(link).isVisible());
  const state=await page.evaluate(async()=>await (await fetch('/api/state')).json());
  assert(state.more);
  const timestamp=value=>Date.parse(value+'Z');
  const deadline=t=>timestamp(t.due.length===10?t.due+'T19:00':t.due);
  const expected=state.tasks.filter(t=>t.status==='doing')
    .sort((a,b)=>deadline(a)-deadline(b)||timestamp(a.created)-timestamp(b.created)||a.id-b.id);
  const actual=()=>loc('.ganttRow').evaluateAll(nodes=>nodes.map(n=>Number(n.dataset.id)));
  assert(expected.length>65);
  assert.deepEqual(await actual(),expected.map(t=>t.id));
  assert.equal(await row(deleted).count(),0);
  assert.equal(await loc('.ganttBar').count(),expected.length);
  assert.match(await row(timed).innerText(),/09:30.*13:15/);
  assert.match(await row(timed).getAttribute('class'),/overdue/);
  assert.match(await row(2).innerText(),/19:00/);
  const first=timestamp(today(-4)+'T00:00'),span=9*86400000;
  for(const id of [timed,2]){
    const task=state.tasks.find(t=>t.id===id);
    const [x,width]=await row(id).locator('.ganttBar').evaluate(el=>{
      const lane=el.closest('.ganttLane').getBoundingClientRect(),bar=el.getBoundingClientRect();
      return [(bar.x-lane.x)/lane.width,bar.width/lane.width];
    });
    assert(Math.abs(x-(timestamp(task.created)-first)/span)<.0001);
    assert(Math.abs(x+width-(deadline(task)-first)/span)<.0001);
  }
  await row(timed).locator('.ganttPlot').click();
  assert.equal(await loc('dialog[open] h1').innerText(),'计时盘点 <样品> & 备件');
  await page.keyboard.press('Escape');
  await click('nav [data-id=tasks]');
  await loc('#taskSearch').fill('#'+timed);
  await click(link);
  assert.deepEqual(await actual(),expected.map(t=>t.id));
  await click('nav [data-id=manage]');
  await click('main [data-id=gantt]');
  await row(timed).waitFor();
  for(const width of [1024,881,768,390,320]){
    await page.setViewportSize({width,height:810});
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    assert.deepEqual(await actual(),expected.map(t=>t.id));
    assert(await page.evaluate(()=>{
      const box=document.querySelector('.ganttScroll');
      return document.documentElement.scrollWidth<=innerWidth&&box.scrollWidth<=box.clientWidth;
    }),'横向溢出 '+width);
  }
  await loc('.ganttRow').last().scrollIntoViewIfNeeded();
  const scroll=()=>loc('.ganttScroll').evaluate(el=>el.scrollTop);
  const previous=await scroll();
  assert(previous>0);
  await page.evaluate(()=>refresh());
  assert.equal(await scroll(),previous);
  await loc('.ganttRow').last().click();
  await loc('dialog[open]').waitFor();
  await page.keyboard.press('Escape');
  await click('header [data-a=toggleView]');
  await loc('header [data-a=toggleView]').filter({hasText:'返回管理视角'}).waitFor();
  assert.equal(await loc(link+',.gantt').count(),0);
  await page.reload();
  await loc('nav [data-id=home][aria-current]').waitFor({state:'attached'});
  assert.equal(await loc(link+',.gantt').count(),0);
  await click('header [data-a=toggleView]');
  await loc(link).waitFor({state:'attached'});
  await page.setViewportSize({width:1440,height:900});
  await click('header [data-a=demoRoles]');
  await click('dialog [data-id=lin]');
  await loc('header [data-a=toggleView]').waitFor({state:'detached'});
  await page.reload();
  await loc('nav [data-id=home][aria-current]').waitFor();
  assert.equal(await loc(link+',.gantt').count(),0);
  await click('header [data-a=demoRoles]');
  await click('dialog [data-id=chen]');
  await loc(link).waitFor();
  await page.route('**/api/state**',async route=>{
    const response=await route.fetch(),data=await response.json();
    await route.fulfill({response,json:{...data,tasks:data.tasks.filter(t=>t.status!=='doing')}});
  });
  await page.reload();
  await loc('.ganttEmpty').waitFor();
  assert.equal(await loc('.ganttRow').count(),0);
  assert.deepEqual(errors,[]);
});
