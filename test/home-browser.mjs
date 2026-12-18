// Only the model response is simulated. Login, routing, proposals, task writes,
// and history go through the real server and a temporary DB.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';

async function model(url,options){
  if(url!=='https://api.deepseek.com/chat/completions')throw Error('Unexpected outbound request');
  const {text,context,now,history}=JSON.parse(JSON.parse(options.body).messages[1].content);
  let answer;
  if(text==='重试输入')return new Response('',{status:503});
  if(context?.kind==='route'){
    answer=text.includes('总结今天')?{intent:'daily'}:text.includes('新建任务')?{intent:'create'}:
      {intent:'task',subject:text.startsWith('样品')?'样品':''};
  }else if(!context){
    const tomorrow=new Date(Date.parse(now.slice(0,10)+'T00:00Z')+86400000).toISOString().slice(0,10);
    answer={tasks:[{title:'整理寄样清单',owner:'我',reviewer:'陈川',due:tomorrow,
      brief:'确认明天的寄样安排',deliverable:'寄样清单',criteria:['标明型号、数量']}],questions:[]};
  }else if(context.kind==='daily'){
    answer={action:'report',body:'明天跟进剩余两箱的复核。'};
  }else{
    answer={action:'progress',body:text.replace(/^#\d+\s*/,'')||history.at(-1)?.text,certain:!text.includes('延期')};
  }
  return Response.json({choices:[{message:{content:JSON.stringify(answer)}}]});
}

test('我的驿站从唯一入口建任务，更新进展，保留输入并隔离身份',async t=>{
  const {chromium}=createRequire(import.meta.url)(process.env.STATION_TEST_PLAYWRIGHT||'playwright');
  const dir=mkdtempSync(join(tmpdir(),'station-home-'));
  const key=join(dir,'fixture');
  writeFileSync(key,'sk-local-browser-fixture');
  const probe=createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port=probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const origin='http://127.0.0.1:'+port;
  const app=spawn(process.execPath,['--disable-warning=ExperimentalWarning','--input-type=module','-e',
    'globalThis.fetch='+model.toString()+';await import("./server.mjs")','--','server.mjs','--demo','--drafts'],{
    cwd:join(import.meta.dirname,'..'),stdio:['ignore','pipe','inherit'],
    env:{PORT:String(port),SITE_ORIGIN:origin,WORK_DIR:dir,STATION_DEEPSEEK_KEY_FILE:key}});
  t.after(async()=>{
    if(app.exitCode===null){app.kill();await once(app,'exit')}
    rmSync(dir,{recursive:true,force:true});
  });
  await Promise.race([once(app.stdout,'data'),once(app,'exit').then(()=>{throw Error('server startup failed')})]);
  const browser=await chromium.launch({headless:true,executablePath:process.env.STATION_TEST_BROWSER});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844},locale:'zh-CN',hasTouch:true,serviceWorkers:'block'});
  page.setDefaultTimeout(5000);
  const errors=[],messages=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.url()===origin+'/api/draft')messages.push(r.postDataJSON())});
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const loc=s=>page.locator(s),click=s=>loc(s).click();
  const chat=loc('#homeTalk'),words=chat.locator('[name=words]'),submit=()=>click('#homeTalk .draftGo');
  const picker=chat.locator('.taskPicker select'),target=chat.locator('.talkTarget');
  const closed=()=>loc('dialog[open]').waitFor({state:'hidden'});
  const state=()=>page.evaluate(async()=>await (await fetch('/api/state')).json());
  const size=width=>page.setViewportSize({width,height:width>600?900:844});
  const screen=async(name,fullPage=false)=>{
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    const overflow=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('.stationActions,#homeTalk,.talkHeading,.wordBox .between,.workRow')]
      .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className||el.tagName));
    assert.deepEqual(overflow,[],name);
    if(process.env.STATION_PREVIEW_DIR){
      await loc('#toast').waitFor({state:'hidden'});
      await page.screenshot({path:join(process.env.STATION_PREVIEW_DIR,name+'.png'),fullPage,animations:'disabled'});
    }
  };
  try{
    await page.goto(origin);
    await click('[data-a=demo][data-id=lin]');
    await words.waitFor();
    assert.equal(await loc('[data-a=period],.switch').count(),0);
    assert.equal(await loc('.conversationForm').count(),1);
    assert.equal(await loc('.reviewCard,[data-a=myReport],[data-a=evening]').count(),0);
    assert.equal(await page.getByRole('button',{name:/总结今天|整理今日汇报|留给明天/}).count(),0);
    assert(await loc('#manualDraft').isHidden());
    assert(await loc('.personal').evaluate(el=>el.getBoundingClientRect().top<document.querySelector('#homeTalk').getBoundingClientRect().top));
    assert.equal(await loc('.personal [data-a=progressTalk]').count(),4);
    for(const w of [390,320,360,412,540,768,880,881,1090,1440]){
      await size(w);await screen('home-'+w);
      const mobile=w<=880;
      assert.equal(await loc('aside [data-a=create]').count(),0);
      assert.equal(await loc('.stationActions').isHidden(),mobile);
      assert.equal(await loc('[data-a=create]:visible').count(),1);
      assert.equal(await loc('header [data-a=create]').isVisible(),true);
      assert.equal(await loc('.personal [data-a=arrange]').count(),mobile?0:1);
      if(mobile){
        const tools=await chat.locator('.wordBox .between > *').evaluateAll(els=>els.map(el=>{
          const {left,right,top,height}=el.getBoundingClientRect();
          return {left,right,top,height,label:el.innerText.trim().split('\n')[0]};
        }));
        assert.deepEqual(tools.map(t=>t.label),['新建任务','更新进展','发送']);
        assert(tools.every(t=>t.height>=44&&t.top===tools[0].top));
        assert(tools[0].right<tools[1].left&&tools[1].right<tools[2].left);
      }
    }
    await size(390);
    await screen('home-full',true);
    await click('header [data-a=menu]');
    await screen('home-menu');
    assert.equal(await loc('aside nav').evaluate(el=>getComputedStyle(el).position),'static');
    await click('aside [data-id=tasks]');
    await loc('.taskList').waitFor();
    assert(await loc('aside').isHidden());
    await click('header [data-a=menu]');
    await click('aside [data-id=home]');
    await click('#homeTalk [data-a=talkCreate]');
    assert.equal(await words.inputValue(),'新建任务：');
    assert(await words.evaluate(el=>el===document.activeElement));
    await words.fill('新建任务：明天我整理寄样清单，标明型号、数量，请陈川验收。');
    await click('[data-a=boardTab][data-id=later]');
    assert.deepEqual(await loc('.workItem').evaluateAll(els=>els.map(el=>Number(el.dataset.id))),[1,5]);
    await page.evaluate(()=>refresh());
    assert.match(await words.inputValue(),/整理寄样清单/);
    await submit();
    await chat.locator('#reviewTasks').waitFor();
    await closed();
    assert.equal((await state()).tasks.length,10);
    await screen('home-draft');
    await click('#reviewTasks');
    assert(await loc('dialog [name=needsReview]').isChecked());
    assert.equal(await loc('dialog [name=reviewer]').inputValue(),'2');
    const draftOwner=loc('dialog [name=owner]');
    assert.equal(await draftOwner.inputValue(),'1');
    await draftOwner.selectOption('3');
    assert.match(await loc('dialog .cardDigest').innerText(),/周宁负责/);
    assert(await loc('dialog [name=helpers][value="3"]').isDisabled());
    assert(await loc('dialog [name=reviewer] option[value="3"]').evaluate(opt=>opt.disabled));
    await draftOwner.selectOption('1');
    await loc('dialog [name=needsReview]').uncheck();
    assert(await loc('dialog [name=reviewer]').isHidden());
    assert.match(await loc('dialog .cardDigest').innerText(),/无需验收/);
    await click('[data-draft=resume]');
    await closed();
    await click('#reviewTasks');
    await click('dialog .draftGo');
    await chat.locator('.posted').waitFor();
    await closed();
    const created=(await state()).tasks.find(t=>t.title==='整理寄样清单');
    assert.equal(created.status,'doing');
    assert.equal(created.reviewer,2);
    await picker.selectOption(String(created.id));
    assert.match(await target.innerText(),/整理寄样清单/);
    const progress='今天已核对 8 箱，还差 2 箱。';
    await words.fill(progress);
    await screen('home-target');
    await submit();
    await chat.locator('.posted').nth(1).waitFor();
    await closed();
    assert.equal((await state()).tasks.find(t=>t.id===created.id).status,'doing');
    assert.equal((await state()).events.filter(e=>e.body===progress&&e.task===created.id).length,1);
    assert.equal(await target.isVisible(),false);
    assert.equal(await chat.locator('.posted').count(),2);
    assert(await chat.locator('.turns').evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop<2));
    await click('[data-a=boardTab][data-id=today]');
    assert.equal(await loc('.workItem[data-id="'+created.id+'"] .recentProgress').innerText(),progress);
    await screen('home-progress');
    await picker.selectOption('2');
    assert.match(await target.innerText(),/灰色样品/);
    await words.fill('库存还差两箱，预计延期 1 天。');
    await click('#homeTalk [data-a=talkCreate]');
    assert.equal(await words.inputValue(),'新建任务：');
    assert(await target.isHidden());
    await picker.selectOption('2');
    assert.equal(await words.inputValue(),'库存还差两箱，预计延期 1 天。');
    await click('[data-a=clearTarget]');
    assert.equal(await target.isVisible(),false);
    await picker.selectOption('2');
    await submit();
    await click('#goConfirm');
    assert.match(await loc('dialog .draftTopic').innerText(),/灰色样品/);
    await click('dialog .taskUpdate [type=submit]');
    await chat.locator('.posted').nth(2).waitFor();
    await closed();
    assert.equal((await state()).events.filter(e=>e.task===2&&e.body.includes('预计延期')).length,1);
    await words.fill('请总结今天的工作。');
    await submit();
    await chat.locator('.response').last().getByText(/明天跟进剩余两箱的复核/).waitFor();
    await closed();
    assert.equal(await chat.locator('#goConfirm').count(),0);
    assert.equal((await state()).reviews.length,0);
    assert.equal(messages.length,4);
    assert.equal(messages[0].hint,'create');
    assert.equal(messages[1].text,'#'+created.id+' '+progress);
    assert.equal(messages[3].hint,null);
    assert.equal(new Set(messages.slice(1).map(m=>m.thread)).size,1);
    assert.deepEqual(messages.map(m=>m.revision),[undefined,1,2,3]);
    assert(messages.every(m=>m.kind==='assistant'));
    await size(320);await screen('home-talk-small');
    await size(1440);await page.evaluate(()=>scrollTo(0,0));await screen('home-talk');
    await words.fill('这句话还没发送');
    await click('nav [data-id=tasks]');
    await click('aside [data-a=talkHub]');
    await closed();
    assert.equal(await words.inputValue(),'这句话还没发送');
    assert.equal(await chat.locator('.posted').count(),3);
    await words.fill('');
    await click('#homeTalk [data-a=newTalk]');
    await click('[data-a=talks]');
    await click('dialog [data-a=openTalk]');
    await chat.locator('.posted').nth(2).waitFor();
    await closed();
    await click('[data-a=newTalk]');
    await words.fill('样品今天已完成初步核对。');
    await submit();
    await chat.locator('[data-choose-task]').first().waitFor();
    await words.fill('保留未发出的补充');
    await click('[data-choose-task="2"]');
    assert.equal(await words.inputValue(),'保留未发出的补充');
    await words.fill('');
    await click('[data-choose-task="2"]');
    await chat.locator('#goConfirm').waitFor();
    assert.equal(messages.at(-1).selected,2);
    await click('[data-a=newTalk]');
    await words.fill('重试输入');
    await submit();
    await chat.locator('.error').waitFor();
    assert.equal(await words.inputValue(),'重试输入');
    await picker.selectOption('2');
    assert.equal(await words.inputValue(),'');
    await words.fill('只属于任务二');
    await click('#manualDraft');
    assert.equal(await loc('dialog [name=body]').inputValue(),'只属于任务二');
    await loc('dialog [name=body]').fill('再次人工复核，数量相符。');
    await click('dialog .taskUpdate [type=submit]');
    await closed();
    await loc('.workItem[data-id="2"] .recentProgress').filter({hasText:'再次人工复核'}).waitFor();
    assert.equal(await words.inputValue(),'重试输入');
    assert.equal(await chat.locator('.error').textContent(),'');
    assert.equal(await target.isVisible(),false);
    await words.fill('不要带到另一个账号');
    await click('header [data-a=demoRoles]');
    await click('dialog [data-a=demo][data-id=chen]');
    await loc('.welcome').filter({hasText:'陈川'}).waitFor();
    assert.equal(await words.inputValue(),'');
    assert.equal(await loc('.turns').count(),0);
    // A first-time user can create a task without an existing progress target.
    await page.route('**/api/state?*',async route=>{
      const response=await route.fetch();
      await route.fulfill({response,json:{...await response.json(),tasks:[],events:[],plans:[]}});
    });
    await size(320);
    await page.reload();
    await words.waitFor();
    assert(await picker.isHidden());
    await screen('home-empty');
    await click('#homeTalk [data-a=talkCreate]');
    await words.fill('新建任务：核对下周到货数量');
    await size(881);
    await loc('header [data-a=create]').waitFor();
    await size(320);
    await chat.locator('[data-a=talkCreate]').waitFor();
    assert.equal(await words.inputValue(),'新建任务：核对下周到货数量');
    await click('#manualDraft');
    assert.equal(await loc('dialog [name=brief]').inputValue(),'核对下周到货数量');
    assert.deepEqual(errors,[]);
  }catch(ex){
    if(process.env.STATION_PREVIEW_DIR)await page.screenshot({path:join(process.env.STATION_PREVIEW_DIR,'home-failure.png')});
    console.error('Browser errors',errors,'Form errors',await loc('.error').allTextContents());
    throw ex;
  }
});
