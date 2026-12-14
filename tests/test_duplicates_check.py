"""Проверка записи — та же вещь (same_thing, план 2026-12-15-amemo-duplicates, задача 5): вторая запись вещи от
агента отклоняется с указанием, что делать; человек получает только замечание; «это другая вещь» сохраняет причину."""
import uuid

import pytest

from amemo import api, check, db, duplicates, records

MODEL, PERSON = "model:cowork", "person:owner"
OWNER = {"kind": "person", "label": {"ru": "Пальчиковский В.В."}}


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    db.prepare(pg)
    return pg


def submit(kb, store, agent, *proposals, links=None):
    return api.submit(kb, store, None, agent=agent, links=links,
                      proposals=[p if "payload" in p else {"target": "atom", "payload": p} for p in proposals])


def first(kb, store):
    done = submit(kb, store, MODEL, {**OWNER, "key": "palchikovsky_vv", "summary_plain": {"ru": "Главный инженер."}})
    return done["records"][0]["ref"]


def refused(kb, store, agent, *proposals):
    with pytest.raises(api.CheckRejected) as e:
        submit(kb, store, agent, *proposals)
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


def test_import_path_only_warns_and_queues_duplicate(kb, store):
    ref = first(kb, store)
    made = check.submit(kb, store, None, [check.Proposal("atom", dict(OWNER))], agent="model:importer")
    assert made.state == "approved"
    [item] = made.queued
    assert item["reason"] == "duplicate"
    details = kb.execute("SELECT details FROM review_item WHERE id = %s", (item["id"],)).fetchone()[0]
    assert details["pair"] == ref and details["rule"] == "same_name"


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
