"""Catalyst's personal memory. Membership and access are independent of revision authorship."""
from __future__ import annotations

import contextlib
import re
import uuid

from .. import api, authorship, lang, private, rights
from ..catalyst import credits, destinations, memory_policy
from ..check.level1 import catalyst_text
from . import note_rules

SEARCHED = 4             # notes found by the question or batch
LIMIT = 6                # notes in one context; the newest fill what the search leaves
SNIPPET = 400            # characters of one note
NOTE_MAX = 1000          # characters the keeper may write in one note
LABEL_MAX = 80
ACTIVE = ("draft", "needs_review", "auto_verified", "verified")
OFF = "keeper_writes_off"


class BasisUnavailable(api.Forbidden):
    """A record read for this note is no longer available to memory."""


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


def recall(conn, query: str | None = None, *, owner=None, partition="linker", provider=None) -> list[dict]:
    """Rank current, eligible memory revisions. A missing operation scope yields no context."""
    heads, _ = memory_policy.eligible(conn, owner, partition)
    if not heads:
        return []
    words = sorted(set(re.findall(r"\w+", private.strip(query or "")[:400].casefold())))
    rows = conn.execute("SELECT c.atom_id,c.n,c.payload,i.purpose FROM atom_current c "
                        "JOIN catalyst_memory_item i ON i.atom=c.atom_id WHERE c.id=ANY(%s::uuid[]) "
                        "ORDER BY c.recorded_at DESC,c.atom_id", (list(heads.values()),))
    recent = [{**item, "purpose": purpose} for atom, revision, payload, purpose in rows
              if (item := _item(f"atm:{atom}", revision, payload))]
    def score(item):
        words_in_note = set(re.findall(r"\w+", (item["label"] + " " + item["note"]).casefold()))
        return len(words_in_note.intersection(words))
    found = sorted((item for item in recent if score(item)), key=score, reverse=True)[:SEARCHED]
    seen = {item["ref"] for item in found}
    return (found + [item for item in recent if item["ref"] not in seen])[:LIMIT]


def _written_in_pass(conn, run_id, owner) -> int:
    """Сколько заметок Каталист создал с начала обхода, к которому относится запуск run_id: обход начинается
    запуском связывателя, поэтому отсчёт — от последнего такого запуска не позже этого.
    Учитываем записи памяти владельца независимо от подписи текста. Предел — на обход, а не на один запуск."""
    row = conn.execute(
        "SELECT coalesce((SELECT max(l.started_at) FROM maintenance_run l WHERE l.role = 'linker' "
        "AND l.started_at <= r.started_at), r.started_at) FROM maintenance_run r WHERE r.id = %s",
        (run_id,)).fetchone()
    if row is None:
        return 0
    return conn.execute("SELECT count(*) FROM atom a JOIN catalyst_memory_item i ON i.atom=a.id "
                        "WHERE a.created_at >= %s AND i.owner=%s", (row[0], owner)).fetchone()[0]


def write(conn, store, docs, text, *, title=None, run_id=None, owner=None, partition="linker",
          purpose="profile", sources=None, beside=False, owner_statement=False) -> dict:
    """Save a memory note with the credit of its actual writer. Refused with
    api.Conflict(keeper_writes_off) when the owner turned it off. Returns {ref, revision, label}.

    Правила заметок (note_rules) проверяются здесь, при записи: нарушение — api.Rejected(note_rules) с английской
    причиной, заметка не создаётся. run_id — запуск прохода, из которого пишет Каталист: за обход не больше
    note_rules.PER_PASS заметок (api.Rejected(note_limit)); в чате предела нет — там заметку просит владелец.
    beside — sources только были перед ним, когда владелец попросил запомнить (memory_policy.register)."""
    if not owner_statement and not allowed(conn):
        raise api.Conflict("the owner turned off Catalyst's own notes (Settings → Catalyst)", code=OFF)
    if not isinstance(text, str) or private.marked(text):
        raise api.BadRequest("text: the note without private spans",
                             code="private_mark" if isinstance(text, str) else "bad_request")
    text = text.strip()
    if not text or "\x00" in text or any(0xD800 <= ord(c) <= 0xDFFF for c in text):
        raise api.BadRequest(f"text: 1-{NOTE_MAX} characters")
    if len(text) > NOTE_MAX:
        raise api.BadRequest(f"text: at most {NOTE_MAX} characters", code="too_long")
    if title is not None and (not isinstance(title, str) or private.marked(title)
                              or not 0 < len(title.strip()) <= LABEL_MAX):
        raise api.BadRequest(f"title: 1-{LABEL_MAX} characters")
    if not owner_statement:
        text = catalyst_text(conn, text)
    bad = note_rules.problems(text, title)
    if bad and not owner_statement:
        raise api.Rejected(note_rules.refusal(bad), code="note_rules", rules=bad)
    label = (title or text.splitlines()[0]).strip()
    if len(label) > LABEL_MAX:
        label = label[:LABEL_MAX - 1].rstrip() + "…"
    code = "ru" if any("\u0400" <= c <= "\u04ff" for c in text) else "en"
    # no document stands behind the keeper's own note: basis assumed (a model may not claim basis author)
    payload = {"kind": "note", "label": {code: label}, "summary_plain": {code: label}, "body": {code: text},
               "basis": "assumed"}
    if not owner or partition not in ("linker", "reviewer") or purpose not in ("profile", "agreement", "observation"):
        raise api.Forbidden("memory unavailable")
    with conn.transaction():
        memory_policy.lock(conn, owner)
        if run_id is not None and _written_in_pass(conn, run_id, owner) >= note_rules.PER_PASS:
            raise api.Rejected(note_rules.LIMIT, code="note_limit")
        if purpose == "profile" and not memory_policy.consent(conn, owner)["profile"]:
            raise api.Conflict("profile consent required", code="profile_disabled")
        if not owner_statement and conn.execute(
                "SELECT 1 FROM catalyst_suppressed WHERE owner=%s AND fingerprint=%s",
                (owner, memory_policy.fingerprint(text))).fetchone():
            raise api.Forbidden("memory basis unavailable")
        target = destinations.assignments(conn, owner).get("catalyst")
        if (target is None or target not in memory_policy.scope(owner)
                or (not owner_statement and target not in (rights.writable() or ()))):
            raise api.Forbidden("memory unavailable")
        basis = set(sources or ())
        if purpose == "profile":        # it stands on the record: a text saved since the model read it closes nothing
            now = memory_policy.newest(conn, basis)
            basis = {now.get(revision) for revision in basis}
        _, visible = memory_policy.eligible(conn, owner, partition, needed=basis)
        if not basis.issubset(visible):
            raise BasisUnavailable("memory basis unavailable")
        # the words of the owner are kept as theirs, whatever Catalyst himself may do in this crystal
        with rights.pressed(conn, [target]) if owner_statement else contextlib.nullcontext():
            result = api.submit(conn, store, docs, agent=owner if owner_statement else authorship.KEEPER_AGENT,
                                crystal=target, proposals=[{"target": "atom", "payload": payload}],
                                reason="Catalyst note")
        record = result["records"][0]
        if run_id is not None and not owner_statement:
            credits.from_run(conn, record["revision_id"], run_id)
        memory_policy.register(conn, uuid.UUID(record["record_id"]), owner=owner, partition=partition,
                               purpose=purpose, sources=sources, beside=beside)
        return {"ref": record["ref"], "revision": 1, "label": label}
