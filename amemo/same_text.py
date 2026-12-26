"""Тот же текст для цитирования (литература, lit-9; спецификация, раздел 6.6).

Тот же путь, новый отпечаток — новая версия. Тот же ли у неё текст для цитирования, решается при чтении:
  - быстрый путь — равный хэш нормализованного текста (object_facts.text_norm);
  - иначе каждая цитата каждого источника, который цитирует прежнюю версию, должна найтись на своей странице.
Нашлись все — строка object_text_equal связывает отпечатки (same_as — самый ранний из группы); пункт проверки не
ставится (review.on_new_version пропускается), ни одна запись не меняется. Не нашлись — пункты source_changed.

  norm_hash(pages) — хэш нормализованного текста страниц.
  remember(conn, digest, pages) — записать хэш в object_facts.text_norm.
  decide(conn, object_id, old_n, new_n, pages) — True и строка object_text_equal, когда текст тот же.
  same(conn, a, b) — отпечатки a и b одной группы."""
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
    equal = False
    row = conn.execute("SELECT text_norm FROM object_facts WHERE digest = %s", (old,)).fetchone()
    if row is not None and row[0] is not None and row[0] == norm_hash(pages):
        equal = True
    else:
        cited = conn.execute("SELECT quote, page FROM source WHERE object_id = %s AND object_version < %s",
                             (object_id, new_n)).fetchall()
        if cited and all(q for q, _ in cited):
            doc = sources.DocText.of(pages)
            equal = all(sources.find_quote(doc, q, p).verdict == "ok" for q, p in cited)
    if equal:
        conn.execute("INSERT INTO object_text_equal (digest, same_as) VALUES (%s, %s) ON CONFLICT (digest) DO NOTHING",
                     (new, _root(conn, old)))
    return equal
