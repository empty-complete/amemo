"""Файл RIS (литература 8.1, lit-26): общий формат EndNote и Mendeley, UTF-8. Стандарт — тип STAND. Переведённое
название и авторы английской записи (bib_en) — в TT и TA. Номер документа (отчёт, стандарт, патент, закон) — в M1."""
from __future__ import annotations

import re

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
    rest = [f"{x:02d}" for x in parts[1:3]]
    rest += [""] * (2 - len(rest))
    return str(parts[0]), f"{parts[0]}/{rest[0]}/{rest[1]}/"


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
    put("PB", bib.get("publisher") or (bib.get("authority") if kind in ("patent", "standard", "legislation") else None))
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


# --- чтение (литература 8.2, lit-27): свой код по спецификации RIS и сопоставлению rispy (MIT) ---
# Заметки (N1) и ключевые слова (KW) остаются в исходной записи: KW ждут предложением «Теги», N1 в карточку не идут.
# L1, L4 — пути файлов: только записываются, файл не открывается до «Привязать файлы».

TYPE_BACK = {v: k for k, v in TYPE.items()} | {"JFULL": "article-journal", "ABST": "article-journal",
                                               "INPR": "article-journal", "EJOUR": "article-journal",
                                               "EBOOK": "book", "EDBOOK": "book", "ECHAP": "chapter",
                                               "CONF": "paper-conference", "GEN": "document", "WEB": "webpage",
                                               "BILL": "bill", "CASE": "legal_case", "ICOMM": "webpage",
                                               "UNPB": "manuscript", "STD": "standard", "LEGAL": "legislation"}
_LINE = re.compile(r"^([A-Z][A-Z0-9])  -(?: (.*))?$")


def _person(text: str) -> dict | None:
    from . import names
    return names.person(text)


def _ris_date(value: str) -> dict | None:
    """«2020», «2020/03/02/», «2020/03//», «2020-03-02»."""
    from ..zotero import map as zmap
    text = value.strip()
    m = re.match(r"^(\d{4})(?:[/-](\d{0,2})(?:[/-](\d{0,2}))?)?", text)
    if not m:
        return zmap.date(text)
    parts = [int(m.group(1))]
    for g in m.groups()[1:]:
        if g and g.isdigit() and int(g) > 0:
            parts.append(int(g))
        else:
            break
    return {"date-parts": [parts]}


def to_bib(tags: list[tuple[str, str]]) -> tuple[dict, dict | None, list[str], list[str]]:
    """(bib, bib_en или None, ключевые слова, пути) из строк одной записи RIS."""
    one: dict[str, list[str]] = {}
    for tag, value in tags:
        one.setdefault(tag, []).append(value)

    def first(*names: str) -> str:
        for n in names:
            for v in one.get(n, []):
                if v.strip():
                    return " ".join(v.split())
        return ""
    kind = TYPE_BACK.get(first("TY").upper(), "document")
    bib: dict = {"type": kind}
    for role, names_ in (("author", ("AU", "A1")), ("editor", ("A2", "ED"))):
        people = [p for n in names_ for v in one.get(n, []) if (p := _person(v))]
        if people:
            bib[role] = people
    for name, value in (("title", first("TI", "T1")), ("container-title", first("T2", "JO", "JF", "BT", "JA")),
                        ("volume", first("VL")), ("issue", first("IS")), ("number", first("M1")),
                        ("genre", first("M3")), ("edition", first("ET")), ("publisher", first("PB")),
                        ("publisher-place", first("CY")), ("DOI", first("DO")), ("URL", first("UR")),
                        ("language", first("LA")), ("abstract", first("AB", "N2")),
                        ("title-short", first("ST"))):
        if value:
            bib[name] = value
    if kind in ("patent", "standard", "legislation") and bib.get("publisher"):
        bib["authority"] = bib.pop("publisher")
    if bib.get("DOI"):
        bib["DOI"] = re.sub(r"^(https?://(dx\.)?doi\.org/|doi:)", "", bib["DOI"], flags=re.I)
    start, end = first("SP"), first("EP")
    if start:
        bib["page"] = f"{start}-{end}" if end and end != start else start
    sn = first("SN")
    if sn:
        digits = re.sub(r"[^0-9Xx]", "", sn)
        bib["ISBN" if len(digits) in (10, 13) and kind in ("book", "chapter", "report", "thesis") or
            len(digits) == 13 else "ISSN"] = sn
    issued = _ris_date(first("DA")) if first("DA") else None
    year = first("PY", "Y1")
    if year and (not issued or not issued.get("date-parts")):
        issued = _ris_date(year)
    if issued:
        bib["issued"] = issued
    if first("Y2"):
        accessed = _ris_date(first("Y2"))
        if accessed:
            bib["accessed"] = accessed
    lang = bib.get("language", "").lower()
    from ..zotero import map as zmap
    code = zmap._language({"language": lang, "title": bib.get("title") or ""})
    if code:
        bib["language"] = code
    else:
        bib.pop("language", None)
    bib_en: dict | None = None
    if first("TT") or one.get("TA"):
        bib_en = {}
        if first("TT"):
            bib_en["title"] = first("TT")
        people = [p for v in one.get("TA", []) if (p := _person(v))]
        if people:
            bib_en["author"] = people
    tags_ = list(dict.fromkeys(" ".join(v.split()) for v in one.get("KW", []) if v.strip()))
    paths: list[str] = []
    for v in one.get("L1", []) + one.get("L4", []):
        for item in v.split(";"):
            path = item.strip()
            if path.startswith("file://"):
                from urllib.parse import unquote
                path = unquote(path[7:])
                if re.match(r"^/[A-Za-z]:/", path):
                    path = path[1:]
            if path and not re.match(r"^https?://", path) and path not in paths:
                paths.append(path)
    return bib, bib_en, tags_, paths


def read(text: str, *, deadline: float | None = None, max_entries: int = 20000) -> dict:
    """Записи файла .ris: {entries: [{line, key, bib, bib_en?, tags, files, raw}], unread: [{line, reason}]}. Строка,
    которая не тег, продолжает значение предыдущего тега (так пишет EndNote); запись без TY или без ER названа."""
    import time
    entries: list[dict] = []
    unread: list[dict] = []
    current: list[tuple[str, str]] | None = None
    raw: list[str] = []
    start = 0

    def close(line: int) -> None:
        if len(entries) >= max_entries:
            unread.append({"line": line, "reason": "too_many"})
            return
        try:
            bib, bib_en, tags_, paths = to_bib(current or [])
        except Exception:                               # noqa: BLE001 — одна запись не держит остальные
            unread.append({"line": line, "reason": "broken"})
            return
        if not bib.get("title") and not bib.get("author") and not bib.get("DOI"):
            unread.append({"line": line, "reason": "empty"})
            return
        key = next((v.strip() for t, v in current or [] if t == "ID" and v.strip()), None)
        entry = {"line": line, "key": key, "bib": bib, "tags": tags_, "files": paths, "raw": "\n".join(raw)}
        if bib_en:
            entry["bib_en"] = bib_en
        entries.append(entry)
    for n, line in enumerate(text.splitlines(), start=1):
        if deadline is not None and n % 500 == 0 and time.monotonic() > deadline:
            raise TimeoutError("the file takes too long to read")
        m = _LINE.match(line.rstrip())
        if m:
            tag, value = m.group(1), (m.group(2) or "")
            if tag == "TY":
                if current is not None:
                    unread.append({"line": start, "reason": "broken"})
                current, raw, start = [("TY", value)], [line], n
                continue
            if current is None:
                unread.append({"line": n, "reason": "broken"})
                continue
            raw.append(line)
            if tag == "ER":
                close(start)
                current = None
                continue
            if len(value) > 65536:
                value = value[:65536]
            current.append((tag, value))
        elif line.strip() and current is not None and current:
            raw.append(line)
            tag, value = current[-1]
            current[-1] = (tag, f"{value} {line.strip()}")
    if current is not None:
        unread.append({"line": start, "reason": "broken"})
    return {"entries": entries, "unread": unread}
