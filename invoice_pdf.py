"""Extract printed invoice fields locally. Never rasterize or OCR a document."""
import json
import logging
import re
import sys
import unicodedata
from decimal import Decimal, InvalidOperation
from pathlib import Path

CATEGORIES = (
    ("交通出行", "旅客运输|客运服务|网约车|出租车|出行服务|滴滴|打车|代驾|铁路运输|客票|航空运输|地铁|高铁|交通费"),
    ("停车过路", "停车|通行费|高速公路|过路费"),
    ("燃油充电", "成品油|汽油|柴油|加油站|充电服务|充电费"),
    ("住宿", "住宿|宾馆|客房|酒店服务"),
    ("餐饮", "餐饮|餐费|餐厅|外卖|团餐"),
    ("物流快递", "收派服务|物流|快递|货运|运输服务|运费|邮寄"),
    ("通讯", "电信服务|通信服务|通讯费|话费|宽带|流量费"),
    ("办公用品", "办公用品|办公耗材|文具|纸制品|打印耗材"),
    ("软件及技术服务", "信息技术|技术服务|软件|云服务|云计算|网络服务|数据服务"),
    ("广告推广", "广告|推广服务|宣传费|营销服务"),
    ("会议培训", "培训|会展|会议服务"),
    ("水电物业", "电力|电费|水费|物业费|物业管理"),
    ("维修保养", "维修|修理|保养费"),
    ("食品饮料", "预包装食品|饮料|食品|农副食品|酒类"),
    ("办公设备", "计算机设备|电子设备|办公设备|电脑配件"),
)
OTHER = r"报销单|报销申请|报销明细|行程清单|出行行程|滴滴.{0,9}行程单|行程明细|用车清单|行程记录|订单明细|对账单|支付凭证|付款凭证|电子回单|消费清单|itinerary|expense.?report"


def amount_value(value):
    try:
        v = Decimal(value.replace(",", ""))
        if abs(v) < 10**12 and v == v.quantize(Decimal(".01")):
            return format(v, ".2f")
    except InvalidOperation:
        pass
    return ""


def capitals(text):
    # Chinese uppercase totals can disambiguate the untaxed amount and VAT
    # when the PDF content stream places several currency values together.
    found = re.search(r"(负?)([零壹贰叁肆伍陆柒捌玖拾佰仟万亿圆元角分整正]+[圆元][零壹贰叁肆伍陆柒捌玖角分整正]{1,7})", text)
    if not found:
        return ""
    unit, section, total = 0, 0, 0
    digits = "零壹贰叁肆伍陆柒捌玖"
    powers = {"拾": 10, "佰": 100, "仟": 1000}
    for ch in found[2]:
        if ch in digits:
            unit = digits.index(ch)
        elif ch in powers:
            section += (unit or 1) * powers[ch]
            unit = 0
        elif ch in "万亿":
            total += (section + unit) * (10000 if ch == "万" else 100000000)
            section = unit = 0
        elif ch in "圆元":
            total = (total + section + unit)*100
            unit = 0
        elif ch in "角分":
            total += unit*(10 if ch == "角" else 1)
            unit = 0
    return amount_value(("-" if found[1] else "") + str(Decimal(total)/100))


def item_category(text):
    # PDF content streams sometimes put the rest of 客运服务费 below the
    # quantity/price. Identify the line item before checking seller/packaging.
    compact = re.sub(r"\s+", "", unicodedata.normalize("NFKC", text[:80000]))
    for label, pattern in (
        ("交通出行", r"\*[^*]{0,16}(?:交通运输|运输服务|旅客运输)[^*]{0,10}\*(?:客运|旅客|网约车|出租车)|\*客运服务\*"),
        ("美容护肤", r"\*(?:美容护肤品|化妆品|护肤品|美容化妆品)\*"),
        ("机票退改", r"\*[^*]{1,25}\*(?:机票)?(?:退票费|改签费)"),
        ("机票", r"\*(?:代收转付境内机票费|航空运输)\*|\*[^*]{1,25}\*(?:代订机票|机票费)|航空运输电子客票行程单"),
        ("餐饮", r"\*[^*]{1,25}\*(?:餐饮|餐费|工作餐)"),
        ("配送服务", r"\*[^*]{1,25}\*配送服务"),
    ):
        if re.search(pattern, compact):
            return label
    return ""


def fields(text, filename):
    norm = unicodedata.normalize("NFKC", text[:80000])
    t = re.sub(r"\s+", "", norm)
    base = re.sub(r"\s+", "", filename.lower())
    head = t[:800]
    number_label = '发票号码' in t or '发票号:' in t
    date_label = '开票日期' in t
    ticket = "航空运输电子客票行程单" in head and number_label and "电子发票" in head
    if not ticket and (re.search(OTHER, base+"|"+head[:130], re.I) or "行程单" in base or
                       ("行程单" in head and not (number_label and date_label))):
        return {"kind":"other", "rule":"行程或报销资料"}
    strong = (number_label and (date_label or "价税合计" in t or "电子发票" in t)
              or date_label and "价税合计" in t and "购买方" in t)
    hint = re.search(r"电子发票|增值税.*发票|电子普通发票|电子专用发票", head)
    named = re.search(r"发票|(?:^|[_-])(?:dzfp|invoice|dzinvoice)|^fp[_-]", base)
    if not strong and not (hint and date_label and "价税合计" in t):
        return {"kind":"other","rule":"PDF 待核对" if named or not t else "其他 PDF","noText":not t}
    raw = re.sub(r"[ \t]", "", norm)
    dates = re.findall(r"(20\d\d)(?:年|[./-])(\d{1,2})(?:月|[./-])(\d{1,2})日?", t)
    explicit = re.search(r"开票日期[:：]?(20\d\d)(?:年|[./-])(\d{1,2})(?:月|[./-])(\d{1,2})日?", t)
    issued = ""
    if dates:
        from datetime import date
        try:
            if explicit or len(set(dates))==1:
                issued = date(*map(int, explicit.groups() if explicit else dates[0])).isoformat()
        except ValueError:
            pass
    number = ""
    printed = False
    for pattern, source in [(r"发票号码?[:：]?\s*(\d{20}|\d{8})(?!\d)", raw),
                            (r"(?<!\d)(\d{20})(?!\d)", raw),
                            (r"(?:^|[_-])(\d{20})(?!\d)",base)]:
        match = re.search(pattern, source)
        if match:
            number=match[1]
            printed=source is raw
            break
    if not number:
        choices = re.findall(r"(?m)^(\d{8})\s*$",raw)
        if len(choices)==1:
            number=choices[0]
    money = r"(-?(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]{1,2})?)(?![0-9.])"
    small = re.search(r"(?:小写[)）:]?|含税金额[:：]?)[)）:：]?[¥￥]?" + money, raw.replace('\n',' '))
    if not small:
        small = re.search(r"小写[)）:：]{0,2}[¥￥]" + money,t)
    total = amount_value(small[1]) if small else ""
    upper = capitals(t)
    values = [amount_value(v) for v in re.findall(r"[¥￥]\s*"+money,raw)]
    if upper and (not total or upper in values):
        total=upper
    if not total and len(set(values))==1:
        total=values[0]
    titles = re.findall(r"\*([^*＊\n]{1,25})\*([^\n*]{0,36})",raw)[:12]
    detail = " ".join(a+b for a,b in titles) or t
    category = item_category(norm) or next((label for label,pat in CATEGORIES if re.search(pat,detail)), "")
    if not category and titles:
        category = re.sub(r"[^\u4e00-\u9fffA-Za-z]","",titles[0][0])[:12]
    return dict(kind="invoice",rule="票面文字",category=category,
                issued=issued,amount=total,number=number,printed=printed)


def read_text(path):
    logging.disable(logging.CRITICAL)
    bundle=Path(__file__).resolve().parent/".local/invoice-reader.zip"
    if bundle.exists():
        sys.path.insert(0,str(bundle))
    from pypdf import PdfReader
    reader=PdfReader(path,strict=False)
    if reader.is_encrypted:
        return ""
    return reader.pages[0].extract_text()[:80000]


if __name__ == "__main__":
    if sys.platform.startswith("linux"):
        import resource
        resource.setrlimit(resource.RLIMIT_AS,(320*1024**2,)*2)
        resource.setrlimit(resource.RLIMIT_CPU,(4,4))
    task=json.load(sys.stdin)
    try:
        text=read_text(task["path"])
    except Exception:
        text=""
    print(json.dumps(fields(text,task["name"])))
