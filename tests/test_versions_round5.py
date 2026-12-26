"""Versions of one record, fix round 5 (the review of fad687c5): merge reads its texts as the preview did, one rule
for the taken revision after a merge, «send» carries no seen text, a server made again keeps the proven common
revision, a waiting pair keeps its answers, two parents stay as stored. And the table of round 5: every answer,
then every event, then a merge or a send; in every row the parent of a sent version, the state, and that no
paragraph of either side goes without a place or an answer."""
import json
import re
import uuid

import pytest

from amemo import crystals, db, review
from amemo.ids import uuid7
from amemo.versions import actions, store
from amemo.versions.state import Kind
from check_support import CHECK_PACK
from versions_support import SERVER, cloud_crystal, cloud_edit, head, my_edit, twin, write

PERSON = "person:ann"


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_PACKS", str(CHECK_PACK))
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setattr(review, "AUDIT_RATE", 0.0)
    db.prepare(pg)
    return pg


def note(text: str, body: str, summary: str | None = None) -> dict:
    return {"kind": "note", "label": {"ru": text}, "summary_plain": {"ru": summary or text}, "basis": "author",
            "body": {"ru": body}}


def ref(record_id) -> str:
    return f"atm:{record_id}"


def wire(kb, revision) -> uuid.UUID:
    return kb.execute("SELECT coalesce(origin, id) FROM atom_revision WHERE id = %s", (revision,)).fetchone()[0]


def set_revision(kb, revision, **fields):
    kb.execute("ALTER TABLE atom_revision DISABLE TRIGGER atom_revision_immutable")
    try:
        for name, value in fields.items():
            kb.execute(f"UPDATE atom_revision SET {name} = %s WHERE id = %s", (value, revision))
    finally:
        kb.execute("ALTER TABLE atom_revision ENABLE TRIGGER atom_revision_immutable")


def branch(kb, cloud, parent_rev, change: dict) -> uuid.UUID:
    payload = kb.execute("SELECT payload FROM atom_revision WHERE id = %s", (parent_rev,)).fetchone()[0]
    write(kb, {**payload, **change}, record_id=cloud, agent="person:bob", parents=[wire(kb, parent_rev)])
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
    done = actions.merge(kb, ref(mine), {"with": str(rev), "heads": preview["heads"],
                                         "digest": chosen["result"]["digest"],
                                         "choices": choices}, agent=PERSON)
    return preview, done


def text(kb, record_id, field="body") -> str:
    return head(kb, record_id)[2].get(field, {}).get("ru", "")


def facts_in(kb, mine, crystal):
    return next(f for f in store.record_facts(kb, mine) if f.pair.crystal == crystal)


def rebuild(kb, mine, body: dict) -> tuple[uuid.UUID, uuid.UUID]:
    """The server made again from a bundle (remote.rebuild): the pair moves to the new crystal without a cloud row,
    and the new row with this text and revision ids of its own, under the wire id of the pair, joins it."""
    lab2 = cloud_crystal(kb, f"lab{str(uuid7())[-6:]}")
    pair_wire = kb.execute("UPDATE version_pair SET crystal = %s, cloud = NULL WHERE mine = %s RETURNING wire",
                           (lab2, mine)).fetchone()[0]
    new = write(kb, dict(body), crystal=lab2, agent=SERVER, status="verified")
    kb.execute("UPDATE atom SET origin = %s WHERE id = %s", (pair_wire, new))
    store.settle(kb, crystal=lab2)
    return lab2, new


def drop_row(kb, record_id):
    """The local copy of a cloud row removed as sync.purge removes it when synchronisation is turned off: its derived
    rows, revisions and the row itself. The user triggers of the immutable tables are passed over with
    session_replication_role, not ALTER TABLE: no table lock, so no wait on another connection (a lock timeout as
    well); the foreign keys are passed over too, so the pair loses its cloud row here as ON DELETE SET NULL does."""
    with kb.transaction():
        kb.execute("SET LOCAL lock_timeout = '10s'")
        kb.execute("SET LOCAL session_replication_role = replica")
        kb.execute("UPDATE version_pair SET cloud = NULL WHERE cloud = %s", (record_id,))
        revs = [r[0] for r in kb.execute("SELECT id FROM atom_revision WHERE atom_id = %s", (record_id,))]
        for table, column in (("atom_about", "revision_id"), ("atom_derived", "revision_id"),
                              ("atom_property", "revision_id"), ("embedding", "revision_id"),
                              ("source", "atom_revision_id"), ("revision_verbatim", "revision_id")):
            kb.execute(f"DELETE FROM {table} WHERE {column} = ANY(%s)", (revs,))
        for table, column in (("edition", "atom_id"), ("search_document", "record_id"), ("search_code", "record_id"),
                              ("record_name", "record_id"), ("atom_use", "atom_id"), ("retrieval_item", "atom_id"),
                              ("status_log", "record_id"), ("folder_log", "record_id"), ("crystal_log", "atom_id")):
            kb.execute(f"DELETE FROM {table} WHERE {column} = %s", (record_id,))
        kb.execute("DELETE FROM verification WHERE review_item_id IN (SELECT id FROM review_item WHERE record_id = %s)",
                   (record_id,))
        kb.execute("DELETE FROM review_item WHERE record_id = %s", (record_id,))
        kb.execute("DELETE FROM atom_revision WHERE atom_id = %s", (record_id,))
        kb.execute("DELETE FROM atom WHERE id = %s", (record_id,))


# --- actions-r5-1: merge reads the texts as its preview did ---

def test_actions_r5_1_a_merge_after_a_text_met_again_passes_on_the_first_click(kb):
    # a guard of the same path with record links; it passes on fad687c5 too. The test that fails there for the
    # reason of the finding (a file named by its twin in the copy) is in test_versions_round5_send.py
    lab = cloud_crystal(kb)
    other = write(kb, note("Стекло", "Стекло 6 мм"), status="verified")
    other_cloud = twin(kb, other, lab)                       # my record N and its cloud row N'
    mine = write(kb, note("Регламент", f"A, см. {ref(other)}"), status="verified")
    cloud = twin(kb, mine, lab, body=note("Регламент", f"A, см. {ref(other_cloud)}"))
    c2 = cloud_edit(kb, cloud, {"body": {"ru": f"A, см. {ref(other_cloud)}\n\nB"}})
    actions.keep(kb, ref(mine), {"with": str(c2)}, agent=PERSON)              # an answer: SEEN = c2
    # both reach the same text again, each naming N by its own id (equal by key, not by bytes)
    my_edit(kb, mine, {"body": {"ru": f"A, см. {ref(other)}\n\nC"}})
    cloud_edit(kb, cloud, {"body": {"ru": f"A, см. {ref(other_cloud)}\n\nC"}})
    my_edit(kb, mine, {"summary_plain": {"ru": "моё"}})
    c4 = cloud_edit(kb, cloud, {"label": {"ru": "Регламент 2"}})
    preview, done = merge_all(kb, mine, c4)
    assert preview["places"] == [] and done["answer"] is not None
    assert text(kb, mine, "label") == "Регламент 2" and text(kb, mine, "summary_plain") == "моё"


# --- actions-r5-2, actions-r5-3, r5-merge-taken-lost-after-rebuild: one rule for TAKEN after a merge ---

def test_actions_r5_2_a_merge_after_an_old_branch_takes_the_new_main_text(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", "A"), status="verified")
    cloud = twin(kb, mine, lab)
    c1 = head(kb, cloud)[0]
    c2 = cloud_edit(kb, cloud, {"label": {"ru": "Регламент Б"}})
    p = branch(kb, cloud, c1, {"summary_plain": {"ru": "кратко П"}})
    take(kb, mine, c2)
    merge_all(kb, mine, p)
    c3 = cloud_edit(kb, cloud, {"body": {"ru": "A\n\nC"}})
    merge_all(kb, mine, c3)
    taken = store.taken_of(kb, facts_in(kb, mine, lab))
    assert taken is not None and str(taken[0]) == str(wire(kb, c3))


def test_actions_r5_2_a_merge_after_a_first_send_takes_the_new_main_text(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", "A", "5"), status="verified")
    cloud = twin(kb, mine, lab)
    now = my_edit(kb, mine, {"label": {"ru": "Регламент мой"}})
    f = facts_in(kb, mine, lab)
    # the first answer, as a base made before this round holds it: «send» with a seen text (c1) and no taken one;
    # an answer «send» without a seen text (written since loss-r4-4) is covered by the table
    store.answer(kb, f.pair, "send", agent=PERSON, seen_key=f.base_key, seen_revision=f.base_revision,
                 seen_body=f.base_body, mine_before=now, mine_after=now, proposal=uuid7())
    c2 = cloud_edit(kb, cloud, {"summary_plain": {"ru": "7"}})
    merge_all(kb, mine, c2)
    my_edit(kb, mine, {"summary_plain": {"ru": "5"}})      # I disagree with 7: 7 → 5 must be proposed
    taken = store.taken_of(kb, facts_in(kb, mine, lab))
    assert taken is not None and str(taken[0]) == str(wire(kb, c2))


def test_actions_r5_3_a_merge_after_a_rebuilt_server_takes_the_merged_revision(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", "c1"), status="verified")
    cloud = twin(kb, mine, lab)
    c3 = cloud_edit(kb, cloud, {"body": {"ru": "c1\n\nc3"}})
    take(kb, mine, c3)
    lab2, new = rebuild(kb, mine, head(kb, cloud)[2])
    my_edit(kb, mine, {"summary_plain": {"ru": "X"}})
    n2 = cloud_edit(kb, new, {"label": {"ru": "Регламент B"}})
    merge_all(kb, mine, n2)
    cloud_edit(kb, new, {"body": {"ru": "c1\n\nc3\n\nC"}})
    my_edit(kb, mine, {"summary_plain": {"ru": "X2"}})
    taken = store.taken_of(kb, facts_in(kb, mine, lab2))
    assert taken is not None and str(taken[0]) == str(wire(kb, n2))


# --- r5-rebuilt-common-ignored: a server made again keeps the proven common revision ---

def test_r5_rebuilt_common_revision_is_the_base_after_an_edit_on_the_new_server(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", "c3"), status="verified")
    cloud = twin(kb, mine, lab)
    older = head(kb, cloud)[2]
    c4 = cloud_edit(kb, cloud, {"body": {"ru": "c3\n\nАбзац P"}})
    take(kb, mine, c4)
    lab2, new = rebuild(kb, mine, older)
    c5 = cloud_edit(kb, new, {"body": {"ru": "c3\n\nАбзац Q"}})
    f = facts_in(kb, mine, lab2)
    assert f.state.kind == Kind.BOTH_CHANGED and not f.unproven
    preview, _ = merge_all(kb, mine, c5)
    body = text(kb, mine)
    assert "Абзац P" in body
    assert "Абзац Q" in body or preview["places"]          # Q goes only by a choice in a place


def test_r5_rebuilt_without_a_common_revision_asks(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", "c3"), status="verified")
    cloud = twin(kb, mine, lab)
    c4 = cloud_edit(kb, cloud, {"body": {"ru": "c3\n\nАбзац P"}})
    take(kb, mine, c4)
    lab2, _ = rebuild(kb, mine, {**head(kb, cloud)[2], "body": {"ru": "другой текст"}})
    f = facts_in(kb, mine, lab2)
    assert f.unproven and f.base_key is None and f.state.kind == Kind.UNKNOWN


# --- r5-waiting-pair-answers-lost: publishing keeps the waiting pair and its answers ---

def test_r5_waiting_pair_keeps_its_answer_when_its_record_is_published(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", "A"), status="verified")
    cloud = twin(kb, mine, lab)
    c2 = cloud_edit(kb, cloud, {"body": {"ru": "A\n\nB"}})
    actions.keep(kb, ref(mine), {"with": str(c2)}, agent=PERSON)
    drop_row(kb, cloud)                    # synchronisation off: the cloud row goes, the pair stays (cloud NULL)
    assert kb.execute("SELECT cloud FROM version_pair WHERE mine = %s", (mine,)).fetchone()[0] is None
    crystals.move(kb, lab, [ref(mine)], agent=PERSON)                                  # published while offline
    store.summary(kb, lab)
    answers = kb.execute("SELECT count(*) FROM version_answer va JOIN version_pair p ON p.id = va.pair "
                         "WHERE p.mine = %s AND va.answer = 'keep'", (mine,)).fetchone()[0]
    assert answers == 1


# --- r5-two-parent-main: only the bundle case is no parent ---

def test_r5_two_parent_main_a_main_revision_with_a_foreign_second_parent_stays_main(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", "A"), status="verified")
    cloud = twin(kb, mine, lab)
    c1 = head(kb, cloud)[0]
    c2 = cloud_edit(kb, cloud, {"body": {"ru": "A\n\nB"}})
    set_revision(kb, c2, parents=[wire(kb, c1), uuid7()])
    d = next(x for x in store.dots(kb, cloud) if x.wire == wire(kb, c2))
    assert d.main and len(d.parents) == 2


def test_r5_two_parent_main_one_unknown_parent_is_the_bundle_case(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Регламент", "A"), status="verified")
    cloud = twin(kb, mine, lab)
    c1 = head(kb, cloud)[0]
    set_revision(kb, c1, parents=[uuid7()])
    d = next(x for x in store.dots(kb, cloud) if x.wire == wire(kb, c1))
    assert d.main and d.parents is None


# --- the table of round 5 ---

MARK = re.compile(r"(?:MINE|CLOUD)-\d")


def marks(payload) -> set[str]:
    return set(MARK.findall(json.dumps(payload or {}, ensure_ascii=False)))


class Row:
    """One record and its cloud row through one row of the table: my changes go to the summary, the other
    member's to the body, so no merge has a place unless an answer made one; dropped — what an answer left out."""

    def __init__(self, kb):
        self.kb, self.n, self.dropped, self.changeset = kb, 0, set(), None
        self.lab = cloud_crystal(kb)

    def paired(self):
        self.mine = write(self.kb, note("Регламент", "A", "S"), status="verified")
        self.cloud = twin(self.kb, self.mine, self.lab)

    def mark(self, side):
        self.n += 1
        return f"{side}-{self.n}"

    def cloud_change(self):
        m = self.mark("CLOUD")
        return cloud_edit(self.kb, self.cloud, {"body": {"ru": text(self.kb, self.cloud) + f"\n\n{m}"}}), m

    def my_change(self):
        m = self.mark("MINE")
        my_edit(self.kb, self.mine, {"summary_plain": {"ru": text(self.kb, self.mine, "summary_plain") + f" {m}"}})
        return head(self.kb, self.mine)[0]

    def facts(self):
        return facts_in(self.kb, self.mine, self.lab)


def answer_step(row: Row, answer: str):
    kb = row.kb
    if answer == "own":
        row.cloud = write(kb, note("Регламент", "A", "S"), crystal=row.lab, agent=SERVER, status="verified")
        done = actions.own(kb, ref(row.cloud), {}, agent=PERSON)
        row.mine, row.changeset = uuid.UUID(done["ref"].split(":", 1)[1]), done["changeset_id"]
        return
    row.paired()
    if answer == "none":
        return
    if answer == "update":
        rev, _ = row.cloud_change()
        row.changeset = take(kb, row.mine, rev)["changeset_id"]
    elif answer == "keep":
        rev, m = row.cloud_change()
        actions.keep(kb, ref(row.mine), {"with": str(rev)}, agent=PERSON)
        row.dropped.add(m)
    elif answer == "merge":
        row.my_change()
        rev, _ = row.cloud_change()
        row.changeset = merge_all(kb, row.mine, rev)[1]["changeset_id"]
    elif answer == "send":
        # a sent version writes nothing at home, so it has nothing to undo (the changeset of my edit is no action
        # about versions): the row «send, undo» is left out like «none, undo»
        now = row.my_change()
        store.answer(kb, row.facts().pair, "send", agent=PERSON, mine_before=now, mine_after=now,
                     proposal=uuid7())                       # as _sent writes it: the proposal waits on the server


def event_step(row: Row, event: str):
    kb = row.kb
    if event == "cloud edit":
        row.cloud_change()
    elif event == "own edit":
        row.my_change()
    elif event == "undo":
        if row.changeset is None:
            pytest.skip("nothing to undo after this answer")
        actions.undo(kb, {"changeset": str(row.changeset)}, agent=PERSON)
    elif event == "rebuilt server":
        row.lab, row.cloud = rebuild(kb, row.mine, head(kb, row.cloud)[2])


def check_state(row: Row, f):
    if f.own.status in store.RETIRED:
        return
    own, cloud = marks(head(row.kb, row.mine)[2]), marks(head(row.kb, row.cloud)[2])
    if cloud - own - row.dropped:          # another member's paragraph I do not have is offered
        assert f.state.kind not in (Kind.OWN_GOES_ON, Kind.SAME), (f.state, cloud - own)
    if own - cloud:                        # my paragraph the cloud does not have is never shown as taken
        assert f.state.kind not in (Kind.CLOUD_NEWER, Kind.SAME), (f.state, own - cloud)


def check_parent(row: Row, f):
    taken = store.taken_of(row.kb, f)
    if taken is None:
        return
    assert taken[0] in {d.wire for d in store.dots(row.kb, row.cloud)}
    # accepting is merge3(parent, main, mine): a paragraph of the parent that is not in my text would be taken out
    assert marks(taken[1]) <= marks(head(row.kb, row.mine)[2]), (marks(taken[1]), marks(head(row.kb, row.mine)[2]))


def check_merge(row: Row, f):
    if f.own.status in store.RETIRED or f.state.kind not in (Kind.CLOUD_NEWER, Kind.BOTH_CHANGED, Kind.UNKNOWN):
        return
    before = (marks(head(row.kb, row.mine)[2]) | marks(head(row.kb, row.cloud)[2])) - row.dropped
    preview, _ = merge_all(row.kb, row.mine, head(row.kb, row.cloud)[0])
    if preview["places"]:
        return                             # a place was shown: what goes is a choice
    assert before <= marks(head(row.kb, row.mine)[2]), before - marks(head(row.kb, row.mine)[2])


@pytest.mark.parametrize("finish", ["merge", "send preview"])
@pytest.mark.parametrize("event", ["cloud edit", "own edit", "undo", "rebuilt server"])
@pytest.mark.parametrize("answer", ["none", "update", "keep", "merge", "own", "send"])
def test_table_of_round_5(kb, answer, event, finish):
    row = Row(kb)
    answer_step(row, answer)
    event_step(row, event)
    f = row.facts()
    check_state(row, f)
    check_parent(row, f)
    if finish == "merge":
        check_merge(row, f)
        if f.state.kind in (Kind.CLOUD_NEWER, Kind.BOTH_CHANGED):
            check_parent(row, row.facts())
