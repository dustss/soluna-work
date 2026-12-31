"""Short-lived mail worker. Confidential inputs arrive on stdin only."""
import datetime as dt
import errno
import hashlib
import imaplib
import io
import json
import os
from pathlib import Path
import re
import smtplib
import sqlite3
import ssl
import sys
import time
import zipfile
from email import policy
from email.message import EmailMessage
from email.parser import BytesFeedParser
from email.utils import formatdate, make_msgid

sys.path.insert(0, str(Path(__file__).resolve().parent))
from invoice_content import archive, upgrade, cache_picture, file_path, upload_pdf
from invoice_parts import pdf_parts

IMAP = "imap.exmail.qq.com"
SMTP = "smtp.exmail.qq.com"
TZ = dt.timezone(dt.timedelta(hours=8))
CHUNK = 4 * 1024 * 1024
BATCH = 40


def received_at(info):
    # Use server receipt time, never a sender-controlled Date header.
    stamp = imaplib.Internaldate2tuple(info)
    if not stamp:
        raise ValueError("date")
    return dt.datetime.fromtimestamp(time.mktime(stamp), TZ).isoformat(timespec="seconds")[:19]


def fetch(client, uid):
    code, rows = client.uid("FETCH", uid, "(RFC822.SIZE INTERNALDATE)")
    if code != "OK" or not rows or not isinstance(rows[0], bytes):
        raise imaplib.IMAP4.abort("metadata")
    match = re.search(rb"RFC822\.SIZE (\d+)", rows[0])
    if not match:
        raise imaplib.IMAP4.abort("size")
    size = int(match[1])
    at = received_at(rows[0])
    parser = BytesFeedParser(policy=policy.default)
    offset = 0
    while offset < size:
        arg = "(BODY.PEEK[]<%d.%d>)" % (offset, CHUNK) if size > CHUNK else "(BODY.PEEK[])"
        code, rows = client.uid("FETCH", uid, arg)
        if code != "OK" or not rows or not isinstance(rows[0], tuple) or not rows[0][1]:
            raise imaplib.IMAP4.abort("body")
        data = rows[0][1]
        parser.feed(data)
        offset += len(data)
        if size <= CHUNK:
            break
    return parser.close(), at


def sync(client, db, account):
    validity = client.response("UIDVALIDITY")[1][0]
    if not validity or not validity.isdigit():
        raise imaplib.IMAP4.abort("uidvalidity")
    box = account.lower() + "/" + validity.decode("ascii")
    # Never replay a mailbox. A UID belongs to one account and UIDVALIDITY.
    # A changed namespace cannot safely be compared with the previous one.
    row = db.execute("SELECT last_uid FROM mail_progress WHERE box=?", (box,)).fetchone()
    if row is None:
        prefix = account.lower() + "/"
        if db.execute("SELECT 1 FROM mail_progress WHERE substr(box,1,?)=? LIMIT 1",
                      (len(prefix), prefix)).fetchone():
            return {"error": "mailboxReset"}
        # Earlier releases recorded the newest messages first. Keep gaps open
        # for unfinished batches while honoring both sets of completed UIDs.
        summary = db.execute("""SELECT count(*),max(uid) FROM (
            SELECT uid FROM scanned WHERE box=? UNION SELECT uid FROM mail_scans WHERE box=?)""",
            (box, box)).fetchone()
        if not summary[0]:
            for table in ("mail_scans", "scanned"):
                if db.execute("SELECT 1 FROM "+table+" WHERE substr(box,1,?)=? LIMIT 1",
                              (len(prefix), prefix)).fetchone():
                    return {"error": "mailboxReset"}
        last = summary[0] if summary[0] == summary[1] else 0
        with db:
            db.execute("INSERT INTO mail_progress(box,last_uid) VALUES(?,?)", (box, last))
    else:
        last = row[0]
    seen = {r[0] for r in db.execute("""SELECT uid FROM scanned WHERE box=? AND uid>?
                  UNION SELECT uid FROM mail_scans WHERE box=? AND uid>?""", (box,last,box,last))}
    code, rows = client.uid("SEARCH", None, "UID %d:*" % (last+1))
    if code != "OK" or not rows or not isinstance(rows[0], bytes):
        raise imaplib.IMAP4.abort("search")
    # Some servers return the last UID for N:* even when N exceeds the tail.
    pending = sorted(uid for uid in set(map(int, rows[0].split())) if uid > last and uid not in seen)
    count = added = duplicates = skipped = selective = ignored = 0
    for uid in pending[:BATCH]:
        a, dup, bad, excluded = 0, 0, 1, 0
        try:
            candidate = pdf_parts(client, str(uid))
            result = None
            if candidate:
                msg, info = candidate
                result = archive(db, msg, received_at(info), account, candidates_only=True)
            if result is None:
                msg, at = fetch(client, str(uid))
                mail_key = hashlib.sha256((box + "/" + str(uid)).encode()).hexdigest()
                result = archive(db, msg, at, account, mail_key=mail_key)
            else:
                selective += 1
            a, dup, bad, excluded = result
        except (ValueError, TypeError, RecursionError, LookupError, IndexError):
            # A malformed MIME message must not prevent later mail being collected.
            bad = 1
        with db:
            db.execute("INSERT INTO mail_scans(box,uid,skipped) VALUES(?,?,?)", (box, uid, bad))
            db.execute("UPDATE mail_progress SET last_uid=? WHERE box=?", (uid, box))
        ignored += excluded
        added += a
        duplicates += dup
        skipped += bad
        count += 1
    if seen and len(pending) <= BATCH:
        with db:
            db.execute("UPDATE mail_progress SET last_uid=max(last_uid,?) WHERE box=?", (max(seen),box))
    return dict(added=added, duplicates=duplicates, skipped=skipped, ignored=ignored,
                count=count, selective=selective, left=len(pending)-count)


def incoming(job, db):
    with imaplib.IMAP4_SSL(IMAP, 993, ssl_context=ssl.create_default_context(), timeout=18) as client:
        client.login(job["address"], job["secret"])
        if client.select("INBOX", readonly=True)[0] != "OK":
            raise imaplib.IMAP4.error("inbox")
        return sync(client, db, job["address"]) if job["action"] == "sync" else {}


def write_zip(output, items):
    mixed = any(item["kind"] != "invoice" for item in items)
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6, allowZip64=True) as out:
        for item in items:
            folder = ("电子发票/" if item["kind"] == "invoice" else "非电子发票/") if mixed else ""
            path = file_path(item["type"], item["sha"])
            digest = hashlib.sha256()
            with path.open("rb") as src, out.open(folder + item["month"] + "/" + item["file"], "w",
                                                  force_zip64=item["bytes"] >= 2**31) as dest:
                for chunk in iter(lambda: src.read(256 * 1024), b""):
                    digest.update(chunk)
                    dest.write(chunk)
            if digest.hexdigest() != item["sha"]:
                raise OSError("changed")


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
        if job["packed"]:
            output = io.BytesIO()
            write_zip(output, part)
            title = "电子发票_%d份_%02d.zip" % (len(part), index)
            msg.add_attachment(output.getvalue(), maintype="application", subtype="zip", filename=title)
        else:
            for item in part:
                data = file_path("pdf", item["sha"]).read_bytes()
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
    if job["action"] == "audit":
        from invoice_review import inspect_batch
        return inspect_batch(job)
    if job["action"] == "zip":
        write_zip(sys.stdout.buffer, job["items"])
        return
    with sqlite3.connect("archive.sqlite", timeout=5) as db:
        db.row_factory = sqlite3.Row
        if job["action"] in ("sources", "buyer", "form", "issue"):
            from invoice_sources import process
            return process(db, job)
        if job["action"] == "upload":
            return upload_pdf(db, sys.stdin.buffer.read(job["bytes"] + 1), job)
        if job["action"] == "upgrade":
            return upgrade(db)
        if job["action"] == "image":
            return cache_picture(db, job["id"])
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
    # One line of trusted job metadata, then the raw PDF for manual uploads only.
    job = json.loads(sys.stdin.buffer.readline())
    try:
        reply = run(job)
    except (imaplib.IMAP4.abort, TimeoutError, ConnectionError, ssl.SSLError):
        reply = {"error": "connection"}
    except (imaplib.IMAP4.error, smtplib.SMTPAuthenticationError):
        reply = {"error": "login"}
    except smtplib.SMTPException:
        reply = {"error": "smtp"}
    except OSError as e:
        code = {errno.ENOSPC: "full", errno.EACCES: "readOnly", errno.EROFS: "readOnly",
                errno.EPERM: "readOnly", errno.EIO: "integrity"}.get(e.errno, "write")
        reply = {"error": code if job["action"] == "upload" else "storage"}
    except sqlite3.Error as e:
        code = {"SQLITE_FULL": "full", "SQLITE_READONLY": "readOnly", "SQLITE_BUSY": "busy",
                "SQLITE_LOCKED": "busy"}.get(getattr(e, "sqlite_errorname", ""), "index")
        reply = {"error": code if job["action"] == "upload" else "storage"}
    except Exception:
        reply = {"error": "pdfProcess" if job["action"] == "upload" else "worker"}
    if job["action"] == "zip":
        sys.exit(0 if reply is None else 1)
    print(json.dumps(reply))
