"""Classify archived sources locally. Network work requires an owner-approved site."""
import collections
import hashlib
import http.client
import ipaddress
import json
import re
import socket
import ssl
import subprocess
import sys
import time
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import quote, unquote, urlencode, urljoin, urlsplit

from invoice_content import file_path, is_pdf, public_url, upload_pdf

MAX_PDF = 25 * 1024**2
MAX_PAGE = 1024**2
SENSITIVE = re.compile(r"unsubscribe|logout|退订|注销|修改密码|删除|支付|(?:^|[/_.-])(?:pay|delete|remove|confirm|submit|cancel|accept|reject)(?:[/_.?=&-]|$)", re.I)
PDF = re.compile(r"\.pdf\b|(?:filetype|format|type)=pdf\b|下载(?:电子)?发票|发票下载|下载PDF|download(?:invoice|pdf)|fpdownload", re.I)
APPLY = re.compile(r"申请开票|填写抬头|自助开票|立即开票|去开票|开具发票|(?:/|-)apply(?:[/?#.]|$)|invoice/scan|billing/apply", re.I)
RECEIVE = re.compile(r"发票|开票|取票|领票|fapiao|e-invoice|invoice|/receipt|/download", re.I)
TAX = re.compile(r"dppt\.[a-z]{2,20}\.chinatax\.gov\.cn")
SITE = re.compile(r"(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}")
STORE = "aliyun-finance-invoice-prd.oss-cn-shanghai.aliyuncs.com"
WECHAT = {"weixin.qq.com", "mp.weixin.qq.com", "work.weixin.qq.com"}
ARCHIVE = "SELECT e.*,w.mail_key,w.intent,w.state,w.link,w.site,w.checked,w.result_id FROM entries e JOIN invoice_work w ON w.item=e.id WHERE e.kind='other' "


def inspect_file(action, path):
    try:
        child = subprocess.run([sys.executable, "-I", "-B", str(Path(__file__).with_name("invoice_decode.py"))],
                               input=json.dumps({"action": action, "path": str(path)}).encode(),
                               timeout=9, check=True, capture_output=True)
        return json.loads(child.stdout)
    except (OSError, ValueError, subprocess.SubprocessError):
        return {"error": "本地解析超时或中断，请核对原件。"}


def suggest(db):
    pairs = collections.Counter()
    deadline = time.monotonic() + 15
    for row in db.execute("SELECT DISTINCT sha FROM entries WHERE kind='invoice' AND type='pdf' ORDER BY id DESC LIMIT 40"):
        candidate = inspect_file("buyer", file_path("pdf", row["sha"])).get("buyer")
        if candidate:
            pairs[tuple(candidate)] += 1
        if time.monotonic() >= deadline:
            break
    if len(pairs) == 1:
        (title, tax), n = pairs.most_common(1)[0]
        if n >= 2:
            return {"title": title, "tax": tax, "evidence": n}
    return {"title": "", "tax": "", "evidence": 0}


def host_of(link):
    if not public_url(link):
        return ""
    p = urlsplit(link)
    host = p.hostname or ""
    names = (host, host + ":443", host + ":8443") if TAX.fullmatch(host) else (host, host + ":443")
    if p.scheme != "https" or not SITE.fullmatch(host) or p.netloc.lower() not in names:
        return ""
    if SENSITIVE.search(unquote(p.path + "?" + p.query)):
        return ""
    return host


def route(link, intent="", qr=False):
    if not public_url(link):
        return "review", "二维码内容不是可打开的网址。", ""
    p = urlsplit(link)
    host = p.hostname
    path = unquote(p.path)
    text = path + "?" + unquote(p.query)
    if intent == "ignore" or SENSITIVE.search(text) or host in WECHAT:
        return "misc", "公众号、退订或非取票入口，未自动访问。", link
    if host == "t.aliyun.com" and intent != "get" and intent != "apply":
        return "review", "阿里云短链，需确认跳转目标。", link
    if TAX.fullmatch(host) and path.startswith("/v/"):
        return "get", "税务平台扫码入口，需核对是否提供 PDF。", link
    if intent == "apply" or APPLY.search(path):
        return "apply", "扫码开票入口，请核对商户和订单。", link
    if host == STORE and not path.lower().endswith(".pdf"):
        return "misc", "非 PDF 附件。", link
    if intent == "get" or PDF.search(text) or RECEIVE.search(path):
        return "get", "发票领取或下载入口。", link
    if qr:
        return "review", "已识别二维码网址，无法确认用途。", link
    return "misc", "普通网页或导航链接，未自动访问。", link


def classify(row):
    typ = row["type"]
    if typ == "link":
        if urlsplit(row["href"]).hostname == "t.aliyun.com" and not row["intent"] and not RECEIVE.search(row["subject"] or ""):
            return "misc", "非发票通知中的短链接。", row["href"]
        return route(row["href"], row["intent"])
    if typ == "remote":
        if re.search(r"二维码|qr[-_]?code|[/_-]qr[.?_/-]", row["href"], re.I):
            return "review", "二维码图片未缓存，请先保存预览。", ""
        return "misc", "普通外图或统计图片，未自动下载。", ""
    if typ != "image":
        if typ == "pdf" and "核对" in row["rule"]:
            return "review", "PDF 尚未确认为发票，请核对票面。", ""
        return "misc", row["rule"] or "其他附件", ""
    if row["bytes"] > 16 * 1024**2:
        return "review", "图片超过本地解码大小限制。", ""
    answer = inspect_file("qr", file_path(typ, row["sha"]))
    if answer.get("error"):
        return "review", answer["error"], ""
    codes = answer["codes"]
    if not codes:
        if row["bytes"] < 2048 and "二维码" not in row["rule"]:
            return "misc", "未检出二维码的小图。", ""
        return "review", "未读到二维码，请查看原图或上传 PDF。", ""
    if len(codes) != 1:
        return "review", "图片有多个二维码，请核对原图后选择。", ""
    if re.match(r"^\d\d,\d\d,", codes[0]):
        return "review", "票面查验码，不含取票网址。请取得原始 PDF。", ""
    return route(codes[0], qr=True)


class Stop(Exception):
    """Public, fixed messages only. Never persist tokens or untrusted page text."""


def request(link, site, method="GET", body=None):
    if not site or host_of(link) != site:
        raise Stop("只允许访问已授权的 HTTPS 原站。")
    if method == "POST" and (site in (STORE, "t.aliyun.com") or not body):
        raise Stop("该站点仅支持只读取票。")
    p = urlsplit(link)
    port = p.port or 443
    answers = socket.getaddrinfo(site, port, socket.AF_INET, socket.SOCK_STREAM)
    addresses = [ipaddress.ip_address(r[4][0]) for r in answers]
    if not addresses or any(not a.is_global or a.is_multicast or a.is_reserved for a in addresses):
        raise Stop("目标地址不符合公网访问要求。")
    client = http.client.HTTPSConnection(site, port=port, timeout=7, context=ssl.create_default_context())
    client._create_connection = lambda *_a, **_k: socket.create_connection((str(addresses[0]), port), timeout=7)
    headers = {"Accept": "text/html,application/xhtml+xml,application/pdf,*/*;q=0.8", "Accept-Encoding": "identity"}
    if body is not None:
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    try:
        target = (p.path or "/") + (("?" + p.query) if p.query else "")
        client.request(method, quote(target, safe="/?=%&+;:@,-.~!$()*'"), body, headers)
        res = client.getresponse()
        if res.status in (301, 302, 303, 307, 308) and res.getheader("Location"):
            return urljoin(link, res.getheader("Location")), b""
        if res.status in (401, 403):
            raise Stop("网站要求登录、验证或已拒绝访问。")
        if res.status in (404, 410):
            raise Stop("取票地址已失效或文件不存在。")
        if res.status != 200:
            raise Stop("取票网站返回 HTTP %d。" % res.status)
        if method == "HEAD":
            return "", b""
        first = res.read(1024)
        limit = MAX_PDF if first.lstrip().startswith(b"%PDF-") else MAX_PAGE
        if res.length is not None and res.length + len(first) > limit:
            raise Stop("文件或页面超过大小限制。")
        data = first + res.read(limit + 1 - len(first))
        if len(data) > limit:
            raise Stop("文件或页面超过大小限制。")
        return "", data
    finally:
        client.close()


def fetch(link, site):
    for _ in range(4):
        target, data = request(link, site)
        if not target:
            return link, data
        if host_of(target) != site:
            raise Stop("网页跳转到其他站点，需在原站核对。")
        link = target
    raise Stop("网页重定向次数过多。")


class Page(HTMLParser):
    """Read visible cues and plain form controls. Never execute third-party scripts."""
    def __init__(self, base, data):
        super().__init__()
        self.base, self.links, self.forms = base, [], []
        self.form = self.anchor = None
        self.block = 0
        self.words = []
        if not data or b"\x00" in data[:1024]:
            raise Stop("返回内容不是可读取的 PDF 或网页。")
        try:
            self.feed(data.decode("utf-8"))
        except UnicodeDecodeError:
            self.feed(data.decode("gb18030", "replace"))
        self.text = re.sub(r"\s+", "", "".join(self.words))
        if re.search(r"(?:链接|二维码|地址).{0,5}(?:过期|失效)|已作废", self.text):
            raise Stop("页面提示链接失效或已过期。")
        if re.search(r"验证码|人机验证|滑块验证|请登录|登录后|微信内打开|请使用微信", self.text):
            raise Stop("网站需要登录、微信或验证码，请本人完成。")

    def handle_starttag(self, tag, attrs):
        a = {k: v or "" for k, v in attrs}
        if tag in ("script", "style", "template", "noscript"):
            self.block += 1
        if self.block:
            return
        if tag == "a" and a.get("href"):
            self.anchor = [urljoin(self.base, a["href"]), a.get("title", "")]
            self.links.append(self.anchor)
        if tag == "form":
            self.form = [a, []]
            self.forms.append(self.form)
        if self.form and tag in ("input", "select", "textarea", "button"):
            self.form[1].append((tag, a))

    def handle_data(self, data):
        if not self.block:
            self.words.append(data)
            if self.anchor:
                self.anchor[1] += data

    def handle_endtag(self, tag):
        if tag in ("script", "style", "template", "noscript"):
            self.block = max(0, self.block - 1)
        if tag == "a":
            self.anchor = None
        if tag == "form":
            self.form = None

    def pdf(self, site):
        choices = {url for url, label in self.links if host_of(url) == site and
                   (PDF.search(unquote(url)) or re.search(r"PDF", label, re.I)) and
                   not re.search("申请|开具|开票|XML|OFD", label, re.I)}
        if len(choices) > 1:
            raise Stop("页面有多份 PDF，请打开原站选择对应发票。")
        return next(iter(choices), None)

    def fields(self, site):
        if not self.forms or site in ("t.aliyun.com", STORE):
            return None
        if len(self.forms) != 1 or not APPLY.search(self.text):
            return None
        meta, controls = self.forms[0]
        dest = urljoin(self.base, meta.get("action", ""))
        if meta.get("method", "").lower() != "post" or host_of(dest) != site or not RECEIVE.search(unquote(urlsplit(dest).path)):
            return None
        if re.search(r"同意|条款|支付|授权扣款|专用发票|登录|本人确认|已开票|已开具|红冲", self.text):
            return None
        values, names, order = {}, {}, ""
        for tag, a in controls:
            key = a.get("name", "")
            typ = a.get("type", "submit" if tag == "button" else "text").lower()
            if typ == "submit" and not key and "formaction" not in a:
                continue
            if (tag != "input" or "disabled" in a or "readonly" in a or "form" in a
                    or not re.fullmatch("[A-Za-z0-9_-]{1,48}", key) or key in values or key in names.values()):
                return None
            name = key.replace("_", "").replace("-", "").lower()
            if typ == "hidden":
                if name not in ("csrftoken", "csrf", "token", "orderno", "orderid", "nonce", "requestid"):
                    return None
                values[key] = a.get("value", "")
                if not values[key] or len(values[key]) > 1024:
                    return None
                if name in ("orderno", "orderid"):
                    order = values[key]
                continue
            if typ not in ("text", "email"):
                return None
            if name in ("buyertitle", "invoicetitle", "buyername", "companyname", "companytitle", "purchasername"):
                field = "title"
            elif name in ("taxno", "taxnumber", "taxid", "buyertaxno", "buyertaxid", "taxpayerid", "taxpayerno", "nsrsbh"):
                field = "tax"
            elif name in ("email", "mail", "buyeremail", "receivermail", "receiveremail"):
                field = "email"
            else:
                return None
            if field in names or a.get("value"):
                return None
            names[field] = key
        if not {"title", "tax"} <= names.keys() or not re.fullmatch(r"[\w.-]{1,80}", order):
            return None
        return {"destination": dest, "fixed": values, "fields": names, "order": order}


def save_pdf(db, source, data):
    if not is_pdf(data):
        raise Stop("下载内容不是完整的 PDF。")
    result = upload_pdf(db, data, {"name": "在线领取.pdf", "bytes": len(data)}, origin=source)
    if "error" in result:
        raise Stop({"notInvoice": "PDF 未识别为电子发票，或该文件已被删除。",
                    "ignored": "此前已删除的文件，未重新归档。",
                    "invoiceConflict": "同票号的日期或金额不一致，请核对原件。"
                   }.get(result["error"], "无法归档这份 PDF。"))
    return ("done", "此票已归档，已关联原件。" if result["duplicate"] else "已下载、命名并归档。", result["id"])


def record(db, row, state, detail, link, result=None, attempted=False):
    site = host_of(link) if state in ("get", "apply", "review") else ""
    with db:
        db.execute("""UPDATE invoice_work SET state=?,detail=?,link=?,site=?,result_id=?,checked=?
                      WHERE item=? AND EXISTS(SELECT 1 FROM entries WHERE id=? AND kind='other' AND rev=?)""",
                   (state, detail, link, site, result, int(attempted), row["id"], row["id"], row["rev"]))


def retrieve(db, row, sites):
    link, site = row["link"], row["site"]
    if site == "t.aliyun.com":
        if not re.fullmatch(r"/[a-zA-Z0-9]{6,14}", urlsplit(link).path):
            raise Stop("不支持的阿里云短链格式。")
        target, _ = request(link, site, "HEAD")
        if not target:
            raise Stop("阿里云短链没有返回明确的目标地址。")
        if host_of(target) != STORE:
            raise Stop("短链跳转目标不是阿里云发票文件站，请在原站核对。")
        suffix = urlsplit(target).path.lower()
        if not suffix.endswith(".pdf"):
            record(db, row, "misc", "阿里云非 PDF 附件，仅保留原链接。", link, attempted=True)
            return
        if STORE not in sites:
            record(db, row, "get", "请同时授权阿里云发票文件站。", link)
            return
        # Re-resolve the original short link on retry. Never persist an OSS signature.
        _, data = fetch(target, STORE)
        state, detail, target_id = save_pdf(db, row, data)
        record(db, row, state, detail, link, target_id, True)
        return
    if site == STORE and not urlsplit(link).path.lower().endswith(".pdf"):
        raise Stop("非 PDF 文件，未下载。")
    page, data = fetch(link, site)
    if not is_pdf(data):
        if b"%PDF-" in data[:24]:
            raise Stop("网站返回的 PDF 文件不完整。")
        parsed = Page(page, data)
        address = parsed.pdf(site)
        if address:
            _, data = fetch(address, site)
        elif parsed.fields(site):
            record(db, row, "apply", "可自动填表，提交前请核对订单和购方信息。", link, attempted=True)
            return
        elif APPLY.search(parsed.text) or row["state"] == "apply":
            record(db, row, "apply", "该开票页需要在原站操作，可使用保存的抬头。", link, attempted=True)
            return
        elif TAX.fullmatch(site):
            raise Stop("税务平台未直接提供 PDF，请在原站完成验证或开票。")
        elif b"<script" in data.lower():
            raise Stop("原站需要运行网页脚本，请打开原站办理。")
        else:
            raise Stop("未找到可直接下载的 PDF，可能需要登录或在原站操作。")
    state, detail, target = save_pdf(db, row, data)
    record(db, row, state, detail, link, target, True)


def process_one(db, row, sites):
    try:
        retrieve(db, row, sites)
    except Stop as e:
        record(db, row, "review", str(e), row["link"], attempted=True)
    except TimeoutError:
        record(db, row, "review", "访问取票网站超时，可稍后重试。", row["link"], attempted=True)
    except ssl.SSLError:
        record(db, row, "review", "无法建立可信的 HTTPS 连接，未下载文件。", row["link"], attempted=True)
    except (OSError, http.client.HTTPException, ValueError):
        record(db, row, "review", "连接失败或响应不完整，请核对原站后重试。", row["link"], attempted=True)


def form(db, row, job):
    if job["action"] == "form":
        page, data = fetch(row["link"], row["site"])
        proposal = Page(page, data).fields(row["site"])
        if not proposal:
            raise Stop("无可安全预填的表单，请到原站办理。")
        return {"proposal": proposal}
    proposal = job["proposal"]
    values = dict(proposal["fixed"])
    for field, key in proposal["fields"].items():
        values[key] = job["values"][field]
    fingerprint = hashlib.sha256((row["site"] + "\n" + proposal["order"]).encode()).hexdigest()
    # Record an intent *before* a single POST. Even a process crash must not cause an automatic replay.
    with db:
        if not db.execute("INSERT OR IGNORE INTO invoice_requests(fingerprint,item) VALUES(?,?)",
                          (fingerprint, row["id"])).rowcount:
            raise Stop("该订单有提交记录，请在商户处核对，勿重复开票。")
        db.execute("UPDATE invoice_work SET state='pending',checked=1,detail='已开始提交，请先到原站核对结果，勿重复申请。' WHERE item=?", (row["id"],))
    state, detail, result = "pending", "提交后未得到明确回执，请在原站核对，勿重复申请。", None
    try:
        target, data = request(proposal["destination"], row["site"], "POST", urlencode(values).encode())
        if is_pdf(data):
            state, detail, result = save_pdf(db, row, data)
        elif not target and data:
            parsed = Page(proposal["destination"], data)
            pdf = parsed.pdf(row["site"])
            if pdf:
                state, detail, result = save_pdf(db, row, fetch(pdf, row["site"])[1])
            elif re.search(r"申请成功|提交成功|开票成功|已发送至", parsed.text):
                detail = "商户已接收，请等待发票邮件或到原站取票。"
    except Stop as err:
        detail = "已尝试提交。" + str(err) + "请在原站核对，勿重复申请。"
    except (OSError, ValueError, http.client.HTTPException):
        detail = "提交时连接中断或响应异常，可能已受理。请在原站核对，勿重复申请。"
    record(db, row, state, detail, row["link"], result, True)
    return {"detail": detail, "state": state}


def process(db, job):
    action = job["action"]
    if action == "buyer":
        return suggest(db)
    sites = set(job.get("sites", []))
    if action in ("form", "issue"):
        row = db.execute(ARCHIVE + " AND item=?", (job["id"],)).fetchone()
        if (not row or row["state"] != "apply" or not row["site"] or (row["account"] or "").lower() != job["account"]
                or row["site"] not in sites or row["link"] != job["link"]):
            return {"error": "sourceChanged"}
        try:
            return form(db, row, job)
        except Stop as err:
            return {"refused": str(err)}
    with db:
        db.execute("""INSERT OR IGNORE INTO invoice_work(item) SELECT id FROM entries e
                      WHERE kind='other' AND rule<>'待分类' AND NOT EXISTS(SELECT 1 FROM invoice_work w WHERE w.item=e.id)""")
    deadline = time.monotonic() + 65
    ids = job.get("ids", [])
    count = 0
    if not ids:
        fresh = db.execute(ARCHIVE + " AND w.state='new' ORDER BY e.id LIMIT 100").fetchall()
        for row in fresh:
            if time.monotonic() >= deadline:
                break
            try:
                state, detail, link = classify(row)
            except (ValueError, OSError, UnicodeError):
                state, detail, link = "review", "资料内容异常，请核对原件。", ""
            record(db, row, state, detail, link)
            count += 1
    queued = False
    if sites:
        where = " AND lower(e.account)=? AND w.site IN (SELECT value FROM json_each(?))"
        args = [job["account"], json.dumps(sorted(sites))]
        if STORE not in sites and not ids:
            where += " AND NOT (site='t.aliyun.com' AND w.state='get' AND w.detail='请同时授权阿里云发票文件站。')"
        if ids:
            where += " AND item IN (SELECT value FROM json_each(?)) AND w.state IN ('get','apply','review')"
            args.append(json.dumps(ids))
        else:
            where += " AND checked=0 AND (w.state IN ('get','apply') OR (site='t.aliyun.com' AND w.state='review'))"
        rows = db.execute(ARCHIVE + where + " ORDER BY item LIMIT 51", args).fetchall()
        for index, row in enumerate(rows):
            if index >= 50 or time.monotonic() >= deadline:
                queued = True
                break
            done = db.execute("""SELECT result_id FROM invoice_work w JOIN entries e ON e.id=w.result_id
                                 WHERE w.link=? AND w.state='done' AND e.kind='invoice'""", (row["link"],)).fetchone()
            if done:
                record(db, row, "done", "相同链接已归档，已关联原件。", row["link"], done[0], True)
            else:
                record(db, row, "review", "网站访问中断时请核对后重试。", row["link"], attempted=True)
                process_one(db, row, sites)
            count += 1
    fresh_remaining = db.execute("SELECT 1 FROM invoice_work WHERE state='new' LIMIT 1").fetchone()
    return {"count": count, "more": not ids and (queued or bool(fresh_remaining))}
