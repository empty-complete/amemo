"""One record in several cloud crystals (spec «Кристаллы», «Один атом в нескольких кристаллах»; net-2).

Two cloud rows of different crystals are one record by proof or by a click:

- the same shared id, coalesce(origin, id) (one bundle on two servers): the row that came later stands under the one
  that came earlier, found = 'id';
- a mark: the row U carries in atom.same the mark of a record H of another crystal, found = 'same';
- the person said «Одна запись» (found = 'person') or «Разные записи» (apart).

A family row is written when the second row arrives, and its order never changes. It is folded (folded_at) only while
the present texts are equal by vk1 (content.version_key), or when the person said so: different texts never fold
without a click, so a server cannot take the place of the text of another crystal. The fold is read only by
amemo/versions/view.py. A family never writes version_pair: an own record meets a crystal only through
store.discover() or a click.

settle() runs after an exchange and after a publish, under one advisory lock: two exchanges side by side do not miss
each other. It looks only at the rows it is given (and their families), and finds records by new marks in one pass.
"""
from __future__ import annotations

import hashlib
import re
import uuid
from collections.abc import Iterable, Sequence
from datetime import datetime, timezone

import psycopg

from ..ids import uuid7
from . import store
from .errors import VersionError

MARK_PREFIX = b"amem.same/1\n"
MARKS_MAX = 8
MARK_FORM = re.compile(r"^[0-9a-f]{64}$")
LOCK = 7_463_001                                      # pg_advisory_xact_lock: one settle at a time
# the mark of the row alias in SQL: sha256("amem.same/1\n" + the 16 bytes of its shared id), hex
MARK_SQL = ("encode(sha256('\\x616d656d2e73616d652f310a'::bytea || decode(replace(coalesce({a}.origin, {a}.id)::text, "
            "'-', ''), 'hex')), 'hex')")
# the weight of a reason: the person's answer first, then a mark, then the shared id
RANK = {"person": 0, "rebuilt": 0, "same": 1, "id": 2}
CLICKED = ("person", "rebuilt")


def mark(common) -> str:
    """The mark of a record by its shared id: 64 hex characters. The id itself never travels in the field same: who
    does not hold the record learns nothing from the mark; who holds it recognises it."""
    return hashlib.sha256(MARK_PREFIX + uuid.UUID(str(common)).bytes).hexdigest()


def valid_marks(value, what: str = "same") -> list[str] | None:
    """The field same of a record as it came (a push unit or an exchange document): None, or 1 to 8 marks."""
    if value is None:
        return None
    if not isinstance(value, list) or not 1 <= len(value) <= MARKS_MAX \
            or not all(isinstance(m, str) and MARK_FORM.fullmatch(m) for m in value):
        raise VersionError(f"{what}: 1 to {MARKS_MAX} marks of 64 hex characters", code="bad_request", status=400)
    return list(dict.fromkeys(value))


def marks_for(conn: psycopg.Connection, atom: uuid.UUID, crystal: uuid.UUID) -> list[str]:
    """The marks a record takes when it is published to the cloud crystal crystal: the shared ids of the cloud rows
    it is a version of in other crystals (its pairs, not «Разные записи»), and its own id when it already lay in
    another cloud crystal (crystal_log); the nearest first, up to 8."""
    out: list[str] = []
    for (common,) in conn.execute(
            "SELECT coalesce(c.origin, c.id) FROM version_pair p JOIN atom c ON c.id = p.cloud "
            "WHERE p.mine = %s AND p.crystal <> %s AND p.different IS NULL ORDER BY p.created_at DESC, p.id",
            (atom, crystal)):
        out.append(mark(common))
    was = conn.execute(
        f"SELECT 1 FROM crystal_log l JOIN crystal cr ON cr.id IN (l.crystal, l.source) WHERE l.atom_id = %s "
        f"AND cr.id <> %s AND {store.CLOUD_CRYSTAL} LIMIT 1", (atom, crystal)).fetchone()
    if was:
        out.append(mark(atom))
    return list(dict.fromkeys(out))[:MARKS_MAX]


def _now() -> datetime:
    return datetime.now(timezone.utc)


# --- settle ---

_ROWS = (f"SELECT a.id, a.crystal, coalesce(a.origin, a.id), a.same, rt.added_at FROM atom a "
         f"JOIN crystal cr ON cr.id = a.crystal LEFT JOIN remote rt ON rt.crystal = a.crystal "
         f"WHERE {store.CLOUD_CRYSTAL} AND ")


def settle(conn: psycopg.Connection, atoms: Iterable[uuid.UUID] | None = None) -> int:
    """Bring the families of the given cloud rows up to date (None: every cloud row — the first exchange after the
    update, once): new family rows by shared id and by mark, the refs of rows that came back, and which rows are
    folded now. Returns how many family rows changed their fold."""
    conn.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK,))
    given = None if atoms is None else list(dict.fromkeys(a for a in atoms if a is not None))
    if given is not None and not given:
        return 0
    # rows that came back (a copy received again) get their refs again: the family outlives the copy
    conn.execute("UPDATE atom_family f SET atom = a.id FROM atom a WHERE f.atom IS NULL AND a.crystal = f.crystal "
                 "AND coalesce(a.origin, a.id) = f.wire" + ("" if given is None else " AND a.id = ANY(%s::uuid[])"),
                 () if given is None else (given,))
    conn.execute("UPDATE atom_family f SET head = a.id FROM atom a WHERE f.head IS NULL AND a.crystal = f.head_crystal "
                 "AND coalesce(a.origin, a.id) = f.head_wire" + ("" if given is None else " AND a.id = ANY(%s::uuid[])"),
                 () if given is None else (given,))
    if given is None:
        rows = conn.execute(_ROWS + "coalesce(a.origin, a.id) IN (SELECT coalesce(b.origin, b.id) FROM atom b "
                            "JOIN crystal cb ON cb.id = b.crystal WHERE " + store.CLOUD_OF_B +
                            " GROUP BY 1 HAVING count(DISTINCT b.crystal) > 1) OR (" + store.CLOUD_CRYSTAL +
                            " AND a.same IS NOT NULL)").fetchall()
    else:
        rows = conn.execute(_ROWS + "(a.id = ANY(%(g)s::uuid[]) OR coalesce(a.origin, a.id) IN (SELECT "
                            "coalesce(b.origin, b.id) FROM atom b WHERE b.id = ANY(%(g)s::uuid[])))",
                            {"g": given}).fetchall()
        # rows that came earlier and name one of these by a mark (the crystal of the copy connected first)
        seen = {r[0] for r in rows}
        rows += [r for r in conn.execute(_ROWS + "a.same && %s::text[]", (sorted({mark(r[2]) for r in rows}),))
                 if r[0] not in seen]
    _by_id(conn, rows)
    _by_mark(conn, [r for r in rows if r[3]])
    members = {r[0] for r in rows}
    if given is not None:
        members |= set(given)
    return _fold(conn, members)


def settle_first(conn: psycopg.Connection) -> None:
    """Once after the update: the rows that arrived before it are settled by one pass (remote.added_at decides who
    came earlier); later exchanges settle only the rows they changed."""
    if conn.execute("SELECT 1 FROM meta WHERE key = 'family_settled'").fetchone() is None:
        settle(conn, None)
        conn.execute("INSERT INTO meta (key, value) VALUES ('family_settled', 'true'::jsonb) ON CONFLICT DO NOTHING")


def _order(conn, a: tuple, b: tuple) -> tuple[tuple, tuple]:
    """(later, earlier) of two rows: the crystal connected earlier came earlier (remote.added_at), then the smaller
    crystal id — only for rows that never met: a written family row keeps its order."""
    ka = (a[4] is None, a[4], str(a[1]))
    kb = (b[4] is None, b[4], str(b[1]))
    return (a, b) if ka > kb else (b, a)


def _met(conn, a: tuple, b: tuple) -> bool:
    return conn.execute(
        "SELECT 1 FROM atom_family WHERE (crystal, wire, head_crystal, head_wire) IN ((%s, %s, %s, %s), "
        "(%s, %s, %s, %s)) LIMIT 1", (a[1], a[2], b[1], b[2], b[1], b[2], a[1], a[2])).fetchone() is not None


def _write(conn, later: tuple, earlier: tuple, found: str) -> None:
    conn.execute(
        "INSERT INTO atom_family (id, crystal, wire, atom, head_crystal, head_wire, head, found) "
        "VALUES (%s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT (crystal, wire, head_crystal, head_wire) DO UPDATE "
        "SET found = EXCLUDED.found WHERE atom_family.found = 'id' AND EXCLUDED.found = 'same'",
        (uuid7(), later[1], later[2], later[0], earlier[1], earlier[2], earlier[0], found))


def _by_id(conn, rows: Sequence[tuple]) -> None:
    """Rows of different crystals with one shared id: one family row per two of them, the later under the earlier."""
    groups: dict[uuid.UUID, list[tuple]] = {}
    for r in rows:
        groups.setdefault(r[2], []).append(r)
    for group in groups.values():
        if len({r[1] for r in group}) < 2:
            continue
        for i, a in enumerate(group):
            for b in group[i + 1:]:
                if a[1] != b[1] and not _met(conn, a, b):
                    later, earlier = _order(conn, a, b)
                    _write(conn, later, earlier, "id")


def _by_mark(conn, rows: Sequence[tuple]) -> None:
    """Rows that name records of other crystals in same: the row U stands under the named record H. What a server
    says moves only its own row: a mark naming two records of one crystal, a record of its own crystal, or a record
    that itself names U (counter claims) changes nothing."""
    if not rows:
        return
    wanted = sorted({m for r in rows for m in r[3]})
    found: dict[str, list[tuple]] = {}
    for hid, hcrystal, hwire, hsame, hadded, hmark in conn.execute(
            f"SELECT a.id, a.crystal, coalesce(a.origin, a.id), a.same, rt.added_at, {MARK_SQL.format(a='a')} "
            f"FROM atom a JOIN crystal cr ON cr.id = a.crystal LEFT JOIN remote rt ON rt.crystal = a.crystal "
            f"WHERE {store.CLOUD_CRYSTAL} AND {MARK_SQL.format(a='a')} = ANY(%s::text[])", (wanted,)):
        found.setdefault(hmark, []).append((hid, hcrystal, hwire, hsame, hadded))
    for u in rows:
        own_mark = mark(u[2])
        named: dict[uuid.UUID, list[tuple]] = {}
        for m in u[3]:
            for h in found.get(m, []):
                if h[1] != u[1]:
                    named.setdefault(h[1], []).append(h)
        for crystal, heads in named.items():
            heads = list({h[0]: h for h in heads}.values())
            if len(heads) != 1:
                continue                        # two records of one crystal: nothing
            h = heads[0]
            if h[3] and own_mark in h[3]:
                continue                        # counter claims do not fold
            _write(conn, u, h, "same")


def _keys(conn, atoms: Sequence[uuid.UUID]) -> dict[uuid.UUID, tuple[str | None, bool]]:
    """atom → (the vk1 key of its present text, in use)."""
    sides = [store.Side(*r) for r in conn.execute(store.SIDES, {"atoms": list(atoms)})]
    keys = store.Keys(conn)
    keys.prepare(s.payload for s in sides if s.payload is not None)
    return {s.atom: (keys.of(s.revision, s.payload) if s.payload is not None else None,
                     s.status not in store.RETIRED) for s in sides}


def _fold(conn, members: set[uuid.UUID]) -> int:
    """Which family rows of the members are folded now: per row (crystal, wire) at most one, the person's answer
    first, then a mark, then the shared id, then the earliest; only with equal texts unless the person said so;
    never in a circle (two rows each under the other)."""
    if not members:
        return 0
    rows = conn.execute(
        "SELECT id, crystal, wire, atom, head_crystal, head_wire, head, found, folded_at, apart, created_at "
        "FROM atom_family WHERE atom = ANY(%(m)s::uuid[]) OR head = ANY(%(m)s::uuid[]) "
        "OR (crystal, wire) IN (SELECT crystal, wire FROM atom_family WHERE head = ANY(%(m)s::uuid[]))",
        {"m": list(members)}).fetchall()
    # the whole connected family: a slot or a circle is seen only with every row that shares a tail or a head
    while rows:
        nodes = {(r[1], r[2]) for r in rows} | {(r[4], r[5]) for r in rows}
        cs, ws = [n[0] for n in nodes], [n[1] for n in nodes]
        more = conn.execute(
            "SELECT id, crystal, wire, atom, head_crystal, head_wire, head, found, folded_at, apart, created_at "
            "FROM atom_family WHERE id <> ALL(%(ids)s::uuid[]) AND ((crystal, wire) IN (SELECT * FROM "
            "unnest(%(c)s::uuid[], %(w)s::uuid[])) OR (head_crystal, head_wire) IN (SELECT * FROM "
            "unnest(%(c)s::uuid[], %(w)s::uuid[])))", {"ids": [r[0] for r in rows], "c": cs, "w": ws}).fetchall()
        if not more:
            break
        rows = rows + more
    if not rows:
        return 0
    keys = _keys(conn, list({x for r in rows for x in (r[3], r[6]) if x is not None}))
    by_row: dict[tuple, list[tuple]] = {}
    for r in rows:
        by_row.setdefault((r[1], r[2]), []).append(r)
    under: dict[tuple, tuple] = {}              # (crystal, wire) → (head_crystal, head_wire)
    chosen: set[uuid.UUID] = set()

    def root(node: tuple) -> tuple:
        seen = set()
        while node in under and node not in seen:
            seen.add(node)
            node = under[node]
        return node

    # rows that are nobody's tail come first: the head is settled before its tails
    order = sorted(by_row, key=lambda k: (min(RANK[r[7]] for r in by_row[k]), min(r[10] for r in by_row[k])))
    for node in order:
        for r in sorted(by_row[node], key=lambda r: (RANK[r[7]], r[10], str(r[0]))):
            if r[9] is not None or r[3] is None or r[6] is None:
                continue
            ka, kh = keys.get(r[3]), keys.get(r[6])
            if ka is None or kh is None:
                continue
            if r[7] not in CLICKED and (ka[0] is None or ka[0] != kh[0]):
                continue
            head = (r[4], r[5])
            if root(head) == node:
                continue                         # a circle
            slot = any(under.get(k) == head and k[0] == node[0] for k in under)
            if slot:
                continue                         # under one record, one row of a crystal
            under[node] = head
            chosen.add(r[0])
            break
    changed = 0
    unfold = [r[0] for r in rows if r[8] is not None and r[0] not in chosen]
    fold = [r[0] for r in rows if r[8] is None and r[0] in chosen]
    if unfold:
        changed += conn.execute("UPDATE atom_family SET folded_at = NULL WHERE id = ANY(%s::uuid[])",
                                (unfold,)).rowcount
    if fold:
        changed += conn.execute("UPDATE atom_family SET folded_at = now() WHERE id = ANY(%s::uuid[])",
                                (fold,)).rowcount
    return changed


# --- the person's answers ---

def _cloud_row(conn, ref) -> tuple:
    try:
        rid = uuid.UUID(str(ref).removeprefix("atm:"))
    except ValueError:
        raise VersionError(f"{ref!r}: atm:<UUID> is required", code="bad_request", status=400) from None
    row = conn.execute(
        f"SELECT a.id, a.crystal, coalesce(a.origin, a.id), a.same, NULL::timestamptz, {store.CLOUD_CRYSTAL} "
        f"FROM atom a JOIN crystal cr ON cr.id = a.crystal WHERE a.id = %s", (rid,)).fetchone()
    if row is None:
        raise VersionError(f"no record {rid}", code="not_found", status=404)
    return row


def _two(conn, ref, other) -> tuple[tuple, tuple]:
    a, b = _cloud_row(conn, ref), _cloud_row(conn, other)
    if not a[5] or not b[5]:
        raise VersionError("both records must be rows of cloud crystals", code="not_cloud")
    if a[1] == b[1]:
        raise VersionError("both records are in one crystal: they are two records", code="same_crystal")
    return a[:5], b[:5]


def one(conn: psycopg.Connection, ref, other) -> dict:
    """«Одна запись»: the other row stands under the row where the person clicked (found = 'person'); edits do not
    unfold it. Any earlier answer between the two is replaced."""
    conn.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK,))
    head, tail = _two(conn, ref, other)
    conn.execute("DELETE FROM atom_family WHERE crystal = %s AND wire = %s AND head_crystal = %s AND head_wire = %s",
                 (head[1], head[2], tail[1], tail[2]))
    conn.execute("UPDATE atom_family SET folded_at = NULL WHERE crystal = %s AND wire = %s AND folded_at IS NOT NULL",
                 (tail[1], tail[2]))
    conn.execute("UPDATE atom_family SET folded_at = NULL WHERE head_crystal = %s AND head_wire = %s AND crystal = %s "
                 "AND folded_at IS NOT NULL", (head[1], head[2], tail[1]))
    conn.execute(
        "INSERT INTO atom_family (id, crystal, wire, atom, head_crystal, head_wire, head, found, folded_at) "
        "VALUES (%s, %s, %s, %s, %s, %s, %s, 'person', now()) ON CONFLICT (crystal, wire, head_crystal, head_wire) "
        "DO UPDATE SET found = 'person', apart = NULL, folded_at = now(), atom = EXCLUDED.atom, head = EXCLUDED.head",
        (uuid7(), tail[1], tail[2], tail[0], head[1], head[2], head[0]))
    return {"record": f"atm:{head[0]}", "with": f"atm:{tail[0]}", "answer": "one"}


def different(conn: psycopg.Connection, ref, other) -> dict:
    """«Разные записи» between two cloud rows: not folded and not offered until undone; remembered after a
    disconnect and a backup (atom_family outlives the copy and goes into the backup)."""
    conn.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK,))
    a, b = _two(conn, ref, other)
    n = conn.execute(
        "UPDATE atom_family SET apart = now(), folded_at = NULL WHERE (crystal, wire, head_crystal, head_wire) IN "
        "((%s, %s, %s, %s), (%s, %s, %s, %s))", (a[1], a[2], b[1], b[2], b[1], b[2], a[1], a[2])).rowcount
    if not n:
        conn.execute(
            "INSERT INTO atom_family (id, crystal, wire, atom, head_crystal, head_wire, head, found, apart) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s, 'person', now())",
            (uuid7(), b[1], b[2], b[0], a[1], a[2], a[0]))
    _fold(conn, {a[0], b[0]})
    return {"record": f"atm:{a[0]}", "with": f"atm:{b[0]}", "answer": "different"}


def undo_different(conn: psycopg.Connection, ref, other) -> dict:
    """Undo «Разные записи»: the rows fold again by proof, as before the answer."""
    conn.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK,))
    a, b = _two(conn, ref, other)
    conn.execute("UPDATE atom_family SET apart = NULL WHERE (crystal, wire, head_crystal, head_wire) IN "
                 "((%s, %s, %s, %s), (%s, %s, %s, %s))", (a[1], a[2], b[1], b[2], b[1], b[2], a[1], a[2]))
    _fold(conn, {a[0], b[0]})
    return {"record": f"atm:{a[0]}", "with": f"atm:{b[0]}", "answer": "undone"}


# --- what the screens read ---

def members(conn: psycopg.Connection, record: uuid.UUID) -> list[dict]:
    """The other rows of the family of a record (both directions, the answers «Разные записи» included), for the
    panel «Версии»: crystal, record, whether the present texts are equal, folded, apart, how found."""
    rows = conn.execute(
        "SELECT CASE WHEN f.atom = %(r)s THEN f.head ELSE f.atom END, "
        "CASE WHEN f.atom = %(r)s THEN f.head_crystal ELSE f.crystal END, f.found, f.folded_at IS NOT NULL, "
        "f.apart IS NOT NULL FROM atom_family f WHERE (f.atom = %(r)s AND f.head IS NOT NULL) "
        "OR (f.head = %(r)s AND f.atom IS NOT NULL) ORDER BY f.created_at, f.id", {"r": record}).fetchall()
    if not rows:
        return []
    keys = _keys(conn, [record] + [r[0] for r in rows])
    mine = keys.get(record, (None, True))[0]
    names = store.cloud_crystals(conn)
    out, seen = [], set()
    for other, crystal, found, folded, apart in rows:
        if other in seen:
            continue
        seen.add(other)
        out.append({"record": f"atm:{other}", "crystal": str(crystal), "crystal_name": names.get(crystal),
                    "same": mine is not None and keys.get(other, (None,))[0] == mine, "folded": folded,
                    "apart": apart, "found": found})
    return out


def heads(conn: psycopg.Connection, ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, uuid.UUID]:
    """Of the given rows, those folded under another row: atom → head (the call filters what it may read); a live
    row is never folded under a retired one."""
    ids = list(dict.fromkeys(i for i in ids if i is not None))
    if not ids:
        return {}
    retired = list(store.RETIRED)
    return {a: h for a, h in conn.execute(
        "SELECT f.atom, f.head FROM atom_family f JOIN atom a ON a.id = f.atom JOIN atom h ON h.id = f.head "
        "WHERE f.atom = ANY(%s::uuid[]) AND f.folded_at IS NOT NULL AND f.apart IS NULL "
        "AND (h.status <> ALL(%s::text[]) OR a.status = ANY(%s::text[]))", (ids, retired, retired))}


def holding(conn: psycopg.Connection, record: uuid.UUID) -> list[uuid.UUID]:
    """The cloud crystals that already hold a version of this record: its own crystal when it is a cloud row, the
    crystals of its pairs (own version and cloud rows, not «Разные записи»), of its family rows (not apart) and every
    cloud crystal with a row of one of their shared ids. «Опубликовать» offers only the other crystals (net-2)."""
    ids = {record}
    ids |= {r[0] for r in conn.execute(
        "SELECT mine FROM version_pair WHERE cloud = %s AND different IS NULL", (record,))}
    ids |= {r[0] for r in conn.execute(
        "SELECT cloud FROM version_pair WHERE mine = ANY(%s) AND cloud IS NOT NULL AND different IS NULL",
        (sorted(ids),))}
    for i in sorted(ids):
        ids |= {uuid.UUID(m["record"][4:]) for m in members(conn, i) if not m["apart"]}
    commons = [r[0] for r in conn.execute("SELECT DISTINCT coalesce(origin, id) FROM atom WHERE id = ANY(%s)",
                                          (sorted(ids),))]
    return [r[0] for r in conn.execute(
        f"SELECT cr.id FROM crystal cr WHERE {store.CLOUD_CRYSTAL} AND cr.retired_at IS NULL AND (EXISTS (SELECT 1 "
        "FROM atom a WHERE a.crystal = cr.id AND a.id = ANY(%(ids)s)) OR EXISTS (SELECT 1 FROM atom a WHERE "
        "a.crystal = cr.id AND coalesce(a.origin, a.id) = ANY(%(c)s))) ORDER BY cr.id",
        {"ids": sorted(ids), "c": commons})]


def other_cloud(homes: Iterable[tuple[uuid.UUID, uuid.UUID, bool]], crystal) -> list[uuid.UUID]:
    """Of (record, its crystal, whether that crystal is a cloud one), the records that lie in a cloud crystal other
    than crystal: publishing never moves them out of it, only an own version of them goes (net-2)."""
    return sorted((a for a, home, cloud in homes if cloud and home != crystal), key=str)


def other_cloud_of(conn: psycopg.Connection, atoms: Iterable[uuid.UUID], crystal) -> list[uuid.UUID]:
    rows = conn.execute(f"SELECT a.id, a.crystal, {store.CLOUD_CRYSTAL} FROM atom a JOIN crystal cr "
                        "ON cr.id = a.crystal WHERE a.id = ANY(%s)", (sorted(set(atoms), key=str),)).fetchall()
    return other_cloud(rows, crystal)


ALSO_LIST = 200                                     # how many rows «Текст другой» names


def crystal_also(conn: psycopg.Connection, crystal: uuid.UUID) -> dict:
    """The lines of the summary of a cloud crystal (net-2): also — per other cloud crystal, how many live records of
    this one are in a family with a row there (not «Разные записи»): «Есть и в кристалле «X»: N»; also_differ — those
    whose present texts differ, «Текст другой: N», with up to ALSO_LIST of them for «Показать»."""
    rows = conn.execute(
        "SELECT CASE WHEN f.crystal = %(c)s THEN f.atom ELSE f.head END, "
        "CASE WHEN f.crystal = %(c)s THEN f.head_crystal ELSE f.crystal END, "
        "CASE WHEN f.crystal = %(c)s THEN f.head ELSE f.atom END FROM atom_family f "
        "WHERE f.apart IS NULL AND f.atom IS NOT NULL AND f.head IS NOT NULL "
        "AND (f.crystal = %(c)s OR f.head_crystal = %(c)s)", {"c": crystal}).fetchall()
    if not rows:
        return {"also": [], "also_differ": {"count": 0, "records": []}}
    keys = _keys(conn, sorted({a for r in rows for a in (r[0], r[2])}, key=str))
    names = store.cloud_crystals(conn)
    per: dict[uuid.UUID, set] = {}
    differ: set[uuid.UUID] = set()
    for mine, other_crystal, other in rows:
        key, live = keys.get(mine, (None, False))
        if not live or other_crystal not in names:
            continue
        per.setdefault(other_crystal, set()).add(mine)
        if key is None or keys.get(other, (None,))[0] != key:
            differ.add(mine)
    shown = sorted(differ, key=str)[:ALSO_LIST]
    labels = {a: p for a, p in conn.execute(
        "SELECT atom_id, payload->'label' FROM atom_current WHERE atom_id = ANY(%s)", (shown,)).fetchall()}
    return {"also": [{"crystal": {"id": str(c), "name": names[c]}, "count": len(per[c])}
                     for c in sorted(per, key=lambda c: (names[c] or "", str(c)))],
            "also_differ": {"count": len(differ),
                            "records": [{"ref": f"atm:{a}", "label": labels.get(a)} for a in shown]}}
