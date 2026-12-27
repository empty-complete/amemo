"""Стадия проверки в обходе (план 2026-12-15, Р1, задача 9): после связей Каталист разбирает очередь порциями до
бюджета, самые старые первыми; повторный обход продолжает; выключенная настройка — ни одного запуска."""
import json
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from amemo import check, db, records, review
from amemo.check import Proposal
from amemo.maintenance import runner, runs, status, verify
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

    def __init__(self, kb, fail_verifier=False):
        self.kb, self.seen, self.fail = kb, [], fail_verifier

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
                return SimpleNamespace(state="failed", reason="timeout", stdout="", detail=None)
            for item in verify.queue(self.kb, principal=p)["items"]:
                if item["reason"] == "semantic":
                    verify.record(self.kb, principal=p, item=item["item"], outcome="confirmed", confidence=0.95,
                                  reason="Источник даёт то же значение.",
                                  place={"source": 0, "quote": "w0 = 0,30 кПа"})
                else:
                    verify.recommend(self.kb, principal=p, item=item["item"], recommendation="accept", sure=True,
                                     reason="Замечание не меняет смысла.")
        out = json.dumps({"modelUsage": {"claude-opus-5-5": {}}})
        return SimpleNamespace(state="done", reason=None, stdout=out, detail=None)


def go(kb, agent):
    with something_new():
        return runner.run_once(kb, {"PATH": "/usr/bin"}, spawn=agent, store=FakeStore(), executors=FakeExecutors(),
                               amemo=["amemo"])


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
    assert "This batch: up to 6 semantic items and up to 4 other items." in first
    assert out["verifier"]["handled"] == 15 and out["verifier"]["state"] == "done"
    assert counts(kb).get("auto_verified") == 9
    published = kb.execute("SELECT count(*) FROM catalyst_verdict WHERE state = 'published'").fetchone()[0]
    assert published == 6
    # статус обхода показывает ход стадии
    view = status.status(kb, {"PATH": "/usr/bin"}, executors=FakeExecutors(), windows=False)
    assert view["verification"]["last_handled"] == 15 and view["verification"]["open_semantic"] == 3
    assert {r["role"] for r in view["runs"]} >= {"verifier"}
    # следующий обход продолжает с оставшихся
    agent2 = Agent(kb)
    go(kb, agent2)
    assert counts(kb).get("auto_verified") == 12
    assert kb.execute("SELECT count(*) FROM catalyst_verdict WHERE state = 'published'").fetchone()[0] == 8


def test_turned_off_means_no_verifier_run(kb, store, docs):
    fill(kb, store, docs, semantic=3, warnings=0)
    runs.set_flags(kb, catalyst_verifies=False)
    agent = Agent(kb)
    out = go(kb, agent)
    assert [s["role"] for s in agent.seen] == ["linker", "reviewer"]
    assert out["verifier"]["reason"] == "verification_off" and counts(kb).get("auto_verified") is None


def test_a_failed_batch_stops_the_stage_and_changes_nothing(kb, store, docs):
    fill(kb, store, docs, semantic=12, warnings=0)
    agent = Agent(kb, fail_verifier=True)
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


def test_a_large_queue_in_chat_offers_a_pass_while_verification_is_on(kb):
    from amemo.agents import chat
    assert "start a pass so you check model drafts against their sources" in chat._large_queue_offer(kb)
    runs.set_flags(kb, catalyst_verifies=False)
    off = chat._large_queue_offer(kb)
    assert off.startswith("offer two actions: open the review queue, or turn on your record verification (off now)")
    assert "every verdict is shown as yours and the owner can undo it" in off


def test_off_by_default_a_pass_changes_no_status(pg, store, docs, monkeypatch):
    """После обновления проверка записей выключена: обход ничего не меняет в статусах, остаётся только предложение."""
    monkeypatch.setenv("AMEMO_PACKS", str(CHECK_PACK))
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    db.prepare(pg)
    runs.set_flags(pg, enabled=True)
    fill(pg, store, docs, semantic=3, warnings=2)
    before = counts(pg)
    agent = Agent(pg)
    out = go(pg, agent)
    assert [s["role"] for s in agent.seen] == ["linker", "reviewer"]
    assert out["verifier"]["reason"] == "verification_off" and counts(pg) == before
    assert pg.execute("SELECT count(*) FROM catalyst_verdict").fetchone()[0] == 0
    view = status.status(pg, {"PATH": "/usr/bin"}, executors=FakeExecutors(), windows=False)
    assert view["catalyst_verifies"] is False and view["verification"]["open_semantic"] == 3
