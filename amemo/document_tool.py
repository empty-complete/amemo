"""Инструмент amemo_document (литература, lit-16; спецификация 2026-12-24-amemo-literature-design, разделы 11.1, 11.2).

С ref — карточка (ссылка atm:, ссылка obj: её файла или путь от корня папки документов): название, тип, статус,
поля bib с происхождением (bib_by), открытые предложения и сведения о файле (имя, тип, страниц, размер, отпечаток,
состояние). Текст страниц — только у файла под папкой документов или у документа с галочкой «Для агентов»: не больше
5 страниц и 20 000 знаков за вызов, по умолчанию первые две страницы и последняя. Абсолютного пути места инструмент
не отдаёт; выделений не отдаёт никогда (11.2). Документ из Zotero с той же галочкой: текст Zotero, потом файл, только
на время вызова; Zotero закрыт и файла не достать — у файла refused: text_unavailable. Без ref — следующие 20 карточек-черновиков с курсором, чтобы программа
человека заполнила их (П5.28). Облачному вызову инструмент закрыт целиком (access.CLOUD_NEVER)."""
from __future__ import annotations

import uuid
from pathlib import PurePosixPath

from . import card_proposals, cards, document_list, objects, visibility
from .catalyst.dispatch import Refused

DRAFTS = 20
MAX_PAGES, MAX_CHARS = 5, 20_000


def _uuid(value: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(value)
    except ValueError:
        return None


def _card_of(conn, ref: str) -> uuid.UUID:
    """id карточки по ссылке atm:, obj: или пути от корня папки документов; иначе not_found."""
    text = ref.strip()
    if text.startswith(("atm:", "ent:")) or _uuid(text):
        card = _uuid(text.split(":", 1)[-1])
        if card is not None:
            return card
    object_id = None
    if text.startswith("obj:"):
        object_id = _uuid(text[4:])
    elif text and not PurePosixPath(text).is_absolute() and ".." not in PurePosixPath(text).parts:
        row = conn.execute("SELECT object_id FROM object_path WHERE path = %s ORDER BY object_id LIMIT 1",
                           (text,)).fetchone()
        object_id = row[0] if row else None
    if object_id is not None:
        row = conn.execute(
            "SELECT a.id FROM source s JOIN atom_current r ON r.id = s.atom_revision_id JOIN atom a ON a.id = r.atom_id "
            "WHERE s.object_id = %s AND s.quote IS NULL AND a.kind = 'document' AND r.payload ? 'bib' "
            "AND a.status <> ALL(%s) ORDER BY a.id LIMIT 1", (object_id, list(cards.RETIRED))).fetchone()
        if row is not None:
            return row[0]
    raise Refused("not_found", 404)


def readable(conn, object_id: uuid.UUID) -> bool:
    """Программа читает текст файла: он лежит под папкой документов или у документа стоит галочка «Для агентов»."""
    if conn.execute("SELECT 1 FROM object_path WHERE object_id = %s", (object_id,)).fetchone():
        return True
    return objects.agents_allowed(conn, object_id)


def _pages(conn, store, object_id: uuid.UUID, n: int, wanted: list[int] | None) -> dict:
    pages = objects.text(conn, store, object_id, n)
    if not pages:
        return {"pages": [], "total": 0}
    total = len(pages)
    if wanted:
        numbers = [p for p in dict.fromkeys(wanted) if 1 <= p <= total][:MAX_PAGES]
    else:
        numbers = list(dict.fromkeys([p for p in (1, 2, total) if 1 <= p <= total]))
    out, left = [], MAX_CHARS
    for p in numbers:
        if left <= 0:
            break
        text = pages[p - 1][:left]
        left -= len(text)
        out.append({"page": p, "text": text})
    return {"pages": out, "total": total}


def read(conn, store, ref: str, *, pages: list[int] | None = None) -> dict:
    card_id = _card_of(conn, ref)
    card = document_list.card(conn, store, card_id)
    if card is None:
        raise Refused("not_found", 404)
    proposals = card_proposals.open_(conn, card_id)["items"]
    out = {"card": f"atm:{card_id}", "label": card["label"], "type": card["type"], "status": card["status"],
           "bib": card["bib"], "origins": card["bib_by"],
           "proposals": [{"id": p["id"], "origin": p["origin"], "fields": p["fields"]} for p in proposals],
           "records": card["records"], "files": []}
    for f in card["files"]:
        item = {"object": f"obj:{f['object']}", "version": f["version"], "name": f["name"], "kind": f["kind"],
                "pages": f["pages"], "size": f["size"], "digest": f["digest"], "state": f["state"]}
        object_id = uuid.UUID(f["object"])
        if f["kind"] == "file" and readable(conn, object_id):
            try:
                # a document from Zotero: Zotero's text first, then the file; read for this call and not kept (6.8)
                item["text"] = _pages(conn, store, object_id, f["version"], pages)
            except (objects.NotHere, objects.ObjectError):
                item["text"] = None         # Zotero closed and the file out of reach: one answer, no retry (11.2)
                item["refused"] = "text_unavailable"
        else:
            item["text"] = None             # the person did not tick «Для агентов»: the card and the facts only
        out["files"].append(item)
    return out


def drafts(conn, *, cursor: str | None = None) -> dict:
    """Следующие карточки-черновики (не «Проверено»), от новых к старым, по 20; курсор — id последней."""
    after = _uuid(cursor) if cursor else None
    if cursor and after is None:
        raise Refused("invalid_request", 422)
    rows = conn.execute(
        "SELECT a.id, coalesce(r.payload->'label'->>'ru', r.payload->'label'->>'en', ''), r.payload->'bib'->>'type' "
        "FROM atom a JOIN atom_current r ON r.atom_id = a.id WHERE a.kind = 'document' AND r.payload ? 'bib' "
        "AND a.status <> ALL(%s) AND a.status <> 'verified' AND (%s::uuid IS NULL OR a.id < %s::uuid) AND "
        + visibility.sql("a") + " ORDER BY a.id DESC LIMIT %s",
        (list(cards.RETIRED), after, after, DRAFTS + 1)).fetchall()
    items = [{"card": f"atm:{i}", "label": label, "type": kind or "document"} for i, label, kind in rows[:DRAFTS]]
    return {"items": items, "cursor": items[-1]["card"][4:] if len(rows) > DRAFTS else None}
