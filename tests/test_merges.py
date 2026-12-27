"""Объединение двух записей одной вещи (план 2026-12-15-amemo-duplicates, задача 6, решение 5)."""
import uuid

import pytest

from amemo import crystals, db, lookup, merges, review
from merge_support import MODEL, OWNER, PERSON, active_links, edit, link, owner_pair, put, retired_at, status


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def test_owner_pair_merges_into_one_live_record(kb):
    a, b = owner_pair(kb)
    note = put(kb, {"kind": "note", "label": {"ru": "Встреча"}, "body": {"ru": "Обсудили акт."},
                    "about": [f"atm:{b}"]})
    seen = link(kb, "see_also", note, b)
    done = merges.merge(kb, a, b, agent=PERSON)
    cur = lookup.get(kb, "atom", a)
    assert cur["summary_plain"]["ru"] == "Главный инженер проекта.\n\nПодписал акт приёмки."
    assert cur["key"] == "palchikovsky_vv" and cur["label"] == OWNER["label"]
    assert status(kb, b) == "superseded" and status(kb, a) == "draft"
    assert retired_at(kb, seen) is not None
    assert ("see_also", note, a) in active_links(kb, note)
    assert active_links(kb, b) == [("merged_into", b, a)]
    assert len(lookup.history(kb, "atom", b)) == 1                      # ревизии второй записи не тронуты
    assert lookup.history(kb, "atom", a)[-1]["changeset_id"] == uuid.UUID(done["changeset_id"])
    reason, agent = kb.execute("SELECT reason, agent FROM changeset WHERE id = %s", (done["changeset_id"],)).fetchone()
    assert reason.startswith(f"merge atm:{b} into atm:{a}") and agent == PERSON
    row = kb.execute("SELECT survivor, retired, survivor_before, survivor_after, retired_status, auto, rule "
                     "FROM record_merge WHERE id = %s", (done["id"],)).fetchone()
    assert row == (a, b, 1, 2, "draft", False, "chosen")


def test_names_of_the_second_record_become_other_names(kb):
    a = put(kb, {"kind": "person", "label": {"ru": "Пальчиковский В.В."}})
    b = put(kb, {"kind": "person", "label": {"ru": "Владимир Пальчиковский"}, "aliases": ["пальчиковский в.в."]})
    merges.merge(kb, a, b, agent=PERSON)
    assert lookup.get(kb, "atom", a)["aliases"] == ["Владимир Пальчиковский"]


def test_duplicated_links_collapse(kb):
    a, b = owner_pair(kb)
    c = put(kb, {"kind": "organization", "label": {"ru": "ООО Ромашка"}})
    kept = link(kb, "see_also", a, c)
    other = link(kb, "see_also", c, b)                          # симметричная: та же связь A — C
    done = merges.merge(kb, a, b, agent=PERSON)
    assert retired_at(kb, other) is not None and retired_at(kb, kept) is None
    assert done["moved"] == [{"from": str(other), "to": str(kept), "how": "collapsed"}]
    assert [r for r in active_links(kb, c)] == [("see_also", a, c)]


def test_link_between_the_two_is_dropped(kb):
    a, b = owner_pair(kb)
    between = link(kb, "see_also", a, b)
    done = merges.merge(kb, a, b, agent=PERSON)
    assert retired_at(kb, between) is not None
    assert {"from": str(between), "to": None, "how": "dropped"} in done["moved"]
    assert active_links(kb, a) == [("merged_into", b, a)]


def test_moved_link_keeps_its_author_and_takes_the_merge_changeset(kb):
    a, b = owner_pair(kb)
    c = put(kb, {"kind": "project", "label": {"ru": "Мост через Обь"}})
    link(kb, "used_in", b, c, agent="person:ann")
    done = merges.merge(kb, a, b, agent=PERSON)
    [moved] = [m for m in done["moved"] if m["how"] == "moved"]
    row = kb.execute("SELECT rel, src_atom, dst_atom, agent, changeset_id::text FROM link WHERE id = %s",
                     (moved["to"],)).fetchone()
    assert row == ("used_in", a, c, "person:ann", done["changeset_id"])


def test_other_kind_crystal_or_retired_is_refused(kb):
    a, b = owner_pair(kb)
    org = put(kb, {"kind": "organization", "label": {"ru": "Пальчиковский В.В."}})
    with pytest.raises(merges.MergeError) as e:
        merges.merge(kb, a, org, agent=PERSON)
    assert e.value.code == "merge_kind"
    work = crystals.create(kb, "Работа", agent=PERSON)["id"]
    far = put(kb, dict(OWNER), crystal=work)
    with pytest.raises(merges.MergeError) as e:
        merges.merge(kb, a, far, agent=PERSON)
    assert e.value.code == "merge_crystal"
    merges.merge(kb, a, b, agent=PERSON)
    with pytest.raises(merges.MergeError) as e:
        merges.merge(kb, a, b, agent=PERSON)
    assert e.value.code == "merge_retired"
    with pytest.raises(merges.MergeError) as e:
        merges.merge(kb, a, a, agent=PERSON)
    assert e.value.code == "merge_self"


def test_person_text_replaces_the_proposal(kb):
    a, b = owner_pair(kb)
    text = {"label": {"ru": "Пальчиковский Владимир Викторович"}, "aliases": ["Пальчиковский В.В."],
            "summary_plain": {"ru": "Главный инженер; подписал акт приёмки."}}
    merges.merge(kb, a, b, agent=PERSON, text=text)
    cur = lookup.get(kb, "atom", a)
    assert cur["label"] == text["label"] and cur["aliases"] == text["aliases"]
    assert cur["summary_plain"] == text["summary_plain"]
    with pytest.raises(merges.MergeError) as e:
        merges.merge(kb, a, put(kb, dict(OWNER)), agent=PERSON, text={"label": None})
    assert e.value.code == "merge_text"


def test_proposal_shows_what_is_same_and_what_differs(kb):
    a, b = owner_pair(kb)
    p = merges.proposal(kb, a, b)
    assert p["same"] == ["label"] and p["differs"] == ["key", "summary_plain"]
    assert p["body"]["summary_plain"]["ru"].endswith("Подписал акт приёмки.")
    assert lookup.history(kb, "atom", a)[-1]["n"] == 1                   # предложение ничего не пишет


def test_identical_text_writes_no_new_revision(kb):
    a = put(kb, {**OWNER, "summary_plain": {"ru": "Инженер."}})
    b = put(kb, {**OWNER, "summary_plain": {"ru": "Инженер."}})
    done = merges.merge(kb, a, b, agent=PERSON)
    assert done["revision"] == 1 and len(lookup.history(kb, "atom", a)) == 1


def test_open_items_of_the_pair_close(kb):
    a, b = owner_pair(kb)
    rev = kb.execute("SELECT id FROM atom_current WHERE atom_id = %s", (b,)).fetchone()[0]
    kb.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT DO NOTHING", (MODEL,))
    item = review.insert_item(kb, "atom", b, rev, "duplicate", changeset_id=None,
                              details={"pair": f"atm:{a}", "rule": "same_name"}, agent=MODEL,
                              at=kb.execute("SELECT now()").fetchone()[0])
    merges.merge(kb, a, b, agent=PERSON, review_item=item["id"])
    assert kb.execute("SELECT state FROM review_item WHERE id = %s", (item["id"],)).fetchone()[0] == "done"


def test_merge_is_one_changeset_in_both_histories(kb):
    a, b = owner_pair(kb)
    edit(kb, a, {**OWNER, "key": "palchikovsky_vv", "summary_plain": {"ru": "Главный инженер проекта."}})
    done = merges.merge(kb, a, b, agent=PERSON)
    logged = kb.execute("SELECT agent, reason FROM status_log WHERE record_id = %s ORDER BY changed_at DESC LIMIT 1",
                        (b,)).fetchone()
    assert logged == (PERSON, f"merged into atm:{a}")
    assert kb.execute("SELECT count(*) FROM link WHERE changeset_id = %s", (done["changeset_id"],)).fetchone()[0] == 1


# --- H2 рецензии: ни одно поле второй записи не пропадает молча ---

def test_every_field_of_the_record_schema_has_a_merge_rule():
    from amemo import model_v1
    assert set(merges.FIELD_RULES) == set(model_v1.AtomPayload.model_fields)


def test_merge_keeps_attachments_values_and_single_fields_of_the_retired_record(kb, store, docs):
    from amemo import objects
    file = objects.ingest(kb, store, docs, "Заметки/узел.md", agent=PERSON)
    a = put(kb, {"kind": "artifact", "label": {"ru": "Анкер М10"}})
    b = put(kb, {"kind": "artifact", "label": {"ru": "Анкер М10"}, "valid_from": "2020-01-01",
                 "attachments": [{"object": f"obj:{file.object_id}", "object_version": 1}],
                 "content": {"values": [{"property": "load", "amount": 3.5, "unit": "kN"}]},
                 "external_ids": {"gost": "28456"}})
    p = merges.proposal(kb, a, b)
    assert {"attachments", "content", "valid_from", "external_ids"} <= set(p["changes"]) and p["conflicts"] == []
    merges.merge(kb, a, b, agent=PERSON)
    cur = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (a,)).fetchone()[0]
    assert cur["attachments"][0]["object"] == f"obj:{file.object_id}"
    assert cur["content"]["values"][0]["amount"] == 3.5
    assert cur["valid_from"] == "2020-01-01" and cur["external_ids"] == {"gost": "28456"}


def test_different_single_values_need_the_person_to_choose(kb):
    a = put(kb, {"kind": "artifact", "label": {"ru": "Анкер М10"}, "valid_from": "2019-01-01"})
    b = put(kb, {"kind": "artifact", "label": {"ru": "Анкер М10"}, "valid_from": "2020-01-01"})
    assert merges.proposal(kb, a, b)["conflicts"] == [
        {"field": "valid_from", "survivor": "2019-01-01", "retired": "2020-01-01"}]
    with pytest.raises(merges.MergeError) as e:
        merges.merge(kb, a, b, agent=PERSON)
    assert e.value.code == "merge_choice_required" and e.value.conflicts[0]["field"] == "valid_from"
    merges.merge(kb, a, b, agent=PERSON, choices={"valid_from": "retired"})
    cur = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (a,)).fetchone()[0]
    assert cur["valid_from"] == "2020-01-01"


def test_text_is_compared_exactly_and_legacy_strings_are_kept():
    a = {"kind": "fact", "label": {"ru": "Температура"}, "summary_plain": {"ru": "Летом 5 C."}}
    b = {"kind": "fact", "label": {"ru": "Температура"}, "summary_plain": {"ru": "-5 °C"}, "body": "Старый текст."}
    body = merges.plan(a, b, "atm:a", "atm:b")["body"]
    assert body["summary_plain"]["ru"] == "Летом 5 C.\n\n-5 °C"
    assert body["body"] == {"ru": "Старый текст."}


def test_the_words_of_description_stand_in_the_merged_text():
    """Окно правит один текст: слова из description любой из записей — в нём, а не в стороне от правки."""
    a = {"kind": "project", "label": {"ru": "Мост"}, "description": {"ru": "Пролёт 42 м."}}
    b = {"kind": "project", "label": {"ru": "Мост"}, "body": {"ru": "Опоры прежние."}}
    body = merges.plan(a, b, "atm:a", "atm:b")["body"]
    assert body["body"] == {"ru": "Пролёт 42 м.\n\nОпоры прежние."} and "description" not in body
    same = {**b, "body": a["description"]}
    assert merges.plan(a, same, "atm:a", "atm:b")["changes"] == []
    assert merges.compare(a, same) == (["label", "body"], [])
    own = {"kind": "deviation", "label": {"ru": "Анкер"}, "body": {"ru": "Не держит."}}
    p = merges.plan(own, own | {"description": {"ru": "Поставили М12."}}, "atm:a", "atm:b")
    assert (p["body"]["body"], p["body"]["description"]) == ({"ru": "Не держит."}, {"ru": "Поставили М12."})


def test_a_merge_that_adds_nothing_leaves_the_words_in_their_place(kb):
    a = put(kb, {"kind": "project", "label": {"ru": "Мост"}, "description": {"ru": "Пролёт 42 м."}})
    b = put(kb, {"kind": "project", "label": {"ru": "Мост"}})
    assert merges.merge(kb, a, b, agent=PERSON)["revision"] == 1
    assert lookup.get(kb, "atom", a)["description"] == {"ru": "Пролёт 42 м."}


def test_the_key_and_provenance_of_the_retired_record_are_listed_as_left_behind():
    a = {"kind": "person", "label": {"ru": "П"}, "key": "p1"}
    b = {"kind": "person", "label": {"ru": "П"}, "key": "p2"}
    assert merges.plan(a, b, "atm:a", "atm:b")["left"] == ["key"]


def test_a_person_merge_names_the_author_of_the_taken_text(kb):
    a, b = owner_pair(kb)
    done = merges.merge(kb, a, b, agent=PERSON)
    reason = kb.execute("SELECT reason FROM changeset WHERE id = %s", (done["changeset_id"],)).fetchone()[0]
    assert reason == f"merge atm:{b} into atm:{a}; the text taken from atm:{b} was written by {MODEL}"


# --- D3 перепроверки: значения одного свойства с разными уточнениями ---

def _v(amount, t):
    return {"property": "load", "amount": amount, "unit": "kN",
            "qualifiers": [{"property": "temperature", "amount": t, "unit": "Cel"}]}


def test_d3_values_of_one_property_with_other_qualifiers_are_all_kept():
    a = {"kind": "parameter", "label": {"ru": "Анкер"}, "content": {"values": [_v(3.5, 20), _v(3.1, 40)]}}
    b = {"kind": "parameter", "label": {"ru": "Анкер"}, "content": {"values": [_v(3.5, 20), _v(2.8, 60)]}}
    p = merges.plan(a, b, "atm:a", "atm:b")
    assert p["conflicts"] == []
    assert p["body"]["content"]["values"] == [_v(3.5, 20), _v(3.1, 40), _v(2.8, 60)]


def test_d3_only_the_same_property_and_qualifiers_with_another_value_is_a_conflict():
    a = {"kind": "parameter", "label": {"ru": "Анкер"}, "content": {"values": [_v(3.5, 20), _v(3.1, 40)]}}
    b = {"kind": "parameter", "label": {"ru": "Анкер"}, "content": {"values": [_v(3.6, 20)]}}
    [c] = merges.plan(a, b, "atm:a", "atm:b")["conflicts"]
    assert c == {"field": "content.values[load@temperature=20Cel]", "survivor": _v(3.5, 20), "retired": _v(3.6, 20)}
    chosen = merges.plan(a, b, "atm:a", "atm:b", {"content.values[load@temperature=20Cel]": "retired"})["body"]["content"]["values"]
    assert chosen == [_v(3.6, 20), _v(3.1, 40)]



# --- E2 второй перепроверки: спор называется свойством с уточнениями ---

def test_e2_each_qualifier_variant_is_its_own_choice():
    a = {"kind": "parameter", "label": {"ru": "Анкер"}, "content": {"values": [_v(3.5, 20), _v(3.1, 40)]}}
    b = {"kind": "parameter", "label": {"ru": "Анкер"}, "content": {"values": [_v(3.6, 20), _v(3.0, 40)]}}
    names = [c["field"] for c in merges.plan(a, b, "atm:a", "atm:b")["conflicts"]]
    assert names == ["content.values[load@temperature=20Cel]", "content.values[load@temperature=40Cel]"]
    chosen = merges.plan(a, b, "atm:a", "atm:b", {names[0]: "retired", names[1]: "survivor"})
    assert chosen["conflicts"] == [] and chosen["body"]["content"]["values"] == [_v(3.6, 20), _v(3.1, 40)]


def test_e2_choosing_the_retired_record_for_two_values_of_one_key_keeps_both():
    a = {"kind": "parameter", "label": {"ru": "Анкер"}, "content": {"values": [_v(3.5, 20)]}}
    b = {"kind": "parameter", "label": {"ru": "Анкер"}, "content": {"values": [_v(3.6, 20), _v(3.7, 20)]}}
    [c] = merges.plan(a, b, "atm:a", "atm:b")["conflicts"]
    assert c["retired"] == [_v(3.6, 20), _v(3.7, 20)]
    done = merges.plan(a, b, "atm:a", "atm:b", {c["field"]: "retired"})
    assert done["body"]["content"]["values"] == [_v(3.6, 20), _v(3.7, 20)]


def test_two_cards_conflict_once_per_field_with_value_latin_form_and_origin():
    a = {"kind": "document", "label": {"ru": "Метеостанции"}, "bib": {"type": "book", "title": "Метеостанции"},
         "bib_en": {"title": "Meteostantsii"}, "bib_by": {"title": "person"}}
    b = {"kind": "document", "label": {"ru": "Метеостанции"}, "bib": {"type": "book", "title": "Метеостанции мира",
                                                                       "publisher": "Гидрометеоиздат"},
         "bib_en": {"title": "Meteostantsii mira"}, "bib_by": {"title": "crossref", "publisher": "crossref"}}
    p = merges.plan(a, b, "atm:a", "atm:b")
    assert [c["field"] for c in p["conflicts"]] == ["bib.title"]
    assert p["conflicts"][0]["retired"] == {"bib": "Метеостанции мира", "bib_en": "Meteostantsii mira",
                                            "bib_by": "crossref"}
    assert p["body"]["bib"] == {"type": "book", "title": "Метеостанции", "publisher": "Гидрометеоиздат"}
    assert p["body"]["bib_by"] == {"title": "person", "publisher": "crossref"}
    chosen = merges.plan(a, b, "atm:a", "atm:b", {"bib.title": "retired"})["body"]
    assert (chosen["bib"]["title"], chosen["bib_en"]["title"], chosen["bib_by"]["title"]) == \
        ("Метеостанции мира", "Meteostantsii mira", "crossref")
