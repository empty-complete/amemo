"""Групповое принятие рекомендаций Каталиста (спецификация 2026-12-15, раздел 2; план, Р5): только «уверен», не
high_risk, только человек; пункт, решённый между просмотром и применением, пропускается; отмена одним действием
возвращает статусы и пункты; очередь отдаёт рекомендацию, группы по причинам и фильтры кристалла и папки."""
from datetime import datetime, timezone

import pytest

from amemo import api, check, db, folders, records, review, review_batch
from amemo.check import Proposal
from amemo.ids import uuid7
from amemo.maintenance import runs
from catalyst_support import distinct
from check_support import CHECK_PACK

PERSON = "person:ann"
PAGE2 = "Ветровой район II: w0 = 0,30 кПа"


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_PACKS", str(CHECK_PACK))
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setattr(review, "AUDIT_RATE", 0.0)
    db.prepare(pg)
    return pg


@pytest.fixture
def run(kb):
    return runs.start(kb, role="verifier", client="claude-code", requested="claude-opus-5-5", interval_end=None)


def item(conn, store, docs, n, reason="warning", folder=None, **fields):
    body = distinct(n, **fields)
    result = check.submit(conn, store, docs, [Proposal("atom", body, None)], agent="model:writer")
    rec = result.records[0]
    if folder:
        api.folder_create(conn, folder, agent=PERSON)
        folders.move(conn, f"atm:{rec['record_id']}", folder, agent=PERSON)
    with conn.transaction():
        records._ensure_agent(conn, PERSON)
        made = review.insert_item(conn, "atom", rec["record_id"], rec["revision_id"], reason,
                                  changeset_id=result.changeset_id, details={}, agent=PERSON,
                                  at=datetime.now(timezone.utc))
    return str(made["id"]), rec


def recommend(conn, run, item_id, rec, recommend="accept", sure=True):
    conn.execute("INSERT INTO catalyst_verdict (id, run_id, review_item_id, revision_id, kind, recommend, sure, reason, "
                 "state, decided_at) VALUES (%s, %s, %s, %s, 'recommendation', %s, %s, %s, 'published', now())",
                 (uuid7(), run, item_id, rec["revision_id"], recommend, sure, "Замечание не меняет смысла."))


def pairs(conn, *ids):
    """Что показал preview: пункт и id его действующей рекомендации."""
    out = []
    for i in ids:
        row = conn.execute("SELECT id FROM catalyst_verdict WHERE review_item_id = %s AND state = 'published' "
                           "ORDER BY created_at DESC, id DESC LIMIT 1", (i,)).fetchone()
        out.append({"item": i, "recommendation": str(row[0])})
    return out


def status(conn, rec):
    return conn.execute("SELECT status FROM atom WHERE id = %s", (rec["record_id"],)).fetchone()[0]


def test_preview_lists_only_sure_and_not_high_risk(kb, store, docs, run):
    sure, rs = item(kb, store, docs, 1)
    unsure, ru = item(kb, store, docs, 2)
    risky, rr = item(kb, store, docs, 3, reason="high_risk")
    bare, _ = item(kb, store, docs, 4)
    recommend(kb, run, sure, rs)
    recommend(kb, run, unsure, ru, sure=False)
    recommend(kb, run, risky, rr)
    out = review_batch.preview(kb)
    assert [i["item"] for i in out["items"]] == [sure] and out["count"] == 1
    assert out["items"][0]["label"] == "Снеговая нагрузка на кровлю павильона"
    assert review_batch.counts(kb) == {"warning": 1}
    assert bare not in [i["item"] for i in out["items"]]


def test_apply_and_undo(kb, store, docs, run):
    a, ra = item(kb, store, docs, 1)
    b, rb = item(kb, store, docs, 2)
    recommend(kb, run, a, ra)
    recommend(kb, run, b, rb, recommend="reject")
    before = status(kb, ra)
    out = review_batch.apply(kb, pairs(kb, a, b), agent=PERSON, reason="warning")
    assert [x["status"] for x in out["applied"]] == ["verified", "rejected"] and out["skipped"] == []
    assert kb.execute("SELECT agent, note FROM verification WHERE review_item_id = %s", (a,)).fetchone() == (
        PERSON, review_batch.NOTE)
    undone = review_batch.undo(kb, out["batch"], agent=PERSON)
    assert len(undone["undone"]) == 2 and undone["skipped"] == []
    assert status(kb, ra) == before == status(kb, rb)
    again = [r[0] for r in kb.execute("SELECT id::text FROM review_item WHERE record_id = %s AND reason = 'warning' "
                                      "AND state = 'queued'", (ra["record_id"],))]
    assert len(again) == 1 and again[0] != a
    assert review_batch.recommendations(kb, again)[again[0]]["sure"] is True
    with pytest.raises(api.Conflict):
        review_batch.undo(kb, out["batch"], agent=PERSON)


def test_skips_what_changed(kb, store, docs, run):
    a, ra = item(kb, store, docs, 1)
    b, rb = item(kb, store, docs, 2)
    recommend(kb, run, a, ra)
    recommend(kb, run, b, rb)
    review.resolve(kb, b, "refuted", agent=PERSON)              # человек решил иначе между просмотром и применением
    out = review_batch.apply(kb, pairs(kb, a, b), agent=PERSON)
    assert [x["item"] for x in out["applied"]] == [a] and out["skipped"] == [{"item": b, "code": "not_eligible"}]
    records.set_status(kb, "atom", ra["record_id"], "needs_review", agent=PERSON, reason="changed my mind")
    undone = review_batch.undo(kb, out["batch"], agent=PERSON)
    assert undone["undone"] == [] and undone["skipped"] == [
        {"item": a, "ref": f"atm:{ra['record_id']}", "code": "changed_since"}]
    assert status(kb, ra) == "needs_review"


def test_two_questions_about_one_record_come_back_together(kb, store, docs, run):
    """Второе решение застало статус, который оставило первое: по одному отменялось только первое, а второе
    называлось изменённым с тех пор — самой отменой."""
    a, ra = item(kb, store, docs, 1)
    with kb.transaction():
        b = str(review.insert_item(kb, "atom", ra["record_id"], ra["revision_id"], "source_changed", changeset_id=None,
                                   details={}, agent=PERSON, at=datetime.now(timezone.utc))["id"])
    recommend(kb, run, a, ra)
    recommend(kb, run, b, ra)
    out = review_batch.apply(kb, pairs(kb, a, b), agent=PERSON)
    assert [x["item"] for x in out["applied"]] == [a, b] and status(kb, ra) == "verified"
    undone = review_batch.undo(kb, out["batch"], agent=PERSON)
    assert [x["item"] for x in undone["undone"]] == [a, b] and undone["skipped"] == [] and status(kb, ra) == "draft"
    assert {r[0] for r in kb.execute("SELECT reason FROM review_item WHERE record_id = %s AND state = 'queued'",
                                     (ra["record_id"],))} == {"semantic", "warning", "source_changed"}


def test_only_a_person(kb, store, docs, run):
    a, ra = item(kb, store, docs, 1)
    recommend(kb, run, a, ra)
    for agent in ("model:keeper", "model:claude-code"):
        with pytest.raises(api.Forbidden):
            review_batch.apply(kb, pairs(kb, a), agent=agent)
    assert status(kb, ra) == "draft"


def test_queue_page_carries_recommendations_reasons_and_filters(kb, store, docs, run):
    a, ra = item(kb, store, docs, 1, folder="Нормы")
    b, _ = item(kb, store, docs, 2, folder="Письма")
    recommend(kb, run, a, ra)
    assert api.review_queue_page(kb, owner=True)["items"] == []                      # замечание — не вопрос человеку
    page = api.review_queue_page(kb, owner=True, who="model")
    by_id = {i["id"]: i for i in page["items"]}
    assert by_id[a]["recommendation"]["recommend"] == "accept" and by_id[b]["recommendation"] is None
    assert {r["key"]: (r["count"], r["batch"]) for r in page["facets"]["reasons"]} == {
        "semantic": (2, 0), "warning": (2, 1)}
    warnings = {"owner": True, "who": "model", "reason": "warning"}
    only = api.review_queue_page(kb, **warnings, folder="Нормы")
    assert [i["id"] for i in only["items"]] == [a]
    main = kb.execute("SELECT id FROM crystal LIMIT 1").fetchone()[0]
    assert len(api.review_queue_page(kb, **warnings, crystal=str(main))["items"]) == 2


SAME = {"Sec-Fetch-Site": "same-origin"}


def test_only_the_persons_own_session_accepts_over_http(kb, store, docs, run, serve, tmp_path):
    from test_service_core import tokens_file

    a, ra = item(kb, store, docs, 1)
    recommend(kb, run, a, ra)
    # без cookie человека запрос локальной службы — от модели: отказ
    model = serve({"AMEMO_PACKS": str(CHECK_PACK)})
    assert model.post("/api/v1/review/batch", json={"items": pairs(kb, a)}).status_code == 403
    # токен с именем человека — тоже не сессия человека
    path = tokens_file(tmp_path, ("t-ann", PERSON, True))
    token = serve({"AMEMO_PACKS": str(CHECK_PACK), "AMEMO_TOKENS": path})
    r = token.post("/api/v1/review/batch", json={"items": pairs(kb, a)}, headers={"Authorization": "Bearer t-ann"})
    assert r.status_code == 403
    assert status(kb, ra) == "draft"
    # человек в своей сессии (cookie этого запуска)
    person = serve({"AMEMO_PACKS": str(CHECK_PACK)})
    assert person.get("/api/v1/session", headers=SAME).status_code == 200
    r = person.post("/api/v1/review/batch", json={"items": pairs(kb, a)}, headers=SAME)
    assert r.status_code == 200, r.text
    assert [x["item"] for x in r.json()["applied"]] == [a]
    undo = person.post(f"/api/v1/review/batch/{r.json()['batch']}/undo", headers=SAME)
    assert undo.status_code == 200 and status(kb, ra) == "draft"
    assert model.post(f"/api/v1/review/batch/{r.json()['batch']}/undo").status_code == 403


def test_advice_changed_after_the_list_applies_nothing(kb, store, docs, run):
    """M3: между списком и нажатием обход опубликовал «отклонить» поверх «принять» — не применяется ничего."""
    a, ra = item(kb, store, docs, 1)
    b, rb = item(kb, store, docs, 2)
    recommend(kb, run, a, ra)
    recommend(kb, run, b, rb)
    shown = review_batch.preview(kb)["items"]
    later = runs.start(kb, role="verifier", client="claude-code", requested="claude-opus-5-5", interval_end=None)
    recommend(kb, later, a, ra, recommend="reject")
    with pytest.raises(api.Conflict) as e:
        review_batch.apply(kb, [{"item": x["item"], "recommendation": x["recommendation"]} for x in shown],
                           agent=PERSON)
    assert e.value.code == "recommendation_changed"
    assert status(kb, ra) == "draft" == status(kb, rb)


def test_undo_looks_through_a_tag_rename(kb, store, docs, run):
    """A tag rename since the group decision is not a change of the record: its status comes back, and the item
    returns on the current revision."""
    from amemo import tags
    a, ra = item(kb, store, docs, 1, tags=["t"])
    recommend(kb, run, a, ra)
    before = status(kb, ra)
    out = review_batch.apply(kb, pairs(kb, a), agent=PERSON, reason="warning")
    assert tags.rename(kb, "t", "u", agent=PERSON)["changed"] == 1
    undone = review_batch.undo(kb, out["batch"], agent=PERSON)
    assert len(undone["undone"]) == 1 and undone["skipped"] == [] and status(kb, ra) == before
    current = kb.execute("SELECT id FROM atom_current WHERE atom_id = %s", (ra["record_id"],)).fetchone()[0]
    queued = {r[0] for r in kb.execute("SELECT atom_revision_id FROM review_item WHERE record_id = %s "
                                       "AND state = 'queued'", (ra["record_id"],))}
    assert queued == {current}


def test_undo_after_a_rename_made_before_the_decision(kb, store, docs, run):
    """The item moved to the rename revision before the group decision: undo compares text revisions on both
    sides (review T1)."""
    from amemo import tags
    a, ra = item(kb, store, docs, 1, tags=["t"])
    assert tags.rename(kb, "t", "u", agent=PERSON)["changed"] == 1
    [moved] = [r[0] for r in kb.execute("SELECT id::text FROM review_item WHERE record_id = %s AND state = 'queued' "
                                        "AND reason = 'warning'", (ra["record_id"],))]
    current = kb.execute("SELECT id FROM atom_current WHERE atom_id = %s", (ra["record_id"],)).fetchone()[0]
    recommend(kb, run, moved, {**ra, "revision_id": current})
    before = status(kb, ra)
    out = review_batch.apply(kb, pairs(kb, moved), agent=PERSON, reason="warning")
    undone = review_batch.undo(kb, out["batch"], agent=PERSON)
    assert len(undone["undone"]) == 1 and undone["skipped"] == [] and status(kb, ra) == before


def test_a_rename_voids_staged_advice_and_carries_published_advice(kb, store, docs, run):
    """A verdict staged by a running pass is voided, so a later pass takes the new item; published advice follows
    the item to the rename revision (review T5)."""
    from amemo import tags
    a, ra = item(kb, store, docs, 1, tags=["t"])
    b, rb = item(kb, store, docs, 2, tags=["t"])
    recommend(kb, run, a, ra)
    kb.execute("INSERT INTO catalyst_verdict (id, run_id, review_item_id, revision_id, kind, recommend, sure, reason, "
               "state) VALUES (%s, %s, %s, %s, 'recommendation', 'accept', true, 'Замечание не меняет смысла.', "
               "'staged')", (uuid7(), run, b, rb["revision_id"]))
    assert tags.rename(kb, "t", "u", agent=PERSON)["changed"] == 2
    assert kb.execute("SELECT state FROM catalyst_verdict WHERE review_item_id = %s", (b,)).fetchone()[0] == "void"
    [(item_a, rev_a)] = kb.execute(
        "SELECT v.review_item_id, v.revision_id FROM catalyst_verdict v JOIN review_item i ON i.id = v.review_item_id "
        "WHERE i.record_id = %s AND v.state = 'published'", (ra["record_id"],)).fetchall()
    assert str(item_a) != a and rev_a == kb.execute("SELECT id FROM atom_current WHERE atom_id = %s",
                                                    (ra["record_id"],)).fetchone()[0]
