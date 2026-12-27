"""Стадия проверки обхода (спецификация 2026-12-15, раздел 1; план, Р1–Р4): Каталист берёт порцию очереди, ставит
вердикты и рекомендации, а применяет их сервер только после конца запуска; рекомендация ничего не меняет; своя запись
и несмысловая причина Каталисту не решаются ни одним инструментом."""
from datetime import datetime, timezone

import pytest

from amemo import api, authorship, check, db, link_review, records, review
from amemo.check import Proposal
from amemo.ids import uuid7
from amemo.maintenance import progress, runs, verify
from catalyst_support import distinct
from check_support import CHECK_PACK, PDF, atom, source_pdf
from maintenance_support import cloud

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


def person_item(conn, result, reason="warning") -> str:
    rec = result.records[0]
    with conn.transaction():
        records._ensure_agent(conn, "person:ann")
        item = review.insert_item(conn, "atom", rec["record_id"], rec["revision_id"], reason,
                                  changeset_id=result.changeset_id, details={}, agent="person:ann",
                                  at=datetime.now(timezone.utc))
    return str(item["id"])


def verifier(conn, semantic_n=5, other_n=5, stage=None):
    flags = [f"semantic:{semantic_n}", f"other:{other_n}"] + ([f"stage:{stage}"] if stage is not None else [])
    run = runs.start(conn, role="verifier", client="claude-code", requested="claude-opus-5-5", interval_end=None,
                     flags=flags)
    return runs.RunPrincipal(run_id=run, role="verifier", agent="model:claude-code", model=None,
                             model_source="unknown")


def finish(conn, p, state="done"):
    conn.execute("UPDATE maintenance_run SET observed_model = 'claude-opus-5-5', model_source = 'observed' "
                 "WHERE id = %s", (p.run_id,))
    runs.finish(conn, p.run_id, state=state, reason=None if state == "done" else "timeout")
    return verify.seal(conn, p.run_id)


def status(conn, result) -> str:
    return conn.execute("SELECT status FROM atom WHERE id = %s", (result.records[0]["record_id"],)).fetchone()[0]


def item_state(conn, item) -> str:
    return conn.execute("SELECT state FROM review_item WHERE id = %s", (item,)).fetchone()[0]


def test_split_shares_the_budget():
    assert verify.split(100, 586, 310) == (60, 40)
    assert verify.split(100, 10, 310) == (10, 90)
    assert verify.split(100, 586, 5) == (95, 5)
    assert verify.split(25, 0, 0) == (0, 0)


def test_stage_text_is_english_and_exact():
    assert verify.STAGE.startswith("Review stage. You are Catalyst, checking the owner's review queue.")
    assert "Never guess: not sure is a fine answer." in verify.STAGE
    assert not any("Ѐ" <= c <= "ӿ" for c in verify.STAGE)
    assert verify.prompt(15, 10).endswith("This batch: up to 15 semantic items and up to 10 other items.")


def test_batch_is_oldest_first_and_never_catalysts_own(kb, store, docs):
    first, second = send(kb, store, docs, 1), send(kb, store, docs, 2)
    own = send(kb, store, docs, 3, agent=KEEPER)
    warn = person_item(kb, first)
    own_warn = person_item(kb, own)
    out = verify.queue(kb, principal=verifier(kb, 5, 5))
    got = [i["item"] for i in out["items"]]
    assert got == [semantic(first), semantic(second), warn]
    assert semantic(own) not in got and own_warn not in got
    assert out["items"][0]["sources"][0]["quote"] == PAGE2
    assert item_state(kb, semantic(first)) == "claimed" and item_state(kb, warn) == "queued"


def test_verdicts_wait_for_the_run_and_then_apply(kb, store, docs):
    ok, bad, unsure, none = (send(kb, store, docs, n) for n in range(4))
    p = verifier(kb, 4, 0)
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
    assert counts == {"verified": 1, "to_person": 3, "recommended": 0, "void": 0}
    assert (status(kb, ok), status(kb, bad), status(kb, unsure), status(kb, none)) == (
        "auto_verified", "needs_review", "needs_review", "needs_review")
    row = kb.execute("SELECT agent, run_id, model, place->>'quote', place->>'model_source' FROM verification "
                     "WHERE review_item_id = %s", (semantic(ok),)).fetchone()
    assert row == (KEEPER, p.run_id, "claude-opus-5-5", "w0 = 0,30 кПа", "observed")
    doubt = kb.execute("SELECT details->>'note' FROM review_item WHERE reason = 'semantic_doubt' AND record_id = %s",
                       (unsure.records[0]["record_id"],)).fetchone()[0]
    assert doubt == "Это значение для района II или для всех районов?"
    assert kb.execute("SELECT count(*) FROM atom_revision WHERE atom_id = %s",
                      (bad.records[0]["record_id"],)).fetchone()[0] == 1


def test_an_unfinished_run_changes_nothing(kb, store, docs):
    s = send(kb, store, docs, 1)
    p = verifier(kb, 1, 0)
    verify.queue(kb, principal=p)
    verify.record(kb, principal=p, item=semantic(s), outcome="confirmed", confidence=0.95,
                  reason="Источник даёт то же давление.", place=PLACE)
    assert finish(kb, p, state="failed")["void"] == 1
    assert status(kb, s) == "draft" and item_state(kb, semantic(s)) == "queued"


def test_the_pass_progress_shows_what_the_verifier_checks_and_how_far(kb, store, docs):
    first = send(kb, store, docs, 1)
    send(kb, store, docs, 2)
    p = verifier(kb, 2, 0)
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
    first = verifier(kb, 1, 0, stage=3)
    verify.queue(kb, principal=first)
    verify.record(kb, principal=first, item=semantic(a), outcome="confirmed", confidence=0.95,
                  reason="Источник даёт то же давление.", place=PLACE)
    finish(kb, first)
    second = verifier(kb, 1, 0, stage=3)
    out = progress.progress(kb)
    assert (out["total"], out["seen"]) == (3, 1)          # the next chunk does not start the count over
    verify.queue(kb, principal=second)
    verify.record(kb, principal=second, item=semantic(b), outcome="confirmed", confidence=0.95,
                  reason="Источник даёт то же давление.", place=PLACE)
    out = progress.progress(kb)
    assert (out["total"], out["seen"]) == (3, 2) and len(out["recent"]) == 2


def test_a_refuted_record_counts_once_after_its_chunk_is_sealed(kb, store, docs):
    a, _b = (send(kb, store, docs, n) for n in (1, 2))
    first = verifier(kb, 1, 0, stage=2)
    verify.queue(kb, principal=first)
    verify.record(kb, principal=first, item=semantic(a), outcome="refuted", confidence=0.9,
                  reason="В источнике другое значение.", place=PLACE)
    finish(kb, first)                      # the seal adds a recommendation on the new semantic_doubt item
    verifier(kb, 1, 0, stage=2)
    out = progress.progress(kb)
    assert (out["total"], out["seen"]) == (2, 1)
    assert [r["ref"] for r in out["recent"]] == [f"atm:{a.records[0]['record_id']}"]


def test_a_doubt_item_another_model_left_counts_as_stage_work(kb, store, docs):
    s = send(kb, store, docs, 1)
    out = review.resolve(kb, semantic(s), "uncertain", confidence=0.4, agent="model:claude-code",
                         note="Не уверен, что значение для района II.")
    [doubt] = out["queued"]
    assert doubt["reason"] == "semantic_doubt"
    p = verifier(kb, 0, 1, stage=1)
    verify.queue(kb, principal=p)
    verify.recommend(kb, principal=p, item=str(doubt["id"]), recommendation="accept", sure=True,
                     reason="Источник даёт значение для района II.")
    got = progress.progress(kb)
    assert (got["total"], got["seen"]) == (1, 1)
    assert [r["ref"] for r in got["recent"]] == [f"atm:{s.records[0]['record_id']}"]


def test_a_recommendation_changes_nothing(kb, store, docs):
    s = send(kb, store, docs, 1)
    warn = person_item(kb, s)
    p = verifier(kb, 0, 1)
    verify.queue(kb, principal=p)
    verify.recommend(kb, principal=p, item=warn, recommendation="accept", sure=True,
                     reason="Замечание автопроверки не касается смысла.")
    assert finish(kb, p)["recommended"] == 1
    assert item_state(kb, warn) == "queued" and status(kb, s) == "draft"
    assert kb.execute("SELECT state, recommend, sure FROM catalyst_verdict WHERE review_item_id = %s",
                      (warn,)).fetchone() == ("published", "accept", True)
    assert verify.queue(kb, principal=verifier(kb, 0, 5))["items"] == []        # повторно не выдаётся


def test_wrong_kind_of_answer_and_foreign_items_are_refused(kb, store, docs):
    s, other = send(kb, store, docs, 1), send(kb, store, docs, 2)
    warn = person_item(kb, s)
    p = verifier(kb, 1, 1)
    verify.queue(kb, principal=p)
    with pytest.raises(api.Rejected) as e:
        verify.record(kb, principal=p, item=warn, outcome="confirmed", confidence=0.9, reason="Всё верно тут.",
                      place=PLACE)
    assert e.value.code == "semantic_only"
    with pytest.raises(api.Rejected) as e:
        verify.recommend(kb, principal=p, item=semantic(s), recommendation="accept", sure=True, reason="Всё верно.")
    assert e.value.code == "not_semantic"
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
    p = verifier(kb, 1, 0)
    with pytest.raises(link_review.Denied):                         # инструменты связей роли verifier закрыты
        link_review.propose(kb, principal=p, rel="answers", src={}, dst={}, reason="The note answers it well",
                            rules_version="linking/1")
    verify.queue(kb, principal=p)
    assert status(kb, s) == "draft"


def test_the_item_view_shows_who_verified_against_what(kb, store, docs):
    s = send(kb, store, docs, 1)
    p = verifier(kb, 1, 0)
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
    got = [i["item"] for i in verify.queue(kb, principal=verifier(kb, 5, 5))["items"]]
    assert got == [semantic(shown)]
    assert verify.open_counts(kb) == (0, 0)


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


def one_verdict(kb, s, outcome, place):
    p = verifier(kb, 1, 0)
    verify.queue(kb, principal=p)
    verify.record(kb, principal=p, item=semantic(s), outcome=outcome, confidence=0.95,
                  reason="Значение совпадает с источником.", place=place)
    finish(kb, p)
    return kb.execute("SELECT outcome, place->>'unverified' FROM verification WHERE review_item_id = %s",
                      (semantic(s),)).fetchone()


@pytest.mark.parametrize("outcome", ["confirmed"])
def test_an_empty_fragment_sends_the_item_to_a_person(kb, store, docs, outcome):
    s = send(kb, store, docs, 1)
    tamper(kb, s, quote=None)
    assert one_verdict(kb, s, outcome, {"source": 0, "quote": "anything at all"}) == ("uncertain", "no_fragment")
    assert status(kb, s) == "needs_review"


def test_a_fragment_the_check_did_not_find_sends_the_item_to_a_person(kb, store, docs):
    s = send(kb, store, docs, 1)
    tamper(kb, s, verdict="not_found")
    assert one_verdict(kb, s, "confirmed", PLACE) == ("uncertain", "no_fragment")
    assert status(kb, s) == "needs_review"


def test_words_not_in_the_fragment_send_the_item_to_a_person(kb, store, docs):
    s = send(kb, store, docs, 1)
    assert one_verdict(kb, s, "confirmed", {"source": 0, "quote": "w0 = 0,38 кПа"}) == (
        "uncertain", "quote_not_in_fragment")
    assert status(kb, s) == "needs_review"


def test_an_open_source_changed_item_sends_the_item_to_a_person(kb, store, docs):
    s = send(kb, store, docs, 1)
    person_item(kb, s, reason="source_changed")
    assert one_verdict(kb, s, "confirmed", PLACE) == ("uncertain", "source_changed")
    assert status(kb, s) == "needs_review"


def test_a_matched_fragment_with_its_words_is_applied(kb, store, docs):
    s = send(kb, store, docs, 1)
    assert one_verdict(kb, s, "confirmed", PLACE) == ("confirmed", None)
    assert status(kb, s) == "auto_verified"


# --- H1: Каталист не получает и не советует по пунктам, которые проверяют его самого ---

def test_audit_of_catalysts_own_verdict_is_never_given_nor_batch_accepted(kb, store, docs, monkeypatch):
    from amemo import review_batch

    monkeypatch.setattr(review, "AUDIT_RATE", 1.0)            # выборка аудита берёт каждый вердикт
    s, other = send(kb, store, docs, 1), send(kb, store, docs, 2)
    assert one_verdict(kb, s, "confirmed", PLACE) == ("confirmed", None)
    audit = kb.execute("SELECT id::text FROM review_item WHERE record_id = %s AND reason = 'audit' "
                       "AND state = 'queued'", (s.records[0]["record_id"],)).fetchone()[0]
    calibration = person_item(kb, other, reason="calibration")
    warn = person_item(kb, other)
    given = [i["item"] for i in verify.queue(kb, principal=verifier(kb, 0, 10))["items"]]
    assert given == [warn]
    assert audit not in given and calibration not in given
    assert verify.open_counts(kb) == (1, 1)                    # смысловой второй записи и замечание; аудит — не ему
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
    """N1: Каталист записи не отклоняет. «Опровергнуто» — пункт-сомнение человеку с советом «отклонить» (не уверен,
    группой не принимается), причиной, местом и цитатой; другие пункты записи остаются открытыми."""
    from amemo import review_batch

    s = send(kb, store, docs, 1)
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
    assert "Refuted never changes the record: it sends the item to the owner" in verify.STAGE


# --- N1: подтверждение — только по цитате, которая что-то доказывает ---

@pytest.mark.parametrize("quote", ["кПа", "w0", "0,30 кПа"])
def test_a_short_quote_is_not_a_place(kb, store, docs, quote):
    s = send(kb, store, docs, 1)
    assert one_verdict(kb, s, "confirmed", {"source": 0, "quote": quote}) == ("uncertain", "quote_too_short")
    assert status(kb, s) == "needs_review"


def test_the_quote_is_found_after_the_checks_normalisation(kb, store, docs):
    s = send(kb, store, docs, 1)
    assert one_verdict(kb, s, "confirmed", {"source": 0, "quote": "ветровой  РАЙОН II: w0"}) == ("confirmed", None)


def test_a_number_of_the_record_missing_in_the_place_sends_it_to_a_person(kb, store, docs):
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
    given = [i["item"] for i in verify.queue(kb, principal=verifier(kb, 5, 5))["items"]]
    assert given == [semantic(mine)]
    assert verify.open_counts(kb) == (0, 0)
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
    p = verifier(kb, 1, 0)
    verify.queue(kb, principal=p)
    verify.record(kb, principal=p, item=semantic(s), outcome="confirmed", confidence=0.95,
                  reason="Источник даёт то же давление.", place=PLACE)

    def broken(*_args, **_kwargs):
        raise KeyError("kind")

    monkeypatch.setattr(review, "resolve", broken)
    with pytest.raises(KeyError):
        finish(kb, p)
    assert verify.seal(kb, p.run_id) == {"verified": 0, "to_person": 0, "recommended": 0, "void": 1}
    assert status(kb, s) == "draft" and item_state(kb, semantic(s)) == "queued"


def test_verifier_selection_precedes_limits_counts_and_replay(kb, store, docs):
    from amemo.catalyst import scope

    hidden, visible = (send(kb, store, docs, n) for n in (1, 2))
    selection = scope.Selection(atoms=frozenset({visible.records[0]["record_id"]}))
    with scope.operation(kb, runs.owner(), selection=selection, service=True):
        assert verify.open_counts(kb)[0] == 1
        assert review.stats(kb)["queue"]["semantic"]["queued"] == 1
        p = verifier(kb, 1, 0)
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
    first, second = verifier(kb, 1, 0), verifier(kb, 1, 0)
    assert verify.queue(kb, principal=first)["issued"] == 1
    verify.record(kb, principal=first, item=item, outcome="doubt", confidence=0.4, reason="Needs review.")
    kb.execute("UPDATE review_item SET claimed_until=now()-interval '1 second' WHERE id=%s", (item,))
    assert verify.queue(kb, principal=second)["issued"] == 1
    assert finish(kb, first) == {"verified": 0, "to_person": 0, "recommended": 0, "void": 1}     # closed for good
    assert status(kb, s) == "draft" and item_state(kb, item) == "claimed"
    verify.record(kb, principal=second, item=item, outcome="confirmed", confidence=0.95,
                  reason="Источник даёт то же давление.", place=PLACE)
    assert finish(kb, second)["verified"] == 1
