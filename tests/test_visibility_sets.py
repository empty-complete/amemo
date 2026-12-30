"""The visibility checks decide exactly as the rule did before PR 240.

visibility.sql / record_sql / revision_sql check each row by itself through the index and keep only the tainted
inputs as a set. The rule as amemo had it (PR 216 to 0.1.0a19) is kept below; for each kind of restricted call — the
owner's service and read scopes, one crystal as a cloud crystal grant sees it, another crystal, a selection of
records, a delegated Catalyst run, a revoked call — every record, reference, revision, outer-joined row, review count
and link proposal must get the same answer from both. The
base holds private records, a `<private>` tag, excluded Catalyst memory, another crystal, derived chains and cycles,
an input made private and public again, pending, declined and declined-only revisions."""
import contextlib
import json
import uuid

import pytest

from amemo import authorship, crystals, db, link_review, records, review, visibility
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
def as_it_was(monkeypatch):
    with monkeypatch.context() as m:
        m.setattr(visibility, "sql", old_sql)
        m.setattr(visibility, "revision_sql", old_revision_sql)
        m.setattr(visibility, "record_sql", old_record_sql)
        yield


# --- the base -------------------------------------------------------------------------------------------------

@pytest.fixture
def base(pg, monkeypatch):
    db.prepare(pg)
    # whether Catalyst can compare a record is another question (test_review_lanes): every item counts here
    monkeypatch.setattr(review, "lane_sql", lambda *_args, **_kw: "'catalyst'")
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


def answers(pg, base):
    probe = [*base["records"], UNKNOWN]
    atoms = dict(pg.execute(f"SELECT a.id, {visibility.sql('a')} FROM atom a").fetchall())
    refs = dict(pg.execute(f"SELECT x.id, {visibility.record_sql('x.id')} FROM unnest(%s::uuid[]) x(id)",
                           (probe,)).fetchall())
    revisions = dict(pg.execute(f"SELECT r.id, {visibility.revision_sql('r')} "
                                "FROM atom_revision r").fetchall())
    missing = pg.execute(f"SELECT {visibility.sql('a')}, {visibility.record_sql('a.id')} "
                         "FROM (SELECT NULL::uuid AS id, NULL::uuid AS crystal) a").fetchone()
    texts = [f"atm:{r}" for r in probe] + ["no reference", json.dumps({"ref": f"atm:{probe[1]}"})]
    references = dict(pg.execute(f"SELECT t.v, {access.references_sql('t.v')} "
                                 "FROM unnest(%s::text[]) t(v)", (texts,)).fetchall())
    proposals = pg.execute(
        f"SELECT p.src_atom, p.dst_atom, {link_review.visible_proposal()} FROM "
        "(SELECT s.id AS src_atom, 1 AS src_revision, d.id AS dst_atom, 1 AS dst_revision, "
        "NULL::uuid AS proposer_run_id, 'reason' AS reason, 'q' AS src_quote, 'q' AS dst_quote "
        "FROM unnest(%s::uuid[]) s(id), unnest(%s::uuid[]) d(id)) p ORDER BY 1, 2",
        (probe, probe)).fetchall()
    items = [r[0] for r in pg.execute(f"SELECT ri.id FROM review_item ri WHERE {review.visible_item()} "
                                      "ORDER BY ri.id").fetchall()]
    return {"atoms": atoms, "refs": refs, "revisions": revisions, "missing": missing, "references": references,
            "proposals": proposals, "items": items}


def counts(pg):
    return {"open_count": verify.open_count(pg), "progress": verify.progress(pg), "pending": status._pending(pg)}


def test_both_forms_decide_as_the_rule_did(pg, base, monkeypatch):
    seen = {}
    for name, enter in scopes(pg, base).items():
        with enter():
            new, now = answers(pg, base), counts(pg)
        with as_it_was(monkeypatch), enter():
            old, then = answers(pg, base), counts(pg)
        for key in old:
            assert new[key] == old[key], f"{name}: {key}"
        for key in then:
            assert now[key] == then[key], f"{name}: {key}"
        seen[name] = {k for k, v in old["atoms"].items() if v}
    # the base exercises both answers in every restricted scope, so the comparison is not vacuous
    assert seen["owner service"] and seen["owner service"] != set(base["records"])
    assert seen["one cloud crystal"] and seen["other crystal"] and not seen["revoked"]
    assert seen["delegated run"] and seen["delegated run"] <= set(base["selection"])


def test_preserved_records_stay_visible(pg, base):
    hidden = base["records"][1]
    with visibility.using([base["main"]]):
        visibility.keep([hidden])
        row = pg.execute(f"SELECT {visibility.sql('a')}, {visibility.sql('a', preserving=True)} FROM atom a "
                         "WHERE a.id=%s", (hidden,)).fetchone()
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
    """A question about one record stays a lookup by id: no check reads all revisions or all records (the view
    atom_current, once joined, and a set of the whole base did; resolve, get and opening one record paid for it)."""
    record = base["records"][9]
    revision = pg.execute("SELECT id FROM atom_current WHERE atom_id=%s", (record,)).fetchone()[0]
    with scope.operation(pg, OWNER, service=True), pg.transaction():
        statements = {
            "sql": ("SELECT 1 FROM atom a WHERE a.id=%s AND " + visibility.sql("a"), record),
            "record_sql": ("SELECT " + visibility.record_sql("%s::uuid"), record),
            "revision_sql": ("SELECT 1 FROM atom_revision r WHERE r.id=%s AND " + visibility.revision_sql("r"),
                             revision),
            "a whole scan, for contrast": ("SELECT 1 FROM atom_current c WHERE c.atom_id <> %s", record),
        }
        # on a small base the planner may scan anyway; forbid what is avoidable to see what is not
        for setting in ("enable_seqscan", "enable_hashjoin", "enable_mergejoin"):
            pg.execute(f"SET LOCAL {setting} = off")
        found = {name: _whole_scans(pg.execute("EXPLAIN (FORMAT JSON) " + query, (value,)).fetchone()[0][0]["Plan"],
                                    {"atom", "atom_revision"})
                 for name, (query, value) in statements.items()}
    assert found.pop("a whole scan, for contrast"), "the check must see a whole scan where there is one"
    assert found == {"sql": [], "record_sql": [], "revision_sql": []}


def test_what_stands_under_a_text_is_asked_through_an_index(pg, base):
    """The questions that lists, a search and the map put to every record they show read no table whole: whether it is
    the same text, what the document says otherwise, who stands behind the text."""
    # every table with a row for each text; import_history is asked by its record, or read whole while it is empty
    tables = {"atom_revision", "changeset", "review_item", "verification", "status_log", "catalyst_credit", "activity"}
    asked = {"same_text_sql": authorship.same_text_sql("v.atom_id", "v.n", "v.n"),
             "refutation_sql": review.refutation_sql("v.atom_id", "v.n"),
             "proof_sql": review.proof_sql("v.atom_id", "v.n"),
             "a whole scan, for contrast": "(SELECT count(*) FROM atom_revision w WHERE w.payload::text = '')"}
    revision = pg.execute("SELECT id FROM atom_current WHERE atom_id=%s", (base["records"][9],)).fetchone()[0]
    with pg.transaction(force_rollback=True):
        # PostgreSQL 18 walks this index by its states: slow in a large queue, and it would hide a missing index here
        pg.execute("DROP INDEX review_item_state")
        for setting in ("enable_seqscan", "enable_hashjoin", "enable_mergejoin"):
            pg.execute(f"SET LOCAL {setting} = off")
        plans = {name: pg.execute(f"EXPLAIN (FORMAT JSON) SELECT {sql} FROM atom_revision v WHERE v.id = %s",
                                  (revision,)).fetchone()[0][0]["Plan"] for name, sql in asked.items()}
    found = {name: [scan for scan in _whole_scans(plan, tables) if scan.startswith("Seq Scan")]
             for name, plan in plans.items()}
    assert found.pop("a whole scan, for contrast"), "the check must see a whole scan where there is one"
    assert found == {"same_text_sql": [], "refutation_sql": [], "proof_sql": []}


def test_owner_counts_are_whole_without_a_restriction(pg, base):
    # a local call without a scope keeps its TRUE shortcut
    assert visibility.current() is None
    assert visibility.sql("a") == visibility.record_sql("x") == visibility.revision_sql("r") == "TRUE"
    assert verify.open_count(pg) > 0
    assert runs.delegated_sql("r.id", "ARRAY[]::uuid[]") == "TRUE"
