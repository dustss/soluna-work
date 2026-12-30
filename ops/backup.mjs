import {DatabaseSync,backup} from 'node:sqlite';
import {mkdirSync,opendirSync,unlinkSync,readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
process.umask(0o077);
const dir=process.env.WORK_DIR||'.local/live';
const backups=join(dir,'snapshot');
mkdirSync(backups,{recursive:true,mode:0o700});
const source=new DatabaseSync(join(dir,'work.sqlite'),{readOnly:true});
const name=join(backups,new Date().toISOString().replace(/:/g,'-')+'.sqlite');
await backup(source,name);source.close();
const db=new DatabaseSync(name,{readOnly:true});
if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('Snapshot error');
const tables=['attachments','issue_files','file_versions'].filter(name=>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
const missing=db.prepare(tables.map(name=>'SELECT key FROM '+name).join(' UNION '))
  .all().filter(f=>!existsSync(join(dir,'files',f.key))).length;
db.close();
if(missing)throw Error('Missing files');
console.log('Backup verified',createHash('sha256').update(readFileSync(name)).digest('hex').slice(0,10));
const invoice=join(dir,'invoices','archive.sqlite');
if(existsSync(invoice)){
 const source=new DatabaseSync(invoice,{readOnly:true});
 const copy=join(backups,'invoice-'+name.split('/').at(-1));
 await backup(source,copy);source.close();
 const archive=new DatabaseSync(copy,{readOnly:true});
 if(archive.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('Invoice snapshot error');
 const current=archive.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='entries'").get();
 const files=current?'SELECT sha,type FROM entries':"SELECT sha,'pdf' type FROM pdfs";
 for(const {sha,type} of archive.prepare(files).iterate()){
   const path=type==='pdf'?join('pdf',sha+'.pdf'):join('objects',sha);
   if(!existsSync(join(dir,'invoices',path)))throw Error('Missing archived file');
 }
 archive.close();
}
for await(const f of opendirSync(backups)){
 const base=f.name.replace(/^invoice-/,'');
 if(/^\d{4}-\d\d-\d\dT[\d.-]+Z\.sqlite$/.test(base)&&base.slice(0,10)<new Date(Date.now()-14*86400000).toISOString().slice(0,10))unlinkSync(join(backups,f.name));
}
