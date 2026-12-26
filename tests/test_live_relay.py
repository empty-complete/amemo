"""The relay of the channel on the own amemo (spec 2026-12-24-amemo-live-editing-design, «Канал», «Чужому серверу»):
one reader per server, nothing of the server trusted on receipt, nothing sent for a crystal in brief or disconnected,
and a pencil sends the id of the record without its text."""
import io
import json
import types

import pytest

from amemo import limits, live, remote
from amemo.service import live_relay


class Conn:
    """A connection of the pool that answers the one question of the relay about the crystal's server."""

    def __init__(self, row, features=("live",)):
        self.row, self.features, self.asked = row, list(features), []

    def execute(self, sql, params=()):
        self.asked.append(sql)
        if "FROM remote" in sql:
            return types.SimpleNamespace(fetchone=lambda: self.row)
        if "FROM meta" in sql:
            return types.SimpleNamespace(fetchone=lambda: (self.features,))
        if "sync_known" in sql:
            return types.SimpleNamespace(fetchone=lambda: ("11111111-1111-7111-8111-111111111111",))
        raise AssertionError(sql)

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def _relay(conn):
    app = types.SimpleNamespace(state=types.SimpleNamespace(pool=types.SimpleNamespace(connection=lambda: conn)))
    return live_relay.Relay(app, table=dict(live.TIMES))


CRYSTAL = "22222222-2222-7222-8222-222222222222"
ROW = ("lab", "https://team.example", "amt_secret", CRYSTAL, True, "33333333-3333-7333-8333-333333333333")


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    from amemo import sync

    sync.SEEN.clear()

    def refuse(*a, **kw):
        raise AssertionError("a request to a server")
    monkeypatch.setattr(remote, "stream", refuse)
    monkeypatch.setattr(remote, "send", refuse)
    monkeypatch.setattr(remote, "_open", refuse)


@pytest.mark.parametrize("row", [None, ROW[:4] + (False,) + ROW[5:]], ids=["disconnected", "in brief"])
def test_a_crystal_in_brief_or_disconnected_sends_nothing(row):
    relay = _relay(Conn(row))
    tab = types.SimpleNamespace(id="t", crystals=[CRYSTAL], pushed=[], push=lambda e, d: tab.pushed.append((e, d)))
    relay.attach(tab)
    assert tab.pushed[-1] == ("hello", {"crystal": CRYSTAL, "live": False}) and relay.readers == {}
    assert relay.editing(CRYSTAL) == []
    assert relay.post({"crystal": CRYSTAL, "type": "editing", "record": CRYSTAL, "on": True}) == 204


def test_a_server_without_live_is_not_asked():
    relay = _relay(Conn(ROW, features=("propose",)))
    tab = types.SimpleNamespace(id="t", crystals=[CRYSTAL], pushed=[], push=lambda e, d: tab.pushed.append((e, d)))
    relay.attach(tab)
    assert tab.pushed[-1][1]["live"] is False and relay.readers == {}


def _reader(relay):
    reader = live_relay.Reader(relay, *ROW[:3], CRYSTAL, ROW[5])
    relay.readers[reader.name] = reader
    relay.local = lambda r, wires: {w: f"local-{w}" for w in wires}
    told = []
    relay.tell = lambda r, e, d: told.append((e, d))
    return reader, told


def test_a_hostile_server_is_cut_to_the_limits():
    relay = _relay(Conn(ROW))
    reader, told = _reader(relay)
    sent = []
    reader.send = lambda body: sent.append(body) or 204
    rows = [{"record": f"r{i}", "people": [{"uid": "u", "name": "A"}]} for i in range(10_000)]
    reader._event("hello", json.dumps({"format": live.FORMAT, "conn": "c1", "editing": rows}))
    assert len(reader.editing) == limits.LIVE_EDITING_IN and reader.open
    reader._event("editing", json.dumps({"record": "r-new", "people": [{"uid": "u"}]}))
    assert len(reader.editing) == limits.LIVE_EDITING_IN               # still not more
    reader._event("room.open", json.dumps({"room": "x", "payload": "y" * 100}))   # a room it never entered
    reader._event("hello", json.dumps({"format": "amem.live/9", "conn": "c2"}))
    assert reader.reason == "format"


def test_an_event_over_a_megabyte_closes_the_stream(monkeypatch):
    relay = _relay(Conn(ROW))
    reader, _ = _reader(relay)
    big = b"event: editing\ndata: " + b"x" * (limits.LIVE_EVENT_IN + 10) + b"\n\n"
    monkeypatch.setattr(remote, "stream", lambda *a, **kw: (io.BytesIO(big), types.SimpleNamespace(kill=lambda: 0)))
    with pytest.raises(ValueError):
        reader._read()


def test_a_pencil_sends_the_id_and_nothing_else():
    relay = _relay(Conn(ROW))
    reader, _ = _reader(relay)
    reader.open, reader.conn = True, "c1"
    sent = []
    reader.send = lambda body: sent.append(body) or 204
    record = "44444444-4444-7444-8444-444444444444"
    assert relay.post({"crystal": CRYSTAL, "type": "editing", "record": f"atm:{record}", "on": True,
                       "payload": {"body": "secret text"}}) == 204
    assert sent == [{"type": "editing", "record": "11111111-1111-7111-8111-111111111111", "on": True}]


def test_look_wakes_the_exchange_of_that_server(monkeypatch):
    from amemo import sync

    relay = _relay(Conn(ROW))
    reader, _ = _reader(relay)
    sync.LOOK.pop("lab", None)
    reader._event("look", "{}")
    assert sync.LOOK["lab"].is_set()
    sync.LOOK["lab"].clear()
    reader._event("look", "{}")                    # again within 5 s: the exchange is not asked twice
    assert not sync.LOOK["lab"].is_set()


def test_a_fourth_tab_reads_the_list_instead():
    relay = _relay(Conn(ROW))
    import asyncio

    async def open_four():
        for _ in range(limits.LIVE_TABS):
            relay.open_tab([CRYSTAL])
        with pytest.raises(live.Refused) as e:
            relay.open_tab([CRYSTAL])
        return e.value
    refused = asyncio.run(open_four())
    assert (refused.status, refused.code) == (503, "live_full")
