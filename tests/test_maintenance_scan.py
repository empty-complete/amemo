"""The linker's server-side scan of the changed window: the checkpoint moves only after the whole window was paged."""
from datetime import timedelta

import pytest

from amemo import api, db, records
from amemo.maintenance import progress, runs, scan
from amemo.records import Item
from conftest import app_connect
from maintenance_support import cloud

OWNER = "person:ann"


@pytest.fixture
def kb(pg, monkeypatch, request):
    db.prepare(pg)
    if "safety_margin" not in request.node.name:
        monkeypatch.setattr(scan, "SAFETY", timedelta(0))    # notes written a moment ago are inside the window
    return pg


def write(conn, text):
    payload = {"kind": "fact", "label": {"en": text}, "summary_plain": {"en": text}}
    done = records.commit(conn, [Item("atom", payload)], agent=OWNER)
    return f"atm:{done.revisions[0].record_id}"


def now(conn):
    """The window end for these tests: the shared test database has other workers' open transactions, which
    would (correctly) hold window_end() back; window_end itself is tested below."""
    return conn.execute("SELECT clock_timestamp()").fetchone()[0]


def linker(conn, role="linker"):
    st = runs.state(conn)
    run = runs.start(conn, role=role, client="claude-code", requested="claude-opus-5-5",
                     interval_start=st["checkpoint"], interval_end=now(conn))
    return run, runs.principal(conn, runs.issue_credential(conn, run))


def page_all(conn, p, limit=2):
    seen, cursor, pages = [], None, 0
    while True:
        out = scan.changed(conn, p, cursor=cursor, limit=limit)
        pages += 1
        seen += [i["ref"] for i in out["items"]]
        if out["complete"]:
            return seen, pages
        cursor = out["next"]


def test_backfill_pages_through_every_active_atom(kb):
    refs = [write(kb, f"note {i}") for i in range(5)]
    run, p = linker(kb)
    first = scan.changed(kb, p, limit=2)
    assert len(first["items"]) == 2 and first["complete"] is False and first["next"]
    assert first["window"]["since"] is None
    assert runs.get(kb, run)["scan_complete_at"] is None
    seen, pages = page_all(kb, p)
    assert sorted(seen) == sorted(refs) and pages == 3
    assert runs.get(kb, run)["scan_complete_at"] is not None


def test_linker_done_without_scan_is_scan_incomplete(kb):
    write(kb, "a")
    run, _ = linker(kb)
    runs.finish(kb, run, state="done")
    row = runs.get(kb, run)
    assert row["state"] == "failed" and row["reason"] == "scan_incomplete"
    assert runs.state(kb)["checkpoint"] is None


def test_partial_scan_does_not_advance(kb):
    for i in range(3):
        write(kb, f"n{i}")
    run, p = linker(kb)
    scan.changed(kb, p, limit=2)
    runs.finish(kb, run, state="done")
    assert runs.get(kb, run)["reason"] == "scan_incomplete" and runs.state(kb)["checkpoint"] is None


def test_full_scan_advances_and_next_window_has_only_new_isolated_note(kb):
    write(kb, "old")
    run, p = linker(kb)
    page_all(kb, p)
    runs.finish(kb, run, state="done")
    end = runs.get(kb, run)["interval_end"]
    assert runs.state(kb)["checkpoint"] == end
    kb.execute("SELECT pg_sleep(0.01)")
    new = write(kb, "brand new note with no links")
    run2, p2 = linker(kb)
    seen, _ = page_all(kb, p2)
    assert seen == [new]


def test_a_record_of_a_connected_crystal_is_in_no_window(kb):
    """Catalyst does not change it, so no model is started to read it; the search still finds it."""
    theirs = write(kb, "theirs")
    cloud(kb, theirs)
    assert not scan.waiting(kb, None, now(kb))
    kb.execute("UPDATE remote SET token = '', sync_state = 'detached', state = 'removed'")
    assert not scan.waiting(kb, None, now(kb))                  # disconnected (remote.remove): the copy is guarded
    own = write(kb, "own")
    assert scan.waiting(kb, None, now(kb))
    _run, p = linker(kb)
    assert page_all(kb, p)[0] == [own]
    assert progress.progress(kb)["total"] == 1


def test_empty_window_is_complete_in_one_call(kb):
    run, p = linker(kb)
    out = scan.changed(kb, p)
    assert out["items"] == [] and out["complete"] and out["next"] is None
    runs.finish(kb, run, state="done")
    assert runs.get(kb, run)["state"] == "done"


def test_reviewer_and_closed_runs_cannot_scan(kb):
    _, p = linker(kb, role="reviewer")
    with pytest.raises(api.Forbidden):
        scan.changed(kb, p)
    run, p = linker(kb)
    runs.finish(kb, run, state="failed", reason="timeout")
    with pytest.raises(api.Forbidden):
        scan.changed(kb, p)


def test_stale_cursor_is_refused(kb):
    for i in range(5):
        write(kb, f"x{i}")
    _, p = linker(kb)
    first = scan.changed(kb, p, limit=2)
    scan.changed(kb, p, cursor=first["next"], limit=2)
    with pytest.raises(api.Conflict) as e:
        scan.changed(kb, p, cursor=first["next"], limit=2)
    assert e.value.code == "cursor_stale"


def test_limit_is_bounded(kb):
    _, p = linker(kb)
    with pytest.raises(api.BadRequest):
        scan.changed(kb, p, limit=0)
    with pytest.raises(api.BadRequest):
        scan.changed(kb, p, limit=201)


def test_linker_with_no_window_does_not_mark_a_scan_complete(kb):
    run, principal = linker(kb)
    kb.execute("UPDATE maintenance_run SET interval_end = NULL WHERE id = %s", (run,))
    with pytest.raises(api.Conflict) as error:
        scan.changed(kb, principal)
    assert error.value.code == "scan_window_missing"
    assert kb.execute("SELECT scan_complete_at FROM maintenance_run WHERE id = %s", (run,)).fetchone() == (None,)


def test_window_end_precedes_open_transactions(kb, dsn):
    other = app_connect(dsn)
    try:
        other.execute("SELECT 1")                       # opens a transaction (autocommit off)
        started = other.execute("SELECT now()").fetchone()[0]
        assert scan.window_end(kb) <= started
    finally:
        other.rollback()
        other.close()


def test_window_end_keeps_a_safety_margin(kb):
    now = kb.execute("SELECT clock_timestamp()").fetchone()[0]
    assert scan.window_end(kb) <= now - scan.SAFETY + timedelta(seconds=1)


def test_service_selection_runs_before_the_scan_page_limit(kb):
    from amemo import crystals, rights
    from amemo.catalyst import scope

    hidden = write(kb, "first and outside the service grant")
    chosen = crystals.create(kb, "Service", agent=OWNER)["id"]
    visible = write(kb, "second and available")
    crystals.move(kb, chosen, [visible], agent=OWNER)
    main = crystals.main_id(kb)
    rights.choose(kb, OWNER, "catalyst", seen=rights.version(kb, OWNER), crystal=main, mode="read")
    with scope.operation(kb, OWNER, service=True):
        _, principal = linker(kb)
        result = scan.changed(kb, principal, limit=1)
    assert [row["ref"] for row in result["items"]] == [visible]
    assert result["complete"] and result["next"] is None
    assert hidden not in repr(result)
