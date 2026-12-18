import {mockApi} from './wecom-api-fixture.mjs';

export function directory(opts={}){
  const api=mockApi(),ok=value=>({ok:true,json:async()=>value});
  return async(url,options)=>{
    const path=url.pathname.split('/').at(-1);
    if(url.origin!=='https://qyapi.weixin.qq.com'||options.redirect!=='error')throw Error('offline');
    if(path==='getuserinfo'){
      const uid=url.searchParams.get('code');
      if(uid==='outside')return ok({openid:'visitor'});
      if(uid==='stranger')return ok({userid:'owner',corpid:'another'});
      return ok({userid:uid});
    }
    if(path==='get_permissions')return ok({app_permissions:opts.rights||[]});
    if(path==='simplelist'||path==='list'){
      if(url.pathname.includes('/department/'))return ok({department:opts.nodes,department_id:opts.departmentIds??opts.nodes});
      const lists=path==='simplelist'?(opts.idLists??opts.lists):opts.lists;
      return ok({userlist:lists?.[url.searchParams.get('department_id')]});
    }
    if(path==='get'){
      if(url.pathname==='/cgi-bin/agent/get')return ok({agentid:42,close:0,customized_publish_status:2,
        allow_userinfos:{user:['owner','new','same','missing','left','locked','ambiguous','changed','exited','inactive','former','masked','interrupted']
          .map(userid=>({userid}))},...opts.agent});
      const uid=url.searchParams.get('userid');
      if(uid==='interrupted')throw Error('fixture transport');
      if(uid==='missing')return ok({errcode:60111});
      if(opts.hook)opts.hook();
      return ok({userid:uid==='changed'?'different':uid,status:({left:5,locked:2,inactive:4,ambiguous:undefined})[uid]||
          (uid==='ambiguous'?undefined:1),enable:uid==='exited'?0:1,
        name:uid==='owner'?uid:uid==='masked'?'***':'同一称呼',position:'主管',mobile:'not-for-output',...opts.user,...opts.byId?.[uid]});
    }
    return api(url,options);
  };
}
