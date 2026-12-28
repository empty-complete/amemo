"""Reversible split and named molecule membership (spec 2026-12-04-amemo-personal-memory-design, «Расщепление» and
«Молекула»; migration 0017_derived.sql).

Scope: manual, owner-initiated transactions only. Every write function accepts only a person (person:…): machine
output is never published from here — automatic splits and groups need the independent finished-run gating of the
linking policy, which is a separate follow-on.

Split. The owner previews the parts of one exact parent revision, then confirms with that revision number. The
parent keeps its ID, full text, qualifiers, sources, origin and author: no parent revision is written. Each child is
a new atom written through records.commit with derived_from = [parent]; derived_part pins the parent revision and the
exact span of link_review.revision_text it came from. Parent links are not copied and children are not linked to each
other. Everything happens in one transaction, so a failure publishes no part of the group. A stale revision, a second
split of the same revision (retry or concurrent click) or a reused client_key with another body is refused; the same
client_key with the same body replays the first result. Undo deprecates the children in one new changeset (they leave
the active graph), keeps their permanent addresses and history, and reports children edited after the split,
links that other changesets attached to them and molecules that still name them.

Molecule. A named group of at least two active atoms that are already connected among themselves by active links or
split provenance; one atom may be in several groups. Membership writes no links. Every change bumps version
(optimistic concurrency: a stale version is refused), writes a changeset and an append-only molecule_event, so the
history and the rationale stay readable."""
from __future__ import annotations

import hashlib
import json
import re
import uuid
from collections import deque
from datetime import datetime

import psycopg
from psycopg.types.json import Jsonb

from . import authorship, lang, link_review, records, review, search, verbatim, vocab
from .ids import uuid7

INACTIVE = ("rejected", "deprecated", "superseded")
MAX_PARTS = 20
# Atom-to-atom relations that count as a genuine connection inside a molecule. same_as (duplicate handling) does not.
CONNECTING = ("answers", "refines", "example_of", "depends_on", "contradicts", "see_also", "supersedes", "part_of")
_CLIENT_KEY = re.compile(r"[A-Za-z0-9:_.-]{8,200}")
_CHILD_FIELDS = ("qualifiers", "sources", "scope", "valid_from", "valid_to", "basis")


class DerivedError(Exception):
    """code is stable for clients; status is the HTTP status the follow-on wiring should return."""
    status = 400

    def __init__(self, code: str, message: str, **detail):
        super().__init__(message)
        self.code = code
        self.detail = detail


class Invalid(DerivedError):
    status = 400


class Denied(DerivedError):
    status = 403


class NotFound(DerivedError):
    status = 404


class Conflict(DerivedError):
    status = 409


# --- shared helpers ------------------------------------------------------------------------------------------

def _person(agent) -> str:
    if not isinstance(agent, str) or not re.fullmatch(r"person:[a-z0-9_.-]+", agent):
        raise Denied("person_only", f"only the owner (person:…) confirms a split or a molecule, not {agent!r}: "
                                    "machine proposals need independent review first")
    return agent


def _atom(ref, label: str = "ref") -> uuid.UUID:
    if not isinstance(ref, str) or not ref.startswith("atm:"):
        raise Invalid("not_atom", f"{label}: {ref!r} is not an atom reference (atm:<uuid>)")
    try:
        return uuid.UUID(ref[4:])
    except ValueError:
        raise Invalid("not_atom", f"{label}: {ref!r} is not an atom reference (atm:<uuid>)") from None


def _uuid(value, label: str) -> uuid.UUID:
    try:
        return value if isinstance(value, uuid.UUID) else uuid.UUID(str(value))
    except ValueError:
        raise Invalid("bad_id", f"{label}: {value!r} is not an id") from None


def _ref(atom_id) -> str:
    return f"atm:{atom_id}"


def _client_key(value) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or not _CLIENT_KEY.fullmatch(value):
        raise Invalid("bad_client_key", "client_key: 8–200 characters of A-Z a-z 0-9 : _ . -")
    return value


def _digest(value) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()


def _text(value, label: str, *, required: bool = True) -> str | None:
    if value is None and not required:
        return None
    if not isinstance(value, str) or not value.strip():
        raise Invalid("empty_text", f"{label}: a non-empty string is required")
    return value.strip()


def _status(conn, atom_id: uuid.UUID) -> str | None:
    row = conn.execute("SELECT status FROM atom WHERE id = %s", (atom_id,)).fetchone()
    return row[0] if row else None


def _new_changeset(conn, agent: str, reason: str, at: datetime | None = None) -> tuple[uuid.UUID, datetime]:
    at = at or records._now()
    return records.new_changeset(conn, agent=agent, reason=reason, at=at), at


# --- split ---------------------------------------------------------------------------------------------------

def text_number(conn, parent: uuid.UUID, n: int) -> int:
    """The number of the revision that holds the text of revision n: n itself, or the revision under it that a tag
    rename only relabelled (authorship.text_revision_sql)."""
    row = conn.execute(f"SELECT r.n FROM atom_revision r WHERE r.id = {authorship.text_revision_sql('%(a)s', '%(n)s')}",
                       {"a": parent, "n": n}).fetchone()
    return row[0] if row else n


def applied_split(conn, parent: uuid.UUID, n: int) -> tuple | None:
    """(op id,) of the applied split of the text of revision n: of n itself or of a revision under it that a tag
    rename only relabelled (authorship.text_revision_sql); None when that text is not split."""
    return conn.execute(
        "SELECT id FROM derived_op WHERE parent_atom = %(a)s AND state = 'applied' AND parent_revision <= %(n)s "
        "AND parent_revision >= coalesce((SELECT r.n FROM atom_revision r "
        f"WHERE r.id = {authorship.text_revision_sql('%(a)s', '%(n)s')}), %(n)s) ORDER BY parent_revision DESC LIMIT 1",
        {"a": parent, "n": n}).fetchone()


def _parent_revision(conn, parent: uuid.UUID, revision: int | None) -> tuple[int, dict, str]:
    """(n, payload, status) of the named revision of the parent, or of its current revision."""
    head = conn.execute("SELECT a.status, c.n FROM atom a LEFT JOIN atom_current c ON c.atom_id = a.id "
                        "WHERE a.id = %s", (parent,)).fetchone()
    if head is None or head[1] is None:
        raise NotFound("no_atom", f"{_ref(parent)}: no such atom")
    n = head[1] if revision is None else revision
    if not isinstance(n, int) or isinstance(n, bool) or n < 1:
        raise Invalid("bad_revision", "revision: a positive integer is required")
    row = conn.execute("SELECT payload, id FROM atom_revision WHERE atom_id = %s AND n = %s "
                       "AND review_state <> 'declined'", (parent, n)).fetchone()
    if row is None:
        raise NotFound("no_revision", f"{_ref(parent)} has no revision {n}")
    # spans index the exact text the public read shows (amemo.verbatim); the stored body stays canonical
    return n, verbatim.overlay(conn, "atom", row[1], row[0]), head[0]


def matching_payload(conn, parent: uuid.UUID, n: int, parts) -> dict | None:
    """The body of revision n whose text holds every stored part quote at its span: the exact body for spans
    recorded against the public text, the canonical one for spans recorded before exact reads; None — neither."""
    row = conn.execute("SELECT payload, id FROM atom_revision WHERE atom_id = %s AND n = %s",
                       (parent, n)).fetchone()
    if row is None:
        return None
    for body in verbatim.payloads(conn, "atom", row[1], row[0]):
        text = link_review.revision_text(body)
        if all(text[p["start"]:p["end"]] == p["quote"] for p in parts):
            return body
    return None


def _slot(payload: dict) -> str:
    for name in ("body", "label", "summary_plain"):
        found = lang.texts(payload.get(name))
        if found:
            return found[0][0]
    return lang.LANGS[0]


def _parts(conn, payload: dict, parts) -> list[dict]:
    """Validate the parts against the full text of the parent revision; return normalised parts."""
    text = link_review.revision_text(payload)
    if not isinstance(parts, list) or not 2 <= len(parts) <= MAX_PARTS:
        raise Invalid("bad_parts", f"parts: a list of 2–{MAX_PARTS} parts is required — a one-thought note stays whole")
    whole = " ".join(text.split())
    out, seen_text, seen_span = [], set(), set()
    for i, part in enumerate(parts):
        label = f"parts[{i}]"
        if not isinstance(part, dict):
            raise Invalid("bad_parts", f"{label}: an object with start and end is required")
        start, end = part.get("start"), part.get("end")
        if not all(isinstance(v, int) and not isinstance(v, bool) for v in (start, end)) \
                or not 0 <= start < end <= len(text):
            raise Invalid("bad_span", f"{label}: start and end must index the parent text (0 ≤ start < end ≤ "
                                      f"{len(text)})")
        quote = text[start:end]
        if not quote.strip():
            raise Invalid("bad_span", f"{label}: the span holds no text")
        child_text = _text(part.get("text", quote), f"{label}.text")
        flat = " ".join(child_text.split())
        if flat == whole:
            raise Invalid("same_as_parent", f"{label}: the part repeats the whole parent — nothing to split")
        if flat in seen_text or (start, end) in seen_span:
            raise Invalid("duplicate_part", f"{label}: the same part twice")
        seen_text.add(flat)
        seen_span.add((start, end))
        kind = part.get("kind") or payload["kind"]
        if not vocab.known_kind(conn, kind):
            raise Invalid("bad_kind", f"{label}: kind {kind!r}: the loaded packs have no such code")
        out.append({"position": i, "start": start, "end": end, "quote": quote, "text": child_text, "kind": kind})
    return out


def _child_payload(parent_ref: str, payload: dict, part: dict, slot: str) -> dict:
    """A child body that passes the ordinary write check as it is, so the card can edit it without repairs:
    label — the child text (shortened), summary_plain — the exact pinned fragment of the parent (its own code
    points: records.commit keeps what NFC would change), both in the parent's language. Qualifiers, sources, scope,
    validity and basis come from the parent; a parent with neither sources nor basis is the author's own note, and
    the fragment is the author's words, so the child says basis: author instead of failing has_source."""
    title = part["text"] if len(part["text"]) <= 80 else part["text"][:79].rstrip() + "…"
    child = {"kind": part["kind"], "label": {slot: title}, "summary_plain": {slot: part["quote"].strip()},
             "body": {slot: part["text"]}, "codes": [], "derived_from": [parent_ref]}
    for name in _CHILD_FIELDS:
        if payload.get(name) not in (None, [], {}):
            child[name] = payload[name]
    if not child.get("sources") and not child.get("basis"):
        child["basis"] = "author"
    return child


def split_preview(conn: psycopg.Connection, parent: str, parts, *, revision: int | None = None) -> dict:
    """Read-only preview of a split of one parent revision (default: the current one)."""
    parent_id = _atom(parent, "parent")
    n, payload, status = _parent_revision(conn, parent_id, revision)
    checked = _parts(conn, payload, parts)
    warnings = []
    if status in INACTIVE:
        warnings.append({"code": "parent_inactive", "status": status})
    current = conn.execute("SELECT n FROM atom_current WHERE atom_id = %s", (parent_id,)).fetchone()[0]
    if current != n:
        warnings.append({"code": "stale_revision", "current": current})
    applied = applied_split(conn, parent_id, n)
    if applied:
        warnings.append({"code": "already_split", "op_id": str(applied[0])})
    return {"parent": _ref(parent_id), "revision": n,
            "parts": [{k: p[k] for k in ("quote", "start", "end", "text", "kind")} for p in checked],
            "warnings": warnings}


def _op_view(conn, op_id: uuid.UUID, *, replayed: bool = False) -> dict:
    op = conn.execute("SELECT parent_atom, parent_revision, state, changeset_id, undo_changeset_id, agent, created_at, "
                      "undone_at FROM derived_op WHERE id = %s", (op_id,)).fetchone()
    parent, n, state, cs, undo_cs, agent, created, undone = op
    current = conn.execute("SELECT n FROM atom_current WHERE atom_id = %s", (parent,)).fetchone()
    children = conn.execute(
        "SELECT p.position, p.atom_id, p.quote, p.span_start, p.span_end, a.status, c.n FROM derived_part p "
        "JOIN atom a ON a.id = p.atom_id LEFT JOIN atom_current c ON c.atom_id = p.atom_id "
        "WHERE p.op_id = %s ORDER BY p.position", (op_id,)).fetchall()
    return {"op_id": str(op_id), "parent": _ref(parent), "revision": n, "state": state, "agent": agent,
            "changeset_id": str(cs), "undo_changeset_id": str(undo_cs) if undo_cs else None,
            "created_at": created.isoformat(), "undone_at": undone.isoformat() if undone else None,
            # a tag rename since is not a change of the text the parts were cut from
            "stale": current is None or text_number(conn, parent, current[0]) != text_number(conn, parent, n),
            "replayed": replayed,
            "children": [{"ref": _ref(a), "position": pos, "quote": q, "start": s, "end": e, "revision": n,
                          "status": st, "current_revision": cn}
                         for pos, a, q, s, e, st, cn in children]}


def split_apply(conn: psycopg.Connection, parent: str, parts, *, agent: str, revision: int,
                client_key: str | None = None, reason: str | None = None) -> dict:
    """Confirm a split of the parent revision the owner previewed. One transaction: children, provenance, changeset."""
    agent = _person(agent)
    parent_id = _atom(parent, "parent")
    client_key = _client_key(client_key)
    if not isinstance(revision, int) or isinstance(revision, bool) or revision < 1:
        raise Invalid("bad_revision", "revision: the parent revision shown in the preview is required")
    reason = _text(reason, "reason", required=False)
    records._require_autocommit(conn)
    with conn.transaction():
        # the parent row lock serialises every split of this parent: a concurrent click waits, then sees the first
        home = conn.execute("SELECT crystal FROM atom WHERE id = %s FOR NO KEY UPDATE", (parent_id,)).fetchone()
        if home is None:
            raise NotFound("no_atom", f"{_ref(parent_id)}: no such atom")
        n, payload, status = _parent_revision(conn, parent_id, revision)
        checked = _parts(conn, payload, parts)
        digest = _digest({"parent": str(parent_id), "revision": n, "agent": agent,
                          "parts": [{k: p[k] for k in ("start", "end", "text", "kind")} for p in checked]})
        if client_key:
            seen = conn.execute("SELECT id, digest FROM derived_op WHERE client_key = %s", (client_key,)).fetchone()
            if seen:
                if seen[1] != digest:
                    raise Conflict("client_key_reused", "client_key was already used for another split")
                return _op_view(conn, seen[0], replayed=True)
        current = conn.execute("SELECT n FROM atom_current WHERE atom_id = %s", (parent_id,)).fetchone()[0]
        if current != n:
            raise Conflict("stale_revision", f"{_ref(parent_id)} changed: revision {n} was previewed, {current} is "
                                             "current — preview again", current=current)
        if status in INACTIVE:
            raise Conflict("parent_inactive", f"{_ref(parent_id)} is {status}: it cannot be split")
        applied = applied_split(conn, parent_id, n)
        if applied:
            raise Conflict("already_split", f"revision {n} of {_ref(parent_id)} is already split", op_id=str(applied[0]))
        slot = _slot(payload)
        items = [records.Item("atom", _child_payload(_ref(parent_id), payload, p, slot)) for p in checked]
        try:
            written = records.commit(conn, items, agent=agent, crystal=home[0],
                                     reason=reason or f"split of {_ref(parent_id)} revision {n}")
        except records.RecordError as e:
            raise Invalid("child_rejected", str(e)) from e
        at = conn.execute("SELECT created_at FROM changeset WHERE id = %s", (written.changeset_id,)).fetchone()[0]
        op_id = uuid7()
        conn.execute("INSERT INTO derived_op (id, parent_atom, parent_revision, agent, reason, client_key, digest, "
                     "changeset_id, created_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)",
                     (op_id, parent_id, n, agent, reason, client_key, digest, written.changeset_id, at))
        for p, rev in zip(checked, written.revisions):
            conn.execute("INSERT INTO derived_part (op_id, position, atom_id, span_start, span_end, quote) "
                         "VALUES (%s, %s, %s, %s, %s, %s)",
                         (op_id, p["position"], rev.record_id, p["start"], p["end"], p["quote"]))
        return _op_view(conn, op_id)


def split_undo(conn: psycopg.Connection, op_id, *, agent: str, reason: str | None = None) -> dict:
    """Undo a split: deprecate its children in one changeset, keep their addresses, report what outlives the undo."""
    agent = _person(agent)
    op_id = _uuid(op_id, "op_id")
    reason = _text(reason, "reason", required=False)
    records._require_autocommit(conn)
    with conn.transaction():
        op = conn.execute("SELECT state, changeset_id, undo_report FROM derived_op WHERE id = %s FOR UPDATE",
                          (op_id,)).fetchone()
        if op is None:
            raise NotFound("no_split", f"no split {op_id}")
        state, made_by, stored = op
        if state == "undone":
            return {**stored, "replayed": True}
        children = [r[0] for r in conn.execute("SELECT atom_id FROM derived_part WHERE op_id = %s ORDER BY atom_id",
                                               (op_id,)).fetchall()]
        last = records._lock_many(conn, [("atom", c) for c in children])
        why = reason or f"undo of split {op_id}"
        cs, at = _new_changeset(conn, agent, why, max(records._now(), last) if last else None)
        report = {"op_id": str(op_id), "state": "undone", "changeset_id": str(cs), "children": [], "modified": [],
                  "external_links": [], "molecules": []}
        for child in children:
            ref = _ref(child)
            report["children"].append(ref)
            later = conn.execute(
                "SELECT max(r.n), array_agg(DISTINCT c.agent ORDER BY c.agent) FROM atom_revision r "
                "JOIN changeset c ON c.id = r.changeset_id WHERE r.atom_id = %s AND r.changeset_id <> %s",
                (child, made_by)).fetchone()
            if later[0] is not None:
                current = conn.execute("SELECT n FROM atom_current WHERE atom_id = %s", (child,)).fetchone()
                report["modified"].append({"ref": ref, "revision": current[0] if current else later[0],
                                           "changed_by": later[1]})
            for link_id, rel, src, dst in conn.execute(
                    "SELECT l.id, l.rel, l.src_atom, l.dst_atom FROM link l WHERE l.retired_at IS NULL "
                    f"AND (l.src_atom = %s OR l.dst_atom = %s) AND {link_review.shown_sql()} ORDER BY l.id",
                    (child, child)):
                other = dst if src == child else src
                report["external_links"].append({"link_id": str(link_id), "rel": rel, "child": ref,
                                                 "other": f"atm:{other}"})
            for (molecule_id,) in conn.execute(
                    "SELECT m.molecule_id FROM molecule_member m WHERE m.atom_id = %s AND m.removed_at IS NULL "
                    "ORDER BY m.molecule_id", (child,)):
                report["molecules"].append({"molecule_id": str(molecule_id), "child": ref})
            if _status(conn, child) not in ("deprecated", "superseded"):
                records.set_status_locked(conn, "atom", child, records.REVERTED_STATUS, agent=agent, reason=why, at=at)
            search.refresh_record(conn, "atom", child)
            review.close_stale(conn, "atom", child, at=at)
        conn.execute("UPDATE derived_op SET state = 'undone', undo_changeset_id = %s, undone_at = %s, "
                     "undo_report = %s WHERE id = %s", (cs, at, Jsonb(report), op_id))
        return {**report, "replayed": False}


def splits(conn: psycopg.Connection, ref: str) -> dict:
    """Card read: the splits of this atom (applied and undone, with children and their addresses) and, for a child,
    the parent revision and span it came from. stale — the parent has a newer revision than the one split."""
    atom_id = _atom(ref)
    if _status(conn, atom_id) is None:
        raise NotFound("no_atom", f"{ref}: no such atom")
    ops = [r[0] for r in conn.execute("SELECT id FROM derived_op WHERE parent_atom = %s ORDER BY created_at, id",
                                      (atom_id,))]
    row = conn.execute("SELECT p.op_id, p.position FROM derived_part p WHERE p.atom_id = %s", (atom_id,)).fetchone()
    as_child = None
    if row:
        op = _op_view(conn, row[0])
        part = next(c for c in op["children"] if c["position"] == row[1])
        as_child = {"op_id": op["op_id"], "parent": op["parent"], "revision": op["revision"], "quote": part["quote"],
                    "start": part["start"], "end": part["end"], "state": op["state"], "stale": op["stale"]}
    return {"as_parent": [_op_view(conn, op) for op in ops], "as_child": as_child}


# --- molecules -----------------------------------------------------------------------------------------------

def _members(conn, molecule_id: uuid.UUID) -> list[uuid.UUID]:
    return [r[0] for r in conn.execute("SELECT atom_id FROM molecule_member WHERE molecule_id = %s "
                                       "AND removed_at IS NULL ORDER BY atom_id", (molecule_id,))]


def molecule_edges(conn, ids: list[uuid.UUID]) -> list:
    """Active links and split provenance that can connect these particular atoms in a molecule."""
    return conn.execute(
        "SELECT l.src_atom, l.dst_atom FROM link l WHERE l.retired_at IS NULL AND l.rel = ANY(%(rels)s) "
        f"AND l.src_atom = ANY(%(ids)s::uuid[]) AND l.dst_atom = ANY(%(ids)s::uuid[]) AND {link_review.shown_sql()} "
        "UNION SELECT c.atom_id, d.atom_id FROM atom_current c JOIN atom_derived d ON d.revision_id = c.id "
        "WHERE c.atom_id = ANY(%(ids)s::uuid[]) AND d.atom_id = ANY(%(ids)s::uuid[])",
        {"rels": list(CONNECTING), "ids": ids}).fetchall()


def unconnected_members(ids, edges) -> list:
    """Members unreachable from the first using only edges inside the selected group."""
    near = {a: set() for a in ids}
    for a, b in edges:
        if a in near and b in near:
            near[a].add(b)
            near[b].add(a)
    seen, todo = {ids[0]}, deque([ids[0]])
    while todo:
        for b in near[todo.popleft()] - seen:
            seen.add(b)
            todo.append(b)
    return [a for a in ids if a not in seen]


def _check_members(conn, ids: list[uuid.UUID]) -> None:
    """At least two distinct active atoms, connected among themselves by active links or split provenance."""
    if len(ids) < 2:
        raise Invalid("too_few_members", "a molecule groups at least two atoms")
    # FOR SHARE: a concurrent deprecation of a member waits for this transaction
    rows = dict(conn.execute("SELECT id, status FROM atom WHERE id = ANY(%s::uuid[]) ORDER BY id FOR SHARE",
                             (ids,)).fetchall())
    for atom_id in ids:
        if atom_id not in rows:
            raise NotFound("no_atom", f"{_ref(atom_id)}: no such atom")
        if rows[atom_id] in INACTIVE:
            raise Conflict("member_inactive", f"{_ref(atom_id)} is {rows[atom_id]}: it cannot be grouped")
    lost = [_ref(a) for a in unconnected_members(ids, molecule_edges(conn, ids))]
    if lost:
        raise Conflict("not_connected", "the atoms are not connected among themselves: link them first — a "
                                        "molecule groups connected thoughts, it does not connect them",
                       unconnected=lost)


def _event(conn, molecule_id, version, action, detail, agent, cs, at) -> None:
    conn.execute("INSERT INTO molecule_event (id, molecule_id, version, action, detail, agent, changeset_id, at) "
                 "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                 (uuid7(), molecule_id, version, action, Jsonb(detail), agent, cs, at))


def molecule(conn: psycopg.Connection, molecule_id) -> dict:
    molecule_id = _uuid(molecule_id, "molecule_id")
    row = conn.execute("SELECT name, rationale, state, version, agent, created_at FROM molecule WHERE id = %s",
                       (molecule_id,)).fetchone()
    if row is None:
        raise NotFound("no_molecule", f"no molecule {molecule_id}")
    name, rationale, state, version, agent, created = row
    history = [{"version": v, "action": a, "detail": d, "agent": who, "changeset_id": str(cs), "at": at.isoformat()}
               for v, a, d, who, cs, at in conn.execute(
                   "SELECT version, action, detail, agent, changeset_id, at FROM molecule_event "
                   "WHERE molecule_id = %s ORDER BY version", (molecule_id,))]
    return {"id": str(molecule_id), "name": name, "rationale": rationale, "state": state, "version": version,
            "agent": agent, "created_at": created.isoformat(),
            "members": [_ref(a) for a in _members(conn, molecule_id)], "history": history}


def molecules_of(conn: psycopg.Connection, ref: str) -> list[dict]:
    """Active molecules that contain the atom: id, name, version and the other members."""
    atom_id = _atom(ref)
    rows = conn.execute("SELECT m.id, m.name, m.version FROM molecule m JOIN molecule_member mm ON mm.molecule_id = m.id "
                        "WHERE mm.atom_id = %s AND mm.removed_at IS NULL AND m.state = 'active' ORDER BY m.name, m.id",
                        (atom_id,)).fetchall()
    return [{"id": str(mid), "name": name, "version": version,
             "members": [_ref(a) for a in _members(conn, mid)]} for mid, name, version in rows]


def molecule_create(conn: psycopg.Connection, *, agent: str, name, members, rationale=None,
                    client_key: str | None = None) -> dict:
    agent = _person(agent)
    name = _text(name, "name")
    # Earlier stores and bundles require a non-empty rationale.
    rationale = _text(rationale, "rationale", required=False) or name
    client_key = _client_key(client_key)
    if not isinstance(members, list):
        raise Invalid("too_few_members", "members: a list of atom references is required")
    ids = [_atom(m, f"members[{i}]") for i, m in enumerate(members)]
    if len(set(ids)) != len(ids):
        raise Invalid("duplicate_member", "members: the same atom twice")
    ids = sorted(ids)
    digest = _digest({"agent": agent, "name": name, "rationale": rationale, "members": [str(a) for a in ids]})
    records._require_autocommit(conn)
    with conn.transaction():
        if client_key:
            # serialise retries of one key: the second waits, then finds the first
            conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 17))", (client_key,))
            seen = conn.execute("SELECT id, digest FROM molecule WHERE client_key = %s", (client_key,)).fetchone()
            if seen:
                if seen[1] != digest:
                    raise Conflict("client_key_reused", "client_key was already used for another molecule")
                return {**molecule(conn, seen[0]), "replayed": True}
        _check_members(conn, ids)
        cs, at = _new_changeset(conn, agent, f"molecule «{name}»: create")
        molecule_id = uuid7()
        conn.execute("INSERT INTO molecule (id, name, rationale, agent, client_key, digest, created_at) "
                     "VALUES (%s, %s, %s, %s, %s, %s, %s)",
                     (molecule_id, name, rationale, agent, client_key, digest if client_key else None, at))
        for atom_id in ids:
            conn.execute("INSERT INTO molecule_member (molecule_id, atom_id, added_by, added_at) VALUES (%s, %s, %s, %s)",
                         (molecule_id, atom_id, cs, at))
        _event(conn, molecule_id, 1, "create", {"name": name, "rationale": rationale,
                                                "members": [_ref(a) for a in ids]}, agent, cs, at)
        return {**molecule(conn, molecule_id), "changeset_id": str(cs), "replayed": False}


def _locked(conn, molecule_id, version) -> tuple[uuid.UUID, str, str, str, int]:
    molecule_id = _uuid(molecule_id, "molecule_id")
    if not isinstance(version, int) or isinstance(version, bool):
        raise Invalid("bad_version", "version: the molecule version the owner saw is required")
    row = conn.execute("SELECT name, rationale, state, version FROM molecule WHERE id = %s FOR UPDATE",
                       (molecule_id,)).fetchone()
    if row is None:
        raise NotFound("no_molecule", f"no molecule {molecule_id}")
    if row[3] != version:
        raise Conflict("version_conflict", f"the molecule changed: version {version} was shown, {row[3]} is current",
                       current=row[3])
    return (molecule_id, *row)


def _change(conn, molecule_id, version, *, agent, action, detail, summary) -> dict:
    cs, at = _new_changeset(conn, agent, f"molecule {molecule_id}: {summary}")
    conn.execute("UPDATE molecule SET version = %s WHERE id = %s", (version + 1, molecule_id))
    _event(conn, molecule_id, version + 1, action, detail, agent, cs, at)
    return {"cs": cs, "at": at}


def molecule_add(conn: psycopg.Connection, molecule_id, ref: str, *, agent: str, version: int, reason=None) -> dict:
    agent = _person(agent)
    reason = _text(reason, "reason", required=False)
    atom_id = _atom(ref)
    records._require_autocommit(conn)
    with conn.transaction():
        mid, _name, _rat, state, version = _locked(conn, molecule_id, version)
        if state != "active":
            raise Conflict("dissolved", "the molecule is dissolved: restore it first")
        members = _members(conn, mid)
        if atom_id in members:
            raise Conflict("already_member", f"{ref} is already in the molecule")
        _check_members(conn, sorted([*members, atom_id]))
        done = _change(conn, mid, version, agent=agent, action="add", detail={"atom": ref, "reason": reason},
                       summary=f"add {ref}")
        conn.execute("INSERT INTO molecule_member (molecule_id, atom_id, added_by, added_at) VALUES (%s, %s, %s, %s)",
                     (mid, atom_id, done["cs"], done["at"]))
        return {**molecule(conn, mid), "changeset_id": str(done["cs"])}


def molecule_remove(conn: psycopg.Connection, molecule_id, ref: str, *, agent: str, version: int, reason=None) -> dict:
    agent = _person(agent)
    reason = _text(reason, "reason", required=False)
    atom_id = _atom(ref)
    records._require_autocommit(conn)
    with conn.transaction():
        mid, _name, _rat, state, version = _locked(conn, molecule_id, version)
        if state != "active":
            raise Conflict("dissolved", "the molecule is dissolved: restore it first")
        members = _members(conn, mid)
        if atom_id not in members:
            raise Conflict("not_member", f"{ref} is not in the molecule")
        rest = [a for a in members if a != atom_id]
        try:
            _check_members(conn, rest)
        except DerivedError as e:
            raise Conflict(e.code, f"removing {ref} would leave the rest ungrouped ({e}) — dissolve the molecule "
                                   "instead", **e.detail) from None
        done = _change(conn, mid, version, agent=agent, action="remove", detail={"atom": ref, "reason": reason},
                       summary=f"remove {ref}")
        conn.execute("UPDATE molecule_member SET removed_by = %s, removed_at = %s WHERE molecule_id = %s "
                     "AND atom_id = %s AND removed_at IS NULL", (done["cs"], done["at"], mid, atom_id))
        return {**molecule(conn, mid), "changeset_id": str(done["cs"])}


def molecule_update(conn: psycopg.Connection, molecule_id, *, agent: str, version: int, name=None,
                    rationale=None) -> dict:
    agent = _person(agent)
    name, rationale = _text(name, "name", required=False), _text(rationale, "rationale", required=False)
    if name is None and rationale is None:
        raise Invalid("nothing_to_change", "give a new name, a new rationale or both")
    records._require_autocommit(conn)
    with conn.transaction():
        mid, old_name, old_rationale, _state, version = _locked(conn, molecule_id, version)
        detail = {}
        if name is not None and name != old_name:
            detail["name"] = {"before": old_name, "after": name}
        if rationale is not None and rationale != old_rationale:
            detail["rationale"] = {"before": old_rationale, "after": rationale}
        if not detail:
            raise Invalid("nothing_to_change", "the name and the rationale are already these")
        done = _change(conn, mid, version, agent=agent, action="update", detail=detail, summary="update")
        conn.execute("UPDATE molecule SET name = coalesce(%s, name), rationale = coalesce(%s, rationale) WHERE id = %s",
                     (name, rationale, mid))
        return {**molecule(conn, mid), "changeset_id": str(done["cs"])}


def _set_state(conn, molecule_id, *, agent, version, reason, to: str) -> dict:
    agent = _person(agent)
    reason = _text(reason, "reason", required=False)
    records._require_autocommit(conn)
    with conn.transaction():
        mid, _name, _rat, state, version = _locked(conn, molecule_id, version)
        if state == to:
            raise Conflict(f"already_{to}", f"the molecule is already {to}")
        if to == "active":
            _check_members(conn, _members(conn, mid))
        action = "restore" if to == "active" else "dissolve"
        done = _change(conn, mid, version, agent=agent, action=action, detail={"reason": reason}, summary=action)
        conn.execute("UPDATE molecule SET state = %s WHERE id = %s", (to, mid))
        return {**molecule(conn, mid), "changeset_id": str(done["cs"])}


def molecule_dissolve(conn: psycopg.Connection, molecule_id, *, agent: str, version: int, reason=None) -> dict:
    """Dissolve the group; membership rows stay, so restore brings back the same members."""
    return _set_state(conn, molecule_id, agent=agent, version=version, reason=reason, to="dissolved")


def molecule_restore(conn: psycopg.Connection, molecule_id, *, agent: str, version: int, reason=None) -> dict:
    """Restore a dissolved group if its members are still active and connected."""
    return _set_state(conn, molecule_id, agent=agent, version=version, reason=reason, to="active")
