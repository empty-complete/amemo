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
    assert reason == f"merge atm:{b} into atm:{a}" and agent == PERSON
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
    assert p["same"] == ["label"] and p["differs"] == ["summary_plain"]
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
