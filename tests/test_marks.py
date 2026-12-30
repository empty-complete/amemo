"""Catalyst asks at the record, the person answers with one press for every record that asks the same, and what they say
about a name is kept (amemo/catalyst/marks.py)."""
import pytest

from amemo import api, crystals, db, duplicates
from amemo.catalyst import marks, who
from amemo.ids import uuid7
from maintenance_support import cloud
from requests_support import OWNER, Model, head, links, make, named, open_marks, read, say, settle_time, text, write


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    settle_time(monkeypatch)
    db.prepare(pg)
    return pg


def names(*known):
    """The model finds these names wherever they stand, and never knows whom they mean."""
    return Model(lambda note, data: [say("person", n, False, name=n) for n in known if n in note["text"]])


def asked(kb, record):
    return kb.execute("SELECT id FROM note_mark WHERE record = %s AND closed_at IS NULL", (record,)).fetchone()[0]


def about(kb, record):
    return head(kb, record)[1].get("about")


def status(kb, record):
    return kb.execute("SELECT status FROM atom WHERE id = %s", (record,)).fetchone()[0]


def view(kb, record):
    return api.record(kb, f"atm:{record}", agent=OWNER)


def test_one_answer_holds_for_every_record_that_asks_the_same(kb, store):
    notes = [write(kb, store, f"Тимур прислал смету номер {i}.") for i in range(4)]
    assert read(kb, names("Тимур")) == 4
    assert open_marks(kb) == [("who", "Тимур", "Тимур", "catalyst")] * 4
    [mark] = view(kb, notes[2])["marks"]
    assert (mark["kind"], mark["name"], mark["options"]) == ("who", "Тимур", [])
    assert "marks" not in api.record(kb, f"atm:{notes[2]}")                       # a program is not told
    assert marks.asking(kb, notes) == set(notes)

    done = marks.answer(kb, asked(kb, notes[2]), "new", agent=OWNER)
    [(person, label)] = kb.execute("SELECT a.id, c.payload->'label' FROM atom a JOIN atom_current c "
                                   "ON c.atom_id = a.id WHERE a.kind = 'person'").fetchall()
    assert done["records"] == 4 and label == {"ru": "Тимур"}
    assert [about(kb, n) for n in notes] == [[f"atm:{person}"]] * 4 and open_marks(kb) == []
    assert kb.execute("SELECT agent FROM changeset WHERE id = %s", (done["changeset"],)).fetchone() == (OWNER,)
    with pytest.raises(api.Conflict):
        marks.answer(kb, kb.execute("SELECT min(id::text)::uuid FROM note_mark").fetchone()[0], "new", agent=OWNER)

    api.revert_changeset(kb, done["changeset"], agent=OWNER)
    assert [about(kb, n) for n in notes] == [None] * 4 and len(open_marks(kb)) == 4
    assert status(kb, person) == "deprecated" and kb.execute("SELECT count(*) FROM name_word").fetchone() == (0,)


def test_a_word_that_is_nobody_is_never_asked_about_again(kb, store):
    note = write(kb, store, "Барсик опять на столе.")
    read(kb, names("Барсик"))
    done = marks.answer(kb, asked(kb, note), "not_person", agent=OWNER)
    write(kb, store, "Барсик ушёл гулять.")
    assert read(kb, names("Барсик")) == 1 and open_marks(kb) == [] and about(kb, note) is None
    api.revert_changeset(kb, done["changeset"], agent=OWNER)
    assert open_marks(kb) == [("who", "Барсик", "Барсик", "catalyst")]


def test_a_question_closes_itself(kb, store):
    gone, found = write(kb, store, "Тимур прислал смету."), write(kb, store, "Звонила Анна.")
    read(kb, names("Тимур", "Анна"))
    write(kb, store, "Смету прислали.", record=gone)
    assert "marks" not in view(kb, gone) and marks.asking(kb, [gone, found]) == {found}     # before any pass
    anna = make(kb, "person", "Анна Белова")
    read(kb, Model())
    assert open_marks(kb) == [] and about(kb, gone) is None and about(kb, found) == [f"atm:{anna}"]
    [act] = view(kb, found)["catalyst"]["acts"]                                             # his own package, his line
    assert act == {"do": "person", "ref": f"atm:{anna}", "label": "Анна Белова", "sure": True}


def test_a_question_that_closes_itself_hides_no_new_request(kb, store):
    """His own package comes over an edit that he has not read yet."""
    note = write(kb, store, "Тимур прислал смету.")
    read(kb, names("Тимур"))
    timur = make(kb, "person", "Тимур")
    write(kb, store, "Тимур прислал смету. Поставь тег опоры.", record=note)
    assert read(kb, Model(lambda n, data: [say("tag", "Поставь тег опоры", name="опоры")])) == 1
    assert open_marks(kb) == [] and about(kb, note) == [f"atm:{timur}"]
    assert head(kb, note)[1]["tags"] == ["опоры"] and text(kb, note) == "Тимур прислал смету."


def test_a_link_is_answered_and_its_words_leave(kb, store):
    make(kb, "note", "Расчёт опор")
    bridge = make(kb, "note", "Расчёт опор моста")
    note = write(kb, store, "Менять трос весной. Свяжи с расчётом опор.")
    read(kb, Model(lambda n, data: [say("link", "Свяжи с расчётом опор", name="расчётом опор", like=[
        named(data, "Расчёт опор"), named(data, "Расчёт опор моста")])]))
    [mark] = view(kb, note)["marks"]
    assert (mark["kind"], [o["label"] for o in mark["options"]]) == ("link", ["Расчёт опор", "Расчёт опор моста"])
    assert text(kb, note).endswith("Свяжи с расчётом опор.")
    done = marks.answer(kb, asked(kb, note), "bound", to=bridge, agent=OWNER)
    assert links(kb, note) == {bridge} and text(kb, note) == "Менять трос весной."
    api.revert_changeset(kb, done["changeset"], agent=OWNER)
    marks.answer(kb, asked(kb, note), "nothing", agent=OWNER)
    assert links(kb, note) == set() and text(kb, note).endswith("Свяжи с расчётом опор.") and open_marks(kb) == []


@pytest.mark.parametrize("by_hand", [True, False])
def test_a_correction_is_remembered(kb, store, by_hand):
    """In the form of the record, or in the menu of the name in his line."""
    wrong = make(kb, "person", "Анна Белова")
    note = write(kb, store, "Звонила Анна.")
    read(kb, names("Анна"))
    assert about(kb, note) == [f"atm:{wrong}"]
    right = make(kb, "person", "Анна Ким")
    if by_hand:
        write(kb, store, "Звонила Анна.", record=note, about=[f"atm:{right}"])
        read(kb, names("Анна"))
    else:
        marks.correct(kb, note, wrong, to=right, agent=OWNER)
    crystal = kb.execute("SELECT crystal FROM atom WHERE id = %s", (note,)).fetchone()[0]
    assert about(kb, note) == [f"atm:{right}"] and who.never_here(kb, note) == {wrong}
    assert who.said(kb, crystal, who.key("Анна")) == [(right, True), (wrong, False)]
    # after one «no» the bare name binds nobody by itself, the last answer stands first
    other = write(kb, store, "Анна прислала смету.")
    read(kb, names("Анна"))
    assert [o["label"] for o in view(kb, other)["marks"][0]["options"]] == ["Анна Ким", "Анна Белова"]


def test_a_new_person_who_is_there_is_taken_and_one_who_was_shown_is_not(kb, store):
    """Three roads to a second card of one person: nobody was shown, several were, the wrong one was bound."""
    notes = [write(kb, store, text) for text in ("Тимур прислал смету.", "Звонила Анна.", "Звонил Павел.")]
    annas = [make(kb, "person", name) for name in ("Анна Белова", "Анна Ким")]
    pavel = make(kb, "person", "Павел Лис")
    read(kb, names("Тимур", "Анна", "Павел"))
    timur = make(kb, "person", "Тимур Ким", crystal=crystals.create(kb, "Дом", agent=OWNER)["id"])

    done = marks.answer(kb, asked(kb, notes[0]), "new", name="Тимур Ким", agent=OWNER)
    assert done["to"] == {"ref": f"atm:{timur}", "label": "Тимур Ким"} and about(kb, notes[0]) == [f"atm:{timur}"]

    assert "to" not in marks.answer(kb, asked(kb, notes[1]), "new", name="Анна Ким", agent=OWNER)
    marks.correct(kb, notes[2], pavel, name="Павел Лис", agent=OWNER)
    for note, known in ((notes[1], annas), (notes[2], [pavel])):
        [ref] = about(kb, note)
        assert ref[4:] not in map(str, known) and all(duplicates.decided_distinct(kb, ref[4:], one) for one in known)


def test_a_new_person_is_parted_from_no_cloud_copy_and_from_nobody_who_is_gone(kb, store):
    """The mark would hold the copy here after its crystal is turned off, and the options of a question outlive the
    records that go with it."""
    copies = [make(kb, "person", name) for name in ("Анна Белова", "Анна Ким", "Павел Лис")]
    cloud(kb, *(f"atm:{one}" for one in copies))
    anna, pavel = [write(kb, store, text) for text in ("Звонила Анна.", "Звонил Павел.")]
    read(kb, names("Анна", "Павел"))
    assert {o["ref"] for o in view(kb, anna)["marks"][0]["options"]} == {f"atm:{one}" for one in copies[:2]}
    assert about(kb, pavel) == [f"atm:{copies[2]}"]
    kb.execute("UPDATE note_mark SET options = options || %s::uuid", (uuid7(),))

    marks.answer(kb, asked(kb, anna), "new", name="Анна Лис", agent=OWNER)
    marks.correct(kb, pavel, copies[2], name="Павел Лис", agent=OWNER)
    for note in (anna, pavel):
        [ref] = about(kb, note)
        assert ref[4:] not in map(str, copies)
    assert kb.execute("SELECT count(*) FROM distinct_pair").fetchone() == (0,)


def test_nobody_answers_for_a_record_of_another_kind(kb, store):
    note = write(kb, store, "Тимур прислал смету.")
    read(kb, names("Тимур"))
    with pytest.raises(api.BadRequest):
        marks.answer(kb, asked(kb, note), "bound", to=make(kb, "note", "Смета"), agent=OWNER)
    with pytest.raises(api.BadRequest):
        marks.answer(kb, asked(kb, note), "nothing", agent=OWNER)
    assert len(open_marks(kb)) == 1
