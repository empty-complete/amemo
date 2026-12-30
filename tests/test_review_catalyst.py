"""Правила очереди для Каталиста (спецификация 2026-12-15, раздел 1; план, Р2 и Р3): модель не проверяет запись,
исходный автор которой она сама; вне своего обхода решает только смысловую причину, в обходе — всё, что сравнивают с
источником; вопрос человеку не решает никогда; опровержение записи не отклоняет: о словах человека оно спрашивает его,
запись программы помечает."""
from datetime import datetime, timezone

import pytest

from amemo import authorship, check, db, records, review
from amemo.check import Proposal
from check_support import CHECK_PACK, PDF, atom, source_pdf
from maintenance_support import run_id

AUTHOR = "model:writer"
KEEPER = authorship.KEEPER_AGENT
PAGE2 = "Ветровой район II: w0 = 0,30 кПа"
PLACE = {"source": 0, "quote": "w0 = 0,30 кПа"}


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_PACKS", str(CHECK_PACK))
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setattr(review, "AUDIT_RATE", 0.0)
    db.prepare(pg)
    return pg


def wind(key="@a", label="Нормативное ветровое давление района II", **kw) -> dict:
    return atom(key, **{"label": {"ru": label}, "sources": [source_pdf(PDF, 2, PAGE2)], **kw})


def send(conn, store, docs, body, agent=AUTHOR) -> check.Submitted:
    result = check.submit(conn, store, docs, [Proposal("atom", body, None)], agent=agent)
    assert result.state == "approved", result.report["issues"]
    return result


def semantic(result) -> str:
    [item] = [q for q in result.queued if q["reason"] == "semantic"]
    return item["id"]


def status(conn, record_id) -> str:
    return conn.execute("SELECT status FROM atom WHERE id = %s", (record_id,)).fetchone()[0]


def test_catalyst_never_gets_or_resolves_a_record_it_wrote(kb, store, docs):
    own = send(kb, store, docs, wind(), agent=KEEPER)
    rec = own.records[0]
    # пункт без пакета (как поставленный вручную или после правки другим): правило пакета его не ловит, правило
    # исходного автора — ловит
    kb.execute("UPDATE review_item SET state = 'obsolete', closed_at = now() WHERE id = %s", (semantic(own),))
    with kb.transaction():
        records._ensure_agent(kb, "person:ann")
        extra = review.insert_item(kb, "atom", rec["record_id"], rec["revision_id"], "semantic", changeset_id=None,
                                   details={}, agent="person:ann", at=datetime.now(timezone.utc))
    assert review.claim(kb, agent=KEEPER, limit=10) == []
    with pytest.raises(review.ReviewError) as refused:
        review.resolve(kb, extra["id"], "confirmed", confidence=0.95, agent=KEEPER)
    assert refused.value.code == "forbidden" and "author of the record" in str(refused.value)
    [got] = review.claim(kb, agent="model:other")               # другой модели запись Каталиста доступна
    assert got["id"] == extra["id"]


def remark(kb, s) -> dict:
    rec = s.records[0]
    with kb.transaction():
        records._ensure_agent(kb, "person:ann")
        return review.insert_item(kb, "atom", rec["record_id"], rec["revision_id"], "warning",
                                  changeset_id=s.changeset_id, details={}, agent="person:ann",
                                  at=datetime.now(timezone.utc))


def test_catalyst_outside_its_pass_resolves_only_semantic(kb, store, docs):
    s = send(kb, store, docs, wind())
    warning = remark(kb, s)
    assert [g["reason"] for g in review.claim(kb, agent=KEEPER, limit=10)] == ["semantic"]
    with pytest.raises(review.ReviewError) as refused:
        review.resolve(kb, warning["id"], "confirmed", confidence=0.99, agent=KEEPER)
    assert refused.value.code == "forbidden"
    with pytest.raises(review.ReviewError):                    # запуск другой роли прав проверки не даёт
        review.claim(kb, agent=KEEPER, run_id=run_id(kb, "linker"))


def test_catalyst_in_its_pass_compares_a_remark_too_and_never_answers_for_the_person(kb, store, docs):
    s = send(kb, store, docs, wind())
    # статус поставил человек: об опровержении спросят его
    records.set_status(kb, "atom", s.records[0]["record_id"], "needs_review", agent="person:ann")
    warning, run = remark(kb, s), run_id(kb, "verifier")
    assert [g["reason"] for g in review.claim(kb, agent=KEEPER, limit=10, run_id=run)] == ["semantic", "warning"]
    out = review.resolve(kb, warning["id"], "confirmed", confidence=0.95, agent=KEEPER, run_id=run)
    assert out["status"] == "needs_review"                     # и статуса, поставленного человеком, не меняет
    [doubt] = review.resolve(kb, semantic(s), "refuted", confidence=0.95, agent=KEEPER, run_id=run)["queued"]
    with pytest.raises(review.ReviewError) as refused:
        review.resolve(kb, doubt["id"], "confirmed", confidence=0.99, agent=KEEPER, run_id=run)
    assert refused.value.code == "forbidden"


def test_a_model_refutation_without_the_pass_marks_the_record_all_the_same(kb, store, docs):
    s = send(kb, store, docs, wind())
    out = review.resolve(kb, semantic(s), "refuted", confidence=0.95, agent=KEEPER, note="differs", place=PLACE)
    assert out["status"] == "needs_review" and out["queued"] == []
    revision = s.records[0]["revision_id"]
    assert review.refutations(kb, [revision]) == {revision: (PLACE["source"], PLACE["quote"])}


def test_no_model_can_reject_through_resolve(kb, store, docs):
    """N1: у resolve нет пути, которым модель отклонила бы запись."""
    import inspect
    assert "reject_refuted" not in inspect.signature(review.resolve).parameters
