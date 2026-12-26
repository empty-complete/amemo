"""The channel of who edits on a team server (spec 2026-12-24-amemo-live-editing-design, «Канал», «Кто правит»,
«Проверка»): the Hub in memory and its three routes. The routes are person-only rows of the role table; a beat or a
mark is let in from memory and takes no connection of the pool."""
import uuid

import pytest

from amemo import live, team
from amemo.service import access

pytest_plugins = ["test_service_write"]          # фикстуры kb и start
V1 = "/api/v1"


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


class P:
    def __init__(self, token, person="p", role="member"):
        self.token_id, self.person, self.role, self.name = token, person, role, "Anna"


def _hub(clock=None):
    return live.Hub(clock=clock or Clock(), table=dict(live.TIMES))


def _who(person="00000000-0000-7000-8000-000000000001", token="t1", role="member", name="Anna", device="Laptop"):
    return live.Who(person=person, name=name, role=role, token=token, device=device)


def _events(stream):
    out = []
    while not stream.queue.empty():
        out.append(stream.queue.get_nowait())
    return out


def test_times_change_only_under_test():
    env = {"AMEMO_LIVE_TIMES": "room=30,silence=5,beat=2,sync=5,nonsense=1,check=x"}
    assert live.times(env) == live.TIMES
    short = live.times({**env, "AMEMO_TEST": "1"})
    assert (short["room"], short["silence"], short["beat"], short["sync"]) == (30, 5, 2, 5)
    assert short["check"] == live.TIMES["check"] and "nonsense" not in short


def test_a_pencil_is_seen_by_everyone_with_the_name_and_without_text():
    hub = _hub()
    anna = hub.open(_who())
    boris = hub.open(_who(person="00000000-0000-7000-8000-000000000002", token="t2", name="Boris", device="PC"))
    vera = hub.open(_who(person="00000000-0000-7000-8000-000000000003", token="t3", name="Vera", role="reader"))
    record = str(uuid.uuid4())
    assert hub.message(anna.id, P("t1"), {"type": "editing", "record": record, "on": True}) == 204
    (event, text), = _events(boris)
    assert event == "editing" and '"name":"Boris"' not in text and '"name":"Anna"' in text and record in text
    assert '"device"' not in text                    # the computer of another is never shown
    assert _events(vera)                             # a reader sees it too
    assert hub.hello(vera, ["live"])["editing"][0]["people"][0]["name"] == "Anna"
    # a reader may beat, never mark
    assert hub.message(vera.id, P("t3", role="reader"), {"type": "beat"}) == 204
    with pytest.raises(live.Refused) as e:
        hub.message(vera.id, P("t3", role="reader"), {"type": "editing", "record": record, "on": True})
    assert e.value.status == 403
    hub.close(anna.id)
    (event, text), = [e for e in _events(boris) if e[0] == "editing"]
    assert '"people":[]' in text


def test_my_other_computer_is_named_only_to_me():
    hub = _hub()
    me = "00000000-0000-7000-8000-000000000001"
    laptop = hub.open(_who(person=me, token="t1", device="Laptop"))
    desk = hub.open(_who(person=me, token="t2", device="Desk"))
    record = str(uuid.uuid4())
    hub.message(laptop.id, P("t1"), {"type": "editing", "record": record, "on": True})
    people = hub.hello(desk, [])["editing"][0]["people"]
    assert people == [{"uid": me, "name": "Anna", "since": people[0]["since"], "room": None, "device": "Laptop"}]
    assert hub.hello(laptop, [])["editing"][0]["people"] == []     # its own pencil is not news to itself


def test_limits_of_streams_marks_and_messages():
    clock = Clock()
    hub = _hub(clock)
    streams = [hub.open(_who(token=f"t{i}")) for i in range(6)]
    with pytest.raises(live.Refused) as e:
        hub.open(_who(token="t7"))
    assert (e.value.status, e.value.code) == (429, "too_many")
    for i in range(4):
        clock.now += 1
        hub.message(streams[0].id, P("t0"), {"type": "editing", "record": str(uuid.uuid4()), "on": True})
    with pytest.raises(live.Refused) as e:
        hub.message(streams[0].id, P("t0"), {"type": "editing", "record": str(uuid.uuid4()), "on": True})
    assert e.value.status == 429
    for _ in range(10):
        hub.message(streams[1].id, P("t1"), {"type": "beat"})
    with pytest.raises(live.Refused):
        hub.message(streams[1].id, P("t1"), {"type": "beat"})       # the eleventh within one second
    with pytest.raises(live.Refused) as e:
        hub.message(streams[1].id, P("other"), {"type": "beat"})    # a stream of another token
    assert e.value.code == "no_stream"


def test_a_stream_that_falls_behind_ends():
    hub = _hub()
    slow = hub.open(_who(token="slow"))
    for _ in range(300):                             # nobody takes the events of this stream
        hub.broadcast("look", lambda s: {})
    assert slow.id not in hub.streams and slow.closed == "behind"
    assert _events(slow)[-1] == ("end", '{"reason":"behind"}')


def test_the_check_ends_revoked_streams_and_takes_marks_of_a_new_reader():
    clock = Clock()
    hub = _hub(clock)
    anna = hub.open(_who(token="t1"))
    boris = hub.open(_who(person="00000000-0000-7000-8000-000000000002", token="t2", name="Boris"))
    record = str(uuid.uuid4())
    hub.message(boris.id, P("t2"), {"type": "editing", "record": record, "on": True})
    hub.remember("sha256:t1", P("t1"))
    hub.apply_check({"t2": (True, "reader", "Boris", "PC")}, 5)
    assert anna.id not in hub.streams and _events(anna)[-1] == ("end", '{"reason":"revoked"}')
    assert hub.principal("sha256:t1") is None        # a revoked token stops at once, not after 5 s
    assert hub.editing == {} and boris.who.role == "reader"


def test_look_follows_a_new_change_but_not_more_often_than_every_two_seconds():
    clock = Clock()
    hub = _hub(clock)
    s = hub.open(_who())
    hub.apply_check({"t1": (True, "member", "Anna", None)}, 1)
    assert _events(s) == []                          # the first check only learns where the log is
    hub.apply_check({"t1": (True, "member", "Anna", None)}, 2)
    assert _events(s) == [("look", "{}")]
    clock.now += 1
    hub.apply_check({"t1": (True, "member", "Anna", None)}, 3)
    assert _events(s) == []
    clock.now += 1
    hub.apply_check({"t1": (True, "member", "Anna", None)}, 3)
    assert _events(s) == [("look", "{}")]


def test_silence_drops_a_stream_and_memory_of_a_principal_lasts_five_seconds():
    clock = Clock()
    hub = _hub(clock)
    s = hub.open(_who())
    hub.remember("sha256:x", P("t1"))
    clock.now += live.TIMES["principal"] + 0.1
    assert hub.principal("sha256:x") is None
    clock.now += live.TIMES["silence"]
    hub.silent()
    assert s.id not in hub.streams


def test_the_routes_are_person_only_rows():
    for method, path in (("GET", f"{V1}/live"), ("POST", f"{V1}/live"), ("GET", f"{V1}/live/editing")):
        rule = access.HTTP[(method, path)]
        assert rule.role == access.READER and rule.person
    assert access.FEATURES["live"] == ("GET", f"{V1}/live")


# --- the routes on a team server ---

@pytest.fixture
def server(start, kb):
    made = team.init(kb)
    people = {"admin": team.join(kb, made["invitation"]["code"], name="Anna")}
    people["reader"] = team.join(kb, team.invite(kb, role="reader")["code"], name="Vera")
    return start({"AMEMO_PUBLIC_URL": "https://team.example"}), people


def _auth(people, role, **extra):
    return {"Authorization": f"Bearer {people[role]['token']}", **extra}


def test_a_model_an_agent_token_and_no_token_never_reach_the_channel(server, kb):
    client, people = server
    model = client.get(f"{V1}/live/editing", headers=_auth(people, "admin", **{"X-Amemo-Agent": "model:helper"}))
    assert model.status_code == 403
    admin = people["admin"]
    made = team.agent_token(kb, uuid.UUID(admin["member"]["uid"]), "Claude", token=uuid.UUID(str(admin["token_id"])))
    agent = client.post(f"{V1}/live", json={"type": "beat", "conn": "x"},
                        headers={"Authorization": f"Bearer {made['token']}"})
    assert agent.status_code == 403
    assert client.get(f"{V1}/live/editing").status_code == 401
    # a person reaches the handlers: the list, and a message without its stream is said
    listed = client.get(f"{V1}/live/editing", headers=_auth(people, "reader"))
    assert listed.status_code == 200 and listed.json() == {"editing": []}
    lost = client.post(f"{V1}/live", json={"type": "beat", "conn": "nope"}, headers=_auth(people, "reader"))
    assert lost.status_code == 409 and lost.json()["code"] == "no_stream"


def test_a_message_is_let_in_from_memory_without_the_pool(server, monkeypatch):
    client, people = server
    assert client.get(f"{V1}/live/editing", headers=_auth(people, "admin")).status_code == 200
    from amemo.service import session

    def no_pool(*a, **kw):
        raise AssertionError("the pool was asked")
    monkeypatch.setattr(session, "_authenticate", no_pool)
    assert client.get(f"{V1}/live/editing", headers=_auth(people, "admin")).status_code == 200
