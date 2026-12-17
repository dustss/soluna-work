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

test('PC 管理员在全部任务中连续操作，员工和窄屏沿用原列表',async t=>{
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
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    await page.screenshot({path:join(process.env.STATION_PREVIEW_DIR,name+'.png'),animations:'disabled'});
  };
  const nav='nav [data-id=tasks]',search=loc('#taskSearch'),dialog=loc('dialog[open]');
  const row=id=>loc('tr[data-task="'+id+'"]');
  const action=(id,name)=>row(id).getByRole('button',{name,exact:true}).click();
  const waitClose=()=>dialog.waitFor({state:'hidden'});
  async function checkNewForm(){
    assert.equal(await dialog.getByLabel('交付物与验收标准').count(),1);
    assert.equal(await dialog.getByLabel('指定验收人').count(),1);
    assert.equal(await dialog.locator('input[type=datetime-local]').count(),0);
    assert.equal(await dialog.locator('input[type=date]').getAttribute('name'),'due');
    assert.equal(await dialog.locator('[name=deliverable],[name=criteria],[name=mode],[name=reviewDue],[name=grant]').count(),0);
    assert.doesNotMatch(await dialog.textContent(),/验收方式|约定验收时间|最晚通过验收|19:00|提交截止时间/);
  }
  const submit=async()=>{await click('dialog .footer .primary');await waitClose()};
  const getState=async()=>page.evaluate(async()=>await (await fetch('/api/state?history=all')).json());
  const api=async body=>page.evaluate(async data=>{
    const r=await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json','X-Soluna':'1'},body:JSON.stringify(data)});
    return r.status;
  },body);
  try{
    await page.goto(origin);
    await click('[data-a=demo][data-id=chen]');
    await click(nav);
    await row(1).waitFor();
    assert.equal(await loc('tbody tr').count(),10);
    await screen('tasks-desktop');
    for(const width of [881,1024,1100,1280,1440]){
      await page.setViewportSize({width,height:width===1440?900:768});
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
    await action(2,'查看');
    await loc('dialog.drawer').waitFor();
    await page.keyboard.press('Escape');
    await waitClose();
    await search.fill('');
    await click('header [data-a=create]');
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
    await loc('dialog [name=title]').fill('核对海外样品出库清单');
    await loc('dialog [name=brief]').fill('确认每种颜色的可发数量');
    await checkNewForm();
    const requirements='出库清单\n数量和型号一致';
    await loc('dialog [name=requirements]').fill(requirements);
    const reviewer=loc('dialog [name=reviewer]');
    assert.equal(await reviewer.locator('[value="2"]').count(),0);
    await loc('dialog [name=owner]').selectOption('1');
    assert.equal(await reviewer.inputValue(),'2');
    assert.equal(await reviewer.locator('[value="1"]').count(),0);
    await reviewer.selectOption('3');
    await loc('dialog [name=owner]').selectOption('4');
    assert.equal(await reviewer.inputValue(),'3');
    await loc('dialog [name=owner]').selectOption('3');
    assert.equal(await reviewer.inputValue(),'2');
    await loc('dialog [name=owner]').selectOption('1');
    await reviewer.selectOption('4');
    await screen('tasks-create');
    await loc('dialog [name=files]').setInputFiles({name:'check.txt',mimeType:'text/plain',buffer:Buffer.from('example')});
    await submit();
    await row(11).waitFor();
    const saved=await getState();
    const created=saved.tasks.find(t=>t.id===11);
    assert.equal(created.deliverable,requirements);
    assert.equal(created.criteria,requirements);
    assert.equal(created.reviewer,4);
    assert.equal(created.reviewDue,null);
    await action(11,'查看');
    await dialog.getByRole('heading',{name:'交付物与验收标准'}).waitFor();
    assert.equal(await dialog.locator('.bodytext').filter({hasText:'数量和型号一致'}).count(),1);
    await page.keyboard.press('Escape');
    await waitClose();
    const file=saved.files.find(f=>f.filename==='check.txt');
    assert.equal(created.due,chosen);
    assert.equal(await row(11).locator('td.taskDeadline').getAttribute('title'),chosen);
    assert.doesNotMatch(await row(11).locator('td.taskDeadline').innerText(),/\d\d:\d\d/);
    await action(1,'查看');
    await click('dialog [data-a=extension]');
    const proposed=loc('dialog input[name=proposed]'),current=saved.tasks.find(t=>t.id===1).due;
    assert.equal(await proposed.getAttribute('type'),'date');
    assert.equal(await proposed.getAttribute('min'),deadlines.next(current));
    await proposed.fill(current);
    assert.equal(await proposed.inputValue(),deadlines.next(current));
    await page.keyboard.press('Escape');
    await waitClose();
    const download=()=>page.evaluate(async id=>(await fetch('/files/'+id)).status,file.id);
    assert.equal(await download(),200);
    await loc('#person').selectOption('1');
    await click('#taskTabs [data-id=todo]');
    await search.fill('出库清单');
    await action(11,'编辑');
    assert.equal(await loc('dialog [name=requirements]').inputValue(),requirements);
    assert.equal(await reviewer.inputValue(),'4');
    assert.equal(await loc('dialog [name=title]').inputValue(),'核对海外样品出库清单');
    await loc('dialog [name=title]').fill('核对本周出库清单');
    await loc('dialog [name=priority]').selectOption('1');
    await submit();
    await row(11).getByText('核对本周出库清单',{exact:true}).waitFor();
    assert.equal(await loc('#person').inputValue(),'1');
    assert.equal(await loc('#taskTabs .current').getAttribute('data-id'),'todo');
    assert.equal(await search.inputValue(),'出库清单');
    assert.equal(await dialog.count(),0);
    await action(11,'删除');
    await click('dialog .footer .outline');
    assert.equal(await row(11).count(),1);
    await action(11,'删除');
    await screen('tasks-delete');
    await submit();
    await row(11).waitFor({state:'hidden'});
    assert.equal((await getState()).trash[0].id,11);
    assert.equal(await download(),404);
    await click('[data-a=trash]');
    await loc('#trashSearch').fill('#11');
    await screen('tasks-trash');
    await click('dialog [data-a=restoreTask]');
    await row(11).waitFor();
    assert.equal(await download(),200);
    await search.fill('');
    await loc('#person').selectOption('0');
    await click('#taskTabs [data-id=all]');
    for(const id of [6,8]){
      const before=(await getState()).tasks.find(t=>t.id===id);
      await action(id,'编辑');
      await loc('form[data-action=editBasics]').waitFor();
      assert.equal(await loc('dialog [name=criteria], dialog [name=reviewer], dialog [name=owner]').count(),0);
      await loc('dialog [name=title]').fill('复核'+before.title);
      await loc('dialog [name=priority]').selectOption('3');
      if(id===8)await screen('tasks-edit');
      await submit();
      await row(id).getByText('复核'+before.title,{exact:true}).waitFor();
      const after=(await getState()).tasks.find(t=>t.id===id);
      for(const k of ['status','submitted','finished','criteria','owner','reviewer','due','deliverable'])assert.equal(after[k],before[k],k);
    }
    await action(8,'删除');
    await dialog.getByText(/已采用这里的成果/).waitFor();
    await screen('tasks-delete-related');
    await submit();
    await row(8).waitFor({state:'hidden'});
    await action(3,'查看');
    await loc('dialog.drawer').waitFor();
    await page.keyboard.press('Escape');
    await click('[data-a=toggleView]');
    await loc('.viewToggle.asStaff').waitFor();
    await click(nav);
    await loc('.rowbody').first().waitFor();
    assert.equal(await loc('.taskTable,[data-a=trash],[data-a=deleteTask]').count(),0);
    assert(!('trash' in await getState()));
    assert.equal(await api({action:'restore',task:8,version:3}),403);
    assert.equal(await api({action:'delete',task:11,version:4,confirmed:true}),403);
    await click('[data-a=toggleView]');
    await loc('.viewToggle.outline').waitFor();
    await click(nav);
    await row(11).waitFor();
    await page.setViewportSize({width:390,height:844});
    await loc('.rowbody').first().waitFor();
    assert.equal(await loc('.taskTable,[data-a=trash]').count(),0);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await screen('tasks-phone');
    await click('header [data-a=create]');
    await loc('#manualDraft').click();
    await checkNewForm();
    assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
    assert(await reviewer.evaluate(el=>el.getBoundingClientRect().bottom<=document.querySelector('dialog .footer').getBoundingClientRect().top));
    await screen('tasks-create-phone');
    await page.keyboard.press('Escape');
    await waitClose();
    // Render a previously generated proposal without contacting a model.
    await page.evaluate(()=>newTask(null,null,{id:1,revision:1,turns:[{
      input:{text:'明天交付清单',answers:[]},proposal:{questions:[],items:[{
        title:'盘点库存',brief:'给销售核对',owner:1,reviewer:2,priority:2,due:'2099-01-01T12:00',
        deliverable:'提交库存表',criteria:'提交库存表\n列明差额',warnings:[],inputs:[],helpers:[]
      }]}
    }]}));
    await checkNewForm();
    assert.equal(await dialog.getByLabel('交付物与验收标准').inputValue(),'提交库存表\n列明差额');
    await dialog.getByLabel('交付物与验收标准').fill('新版库存表');
    await dialog.locator('.draftCard > summary').click();
    await dialog.locator('.digestOutput').filter({hasText:'新版库存表'}).waitFor();
    await page.keyboard.press('Escape');
    await waitClose();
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
    await row(12).waitFor();
    assert.equal(await loc('tbody tr').count(),82);
    await search.fill('#12');
    assert.equal(await loc('tbody tr').count(),1);
    await search.fill('历史核对记录');
    await click('#taskTabs [data-id=done]');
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
    await click('header [data-a=create]');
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
    await click('header [data-a=create]');
    await loc('dialog [name=words]').fill('复核数量');
    await click('dialog .draftGo');
    await click('#reviewTasks');
    assert.equal(await due.getAttribute('type'),'date');
    assert.equal(await due.inputValue(),'2028-01-01');
    assert.doesNotMatch(await loc('.cardDigest').innerText(),/\d\d:\d\d/);
    await due.fill('2028-01-03');
    assert.match(await loc('.cardDigest').innerText(),/01-03/);
    assert.deepEqual(errors,[]);
  }catch(e){
    await screen('tasks-failure');
    console.error('Browser errors',errors,'Form errors',await loc('dialog .error').allTextContents());
    throw e;
  }
});
