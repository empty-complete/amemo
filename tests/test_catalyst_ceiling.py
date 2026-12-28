"""The part of the weekly limit that the passes nobody asked for may take («Не больше за неделю»)."""
from datetime import timedelta

import pytest

from amemo.agents import accounts, chat
from amemo.catalyst import spending
from amemo.catalyst.ceiling import held
from amemo.ids import uuid7
from amemo.maintenance import runs
from amemo.maintenance.executors import Result, Usage
from requests_support import OWNER, Model, write
from test_catalyst_usage import MINE, SILENT, add, read
from test_maintenance_runner import SAME_CLI, go, kb  # noqa: F401 — kb is a fixture

OPUS = ("claude-code", "claude-opus-5-5")


@pytest.fixture(autouse=True)
def account(monkeypatch):
    monkeypatch.setattr(spending, "account", lambda *_: MINE)


def priced(conn):
    """The week before: 4 points for a run of 1420, five times."""
    for n in range(5):
        read(conn, 200 - 2 * n, 4 * n, left=-68)
        add(conn, 199.5 - 2 * n)
        read(conn, 199 - 2 * n, 4 * n + 4, left=-68)


def test_the_part_of_the_passes_is_held_only_where_it_can_be_told(kb):  # noqa: F811
    priced(kb)
    read(kb, 10, 10)
    add(kb, 9, ref_kind="pass", ref=uuid7(), weight=4000, asked=True)
    read(kb, 8, 30)
    assert held(kb, *OPUS) is None                                       # 11 points, but the person asked for them
    kb.execute("UPDATE model_run SET asked = false")
    found = held(kb, *OPUS)
    assert found["reason"] == "week_share" and found["until"] > spending.now() + timedelta(hours=99)
    for share in (20, None):                                             # a higher ceiling, or none
        runs.set_week_share(kb, share)
        assert held(kb, *OPUS) is None
    runs.set_week_share(kb, 10)
    add(kb, 8.5, ref_kind="pass", ref=uuid7(), state="failed", reason="cancelled", **SILENT)
    assert held(kb, *OPUS)                      # a stopped run tells no tokens, the others count as before
    kb.execute("DELETE FROM model_run WHERE ref IS NULL")
    assert held(kb, *OPUS) is None              # no price yet: 20 points may as well be the work of other programs


def test_the_rest_of_a_full_week_is_the_persons(kb):  # noqa: F811
    runs.set_week_share(kb, None)
    read(kb, 3, 95, left=-1)                                             # that week is over
    read(kb, 2, 95, kind="model", scope="Fable 5", minutes=None)         # a limit of another model
    read(kb, 1, 89)
    assert held(kb, *OPUS) is None
    read(kb, 0, 90)
    assert held(kb, *OPUS)["reason"] == "week_full"
    assert held(kb, "claude-api", "claude-opus-5-5") is None             # an own key has no week
    accounts.add(kb, "claude", "Mine", "fixture-key")             # and Claude Code runs on one now
    assert held(kb, *OPUS) is None


def test_only_the_pass_nobody_asked_for_waits(kb, monkeypatch):  # noqa: F811
    from amemo.catalyst import recovery
    from amemo.maintenance import status
    from test_maintenance_runner import FakeExecutors

    monkeypatch.setattr(recovery, "live", lambda: True)
    monkeypatch.setattr(recovery, "credential_live", lambda *_: True)
    read(kb, 0, 90)
    out, spawn, _ = go(kb, SAME_CLI, scheduled=True)
    assert spawn.seen == [] and (out["result"], out["reasons"]) == ("skipped", ["week_full"])
    told = status.status(kb, {"PATH": "/usr/bin", "HOME": "/nonexistent"}, executors=FakeExecutors(), windows=False)
    assert told["held"]["reason"] == "week_full" and told["held"]["until"]
    out, spawn, _ = go(kb, SAME_CLI)
    assert out["result"] == "done" and len(spawn.seen) == 2


def test_the_notes_a_pass_reads_count_in_its_part_of_the_week(kb, store, monkeypatch):  # noqa: F811
    from amemo.catalyst import recovery

    notes = Model()

    def answer(client, model, prompt, _env, **_more):                    # 2000 of weight: 5.6 points
        spending.note(client, model, spending.now(), Result("done", None, usage=Usage(0, 0, 0, 100)))
        return notes(prompt, 1)

    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setattr(chat, "completion", answer)
    monkeypatch.setattr(recovery, "live", lambda: True)
    monkeypatch.setattr(recovery, "credential_live", lambda *_: True)
    priced(kb)
    read(kb, 10, 10)
    add(kb, 9, ref_kind="pass", ref=uuid7(), weight=2000)
    read(kb, 8, 30)
    write(kb, store, "Менять трос весной.")
    out, spawn, _ = go(kb, SAME_CLI, owner=OWNER)
    assert out["requests"]["read"] == 1 and len(spawn.seen) == 2
    assert held(kb, *OPUS) is None                                       # the person started this pass
    write(kb, store, "Осмотр опор в марте.")
    out, spawn, _ = go(kb, SAME_CLI, owner=OWNER, scheduled=True)
    assert out["requests"] == {"state": "done", "reason": None, "read": 1}
    assert spawn.seen == [] and (out["result"], out["reasons"]) == ("skipped", ["week_share"])
    assert kb.execute("SELECT asked, ref_kind FROM model_run WHERE purpose = 'requests' ORDER BY started_at, id"
                      ).fetchall() == [(True, "pass"), (False, "pass")]
    # and it is told whose they are: the pass whose runs came after them
    assert kb.execute("SELECT count(DISTINCT m.id) FROM model_run m JOIN maintenance_run r "
                      "ON 'pass:' || m.ref::text = ANY(r.flags) WHERE m.purpose = 'requests'").fetchone() == (1,)
