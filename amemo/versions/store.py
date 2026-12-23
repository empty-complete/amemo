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

from .. import canon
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
    its cloud row back when the copy came again."""
    row = conn.execute(
        f"INSERT INTO version_pair (id, mine, crystal, wire, cloud, found) VALUES (%s, %s, %s, %s, %s, %s) "
        "ON CONFLICT (mine, crystal) DO UPDATE SET cloud = coalesce(version_pair.cloud, EXCLUDED.cloud) "
        f"RETURNING {PAIR_COLUMNS}", (uuid7(), mine, crystal, wire, cloud, found)).fetchone()
    return _pair(row)


def discover(conn: psycopg.Connection, *, crystal: uuid.UUID | None = None,
             record: uuid.UUID | None = None) -> int:
    """Write the pairs that are certain: by id, by an earlier personal copy, by one imported note (same import path
    and hash). Idempotent; a copy that came again gets its cloud row back. crystal — only this cloud crystal;
    record — only pairs of this record (either side). How many pairs were written or completed."""
    where, params = [], {"crystal": crystal, "record": record}
    if crystal is not None:
        where.append("b.crystal = %(crystal)s")
    if record is not None:
        where.append("(a.id = %(record)s OR b.id = %(record)s)")
    # a cloud row paired already is not looked at again (one query for 20 000 pairs, not one per pair); a copy that
    # came again has no pair with its row and is still found
    where.append("NOT EXISTS (SELECT 1 FROM version_pair vp WHERE vp.cloud = b.id)")
    cond = " AND ".join(where)
    # every query below looks only at cloud rows without a pair: when there is none, nothing is read at all
    if not conn.execute(
            "SELECT EXISTS (SELECT 1 FROM atom b JOIN crystal cb ON cb.id = b.crystal "
            f"WHERE {CLOUD_OF_B} AND (%(crystal)s::uuid IS NULL OR b.crystal = %(crystal)s) "
            "AND NOT EXISTS (SELECT 1 FROM version_pair vp WHERE vp.cloud = b.id))", params).fetchone()[0]:
        return 0
    found = []
    # by id: the cloud row's wire id is the own record's id
    found += [(a, c, w, b, "id") for a, c, w, b in conn.execute(
        "SELECT a.id, b.crystal, coalesce(b.origin, b.id), b.id FROM atom b JOIN crystal cb ON cb.id = b.crystal "
        "JOIN atom a ON a.id = coalesce(b.origin, b.id) AND a.id <> b.id JOIN crystal cr ON cr.id = a.crystal "
        f"WHERE {CLOUD_OF_B} AND {PERSONAL_CRYSTAL} AND {cond}", params)]
    # by an earlier personal copy: the first revision of the own record was written «personal copy of atm:<cloud>»
    found += [(a, c, w, b, "copy") for a, c, w, b in conn.execute(
        "SELECT a.id, b.crystal, coalesce(b.origin, b.id), b.id FROM atom a JOIN crystal cr ON cr.id = a.crystal "
        "JOIN atom_revision r ON r.atom_id = a.id AND r.n = 1 JOIN changeset cs ON cs.id = r.changeset_id "
        "JOIN atom b ON cs.reason = 'personal copy of atm:' || b.id::text JOIN crystal cb ON cb.id = b.crystal "
        f"WHERE cs.reason LIKE 'personal copy of atm:%%' AND {PERSONAL_CRYSTAL} "
        f"AND {CLOUD_OF_B} AND {cond}",
        params)]
    # one note imported at home and on the server: the same source, vault, path and hash, one to one. Only when some
    # cloud row has no pair yet: the query reads the current text of every record
    found += [(a, c, w, b, "import") for a, c, w, b in conn.execute(
        "WITH own AS (SELECT a.id, p.payload->'provenance' AS pv FROM atom a JOIN crystal cr ON cr.id = a.crystal "
        f"  JOIN atom_current p ON p.atom_id = a.id WHERE {PERSONAL_CRYSTAL} "
        "  AND p.payload->'provenance' ? 'import_hash' AND p.payload->'provenance' ? 'import_path'), "
        "cloud AS (SELECT b.id, b.crystal, coalesce(b.origin, b.id) AS wire, p.payload->'provenance' AS pv "
        "  FROM atom b JOIN crystal cb ON cb.id = b.crystal JOIN atom_current p ON p.atom_id = b.id "
        f"  WHERE {CLOUD_OF_B} "
        "  AND p.payload->'provenance' ? 'import_hash' AND p.payload->'provenance' ? 'import_path'), "
        "m AS (SELECT own.id AS a, cloud.crystal AS c, cloud.wire AS w, cloud.id AS b, "
        "  count(*) OVER (PARTITION BY own.id, cloud.crystal) AS na, count(*) OVER (PARTITION BY cloud.id) AS nb "
        "  FROM own JOIN cloud ON own.pv->'import_hash' = cloud.pv->'import_hash' "
        "  AND own.pv->'import_path' = cloud.pv->'import_path' "
        "  AND own.pv->'import_vault' IS NOT DISTINCT FROM cloud.pv->'import_vault' "
        "  AND own.pv->'import_source' IS NOT DISTINCT FROM cloud.pv->'import_source') "
        f"SELECT m.a, m.c, m.w, m.b FROM m JOIN atom a ON a.id = m.a JOIN atom b ON b.id = m.b "
        f"WHERE m.na = 1 AND m.nb = 1 AND {cond}", params)]
    # a pair that waits for its cloud row (it was removed: disconnected, purged) and a row with its wire id came
    # again: whatever found it first (an own version «Вести свою версию» has a new id and no rule above finds it)
    found += [(a, c, w, b, how) for a, c, w, b, how in conn.execute(
        "SELECT p.mine, p.crystal, p.wire, b.id, p.found FROM version_pair p JOIN atom b ON b.crystal = p.crystal "
        "AND coalesce(b.origin, b.id) = p.wire JOIN crystal cb ON cb.id = b.crystal JOIN atom a ON a.id = p.mine "
        f"WHERE p.cloud IS NULL AND {CLOUD_OF_B} AND {cond}", params)]
    made = 0
    taken: set[uuid.UUID] = set()
    for mine, crystal_id, wire, cloud, how in found:
        if cloud in taken:
            continue
        taken.add(cloud)
        if conn.execute("SELECT 1 FROM version_pair WHERE (mine = %s AND crystal = %s AND cloud = %s) "
                        "OR (cloud = %s AND mine <> %s)", (mine, crystal_id, cloud, cloud, mine)).fetchone():
            continue                      # already paired (or the cloud row belongs to another own record)
        make_pair(conn, mine, crystal_id, wire, cloud, how)
        made += 1
    if made >= 500:
        # many pairs at once (a first connection): the planner would still count the table as empty and choose
        # nested loops over thousands of rows for the summary that follows
        conn.execute("ANALYZE version_pair")
    return made


# --- answers ---

@dataclass(frozen=True)
class AnswerRow:
    id: uuid.UUID
    pair: uuid.UUID
    answer: str
    seen_key: str | None
    seen_revision: uuid.UUID | None
    seen_body: dict | None
    mine_before: uuid.UUID | None
    mine_after: uuid.UUID | None
    agent: str
    at: datetime
    undone_at: datetime | None


ANSWER_COLUMNS = ("id, pair, answer, seen_key, seen_revision, seen_body, mine_before, mine_after, agent, at, "
                  "undone_at")


def answers(conn: psycopg.Connection, pair_ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, list[AnswerRow]]:
    """Answers of the pairs, oldest first."""
    out: dict[uuid.UUID, list[AnswerRow]] = {}
    for row in conn.execute(f"SELECT {ANSWER_COLUMNS} FROM version_answer WHERE pair = ANY(%s::uuid[]) "
                            "ORDER BY pair, at, id", (list(pair_ids),)):
        out.setdefault(row[1], []).append(AnswerRow(*row))
    return out


def answer(conn: psycopg.Connection, pair: Pair, kind: str, *, agent: str, seen_key: str | None = None,
           seen_revision: uuid.UUID | None = None, seen_body: Mapping | None = None,
           mine_before: uuid.UUID | None = None, mine_after: uuid.UUID | None = None) -> uuid.UUID:
    """Append an answer about a pair. seen_body is kept only when no own revision has the same key (then purge can
    never take the base away and the own history already holds it)."""
    if seen_body is not None and seen_key is not None and _own_has_key(conn, pair.mine, seen_key, pair.crystal):
        seen_body = None
    conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (agent,))
    answer_id = uuid7()
    conn.execute("INSERT INTO version_answer (id, pair, answer, seen_key, seen_revision, seen_body, mine_before, "
                 "mine_after, agent, at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, clock_timestamp())",
                 (answer_id, pair.id, kind, seen_key, seen_revision,
                  Jsonb(dict(seen_body)) if seen_body is not None else None, mine_before, mine_after, agent))
    return answer_id


def undo_answers(conn: psycopg.Connection, ids: Sequence[uuid.UUID]) -> int:
    if not ids:
        return 0
    return conn.execute("UPDATE version_answer SET undone_at = clock_timestamp() WHERE id = ANY(%s::uuid[]) "
                        "AND undone_at IS NULL", (list(ids),)).rowcount


def _own_has_key(conn, mine: uuid.UUID, key: str, crystal: uuid.UUID | None = None) -> bool:
    keys = Keys(conn, crystal)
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
        hits = {r: _KEY_CACHE[(self.crystal, r)] for r in revisions if (self.crystal, r) in _KEY_CACHE}
        self._ask({x for _, refs, _ in hits.values() for x in refs}, set())
        return {r: key for r, (key, refs, used) in hits.items() if tuple(self.ids.get(x, x) for x in refs) == used}

    def key_of(self, revision: uuid.UUID | None, body: Mapping[str, Any]) -> str:
        """key() of a stored revision, remembered for cached() (the body must have been prepared)."""
        key = self.key(body)
        if revision is not None:
            if len(_KEY_CACHE) >= _KEY_CACHE_MAX:
                _KEY_CACHE.clear()
            refs = tuple(sorted(_needs(body)[0]))
            _KEY_CACHE[(self.crystal, revision)] = (key, refs, tuple(self.ids.get(x, x) for x in refs))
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

    def key(self, body: Mapping[str, Any]) -> str:
        try:
            return content.version_key(body, ids=self.ids, files=self.files)
        except canon.CanonError:
            # a body the canon refuses (an old form): its exact JSON, so it is equal only to itself
            return "raw:" + hashlib.sha256(repr(sorted(body.items())).encode()).hexdigest()


# (crystal of the comparison, revision id) → (version key, the record ids its body names, their shared ids then): see
# Keys.cached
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
    pair: Pair
    own: Side
    cloud: Side | None
    answers: list[AnswerRow] = field(default_factory=list)
    base_body: dict | None = None             # the text of the base (from my database only)
    base_key: str | None = None
    base_revision: uuid.UUID | None = None    # wire id of the base revision, when it is a stored one
    base_how: str | None = None               # answer, revision, origin, key
    state: state.State | None = None
    proposal: dict | None = None              # an open proposal on the server: {item, mine, at, agent}
    sets_only: bool = False                   # the two versions differ only in set fields (tags, aliases, …)
    base_at_own: datetime | None = None       # renames on each side after these moments count (tag_renames)
    base_at_cloud: datetime | None = None
    renames_own: list = field(default_factory=list)      # tag renames (from, to) since the base, in order
    renames_cloud: list = field(default_factory=list)

    @property
    def last(self) -> AnswerRow | None:
        for a in reversed(self.answers):
            if a.undone_at is None:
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
    want = {s.revision: s for s in sides if s.payload is None and s.revision is not None}
    if want:
        for rid, payload in conn.execute("SELECT id, payload FROM atom_revision WHERE id = ANY(%s::uuid[])",
                                         (list(want),)):
            want[rid].payload = payload


def _differs(f: PairFacts) -> bool:
    return f.cloud is not None and f.cloud.revision is not None and f.own.key != f.cloud.key


def facts(conn: psycopg.Connection, pairs: Sequence[Pair], *, histories: bool = True,
          light: bool = False) -> list[PairFacts]:
    """The facts and states of pairs: their rows, answers, base and state. The rows of all pairs in one statement,
    the answers in another; the histories only of the pairs that have no answer yet (the proven common revision).
    Keys of revisions seen before come from Keys.cached. light — for the counts of a crystal: the bodies are read
    only where they are needed (a key not known yet, or two versions that differ); an equal pair has none."""
    if not pairs:
        return []
    crystals = {p.crystal for p in pairs}
    if len(crystals) > 1:
        # each crystal compares under its own wire ids (Keys): an own record paired with two crystals has two keys
        found = {f.pair.id: f for c in crystals for f in facts(conn, [p for p in pairs if p.crystal == c],
                                                                histories=histories, light=light)}
        return [found[p.id] for p in pairs if p.id in found]
    atoms = {p.mine for p in pairs} | {p.cloud for p in pairs if p.cloud}
    sides = {r[0]: Side(*r) for r in conn.execute(SIDES_LIGHT if light else SIDES, {"atoms": list(atoms)})}
    by_pair = answers(conn, [p.id for p in pairs])
    out = [PairFacts(p, sides[p.mine], sides.get(p.cloud) if p.cloud else None, by_pair.get(p.id, []))
           for p in pairs if p.mine in sides]
    keys = Keys(conn, next(iter(crystals)))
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
    if light:
        _load(conn, [x for f in differ for x in (f.own, f.cloud)])
    keys.prepare([x.payload for f in differ for x in (f.own, f.cloud) if x.payload] +
                 [a.seen_body for f in differ for a in f.answers if a.seen_body])
    need_history = [f for f in differ if f.last is None] if histories else []
    history = _histories(conn, [x for f in need_history for x in (f.own.atom, f.cloud.atom)]) if need_history else {}
    if history:
        keys.prepare([body for rows in history.values() for _, _, body, _, _ in rows])
    for f in out:
        _base(conn, f, keys, history, light=light)
    _renames(conn, out)
    for f in out:
        _state(f, keys)
    _proposals(conn, out)
    return out


def tag_renames(conn: psycopg.Connection, atoms: Sequence[uuid.UUID]) -> dict[uuid.UUID, list[tuple]]:
    """Tag renames recorded in the revisions of these records (amemo.tags writes one changeset per 200 records,
    check_report amem.tags/1): atom → [(recorded_at, from, to)] in order. One statement for all the records of
    a summary, not one per record; the renames of a cloud crystal arrive with its changesets."""
    from ..authorship import TAG_REPORT
    out: dict[uuid.UUID, list[tuple]] = {}
    if not atoms:
        return out
    for atom, at, a, b in conn.execute(
            "SELECT r.atom_id, r.recorded_at, cs.check_report->>'from', cs.check_report->>'to' FROM atom_revision r "
            "JOIN changeset cs ON cs.id = r.changeset_id WHERE r.atom_id = ANY(%s::uuid[]) "
            "AND cs.check_report->>'format' = %s ORDER BY r.atom_id, r.n", (list(atoms), TAG_REPORT)):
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
    answered = [f for f in wanted if f.base_how == "answer" and f.base_revision is not None]
    seen = {(a, w): at for a, w, at in conn.execute(
        "SELECT r.atom_id, coalesce(r.origin, r.id), r.recorded_at FROM atom_revision r "
        "JOIN unnest(%s::uuid[], %s::uuid[]) q(a, w) ON r.atom_id = q.a AND coalesce(r.origin, r.id) = q.w",
        ([f.cloud.atom for f in answered], [f.base_revision for f in answered]))} if answered else {}
    for f in wanted:
        made_equal = [a.at for a in f.answers if a.undone_at is None and a.answer in ("update", "same")]
        own_from = max([t for t in (f.base_at_own, *made_equal) if t is not None], default=None)
        cloud_from = f.base_at_cloud
        if f.base_how == "answer":
            last = f.last
            cloud_from = seen.get((f.cloud.atom, f.base_revision), last.at if last else None)
        f.renames_own = [(a, b) for at, a, b in found.get(f.own.atom, []) if own_from is None or at > own_from]
        f.renames_cloud = [(a, b) for at, a, b in found.get(f.cloud.atom, []) if cloud_from is None or at > cloud_from]


def _histories(conn, atoms: Sequence[uuid.UUID]) -> dict[uuid.UUID, list[tuple]]:
    """Accepted revisions of the records, oldest first: (wire id, content_hash, payload, local id)."""
    out: dict[uuid.UUID, list[tuple]] = {}
    for atom, wire, hash_, body, rid, at in conn.execute(
            "SELECT atom_id, coalesce(origin, id), content_hash, payload, id, recorded_at FROM atom_revision "
            "WHERE atom_id = ANY(%s::uuid[]) AND review_state IN ('none', 'accepted') ORDER BY atom_id, n",
            (list(atoms),)):
        out.setdefault(atom, []).append((wire, hash_, body, rid, at))
    return out


def _base(conn, f: PairFacts, keys: Keys, history: Mapping[uuid.UUID, list[tuple]], *, light: bool = False) -> None:
    last = f.last
    if last is not None and last.seen_key is not None:
        f.base_key, f.base_revision, f.base_how = last.seen_key, last.seen_revision, "answer"
        f.base_body = last.seen_body
        if f.base_body is None and (not light or _differs(f)):     # an equal pair needs no base text
            f.base_body = _body_with_key(conn, f, keys, last.seen_key)
        return
    if f.cloud is None or f.cloud.revision is None:
        return
    if f.own.key == f.cloud.key:
        f.base_key, f.base_body, f.base_how = f.cloud.key, f.own.payload, "key"
        f.base_revision = f.cloud.wire_revision
        return
    own_rows, cloud_rows = history.get(f.own.atom, []), history.get(f.cloud.atom, [])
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


def _state(f: PairFacts, keys: Keys) -> None:
    cloud_key = f.cloud.key if f.cloud is not None and f.cloud.revision is not None else None
    last = f.last
    places = None
    if cloud_key and f.base_key and f.own.key not in (cloud_key, f.base_key) and cloud_key != f.base_key:
        try:
            places = len(merge.merge3(f.base_body, f.own.payload, f.cloud.payload, renames_own=f.renames_own,
                                      renames_cloud=f.renames_cloud).places) \
                if f.base_body is not None else None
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


def _proposals(conn, out: Sequence[PairFacts]) -> None:
    """An open proposal of the cloud record waiting on the server: a pending revision that names its parents (the
    parents column of part 2, not the details of the review item) and has an open review item. mine — it is the
    version I sent (the answer «send» names it) or one sent under my name from another device."""
    clouds = {f.cloud.atom: f for f in out if f.cloud is not None}
    if not clouds:
        return
    for atom, item, agent, at, wire in conn.execute(
            "SELECT r.atom_id, coalesce(i.origin, i.id), cs.agent, r.recorded_at, coalesce(r.origin, r.id) "
            "FROM atom_revision r JOIN review_item i ON i.atom_revision_id = r.id AND i.state IN ('queued', 'claimed') "
            "JOIN changeset cs ON cs.id = r.changeset_id WHERE r.atom_id = ANY(%s::uuid[]) "
            "AND r.review_state = 'pending' AND r.parents IS NOT NULL ORDER BY r.recorded_at",
            (list(clouds),)):
        f = clouds[atom]
        sent = [a for a in f.answers if a.answer == "send" and a.undone_at is None]
        mine = any(a.seen_revision == wire for a in sent) or any(a.agent == agent for a in sent)
        if f.proposal is None or mine:
            f.proposal = {"item": item, "agent": agent, "at": at, "mine": mine, "revision": wire}


def settle_sent(conn: psycopg.Connection, pairs: Sequence[Pair] = (), *, crystal: uuid.UUID | None = None) -> int:
    """A version I sent was accepted on the server (taken whole or merged with the main version): the base moves to
    my sent text without a question — the silent answer «same» with its key. Kept as a branch (declined) or still
    waiting: nothing changes, the base stays the cloud text it was made against. pairs, or every pair of crystal."""
    ids = [p.id for p in pairs]
    if not ids and crystal is None:
        return 0
    rows = conn.execute(
        "SELECT l.pair, l.seen_revision, l.answer, r.review_state, r.payload, l.mine_after FROM ("
        "  SELECT DISTINCT ON (va.pair) va.pair, va.seen_revision, va.answer, va.mine_after FROM version_answer va "
        "  WHERE (va.pair = ANY(%(ids)s::uuid[]) OR va.pair IN (SELECT id FROM version_pair WHERE crystal = %(c)s)) "
        "  AND va.undone_at IS NULL ORDER BY va.pair, va.at DESC, va.id DESC) l "
        "JOIN version_pair p ON p.id = l.pair "
        "JOIN atom_revision r ON r.atom_id = p.cloud AND coalesce(r.origin, r.id) = l.seen_revision "
        "WHERE l.answer = 'send' AND r.review_state = 'accepted'", {"ids": ids, "c": crystal}).fetchall()
    settled = [(pair, rev, body, mine) for pair, rev, kind, review_state, body, mine in rows
               if kind == "send" and review_state == "accepted" and body is not None]
    if not settled:
        return 0
    by_id = {p.id: p for p in pairs} if pairs else \
        {p.id: p for p in (pair_by_id(conn, r[0]) for r in settled) if p is not None}
    keys_of: dict = {}
    for pair, rev, body, mine in settled:
        keys = keys_of.setdefault(by_id[pair].crystal, Keys(conn, by_id[pair].crystal))
        keys.prepare([body])
        answer(conn, by_id[pair], "same", agent=SILENT, seen_key=keys.key(body), seen_revision=rev,
               mine_before=mine, mine_after=mine)
    return len(settled)


# --- one record, one crystal ---

def record_facts(conn: psycopg.Connection, record_id: uuid.UUID) -> list[PairFacts]:
    """The pairs of a record (either side), found again first, with their states."""
    discover(conn, record=record_id)
    settle_sent(conn, pairs_of(conn, record_id))
    return facts(conn, pairs_of(conn, record_id))


# pairs of a crystal that are «same» without reading a body: not marked different, my record in use, the current
# revisions of both rows have one content hash (one body: one version key), and the last answer, if any, saw the
# current cloud revision (so its key is the cloud key: the base does not move). Everything else goes through facts().
_PLAIN = (
    "WITH p AS (SELECT id, mine, cloud FROM version_pair WHERE crystal = %(c)s AND different IS NULL "
    "  AND cloud IS NOT NULL), "
    "cur AS (SELECT DISTINCT ON (r.atom_id) r.atom_id, r.content_hash, coalesce(r.origin, r.id) AS wire "
    "  FROM atom_revision r WHERE r.atom_id IN (SELECT mine FROM p UNION ALL SELECT cloud FROM p) "
    "  AND r.review_state <> 'declined' ORDER BY r.atom_id, (r.review_state = 'pending'), r.n DESC), "
    "last AS (SELECT DISTINCT ON (va.pair) va.pair, va.seen_revision FROM version_answer va "
    "  WHERE va.pair IN (SELECT id FROM p) AND va.undone_at IS NULL ORDER BY va.pair, va.at DESC, va.id DESC), "
    "plain AS (SELECT p.id FROM p JOIN atom a ON a.id = p.mine JOIN cur co ON co.atom_id = p.mine "
    "  JOIN cur cc ON cc.atom_id = p.cloud LEFT JOIN last l ON l.pair = p.id "
    "  WHERE a.status <> ALL(%(retired)s) AND co.content_hash = cc.content_hash "
    "  AND (l.pair IS NULL OR l.seen_revision = cc.wire)) ")


def crystal_pairs_split(conn: psycopg.Connection, crystal: uuid.UUID) -> tuple[int, list[Pair]]:
    """The number of plainly equal pairs of a crystal (_PLAIN) and the other pairs, which need facts()."""
    params = {"c": crystal, "retired": list(RETIRED)}
    plain = conn.execute(_PLAIN + "SELECT count(*) FROM plain", params).fetchone()[0]
    rest = [_pair(r) for r in conn.execute(
        _PLAIN + f"SELECT {PAIR_COLUMNS} FROM version_pair v WHERE crystal = %(c)s "
        "AND NOT EXISTS (SELECT 1 FROM plain WHERE plain.id = v.id) ORDER BY id", params)]
    return plain, rest


def crystal_pairs(conn: psycopg.Connection, crystal: uuid.UUID) -> list[Pair]:
    return [_pair(r) for r in conn.execute(f"SELECT {PAIR_COLUMNS} FROM version_pair WHERE crystal = %s "
                                           "ORDER BY id", (crystal,))]


def move_silently(conn: psycopg.Connection, items: Iterable[PairFacts]) -> int:
    """SAME with an older base: the base moves to the equal text without a question (the silent answer «same»)."""
    n = 0
    for f in items:
        if f.state is not None and f.state.kind == state.Kind.SAME and f.state.move_base and f.cloud is not None:
            answer(conn, f.pair, "same", agent=SILENT, seen_key=f.cloud.key, seen_revision=f.cloud.wire_revision,
                   mine_before=f.own.revision, mine_after=f.own.revision)
            n += 1
    return n


ROWS = ("same", "newer", "mine_newer", "sets_only", "look", "kept")


def row_of(f: PairFacts) -> str | None:
    """The line of the crystal summary a pair belongs to (None: not counted — marked different, own retired, or the
    copy is gone)."""
    s = f.state
    if s is None or s.kind in (state.Kind.DIFFERENT, state.Kind.OWN_RETIRED, state.Kind.OWN_ALONE):
        return None
    if s.quiet:
        return "kept"
    if s.kind == state.Kind.SAME:
        return "same"
    if s.kind == state.Kind.CLOUD_NEWER:
        return "newer"
    if s.kind == state.Kind.OWN_GOES_ON:
        return "mine_newer"
    if s.kind == state.Kind.BOTH_CHANGED and f.sets_only and f.base_key is not None:
        return "sets_only"
    return "look"


def stamp(at: datetime) -> str:
    return "t:" + at.isoformat()


def stamp_time(value) -> datetime:
    if not isinstance(value, str) or not value.startswith("t:"):
        raise VersionError("stamp: the stamp of GET /crystals/{id}/versions is required", code="bad_request",
                           status=400)
    try:
        return datetime.fromisoformat(value[2:])
    except ValueError:
        raise VersionError("stamp: not a stamp of this summary", code="bad_request", status=400) from None


def moved_since(f: PairFacts, at: datetime) -> bool:
    """Either row or the answers changed after the stamp: a bulk action skips the record."""
    times = [f.own.recorded_at, f.cloud.recorded_at if f.cloud else None] + [a.at for a in f.answers
                                                                            if a.agent != SILENT]
    return any(t is not None and t > at for t in times)


def summary(conn: psycopg.Connection, crystal) -> dict:
    """CrystalVersions of a cloud crystal (GET /crystals/{id}/versions)."""
    from . import actions
    cid, name = require_cloud(conn, crystal)
    with conn.transaction():
        discover(conn, crystal=cid)
        settle_sent(conn, crystal=cid)
        plain, pairs = crystal_pairs_split(conn, cid)
        items = facts(conn, pairs, light=True)
        move_silently(conn, items)
    counts = dict.fromkeys(ROWS, 0)
    counts["same"] = plain
    for f in items:
        row = row_of(f)
        if row:
            counts[row] += 1
    counts["equal"] = len(equal_candidates(conn, cid))
    total = conn.execute("SELECT count(*) FROM atom WHERE crystal = %s AND status = ANY(%s)",
                         (cid, list(LIVE))).fetchone()[0]
    synced = conn.execute("SELECT synced_at FROM remote WHERE crystal = %s", (cid,)).fetchone()
    run = actions.RUNS.get(cid)
    return {"crystal": {"id": str(cid), "name": name},
            "running": run.action if run is not None and run.state == "running" else None,
            "done": run.done if run is not None else 0, "total": total,
            "shared": plain + sum(1 for f in items if f.pair.different is None and f.cloud is not None),
            "counts": counts, "stamp": stamp(now()),
            "synced_at": synced[0].isoformat() if synced and synced[0] else None,
            "later": later(conn, cid), "last": run.view() if run is not None and run.state != "running" else None}


def later(conn: psycopg.Connection, crystal: uuid.UUID) -> bool:
    row = conn.execute("SELECT value FROM meta WHERE key = %s", (f"versions_later:{crystal}",)).fetchone()
    return row is not None


def set_later(conn: psycopg.Connection, crystal: uuid.UUID) -> None:
    conn.execute("INSERT INTO meta (key, value) VALUES (%s, 'true'::jsonb) ON CONFLICT (key) DO NOTHING",
                 (f"versions_later:{crystal}",))


# --- exactly equal records written separately («Считать одной записью») ---

def equal_candidates(conn: psycopg.Connection, crystal: uuid.UUID) -> list[tuple[uuid.UUID, uuid.UUID]]:
    """Unpaired live records of a personal crystal and of this cloud crystal with the same kind and label and equal
    version keys, one to one (an ambiguous name is not offered). (own id, cloud id)."""
    if not conn.execute("SELECT EXISTS (SELECT 1 FROM atom b WHERE b.crystal = %s AND b.status = ANY(%s) "
                        "AND NOT EXISTS (SELECT 1 FROM version_pair p WHERE p.cloud = b.id))",
                        (crystal, list(LIVE))).fetchone()[0]:
        return []                       # every cloud row has its pair: nothing to compare (no pass over the base)
    rows = conn.execute(
        "WITH cloud AS (SELECT b.id, b.kind, c.payload FROM atom b JOIN atom_current c ON c.atom_id = b.id "
        "  WHERE b.crystal = %(crystal)s AND b.status = ANY(%(live)s) "
        "  AND NOT EXISTS (SELECT 1 FROM version_pair p WHERE p.cloud = b.id)), "
        "own AS (SELECT a.id, a.kind, c.payload FROM atom a JOIN crystal cr ON cr.id = a.crystal "
        "  JOIN atom_current c ON c.atom_id = a.id "
        f"  WHERE {PERSONAL_CRYSTAL} AND a.status = ANY(%(live)s) "
        "  AND NOT EXISTS (SELECT 1 FROM version_pair p WHERE p.mine = a.id AND p.crystal = %(crystal)s)) "
        "SELECT own.id, own.payload, cloud.id, cloud.payload FROM own JOIN cloud ON own.kind = cloud.kind "
        "AND own.payload->'label' = cloud.payload->'label'",
        {"crystal": crystal, "live": list(LIVE)}).fetchall()
    if not rows:
        return []
    keys = Keys(conn, crystal)
    keys.prepare([r[1] for r in rows] + [r[3] for r in rows])
    equal = [(a, b) for a, pa, b, pb in rows if keys.key(pa) == keys.key(pb)]
    count_a: dict = {}
    count_b: dict = {}
    for a, b in equal:
        count_a[a] = count_a.get(a, 0) + 1
        count_b[b] = count_b.get(b, 0) + 1
    return sorted((a, b) for a, b in equal if count_a[a] == 1 and count_b[b] == 1)
