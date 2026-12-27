"""Read one revision's text credit independently of its operation and review actors."""
from __future__ import annotations

import re
from uuid import UUID

from psycopg.types.json import Jsonb

from .. import authorship, verbatim
from ..maintenance.attest import ModelEvidence

# A missing row is a legacy revision. An explicit row with a NULL writer is positive
# knowledge that the writer is unknown (in particular, never fall back to an importer).
# A service revision (authorship.service_sql) has no writer of its own, and a tag rename over it kept «unknown»: the
# writer of both is read from the text revision under them.
_JOINS = (" JOIN changeset cc ON cc.id = cr.changeset_id"
          " LEFT JOIN activity ca ON ca.id = cc.activity"
          " LEFT JOIN catalyst_credit cw ON cw.revision = cr.id")


def _legacy(field):
    first = (authorship.origin_sql if field == "agent" else authorship.origin_person_sql)("atom", "cr.atom_id")
    imported = authorship._legacy_import("atom", cs="cc", revision="cr")
    # Revision one of an ordinary changeset is its own origin. Avoid looking up that same row again.
    return (f"CASE WHEN cc.report_format = '{authorship.IMPORT_REPORT}' OR {imported} "
            f"THEN CASE WHEN cr.n = 1 THEN {first} END "
            f"WHEN ca.kind = 'migration' OR {authorship.service_sql('cc', 'cr.n')} THEN NULL ELSE cc.{field} END")


def _writer():
    return f"CASE WHEN cw.revision IS NOT NULL THEN cw.writer ELSE {_legacy('agent')} END"


def _writer_of(table, key, record):
    return f"(SELECT {_writer()} FROM {table} cr{_JOINS} WHERE cr.{key} = {record})"


def text_sql(record, expression):
    """SQL: expression over w.writer and w.role of the current text of the record; NULL without a current text. A
    revision that left the text as it was (authorship.neutral_sql) and has no writer is looked through (writer_sql).
    OFFSET 0 keeps every part a row of its own: without it PostgreSQL would put the whole search for the writer in every
    place of expression that names w.writer and run it again there."""
    own = (f"(SELECT {_writer()} AS writer, cw.role, CASE WHEN cw.writer IS NULL AND "
           f"{authorship.neutral_sql('cc', 'cr.n')} THEN {authorship.text_revision_sql('cr.atom_id', 'cr.n')} END "
           f"AS under FROM atom_current cr{_JOINS} WHERE cr.atom_id = {record} OFFSET 0) o")
    below = (f"(SELECT {_writer()} AS writer, cw.role FROM atom_revision cr{_JOINS} "
             "WHERE cr.id = o.under AND o.writer IS NULL OFFSET 0) b")
    return (f"(SELECT {expression} FROM (SELECT coalesce(o.writer, b.writer) AS writer, "
            f"coalesce(o.role, b.role) AS role FROM {own} LEFT JOIN LATERAL {below} ON true OFFSET 0) w)")


def writer_sql(record, *, revision=False):
    """SQL expression; record is written into it more than once: a column or a named parameter."""
    table, key = ("atom_revision", "id") if revision else ("atom_current", "atom_id")
    under = (f"(SELECT {authorship.text_revision_sql('sr.atom_id', 'sr.n')} FROM {table} sr "
             f"JOIN changeset sc ON sc.id = sr.changeset_id "
             f"WHERE sr.{key} = {record} AND {authorship.neutral_sql('sc', 'sr.n')})")
    return f"coalesce({_writer_of(table, key, record)}, {_writer_of('atom_revision', 'id', under)})"


def shown_writers_sql(rows: str) -> str:
    """Writers of many shown revisions (lookup._shown). Join their changesets once. Only imports and neutral
    revisions need the history lookup of writer_sql; an all-declined record has no current writer."""
    # Keep the lookup below the grouping and the name check, as in text_sql.
    return (f"SELECT cr.record, CASE WHEN cr.review_state = 'declined' THEN NULL "
            f"WHEN cw.writer IS NULL AND {authorship.neutral_sql('cc', 'cr.n')} "
            f"THEN (SELECT {writer_sql('v.id')} FROM (VALUES (cr.atom_id)) v(id)) ELSE {_writer()} END AS writer, "
            f"CASE WHEN cw.revision IS NULL THEN cp.name ELSE coalesce(cq.name, cw.person->>'name') END AS name "
            f"FROM ({rows}) cr{_JOINS} LEFT JOIN person cp ON cw.revision IS NULL AND cp.uid = {_legacy('person')} "
            "LEFT JOIN person cq ON cq.agent IS NOT NULL AND cq.uid::text = cw.person->>'uid' OFFSET 0")


def current_writer(conn, ref):
    return conn.execute(f"SELECT {writer_sql('%(id)s')}", {"id": UUID(ref.split(":", 1)[1])}).fetchone()[0]


def _read(conn, ids, current):
    if not ids:
        return {}
    table, key = ("atom_current", "atom_id") if current else ("atom_revision", "id")
    rows = conn.execute(
        f"SELECT cr.{key}, {_writer()}, "
        "CASE WHEN cw.revision IS NOT NULL AND cq.uid IS NOT NULL THEN cw.person || jsonb_build_object('name', cq.name) "
        "WHEN cw.revision IS NOT NULL THEN cw.person WHEN cp.uid IS NOT NULL THEN "
        "jsonb_build_object('uid', cp.uid, 'name', cp.name) END, cw.role, cw.observed_model, cw.effort, "
        f"cw.restored_from, CASE WHEN cw.writer IS NULL AND {authorship.neutral_sql('cc', 'cr.n')} "
        f"THEN {authorship.text_revision_sql('cr.atom_id', 'cr.n')} END "
        f"FROM {table} cr{_JOINS} LEFT JOIN person cp ON cw.revision IS NULL "
        f"AND cp.uid = {_legacy('person')} "
        # a person of this device (with an agent here) is shown under the name they have now, not the copy kept
        # with the credit: their records from a cloud crystal follow a rename in Settings
        "LEFT JOIN person cq ON cw.revision IS NOT NULL AND cq.agent IS NOT NULL "
        "AND cq.uid::text = cw.person->>'uid' "
        f"WHERE cr.{key} = ANY(%s::uuid[])", (list(ids),)).fetchall()
    out = {str(key): {"writer": writer, "person": person if writer and writer.startswith("person:") else None,
                      "role": role, "observed_model": model, "effort": effort,
                      "restored_from": str(source) if source else None}
           for key, writer, person, role, model, effort, source, _ in rows}
    under = {str(key): text for key, writer, *_, text in rows if writer is None and text is not None}
    below = _read(conn, set(under.values()), False)
    return out | {key: {**below[str(text)], "restored_from": None} for key, text in under.items()}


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
    for key, pattern in (("writer", r"(person|model):[a-z0-9_.-]+"), ("role", r"[a-z][a-z0-9_-]{0,63}"),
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


def _new_output(conn, revision):
    row = conn.execute(
        "SELECT r.changeset_id::text = current_setting('amemo.writing_changeset', true), c.revision "
        "FROM atom_revision r LEFT JOIN catalyst_credit c ON c.revision = r.id WHERE r.id = %s",
        (revision,)).fetchone()
    if row is None:
        raise ValueError("the output revision does not exist")
    if not row[0] or row[1] is not None:
        raise ValueError("only an unsigned output of the current operation can receive text credit")


def _sign_agent(conn, revision, role, model, effort, *, run_id=None):
    credit = {"writer": authorship.KEEPER_AGENT, "role": role, "effort": effort,
              "observed_model": model.rsplit("/", 1)[-1] if model else None}
    validate(credit)
    _new_output(conn, revision)
    save(conn, revision, credit, run_id=run_id)


def from_step(conn, revision, *, role, evidence: ModelEvidence, effort):
    """Sign fresh text from the server's successful authoring attempt within the write transaction.

    The caller supplies its stored role, applied effort and executor evidence. For a relay without
    a saved revision these come from the original authoring step. A synthesis uses its own step.
    """
    if not isinstance(evidence, ModelEvidence):
        raise ValueError("execution evidence must come from the server executor")
    model = evidence.model if evidence.source == "observed" and evidence.model == evidence.requested and all(
        m == evidence.model for m in evidence.models) else None
    _sign_agent(conn, revision, role, model, effort)


def from_run(conn, revision, run_id):
    """Bind the service-issued run to its output, even when evidence arrives after the write."""
    row = conn.execute("SELECT writer_role, CASE WHEN model_source = 'observed' THEN observed_model END, "
                       "execution_effort FROM maintenance_run WHERE id = %s FOR SHARE", (run_id,)).fetchone()
    if row:
        role, model, effort = row
    else:
        sealed = conn.execute("SELECT model FROM link_run WHERE run_id = %s AND model_source = 'observed'",
                              (run_id,)).fetchone()
        role, model, effort, run_id = None, sealed[0] if sealed else None, None, None
    _sign_agent(conn, revision, role, model, effort, run_id=run_id)


def forward(conn, revision, source_revision):
    """Credit a newly written, byte-for-byte relay after the caller has authorized reading its source."""
    _new_output(conn, revision)
    target, source = UUID(str(revision)), UUID(str(source_revision))
    if target == source:
        raise ValueError("the source and output must be separate revisions")
    rows = dict(conn.execute("SELECT id, payload FROM atom_revision WHERE id = ANY(%s::uuid[])",
                             ([source, target],)))
    if source not in rows:
        raise ValueError("the source revision does not exist")
    exact = verbatim.load(conn, "atom", [source, target])
    if rows[source] != rows[target] or exact.get(source, {}) != exact.get(target, {}):
        raise ValueError("forwarding requires an exact copy of the source revision")
    copy(conn, target, source)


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
