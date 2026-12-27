"""Ревизия переименования тега меняет метку, а не содержание (спецификация 2026-12-21-amemo-tag-management-design,
«Служебная ревизия»): где программа спрашивает, кто писал текст или когда он менялся, она смотрит сквозь неё. Так же
и сквозь правку оформления по нажатию человека (tags.tidy)."""

import pytest

from amemo import authorship, check, db, records, review, tags
from amemo.catalyst import credits
from amemo.check import Proposal
from check_support import CHECK_PACK, PDF, atom, source_pdf

AUTHOR = "model:writer"
OTHER = "model:other"
PERSON = "person:ann"
PAGE2 = "Ветровой район II: w0 = 0,30 кПа"
UNTIDY = {"ru": "Нужно:\n- доски\n- масло"}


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


def tidied(kb):
    for record_id, n in kb.execute("SELECT atom_id, n FROM atom_current WHERE payload->'tags' @> '[\"yfxer\"]'"
                                   ).fetchall():
        assert tags.tidy(kb, record_id, n, agent=PERSON) == (n + 1, True)


@pytest.fixture(params=[renamed, tidied])
def relabelled(request):
    return request.param


def test_text_revision_looks_through_a_rename(kb, store, docs, relabelled):
    rec = send(kb, store, docs, wind(body=UNTIDY)).records[0]
    relabelled(kb)
    head = authorship.text_head(kb, rec["record_id"])
    assert head == (rec["revision_id"], 1, AUTHOR)
    assert current(kb, rec["record_id"])[1] == 2
    assert credits.current(kb, [f"atm:{rec['record_id']}"])[f"atm:{rec['record_id']}"]["writer"] == AUTHOR


def test_the_condition_of_a_rename_knows_its_report_and_no_other(kb):
    def wrote(report) -> bool:
        cs = records.reject(kb, agent=AUTHOR, check_report=report)
        return kb.execute(f"SELECT {authorship.renamed_sql('c')} FROM changeset c WHERE c.id = %s",
                          (cs,)).fetchone()[0]

    assert wrote(authorship.tag_report("ё" * tags.NAME_MAX, "я" * tags.NAME_MAX)) is True
    assert wrote(None) is False and wrote("amem.check/1") is False
    assert wrote({"schema": "amem.check/1", "issues": []}) is False
    assert wrote({"schema": "amem.check/1", "items": ["x" * 50000]}) is False      # a package of many records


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


# --- отмены видят сквозь переименование ---

def plain(text: str, tagged=("yfxer",)) -> dict:
    return {"kind": "note", "label": {"ru": text}, "summary_plain": {"ru": text}, "body": UNTIDY,
            "tags": list(tagged)}


def test_agent_batch_reverts_after_a_rename(kb, relabelled):
    [old] = [r.record_id for r in records.commit(kb, [records.Item("atom", plain("было", ()))],
                                                 agent=PERSON).revisions]
    batch = records.commit(kb, [records.Item("atom", plain(f"новая {i}")) for i in range(3)]
                           + [records.Item("atom", plain("стало"), old)], agent=AUTHOR)
    relabelled(kb)
    out = records.revert(kb, batch.changeset_id, agent=PERSON)
    assert len(out["retired"]) == 3 and out["restored"] == [f"atm:{old}"] and out["skipped"] == []
    payload = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (old,)).fetchone()[0]
    assert payload["label"] == {"ru": "было"} and payload.get("tags", []) == []


def test_real_later_edit_still_blocks_the_revert(kb):
    batch = records.commit(kb, [records.Item("atom", plain("модель"))], agent=AUTHOR)
    record_id = batch.revisions[0].record_id
    records.commit(kb, [records.Item("atom", plain("человек"), record_id)], agent=PERSON)
    renamed(kb)
    out = records.revert(kb, batch.changeset_id, agent=PERSON)
    assert out["skipped"] == [{"ref": f"atm:{record_id}", "why": "changed_later"}]


def test_rename_changeset_is_not_reverted(kb, relabelled):
    [rev] = records.commit(kb, [records.Item("atom", plain("модель"))], agent=AUTHOR).revisions
    relabelled(kb)
    cs = kb.execute("SELECT changeset_id FROM atom_current WHERE atom_id = %s", (rev.record_id,)).fetchone()[0]
    before = kb.execute("SELECT count(*) FROM atom_revision").fetchone()[0]
    logged = kb.execute("SELECT count(*) FROM status_log").fetchone()[0]
    with pytest.raises(records.RecordError) as e:
        records.revert(kb, cs, agent=PERSON)
    assert e.value.code == {renamed: "tag_rename", tidied: "layout_tidied"}[relabelled]
    assert kb.execute("SELECT count(*) FROM atom_revision").fetchone()[0] == before
    assert kb.execute("SELECT count(*) FROM status_log").fetchone()[0] == logged


def test_record_merge_is_undone_after_a_rename(kb):
    from amemo import merges
    a = records.commit(kb, [records.Item("atom", {"kind": "person", "label": {"ru": "Пальчиковский В.В."},
                                                  "key": "palchikovsky_vv", "tags": ["yfxer"]})],
                       agent=AUTHOR).revisions[0].record_id
    b = records.commit(kb, [records.Item("atom", {"kind": "person", "label": {"ru": "Пальчиковский В.В."},
                                                  "key": "palchikovsky"})], agent=AUTHOR).revisions[0].record_id
    done = merges.merge(kb, a, b, agent=PERSON)
    renamed(kb)
    assert merges.undoable(kb, done["id"]) == (True, None)
    merges.undo(kb, done["id"], agent=PERSON)
    assert status(kb, b) != "superseded"


# --- Каталист, карточка и дубликаты не замечают переименования ---

def test_wording_edit_is_still_refused_for_a_model_note(kb, relabelled):
    from amemo import enrichment
    [rev] = records.commit(kb, [records.Item("atom", plain("заметка модели"))], agent=AUTHOR).revisions
    relabelled(kb)
    with pytest.raises(enrichment.Conflict) as e:
        enrichment._human_head(kb, rev.record_id)
    assert e.value.code == "not_human_revision"


def test_rename_is_not_a_person_touch_for_duplicates(kb, relabelled):
    from amemo import duplicates
    [rev] = records.commit(kb, [records.Item("atom", plain("заметка модели"))], agent=AUTHOR).revisions
    relabelled(kb)
    assert duplicates._touched_by_person(kb, rev.record_id) is False


def test_merge_reason_still_names_the_author_of_the_text(kb):
    from amemo import merges
    person = {"kind": "person", "label": {"ru": "Пальчиковский В.В."}}
    a = records.commit(kb, [records.Item("atom", {**person, "key": "palchikovsky_vv"})],
                       agent=AUTHOR).revisions[0].record_id
    b = records.commit(kb, [records.Item("atom", {**person, "key": "palchikovsky", "tags": ["yfxer"]})],
                       agent=AUTHOR).revisions[0].record_id
    renamed(kb)
    done = merges.merge(kb, a, b, agent=PERSON)
    reason = kb.execute("SELECT reason FROM changeset WHERE id = %s", (done["changeset_id"],)).fetchone()[0]
    assert reason.endswith(f"the text taken from atm:{b} was written by {AUTHOR}")


def test_rename_does_not_wake_the_linker(kb, relabelled):
    from amemo.maintenance import runs
    from amemo.service.capture_work import next_capture
    records.commit(kb, [records.Item("atom", plain("заметка человека"))], agent=PERSON)
    runs.set_flags(kb, enabled=True)
    last = next_capture(kb)
    assert last is not None
    kb.execute("UPDATE maintenance_state SET checkpoint = %s WHERE id = 1", (last,))
    assert next_capture(kb) is None
    relabelled(kb)
    assert next_capture(kb) is None


def test_scan_window_skips_a_renamed_record(kb, monkeypatch, relabelled):
    from datetime import timedelta

    from amemo.maintenance import runs, scan
    monkeypatch.setattr(scan, "SAFETY", timedelta(0))
    only = records.commit(kb, [records.Item("atom", plain("только тег"))], agent=PERSON).revisions[0].record_id
    edited = records.commit(kb, [records.Item("atom", plain("и текст"))], agent=PERSON).revisions[0].record_id
    start = kb.execute("SELECT clock_timestamp()").fetchone()[0]
    kb.execute("UPDATE maintenance_state SET checkpoint = %s WHERE id = 1", (start,))
    records.commit(kb, [records.Item("atom", plain("и текст, правка"), edited)], agent=PERSON)
    relabelled(kb)
    run = runs.start(kb, role="linker", client="claude-code", requested="claude-opus-5-5",
                     interval_start=runs.state(kb)["checkpoint"],
                     interval_end=kb.execute("SELECT clock_timestamp()").fetchone()[0])
    principal = runs.principal(kb, runs.issue_credential(kb, run))
    items = scan.changed(kb, principal, limit=50)["items"]
    assert [(i["ref"], i["revision"]) for i in items] == [(f"atm:{edited}", 3)]
    assert f"atm:{only}" not in [i["ref"] for i in items]
