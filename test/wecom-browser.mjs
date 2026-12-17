// Run only when a local Playwright installation is explicitly provided. Browser
// traffic is offline. The only transport used by this fixture goes to loopback.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {request} from 'node:http';
import {site} from '../wecom/suite.mjs';

export async function localResponse(port,req,url){
  const headers=await req.allHeaders();
  headers.host=url.host;
  return new Promise((resolve,reject)=>{
    const local=request({host:'127.0.0.1',port,headers,path:url.pathname+url.search,method:req.method()},res=>{
      const chunks=[];
      res.on('data',x=>chunks.push(x));
      res.on('error',reject);
      res.on('end',()=>{
        const filtered={};
        for(const [k,v] of Object.entries(res.headers)){
          if(!['transfer-encoding','content-length','connection','keep-alive'].includes(k))
            filtered[k]=Array.isArray(v)?v.join('\n'):v;
        }
        resolve({status:res.statusCode,headers:filtered,body:Buffer.concat(chunks)});
      });
    });
    local.on('error',reject);
    local.end(req.postDataBuffer());
  });
}

export async function checkBrowser(launch){
  const {chromium}=createRequire(import.meta.url)(process.env.STATION_TEST_PLAYWRIGHT);
  const browser=await chromium.launch({headless:true,executablePath:process.env.STATION_TEST_BROWSER});
  try{
    const account=await launch('account',true),active=await launch('wecom',true),pending=await launch('wecom',false);
    const rehearsal=await launch('account',true,true);
    for(const scenario of ['account','pending','mobile','desktop','denied','storageBlocked','checkMobile','checkDesktop','checkDenied']){
      const checking=scenario.startsWith('check');
      const port=checking?rehearsal:scenario==='account'?account:scenario==='pending'?pending:active;
      const desktop=scenario==='desktop'||scenario==='checkDesktop';
      const denied=scenario==='denied'||scenario==='checkDenied';
      const context=await browser.newContext({offline:true,serviceWorkers:'block',
        ...(!desktop?{viewport:{width:390,height:844},userAgent:'Mozilla/5.0 Mobile wxwork/test'}:{})});
      const page=await context.newPage();
      page.setDefaultTimeout(6000);
      const errors=[];
      page.on('pageerror',()=>errors.push('page error'));
      if(scenario==='storageBlocked')await page.addInitScript(()=>{
        Object.defineProperty(window,'sessionStorage',{get(){throw new Error('disabled')}});
      });
      let attempts=0;
      await context.route('**/*',async route=>{
        const req=route.request(),url=new URL(req.url());
        if(url.origin===site)return route.fulfill(await localResponse(port,req,url));
        const expected=desktop?'https://login.work.weixin.qq.com':'https://open.weixin.qq.com';
        if(url.origin!==expected||url.searchParams.get('redirect_uri')!==site+'/auth/callback'||++attempts>1){
          errors.push('unexpected outbound destination or repeat');
          return route.abort();
        }
        const back=new URL('/auth/callback',site);
        back.searchParams.set('state',url.searchParams.get('state'));
        if(!denied)back.searchParams.set('code','simulated');
        return route.fulfill({contentType:'text/html',body:'<script>location.replace('+JSON.stringify(back.href)+')</script>'});
      });
      await page.goto(site,{waitUntil:'commit'});
      const button=page.locator('[data-a="wecomLogin"]');
      const password=page.locator('input[name="password"]');
      const profile=page.locator('[data-a="profile"]:visible').first();
      if(scenario==='account'||checking){
        await password.waitFor();
        assert.equal(await button.count(),0);
        await page.locator('input[name="login"]').fill('13800000000');
        await password.fill('not-a-real-account');
        await page.locator('form[data-action="login"] button.primary').click();
        await profile.waitFor();
        assert.equal(attempts,0);
        await profile.click();
        const verify=page.locator('[data-a="wecomCheck"]');
        if(checking){
          const sid=async()=>(await context.cookies(site)).find(c=>c.name==='__Host-sid')?.value;
          const original=await sid();
          assert.ok(original);
          await verify.click();
          await page.getByText(denied?'未能确认企微身份':'企微身份与当前账号匹配',{exact:false}).waitFor();
          assert.ok((await sid())===original,'Password session was unexpectedly replaced');
          assert.equal(attempts,1);
          await page.reload({waitUntil:'networkidle'});
          await profile.waitFor();
          assert.equal(await page.getByText('企微身份核对').count(),0);
        }else assert.equal(await verify.count(),0);
      }else if(scenario==='pending'||scenario==='storageBlocked'){
        if(scenario==='pending')await page.getByText('企业微信登录暂不可用',{exact:false}).waitFor();
        else await button.waitFor();
        assert.equal(await password.count(),0);
        assert.equal(attempts,0);
      }else{
        if(desktop){
          await button.waitFor();
          assert.equal(attempts,0);
          await button.click();
        }
        if(scenario==='denied'){
          await page.getByText('企业微信登录未完成',{exact:false}).waitFor();
        }else{
          await profile.click();
          await page.locator('[data-a="logout"]').click();
          await button.waitFor();
        }
        await page.reload({waitUntil:'networkidle'});
        await button.waitFor();
        assert.equal(await password.count(),0);
        assert.equal(attempts,1);
      }
      assert.deepEqual(errors,[]);
      console.log('Offline browser passed',scenario);
      await context.close();
    }
    await teamBrowser(browser,await launch('account',true,false,1));
  }finally{await browser.close()}
}

async function teamBrowser(browser,port){
  const errors=[];
  const create=async mobile=>{
    const context=await browser.newContext({offline:true,serviceWorkers:'block',
      ...(mobile?{viewport:{width:390,height:844},userAgent:'Mozilla/5.0 Mobile wxwork/test'}:{})});
    const page=await context.newPage();
    page.setDefaultTimeout(6500);
    page.on('pageerror',e=>errors.push(e.name));
    await context.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin===site)return route.fulfill(await localResponse(port,req,url));
      if(!mobile||url.origin!=='https://open.weixin.qq.com'||url.searchParams.get('redirect_uri')!==site+'/auth/callback'){
        errors.push('unexpected request');return route.abort();
      }
      const back=new URL('/auth/callback',site);
      back.searchParams.set('state',url.searchParams.get('state'));
      back.searchParams.set('code','simulated');
      return route.fulfill({contentType:'text/html',body:'<script>location.replace('+JSON.stringify(back.href)+')</script>'});
    });
    return page;
  };
  const desk=await create(false),member=await create(true);
  const api=(page,path='state',body)=>page.evaluate(async({path,body})=>{
    const res=await fetch('/api/'+path,body?{method:'POST',headers:{'Content-Type':'application/json','X-Soluna':'1'},body:JSON.stringify(body)}:{});
    const {localAdmin,me,people,accounts,wecomTeam}=await res.json();
    return {status:res.status,me,role:people?.find(p=>p.id===me)?.manager,localAdmin,accounts:!!accounts,wecomTeam};
  },{path,body});
  await desk.goto(site);
  await desk.locator('[data-a=wecomLogin]').waitFor();
  assert.equal(await desk.locator('input[type=password]').count(),0);
  await desk.goto(site+'/admin#employees');
  await desk.locator('[name=login]').fill('13800000000');
  await desk.locator('input[name=password]').fill('not-a-real-account');
  await desk.locator('form[data-action=login] button.primary').click();
  const row=desk.locator('.accountRow[data-person="2"]');
  await row.waitFor();
  assert((await api(desk)).localAdmin);
  const blocked=async(page,action,fields={})=>{
    const r=await api(page,'account',{action,person:1,confirmed:true,...fields});
    assert([403,400,409].includes(r.status),action);
  };
  await blocked(desk,'reset',{person:2});
  await blocked(desk,'disable');
  await blocked(desk,'member',{name:'test',login:'13800000004',manager:true});
  await blocked(desk,'editAccount',{person:2,login:'13800000001',name:'test',manager:true});
  await member.goto(site,{waitUntil:'commit'});
  const code=await member.locator('#wecomPair').innerText();
  assert.ok(/^\d{8}$/.test(code));
  assert.equal((await api(member)).status,401);
  assert.equal(await member.locator('[name=password]').count(),0);
  const manage=async action=>{
    await row.locator('[data-a="'+action+'"]').click();
    const f=desk.locator('dialog form[data-action="'+action+'"]');
    if(action==='bindWx')await f.locator('[name=code]').fill(code);
    await f.locator('[name=confirmed]').check();
    await f.locator('button.primary').click();
    await f.waitFor({state:'hidden'});
  };
  await manage('bindWx');
  await row.locator('[data-a=wxManager]').waitFor();
  const enter=async()=>{
    if(await member.locator('#wecomPair').count())await member.locator('[data-a=wecomLogin]').click();
    else await member.reload({waitUntil:'commit'});
    await member.locator('[data-a=profile]:visible').first().waitFor();
    const info=await api(member);
    assert(info.me===2&&info.wecomTeam&&!info.localAdmin);
    return info;
  };
  assert.equal((await enter()).role,0);
  await blocked(member,'password');
  await blocked(member,'wxManager',{manager:true,person:2});
  await manage('wxManager');
  assert.equal((await api(member)).status,401);
  assert.equal((await enter()).role,1);
  await blocked(member,'disable');
  await blocked(member,'reset',{person:3});
  await blocked(member,'bindWx');
  await blocked(member,'wxManager',{manager:true,person:2});
  await row.getByText('取消管理员').waitFor();
  await manage('wxManager');
  assert.equal((await api(member)).status,401);
  assert.equal((await enter()).role,0);
  await manage('unbindWx');
  assert.equal((await api(member)).status,401);
  assert((await api(desk)).localAdmin);
  await desk.locator('[data-a=password]').first().click();
  const form=desk.locator('dialog form[data-action=password]');
  await form.locator('[name=current]').fill('not-a-real-account');
  for(const field of ['password','confirm'])await form.locator('[name='+field+']').fill('only-for-offline-tests');
  await form.locator('button.primary').click();
  await desk.locator('form[data-action=login]').waitFor();
  assert.equal((await api(desk)).status,401);
  assert.deepEqual(errors,[]);
  await member.context().close();await desk.context().close();
  console.log('Offline browser passed team employee binding, primary fallback, role changes, removal and password change');
}
