"""Mailbox archive: keep file bytes, never render mail HTML or execute an attachment."""
import base64
import errno
import binascii
import hashlib
import http.client
import ipaddress
import json
import mimetypes
import os
import re
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
import time
from email.utils import parseaddr
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit, urljoin, quote

from invoice_pdf import fields

MAX_IMAGE = 10 * 1024**2


def clean(name):
    name = re.sub(r'[\x00-\x1f\x7f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]', '_', str(name))
    return name.strip(" .")[:110]


def safe_name(name):
    name = clean(name)
    if len(name.encode()) > 202:
        name = name.encode()[:177].decode(errors='ignore')+'_'+name[-6:]
    return name


def public_url(raw):
    try:
        s = raw.strip()
        if len(s) > 16384 or re.search(r"[\x00-\x20\\\x7f]", s):
            return ""
        p = urlsplit(s)
        if p.scheme in ("https","http") and p.hostname and not p.username and "@" not in p.netloc and p.port != 0:
            return s
    except (ValueError, UnicodeError):
        pass
    return ""


def image_type(data):
    for sig,mime in [(b'\x89PNG\r\n\x1a\n','png'),(b'\xff\xd8\xff','jpeg'),(b'GIF87a','gif'),
                     (b'GIF89a','gif'),(b'BM','bmp'),(b'\x00\x00\x01\x00','x-icon')]:
        if data.startswith(sig):
            return 'image/'+mime
    if data.startswith(b'RIFF') and data[8:12] == b'WEBP':
        return 'image/webp'
    if data[4:12] in (b'ftypavif', b'ftypavis'):
        return 'image/avif'
    return ''


def load_remote(url):
    # Only fetch an image, never a linked portal. Revalidate redirects and use
    # the checked address for the socket, retaining hostname verification for TLS.
    for _ in range(3):
        if not public_url(url):
            return None
        p=urlsplit(url)
        host=p.hostname.encode("idna").decode()
        port=443 if p.scheme=="https" else 80
        if p.port not in (None,port) or not re.fullmatch(r'[A-Za-z0-9.-]{1,253}',host):
            return None
        ips=[a[4][0] for a in socket.getaddrinfo(host,port,socket.AF_INET,socket.SOCK_STREAM)]
        if not ips or any(not ipaddress.ip_address(i).is_global or ipaddress.ip_address(i).is_multicast for i in ips):
            return None
        conn=(http.client.HTTPSConnection(host,timeout=5,context=ssl.create_default_context()) if port==443
              else http.client.HTTPConnection(host,timeout=5))
        conn._create_connection=lambda _addr,*args,**kw: socket.create_connection((ips[0],port),timeout=5)
        try:
            target=(p.path or '/') + (('?'+p.query) if p.query else '')
            conn.request("GET",quote(target,safe="/?=%&+;:@,-.~!$()*'"),headers={'Accept':'image/*'})
            res=conn.getresponse()
            if res.status in (301,302,303,307,308) and res.getheader('Location'):
                url=urljoin(url,res.getheader("Location"))
                continue
            if res.status==200:
                data=res.read(MAX_IMAGE+1)
                if len(data)<=MAX_IMAGE and image_type(data):
                    return data
        finally:
            conn.close()
        return None


class Body(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.links={}
        self.intent={}
        self.anchor=''
        self.images=[]
        self.blocked=0

    def handle_starttag(self,tag,attrs):
        a=dict(attrs)
        if tag in ('script','style','head'):
            self.blocked+=1
        if self.blocked:
            return
        if tag in ('a','area') and a.get('href'):
            self.add(a['href'])
            self.anchor=public_url(a['href'])
            self.hint(a.get('title') or '')
        if tag=='img' and a.get('src'):
            if str(a.get("width")) in ("0","1","1px") or str(a.get("height")) in ("0","1","1px"):
                return
            label=' '.join(a.get(k) or '' for k in ('alt','id','title','class'))
            self.hint(label)
            self.images.append((a['src'].strip(),label))

    def hint(self,label):
        if not self.anchor:
            return
        if re.search('退订|取消订阅|营销|广告|unsubscribe',label,re.I):
            self.intent[self.anchor]='ignore'
        elif self.intent.get(self.anchor)!='ignore':
            if re.search('申请开票|去开票|填写抬头|自助开票|立即开票',label):
                self.intent[self.anchor]='apply'
            elif re.search('PDF|下载发票|领取发票|查看发票|取票|下载电子票',label,re.I):
                self.intent[self.anchor]='get'

    def handle_endtag(self,tag):
        if tag in ('a','area'):
            self.anchor=''
        if tag in ('script','style','head'):
            self.blocked=max(0,self.blocked-1)

    def handle_data(self,text):
        if not self.blocked:
            self.hint(text)
            for hit in re.findall(r'https?://[^\s<>"\u3000\u3001\u3002\uff0c\uff09\uff1b]+',text,re.I):
                self.add(hit.rstrip(').,;!'))

    def add(self,text):
        url=public_url(text)
        if url:
            self.links[url]=True


def file_path(typ,digest):
    if not re.fullmatch('[a-f0-9]{64}',digest):
        raise ValueError("bad digest")
    return Path("pdf")/(digest+".pdf") if typ=="pdf" else Path("objects")/digest


def save_file(data,typ,digest=None):
    digest=digest or hashlib.sha256(data).hexdigest()
    dest=file_path(typ,digest)
    if dest.exists():
        if dest.stat().st_size != len(data) or hashlib.sha256(dest.read_bytes()).hexdigest()!=digest:
            raise OSError(errno.EIO,"file")
        return digest
    if shutil.disk_usage(dest.parent).free < 3 * 1024**3 + len(data):
        raise OSError(errno.ENOSPC,"space")
    with tempfile.NamedTemporaryFile(dir=dest.parent,delete=False) as tmp:
        try:
            tmp.write(data)
            tmp.flush()
            os.fsync(tmp.fileno())
            try:
                os.link(tmp.name,dest)
            except FileExistsError:
                # The mailbox worker and a manual upload may finish together.
                if hashlib.sha256(dest.read_bytes()).hexdigest()!=digest:
                    raise OSError(errno.EIO,"file")
        finally:
            os.unlink(tmp.name)
    return digest


def classify(path,name):
    try:
        job=json.dumps(dict(path=str(path),name=name)).encode()
        result=subprocess.run([sys.executable,"-I","-B",str(Path(__file__).with_name("invoice_pdf.py"))],
                              input=job,capture_output=True,timeout=7,check=True)
        return json.loads(result.stdout)
    except (ValueError,OSError,subprocess.SubprocessError):
        return fields("",name)


def name_for(row):
    if row['kind']!='invoice':
        return row['name']
    return '_'.join((row['category'] or '类目待核对',row['issued'] or '日期待核对',
                     (row['amount']+'元') if row['amount'] else '金额待核对',
                     row['number'] or ('编号'+str(row['id']))))+'.pdf'


def assign(db,key,result):
    values=[result.get(k,'') for k in ('kind','rule','category','issued','amount','number')]
    db.execute("UPDATE entries SET kind=?,rule=?,category=?,issued=?,amount=?,number=? WHERE id=? AND rule='待分类'",
               (*values,key))
    row=db.execute("SELECT * FROM entries WHERE id=?",(key,)).fetchone()
    db.execute('UPDATE entries SET filename=? WHERE id=?',(name_for(row),key))


def upgrade(db):
    count=0
    for row in db.execute("SELECT * FROM entries WHERE rule='待分类'").fetchall():
        result=classify(file_path('pdf',row['sha']),row['name'])
        with db:
            assign(db,row['id'],result)
        count+=1
    return {"upgraded":count}


def cache_picture(db,key):
    row=db.execute("SELECT href FROM entries WHERE id=? AND type='remote'",(key,)).fetchone()
    if not row:
        return {"error":"image"}
    try:
        data=load_remote(row['href'])
    except (OSError,ValueError,http.client.HTTPException):
        data=None
    if not data:
        return {"error":"image"}
    digest=save_file(data,"image")
    mime=image_type(data)
    name='邮件图片_'+str(key)+(mimetypes.guess_extension(mime) or '.png')
    with db:
        # A shared picture may have several source URLs. Retain each reference.
        db.execute("""UPDATE entries SET type='image',mime=?,sha=?,name=?,filename=?,bytes=?,rule='邮件图片',rev=rev+1
                      WHERE id=? AND type='remote'""",(mime,digest,name,name,len(data),key))
    return {"id":key}


def parts(message):
    if message.get_content_type()=='message/rfc822' or message.get_content_disposition()=='attachment' or not message.is_multipart():
        yield message
    else:
        for child in message.iter_parts():
            yield from parts(child)


def is_pdf(data):
    return data[:1024].lstrip().startswith(b'%PDF-') and b'%%EOF' in data[-4096:]


def ignored(db, source):
    return db.execute("SELECT 1 FROM ignored_sources WHERE source=?", (source,)).fetchone() is not None


def save_entry(db, data, name, typ, mime, rule, received, sender, account, subject='', href='', classification=None):
    """Mail and uploads share immutable blobs, classification and name assignment."""
    digest=hashlib.sha256(data).hexdigest()
    source=hashlib.sha256((('link:' if typ=='link' else 'remote:')+href).encode()).hexdigest() if href else digest
    # Explicit uploads remain possible. Only automated imports are suppressed.
    if account and (ignored(db,source) or (href and typ=="image" and ignored(db,digest))):
        return None,False
    save_file(data,typ,digest)
    name=safe_name(name) or "邮件附件"
    existing=db.execute("SELECT id,subject,received,sender FROM entries WHERE source=? OR (sha=? AND type=?) LIMIT 1",
                        (source,digest,typ)).fetchone()
    if existing:
        if account and typ=="pdf" and not existing["subject"] and received==existing["received"] and sender==existing["sender"]:
            with db:
                db.execute("""UPDATE entries SET subject=?,name=?,filename=CASE WHEN kind='other' THEN ? ELSE filename END
                              WHERE id=? AND account=? AND rev=0""",(subject,name,name,existing["id"],account))
        return existing["id"],True
    result=classification or (classify(file_path(typ,digest),name) if typ=='pdf' else None)
    with db:
        inserted=db.execute("""INSERT INTO entries(received,sender,name,filename,bytes,sha,account,type,mime,href,subject,kind,rule,source)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,'other',?,?) ON CONFLICT(source) DO NOTHING""",
            (received,sender,name,name,len(data),digest,account,typ,mime,href,subject,'待分类' if result else rule,source))
        if not inserted.rowcount:
            return db.execute("SELECT id FROM entries WHERE source=?",(source,)).fetchone()[0],True
        key=inserted.lastrowid
        if result:
            assign(db,key,result)
    return key,False


def upload_pdf(db, data, job, origin=None):
    if len(data)!=job["bytes"] or not is_pdf(data):
        return {"error":"invalidPdf"}
    name=safe_name(job["name"])
    result=pdf_result(db,data,name,from_mail=origin is not None)
    if origin is not None and result.get("kind")!="invoice":
        if result.get("ignored"):
            return {"error":"ignored"}
        return {"error":"noText" if result.get("noText") else "notInvoice"}
    with db:
        db.execute("BEGIN IMMEDIATE")
        # A platform may issue two distinct PDF exports of one invoice. Never
        # use the filename or an eight-digit number alone to suppress a file.
        if result.get("printed") and len(result.get("number",""))==20:
            rows=db.execute("""SELECT id,issued,amount FROM entries
                               WHERE type='pdf' AND kind='invoice' AND number=?""",(result["number"],)).fetchall()
            if rows:
                for row in rows:
                    if row["issued"] and row["amount"] and (row["issued"],row["amount"])==(result["issued"],result["amount"]):
                        return {"id":row["id"],"duplicate":True,"match":"invoice"}
                return {"error":"invoiceConflict"}
        if origin is not None:
            key,duplicate=save_entry(db,data,name,"pdf","application/pdf","待分类",origin["received"],origin["sender"],
                                     origin["account"],origin["subject"],classification=result)
            if not key:
                return {"error":"ignored"}
        else:
            key,duplicate=save_entry(db,data,name,"pdf","application/pdf","待分类",job["received"],"手动上传","",
                                     classification=result)
    return {"id":key,"duplicate":duplicate,"match":"content" if duplicate else "new"}


def pdf_result(db, data, name, from_mail=False):
    digest=hashlib.sha256(data).hexdigest()
    current=db.execute("SELECT kind,rule FROM entries WHERE sha=? AND type='pdf'", (digest,)).fetchone()
    if current:
        # A duplicate or a manually corrected invoice still takes priority
        # over all of the other attachments in this message.
        return dict(current)
    if from_mail and ignored(db,digest):
        return {"kind":"other","ignored":True}
    with tempfile.NamedTemporaryFile(dir='pdf') as tmp:
        tmp.write(data)
        tmp.flush()
        return classify(Path(tmp.name),name)


def archive(db, msg, received, account, candidates_only=False, mail_key=""):
    sender=clean(parseaddr(str(msg.get("From","")))[1]) or "未知发件人"
    subject=clean(msg.get("Subject",""))
    added=duplicates=invalid=excluded=0
    body=Body()
    def store(data,name,typ,mime,rule,href='',classification=None):
        nonlocal added,duplicates,excluded
        saved,duplicate=save_entry(db,data,name,typ,mime,rule,received,sender,account,subject,href,classification)
        if saved is None:
            excluded+=1
        elif duplicate:
            duplicates+=1
        else:
            added+=1
            if not bills and mail_key:
                with db:
                    db.execute("INSERT OR IGNORE INTO invoice_work(item,mail_key,intent) VALUES(?,?,?)",
                               (saved,mail_key,body.intent.get(href,'')))

    # Determine the policy for the whole message first, irrespective of
    # attachment order. Never store a companion file before seeing its PDF.
    documents=[]
    rest=[]
    for part in parts(msg):
        name=str(part.get_filename() or '')
        if not part.is_multipart() and (name.lower().endswith('.pdf') or part.get_content_type()=='application/pdf'):
            data=part.get_payload(decode=True)
            if data and is_pdf(data):
                name=name or '邮件附件.pdf'
                documents.append((data,name,pdf_result(db,data,name,from_mail=True)))
                continue
        rest.append(part)
    bills=[doc for doc in documents if doc[2]['kind']=='invoice']
    if not bills and candidates_only:
        return None
    for data,name,result in bills or documents:
        store(data,name,'pdf','application/pdf','待分类',classification=result)
    if bills:
        return added,duplicates,invalid,excluded

    for part in rest:
        mime=part.get_content_type()
        name=str(part.get_filename() or '')
        inline=part.get_content_disposition()=='inline' or bool(part.get('Content-ID'))
        if not name and part.get_content_disposition()!='attachment' and mime in ('text/plain','text/html'):
            try:
                text=part.get_content()
                if mime=='text/html':
                    body.feed(text)
                else:
                    body.handle_data(text)
            except (LookupError,ValueError,TypeError,AssertionError):
                invalid+=1
            continue
        if part.is_multipart():
            data=part.get_payload(0).as_bytes() if mime=='message/rfc822' else part.as_bytes()
        else:
            data=part.get_payload(decode=True)
        if data is None:
            invalid+=1
            continue
        if not name:
            name=('邮件图片' if mime.startswith('image/') else '邮件附件')+(mimetypes.guess_extension(mime) or '.bin')
        if image_type(data):
            store(data,name,'image',image_type(data),'正文图片' if inline else '图片附件')
        else:
            store(data,name,'file','application/octet-stream','其他附件')
    # Without a confirmed invoice, preserve links and pictures even if there are other attachments.
    # Preserve links as UTF-8 text for ZIP export. Never store HTML.
    for url in body.links:
        store((url+'\n').encode(),'邮件链接_'+urlsplit(url).hostname+'.txt','link','text/plain','正文链接',url)
    deadline=time.monotonic()+20
    for src,label in body.images:
        if src.lower().startswith("data:image/") and ';base64,' in src[:160]:
            try:
                data=base64.b64decode(src.split(',',1)[1])
                if image_type(data):
                    store(data,'正文图片'+(mimetypes.guess_extension(image_type(data)) or '.png'),'image',image_type(data),'正文图片')
            except (ValueError,binascii.Error):
                invalid+=1
        elif public_url(src):
            key=hashlib.sha256(('remote:'+src).encode()).hexdigest()
            if ignored(db,key):
                excluded+=1
                continue
            if db.execute('SELECT 1 FROM entries WHERE source=?',(key,)).fetchone():
                continue
            # Avoid loading arbitrary tracking images. A clearly labelled
            # QR is retained immediately; other images require a preview click.
            if time.monotonic()<deadline and re.search(r'二维码|扫码|qr[-_]?code|(?:^|[/_-])qr[.?_/-]',label+' '+src[:512],re.I):
                try:
                    data=load_remote(src)
                except (OSError,ValueError,http.client.HTTPException):
                    data=None
                if data:
                    store(data,'邮件二维码'+(mimetypes.guess_extension(image_type(data)) or '.png'),'image',image_type(data),'邮件二维码',src)
                    continue
            store((src+'\n').encode(),'外部图片_'+urlsplit(src).hostname+'.txt','remote','text/plain','外部图片',src)
    return added,duplicates,invalid,excluded
