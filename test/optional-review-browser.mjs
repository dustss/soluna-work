// Optional, using an existing Playwright install. Every write goes to an isolated demo.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,rmSync} from 'node:fs';

test('可选验收 · 直接完成、验收退回和待验收成果交接',async t=>{
  const {chromium}=createRequire(import.meta.url)(process.env.STATION_TEST_PLAYWRIGHT||'playwright');
  const dir=mkdtempSync(join(tmpdir(),'station-review-'));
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
  const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  page.setDefaultTimeout(8000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const loc=s=>page.locator(s),click=s=>loc(s).click();
  const screen=async name=>{
    if(!process.env.STATION_PREVIEW_DIR)return;
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    await page.screenshot({path:join(process.env.STATION_PREVIEW_DIR,name+'.png'),animations:'disabled'});
  };
  const phone=await browser.newPage({viewport:{width:390,height:844},locale:'zh-CN',timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  phone.setDefaultTimeout(8000);
  phone.on('pageerror',e=>errors.push(e.message));
  await phone.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const close=async p=>{
    await p.keyboard.press('Escape');
    await p.locator('dialog[open]').waitFor({state:'hidden'});
  };
  const state=()=>page.evaluate(async()=>await (await fetch('/api/state?history=all')).json());
  const create=async (title,review)=>{
    await click('header [data-a=create]');
    await click('dialog [data-draft=manual]');
    await click('dialog .extraTerms summary');
    for(const [key,value] of Object.entries({title,brief:'安排本周样品发货',requirements:'样品清单\n核对各型号的数量'}))
      await loc('dialog [name='+key+']').fill(value);
    await loc('dialog .findOwner').click();
    await loc('dialog [data-owner="1"]').click();
    const toggle=loc('dialog [name=needsReview]'),who=loc('dialog [name=reviewer]');
    assert(!await toggle.isChecked());
    assert(await who.isHidden()&&await who.isDisabled());
    await toggle.check();
    assert(await who.isVisible()&&await who.evaluate(el=>el.required&&!el.validity.valid));
    assert(await who.locator('option[value="1"]').evaluate(el=>el.disabled));
    await who.selectOption('2');
    if(!review){
      await toggle.uncheck();
      assert(await who.isDisabled());
    }
    if(process.env.STATION_PREVIEW_DIR)await loc('#toast').waitFor({state:'hidden'});
    await screen(review?'review-selected':'review-direct');
    await click('dialog .footer .primary');
    await loc('dialog[open]').waitFor({state:'hidden'});
    const task=(await state()).tasks.find(t=>t.title===title);
    assert.equal(task.reviewer,review?2:null);
    assert.equal(task.mode,review?'publisher':'none');
    assert.equal(task.status,'doing');
    return task.id;
  };
  const submit=async (id,body,review)=>{
    await phone.locator('.rowbody[data-id="'+id+'"]').click();
    await phone.locator('dialog [data-a=output]').click();
    const form=phone.locator('dialog .taskUpdate');
    assert.match(await form.locator('.resultHint').innerText(),review?/通知.*陈川.*验收/:/直接完成/);
    await form.locator('textarea[name=body]').fill(body);
    if(!review)await form.locator('[name=files]').setInputFiles({name:'样品清单.txt',mimeType:'text/plain',buffer:Buffer.from(body)});
    await form.locator('[type=submit]').click();
    await phone.locator('dialog.drawer .tag.'+(review?'review':'done')).waitFor();
    assert.equal(await phone.locator('dialog [data-a=accept]').count(),0);
    if(!review){
      const detail=await phone.locator('dialog').innerText();
      assert.match(detail,/已归档成果/);
      assert.match(detail,/无需验收/);
      assert.doesNotMatch(detail,/验收通过|已验收成果/);
      if(process.env.STATION_PREVIEW_DIR){
        await phone.locator('#toast').waitFor({state:'hidden'});
        await phone.screenshot({path:join(process.env.STATION_PREVIEW_DIR,'review-completed-phone.png'),animations:'disabled'});
      }
    }
    await close(phone);
  };
  await page.goto(origin);
  await click('[data-a=demo][data-id=chen]');
  await click('nav [data-id=tasks]');
  const direct=await create('整理样品库存清单',false);
  const review=await create('复核海外样品发货数量',true);
  const pending='.personal tr[data-task="'+review+'"] .taskSubject';
  await click('nav [data-id=home]');
  await phone.goto(origin);
  await phone.locator('[data-a=demo][data-id=lin]').click();
  await phone.locator('header [data-a=menu]').click();
  await phone.locator('nav [data-id=tasks]').click();
  await submit(direct,'黑色 10 件，银色 12 件',false);
  await submit(review,'共 22 件',true);
  await page.evaluate(()=>refresh(true));
  assert.equal(await loc(pending).count(),0);
  await click('[data-a=stat][data-id=reviewMe]');
  await loc(pending).waitFor();
  assert.match(await loc('#toast').innerText(),/复核海外样品发货数量.*请验收/);
  assert.equal(await loc('.personal [data-id="'+direct+'"]').count(),0);
  await click('header [data-a=inbox]');
  assert.equal(await loc('dialog .feedrow[data-id="'+direct+'"]').count(),0);
  await click('dialog .feedrow[data-id="'+review+'"]');
  await click('dialog [data-a=return]');
  await loc('dialog form[data-action=return] [name=body]').fill('按颜色分别列出数量');
  await click('dialog .footer .primary');
  await loc('dialog.drawer .tag.doing').waitFor();
  await close(page);
  await phone.evaluate(()=>refresh());
  await submit(review,'黑色 10 件，银色 12 件，合计 22 件',true);
  await page.evaluate(()=>refresh());
  await click(pending);
  await loc('dialog [data-a=accept]').waitFor();
  if(process.env.STATION_PREVIEW_DIR)await loc('#toast').waitFor({state:'hidden'});
  await screen('review-pending');
  await close(page);
  await click('nav [data-id=tasks]');
  const createdByEmployee=await phone.evaluate(async()=>{
    const res=await fetch('/api/action',{method:'POST',headers:{'X-Soluna':'1','Content-Type':'application/json'},body:JSON.stringify({
      action:'create',title:'员工发起的验收任务',brief:'确认数量',requirements:'列出样品数量',owner:1,reviewer:2,priority:2,due:'2099-01-01'
    })});
    if(!res.ok)throw Error('创建员工任务失败');
    return (await res.json()).task;
  });
  await page.evaluate(()=>refresh());
  const employeeRow=loc('tr[data-task="'+createdByEmployee+'"]');
  await employeeRow.locator('[data-a=edit]').click();
  assert(await loc('dialog [name=needsReview]').isEnabled());
  await loc('dialog [name=reviewer]').selectOption('3');
  await click('dialog .footer .primary');
  await loc('dialog[open]').waitFor({state:'hidden'});
  await employeeRow.getByText('周宁',{exact:true}).waitFor();

  await click('#taskTabs [data-id=review]');
  const row=loc('tr[data-task="'+review+'"]');
  await row.locator('[data-a=edit]').click();
  await click('dialog [data-a=handoffReviewer]');
  assert.equal(await loc('dialog [name=reviewer] option[value="1"], dialog [name=reviewer] option[value="2"]').count(),0);
  await loc('dialog [name=reviewer]').selectOption('3');
  await loc('dialog [name=confirmed]').check();
  await click('dialog .footer .primary');
  await loc('dialog[open]').waitFor({state:'hidden'});
  await row.getByText('周宁',{exact:true}).waitFor();
  await row.locator('.taskSubject').click();
  assert.equal(await loc('dialog [data-a=accept]').count(),0);
  await close(page);

  const reviewer=await browser.newPage({viewport:{width:390,height:844},locale:'zh-CN',timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  reviewer.setDefaultTimeout(8000);
  reviewer.on('pageerror',e=>errors.push(e.message));
  await reviewer.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  await reviewer.goto(origin);
  await reviewer.locator('.others summary').click();
  await reviewer.locator('[data-a=demo][data-id=zhou]').click();
  await reviewer.locator('[data-a=stat][data-id=reviewMe]').click();
  await reviewer.locator('.personal .rowbody[data-id="'+review+'"]').click();
  await reviewer.locator('dialog [data-a=accept]').click();
  await reviewer.locator('dialog .footer .primary').click();
  await reviewer.locator('dialog.drawer .tag.done').waitFor();
  assert.match(await reviewer.locator('.taskDetail').innerText(),/已验收成果/);
  const result=await state();
  assert(result.tasks.filter(t=>[direct,review].includes(t.id)).every(t=>t.status==='done'));
  const history=id=>result.events.filter(e=>e.task===id&&e.kind!=='input').map(e=>e.kind).reverse();
  assert.deepEqual(history(direct),['output','complete']);
  assert.deepEqual(history(review),['output','return','output','reviewHandoff','accept']);
  assert.deepEqual(errors,[]);
});
