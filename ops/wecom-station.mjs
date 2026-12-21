// Server operator only. The service administrator supplies a private FD 3 for the
// configuration snapshot. Stdout contains only aggregate counts and error codes.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {configuredSuite} from '../wecom/suite.mjs';
import {board,counts,menu,sameMenu,sameBoard} from '../wecom/station.mjs';

const [mode,expected]=process.argv.slice(2);
function check(ok){if(!ok)throw Error('Precondition failed')}
const code=e=>Number.isSafeInteger(e?.providerCode)?e.providerCode:'unavailable';
async function main(){
  check(['snapshot','install','verify'].includes(mode)&&process.env.STATION_LOGIN_MODE==='wecom');
  const db=new DatabaseSync(join(process.env.WORK_DIR,'work.sqlite'),{readOnly:true});
  const s={db,tx:fn=>fn(),get:(sql,...p)=>db.prepare(sql).get(...p),all:(sql,...p)=>db.prepare(sql).all(...p)};
  check(s.get("SELECT phase FROM wx_cutover WHERE slot=1")?.phase==='live');
  const api=configuredSuite(s,{stage:'direct',background:false}).channel();
  check(String(api.agentid)===expected);
  const status={mode,agent:api.agentid};
  const fetchMenu=async()=>{
    try{
      const data=await api.call('menu/get');
      const button=data.button??data.menu?.button;
      check(Array.isArray(button));
      return {button};
    }catch(e){if(e.providerCode===46003)return {button:[]};throw e}
  };
  const fetchTemplate=async()=>{
    const {errcode,errmsg,...payload}=await api.call('agent/get_workbench_template');
    return payload;
  };
  const getData=async person=>{
    const res=await api.call('agent/get_workbench_data',{},person);
    return res.data??(res.type?{type:res.type,keydata:res.keydata,webview:res.webview}:null);
  };
  const rows=counts(s);
  status.active=rows.length;
  status.eligible=rows.filter(r=>api.eligible(r.person)).length;
  const snapshot={agent:api.agentid,at:api.at};
  const previous=mode==='install'?JSON.parse(readFileSync(3,'utf8')):null;
  if(previous)check(previous.agent===api.agentid&&previous.at===api.at);
  for(const [key,get,match,install] of [
    ['menu',fetchMenu,sameMenu,()=>api.call('menu/create',menu)],
    ['template',fetchTemplate,sameBoard,()=>api.call('agent/set_workbench_template',board())]
  ]){
    try{
      let value=await get();
      if(previous&&!match(value)){
        check(previous[key]&&isDeepStrictEqual(previous[key],value));
        await install();
        value=await get();
      }
      snapshot[key]=value;
      status[key]={matches:match(value),...(key==='menu'?{buttons:value.button.length}:
        {type:['normal','keydata','list','image','webview'].includes(value.type)?value.type:'unset',replace:value.replace_user_data===true})};
    }catch(e){status[key]={error:code(e)}}
  }
  if(mode==='snapshot'){
    if(snapshot.template?.type&&snapshot.template.type!=='normal'){
      snapshot.personal={};
      for(const {person} of rows)if(api.eligible(person)){
        try{snapshot.personal[person]=await getData(person)}
        catch(e){status.personalSnapshotError=code(e)}
      }
    }
    if(status.personalSnapshotError)process.exitCode=1;
    writeFileSync(3,JSON.stringify(snapshot));
  }
  if(mode==='verify'){
    status.matched=0;
    for(const row of rows)if(api.eligible(row.person)){
      try{if(sameBoard(await getData(row.person),board(row)))status.matched++}
      catch(e){status.personalError=code(e)}
    }
  }
  db.close();
  console.log(JSON.stringify(status));
  if(mode!=='snapshot'&&(!status.menu.matches||!status.template.matches||
    mode==='verify'&&status.matched!==status.active))process.exitCode=1;
}
main().catch(e=>{console.error('WeCom station operation failed',code(e));process.exitCode=1});
