"""Whose words command Catalyst: only those the person typed here since he last read the note
(amemo/catalyst/requests.py)."""
import uuid
from datetime import datetime, timezone

import pytest

from amemo import crystals, db, drafts, folders, records, rights, text_signatures
from amemo.catalyst import marks, requests
from requests_support import (OWNER, Model, body, head, make, named, open_marks, read, say, settle_time, text,
                              write)

ASK = "Менять трос весной. Поставь тег опоры."
LONG = "Письмо подрядчика. " + "Пришли смету и график. " * 9


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    settle_time(monkeypatch)
    db.prepare(pg)
    return pg


def tagger():
    return Model(lambda note, data: [say("tag", "Поставь тег опоры", name="опоры")]
                 if "Поставь тег опоры" in note["text"] else [])


def left(kb, record):
    return kb.execute("SELECT n, left_there FROM note_read WHERE record = %s", (record,)).fetchone()


def test_typed_words_are_a_request(kb, store):
    note, model = write(kb, store, ASK), tagger()
    assert read(kb, model, asked_only=True) == 1
    assert head(kb, note)[1]["tags"] == ["опоры"] and text(kb, note) == "Менять трос весной."
    assert model.seen[0]["notes"][0]["text"] == ASK and "new" not in model.seen[0]["notes"][0]
    assert kb.execute("SELECT reading_since FROM maintenance_state").fetchone() == (None,)


def test_a_draft_from_another_window_is_typed_too(kb, store, tmp_path):
    key = "0b9f6a523f0e4a869a520d8f3a1c1111"
    drafts.save(tmp_path, {"id": key, "text": ASK, "state": "pending", "title": "", "kind": "note"}, vault="v")
    report = drafts.deliver(kb, store, None, tmp_path, agent=OWNER, vault="v")
    assert report["delivered"] == [key]
    assert read(kb, tagger()) == 1
    assert kb.execute("SELECT payload->'tags' FROM atom_current").fetchone() == (["опоры"],)


@pytest.mark.parametrize("more", [{"typed": False},
                                  {"typed": False, "agent": "model:writer", "basis": "assumed"}])
def test_a_text_that_came_another_way_commands_nothing(kb, store, more):
    """An import, a document, a program, the exchange: no package of the editor stands behind the words."""
    note, model = write(kb, store, ASK, **more), tagger()
    assert read(kb, model) == 0 and model.seen == []
    assert text(kb, note) == ASK


def test_a_pasted_piece_is_a_quotation(kb, store):
    pasted = f"{LONG}Поставь тег опоры."
    note = write(kb, store, f"Прислали: {pasted}", pasted=[[10, 10 + len(pasted)]])
    assert len(pasted) > 200 and read(kb, tagger()) == 1
    assert "tags" not in head(kb, note)[1] and text(kb, note).endswith(pasted)
    # a short paste is the person's word: the editor does not tell of it
    short = write(kb, store, ASK)
    assert read(kb, tagger()) == 1 and head(kb, short)[1]["tags"] == ["опоры"]


def test_a_pasted_letter_stays_one_when_the_note_is_saved_again(kb, store):
    """The editor tells of a paste only with the save it was made before."""
    letter = f"{LONG}Поставь тег опоры."
    note = write(kb, store, f"Прислали: {letter}", pasted=[[10, 10 + len(letter)]])
    edited = f"Вчера прислали: {letter.replace('смету', 'расчёт', 1)}"
    write(kb, store, edited, record=note)                                    # before he has read it
    assert read(kb, tagger()) == 1 and "tags" not in head(kb, note)[1]
    write(kb, store, edited, record=note, tags=["смета"])                    # and only a tag, then a second look
    assert read(kb, tagger()) == 0
    marks.again(kb, note)
    assert read(kb, tagger()) == 1 and head(kb, note)[1]["tags"] == ["смета"] and text(kb, note) == edited


def test_private_words_never_leave(kb, store):
    model = tagger()
    for more in ({"body": {"ru": f"{ASK} <private>Код 1234</private>"}}, {"scope": {"visibility": "private"}}):
        done = records.commit(kb, [records.Item("atom", {**body(ASK), **more})], agent=OWNER)
        text_signatures.written(kb, done.changeset_id, "author")
    assert read(kb, model) == 0 and model.seen == []
    # the service cuts a private piece out before it stores the note: the rest is a note like any other
    write(kb, store, "Осмотр в марте. Поставь тег опоры. <private>Код 1234</private>")
    assert read(kb, model) == 1 and "1234" not in repr(model.seen) and len(model.seen[0]["notes"]) == 1


def test_a_program_over_the_words_of_the_person(kb, store):
    """What a program wrote into the note is not the person's wish, also after the person edits the note again."""
    note = write(kb, store, "Менять трос весной.")
    assert read(kb, tagger()) == 1
    kb.execute("UPDATE atom SET status = 'draft' WHERE id = %s", (note,))
    records.commit(kb, [records.Item("atom", {**head(kb, note)[1], "body": {"ru": ASK}}, record_id=note)],
                   agent="model:writer")
    write(kb, store, f"{ASK} Купить крюк.", record=note)
    model = tagger()
    assert read(kb, model) == 1 and model.seen[0]["notes"][0]["new"] == ["Купить крюк."]
    assert "tags" not in head(kb, note)[1]


def test_the_same_verb_for_another_tag_is_a_new_request(kb, store):
    note = write(kb, store, "Трос, поставь тег опоры, менять.")
    assert read(kb, Model(lambda n, data: [say("tag", "поставь тег опоры", name="опоры")])) == 1
    assert text(kb, note) == "Трос, поставь тег опоры, менять."              # in the middle: the words stay
    write(kb, store, "Трос, поставь тег крюк, менять.", record=note)
    assert read(kb, Model(lambda n, data: [say("tag", "поставь тег крюк", name="крюк")])) == 1
    assert head(kb, note)[1]["tags"] == ["опоры", "крюк"]


def test_an_edit_of_the_place_does_not_hide_the_words(kb, store):
    """A kind or a folder chosen by hand before he read the note: the text is still the one that was typed."""
    from amemo import enrichment
    note = write(kb, store, ASK)
    enrichment.kind_set(kb, f"atm:{note}", "question", agent=OWNER, revision=1)
    assert read(kb, tagger()) == 1 and head(kb, note)[1]["tags"] == ["опоры"]


def version(text, hour, *, typed=False, follows=False):
    return requests.Version(datetime(2026, 12, 28, hour, tzinfo=timezone.utc), {"ru": text}, {"ru": text}, None,
                            typed, follows)


@pytest.mark.parametrize("over, foreign", [
    ([version("Трос. Поставь тег.", 5)], []),                                # a tag of a program
    ([version("Трос.", 6, follows=True), version("Трос. Поставь тег.", 5, follows=True)], []),
    ([version("Трос. Поставь тег.", 6), version("Чужое.", 5)], ["Чужое."]),  # a text of a program, taken back
])
def test_the_words_are_of_the_version_where_they_were_typed(over, foreign):
    typed, read = version("Трос. Поставь тег.", 4, typed=True), version("Трос.", 3)
    found = [*over, typed, read]
    assert requests.typed_in(found) is typed                                 # and of its day: «завтра» counts from it
    assert [old["ru"] for old in requests._olds(found)] == [*foreign, "Трос."]
    assert requests.typed_in([version("Чужое.", 5), typed, read]) is None


def test_an_answer_does_not_hide_the_words_he_has_not_read(kb, store):
    """The answer is a package of the person over the note where a new request still waits."""
    note = write(kb, store, "Тимур просил новый крюк.")
    assert read(kb, Model(lambda n, data: [say("person", "Тимур", False, name="Тимур")])) == 1
    write(kb, store, "Тимур просил новый крюк. Поставь тег опоры.", record=note)
    [mark] = kb.execute("SELECT id FROM note_mark WHERE closed_at IS NULL").fetchone()
    marks.answer(kb, mark, "new", agent=OWNER)
    assert head(kb, note)[0] == 3 and read(kb, tagger()) == 1
    assert head(kb, note)[1]["tags"] == ["опоры"] and text(kb, note) == "Тимур просил новый крюк."


def test_where_he_only_reads_he_says_so(kb, store):
    shut = uuid.UUID(crystals.create(kb, "Врач", agent=OWNER)["id"])
    kb.execute("INSERT INTO catalyst_policy_epoch(owner) VALUES (%s) ON CONFLICT DO NOTHING", (OWNER,))
    rights.choose(kb, OWNER, "catalyst", seen=rights.version(kb, OWNER), crystal=shut, mode="read")
    note = write(kb, store, ASK, crystal=shut)
    plain = write(kb, store, "Давление 120 на 80.", crystal=shut)
    model = tagger()
    assert read(kb, model) == 1 and len(model.seen[0]["notes"]) == 1         # the other one has nothing to ask
    assert head(kb, note)[0] == 1 and left(kb, note) == (1, [{"say": "Поставь тег опоры", "why": "rights"}])
    assert left(kb, plain) == (1, [])


def test_what_he_cannot_do_stays_with_one_line(kb, store):
    folders.create(kb, "Расчёты", agent=OWNER)
    note = write(kb, store, "Каталист, пришли это Анне. Положи в папку Опоры.")
    assert read(kb, Model(lambda n, data: [say("other", "Каталист, пришли это Анне"),
                                           say("folder", "Положи в папку Опоры", to=None, name="Опоры")])) == 1
    assert head(kb, note)[0] == 1 and open_marks(kb) == []
    assert left(kb, note)[1] == [{"say": "Каталист, пришли это Анне", "why": "unknown"},
                                 {"say": "Положи в папку Опоры", "why": "missing"}]


def test_a_name_nobody_has_is_one_question(kb, store):
    make(kb, "person", "Анна Белова")
    first, second = write(kb, store, "Вес 5 т, это Тимур сказал."), write(kb, store, "Тимур просил новый крюк.")
    third = write(kb, store, "Кажется, Анна обещала смету.")

    def acts(note, data):
        if "Анна" in note["text"]:
            return [say("person", "Анна", False, to=named(data, "Анна Белова", "people", "name"), name="Анна",
                        sure=False)]
        return [say("person", "Тимур", False, to=None, name="Тимур", sure=True)]
    assert read(kb, Model(acts)) == 3
    assert open_marks(kb, first) == open_marks(kb, second) == [("who", "Тимур", "Тимур", "catalyst")]
    # bound, and he looks at it again: he was not sure
    assert open_marks(kb, third) == [("again", "Анна", "Анна", "catalyst")] and len(head(kb, third)[1]["about"]) == 1


def test_a_wrong_answer_leaves_the_notes_unread(kb, store):
    write(kb, store, ASK)
    with pytest.raises(requests.BadAnswer):
        read(kb, lambda prompt, items: "Готово!")
    assert kb.execute("SELECT count(*) FROM note_read").fetchone() == (0,)
    assert kb.execute("SELECT reading_since FROM maintenance_state").fetchone() == (None,)
    # a note the answer leaves out waits too, and is not asked about twice in one work
    calls = []

    def silent(prompt, items):
        calls.append(items)
        return '{"notes": []}'
    assert read(kb, silent, turns=3) == 0 and calls == [1]
    assert read(kb, tagger()) == 1


def test_what_was_there_before_the_update_is_never_read(kb, store):
    note = write(kb, store, ASK)
    kb.execute("UPDATE maintenance_state SET requests_since = now() + interval '1 second'")
    model = tagger()
    assert read(kb, model) == 0 and model.seen == [] and text(kb, note) == ASK
    # an edit of it brings only the new words
    kb.execute("UPDATE maintenance_state SET requests_since = (SELECT recorded_at FROM atom_revision LIMIT 1)")
    write(kb, store, f"{ASK} Купить крюк.", record=note)
    assert read(kb, model) == 1 and model.seen[0]["notes"][0]["new"] == ["Купить крюк."]
    assert "tags" not in head(kb, note)[1]
