"""Authorization of references embedded in maintenance inputs and durable queue entries."""
from __future__ import annotations

import psycopg
from psycopg.types.json import Jsonb

from .. import rights, visibility

# What the database answers to a write it does not take, by code: P0001 — the guard of a connected cloud crystal
# (0036, 0059) or of a crystal the agent only reads (0096), 23503 — a record, kind or relation that is no longer
# there (0051); and the same refusal of the rights before the database is asked. Any other error is a fault.
REFUSED = (psycopg.errors.RaiseException, psycopg.errors.ForeignKeyViolation, rights.CrystalReadOnly)
# Why an item of the pass was put aside for good: its record is in a connected cloud crystal, or the database did not
# take it for another reason. Such an item is not work done: no counter of the pass has it (counted_sql).
PUT_ASIDE = ("cloud_record", "not_written")


def references_sql(value: str) -> str:
    """Keep the entire input together when its text, structured fields or result names another object."""
    if visibility.current() is None:
        return "TRUE"
    uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
    return (f"(coalesce(amemo_catalyst_public(to_jsonb({value})), TRUE) AND NOT EXISTS (SELECT 1 FROM "
            f"regexp_matches({value}::text, '(atm|ent|obj):({uuid})', 'gi') refs(parts) "
            f"WHERE NOT CASE WHEN lower(parts[1])='obj' THEN {visibility.object_sql('parts[2]::uuid')} "
            f"ELSE {visibility.record_sql('parts[2]::uuid')} END))")


def permits_value(conn, value):
    if visibility.current() is None:
        return True
    return conn.execute(f"SELECT {references_sql('arg.value')} FROM (VALUES (%s::jsonb)) arg(value)",
                        (Jsonb(value),)).fetchone()[0]


def revision_sql(revision: str, atom: str | None = None) -> str:
    if visibility.current() is None:
        return "TRUE"
    target = f"AND pinned.atom_id={atom} " if atom is not None else ""
    return (f"EXISTS (SELECT 1 FROM atom_revision pinned WHERE pinned.id={revision} {target}"
            f"AND {visibility.revision_sql('pinned')} "
            f"AND {references_sql('pinned.payload')})")


def own_sql(alias: str) -> str:
    """The record is in no connected cloud crystal. A copy the person disconnected from keeps its row in remote
    (detached) and stays guarded (0059): it is not own again. alias — a row with the column crystal."""
    return f"NOT EXISTS (SELECT 1 FROM remote wr WHERE wr.crystal = {alias}.crystal)"


def writable_sql(alias: str) -> str:
    """The one place that says which records an agent may take as work and change: those of the own crystals the person
    lets it write (amemo/rights.py). A record it only reads is read, compared and linked to; one of a connected cloud
    crystal is changed only by the exchange."""
    return f"({own_sql(alias)} AND {rights.writable_sql(alias)})"


def writable_record_sql(record: str) -> str:
    """writable_sql for an SQL expression with the id of a record."""
    return f"NOT EXISTS (SELECT 1 FROM atom wa WHERE wa.id = {record} AND NOT {writable_sql('wa')})"


def writable(conn, atoms) -> frozenset:
    """Those of the atoms that this agent may change."""
    return frozenset(row[0] for row in conn.execute(
        f"SELECT a.id FROM atom a WHERE a.id = ANY(%s::uuid[]) AND {writable_sql('a')}",
        ([str(a) for a in atoms],)))


def refusal(conn, atoms) -> str:
    """The reason in the journal of an item with these atoms that the database refused (REFUSED)."""
    cloud = conn.execute(f"SELECT 1 FROM atom a WHERE a.id = ANY(%s::uuid[]) AND NOT {own_sql('a')} LIMIT 1",
                         ([str(a) for a in atoms],)).fetchone()
    return "cloud_record" if cloud else "not_written"


def counted_sql(reason: str) -> str:
    """The rows a counter of Catalyst's work takes: not those that were put aside. reason — the column with why."""
    codes = ", ".join(f"'{code}'" for code in PUT_ASIDE)
    return f"coalesce({reason}, '') NOT IN ({codes})"
