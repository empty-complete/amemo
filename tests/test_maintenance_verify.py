"""Стадия проверки обхода (спецификация 2026-12-15, раздел 1; план, Р1–Р4): Каталист берёт порцию чужих записей,
которые есть с чем сравнить, и ставит вердикты, а применяет их сервер только после конца запуска; опровергнутая
запись программы помечается, спрашивают только о словах человека; своя запись и вопросы человека Каталисту не
выдаются."""
from datetime import datetime, timezone

import pytest
from psycopg.types.json import Jsonb

from amemo import api, authorship, check, db, link_review, objects, records, review, review_batch
from amemo.catalyst import done, scope
from amemo.check import Proposal
from amemo.ids import uuid7
from amemo.maintenance import old_queue, progress, runs, verify
from catalyst_support import distinct
from check_support import CHECK_PACK, PDF, atom, source_md, source_pdf
from maintenance_support import cloud
from versions_support import my_edit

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


def send(conn, store, docs, n, agent=AUTHOR) -> check.Submitted:
    body = distinct(n)
    result = check.submit(conn, store, docs, [Proposal("atom", body, None)], agent=agent)
    assert result.state == "approved", result.report["issues"]
    return result


def semantic(result) -> str:
    return str(next(q["id"] for q in result.queued if q["reason"] == "semantic"))


def person_item(conn, result, reason="warning", **details) -> str:
    rec = result.records[0]
    with conn.transaction():
        records._ensure_agent(conn, "person:ann")
        item = review.insert_item(conn, "atom", rec["record_id"], rec["revision_id"], reason,
                                  changeset_id=result.changeset_id, details=details, agent="person:ann",
                                  at=datetime.now(timezone.utc))
    return str(item["id"])


def verifier(conn, items=5, stage=None, item=None, flags=()):
    flags = [*flags, f"items:{items}"] + ([f"stage:{stage}"] if stage is not None else []) + (
        [f"item:{item}"] if item is not None else [])
    run = runs.start(conn, role="verifier", client="claude-code", requested="claude-opus-5-5", interval_end=None,
                     flags=flags)
    return runs.RunPrincipal(run_id=run, role="verifier", agent="model:claude-code", model=None,
                             model_source="unknown")


def mark(conn, result):
    """Пометка записи: (номер источника, что говорит документ) или None."""
    revision = result.records[0]["revision_id"]
    return review.refutations(conn, [revision]).get(revision)


def finish(conn, p, state="done"):
    conn.execute("UPDATE maintenance_run SET observed_model = 'claude-opus-5-5', model_source = 'observed' "
                 "WHERE id = %s", (p.run_id,))
    runs.finish(conn, p.run_id, state=state, reason=None if state == "done" else "timeout")
    return verify.seal(conn, p.run_id)


def status(conn, result) -> str:
    return conn.execute("SELECT status FROM atom WHERE id = %s", (result.records[0]["record_id"],)).fetchone()[0]


def by_hand(conn, result) -> None:
    """Статус записи поставил человек: о её опровержении спрашивают его."""
    records.set_status(conn, "atom", result.records[0]["record_id"], "needs_review", agent="person:ann")


def item_state(conn, item) -> str:
    return conn.execute("SELECT state FROM review_item WHERE id = %s", (item,)).fetchone()[0]


def test_stage_text_is_english_and_exact():
    assert verify.STAGE.startswith("Review stage. You are Catalyst, comparing records with their sources.")
    assert "Never guess: not sure is a fine answer." in verify.STAGE
    assert "marked as disputed with your quote; the owner is asked only about words of their own" in verify.STAGE
    assert not any("Ѐ" <= c <= "ӿ" for c in verify.STAGE)
    assert verify.prompt(15).endswith("This batch: up to 15 items.")


def test_batch_is_oldest_first_and_never_catalysts_own(kb, store, docs):
    first, second = send(kb, store, docs, 1), send(kb, store, docs, 2)
    own = send(kb, store, docs, 3, agent=KEEPER)
    warn = person_item(kb, first)
    own_warn = person_item(kb, own)
    out = verify.queue(kb, principal=verifier(kb))
    got = [i["item"] for i in out["items"]]
    assert got == [semantic(first), semantic(second), warn]        # замечание сверяют так же, как смысл
    assert semantic(own) not in got and own_warn not in got
    assert out["items"][0]["sources"][0]["quote"] == PAGE2
    assert item_state(kb, semantic(first)) == "claimed" and item_state(kb, warn) == "claimed"


def test_verdicts_wait_for_the_run_and_then_apply(kb, store, docs):
    ok, bad, unsure, none = (send(kb, store, docs, n) for n in range(4))
    p = verifier(kb, 4)
    verify.queue(kb, principal=p)
    verify.record(kb, principal=p, item=semantic(ok), outcome="confirmed", confidence=0.95,
                  reason="Источник даёт то же давление.", place=PLACE)
    verify.record(kb, principal=p, item=semantic(bad), outcome="refuted", confidence=0.9,
                  reason="В источнике другое значение.", place=PLACE)
    verify.record(kb, principal=p, item=semantic(unsure), outcome="doubt", confidence=0.4,
                  reason="Это значение для района II или для всех районов?")
    verify.record(kb, principal=p, item=semantic(none), outcome="no_source", confidence=0.0,
                  reason="Файл источника не читается.")
    assert status(kb, ok) == "draft" and item_state(kb, semantic(ok)) == "claimed"     # пока ничего не решено
    counts = finish(kb, p)
    assert counts == {"verified": 1, "to_person": 0, "undecided": 3, "void": 0}
    assert (status(kb, ok), status(kb, bad), status(kb, unsure), status(kb, none)) == (
        "auto_verified", "needs_review", "draft", "draft")
    row = kb.execute("SELECT agent, run_id, model, place->>'quote', place->>'model_source' FROM verification "
                     "WHERE review_item_id = %s", (semantic(ok),)).fetchone()
    assert row == (KEEPER, p.run_id, "claude-opus-5-5", "w0 = 0,30 кПа", "observed")
    # опровергнутая помечена словами документа, «не решено» остаётся в истории записи; не спрашивают ни о чём
    assert mark(kb, bad) == (0, PLACE["quote"]) and mark(kb, ok) is mark(kb, unsure) is None
    assert kb.execute("SELECT count(*) FROM review_item WHERE state = 'queued'").fetchone() == (0,)
    assert kb.execute("SELECT outcome, note FROM verification WHERE review_item_id = %s",
                      (semantic(unsure),)).fetchone() == (
        "uncertain", "Это значение для района II или для всех районов?")
    assert kb.execute("SELECT count(*) FROM atom_revision WHERE atom_id = %s",
                      (bad.records[0]["record_id"],)).fetchone()[0] == 1


def test_a_portion_is_taken_back_and_a_record_changed_since_is_left_and_named(kb, store, docs):
    ok, bad, unsure, mine = (send(kb, store, docs, n) for n in range(4))
    p = verifier(kb, 4)
    verify.queue(kb, principal=p)
    for s, outcome in ((ok, "confirmed"), (bad, "refuted"), (unsure, "doubt"), (mine, "confirmed")):
        verify.record(kb, principal=p, item=semantic(s), outcome=outcome, confidence=0.95,
                      reason="Сравнил с источником.", place=PLACE)
    finish(kb, p)
    [(portion, agent)] = kb.execute("SELECT id, agent FROM review_batch WHERE run_id = %s", (p.run_id,)).fetchall()
    assert agent == KEEPER
    assert dict(kb.execute("SELECT review_item_id::text, status_before || ' ' || status_after FROM review_batch_item "
                           "WHERE batch_id = %s", (portion,)).fetchall()) == {
        semantic(ok): "draft auto_verified", semantic(bad): "draft needs_review", semantic(unsure): "draft draft",
        semantic(mine): "draft auto_verified"}
    records.set_status(kb, "atom", mine.records[0]["record_id"], "verified", agent="person:ann")
    out = review_batch.undo(kb, portion, agent="person:ann")
    assert out["skipped"] == [{"item": semantic(mine), "ref": f"atm:{mine.records[0]['record_id']}",
                               "code": "changed_since"}]
    assert {i["item"] for i in out["undone"]} == {semantic(ok), semantic(bad), semantic(unsure)}
    assert [status(kb, s) for s in (ok, bad, unsure, mine)] == ["draft", "draft", "draft", "verified"]
    # пометка опровергнутой снята, а сами записи спрошены заново молча: сами собой они снова не сравниваются
    assert mark(kb, bad) is None
    assert kb.execute("SELECT reason, count(*) FROM review_item WHERE state = 'queued' GROUP BY 1").fetchall() == [
        ("semantic", 3)]
    assert verify.open_count(kb) == 0


def test_one_record_is_compared_when_the_person_asks_also_after_undo(kb, store, docs):
    """«Перепроверить»: открытый пункт записи, а после «Вернуть» — новый вместо того, что ждёт молча."""
    older, asked = send(kb, store, docs, 1), send(kb, store, docs, 2)
    ref = f"atm:{asked.records[0]['record_id']}"
    assert verify.ask(kb, ref, agent="person:ann") == {"ref": ref, "item": semantic(asked)}
    p = verifier(kb, 1, item=semantic(asked))
    assert [i["item"] for i in verify.queue(kb, principal=p)["items"]] == [semantic(asked)]     # а не самый старый
    verify.record(kb, principal=p, item=semantic(asked), outcome="confirmed", confidence=0.95,
                  reason="Источник даёт то же давление.", place=PLACE)
    finish(kb, p)
    portion = kb.execute("SELECT id FROM review_batch WHERE run_id = %s", (p.run_id,)).fetchone()[0]
    review_batch.undo(kb, portion, agent="person:ann")
    again = verify.ask(kb, ref, agent="person:ann")["item"]
    assert again != semantic(asked) and verify.open_count(kb) == 2
    assert kb.execute("SELECT count(*) FROM review_item WHERE record_id = %s AND state = 'queued'",
                      (asked.records[0]["record_id"],)).fetchone()[0] == 1
    assert one_verdict(kb, asked, "confirmed", PLACE, item=again, only=again) == ("confirmed", None)
    assert (status(kb, asked), status(kb, older)) == ("auto_verified", "draft")


def test_what_catalyst_cannot_compare_is_said_and_not_queued(kb, store, docs):
    own = send(kb, store, docs, 1, agent=KEEPER)
    before = kb.execute("SELECT id, state FROM review_item ORDER BY id").fetchall()
    with pytest.raises(api.Conflict) as e:
        verify.ask(kb, f"atm:{own.records[0]['record_id']}", agent="person:ann")
    assert e.value.code == "nothing_to_compare"
    assert kb.execute("SELECT id, state FROM review_item ORDER BY id").fetchall() == before


def test_a_record_of_a_portion_goes_back_whole_from_what_catalyst_did(kb, store, docs):
    s = send(kb, store, docs, 1)
    warn = person_item(kb, s)
    p = verifier(kb, 2)
    verify.queue(kb, principal=p)
    for item in (semantic(s), warn):
        verify.record(kb, principal=p, item=item, outcome="confirmed", confidence=0.95,
                      reason="Источник даёт то же давление.", place=PLACE)
    finish(kb, p)
    [group] = done.view(kb)["days"][0]["groups"]
    assert (group["group"], group["n"], status(kb, s)) == ("compared", 2, "auto_verified")
    assert done.undo(kb, agent="person:ann", key=group["rows"][0]["key"]) == {"undone": 1, "skipped": []}
    assert status(kb, s) == "draft" and done.view(kb) == {"days": []}


def test_a_verdict_goes_back_while_the_record_waits_to_be_compared_again(kb, store, docs):
    """«Перепроверить» осталось без ответа, а человек возвращает прежний вердикт: из списка он уходит, и запись больше
    не сравнивается."""
    s = send(kb, store, docs, 1)
    one_verdict(kb, s, "confirmed", PLACE)
    asked = verify.ask(kb, f"atm:{s.records[0]['record_id']}", agent="person:ann")["item"]
    [group] = done.view(kb)["days"][0]["groups"]
    assert done.undo(kb, agent="person:ann", key=group["rows"][0]["key"]) == {"undone": 1, "skipped": []}
    assert (status(kb, s), item_state(kb, asked), done.view(kb), verify.open_count(kb)) == (
        "draft", "obsolete", {"days": []}, 0)


def test_of_two_comparings_of_a_record_the_older_one_stands_under_the_newer(kb, store, docs):
    s = send(kb, store, docs, 1)
    ref = f"atm:{s.records[0]['record_id']}"
    one_verdict(kb, s, "confirmed", PLACE)
    again = verify.ask(kb, ref, agent="person:ann")["item"]
    one_verdict(kb, s, "confirmed", PLACE, item=again, only=again)
    [day] = done.view(kb)["days"]
    older = day["groups"][0]["rows"][1]["key"]
    assert done.undo(kb, agent="person:ann", key=older) == {
        "undone": 0, "skipped": [{"key": older, "ref": ref, "code": "changed_since"}]}
    assert status(kb, s) == "auto_verified"
    assert done.undo(kb, agent="person:ann", day=day["day"], group="compared") == {"undone": 2, "skipped": []}
    assert (status(kb, s), done.view(kb), verify.open_count(kb)) == ("draft", {"days": []}, 0)


def test_an_unfinished_run_changes_nothing(kb, store, docs):
    s = send(kb, store, docs, 1)
    p = verifier(kb, 1)
    verify.queue(kb, principal=p)
    verify.record(kb, principal=p, item=semantic(s), outcome="confirmed", confidence=0.95,
                  reason="Источник даёт то же давление.", place=PLACE)
    assert finish(kb, p, state="failed")["void"] == 1
    assert status(kb, s) == "draft" and item_state(kb, semantic(s)) == "queued"


def test_the_pass_progress_shows_what_the_verifier_checks_and_how_far(kb, store, docs):
    first = send(kb, store, docs, 1)
    send(kb, store, docs, 2)
    p = verifier(kb, 2)
    out = progress.progress(kb)
    assert out["run"]["role"] == "verifier" and out["phase"] == "verifying"
    assert out["total"] is None and out["seen"] == 0 and out["recent"] == []    # the batch is not taken yet
    verify.queue(kb, principal=p)
    verify.record(kb, principal=p, item=semantic(first), outcome="confirmed", confidence=0.95,
                  reason="Источник даёт то же давление.", place=PLACE)
    out = progress.progress(kb)
    assert (out["total"], out["seen"]) == (2, 1)
    label = kb.execute("SELECT payload->'label'->>'ru' FROM atom_current WHERE atom_id = %s",
                       (first.records[0]["record_id"],)).fetchone()[0]
    assert out["recent"] == [{"ref": f"atm:{first.records[0]['record_id']}", "label": label}]


def test_the_verify_progress_counts_the_whole_stage_not_one_chunk(kb, store, docs):
    a, b, _c = (send(kb, store, docs, n) for n in (1, 2, 3))
    first = verifier(kb, 1, stage=3)
    verify.queue(kb, principal=first)
    verify.record(kb, principal=first, item=semantic(a), outcome="confirmed", confidence=0.95,
                  reason="Источник даёт то же давление.", place=PLACE)
    finish(kb, first)
    second = verifier(kb, 1, stage=3)
    out = progress.progress(kb)
    assert (out["total"], out["seen"]) == (3, 1)          # the next chunk does not start the count over
    verify.queue(kb, principal=second)
    verify.record(kb, principal=second, item=semantic(b), outcome="confirmed", confidence=0.95,
                  reason="Источник даёт то же давление.", place=PLACE)
    out = progress.progress(kb)
    assert (out["total"], out["seen"]) == (3, 2) and len(out["recent"]) == 2


def test_a_refuted_record_counts_once_after_its_chunk_is_sealed(kb, store, docs):
    a, _b = (send(kb, store, docs, n) for n in (1, 2))
    by_hand(kb, a)
    first = verifier(kb, 1, stage=2)
    verify.queue(kb, principal=first)
    verify.record(kb, principal=first, item=semantic(a), outcome="refuted", confidence=0.9,
                  reason="В источнике другое значение.", place=PLACE)
    assert finish(kb, first)["to_person"] == 1  # the seal adds a recommendation on the new semantic_doubt item
    verifier(kb, 1, stage=2)
    out = progress.progress(kb)
    assert (out["total"], out["seen"]) == (2, 1)
    assert [r["ref"] for r in out["recent"]] == [f"atm:{a.records[0]['record_id']}"]


def test_the_whole_batch_is_answered_in_one_call(kb, store, docs):
    """Негодный вердикт назван с причиной и не мешает остальным: поправить надо только его."""
    ok, bad, unsure = (send(kb, store, docs, n) for n in range(3))
    p = verifier(kb, 3)
    verify.queue(kb, principal=p)

    def verdict(s, outcome, **more):
        return {"item": semantic(s), "outcome": outcome, "confidence": 0.9, "reason": "Так в источнике.", **more}

    out = verify.portion(kb, principal=p, verdicts=[
        verdict(ok, "confirmed", place=PLACE), verdict(bad, "refuted"), verdict(unsure, "doubt")])
    assert (out["staged"], out["remaining"]) == (2, 1)
    assert [(r["item"], r["code"]) for r in out["refused"]] == [(semantic(bad), "place_invalid")]
    out = verify.portion(kb, principal=p, verdicts=[verdict(bad, "refuted", place=PLACE), verdict(ok, "doubt")])
    assert (out["staged"], out["remaining"]) == (1, 0)
    assert [(r["item"], r["code"]) for r in out["refused"]] == [(semantic(ok), "already_answered")]
    assert kb.execute("SELECT scan_seen FROM maintenance_run WHERE id = %s", (p.run_id,)).fetchone()[0] == 3
    assert finish(kb, p) == {"verified": 1, "to_person": 0, "undecided": 2, "void": 0}


def test_an_item_of_another_batch_is_refused(kb, store, docs):
    _, other = send(kb, store, docs, 1), send(kb, store, docs, 2)
    p = verifier(kb, 1)
    verify.queue(kb, principal=p)
    with pytest.raises(api.Rejected) as e:
        verify.record(kb, principal=p, item=semantic(other), outcome="confirmed", confidence=0.9,
                      reason="Всё верно тут.", place=PLACE)
    assert e.value.code == "not_in_batch"


def test_other_roles_and_tools_cannot_decide(kb, store, docs):
    s = send(kb, store, docs, 1)
    linker = runs.start(kb, role="linker", client="claude-code", requested="claude-opus-5-5", interval_end=None)
    lp = runs.RunPrincipal(run_id=linker, role="linker", agent="model:claude-code", model=None,
                           model_source="unknown")
    with pytest.raises(api.Forbidden):
        verify.queue(kb, principal=lp)
    with pytest.raises(api.RunCredentialRequired):
        verify.queue(kb, principal=None)
    p = verifier(kb, 1)
    with pytest.raises(link_review.Denied):                         # инструменты связей роли verifier закрыты
        link_review.propose(kb, principal=p, rel="answers", src={}, dst={}, reason="The note answers it well",
                            rules_version="linking/1")
    verify.queue(kb, principal=p)
    assert status(kb, s) == "draft"


def test_the_item_view_shows_who_verified_against_what(kb, store, docs):
    s = send(kb, store, docs, 1)
    p = verifier(kb, 1)
    verify.queue(kb, principal=p)
    verify.record(kb, principal=p, item=semantic(s), outcome="confirmed", confidence=0.95,
                  reason="Источник даёт то же давление.", place=PLACE)
    finish(kb, p)
    view = api.review_item(kb, semantic(s))
    v = view["verification"]
    assert (v["agent"], v["model"], v["outcome"]) == (KEEPER, "claude-opus-5-5", "confirmed")
    assert v["place"]["quote"] == "w0 = 0,30 кПа" and view["item"]["recommendation"] is None


def test_private_records_stay_with_the_person(kb, store, docs):
    body = atom("@p", label={"ru": "Личное значение давления"}, sources=[source_pdf(PDF, 2, PAGE2)],
                scope={"visibility": "private"})
    hidden = check.submit(kb, store, docs, [Proposal("atom", body, None)], agent=AUTHOR)
    assert hidden.state == "approved", hidden.report["issues"]
    shown = send(kb, store, docs, 1)
    assert verify.open_count(kb) == 1
    got = [i["item"] for i in verify.queue(kb, principal=verifier(kb))["items"]]
    assert got == [semantic(shown)]


# --- H2: вердикт применяется только по месту, которое служба проверила сама ---

def tamper(conn, result, **values):
    """Подменить сохранённый фрагмент или итог автопроверки источника (таблица неизменяема: триггер на время)."""
    sets = ", ".join(f"{k} = %({k})s" for k in values)
    conn.execute("ALTER TABLE source DISABLE TRIGGER USER")
    try:
        conn.execute(f"UPDATE source SET {sets} WHERE atom_revision_id = %(rev)s",
                     {**values, "rev": result.records[0]["revision_id"]})
    finally:
        conn.execute("ALTER TABLE source ENABLE TRIGGER USER")


def one_verdict(kb, s, outcome, place, item=None, only=None):
    item = item or semantic(s)
    p = verifier(kb, 1, item=only)
    verify.queue(kb, principal=p)
    verify.record(kb, principal=p, item=item, outcome=outcome, confidence=0.95,
                  reason="Значение совпадает с источником.", place=place)
    finish(kb, p)
    return kb.execute("SELECT outcome, place->>'unverified' FROM verification WHERE review_item_id = %s",
                      (item,)).fetchone()


@pytest.mark.parametrize("values", [{"quote": None}, {"verdict": "not_found"}])
def test_a_record_without_a_found_fragment_is_not_given(kb, store, docs, values):
    s = send(kb, store, docs, 1)
    tamper(kb, s, **values)
    assert verify.open_count(kb) == 0
    assert verify.queue(kb, principal=verifier(kb))["items"] == []
    assert verify.unverifiable(kb, semantic(s), PLACE) == "no_fragment"
    assert status(kb, s) == "draft"


def test_a_fragment_lost_before_the_end_of_the_run_decides_nothing(kb, store, docs):
    s = send(kb, store, docs, 1)
    p = verifier(kb, 1)
    verify.queue(kb, principal=p)
    verify.record(kb, principal=p, item=semantic(s), outcome="confirmed", confidence=0.95,
                  reason="Источник даёт то же давление.", place=PLACE)
    tamper(kb, s, verdict="not_found")
    assert finish(kb, p) == {"verified": 0, "to_person": 0, "undecided": 0, "void": 1}
    assert status(kb, s) == "draft" and item_state(kb, semantic(s)) == "queued"


@pytest.mark.parametrize("outcome", ["confirmed", "refuted"])
def test_words_not_in_the_fragment_prove_nothing_and_ask_nobody(kb, store, docs, outcome):
    s = send(kb, store, docs, 1)
    assert one_verdict(kb, s, outcome, {"source": 0, "quote": "w0 = 0,38 кПа"}) == (
        "uncertain", "quote_not_in_fragment")
    assert status(kb, s) == "draft"
    assert kb.execute("SELECT count(*) FROM review_item WHERE reason = 'semantic_doubt'").fetchone()[0] == 0


NOTE = "Заметки/заметка.md"
OLD = "Кронштейн КБ-14 крепится одним анкером."


def changed_note(kb, store, docs) -> tuple:
    """Запись по заметке, чей текст потом сменился: (отправка, её пункт source_changed)."""
    (docs / NOTE).write_text(f"# Узел\n\n## Кронштейн\n\n{OLD}\n", encoding="utf-8")
    body = atom("@n", sources=[source_md(NOTE, OLD)])
    s = check.submit(kb, store, docs, [Proposal("atom", body, None)], agent=AUTHOR)
    (docs / NOTE).write_text("# Узел\n\n## Кронштейн\n\nКронштейн КБ-14 крепится одним анкером М10 с шайбой.\n",
                             encoding="utf-8")
    objects.ingest(kb, store, docs, NOTE, agent="person:ann")
    return s, kb.execute("SELECT id::text FROM review_item WHERE record_id = %s AND reason = 'source_changed'",
                         (s.records[0]["record_id"],)).fetchone()[0]


def test_an_open_source_changed_item_holds_the_other_items_of_the_record(kb, store, docs):
    s, changed = changed_note(kb, store, docs)
    [given] = verify.queue(kb, principal=verifier(kb))["items"]
    assert given["item"] == changed
    [source] = given["sources"]
    assert source["quote"] == OLD and source["now"]["version"] == 2 and "анкером М10 с шайбой" in source["now"]["text"]
    assert verify.unverifiable(kb, semantic(s), {"source": 0, "quote": OLD}) == "source_changed"


def test_what_the_old_rules_left_is_tidied_once_and_without_a_model(kb, store, docs, monkeypatch):
    """Старое сомнение и вопрос о файле, где цитаты на месте, закрыты; запись, о которой никого не спрашивают, — снова
    черновик. Опровергнутые слова человека, ушедшая цитата и статус, поставленный его рукой, остаются."""
    monkeypatch.setattr(old_queue, "PORTION", 1)
    doubt, mine, standing = (send(kb, store, docs, n) for n in range(3))
    refuted = send(kb, store, docs, 3, agent="person:ann")
    changed, gone = changed_note(kb, store, docs)
    old = person_item(kb, doubt, "semantic_doubt", outcome="uncertain")
    asked = person_item(kb, refuted, "semantic_doubt", outcome="refuted")
    stands = person_item(kb, standing, "source_changed")
    for s, agent in ((doubt, KEEPER), (refuted, KEEPER), (mine, "person:ann"), (changed, AUTHOR)):
        records.set_status(kb, "atom", s.records[0]["record_id"], "needs_review", agent=agent)
    with scope.operation(kb, runs.owner(), service=True):
        assert old_queue.once(kb) == {"doubts": 1, "changed": 1, "refuted": 0, "drafts": 2, "doubles": 0}
        assert old_queue.once(kb) is None
    assert [item_state(kb, i) for i in (old, stands, asked, gone)] == ["obsolete", "obsolete", "queued", "queued"]
    assert [status(kb, s) for s in (doubt, changed)] == ["draft", "draft"]
    assert [status(kb, s) for s in (refuted, mine)] == ["needs_review", "needs_review"]
    assert kb.execute("SELECT agent, reason FROM status_log WHERE record_id = %s ORDER BY id DESC LIMIT 1",
                      (doubt.records[0]["record_id"],)).fetchone() == (KEEPER, old_queue.REASON)


def unsure(conn, item, outcome) -> None:
    """Ответ с уверенностью 0,4, каким его писала 0.1.0a19: теперь он «не решено»."""
    conn.execute("UPDATE review_item SET state = 'done', closed_at = now() WHERE id = %s", (item,))
    conn.execute("INSERT INTO verification (id, review_item_id, method, outcome, confidence, agent, created_at, place) "
                 "VALUES (%s, %s, 'llm_judge', %s, 0.4, %s, now(), %s)", (uuid7(), item, outcome, KEEPER, Jsonb(PLACE)))


def test_old_refutations_of_programs_are_closed_without_a_model(kb, store, docs, monkeypatch):
    """Вопрос прежних правил о записи программы закрыт. Цитата на месте — запись помечена, и неуверенное «подтверждено»
    пометку не снимает. Цитаты в документе нет или ответ не был уверенным — снова черновик, и её сравнят заново. Вопрос
    о словах человека остаётся, и о записи, которую сравнить не с чем, тоже."""
    monkeypatch.setattr(old_queue, "PORTION", 1)
    stands, gone, mine, lost, guessed = made = [send(kb, store, docs, n) for n in range(5)]
    for s, quote in ((stands, PLACE["quote"]), (gone, "w0 = 0,38 кПа"), (mine, PLACE["quote"]), (lost, PLACE["quote"])):
        review.resolve(kb, semantic(s), "refuted", confidence=0.9, agent=KEEPER, place={"source": 0, "quote": quote})
    unsure(kb, person_item(kb, stands), "confirmed")
    records.set_status(kb, "atom", guessed.records[0]["record_id"], "needs_review", agent=KEEPER)
    unsure(kb, semantic(guessed), "refuted")
    tamper(kb, lost, verdict="not_found")
    my_edit(kb, mine.records[0]["record_id"], {"body": {"ru": "Проверить по расчёту."}})
    asked = [person_item(kb, s, "semantic_doubt", outcome="refuted") for s in made]
    with scope.operation(kb, runs.owner(), service=True):
        assert old_queue.once(kb) == {"doubts": 0, "changed": 0, "refuted": 3, "drafts": 2, "doubles": 0}
    assert [item_state(kb, i) for i in asked] == ["obsolete", "obsolete", "queued", "queued", "obsolete"]
    assert [status(kb, s) for s in made] == ["needs_review", "draft", "needs_review", "needs_review", "draft"]
    assert mark(kb, stands) == (0, PLACE["quote"]) and mark(kb, gone) is mark(kb, guessed) is None
    assert verify.open_count(kb) == 2
    assert {i["ref"] for i in verify.queue(kb, principal=verifier(kb))["items"]} == {
        f"atm:{s.records[0]['record_id']}" for s in (gone, guessed)}


@pytest.mark.parametrize("step", ["_refuted", "_doubles"])
def test_a_portion_is_locked_in_the_order_of_a_save(monkeypatch, step):
    """Вопросы идут в порядке, в каком их задали, а записи блокируются по возрастанию id, как в commit: иначе проход и
    сохранение нескольких записей ждали бы друг друга."""
    first, second = sorted([uuid7(), uuid7()])

    class Locked(Exception):
        pass

    def lock(_conn, pairs):
        raise Locked(pairs)
    monkeypatch.setattr(old_queue, "_open", lambda *_: [(uuid7(), uuid7(), r) for r in (second, first, second)])
    monkeypatch.setattr(records, "_ensure_agent", lambda *_: None)
    monkeypatch.setattr(records, "_lock_many", lock)
    with pytest.raises(Locked) as held:
        getattr(old_queue, step)(None, None)
    assert held.value.args[0] == [("atom", first), ("atom", second)]


def test_old_rows_of_the_check_are_closed_and_compared(kb, store, docs, monkeypatch):
    """0.1.0a19 ставила пункт пары вместо сравнения: он закрыт, и черновик сравнят. Пара, которую поставил поиск,
    остаётся, а запись, о которой уже спрашивают, второго пункта не получает."""
    monkeypatch.setattr(old_queue, "PORTION", 1)
    alone, asked, sought = made = [send(kb, store, docs, n) for n in range(3)]
    kb.execute("UPDATE review_item SET state = 'obsolete', closed_at = now() WHERE id = ANY(%s::uuid[])",
               ([semantic(alone), semantic(sought)],))
    refs = [f"atm:{s.records[0]['record_id']}" for s in made]
    old = [person_item(kb, s, "duplicate", pair=refs[2], rule="same_name") for s in (alone, asked)]
    rec = sought.records[0]
    with kb.transaction():
        mine = review.insert_item(kb, "atom", rec["record_id"], rec["revision_id"], "duplicate", changeset_id=None,
                                  details={"pair": refs[0], "rule": "same_name"}, agent="person:ann",
                                  at=datetime.now(timezone.utc))["id"]
    with scope.operation(kb, runs.owner(), service=True):
        assert old_queue.once(kb) == {"doubts": 0, "changed": 0, "refuted": 0, "drafts": 0, "doubles": 2}
    assert [item_state(kb, i) for i in (*old, mine)] == ["obsolete", "obsolete", "queued"]
    assert (verify.open_count(kb), verify.open_count(kb, doubles=True)) == (2, 1)
    assert {i["ref"] for i in verify.queue(kb, principal=verifier(kb))["items"]} == set(refs[:2])


@pytest.mark.parametrize("quote, verdict, after", [
    ("крепится одним анкером М10", ("confirmed", None), "auto_verified"),
    (OLD, ("uncertain", "quote_not_in_fragment"), "draft"),            # прежний текст о новой версии не говорит
])
def test_a_changed_file_is_compared_with_its_new_version(kb, store, docs, quote, verdict, after):
    s, changed = changed_note(kb, store, docs)
    assert one_verdict(kb, s, "confirmed", {"source": 0, "quote": quote}, item=changed) == verdict
    assert status(kb, s) == after and item_state(kb, changed) == "done"


def test_the_text_around_a_quote_is_given_and_may_prove_a_verdict(kb, store, docs, monkeypatch):
    """Цитату выбрала программа, писавшая запись: Каталист видит и текст вокруг неё, но без <private>, и может назвать
    место в нём."""
    (docs / NOTE).write_text(f"# Узел\n\n## Кронштейн\n\nСначала ставят уплотнитель.\n\n{OLD}\n\n"
                             "Шайба под гайкой нужна всегда. <private>Цена 4711 рублей</private>\n", encoding="utf-8")
    body = atom("@n", sources=[source_md(NOTE, OLD)])
    s = check.submit(kb, store, docs, [Proposal("atom", body, None)], agent=AUTHOR)
    p = verifier(kb, 1)
    [source] = verify.queue(kb, principal=p)["items"][0]["sources"]
    assert "Сначала ставят уплотнитель." in source["around"]["before"]
    assert "Шайба под гайкой нужна всегда." in source["around"]["after"] and "4711" not in str(source)
    monkeypatch.setattr(verify, "TEXT_ALL", 60)                          # места на всю порцию мало — окно уже
    [source] = verify.queue(kb, principal=p)["items"][0]["sources"]
    assert 0 < len(source["around"]["before"] + source["around"]["after"]) <= 60
    verify.record(kb, principal=p, item=semantic(s), outcome="refuted", confidence=0.95,
                  reason="Дальше сказано про шайбу.", place={"source": 0, "quote": "Шайба под гайкой нужна всегда"})
    finish(kb, p)
    assert mark(kb, s) == (0, "Шайба под гайкой нужна всегда")


def test_a_matched_fragment_with_its_words_is_applied(kb, store, docs):
    s = send(kb, store, docs, 1)
    assert one_verdict(kb, s, "confirmed", PLACE) == ("confirmed", None)
    assert status(kb, s) == "auto_verified"


# --- H1: Каталист не получает пунктов, которые проверяют его самого ---

def test_audit_of_catalysts_own_verdict_is_never_given_nor_batch_accepted(kb, store, docs, monkeypatch):
    from amemo import review_batch

    monkeypatch.setattr(review, "AUDIT_RATE", 1.0)            # выборка аудита берёт каждый вердикт
    kb.execute("UPDATE maintenance_state SET independent_review = true WHERE id = 1")     # аудит ведёт вторая модель
    s, other = send(kb, store, docs, 1), send(kb, store, docs, 2)
    assert one_verdict(kb, s, "confirmed", PLACE) == ("confirmed", None)
    audit = kb.execute("SELECT id::text FROM review_item WHERE record_id = %s AND reason = 'audit' "
                       "AND state = 'queued'", (s.records[0]["record_id"],)).fetchone()[0]
    calibration = person_item(kb, other, reason="calibration")
    warn = person_item(kb, other)
    assert verify.open_count(kb) == 2                          # смысл второй записи и замечание; аудит — не ему
    given = [i["item"] for i in verify.queue(kb, principal=verifier(kb, 10))["items"]]
    assert given == [semantic(other), warn]
    assert audit not in given and calibration not in given
    # даже с советом (например, из старой версии) аудит и калибровка группой не принимаются
    run = runs.start(kb, role="verifier", client="claude-code", requested="claude-opus-5-5", interval_end=None)
    for item_id in (audit, calibration):
        kb.execute("INSERT INTO catalyst_verdict (id, run_id, review_item_id, revision_id, kind, recommend, sure, "
                   "reason, state) SELECT %s, %s, id, atom_revision_id, 'recommendation', 'accept', true, "
                   "'Looks fine to me.', 'published' FROM review_item WHERE id = %s", (uuid7(), run, item_id))
    assert review_batch.preview(kb)["items"] == []
    shown = [{"item": i, "recommendation": str(kb.execute(
        "SELECT id FROM catalyst_verdict WHERE review_item_id = %s", (i,)).fetchone()[0])} for i in (audit, calibration)]
    out = review_batch.apply(kb, shown, agent="person:ann")
    assert out["applied"] == [] and {x["code"] for x in out["skipped"]} == {"not_eligible"}


# --- M1: отклонение Каталиста — не итоговое решение человека ---

def test_a_refutation_never_rejects_it_goes_to_the_person_as_advice(kb, store, docs):
    """N1: Каталист записи не отклоняет. «Опровергнуто» о записи, статус которой поставил человек, — пункт-сомнение ему
    с советом «отклонить» (не уверен, группой не принимается), причиной, местом и цитатой; другие пункты записи
    остаются открытыми."""
    from amemo import review_batch

    s = send(kb, store, docs, 1)
    by_hand(kb, s)
    calibration = person_item(kb, s, reason="calibration")
    assert one_verdict(kb, s, "refuted", PLACE) == ("refuted", None)
    assert status(kb, s) == "needs_review"
    assert item_state(kb, calibration) == "queued"
    doubt = kb.execute("SELECT id::text FROM review_item WHERE record_id = %s AND reason = 'semantic_doubt' "
                       "AND state = 'queued'", (s.records[0]["record_id"],)).fetchone()[0]
    rec = review_batch.recommendations(kb, [doubt])[doubt]
    assert (rec["recommend"], rec["sure"], rec["quote"]) == ("reject", False, PLACE["quote"])
    assert rec["reason"] == "Значение совпадает с источником."
    assert review_batch.preview(kb)["items"] == []


# --- N1: подтверждение — только по цитате, которая что-то доказывает ---

@pytest.mark.parametrize("quote", ["кПа", "w0", "0,30 кПа"])
def test_a_short_quote_is_not_a_place(kb, store, docs, quote):
    s = send(kb, store, docs, 1)
    assert one_verdict(kb, s, "confirmed", {"source": 0, "quote": quote}) == ("uncertain", "quote_too_short")
    assert status(kb, s) == "draft"


def test_the_quote_is_found_after_the_checks_normalisation(kb, store, docs):
    s = send(kb, store, docs, 1)
    assert one_verdict(kb, s, "confirmed", {"source": 0, "quote": "ветровой  РАЙОН II: w0"}) == ("confirmed", None)


def test_a_number_of_the_record_missing_in_the_place_proves_nothing(kb, store, docs):
    wrong = check.submit(kb, store, docs, [Proposal("atom", distinct(5, label={"ru": "Давление района II: 0,38 кПа"}),
                                                    None)], agent=AUTHOR)
    assert one_verdict(kb, wrong, "confirmed", PLACE) == ("uncertain", "number_missing")


def test_the_numbers_of_the_record_in_the_place_let_it_through(kb, store, docs):
    right = check.submit(kb, store, docs, [Proposal("atom", distinct(6, label={"ru": "Давление района II: 0,30 кПа"}),
                                                    None)], agent=AUTHOR)
    assert one_verdict(kb, right, "confirmed", PLACE) == ("confirmed", None)


def test_numbers_are_read_with_their_units():
    assert verify.numbers("Давление 0,30 кПа, шаг 1500 мм, 12 % и 5") == ["0.30кпа", "1500мм", "12%", "5"]


# --- M5: копии командного кристалла Каталисту не выдаются и группой не принимаются ---

def test_team_copy_records_are_left_to_the_team(kb, store, docs):
    from amemo import crystals, review_batch

    team_rec, mine = send(kb, store, docs, 1), send(kb, store, docs, 2)
    warn = person_item(kb, team_rec)
    work = crystals.create(kb, "Команда", agent="person:ann")["id"]
    crystals.move(kb, work, [f"atm:{team_rec.records[0]['record_id']}"], agent="person:ann")
    kb.execute("INSERT INTO remote (id, name, url, token, token_id, crystal, crystal_name, role, member, state) "
               "VALUES (%s, 'team', 'http://127.0.0.1:8767', 'amt_x', %s, %s, 'Команда', 'member', %s, "
               "'connected')", (uuid7(), uuid7(), work, uuid7()))
    assert verify.open_count(kb) == 1
    given = [i["item"] for i in verify.queue(kb, principal=verifier(kb))["items"]]
    assert given == [semantic(mine)]
    run = runs.start(kb, role="verifier", client="claude-code", requested="claude-opus-5-5", interval_end=None)
    kb.execute("INSERT INTO catalyst_verdict (id, run_id, review_item_id, revision_id, kind, recommend, sure, reason, "
               "state) SELECT %s, %s, id, atom_revision_id, 'recommendation', 'accept', true, 'Fine as it is.', "
               "'published' FROM review_item WHERE id = %s", (uuid7(), run, warn))
    assert review_batch.preview(kb)["items"] == []


def test_an_item_of_a_connected_crystal_does_not_block_the_queue_of_a_program(kb, store, docs):
    """Taking an item changes its row, and there only the exchange does. The person still sees it."""
    theirs, mine = send(kb, store, docs, 1), send(kb, store, docs, 2)
    cloud(kb, f"atm:{theirs.records[0]['record_id']}")
    assert [str(i["id"]) for i in review.claim(kb, agent="model:other", limit=5)] == [semantic(mine)]
    assert semantic(theirs) in [str(i["id"]) for i in review.items(kb)]


def test_verdicts_that_fail_twice_are_void_and_their_items_wait_again(kb, store, docs, monkeypatch):
    s = send(kb, store, docs, 1)
    p = verifier(kb, 1)
    verify.queue(kb, principal=p)
    verify.record(kb, principal=p, item=semantic(s), outcome="confirmed", confidence=0.95,
                  reason="Источник даёт то же давление.", place=PLACE)

    def broken(*_args, **_kwargs):
        raise KeyError("kind")

    monkeypatch.setattr(review, "resolve", broken)
    with pytest.raises(KeyError):
        finish(kb, p)
    assert verify.seal(kb, p.run_id) == {"verified": 0, "to_person": 0, "undecided": 0, "void": 1}
    assert status(kb, s) == "draft" and item_state(kb, semantic(s)) == "queued"


def test_verifier_selection_precedes_limits_counts_and_replay(kb, store, docs):
    hidden, visible = (send(kb, store, docs, n) for n in (1, 2))
    selection = scope.Selection(atoms=frozenset({visible.records[0]["record_id"]}))
    with scope.operation(kb, runs.owner(), selection=selection, service=True):
        assert verify.open_count(kb) == 1
        assert review.stats(kb)["queue"]["semantic"]["queued"] == 1
        p = verifier(kb, 1)
    for _ in range(2):
        batch = verify.queue(kb, principal=p)
        assert batch["issued"] == 1 and [i["item"] for i in batch["items"]] == [semantic(visible)]
    with pytest.raises(verify.Refused):
        verify.record(kb, principal=p, item=semantic(hidden), outcome="doubt", confidence=0.1, reason="Needs review.")
    verify.record(kb, principal=p, item=semantic(visible), outcome="confirmed", confidence=0.95,
                  reason="Источник даёт то же давление.", place=PLACE)
    assert finish(kb, p)["verified"] == 1
    assert item_state(kb, semantic(hidden)) == "queued" and status(kb, hidden) == "draft"


def test_replaying_old_verifier_cannot_use_another_runs_lease(kb, store, docs):
    s = send(kb, store, docs, 1)
    item = semantic(s)
    first, second = verifier(kb, 1), verifier(kb, 1)
    assert verify.queue(kb, principal=first)["issued"] == 1
    verify.record(kb, principal=first, item=item, outcome="doubt", confidence=0.4, reason="Needs review.")
    kb.execute("UPDATE review_item SET claimed_until=now()-interval '1 second' WHERE id=%s", (item,))
    assert verify.queue(kb, principal=second)["issued"] == 1
    assert finish(kb, first) == {"verified": 0, "to_person": 0, "undecided": 0, "void": 1}     # closed for good
    assert status(kb, s) == "draft" and item_state(kb, item) == "claimed"
    verify.record(kb, principal=second, item=item, outcome="confirmed", confidence=0.95,
                  reason="Источник даёт то же давление.", place=PLACE)
    assert finish(kb, second)["verified"] == 1
