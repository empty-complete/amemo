"""The unsaved shared text on this computer and the relay of the rooms (spec 2026-12-24-amemo-live-editing-design,
«Черновик и разрывы», «Своя служба»): a draft file holds the whole document, two copies of one text are joined, and it
is deleted only by the rule; a private mark never leaves this computer; the field room takes the signature off and
never reaches the server; one room is open in one tab."""
import os
import stat
import types

import pycrdt
import pytest

from amemo import live, live_drafts, live_room
from amemo.service import live_relay
from amemo.versions import view

RECORD = "44444444-4444-7444-8444-444444444444"


def _doc(text: str, *more: tuple[int, str], base: str | None = None) -> str:
    """The whole document of an editor: text by client 1, then what other clients added at its end."""
    whole = live_room.unb64(base) if base else b""
    for client, words in ((1, text), *more):
        doc = pycrdt.Doc(client_id=client)
        doc[live_room.TEXT] = body = pycrdt.Text()
        if whole:
            doc.apply_update(whole)
        body += words
        whole = doc.get_update()
    return live_room.b64(whole)


def _draft(text: str = "текст", **extra):
    return {"crystal": "c", "room": "r1", "key": "k", "origin": "o1", "base": {"id": "b", "n": 2}, "version": 5,
            "dirty": False, "left": [], "slot": "ru", "state": _doc(text),
            "payload": {"kind": "note", "label": {"ru": "Мачта"}, "body": {"ru": text}}, **extra}


def test_a_draft_file_is_the_persons_alone_and_refuses_a_private_mark(tmp_path):
    saved = live_drafts.save(tmp_path, f"atm:{RECORD}", _draft())
    file = live_drafts.path(tmp_path, RECORD)
    assert saved["ref"] == f"atm:{RECORD}" and stat.S_IMODE(os.stat(file).st_mode) == 0o600
    assert live_drafts.load(tmp_path, RECORD)["version"] == 5 and live_drafts.held(tmp_path, RECORD)
    for wrong, code in (
            ({"payload": {"body": {"ru": "<private>x</private>"}}}, "private_mark"),
            ({"state": _doc("<private>x</private>")}, "private_mark"),
            ({"payload": {"body": {"ru": "x" * (live_drafts.MAX + 1)}}}, "too_large"),
            ({"state": None}, "bad_request"), ({"state": "AAE="[:3]}, "bad_request"),
            ({"state": live_room.b64(b"garbage")}, "bad_request")):
        with pytest.raises(live_drafts.DraftError) as e:
            live_drafts.save(tmp_path, RECORD, _draft(**wrong))
        assert e.value.code == code
    assert live_drafts.delete(tmp_path, RECORD) and not live_drafts.held(tmp_path, RECORD)


def test_two_copies_of_one_text_are_joined_never_put_in_place_of_each_other(tmp_path):
    """read-13 live-2: a second tab, or a page closed before the server had its letters: both copies are of one
    document, so the kept one gives what the new one lacks, each letter once."""
    start = _doc("Мачта.")
    unsent = _doc("", (2, " Раз."), base=start)
    live_drafts.save(tmp_path, RECORD, _draft("Мачта. Раз.", state=unsent, dirty=True, synced="Мачта."))
    live_drafts.save(tmp_path, RECORD, _draft("Мачта. Два.", state=_doc("", (3, " Два."), base=start)))
    kept = live_drafts.load(tmp_path, RECORD)
    text = kept["payload"]["body"]["ru"]
    assert sorted(text.split()) == ["Два.", "Мачта.", "Раз."] and text.startswith("Мачта.")
    assert live_room.text_of(live_room.unb64(kept["state"])) == text
    assert kept["dirty"] is True and kept["synced"] == "Мачта. Два."     # the first copy's letters are still unsent
    live_drafts.save(tmp_path, RECORD, _draft(text, state=kept["state"], version=6))        # the app has them all now
    assert live_drafts.load(tmp_path, RECORD)["dirty"] is False


def test_an_older_copy_does_not_make_the_kept_one_look_older_or_written(tmp_path):
    """read-15 live-server-4: the copy of a page closed long ago comes from the browser. The kept one has its letters:
    its version, base and fields stay, or the rule would delete the letters typed after the save."""
    start = _doc("Мачта.")
    base = {"id": "b3", "n": 3}
    live_drafts.save(tmp_path, RECORD, _draft("Мачта. Раз.", state=_doc("", (2, " Раз."), base=start), version=9,
                                              base=base, dirty=True, synced="Мачта."))
    live_drafts.save(tmp_path, RECORD, _draft("Мачта.", state=start))
    kept = live_drafts.load(tmp_path, RECORD)
    assert (kept["version"], kept["base"], kept["dirty"], kept["synced"]) == (9, base, True, "Мачта.")
    assert kept["payload"]["body"]["ru"] == "Мачта. Раз."
    # letters of its own in the older copy: both are kept, the rest is of the later one
    live_drafts.save(tmp_path, RECORD, _draft("Мачта. Два.", state=_doc("", (3, " Два."), base=start)))
    kept = live_drafts.load(tmp_path, RECORD)
    assert (kept["version"], kept["base"], kept["dirty"], kept["synced"]) == (9, base, True, "Мачта.")
    assert sorted(kept["payload"]["body"]["ru"].split()) == ["Два.", "Мачта.", "Раз."]


def test_another_text_does_not_replace_unsent_letters_nor_take_them_with_it(tmp_path):
    live_drafts.save(tmp_path, RECORD, _draft(dirty=True))
    with pytest.raises(live_drafts.DraftError) as e:
        live_drafts.save(tmp_path, RECORD, _draft("другой", origin="o2"))
    assert e.value.code == "other_text" and live_drafts.load(tmp_path, RECORD)["origin"] == "o1"
    assert not live_drafts.delete(tmp_path, RECORD, "o2") and live_drafts.held(tmp_path, RECORD)
    assert live_drafts.delete(tmp_path, RECORD, "o1") and not live_drafts.held(tmp_path, RECORD)
    live_drafts.save(tmp_path, RECORD, _draft())                          # nothing unsent: another text may come
    live_drafts.save(tmp_path, RECORD, _draft("другой", origin="o2"))
    assert live_drafts.load(tmp_path, RECORD)["payload"]["body"]["ru"] == "другой"


def test_a_file_without_its_document_is_no_draft(tmp_path):
    live_drafts.save(tmp_path, RECORD, _draft())
    file = live_drafts.path(tmp_path, RECORD)
    file.write_text('{"ref": "atm:x", "payload": {"body": {"ru": "текст"}}}', "utf-8")
    assert live_drafts.load(tmp_path, RECORD) is None and live_drafts.listing(Conn(), tmp_path) == []


class Conn:
    """Answers the two questions of the rule: a revision of this room, and the current body."""

    def __init__(self, written=None, current=None):
        self.written, self.current = written, current

    def execute(self, sql, params=()):
        if "together->>'room'" in sql:
            record, room, version = params
            hit = self.written and self.written[0] == room and self.written[1] >= version
            return types.SimpleNamespace(fetchone=lambda: (1,) if hit else None)
        return types.SimpleNamespace(fetchone=lambda: (self.current,) if self.current is not None else None)


@pytest.mark.parametrize("draft, conn, gone", [
    (_draft(), Conn(written=("r1", 5)), True),                           # rule 1: written from this room
    (_draft(), Conn(written=("r1", 4)), False),                          # an older version of the room
    (_draft(), Conn(written=("other", 9)), False),                       # a room made again: another id
    (_draft(dirty=True), Conn(written=("r1", 9)), False),                # something unsent
    (_draft(left=[{"field": "label"}]), Conn(written=("r1", 9)), False),  # an own value still unchosen
    (_draft(), Conn(current={"kind": "note", "label": {"ru": "Мачта"}, "body": {"ru": "текст"}}), True),  # rule 2
    (_draft(), Conn(current={"kind": "note", "label": {"ru": "Мачта"}, "body": {"ru": "другой"}}), False),
], ids=["written", "older", "other room", "dirty", "left", "same body", "other body"])
def test_a_draft_is_deleted_only_by_the_rule(tmp_path, draft, conn, gone):
    live_drafts.save(tmp_path, RECORD, draft)
    listed = live_drafts.listing(conn, tmp_path)
    assert (listed == []) is gone and live_drafts.held(tmp_path, RECORD) is not gone


def test_a_draft_asked_by_its_record_is_given_only_while_the_rule_keeps_it(tmp_path):
    """read-6 live-moved-3: GET /live/drafts/{ref} applies the rule: the text saved together is not offered again."""
    live_drafts.save(tmp_path, RECORD, _draft())
    assert live_drafts.kept(Conn(written=("r1", 4)), tmp_path, RECORD)["version"] == 5
    assert live_drafts.kept(Conn(written=("r1", 5)), tmp_path, RECORD) is None
    assert not live_drafts.held(tmp_path, RECORD)


def test_the_field_room_never_reaches_the_server(monkeypatch):
    from amemo import api, sync
    sent = {}
    monkeypatch.setattr(api, "_sync_route", lambda *a: (types.SimpleNamespace(), True))
    monkeypatch.setattr(sync, "server_numbers", lambda conn, proposals: proposals)
    monkeypatch.setattr(sync, "forward", lambda conn, remote, method, path, body, agent, sign_as:
                        sent.update(body, sign_as=sign_as) or {})
    monkeypatch.setattr(api, "_catch_up", lambda *a: None)
    proposals = [{"target": "atom", "record_id": RECORD, "payload": {"kind": "note"}, "room": "r1"}]
    api.submit(types.SimpleNamespace(), None, None, agent="person:me", proposals=proposals)
    assert "room" not in sent["proposals"][0] and sent["proposals"][0]["record_id"] == RECORD
    assert sent["sign_as"] is None          # written by two people: no signature of one of them


def test_a_shared_text_saved_from_here_is_marked_as_sent_from_here(monkeypatch):
    """read-3 together-send-4: no signature of one person, but the row `sent` (written_here): without it the copy
    that comes back at once counts as written elsewhere and leaves «Мои» for good."""
    from amemo import api, sync, text_signatures
    sent, rows = {}, []
    monkeypatch.setattr(api, "_sync_route", lambda *a: (types.SimpleNamespace(), True))
    monkeypatch.setattr(sync, "server_numbers", lambda conn, proposals: proposals)
    monkeypatch.setattr(sync, "forward", lambda conn, remote, method, path, body, agent, sign_as:
                        sent.update(sign_as=sign_as) or {"changeset_id": "01a2a2af-ae78-7294-96cc-f3458fa7c64b"})
    monkeypatch.setattr(api, "_catch_up", lambda *a: rows.append("caught up"))
    monkeypatch.setattr(text_signatures, "written",
                        lambda conn, changeset, how, pasted=None: rows.append((str(changeset), how)))
    proposals = [{"target": "atom", "record_id": RECORD, "payload": {"kind": "note"},
                  "together": {"room": "r1", "version": 5}}]
    api.submit(types.SimpleNamespace(), None, None, agent="person:me", proposals=proposals)
    assert sent["sign_as"] is None
    assert rows == [("01a2a2af-ae78-7294-96cc-f3458fa7c64b", "sent"), "caught up"]   # before the copy comes back


def _relay_with_reader(monkeypatch):
    app = types.SimpleNamespace(state=types.SimpleNamespace(pool=None))
    relay = live_relay.Relay(app, table=dict(live.TIMES))
    reader = live_relay.Reader(relay, "lab", "https://team.example", "amt_x", "crystal", "remote")
    reader.open, reader.conn = True, "c1"
    relay.readers["lab"] = reader
    # the connection of the reader above: another address or token would make a new reader (Relay.sweep)
    monkeypatch.setattr(relay, "_remote",
                        lambda crystal: ("lab", "https://team.example", "amt_x", crystal, True, "remote"))
    monkeypatch.setattr(relay, "wire", lambda r, local: f"wire-{local}")
    monkeypatch.setattr(relay, "local", lambda r, wires: {w: w.removeprefix("wire-") for w in wires})
    monkeypatch.setattr(relay, "ids", lambda r, value, inward: value)
    asked = []
    reader.ask = lambda body: asked.append(body) or (200, {"room": "R", "key": "K"})
    return relay, reader, asked


def test_a_share_with_a_private_mark_never_leaves_and_one_room_opens_in_one_tab(monkeypatch):
    relay, reader, asked = _relay_with_reader(monkeypatch)
    relay.tabs = {"t1": types.SimpleNamespace(id="t1", crystals=["crystal"], pushed=[]),
                  "t2": types.SimpleNamespace(id="t2", crystals=["crystal"], pushed=[])}
    for share in ({"state": _doc("<private>тайна</private>"), "fields": {}},
                  {"state": _doc("текст"), "fields": {"label": {"ru": "<private>тайна</private>"}}}):
        with pytest.raises(live.Refused) as e:
            relay.post({"crystal": "crystal", "tab": "t1", "type": "room.resume", "record": RECORD, "key": "K",
                        "origin": "o1", "client": 1, "share": share})
        assert e.value.code == "private_mark" and asked == []
    got = relay.post({"crystal": "crystal", "tab": "t1", "type": "room.join", "record": RECORD, "room": "R",
                      "key": "K", "client": 1})
    assert got == {"room": "R", "key": "K"} and asked[-1]["record"] == f"wire-{RECORD}" and "tab" not in asked[-1]
    with pytest.raises(live.Refused) as e:
        relay.post({"crystal": "crystal", "tab": "t2", "type": "room.join", "record": RECORD, "room": "R",
                    "key": "K", "client": 2})
    assert e.value.code == "open_elsewhere"
    # the same editor whose stream was made again has a new tab id: it is not another tab
    relay.post({"crystal": "crystal", "tab": "t2", "type": "room.resume", "record": RECORD, "key": "K",
                "origin": "o1", "client": 1, "share": {"state": _doc("текст"), "fields": {}}})
    assert relay.room_tabs[RECORD] == "t2"


def test_a_bibliography_is_no_value_of_a_shared_text(monkeypatch):
    """Its abstract, note and closed address stay on this computer: only a submit keeps them here."""
    relay, _, asked = _relay_with_reader(monkeypatch)
    for key, value in (("bib", {"type": "report", "abstract": "Свои слова"}), ("bib_en", {"abstract": "Own words"})):
        with pytest.raises(live.Refused) as e:
            relay.post({"crystal": "crystal", "type": "room.set", "room": "R", "key": key, "value": value})
        assert (e.value.status, e.value.code) == (400, "bad_message") and asked == []
    relay.post({"crystal": "crystal", "type": "room.set", "room": "R", "key": "tags", "value": ["ветер"]})
    assert asked[-1]["key"] == "tags"


def test_an_answer_opens_no_room_and_a_closed_tab_leaves_its_own(monkeypatch):
    relay, reader, asked = _relay_with_reader(monkeypatch)
    sent = []
    reader.send = lambda body: sent.append(body)
    tabs = {t: types.SimpleNamespace(id=t, crystals=["crystal"], marks=set(), push=lambda e, d: None)
            for t in ("t1", "t2")}
    relay.tabs = dict(tabs)
    relay.post({"crystal": "crystal", "tab": "t1", "type": "answer", "record": RECORD, "to": "x", "yes": True})
    assert relay.room_tabs == {}
    relay.post({"crystal": "crystal", "tab": "t1", "type": "room.join", "record": RECORD, "room": "R", "key": "K",
                "client": 1})
    relay.close_tab(tabs["t2"])
    assert sent == [] and relay.room_tabs == {RECORD: "t1"}
    relay.close_tab(tabs["t1"])
    assert sent == [{"type": "room.leave", "room": "R"}] and relay.room_tabs == {} and relay.room_held == {}


def test_a_tab_that_left_its_room_holds_the_record_no_more(monkeypatch):
    """read-9 live-screens-4: t1 joins and leaves; a question for the record reaches t2, and t2 may resume."""
    relay, reader, asked = _relay_with_reader(monkeypatch)
    pushed = {"t1": [], "t2": []}
    relay.tabs = {t: types.SimpleNamespace(id=t, crystals=["crystal"], push=lambda e, d, t=t: pushed[t].append((e, d)))
                  for t in pushed}
    relay.post({"crystal": "crystal", "tab": "t1", "type": "room.join", "record": RECORD, "room": "R", "key": "K",
                "client": 1})
    relay.post({"crystal": "crystal", "tab": "t1", "type": "room.leave", "room": "R"})
    reader._event("ask", '{"record": "wire-%s", "conn": "b"}' % RECORD)
    assert [e for e, _ in pushed["t2"]] == ["ask"]
    got = relay.post({"crystal": "crystal", "tab": "t2", "type": "room.resume", "record": RECORD, "key": "K",
                      "origin": "o1", "client": 2, "share": {"base": "b", "state": _doc("текст"), "fields": {}}})
    assert got == {"room": "R", "key": "K"} and relay.room_tabs[RECORD] == "t2"


def test_a_tab_whose_stream_is_closed_gets_no_room(monkeypatch):
    """read-15 live-road-3: nothing freed the room of a tab that was not there, and every later question about the
    record went to it alone."""
    relay, reader, asked = _relay_with_reader(monkeypatch)
    sent, pushed = [], []
    reader.send = lambda body: sent.append(body)
    join = {"crystal": "crystal", "tab": "t1", "type": "room.join", "record": RECORD, "room": "R", "key": "K",
            "client": 1}
    with pytest.raises(live.Refused) as e:
        relay.post(join)
    assert (e.value.status, e.value.code) == (503, "live_off") and asked == [] and relay.room_tabs == {}
    relay.tabs = {"t1": types.SimpleNamespace(id="t1", crystals=["crystal"])}
    reader.ask = lambda body: relay.tabs.clear() or (200, {"room": "R", "key": "K"})   # closed while it answers
    with pytest.raises(live.Refused) as e:
        relay.post(join)
    assert e.value.code == "live_off" and relay.room_tabs == {} and relay.room_held == {}
    assert sent == [{"type": "room.leave", "room": "R"}]
    relay.tabs = {"t2": types.SimpleNamespace(id="t2", crystals=["crystal"], push=lambda e, d: pushed.append(e))}
    relay.room_tabs[RECORD] = "t1"                            # whatever left it there
    reader._event("ask", '{"record": "wire-%s", "conn": "b"}' % RECORD)
    assert pushed == ["ask"]


def test_room_events_go_to_the_tab_of_the_room_with_local_ids(monkeypatch):
    relay, reader, asked = _relay_with_reader(monkeypatch)
    pushed = {"t1": [], "t2": []}
    relay.tabs = {t: types.SimpleNamespace(id=t, crystals=["crystal"], push=lambda e, d, t=t: pushed[t].append((e, d)))
                  for t in pushed}
    relay.room_tabs[RECORD] = "t1"
    reader._event("room.open", '{"room": "R", "record": "wire-%s", "update": "AA=="}' % RECORD)
    reader._event("room.change", '{"room": "R", "update": "AA==", "version": 1, "from": 2}')
    assert [e for e, _ in pushed["t1"]] == ["room.open", "room.change"] and pushed["t2"] == []
    assert pushed["t1"][0][1]["record"] == RECORD
    reader._event("ask", '{"record": "wire-unknown-elsewhere", "conn": "b"}')
    assert pushed["t2"][-1][1]["record"] == "unknown-elsewhere"       # a question goes to every tab of the crystal


def test_the_versions_screen_names_who_wrote_together():
    assert view._together({"with": [{"uid": "u", "name": "Анна"}], "more": False}) == {"with": ["Анна"],
                                                                                      "more": False}
    assert view._together({"with": [{"uid": "u", "name": None}], "more": False}) == {"with": [], "more": True}
    assert view._together(None) is None
