"""Отмена объединения (план 2026-12-15-amemo-duplicates, задача 8, решение 6): одним новым пакетом; из остающейся
записи уходит только то, что добавило объединение и чего с тех пор никто не менял."""
import psycopg
import pytest

from amemo import db, lookup, merges, objects, records, review
from amemo.catalyst import credits
from amemo.link_review import PUBLISHER
from check_support import MD
from merge_support import MODEL, OWNER, PERSON, active_links, edit, link, owner_pair, put, retired_at, status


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
    assert credits.current_writer(kb, f"atm:{a}") == MODEL                # слова прежние — и автор у них прежний
    assert kb.execute(f"SELECT {review.proof_sql('c.atom_id', 'c.n')} FROM atom_current c WHERE c.atom_id = %s",
                      (a,)).fetchone() == (None,)                         # человек их вернул, а не проверил
    assert retired_at(kb, original) is not None                         # история цела: исходная связь — выведена
    assert active_links(kb, b) == [("used_in", b, c)]                     # и создана заново
    assert ("used_in", a, c) not in active_links(kb, a)
    assert undone["links"] == 1
    assert merges.undoable(kb, done["id"]) == (False, "already_undone")
    assert kb.execute("SELECT reason FROM changeset WHERE id = %s", (undone["changeset_id"],)).fetchone()[0] == \
        f"undo merge atm:{b} into atm:{a}"


def _words(kb, record_id) -> str:
    return lookup.get(kb, "atom", record_id)["summary_plain"]["ru"]


@pytest.mark.parametrize("later, left", [
    ("Главный инженер проекта.\n\nПодписал акт приёмки.\n\nВышел на пенсию.",
     "Главный инженер проекта.\n\nВышел на пенсию."),
    ("Новый текст.", "Новый текст.")])
def test_undo_after_a_later_edit_takes_out_only_what_the_merge_added(kb, later, left):
    a, b = owner_pair(kb)
    done = merges.merge(kb, a, b, agent=PERSON)
    now = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (a,)).fetchone()[0]
    edit(kb, a, {**now, "summary_plain": {"ru": later}}, agent=PERSON)
    assert merges.undoable(kb, done["id"]) == (True, None)
    merges.undo(kb, done["id"], agent=PERSON)
    assert _words(kb, a) == left and credits.current_writer(kb, f"atm:{a}") == PERSON
    assert status(kb, b) == "draft" and _words(kb, b) == "Подписал акт приёмки."
    assert not merges.may_repeat(kb, done["id"])                          # прежнего текста у A уже нет


def test_undo_after_a_third_record_came_in(kb):
    a, b = owner_pair(kb)
    d, target = put(kb, {**OWNER, "summary_plain": {"ru": "Ведёт надзор."}}), put(kb, {"kind": "project",
                                                                                      "label": {"ru": "Мост"}})
    link(kb, "used_in", b, target)
    link(kb, "used_in", d, target)
    first, second = merges.merge(kb, a, b, agent=PERSON), merges.merge(kb, a, d, agent=PERSON)
    merges.undo(kb, first["id"], agent=PERSON)
    assert _words(kb, a) == "Главный инженер проекта.\n\nВедёт надзор."
    assert status(kb, b) == "draft" and records.merged_into(kb, d) == a
    assert ("used_in", a, target) in active_links(kb, a)                  # эта связь — и третьей записи тоже
    merges.undo(kb, second["id"], agent=PERSON)
    assert _words(kb, a) == "Главный инженер проекта." and status(kb, d) == "draft"
    assert active_links(kb, a) == []                                      # её сделали только объединения
    assert active_links(kb, target) == sorted(("used_in", x, target) for x in (b, d))


@pytest.mark.parametrize("order", [(0, 1), (1, 0)])
@pytest.mark.parametrize("more", ["", "\n\nПроверил расчёт."])
def test_what_two_cards_brought_goes_with_the_last_of_them(kb, store, docs, order, more):
    """The third card says the same as the second one, or a paragraph more. What both brought stays while one of them
    is joined, and leaves the first card with the last of them."""
    file = objects.ingest(kb, store, docs, MD, agent=PERSON)
    shared = {"about": [f"atm:{put(kb, {'kind': 'project', 'label': {'ru': 'Мост'}})}"], "tags": ["надзор"],
              "aliases": ["Пальчиковский Владимир"],
              "sources": [{"object": file.ref, "object_version": file.n, "digest": file.digest}]}
    a, _ = owner_pair(kb)
    b = put(kb, {**OWNER, **shared, "codes": ["К-1"], "summary_plain": {"ru": "Подписал акт.\n\nВедёт надзор."}})
    d = put(kb, {**OWNER, **shared, "summary_plain": {"ru": f"Ведёт надзор.{more}"}})

    def body(record=a):
        payload = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (record,)).fetchone()[0]
        return {k: v for k, v in payload.items() if v}

    own, brought = body(), {k: v for k, v in body(b).items() if k in shared}
    joins = [merges.merge(kb, a, x, agent=PERSON)["id"] for x in (b, d)]
    merges.undo(kb, joins[order[0]], agent=PERSON)
    left = body()
    assert {k: left.get(k) for k in shared} == brought and ("codes" in left) is bool(order[0])
    assert left["summary_plain"]["ru"] == "Главный инженер проекта.\n\n" + (
        "Подписал акт.\n\nВедёт надзор." if order[0] else f"Ведёт надзор.{more}")
    merges.undo(kb, joins[order[1]], agent=PERSON)
    assert body() == own


@pytest.mark.parametrize("order", [(0, 1), (1, 0)])
def test_every_card_has_its_own_links_after_both_undos(kb, order):
    """A machine link gives way to the same link of a person at a join. In any order of the two undos each card gets
    its own back, and none stays that only a join made."""
    cards = [put(kb, OWNER) for _ in range(3)]
    bridge, tunnel, house = (put(kb, {"kind": "project", "label": {"ru": name}}) for name in ("Мост", "Тоннель", "Дом"))
    given = {(0, bridge): PUBLISHER, (1, bridge): PERSON, (2, bridge): PERSON, (1, tunnel): PUBLISHER,
             (2, tunnel): PERSON, (0, house): PERSON, (1, house): PERSON}
    for (card, target), agent in given.items():
        link(kb, "used_in", cards[card], target, agent=agent)

    def found():
        return {(cards.index(src), dst): agent for src, dst, agent in kb.execute(
            "SELECT src_atom, dst_atom, agent FROM link WHERE rel = 'used_in' AND retired_at IS NULL")}

    joins = [merges.merge(kb, cards[0], x, agent=PERSON)["id"] for x in cards[1:]]
    merges.undo(kb, joins[order[0]], agent=PERSON)
    assert {target: agent for (card, target), agent in found().items() if card == 0} == {
        bridge: PERSON, house: PERSON, tunnel: PUBLISHER if order[0] else PERSON}
    merges.undo(kb, joins[order[1]], agent=PERSON)
    assert found() == given


def test_a_link_carried_through_two_joins_goes_home(kb):
    a, b = owner_pair(kb)
    c, target = put(kb, OWNER), put(kb, {"kind": "project", "label": {"ru": "Мост"}})
    link(kb, "used_in", c, target)
    first, second = merges.merge(kb, b, c, agent=PERSON), merges.merge(kb, a, b, agent=PERSON)
    merges.undo(kb, second["id"], agent=PERSON)
    assert active_links(kb, target) == [("used_in", b, target)]
    merges.undo(kb, first["id"], agent=PERSON)
    assert active_links(kb, target) == [("used_in", c, target)]


def test_undo_keeps_a_status_that_was_set_later(kb):
    a, b = owner_pair(kb)
    done = merges.merge(kb, a, b, agent=PERSON)
    records.set_status(kb, "atom", a, "verified", agent=PERSON)
    merges.undo(kb, done["id"], agent=PERSON)
    assert (status(kb, a), status(kb, b)) == ("verified", "draft")


def test_undo_waits_for_a_revision_that_waits(kb):
    a, b = owner_pair(kb)
    done = merges.merge(kb, a, b, agent=PERSON)
    records.commit(kb, [records.Item("atom", {**OWNER, "summary_plain": {"ru": "Новый текст."}}, a,
                                     review_state="pending")], agent=MODEL)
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


def _asked(kb, record_id) -> list[tuple]:
    """Open questions about the current text of a record; one about an older text would be lost at the next look."""
    return kb.execute("SELECT i.reason, i.created_by FROM review_item i JOIN atom_current c ON "
                      "c.id = i.atom_revision_id WHERE i.record_id = %s AND i.state = 'queued' ORDER BY i.reason",
                      (record_id,)).fetchall()


@pytest.mark.parametrize("later", [None, "Главный инженер проекта.\n\nПодписал акт приёмки.\n\nВышел на пенсию."])
def test_a_question_asked_after_the_merge_outlives_the_undo(kb, later):
    a, b = owner_pair(kb)
    done = merges.merge(kb, a, b, agent=PERSON)
    if later:
        edit(kb, a, {**OWNER, "key": "palchikovsky_vv", "summary_plain": {"ru": later}})
    [revision, at] = kb.execute("SELECT id, now() FROM atom_current WHERE atom_id = %s", (a,)).fetchone()
    review.insert_item(kb, "atom", a, revision, "semantic", changeset_id=None, details={}, agent=MODEL, at=at)
    merges.undo(kb, done["id"], agent=PERSON)
    assert (_asked(kb, a), _asked(kb, b)) == ([("semantic", MODEL)], [])


def test_what_a_document_says_otherwise_is_not_lost_with_the_undo(kb):
    """A tag renamed since the answer is no new text: the mark comes back with the words. After a second time the
    answer is not found any more, and the words are compared anew."""
    from amemo import tags
    a = put(kb, {**OWNER, "summary_plain": {"ru": "Главный инженер проекта."}, "tags": ["t"]})
    b = put(kb, {**OWNER, "summary_plain": {"ru": "Подписал акт приёмки."}})
    [revision, at] = kb.execute("SELECT id, now() FROM atom_current WHERE atom_id = %s", (a,)).fetchone()
    item = review.insert_item(kb, "atom", a, revision, "semantic", changeset_id=None, details={}, agent=MODEL, at=at)
    review.resolve(kb, item["id"], "refuted", confidence=0.9, agent="model:verifier",
                   place={"source": 0, "quote": "Главный архитектор проекта."})
    for old, new, marked, asked in (("t", "u", True, []), ("u", "v", False, [("semantic", PERSON)])):
        assert tags.rename(kb, old, new, agent=PERSON)["changed"] == 1
        merges.undo(kb, merges.merge(kb, a, b, agent=PERSON)["id"], agent=PERSON)
        [now] = kb.execute("SELECT id FROM atom_current WHERE atom_id = %s", (a,)).fetchone()
        assert (now in review.refutations(kb, [now]), _asked(kb, a)) == (marked, asked)


def test_undo_looks_at_the_files_of_both_again(kb, store, docs):
    """The file of the second card got a new version while the card was away; the first card has no such source."""
    note = docs / "Заметки" / "акт.md"
    note.write_text("# Акт\n\nПодписал акт приёмки.\n", encoding="utf-8")
    first = objects.ingest(kb, store, docs, "Заметки/акт.md", agent=PERSON)
    a, _ = owner_pair(kb)
    b = put(kb, {**OWNER, "summary_plain": {"ru": "Подписал акт."}, "sources": [
        {"object": first.ref, "object_version": 1, "digest": first.digest, "quote": "Подписал акт приёмки."}]})
    done = merges.merge(kb, a, b, agent=PERSON)
    note.write_text("# Акт\n\nАкт отозван.\n", encoding="utf-8")
    objects.ingest(kb, store, docs, "Заметки/акт.md", agent=PERSON)
    assert [reason for reason, _ in _asked(kb, a)] == ["source_changed"] and _asked(kb, b) == []
    merges.undo(kb, done["id"], agent=PERSON)
    assert _asked(kb, a) == [] and [reason for reason, _ in _asked(kb, b)] == ["source_changed"]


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
    assert merges.undoable(kb, done["id"]) == (True, None)
    merges.undo(kb, done["id"], agent=PERSON)
    after = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (a,)).fetchone()[0]
    assert after["summary_plain"] == {"ru": "Новый текст."} and after["tags"] == ["v"]
