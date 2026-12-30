// Links select a view only. Both ends of the login flow accept the same
// named destinations, never an arbitrary return URL or a write operation.
const stationEntry=params=>{
  const values=params.getAll('entry');
  if(values.length!==1)return '';
  const key=values[0];
  if(['today','new','talk','mine','doing','due','sent','review','issues','issue-new','invoices'].includes(key))return key;
  const match=/^(?:task|work|finish|issue)-([1-9]\d{0,15})$/.exec(key);
  return match&&Number.isSafeInteger(Number(match[1]))?key:'';
};
if(typeof module!=='undefined')module.exports=stationEntry;
