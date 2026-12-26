"""Read bounded Office text from stdin. Never unpack files or follow links."""
from io import BytesIO
from zipfile import ZipFile
from xml.etree import ElementTree as ET
import re
import sys

budget = 12 * 1024 * 1024
size = 0
out = []


def xml(name):
    global budget
    item = book.getinfo(name)
    budget -= item.file_size
    if budget < 0:
        raise ValueError("expanded file too large")
    data = book.read(item)
    if b"<!DOCTYPE" in data.upper() or b"<!ENTITY" in data.upper() or b"\x00" in data:
        raise ValueError("invalid document")
    return ET.fromstring(data)


def line(text):
    global size
    text = text.strip()
    if text:
        size += len(text) + 1
        if size > 60000:
            raise ValueError("text too long")
        out.append(text)


def strings(node):
    return "".join(x.text or "" for x in node.iterfind(".//{*}t"))


with ZipFile(BytesIO(sys.stdin.buffer.read(26 * 1024 * 1024))) as book:
    if len(book.infolist()) > 2000:
        raise ValueError("too many parts")
    if sys.argv[1] == "docx":
        for para in xml("word/document.xml").iterfind(".//{*}p"):
            line(strings(para))
    else:
        shared = []
        if "xl/sharedStrings.xml" in book.namelist():
            shared = [strings(s) for s in xml("xl/sharedStrings.xml").findall("{*}si")]
        for name in sorted(book.namelist()):
            if not re.fullmatch(r"xl/worksheets/sheet\d+\.xml", name):
                continue
            for row in xml(name).iterfind(".//{*}row"):
                values = []
                for cell in row.findall("{*}c"):
                    value = cell.findtext("{*}v") or ""
                    if cell.get("t") == "s":
                        value = shared[int(value)]
                    elif cell.get("t") == "inlineStr":
                        value = strings(cell)
                    values.append(value)
                line("\t".join(values))
sys.stdout.buffer.write("\n".join(out).encode("utf-8"))
