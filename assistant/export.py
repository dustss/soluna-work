"""Build an OOXML file in memory from a validated assistant snapshot."""
from datetime import datetime
from io import BytesIO
import json
import re
import sys


def clean(value):
    return re.sub(r"[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]", "", str(value))


def document(art, output):
    from docx import Document
    from docx.oxml.ns import qn
    from docx.shared import Cm, Pt, RGBColor

    doc = Document()
    page = doc.sections[0]
    page.page_width, page.page_height = Cm(21), Cm(29.7)
    page.left_margin = page.right_margin = Cm(2.4)
    page.top_margin = page.bottom_margin = Cm(2.3)
    doc.core_properties.author = "任务驿站"
    doc.core_properties.title = clean(art["title"])
    for name, size, color in [("Normal", 11, "213D36"), ("Title", 22, "154F3E"), ("Heading 1", 14, "17694F")]:
        style = doc.styles[name]
        style.font.name = "Calibri"
        style.element.rPr.rFonts.set(qn("w:eastAsia"), "微软雅黑")
        style.font.size = Pt(size)
        style.font.color.rgb = RGBColor.from_string(color)
        style.paragraph_format.line_spacing = 1.35
    page.header.paragraphs[0].add_run("任务驿站   /   工作文档").font.size = Pt(9)
    page.footer.paragraphs[0].add_run("AI 整理稿    ·    请核实后使用").font.size = Pt(9)
    doc.add_heading(clean(art["title"]), 0)
    for item in art["steps"]:
        doc.add_heading(clean(item["label"]), 1)
        for line in clean(item["note"]).splitlines():
            if line.strip():
                doc.add_paragraph(line.strip())
    doc.save(output)


def ledger(art, output):
    import xlsxwriter
    with xlsxwriter.Workbook(output, {"in_memory": True, "strings_to_formulas": False, "strings_to_urls": False}) as book:
        book.set_properties({"author": "任务驿站", "title": clean(art["title"])})
        sheet = book.add_worksheet("任务清单")
        sheet.hide_gridlines(2)
        sheet.freeze_panes(3, 2)
        sheet.set_landscape()
        sheet.fit_to_pages(1, 0)
        sheet.repeat_rows(0, 2)
        sheet.set_tab_color("#17694F")

        def fmt(**kw):
            return book.add_format(dict(font_name="微软雅黑", font_size=10, valign="vcenter", **kw))
        title = fmt(bg_color="#164D40", font_color="#FFFFFF", bold=True, indent=1)
        sub = fmt(bg_color="#E3F1EC", font_color="#245643", indent=1)
        head = fmt(bg_color="#26765E", font_color="#FFFFFF", bold=True, indent=1)
        names = art["columns"]
        rows = art["rows"]
        end = len(names)-1
        sheet.merge_range(0, 0, 0, end, clean(art["title"]), title)
        sheet.merge_range(1, 0, 1, end, f'{len(rows)} 项     ·     截至 {art["at"]}（北京时间）     ·     仅含已发布任务', sub)
        for i, size in enumerate([34, 25, 28]):
            sheet.set_row(i, size)
        for i, (label, width) in enumerate(zip(names, [11, 44, 17, 15, 14, 24, 26, 42])):
            sheet.set_column(i, i, width)
            sheet.write_string(2, i, clean(label), head)
        sheet.autofilter(2, 0, 2+len(rows), end)
        colors = ["#FFFFFF", "#F0F6F3"]
        cells = [fmt(bg_color=c, font_color="#1B4038", text_wrap=True, indent=1) for c in colors]
        dates = [fmt(bg_color=c, num_format="yyyy-mm-dd", align="center") for c in colors]
        for i, row in enumerate(rows, 3):
            sheet.set_row(i, min(150, 30+13*(len(row[1])//18)))
            for j, cell in enumerate(row):
                if j == 5 and cell:
                    sheet.write_datetime(i, j, datetime.fromisoformat(cell).date(), dates[i % 2])
                elif j == 0:
                    sheet.write_number(i, j, int(cell), cells[i % 2])
                else:
                    sheet.write_string(i, j, clean(cell), cells[i % 2])
        late = fmt(font_color="#9A4823", bg_color="#FFF2D9")
        if rows:
            sheet.conditional_format(3, 6, 2+len(rows), 6, {"type":"text", "criteria":"containing", "value":"逾期", "format":late})


if __name__ == "__main__":
    item = json.load(sys.stdin)
    dest = BytesIO()
    {"document": document, "ledger": ledger}[item["style"]](item, dest)
    sys.stdout.buffer.write(dest.getvalue())
