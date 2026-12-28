// Only loopback and an isolated demo store. No real account, clipboard or messaging.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,rmSync} from 'node:fs';
import {today} from '../db.mjs';

test('员工手机派任务，电脑接单并记录进度，发起人通过待我验收入口完成验收',async t=>{
  const {chromium}=createRequire(import.meta.url)(process.env.STATION_TEST_PLAYWRIGHT||'playwright');
  const dir=mkdtempSync(join(tmpdir(),'station-entries-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const probe=createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port=probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const origin='http://127.0.0.1:'+port;
  const app=spawn(process.execPath,['--disable-warning=ExperimentalWarning','server.mjs','--demo','--drafts'],{
    cwd:join(import.meta.dirname,'..'),env:{WORK_DIR:dir,PORT:String(port),SITE_ORIGIN:origin},stdio:['ignore','pipe','inherit']});
  t.after(async()=>{if(app.exitCode===null){app.kill();await once(app,'exit')}});
  await Promise.race([once(app.stdout,'data'),once(app,'exit').then(()=>{throw Error('local startup failed')})]);
  const browser=await chromium.launch({headless:true,executablePath:process.env.STATION_TEST_BROWSER});
  t.after(()=>browser.close());
  const errors=[];
  const entry=(p,k)=>p.goto(origin+'/?entry='+k);
  async function open(id,mobile){
    const p=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:1366,height:768},
      locale:'zh-CN',hasTouch:mobile,isMobile:mobile,serviceWorkers:'block'});
    p.setDefaultTimeout(6000);
    p.on('pageerror',e=>errors.push(e.message));
    await p.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    await p.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{
      if(window.blockCopy)throw Error('unsupported');window.sampleLink=text;
    }}}));
    await entry(p,mobile?'new':'today');
    if(id!=='lin')await p.locator('.others summary').click();
    await p.locator('[data-a=demo][data-id='+id+']').click();
    await p.locator('.personal').waitFor();
    return p;
  }
  const capture=async(p,name)=>{
    assert(await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open],.taskSharing,.taskListToolbar')]
      .every(el=>el.scrollWidth<=el.clientWidth+1)));
    if(process.env.STATION_PREVIEW_DIR){
      await p.waitForTimeout(330);
      await p.screenshot({path:join(process.env.STATION_PREVIEW_DIR,'entry-'+name+'.png'),animations:'disabled'});
    }
  };
  const sender=await open('lin',true);
  await sender.locator('dialog [name=description]:focus').waitFor();
  assert.equal(await sender.locator('dialog [name=title]').count(),0);
  await capture(sender,'new-chat');
  await sender.locator('dialog [data-draft=manual]').tap();
  const form=sender.locator('dialog form[data-action=create]');
  const title='核对明天发货的样品箱数';
  assert.equal(await form.locator('[name=owner]').inputValue(),'1');
  await form.locator('.extraTerms summary').click();
  for(const [name,value] of Object.entries({title,brief:'给销售确认出库数量',requirements:'列出应发和实发箱数',due:today(1)}))
    await form.locator('[name='+name+']').fill(value);
  await form.locator('.findOwner').tap();
  await form.locator('[data-owner="3"]').tap();
  await form.locator('[name=needsReview]').check();
  await form.locator('[name=reviewer]').selectOption('1');
  assert(await form.locator('[name=helpers][value="3"]').isDisabled());
  assert(await form.locator('[name=reviewer] option[value="3"]').evaluate(opt=>opt.disabled));
  await form.locator('.ownerNote').scrollIntoViewIfNeeded();
  assert.match(await form.locator('.publishSummary').innerText(),/周宁负责.*明天 截止.*我验收.*全员可见/);
  await capture(sender,'assign');
  await form.locator('.footer .primary').click();
  await sender.locator('.taskDetail h1').filter({hasText:title}).waitFor();
  assert.equal(await sender.locator('dialog [data-a=edit],dialog [data-a=deleteTask],dialog [data-a=visibility]').count(),3);
  assert.equal(await sender.locator('dialog .taskUpdate').count(),0);
  const link=sender.locator('[data-a=copyTaskLink]');
  await link.tap();
  await sender.waitForFunction(()=>!!window.sampleLink);
  const url=await sender.evaluate(()=>window.sampleLink);
  assert.equal(url,origin+'/?entry=task-11');
  await sender.evaluate(()=>window.blockCopy=true);
  await link.tap();
  assert.equal(await sender.locator('.taskShare:visible input').inputValue(),url);
  await entry(sender,'sent');
  assert.equal(await sender.locator('#taskScope').inputValue(),'sent');
  assert.deepEqual(await sender.locator('.rowbody').evaluateAll(els=>els.map(e=>e.dataset.id)),['11']);
  await capture(sender,'sent');
  const worker=await open('zhou',false);
  await entry(worker,'doing');
  await worker.locator('tr[data-task="11"]').waitFor();
  await capture(worker,'desk');
  await worker.goto(url);
  await worker.locator('dialog .taskUpdate').waitFor();
  assert.equal(await worker.locator('dialog [data-a=edit],dialog [data-a=deleteTask]').count(),2);
  await worker.locator('dialog [data-a=visibility]').click();
  await worker.locator('[name=audienceMode]').selectOption('related');
  await worker.locator('dialog .footer .primary').click();
  await worker.locator('dialog [data-a=visibility]').filter({hasText:'仅任务相关人'}).waitFor();
  await capture(worker,'detail');
  const send=async(text)=>{
    const f=worker.locator('.taskUpdate');
    await f.locator('textarea').fill(text);
    await f.locator('[type=submit]').click();
    await worker.locator('dialog .event').filter({hasText:text}).waitFor();
  };
  await send('已核完首批 8 箱');
  await worker.locator('dialog [data-a=output]').click();
  await send('应发 10 箱，实发 10 箱');
  await worker.locator('dialog .tag.review').waitFor();
  await entry(sender,'review');
  await sender.locator('.rowbody[data-id="11"]').waitFor();
  assert.equal(await sender.locator('#taskTabs [aria-pressed=true]').getAttribute('data-id'),'review');
  assert.deepEqual(await sender.locator('#taskTabs button').evaluateAll(els=>els.map(b=>b.dataset.id)),['doing','review','done']);
  assert.equal(await sender.locator('.rowbody[data-id="10"]').count(),0);
  await capture(sender,'review');
  await sender.locator('.rowbody[data-id="11"]').tap();
  assert.match(await sender.locator('.latestResult + .deliveryTerms').innerText(),/列出应发和实发箱数/);
  await capture(sender,'decision');
  await sender.locator('dialog [data-a=accept]').tap();
  await sender.locator('dialog .footer .primary').tap();
  await sender.locator('dialog .tag.done').waitFor();
  await entry(sender,'mine');
  await sender.locator('#taskTabs [data-id=done]').tap();
  await sender.locator('.rowbody[data-id="11"]').waitFor();
  await entry(sender,'due');
  await sender.locator('[data-a=clearTaskFocus]').filter({hasText:'今天到期或已逾期'}).waitFor();
  assert.equal(await sender.locator('#taskTabs [aria-pressed=true]').getAttribute('data-id'),'doing');
  assert.equal(await sender.locator('[data-id=due]').count(),0);
  assert.equal(await sender.locator('#taskScope').inputValue(),'assigned');
  assert.equal(await sender.locator('.rowbody[data-id="5"]').count(),0);
  assert.equal(await sender.locator('.rowbody[data-id="11"]').count(),0);
  await sender.locator('[data-a=clearTaskFocus]').tap();
  await sender.locator('.rowbody[data-id="5"]').waitFor();
  await entry(sender,'sent');
  await sender.locator('#taskTabs [data-id=done]').tap();
  assert.deepEqual(await sender.locator('.rowbody').evaluateAll(els=>els.map(e=>e.dataset.id)),['11']);
  await entry(sender,'talk');
  await sender.locator('#homeTalk textarea:focus').waitFor();
  await entry(sender,'task-9999');
  await sender.locator('#toast').filter({hasText:'没有查看权限'}).waitFor();
  assert.equal(await sender.locator('dialog[open]').count(),0);
  await entry(sender,'delete');
  await sender.locator('.personal').waitFor();
  const tasks=await worker.evaluate(async()=> (await (await fetch('/api/state')).json()).tasks);
  assert.equal(tasks.length,11);
  assert.equal(tasks.find(t=>t.id===11).status,'done');
  assert.deepEqual(errors,[]);
});
