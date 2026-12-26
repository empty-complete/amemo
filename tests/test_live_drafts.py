"""The unsaved shared text on this computer and the relay of the rooms (spec 2026-12-24-amemo-live-editing-design,
«Черновик и разрывы», «Своя служба»): a draft file is deleted only by the rule; a private mark never leaves this
computer; the field room takes the signature off and never reaches the server; one room is open in one tab."""
import os
import stat
import types

import pytest

from amemo import live, live_drafts
from amemo.service import live_relay
from amemo.versions import view

RECORD = "44444444-4444-7444-8444-444444444444"


def _draft(**extra):
    return {"crystal": "c", "room": "r1", "key": "k", "base": {"id": "b", "n": 2}, "version": 5, "dirty": False,
            "left": [], "payload": {"kind": "note", "label": {"ru": "Мачта"}, "body": {"ru": "текст"}}, **extra}


def test_a_draft_file_is_the_persons_alone_and_refuses_a_private_mark(tmp_path):
    saved = live_drafts.save(tmp_path, f"atm:{RECORD}", _draft())
    file = live_drafts.path(tmp_path, RECORD)
    assert saved["ref"] == f"atm:{RECORD}" and stat.S_IMODE(os.stat(file).st_mode) == 0o600
    assert live_drafts.load(tmp_path, RECORD)["version"] == 5 and live_drafts.held(tmp_path, RECORD)
    with pytest.raises(live_drafts.DraftError) as e:
        live_drafts.save(tmp_path, RECORD, _draft(payload={"body": {"ru": "<private>x</private>"}}))
    assert e.value.code == "private_mark"
    with pytest.raises(live_drafts.DraftError) as e:
        live_drafts.save(tmp_path, RECORD, _draft(payload={"body": {"ru": "x" * (live_drafts.MAX + 1)}}))
    assert e.value.code == "too_large"
    assert live_drafts.delete(tmp_path, RECORD) and not live_drafts.held(tmp_path, RECORD)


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
    monkeypatch.setattr(text_signatures, "written", lambda conn, changeset, how: rows.append((str(changeset), how)))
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
    monkeypatch.setattr(relay, "_remote", lambda crystal: ("lab", "u", "t", crystal, True, "remote"))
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
    with pytest.raises(live.Refused) as e:
        relay.post({"crystal": "crystal", "tab": "t1", "type": "answer", "record": RECORD, "to": "x", "yes": True,
                    "share": {"payload": {"body": {"ru": "<private>тайна</private>"}}}})
    assert e.value.code == "private_mark" and asked == []
    got = relay.post({"crystal": "crystal", "tab": "t1", "type": "room.join", "record": RECORD, "room": "R",
                      "key": "K", "client": 1})
    assert got == {"room": "R", "key": "K"} and asked[-1]["record"] == f"wire-{RECORD}" and "tab" not in asked[-1]
    with pytest.raises(live.Refused) as e:
        relay.post({"crystal": "crystal", "tab": "t2", "type": "room.join", "record": RECORD, "room": "R",
                    "key": "K", "client": 2})
    assert e.value.code == "open_elsewhere"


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
                      "share": {"base": "b", "payload": {}, "client": 2}})
    assert got == {"room": "R", "key": "K"} and relay.room_tabs[RECORD] == "t2"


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
