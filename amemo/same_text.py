"""Тот же текст для цитирования (литература, lit-9; спецификация, раздел 6.6).

Тот же путь, новый отпечаток — новая версия. Тот же ли у неё текст для цитирования, решается при чтении:
  - хэши нормализованного текста (object_facts.text_norm) равны — тот же, цитаты не нужны;
  - иначе каждая цитата должна стоять на своей странице по общему правилу (quote_place).
Нашлись все — строка object_text_equal связывает отпечатки (same_as — самый ранний из группы); пункт проверки не
ставится (review.on_new_version пропускается), ни одна запись не меняется. Не нашлись — пункт source_changed получает
каждая запись, чья цитата в новом тексте не стоит; остальные не спрашиваются.

  norm_hash(pages) — хэш нормализованного текста страниц.
  remember(conn, digest, pages) — записать хэш в object_facts.text_norm.
  decide(conn, object_id, old_n, new_n, pages) — True и строка object_text_equal, когда текст тот же.
  same(conn, a, b) — отпечатки a и b одной группы.
  kin(conn, object_id, n) — другие версии объекта с тем же текстом, что у n, сначала новые: файл любой из них
    показывает источник версии n (6.6; только показ — не обмен и не отправка: там нужны те же байты); более старая
    версия — только при известном равном тексте (documents-pages-1)."""
from __future__ import annotations

import hashlib
import uuid

import psycopg

from . import sources


def norm_hash(pages: list[str] | None) -> str | None:
    if not pages:
        return None
    h = hashlib.sha256()
    for page in pages:
        h.update(sources.normalize(page)[0].encode())
        h.update(b"\x0c")
    return "sha256:" + h.hexdigest()


def remember(conn: psycopg.Connection, digest: str, pages: list[str] | None) -> None:
    value = norm_hash(pages)
    if value is None or conn.execute("SELECT to_regclass('object_facts')").fetchone()[0] is None:
        return
    conn.execute("INSERT INTO object_facts (digest, text_norm) VALUES (%s, %s) ON CONFLICT (digest) DO UPDATE SET "
                 "text_norm = EXCLUDED.text_norm WHERE object_facts.text_norm IS NULL", (digest, value))


def _root(conn, digest: str) -> str:
    row = conn.execute("SELECT same_as FROM object_text_equal WHERE digest = %s", (digest,)).fetchone()
    return row[0] if row else digest


def same(conn: psycopg.Connection, a: str, b: str) -> bool:
    return a == b or _root(conn, a) == _root(conn, b)


def decide(conn: psycopg.Connection, object_id: uuid.UUID, old_n: int, new_n: int, pages: list[str] | None) -> bool:
    """Решить и записать: у новой версии new_n тот же текст для цитирования, что у old_n (описание модуля)."""
    old, new = (conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                             (object_id, n)).fetchone()[0] for n in (old_n, new_n))
    if old is None or new is None or old == new or not pages:
        return False
    from . import review
    from .legacy_entities import QUOTE_JOIN

    row = conn.execute("SELECT text_norm FROM object_facts WHERE digest = %s", (old,)).fetchone()
    equal = row is not None and row[0] is not None and row[0] == norm_hash(pages)
    rows = [] if equal else conn.execute(
        "SELECT s.quote, coalesce(s.page, was.page), coalesce(s.verdict, was.verdict), s.selectors, s.object_version "
        f"FROM source s {QUOTE_JOIN}JOIN atom_revision r ON r.id = s.atom_revision_id JOIN atom a ON a.id = r.atom_id "
        "WHERE s.object_id = %s AND s.object_version < %s "
        "AND NOT (s.quote IS NULL AND a.kind IN ('document', 'edition'))", (object_id, new_n)).fetchall()
    cited = [{"position": i, "quote": q, "page": p, "verdict": v, "selectors": sel, "object_version": n}
             for i, (q, p, v, sel, n) in enumerate(rows) if q]
    if cited:
        found = review.exact_pages(conn, object_id, sources.DocText.of(pages), cited, {})
        # При переносе review.on_new_version запишет новую страницу, не меняя прежнюю версию.
        equal = len(cited) == len(rows) and all(
            s["position"] in found and review.cited_page(s) in (None, found[s["position"]]) for s in cited)
    if equal:
        conn.execute("INSERT INTO object_text_equal (digest, same_as) VALUES (%s, %s) ON CONFLICT (digest) DO NOTHING",
                     (new, _root(conn, old)))
    return equal


def kin(conn: psycopg.Connection, object_id: uuid.UUID, n: int) -> list[int]:
    """Номера других версий объекта, чей отпечаток в одной группе с версией n (object_text_equal), новые первыми."""
    if conn.execute("SELECT to_regclass('object_text_equal')").fetchone()[0] is None:      # база до 0070
        return []
    root = ("coalesce((SELECT e.same_as FROM object_text_equal e WHERE e.digest = {v}.digest), {v}.digest)")
    # the group proves only that the quotes of an older version stand in a newer one: an older version stands for a
    # newer one only when both texts are known to be equal (documents-pages-1), else a quote from the new text
    # would open a file without it
    return [r[0] for r in conn.execute(
        f"SELECT w.n FROM object_version w JOIN object_version v ON v.object_id = w.object_id AND v.n = %s "
        f"LEFT JOIN object_facts fw ON fw.digest = w.digest LEFT JOIN object_facts fv ON fv.digest = v.digest "
        f"WHERE w.object_id = %s AND w.n <> v.n AND w.digest IS NOT NULL AND v.digest IS NOT NULL "
        f"AND {root.format(v='w')} = {root.format(v='v')} "
        f"AND (w.n > v.n OR (fw.text_norm IS NOT NULL AND fw.text_norm = fv.text_norm)) "
        f"ORDER BY w.n DESC", (n, object_id)).fetchall()]
