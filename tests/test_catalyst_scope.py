import pytest

from amemo import api, crystals, db, rights, visibility
from amemo.catalyst import policy, scope
from amemo.ids import uuid7


OWNER = "person:ann"


def test_forbidden_beats_selection_and_empty_stays_empty():
    policy = {"a": "service", "b": "read", "c": "deny"}
    assert scope.effective(policy, policy, {"b", "c"}) == {"b"}
    assert scope.effective(policy, {"a"}, set()) == frozenset()
    assert scope.effective(policy, {"b"}, None, service=True) == frozenset()


@pytest.mark.parametrize("owner", [None, "", "model:claude-code"])
def test_no_trusted_owner_reads_no_crystal(owner):
    with pytest.raises(ValueError, match="trusted owner"):
        policy.readable(None, owner)


def test_nested_atom_selection_and_preserved_refs_are_not_read_grants():
    first, second = uuid7(), uuid7()
    with visibility.using([first], atoms=[first]):
        visibility.keep([second])
        assert str(second) not in visibility.sql("a")
        assert str(second) in visibility.sql("a", preserving=True)
        with visibility.using([second], atoms=[second]):
            assert visibility.current() == visibility.current_atoms() == frozenset()
        assert visibility.current() == visibility.current_atoms() == {first}
    assert visibility.current() is visibility.current_atoms() is None


def test_run_binding_cannot_expand_or_survive_revocation(pg):
    db.prepare(pg)
    main = crystals.main_id(pg)
    run, legacy = uuid7(), uuid7()
    for rid in (run, legacy):
        pg.execute("INSERT INTO maintenance_run(id,role,client,flags,state) VALUES (%s,'linker','codex','{}','running')",
                   (rid,))
    with scope.operation(pg, OWNER, selection=scope.Selection(atoms=frozenset()), service=True):
        scope.bind_run(pg, run)
    initial = scope.settings(pg, OWNER)
    edited = scope.update(pg, OWNER, {"version": initial["version"], "crystal": str(main), "priority": "high"})
    assert edited["version"] == initial["version"] + 1
    assert edited["epoch"] == initial["epoch"]
    with scope.run_operation(pg, OWNER, run):
        assert visibility.current_atoms() == frozenset()
        assert main in visibility.current()
    with pytest.raises(api.Forbidden):
        with scope.run_operation(pg, "person:other", run):
            pytest.fail("foreign run")
    with pytest.raises(api.Forbidden):
        with scope.run_operation(pg, OWNER, legacy):
            pytest.fail("unbound legacy run")
    rights.choose(pg, OWNER, "catalyst", seen=scope.settings(pg, OWNER)["version"], crystal=main, mode="read")
    with pytest.raises(api.Conflict):
        with scope.run_operation(pg, OWNER, run):
            pytest.fail("stale run")


def test_selection_limits_lookup_graph_private_fields_and_fragment(pg):
    from amemo import lookup, recipes, records
    from amemo.agents import chat

    db.prepare(pg)
    other = crystals.create(pg, "Other", agent=OWNER)["id"]
    payload = {"kind": "note", "label": {"en": "One"}, "body": {"en": "prefix quotation suffix"}}
    visible = records.commit(pg, [records.Item("atom", payload)], agent=OWNER).revisions[0]
    hidden = records.commit(pg, [records.Item("atom", {**payload, "label": {"en": "Hidden"}})],
                            agent=OWNER, crystal=other).revisions[0]
    a, b = f"atm:{visible.record_id}", f"atm:{hidden.record_id}"
    records.commit(pg, [], [{"src": a, "dst": b, "rel": "see_also"}], agent=OWNER)
    selection = scope.Selection(atoms=frozenset({visible.record_id}))
    with scope.operation(pg, OWNER, selection=selection) as epoch:
        assert lookup.get(pg, "atom", hidden.record_id) is None
        assert lookup.history(pg, "atom", b) == []
        assert set(lookup.labels(pg, [a, b])) == {a}
        assert lookup.links(pg, visible.record_id) == []
        assert lookup.list_records(pg, limit=1)["total"] == 1
        graph = recipes.overview(pg, limit=1)
        assert [node["ref"] for node in graph["nodes"]] == [a]
        assert graph["total"] == 1 and graph["nodes"][0]["degree"] == 0
        assert graph["edges"] == []
        totals = chat._statistics(pg)
        assert totals["atoms"] == 1 and totals["links"] == 0
        fragment = scope.Fragment(visible.record_id, visible.revision_id, "en", 7, 16)
        with scope.fragment_operation(pg, OWNER, fragment, epoch=epoch) as quote:
            assert quote == {"atom": str(visible.record_id), "revision": str(visible.revision_id), "text": "quotation"}
            with scope.operation(pg, OWNER):
                assert lookup.get(pg, "atom", a) is None
                assert chat._statistics(pg)["atoms"] == 0
    assert lookup.get(pg, "atom", b)["label"] == {"en": "Hidden"}


def test_only_authenticated_owner_can_change_the_policy_and_epoch_survives_restart(serve):
    import contract

    path, rights_path = "/api/v1/catalyst/policy", "/api/v1/rights"
    client = serve()
    assert client.get(path).status_code == 403
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"})
    initial = contract.check(client.get(path), "/catalyst/policy", "get")
    crystal = initial["crystals"][0]["crystal"]
    sooner = {"crystal": crystal, "version": initial["version"], "priority": "high"}
    closed = {"crystal": crystal, "version": initial["version"] + 1, "who": "catalyst", "mode": "deny"}
    for where, change in ((path, sooner), (rights_path, closed)):
        assert client.put(where, json=change, headers={"X-Amemo-Agent": "model:local"}).status_code == 403
    assert contract.check(client.put(path, json=sooner), "/catalyst/policy", "put")["epoch"] == initial["epoch"]
    assert client.put(path, json=sooner).status_code == 409
    contract.check(client.put(rights_path, json=closed), "/rights", "put")
    assert client.put(rights_path, json=closed).status_code == 409
    saved = contract.check(client.get(path), "/catalyst/policy", "get")
    assert saved["epoch"] == initial["epoch"] + 1
    restarted = serve()
    restarted.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"})
    assert restarted.get(path).json() == saved
    assert next(r for r in saved["crystals"] if r["crystal"] == crystal)["effective"] == "deny"


def test_explicit_self_revocation_commits_and_closes_every_enclosing_step(pg):
    db.prepare(pg)
    with scope.operation(pg, OWNER) as epoch:
        with scope.operation(pg, OWNER):
            assert scope.revoke(pg, OWNER) == epoch + 1
        assert visibility.current() == visibility.current_atoms() == frozenset()
        with pytest.raises(api.Conflict):
            with scope.operation(pg, OWNER):
                pytest.fail("self-revoked scope")
    assert scope.policy_for(pg, OWNER)[1] == epoch + 1


def test_historical_revision_and_unpinned_transitive_inputs_remain_scoped(pg):
    from amemo import lookup, records

    db.prepare(pg)

    def save(label, *, sources=(), record=None):
        payload = {"kind": "note", "label": {"en": label}, "body": {"en": label},
                   "derived_from": [f"atm:{item.record_id}" for item in sources]}
        item = records.Item("atom", payload, record_id=record.record_id if record else None)
        return records.commit(pg, [item], agent=OWNER).revisions[0]

    root = save("private input")
    first = save("dependent excerpt", sources=[root])
    leaf = save("transitive excerpt", sources=[first])
    save("independent revision", record=first)
    selection = scope.Selection(atoms=frozenset({first.record_id, leaf.record_id}))
    with scope.operation(pg, OWNER, selection=selection):
        assert lookup.get(pg, "atom", leaf.record_id) is None
        rows = lookup.history(pg, "atom", first.record_id)
        assert [row["payload"]["label"]["en"] for row in rows] == ["independent revision"]
