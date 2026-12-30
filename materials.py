import re
from io import BytesIO
from pathlib import Path
from threading import Lock
from zipfile import ZipFile

import pymupdf
from docx import Document
from docx.table import Table

pdf_lock = Lock()
score_pattern = re.compile(r"(.+?)[（(]?(\d+(?:\.\d+)?)分[）)]?$")


def score_header(rows, table_number):
    """Recognize two-tier horizontal rubrics only when columns and totals agree."""
    if len(rows) < 2 or len(rows[0]) != len(rows[1]):
        return None
    groups = {}
    items = []
    for column, pair in enumerate(zip(*rows[:2]), 1):
        parent, child = [score_pattern.fullmatch(re.sub(r"\s+", "", cell)) for cell in pair]
        if not parent and not child:
            continue
        if not parent or not child or parent[1] == child[1]:
            return None
        group = parent[1]
        points = float(parent[2])
        if groups.setdefault(group, points) != points:
            return None
        items.append(dict(group=group, name=child[1], points=float(child[2]),
                          location=f"表 {table_number} · 第 1–2 行 · 第 {column} 列"))
    if not items:
        return None
    for group, points in groups.items():
        if abs(sum(i["points"] for i in items if i["group"] == group) - points) > 1e-6:
            return None
    return dict(groups=groups, items=items, total=sum(groups.values()))


def read_word(data, result):
    stream = BytesIO(data)
    with ZipFile(stream) as archive:
        if sum(entry.file_size for entry in archive.infolist()) > 80 * 1024**2:
            result["gaps"].append("解压后超过 80 MB，请拆分文档")
            return
    document = Document(stream)
    paragraph = table = 0
    seen = set()
    for item in document.iter_inner_content():
        if not isinstance(item, Table):
            paragraph += 1
            if item.text.strip():
                result["blocks"].append((f"段落 {paragraph}", item.text.strip()))
            continue
        table += 1
        rows = []
        for row in item.rows:
            cells = [""] * row.grid_cols_before + [cell.text.strip() for cell in row.cells]
            rows.append(cells)
            if any(cells):
                result["blocks"].append((f"表 {table} · 第 {len(rows)} 行", " | ".join(cells)))
        rubric = score_header(rows, table)
        if rubric:
            signature = tuple(tuple(row) for row in rows[:2])
            if signature not in seen:
                result["rubrics"].append(rubric)
                seen.add(signature)


def read_pdf(data, result):
    with pdf_lock, pymupdf.open(stream=data, filetype="pdf") as document:
        if document.needs_pass:
            result["gaps"].append("文件已加密，请上传解密后的副本")
            return
        for number, page in enumerate(document, 1):
            try:
                text = page.get_text(sort=True).strip()
            except Exception:
                result["gaps"].append(f"第 {number} 页读取失败")
                continue
            if text:
                result["blocks"].append((f"第 {number} 页", text))
            else:
                result["gaps"].append(f"第 {number} 页未读到文字，请检查空白页或扫描件")


def extract(text, files):
    sources = []
    if text.strip():
        paragraphs = [(f"第 {i} 行", line.strip()) for i, line in enumerate(text.splitlines(), 1)
                      if line.strip()]
        sources.append(dict(name="粘贴文字", blocks=paragraphs, gaps=[], rubrics=[]))
    for upload in files:
        name = upload.filename or "未命名文件"
        source = dict(name=name, blocks=[], gaps=[], rubrics=[])
        sources.append(source)
        reader = {".docx": read_word, ".pdf": read_pdf}.get(Path(name).suffix.lower())
        if not reader:
            source["gaps"].append("仅支持 DOCX 和文字型 PDF")
            continue
        if upload.size and upload.size > 20 * 1024**2:
            source["gaps"].append("超过单文件 20 MB 限制，请拆分文件")
            continue
        try:
            reader(upload.file.read(), source)
        except Exception:
            source["gaps"].append("无法完整读取，请检查文件格式或重新导出")
        if not source["blocks"] and not source["gaps"]:
            source["gaps"].append("未读取到正文，请补贴文字")
    for index, source in enumerate(sources, 1):
        source["source_id"] = f"s{index}"
        source["blocks"] = [
            dict(block_id=f"s{index}-b{i}", location=location, text=content)
            for i, (location, content) in enumerate(source["blocks"], 1)
        ]
    return sources
