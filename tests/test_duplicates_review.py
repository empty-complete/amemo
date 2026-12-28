"""Очередь проверки: причина duplicate и «это разные» (план 2026-12-15-amemo-duplicates, задача 9, решение 8)."""
import pytest

from amemo import api, db, duplicates, merges, records, review
from merge_support import OWNER, PERSON, owner_pair


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def queue(kb, older, newer, rule="same_name", why=None):
    with kb.transaction():
        records._ensure_agent(kb, "model:catalyst")
        records._lock(kb, "atom", newer)
        return duplicates.queue_pair(kb, older, newer, rule, agent="model:catalyst", why=why)


def test_pair_item_sits_on_the_newer_record_and_shows_both(kb):
    a, b = owner_pair(kb)
    item = queue(kb, a, b)
    assert item["record_id"] == b and item["reason"] == "duplicate"
    assert queue(kb, a, b) is None                                       # один открытый пункт на ревизию
    view = api.review_item(kb, item["id"])
    pair = view["pair"]
    assert pair["other"]["ref"] == f"atm:{a}" and view["record"]["ref"] == f"atm:{b}"
    assert pair["rule"] == "same_name" and pair["same"] == ["label"] and pair["differs"] == ["key", "summary_plain"]
    assert pair["proposal"]["survivor"] == f"atm:{a}" and pair["proposal"]["retired"] == f"atm:{b}"


def test_a_model_does_not_take_or_resolve_a_pair(kb):
    a, b = owner_pair(kb)
    item = queue(kb, a, b)
    assert review.claim(kb, agent="model:verifier", limit=10) == []
    with pytest.raises(review.ReviewError) as e:
        review.resolve(kb, item["id"], "confirmed", agent=PERSON)
    assert e.value.code == "invalid"


def test_different_is_remembered_and_closes_the_item(kb):
    a, b = owner_pair(kb)
    item = queue(kb, a, b)
    done = duplicates.mark_distinct(kb, b, a, agent=PERSON, review_item=item["id"])
    assert done["reason"] == "marked different in review"
    assert done["id"] == duplicates.distinct_mark(kb, a, b)["id"]
    assert kb.execute("SELECT state FROM review_item WHERE id = %s", (item["id"],)).fetchone()[0] == "done"
    assert duplicates.distinct(kb, a, b)
    assert duplicates.candidates(kb, dict(OWNER), of=a, exclude=[a]) == []
    assert queue(kb, a, b)["reason"] == "duplicate"   # пункт ставит только тот, кто не проверил distinct (обход — проверяет)


def test_different_with_a_reason(kb):
    a, b = owner_pair(kb)
    duplicates.mark_distinct(kb, a, b, agent=PERSON, reason="Father and son.")
    assert kb.execute("SELECT reason, agent FROM distinct_pair").fetchone() == ("Father and son.", PERSON)
    duplicates.mark_distinct(kb, a, b, agent=PERSON, reason="Again.")              # повтор ничего не меняет
    assert kb.execute("SELECT count(*) FROM distinct_pair").fetchone()[0] == 1


def test_merge_from_the_item_closes_it(kb):
    a, b = owner_pair(kb)
    item = queue(kb, a, b)
    merges.merge(kb, a, b, agent=PERSON, review_item=item["id"])
    assert kb.execute("SELECT state FROM review_item WHERE id = %s", (item["id"],)).fetchone()[0] == "done"
