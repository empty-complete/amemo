"""Actions about versions (plan part 3, (c); decisions 7-10): update («Обновить мою», «Взять эту»), merge, keep,
own («Вести свою версию»), different, send, undo, and the bulk actions of a cloud crystal.

Every action is a person's click: the library refuses any other agent (person_required), the service routes are
person-only and off on a team server, and no MCP tool reaches them. No action raises a status: the record gets the
lower of its own status and the other version's (merges.RANK), a bulk action at most needs_review, and no action
makes a review item. Key, provenance, confidence, the private mark (scope.visibility) and the folder stay own.
Revisions are written like a tag rename (amemo/tags.py): revision by revision, a bulk action in changesets of 200,
stoppable and resumable; one undo takes back the whole action, its revisions and its answers.
"""
from __future__ import annotations

import json
import threading
import uuid
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

import psycopg

from .. import merges, records
from ..check import Proposal
from ..check import level1
from ..check.report import Report
from ..ids import uuid7
from . import merge as merge3_
from . import state as states
from . import store
from .errors import VersionError
from .store import PairFacts

BATCH = 200                                  # records of one changeset of a bulk action (as a tag rename)
RUN_MARK = "versions run "                   # changeset reason of a bulk action: «versions run <id>: …»
OWN_FIELDS = ("key", "provenance", "confidence")
MODEL_TO_PLACE = {"mine": "own", "other": "cloud", "both": "both"}


# --- small helpers ---

def _person(agent: str) -> None:
    if not isinstance(agent, str) or not agent.startswith("person:"):
        raise VersionError("versions are taken, merged, kept and sent only by the person: a model, an agent and "
                           "Catalyst only see them", code="person_required", status=403)


def _uuid(value, what: str) -> uuid.UUID:
    try:
        return uuid.UUID(str(value))
    except (ValueError, TypeError):
        raise VersionError(f"{what}: a revision id (uuid) is required", code="bad_request", status=400) from None


def _record(conn, ref) -> uuid.UUID:
    if not isinstance(ref, str):
        raise VersionError("ref: atm:<id> is required", code="bad_request", status=400)
    _, record_id = records.resolve(conn, ref)
    return record_id


def lower(a: str | None, b: str | None) -> str | None:
    """The lower of two statuses by how checked they are (merges.RANK); a retired status is never chosen here."""
    ranked = [s for s in (a, b) if s in merges.RANK]
    return min(ranked, key=merges.RANK.__getitem__) if ranked else a


def _own_body(taken: Mapping[str, Any], own: Mapping[str, Any], cloud_to_own: Mapping[str, str]) -> dict:
    """The body to write into my record from a taken one: key, provenance, confidence and the private mark stay
    mine; references to cloud rows that have an own version point to the own version."""
    body = {k: v for k, v in taken.items() if k not in OWN_FIELDS and k != "ref"}
    for k in OWN_FIELDS:
        if k in own:
            body[k] = own[k]
    visibility = (own.get("scope") or {}).get("visibility")
    scope = {k: v for k, v in (body.get("scope") or {}).items() if k != "visibility"}
    if visibility is not None:
        scope["visibility"] = visibility
    if scope:
        body["scope"] = scope
    else:
        body.pop("scope", None)
    return _map_refs(body, cloud_to_own) if cloud_to_own else body


def _map_refs(value: Any, ids: Mapping[str, str]) -> Any:
    from .. import canon
    if isinstance(value, str):
        return canon.CANON_REF.sub(lambda m: f"{m.group(1)}:{ids.get(m.group(2), m.group(2))}", value)
    if isinstance(value, dict):
        return {k: _map_refs(v, ids) for k, v in value.items()}
    if isinstance(value, list):
        return [_map_refs(v, ids) for v in value]
    return value


def _cloud_to_own(conn, body: Mapping) -> dict[str, str]:
    """Cloud rows named in a body that have an own version: cloud id → own id."""
    from .. import canon
    ids = {m.group(2) for m in canon.CANON_REF.finditer(json.dumps(body, ensure_ascii=False))}
    valid = []
    for i in ids:
        try:
            valid.append(str(uuid.UUID(i)))
        except ValueError:
            pass
    if not valid:
        return {}
    return {str(c): str(m) for c, m in conn.execute(
        "SELECT cloud, min(mine::text)::uuid FROM version_pair WHERE cloud = ANY(%s::uuid[]) AND different IS NULL "
        "GROUP BY cloud", (valid,))}


def template_issues(conn, mine: uuid.UUID, body: Mapping, crystal: uuid.UUID) -> list[str]:
    """Violations of the template check (level 1) for this body as a new revision of my record."""
    report = Report()
    try:
        level1.check(conn, [Proposal("atom", dict(body), str(mine))], [], report, crystal=crystal)
    except Exception as e:                      # noqa: BLE001 — a body the check cannot read is outside it too
        return [f"{type(e).__name__}: {e}"]
    return [f"{i.code}: {i.message}" for i in report.issues if i.severity == "violation"]


# --- the pair and the dot an action is about ---

@dataclass
class Target:
    mine: uuid.UUID
    facts: PairFacts | None
    own_crystal: uuid.UUID
    own_status: str
    own_head: uuid.UUID | None
    own_payload: dict | None


def _target(conn, ref, *, crystal=None, revision: uuid.UUID | None = None) -> Target:
    """My record for ref (mine, or the cloud record of a pair: then its own version) and the pair the action is
    about: of this cloud crystal, or the one whose cloud row holds revision, or the most important one."""
    record_id = _record(conn, ref)
    items = store.record_facts(conn, record_id)
    mine = record_id
    if items and all(f.own.atom != record_id for f in items):
        mine = items[0].own.atom
    items = [f for f in items if f.own.atom == mine]
    chosen = None
    if crystal is not None:
        chosen = next((f for f in items if str(f.pair.crystal) == str(crystal)), None)
    elif revision is not None:
        holder = conn.execute("SELECT atom_id FROM atom_revision WHERE id = %(r)s OR origin = %(r)s LIMIT 1",
                              {"r": revision}).fetchone()
        chosen = next((f for f in items if holder and f.cloud is not None and f.cloud.atom == holder[0]), None)
    if chosen is None and items:
        chosen = next((f for f in items if f.pair.different is None), items[0])
    row = conn.execute("SELECT a.crystal, a.status, c.id, c.payload FROM atom a LEFT JOIN atom_current c "
                       "ON c.atom_id = a.id WHERE a.id = %s", (mine,)).fetchone()
    if row is None:
        raise VersionError(f"no record atm:{mine}", code="not_found", status=404)
    if store.is_cloud(conn, row[0]):
        raise VersionError("this record is in a cloud crystal and has no own version here: «Вести свою версию» "
                           "makes one", code="no_own_version")
    return Target(mine, chosen, row[0], row[1], row[2], row[3])


def _dot(conn, revision: uuid.UUID) -> dict:
    row = conn.execute("SELECT r.id, r.atom_id, coalesce(r.origin, r.id), r.payload, r.review_state, a.status, "
                       "a.crystal FROM atom_revision r JOIN atom a ON a.id = r.atom_id "
                       "WHERE r.id = %(r)s OR r.origin = %(r)s ORDER BY (r.id = %(r)s) DESC LIMIT 1",
                       {"r": revision}).fetchone()
    if row is None:
        raise VersionError(f"no revision {revision}", code="not_found", status=404)
    return {"id": row[0], "atom": row[1], "wire": row[2], "payload": row[3], "review_state": row[4],
            "status": row[5], "crystal": row[6]}


def _check_head(t: Target, head) -> None:
    if t.own_head is None or str(t.own_head) != str(head):
        raise VersionError("a new change came while you were looking: look again", code="version_moved")


def _lock(conn, mine: uuid.UUID) -> datetime:
    return records._lock(conn, "atom", mine)


def _write(conn, t: Target, body: dict, *, agent: str, reason: str, parents, status: str | None,
           cs: uuid.UUID | None = None, at: datetime | None = None) -> records.Revision:
    """A new revision of my record with this body, in the open transaction (the record is locked)."""
    at = at or records._now()
    if cs is None:
        cs = records._new_changeset(conn, agent=agent, activity=None, reason=reason, state="approved",
                                    check_report=None, at=at)
    keep = status if status != t.own_status else None
    plan = records._Planned(records.Item("atom", body, t.mine, status=keep, parents=tuple(parents)), t.mine,
                            f"atm:{t.mine}", new=False, crystal=t.own_crystal)
    try:
        records._prepare_body(conn, plan, {})
        rev = records._write_revision(conn, plan, cs, agent, reason, at)
    except records.RecordError as e:
        raise VersionError(f"the result does not pass the check of its kind: {e}", code="template_check",
                           status=422) from None
    from .. import review
    review.close_stale(conn, "atom", t.mine, at=at)
    return rev


def _result(t: Target, rev: records.Revision | None, answer_id, *, status=None, cs=None, **extra) -> dict:
    return {"ref": f"atm:{t.mine}", "revision": rev.n if rev else None,
            "revision_id": str(rev.revision_id) if rev else None,
            "changeset_id": str(cs) if cs else None, "answer": str(answer_id) if answer_id else None,
            "status": status, **extra}


def _changeset_of(conn, revision_id) -> uuid.UUID | None:
    row = conn.execute("SELECT changeset_id FROM atom_revision WHERE id = %s", (revision_id,)).fetchone()
    return row[0] if row else None


# --- take («Обновить мою», «Взять эту») ---

def take(conn: psycopg.Connection, ref, body, *, agent: str, objects=None) -> dict:
    """A new revision of my record with the body of the chosen dot; my previous text stays a dot."""
    _person(agent)
    body = body or {}
    rev_id, head = _uuid(body.get("revision"), "revision"), _uuid(body.get("head"), "head")
    with conn.transaction():
        t = _target(conn, ref, revision=rev_id)
        _lock(conn, t.mine)
        t = _target(conn, ref, revision=rev_id)
        _check_head(t, head)
        dot = _dot(conn, rev_id)
        mine_dot = dot["atom"] == t.mine
        if not mine_dot and (t.facts is None or t.facts.cloud is None or dot["atom"] != t.facts.cloud.atom):
            raise VersionError("this revision is neither yours nor of a version of this record", code="not_found",
                               status=404)
        if t.own_status in store.RETIRED:
            raise VersionError("your record is retired: bring it back first", code="own_retired")
        written = _own_body(dot["payload"], t.own_payload or {}, {} if mine_dot else _cloud_to_own(conn, dot["payload"]))
        issues = template_issues(conn, t.mine, written, t.own_crystal)
        if issues:
            raise VersionError("the taken text does not pass the check of its kind: " + "; ".join(issues[:3]),
                               code="template_check", status=422)
        status = t.own_status if mine_dot else lower(t.own_status, dot["status"])
        reason = f"versions: take {dot['wire']} into atm:{t.mine}"
        rev = _write(conn, t, written, agent=agent, reason=reason, parents=[t.own_head, dot["wire"]], status=status)
        answer_id = None
        if not mine_dot:
            keys = store.Keys(conn)
            keys.prepare([dot["payload"]])
            answer_id = store.answer(conn, t.facts.pair, "update", agent=agent, seen_key=keys.key(dot["payload"]),
                                     seen_revision=dot["wire"], seen_body=dot["payload"], mine_before=t.own_head,
                                     mine_after=rev.revision_id)
            _copy_vectors(conn, dot["id"], rev.revision_id)
        cs = _changeset_of(conn, rev.revision_id) if rev.created else None
    return _result(t, rev, answer_id, status=status, cs=cs)


def _copy_vectors(conn, source: uuid.UUID, target: uuid.UUID) -> None:
    """A written body that equals the taken one gets its vectors: the same text hash is copied, not computed."""
    conn.execute("INSERT INTO embedding (target, revision_id, model_id, dims, text_hash, vec, created_at) "
                 "SELECT e.target, %(new)s, e.model_id, e.dims, e.text_hash, e.vec, now() FROM embedding e "
                 "WHERE e.target = 'atom' AND e.revision_id = %(old)s ON CONFLICT DO NOTHING",
                 {"new": target, "old": source})


# --- merge ---

def _merge_inputs(conn, t: Target, with_rev: uuid.UUID) -> tuple[dict | None, dict, dict, dict]:
    """(base, own, other, dot) for merging my version with the dot with_rev."""
    dot = _dot(conn, with_rev)
    f = t.facts
    if f is None or f.cloud is None or dot["atom"] != f.cloud.atom:
        raise VersionError("this revision is not of a version of this record", code="not_found", status=404)
    other = _own_body(dot["payload"], t.own_payload or {}, _cloud_to_own(conn, dot["payload"]))
    base = f.base_body
    if base is not None:
        base = _own_body(base, t.own_payload or {}, _cloud_to_own(conn, base))
    return base, t.own_payload or {}, other, dot


def _place_json(p: merge3_.Place) -> dict:
    path = p.path                       # the id is the whole path; its ~digest part is not a name
    field_, _, rest = path.rsplit("~", 1)[0].partition(".")
    slot, part = None, None
    if rest:
        slot, _, units = rest.partition("@")
        if units:
            try:
                part = int(units.split("-", 1)[0].split("~", 1)[0])
            except ValueError:
                part = None
    as_text = (lambda v: v if isinstance(v, str) or v is None else json.dumps(v, ensure_ascii=False))
    return {"id": path, "field": field_ or path, "slot": slot or None, "part": part, "base": as_text(p.base),
            "mine": as_text(p.own), "other": as_text(p.cloud), "both_allowed": p.text}


def merge_preview(conn: psycopg.Connection, ref, body, *, agent: str, objects=None) -> dict:
    """VersionMergePreview: what merging my version with another would give; nothing is written."""
    _person(agent)
    from . import view
    with_rev = _uuid((body or {}).get("with"), "with")
    t = _target(conn, ref, revision=with_rev)
    base, own, other, dot = _merge_inputs(conn, t, with_rev)
    result = merge3_.merge3(base, own, other, renames_own=t.facts.renames_own, renames_cloud=t.facts.renames_cloud)
    status = lower(t.own_status, dot["status"])
    return {"base": view.point(conn, t.facts.base_revision) if base is not None and t.facts.base_revision else None,
            "digest": result.digest, "heads": {"mine": str(t.own_head), "other": str(dot["id"])},
            "joined": _joined(base, own, other, result), "places": [_place_json(p) for p in result.places],
            "result": {"payload": result.body, "changes": view.changes(conn, own, result.body)},
            "status": status, "exposes": view.exposure(conn, t.own_crystal, dot["crystal"], agent=agent)}


def _joined(base, own, other, result: merge3_.Merge) -> int:
    """Places that joined by themselves: top-level parts that differ between own and other and are not places."""
    open_fields = {p.path.split(".", 1)[0].split("[", 1)[0] for p in result.places}
    return sum(1 for k in set(own) | set(other) if own.get(k) != other.get(k) and k not in open_fields
               and k not in OWN_FIELDS)


def _merge_error(e: "merge3_.MergeError") -> VersionError:
    code = getattr(e, "code", None) or "bad_request"
    return VersionError(str(e), code=code, status=409 if code == "version_moved" else 400)


def merge(conn: psycopg.Connection, ref, body, *, agent: str, objects=None) -> dict:
    """Merge another version into mine: one revision with two parents, choices for every place."""
    _person(agent)
    body = body or {}
    with_rev = _uuid(body.get("with"), "with")
    heads = body.get("heads") or {}
    choices = body.get("choices") or []
    if not isinstance(choices, list):
        raise VersionError("choices: a list is required", code="bad_request", status=400)
    picked: dict[str, Any] = {}
    for c in choices:
        if not isinstance(c, dict) or not isinstance(c.get("id"), str) or c.get("take") not in (*MODEL_TO_PLACE, "text"):
            raise VersionError("choices: {id, take: mine | other | both | text, text}", code="bad_request", status=400)
        picked[c["id"]] = {"write": c.get("text", "")} if c["take"] == "text" else MODEL_TO_PLACE[c["take"]]
    with conn.transaction():
        t = _target(conn, ref, revision=with_rev)
        _lock(conn, t.mine)
        t = _target(conn, ref, revision=with_rev)
        _check_head(t, heads.get("mine"))
        base, own, other, dot = _merge_inputs(conn, t, with_rev)
        if str(heads.get("other")) != str(dot["id"]):
            raise VersionError("a new change came while you were looking: look again", code="version_moved")
        try:
            if picked:              # the choices were made on the texts the digest names (merge.merge_chosen)
                result = merge3_.merge_chosen(base, own, other, choices=picked, digest=body.get("digest"),
                                              renames_own=t.facts.renames_own, renames_cloud=t.facts.renames_cloud)
            else:
                result = merge3_.merge3(base, own, other, renames_own=t.facts.renames_own,
                                        renames_cloud=t.facts.renames_cloud)
        except merge3_.MergeError as e:
            raise _merge_error(e) from None
        if not result.done:
            raise VersionError(f"choose in every place: {len(result.places)} left", code="choice_missing",
                               status=400, places=[p.path for p in result.places])
        issues = template_issues(conn, t.mine, result.body, t.own_crystal)
        if issues:
            raise VersionError("the merged text does not pass the check of its kind: " + "; ".join(issues[:3]),
                               code="template_check", status=422)
        status = lower(t.own_status, dot["status"])
        rev = _write(conn, t, result.body, agent=agent, reason=f"versions: merge {dot['wire']} into atm:{t.mine}",
                     parents=[t.own_head, dot["wire"]], status=status)
        keys = store.Keys(conn)
        keys.prepare([dot["payload"]])
        answer_id = store.answer(conn, t.facts.pair, "merge", agent=agent, seen_key=keys.key(dot["payload"]),
                                 seen_revision=dot["wire"], seen_body=dot["payload"], mine_before=t.own_head,
                                 mine_after=rev.revision_id)
        cs = _changeset_of(conn, rev.revision_id) if rev.created else None
    return _result(t, rev, answer_id, status=status, cs=cs)


# --- keep, different ---

def keep(conn: psycopg.Connection, ref, body, *, agent: str, objects=None) -> dict:
    """«Оставить мою»: the shown cloud text becomes the base; my record is not touched."""
    _person(agent)
    with_rev = _uuid((body or {}).get("with"), "with")
    with conn.transaction():
        t = _target(conn, ref, revision=with_rev)
        f = t.facts
        if f is None or f.cloud is None or f.cloud.revision is None:
            raise VersionError("this record has no version to keep yours against", code="not_found", status=404)
        if str(f.cloud.revision) != str(with_rev) and str(f.cloud.wire_revision) != str(with_rev):
            raise VersionError("a new change came while you were looking: look again", code="version_moved")
        answer_id = store.answer(conn, f.pair, "keep", agent=agent, seen_key=f.cloud.key,
                                 seen_revision=f.cloud.wire_revision, seen_body=f.cloud.payload,
                                 mine_before=t.own_head, mine_after=t.own_head)
    return _result(t, None, answer_id, status=None)


def different(conn: psycopg.Connection, ref, body, *, agent: str, objects=None) -> dict:
    """«Это разные записи»: the pair is marked for good (state 0); undo clears it."""
    _person(agent)
    crystal = (body or {}).get("crystal")
    with conn.transaction():
        t = _target(conn, ref, crystal=crystal)
        f = t.facts
        if f is None or str(f.pair.crystal) != str(crystal):
            raise VersionError("this record has no version in that crystal", code="not_found", status=404)
        conn.execute("UPDATE version_pair SET different = coalesce(different, clock_timestamp()) WHERE id = %s",
                     (f.pair.id,))
        answer_id = store.answer(conn, f.pair, "different", agent=agent, mine_before=t.own_head,
                                 mine_after=t.own_head)
    return _result(t, None, answer_id, status=None)


# --- own («Вести свою версию») ---

def own(conn: psycopg.Connection, ref, body, *, agent: str, objects=None) -> dict:
    """An own record in a personal crystal with the text of a dot of a cloud record, paired at once."""
    _person(agent)
    from .. import api, crystals
    body = body or {}
    cloud_id = _record(conn, ref)
    row = conn.execute("SELECT a.crystal, a.status, c.id, coalesce(r.origin, r.id), c.payload FROM atom a "
                       "JOIN atom_current c ON c.atom_id = a.id JOIN atom_revision r ON r.id = c.id WHERE a.id = %s", (cloud_id,)).fetchone()
    if row is None:
        raise VersionError(f"no record {ref}", code="not_found", status=404)
    cloud_crystal, cloud_status, head, wire_head, head_body = row
    if not store.is_cloud(conn, cloud_crystal):
        raise VersionError("only a record of a cloud crystal gets an own version", code="not_cloud")
    dot = _dot(conn, _uuid(body["from"], "from")) if body.get("from") else \
        {"id": head, "wire": wire_head, "payload": head_body, "atom": cloud_id, "status": cloud_status}
    if dot["atom"] != cloud_id:
        raise VersionError("this revision is not of this record", code="not_found", status=404)
    target = uuid.UUID(str(body["crystal"])) if body.get("crystal") else crystals.main_id(conn)
    if target is None or store.is_cloud(conn, target):
        raise VersionError("an own version goes into a personal crystal, not a cloud one", code="cloud_target")
    crystals.require_active(conn, target)
    wire = conn.execute("SELECT coalesce(origin, id) FROM atom WHERE id = %s", (cloud_id,)).fetchone()[0]
    existing = conn.execute("SELECT p.mine, a.status FROM version_pair p JOIN atom a ON a.id = p.mine "
                            "WHERE p.cloud = %s AND a.crystal = %s AND a.status = ANY(%s) ORDER BY p.created_at LIMIT 1",
                            (cloud_id, target, list(store.LIVE))).fetchone()
    if existing:
        return {"ref": f"atm:{existing[0]}", "created": False, "revision": None, "revision_id": None,
                "changeset_id": None, "answer": None, "status": existing[1]}
    payload, _ = api._copy_body(conn, dot["payload"], target)
    payload = _map_refs(payload, _cloud_to_own(conn, payload))
    status = lower("verified", dot["status"]) if dot["status"] in store.LIVE else "needs_review"
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 17))", (f"own atm:{cloud_id} {target}",))
        try:
            done = api.submit(conn, objects, None, agent=agent,
                              proposals=[{"target": "atom", "payload": payload}], crystal=str(target),
                              reason=f"versions: own version of atm:{cloud_id}", person_status=status, quotes="soft")
        except api.CheckRejected as e:
            raise VersionError(f"the text does not pass the check of its kind here: {e}", code="template_check",
                               status=422) from None
        mine = uuid.UUID(done["records"][0]["ref"].split(":", 1)[1])
        pair = store.make_pair(conn, mine, cloud_crystal, wire, cloud_id, "own")
        keys = store.Keys(conn)
        keys.prepare([dot["payload"]])
        made = conn.execute("SELECT id, n, changeset_id FROM atom_current WHERE atom_id = %s", (mine,)).fetchone()
        answer_id = store.answer(conn, pair, "own", agent=agent, seen_key=keys.key(dot["payload"]),
                                 seen_revision=dot["wire"], seen_body=dot["payload"], mine_after=made[0])
        _copy_vectors(conn, dot["id"], made[0])
        final = conn.execute("SELECT status FROM atom WHERE id = %s", (mine,)).fetchone()[0]
    return {"ref": f"atm:{mine}", "created": True, "revision": made[1], "revision_id": str(made[0]),
            "changeset_id": str(made[2]), "answer": str(answer_id), "status": final}


# --- send («Отправить мою версию»): the outgoing body of amemo/outgoing.py, a proposal on the server ---

SEND_OFF = {"private_record": "private", "private_mark": "private", "personal_reference": "private",
            "person_record": "person", "no_record": "private"}


def _own_to_cloud(conn, body: Mapping, crystal: uuid.UUID) -> dict[str, str]:
    """Own records named in a body that have a version in this cloud crystal: own id → the cloud row's id."""
    from .. import canon
    ids = set()
    for m in canon.CANON_REF.finditer(json.dumps(body, ensure_ascii=False)):
        try:
            ids.add(str(uuid.UUID(m.group(2))))
        except ValueError:
            pass
    if not ids:
        return {}
    return {str(m): str(c) for m, c in conn.execute(
        "SELECT mine, cloud FROM version_pair WHERE mine = ANY(%s::uuid[]) AND crystal = %s AND cloud IS NOT NULL "
        "AND different IS NULL", (sorted(ids), crystal))}


@dataclass
class Outgoing:
    t: Target
    facts: PairFacts
    crystal: uuid.UUID
    item: dict                   # outgoing.build: body, refused, new_tags, files, mentions, digest
    blocked: str | None
    remote: Any


def _outgoing(conn, ref, crystal) -> Outgoing:
    """My version as it would leave for the cloud crystal: my text with the cloud row's own fields (key,
    provenance, confidence, its visibility), references to my records turned into their cloud rows, built by
    amemo/outgoing.py — the same function for the preview and the sending. blocked — why it cannot leave now, as
    RecordVersions.send_off names it (a private mark, a record about a person, a reader, no connection)."""
    from .. import outgoing, sync
    cid, _ = store.require_cloud(conn, crystal)
    t = _target(conn, ref, crystal=cid)
    f = t.facts
    if f is None or f.cloud is None or f.cloud.payload is None or str(f.pair.crystal) != str(cid):
        raise VersionError("this record has no version in that cloud crystal: publish it instead", code="not_found",
                           status=404)
    mine = t.own_payload or {}
    body = _own_body(mine, f.cloud.payload, _own_to_cloud(conn, mine, cid))
    item = outgoing.build(conn, t.mine, crystal=cid, payload=body)
    if (mine.get("scope") or {}).get("visibility") == "private" and "private_record" not in item["refused"]:
        item["refused"].append("private_record")          # my private mark counts, not the cloud's visibility
    blocked = next((SEND_OFF[c] for c in item["refused"] if c in SEND_OFF), None)
    remote = sync.by_crystal(conn, cid)
    if blocked is None:
        if remote is None or not remote.sync or remote.state in sync.STOPPED:
            blocked = "offline"
        elif remote.role == "reader":
            blocked = "reader"
    return Outgoing(t, f, cid, item, blocked, remote)


def _server_state(conn, out: Outgoing) -> tuple[dict, Any]:
    """GET /sync/state of the server, which must take proposals; no connection — needs_connection."""
    from .. import sync, sync_docs
    transport = sync.transport_for(conn, out.remote.name)
    try:
        state_ = sync._state(conn, out.remote, transport)
    except sync.SyncError as e:
        if e.state == "offline":
            raise VersionError("sending a version needs a connection: nothing is queued", code="needs_connection",
                               status=409) from None
        raise
    from psycopg.types.json import Jsonb
    conn.execute("INSERT INTO meta (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE SET value = "
                 "EXCLUDED.value", (f"versions_features:{out.crystal}", Jsonb(list(state_.get("features") or []))))
    try:
        sync_docs.require_feature(state_, "propose")
    except sync_docs.ServerTooOld as e:
        raise VersionError(str(e), code="old_server", status=409) from None
    if state_.get("role") == "reader":
        raise VersionError("a reader does not send versions", code="reader_cannot_send", status=403)
    return state_, transport


def send_preview(conn: psycopg.Connection, ref, body, *, agent: str, objects=None) -> dict:
    """VersionSendPreview: exactly the body that would leave, its digest, what changes for others, and what
    blocks it. Nothing leaves and nothing is written."""
    from . import view
    _person(agent)
    out = _outgoing(conn, ref, (body or {}).get("crystal"))
    if out.blocked is None:
        try:
            _server_state(conn, out)
        except VersionError as e:
            out.blocked = {"needs_connection": "offline", "old_server": "old_server",
                           "reader_cannot_send": "reader"}.get(e.code)
            if out.blocked is None:
                raise
    item = out.item
    only = conn.execute("SELECT count(*) FROM atom_revision WHERE atom_id = %s AND id <> %s",
                        (out.t.mine, out.t.own_head)).fetchone()[0]
    return {"crystal": view._crystal(conn, out.crystal), "digest": _digest(item), "body": item["body"],
            "changes": view.changes(conn, out.facts.cloud.payload, item["body"]), "new_tags": item["new_tags"],
            "files": [f["name"] or f["object"] for f in item["files"]],
            "mentions": [{"label": m["label"] or m["ref"], "ref": m["ref"]} for m in item["mentions"] + item.get(
                "references", [])],
            "blocked": out.blocked, "only_yours": only}


def _digest(item: dict) -> str:
    from .. import outgoing
    return outgoing.batch_digest([item])


def send(conn: psycopg.Connection, ref, body, *, agent: str, objects=None) -> dict:
    """Send my version as a proposal: it waits for a member's decision on the server whatever its base, and
    neither my record nor the cloud copy changes here except by the exchange. Only with a connection: nothing is
    queued. The click carries the digest of the preview; another body leaves nothing (digest_mismatch)."""
    from .. import outgoing, sync
    _person(agent)
    body = body or {}
    head = _uuid(body.get("head"), "head")
    out = _outgoing(conn, ref, body.get("crystal"))
    if out.blocked == "offline":
        raise VersionError("sending a version needs a connection: nothing is queued", code="needs_connection",
                           status=409)
    if out.blocked == "reader":
        raise VersionError("a reader does not send versions", code="reader_cannot_send", status=403)
    try:
        outgoing.require_allowed([out.item])
    except outgoing.Refused as e:
        raise VersionError(str(e), code="send_refused", status=409, reason=e.code) from None
    try:
        outgoing.require_digest(body.get("digest"), [out.item])
    except outgoing.Refused:
        raise VersionError("the text changed after the preview: look at it again before sending",
                           code="digest_mismatch", status=409) from None
    _check_head(out.t, head)
    state_, transport = _server_state(conn, out)
    from ..sync_ids import Ids
    remote, f = out.remote, out.facts
    ids = Ids(conn, remote.id, remote.crystal)
    n = conn.execute("SELECT max(n) FROM atom_revision WHERE atom_id = %s", (f.cloud.atom,)).fetchone()[0] or 0
    proposal = uuid7()
    unit = {"id": str(uuid7()), "reason": "a proposed version",
            "records": [{"id": str(ids.record_wire(f.cloud.atom)), "revision": str(proposal), "n": n + 1,
                         "payload": ids.body_out(out.item["body"]), "propose": True,
                         "parent": str(f.cloud.wire_revision)}]}
    offered = state_.get("ontology")
    try:
        answer = sync._call(transport, "POST", "/api/v1/sync/push", json_body={
            "format": sync.FORMAT, "base": str(remote.base), "crystal": str(remote.crystal), "units": [unit],
            **({"ontology": {k: offered[k] for k in ("digest", "generation")}} if offered else {})})
    except sync.SyncError as e:
        if e.state == "offline":
            raise VersionError("sending a version needs a connection: nothing is queued", code="needs_connection",
                               status=409) from None
        raise VersionError(str(e), code="send_refused", status=409, reason=e.code) from None
    got = next((u for u in (sync._format(answer.json()).get("units") or []) if u.get("id") == unit["id"]), None)
    if got is None or got.get("state") != "accepted":
        issues = ((got or {}).get("report") or {}).get("issues") or []
        raise VersionError("the server did not take the version: " + "; ".join(
            str(i.get("message")) for i in issues[:3]), code="send_refused", status=409,
            reason=(issues[0].get("code") if issues else "rejected"))
    try:                                       # the proposal comes into the copy at once; a failure waits
        sync.pull(conn, remote.name, transport, store=objects)
    except sync.SyncError:
        pass
    with conn.transaction():
        # seen_key — the cloud text my version was made against (the base stays it while the proposal waits);
        # seen_revision — the proposal itself, so its outcome moves the base without a question (store.settle_sent)
        answer_id = store.answer(conn, f.pair, "send", agent=agent, seen_key=f.cloud.key,
                                 seen_revision=proposal, seen_body=f.cloud.payload, mine_before=out.t.own_head,
                                 mine_after=out.t.own_head)
    item = conn.execute("SELECT coalesce(i.origin, i.id) FROM review_item i JOIN atom_revision r "
                        "ON r.id = i.atom_revision_id WHERE coalesce(r.origin, r.id) = %s ORDER BY i.created_at DESC "
                        "LIMIT 1", (proposal,)).fetchone()
    return {"ref": f"atm:{out.t.mine}", "revision": None, "revision_id": None, "changeset_id": None,
            "answer": str(answer_id), "status": out.t.own_status, "proposal": str(item[0]) if item else None}


# --- answers to a proposal waiting on the server (a review item «divergence» with details.proposal) ---

PROPOSAL_ANSWERS = {"accept": "confirmed", "take": "confirmed", "branch": "refuted"}


def _remote_of_item(conn, item_id: uuid.UUID):
    """The connection of the cloud crystal that holds the item here (None on the server itself)."""
    from .. import sync
    row = conn.execute("SELECT a.crystal FROM review_item i JOIN atom a ON a.id = i.record_id WHERE i.id = %s",
                       (item_id,)).fetchone()
    return sync.by_crystal(conn, row[0]) if row else None


def _proposal_item(conn, ref, item_id) -> dict:
    from .. import review
    iid = _uuid(item_id, "id")
    record_id = _record(conn, ref)
    row = conn.execute(f"{review._ITEM} WHERE ri.id = %s", (iid,)).fetchone()
    item = review._row(row) if row else None
    if item is None or str(item["record_id"]) != str(record_id) or item["reason"] != "divergence" \
            or (item["details"] or {}).get("proposal") is not True:
        raise VersionError(f"no proposal {iid} of this record", code="not_found", status=404)
    return item


def _forward(conn, remote, path: str, body, *, agent: str, objects=None) -> dict:
    from .. import api, sync
    try:
        out = sync.forward(conn, remote, "POST", path, body, agent=agent)
    except sync.SyncError as e:
        raise VersionError(str(e), code=e.code or "refused", status=e.status or 409) from None
    api._catch_up(conn, remote, objects)
    return out


def proposal_preview(conn: psycopg.Connection, ref, item, *, agent: str, principal=None, objects=None) -> dict:
    """VersionMergePreview of accepting a proposal: merged with the main version of now from the revision it was
    based on (part 4, review._take_divergent does the same when it writes). On a member's amemo the server
    answers."""
    from .. import review, verbatim
    from . import view
    _person(agent)
    it = _proposal_item(conn, ref, item)
    remote = _remote_of_item(conn, it["id"])
    if remote is not None:
        return _forward(conn, remote, f"/api/v1/records/atm:{it['record_id']}/versions/proposals/{it['id']}/preview",
                        {}, agent=agent, objects=objects)
    record_id = it["record_id"]
    proposal = conn.execute("SELECT payload FROM atom_revision WHERE id = %s", (it["revision_id"],)).fetchone()[0]
    exact = verbatim.overlay(conn, "atom", it["revision_id"], proposal)
    current = conn.execute("SELECT c.id, c.payload, a.status, a.crystal FROM atom_current c JOIN atom a "
                           "ON a.id = c.atom_id WHERE c.atom_id = %s", (record_id,)).fetchone()
    own = verbatim.overlay(conn, "atom", current[0], current[1])
    base = review._base_body(conn, "atom", record_id, it["details"] or {})
    base_id = (it["details"] or {}).get("base_revision_id")
    result = merge3_.merge3(base, own, exact, renames_own=store.renames_after(conn, record_id, base_id))
    removes = view.changes(conn, own, merge3_.take_whole(own, exact))
    return {"base": view.point(conn, uuid.UUID(base_id)) if base_id else None, "digest": result.digest,
            "heads": {"mine": str(current[0]), "other": str(it["revision_id"])},
            "joined": _joined(base, own, exact, result), "places": [_place_json(p) for p in result.places],
            "result": {"payload": result.body, "changes": view.changes(conn, own, result.body)},
            "status": current[2], "exposes": {"chats": [], "catalyst": False},
            "take_whole": [c for c in removes if c["kind"] != "text" or c["from"]]}


def proposal_answer(conn: psycopg.Connection, ref, item, body, *, agent: str, principal=None,
                    objects=None) -> dict:
    """accept — merge it with the main version of now (choices for every place); take — «Взять целиком»;
    branch — «Оставить веткой» (declined, the text stays); withdraw — the author or an administrator takes it
    back. On a member's amemo the server answers; the copy catches up at once."""
    from .. import api, review
    _person(agent)
    body = body or {}
    answer = body.get("answer")
    if answer not in (*PROPOSAL_ANSWERS, "withdraw"):
        raise VersionError("answer: accept, take, branch or withdraw", code="bad_request", status=400)
    it = _proposal_item(conn, ref, item)
    heads = body.get("heads") or {}
    current = conn.execute("SELECT id FROM atom_current WHERE atom_id = %s", (it["record_id"],)).fetchone()
    if answer in ("accept", "take") and heads.get("mine") is not None and current is not None \
            and str(heads["mine"]) != str(current[0]):
        raise VersionError("the main version moved since the preview: look again", code="version_moved")
    remote = _remote_of_item(conn, it["id"])
    if remote is not None:
        _forward(conn, remote, f"/api/v1/records/atm:{it['record_id']}/versions/proposals/{it['id']}", body,
                 agent=agent, objects=objects)
    elif answer == "withdraw":
        person = getattr(principal, "person", None)
        admin = principal is None or getattr(principal, "role", None) == "admin"
        try:
            review.withdraw(conn, it["id"], agent=agent, person=person, admin=admin)
        except review.ReviewError as e:
            raise VersionError(str(e), code=e.code, status=403 if e.code == "forbidden" else 409) from None
    else:
        choices = {}
        for c in body.get("choices") or []:
            if not isinstance(c, dict) or not isinstance(c.get("id"), str) or c.get("take") not in (*MODEL_TO_PLACE,
                                                                                                    "text"):
                raise VersionError("choices: {id, take: mine | other | both | text, text}", code="bad_request",
                                   status=400)
            choices[c["id"]] = {"write": c.get("text", "")} if c["take"] == "text" else MODEL_TO_PLACE[c["take"]]
        if answer == "accept" and choices:      # the choices were made on the texts the digest names
            shown = proposal_preview(conn, ref, it["id"], agent=agent, principal=principal, objects=objects)
            if body.get("digest") != shown["digest"]:
                raise VersionError("the versions changed since the places were shown", code="version_moved")
        try:
            api.review_resolve(conn, it["id"], agent=agent, outcome=PROPOSAL_ANSWERS[answer],
                               choices=choices if answer == "accept" else None, whole=answer == "take")
        except review.ReviewError as e:
            raise VersionError(str(e), code="choice_missing" if e.code == "merge_places" else e.code,
                               status=400 if e.code == "merge_places" else 409, **e.extra) from None
    now = conn.execute("SELECT c.id, c.n, c.changeset_id, a.status FROM atom_current c JOIN atom a "
                       "ON a.id = c.atom_id WHERE c.atom_id = %s", (it["record_id"],)).fetchone()
    return {"ref": f"atm:{it['record_id']}", "revision": now[1] if now else None,
            "revision_id": str(now[0]) if now else None, "changeset_id": None, "answer": None,
            "status": now[3] if now else None, "proposal": str(it["id"])}


# --- undo ---

def undo(conn: psycopg.Connection, body, *, agent: str) -> dict:
    """One click takes back one action: a changeset (all changesets of its bulk run), an answer, or a pairing."""
    _person(agent)
    body = body or {}
    if body.get("changeset"):
        return _undo_changeset(conn, _uuid(body["changeset"], "changeset"), agent=agent)
    if body.get("answer"):
        return _undo_answer(conn, _uuid(body["answer"], "answer"), agent=agent)
    if body.get("pairing"):
        return _undo_pairing(conn, _uuid(body["pairing"], "pairing"))
    raise VersionError("give changeset, answer or pairing", code="bad_request", status=400)


def _undo_changeset(conn, cs: uuid.UUID, *, agent: str) -> dict:
    row = conn.execute("SELECT reason FROM changeset WHERE id = %s", (cs,)).fetchone()
    if row is None or not (row[0] or "").startswith("versions"):
        raise VersionError(f"{cs} is not an action about versions", code="not_found", status=404)
    reason = row[0]
    sets = [cs]
    if reason.startswith(RUN_MARK):
        run = reason.split(":", 1)[0]
        sets = [r[0] for r in conn.execute("SELECT id FROM changeset WHERE reason LIKE %s ORDER BY created_at DESC",
                                           (run.replace("%", "") + ":%",))]
    undone = skipped = 0
    for one in sets:
        revisions = [r[0] for r in conn.execute("SELECT id FROM atom_revision WHERE changeset_id = %s", (one,))]
        out = records.revert(conn, one, agent=agent, reason=f"undo of {reason[:80]}")
        with conn.transaction():
            answers = [r[0] for r in conn.execute(
                "SELECT id FROM version_answer WHERE mine_after = ANY(%s::uuid[]) AND undone_at IS NULL",
                (revisions,))]
            store.undo_answers(conn, answers)
        undone += len(out["restored"]) + len(out["retired"]) + len(out["declined"])
        skipped += len(out["skipped"])
    return {"undone": undone, "skipped": skipped}


def _undo_answer(conn, answer_id: uuid.UUID, *, agent: str) -> dict:
    row = conn.execute("SELECT pair, answer, mine_after, undone_at FROM version_answer WHERE id = %s",
                       (answer_id,)).fetchone()
    if row is None:
        raise VersionError(f"no answer {answer_id}", code="not_found", status=404)
    pair, kind, after, undone_at = row
    if undone_at is not None:
        return {"undone": 0, "skipped": 0}
    if kind in ("update", "merge") and after is not None:
        cs = _changeset_of(conn, after)
        if cs is not None:
            return _undo_changeset(conn, cs, agent=agent)
    with conn.transaction():
        if kind == "different":
            conn.execute("UPDATE version_pair SET different = NULL WHERE id = %s", (pair,))
        store.undo_answers(conn, [answer_id])
    return {"undone": 1, "skipped": 0}


def _undo_pairing(conn, pairing: uuid.UUID) -> dict:
    row = conn.execute("SELECT value FROM meta WHERE key = %s", (f"versions_pairing:{pairing}",)).fetchone()
    if row is None:
        raise VersionError(f"no pairing {pairing}", code="not_found", status=404)
    with conn.transaction():
        n = conn.execute("DELETE FROM version_pair WHERE id = ANY(%s::uuid[]) AND found = 'equal'",
                         (row[0]["pairs"],)).rowcount
        conn.execute("DELETE FROM meta WHERE key = %s", (f"versions_pairing:{pairing}",))
    return {"undone": n, "skipped": len(row[0]["pairs"]) - n}


# --- bulk actions of a crystal ---

@dataclass
class Run:
    id: uuid.UUID
    crystal: uuid.UUID
    action: str
    stamp: str
    state: str = "running"
    done: int = 0
    skipped: int = 0
    total: int = 0
    changesets: list = field(default_factory=list)
    stop: threading.Event = field(default_factory=threading.Event)
    pairing: uuid.UUID | None = None

    def view(self) -> dict:
        return {"action": self.action, "state": self.state, "done": self.done, "skipped": self.skipped,
                "total": self.total, "changeset_id": str(self.changesets[0]) if self.changesets else None,
                "pairing": str(self.pairing) if self.pairing else None}


RUNS: dict[uuid.UUID, Run] = {}
_RUNS_LOCK = threading.Lock()


def crystal_apply(conn: psycopg.Connection, crystal, body, *, agent: str, pool=None) -> dict:
    """POST /crystals/{id}/versions: update, merge_sets, pair_equal, later, stop."""
    _person(agent)
    body = body or {}
    action = body.get("action")
    cid, _ = store.require_cloud(conn, crystal)
    if action == "later":
        with conn.transaction():
            store.set_later(conn, cid)
        return {"action": "later", "state": "done", "done": 0, "skipped": 0, "total": 0, "changeset_id": None,
                "pairing": None}
    if action == "stop":
        run = RUNS.get(cid)
        if run is not None and run.state == "running":
            run.stop.set()
            return {**run.view(), "action": "stop", "state": "stopped"}
        return {"action": "stop", "state": "stopped", "done": 0, "skipped": 0, "total": 0, "changeset_id": None,
                "pairing": None}
    if action not in ("update", "merge_sets", "pair_equal"):
        raise VersionError("action: update, merge_sets, pair_equal, later or stop", code="bad_request", status=400)
    at = store.stamp_time(body.get("stamp"))
    if action == "pair_equal":
        return _pair_equal(conn, cid, agent=agent)
    with _RUNS_LOCK:
        running = RUNS.get(cid)
        if running is not None and running.state == "running":
            if running.action == action:
                return running.view()
            raise VersionError(f"another action runs on this crystal ({running.action})", code="busy")
        # the same action with the same stamp continues the stopped run: one undo still takes all of it back
        run = running if running is not None and running.action == action and running.stamp == body.get("stamp") \
            and running.state == "stopped" else Run(uuid7(), cid, action, body["stamp"])
        run.state, run.stop = "running", threading.Event()
        RUNS[cid] = run
    if pool is None:
        _bulk(conn, run, at, agent=agent)
        return run.view()
    threading.Thread(target=_bulk_in_pool, args=(pool, run, at, agent), daemon=True,
                     name=f"versions-{action}").start()
    return run.view()


def _bulk_in_pool(pool, run: Run, at: datetime, agent: str) -> None:
    try:
        with pool.connection() as conn:
            _bulk(conn, run, at, agent=agent)
    except Exception:                       # noqa: BLE001 — the run ends; what is done stays done
        run.state = "stopped"


def _bulk(conn, run: Run, at: datetime, *, agent: str) -> None:
    """Write the run in changesets of BATCH records; a record that moved since the stamp, a retired one, one without
    a proven base, and one outside the template check is skipped and counted. No status is raised above
    needs_review, and no review item is made."""
    pairs = store.crystal_pairs(conn, run.crystal)
    wanted = "newer" if run.action == "update" else "sets_only"
    chosen = [f for f in store.facts(conn, pairs) if store.row_of(f) == wanted]
    run.total = run.done + len(chosen)
    for start in range(0, len(chosen), BATCH):
        if run.stop.is_set():
            run.state = "stopped"
            return
        batch = chosen[start:start + BATCH]
        with conn.transaction():
            made: list[uuid.UUID] = []
            reason = f"{RUN_MARK}{run.id}: {run.action} from crystal {run.crystal}"
            for f in batch:
                size = len(made)
                try:
                    with conn.transaction():
                        if not _bulk_one(conn, run, f, at, agent=agent, reason=reason, made=made):
                            run.skipped += 1
                except (VersionError, records.RecordError, psycopg.errors.DataError,
                        psycopg.errors.IntegrityError, psycopg.errors.RaiseException):
                    del made[size:]            # a changeset made inside the rolled back savepoint is gone too
                    run.skipped += 1
            run.changesets.extend(c for c in made if c not in run.changesets)
    run.state = "done"


def _bulk_one(conn, run: Run, f: PairFacts, at: datetime, *, agent: str, reason: str, made: list) -> bool:
    last = _lock(conn, f.own.atom)
    fresh = store.facts(conn, [f.pair])
    if not fresh:
        return False
    f = fresh[0]
    if store.moved_since(f, at) or store.row_of(f) != ("newer" if run.action == "update" else "sets_only") \
            or f.own.status in store.RETIRED or f.cloud is None or f.base_key is None:
        return False
    t = Target(f.own.atom, f, f.own.crystal, f.own.status, f.own.revision, f.own.payload)
    cloud_body = _own_body(f.cloud.payload, f.own.payload or {}, _cloud_to_own(conn, f.cloud.payload))
    if run.action == "update":
        body = cloud_body
    else:
        base = _own_body(f.base_body, f.own.payload or {}, {}) if f.base_body is not None else None
        result = merge3_.merge3(base, f.own.payload or {}, cloud_body, renames_own=f.renames_own,
                                renames_cloud=f.renames_cloud)
        if not result.done:
            return False
        body = result.body
    if template_issues(conn, t.mine, body, t.own_crystal):
        return False
    status = lower(lower(t.own_status, f.cloud.status), "needs_review")
    if not made:
        made.append(records._new_changeset(conn, agent=agent, activity=None, reason=reason, state="approved",
                                           check_report=None, at=max(records._now(), last or records._now())))
    rev = _write(conn, t, body, agent=agent, reason=reason, parents=[t.own_head, f.cloud.wire_revision],
                 status=status, cs=made[0], at=max(records._now(), last or records._now()))
    store.answer(conn, f.pair, "update" if run.action == "update" else "merge", agent=agent, seen_key=f.cloud.key,
                 seen_revision=f.cloud.wire_revision, seen_body=f.cloud.payload, mine_before=t.own_head,
                 mine_after=rev.revision_id)
    if run.action == "update":
        _copy_vectors(conn, f.cloud.revision, rev.revision_id)
    run.done += 1
    return True


def _pair_equal(conn, crystal: uuid.UUID, *, agent: str) -> dict:
    """«Считать одной записью»: pair the exactly equal records written separately; no text changes."""
    pairing = uuid7()
    with conn.transaction():
        made = []
        for mine, cloud in store.equal_candidates(conn, crystal):
            wire = conn.execute("SELECT coalesce(origin, id) FROM atom WHERE id = %s", (cloud,)).fetchone()[0]
            pair = store.make_pair(conn, mine, crystal, wire, cloud, "equal")
            f = store.facts(conn, [pair], histories=False)
            if f and f[0].cloud is not None:
                store.answer(conn, pair, "same", agent=agent, seen_key=f[0].cloud.key,
                             seen_revision=f[0].cloud.wire_revision, mine_before=f[0].own.revision,
                             mine_after=f[0].own.revision)
            made.append(str(pair.id))
        from psycopg.types.json import Jsonb
        conn.execute("INSERT INTO meta (key, value) VALUES (%s, %s)",
                     (f"versions_pairing:{pairing}", Jsonb({"crystal": str(crystal), "pairs": made})))
    return {"action": "pair_equal", "state": "done", "done": len(made), "skipped": 0, "total": len(made),
            "changeset_id": None, "pairing": str(pairing)}


__all__ = ["take", "merge", "merge_preview", "keep", "own", "different", "send", "send_preview", "undo",
           "crystal_apply", "proposal_preview", "proposal_answer", "states"]
