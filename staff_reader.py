"""Extract a single visible employee table. Read in memory, never evaluate cells."""
import csv
from decimal import Decimal, InvalidOperation
from io import BytesIO, StringIO
import json
import posixpath
import re
import sys
import unicodedata
from xml.etree import ElementTree as ET
from zipfile import ZipFile

def guard(ok):
    if not ok:
        raise ValueError()

def decode_csv(data):
    codecs = ['utf-16'] if data.startswith((b'\xff\xfe', b'\xfe\xff')) else ['utf-8-sig', 'gb18030']
    for codec in codecs:
        try:
            return data.decode(codec)
        except UnicodeError:
            pass
    raise ValueError()

def csv_rows(data):
    text = decode_csv(data)
    guard('\x00' not in text)
    sep = max((',', '\t', ';'), key=lambda c: text[:4096].count(c))
    for line, row in enumerate(csv.reader(StringIO(text, newline=''), delimiter=sep, strict=True), 1):
        guard(line <= 5000 and len(row) <= 512)
        yield line, dict(enumerate(row))

def words(node):
    return ''.join(e.text or '' for e in node.findall('t') + node.findall('r/t'))

def xlsx_tables(data):
    with ZipFile(BytesIO(data)) as z:
        files = z.infolist()
        paths = set(z.namelist())
        guard(len(files) <= 500 and len(paths) == len(files) and sum(e.file_size for e in files) <= 24*1024**2)
        def xml(path):
            guard(path in paths and path.startswith('xl/') and z.getinfo(path).file_size <= 8*1024**2)
            raw = z.read(path)
            guard(b'\x00' not in raw and not re.search(br'<!DOCTYPE|<!ENTITY', raw, re.I))
            root = ET.fromstring(raw)
            for el in root.iter():
                el.tag = el.tag.split('}')[-1]
                el.attrib = {k.split('}')[-1]: v for k,v in el.attrib.items()}
            return root
        rels = {e.get('Id'): posixpath.normpath(posixpath.join('xl', e.get('Target'))).lstrip('/')
                for e in xml('xl/_rels/workbook.xml.rels') if e.get('TargetMode') != 'External'}
        strings = [words(i) for i in xml('xl/sharedStrings.xml').findall('si')] if 'xl/sharedStrings.xml' in paths else []
        def cells(path):
            for index, row in enumerate(xml(path).findall('sheetData/row'), 1):
                guard(index <= 5000 and len(row) <= 512)
                if row.get('hidden') in ('1', 'true'):
                    continue
                values = {}
                for cell in row.findall('c'):
                    key = re.fullmatch(r'([A-Z]{1,3})[1-9]\d{0,6}', cell.get('r',''))[1]
                    guard(key not in values)
                    kind = cell.get('t','n')
                    value = cell.findtext('v') or ''
                    if cell.find('f') is not None or kind == 'e':
                        value = None
                    elif kind == 's':
                        guard(value.isdigit() and 0 <= int(value) < len(strings))
                        value = strings[int(value)]
                    elif kind == 'inlineStr':
                        value = words(cell.find('is'))
                    values[key] = value
                yield int(row.get('r', index)), values
        used = set()
        for sheet in xml('xl/workbook.xml').findall('sheets/sheet'):
            if sheet.get('state','visible') != 'visible':
                continue
            path = rels[sheet.get('id')]
            guard(path not in used and len(used)<20)
            used.add(path)
            if path.startswith('xl/worksheets/'):
                yield sheet.get('name','')[:60], cells(path)

aliases = {
    'name': {'姓名','员工姓名','成员姓名','真实姓名','姓名全称','名字','name','成员名称','姓名/name'},
    'login': {'手机','手机号','手机号码','移动电话','手机号码mobile','员工手机号','联系电话','电话号码','mobile','phone','mobilenumber','手机/手机号','手机/座机','手机号/mobile'},
    'team': {'部门','部门名称','所在部门','所属部门','部门或职能','部门路径','组织部门','组织架构','主部门','department','team'},
    'disabled': {'禁用状态','是否禁用'},
    'state': {'在职状态','员工状态','成员状态','在职情况','账号状态'},
}
def field(v):
    v = unicodedata.normalize('NFKC',v or '').lower()
    v = re.sub(r'\([^)]*\)|【[^】]*】|\[[^\]]*\]|\s|[*:]', '', v)
    return next((k for k, choices in aliases.items() if v in choices), None)

def number(v):
    v = unicodedata.normalize('NFKC', v).strip().removeprefix("'").strip()
    if v.isdigit():
        return v  # Preserve a literal 0086 country prefix.
    # Do not guess digits lost when a CSV displays rounded scientific notation.
    if re.fullmatch(r'\d{1,16}(?:\.\d{1,16})?(?:[Ee]\+?\d{1,2})?', v):
        try:
            n = Decimal(v)
            if n.as_tuple().exponent <= 0 and n == int(n):
                return str(int(n))
        except InvalidOperation:
            pass
    return v

def extract(tables):
    found = None
    rows = []
    for sheet, stream in tables:
        cols = {}
        for i,(line,row) in enumerate(stream):
            if not cols:
                if i >= 25:
                    break
                hits = [(field(v),k) for k,v in row.items() if v]
                if not {'name','login'}.issubset({key for key,_ in hits}):
                    continue
                if found is not None:
                    return {'error':'有多张员工表，请仅保留本次要导入的工作表。'}
                for key,k in hits:
                    if key:
                        if key in cols and key in ('name','login'):
                            return {'error':'姓名或手机号有多个候选列，请各保留一列。'}
                        cols.setdefault(key,k)
                found = sheet
                continue
            values = {k:row.get(c,'') for k,c in cols.items()}
            if all(v is not None and not v.strip() for k,v in values.items() if k in ('name','team','login')):
                continue
            if len(rows) >= 100:
                return {'error':'一次最多导入 100 名员工，请分批上传。'}
            if any(len(v or '')>300 for v in values.values()):
                return {'error':'第 %d 行内容过长，请检查表头和员工资料。'%line}
            state = values.get('state','') or ''
            block = ''
            if any(v is None or v.lstrip().startswith('=') for v in values.values()):
                block = '存在公式或错误值，请改成文本后重新上传'
            elif (values.get('disabled','').strip().lower() not in ('','0','否','未禁用','正常','false','no')
                  or re.search('离职|离司|已停用|已禁用|已删除|非在职|不在职|冻结|外部联系人|已退出|^停用$|^禁用$',state.strip())):
                block = '请核实在职状态，已跳过'
            rows.append({'line':line,'name':(values['name'] or '').strip(), 'login':number(values['login'] or ''),
                         'team':(values.get('team') or '').strip(), 'block':block})
    if found is None:
        return {'error':'没有找到姓名和手机号两列。请检查前 25 行的表头，或下载模板填写。'}
    if not rows:
        return {'error':'表格仅有表头，请填写员工信息。'}
    return {'sheet':found, 'rows':rows}

if __name__ == '__main__':
    try:
        blob = sys.stdin.buffer.read(4*1024**2+1)
        guard(0 < len(blob) <= 4*1024**2)
        tables = xlsx_tables(blob) if sys.argv[1]=='xlsx' else [('',csv_rows(blob))]
        print(json.dumps(extract(tables),ensure_ascii=True))
    except Exception:
        print(json.dumps({'error':'读取失败。请使用未加密的 .xlsx 或 CSV 文件，检查文件格式、大小及编码。'}))
