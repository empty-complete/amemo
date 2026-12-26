"""doi.org (lit-28): CSL-JSON по DOI через согласование содержимого. Один запрос покрывает Crossref, DataCite и
mEDRA: doi.org отправляет его в реестр DOI. Ответ Crossref уже несёт updated-by (отзыв) и relation (препринт).
200 — найдено; 204 — у DOI нет данных; 404 — DOI нет; 406 — этот вид не отдаётся; 429 и 5xx — служба занята."""
from __future__ import annotations

import json
import urllib.parse

ACCEPT = "application/vnd.citationstyles.csl+json"


def url(doi: str) -> str:
    return "https://doi.org/" + urllib.parse.quote(doi, safe="/:;()._-")


def fetch(doi: str, get) -> tuple[str, list[dict]]:
    status, body = get(url(doi), {"Accept": ACCEPT})
    if status == 429 or status >= 500:
        return "busy", []
    if status != 200 or not body:
        return "nothing", []
    try:
        raw = json.loads(body)
    except ValueError:
        return "nothing", []
    return ("found", [raw]) if isinstance(raw, dict) else ("nothing", [])
