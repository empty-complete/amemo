"""The tag pool (filters of the map and the records list): every tag a person writes is reachable — the newest first
with order=recent, any tag by its beginning, and #tags of a thought delivered from a draft file land in its tags."""
import json
from pathlib import Path

import pytest

from amemo import api, crystals, db, drafts

OWNER = "person:ann"
VAULT = "base-a"
ID1 = "0" * 31 + "1"


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def note(text, tags):
    return [{"target": "atom", "payload": {"ref": "@n0", "kind": "note", "basis": "author", "label": {"ru": text},
                                           "summary_plain": {"ru": text}, "body": {"ru": text}, "tags": tags}}]


def test_a_new_tag_is_first_among_the_recent_and_found_by_its_beginning(kb, store, docs):
    # more tags than one list holds, each used twice; then a new tag, once
    old = [f"старый{i:02d}" for i in range(api.TAGS_LIMIT + 5)]
    api.submit(kb, store, docs, agent=OWNER, proposals=note("Старая мысль", old))
    api.submit(kb, store, docs, agent=OWNER, proposals=note("Ещё одна старая мысль", old))
    api.submit(kb, store, docs, agent=OWNER, proposals=note("Новая мысль", ["Новый"]))
    frequent = [t["tag"] for t in api.tag_counts(kb)]
    assert len(frequent) == api.TAGS_LIMIT and "Новый" not in frequent
    assert api.tag_counts(kb, order="recent", limit=3)[0] == {"tag": "Новый", "count": 1}
    assert api.tag_counts(kb, q="#нов") == [{"tag": "Новый", "count": 1}]
    with pytest.raises(api.BadRequest):
        api.tag_counts(kb, order="newest")


def test_hashtags_of_a_draft_reach_the_tags():
    text = "Мысль про #Работа и #работа, не #5, не a#b, [[Запись #x]] и #план-2027\n#конец"
    assert drafts.hashtags(text) == ["Работа", "план-2027", "конец"]
    payload = drafts.proposal({"id": ID1, "text": text, "slot": "ru", "about": None})[0]["payload"]
    assert payload["tags"] == ["Работа", "план-2027", "конец"]
    assert "tags" not in drafts.proposal({"id": ID1, "text": "Без тегов", "slot": "ru", "about": None})[0]["payload"]


def test_a_delivered_draft_counts_its_tags(kb, store, docs, tmp_path):
    drafts.save(tmp_path, {"id": ID1, "text": "Записал без сети #офлайн", "slot": "ru", "about": None}, vault=VAULT)
    report = drafts.deliver(kb, store, docs, tmp_path, agent=OWNER, vault=VAULT)
    assert report["delivered"] == [ID1]
    assert api.tag_counts(kb, q="офл") == [{"tag": "офлайн", "count": 1}]


SAMPLES = json.loads((Path(__file__).resolve().parents[1] / "web/src/features/write/hashtagSamples.json")
                     .read_text(encoding="utf-8"))["samples"]


@pytest.mark.parametrize("sample", SAMPLES, ids=[repr(s["text"])[:40] for s in SAMPLES])
def test_hashtags_read_what_the_editor_reads(sample):
    """The service and the editor (tokens.ts hashtagsOf, hashtags.test.ts) read the same tags from one list of
    texts: decomposed letters, [[…]]#x, #½, JavaScript's whitespace and case twins included."""
    assert drafts.hashtags(sample["text"]) == sample["tags"]


def test_the_pool_leaves_out_retired_records_and_other_crystals(kb, store, docs):
    """The map shows neither rejected, deprecated nor superseded records nor other crystals: their tags are not
    offered, and the count beside a tag is the number of records the map can show."""
    work = crystals.create(kb, "Работа", agent=OWNER)["id"]
    api.submit(kb, store, docs, agent=OWNER, proposals=note("Живая мысль", ["живой", "общий"]))
    for status in ("rejected", "deprecated", "superseded"):
        made = api.submit(kb, store, docs, agent=OWNER, proposals=note(f"Мысль {status}", [status, "общий"]))
        kb.execute("UPDATE atom SET status = %s WHERE id = %s", (status, made["records"][0]["record_id"]))
    api.submit(kb, store, docs, agent=OWNER, proposals=note("Рабочая мысль", ["рабочий"]), crystal=work)
    assert {t["tag"]: t["count"] for t in api.tag_counts(kb)} == {"живой": 1, "общий": 1, "рабочий": 1}
    assert api.tag_counts(kb, crystal=work) == [{"tag": "рабочий", "count": 1}]
    main = str(crystals.main_id(kb))
    assert {t["tag"] for t in api.tag_counts(kb, crystal=main, order="recent")} == {"живой", "общий"}
