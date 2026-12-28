"""Стадия проверки в обходе (план 2026-12-15, Р1, задача 9): после связей Каталист сравнивает записи порциями до
бюджета, самые старые первыми; повторный обход продолжает; выключенная настройка — ни одного запуска."""
import json
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from amemo import check, db, records, review
from amemo.check import Proposal
from amemo.catalyst import recovery, resources
from amemo.maintenance import doubles, progress, runner, runs, status, verify
from catalyst_support import distinct
from check_support import CHECK_PACK
from test_maintenance_runner import FakeExecutors, FakeStore, something_new

PAGE2 = "Ветровой район II: w0 = 0,30 кПа"


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_PACKS", str(CHECK_PACK))
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setattr(review, "AUDIT_RATE", 0.0)
    monkeypatch.setattr(verify, "CHUNK", 10)
    db.prepare(pg)
    runs.set_flags(pg, enabled=True, catalyst_verifies=True)
    return pg


def fill(conn, store, docs, semantic=12, warnings=8):
    made = []
    for n in range(max(semantic, warnings)):
        body = distinct(n)
        result = check.submit(conn, store, docs, [Proposal("atom", body, None)], agent="model:writer")
        rec = result.records[0]
        if n >= semantic:
            conn.execute("UPDATE review_item SET state = 'obsolete', closed_at = now() WHERE record_id = %s",
                         (rec["record_id"],))
        if n < warnings:
            with conn.transaction():
                records._ensure_agent(conn, "person:ann")
                review.insert_item(conn, "atom", rec["record_id"], rec["revision_id"], "warning",
                                   changeset_id=result.changeset_id, details={}, agent="person:ann",
                                   at=datetime.now(timezone.utc))
        made.append(result)
    return made


class Agent:
    """Подставной Каталист: связыватель и рецензент ничего не делают, проверяющий отвечает на всю порцию."""

    def __init__(self, kb, fail_verifier=None, after=None):
        self.kb, self.seen, self.fail, self.after = kb, [], fail_verifier, after
        self.shown = []                                    # the progress at the start of each portion

    def __call__(self, argv, *, env, timeout, cwd=None):
        prompt = argv[2]
        role = ("verifier" if prompt.startswith("Review stage.") else
                "linker" if "amemo-link skill" in prompt else "reviewer")
        p = runs.principal(self.kb, env.get("AMEMO_RUN_CREDENTIAL"))
        self.seen.append({"role": role, "prompt": prompt})
        if role == "linker":
            from amemo.maintenance import scan
            cursor = None
            while not (page := scan.changed(self.kb, p, cursor=cursor, limit=200))["complete"]:
                cursor = page["next"]
        if role == "verifier":
            if self.fail:
                return SimpleNamespace(state="failed", reason=self.fail, stdout="", detail=None)
            self.shown.append((progress.progress(self.kb)["total"], progress.progress(self.kb)["seen"]))
            for item in verify.queue(self.kb, principal=p)["items"]:
                verify.record(self.kb, principal=p, item=item["item"], outcome="confirmed", confidence=0.95,
                              reason="Источник даёт то же значение.",
                              place={"source": 0, "quote": "w0 = 0,30 кПа"})
            if self.after:
                runs.set_flags(self.kb, **self.after)
        out = json.dumps({"modelUsage": {"claude-opus-5-5": {}}})
        return SimpleNamespace(state="done", reason=None, stdout=out, detail=None)


def go(kb, agent, **kwargs):
    with something_new():
        return runner.run_once(kb, {"PATH": "/usr/bin"}, spawn=agent, store=FakeStore(), executors=FakeExecutors(),
                               amemo=["amemo"], **kwargs)


def handled(kb) -> int:
    view = status.status(kb, {"PATH": "/usr/bin"}, executors=FakeExecutors(), windows=False)
    return view["verification"]["last_handled"]


def counts(conn):
    return dict(conn.execute("SELECT status, count(*) FROM atom GROUP BY status").fetchall())


def test_the_pass_works_through_the_queue_within_the_budget_and_continues(kb, store, docs):
    fill(kb, store, docs)
    runs.set_verify_budget(kb, 15)
    agent = Agent(kb)
    out = go(kb, agent)
    roles = [s["role"] for s in agent.seen]
    assert roles == ["linker", "reviewer", "verifier", "verifier"]
    first = next(s["prompt"] for s in agent.seen if s["role"] == "verifier")
    assert "This batch: up to 10 items." in first
    assert out["verifier"]["handled"] == 15 and out["verifier"]["state"] == "done"
    # самые старые первыми: у восьми первых записей пунктов по два — смысл и замечание
    assert counts(kb).get("auto_verified") == 8
    # статус обхода показывает ход стадии
    view = status.status(kb, {"PATH": "/usr/bin"}, executors=FakeExecutors(), windows=False)
    assert view["verification"]["last_handled"] == 15 and view["verification"]["open_semantic"] == 5
    assert {r["role"] for r in view["runs"]} >= {"verifier"}
    # следующий обход продолжает с оставшихся
    agent2 = Agent(kb)
    go(kb, agent2)
    assert counts(kb).get("auto_verified") == 12
    assert kb.execute("SELECT count(*) FROM review_item WHERE state IN ('queued', 'claimed')").fetchone()[0] == 0


def test_an_old_debt_is_compared_before_the_links(kb, store, docs, monkeypatch):
    """Много несравненных записей: сначала они, потом связи; ход и число разобранных — этого обхода, а не прошлого."""
    fill(kb, store, docs, warnings=0)
    monkeypatch.setattr(runner, "OLD_DEBT", 1)
    runs.set_verify_budget(kb, 10)
    agent = Agent(kb)
    out = go(kb, agent)
    assert [s["role"] for s in agent.seen] == ["verifier", "linker", "reviewer"]
    assert agent.shown == [(10, 0)] and out["verifier"]["handled"] == handled(kb) == 10
    agent = Agent(kb)
    go(kb, agent)
    assert [s["role"] for s in agent.seen] == ["verifier", "linker", "reviewer"]
    assert agent.shown == [(2, 0)] and handled(kb) == 2


def test_doubles_take_half_and_go_first(kb, store, docs):
    """A pair is two records of the budget: pairs get half of it, records all that is left. A program that cannot work
    is not started for the links after them."""
    fill(kb, store, docs, warnings=0)
    for surname in 2 * ("Абрамов", "Белов", "Волков", "Глебов", "Демин"):
        records.commit(kb, [records.Item("atom", {"kind": "person", "label": {"ru": f"{surname} К.Н."}})],
                       agent="model:writer")
    runs.set_verify_budget(kb, 12)
    agent = Agent(kb)
    out = go(kb, agent)
    assert [s["role"] for s in agent.seen] == ["verifier", "linker", "reviewer", "verifier"]
    assert [s["prompt"].startswith(doubles.STAGE) for s in agent.seen] == [True, False, False, False]
    assert agent.shown == [(3, 0), (6, 0)] and (out["doubles"]["handled"], out["verifier"]["handled"]) == (3, 6)
    assert handled(kb) == 6 and counts(kb)["superseded"] == 3
    agent = Agent(kb, fail_verifier="auth_required")
    out = go(kb, agent)
    assert ([s["role"] for s in agent.seen], out["result"], counts(kb)["superseded"]) == (["verifier"], "failed", 3)


def test_an_old_debt_takes_half_of_the_day_and_leaves_the_rest_to_the_links(kb, store, docs, monkeypatch):
    fill(kb, store, docs, warnings=0)
    monkeypatch.setattr(runner, "OLD_DEBT", 1)
    monkeypatch.setattr(verify, "CHUNK", 3)
    monkeypatch.setattr(recovery, "live", lambda: True)
    monkeypatch.setattr(recovery, "credential_live", lambda *_: True)
    monkeypatch.setattr(resources, "background_left", lambda *_: 5)
    agent = Agent(kb)
    go(kb, agent, scheduled=True)
    assert [s["role"] for s in agent.seen] == ["verifier", "verifier", "linker", "reviewer"]
    assert agent.shown == [(6, 0), (6, 3)]


@pytest.mark.parametrize("reason, roles, result", [
    ("auth_required", ["verifier"], "failed"), ("timeout", ["verifier", "linker", "reviewer"], "done")])
def test_a_program_that_cannot_work_is_started_once(kb, store, docs, monkeypatch, reason, roles, result):
    """Старый долг идёт первым: программа без входа не справится и со связями; истёкшее время им не мешает."""
    fill(kb, store, docs, warnings=0)
    monkeypatch.setattr(runner, "OLD_DEBT", 1)
    agent = Agent(kb, fail_verifier=reason)
    out = go(kb, agent)
    assert [s["role"] for s in agent.seen] == roles
    assert out["result"] == runs.state(kb)["last_result"] == result and reason in out["reasons"]


@pytest.mark.parametrize("change, result", [({"catalyst_verifies": False}, "done"), ({"paused": True}, "partial")])
def test_the_switches_are_read_again_before_each_portion(kb, store, docs, change, result):
    fill(kb, store, docs, warnings=0)
    agent = Agent(kb, after=change)
    out = go(kb, agent)
    assert [s["role"] for s in agent.seen] == ["linker", "reviewer", "verifier"]
    assert (out["result"], out["verifier"]["handled"]) == (result, 10)
    assert counts(kb).get("auto_verified") == 10                         # готовая порция остаётся


def test_one_record_is_compared_outside_of_the_passes(kb, store, docs):
    """«Перепроверить»: один запуск ради одной записи, хотя сверка выключена; обходом он не считается."""
    made = fill(kb, store, docs, semantic=3, warnings=0)
    go(kb, Agent(kb, fail_verifier="timeout"))
    runs.set_flags(kb, catalyst_verifies=False)
    before = runs.state(kb)
    ref = f"atm:{made[2].records[0]['record_id']}"
    item = verify.ask(kb, ref, agent="person:ann")["item"]
    agent = Agent(kb)
    out = runner.compare_one(kb, {"PATH": "/usr/bin"}, item, spawn=agent, executors=FakeExecutors())
    assert (out["state"], [s["role"] for s in agent.seen], agent.shown) == ("done", ["verifier"], [(None, 0)])
    assert kb.execute("SELECT id FROM atom WHERE status = 'auto_verified'").fetchall() == [
        (made[2].records[0]["record_id"],)]
    after = runs.state(kb)
    assert all(after[k] == before[k] for k in ("last_run_at", "last_result", "last_success", "checkpoint"))
    assert handled(kb) == 0
    with runs.lease(kb, holder="another"):
        assert runner.compare_one(kb, {"PATH": "/usr/bin"}, item, spawn=agent, executors=FakeExecutors(),
                                  holder="me")["reason"] == "lease_held"


def test_turned_off_means_no_verifier_run(kb, store, docs):
    fill(kb, store, docs, semantic=3, warnings=0)
    runs.set_flags(kb, catalyst_verifies=False)
    agent = Agent(kb)
    out = go(kb, agent)
    assert [s["role"] for s in agent.seen] == ["linker", "reviewer"]
    assert out["verifier"]["reason"] == "verification_off" and counts(kb).get("auto_verified") is None


def test_a_failed_batch_stops_the_stage_and_changes_nothing(kb, store, docs):
    fill(kb, store, docs, semantic=12, warnings=0)
    agent = Agent(kb, fail_verifier="timeout")
    out = go(kb, agent)
    assert [s["role"] for s in agent.seen].count("verifier") == 1
    assert out["verifier"]["state"] == "failed" and "timeout" in out["reasons"]
    assert counts(kb).get("auto_verified") is None
    assert kb.execute("SELECT count(*) FROM review_item WHERE state = 'claimed'").fetchone()[0] == 0


def test_no_work_no_run(kb):
    agent = Agent(kb)
    out = go(kb, agent)
    assert [s["role"] for s in agent.seen] == ["linker", "reviewer"]
    assert out["verifier"]["reason"] == "nothing_to_verify"
    assert out["tidied"] == {"doubts": 0, "changed": 0, "refuted": 0, "drafts": 0, "doubles": 0}
    assert "tidied" not in go(kb, agent)


def test_with_comparing_off_a_pass_changes_no_status(pg, store, docs, monkeypatch):
    """Проверку записей выключили: обход ничего не меняет в статусах."""
    monkeypatch.setenv("AMEMO_PACKS", str(CHECK_PACK))
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    db.prepare(pg)
    runs.set_flags(pg, enabled=True, catalyst_verifies=False)
    fill(pg, store, docs, semantic=3, warnings=2)
    before = counts(pg)
    agent = Agent(pg)
    out = go(pg, agent)
    assert [s["role"] for s in agent.seen] == ["linker", "reviewer"]
    assert out["verifier"]["reason"] == "verification_off" and counts(pg) == before
    assert pg.execute("SELECT count(*) FROM catalyst_verdict").fetchone()[0] == 0
    view = status.status(pg, {"PATH": "/usr/bin"}, executors=FakeExecutors(), windows=False)
    assert view["catalyst_verifies"] is False and view["verification"]["open_semantic"] == 5
