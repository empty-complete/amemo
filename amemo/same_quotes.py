"""Цитаты в другом файле той же работы (литература, раздел 6.5): второй шаг «Найти».

Файл сравнивается с цитатами записей: каждая ищется дословно, как в сверке (sources.normalize), но без нечёткого
поиска. Итог сверки источника здесь не меняется: он про тот файл, из которого цитата взята, а в другом файле она только
видна. Сравниваются текущие записи человека; запись облачного кристалла — нет.

  of_card(conn, card) — цитаты карточки из её файлов; неподтверждённая в своём файле (нечёткая, не найденная) не
    идёт: от другого файла её не ждут.
  needed(quotes) — что должно найтись в файле, чтобы его предложить; [] — цитаты слишком коротки, чтобы судить.
  fitting(file, cards, until=…) — чьи цитаты стоят в этом PDF все до одной.
"""
from __future__ import annotations

import time
import uuid
from pathlib import Path
from typing import NamedTuple

import psycopg

from . import cards, sources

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
        "SELECT DISTINCT s.object_id, s.object_version, s.edition_id, s.quote, s.page, "
        "r.payload -> 'sources' -> s.position -> 'selectors' "
        "FROM source s JOIN atom_current r ON r.id = s.atom_revision_id JOIN atom a ON a.id = r.atom_id "
        "WHERE s.quote IS NOT NULL AND a.status <> ALL(%(retired)s) AND coalesce(s.verdict, 'no_file') = ANY(%(stood)s) "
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
