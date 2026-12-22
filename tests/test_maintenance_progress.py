"""GET /api/v1/maintenance/progress and maintenance.progress: what a running pass reads and proposes, for the crystal
owner's own interface (Catalyst's crystal and the progress line). Read-only, from what a pass already records."""
from datetime import timedelta

import pytest

from amemo import db, link_review, records
from amemo.maintenance import progress, runs, scan
from amemo.records import Item

OWNER = "person:ann"
V1 = "/api/v1"
SAME = {"Sec-Fetch-Site": "same-origin"}


@pytest.fixture
def kb(pg, monkeypatch):
    db.prepare(pg)
    monkeypatch.setattr(scan, "SAFETY", timedelta(0))
    return pg


def write(conn, key, text):
    done = records.commit(conn, [Item("atom", {
        "ref": f"@{key}", "kind": "fact", "key": key, "label": {"ru": key}, "summary_plain": {"ru": text},
        "body": {"ru": text}, "codes": []})], agent=OWNER)
    return done.refs[f"@{key}"]


def linker(conn):
    end = conn.execute("SELECT clock_timestamp()").fetchone()[0]
    run = runs.start(conn, role="linker", client="claude-code", requested="claude-opus-5-5",
                     interval_start=runs.state(conn)["checkpoint"], interval_end=end)
    return run, runs.principal(conn, runs.issue_credential(conn, run))


def quote(conn, ref, text):
    payload = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (ref.split(":", 1)[1],)).fetchone()[0]
    body = link_review.revision_text(payload)
    start = body.index(text)
    n = conn.execute("SELECT n FROM atom_current WHERE atom_id = %s", (ref.split(":", 1)[1],)).fetchone()[0]
    return {"ref": ref, "revision": n, "quote": text, "start": start, "end": start + len(text)}


def test_idle_says_nothing_runs(kb):
    out = progress.progress(kb)
    assert out["running"] is False and out["run"] is None and out["recent"] == [] and out["events"] == []


def test_linker_reports_its_window_position_and_the_titles_it_read(kb):
    refs = [write(kb, f"Запись {i}", f"Текст записи номер {i}") for i in range(5)]
    run, p = linker(kb)
    before = progress.progress(kb)
    assert before["running"] is True and before["phase"] == "reading" and before["run"]["role"] == "linker"
    assert before["seen"] == 0 and before["total"] == 5 and before["recent"] == []

    page = scan.changed(kb, p, limit=2)
    out = progress.progress(kb)
    assert out["seen"] == 2 and out["total"] == 5
    # the latest records read are exactly the page the linker got, oldest first, with their titles
    assert [i["ref"] for i in out["recent"]] == [i["ref"] for i in page["items"]]
    assert [i["label"] for i in out["recent"]] == ["Запись 0", "Запись 1"]

    scan.changed(kb, p, cursor=page["next"], limit=2)
    out = progress.progress(kb)
    assert out["seen"] == 4 and [i["label"] for i in out["recent"]][-2:] == ["Запись 2", "Запись 3"]
    assert {i["ref"] for i in out["recent"]} <= set(refs)


def test_a_proposal_is_an_event_with_the_record_it_touched(kb):
    q = write(kb, "Вопрос", "Где лежит ключ от склада?")
    a = write(kb, "Ответ", "Ключ от склада лежит у входа на гвозде.")
    run, p = linker(kb)
    scan.changed(kb, p, limit=10)
    link_review.propose(kb, principal=p, rel="answers", src=quote(kb, a, "у входа на гвозде"),
                        dst=quote(kb, q, "ключ от склада"), reason="answers where the key is",
                        rules_version="2026-12-04")
    out = progress.progress(kb)
    assert out["proposed"] == {"links": 1, "groups": 0, "other": 0, "verdicts": 0}
    (event,) = out["events"]
    assert event["outcome"] == "linked" and event["label"] in ("Ответ", "Вопрос") and event["at"]


def test_the_last_pass_keeps_the_linker_proposals_after_the_verify_stage(kb):
    q = write(kb, "Вопрос", "Где лежит ключ от склада?")
    a = write(kb, "Ответ", "Ключ от склада лежит у входа на гвозде.")
    run, p = linker(kb)
    scan.changed(kb, p, limit=10)
    link_review.propose(kb, principal=p, rel="answers", src=quote(kb, a, "у входа на гвозде"),
                        dst=quote(kb, q, "ключ от склада"), reason="answers where the key is",
                        rules_version="2026-12-04")
    runs.finish(kb, run, state="done")
    # the verify stage ran in several chunks after the linker
    for n in range(1, 4):
        chunk = runs.start(kb, role="verifier", client="claude-code", requested="claude-opus-5-5", interval_end=None,
                           flags=["semantic:1", "other:0", "stage:3"])
        runs.finish(kb, chunk, state="failed", reason="timeout")
        # each chunk may take up to 20 minutes: the pass ends more than 45 minutes after the linker
        kb.execute("UPDATE maintenance_run SET started_at = l.finished_at + make_interval(mins => 20 * %s - 20), "
                   "finished_at = l.finished_at + make_interval(mins => 20 * %s) "
                   "FROM maintenance_run l WHERE l.id = %s AND maintenance_run.id = %s", (n, n, run, chunk))
    kb.execute("UPDATE maintenance_state SET last_result = 'done', last_reasons = '[]', "
               "last_run_at = (SELECT finished_at FROM maintenance_run WHERE id = %s) + interval '61 minutes' "
               "WHERE id = 1", (run,))
    out = progress.progress(kb)
    assert out["running"] is False and out["last"]["proposed"]["links"] == 1


def test_only_the_owner_sees_titles(serve, tmp_path, monkeypatch):
    monkeypatch.setenv("PATH", str(tmp_path / "empty-bin"))
    c = serve({"PATH": str(tmp_path / "empty-bin")})
    # a request without the owner's same-origin session is an agent: no record titles for it
    assert c.get(f"{V1}/maintenance/progress").status_code == 403
    assert c.get(f"{V1}/session", headers=SAME).status_code == 200
    r = c.get(f"{V1}/maintenance/progress", headers=SAME)
    assert r.status_code == 200 and r.json()["running"] is False


def test_the_window_total_skips_records_whose_tag_was_renamed(kb):
    """scan.TEXT_TIME: a tag rename is not a change of the record, for the page, the total and the recall words."""
    from amemo import tags
    from amemo.maintenance import runner

    done = records.commit(kb, [Item("atom", {"kind": "fact", "label": {"ru": f"Запись {i}"}, "tags": ["t"],
                                             "summary_plain": {"ru": f"Текст {i}"}, "body": {"ru": f"Текст {i}"},
                                             "codes": []}) for i in range(3)], agent=OWNER)
    assert len(done.revisions) == 3
    kb.execute("UPDATE maintenance_state SET checkpoint = clock_timestamp() WHERE id = 1")
    assert tags.rename(kb, "t", "u", agent="person:ann")["changed"] == 3
    run, p = linker(kb)
    out = progress.progress(kb)
    assert out["total"] == 0
    assert scan.changed(kb, p, limit=10)["items"] == []
    assert runner._batch_query(kb, runs.state(kb)["checkpoint"]) == ""
