"""Цитаты в другом файле той же работы (литература, раздел 6.5): «Найти», «Принять» и «Ещё файл».

Файл сравнивается с цитатами записей: каждая ищется дословно, как в сверке (sources.normalize), но без нечёткого
поиска. Итог сверки источника здесь не меняется: он про тот файл, из которого цитата взята, а в другом файле она только
видна. Сравниваются текущие записи человека; запись облачного кристалла — нет.

  of_card(conn, card) — цитаты карточки из её файлов; неподтверждённая в своём файле (нечёткая, не найденная) не
    идёт: от другого файла её не ждут.
  needed(quotes) — что должно найтись в файле, чтобы его предложить; [] — цитаты слишком коротки, чтобы судить.
  fitting(file, cards, until=…) — чьи цитаты стоят в этом PDF все до одной.
  compare(conn, store, card, added) — (найдено, всего): цитаты потерянных файлов карточки в тексте новых.
  counted(conn, store, added) — то же по карточкам, для ответа службы: {"quotes": {"found", "total"}} или {}.
  beside(conn, store, object_id, n, page, quote) — другой файл карточки, где стоит цитата потерянного файла.
compare и beside читают только хранимый текст (object_text): файл не открывается, распознавание не идёт."""
from __future__ import annotations

import logging
import time
import uuid
from pathlib import Path
from typing import NamedTuple

import psycopg

from . import cards, objects, page_text, same_text, sources
from .legacy_entities import QUOTE_JOIN

log = logging.getLogger(__name__)

NEAR = 2                  # pages on each side of the cited one: a publisher adds a cover page
ENOUGH = 40               # characters of all the quotes together: one short common phrase proves nothing
SMALL = 40                # pages of a file that is searched whole for a quote without a page
STOOD = ("ok", "moved", "no_file", "no_text")      # verdicts that do not say the quote was not in its own file


class Quote(NamedTuple):
    object_id: uuid.UUID
    version: int
    text: str             # normalised
    page: int | None


def of_card(conn: psycopg.Connection, card) -> list[Quote]:
    card = str(card).removeprefix("atm:")
    rows = conn.execute(
        "SELECT DISTINCT s.object_id, s.object_version, s.edition_id, s.quote, coalesce(s.page, was.page), "
        "r.payload -> 'sources' -> s.position -> 'selectors' "
        f"FROM source s JOIN atom_current r ON r.id = s.atom_revision_id JOIN atom a ON a.id = r.atom_id {QUOTE_JOIN}"
        "WHERE s.quote IS NOT NULL AND a.status <> ALL(%(retired)s) "
        "AND coalesce(s.verdict, was.verdict, 'no_file') = ANY(%(stood)s) "
        "AND NOT EXISTS (SELECT 1 FROM remote rm WHERE rm.crystal = a.crystal) "
        "AND s.object_id IN (SELECT f.object_id FROM source f JOIN atom_current c ON c.id = f.atom_revision_id "
        "WHERE c.atom_id = %(card)s::uuid AND f.quote IS NULL) "
        "AND (s.edition_id IS NULL OR " + cards.or_joined("s.edition_id", "%(card)s::uuid") + ") "
        "ORDER BY s.object_id, s.object_version, s.quote",
        {"card": card, "retired": list(cards.RETIRED), "stood": list(STOOD)}).fetchall()
    out, holders = [], {}
    for object_id, version, edition, quote, page, selectors in rows:
        if page is None:
            page = next((sources.as_page(s.get("value")) for s in selectors or [] if s.get("type") == "page"), None)
        if edition is None:                              # a quote older than its card: the holder by the rule of 5.9
            key = (object_id, version, page)
            if key not in holders:
                holders[key] = cards.holder(conn, *key)
            if holders[key] != f"atm:{card}":
                continue
        text = sources.normalize(quote)[0]
        if text:
            out.append(Quote(object_id, version, text, page))
    return out


def needed(quotes: list[Quote]) -> list[tuple[str, int | None]]:
    """(текст, страница) без повторов, длинные первыми: чужой файл отпадает на первой же."""
    out = {(q.text, q.page) for q in quotes if len(q.text) >= sources.MIN_QUOTE}
    if sum(len(text) for text in {text for text, _ in out}) < ENOUGH:
        return []
    return sorted(out, key=lambda q: (-len(q[0]), q[0], q[1] or 0))


def fitting(file: Path, waiting: list[tuple[object, list]], *, until: float | None = None) -> list:
    """Ключи из waiting [(ключ, needed(…))], у которых каждая цитата есть в этом PDF: на своей странице или не дальше
    NEAR от неё; цитата без страницы — где угодно в файле до SMALL страниц, в большом её не ищут, и карточка не
    подходит. Файл без текста, битый или закрытый не подходит никому. until — время, после которого остальные
    карточки не смотрятся."""
    out: list = []
    try:
        import pymupdf
        with pymupdf.open(file) as doc:
            read: dict[int, str] = {}

            def text_of(n: int) -> str:
                if n not in read:
                    read[n] = sources.normalize(doc[n - 1].get_text())[0]
                return read[n]

            def stands(text: str, page: int | None) -> bool:
                count = doc.page_count
                if page is None:
                    return count <= SMALL and any(text in text_of(n) for n in range(1, count + 1))
                near = range(max(1, page - NEAR), min(count, page + NEAR) + 1)
                return any(text in text_of(n) for n in sorted(near, key=lambda n: abs(n - page)))

            for key, quotes in waiting:
                if until is not None and time.monotonic() > until:
                    break
                if quotes and all(stands(text, page) for text, page in quotes):
                    out.append(key)
    except Exception:                               # noqa: BLE001 — a broken or closed file is not a match
        return []
    return out


def _stored(conn, object_id, n: int | None, *, whole: bool = False) -> list[tuple[int, str]]:
    """(страница, текст) хранимого текста версии (None — последней); забытый, скан, документ из Zotero — []. whole —
    [] и тогда, когда прочитаны не все страницы (папка читает только первые и последнюю): по части нельзя сказать «не
    найдена»."""
    row = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = coalesce(%s, (SELECT max(m.n) "
                       "FROM object_version m WHERE m.object_id = %s))", (object_id, n, object_id)).fetchone()
    if row is None or row[0] is None or page_text.forgotten(conn, row[0]):
        return []
    pages = conn.execute("SELECT page, text FROM object_text WHERE digest = %s AND page > 0 ORDER BY page",
                         (row[0],)).fetchall()
    if whole:
        facts = conn.execute("SELECT pages FROM object_facts WHERE digest = %s", (row[0],)).fetchone()
        if facts is not None and (facts[0] or 0) > len(pages):
            return []
    return [(number, text) for number, text in pages if text.strip()]


def _lost(conn, store, object_id, n: int) -> bool:
    """Байтов версии нет, и нет другой версии с тем же текстом: цитату в её файле показать нечем (6.6)."""
    return (objects.file_state(conn, store, object_id, n) == "not_found"
            and not any(objects.file_state(conn, store, object_id, k) != "not_found"
                        for k in same_text.kin(conn, objects.object_uuid(object_id), n)))


def compare(conn: psycopg.Connection, store, card, added: list[tuple]) -> tuple[int, int] | None:
    """added — [(object_id, версия или None)] файлов, которые карточка только что получила. Каждая цитата считается
    один раз. None — у новых файлов нет хранимого текста или у карточки нет цитат из потерянных файлов: сказать
    нечего."""
    texts = [sources.normalize(text)[0] for object_id, n in added
             for _, text in _stored(conn, objects.object_uuid(object_id), n, whole=True)]
    if not texts:
        return None
    new = {objects.object_uuid(object_id) for object_id, _ in added}
    lost: dict[tuple, bool] = {}
    quotes = set()
    for q in of_card(conn, card):
        key = (q.object_id, q.version)
        if q.object_id in new:
            continue
        if key not in lost:
            lost[key] = _lost(conn, store, *key)
        if lost[key]:
            quotes.add(q.text)
    if not quotes:
        return None
    return sum(any(quote in text for text in texts) for quote in quotes), len(quotes)


def counted(conn: psycopg.Connection, store, added: dict[str, list[tuple]]) -> dict:
    """added — карточка → её новые файлы. Файлы уже добавлены: сбой сверки пишется в журнал и ответа не отменяет."""
    found = total = 0
    for card, files in added.items():
        try:
            got = compare(conn, store, card, files)
        except Exception:                           # noqa: BLE001 — the file is added whatever the look at it meets
            log.warning("the quotes were not compared with the added file", exc_info=True)
            continue
        if got is not None:
            found, total = found + got[0], total + got[1]
    return {"quotes": {"found": found, "total": total}} if total else {}


def beside(conn: psycopg.Connection, store, object_id, n: int, page: int | None, quote: str) -> dict | None:
    """{object, version, page, name} — файл той же карточки, который здесь есть и в котором эта цитата стоит дословно;
    страница — ближайшая к названной. Свой файл на месте — None: другой не нужен."""
    text = sources.normalize(quote)[0]
    object_id = objects.object_uuid(object_id)
    if not text or not _lost(conn, store, object_id, n):
        return None
    card = cards.holder(conn, object_id, n, page)
    row = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s",
                       (card.removeprefix("atm:"),)).fetchone() if card else None
    for src in (row[0].get("sources") or []) if row and isinstance(row[0], dict) else []:
        ref = src.get("object")
        if src.get("quote") or not isinstance(ref, str) or not ref.startswith("obj:"):
            continue
        other = objects.object_uuid(ref)
        version, _ = cards.present(conn, other, src.get("object_version"))
        if other == object_id or version is None or objects.file_state(conn, store, other, version) == "not_found":
            continue
        for number, words in sorted(_stored(conn, other, version), key=lambda p: (abs(p[0] - (page or p[0])), p[0])):
            if text in sources.normalize(words)[0]:
                name = conn.execute("SELECT original_name FROM object WHERE id = %s", (other,)).fetchone()[0]
                return {"object": str(other), "version": version, "page": number, "name": name or ""}
    return None
