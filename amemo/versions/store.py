"""Pairs and answers of the versions of one record (plan part 3, (b); migration 0059: version_pair, version_answer).

A pair is an own record (a row of a personal crystal) and its version in a cloud crystal (a row of a crystal that
copies a server: crystal.mirror, or a remote). It is found:
- id      — the cloud row's wire id (coalesce(origin, id)) is the own record's id (also written by the exchange);
- publish — the record was published and came back home (part 2 writes it);
- own     — «Вести свою версию» made the own record from the cloud one;
- copy    — an earlier «Сделать личную копию» (its changeset reason «personal copy of atm:…»);
- import  — one note imported twice: same import source, vault, path and hash (one to one);
- equal   — «Считать одной записью»: exactly equal records written separately (equal version keys, one to one).
Nothing here trusts what a server says about parents: the base of a comparison is the cloud text of the newest
answer, else the common revision proven from this computer (content.common_revision).

The state of a pair is computed from facts each time (state.state), so it is the same after every exchange and
restart; a pair is compared again whenever either row has a new current revision. The facts of every pair of a
crystal are read with one statement (facts), also for 20 000 records; version keys are computed here, in Python.
"""
from __future__ import annotations

import hashlib
import uuid
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

import psycopg
from psycopg.types.json import Jsonb

from .. import canon, records
from ..ids import uuid7
from . import content, merge, state
from .errors import VersionError

RETIRED = state.RETIRED
LIVE = ("draft", "needs_review", "auto_verified", "verified")
SILENT = "model:amemo-versions"            # the program itself: the silent answer «same» (rule 5 of the promise)
CLOUD_CRYSTAL = ("(cr.mirror IS NOT NULL OR EXISTS (SELECT 1 FROM remote rt WHERE rt.crystal = cr.id))")
CLOUD_OF_B = "(cb.mirror IS NOT NULL OR EXISTS (SELECT 1 FROM remote rt WHERE rt.crystal = cb.id))"
# a personal crystal: not a copy of a server, not merged away, not the Catalyst memory
PERSONAL_CRYSTAL = (f"(NOT {CLOUD_CRYSTAL} AND cr.retired_at IS NULL AND NOT EXISTS (SELECT 1 FROM "
                    "catalyst_destination cd WHERE cd.crystal = cr.id AND cd.purpose = 'catalyst'))")


def now() -> datetime:
    return datetime.now(timezone.utc)


# --- crystals ---

def cloud_crystals(conn: psycopg.Connection) -> dict[uuid.UUID, str]:
    """The crystals that copy a server: id → name."""
    return {r[0]: r[1] for r in conn.execute(f"SELECT cr.id, cr.name FROM crystal cr WHERE {CLOUD_CRYSTAL}")}


def is_cloud(conn: psycopg.Connection, crystal) -> bool:
    return conn.execute(f"SELECT {CLOUD_CRYSTAL} FROM crystal cr WHERE cr.id = %s", (crystal,)).fetchone() \
        in ((True,),)


def require_cloud(conn: psycopg.Connection, crystal) -> tuple[uuid.UUID, str]:
    try:
        cid = uuid.UUID(str(crystal))
    except ValueError:
        raise VersionError(f"{crystal!r}: a crystal id is required", code="bad_request", status=400) from None
    row = conn.execute(f"SELECT cr.id, cr.name, {CLOUD_CRYSTAL} FROM crystal cr WHERE cr.id = %s", (cid,)).fetchone()
    if row is None:
        raise VersionError(f"no crystal {cid}", code="crystal_not_found", status=404)
    if not row[2]:
        raise VersionError(f"the crystal {row[1]!r} is personal: versions are kept against a cloud crystal",
                           code="not_cloud")
    return row[0], row[1]


# --- pairs ---

@dataclass(frozen=True)
class Pair:
    id: uuid.UUID
    mine: uuid.UUID
    crystal: uuid.UUID
    wire: uuid.UUID
    cloud: uuid.UUID | None
    found: str
    different: datetime | None


PAIR_COLUMNS = "id, mine, crystal, wire, cloud, found, different"


def _pair(row) -> Pair:
    return Pair(*row)


def pairs_of(conn: psycopg.Connection, record_id: uuid.UUID) -> list[Pair]:
    """Pairs where the record is the own side or the cloud side, the newest first."""
    return [_pair(r) for r in conn.execute(
        f"SELECT {PAIR_COLUMNS} FROM version_pair WHERE mine = %(id)s OR cloud = %(id)s ORDER BY created_at DESC, id",
        {"id": record_id})]


def pair_by_id(conn: psycopg.Connection, pair_id) -> Pair | None:
    row = conn.execute(f"SELECT {PAIR_COLUMNS} FROM version_pair WHERE id = %s", (pair_id,)).fetchone()
    return _pair(row) if row else None


def make_pair(conn: psycopg.Connection, mine: uuid.UUID, crystal: uuid.UUID, wire: uuid.UUID,
              cloud: uuid.UUID | None, found: str) -> Pair:
    """The pair of an own record and a cloud crystal (one per both); an existing pair keeps how it was found and gets
    its cloud row back when the copy came again, only a row with its own wire id (exchange-r4-5)."""
    row = conn.execute(
        f"INSERT INTO version_pair (id, mine, crystal, wire, cloud, found) VALUES (%s, %s, %s, %s, %s, %s) "
        "ON CONFLICT (mine, crystal) DO UPDATE SET cloud = CASE WHEN version_pair.wire = EXCLUDED.wire "
        "THEN coalesce(version_pair.cloud, EXCLUDED.cloud) ELSE version_pair.cloud END "
        f"RETURNING {PAIR_COLUMNS}", (uuid7(), mine, crystal, wire, cloud, found)).fetchone()
    return _pair(row)


def discover(conn: psycopg.Connection, *, crystal: uuid.UUID | None = None,
             record: uuid.UUID | None = None) -> int:
    """Write the pairs that are certain: by id, by an earlier personal copy, by one imported note (same import path
    and hash). Idempotent; a copy that came again gets its cloud row back. crystal — only this cloud crystal;
    record — only pairs of this record (either side), read without a pass over the base (actions-11). How many
    pairs were written or completed. A writing call: settle() runs it, never a reading route."""
    if record is not None:
        return _make_pairs(conn, _found_for_record(conn, record))
    # a base that already holds a pair waiting in the crystal its own record moved into heals here (exchange-r4-1)
    # only when the server is shown to hold it as its own row: a publishing the exchange takes back brings the record
    # home to its pair and its answers (r5-waiting-pair-answers-lost)
    conn.execute("DELETE FROM version_pair p USING atom a WHERE p.cloud IS NULL AND a.id = p.mine "
                 "AND a.crystal = p.crystal AND (%(c)s::uuid IS NULL OR p.crystal = %(c)s) "
                 "AND EXISTS (SELECT 1 FROM sync_known k JOIN remote rt ON rt.id = k.remote "
                 "WHERE k.ref = p.mine AND k.confirmed AND rt.crystal = p.crystal)", {"c": crystal})
    made = _pairs_by_id(conn, crystal)
    made += _make_pairs(conn, _found_in_crystal(conn, crystal), analyze=False)
    if made >= 500:
        _analyze_pairs(conn, made)
    return made


def _pairs_by_id(conn, crystal: uuid.UUID | None) -> int:
    """The pairs found by id, written where they are found: the cloud row's wire id (its origin) is the own record's
    id. Two set statements whatever the number (a first connection of 20 000 records): a pair that waits for its
    cloud row gets it back, then the new pairs, ids made by the database. Nothing goes through Python per pair."""
    # the few cloud and personal crystals first: the statements below then test a crystal id, not the rules of
    # a crystal once per row
    clouds = [c for (c,) in conn.execute(f"SELECT cb.id FROM crystal cb WHERE {CLOUD_OF_B} "
                                         "AND (%(crystal)s::uuid IS NULL OR cb.id = %(crystal)s)", {"crystal": crystal})]
    personal = [c for (c,) in conn.execute(f"SELECT cr.id FROM crystal cr WHERE {PERSONAL_CRYSTAL}")]
    if not clouds or not personal:
        return 0
    params = {"clouds": clouds, "personal": personal}
    # the same wire id on both sides (exchange-r4-4): an own record with origin W (an import beside a cloud row) is
    # the version of a cloud row whose id is W, and of one whose origin is W
    found = ("FROM atom b JOIN atom a ON coalesce(a.origin, a.id) = coalesce(b.origin, b.id) AND a.id <> b.id "
             "WHERE b.crystal = ANY(%(clouds)s::uuid[]) AND a.crystal = ANY(%(personal)s::uuid[]) "
             "AND NOT EXISTS (SELECT 1 FROM version_pair vp WHERE vp.cloud = b.id)")
    made = 0
    if conn.execute("SELECT EXISTS (SELECT 1 FROM version_pair WHERE cloud IS NULL "
                    "AND crystal = ANY(%(clouds)s::uuid[]))", params).fetchone()[0]:
        made += conn.execute(
            f"UPDATE version_pair v SET cloud = q.cloud FROM (SELECT a.id AS mine, b.crystal, b.id AS cloud, "
            f"coalesce(b.origin, b.id) AS wire {found}) q "
            # a pair that waits for another wire id keeps waiting for it (exchange-r4-5)
            "WHERE v.mine = q.mine AND v.crystal = q.crystal AND v.cloud IS NULL AND v.wire = q.wire",
            params).rowcount
    # one cloud row per own record and crystal (the unique index atom_crystal_origin): no conflict inside the
    # statement; ON CONFLICT only for an exchange writing the same pair at the same time
    made += conn.execute(
        "INSERT INTO version_pair (id, mine, crystal, wire, cloud, found) "
        f"SELECT uuidv7(), a.id, b.crystal, coalesce(b.origin, b.id), b.id, 'id' {found} "
        "AND NOT EXISTS (SELECT 1 FROM version_pair v WHERE v.mine = a.id AND v.crystal = b.crystal) "
        "ON CONFLICT DO NOTHING", params).rowcount
    return made


def _found_in_crystal(conn, crystal: uuid.UUID | None) -> list[tuple]:
    params = {"crystal": crystal}
    cond = ("(%(crystal)s::uuid IS NULL OR b.crystal = %(crystal)s) "
            "AND NOT EXISTS (SELECT 1 FROM version_pair vp WHERE vp.cloud = b.id)")
    # a cloud row paired already is not looked at again (one query for 20 000 pairs, not one per pair); a copy that
    # came again has no pair with its row and is still found. When every cloud row has its pair, nothing is read
    if not conn.execute(f"SELECT EXISTS (SELECT 1 FROM atom b JOIN crystal cb ON cb.id = b.crystal "
                        f"WHERE {CLOUD_OF_B} AND {cond})", params).fetchone()[0]:
        return []
    found = []
    # (by id: written before, _pairs_by_id; the rows it paired are not looked at here)
    # by an earlier personal copy: the first revision of the own record was written «personal copy of atm:<cloud>»
    found += [(a, c, w, b, "copy") for a, c, w, b in conn.execute(
        "SELECT a.id, b.crystal, coalesce(b.origin, b.id), b.id FROM atom a JOIN crystal cr ON cr.id = a.crystal "
        "JOIN atom_revision r ON r.atom_id = a.id AND r.n = 1 JOIN changeset cs ON cs.id = r.changeset_id "
        "JOIN atom b ON cs.reason = 'personal copy of atm:' || b.id::text JOIN crystal cb ON cb.id = b.crystal "
        f"WHERE cs.reason LIKE 'personal copy of atm:%%' AND {PERSONAL_CRYSTAL} AND {CLOUD_OF_B} AND {cond}",
        params)]
    # one note imported at home and on the server: the same source, vault, path and hash, one to one. Only when some
    # cloud row has no pair yet: the query reads the current text of every record
    found += [(a, c, w, b, "import") for a, c, w, b in conn.execute(
        # only records that ever carried an import hash (the partial index atom_revision_import_hash of 0059)
        "WITH cand AS MATERIALIZED (SELECT DISTINCT r.atom_id FROM atom_revision r "
        "  WHERE r.payload->'provenance' ? 'import_hash'), "
        "own AS (SELECT a.id, p.payload->'provenance' AS pv FROM cand JOIN atom a ON a.id = cand.atom_id "
        "  JOIN crystal cr ON cr.id = a.crystal "
        f"  JOIN atom_current p ON p.atom_id = a.id WHERE {PERSONAL_CRYSTAL} "
        "  AND p.payload->'provenance' ? 'import_hash' AND p.payload->'provenance' ? 'import_path'), "
        "cloud AS (SELECT b.id, b.crystal, coalesce(b.origin, b.id) AS wire, p.payload->'provenance' AS pv "
        "  FROM cand JOIN atom b ON b.id = cand.atom_id JOIN crystal cb ON cb.id = b.crystal "
        "  JOIN atom_current p ON p.atom_id = b.id "
        f"  WHERE {CLOUD_OF_B} "
        "  AND p.payload->'provenance' ? 'import_hash' AND p.payload->'provenance' ? 'import_path'), "
        "m AS (SELECT own.id AS a, cloud.crystal AS c, cloud.wire AS w, cloud.id AS b, "
        "  count(*) OVER (PARTITION BY own.id, cloud.crystal) AS na, count(*) OVER (PARTITION BY cloud.id) AS nb "
        "  FROM own JOIN cloud ON own.pv->'import_hash' = cloud.pv->'import_hash' "
        "  AND own.pv->'import_path' = cloud.pv->'import_path' "
        "  AND own.pv->'import_vault' IS NOT DISTINCT FROM cloud.pv->'import_vault' "
        "  AND own.pv->'import_source' IS NOT DISTINCT FROM cloud.pv->'import_source') "
        f"SELECT m.a, m.c, m.w, m.b FROM m JOIN atom b ON b.id = m.b WHERE m.na = 1 AND m.nb = 1 AND {cond}",
        params)]
    # a pair that waits for its cloud row (it was removed: disconnected, purged) and a row with its wire id came
    # again: whatever found it first (an own version «Вести свою версию» has a new id and no rule above finds it)
    # never the record itself, and only while my record is at home (exchange-r4-1)
    found += [(a, c, w, b, how) for a, c, w, b, how in conn.execute(
        "SELECT p.mine, p.crystal, p.wire, b.id, p.found FROM version_pair p JOIN atom b ON b.crystal = p.crystal "
        "AND coalesce(b.origin, b.id) = p.wire JOIN crystal cb ON cb.id = b.crystal JOIN atom a ON a.id = p.mine "
        f"JOIN crystal cr ON cr.id = a.crystal WHERE p.cloud IS NULL AND b.id <> p.mine AND {CLOUD_OF_B} "
        f"AND {PERSONAL_CRYSTAL} AND {cond}", params)]
    return found


_IMPORT_KEYS = ("import_hash", "import_path", "import_vault", "import_source")


def _found_for_record(conn, record: uuid.UUID) -> list[tuple]:
    """The certain pairs one record can gain, read from that record only: its id, its first revision and its own
    import fields. The import match reads the revisions that carry the same import hash, not the current text of
    every record."""
    row = conn.execute(f"SELECT a.crystal, coalesce(a.origin, a.id), {CLOUD_CRYSTAL}, {PERSONAL_CRYSTAL} "
                       "FROM atom a JOIN crystal cr ON cr.id = a.crystal WHERE a.id = %s", (record,)).fetchone()
    if row is None:
        return []
    home, wire, cloud_side, personal = row
    if cloud_side and conn.execute("SELECT 1 FROM version_pair WHERE cloud = %s", (record,)).fetchone():
        return []                                   # a cloud row with its pair: nothing more to find
    if not cloud_side and not personal:
        return []
    found = []
    unpaired = "NOT EXISTS (SELECT 1 FROM version_pair vp WHERE vp.cloud = b.id)"
    if cloud_side:
        found += [(a, home, wire, record, "id") for (a,) in conn.execute(
            f"SELECT a.id FROM atom a JOIN crystal cr ON cr.id = a.crystal WHERE (a.id = %(w)s OR a.origin = %(w)s) "
            f"AND a.id <> %(r)s AND {PERSONAL_CRYSTAL}", {"w": wire, "r": record})]
        found += [(a, home, wire, record, "copy") for (a,) in conn.execute(
            "SELECT a.id FROM changeset cs JOIN atom_revision r ON r.changeset_id = cs.id AND r.n = 1 "
            f"JOIN atom a ON a.id = r.atom_id JOIN crystal cr ON cr.id = a.crystal WHERE cs.reason = %s "
            f"AND {PERSONAL_CRYSTAL}", (f"personal copy of atm:{record}",))]
    else:
        found += [(record, c, w, b, "id") for b, c, w in conn.execute(
            "SELECT b.id, b.crystal, coalesce(b.origin, b.id) FROM atom b JOIN crystal cb ON cb.id = b.crystal "
            f"WHERE (b.origin = %(w)s OR b.id = %(w)s) AND b.id <> %(r)s AND {CLOUD_OF_B} AND {unpaired}",
            {"r": record, "w": wire})]
        first = conn.execute("SELECT cs.reason FROM atom_revision r JOIN changeset cs ON cs.id = r.changeset_id "
                             "WHERE r.atom_id = %s AND r.n = 1", (record,)).fetchone()
        if first and (first[0] or "").startswith("personal copy of atm:"):
            try:
                copied = uuid.UUID(first[0].removeprefix("personal copy of atm:"))
            except ValueError:
                copied = None
            found += [(record, c, w, b, "copy") for b, c, w in conn.execute(
                "SELECT b.id, b.crystal, coalesce(b.origin, b.id) FROM atom b JOIN crystal cb ON cb.id = b.crystal "
                f"WHERE b.id = %s AND {CLOUD_OF_B} AND {unpaired}", (copied,))] if copied else []
    found += _import_match(conn, record, cloud_side)
    return found


def _current(conn, atoms: Sequence[uuid.UUID]) -> dict[uuid.UUID, dict]:
    return {a: p for a, _, _, _, _, _, p, _, _ in conn.execute(SIDES, {"atoms": list(atoms)}) if p is not None}


def _import_match(conn, record: uuid.UUID, cloud_side: bool) -> list[tuple]:
    body = _current(conn, [record]).get(record) or {}
    pv = body.get("provenance") if isinstance(body.get("provenance"), dict) else {}
    if not pv.get("import_hash") or not pv.get("import_path"):
        return []
    want = {k: pv.get(k) for k in _IMPORT_KEYS}
    # every record that ever carried this import hash; the current text of each decides
    rows = conn.execute(
        f"SELECT DISTINCT r.atom_id, a.crystal, coalesce(a.origin, a.id), {CLOUD_CRYSTAL}, {PERSONAL_CRYSTAL} "
        "FROM atom_revision r JOIN atom a ON a.id = r.atom_id JOIN crystal cr ON cr.id = a.crystal "
        "WHERE r.payload->'provenance'->>'import_hash' = %s", (want["import_hash"],)).fetchall()
    current = _current(conn, [r[0] for r in rows])
    same = [r for r in rows if {k: (current.get(r[0], {}).get("provenance") or {}).get(k) for k in _IMPORT_KEYS}
            == want]
    own = [r for r in same if r[4]]
    clouds = [r for r in same if r[3]]
    if cloud_side:
        mine = [r for r in own]
        crystal_of = {r[0]: r for r in clouds}
        me = crystal_of.get(record)
        if me is None or len(mine) != 1 or sum(1 for r in clouds if r[1] == me[1]) != 1:
            return []
        if conn.execute("SELECT 1 FROM version_pair WHERE mine = %s AND crystal = %s", (mine[0][0], me[1])).fetchone():
            return []
        return [(mine[0][0], me[1], me[2], record, "import")]
    if len(own) != 1:
        return []
    out = []
    for crystal_id in {r[1] for r in clouds}:
        here = [r for r in clouds if r[1] == crystal_id]
        if len(here) == 1 and not conn.execute("SELECT 1 FROM version_pair WHERE cloud = %s", (here[0][0],)).fetchone():
            out.append((record, crystal_id, here[0][2], here[0][0], "import"))
    return out


def _make_pairs(conn, found: Sequence[tuple], *, analyze: bool = True) -> int:
    """Write found pairs in one statement (a first connection of 20 000 records). One pair per cloud row and per own
    record and crystal; a cloud row paired with another own record stays as it is."""
    rows, clouds, owns = [], set(), set()
    for mine, crystal_id, wire, cloud, how in found:
        if cloud in clouds or (mine, crystal_id) in owns:
            continue
        clouds.add(cloud)
        owns.add((mine, crystal_id))
        rows.append((uuid7(), mine, crystal_id, wire, cloud, how))
    if not rows:
        return 0
    cols = [list(x) for x in zip(*rows)]
    q = ("unnest(%s::uuid[], %s::uuid[], %s::uuid[], %s::uuid[], %s::uuid[], %s::text[]) "
         "q(id, mine, crystal, wire, cloud, found)")
    # a copy that came again: its pair gets the cloud row back; then the new pairs, without a conflict check per
    # row where none can be (a first connection of 20 000 records is one plain insert)
    made = conn.execute(
        f"UPDATE version_pair v SET cloud = q.cloud FROM {q} WHERE v.mine = q.mine AND v.crystal = q.crystal "
        "AND v.cloud IS NULL AND NOT EXISTS (SELECT 1 FROM version_pair o WHERE o.cloud = q.cloud)", cols).rowcount
    made += conn.execute(
        "INSERT INTO version_pair (id, mine, crystal, wire, cloud, found) "
        f"SELECT q.id, q.mine, q.crystal, q.wire, q.cloud, q.found FROM {q} "
        "WHERE NOT EXISTS (SELECT 1 FROM version_pair v WHERE v.cloud = q.cloud) "
        "AND NOT EXISTS (SELECT 1 FROM version_pair v WHERE v.mine = q.mine AND v.crystal = q.crystal) "
        "ON CONFLICT DO NOTHING", cols).rowcount
    if analyze and made >= 500:
        _analyze_pairs(conn, made)
    return made


def _analyze_pairs(conn, made: int) -> None:
    """Many pairs at once (a first connection): the planner would still count the table as empty and choose nested
    loops over thousands of rows for the summary that follows. Only when it pays: the new pairs are at least as many
    as the planner knew before (the table at least doubled); a few hundred more in a large table change no plan."""
    known = conn.execute("SELECT reltuples FROM pg_class WHERE oid = 'version_pair'::regclass").fetchone()[0]
    if known is None or known < 0 or made >= known:
        conn.execute("ANALYZE version_pair")


# --- bodies between the two sides ---

OWN_FIELDS = ("key", "provenance", "confidence")


def map_refs(value: Any, ids: Mapping[str, str]) -> Any:
    """Every atm:/ent: reference of a body through ids (old id → new id)."""
    if isinstance(value, str):
        return canon.CANON_REF.sub(lambda m: f"{m.group(1)}:{ids.get(m.group(2), m.group(2))}", value)
    if isinstance(value, dict):
        return {k: map_refs(v, ids) for k, v in value.items()}
    if isinstance(value, list):
        return [map_refs(v, ids) for v in value]
    return value


def ref_ids(*bodies: Any) -> set[str]:
    """The record ids (normalized) that bodies name."""
    out: set[str] = set()
    for body in bodies:
        if body is None:
            continue
        for m in canon.CANON_REF.finditer(_flat(body)):
            try:
                out.add(str(uuid.UUID(m.group(2))))
            except ValueError:
                continue
    return out


def own_body(taken: Mapping[str, Any], own: Mapping[str, Any], cloud_to_own: Mapping[str, str]) -> dict:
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
    return map_refs(body, cloud_to_own) if cloud_to_own else body


def cloud_to_own(conn: psycopg.Connection, *bodies: Any, ids: Iterable[str] | None = None) -> dict[str, str]:
    """Cloud rows named in bodies that have an own version: cloud id → own id (one statement)."""
    wanted = sorted(set(ids) if ids is not None else ref_ids(*bodies))
    if not wanted:
        return {}
    return {str(c): str(m) for c, m in conn.execute(
        "SELECT cloud, min(mine::text)::uuid FROM version_pair WHERE cloud = ANY(%s::uuid[]) AND different IS NULL "
        "GROUP BY cloud", (wanted,))}


def inputs(conn: psycopg.Connection, own: Mapping[str, Any], base: Mapping | None, other: Mapping[str, Any], *,
           ids: Mapping[str, str] | None = None) -> tuple[dict | None, dict, dict]:
    """The three texts of a merge of my version with a cloud text, as one function makes them for the state, the
    previews, the merge and the bulk merge (actions-6, actions-8): base and other with my own fields and with
    references to cloud rows that have an own version turned into those own records. ids — cloud_to_own, when
    the caller read it for many pairs at once."""
    ids = cloud_to_own(conn, base, other) if ids is None else ids
    own = dict(own or {})
    return (own_body(base, own, ids) if base is not None else None), own, own_body(other, own, ids)


def to_wire(conn: psycopg.Connection, body: Mapping) -> dict:
    """A stored cloud text with references by wire id (coalesce(origin, id)): the local ids of cloud rows die with
    a disconnection, the wire ids do not (actions-7)."""
    wanted = sorted(ref_ids(body))
    if not wanted:
        return dict(body)
    ids = {str(a): str(o) for a, o in conn.execute(
        "SELECT id, origin FROM atom WHERE id = ANY(%s::uuid[]) AND origin IS NOT NULL AND origin <> id", (wanted,))}
    return map_refs(dict(body), ids) if ids else dict(body)


def wire_to_local(conn: psycopg.Connection, crystal: uuid.UUID, ids: Iterable[str]) -> dict[str, str]:
    """Wire ids → local ids for texts of one cloud crystal: its row with that wire id, or, when the copy no longer
    has it, the own record paired by that wire id. Ids that are local already stay (they are not in the map)."""
    wanted = sorted(set(ids))
    if not wanted:
        return {}
    out = {str(o): str(a) for o, a in conn.execute(
        "SELECT origin, id FROM atom WHERE crystal = %s AND origin = ANY(%s::uuid[]) AND origin <> id",
        (crystal, wanted))}
    rest = [i for i in wanted if i not in out]
    if rest:
        present = {str(r[0]) for r in conn.execute("SELECT id FROM atom WHERE id = ANY(%s::uuid[])", (rest,))}
        lost = [i for i in rest if i not in present]
        if lost:
            out.update({str(w): str(m) for w, m in conn.execute(
                "SELECT wire, min(mine::text)::uuid FROM version_pair WHERE crystal = %s AND wire = ANY(%s::uuid[]) "
                "AND different IS NULL GROUP BY wire", (crystal, lost))})
    return out


# --- answers ---

@dataclass(frozen=True)
class AnswerRow:
    id: uuid.UUID
    pair: uuid.UUID
    answer: str
    seen_key: str | None
    seen_revision: uuid.UUID | None
    seen_body: dict | None              # references by wire id (to_wire); facts() gives them back as local ids
    mine_before: uuid.UUID | None
    mine_after: uuid.UUID | None
    agent: str
    at: datetime
    undone_at: datetime | None
    taken_revision: uuid.UUID | None = None
    taken_body: dict | None = None
    proposal: uuid.UUID | None = None


ANSWER_COLUMNS = ("id, pair, answer, seen_key, seen_revision, seen_body, mine_before, mine_after, agent, at, "
                  "undone_at, taken_revision, taken_body, proposal")


def answers(conn: psycopg.Connection, pair_ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, list[AnswerRow]]:
    """Answers of the pairs, oldest first."""
    out: dict[uuid.UUID, list[AnswerRow]] = {}
    for row in conn.execute(f"SELECT {ANSWER_COLUMNS} FROM version_answer WHERE pair = ANY(%s::uuid[]) "
                            "ORDER BY pair, at, id", (list(pair_ids),)):
        out.setdefault(row[1], []).append(AnswerRow(*row))
    return out


def answer(conn: psycopg.Connection, pair: Pair, kind: str, *, agent: str, seen_key: str | None = None,
           seen_revision: uuid.UUID | None = None, seen_body: Mapping | None = None,
           mine_before: uuid.UUID | None = None, mine_after: uuid.UUID | None = None,
           taken_revision: uuid.UUID | None = None, taken_body: Mapping | None = None,
           proposal: uuid.UUID | None = None) -> uuid.UUID:
    """Append an answer about a pair (seen and taken: decision 1 of round 3, the module text of 0059). The bodies
    are kept with references by wire id, so they outlive disconnecting (actions-7), and only when no own revision
    has the same key (then purge can never take the base away and the own history already holds it); a taken text
    equal to the seen one is kept once."""
    keys = None
    if seen_body is not None and seen_key is not None and _own_has_key(conn, pair.mine, seen_key, pair.crystal):
        seen_body = None
    if taken_body is not None:
        keys = Keys(conn, crystal=pair.crystal)
        keys.prepare([taken_body])
        taken_key = keys.key(taken_body)
        same_text = taken_key == seen_key or (seen_body is not None and dict(taken_body) == dict(seen_body))
        if (same_text and str(taken_revision) == str(seen_revision)) \
                or _own_has_key(conn, pair.mine, taken_key, pair.crystal):
            taken_body = None
    conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (agent,))
    answer_id = uuid7()
    conn.execute("INSERT INTO version_answer (id, pair, answer, seen_key, seen_revision, seen_body, mine_before, "
                 "mine_after, agent, at, taken_revision, taken_body, proposal) VALUES (%s, %s, %s, %s, %s, %s, %s, "
                 "%s, %s, clock_timestamp(), %s, %s, %s)",
                 (answer_id, pair.id, kind, seen_key, seen_revision,
                  Jsonb(to_wire(conn, seen_body)) if seen_body is not None else None, mine_before, mine_after, agent,
                  taken_revision, Jsonb(to_wire(conn, taken_body)) if taken_body is not None else None, proposal))
    return answer_id


def undo_answers(conn: psycopg.Connection, ids: Sequence[uuid.UUID]) -> int:
    """Mark answers undone; a «different» undone clears the mark of its pair in the same transaction (actions-4)."""
    if not ids:
        return 0
    with conn.transaction():
        n = conn.execute("UPDATE version_answer SET undone_at = clock_timestamp() WHERE id = ANY(%s::uuid[]) "
                         "AND undone_at IS NULL", (list(ids),)).rowcount
        conn.execute("UPDATE version_pair p SET different = NULL WHERE p.different IS NOT NULL AND EXISTS "
                     "(SELECT 1 FROM version_answer va WHERE va.pair = p.id AND va.id = ANY(%s::uuid[]) "
                     "AND va.answer = 'different') AND NOT EXISTS (SELECT 1 FROM version_answer va WHERE "
                     "va.pair = p.id AND va.answer = 'different' AND va.undone_at IS NULL)", (list(ids),))
    return n


def _own_has_key(conn, mine: uuid.UUID, key: str, crystal: uuid.UUID | None = None) -> bool:
    keys = Keys(conn, crystal=crystal)
    rows = conn.execute("SELECT payload FROM atom_revision WHERE atom_id = %s AND review_state <> 'declined'",
                        (mine,)).fetchall()
    keys.prepare([r[0] for r in rows])
    return any(keys.key(r[0]) == key for r in rows)


# --- version keys of stored bodies ---

class Keys:
    """version_key of stored bodies: references through their shared id (a paired own record — the wire id of its
    pair with crystal, a cloud row — its wire id), files by their digest. prepare() reads what a set of bodies needs
    in two statements; key() is then pure. crystal — the cloud crystal of the comparison: an own record paired with
    rows of two crystals under different wire ids is named by the one of this crystal (loss-24a); None — by the
    smallest of them (a comparison that belongs to no crystal)."""

    def __init__(self, conn: psycopg.Connection, crystal: uuid.UUID | None = None):
        self.conn = conn
        # an own record paired with several cloud crystals is named by the wire id of its pair in this one
        # (actions-10): a text equals its copy in each crystal
        self.crystal = crystal
        self.ids: dict[str, str] = {}
        self.files: dict[tuple[str, int], str] = {}
        self._asked: set[str] = set()
        self._asked_files: set[tuple[str, int]] = set()

    def prepare(self, bodies: Iterable[Mapping[str, Any]]) -> None:
        refs: set[str] = set()
        files: set[tuple[str, int]] = set()
        for body in bodies:
            r, f = _needs(body)
            refs |= r
            files |= f
        self._ask(refs, files)

    def cached(self, revisions: Iterable[uuid.UUID]) -> dict[uuid.UUID, str]:
        """Keys of stored revisions computed before (a revision never changes; its key holds while the shared ids
        of the records it names are the same): revision → key. One statement for the ids of all of them."""
        hits = {r: _KEY_CACHE[(r, self.crystal)] for r in revisions if (r, self.crystal) in _KEY_CACHE}
        self._ask({x for _, refs, _ in hits.values() for x in refs}, set())
        return {r: key for r, (key, refs, used) in hits.items() if tuple(self.ids.get(x, x) for x in refs) == used}

    def key_of(self, revision: uuid.UUID | None, body: Mapping[str, Any]) -> str:
        """key() of a stored revision, remembered for cached() (the body must have been prepared)."""
        key = self.key(body)
        if revision is not None:
            if len(_KEY_CACHE) >= _KEY_CACHE_MAX:
                _KEY_CACHE.clear()
            refs = tuple(sorted(_needs(body)[0]))
            _KEY_CACHE[(revision, self.crystal)] = (key, refs, tuple(self.ids.get(x, x) for x in refs))
        return key

    def of(self, revision, body: Mapping[str, Any]) -> str:
        """The key of a stored revision: remembered, or computed and remembered (the body must have been prepared)."""
        hit = self.cached([revision]).get(revision)
        return hit if hit is not None else self.key_of(revision, body)

    def _ask(self, refs: set[str], files: set[tuple[str, int]]) -> None:
        refs -= self._asked
        files -= self._asked_files
        self._asked |= refs
        self._asked_files |= files
        ids = list(refs)
        if ids:
            for local, wire in self.conn.execute(
                    "SELECT a.id::text, coalesce((SELECT min(p.wire::text) FROM version_pair p WHERE p.mine = a.id "
                    "AND p.different IS NULL AND (%(c)s::uuid IS NULL OR p.crystal = %(c)s)), "
                    "coalesce(a.origin, a.id)::text) FROM atom a WHERE a.id = ANY(%(ids)s::uuid[])",
                    {"ids": ids, "c": self.crystal}):
                if local != wire:
                    self.ids[local] = wire
        if files:
            objs = [f[0].split(":", 1)[-1] for f in files]
            for obj, n, digest in self.conn.execute(
                    "SELECT v.object_id::text, v.n, v.digest FROM object_version v "
                    "JOIN unnest(%s::uuid[], %s::int[]) q(o, n) ON v.object_id = q.o AND v.n = q.n",
                    (objs, [f[1] for f in files])):
                self.files[(f"obj:{obj}", n)] = digest

    def key(self, body: Mapping[str, Any], *, whole: bool = False) -> str:
        # a document card is compared in its wire form (literature 10.9): an abstract, a cite label or another
        # origin of a field is no difference between the own card and its cloud pair. whole — with those fields too:
        # between two texts of one crystal an abstract is a text somebody wrote
        from .. import cards
        try:
            return content.version_key(dict(body) if whole else cards.wire(dict(body)), ids=self.ids,
                                       files=self.files)
        except canon.CanonError:
            # a body the canon refuses (an old form): its exact JSON, so it is equal only to itself
            return "raw:" + hashlib.sha256(repr(sorted(body.items())).encode()).hexdigest()


# (revision id, crystal) → (version key, the record ids its body names, their shared ids then): see Keys.cached
_KEY_CACHE: dict[tuple, tuple[str, tuple[str, ...], tuple[str, ...]]] = {}
_KEY_CACHE_MAX = 500_000


def _needs(body) -> tuple[set[str], set[tuple[str, int]]]:
    """The record ids (normalized) and the file versions without a digest that the key of a body depends on."""
    refs: set[str] = set()
    files: set[tuple[str, int]] = set()
    if not isinstance(body, Mapping):
        return refs, files
    for m in canon.CANON_REF.finditer(_flat(body)):
        if m.group(1) in ("atm", "ent"):
            try:
                refs.add(str(uuid.UUID(m.group(2))))
            except ValueError:
                continue
    for part in ("sources", "attachments"):
        for item in body.get(part) or []:
            if isinstance(item, dict) and isinstance(item.get("object"), str) \
                    and isinstance(item.get("object_version"), int) and not item.get("digest"):
                files.add((item["object"], item["object_version"]))
    return refs, files


def _flat(value: Any) -> str:
    """Every string of a body, joined (to find references)."""
    out: list[str] = []

    def walk(v):
        if isinstance(v, str):
            out.append(v)
        elif isinstance(v, dict):
            for x in v.values():
                walk(x)
        elif isinstance(v, list):
            for x in v:
                walk(x)
    walk(value)
    return "\n".join(out)


# --- the facts of pairs and their states ---

@dataclass
class Side:
    """One row of a pair: the record, its current revision and status."""
    atom: uuid.UUID
    crystal: uuid.UUID
    status: str
    revision: uuid.UUID | None
    n: int | None
    wire_revision: uuid.UUID | None
    payload: dict | None
    recorded_at: datetime | None
    agent: str | None
    key: str | None = None


@dataclass
class PairFacts:
    """The facts of a pair. Two things are kept apart (decision 1 of round 3):
    seen (base_*) — the main cloud text my version was last compared with: the state and a merge with the main head
    use it; taken (taken_*) — the newest cloud revision whose content really is in my text: a sent version names it
    as its parent, and a merge with another dot starts from the newest common ancestor of it and that dot."""
    pair: Pair
    own: Side
    cloud: Side | None
    answers: list[AnswerRow] = field(default_factory=list)
    base_body: dict | None = None             # the seen text (from my database only), references by local id
    base_key: str | None = None
    base_revision: uuid.UUID | None = None    # wire id of the seen revision, when it is a stored one
    base_how: str | None = None               # answer, revision, origin, key, equal (a newer equal pair)
    taken_revision: uuid.UUID | None = None   # wire id of the taken revision; None — not known without the history
    taken_body: dict | None = None            # its text, when it is not the seen one or a cloud revision here
    state: state.State | None = None
    proposal: dict | None = None              # an open proposal on the server: {item, mine, at, agent}
    sets_only: bool = False                   # the two versions differ only in set fields (tags, aliases, …)
    base_at_own: datetime | None = None       # renames on each side after these moments count (tag_renames)
    base_at_cloud: datetime | None = None
    renames_own: list = field(default_factory=list)      # tag renames (from, to) since the base, in order
    renames_cloud: list = field(default_factory=list)
    # the seen text is not in the line of the present cloud row (a server made again from an older bundle): the
    # state is shown, but the pair stays out of the bulk lines (loss-r4-2, decision 4)
    unproven: bool = False
    # my revisions written by undone actions of any pair of my record (loss-r4-7); None — read from this pair only
    gone: frozenset | None = None

    @property
    def last(self) -> AnswerRow | None:
        for a in reversed(self.answers):
            if a.undone_at is None:
                return a
        return None

    def newest(self, *, seen: bool = False, taken: bool = False) -> AnswerRow | None:
        """The newest answer in force that saw (seen_key) or took (taken_revision) a cloud text."""
        for a in reversed(self.answers):
            if a.undone_at is None and (not seen or a.seen_key is not None) \
                    and (not taken or a.taken_revision is not None):
                return a
        return None


# the current revision of each record, as atom_current gives it, but read only for these records: the view sorts every
# revision of the base before a join can filter it (a DISTINCT ON); atom_current has no origin column either (0059
# added it to atom_revision only). {payload}: the body, or NULL when the bodies are read later (facts(light=True)).
_SIDES = ("WITH cur AS (SELECT DISTINCT ON (r.atom_id) r.atom_id, r.id, r.n, coalesce(r.origin, r.id) AS wire, "
          "{payload} AS payload, r.recorded_at, r.changeset_id FROM atom_revision r "
          "WHERE r.atom_id = ANY(%(atoms)s::uuid[]) AND r.review_state <> 'declined' "
          "ORDER BY r.atom_id, (r.review_state = 'pending'), r.n DESC) "
          "SELECT a.id, a.crystal, a.status, cur.id, cur.n, cur.wire, cur.payload, cur.recorded_at, cs.agent "
          "FROM atom a LEFT JOIN cur ON cur.atom_id = a.id LEFT JOIN changeset cs ON cs.id = cur.changeset_id "
          "WHERE a.id = ANY(%(atoms)s::uuid[])")
SIDES = _SIDES.format(payload="r.payload")
SIDES_LIGHT = _SIDES.format(payload="NULL::jsonb")


def _load(conn, sides: Iterable[Side]) -> None:
    """The bodies of sides read without them (facts(light=True))."""
    want: dict[uuid.UUID, list[Side]] = {}
    for s in sides:
        if s.payload is None and s.revision is not None:
            want.setdefault(s.revision, []).append(s)
    if want:
        for rid, payload in conn.execute("SELECT id, payload FROM atom_revision WHERE id = ANY(%s::uuid[])",
                                         (list(want),)):
            for s in want[rid]:
                s.payload = payload


def _differs(f: PairFacts) -> bool:
    return f.cloud is not None and f.cloud.revision is not None and f.own.key != f.cloud.key


def facts(conn: psycopg.Connection, pairs: Sequence[Pair], *, histories: bool = True,
          light: bool = False) -> list[PairFacts]:
    """The facts and states of pairs: their rows, answers, base and state. The rows of all pairs in one statement,
    the answers in another; the histories only of the pairs that have no answer yet (the proven common revision)
    and of those whose texts may have met again after the answer (actions-9). Keys of revisions seen before come
    from Keys.cached. light — for the counts of a crystal: the bodies are read only where they are needed (a key
    not known yet, or two versions that differ); an equal pair has none. Nothing is written: reading routes call it
    (decision 3), and the silent answers are written by settle(), the summary and the actions."""
    if not pairs:
        return []
    by_crystal: dict[uuid.UUID, list[int]] = {}
    for i, p in enumerate(pairs):
        by_crystal.setdefault(p.crystal, []).append(i)
    out: list[tuple[int, PairFacts]] = []
    for crystal, idx in by_crystal.items():
        made = _facts_of_crystal(conn, crystal, [pairs[i] for i in idx], histories=histories, light=light)
        position = {pairs[i].id: i for i in idx}
        out += [(position[f.pair.id], f) for f in made]
    return [f for _, f in sorted(out, key=lambda x: x[0])]


def _facts_of_crystal(conn, crystal: uuid.UUID, pairs: Sequence[Pair], *, histories: bool,
                      light: bool) -> list[PairFacts]:
    atoms = {p.mine for p in pairs} | {p.cloud for p in pairs if p.cloud}
    sides = {r[0]: Side(*r) for r in conn.execute(SIDES_LIGHT if light else SIDES, {"atoms": list(atoms)})}
    by_pair = answers(conn, [p.id for p in pairs])
    out = [PairFacts(p, sides[p.mine], sides.get(p.cloud) if p.cloud else None, by_pair.get(p.id, []))
           for p in pairs if p.mine in sides]
    keys = Keys(conn, crystal=crystal)
    known = keys.cached([s.revision for s in sides.values() if s.revision is not None])
    missing = []
    for s in sides.values():
        if s.revision in known:
            s.key = known[s.revision]
        elif s.revision is not None:
            missing.append(s)
    if light:
        _load(conn, missing)
    keys.prepare([s.payload for s in missing if s.payload])
    for s in missing:
        if s.payload is not None:
            s.key = keys.key_of(s.revision, s.payload)
    differ = [f for f in out if _differs(f)]
    _gone(conn, differ)
    if light:
        _load(conn, [x for f in differ for x in (f.own, f.cloud)])
    # the stored texts of the answers name records by wire id: back to the local ids of this crystal (one statement)
    stored = [b for f in differ for a in f.answers for b in (a.seen_body, a.taken_body) if b]
    local = wire_to_local(conn, crystal, ref_ids(*stored)) if stored else {}
    keys.prepare([x.payload for f in differ for x in (f.own, f.cloud) if x.payload] + stored)
    need_history = [f for f in differ if f.newest(seen=True) is None] if histories else []
    # an answered text that is no revision of the present cloud row by id: its texts decide (loss-r4-2)
    doubtful = _seen_elsewhere(conn, [f for f in differ if f.newest(seen=True) is not None])
    loaded = need_history + doubtful
    history = _histories(conn, [x for f in loaded for x in (f.own.atom, f.cloud.atom)]) if loaded else {}
    if history:
        keys.prepare([body for rows in history.values() for _, _, body, _, _ in rows])
    doubt = {f.pair.id for f in doubtful}
    for f in out:
        _base(conn, f, keys, history, local, light=light, doubt=f.pair.id in doubt)
    if histories:
        _met_again(conn, [f for f in out if _apart(f)], keys)
    _renames(conn, out)
    ids = cloud_to_own(conn, *[b for f in out if _apart(f) for b in (f.base_body, f.cloud.payload)])
    for f in out:
        _state(conn, f, keys, ids)
    _proposals(conn, out)
    return out


def _apart(f: PairFacts) -> bool:
    """Both sides moved away from the seen text: the case where places are counted."""
    return _differs(f) and f.base_key is not None and f.own.key != f.base_key and f.cloud.key != f.base_key


def tag_renames(conn: psycopg.Connection, atoms: Sequence[uuid.UUID]) -> dict[uuid.UUID, list[tuple]]:
    """Tag renames recorded in the revisions of these records (amemo.tags writes one changeset per 200 records,
    check_report amem.tags/1): atom → [(recorded_at, from, to)] in order. One statement for all the records of
    a summary, not one per record; the renames of a cloud crystal arrive with its changesets."""
    from ..authorship import renamed_sql
    out: dict[uuid.UUID, list[tuple]] = {}
    if not atoms:
        return out
    for atom, at, a, b in conn.execute(
            "SELECT r.atom_id, r.recorded_at, cs.check_report->>'from', cs.check_report->>'to' FROM atom_revision r "
            "JOIN changeset cs ON cs.id = r.changeset_id WHERE r.atom_id = ANY(%s::uuid[]) "
            f"AND {renamed_sql('cs')} ORDER BY r.atom_id, r.n", (list(atoms),)):
        if a and b:
            out.setdefault(atom, []).append((at, a, b))
    return out


def renames_after(conn: psycopg.Connection, atom: uuid.UUID, revision) -> list[tuple[str, str]]:
    """Tag renames of one record after one of its revisions (local or wire id); unknown revision — all of them.
    The server uses it for its own crystal when it accepts a proposal made from that revision."""
    row = conn.execute("SELECT recorded_at FROM atom_revision WHERE atom_id = %(a)s AND (id = %(r)s OR origin = %(r)s)",
                       {"a": atom, "r": revision}).fetchone() if revision is not None else None
    return [(a, b) for at, a, b in tag_renames(conn, [atom]).get(atom, []) if row is None or at > row[0]]


def _renames(conn, out: Sequence[PairFacts]) -> None:
    """Each side's tag renames for merge3 (its docstring): the own ones after the own revision whose text the base is
    and after the last «Обновить» (or the silent «same», which made the own text the cloud one) — «Оставить мою»,
    «Объединить» and sending do not end them; the cloud ones after the cloud revision that is the base."""
    wanted = [f for f in out if f.cloud is not None and f.base_key is not None and f.own.key != f.cloud.key]
    if not wanted:
        return
    found = tag_renames(conn, [x for f in wanted for x in (f.own.atom, f.cloud.atom)])
    if not any(f.own.atom in found or f.cloud.atom in found for f in wanted):
        return
    answered = [f for f in wanted if f.base_how in ("answer", "equal") and f.base_revision is not None]
    seen = {(a, w): at for a, w, at in conn.execute(
        "SELECT r.atom_id, coalesce(r.origin, r.id), r.recorded_at FROM atom_revision r "
        "JOIN unnest(%s::uuid[], %s::uuid[]) q(a, w) ON r.atom_id = q.a AND coalesce(r.origin, r.id) = q.w",
        ([f.cloud.atom for f in answered], [f.base_revision for f in answered]))} if answered else {}
    for f in wanted:
        made_equal = [a.at for a in f.answers if a.undone_at is None and a.answer in ("update", "same")]
        own_from = max([t for t in (f.base_at_own, *made_equal) if t is not None], default=None)
        cloud_from = f.base_at_cloud
        if f.base_how in ("answer", "equal"):
            last = f.newest(seen=True)
            cloud_from = seen.get((f.cloud.atom, f.base_revision), last.at if last else None)
        f.renames_own = [(a, b) for at, a, b in found.get(f.own.atom, []) if own_from is None or at > own_from]
        f.renames_cloud = [(a, b) for at, a, b in found.get(f.cloud.atom, []) if cloud_from is None or at > cloud_from]


def _histories(conn, atoms: Sequence[uuid.UUID]) -> dict[uuid.UUID, list[tuple]]:
    """Accepted revisions of the records, oldest first: (wire id, content_hash, payload, local id, recorded_at)."""
    out: dict[uuid.UUID, list[tuple]] = {}
    for atom, wire, hash_, body, rid, at in conn.execute(
            "SELECT atom_id, coalesce(origin, id), content_hash, payload, id, recorded_at FROM atom_revision "
            "WHERE atom_id = ANY(%s::uuid[]) AND review_state IN ('none', 'accepted') ORDER BY atom_id, n",
            (list(atoms),)):
        out.setdefault(atom, []).append((wire, hash_, body, rid, at))
    return out


def _gone(conn, items: Sequence[PairFacts]) -> None:
    """f.gone for these pairs: my revisions written by undone update, merge and own answers of every pair of my
    record, also those with other cloud crystals (loss-r4-7). One statement."""
    if not items:
        return
    by_mine: dict[uuid.UUID, set] = {}
    for mine, rev in conn.execute(
            "SELECT p.mine, va.mine_after FROM version_answer va JOIN version_pair p ON p.id = va.pair "
            "WHERE p.mine = ANY(%s::uuid[]) AND va.undone_at IS NOT NULL AND va.mine_after IS NOT NULL "
            "AND va.mine_after IS DISTINCT FROM va.mine_before AND va.answer IN ('update', 'merge', 'own')",
            (list({f.own.atom for f in items}),)):
        by_mine.setdefault(mine, set()).add(rev)
    for f in items:
        f.gone = frozenset(by_mine.get(f.own.atom, ()))


def _not_undone(f: PairFacts, own_rows: Sequence[tuple]) -> list[tuple]:
    """My revisions without those an undone action wrote: an undone update is no proof that my text held the cloud
    text, else the undo would leave the cloud text answered (actions-14)."""
    gone = f.gone if f.gone is not None else {
        a.mine_after for a in f.answers if a.undone_at is not None and a.mine_after != a.mine_before
        and a.answer in ("update", "merge", "own")}
    return [row for row in own_rows if row[3] not in gone] if gone else list(own_rows)


def _seen_elsewhere(conn, items: Sequence[PairFacts]) -> list[PairFacts]:
    """Pairs whose newest seen revision is not a revision of their present cloud row (by wire id), or that saw a
    text without a revision (the answer «base» of remote.rebuild): one statement for all of them."""
    items = [f for f in items if f.cloud is not None]
    if not items:
        return []
    asked = [(f.cloud.atom, f.newest(seen=True).seen_revision) for f in items]
    pairs = [(a, r) for a, r in asked if r is not None]
    there = {(a, w) for a, w in conn.execute(
        "SELECT r.atom_id, coalesce(r.origin, r.id) FROM atom_revision r JOIN unnest(%s::uuid[], %s::uuid[]) "
        "q(a, w) ON r.atom_id = q.a AND coalesce(r.origin, r.id) = q.w",
        ([a for a, _ in pairs], [r for _, r in pairs]))} if pairs else set()
    return [f for f, (a, r) in zip(items, asked) if r is None or (a, r) not in there]


def _went_back(f: PairFacts, keys: Keys, history: Mapping[uuid.UUID, list[tuple]], seen) -> bool:
    """The seen text is not in the line of the present cloud row (loss-r4-2). Its text among the row's revisions
    proves it after all. Otherwise the newest common revision of the two histories is the base and the taken text
    (a cloud that went back to an earlier text of mine is one case of it: «ваша новее»). Without one the pair is
    unproven: no base, so every difference is a place and the record shows «Сравнить» (r5-rebuilt-common-ignored).
    True when the base was set here."""
    cloud_rows = history.get(f.cloud.atom, [])
    if seen.seen_key in {keys.of(rid, b) for _, _, b, rid, _ in cloud_rows}:
        return False
    own_rows = _not_undone(f, history.get(f.own.atom, []))
    found = content.common_revision(
        [content.Revision(str(w), keys.of(rid, b), h, _origin_hash(b)) for w, h, b, rid, _ in own_rows],
        [content.Revision(str(w), keys.of(rid, b), h, _origin_hash(b)) for w, h, b, rid, _ in cloud_rows])
    f.base_key = f.base_revision = f.base_body = f.base_how = None
    if found is None:
        f.unproven = True
        f.taken_revision, f.taken_body = None, None
        return True
    f.base_key, f.base_how = found.own.key, found.how
    f.base_revision = uuid.UUID(found.cloud.id)
    f.base_body = next(b for w, _, b, _, _ in own_rows if str(w) == found.own.id)
    f.base_at_own = next(at for w, _, _, _, at in own_rows if str(w) == found.own.id)
    f.base_at_cloud = next(at for w, _, _, _, at in cloud_rows if str(w) == found.cloud.id)
    f.taken_revision, f.taken_body = f.base_revision, None
    return True


def _base(conn, f: PairFacts, keys: Keys, history: Mapping[uuid.UUID, list[tuple]], local: Mapping[str, str], *,
          light: bool = False, doubt: bool = False) -> None:
    seen = f.newest(seen=True)
    taken = f.newest(taken=True)
    if taken is not None:
        f.taken_revision = taken.taken_revision
        if taken.taken_body is not None:
            f.taken_body = map_refs(taken.taken_body, local)
    if seen is not None and doubt and _went_back(f, keys, history, seen):
        return
    if seen is not None:
        f.base_key, f.base_revision, f.base_how = seen.seen_key, seen.seen_revision, "answer"
        f.base_body = map_refs(seen.seen_body, local) if seen.seen_body is not None else None
        if f.base_body is None and (not light or _differs(f)):     # an equal pair needs no base text
            f.base_body = _body_with_key(conn, f, keys, seen.seen_key)
        return
    if f.cloud is None or f.cloud.revision is None:
        return
    if f.own.key == f.cloud.key:
        f.base_key, f.base_body, f.base_how = f.cloud.key, f.own.payload, "key"
        f.base_revision = f.cloud.wire_revision
        f.taken_revision = f.taken_revision or f.cloud.wire_revision
        return
    own_rows, cloud_rows = _not_undone(f, history.get(f.own.atom, [])), history.get(f.cloud.atom, [])
    found = content.common_revision(
        [content.Revision(str(w), keys.of(rid, b), h, _origin_hash(b)) for w, h, b, rid, _ in own_rows],
        [content.Revision(str(w), keys.of(rid, b), h, _origin_hash(b)) for w, h, b, rid, _ in cloud_rows])
    if found is None:
        return
    f.base_key, f.base_how = found.own.key, found.how
    f.base_revision = uuid.UUID(found.cloud.id)
    f.base_body = next(b for w, _, b, _, _ in own_rows if str(w) == found.own.id)
    f.base_at_own = next(at for w, _, _, _, at in own_rows if str(w) == found.own.id)
    f.base_at_cloud = next(at for w, _, _, _, at in cloud_rows if str(w) == found.cloud.id)
    if f.taken_revision is None:            # before any answer the proven common revision is in my text too
        f.taken_revision = f.base_revision


def _met_again(conn, items: Sequence[PairFacts], keys: Keys) -> None:
    """Both texts moved away from the seen one, but met again later: a main cloud revision after the seen one has
    the text of one of my revisions written since that answer (both reached «6» while the base was «5»). That text
    is the seen one, and only changes after it count (actions-9, rule 5); it is in my text, so it is taken too.
    Only main revisions count (review_state none or accepted: an accepted proposal of mine is one), never a
    revision before the seen one (decision 1: the seen text never moves back)."""
    answered = [f for f in items if f.base_how == "answer"]
    if not answered:
        return
    history = _histories(conn, [x for f in answered for x in (f.own.atom, f.cloud.atom)])
    keys.prepare([body for rows in history.values() for _, _, body, _, _ in rows])
    parents = _parents(conn, [f.cloud.atom for f in answered])
    for f in answered:
        own_rows, cloud_rows = history.get(f.own.atom, []), history.get(f.cloud.atom, [])
        seen_at = next((i for i, row in enumerate(cloud_rows) if row[0] == f.base_revision), None)
        if seen_at is None:
            continue
        answer = f.newest(seen=True)
        start = next((i for i, row in enumerate(own_rows) if row[3] == answer.mine_after), 0) \
            if answer is not None and answer.mine_after is not None else 0
        mine = {keys.of(rid, b): b for _, _, b, rid, _ in _not_undone(f, own_rows[start:])}
        for wire, _, body, rid, at in reversed(cloud_rows[seen_at + 1:]):
            k = keys.of(rid, body)
            rule = _merged_otherwise(parents.get(f.cloud.atom, {}), cloud_rows, keys, wire, k, seen_at) \
                if k in mine else False
            if rule is None:
                continue                   # its merge revision is not here yet: the seen text does not move to it
            if rule:
                # my accepted proposal, merged with another text after I had answered a newer main text: that
                # answer stays the seen text, only the proposal is taken (loss-r4-9)
                f.taken_revision, f.taken_body = wire, None
                break
            if k in mine:
                # the text of my own revision with that key, as a stored answer gives it (_body_with_key): the read
                # facts and the stored ones give one base text and one merge digest (actions-r5-1)
                f.base_key, f.base_revision, f.base_body, f.base_how = k, wire, mine[k], "equal"
                f.base_at_cloud = at
                f.taken_revision, f.taken_body = wire, None
                break


def _parents(conn, atoms: Sequence[uuid.UUID]) -> dict[uuid.UUID, dict[str, tuple]]:
    """atom → wire id of a revision → its parents (wire ids), for the revisions that name parents. One statement."""
    out: dict[uuid.UUID, dict[str, tuple]] = {}
    if atoms:
        for atom, wire, ps in conn.execute(
                "SELECT atom_id, coalesce(origin, id), parents FROM atom_revision WHERE atom_id = ANY(%s::uuid[]) "
                "AND parents IS NOT NULL", (list(atoms),)):
            out.setdefault(atom, {})[str(wire)] = tuple(str(p) for p in ps)
    return out


def _merged_otherwise(parents: Mapping[str, tuple], cloud_rows: Sequence[tuple], keys: "Keys", proposal, key: str,
                      seen_at: int) -> bool | None:
    """loss-r4-9: proposal is an accepted proposal of the cloud row (one parent) whose parent is older than the seen
    text at seen_at (a main text answered after the version was made), and the merge revision that accepted it
    (parents [main, proposal]) has another text than the proposal: the other text was chosen in a place, so the
    seen text must not move to the proposal. True — merged with another text; None — the merge revision is not here
    yet (wait for it); False — the rule does not apply (the seen text may move to the proposal as before)."""
    own = parents.get(str(proposal))
    if not own or len(own) != 1:
        return False
    order = {str(w): i for i, (w, *_) in enumerate(cloud_rows)}
    if order.get(own[0], -1) >= seen_at:
        return False
    merged = [(i, row) for i, row in enumerate(cloud_rows)
              if len(parents.get(str(row[0]), ())) == 2 and parents[str(row[0])][1] == str(proposal)]
    if not merged:
        return None
    _, (_, _, body, rid, _) = max(merged, key=lambda x: x[0])
    return keys.of(rid, body) != key


def _origin_hash(body: Mapping) -> str | None:
    value = (body.get("provenance") or {}).get("origin_revision_hash") if isinstance(body, Mapping) else None
    return value if isinstance(value, str) else None


def _body_with_key(conn, f: PairFacts, keys: Keys, key: str) -> dict | None:
    """The text of an answered cloud version that was not stored: an own revision with the same key (always there
    when seen_body was left out), else the cloud row's revision with the same key."""
    for atom in (f.own.atom, f.cloud.atom if f.cloud else None):
        if atom is None:
            continue
        rows = conn.execute("SELECT payload FROM atom_revision WHERE atom_id = %s AND review_state <> 'declined' "
                            "ORDER BY n DESC", (atom,)).fetchall()
        keys.prepare([r[0] for r in rows])
        for (body,) in rows:
            if keys.key(body) == key:
                return body
    return None


_SET_FIELDS = set(content.SETS)


def _without_sets(keys: Keys, body: Mapping, revision: uuid.UUID | None = None) -> str:
    """The key of a body without its set fields (tags, aliases, …); remembered per revision like Keys.key_of."""
    bare = {k: v for k, v in body.items() if k not in _SET_FIELDS}
    return keys.key(bare) if revision is None else keys.of(("sets", revision), bare)


def _state(conn, f: PairFacts, keys: Keys, ids: Mapping[str, str] | None = None) -> None:
    cloud_key = f.cloud.key if f.cloud is not None and f.cloud.revision is not None else None
    last = f.last
    places = None
    if cloud_key and f.base_key and f.own.key not in (cloud_key, f.base_key) and cloud_key != f.base_key:
        try:
            if f.base_body is not None:
                # the places of the merge itself: the same three texts as the preview (actions-8)
                base, own, other = inputs(conn, f.own.payload or {}, f.base_body, f.cloud.payload, ids=ids)
                places = len(merge.merge3(base, own, other, renames_own=f.renames_own,
                                          renames_cloud=f.renames_cloud).places)
        except merge.MergeError:
            places = None
    f.state = state.state(state.Facts(
        own_key=f.own.key or "", cloud_key=cloud_key, base_key=f.base_key, different=f.pair.different is not None,
        own_retired=f.own.status in RETIRED, cloud_retired=f.cloud is not None and f.cloud.status in RETIRED,
        last_answer=last.answer if last else None, places=places))
    if f.cloud is not None and f.cloud.payload is not None and f.own.payload is not None \
            and f.state.kind in (state.Kind.BOTH_CHANGED, state.Kind.CLOUD_NEWER, state.Kind.OWN_GOES_ON):
        f.sets_only = _without_sets(keys, f.own.payload, f.own.revision) == \
            _without_sets(keys, f.cloud.payload, f.cloud.revision)


# the changeset of the one who wrote revision r: a proposal that waits again is written anew by the person who took the
# decision back, and its question keeps the changeset of its author (review.reopen)
WRITTEN_IN = ("JOIN changeset cs ON cs.id = coalesce((SELECT ri.changeset_id FROM review_item ri "
              "WHERE ri.record_id = r.atom_id AND ri.atom_revision_id = r.id AND ri.reason = 'divergence' "
              "AND ri.details->>'reopened_from' IS NOT NULL ORDER BY ri.created_at, ri.id LIMIT 1), r.changeset_id)")


def _brought_back(conn, atoms: Sequence[uuid.UUID]) -> dict[str, str]:
    """The versions of these rows that wait again after a decision was taken back: the shared id of each → the one of
    the version whose text it repeats (review.reopen)."""
    return dict(conn.execute(
        "SELECT coalesce(r.origin, r.id)::text, ri.details->>'reopened_from' FROM review_item ri "
        "JOIN atom_revision r ON r.id = ri.atom_revision_id WHERE ri.record_id = ANY(%s::uuid[]) "
        "AND ri.reason = 'divergence' AND ri.details->>'reopened_from' IS NOT NULL", (list(atoms),)).fetchall())


def _proposals(conn, out: Sequence[PairFacts]) -> None:
    """An open proposal of the cloud record waiting on the server: a pending revision that names its parents (the
    parents column of part 2, not the details of the review item) and has an open review item. mine — it is the
    version I sent (the answer «send» names it, or the one it repeats after a decision was taken back) or one sent
    under my name from another device."""
    clouds = {f.cloud.atom: f for f in out if f.cloud is not None}
    if not clouds:
        return
    rows = conn.execute(
        "SELECT r.atom_id, coalesce(i.origin, i.id), cs.agent, r.recorded_at, coalesce(r.origin, r.id), r.id "
        "FROM atom_revision r JOIN review_item i ON i.atom_revision_id = r.id AND i.state IN ('queued', 'claimed') "
        f"{WRITTEN_IN} WHERE r.atom_id = ANY(%s::uuid[]) AND r.review_state = 'pending' AND r.parents IS NOT NULL "
        "ORDER BY r.recorded_at", (list(clouds),)).fetchall()
    before = _brought_back(conn, [r[0] for r in rows]) if rows else {}
    for atom, item, agent, at, wire, local in rows:
        f = clouds[atom]
        sent = [a for a in f.answers if a.answer == "send" and a.undone_at is None]
        names = [str(wire)]
        while (older := before.get(names[-1])) is not None and older not in names:
            names.append(older)
        mine = any(str(a.proposal) in names or a.agent == agent for a in sent)
        if f.proposal is None or mine:
            f.proposal = {"item": item, "agent": agent, "at": at, "mine": mine, "revision": wire, "local": local}


# --- the history of a cloud record as a graph (decision 1: seen, taken and the base of a merge with a dot) ---

@dataclass(frozen=True)
class Dot:
    """One revision of a cloud row. main — a revision of the main line (none, or accepted and not a proposal);
    a proposal names one parent, a merge two, an ordinary main revision none (its parent is the main one before)."""
    wire: uuid.UUID
    n: int
    review_state: str
    parents: tuple | None
    payload: dict
    recorded_at: datetime | None = None

    @property
    def main(self) -> bool:
        return self.review_state in ("none", "accepted") and not (self.parents and len(self.parents) == 1)


def dots(conn: psycopg.Connection, atom: uuid.UUID) -> list[Dot]:
    """Every revision of a cloud row, oldest first. A parent that is no revision of this row (the id of the
    revision in the source base of a bundle, bundle._parents) counts as no parent (loss-r4-1): the revision is
    then main by its state, and its ancestors go on through the main revision before it."""
    rows = conn.execute("SELECT coalesce(origin, id), n, review_state, parents, payload, recorded_at "
                        "FROM atom_revision WHERE atom_id = %s ORDER BY n", (atom,)).fetchall()
    known = {r[0] for r in rows}
    out = []
    for w, n, rs, p, b, at in rows:
        # only the bundle case is no parent: exactly one parent, unknown here; two parents stay as stored, so a main
        # revision with one parent from another crystal stays main (r5-two-parent-main)
        bundle = p is not None and len(p) == 1 and p[0] not in known
        out.append(Dot(w, n, rs, None if bundle or not p else tuple(p), b, at))
    return out


def _ancestors(history: Sequence[Dot], wire) -> dict:
    """wire id → the dot, for the dot and everything it was made from."""
    by = {str(d.wire): d for d in history}
    out: dict = {}
    todo = [str(wire)]
    while todo:
        w = todo.pop()
        d = by.get(w)
        if d is None or w in out:
            continue
        out[w] = d
        here = [str(p) for p in (d.parents or ()) if str(p) in by]
        if here:
            todo += here
        else:
            before = [x for x in history if x.main and x.n < d.n]
            if before:
                todo.append(str(before[-1].wire))
    return out


def main_of(history: Sequence[Dot], wire) -> Dot | None:
    """The newest main revision a dot was made from (the dot itself when it is main)."""
    mains = [d for d in _ancestors(history, wire).values() if d.main]
    return max(mains, key=lambda d: d.n) if mains else None


def common_dot(history: Sequence[Dot], a, b) -> Dot | None:
    """The newest common ancestor of two dots."""
    first = _ancestors(history, a)
    both = [d for w, d in _ancestors(history, b).items() if w in first]
    return max(both, key=lambda d: d.n) if both else None


def seen_after(history: Sequence[Dot], seen, dot) -> uuid.UUID | None:
    """The seen text after taking or merging dot (decision 1): the main revision dot was made from, unless the seen
    one is as new or newer — the seen text never moves back. Wire ids; an unknown seen one loses."""
    mine = main_of(history, seen) if seen is not None else None
    theirs = main_of(history, dot)
    if theirs is None:
        return seen if mine is not None else None
    if mine is not None and mine.n >= theirs.n:
        return seen
    return theirs.wire


def taken_of(conn: psycopg.Connection, f: PairFacts, history: Sequence[Dot] | None = None) -> tuple | None:
    """(wire id, text by local ids) of the taken revision, or None when nothing proves one (decision 1)."""
    if f.cloud is None:
        return None
    history = dots(conn, f.cloud.atom) if history is None else history
    wire = f.taken_revision
    if wire is None:
        rows = _histories(conn, [f.own.atom, f.cloud.atom])
        keys = Keys(conn, crystal=f.pair.crystal)
        keys.prepare([b for r in rows.values() for _, _, b, _, _ in r])
        found = content.common_revision(
            [content.Revision(str(w), keys.of(rid, b), h, _origin_hash(b)) for w, h, b, rid, _ in
             _not_undone(f, rows.get(f.own.atom, []))],
            [content.Revision(str(w), keys.of(rid, b), h, _origin_hash(b)) for w, h, b, rid, _ in
             rows.get(f.cloud.atom, [])])
        if found is None:
            return None
        wire = uuid.UUID(found.cloud.id)
    dot = next((d for d in history if str(d.wire) == str(wire)), None)
    if dot is not None:
        return wire, dot.payload
    body = f.taken_body if f.taken_body is not None else \
        f.base_body if str(wire) == str(f.base_revision) else None
    if body is None:
        return None
    # the taken revision is not one of the present cloud row (a server made again from a bundle gives its
    # revisions new ids): the server knows only its own, so the parent is the newest revision here with the same
    # text, or nothing is proven (loss-r4-5)
    keys = Keys(conn, crystal=f.pair.crystal)
    keys.prepare([body, *[d.payload for d in history]])
    want = keys.key(body)
    same = [d for d in history if d.review_state in ("none", "accepted") and keys.key(d.payload) == want]
    return (same[-1].wire, same[-1].payload) if same else None


def settle_sent(conn: psycopg.Connection, pairs: Sequence[Pair] = (), *, crystal: uuid.UUID | None = None) -> int:
    """A version I sent was accepted on the server (taken whole or merged with the main version): the base moves to
    my sent text without a question — the silent answer «same» with its key; the sent text is taken. Kept as a
    branch (declined) or still waiting: nothing changes, the seen text stays the one it was before. pairs, or every
    pair of crystal. facts() finds the same in memory (_met_again), so reading needs no write."""
    ids = [p.id for p in pairs]
    if not ids and crystal is None:
        return 0
    rows = conn.execute(
        "SELECT l.pair, l.proposal, r.payload, l.mine_after FROM ("
        "  SELECT DISTINCT ON (va.pair) va.pair, va.proposal, va.answer, va.mine_after FROM version_answer va "
        "  WHERE (va.pair = ANY(%(ids)s::uuid[]) OR va.pair IN (SELECT id FROM version_pair WHERE crystal = %(c)s)) "
        "  AND va.undone_at IS NULL ORDER BY va.pair, va.at DESC, va.id DESC) l "
        "JOIN version_pair p ON p.id = l.pair "
        "JOIN atom_revision r ON r.atom_id = p.cloud AND coalesce(r.origin, r.id) = l.proposal "
        "WHERE l.answer = 'send' AND r.review_state = 'accepted'", {"ids": ids, "c": crystal}).fetchall()
    settled = [(pair, rev, body, mine) for pair, rev, body, mine in rows if body is not None]
    if not settled:
        return 0
    by_id = {p.id: p for p in pairs} if pairs else \
        {p.id: p for p in (pair_by_id(conn, r[0]) for r in settled) if p is not None}
    written = 0
    for pair, rev, body, mine in settled:
        keys = Keys(conn, crystal=by_id[pair].crystal)
        keys.prepare([body])
        seen = _seen_kept(conn, by_id[pair], rev, keys, keys.key(body))
        if seen is _WAIT:
            continue                       # the merge revision has not come yet: decide when it is here
        if seen is not None:
            # merged with another text after a newer main text was answered (loss-r4-9): that answer stays the seen
            # text, only the sent text is taken
            answer(conn, by_id[pair], "same", agent=SILENT, seen_key=seen[0], seen_revision=seen[1],
                   seen_body=seen[2], mine_before=mine, mine_after=mine, taken_revision=rev)
        else:
            answer(conn, by_id[pair], "same", agent=SILENT, seen_key=keys.key(body), seen_revision=rev,
                   mine_before=mine, mine_after=mine, taken_revision=rev)
        written += 1
    return written


_WAIT = object()


def _seen_kept(conn, pair: Pair, proposal, keys: Keys, key: str):
    """The seen text that stays when my accepted proposal moves only the taken text (loss-r4-9, the rule of
    _merged_otherwise): (seen_key, seen_revision, seen_body) of the answer before «send», _WAIT when the merge
    revision is not here yet, None when the seen text moves to the proposal."""
    before = next((a for a in reversed(answers(conn, [pair.id]).get(pair.id, []))
                   if a.undone_at is None and a.seen_key is not None), None)
    if before is None or before.seen_revision is None or pair.cloud is None:
        return None
    cloud_rows = _histories(conn, [pair.cloud]).get(pair.cloud, [])
    seen_at = next((i for i, row in enumerate(cloud_rows) if str(row[0]) == str(before.seen_revision)), None)
    if seen_at is None:
        return None
    keys.prepare([b for _, _, b, _, _ in cloud_rows])
    rule = _merged_otherwise(_parents(conn, [pair.cloud]).get(pair.cloud, {}), cloud_rows, keys, proposal, key,
                             seen_at)
    if rule is None:
        return _WAIT
    if not rule:
        return None
    body = before.seen_body
    if body is not None:
        body = map_refs(body, wire_to_local(conn, pair.crystal, ref_ids(body)))
    return before.seen_key, before.seen_revision, body


# --- one record, one crystal ---

def record_facts(conn: psycopg.Connection, record_id: uuid.UUID) -> list[PairFacts]:
    """The pairs of a record (either side) with their states. Reads only (decision 3, view-2): new pairs and the
    silent answers are written by settle() — the exchange, the actions and the summary call it."""
    return facts(conn, pairs_of(conn, record_id))


def settle(conn: psycopg.Connection, *, record: uuid.UUID | None = None, crystal: uuid.UUID | None = None) -> None:
    """Write what reading only computes (decision 3): the pairs that are certain, the outcome of my accepted
    proposals, and the silent moves of the base. record — the pairs of one record (an action, under its lock);
    crystal — every pair of a cloud crystal (the exchange, the summary)."""
    if record is not None or crystal is None or _discover_due(conn, crystal):
        discover(conn, record=record, crystal=crystal)
    if record is not None:
        pairs = pairs_of(conn, record)
        settle_sent(conn, pairs)
        move_silently(conn, facts(conn, pairs_of(conn, record)))
    elif crystal is not None:
        settle_sent(conn, crystal=crystal)


def _discover_due(conn, crystal: uuid.UUID) -> bool:
    """New pairs of a crystal come only with new rows: rows the exchange brought (the position in its journal, the
    number of rows of the copy) or own records written since (a personal copy, a record going home). Unchanged since
    the last search — nothing to find, so a summary does not search the whole base again (actions-11)."""
    mark = conn.execute(
        "SELECT jsonb_build_array((SELECT cursor::text FROM remote WHERE crystal = %(c)s), "
        "(SELECT count(*) FROM atom WHERE crystal = %(c)s), (SELECT count(*) FROM atom), "
        "(SELECT max(id::text) FROM atom))", {"c": crystal}).fetchone()[0]
    key = f"versions_discovered:{crystal}"
    row = conn.execute("SELECT value FROM meta WHERE key = %s", (key,)).fetchone()
    if row is not None and row[0] == mark:
        return False
    conn.execute("INSERT INTO meta (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE SET value = "
                 "EXCLUDED.value", (key, Jsonb(mark)))
    return True


# pairs of a crystal that are «same» without reading a body: not marked different, my record in use and in a personal
# crystal, the current revisions of both rows have one content hash (one body: one version key), and the last answer,
# if any, saw the current cloud revision (so its key is the cloud key: the base does not move). Everything else goes
# through facts(). Keep all pairs of one cloud row together there if several personal crystals hold it.
_PLAIN = (
    "WITH p AS (SELECT id, mine, cloud, count(*) OVER (PARTITION BY cloud) AS copies FROM version_pair "
    "  WHERE crystal = %(c)s AND different IS NULL AND cloud IS NOT NULL), "
    "cur AS (SELECT DISTINCT ON (r.atom_id) r.atom_id, r.content_hash, coalesce(r.origin, r.id) AS wire "
    "  FROM atom_revision r WHERE r.atom_id IN (SELECT mine FROM p UNION ALL SELECT cloud FROM p) "
    "  AND r.review_state <> 'declined' ORDER BY r.atom_id, (r.review_state = 'pending'), r.n DESC), "
    "last AS (SELECT DISTINCT ON (va.pair) va.pair, va.seen_revision FROM version_answer va "
    "  WHERE va.pair IN (SELECT id FROM p) AND va.undone_at IS NULL ORDER BY va.pair, va.at DESC, va.id DESC), "
    f"plain AS (SELECT p.id, (b.crystal = %(c)s AND {records.in_use_sql('b')} "
    f"  AND {records.library_row_sql('a')} AND {records.library_row_sql('b')}) AS is_record "
    "  FROM p JOIN atom a ON a.id = p.mine JOIN crystal cr ON cr.id = a.crystal "
    "  JOIN atom b ON b.id = p.cloud "
    "  JOIN cur co ON co.atom_id = p.mine "
    "  JOIN cur cc ON cc.atom_id = p.cloud LEFT JOIN last l ON l.pair = p.id "
    f"  WHERE p.copies = 1 AND a.status <> ALL(%(retired)s) AND {PERSONAL_CRYSTAL} "
    "  AND co.content_hash = cc.content_hash "
    "  AND (l.pair IS NULL OR l.seen_revision = cc.wire)) ")
# a pair counts in its crystal only while my record is in a personal crystal: published to another cloud crystal,
# it is a row there and cannot take a cloud text (actions-17); it counts again when it comes home
_MINE_HOME = ("EXISTS (SELECT 1 FROM atom a JOIN crystal cr ON cr.id = a.crystal WHERE a.id = v.mine "
              f"AND {PERSONAL_CRYSTAL})")


def crystal_pairs_split(conn: psycopg.Connection, crystal: uuid.UUID) -> tuple[int, list[Pair]]:
    """The number of plainly equal record pairs and the other pairs that need facts()."""
    params = {"c": crystal, "retired": list(RETIRED)}
    # Equal cards and equal retired cloud copies need no facts(), but only live library records count.
    rows = conn.execute(
        _PLAIN + f", rest AS (SELECT {PAIR_COLUMNS} FROM version_pair v WHERE crystal = %(c)s "
        f"AND NOT EXISTS (SELECT 1 FROM plain WHERE plain.id = v.id) AND {_MINE_HOME}) "
        "SELECT (SELECT count(*) FROM plain WHERE is_record), rest.* "
        "FROM (SELECT 1) one LEFT JOIN rest ON true ORDER BY rest.id",
        params).fetchall()
    plain = rows[0][0] if rows else 0
    return plain, [_pair(r[1:]) for r in rows if r[1] is not None]


def crystal_pairs(conn: psycopg.Connection, crystal: uuid.UUID) -> list[Pair]:
    """The pairs of a cloud crystal whose own record is in a personal crystal."""
    return [_pair(r) for r in conn.execute(f"SELECT {PAIR_COLUMNS} FROM version_pair v WHERE crystal = %s "
                                           f"AND {_MINE_HOME} ORDER BY id", (crystal,))]


def move_silently(conn: psycopg.Connection, items: Iterable[PairFacts]) -> int:
    """The base moves without a question (the silent answer «same»): SAME with an older base moves to the equal
    text; texts that met again after the answer (_met_again) move to the text they met at."""
    n = 0
    for f in items:
        if f.cloud is None or f.state is None:
            continue
        if f.state.kind == state.Kind.SAME and f.state.move_base:
            answer(conn, f.pair, "same", agent=SILENT, seen_key=f.cloud.key, seen_revision=f.cloud.wire_revision,
                   mine_before=f.own.revision, mine_after=f.own.revision, taken_revision=f.cloud.wire_revision)
            n += 1
        elif f.base_how == "equal" and f.state.kind not in (state.Kind.DIFFERENT, state.Kind.OWN_RETIRED):
            answer(conn, f.pair, "same", agent=SILENT, seen_key=f.base_key, seen_revision=f.base_revision,
                   seen_body=f.base_body, mine_before=f.own.revision, mine_after=f.own.revision,
                   taken_revision=f.base_revision)
            n += 1
    return n


ROWS = ("same", "newer", "mine_newer", "sets_only", "look", "kept")
BULK_ROWS = ("newer", "sets_only")


def row_of(f: PairFacts) -> str | None:
    """The line of the crystal summary a pair belongs to (None: not counted — marked different, own retired, or the
    copy is gone)."""
    s = f.state
    if s is None or s.kind in (state.Kind.DIFFERENT, state.Kind.OWN_RETIRED, state.Kind.OWN_ALONE):
        return None
    if isinstance(f.own.payload, dict) and "bib" in f.own.payload and f.own.payload.get("kind") == "document":
        return None                    # a document card: the lines «Документы» count it (card_sync, lit-32)
    if f.unproven and not s.quiet and s.kind != state.Kind.SAME:
        return "look"                  # an unproven base is asked about, never taken in bulk (loss-r4-2)
    if s.quiet:
        return "kept"
    if s.kind == state.Kind.SAME:
        # Equal keys win over CLOUD_RETIRED in the state machine. Only live copies count as matches.
        return "same" if f.cloud is not None and f.cloud.status in LIVE else None
    if s.kind == state.Kind.CLOUD_NEWER:
        # the cloud side alone changed, and only in sets (a tag added there): one line «Разные только теги» and one
        # click for it, not «Обновить»
        return "sets_only" if f.sets_only and f.base_key is not None else "newer"
    if s.kind == state.Kind.OWN_GOES_ON:
        return "mine_newer"
    if s.mergeable and f.sets_only and f.base_key is not None:
        return "sets_only"             # one property with two new values has a place to choose: looked at
    return "look"


# --- the stamp of a summary: what was shown (actions-12) ---

STAMPS_KEPT = 5


@dataclass(frozen=True)
class Shown:
    """What a summary counted for its bulk actions: when, and the heads of both rows of each pair it counted in a
    line a bulk action takes. A pair is taken only with exactly these heads: a cloud revision that arrived after the
    summary, whatever its server time, is not."""
    at: datetime
    heads: dict


def stamp(conn: psycopg.Connection, crystal: uuid.UUID, at: datetime, items: Iterable[PairFacts]) -> str:
    """Keep what the summary shows and give its stamp; the newest STAMPS_KEPT stamps of a crystal are kept."""
    sid = uuid7()
    heads = {str(f.pair.id): [str(f.own.revision), str(f.cloud.revision) if f.cloud else None]
             for f in items if row_of(f) in BULK_ROWS}
    conn.execute("INSERT INTO meta (key, value) VALUES (%s, %s)",
                 (f"versions_stamp:{crystal}:{sid}", Jsonb({"at": at.isoformat(), "heads": heads})))
    conn.execute("DELETE FROM meta WHERE key LIKE %s AND key NOT IN (SELECT key FROM meta WHERE key LIKE %s "
                 "ORDER BY key DESC LIMIT %s)", (f"versions_stamp:{crystal}:%", f"versions_stamp:{crystal}:%",
                                                 STAMPS_KEPT))
    return f"s:{sid}"


def shown(conn: psycopg.Connection, crystal: uuid.UUID, value) -> Shown:
    if not isinstance(value, str) or not value.startswith("s:"):
        raise VersionError("stamp: the stamp of GET /crystals/{id}/versions is required", code="bad_request",
                           status=400)
    row = conn.execute("SELECT value FROM meta WHERE key = %s", (f"versions_stamp:{crystal}:{value[2:]}",)).fetchone()
    if row is None:
        raise VersionError("stamp: not a stamp of a recent summary of this crystal: look at it again",
                           code="version_moved")
    return Shown(datetime.fromisoformat(row[0]["at"]), row[0]["heads"])


def moved_since(f: PairFacts, seen: Shown) -> bool:
    """The pair was not counted, either row has another head than the summary showed, or a person answered after
    it: a bulk action skips the record."""
    heads = seen.heads.get(str(f.pair.id))
    if heads is None or heads != [str(f.own.revision), str(f.cloud.revision) if f.cloud else None]:
        return True
    return any(a.at > seen.at for a in f.answers if a.agent != SILENT)


def summary(conn: psycopg.Connection, crystal, *, agent: str | None = None) -> dict:
    """CrystalVersions of a cloud crystal (GET /crystals/{id}/versions). A writing call (decision 3): it settles the
    pairs of the crystal and keeps what it shows under its stamp."""
    from . import actions, family
    cid, name = require_cloud(conn, crystal)
    with conn.transaction():
        at = now()
        settle(conn, crystal=cid)
        plain, pairs = crystal_pairs_split(conn, cid)
        items = facts(conn, pairs, light=True)
        move_silently(conn, items)
        mark = stamp(conn, cid, at, items)
    counts = dict.fromkeys(ROWS, 0)
    shared, same = set(), set()
    # pairs of document cards are compared in their wire form and counted by the lines «Документы» (lit-32): a
    # change made by a machine never asks
    from .. import card_sync
    card_pairs = card_sync.pair_ids(conn, cid)
    for f in items:
        if f.pair.id in card_pairs:
            continue
        row = row_of(f)
        if not row or f.cloud is None:
            continue
        # Actions count own records. Shared and same count cloud records, once per row in the cloud total.
        if row != "same":
            counts[row] += 1
        if f.cloud.crystal == cid and f.cloud.status in LIVE and not card_sync.is_card(f.cloud.payload):
            shared.add(f.cloud.atom)
            if row == "same":
                same.add(f.cloud.atom)
    counts["same"] = plain + len(same)
    documents = card_sync.summary(conn, cid)
    counts["equal"] = len(equal_candidates(conn, cid))
    total = conn.execute(f"SELECT count(*) FROM atom a WHERE a.crystal = %s AND {records.in_use_sql('a')} "
                         f"AND {records.library_row_sql('a')}", (cid,)).fetchone()[0]
    synced = conn.execute("SELECT synced_at FROM remote WHERE crystal = %s", (cid,)).fetchone()
    run = actions.RUNS.get(cid)
    # who would read the cloud text the bulk actions write: over the personal crystals of the records of their rows
    from . import view
    chats: dict[str, dict] = {}
    catalyst = False
    for own_crystal in sorted({f.own.crystal for f in items if row_of(f) in ("newer", "sets_only")}, key=str):
        seen = view.exposure(conn, own_crystal, cid, agent=agent)
        chats.update({c["id"]: c for c in seen["chats"]})
        catalyst = catalyst or seen["catalyst"]
    exposes = {"chats": sorted(chats.values(), key=lambda c: (c["name"] or "", c["id"])), "catalyst": catalyst}
    return {"crystal": {"id": str(cid), "name": name}, "exposes": exposes,
            "running": run.action if run is not None and run.state == "running" else None,
            "done": run.done if run is not None else 0, "total": total,
            "shared": plain + len(shared),
            "counts": counts, "stamp": mark,
            "documents": {**{k: documents[k] for k in ("changed", "newer", "look")},
                          **({"look_cards": documents["look_cards"]} if documents["look_cards"] else {})},
            **family.crystal_also(conn, cid),
            "synced_at": synced[0].isoformat() if synced and synced[0] else None,
            "later": later(conn, cid),
            # the running or the last run, readable after a reload until the next run or its undo (decision 14)
            "last": run.view() if run is not None else None}


def later(conn: psycopg.Connection, crystal: uuid.UUID) -> bool:
    row = conn.execute("SELECT value FROM meta WHERE key = %s", (f"versions_later:{crystal}",)).fetchone()
    return row is not None


def set_later(conn: psycopg.Connection, crystal: uuid.UUID) -> None:
    conn.execute("INSERT INTO meta (key, value) VALUES (%s, 'true'::jsonb) ON CONFLICT (key) DO NOTHING",
                 (f"versions_later:{crystal}",))


# --- exactly equal records written separately («Считать одной записью») ---

_ANY_REF = "00000000-0000-0000-0000-000000000000"


def equal_candidates(conn: psycopg.Connection, crystal: uuid.UUID) -> list[tuple[uuid.UUID, uuid.UUID]]:
    """Unpaired live records of a personal crystal and of this cloud crystal with the same kind and label and equal
    version keys, one to one (an ambiguous name is not offered). (own id, cloud id).

    Equal records that name each other are found together (actions-16): first every reference counts as equal,
    then a candidate stays only while the records it names are matched too (a candidate pair counts as one record),
    again until nothing changes. One line and one click cover the whole group."""
    if not conn.execute("SELECT EXISTS (SELECT 1 FROM atom b WHERE b.crystal = %s AND b.status = ANY(%s) "
                        "AND NOT EXISTS (SELECT 1 FROM version_pair p WHERE p.cloud = b.id))",
                        (crystal, list(LIVE))).fetchone()[0]:
        return []                       # every cloud row has its pair: nothing to compare (no pass over the base)
    # each side once, only the rows whose kind and label the other side has: no join of n own and m cloud rows of
    # one label (view-r4-equal-square). The present revisions are read once and only of the unpaired rows: a join
    # with the view atom_current sorts every revision of the base, with its text, for each side
    rows = conn.execute(
        "WITH c AS MATERIALIZED (SELECT b.id, b.kind, coalesce(b.origin, b.id) AS wire FROM atom b "
        "  WHERE b.crystal = %(crystal)s AND b.status = ANY(%(live)s) "
        "  AND NOT EXISTS (SELECT 1 FROM version_pair p WHERE p.cloud = b.id)), "
        "o AS MATERIALIZED (SELECT a.id, a.kind FROM atom a JOIN crystal cr ON cr.id = a.crystal "
        f"  WHERE {PERSONAL_CRYSTAL} AND a.status = ANY(%(live)s) AND a.kind IN (SELECT kind FROM c) "
        "  AND NOT EXISTS (SELECT 1 FROM version_pair p WHERE p.mine = a.id AND p.crystal = %(crystal)s)), "
        "cur AS MATERIALIZED (SELECT DISTINCT ON (r.atom_id) r.atom_id, r.id AS rev, r.payload->'label' AS label "
        "  FROM atom_revision r WHERE r.atom_id IN (SELECT id FROM c UNION ALL SELECT id FROM o) "
        "  AND r.review_state <> 'declined' ORDER BY r.atom_id, (r.review_state = 'pending'), r.n DESC), "
        "cloud AS MATERIALIZED (SELECT c.id, c.kind, c.wire, cur.rev, cur.label FROM c "
        "  JOIN cur ON cur.atom_id = c.id), "
        "own AS MATERIALIZED (SELECT o.id, o.kind, cur.rev, cur.label FROM o JOIN cur ON cur.atom_id = o.id) "
        "SELECT false, own.id, own.kind, own.label::text, own.rev, NULL::uuid FROM own WHERE EXISTS (SELECT 1 "
        "  FROM cloud WHERE cloud.kind = own.kind AND cloud.label = own.label) "
        "UNION ALL SELECT true, cloud.id, cloud.kind, cloud.label::text, cloud.rev, cloud.wire FROM cloud "
        "  WHERE EXISTS (SELECT 1 FROM own WHERE own.kind = cloud.kind AND own.label = cloud.label)",
        {"crystal": crystal, "live": list(LIVE)}).fetchall()
    if not rows:
        return []
    keys = Keys(conn, crystal=crystal)
    # a body that names no record has the same key in every round and every summary: remembered by its revision
    # (_KEY_CACHE), so a repeated summary reads and canonicalises only bodies it has not seen
    fixed: dict = {}
    for *_, rev, _ in rows:
        hit = _KEY_CACHE.get((rev, crystal))
        if hit is not None and not hit[1]:
            fixed[rev] = hit[0]
    bodies = dict(conn.execute("SELECT id, payload FROM atom_revision WHERE id = ANY(%s::uuid[])",
                               ([r[4] for r in rows if r[4] not in fixed],)).fetchall()) if len(fixed) < len(rows) else {}
    keys.prepare(bodies.values())
    for rev, body in bodies.items():
        if not ref_ids(body):
            fixed[rev] = keys.key_of(rev, body)
    named = ref_ids(*bodies.values())
    sides = [[(i, (kind, label), rev) for cloud, i, kind, label, rev, _ in rows if cloud is side]
             for side in (False, True)]
    wire_of = {i: w for cloud, i, _, _, _, w in rows if cloud}
    base_ids = dict(keys.ids)

    def equal(extra: Mapping[str, str]) -> list[tuple]:
        # one key per body and round, matched by (kind, label, key): one to one when the key is one own row's and
        # one cloud row's (an ambiguous name is not offered)
        keys.ids = {**base_ids, **extra}
        found: dict[tuple, tuple[list, list]] = {}
        for n, side in enumerate(sides):
            for i, name, rev in side:
                key = fixed[rev] if rev in fixed else keys.key(bodies[rev])
                found.setdefault((*name, key), ([], []))[n].append(i)
        return sorted(((a[0], b[0]) for a, b in found.values() if len(a) == 1 and len(b) == 1),
                      key=lambda p: p[0].int)

    chosen = equal({i: _ANY_REF for i in named})
    while named:                        # no body names a record: the first round is the last
        same = {}
        for a, b in chosen:
            same[str(a)] = same[str(b)] = str(wire_of[b])
        known = set(chosen)
        now_ = [p for p in equal(same) if p in known]
        if now_ == chosen:
            break
        chosen = now_
    keys.ids = base_ids
    return chosen
