"""Проверка записи — та же вещь (same_thing, план 2026-12-15-amemo-duplicates, задача 5): вторая запись вещи от
агента отклоняется с указанием, что делать; человек получает только замечание; «это другая вещь» сохраняет причину."""
import uuid

import pytest

from amemo import api, check, crystals, db, duplicates, records, rights
from maintenance_support import cloud
from merge_support import link

MODEL, PERSON = "model:cowork", "person:owner"
OWNER = {"kind": "person", "label": {"ru": "Пальчиковский В.В."}}


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    db.prepare(pg)
    return pg


def submit(kb, store, agent, *proposals, links=None, crystal=None):
    return api.submit(kb, store, None, agent=agent, links=links, crystal=crystal,
                      proposals=[p if "payload" in p else {"target": "atom", "payload": p} for p in proposals])


def first(kb, store):
    done = submit(kb, store, MODEL, {**OWNER, "key": "palchikovsky_vv", "summary_plain": {"ru": "Главный инженер."}})
    return done["records"][0]["ref"]


def refused(kb, store, agent, *proposals, crystal=None):
    with pytest.raises(api.CheckRejected) as e:
        submit(kb, store, agent, *proposals, crystal=crystal)
    return [i for i in e.value.issues if i["code"] == "same_thing"]


def test_agent_second_person_with_other_key_is_refused(kb, store):
    ref = first(kb, store)
    [issue] = refused(kb, store, MODEL, {**OWNER, "key": "palchikovsky", "summary_plain": {"ru": "Подписал акт."}})
    assert issue["severity"] == "violation"
    assert issue["message"] == (
        f'Not written: this person has the same name as {ref} "Пальчиковский В.В." (same name). Do not create a '
        f'second record of one thing: add what is new to {ref} (an edit with "record_id": "{ref}" and '
        f'"base_revision": 1) or refer to it in about or a link. If it is a different person, submit this proposal '
        f'again with "distinct_from": [{{"ref": "{ref}", "reason": "<how they differ>"}}].')
    assert kb.execute("SELECT count(*) FROM atom WHERE kind = 'person'").fetchone()[0] == 1


def test_initials_and_word_order_are_refused_too(kb, store):
    ref = first(kb, store)
    [issue] = refused(kb, store, MODEL, {"kind": "person", "label": {"ru": "В. В. Пальчиковский"}})
    assert f'{ref} "Пальчиковский В.В." (same surname with compatible initials)' in issue["message"]


def test_declared_distinct_is_written_with_its_reason(kb, store):
    ref = first(kb, store)
    why = "Another Palchikovsky: the father, a retired builder."
    done = submit(kb, store, MODEL, {"target": "atom", "payload": {**OWNER, "summary_plain": {"ru": "Отец."}},
                                     "distinct_from": [{"ref": ref, "reason": why}]})
    new = uuid.UUID(done["records"][0]["record_id"])
    old = uuid.UUID(ref[4:])
    row = kb.execute("SELECT reason, agent, changeset_id FROM distinct_pair WHERE a = %s AND b = %s",
                     sorted([old, new])).fetchone()
    assert row[0] == why and row[1] == MODEL and str(row[2]) == done["changeset_id"]
    [info] = [i for i in done["report"]["issues"] if i["code"] == "same_thing"]
    assert info["severity"] == "info" and info["details"]["declared"] == [{"ref": ref, "reason": why}]
    assert duplicates.distinct(kb, old, new)
    # объявленная пара больше не кандидат
    assert duplicates.candidates(kb, OWNER, exclude=[new], of=new) == []


def test_an_agent_is_told_of_a_card_in_another_own_crystal(kb, store):
    """Where it only reads it can only refer to the card. A cloud crystal is not searched."""
    ref, other = first(kb, store), crystals.create(kb, "Дом", agent=PERSON)["id"]
    [issue] = refused(kb, store, MODEL, dict(OWNER), crystal=other)
    assert f"add what is new to {ref}" in issue["message"]
    both = frozenset({crystals.main_id(kb), uuid.UUID(other)})
    with rights.using(kb, rights.Rights(("codex",), both, frozenset({uuid.UUID(other)}))):
        [issue] = refused(kb, store, MODEL, dict(OWNER), crystal=other)
    assert f"refer to {ref} in about or a link. If it" in issue["message"] and "record_id" not in issue["message"]
    done = submit(kb, store, MODEL, {"target": "atom", "payload": dict(OWNER), "distinct_from": [
        {"ref": ref, "reason": "Another Palchikovsky: the father, a retired builder."}]}, crystal=other)
    assert duplicates.distinct(kb, ref[4:], done["records"][0]["record_id"])
    third = crystals.create(kb, "Дача", agent=PERSON)["id"]
    cloud(kb, ref, done["records"][0]["ref"])
    assert submit(kb, store, MODEL, dict(OWNER), crystal=third)["records"]


def test_declaration_needs_a_reason_and_a_real_record(kb, store):
    ref = first(kb, store)
    with pytest.raises(api.CheckRejected) as e:
        submit(kb, store, MODEL, {"target": "atom", "payload": OWNER, "distinct_from": [{"ref": ref, "reason": ""}]})
    assert any(i["code"] == "schema" and "distinct_from" in i["path"] for i in e.value.issues)
    with pytest.raises(api.CheckRejected) as e:
        submit(kb, store, MODEL, {"target": "atom", "payload": OWNER,
                                  "distinct_from": [{"ref": "atm:no_such_key", "reason": "another man"}]})
    assert any(i["code"] == "schema" for i in e.value.issues)


def test_person_is_never_refused(kb, store):
    ref = first(kb, store)
    done = submit(kb, store, PERSON, {**OWNER, "summary_plain": {"ru": "Другой человек."}})
    [issue] = [i for i in done["report"]["issues"] if i["code"] == "same_thing"]
    assert issue["severity"] == "warning" and ref in issue["message"]
    assert done["records"][0]["status"] == "verified" and done["queued"] == []


def test_two_notes_with_one_title_are_not_duplicates(kb, store):
    note = {"kind": "note", "label": {"ru": "Совещание 12.12"}, "summary_plain": {"ru": "Сроки."},
            "body": {"ru": "Обсудили сроки."}, "basis": "author"}
    submit(kb, store, PERSON, note)
    done = submit(kb, store, PERSON, {**note, "body": {"ru": "Обсудили бюджет."}})
    assert not [i for i in done["report"]["issues"] if i["code"] == "same_thing"]


def test_ordinary_note_does_not_look_for_names(kb, store, monkeypatch):
    def boom(*a, **kw):
        raise AssertionError("candidates for a kind that names nothing")
    monkeypatch.setattr(duplicates, "candidates", boom)
    submit(kb, store, PERSON, {"kind": "note", "label": {"ru": "Мысль"}, "summary_plain": {"ru": "Текст."},
                              "body": {"ru": "Текст."}, "basis": "author"})


def test_same_batch_twice_is_refused(kb, store):
    [issue] = refused(kb, store, MODEL, {**OWNER, "ref": "@a"}, {**OWNER, "ref": "@b"})
    assert issue["ref"] == "@b" and '@a "Пальчиковский В.В." (same name)' in issue["message"]


def test_other_kind_is_not_the_same_thing(kb, store):
    first(kb, store)
    done = submit(kb, store, MODEL, {"kind": "organization", "label": {"ru": "Пальчиковский В.В."}})
    assert not [i for i in done["report"]["issues"] if i["code"] == "same_thing"]


def test_import_path_only_warns_and_the_record_is_compared_as_any_other(kb, store):
    """Пункт пары ставит поиск, а не проверка: иначе запись не сравнили бы с источником."""
    ref = first(kb, store)
    made = check.submit(kb, store, None, [check.Proposal("atom", dict(OWNER))], agent="model:importer")
    assert made.state == "approved"
    [item] = made.queued
    assert item["reason"] == "warning"
    details = kb.execute("SELECT details FROM review_item WHERE id = %s", (item["id"],)).fetchone()[0]
    assert "pair" not in details and [c["ref"] for c in details["candidates"] if c["code"] == "same_thing"] == [ref]


def test_on_a_team_server_the_check_names_the_pair(kb, store):
    """Там повторов никто не ищет."""
    firm = {"kind": "organization", "label": {"ru": "ООО Ромашка"}}
    ref = submit(kb, store, MODEL, firm)["records"][0]["ref"]
    kb.execute("INSERT INTO meta (key, value) VALUES ('team', '{}')")
    [item] = check.submit(kb, store, None, [check.Proposal("atom", firm)], agent="model:importer").queued
    details = kb.execute("SELECT details FROM review_item WHERE id = %s", (item["id"],)).fetchone()[0]
    assert (item["reason"], details["pair"], details["rule"]) == ("duplicate", ref, "same_name")


def test_agent_cannot_write_merged_into(kb, store):
    a = first(kb, store)
    b = submit(kb, store, MODEL, {"kind": "organization", "label": {"ru": "ООО Ромашка"}})["records"][0]["ref"]
    with pytest.raises(api.CheckRejected) as e:
        submit(kb, store, MODEL, {"kind": "note", "label": {"ru": "x"}, "body": {"ru": "x"}},
               links=[{"rel": "merged_into", "src": b, "dst": a}])
    assert any(i["code"] == "link_not_allowed" for i in e.value.issues)


def test_edit_that_takes_another_name_only_warns(kb, store):
    ref = first(kb, store)
    other = submit(kb, store, MODEL, {"kind": "person", "label": {"ru": "Иванов"}})["records"][0]
    done = submit(kb, store, MODEL, {"target": "atom", "record_id": other["record_id"], "base_revision": 1,
                                     "payload": {"kind": "person", "label": {"ru": "Иванов"},
                                                 "aliases": ["Пальчиковский В.В."]}})
    [issue] = [i for i in done["report"]["issues"] if i["code"] == "same_thing"]
    assert issue["severity"] == "warning" and ref in issue["message"]
    assert records.resolve(kb, ref)


# --- H3 рецензии: «это другая вещь» от модели — утверждение при создании, человек его снимает ---

WHY = "Another Palchikovsky: the father, a retired builder."


def declare(kb, store, ref, reason=WHY, record_id=None, payload=None):
    proposal = {"target": "atom", "payload": payload or {**OWNER, "summary_plain": {"ru": "Отец."}},
                "distinct_from": [{"ref": ref, "reason": reason}]}
    if record_id:
        proposal |= {"record_id": str(record_id), "base_revision": 1}
    return submit(kb, store, MODEL, proposal)


def test_h3_an_edit_cannot_mark_two_records_distinct(kb, store):
    x = submit(kb, store, MODEL, {"kind": "organization", "label": {"ru": "Анкер"}})["records"][0]["record_id"]
    y = submit(kb, store, MODEL, {"kind": "organization", "label": {"ru": "Анкер X"}})["records"][0]["record_id"]
    with pytest.raises(api.CheckRejected) as e:
        declare(kb, store, f"atm:{y}", record_id=x, payload={"kind": "organization", "label": {"ru": "Анкер"}})
    assert any(i["code"] == "schema" and "distinct_from" in i["path"] for i in e.value.issues)
    assert not duplicates.distinct(kb, x, y)


@pytest.mark.parametrize("reason", ["abc", "different", "<how they differ>", "Not the same person at all"[:12],
                                    "two different people"])
def test_h3_a_placeholder_or_a_word_is_not_a_reason(kb, store, reason):
    ref = first(kb, store)
    with pytest.raises(api.CheckRejected) as e:
        declare(kb, store, ref, reason=reason)
    assert any(i["code"] == "schema" for i in e.value.issues)


def test_h3_only_a_record_the_check_names_can_be_declared(kb, store):
    first(kb, store)
    other = submit(kb, store, MODEL, {"kind": "person", "label": {"ru": "Иванов Иван"}})["records"][0]["ref"]
    with pytest.raises(api.CheckRejected) as e:
        declare(kb, store, other)
    assert any(i["code"] == "schema" and "is not a record this proposal would repeat" in i["message"]
               for i in e.value.issues)


def test_h3_a_model_claim_stands_until_a_strong_fact_and_a_person_withdraws_it(kb, store):
    ref = first(kb, store)
    new = declare(kb, store, ref)["records"][0]["record_id"]
    old = ref[4:]
    mark = duplicates.distinct_mark(kb, old, new)
    assert mark["agent"] == MODEL and not mark["by_person"]
    assert duplicates.scan(kb)["queued"] == []                          # одного имени против утверждения мало
    link(kb, "same_as", old, new)
    [q] = duplicates.scan(kb)["queued"]
    details = kb.execute("SELECT details FROM review_item WHERE id = %s", (q["id"],)).fetchone()[0]
    assert details["claim"]["reason"] == WHY
    kb.execute("UPDATE review_item SET state = 'done', closed_at = now() WHERE id = %s", (q["id"],))
    assert duplicates.scan(kb)["queued"] == []                          # один раз
    with pytest.raises(records.RecordError):
        duplicates.withdraw_distinct(kb, mark["id"], agent=MODEL)
    duplicates.withdraw_distinct(kb, mark["id"], agent=PERSON)
    assert not duplicates.distinct(kb, old, new) and duplicates.scan(kb)["pairs"] == 1


def test_h3_a_person_decision_is_final_until_that_person_withdraws_it(kb, store):
    ref = first(kb, store)
    new = submit(kb, store, PERSON, dict(OWNER))["records"][0]["record_id"]
    old = ref[4:]
    duplicates.mark_distinct(kb, old, new, agent=PERSON, reason="Father and son.")
    assert duplicates.decided_distinct(kb, old, new) and duplicates.scan(kb)["pairs"] == 0
    mark = duplicates.distinct_mark(kb, old, new)
    duplicates.withdraw_distinct(kb, mark["id"], agent=PERSON)
    assert duplicates.scan(kb)["pairs"] == 1
    assert api.record(kb, ref)["distinct"] == []


def test_m4_a_common_first_name_does_not_hide_the_same_full_name(kb, store):
    many = [records.Item("atom", {"kind": "person", "label": {"ru": f"Иван Сидоров {i}"}})
            for i in range(duplicates.ROWS_MAX + 10)]
    records.commit(kb, many, agent=MODEL)
    target = submit(kb, store, PERSON, {"kind": "person", "label": {"ru": "Иван Петров"}})["records"][0]["ref"]
    issues = refused(kb, store, MODEL, {"kind": "person", "label": {"ru": "Иван Петров"}})
    assert any(i["severity"] == "violation" and target in i["message"] for i in issues)
    assert any(i["severity"] == "info" and "were all checked" in i["message"] for i in issues)
