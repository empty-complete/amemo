import pytest

from amemo import api, crystals, db, visibility
from amemo.catalyst import scope
from amemo.ids import uuid7


OWNER = "person:ann"


def test_forbidden_beats_selection_and_empty_stays_empty():
    policy = {"a": "service", "b": "read", "c": "deny"}
    assert scope.effective(policy, policy, {"b", "c"}) == {"b"}
    assert scope.effective(policy, {"a"}, set()) == frozenset()
    assert scope.effective(policy, {"b"}, None, service=True) == frozenset()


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
    with scope.operation(pg, OWNER, selection=scope.Selection(atoms=frozenset()), service=True) as epoch:
        scope.bind_run(pg, run)
    with scope.run_operation(pg, OWNER, run):
        assert visibility.current_atoms() == frozenset()
        assert main in visibility.current()
    with pytest.raises(api.Forbidden):
        with scope.run_operation(pg, "person:other", run):
            pytest.fail("foreign run")
    with pytest.raises(api.Forbidden):
        with scope.run_operation(pg, OWNER, legacy):
            pytest.fail("unbound legacy run")
    scope.update(pg, OWNER, {"epoch": epoch, "crystal": str(main), "mode": "read", "priority": "auto"})
    with pytest.raises(api.Conflict):
        with scope.run_operation(pg, OWNER, run):
            pytest.fail("stale run")
