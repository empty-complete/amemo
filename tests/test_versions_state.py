"""The nine states of a pair, in order (amemo/versions/state.py): the first that matches wins."""
import pytest

from amemo.versions.state import Answer, Facts, Kind, base_of, state

A, B, C = "vk1:a", "vk1:b", "vk1:c"

TABLE = [
    # facts, state: every row also holds the facts of every later row, so the order is tested too
    (Facts(own_key=A, cloud_key=B, base_key=C, different=True, own_retired=True, cloud_retired=True), Kind.DIFFERENT),
    (Facts(own_key=A, cloud_key=None, base_key=None, own_retired=True, cloud_retired=True), Kind.OWN_RETIRED),
    (Facts(own_key=A, cloud_key=None, base_key=None, cloud_retired=True), Kind.OWN_ALONE),
    (Facts(own_key=A, cloud_key=A, base_key=None, cloud_retired=True), Kind.SAME),
    (Facts(own_key=A, cloud_key=B, base_key=None, cloud_retired=True), Kind.CLOUD_RETIRED),
    (Facts(own_key=A, cloud_key=B, base_key=None), Kind.UNKNOWN),
    (Facts(own_key=A, cloud_key=B, base_key=B), Kind.OWN_GOES_ON),
    (Facts(own_key=A, cloud_key=B, base_key=A), Kind.CLOUD_NEWER),
    (Facts(own_key=A, cloud_key=B, base_key=C, places=2), Kind.BOTH_CHANGED),
]


@pytest.mark.parametrize("facts,kind", TABLE, ids=[k.name for _, k in TABLE])
def test_the_nine_states_in_order(facts, kind):
    assert state(facts).kind == kind


def test_the_states_are_numbered_as_in_the_specification():
    assert [k.value for _, k in TABLE] == list(range(9))


def test_same_moves_the_base_silently_only_when_it_is_another_text():
    assert state(Facts(own_key=A, cloud_key=A, base_key=B)).move_base
    assert not state(Facts(own_key=A, cloud_key=A, base_key=A)).move_base


def test_only_newer_and_both_changed_ask():
    asking = {k for facts, k in TABLE if state(facts).asks}
    assert asking == {Kind.CLOUD_NEWER, Kind.BOTH_CHANGED}


def test_after_keep_mine_newer_texts_are_only_a_dot():
    for facts in (Facts(own_key=A, cloud_key=B, base_key=A, last_answer="keep"),
                  Facts(own_key=A, cloud_key=B, base_key=C, last_answer="keep", places=1)):
        s = state(facts)
        assert s.kind in (Kind.CLOUD_NEWER, Kind.BOTH_CHANGED) and s.quiet and not s.asks
    assert state(Facts(own_key=A, cloud_key=B, base_key=A, last_answer="update")).asks


def test_both_changed_in_different_places_can_be_merged():
    assert state(Facts(own_key=A, cloud_key=B, base_key=C, places=0)).mergeable
    assert not state(Facts(own_key=A, cloud_key=B, base_key=C, places=1)).mergeable
    assert not state(Facts(own_key=A, cloud_key=B, base_key=A)).mergeable


def test_the_base_is_the_text_of_the_newest_answer_that_is_not_undone():
    assert base_of([], C) == C
    assert base_of([], None) is None
    answers = [Answer("keep", A), Answer("merge", B)]
    assert base_of(answers, C) == B
    assert base_of([*answers[:1], Answer("merge", B, undone=True)], C) == A
    assert base_of([Answer("keep", A, undone=True)], C) == C


@pytest.mark.parametrize("status", [s.value for s in __import__("amemo.model_v1", fromlist=["Status"]).Status])
def test_every_status_of_the_schema_is_live_or_retired(status):
    """The real statuses (model_v1.Status): rejected, deprecated and superseded take a record out of use, the others
    do not; a retired own record is state 1 and a retired cloud one state 4."""
    from amemo.versions import state as states
    out = status in ("rejected", "deprecated", "superseded")
    assert states.retired(status) is out
    own = state(Facts(own_key=A, cloud_key=B, base_key=A, own_retired=states.retired(status)))
    cloud = state(Facts(own_key=A, cloud_key=B, base_key=A, cloud_retired=states.retired(status)))
    assert (own.kind == Kind.OWN_RETIRED) is out
    assert (cloud.kind == Kind.CLOUD_RETIRED) is out


def test_answer_names_are_those_of_migration_0059():
    import re
    from pathlib import Path

    from amemo.versions import state as states
    sql = (Path(__file__).parents[1] / "amemo" / "sql" / "0059_record_versions.sql").read_text()
    allowed = re.search(r"answer\s+text NOT NULL CHECK \(answer IN \(([^)]*)\)\)", sql).group(1)
    # base: no person's answer, the proven common text written by remote.rebuild (fixes-storage-5)
    assert set(states.ANSWERS) | {"base"} == {a.strip(" \n'") for a in allowed.split(",")}
    assert states.KEPT in states.ANSWERS


def test_retired_statuses_are_statuses_of_the_schema():
    """merge-5: deprecated takes a record out of use; outdated does not exist."""
    from amemo import model_v1
    from amemo.versions.state import RETIRED, retired
    assert set(RETIRED) <= {s.value for s in model_v1.Status}
    assert retired("deprecated") and retired("rejected") and retired("superseded")
    assert not retired("verified") and not retired("outdated")


def test_lit32_a_card_with_a_new_cite_label_an_abstract_or_another_origin_is_no_other_version():
    """Литература 10.9: пара карточек сравнивается в виде для отправки (store.Keys.key через cards.wire)."""
    from amemo import cards
    from amemo.versions import content
    bib = {"type": "book", "title": "Метеостанции", "DOI": "10.1234/x", "language": "ru"}
    own = {"kind": "document", "label": {"ru": "Метеостанции"}, "bib": {**bib, "citation-key": "meteo2019",
           "abstract": "дома"}, "bib_by": {"title": "zotero", "DOI": "agent"}}
    cloud = {"kind": "document", "label": {"ru": "Метеостанции"}, "bib": bib, "bib_by": {}}
    assert content.version_key(cards.wire(own)) == content.version_key(cards.wire(cloud))
    moved = {**cloud, "bib": {**bib, "volume": "2"}}
    assert content.version_key(cards.wire(own)) != content.version_key(cards.wire(moved))
