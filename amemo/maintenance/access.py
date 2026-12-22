"""Authorization of references embedded in maintenance inputs and durable queue entries."""
from __future__ import annotations

from psycopg.types.json import Jsonb

from .. import visibility


def references_sql(value: str, *, whole: bool = False) -> str:
    """Keep the entire input together when its text, structured fields or result names another object. whole —
    the set form of the visibility checks, for scans and counts (visibility.sql)."""
    if visibility.current() is None:
        return "TRUE"
    uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
    return (f"(coalesce(amemo_catalyst_public(to_jsonb({value})), TRUE) AND NOT EXISTS (SELECT 1 FROM "
            f"regexp_matches({value}::text, '(atm|ent|obj):({uuid})', 'gi') refs(parts) "
            f"WHERE NOT CASE WHEN lower(parts[1])='obj' THEN {visibility.object_sql('parts[2]::uuid', whole=whole)} "
            f"ELSE {visibility.record_sql('parts[2]::uuid', whole=whole)} END))")


def permits_value(conn, value):
    if visibility.current() is None:
        return True
    return conn.execute(f"SELECT {references_sql('arg.value')} FROM (VALUES (%s::jsonb)) arg(value)",
                        (Jsonb(value),)).fetchone()[0]


def revision_sql(revision: str, atom: str | None = None, *, whole: bool = False) -> str:
    if visibility.current() is None:
        return "TRUE"
    target = f"AND pinned.atom_id={atom} " if atom is not None else ""
    return (f"EXISTS (SELECT 1 FROM atom_revision pinned WHERE pinned.id={revision} {target}"
            f"AND {visibility.revision_sql('pinned', whole=whole)} "
            f"AND {references_sql('pinned.payload', whole=whole)})")
