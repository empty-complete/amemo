"""Both forms of the visibility checks decide exactly as the rule did before PR 240.

visibility.sql / record_sql / revision_sql have a row-wise form (whole=False: reads by id) and a set form (whole=True:
scans and counts, the visible records computed once per statement). The rule as amemo had it (PR 216 to 0.1.0a19) is
kept below; for each kind of restricted call — the owner's service and read scopes, one crystal as a cloud crystal
grant sees it, another crystal, a selection of records, a delegated Catalyst run, a revoked call — every record,
reference, revision, outer-joined row, review count and link proposal must get the same answer from all three. The
base holds private records, a `<private>` tag, excluded Catalyst memory, another crystal, derived chains and cycles,
an input made private and public again, pending, declined and declined-only revisions."""
import contextlib
import json
import uuid

import pytest

from amemo import crystals, db, link_review, records, review, visibility
from amemo.catalyst import scope
from amemo.ids import uuid7
from amemo.maintenance import access, runs, status, verify

OWNER = "person:ann"
UNKNOWN = uuid.UUID("00000000-0000-4000-8000-000000000001")      # an id no record has


# --- the rule as it was ---------------------------------------------------------------------------------------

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


def old_sql(alias, *, preserving=False, whole=False):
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


def old_revision_sql(alias, *, whole=False):
    allowed = visibility.current()
    if allowed is None:
        return "TRUE"
    if not allowed:
        return "FALSE"
    first = f"SELECT vis_d.atom_id FROM atom_derived vis_d WHERE vis_d.revision_id={alias}.id"
    return f"({visibility.payload_sql(f'{alias}.payload')} AND {_old_inputs_sql(first, allowed)})"


def old_record_sql(column, *, whole=False):
    if visibility.current() is None:
        return "TRUE"
    return f"EXISTS (SELECT 1 FROM atom vis_a WHERE vis_a.id = {column} AND {old_sql('vis_a')})"


OLD_PUBLIC_ONLY = ("AND NOT EXISTS (SELECT 1 FROM atom_current pc WHERE pc.atom_id = ri.record_id "
                   "AND pc.payload #>> '{scope,visibility}' = 'private') "
                   "AND NOT EXISTS (SELECT 1 FROM atom ta JOIN remote tr ON tr.crystal = ta.crystal "
                   "WHERE ta.id = ri.record_id) ")


@contextlib.contextmanager
def as_it_was(monkeypatch):
    with monkeypatch.context() as m:
        m.setattr(visibility, "sql", old_sql)
        m.setattr(visibility, "revision_sql", old_revision_sql)
        m.setattr(visibility, "record_sql", old_record_sql)
        m.setattr(review, "PUBLIC_ONLY", OLD_PUBLIC_ONLY)
        yield


# --- the base -------------------------------------------------------------------------------------------------

@pytest.fixture
def base(pg):
    db.prepare(pg)
    main = crystals.main_id(pg)
    other = crystals.create(pg, "Other", agent=OWNER)["id"]
    with pg.transaction():
        records._ensure_agent(pg, OWNER)

    def save(label, *, sources=(), record=None, crystal=None, pending=False, **extra):
        payload = {"kind": "note", "label": {"en": label}, "body": {"en": label},
                   "derived_from": [f"atm:{item.record_id}" for item in sources], **extra}
        item = records.Item("atom", payload, record_id=record.record_id if record else None,
                            review_state="pending" if pending else "none")
        return records.commit(pg, [item], agent=OWNER, crystal=crystal).revisions[0]

    def decline(rev):
        pg.execute("UPDATE atom_revision SET review_state='declined', reviewed_by=%s, reviewed_at=now() WHERE id=%s",
                   (OWNER, rev.revision_id))

    private = {"scope": {"visibility": "private"}}
    plain = save("plain")
    hidden = save("private", **private)
    tagged = save("tagged <private>secret</private>")
    elsewhere = save("elsewhere", crystal=other)
    excluded = save("Catalyst memory")
    pg.execute("INSERT INTO catalyst_memory_item(atom, owner, partition, purpose, known_basis) "
               "VALUES (%s, %s, 'p', 'observation', true)", (excluded.record_id, OWNER))
    from_plain = save("from plain", sources=[plain])
    from_hidden = save("from private", sources=[hidden])
    from_elsewhere = save("from elsewhere", sources=[elsewhere])
    chain = save("chain", sources=[from_hidden])
    deep = save("deep", sources=[chain, from_plain])
    turned = save("turned private later")
    from_turned = save("from turned", sources=[turned])
    save("now private", record=turned, **private)
    healed = save("healed", sources=[hidden])
    save("healed revision", record=healed)
    from_healed = save("from healed", sources=[healed])
    # an input made private and public again: a past private version still hides what derives from it
    again = save("public again", **private)
    save("public again, later", record=again)
    from_again = save("from public again", sources=[again])
    # a public current revision with a pending private one after it
    waiting = save("public, private pending")
    save("private pending", record=waiting, pending=True, **private)
    from_waiting = save("from waiting", sources=[waiting])
    # a declined private revision
    refused = save("public, private declined")
    decline(save("private declined", record=refused, pending=True, **private))
    from_refused = save("from refused", sources=[refused])
    # a record whose only revision is declined (no current revision at all)
    gone = save("declined only", pending=True)
    decline(gone)
    from_gone = save("from declined only", sources=[gone])
    # two records derived from each other
    left = save("left", sources=[plain])
    right = save("right", sources=[left])
    save("left again", record=left, sources=[right])
    every = [plain, hidden, tagged, elsewhere, excluded, from_plain, from_hidden, from_elsewhere, chain, deep, turned,
             from_turned, healed, from_healed, again, from_again, waiting, from_waiting, refused, from_refused, gone,
             from_gone, left, right]
    now = pg.execute("SELECT now()").fetchone()[0]
    with pg.transaction():
        records._ensure_agent(pg, "model:writer")
        for rev in every:
            current = pg.execute("SELECT id FROM atom_current WHERE atom_id=%s", (rev.record_id,)).fetchone()
            pinned = current[0] if current else rev.revision_id
            for reason in ("semantic", "warning"):
                details = ({"note": f"see atm:{plain.record_id} and atm:{hidden.record_id}"}
                           if reason == "warning" and rev is deep else {})
                review.insert_item(pg, "atom", rev.record_id, pinned, reason, changeset_id=None, details=details,
                                   agent="model:writer", at=now)
    return {"main": main, "other": other, "records": [r.record_id for r in every],
            "selection": [plain.record_id, from_plain.record_id, deep.record_id, hidden.record_id, left.record_id,
                          right.record_id, again.record_id, from_again.record_id]}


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


def answers(pg, base, whole):
    probe = [*base["records"], UNKNOWN]
    atoms = dict(pg.execute(f"SELECT a.id, {visibility.sql('a', whole=whole)} FROM atom a").fetchall())
    refs = dict(pg.execute(f"SELECT x.id, {visibility.record_sql('x.id', whole=whole)} FROM unnest(%s::uuid[]) x(id)",
                           (probe,)).fetchall())
    revisions = dict(pg.execute(f"SELECT r.id, {visibility.revision_sql('r', whole=whole)} "
                                "FROM atom_revision r").fetchall())
    missing = pg.execute(f"SELECT {visibility.sql('a', whole=whole)}, {visibility.record_sql('a.id', whole=whole)} "
                         "FROM (SELECT NULL::uuid AS id, NULL::uuid AS crystal) a").fetchone()
    texts = [f"atm:{r}" for r in probe] + ["no reference", json.dumps({"ref": f"atm:{probe[1]}"})]
    references = dict(pg.execute(f"SELECT t.v, {access.references_sql('t.v', whole=whole)} "
                                 "FROM unnest(%s::text[]) t(v)", (texts,)).fetchall())
    proposals = pg.execute(
        f"SELECT p.src_atom, p.dst_atom, {link_review.visible_proposal(whole=whole)} FROM "
        "(SELECT s.id AS src_atom, 1 AS src_revision, d.id AS dst_atom, 1 AS dst_revision, "
        "NULL::uuid AS proposer_run_id, 'reason' AS reason, 'q' AS src_quote, 'q' AS dst_quote "
        "FROM unnest(%s::uuid[]) s(id), unnest(%s::uuid[]) d(id)) p ORDER BY 1, 2",
        (probe, probe)).fetchall()
    items = [r[0] for r in pg.execute(f"SELECT ri.id FROM review_item ri WHERE {review.visible_item(whole=whole)} "
                                      f"{review.PUBLIC_ONLY} ORDER BY ri.id").fetchall()]
    return {"atoms": atoms, "refs": refs, "revisions": revisions, "missing": missing, "references": references,
            "proposals": proposals, "items": items}


def counts(pg):
    return {"open_counts": verify.open_counts(pg), "progress": verify.progress(pg), "pending": status._pending(pg),
            "public": [r[0] for r in pg.execute(f"SELECT ri.id FROM review_item ri WHERE TRUE {review.PUBLIC_ONLY} "
                                                "ORDER BY ri.id").fetchall()]}


def test_both_forms_decide_as_the_rule_did(pg, base, monkeypatch):
    seen = {}
    for name, enter in scopes(pg, base).items():
        with enter():
            row, whole, now = answers(pg, base, False), answers(pg, base, True), counts(pg)
        with as_it_was(monkeypatch), enter():
            old, then = answers(pg, base, False), counts(pg)
        for key in old:
            assert row[key] == old[key], f"{name}: {key}, row-wise form"
            assert whole[key] == old[key], f"{name}: {key}, set form"
        for key in then:
            assert now[key] == then[key], f"{name}: {key}"
        seen[name] = {k for k, v in old["atoms"].items() if v}
    # the base exercises both answers in every restricted scope, so the comparison is not vacuous
    assert seen["owner service"] and seen["owner service"] != set(base["records"])
    assert seen["one cloud crystal"] and seen["other crystal"] and not seen["revoked"]
    assert seen["delegated run"] and seen["delegated run"] <= set(base["selection"])


def test_preserved_records_stay_in_both_forms(pg, base):
    hidden = base["records"][1]
    with visibility.using([base["main"]]):
        visibility.keep([hidden])
        for whole in (False, True):
            row = pg.execute(f"SELECT {visibility.sql('a', whole=whole)}, "
                             f"{visibility.sql('a', preserving=True, whole=whole)} FROM atom a WHERE a.id=%s",
                             (hidden,)).fetchone()
            assert row == (False, True)


def _whole_scans(plan, relations):
    """Scans of the relations that read them whole (no index condition)."""
    found = []
    if plan.get("Relation Name") in relations and plan["Node Type"] != "Bitmap Heap Scan" \
            and "Index Cond" not in plan:
        found.append(f"{plan['Node Type']} on {plan['Relation Name']}")
    for child in plan.get("Plans", ()):
        found += _whole_scans(child, relations)
    return found


def test_reads_by_id_do_not_scan_every_revision(pg, base):
    """A question about one record stays a lookup by id: the row-wise form never reads all revisions or all records.
    The set form does, which is right for scans and counts and wrong for resolve, get and opening one record."""
    record = base["records"][9]
    revision = pg.execute("SELECT id FROM atom_current WHERE atom_id=%s", (record,)).fetchone()[0]
    with scope.operation(pg, OWNER, service=True), pg.transaction():
        statements = {
            "sql": ("SELECT 1 FROM atom a WHERE a.id=%s AND " + visibility.sql("a"), record),
            "record_sql": ("SELECT " + visibility.record_sql("%s::uuid"), record),
            "revision_sql": ("SELECT 1 FROM atom_revision r WHERE r.id=%s AND " + visibility.revision_sql("r"),
                             revision),
            "set form, for contrast": ("SELECT 1 FROM atom a WHERE a.id=%s AND " + visibility.sql("a", whole=True),
                                       record),
        }
        # on a small base the planner may scan anyway; forbid what is avoidable to see what is not
        for setting in ("enable_seqscan", "enable_hashjoin", "enable_mergejoin"):
            pg.execute(f"SET LOCAL {setting} = off")
        found = {name: _whole_scans(pg.execute("EXPLAIN (FORMAT JSON) " + query, (value,)).fetchone()[0][0]["Plan"],
                                    {"atom", "atom_revision"})
                 for name, (query, value) in statements.items()}
    assert found.pop("set form, for contrast"), "the check must see a whole scan where there is one"
    assert found == {"sql": [], "record_sql": [], "revision_sql": []}


def test_owner_counts_are_whole_without_a_restriction(pg, base):
    # a local call without a scope keeps its TRUE shortcut in both forms
    assert visibility.current() is None
    for whole in (False, True):
        assert visibility.sql("a", whole=whole) == visibility.record_sql("x", whole=whole) == "TRUE"
        assert visibility.revision_sql("r", whole=whole) == "TRUE"
    assert verify.open_counts(pg)[0] > 0
    assert runs.delegated_sql("r.id", "ARRAY[]::uuid[]") == "TRUE"
