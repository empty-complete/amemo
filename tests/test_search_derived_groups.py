"""Ordinary search folds an original and its derived parts into one group (personal memory spec §4, «Расщепление»):
scope and permissions first, then the fold; items stay a flat ranked list, so raw clients keep working. A parent or
sibling outside the result is never named by a hit."""
import pytest

from amemo import api, db, derived, link_review, records
from amemo.records import Item

OWNER, MODEL = "person:owner", "model:writer"
TEXT = "Проверить крепление фасада. После испытания крепления сравнить два покрытия фасада."
V1 = "/api/v1"


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def note(kb, key, text, agent=OWNER):
    written = records.commit(kb, [Item("atom", {
        "ref": f"@{key}", "kind": "fact", "key": key, "label": {"ru": text[:60]}, "body": {"ru": text},
        "codes": []})], agent=agent)
    return written.refs[f"@{key}"]


def split(kb, parent, agent=OWNER):
    payload = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (parent.split(":", 1)[1],)).fetchone()[0]
    text = link_review.revision_text(payload)
    parts = []
    for quote in ("Проверить крепление фасада.", "После испытания крепления сравнить два покрытия фасада."):
        start = text.index(quote)
        parts.append({"start": start, "end": start + len(quote)})
    done = derived.split_apply(kb, parent, parts, agent=agent, revision=1)
    return done, [c["ref"] for c in done["children"]]


def by_ref(result):
    return {h["ref"]: h for h in result["items"]}


def test_parent_and_two_parts_fold_into_one_group_and_items_stay_flat(kb):
    parent = note(kb, "parent", TEXT)
    _, children = split(kb, parent)
    found = api.search(kb, "крепления фасада", agent=OWNER, owner=OWNER, provider=None, limit=20)
    hits = by_ref(found)
    assert {parent, *children} <= set(hits)                    # raw list: every match is still an item
    assert sorted(hits[parent]["parts"]) == sorted(children)
    assert all(hits[c]["part_of"] == parent for c in children)
    assert "part_of" not in hits[parent]


def test_mixed_authors_scope_first_and_no_parent_is_disclosed(kb):
    parent = note(kb, "parent", TEXT, agent=MODEL)            # an AI original split by the owner: parts are hers
    _, children = split(kb, parent)
    mine = by_ref(api.search(kb, "крепления фасада", agent=OWNER, owner=OWNER, author="mine", provider=None))
    assert set(mine) == set(children)
    assert all("part_of" not in h and "parts" not in h for h in mine.values())
    ai = by_ref(api.search(kb, "крепления фасада", agent=OWNER, owner=OWNER, author="ai", provider=None))
    assert set(ai) == {parent} and "parts" not in ai[parent]
    everything = by_ref(api.search(kb, "крепления фасада", agent=OWNER, owner=OWNER, provider=None))
    assert sorted(everything[parent]["parts"]) == sorted(children)
    assert everything[parent]["author"] == "agent" and {everything[c]["author"] for c in children} == {"owner"}


def test_a_withdrawn_split_does_not_group(kb):
    parent = note(kb, "parent", TEXT)
    done, children = split(kb, parent)
    derived.split_undo(kb, done["op_id"], agent=OWNER)
    found = by_ref(api.search(kb, "крепления фасада", agent=OWNER, owner=OWNER, provider=None,
                              status=["draft", "verified", "auto_verified", "needs_review", "deprecated"]))
    assert parent in found and "parts" not in found[parent]
    assert all("part_of" not in found[c] for c in children if c in found)


def test_http_search_carries_the_group(serve, pg):
    db.prepare(pg)
    parent = note(pg, "parent", TEXT, agent="person:ann")
    _, children = split(pg, parent, agent="person:ann")
    client = serve()
    got = client.get(f"{V1}/search", params={"q": "крепления фасада"})
    assert got.status_code == 200, got.text
    hits = by_ref(got.json())
    assert sorted(hits[parent]["parts"]) == sorted(children)
    assert {hits[c]["part_of"] for c in children} == {parent}
    mine = by_ref(client.get(f"{V1}/search", params={"q": "крепления фасада", "author": "ai"}).json())
    assert mine == {}
