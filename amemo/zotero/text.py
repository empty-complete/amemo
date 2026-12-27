"""Текст документа из Zotero (литература, lit-35; спецификация 6.8 и 7.4).

Второй копии текста amemo насовсем не держит: у версии с живым местом Zotero страницы в object_text не пишутся.
Текст нужен для дела — сверки, «Текста страницы», «Спросить», чтения программой с галочкой «Для агентов» — и берётся в
этот момент: сначала текст Zotero, потом страница из самого файла. Прочитанная страница живёт в памяти до конца
действия. Хранятся цитата (в записи), её окружение (quote_around), отпечаток и место.

  trusted_split(fulltext) — страницы текста Zotero или None: части между \\f верны, только когда их ровно indexedPages.
  page(conn, object_id, n, number, base=…) — страница number текста Zotero или None (тогда страница берётся из файла).
  pages(conn, object_id, n, base=…) — весь текст по страницам, только когда Zotero прочитал файл целиком.
  around(conn, digest, quote, number, text, origin=…) — окружение цитаты на странице (до 300 знаков с каждой стороны);
    у забытого отпечатка (object_facts.forgotten_at) окружение не пишется.

Текст Zotero может только подтвердить цитату: «не найдена» говорит только сам файл (уровень 2 сверки). В Zotero amemo
текста не пишет и не меняет."""
from __future__ import annotations

import hashlib
import re
import unicodedata
import uuid
from datetime import datetime, timezone

import psycopg

from . import client, files
from .client import Fulltext, ZoteroError

AROUND = 300


def trusted_split(full: Fulltext | None) -> list[str] | None:
    """Страницы PDF из текста Zotero: часть номер N — страница N файла. Делению верят, только когда частей ровно
    indexedPages; у EPUB (indexedChars) и при расхождении — None."""
    if full is None or not isinstance(full.content, str) or not full.indexed_pages:
        return None
    parts = full.content.split("\f")
    if parts and parts[-1] == "" and len(parts) == full.indexed_pages + 1:
        parts = parts[:-1]                                  # \f после последней страницы
    if len(parts) != full.indexed_pages:
        return None
    return [unicodedata.normalize("NFC", p) for p in parts]


def _fulltext(conn, object_id: uuid.UUID, n: int, base: str | None) -> tuple[Fulltext | None, bool]:
    """(текст Zotero вложения версии, md5 вложения тот же, что у этих байт) или (None, False): Zotero выключен,
    закрыт, у вложения нет текста (404), места Zotero нет."""
    place = files.held(conn, object_id, n)
    if place is None:
        return None, False
    library, key = place
    if not files._enabled(conn, library):
        return None, False
    same = conn.execute("SELECT z.md5 IS NOT NULL AND z.md5 = f.md5 FROM zotero_item z JOIN object_version v ON "
                        "v.object_id = %s AND v.n = %s JOIN object_facts f ON f.digest = v.digest WHERE z.library = %s "
                        "AND z.attachment_key = %s AND z.gone_at IS NULL LIMIT 1",
                        (object_id, n, library, key)).fetchone()
    if not (same and same[0]):
        return None, False                                  # md5 другой: новая версия файла (6.6), текст не тот
    try:
        return client.fulltext(key, library=files.api_library(library), base=base or files._base()), True
    except (ZoteroError, ValueError):
        return None, False


def page(conn: psycopg.Connection, object_id: uuid.UUID, n: int, number: int, *,
         base: str | None = None) -> str | None:
    """Страница number из текста Zotero или None: текста нет, деление не верно, Zotero прочитал не все страницы и
    нужной нет (indexedPages меньше totalPages). None значит «читать страницу из файла», а не «не найдена»."""
    full, same = _fulltext(conn, object_id, n, base)
    if not same:
        return None
    parts = trusted_split(full)
    if parts is None or not 1 <= number <= len(parts):
        return None
    return parts[number - 1]


def pages(conn: psycopg.Connection, object_id: uuid.UUID, n: int, *, base: str | None = None) -> list[str] | None:
    """Весь текст Zotero по страницам — только когда прочитан весь файл (indexedPages = totalPages)."""
    full, same = _fulltext(conn, object_id, n, base)
    if not same or full is None or full.total_pages is None or full.indexed_pages != full.total_pages:
        return None
    return trusted_split(full)


def quote_hash(quote: str) -> str:
    return hashlib.sha256(" ".join(unicodedata.normalize("NFC", quote).split()).encode()).hexdigest()


def _span(text: str, quote: str) -> tuple[int, int] | None:
    """Где цитата на странице: дословно, потом без различия в пробелах."""
    at = text.find(quote)
    if at >= 0:
        return at, at + len(quote)
    words = quote.split()
    if not words:
        return None
    pattern = r"\s+".join(re.escape(w) for w in words)
    found = re.search(pattern, text)
    return (found.start(), found.end()) if found else None


def around(conn: psycopg.Connection, digest: str, quote: str, number: int, text: str, *,
           origin: str = "file") -> bool:
    """Окружение цитаты на странице number → quote_around (по 300 знаков до и после). Цитаты на странице нет или
    отпечаток забыт (forgotten_at: окружение вновь не пишется, 6.8) — False. Записанное не меняется
    (amemo_text_guard)."""
    if not quote or not text or number < 1:
        return False
    forgotten = conn.execute("SELECT forgotten_at IS NOT NULL FROM object_facts WHERE digest = %s",
                             (digest,)).fetchone()
    if forgotten and forgotten[0]:
        return False
    span = _span(unicodedata.normalize("NFC", text), unicodedata.normalize("NFC", quote))
    if span is None:
        return False
    text = unicodedata.normalize("NFC", text)
    before, after = text[max(0, span[0] - AROUND):span[0]], text[span[1]:span[1] + AROUND]
    conn.execute("INSERT INTO quote_around (digest, quote_hash, page, before, after, origin, taken_at) "
                 "VALUES (%s, %s, %s, %s, %s, %s, %s) ON CONFLICT DO NOTHING",
                 (digest, quote_hash(quote), number, before, after, origin, datetime.now(timezone.utc)))
    return True
