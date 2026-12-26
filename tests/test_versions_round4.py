"""Versions of one record, fix round 4 (the review of d6373986): a record uploaded by a bundle, a server made again
from an older bundle, a record published where its pair waits, the taken revision after a merge, an undo and a
rebuild, and the digest of a merge. Each test fails without its fix; the ids of the findings are in the names."""
import uuid

import pytest

from amemo import crystals, db, review
from amemo.ids import uuid7
from amemo.versions import actions, store
from amemo.versions.errors import VersionError
from amemo.versions.state import Kind
from check_support import CHECK_PACK
from versions_support import OTHER, cloud_crystal, cloud_edit, head, my_edit, twin, write

PERSON = "person:ann"


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_PACKS", str(CHECK_PACK))
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setattr(review, "AUDIT_RATE", 0.0)
    db.prepare(pg)
    return pg


def note(text: str, body: str | None = None) -> dict:
    out = {"kind": "note", "label": {"ru": text}, "summary_plain": {"ru": text}, "basis": "author"}
    if body is not None:
        out["body"] = {"ru": body}
    return out


def ref(record_id) -> str:
    return f"atm:{record_id}"


def wire(kb, revision) -> uuid.UUID:
    return kb.execute("SELECT coalesce(origin, id) FROM atom_revision WHERE id = %s", (revision,)).fetchone()[0]


def set_revision(kb, revision, **fields):
    """Change a stored revision as the exchange or a bundle would have written it."""
    kb.execute("ALTER TABLE atom_revision DISABLE TRIGGER atom_revision_immutable")
    try:
        for name, value in fields.items():
            kb.execute(f"UPDATE atom_revision SET {name} = %s WHERE id = %s", (value, revision))
    finally:
        kb.execute("ALTER TABLE atom_revision ENABLE TRIGGER atom_revision_immutable")


def branch(kb, cloud, parent_rev, change: dict) -> uuid.UUID:
    """A proposal on the cloud row made from parent_rev (its one parent), as the exchange stores one."""
    payload = kb.execute("SELECT payload FROM atom_revision WHERE id = %s", (parent_rev,)).fetchone()[0]
    write(kb, {**payload, **change}, record_id=cloud, agent=OTHER, parents=[wire(kb, parent_rev)])
    rev = kb.execute("SELECT id FROM atom_revision WHERE atom_id = %s ORDER BY n DESC LIMIT 1", (cloud,)).fetchone()[0]
    set_revision(kb, rev, review_state="pending")
    return rev


def take(kb, mine, rev):
    return actions.take(kb, ref(mine), {"revision": str(rev), "head": str(head(kb, mine)[0])}, agent=PERSON)


def merge_all(kb, mine, rev, pick="mine"):
    preview = actions.merge_preview(kb, ref(mine), {"with": str(rev)}, agent=PERSON)
    choices = [{"id": p["id"], "take": pick} for p in preview["places"]]
    chosen = actions.merge_preview(kb, ref(mine), {"with": str(rev), "choices": choices, "digest": preview["digest"]},
                                   agent=PERSON) if choices else preview
    return actions.merge(kb, ref(mine), {"with": str(rev), "heads": preview["heads"],
                                         "digest": chosen["result"]["digest"],
                                         "choices": choices}, agent=PERSON)


def bulk(kb, lab, action="update"):
    return actions.crystal_apply(kb, lab, {"action": action, "stamp": store.summary(kb, lab)["stamp"]}, agent=PERSON)


def text(kb, record_id) -> str:
    return head(kb, record_id)[2].get("body", {}).get("ru", "")


def facts_in(kb, mine, crystal):
    return next(f for f in store.record_facts(kb, mine) if f.pair.crystal == crystal)


def rebuilt(kb, mine, body: dict) -> tuple[uuid.UUID, uuid.UUID]:
    """The server made again from a bundle: the pair moves to the new crystal without a cloud row (remote.rebuild)
    and the new row with this text, with revision ids of its own, joins it."""
    lab2 = cloud_crystal(kb, "lab2")
    kb.execute("UPDATE version_pair SET crystal = %s, cloud = NULL WHERE mine = %s", (lab2, mine))
    new = twin(kb, mine, lab2, body=body, pair=False)
    store.settle(kb, crystal=lab2)
    return lab2, new


# --- loss-r4-1: a record uploaded by a bundle: its first main revision names a revision of another base ---

def test_loss_r4_1_a_branch_of_a_record_uploaded_by_a_bundle_is_not_the_main_text(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", "L1\nL2"), status="verified")
    cloud = twin(kb, mine, lab)
    c1 = head(kb, cloud)[0]
    set_revision(kb, c1, parents=[uuid7()])           # bundle._parents: the id of the revision in the source base
    p = branch(kb, cloud, c1, {"body": {"ru": "L1\nL2\n\nАбзац Бориса"}})
    take(kb, mine, p)
    assert "Абзац Бориса" in text(kb, mine)
    assert facts_in(kb, mine, lab).state.kind != Kind.CLOUD_NEWER
    assert store.summary(kb, lab)["counts"]["newer"] == 0
    assert bulk(kb, lab)["done"] == 0 and "Абзац Бориса" in text(kb, mine)


# --- loss-r4-2: a server made again from an older bundle: the cloud went back, not forward ---

def test_loss_r4_2_a_server_made_again_from_an_older_text_is_not_newer(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", "c3"), status="verified")
    cloud = twin(kb, mine, lab)
    older = head(kb, cloud)[2]
    c4 = cloud_edit(kb, cloud, {"body": {"ru": "c3\n\nАбзац P"}})
    take(kb, mine, c4)
    lab2, _ = rebuilt(kb, mine, older)
    assert facts_in(kb, mine, lab2).state.kind == Kind.OWN_GOES_ON
    counts = store.summary(kb, lab2)["counts"]
    assert counts["newer"] == 0 and counts["mine_newer"] == 1
    assert bulk(kb, lab2)["done"] == 0 and "Абзац P" in text(kb, mine)


def test_loss_r4_2_an_unproven_base_stays_out_of_the_bulk_lines(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", "c3"), status="verified")
    cloud = twin(kb, mine, lab)
    c4 = cloud_edit(kb, cloud, {"body": {"ru": "c3\n\nАбзац P"}})
    take(kb, mine, c4)
    other = {**head(kb, cloud)[2], "body": {"ru": "совсем другой текст"}}   # neither mine nor ever seen
    lab2, _ = rebuilt(kb, mine, other)
    assert facts_in(kb, mine, lab2).unproven
    assert store.summary(kb, lab2)["counts"]["newer"] == 0
    assert bulk(kb, lab2)["done"] == 0 and "Абзац P" in text(kb, mine)


# --- exchange-r4-1: a record published where its own pair waits never becomes its own cloud row ---

def _waiting_pair(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", "текст"), status="verified")
    twin(kb, mine, lab)
    lab2 = cloud_crystal(kb, "lab2")
    kb.execute("UPDATE version_pair SET crystal = %s, cloud = NULL WHERE mine = %s", (lab2, mine))
    return mine, lab2


def test_exchange_r4_1_publishing_into_the_crystal_of_a_waiting_pair_breaks_nothing(kb):
    mine, lab2 = _waiting_pair(kb)
    crystals.move(kb, lab2, [ref(mine)], agent=PERSON)
    store.summary(kb, lab2)                             # no CHECK (cloud IS DISTINCT FROM mine) failure
    # the pair waits until the server holds the record as its own row (round 5: r5-waiting-pair-answers-lost)
    assert kb.execute("SELECT count(*) FROM version_pair WHERE mine = %s AND cloud IS NULL",
                      (mine,)).fetchone()[0] == 1


def test_exchange_r4_1_a_base_that_holds_such_a_pair_heals_by_itself(kb):
    mine, lab2 = _waiting_pair(kb)
    kb.execute("UPDATE atom SET crystal = %s WHERE id = %s", (lab2, mine))   # as an older version left it
    store.summary(kb, lab2)
    held_by_server(kb, mine, lab2)
    store.discover(kb, crystal=lab2)
    assert kb.execute("SELECT count(*) FROM version_pair WHERE mine = %s", (mine,)).fetchone()[0] == 0


def held_by_server(kb, record_id, crystal):
    """The server confirmed the record as a row of its crystal (sync_known)."""
    remote = uuid7()
    kb.execute("INSERT INTO remote (id, name, url, token, crystal) VALUES (%s, %s, 'https://team.example', 't', %s)",
               (remote, f"r{str(remote)[-6:]}", crystal))
    kb.execute("INSERT INTO sync_known (ref, remote, kind) VALUES (%s, %s, 'atom')", (record_id, remote))


# --- loss-r4-3: a merge after «Оставить мою» does not take what it left out ---

def test_loss_r4_3_a_merge_after_keep_leaves_taken_where_it_was(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", "A"), status="verified")
    cloud = twin(kb, mine, lab)
    c1 = head(kb, cloud)[0]
    my_edit(kb, mine, {"body": {"ru": "A\n\nX"}})
    c2 = cloud_edit(kb, cloud, {"body": {"ru": "A\n\nB"}})
    actions.keep(kb, ref(mine), {"with": str(c2)}, agent=PERSON)
    c3 = cloud_edit(kb, cloud, {"body": {"ru": "A\n\nB\n\nC"}})
    merge_all(kb, mine, c3)
    assert "B" not in text(kb, mine).split("\n")
    taken = store.taken_of(kb, facts_in(kb, mine, lab))       # what a sent version names as its parent
    assert taken is not None and str(taken[0]) == str(wire(kb, c1))


# --- loss-r4-4: undo ends the silent answers written on the undone text ---

def test_loss_r4_4_undo_of_a_take_ends_the_silent_answer_on_its_text(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", "c1"), status="verified")
    cloud = twin(kb, mine, lab)
    c1 = head(kb, cloud)[0]
    p = branch(kb, cloud, c1, {"body": {"ru": "c1\n\nАбзац P"}})
    done = take(kb, mine, p)
    cloud_edit(kb, cloud, {"body": {"ru": "c1\n\nАбзац P"}})        # a member accepted it: the main text is p
    store.summary(kb, lab)                                            # writes the silent «same»
    assert facts_in(kb, mine, lab).last.agent == store.SILENT
    actions.undo(kb, {"changeset": done["changeset_id"]}, agent=PERSON)
    assert text(kb, mine) == "c1"
    assert facts_in(kb, mine, lab).state.kind == Kind.CLOUD_NEWER


# --- loss-r4-5: after a rebuilt server the parent of a sent version is a revision of the new row ---

def test_loss_r4_5_the_taken_revision_after_a_rebuild_is_one_of_the_new_row(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", "c1"), status="verified")
    cloud = twin(kb, mine, lab)
    c3 = cloud_edit(kb, cloud, {"body": {"ru": "c1\n\nc3"}})
    take(kb, mine, c3)
    lab2, new = rebuilt(kb, mine, head(kb, cloud)[2])
    my_edit(kb, mine, {"summary_plain": {"ru": "моё"}})
    f = facts_in(kb, mine, lab2)
    taken = store.taken_of(kb, f)
    assert taken is not None and taken[0] in {d.wire for d in store.dots(kb, new)}


# --- loss-r4-6: merge compares the digest also without choices ---

def test_loss_r4_6_a_merge_after_keep_in_another_window_is_refused(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", "A"), status="verified")
    cloud = twin(kb, mine, lab)
    my_edit(kb, mine, {"body": {"ru": "A\n\nX"}})
    c2 = cloud_edit(kb, cloud, {"body": {"ru": "A\n\nB"}})
    preview = actions.merge_preview(kb, ref(mine), {"with": str(c2)}, agent=PERSON)
    assert preview["places"] == []
    actions.keep(kb, ref(mine), {"with": str(c2)}, agent=PERSON)             # the second window
    answers = len(facts_in(kb, mine, lab).answers)
    with pytest.raises(VersionError) as e:
        actions.merge(kb, ref(mine), {"with": str(c2), "heads": preview["heads"],
                                      "digest": preview["result"]["digest"],
                                      "choices": []}, agent=PERSON)
    assert e.value.code == "version_moved"
    assert len(facts_in(kb, mine, lab).answers) == answers and text(kb, mine) == "A\n\nX"


# --- loss-r4-7: revisions of an undone action prove nothing for the pairs with other crystals either ---

def test_loss_r4_7_an_undone_update_from_one_crystal_proves_nothing_for_another(kb):
    lab, lab2 = cloud_crystal(kb), cloud_crystal(kb, "lab2")
    mine = write(kb, note("Регламент", "c1"), status="verified")
    one, two = twin(kb, mine, lab), twin(kb, mine, lab2)
    c2 = cloud_edit(kb, one, {"body": {"ru": "c1\n\nc2"}})
    cloud_edit(kb, two, {"body": {"ru": "c1\n\nc2"}})
    done = take(kb, mine, c2)
    actions.undo(kb, {"changeset": done["changeset_id"]}, agent=PERSON)
    assert text(kb, mine) == "c1"
    assert facts_in(kb, mine, lab).state.kind == Kind.CLOUD_NEWER
    assert facts_in(kb, mine, lab2).state.kind == Kind.CLOUD_NEWER
