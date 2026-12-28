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
import {seed} from '../demo.mjs';
import {openStore,today} from '../db.mjs';

test('双端快捷操作、草稿隔离、真实截止时间、必交附件、角色筛选及连续办理',async t=>{
  const {chromium}=createRequire(import.meta.url)(process.env.STATION_TEST_PLAYWRIGHT||'playwright');
  const dir=mkdtempSync(join(tmpdir(),'station-quick-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store=openStore(dir,true);
  try{
    seed(store);
    store.tx(()=>{
      store.run('UPDATE tasks SET due=? WHERE id=2',today()+'T17:30');
      for(const [i,title] of ['整理收货台账','确认发货批次','更新配件库存','清点样品余量','核实外箱标签','复查物流单号'].entries()){
        store.createTask({title,owner:1,priority:2,brief:'给销售确认出库数量',criteria:'列出实发数量',fileRequired:i===0,
          due:today()},2);
      }
    });
  }finally{store.db.close()}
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
  const phone=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,locale:'zh-CN'});
  const pc=await browser.newPage({viewport:{width:1366,height:768},locale:'zh-CN'});
  const go=(p,id)=>p.goto(origin+'/?entry='+id);
  for(const p of [phone,pc]){
    p.setDefaultTimeout(5000);
    p.on('pageerror',e=>errors.push(e.message));
    await p.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    await go(p,'today');
    await p.locator('[data-a=demo][data-id=lin]').click();
    await p.locator('.personal').waitFor();
  }
  const capture=async(p,name)=>{
    await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const overflow=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      'header,.taskScroll,dialog[open],.ownerLookup,.taskList .row,.quickInside,.taskListToolbar,.taskUpdate,.taskToolbar,#taskTabs,.qheader,.taskActions,.mobileRowActions,.dateChoices')]
      .filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+1).map(el=>[el.className,el.scrollWidth,el.clientWidth]));
    if(process.env.STATION_PREVIEW_DIR)await p.screenshot({path:join(process.env.STATION_PREVIEW_DIR,'quick-'+name+'.png'),animations:'disabled'});
    assert.deepEqual(overflow,[],name);
  };
  const close=async p=>{await p.locator('dialog .dialogtop [data-a=close]').click();await p.locator('dialog[open]').waitFor({state:'hidden'})};
  const body=p=>p.locator('dialog [name=body]');
  const action=(p,name,id)=>p.locator('[data-a='+name+'][data-id="'+id+'"]').first().click();
  const note=(p,id)=>action(p,'progressTalk',id);
  const finish=(p,id)=>action(p,'finishTask',id);
  const state=p=>p.evaluate(async()=>await (await fetch('/api/state?history=all')).json());
  const create=async p=>{
    await p.locator('header [data-a=create]').click();
    await p.locator('dialog [name=description]:focus').waitFor();
    await p.locator('dialog [data-draft=manual]').click();
  };
  const submit=p=>p.locator('dialog .taskUpdate button[type=submit]').click();
  const done=p=>p.locator('dialog[open]').waitFor({state:'hidden'});
  const preview=async(p,name)=>{await p.locator('#toast').waitFor({state:'hidden'});await capture(p,name)};
  try{
    assert.equal(await phone.locator('.taskList .row').count(),11);
    await capture(phone,'home');
    await phone.evaluate(()=>scrollTo(0,720));
    assert((await phone.locator('header [data-a=create]').boundingBox()).y<80);
    await create(phone);
    await capture(phone,'new');
    const f=phone.locator('dialog form[data-action=create]');
    assert.equal(await f.locator('[name=owner]').inputValue(),'1');
    assert.equal(await f.locator('[name=needsReview]').isChecked(),false);
    await f.locator('.taskSettings > summary').click();
    const priority=f.locator('.taskSettings select[name=priority]');
    assert.equal(await f.locator('[name=risk]').count(),0);
    assert.equal(await priority.inputValue(),'2');
    assert.deepEqual(await priority.locator('option').allTextContents(),['紧急 · 影响大','常规 · 影响一般','较低 · 影响小']);
    await priority.selectOption('3');
    await capture(phone,'priority');
    await f.locator('[name=title]').fill('联系物流确认签收');
    await f.locator('.dateChoices button').last().click();
    await f.locator('.footer .primary').click();
    await phone.locator('dialog .taskDetail').waitFor();
    const created=(await state(phone)).tasks.find(t=>t.title==='联系物流确认签收');
    assert.equal(created.owner,1);assert.equal(created.due,today(2));
    assert.deepEqual([created.priority,created.risk],[3,'low']);
    assert.equal(created.brief,created.title);assert.equal(created.criteria,created.title);assert.equal(created.mode,'none');
    assert.equal(await phone.locator('.taskDetail').getByText(created.title,{exact:true}).count(),1);
    await close(phone);
    await create(phone);
    await f.locator('.findOwner').click();
    await f.locator('[type=search]').fill('仓储');
    await capture(phone,'owner');
    await f.locator('[data-owner="3"]').click();
    assert.equal(await f.locator('[name=owner]').inputValue(),'3');
    assert(await f.locator('[name=owner]').isHidden());
    assert.match(await f.locator('.publishSummary').innerText(),/周宁负责.*提交即完成/);
    await f.locator('.findOwner').click();
    await f.locator('.myself').click();
    assert.equal(await f.locator('[name=owner]').inputValue(),'1');
    await close(phone);
    await phone.evaluate(()=>scrollTo(0,0));
    assert.equal(await phone.locator('.taskList [data-task="2"] .due small').innerText(),'今天');
    await note(phone,2);
    assert.match(await phone.locator('dialog .quickMeta').innerText(),/今天 17:30 截止/);
    assert.equal(await phone.evaluate(()=>scrollY),0);
    await body(phone).fill('样品还有两箱待核对');
    await preview(phone,'note');
    await phone.locator('dialog [data-a=output]').click();
    assert.equal(await body(phone).inputValue(),'');
    await body(phone).fill('交付草稿');
    await close(phone);
    await note(phone,4);assert.equal(await body(phone).inputValue(),'');
    await body(phone).fill('第二项草稿');await close(phone);
    await phone.reload();
    await finish(phone,2);
    assert.equal(await body(phone).inputValue(),'交付草稿');
    await phone.locator('dialog [data-a=progress]').click();
    assert.equal(await body(phone).inputValue(),'样品还有两箱待核对');
    await close(phone);
    const blocked=phone.locator('.taskList .row').filter({has:phone.locator('.rowbody[data-id="3"]')});
    assert.equal(await blocked.locator('[data-a=finishTask]').count(),0);
    await blocked.getByText('查看前置任务').click();
    assert.match(await phone.locator('dialog h1').innerText(),/外箱尺寸/);
    await close(phone);
    await blocked.locator('.rowbody').click();
    await phone.locator('dialog [data-a=output]').click();
    assert(await phone.locator('dialog [type=submit]').isDisabled());
    await phone.locator('.resultHint [data-a=task]').click();
    await phone.locator('.taskDetail').waitFor();await close(phone);
    await finish(phone,11);
    await body(phone).fill('已确认数量');
    await submit(phone);
    assert.match(await phone.locator('.taskUpdate .error').innerText(),/约定的交付附件/);
    await close(phone);
    await note(phone,12);
    await body(phone).fill('核对完第一批 10 件');
    await submit(phone);await done(phone);
    await finish(phone,12);
    await phone.locator('dialog .reuseProgress').click();
    assert.equal(await body(phone).inputValue(),'核对完第一批 10 件');
    await capture(phone,'finish');
    await submit(phone);await done(phone);
    assert.equal((await state(phone)).tasks.find(t=>t.id===12).status,'done');
    await action(phone,'stat','dayDone');
    assert.equal(await phone.locator('#taskTabs [aria-pressed=true]').getAttribute('data-id'),'done');
    assert.equal(await phone.locator('#taskTabs button').count(),3);
    await phone.locator('.rowbody[data-id="12"]').waitFor();
    await phone.locator('header [data-a=menu]').click();
    await action(phone,'nav','home');
    await action(phone,'stat','reviewMe');
    assert.equal(await phone.locator('#taskTabs [aria-pressed=true]').getAttribute('data-id'),'review');
    assert.equal(await phone.locator('#taskTabs button').count(),3);
    assert.equal(await phone.locator('.taskList .rowbody').count(),1);
    await preview(phone,'review');
    await phone.locator('.rowbody[data-id="6"]').click();
    await phone.locator('dialog [data-a=accept]').click();
    await phone.locator('dialog .footer .primary').click();
    await phone.locator('dialog .tag.done').waitFor();
    await close(phone);
    await phone.locator('header [data-a=menu]').click();
    await action(phone,'nav','home');
    await phone.locator('[data-a=toggleFilters]').click();
    await phone.locator('#taskScope').selectOption('assigned');
    await phone.locator('[data-a=toggleFilters]').click();
    assert.equal(await phone.locator('#taskScope').inputValue(),'assigned');
    assert.equal(await phone.locator('[data-a=tab][aria-pressed=true]').getAttribute('data-id'),'doing');
    assert(await phone.locator('#taskScope').isHidden());
    await phone.locator('[data-a=toggleFilters]').click();
    await capture(phone,'filters');
    await phone.locator('[data-a=tab][data-id=review]').click();
    assert(await phone.locator('#taskScope').isHidden());
    assert.equal(await phone.locator('#taskTabs [aria-pressed=true]').getAttribute('data-id'),'review');
    assert.equal(await phone.locator('[data-a=tab][data-id=due],[data-a=myScope]').count(),0);
    await phone.locator('[data-a=resetList]').click();
    assert.equal(await phone.locator('#taskScope').inputValue(),'owned');
    assert.equal(await phone.locator('#taskTabs [aria-pressed=true]').getAttribute('data-id'),'doing');
    await phone.locator('[data-a=toggleFilters]').click();
    await phone.locator('#taskScope').selectOption('assigned');
    await phone.locator('[data-a=toggleFilters]').click();
    await capture(phone,'list');
    await action(phone,'useResult',3);
    assert.equal(await phone.locator('dialog select[name=destination]').inputValue(),'3');
    await phone.locator('dialog .footer .primary').click();
    await phone.locator('dialog .goodbox').filter({hasText:'外箱尺寸'}).waitFor();
    await close(phone);
    await phone.locator('[data-a=finishTask][data-id="3"]').waitFor();
    for(const width of [320,360,390,430]){
      await phone.setViewportSize({width,height:780});await capture(phone,'list-'+width);
      await create(phone);await capture(phone,'new-'+width);await close(phone);
    }
    await go(pc,'doing');
    await pc.locator('.taskTable').waitFor();
    await capture(pc,'desktop');
    await note(pc,2);await body(pc).fill('电脑记录初稿');
    await capture(pc,'desktop-note');
    await note(pc,4);assert.equal(await body(pc).inputValue(),'');
    await note(pc,2);assert.equal(await body(pc).inputValue(),'电脑记录初稿');
    await pc.keyboard.press('Escape');
    await pc.locator('#taskSearch').fill('确认');
    await note(pc,2);
    await body(pc).dispatchEvent('keydown',{key:'Enter',ctrlKey:true,isComposing:true});
    assert(await body(pc).isVisible());
    await pc.keyboard.press('Control+Enter');await done(pc);
    assert.equal(await pc.locator('#taskSearch').inputValue(),'确认');
    assert.equal((await state(pc)).events.filter(e=>e.body==='电脑记录初稿').length,1);
    await pc.locator('#taskSearch').fill('');
    await note(pc,2);assert.equal(await body(pc).inputValue(),'');
    for(const width of [881,1024,1200,1366,1440]){
      await pc.setViewportSize({width,height:800});await capture(pc,'desktop-'+width);
    }
    await close(pc);
    await pc.locator('.taskScroll').evaluate(el=>el.scrollTop=200);
    await note(pc,14);
    const position=await pc.locator('.taskScroll').evaluate(el=>el.scrollTop);
    await body(pc).fill('第二批已清点');await submit(pc);await done(pc);
    assert((await pc.locator('.taskScroll').evaluate(el=>el.scrollTop))>0);
    assert(position>0);
    await finish(pc,2);
    await body(pc).fill('应发十箱，实发十箱');
    await submit(pc);await done(pc);
    assert.equal((await state(pc)).tasks.find(t=>t.id===2).status,'review');
    // Every current assignment is manageable, including those created by another person.
    for(const p of [pc,phone]){
      await go(p,'doing');
      const remove=p.locator('[data-a=deleteTask][data-id="'+created.id+'"]');
      await remove.waitFor();
      const owned=(await state(p)).tasks.filter(t=>t.owner===1&&t.status==='doing').map(t=>t.id);
      for(const key of ['edit','deleteTask']){
        assert.deepEqual(await p.locator('[data-a='+key+']').evaluateAll(list=>list.map(b=>+b.dataset.id)),owned);
      }
      assert.equal(await p.locator('[data-a=restoreTask],[data-id=discarded]').count(),0);
      await remove.evaluate(b=>b.scrollIntoView({block:'center'}));
      await capture(p,p===pc?'own-desktop':'own-phone');
      await remove.click();
      assert.match(await p.locator('form[data-action=delete]').innerText(),/所有人.*管理员.*恢复/);
      assert(await p.locator('dialog .footer .outline').evaluate(b=>b===document.activeElement));
      if(p===pc){
        await p.locator('dialog .footer .outline').click();
        assert(await remove.isVisible());
      }else{
        await capture(phone,'own-confirm');
        await p.locator('dialog .footer .primary').click();
        await remove.waitFor({state:'hidden'});
        await p.locator('#toast').filter({hasText:'已移入「已废弃」'}).waitFor();
        assert.equal(await p.locator('#taskScope').inputValue(),'assigned');
        assert(!(await state(p)).tasks.some(t=>t.id===created.id));
      }
    }
    await create(pc);
    await pc.locator('dialog [name=title]').fill('整理本周物流记录');
    await pc.locator('dialog .footer .primary').click();
    await pc.locator('dialog .taskDetail').waitFor();await close(pc);
    await pc.locator('#taskSearch').fill('本周物流记录');
    await pc.locator('.taskActions [data-a=deleteTask]').click();
    await pc.locator('dialog .footer .primary').click();
    await pc.locator('.taskPanel .empty').waitFor();
    assert.equal(await pc.locator('#taskSearch').inputValue(),'本周物流记录');
    assert(!(await state(pc)).tasks.some(t=>t.title==='整理本周物流记录'));
    await go(pc,'today');await create(pc);
    await capture(pc,'desktop-new');await close(pc);
    await note(pc,4);await body(pc).fill('仅供本人查看的草稿');await close(pc);
    await pc.locator('header [data-a=demoRoles]').click();
    await pc.locator('dialog [data-id=chen]').click();
    await pc.locator('.welcome').filter({hasText:'陈川'}).waitFor();
    assert(!await pc.evaluate(()=>JSON.stringify(sessionStorage).includes('仅供本人查看的草稿')));
    await pc.locator('nav [data-id=tasks]').click();
    const parent=pc.locator('tr[data-task="1"]');
    assert.equal(await parent.locator('[data-a=finishTask]').count(),0);
    assert(await parent.getByText('查看子任务').isVisible());
    await pc.locator('tr[data-task="1"] .taskSubject').click();
    await pc.locator('dialog .taskDetail').waitFor();
    for(const width of [881,1024,1366]){
      await pc.setViewportSize({width,height:800});await capture(pc,'manager-'+width);
    }
    assert.deepEqual(errors,[]);
  }catch(e){
    console.error(errors);
    if(process.env.STATION_PREVIEW_DIR)for(const [p,name] of [[phone,'phone'],[pc,'pc']])await p.screenshot({path:join(process.env.STATION_PREVIEW_DIR,'quick-failed-'+name+'.png')});
    throw e;
  }
});
