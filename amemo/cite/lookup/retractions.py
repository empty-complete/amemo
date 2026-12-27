"""«Отозванные» (lit-28; спецификация 5.6, пункт 9): DOI всей библиотеки сверяются на этом компьютере со списком
Retraction Watch, который Crossref держит на GitLab. Список скачивается только по нажатию «Проверить», лежит в папке
состояния (settings.state/retractions) и в пакет не входит; ни один DOI не уходит с компьютера.

Условия этих данных ещё не подтверждены владельцем (спецификация, глава 17): копии списка в репозитории нет.
download — скачать и разобрать; index — DOI отозванной работы → DOI извещения и дата; save и load — копия на
компьютере с адресом источника и временем; retracted — какие DOI из данных отозваны."""
from __future__ import annotations

import csv
import io
import json
import os
from datetime import datetime, timezone
from pathlib import Path

from ... import cards
from . import Offline

SOURCE = "https://gitlab.com/crossref/retraction-watch-data"
URL = SOURCE + "/-/raw/main/retraction_watch.csv"
MAX_LIST = 512 * 1024 * 1024
TIMEOUT = 300.0
DEADLINE = 600.0               # секунд на весь список


class Unavailable(Exception):
    """Список не скачался: state busy (служба ответила отказом) или offline."""

    def __init__(self, state: str):
        super().__init__(state)
        self.state = state


def _date(text: str) -> str:
    """«7/16/2026 0:00» → 2026-07-16; иначе как было."""
    head = (text or "").split(" ")[0]
    try:
        return datetime.strptime(head, "%m/%d/%Y").date().isoformat()
    except ValueError:
        return head


def index(text: str) -> dict[str, dict]:
    """DOI (приведённый) → {"notice", "date"} для работ с извещением Retraction и без позднего Reinstatement."""
    found: dict[str, dict] = {}
    back: dict[str, str] = {}
    for row in csv.DictReader(io.StringIO(text)):
        doi = cards.doi(row.get("OriginalPaperDOI"))
        if not doi:
            continue
        nature = (row.get("RetractionNature") or "").strip().lower()
        date = _date(row.get("RetractionDate") or "")
        if nature == "retraction":
            if doi not in found or date > found[doi]["date"]:
                found[doi] = {"notice": cards.doi(row.get("RetractionDOI")) or "", "date": date}
        elif nature == "reinstatement":
            back[doi] = max(back.get(doi, ""), date)
    return {doi: one for doi, one in found.items() if not (doi in back and back[doi] >= one["date"])}


def download(get=None) -> dict[str, dict]:
    """Скачать список по нажатию и разобрать. Сбой — Unavailable."""
    if get is None:
        import http.client
        import urllib.error
        import urllib.request

        from . import USER_AGENT, open_read

        def get(url, headers):
            request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, **headers})
            try:
                status, body, length = open_read(request, limit=MAX_LIST, seconds=DEADLINE, timeout=TIMEOUT)
                # a read returns fewer bytes without an error when the connection closes early
                if length and length.isdigit() and len(body) < min(int(length), MAX_LIST):
                    raise Offline(f"the list stopped at {len(body)} of {length} bytes")
                return status, body
            except urllib.error.HTTPError as e:
                return e.code, b""
            except (OSError, ValueError, http.client.HTTPException) as e:
                raise Offline(str(e)) from None
    try:
        status, body = get(URL, {"Accept": "text/csv"})
    except Offline:
        raise Unavailable("offline") from None
    if status != 200 or not body:
        raise Unavailable("busy")
    text = body.decode("utf-8-sig", errors="replace")
    head = next(csv.reader(io.StringIO(text.split("\n", 1)[0])), [])
    if "OriginalPaperDOI" not in head or "RetractionNature" not in head:
        raise Unavailable("busy")                  # a page that is not the list (a sign-in page after a move)
    rows = index(text)
    if not rows:
        raise Unavailable("busy")                  # the list is never empty: it was cut before its first retraction
    return rows


def _file(state: Path) -> Path:
    return Path(state) / "retractions" / "retraction_watch.json"


def save(state: Path, rows: dict[str, dict]) -> dict:
    """Копия на этом компьютере; ответ — источник и время для экрана."""
    meta = {"source": SOURCE, "fetched": datetime.now(timezone.utc).isoformat(timespec="seconds"), "count": len(rows)}
    path = _file(state)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps({**meta, "rows": rows}, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, path)
    return meta


def load(state: Path) -> tuple[dict, dict] | None:
    """(источник и время, строки) последней копии или None."""
    try:
        data = json.loads(_file(state).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    rows = data.pop("rows", {}) if isinstance(data, dict) else {}
    return data, rows


def retracted(dois: dict[str, object], rows: dict[str, dict]) -> dict[object, dict]:
    """{ключ: DOI} → {ключ: строка списка} для отозванных."""
    out = {}
    for key, value in dois.items():
        doi = cards.doi(value)
        if doi and doi in rows:
            out[key] = rows[doi]
    return out


# --- запасная дорога (спецификация, глава 17, вопрос 6): DOI уходят в Crossref по нажатию, когда списка нет ---

CROSSREF = "https://api.crossref.org"
BATCH = 50                     # DOI в одном запросе: повтор фильтра updates — «или»
ROWS = 1000


def crossref_url(dois: list[str]) -> str:
    """Извещения, которые обновляют любой из DOI пачки (фильтр updates)."""
    import urllib.parse
    return CROSSREF + "/works?" + urllib.parse.urlencode(
        {"filter": ",".join(f"updates:{d}" for d in dois), "rows": ROWS})


def crossref_retracted(dois: list[str], get, wait=lambda: None) -> set[str]:
    """Какие из DOI (приведённых) Crossref называет отозванными: у извещения в update-to есть этот DOI с типом
    retraction. Сбой — Unavailable, как у списка."""
    found: set[str] = set()
    for start in range(0, len(dois), BATCH):
        part = dois[start:start + BATCH]
        wait()
        try:
            status, body = get(crossref_url(part), {"Accept": "application/json"})
        except Offline:
            raise Unavailable("offline") from None
        if status != 200 or not body:
            raise Unavailable("busy")
        try:
            items = ((json.loads(body) or {}).get("message") or {}).get("items") or []
        except (ValueError, AttributeError):
            raise Unavailable("busy") from None
        asked = set(part)
        for item in items:
            for update in (item.get("update-to") or []) if isinstance(item, dict) else []:
                doi = cards.doi(update.get("DOI")) if isinstance(update, dict) else None
                if doi in asked and str(update.get("type") or "").lower() == "retraction":
                    found.add(doi)
    return found
