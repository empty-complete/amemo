"""Забота о документах: строки со счётом вверху страницы «Документы» (спецификация настроек a20, раздел 5.2).

  view(conn, state) — ответ страницы: lines — только строки выше нуля, в порядке раздела 5.2, каждая с тем, что нужно
    её кнопке; filters — числа фильтров списка; status — последний взгляд на диск и работы заботы.
  status(conn) — то, что страница спрашивает, пока работа идёт: checked_at — когда кончился последний целый взгляд;
    partial — новейший взгляд остановлен или прочёл не всё («Проверено не всё», а не «Всё в порядке»); due — пора
    посмотреть ещё раз (страница сама нажимает «look»); jobs — работы заботы с итогом: идущие и конченные недавно.
  trashed(conn) — вложения в корзине Zotero, которых нет больше нигде; extra(conn) — лишние копии. Их же берут работы
    (amemo/care_jobs.py), поэтому уходит ровно то, что было показано.

Ответ не читает диск: он считает по записанному. Что лежит на диске сейчас, узнаёт взгляд — работа care_look.
Видимость записей ставит вызывающий (visibility.using), как у списка документов."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import psycopg

from . import doc_jobs, document_list, file_requests, held, moved, page_text, places, review, scans

LOOK, FIND, KEEP, CARDS, SCANS, EXTRA = KINDS = ("care_look", "care_find", "care_keep", "care_cards", "care_scans",
                                                 "care_extra")
RECENT = timedelta(minutes=10)      # столько видна конченная работа; столько же годится последний взгляд

# Файл вложения лежит у самого Zotero и уйдёт с очисткой его корзины; linked_file — файл человека, он останется
STORED = ("imported_file", "imported_url")

TRASHED = (
    "SELECT DISTINCT ON (coalesce(z.object_id::text, z.library || '/' || z.attachment_key)) z.library, z.item_key, "
    "z.attachment_key, z.object_id, z.n FROM zotero_item z JOIN zotero_link l ON l.library = z.library "
    "LEFT JOIN object_version v ON v.object_id = z.object_id AND v.n = z.n LEFT JOIN atom a ON a.id = z.atom_id "
    "WHERE z.trashed_at IS NOT NULL AND z.gone_at IS NULL AND z.attachment_key <> '' AND z.link_mode = ANY(%(modes)s) "
    "AND l.enabled AND EXISTS (SELECT 1 FROM zotero_link own WHERE own.library = 'user' AND own.enabled) "
    # убранная из списка карточка: её файла человек не ждёт
    "AND NOT coalesce(" + document_list.TAKEN.format("a") + ", false) "
    "AND NOT EXISTS (SELECT 1 FROM object_copy c WHERE c.digest = v.digest) "
    "AND NOT EXISTS (SELECT 1 FROM object_version w JOIN object_place p ON p.object_id = w.object_id AND p.n = w.n "
    "WHERE w.digest = v.digest AND p.kind = 'path' AND p.gone_at IS NULL AND p.seen_at IS NOT NULL) "
    "ORDER BY coalesce(z.object_id::text, z.library || '/' || z.attachment_key), z.library, z.item_key")

# Прежняя раскладка (object) держит версии файла одним объектом хранилища, и он убирается целиком: строка о нём одна.
# seen — места отпечатка, которые ответили на последний взгляд; оба соединения — разом, а не вопросом на каждую копию
COPIES = (
    "SELECT c.layout, coalesce(c.object_id, own.object_id), coalesce(c.n, own.n), c.origin, own.size, "
    "coalesce(seen.live, '[]'::jsonb) FROM object_copy c "
    "JOIN (SELECT DISTINCT ON (v.digest) v.digest, v.object_id, v.n, v.size FROM object_version v "
    "WHERE v.digest IN (SELECT digest FROM object_copy) ORDER BY v.digest, v.object_id, v.n) own "
    "ON own.digest = c.digest "
    "LEFT JOIN (SELECT pv.digest, jsonb_agg(jsonb_build_array(p.host, p.value)) AS live FROM object_version pv "
    "JOIN object_place p ON p.object_id = pv.object_id AND p.n = pv.n WHERE p.kind = 'path' AND p.gone_at IS NULL "
    "AND p.seen_at IS NOT NULL GROUP BY pv.digest) seen ON seen.digest = c.digest ORDER BY 2, 3")

CHANGED = (
    "SELECT count(DISTINCT x.object_id), count(DISTINCT ri.record_id) FROM review_item ri CROSS JOIN LATERAL ("
    + review.CHANGED_FILES + ") x WHERE ri.reason = 'source_changed' AND ri.state = ANY(%s) AND ")

DUPLICATES = (
    "SELECT count(*) FROM review_item ri JOIN atom rec ON rec.id = ri.record_id "
    "JOIN atom_revision ar ON ar.id = ri.atom_revision_id WHERE ri.reason = 'duplicate' "
    "AND ri.state = ANY(%(open)s) AND ar.payload->>'kind' IN ('document', 'edition') AND "
    + review.CARD_PAIR + " AND ")


def trashed(conn: psycopg.Connection) -> list[list]:
    """[библиотека, ключ элемента, ключ вложения, объект или None, версия или None] — файлы в корзине Zotero, у
    которых здесь нет ни копии, ни другого места."""
    return [[library, item, key, str(object_id) if object_id else None, n] for library, item, key, object_id, n
            in conn.execute(TRASHED, {"modes": list(STORED)}).fetchall()]


def extra(conn: psycopg.Connection) -> list[list]:
    """[объект, версия, копий, байтов] — копии, чьи файлы есть и у самого человека: место ответило на последний
    взгляд и считается (places.counts). Одна строка — одно удаление (copies.forget); оно читает файл заново. Копия,
    которую человек оставил сам («Хранить копию»), лишней не бывает."""
    return _copies(conn)[0]


def _copies(conn: psycopg.Connection) -> tuple[list[list], int]:
    counts = places.counter()
    protected = 0
    holders: dict[tuple, list] = {}
    for layout, object_id, n, origin, size, seen in conn.execute(COPIES).fetchall():
        there = any((path := places.path_of(host, value)) is not None and counts(path) for host, value in seen)
        if not there:
            protected += 1
        one = holders.setdefault((layout, object_id, None if layout == "object" else n),
                                 [str(object_id), n, 0, 0, True])
        one[1], one[2], one[3] = n, one[2] + 1, one[3] + (size or 0)
        one[4] = one[4] and there and origin != "press"
    return [one[:4] for one in holders.values() if one[4]], protected


def extra_size(conn: psycopg.Connection) -> dict:
    """Числа, которые человек видит перед «Убрать»: копий, прежних версий с текстом и байтов вместе."""
    (spare, protected), (texts, size) = _copies(conn), page_text.unused(conn)
    return {"copies": sum(one[2] for one in spare), "texts": texts, "protected": protected,
            "bytes": sum(one[3] for one in spare) + size}


def lines(conn: psycopg.Connection, state=None) -> list[dict]:
    found: list[dict] = []

    def line(code: str, count: int, **more) -> None:
        if count > 0:
            found.append({"code": code, "count": count, **more})

    asked = file_requests.open_(conn, state)["items"]
    line("requests", len(asked), items=asked)
    line("zotero_trash", len(trashed(conn)))
    line("not_found", len(moved.lost(conn)))
    waiting, size = held.waiting(conn)
    line("no_place", waiting, bytes=size, files=held.files(conn) if waiting else [])
    seen = review.visible_item("ri")
    files, records = conn.execute(CHANGED + seen, (list(review.OPEN),)).fetchone()
    line("changed", files, records=records)
    pairs = {"open": list(review.OPEN), "retired": list(review.CLOSING_STATUSES)}
    line("duplicates", conn.execute(DUPLICATES + seen, pairs).fetchone()[0])
    line("no_card", document_list.no_card(conn))
    line("scans", scans.count(conn))
    spare = extra_size(conn)
    line("extra", spare["copies"] + spare["texts"] if spare["bytes"] else 0, **spare)
    return found


def status(conn: psycopg.Connection) -> dict:
    now = datetime.now(timezone.utc)
    latest = {job["kind"]: job for job in doc_jobs.last(conn, list(KINDS))}
    look = latest.get(LOOK)
    whole = conn.execute("SELECT max(finished_at) FROM doc_job WHERE kind = %s AND state = 'done' AND failed = 0",
                         (LOOK,)).fetchone()[0]
    ended = _ended(look)
    return {"checked_at": whole.isoformat() if whole else None,
            "partial": look is not None and look["state"] != "running" and not (look["state"] == "done"
                                                                                and look["failed"] == 0),
            "due": look is None or (look["state"] != "running" and (ended is None or now - ended > RECENT)),
            "jobs": [_job(conn, latest[kind]) for kind in KINDS if kind in latest
                     and (latest[kind]["state"] == "running" or now - (_ended(latest[kind]) or now) <= RECENT)]}


def _ended(job: dict | None) -> datetime | None:
    at = (job["finished_at"] or job["stopped_at"]) if job is not None else None
    return datetime.fromisoformat(at) if at else None


def _job(conn, job: dict) -> dict:
    """Предложенные файлы работа держит номерами: подпись карточки и имя — на языке вызова, путь — никогда."""
    result = job["result"] if isinstance(job["result"], dict) else {}
    if "offers" in result:
        result = {**result, "offers": moved.offers(conn, result["offers"])}
    return {**job, "result": result}


def view(conn: psycopg.Connection, state=None) -> dict:
    return {"lines": lines(conn, state), "filters": document_list.counts(conn), **status(conn)}
