"""Карточки в облачном кристалле (литература, lit-32; 10.8, 10.9): сравнение в виде для отправки — без базы; пара
по ключам — на базе (CI). П10.15, П10.16."""
import uuid

import pytest

from amemo import card_sync

BIB = {"type": "article-journal", "title": "Wind loads on facades", "DOI": "10.1234/wind.2020.1",
       "issued": {"date-parts": [[2020]]}, "language": "en"}


def card(bib=None, **rest) -> dict:
    return {"kind": "document", "label": {"en": "Wind"}, "bib": dict(bib or BIB), **rest}


def test_p10_16_origins_a_label_and_a_home_field_are_no_difference():
    own = card({**BIB, "abstract": "home only", "note": "mine"}, bib_by={"title": "zotero", "DOI": "person:ann"},
               label={"en": "wind-2020"})
    cloud = card(bib_by={"title": "person:bob"})
    assert card_sync.same(own, cloud)
    assert card_sync.classify(None, own, cloud) == "same"


def test_one_side_moved_is_changed_or_newer_and_never_a_question():
    base = card()
    moved = card({**BIB, "volume": "12"})
    assert card_sync.classify(base, moved, base) == "changed"
    assert card_sync.classify(base, base, moved) == "newer"
    assert card_sync.classify(None, moved, base) == "changed"
    assert card_sync.counts([(base, moved, base)] * 300 + [(base, base, moved)] * 12) == {
        "changed": 300, "newer": 12, "clash": 0}


def test_both_sides_merge_by_fields_and_only_the_same_field_is_to_look_at():
    base = card()
    own = card({**BIB, "volume": "12"})
    cloud = card({**BIB, "page": "1-10", "language": None})
    cloud["bib"].pop("language")
    assert card_sync.classify(base, own, cloud) == "changed"
    body = card_sync.merged(base, own, cloud)
    assert body["bib"]["volume"] == "12" and body["bib"]["page"] == "1-10" and "language" not in body["bib"]
    other = card({**BIB, "volume": "13"})
    assert card_sync.classify(base, own, other) == "clash"
    assert card_sync.classify(base, own, card({**BIB, "volume": "12"})) == "same"


pytest_plugins = ["test_service_write"]


def _write(kb, store, docs, bib, crystal=None):
    """Карточка человека; в кристалл crystal она пишется сразу: встреча lit-21 идёт только внутри одного кристалла."""
    from amemo import check
    from amemo.check import Proposal
    from test_service_write import PERSON
    result = check.submit(kb, store, docs, [Proposal("atom", {"ref": "@c", "kind": "document", "label": {"en": "x"},
                                                              "bib": bib})], agent=PERSON, crystal=crystal)
    assert result.state == "approved", result.report["issues"]
    return uuid.UUID(result.records[0]["record_id"])


@pytest.fixture
def cloud_crystal(kb):
    from amemo import crystals
    return uuid.UUID(str(crystals.create(kb, "Облако", agent="person:ann")["id"]))


def test_p10_15_the_same_work_from_two_computers_becomes_one_pair(kb, store, docs, cloud_crystal):
    mine = _write(kb, store, docs, BIB)
    theirs = _write(kb, store, docs, {**BIB, "title": "Wind loads on building facades"}, crystal=cloud_crystal)
    other = _write(kb, store, docs, {**BIB, "DOI": "10.1234/other", "title": "Snow"}, crystal=cloud_crystal)
    assert card_sync.find(kb, cloud_crystal, mine) == theirs
    assert card_sync.meet(kb, cloud_crystal, mine) == theirs
    assert card_sync.meet(kb, cloud_crystal, mine) == theirs                  # once
    assert kb.execute("SELECT count(*) FROM version_pair WHERE mine = %s", (mine,)).fetchone()[0] == 1
    from amemo.sync_ids import held
    assert mine in held(kb, cloud_crystal, [mine])
    assert other != theirs
