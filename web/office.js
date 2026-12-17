// Construct the entire drawing here. The server and model supply only labels and numbers.
function officePreview(a,origin){
  const save=(label,ext)=>`<button type="button" class="btn tiny" data-download="${ext}">${label}</button>`;
  const card=(body,buttons)=>`<section class="officeFile" data-thread="${esc(origin?.id)}" data-revision="${Number(origin?.revision)}" data-filename="${esc(a.title)}">${body}<div class="wrap">${buttons}</div></section>`;
  if(a.style==='ledger'){
    const preview=a.rows.slice(0,5).map(r=>`<div><b>#${Number(r[0])}　${esc(r[1])}</b><small>${esc(r[2])}　·　${esc(r[3])}　·　${esc(dueLabel(r[5]))} 截止</small></div>`).join('');
    return card(`<div class="ledgerPreview"><strong>${esc(a.title)} · ${a.rows.length} 项</strong>
      <small>${esc(a.at)}　${a.rows.length>5?'显示前 5 项，完整清单见下载文件。':''}</small>${preview}</div>`,save('下载 Excel','xlsx'));
  }
  if(a.style==='document'){
    const body=[a.title,...a.steps.map(s=>s.label+'\n'+s.note)].join('\n\n');
    return card('<div class="rawTurn">'+esc(body)+'</div>',save('下载 Word','docx')+save('下载 TXT','txt'));
  }
  const fit=(value,limit)=>{
    const chars=Array.from(String(value));return esc(chars.length>limit?chars.slice(0,limit-1).join('')+'…':value);
  };
  const words=(x,y,t,size=15,color='#24433c',weight=500,anchor='start')=>
    `<text x="${x}" y="${y}" font-size="${size}" text-anchor="${anchor}" fill="${color}" font-weight="${weight}">${t}</text>`;
  const block=(x,y,w,h,fill,r=8)=>`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"/>`;
  const green='#17694f',muted='#4b7063',pale='#eef5f1';
  let height=78,content='';
  if(a.style==='bars'){
    const max=Math.max(...a.rows.map(r=>r.value),1);
    a.rows.forEach(({label,value},i)=>{
      const y=height;
      content+=words(24,y+16,fit(label,10))+block(184,y,257,21,pale,5)+block(184,y,257*(value/max),21,[green,'#479379','#d5a045','#7b9e94'][i%4],5)+
        words(535,y+16,fit(value+' '+a.unit,10),15,green,600,'end');
      height+=43;
    });
  }else if(a.style==='flow'){
    a.steps.forEach(({label,note},i)=>{
      const y=height,lines=Array.from(note||'');
      const h=lines.length>30?86:65;
      content+=block(24,y,512,h,pale,11)+block(39,y+14,36,36,green,18)+words(57,y+38,String(i+1),17,'#fff',600,'middle')+
        words(91,y+26,fit(label,24),17,green,600)+words(91,y+48,esc(lines.slice(0,30).join('')),14,muted);
      if(h>65)content+=words(91,y+69,esc(lines.slice(30).join('')),14,muted);
      height+=h;
      if(i<a.steps.length-1)content+=`<path d="M280 ${height} v21 m-6 -6 l6 6 6 -6" fill="none" stroke="#78a392" stroke-width="2"/>`;
      height+=27;
    });
  }else if(a.style==='relations'){
    for(const e of a.edges){
      const y=height;
      for(const [x,id,title] of [[23,e.src,e.upstream],[336,e.dst,e.downstream]]){
        content+=block(x,y,201,62,pale)+words(x+11,y+22,'#'+Number(id),13,muted)+words(x+11,y+45,fit(title,12),14,green,600);
      }
      content+=words(280,y+25,({part:'属于',before:'提供输入',related:'相关'})[e.kind]||'关联',13,muted,500,'middle')+
        `<path d="M233 ${y+37} h93 m-7 -5 l7 5 -7 5" fill="none" stroke="#78a392" stroke-width="2"/>`;
      height+=73;
    }
    if(a.edges.length<a.total){content+=words(24,height+10,'显示 '+a.edges.length+' / '+Number(a.total)+' 条关联',13,muted);height+=25}
  }else return '';
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${esc(a.title)}" width="560" height="${height+5}" viewBox="0 0 560 ${height+5}" font-family="PingFang SC, Microsoft YaHei, sans-serif">
    ${block(0,0,560,height+5,'white',0)}${block(24,25,5,23,green,2)}${words(39,44,fit(a.title,24),20,green,650)}${content}</svg>`;
  return card(svg,save('下载 PNG','png')+save('下载 SVG','svg'));
}
document.addEventListener('click',async e=>{
  const b=e.target.closest('[data-download]'),file=b?.closest('.officeFile');if(!file)return;
  const ext=b.dataset.download;
  const url=(value,type)=>URL.createObjectURL(new Blob([value],{type}));
  const link=document.createElement('a');
  link.download=(file.dataset.filename||'任务驿站').replace(/[^\p{L}\p{N} _-]/gu,'').slice(0,60)+'.'+ext;
  let src;
  try{
    if(ext==='xlsx'||ext==='docx'){
      b.disabled=true;
      const res=await fetch('/api/office',{method:'POST',headers:{'Content-Type':'application/json','X-Soluna':'1'},
        body:JSON.stringify({asUser:me.id,id:file.dataset.thread,revision:Number(file.dataset.revision)})});
      if(!res.ok)return notify((await res.json()).error||'下载失败，请重试。');
      link.href=URL.createObjectURL(await res.blob());
    }else if(ext==='txt')link.href=url('\ufeff'+file.querySelector('.rawTurn').textContent,'text/plain;charset=utf-8');
    else{
      const svg=file.querySelector('svg');
      src=url(new XMLSerializer().serializeToString(svg),'image/svg+xml;charset=utf-8');
      if(ext==='svg')link.href=src;
      else{
        const img=new Image();img.src=src;await img.decode();
        const c=document.createElement('canvas');c.width=img.naturalWidth*2;c.height=img.naturalHeight*2;
        c.getContext('2d').drawImage(img,0,0,c.width,c.height);
        link.href=URL.createObjectURL(await new Promise(done=>c.toBlob(done,'image/png')));
      }
    }
    link.click();
  }catch{notify('下载失败，请重试。')}
  finally{b.disabled=false;setTimeout(()=>{if(src)URL.revokeObjectURL(src);if(link.href)URL.revokeObjectURL(link.href)},30000)}
});
