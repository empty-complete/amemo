"""arXiv (lit-28): работа по номеру, export.arxiv.org/api/query?id_list=… (Atom). Один запрос в 3 секунды.
Препринт хранится как тип CSL article с номером; DOI опубликованной статьи (arxiv:doi) — связь, а не DOI карточки."""
from __future__ import annotations

import urllib.parse
import xml.etree.ElementTree as ET

ATOM = "{http://www.w3.org/2005/Atom}"
ARXIV = "{http://arxiv.org/schemas/atom}"


def url(arxiv_id: str) -> str:
    return "https://export.arxiv.org/api/query?" + urllib.parse.urlencode({"id_list": arxiv_id})


def _text(node) -> str:
    return " ".join((node.text or "").split()) if node is not None else ""


def _name(full: str) -> dict:
    parts = full.rsplit(" ", 1)
    return {"family": parts[1], "given": parts[0]} if len(parts) == 2 else {"literal": full}


def fetch(arxiv_id: str, get) -> tuple[str, list[dict]]:
    status, body = get(url(arxiv_id), {"Accept": "application/atom+xml"})
    if status == 429 or status >= 500:
        return "busy", []
    if status != 200 or not body or b"<!DOCTYPE" in body[:200] or b"<!ENTITY" in body:
        return "nothing", []
    try:
        root = ET.fromstring(body)
    except ET.ParseError:
        return "nothing", []
    for entry in root.findall(ATOM + "entry"):
        title = _text(entry.find(ATOM + "title"))
        if not title or title.lower() == "error":
            continue
        published = _text(entry.find(ATOM + "published"))
        raw: dict = {"type": "article", "title": title, "publisher": "arXiv", "number": arxiv_id, "arxiv": arxiv_id,
                     "URL": f"https://arxiv.org/abs/{arxiv_id}",
                     "author": [_name(_text(a.find(ATOM + "name"))) for a in entry.findall(ATOM + "author")
                                if _text(a.find(ATOM + "name"))]}
        if published[:4].isdigit():
            raw["issued"] = {"date-parts": [[int(published[:4]), int(published[5:7]), int(published[8:10])]]}
        doi = _text(entry.find(ARXIV + "doi"))
        if doi:
            raw["relation"] = {"is-preprint-of": [{"id-type": "doi", "id": doi}]}
        return "found", [raw]
    return "nothing", []
