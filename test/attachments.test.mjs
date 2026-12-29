import {test} from 'node:test';
import assert from 'node:assert/strict';
import attachments from '../web/attachments.js';
import limits from '../web/upload-limits.js';
import {readFileSync} from 'node:fs';

test('附件按整批计算，单个或六个合计恰好 200 MB 可提交，超一字节或第七个拦截',()=>{
  const max=200*1024**2;
  const exceeds=(...sizes)=>limits.exceeded(sizes.map(size=>({size})));
  assert.equal(exceeds(max),false);
  assert.equal(exceeds(max+1),true);
  assert.equal(exceeds(max-5,1,1,1,1,1),false);
  assert.equal(exceeds(max-4,1,1,1,1,1),true);
  assert.equal(exceeds(1,1,1,1,1,1,1),true);
  assert.match(limits.summary,/6 个附件.*200 MB/);
  const caddy=readFileSync(new URL('../ops/Caddyfile',import.meta.url),'utf8');
  assert.match(caddy,/@attachments path \/api\/action \/api\/files \/api\/issues \/api\/issues\/preview/);
  const cap=caddy.match(/request_body @attachments \{\s+max_size (\d+)\s+\}/);
  assert.equal(Number(cap[1]),max+1024**2);
});

test('完整路径保留引号内部的空格、中文和文件名，支持 Finder、终端和本地文件 URI',()=>{
  const file='/Users/sample/Library/Containers/Example/Data/Caches/Files/month/batch/聊天 记录.zip';
  for(const value of [file," '"+file+"'\n",'"'+file+'"',file.replace(' ','\\ '),'file://'+encodeURI(file)]){
    const path=attachments.parse(value);
    assert.equal(path.parts.join(path.separator),file);
    assert.equal(path.name,'聊天 记录.zip');
  }
  assert.equal(attachments.parse("'/Users/sample/Desk/O'\\''Brien.txt'").name,"O'Brien.txt");
  for(const value of ['"C:\\Demo Files\\资料 表.pdf"','file:///C:/Demo%20Files/资料%20表.pdf']){
    const path=attachments.parse(value);
    assert.deepEqual(path.parts,['C:','Demo Files','资料 表.pdf']);
    assert.equal(path.separator,'\\');
  }
  assert.equal(attachments.parse('/example/files/README',true).name,'README');
});

test('不把普通说明、链接、混合文本、远端地址或越界路径用作本地查找',()=>{
  for(const text of ['正文','见 /Users/demo/文件.zip','/api/files/2.zip','/Users/demo/工作计划',
    '/Users/demo/test.zip\n请核对','https://example.org/my.doc','file://remote/tmp/a.zip',
    '/tmp/dir/../a.zip','/tmp//a.zip','file:///tmp/%2E%2E/a.zip','file:///tmp/%2f.zip',
    '/tmp/dir/./a.zip','file:///tmp/%zz.zip','/Users/demo/','C:\\a\\..\\b.zip']){
    assert.equal(attachments.parse(text),null,text);
  }
});
