"""Record versions, review round 4, the exchange part that lives in the store (versions-review-4.md, loss-r4-9).
The test fails without its fix."""
from datetime import datetime, timezone

import pytest

from amemo import db, review
from amemo.versions import actions, store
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


def note(text: str, body: str) -> dict:
    return {"kind": "note", "label": {"ru": text}, "summary_plain": {"ru": text}, "basis": "author",
            "body": {"ru": body}}


def wire(kb, revision):
    return kb.execute("SELECT coalesce(origin, id) FROM atom_revision WHERE id = %s", (revision,)).fetchone()[0]


def set_revision(kb, revision, **fields):
    kb.execute("ALTER TABLE atom_revision DISABLE TRIGGER atom_revision_immutable")
    try:
        # in one statement: review_state, reviewed_by and reviewed_at are checked together
        kb.execute("UPDATE atom_revision SET " + ", ".join(f"{name} = %s" for name in fields) + " WHERE id = %s",
                   (*fields.values(), revision))
    finally:
        kb.execute("ALTER TABLE atom_revision ENABLE TRIGGER atom_revision_immutable")


def newest(kb, atom):
    return kb.execute("SELECT id FROM atom_revision WHERE atom_id = %s ORDER BY n DESC LIMIT 1", (atom,)).fetchone()[0]


def facts_in(kb, mine, crystal):
    return next(f for f in store.record_facts(kb, mine) if f.pair.crystal == crystal)


def test_loss_r4_9_a_sent_version_merged_with_the_main_text_keeps_the_answered_text(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Стекло", "Толщина 6"), status="verified")
    cloud = twin(kb, mine, lab)
    c1 = head(kb, cloud)[0]
    c2 = cloud_edit(kb, cloud, {"body": {"ru": "Толщина 7"}})
    actions.keep(kb, f"atm:{mine}", {"with": str(c2)}, agent=PERSON)          # «Оставить мою»: SEEN = c2
    my_edit(kb, mine, {"body": {"ru": "Толщина 6\n\nАбзац X"}})
    now = head(kb, mine)[0]
    # the sent version p: my text, its parent c1 (TAKEN), waiting on the server
    write(kb, {**head(kb, cloud)[2], "body": {"ru": "Толщина 6\n\nАбзац X"}}, record_id=cloud, agent=PERSON,
          parents=[wire(kb, c1)])
    p = newest(kb, cloud)
    set_revision(kb, p, review_state="pending")
    store.answer(kb, facts_in(kb, mine, lab).pair, "send", agent=PERSON, mine_before=now, mine_after=now,
                 proposal=wire(kb, p))
    # a member accepts it and chooses the main text in the place: m = «7» + X, parents [c2, p]
    write(kb, {**head(kb, cloud)[2], "body": {"ru": "Толщина 7\n\nАбзац X"}}, record_id=cloud, agent=OTHER,
          parents=[wire(kb, c2), wire(kb, p)])
    set_revision(kb, p, review_state="accepted", reviewed_by=OTHER, reviewed_at=datetime.now(timezone.utc))
    f = facts_in(kb, mine, lab)                                    # reading: the same as settle writes
    assert f.state.kind != Kind.CLOUD_NEWER, f.state
    assert str(f.base_revision) == str(wire(kb, c2))
    store.settle(kb, crystal=lab)                                  # the exchange: settle_sent
    f = facts_in(kb, mine, lab)
    assert f.state.kind != Kind.CLOUD_NEWER, f.state
    assert str(f.base_revision) == str(wire(kb, c2))
    assert str(store.taken_of(kb, f)[0]) == str(wire(kb, p))
    assert f.last.answer == "same"
