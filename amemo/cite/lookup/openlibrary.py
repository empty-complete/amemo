"""OpenLibrary (lit-28): книга по ISBN, /api/books?bibkeys=ISBN:…&format=json&jscmd=data. Один запрос в секунду.
Пустой объект — книги нет."""
from __future__ import annotations

import json
import re
import urllib.parse


def url(isbn: str) -> str:
    return "https://openlibrary.org/api/books?" + urllib.parse.urlencode(
        {"bibkeys": f"ISBN:{isbn}", "format": "json", "jscmd": "data"})


def _name(full: str) -> dict:
    parts = " ".join(full.split()).rsplit(" ", 1)
    return {"family": parts[1], "given": parts[0]} if len(parts) == 2 else {"literal": full}


def fetch(isbn: str, get) -> tuple[str, list[dict]]:
    status, body = get(url(isbn), {"Accept": "application/json"})
    if status == 429 or status >= 500:
        return "busy", []
    if status != 200 or not body:
        return "nothing", []
    try:
        book = (json.loads(body) or {}).get(f"ISBN:{isbn}")
    except (ValueError, AttributeError):
        return "nothing", []
    if not isinstance(book, dict) or not book.get("title"):
        return "nothing", []
    ids = book.get("identifiers") or {}
    raw: dict = {"type": "book", "title": book["title"], "subtitle": book.get("subtitle"),
                 "author": [_name(a["name"]) for a in book.get("authors") or [] if isinstance(a, dict) and a.get("name")],
                 "publisher": ", ".join(p["name"] for p in book.get("publishers") or []
                                        if isinstance(p, dict) and p.get("name")) or None,
                 "publisher-place": ", ".join(p["name"] for p in book.get("publish_places") or []
                                              if isinstance(p, dict) and p.get("name")) or None,
                 "ISBN": [*(ids.get("isbn_13") or []), *(ids.get("isbn_10") or [])] or [isbn]}
    if book.get("number_of_pages"):
        raw["number-of-pages"] = str(book["number_of_pages"])
    year = re.search(r"\b(1[5-9]\d\d|20\d\d)\b", str(book.get("publish_date") or ""))
    if year:
        raw["issued"] = {"date-parts": [[int(year.group(1))]]}
    return "found", [raw]
