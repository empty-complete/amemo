"""The set-based visibility predicates (visible_atoms_sql, tainted_inputs_sql) see exactly what the row-wise ones saw.

The row-wise predicates below are the ones amemo used before (PR 216 to 0.1.0a19): each scope — the owner's service
and read scopes, one crystal as a cloud crystal grant sees it, a selection of records, a delegated Catalyst run, a
revoked call — must give the same answer for every record, revision, review count and link proposal, with private
records, a `<private>` tag, excluded Catalyst memory, another crystal and derived chains in the base."""
import contextlib
import uuid

import pytest

from amemo import crystals, db, link_review, records, review, visibility
from amemo.catalyst import scope
from amemo.ids import uuid7
from amemo.maintenance import access, runs, status, verify

OWNER = "person:ann"


# --- the row-wise predicates as they were -------------------------------------------------------------------

def _old_direct_sql(alias, allowed):
    listed = ",".join(str(uuid.UUID(str(c))) for c in sorted(allowed, key=str))
    seen = (f"({alias}.crystal = ANY('{{{listed}}}'::uuid[]) AND NOT EXISTS (SELECT 1 FROM atom_current vis_c "
            f"WHERE vis_c.atom_id = {alias}.id AND NOT {visibility.payload_sql('vis_c.payload')}) "
            f"AND NOT EXISTS (SELECT 1 FROM catalyst_agent_excluded vis_ex WHERE vis_ex.atom={alias}.id))")
    atoms = visibility._atoms.get()
    if atoms is not None:
        ids = ",".join(str(a) for a in sorted(atoms))
        seen = f"({seen} AND {alias}.id = ANY('{{{ids}}}'::uuid[]))"
    return seen


def _old_inputs_sql(first, allowed):
    return (f"NOT EXISTS (WITH RECURSIVE vis_deps(id) AS ({first} UNION "
            "SELECT vis_d.atom_id FROM vis_deps vis_p JOIN atom_revision vis_r ON vis_r.atom_id=vis_p.id "
            "JOIN atom_derived vis_d ON vis_d.revision_id=vis_r.id) "
            "SELECT 1 FROM vis_deps vis_p LEFT JOIN atom vis_parent ON vis_parent.id=vis_p.id "
            f"WHERE vis_parent.id IS NULL OR NOT {_old_direct_sql('vis_parent', allowed)} OR EXISTS "
            "(SELECT 1 FROM atom_revision vis_old WHERE vis_old.atom_id=vis_p.id "
            "AND NOT amemo_catalyst_public(vis_old.payload)))")


def old_sql(alias, *, preserving=False):
    allowed = visibility.current()
    if allowed == frozenset():
        return "FALSE"
    if allowed is None:
        return "TRUE"
    seen = _old_direct_sql(alias, allowed)
    head = (f"SELECT vis_d.atom_id FROM atom_current vis_r JOIN atom_derived vis_d "
            f"ON vis_d.revision_id=vis_r.id WHERE vis_r.atom_id={alias}.id")
    seen = f"({seen} AND {_old_inputs_sql(head, allowed)})"
    kept = visibility._kept.get() if preserving else ()
    if not kept:
        return seen
    return f"({seen} OR {alias}.id = ANY('{{{','.join(sorted(kept))}}}'::uuid[]))"


def old_revision_sql(alias):
    allowed = visibility.current()
    if allowed is None:
        return "TRUE"
    if not allowed:
        return "FALSE"
    first = f"SELECT vis_d.atom_id FROM atom_derived vis_d WHERE vis_d.revision_id={alias}.id"
    return f"({visibility.payload_sql(f'{alias}.payload')} AND {_old_inputs_sql(first, allowed)})"


def old_record_sql(column):
    if visibility.current() is None:
        return "TRUE"
    return f"EXISTS (SELECT 1 FROM atom vis_a WHERE vis_a.id = {column} AND {old_sql('vis_a')})"


@contextlib.contextmanager
def row_wise(monkeypatch):
    with monkeypatch.context() as m:
        m.setattr(visibility, "sql", old_sql)
        m.setattr(visibility, "revision_sql", old_revision_sql)
        m.setattr(visibility, "record_sql", old_record_sql)
        yield


# --- the base -------------------------------------------------------------------------------------------------

@pytest.fixture
def base(pg):
    db.prepare(pg)
    main = crystals.main_id(pg)
    other = crystals.create(pg, "Other", agent=OWNER)["id"]

    def save(label, *, sources=(), record=None, crystal=None, **extra):
        payload = {"kind": "note", "label": {"en": label}, "body": {"en": label},
                   "derived_from": [f"atm:{item.record_id}" for item in sources], **extra}
        item = records.Item("atom", payload, record_id=record.record_id if record else None)
        return records.commit(pg, [item], agent=OWNER, crystal=crystal).revisions[0]

    plain = save("plain")
    private = save("private", scope={"visibility": "private"})
    tagged = save("tagged <private>secret</private>")
    elsewhere = save("elsewhere", crystal=other)
    excluded = save("Catalyst memory")
    pg.execute("INSERT INTO catalyst_memory_item(atom, owner, partition, purpose, known_basis) "
               "VALUES (%s, %s, 'p', 'observation', true)", (excluded.record_id,))
    from_plain = save("from plain", sources=[plain])
    from_private = save("from private", sources=[private])
    from_elsewhere = save("from elsewhere", sources=[elsewhere])
    chain = save("chain", sources=[from_private])
    deep = save("deep", sources=[chain, from_plain])
    turned = save("turned private later")
    from_turned = save("from turned", sources=[turned])
    save("now private", record=turned, scope={"visibility": "private"})
    healed = save("healed", sources=[private])
    save("healed revision", record=healed)
    from_healed = save("from healed", sources=[healed])
    every = [plain, private, tagged, elsewhere, excluded, from_plain, from_private, from_elsewhere, chain, deep,
             turned, from_turned, healed, from_healed]
    with pg.transaction():
        records._ensure_agent(pg, "model:writer")
        for rev in every:
            current = pg.execute("SELECT id FROM atom_current WHERE atom_id=%s", (rev.record_id,)).fetchone()[0]
            for reason in ("semantic", "warning"):
                review.insert_item(pg, "atom", rev.record_id, current, reason, changeset_id=None,
                                   details={"note": f"see atm:{every[0].record_id} and atm:{private.record_id}"}
                                   if reason == "warning" and rev is deep else {},
                                   agent="model:writer", at=pg.execute("SELECT now()").fetchone()[0])
    return {"main": main, "other": other, "records": [r.record_id for r in every],
            "selection": [plain.record_id, from_plain.record_id, deep.record_id, private.record_id]}


def scopes(pg, base):
    """Every kind of call that reads under a restriction, as context managers."""
    run = uuid7()
    pg.execute("INSERT INTO maintenance_run(id,role,client,flags,state) VALUES (%s,'verifier','codex','{}','running')",
               (run,))
    with scope.operation(pg, OWNER, selection=scope.Selection(atoms=frozenset(base["selection"])), service=True):
        scope.bind_run(pg, run)
    return {
        "owner service": lambda: scope.operation(pg, OWNER, service=True),
        "owner read": lambda: scope.operation(pg, OWNER),
        "one cloud crystal": lambda: visibility.using([base["main"]]),
        "other crystal": lambda: visibility.using([base["other"]]),
        "selected records": lambda: visibility.using([base["main"], base["other"]], atoms=base["selection"]),
        "delegated run": lambda: scope.run_operation(pg, OWNER, run),
        "revoked": lambda: visibility.using([]),
    }


def answers(pg, base):
    probe = [*base["records"], uuid.uuid4()]
    atoms = dict(pg.execute(f"SELECT a.id, {visibility.sql('a')} FROM atom a").fetchall())
    refs = dict(pg.execute(f"SELECT x.id, {visibility.record_sql('x.id')} FROM unnest(%s::uuid[]) x(id)",
                           (probe,)).fetchall())
    revisions = dict(pg.execute(f"SELECT r.id, {visibility.revision_sql('r')} FROM atom_revision r").fetchall())
    missing = pg.execute(f"SELECT {visibility.sql('a')}, {visibility.record_sql('a.id')} "
                         "FROM (SELECT NULL::uuid AS id, NULL::uuid AS crystal) a").fetchone()
    texts = [f"atm:{r}" for r in probe] + ["no reference"]
    references = dict(pg.execute(f"SELECT t.v, {access.references_sql('t.v')} FROM unnest(%s::text[]) t(v)",
                                 (texts,)).fetchall())
    proposals = pg.execute(
        f"SELECT p.src_atom, p.dst_atom, {link_review.visible_proposal()} FROM "
        "(SELECT s.id AS src_atom, 1 AS src_revision, d.id AS dst_atom, 1 AS dst_revision, "
        "NULL::uuid AS proposer_run_id, 'reason' AS reason, 'q' AS src_quote, 'q' AS dst_quote "
        "FROM unnest(%s::uuid[]) s(id), unnest(%s::uuid[]) d(id)) p ORDER BY 1, 2",
        (probe, probe)).fetchall()
    return {"atoms": atoms, "refs": refs, "revisions": revisions, "missing": missing, "references": references,
            "proposals": proposals, "open_counts": verify.open_counts(pg), "progress": verify.progress(pg),
            "pending": status._pending(pg)}


def test_set_based_visibility_equals_the_row_wise_predicate(pg, base, monkeypatch):
    calls = scopes(pg, base)
    seen = {}
    for name, enter in calls.items():
        with enter():
            new = answers(pg, base)
        with row_wise(monkeypatch), enter():
            old = answers(pg, base)
        for key in new:
            assert new[key] == old[key], f"{name}: {key}"
        seen[name] = {k for k, v in new["atoms"].items() if v}
    # the base exercises both answers in every restricted scope, so the comparison is not vacuous
    assert seen["owner service"] and seen["owner service"] != set(base["records"])
    assert seen["one cloud crystal"] and seen["other crystal"] and not seen["revoked"]
    assert seen["delegated run"] <= set(base["selection"])


def test_set_based_queries_keep_the_preserved_records(pg, base):
    hidden = base["records"][1]
    with visibility.using([base["main"]]):
        visibility.keep([hidden])
        row = pg.execute(f"SELECT {visibility.sql('a')}, {visibility.sql('a', preserving=True)} FROM atom a "
                         "WHERE a.id=%s", (hidden,)).fetchone()
    assert row == (False, True)


def test_owner_counts_are_whole_without_a_restriction(pg, base):
    # a local call without a scope keeps its TRUE shortcut: same counts as the row-wise predicate gave
    assert visibility.current() is None
    assert visibility.sql("a") == visibility.record_sql("x") == visibility.revision_sql("r") == "TRUE"
    assert verify.open_counts(pg)[0] > 0
    assert runs.delegated_sql("r.id", "ARRAY[]::uuid[]") == "TRUE"
