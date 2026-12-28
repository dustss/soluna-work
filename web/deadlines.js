// Shared by the browser and the server. All values are Beijing wall-clock
// strings. Existing timed tasks and hourly workflow steps keep their own time.
const deadlines=(()=>{
  const day=value=>typeof value==='string'?value.slice(0,10):'';
  const at=value=>value?.length===10?value+'T19:00':value;
  const next=date=>new Date(Date.parse(day(date)+'T00:00Z')+86400000).toISOString().slice(0,10);
  function earliest(now){
    const today=day(now);
    return now<at(today)?today:next(today);
  }
  function passed(value,now){
    if(!value)return false;
    // Older timed agreements included the full minute of the deadline.
    return value.length===10?now>=at(value):now.slice(0,16)>value;
  }
  const addDays=(date,n)=>new Date(Date.parse(day(date)+'T00:00Z')+n*86400000).toISOString().slice(0,10);
  // Use the original day for every month, including after a short February.
  // Values are Beijing wall times. UTC arithmetic keeps the browser zone out.
  function after({start,unit,interval,monthDay},now){
    if(now<start)return start;
    const base=new Date(start+'Z'),time=new Date(now+'Z');
    if(unit==='month'){
      const month=base.getUTCMonth();
      const elapsed=(time.getUTCFullYear()-base.getUTCFullYear())*12+time.getUTCMonth()-month;
      const slot=n=>{
        const d=new Date(base);
        d.setUTCMonth(month+n+1,0);
        d.setUTCDate(Math.min(d.getUTCDate(),monthDay||base.getUTCDate()));
        return d.toISOString().slice(0,16);
      };
      const n=Math.floor(elapsed/interval)*interval,candidate=slot(n);
      return candidate>now?candidate:slot(n+interval);
    }
    const step=interval*(unit==='week'?7:1)*86400000;
    return new Date(+base+(Math.floor((time-base)/step)+1)*step).toISOString().slice(0,16);
  }
  // Editing the terms of a 31st-of-the-month plan in February must not
  // silently turn the following March slot into the 28th.
  function keepMonthDay(rule,previous,expected){
    if(rule.unit==='month'&&previous?.unit==='month'&&day(expected)===day(rule.start))
      return {...rule,monthDay:previous.monthDay||Number(previous.start.slice(8,10))};
    return rule;
  }
  return {day,at,next,earliest,passed,addDays,after,keepMonthDay};
})();
if(typeof module!=='undefined')module.exports=deadlines;
