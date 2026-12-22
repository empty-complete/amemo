"""Отмена объединения (план 2026-12-15-amemo-duplicates, задача 8, решение 6): одним новым пакетом, пока остающуюся
запись не правили после объединения."""
import psycopg
import pytest

from amemo import db, lookup, merges
from merge_support import OWNER, PERSON, active_links, edit, link, owner_pair, put, retired_at, status


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def test_undo_returns_links_text_and_status(kb):
    a, b = owner_pair(kb)
    c = put(kb, {"kind": "project", "label": {"ru": "Мост"}})
    original = link(kb, "used_in", b, c)
    before = lookup.get(kb, "atom", a)
    done = merges.merge(kb, a, b, agent=PERSON)
    undone = merges.undo(kb, done["id"], agent=PERSON)
    assert status(kb, b) == "draft" and status(kb, a) == "draft"
    after = lookup.get(kb, "atom", a)
    assert after["summary_plain"] == before["summary_plain"] and after["revision"] == 3
    assert retired_at(kb, original) is not None                         # история цела: исходная связь — выведена
    assert active_links(kb, b) == [("used_in", b, c)]                     # и создана заново
    assert ("used_in", a, c) not in active_links(kb, a)
    assert undone["links"] == 1
    assert merges.undoable(kb, done["id"]) == (False, "already_undone")
    assert kb.execute("SELECT reason FROM changeset WHERE id = %s", (undone["changeset_id"],)).fetchone()[0] == \
        f"undo merge atm:{b} into atm:{a}"


def test_undo_stops_after_the_survivor_is_edited(kb):
    a, b = owner_pair(kb)
    done = merges.merge(kb, a, b, agent=PERSON)
    assert merges.undoable(kb, done["id"]) == (True, None)
    edit(kb, a, {**OWNER, "summary_plain": {"ru": "Новый текст."}}, agent=PERSON)
    with pytest.raises(merges.MergeError) as e:
        merges.undo(kb, done["id"], agent=PERSON)
    assert e.value.code == "merge_not_undoable" and e.value.why == "edited_later"
    assert str(e.value) == "cannot undo: the remaining record was edited since"


def test_undo_twice_is_refused(kb):
    a, b = owner_pair(kb)
    done = merges.merge(kb, a, b, agent=PERSON)
    merges.undo(kb, done["id"], agent=PERSON)
    with pytest.raises(merges.MergeError) as e:
        merges.undo(kb, done["id"], agent=PERSON)
    assert e.value.why == "already_undone"


def test_undo_after_a_later_merge_of_the_survivor_is_refused(kb):
    a, b = owner_pair(kb)
    first = merges.merge(kb, a, b, agent=PERSON)
    c = put(kb, dict(OWNER))
    merges.merge(kb, c, a, agent=PERSON)
    assert merges.undoable(kb, first["id"]) == (False, "merged_again")
    assert active_links(kb, b) == [("merged_into", b, c)]                 # переадресация B перенесена на C


def test_merge_row_changes_only_by_undo(kb):
    a, b = owner_pair(kb)
    done = merges.merge(kb, a, b, agent=PERSON)
    with pytest.raises(psycopg.errors.RaiseException):
        kb.execute("UPDATE record_merge SET auto = true WHERE id = %s", (done["id"],))
    with pytest.raises(psycopg.errors.RaiseException):
        kb.execute("DELETE FROM record_merge WHERE id = %s", (done["id"],))


def test_same_pair_merges_again_after_undo(kb):
    a, b = owner_pair(kb)
    first = merges.merge(kb, a, b, agent=PERSON)
    merges.undo(kb, first["id"], agent=PERSON)
    second = merges.merge(kb, a, b, agent=PERSON)
    assert second["id"] != first["id"] and status(kb, b) == "superseded"


def test_m3_undo_brings_back_the_review_items_the_merge_closed(kb):
    from amemo import review
    a, b = owner_pair(kb)
    rev_b = kb.execute("SELECT id FROM atom_current WHERE atom_id = %s", (b,)).fetchone()[0]
    kb.execute("INSERT INTO agent (id) VALUES ('model:cowork') ON CONFLICT DO NOTHING")
    now = kb.execute("SELECT now()").fetchone()[0]
    review.insert_item(kb, "atom", b, rev_b, "semantic", changeset_id=None, details={}, agent="model:cowork", at=now)
    dup = review.insert_item(kb, "atom", b, rev_b, "duplicate", changeset_id=None,
                             details={"pair": f"atm:{a}", "rule": "same_name"}, agent="model:cowork", at=now)
    done = merges.merge(kb, a, b, agent=PERSON, review_item=dup["id"])
    assert kb.execute("SELECT count(*) FROM review_item WHERE record_id = %s AND state IN ('queued', 'claimed')",
                      (b,)).fetchone()[0] == 0
    undone = merges.undo(kb, done["id"], agent=PERSON)
    assert undone["items"] == 2
    reasons = sorted(r for (r,) in kb.execute("SELECT reason FROM review_item WHERE record_id = %s "
                                              "AND state IN ('queued', 'claimed')", (b,)))
    assert reasons == ["duplicate", "semantic"]


@pytest.mark.parametrize("equal", [True, False])
def test_tag_renames_before_and_after_the_merge_are_not_edits(kb, equal):
    """A merge after a tag rename, and a rename after the merge, leave the merge undoable: both sides compare the
    text revisions (authorship.text_revision_sql). With equal records the merge writes nothing and stores the
    rename revision itself as survivor_after."""
    from amemo import tags
    body = {**OWNER, "summary_plain": {"ru": "Главный инженер проекта."}, "tags": ["t"]}
    a = put(kb, body)
    b = put(kb, body if equal else {**body, "summary_plain": {"ru": "Подписал акт приёмки."}})
    assert tags.rename(kb, "t", "u", agent=PERSON)["changed"] == 2
    done = merges.merge(kb, a, b, agent=PERSON)
    assert merges.undoable(kb, done["id"]) == (True, None)
    tags.rename(kb, "u", "v", agent=PERSON)
    assert merges.undoable(kb, done["id"]) == (True, None)
    edit(kb, a, {**body, "summary_plain": {"ru": "Новый текст."}, "tags": ["v"]}, agent=PERSON)
    assert merges.undoable(kb, done["id"]) == (False, "edited_later")
