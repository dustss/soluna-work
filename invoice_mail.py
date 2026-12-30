"""Short-lived mail worker. Confidential inputs arrive on stdin only."""
import datetime as dt
import hashlib
import imaplib
import json
import os
from pathlib import Path
import re
import shutil
import smtplib
import sqlite3
import ssl
import sys
import tempfile
import time
import zipfile
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from email.utils import formatdate, make_msgid, parseaddr

IMAP = "imap.exmail.qq.com"
SMTP = "smtp.exmail.qq.com"
TZ = dt.timezone(dt.timedelta(hours=8))
MAX_MAIL = 40 * 1024 * 1024
BATCH = 60


def clean(name):
    value = re.sub(r'[\x00-\x1f\x7f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]', '_', str(name))
    return value.strip(" .")[:100]


def received_at(info):
    # Use server receipt time, never a sender-controlled Date header.
    stamp = imaplib.Internaldate2tuple(info)
    if not stamp:
        raise ValueError("date")
    return dt.datetime.fromtimestamp(time.mktime(stamp), TZ).isoformat(timespec="seconds")[:19]


def save_pdf(data, digest):
    dest = Path("pdf") / (digest + ".pdf")
    if dest.exists():
        if dest.stat().st_size != len(data) or hashlib.sha256(dest.read_bytes()).hexdigest() != digest:
            raise OSError("file")
        return
    if shutil.disk_usage("pdf").free < 3 * 1024**3 + len(data):
        raise OSError("space")
    with tempfile.NamedTemporaryFile(dir="pdf", delete=False) as tmp:
        try:
            tmp.write(data)
            tmp.flush()
            os.fsync(tmp.fileno())
            os.link(tmp.name, dest)
        finally:
            os.unlink(tmp.name)


def archive(db, raw, received, account):
    msg = BytesParser(policy=policy.default).parsebytes(raw)
    sender = clean(parseaddr(str(msg.get("From", "")))[1]) or "未知发件人"
    added = duplicates = invalid = 0
    for part in msg.walk():
        if part.is_multipart():
            continue
        name = str(part.get_filename() or "")
        if not name.lower().endswith(".pdf") and part.get_content_type() != "application/pdf":
            continue
        data = part.get_payload(decode=True)
        if not data or not data.lstrip().startswith(b"%PDF-") or b"%%EOF" not in data[-4096:]:
            invalid += 1
            continue
        digest = hashlib.sha256(data).hexdigest()
        name = (clean(re.sub(r"(?i)\.pdf$", "", name))[:58] or "电子发票") + ".pdf"
        save_pdf(data, digest)
        inserted = db.execute("""INSERT INTO pdfs(received,sender,name,bytes,sha,account)
            VALUES (?,?,?,?,?,?) ON CONFLICT(sha) DO NOTHING""",
                              (received, sender, name, len(data), digest, account)).rowcount
        added += inserted
        duplicates += 1 - inserted
    return added, duplicates, invalid


def fetch(client, uid):
    code, rows = client.uid("FETCH", uid, "(RFC822.SIZE INTERNALDATE)")
    if code != "OK" or not rows or not isinstance(rows[0], bytes):
        raise imaplib.IMAP4.abort("metadata")
    match = re.search(rb"RFC822\.SIZE (\d+)", rows[0])
    if not match:
        raise imaplib.IMAP4.abort("size")
    if int(match[1]) > MAX_MAIL:
        return None, None
    at = received_at(rows[0])
    code, rows = client.uid("FETCH", uid, "(BODY.PEEK[])")
    if code != "OK" or not rows or not isinstance(rows[0], tuple) or not rows[0][1]:
        raise imaplib.IMAP4.abort("body")
    return rows[0][1], at


def sync(client, db, account):
    validity = client.response("UIDVALIDITY")[1][0]
    if not validity or not validity.isdigit():
        raise imaplib.IMAP4.abort("uidvalidity")
    box = account.lower() + "/" + validity.decode("ascii")
    code, rows = client.uid("SEARCH", None, "ALL")
    if code != "OK" or not rows or not isinstance(rows[0], bytes):
        raise imaplib.IMAP4.abort("search")
    seen = {row[0] for row in db.execute("SELECT uid FROM scanned WHERE box=?", (box,))}
    pending = [int(uid) for uid in rows[0].split() if int(uid) not in seen]
    count = added = duplicates = skipped = 0
    for uid in sorted(pending, reverse=True)[:BATCH]:
        raw, at = fetch(client, str(uid))
        with db:
            a, dup, bad = 0, 0, 1
            if raw:
                try:
                    a, dup, bad = archive(db, raw, at, account)
                except (ValueError, TypeError, RecursionError, LookupError, IndexError):
                    # A malformed MIME message must not prevent later mail being collected.
                    bad = 1
            db.execute("INSERT INTO scanned(box,uid,skipped) VALUES(?,?,?)", (box, uid, bad))
        added += a
        duplicates += dup
        skipped += bad
        count += 1
    return dict(added=added, duplicates=duplicates, skipped=skipped, count=count, left=len(pending)-count)


def incoming(job, db):
    with imaplib.IMAP4_SSL(IMAP, 993, ssl_context=ssl.create_default_context(), timeout=18) as client:
        client.login(job["address"], job["secret"])
        if client.select("INBOX", readonly=True)[0] != "OK":
            raise imaplib.IMAP4.error("inbox")
        return sync(client, db, job["address"]) if job["action"] == "sync" else {}


def send_parts(client, job, db):
    parts = job["parts"]
    for index, part in enumerate(parts, 1):
        msg = EmailMessage(policy=policy.SMTP)
        msg["From"] = job["address"]
        msg["To"] = job["to"]
        msg["Subject"] = "电子发票 · 共%d份" % len(part) + (
            "（第%d/%d封）" % (index, len(parts)) if len(parts) > 1 else "")
        msg["Date"] = formatdate(localtime=False, usegmt=True)
        msg["Message-ID"] = make_msgid(domain=job["address"].split("@")[1])
        msg.set_content("您好，随信附上本次选中的电子发票原件，请查收。")
        for item in part:
            data = (Path("pdf") / (item["sha"] + ".pdf")).read_bytes()
            if hashlib.sha256(data).hexdigest() != item["sha"]:
                raise OSError("changed")
            msg.add_attachment(data, maintype="application", subtype="pdf", filename=item["file"])
        client.send_message(msg, from_addr=job["address"], to_addrs=[job["to"]])
        # Count only accepted SMTP transactions. Never auto-retry ambiguous sends.
        with db:
            db.execute("UPDATE deliveries SET done=?, sent=sent+? WHERE id=?",
                       (index, len(part), job["delivery"]))
    return {}


def outgoing(job, db):
    client = smtplib.SMTP_SSL(SMTP, 465, context=ssl.create_default_context(), timeout=25)
    try:
        client.login(job["address"], job["secret"])
        return send_parts(client, job, db) if job["action"] == "send" else {}
    finally:
        try:
            client.quit()
        except OSError:
            client.close()


def run(job):
    if job["action"] == "zip":
        with zipfile.ZipFile(sys.stdout.buffer, "w", allowZip64=True) as out:
            for item in job["items"]:
                out.write(Path("pdf") / (item["sha"] + ".pdf"), item["month"] + "/" + item["file"])
        return
    with sqlite3.connect("archive.sqlite", timeout=5) as db:
        if job["action"] == "send":
            return outgoing(job, db)
        result = incoming(job, db)
        if job["action"] == "verify":
            try:
                outgoing(job, db)
                result["smtp"] = True
            except (OSError, smtplib.SMTPException):
                result["smtp"] = False
        return result


if __name__ == "__main__":
    os.umask(0o077)
    job = json.load(sys.stdin)
    try:
        reply = run(job)
    except (imaplib.IMAP4.abort, TimeoutError, ConnectionError, ssl.SSLError):
        reply = {"error": "connection"}
    except (imaplib.IMAP4.error, smtplib.SMTPAuthenticationError):
        reply = {"error": "login"}
    except smtplib.SMTPException:
        reply = {"error": "smtp"}
    except (OSError, sqlite3.Error):
        reply = {"error": "storage"}
    except Exception:
        reply = {"error": "worker"}
    if job["action"] == "zip":
        sys.exit(0 if reply is None else 1)
    print(json.dumps(reply))
