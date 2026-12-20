"""The keeper's memory (spec 2026-12-10-amemo-ui-polish-design, item 15).

Notes the keeper wrote itself — atoms whose original author is authorship.KEEPER_AGENT — are its memory: short
conclusions, agreements with the owner and observations. recall() gives the keeper the most relevant ones (a search
by the current question or batch within the keeper scope) plus the newest ones, bounded in number and size, for the
chat (agents.chat) and the background pass (maintenance.runner).

write() saves one such note as a new atom of kind note authored by the keeper, only while the owner allows it
(maintenance_state.keeper_writes, «Хранитель может записывать своё», on by default). The keeper never edits a
record: it only creates its own, which the owner edits or deletes like any other. A private note is not recalled.
"""
from __future__ import annotations

import uuid

from .. import api, authorship, lang, private
from ..catalyst import credits
from . import note_rules

SEARCHED = 4             # notes found by the question or batch
LIMIT = 6                # notes in one context; the newest fill what the search leaves
SNIPPET = 400            # characters of one note
NOTE_MAX = 1000          # characters the keeper may write in one note
LABEL_MAX = 80
ACTIVE = ("draft", "needs_review", "auto_verified", "verified")
OFF = "keeper_writes_off"


def allowed(conn) -> bool:
    """Whether the owner lets the keeper write its own notes (on by default)."""
    row = conn.execute("SELECT keeper_writes FROM maintenance_state WHERE id = 1").fetchone()
    return bool(row[0]) if row else True


def _item(ref, revision, payload) -> dict | None:
    if private.marked_fields(payload):
        return None
    label = lang.pick(payload.get("label"), lang.current()) or ref
    text = lang.pick(payload.get("body"), lang.current()) or lang.pick(payload.get("summary_plain"), lang.current())
    return {"ref": ref, "revision": revision, "label": label[:220], "note": (text or "")[:SNIPPET]}


def _recent(conn, limit: int) -> list[dict]:
    conditions = ["a.status = ANY(%(statuses)s)", "coalesce(c.payload->'scope'->>'visibility','') <> 'private'"]
    params: dict = {"statuses": list(ACTIVE), "limit": limit}
    authorship.scope_condition(conn, "atom", "a.id", "memory", None, conditions, params)
    rows = conn.execute("SELECT c.atom_id, c.n, c.payload FROM atom_current c JOIN atom a ON a.id = c.atom_id "
                        f"WHERE {' AND '.join(conditions)} ORDER BY c.recorded_at DESC, c.atom_id LIMIT %(limit)s",
                        params).fetchall()
    return [x for x in (_item(f"atm:{r[0]}", r[1], r[2]) for r in rows) if x]


def _found(conn, query: str, provider) -> list[dict]:
    hits = api.search(conn, query[:400], agent=authorship.KEEPER_AGENT, target="atom", limit=SEARCHED,
                      provider=provider, author="memory")["items"]
    if not hits:
        return []
    ids = [uuid.UUID(h["ref"].partition(":")[2]) for h in hits]
    rows = conn.execute("SELECT c.atom_id, c.n, c.payload FROM atom_current c JOIN atom a ON a.id = c.atom_id "
                        "WHERE a.id = ANY(%s::uuid[]) AND a.status = ANY(%s) "
                        "AND coalesce(c.payload->'scope'->>'visibility','') <> 'private'",
                        (ids, list(ACTIVE))).fetchall()
    by_ref = {f"atm:{r[0]}": _item(f"atm:{r[0]}", r[1], r[2]) for r in rows}
    return [by_ref[h["ref"]] for h in hits if by_ref.get(h["ref"])]


def recall(conn, query: str | None = None, *, provider=None) -> list[dict]:
    """The keeper's own notes for one context: those matching query first, then the newest; at most LIMIT, each
    note at most SNIPPET characters. [{ref, revision, label, note}]."""
    query = private.strip(query or "").strip()
    found = _found(conn, query, provider) if query else []
    seen = {x["ref"] for x in found}
    out = found + [x for x in _recent(conn, LIMIT) if x["ref"] not in seen]
    return out[:LIMIT]


def _written_in_pass(conn, run_id) -> int:
    """Сколько заметок Каталист создал с начала обхода, к которому относится запуск run_id: обход начинается
    запуском связывателя, поэтому отсчёт — от последнего такого запуска не позже этого (атомы с исходным автором
    KEEPER_AGENT). Предел — на обход, а не на один запуск."""
    row = conn.execute(
        "SELECT coalesce((SELECT max(l.started_at) FROM maintenance_run l WHERE l.role = 'linker' "
        "AND l.started_at <= r.started_at), r.started_at) FROM maintenance_run r WHERE r.id = %s",
        (run_id,)).fetchone()
    if row is None:
        return 0
    return conn.execute(f"SELECT count(*) FROM atom a WHERE a.created_at >= %s "
                        f"AND {authorship.origin_sql('atom', 'a.id')} = %s",
                        (row[0], authorship.KEEPER_AGENT)).fetchone()[0]


def write(conn, store, docs, text, *, title=None, run_id=None) -> dict:
    """Save one short note of the keeper as a new atom (kind note, author KEEPER_AGENT). Refused with
    api.Conflict(keeper_writes_off) when the owner turned it off. Returns {ref, revision, label}.

    Правила заметок (note_rules) проверяются здесь, при записи: нарушение — api.Rejected(note_rules) с английской
    причиной, заметка не создаётся. run_id — запуск прохода, из которого пишет Каталист: за обход не больше
    note_rules.PER_PASS заметок (api.Rejected(note_limit)); в чате предела нет — там заметку просит владелец."""
    if not allowed(conn):
        raise api.Conflict("the owner turned off Catalyst's own notes (Settings → Catalyst)", code=OFF)
    if not isinstance(text, str) or private.marked(text):
        raise api.BadRequest("text: the note without private spans")
    text = text.strip()
    if not 0 < len(text) <= NOTE_MAX or "\x00" in text or any(0xD800 <= ord(c) <= 0xDFFF for c in text):
        raise api.BadRequest(f"text: 1-{NOTE_MAX} characters")
    if title is not None and (not isinstance(title, str) or private.marked(title)
                              or not 0 < len(title.strip()) <= LABEL_MAX):
        raise api.BadRequest(f"title: 1-{LABEL_MAX} characters")
    bad = note_rules.problems(text, title)
    if bad:
        raise api.Rejected(note_rules.refusal(bad), code="note_rules")
    if run_id is not None and _written_in_pass(conn, run_id) >= note_rules.PER_PASS:
        raise api.Rejected(note_rules.LIMIT, code="note_limit")
    label = (title or text.splitlines()[0]).strip()
    if len(label) > LABEL_MAX:
        label = label[:LABEL_MAX - 1].rstrip() + "…"
    code = "ru" if any("\u0400" <= c <= "\u04ff" for c in text) else "en"
    # no document stands behind the keeper's own note: basis assumed (a model may not claim basis author)
    payload = {"kind": "note", "label": {code: label}, "summary_plain": {code: label}, "body": {code: text},
               "basis": "assumed"}
    with conn.transaction():
        result = api.submit(conn, store, docs, agent=authorship.KEEPER_AGENT,
                            proposals=[{"target": "atom", "payload": payload}], reason="Catalyst note")
        if run_id is not None:
            credits.from_run(conn, result["records"][0]["revision_id"], run_id)
    return {"ref": result["records"][0]["ref"], "revision": 1, "label": label}
