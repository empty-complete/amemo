"""Ids at the edge of the exchange (plan 2026-12-23-amemo-record-versions, decisions 1 and 2).

A row of a cloud crystal keeps the server's id when that id is free here; otherwise it gets a local uuid7 and the
server's id goes to `origin` (`sync_object.wire` for files). The wire id of a row is coalesce(origin, id). Inside the
program every id is local; the exchange speaks wire ids only. This module is the one place that translates:
records, revisions, links, review items and files, also inside bodies (`atm:`, `ent:` and `obj:` in any string,
which covers canon.REF_FIELDS, attachments and references in text).

Every lookup is limited to the connected crystal (and, for files, to the connection): a wire id never resolves to a
row of another crystal, so a document of the server can never land on a personal row. Most rows have origin NULL:
then local and wire ids are the same and nothing changes.
"""
from __future__ import annotations

import re
import uuid

from . import canon
from .ids import uuid7

_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
_REF = re.compile(r"\b(atm|ent|obj):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b")


def _id(value) -> uuid.UUID | None:
    if value is None:
        return None
    if isinstance(value, uuid.UUID):
        return value
    try:
        return uuid.UUID(str(value).split(":", 1)[-1])
    except (ValueError, TypeError, AttributeError):
        return None


def held(conn, crystal, records, *, outside: bool = False) -> dict[uuid.UUID, uuid.UUID]:
    """The one answer to «is the other end already there» (review 2: exchange-1, -3, life-2, -4, privacy-1, -2).

    For each local record id: the wire id under which the crystal holds it — the row's own wire id when the row is in
    the crystal, else the wire id of the row of the crystal with the same wire id (coalesce(origin, id)): the
    record's version is already there, so the record counts as published and a reference to it leaves with that wire
    id; an own record paired with a cloud row of another id (version_pair) is held under that row's wire id. Records the crystal does not hold are left out. outside — only records of other crystals (twins). The
    preview (outgoing.links_of, outgoing.refusals), publish, publish_preview, _unit_body and queue_units all ask
    here."""
    ids = sorted({i for i in (_id(r) for r in records) if i is not None})
    if not ids:
        return {}
    # a pair of an own record with a cloud row of another id («Вести свою версию», a copy, an import, equal texts,
    # «Считать одной записью»; version_pair, not marked different) holds the record too (fixes-server-5)
    # the named records are read first (MATERIALIZED): while a new crystal has no statistics yet, one join of the two
    # sides read the whole table once for each record of the crystal
    return dict(conn.execute(
        "WITH named AS MATERIALIZED (SELECT id, crystal, coalesce(origin, id) AS wire FROM atom "
        "WHERE id = ANY(%(ids)s)) "
        "SELECT p.mine, coalesce(c.origin, c.id) FROM version_pair p JOIN atom c ON c.id = p.cloud "
        "AND c.crystal = %(c)s WHERE p.crystal = %(c)s AND p.different IS NULL AND p.mine = ANY(%(ids)s) "
        "UNION ALL SELECT a.id, a.wire FROM named a JOIN atom t ON t.crystal = %(c)s "
        "AND coalesce(t.origin, t.id) = a.wire"
        + (" WHERE a.crystal <> %(c)s" if outside else ""), {"c": crystal, "ids": ids}).fetchall())


def records_as_sent(conn, crystal, payload):
    """people-4: a stored body with its record references (atm:, ent:) as they travel: coalesce(origin, id) of the
    atoms of this crystal, as Ids.same_body does. obj: ids stay local (text_key finds a file's digest by them)."""
    def swap(prefix, local):
        if prefix == "obj":
            return local
        row = conn.execute("SELECT coalesce(origin, id) FROM atom WHERE id = %s AND crystal = %s",
                           (local, crystal)).fetchone()
        return row[0] if row else local
    return Ids(conn, None, crystal)._walk(payload, swap)


class Ids:
    """Translation for one connection (remote id, crystal). Caches both directions for the life of a batch."""

    def __init__(self, conn, remote_id, crystal):
        self.conn, self.remote_id, self.crystal = conn, remote_id, crystal
        self._records_in: dict[uuid.UUID, uuid.UUID | None] = {}
        self._records_out: dict[uuid.UUID, uuid.UUID] = {}
        self._objects_in: dict[uuid.UUID, uuid.UUID | None] = {}
        self._objects_out: dict[uuid.UUID, uuid.UUID] = {}

    def forget(self) -> None:
        """Drop the cached choices: a document whose savepoint was rolled back may have chosen a local id that never
        became a row (review exchange-13)."""
        self._records_in.clear()
        self._records_out.clear()
        self._objects_in.clear()
        self._objects_out.clear()

    # --- records ---

    def record(self, wire) -> uuid.UUID | None:
        """The local row of this crystal with wire id `wire`, or None."""
        wire = _id(wire)
        if wire is None:
            return None
        if wire not in self._records_in or self._records_in[wire] is None:
            row = self.conn.execute("SELECT id FROM atom WHERE crystal = %s AND coalesce(origin, id) = %s",
                                    (self.crystal, wire)).fetchone()
            self._records_in[wire] = row[0] if row else None
            if row:
                self._records_out[row[0]] = wire
        return self._records_in[wire]

    def new_record(self, wire, taken: bool | None = None) -> tuple[uuid.UUID, uuid.UUID | None]:
        """(local id, origin) for a record of this crystal that is not here yet: the server's id if it is free here,
        else a new uuid7 with origin = the server's id. taken — already known (sync._Page), else asked."""
        wire = _id(wire)
        if taken is None:
            taken = self.conn.execute("SELECT 1 FROM atom WHERE id = %s", (wire,)).fetchone() is not None
        local, origin = (uuid7(), wire) if taken else (wire, None)
        self._records_in[wire] = local
        self._records_out[local] = wire
        return local, origin

    def prime(self, records) -> None:
        """The wire ids of many rows with one statement: record_wire asks nothing more for them."""
        wanted = {i for i in (_id(r) for r in records) if i is not None} - set(self._records_out)
        if wanted:
            wires = held(self.conn, self.crystal, wanted)
            self._records_out.update({i: wires.get(i, i) for i in wanted})

    def record_wire(self, local) -> uuid.UUID:
        local = _id(local)
        if local not in self._records_out:
            # a row of another crystal whose version the crystal holds leaves with the wire id of that version
            self._records_out[local] = held(self.conn, self.crystal, [local]).get(local, local)
        return self._records_out[local]

    # --- revisions, links, review items: the same rule, inside the crystal ---

    def revision(self, record_local, wire) -> uuid.UUID | None:
        row = self.conn.execute("SELECT id FROM atom_revision WHERE atom_id = %s AND coalesce(origin, id) = %s",
                                (record_local, _id(wire))).fetchone()
        return row[0] if row else None

    def revision_any(self, wire) -> uuid.UUID | None:
        """A revision of any record of this crystal with this wire id (a review item names only the revision)."""
        row = self.conn.execute(
            "SELECT r.id FROM atom_revision r JOIN atom a ON a.id = r.atom_id WHERE a.crystal = %s "
            "AND coalesce(r.origin, r.id) = %s", (self.crystal, _id(wire))).fetchone()
        return row[0] if row else None

    def revision_wire(self, local) -> uuid.UUID:
        row = self.conn.execute("SELECT coalesce(origin, id) FROM atom_revision WHERE id = %s", (_id(local),)).fetchone()
        return row[0] if row else _id(local)

    def link(self, wire) -> uuid.UUID | None:
        row = self.conn.execute(
            "SELECT l.id FROM link l JOIN atom a ON a.id = l.src_atom WHERE a.crystal = %s "
            "AND coalesce(l.origin, l.id) = %s", (self.crystal, _id(wire))).fetchone()
        return row[0] if row else None

    def link_wire(self, local) -> uuid.UUID:
        row = self.conn.execute("SELECT coalesce(origin, id) FROM link WHERE id = %s", (_id(local),)).fetchone()
        return row[0] if row else _id(local)

    def review(self, wire) -> uuid.UUID | None:
        row = self.conn.execute(
            "SELECT i.id FROM review_item i JOIN atom a ON a.id = i.record_id WHERE a.crystal = %s "
            "AND coalesce(i.origin, i.id) = %s", (self.crystal, _id(wire))).fetchone()
        return row[0] if row else None

    def fresh(self, table: str, wire, taken: bool | None = None) -> tuple[uuid.UUID, uuid.UUID | None]:
        """(local id, origin) for a new row of table: the server's id if no row of the table has it, else uuid7.
        taken — already known (sync._Page), else asked."""
        assert table in ("atom_revision", "link", "review_item", "source", "status_log", "folder_log")
        wire = _id(wire)
        if taken is None:
            taken = self.conn.execute(f"SELECT 1 FROM {table} WHERE id = %s", (wire,)).fetchone() is not None
        return (uuid7(), wire) if taken else (wire, None)

    # --- files ---

    def object(self, wire) -> uuid.UUID | None:
        """The local object of this connection with wire id `wire`, or None."""
        wire = _id(wire)
        if wire is None:
            return None
        if self._objects_in.get(wire) is None:
            row = self.conn.execute("SELECT object_id FROM sync_object WHERE remote = %s "
                                    "AND coalesce(wire, object_id) = %s", (self.remote_id, wire)).fetchone()
            self._objects_in[wire] = row[0] if row else None
            if row:
                self._objects_out[row[0]] = wire
        return self._objects_in[wire]

    def new_object(self, wire) -> tuple[uuid.UUID, uuid.UUID | None]:
        """(local id, wire) for a server object that is not here: its own id if no object has it, else uuid7 (a
        personal object or another server's object keeps its id and is never changed by this server)."""
        wire = _id(wire)
        taken = self.conn.execute("SELECT 1 FROM object WHERE id = %s", (wire,)).fetchone() is not None
        local, mark = (uuid7(), wire) if taken else (wire, None)
        self._objects_in[wire] = local
        self._objects_out[local] = wire
        return local, mark

    def object_wire(self, local) -> uuid.UUID:
        local = _id(local)
        if local not in self._objects_out:
            row = self.conn.execute("SELECT coalesce(wire, object_id) FROM sync_object WHERE remote = %s "
                                    "AND object_id = %s", (self.remote_id, local)).fetchone()
            self._objects_out[local] = row[0] if row else local
        return self._objects_out[local]

    # --- bodies ---

    def _walk(self, value, swap):
        if isinstance(value, str):
            return _REF.sub(lambda m: f"{m.group(1)}:{swap(m.group(1), uuid.UUID(m.group(2)))}", value)
        if isinstance(value, list):
            return [self._walk(v, swap) for v in value]
        if isinstance(value, dict):
            return {k: self._walk(v, swap) for k, v in value.items()}
        return value

    def body_in(self, payload: dict) -> dict:
        """A body of the server with its references mapped to local rows of this crystal (unknown ones stay)."""
        def swap(prefix, wire):
            local = self.object(wire) if prefix == "obj" else self.record(wire)
            return local or wire
        return self._walk(payload, swap)

    def body_out(self, payload: dict) -> dict:
        """A local body with references to rows of this crystal mapped to their wire ids."""
        def swap(prefix, local):
            return self.object_wire(local) if prefix == "obj" else self.record_wire(local)
        return self._walk(payload, swap)

    def wire_hash(self, payload: dict, content_hash: str, origin_hash: str | None) -> str:
        """The hash the server knows for a local revision body."""
        if origin_hash:
            return origin_hash
        out = self.body_out(payload)
        return content_hash if out == payload else canon.content_hash(out)

    def same_body(self, payload: dict, content_hash: str, origin_hash: str | None, theirs: str) -> bool:
        """Is `theirs` (the server's content hash) the hash of this local revision (review exchange-r4-2)? First the
        stored hashes, before any translation: the own hash (nothing was translated) or the hash of what left or came
        (origin_hash). Only then the body translated by the rows of this crystal (atom.origin), never by pairs: a pair
        can be made after the revision was stored or sent, and the hash the server holds does not change with it."""
        if theirs in (content_hash, origin_hash):
            return True

        def swap(prefix, local):
            if prefix == "obj":
                return self.object_wire(local)
            row = self.conn.execute("SELECT coalesce(origin, id) FROM atom WHERE id = %s AND crystal = %s",
                                    (local, self.crystal)).fetchone()
            return row[0] if row else local
        out = self._walk(payload, swap)
        return out != payload and canon.content_hash(out) == theirs

    # --- forwarded actions ---

    def _map_ids(self, value, mapping: dict):
        """value with every id of mapping replaced, in strings and keys: ids are found by one UUID pattern and looked
        up, so the cost follows the size of the message, not of the crystal (fixes-storage-9)."""
        if not mapping:
            return value
        if isinstance(value, str):
            return _UUID.sub(lambda m: mapping.get(m.group(0), m.group(0)), value)
        if isinstance(value, list):
            return [self._map_ids(v, mapping) for v in value]
        if isinstance(value, dict):
            return {self._map_ids(k, mapping): self._map_ids(v, mapping) for k, v in value.items()}
        return value

    @staticmethod
    def _found(value, out: set[str]) -> set[str]:
        if isinstance(value, str):
            out.update(_UUID.findall(value))
        elif isinstance(value, list):
            for v in value:
                Ids._found(v, out)
        elif isinstance(value, dict):
            for k, v in value.items():
                Ids._found(k, out)
                Ids._found(v, out)
        return out

    def _pairs(self, ids: set[str], inward: bool) -> list[tuple[str, str]]:
        """(local, wire) of the rows of this crystal whose id differs from their wire id, only for the ids named in
        the message: by local id (outward) or by wire id (inward). One statement."""
        if not ids:
            return []
        col = "origin" if inward else "id"
        obj = "wire" if inward else "object_id"
        rows = self.conn.execute(
            f"SELECT a.id, a.origin FROM atom a WHERE a.crystal = %(c)s AND a.origin IS NOT NULL "
            f"AND a.{col} = ANY(%(ids)s::uuid[]) "
            f"UNION ALL SELECT r.id, r.origin FROM atom_revision r JOIN atom a ON a.id = r.atom_id "
            f"WHERE a.crystal = %(c)s AND r.origin IS NOT NULL AND r.{col} = ANY(%(ids)s::uuid[]) "
            f"UNION ALL SELECT l.id, l.origin FROM link l JOIN atom a ON a.id = l.src_atom "
            f"WHERE a.crystal = %(c)s AND l.origin IS NOT NULL AND l.{col} = ANY(%(ids)s::uuid[]) "
            f"UNION ALL SELECT i.id, i.origin FROM review_item i JOIN atom a ON a.id = i.record_id "
            f"WHERE a.crystal = %(c)s AND i.origin IS NOT NULL AND i.{col} = ANY(%(ids)s::uuid[]) "
            f"UNION ALL SELECT object_id, wire FROM sync_object WHERE remote = %(r)s AND wire IS NOT NULL "
            f"AND {obj} = ANY(%(ids)s::uuid[])",
            {"c": self.crystal, "r": self.remote_id, "ids": sorted(ids)}).fetchall()
        return [(str(a), str(b)) for a, b in rows]

    def outward(self, value):
        """Path, parameters or body of a forwarded action: local ids of this crystal → wire ids."""
        return self._map_ids(value, dict(self._pairs(self._found(value, set()), inward=False)))

    def inward(self, value):
        """The server's answer to a forwarded action: wire ids of this crystal → local ids."""
        return self._map_ids(value, {w: local for local, w in self._pairs(self._found(value, set()), inward=True)})
