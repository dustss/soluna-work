import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';

test('售后问题单双端开单、附件、全员查阅、转交、退回与验收关单',async t=>{
  const {chromium}=createRequire(import.meta.url)(process.env.STATION_TEST_PLAYWRIGHT||'playwright');
  const dir=mkdtempSync(join(tmpdir(),'station-issue-ui-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const probe=createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port=probe.address().port;
  await new Promise(done=>probe.close(done));
  const origin='http://127.0.0.1:'+port;
  const keyFile=join(dir,'fixture-key'),modelFixture=join(dir,'model-fixture.mjs');
  writeFileSync(keyFile,'sk-fixture-for-issue-preview');
  writeFileSync(modelFixture,`globalThis.fetch=async(url,options)=>{
    const input=JSON.parse(JSON.parse(options.body).messages[1].content);
    const result=input.text.includes('包装内衬')?
      {title:'包装内衬开裂',problem:'包装抽检时发现开裂。'}:
      {title:'样品盒内缺少连接件',problem:'拆箱后发现连接件缺失。',context:'客户 A · L3',impact:'两套样品各少一件',request:'请安排补寄。'};
    return Response.json({choices:[{message:{content:JSON.stringify(result)}}]});
  };`);
  const app=spawn(process.execPath,['--disable-warning=ExperimentalWarning','--import',modelFixture,'server.mjs','--demo','--drafts'],{
    cwd:join(import.meta.dirname,'..'),env:{WORK_DIR:dir,PORT:String(port),STATION_DEEPSEEK_KEY_FILE:keyFile,SITE_ORIGIN:origin},stdio:['ignore','pipe','inherit']});
  t.after(async()=>{if(app.exitCode===null){app.kill();await once(app,'exit')}});
  await Promise.race([once(app.stdout,'data'),once(app,'exit').then(()=>{throw Error('startup failed')})]);
  const browser=await chromium.launch({headless:true,executablePath:process.env.STATION_TEST_BROWSER});
  t.after(()=>browser.close());
  const errors=[];
  async function login(id,mobile=false){
    const p=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:1366,height:850},
      hasTouch:mobile,isMobile:mobile,locale:'zh-CN',serviceWorkers:'block'});
    p.setDefaultTimeout(5000);
    p.on('pageerror',e=>errors.push(e.message));
    await p.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    await p.goto(origin+'/?entry=issues');
    if(!['lin','chen'].includes(id))await p.locator('.others summary').click();
    await p.locator('[data-a=demo][data-id='+id+']').click();
    await p.locator('.issueBoard').waitFor();
    return p;
  }
  async function capture(p,name){
    const overflow=await p.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      'header,.issueRegister,.issueTabs,.issueGrid,.issueDetail,dialog[open],.issueActions,.issuePair,.issueEditor .fields')]
      .filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+1).map(el=>[el.className,el.clientWidth,el.scrollWidth]));
    if(process.env.STATION_PREVIEW_DIR)await p.screenshot({path:join(process.env.STATION_PREVIEW_DIR,'issue-'+name+'.png'),animations:'disabled'});
    assert.deepEqual(overflow,[],name);
  }
  const field=(p,key)=>p.locator('dialog [name='+key+']');
  const act=(p,a)=>p.locator('[data-a=issue-form][data-id="'+a+'"]').click();
  async function save(p,body){
    if(body)await field(p,'body').fill(body);
    await p.locator('.issueEditor .footer .primary').click();
    await p.locator('dialog .issueDetail').waitFor();
  }
  async function detail(p,id){
    await p.goto(origin+'/?entry=issue-'+id);
    await p.locator('dialog .issueDetail').waitFor();
  }
  const close=p=>p.locator('dialog [data-a=close]').click();
  async function preview(p){
    await p.locator('.issueComposer .footer .primary').click();
    await p.locator('.issueConfirm .issueSheet').waitFor();
  }
  const sales=await login('xu',true);
  await sales.locator('[data-a=issue-new]').click();
  await field(sales,'original').waitFor();
  for(const key of ['title','route','owner','reviewer','priority','customer','due'])
    assert.equal(await field(sales,key).count(),0);
  const original='客户 A 说 L3 批次 BT-123 拆箱发现两套样品各少一件，请安排补寄。';
  await field(sales,'original').fill(original);
  await field(sales,'files').setInputFiles({name:'包装视频.mp4',mimeType:'video/mp4',buffer:Buffer.from('demo video')});
  await field(sales,'files').setInputFiles({name:'装箱单.txt',mimeType:'text/plain',buffer:Buffer.from('sample content')});
  await capture(sales,'create');
  const previewRequest=sales.waitForRequest(r=>r.url()===origin+'/api/issues/preview');
  await preview(sales);
  const sent=(await previewRequest).postDataBuffer().toString();
  assert(!sent.includes('包装视频.mp4')&&!sent.includes('demo video'));
  assert.match(sent,/"fileNumbers":\[2\]/);
  assert.match(await sales.locator('.issueRead').first().innerText(),/附件 1.*包装视频.*仅保存原件/);
  assert.match(await sales.locator('.issueRead').last().innerText(),/附件 2.*装箱单.*已提取文字/);
  await capture(sales,'preview');
  await sales.locator('.issueConfirm .footer .outline').click();
  assert.equal(await field(sales,'original').inputValue(),original);
  assert.match(await sales.locator('.issuePicked').innerText(),/装箱单/);
  await preview(sales);
  await sales.locator('#editIssueText').click();
  const body=await field(sales,'body').inputValue();
  await field(sales,'body').fill(body+'请保留包装。');
  await sales.locator('#editIssueText').click();
  assert.match(await sales.locator('.issueSheet').innerText(),/请保留包装/);
  await save(sales);
  assert.equal(await sales.locator('.issueDetail a.file').filter({hasText:'包装视频.mp4'}).count(),1);
  await capture(sales,'sales');
  await act(sales,'supplement');
  const png=await sales.screenshot({clip:{x:0,y:0,width:80,height:48}});
  await field(sales,'files').setInputFiles({name:'拆箱图.png',mimeType:'image/png',buffer:png});
  await field(sales,'files').setInputFiles({name:'聊天记录.txt',mimeType:'text/plain',buffer:Buffer.from('已发出')});
  await field(sales,'body').fill('客户补充了拆箱照片和聊天记录。');
  await capture(sales,'supplement');
  await save(sales);
  assert.equal(await sales.locator('.event-supplement .file').count(),2);
  await sales.locator('.event-supplement summary').click();
  await sales.waitForFunction(()=>document.querySelector('.event-supplement img')?.naturalWidth>0);
  await act(sales,'submit');
  await save(sales,'已补寄，客户确认收齐。');
  await sales.locator('dialog .tag.review').waitFor();
  await act(sales,'supplement');
  await field(sales,'files').setInputFiles({name:'新反馈视频.mp4',mimeType:'video/mp4',buffer:Buffer.from('video content')});
  await save(sales);
  assert.match(await sales.locator('.issueCaution').innerText(),/补充/);
  await close(sales);
  await sales.goto(origin+'/?entry=issue-new');
  await field(sales,'original').fill('包装内衬在抽检时发现开裂，请品质跟进。');
  await preview(sales);
  const reviewer=await login('chen');
  await reviewer.locator('[data-a=issue-policy]').click();
  await field(reviewer,'mode').selectOption('random');
  await reviewer.locator('.issuePool [name=people][value="5"]').check();
  await reviewer.locator('.issuePool label').filter({hasText:'品质'}).locator('[name=departments]').check();
  assert.match(await reviewer.locator('.issuePoolCount').innerText(),/1 人/);
  await capture(reviewer,'settings');
  await reviewer.locator('.issuePolicy .footer .primary').click();
  await reviewer.locator('.issuePolicy').waitFor({state:'detached'});
  await sales.locator('.issueEditor .footer .primary').click();
  await sales.locator('.issueEditor .error').filter({hasText:'核对新设置'}).waitFor();
  assert.match(await sales.locator('.issueAllocation').innerText(),/从 1 人中随机分配/);
  await save(sales);
  assert.equal(await sales.locator('[data-a=issue-form][data-id=submit]').count(),0);
  await act(sales,'supplement');
  await save(sales,'客户又发来一段说明。');
  await close(sales);
  for(const width of [320,390,768,881,1100,1366]){
    await sales.setViewportSize({width,height:844});
    await capture(sales,'list-'+width);
  }
  const viewer=await login('lin'),qa=await login('tang',true);
  const q=viewer.locator('.issueFilters input');
  await q.fill('bt-123');
  await viewer.locator('.issueRow').first().waitFor();
  assert.equal(await viewer.locator('.issueRow').count(),1);
  await viewer.locator('.issueRow').click();
  await viewer.locator('.issueDetail').waitFor();
  assert.equal(await viewer.locator('.issueActions').count(),0);
  await viewer.locator('#issueOnlyAdded').click();
  assert.equal(await viewer.locator('.issueEvent:visible').count(),2);
  await viewer.locator('#issueOnlyAdded').click();
  assert.equal(await viewer.locator('.issueEvent:visible').count(),4);
  const href=await viewer.locator('.issueDetail a.file').filter({hasText:'装箱单'}).getAttribute('href');
  assert.equal(await (await viewer.request.get(origin+href)).text(),'sample content');
  for(const path of [href,'/api/issues?id=1','/api/state?issues=1'])assert.equal((await fetch(origin+path)).status,401);
  await reviewer.locator('aside [data-id=home]').click();
  await reviewer.locator('.issueReminder').filter({hasText:'待知悉'}).waitFor();
  assert.match(await reviewer.locator('.issueReminder').innerText(),/1 单待知悉.*1 单待验收/);
  await reviewer.locator('.issueReminder').click();
  await reviewer.locator('.issueFilters [name=scope]').selectOption('unseen');
  await reviewer.locator('.issueRow').click();
  await act(reviewer,'ack');await save(reviewer,'请确认同批次情况。');
  await close(reviewer);
  await detail(qa,2);
  await act(qa,'progress');await save(qa,'已抽检同批次。');
  await act(qa,'handoff');
  await field(qa,'owner').selectOption('6');
  await save(qa,'请研发同事协助定位。');
  assert.equal(await qa.locator('[data-a=issue-form]').count(),0);
  await detail(reviewer,1);
  await capture(reviewer,'review');
  await act(reviewer,'return');
  assert.match(await reviewer.locator('.issueCaution').innerText(),/新反馈视频/);
  await capture(reviewer,'review-addition');
  await save(reviewer,'请补上签收记录。');
  await detail(sales,1);
  assert.match(await sales.locator('.issueDetail').innerText(),/请补上签收记录/);
  await act(sales,'submit');await save(sales,'补充签收确认，客户表示已收到。');
  await detail(reviewer,1);
  await act(reviewer,'accept');
  assert.match(await reviewer.locator('.issueProof').innerText(),/补充签收确认/);
  await save(reviewer);
  await reviewer.locator('dialog .tag.done').waitFor();
  await capture(reviewer,'closed');
  await act(reviewer,'reopen');await save(reviewer,'客户反馈另一盒也需复核。');
  await reviewer.locator('dialog .tag.doing').waitFor();
  assert.deepEqual(errors,[]);
});
