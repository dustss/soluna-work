"""Python mail worker adapter used exclusively by isolated, temporary test sites."""
import imaplib
import io
import base64
import zipfile
from pathlib import Path
import json
import runpy
import smtplib
import socket
import sys
from email.message import EmailMessage
from unittest.mock import patch


class Inbox:
    def __init__(self, host, port, **opts):
        assert host == 'imap.exmail.qq.com' and port == 993 and opts['ssl_context'].check_hostname

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def login(self, user, secret):
        if user != 'inbox@example.test' or secret != 'offline-pass-value':
            raise imaplib.IMAP4.error("bad password " + secret)

    def select(self, name, readonly):
        assert name == 'INBOX' and readonly
        return 'OK', []

    def response(self, arg):
        assert arg == 'UIDVALIDITY'
        return arg, [Path('epoch').read_bytes() if Path('epoch').exists() else b'3']

    def uid(self, command, uid, arg):
        if command == 'SEARCH':
            assert arg.startswith('UID ') and arg.endswith(':*')
            first=int(arg[4:-2])
            last=int(Path('mail-tail').read_text()) if Path('mail-tail').exists() else 5
            with open('search.log','a') as log:
                log.write(str(first)+'\n')
            # IMAP may still return the final UID for a reversed range.
            return 'OK', [' '.join(str(n) for n in range(min(first,last),last+1)).encode()]
        assert command == 'FETCH'
        if arg == '(BODYSTRUCTURE INTERNALDATE)':
            with open('fetched.log','a') as log:
                log.write(uid+'\n')
        if arg == '(BODYSTRUCTURE INTERNALDATE)':
            if uid!='3':
                return 'NO', []
            return 'OK', [(b'7 (BODYSTRUCTURE ((("TEXT" "PLAIN")("TEXT" "HTML") "ALTERNATIVE")'
                           b'("APPLICATION" "XML")("APPLICATION" "PDF" ("NAME" {6}', b'test()'),
                          b'))("APPLICATION" "PDF") "MIXED") INTERNALDATE "01-Dec-2026 18:30:00 +0000")']
        if uid=='3':
            if arg.startswith('(BODY.PEEK[HEADER]'):
                keys=['HEADER','1.1.MIME','1.2.MIME','2.MIME','3.MIME','4.MIME']
                values=[b'From: issuer3@example.test\r\nSubject: message',b'Content-Type: text/plain',
                        b'Content-Type: text/html',b'Content-Type: application/xml; name="invoice.xml"',
                        b'Content-Type: application/pdf; name="invoice.PDF"\r\nContent-Transfer-Encoding: base64',
                        b'Content-Type: application/pdf; name="itinerary.pdf"']
                assert arg=='('+' '.join('BODY.PEEK['+k+']' for k in keys)+')'
                return 'OK',[(b'7 (BODY['+k.encode()+b'] {100}',v+b'\r\n\r\n') for k,v in zip(keys,values)]
            # No whole-message fetch or downloads of the XML, body, or trip.
            assert arg=='(BODY.PEEK[3])',arg
            return 'OK',[(b'7 (BODY[3] {64}',base64.b64encode(b'%PDF-1.7\n4\n%%EOF\n'))]
        if arg == '(RFC822.SIZE INTERNALDATE)':
            size = b'100000'
            month = b'Nov' if uid == '1' else b'Dec'
            return 'OK', [b'7 (RFC822.SIZE ' + size + b' INTERNALDATE "01-' + month + b'-2026 18:30:00 +0000")']
        assert arg == '(BODY.PEEK[])'
        msg = EmailMessage()
        msg['From'] = 'issuer' + uid + '@example.test'
        msg.set_content('confidential body')
        if uid in ('4','7'):
            png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aRcAAAAASUVORK5CYII='
            msg.set_content('请查看 https://example.test/receipt?id=9。')
            msg.add_alternative('<a href="https://example.test/view?n=1&amp;a=2">下载</a>'
                                '<a href="javascript:alert(1)">拒绝</a>'
                                '<img src="data:image/png;base64,' + png + '">'
                                '<img src="cid:other"><img src="https://example.test/picture">'
                                '<img width="1" src="https://example.test/pixel">', subtype='html')
            msg.get_payload()[-1].add_related(base64.b64decode(png)+b'\0', maintype='image', subtype='png', cid='<other>')
            return 'OK', [(b'MSG', msg.as_bytes())]
        if uid in ('5','6'):
            if uid == '6':
                msg.set_content('访问 https://example.test/receipt?id=9。')
                msg.add_attachment(b'<xml/>',maintype='application',subtype='xml',filename='renamed.xml')
                msg.add_attachment(b'<new/>',maintype='application',subtype='xml',filename='invoice.xml')
                msg.add_attachment(b'%PDF-1.7\n'+ '报销单.pdf'.encode()+b'\n%%EOF\n',maintype='application',subtype='pdf',filename='另一份报销单.pdf')
                return 'OK', [(b'MSG',msg.as_bytes())]
            msg.set_content('访问 https://example.test/receipt?id=9。')
            msg.add_attachment(b'<xml/>', maintype='application', subtype='xml', filename='invoice.xml')
            for name in ['滴滴出行行程单.pdf', '报销单.pdf']:
                msg.add_attachment(b'%PDF-1.7\n' + name.encode() + b'\n%%EOF\n', maintype='application', subtype='pdf', filename=name)
            msg.add_attachment(b'other', maintype='application', subtype='zip', filename='demo.zip')
            msg.add_attachment(b'invalid', maintype='application', subtype='pdf', filename='broken.pdf')
            return 'OK', [(b'MSG', msg.as_bytes())]
        msg.set_content('https://example.test/never-archive')
        msg.add_alternative('<img src="https://example.test/qrcode-forbidden.png">',subtype='html')
        msg.add_attachment(b'skip', maintype='application', subtype='xml', filename='skip.xml')
        msg.add_attachment(b'%PDF-1.7\n9\n%%EOF\n', maintype='application', subtype='pdf', filename='滴滴行程单.pdf')
        msg.add_attachment(b'GIF89a-skip', maintype='image', subtype='gif', filename='skip.gif')
        for i in ([0, 1] if uid == '1' else [2, 3, 4] if uid == '2' else [4]):
            msg.add_attachment(b'%PDF-1.7\n' + str(i).encode() + b'\n%%EOF\n',
                               maintype='application', subtype='octet-stream', filename='../电子发票.PDF')
        msg.add_attachment(b'do-not-store', maintype='application', subtype='octet-stream', filename='skip.ofd')
        return 'OK', [(b'MSG', msg.as_bytes())]


class Outbox:
    def __init__(self, host, port, **opts):
        assert host == 'smtp.exmail.qq.com' and port == 465 and opts['context'].check_hostname
        self.calls = 0

    def login(self, user, secret):
        assert user == 'inbox@example.test' and secret == 'offline-pass-value'

    def send_message(self, msg, from_addr, to_addrs):
        assert to_addrs == [msg["To"]] and from_addr == 'inbox@example.test'
        assert msg['To'] in ('dest@example.test', 'partial@example.test')
        assert 'confidential' not in msg.get_body().get_content()
        attachments = list(msg.iter_attachments())
        assert all('/' not in p.get_filename() for p in attachments)
        if msg['To'] == 'dest@example.test':
            assert len(attachments) == 1 and attachments[0].get_content_type() == 'application/zip'
            with zipfile.ZipFile(io.BytesIO(attachments[0].get_payload(decode=True))) as z:
                assert all(i.compress_type == zipfile.ZIP_DEFLATED and i.filename.endswith('.pdf') for i in z.infolist())
                assert all('68.50元_' in name for name in z.namelist())
                payloads = [z.read(n).decode() for n in z.namelist()]
        else:
            assert all(p.get_content_type() == 'application/pdf' for p in attachments)
            payloads = [p.get_payload(decode=True).decode() for p in attachments]
        self.calls += 1
        if self.calls == 2 and msg['To'] == 'partial@example.test':
            raise smtplib.SMTPDataError(552, b'denied')
        with open('sent.jsonl', 'a') as log:
            log.write(json.dumps([msg["To"], payloads]) + '\n')

    def quit(self):
        pass


assert sys.argv[-1].endswith('/invoice_mail.py')
sys.path.insert(0, str(Path(sys.argv[-1]).parent))
import invoice_content
from invoice_pdf import fields
import invoice_sources
import invoice_review

original_inspect = invoice_review.inspect_batch

def audit_document(path):
    raw = path.read_bytes()
    return raw.split(b"\n",2)[2].decode().split("%%EOF")[0] if raw.startswith(b'%PDF-1.7\naudit\n') else ''


def test_inspect(job):
    results = original_inspect(job)['results']
    for i, row in enumerate(job['items']):
        path = invoice_content.file_path('pdf', row['sha'])
        if path.exists() and (text := audit_document(path)):
            results[i] = invoice_review.evidence(text,row,job['buyer'])
    return {'results':results}


def classify(path, name):
    if text := audit_document(path):
        return fields(text,name)
    value = path.read_bytes().splitlines()[1].decode()
    if value.startswith("reissued"):
        amount = "80.00" if value.endswith("conflict") else "68.50"
        return fields("电子发票 发票号码：01234567890123456789 开票日期：2026年11月1日\n"
                      "*运输服务*网约车\n价税合计 （小写）￥" + amount, name)
    return fields("电子发票 发票号码：1234567" + value + " 开票日期：2026年11月1日\n"
                  "*运输服务*网约车\n合计 ¥65.00 ¥3.50\n价税合计 （小写）￥68.50", name)


def portal(link, site, method="GET", body=None):
    assert site == 'merchant.example.test' and link.startswith('https://merchant.example.test/')
    path = link.split('.test/', 1)[1]
    with open('portal.log', 'a') as f:
        f.write(method + " " + path + "\n")
    if path.startswith('download/'):
        return '', b'%PDF-1.7\n8\n%%EOF\n'
    if path == 'invoice/view':
        return '', b'<a href="/download/one.pdf">PDF</a>'
    if path == 'invoice/verify':
        return '', '请填写验证码'.encode()
    if method == 'GET' and path.startswith('invoice/apply'):
        order = path.split('/')[-1]
        return '', ('<form action="/invoice/issue" method="post">申请开票<input name="orderId" type="hidden" value="'+
                     order+'"><input name="buyerName"><input name="taxId"><input name="email"></form>').encode()
    assert method == "POST" and path == "invoice/issue"
    from urllib.parse import parse_qs
    posted = parse_qs(body.decode())
    assert posted['buyerName'] == ['测试购方有限公司'] and posted['taxId'] == ['T'*18]
    assert posted['email'] == ['inbox@example.test']
    if posted['orderId'] == ['order2']:
        raise TimeoutError()
    return '', b'%PDF-1.7\n9\n%%EOF\n'


def remote(url):
    assert url == 'https://example.test/picture'
    return b'GIF89a' + b'\x00' * 12


with patch.object(invoice_review,'inspect_batch',test_inspect), patch.object(invoice_sources, 'request', portal), patch.object(invoice_content, 'classify', classify), patch.object(invoice_content, 'load_remote', remote), \
        patch.object(socket, 'create_connection', side_effect=AssertionError), \
        patch.object(imaplib, 'IMAP4_SSL', Inbox), patch.object(smtplib, 'SMTP_SSL', Outbox):
    runpy.run_path(sys.argv[-1], run_name='__main__')
