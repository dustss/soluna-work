// The browser and server count all files in the same submission, including multiple drafts.
const uploadLimits=(()=>{
  const count=6,mb=200,bytes=mb*1024**2;
  const summary=`最多 ${count} 个附件，合计 ${mb} MB`;
  const exceeded=files=>files.length>count||files.reduce((total,file)=>total+file.size,0)>bytes;
  // Keep the existing reader budget separate from storage. Large originals are sent once, at confirmation.
  const forIssueText=file=>file.size<=25*1024**2&&!/\.(mp4|mov|webm|m4v|avi|mkv)$/i.test(file.name);
  return {count,mb,bytes,summary,exceeded,forIssueText};
})();
if(typeof module!=='undefined')module.exports=uploadLimits;
