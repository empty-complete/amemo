"""The tag pool (filters of the map and the records list): every tag a person writes is reachable — the newest first
with order=recent, any tag by its beginning, and #tags of a thought delivered from a draft file land in its tags."""
import json
from pathlib import Path

import pytest

from amemo import api, crystals, db, drafts, titles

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
    # more tags than one list holds, each used twice; then a new tag, once, whose name sorts after all of them
    old = [f"старый{i:02d}" for i in range(api.TAGS_LIMIT + 5)]
    api.submit(kb, store, docs, agent=OWNER, proposals=note("Старая мысль", old))
    api.submit(kb, store, docs, agent=OWNER, proposals=note("Ещё одна старая мысль", old))
    api.submit(kb, store, docs, agent=OWNER, proposals=note("Новая мысль", ["яНовый"]))
    frequent = [t["tag"] for t in api.tag_counts(kb)]
    assert len(frequent) == api.TAGS_LIMIT and "яНовый" not in frequent
    assert api.tag_counts(kb, order="recent", limit=3) == [{"tag": "яНовый", "count": 1},
                                                           {"tag": "старый00", "count": 2},
                                                           {"tag": "старый01", "count": 2}]
    assert api.tag_counts(kb, q="#ЯНОВ") == [{"tag": "яНовый", "count": 1}]
    with pytest.raises(api.BadRequest):
        api.tag_counts(kb, order="newest")


def test_recent_follows_the_last_write_and_an_edit_brings_old_tags_back(kb, store, docs):
    first = api.submit(kb, store, docs, agent=OWNER, proposals=note("Первая мысль", ["альфа"]))
    api.submit(kb, store, docs, agent=OWNER, proposals=note("Вторая мысль", ["бета"]))
    api.submit(kb, store, docs, agent=OWNER, proposals=note("Третья мысль", ["гамма"]))
    assert [t["tag"] for t in api.tag_counts(kb, order="recent")] == ["гамма", "бета", "альфа"]
    payload = {**note("Первая мысль, правка", ["альфа"])[0]["payload"]}
    del payload["ref"]
    api.submit(kb, store, docs, agent=OWNER, proposals=[{"target": "atom", "record_id": first["records"][0]["record_id"],
                                                         "base_revision": 1, "payload": payload}])
    assert [t["tag"] for t in api.tag_counts(kb, order="recent")] == ["альфа", "гамма", "бета"]


def test_the_editor_payload_and_the_delivered_draft_are_one_batch(kb, store, docs):
    """The editor sends a thought with its #tags; the same draft delivered by the service at start is the same
    batch, so a re-send under the draft's key is a replay in either order, not 409 client_key_reused."""
    text = "Записал #Офлайн и [[Запись]]#не-тег"
    title = titles.title_of(text)                       # the payload QuickWrite.tsx builds, tags by hashtagsOf
    editor = [{"target": "atom", "payload": {"ref": "@n0", "kind": "note", "basis": "author", "label": {"ru": title},
                                             "summary_plain": {"ru": title}, "body": {"ru": text},
                                             "tags": ["Офлайн"]}}]
    first = api.submit(kb, store, docs, agent=OWNER, proposals=editor, client_key=drafts.key(ID1, text))
    again = api.submit(kb, store, docs, agent=OWNER, client_key=drafts.key(ID1, text),
                       proposals=drafts.proposal({"id": ID1, "text": text, "slot": "ru", "about": None}))
    assert again["replayed"] is True and again["records"][0]["ref"] == first["records"][0]["ref"]


def test_an_old_tag_written_again_comes_first_among_the_recent(kb, store, docs):
    api.submit(kb, store, docs, agent=OWNER, proposals=note("Первая мысль", ["альфа"]))
    api.submit(kb, store, docs, agent=OWNER, proposals=note("Вторая мысль", ["бета"]))
    api.submit(kb, store, docs, agent=OWNER, proposals=note("Третья мысль", ["альфа"]))
    assert [t["tag"] for t in api.tag_counts(kb, order="recent")] == ["альфа", "бета"]


def test_a_replay_with_the_pool_spelling_is_one_batch(kb, store, docs):
    """#офлайн typed beside the existing #Офлайн: the editor sends Офлайн (poolSpelling), the delivered draft with
    conn takes the same spelling, so the re-send is a replay."""
    api.submit(kb, store, docs, agent=OWNER, proposals=note("Старая мысль", ["Офлайн"]))
    text = "Записал #офлайн"
    title = titles.title_of(text)
    editor = [{"target": "atom", "payload": {"ref": "@n0", "kind": "note", "basis": "author", "label": {"ru": title},
                                             "summary_plain": {"ru": title}, "body": {"ru": text},
                                             "tags": ["Офлайн"]}}]
    first = api.submit(kb, store, docs, agent=OWNER, proposals=editor, client_key=drafts.key(ID1, text))
    draft = drafts.proposal({"id": ID1, "text": text, "slot": "ru", "about": None}, kb)
    assert draft[0]["payload"]["tags"] == ["Офлайн"]
    again = api.submit(kb, store, docs, agent=OWNER, client_key=drafts.key(ID1, text), proposals=draft)
    assert again["replayed"] is True and again["records"][0]["ref"] == first["records"][0]["ref"]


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


def test_a_delivered_draft_takes_the_spelling_the_pool_has(kb, store, docs, tmp_path):
    """#work typed beside the existing #Work is saved as Work, as the editor does at save (poolSpelling)."""
    api.submit(kb, store, docs, agent=OWNER, proposals=note("Рабочая мысль", ["Work"]))
    drafts.save(tmp_path, {"id": ID1, "text": "Созвон #work и #новый", "slot": "ru", "about": None}, vault=VAULT)
    assert drafts.deliver(kb, store, docs, tmp_path, agent=OWNER, vault=VAULT)["delivered"] == [ID1]
    assert {t["tag"]: t["count"] for t in api.tag_counts(kb)} == {"Work": 2, "новый": 1}
