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


@pytest.mark.parametrize("row", [None, ROW[:4] + (False,) + ROW[5:]], ids=["disconnected", "in brief"])
def test_a_crystal_disconnected_under_an_open_tab_closes_its_stream(row):
    # read-20 brief-4: the reader held the stream and sent beat to the server for as long as the page was open
    conn = Conn(ROW)
    relay = _relay(conn)
    reader, told = _reader(relay)
    relay.tabs["t"] = types.SimpleNamespace(id="t", crystals=[CRYSTAL], marks=set())
    relay.sweep()
    assert relay.readers == {"lab": reader} and not reader.stopped.is_set() and told == []
    conn.row = row
    relay.sweep()
    assert relay.readers == {} and reader.stopped.is_set() and told == [("hello", {"live": False})]


def test_a_crystal_that_moved_under_an_open_tab_is_read_at_its_new_address(monkeypatch):
    # read-21 brief-0: after «Перейти» or a new link the old reader asked the old address until the page was closed
    monkeypatch.setattr(live_relay.Reader, "run", lambda self: None)
    conn = Conn(ROW)
    relay = _relay(conn)
    reader, _ = _reader(relay)
    relay.tabs["t"] = types.SimpleNamespace(id="t", crystals=[CRYSTAL], marks=set())
    for moved in (("lab", "https://new.example", *ROW[2:]), ("lab", "https://new.example", "amt_new", *ROW[3:])):
        conn.row = moved
        relay.sweep()
        now = relay.readers["lab"]
        assert now is not reader and reader.stopped.is_set() and not now.stopped.is_set()
        assert (now.url, now.token) == moved[1:3]
        relay.sweep()
        assert relay.readers["lab"] is now                          # the same connection: the same reader
        reader = now


def test_a_database_that_does_not_answer_stops_no_reader():
    relay = _relay(Conn(ROW))
    reader, told = _reader(relay)
    relay.tabs["t"] = types.SimpleNamespace(id="t", crystals=[CRYSTAL], marks=set())
    relay._remote = lambda crystal: (_ for _ in ()).throw(OSError("the database is away"))
    relay.sweep()
    assert relay.readers == {"lab": reader} and told == []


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


def test_an_event_over_the_limit_closes_the_stream(monkeypatch):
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


def test_a_change_of_the_talk_is_told_to_the_tabs_of_its_person_that_ask():
    relay = _relay(Conn(ROW))
    import asyncio

    async def told():
        tabs = [relay.open_tab([], "ann"), relay.open_tab([], "bob"), relay.open_tab([CRYSTAL])]
        relay.talk("ann", "t1")
        await asyncio.sleep(0)
        return [[tab.queue.get_nowait() for _ in range(tab.queue.qsize())] for tab in tabs]
    assert asyncio.run(told()) == [[("talk", {"thread": "t1"})], [], []]


LOCAL_BASE, WIRE_BASE = "55555555-5555-7555-8555-555555555555", "66666666-6666-7666-8666-666666666666"
LOCAL_REF, WIRE_REF = "77777777-7777-7777-8777-777777777777", "88888888-8888-7888-8888-888888888888"


class IdConn(Conn):
    """Also answers sync_ids: a revision and a record of this crystal whose wire ids differ from the local ones."""

    def execute(self, sql, params=()):
        if "FROM version_pair" in sql:                 # held(): no copy of another crystal's record here
            return types.SimpleNamespace(fetchall=lambda: [])
        if "crystal <> %s" in sql:                     # no reference to another crystal
            return types.SimpleNamespace(fetchone=lambda: None)
        if "a.origin IS NOT NULL" in sql:
            pairs = [(LOCAL_BASE, WIRE_BASE), (LOCAL_REF, WIRE_REF)]
            wanted = set(params["ids"])
            inward = "a.origin = ANY" in sql
            return types.SimpleNamespace(fetchall=lambda: [p for p in pairs if (p[1] if inward else p[0]) in wanted])
        return super().execute(sql, params)


def test_a_room_message_gives_the_tab_the_answer_of_the_server_and_speaks_its_ids(monkeypatch):
    """read-2 live-2: remote.send gives bytes; the relay lost every answer ({room, key}, the frozen version) and
    every refusal code, and sent share.base and references as local ids."""
    relay = _relay(IdConn(ROW))
    reader, _ = _reader(relay)
    reader.open, reader.conn = True, "c1"
    sent = []

    def send(url, token, path, body, **kw):
        sent.append(body)
        if body["type"] == "room.join":
            return 404, b'{"code": "no_room", "detail": "no such room"}'
        return 200, b'{"room": "r1", "key": "k1"}'
    monkeypatch.setattr(remote, "send", send)
    relay.tabs["t"] = types.SimpleNamespace(id="t", crystals=[CRYSTAL], push=lambda e, d: None)
    record = "44444444-4444-7444-8444-444444444444"
    share = {"base": LOCAL_BASE, "state": "AAA=", "fields": {"see_also": [f"atm:{LOCAL_REF}"]}, "slot": "ru"}
    got = relay.post({"crystal": CRYSTAL, "tab": "t", "type": "room.resume", "record": f"atm:{record}", "key": "k1",
                      "origin": record, "client": 1, "share": share})
    assert got == {"room": "r1", "key": "k1"}
    assert sent[0]["share"]["base"] == WIRE_BASE and sent[0]["share"]["fields"]["see_also"] == [f"atm:{WIRE_REF}"]
    assert sent[0]["share"]["state"] == "AAA=" and sent[0]["origin"] == record       # the lineage is not an id of ours
    with pytest.raises(live.Refused) as e:
        relay.post({"crystal": CRYSTAL, "tab": "t", "type": "room.join", "room": "r1", "key": "k1", "client": 1})
    assert (e.value.status, e.value.code) == (404, "no_room")


def test_the_fields_of_a_room_event_come_in_as_local_ids():
    relay = _relay(IdConn(ROW))
    reader, _ = _reader(relay)
    tab = types.SimpleNamespace(id="t", crystals=[CRYSTAL], pushed=[], push=lambda e, d: tab.pushed.append((e, d)))
    relay.tabs["t"] = tab
    relay.room_event(reader, "room.set", {"room": "r1", "key": "see_also", "value": [f"atm:{WIRE_REF}"]})
    assert tab.pushed[-1][1]["value"] == [f"atm:{LOCAL_REF}"]


def test_a_closed_tab_is_removed_although_its_scope_is_cancelled():
    """read-2 live-3: the disconnect of the browser cancels the stream; close_tab must still run."""
    import asyncio

    import anyio

    from amemo.service import http_live

    relay = _relay(Conn(ROW))

    async def run():
        tab = relay.open_tab([CRYSTAL])
        tab.queue = asyncio.Queue()
        async with anyio.create_task_group() as tg:
            async def consume():
                async for _ in http_live._tab_events(relay, tab):
                    pass
            tg.start_soon(consume)
            await anyio.sleep(0.05)
            tg.cancel_scope.cancel()
    asyncio.run(run())
    assert relay.tabs == {}


def test_a_beat_the_server_does_not_know_makes_the_reader_read_again():
    """read-2 live-4: after a long sleep each beat got 409 no_stream and the reader stayed «open» for ever."""
    relay = _relay(Conn(ROW))
    reader, _ = _reader(relay)
    reader.open, reader.conn = True, "c1"
    killed = []
    reader.watch = types.SimpleNamespace(kill=lambda: killed.append(1))
    relay.times = {**relay.times, "beat": 0.01}

    def send(body):
        reader.open = False                      # one round of the loop
        return 409
    reader.open = True
    reader.send = send
    reader._beat()
    assert killed == [1]


PERSONAL = "99999999-9999-7999-8999-999999999999"     # a record of the personal crystal: no copy in the cloud one


class CrystalConn(IdConn):
    """Also answers held() (nothing held) and the question whether a reference is a row of another crystal."""

    def execute(self, sql, params=()):
        if "crystal <> %s" in sql:
            refs, crystal = params
            return types.SimpleNamespace(fetchone=lambda: (1,) if PERSONAL in refs and crystal == CRYSTAL else None)
        return super().execute(sql, params)


def test_a_private_id_never_goes_into_a_shared_text():
    """net-16-rest: a reference to a record outside the cloud crystal left as the id of this computer."""
    relay = _relay(CrystalConn(ROW))
    reader, _ = _reader(relay)
    out = relay.ids(reader, {"value": [f"atm:{LOCAL_REF}"], "share": {"base": LOCAL_BASE}}, inward=False)
    assert out == {"value": [f"atm:{WIRE_REF}"], "share": {"base": WIRE_BASE}}
    with pytest.raises(live.Refused) as e:
        relay.ids(reader, {"value": [f"atm:{PERSONAL}"]}, inward=False)
    assert (e.value.status, e.value.code) == (422, "personal_reference")


class TwinConn(CrystalConn):
    """The server's id of the referenced record is also the id of a row of the personal crystal here."""

    def execute(self, sql, params=()):
        if "crystal <> %s" in sql:
            return types.SimpleNamespace(fetchone=lambda: (1,) if {PERSONAL, WIRE_REF} & set(params[0]) else None)
        return super().execute(sql, params)


def test_a_record_that_stands_in_two_crystals_here_goes_into_a_shared_text():
    """read-15 live-road-2: the question «a row of another crystal?» was asked about the server's id, so the way back
    into the room was refused for good."""
    relay = _relay(TwinConn(ROW))
    reader, _ = _reader(relay)
    assert relay.ids(reader, {"value": [f"atm:{LOCAL_REF}"]}, inward=False) == {"value": [f"atm:{WIRE_REF}"]}
    with pytest.raises(live.Refused) as e:
        relay.ids(reader, {"value": [f"atm:{PERSONAL}"]}, inward=False)
    assert e.value.code == "personal_reference"
