"""records.revert — отмена пакета изменений целиком (приём ветки omnigraph: работу агента выбрасывают разом)
и её вызов через api: только человек. Отмена самой отмены — way_back.undo: возвращается ровно то, что она изменила."""
import uuid
from datetime import datetime, timezone

import pytest

import contract
from amemo import api, db, identity, link_review, lookup, needs, records, review, way_back
from amemo.ids import uuid7
from amemo.records import Item, commit
from test_recipes_graph_roles import published

MODEL = "model:writer"
PERSON = "person:owner"
OBJ_ID = uuid7()
OBJ = f"obj:{OBJ_ID}"
DIGEST = "sha256:" + "cd" * 32


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    pg.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'file', 'catalogue.pdf', now())",
               (OBJ_ID,))
    pg.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
               "VALUES (%s, 'file', 1, %s, 0, now())", (OBJ_ID, DIGEST))
    return pg


def part() -> dict:
    return {"ref": "@part", "kind": "artifact", "label": {"ru": "Кронштейн К-1"}}


def fact(ref="@a", label="Кронштейн К-1 держит 40 кг", about="@part") -> dict:
    return {"ref": ref, "kind": "fact", "label": {"ru": label}, "summary_plain": {"ru": label}, "about": [about],
            "sources": [{"object": OBJ, "object_version": 1, "digest": DIGEST, "quote": "Таблица 2",
                         "selectors": [{"type": "page", "value": "2"}]}]}


def edit(label: str, about: str) -> dict:
    return {k: v for k, v in fact(label=label, about=about).items() if k != "ref"}


def status(kb, ref: str) -> str:
    return kb.execute("SELECT status FROM atom WHERE id = %s", (ref.split(":", 1)[1],)).fetchone()[0]


def put_back(kb, batch, person: str = PERSON) -> dict:
    out = way_back.undo(needs.Call(kb, identity.ensure(kb, person), person), uuid.UUID(str(batch)))
    contract.component("RevertUndone", out)
    return out


def refused(kb, batch, person: str = PERSON) -> tuple:
    with pytest.raises(needs.NeedError) as e:
        put_back(kb, batch, person)
    return e.value.status, e.value.code, e.value.extra.get("skipped")


def whole(kb, *refs) -> list:
    """Each record as a person sees it: the status, the text, the questions about it and its links."""
    return [(kb.execute("SELECT a.status, c.content_hash FROM atom a JOIN atom_current c ON c.atom_id = a.id "
                        "WHERE a.id = %s", (ref.split(":", 1)[1],)).fetchone(),
             kb.execute("SELECT i.reason, r.content_hash FROM review_item i JOIN atom_revision r "
                        "ON r.id = i.atom_revision_id WHERE i.record_id = %s AND i.state = ANY(%s) ORDER BY 1, 2",
                        (ref.split(":", 1)[1], list(review.OPEN))).fetchall(),
             kb.execute("SELECT rel, src_atom, dst_atom, agent FROM link WHERE %s IN (src_atom, dst_atom) "
                        "AND retired_at IS NULL ORDER BY 1, 2, 3", (uuid.UUID(ref.split(":", 1)[1]),)).fetchall())
            for ref in refs]


def test_revert_retires_what_the_batch_created_and_its_links(kb):
    made = commit(kb, [Item("atom", part()), Item("atom", fact()), Item("atom", fact("@b", "Кронштейн К-1 на анкере"))],
                  [{"rel": "depends_on", "src": "@b", "dst": "@a"}], agent=MODEL)
    done = records.revert(kb, made.changeset_id, agent=PERSON)
    assert sorted(done["retired"]) == sorted(made.refs.values())
    assert done["restored"] == done["declined"] == done["skipped"] == [] and done["links"] == 1
    assert {status(kb, ref) for ref in made.refs.values()} == {"deprecated"}
    retired_by = kb.execute("SELECT retired_by FROM link WHERE changeset_id = %s", (made.changeset_id,)).fetchone()[0]
    assert retired_by == uuid.UUID(done["changeset_id"])
    agent, reason = kb.execute("SELECT agent, reason FROM changeset WHERE id = %s", (done["changeset_id"],)).fetchone()
    assert agent == PERSON and reason == f"revert of {made.changeset_id}"
    again = records.revert(kb, made.changeset_id, agent=PERSON)       # второй раз — уже выведено, ничего не трогает
    assert again["retired"] == [] and {s["why"] for s in again["skipped"]} == {"retired"}


def test_revert_of_an_edit_brings_back_the_previous_body_and_status(kb):
    first = commit(kb, [Item("atom", part()), Item("atom", fact())], agent=PERSON)
    ref = first.refs["@a"]
    records.set_status(kb, "atom", ref.split(":", 1)[1], "verified", agent=PERSON)
    before = lookup.get(kb, "atom", ref)["content_hash"]
    edited = commit(kb, [Item("atom", edit("Кронштейн К-1 держит 60 кг", first.refs["@part"]), ref.split(":", 1)[1],
                               status="needs_review")], agent=MODEL)
    assert status(kb, ref) == "needs_review"
    done = records.revert(kb, edited.changeset_id, agent="person:restorer")
    assert done["restored"] == [ref] and done["retired"] == []
    now = lookup.get(kb, "atom", ref)
    view = api.record(kb, ref)
    assert view["credit"]["writer"] == PERSON and view["agent"] == "person:restorer"
    assert view["credit"]["restored_from"] == str(first.revisions[1].revision_id)
    assert now["content_hash"] == before and now["revision"] == 3     # история не стёрта: возврат — новая ревизия
    assert status(kb, ref) == "verified"


def test_revert_leaves_a_record_changed_after_the_batch(kb):
    made = commit(kb, [Item("atom", part()), Item("atom", fact())], agent=MODEL)
    ref = made.refs["@a"]
    commit(kb, [Item("atom", edit("Кронштейн К-1 держит 50 кг", made.refs["@part"]), ref.split(":", 1)[1])],
           agent=PERSON)
    done = records.revert(kb, made.changeset_id, agent=PERSON)
    assert done["skipped"] == [{"ref": ref, "why": "changed_later"}]
    assert done["retired"] == [made.refs["@part"]]
    assert status(kb, ref) != "deprecated"


def test_revert_keeps_the_links_of_a_record_changed_later(kb):
    first = commit(kb, [Item("atom", part()), Item("atom", fact())], agent=PERSON)
    node = first.refs["@part"]
    made = commit(kb, [Item("atom", fact("@b", "Кронштейн К-1 на анкере", node))],
                  [{"rel": "see_also", "src": "@b", "dst": first.refs["@a"]}], agent=PERSON)
    ref = made.refs["@b"]
    commit(kb, [Item("atom", edit("Кронштейн К-1 на двух анкерах", node), ref.split(":", 1)[1])], agent=PERSON)
    before = whole(kb, ref)
    assert len(before[0][2]) == 1
    done = records.revert(kb, made.changeset_id, agent=PERSON)
    assert done["skipped"] == [{"ref": ref, "why": "changed_later"}]
    assert done["links"] == 0 and whole(kb, ref) == before


def test_revert_declines_a_revision_waiting_for_review(kb):
    first = commit(kb, [Item("atom", part()), Item("atom", fact())], agent=PERSON)
    ref = first.refs["@a"]
    pending = commit(kb, [Item("atom", edit("Кронштейн К-1 держит 70 кг", first.refs["@part"]), ref.split(":", 1)[1],
                                review_state="pending")], agent=MODEL)
    done = records.revert(kb, pending.changeset_id, agent=PERSON)
    assert done["declined"] == [ref]
    state = kb.execute("SELECT review_state FROM atom_revision WHERE id = %s",
                       (pending.revisions[0].revision_id,)).fetchone()[0]
    assert state == "declined"


def test_revert_refuses_unknown_and_rejected_batches_and_models(kb):
    with pytest.raises(records.RecordNotFound):
        records.revert(kb, uuid7(), agent=PERSON)
    rejected = records.reject(kb, agent=MODEL, check_report={"format": "amem.check/1"})
    with pytest.raises(records.RecordError, match="rejected by the check"):
        records.revert(kb, rejected, agent=PERSON)
    made = commit(kb, [Item("atom", part())], agent=MODEL)
    with pytest.raises(api.Forbidden):
        api.revert_changeset(kb, made.changeset_id, agent=MODEL)
    with pytest.raises(api.BadRequest):
        api.revert_changeset(kb, "not-a-uuid", agent=PERSON)
    assert api.revert_changeset(kb, str(made.changeset_id), agent=PERSON)["retired"] == [made.refs["@part"]]


# --- «Отменить» после отмены ---

def test_the_revert_is_undone_whole_and_both_can_be_repeated(kb):
    """The batch made a record with a link, wrote over a text and proposed another one that waits."""
    first = commit(kb, [Item("atom", part()), Item("atom", fact()), Item("atom", fact("@w", "Анкер держит 20 кг"))],
                   agent=PERSON)
    node, written, waits = (first.refs[r] for r in ("@part", "@a", "@w"))
    records.set_status(kb, "atom", written.split(":", 1)[1], "verified", agent=PERSON)
    made = commit(kb, [Item("atom", fact("@n", "Кронштейн К-1 на анкере", node)),
                       Item("atom", edit("Кронштейн К-1 держит 60 кг", node), written.split(":", 1)[1],
                            status="needs_review"),
                       Item("atom", edit("Анкер держит 25 кг", node), waits.split(":", 1)[1], review_state="pending")],
                  [{"rel": "depends_on", "src": "@n", "dst": written}], agent=MODEL)
    review.insert_item(kb, "atom", uuid.UUID(waits.split(":", 1)[1]), made.revisions[2].revision_id, "edit",
                       changeset_id=made.changeset_id, details={}, agent=MODEL, at=datetime.now(timezone.utc))
    refs = [node, made.refs["@n"], written, waits]
    before = whole(kb, *refs)
    assert refused(kb, made.changeset_id)[:2] == (404, "not_found")                 # nobody has reverted it yet
    for _ in range(2):
        done = api.revert_changeset(kb, made.changeset_id, agent=PERSON)
        contract.component("RevertResult", done)
        assert (done["retired"], done["restored"], done["declined"]) == ([refs[1]], [written], [waits])
        assert done["skipped"] == [] and done["links"] == 1 and done["undoable"] is True
        after = whole(kb, *refs)
        assert after[0] == before[0] and all(a != b for a, b in zip(after[1:], before[1:]))
        assert refused(kb, made.changeset_id, "person:other")[:2] == (404, "not_found")
        assert put_back(kb, made.changeset_id) == {"undone": 3, "links": 1, "skipped": []}
        assert whole(kb, *refs) == before
        assert refused(kb, made.changeset_id)[:2] == (409, "already_undone")


def test_what_was_changed_since_the_revert_stays_and_is_named(kb):
    made = commit(kb, [Item("atom", part()), Item("atom", fact()), Item("atom", fact("@b", "Кронштейн К-1 на анкере"))],
                  [{"rel": "depends_on", "src": "@b", "dst": "@a"}], agent=MODEL)
    node, a, b = (made.refs[r] for r in ("@part", "@a", "@b"))
    before = whole(kb, node, b)
    assert api.revert_changeset(kb, made.changeset_id, agent=PERSON)["undoable"] is True
    records.set_status(kb, "atom", a.split(":", 1)[1], "needs_review", agent=PERSON)  # taken back by hand meanwhile
    kept = whole(kb, a)
    moved = [{"ref": a, "code": "changed_since"}]
    assert put_back(kb, made.changeset_id) == {"undone": 2, "links": 0, "skipped": moved}
    assert whole(kb, a) == kept
    assert [w[0] for w in whole(kb, node, b)] == [w[0] for w in before] and whole(kb, b)[0][2] == []

    edited = commit(kb, [Item("atom", edit("Кронштейн К-1 держит 60 кг", node), a.split(":", 1)[1])], agent=MODEL)
    assert api.revert_changeset(kb, edited.changeset_id, agent=PERSON)["undoable"] is True
    commit(kb, [Item("atom", edit("Кронштейн К-1 держит 45 кг", node), a.split(":", 1)[1])], agent=PERSON)
    kept = whole(kb, a)
    assert [refused(kb, edited.changeset_id) for _ in range(2)] == [(409, "changed_since", moved)] * 2
    assert whole(kb, a) == kept


def test_a_link_of_catalyst_comes_back_with_his_decision(kb):
    """He linked the text the batch wrote: the link went with that text, and comes back over it."""
    first = commit(kb, [Item("atom", part()), Item("atom", fact()), Item("atom", fact("@o", "Анкер держит 40 кг"))],
                   agent=PERSON)
    a, other = first.refs["@a"], first.refs["@o"]
    made = commit(kb, [Item("atom", edit("Кронштейн К-1 держит 60 кг", first.refs["@part"]), a.split(":", 1)[1])],
                  agent=MODEL)
    commit(kb, [], [{"rel": "refines", "src": a, "dst": other}], agent=link_review.PUBLISHER)
    published(kb, a, other, "refines")
    kb.execute("UPDATE link_proposal SET src_revision = 2")

    def decision() -> tuple:
        return kb.execute("SELECT p.state, p.decided_at, p.src_revision = c.n, l.agent, l.retired_at IS NULL, "
                          "(SELECT count(*) FROM link x WHERE x.changeset_id = l.changeset_id) FROM link_proposal p "
                          "JOIN link l ON l.id = p.link_id JOIN atom_current c ON c.atom_id = p.src_atom").fetchone()
    before, now = whole(kb, a, other), decision()
    assert now[0] == "published" and now[2:] == (True, link_review.PUBLISHER, True, 1)
    assert api.revert_changeset(kb, made.changeset_id, agent=PERSON)["undoable"] is True
    assert decision()[0] == "stale" and whole(kb, other)[0][2] == []
    assert put_back(kb, made.changeset_id) == {"undone": 1, "links": 1, "skipped": []}
    assert whole(kb, a, other) == before and decision() == now
