"""Файл CSL-JSON (литература 8.1, lit-26): «Zotero · .json» и «Pandoc, Obsidian · .json». Только он оставляет
стандарт стандартом. Карточка уже лежит в CSL-JSON: в файл идёт её bib с id по метке; путей в нём нет — поля для них
в CSL-JSON нет."""
from __future__ import annotations

import json

from . import citekeys


def write(cards: list[dict], *, paths: dict[str, list[str]] | None = None) -> str:
    """Файл .json: cards — [{id, bib, key}]; paths не пишутся (в CSL-JSON для них нет поля)."""
    items = []
    for card, names in citekeys.names_of(cards):
        bib = dict(card.get("bib") or {})
        bib.setdefault("type", "document")
        for key in names:           # the same item under each other name the article may cite (files-lists-6)
            items.append({"id": key, **{k: v for k, v in bib.items() if k != "id"}, "citation-key": key})
    return json.dumps(items, ensure_ascii=False, indent=2) + "\n"


# --- чтение (литература 8.2, lit-27): карточка уже CSL-JSON; берутся только переменные CSL ---
# Заметки (note, annote) и ключевые слова (keyword) остаются в исходной записи; keyword ждёт предложением «Теги».

_TEXT = ("title", "title-short", "container-title", "container-title-short", "collection-title", "collection-number",
         "volume", "issue", "page", "number-of-pages", "number-of-volumes", "edition", "publisher",
         "publisher-place", "number", "authority", "genre", "status", "event-title", "event-place", "DOI", "ISSN",
         "URL", "language", "abstract", "version", "archive", "archive_location", "call-number", "jurisdiction",
         "medium", "section", "chapter-number", "references", "dimensions", "scale", "source")
_PEOPLE = ("author", "editor", "translator", "container-author", "collection-editor", "director", "recipient",
           "interviewer", "illustrator", "composer", "reviewed-author", "editorial-director")
_DATES = ("issued", "accessed", "submitted", "original-date", "event-date")


def _person(p) -> dict | None:
    if isinstance(p, str):
        from . import names
        return names.person(p)
    if not isinstance(p, dict):
        return None
    out = {k: " ".join(str(p[k]).split()) for k in ("family", "given", "literal", "non-dropping-particle",
                                                     "dropping-particle", "suffix")
           if isinstance(p.get(k), (str, int)) and str(p[k]).strip()}
    return out if out.get("family") or out.get("literal") else None


def _date(value) -> dict | None:
    from ..zotero import map as zmap
    if isinstance(value, dict):
        parts = value.get("date-parts")
        if isinstance(parts, list) and parts and isinstance(parts[0], list) and parts[0]:
            try:
                first = [int(x) for x in parts[0][:3]]
            except (TypeError, ValueError):
                first = []
            if first:
                return {"date-parts": [first]}
        if isinstance(value.get("raw"), str):
            return zmap.date(value["raw"])
        if isinstance(value.get("literal"), str):
            return {"raw": value["literal"]}
        return None
    return zmap.date(str(value)) if isinstance(value, (str, int)) else None


def to_bib(item: dict) -> tuple[dict, list[str]]:
    """(bib, ключевые слова) из одного элемента CSL-JSON."""
    import re
    bib: dict = {"type": item.get("type") if isinstance(item.get("type"), str) and item["type"] else "document"}
    for name in _TEXT:
        value = item.get(name)
        if isinstance(value, (str, int, float)) and not isinstance(value, bool) and str(value).strip():
            bib[name] = " ".join(str(value).split()) if name != "abstract" else str(value).strip()
    isbn = item.get("ISBN")
    if isinstance(isbn, list):
        isbn = [str(x).strip() for x in isbn if str(x).strip()]
        if isbn:
            bib["ISBN"] = isbn if len(isbn) > 1 else isbn[0]
    elif isinstance(isbn, (str, int)) and str(isbn).strip():
        parts = [x for x in re.split(r"[\s,;]+", str(isbn)) if x]
        bib["ISBN"] = parts if len(parts) > 1 else parts[0]
    for role in _PEOPLE:
        people = [p for x in item.get(role) or [] if (p := _person(x))] if isinstance(item.get(role), list) else []
        if people:
            bib[role] = people
    for name in _DATES:
        if name in item and (d := _date(item[name])):
            bib[name] = d
    if not bib.get("language"):
        from ..zotero import map as zmap
        found = zmap._language({"title": bib.get("title") or ""})
        if found:
            bib["language"] = found
    elif re.fullmatch(r"[A-Za-z]{2}([-_][A-Za-z]+)?", bib["language"]):
        bib["language"] = bib["language"][:2].lower()
    key = item.get("citation-key") or item.get("id")
    if isinstance(key, str) and citekeys.valid(key):
        bib["citation-key"] = key
    words = item.get("keyword")
    tags = [w.strip() for w in re.split(r"[;,]", words) if w.strip()] if isinstance(words, str) else []
    return bib, list(dict.fromkeys(tags))


def read(text: str, *, deadline: float | None = None, max_entries: int = 20000) -> dict:
    """Элементы файла .json (массив, или {items: […]}, или один элемент): {entries: […], unread: [{line, reason}]}.
    Номер «строки» здесь — номер элемента в массиве, начиная с 1."""
    import time
    try:
        # «\ud800» written as an escape in the file: a lone surrogate cannot be stored or hashed as UTF-8
        data = json.loads(text)
        data = json.loads(json.dumps(data, ensure_ascii=False).encode("utf-8", "replace").decode("utf-8"))
    except (ValueError, RecursionError) as e:
        return {"entries": [], "unread": [{"line": getattr(e, "lineno", 1), "reason": "broken"}]}
    if isinstance(data, dict):
        data = data.get("items") if isinstance(data.get("items"), list) else [data]
    if not isinstance(data, list):
        return {"entries": [], "unread": [{"line": 1, "reason": "broken"}]}
    entries: list[dict] = []
    unread: list[dict] = []
    for n, item in enumerate(data, start=1):
        if deadline is not None and n % 500 == 0 and time.monotonic() > deadline:
            raise TimeoutError("the file takes too long to read")
        if len(entries) >= max_entries:
            unread.append({"line": n, "reason": "too_many"})
            continue
        if not isinstance(item, dict):
            unread.append({"line": n, "reason": "broken"})
            continue
        try:
            bib, tags = to_bib(item)
        except Exception:                               # noqa: BLE001 — один элемент не держит остальные
            unread.append({"line": n, "reason": "broken"})
            continue
        if not bib.get("title") and not bib.get("author") and not bib.get("DOI"):
            unread.append({"line": n, "reason": "empty"})
            continue
        entries.append({"line": n, "key": bib.get("citation-key"), "bib": bib, "tags": tags, "files": [],
                        "raw": json.dumps(item, ensure_ascii=False, sort_keys=True)})
    return {"entries": entries, "unread": unread}
