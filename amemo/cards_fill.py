"""Как карточка заполняется (литература, раздел 5.6; lit-15).

from_file — шаг 0, из самого файла, всегда: тип «Документ», название из свойств PDF (происхождение file, самое
слабое), иначе имя файла по правилу названия; свойства как пришли — строкой card_raw формата pdf. Файлу, который
уже держит запись (карточка, редакция, старая запись document), второй записи не делается (5.9, П5.19).
create_all — «Создать»: карточки файлам без держателя, пачкой до limit, от имени нажавшего (П4.9: сама служба
их не делает). mark_checked — «Верно»: карточка становится verified; дальше машина не меняет в ней ни одного поля."""
from __future__ import annotations

import json
import logging
import uuid
from pathlib import Path

from . import cards, check, document_list, objects, records, visibility
from .catalyst.dispatch import Refused
from .check import Proposal
from .ids import uuid7

CREATE_STEP = 500
log = logging.getLogger(__name__)


def pdf_info(file: Path | None, suffix: str | None = None) -> dict:
    """Свойства PDF и XMP (Document.metadata, get_xml_metadata) или {}: битый, чужой или нечитаемый файл — {}.
    suffix — расширение по имени версии (придержанный файл лежит без расширения), по умолчанию — расширение file."""
    if file is None or (suffix or file.suffix).lower() != ".pdf":
        return {}
    try:
        import pymupdf
        with pymupdf.open(file) as doc:
            info = {k: v for k, v in (doc.metadata or {}).items() if isinstance(v, str) and v.strip()}
            xmp = doc.get_xml_metadata() or ""
    except Exception:                                   # noqa: BLE001 — свойства необязательны: карточка будет и без них
        log.info("pdf properties are not readable", exc_info=True)
        return {}
    if xmp.strip():
        info["xmp"] = xmp[:20000]
    return info


def _title(info: dict) -> str | None:
    """Название из свойств PDF, если оно похоже на название, а не на имя программы или файла."""
    title = " ".join(str(info.get("title") or "").split())
    if len(title) < 3 or len(title) > 500 or title.lower().startswith(("microsoft word", "untitled")) \
            or title.lower().endswith((".pdf", ".doc", ".docx", ".tex", ".dvi")):
        return None
    return title


def holder(conn, object_id) -> uuid.UUID | None:
    """Текущая запись вида document или edition, которая держит файл своим источником без цитаты."""
    row = conn.execute(
        "SELECT a.id FROM source s JOIN atom_current r ON r.id = s.atom_revision_id JOIN atom a ON a.id = r.atom_id "
        "WHERE s.object_id = %s AND s.quote IS NULL AND a.kind IN ('document', 'edition') AND a.status <> ALL(%s) "
        "ORDER BY a.id LIMIT 1", (object_id, list(cards.RETIRED))).fetchone()
    return row[0] if row else None


def _bodies(conn, store, items: list[tuple]) -> list[tuple[dict, dict]]:
    out = []
    for i, (object_id, n, name, digest, file) in enumerate(items):
        if file is None:
            try:
                file = objects.locate(conn, store, object_id, n)
            except (objects.ObjectError, OSError):
                file = None
        info = pdf_info(file, ".pdf") if file is not None and name.lower().endswith(".pdf") else {}
        bib: dict = {"type": "document"}
        title = _title(info)
        if title:
            bib["title"] = title
        body = {"ref": f"@c{i}", "kind": "document", "label": {"ru": cards._stem(name) or name or "?"}, "bib": bib,
                "sources": [{"object": f"obj:{object_id}", "object_version": n, "digest": digest}]}
        out.append((body, info))
    return out


def _write(conn, store, items: list[tuple], *, agent: str) -> list[uuid.UUID]:
    """Карточки шага 0 одним пакетом проверки; свойства PDF — в card_raw."""
    if not items:
        return []
    made = _bodies(conn, store, items)
    result = check.submit(conn, store, None, [Proposal("atom", body) for body, _ in made], agent=agent,
                          origins={"type": "file", "title": "file"})
    if result.state != "approved":
        raise Refused("card_rejected", 422)
    ids = [uuid.UUID(str(r["record_id"])) for r in result.records]
    with conn.transaction():
        for atom_id, (_, info) in zip(ids, made):
            if info:
                conn.execute("INSERT INTO card_raw (id, atom_id, format, body, agent) VALUES (%s, %s, 'pdf', %s, %s)",
                             (uuid7(), atom_id, json.dumps(info, ensure_ascii=False), agent))
    return ids


def from_file(conn, store, object_id, n: int, *, agent: str, file: Path | None = None) -> uuid.UUID | None:
    """Карточка добавленного файла (П5.1) или держатель, который у него уже есть (П5.19)."""
    object_id = objects.object_uuid(object_id)
    held = holder(conn, object_id)
    if held is not None:
        return held
    row = conn.execute("SELECT o.original_name, v.digest FROM object o JOIN object_version v ON v.object_id = o.id "
                       "WHERE o.id = %s AND v.n = %s AND o.kind = 'file'", (object_id, n)).fetchone()
    if row is None:
        return None
    return _write(conn, store, [(object_id, n, row[0] or "", row[1], file)], agent=agent)[0]


def create_all(conn, store, *, agent: str, limit: int = CREATE_STEP) -> dict:
    """«Создать»: карточки файлам без держателя (строки «Без карточки»), не больше limit за вызов."""
    every = [row[0] for row in conn.execute("SELECT id FROM crystal")]
    with visibility.using(every):
        rows = conn.execute(
            "WITH held AS (" + document_list.HELD + "), attached AS (" + document_list.ATTACHED + ") "
            "SELECT o.id, v.n, coalesce(o.original_name, ''), v.digest FROM object o "
            "JOIN object_version v ON v.object_id = o.id AND v.n = (SELECT max(n) FROM object_version m "
            "WHERE m.object_id = o.id) WHERE o.kind = 'file' AND v.digest IS NOT NULL "
            "AND o.id NOT IN (SELECT object_id FROM held) "
            "AND (o.id NOT IN (SELECT * FROM attached) OR EXISTS (SELECT 1 FROM source s WHERE s.object_id = o.id)) "
            "AND NOT EXISTS (SELECT 1 FROM document_preference dp WHERE dp.object_id = o.id AND dp.archived) "
            "AND NOT EXISTS (SELECT 1 FROM sync_object so WHERE so.object_id = o.id) "
            "ORDER BY o.id LIMIT %(limit)s", {"retired": document_list.RETIRED, "limit": limit}).fetchall()
        made = 0
        for start in range(0, len(rows), 100):
            made += len(_write(conn, store, [(*r, None) for r in rows[start:start + 100]], agent=agent))
        return {"created": made, "left": document_list.no_card(conn)}


def check_cards(conn, cards_: list[str], *, agent: str) -> int:
    ids = []
    for value in cards_:
        try:
            ids.append(uuid.UUID(value))
        except ValueError:
            raise Refused("invalid_request", 422) from None
    found = [r[0] for r in conn.execute(
        "SELECT a.id FROM atom a JOIN atom_current r ON r.atom_id = a.id WHERE a.id = ANY(%s) AND a.kind = 'document' "
        "AND r.payload ? 'bib' AND a.status <> ALL(%s) AND NOT EXISTS (SELECT 1 FROM remote rm "
        "WHERE rm.crystal = a.crystal) AND " + visibility.sql("a"), (ids, document_list.RETIRED))]
    if len(found) != len(set(ids)):
        raise Refused("not_found", 404)
    done = 0
    for atom_id in found:
        before = conn.execute("SELECT status FROM atom WHERE id = %s", (atom_id,)).fetchone()[0]
        if before != "verified":
            records.set_status(conn, "atom", atom_id, "verified", agent=agent, reason="«Верно»")
            done += 1
    return done


def mark_checked(conn, store, cards_: list[str], *, agent: str) -> dict:
    """POST /documents/status."""
    return {"checked": check_cards(conn, cards_, agent=agent)}


def parse_identifier(text: str) -> tuple[str, str, str] | None:
    """(поле bib, значение, вид card_key) для DOI, ISBN, номера arXiv или адреса; иначе None."""
    from .catalyst.citations import reference

    text = " ".join((text or "").split())
    if not text or len(text) > 2000:
        return None
    if cards.doi(text):
        return "DOI", cards.doi(text), "doi"
    if cards.arxiv(text):
        return "arxiv", cards.arxiv(text), "arxiv"
    if cards.isbn13(text) and len([c for c in text if c.isdigit()]) in (9, 10, 12, 13):
        return "ISBN", text, "isbn"
    url = reference(text)
    if url and url.startswith(("https://", "http://")):
        return "URL", url, ""
    return None


def from_identifier(conn, store, text: str, *, agent: str) -> uuid.UUID:
    """Карточка «Без файла» по идентификатору, происхождение person (5.6); сеть не используется. Карточка с тем же
    доверенным ключом уже есть — она и возвращается."""
    got = parse_identifier(text)
    if got is None:
        raise Refused("identifier_invalid", 422)
    field, value, kind = got
    if kind:
        key = {"doi": cards.doi, "arxiv": cards.arxiv, "isbn": cards.isbn13}[kind](value)
        row = conn.execute(
            "SELECT a.id FROM card_key k JOIN atom a ON a.id = k.atom_id WHERE k.kind = %s AND k.value = %s "
            "AND k.trusted AND a.status <> ALL(%s) ORDER BY a.id LIMIT 1",
            (kind, key, list(cards.RETIRED))).fetchone()
        if row is not None:
            return row[0]
    body = {"ref": "@c", "kind": "document", "label": {"ru": value}, "bib": {"type": "document", field: value}}
    result = check.submit(conn, store, None, [Proposal("atom", body)], agent=agent)
    if result.state != "approved":
        raise Refused("card_rejected", 422)
    return uuid.UUID(str(result.records[0]["record_id"]))
