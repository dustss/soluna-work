// Shared by the browser and the server. All values are Beijing wall-clock
// strings. Existing timed tasks and hourly workflow steps keep their own time.
const deadlines=(()=>{
  const day=value=>typeof value==='string'?value.slice(0,10):'';
  const at=value=>value?.length===10?value+'T19:00':value;
  const next=date=>new Date(Date.parse(day(date)+'T00:00Z')+86400000).toISOString().slice(0,10);
  function earliest(now,previous=''){
    const today=day(now);
    const first=now<at(today)?today:next(today);
    return previous&&day(previous)>=first?next(previous):first;
  }
  function passed(value,now){
    if(!value)return false;
    // Older timed agreements included the full minute of the deadline.
    return value.length===10?now>=at(value):now.slice(0,16)>value;
  }
  return {day,at,next,earliest,passed};
})();
if(typeof module!=='undefined')module.exports=deadlines;
