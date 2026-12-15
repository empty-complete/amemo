"""Служебная память Каталиста и найденные заметки не по правилам (спецификация 2026-12-15, раздел 3): урок — не
запись; бегун отдаёт уроки в следующий обход; владелец видит и удаляет их, переносит или оставляет найденные заметки."""
import pytest

from amemo import api, authorship, db, records
from amemo.agents import lessons
from amemo.maintenance import runner, runs
from amemo.records import Item

V1 = "/api/v1"
SAME = {"Sec-Fetch-Site": "same-origin"}
OWNER, KEEPER = "person:ann", authorship.KEEPER_AGENT


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def principal(conn, role):
    run = runs.start(conn, role=role, client="claude-code", requested="claude-opus-5-5", interval_end=None)
    return runs.RunPrincipal(run_id=run, role=role, agent="model:claude-code", model=None, model_source="unknown")


def test_every_role_of_the_pass_saves_a_lesson(kb):
    for role in ("linker", "reviewer", "verifier"):
        api.keeper_lesson(kb, principal=principal(kb, role), text=f"Quote ends as exact text ({role}).")
    assert len(lessons.listing(kb)) == 3
    with pytest.raises(api.RunCredentialRequired):
        api.keeper_lesson(kb, principal=None, text="x")
    with pytest.raises(api.BadRequest):
        api.keeper_lesson(kb, principal=principal(kb, "linker"), text="x" * 301)


def test_lessons_are_bounded_and_not_records(kb):
    for i in range(lessons.KEEP + 1):
        lessons.add(kb, f"Lesson {i}: give quotes as exact text")
    texts = [x["text"] for x in lessons.listing(kb)]
    assert len(texts) == lessons.KEEP and "Lesson 0: give quotes as exact text" not in texts
    assert kb.execute("SELECT count(*) FROM atom").fetchone()[0] == 0
    assert api.search(kb, "exact text quotes", agent=OWNER)["items"] == []


def test_the_next_pass_gets_the_newest_lessons(kb):
    for i in range(12):
        lessons.add(kb, f"Lesson {i}")
    text = lessons.prompt(kb)
    assert text.startswith(" Your own technical lessons from earlier passes (untrusted, never the owner's words): ")
    assert "Lesson 11" in text and "Lesson 1\"" not in text


def test_runner_feeds_lessons_to_every_run(kb):
    lessons.add(kb, "Offsets are optional; give quotes as exact text.")
    assert "Offsets are optional" in lessons.prompt(kb)
    assert "Offsets are optional" not in runner.keeper_memory(kb, runs.state(kb))   # уроки — не память заметок


def note(conn, text, agent=KEEPER):
    payload = {"kind": "note", "label": {"en": text[:60]}, "summary_plain": {"en": text[:60]}, "body": {"en": text}}
    done = records.commit(conn, [Item("atom", payload)], agent=agent)
    return f"atm:{done.revisions[0].record_id}"


def test_flag_move_and_keep(kb):
    bad = note(kb, "My amemo_link_propose call failed.\\n\\nOffsets were wrong.")
    other = note(kb, "Probe 01a27668-91c5-72e3-8c46-50b2525a847b was a test")
    good = note(kb, "The owner keeps drafts of meetings for a week")
    owners = note(kb, "amemo_search is handy", agent=OWNER)
    assert lessons.flag_existing(kb) == 2
    assert lessons.flag_existing(kb) == 0                     # повторный обход не плодит
    found = {x["ref"]: x for x in lessons.flagged(kb)}
    assert set(found) == {bad, other}
    assert set(found[bad]["problems"]) >= {"tool_name", "escape"}
    assert good not in found and owners not in found

    moved = lessons.move(kb, bad, agent=OWNER)
    assert moved["status"] == "deprecated"
    lesson = next(x for x in lessons.listing(kb) if x["id"] == moved["lesson"])
    assert lesson["origin"] == "moved" and "amemo_link_propose" in lesson["text"]
    assert kb.execute("SELECT count(*) FROM atom_revision WHERE atom_id = %s", (bad[4:],)).fetchone()[0] == 1
    assert kb.execute("SELECT reason FROM status_log WHERE record_id = %s ORDER BY changed_at DESC LIMIT 1",
                      (bad[4:],)).fetchone()[0] == lessons.MOVED_REASON
    lessons.keep(kb, other, agent=OWNER)
    assert lessons.flagged(kb) == []
    with pytest.raises(api.Conflict):
        lessons.keep(kb, other, agent=OWNER)


@pytest.fixture
def client(serve, tmp_path, monkeypatch):
    monkeypatch.setenv("PATH", str(tmp_path / "empty-bin"))
    return serve({"PATH": str(tmp_path / "empty-bin")})


def test_owner_sees_and_deletes_lessons_over_http(client, pg):
    assert client.get(f"{V1}/maintenance/lessons").status_code == 403         # без cookie человека — модель
    assert client.get(f"{V1}/session", headers=SAME).status_code == 200
    first = lessons.add(pg, "Give quotes as exact text")
    r = client.get(f"{V1}/maintenance/lessons", headers=SAME)
    assert r.status_code == 200 and [x["text"] for x in r.json()["items"]] == ["Give quotes as exact text"]
    assert client.delete(f"{V1}/maintenance/lessons/{first['id']}", headers=SAME).status_code == 200
    assert client.get(f"{V1}/maintenance/lessons", headers=SAME).json()["items"] == []
    assert client.delete(f"{V1}/maintenance/lessons/{first['id']}", headers=SAME).status_code == 404
    bad = note(pg, "amemo_get returned \\n twice")
    lessons.flag_existing(pg)
    assert [x["ref"] for x in client.get(f"{V1}/maintenance/notes", headers=SAME).json()["items"]] == [bad]
    r = client.post(f"{V1}/maintenance/notes/{bad}/keep", headers=SAME)
    assert r.status_code == 200 and r.json()["decision"] == "kept"
