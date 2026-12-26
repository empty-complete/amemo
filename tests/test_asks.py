"""Заявки (net-14; spec «Доступ», «Заявки»): the sixth request from one address waits for tomorrow; the twenty-first
by one link pushes out the oldest; the hundred-first is refused; the code is neither in the base nor in the log; the
same hash a second time changes nothing; «Принять» makes an invitation that the asker's code opens."""
from datetime import datetime, timedelta, timezone

import pytest

from amemo import about, asks, limits, team

pytest_plugins = ["test_service_write"]       # фикстура kb


# --- no database ---

def test_the_answer_is_asked_every_five_minutes_the_first_day_then_every_hour_and_never_after_an_answer():
    now = datetime(2026, 12, 26, 12, tzinfo=timezone.utc)
    assert asks.due("waiting", now - timedelta(hours=2), now, now) == now + timedelta(minutes=5)
    assert asks.due("waiting", now - timedelta(days=2), now, now) == now + timedelta(hours=1)
    assert asks.due("yes", now, now, now) > now + timedelta(days=365)


def test_a_code_made_here_leaves_only_as_its_hash():
    code, hashed = asks.new_code()
    assert len(code) >= 43 and hashed == team.digest(code) and code not in hashed


# --- a database ---

@pytest.fixture
def server(kb):
    made = team.init(kb)
    admin = team.join(kb, made["invitation"]["code"], name="Anna")
    link = about.link_create(kb, "для лаборатории", actor=admin["member"]["uid"])
    return {"admin": admin["member"]["uid"], "link": link["code"]}


def _ask(kb, server, n: int, address="203.0.113.7", **kw):
    code, hashed = asks.new_code()
    return code, asks.ask(kb, {"link": server["link"], "code_hash": hashed, "name": f"Вера {n}", **kw},
                          address=address)


def test_the_sixth_request_from_one_address_waits_for_tomorrow(kb, server):
    for n in range(limits.ASKS_A_DAY):                       # only a public address is counted (asks._public)
        _ask(kb, server, n, address="8.8.8.8")
    with pytest.raises(asks.AskError) as e:
        _ask(kb, server, 9, address="8.8.8.8")
    assert (e.value.status, e.value.code) == (429, "too_many") and e.value.extra["retry_after"] > 3600
    _ask(kb, server, 10, address="8.8.4.4")                  # another address is counted apart


def test_the_twenty_first_by_one_link_pushes_out_the_oldest(kb, server):
    for n in range(limits.ASKS_BY_LINK + 1):
        _ask(kb, server, n, address=f"198.51.100.{n}")
    states = [r[0] for r in kb.execute("SELECT state FROM access_ask ORDER BY created_at, id")]
    assert states[0] == "closed" and states[1:] == ["waiting"] * limits.ASKS_BY_LINK


def test_the_hundred_first_is_refused(kb, server, monkeypatch):
    monkeypatch.setattr(limits, "ASKS", 3)
    for n in range(3):
        _ask(kb, server, n, address=None)
    with pytest.raises(asks.AskError) as e:
        _ask(kb, server, 4, address=None)
    assert e.value.code == "asks_off"


def test_a_wrong_link_and_a_bad_hash_answer_alike(kb, server):
    for body in ({"link": "wrong-link-code", "code_hash": team.digest("x"), "name": "Вера"},
                 {"link": server["link"], "code_hash": "not-a-hash", "name": "Вера"}):
        with pytest.raises(asks.AskError) as e:
            asks.ask(kb, body)
        assert e.value.status == 404


def test_the_same_hash_twice_changes_nothing_and_the_code_is_nowhere(kb, server):
    code, hashed = asks.new_code()
    body = {"link": server["link"], "code_hash": hashed, "name": "Вера", "note": "из лаборатории"}
    assert asks.ask(kb, body) == {"state": "waiting"}
    assert asks.ask(kb, {**body, "name": "Другая"}) == {"state": "waiting"}
    assert kb.execute("SELECT count(*), min(name) FROM access_ask").fetchone() == (1, "Вера")
    dump = str(kb.execute("SELECT array_agg(a::text) FROM access_ask a").fetchone()) + \
        str(kb.execute("SELECT array_agg(l::text) FROM access_log l").fetchone())
    assert code not in dump


def test_accepted_request_lets_the_asker_join_with_its_code(kb, server):
    code, _ = _ask(kb, server, 1)
    aid = asks.listing(kb)["asks"][0]["id"]
    assert asks.look(kb, team.digest(code)) == {"state": "waiting"}
    assert asks.answer(kb, aid, {"accept": True, "role": "member"}, actor=server["admin"])["state"] == "yes"
    assert asks.look(kb, team.digest(code)) == {"state": "yes", "role": "member"}
    joined = team.join(kb, code, name="Вера")
    assert joined["member"]["role"] == "member"
    assert asks.listing(kb) == {"asks": []}


def test_declined_and_withdrawn(kb, server):
    code, _ = _ask(kb, server, 1)
    other, _ = _ask(kb, server, 2)
    aid = next(a["id"] for a in asks.listing(kb)["asks"] if a["name"] == "Вера 1")
    asks.answer(kb, aid, {"accept": False}, actor=server["admin"])
    assert asks.look(kb, team.digest(code))["state"] == "no"
    asks.withdraw(kb, team.digest(other))
    assert asks.look(kb, team.digest(other))["state"] == "closed"
