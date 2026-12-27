"""Заявки (net-14; spec «Доступ», «Заявки»): the sixth request from one address waits for tomorrow; the twenty-first
by one link pushes out the oldest; the hundred-first is refused; the code is neither in the base nor in the log; the
same hash a second time changes nothing; «Принять» makes an invitation that the asker's code opens."""
import uuid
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


def test_requests_without_a_sign_in_are_thirty_a_minute_per_address_private_ones_too():
    from types import SimpleNamespace

    from amemo.service import access, http_asks, problems
    now = [0.0]
    app = SimpleNamespace(state=SimpleNamespace(limits=access.Limits(clock=lambda: now[0])))
    gateway = SimpleNamespace(app=app, state=SimpleNamespace(address="172.30.0.1"))
    for _ in range(30):
        http_asks._counted(gateway)
    with pytest.raises(problems.Problem) as e:
        http_asks._counted(gateway)
    assert (e.value.status, e.value.code) == (429, "too_many_requests") and "Retry-After" in e.value.headers
    http_asks._counted(SimpleNamespace(app=app, state=SimpleNamespace(address="203.0.113.7")))
    now[0] = 61.0
    http_asks._counted(gateway)


def test_the_number_of_waiting_requests_comes_with_the_exchange_and_nothing_else_is_taken():
    """№ 3 «Заявки: N» reads remote.team.asks of the last exchange: a number from 0 is kept, anything else is not."""
    from amemo import team_state

    class Conn:
        def __init__(self):
            self.kept = None

        def execute(self, sql, args=()):
            if sql.startswith("INSERT"):
                self.kept = args[1].obj
            return self

        def fetchone(self):
            return None

    for sent, kept in ((2, 2), (0, 0), (-1, None), (True, None), ("3", None)):
        conn = Conn()
        team_state.remember(conn, "c", {"pass_on": False, "team": {"joined": None, "name": None, "asks": sent}})
        assert conn.kept.get("asks") == kept, sent
    conn = Conn()                                     # a member, an older server: no field, no point
    team_state.remember(conn, "c", {"pass_on": True})
    assert "asks" not in conn.kept


def test_an_answer_names_only_the_known_ways_before_it_touches_the_base():
    for body in ({"accept": True, "as": "boss"}, {"accept": "yes"}, {"accept": True, "role": "owner"}):
        with pytest.raises(asks.AskError) as e:
            asks.answer(None, "0193b7c2-0000-7000-8000-00000000f00a", body, actor=None)
        assert e.value.code == "bad_request", body


def test_keep_goes_to_the_server_only_with_closing_a_link(monkeypatch):
    from types import SimpleNamespace

    from amemo import api, sync
    sent = []
    monkeypatch.setattr(api, "_remote_of", lambda conn, cid: SimpleNamespace(crystal=cid, sync=True))
    monkeypatch.setattr(sync, "forward", lambda conn, remote, method, target, body, agent: sent.append(target))
    lid = "0193b7c2-0000-7000-8000-00000000f00a"
    api.crystal_about_forward(None, "c", agent="person:a", method="DELETE", path=f"about/links/{lid}", keep=True)
    api.crystal_about_forward(None, "c", agent="person:a", method="DELETE", path=f"about/links/{lid}")
    api.crystal_about_forward(None, "c", agent="person:a", method="DELETE", path=f"neighbours/{lid}", keep=True)
    assert sent == [f"/api/v1/about/links/{lid}?keep=1", f"/api/v1/about/links/{lid}", f"/api/v1/neighbours/{lid}"]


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
    rows = kb.execute("SELECT name, state FROM access_ask ORDER BY created_at, id").fetchall()
    assert rows[0][0] == "Вера 1" and [s for _, s in rows] == ["waiting"] * limits.ASKS_BY_LINK    # the oldest is gone
    assert kb.execute("SELECT count(*) FROM access_log WHERE action = 'ask'").fetchone()[0] == 0


def test_the_state_tells_an_administrator_how_many_requests_wait(kb, server):
    from amemo import sync_docs
    _ask(kb, server, 1)
    _ask(kb, server, 2, address="203.0.113.8")
    assert sync_docs._team_state(kb, "admin")["team"]["asks"] == 2
    assert "team" not in sync_docs._team_state(kb, "member")


def test_the_sweep_removes_requests_of_thirty_days(kb, server):
    for n in range(3):
        _ask(kb, server, n, address=None)
    kb.execute("UPDATE access_ask SET expires_at = now() - interval '1 second' WHERE name = 'Вера 0'")
    kb.execute("UPDATE access_ask SET state = 'no', answered_at = now() - interval '31 days' WHERE name = 'Вера 1'")
    assert asks.prune(kb) == 2
    assert [r[0] for r in kb.execute("SELECT name FROM access_ask")] == ["Вера 2"]


def test_the_hundred_first_is_refused(kb, server, monkeypatch):
    monkeypatch.setattr(limits, "ASKS", 3)
    for n in range(3):
        _ask(kb, server, n, address=None)
    with pytest.raises(asks.AskError) as e:
        _ask(kb, server, 4, address=None)
    assert e.value.code == "asks_off"
    kb.execute("UPDATE access_ask SET expires_at = now() - interval '1 second' WHERE name = 'Вера 0'")
    _ask(kb, server, 5, address=None)                        # an expired request holds no place


def test_closing_a_link_closes_its_waiting_requests(kb, server):
    code, _ = _ask(kb, server, 1)
    lid = kb.execute("SELECT link FROM access_ask").fetchone()[0]
    about.link_close(kb, lid, actor=server["admin"])
    assert asks.look(kb, team.digest(code)) == {"state": "closed"} and asks.listing(kb) == {"asks": []}


def test_keep_leaves_the_requests_of_a_closed_link_waiting_and_the_list_counts_them(kb, server):
    code, _ = _ask(kb, server, 1)
    (link,) = about.links(kb)
    assert link["asks"] == 1
    about.link_close(kb, link["id"], actor=server["admin"], keep=True)
    assert asks.look(kb, team.digest(code)) == {"state": "waiting"} and len(asks.listing(kb)["asks"]) == 1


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
    joined = team.join(kb, code, name="zeefy", uid=str(uuid.uuid4()))    # the Profile name of the asker's amemo
    assert (joined["member"]["role"], joined["member"]["name"]) == ("member", "Вера 1")    # the accepted one
    assert asks.listing(kb) == {"asks": []}


def test_declined_and_withdrawn(kb, server):
    code, _ = _ask(kb, server, 1)
    other, _ = _ask(kb, server, 2)
    aid = next(a["id"] for a in asks.listing(kb)["asks"] if a["name"] == "Вера 1")
    asks.answer(kb, aid, {"accept": False}, actor=server["admin"])
    assert asks.look(kb, team.digest(code))["state"] == "no"
    asks.withdraw(kb, team.digest(other))
    assert asks.look(kb, team.digest(other))["state"] == "closed"


def test_an_answer_can_be_taken_back_until_the_person_has_joined(kb, server):
    """«Вернуть» of «Новое»: the request waits again, with the code the asker has; the unused invitation is gone."""
    code, _ = _ask(kb, server, 1)
    aid = asks.listing(kb)["asks"][0]["id"]
    asks.answer(kb, aid, {"accept": False}, actor=server["admin"])
    assert asks.reopen(kb, aid, actor=server["admin"]) and asks.look(kb, team.digest(code)) == {"state": "waiting"}
    asks.answer(kb, aid, {"accept": True, "role": "reader"}, actor=server["admin"])
    assert asks.reopen(kb, aid, actor=server["admin"]) and asks.look(kb, team.digest(code)) == {"state": "waiting"}
    with pytest.raises(team.TeamError):                     # no door is left open behind a taken back answer
        team.join(kb, code, name="Вера")
    asks.answer(kb, aid, {"accept": True, "role": "member"}, actor=server["admin"])
    assert team.join(kb, code, name="Вера")["member"]["role"] == "member"
    assert asks.reopen(kb, aid, actor=server["admin"]) is False                  # she is in already
    assert kb.execute("SELECT count(*) FROM access_log WHERE action = 'ask_reopen'").fetchone()[0] == 2


def test_connect_asks_the_server_once_at_the_click_and_keeps_the_code_at_home(kb, monkeypatch):
    """«Попросить» from the own amemo: only the hash leaves; «Подключить» on a waiting request asks POST /asks/look
    once and joins with the kept code when the answer is yes."""
    from amemo import remote
    sent = []

    def outside(method, url, body=None):
        sent.append((url.rsplit("/api/v1/", 1)[1], body))
        if url.endswith("/about/look"):
            return {"crystal": {"id": "0193b7c2-0000-7000-8000-0000000000b1", "name": "Кухня"}, "features": ["ask"]}
        if url.endswith("/asks/look"):
            return {"state": "yes", "role": "member"}
        return {"state": "waiting"}
    monkeypatch.setattr(remote, "outside", outside)
    made = asks.mine_ask(kb, "https://team2.example.org/about#abcdefgh123", agent="person:test", name="Вера")
    assert made["state"] == "waiting"
    code = kb.execute("SELECT code FROM asked").fetchone()[0]
    assert all(code not in str(body) for _, body in sent)
    joined = []
    asks.mine_connect(kb, made["id"], agent="person:test",
                      connect=lambda url, c: joined.append((url, c)) or {"name": "team2", "crystal": {}})
    assert joined == [("https://team2.example.org", code)] and [p for p, _ in sent][-1] == "asks/look"
    assert kb.execute("SELECT count(*) FROM asked").fetchone()[0] == 0


def test_a_person_whose_connection_was_revoked_may_ask_again(kb, monkeypatch):
    """A revoked connection keeps its token, but its person is not there any more: «Попросить» is not «Вы уже здесь»."""
    from amemo import ids, remote
    crystal = "0193b7c2-0000-7000-8000-0000000000b1"
    kb.execute("INSERT INTO crystal (id, name) VALUES (%s, 'Кухня')", (crystal,))
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, role, sync_state) "
               "VALUES (%s, 'kitchen', 'https://team2.example.org', 'amt_old', %s, 'member', 'revoked')",
               (ids.uuid7(), crystal))

    def outside(method, url, body=None):
        if url.endswith("/about/look"):
            return {"crystal": {"id": crystal, "name": "Кухня"}, "features": ["ask"]}
        return {"state": "waiting"}
    monkeypatch.setattr(remote, "outside", outside)
    made = asks.mine_ask(kb, "https://team2.example.org/about#abcdefgh123", agent="person:test", name="Вера")
    assert made["state"] == "waiting"


def test_a_role_that_is_not_a_word_is_dropped_and_the_list_stays(kb, monkeypatch):
    from amemo import remote
    answers = {"/about/look": {"crystal": {"id": "0193b7c2-0000-7000-8000-0000000000b2", "name": "Злой"},
                               "features": ["ask"]},
               "/asks": {"state": "waiting"}, "/asks/look": {"state": "yes", "role": {"a": 1}}}
    monkeypatch.setattr(remote, "outside", lambda method, url, body=None: answers[url.split("/api/v1", 1)[1]])
    asks.mine_ask(kb, "https://evil.example.org/about#abcdefgh123", agent="person:test", name="Вера")
    kb.execute("UPDATE asked SET next_at = now() - interval '1 second'")
    assert [(a["state"], a["role"]) for a in asks.mine(kb)] == [("yes", None)]


def test_a_lost_answer_keeps_the_code_and_the_next_press_sends_the_same_hash(kb, monkeypatch):
    from amemo import remote
    hashes, lost = [], [True]

    def outside(method, url, body=None):
        if url.endswith("/about/look"):
            return {"crystal": {"id": "0193b7c2-0000-7000-8000-0000000000b3", "name": "Кухня"}, "features": ["ask"]}
        hashes.append(body["code_hash"])
        if lost[0]:
            lost[0] = False
            raise remote.RemoteError("no answer", code="unreachable", status=503)
        return {"state": "waiting"}
    monkeypatch.setattr(remote, "outside", outside)
    link = "https://team2.example.org/about#abcdefgh123"
    with pytest.raises(remote.RemoteError):
        asks.mine_ask(kb, link, agent="person:test", name="Вера")
    asks.mine_ask(kb, link, agent="person:test", name="Вера")
    assert len(hashes) == 2 and hashes[0] == hashes[1]
    assert kb.execute("SELECT count(*) FROM asked").fetchone()[0] == 1


# --- a refused join of a known id waits as a request (net-14 screens, item 4) ---

def _author(kb, name="Ольга") -> uuid.UUID:
    """A uid the server knows only as an author (a row in person without an agent)."""
    from amemo import ids
    uid = ids.uuid7()
    kb.execute("INSERT INTO person (uid, name) VALUES (%s, %s)", (uid, name))
    return uid


def test_a_refused_join_of_an_author_waits_and_this_is_the_author_lets_the_same_code_in(kb, server):
    olga = _author(kb)
    code = team.invite(kb, role="member", actor=server["admin"])["code"]
    with pytest.raises(team.TeamError) as e:
        team.join(kb, code, name="Ольга", uid=str(olga))
    assert e.value.extra == {"reason": "known", "asked": True}
    (row,) = asks.listing(kb)["asks"]
    assert row["uid"] == str(olga) and row["known"] == "author" and row["proven"] is False
    assert row["link"] is None and row["invited_at"] is not None and row["records"] == 0
    with pytest.raises(asks.AskError):                          # a known id is not accepted as a stranger
        asks.answer(kb, row["id"], {"accept": True}, actor=server["admin"])
    asks.answer(kb, row["id"], {"accept": True, "as": "author"}, actor=server["admin"])
    assert asks.look(kb, team.digest(code))["state"] == "yes"
    came = team.join(kb, code, name="Ольга", uid=str(olga))
    assert came["member"]["uid"] == str(olga) and came["member"]["role"] == "member"


def test_this_is_the_author_works_when_the_maker_of_the_invitation_was_demoted_meanwhile(kb, server):
    # asks-second-3: the answer gives the invitation anew, so join does not ask the right of its old maker
    boris = team.join(kb, team.invite(kb, role="admin", actor=server["admin"])["code"], name="Boris")["member"]["uid"]
    olga = _author(kb)
    code = team.invite(kb, role="member", actor=boris)["code"]
    with pytest.raises(team.TeamError):
        team.join(kb, code, name="Ольга", uid=str(olga))
    team.set_role(kb, boris, "member", actor=server["admin"])        # expires the invitations Boris made
    (row,) = asks.listing(kb)["asks"]
    asks.answer(kb, row["id"], {"accept": True, "as": "author"}, actor=server["admin"])
    assert team.join(kb, code, name="Ольга", uid=str(olga))["member"]["uid"] == str(olga)


def test_the_role_of_a_maker_who_lost_the_right_does_not_come_back_with_this_is_the_author(kb, server):
    # read-11: the invitation of a demoted administrator is given anew with the role of the answer, not with his
    boris = team.join(kb, team.invite(kb, role="admin", actor=server["admin"])["code"], name="Boris")["member"]["uid"]
    olga = _author(kb)
    code = team.invite(kb, role="admin", actor=boris)["code"]
    with pytest.raises(team.TeamError):
        team.join(kb, code, name="Ольга", uid=str(olga))
    assert asks.listing(kb)["asks"][0]["role"] == "admin"            # the window names what the click gives
    team.set_role(kb, boris, "member", actor=server["admin"])
    (row,) = asks.listing(kb)["asks"]
    assert row["role"] == "reader"
    asks.answer(kb, row["id"], {"accept": True, "as": "author"}, actor=server["admin"])
    assert team.join(kb, code, name="Ольга", uid=str(olga))["member"]["role"] == "reader"


def test_an_accepted_request_by_a_link_that_turns_out_to_be_an_author_names_the_role_it_was_given(kb, server):
    # read-13 people-0: the window said «читатель», and «Это автор» gave the role of the answer, member
    olga = _author(kb)
    code, _ = _ask(kb, server, 1)
    asks.answer(kb, asks.listing(kb)["asks"][0]["id"], {"accept": True, "role": "member"}, actor=server["admin"])
    with pytest.raises(team.TeamError):
        team.join(kb, code, name="Ольга", uid=str(olga))
    (row,) = asks.listing(kb)["asks"]
    assert (row["uid"], row["role"], row["invited_at"]) == (str(olga), "member", None) and row["link"]


def test_a_declined_refusal_does_not_come_back_by_itself(kb, server):
    olga = _author(kb)
    code = team.invite(kb, role="reader", actor=server["admin"])["code"]
    with pytest.raises(team.TeamError):
        team.join(kb, code, name="Ольга", uid=str(olga))
    asks.answer(kb, asks.listing(kb)["asks"][0]["id"], {"accept": False}, actor=server["admin"])
    with pytest.raises(team.TeamError) as e:
        team.join(kb, code, name="Ольга", uid=str(olga))
    assert e.value.extra == {"reason": "known"} and asks.listing(kb)["asks"] == []


def test_a_removed_member_is_readmitted_from_the_request(kb, server):
    boris = team.join(kb, team.invite(kb, role="member", actor=server["admin"])["code"], name="Boris")
    uid = boris["member"]["uid"]
    team.remove(kb, uuid.UUID(uid), actor=server["admin"])
    code = team.invite(kb, role="reader", actor=server["admin"])["code"]
    with pytest.raises(team.TeamError):
        team.join(kb, code, name="Boris", uid=uid)
    (row,) = asks.listing(kb)["asks"]
    assert row["known"] == "removed" and row["removed_at"] is not None
    asks.answer(kb, row["id"], {"accept": True, "as": "readmit"}, actor=server["admin"])
    assert team.join(kb, code, name="Boris", uid=uid)["member"]["uid"] == uid


def test_the_code_spent_by_another_closes_the_waiting_refusal(kb, server):
    olga = _author(kb)
    code = team.invite(kb, role="reader", actor=server["admin"])["code"]
    with pytest.raises(team.TeamError):
        team.join(kb, code, name="Mallory", uid=str(olga))
    team.join(kb, code, name="Vera")
    assert asks.listing(kb)["asks"] == [] and asks.look(kb, team.digest(code))["state"] == "closed"


def test_a_refused_join_hears_its_answer_from_a_server_in_a_private_network(kb, monkeypatch):
    """asks-second-2: a request born from a refused join asks /asks/look and /asks/withdraw by the road of that join,
    so a server in a home network or on loopback answers too; remote.outside would refuse it before any request."""
    from amemo import remote
    sent = []

    def refuse(*a, **kw):
        raise remote.RemoteError("private", code="address_private", status=400)

    def join_road(method, url, *, body=None, token=None, **kw):
        sent.append((url, token))
        return {"state": "yes", "role": "reader"}
    monkeypatch.setattr(remote, "outside", refuse)
    monkeypatch.setattr(remote, "_request", join_road)
    asks.mine_refused(kb, url="http://127.0.0.1:8770", crystal=None, name="Кухня", code="c" * 43)
    kb.execute("UPDATE asked SET next_at = now() - interval '1 second'")
    assert [(a["state"], a["role"]) for a in asks.mine(kb)] == [("yes", "reader")]
    asks.mine_drop(kb, asks.mine(kb, check=False)[0]["id"])
    assert sent == [("http://127.0.0.1:8770/api/v1/asks/look", None),
                    ("http://127.0.0.1:8770/api/v1/asks/withdraw", None)]
