"""Шаг 1 заполнения карточки, по образцу и без сети (литература, раздел 5.6; lit-20).

find(first, second, last, xmp=…, title=…) — что видно в XMP, на первых двух страницах и на последней:
- DOI — без хвостовой точки, запятой, скобки; сначала из XMP, потом с первых двух страниц; DOI только последней
  страницы (список литературы) не берётся;
- номер arXiv; ISBN — каждый с верной контрольной цифрой, все;
- обозначение ГОСТ, ГОСТ Р, СП, СНиП, ISO или EN с годом (похожие буквы двух алфавитов свёрнуты); тип «Стандарт» —
  только когда обозначение стоит в области заглавия первой страницы, а не в строке вроде «изготовлено по ГОСТ …»;
- тип по словам «диссертация», «автореферат», «отчёт о НИР», «патент»; год с первой страницы; язык по буквам.
Ответ — заплатка bib: каждое поле с происхождением pattern, оно уступает любому лучшему (5.4)."""
from __future__ import annotations

import re
from datetime import date

from .. import cards

_DOI = re.compile(r"\b10\.\d{4,9}/[^\s<>\"'«»]{1,300}", re.I)   # with an upper length: cleaning stays cheap
_ARXIV = re.compile(r"\barxiv:\s*(\d{4}\.\d{4,5}(?:v\d+)?|[a-z\-]+(?:\.[A-Z]{2})?/\d{7}(?:v\d+)?)", re.I)
_ISBN = re.compile(r"ISBN(?:-1[03])?:?\s*((?:97[89][\s\-–]?)?(?:\d[\s\-–]?){9}[\dXx])")
_YEAR = re.compile(r"(?<!\d)(1[89]\d\d|20\d\d)(?!\d)")
# свёрнутые буквы: кириллица, похожая на латиницу, — латиницей (cards._fold); образцы — в свёрнутом виде
_DESIGNATIONS = [
    ("ГОСТ Р", re.compile(r"ГOCT\s+P\s+(?:ИCO\s+|ISO\s+)?(\d[\d.]*(?:-\d+)*-(?:\d{4}|\d{2}))(?!\d)")),
    ("ГОСТ", re.compile(r"ГOCT\s+(?!P\s)(?:ИCO\s+|ISO\s+)?(\d[\d.]*-(?:\d{4}|\d{2}))(?!\d)")),
    ("СНиП", re.compile(r"CHИП\s+(\d[\d.]*-\d{2,4}\*?)")),
    ("СП", re.compile(r"(?<![A-ZА-Я])CП\s+(\d+\.\d+\.(?:\d{4}))(?!\d)")),
    ("ISO", re.compile(r"(?<![A-ZА-Я])ISO\s+(\d+(?:-\d+)*:\d{4})")),
    ("EN", re.compile(r"(?<![A-ZА-Я])EN\s+(\d+(?:-\d+)*:\d{4})")),
]
_BY = re.compile(r"(?:\bпо|\bсогласно|\bсоответствии\s+с|\bсоответствует|\bacc\w*\s+to|\bto)\s*$", re.I)
# a line that is only the heading of a reference list: what follows it is other works (same-work-5)
_REFERENCES = re.compile(r"^[ \t]*(?:список\s+(?:использованной\s+|использованных\s+источников\s+)?литературы|"
                         r"список\s+использованных\s+источников|литература|библиографический\s+список|references|"
                         r"bibliography)[ \t]*:?[ \t]*$", re.I | re.M)
TITLE_AREA = 400                   # знаков начала первой страницы — область заглавия
_TYPES = [(re.compile(r"автореферат", re.I), {"type": "thesis", "genre": "автореферат"}),
          (re.compile(r"диссертаци", re.I), {"type": "thesis", "genre": "диссертация"}),
          (re.compile(r"отч[её]т\s+о\s+(?:НИР|научно)", re.I), {"type": "report"}),
          (re.compile(r"\bпатент\b|\bpatent\b", re.I), {"type": "patent"})]


def _clean_doi(raw: str) -> str | None:
    value = raw.rstrip(".,;:")
    while value.endswith((")", "]")) and value.count(value[-1]) > value.count("(" if value[-1] == ")" else "["):
        value = value[:-1].rstrip(".,;:")
    return cards.doi(value)


def dois(text: str) -> list[str]:
    out = []
    for m in _DOI.finditer(text or ""):
        value = _clean_doi(m.group(0))
        if value and value not in out:
            out.append(value)
    return out


def isbn_valid(raw: str) -> bool:
    digits = re.sub(r"[^0-9Xx]", "", raw).upper()
    if len(digits) == 13 and digits.isdigit():
        return cards.isbn13(digits) == digits
    if len(digits) == 10 and digits[:9].isdigit():
        total = sum((10 - i) * (10 if c == "X" else int(c)) for i, c in enumerate(digits))
        return total % 11 == 0
    return False


def _fold(text: str | None) -> str:
    """Похожие буквы — латиницей, всё прописными; длина и переводы строк те же, что у текста."""
    return (text or "").translate(cards._LOOK).upper()


def designations(text: str) -> list[tuple[int, str]]:
    """(место в тексте, обозначение с годом) в каноническом виде: «ГОСТ 30698-2014», «СП 20.13330.2016»."""
    folded = _fold(text)
    out = []
    for prefix, rx in _DESIGNATIONS:
        for m in rx.finditer(folded):
            out.append((m.start(), f"{prefix} {m.group(1)}"))
    return sorted(set(out))


def language(text: str) -> str | None:
    cyr = len(re.findall(r"[А-Яа-яЁё]", text or ""))
    lat = len(re.findall(r"[A-Za-z]", text or ""))
    if cyr + lat < 20:
        return None
    return "ru" if cyr > lat else "en"


def find(first: str, second: str = "", last: str = "", *, xmp: str = "", title: str | None = None) -> dict:
    """Заплатка bib по образцу. Пустая — ничего не видно."""
    out: dict = {}
    front = f"{first}\n{second}"
    refs = _REFERENCES.search(front)
    if refs:
        front = front[:refs.start()]        # a short paper or a one-page text: its reference list is not its own
    found = dois(xmp) or dois(front)
    if found:
        out["DOI"] = found[0]
    m = _ARXIV.search(xmp or "") or _ARXIV.search(front)
    if m and cards.arxiv(m.group(1)):
        out["arxiv"] = cards.arxiv(m.group(1))
    isbns = []
    for m in _ISBN.finditer(front):
        raw = re.sub(r"[\s\-–]", "", m.group(1))
        if isbn_valid(raw) and raw not in isbns:
            isbns.append(raw)
    if isbns:
        out["ISBN"] = isbns[0] if len(isbns) == 1 else isbns
    head = (first or "")[:TITLE_AREA]
    for where, value in designations(first or ""):
        before = (first or "")[:where]
        if where < TITLE_AREA and not _BY.search(before):
            out["type"], out["number"] = "standard", value
            rest = (first or "")[where:].split("\n", 2)
            if len(rest) > 1 and rest[1].strip() and not title:
                out["title"] = " ".join(rest[1].split())
            break
    if "type" not in out:
        for rx, kind in _TYPES:
            if rx.search(head):
                out.update(kind)
                break
    years = [int(y) for y in _YEAR.findall(first or "") if 1800 <= int(y) <= date.today().year]
    if years:
        out["issued"] = {"date-parts": [[years[0]]]}
    if title and len(title.strip()) >= 3:
        out["title"] = " ".join(title.split())
    lang = language(front)
    if lang:
        out["language"] = lang
    return out
