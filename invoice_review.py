"""Local invoice evidence. Return only fixed labels, hints and seller fingerprints."""
import hashlib
import logging
import re
import sys
import unicodedata
from pathlib import Path

from invoice_content import file_path
from invoice_decode import buyer
from invoice_pdf import fields, item_category

# Severity is a review priority, never a finding about actual payment or intent.
RULES = (
    (3, '个人抬头', r'名称:?(?:[\u4e00-\u9fff·]{0,15}\(个人\)|个人(?:消费者)?(?:统一社会|纳税|销售方|$)|自然人(?:统一社会|纳税|销售方|$))|\(个人\)',
     '票面标注个人购方，请核实实际购买方。公司采购应据实换开，个人自用不报。'),
    (2, '美容护肤', r'美容护肤|化妆品|护肤品|面膜|防晒霜|精华液|彩妆|口红',
     '含护肤或化妆用品，请核对采购事由、使用对象和领用记录，排除个人消费。'),
    (2, '服装鞋饰', r'\*(?:服装|服饰|鞋[^*]{0,5}|帽子|箱包|服装鞋帽)\*|羽绒服|披肩|围巾|丝巾|运动鞋|连衣裙|冲锋衣|内衣',
     '含服装、鞋或配饰，请核实工装、活动、福利或赠礼用途，附审批和发放记录。'),
    (2, '首饰礼品', r'首饰|珠宝|贵金属|黄金饰品|购物卡|礼品卡|烟草|卷烟',
     '含首饰、烟草或卡券等敏感商品，请核实业务对象、支出依据和签收记录。'),
    (2, '生鲜杂货', r'\*(?:肉及肉制品|肉制品|水产品|蔬菜|生鲜|禽肉|鲜肉)\*|生鲜食材',
     '含生鲜食材，请对照采购明细、食堂或活动记录，剔除家庭采购部分。'),
    (2, '娱乐休闲', r'娱乐服务|足浴|洗浴|美容美发|健身服务|KTV|游乐园|按摩服务',
     '涉及娱乐或个人生活服务，请核对审批、活动对象和用途。'),
    (0, '餐饮', r'餐饮|餐费|工作餐|用餐费',
     '请注明用餐人员与业务事由，核对加班、差补或招待记录，排除私人用餐。'),
    (0, '住宿', r'住宿费|住宿服务|房费|宾馆住宿',
     '请核对入住人、入住日期与出差行程，排除私人住宿。'),
    (0, '机票退改', r'退票费|改签费',
     '请核对原订单、退改事由和退款，仅申报实际承担的公务费用。'),
    (0, '机票', r'机票费|代订机票|航空运输|电子客票行程单',
     '请核对乘机人、航段和付款，避免代理发票与同一行程单重复报销。'),
    (0, '交通出行', r'客运服|旅客运输|出租车|网约车|打车|铁路运输|停车费|通行费|加油站|充电服务',
     '请对应出差或市内公务行程，核对起止地点和支付记录。'),
    (0, '配送服务', r'配送服务|配送费',
     '请核对配送订单，确认费用未随餐费或采购单重复申报。'),
    (0, '通讯', r'电信服务|通信服务|电话费|话费|宽带费',
     '请核对公司使用的线路、账期和付款人，检查是否已分月报销。'),
    (0, '日杂食品', r'日用杂品|百货|生活用品|食品饮料|预包装食品|水果',
     '请补充购物明细和使用部门，区分办公、福利与个人采购。'),
    (1, '预付费用', r'储值|预充值|预付款|预付卡|押金',
     '请区分预付和实际消费，核对后续结算及退款，避免重复列支。'),
)
TAX_ID = re.compile(r'(?<![0-9A-Z])[0-9A-Z]{18}(?![0-9A-Z])')


def compact(text):
    return re.sub(r'\s+', '', unicodedata.normalize('NFKC', text)).upper()


def evidence(text, row, expected, problem=''):
    t = compact(text)
    match = fields(text, '')
    new_category = item_category(text)
    category = new_category or row['category']
    reasons = []
    tips = []
    labels = []
    level = 0

    def flag(severity, message):
        nonlocal level
        level = max(level, severity)
        reasons.append(message)

    if problem:
        flag(1, problem)
    elif not t:
        flag(1, 'PDF 没有可读取的票面文字，请对照原件核实购方和费用。')
    # Use product lines, not arbitrary file names or the sender's industry.
    goods = re.split('价税合计|开票人:|收款人:', t[t.find('*'):], 1)[0] if '*' in t else t
    for severity, label, pattern, reason in RULES:
        scope = t.split('*')[0] if label == '个人抬头' else goods+'*'+category+'*'
        if label=='个人抬头' and any(k in t for k in ('铁路电子客票','航空运输电子客票行程单','旅客运输服务')):
            tips.append('实名客票请核对乘客、公司购方信息和实际出差记录。')
            continue
        if re.search(pattern, scope, re.I):
            if label == '日杂食品' and '生鲜杂货' in labels:
                continue
            labels.append(label)
            if severity:
                flag(severity, reason)
            else:
                tips.append(reason)
    if '餐饮' in labels:
        tips.append('直接用于消费的餐饮服务不得抵扣进项税。若属于业务招待费，通常按发生额的 60% 扣除，且不超过当年销售（营业）收入的 5‰。')
    if '服装鞋饰' in labels:
        tips.append('个人自用与统一工装、员工福利的税务处理不同。按工作服列支应核对统一制作及工作时统一着装的依据。')
    if '日杂食品' in labels and re.search(r'\*日用杂品\*百货',goods):
        flag(1, '票面仅列百货等笼统项目，难以核实经营用途，请留存商品明细。')
    if '专用发票' in t and '餐饮' not in labels:
        tips.append('专票如实际用于集体福利或个人消费，注意进项税不得抵扣。')
    title, tax = (compact(expected.get(k, '')) for k in ('title', 'tax'))
    pair = buyer(text)
    if t and '个人抬头' not in labels:
        if not title or not tax:
            flag(1, '尚未保存购方资料，请在自动取票设置中确认企业抬头与税号。')
        elif pair and (compact(pair[0]) != title or pair[1] != tax):
            flag(3, '票面购买方名称或税号与已保存的购方资料不一致，请核实实际购买方。')
        elif title not in t or tax not in t:
            missing = '、'.join(n for n, value in [('抬头',title),('税号',tax)] if value not in t)
            flag(2 if '纳税人识别号' in t else 1, '票面未匹配到已保存的企业'+missing+'，请检查原件和购方设置。')
        elif not pair and '购买方' not in t:
            flag(1, '未定位购买方栏目，请核实购销双方是否正确。')
    if re.search(r'已作废|已红冲|红字发票|红字信息确认单编号[:：]?\d|销项负数', t) or row['amount'].startswith('-'):
        flag(3, '出现红字、作废提示或负金额，请核对原蓝票及冲销记录，避免作为新增支出。')
    if any(not row[k] for k in ('number','issued','amount')) or row['amount'] == '0.00':
        flag(1, '票号、日期或金额缺失，或金额为零，请核实票面。')
    for key, name in [('issued','日期'),('number','票号'),('amount','金额')]:
        if match.get(key) and row[key] and match[key] != row[key]:
            flag(2, '归档'+name+'与票面识别结果不同，请核对原件。')
    if row['issued'] and row['received'][:4].isdigit() and row['issued'][:4] < row['received'][:4]:
        flag(1, '开票年份早于归档年份，请核实是否已在以前年度报销或入账。')
    period = re.search(r'账期.{0,10}?(20\d{2})[-年./]?(?:0[1-9]|1[012]).{0,12}?(20\d{2})[-年./]?(?:0[1-9]|1[012])', t)
    if period and period[1] != period[2]:
        flag(1, '票面账期跨年，请财务核对费用所属期间和此前入账情况。')
    if '代收转付' in t and '不征税' in t:
        tips.append('代收转付款标注不征税，请核实承运凭证，避免同一行程重复列支。')
    if not labels and category in ('','生产生活服务','其他','待核对'):
        flag(1, '无法明确费用类别，请对照原件、订单与实际业务用途。')
    if not reasons:
        reasons.append('未见明显税务风险，真实因公支出可正常报销。')
    # Do not retain the raw tax IDs or seller name. Match only an unambiguous supplier.
    buyer_id = pair[1] if pair else tax
    # Keep original word boundaries: two credit codes on consecutive lines
    # can otherwise turn into one long token. Fall back for spaced-out codes.
    raw = unicodedata.normalize('NFKC',text).upper()
    candidates = set()
    for source in (raw,t):
        candidates = {v for v in TAX_ID.findall(source) if re.fullmatch(r'9[1239][0-9]{6}[0-9A-Z]{10}',v) and v != buyer_id}
        if candidates:
            break
    seller = body = ''
    if len(candidates)==1 and ((buyer_id and buyer_id in t) or '个人抬头' in labels):
        seller = hashlib.sha256(next(iter(candidates)).encode()).hexdigest()
        if row['number'] and row['number'] in t and len(t)>100:
            body = hashlib.sha256(t.replace(row['number'],'').encode()).hexdigest()
    return dict(level=level, reasons=reasons, tips=tips, tags=labels, seller=seller, body=body, category=new_category)


def inspect_batch(job):
    # A child with a bounded lifetime handles a small batch. No mail credentials
    # or network requests are involved. Only fixed review outcomes leave here.
    if sys.platform.startswith('linux'):
        import resource
        resource.setrlimit(resource.RLIMIT_AS, (512*1024**2,)*2)
        resource.setrlimit(resource.RLIMIT_CPU, (9,9))
    logging.disable(logging.CRITICAL)
    sys.path.insert(0, str(Path(__file__).resolve().parent/'.local/invoice-reader.zip'))
    out = []
    for row in job['items']:
        text = problem = ''
        try:
            path = file_path('pdf',row['sha'])
            if path.stat().st_size < 80:
                raise ValueError()
            from pypdf import PdfReader
            doc = PdfReader(str(path), strict=False)
            text = '\n'.join(p.extract_text()[:80000] for p in doc.pages[:8])
            if len(doc.pages)>8:
                problem = '票据超过 8 页，仅核对前 8 页，请逐页复核。'
        except Exception:
            problem = '未能读取 PDF 文字，请核对原件是否完整、加密或需要人工识别。'
        info = evidence(text,row,job['buyer'],problem)
        if not text and problem:
            info['failed'] = True
        out.append(info)
    return {'results':out}
