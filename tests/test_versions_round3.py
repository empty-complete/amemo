"""Versions of one record, fix round 3 (the review of d7336d57): seen and taken kept apart, undo, own, the bulk merge,
keys per crystal, the stamp, equal records and reading without writing. Each test fails without its fix; the ids
of the findings are in the names."""
import threading
import uuid

import pytest
from psycopg.types.json import Jsonb

from amemo import crystals, db, review
from amemo.versions import actions, store, view
from amemo.versions.errors import VersionError
from check_support import CHECK_PACK
from versions_support import OTHER, cloud_crystal, cloud_edit, head, my_edit, snapshot, twin, write

PERSON = "person:ann"


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_PACKS", str(CHECK_PACK))
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setattr(review, "AUDIT_RATE", 0.0)
    db.prepare(pg)
    return pg


def note(text: str, body: str | None = None, **extra) -> dict:
    out = {"kind": "note", "label": {"ru": text}, "summary_plain": {"ru": text}, "basis": "author", **extra}
    if body is not None:
        out["body"] = {"ru": body}
    return out


def ref(record_id) -> str:
    return f"atm:{record_id}"


def wire(kb, revision) -> uuid.UUID:
    return kb.execute("SELECT coalesce(origin, id) FROM atom_revision WHERE id = %s", (revision,)).fetchone()[0]


def branch(kb, cloud, parent_rev, change: dict, *, state: str = "pending") -> uuid.UUID:
    """A proposal on the cloud row made from parent_rev (its one parent), as the exchange stores one."""
    payload = kb.execute("SELECT payload FROM atom_revision WHERE id = %s", (parent_rev,)).fetchone()[0]
    write(kb, {**payload, **change}, record_id=cloud, agent=OTHER, parents=[wire(kb, parent_rev)])
    rev, n = kb.execute("SELECT id, n FROM atom_revision WHERE atom_id = %s ORDER BY n DESC LIMIT 1",
                        (cloud,)).fetchone()
    kb.execute("ALTER TABLE atom_revision DISABLE TRIGGER atom_revision_immutable")
    try:
        kb.execute("UPDATE atom_revision SET review_state = %s WHERE id = %s", (state, rev))
    finally:
        kb.execute("ALTER TABLE atom_revision ENABLE TRIGGER atom_revision_immutable")
    return rev


def state_of(kb, mine) -> str | None:
    shown = view.record_versions(kb, mine, agent=PERSON)
    return (shown.get("other") or {}).get("state") if shown else None


def take(kb, mine, rev):
    return actions.take(kb, ref(mine), {"revision": str(rev), "head": str(head(kb, mine)[0])}, agent=PERSON)


def merge_all(kb, mine, rev, pick="other"):
    preview = actions.merge_preview(kb, ref(mine), {"with": str(rev)}, agent=PERSON)
    choices = [{"id": p["id"], "take": pick} for p in preview["places"]]
    chosen = actions.merge_preview(kb, ref(mine), {"with": str(rev), "choices": choices, "digest": preview["digest"]},
                                   agent=PERSON) if choices else preview
    return preview, actions.merge(kb, ref(mine), {"with": str(rev), "heads": preview["heads"],
                                                  "digest": chosen["result"]["digest"], "choices": choices},
                                  agent=PERSON)


def bulk(kb, lab, action="update"):
    return actions.crystal_apply(kb, lab, {"action": action, "stamp": store.summary(kb, lab)["stamp"]}, agent=PERSON)


def text(kb, record_id) -> str:
    return head(kb, record_id)[2].get("body", {}).get("ru", "")


# --- actions-2: a taken branch or an older dot never becomes the main text I compare with ---

def test_actions_2_a_taken_branch_is_not_older_than_the_main_text(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", "L1\nL2"), status="verified")
    cloud = twin(kb, mine, lab)
    c1 = head(kb, cloud)[0]
    p = branch(kb, cloud, c1, {"body": {"ru": "L1\nL2\n\nАбзац Анны"}})
    take(kb, mine, p)
    assert "Абзац Анны" in text(kb, mine)
    assert state_of(kb, mine) != "newer"
    assert store.summary(kb, lab)["counts"]["newer"] == 0
    assert bulk(kb, lab)["done"] == 0
    assert "Абзац Анны" in text(kb, mine)
    # my own line on top, then a merge with the main head: Anna's paragraph stays, no place
    my_edit(kb, mine, {"body": {"ru": "L1 моя\nL2\n\nАбзац Анны"}})
    preview = actions.merge_preview(kb, ref(mine), {"with": str(c1)}, agent=PERSON)
    assert "Абзац Анны" in preview["result"]["payload"]["body"]["ru"]


def test_actions_2_an_older_dot_taken_on_purpose_is_not_asked_again(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", "L1"), status="verified")
    cloud = twin(kb, mine, lab)
    c2 = cloud_edit(kb, cloud, {"body": {"ru": "L1\nL2"}})
    c3 = cloud_edit(kb, cloud, {"body": {"ru": "L1\nL2\nL3"}})
    take(kb, mine, c3)
    take(kb, mine, c2)
    assert text(kb, mine) == "L1\nL2"
    assert state_of(kb, mine) != "newer"
    assert bulk(kb, lab)["done"] == 0 and text(kb, mine) == "L1\nL2"


def test_actions_2_merging_an_old_branch_keeps_what_the_main_text_added(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", "A\n\nB"), status="verified")
    cloud = twin(kb, mine, lab)
    c1 = head(kb, cloud)[0]
    c2 = cloud_edit(kb, cloud, {"body": {"ru": "A\n\nB\n\nC"}})
    take(kb, mine, c2)
    old = branch(kb, cloud, c1, {"body": {"ru": "A0\n\nB"}})
    preview = actions.merge_preview(kb, ref(mine), {"with": str(old)}, agent=PERSON)
    body = preview["result"]["payload"]["body"]["ru"]
    assert "C" in body.split("\n") and "A0" in body.split("\n")


# --- actions-3: undo of an answer that wrote nothing ---

def _both_changed(kb, *, status="verified"):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", "одно"), status=status)
    cloud = twin(kb, mine, lab)
    rev = cloud_edit(kb, cloud, {"body": {"ru": "там"}})
    return lab, mine, cloud, rev


def test_actions_3_undo_of_a_merge_that_kept_my_text_leaves_my_edit(kb):
    lab, mine, cloud, rev = _both_changed(kb)
    edited = my_edit(kb, mine, {"body": {"ru": "здесь"}})            # my ordinary edit is the head
    _, done = merge_all(kb, mine, rev, pick="mine")
    assert head(kb, mine)[0] == edited and done["changeset_id"] is None
    assert actions.undo(kb, {"answer": done["answer"]}, agent=PERSON) == {"undone": 1, "skipped": 0}
    assert head(kb, mine)[0] == edited and text(kb, mine) == "здесь"


def test_actions_3_undo_of_a_merge_that_kept_my_text_never_reverts_an_earlier_action(kb):
    lab, mine, cloud, rev = _both_changed(kb)
    first = take(kb, mine, rev)                                   # an earlier action wrote my head
    again = cloud_edit(kb, cloud, {"body": {"ru": "там снова"}})
    my_edit(kb, mine, {"body": {"ru": "здесь"}})
    edited = head(kb, mine)[0]
    _, done = merge_all(kb, mine, again, pick="mine")
    actions.undo(kb, {"answer": done["answer"]}, agent=PERSON)
    assert head(kb, mine)[0] == edited
    assert kb.execute("SELECT undone_at IS NULL FROM version_answer WHERE id = %s",
                      (first["answer"],)).fetchone()[0] is True


def test_actions_3_a_merge_that_writes_nothing_keeps_my_status(kb):
    lab, mine, cloud, rev = _both_changed(kb)
    my_edit(kb, mine, {"body": {"ru": "здесь"}})
    kb.execute("UPDATE atom SET status = 'verified' WHERE id = %s", (mine,))
    cloud_edit(kb, cloud, {"body": {"ru": "там"}}, status="needs_review")
    merge_all(kb, mine, head(kb, cloud)[0], pick="mine")
    assert head(kb, mine)[3] == "verified"


# --- actions-4: undo leaves later answers and records it skipped ---

def test_actions_4_undo_of_an_update_edited_later_keeps_its_answer(kb):
    lab, mine, cloud, rev = _both_changed(kb)
    done = take(kb, mine, rev)
    my_edit(kb, mine, {"body": {"ru": "там и моё"}})
    out = actions.undo(kb, {"answer": done["answer"]}, agent=PERSON)
    assert out["skipped"] == 1
    assert kb.execute("SELECT undone_at IS NULL FROM version_answer WHERE id = %s",
                      (done["answer"],)).fetchone()[0] is True
    assert state_of(kb, mine) in ("mine_newer", None, "same")


def test_actions_4_undo_of_an_update_leaves_a_later_keep(kb):
    lab, mine, cloud, rev = _both_changed(kb)
    done = take(kb, mine, rev)
    c3 = cloud_edit(kb, cloud, {"body": {"ru": "третья"}})
    kept = actions.keep(kb, ref(mine), {"with": str(c3)}, agent=PERSON)
    actions.undo(kb, {"answer": done["answer"]}, agent=PERSON)
    assert kb.execute("SELECT undone_at IS NULL FROM version_answer WHERE id = %s",
                      (kept["answer"],)).fetchone()[0] is True


def test_actions_4_an_undone_different_shows_the_pair_again(kb):
    lab, mine, cloud, rev = _both_changed(kb)
    done = take(kb, mine, rev)
    diff = actions.different(kb, ref(mine), {"crystal": str(lab)}, agent=PERSON)
    actions.undo(kb, {"answer": done["answer"]}, agent=PERSON)
    actions.undo(kb, {"answer": diff["answer"]}, agent=PERSON)
    assert kb.execute("SELECT different FROM version_pair WHERE mine = %s", (mine,)).fetchone()[0] is None


# --- actions-5, -15: own ---

def test_actions_5_two_clicks_on_own_at_once_make_one_record(kb):
    from v1_support import same_database
    lab = cloud_crystal(kb)
    cloud = write(kb, note("Облачная"), crystal=lab, agent="model:server", status="verified")
    results, errors = [], []
    barrier = threading.Barrier(2)

    def click():
        try:
            with same_database(kb, autocommit=True) as conn:
                barrier.wait()
                results.append(actions.own(conn, ref(cloud), {}, agent=PERSON))
        except Exception as e:                  # noqa: BLE001 — reported below
            errors.append(e)

    threads = [threading.Thread(target=click) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors, errors
    assert len({r["ref"] for r in results}) == 1
    assert kb.execute("SELECT count(*) FROM version_pair WHERE cloud = %s", (cloud,)).fetchone()[0] == 1


def test_actions_15_own_after_different_makes_a_new_record(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент"), status="verified")
    cloud = twin(kb, mine, lab)
    actions.different(kb, ref(mine), {"crystal": str(lab)}, agent=PERSON)
    done = actions.own(kb, ref(cloud), {}, agent=PERSON)
    assert done["created"] is True and done["ref"] != ref(mine)


# --- actions-6, -7, -8: references by shared id ---

def _with_refs(kb):
    """My record R names X and Y in about; the cloud row of R names their cloud rows X', Y' (other local ids)."""
    lab = cloud_crystal(kb)
    x = write(kb, note("Икс"))
    y = write(kb, note("Игрек"))
    xc, yc = twin(kb, x, lab), twin(kb, y, lab)
    r = write(kb, note("Запись", "См. [[atm:%s]], давление 5\n\nВторой абзац" % x, about=[f"atm:{x}", f"atm:{y}"]),
              status="verified")
    payload = head(kb, r)[2]
    cloud_body = {**payload, "about": [f"atm:{xc}", f"atm:{yc}"],
                  "body": {"ru": "См. [[atm:%s]], давление 5\n\nВторой абзац" % xc}}
    rc = twin(kb, r, lab, cloud_body)
    return lab, r, rc, (x, y), (xc, yc)


def test_actions_8_a_reference_in_an_edited_line_is_no_place(kb):
    lab, r, rc, (x, _), (xc, _) = _with_refs(kb)
    my_edit(kb, r, {"body": {"ru": "См. [[atm:%s]], давление 6\n\nВторой абзац" % x}})
    cloud_edit(kb, rc, {"body": {"ru": "См. [[atm:%s]], давление 5\n\nВторой абзац Анны" % xc}})
    (f,) = store.record_facts(kb, r)
    assert f.state.places == 0
    assert state_of(kb, r) == "apart_clean"


def test_actions_6_bulk_merge_of_sets_keeps_my_removed_reference_out(kb):
    lab, r, rc, (x, y), (xc, yc) = _with_refs(kb)
    rev = cloud_edit(kb, rc, {"tags": ["новый"]})
    merge_all(kb, r, rev)                                         # the base is now the cloud text, by cloud ids
    my_edit(kb, r, {"about": [f"atm:{x}"]})                       # I remove Y
    cloud_edit(kb, rc, {"tags": ["новый", "ещё"]})                 # Anna adds a tag
    run = bulk(kb, lab, "merge_sets")
    assert run["done"] == 1
    assert head(kb, r)[2]["about"] == [f"atm:{x}"]
    assert "ещё" in head(kb, r)[2]["tags"]


def test_actions_7_the_stored_base_names_records_by_shared_id(kb):
    lab, r, rc, (x, y), (xc, yc) = _with_refs(kb)
    rev = cloud_edit(kb, rc, {"tags": ["новый"]})
    merge_all(kb, r, rev)
    body = kb.execute("SELECT seen_body FROM version_answer ORDER BY at DESC LIMIT 1").fetchone()[0]
    if body is not None:                                          # kept when no own revision has the text
        assert f"atm:{xc}" not in str(body) and f"atm:{yc}" not in str(body)
    # my removal of Y stays removed in the next merge
    my_edit(kb, r, {"about": [f"atm:{x}"]})
    rev2 = cloud_edit(kb, rc, {"tags": ["новый", "ещё"]})
    preview = actions.merge_preview(kb, ref(r), {"with": str(rev2)}, agent=PERSON)
    assert preview["result"]["payload"]["about"] == [f"atm:{x}"]


# --- actions-9: texts that met again move the base ---

def test_actions_9_texts_that_became_equal_move_the_base(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Давление", "давление 5"), status="verified")
    cloud = twin(kb, mine, lab)
    my_edit(kb, mine, {"body": {"ru": "давление 6"}})
    cloud_edit(kb, cloud, {"body": {"ru": "давление 6"}})
    assert state_of(kb, mine) in (None, "same")
    cloud_edit(kb, cloud, {"body": {"ru": "давление 7"}})
    assert state_of(kb, mine) == "newer"


# --- actions-10: keys per crystal ---

def test_actions_10_a_linked_record_is_equal_in_two_crystals_with_other_ids(kb):
    a, b = cloud_crystal(kb, "a"), cloud_crystal(kb, "b")
    x = write(kb, note("Икс"))
    r = write(kb, note("Запись", f"См. [[atm:{x}]]"))
    for lab in (a, b):                        # imported separately: other server ids in each crystal
        xc = write(kb, head(kb, x)[2], crystal=lab, agent="model:server")
        x_wire = uuid.uuid4()
        kb.execute("UPDATE atom SET origin = %s WHERE id = %s", (x_wire, xc))
        store.make_pair(kb, x, lab, x_wire, xc, "import")
        rc = write(kb, {**head(kb, r)[2], "body": {"ru": f"См. [[atm:{xc}]]"}}, crystal=lab, agent="model:server")
        r_wire = uuid.uuid4()
        kb.execute("UPDATE atom SET origin = %s WHERE id = %s", (r_wire, rc))
        store.make_pair(kb, r, lab, r_wire, rc, "import")
    facts = store.record_facts(kb, r)
    assert len(facts) == 2
    assert all(f.own.key == f.cloud.key for f in facts), [(f.own.key, f.cloud.key) for f in facts]


# --- actions-12: the stamp holds what was shown ---

def test_actions_12_a_cloud_text_that_arrives_after_the_summary_is_skipped(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Запись"), status="verified")
    cloud = twin(kb, mine, lab)
    other = write(kb, note("Другая"), status="verified")
    other_cloud = twin(kb, other, lab)
    cloud_edit(kb, other_cloud, {"summary_plain": {"ru": "Другая, новая"}})
    stamp = store.summary(kb, lab)["stamp"]
    late = cloud_edit(kb, cloud, {"summary_plain": {"ru": "Запись, поздно"}})
    kb.execute("ALTER TABLE atom_revision DISABLE TRIGGER atom_revision_immutable")
    try:                                    # written on the server before the summary, arrived after it
        kb.execute("UPDATE atom_revision SET recorded_at = now() - interval '1 hour' WHERE id = %s", (late,))
    finally:
        kb.execute("ALTER TABLE atom_revision ENABLE TRIGGER atom_revision_immutable")
    before = snapshot(kb, mine)
    run = actions.crystal_apply(kb, lab, {"action": "update", "stamp": stamp}, agent=PERSON)
    assert run["done"] == 1
    assert snapshot(kb, mine) == before


def test_actions_12_an_unknown_stamp_is_refused(kb):
    lab = cloud_crystal(kb)
    with pytest.raises(VersionError) as e:
        actions.crystal_apply(kb, lab, {"action": "update", "stamp": "s:" + str(uuid.uuid4())}, agent=PERSON)
    assert e.value.code == "version_moved"


# --- actions-14: revert of a versions changeset takes its answers back ---

def test_actions_14_the_general_revert_takes_the_answer_back(kb):
    from amemo import api
    lab, mine, cloud, rev = _both_changed(kb)
    done = take(kb, mine, rev)
    api.revert_changeset(kb, done["changeset_id"], agent=PERSON)
    assert kb.execute("SELECT undone_at IS NOT NULL FROM version_answer WHERE id = %s",
                      (done["answer"],)).fetchone()[0] is True
    assert state_of(kb, mine) == "newer"


# --- actions-16: equal records that name each other ---

def test_actions_16_equal_records_that_name_each_other_are_offered_together(kb):
    lab = cloud_crystal(kb)
    one, two = write(kb, note("Первая")), write(kb, note("Вторая"))
    one_c = write(kb, note("Первая"), crystal=lab, agent="model:server")
    two_c = write(kb, note("Вторая"), crystal=lab, agent="model:server")
    for a, b, agent in ((one, two, PERSON), (two, one, PERSON), (one_c, two_c, "model:server"),
                        (two_c, one_c, "model:server")):
        write(kb, {**head(kb, a)[2], "body": {"ru": f"См. [[atm:{b}]]"}}, record_id=a, agent=agent)
    found = set(store.equal_candidates(kb, lab))
    assert {(one, one_c), (two, two_c)} <= found


# --- actions-17: a record published to another cloud crystal leaves the counts ---

def test_actions_17_a_record_published_elsewhere_leaves_the_counts(kb):
    a, b = cloud_crystal(kb, "a"), cloud_crystal(kb, "b")
    mine = write(kb, note("Запись"), status="verified")
    cloud = twin(kb, mine, a)
    cloud_edit(kb, cloud, {"summary_plain": {"ru": "новое"}})
    assert store.summary(kb, a)["counts"]["newer"] == 1
    assert view.other_versions(kb, [ref(mine)])[ref(mine)]["state"] == "newer"
    kb.execute("UPDATE atom SET crystal = %s WHERE id = %s", (b, mine))
    assert store.summary(kb, a)["counts"]["newer"] == 0
    assert view.other_versions(kb, [ref(mine)]) == {}                     # the pair sleeps: no mark of it in a list
    kb.execute("UPDATE atom SET crystal = %s WHERE id = %s", (crystals.main_id(kb), mine))
    assert store.summary(kb, a)["counts"]["newer"] == 1


# --- view-2, decision 3: reading never writes ---

def test_view_2_the_versions_of_a_record_read_in_a_read_only_transaction(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Запись"), status="verified")
    cloud = twin(kb, mine, lab)
    kept = cloud_edit(kb, cloud, {"summary_plain": {"ru": "там"}})
    actions.keep(kb, ref(mine), {"with": str(kept)}, agent=PERSON)      # the base is now the answer
    my_edit(kb, mine, {"summary_plain": {"ru": "моё"}})
    cloud_edit(kb, cloud, {"summary_plain": {"ru": "моё"}})              # equal again: a silent move is due
    answers = kb.execute("SELECT count(*) FROM version_answer").fetchone()[0]
    with kb.transaction():
        kb.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        shown = view.record_versions(kb, mine, agent=PERSON)
    assert shown is None or (shown.get("other") or {}).get("state") in (None, "same")
    assert kb.execute("SELECT count(*) FROM version_answer").fetchone()[0] == answers
    store.summary(kb, lab)                                                # the summary writes it
    assert kb.execute("SELECT count(*) FROM version_answer").fetchone()[0] == answers + 1


def test_decision_3_opening_a_record_does_not_pair_it(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Запись"), status="verified")
    twin(kb, mine, lab, pair=False)
    view.record_versions(kb, mine, agent=PERSON)
    assert kb.execute("SELECT count(*) FROM version_pair").fetchone()[0] == 0
    store.settle(kb, record=mine)
    assert kb.execute("SELECT count(*) FROM version_pair").fetchone()[0] == 1


def test_actions_11_settle_of_one_record_pairs_only_it(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Запись"))
    other = write(kb, note("Другая"))
    twin(kb, mine, lab, pair=False)
    twin(kb, other, lab, pair=False)
    store.settle(kb, record=mine)
    assert [r[0] for r in kb.execute("SELECT mine FROM version_pair")] == [mine]


def test_seen_body_is_stored_by_wire_and_json(kb):
    """answer() keeps seen_body as an object (the CHECK of 0059) and taken_body apart only when it differs."""
    lab = cloud_crystal(kb)
    mine = write(kb, note("Запись"))
    twin(kb, mine, lab)
    (f,) = store.record_facts(kb, mine)
    a = store.answer(kb, f.pair, "keep", agent=PERSON, seen_body={"x": 1}, taken_body={"x": 1})
    row = kb.execute("SELECT seen_body, taken_body FROM version_answer WHERE id = %s", (a,)).fetchone()
    assert row == ({"x": 1}, None)
    with pytest.raises(Exception):
        kb.execute("UPDATE version_answer SET taken_body = %s WHERE id = %s", (Jsonb({"y": 1}), a))


# --- simple-9: the merge of an unsaved draft with what was saved since ---

def _draft(kb, mine, base, body, **extra):
    return actions.draft_preview(kb, ref(mine), {"base_revision": str(base), "payload": body, **extra},
                                 agent=PERSON)


def _saved(kb):
    mine = write(kb, note("Черновик", "A\n\nB\n\nC"), status="verified")
    return mine, head(kb, mine)[0], head(kb, mine)[2]


def test_simple_9_a_draft_equal_to_the_saved_text_has_no_place(kb):
    mine, base, body = _saved(kb)
    before = snapshot(kb, mine)
    out = _draft(kb, mine, base, body)
    assert out["places"] == [] and out["result"]["payload"]["body"] == body["body"]
    assert out["heads"] == {"mine": str(base), "other": str(base)}
    assert snapshot(kb, mine) == before


def test_simple_9_a_change_on_one_side_and_in_different_places_is_kept(kb):
    mine, base, body = _saved(kb)
    my_edit(kb, mine, {"body": {"ru": "A\n\nB\n\nC другой"}})              # saved meanwhile by someone else
    out = _draft(kb, mine, base, {**body, "body": {"ru": "A мой\n\nB\n\nC"}})
    assert out["places"] == []
    assert out["result"]["payload"]["body"]["ru"] == "A мой\n\nB\n\nC другой"
    # what each side wrote alone stands in the order of the text, and the change of the other one can be left out
    ours, theirs = out["taken"]
    assert [p["side"] for p in out["taken"]] == ["mine", "other"]
    assert out["texts"] == {"body.ru": [{"id": ours["id"]}, {"text": "B\n"}, {"id": theirs["id"]}]}
    left = _draft(kb, mine, base, {**body, "body": {"ru": "A мой\n\nB\n\nC"}},
                  choices=[{"id": theirs["id"], "take": "mine"}], digest=out["digest"])
    assert left["result"]["payload"]["body"]["ru"] == "A мой\n\nB\n\nC"
    only_mine = _draft(kb, mine, head(kb, mine)[0], {**body, "body": {"ru": "A\n\nB мой\n\nC другой"}})
    assert only_mine["places"] == [] and only_mine["result"]["payload"]["body"]["ru"] == "A\n\nB мой\n\nC другой"


def test_simple_9_one_place_both_changed_is_asked_and_chosen(kb):
    mine, base, body = _saved(kb)
    my_edit(kb, mine, {"body": {"ru": "A\n\nB их\n\nC"}})
    draft = {**body, "body": {"ru": "A\n\nB мой\n\nC"}}
    shown = _draft(kb, mine, base, draft)
    assert len(shown["places"]) == 1
    place = shown["places"][0]["id"]
    with pytest.raises(VersionError):                                   # choices without the digest
        _draft(kb, mine, base, draft, choices=[{"id": place, "take": "mine"}])
    chosen = _draft(kb, mine, base, draft, choices=[{"id": place, "take": "mine"}], digest=shown["digest"])
    assert chosen["places"] == [] and chosen["result"]["payload"]["body"]["ru"] == "A\n\nB мой\n\nC"
    # the saved text moved after the preview: the old digest does not fit
    my_edit(kb, mine, {"body": {"ru": "A\n\nB их снова\n\nC"}})
    with pytest.raises(VersionError) as e:
        _draft(kb, mine, base, draft, choices=[{"id": place, "take": "mine"}], digest=shown["digest"])
    assert e.value.code == "version_moved" and e.value.status == 409


def test_simple_9_a_base_that_is_no_earlier_main_revision_is_refused(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Черновик", "A"), status="verified")
    cloud = twin(kb, mine, lab)
    waiting = branch(kb, cloud, head(kb, cloud)[0], {"body": {"ru": "A ветка"}})
    with pytest.raises(VersionError) as e:
        _draft(kb, cloud, waiting, head(kb, cloud)[2])
    assert e.value.code == "not_ancestor" and e.value.status == 409
    with pytest.raises(VersionError) as e:
        _draft(kb, mine, waiting, head(kb, mine)[2])                    # a revision of another record
    assert e.value.code == "not_ancestor"
