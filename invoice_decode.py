"""Bounded, local inspection. Nothing in a code is executed or fetched."""
import json
import re
import sys
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def buyer(text):
    """Suggest only a labelled first buyer. Never use the seller or guess from a name."""
    text = re.sub(r"\s+", "", unicodedata.normalize("NFKC", text[:80000]))
    start = text.find("名称")
    if start < 0 or "购买方" not in text[:start]:
        return None
    if text.rfind("销售方", 0, start) > text.rfind("购买方", 0, start):
        return None
    match = re.match(r"名称:?([\u4e00-\u9fffA-Za-z0-9()·-]{2,70}公司)(?:统一社会信用代码/?)?"
                     r"纳税人识别号:?([A-Z0-9]{18})(?![A-Z0-9])", text[start:])
    return match.groups() if match else None


def buyer_details(paths, read_text):
    # Load the PDF reader once in the resource-limited process. An interrupted
    # batch must never turn partial evidence into an apparently unique buyer.
    pairs = set()
    count = 0
    for path in dict.fromkeys(paths[:40]):
        try:
            candidate = buyer(read_text(path))
        except Exception:
            continue
        if candidate:
            pairs.add(candidate)
            count += 1
    if len(pairs) == 1 and count >= 2:
        title, tax = pairs.pop()
        return {"title": title, "tax": tax, "evidence": count}
    return {}


def decode(path):
    sys.path.insert(0, str(ROOT / ".local/invoice-qr"))
    import zxingcpp
    from PIL import Image, ImageOps
    with Image.open(path) as source:
        if source.width * source.height > 24000000:
            return {"error": "图片像素过大，请上传清晰的二维码截图。"}
        source.thumbnail((2200, 2200))
        image = source.convert("L")
    codes = zxingcpp.read_barcodes(image, formats=zxingcpp.BarcodeFormat.QRCode, try_denoise=True)
    if not codes and min(image.size) >= 80:
        codes = zxingcpp.read_barcodes(ImageOps.autocontrast(image), formats=zxingcpp.BarcodeFormat.QRCode)
    return {"codes": list(dict.fromkeys(c.text.strip() for c in codes if c.valid))[:8]}


if __name__ == "__main__":
    if sys.platform.startswith("linux"):
        import resource
        resource.setrlimit(resource.RLIMIT_AS, (512 * 1024**2,) * 2)
        resource.setrlimit(resource.RLIMIT_CPU, (6, 6))
    task = json.load(sys.stdin)
    try:
        if task["action"] == "buyer":
            sys.path.insert(0, str(ROOT))
            from invoice_pdf import read_text
            result = buyer_details(task["paths"], read_text)
        else:
            result = decode(task["path"])
    except ImportError:
        result = {"error": "服务器的解码组件不可用，请联系管理员。"}
    except Exception:
        result = {"error": "图片不完整或格式无法读取，请查看原件。"}
    print(json.dumps(result))
