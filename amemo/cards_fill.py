"""Как карточка заполняется (литература, раздел 5.6; lit-15).

from_file — шаг 0, из самого файла, всегда: тип «Документ», название из свойств PDF (происхождение file, самое
слабое), иначе имя файла по правилу названия; свойства как пришли — строкой card_raw формата pdf. Файлу, который
уже держит запись (карточка, редакция, старая запись document), второй записи не делается (5.9, П5.19).
create_all — «Создать»: карточки файлам без держателя, пачкой до limit, от имени нажавшего (П4.9: старым файлам сама
служба их не делает); without_card — эти файлы, по ним же идёт работа заботы (amemo/care_jobs.py). quoted — карточка
файла папки документов, который запись впервые привела в amemo, сразу. mark_checked — «Верно»: карточка становится
verified; дальше машина не меняет в ней ни одного поля."""
from __future__ import annotations

import hashlib
import json
import logging
import os
import uuid
from datetime import datetime
from pathlib import Path

from psycopg.pq import TransactionStatus

from . import cards, check, crystals, document_list, objects, private, records, rights, settings, visibility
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
            except (objects.ObjectError, objects.NotHere, OSError):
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


def from_file(conn, store, object_id, n: int, *, agent: str, file: Path | None = None,
              created: list | None = None) -> uuid.UUID | None:
    """Карточка добавленного файла (П5.1) или держатель, который у него уже есть (П5.19). Карточку этого файла убрали
    из списка — возвращается она, а не вторая."""
    object_id = objects.object_uuid(object_id)
    held = holder(conn, object_id)
    if held is not None:
        return held
    removed = document_list.removed_card(conn, object_id)
    if removed is not None:
        document_list.restore(conn, [str(removed)], agent=agent)
        return removed
    row = conn.execute("SELECT o.original_name, v.digest FROM object o JOIN object_version v ON v.object_id = o.id "
                       "WHERE o.id = %s AND v.n = %s AND o.kind = 'file'", (object_id, n)).fetchone()
    if row is None:
        return None
    atom_id = _write(conn, store, [(object_id, n, row[0] or "", row[1], file)], agent=agent)[0]
    try:
        by_pattern(conn, store, atom_id, agent=agent, file=file)
    except Exception:                                   # noqa: BLE001 — шаг 1 необязателен: карточка уже есть
        log.info("the pattern step of a card failed", exc_info=True)
    if created is not None:
        row = conn.execute("SELECT id FROM atom_current WHERE atom_id = %s", (atom_id,)).fetchone()
        created.append([str(atom_id), str(row[0])])
    return atom_id


def _pages(conn, store, payload: dict, file: Path | None) -> tuple[str, str, str, str, str | None]:
    """(первая, вторая, последняя страница, XMP, самый крупный текст первой страницы) собственного файла карточки.
    Текст — из object_text, иначе из самого файла (PyMuPDF); без файла и текста — пустые строки."""
    src = next((s for s in payload.get("sources") or [] if not s.get("quote")
                and str(s.get("object", "")).startswith("obj:")), None)
    if src is None:
        return "", "", "", "", None
    object_id = src["object"][4:]
    n, digest = cards.present(conn, object_id, src.get("object_version") or 1)      # the file as it is now
    if file is None and n is not None:
        try:
            file = objects.locate(conn, store, object_id, n)
        except (objects.ObjectError, objects.NotHere, OSError):
            file = None
    rows = dict(conn.execute("SELECT page, text FROM object_text WHERE digest = %s AND (page <= 2 OR page = "
                             "(SELECT max(page) FROM object_text WHERE digest = %s))", (digest, digest)).fetchall()) \
        if digest else {}
    first, second = rows.get(1, ""), rows.get(2, "")
    last = rows[max(rows)] if rows and max(rows) > 2 else ""
    xmp, title = "", None
    if file is not None and file.suffix.lower() == ".pdf":
        xmp = pdf_info(file).get("xmp", "")
        try:
            import pymupdf
            with pymupdf.open(file) as doc:
                if not rows and doc.page_count:
                    first = doc[0].get_text()
                    second = doc[1].get_text() if doc.page_count > 1 else ""
                    last = doc[doc.page_count - 1].get_text() if doc.page_count > 2 else ""
                if doc.page_count:
                    title = _largest(doc[0].get_text("dict"))
        except Exception:                               # noqa: BLE001 — нечитаемый файл: образец без него
            log.info("the first pages are not readable", exc_info=True)
    return first, second, last, xmp, title


def _largest(page: dict) -> str | None:
    """Самый крупный текст страницы — отрезки самого большого размера, по порядку (5.6, шаг 1). Без букв (шрифт, который
    не читается, номер страницы) это не название: остаётся название из свойств или имя файла."""
    spans = [(round(s.get("size", 0), 1), s.get("text", "")) for b in page.get("blocks", [])
             for line in b.get("lines", []) for s in line.get("spans", []) if s.get("text", "").strip()]
    if not spans:
        return None
    top = max(size for size, _ in spans)
    text = " ".join(" ".join(t for size, t in spans if size == top).split())
    return text if len(text) <= 300 and sum(c.isalpha() for c in text) >= 3 else None


def by_pattern(conn, store, atom_id, *, agent: str, file: Path | None = None) -> dict:
    """Шаг 1, по образцу и без сети: XMP, первые две страницы и последняя (литература 5.6). Поля пишутся с
    происхождением pattern по правилам 5.4: пустое и более слабое (file) — заменяется, поле человека — предложение.
    Угаданное название карточек не объединяет: ключ title из pattern недоверенный (5.8)."""
    from . import card_proposals
    from .cite import patterns
    row = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (atom_id,)).fetchone()
    if row is None:
        return {"written": [], "proposal": None}
    first, second, last, xmp, title = _pages(conn, store, row[0], file)
    patch = patterns.find(first, second, last, xmp=xmp, title=title)
    if not patch:
        return {"written": [], "proposal": None}
    return card_proposals.machine(conn, store, atom_id, patch, "pattern", agent=agent)


def without_card(conn, limit: int, *, after: uuid.UUID = uuid.UUID(int=0), only: list | None = None) -> list[tuple]:
    """[(id, последняя версия, имя, отпечаток)] — свои файлы без держателя по порядку id после after; only — из этих."""
    return conn.execute(
        "SELECT o.id, v.n, coalesce(o.original_name, ''), v.digest FROM object o "
        "JOIN object_version v ON v.object_id = o.id AND v.n = (SELECT max(n) FROM object_version m "
        "WHERE m.object_id = o.id) WHERE v.digest IS NOT NULL AND " + document_list.WITHOUT_CARD + " "
        "AND o.id > %(after)s AND (%(only)s::uuid[] IS NULL OR o.id = ANY(%(only)s)) "
        "ORDER BY o.id LIMIT %(limit)s",
        {"retired": document_list.RETIRED, "limit": limit, "after": after, "only": only}).fetchall()


def quoted(conn, store, paths: list[str], since: datetime, *, agent: str) -> list[uuid.UUID]:
    """Файл папки документов, который запись или отметка впервые привела в amemo (paths — пути, как их назвали; since —
    время до этого): карточка — сразу, как у добавленного файла (П5.1), и число «без карточки» не растёт само. Старый
    файл карточки от новой цитаты не получает (П4.9). Файл облачного кристалла — тоже: карточку делает его автор.
    Карточка ложится в основной кристалл: вызов, которому туда писать нельзя, её не делает. В сеть ничего не уходит;
    сбой пишется в журнал: запись уже принята, «Создать» сделает карточку потом."""
    if not paths or objects.TEAM_OBJECTS.get() is not None or objects._team_server(conn):
        return []
    if visibility.current_atoms() is not None or any(limit is not None and crystals.main_id(conn) not in limit
                                                     for limit in (visibility.current(), rights.writable())):
        return []
    made: list[uuid.UUID] = []
    try:
        with conn.transaction():
            new = [r[0] for r in conn.execute(
                "SELECT DISTINCT o.id FROM object_path op JOIN object o ON o.id = op.object_id WHERE op.path = ANY(%s) "
                "AND o.created_at >= %s", ([objects.path_key(p) for p in paths], since))]
            every = [r[0] for r in conn.execute("SELECT id FROM crystal")] if new else []
        with visibility.using(every):
            for object_id, n, _, _ in without_card(conn, len(new), only=new) if new else ():
                with conn.transaction():
                    card = from_file(conn, store, object_id, n, agent=agent)
                if card is not None:
                    made.append(card)
    except Exception:                                   # noqa: BLE001 — карточка необязательна, запись уже есть
        log.warning("a quoted file got no card", exc_info=True)
    return made


def create_all(conn, store, *, agent: str, limit: int = CREATE_STEP) -> dict:
    """«Создать»: карточки файлам без держателя (строки «Без карточки»), не больше limit за вызов."""
    every = [row[0] for row in conn.execute("SELECT id FROM crystal")]
    with visibility.using(every):
        rows = without_card(conn, limit)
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


def by_address(conn, url: str, crystal) -> uuid.UUID | None:
    """Живая карточка этого кристалла с тем же адресом (bib.URL): у адреса нет ключа card_key."""
    row = conn.execute(
        "SELECT a.id FROM atom a JOIN atom_current r ON r.atom_id = a.id WHERE a.kind = 'document' "
        "AND a.crystal = %s AND a.status <> ALL(%s) AND r.payload -> 'bib' ->> 'URL' = %s ORDER BY a.id LIMIT 1",
        (crystal, list(cards.RETIRED), url)).fetchone()
    return row[0] if row is not None else None


def identifier(conn, text: str) -> tuple[str, str, uuid.UUID | None]:
    """Поле, значение и уже известная карточка. Ничего не пишет."""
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
            return field, value, row[0]
    elif there := by_address(conn, value, crystals.main_id(conn)):
        return field, value, there
    return field, value, None


def from_identifier(conn, store, text: str, *, agent: str, details: dict | None = None) -> uuid.UUID:
    """«Добавить»: новый документ по номеру, с полями просмотренного ответа, если он был."""
    from .cite import lookup

    field, value, known = identifier(conn, text)
    if known is not None:
        return known
    bib = lookup.clean(details) if details else {"type": "document"}
    if details and details.get("status") == "retracted":
        bib["status"] = "retracted"
    bib[field] = value
    body = {"ref": "@c", "kind": "document", "label": {"ru": bib.get("title") or value}, "bib": bib}
    result = check.submit(conn, store, None, [Proposal("atom", body)], agent=agent,
                          card_origin="service" if details else None)
    if result.state != "approved":
        raise Refused("card_rejected", 422)
    return uuid.UUID(str(result.records[0]["record_id"]))


# --- «Ещё документ» и «Ещё файл» (6.10, lit-19) ---

PART_FIELDS = ("issued", "publisher", "publisher-place", "language")      # поля сборника, которые берёт его часть


def _card(conn, card) -> tuple[uuid.UUID, int, dict]:
    """(id, номер текущей ревизии, payload) живой карточки или Refused not_found."""
    try:
        atom_id = uuid.UUID(str(card).removeprefix("atm:"))
    except ValueError:
        raise Refused("not_found", 404) from None
    row = conn.execute(
        "SELECT a.id, r.n, r.payload FROM atom a JOIN atom_current r ON r.atom_id = a.id WHERE a.id = %s "
        "AND a.kind = 'document' AND r.payload ? 'bib' AND a.status <> ALL(%s) AND NOT EXISTS (SELECT 1 FROM remote rm "
        "WHERE rm.crystal = a.crystal) AND " + visibility.sql("a"), (atom_id, list(cards.RETIRED))).fetchone()
    if row is None:
        raise Refused("not_found", 404)
    return row[0], row[1], row[2]


def _own(payload: dict) -> list[dict]:
    """Собственные источники-файлы карточки (без цитаты)."""
    return [s for s in payload.get("sources") or []
            if isinstance(s.get("object"), str) and s["object"].startswith("obj:") and not s.get("quote")]


def _range(conn, payload: dict, pages: str, object_id: str | None) -> tuple[dict, str, dict]:
    """(собственный источник карточки всего файла, диапазон «120-131», версия и отпечаток файла сейчас) или Refused:
    страниц нет в файле, карточка уже держит часть, файл из нескольких не назван. Страницы считаются в файле, который
    лежит на месте сейчас (cards.present), поэтому и новый источник называет его."""
    span = cards._pages(pages)
    own = _own(payload)
    if object_id is None and len({s["object"] for s in own}) > 1:
        raise Refused("invalid_request", 422)       # several files: the range is of the one named (read-5 pages-1)
    files = [s for s in own if object_id is None or s["object"].endswith(str(object_id))]
    if span is None or span[0] < 1 or not files:
        raise Refused("invalid_request", 422)
    src = files[0]
    n, digest = cards.present(conn, objects.object_uuid(src["object"]), src.get("object_version"))
    total = conn.execute("SELECT pages FROM object_facts WHERE digest = %s", (digest,)).fetchone()
    if total and total[0] and span[1] > total[0]:
        raise Refused("invalid_request", 422)
    if cards.part_of(payload, objects.object_uuid(src["object"])) is not None:
        raise Refused("invalid_request", 422)              # часть части не делается: диапазон — у карточки файла
    now = {"object_version": n, **({"digest": digest} if digest else {})} if n is not None else {}
    return src, f"{span[0]}-{span[1]}", now


def own_part(conn, store, card, pages: str, *, agent: str, object_id: str | None = None) -> uuid.UUID:
    """«Страницы» у одной из карточек, которые держат файл целиком (6.10): диапазон получает сама карточка, новой
    карточки нет. После этого цитата на её странице получает её, а другой карточке остаётся остальной файл."""
    atom_id, n, payload = _card(conn, card)
    src, value, now = _range(conn, payload, pages, object_id)
    body = {k: v for k, v in payload.items() if k != "bib_by"}
    body["sources"] = [{**s, **now, "selectors": [*(s.get("selectors") or []), {"type": "part", "value": value}]}
                       if s is src else s for s in payload["sources"]]
    result = check.submit(conn, store, None, [Proposal("atom", body, atom_id, base_revision=n)], agent=agent)
    if result.state != "approved":
        raise Refused("card_rejected", 422)
    return atom_id


def part(conn, store, card, pages: str, *, agent: str, object_id: str | None = None) -> uuid.UUID:
    """«Ещё документ»: карточка диапазона страниц файла карточки card. Её собственный источник цитирует файл с
    {type: "part", value: "120-131"} — всегда страницы файла; container-title — название карточки всего файла
    (П6.23). У карточки несколько файлов — object_id называет нужный."""
    _, _, payload = _card(conn, card)
    src, value, now = _range(conn, payload, pages, object_id)
    whole = payload["bib"]
    for one in cards.file_cards(conn, objects.object_uuid(src["object"])):
        if one["part"] == value:
            return uuid.UUID(one["id"][4:])                # тот же диапазон уже есть — та же карточка
    title = cards._text(whole.get("title")).strip()
    bib = {"type": "chapter", **({"container-title": title} if title else {}),
           **{k: whole[k] for k in PART_FIELDS if whole.get(k)}}
    # название ставит служба по правилу 5.5: без title — имя файла с диапазоном (cards.own_file)
    body = {"ref": "@part", "kind": "document", "bib": bib,
            "sources": [{"object": src["object"], "object_version": src.get("object_version"),
                         **({"digest": src["digest"]} if src.get("digest") else {}), **now,
                         "selectors": [{"type": "part", "value": value}]}]}
    # the check wants a label in the body it gets; the rule of the card gives the same one again when it is written
    body["label"] = cards.label(bib, None, cards.own_file(conn, body)) or {"ru": value}
    result = check.submit(conn, store, None, [Proposal("atom", body)], agent=agent)
    if result.state != "approved":
        raise Refused("card_rejected", 422)
    return uuid.UUID(str(result.records[0]["record_id"]))


def second_file(conn, store, card, object_id: str, version: int | None = None, *, agent: str) -> bool:
    """«Ещё файл»: карточка цитирует ещё один файл, который amemo уже знает (скан и текстовый PDF, авторская и
    издательская копия). Своего пути адрес не принимает. Файл уже у карточки — False, ничего не меняется."""
    atom_id, n, payload = _card(conn, card)
    try:
        oid = objects.object_uuid(object_id)
    except (ValueError, objects.ObjectError):
        raise Refused("not_found", 404) from None
    row = conn.execute(
        "SELECT v.n, v.digest FROM object o JOIN object_version v ON v.object_id = o.id WHERE o.id = %s "
        "AND o.kind = 'file' AND v.digest IS NOT NULL AND v.n = coalesce(%s, (SELECT max(m.n) FROM object_version m "
        "WHERE m.object_id = o.id))", (oid, version)).fetchone()
    if row is None:
        raise Refused("not_found", 404)
    if any(s["object"].endswith(str(oid)) for s in _own(payload)):
        return False
    body = {k: v for k, v in payload.items() if k != "bib_by"}
    body["sources"] = [*(payload.get("sources") or []),
                       {"object": f"obj:{oid}", "object_version": row[0], "digest": row[1]}]
    result = check.submit(conn, store, None, [Proposal("atom", body, atom_id, base_revision=n)], agent=agent)
    if result.state != "approved":
        raise Refused("card_rejected", 422)
    _spare_card(conn, atom_id, oid, agent=agent)
    return True


def _spare_card(conn, atom_id: uuid.UUID, oid: uuid.UUID, *, agent: str) -> None:
    """After «Ещё файл» the file is held by one card (documents-pages-5): the one other whole card of the file in this
    crystal, made by a machine for this file only (not checked, no field of a person, no other file), is joined into
    this card, its values left out where they differ; else the two are offered as a pair: a card with more files is
    another work, not a spare one. A failure leaves the file added."""
    from . import card_pairs, merges
    rows = conn.execute(
        "SELECT DISTINCT a.id, a.status, r.payload FROM source s JOIN atom_current r ON r.id = s.atom_revision_id "
        "JOIN atom a ON a.id = r.atom_id WHERE s.object_id = %s AND s.quote IS NULL AND a.kind = 'document' "
        "AND r.payload ? 'bib' AND a.id <> %s AND a.crystal = (SELECT crystal FROM atom WHERE id = %s) "
        "AND a.status <> ALL(%s)", (oid, atom_id, atom_id, list(cards.RETIRED))).fetchall()
    if len(rows) != 1:
        return
    other, status, body = rows[0]
    try:
        touched = status == "verified" or any(str(v).startswith("person:") for v in (body.get("bib_by") or {}).values())
        if not touched and len(_own(body)) == 1:
            me = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (atom_id,)).fetchone()[0]
            conflicts = merges.plan(me, body, f"atm:{atom_id}", f"atm:{other}")["conflicts"]
            merges.merge(conn, atom_id, other, agent=agent, choices={c["field"]: "survivor" for c in conflicts})
            return
        a, b = card_pairs._card(conn, atom_id), card_pairs._card(conn, other)
        if a is not None and b is not None:
            older, newer = sorted((a, b), key=lambda c: (c["created"], str(c["id"])))
            card_pairs.propose(conn, older, newer, agent=agent)
    except Exception:                              # noqa: BLE001 — the file is added; the spare card stays
        log.warning("the spare card of a file was not joined", exc_info=True)


# --- «Каталист» (5.6, lit-20): по нажатию «Спросить» первые страницы уходят модели ---

ASK = ("Read the available text from the first two pages and last page of one document and return only one JSON object "
       "with the CSL-JSON fields printed there: type, title, author and editor as lists of {\"family\", \"given\"}, "
       "issued as {\"date-parts\": [[year]]}, container-title, publisher, publisher-place, volume, issue, page, "
       "number, DOI, ISBN. Leave out every field these pages do not show; invent nothing.")
ASK_CARDS = 40                  # карточек одного нажатия
FILL = "fill"

# Only local configuration. Preview neither probes a client nor reads a key. The system sign-in has no account ID.
_CONNECTION = ("(SELECT jsonb_build_array(linker, cards_model, "
               "(SELECT jsonb_object_agg(provider, id) FROM keeper_account WHERE active)) "
               "FROM maintenance_state WHERE id = 1)")


def _binding(connection) -> str:
    """Bind the same background role as model(), including the active account that supplies its credentials."""
    from .maintenance import runner

    linker, cards_model, accounts = connection
    override = os.environ.get(runner.ENV["linker"], "").strip()
    profile = override or linker or ""
    client = profile.partition(":")[0]
    provider = {"claude-code": "claude", "codex": "openai", "codex-api": "openai"}.get(client)
    if client == "opencode" and (profile.startswith("opencode:openai/") or
                                 (cards_model or "").startswith("opencode:openai/")):
        provider = "openai"
    chosen = [bool(override), profile, cards_model, (accounts or {}).get(provider)]
    return hashlib.sha256(json.dumps(chosen).encode()).hexdigest()


def _asked(reply: str) -> dict:
    """Ответ модели → поля bib: только переменные CSL, очищенные как ответ сети; type — только названный."""
    from .cite import lookup
    text = (reply or "").strip().removeprefix("```json").removeprefix("```").removesuffix("```").strip()
    try:
        raw = json.loads(text[text.find("{"):text.rfind("}") + 1]) if "{" in text else None
    except ValueError:
        raw = None
    if not isinstance(raw, dict):
        return {}
    fields = lookup.clean(raw)
    if not str(raw.get("type") or "").strip():
        fields.pop("type", None)
    return fields


def _prefix(stamps: list[str]) -> dict:
    """One comparison for the selected pages and every page that can carry a private span into them."""
    end = int(stamps[-1].partition(":")[0]) if stamps else 0
    return {"end": end, "gap": end != len(stamps), "stamp": hashlib.sha256("\n".join(stamps).encode()).hexdigest()}


def _first_files(conn, ids: list[str], agent: str, *, last: int | None = None, job=None, sent=False) -> list[dict]:
    """First own file in source order, before checking availability. Never fall through to a second file.

    The person's press is separate from ongoing access for programs. A change to that grant still invalidates
    the plan, as does a revocation of Catalyst's rights, even if they are later restored.
    """
    from .catalyst.policy import effective, policy_for

    if not isinstance(agent, str) or not settings.PERSON.fullmatch(agent):
        return []
    modes, epoch = policy_for(conn, agent)
    with visibility.using(effective(modes, modes, None)) as visible:
        rows = conn.execute(
            "SELECT a.id, a.crystal, s.object_id, v.n, v.digest, g.allowed_at, facts.pages, "
            "facts.read_pages IS NOT NULL, top.page, top.text_source, "
            # Stop at the last *selected* row. A partial OCR can finish in the middle of a document.
            "ARRAY(SELECT page::text || ':' || text_source || ':' || encode(sha256(convert_to(text, 'UTF8')), 'hex') "
            "FROM object_text WHERE digest = v.digest AND page BETWEEN 1 AND "
            "(SELECT max(t.page) FROM object_text t WHERE t.digest = v.digest AND t.page IN (1, 2, bounds.n) "
            "AND (bounds.n IS NULL OR t.page <= bounds.n)) ORDER BY page), " + _CONNECTION + " "
            "FROM atom a JOIN atom_current r ON r.atom_id = a.id "
            "JOIN LATERAL (SELECT f.object_id, f.object_version FROM source f JOIN object o ON o.id = f.object_id "
            "WHERE f.atom_revision_id = r.id AND f.quote IS NULL AND o.kind = 'file' ORDER BY f.position LIMIT 1) s "
            "ON true JOIN object_version v ON v.object_id = s.object_id AND v.n = "
            + cards.present_sql("s.object_id", "s.object_version") +
            " LEFT JOIN object_agents g ON g.object_id = s.object_id "
            "LEFT JOIN object_facts facts ON facts.digest = v.digest "
            "LEFT JOIN LATERAL (SELECT page, text_source FROM object_text WHERE digest = v.digest "
            "ORDER BY page DESC LIMIT 1) top ON true "
            "CROSS JOIN LATERAL (SELECT coalesce(nullif(facts.pages, 0), %(last)s::integer) AS n) bounds "
            "WHERE a.id = ANY(%(ids)s::uuid[]) AND a.kind = 'document' AND r.payload ? 'bib' "
            "AND a.status <> ALL(%(retired)s) AND v.digest IS NOT NULL AND a.crystal = ANY(%(write)s::uuid[]) "
            # visibility.sql embeds the earlier scope, including the crystals of derived inputs. Validate the
            # entire ceiling and the target's write right in the very snapshot that chooses the file and text.
            "AND coalesce((SELECT epoch FROM catalyst_policy_epoch WHERE owner = %(owner)s), 0) = %(epoch)s "
            "AND %(visible)s::uuid[] <@ ARRAY(SELECT c.id FROM crystal c WHERE c.retired_at IS NULL "
            "AND amemo_right(%(owner)s, 'catalyst', c.id) IN ('read', 'service')) "
            "AND amemo_right(%(owner)s, 'catalyst', a.crystal) = 'service' "
            "AND (%(job)s::uuid IS NULL OR EXISTS (SELECT 1 FROM doc_job j WHERE j.id = %(job)s AND j.kind = 'fill' "
            "AND (j.state = 'running' OR (%(sent)s AND j.state = 'stopped')) "
            "AND j.by = %(owner)s AND j.params->>'by' = %(owner)s "
            "AND j.cursor->>'pid' = pg_backend_pid()::text AND j.cursor->>'sending' = (j.done + j.failed)::text)) "
            "AND NOT EXISTS (SELECT 1 FROM meta WHERE key = 'team') "
            "AND NOT EXISTS (SELECT 1 FROM remote rm WHERE rm.crystal = a.crystal) "
            "AND " + visibility.sql("a") + " AND " + rights.writable_sql("a") +
            " ORDER BY array_position(%(ids)s::uuid[], a.id)",
            {"ids": ids, "retired": list(cards.RETIRED), "last": last, "owner": agent, "epoch": epoch,
             "visible": list(visible), "job": job, "sent": sent,
             "write": list(effective(modes, modes, None, service=True))}).fetchall()
    return [{"card": str(card), "crystal": str(crystal), "object": str(oid), "version": n, "digest": digest,
             "epoch": epoch, "grant": grant.isoformat() if grant else None, "connection": _binding(connection),
             "reading": {"saved": top is not None or read, "cached": top is not None, "total": total,
                         "unreadable": top == 0 and kind == "none", "later": bool(not total and top and top > 2),
                         "prefix": _prefix(stamps)}}
            for card, crystal, oid, n, digest, grant, total, read, top, kind, stamps, connection in rows]


def _local_pdf(conn, store, source: dict) -> Path | None:
    """No call to Zotero, download or relocation. A saved reading is usable without the original file."""
    try:
        file, how = objects._find(conn, store, uuid.UUID(source["object"]), source["version"])
        if file and how != "not_downloaded" and file.suffix.lower() == ".pdf" \
                and objects._file_digest(file, None) == source["digest"]:
            return file
    except (objects.ObjectError, objects.NotHere, OSError):
        pass
    return None


def _uses_pdf(conn, store, source: dict) -> bool:
    reading = source["reading"]
    needed = not reading["saved"] or (reading["cached"] and not reading["total"]) or reading["prefix"]["gap"]
    return needed and _local_pdf(conn, store, source) is not None


def _saved_pages(conn, digest: str, end: int) -> list[tuple[int, str, str]]:
    return conn.execute("SELECT page, text, text_source FROM object_text "
                        "WHERE digest = %s AND page BETWEEN 1 AND %s ORDER BY page", (digest, end)).fetchall()


def _saved_prefix(rows: list[tuple[int, str, str]]) -> dict:
    return _prefix([f"{n}:{kind}:{hashlib.sha256(text.encode()).hexdigest()}" for n, text, kind in rows])


def fill_inputs(conn, store, ids: list[str], *, agent: str) -> list[dict]:
    """The same local selection for the preview, the press and each resumed step. No text or path in the job."""
    inputs = []
    for source in _first_files(conn, ids, agent):
        reading = source["reading"]
        pdf = _uses_pdf(conn, store, source)
        if not reading["saved"] and not pdf:
            continue
        last = None
        if pdf and reading["later"]:
            # Old readings without a page count: only the matching bytes can prove which saved page is last.
            last, _ = _model_pdf(conn, store, source)
            if last:
                rows = _saved_pages(conn, source["digest"], last)
                if rows and rows[-1][0] != last:
                    rows = [r for r in rows if r[0] <= 2]
                reading["prefix"] = _saved_prefix(rows)
        inputs.append({**source, "pdf": pdf, "last": last})
    return inputs


def _checked_pages(total: int | None, rows: list[tuple[int, str, str]] | None, doc=None) -> list[str]:
    """Check the continuous prefix locally. Only an agreed page of the original reading can enter the prompt."""
    from .sources import MIN_CHARS_PER_PAGE

    selected = {1, 2, total}
    saved = {n: (text, kind) for n, text, kind in rows or ()}
    if rows is None:
        end = doc.page_count
    else:
        end = max((n for n, (text, _) in saved.items() if n in selected and text.strip()), default=0)
    layer_only = all(kind == "layer" for _, kind in saved.values())
    prefix, pages = [], []
    for n in range(1, end + 1):
        if n in saved:
            text, kind = saved[n]
            if kind not in ("layer", "ocr"):
                raise Refused("not_readable", 422)
        else:
            # A folder import saves only covers. The identical PDF can prove the text layer, never missing OCR.
            if doc is None or not layer_only:
                raise Refused("not_readable", 422)
            page = doc[n - 1]
            text = page.get_text()
            if len(text.strip()) < MIN_CHARS_PER_PAGE and page.get_images():
                raise Refused("not_readable", 422)
        prefix.append(text.strip())
        if n in selected and (rows is None or n in saved):
            pages.append(text)
    # As in Catalyst's document reader, even a marker outside the excerpt disqualifies this source.
    # Join across page breaks too: a marker can itself be split over several pages.
    if private.marked("".join(prefix)):
        raise Refused("private_mark", 409)
    return pages


def _model_pdf(conn, store, source: dict, *, rows=None) -> tuple[int | None, list[str]]:
    """Verify local bytes for page count, direct reading or a gap in the privacy check of a saved text layer."""
    try:
        import pymupdf
        file = _local_pdf(conn, store, source)
        if file is None:
            raise Refused("fill_changed", 409)
        # The path can change after the check. Open exactly the bytes whose digest we checked.
        data = file.read_bytes()
        if "sha256:" + hashlib.sha256(data).hexdigest() != source["digest"]:
            raise Refused("fill_changed", 409)
    except Exception:                                  # noqa: BLE001 — no local path or document text in errors
        raise Refused("fill_changed", 409) from None
    if rows is None and source["reading"]["saved"] and not source["reading"]["later"]:
        # A page-zero marker is no text. No later saved page needs a number, even for an unreadable PDF.
        return None, []
    try:
        with pymupdf.open(stream=data, filetype="pdf") as doc:
            if not doc.is_pdf:
                raise ValueError
            total = doc.page_count
            if source["reading"]["saved"] and rows is None:
                return total, []
            if rows is not None:
                known = source["reading"]["total"] or source["last"]
                if known and total != known:
                    raise Refused("fill_changed", 409)
                return total, _checked_pages(known, rows, doc)
            return total, _checked_pages(total, rows, doc)
    except Refused:
        raise
    except Exception:                                  # noqa: BLE001 — the bytes match but the PDF is unreadable
        if source["reading"]["saved"] and rows is None:
            return None, []                            # only the saved first two pages are known
        raise Refused("not_readable", 422) from None


def _model_pages(conn, store, source: dict) -> list[str]:
    """Only the agreed pages of the first own file. A partial scan can end on any page, including a private one."""
    reading = source["reading"]
    if not reading["saved"]:
        return _model_pdf(conn, store, source)[1]
    total = reading["total"] or source["last"]
    prefix = reading["prefix"]
    rows = _saved_pages(conn, source["digest"], prefix["end"])
    if _saved_prefix(rows) != prefix:
        raise Refused("fill_changed", 409)
    if source["pdf"]:
        if prefix["gap"]:
            return _model_pdf(conn, store, source, rows=rows)[1]
        if _model_pdf(conn, store, source)[0] != source["last"]:
            raise Refused("fill_changed", 409)
    return _checked_pages(total, rows)


def ask(conn, store, atom_id, *, agent: str, generate=None, confirmed: dict | None = None, job=None) -> dict:
    """«Спросить» (5.6; П11.5): модели уходит текст только первой, второй и последней страницы собственного файла
    карточки, и только из этого вызова. generate(prompt) -> текст ответа. Пустые поля пишутся с происхождением agent,
    остальное — предложение agent; поле человека не меняется никогда. Ответ: {"written": [поля], "proposal": id}."""
    ids = [str(atom_id)]
    inputs = fill_inputs(conn, store, ids, agent=agent)
    if confirmed is not None and inputs != [confirmed]:
        raise Refused("fill_changed", 409)
    if not inputs:
        return {"written": [], "proposal": None}
    source = inputs[0]
    pages = [p for p in _model_pages(conn, store, source) if p.strip()]
    # Refuse the whole step, including an unmatched opening or closing tag. A PDF page break can split a tag.
    if any(private.marked(p) for p in pages) or private.marked("".join(p.strip() for p in pages)):
        raise Refused("private_mark", 409)
    prompt = ASK + "\n\n" + json.dumps({"pages": pages}, ensure_ascii=False)
    if conn.info.transaction_status != TransactionStatus.IDLE:
        raise Refused("fill_changed", 409)
    if pages and generate is None:
        # _agents and accounts.effective read separately. Resolve both from the same confirmed configuration,
        # including a switch away and back during setup. The transaction ends before the last authorization read.
        with conn.transaction():
            conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            if _binding(conn.execute("SELECT " + _CONNECTION).fetchone()[0]) != source["connection"]:
                raise Refused("fill_changed", 409)
            generate = model(conn)
    # Finish any slow local reads and model setup before the last check of the card and the owner's rights.
    expected = {k: v for k, v in source.items() if k not in ("pdf", "last")}
    if _uses_pdf(conn, store, source) != source["pdf"] \
            or _first_files(conn, ids, agent, last=source["last"], job=job) != [expected]:
        raise Refused("fill_changed", 409)
    if not pages:
        if source["reading"]["unreadable"] or job is not None:
            raise Refused("not_readable", 422)  # visible refusal or one skipped card in a batch
        return {"written": [], "proposal": None}
    # The statement above is the final authorization snapshot. A later revocation cannot recall a dispatched prompt.
    try:
        fields = _asked(generate(prompt))
    except Exception:                                   # noqa: BLE001 — a client diagnostic can echo the prompt
        raise Refused("agent_failed", 503) from None
    if _uses_pdf(conn, store, source) != source["pdf"]:
        raise Refused("fill_changed", 409)
    # The model runs outside the transaction. Recheck under the locks used for a version and a card write.
    with rights.using(conn, rights.of(conn, agent)), rights.held(conn, agent):
        conn.execute("SELECT pg_advisory_xact_lock_shared(%s)", (objects.OBJECTS_LOCK,))
        key = uuid.UUID(ids[0])
        records._lock(conn, "atom", key)
        if _first_files(conn, ids, agent, last=source["last"], job=job, sent=True) != [expected]:
            raise Refused("fill_changed", 409)
        answer = _apply_answer(conn, store, key, fields, agent=agent)
        if job is not None:
            from . import doc_jobs
            if not doc_jobs.fill_applied(conn, job, agent, source):
                raise Refused("fill_changed", 409)  # losing this reservation must roll back fields and proposals too
        return answer


def _apply_answer(conn, store, atom_id, fields: dict, *, agent: str) -> dict:
    from . import card_proposals
    _, _, payload = _card(conn, atom_id)
    bib = payload.get("bib") or {}
    empty = {k: v for k, v in fields.items() if bib.get(k) in (None, "", [])}
    rest = {k: {"value": v} for k, v in fields.items() if k not in empty and bib.get(k) != v}
    got = card_proposals.machine(conn, store, atom_id, empty, "agent", agent=agent) if empty \
        else {"written": [], "proposal": None}
    if rest:
        pid = card_proposals.offer(conn, atom_id, rest, "agent")
        got["proposal"] = got["proposal"] or (str(pid) if pid else None)
    return got


def model(conn):
    """generate(prompt) Каталиста, которого человек подключил в настройках (связующий); не подключён — отказ."""
    from .agents import accounts, chat
    from .catalyst import spending
    from .maintenance import runs
    env, st = os.environ, runs.state(conn)
    keeper = next((a for a in chat._agents(conn, env, st) if a["slot"] == "linker" and a["connected"]), None)
    if keeper is None or not keeper.get("available"):
        raise Refused("agent_not_connected", 409)
    effective = accounts.effective(conn, env)
    # a cheaper model for this simple work, agreed on in an offer (catalyst.offers): only of the same connection
    client, _, model = (st["cards_model"] or "").partition(":")
    model = model if client == keeper["client"] else keeper["model"]

    def generate(prompt):
        with spending.journal(conn, asked=True, purpose="card", items=1):
            return chat.completion(keeper["client"], model, prompt, effective)
    return generate


def ask_step(conn, ctx, params: dict, cursor):
    """Шаг работы fill: одна карточка за шаг; сбой одной карточки — шаг неудачный, работа идёт дальше."""
    try:
        source = params["inputs"][cursor]
        ask(conn, ctx.store, source["card"], agent=ctx.agent, confirmed=source, job=params["job"])
    except Exception:                               # noqa: BLE001 — одна карточка не валит работу
        log.info("a card was not filled by the Catalyst")
        return cursor + 1, False
    return cursor + 1, True


def _register() -> None:
    from . import doc_jobs
    doc_jobs.register(FILL, ask_step)


_register()
