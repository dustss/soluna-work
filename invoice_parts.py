"""Use MIME section selectors so an invoice does not pull in unrelated payloads."""
import imaplib
import re
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser

from invoice_pdf import fields


def part_numbers(response):
    # imaplib returns literal strings separately. Only the nested list shape,
    # not the server's filename encoding or MIME parameters, is needed here.
    lines = []
    for row in response:
        if isinstance(row, tuple):
            lines.append(re.sub(rb"\{\d+\}$", b'""', row[0]))
        elif isinstance(row, bytes):
            lines.append(row)
    raw = b' '.join(lines)
    start = re.search(rb"\bBODYSTRUCTURE\s*\(", raw, re.I)
    if not start:
        raise ValueError("structure")
    data = raw[start.end()-1:]
    root, stack = [], []
    for match in re.finditer(rb'\(|\)|"(?:[^"\\]|\\.)*"|[^\s()"]+', data):
        token = match[0]
        if token == b"(":
            if len(stack) >= 40:
                raise ValueError("nesting")
            child = []
            if stack:
                stack[-1].append(child)
            else:
                root = child
            stack.append(child)
        elif token == b")":
            stack.pop()
            if not stack:
                break
        else:
            stack[-1].append(token)
    if stack or not root:
        raise ValueError("incomplete")
    def walk(node, prefix):
        if not node:
            raise ValueError("empty")
        if not isinstance(node[0], list):
            yield prefix or '1'
            return
        for i, sub in enumerate(node, 1):
            if not isinstance(sub, list):
                break
            yield from walk(sub, (prefix+'.' if prefix else '')+str(i))
    return list(walk(root, ''))


def sections(client, uid, names):
    data = {}
    # Keep each command well under IMAP line-length limits.
    for start in range(0, len(names), 32):
        batch = names[start:start+32]
        query = '('+' '.join('BODY.PEEK['+n+']' for n in batch)+')'
        status, rows = client.uid('FETCH', uid, query)
        if status != 'OK':
            raise ValueError("sections")
        for row in rows:
            if isinstance(row, tuple):
                names_in_row = re.findall(rb'BODY\[(HEADER|[0-9.]+(?:MIME)?)\]', row[0], re.I)
                if names_in_row:
                    data[names_in_row[-1].decode("ascii").upper()] = row[1]
        if not all(n in data for n in batch):
            raise ValueError("missing section")
    return data


def pdf_parts(client, uid):
    """Return only PDF candidates and basic mail headers, or None for full MIME parsing."""
    try:
        status, rows = client.uid('FETCH', uid, '(BODYSTRUCTURE INTERNALDATE)')
        if status != 'OK':
            return None
        info = b' '.join(r[0] if isinstance(r, tuple) else r for r in rows if isinstance(r, (bytes,tuple)))
        if b'INTERNALDATE' not in info.upper():
            return None
        ids = part_numbers(rows)
        parser = BytesParser(policy=policy.default)
        headers = sections(client, uid, ['HEADER'] + [i+'.MIME' for i in ids])
        candidates = {}
        for i in ids:
            part = parser.parsebytes(headers[i+'.MIME'], headersonly=True)
            name = str(part.get_filename() or '')
            if not name.lower().endswith('.pdf') and part.get_content_type() != 'application/pdf':
                continue
            # Named expense reports need no transfer if a real invoice is found.
            if fields('', name)['rule']=='行程或报销资料' and '航空' not in name:
                continue
            candidates[i] = part
        if not candidates:
            return None
        values = sections(client, uid, list(candidates))
        head = parser.parsebytes(headers['HEADER'], headersonly=True)
        result = EmailMessage(policy=policy.default)
        for key in ('From','Subject'):
            if head[key] is not None:
                result[key] = head[key]
        result.make_mixed()
        for key, part in candidates.items():
            part.set_payload(values[key])
            result.attach(part)
        return result, info
    except imaplib.IMAP4.abort:
        raise
    except (imaplib.IMAP4.error, ValueError, IndexError, LookupError, TypeError):
        # Some providers do not implement per-part FETCH. The full message
        # takes the same invoice-first path before any object is persisted.
        return None
