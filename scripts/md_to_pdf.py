from __future__ import annotations

import re
from pathlib import Path

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    PageBreak,
    Paragraph,
    Preformatted,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "代码解释文档.md"
TARGET = ROOT / "代码解释文档.pdf"
FONT_REGULAR = "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc"
FONT_BOLD = "/usr/share/fonts/truetype/myfonts/simhei.ttf"


def register_fonts() -> tuple[str, str]:
    regular = "WenQuanYiZenHei"
    bold = "SimHei"
    pdfmetrics.registerFont(TTFont(regular, FONT_REGULAR))
    pdfmetrics.registerFont(TTFont(bold, FONT_BOLD))
    return regular, bold


def escape(text: str) -> str:
    return (
        text.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace("`", "")
    )


def inline_markup(text: str) -> str:
    text = escape(text)
    text = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", text)
    return text


def make_styles(font: str, bold_font: str):
    styles = getSampleStyleSheet()
    styles.add(
        ParagraphStyle(
            name="DocTitle",
            fontName=bold_font,
            fontSize=22,
            leading=30,
            alignment=TA_CENTER,
            spaceAfter=12,
        )
    )
    styles.add(
        ParagraphStyle(
            name="Heading1CN",
            fontName=bold_font,
            fontSize=16,
            leading=22,
            spaceBefore=12,
            spaceAfter=8,
            textColor=colors.HexColor("#111827"),
        )
    )
    styles.add(
        ParagraphStyle(
            name="Heading2CN",
            fontName=bold_font,
            fontSize=13,
            leading=18,
            spaceBefore=10,
            spaceAfter=6,
            textColor=colors.HexColor("#1f2937"),
        )
    )
    styles.add(
        ParagraphStyle(
            name="BodyCN",
            fontName=font,
            fontSize=10.5,
            leading=16,
            alignment=TA_LEFT,
            spaceAfter=6,
        )
    )
    styles.add(
        ParagraphStyle(
            name="TableCN",
            fontName=font,
            fontSize=8.5,
            leading=12,
        )
    )
    styles.add(
        ParagraphStyle(
            name="CodeCN",
            fontName=font,
            fontSize=8,
            leading=11,
            leftIndent=4,
            rightIndent=4,
            backColor=colors.HexColor("#f3f4f6"),
        )
    )
    return styles


def is_table_start(lines: list[str], index: int) -> bool:
    if index + 1 >= len(lines):
        return False
    return lines[index].strip().startswith("|") and re.match(r"^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$", lines[index + 1])


def parse_table(lines: list[str], index: int, styles) -> tuple[Table, int]:
    rows: list[list[Paragraph]] = []
    current = index
    while current < len(lines) and lines[current].strip().startswith("|"):
        if current == index + 1:
            current += 1
            continue
        cells = [cell.strip() for cell in lines[current].strip().strip("|").split("|")]
        rows.append([Paragraph(inline_markup(cell), styles["TableCN"]) for cell in cells])
        current += 1

    table = Table(rows, repeatRows=1, hAlign="LEFT")
    table.setStyle(
        TableStyle(
            [
                ("FONTNAME", (0, 0), (-1, -1), "WenQuanYiZenHei"),
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e5e7eb")),
                ("GRID", (0, 0), (-1, -1), 0.35, colors.HexColor("#9ca3af")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 5),
                ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
            ]
        )
    )
    return table, current


def build_story(markdown: str, styles) -> list:
    lines = markdown.splitlines()
    story: list = []
    paragraph: list[str] = []
    in_code = False
    code_lines: list[str] = []

    def flush_paragraph():
        if paragraph:
            text = " ".join(line.strip() for line in paragraph if line.strip())
            if text:
                story.append(Paragraph(inline_markup(text), styles["BodyCN"]))
            paragraph.clear()

    index = 0
    while index < len(lines):
        line = lines[index]
        stripped = line.strip()

        if stripped.startswith("```"):
            if in_code:
                story.append(Preformatted("\n".join(code_lines), styles["CodeCN"]))
                story.append(Spacer(1, 4))
                code_lines.clear()
                in_code = False
            else:
                flush_paragraph()
                in_code = True
            index += 1
            continue

        if in_code:
            code_lines.append(line)
            index += 1
            continue

        if is_table_start(lines, index):
            flush_paragraph()
            table, index = parse_table(lines, index, styles)
            story.append(table)
            story.append(Spacer(1, 6))
            continue

        if stripped.startswith("# "):
            flush_paragraph()
            story.append(Paragraph(inline_markup(stripped[2:]), styles["DocTitle"]))
            story.append(Spacer(1, 4))
        elif stripped.startswith("## "):
            flush_paragraph()
            story.append(Paragraph(inline_markup(stripped[3:]), styles["Heading1CN"]))
        elif stripped.startswith("### "):
            flush_paragraph()
            story.append(Paragraph(inline_markup(stripped[4:]), styles["Heading2CN"]))
        elif stripped.startswith("- "):
            flush_paragraph()
            story.append(Paragraph("• " + inline_markup(stripped[2:]), styles["BodyCN"]))
        elif stripped:
            paragraph.append(stripped)
        else:
            flush_paragraph()
            story.append(Spacer(1, 3))

        index += 1

    flush_paragraph()
    return story


def add_page_number(canvas, doc):
    canvas.saveState()
    canvas.setFont("WenQuanYiZenHei", 8)
    canvas.setFillColor(colors.HexColor("#6b7280"))
    canvas.drawCentredString(A4[0] / 2, 10 * mm, f"第 {doc.page} 页")
    canvas.restoreState()


def main() -> None:
    regular, bold = register_fonts()
    styles = make_styles(regular, bold)
    markdown = SOURCE.read_text(encoding="utf-8")
    story = build_story(markdown, styles)
    doc = SimpleDocTemplate(
        str(TARGET),
        pagesize=A4,
        leftMargin=18 * mm,
        rightMargin=18 * mm,
        topMargin=16 * mm,
        bottomMargin=16 * mm,
        title="Curve Maker 代码解释文档",
        author="Curve Maker",
    )
    doc.build(story, onFirstPage=add_page_number, onLaterPages=add_page_number)
    print(TARGET)


if __name__ == "__main__":
    main()
