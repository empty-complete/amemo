"""Сканы без текста: счёт и «Распознать» (забота о документах, amemo/care.py).

Скан — PDF, у которого amemo не нашёл текстового слоя и который ещё не распознан: строка object_text с page 0 и
text_source image, или файл из папки, у которого прочитаны только страницы карточки и все они — картинки
(object_facts.read_pages пуст). Не считаются: текст, который человек велел забыть; документ из Zotero (его текст держит
Zotero); файл, байтов которого здесь нет; убранный из списка.

  count(conn) — сколько их; next_(conn, …) — следующий по порядку id; only — один файл («Распознать» на его странице).
  read_page(conn, store, object_id, n) — одна страница за шаг. Строка page 0 стоит, пока прочитано не всё: скан
    остаётся сканом, и «Стоп» посреди длинного файла ничего не портит — прочитанные страницы не читаются снова.
Файл читается здесь, на этом компьютере; чем распознавать, говорит sources.ocr_languages."""
from __future__ import annotations

import uuid

import psycopg

from . import cards, document_list, objects, sources
from .ocfl_store import ObjectStore

FIRST = uuid.UUID(int=0)

# SQL: у последней версии v файла o здесь есть байты, по записанному: копия, придержанные байты, место, которое ответило
# на последний взгляд, или путь папки документов без записанного места
_HERE = ("(EXISTS (SELECT 1 FROM object_copy c WHERE c.digest = v.digest) "
         "OR EXISTS (SELECT 1 FROM object_held h WHERE h.digest = v.digest) "
         "OR EXISTS (SELECT 1 FROM object_place p WHERE p.object_id = o.id AND p.n = v.n AND p.kind = 'path' "
         "AND p.gone_at IS NULL AND p.seen_at IS NOT NULL) "
         "OR (EXISTS (SELECT 1 FROM object_path op WHERE op.object_id = o.id) "
         "AND NOT EXISTS (SELECT 1 FROM object_place p WHERE p.object_id = o.id)))")

SCAN = ("FROM object o JOIN LATERAL (SELECT lv.n, lv.digest FROM object_version lv WHERE lv.object_id = o.id "
        "ORDER BY lv.n DESC LIMIT 1) v ON true WHERE o.kind = 'file' AND v.digest IS NOT NULL "
        # подзапрос по ключу (digest, page), а не соединение: страниц в базе миллионы
        "AND ((SELECT t.text_source FROM object_text t WHERE t.digest = v.digest AND t.page = 0) = 'image' "
        "OR (EXISTS (SELECT 1 FROM object_facts f WHERE f.digest = v.digest AND f.pages > 0 "
        "AND f.read_pages = '[]'::jsonb) AND NOT EXISTS (SELECT 1 FROM object_text t WHERE t.digest = v.digest))) "
        "AND NOT EXISTS (SELECT 1 FROM object_facts f WHERE f.digest = v.digest AND f.forgotten_at IS NOT NULL) "
        "AND NOT EXISTS (SELECT 1 FROM object_version zv JOIN object_place z ON z.object_id = zv.object_id "
        "AND z.n = zv.n WHERE zv.digest = v.digest AND z.kind = 'zotero' AND z.gone_at IS NULL) "
        "AND " + _HERE + " AND NOT (EXISTS (" + document_list.ARCHIVED + ") AND NOT EXISTS (" + cards.HOLDER + "))")

ONLY = " AND (%(only)s::uuid IS NULL OR o.id = %(only)s::uuid)"


def count(conn: psycopg.Connection, only: uuid.UUID | None = None) -> int:
    """only — этот файл: 1, если он скан без текста."""
    return conn.execute("SELECT count(*) " + SCAN + ONLY,
                        {"retired": document_list.RETIRED, "only": only}).fetchone()[0]


def next_(conn: psycopg.Connection, start: uuid.UUID = FIRST, *, again: bool = False,
          only: uuid.UUID | None = None) -> tuple | None:
    """(id, версия, имя) первого скана после start; again — и сам start: его читают дальше; only — только этот."""
    return conn.execute("SELECT o.id, v.n, coalesce(o.original_name, '') " + SCAN + ONLY + " AND o.id >= %(start)s "
                        "AND (%(again)s OR o.id <> %(start)s) ORDER BY o.id LIMIT 1", {
                            "retired": document_list.RETIRED, "start": start, "again": again, "only": only}).fetchone()


def read_page(conn: psycopg.Connection, store: ObjectStore, object_id: uuid.UUID, n: int) -> tuple[int, int]:
    """Первая непрочитанная страница скана — в object_text: (прочитано, всего) после неё. Последняя убирает строку
    page 0; если текста не нашлось ни на одной, вместо страниц остаётся page 0 с none. Байтов нет — NotHere,
    распознать нечем — sources.OcrError, файл не читается — ValueError."""
    digest = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                          (object_id, n)).fetchone()[0]
    total, read = objects._facts_pages(conn, digest)
    done = set(read or [])
    number = next(k for k in range(1, len(done) + 2) if k not in done)
    if total is None or number <= total:
        file, how = objects._find(conn, store, object_id, n)            # без поиска по папкам: его ведёт «Найти»
        if file is None or how == "not_downloaded" or objects._file_digest(file, None) != digest:
            raise objects.NotHere(f"obj:{object_id} v{n}: the file is not here")
        text, source, total = sources.read_page(file, number)
        text = objects._nfc(text.replace("\x00", ""))
        done.add(number)
    with conn.transaction():
        conn.execute("SELECT set_config('amemo.text_forget', 'on', true)")
        conn.execute("INSERT INTO object_text (digest, page, text, text_source) VALUES (%s, 0, '', 'image') "
                     "ON CONFLICT DO NOTHING", (digest,))
        if number <= total:
            conn.execute("INSERT INTO object_text (digest, page, text, text_source) VALUES (%s, %s, %s, %s) "
                         "ON CONFLICT DO NOTHING", (digest, number, text, source))
        if len(done) >= total:
            found = conn.execute("SELECT EXISTS (SELECT 1 FROM object_text WHERE digest = %s AND page > 0 "
                                 "AND text ~ '[^[:space:]]')", (digest,)).fetchone()[0]
            conn.execute("DELETE FROM object_text WHERE digest = %s AND (page = 0 OR NOT %s)", (digest, found))
            if not found:
                conn.execute("INSERT INTO object_text (digest, page, text, text_source) VALUES (%s, 0, '', 'none')",
                             (digest,))
        conn.execute("SELECT set_config('amemo.text_forget', 'off', true)")
        conn.execute("INSERT INTO object_facts (digest, pages, read_pages, read_at) VALUES (%s, %s, %s::jsonb, now()) "
                     "ON CONFLICT (digest) DO UPDATE SET pages = EXCLUDED.pages, read_pages = EXCLUDED.read_pages, "
                     "read_at = EXCLUDED.read_at", (digest, total, "[" + ",".join(map(str, sorted(done))) + "]"))
    return len(done), total
