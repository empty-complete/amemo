"""A saved note with a request to Catalyst is read soon, whatever «Когда» says; without one no model is started."""
from contextlib import nullcontext
from types import SimpleNamespace

import pytest

from amemo import db
from amemo.agents.chat import ChatError
from amemo.catalyst import recovery
from amemo.maintenance import runs
from amemo.service import notes_work
from requests_support import OWNER, Model, head, say, write


@pytest.fixture
def work(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    db.prepare(pg)
    runs.set_flags(pg, enabled=True)
    runs.set_when(pg, "button")
    monkeypatch.setattr(recovery, "live", lambda: True)
    monkeypatch.setattr(notes_work, "QUIET", -1)                   # the last save is long ago
    model = Model(lambda note, data: [say("tag", "Поставь тег опоры", name="опоры")]
                  if "Поставь тег опоры" in note["text"] else [])
    state = SimpleNamespace(pool=SimpleNamespace(connection=lambda: nullcontext(pg)), notes_model=model,
                            settings=SimpleNamespace(agent=OWNER), provider=None, provider_chosen=True)
    made = notes_work.NotesWork(SimpleNamespace(state=state))
    made.model = model
    return made


def test_a_request_is_done_when_the_writing_stops_and_the_next_waits_five_minutes(work, pg, store, monkeypatch):
    note = write(pg, store, "Менять трос весной. Поставь тег опоры.")
    monkeypatch.setattr(notes_work, "QUIET", 30)
    assert 0 < work._step() <= notes_work.LOOK and work.model.seen == []       # somebody still writes
    monkeypatch.setattr(notes_work, "LATEST", -1)                              # but not for longer than three minutes
    work._step()
    assert head(pg, note)[1]["tags"] == ["опоры"] and len(work.model.seen) == 1
    write(pg, store, "Осмотр в марте. Поставь тег опоры.")
    assert work._step() > notes_work.LOOK and len(work.model.seen) == 1
    work.after = 0
    work._step()
    assert len(work.model.seen) == 2


def test_a_note_saved_after_the_rest_waits_like_the_first(work, pg, store, monkeypatch):
    write(pg, store, "Менять трос весной. Поставь тег опоры.")
    work._step()
    # that was five minutes ago, and the person writes again
    pg.execute("ALTER TABLE atom_revision DISABLE TRIGGER atom_revision_immutable")
    pg.execute("UPDATE atom_revision SET recorded_at = recorded_at - interval '5 minutes'")
    pg.execute("ALTER TABLE atom_revision ENABLE TRIGGER atom_revision_immutable")
    pg.execute("UPDATE maintenance_state SET requests_since = requests_since - interval '1 hour'")
    write(pg, store, "Осмотр в марте. Поставь тег опоры.")
    monkeypatch.setattr(notes_work, "QUIET", 30)
    work.after = 0
    work._step()
    assert len(work.model.seen) == 1
    monkeypatch.setattr(notes_work, "QUIET", -1)
    work._step()
    assert len(work.model.seen) == 2


def test_no_model_is_started_without_a_request_word_or_while_catalyst_is_off(work, pg, store):
    write(pg, store, "Трос меняли весной.")
    work._step()
    assert work.model.seen == [] and work.after == 0
    write(pg, store, "Осмотр в марте. Поставь тег опоры.")
    runs.set_flags(pg, paused=True)
    work._step()
    runs.set_flags(pg, paused=False, enabled=False)
    work._step()
    assert work.model.seen == []
    runs.set_flags(pg, enabled=True)
    work._step()
    assert [len(data["notes"]) for data in work.model.seen] == [2]             # the other note goes along


def test_a_failure_makes_the_next_try_wait_longer(work, pg, store, caplog):
    write(pg, store, "Осмотр в марте. Поставь тег опоры.")

    def broken(prompt, items):
        raise ChatError(503, "auth_required", "sign in")
    work.app.state.notes_model = broken
    waits = []
    for _ in range(2):
        before = notes_work.monotonic()
        work.after = 0
        work._step()
        waits.append(round((work.after - before) / notes_work.BETWEEN))
    assert waits == [2, 4]
    assert "auth_required" in caplog.text and "Осмотр" not in caplog.text
    work.app.state.notes_model, work.after = work.model, 0
    work._step()
    assert work.troubles == 0 and len(work.model.seen) == 1
