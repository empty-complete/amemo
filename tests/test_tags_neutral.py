"""Ревизия переименования тега меняет метку, а не содержание (спецификация 2026-12-21-amemo-tag-management-design,
«Служебная ревизия»): где программа спрашивает, кто писал текст или когда он менялся, она смотрит сквозь неё."""

import pytest

from amemo import authorship, check, db, records, review, tags
from amemo.catalyst import credits
from amemo.check import Proposal
from check_support import CHECK_PACK, PDF, atom, source_pdf

AUTHOR = "model:writer"
OTHER = "model:other"
PERSON = "person:ann"
PAGE2 = "Ветровой район II: w0 = 0,30 кПа"


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_PACKS", str(CHECK_PACK))
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setattr(review, "AUDIT_RATE", 0.0)
    db.prepare(pg)
    return pg


def wind(**kw) -> dict:
    return atom("@a", **{"label": {"ru": "Нормативное ветровое давление района II"}, "tags": ["yfxer"],
                         "sources": [source_pdf(PDF, 2, PAGE2)], **kw})


def send(kb, store, docs, body, record_id=None, agent=AUTHOR, base=None) -> check.Submitted:
    result = check.submit(kb, store, docs, [Proposal("atom", body, record_id, base_revision=base)], agent=agent)
    assert result.state == "approved", result.report["issues"]
    return result


def status(kb, record_id) -> str:
    return kb.execute("SELECT status FROM atom WHERE id = %s", (record_id,)).fetchone()[0]


def open_items(kb, record_id) -> list[tuple]:
    return kb.execute("SELECT reason, atom_revision_id FROM review_item WHERE record_id = %s "
                      "AND state IN ('queued', 'claimed') ORDER BY created_at, id", (record_id,)).fetchall()


def current(kb, record_id) -> tuple:
    return kb.execute("SELECT id, n FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()


def renamed(kb):
    return tags.rename(kb, "yfxer", "научка", agent=PERSON)


def test_text_revision_looks_through_a_rename(kb, store, docs):
    rec = send(kb, store, docs, wind()).records[0]
    renamed(kb)
    head = authorship.text_head(kb, rec["record_id"])
    assert head == (rec["revision_id"], 1, AUTHOR)
    assert current(kb, rec["record_id"])[1] == 2
    assert credits.current(kb, [f"atm:{rec['record_id']}"])[f"atm:{rec['record_id']}"]["writer"] == AUTHOR


def test_person_edit_of_a_model_draft_keeps_its_status_after_a_rename(kb, store, docs):
    rec = send(kb, store, docs, wind()).records[0]
    assert status(kb, rec["record_id"]) == "draft"
    renamed(kb)
    result = send(kb, store, docs, wind(tags=["научка"], summary_plain={"ru": "Давление ветра для района II."}),
                  rec["record_id"], agent=PERSON, base=2)
    new = result.records[0]
    assert status(kb, rec["record_id"]) == "draft"
    assert open_items(kb, rec["record_id"]) == [("semantic", new["revision_id"])]


def test_model_edit_of_its_own_record_does_not_wait_after_a_rename(kb, store, docs):
    rec = send(kb, store, docs, wind()).records[0]
    renamed(kb)
    result = send(kb, store, docs, wind(tags=["научка"], summary_plain={"ru": "Давление ветра."}), rec["record_id"],
                  base=2)
    assert result.records[0]["review_state"] == "none"
    assert "edit" not in [q["reason"] for q in result.queued]


def test_model_edit_of_a_person_note_still_waits(kb, store, docs):
    rec = send(kb, store, docs, wind(), agent=PERSON).records[0]
    renamed(kb)
    result = send(kb, store, docs, wind(tags=["научка"], summary_plain={"ru": "Давление ветра."}), rec["record_id"],
                  base=2)
    assert result.records[0]["review_state"] == "pending"
    assert "edit" in [q["reason"] for q in result.queued]


def test_records_written_by_hand_are_not_rewritten_by_the_helper(kb):
    """Без переименования ревизия текста — текущая ревизия (никакой разницы с прежним поведением)."""
    [rev] = records.commit(kb, [records.Item("atom", {"kind": "note", "label": {"ru": "x"}})], agent=OTHER).revisions
    assert authorship.text_head(kb, rev.record_id) == (rev.revision_id, 1, OTHER)
