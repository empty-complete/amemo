"""The room of a shared text (spec 2026-12-24-amemo-live-editing-design, «Комната», «Правки», «Личное», «Времена»):
the shared samples give one text, random editors with losses and a restart end with one text and no lost word,
nobody writes letters in another's name, a document that comes back adds each letter once, and a room without people
is closed after 15 minutes by the test clock.
No database: amemo/live_room.py and the Hub of amemo/live.py are pure."""
import json
import random
from pathlib import Path

import pycrdt
import pytest

from amemo import live, live_room

SAMPLES = json.loads((Path(__file__).parents[1] / "web/src/features/live/liveSamples.json").read_text("utf-8"))
RECORD = "11111111-1111-7111-8111-111111111111"
BASE = {"id": "22222222-2222-7222-8222-222222222222", "n": 3,
        "payload": {"kind": "fact", "label": {"ru": "Мачта"}, "body": {"ru": ""}}}
ORIGIN = "99999999-9999-7999-8999-999999999999"


class Editor:
    """An editor of the app, as Yjs is in the browser: its own document and client id; changes go out as updates."""

    def __init__(self, client: int):
        self.client = client
        self.doc = pycrdt.Doc(client_id=client)
        self.text = pycrdt.Text()
        self.doc[live_room.TEXT] = self.text

    def take(self, update: bytes) -> None:
        self.doc.apply_update(update)

    def edit(self, at: int, remove: int, insert: str) -> bytes:
        old = str(self.text)
        state = self.doc.get_state()
        start, stop = live_room._offset(old, at), live_room._offset(old, at + remove)
        with self.doc.transaction():
            if stop > start:
                del self.text[start:stop]
            if insert:
                self.text.insert(start, insert)
        return self.doc.get_update(state)

    def __str__(self):
        return str(self.text)


def _room(text: str = "", now: float = 0.0) -> live_room.Room:
    payload = {**BASE["payload"], "body": {"ru": text}}
    return live_room.Room(RECORD, {**BASE, "payload": payload}, payload, "ru", now)


def _in(room: live_room.Room, uid: str, conn: str, client: int) -> Editor:
    room.join(uid, uid.capitalize(), conn, client)
    editor = Editor(client)
    editor.take(room.doc.get_update())
    return editor


@pytest.mark.parametrize("sample", SAMPLES["samples"], ids=[s["name"] for s in SAMPLES["samples"]])
def test_the_shared_samples_give_one_text(sample):
    room = _room("")                                       # a room made from a text has \n alone (lines)
    anna = _in(room, "anna", "c1", 101)
    boris = _in(room, "boris", "c2", 102)
    boris.take(room.change("c1", anna.edit(0, 0, sample["start"])))
    if sample.get("private"):
        with pytest.raises(live_room.Refused) as e:
            for at, remove, insert in sample["edits"]:
                room.change("c1", anna.edit(at, remove, insert))
        assert e.value.code == "private_mark" and not live_room.private.marked(str(room.text))
        return
    for at, remove, insert in sample["edits"]:
        sent = room.change("c1", anna.edit(at, remove, insert))
        boris.take(sent)
    assert str(room.text) == str(anna) == str(boris) == sample["result"]
    assert len(room.marks) == len(sample["result"])


def test_random_editors_with_losses_and_a_restart_end_with_one_text_and_no_lost_word():
    rng = random.Random(812)
    words = ["ветер", "😀", "за́мок", "line\r\n", "Ё", "датчик", " "]
    for run in range(12):
        room = _room("начало\r\n")
        count = rng.randint(3, 5)
        editors = [_in(room, f"p{i}", f"c{i}", 1000 + i) for i in range(count)]
        lost: dict[int, list[bytes]] = {i: [] for i in range(count)}      # updates an editor has not received yet
        typed = []
        for step in range(60):
            i = rng.randrange(count)
            e = editors[i]
            text = str(e)
            if text and rng.random() < 0.15:
                at = rng.randrange(len(text))
                update = e.edit(at, min(len(text) - at, rng.randint(1, 3)), "")
            else:
                word = rng.choice(words) + str(step)
                typed.append(word)
                update = e.edit(rng.randint(0, len(text)), 0, word)
            room.change(f"c{i}", update)
            for j in range(count):                 # the stream loses events now and then: they come later
                if j != i:
                    lost[j].append(update)
                    if rng.random() < 0.7:
                        for u in lost[j]:
                            editors[j].take(u)
                        lost[j].clear()
            if step == 30:                         # one editor restarts: a new document from its own last state
                k = rng.randrange(count)
                state = editors[k].doc.get_update()
                editors[k] = Editor(1000 + k)
                editors[k].take(state)
        for j in range(count):                     # back after the break: the whole room state
            editors[j].take(room.doc.get_update())
        texts = {str(e) for e in editors} | {str(room.text)}
        assert len(texts) == 1, f"run {run}: the texts differ"
        assert len(room.marks) == len(str(room.text))


OLD = {"kind": "fact", "label": {"ru": "Мачта"}, "description": {"ru": "Стоит.\nНа бетоне.", "en": "It stands."}}


def test_the_words_of_description_are_the_live_text_and_every_revision_is_read_so():
    """An older record: its words stood outside the shared text, and an edit there left them behind."""
    room = live_room.Room(RECORD, {**BASE, "payload": OLD}, *live_room.opened(OLD, "ru"), 0.0)
    assert str(room.text) == "Стоит.\nНа бетоне."
    anna = _in(room, "anna", "c1", 101)
    room.change("c1", anna.edit(5, 0, " крепко"))
    # two saves of an app that leaves the words in description
    tagged = OLD | {"tags": ["мачта"]}
    room.merge_in(tagged, OLD, live_room.BASE, revision=4)
    room.merge_in(tagged | {"description": {"ru": "Стоит.\nНа сваях.", "en": "It stands."}}, tagged, live_room.BASE,
                  revision=5)
    assert not room.left and room.payload() == {
        "kind": "fact", "label": OLD["label"], "tags": ["мачта"],
        "body": {"ru": "Стоит крепко.\nНа сваях.", "en": "It stands."}}


def test_an_app_that_shows_no_text_names_another_language_than_the_words_have():
    assert live_room.opened({"description": {"ru": "Стоит."}}, "en") == ({"body": {"ru": "Стоит."}}, "ru")
    assert live_room.opened(BASE["payload"], "en")[1] == "en"             # an empty text begins where it is typed


def test_a_copy_of_an_older_room_keeps_description_beside_its_text():
    doc, text = live_room._document()
    text.insert(0, "Проверена.")
    made = [live_room.Room.again(RECORD, {**BASE, "payload": OLD}, doc.get_update(), fields, "ru", 0.0, key="k",
                                 origin=ORIGIN) for fields in (OLD, {k: OLD[k] for k in ("kind", "label")})]
    assert [str(room.text) for room in made] == ["Проверена."] * 2
    assert made[0].fields["description"] == OLD["description"] and "description" not in made[1].fields


def test_a_word_typed_during_a_break_is_not_lost():
    room = _room("Мачта стоит.")
    anna, boris = _in(room, "anna", "c1", 1), _in(room, "boris", "c2", 2)
    offline = boris.edit(12, 0, " Проверено.")                # Boris types while his stream is broken
    room.change("c1", anna.edit(0, 0, "Северная "))
    boris.take(room.doc.get_update())                         # back: the room state
    room.change("c2", offline)                                # and his update is sent again
    anna.take(offline)
    assert str(room.text) == str(anna) == str(boris) == "Северная Мачта стоит. Проверено."


def test_nobody_writes_letters_in_another_name():
    room = _room("текст")
    _in(room, "anna", "c1", 1)
    boris = _in(room, "boris", "c2", 2)
    forged = boris.edit(0, 0, "чужое ")
    with pytest.raises(live_room.Refused) as e:
        room.change("c1", forged)                             # Anna's stream sends letters of Boris's client
    assert e.value.code == "bad_change" and str(room.text) == "текст"
    with pytest.raises(live_room.Refused) as e:
        room.join("anna", "Анна", "c3", 2)
    assert e.value.code == "client_taken"


def test_whose_letters_typed_and_erased_is_not_named():
    room = _room("база")
    anna, boris = _in(room, "anna", "c1", 1), _in(room, "boris", "c2", 2)
    room.change("c1", anna.edit(4, 0, " Анна"))
    boris.take(room.doc.get_update())
    room.change("c2", boris.edit(0, 0, "временно "))
    room.change("c2", boris.edit(0, 9, ""))                   # Boris typed and erased
    anna.take(room.doc.get_update())
    snap = room.freeze("c1", 0.0)
    assert snap.with_ == [] and snap.touched is False and snap.unknown is False
    room.change("c2", boris.edit(len(str(boris)), 0, "!"))
    snap = room.freeze("c1", 0.0)
    assert snap.with_ == ["boris"] and snap.touched


def test_a_text_that_comes_back_is_merged_and_its_letters_are_unknown():
    room = _room("первая\nвторая\n")
    _in(room, "anna", "c1", 1)
    update, left = room.merge_in({**BASE["payload"], "body": {"ru": "первая\nвставка\nвторая\n"}},
                                 {**BASE["payload"], "body": {"ru": "первая\nвторая\n"}}, live_room.UNKNOWN)
    assert str(room.text) == "первая\nвставка\nвторая\n" and left == []
    assert room.freeze("c1", 0.0).unknown is True
    editor = Editor(9)
    editor.take(room.doc.get_update())
    assert str(editor) == str(room.text)


def test_a_field_in_dispute_keeps_the_room_value_and_is_left():
    room = _room("текст")
    _in(room, "anna", "c1", 1)
    room.hold("c1", ["label"])
    room.set("c1", "label", {"ru": "Мачта северная"})
    _, left = room.merge_in({**BASE["payload"], "label": {"ru": "Мачта южная"}, "body": {"ru": "текст"}},
                            BASE["payload"], live_room.BASE, revision=4, by="boris", name="Борис")
    assert room.payload()["label"] == {"ru": "Мачта северная"} and left == ["label"]
    assert room.state()["left"] == [{"field": "label", "revision": 4, "by": "boris", "name": "Борис",
                                     "value": {"ru": "Мачта южная"}}]
    room.set("c1", "label", {"ru": "Мачта"})                  # the choice is an ordinary set: gone from left
    assert room.left == {}


def test_the_other_value_that_was_left_out_takes_back_nothing_else_of_the_field():
    """spec-28 live-2: a press on the other's value sets the whole field, so the value has what is not in dispute as
    the room has it: here the English title the room added."""
    room = _room("текст")
    _in(room, "anna", "c1", 1)
    room.hold("c1", ["label"])
    room.set("c1", "label", {"ru": "Мачта северная", "en": "North mast"})
    _, left = room.merge_in({**BASE["payload"], "label": {"ru": "Мачта южная"}, "tags": ["ветер"],
                             "body": {"ru": "текст"}}, BASE["payload"], live_room.BASE, revision=4, name="Борис")
    assert left == ["label"] and room.places()[0]["value"] == {"ru": "Мачта южная", "en": "North mast"}
    assert room.fields["tags"] == ["ветер"]                   # not in dispute: it is in the room, not left out


def test_fields_are_held_by_one_person_and_some_are_never_set():
    room = _room("т")
    _in(room, "anna", "c1", 1)
    _in(room, "boris", "c2", 2)
    room.hold("c1", ["tags"])
    with pytest.raises(live_room.Refused) as e:
        room.hold("c2", ["tags"])
    assert e.value.code == "held"
    with pytest.raises(live_room.Refused) as e:
        room.set("c2", "tags", ["x"])
    assert e.value.code == "held"
    with pytest.raises(live_room.Refused):
        room.set("c1", "kind", "norm")
    with pytest.raises(live_room.Refused) as e:
        room.set("c1", "tags", ["<private>x</private>"])
    assert e.value.code == "private_mark"
    room.leave("c1", 5.0)                                     # leaving frees the field
    room.hold("c2", ["tags"])


def test_a_value_the_editor_has_not_seen_is_not_written_over():
    """The answer to a hold comes over HTTP, the value another set before it comes as an event: between the two the
    editor would write over a value that is not on its screen yet."""
    room = _room("т")
    _in(room, "anna", "c1", 1)
    _in(room, "boris", "c2", 2)
    room.hold("c2", ["label"])
    room.set("c2", "label", {"ru": "Борино"}, 0)
    room.hold("c2", [])
    room.hold("c1", ["label", "tags"])
    with pytest.raises(live_room.Refused) as e:
        room.set("c1", "label", {"ru": "Аннино"}, room.version - 1)
    assert (e.value.status, e.value.code) == (409, "field_moved")
    room.set("c1", "tags", ["x"], room.version - 1)           # another field is not concerned
    room.set("c1", "label", {"ru": "Аннино"}, room.version)   # seen: her value stands
    room.set("c1", "label", {"ru": "Аннино 2"}, 0)            # her own one before it is no surprise
    outside = {"kind": "note", "label": {"ru": "Верино"}, "body": {"ru": "т"}}
    room.merge_in(outside, room.payload(), live_room.BASE, revision=4, by="v", name="Вера")
    with pytest.raises(live_room.Refused):
        room.set("c1", "label", {"ru": "Аннино 3"}, room.version - 1)
    room.set("c1", "label", {"ru": "Аннино 3"})               # an older app says nothing of what it has seen


# --- the Hub: question, entry, closing ---

class Principal:
    def __init__(self, person, token):
        self.person, self.token_id, self.agent_token = person, token, False


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def _hub():
    clock = Clock()
    hub = live.Hub(clock=clock, table=dict(live.TIMES))
    return hub, clock


def _stream(hub, person, token, role="member"):
    return hub.open(live.Who(person, person.capitalize(), role, token)), Principal(person, token)


def _based(text: str, **extra) -> dict:
    """What the route reads for a yes and room.resume: the current revision with this text, and share.base is it."""
    current = {**BASE, "payload": {**BASE["payload"], "body": {"ru": text}}, **extra}
    return {"current": current, "ancestor": current["payload"], "since": current["n"]}


def _typed(client: int, text: str) -> Editor:
    editor = Editor(client)
    editor.edit(0, 0, text)
    return editor


def _back(hub, stream, principal, into, editor, base=None, at=BASE["id"], **share):
    """room.resume, as the app sends it: the whole document of the editor. into — a Room, or (key, origin); at —
    share.base."""
    key, origin = into if isinstance(into, tuple) else (into.key, into.origin)
    return hub.message(stream.id, principal, {
        "type": "room.resume", "record": RECORD, "key": key, "origin": origin, "client": editor.client,
        "share": {"state": live_room.b64(editor.doc.get_update()), "base": at, "slot": "ru",
                  "fields": {"kind": "fact", "label": {"ru": "Мачта"}}, **share}}, base)


def _events(stream):
    out = []
    while not stream.queue.empty():
        event, text = stream.queue.get_nowait()
        out.append((event, json.loads(text)))
    return out


def test_question_answer_entry_and_a_room_closed_after_fifteen_minutes_without_people():
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    b, pb = _stream(hub, "boris", "t2")
    hub.mark(a, RECORD, True)
    with pytest.raises(live.Refused) as e:
        hub.message(a.id, pa, {"type": "ask", "record": RECORD})     # nobody else edits it
    assert e.value.code == "nobody"
    hub.mark(b, RECORD, True)
    _events(a), _events(b)
    hub.message(b.id, pb, {"type": "ask", "record": RECORD})
    (event, ask), = [x for x in _events(a) if x[0] == "ask"]
    assert ask["from"]["name"] == "Boris" and ask["conn"] == b.id
    # the yes brings no text: the room is made from the revision of the server
    got = hub.message(a.id, pa, {"type": "answer", "record": RECORD, "to": b.id, "yes": True, "slot": "ru"},
                      _based("Мачта стоит."))
    room = hub.rooms[RECORD]
    assert got == {"room": room.id, "key": room.key} and str(room.text) == "Мачта стоит."
    assert room.conns() == set() and not any(e == "room.open" for e, _ in _events(a))
    answer = next(d for e, d in _events(b) if e == "answer")
    assert answer["key"] == room.key
    with pytest.raises(live.Refused) as e:
        hub.message(b.id, pb, {"type": "room.join", "room": room.id, "key": "wrong", "client": 2})
    assert e.value.code == "bad_key"
    editors = {}
    for stream, principal, client in ((a, pa, 1), (b, pb, 2)):       # both enter alike, with an empty document
        hub.message(stream.id, principal, {"type": "room.join", "room": room.id, "key": room.key, "client": client})
        opened = next(d for e, d in _events(stream) if e == "room.open")
        assert opened["origin"] == room.origin and opened["base_id"] == BASE["id"]
        editors[client] = Editor(client)
        editors[client].take(live_room.unb64(opened["update"]))
        assert str(editors[client]) == "Мачта стоит."
    _events(a)
    hub.message(b.id, pb, {"type": "room.change", "room": room.id,
                           "update": live_room.b64(editors[2].edit(0, 0, "Общее. "))})
    for stream in (a, b):                                            # the sender too: his own events tell the version
        change = next(d for e, d in _events(stream) if e == "room.change")
        assert change["from"] == 2 and change["version"] == room.version
    assert str(room.text) == "Общее. Мачта стоит."
    frozen = hub.message(a.id, pa, {"type": "room.freeze", "room": room.id})
    assert frozen["with"] == ["boris"] and frozen["touched"] and frozen["base"] == 3
    hub.close(a.id), hub.close(b.id)
    clock.now += live.TIMES["room"] - 1
    hub.sweep_rooms()
    assert RECORD in hub.rooms
    clock.now += 2
    hub.sweep_rooms()
    assert hub.rooms == {}                                    # nothing of it stays


def test_no_means_no_question_for_ten_minutes():
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    b, pb = _stream(hub, "boris", "t2")
    hub.mark(a, RECORD, True)
    hub.message(b.id, pb, {"type": "ask", "record": RECORD})
    hub.message(a.id, pa, {"type": "answer", "record": RECORD, "to": b.id, "yes": False})
    assert next(d for e, d in _events(b) if e == "answer")["yes"] is False
    clock.now += 2
    with pytest.raises(live.Refused) as e:
        hub.message(b.id, pb, {"type": "ask", "record": RECORD})
    assert e.value.code == "asked"
    clock.now += live.TIMES["no_again"]
    hub.message(b.id, pb, {"type": "ask", "record": RECORD})


def test_a_reader_never_enters_and_a_revoked_member_leaves_the_room():
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    r, pr = _stream(hub, "vera", "t3", role="reader")
    room = _room("т")
    hub.rooms[RECORD] = room
    room.join("anna", "Anna", a.id, 1)
    with pytest.raises(live.Refused) as e:
        hub.message(r.id, pr, {"type": "room.join", "room": room.id, "key": room.key, "client": 3})
    assert e.value.status == 403
    hub.apply_check({"t1": (False, None, None, None), "t3": (True, "reader", "Vera", None)}, None)
    assert room.conns() == set() and a.id not in hub.streams


def test_a_resume_without_a_room_makes_one_with_the_same_key():
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    anna = _typed(7, "после разрыва")
    got = _back(hub, a, pa, ("old-key", ORIGIN), anna, _based(""))
    room = hub.rooms[RECORD]
    assert got == {"room": room.id} and (room.key, room.origin) == ("old-key", ORIGIN)
    assert str(room.text) == "после разрыва" and room.freeze(a.id, 0).unknown
    assert next(d for e, d in _events(a) if e == "room.open")["room"] == room.id
    hub.rooms.clear()
    with pytest.raises(live.Refused) as e:
        _back(hub, a, pa, ("old-key", ORIGIN), anna, {**_based(""), "ancestor": None})
    assert e.value.code == "base_unknown" and hub.rooms == {}


def test_a_document_that_comes_back_adds_each_letter_once_and_an_erased_one_stays_away():
    """read-13 live-0, live-1: the whole document goes in by itself, never line by line against the room's text."""
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    b, pb = _stream(hub, "boris", "t2")
    room = _room("один два")
    hub.rooms[RECORD] = room
    anna, boris = _in(room, "anna", a.id, 1), _in(room, "boris", b.id, 2)
    room.leave(a.id, clock())                                  # her stream broke
    anna.edit(len("один два"), 0, " три")
    room.change(b.id, boris.edit(0, len("один "), ""))
    _events(b)
    assert _back(hub, a, pa, room, anna) == {"room": room.id}
    assert str(room.text) == "два три"
    event = next(d for e, d in _events(b) if e == "room.change")
    boris.take(live_room.unb64(event["update"]))
    assert event["from"] == 0 and str(boris) == "два три"
    version = room.version
    _back(hub, a, pa, room, anna)                              # the same document again: nothing is new
    assert str(room.text) == "два три" and room.version == version
    assert not any(e == "room.change" for e, _ in _events(b))
    assert room.freeze(b.id, 0).with_ == ["anna"]              # the letters are hers, not of an unknown person


def test_a_document_of_another_text_is_refused():
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    room = _room("Мачта")
    hub.rooms[RECORD] = room
    anna = _typed(1, "Мачта Анны")
    for where, code in (((room.key, ORIGIN), "other_text"), (("wrong", room.origin), "bad_key"),
                        ((room.key, "no uuid"), "bad_message")):
        with pytest.raises(live.Refused) as e:
            _back(hub, a, pa, where, anna)
        assert e.value.code == code
    assert str(room.text) == "Мачта" and room.conns() == set()


def test_a_refused_document_leaves_its_sender_outside_the_room():
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    b, pb = _stream(hub, "boris", "t2")
    room = _room("текст")
    hub.rooms[RECORD] = room
    boris = _in(room, "boris", b.id, 2)
    secret = _typed(1, "<private>тайна</private>")
    with pytest.raises(live.Refused) as e:
        _back(hub, a, pa, room, secret)
    assert e.value.code == "private_mark"
    forged = Editor(2)                                         # letters under the id of Boris, who is here
    forged.take(room.doc.get_update())
    forged.edit(0, 0, "чужое ")
    forged.client = 1
    with pytest.raises(live.Refused) as e:
        _back(hub, a, pa, room, forged)
    assert e.value.code == "bad_change"
    assert str(room.text) == "текст" and room.conns() == {b.id}
    room.change(b.id, boris.edit(0, 0, "мой "))                 # and Boris goes on
    assert str(room.text) == "мой текст"


def test_a_room_made_again_takes_the_revision_written_meanwhile():
    """The server restarted, and the base of the document is no longer current. A revision written from this very
    room holds the text the document had in common with it; any other one is merged from share.base."""
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    anna = _typed(7, "A\nB\n")
    anna.edit(4, 0, "C\n")                                       # typed after the version that was saved
    old = {**BASE["payload"], "body": {"ru": "A\n"}}
    saved = {"id": "55555555-5555-7555-8555-555555555555", "n": 4, "by": "boris",
             "payload": {**BASE["payload"], "body": {"ru": "A\nB\n"}}, "together": {"room": "R", "version": 3}}
    _back(hub, a, pa, ("k", ORIGIN), anna, {"current": saved, "ancestor": old}, room="R", version=3,
          synced="A\nB\n")
    room = hub.rooms.pop(RECORD)
    assert str(room.text) == "A\nB\nC\n" and room.variants == 0 and room.left == {}
    assert room.base["n"] == 4 and room.origin == ORIGIN       # her document has the revision in its own letters
    clock.now += live.TIMES["settle"]
    other = {**saved, "payload": {**BASE["payload"], "body": {"ru": "X\nA\n"}}, "together": None}
    assert [d.get("moved") for e, d in _events(a) if e == "room.open"] == [None]
    made = _back(hub, a, pa, ("k", ORIGIN), anna, {"current": other, "ancestor": old}, room="R", version=3)
    room = hub.rooms[RECORD]
    assert made == {"room": room.id} and room.conns() == {a.id}
    assert str(room.text) == "X\nA\nB\nC\n" and room.base["n"] == 4 and room.origin != ORIGIN
    opened = next(d for e, d in _events(a) if e == "room.open")
    assert opened["moved"] is True and opened["origin"] == room.origin
    fresh = Editor(anna.client)                                 # a new document under the same client id
    fresh.take(live_room.unb64(opened["update"]))
    assert str(fresh) == "X\nA\nB\nC\n"
    room.change(a.id, fresh.edit(0, 0, "D\n"))
    assert str(room.text) == "D\nX\nA\nB\nC\n"


def test_a_text_of_windows_is_the_text_of_the_editor():
    """The editor holds \\n alone: with \\r\\n in the room every place after the first line would be off by one."""
    room = _room("одна\r\nдве\r\n")
    assert str(room.text) == "одна\nдве\n"
    _in(room, "anna", "c1", 1)
    room.merge_in({**BASE["payload"], "body": {"ru": "одна\r\nдве\r\nтри\r\n"}},
                  {**BASE["payload"], "body": {"ru": "одна\r\nдве\r\n"}}, live_room.BASE)
    assert str(room.text) == "одна\nдве\nтри\n" and room.variants == 0


def test_a_revision_from_outside_is_merged_and_says_what_was_left():
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    room = _room("строка\n")
    hub.rooms[RECORD] = room
    room.join("anna", "Anna", a.id, 1)
    room.hold(a.id, ["label"])
    room.set(a.id, "label", {"ru": "Своё"})
    _events(a)
    outside = {"id": "33333333-3333-7333-8333-333333333333", "n": 4,
               "payload": {**BASE["payload"], "label": {"ru": "Чужое"}, "body": {"ru": "новая\nстрока\n"}}}
    hub.revision(RECORD, {**outside, "name": "Борис"}, by="boris")
    event = next(d for e, d in _events(a) if e == "room.revision")
    assert event["left"] == ["label"] and event["revision"] == 4        # the names, as an older app reads them
    assert event["by"] == {"uid": "boris", "name": "Борис"}
    assert event["places"] == [{"field": "label", "revision": 4, "by": "boris", "name": "Борис",
                                "value": {"ru": "Чужое"}}]
    assert event["fields"]["label"] == {"ru": "Своё"}      # the fields as the room holds them now (together-send-2)
    assert str(room.text) == "новая\nстрока\n" and room.base["n"] == 4
    assert room.payload()["label"] == {"ru": "Своё"}
    assert hub.bases() == {RECORD: outside["id"]}


def test_a_line_both_changed_keeps_the_words_of_both_by_resume_and_by_a_revision():
    """read-9 live-screens-0: one line changed on both sides. By room.resume the words of both stand in it, each once;
    by a revision from outside both lines stand, the incoming first; nothing is «Не вошло»."""
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    room = _room("Нагрузка 5 кПа.\n")
    hub.rooms[RECORD] = room
    anna, boris = _in(room, "anna", a.id, 1), _in(room, "boris", "b1", 2)
    room.leave(a.id, clock())
    end = len("Нагрузка 5 кПа.")
    room.change("b1", boris.edit(end, 0, " Борис дописал."))
    anna.edit(end, 0, " Нужен запас 10 %.")
    _back(hub, a, pa, room, anna)
    text = str(room.text)
    assert text.count("\n") == 1 and room.left == {} and room.variants == 0
    for words in ("Нагрузка 5 кПа.", " Борис дописал.", " Нужен запас 10 %."):
        assert text.count(words) == 1

    room = _room("строка Анны\n")
    hub.rooms[RECORD] = room
    room.join("anna", "Anna", a.id, 1)
    outside = {"id": "33333333-3333-7333-8333-333333333333", "n": 4,
               "payload": {**BASE["payload"], "body": {"ru": "строка Веры\n"}}}
    room.base = {**room.base, "payload": {**BASE["payload"], "body": {"ru": "строка\n"}}}
    hub.revision(RECORD, outside, by="vera")
    assert str(room.text) == "строка Веры\n\nстрока Анны\n" and room.left == {}


def test_first_doubled_line_follows_earlier_edits_and_is_sent_to_later_editors():
    def note(text):
        return {**BASE["payload"], "body": {"ru": text}}

    room = _room("one\n\nsecond\nown\n")
    room.merge_in(note("one\n\nsecond\nother\n"), note("one\n\nsecond\nold\n"), 1)
    assert room.variant_info() == {"variants": 1, "variant_line": 4}
    anna = _in(room, "anna", "a", 2)
    room.change("a", anna.edit(0, 0, "heading\n"))
    assert room.state("a")["variant_line"] == 5
    room.saved(room.base)
    assert "variant_line" not in room.state("a")


def test_a_version_frozen_before_a_revision_from_outside_cannot_be_saved():
    """read-6 live-moved-5: freeze, a revision written from outside, then the save: 409 room_moved."""
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    room = _room("строка\n")
    hub.rooms[RECORD] = room
    room.join("anna", "Anna", a.id, 1)
    frozen = hub.message(a.id, pa, {"type": "room.freeze", "room": room.id})
    outside = {"id": "33333333-3333-7333-8333-333333333333", "n": 4,
               "payload": {**BASE["payload"], "body": {"ru": "строка Веры\nстрока\n"}}}
    hub.revision(RECORD, outside, by="vera")
    with pytest.raises(live.Refused) as e:
        hub.for_save(RECORD, room.id, frozen["version"])
    assert e.value.code == "room_moved"


def test_the_base_of_the_room_goes_out_with_its_id():
    """read-8 live-witness-1: room.open, room.saved and room.revision give the base {id, n}: the text typed on after
    another's save is merged from that save when the room is made again."""
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    room = _room("строка\n")
    hub.rooms[RECORD] = room
    room.join("anna", "Anna", a.id, 1)
    assert room.state(a.id)["base_id"] == BASE["id"]
    _events(a)
    saved = {"id": "55555555-5555-7555-8555-555555555555", "n": 6, "payload": room.payload()}
    frozen = room.freeze(a.id, clock())
    room.hold(a.id, ["tags"])
    room.set(a.id, "tags", ["позже"])
    hub.saved(room, saved, frozen)
    event = next(d for e, d in _events(a) if e == "room.saved")
    assert (event["revision"], event["base_id"], event["by"]) == (6, saved["id"], "Anna")   # «Записано: Anna, …»
    assert (event["written"], event["version"]) == (frozen.version, frozen.version + 1)     # the tags are not in it
    outside = {"id": "33333333-3333-7333-8333-333333333333", "n": 7,
               "payload": {**BASE["payload"], "body": {"ru": "строка\nещё\n"}}}
    hub.revision(RECORD, outside, by="vera")
    event = next(d for e, d in _events(a) if e == "room.revision")
    assert (event["revision"], event["base_id"], event["variants"]) == (7, outside["id"], 0)


def test_a_text_saved_alone_is_merged_from_its_frozen_version_and_doubles_no_line():
    """read-8 live-witness-2: Anna saves alone (a changed kind) while Boris types a new line. The save names the
    frozen version; the server writes that text and merges the revision from it: «hello wo» does not stand above
    «hello world»."""
    import types as t
    from amemo.service import http_live
    hub, clock = _hub()
    room = _room("A\nD\n")
    hub.rooms[RECORD] = room
    anna = _in(room, "anna", "a", 1)
    boris = _in(room, "boris", "b", 2)
    room.change("b", boris.edit(2, 0, "hello wo\n"))
    anna.take(room.doc.get_update())
    frozen = room.freeze("a", clock())
    room.change("b", boris.edit(10, 0, "rld"))                 # typed on after the freeze
    request = t.SimpleNamespace(state=t.SimpleNamespace(agent="person:anna", team=t.SimpleNamespace(
        person="anna", agent_token=False)), app=t.SimpleNamespace(state=t.SimpleNamespace(live=hub)))
    payload = {**BASE["payload"], "kind": "task", "body": {"ru": "A\nhello world\nD\n"}}   # read a moment later
    body = {"proposals": [{"target": "atom", "record_id": RECORD, "payload": payload, "base_revision": 3,
                           "room": room.id, "room_version": frozen.version}]}
    held = http_live.save(request, body)
    sent = body["proposals"][0]
    assert held[4] == http_live.ALONE and "room_version" not in sent and sent["room"] == room.id
    assert sent["payload"]["body"]["ru"] == "A\nhello wo\nD\n" and sent["payload"]["kind"] == "task"
    hub.revision(RECORD, {"id": "66666666-6666-7666-8666-666666666666", "n": 4, "payload": sent["payload"]},
                 by="anna", since=frozen.payload)
    assert str(room.text) == "A\nhello world\nD\n" and room.fields["kind"] == "task"


def test_room_messages_have_their_own_rate():
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    room = _room("")
    hub.rooms[RECORD] = room
    room.join("anna", "Anna", a.id, 1)
    for _ in range(live.limits.LIVE_ROOM_RATE):
        hub.message(a.id, pa, {"type": "room.aware", "room": room.id, "state": "AA=="})
    with pytest.raises(live.Refused) as e:
        hub.message(a.id, pa, {"type": "room.aware", "room": room.id, "state": "AA=="})
    assert e.value.status == 429
    hub.message(a.id, pa, {"type": "beat"})                   # other messages keep their own count


def test_nothing_of_a_room_is_kept_after_saving():
    room = _room("текст")
    anna = _in(room, "anna", "c1", 1)
    room.change("c1", anna.edit(5, 0, "!"))
    snap = room.freeze("c1", 1.0)
    assert room.snapshot(snap.version, 30.0, 60.0) is snap
    assert room.snapshot(snap.version, 62.0, 60.0) is None    # a frozen version lives 60 s
    room.saved({"id": "x", "n": 4, "payload": snap.payload})
    assert room.snapshots == {} and set(room.marks) == {live_room.BASE}


def test_nobody_lets_herself_into_a_room_and_an_empty_room_of_others_is_not_given_out():
    """read-2 live-0: the answer «yes» comes only from one in the room; never from the asker, not from her second
    stream."""
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    b, pb = _stream(hub, "boris", "t2")
    m, pm = _stream(hub, "mallory", "t3")
    m2, pm2 = _stream(hub, "mallory", "t4")
    room = _room("несохранённый текст")
    hub.rooms[RECORD] = room
    room.join("anna", "Anna", a.id, 1)
    room.join("boris", "Boris", b.id, 2)
    hub.message(m.id, pm, {"type": "ask", "record": RECORD})
    for stream, principal in ((m, pm), (m2, pm2)):
        with pytest.raises(live.Refused) as e:
            hub.message(stream.id, principal, {"type": "answer", "record": RECORD, "to": m.id, "yes": True}, None)
        assert e.value.code == "no_question"
    v, pv = _stream(hub, "vera", "t5")
    hub.mark(v, RECORD, True)
    with pytest.raises(live.Refused) as e:
        hub.message(v.id, pv, {"type": "answer", "record": RECORD, "to": m.id, "yes": True}, None)
    assert e.value.code == "not_in_room"
    # the room's people left; Vera edits alone and says yes: a new room from the revision, not the old key and text
    room.leave(a.id, clock()), room.leave(b.id, clock())
    got = hub.message(v.id, pv, {"type": "answer", "record": RECORD, "to": m.id, "yes": True}, _based("записано"))
    made = hub.rooms[RECORD]
    assert got["key"] != room.key and str(made.text) == "записано" and made.origin != room.origin


def test_one_of_the_room_comes_back_into_its_empty_room_with_her_text():
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    b, pb = _stream(hub, "boris", "t2")
    room = _room("общий")
    hub.rooms[RECORD] = room
    anna = _in(room, "anna", "old", 1)
    room.leave("old", clock())
    anna.edit(len("общий"), 0, " текст")
    hub.mark(a, RECORD, True)
    hub.message(b.id, pb, {"type": "ask", "record": RECORD})
    got = hub.message(a.id, pa, {"type": "answer", "record": RECORD, "to": b.id, "yes": True}, _based("другой"))
    assert got == {"room": room.id, "key": room.key} and hub.rooms[RECORD] is room      # it waited for its people
    _back(hub, a, pa, room, anna)
    assert a.id in room.conns() and str(room.text) == "общий текст"


def test_a_field_of_a_wrong_type_is_refused_and_a_broken_merge_leaves_the_room_going():
    """read-2 live-1: room.set {tags: 5} once ended the watch task of the server (TypeError in merge3)."""
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    room = _room("т")
    hub.rooms[RECORD] = room
    room.join("anna", "Anna", a.id, 1)
    room.hold(a.id, ["tags", "label"])
    for key, value in (("tags", 5), ("tags", {"a": 1}), ("label", ["x"])):
        with pytest.raises(live.Refused) as e:
            room.set(a.id, key, value)
        assert e.value.code == "bad_message"
    room.set(a.id, "tags", ["мачта"])
    room.fields["tags"] = 5                                # whatever else might break a merge
    outside = {"id": "33333333-3333-7333-8333-333333333333", "n": 4,
               "payload": {**BASE["payload"], "tags": ["чужой"]}}
    hub.revision(RECORD, outside, by="boris")              # no exception: the revision stays outside
    assert room.base["n"] == 3 and RECORD in hub.rooms


def test_the_watch_task_goes_on_when_one_room_fails(monkeypatch):
    import anyio

    from amemo.service import http_live

    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    calls = []

    def boom(record, current, by=None):
        calls.append(record)
        raise TypeError("'int' object is not iterable")
    monkeypatch.setattr(hub, "revision", boom)
    monkeypatch.setattr(hub, "silent", lambda: None)
    hub.times = {**hub.times, "check": 0.01}
    moved = {"r1": {"id": "x", "n": 2}, "r2": {"id": "y", "n": 3}}
    monkeypatch.setattr(http_live, "_check", lambda app, tokens, bases: ({}, None, dict(moved)))

    class App:
        class state:
            live = hub

    async def run():
        with anyio.move_on_after(0.2):
            await http_live.watch(App)
    anyio.run(run)
    assert calls[:2] == ["r1", "r2"]                       # the second room after the first failed; no exception


def test_a_silent_stream_is_ended_so_the_client_reconnects():
    """read-2 live-4: a stream dropped for silence got no end and its response waited for ever."""
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    _events(a)
    clock.now += live.TIMES["silence"] + 1
    hub.silent()
    assert a.id not in hub.streams and ("end", {"reason": "stopped"}) in _events(a)


def test_a_room_takes_only_its_text_within_bounds_and_a_hard_diff_is_quick(monkeypatch):
    """read-2 live-5: an update into another root of the document passed the checks and grew without end; fields had
    no total; one small change kept difflib busy for 41 s on the event loop."""
    import time

    room = _room("base text")
    anna = _in(room, "anna", "a", 1)
    other = pycrdt.Doc(client_id=1)
    other.apply_update(room.doc.get_update())
    state = other.get_state()
    other["other"] = pycrdt.Text("x" * 1000)
    with pytest.raises(live_room.Refused) as e:
        room.change("a", other.get_update(state))
    assert e.value.code == "bad_change" and list(room.doc.keys()) == [live_room.TEXT]
    monkeypatch.setattr(live_room.limits, "LIVE_DOC", 200)
    with pytest.raises(live_room.Refused) as e:
        room.change("a", anna.edit(0, 0, "y" * 300))
    assert e.value.status == 413
    monkeypatch.setattr(live_room.limits, "LIVE_FIELDS", 100)
    room.hold("a", ["label", "summary_plain"])
    room.set("a", "label", {"ru": "x" * 40})
    with pytest.raises(live_room.Refused) as e:
        room.set("a", "summary_plain", {"ru": "y" * 80})
    assert e.value.status == 413
    began = time.monotonic()
    live_room._segments("ab" * 1000, "aab" * 660 + "c")
    assert time.monotonic() - began < 1.0


def test_nobody_writes_letters_in_another_name_also_after_his_first_change():
    """read-2 live-6: the state vector of a second change of a client is empty, so a forged change passed and
    Boris's next letters were lost without an error."""
    room = _room("base text")
    _in(room, "anna", "a", 1)
    boris = _in(room, "boris", "b", 22)
    room.change("b", boris.edit(0, 0, "B1 "))
    mallory = Editor(22)                                     # Mallory, in the room as anna, makes letters as Boris
    mallory.take(room.doc.get_update())
    with pytest.raises(live_room.Refused) as e:
        room.change("a", mallory.edit(0, 0, "FORGED "))
    assert e.value.code == "bad_change"
    room.change("b", boris.edit(0, 0, "REAL "))
    assert str(room.text) == str(boris) == "REAL B1 base text"


def test_a_co_author_of_fields_only_is_named_and_returned_fields_are_unknown():
    """read-2 live-7, case 1: Anna changed only the title and the tags; Boris's freeze named nobody."""
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    b, pb = _stream(hub, "boris", "t2")
    room = _room("т")
    hub.rooms[RECORD] = room
    _in(room, "anna", a.id, 1), _in(room, "boris", b.id, 2)
    hub.message(a.id, pa, {"type": "room.at", "room": room.id, "hold": ["label", "tags"]})
    for key, value in (("label", {"ru": "Мачта Анны"}), ("tags", ["мачта"])):
        hub.message(a.id, pa, {"type": "room.set", "room": room.id, "key": key, "value": value})
    frozen = hub.message(b.id, pb, {"type": "room.freeze", "room": room.id})
    assert frozen["with"] == ["anna"] and frozen["touched"]
    # made again by Boris after a restart: the title he brings is of someone this server does not know
    hub.rooms.clear()
    boris = _typed(2, "т")
    _back(hub, b, pb, ("k", ORIGIN), boris, _based("т"), fields={"kind": "fact", "label": {"ru": "Мачта Анны"}})
    room = hub.rooms[RECORD]
    assert room.payload()["label"] == {"ru": "Мачта Анны"} and room.freeze(b.id, 0).unknown


def test_the_fields_that_come_back_are_checked_as_room_set_checks_them():
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    anna = _typed(7, "т")
    for fields, code in (({"label": "Мачта"}, "bad_message"), ({"tags": 5}, "bad_message"),
                         ({"summary_plain": {"ru": "<private>x</private>"}}, "private_mark"), (None, "bad_message")):
        with pytest.raises(live.Refused) as e:
            _back(hub, a, pa, ("k", ORIGIN), anna, _based("т"), fields=fields)
        assert e.value.code == code and hub.rooms == {}
    _back(hub, a, pa, ("k", ORIGIN), anna, _based("т"), fields={"kind": "norm", "tags": ["мачта"]})
    assert hub.rooms[RECORD].fields == {"kind": "fact", "tags": ["мачта"]}       # a kind is never set in a room


def test_letters_typed_between_the_freeze_and_the_save_keep_their_person():
    """read-2 live-7, case 2: saved() made every present letter the base, also Anna's typed after Boris froze."""
    room = _room("основа")
    anna = _in(room, "anna", "a", 1)
    boris = _in(room, "boris", "b", 2)
    snap = room.freeze("b", 0)
    assert snap.with_ == []
    room.change("a", anna.edit(len(str(anna)), 0, " Анна после"))
    room.saved({"id": "x", "n": 4, "payload": snap.payload}, snap)
    boris.take(room.doc.get_update())
    again = room.freeze("b", 1)
    assert again.with_ == ["anna"] and again.touched


def test_a_resume_answers_the_id_of_the_room_also_when_it_was_made_again():
    """read-3 together-send-0: a room made again by resume has a new id, which reached the client only in room.open,
    and the app never took it from there."""
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    anna = _typed(7, "после рестарта")
    made = _back(hub, a, pa, ("k", ORIGIN), anna, _based(""))
    assert made == {"room": hub.rooms[RECORD].id}
    assert _back(hub, a, pa, ("k", ORIGIN), anna) == made


def test_the_fields_of_the_later_copy_stand_in_a_room_made_again_from_an_older_one():
    """read-24 room-1: Boris left at step 2, Anna set the title and the tags after that and left too; the room closed
    and Boris came first. Her copy went further in the same room, so her values stand, and a list he has changed since
    has the tags of both; an older copy, or one of another room, changes nothing."""
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    b, pb = _stream(hub, "boris", "t2")
    old = {"kind": "fact", "label": {"ru": "Мачта"}, "tags": ["снег"]}
    new = {"kind": "note", "label": {"ru": "Мачта М-2"}, "tags": ["снег", "лёд"], "about": ["atm:1"]}
    boris, anna = _typed(5, "Строка"), Editor(7)
    anna.take(boris.doc.get_update())
    _back(hub, b, pb, ("k", ORIGIN), boris, _based(""), fields=old, room="R", version=2)
    room = hub.rooms[RECORD]
    room.hold(b.id, ["tags"])
    room.set(b.id, "tags", ["иней"])
    room.hold(b.id, [])
    _events(b)
    _back(hub, a, pa, ("k", ORIGIN), anna, _based(""), fields=new, room="other", version=9)
    assert room.fields["label"] == {"ru": "Мачта"}
    _back(hub, a, pa, ("k", ORIGIN), anna, _based(""), fields=new, room="R", version=5)
    # his «снег» taken out stays out, her «лёд» goes in: as lists join in the room and in the app (a20)
    assert room.fields == {"kind": "fact", "label": {"ru": "Мачта М-2"}, "tags": ["иней", "лёд"], "about": ["atm:1"]}
    sent = {e["key"]: e["value"] for name, e in _events(b) if name == "room.set"}
    assert sent == {"label": {"ru": "Мачта М-2"}, "about": ["atm:1"], "tags": ["иней", "лёд"]}
    assert _events(a)[-2][1]["fields"]["label"] == {"ru": "Мачта М-2"}
    _back(hub, b, pb, ("k", ORIGIN), boris, _based(""), fields=old, room="R", version=3)
    assert room.fields["label"] == {"ru": "Мачта М-2"}


def test_the_copy_a_room_was_made_from_adds_nothing_again_and_a_newer_one_does():
    """read-11 live-documents-1: both left with the same kept copy, the room closed; Boris made it again and typed on;
    Anna's same copy doubles nothing, and what she typed since comes in once."""
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    b, pb = _stream(hub, "boris", "t2")
    shared = _typed(5, "One a.\nTwo a.\nThree.\n")
    anna, boris = Editor(8), Editor(7)
    anna.take(shared.doc.get_update()), boris.take(shared.doc.get_update())
    base = _based("One.\nTwo.\nThree.\n")
    _back(hub, b, pb, ("k", ORIGIN), boris, base)
    room = hub.rooms[RECORD]
    room.change(b.id, boris.edit(len("One a"), 0, " and more"))   # he types on in the same paragraph
    typed = str(room.text)
    assert _back(hub, a, pa, ("k", ORIGIN), anna, base) == {"room": room.id}
    assert str(room.text) == typed == "One a and more.\nTwo a.\nThree.\n"
    assert any(e == "room.open" for e, _ in _events(a))
    anna.edit(len(str(anna)), 0, "Four.\n")
    _back(hub, a, pa, ("k", ORIGIN), anna, base)
    assert str(room.text) == typed + "Four.\n"


M2 = {"label": {"ru": "Мачта М-2"}}


def _copies(four: dict, *, at: int = 3, hold=(), old=None, **base):
    """The room of revision 3 is gone, revision 4 (four — its fields) is the current one. Boris comes first, with the
    copy of step 2 (old — its fields), and holds the fields of hold. The room, and later(fields, version, …): Anna
    comes with a copy of that room, based on revision `at`; what the others heard of the fields."""
    hub, clock = _hub()
    clock.now += live.TIMES["settle"]
    a, pa = _stream(hub, "anna", "t1")
    b, pb = _stream(hub, "boris", "t2")
    revisions = {3: _revision(3, "Строка"), 4: _revision(4, "Строка")}
    revisions[4]["payload"].update(four)
    boris, anna = _typed(5, "Строка"), Editor(7)
    anna.take(boris.doc.get_update())

    def back(stream, principal, editor, n, version, fields, room="R"):
        rows = {"current": revisions[4], "ancestor": revisions[n]["payload"], "since": n, **base}
        _back(hub, stream, principal, ("k", ORIGIN), editor, rows, at=revisions[n]["id"], room=room, version=version,
              fields={"kind": "fact", "label": {"ru": "Мачта"}, **fields})
    back(b, pb, boris, 3, 2, old or {})
    room = hub.rooms[RECORD]
    if hold:
        room.hold(b.id, list(hold))

    def later(fields, version=5, *, by=(a, pa, anna), room="R"):
        _events(b)
        back(*by, at, version, fields, room)
        return [e for e in _events(b) if e[0] in ("room.set", "room.revision")]
    return room, later, (b, pb, boris)


def test_the_later_copy_brings_its_title_also_over_a_revision_written_in_between():
    """a20 live-3: Vera set the title at step 5 and left for good, Anna heard it. Then a revision was written elsewhere,
    and Boris came first with an older copy: the title was gone from every screen without a word."""
    room, later, _ = _copies({"tags": ["лёд"]})
    [(name, event)] = later({**M2, "tags": ["снег"]})[:1]
    assert (name, event["key"], event["value"]) == ("room.set", "label", M2["label"])
    assert room.fields == {"kind": "fact", **M2, "tags": ["лёд", "снег"]} and room.places() == []
    assert later({**M2, "tags": ["снег"]}) == []                         # the same copy again
    assert later({"label": {"ru": "Чужая"}}, 9, room="other") == []      # of another room
    assert room.fields["label"] == M2["label"]


@pytest.mark.parametrize("four, hold", [({"label": {"ru": "Мачта Веры"}}, ()), ({}, ("label",))],
                         ids=["the revision changed it", "somebody is in it"])
def test_a_title_of_the_later_copy_that_cannot_go_in_is_shown_to_everyone(four, hold):
    room, later, _ = _copies(four, hold=hold)
    room.variants = 2
    stands, sent = room.fields["label"], later(M2)
    place = {"field": "label", "revision": None, "by": None, "name": None, "value": M2["label"]}
    assert room.fields["label"] == stands and room.places() == [place]
    [(name, event)] = sent
    assert name == "room.revision" and "update" not in event
    assert (event["left"], event["places"], event["by"]["uid"]) == (["label"], [place], "anna")
    assert (event["revision"], event["variants"], event["fields"]) == (4, 2, room.fields)      # nothing else moves


def test_what_the_later_copy_took_out_after_a_save_of_the_room_stays_out():
    """Anna's copy holds revision 4, written from the room after Boris left it: the tag of 4 she took out since goes,
    and so does the one that 4 did not have any more."""
    room, later, _ = _copies({"tags": ["ветер", "лёд"]}, at=4, old={"tags": ["старый"]})
    assert sorted(room.fields["tags"]) == ["ветер", "лёд", "старый"]
    [(name, event)] = later({"tags": ["ветер"]})
    assert (name, event["value"], room.fields["tags"]) == ("room.set", ["ветер"], ["ветер"])


def test_a_copy_from_before_a_save_of_the_room_brings_nothing():
    """A tag was set at step 3, taken out at step 4, and the text saved at step 5: who comes with step 3 does not
    bring it back. The app may come again with a copy of another tab (the same editor)."""
    saved = _revision(4, "Строка", together={"room": "R", "version": 5, "with": [], "more": False})
    room, later, boris = _copies({}, shared=True, last=saved)
    assert later({"tags": ["лёд"]}, 3, by=boris) == [] and "tags" not in room.fields


# --- reading 15 ---

def test_a_change_with_its_beginning_left_out_is_refused_and_nothing_of_it_stays():
    """read-15 live-server-2: the library keeps the part that cannot go in and lets it in later under any name: letters
    of Boris written by Mallory, and Boris's own next ones lost."""
    room = _room("текст")
    mallory, boris = _in(room, "mallory", "m", 1), _in(room, "boris", "b", 22)
    forged = Editor(22)
    forged.take(room.doc.get_update())
    first, rest = forged.edit(0, 0, "раз "), forged.edit(0, 0, "чужое ")
    own_first, own_rest = mallory.edit(0, 0, "один "), mallory.edit(0, 0, "два ")
    for update in (rest, own_rest, bytes([0, 1, 22, 1, 0, 5]), first):    # the third erases letters 0–4 of 22
        with pytest.raises(live_room.Refused) as e:
            room.change("m", update)
        assert (e.value.status, e.value.code) == (400, "bad_change")
    room.change("b", boris.edit(0, 0, "мой "))
    assert str(room.text) == "мой текст" and room.freeze("m", 0).with_ == ["boris"]
    room.change("m", own_first), room.change("m", own_rest)    # in order, nothing missing: they go in
    assert sorted(str(room.text).split()) == ["два", "мой", "один", "текст"]


def test_the_client_id_of_an_editor_is_a_number_a_browser_counts():
    room = _room("т")
    for client in (1 << 53, True, -1, "1"):
        with pytest.raises(live_room.Refused) as e:
            room.join("anna", "Anna", "c1", client)
        assert e.value.code == "bad_message"


def _revision(n: int, text: str, **extra) -> dict:
    return {"id": f"{n}{n}{n}{n}{n}{n}{n}{n}-3333-7333-8333-333333333333", "n": n, "by": "vera",
            "payload": {**BASE["payload"], "body": {"ru": text}}, **extra}


def _went_apart():
    """Anna's stream breaks with a line unsent; revision 4 comes from outside and is merged; Boris corrects its line and
    types one of his own. Then the server restarts."""
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    b, pb = _stream(hub, "boris", "t2")
    room = _room("A\n")
    hub.rooms[RECORD] = room
    anna, boris = _in(room, "anna", a.id, 1), _in(room, "boris", b.id, 2)
    anna.edit(2, 0, "Анна\n")
    hub.revision(RECORD, _revision(4, "A\nX 0.38\n"), by="vera")
    boris.take(room.doc.get_update())
    room.change(b.id, boris.edit(len("A\nX 0."), 2, "60"))
    room.change(b.id, boris.edit(0, 0, "Борис\n"))
    assert str(room.text) == "Борис\nA\nX 0.60\n"
    hub.rooms.clear()                                         # the server restarted
    hub.born = clock()
    into = (room.key, room.origin)

    def anna_back(current, **share):
        return _back(hub, a, pa, into, anna, {"current": current, "ancestor": _room("A\n").payload(), "since": 3},
                     **share)

    def boris_back(current, base, **share):
        return _back(hub, b, pb, into, boris, {"current": current, "ancestor": base["payload"], "since": base["n"]},
                     at=base["id"], **share)

    def end(lines):
        """One text for everybody, each line once."""
        room = hub.rooms[RECORD]
        for editor in (anna, boris):
            editor.take(room.doc.get_update())
        assert str(anna) == str(boris) == str(room.text) and sorted(str(room.text).splitlines()) == sorted(lines)
        assert len(room.marks) == len(str(room.text)) and room.variants == 0 and room.origin == into[1]
    return hub, clock, anna_back, boris_back, end


def _waits(back) -> None:
    with pytest.raises(live.Refused) as e:
        back()
    assert (e.value.status, e.value.code) == (503, "room_waits")


@pytest.mark.parametrize("first", ["anna", "boris"])
def test_after_a_start_an_older_copy_waits_for_a_fresher_one(first):
    """read-16 live-server-0, -1: a room made again from the older copy took revision 4 in once more, in other letters,
    and the corrections made in its line were torn from it. Now only a copy that holds the current revision makes the
    room again; the older one then goes in exactly."""
    hub, clock, anna_back, boris_back, end = _went_apart()
    four = _revision(4, "A\nX 0.38\n")
    if first == "anna":
        _waits(lambda: anna_back(four))
        assert hub.rooms == {}
        clock.now += 5
    boris_back(four, four)
    anna_back(four)
    end(["A", "X 0.60", "Анна", "Борис"])


def test_a_copy_that_had_the_step_of_the_save_holds_its_revision():
    """The server restarted between the save of Boris (revision 5, from step 7) and the word of it: his copy is based on
    revision 4 and has all the letters of 5. Anna's copy (step 0) has not, and waits."""
    hub, clock, anna_back, boris_back, end = _went_apart()
    five = _revision(5, "Борис\nA\nX 0.60\n", together={"room": "R", "version": 7})
    _waits(lambda: anna_back(five, room="R", version=0, synced="A\n"))
    boris_back(five, _revision(4, "A\nX 0.38\n"), room="R", version=7)
    assert hub.rooms[RECORD].base["n"] == 5
    anna_back(five, room="R", version=0, synced="A\n")
    end(["A", "X 0.60", "Анна", "Борис"])


def test_nobody_fresher_came_and_the_older_text_goes_into_a_new_document():
    """Revision 6 was written while no room was open: no copy holds it. The first one goes line by line into a room of a
    new lineage. The next copy of the old lineage is joined with the first one, and only its own line goes in; it may
    come twice. A copy of any other lineage stays with its person."""
    hub, clock, anna_back, boris_back, end = _went_apart()
    five = _revision(5, "Борис\nA\nX 0.60\n", together={"room": "R", "version": 7})
    six = _revision(6, "Борис\nA\nX 0.60\nZ\n")
    _waits(lambda: boris_back(six, five, room="R", version=7))
    clock.now += live.TIMES["settle"]
    boris_back(six, five, room="R", version=7)
    room = hub.rooms[RECORD]
    assert str(room.text) == "Борис\nA\nX 0.60\nZ\n" and room.base["n"] == 6
    lineage = room.origin
    for _ in range(2):
        anna_back(six, room="R", version=0, synced="A\n")
        assert sorted(str(room.text).splitlines()) == ["A", "X 0.60", "Z", "Анна", "Борис"]
        assert room.origin == lineage and room.variants == 0 and len(room.marks) == len(str(room.text))
    room.origin, room.old = ORIGIN, None
    with pytest.raises(live.Refused) as e:
        anna_back(six, room="R", version=0, synced="A\n")
    assert e.value.code == "other_text"


def test_a_line_that_a_later_revision_took_out_does_not_come_back():
    """read-16 live-server-3: the line of revision 4 was taken back by revision 5 while no room was open."""
    hub, clock = _hub()
    clock.now += live.TIMES["settle"]
    a, pa = _stream(hub, "anna", "t1")
    anna = _typed(1, "A\nошибка 7\n")
    four, five = _revision(4, "A\nошибка 7\n"), _revision(5, "A\n")
    _back(hub, a, pa, ("k", ORIGIN), anna, {"current": five, "ancestor": four["payload"], "since": 4}, at=four["id"])
    assert str(hub.rooms[RECORD].text) == "A\n"


# --- reading 17 ---

@pytest.mark.parametrize("road", ["take", "bring"])
@pytest.mark.parametrize("change, end", [
    (lambda text: (text.index("[ ] buy glass") + 1, 1, "x"), "- [ ] call Anna\n- [x] buy glass\n- [ ] measure\n"),
    (lambda text: (text.index("- [ ] buy glass"), len("- [ ] buy glass\n"), ""), "- [ ] call Anna\n- [ ] measure\n"),
    (lambda text: (text.index("buy glass"), 0, "Moscow: "),
     "- [ ] call Anna\n- [ ] Moscow: buy glass\n- [ ] measure\n"),
], ids=["tick", "deletion", "word"])
def test_a_line_added_above_one_that_begins_alike_takes_none_of_its_letters(road, change, end):
    """read-17 live-server-0: the revision's «- [ ] call Anna» took the first letters of the next line, and the tick
    Boris had made without a connection landed in it. take — the room is open when he is back; bring — it was made
    again from the copy of Anna."""
    hub, clock = _hub()
    clock.now += live.TIMES["settle"]
    a, pa = _stream(hub, "anna", "t1")
    b, pb = _stream(hub, "boris", "t2")
    three = _revision(3, "- [ ] buy glass\n- [ ] measure\n")
    four = _revision(4, "- [ ] call Anna\n- [ ] buy glass\n- [ ] measure\n")
    room = hub._new_room(RECORD, {"current": three}, "ru")
    anna, boris = _in(room, "anna", a.id, 1), _in(room, "boris", b.id, 2)
    into = (room.key, room.origin)
    room.leave(a.id, clock()), room.leave(b.id, clock())
    boris.edit(*change(str(boris)))
    base = {"current": four, "ancestor": three["payload"], "since": 3}
    if road == "take":
        hub.revision(RECORD, four, by="vera")
    else:
        del hub.rooms[RECORD]
        _back(hub, a, pa, into, anna, base, at=three["id"])
    _back(hub, b, pb, into, boris, base, at=three["id"])
    room = hub.rooms[RECORD]
    assert str(room.text) == end and room.variants == 0 and (room.origin == into[1]) is (road == "take")


def test_a_line_taken_out_after_the_save_stays_out_for_a_copy_from_before_it():
    """read-17 live-server-2: Boris has the line of Anna in his document, and breaks off. She saves revision 4 from the
    room; revision 5, written elsewhere, takes the line out. His copy is based on revision 3."""
    hub, clock = _hub()
    clock.now += live.TIMES["settle"]
    b, pb = _stream(hub, "boris", "t2")
    three = _revision(3, "One.\n")
    four = _revision(4, "One.\nWrong 7.\n", together={"room": "R", "version": 2, "with": [], "more": False})
    five = _revision(5, "One.\n")
    boris = _typed(2, "One.\nWrong 7.\n")
    boris.edit(0, 0, "Boris.\n")                               # typed without a connection
    _back(hub, b, pb, ("k", ORIGIN), boris, {"current": five, "ancestor": three["payload"], "since": 3, "shared": True,
                                             "last": four}, at=three["id"], room="R", version=2,
          synced="One.\nWrong 7.\n")
    assert str(hub.rooms[RECORD].text) == "Boris.\nOne.\n"
    # a step after the save: what the document had more than revision 4 is typed since
    hub.rooms.clear()
    _back(hub, b, pb, ("k", ORIGIN), boris, {"current": five, "ancestor": three["payload"], "since": 3, "shared": True,
                                             "last": four}, at=three["id"], room="R", version=3)
    assert str(hub.rooms[RECORD].text) == "Boris.\nOne.\n"


def test_a_text_saved_alone_does_not_make_the_copy_hold_its_revision():
    """Its own field was never in the room: the copy at the same step has all the letters, and not that field."""
    own = {"room": "R", "version": 2, "with": [], "more": False, "alone": True}
    share = {"room": "R", "version": 2}
    assert live.Hub._has(share, {"together": {k: v for k, v in own.items() if k != "alone"}})
    assert not live.Hub._has(share, {"together": own})
    uid = "66666666-6666-7666-8666-666666666666"
    assert live.together_ok({**own, "room": uid}) == {**own, "room": uid}
    assert live.together_ok({**own, "room": uid, "alone": False}) is None


def test_the_same_editor_comes_again_when_the_answer_was_lost():
    """After a shared revision no other copy of the old lineage is let in; the editor the room was made from is: his
    letters are all known, and what he typed since comes in once."""
    hub, clock = _hub()
    clock.now += live.TIMES["settle"]
    a, pa = _stream(hub, "anna", "t1")
    b, pb = _stream(hub, "boris", "t2")
    three, five = _revision(3, "One.\n"), _revision(5, "One.\nFive.\n", together={"room": "other", "version": 9})
    base = {"current": five, "ancestor": three["payload"], "since": 3, "shared": True, "last": None}
    boris = _typed(2, "One.\nBoris.\n")
    anna = _typed(1, "")
    anna.take(boris.doc.get_update())
    anna.edit(0, 0, "Anna.\n")
    _back(hub, b, pb, ("k", ORIGIN), boris, base, at=three["id"])
    room = hub.rooms[RECORD]
    text = str(room.text)
    boris.edit(0, 0, "Again.\n")
    _back(hub, b, pb, ("k", ORIGIN), boris, base, at=three["id"])
    assert hub.rooms[RECORD] is room and str(room.text) == "Again.\n" + text
    with pytest.raises(live.Refused) as e:
        _back(hub, a, pa, ("k", ORIGIN), anna, base, at=three["id"])
    assert e.value.code == "other_text" and str(room.text) == "Again.\n" + text


def test_the_answer_names_the_try_it_belongs_to():
    """Two room.resume of one editor on their way: the app takes the room.open of the last one only."""
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    anna = _typed(7, "текст")
    for number, told in ((3, 3), (None, None), ("x", None)):
        hub.message(a.id, pa, {"type": "room.resume", "record": RECORD, "key": "k", "origin": ORIGIN, "client": 7,
                               "try": number, "share": {"state": live_room.b64(anna.doc.get_update()),
                                                        "base": BASE["id"], "slot": "ru", "fields": {}}}, _based(""))
        assert next(d for e, d in _events(a) if e == "room.open").get("try") == told


class Member:
    """A person with the app, as collab.ts does it: the document, its base, room and step follow the stream."""

    def __init__(self, hub, name: str, n: int):
        self.hub, self.name, self.next = hub, name, n * 1000
        self.stream, self.who = None, None
        self.into, self.room, self.version, self.base = None, None, 0, None
        self.editor, self.known = Editor(self.id()), Editor(0)

    def id(self) -> int:
        self.next += 1
        return self.next

    def connect(self) -> None:
        self.stream, self.who = _stream(self.hub, self.name, f"token-{self.name}-{self.id()}")

    def read(self) -> None:
        for event, d in _events(self.stream) if self.stream else []:
            if d.get("moved"):                                # a new document in place of this one
                self.editor, self.known = Editor(self.editor.client), Editor(0)
            if event == "room.open" or d.get("room") == self.room:
                if "update" in d:
                    self.editor.take(live_room.unb64(d["update"])), self.known.take(live_room.unb64(d["update"]))
                self.version = d.get("version", self.version)
            if event == "room.open":
                self.room, self.into, self.base = d["room"], (self.into[0], d["origin"]), d["base_id"]
            elif event in ("room.saved", "room.revision") and d["room"] == self.room:
                self.base = d["base_id"]

    def join(self, room) -> None:
        """With an empty document, as after a yes."""
        self.editor, self.known, self.into = Editor(self.id()), Editor(0), (room.key, room.origin)
        self.hub.message(self.stream.id, self.who, {"type": "room.join", "room": room.id, "key": room.key,
                                                    "client": self.editor.client})
        self.read()

    def share(self) -> dict:
        synced = str(self.known)
        return {"room": self.room, "version": self.version, **({} if synced == str(self.editor) else {"synced": synced})}

    def lines(self) -> list[str]:
        return str(self.editor).splitlines()


def test_random_breaks_restarts_and_revisions_keep_every_line_once():
    """read-16: whatever the order in which copies come back, every line a copy that was let in held stands in the room,
    and stands once; everybody in the room reads one text."""
    moved = brought = waited = apart = 0
    for run in range(60):
        rng = random.Random(1600 + run)
        hub, clock = _hub()
        revisions = [_revision(1, "начало\n")]
        people = [Member(hub, name, n) for n, name in enumerate(("anna", "boris", "vera"), 1)]
        count = 0

        def line() -> str:
            nonlocal count
            count += 1
            return f"строка {count}\n"

        def base(id_, room_=None):                            # as base_rows reads it
            hit = next((r for r in revisions if r["id"] == id_), None)
            shared = [r for r in revisions[hit["n"] if hit else 0:] if r.get("together")]
            own = [r for r in shared if r["together"]["room"] == room_]
            return {"current": revisions[-1], "ancestor": hit and hit["payload"], "since": hit and hit["n"],
                    "shared": bool(shared), "last": own[-1] if own else None}

        def write(text: str, **extra) -> dict:
            n = len(revisions) + 1
            revisions.append({**_revision(1, text, **extra), "id": f"{n:08d}-3333-7333-8333-333333333333", "n": n})
            return revisions[-1]

        def place(text: str) -> int:                          # the start of a line
            return rng.choice([0] + [i + 1 for i, c in enumerate(text) if c == "\n"])

        room = hub._new_room(RECORD, base(revisions[0]["id"]), "ru")
        for p in people:
            p.connect(), p.join(room)
        twice: set[str] = set()
        for _ in range(60):
            room, step, p = hub.rooms.get(RECORD), rng.random(), rng.choice(people)
            if step < 0.5:                                    # a line typed, in the room or without a connection
                text = str(p.editor)
                update = p.editor.edit(place(text), 0, line())
                if p.stream and room and p.stream.id in room.conns():
                    hub.message(p.stream.id, p.who, {"type": "room.change", "room": room.id,
                                                     "update": live_room.b64(update)})
            elif step < 0.6 and p.stream:                     # the stream breaks; what was on its way is lost
                hub.close(p.stream.id)
                p.stream = None
            elif step < 0.66:                                 # the server restarts: every stream and the room are gone
                for q in people:
                    q.stream = None
                hub.streams.clear(), hub.editing.clear(), hub.rooms.clear()
                hub.born = clock()
            elif step < 0.74 and room and p.stream and p.stream.id in room.conns():      # saved from the room
                frozen = hub.message(p.stream.id, p.who, {"type": "room.freeze", "room": room.id})
                written = write(str(room.text), together={"room": room.id, "version": frozen["version"]})
                if rng.random() < 0.7:                        # else the server stops before the word of it
                    hub.saved(room, written)
                else:
                    for q in people:
                        q.stream = None
                    hub.streams.clear(), hub.rooms.clear()
                    hub.born = clock()
            elif step < 0.82:                                 # a revision from outside
                text = live_room.lines(revisions[-1]["payload"]["body"]["ru"])
                at = place(text)
                written = write(text[:at] + line() + text[at:])
                if room:
                    hub.revision(RECORD, written)
            elif p.stream is None:                            # back with the whole document
                p.connect()
                had = p.lines()
                try:
                    _back(hub, p.stream, p.who, p.into, p.editor, base(p.base, p.room), at=p.base, **p.share())
                except live.Refused as e:
                    if e.code == "room_waits":
                        waited += 1
                        hub.close(p.stream.id)
                        p.stream = None
                    else:                                     # of another lineage: the copy stays with its person
                        assert e.code == "other_text"
                        apart += 1
                        p.join(hub.rooms[RECORD])
                else:
                    was = p.into[1]
                    p.read()
                    if p.into[1] != was:
                        moved, brought = moved + (room is None), brought + (room is not None)
                        if hub.rooms[RECORD].variants:        # «Два варианта»: shown to the person
                            twice |= {x for x in p.lines() if p.lines().count(x) > 1}
                    assert set(had) <= set(p.lines()), run
            clock.now += rng.choice([1, 5, 40])
            for q in people:
                q.read()
            room = hub.rooms.get(RECORD)
            if room is None:
                continue
            text = str(room.text)
            # an empty line only parts two variants of one place
            assert [x for x in set(text.splitlines()) if x and text.splitlines().count(x) > 1 and x not in twice] == [], run
            assert len(room.marks) == len(text)
            for q in people:
                if q.stream and q.stream.id in room.conns():
                    assert str(q.editor) == text, run
    assert moved > 5 and brought > 5 and waited > 5 and apart > 5      # every road was walked


def test_a_text_being_saved_is_not_taken_for_a_foreign_revision(monkeypatch):
    """read-15 live-server-3: the check read the database between the commit of a save and the word of it."""
    import anyio

    from amemo.service import http_live

    hub, clock = _hub()
    _stream(hub, "anna", "t1")
    room = _room("текст")
    hub.rooms[RECORD] = room
    own = _revision(4, "текст и ещё")
    room.saving += 1
    assert hub.bases() == {}                                  # the check does not ask about it
    http_live.release((room,))
    assert hub.bases() == {RECORD: BASE["id"]}
    told = []

    def check(app, tokens, bases):                            # asked before the save, answered after it
        moved = {r: dict(own) for r, id_ in bases.items() if id_ != own["id"]}      # as moved_rows does
        room.base = own                                       # what hub.saved does; this runs in a thread
        return {}, None, moved
    monkeypatch.setattr(hub, "revision", lambda *a, **kw: told.append(a))
    monkeypatch.setattr(http_live, "_check", check)
    hub.times = {**hub.times, "check": 0.01}

    class App:
        class state:
            live = hub

    async def run():
        with anyio.move_on_after(0.2):
            await http_live.watch(App)
    anyio.run(run)
    assert told == [] and room.base["n"] == 4


def test_frozen_versions_stay_one_for_each_person_and_not_for_long():
    """read-15 live-server-5: a member that freezes without end filled the memory of the server."""
    room = _room("текст")
    anna, boris = _in(room, "anna", "c1", 1), _in(room, "boris", "c2", 2)
    for i in range(30):
        room.change("c1", anna.edit(0, 0, "а"))
        last = room.freeze("c1", i / 10)
    assert list(room.snapshots.values()) == [last]
    boris.take(room.doc.get_update())
    room.change("c2", boris.edit(0, 0, "б"))
    room.freeze("c2", 4.0)
    assert sorted(s.by for s in room.snapshots.values()) == ["anna", "boris"]
    room.change("c2", boris.edit(0, 0, "б"))
    room.freeze("c2", 100.0)                                  # Anna's is older than 60 s
    assert [s.by for s in room.snapshots.values()] == ["boris"]


def test_a_cursor_that_is_not_base64_goes_to_nobody():
    """read-15 live-server-6: it broke the stream of everybody else in the room."""
    hub, clock = _hub()
    a, pa = _stream(hub, "anna", "t1")
    b, pb = _stream(hub, "boris", "t2")
    room = _room("т")
    hub.rooms[RECORD] = room
    _in(room, "anna", a.id, 1), _in(room, "boris", b.id, 2)
    for state in ("%%%", "\ud800", 5, None):
        with pytest.raises(live.Refused) as e:
            hub.message(a.id, pa, {"type": "room.aware", "room": room.id, "state": state})
        assert e.value.status == 400
    hub.message(a.id, pa, {"type": "room.aware", "room": room.id, "state": "AAEC"})
    assert [d["state"] for e, d in _events(b) if e == "room.aware"] == ["AAEC"]
