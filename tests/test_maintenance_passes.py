"""GET /api/v1/maintenance/passes and maintenance.passes: «Журнал», one row for a pass and what came out of it."""
from datetime import datetime, timedelta

from test_catalyst_usage import SILENT, add
from test_maintenance_progress import SAME, V1, kb  # noqa: F401 — kb is a fixture

from amemo.catalyst import done, spending
from amemo.ids import uuid7
from amemo.maintenance import passes, runs


def one(conn, mark, hours, *, role="linker", state="done", reason=None, flags=()):
    """A run of ten minutes that began so many hours ago."""
    run = runs.start(conn, role=role, client="claude-code", requested="claude-opus-5-5", interval_end=None,
                     flags=[f"pass:{mark}", *flags])
    begin = spending.now() - timedelta(hours=hours)
    conn.execute("UPDATE maintenance_run SET state = %s, reason = %s, started_at = %s, finished_at = %s WHERE id = %s",
                 (state, reason, begin, None if state == "running" else begin + timedelta(minutes=10), run))
    return run


def test_a_pass_is_one_row_with_what_it_did_and_its_tokens(kb, monkeypatch):  # noqa: F811
    first, second, third, fourth = (str(uuid7()) for _ in range(4))
    linker = one(kb, first, 50)
    one(kb, first, 49.5, role="reviewer")
    one(kb, second, 30, state="skipped", reason=runs.STOPPED, flags=("empty",))
    one(kb, third, 10, state="skipped", reason="auth_required")
    one(kb, fourth, 5, state="skipped", reason="links_weekly", flags=("empty",))
    add(kb, 49.9, ref_kind="pass", ref=linker)                           # 460 tokens
    add(kb, 49.2, ref_kind="pass", ref=first, purpose="tidy", **SILENT)
    now = spending.now()
    monkeypatch.setattr(done, "_things", lambda *_args, **_more: [
        (group, uuid7(), now - timedelta(hours=hours), uuid7())
        for group, hours in (("linked", 49.4), ("linked", 49.8), ("merged", 50.01), ("typos", 40))])

    rows = passes.passes(kb)

    assert [r["id"] for r in rows] == [fourth, third, second, first]
    assert [(r["result"], r["reason"]) for r in rows] == [
        ("done", None), ("failed", "auth_required"), ("stopped", None), ("done", None)]
    assert rows[3]["groups"] == [{"group": "linked", "n": 2}, {"group": "merged", "n": 1}]
    assert (rows[3]["tokens"], rows[3]["partial"]) == (460, True)
    assert rows[2]["groups"] == [] and rows[2]["tokens"] is None
    one(kb, str(uuid7()), 1, state="running")
    assert passes.passes(kb) == rows                                     # what still goes on is not in the log


def test_the_notes_read_before_the_first_run_belong_to_their_own_pass(kb, monkeypatch):  # noqa: F811
    first, second = str(uuid7()), str(uuid7())
    one(kb, first, 30)
    add(kb, 6, ref_kind="pass", ref=second, purpose="requests")          # 460 tokens, an hour before its first run
    one(kb, second, 5)
    now = spending.now()
    monkeypatch.setattr(done, "_things", lambda *_args, **_more: [
        ("linked", uuid7(), now - timedelta(hours=hours), uuid7()) for hours in (12, 6)])
    late, early = passes.passes(kb)
    assert (early["tokens"], early["groups"]) == (None, [])
    assert (late["tokens"], late["groups"]) == (460, [{"group": "linked", "n": 1}])
    lasted = [datetime.fromisoformat(r["finished_at"]) - datetime.fromisoformat(r["started_at"]) for r in (late, early)]
    assert [round(time.total_seconds() / 60) for time in lasted] == [70, 10]


def test_a_pass_that_could_not_begin_is_told_and_one_that_waits_is_not(kb):  # noqa: F811
    assert passes.passes(kb) == []
    runs.set_result(kb, "refused", ["agent_not_connected"])
    row, = passes.passes(kb)
    assert (row["id"], row["result"], row["reason"]) == (None, "failed", "agent_not_connected")
    runs.set_result(kb, "skipped", ["week_share"])
    assert passes.passes(kb) == []


def test_only_the_owner_reads_the_log(serve):
    client = serve()
    assert client.get(f"{V1}/maintenance/passes").status_code == 403
    client.get(f"{V1}/session", headers=SAME)
    assert client.get(f"{V1}/maintenance/passes", headers=SAME).json() == {"items": []}
