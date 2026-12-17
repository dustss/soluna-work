import assert from 'node:assert/strict';

export function mockApi(tenant='example-org'){
  return async(url,opts)=>{
    assert.equal(url.origin,'https://qyapi.weixin.qq.com');
    assert.equal(opts.redirect,'error');
    let value;
    switch(url.pathname.split('/').at(-1)){
      case 'get_suite_token':value={suite_access_token:'fake-suite',expires_in:7200};break;
      case 'get_permanent_code':case 'get_auth_info':
        value={auth_corp_info:{corpid:tenant},auth_info:{agent:[{agentid:42,is_customized_app:true}]},permanent_code:'fixture-permanent'};break;
      case 'gettoken':value={access_token:'fake-app',expires_in:7200};break;
      case 'getuserinfo':value={userid:'mock-employee'};break;
      default:throw Error('Unexpected request');
    }
    return {ok:true,json:async()=>value};
  };
}
