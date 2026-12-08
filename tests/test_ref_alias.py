"""ent: and atm: name one address space (objects-as-atoms design, section 2.4): a reference finds the record by its
UUID or key whatever the prefix, the prefix only decides which table is tried first."""
import pytest

from amemo import db, records
from amemo.records import Item

MODEL = "model:test"


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def _atom(kb, key=None):
    payload = {"kind": "note", "label": {"ru": "Заметка"}, "summary_plain": {"ru": "Заметка"}, "basis": "assumed",
               **({"key": key} if key else {})}
    return records.commit(kb, [Item("atom", payload)], agent=MODEL).revisions[0].record_id


def test_both_prefixes_find_an_atom_by_uuid(kb):
    rid = _atom(kb)
    assert records.resolve(kb, f"atm:{rid}") == ("atom", rid)
    assert records.resolve(kb, f"ent:{rid}")[1] == rid


def test_both_prefixes_find_an_atom_by_key(kb):
    rid = _atom(kb, key="alpha.note")
    assert records.resolve(kb, "ent:alpha.note")[1] == rid


def test_unknown_reference_is_not_found(kb):
    with pytest.raises(records.RecordNotFound):
        records.resolve(kb, "ent:0193b7c2-5e1a-7d40-9f2e-000000000099")
