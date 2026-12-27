"""PDF с выделениями, сохранёнными в самом файле (литература, lit-36; тесты test_highlights, test_zotero_annotations).

  make(path, pages, marks) — страницы pages (латиницей: у встроенного шрифта нет кириллицы); marks — [(страница с
    единицы, отрывок, комментарий, вид)], вид — highlight, underline или ink (рисунок: цитатой не становится).
  Подписи страниц — с labels (печатная страница), если даны.
"""
from __future__ import annotations

from pathlib import Path

import pymupdf


def make(path: Path, pages: list[str], marks: list[tuple], *, labels: int | None = None,
         width: float = 300) -> Path:
    doc = pymupdf.open()
    for text in pages:
        page = doc.new_page()
        page.insert_textbox(pymupdf.Rect(72, 72, 72 + width, 400), text, fontname="helv", fontsize=11)
    for number, phrase, comment, kind in marks:
        page = doc[number - 1]
        quads = page.search_for(phrase, quads=True)
        assert quads, f"{phrase!r} is not on page {number}"
        if kind == "highlight":
            annot = page.add_highlight_annot(quads)
        elif kind == "underline":
            annot = page.add_underline_annot(quads)
        else:
            annot = page.add_ink_annot([[(q.ul.x, q.ul.y), (q.lr.x, q.lr.y)] for q in quads])
        if comment:
            annot.set_info(content=comment)
        annot.update()
    if labels is not None:
        doc.set_page_labels([{"startpage": 0, "prefix": "", "style": "D", "firstpagenum": labels}])
    path.parent.mkdir(parents=True, exist_ok=True)
    doc.save(path)
    doc.close()
    return path


if __name__ == "__main__":      # e2e (web/e2e/service/highlights.spec.ts): python make.py <out.pdf>
    import sys
    make(Path(sys.argv[1]), ["Introduction to the facade study of the station.",
                             "The brackets lose a third of the heat of the whole wall in winter."],
         [(2, "lose a third of the heat", "the main figure", "highlight")])
