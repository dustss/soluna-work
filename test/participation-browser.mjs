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

test('首页在桌面和手机统一显示指派任务和协作任务，保留各角色的操作权限',async t=>{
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
      const mentioned=create('角色测试收到协作通知的任务',3,2,[]);
      const unrelated=create('角色测试其他成员任务',3,2,[],3);
      // Urgent collaboration must precede the user's manually arranged, lower-priority work on mobile.
      store.run('UPDATE tasks SET priority=1 WHERE id=?',mentioned);
      store.run('UPDATE tasks SET priority=3 WHERE id=?',own);
      const coworker=store.get('SELECT * FROM people WHERE id=3');
      const submit=id=>{
        act(store,coworker,{action:'output',task:id,version:1,body:'已核对并提交'});
        return store.get("SELECT id FROM events WHERE task=? AND kind='output'",id).id;
      };
      ids={own,helper,creator,review,helperReview,overlap,mentioned,unrelated,output:submit(review),helperOutput:submit(helperReview),overlapOutput:submit(overlap)};
      for(const body of ['请查看核对结果','请查看补充资料']){
        act(store,coworker,{action:'comment',task:mentioned,target:1,body});
      }
      act(store,coworker,{action:'progress',task:unrelated,body:'已复核'});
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
  await page.goto(origin);
  await page.locator('[data-a=demo][data-id=lin]').click();
  await personal.waitFor();

  for(const width of [1440,390]){
    await page.setViewportSize({width,height:width===390?844:900});
    assert.equal(await page.getByLabel('参与身份').count(),0);
    assert.equal(await page.getByRole('heading',{name:'协作动态',exact:true}).count(),0);
    assert.equal(await row(ids.own).count(),1);
    assert.equal(await row(ids.helper).count(),1);
    assert.equal(await row(ids.mentioned).count(),1);
    assert.equal(await row(ids.unrelated).count(),0);
    assert.match(await row(ids.own).innerText(),/负责人/);
    assert.match(await row(ids.helper).innerText(),/协作人/);
    assert.doesNotMatch(await row(ids.mentioned).innerText(),/协作人/);
    assert.equal(await personal.locator('[data-a=progressTalk][data-id="'+ids.mentioned+'"], [data-a=plan][data-id="'+ids.mentioned+'"]').count(),0);
    const self=personal.locator('.workItem').filter({hasText:'更新样品柜标识'});
    assert.match(await self.innerText(),/负责人/);
    assert.match(await self.innerText(),/清单自验/);
    assert.equal(await row(ids.creator).count(),0);
    assert.equal(await reviewEntry.count(),1);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if(process.env.STATION_PREVIEW_DIR)await page.screenshot({path:join(process.env.STATION_PREVIEW_DIR,'participation-'+width+'.png'),animations:'disabled'});
  }

  const arrange=personal.locator('[data-a=arrange]');
  assert.equal(await arrange.count(),0);
  assert.equal(await personal.locator('.workFoot,.move').count(),0);
  await page.locator('header [data-a=create]').click();
  await page.locator('dialog form[data-action=create]').waitFor();
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:1440,height:900});
  await arrange.click();
  const first=await personal.locator('.workItem').first().getAttribute('data-id');
  assert.equal(await personal.locator('.move [data-id="'+ids.mentioned+'"]').count(),0);
  await personal.locator('.move [data-a=down][data-id="'+first+'"]').click();
  await page.waitForFunction(id=>document.querySelector('.personal .workItem')?.dataset.id!==id,first);
  assert.equal(await row(ids.mentioned).count(),1);
  const orderedIds=list=>list.evaluateAll(els=>els.map(el=>Number(el.dataset.id)));
  const desktopOrder=await orderedIds(personal.locator('.workItem'));
  const priorities=await page.evaluate(()=>Object.fromEntries(S.tasks.map(t=>[t.id,t.priority])));
  const checkMobileOrder=async list=>{
    const levels=(await orderedIds(list)).map(id=>priorities[id]);
    assert.deepEqual([...new Set(levels)],[1,2,3]);
    assert.deepEqual(levels,[...levels].sort((a,b)=>a-b));
  };
  await page.setViewportSize({width:390,height:844});
  await arrange.waitFor({state:'detached'});
  assert.equal(await personal.locator('.move,.workFoot').count(),0);
  assert(await personal.locator('[data-a=progressTalk]').first().isVisible());
  await checkMobileOrder(personal.locator('.workItem'));
  await page.setViewportSize({width:1440,height:900});
  await arrange.waitFor();
  assert.equal(await arrange.innerText(),'调整顺序');
  assert.deepEqual(await orderedIds(personal.locator('.workItem')),desktopOrder);
  await page.setViewportSize({width:390,height:844});
  await arrange.waitFor({state:'detached'});

  await page.getByRole('button',{name:'工作消息',exact:true}).click();
  await page.locator('dialog .feedrow[data-id="'+ids.mentioned+'"]').first().waitFor();
  assert.equal(await page.locator('dialog .feedrow[data-id="'+ids.mentioned+'"]').count(),2);
  await page.keyboard.press('Escape');
  await personal.locator('[data-a=boardTab][data-id=checking]').click();
  assert.equal(await row(ids.helperReview).count(),1);
  assert.equal(await row(ids.review).count(),0);
  assert.equal(await row(ids.overlap).count(),0);
  assert.equal(Number(await page.locator('.tripStats [data-id=reviewMe] b').innerText()),await responses.locator('.attention').count());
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

  await responses.locator('.attention[data-id="'+ids.overlap+'"]').click();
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

  const navigate=async id=>{
    await page.locator('header [data-a=menu]').click();
    await page.locator('aside nav [data-id='+id+']').click();
    assert(await page.locator('aside').isHidden());
  };
  const scope=page.locator('#taskScope');
  const listed=id=>page.locator('.taskList .rowbody[data-id="'+id+'"]');
  await navigate('tasks');
  assert.equal(await scope.inputValue(),'mine');
  await checkMobileOrder(page.locator('.taskList .rowbody'));
  for(const id of [ids.own,ids.helper,ids.creator])assert.equal(await listed(id).count(),1);
  assert.equal(await listed(ids.unrelated).count(),0);
  assert.equal(await listed(ids.review).count(),0);
  await page.locator('#taskTabs [data-id=done]').click();
  assert.equal(await listed(ids.review).count(),1);
  await page.locator('#taskTabs [data-id=doing]').click();
  await page.locator('header [data-a=search]').click();
  await page.locator('dialog input[name=search]').fill('角色测试其他成员任务');
  await page.getByRole('button',{name:'搜索',exact:true}).click();
  await page.locator('.taskQuery').waitFor();
  assert.equal(await scope.inputValue(),'mine');
  assert.equal(await listed(ids.unrelated).count(),0);
  assert(await scope.isHidden());
  await page.locator('[data-a=toggleFilters]').click();
  await scope.selectOption('company');
  assert.equal(await listed(ids.unrelated).count(),1);
  await navigate('home');
  await navigate('tasks');
  assert.equal(await scope.inputValue(),'mine');
  assert.equal(await listed(ids.unrelated).count(),0);
  await page.setViewportSize({width:1440,height:900});
  await page.locator('header [data-a=demoRoles]').click();
  await page.locator('dialog [data-a=demo][data-id=chen]').click();
  await row(ids.unrelated).waitFor();
  assert.equal(await row(ids.unrelated).count(),1);
  assert.equal(await page.getByRole('heading',{name:'协作动态',exact:true}).count(),0);
  assert.deepEqual(errors,[]);
});
