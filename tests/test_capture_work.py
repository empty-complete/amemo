"""New human revisions wake the linker even between scheduled passes, subject to the vault settings."""
from datetime import timedelta
from threading import Event

from amemo import api, db, records
from amemo.maintenance import runs, scan
from amemo.service.capture_work import next_capture


def note(text):
    label = {"en": text}
    return [{"target": "atom", "payload": {"ref": "@note", "kind": "note", "label": label,
                                           "summary_plain": label, "body": label, "basis": "author"}}]


def test_checkpoint_only_reopens_for_human_writes(pg, store, docs):
    db.prepare(pg)
    api.submit(pg, store, docs, agent="person:ann", proposals=note("First thought"))
    assert next_capture(pg) is None
    runs.set_flags(pg, enabled=True)
    old = next_capture(pg)
    assert old is not None
    pg.execute("UPDATE maintenance_state SET checkpoint = %s WHERE id = 1", (old,))
    records.commit(pg, [records.Item("atom", {"kind": "fact", "label": {"en": "Automatic"}})],
                   agent="model:assistant")
    assert next_capture(pg) is None
    runs.set_flags(pg, paused=True)
    api.submit(pg, store, docs, agent="person:ann", proposals=note("After pause"))
    assert next_capture(pg) is None
    runs.set_flags(pg, paused=False)
    assert next_capture(pg) > old


def test_http_capture_wakes_after_commit_without_waiting_for_timer(serve, pg, monkeypatch):
    from amemo.service import capture_work

    from amemo.catalyst import recovery, scope
    monkeypatch.setattr(recovery, "live", lambda: True)
    checked, processed = Event(), Event()
    calls = []
    real_next = capture_work.next_capture

    def observe(conn):
        result = real_next(conn)
        checked.set()
        return result

    def process(conn):
        calls.append(conn.execute("SELECT payload->'body'->>'en' FROM atom_current").fetchall())
        # A bare timestamp without a matching completed delegation is deliberately ignored.
        with scope.operation(conn, client.app.state.settings.agent, service=True):
            run = runs.start(conn, role="linker", client="codex", requested=None,
                             interval_end=scan.window_end(conn, lag=timedelta()))
            principal = runs.RunPrincipal(run_id=run, role="linker", agent="model:codex",
                                          model=None, model_source="unknown")
            with runs.run_operation(conn, run):
                scan.changed(conn, principal)
            assert runs.finish(conn, run, state="done") == ("done", None)
        processed.set()
        return {"result": "done"}

    monkeypatch.setattr(capture_work, "IDLE_SECONDS", 600)
    monkeypatch.setattr(capture_work, "next_capture", observe)
    client = serve()
    client.app.state.capture_pass = process
    assert checked.wait(5)
    assert client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"}).status_code == 200
    runs.set_flags(pg, enabled=True)
    body = {"proposals": note("A new thought"), "links": [], "client_key": "test-first-thought"}
    assert client.post("/api/v1/submit", json=body).status_code == 200
    assert processed.wait(10)
    assert calls == [[("A new thought",)]]
    checked.clear()
    replay = client.post("/api/v1/submit", json=body)
    assert replay.json()["replayed"] and checked.wait(5)
    assert real_next(pg) is None
    assert len(calls) == 1
