"""Текст страниц: «Забыть текст», «Забыть лишний», окружение цитаты (литература, lit-11; спецификация, разделы 6.8
и 7.3).

Текст страниц — не кэш (0070, amemo_text_guard): сам он не удаляется. Его забывает только человек:
  forget(conn, object_id) — «Забыть текст»: текст всех версий объекта уходит, у отпечатков ставится
    object_facts.forgotten_at. Пока отметка стоит, текст читается только в память (objects.extraction через
    forgotten): открытие, «Проверить файлы», «Найти» и повторная сверка его не пишут.
  forget_unused(conn) — «Забыть лишний»: текст версий, которых не цитирует ни одна запись и которые не новейшая
    версия своего файла и не лежат на его месте; unused(conn) — сколько их и сколько места.
  remember_quotes(conn, revision_id, agent) — новая цитата человека снимает отметку; цитата агента — нет.
  around(conn, object_id, n, page, quote) — около 300 знаков до и после цитаты, вырезанные при показе из
    хранимого текста страницы. Только местной сессии человека и сверке Каталиста (maintenance.verify: своя ширина и
    без <private>); в теле записи, свидетельстве, подборке и экспорте окружения нет. Текст забыт — окружения нет:
    источник показывает одну цитату.
  size(conn) — сколько места занимает текст страниц: «Текст: 1,2 ГБ».
  forgotten(conn, digest) — одна функция, которая читает отметку."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

import psycopg

from . import sources

AROUND = 300


def _facts(conn) -> bool:
    return conn.execute("SELECT to_regclass('object_facts')").fetchone()[0] is not None


def forgotten(conn: psycopg.Connection, digest: str) -> bool:
    if not _facts(conn):
        return False
    row = conn.execute("SELECT forgotten_at FROM object_facts WHERE digest = %s", (digest,)).fetchone()
    return row is not None and row[0] is not None


def _forget_digests(conn, digests: list[str], *, at: datetime | None = None) -> int:
    """Убрать текст этих отпечатков и поставить отметку (at — её время); число отпечатков, у которых был текст."""
    if not digests:
        return 0
    at = at or datetime.now(timezone.utc)
    with conn.transaction():
        conn.execute("SELECT set_config('amemo.text_forget', 'on', true)")
        gone = conn.execute("SELECT count(DISTINCT digest) FROM object_text WHERE digest = ANY(%s)",
                            (digests,)).fetchone()[0]
        conn.execute("DELETE FROM object_text WHERE digest = ANY(%s)", (digests,))
        if conn.execute("SELECT to_regclass('quote_around')").fetchone()[0] is not None:
            # a document from Zotero keeps only the text around its quotes: it goes with «Забыть текст» too (6.8)
            gone += conn.execute("SELECT count(DISTINCT digest) FROM quote_around WHERE digest = ANY(%s) AND NOT "
                                 "EXISTS (SELECT 1 FROM object_text t WHERE t.digest = quote_around.digest)",
                                 (digests,)).fetchone()[0]
            conn.execute("DELETE FROM quote_around WHERE digest = ANY(%s)", (digests,))
        conn.execute("SELECT set_config('amemo.text_forget', 'off', true)")
        conn.execute("INSERT INTO object_facts (digest, forgotten_at) SELECT d, %s FROM unnest(%s::text[]) AS d "
                     "ON CONFLICT (digest) DO UPDATE SET forgotten_at = EXCLUDED.forgotten_at, read_pages = NULL",
                     (at, digests))
    return int(gone)


def forget(conn: psycopg.Connection, object_id: uuid.UUID | str) -> int:
    """«Забыть текст» объекта: все его версии."""
    digests = [d for (d,) in conn.execute("SELECT DISTINCT digest FROM object_version WHERE object_id = %s AND "
                                          "digest IS NOT NULL", (str(object_id),)).fetchall()]
    return _forget_digests(conn, digests)


# Отпечатки прежних версий, текст которых никому не нужен: ни одна версия с этим отпечатком не новейшая у своего
# файла, не лежит на месте (вернули прежний файл) и не источник записи. Собственный файл карточки, названный без цитаты,
# — не нужда: карточке довольно новейшей версии. Идём от прежних версий файлов: строк текста — миллионы.
UNUSED = (
    "SELECT DISTINCT v.digest FROM object_version v WHERE v.digest IS NOT NULL "
    "AND EXISTS (SELECT 1 FROM object_version w WHERE w.object_id = v.object_id AND w.n > v.n) "
    "AND EXISTS (SELECT 1 FROM object_text t WHERE t.digest = v.digest) "
    "AND NOT EXISTS (SELECT 1 FROM object_version k WHERE k.digest = v.digest AND ("
    "NOT EXISTS (SELECT 1 FROM object_version w WHERE w.object_id = k.object_id AND w.n > k.n) "
    "OR EXISTS (SELECT 1 FROM object_place p WHERE p.object_id = k.object_id AND p.n = k.n AND p.gone_at IS NULL) "
    "OR EXISTS (SELECT 1 FROM source s JOIN atom_revision r ON r.id = s.atom_revision_id "
    "JOIN atom a ON a.id = r.atom_id WHERE s.object_id = k.object_id AND s.object_version = k.n "
    "AND (s.quote IS NOT NULL OR a.kind NOT IN ('document', 'edition')))))")


def unused(conn: psycopg.Connection) -> tuple[int, int]:
    """(версий, байтов) текста прежних версий, который заберёт forget_unused: «Лишнее» в заботе о документах."""
    count, size = conn.execute(
        "SELECT count(*), coalesce(sum(u.size), 0) FROM (SELECT (SELECT sum(octet_length(t.text)) FROM object_text t "
        "WHERE t.digest = d.digest) AS size FROM (" + UNUSED + ") d) u").fetchone()
    return int(count), int(size)


def forget_unused(conn: psycopg.Connection) -> int:
    """«Забыть лишний», «Убрать лишнее»: текст прежних версий, который никому не нужен (UNUSED)."""
    return _forget_digests(conn, [d for (d,) in conn.execute(UNUSED).fetchall()])


def remember_quotes(conn: psycopg.Connection, revision_id, agent: str) -> int:
    """Новая цитата человека (её не было в прежних ревизиях записи) снимает отметку с отпечатка; цитата агента — нет."""
    if not agent.startswith("person:") or not _facts(conn):
        return 0
    cur = conn.execute(
        "UPDATE object_facts f SET forgotten_at = NULL FROM source s JOIN object_version v "
        "ON v.object_id = s.object_id AND v.n = s.object_version JOIN atom_revision r ON r.id = s.atom_revision_id "
        "WHERE s.atom_revision_id = %s AND s.quote IS NOT NULL AND f.digest = v.digest AND f.forgotten_at IS NOT NULL "
        "AND NOT EXISTS (SELECT 1 FROM source o JOIN atom_revision p ON p.id = o.atom_revision_id "
        "  WHERE p.atom_id = r.atom_id AND p.id <> r.id AND o.object_id = s.object_id AND o.quote = s.quote)",
        (revision_id,))
    return cur.rowcount


def cut(text: str, quote: str, width: int = AROUND) -> tuple[str, str] | None:
    """(до, после) цитаты в тексте страницы тем же сравнением, что у сверки (sources.normalize); None — не найдена."""
    q, _ = sources.normalize(quote)
    norm, pos = sources.normalize(text)
    if not q or q not in norm:
        return None
    start = norm.index(q)
    a, b = pos[start], sources.letter_end(text, pos[start + len(q) - 1])
    before, after = text[max(0, a - width):a], text[b:b + width]
    # не резать слово пополам на краю окна
    if a - width > 0 and " " in before:
        before = before[before.index(" ") + 1:]
    if b + width < len(text) and " " in after:
        after = after[:after.rindex(" ")]
    return before, after


def around(conn: psycopg.Connection, object_id: uuid.UUID | str, n: int, page: int | None,
           quote: str, width: int = AROUND, clean=None) -> dict | None:
    """Окружение цитаты из хранимого текста страницы (только хранимого: файл ради окружения не читается). clean —
    что сделать с текстом страницы до выреза: метка <private> за краем окна иначе не скрыла бы то, что в нём."""
    row = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                       (str(object_id), n)).fetchone()
    if row is None or row[0] is None or forgotten(conn, row[0]):
        return None
    if conn.execute("SELECT to_regclass('quote_around')").fetchone()[0] is not None:
        # a document from Zotero: the text around was written by its check, the page text is not kept (7.3)
        from .zotero.text import quote_hash
        kept = conn.execute("SELECT page, before, after FROM quote_around WHERE digest = %s AND quote_hash = %s "
                            "ORDER BY page <> coalesce(%s, page), page LIMIT 1",
                            (row[0], quote_hash(quote), page)).fetchone()
        if kept is not None:
            before, after = kept[1][-width:], kept[2][:width]
            if clean is not None and (clean(before) != before or clean(after) != after):
                return None                         # a mark inside: what it hid beyond the cut is not known here
            return {"page": kept[0], "before": before, "after": after}
    rows = conn.execute("SELECT page, text FROM object_text WHERE digest = %s AND page > 0 ORDER BY page",
                        (row[0],)).fetchall()
    order = sorted(rows, key=lambda r: (r[0] != page, abs(r[0] - (page or r[0]))))
    for number, text in order:
        got = cut(clean(text) if clean is not None else text, quote, width)
        if got is not None:
            return {"page": number, "before": got[0], "after": got[1]}
    return None


def size(conn: psycopg.Connection) -> int:
    return int(conn.execute("SELECT coalesce(sum(octet_length(text)), 0) FROM object_text").fetchone()[0])
