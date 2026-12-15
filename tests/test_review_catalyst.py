"""Правила очереди для Каталиста (спецификация 2026-12-15, раздел 1; план, Р2 и Р3): модель не проверяет запись,
исходный автор которой она сама; решает только смысловую причину; опровержение прохода с местом в источнике
отклоняет запись, текст остаётся; проверка пишет запуск, модель и место источника."""
from datetime import datetime, timezone

import pytest

from amemo import authorship, check, db, records, review
from amemo.check import Proposal
from check_support import CHECK_PACK, PDF, atom, source_pdf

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


def test_catalyst_resolves_only_semantic(kb, store, docs):
    s = send(kb, store, docs, wind())
    rec = s.records[0]
    with kb.transaction():
        records._ensure_agent(kb, "person:ann")
        warning = review.insert_item(kb, "atom", rec["record_id"], rec["revision_id"], "warning",
                                     changeset_id=s.changeset_id, details={}, agent="person:ann",
                                     at=datetime.now(timezone.utc))
    assert [g["reason"] for g in review.claim(kb, agent=KEEPER, limit=10)] == ["semantic"]
    with pytest.raises(review.ReviewError) as refused:
        review.resolve(kb, warning["id"], "confirmed", confidence=0.99, agent=KEEPER)
    assert refused.value.code == "forbidden"


def test_a_model_refutation_without_the_pass_still_goes_to_a_person(kb, store, docs):
    s = send(kb, store, docs, wind())
    out = review.resolve(kb, semantic(s), "refuted", confidence=0.95, agent=KEEPER, note="differs")
    assert out["status"] == "needs_review"
    assert [q["reason"] for q in out["queued"]] == ["semantic_doubt"]


def test_no_model_can_reject_through_resolve(kb, store, docs):
    """N1: у resolve нет пути, которым модель отклонила бы запись."""
    import inspect
    assert "reject_refuted" not in inspect.signature(review.resolve).parameters
