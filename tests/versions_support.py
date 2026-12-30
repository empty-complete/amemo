"""Versions of one record in tests (plan part 3; part 6 uses it too): a cloud crystal and its rows built directly in
the database, as part 2's exchange leaves them — the cloud row is a separate row in its crystal, origin holds the
server id when that id is taken here (wire id = coalesce(origin, id)).

No server is needed: a crystal counts as cloud by its mirror (0059), and its rows are written with records.commit
under the server's agent, so the sync guards (which need a remote row) do not apply."""
from __future__ import annotations

import uuid

import psycopg
from psycopg.types.json import Jsonb

from amemo import crystals, records
from amemo.versions import store

SERVER = "model:server"           # the author of a cloud revision in these tests (a member's edit on the server)
OTHER = "person:bob"              # another member


def cloud_crystal(conn: psycopg.Connection, name: str = "lab", *, agent: str = "person:ann") -> uuid.UUID:
    """A cloud crystal (a copy of a server crystal): crystal.mirror says which one."""
    made = crystals.create(conn, name, agent=agent)
    cid = uuid.UUID(made["id"])
    conn.execute("UPDATE crystal SET mirror = %s WHERE id = %s",
                 (Jsonb({"url": "https://team.example", "base": str(uuid.uuid4()), "name": name}), cid))
    return cid


def personal_crystal(conn: psycopg.Connection) -> uuid.UUID:
    return crystals.main_id(conn)


def write(conn: psycopg.Connection, body: dict, *, crystal=None, agent: str = "person:ann", status=None,
          record_id: uuid.UUID | None = None, parents=None) -> uuid.UUID:
    """A record (or a new revision of record_id) with this body."""
    item = records.Item("atom", body, record_id, status=status, parents=tuple(parents) if parents else None)
    done = records.commit(conn, [item], agent=agent, crystal=crystal)
    return done.revisions[0].record_id


def head(conn: psycopg.Connection, record_id) -> tuple[uuid.UUID, int, dict, str]:
    """(revision id, n, payload, status) of the current revision."""
    return conn.execute("SELECT c.id, c.n, c.payload, a.status FROM atom_current c JOIN atom a ON a.id = c.atom_id "
                        "WHERE c.atom_id = %s", (record_id,)).fetchone()


def twin(conn: psycopg.Connection, mine: uuid.UUID, crystal: uuid.UUID, body: dict | None = None, *,
         status: str | None = None, agent: str = SERVER, found: str = "id", pair: bool = True) -> uuid.UUID:
    """The cloud row of my record: a separate row in the cloud crystal whose origin is my record's id (the server
    keeps the id, here it is taken), with the body of my current revision or body; the revision carries
    origin = my revision id when the text is the same, as the exchange leaves a published record. Paired at once
    unless pair is False (then store.discover finds it by id)."""
    rev, _, payload, my_status = head(conn, mine)
    cloud = write(conn, dict(body if body is not None else payload), crystal=crystal, agent=agent,
                  status=status or my_status)
    conn.execute("UPDATE atom SET origin = %s WHERE id = %s", (mine, cloud))
    if body is None:
        # the same text: the server revision is my revision (its wire id)
        conn.execute("ALTER TABLE atom_revision DISABLE TRIGGER atom_revision_immutable")
        try:
            conn.execute("UPDATE atom_revision SET origin = %s WHERE atom_id = %s", (rev, cloud))
        finally:
            conn.execute("ALTER TABLE atom_revision ENABLE TRIGGER atom_revision_immutable")
    if pair:
        store.make_pair(conn, mine, crystal, mine, cloud, found)
    return cloud


def cloud_edit(conn: psycopg.Connection, cloud: uuid.UUID, change: dict, *, agent: str = OTHER,
               status: str | None = None) -> uuid.UUID:
    """Another member's edit of the cloud row (as the exchange applies it): a new revision with change merged in."""
    _, _, payload, _ = head(conn, cloud)
    write(conn, {**payload, **change}, record_id=cloud, agent=agent, status=status)
    return head(conn, cloud)[0]


def my_edit(conn: psycopg.Connection, mine: uuid.UUID, change: dict, *, agent: str = "person:ann") -> uuid.UUID:
    _, _, payload, _ = head(conn, mine)
    write(conn, {**payload, **change}, record_id=mine, agent=agent)
    return head(conn, mine)[0]


def snapshot(conn: psycopg.Connection, record_id) -> list[tuple]:
    """Every revision of a record and its status and folder, byte for byte: no own text changes without a click."""
    revisions = conn.execute("SELECT id, n, payload::text, content_hash, review_state FROM atom_revision "
                             "WHERE atom_id = %s ORDER BY n", (record_id,)).fetchall()
    row = conn.execute("SELECT status, folder, crystal FROM atom WHERE id = %s", (record_id,)).fetchone()
    return [*revisions, row]


def many(conn: psycopg.Connection, bodies: list[dict], *, crystal=None, agent: str = "person:ann",
         chunk: int = 500, status=None, check_report=None) -> list[uuid.UUID]:
    """Many records in few changesets (records.commit takes a list): for the counts of a crystal of 20 000."""
    out: list[uuid.UUID] = []
    for start in range(0, len(bodies), chunk):
        done = records.commit(conn, [records.Item("atom", b, status=status) for b in bodies[start:start + chunk]],
                              agent=agent, crystal=crystal, check_report=check_report)
        out += [r.record_id for r in done.revisions]
    return out


def edit_many(conn: psycopg.Connection, changes: dict, *, agent: str = OTHER, chunk: int = 500,
              check_report=None) -> None:
    """New revisions of many records: {record_id: whole new body}, in changesets of chunk."""
    items = list(changes.items())
    for start in range(0, len(items), chunk):
        records.commit(conn, [records.Item("atom", body, rid) for rid, body in items[start:start + chunk]],
                       agent=agent, check_report=check_report)


def twins(conn: psycopg.Connection, mine: list[uuid.UUID], crystal: uuid.UUID, *, agent: str = SERVER,
          chunk: int = 500, check_report=None) -> list[uuid.UUID]:
    """The cloud rows of many own records at once, with their texts, as an exchange leaves them (origin = my id);
    the pairs are found by store.discover, the real path."""
    bodies = [r[0] for r in conn.execute(
        "SELECT c.payload FROM unnest(%s::uuid[]) WITH ORDINALITY m(id, i) JOIN atom_current c ON c.atom_id = m.id "
        "ORDER BY m.i", (mine,))]
    clouds = many(conn, bodies, crystal=crystal, agent=agent, chunk=chunk, check_report=check_report)
    conn.execute("UPDATE atom a SET origin = m.mine FROM unnest(%s::uuid[], %s::uuid[]) m(mine, cloud) "
                 "WHERE a.id = m.cloud", (mine, clouds))
    return clouds
