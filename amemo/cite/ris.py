"""Файл RIS (литература 8.1, lit-26): общий формат EndNote и Mendeley, UTF-8. Стандарт — тип STAND. Переведённое
название и авторы английской записи (bib_en) — в TT и TA. Номер документа (отчёт, стандарт, патент, закон) — в M1."""
from __future__ import annotations

TYPE = {"article-journal": "JOUR", "article-magazine": "MGZN", "article-newspaper": "NEWS", "book": "BOOK",
        "chapter": "CHAP", "paper-conference": "CPAPER", "thesis": "THES", "report": "RPRT", "standard": "STAND",
        "patent": "PAT", "legislation": "STAT", "webpage": "ELEC", "manuscript": "MANSCPT", "dataset": "DATA",
        "map": "MAP", "motion_picture": "VIDEO", "software": "COMP"}
END = "\r\n"


def _text(value) -> str:
    return " ".join(str(value).split()) if isinstance(value, (str, int, float)) and str(value).strip() else ""


def _name(p: dict) -> str:
    if not isinstance(p, dict):
        return ""
    family, given = _text(p.get("family")), _text(p.get("given"))
    particle = _text(p.get("non-dropping-particle"))
    family = f"{particle} {family}" if particle and family else family
    if not family:
        return _text(p.get("literal"))
    return f"{family}, {given}" if given else family


def _date(value) -> tuple[str, str]:
    from . import gost
    parts = gost._parts(value)
    if not parts:
        return "", ""
    rest = "/".join(f"{x:02d}" for x in parts[1:])
    return str(parts[0]), f"{parts[0]}/{rest}/" if rest else f"{parts[0]}///"


def entry(bib: dict, bib_en: dict | None = None, paths: list[str] | None = None) -> list[tuple[str, str]]:
    kind = bib.get("type") or "document"
    lines: list[tuple[str, str]] = [("TY", TYPE.get(kind, "GEN"))]

    def put(tag: str, value) -> None:
        text = _text(value)
        if text:
            lines.append((tag, text))
    for p in bib.get("author") or []:
        put("AU", _name(p))
    for p in bib.get("editor") or []:
        put("A2", _name(p))
    put("TI", bib.get("title"))
    container = bib.get("container-title")
    put("T2", container)
    if kind.startswith("article"):
        put("JO", container)
    year, date = _date(bib.get("issued"))
    put("PY", year)
    if date.count("/") == 3 and date != f"{year}///":
        put("DA", date)
    put("VL", bib.get("volume"))
    put("IS", bib.get("issue"))
    page = _text(bib.get("page"))
    if page:
        first, _, last = page.replace("–", "-").replace("—", "-").partition("-")
        put("SP", first.strip())
        put("EP", last.strip())
    put("M1", bib.get("number"))
    put("M3", bib.get("genre"))
    put("ET", bib.get("edition"))
    put("PB", bib.get("publisher") or (bib.get("authority") if kind == "patent" else None))
    put("CY", bib.get("publisher-place"))
    put("SN", bib.get("ISBN") or bib.get("ISSN"))
    put("DO", bib.get("DOI"))
    put("UR", bib.get("URL"))
    _, seen = _date(bib.get("accessed"))
    put("Y2", seen)
    put("LA", bib.get("language"))
    if isinstance(bib_en, dict):
        put("TT", bib_en.get("title"))
        for p in bib_en.get("author") or []:
            put("TA", _name(p))
    for path in paths or []:
        put("L1", path)
    lines.append(("ER", ""))
    return lines


def write(cards: list[dict], *, paths: dict[str, list[str]] | None = None) -> str:
    """Файл .ris: cards — [{id, bib, bib_en?}], paths — {id: [путь]} только с «С путями»."""
    out = []
    for card in cards:
        for tag, value in entry(card.get("bib") or {}, card.get("bib_en"), (paths or {}).get(card.get("id"))):
            out.append(f"{tag}  - {value}".rstrip() + END if tag == "ER" else f"{tag}  - {value}{END}")
        out.append(END)
    return "".join(out)
