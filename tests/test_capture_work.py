"""New human revisions wake the linker even between scheduled passes, subject to the vault settings."""
import uuid
from datetime import timedelta
from threading import Event
from types import SimpleNamespace

import pytest

from amemo import api, db, records, updates
from amemo.maintenance import runs, scan
from amemo.service.capture_work import child_env, next_capture
from maintenance_support import cloud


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


def test_a_text_of_a_connected_crystal_wakes_no_pass(pg, store, docs):
    db.prepare(pg)
    runs.set_flags(pg, enabled=True)
    api.submit(pg, store, docs, agent="person:ann", proposals=note("A thought of a colleague"))
    assert next_capture(pg) is not None
    [(atom,)] = pg.execute("SELECT id FROM atom").fetchall()
    cloud(pg, f"atm:{atom}")
    assert next_capture(pg) is None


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
    db.prepare(pg)
    runs.set_when(pg, "now")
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


@pytest.fixture
def work(pg, monkeypatch):
    """The scheduler of an open app over this base; passes — how often it began one."""
    from contextlib import nullcontext

    from amemo.catalyst import recovery
    from amemo.service.capture_work import CaptureWork
    db.prepare(pg)
    monkeypatch.setattr(recovery, "live", lambda: True)
    passes = []

    def run(conn):
        passes.append(1)
        runs.set_result(conn, "done")
        return {"result": "done"}

    state = SimpleNamespace(pool=SimpleNamespace(connection=lambda: nullcontext(pg)), activity=updates.Activity(),
                            settings=SimpleNamespace(agent="person:ann"), capture_pass=run)
    made = CaptureWork(SimpleNamespace(state=state))
    made.cleaned, made.passes = True, passes
    return made


def test_the_pass_of_the_day_waits_for_a_calm_minute_and_comes_once(work, pg, store, docs, monkeypatch):
    work._step()
    assert work.passes == []                                             # off
    runs.set_flags(pg, enabled=True)
    api.submit(pg, store, docs, agent="person:ann", proposals=note("A thought"))
    work._step()
    assert work.passes == []                                             # the service has just started
    monkeypatch.setattr(work.app.state.activity, "calm_for", lambda seconds: seconds == 60)
    work._step()
    api.submit(pg, store, docs, agent="person:ann", proposals=note("Another thought"))
    work._step()
    assert work.passes == [1]                                            # a saved record does not wake it
    runs.set_when(pg, "button")
    pg.execute("UPDATE maintenance_state SET last_run_at = now() - interval '30 days' WHERE id = 1")
    work._step()
    assert work.passes == [1]


def test_a_switched_off_linker_leaves_only_the_pass_of_the_day(work, pg, store, docs, monkeypatch):
    from amemo.catalyst import resources
    runs.set_flags(pg, enabled=True)
    runs.set_when(pg, "now")
    api.submit(pg, store, docs, agent="person:ann", proposals=note("A thought"))
    owner = resources.owner_of(pg, "person:ann")
    pg.execute("INSERT INTO catalyst_team (owner) VALUES (%s)", (owner,))
    pg.execute("INSERT INTO catalyst_role_state (owner, role_id, archived) VALUES (%s, 'linker', true)", (owner,))
    work._step()
    assert work.passes == []                         # a pass would leave the text unread and be woken by it again
    monkeypatch.setattr(work.app.state.activity, "calm_for", lambda seconds: True)
    work._step()
    work._step()
    assert work.passes == [1]
    pg.execute("UPDATE catalyst_role_state SET archived = false")
    work._step()
    assert work.passes == [1, 1]                     # switched on again he goes to what was left


def test_nothing_starts_while_the_week_is_full(work, pg, monkeypatch):
    from amemo.catalyst import ceiling
    from amemo.maintenance import executors
    runs.set_flags(pg, enabled=True)
    monkeypatch.setattr(work.app.state.activity, "calm_for", lambda seconds: True)
    monkeypatch.setattr(executors, "available", lambda *a, **k: None)
    monkeypatch.setattr(ceiling, "held", lambda conn, client, model: {"reason": "week_full"})
    work._step()
    assert work.passes == []
    monkeypatch.setattr(ceiling, "held", lambda conn, client, model: None)
    work._step()
    assert work.passes == [1]


def test_a_stopped_pass_is_not_begun_again_by_what_it_left(pg, store, docs):
    db.prepare(pg)
    runs.set_flags(pg, enabled=True)
    api.submit(pg, store, docs, agent="person:ann", proposals=note("Left unread"))
    runs.set_result(pg, "partial", ["stopped"])
    assert next_capture(pg) is None
    api.submit(pg, store, docs, agent="person:ann", proposals=note("Saved after it"))
    assert next_capture(pg) is not None


def test_what_a_person_takes_back_wakes_no_pass(pg, store, docs):
    db.prepare(pg)
    runs.set_flags(pg, enabled=True)
    first = api.submit(pg, store, docs, agent="person:ann", proposals=note("The rope is old"))["records"][0]
    new = {"en": "The rope is new"}
    done = records.commit(pg, [records.Item("atom", {"kind": "note", "label": new, "body": new, "basis": "author"},
                                            record_id=uuid.UUID(first["record_id"]))], agent="model:assistant")
    pg.execute("UPDATE maintenance_state SET checkpoint = now() WHERE id = 1")
    api.revert_changeset(pg, done.changeset_id, agent="person:ann")
    assert pg.execute("SELECT payload->'body'->>'en' FROM atom_current").fetchone() == ("The rope is old",)
    assert next_capture(pg) is None


def test_the_pass_gets_documents_only_when_the_service_has_a_folder(tmp_path):
    from amemo import settings as settings_

    base = {"HOME": str(tmp_path), "AMEMO_DSN": "postgresql://x@localhost/x", "AMEMO_DATA": str(tmp_path / "objects")}
    without = settings_.load(base)
    assert without.docs is None
    env = child_env(without, {"AMEMO_DOCS": "/somewhere/else", "PATH": "/bin"}, "http://127.0.0.1:8767")
    assert "AMEMO_DOCS" not in env and env["PATH"] == "/bin"
    docs = tmp_path / "docs"
    env = child_env(settings_.load({**base, "AMEMO_DOCS": str(docs)}), {}, "http://127.0.0.1:8767")
    assert env["AMEMO_DOCS"] == str(docs) and env["AMEMO_DATA"] == str(tmp_path / "objects")
