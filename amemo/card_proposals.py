"""Предложения карточки (литература, раздел 5.10; lit-15).

Предложение — строка card_proposal: по полю значение, его латинская форма и происхождение одним целым
(fields: {поле: {"value", "latin"?, "origin"?}}); revision_id — ревизия карточки, против которой оно сделано.
open_ — открытые предложения карточки; основа которых устарела (поле с тех пор поменялось) — stale и не
показываются. accept — одна ревизия на карточку: без правки значение хранит происхождение предложения, с правкой —
person:<uid> (П5.4). decline — закрыто; то же значение из того же источника больше не предлагается (offer).
offer — записать предложения машины, которых человек не отклонял (их пишут заполнение, импорт, сеть, Zotero)."""
from __future__ import annotations

import json
import uuid

from . import cards, check, visibility
from .catalyst.dispatch import Refused
from .check import Proposal
from .ids import uuid7


def _uuid(value) -> uuid.UUID:
    try:
        return uuid.UUID(str(value))
    except ValueError:
        raise Refused("invalid_request", 422) from None


def _card(conn, atom_id: uuid.UUID) -> tuple[uuid.UUID, dict, str]:
    row = conn.execute(
        "SELECT r.id, r.payload, a.status FROM atom a JOIN atom_current r ON r.atom_id = a.id WHERE a.id = %s "
        "AND a.kind = 'document' AND r.payload ? 'bib' AND a.status <> ALL(%s) AND " + visibility.sql("a"),
        (atom_id, list(cards.RETIRED))).fetchone()
    if row is None:
        raise Refused("not_found", 404)
    return row


def _stale(payload: dict, revision: uuid.UUID, base: uuid.UUID | None, fields: dict, base_bib: dict | None) -> bool:
    """Основа устарела: карточка с тех пор получила ревизию, и предложенное поле в ней изменилось или уже равно
    предложенному значению."""
    bib = payload.get("bib") or {}
    # tags (Zotero) are a list for the record's tags, not a field of bib: they are merged and never stale
    fields = {name: offer for name, offer in fields.items() if name != "tags" and isinstance(offer, dict)}
    for name, offer in fields.items():
        if bib.get(name) == offer.get("value"):
            return True
    if base is None or base == revision or base_bib is None:
        return False
    return any(bib.get(name) != base_bib.get(name) for name in fields)


def _base_bib(conn, base: uuid.UUID | None) -> dict | None:
    if base is None:
        return None
    row = conn.execute("SELECT payload FROM atom_revision WHERE id = %s", (base,)).fetchone()
    return (row[0] or {}).get("bib") if row else None


def stale(conn, atom_id: uuid.UUID) -> int:
    """Отметить stale открытые предложения карточки, чья основа устарела; вернуть их число."""
    revision, payload, _ = _card(conn, atom_id)
    marked = 0
    for pid, base, fields in conn.execute(
            "SELECT id, revision_id, fields FROM card_proposal WHERE atom_id = %s AND state = 'open'",
            (atom_id,)).fetchall():
        if _stale(payload, revision, base, fields, _base_bib(conn, base)):
            conn.execute("UPDATE card_proposal SET state = 'stale', decided_at = now() WHERE id = %s", (pid,))
            marked += 1
    return marked


def open_(conn, card) -> dict:
    atom_id = _uuid(card)
    with conn.transaction():
        stale(conn, atom_id)
        revision, payload, _ = _card(conn, atom_id)
        bib = payload.get("bib") or {}
        rows = conn.execute(
            "SELECT id, origin, created_at, fields FROM card_proposal WHERE atom_id = %s AND state = 'open' "
            "ORDER BY created_at, id", (atom_id,)).fetchall()
    items = []
    for pid, origin, created, fields in rows:
        tags = fields.get("tags") if isinstance(fields.get("tags"), list) else None
        out = [{"name": name, "value": offer.get("value"), "current": bib.get(name),
                **({"latin": offer["latin"]} if "latin" in offer else {})}
               for name, offer in fields.items() if name != "tags" and isinstance(offer, dict)]
        items.append({"id": str(pid), "card": str(atom_id), "origin": origin, "created": created.isoformat(),
                      "fields": out, **({"tags": [str(t) for t in tags]} if tags is not None else {})})
    return {"items": items}


def offer(conn, atom_id: uuid.UUID, fields: dict, origin: str) -> uuid.UUID | None:
    """Предложение машины: без значений, которые человек уже отклонил из того же источника; пустое — None."""
    revision, payload, _ = _card(conn, atom_id)
    bib = payload.get("bib") or {}
    # declined: not offered again; open: the same value already waits for the person (programs-7)
    declined = conn.execute("SELECT fields FROM card_proposal WHERE atom_id = %s AND origin = %s "
                            "AND state IN ('declined', 'open')", (atom_id, origin)).fetchall()
    keep = {}
    for name, value in fields.items():
        if bib.get(name) == value.get("value"):
            continue
        if any((f.get(name) or {}).get("value") == value.get("value") for (f,) in declined):
            continue
        keep[name] = value
    if not keep:
        return None
    pid = uuid7()
    conn.execute("INSERT INTO card_proposal (id, atom_id, revision_id, origin, fields) VALUES (%s, %s, %s, %s, %s)",
                 (pid, atom_id, revision, origin, json.dumps(keep, ensure_ascii=False)))
    return pid


def accept(conn, store, items: list, *, agent: str) -> dict:
    """«Принять» и «Принять все»: одна ревизия на карточку, правила происхождения 5.4 (П5.4)."""
    wanted: dict[uuid.UUID, dict] = {}
    for item in items:
        if not isinstance(item, dict) or set(item) - {"id", "fields", "edit"} or "id" not in item \
                or not isinstance(item.get("fields", []), list) or not isinstance(item.get("edit", {}), dict):
            raise Refused("invalid_request", 422)
        wanted[_uuid(item["id"])] = item
    rows = conn.execute("SELECT id, atom_id, revision_id, origin, fields, state FROM card_proposal WHERE id = ANY(%s)",
                        (list(wanted),)).fetchall()
    if len(rows) != len(wanted):
        raise Refused("not_found", 404)
    by_card: dict[uuid.UUID, list] = {}
    for row in rows:
        by_card.setdefault(row[1], []).append(row)
    accepted = stale_n = 0
    done_cards = []
    for atom_id, props in by_card.items():
        revision, payload, _ = _card(conn, atom_id)
        bib, origins, used = dict(payload.get("bib") or {}), {}, []
        tags = list(payload.get("tags") or [])
        for pid, _, base, origin, fields, state in props:
            if state != "open" or _stale(payload, revision, base, fields, _base_bib(conn, base)):
                stale_n += 1
                if state == "open":
                    conn.execute("UPDATE card_proposal SET state = 'stale', decided_at = now() WHERE id = %s", (pid,))
                continue
            item = wanted[pid]
            names = [n for n in (item.get("fields") or list(fields)) if n in fields and n != "tags"]
            edit = item.get("edit") or {}
            for name in names:
                if name in edit:
                    bib[name] = edit[name]                          # правка перед «Принять»: поле человека
                else:
                    bib[name] = fields[name].get("value")
                    origins[name] = origin                          # без правки: происхождение предложения
            if isinstance(fields.get("tags"), list) and (not item.get("fields") or "tags" in item["fields"]):
                # теги записи, без повторов; тег, которого правило записи не примет, приводится (cards-zotero-3)
                tags += [t for t in dict.fromkeys(filter(None, map(cards.tag, fields["tags"]))) if t not in tags]
            used.append(pid)
        if not used:
            continue
        body = {**{k: v for k, v in payload.items() if k != "bib_by"}, "bib": bib, **({"tags": tags} if tags else {})}
        n = conn.execute("SELECT n FROM atom_revision WHERE id = %s", (revision,)).fetchone()[0]
        result = check.submit(conn, store, None, [Proposal("atom", body, atom_id, base_revision=n)], agent=agent,
                              origins=origins)
        if result.state != "approved":
            raise Refused("card_rejected", 422)
        conn.execute("UPDATE card_proposal SET state = 'accepted', decided_at = now(), decided_by = %s "
                     "WHERE id = ANY(%s)", (agent, used))
        accepted += len(used)
        done_cards.append(str(atom_id))
    return {"accepted": accepted, "stale": stale_n, "cards": done_cards}


def decline(conn, ids: list[str], *, agent: str) -> dict:
    wanted = [_uuid(i) for i in ids]
    with conn.transaction():
        cur = conn.execute("UPDATE card_proposal SET state = 'declined', decided_at = now(), decided_by = %s "
                           "WHERE id = ANY(%s) AND state = 'open'", (agent, wanted))
    return {"declined": cur.rowcount}


def machine(conn, store, atom_id, changes: dict, origin: str, *, agent: str) -> dict:
    """Заплатка машины (Zotero, импорт, сеть, AI) по правилам 5.4: пустое поле и поле слабее — записываются одной
    ревизией; поле человека (П5.3) и любое поле проверенной карточки (П5.6) — предложение. Поля вне заплатки не
    трогаются. Ответ: {"written": [поля], "proposal": id или None}."""
    atom_id = _uuid(atom_id)
    revision, payload, status = _card(conn, atom_id)
    bib, by = payload.get("bib") or {}, payload.get("bib_by") or {}
    new_bib, _, offers = cards.patch(bib, by, changes, origin, verified=status == "verified")
    written = [name for name in changes if new_bib.get(name) != bib.get(name)]
    if written:
        body = {**{k: v for k, v in payload.items() if k != "bib_by"}, "bib": new_bib}
        n = conn.execute("SELECT n FROM atom_revision WHERE id = %s", (revision,)).fetchone()[0]
        result = check.submit(conn, store, None, [Proposal("atom", body, atom_id, base_revision=n)], agent=agent,
                              origins={name: origin for name in written})
        if result.state != "approved":
            raise Refused("card_rejected", 422)
    with conn.transaction():
        pid = offer(conn, atom_id, offers, origin) if offers else None
    return {"written": written, "proposal": str(pid) if pid else None}
