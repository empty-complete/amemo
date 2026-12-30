"""Autonomous enrichment and the owner's kind override (spec 2026-12-04-amemo-personal-memory-design, «Периодическая
таблица», «Расщепление», «Молекула»; migration 0019_enrichment.sql).

Owner override. kind_set() moves one atom to another kind through a new revision of its latest text: the ID, the
text, the sources, the folder, the links and the earlier revisions stay, and so does the original author (authorship
reads revision 1). The new kind must satisfy its ontology template: a violation the current kind does not have
leaves the current kind and returns the reasons (template_unmet). The owner's manual choice is durable: it is pinned
(kind_pin) and automatic classification never overrides a pinned atom until the owner unpins it.

Machine enrichment. A linker run proposes one batch — classify (several atoms), split (one parent revision into
parts with their exact spans) or group (several connected atoms under a name). Every batch is pinned to each input
revision; identical batches are one decision. A reviewer run stages a verdict. Nothing is applied then: the trusted
runner seals both runs with their observed model evidence through link_review.complete_run (the same link_run rows
and the same independence rule as machine links, no second identity scheme), and apply_ready() then applies each
accepted batch whole in one transaction, or records why it waits or closed: run_incomplete / same_run, and with
independent_review on same_model / model_unattested (waits), stale_revision (an input changed), owner_pinned /
owner_undone / owner_dissolved (the owner decided otherwise), template_unmet (the kind is kept). A machine split
never decomposes its own children again, and no part may repeat an ancestor's text. Published batches are written
by PUBLISHER, a model agent: machine parts and groups are in the AI scope, never attributed to a person.

A proposed title (op clarify with field label; spec 2026-12-08-amemo-ux-overhaul-design, part 1, «Заголовок записи»,
step 2) is the one batch no reviewer run judges: the keeper offers 1–3 titles for an owner's thought by its kind, and
only the owner applies one (title_accept, a revision written as the owner's edit) or declines them (title_reject);
a declined title is not proposed again for the same wording.

A cloud crystal the owner lets Catalyst write takes the same work, only its server writes the texts (_send): it checks
them like any edit, and what a person checked before waits there for that person. A batch of kinds keeps to one such
crystal; a record is split in the own crystals only, since no server keeps the mark of a split.

Principals are structural (link_review._principal): only a server-issued run credential builds them; client labels
and agent strings are refused. Owner operations take a person:* agent the caller authenticated as the owner."""
from __future__ import annotations

import hashlib
import json
import re
import unicodedata
import uuid
from datetime import datetime, timezone

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from .catalyst import credits
from .check.level1 import catalyst_text
from . import authorship, derived, link_review, private, records, rights, textform, verbatim, visibility, vocab
from .maintenance import access, runs
from .ids import uuid7

PUBLISHER = "model:amemo-enrichment"          # agent of every changeset that applies a verified machine batch
OPS = ("classify", "split", "group", "define", "clarify")
VERDICTS = ("accept", "reject", "defer")
INACTIVE = ("rejected", "deprecated", "superseded")
MAX_ITEMS = 50
MAX_ANCESTORS = 32


class EnrichError(link_review.LinkReviewError):
    """A LinkReviewError, so the service maps it to problem+json with its status and code as for the link store;
    detail carries structured reasons (template issues) for the owner routes."""
    status = 400

    def __init__(self, code: str, message: str, **detail):
        super().__init__(code, message)
        self.detail = detail


class Invalid(EnrichError):
    status = 400


class Denied(EnrichError):
    status = 403


class NotFound(EnrichError):
    status = 404


class Conflict(EnrichError):
    status = 409


_BY_STATUS = {400: Invalid, 403: Denied, 404: NotFound, 409: Conflict}


def _translate(e: Exception) -> EnrichError:
    """derived / link_review errors keep their code and status."""
    return _BY_STATUS.get(getattr(e, "status", 400), Invalid)(e.code, str(e), **getattr(e, "detail", {}))


def _allowed_sql(op: str, record: str) -> str:
    """Catalyst may do op with the record: give it other words, a title or a kind (access.text_sql); name it in a group,
    which stays at home and changes nothing in it (work_sql); split it, in the own crystals only (writable_sql)."""
    if op == "split":
        return access.writable_record_sql(record)
    return access.work_record_sql(record) if op == "group" else access.text_record_sql(record)


def writable_sql(alias: str = "p") -> str:
    """A batch Catalyst can write: every record of it is one he may do this with (_allowed_sql)."""
    split, group, words = (f"NOT EXISTS (SELECT 1 FROM unnest({alias}.atoms) one(id) "
                           f"WHERE NOT {_allowed_sql(op, 'one.id')})" for op in ("split", "group", "classify"))
    return f"(CASE {alias}.op WHEN 'split' THEN {split} WHEN 'group' THEN {group} ELSE {words} END)"


class _Closed(Exception):
    """Raised inside an apply transaction: the batch closes (or waits) with this state and reason."""

    def __init__(self, state: str, reason: str, result: dict | None = None):
        super().__init__(reason)
        self.state, self.reason, self.result = state, reason, result


class _Waits(Exception):
    """Raised inside an apply transaction: the server of the cloud crystal cannot be asked now. The verdict stays as it
    is, and the next pass applies it."""


# --- helpers -------------------------------------------------------------------------------------------------

def _now() -> datetime:
    return datetime.now(timezone.utc)


def _person(agent) -> str:
    if not isinstance(agent, str) or not re.fullmatch(r"person:[a-z0-9_.-]+", agent):
        raise Denied("person_only", f"only the owner (person:…) changes or pins a kind by hand, not {agent!r}")
    return agent


def _atom(ref, label: str = "ref") -> uuid.UUID:
    try:
        return derived._atom(ref, label)
    except derived.DerivedError as e:
        raise _translate(e) from None


def _ref(atom_id) -> str:
    return f"atm:{atom_id}"


def _text(value, label: str, *, required: bool = True) -> str | None:
    if value is None and not required:
        return None
    if not isinstance(value, str) or not value.strip():
        raise Invalid("empty_text", f"{label}: a non-empty string is required")
    return value.strip()


def _revision(value, label: str) -> int:
    if not isinstance(value, int) or isinstance(value, bool) or value < 1:
        raise Invalid("bad_revision", f"{label}: the revision number that was read is required")
    return value


def _digest(value) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()


def resolve_kind(conn, code) -> str | None:
    """The kind code itself, the kind a live reviewed alias names (kind_alias), or None. A kind code wins over an
    alias of the same spelling; atoms always store the kind code."""
    if not isinstance(code, str):
        return None
    if vocab.known_kind(conn, code):
        return code
    row = conn.execute("SELECT kind FROM kind_alias WHERE alias = %s AND retired_at IS NULL", (code,)).fetchone()
    return row[0] if row else None


def resolve_kinds(conn, codes):
    """Filter codes with aliases replaced by their kinds (unknown codes stay, so a filter still matches nothing)."""
    if codes is None:
        return None
    return list(dict.fromkeys(resolve_kind(conn, c) or c for c in codes))


def _kind_exists(conn, kind) -> str:
    """The kind code for a kind code or a live alias, else bad_kind."""
    code = resolve_kind(conn, kind)
    if code is None:
        raise Invalid("bad_kind", f"kind {kind!r}: the loaded packs have no such code")
    return code


def _head(conn, atom_id: uuid.UUID, *, lock: bool = False) -> tuple[int, dict, str, str]:
    """(current revision, payload, kind, status); lock — FOR NO KEY UPDATE on the atom row first."""
    if lock and conn.execute("SELECT 1 FROM atom WHERE id = %s FOR NO KEY UPDATE", (atom_id,)).fetchone() is None:
        raise NotFound("no_atom", f"{_ref(atom_id)}: no such atom")
    row = conn.execute("SELECT c.n, c.payload, a.kind, a.status, c.id FROM atom a JOIN atom_current c "
                       f"ON c.atom_id = a.id WHERE a.id = %s AND {visibility.sql('a')} AND {access.references_sql('c.payload')}", (atom_id,)).fetchone()
    if row is None:
        raise NotFound("no_atom", f"{_ref(atom_id)}: no such atom")
    # the exact text (amemo.verbatim): split spans index it and a new revision (kind change, parts) keeps it
    return row[0], verbatim.overlay(conn, "atom", row[4], row[1]), row[2], row[3]


def _pin(conn, atom_id) -> dict | None:
    with conn.cursor(row_factory=dict_row) as cur:
        row = cur.execute("SELECT kind, revision, agent, reason, pinned_at FROM kind_pin WHERE atom_id = %s",
                          (atom_id,)).fetchone()
    if row:
        row["pinned_at"] = row["pinned_at"].isoformat()
    return row


def _event(conn, atom_id, action, before, after, revision, agent, at, *, changeset=None, proposal=None,
           reason=None) -> None:
    conn.execute("INSERT INTO kind_event (id, atom_id, action, before_kind, after_kind, revision, agent, changeset_id, "
                 "proposal_id, reason, at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                 (uuid7(), atom_id, action, before, after, revision, agent, changeset, proposal, reason, at))


def template_issues(conn, atom_id: uuid.UUID, payload: dict, kind: str) -> list[dict]:
    """Violations of the ontology template that the new kind adds to this revision (level-1 check, nothing written).
    Violations the current kind already has are not the new kind's fault and do not block it."""
    from .check import Proposal
    from .check import level1
    from .check.report import Report

    def violations(code: str) -> dict:
        report = Report()
        level1.check(conn, [Proposal("atom", {**payload, "kind": code}, atom_id)], [], report)
        return {(i.code, i.where.split(":", 1)[-1].strip()): i for i in report.issues if i.severity == "violation"}

    before, after = violations(payload["kind"]), violations(kind)
    return [{"code": i.code, "where": i.where, "message": i.message} for key, i in after.items() if key not in before]


# --- owner override ----------------------------------------------------------------------------------------------

def kind_state(conn: psycopg.Connection, ref: str) -> dict:
    """Card read: current kind and revision, the owner's pin, the kind history and the classification proposals."""
    atom_id = _atom(ref)
    n, _payload, kind, status = _head(conn, atom_id)
    history = [{"action": a, "before": b, "after": k, "revision": r, "agent": who, "reason": why,
                "changeset_id": str(cs) if cs else None, "proposal_id": str(p) if p else None, "at": at.isoformat()}
               for a, b, k, r, who, why, cs, p, at in conn.execute(
                   "SELECT action, before_kind, after_kind, revision, agent, reason, changeset_id, proposal_id, at "
                   "FROM kind_event WHERE atom_id = %s ORDER BY at, id", (atom_id,))]
    return {"ref": _ref(atom_id), "kind": kind, "revision": n, "status": status, "pin": _pin(conn, atom_id),
            "history": history, "proposals": proposals(conn, atom=_ref(atom_id), op="classify")}


def _set_pin(conn, atom_id, kind, n, agent, reason, at) -> bool:
    old = _pin(conn, atom_id)
    if old and old["kind"] == kind:
        return False
    conn.execute("INSERT INTO kind_pin (atom_id, kind, revision, agent, reason, pinned_at) VALUES (%s, %s, %s, %s, %s, "
                 "%s) ON CONFLICT (atom_id) DO UPDATE SET kind = EXCLUDED.kind, revision = EXCLUDED.revision, "
                 "agent = EXCLUDED.agent, reason = EXCLUDED.reason, pinned_at = EXCLUDED.pinned_at",
                 (atom_id, kind, n, agent, reason, at))
    _event(conn, atom_id, "pin", old["kind"] if old else kind, kind, n, agent, at, reason=reason)
    return True


def kind_set(conn: psycopg.Connection, ref: str, kind, *, agent: str, revision: int, reason=None) -> dict:
    """The owner's choice of kind for the revision they read: a new revision with only the kind changed, pinned."""
    agent = _person(agent)
    atom_id = _atom(ref)
    revision = _revision(revision, "revision")
    reason = _text(reason, "reason", required=False)
    kind = _kind_exists(conn, kind)
    records._require_autocommit(conn)
    with conn.transaction():
        n, payload, current, status = _head(conn, atom_id, lock=True)
        if n != revision:
            raise Conflict("stale_revision", f"{_ref(atom_id)} changed: revision {revision} was shown, {n} is current",
                           current=n)
        if status in INACTIVE:
            raise Conflict("atom_inactive", f"{_ref(atom_id)} is {status}: its kind is not changed")
        changeset = None
        if kind != current:
            issues = template_issues(conn, atom_id, payload, kind)
            if issues:
                raise Conflict("template_unmet", f"{_ref(atom_id)} does not satisfy the template of {kind}: it stays "
                                                 f"{current}", kind=current, issues=issues)
            try:
                written = records.commit(conn, [records.Item("atom", {**payload, "kind": kind}, record_id=atom_id)],
                                         agent=agent, reason=reason or f"kind {current} → {kind}")
            except records.RecordError as e:
                raise Conflict("template_unmet", str(e), kind=current, issues=[]) from e
            credits.keep_text(conn, written.revisions[0], n)
            changeset = written.changeset_id
            n = written.revisions[0].n
            at = conn.execute("SELECT created_at FROM changeset WHERE id = %s", (changeset,)).fetchone()[0]
            _event(conn, atom_id, "set", current, kind, n, agent, at, changeset=changeset, reason=reason)
        else:
            records._ensure_agent(conn, agent)
            at = _now()
        _set_pin(conn, atom_id, kind, n, agent, reason, at)
        out = kind_state(conn, _ref(atom_id))
    return {**out, "changeset_id": str(changeset) if changeset else None}


def kind_pin(conn: psycopg.Connection, ref: str, *, agent: str, reason=None) -> dict:
    """Pin the current kind: automatic classification leaves this atom alone until the owner unpins it."""
    agent = _person(agent)
    atom_id = _atom(ref)
    reason = _text(reason, "reason", required=False)
    records._require_autocommit(conn)
    with conn.transaction():
        n, _payload, kind, _status = _head(conn, atom_id, lock=True)
        records._ensure_agent(conn, agent)
        changed = _set_pin(conn, atom_id, kind, n, agent, reason, _now())
        out = kind_state(conn, _ref(atom_id))
    return {**out, "replayed": not changed}


def kind_unpin(conn: psycopg.Connection, ref: str, *, agent: str, reason=None) -> dict:
    agent = _person(agent)
    atom_id = _atom(ref)
    reason = _text(reason, "reason", required=False)
    records._require_autocommit(conn)
    with conn.transaction():
        n, _payload, kind, _status = _head(conn, atom_id, lock=True)
        old = _pin(conn, atom_id)
        if old:
            records._ensure_agent(conn, agent)
            conn.execute("DELETE FROM kind_pin WHERE atom_id = %s", (atom_id,))
            _event(conn, atom_id, "unpin", old["kind"], kind, n, agent, _now(), reason=reason)
        out = kind_state(conn, _ref(atom_id))
    return {**out, "replayed": old is None}


# --- proposals ---------------------------------------------------------------------------------------------------

def _current(conn, atom_id, revision, label) -> tuple[int, dict, str, str]:
    n, payload, kind, status = _head(conn, atom_id)
    if n != revision:
        raise Conflict("stale_revision", f"{label}: {_ref(atom_id)} is at revision {n}, not {revision} — read it "
                                         "again", current=n)
    if status in INACTIVE:
        raise Conflict("atom_inactive", f"{label}: {_ref(atom_id)} is {status}")
    return n, payload, kind, status


def _classify_body(conn, body) -> tuple[dict, list]:
    items = body.get("items") if isinstance(body, dict) else None
    if not isinstance(items, list) or not 1 <= len(items) <= MAX_ITEMS:
        raise Invalid("bad_items", f"items: a list of 1–{MAX_ITEMS} atoms to classify is required")
    out, seen = [], set()
    for i, item in enumerate(items):
        label = f"items[{i}]"
        if not isinstance(item, dict):
            raise Invalid("bad_items", f"{label}: an object with atom, revision, kind and reason is required")
        atom_id = _atom(item.get("atom"), f"{label}.atom")
        if atom_id in seen:
            raise Invalid("duplicate_atom", f"{label}: the same atom twice")
        seen.add(atom_id)
        n, _payload, current, _status = _current(conn, atom_id, _revision(item.get("revision"), f"{label}.revision"),
                                                 label)
        kind = _kind_exists(conn, item.get("kind"))
        if kind == current:
            raise Invalid("same_kind", f"{label}: {_ref(atom_id)} is already {kind}")
        if _pin(conn, atom_id):
            raise Conflict("owner_pinned", f"{label}: the owner pinned the kind of {_ref(atom_id)}")
        out.append({"atom": _ref(atom_id), "revision": n, "before": current, "kind": kind,
                    "reason": _text(item.get("reason"), f"{label}.reason")})
    out.sort(key=lambda x: x["atom"])
    return {"items": out}, [(x["atom"], x["revision"]) for x in out]


def _norm(text: str) -> str:
    # NFC: an exact (decomposed) part and a canonical ancestor with the same words must compare equal
    return " ".join(unicodedata.normalize("NFC", text).split()).casefold()


def _ancestor_texts(conn, payload: dict) -> list[str]:
    """Texts of every atom this revision derives from, transitively (current revisions)."""
    texts, seen, todo = [], set(), list(payload.get("derived_from") or [])
    while todo and len(seen) < MAX_ANCESTORS:
        ref = todo.pop()
        if not isinstance(ref, str) or not ref.startswith("atm:") or ref in seen:
            continue
        seen.add(ref)
        row = conn.execute(f"SELECT payload, id FROM atom_current c WHERE atom_id = %s AND "
                           f"{visibility.record_sql('c.atom_id')}", (ref[4:],)).fetchone()
        if row is None and visibility.current() is not None:
            raise NotFound("no_atom", "an input is unavailable")
        if row:
            texts.append(link_review.revision_text(verbatim.overlay(conn, "atom", row[1], row[0])))
            todo.extend(row[0].get("derived_from") or [])
    return texts


def _machine_child(conn, atom_id) -> bool:
    """The atom is a part made by a split that no person confirmed (a machine split)."""
    return conn.execute("SELECT 1 FROM derived_part p JOIN derived_op o ON o.id = p.op_id WHERE p.atom_id = %s "
                        "AND o.agent NOT LIKE 'person:%%'", (atom_id,)).fetchone() is not None


def _owner_undone(conn, parent) -> bool:
    return conn.execute("SELECT 1 FROM derived_op WHERE parent_atom = %s AND state = 'undone'",
                        (parent,)).fetchone() is not None


def _split_body(conn, body) -> tuple[dict, list]:
    if not isinstance(body, dict):
        raise Invalid("bad_body", "body: an object with parent, revision, parts and reason is required")
    parent = _atom(body.get("parent"), "parent")
    n, payload, _kind, _status = _current(conn, parent, _revision(body.get("revision"), "revision"), "parent")
    reason = _text(body.get("reason"), "reason")
    if _machine_child(conn, parent):
        raise Invalid("recursive_decomposition", f"{_ref(parent)} is itself a machine-made part: parts are not split "
                                                 "again automatically")
    if _owner_undone(conn, parent):
        raise Conflict("owner_undone", f"the owner undid a split of {_ref(parent)}: it is not split again "
                                       "automatically")
    if derived.applied_split(conn, parent, n):          # a tag rename since is not a new text to split
        raise Conflict("already_split", f"revision {n} of {_ref(parent)} is already split")
    try:
        parts = derived._parts(conn, payload, body.get("parts"))
    except derived.DerivedError as e:
        raise _translate(e) from None
    ancestors = {_norm(t) for t in _ancestor_texts(conn, payload)}
    for p in parts:
        p["text"] = catalyst_text(conn, p["text"], p["quote"])
        if _norm(p["text"]) in ancestors:
            raise Invalid("recursive_decomposition", f"parts[{p['position']}] repeats an ancestor of {_ref(parent)}")
    return ({"parent": _ref(parent), "revision": n, "reason": reason,
             "parts": [{k: p[k] for k in ("position", "start", "end", "quote", "text", "kind")} for p in parts]},
            [(_ref(parent), n)])


def _member_sets(conn, ids: list[uuid.UUID], state: str) -> bool:
    """A molecule in this state whose open members are exactly these atoms exists."""
    return conn.execute(
        "SELECT 1 FROM molecule m WHERE m.state = %s AND (SELECT array_agg(atom_id ORDER BY atom_id) "
        "FROM molecule_member mm WHERE mm.molecule_id = m.id AND mm.removed_at IS NULL) = %s::uuid[]",
        (state, sorted(ids))).fetchone() is not None


def _group_checks(conn, ids: list[uuid.UUID]) -> None:
    if _member_sets(conn, ids, "dissolved"):
        raise Conflict("owner_dissolved", "the owner dissolved a group of exactly these atoms")
    if _member_sets(conn, ids, "active"):
        raise Conflict("already_grouped", "a group of exactly these atoms already exists")
    try:
        derived._check_members(conn, ids)
    except derived.DerivedError as e:
        raise _translate(e) from None


def _group_body(conn, body) -> tuple[dict, list]:
    if not isinstance(body, dict):
        raise Invalid("bad_body", "body: an object with name, rationale and members is required")
    name, rationale = _text(body.get("name"), "name"), _text(body.get("rationale"), "rationale")
    members = body.get("members")
    if not isinstance(members, list) or not 2 <= len(members) <= MAX_ITEMS:
        raise Invalid("too_few_members", f"members: 2–{MAX_ITEMS} atoms with their revisions are required")
    pinned = {}
    for i, m in enumerate(members):
        if not isinstance(m, dict):
            raise Invalid("bad_member", f"members[{i}]: an object with atom and revision is required")
        atom_id = _atom(m.get("atom"), f"members[{i}].atom")
        if atom_id in pinned:
            raise Invalid("duplicate_member", "members: the same atom twice")
        pinned[atom_id], *_ = _current(conn, atom_id, _revision(m.get("revision"), f"members[{i}].revision"),
                                       f"members[{i}]")
    ids = sorted(pinned)
    _group_checks(conn, ids)
    inputs = [(_ref(a), pinned[a]) for a in ids]
    return {"name": name, "rationale": rationale, "members": [{"atom": a, "revision": n} for a, n in inputs]}, inputs


def _kind_version(conn, code: str) -> tuple[str | None, str | None]:
    """(origin of the kind concept, active template version) — (None, None) for a code nobody defined."""
    row = conn.execute("SELECT c.origin, a.version FROM concept c LEFT JOIN template_active a ON a.code = c.code "
                       "WHERE c.scheme = 'kind' AND c.code = %s", (code,)).fetchone()
    return (row[0], row[1]) if row else (None, None)


def _clarity_allowed(conn) -> bool:
    # Serialize publication against an owner switching the permission off.
    return conn.execute("SELECT allow_clarity FROM maintenance_state WHERE id = 1 FOR SHARE").fetchone()[0]


TITLE_VARIANTS = 3
TITLE_FORBIDDEN = re.compile(r"[:/\\#^\[\]|\n]")     # titles become Markdown file names on export (amemo.titles)


def _is_title(body) -> bool:
    """A title proposal: op clarify with field label. The keeper proposes, the owner picks a variant or declines."""
    return isinstance(body, dict) and body.get("field") == "label"


def _human_head(conn, atom_id) -> None:
    # a tag rename or a tidied layout (authorship.relabelled_sql) does not make a model's text the person's
    author = conn.execute(f"SELECT coalesce({authorship.text_agent_sql('c.atom_id', 'c.n')}, cs.agent) "
                          "FROM atom_current c JOIN changeset cs ON cs.id = c.changeset_id "
                          "WHERE c.atom_id = %s", (atom_id,)).fetchone()[0]
    if not author.startswith("person:"):
        raise Conflict("not_human_revision", "only a human revision is eligible for a wording edit")


def _title_body(conn, body) -> tuple[dict, list]:
    """A better title for one of the owner's thoughts, by its kind (spec 2026-12-08-amemo-ux-overhaul-design, part 1
    «Заголовок записи», step 2): 1–3 variants for the current title in one language. Nothing changes until the owner
    accepts one (title_accept); a declined title is not proposed again."""
    atom_id = _atom(body.get("atom"))
    n, payload, _kind, _status = _current(conn, atom_id, _revision(body.get("revision"), "revision"), "atom")
    if (payload.get("scope") or {}).get("visibility") == "private":
        raise Denied("private_atom", "private thoughts are excluded from automatic wording edits")
    _human_head(conn, atom_id)
    slot = body.get("lang")
    if slot not in ("en", "ru"):
        raise Invalid("bad_title", "lang must name the existing English or Russian title")
    before = (payload.get("label") or {}).get(slot)
    if not isinstance(before, str) or body.get("before") != before:
        raise Invalid("bad_title", "before must repeat the current title in that language exactly")
    variants = body.get("variants")
    if not isinstance(variants, list) or not 1 <= len(variants) <= TITLE_VARIANTS:
        raise Invalid("bad_title", f"variants: 1–{TITLE_VARIANTS} titles are required")
    clean = []
    for v in variants:
        v = v.strip() if isinstance(v, str) else ""
        if (not v or len(v) > 80 or TITLE_FORBIDDEN.search(v) or private.marked(v) or "\x00" in v
                or v == before.strip() or v in clean):
            raise Invalid("bad_title", "each variant is a distinct new title of up to 80 characters without "
                                       ": / \\ # ^ [ ] | or line breaks")
        clean.append(v)
    reason = private.strip(_text(body.get("reason"), "reason")).strip()
    if not reason:
        raise Invalid("bad_title", "explain the change briefly")
    open_or_declined = conn.execute(
        "SELECT state FROM enrich_proposal WHERE op = 'clarify' AND body->>'field' = 'label' AND atoms @> %s::uuid[] "
        "AND body->>'lang' = %s AND (state = 'pending' OR (state IN ('rejected', 'withdrawn') "
        f"AND {access.counted_sql('pending_reason')} "         # what the pass put aside the owner did not decline
        "AND body->>'before' = %s)) LIMIT 1", ([atom_id], slot, before)).fetchone()
    if open_or_declined:
        raise Conflict("title_pending" if open_or_declined[0] == "pending" else "owner_declined",
                       "a title proposal for this record waits for the owner" if open_or_declined[0] == "pending"
                       else "the owner has declined a new title for this wording")
    return {"atom": _ref(atom_id), "revision": n, "field": "label", "lang": slot, "before": before,
            "variants": clean, "reason": reason}, [(_ref(atom_id), n)]


def _linked(conn, atom_id, text: str, before: str) -> str:
    """The new words of a record with the links that open where it lies (catalyst_text): in a cloud crystal only those
    to its own records."""
    crystal, = conn.execute("SELECT crystal FROM atom WHERE id = %s", (atom_id,)).fetchone()
    return catalyst_text(conn, text, before, crystal=crystal)


def _clarify_body(conn, body) -> tuple[dict, list]:
    if _is_title(body):
        return _title_body(conn, body)
    if not _clarity_allowed(conn):
        raise Denied("clarity_disabled", "automatic wording edits are disabled in this crystal")
    if not isinstance(body, dict):
        raise Invalid("bad_edit", "a wording edit requires an atom, revision, lang, before, after and reason")
    atom_id = _atom(body.get("atom"))
    n, payload, _kind, _status = _current(conn, atom_id, _revision(body.get("revision"), "revision"), "atom")
    if (payload.get("scope") or {}).get("visibility") == "private":
        raise Denied("private_atom", "private thoughts are excluded from automatic wording edits")
    _human_head(conn, atom_id)
    slot = body.get("lang")
    if slot not in ("en", "ru"):
        raise Invalid("bad_edit", "lang must name the existing English or Russian body")
    original = (payload.get("body") or {}).get(slot)
    before, after = body.get("before"), body.get("after")
    if (isinstance(before, str) and isinstance(after, str) and max(len(before), len(after)) <= 240
            and "\x00" not in after and not private.marked(after)):
        after = _linked(conn, atom_id, after, before)
    if (not isinstance(original, str) or not isinstance(before, str) or not isinstance(after, str)
            or not before.strip() or not after.strip() or max(len(before), len(after)) > 240
            or before == after or original.count(before) != 1
            or re.findall(r"\d+", before) != re.findall(r"\d+", after)
            or any(private.marked(t) or "\x00" in t for t in (before, after))):
        raise Invalid("bad_edit", "change one unambiguous passage of up to 240 characters and keep its numbers")
    reason = private.strip(_text(body.get("reason"), "reason")).strip()
    if not reason:
        raise Invalid("bad_edit", "explain the change briefly")
    source_hash = hashlib.sha256(original.encode()).hexdigest()
    previous = conn.execute(
        "SELECT 1 FROM enrich_proposal WHERE op = 'clarify' AND state = 'applied' AND atoms @> %s::uuid[] "
        "AND body->>'lang' = %s AND body->>'source_hash' = %s LIMIT 1", ([atom_id], slot, source_hash)).fetchone()
    if previous:
        raise Conflict("owner_restored", "the owner has returned to this wording after an earlier edit")
    return {"atom": _ref(atom_id), "revision": n, "lang": slot, "before": before, "after": after,
            "reason": reason, "source_hash": source_hash}, [(_ref(atom_id), n)]


_BODIES = {"classify": _classify_body, "split": _split_body, "group": _group_body,
           "clarify": _clarify_body}


def _principal(value, role):
    try:
        return link_review._principal(value, role)
    except EnrichError:
        raise
    except link_review.LinkReviewError as e:
        raise _translate(e) from None


@link_review.bound("linker", _principal)
def propose(conn: psycopg.Connection, *, principal, op, body) -> dict:
    """A linker run proposes one batch pinned to its input revisions. Identical batches are one proposal."""
    run = principal
    if op == "define":
        raise Denied("owner_decides", "only the owner can change the registry")
    if op not in OPS:
        raise Invalid("bad_op", f"op: one of {', '.join(OPS)}")
    records._require_autocommit(conn)
    with conn.transaction():
        _open_run(conn, run)
        normal, inputs = _BODIES[op](conn, body)
        if not access.permits_value(conn, normal):
            raise NotFound("no_atom", "a proposal input is unavailable")
        if conn.execute("SELECT 1 FROM atom a JOIN atom_current c ON c.atom_id = a.id WHERE a.id = ANY(%s::uuid[]) "
                        "AND a.kind = 'document' AND c.payload ? 'bib' LIMIT 1",
                        ([a[4:] for a, _ in inputs],)).fetchone():
            # карточка документа — не вход Каталиста: ни названий, ни тегов, ни вида (литература 5.7)
            raise NotFound("no_atom", "a document card is not an input of a proposal")
        pins = [{"atom": a, "revision": n} for a, n in inputs]
        atoms = [a[4:] for a, _ in inputs]
        closed = conn.execute(f"SELECT one.id FROM unnest(%s::uuid[]) WITH ORDINALITY one(id, i) "
                              f"WHERE NOT {_allowed_sql(op, 'one.id')} ORDER BY one.i LIMIT 1", (atoms,)).fetchone()
        if closed:
            raise Conflict("cloud_record", f"atm:{closed[0]} is a record Catalyst may not change: it is left as it is")
        if op == "classify" and conn.execute(
                f"SELECT count(DISTINCT a.crystal) > 1 AND bool_or(NOT {access.own_sql('a')}) FROM atom a "
                "WHERE a.id = ANY(%s::uuid[])", (atoms,)).fetchone()[0]:
            raise Conflict("mixed_crystals", "the records of a cloud crystal are classified in a batch of their own")
        digest = _digest({"op": op, "body": normal})
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 19))", (digest,))
        seen = conn.execute("SELECT id FROM enrich_proposal WHERE digest = %s", (digest,)).fetchone()
        if seen:
            return {**proposal(conn, seen[0]), "replayed": True}
        proposal_id = uuid7()
        conn.execute("INSERT INTO enrich_proposal (id, op, proposer_run_id, proposer_model, proposer_model_source, "
                     "inputs, atoms, body, digest) VALUES (%s, %s, %s, %s, %s, %s, %s::uuid[], %s, %s)",
                     (proposal_id, op, run.run_id, run.model, run.model_source, Jsonb(pins), atoms,
                      Jsonb(normal), digest))
        return {**proposal(conn, proposal_id), "replayed": False}


def _open_run(conn, run) -> None:
    try:
        link_review._open_run(conn, run)
    except EnrichError:
        raise
    except link_review.LinkReviewError as e:
        raise _translate(e) from None


def visible_proposal() -> str:
    if visibility.current() is None:
        return "TRUE"
    return (f"(p.op <> 'define' AND cardinality(p.atoms)>0 AND {visibility.all_sql('p.atoms')} AND {access.references_sql('p.result')} "
            f"AND {access.references_sql('p.body')} AND "
            f"{runs.delegated_sql('p.proposer_run_id', 'p.atoms')} AND NOT EXISTS "
            "(SELECT 1 FROM jsonb_array_elements(p.inputs) pin LEFT JOIN atom_revision ar "
            "ON 'atm:' || ar.atom_id=pin->>'atom' AND ar.n=(pin->>'revision')::int "
            f"WHERE ar.id IS NULL OR NOT ar.atom_id=ANY(p.atoms) OR NOT {visibility.revision_sql('ar')} "
            f"OR NOT {access.references_sql('ar.payload')}))")


@link_review.bound("reviewer", _principal)
def review(conn: psycopg.Connection, proposal_id, *, principal, verdict, reason) -> dict:
    """A reviewer run stages its verdict. It takes effect only when the runner has sealed both runs."""
    run = principal
    proposal_id = _uuid(proposal_id)
    if verdict not in VERDICTS:
        raise Invalid("bad_verdict", f"verdict: one of {', '.join(VERDICTS)}")
    reason = _text(reason, "reason")
    records._require_autocommit(conn)
    with conn.transaction():
        _open_run(conn, run)
        row = conn.execute(f"SELECT state, proposer_run_id, op, body FROM enrich_proposal p WHERE id = %s AND {visible_proposal()} FOR UPDATE",
                           (proposal_id,)).fetchone()
        if row is None:
            raise NotFound("no_proposal", f"no proposal {proposal_id}")
        if row[2] == "define":
            raise Denied("owner_decides", "only the owner can change the registry")
        if row[2] == "clarify" and _is_title(row[3]):
            raise Denied("owner_decides", "the owner accepts or declines a proposed title")
        if row[1] == run.run_id:
            raise Denied("self_review", "a run does not review its own proposal")
        staged = conn.execute("SELECT id, reviewer_run_id, verdict FROM enrich_review WHERE proposal_id = %s AND "
                              "outcome = 'staged'", (proposal_id,)).fetchone()
        if staged:
            if staged[1] == run.run_id and staged[2] == verdict:
                return {"id": str(staged[0]), "proposal_id": str(proposal_id), "verdict": verdict,
                        "outcome": "staged", "replayed": True}
            raise Conflict("already_staged", "another verdict on this proposal waits for its runs to be sealed")
        if row[0] != "pending":
            raise Conflict("proposal_closed", f"the proposal is {row[0]}")
        if not access.permits_value(conn, reason):
            raise NotFound("no_atom", "a review input is unavailable")
        review_id = uuid7()
        conn.execute("INSERT INTO enrich_review (id, proposal_id, reviewer_run_id, reviewer_model, "
                     "reviewer_model_source, verdict, reason) VALUES (%s, %s, %s, %s, %s, %s, %s)",
                     (review_id, proposal_id, run.run_id, run.model, run.model_source, verdict, reason))
    return {"id": str(review_id), "proposal_id": str(proposal_id), "verdict": verdict, "outcome": "staged",
            "replayed": False}


def _queued(conn, run_id, limit: int) -> list:
    return [r[0] for r in conn.execute(
        f"SELECT p.id FROM enrich_proposal p WHERE p.state = 'pending' AND p.proposer_run_id <> %s "
        f"AND p.op <> 'define' AND {visible_proposal()} AND {writable_sql()} "
        "AND NOT (p.op = 'clarify' AND p.body->>'field' IS NOT DISTINCT FROM 'label') AND NOT EXISTS "
        "(SELECT 1 FROM enrich_review r WHERE r.proposal_id = p.id AND r.outcome = 'staged') "
        "ORDER BY p.created_at, p.id LIMIT %s", (run_id, limit))]


@link_review.bound("reviewer", _principal)
def queue(conn: psycopg.Connection, *, principal, limit=None) -> list[dict]:
    """Pending proposals a reviewer run may judge (no staged verdict, not its own), with the pinned texts to read."""
    run = principal
    limit = limit if isinstance(limit, int) and not isinstance(limit, bool) and 1 <= limit <= 100 else 20
    out = []
    for proposal_id in _queued(conn, run.run_id, limit):
        view = proposal(conn, proposal_id)
        view["texts"] = {}
        for item in (i for i in view["inputs"] if "atom" in i):
            row = conn.execute("SELECT payload, id FROM atom_revision WHERE atom_id = %s AND n = %s",
                               (item["atom"][4:], item["revision"])).fetchone()
            view["texts"][item["atom"]] = (link_review.revision_text(verbatim.overlay(conn, "atom", row[1], row[0]))
                                           if row else None)
        out.append(view)
    return out


def withdraw(conn: psycopg.Connection, proposal_id, *, agent: str, reason=None) -> dict:
    """The owner closes a pending proposal; a staged verdict on it is voided."""
    agent = _person(agent)
    proposal_id = _uuid(proposal_id)
    reason = _text(reason, "reason", required=False)
    records._require_autocommit(conn)
    with conn.transaction():
        row = conn.execute(f"SELECT state, pending_reason FROM enrich_proposal p WHERE id = %s AND {visible_proposal()} FOR UPDATE",
                           (proposal_id,)).fetchone()
        if row is None:
            raise NotFound("no_proposal", f"no proposal {proposal_id}")
        if row[0] == "withdrawn" and row[1] == "owner_withdrawn":
            return {**proposal(conn, proposal_id), "replayed": True}
        if row[0] != "pending":
            raise Conflict("proposal_closed", f"the proposal is {row[0]}")
        conn.execute("UPDATE enrich_review SET outcome = 'void', void_reason = 'owner_withdrawn', finalized_at = now() "
                     "WHERE proposal_id = %s AND outcome = 'staged'", (proposal_id,))
        conn.execute("UPDATE enrich_proposal SET state = 'withdrawn', pending_reason = 'owner_withdrawn', "
                     "decided_at = now(), result = %s WHERE id = %s",
                     (Jsonb({"by": agent, "reason": reason}), proposal_id))
        return {**proposal(conn, proposal_id), "replayed": False}


def withdraw_unwritable(conn: psycopg.Connection) -> int:
    """Close the waiting batches Catalyst may not write (writable_sql), offered titles too: state withdrawn, reason
    cloud_record. The runner calls it beside link_review.withdraw_unwritable."""
    with conn.transaction():
        ids = [row[0] for row in conn.execute(
            "UPDATE enrich_proposal p SET state = 'withdrawn', pending_reason = 'cloud_record', decided_at = now() "
            f"WHERE state = 'pending' AND op <> 'define' AND NOT {writable_sql()} AND {visible_proposal()} "
            "RETURNING p.id").fetchall()]
        conn.execute("UPDATE enrich_review SET outcome = 'void', void_reason = 'cloud_record', finalized_at = now() "
                     "WHERE outcome = 'staged' AND proposal_id = ANY(%s::uuid[])", ([str(i) for i in ids],))
    return len(ids)


def _open_title(conn, proposal_id) -> dict:
    with conn.cursor(row_factory=dict_row) as cur:
        p = cur.execute(f"SELECT * FROM enrich_proposal p WHERE id = %s AND {visible_proposal()} FOR UPDATE", (proposal_id,)).fetchone()
    if p is None:
        raise NotFound("no_proposal", f"no proposal {proposal_id}")
    if p["op"] != "clarify" or not _is_title(p["body"]):
        raise Invalid("not_title", "only a proposed title is accepted or declined by the owner here")
    return p


def _close(conn, proposal_id, state, reason, result) -> None:
    conn.execute("UPDATE enrich_proposal SET state = %s, pending_reason = %s, decided_at = now(), result = %s "
                 "WHERE id = %s", (state, reason, Jsonb(result), proposal_id))


def title_accept(conn: psycopg.Connection, proposal_id, *, agent: str, choice, reason=None, title=None) -> dict:
    """The owner accepts one variant of a proposed title: a new revision of the record with only the title changed
    (and the summary when it repeated the old title). The owner writes any revised wording. A record changed since the
    proposal closes it as stale. In a cloud crystal it is the owner's edit there: it needs a connection."""
    agent = _person(agent)
    proposal_id = _uuid(proposal_id)
    reason = _text(reason, "reason", required=False)
    records._require_autocommit(conn)
    with conn.transaction():
        p = _open_title(conn, proposal_id)
        body = p["body"]
        if not isinstance(choice, int) or isinstance(choice, bool) or not 0 <= choice < len(body["variants"]):
            raise Invalid("bad_choice", f"choice: the index of one of {len(body['variants'])} variants")
        if _digest({"op": "clarify", "body": body}) != p["digest"]:
            raise Conflict("stale_revision", "the stored title proposal no longer matches its fingerprint")
        proposed_title = body["variants"][choice]
        if title is None:
            title = proposed_title
        elif (not isinstance(title, str) or not title.strip() or len(title) > 80 or TITLE_FORBIDDEN.search(title)
              or "\x00" in title or private.marked(title)):
            raise Invalid("bad_title", "title: a nonempty title of up to 80 characters without reserved characters")
        if p["state"] == "applied" and (p["result"] or {}).get("choice") == choice and p["result"]["label"] == title:
            return {**proposal(conn, proposal_id), "replayed": True}
        if p["state"] != "pending":
            raise Conflict("proposal_closed", f"the proposal is {p['state']}")
        atom_id = uuid.UUID(body["atom"][4:])
        remote, slot = _cloud(conn, [atom_id]), body["lang"]
        there = None if remote is None else _arrived(
            conn, p, remote, "person:", "", lambda _was, now: (now.get("label") or {}).get(slot) == title)
        n, payload, _kind, status = _head(conn, atom_id, lock=remote is None)
        if there is not None:                          # the press before this one was heard, its answer was lost
            _close(conn, proposal_id, "applied", None,
                   {"atom": body["atom"], **there[0], "choice": choice, "label": title, "by": agent})
            out = proposal(conn, proposal_id)
        elif n != body["revision"] or status in INACTIVE or (payload.get("label") or {}).get(slot) != body["before"]:
            _close(conn, proposal_id, "stale", "stale_revision", {"by": agent})
            out = proposal(conn, proposal_id)
        else:
            summary = payload.get("summary_plain") or {}
            new = {**payload, "label": {**payload["label"], slot: title}}
            if summary.get(slot) == body["before"]:
                new["summary_plain"] = {**summary, slot: title}
            reason = reason or "title proposed by Catalyst"
            if remote is not None:
                done = _sent(conn, _submit(conn, [(atom_id, n, new)], agent=agent, reason=reason))
                result = {"atom": body["atom"], **done[0]}
            else:
                written = records.commit(conn, [records.Item("atom", new, record_id=atom_id)], agent=agent,
                                         reason=reason,
                                         check_report={"clarify": {"proposal": str(proposal_id), "field": "label"}})
                if written.revisions[0].created and title == proposed_title:
                    credits.from_run(conn, written.revisions[0].revision_id, p["proposer_run_id"])
                result = {"atom": body["atom"], "revision": written.revisions[0].n,
                          "changeset_id": str(written.changeset_id)}
            _close(conn, proposal_id, "applied", None, {**result, "choice": choice, "label": title, "by": agent})
            out = proposal(conn, proposal_id)
    if out["state"] == "stale":
        raise Conflict("stale_revision", f"{body['atom']} changed after the title was proposed")
    return {**out, "replayed": False}


def title_reject(conn: psycopg.Connection, proposal_id, *, agent: str, reason=None) -> dict:
    """The owner declines a proposed title: the record keeps its title and the same title is not proposed again."""
    agent = _person(agent)
    proposal_id = _uuid(proposal_id)
    reason = _text(reason, "reason", required=False)
    records._require_autocommit(conn)
    with conn.transaction():
        p = _open_title(conn, proposal_id)
        if p["state"] == "rejected" and p["pending_reason"] == "owner_rejected":
            return {**proposal(conn, proposal_id), "replayed": True}
        if p["state"] != "pending":
            raise Conflict("proposal_closed", f"the proposal is {p['state']}")
        records._ensure_agent(conn, agent)
        _close(conn, proposal_id, "rejected", "owner_rejected", {"by": agent, "reason": reason})
        return {**proposal(conn, proposal_id), "replayed": False}


def _uuid(value) -> uuid.UUID:
    try:
        return value if isinstance(value, uuid.UUID) else uuid.UUID(str(value))
    except ValueError:
        raise Invalid("bad_id", f"{value!r} is not a proposal id") from None


# --- reads ---------------------------------------------------------------------------------------------------

def _review_view(row: dict, p: dict) -> dict:
    return {"id": str(row["id"]), "verdict": row["verdict"], "reason": row["reason"], "outcome": row["outcome"],
            "void_reason": row["void_reason"], "reviewer_run_id": str(row["reviewer_run_id"]),
            "reviewer_model": row["reviewer_model"], "reviewer_model_source": row["reviewer_model_source"],
            "proposer_model": p["proposer_model"], "proposer_model_source": p["proposer_model_source"],
            "created_at": row["created_at"].isoformat(),
            "finalized_at": row["finalized_at"].isoformat() if row["finalized_at"] else None}


def proposal(conn: psycopg.Connection, proposal_id) -> dict:
    proposal_id = _uuid(proposal_id)
    with conn.cursor(row_factory=dict_row) as cur:
        p = cur.execute(f"SELECT * FROM enrich_proposal p WHERE id = %s AND {visible_proposal()}", (proposal_id,)).fetchone()
        if p is None:
            raise NotFound("no_proposal", f"no proposal {proposal_id}")
        reviews = cur.execute("SELECT r.* FROM enrich_review r JOIN enrich_proposal p ON p.id=r.proposal_id "
                              f"WHERE p.id=%s AND {runs.delegated_sql('r.reviewer_run_id', 'p.atoms')} "
                              f"AND {access.references_sql('r.reason')} ORDER BY r.created_at, r.id",
                              (proposal_id,)).fetchall()
    out = {"id": str(p["id"]), "op": p["op"], "state": p["state"], "pending_reason": p["pending_reason"],
           "inputs": p["inputs"], "body": p["body"], "result": p["result"],
           "proposer_run_id": str(p["proposer_run_id"]), "proposer_model": p["proposer_model"],
           "proposer_model_source": p["proposer_model_source"], "created_at": p["created_at"].isoformat(),
           "decided_at": p["decided_at"].isoformat() if p["decided_at"] else None,
           "reviews": [_review_view(r, p) for r in reviews]}
    out["review"] = out["reviews"][-1] if out["reviews"] else None
    if p["op"] == "split":
        body = p["body"]
        row = conn.execute("SELECT payload, id FROM atom_revision WHERE atom_id = %s AND n = %s",
                           (body["parent"][4:], body["revision"])).fetchone()
        # the text the stored spans index: exact for new proposals, canonical for ones made before exact reads
        payload = (derived.matching_payload(conn, uuid.UUID(body["parent"][4:]), body["revision"], body["parts"])
                   or (verbatim.overlay(conn, "atom", row[1], row[0]) if row else {}))
        out["preview"] = {"parent_text": link_review.revision_text(payload) if payload else None,
                          "qualifiers": payload.get("qualifiers") or [],
                          "conditions": {k: payload[k] for k in ("scope", "valid_from", "valid_to")
                                         if payload.get(k) not in (None, [], {})}}
    return out


def proposals(conn: psycopg.Connection, *, atom=None, state=None, op=None, limit=None) -> list[dict]:
    """Owner read (review and history UI): proposals touching an atom, newest first."""
    where, params = [visible_proposal()], []
    if atom is not None:
        where.append("%s::uuid = ANY(atoms)")
        params.append(_atom(atom, "atom"))
    if state is not None:
        if state not in ("pending", "applied", "rejected", "stale", "withdrawn"):
            raise Invalid("bad_state", f"state {state!r} is unknown")
        where.append("state = %s")
        params.append(state)
    if op is not None:
        if op not in OPS:
            raise Invalid("bad_op", f"op: one of {', '.join(OPS)}")
        where.append("op = %s")
        params.append(op)
    limit = limit if isinstance(limit, int) and not isinstance(limit, bool) and 1 <= limit <= 200 else 50
    sql = "SELECT id FROM enrich_proposal p" + (" WHERE " + " AND ".join(where) if where else "") + \
          " ORDER BY created_at DESC, id DESC LIMIT %s"
    return [proposal(conn, r[0]) for r in conn.execute(sql, (*params, limit))]


# --- sealing and applying ----------------------------------------------------------------------------------------

def _ready(conn, run):
    return conn.execute(
        "SELECT r.id, p.proposer_run_id, r.reviewer_run_id, p.atoms "
        "FROM enrich_review r JOIN enrich_proposal p ON p.id = r.proposal_id "
        "JOIN link_run rr ON rr.run_id = r.reviewer_run_id JOIN link_run pr ON pr.run_id = p.proposer_run_id "
        "WHERE r.outcome = 'staged' AND p.op <> 'define' "
        "AND (%s::uuid IS NULL OR %s IN (p.proposer_run_id, r.reviewer_run_id)) "
        f"AND {visible_proposal()} ORDER BY r.created_at, r.id", (run, run)).fetchall()


def apply_ready(conn: psycopg.Connection, *, read_run=None, run=None) -> dict:
    """Apply or close every staged verdict whose two runs are sealed; each in its own transaction under row locks,
    so a repeated or concurrent call applies a batch once. read_run is link_review's: the runner's own record of
    each finished run (runner_evidence) unless the caller is itself the trusted runner."""
    read_run = read_run or link_review.runner_evidence
    records._require_autocommit(conn)
    counts = {"applied": 0, "rejected": 0, "deferred": 0, "stale": 0, "withdrawn": 0, "waiting": {}}
    for row in _ready(conn, run):
        result = runs.apply_review(conn, row, _apply, read_run, _put_aside)
        if result is None:
            continue
        if result.startswith("waiting:"):
            counts["waiting"][result[8:]] = counts["waiting"].get(result[8:], 0) + 1
        elif result.startswith("void:"):
            counts["withdrawn"] += 1
        else:
            counts[result] += 1
    return counts


def complete_run(conn: psycopg.Connection, evidence, *, read_run=None) -> dict:
    """The shared sealing path: link_review seals the run (link_run) and applies link verdicts, then the enrichment
    verdicts that the same sealed runs make ready are applied. The runner calls this through STORE."""
    read_run = read_run or link_review.runner_evidence
    out = link_review.complete_run(conn, evidence, read_run=read_run)
    out["enrichment"] = apply_ready(conn, read_run=read_run, run=evidence.run_id)
    return out


def reviewable(conn: psycopg.Connection) -> bool:
    """Is there a link or an enrichment proposal for a reviewer run to judge? Without one it is not started."""
    from . import link_review_claims
    return bool(_queued(conn, uuid.UUID(int=0), 1)) or link_review_claims.waiting(conn)


class _Store:
    """The link store with the enrichment step added to complete_run and to the question whether there is anything to
    review; every other attribute is link_review's."""
    complete_run = staticmethod(complete_run)
    reviewable = staticmethod(reviewable)

    def __getattr__(self, name):
        return getattr(link_review, name)


STORE = _Store()


def _put_aside(conn, review_id, reason: str) -> None:
    """Close a staged verdict that cannot be written, and its batch: no pass takes it again (runs.apply_review)."""
    pid = conn.execute("UPDATE enrich_review SET outcome = 'void', void_reason = %s, finalized_at = now() "
                       "WHERE id = %s RETURNING proposal_id", (reason, review_id)).fetchone()[0]
    conn.execute("UPDATE enrich_proposal SET state = 'withdrawn', pending_reason = %s, decided_at = now() "
                 "WHERE id = %s AND state = 'pending'", (reason, pid))


def _apply(conn, review_id, read_run) -> str | None:
    with conn.cursor(row_factory=dict_row) as cur:
        inputs = cur.execute("SELECT p.id, p.op, p.atoms FROM enrich_review r "
                             "JOIN enrich_proposal p ON p.id=r.proposal_id "
                             f"WHERE r.id=%s AND p.op<>'define' AND {visible_proposal()}", (review_id,)).fetchone()
        if inputs is None:
            return None
        pid = inputs["id"]
        if inputs["op"] not in _THERE or _cloud(conn, inputs["atoms"]) is None:
            link_review._lock_atoms(conn, *inputs["atoms"])
        p = cur.execute(f"SELECT * FROM enrich_proposal p WHERE id=%s AND op <> 'define' AND {visible_proposal()} "
                        "FOR UPDATE", (pid,)).fetchone()
        if p is None:
            return None
        r = cur.execute(f"SELECT * FROM enrich_review r WHERE id=%s AND {access.references_sql('r.reason')} FOR UPDATE",
                        (review_id,)).fetchone()
    if r is None or r["outcome"] != "staged":
        return None
    proposer = link_review._sealed(conn, p["proposer_run_id"])
    reviewer = link_review._sealed(conn, r["reviewer_run_id"])
    conn.execute("UPDATE enrich_proposal SET proposer_model = %s, proposer_model_source = %s WHERE id = %s",
                 (proposer["model"], proposer["model_source"], p["id"]))
    conn.execute("UPDATE enrich_review SET reviewer_model = %s, reviewer_model_source = %s WHERE id = %s",
                 (reviewer["model"], reviewer["model_source"], review_id))

    def finish(outcome, state, reason, *, void_reason=None, result=None) -> None:
        conn.execute("UPDATE enrich_review SET outcome = %s, void_reason = %s, finalized_at = now() WHERE id = %s",
                     (outcome, void_reason, review_id))
        conn.execute("UPDATE enrich_proposal SET state = %s, pending_reason = %s, result = coalesce(%s, result), "
                     "decided_at = CASE WHEN %s = 'pending' THEN NULL ELSE now() END WHERE id = %s",
                     (state, reason, Jsonb(result) if result is not None else None, state, p["id"]))

    if p["state"] != "pending":
        finish("void", p["state"], p["pending_reason"], void_reason="proposal_closed")
        return None
    if r["verdict"] == "defer":
        finish("deferred", "pending", "deferred")
        return "deferred"
    waiting, independent = link_review.gate(conn, read_run(conn, p["proposer_run_id"]),
                                            read_run(conn, r["reviewer_run_id"]))
    if waiting:
        finish("void", "pending", waiting, void_reason=waiting)
        return "waiting:" + waiting
    conn.execute("UPDATE enrich_review SET independent = %s WHERE id = %s", (independent, review_id))
    if r["verdict"] == "reject":
        finish("rejected", "rejected", "reviewer_rejected")
        return "rejected"
    context = {"proposal": str(p["id"]), "proposer_run": str(p["proposer_run_id"]),
               "reviewer_run": str(r["reviewer_run_id"])}
    try:
        with conn.transaction():                       # a failure inside rolls back every partial write of the batch
            result = _APPLY[p["op"]](conn, p, context)
    except _Waits as waits:
        return f"waiting:{waits}"
    except _Closed as closed:
        finish("void", closed.state, closed.reason, void_reason=closed.reason, result=closed.result)
        return closed.state
    except (link_review.LinkReviewError, derived.DerivedError, records.RecordError) as e:
        # a check refuses now what it allowed when the batch was offered: closed, not tried at every pass
        finish("void", "rejected", "not_written", void_reason="not_written", result={"message": str(e)})
        return "rejected"
    finish("applied", "applied", None, result=result)
    return "applied"


# --- the texts of a cloud crystal ---

_THERE = ("classify", "clarify")              # what writes texts, in a cloud crystal on its server


def _cloud(conn, atoms):
    """The connection of the cloud crystal these records lie in, None for the own ones: propose lets no batch mix
    them."""
    from . import sync
    row = conn.execute("SELECT crystal FROM atom WHERE id = ANY(%s::uuid[]) LIMIT 1",
                       ([str(a) for a in atoms],)).fetchone()
    return sync.by_crystal(conn, row[0]) if row else None


def _fresh(conn, remote) -> None:
    """The copy catches up before an edit goes out: else the server would keep it as a second version of a text that
    has moved on."""
    from . import api
    api._catch_up(conn, remote, None)


def _submit(conn, texts: list[tuple[uuid.UUID, int, dict]], *, agent: str, reason: str,
            key: str | None = None) -> dict:
    """New texts [(record, its revision, payload)] on the road of any edit of a cloud record: its server checks and
    writes them, and the copy catches up. No atom is locked meanwhile: an exchange may be writing it."""
    from . import api
    return api.submit(conn, None, None, agent=agent, reason=reason, client_key=key, proposals=[
        {"target": "atom", "record_id": str(record), "base_revision": n, "payload": payload}
        for record, n, payload in texts])


def _sent(conn, answer: dict) -> list[dict]:
    """What the server made of the texts, in their order: the revision (by its number here), its package, and waits —
    a person of that crystal checked the text before and decides about this edit."""
    numbers = {str(i): n for i, n in conn.execute(
        "SELECT id, n FROM atom_revision WHERE id = ANY(%s::uuid[])", ([r["revision_id"] for r in answer["records"]],))}
    return [{"revision": numbers.get(r["revision_id"]), "changeset_id": answer["changeset_id"],
             **({"waits": True} if r["review_state"] == "pending" else {})} for r in answer["records"]]


def _send(conn, p, texts: list[tuple[uuid.UUID, int, dict]], *, reason: str) -> list[dict]:
    """The texts of a verified batch, as Catalyst of this member (identity.on_server)."""
    from . import api, sync
    from .service import problems
    if conn.execute("SELECT count(*) FROM sync_known WHERE ref = ANY(%s::uuid[])",
                    ([str(t[0]) for t in texts],)).fetchone()[0] < len(texts):
        raise _Waits("not_sent")                       # the record itself has not left yet
    try:
        return _sent(conn, _submit(conn, texts, agent=PUBLISHER, reason=reason, key=f"catalyst:{p['id']}"))
    except sync.SyncError as e:
        if e.state == "offline" or e.code == "first_read_running":
            raise _Waits(e.code) from None
        raise _Closed("rejected", "not_written", {"message": str(e)}) from None
    except (api.BadRequest, problems.Problem) as e:    # refused before it left: a link of the text opens nothing there
        raise _Closed("rejected", "not_written", {"message": str(e)}) from None


def _arrived(conn, p, remote, agent: str, reason: str, same=None) -> list[dict] | None:
    """What this batch has written on the server already, when only the answer was lost, in the form of _sent; None —
    nothing. The copy catches up first, then every record is asked for a version after the pinned one by this member
    under the name agent (its beginning) with the reason of the batch (its beginning too). same(pinned text, that
    version) tells the batch where the reason is not its own. Asked before anything else: the text may have moved on
    since, and what is done is done."""
    _fresh(conn, remote)
    out = []
    for pin in p["inputs"]:
        rows = conn.execute(
            "SELECT was.id, was.payload, r.id, r.payload, r.n, r.changeset_id, r.review_state FROM atom_revision was "
            "JOIN atom a ON a.id = was.atom_id JOIN remote m ON m.crystal = a.crystal "
            "JOIN atom_revision r ON r.atom_id = was.atom_id AND r.n > was.n "
            "JOIN changeset c ON c.id = r.changeset_id AND c.person = m.member "
            "WHERE was.atom_id = %s AND was.n = %s AND starts_with(c.agent, %s) AND starts_with(c.reason, %s) "
            "ORDER BY r.n", (pin["atom"][4:], pin["revision"], agent, reason)).fetchall()
        found = next((row for row in rows if same is None or same(
            verbatim.overlay(conn, "atom", row[0], row[1]), verbatim.overlay(conn, "atom", row[2], row[3]))), None)
        if found is None:
            return None
        *_, n, changeset, state = found
        # a person decides about it, or has decided meanwhile
        out.append({"revision": n, "changeset_id": str(changeset), **({"waits": True} if state != "none" else {})})
    return out


def _lock_inputs(conn, p, remote=None) -> dict[uuid.UUID, tuple]:
    """Lock every input atom (in id order) and check it is still at its pinned revision and active. Records of a cloud
    crystal are read from a copy that has just caught up (_arrived), without a lock (_submit); whether Catalyst may
    change them is asked once more, for a batch of an older version did not ask."""
    if remote is not None:
        rights.require(conn, [remote.crystal])
        if conn.execute("SELECT 1 FROM unnest(%s::uuid[]) one(id) "
                        f"WHERE NOT {access.text_record_sql('one.id')} LIMIT 1", (p["atoms"],)).fetchone():
            raise _Closed("withdrawn", "cloud_record")
    heads = {}
    for item in sorted(p["inputs"], key=lambda x: x["atom"]):
        atom_id = uuid.UUID(item["atom"][4:])
        try:
            heads[atom_id] = _head(conn, atom_id, lock=remote is None)
        except NotFound:
            raise _Closed("stale", "stale_revision") from None
        n, _payload, _kind, status = heads[atom_id]
        if n != item["revision"] or status in INACTIVE:
            raise _Closed("stale", "stale_revision")
    return heads


def _apply_clarify(conn, p, context) -> dict:
    if _is_title(p["body"]):
        raise _Closed("pending", "owner_decides")       # never staged (review refuses it); the owner decides
    body = p["body"]
    atom_id, slot = uuid.UUID(body["atom"][4:]), body["lang"]

    def words(was: dict) -> str:
        text = was["body"][slot]
        return _linked(conn, atom_id, text.replace(body["before"], body["after"], 1), text)

    def read(text: str) -> str:
        """As the server may give it back: with the layout tidied, and a link under the id its record has there."""
        return textform.link_words(textform.tidy(text))

    def same(was: dict, now: dict) -> bool:
        return read(words(was)) == read((now.get("body") or {}).get(slot) or "")

    remote = _cloud(conn, [atom_id])
    if remote is not None:
        done = _arrived(conn, p, remote, authorship.KEEPER_THERE, body["reason"], same)
        if done is not None:
            return {"atom": body["atom"], **done[0]}
    if not _clarity_allowed(conn):
        raise _Closed("withdrawn", "clarity_disabled")
    n, payload, _, status = _lock_inputs(conn, p, remote)[atom_id]
    payload = {**payload, "body": {**payload["body"], slot: words(payload)}}
    if remote is not None:
        return {"atom": body["atom"], **_send(conn, p, [(atom_id, n, payload)], reason=body["reason"])[0]}
    model = conn.execute("SELECT model FROM link_run WHERE run_id = %s", (p["proposer_run_id"],)).fetchone()[0]
    written = records.commit(conn, [records.Item("atom", payload, record_id=atom_id)],
                             agent=f"model:{model}", reason=body["reason"], check_report={"clarify": context})
    if written.revisions[0].created:
        credits.from_run(conn, written.revisions[0].revision_id, p["proposer_run_id"])
    if status == "verified":        # a person confirmed the words that stood before; these were read by a model only
        at = conn.execute("SELECT created_at FROM changeset WHERE id = %s", (written.changeset_id,)).fetchone()[0]
        records.set_status_locked(conn, "atom", atom_id, "auto_verified", agent=f"model:{model}", reason="clarify",
                                  at=at, pending_body=True)
    return {"atom": body["atom"], "revision": written.revisions[0].n, "changeset_id": str(written.changeset_id)}


def _apply_classify(conn, p, context) -> dict:
    remote = _cloud(conn, p["atoms"])
    items = p["body"]["items"]
    why = f"classification {context['proposal']} (runs {context['proposer_run']} → {context['reviewer_run']})"

    def there(done: list[dict]) -> dict:               # its history of kinds is the history of the record there
        return {"changeset_id": done[0]["changeset_id"], "items": [
            {"atom": i["atom"], "before": i["before"], "kind": i["kind"],
             **{k: v for k, v in d.items() if k != "changeset_id"}} for i, d in zip(items, done)]}

    if remote is not None:                             # the reason names the batch, whichever run reviewed it
        done = _arrived(conn, p, remote, authorship.KEEPER_THERE, f"classification {context['proposal']} ")
        if done is not None:
            return there(done)
    heads = _lock_inputs(conn, p, remote)
    for item in items:
        if _pin(conn, uuid.UUID(item["atom"][4:])):
            raise _Closed("withdrawn", "owner_pinned")
    issues = {}
    for item in items:
        atom_id = uuid.UUID(item["atom"][4:])
        found = template_issues(conn, atom_id, heads[atom_id][1], item["kind"])
        if found:
            issues[item["atom"]] = found
    if issues:
        raise _Closed("rejected", "template_unmet", {"issues": issues})
    texts = [(a := uuid.UUID(i["atom"][4:]), heads[a][0], {**heads[a][1], "kind": i["kind"]}) for i in items]
    if remote is not None:
        return there(_send(conn, p, texts, reason=why))
    try:
        written = records.commit(conn, [records.Item("atom", payload, record_id=a) for a, _n, payload in texts],
                                 agent=PUBLISHER, reason=why)
    except records.RecordError as e:
        raise _Closed("rejected", "template_unmet", {"issues": {"batch": [{"code": "record", "message": str(e)}]}})
    at = conn.execute("SELECT created_at FROM changeset WHERE id = %s", (written.changeset_id,)).fetchone()[0]
    out = []
    for item, rev in zip(items, written.revisions):
        atom_id = uuid.UUID(item["atom"][4:])
        credits.keep_text(conn, rev, heads[atom_id][0])
        before = heads[atom_id][2]
        _event(conn, atom_id, "auto", before, item["kind"], rev.n, PUBLISHER, at, changeset=written.changeset_id,
               proposal=p["id"], reason=item["reason"])
        out.append({"atom": item["atom"], "revision": rev.n, "before": before, "kind": item["kind"]})
    return {"changeset_id": str(written.changeset_id), "items": out}


def _apply_split(conn, p, context) -> dict:
    heads = _lock_inputs(conn, p)
    body = p["body"]
    parent = uuid.UUID(body["parent"][4:])
    n, payload, _kind, _status = heads[parent]
    # stored spans index the exact text, or the canonical one when they were recorded before exact reads
    payload = derived.matching_payload(conn, parent, n, body["parts"]) or payload
    if _owner_undone(conn, parent):
        raise _Closed("withdrawn", "owner_undone")
    if derived.applied_split(conn, parent, n):          # also a split of the text under a tag rename
        raise _Closed("withdrawn", "already_split")
    try:
        checked = derived._parts(conn, payload, [{"start": x["start"], "end": x["end"], "text": x["text"],
                                                  "kind": x["kind"]} for x in body["parts"]])
    except derived.DerivedError as e:
        raise _Closed("rejected", e.code) from None
    slot = derived._slot(payload)
    for part in checked:
        part["text"] = catalyst_text(conn, part["text"], part["quote"])
    why = f"split {context['proposal']} of {body['parent']} revision {n} (runs {context['proposer_run']} → " \
          f"{context['reviewer_run']})"
    if visibility.current_atoms() is not None:
        raise _Closed("withdrawn", "selection_excludes_new_atoms")
    crystal = conn.execute("SELECT crystal FROM atom WHERE id=%s", (parent,)).fetchone()[0]
    try:
        written = records.commit(conn, [records.Item("atom", derived._child_payload(body["parent"], payload, x, slot))
                                        for x in checked], agent=PUBLISHER, reason=why, crystal=crystal)
    except records.RecordError as e:
        raise _Closed("rejected", "child_rejected", {"message": str(e)}) from None
    at = conn.execute("SELECT created_at FROM changeset WHERE id = %s", (written.changeset_id,)).fetchone()[0]
    op_id = uuid7()
    digest = derived._digest({"parent": str(parent), "revision": n, "agent": PUBLISHER,
                              "parts": [{k: x[k] for k in ("start", "end", "text", "kind")} for x in checked]})
    conn.execute("INSERT INTO derived_op (id, parent_atom, parent_revision, agent, reason, client_key, digest, "
                 "changeset_id, created_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)",
                 (op_id, parent, n, PUBLISHER, body["reason"], f"enrich:{p['id']}", digest, written.changeset_id, at))
    for x, rev in zip(checked, written.revisions):
        conn.execute("INSERT INTO derived_part (op_id, position, atom_id, span_start, span_end, quote) "
                     "VALUES (%s, %s, %s, %s, %s, %s)", (op_id, x["position"], rev.record_id, x["start"], x["end"],
                                                         x["quote"]))
    return {"op_id": str(op_id), "changeset_id": str(written.changeset_id),
            "children": [_ref(rev.record_id) for rev in written.revisions]}


def _apply_group(conn, p, context) -> dict:
    _lock_inputs(conn, p)
    body = p["body"]
    ids = sorted(uuid.UUID(m["atom"][4:]) for m in body["members"])
    try:
        _group_checks(conn, ids)
    except Conflict as e:
        state = "withdrawn" if e.code in ("owner_dissolved", "already_grouped") else "stale"
        raise _Closed(state, e.code) from None
    cs, at = derived._new_changeset(conn, PUBLISHER, f"molecule «{body['name']}»: create from proposal "
                                                     f"{context['proposal']}")
    molecule_id = uuid7()
    digest = derived._digest({"agent": PUBLISHER, "name": body["name"], "rationale": body["rationale"],
                              "members": [str(a) for a in ids]})
    conn.execute("INSERT INTO molecule (id, name, rationale, agent, client_key, digest, created_at) "
                 "VALUES (%s, %s, %s, %s, %s, %s, %s)",
                 (molecule_id, body["name"], body["rationale"], PUBLISHER, f"enrich:{p['id']}", digest, at))
    for atom_id in ids:
        conn.execute("INSERT INTO molecule_member (molecule_id, atom_id, added_by, added_at) VALUES (%s, %s, %s, %s)",
                     (molecule_id, atom_id, cs, at))
    derived._event(conn, molecule_id, 1, "create", {"name": body["name"], "rationale": body["rationale"],
                                                    "members": [_ref(a) for a in ids], **context}, PUBLISHER, cs, at)
    return {"molecule_id": str(molecule_id), "changeset_id": str(cs)}


def _violations(conn, atoms: list) -> dict[str, list]:
    """atom ref → level-1 violations of its current revision under the active templates."""
    from .check import Proposal
    from .check import level1
    from .check.report import Report

    out = {}
    for atom_id, payload in atoms:
        report = Report()
        level1.check(conn, [Proposal("atom", payload, atom_id)], [], report)
        out[_ref(atom_id)] = {(i.code, i.where.split(":", 1)[-1].strip()): i.message
                              for i in report.issues if i.severity == "violation"}
    return out


def _compatible(conn, code: str, before: dict) -> dict[str, list]:
    """Violations the active definition of code adds to the records of that kind (before: _violations earlier)."""
    after = _violations(conn, _kind_atoms(conn, code))
    return {ref: [{"code": k[0], "where": k[1], "message": m} for k, m in found.items()
                  if k not in before.get(ref, {})] for ref, found in after.items()
            if any(k not in before.get(ref, {}) for k in found)}


def _kind_atoms(conn, code: str) -> list:
    return conn.execute("SELECT a.id, c.payload FROM atom a JOIN atom_current c ON c.atom_id = a.id "
                        "WHERE a.kind = %s ORDER BY a.id", (code,)).fetchall()


def _save_definition(conn, concept, template, code: str) -> str:
    """Write one version through the registry of own kinds, then require every existing record to stay valid."""
    from . import db, mine, packs
    from .ontology import own

    conn.execute("SELECT pg_advisory_xact_lock(%s)", (db.MINE_LOCK,))
    before = _violations(conn, _kind_atoms(conn, code))
    was = own.kinds(conn, code).get(code)
    if not mine._save(conn, concept, template, packs.load_packs()):
        raise _Closed("rejected", "no_change")
    own.put(conn, was, own.kinds(conn, code)[code])
    issues = _compatible(conn, code, before)
    if issues:
        raise _Closed("rejected", "incompatible", {"issues": issues})
    return _kind_version(conn, code)[1]


def define_rollback(conn: psycopg.Connection, proposal_id, *, agent: str, reason=None) -> dict:
    """The owner rolls back an applied kind definition: the previous definition comes back as a new version (the
    template history stays), or a kind the batch created is removed when no record uses it."""
    from . import db, mine
    from .model_v1 import Concept, Template

    agent = _person(agent)
    proposal_id = _uuid(proposal_id)
    reason = _text(reason, "reason", required=False)
    records._require_autocommit(conn)
    with conn.transaction():
        row = conn.execute("SELECT op, state, result FROM enrich_proposal WHERE id = %s FOR UPDATE",
                           (proposal_id,)).fetchone()
        if row is None:
            raise NotFound("no_proposal", f"no proposal {proposal_id}")
        op, state, result = row
        if op != "define" or state != "applied":
            raise Conflict("not_rollbackable", "only an applied kind definition is rolled back")
        if result.get("rollback"):
            raise Conflict("already_rolled_back", "this definition was already rolled back")
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (db.MINE_LOCK,))
        if "alias" in result:
            records._ensure_agent(conn, agent)
            conn.execute("UPDATE kind_alias SET retired_at = %s, retired_by = %s, retired_reason = %s "
                         "WHERE id = %s AND retired_at IS NULL", (_now(), agent, reason, result["alias_id"]))
            result = {**result, "rollback": {"by": agent, "reason": reason, "alias": result["alias"],
                                             "at": _now().isoformat()}}
            conn.execute("UPDATE enrich_proposal SET result = %s WHERE id = %s", (Jsonb(result), proposal_id))
            return proposal(conn, proposal_id)
        code, previous = result["code"], result.get("previous")
        if _kind_version(conn, code)[1] != result["version"]:
            raise Conflict("stale_version", f"kind {code} changed after this definition: roll back the later one")
        try:
            if previous is None:
                mine.delete(conn, code, agent=agent)
                version = None
            else:
                with conn.transaction():
                    version = _save_definition(conn, Concept.model_validate(previous["concept"]),
                                               Template.model_validate(previous["template"]), code)
        except mine.MineError as e:
            raise Conflict(e.code, str(e), issues=e.issues) from None
        except _Closed as closed:
            raise Conflict(closed.reason, f"the previous definition of {code} no longer fits its records",
                           **(closed.result or {})) from None
        result = {**result, "rollback": {"by": agent, "reason": reason, "version": version,
                                         "at": _now().isoformat()}}
        conn.execute("UPDATE enrich_proposal SET result = %s WHERE id = %s", (Jsonb(result), proposal_id))
        return proposal(conn, proposal_id)


_APPLY = {"classify": _apply_classify, "split": _apply_split, "group": _apply_group,
          "clarify": _apply_clarify}


def carry(conn, atom_id: uuid.UUID, *, old_n: int, new_n: int, old: dict, new: dict) -> int:
    """Move the pending proposals pinned to revision old_n of the atom onto new_n, when a tag rename or a tidied
    layout wrote new_n (amemo/tags.py) and what each proposal rests on still stands: a title proposal while the title
    is the one it would replace, a wording edit while its passage stands once in the text, a split while the text it
    cuts is the same or only its layout changed; a kind or a group rests on no text. What cannot move stays pinned
    and closes as stale when it is used. old and new are the bodies of the two revisions; the atom is locked. Returns
    how many proposals moved."""
    ref = _ref(atom_id)
    moved = 0
    for pid, op, inputs, body in conn.execute(
            "SELECT id, op, inputs, body FROM enrich_proposal WHERE state = 'pending' AND atoms @> %s::uuid[] "
            "ORDER BY id FOR UPDATE", ([atom_id],)).fetchall():
        if not any(i.get("atom") == ref and i.get("revision") == old_n for i in inputs):
            continue
        body = json.loads(json.dumps(body))
        if op == "clarify" and body.get("atom") == ref:
            slot = body.get("lang")
            if _is_title(body):
                title = (new.get("label") or {}).get(slot)
                if title != body.get("before"):
                    if (old.get("label") or {}).get(slot) != body.get("before") or not isinstance(title, str):
                        continue                        # the title had changed before: it closes as stale
                    # the mechanical title was rebuilt with the new tag: the variants still fit the text
                    body["before"] = title
            else:
                text = (new.get("body") or {}).get(slot)
                if not isinstance(text, str) or text.count(body.get("before") or "\x00") != 1:
                    continue
                body["source_hash"] = hashlib.sha256(text.encode()).hexdigest()
        elif op == "split" and body.get("parent") == ref and not _move_parts(body["parts"], old, new):
            continue                                    # its parts are offsets in that text
        _repin(body, ref, old_n, new_n)
        digest = _digest({"op": op, "body": body})
        if conn.execute("SELECT 1 FROM enrich_proposal WHERE digest = %s", (digest,)).fetchone():
            continue                                    # the same proposal already stands on the new revision
        pins = [{**i, "revision": new_n} if i.get("atom") == ref and i.get("revision") == old_n else i
                for i in inputs]
        conn.execute("UPDATE enrich_proposal SET inputs = %s, body = %s, digest = %s WHERE id = %s",
                     (Jsonb(pins), Jsonb(body), digest, pid))
        moved += 1
    return moved


def _move_parts(parts: list[dict], old: dict, new: dict) -> bool:
    """Move the parts of a split to the same letters of the new text (textform.moved), in place; False — a part has
    no place there."""
    before, after = link_review.revision_text(old), link_review.revision_text(new)
    if before == after:
        return True
    for part in parts:
        at = textform.moved(before, after, part["start"], part["end"])
        if at is None or before[part["start"]:part["end"]] != part["quote"]:
            return False
        quote = after[at[0]:at[1]]
        if part["text"] == part["quote"]:
            part["text"] = quote
        part.update(start=at[0], end=at[1], quote=quote)
    return True


def _repin(value, ref: str, old_n: int, new_n: int) -> None:
    """Every {atom|parent: ref, revision: old_n} inside a proposal body takes new_n, in place."""
    if isinstance(value, dict):
        if (value.get("atom") == ref or value.get("parent") == ref) and value.get("revision") == old_n:
            value["revision"] = new_n
        for v in value.values():
            _repin(v, ref, old_n, new_n)
    elif isinstance(value, list):
        for v in value:
            _repin(v, ref, old_n, new_n)
