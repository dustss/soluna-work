import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,rmSync} from 'node:fs';

test('导航、管理员维护经营目标、员工查阅、成果转知识与版本回看',async t=>{
  const {chromium}=createRequire(import.meta.url)(process.env.STATION_TEST_PLAYWRIGHT||'playwright');
  const dir=mkdtempSync(join(tmpdir(),'station-nav-'));
  const probe=createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port=probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const origin='http://127.0.0.1:'+port;
  const app=spawn(process.execPath,['--disable-warning=ExperimentalWarning','server.mjs','--demo','--drafts'],{
    cwd:join(import.meta.dirname,'..'),env:{WORK_DIR:dir,PORT:String(port),SITE_ORIGIN:origin},stdio:['ignore','pipe','inherit']});
  t.after(async()=>{
    if(app.exitCode===null){app.kill();await once(app,'exit')}
    rmSync(dir,{recursive:true,force:true});
  });
  await Promise.race([once(app.stdout,'data'),once(app,'exit').then(()=>{throw Error('server did not start')})]);
  const browser=await chromium.launch({headless:true,executablePath:process.env.STATION_TEST_BROWSER});
  t.after(()=>browser.close());
  const errors=[];
  async function start(who,hash,width=1366){
    const p=await browser.newPage({viewport:{width,height:860},locale:'zh-CN',serviceWorkers:'block'});
    p.setDefaultTimeout(7500);
    p.on('pageerror',e=>errors.push(e.message));
    await p.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    await p.goto(origin+'/#'+hash);
    await p.locator('[data-a=demo][data-id='+who+']').click();
    await p.locator('.shell').waitFor();
    return p;
  }
  const page=await start('chen','goals');
  const loc=s=>page.locator(s),click=s=>loc(s).click();
  const nav=id=>click('nav [data-id='+id+']');
  const check=async(p,name)=>{
    await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    assert.deepEqual(await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('header,.card,.viewSwitch,.stationActions,dialog[open]')].filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>e.className||e.tagName)),[],name);
    if(process.env.STATION_PREVIEW_DIR)await p.screenshot({path:join(process.env.STATION_PREVIEW_DIR,name+'.png'),animations:'disabled'});
  };
  const submit=async message=>{
    await click('dialog .footer .primary');
    await loc('dialog[open]').waitFor({state:'detached'});
    // Closing the form precedes the refreshed goal list and its confirmation.
    await loc('#toast').filter({hasText:message}).waitFor();
  };
  const count=async()=>page.evaluate(async()=> (await (await fetch('/api/state')).json()).tasks.length);
  const original=await count();
  assert.deepEqual(await loc('aside nav [data-a=nav] span').allTextContents(),['我的驿站','全部任务','售后问题单','经营目标','成果与知识','团队成员','会议事项']);
  assert.equal(await loc('aside [data-a=create],aside [data-a=knowledge],[data-id=manage]').count(),0);
  await check(page,'goals-desktop');
  await click('[data-a=goal]');
  await loc('dialog [name=name]').fill('减少寄样漏件');
  await loc('dialog [name=owner]').selectOption('1');
  await loc('dialog [name=metric]').fill('本月每箱都有复核记录');
  await check(page,'goal-form');
  await submit('目标已新增');
  const query=loc('#goalSearch');
  await query.fill('林晓');
  assert.equal(await loc('.goalCard').count(),1);
  await click('[data-a=editGoal]');
  await loc('dialog [name=name]').fill('减少样品漏件');
  await submit('目标已更新');
  await query.fill('复核记录');
  assert.match(await loc('.goalCard').innerText(),/减少样品漏件/);
  await query.fill('查无此目标');
  assert.equal(await loc('.goalCard').count(),0);
  await query.fill('');
  const employee=await start('lin','goals',390);
  assert.equal(await employee.locator('[data-a=goal],[data-a=editGoal],[data-a=deleteGoal],header [data-a=taskView]').count(),0);
  await employee.locator('#goalSearch').fill('减少样品');
  await employee.getByText('减少样品漏件',{exact:true}).waitFor();
  await employee.locator('#goalSearch').fill('');
  await check(employee,'goals-staff-mobile');
  for(const width of [320,390,768,881,1366]){
    await page.setViewportSize({width,height:844});
    await check(page,'goals-'+width);
    if(width<=880){
      assert(await loc('aside').isHidden());
      await click('header [data-a=menu]');
      assert(await loc('aside [data-id=tasks]').isVisible());
      assert(await loc('aside [data-id=goals][aria-current=page]').isVisible());
      await page.keyboard.press('Escape');
      assert(await loc('aside').isHidden());
    }
  }
  await click('[data-a=deleteGoal][data-id="1"]');
  assert.match(await loc('dialog').innerText(),/解除与 7 项任务/);
  await check(page,'goal-delete');
  await click('dialog .outline');
  assert.equal(await loc('.goalCard').count(),3);
  await click('[data-a=deleteGoal][data-id="1"]');
  await submit('目标已删除');
  assert.equal(await count(),original);
  assert.equal(await loc('.goalCard').count(),2);
  await nav('tasks');
  await loc('#taskScope').selectOption('mine');
  await click('[data-a=taskView][data-id=gantt]');
  await loc('.ganttRow').first().waitFor();
  await click('[data-a=taskView][data-id=workflows]');
  await loc('.wfPage').waitFor();
  await click('[data-a=taskView][data-id=tasks]');
  assert.equal(await loc('#taskScope').inputValue(),'mine');
  await nav('outputs');
  await check(page,'library-results');
  await click('.libraryTabs [data-id=mine]');
  await loc('.cardtop').filter({hasText:'采用记录'}).waitFor();
  await click('.libraryTabs [data-id=all]');
  await click('[data-a=fromOutput]');
  await loc('#editEntry [name=entryTitle]').fill('配件清单整理规范');
  await click('#editEntry .primary');
  await click('[data-a=knowledge]');
  await loc('#entries button').waitFor();
  await check(page,'library-knowledge');
  await loc('#findEntry').fill('没有这个标题');
  assert.equal(await loc('#entries button').count(),0);
  await loc('#findEntry').fill('配件清单');
  await click('#entries button');
  await click('#reviseEntry');
  await loc('#editEntry [name=entryBody]').fill('第二版核对清单');
  await click('#editEntry .primary');
  await loc('dialog .rawTurn').filter({hasText:'第二版'}).waitFor();
  await page.keyboard.press('Escape');
  await loc('#entries').getByText(/v2/).waitFor();
  await employee.goto(origin+'/#knowledge');
  await employee.locator('#entries button').waitFor();
  for(const width of [320,390]){
    await employee.setViewportSize({width,height:844});
    await check(employee,'library-staff-'+width);
  }
  await employee.locator('#entries button').click();
  await employee.locator('dialog[open] .rawTurn').waitFor();
  assert.equal(await employee.locator('#reviseEntry').count(),0);
  assert.match(await employee.locator('dialog').innerText(),/第二版/);
  await employee.locator('dialog summary').click();
  await employee.locator('dialog [data-a=readKnowledge]').filter({hasText:'v1'}).click();
  await employee.locator('dialog .rawTurn').filter({hasText:'双语配件清单'}).waitFor();
  await employee.keyboard.press('Escape');
  await employee.goto(origin+'/#employees');
  await employee.getByRole('heading',{name:'团队成员'}).waitFor();
  assert.equal(await employee.locator('.people .bio').count(),6);
  assert.deepEqual(errors,[]);
});
