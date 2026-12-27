"""Предложения карточки (литература, lit-15): П5.3, П5.4, П5.6. Тесты идут только в CI."""
from amemo import card_proposals, cards_fill, check
from amemo.check import Proposal
from test_service_write import PERSON

pytest_plugins = ["test_service_write"]


def card(kb, store, docs, **bib) -> str:
    body = {"ref": "@c", "kind": "document", "label": {"ru": "x"}, "bib": {"type": "book", **bib}}
    result = check.submit(kb, store, docs, [Proposal("atom", body)], agent=PERSON)
    assert result.state == "approved", result.report["issues"]
    return str(result.records[0]["record_id"])


def current(kb, atom_id) -> dict:
    return kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (atom_id,)).fetchone()[0]


def test_p5_3_a_field_of_a_person_is_not_changed_by_a_machine_and_the_difference_is_a_proposal(kb, store, docs):
    atom_id = card(kb, store, docs, title="Метеостанции")
    got = card_proposals.machine(kb, store, atom_id, {"title": "Метеостанции СССР", "publisher": "Стройиздат"},
                                 "zotero", agent=PERSON)
    body = current(kb, atom_id)
    assert got["written"] == ["publisher"] and body["bib"]["title"] == "Метеостанции"
    assert body["bib_by"] == {"type": PERSON, "title": PERSON, "publisher": "zotero"}      # the key of the citation is amemo's own
    offered = card_proposals.open_(kb, atom_id)["items"]
    assert [(p["origin"], p["fields"]) for p in offered] == [
        ("zotero", [{"name": "title", "value": "Метеостанции СССР", "current": "Метеостанции"}])]


def test_p5_4_accept_keeps_the_origin_of_the_proposal_and_with_an_edit_it_is_the_person(kb, store, docs):
    atom_id = card(kb, store, docs, title="Метеостанции", publisher="Наука")
    card_proposals.machine(kb, store, atom_id, {"title": "Метеостанции СССР"}, "zotero", agent=PERSON)
    [offer] = card_proposals.open_(kb, atom_id)["items"]
    assert card_proposals.accept(kb, store, [{"id": offer["id"]}], agent=PERSON)["accepted"] == 1
    assert current(kb, atom_id)["bib_by"]["title"] == "zotero"
    card_proposals.machine(kb, store, atom_id, {"publisher": "Стройиздат"}, "import", agent=PERSON)
    [offer] = card_proposals.open_(kb, atom_id)["items"]
    card_proposals.accept(kb, store, [{"id": offer["id"], "edit": {"publisher": "Стройиздат, Москва"}}],
                          agent=PERSON)
    body = current(kb, atom_id)
    assert body["bib"]["publisher"] == "Стройиздат, Москва" and body["bib_by"]["publisher"] == PERSON


def test_p5_6_a_machine_changes_no_field_of_a_checked_card(kb, store, docs):
    atom_id = card(kb, store, docs, title="Метеостанции")
    assert cards_fill.mark_checked(kb, store, [atom_id], agent=PERSON) == {"checked": 1}
    revisions = kb.execute("SELECT count(*) FROM atom_revision WHERE atom_id = %s", (atom_id,)).fetchone()[0]
    got = card_proposals.machine(kb, store, atom_id, {"publisher": "Стройиздат", "issued": {"date-parts": [[1985]]}},
                                 "service", agent=PERSON)
    assert got["written"] == [] and got["proposal"] is not None
    assert kb.execute("SELECT count(*) FROM atom_revision WHERE atom_id = %s", (atom_id,)).fetchone()[0] == revisions
    assert kb.execute("SELECT status FROM atom WHERE id = %s", (atom_id,)).fetchone()[0] == "verified"


def test_a_proposal_of_tags_opens_beside_the_others_and_accept_adds_the_tags_to_the_record(kb, store, docs):
    """cards-page-3: Zotero writes {"tags": [..]} (zotero/read._offer); it must not break the card's proposals."""
    import json
    from amemo.ids import uuid7
    atom_id = card(kb, store, docs, title="Метеостанции")
    card_proposals.machine(kb, store, atom_id, {"title": "Метеостанции СССР"}, "zotero", agent=PERSON)
    kb.execute("INSERT INTO card_proposal (id, atom_id, origin, fields) VALUES (%s, %s, 'zotero', %s)",
               (uuid7(), atom_id, json.dumps({"tags": ["фасады", "теплотехника"]}, ensure_ascii=False)))
    items = card_proposals.open_(kb, atom_id)["items"]
    assert [p.get("tags") for p in items] == [None, ["фасады", "теплотехника"]]
    got = card_proposals.accept(kb, store, [{"id": p["id"]} for p in items], agent=PERSON)
    assert got["accepted"] == 2
    body = current(kb, atom_id)
    assert body["bib"]["title"] == "Метеостанции СССР" and body["tags"] == ["фасады", "теплотехника"]


def test_a_zotero_proposal_made_before_the_person_changed_its_field_is_stale(kb, store, docs):
    """cards-page-7: zotero/read._offer stored no revision, so «Принять» wrote over the person's newer value."""
    import uuid
    from amemo.zotero import read
    atom_id = card(kb, store, docs, title="A")
    read._offer(kb, uuid.UUID(atom_id), {"title": {"value": "B"}})
    [offer] = card_proposals.open_(kb, atom_id)["items"]
    edited = {k: v for k, v in current(kb, atom_id).items() if k != "bib_by"}
    edited["bib"] = {**edited["bib"], "title": "C"}
    result = check.submit(kb, store, docs, [Proposal("atom", edited, atom_id, base_revision=1)], agent=PERSON)
    assert result.state == "approved", result.report["issues"]
    got = card_proposals.accept(kb, store, [{"id": offer["id"]}], agent=PERSON)
    assert got == {"accepted": 0, "stale": 1, "cards": []} and current(kb, atom_id)["bib"]["title"] == "C"


def test_the_same_open_proposal_is_not_added_twice(kb, store, docs):
    """programs-7: a repeated patch added one more open proposal with the same value each time."""
    atom_id = card(kb, store, docs, title="Метеостанции")
    for _ in range(2):
        card_proposals.machine(kb, store, atom_id, {"title": "Метеостанции СССР"}, "agent", agent=PERSON)
    assert len(card_proposals.open_(kb, atom_id)["items"]) == 1


def test_tags_with_a_colon_in_the_first_word_are_kept_in_the_form_the_record_accepts(kb, store, docs):
    """cards-zotero-3: «status:read» made the whole body fail the rule of tags, and «Принять все» with it."""
    import json
    from amemo import cards
    from amemo.ids import uuid7
    assert [cards.tag(t) for t in ("status:read", "#фасады", "Physics::Optics", " ", "тема: стекло")] == [
        "status/read", "фасады", "Physics//Optics", None, "тема/ стекло"]
    atom_id = card(kb, store, docs, title="Метеостанции")
    card_proposals.machine(kb, store, atom_id, {"title": "Метеостанции СССР"}, "zotero", agent=PERSON)
    kb.execute("INSERT INTO card_proposal (id, atom_id, origin, fields) VALUES (%s, %s, 'zotero', %s)",
               (uuid7(), atom_id, json.dumps({"tags": ["status:read", "фасады"]}, ensure_ascii=False)))
    items = card_proposals.open_(kb, atom_id)["items"]
    assert card_proposals.accept(kb, store, [{"id": p["id"]} for p in items], agent=PERSON)["accepted"] == 2
    assert current(kb, atom_id)["tags"] == ["status/read", "фасады"]
