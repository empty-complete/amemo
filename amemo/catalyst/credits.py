"""Read one revision's text credit independently of its operation and review actors."""
from __future__ import annotations

import re
from uuid import UUID

from psycopg.types.json import Jsonb

from .. import authorship

# A missing row is a legacy revision. An explicit row with a NULL writer is positive
# knowledge that the writer is unknown (in particular, never fall back to an importer).
_JOINS = (" JOIN changeset cc ON cc.id = cr.changeset_id"
          " LEFT JOIN activity ca ON ca.id = cc.activity"
          " LEFT JOIN catalyst_credit cw ON cw.revision = cr.id")


def _legacy(field):
    first = (authorship.origin_sql if field == "agent" else authorship.origin_person_sql)("atom", "cr.atom_id")
    imported = authorship._legacy_import("atom", cs="cc", revision="cr")
    return (f"CASE WHEN cr.n = 1 THEN {first} WHEN ca.kind = 'migration' "
            f"OR cc.check_report->>'format' = '{authorship.IMPORT_REPORT}' OR {imported} "
            f"THEN NULL ELSE cc.{field} END")


def writer_sql(record, *, revision=False):
    table, key = ("atom_revision", "id") if revision else ("atom_current", "atom_id")
    return (f"(SELECT CASE WHEN cw.revision IS NOT NULL THEN cw.writer ELSE {_legacy('agent')} END "
            f"FROM {table} cr{_JOINS} WHERE cr.{key} = {record})")


def current_writer(conn, ref):
    return conn.execute(f"SELECT {writer_sql('%s')}", (UUID(ref.split(":", 1)[1]),)).fetchone()[0]


def _read(conn, ids, current):
    if not ids:
        return {}
    table, key = ("atom_current", "atom_id") if current else ("atom_revision", "id")
    rows = conn.execute(
        f"SELECT cr.{key}, CASE WHEN cw.revision IS NOT NULL THEN cw.writer ELSE {_legacy('agent')} END, "
        "CASE WHEN cw.revision IS NOT NULL THEN cw.person WHEN cp.uid IS NOT NULL THEN "
        "jsonb_build_object('uid', cp.uid, 'name', cp.name) END, cw.role, cw.observed_model, cw.effort, "
        f"cw.restored_from FROM {table} cr{_JOINS} LEFT JOIN person cp ON cw.revision IS NULL "
        f"AND cp.uid = {_legacy('person')} WHERE cr.{key} = ANY(%s::uuid[])", (list(ids),))
    return {str(key): {"writer": writer, "person": person if writer and writer.startswith("person:") else None, "role": role, "observed_model": model,
                       "effort": effort, "restored_from": str(source) if source else None}
            for key, writer, person, role, model, effort, source in rows}


def revisions(conn, ids):
    return _read(conn, ids, False)


def current(conn, refs):
    wanted = authorship._wanted(refs)
    signatures = _read(conn, wanted, True)
    return {ref: signatures.get(key, {"writer": None}) for key, refs in wanted.items() for ref in refs}


def validate(credit):
    """Check the closed transfer format before accepting a bundle or server revision."""
    if not isinstance(credit, dict) or "writer" not in credit or set(credit) - {
            "writer", "person", "role", "observed_model", "effort", "restored_from"}:
        raise ValueError("invalid revision credit")
    for key, pattern in (("writer", r"(person|model):[a-z0-9_.-]+"), ("role", r"[a-z][a-z_-]{0,63}"),
                         ("observed_model", r"[\w.\[\]-]{1,200}"), ("effort", r"[a-z]{2,16}")):
        value = credit.get(key)
        if value is not None and (not isinstance(value, str) or not re.fullmatch(pattern, value)):
            raise ValueError(f"invalid revision credit field {key}")
    writer = credit["writer"] or ""
    if not writer.startswith("model:") and any(credit.get(k) is not None for k in ("role", "observed_model", "effort")):
        raise ValueError("execution metadata requires an agent writer")
    person = credit.get("person")
    if person is not None:
        if not writer.startswith("person:") or not isinstance(person, dict) or set(person) != {"uid", "name"} or not (
                person["name"] is None or isinstance(person["name"], str)):
            raise ValueError("invalid revision credit person")
        UUID(str(person["uid"]))
    if credit.get("restored_from") is not None:
        UUID(str(credit["restored_from"]))


def save(conn, revision, credit, *, run_id=None):
    """Internal use only, in the transaction creating the revision or applying authoritative sync."""
    conn.execute("INSERT INTO catalyst_credit (revision, writer, person, role, observed_model, effort, "
                 "restored_from, run_id) VALUES (%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT (revision) DO UPDATE SET "
                 "(writer,person,role,observed_model,effort,restored_from,run_id) = "
                 "(excluded.writer,excluded.person,excluded.role,excluded.observed_model,excluded.effort,"
                 "excluded.restored_from,excluded.run_id)",
                 (revision, credit.get("writer"), Jsonb(credit["person"]) if credit.get("person") else None,
                  credit.get("role"), credit.get("observed_model"), credit.get("effort"),
                  credit.get("restored_from"), run_id))


def from_run(conn, revision, run_id):
    """Bind the service-issued run to its output, even when evidence arrives after the write."""
    row = conn.execute("SELECT CASE WHEN model_source = 'observed' THEN observed_model END, execution_effort "
                       "FROM maintenance_run WHERE id = %s FOR SHARE", (run_id,)).fetchone()
    if row:
        model, effort = row
    else:
        sealed = conn.execute("SELECT model FROM link_run WHERE run_id = %s AND model_source = 'observed'",
                              (run_id,)).fetchone()
        model, effort, run_id = sealed[0] if sealed else None, None, None
    save(conn, revision, {"writer": authorship.KEEPER_AGENT, "role": "catalyst",
                          "observed_model": model.rsplit("/", 1)[-1] if model else None, "effort": effort}, run_id=run_id)


def keep_text(conn, written, source_number):
    """Metadata-only edits keep the credit of the unchanged text."""
    if written.created:
        source = conn.execute("SELECT id FROM atom_revision WHERE atom_id = %s AND n = %s",
                              (written.record_id, source_number)).fetchone()[0]
        copy(conn, written.revision_id, source)


def copy(conn, revision, source, *, restored=False):
    run = conn.execute("SELECT run_id FROM catalyst_credit WHERE revision = %s", (source,)).fetchone()
    if run and run[0]:
        conn.execute("SELECT id FROM maintenance_run WHERE id = %s FOR SHARE", (run[0],))
    credit = revisions(conn, [source])[str(source)]
    save(conn, revision, {**credit, "restored_from": source if restored else None}, run_id=run[0] if run else None)
