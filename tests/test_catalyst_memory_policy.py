import uuid

import pytest

from amemo import api, authorship, crystals, db, records, search, visibility
from amemo.agents import memory
from amemo.maintenance import runs
from amemo.catalyst import destinations, memory_policy as policy, scope

OWNER = "person:ann"


def note(label):
    return {"kind": "note", "label": {"en": label}, "body": {"en": label}, "summary_plain": {"en": label}}


def test_only_registered_current_memory_with_every_visible_basis(pg, store):
    db.prepare(pg, owner=OWNER)
    roles = destinations.assignments(pg, OWNER)
    first, second = roles["inbox"], crystals.main_id(pg)
    a = records.commit(pg, [records.Item("atom", note("Pump pressure"))], agent=OWNER, crystal=first).revisions[0]
    b = records.commit(pg, [records.Item("atom", note("Pressure gauge"))], agent=OWNER, crystal=second).revisions[0]
    allowed = {first, second, roles["catalyst"]}
    with scope.operation(pg, OWNER, granted=allowed):
        with pytest.raises(api.Conflict, match="profile consent"):
            memory.write(pg, store, None, "Check the gauge regularly", owner=OWNER, sources=[a.revision_id])
        policy.set_consent(pg, OWNER, True, 0)
        obs = memory.write(pg, store, None, "Check the gauge regularly", owner=OWNER,
                           sources=[a.revision_id, b.revision_id])
        atom = uuid.UUID(obs["ref"][4:])
        head = pg.execute("SELECT id FROM atom_current WHERE atom_id=%s", (atom,)).fetchone()[0]
        conclusion = memory.write(pg, store, None, "The maintenance interval is monthly", owner=OWNER, sources=[head])
        memory.write(pg, store, None, "No verified basis", owner=OWNER, sources=None)
        assert {n["ref"] for n in memory.recall(pg, owner=OWNER)} == {obs["ref"], conclusion["ref"]}
        assert not memory.recall(pg, owner="person:other") and not memory.recall(pg, owner=OWNER, partition="reviewer")
    with scope.operation(pg, OWNER, granted=allowed - {second}):
        assert memory.recall(pg, owner=OWNER) == []
    with scope.operation(pg, OWNER, granted=[]):
        assert memory.recall(pg, owner=OWNER) == []
    assert memory.recall(pg, owner=OWNER) == []
    with visibility.using(allowed):
        assert memory.recall(pg, owner=OWNER) == []
    with scope.operation(pg, OWNER, selection=scope.Selection(atoms=frozenset({atom}))):
        assert memory.recall(pg, owner=OWNER) == []
    policy.set_consent(pg, OWNER, False, 1)
    with scope.operation(pg, OWNER, granted=allowed):
        assert memory.recall(pg, owner=OWNER) == []
    with scope.operation(pg, OWNER):
        hits = api.search(pg, "gauge regularly", agent=OWNER)["items"]
        assert not {obs["ref"], conclusion["ref"]}.intersection(h["ref"] for h in hits)
        assert not {obs["ref"], conclusion["ref"]}.intersection(n["ref"] for n in api.graph(pg, limit="all")["nodes"])
        with pytest.raises(records.RecordNotFound):
            records.resolve(pg, obs["ref"])
    search.rebuild_search(pg)
    assert pg.execute("SELECT count(*) FROM search_document d JOIN catalyst_agent_excluded x "
                      "ON x.atom=d.record_id").fetchone()[0] == 0
    assert pg.execute("SELECT count(*) FROM atom_current WHERE atom_id=ANY(%s)", ([a.record_id, b.record_id],)).fetchone()[0] == 2


def test_memory_membership_survives_owner_edit_and_excludes_keeper_edits_of_other_atoms(pg, store):
    db.prepare(pg, owner=OWNER)
    roles = destinations.assignments(pg, OWNER)
    outside = records.commit(pg, [records.Item("atom", note("Owner note"))], agent=OWNER).revisions[0]
    records.commit(pg, [records.Item("atom", note("Catalyst edit"), record_id=outside.record_id)],
                   agent=authorship.KEEPER_AGENT)
    with scope.operation(pg, OWNER, granted=roles.values()):
        item = memory.write(pg, store, None, "Meeting on Sunday", owner=OWNER, purpose="agreement", sources=[])
    records.commit(pg, [records.Item("atom", note("Meeting on Monday"), record_id=uuid.UUID(item["ref"][4:]))],
                   agent=OWNER)
    with scope.operation(pg, OWNER, granted=[*roles.values(), crystals.main_id(pg)]):
        assert [(n["ref"], n["note"]) for n in memory.recall(pg, owner=OWNER)] == [(item["ref"], "Meeting on Monday")]


def test_profile_requires_consent_and_every_source():
    row = {"partition": "a", "purpose": "profile", "sources": ["x", "y"]}
    assert policy.recallable(row, "a", {"x", "y"}, True)
    assert not policy.recallable(row, "a", {"x"}, True)
    assert not policy.recallable(row, "a", {"x", "y"}, False)
    assert not policy.recallable(row, "b", {"x", "y"}, True)
    assert not policy.recallable({**row, "sources": None}, "a", {"x", "y"}, True)


def test_only_a_profile_note_outlives_the_text_it_was_made_from(pg, store):
    db.prepare(pg, owner=OWNER)
    roles = destinations.assignments(pg, OWNER)
    source = records.commit(pg, [records.Item("atom", note("Pump pressure"))], agent=OWNER,
                            crystal=roles["inbox"]).revisions[0]

    def write(text, purpose):
        return memory.write(pg, store, None, text, owner=OWNER, purpose=purpose, sources=[source.revision_id])["ref"]

    def save(**more):
        payload = {**note("Pump pressure, measured twice"), **more}
        records.commit(pg, [records.Item("atom", payload, record_id=source.record_id)], agent=OWNER)
    with scope.operation(pg, OWNER, granted=roles.values()):
        policy.set_consent(pg, OWNER, True, 0)
        told = write("Keep the answers short", "profile")
        seen = write("The pressure is checked weekly", "observation")
        assert {n["ref"] for n in memory.recall(pg, owner=OWNER)} == {told, seen}
    save()
    with scope.operation(pg, OWNER, granted=roles.values()):
        assert [n["ref"] for n in memory.recall(pg, owner=OWNER)] == [told]
        # so is the writing: the model has read the text before this one
        late = write("Name the units", "profile")
        with pytest.raises(api.Forbidden, match="basis unavailable"):
            write("The pressure is steady", "observation")
        assert {n["ref"] for n in memory.recall(pg, owner=OWNER)} == {told, late}
    # all three were drawn from the record: whatever text of it they name, they are forgotten with it
    assert {f"atm:{atom}" for atom in policy.impacted(pg, OWNER, [source.record_id])} == {told, seen, late}
    save(scope={"visibility": "private"})
    with scope.operation(pg, OWNER, granted=roles.values()):
        assert memory.recall(pg, owner=OWNER) == []


def test_the_records_of_a_note_told_before_0104_only_stood_beside_it(pg, migrations_before):
    with migrations_before("0104_memory_beside.sql"):
        db.prepare(pg, owner=OWNER)
        source, *notes = records.commit(pg, [records.Item("atom", note(x)) for x in ("Rope", "Be short", "Weekly")],
                                        agent=OWNER).revisions
        for made, purpose in zip(notes, ("profile", "agreement"), strict=True):
            pg.execute("INSERT INTO catalyst_memory_item(atom,owner,partition,purpose,known_basis) "
                       "VALUES (%s,%s,'linker',%s,true)", (made.record_id, OWNER, purpose))
            pg.execute("INSERT INTO catalyst_dependency(result_id,source_revision) VALUES (%s,%s)",
                       (made.record_id, source.revision_id))
    db.prepare(pg, owner=OWNER)
    told, agreed = notes
    assert dict(pg.execute("SELECT result_id, beside FROM catalyst_dependency").fetchall()) == {
        told.record_id: True, agreed.record_id: False}
    assert policy.impacted(pg, OWNER, [source.record_id]) == [agreed.record_id]


def test_revoking_consent_invalidates_only_this_owners_old_delegation(pg, store):
    db.prepare(pg, owner=OWNER)
    other = "person:other"
    policy.set_consent(pg, OWNER, True, 0)
    delegations = []
    for owner in (OWNER, other):
        with scope.operation(pg, owner, service=True):
            run = runs.start(pg, role="linker", client="codex", requested="example", interval_end=None)
            delegations.append((run, runs.issue_credential(pg, run)))
    policy.set_consent(pg, OWNER, False, 1)
    policy.set_consent(pg, OWNER, True, 2)
    (old, token), (still_valid, other_token) = delegations
    assert runs.principal(pg, token) is None
    with pytest.raises(api.Conflict, match="delegated policy has changed"):
        with scope.run_operation(pg, OWNER, old):
            memory.write(pg, store, None, "Stale action", owner=OWNER, sources=[])
    assert pg.execute("SELECT count(*) FROM catalyst_memory_item").fetchone()[0] == 0
    assert runs.principal(pg, other_token).run_id == still_valid
    with scope.run_operation(pg, other, still_valid):
        assert scope.current_step().owner == other


def test_a_tag_rename_of_a_source_keeps_the_memory_note(pg, store):
    """A rename changes a label: the note built on the record stays recalled (carried.pins), and back again."""
    from amemo import tags
    db.prepare(pg, owner=OWNER)
    roles = destinations.assignments(pg, OWNER)
    source = records.commit(pg, [records.Item("atom", {**note("Pump pressure"), "tags": ["pumps"]})], agent=OWNER,
                            crystal=roles["inbox"]).revisions[0]
    with scope.operation(pg, OWNER, granted=roles.values()):
        policy.set_consent(pg, OWNER, True, 0)
        # of a purpose that stands on the very text; a profile note would stay without the pins
        obs = memory.write(pg, store, None, "Check the gauge regularly", owner=OWNER, purpose="observation",
                           sources=[source.revision_id])
        assert [n["ref"] for n in memory.recall(pg, owner=OWNER)] == [obs["ref"]]
    for old, new in (("pumps", "насосы"), ("насосы", "pumps")):
        assert tags.rename(pg, old, new, agent=OWNER)["changed"] == 1
        with scope.operation(pg, OWNER, granted=roles.values()):
            assert [n["ref"] for n in memory.recall(pg, owner=OWNER)] == [obs["ref"]]
