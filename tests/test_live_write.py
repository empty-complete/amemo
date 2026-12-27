"""Writing a shared text on the team server (spec 2026-12-24-amemo-live-editing-design, «Запись общего текста»,
«Правка со стороны»): POST /submit with together {room, version} after room.freeze. The snapshot, room_moved,
room_text, same; a repeat under the same client_key is one revision; whose letters go into together.

Database tests: they run in GitHub Actions."""
import uuid

import pycrdt

from amemo import cards, live_room
from amemo.versions import view

pytest_plugins = ["test_team_service"]          # фикстуры kb, start, world, server_, auth
V1 = "/api/v1"


def _auth(world, role):
    return {"Authorization": f"Bearer {world[role]['token']}"}


def _payload(text: str, label: str = "Мачта") -> dict:
    return {"kind": "note", "label": {"ru": label}, "summary_plain": {"ru": "Проверка общего текста."},
            "body": {"ru": text}, "basis": "author"}


class Editor:
    def __init__(self, client: int, state: bytes):
        self.doc = pycrdt.Doc(client_id=client)
        self.text = pycrdt.Text()
        self.doc[live_room.TEXT] = self.text
        self.doc.apply_update(state)

    def type(self, at: int, insert: str = "", remove: int = 0) -> bytes:
        old, state = str(self.text), self.doc.get_state()
        with self.doc.transaction():
            if remove:
                del self.text[live_room._offset(old, at):live_room._offset(old, at + remove)]
            if insert:
                self.text.insert(live_room._offset(old, at), insert)
        return self.doc.get_update(state)


def _setup(client, world, kb, text="Мачта стоит.", first=None):
    made = client.post(f"{V1}/submit", json={"proposals": [{"target": "atom", "payload": first or _payload(text)}]},
                       headers=_auth(world, "admin"))
    assert made.status_code == 200, made.text
    record = str(made.json()["records"][0]["record_id"])
    rid, n, payload = kb.execute("SELECT id::text, n, payload FROM atom_current WHERE atom_id = %s",
                                 (record,)).fetchone()
    hub = client.app.state.live
    from amemo import live
    anna = hub.open(live.Who(world["admin"]["uid"], "Anna", "admin", str(world["admin"]["token_id"])))
    boris = hub.open(live.Who(world["member"]["uid"], "Boris", "member", str(world["member"]["token_id"])))
    room = live_room.Room(record, {"id": rid, "n": n, "payload": payload}, payload, "ru", hub.clock())
    hub.rooms[record] = room
    room.join(world["admin"]["uid"], "Anna", anna.id, 1)
    room.join(world["member"]["uid"], "Boris", boris.id, 2)
    return record, room, anna, boris


def _write(client, world, record, room, version, payload=None, key=None, role="admin"):
    proposal = {"target": "atom", "record_id": record, "payload": payload or room.payload(),
                "together": {"room": room.id, "version": version}}
    return client.post(f"{V1}/submit", json={"proposals": [proposal], **({"client_key": key} if key else {})},
                       headers=_auth(world, role))


def _last(kb, record):
    """(together, the person of the changeset) of the last revision. Read from the table: the view atom_current keeps
    the columns atom_revision had when it was made, without together (0065)."""
    return kb.execute("SELECT r.together, c.person::text FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
                      "WHERE r.atom_id = %s ORDER BY r.n DESC LIMIT 1", (record,)).fetchone()


def test_a_shared_text_is_written_with_the_names_of_who_typed(server_, world, kb):
    client = server_()
    record, room, anna, boris = _setup(client, world, kb)
    editor = Editor(2, room.doc.get_update())
    room.change(boris.id, editor.type(len("Мачта стоит."), " Проверено Борисом."))
    snap = room.freeze(anna.id, client.app.state.live.clock())
    written = _write(client, world, record, room, snap.version, key="together-key-1")
    assert written.status_code == 200, written.text
    together, person = _last(kb, record)
    assert person == world["admin"]["uid"]                    # the revision is the writer's
    assert together["room"] == room.id and together["with"] == [{"uid": world["member"]["uid"], "name": "Boris"}]
    assert together["more"] is False
    assert room.base["n"] == 2 and set(room.marks) == {live_room.BASE}      # counting starts from the new base
    again = _write(client, world, record, room, snap.version, key="together-key-1")
    assert again.status_code == 200 and again.json().get("replayed") is True
    assert kb.execute("SELECT count(*) FROM atom_revision WHERE atom_id = %s", (record,)).fetchone()[0] == 2


def test_a_shared_text_of_a_card_keeps_the_fields_a_card_never_sends(server_, world, kb):
    """The amemo of the writer sends the card without its abstract: the frozen text has it, and the revision too."""
    client = server_()
    first = {"kind": "document", "label": {"ru": "Мачты"}, "body": {"ru": "Мачта стоит."},
             "bib": {"type": "book", "title": "Мачты", "language": "ru", "abstract": "Написано на странице сервера"}}
    record, room, anna, boris = _setup(client, world, kb, first=first)
    room.change(anna.id, Editor(1, room.doc.get_update()).type(0, "Северная. "))
    snap = room.freeze(anna.id, client.app.state.live.clock())
    sent = cards.wire(snap.payload)
    assert "abstract" not in sent["bib"]
    for replayed in (None, True):
        written = _write(client, world, record, room, snap.version, payload=sent, key="shared-card-1")
        assert written.status_code == 200 and written.json().get("replayed") is replayed, written.text
    now = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (record,)).fetchone()[0]
    assert (now["body"]["ru"], now["bib"]["abstract"]) == ("Северная. Мачта стоит.", first["bib"]["abstract"])


def test_one_who_comes_back_learns_of_a_later_shared_revision(server_, world, kb):
    """read-16: what a room made again from an older document asks (Hub._again): whether a revision after share.base was
    written from a shared text."""
    from amemo import live
    client = server_()
    record, room, anna, boris = _setup(client, world, kb)
    first = str(room.base["id"])
    rows = live.base_rows(kb, record, first)
    assert (rows["since"], rows["shared"], rows["current"]["id"]) == (1, False, first)
    room.change(anna.id, Editor(1, room.doc.get_update()).type(0, "Северная. "))
    assert _write(client, world, record, room, room.freeze(anna.id, client.app.state.live.clock()).version,
                  key="shared-later-1").status_code == 200
    rows = live.base_rows(kb, record, first, room.id)
    assert (rows["since"], rows["shared"], rows["current"]["n"]) == (1, True, 2)
    assert rows["ancestor"]["body"]["ru"] == "Мачта стоит."
    # the last one from the very room of the document: the text they had in common
    assert rows["last"] == {"payload": rows["current"]["payload"], "together": rows["current"]["together"], "n": 2}
    assert live.base_rows(kb, record, first, str(uuid.uuid4()))["last"] is None
    assert live.base_rows(kb, record, rows["current"]["id"])["shared"] is False
    assert live.base_rows(kb, record, str(uuid.uuid4()))["ancestor"] is None


def test_moved_text_and_same(server_, world, kb):
    client = server_()
    record, room, anna, boris = _setup(client, world, kb)
    moved = _write(client, world, record, room, 99)
    assert moved.status_code == 409 and moved.json()["code"] == "room_moved"
    snap = room.freeze(anna.id, client.app.state.live.clock())
    same = _write(client, world, record, room, snap.version)
    assert same.status_code == 200 and same.json()["same"] == "main"
    assert kb.execute("SELECT count(*) FROM atom_revision WHERE atom_id = %s", (record,)).fetchone()[0] == 1
    other = _write(client, world, record, room, snap.version, payload=_payload("другой текст"))
    assert other.status_code == 409 and other.json()["code"] == "room_text"
    by_boris = _write(client, world, record, room, snap.version, role="member")
    assert by_boris.status_code == 409 and by_boris.json()["code"] == "room_moved"
    # the words an older record has in description stand in the text of its room: that alone is no change
    stored = room.base["payload"]
    old = {k: v for k, v in stored.items() if k != "body"} | {"description": stored["body"]}
    room.base = room.base | {"payload": old}
    assert _write(client, world, record, room, snap.version).json()["same"] == "main"


def test_a_revision_that_came_first_stops_the_save_and_enters_the_room(server_, world, kb):
    """read-15 live-server-0: only Anna typed; the record had moved, and the room had not heard of it yet. Her text
    was written as a waiting divergence, and the next check erased it for everybody."""
    client = server_()
    record, room, anna, boris = _setup(client, world, kb)
    editor = Editor(1, room.doc.get_update())
    room.change(anna.id, editor.type(0, "Северная. "))
    room.saving = 1                                           # the check leaves the room out: the save comes first
    outside = client.post(f"{V1}/submit", json={"proposals": [{
        "target": "atom", "record_id": record, "base_revision": 1,
        "payload": _payload("Мачта стоит.\nСнаружи.")}]}, headers=_auth(world, "member"))
    assert outside.status_code == 200, outside.text
    room.saving = 0
    snap = room.freeze(anna.id, client.app.state.live.clock())
    moved = _write(client, world, record, room, snap.version)
    assert moved.status_code == 409 and moved.json()["code"] == "room_moved", moved.text
    assert room.base["n"] == 2 and room.saving == 0
    assert "Северная. " in str(room.text) and "Снаружи." in str(room.text)
    snap = room.freeze(anna.id, client.app.state.live.clock())   # the app freezes and writes again
    written = _write(client, world, record, room, snap.version)
    assert written.status_code == 200, written.text
    assert room.base["n"] == 3 and room.saving == 0
    rows = kb.execute("SELECT n, review_state, payload->'body'->>'ru' FROM atom_revision WHERE atom_id = %s "
                      "ORDER BY n", (record,)).fetchall()
    assert [r[0] for r in rows] == [1, 2, 3] and rows[-1][2] == str(room.text)
    assert not any(state == "pending" for _, state, _ in rows)


def test_half_a_character_is_refused_at_the_door(server_, world):
    """read-15 live-server-6: it is no text, and the streams it is sent to break."""
    client = server_()
    for raw in (b'{"type": "beat", "x": "\\ud800"}', b'{"type": "beat", "x": "\xed\xa0\x80"}'):
        got = client.post(f"{V1}/live", content=raw, headers={**_auth(world, "admin"),
                                                              "Content-Type": "application/json"})
        assert got.status_code == 400 and got.json()["code"] == "bad_message", got.text


def test_letters_typed_and_erased_name_nobody_and_a_break_makes_them_unknown(server_, world, kb):
    client = server_()
    record, room, anna, boris = _setup(client, world, kb)
    editor = Editor(2, room.doc.get_update())
    room.change(boris.id, editor.type(0, "временно "))
    room.change(boris.id, editor.type(0, remove=len("временно ")))
    mine = Editor(1, room.doc.get_update())
    room.change(anna.id, mine.type(0, "Северная "))
    snap = room.freeze(anna.id, client.app.state.live.clock())
    assert snap.with_ == [] and not snap.touched
    written = _write(client, world, record, room, snap.version)
    assert written.status_code == 200, written.text
    # nobody else is named; the mark is for one who comes back later (read-17 live-server-1), no screen shows it
    alone = _last(kb, record)[0]
    assert alone == {"room": room.id, "version": snap.version, "with": [], "more": False}
    assert view._together(alone) is None and view._together({**alone, "more": True}) == {"with": [], "more": True}
    # a text that came back after a break: its letters are unknown, together says more
    room.merge_in(_payload("Северная Мачта стоит.\nПосле разрыва."), room.base["payload"], live_room.UNKNOWN)
    snap = room.freeze(anna.id, client.app.state.live.clock())
    assert snap.unknown and not snap.with_
    written = _write(client, world, record, room, snap.version)
    assert written.status_code == 200, written.text
    together = _last(kb, record)[0]
    assert together["more"] is True and together["with"] == []


def test_a_revision_from_outside_reaches_the_room_with_what_was_left(server_, world, kb):
    import anyio

    from amemo.service import http_live

    client = server_()
    record, room, anna, boris = _setup(client, world, kb)
    room.hold(anna.id, ["label"])
    room.set(anna.id, "label", {"ru": "Мачта северная"})
    outside = client.post(f"{V1}/submit", json={"proposals": [{
        "target": "atom", "record_id": record, "base_revision": 1,
        "payload": _payload("Мачта стоит.\nСнаружи.", label="Мачта южная")}]}, headers=_auth(world, "member"))
    assert outside.status_code == 200, outside.text
    rows, seq, moved = anyio.run(lambda: anyio.to_thread.run_sync(
        http_live._check, client.app, [], client.app.state.live.bases()))
    assert list(moved) == [record]
    client.app.state.live.revision(record, moved[record], by=moved[record].pop("by"))
    assert str(room.text) == "Мачта стоит.\nСнаружи." and room.payload()["label"] == {"ru": "Мачта северная"}
    assert list(room.left) == ["label"] and room.base["n"] == 2
    [place] = room.places()                                   # «Не вошло»: the other's value and who wrote it
    assert place["value"] == {"ru": "Мачта южная"} and place["name"] == "Boris"


def test_a_plain_write_with_together_or_room_fields_from_an_old_client_is_written_as_before(server_, world, kb):
    client = server_()
    batch = {"proposals": [{"target": "atom", "payload": _payload("т"), "room": str(uuid.uuid4())}],
             "client_key": "plain-key-1"}
    made = client.post(f"{V1}/submit", json=batch, headers=_auth(world, "admin"))
    assert made.status_code == 200, made.text
    record = str(made.json()["records"][0]["record_id"])
    assert _last(kb, record)[0] is None
    again = client.post(f"{V1}/submit", json=batch, headers=_auth(world, "admin"))
    assert again.status_code == 200 and again.json().get("replayed") is True, again.text
    # together for a room the server does not have: refused, nothing written
    lost = client.post(f"{V1}/submit", json={"proposals": [{
        "target": "atom", "record_id": record, "payload": _payload("т2"),
        "together": {"room": str(uuid.uuid4()), "version": 1}}]}, headers=_auth(world, "admin"))
    assert lost.status_code == 409 and lost.json()["code"] == "room_moved"
    assert kb.execute("SELECT count(*) FROM atom_revision WHERE atom_id = %s", (record,)).fetchone()[0] == 1
