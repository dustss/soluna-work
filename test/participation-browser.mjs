// Optional browser regression; all writes go to an isolated demo database.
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

test('负责人、协作人与独立验收职责在桌面和手机均可使用',async t=>{
  const {chromium}=createRequire(import.meta.url)(process.env.STATION_TEST_PLAYWRIGHT||'playwright');
  const dir=mkdtempSync(join(tmpdir(),'station-participation-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store=openStore(dir,true);
  let ids;
  try{
    seed(store);
    store.tx(()=>{
      const spec={brief:'核对信息',deliverable:'核对结果',criteria:'信息准确',priority:2,due:today()};
      const create=(title,owner,reviewer,helpers,creator=2)=>store.createTask({...spec,title,owner,reviewer,helpers},creator).id;
      const own=create('角色测试负责人任务',1,2,[]);
      const helper=create('角色测试协作人任务',3,2,[1]);
      const creator=create('角色测试发起人任务',3,2,[],1);
      const review=create('角色测试独立验收任务',3,1,[]);
      const helperReview=create('角色测试协作人待验收任务',3,2,[1]);
      const overlap=create('角色测试协作兼验收任务',3,1,[1]);
      const unrelated=create('角色测试其他成员任务',3,2,[]);
      const submit=id=>{
        const user=store.get('SELECT * FROM people WHERE id=3');
        act(store,user,{action:'output',task:id,version:1,body:'已核对并提交'});
        return store.get("SELECT id FROM events WHERE task=? AND kind='output'",id).id;
      };
      ids={own,helper,creator,review,helperReview,overlap,unrelated,output:submit(review),helperOutput:submit(helperReview),overlapOutput:submit(overlap)};
    });
  }finally{store.db.close()}

  const probe=createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port=probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const origin='http://127.0.0.1:'+port;
  const app=spawn(process.execPath,['--disable-warning=ExperimentalWarning','server.mjs','--demo'],{
    cwd:join(import.meta.dirname,'..'),env:{...process.env,WORK_DIR:dir,PORT:String(port),SITE_ORIGIN:origin},stdio:['ignore','pipe','inherit']});
  t.after(async()=>{if(app.exitCode===null){app.kill();await once(app,'exit')}});
  await Promise.race([once(app.stdout,'data'),once(app,'exit').then(()=>{throw Error('server did not start')})]);
  const browser=await chromium.launch({headless:true,executablePath:process.env.STATION_TEST_BROWSER});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',serviceWorkers:'block'});
  await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const personal=page.locator('.personal'),responses=page.locator('.responses');
  const row=id=>personal.locator('.workItem[data-id="'+id+'"]');
  const reviewEntry=responses.locator('.attention[data-id="'+ids.review+'"]');
  const filter=page.locator('#roleFilter');
  await page.goto(origin);
  await page.locator('[data-a=demo][data-id=lin]').click();
  await filter.waitFor();
  assert.deepEqual(await filter.locator('option').allTextContents(),['全部','负责人','协作人']);
  assert.equal(await filter.inputValue(),'all');

  for(const width of [1440,390]){
    await page.setViewportSize({width,height:width===390?844:900});
    await filter.selectOption('all');
    assert.equal(await row(ids.own).count(),1);
    assert.equal(await row(ids.helper).count(),1);
    assert.match(await row(ids.own).innerText(),/负责人/);
    assert.match(await row(ids.helper).innerText(),/协作人/);
    const self=personal.locator('.workItem').filter({hasText:'更新样品柜标识'});
    assert.match(await self.innerText(),/负责人/);
    assert.match(await self.innerText(),/清单自验/);
    assert.equal(await row(ids.creator).count(),0);
    assert.equal(await reviewEntry.count(),1);
    await filter.selectOption('owner');
    assert.equal(await row(ids.own).count(),1);
    assert.equal(await row(ids.helper).count(),0);
    assert.equal(await reviewEntry.count(),1);
    await filter.selectOption('helper');
    assert.equal(await row(ids.own).count(),0);
    assert.equal(await row(ids.helper).count(),1);
    assert.equal(await reviewEntry.count(),1);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if(process.env.STATION_PREVIEW_DIR)await page.screenshot({path:join(process.env.STATION_PREVIEW_DIR,'participation-'+width+'.png'),animations:'disabled'});
  }

  await personal.locator('[data-a=boardTab][data-id=checking]').click();
  assert.equal(await row(ids.helperReview).count(),1);
  assert.equal(await row(ids.review).count(),0);
  assert.equal(await row(ids.overlap).count(),1);
  assert.equal(await responses.locator('.attention[data-id="'+ids.overlap+'"]').count(),1);
  await row(ids.helperReview).click();
  assert.equal(await page.locator('dialog [data-a=accept], dialog [data-a=return]').count(),0);
  await page.keyboard.press('Escape');
  const api=body=>page.evaluate(async data=>{
    const response=await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json','X-Soluna':'1'},body:JSON.stringify(data)});
    return response.status;
  },body);
  assert.equal(await api({action:'accept',task:ids.helperReview,source:ids.helperOutput}),403);
  assert.equal(await api({action:'progress',task:ids.creator,body:'尝试更新'}),403);

  await row(ids.overlap).click();
  await page.locator('dialog [data-a=return]').click();
  await page.locator('dialog form[data-action=return] [name=body]').fill('请补充核对结果');
  await page.locator('dialog form[data-action=return] .footer .primary').click();
  await page.locator('dialog.drawer .tag.doing').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await responses.locator('.attention[data-id="'+ids.overlap+'"]').count(),0);

  await reviewEntry.click();
  await page.locator('dialog [data-a=accept]').click();
  await page.locator('dialog form[data-action=accept] .footer .primary').click();
  await page.locator('dialog.drawer .tag.done').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await reviewEntry.count(),0);
  const state=await page.evaluate(async()=>await (await fetch('/api/state?history=all')).json());
  assert.equal(state.tasks.find(task=>task.id===ids.review).status,'done');
  assert(state.events.some(event=>event.task===ids.review&&event.kind==='accept'&&event.actor===1&&event.source===ids.output));
  assert.equal(state.tasks.find(task=>task.id===ids.helperReview).status,'review');
  assert.equal(state.tasks.find(task=>task.id===ids.overlap).status,'doing');
  assert(state.events.some(event=>event.task===ids.overlap&&event.kind==='return'&&event.actor===1&&event.source===ids.overlapOutput));

  const allTasks=page.locator('.stationActions [data-id=tasks]');
  const scope=page.locator('#person');
  const listed=id=>page.locator('.taskList .rowbody[data-id="'+id+'"]');
  await allTasks.click();
  assert.equal(await scope.inputValue(),'related');
  for(const id of [ids.own,ids.helper,ids.creator,ids.review])assert.equal(await listed(id).count(),1);
  assert.equal(await listed(ids.unrelated).count(),0);
  await page.locator('header [data-a=search]').click();
  await page.locator('dialog input[name=search]').fill('角色测试其他成员任务');
  await page.getByRole('button',{name:'搜索',exact:true}).click();
  await page.locator('.taskQuery').waitFor();
  assert.equal(await scope.inputValue(),'related');
  assert.equal(await listed(ids.unrelated).count(),0);
  await scope.selectOption('0');
  assert.equal(await listed(ids.unrelated).count(),1);
  await page.locator('.stationActions [data-id=home]').click();
  await allTasks.click();
  assert.equal(await scope.inputValue(),'related');
  assert.equal(await listed(ids.unrelated).count(),0);
  assert.deepEqual(errors,[]);
});
