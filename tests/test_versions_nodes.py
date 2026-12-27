"""What «Версии» say about each version (amemo/versions/view.py, 0.1.0a20): its shared id and short code, whether it is
a version for a reader at all, and how it came about."""
import uuid

import pytest

from amemo import api, db, merges, records, review
from amemo.versions import actions, view
from check_support import CHECK_PACK
from versions_support import cloud_crystal, cloud_edit, head, my_edit, twin, write

PERSON = "person:ann"


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_PACKS", str(CHECK_PACK))
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setattr(review, "AUDIT_RATE", 0.0)
    db.prepare(pg)
    return pg


def note(text: str, **extra) -> dict:
    return {"kind": "note", "label": {"ru": text}, "summary_plain": {"ru": text}, "basis": "author", **extra}


def ref(record_id) -> str:
    return f"atm:{record_id}"


def nodes(kb, record_id) -> dict[str, dict]:
    return {n["id"]: n for n in view.graph(kb, ref(record_id), agent=PERSON)["nodes"]}


def test_the_code_is_the_tail_of_the_shared_id_and_longer_while_two_are_equal():
    a, b, c = (uuid.UUID(f"0193b7c2-5e1a-7d40-9f2e-{tail}") for tail in
               ("0000a1abcdef", "0000b1abcdef", "00000000beef"))
    assert view.codes([a, b, c, a]) == {a: "a1abcdef", b: "b1abcdef", c: "000beef"}


def test_only_an_equal_text_written_by_the_program_is_technical(kb):
    """Both halves are needed: a change by the program is a version, an equal save of a person too, and a join by the
    Catalyst always."""
    mine = write(kb, note("Насос"), status="verified")

    def saved(agent: str, body: dict) -> str:
        done = records.commit(kb, [records.Item("atom", body, mine, checkpoint=True)], agent=agent)
        return str(done.revisions[0].revision_id)

    same = head(kb, mine)[2]
    equal = {agent: saved(agent, same) for agent in (PERSON, merges.CATALYST, "model:amemo-sync")}
    changed = saved("model:amemo-enrichment", {**same, "tags": ["насос"]})
    shown = nodes(kb, mine)
    assert [key for key, n in shown.items() if "technical" in n] == [equal["model:amemo-sync"]]
    assert shown[equal["model:amemo-sync"]]["technical"] is True and "event" not in shown[changed]
    assert len(shown) == 5 and api.record(kb, ref(mine))["version_count"] == 4


def test_every_version_has_its_shared_id_and_says_how_it_came_about(kb):
    lab = cloud_crystal(kb)
    mine = write(kb, note("Порядок обхода"), status="verified")
    cloud = twin(kb, mine, lab)
    first = head(kb, mine)[0]
    there = cloud_edit(kb, cloud, {"summary_plain": {"ru": "Обход по часовой стрелке"}})
    typed = my_edit(kb, mine, {"tags": ["обход"]})
    actions.take(kb, ref(mine), {"revision": str(there), "head": str(typed)}, agent=PERSON)
    taken = head(kb, mine)[0]
    actions.take(kb, ref(mine), {"revision": str(typed), "head": str(taken)}, agent=PERSON)
    back = head(kb, mine)[0]
    later = cloud_edit(kb, cloud, {"tags": ["стрелка"]})
    preview = actions.merge_preview(kb, ref(mine), {"with": str(later)}, agent=PERSON)
    actions.merge(kb, ref(mine), {"with": str(later), "heads": preview["heads"], "choices": [],
                                  "digest": preview["result"]["digest"]}, agent=PERSON)
    joined = head(kb, mine)[0]

    shown = nodes(kb, mine)
    [published] = [key for key, n in shown.items() if n["line"] != "mine" and n["n"] == 1]
    assert {key: n["event"] for key, n in shown.items() if "event" in n} == {
        str(first): {"kind": "created"}, published: {"kind": "created"},
        str(taken): {"kind": "taken", "who": shown[str(there)]["who"]},
        str(back): {"kind": "restored", "from": {"id": str(typed), "at": shown[str(typed)]["at"]}},
        str(joined): {"kind": "merge"}}
    # the published text is my first revision on the server: one shared id, one code; every other code is its own
    assert shown[published]["wire"] == shown[str(first)]["wire"] == str(first)
    assert shown[published]["code"] == shown[str(first)]["code"]
    assert all(uuid.UUID(n["wire"]).hex.endswith(n["code"]) and len(n["code"]) >= 7 for n in shown.values())
    assert len({n["code"] for n in shown.values()}) == len(shown) - 1
    record = api.record(kb, ref(mine), agent=PERSON)
    assert record["version_count"] == record["versions"]["count"] == len(shown) == 8


def test_a_join_of_two_records_is_named_as_one(kb):
    keep = write(kb, note("Насос", tags=["вода"]), status="verified")
    gone = write(kb, note("Насос", tags=["обход"]), status="verified")
    merges.merge(kb, keep, gone, agent=PERSON)
    assert nodes(kb, keep)[str(head(kb, keep)[0])]["event"] == {"kind": "merge"}


def test_an_address_names_a_version_by_its_shared_id_or_the_tail_of_it(kb):
    """A cloud revision has another id on every computer: a link carries the shared one."""
    lab = cloud_crystal(kb)
    mine = write(kb, note("Порядок обхода"), status="verified")
    cloud = twin(kb, mine, lab)
    first, there = head(kb, mine)[0], cloud_edit(kb, cloud, {"tags": ["стрелка"]})
    shared = uuid.UUID(int=there.int ^ 1)              # the id of this revision on the server and other computers
    kb.execute("ALTER TABLE atom_revision DISABLE TRIGGER atom_revision_immutable")
    kb.execute("UPDATE atom_revision SET origin = %s WHERE id = %s", (shared, there))
    kb.execute("ALTER TABLE atom_revision ENABLE TRIGGER atom_revision_immutable")

    def named(**where) -> dict:
        shown = view.graph(kb, ref(mine), agent=PERSON, limit=1, **where)
        assert shown["shown"] == (shown["wanted"]["id"] or str(first))
        assert shown["wanted"]["id"] in (None, *(n["id"] for n in shown["nodes"]))
        return shown["wanted"]

    for name in (str(there), str(shared), shared.hex, shared.hex[-7:], shared.hex[-12:].upper()):
        assert named(at=name) == named(revision=name) == {"revision": name, "id": str(there), "found": True}
    # the published text stands on both lines under one shared id: the opened record is meant
    assert named(at=first.hex[-8:])["id"] == str(first) and named(revision="1")["id"] == str(first)
    # too short, unknown and garbage: said, nothing is guessed
    for name in (shared.hex[-6:], "f" * 32, "abcdefg1"):
        assert named(at=name) == {"revision": name, "id": None, "found": False}


def test_a_tail_that_fits_two_versions_names_none():
    dots = [{"id": f"{i}", "wire": str(uuid.UUID(f"0193b7c2-5e1a-7d40-9f2e-0000{i}1abcdef")), "line": "mine", "n": i}
            for i in (1, 2)]
    assert view._wanted(dots, "1abcdef", "mine") is None and view._wanted(dots, "21abcdef", "mine") == "2"
