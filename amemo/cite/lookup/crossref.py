"""Поиск Crossref по названию (lit-28): последняя дорога, когда у карточки нет ни DOI, ни номера arXiv, ни ISBN.
Общий пул без адреса почты: один запрос в секунду. До трёх работ; сравнение с первой страницей — в lookup.compare."""
from __future__ import annotations

import json
import urllib.parse

ROWS = 3


def url(title: str) -> str:
    return "https://api.crossref.org/works?" + urllib.parse.urlencode({"query.bibliographic": title, "rows": ROWS})


def search(title: str, get) -> tuple[str, list[dict]]:
    status, body = get(url(title), {"Accept": "application/json"})
    if status == 429 or status >= 500:
        return "busy", []
    if status != 200 or not body:
        return "nothing", []
    try:
        items = ((json.loads(body) or {}).get("message") or {}).get("items") or []
    except (ValueError, AttributeError):
        return "nothing", []
    items = [i for i in items if isinstance(i, dict)][:ROWS]
    return ("found", items) if items else ("nothing", [])
