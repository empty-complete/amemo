"""Actions about versions (plan part 3, (c); decisions 7-10): update («Обновить мою», «Взять эту»), merge, keep,
own («Вести свою версию»), different, send, undo, and the bulk actions of a cloud crystal.

Every action is a person's click: the library refuses any other agent (person_required), the service routes are
person-only and off on a team server, and no MCP tool reaches them. No action raises a status: the record gets the
lower of its own status and the other version's (ORDER), a bulk action at most needs_review, and no action
makes a review item. Key, provenance, confidence, the private mark (scope.visibility) and the folder stay own.
Revisions are written like a tag rename (amemo/tags.py): revision by revision, a bulk action in changesets of 200,
stoppable and resumable; one undo takes back the whole action, its revisions and its answers.
"""
from __future__ import annotations

import hashlib
import json
import threading
import uuid
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

import psycopg

from .. import canon, cards, legacy_entities, records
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
OWN_FIELDS = store.OWN_FIELDS
ORDER = ("draft", "needs_review", "auto_verified", "verified")      # statuses by how checked they are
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
    """The lower of two statuses by how checked they are (ORDER); a retired status is never chosen here."""
    ranked = [s for s in (a, b) if s in ORDER]
    return min(ranked, key=ORDER.index) if ranked else a


# the bodies between the two sides are made by the store, one function for every caller (actions-6, actions-8)
_own_body = store.own_body
_map_refs = store.map_refs


def _cloud_to_own(conn, body: Mapping) -> dict[str, str]:
    return store.cloud_to_own(conn, body)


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


def _target(conn, ref, *, crystal=None, revision: uuid.UUID | None = None, settle: bool = True) -> Target:
    """My record for ref (mine, or the cloud record of a pair: then its own version) and the pair the action is
    about: of this cloud crystal, or the one whose cloud row holds revision, or the most important one. settle — an
    action first writes the pairs of the record and its silent answers (store.settle); a preview only reads."""
    record_id = _record(conn, ref)
    if settle:
        store.settle(conn, record=record_id)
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
    # a text written before 0029 goes on in the form of today: in its own form it has no kind, and no check passes it
    return {"id": row[0], "atom": row[1], "wire": row[2], "payload": legacy_entities.as_atom_payload(row[3]),
            "review_state": row[4], "status": row[5], "crystal": row[6]}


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
    plan = records._Planned(records.Item("atom", body, t.mine, status=keep, parents=list(parents)), t.mine,
                            f"atm:{t.mine}", new=False, crystal=t.own_crystal)
    try:
        records._prepare_body(conn, plan, {})
        same = records._unchanged(conn, plan)
        if same is not None:            # the text is the one I have: nothing is written, the status stays (actions-3)
            return records.Revision("atom", t.mine, same[0], same[1], plan.content_hash, created=False)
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
        if not mine_dot:
            # a cloud card holds no home-only field: the own ones stay (export-lists-0); an own older dot is whole
            written = cards.keep_home(t.own_payload or {}, written)
        issues = template_issues(conn, t.mine, written, t.own_crystal)
        if issues:
            raise VersionError("the taken text does not pass the check of its kind: " + "; ".join(issues[:3]),
                               code="template_check", status=422)
        status = t.own_status if mine_dot else lower(t.own_status, dot["status"])
        reason = f"versions: take {dot['wire']} into atm:{t.mine}"
        rev = _write(conn, t, written, agent=agent, reason=reason, parents=[t.own_head, dot["wire"]], status=status)
        answer_id = None
        if not mine_dot:
            answer_id = store.answer(conn, t.facts.pair, "update", agent=agent, mine_before=t.own_head,
                                     mine_after=rev.revision_id, **_seen_taken(conn, t.facts, dot))
            _copy_vectors(conn, dot["id"], rev.revision_id)
        elif rev.created:
            # an older text of mine taken back keeps its writer, marked as restored (lost/B11), in this transaction
            from ..catalyst import credits
            credits.copy(conn, rev.revision_id, dot["id"], restored=True)
        cs = _changeset_of(conn, rev.revision_id) if rev.created else None
    return _result(t, rev, answer_id, status=status, cs=cs)


def _copy_vectors(conn, source: uuid.UUID, target: uuid.UUID) -> None:
    """A written body that equals the taken one gets its vectors: the same text hash is copied, not computed."""
    conn.execute("INSERT INTO embedding (target, revision_id, model_id, dims, text_hash, vec, created_at) "
                 "SELECT e.target, %(new)s, e.model_id, e.dims, e.text_hash, e.vec, now() FROM embedding e "
                 "WHERE e.target = 'atom' AND e.revision_id = %(old)s ON CONFLICT DO NOTHING",
                 {"new": target, "old": source})


# --- merge ---

def _seen_taken(conn, f: PairFacts, dot: dict, history=None) -> dict:
    """What an answer that takes dot into my text keeps (decision 1): taken — the dot; seen — the main text my
    version is compared with from now on: the dot when it is the main head, the main revision a branch or an older
    dot was made from, and never a main text older than the one already seen."""
    history = store.dots(conn, f.cloud.atom) if history is None else history
    wire = store.seen_after(history, f.base_revision, dot["wire"]) or dot["wire"]
    keys = store.Keys(conn, crystal=f.pair.crystal)
    if str(wire) == str(f.base_revision) and f.base_key is not None:
        seen_key, seen_body = f.base_key, f.base_body
    else:
        shown = next((d.payload for d in history if str(d.wire) == str(wire)), None)
        if shown is None:
            wire, shown = dot["wire"], dot["payload"]
        keys.prepare([shown])
        seen_key, seen_body = keys.key(shown), shown
    return {"seen_key": seen_key, "seen_revision": wire, "seen_body": seen_body, "taken_revision": dot["wire"],
            "taken_body": dot["payload"]}


def _base_text(f: PairFacts, base_wire) -> dict | None:
    """The stored text of the base of a merge with the main head (SEEN), for a base id the present row lacks."""
    return f.base_body if base_wire is not None and str(base_wire) == str(f.base_revision) else None


def _taken_kept(conn, f: PairFacts, base_wire, base_body: Mapping | None = None, history=None) -> dict | None:
    """After a merge TAKEN moves to the merged dot (None), with one exception: the base of the merge is a text I
    answered without taking it («Оставить мою»), so its change is not in my text and the old TAKEN stays (the taken
    fields of the answer are returned; loss-r4-3). It moves when the merge has no base, when nothing was taken or
    proven before, and when the base is a taken revision (by id or by text) or an ancestor of any revision taken
    since the last whole text (update, own, same). An id the present row lacks (a server made again) is first
    mapped to the revision of the row with the same text, as store.taken_of does (actions-r5-2, actions-r5-3)."""
    if base_wire is None or f.cloud is None:
        return None
    history = store.dots(conn, f.cloud.atom) if history is None else history
    keys = store.Keys(conn, crystal=f.pair.crystal)
    keys.prepare([d.payload for d in history])

    def mapped(wire, body) -> str | None:
        if any(str(d.wire) == str(wire) for d in history):
            return str(wire)
        if body is None:
            return None
        keys.prepare([body])
        want = keys.key(body)
        same = [d for d in history if d.review_state in ("none", "accepted") and keys.key(d.payload) == want]
        return str(same[-1].wire) if same else None

    taken = []
    for a in reversed(f.answers):
        if a.undone_at is not None:
            continue
        if a.taken_revision is not None:
            taken.append((a.taken_revision, a.taken_body))
        if a.answer in ("update", "own", "same"):
            break
    if not taken:
        proven = store.taken_of(conn, f, history)
        if proven is None:
            return None
        taken = [proven]
    base = mapped(base_wire, base_body)
    for wire, body in taken:
        if str(wire) == str(base_wire):
            return None
        here = mapped(wire, body)
        if here is None and str(wire) == str(f.taken_revision):
            proven = store.taken_of(conn, f, history)
            here = str(proven[0]) if proven is not None else None
        if here is not None and base is not None and (here == base or base in store._ancestors(history, here)):
            return None
    prev = f.newest(taken=True)
    if prev is not None:
        return {"taken_revision": prev.taken_revision, "taken_body": prev.taken_body}
    return {"taken_revision": None, "taken_body": None}


def _merge_base(body: Mapping) -> bool:
    """base: taken in the body of a merge or its preview (show/S2-loop); absent — the usual base."""
    raw = body.get("base")
    if raw is None:
        return False
    if raw != "taken":
        raise VersionError("base: only taken, or nothing", code="bad_request", status=400)
    return True


def _merge_inputs(conn, t: Target, with_rev: uuid.UUID, *, taken: bool = False
                  ) -> tuple[dict | None, dict, dict, dict, uuid.UUID | None]:
    """(base, own, other, dot, base revision) for merging my version with the dot with_rev. The base is the seen
    text for the main head, and the newest common ancestor of the taken revision and the dot for any other dot: a
    branch, or an older main text (decision 1, actions-2). With taken the main head is merged from that common
    ancestor too: it is the base the send preview compares from, so the merge the send window opens after
    places_open shows the same places, and after it TAKEN stands on the head (show/S2-loop, svc2-2)."""
    dot = _dot(conn, with_rev)
    f = t.facts
    if f is None or f.cloud is None or dot["atom"] != f.cloud.atom:
        raise VersionError("this revision is not of a version of this record", code="not_found", status=404)
    if str(dot["wire"]) == str(f.cloud.wire_revision) and not taken:
        base, base_wire = f.base_body, f.base_revision
    else:
        history = store.dots(conn, f.cloud.atom)
        taken = store.taken_of(conn, f, history)
        common = store.common_dot(history, taken[0], dot["wire"]) if taken is not None else None
        base, base_wire = (common.payload, common.wire) if common is not None else (None, None)
    base, own, other = store.inputs(conn, t.own_payload or {}, base, dot["payload"])
    return base, own, other, dot, base_wire


OWN_TEXT_FIELDS = ("summary_plain", "retrieval_context")


def _choices(raw) -> dict[str, Any]:
    """The choices of a body ([{id, take, text}]) as merge3 takes them; nothing given — {}."""
    if raw is None:
        return {}
    if not isinstance(raw, list):
        raise VersionError("choices: a list is required", code="bad_request", status=400)
    picked: dict[str, Any] = {}
    for c in raw:
        if not isinstance(c, dict) or not isinstance(c.get("id"), str) or c.get("take") not in (*MODEL_TO_PLACE, "text"):
            raise VersionError("choices: {id, take: mine | other | both | text, text}", code="bad_request", status=400)
        picked[c["id"]] = {"write": c.get("text", "")} if c["take"] == "text" else MODEL_TO_PLACE[c["take"]]
    return picked


def _result_json(conn, own, result: merge3_.Merge, heads: Mapping[str, Any]) -> dict:
    """VersionMergePreview.result: the text that will be written, its changes, its digest (with the heads) and the
    places still open."""
    from . import view
    return {"payload": result.body, "changes": view.changes(conn, own, result.body),
            "digest": merge3_.result_digest(result.body, heads["mine"], heads["other"]), "open": len(result.places)}


def _place_json(p: merge3_.Place) -> dict:
    """VersionPlace: what the place is. The id is the whole path (field.slot@lo-hi~digest, the ~digest part is no
    name); a value's slot is bracketed and may itself hold @ (content.values[load@temperature=20Cel]); a text unit
    is numbered from 1 (lo counts the base units from 0); «Написать самому» only where a string is written."""
    path = p.path.rsplit("~", 1)[0]
    field_, _, rest = path.partition(".")
    slot, part, name, lang = None, None, None, None
    if rest.startswith("values[") and "]" in rest:
        slot = rest[:rest.index("]") + 1]
        name = slot[len("values["):-1].split("#", 1)[0] or None
    elif rest:
        slot, _, units = rest.partition("@")
        if units:
            try:
                part = int(units.split("-", 1)[0]) + 1
            except ValueError:
                part = None
    rule = merge3_.RULES.get(field_)
    if rule in ("lang", "text"):
        lang = slot
    elif slot and rule in ("map", "scope"):
        name = slot
    elif rest and rule == "properties":
        slot, part, name = rest, None, rest
    strings = all(isinstance(v, str) or v is None for v in (p.base, p.own, p.cloud))
    own_text = strings and (rule in ("lang", "text") or (field_ in OWN_TEXT_FIELDS and slot is None))
    as_text = (lambda v: v if isinstance(v, str) or v is None else json.dumps(v, ensure_ascii=False))
    if rule == "properties" and rest:                   # the value alone, unless the two differ in something else
        words = [merge3_.qualifier_text(v) if isinstance(v, dict) else "" for v in (p.own, p.cloud)]
        if words[0] != words[1]:
            as_text = (lambda v: merge3_.qualifier_text(v) if isinstance(v, dict) else v)
    return {"id": p.path, "field": field_ or p.path, "slot": slot or None, "name": name, "lang": lang, "part": part,
            "base": as_text(p.base), "mine": as_text(p.own), "other": as_text(p.cloud), "both_allowed": p.text,
            "own_text": own_text}


def _laid_json(result: merge3_.Merge) -> dict:
    """How the texts of a preview are put together (VersionMergePreview): taken — the pieces one side alone changed,
    each with whose it is; texts — the pieces of every text that differs, in their order."""
    whose = {place: side for side, place in MODEL_TO_PLACE.items()}
    return {"taken": [{**_place_json(p), "side": whose[p.side]} for p in result.taken], "texts": result.texts}


def merge_preview(conn: psycopg.Connection, ref, body, *, agent: str, objects=None) -> dict:
    """VersionMergePreview: what merging my version with another would give; nothing is written. With choices
    (and the digest of the places shown, as the draft preview takes them) the result is the text that will be
    written, and result.digest is what POST …/merge carries back."""
    _person(agent)
    from . import view
    body = body or {}
    with_rev = _uuid(body.get("with"), "with")
    picked = _choices(body.get("choices"))
    taken = _merge_base(body)
    t = _target(conn, ref, revision=with_rev, settle=False)
    base, own, other, dot, base_wire = _merge_inputs(conn, t, with_rev, taken=taken)
    try:
        if picked:
            result = merge3_.merge_chosen(base, own, other, choices=picked, digest=body.get("digest"),
                                          renames_own=t.facts.renames_own, renames_cloud=t.facts.renames_cloud)
        else:
            result = merge3_.merge3(base, own, other, renames_own=t.facts.renames_own,
                                    renames_cloud=t.facts.renames_cloud, lay=True)
    except merge3_.MergeError as e:
        raise _merge_error(e) from None
    status = lower(t.own_status, dot["status"])
    heads = {"mine": str(t.own_head), "other": str(dot["id"])}
    return {"base": view.point(conn, base_wire) if base is not None and base_wire else None,
            "digest": result.digest, "heads": heads,
            "joined": _joined(base, own, other, result), "places": [_place_json(p) for p in result.places],
            **_laid_json(result),
            "result": _result_json(conn, own, result, heads),
            "status": status, "exposes": view.exposure(conn, t.own_crystal, dot["crystal"], agent=agent)}


def draft_preview(conn: psycopg.Connection, ref, body, *, agent: str, objects=None) -> dict:
    """VersionMergePreview of an unsaved draft (simple-9): base — the revision the draft started from, mine — the
    draft, other — the current revision of the record. Without choices: the places and the merged body; with
    choices: the digest of the earlier preview is required (another one — 409 version_moved), and the body with the
    places left. Nothing is written or kept: the draft passes the same <private> cut as an ordinary submit and
    lives only in this answer."""
    from .. import api, visibility
    from . import view
    _person(agent)
    body = body or {}
    record_id = _record(conn, ref)
    if conn.execute(f"SELECT 1 FROM atom a WHERE a.id = %s AND {visibility.sql('a')}",
                    (record_id,)).fetchone() is None:
        raise VersionError(f"{ref}: no such record", code="not_found", status=404)
    payload = body.get("payload")
    if not isinstance(payload, dict):
        raise VersionError("payload: the body of the draft is required", code="bad_request", status=400)
    try:
        payload = api._scrub(payload, "payload", [], strip=True)
    except api.BadRequest as e:
        raise VersionError(str(e), code="bad_request", status=400) from None
    # as a save writes it: an empty list the editor sends is no change of the field that has none
    payload = canon._clean(payload)
    base_ref = body.get("base_revision")
    if isinstance(base_ref, bool) or not isinstance(base_ref, (int, str)):
        raise VersionError("base_revision: the revision number or id the draft started from", code="bad_request",
                           status=400)
    if isinstance(base_ref, int):
        base = conn.execute("SELECT id, n, payload, review_state FROM atom_revision WHERE atom_id = %s AND n = %s",
                            (record_id, base_ref)).fetchone()
    else:
        base = conn.execute("SELECT id, n, payload, review_state FROM atom_revision WHERE atom_id = %s AND id = %s",
                            (record_id, _uuid(base_ref, "base_revision"))).fetchone()
    current = conn.execute("SELECT c.id, c.n, c.payload, a.status, a.crystal FROM atom_current c JOIN atom a "
                           "ON a.id = c.atom_id WHERE c.atom_id = %s", (record_id,)).fetchone()
    if current is None:
        raise VersionError(f"{ref}: no such record", code="not_found", status=404)
    # the main line is linear: a main revision up to the current one is its ancestor; a waiting or declined one is
    # a branch the draft did not start from the main text of
    if base is None or base[3] not in ("none", "accepted") or base[1] > current[1]:
        raise VersionError("base_revision is not an earlier main revision of this record", code="not_ancestor",
                           status=409)
    choices = _choices(body.get("choices"))
    try:
        if choices:
            result = merge3_.merge_chosen(base[2], payload, current[2], choices=choices, digest=body.get("digest"))
        else:
            result = merge3_.merge3(base[2], payload, current[2], lay=True)
    except merge3_.MergeError as e:
        raise _merge_error(e) from None
    heads = {"mine": str(base[0]), "other": str(current[0])}
    return {"base": view.point(conn, base[0]), "digest": result.digest, "heads": heads,
            "joined": _joined(base[2], payload, current[2], result), "places": [_place_json(p) for p in result.places],
            **_laid_json(result),
            "result": _result_json(conn, payload, result, heads),
            "status": current[3], "exposes": {"chats": [], "catalyst": False}}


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
    picked = _choices(body.get("choices") or [])
    taken = _merge_base(body)
    with conn.transaction():
        # the texts exactly as the preview read them (settle=False): a silent answer written here first would give
        # another base text and another digest on every click (actions-r5-1)
        t = _target(conn, ref, revision=with_rev, settle=False)
        _lock(conn, t.mine)
        t = _target(conn, ref, revision=with_rev, settle=False)
        _check_head(t, heads.get("mine"))
        base, own, other, dot, base_wire = _merge_inputs(conn, t, with_rev, taken=taken)
        if str(heads.get("other")) != str(dot["id"]):
            raise VersionError("a new change came while you were looking: look again", code="version_moved")
        # only the text the preview showed is written: its result digest (the body and both heads) comes back; a
        # base moved by an answer since the preview (keep, undo) gives another result (loss-r4-6), and so do
        # choices other than the ones previewed (decision 5 of the review of PR 259)
        try:
            result = merge3_.merge3(base, own, other, choices=picked, renames_own=t.facts.renames_own,
                                    renames_cloud=t.facts.renames_cloud)
        except merge3_.MergeError as e:
            raise _merge_error(e) from None
        if body.get("digest") != merge3_.result_digest(result.body, t.own_head, dot["id"]):
            raise VersionError("the text to write is not the one the preview showed: look again",
                               code="version_moved")
        if result.unused:
            raise VersionError(f"choices for no place: {', '.join(result.unused)}", code="unknown_choice",
                               status=400)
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
        answer_id = store.answer(conn, t.facts.pair, "merge", agent=agent, mine_before=t.own_head,
                                 mine_after=rev.revision_id, **{**_seen_taken(conn, t.facts, dot), **(_taken_kept(
                                     conn, t.facts, base_wire, _base_text(t.facts, base_wire)) or {})})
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


def one(conn: psycopg.Connection, ref, body, *, agent: str, objects=None) -> dict:
    """«Одна запись» between two rows of cloud crystals (net-2): the row with stands under the record where the
    person clicked; edits do not unfold it. Between an own record and a cloud row in another crystal (its family) it
    writes their pair (found = person), and the former actions go on from there."""
    _person(agent)
    from . import family
    other = (body or {}).get("with")
    if not isinstance(other, str):
        raise VersionError("with: atm:<UUID> of the other record is required", code="bad_request", status=400)
    with conn.transaction():
        me, them = _record(conn, ref), _record(conn, other)
        row = conn.execute(f"SELECT {store.CLOUD_CRYSTAL} FROM atom a JOIN crystal cr ON cr.id = a.crystal "
                           "WHERE a.id = %s", (me,)).fetchone()
        if row is None:
            raise VersionError(f"no record {ref}", code="not_found", status=404)
        if row[0]:
            return family.one(conn, me, them)
        crystal, wire = conn.execute("SELECT crystal, coalesce(origin, id) FROM atom WHERE id = %s",
                                     (them,)).fetchone() or (None, None)
        if crystal is None or not store.is_cloud(conn, crystal):
            raise VersionError("with: a record of a cloud crystal is required", code="not_cloud")
        pair = store.make_pair(conn, me, crystal, wire, them, "person")
    return {"record": f"atm:{me}", "with": f"atm:{them}", "answer": "one", "pair": str(pair.id)}


def different(conn: psycopg.Connection, ref, body, *, agent: str, objects=None) -> dict:
    """«Это разные записи»: the pair is marked for good (state 0); undo clears it. With with — two rows of cloud
    crystals (net-2): not folded and not offered until undone (undo: true)."""
    _person(agent)
    if (body or {}).get("with") is not None:
        from . import family
        other = body["with"]
        if not isinstance(other, str):
            raise VersionError("with: atm:<UUID> of the other record is required", code="bad_request", status=400)
        with conn.transaction():
            me, them = _record(conn, ref), _record(conn, other)
            return (family.undo_different if body.get("undo") is True else family.different)(conn, me, them)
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

def _typed_text(body: Mapping) -> tuple[dict | None, uuid.UUID | None]:
    """The text an own version is made from when it is no stored revision (a shared text that is over for this
    person), and the revision it goes on from; (None, None) without one."""
    payload = body.get("payload")
    if payload is None:
        return None, None
    if not isinstance(payload, dict) or not isinstance(payload.get("kind"), str):
        raise VersionError("payload: the body of the record is required", code="bad_request", status=400)
    if body.get("from"):
        raise VersionError("from or payload, not both", code="bad_request", status=400)
    return canon._clean(payload), _uuid(body["base"], "base") if body.get("base") else None


def _same_text(conn, mine: uuid.UUID, body: Mapping, crystal: uuid.UUID) -> bool:
    """My record already holds this text."""
    now = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (mine,)).fetchone()
    keys = store.Keys(conn, crystal=crystal)
    keys.prepare([now[0], body])
    return keys.key(now[0]) == keys.key(body)


def _own_target(conn, asked) -> uuid.UUID:
    """The personal crystal of an own record: the asked one, else the main one."""
    from .. import crystals
    target = uuid.UUID(str(asked)) if asked else crystals.main_id(conn)
    if target is None or store.is_cloud(conn, target):
        raise VersionError("an own version goes into a personal crystal, not a cloud one", code="cloud_target")
    crystals.require_active(conn, target)
    return target


def _write_own(conn, payload: dict, target: uuid.UUID, *, status: str, reason: str, note: str, agent: str,
               objects) -> uuid.UUID:
    """The own record is written. Waiting for review means a queue item, a quiet one, as the personal copy makes
    (C8, M18): note says why."""
    from .. import api, review
    try:
        done = api.submit(conn, objects, None, agent=agent, proposals=[{"target": "atom", "payload": payload}],
                          crystal=str(target), reason=reason, person_status=status, quotes="soft")
    except api.CheckRejected as e:
        raise VersionError(f"the text does not pass the check of its kind here: {e}", code="template_check",
                           status=422) from None
    made = done["records"][0]["ref"]
    if status == "needs_review":
        review.enqueue(conn, made, "audit", agent=agent, made="own", note=note)
    return uuid.UUID(made.split(":", 1)[1])


def _there(conn, ref: str) -> bool:
    try:
        records.resolve(conn, ref)
    except records.RecordError:
        return False
    return True


def _at_home(conn, text: Mapping) -> dict:
    """A text typed over a record that is not here any more, for a record of one's own. What leads to a record or a
    file that went with it cannot be written and is left out; the words of such a link and the quotes of such a source
    were in the text, and stay there."""
    from .. import far, textform
    gone = [s for s in text.get("sources") or [] if isinstance(s, dict) and s.get("object") is not None
            and not far._file_here(conn, s["object"])]
    body = far.own_body(conn, None, dict(text))[0]
    for name in textform.FIELDS:
        slots = body.get(name)
        for slot, words in slots.items() if isinstance(slots, dict) else ():
            out, last = [], 0
            for start, end, _, to, shown in textform.link_spans(words) if isinstance(words, str) else ():
                if not to.startswith("@") and not _there(conn, to):
                    out += [words[last:start], shown or to]
                    last = end
            if out:
                slots[slot] = "".join(out) + words[last:]
    quotes = [s["quote"].strip() for s in gone if isinstance(s.get("quote"), str) and s["quote"].strip()]
    if quotes:
        slots = dict(body.get("body") or {})
        slot = next(iter(slots), None) or next(iter(body.get("label") or {}), "ru")
        quoted = ["\n".join(f"> {line}".rstrip() for line in quote.splitlines()) for quote in quotes]
        slots[slot] = "\n\n".join(filter(None, [(slots.get(slot) or "").rstrip(), *quoted]))
        body["body"] = slots
    if gone and not body.get("sources") and not body.get("basis"):
        body["basis"] = "author"                 # the word of the person who keeps it
    return body


def _own_apart(conn, ref: str, body: Mapping, *, agent: str, objects) -> dict:
    """«Сохранить у себя» where the record went with its crystal: there is nothing to pair with, and only the typed text
    is left. Pressed twice, it makes one record."""
    from .. import api
    text, _ = _typed_text(body)
    target = _own_target(conn, body.get("crystal"))
    reason = f"versions: own record of {ref}"
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 17))", (f"own {ref} {target}",))
        payload, kind_changed = api._copy_body(conn, _at_home(conn, text), target)
        payload = _map_refs(payload, _cloud_to_own(conn, payload))
        before = conn.execute("SELECT a.id, a.status FROM atom a JOIN atom_revision r ON r.atom_id = a.id AND r.n = 1 "
                              "JOIN changeset cs ON cs.id = r.changeset_id WHERE a.crystal = %s AND a.status = ANY(%s) "
                              "AND cs.reason = %s ORDER BY a.id", (target, list(store.LIVE), reason)).fetchall()
        for there, status in before:
            if _same_text(conn, there, payload, target):
                return {"ref": f"atm:{there}", "created": False, "revision": None, "revision_id": None,
                        "changeset_id": None, "answer": None, "status": status, "kind_changed": None}
        # nobody can say here whether the text it was typed over was checked
        mine = _write_own(conn, payload, target, status="needs_review", reason=reason, agent=agent, objects=objects,
                          note=f"Typed over {ref}, which is not on this computer any more")
        made = conn.execute("SELECT c.id, c.n, c.changeset_id, a.status FROM atom_current c JOIN atom a "
                            "ON a.id = c.atom_id WHERE a.id = %s", (mine,)).fetchone()
    return {"ref": f"atm:{mine}", "created": True, "revision": made[1], "revision_id": str(made[0]),
            "changeset_id": str(made[2]), "answer": None, "status": made[3], "kind_changed": kind_changed}


def own(conn: psycopg.Connection, ref, body, *, agent: str, objects=None) -> dict:
    """An own record in a personal crystal with the text of a dot of a cloud record, paired at once. With payload —
    with that text, unwritten anywhere (spec 2026-12-24-amemo-live-editing-design, «Своя версия» из незаписанного
    текста): base is the revision it goes on from and is compared with from now on. An own version that is there
    already is never changed: the text becomes a separate own record, not paired (answer None), and so does a text
    whose base, or whose record, this computer does not have."""
    _person(agent)
    from .. import api
    body = body or {}
    try:
        cloud_id = _record(conn, ref)
    except records.RecordNotFound:
        if body.get("payload") is None:
            raise
        return _own_apart(conn, ref, body, agent=agent, objects=objects)
    row = conn.execute("SELECT a.crystal, a.status, c.id, coalesce(r.origin, r.id), c.payload FROM atom a "
                       "JOIN atom_current c ON c.atom_id = a.id JOIN atom_revision r ON r.id = c.id WHERE a.id = %s", (cloud_id,)).fetchone()
    if row is None:
        raise VersionError(f"no record {ref}", code="not_found", status=404)
    cloud_crystal, cloud_status, head, wire_head, head_body = row
    if not store.is_cloud(conn, cloud_crystal):
        raise VersionError("only a record of a cloud crystal gets an own version", code="not_cloud")
    text, base = _typed_text(body)
    dot = _dot(conn, _uuid(body["from"], "from")) if body.get("from") else \
        {"id": head, "wire": wire_head, "payload": head_body, "atom": cloud_id, "status": cloud_status}
    apart = False                            # a record of its own, without a pair
    if text is not None:
        known = base is not None and conn.execute("SELECT 1 FROM atom_revision WHERE id = %(r)s OR origin = %(r)s",
                                                  {"r": base}).fetchone() is not None
        dot, apart = (_dot(conn, base), False) if known else (dot, True)
    if dot["atom"] != cloud_id:
        raise VersionError("this revision is not of this record", code="not_found", status=404)
    target = _own_target(conn, body.get("crystal"))
    wire = conn.execute("SELECT coalesce(origin, id) FROM atom WHERE id = %s", (cloud_id,)).fetchone()[0]
    # a new record of a person is verified or waits for review (check.run takes only these two): an unchecked cloud
    # text — draft, auto_verified, needs_review — gives an own version on review, as the personal copy does (M18)
    status = "verified" if dot["status"] == "verified" else "needs_review"
    if objects is not None:
        # a file the exchange still owes, with no text read: the own version waits, as personal_copy does
        # (second reading r2-lost-12-own-version)
        try:
            api._files_arrived(conn, objects, f"atm:{cloud_id}", dot["payload"] if text is None else text)
        except api.Conflict as e:
            raise VersionError(str(e), code="copy_file_missing", status=409) from None
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 17))", (f"own atm:{cloud_id} {target}",))
        # looked for under the lock: two clicks at once make one own version (actions-5); a pair marked «это разные
        # записи» is not one (actions-15)
        existing = conn.execute("SELECT p.mine, a.status FROM version_pair p JOIN atom a ON a.id = p.mine "
                                "WHERE p.cloud = %s AND a.crystal = %s AND a.status = ANY(%s) AND p.different IS NULL "
                                "ORDER BY p.created_at LIMIT 1", (cloud_id, target, list(store.LIVE))).fetchone()
        there = {"ref": f"atm:{existing[0]}", "created": False, "revision": None, "revision_id": None,
                 "changeset_id": None, "answer": None, "status": existing[1], "kind_changed": None} \
            if existing else None
        if there and text is None:
            return there
        # the kind the copy had to take (a deviation becomes a note): said, not dropped (lost/B16)
        payload, kind_changed = api._copy_body(conn, dot["payload"] if text is None else text, target)
        payload = _map_refs(payload, _cloud_to_own(conn, payload))
        if there:
            if _same_text(conn, existing[0], payload, cloud_crystal):
                return there                 # pressed twice: the text is kept already
            apart = True
        mine = _write_own(conn, payload, target, status=status, agent=agent, objects=objects,
                          reason=f"versions: own version of atm:{cloud_id}",
                          note=f"An own version of atm:{cloud_id}: the cloud text is {dot['status']}, not verified")
        made = conn.execute("SELECT id, n, changeset_id FROM atom_current WHERE atom_id = %s", (mine,)).fetchone()
        answer_id = None
        if not apart:
            pair = store.make_pair(conn, mine, cloud_crystal, wire, cloud_id, "own")
            history = store.dots(conn, cloud_id)
            seen = store.main_of(history, dot["wire"])
            shown = seen.payload if seen is not None else dot["payload"]
            keys = store.Keys(conn, crystal=cloud_crystal)
            keys.prepare([shown])
            answer_id = store.answer(conn, pair, "own", agent=agent, seen_key=keys.key(shown),
                                     seen_revision=seen.wire if seen is not None else dot["wire"], seen_body=shown,
                                     mine_after=made[0], taken_revision=dot["wire"], taken_body=dot["payload"])
        if text is None:
            _copy_vectors(conn, dot["id"], made[0])
        final = conn.execute("SELECT status FROM atom WHERE id = %s", (mine,)).fetchone()[0]
    return {"ref": f"atm:{mine}", "created": True, "revision": made[1], "revision_id": str(made[0]),
            "changeset_id": str(made[2]), "answer": str(answer_id) if answer_id else None, "status": final,
            "kind_changed": kind_changed}


def own_far(conn: psycopg.Connection, crystal: uuid.UUID, wire: uuid.UUID, body: dict, page: Mapping, *, agent: str,
            target=None, objects=None) -> dict:
    """«Своя версия» of a record of a crystal kept in brief (net-9): an own record with the text taken from its kept
    page (amemo.far.own_body), and the pair (mine, crystal, wire, cloud NULL, found own). The base is the taken
    text, so what was not taken is not counted as removed by the person; the pair gets its cloud row when the
    crystal is kept in full."""
    _person(agent)
    from .. import api
    target = _own_target(conn, target)
    status = "verified" if page.get("status") == "verified" else "needs_review"
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 17))", (f"own far {crystal} {wire} {target}",))
        existing = conn.execute("SELECT p.mine, a.status FROM version_pair p JOIN atom a ON a.id = p.mine "
                                "WHERE p.crystal = %s AND p.wire = %s AND a.crystal = %s AND a.status = ANY(%s) "
                                "AND p.different IS NULL ORDER BY p.created_at LIMIT 1",
                                (crystal, wire, target, list(store.LIVE))).fetchone()
        if existing:
            return {"ref": f"atm:{existing[0]}", "created": False, "status": existing[1], "kind_changed": None}
        payload, kind_changed = api._copy_body(conn, body, target)
        mine = _write_own(conn, payload, target, status=status, agent=agent, objects=objects,
                          reason=f"versions: own version of atm:{wire} of a crystal in brief",
                          note=f"An own version of atm:{wire} of a crystal in brief: the text there is not verified")
        pair = store.make_pair(conn, mine, crystal, wire, None, "own")
        made = conn.execute("SELECT id FROM atom_current WHERE atom_id = %s", (mine,)).fetchone()
        keys = store.Keys(conn, crystal=crystal)
        keys.prepare([body])
        revision = page.get("revision_id")
        try:
            revision = uuid.UUID(str(revision)) if revision else None
        except ValueError:
            revision = None
        answer_id = store.answer(conn, pair, "own", agent=agent, seen_key=keys.key(body), seen_revision=revision,
                                 seen_body=body, mine_after=made[0], taken_revision=revision, taken_body=body)
        final = conn.execute("SELECT status FROM atom WHERE id = %s", (mine,)).fetchone()[0]
    return {"ref": f"atm:{mine}", "created": True, "answer": str(answer_id), "status": final,
            "kind_changed": kind_changed}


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
    parent: uuid.UUID | None = None          # the taken revision (decision 1); the head when nothing is proven
    proven: bool = False
    merged: Any = None                       # merge3(taken, head, mine): what accepting would make of the main text
    head: Any = None                         # the body of the server's head: the newest revision it confirmed
    text: Any = None                         # mine as the server reads it: a card with the fields it never sends
    loses: bool = False                      # an older server: accepting would erase those fields there
    objects: list = field(default_factory=list)     # the files the version cites, as the push sends them
    uploads: list = field(default_factory=list)     # (object, n, digest) whose bytes go first
    digest: str = ""


def _send_files(conn, remote, body: Mapping) -> tuple[list, list, str | None]:
    """The files a sent version cites, built as sync._unit_body builds them (fixes-server-4): a file of the copy is
    named with its versions; an own file whose id the server holds with the same content leaves under that id; an
    own file the server does not hold leaves with its versions and its bytes, which go before the proposal. A file
    the server holds with other content in a cited version — «file»: sending is off, nothing leaves."""
    from .. import outgoing, private, sync
    from ..sync_ids import Ids
    ids = Ids(conn, remote.id, remote.crystal)
    # a document goes only with its tick (read-7 files-lists-4): to a server that takes a file without its bytes,
    # a cited document without cloud_file.send true leaves as a version with stored false and is not uploaded
    optional = sync.server_has(conn, remote.crystal, "files_optional")
    by_source: set[uuid.UUID] = set()
    for item in body.get("sources") or []:
        if isinstance(item, dict) and isinstance(item.get("object"), str):
            try:
                by_source.add(uuid.UUID(item["object"].removeprefix("obj:")))
            except ValueError:
                continue
    cited: set[tuple[uuid.UUID, int]] = set()
    for part in ("sources", "attachments"):
        for item in body.get(part) or []:
            if isinstance(item, dict) and isinstance(item.get("object"), str) \
                    and isinstance(item.get("object_version"), int):
                try:
                    cited.add((uuid.UUID(item["object"].removeprefix("obj:")), item["object_version"]))
                except ValueError:
                    continue
    objects_, uploads = [], []
    for object_id in sorted({o for o, _ in cited}, key=str):
        wanted = sorted(n for o, n in cited if o == object_id)
        row = conn.execute("SELECT origin FROM sync_object WHERE remote = %s AND object_id = %s",
                           (remote.id, object_id)).fetchone()
        owned = row is not None
        twin = None if owned else ids.object(object_id)
        if twin is not None and twin != object_id:
            for n in wanted:
                mine, theirs = (conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                                             (o, n)).fetchone() for o in (object_id, twin))
                if mine is None or theirs is None or mine[0] != theirs[0]:
                    return [], [], "file"
        meta = outgoing.object_wire(conn, object_id)
        if meta is None:
            return [], [], "file"
        if private.marked_fields(meta):                  # as _unit_body: a <private> mark in a name never leaves
            return [], [], "private"
        versions = conn.execute("SELECT n, digest, size FROM object_version WHERE object_id = %s AND n = ANY(%s) "
                                "ORDER BY n", (object_id, wanted)).fetchall()
        wire_versions = [{"n": n, "digest": dg, "size": sz} for n, dg, sz in versions]
        objects_.append({"id": str(ids.object_wire(object_id)), "kind": meta["kind"], "original_name": meta["name"],
                         "media_type": meta["media_type"], "url": meta["url"], "retrieved_at": meta["retrieved_at"],
                         "versions": wire_versions})
        going: list = []
        if not owned and (twin is None or twin == object_id):
            going = [(object_id, n, dg) for n, dg, _ in versions if dg]
        elif row is not None and row[0] == "local":
            # a file sent from here goes with its bytes again unless a revision the server confirmed cites that
            # version: only then is it proven that the server kept them (a lost answer of an earlier proposal,
            # exposure-r4-2; a large published file is not uploaded with every version, actions-r5-4)
            going = [(object_id, n, dg) for n, dg, _ in versions if dg and not _server_holds(conn, remote, object_id, n)]
        if optional and meta["kind"] == "file" and sync.is_document(meta["name"], object_id in by_source):
            ticked = {r[0] for r in conn.execute("SELECT digest FROM cloud_file WHERE remote = %s AND send IS TRUE "
                                                 "AND digest = ANY(%s)", (remote.id, [g[2] for g in going]))}
            for v in wire_versions:
                if any(g[1] == v["n"] for g in going) and v["digest"] not in ticked:
                    pages = conn.execute("SELECT pages FROM object_facts WHERE digest = %s", (v["digest"],)).fetchone()
                    v |= {"pages": pages[0] if pages else None, "stored": False}
            going = [g for g in going if g[2] in ticked]
        uploads += going
    return objects_, uploads, None


def _server_holds(conn, remote, object_id: uuid.UUID, n: int) -> bool:
    """A revision the server confirmed cites this version of the file, as a source or an attachment."""
    return conn.execute(
        "SELECT EXISTS (SELECT 1 FROM source s JOIN sync_known k ON k.ref = s.atom_revision_id "
        "WHERE k.remote = %(r)s AND k.confirmed AND s.object_id = %(o)s AND s.object_version = %(n)s) "
        "OR EXISTS (SELECT 1 FROM atom_revision ar JOIN sync_known k ON k.ref = ar.id "
        "WHERE k.remote = %(r)s AND k.confirmed AND ar.payload -> 'attachments' @> %(a)s::jsonb)",
        {"r": remote.id, "o": object_id, "n": n,
         "a": json.dumps([{"object": f"obj:{object_id}", "object_version": n}])}).fetchone()[0]


def _outgoing(conn, ref, crystal, *, settle: bool = False) -> Outgoing:
    """My version as it would leave for the cloud crystal: my text with the cloud row's own fields (key,
    provenance, confidence, its visibility), references to my records turned into their cloud rows, built by
    amemo/outgoing.py — the same function for the preview and the sending. blocked — why it cannot leave now, as
    RecordVersions.send_off names it (a private mark, a record about a person, a reader, no connection), or
    nothing_new: accepting it would not change the main text. parent — the taken revision (decision 1), so the
    server merges my changes and nobody else's are taken back (actions-1, fixes-server-1); the head when nothing
    proves one (proven False, the preview says so). merged — merge3(taken, head, mine), what accepting would make of
    the main text now (decision 2)."""
    from .. import outgoing, sync
    cid, _ = store.require_cloud(conn, crystal)
    t = _target(conn, ref, crystal=cid, settle=settle)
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
    out = Outgoing(t, f, cid, item, blocked, remote)
    taken = store.taken_of(conn, f)
    out.parent, out.proven = (taken[0], True) if taken is not None else (f.cloud.wire_revision, False)
    base = taken[1] if taken is not None else f.cloud.payload
    out.head = f.cloud.payload
    # after a restore of the server from an older copy its head is the newest revision it confirmed, not a lost
    # one: a lost revision is no base the server knows (versions-lost-on-server)
    from . import view
    lost, server = view.server_head(conn, f.cloud.atom)
    if server is not None:
        out.head = server[1]
    complete, confirmed = view.confirmed_on_server(conn, f.cloud.atom)
    if out.proven and complete and str(out.parent) not in confirmed:
        # the taken revision is no base the server has (lost in a restore, or a declined branch it never sent
        # back): the base is the last text both sides share — the newest main revision of the taken one's own
        # ancestry that the server confirmed, still in my text; the head stays the server's, so what a colleague
        # wrote after the restore is kept (send-r6-lost-base-names-head, send-r6-base-lost-branch-never-ends)
        shared = [d for d in store._ancestors(store.dots(conn, f.cloud.atom), out.parent).values()
                  if d.main and str(d.wire) in confirmed]
        if shared:
            best = max(shared, key=lambda d: d.n)
            out.parent, base = best.wire, best.payload
        elif server is not None:
            out.parent, out.proven, base = server[0], False, server[1]
    elif not out.proven and server is not None:
        out.parent, base = server[0], server[1]
    # the body of a card leaves without the fields a card never sends: a server with card_home reads them from the
    # base when the version is accepted (review._whole), so they are no change; an older one would erase them
    out.text = item["body"]
    if sync.server_has(conn, cid, "card_home"):
        out.text = cards.keep_home(base or out.head, out.text)
    elif remote is not None:
        out.loses = sync.would_lose(cards.home_gone(sync.home_there(conn, remote, f.cloud.atom), out.text))
    try:
        out.merged = merge3_.merge3(base, out.head, out.text)
    except merge3_.MergeError:
        out.merged = None
    if out.blocked is None and out.merged is not None and out.merged.places:
        # both changed the same place since the base: accepting would keep the main text there and my wording
        # would be gone without a word (show/S2) — the way on is the merge first (decision 10)
        out.blocked = "places_open"
    if out.blocked is None and out.merged is not None and not out.merged.places:
        keys = store.Keys(conn, crystal=cid)
        keys.prepare([out.merged.body, out.head])
        if keys.key(out.merged.body) == keys.key(out.head):
            out.blocked = "nothing_new"
    if remote is not None and out.blocked is None:
        out.objects, out.uploads, problem = _send_files(conn, remote, item["body"])
        if problem is not None:
            out.blocked = problem
    out.digest = outgoing.body_digest({"item": outgoing.batch_digest([item]), "parent": str(out.parent),
                                       "objects": out.objects})
    return out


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
    # sync._state wrote the features for the versions view (sync.remember_features)
    try:
        sync_docs.require_feature(state_, "propose")
    except sync_docs.ServerTooOld as e:
        raise VersionError(str(e), code="old_server", status=409) from None
    if state_.get("role") == "reader":
        raise VersionError("a reader does not send versions", code="reader_cannot_send", status=403)
    return state_, transport


def send_preview(conn: psycopg.Connection, ref, body, *, agent: str, objects=None) -> dict:
    """VersionSendPreview: exactly the body that would leave, its digest, what accepting it would change in the main
    text now (decision 2), the files that go with it, and what blocks it. Nothing leaves and nothing is written."""
    from . import view
    _person(agent)
    out = _outgoing(conn, ref, (body or {}).get("crystal"))
    if out.blocked is None:
        try:
            state_, _ = _server_state(conn, out)
            if out.loses and "card_home" in (state_.get("features") or []):
                out = _outgoing(conn, ref, (body or {}).get("crystal"))      # updated since the last exchange
            elif out.loses:
                out.blocked = "old_server"
        except VersionError as e:
            out.blocked = {"needs_connection": "offline", "old_server": "old_server",
                           "reader_cannot_send": "reader"}.get(e.code)
            if out.blocked is None:
                raise
    item = out.item
    only = conn.execute("SELECT count(*) FROM atom_revision WHERE atom_id = %s AND id <> %s",
                        (out.t.mine, out.t.own_head)).fetchone()[0]
    head = out.head
    result = out.merged.body if out.merged is not None else out.text
    # a document without its tick stays here (read-7 files-lists-4): «Files that leave» names only the ones that go
    kept = {v["digest"] for o in out.objects or [] for v in o["versions"] if v.get("stored") is False}
    going = [f for f in item["files"] if not (f.get("digests") and set(f["digests"]) <= kept)]
    return {"crystal": view._crystal(conn, out.crystal), "digest": out.digest, "body": item["body"],
            "changes": view.changes(conn, head, result), "new_tags": item["new_tags"],
            # as in the publish preview: the address of a cited page leaves as it is, so it is shown (exposure-r4-1)
            "files": [{k: f.get(k) for k in ("object", "name", "kind", "media_type", "url", "retrieved_at")}
                      for f in going],
            "mentions": [{"label": m["label"] or m["ref"], "ref": m["ref"]} for m in item["mentions"] + item.get(
                "references", [])],
            # mentions are cut at outgoing.MENTIONS_MAX: the confirmation says how many more there are (exposure-r4-5)
            "mentions_total": item["mentions_total"] + len(item.get("references", [])),
            "blocked": out.blocked, "only_yours": only, "parent_proven": out.proven,
            "places": len(out.merged.places) if out.merged is not None else 0}


def send(conn: psycopg.Connection, ref, body, *, agent: str, objects=None) -> dict:
    """Send my version as a proposal: it waits for a member's decision on the server whatever its base, and
    neither my record nor the cloud copy changes here except by the exchange. Only with a connection: nothing is
    queued. The click carries the digest of the preview; another body, parent or file leaves nothing
    (digest_mismatch). The cited files go first (fixes-server-4)."""
    from .. import outgoing, sync
    _person(agent)
    body = body or {}
    head = _uuid(body.get("head"), "head")
    with conn.transaction():
        out = _outgoing(conn, ref, body.get("crystal"), settle=True)
    if out.blocked == "offline":
        raise VersionError("sending a version needs a connection: nothing is queued", code="needs_connection",
                           status=409)
    if out.blocked == "reader":
        raise VersionError("a reader does not send versions", code="reader_cannot_send", status=403)
    try:
        outgoing.require_allowed([out.item])
    except outgoing.Refused as e:
        raise VersionError(str(e), code="send_refused", status=409, reason=e.code) from None
    if body.get("digest") != out.digest:
        raise VersionError("the text changed after the preview: look at it again before sending",
                           code="digest_mismatch", status=409)
    if out.blocked == "nothing_new":
        raise VersionError("accepting this version would change nothing in the main text: there is nothing to send",
                           code="send_refused", status=409, reason="nothing_new")
    if out.blocked == "private":
        raise VersionError("a file this version cites holds a <private> mark: nothing was sent", code="send_refused",
                           status=409, reason="private_mark")
    if out.blocked == "places_open":
        raise VersionError(f"both changed the same place since the base ({len(out.merged.places)}): merge the "
                           "versions first — nothing was sent", code="places_open", status=409,
                           places=len(out.merged.places))
    if out.blocked == "file":
        raise VersionError("the cloud crystal holds a file this version cites with other content: compare the two "
                           "files and cite the one in the cloud crystal — nothing was sent", code="send_refused",
                           status=409, reason="personal_file")
    _check_head(out.t, head)
    state_, transport = _server_state(conn, out)
    if out.loses and "card_home" not in (state_.get("features") or []):
        raise VersionError(str(sync.card_home_old()), code="card_home_old", status=409)
    from ..sync_ids import Ids
    remote, f = out.remote, out.facts
    ids = Ids(conn, remote.id, remote.crystal)
    n = conn.execute("SELECT max(n) FROM atom_revision WHERE atom_id = %s", (f.cloud.atom,)).fetchone()[0] or 0
    proposal = uuid7()
    unit = {"id": str(uuid7()), "reason": "a proposed version", "objects": out.objects,
            "records": [{"id": str(ids.record_wire(f.cloud.atom)), "revision": str(proposal), "n": n + 1,
                         "payload": ids.body_out(out.item["body"]), "propose": True, "parent": str(out.parent)}]}
    offered = state_.get("ontology")
    try:
        for object_id, version, digest in out.uploads:
            if objects is None:
                continue
            try:
                from .. import objects as objects_mod
                data = objects_mod.locate(conn, objects, object_id, version).read_bytes()   # a copy or the file in place
            except Exception:                      # noqa: BLE001 — no bytes here: the server answers object_missing
                continue
            if "sha256:" + hashlib.sha256(data).hexdigest() != digest:
                continue                           # the file changed after locate: not these bytes (review paths-2)
            sync._call(transport, "PUT", f"/api/v1/sync/objects/{digest}", data=data)
    except sync.SyncError as e:
        # the bytes did not arrive, and no proposal was posted: nothing is sent, no answer and no mark on a file
        # (exposure-r4-2)
        if e.state == "offline":
            raise VersionError("sending a version needs a connection: nothing was sent", code="needs_connection",
                               status=409) from None
        raise VersionError(str(e), code="send_refused", status=409, reason=e.code) from None
    try:
        answer = sync._call(transport, "POST", "/api/v1/sync/push", json_body={
            "format": sync.FORMAT, "base": str(remote.base), "crystal": str(remote.crystal), "units": [unit],
            "features": list(sync.CLIENT_FEATURES),
            **({"installation": inst} if (inst := sync.installation(conn, remote)) else {}),
            **({"ontology": {k: offered[k] for k in ("digest", "generation")}} if offered else {})})
    except sync.SyncError as e:
        if e.state == "offline" and getattr(e, "sent", None) is False:
            raise VersionError("sending a version needs a connection: nothing is queued", code="needs_connection",
                               status=409) from None
        if e.state == "offline":
            # the request may have reached the server (fixes-server-7): the answer «send» names the proposal, so
            # when it arrives with the next exchange it is mine, and its outcome moves my base
            with conn.transaction():
                _sent(conn, out, proposal, agent=agent)
            _files_sent(conn, out)
            raise VersionError("the answer of the server was lost: the version may already wait there — the next "
                               "exchange shows it", code="send_unknown", status=409) from None
        raise VersionError(str(e), code="send_refused", status=409, reason=e.code) from None
    got = next((u for u in (sync._format(answer.json()).get("units") or []) if u.get("id") == unit["id"]), None)
    if got is None or got.get("state") != "accepted":
        issues = ((got or {}).get("report") or {}).get("issues") or []
        if issues and issues[0].get("code") == "base_unknown":
            # the server does not have the base: what only this computer has goes first (sync.resend_lost), then
            # the version — receiving the record again cannot bring a revision the server lost
            raise VersionError("the server does not have the base of this version: send what only you have first",
                               code="base_lost", status=409, reason="base_unknown")
        raise VersionError("the server did not take the version: " + "; ".join(
            str(i.get("message")) for i in issues[:3]), code="send_refused", status=409,
            reason=(issues[0].get("code") if issues else "rejected"))
    _files_sent(conn, out)
    try:                                       # the proposal comes into the copy at once; a failure waits
        sync.pull(conn, remote.name, transport, store=objects)
    except sync.SyncError:
        pass
    with conn.transaction():
        answer_id = _sent(conn, out, proposal, agent=agent)
    item = conn.execute("SELECT coalesce(i.origin, i.id) FROM review_item i JOIN atom_revision r "
                        "ON r.id = i.atom_revision_id WHERE coalesce(r.origin, r.id) = %s ORDER BY i.created_at DESC "
                        "LIMIT 1", (proposal,)).fetchone()
    return {"ref": f"atm:{out.t.mine}", "revision": None, "revision_id": None, "changeset_id": None,
            "answer": str(answer_id), "status": out.t.own_status, "proposal": str(item[0]) if item else None}


def _files_sent(conn, out: Outgoing) -> None:
    """The files the sent version cites are files of the cloud crystal sent from here, as when publishing: the
    proposal that comes back names them by these ids, else the copy sets it aside (fixes-server-4)."""
    from .. import outgoing
    cited = [uuid.UUID(o) for o in outgoing.objects_of(out.item["body"])]
    if cited:
        with conn.transaction():
            conn.execute("INSERT INTO sync_object (object_id, remote, origin) SELECT o.id, %s, 'local' FROM object o "
                         "WHERE o.id = ANY(%s) ON CONFLICT DO NOTHING", (out.remote.id, cited))


def _sent(conn, out: Outgoing, proposal: uuid.UUID, *, agent: str) -> uuid.UUID:
    """The answer «send»: the seen text stays the one it was (a waiting proposal does not hide another member's
    change, actions-1); proposal — the sent revision, so its outcome moves the base without a question
    (store.settle_sent)."""
    f = out.facts
    # no seen text of its own (loss-r4-4, loss-r4-8): the answer before it or the common revision decides, so an
    # undone action under it or an answer written meanwhile is never hidden behind a copy of an older seen text
    return store.answer(conn, f.pair, "send", agent=agent, mine_before=out.t.own_head, mine_after=out.t.own_head,
                        proposal=proposal)


# --- answers to a proposal waiting on the server (a review item «divergence» with details.proposal) ---

PROPOSAL_ANSWERS = {"accept": "confirmed", "take": "confirmed", "branch": "refuted"}
OTHER_ANSWERS = ("withdraw", "reopen")


def _remote_of_item(conn, item_id: uuid.UUID):
    """The connection of the cloud crystal that holds the item here (None on the server itself)."""
    from .. import sync
    row = conn.execute("SELECT a.crystal FROM review_item i JOIN atom a ON a.id = i.record_id WHERE i.id = %s",
                       (item_id,)).fetchone()
    return sync.by_crystal(conn, row[0]) if row else None


# the codes of the review module (and of the server's review route, for a decision forwarded from a member's amemo)
# as the versions screens name them: «Уже решено», the check of the kind, a place without a choice (decision 11)
REVIEW_CODES = {"closed": ("review_closed", 409), "review_closed": ("review_closed", 409),
                "merge_invalid": ("template_check", 422), "merge_places": ("choice_missing", 400),
                "stale": ("review_stale", 409), "claimed": ("review_claimed", 409),
                "private_mark": ("private_mark", 409), "forbidden": ("forbidden", 403),
                "version_moved": ("version_moved", 409), "not_found": ("not_found", 404)}


def _review_error(message: str, code: str | None, extra: Mapping | None = None, status: int | None = None) -> VersionError:
    extra = dict(extra or {})
    original = extra.pop("review", None) or code
    mapped, mapped_status = REVIEW_CODES.get(original, (code or "refused", status or 409))
    return VersionError(message, code=mapped, status=mapped_status, **extra)


def _refused_here(e) -> VersionError:
    """A review.ReviewError as the versions screens name it; of a closed item — who decided and when."""
    extra = dict(e.extra)
    if e.code == "closed":
        extra |= {"by": e.by, "at": e.at.isoformat() if hasattr(e.at, "isoformat") else e.at}
    return _review_error(str(e), e.code, extra)


def _proposal_item(conn, ref, item_id) -> dict:
    from .. import review
    iid = _uuid(item_id, "id")
    record_id = _record(conn, ref)
    row = conn.execute(f"{review._ITEM} WHERE ri.id = %s", (iid,)).fetchone()
    item = review._row(row) if row else None
    # every divergence waiting opens as a proposal: an edit saved from an older revision too (decision 4); only a
    # proposal (details.proposal) can be withdrawn, which review.withdraw checks
    if item is None or str(item["record_id"]) != str(record_id) or item["reason"] != "divergence":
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


def proposal_preview(conn: psycopg.Connection, ref, item, body=None, *, agent: str, principal=None,
                     objects=None) -> dict:
    """VersionMergePreview of accepting a proposal (any open divergence): merged with the main version of now from
    the revision it was based on (part 4, review._take_divergent does the same when it writes; the base is
    base_revision_id, or the number base_revision of an ordinary divergence). With choices and the digest of the
    places shown, the result is the text that will be written; its result.digest is what accept carries back. On a
    member's amemo the server answers."""
    from .. import review, verbatim
    from . import view
    _person(agent)
    body = body or {}
    picked = _choices(body.get("choices"))
    it = _proposal_item(conn, ref, item)
    remote = _remote_of_item(conn, it["id"])
    if remote is not None:
        sent = {k: body[k] for k in ("choices", "digest") if body.get(k) is not None}
        return _forward(conn, remote, f"/api/v1/records/atm:{it['record_id']}/versions/proposals/{it['id']}/preview",
                        sent, agent=agent, objects=objects)
    # a text written by hand in a place is cut as the accept cuts it (api.review_resolve, review._clean_choices):
    # the preview shows the text that will be written, and its result digest is the one the accept checks (svc2-5)
    picked = review._clean_choices(picked)
    record_id = it["record_id"]
    details = it["details"] or {}
    proposal = conn.execute("SELECT payload FROM atom_revision WHERE id = %s", (it["revision_id"],)).fetchone()[0]
    exact = verbatim.overlay(conn, "atom", it["revision_id"], proposal)
    current = conn.execute("SELECT c.id, c.payload, a.status, a.crystal FROM atom_current c JOIN atom a "
                           "ON a.id = c.atom_id WHERE c.atom_id = %s", (record_id,)).fetchone()
    own = verbatim.overlay(conn, "atom", current[0], current[1])
    base, exact = review.merge_sides(conn, "atom", record_id, details, own, exact)
    base_point = _divergence_base(conn, record_id, details)
    renamed = store.renames_after(conn, record_id, details.get("base_revision_id"))
    try:
        if picked:
            result = merge3_.merge_chosen(base, own, exact, choices=picked, digest=body.get("digest"),
                                          renames_own=renamed)
        else:
            result = merge3_.merge3(base, own, exact, renames_own=renamed, lay=True)
    except merge3_.MergeError as e:
        raise _merge_error(e) from None
    removes = view.changes(conn, own, merge3_.take_whole(own, exact))
    heads = {"mine": review._wire(conn, "atom", current[0]),        # the ids shown carries back
             "other": review._wire(conn, "atom", it["revision_id"])}
    return {"base": view.point(conn, base_point) if base is not None and base_point else None,
            "digest": result.digest, "heads": heads,
            "joined": _joined(base, own, exact, result), "places": [_place_json(p) for p in result.places],
            **_laid_json(result),
            "result": _result_json(conn, own, result, heads),
            "status": current[2], "exposes": {"chats": [], "catalyst": False},
            "take_whole": [c for c in removes if c["kind"] != "text" or c["from"]]}


def _divergence_base(conn, record_id: uuid.UUID, details: Mapping) -> uuid.UUID | None:
    """The local id of the revision a divergence was made from: base_revision_id (a wire id), or the number
    base_revision of an ordinary divergence (an edit saved from an older revision)."""
    if details.get("base_revision_id"):
        row = conn.execute("SELECT id FROM atom_revision WHERE atom_id = %s AND coalesce(origin, id) = %s",
                           (record_id, str(details["base_revision_id"]))).fetchone()
        return row[0] if row else None
    n = details.get("base_revision")
    if isinstance(n, int) and not isinstance(n, bool):
        row = conn.execute("SELECT id FROM atom_revision WHERE atom_id = %s AND n = %s", (record_id, n)).fetchone()
        return row[0] if row else None
    return None


def proposal_answer(conn: psycopg.Connection, ref, item, body, *, agent: str, principal=None,
                    objects=None) -> dict:
    """accept — with the digest of a preview, that merge with the main version of now (choices for every place);
    without one, only while nobody wrote another text there since the proposal began (_accept_alone); take — «Взять
    целиком»; branch — «Оставить веткой» (declined, the text stays); reopen — a branch answer taken back; withdraw —
    the author or an administrator takes the proposal back. On a member's amemo the server answers; the copy catches
    up at once. changeset_id — of accept and take: api.revert_changeset takes them back."""
    from .. import api, review, sync
    _person(agent)
    body = body or {}
    answer = body.get("answer")
    if answer not in (*PROPOSAL_ANSWERS, *OTHER_ANSWERS):
        raise VersionError("answer: accept, take, branch, withdraw or reopen", code="bad_request", status=400)
    it = _proposal_item(conn, ref, item)
    if answer == "reopen":
        return _answered(conn, it, _reopen(conn, it, agent=agent, objects=objects))
    heads = body.get("heads") or {}
    # what was shown: the two texts and, with choices, the digest of the places (review.resolve checks them; on a
    # member's amemo api.review_resolve forwards to the server, which must have the feature merge or withdraw)
    shown = {k: v for k, v in (("main", heads.get("mine")), ("proposal", heads.get("other")),
                                ("digest", body.get("digest"))) if v is not None} or None
    if answer == "accept" and body.get("digest") is None:
        shown = {**_accept_alone(conn, it), **(shown or {})} or None
    try:
        if answer == "withdraw":
            person = getattr(principal, "person", None)
            admin = principal is None or getattr(principal, "role", None) == "admin"
            api.review_withdraw(conn, it["id"], agent=agent, person=person, admin=admin, store=objects)
        else:
            choices = {}
            for c in body.get("choices") or []:
                if not isinstance(c, dict) or not isinstance(c.get("id"), str) \
                        or c.get("take") not in (*MODEL_TO_PLACE, "text"):
                    raise VersionError("choices: {id, take: mine | other | both | text, text}", code="bad_request",
                                       status=400)
                choices[c["id"]] = {"write": c.get("text", "")} if c["take"] == "text" else MODEL_TO_PLACE[c["take"]]
            api.review_resolve(conn, it["id"], agent=agent, outcome=PROPOSAL_ANSWERS[answer],
                               choices=choices if answer == "accept" else None, whole=answer == "take",
                               shown=shown if answer != "branch" else None, store=objects)
    except review.ReviewError as e:
        raise _refused_here(e) from None
    except sync.SyncError as e:
        raise _review_error(str(e), e.code, getattr(e, "extra", None), e.status) from None
    return _answered(conn, it, it["id"], taken=answer in ("accept", "take"))


def _answered(conn, it: Mapping, item, *, taken: bool = False) -> dict:
    """VersionActionResult of an answer to a proposal. taken — it was accepted: the changeset of its merge is named
    only when that merge is the current text (somebody may have written after it), so an undo never takes back
    another's edit."""
    from .. import review
    now = conn.execute("SELECT c.id, c.n, c.changeset_id, a.status, r.parents FROM atom_current c "
                       "JOIN atom_revision r ON r.id = c.id JOIN atom a ON a.id = c.atom_id WHERE c.atom_id = %s",
                       (it["record_id"],)).fetchone()
    merged = taken and now is not None and len(now[4] or []) == 2 and \
        str(now[4][1]) == review._wire(conn, "atom", it["revision_id"])
    return {"ref": f"atm:{it['record_id']}", "revision": now[1] if now else None,
            "revision_id": str(now[0]) if now else None, "changeset_id": str(now[2]) if merged else None,
            "answer": None, "status": now[3] if now else None, "proposal": str(item)}


def _accept_alone(conn, it: Mapping) -> dict:
    """«Принять» without a preview: {main, proposal}, the shared ids of the two texts it joins, for a proposal that
    still waits. It is allowed only while the crystal has no text the proposal does not come from (the rule of
    VersionNode.can); the ids go with the answer, so a text written in the meantime stops it on the server too."""
    from .. import review
    from . import view
    if it["state"] not in review.OPEN:
        return {}                                   # the review says who decided and when
    record_id = it["record_id"]
    lost, main = view.server_head(conn, record_id)
    if not lost:
        main = conn.execute("SELECT coalesce(r.origin, r.id), r.payload FROM atom_current c JOIN atom_revision r "
                            "ON r.id = c.id WHERE c.atom_id = %s", (record_id,)).fetchone()
    if main is None:
        return {}
    proposal = conn.execute("SELECT payload FROM atom_revision WHERE id = %s", (it["revision_id"],)).fetchone()[0]
    if not review.nothing_since(conn, record_id, it["details"] or {}, main[1], proposal):
        raise VersionError("another text was written in this crystal after the proposal began: merge the two — "
                           "nothing is written", code="version_moved")
    return {"main": str(main[0]), "proposal": review._wire(conn, "atom", it["revision_id"])}


def _reopen(conn, it: Mapping, *, agent: str, objects=None) -> uuid.UUID:
    """The review item that waits after «Не принимать» was taken back (review.take_back): a new one, so the answer
    and its undo can follow each other any number of times. The server does it for a connected crystal."""
    from .. import review, sync, sync_docs
    from ..sync_ids import Ids
    remote = _remote_of_item(conn, it["id"])
    try:
        if remote is None:
            return review.take_back(conn, it["id"], agent=agent)
        sync_docs.require_feature(sync.features(conn, remote, agent=agent), "reopen")
    except review.ReviewError as e:
        raise _refused_here(e) from None
    except (sync.SyncError, sync_docs.ServerTooOld) as e:
        raise VersionError(str(e), code=e.code or "refused", status=getattr(e, "status", None) or 409) from None
    path = f"/api/v1/records/atm:{it['record_id']}/versions/proposals/{it['id']}"
    done = _forward(conn, remote, path, {"answer": "reopen"}, agent=agent, objects=objects)
    # the item came with the exchange after the answer: its id here
    return Ids(conn, remote.id, remote.crystal).review(done["proposal"]) or uuid.UUID(done["proposal"])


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


def revert_changeset(conn: psycopg.Connection, cs: uuid.UUID, *, agent: str, reason: str | None = None) -> dict:
    """records.revert of one changeset and, in the same transaction (actions-14), the answers about versions whose
    text it really took back: update, merge and own answers that wrote a revision of this changeset, for records the
    revert did not skip (one edited later keeps its answer, as the text stays, actions-4). Later answers — keep,
    different, send — are not touched. api.revert_changeset uses it for every changeset of a versions action."""
    with conn.transaction():
        written = conn.execute("SELECT id, atom_id FROM atom_revision WHERE changeset_id = %s", (cs,)).fetchall()
        out = records.revert(conn, cs, agent=agent, reason=reason)
        skipped = {s["ref"] for s in out["skipped"]}
        back = [rid for rid, atom in written if f"atm:{atom}" not in skipped]
        ids = [r[0] for r in conn.execute(
            "SELECT id FROM version_answer WHERE mine_after = ANY(%s::uuid[]) AND undone_at IS NULL "
            "AND answer IN ('update', 'merge', 'own') AND mine_before IS DISTINCT FROM mine_after", (back,))]
        # and the silent answers written on those texts (move_silently, settle_sent): they said my text equals
        # the cloud one, which held only while the reverted text did (loss-r4-4)
        ids += [r[0] for r in conn.execute(
            "SELECT id FROM version_answer WHERE mine_after = ANY(%s::uuid[]) AND undone_at IS NULL AND agent = %s",
            (back, store.SILENT))]
        store.undo_answers(conn, ids)
    return out


def _undo_changeset(conn, cs: uuid.UUID, *, agent: str) -> dict:
    row = conn.execute("SELECT reason FROM changeset WHERE id = %s", (cs,)).fetchone()
    if row is None or not (row[0] or "").startswith("versions"):
        raise VersionError(f"{cs} is not an action about versions", code="not_found", status=404)
    reason = row[0]
    sets = [cs]
    if reason.startswith(RUN_MARK):
        run = reason.split(":", 1)[0]
        with _RUNS_LOCK:                # the run's answer is read no more after its undo (decision 14)
            for cid, one in list(RUNS.items()):
                if f"{RUN_MARK}{one.id}" == run and one.state != "running":
                    del RUNS[cid]
        sets = [r[0] for r in conn.execute("SELECT id FROM changeset WHERE reason LIKE %s ORDER BY created_at DESC",
                                           (run.replace("%", "") + ":%",))]
    undone = skipped = 0
    for one in sets:
        out = revert_changeset(conn, one, agent=agent, reason=f"undo of {reason[:80]}")
        undone += len(out["restored"]) + len(out["retired"]) + len(out["declined"])
        skipped += len(out["skipped"])
    return {"undone": undone, "skipped": skipped}


def _undo_answer(conn, answer_id: uuid.UUID, *, agent: str) -> dict:
    row = conn.execute("SELECT pair, answer, mine_before, mine_after, undone_at FROM version_answer WHERE id = %s",
                       (answer_id,)).fetchone()
    if row is None:
        raise VersionError(f"no answer {answer_id}", code="not_found", status=404)
    pair, kind, before, after, undone_at = row
    if undone_at is not None:
        if kind == "different":         # an undone «different» never leaves the pair hidden
            with conn.transaction():
                conn.execute("UPDATE version_pair SET different = NULL WHERE id = %s", (pair,))
        return {"undone": 0, "skipped": 0}
    # only an answer that wrote a revision takes its changeset back: one that wrote nothing (my own text was the
    # result) never reverts an earlier action or a whole bulk run (actions-3)
    if kind in ("update", "merge") and after is not None and after != before:
        cs = _changeset_of(conn, after)
        if cs is not None:
            return _undo_changeset(conn, cs, agent=agent)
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


def crystal_apply(conn: psycopg.Connection, crystal, body, *, agent: str, pool=None, objects=None) -> dict:
    """POST /crystals/{id}/versions: update, merge_sets, pair_equal, send_cards, update_cards, later, stop."""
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
    if action in ("send_cards", "update_cards"):
        return _cards(conn, cid, action, agent=agent, objects=objects)
    if action not in ("update", "merge_sets", "pair_equal"):
        raise VersionError("action: update, merge_sets, pair_equal, send_cards, update_cards, later or stop",
                           code="bad_request", status=400)
    at = store.shown(conn, cid, body.get("stamp"))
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
    # the total is fixed at the click: the records the run will look at now, not a count that grows while it
    # writes (show/S15); a record that moved since is skipped and counted
    # a read or a write that fails here ends the run as failed: a run left running would be polled for ever and
    # would block the other action as busy (svc2-4, r2-web-15)
    try:
        chosen = _bulk_chosen(conn, run)
        run.total = run.done + len(chosen)
        if pool is None:
            _bulk(conn, run, at, agent=agent, chosen=chosen)
            return run.view()
    except Exception:
        run.state = "failed"
        raise
    threading.Thread(target=_bulk_in_pool, args=(pool, run, at, agent, chosen), daemon=True,
                     name=f"versions-{action}").start()
    return run.view()


def _cards(conn, crystal: uuid.UUID, action: str, *, agent: str, objects=None) -> dict:
    """The lines «Документы» of the summary (lit-32, literature 10.9): send_cards — the changed own cards leave as
    edits of the cloud cards in one request (only with a connection); update_cards — the own cards take the fields of
    the newer cloud cards. One click, no question; «Нужно посмотреть» stays for the cards both changed in one field."""
    from .. import card_sync, sync
    if action == "update_cards":
        with conn.transaction():
            done = card_sync.update(conn, objects, crystal, agent=agent)
        return {"action": action, "state": "done", "done": done["done"], "skipped": done["skipped"],
                "total": done["done"] + done["skipped"], "changeset_id": None, "pairing": None}
    remote = sync.by_crystal(conn, crystal)
    if remote is None:
        raise VersionError("this cloud crystal is not connected here", code="needs_connection", status=409)
    try:
        out = card_sync.send(conn, remote.name, objects, agent=agent)
    except sync.SyncError as e:
        if e.state == "offline":
            raise VersionError("sending needs a connection: nothing is queued", code="needs_connection",
                               status=409) from None
        if e.code == "card_home_old":
            raise VersionError(str(e), code="card_home_old", status=409) from None
        raise VersionError(str(e), code="send_refused", status=409, reason=e.code) from None
    return {"action": action, "state": "done", "done": out["accepted"], "skipped": out["rejected"],
            "total": out["sent"], "changeset_id": None, "pairing": None}


def _bulk_chosen(conn, run: Run) -> list[PairFacts]:
    pairs = store.crystal_pairs(conn, run.crystal)
    wanted = "newer" if run.action == "update" else "sets_only"
    return [f for f in store.facts(conn, pairs) if store.row_of(f) == wanted]


def _bulk_in_pool(pool, run: Run, at: store.Shown, agent: str, chosen=None) -> None:
    try:
        with pool.connection() as conn:
            _bulk(conn, run, at, agent=agent, chosen=chosen)
    except Exception:                       # noqa: BLE001 — the run ends; what is done stays done
        run.state = "failed"                # not «stopped»: nobody pressed stop (decision 14)


def _bulk(conn, run: Run, at: store.Shown, *, agent: str, chosen: list[PairFacts] | None = None) -> None:
    """Write the run in changesets of BATCH records; a record that moved since the stamp, a retired one, one without
    a proven base, and one outside the template check is skipped and counted. No status is raised above
    needs_review, and no review item is made."""
    if chosen is None:
        chosen = _bulk_chosen(conn, run)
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


def _bulk_one(conn, run: Run, f: PairFacts, at: store.Shown, *, agent: str, reason: str, made: list) -> bool:
    last = _lock(conn, f.own.atom)
    fresh = store.facts(conn, [f.pair])
    if not fresh:
        return False
    f = fresh[0]
    if store.moved_since(f, at) or store.row_of(f) != ("newer" if run.action == "update" else "sets_only") \
            or f.own.status in store.RETIRED or f.cloud is None or f.base_key is None:
        return False
    t = Target(f.own.atom, f, f.own.crystal, f.own.status, f.own.revision, f.own.payload)
    # the same three texts as the merge of one record (store.inputs): the base is translated too (actions-6)
    base, own, cloud_body = store.inputs(conn, f.own.payload or {}, f.base_body, f.cloud.payload)
    if run.action == "update":
        body = cloud_body
    else:
        result = merge3_.merge3(base, own, cloud_body, renames_own=f.renames_own, renames_cloud=f.renames_cloud)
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
    taken = {"taken_revision": f.cloud.wire_revision}
    if run.action != "update":
        taken = _taken_kept(conn, f, f.base_revision, f.base_body) or taken   # the base of a bulk merge is SEEN
    store.answer(conn, f.pair, "update" if run.action == "update" else "merge", agent=agent, seen_key=f.cloud.key,
                 seen_revision=f.cloud.wire_revision, seen_body=f.cloud.payload, mine_before=t.own_head,
                 mine_after=rev.revision_id, **taken)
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
                             mine_after=f[0].own.revision, taken_revision=f[0].cloud.wire_revision)
            made.append(str(pair.id))
        from psycopg.types.json import Jsonb
        conn.execute("INSERT INTO meta (key, value) VALUES (%s, %s)",
                     (f"versions_pairing:{pairing}", Jsonb({"crystal": str(crystal), "pairs": made})))
    return {"action": "pair_equal", "state": "done", "done": len(made), "skipped": 0, "total": len(made),
            "changeset_id": None, "pairing": str(pairing)}


__all__ = ["take", "merge", "merge_preview", "keep", "own", "one", "different", "send", "send_preview", "undo",
           "crystal_apply", "proposal_preview", "proposal_answer", "states"]
