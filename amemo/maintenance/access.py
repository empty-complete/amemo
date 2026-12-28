"""Authorization of references embedded in maintenance inputs and durable queue entries."""
from __future__ import annotations

import psycopg
from psycopg.types.json import Jsonb

from .. import authorship, identity, rights, visibility

# What the database answers to a write it does not take, by code: P0001 — the guard of a connected cloud crystal
# (0036, 0059) or of a crystal the agent only reads (0096), 23503 — a record, kind or relation that is no longer
# there (0051); and the same refusal of the rights before the database is asked. Any other error is a fault.
REFUSED = (psycopg.errors.RaiseException, psycopg.errors.ForeignKeyViolation, rights.CrystalReadOnly)
# Why an item of the pass was put aside for good: Catalyst may not do this with a record of a cloud crystal, or the
# database or the server did not take it. Such an item is not work done: no counter of the pass has it (counted_sql).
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
    """The records of the own crystals this agent may change. What is merged, compared with its source or held for a
    check stays here; what he does in a cloud crystal has conditions of its own (work_sql, start_sql, text_sql)."""
    return f"({own_sql(alias)} AND {rights.writable_sql(alias)})"


def work_sql(alias: str) -> str:
    """The records Catalyst takes as work: every crystal the person lets him write, a cloud one too (amemo/rights.py).
    With no limit set nobody gave him a cloud crystal: only the own ones."""
    return own_sql(alias) if rights.writable() is None else rights.writable_sql(alias)


def start_sql(src: str, dst: str) -> str:
    """A link may start in the record src and end in dst. A link lies in the crystal it starts in: from an own record it
    goes anywhere, from one of a cloud crystal only to a record of the same crystal, whoever wrote the two."""
    return f"({work_sql(src)} AND ({own_sql(src)} OR {src}.crystal = {dst}.crystal))"


def starts(conn, a, b) -> frozenset:
    """Those of the two records in which a link between them may start (start_sql)."""
    return frozenset(row[0] for row in conn.execute(
        "SELECT s.id FROM atom s JOIN atom e ON e.id <> s.id WHERE s.id = ANY(%(ends)s::uuid[]) "
        f"AND e.id = ANY(%(ends)s::uuid[]) AND {start_sql('s', 'e')}", {"ends": [str(a), str(b)]}))


def text_sql(alias: str) -> str:
    """Catalyst may change the words, the title and the kind of the record: of a cloud crystal only what this person
    wrote (mine_sql), and only where the server knows such an edit of his (server_sql)."""
    return f"({work_sql(alias)} AND ({own_sql(alias)} OR {server_sql(alias)} AND {mine_sql(alias)}))"


def server_sql(alias: str) -> str:
    """The server of the crystal named what it can do for Catalyst of a member (sync_docs.FEATURES, catalyst) at the
    last exchange (sync.remember_features). One of 0.1.0a19 does not: there he only makes links."""
    return ("EXISTS (SELECT 1 FROM meta f WHERE f.key = 'versions_features:' || "
            f"{alias}.crystal::text AND f.value @> '[\"catalyst\"]')")


def mine_sql(alias: str) -> str:
    """This member, by hand or through their programs, began the record of a cloud crystal and wrote the text it has
    now: a text another member has worked on is not theirs alone any more."""
    def written(order: str, words: str = "") -> str:
        return (f"coalesce((SELECT starts_with(mc.agent, '{identity.SERVICE_PREFIX}') OR mc.person = mr.member "
                "OR EXISTS (SELECT 1 FROM person_was pw WHERE pw.uid = mc.person) FROM atom_revision m "
                "JOIN changeset mc ON mc.id = m.changeset_id "
                f"JOIN remote mr ON mr.crystal = {alias}.crystal WHERE m.atom_id = {alias}.id "
                f"AND m.review_state IN ('none', 'accepted'){words} ORDER BY m.n {order} LIMIT 1), false)")
    return f"({written('ASC')} AND {written('DESC', ' AND NOT ' + authorship.neutral_sql('mc', 'm.n'))})"


def text_record_sql(record: str) -> str:
    """text_sql for an SQL expression with the id of a record."""
    return f"NOT EXISTS (SELECT 1 FROM atom ta WHERE ta.id = {record} AND NOT {text_sql('ta')})"


def work_record_sql(record: str) -> str:
    """work_sql for an SQL expression with the id of a record."""
    return f"NOT EXISTS (SELECT 1 FROM atom ka WHERE ka.id = {record} AND NOT {work_sql('ka')})"


def writable_record_sql(record: str) -> str:
    """writable_sql for an SQL expression with the id of a record."""
    return f"NOT EXISTS (SELECT 1 FROM atom wa WHERE wa.id = {record} AND NOT {writable_sql('wa')})"


def writable(conn, atoms) -> frozenset:
    """Those of the atoms this agent may change here (writable_sql)."""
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
