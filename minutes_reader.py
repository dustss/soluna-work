"""Read only the labelled meeting tables from an XLSX stream. No file extraction or recalculation."""
from datetime import date, timedelta
from io import BytesIO
import base64
import json
import posixpath
import re
import sys
from xml.etree import ElementTree as ET
from zipfile import ZipFile


def guard(ok):
    if not ok:
        raise ValueError("Unsupported meeting workbook")


def xml(path):
    guard(path in paths and path.startswith("xl/"))
    data = book.read(path)
    guard(len(data) <= 12_000_000 and b"\x00" not in data and not re.search(br"<!DOCTYPE|<!ENTITY", data, re.I))
    root = ET.fromstring(data)
    for node in root.iter():
        node.tag = node.tag.split("}")[-1]
        node.attrib = {key.split("}")[-1]: v for key, v in node.attrib.items()}
    return root


def rels(path):
    folder, file = posixpath.split(path)
    rel = posixpath.join(folder, "_rels", file + ".rels")
    if rel not in paths:
        return {}
    return {r.get("Id"): posixpath.normpath(posixpath.join(folder, r.get("Target"))).lstrip("/")
            for r in xml(rel) if r.get("TargetMode") != "External"}


def label(n):
    result = ""
    while n > 0:
        n, ch = divmod(n - 1, 26)
        result = chr(ch + 65) + result
    return result


def words(node):
    return "".join(part.text or "" for part in node.findall("t") + node.findall("r/t"))


def value(c):
    raw = c.findtext("v") or ""
    kind = c.get("t", "n")
    if kind == "s" and raw:
        return strings[int(raw)]
    if kind == "inlineStr":
        return words(c.find("is"))
    if kind == "b":
        return raw == "1"
    if kind == "n" and raw:
        num = float(raw)
        if int(c.get("s", "0")) in dates and 0 < num < 2958465:
            return (epoch + timedelta(days=num)).isoformat()
        return int(num) if num.is_integer() else num
    return raw


def text(v):
    return "" if v is None else str(v).strip()


def pics(root, path, sheet):
    anchors = {}
    links = rels(path)
    for drawing in root.findall("drawing"):
        target = links.get(drawing.get("id"))
        if not target:
            continue
        media = rels(target)
        for anchor in xml(target):
            image = anchor.find(".//blip")
            if image is None or image.get("embed") not in media:
                continue
            name = media[image.get("embed")]
            guard(name.startswith("xl/") and name in paths and len(pictures) < 80)
            row = int(anchor.findtext("from/row") or -1) + 1
            col = label(int(anchor.findtext("from/col") or 0) + 1)
            data = book.read(name)
            guard(len(data) <= 6_000_000)
            number = len(pictures) + 1
            pictures.append(dict(number=number, sheet=sheet, cell=col+str(row), name=posixpath.basename(name),
                                 data=base64.b64encode(data).decode("ascii")))
            anchors.setdefault(row, []).append(number)
    return anchors


def read_sheet(sheet, path):
    name = sheet.get("name")
    root = xml(path)
    images = pics(root, path, name)
    hidden = sheet.get("state", "visible") != "visible"
    cells, flags, formulas = {}, set(), set()
    for r in root.findall("sheetData/row"):
        n = int(r.get("r"))
        if r.get("hidden") in ("1","true"):
            flags.add(n)
        row = {}
        for c in r.findall("c"):
            col = re.fullmatch(r"([A-Z]+)\d+", c.get("r")).group(1)
            v = value(c)
            if c.find("f") is not None:
                formulas.add(n)
            if text(v):
                guard(len(text(v)) <= 32767)
                row[col] = v
        if row:
            cells[n] = row
    # Only carry down values across explicit vertical merges, never across a blank separator.
    merged = {}
    for span in root.findall("mergeCells/mergeCell"):
        m = re.fullmatch(r"([A-Z]+)(\d+):\1(\d+)", span.get("ref"))
        if m:
            col, first, last = m.groups()
            guard(int(last)-int(first) <= 10000 and len(merged) < 50000)
            for n in range(int(first)+1, int(last)+1):
                merged[n,col] = cells.get(int(first), {}).get(col)
    headers, titles, scraps = {}, 0, 0
    for n in sorted(set(cells) | set(images)):
        row = cells.get(n, {})
        head = {re.sub(r"\s+", "", text(v)): col for col,v in row.items()}
        find = lambda *keys: next((head[k] for k in keys if k in head), None)
        task = find("要做的事", "问题", "任务名称", "工作事项", "任务", "事项")
        if task and find("状态","进度","完成时限","截止时间","截止日期","负责人","责任人","岗位"):
            headers = dict(title=task, team=find("岗位","部门","组别"), owner=find("责任人","解决人","负责人"),
                           due=find("完成时限","截止时间","截止日期"), status=find("状态","进度","任务状态"),
                           detail=find("详情","详细说明","备注","任务详情"), seq=find("序号","编号"))
            continue
        if not headers:
            continue
        def field(k):
            col = headers[k]
            return text(row.get(col, merged.get((n,col)) if k in ("team","owner","due") else None))
        title = field("title")
        # Ignore numbering scaffolds, empty merged cells and section headings.
        if not title and not any(c != headers["seq"] for c in row) and n not in images:
            continue
        actual = {k:field(k) for k in ("team","owner","due","status","detail")}
        extras = [dict(cell=c+str(n),body=text(v)) for c,v in row.items() if c not in headers.values()]
        notes = ([dict(cell=headers["detail"]+str(n),body=actual["detail"])] if actual["detail"] else []) + extras
        if not title:
            scraps += 1
        else:
            titles += 1
        flags_row = []
        if hidden or n in flags:
            flags_row.append("隐藏")
        if n in formulas:
            flags_row.append("公式缓存")
        if re.search(r"保密|打码|机密|敏感", " ".join(map(text,row.values()))):
            flags_row.append("保密")
        if n in images:
            flags_row.append("图片锚点")
        if actual["status"] not in ("已完成","进行中","未开始") and title:
            flags_row.append("状态待核")
        if not title:
            flags_row.append("无标题")
        records.append(dict(sheet=name,row=n,title=title,**actual,flags=flags_row,notes=notes,
                            pictures=images.get(n,[]),cells=row))
        guard(len(records)<=3000)
    sheets.append(dict(name=name,count=titles,unmatched=scraps))


def parse(data):
    global book, paths, strings, dates, epoch, records, pictures, sheets
    book = ZipFile(BytesIO(data))
    paths = set(book.namelist())
    guard(len(paths)==len(book.infolist())<=2000 and sum(f.file_size for f in book.infolist())<=40_000_000)
    guard(not any(p.endswith("vbaProject.bin") for p in paths))
    path = "xl/workbook.xml"
    root = xml(path)
    prop = root.find("workbookPr")
    epoch = date(1904,1,1) if prop is not None and prop.get("date1904") in ("1","true") else date(1899,12,30)
    strings = [words(s) for s in xml("xl/sharedStrings.xml").findall("si")] if "xl/sharedStrings.xml" in paths else []
    dates = set()
    if "xl/styles.xml" in paths:
        style = xml("xl/styles.xml")
        formats = {f.get("numFmtId"):f.get("formatCode","") for f in style.findall("numFmts/numFmt")}
        for i,xf in enumerate(style.findall("cellXfs/xf")):
            fmt = xf.get("numFmtId","0")
            if int(fmt) in (14,15,16,17,22,27,28,29,30,31,34,35,36,50,51,52,53,54,57,58) or re.search("yy|dd",formats.get(fmt,""),re.I):
                dates.add(i)
    records,pictures,sheets = [],[],[]
    links = rels(path)
    for sheet in root.findall("sheets/sheet"):
        read_sheet(sheet,links[sheet.get("id")])
    return dict(sheets=sheets,rows=records,pictures=pictures)


if __name__=="__main__":
    try:
        result=parse(sys.stdin.buffer.read(12_000_001))
        sys.stdout.write(json.dumps(result, ensure_ascii=False, allow_nan=False))
    except Exception:
        sys.exit(2)
