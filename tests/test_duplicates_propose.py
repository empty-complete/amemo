"""Признак 4: пару по смыслу предлагает Каталист своим прогоном (план 2026-12-15-amemo-duplicates, задача 14) —
пункт duplicate с фразой почему; объединяет только человек."""
import pytest

from amemo import api, db, duplicates
from maintenance_support import run_id
from merge_support import PERSON, put


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


class Run:
    def __init__(self, conn, role):
        self.role = role
        self.run_id = run_id(conn, role)


def test_a_pair_by_meaning_becomes_an_item_with_why(kb):
    a = put(kb, {"kind": "organization", "label": {"ru": "Газпромнефть"}})
    b = put(kb, {"kind": "organization", "label": {"ru": "ПАО «Газпром нефть»"}})
    why = "Both are the oil branch of Gazprom: one written as one word, one as two."
    done = api.duplicate_propose(kb, principal=Run(kb, "linker"), a=f"atm:{a}", b=f"atm:{b}", why=why)
    details = kb.execute("SELECT details FROM review_item WHERE id = %s", (done["item"],)).fetchone()[0]
    assert details["rule"] == "meaning" and details["why"] == why and details["pair"] == f"atm:{a}"


def test_only_a_linker_run_proposes(kb):
    a = put(kb, {"kind": "organization", "label": {"ru": "А"}})
    b = put(kb, {"kind": "organization", "label": {"ru": "Б"}})
    with pytest.raises(api.Forbidden):
        api.duplicate_propose(kb, principal=Run(kb, "reviewer"), a=f"atm:{a}", b=f"atm:{b}", why="x" * 20)
    with pytest.raises(api.RunCredentialRequired):
        api.duplicate_propose(kb, principal=None, a=f"atm:{a}", b=f"atm:{b}", why="x" * 20)


@pytest.mark.parametrize("case, code", [("kind", "duplicate_other_kind"), ("note", "duplicate_names_nothing"),
                                        ("distinct", "duplicate_distinct"), ("why", "duplicate_why")])
def test_refusals(kb, case, code):
    a = put(kb, {"kind": "organization", "label": {"ru": "А"}})
    other = {"kind": "person"} if case == "kind" else {"kind": "organization"}
    b = put(kb, {**other, "label": {"ru": "Б"}})
    if case == "note":
        a = put(kb, {"kind": "note", "label": {"ru": "А"}, "body": {"ru": "а"}})
        b = put(kb, {"kind": "note", "label": {"ru": "Б"}, "body": {"ru": "б"}})
    if case == "distinct":
        duplicates.mark_distinct(kb, a, b, agent=PERSON, reason="Two firms.")
    why = "short" if case == "why" else "They are one firm under two spellings."
    with pytest.raises(api.Conflict) as e:
        api.duplicate_propose(kb, principal=Run(kb, "linker"), a=f"atm:{a}", b=f"atm:{b}", why=why)
    assert e.value.code == code
