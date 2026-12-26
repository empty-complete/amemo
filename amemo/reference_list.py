"""Карточки для списка литературы (литература 8.4, lit-23b): из выбранных записей, папки, тега, карточек или меток.

Карточки идут в порядке цитирования: записи по порядку (папка и тег — по времени записи), источники записи — по
номеру. Что считается карточкой записи:
- запись сама карточка (вид document с блоком bib);
- держатель источника (sources[].edition): карточка, а у редакции — карточка её edition_of;
- источник без держателя (записи до lit-14b): единственная действующая карточка, у которой этот файл — собственный
  источник (без цитаты). Две такие — ничего: список не угадывает.
Одна карточка в списке один раз. Запись без карточек ничего не даёт; это не ошибка.
"""
from __future__ import annotations

import uuid

from psycopg.types.json import Jsonb

from . import records
from .cite import citekeys

RETIRED = ("rejected", "deprecated", "superseded")
MAX_RECORDS = 5000


class ListError(Exception):
    def __init__(self, code: str, message: str, **details):
        super().__init__(message)
        self.code, self.details = code, details


def _ids(conn, refs: list[str]) -> list[uuid.UUID]:
    out = []
    for ref in refs:
        if not isinstance(ref, str) or not ref:
            raise ListError("bad_request", "refs: a list of record references is required")
        try:
            out.append(records.resolve(conn, ref, follow_merge=True)[1])
        except records.RecordNotFound:
            raise ListError("not_found", f"{ref}: no such record", ref=ref) from None
        except records.RecordError as e:
            raise ListError("bad_request", str(e), ref=ref) from None
    return out


def _in_folder(conn, path: str) -> list[uuid.UUID]:
    return [r[0] for r in conn.execute(
        "SELECT id FROM atom WHERE (folder = %(p)s OR starts_with(folder, %(p)s || '/')) AND status <> ALL(%(r)s) "
        "ORDER BY id LIMIT %(n)s", {"p": path, "r": list(RETIRED), "n": MAX_RECORDS})]


def _with_tag(conn, tag: str) -> list[uuid.UUID]:
    return [r[0] for r in conn.execute(
        "SELECT a.id FROM atom a JOIN atom_current c ON c.atom_id = a.id WHERE c.payload -> 'tags' @> %s "
        "AND a.status <> ALL(%s) ORDER BY a.id LIMIT %s", (Jsonb([tag]), list(RETIRED), MAX_RECORDS))]


def _card_row(conn, atom_id) -> tuple | None:
    """(id, bib, статус) действующей карточки или None."""
    row = conn.execute("SELECT a.id, c.payload, a.status FROM atom a JOIN atom_current c ON c.atom_id = a.id "
                       "WHERE a.id = %s AND a.kind = 'document' AND c.payload ? 'bib' AND a.status <> ALL(%s)",
                       (atom_id, list(RETIRED))).fetchone()
    return row if row and isinstance(row[1].get("bib"), dict) else None


def _holder_card(conn, holder) -> uuid.UUID | None:
    if _card_row(conn, holder):
        return holder
    row = conn.execute("SELECT edition_of FROM edition WHERE atom_id = %s", (holder,)).fetchone()
    return row[0] if row and _card_row(conn, row[0]) else None


def _file_card(conn, object_id) -> uuid.UUID | None:
    rows = conn.execute(
        "SELECT DISTINCT a.id FROM source s JOIN atom_current r ON r.id = s.atom_revision_id "
        "JOIN atom a ON a.id = r.atom_id WHERE a.kind = 'document' AND r.payload ? 'bib' AND a.status <> ALL(%s) "
        "AND s.object_id = %s AND s.quote IS NULL LIMIT 2", (list(RETIRED), object_id)).fetchall()
    return rows[0][0] if len(rows) == 1 else None


def cards_of_records(conn, ids: list[uuid.UUID]) -> list[uuid.UUID]:
    out: list[uuid.UUID] = []

    def add(card):
        if card is not None and card not in out:
            out.append(card)
    for record_id in ids:
        if _card_row(conn, record_id):
            add(record_id)
            continue
        for object_id, holder in conn.execute(
                "SELECT s.object_id, s.edition_id FROM source s JOIN atom_current r ON r.id = s.atom_revision_id "
                "WHERE r.atom_id = %s ORDER BY s.position", (record_id,)).fetchall():
            add(_holder_card(conn, holder) if holder is not None else _file_card(conn, object_id))
    return out


def collect(conn, *, refs: list[str] | None = None, folder: str | None = None, tag: str | None = None,
            keys: list[str] | None = None) -> list[dict]:
    """Карточки списка: [{id: atm:…, bib, status}] по порядку. Ровно один из refs, folder, tag, keys."""
    given = [x for x in (refs, folder, tag, keys) if x not in (None, [], "")]
    if len(given) != 1:
        raise ListError("bad_request", "one of refs, folder, tag or keys is required")
    if refs:
        ids = cards_of_records(conn, _ids(conn, list(refs)[:MAX_RECORDS]))
    elif folder:
        ids = cards_of_records(conn, _in_folder(conn, str(folder)))
    elif tag:
        ids = cards_of_records(conn, _with_tag(conn, str(tag)))
    else:
        ids = []
        for key in list(keys)[:MAX_RECORDS]:
            card = citekeys.resolve(conn, str(key))
            if card is None:
                raise ListError("not_found", f"{key}: no card has this label, or two cards have it", key=key)
            if card not in ids:
                ids.append(card)
    out = []
    for card in ids:
        row = _card_row(conn, card)
        if row:
            out.append({"id": f"atm:{row[0]}", "bib": row[1]["bib"], "status": row[2]})
    return out


def make(conn, *, style: str | None = None, order: str = "cited", language: str = "en", use: bool = True,
         **source) -> dict:
    """Список целиком: карточки (collect) и строки стиля (cite.styles.render). Стиль не задан — последний выбор.
    use — запомнить стиль как последний выбор (окно и инструмент — да)."""
    from .cite import styles
    if order not in ("cited", "alpha"):
        raise ListError("bad_request", "order: cited or alpha")
    if language not in ("en", "ru"):
        raise ListError("bad_request", "language: en or ru")
    cards = collect(conn, **source)
    chosen = style or styles.last(conn)
    out = styles.render(cards, chosen, order=order, lang=language, conn=conn)
    if use:
        styles.use(conn, out["style"])
    return {**out, "order": order, "language": language,
            "text": "\n".join(line["text"] for line in out["lines"]),
            "html": "".join(f"<p>{line['html']}</p>" for line in out["lines"])}
