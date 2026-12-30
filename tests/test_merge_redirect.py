"""Переадресация объединённой записи (план 2026-12-15-amemo-duplicates, задача 7): ключ и id ведут на остающуюся,
страница объединённой показывает её саму с полосой, записи «о ней» — о остающейся, тела ревизий не переписываются."""
import pytest

from amemo import api, db, lookup, merges, records
from merge_support import MODEL, OWNER, PERSON, owner_pair, put


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    db.prepare(pg)
    return pg


def test_key_and_id_of_the_retired_record_lead_to_the_survivor(kb):
    a, b = owner_pair(kb)
    merges.merge(kb, a, b, agent=PERSON)
    assert records.resolve(kb, "atm:palchikovsky", follow_merge=True) == ("atom", a)
    assert records.resolve(kb, f"atm:{b}", follow_merge=True) == ("atom", a)
    assert records.resolve(kb, f"atm:{b}") == ("atom", b)                # без переадресации — сама запись


def test_page_of_the_retired_record_shows_it_with_the_bar(kb):
    a, b = owner_pair(kb)
    done = merges.merge(kb, a, b, agent=PERSON)
    view = api.record(kb, f"atm:{b}")
    assert view["ref"] == f"atm:{b}" and view["status"] == "superseded"
    into = view["merge"]["into"]
    assert into["ref"] == f"atm:{a}" and into["label"] == "Пальчиковский В.В." and into["id"] == done["id"]
    assert into["undoable"] is True and into["auto"] is False
    survivor = api.record(kb, f"atm:{a}")
    assert [m["ref"] for m in survivor["merge"]["merged"]] == [f"atm:{b}"] and survivor["merge"]["into"] is None


def test_lists_and_search_distinguish_a_merge_from_an_ordinary_replacement(kb):
    a, b = owner_pair(kb)
    other = put(kb, {**OWNER, "key": "other"})
    records.set_status(kb, "atom", other, "superseded", agent=PERSON)
    merges.merge(kb, a, b, agent=PERSON)
    for result in (api.record_list(kb, status="superseded"),
                   api.search(kb, "Пальчиковский", agent=PERSON, status="superseded")):
        flags = {i["ref"]: i.get("merged", False) for i in result["items"]}
        assert flags == {f"atm:{b}": True, f"atm:{other}": False}


def test_agent_get_follows_the_redirect(kb):
    a, b = owner_pair(kb)
    merges.merge(kb, a, b, agent=PERSON)
    view = api.record_for_agent(kb, "atm:palchikovsky")
    assert view["ref"] == f"atm:{a}" and view["redirected_from"] == f"atm:{b}"


def test_records_about_the_retired_record_are_about_the_survivor(kb):
    a, b = owner_pair(kb)
    note = put(kb, {"kind": "note", "label": {"ru": "Встреча"}, "body": {"ru": "Акт."}, "about": [f"atm:{b}"]})
    merges.merge(kb, a, b, agent=PERSON)
    found = lookup.list_records(kb, about=f"atm:{a}")
    assert f"atm:{note}" in [r["ref"] for r in found["items"]]
    subjects = api.record_counts(kb, by="subject")["subject"]["items"]
    assert [(r["id"], r["n"]) for r in subjects] == [(f"atm:{a}", 1)]
    body = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (note,)).fetchone()[0]
    assert body["about"] == [f"atm:{b}"]                                  # тело ревизии не переписано


def test_a_new_reference_to_the_retired_key_is_kept_and_read_through_the_redirect(kb, store):
    """M1 рецензии: ссылка пишется как названа (atm:B); «о чём A» её находит, а после отмены она снова о B."""
    a, b = owner_pair(kb)
    done = merges.merge(kb, a, b, agent=PERSON)
    made = api.submit(kb, store, None, agent=MODEL, proposals=[{"target": "atom", "payload": {
        "kind": "note", "label": {"ru": "Звонок"}, "summary_plain": {"ru": "Сроки."},
        "body": {"ru": "Договорились о сроках."}, "basis": "assumed",
        "about": ["atm:palchikovsky"]}}])
    rid = made["records"][0]["record_id"]
    body = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
    assert body["about"] == [f"atm:{b}"]
    assert f"atm:{rid}" in [r["ref"] for r in lookup.list_records(kb, about=f"atm:{a}")["items"]]
    merges.undo(kb, done["id"], agent=PERSON)
    assert f"atm:{rid}" not in [r["ref"] for r in lookup.list_records(kb, about=f"atm:{a}")["items"]]
    assert f"atm:{rid}" in [r["ref"] for r in lookup.list_records(kb, about=f"atm:{b}")["items"]]


def test_a_restored_record_no_longer_redirects_and_no_loop_appears(kb):
    a, b = owner_pair(kb)
    merges.merge(kb, a, b, agent=PERSON)
    records.set_status(kb, "atom", b, "draft", agent=PERSON)              # восстановили без отмены
    assert records.merged_into(kb, b) is None
    assert records.resolve(kb, f"atm:{b}", follow_merge=True) == ("atom", b)
    merges.merge(kb, b, a, agent=PERSON)                                  # встречное объединение
    assert records.resolve(kb, f"atm:{a}", follow_merge=True) == ("atom", b)
    assert records.resolve(kb, f"atm:{b}", follow_merge=True) == ("atom", b)


def test_labels_of_the_retired_record_name_the_survivor(kb):
    a, b = owner_pair(kb)
    merges.merge(kb, a, b, agent=PERSON)
    got = lookup.labels(kb, [f"atm:{b}", f"atm:{a}"])
    assert got[f"atm:{b}"]["merged_into"] == {"ref": f"atm:{a}", "label": "Пальчиковский В.В."}
    assert "merged_into" not in got[f"atm:{a}"]


def test_edit_of_the_retired_record_points_to_the_survivor(kb, store):
    a, b = owner_pair(kb)
    merges.merge(kb, a, b, agent=PERSON)
    with pytest.raises(api.CheckRejected) as e:
        api.submit(kb, store, None, agent=MODEL, proposals=[{"target": "atom", "record_id": f"{b}",
                                                             "payload": dict(OWNER)}])
    [issue] = [i for i in e.value.issues if i["code"] == "retired_record"]
    assert issue["message"] == f"The record was merged into atm:{a}: read atm:{a} (amemo_get) and edit it instead"
