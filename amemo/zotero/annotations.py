"""Выделения Zotero (литература, lit-36; спецификация 9.5).

Читаются только при галочке «Заметки и выделения» раздела Zotero и только внутри «Прочитать» / «Обновить»: один
запрос `items?itemType=annotation` на библиотеку, страницами. Берутся выделения тех вложений, которые amemo уже знает
(строки zotero_item этой библиотеки); остальные не нужны. В Zotero amemo выделений не пишет.

  fetch(conn, library, at=…, base=…, server_id=…) — сколько выделений записано в zotero_annotation или None: Zotero
    не отдал выделения (ошибка запроса или ответ не тот). Выделения из самого PDF от этого не зависят (highlights).

Пропущенные поля выделения чтение не роняют (П9.8): нет комментария, цвета, подписи страницы — пусто; нет
`annotationPosition` или он не JSON — страница файла неизвестна. Выделение, которого больше нет в полном списке,
получает gone_at; запись, сделанная из него, не меняется (П9.19).
"""
from __future__ import annotations

import json
from datetime import datetime

import psycopg

from . import client
from .client import ZOTERO_URL, ZoteroError


def _text(value, limit: int) -> str | None:
    return value[:limit] if isinstance(value, str) and value.strip() else None


def page_index(position) -> int | None:
    """pageIndex из annotationPosition (текст JSON, живая проверка; считается с нуля) или None."""
    if isinstance(position, str):
        try:
            position = json.loads(position)
        except ValueError:
            return None
    if not isinstance(position, dict):
        return None
    index = position.get("pageIndex")
    return index if isinstance(index, int) and not isinstance(index, bool) and index >= 0 else None


def parse(item) -> dict | None:
    """Строка zotero_annotation из элемента Zotero или None: не выделение, нет ключа или вложения."""
    data = item.get("data") if isinstance(item, dict) else None
    key = item.get("key") if isinstance(item, dict) else None
    if not isinstance(data, dict) or not isinstance(key, str) or not client._KEY.fullmatch(key):
        return None
    parent = data.get("parentItem")
    if data.get("itemType") != "annotation" or not isinstance(parent, str) or not client._KEY.fullmatch(parent):
        return None
    version = item.get("version") if isinstance(item.get("version"), int) else data.get("version")
    return {
        "key": key, "attachment": parent,
        "kind": _text(data.get("annotationType"), 40),
        "page_index": page_index(data.get("annotationPosition")),
        "page_label": _text(data.get("annotationPageLabel"), 40),
        "sort_index": _text(data.get("annotationSortIndex"), 80),
        "text": _text(data.get("annotationText"), 20000),
        "comment": _text(data.get("annotationComment"), 20000),
        "color": _text(data.get("annotationColor"), 20),
        "author": _text(data.get("annotationAuthorName"), 200),
        "version": version if isinstance(version, int) and version >= 0 else None,
    }


def fetch(conn: psycopg.Connection, library: str, *, at: datetime, base: str = ZOTERO_URL,
          server_id: str | None = None) -> int | None:
    """Выделения вложений библиотеки → zotero_annotation. Ответ — сколько записано; None — Zotero не отдал
    выделения (строка «Zotero не отдал выделения.»), записанное раньше остаётся."""
    from .read import _path
    known = {r[0] for r in conn.execute("SELECT DISTINCT attachment_key FROM zotero_item WHERE library = %s AND "
                                        "attachment_key <> ''", (library,))}
    rows: list[dict] = []
    complete = True
    try:
        got, total = 0, None
        for page in client.pages("items", {"itemType": "annotation"}, library=_path(library), base=base,
                                 server_id=server_id):
            got += len(page.items)
            total = page.total if total is None else total
            for item in page.items:
                row = parse(item)
                if row is not None and row["attachment"] in known:
                    rows.append(row)
        if total is not None and got != total:
            complete = False
    except (ZoteroError, ValueError, TypeError, AttributeError):
        return None
    with conn.transaction():
        for r in rows:
            conn.execute(
                "INSERT INTO zotero_annotation (library, annotation_key, attachment_key, kind, page_index, page_label, "
                "sort_index, text, comment, color, author, version, seen_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, "
                "%s, %s, %s, %s, %s) ON CONFLICT (library, annotation_key) DO UPDATE SET "
                "attachment_key = EXCLUDED.attachment_key, kind = EXCLUDED.kind, page_index = EXCLUDED.page_index, "
                "page_label = EXCLUDED.page_label, sort_index = EXCLUDED.sort_index, text = EXCLUDED.text, "
                "comment = EXCLUDED.comment, color = EXCLUDED.color, author = EXCLUDED.author, "
                "version = EXCLUDED.version, seen_at = EXCLUDED.seen_at, gone_at = NULL",
                (library, r["key"], r["attachment"], r["kind"], r["page_index"], r["page_label"], r["sort_index"],
                 r["text"], r["comment"], r["color"], r["author"], r["version"], at))
        if complete:
            # ушло из Zotero: строка остаётся (запись из неё не меняется), только gone_at
            conn.execute("UPDATE zotero_annotation SET gone_at = %s WHERE library = %s AND gone_at IS NULL AND "
                         "NOT (annotation_key = ANY(%s))", (at, library, [r["key"] for r in rows]))
    return len(rows)
