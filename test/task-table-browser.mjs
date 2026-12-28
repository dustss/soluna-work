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
import {openStore} from '../db.mjs';
import deadlines from '../web/deadlines.js';

test('全员共享桌面表格，管理员在全部任务中连续操作，窄屏自动转为列表',async t=>{
  const {chromium}=createRequire(import.meta.url)(process.env.STATION_TEST_PLAYWRIGHT||'playwright');
  const dir=mkdtempSync(join(tmpdir(),'station-table-'));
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
  const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',timezoneId:'America/Los_Angeles',serviceWorkers:'block'});
  await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const loc=s=>page.locator(s),click=s=>loc(s).click();
  const screen=async name=>{
    if(!process.env.STATION_PREVIEW_DIR)return;
    if(name.startsWith('tasks-discarded'))await loc('#toast').waitFor({state:'hidden'});
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    await page.screenshot({path:join(process.env.STATION_PREVIEW_DIR,name+'.png'),animations:'disabled'});
  };
  const nav='nav [data-id=tasks]',search=loc('#taskSearch'),dialog=loc('dialog[open]');
  const row=id=>loc('tr[data-task="'+id+'"]');
  const selectStage=key=>click('#taskTabs [data-id="'+key+'"]');
  const checkStages=async(current,manager=true)=>{
    const buttons=loc('[aria-label="任务状态"] [data-a=tab]');
    const labels=await buttons.evaluateAll(els=>els.map(b=>[b.dataset.id,b.firstChild.textContent]));
    assert.deepEqual(labels,[['doing','进行中'],['review','待验收'],['done','已完成'],['discarded','已废弃']].slice(0,manager?4:3));
    assert.equal(await loc('#taskTabs [aria-pressed=true]').getAttribute('data-id'),current);
    assert.equal(await loc('[data-a=myScope],[data-a=trash]').count(),0);
    assert(await buttons.evaluateAll(els=>els.every(b=>b.offsetWidth&&b.offsetTop===els[0].offsetTop)));
  };
  const action=(id,name)=>row(id).getByRole('button',{name,exact:true}).click();
  const waitClose=()=>dialog.waitFor({state:'hidden'});
  const submit=async()=>{await click('dialog .footer .primary');await waitClose()};
  const getState=async()=>page.evaluate(async()=>await (await fetch('/api/state?history=all')).json());
  const api=async body=>page.evaluate(async data=>{
    const r=await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json','X-Soluna':'1'},body:JSON.stringify(data)});
    return r.status;
  },body);
  try{
    await page.goto(origin);
    await click('[data-a=demo][data-id=chen]');
    await loc('.tripStats').waitFor();
    assert.deepEqual(await loc('.tripStats button').evaluateAll(list=>list.map(b=>b.dataset.id)),['doing','reviewMe','dayDone']);
    await click(nav);
    await row(1).waitFor();
    await checkStages('doing');
    assert.equal(await loc('tbody tr').count(),7);
    assert.deepEqual(await loc('#taskTabs small').allTextContents(),['7','2','1','0']);
    for(const [stage,count] of [['review',2],['done',1],['doing',7]]){
      await selectStage(stage);
      await checkStages(stage);
      assert.equal(await loc('tbody tr').count(),count);
      assert.equal(await loc('tbody .tag.'+stage).count(),count);
    }
    await screen('tasks-desktop');
    // Only the badge changes at the Beijing cutoff. The task stays in its original tab.
    const sample=await getState();
    const sampleTask=id=>sample.tasks.find(t=>t.id===id);
    sampleTask(1).due='2026-12-24';
    sampleTask(2).due='2026-12-28';
    sampleTask(3).due='2027-01-10T08:30';
    const submitted=sample.tasks.find(t=>t.status==='review');
    submitted.due='2026-12-23';
    submitted.reviewDue='2026-12-26T11:00';
    const fixture=route=>route.fulfill({json:sample});
    await page.route('**/api/state?*',fixture);
    for(const [time,badge] of [['18:59:59','进行中'],['19:00:00','已逾期']]){
      sample.now='2026-12-28T'+time;
      await page.reload();
      await row(1).waitFor();
      await checkStages('doing');
      for(const [id,day,label] of [[1,'12-24','已逾期'],[2,'今天',badge],[3,'2027-01-10','进行中']]){
        assert.equal(await row(id).locator('td.taskDeadline').innerText(),day);
        assert.equal(await row(id).locator('td.taskStatus .tag').innerText(),label);
      }
      assert.equal(await loc('td.taskDeadline.urgent').count(),0);
    }
    await row(1).locator('.taskSubject').click();
    assert.equal(await loc('dialog .dialogtop .tag').innerText(),'已逾期');
    assert.equal(await loc('dialog .facts div:last-child b').innerText(),'12-24');
    await page.keyboard.press('Escape');
    await waitClose();
    await selectStage('review');
    assert.equal(await row(submitted.id).locator('td.taskDeadline').innerText(),'12-23');
    assert.equal(await row(submitted.id).locator('td.taskStatus .tag').innerText(),'验收逾期');
    await selectStage('done');
    assert.equal(await loc('td.taskStatus .tag').innerText(),'已完成');
    assert.doesNotMatch(await loc('td.taskDeadline').innerText(),/逾期|完成|:/);
    await selectStage('doing');
    await page.setViewportSize({width:390,height:844});
    const phoneDue=loc('.taskList .row[data-task="1"] .due');
    assert.equal(await phoneDue.locator('.tag').innerText(),'已逾期');
    assert.equal(await phoneDue.locator('small').innerText(),'12-24');
    await page.unroute('**/api/state?*',fixture);
    await page.setViewportSize({width:1440,height:900});
    await page.reload();
    await row(1).waitFor();
    await action(9,'编辑');
    const priority=loc('dialog [name=priority]'),grant=loc('dialog [name=grant]');
    assert.equal(await loc('dialog [name=risk]').count(),0);
    assert.equal(await priority.inputValue(),'3');
    await grant.check();
    await priority.selectOption('1');
    assert(await loc('#grantWarning').isVisible());
    assert(await grant.isHidden()&&!await grant.isChecked());
    assert(await priority.evaluate(el=>!el.validity.valid));
    await priority.selectOption('3');
    assert(await grant.isVisible()&&!await grant.isChecked());
    assert(await priority.evaluate(el=>el.validity.valid));
    await page.keyboard.press('Escape');
    await waitClose();
    for(const width of [320,375,390]){
      await page.setViewportSize({width,height:844});
      await loc('.taskList').waitFor();
      await checkStages('doing');
      assert(await loc('#taskTabs').evaluate(el=>el.scrollWidth<=el.clientWidth));
      if(width===390)await screen('tasks-phone');
    }
    for(const width of [881,1024,1100,1280,1440]){
      await page.setViewportSize({width,height:width===1440?900:768});
      await loc('.taskScroll').waitFor();
      const overflow=await page.evaluate(()=>{
        const panel=document.querySelector('.taskScroll');
        return [document.documentElement.scrollWidth>innerWidth,panel.scrollWidth>panel.clientWidth,
          ...Array.from(document.querySelectorAll('.taskActions .btn')).map(b=>b.scrollWidth>b.clientWidth)];
      });
      assert(!overflow.some(Boolean),'桌面列表横向溢出 '+width);
      if(width===881||width===1280)await screen('tasks-'+width);
    }
    await page.keyboard.press('/');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'taskSearch');
    await search.fill('另一名同事');
    assert.equal(await loc('tbody tr').count(),0);
    await search.fill('仓库已完成');
    assert.equal(await loc('tbody tr').count(),1);
    await search.fill('#2');
    await row(2).locator('.taskSubject').click();
    await loc('dialog.drawer').waitFor();
    await page.keyboard.press('Escape');
    await waitClose();
    await search.fill('');
    await click('header [data-a=create]');
    await loc('.draftFlow [name=description]:focus').waitFor();
    await click('dialog [data-draft=manual]');
    await loc('form[data-action=create]').waitFor();
    const due=loc('dialog input[name=due]');
    const first=deadlines.earliest((await getState()).now);
    const chosen=deadlines.next(first);
    assert.equal(await due.getAttribute('type'),'date');
    assert.equal(await due.getAttribute('min'),first);
    assert.equal(await due.inputValue(),first);
    await due.focus();
    await page.keyboard.type('2096');
    await due.blur();
    assert.equal(await due.inputValue(),'2096'+first.slice(4));
    await due.focus();
    await page.keyboard.type('2000');
    await due.blur();
    assert.equal(await due.inputValue(),'2096'+first.slice(4));
    await due.fill(chosen);
    await due.fill('2000-01-01');
    assert.equal(await due.inputValue(),chosen);
    assert.equal(await loc('dialog [name=reviewDue],dialog [name=criteria],dialog [name=deliverable]').count(),0);
    await loc('dialog [name=title]').fill('核对海外样品出库清单');
    await click('dialog .extraTerms summary');
    await loc('dialog [name=brief]').fill('确认每种颜色的可发数量');
    const requirements='出库清单\n数量和型号一致';
    await loc('dialog [name=requirements]').fill(requirements);
    const toggle=loc('dialog [name=needsReview]'),reviewer=loc('dialog [name=reviewer]');
    assert(!(await toggle.isChecked()));
    assert(await reviewer.isDisabled());
    await loc('dialog .findOwner').click();
    await loc('dialog [data-owner="1"]').click();
    await toggle.check();
    assert(await reviewer.locator('option[value="1"]').evaluate(el=>el.disabled));
    await reviewer.selectOption('4');
    await screen('tasks-create');
    await loc('dialog [name=files]').setInputFiles({name:'check.txt',mimeType:'text/plain',buffer:Buffer.from('example')});
    await submit();
    await row(11).waitFor();
    const saved=await getState();
    const file=saved.files.find(f=>f.filename==='check.txt');
    const created=saved.tasks.find(t=>t.id===11);
    assert.deepEqual([created.priority,created.risk],[2,'normal']);
    assert.equal(created.due,chosen);
    assert.equal(created.deliverable,requirements);
    assert.equal(created.criteria,requirements);
    assert.equal(created.reviewer,4);
    assert.equal(created.reviewDue,null);
    assert.equal(await row(11).locator('td.taskDeadline').getAttribute('title'),chosen);
    assert.doesNotMatch(await row(11).locator('td.taskDeadline').innerText(),/:/);
    await row(1).locator('.taskSubject').click();
    assert.equal(await loc('dialog [data-a=extension],dialog [name=proposed]').count(),0);
    await loc('dialog form[data-action=progress]').waitFor();
    await click('dialog [data-a=output]');
    assert.ok(await loc('dialog .taskUpdate [type=submit]').isDisabled());
    assert.match(await loc('dialog .resultHint').innerText(),/待完成/);
    await page.keyboard.press('Escape');
    await waitClose();
    const download=()=>page.evaluate(async id=>(await fetch('/files/'+id)).status,file.id);
    assert.equal(await download(),200);
    await loc('#person').selectOption('1');
    await click('#taskTabs [data-id=doing]');
    await search.fill('出库清单');
    await action(11,'编辑');
    assert.equal(await loc('dialog [name=requirements]').inputValue(),requirements);
    assert.equal(await reviewer.inputValue(),'4');
    assert.equal(await loc('dialog [name=title]').inputValue(),'核对海外样品出库清单');
    await loc('dialog [name=title]').fill('核对本周出库清单');
    await loc('dialog [name=priority]').selectOption('1');
    await submit();
    await row(11).getByText('核对本周出库清单',{exact:true}).waitFor();
    assert.equal((await getState()).tasks.find(t=>t.id===11).risk,'high');
    assert.equal(await loc('#person').inputValue(),'1');
    assert.equal(await loc('#taskTabs .current').getAttribute('data-id'),'doing');
    assert.equal(await search.inputValue(),'出库清单');
    assert.equal(await dialog.count(),0);
    await action(11,'删除');
    await click('dialog .footer .outline');
    assert.equal(await row(11).count(),1);
    await action(11,'删除');
    await screen('tasks-delete');
    await submit();
    await row(11).waitFor({state:'hidden'});
    const discarded=(await getState()).trash[0];
    assert.equal(discarded.id,11);
    assert.equal(discarded.status,'discarded');
    assert.equal(discarded.previousStatus,'doing');
    assert.equal(await download(),404);
    await click('#taskTabs [data-id=discarded]');
    assert.equal(await loc('.discardedRow .tag').innerText(),'已废弃');
    await search.fill('#12');
    assert.equal(await loc('.discardedRow').count(),0);
    await search.fill('#11');
    await screen('tasks-discarded');
    await click('.discardedRow [data-a=restoreTask]');
    await loc('.discardedRow').waitFor({state:'hidden'});
    await click('#taskTabs [data-id=doing]');
    await row(11).waitFor();
    assert.equal(await download(),200);
    await search.fill('');
    await loc('#person').selectOption('0');
    for(const id of [6,8]){
      const before=(await getState()).tasks.find(t=>t.id===id);
      await selectStage(before.status);
      await action(id,'编辑');
      await loc('form[data-action=editBasics]').waitFor();
      assert.equal(await loc('dialog [name=criteria], dialog [name=reviewer], dialog [name=owner]').count(),0);
      await loc('dialog [name=title]').fill('复核'+before.title);
      await loc('dialog [name=priority]').selectOption('3');
      if(id===8)await screen('tasks-edit');
      await submit();
      await row(id).getByText('复核'+before.title,{exact:true}).waitFor();
      const after=(await getState()).tasks.find(t=>t.id===id);
      assert.deepEqual([after.priority,after.risk],[3,'low']);
      for(const k of ['status','submitted','finished','criteria','owner','reviewer','due','deliverable'])assert.equal(after[k],before[k],k);
    }
    await action(8,'删除');
    await dialog.getByText(/已采用这里的成果/).waitFor();
    await screen('tasks-delete-related');
    await submit();
    await row(8).waitFor({state:'hidden'});
    await selectStage('doing');
    await row(3).locator('.taskSubject').click();
    await loc('dialog.drawer').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await loc('[data-a=toggleView]').count(),0);
    await click('[data-a=demoRoles]');
    await click('dialog [data-id=lin]');
    await loc('aside .profile').filter({hasText:'林晓'}).waitFor();
    await click(nav);
    await loc('.taskTable').waitFor();
    await checkStages('doing',false);
    assert.equal(await loc('[data-id=discarded],[data-a=restoreTask],#person').count(),0);
    const assigned=(await getState()).tasks.filter(t=>t.owner===1&&t.status==='doing').map(t=>t.id);
    for(const key of ['edit','deleteTask']){
      assert.deepEqual(await loc('.taskActions [data-a='+key+']').evaluateAll(list=>list.map(b=>+b.dataset.id)),assigned);
    }
    assert(!('trash' in await getState()));
    assert.equal(await api({action:'restore',task:8,version:3}),403);
    assert.equal(await api({action:'delete',task:1,version:4,confirmed:true}),403);
    await click('[data-a=demoRoles]');
    await click('dialog [data-id=chen]');
    await loc('aside .profile').filter({hasText:'陈川'}).waitFor();
    await click(nav);
    await row(11).waitFor();
    await page.setViewportSize({width:390,height:844});
    await loc('.rowbody').first().waitFor();
    await checkStages('doing');
    assert.equal(await loc('.taskTable,[data-a=trash]').count(),0);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await selectStage('review');
    await checkStages('review');
    assert.equal(await loc('.taskList .row .tag.review').count(),2);
    await selectStage('done');
    await checkStages('done');
    assert.equal(await loc('.taskList .rowbody').count(),0);
    await selectStage('discarded');
    await checkStages('discarded');
    assert.match(await loc('.discardedRow').innerText(),/废弃前为已完成/);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await screen('tasks-discarded-phone');
    // Simulate more than the recent-history limit without bypassing the UI for any edit.
    const store=openStore(dir,true);
    try{
      store.tx(()=>{
        for(let n=0;n<72;n++){
          const date='2020-02-01T09:00:00';
          const {id}=store.createTask({title:'历史核对记录 '+n,brief:'复核样品',criteria:'已核实',owner:1,reviewer:2,
            priority:2,due:'2020-02-01T09:00'},2,date);
          store.run("UPDATE tasks SET status='done',finished=?,updated=? WHERE id=?",date,'2020-02-01T10:'+String(n%60).padStart(2,'0')+':00',id);
        }
      });
    }finally{store.db.close()}
    await page.setViewportSize({width:1366,height:768});
    await page.reload();
    await click(nav);
    await checkStages('doing');
    await selectStage('done');
    await row(12).waitFor();
    assert.equal(await loc('tbody tr').count(),72);
    await search.fill('#12');
    assert.equal(await loc('tbody tr').count(),1);
    await search.fill('历史核对记录');
    assert.equal(await loc('tbody tr').count(),72);
    await action(75,'编辑');
    const pos=()=>loc('.taskScroll').evaluate(el=>el.scrollTop);
    const oldPos=await pos();
    assert(oldPos>0);
    await loc('dialog [name=brief]').fill('复核样品颜色');
    await submit();
    await row(75).getByText(/复核样品颜色/).waitFor();
    assert(Math.abs(await pos()-oldPos)<2);
    assert.equal(await search.inputValue(),'历史核对记录');
    await action(75,'删除');
    assert.equal(await api({action:'editBasics',task:75,version:2,title:'同事补充了信息',brief:'保留这次编辑',priority:3}),200);
    await click('dialog .footer .primary');
    await dialog.getByText(/任务已更新/).waitFor();
    assert.equal((await getState()).tasks.find(t=>t.id===75).title,'同事补充了信息');
    await click('dialog .footer .outline');
    await search.fill('#75');
    await row(75).getByText('同事补充了信息',{exact:true}).waitFor();
    // Hold a mobile form open across the Beijing cutoff, including New Year.
    await page.setViewportSize({width:390,height:844});
    await page.clock.install();
    await page.route('**/api/state?*',async route=>{
      const response=await route.fetch(),state=await response.json();
      await route.fulfill({response,json:{...state,now:'2027-12-31T18:59:40'}});
    });
    await page.reload();
    await click('header [data-a=menu]');
    await click('aside [data-a=nav][data-id=home]');
    await click('#homeTalk [data-a=talkCreate]');
    await click('#manualDraft');
    assert.equal(await due.inputValue(),'2027-12-31');
    await page.clock.fastForward(21000);
    assert.equal(await due.getAttribute('min'),'2028-01-01');
    assert.equal(await due.inputValue(),'2028-01-01');
    await due.fill('2027-12-31');
    assert.equal(await due.inputValue(),'2028-01-01');
    await page.keyboard.press('Escape');
    // A saved draft can contain an expired timestamp from the previous version.
    await page.route('**/api/draft',route=>route.fulfill({json:{
      scope:'create',questions:[],dialogue:{id:'demo',revision:1},items:[{
        title:'复核数量',brief:'清点',owner:1,reviewer:2,due:'2027-12-31T22:00',
        deliverable:'清单',criteria:'逐项核对',helpers:[],inputs:[],warnings:[]
      }]
    }}));
    await click('#homeTalk [data-a=talkCreate]');
    assert.equal(await dialog.count(),0);
    await loc('#homeTalk [name=words]').fill('复核数量');
    await click('#homeTalk .draftGo');
    await click('#reviewTasks');
    assert.equal(await due.getAttribute('type'),'date');
    assert.equal(await due.inputValue(),'2028-01-01');
    assert.match(await loc('.cardDigest').innerText(),/明天 截止/);
    await due.fill('2028-01-03');
    assert.match(await loc('.cardDigest').innerText(),/01-03/);
    assert.deepEqual(errors,[]);
  }catch(e){
    await screen('tasks-failure');
    console.error('Browser errors',errors,'Form errors',await loc('dialog .error').allTextContents());
    throw e;
  }
});
