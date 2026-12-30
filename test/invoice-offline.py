"""Python mail worker adapter used exclusively by isolated, temporary test sites."""
import imaplib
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
        return arg, [b'3']

    def uid(self, command, uid, arg):
        if command == 'SEARCH':
            assert arg == 'ALL'
            return 'OK', [b'1 2 3 4']
        assert command == 'FETCH'
        if arg == '(RFC822.SIZE INTERNALDATE)':
            size = b'50000000' if uid == '4' else b'100000'
            month = b'Nov' if uid == '1' else b'Dec'
            return 'OK', [b'7 (RFC822.SIZE ' + size + b' INTERNALDATE "01-' + month + b'-2026 18:30:00 +0000")']
        assert arg == '(BODY.PEEK[])'
        msg = EmailMessage()
        msg['From'] = 'issuer' + uid + '@example.test'
        msg.set_content('confidential body')
        msg.add_attachment(b'other', maintype='application', subtype='zip', filename='demo.zip')
        for i in ([0, 1] if uid == '1' else [2, 3, 4] if uid == '2' else [4]):
            msg.add_attachment(b'%PDF-1.7\n' + str(i).encode() + b'\n%%EOF\n',
                               maintype='application', subtype='octet-stream', filename='../电子发票.PDF')
        msg.add_attachment(b'invalid', maintype='application', subtype='pdf', filename='broken.pdf')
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
        assert all(p.get_content_type() == 'application/pdf' for p in msg.iter_attachments())
        assert all('/' not in p.get_filename() for p in msg.iter_attachments())
        self.calls += 1
        if self.calls == 2 and msg['To'] == 'partial@example.test':
            raise smtplib.SMTPDataError(552, b'denied')
        with open('sent.jsonl', 'a') as log:
            log.write(json.dumps([msg["To"], [p.get_payload(decode=True).decode() for p in msg.iter_attachments()]]) + '\n')

    def quit(self):
        pass


assert sys.argv[-1].endswith('/invoice_mail.py')
with patch.object(socket, 'create_connection', side_effect=AssertionError), \
        patch.object(imaplib, 'IMAP4_SSL', Inbox), patch.object(smtplib, 'SMTP_SSL', Outbox):
    runpy.run_path(sys.argv[-1], run_name='__main__')
