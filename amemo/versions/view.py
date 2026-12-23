"""The joined view of a record and its versions (plan part 3, (d); the check, rights: «Messages about 'another
version' can leak a crystal»).

This is the only place that reads an own record and its version in a cloud crystal together. Both rows go through
the visibility rules of the call (visibility.record_sql and revision_sql): when the other row is hidden, the answer
is exactly the answer for a record without versions — no strip, no mark, no count, no crystal name. Search, lists,
the map, similar records, the duplicate check of level 4, link proposals, amemo_search and amemo_get use it.
"""
from __future__ import annotations

import json
import uuid
from collections.abc import Iterable, Mapping, Sequence
from typing import Any

import psycopg

from .. import visibility
from . import content, store
from .state import Kind
from .store import PairFacts

# what the strip shows first when a record has several versions
IMPORTANCE = ("suggested_other", "suggested_mine", "apart_same", "apart_clean", "newer", "retired", "mine_newer",
              "unknown", "gone", "own_retired", "same")
MARKED = {"newer": "newer", "mine_newer": "mine_newer", "apart_clean": "apart", "apart_same": "apart",
          "retired": "retired"}
TEXT_FIELDS = ("label", "summary_plain", "body", "description", "retrieval_context")
REF_SETS = ("about", "derived_from")
SOURCE_SETS = ("sources", "attachments")
STRING_SETS = ("tags", "aliases", "codes")


def folded_sql(alias: str) -> str:
    """SQL: the row alias is not a cloud row whose own version this call may read. «Все кристаллы» — lists, their
    totals and the folder counters — show and count such a pair once, as the own record."""
    return (f"NOT EXISTS (SELECT 1 FROM version_pair vpf WHERE vpf.cloud = {alias}.id AND vpf.different IS NULL "
            f"AND {visibility.record_sql('vpf.mine')})")


def paired_sql(a: str, b: str) -> str:
    """SQL: the records a and b (expressions naming atom ids) are two versions of one record. Level 4, similar
    records and link proposals leave such pairs out: a version is never a duplicate of, or linked to, itself."""
    return (f"EXISTS (SELECT 1 FROM version_pair vpv WHERE vpv.different IS NULL AND ((vpv.mine = {a} AND "
            f"vpv.cloud = {b}) OR (vpv.mine = {b} AND vpv.cloud = {a})))")


def _visible(conn, ids: Iterable[uuid.UUID]) -> set[uuid.UUID]:
    """Which of the records this call may read (visibility of the call; locally every record)."""
    ids = [i for i in ids if i is not None]
    if not ids:
        return set()
    if visibility.current() is None:
        return set(ids)
    return {r[0] for r in conn.execute(
        f"SELECT a.id FROM atom a WHERE a.id = ANY(%s::uuid[]) AND {visibility.sql('a')}", (ids,))}


def state_name(f: PairFacts) -> str | None:
    """The contract's VersionState of a pair (None: marked different, nothing shown)."""
    s = f.state
    if s is None or s.kind == Kind.DIFFERENT:
        return None
    if f.proposal is not None and s.kind != Kind.SAME:
        return "suggested_mine" if f.proposal.get("mine") else "suggested_other"
    return {Kind.OWN_RETIRED: "own_retired", Kind.OWN_ALONE: "gone", Kind.SAME: "same",
            Kind.CLOUD_RETIRED: "retired", Kind.UNKNOWN: "unknown", Kind.OWN_GOES_ON: "mine_newer",
            Kind.CLOUD_NEWER: "newer"}.get(s.kind) or ("apart_clean" if s.places == 0 else "apart_same")


def _remote(conn, crystal: uuid.UUID) -> dict:
    row = conn.execute("SELECT role, sync_state, synced_at FROM remote WHERE crystal = %s", (crystal,)).fetchone()
    if row is None:
        return {"role": None, "connection": "disconnected", "synced_at": None}
    role, sync_state, synced_at = row
    connection = "online" if sync_state in (None, "in_sync", "partial") else \
        "offline" if sync_state == "offline" else "stopped"
    return {"role": role, "connection": connection, "synced_at": synced_at.isoformat() if synced_at else None}


def server_ok(conn, crystal: uuid.UUID) -> bool | None:
    """The server of the crystal takes proposals: the features of its GET /sync/state, as the last preview or
    sending saw them (meta versions_features:<crystal>). None — not asked yet: the preview asks."""
    row = conn.execute("SELECT value FROM meta WHERE key = %s", (f"versions_features:{crystal}",)).fetchone()
    if row is None:
        return None
    return isinstance(row[0], list) and "propose" in row[0]


def _who(conn, agent: str | None) -> dict:
    """VersionPerson: the name of a person this base knows; others (a model, an unknown person) as «другие»."""
    from .. import identity
    found = identity.find(conn, agent) if agent and agent.startswith("person:") else None
    name = (found or {}).get("name")
    return {"name": name, "others": name is None}


def _crystal(conn, crystal_id: uuid.UUID) -> dict:
    row = conn.execute("SELECT name FROM crystal WHERE id = %s", (crystal_id,)).fetchone()
    return {"id": str(crystal_id), "name": row[0] if row else ""}


def exposure(conn, own_crystal: uuid.UUID, cloud_crystal: uuid.UUID, *, agent: str | None = None) -> dict:
    """Readers of my crystal that cannot read the cloud one: taking cloud text into my record lets them read it.
    The confirmation names them (the check, rights: «Copied cloud text becomes visible …»)."""
    chats = [{"id": str(i), "name": n} for i, n in conn.execute(
        "SELECT id, client_name FROM oauth_grant WHERE revoked_at IS NULL AND %s = ANY(crystals) "
        "AND NOT %s = ANY(crystals) ORDER BY client_name, id", (own_crystal, cloud_crystal))]
    catalyst = False
    try:
        from ..catalyst import scope
        policy, _ = scope.policy_for(conn, agent or "")
        catalyst = policy.get(own_crystal, "service") != "deny" and policy.get(cloud_crystal, "service") == "deny"
    except Exception:                         # noqa: BLE001 — without a policy the Catalyst reads by default
        catalyst = False
    return {"chats": chats, "catalyst": catalyst}


# --- RecordView.versions ---

def _pairs(conn, record_id: uuid.UUID) -> tuple[list[PairFacts], set[uuid.UUID]]:
    # reading only (decision 3, view-2): a READ ONLY route (GET /review/items/{id}) calls it too; the moved base and
    # an accepted proposal of mine are computed in memory, and store.settle writes them in an action or exchange
    items = store.record_facts(conn, record_id)
    seen = _visible(conn, [record_id] + [f.own.atom for f in items] + [f.cloud.atom for f in items if f.cloud])
    return items, seen


def record_versions(conn: psycopg.Connection, record_id: uuid.UUID, *, agent: str | None = None) -> dict | None:
    """RecordView.versions for this call, or None when the record has no version the call may read."""
    items, seen = _pairs(conn, record_id)
    row = conn.execute(f"SELECT a.crystal, a.status, {store.CLOUD_CRYSTAL} FROM atom a JOIN crystal cr "
                       "ON cr.id = a.crystal WHERE a.id = %s", (record_id,)).fetchone()
    if row is None:
        return None
    crystal_id, status, cloud_row = row
    shown = [f for f in items if state_name(f) is not None and f.own.atom in seen
             and (f.cloud is None or f.cloud.atom in seen)]
    if cloud_row:
        mine = [f for f in shown if f.cloud is not None and f.cloud.atom == record_id]
        if not mine:
            if not str(agent or "").startswith("person:"):
                return None
            return {"total": 1, "other": None, "dot": False,
                    "can": {"update": False, "merge": False, "keep": False, "send": False,
                            "own": status in store.LIVE, "compare": False}, "send_off": None}
        f = mine[0]
        return {"total": 1 + len(mine), "other": _other(conn, f, mine_side=True), "dot": False,
                "can": {"update": False, "merge": False, "keep": False, "send": False, "own": False,
                        "compare": True}, "send_off": None}
    shown = [f for f in shown if f.own.atom == record_id and (f.cloud is not None or f.pair.cloud is None)]
    if not shown:
        return None
    shown.sort(key=lambda f: IMPORTANCE.index(state_name(f) or "same"))
    f = shown[0]
    name = state_name(f)
    remote = _remote(conn, f.pair.crystal)
    quiet = bool(f.state and f.state.quiet)
    live = f.cloud is not None and name not in ("gone", "own_retired", "unknown", "same")
    send_off = _send_off(conn, f, remote)
    return {
        "total": 1 + len(shown), "other": _other(conn, f, mine_side=False, remote=remote), "dot": quiet,
        "exposes": exposure(conn, crystal_id, f.pair.crystal, agent=agent),
        "can": {"update": live and name not in ("mine_newer", "retired") and not quiet,
                "merge": live and name in ("apart_clean", "apart_same", "newer") and not quiet,
                "keep": live and name in ("newer", "apart_clean", "apart_same", "retired") and not quiet,
                "send": send_off is None and name in ("mine_newer", "apart_clean", "apart_same"),
                "own": False, "compare": f.cloud is not None},
        "send_off": send_off}


def _send_off(conn, f: PairFacts, remote: Mapping) -> str | None:
    if remote["role"] == "reader":
        return "reader"
    if remote["connection"] != "online":
        return "offline"
    payload = f.own.payload or {}
    if (payload.get("scope") or {}).get("visibility") == "private" or "<private>" in json.dumps(payload):
        return "private"
    if payload.get("kind") == "person":
        return "person"
    if server_ok(conn, f.pair.crystal) is False:
        return "old_server"
    return None


def _other(conn, f: PairFacts, *, mine_side: bool, remote: Mapping | None = None) -> dict:
    remote = remote or _remote(conn, f.pair.crystal)
    side = f.own if mine_side else f.cloud
    crystal = _crystal(conn, f.own.crystal if mine_side else f.pair.crystal)
    name = state_name(f) or "same"
    places = f.state.places if f.state and f.state.places else 0
    split = conn.execute("SELECT count(*) FROM derived_part p JOIN derived_op o ON o.id = p.op_id "
                         "WHERE o.state = 'applied' AND o.parent_atom = %s", (f.own.atom,)).fetchone()[0] \
        if not mine_side else 0
    out = {"ref": f"atm:{side.atom}" if side else f"atm:{f.pair.cloud or f.pair.wire}", "crystal": crystal,
           "state": name, "who": _who(conn, side.agent if side else None),
           "at": side.recorded_at.isoformat() if side and side.recorded_at else None,
           "places": places if name == "apart_same" else 0, "kept": bool(f.last and f.last.answer == "keep"),
           "synced_at": remote["synced_at"], "connection": remote["connection"],
           "head": str(side.revision) if side and side.revision else str(f.pair.wire), "mine": mine_side,
           "proposal": str(f.proposal["item"]) if f.proposal else None}
    if split:
        out["parts"] = split
    return out


# --- marks in search and lists ---

def other_versions(conn: psycopg.Connection, refs: Sequence[str]) -> dict[str, dict]:
    """OtherVersion of each ref that has a version this call may read in state newer, mine_newer, apart or retired
    (not after «Оставить мою»): ref → {ref, crystal, state}."""
    ids = {}
    for ref in refs:
        if isinstance(ref, str) and ref.startswith(("atm:", "ent:")):
            try:
                ids[uuid.UUID(ref.split(":", 1)[1])] = ref
            except ValueError:
                pass
    if not ids:
        return {}
    pairs = [store._pair(r) for r in conn.execute(
        f"SELECT {store.PAIR_COLUMNS} FROM version_pair WHERE different IS NULL AND (mine = ANY(%(ids)s::uuid[]) "
        "OR cloud = ANY(%(ids)s::uuid[]))", {"ids": list(ids)})]
    if not pairs:
        return {}
    items = store.facts(conn, pairs)
    seen = _visible(conn, [f.own.atom for f in items] + [f.cloud.atom for f in items if f.cloud])
    out: dict[str, dict] = {}
    for f in sorted(items, key=lambda f: IMPORTANCE.index(state_name(f) or "same")):
        mark = MARKED.get(state_name(f) or "")
        if mark is None or f.cloud is None or (f.state and f.state.quiet):
            continue
        if f.last is not None and f.last.answer == "keep":       # «Оставить мою»: no mark until the next change
            continue
        if f.own.atom not in seen or f.cloud.atom not in seen:
            continue
        for here, there, crystal in ((f.own.atom, f.cloud.atom, f.pair.crystal),
                                     (f.cloud.atom, f.own.atom, f.own.crystal)):
            if here in ids and ids[here] not in out:
                out[ids[here]] = {"ref": f"atm:{there}", "crystal": _crystal(conn, crystal), "state": mark}
    return out


def fold_search(conn: psycopg.Connection, items: list[dict]) -> list[dict]:
    """One record in search: when both versions are hits, the own one stays (it matched); when only the cloud one
    matched it stays, with its crystal. Marks are added for newer, apart and retired versions."""
    refs = [i["ref"] for i in items]
    ids = {uuid.UUID(r.split(":", 1)[1]): r for r in refs if r.startswith("atm:")}
    drop: set[str] = set()
    if len(ids) > 1:
        for mine, cloud in conn.execute(
                "SELECT mine, cloud FROM version_pair WHERE different IS NULL AND mine = ANY(%(i)s::uuid[]) "
                "AND cloud = ANY(%(i)s::uuid[])", {"i": list(ids)}):
            drop.add(ids[cloud])
    kept = [i for i in items if i["ref"] not in drop]
    marks = other_versions(conn, [i["ref"] for i in kept])
    for hit in kept:
        if hit["ref"] in marks:
            hit["other_version"] = marks[hit["ref"]]
    return kept


def row_records(conn: psycopg.Connection, crystal: uuid.UUID, row: str) -> list[str]:
    """Own records (atm:…) of one row of the summary of a cloud crystal, newest change first; only records and
    versions this call may read."""
    if row == "equal":                 # equal records written separately: «Считать одной записью»
        pairs = store.equal_candidates(conn, crystal)
        seen = _visible(conn, [i for pair in pairs for i in pair])
        return [f"atm:{m}" for m, c in pairs if m in seen and c in seen]
    items = store.facts(conn, store.crystal_pairs(conn, crystal))
    seen = _visible(conn, [f.own.atom for f in items] + [f.cloud.atom for f in items if f.cloud])
    chosen = [f for f in items if store.row_of(f) == row and f.own.atom in seen
              and (f.cloud is None or f.cloud.atom in seen)]
    chosen.sort(key=lambda f: (f.cloud.recorded_at if f.cloud and f.cloud.recorded_at else f.own.recorded_at,
                               str(f.own.atom)), reverse=True)
    return [f"atm:{f.own.atom}" for f in chosen]


def fold_ids(conn: psycopg.Connection, ids: Iterable[uuid.UUID]) -> set[uuid.UUID]:
    """Of the given records, the cloud rows whose own version is also among them: the map and lists show one
    record, the own one, and leave these out."""
    ids = list(dict.fromkeys(i for i in ids if i is not None))
    if len(ids) < 2:
        return set()
    return {r[0] for r in conn.execute(
        "SELECT cloud FROM version_pair WHERE different IS NULL AND mine = ANY(%(i)s::uuid[]) "
        "AND cloud = ANY(%(i)s::uuid[])", {"i": ids})}


# --- comparing two bodies in plain words ---

def _labels(conn, refs: Iterable[str]) -> dict[str, str]:
    from .. import api
    return {r: v["label"] for r, v in api._labels(conn, list(refs)).items()}


def _text(value) -> str | None:
    if value is None or isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False, sort_keys=True)


def changes(conn: psycopg.Connection, a: Mapping[str, Any], b: Mapping[str, Any]) -> list[dict]:
    """VersionChange list from a to b. References compare by their shared id and files by digest (the version key
    rules), so the same target under another local id is no difference; values come as readable labels."""
    keys = store.Keys(conn)
    keys.prepare([a, b])
    ka = content.key_body(a, ids=keys.ids, files=keys.files)
    kb = content.key_body(b, ids=keys.ids, files=keys.files)
    back = {v: k for k, v in keys.ids.items()}
    out: list[dict] = []
    for name in sorted(set(ka) | set(kb)):
        x, y = ka.get(name), kb.get(name)
        if x == y:
            continue
        if name in TEXT_FIELDS and (isinstance(x, (dict, str)) or isinstance(y, (dict, str))):
            xs = x if isinstance(x, dict) else {None: x} if x is not None else {}
            ys = y if isinstance(y, dict) else {None: y} if y is not None else {}
            for slot in sorted(set(xs) | set(ys), key=lambda s: s or ""):
                if xs.get(slot) != ys.get(slot):
                    # the texts as written (a, b), not as compared: the reader sees the words
                    ra, rb = a.get(name), b.get(name)
                    fa = ra.get(slot) if isinstance(ra, dict) else ra
                    fb = rb.get(slot) if isinstance(rb, dict) else rb
                    out.append({"field": name, "slot": slot, "kind": "text", "from": _text(fa), "to": _text(fb),
                                "added": [], "removed": []})
            continue
        if name in STRING_SETS + REF_SETS + SOURCE_SETS or (isinstance(x, list) or isinstance(y, list)):
            xs = [json.dumps(v, ensure_ascii=False, sort_keys=True) for v in x or []]
            ys = [json.dumps(v, ensure_ascii=False, sort_keys=True) for v in y or []]
            added = [json.loads(v) for v in ys if v not in xs]
            removed = [json.loads(v) for v in xs if v not in ys]
            kind = "refs" if name in REF_SETS else "sources" if name in SOURCE_SETS else "set"
            out.append({"field": name, "slot": None, "kind": kind, "from": None, "to": None,
                        "added": _values(conn, added, back), "removed": _values(conn, removed, back)})
            continue
        out.append({"field": name, "slot": None, "kind": "value", "from": _text(x), "to": _text(y), "added": [],
                    "removed": []})
    return out


def _values(conn, items: list, back: Mapping[str, str]) -> list[dict]:
    refs = []
    for v in items:
        if isinstance(v, str) and v.startswith("atm:"):
            local = back.get(v.split(":", 1)[1], v.split(":", 1)[1])
            refs.append(f"atm:{local}")
    labels = _labels(conn, refs) if refs else {}
    out = []
    for v in items:
        if isinstance(v, str) and v.startswith("atm:"):
            ref = f"atm:{back.get(v.split(':', 1)[1], v.split(':', 1)[1])}"
            out.append({"label": labels.get(ref, ref), "ref": ref})
        elif isinstance(v, dict):
            label = v.get("quote") or v.get("title") or v.get("digest") or json.dumps(v, ensure_ascii=False)
            out.append({"label": str(label), "ref": None})
        else:
            out.append({"label": str(v), "ref": None})
    return out


# --- the screen «Версии»: lines and dots ---

def _rows(conn, atoms: Sequence[uuid.UUID]) -> list[dict]:
    return [dict(zip(("id", "atom", "wire", "n", "parents", "recorded_at", "agent", "review_state", "payload"), r))
            for r in conn.execute(
                "SELECT r.id, r.atom_id, coalesce(r.origin, r.id), r.n, r.parents, r.recorded_at, cs.agent, "
                "r.review_state, r.payload FROM atom_revision r JOIN changeset cs ON cs.id = r.changeset_id "
                f"WHERE r.atom_id = ANY(%s::uuid[]) AND {visibility.revision_sql('r')} ORDER BY r.atom_id, r.n",
                (list(atoms),))]


def point(conn, revision: uuid.UUID | None) -> dict | None:
    """VersionPoint of a revision (local or wire id)."""
    if revision is None:
        return None
    row = conn.execute("SELECT r.id, r.atom_id, r.n, r.recorded_at, cs.agent, a.crystal FROM atom_revision r "
                       "JOIN atom a ON a.id = r.atom_id JOIN changeset cs ON cs.id = r.changeset_id "
                       "WHERE r.id = %(r)s OR r.origin = %(r)s ORDER BY (r.id = %(r)s) DESC LIMIT 1",
                       {"r": revision}).fetchone()
    if row is None:
        return None
    rid, atom, n, at, agent, crystal = row
    line = "mine" if not store.is_cloud(conn, crystal) else _crystal(conn, crystal)["name"]
    return {"revision_id": str(rid), "ref": f"atm:{atom}", "line": line, "n": n, "who": _who(conn, agent),
            "at": at.isoformat()}


def graph(conn: psycopg.Connection, ref, *, at=None, cursor=None, limit=50, agent=None, team=False,
          principal=None) -> dict:
    """VersionGraph (GET /records/{ref}/versions)."""
    from .. import records
    _, record_id = records.resolve(conn, ref)
    items, seen = _pairs(conn, record_id)
    if record_id not in seen:
        raise records.RecordNotFound(f"no record {ref}")
    own_rows = [f for f in items if state_name(f) is not None and f.own.atom in seen
                and (f.cloud is None or f.cloud.atom in seen)]
    own_atom = own_rows[0].own.atom if own_rows else record_id
    person = str(agent or "").startswith("person:")
    is_cloud_record = bool(own_rows) and own_atom != record_id
    lines: list[dict] = []
    atoms = [own_atom]
    lines.append({"id": "mine" if not store.is_cloud(conn, _atom_crystal(conn, own_atom)) else "cloud",
                  "ref": f"atm:{own_atom}", "kind": "own" if own_rows or not _is_cloud_atom(conn, own_atom)
                  else "cloud", "crystal": _crystal(conn, _atom_crystal(conn, own_atom)), "who": None,
                  "other_device": False, "head": None, "state": None, "base": None, "synced_at": None,
                  "connection": None, "answer": None, "can": []})
    line_of = {own_atom: lines[0]["id"]}
    for i, f in enumerate(own_rows):
        if f.cloud is None or f.own.atom != own_atom:
            continue
        remote = _remote(conn, f.pair.crystal)
        last = f.last
        key = f"cloud{i}"
        line_of[f.cloud.atom] = key
        atoms.append(f.cloud.atom)
        lines.append({"id": key, "ref": f"atm:{f.cloud.atom}", "kind": "cloud",
                      "crystal": _crystal(conn, f.pair.crystal), "who": None, "other_device": False,
                      "head": str(f.cloud.revision) if f.cloud.revision else str(f.pair.wire),
                      "state": state_name(f), "base": str(f.base_revision) if f.base_revision else None,
                      "synced_at": remote["synced_at"], "connection": remote["connection"],
                      "answer": {"id": str(last.id), "answer": last.answer, "at": last.at.isoformat()}
                      if last and last.answer in ("keep", "update", "merge", "own", "send", "same") else None,
                      "can": ["compare", "different"] if person else ["compare"]})
    rows = _rows(conn, atoms)
    heads = {}
    for r in rows:
        if r["review_state"] in ("none", "accepted"):
            heads[r["atom"]] = r["id"]
    for line in lines:
        atom = next((a for a, k in line_of.items() if k == line["id"]), None)
        if atom is not None and heads.get(atom):
            line["head"] = str(heads[atom])
    if lines[0]["head"] is None:
        lines[0]["head"] = str(heads.get(own_atom) or (rows[-1]["id"] if rows else uuid.UUID(int=0)))
    wire_to_local = {r["wire"]: r["id"] for r in rows}
    bases = {f.base_revision for f in own_rows if f.base_revision}
    kept = {a.seen_revision for f in own_rows for a in f.answers if a.answer == "keep" and a.undone_at is None}
    own_keys = store.Keys(conn)
    own_keys.prepare([r["payload"] for r in rows])
    cloud_keys = {own_keys.key(r["payload"]) for r in rows if r["atom"] != own_atom}
    nodes = []
    previous: dict[uuid.UUID, uuid.UUID] = {}
    branch_lines: dict[str, str] = {}
    for r in rows:
        line = line_of.get(r["atom"], "mine")
        if r["review_state"] in ("pending", "declined") and r["atom"] != own_atom:
            author = r["agent"] or "?"
            if author not in branch_lines:
                key = f"branch{len(branch_lines)}"
                branch_lines[author] = key
                lines.append({"id": key, "ref": None, "kind": "branch", "crystal": lines[-1]["crystal"]
                              if len(lines) > 1 else None, "who": _who(conn, author),
                              "other_device": author == agent, "head": str(r["id"]), "state": None, "base": None,
                              "synced_at": None, "connection": None, "answer": None, "can": ["compare"]})
            line = branch_lines[author]
            next(x for x in lines if x["id"] == line)["head"] = str(r["id"])
        parents = [wire_to_local.get(p, p) for p in (r["parents"] or [])] or \
            ([previous[r["atom"]]] if r["atom"] in previous else [])
        if r["review_state"] in ("none", "accepted"):
            previous[r["atom"]] = r["id"]
        is_own = r["atom"] == own_atom
        current = heads.get(r["atom"]) == r["id"]
        can = _node_can(r, is_own=is_own, current=current, has_own=bool(own_rows) and not is_cloud_record,
                        person=person, line=line)
        nodes.append({"id": str(r["id"]), "line": line, "n": r["n"], "parents": [str(p) for p in parents],
                      "at": r["recorded_at"].isoformat(), "who": _who(conn, r["agent"]), "current": current,
                      "shared": r["wire"] in bases or (is_own and r["id"] in bases),
                      "merge": len(r["parents"] or []) > 1, "sent": False,
                      "only_yours": is_own and bool(own_rows) and own_keys.key(r["payload"]) not in cloud_keys,
                      "kept": r["wire"] in kept, "has_text": True, "folded": 0,
                      "proposal": None, "can": can})
    nodes.sort(key=lambda n: (n["at"], n["id"]), reverse=True)
    nodes = _fold(nodes)
    start = int(cursor) if isinstance(cursor, str) and cursor.isdigit() else 0
    if at is not None:
        index = next((i for i, n in enumerate(nodes) if n["id"] == str(at)), None)
        if index is not None:
            start = (index // limit) * limit
    page = nodes[start:start + limit]
    shown = str(at) if at is not None else lines[0]["head"]
    server = "old" if any(server_ok(conn, f.pair.crystal) is False for f in own_rows) else "ok"
    return {"shown": shown, "versions": lines, "nodes": page,
            "next": str(start + limit) if start + limit < len(nodes) else None, "shortened": False,
            "server": server}


def _atom_crystal(conn, atom: uuid.UUID) -> uuid.UUID:
    return conn.execute("SELECT crystal FROM atom WHERE id = %s", (atom,)).fetchone()[0]


def _is_cloud_atom(conn, atom: uuid.UUID) -> bool:
    return store.is_cloud(conn, _atom_crystal(conn, atom))


def _node_can(r: Mapping, *, is_own: bool, current: bool, has_own: bool, person: bool, line: str) -> list[str]:
    if not person:
        return []
    if line.startswith("branch"):
        return ["take", "merge"] if has_own else ["own"]
    if is_own:
        return [] if current else ["take"]
    return ["take", "merge"] if has_own else ["own"]


IMPORTANT = ("current", "shared", "merge", "sent", "kept")


def _fold(nodes: list[dict], run: int = 3) -> list[dict]:
    """Fold long runs of ordinary dots of one line into one row (folded = how many it stands for)."""
    out: list[dict] = []
    pending: list[dict] = []

    def flush():
        if len(pending) > run:
            head = dict(pending[0])
            head["folded"] = len(pending) - 1
            out.append(head)
        else:
            out.extend(pending)
        pending.clear()

    for n in nodes:
        ordinary = not any(n[k] for k in IMPORTANT) and not n["proposal"]
        if ordinary and (not pending or pending[-1]["line"] == n["line"]):
            pending.append(n)
            continue
        flush()
        if ordinary:
            pending.append(n)
        else:
            out.append(n)
    flush()
    return out


def compare(conn: psycopg.Connection, ref, a, b, *, agent=None, team=False, principal=None) -> dict:
    """VersionCompare (GET /records/{ref}/versions/compare): two dots of this record or of its versions."""
    from .. import records
    _, record_id = records.resolve(conn, ref)
    items, seen = _pairs(conn, record_id)
    if record_id not in seen:
        raise records.RecordNotFound(f"no record {ref}")
    allowed = {record_id} | {f.own.atom for f in items if f.own.atom in seen} | \
        {f.cloud.atom for f in items if f.cloud and f.cloud.atom in seen}
    bodies = []
    for revision in (a, b):
        row = conn.execute(f"SELECT r.atom_id, r.payload FROM atom_revision r WHERE (r.id = %(r)s OR r.origin = %(r)s) "
                           f"AND {visibility.revision_sql('r')} ORDER BY (r.id = %(r)s) DESC LIMIT 1",
                           {"r": revision}).fetchone()
        if row is None or row[0] not in allowed:
            raise records.RecordNotFound(f"no revision {revision} of {ref}")
        bodies.append(row[1])
    found = changes(conn, bodies[0], bodies[1])
    return {"from": point(conn, a), "to": point(conn, b), "same": not found, "changes": found}


# --- for agents (amemo_get) ---

def for_agent(conn: psycopg.Connection, record_id: uuid.UUID) -> list[dict]:
    """versions of a record for an agent: [{ref, crystal, state, at}] of the versions it may read that are newer or
    apart; nothing about the others."""
    items, seen = _pairs(conn, record_id)
    out = []
    for f in items:
        name = state_name(f)
        if name not in ("newer", "apart_clean", "apart_same", "mine_newer") or f.cloud is None:
            continue
        if f.own.atom not in seen or f.cloud.atom not in seen:
            continue
        other = f.cloud if f.own.atom == record_id else f.own
        crystal = f.pair.crystal if f.own.atom == record_id else f.own.crystal
        state = "newer" if (name == "newer") == (f.own.atom == record_id) and name != "mine_newer" else \
            "apart" if name.startswith("apart") else "older"
        out.append({"ref": f"atm:{other.atom}", "crystal": _crystal(conn, crystal), "state": state,
                    "at": other.recorded_at.isoformat() if other.recorded_at else None})
    return out
