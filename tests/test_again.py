"""«Перепроверить»: the second look at a record does not see what was chosen, corrects only what Catalyst chose himself,
and asks about the rest (amemo/catalyst/again.py)."""
import pytest

from amemo import api, db, records
from amemo.catalyst import marks, who
from requests_support import (OWNER, Model, body, head, links, make, named, open_marks, package, read, say,
                              settle_time, text, write)

CALL = "Анна прислала смету."
TAG = "Менять трос весной. Поставь тег опоры."


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    settle_time(monkeypatch)
    db.prepare(pg)
    return pg


@pytest.fixture
def two(kb):
    return [make(kb, "person", name) for name in ("Анна Белова", "Анна Ким")]


def means(name):
    """The model reads the bare name as this person."""
    return Model(lambda note, data: [say("person", "Анна", False, to=named(data, name, "people", "name"),
                                         name="Анна")] if "Анна" in note["text"] else [])


def tagger():
    return Model(lambda note, data: [say("tag", "Поставь тег опоры", name="опоры")]
                 if "Поставь тег опоры" in note["text"] else [])


def doubtful(kb, store, person):
    """A note where an older answer of the person chose one of two: he binds and wants to look again."""
    note = write(kb, store, CALL)
    crystal = kb.execute("SELECT crystal FROM atom WHERE id = %s", (note,)).fetchone()[0]
    who.learn(kb, crystal, who.key("Анна"), person, yes=True)
    assert read(kb, means("Анна Белова")) == 1
    assert about(kb, note) == [person] and open_marks(kb, note) == [("again", "Анна", "Анна", "catalyst")]
    return note


def about(kb, record):
    return [marks.requests_write._id(ref) for ref in head(kb, record)[1].get("about", [])]


def view(kb, record):
    return api.record(kb, f"atm:{record}", agent=OWNER)


def test_he_looks_blind_and_says_that_all_is_right(kb, store, two):
    acts = [say("person", "Анна Белова", False, name="Анна Белова"), say("tag", "Поставь тег опоры", name="опоры")]
    note = write(kb, store, "Менять трос весной, просит Анна Белова. Поставь тег опоры.")
    assert read(kb, Model(lambda n, data: acts)) == 1
    marks.again(kb, note)
    assert [(m["kind"], m["state"]) for m in view(kb, note)["marks"]] == [("again", "open")]
    model, before = Model(lambda n, data: acts), head(kb, note)
    assert read(kb, model) == 1 and head(kb, note) == before
    [seen] = model.seen
    assert seen["notes"][0]["text"].endswith("Поставь тег опоры.")                # the text he had read then
    assert not {"tags", "folder", "kind", "crystal", "new"} & set(seen["notes"][0])
    assert {p["name"] for p in seen["people"]} == {"Анна Белова", "Анна Ким"}
    assert [(m["kind"], m["state"]) for m in view(kb, note)["marks"]] == [("again", "same")]
    assert read(kb, model) == 0 and len(model.seen) == 1                          # there is no third look


def test_he_corrects_only_himself(kb, store, two):
    belova, kim = two
    note = doubtful(kb, store, belova)
    assert read(kb, means("Анна Ким")) == 1
    assert about(kb, note) == [kim] and open_marks(kb) == []
    assert kb.execute("SELECT count(*) FROM name_word").fetchone() == (1,)        # his choice teaches him nothing
    [act] = view(kb, note)["catalyst"]["acts"]
    assert act == {"do": "person", "ref": f"atm:{kim}", "label": "Анна Ким", "sure": True}
    # the person chose: another opinion is a question, and nothing changes meanwhile
    chosen = write(kb, store, "Анна звонила утром.", about=[f"atm:{belova}"])
    assert read(kb, means("Анна Ким")) == 1 and open_marks(kb) == []
    marks.again(kb, chosen)
    assert read(kb, means("Анна Ким")) == 1 and about(kb, chosen) == [belova]
    [mark] = view(kb, chosen)["marks"]
    assert (mark["kind"], [o["label"] for o in mark["options"]]) == ("which", ["Анна Белова", "Анна Ким"])


def test_another_link_takes_the_place_of_his(kb, store):
    first, bridge = make(kb, "note", "Расчёт опор"), make(kb, "note", "Расчёт опор моста")
    note = write(kb, store, "Менять трос весной. Свяжи с расчётом опор.")

    def to(name):
        return Model(lambda n, data: [say("link", "Свяжи с расчётом опор", to=named(data, name))])
    assert read(kb, to("Расчёт опор")) == 1 and links(kb, note) == {first}
    marks.again(kb, note)
    assert read(kb, to("Расчёт опор моста")) == 1
    assert links(kb, note) == {bridge} and text(kb, note) == "Менять трос весной."
    api.revert_changeset(kb, package(kb, note)[0], agent=OWNER)
    assert links(kb, note) == {first} and text(kb, note) == "Менять трос весной."


def test_what_the_person_took_back_stays_away(kb, store):
    note = write(kb, store, TAG)
    assert read(kb, tagger()) == 1
    api.revert_changeset(kb, package(kb, note)[0], agent=OWNER)
    marks.again(kb, note)
    assert read(kb, tagger()) == 1
    assert "tags" not in head(kb, note)[1] and text(kb, note) == TAG
    assert view(kb, note)["marks"][0]["state"] == "same"


def test_a_former_text_that_was_private_is_not_told(kb):
    one = records.commit(kb, [records.Item("atom", body("Купили сейф."))], agent=OWNER).revisions[0].record_id
    for later in ("Код от сейфа <private>1234</private>.", "Код от сейфа сменили."):
        records.commit(kb, [records.Item("atom", body(later), one)], agent=OWNER)
    marks.again(kb, one)
    model = Model()
    assert read(kb, model) == 1 and "1234" not in repr(model.seen)
    assert model.seen[0]["notes"][0]["former"] == "Купили сейф."


def test_after_two_looks_without_an_answer_the_person_decides(kb, store, two):
    note, calls = doubtful(kb, store, two[0]), []

    def silent(prompt, items):
        calls.append(items)
        return '{"notes": []}'
    assert [read(kb, silent) for _ in range(3)] == [0, 0, 0] and calls == [1, 1]
    assert open_marks(kb) == [("which", "Анна", "Анна", "catalyst")] and about(kb, note) == [two[0]]


def test_the_wish_of_the_person_goes_first(kb, store, two):
    marked = write(kb, store, "Звонил сторож.")
    read(kb, Model())
    doubtful(kb, store, two[0])
    marks.again(kb, marked)
    write(kb, store, TAG)
    model = Model()
    assert [read(kb, model) for _ in range(3)] == [1, 1, 1]
    assert [data["notes"][0]["text"] for data in model.seen] == ["Звонил сторож.", TAG, CALL]
