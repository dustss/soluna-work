import {InputError} from '../checks.mjs';

// Fair, bounded, process-local queue. Do not hold a transaction while waiting.
export class WorkQueue{
  constructor(capacity,limit=20,timeout=90000){
    this.capacity=capacity;
    this.limit=limit;
    this.timeout=timeout;
    this.working=0;
    this.pending=[];
    this.users=new Set();
  }
  async run(id,signal,work){
    if(signal?.aborted)throw new InputError('已取消',409);
    if(this.users.has(id))throw new InputError('你还有一条消息正在处理，请稍后再发。',429);
    if(this.working>=this.capacity&&this.pending.length>=this.limit)throw new InputError('当前等待人数较多，请稍后重试。',429);
    this.users.add(id);
    let admitted=false;
    try{
      if(this.working>=this.capacity)await new Promise((resolve,reject)=>{
        const clean=()=>{clearTimeout(timeout);signal?.removeEventListener('abort',abort)};
        const start=()=>{clean();resolve()};
        const fail=err=>{
          const i=this.pending.indexOf(start);
          if(i===-1)return;
          this.pending.splice(i,1);clean();reject(err);
        };
        const abort=()=>fail(new InputError('已取消',409));
        const timeout=setTimeout(()=>fail(new InputError('等待超时，请稍后再试。',503)),this.timeout);
        signal?.addEventListener('abort',abort,{once:true});
        this.pending.push(start);
      });
      else this.working++;
      admitted=true;
      if(signal?.aborted)throw new InputError('已取消',409);
      return await work();
    }finally{
      this.users.delete(id);
      if(admitted){
        const next=this.pending.shift();
        if(next)next();
        else this.working--;
      }
    }
  }
}
