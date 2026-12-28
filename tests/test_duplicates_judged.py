"""Doubles that Catalyst decides himself (a20): what the service must see besides his word, what forbids a join, how the
join leaves the words of a person alone, and the way back."""
import pytest

from amemo import db, merges
from amemo.link_review import PUBLISHER
from merge_support import OWNER, PERSON, active_links, link, put, retired_at, status


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def test_a_persons_link_wins_over_a_machine_link(kb):
    a, b, target = put(kb, OWNER), put(kb, OWNER), put(kb, {"kind": "project", "label": {"ru": "Мост"}})
    machine, theirs = link(kb, "used_in", a, target, agent=PUBLISHER), link(kb, "used_in", b, target, agent=PERSON)

    def writers(record):
        return [r[0] for r in kb.execute("SELECT agent FROM link WHERE retired_at IS NULL AND rel = 'used_in' "
                                         "AND src_atom = %s", (record,))]

    done = merges.merge(kb, a, b, agent=PERSON)
    assert writers(a) == [PERSON] and retired_at(kb, machine) is not None and retired_at(kb, theirs) is not None
    assert [x["how"] for x in done["moved"]] == ["moved"]                # the answer keeps its three words
    merges.undo(kb, done["id"], agent=PERSON)
    assert (writers(a), writers(b)) == ([PUBLISHER], [PERSON])
    # the other way round the machine's own double goes, as before
    merges.merge(kb, b, a, agent=PERSON)
    assert writers(b) == [PERSON] and active_links(kb, a) == [("merged_into", a, b)] and status(kb, a) == "superseded"
