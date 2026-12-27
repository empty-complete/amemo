"""net-1b, review of access («Доступ»): what a server says about people concerns only the owner of this computer
(client-1, client-2, client-3, client-4, client-5, client-9), a removed member stays removed (door-1, rights-3), and
a device link for a person whose own amemo has another id connects with one press (F3). Each test fails without
its repair."""

import gzip
import uuid

import pytest

from amemo import api, db, identity, remote, sync, team
from amemo.ids import uuid7
from test_team import authored
from test_team_crystal_ui import PERSON, URL, V1, _through, _unused, local  # noqa: F401
from test_team_service import auth

pytest_plugins = ["test_team_service", "sync_support"]


# --- client-1: a join answer for another uid ---

def test_a_join_answer_that_names_another_person_is_refused_and_its_token_revoked(server_, world, kb, pg2,
                                                                                    monkeypatch):
    http = server_()
    db.prepare(pg2)
    calls, given = [], []
    real = _through(http, calls=calls)

    def lying(method, url, **kw):
        answer = real(method, url, **kw)
        if url.endswith("/api/v1/join"):
            given.append(answer["token"])
            answer["member"] = {**answer["member"], "uid": world["member"]["uid"]}
        return answer
    monkeypatch.setattr(remote, "_request", lying)
    made = team.invite(kb, role="member")
    with pytest.raises(remote.RemoteError) as refused:
        remote.add(pg2, URL, made["code"], agent="person:gleb")
    assert refused.value.code == "bad_answer"
    assert pg2.execute("SELECT count(*) FROM remote").fetchone()[0] == 0
    assert team.authenticate(kb, given[0]) is None                       # the token of that join is revoked
    assert any(m == "DELETE" and "/team/tokens/" in p for m, p in calls)


def test_a_server_renames_only_the_owner_of_this_computer(two):
    """A connection made before the repair may hold a foreign uid: the server's name does not reach that person."""
    a, server = two["a"], two["server"]
    a.exchange()
    foreign = uuid7()
    a.conn.execute("INSERT INTO person (uid, name) VALUES (%s, %s)", (foreign, identity.find(a.conn, a.agent)["name"]))
    a.conn.execute("UPDATE remote SET member = %s WHERE name = 'team'", (foreign,))
    team.set_name(server, uuid.UUID(a.uid), "Вера")
    a.exchange()
    assert a.conn.execute("SELECT name FROM person WHERE uid = %s", (foreign,)).fetchone()[0] != "Вера"


# --- client-2: a name from the server passes the check of a new name ---

@pytest.mark.parametrize("bad", ["", "   ", "В" * (identity.NAME_MAX + 1), "Ве\u202eра", "Ве\nра", "Ве\u200dра"])
def test_a_name_from_the_server_that_fails_the_check_is_not_taken(two, bad):
    a, server = two["a"], two["server"]
    a.exchange()
    mine = identity.find(a.conn, a.agent)["name"]
    remembered = identity.name_sent(a.conn)["servers"]
    server.execute("UPDATE person SET name = %s WHERE uid = %s", (bad, a.uid))
    a.exchange()
    assert identity.find(a.conn, a.agent)["name"] == mine
    assert identity.name_sent(a.conn)["servers"] == remembered


# --- client-9: only the name confirmed with «Имя изменится везде.» goes out ---

def test_a_name_changed_later_without_the_line_stays_here(two):
    a, server = two["a"], two["server"]
    a.exchange()
    a.transport.cut = True
    identity.rename(a.conn, a.agent, "Алекс П.", everywhere=True)
    identity.rename(a.conn, a.agent, "Кот")                        # no line on the screen: only here
    a.transport.cut = False
    a.exchange()
    assert team.member(server, a.uid)["name"] == "Алекс П."
    assert identity.find(a.conn, a.agent)["name"] == "Кот"
    assert not identity.name_sent(a.conn)["pending"]


def test_a_waiting_list_of_the_older_form_sends_the_current_name(two):
    from psycopg.types.json import Jsonb

    a, server = two["a"], two["server"]
    a.exchange()
    rid = str(sync.get(a.conn, "team").id)
    identity.rename(a.conn, a.agent, "Алексей")
    held = identity.name_sent(a.conn)
    a.conn.execute("UPDATE meta SET value = %s WHERE key = 'name_sent'",
                   (Jsonb({"everywhere": True, "pending": [rid], "servers": held["servers"]}),))
    a.exchange()
    assert team.member(server, a.uid)["name"] == "Алексей"


# --- client-3: a 401 of another server never asks for a sign-in at home ---

def test_a_401_of_the_server_behind_a_link_is_a_line_in_the_window_not_a_sign_in(local, monkeypatch):  # noqa: F811
    def guarded(method, url, **kw):
        raise remote.RemoteError("the server answered 401", code="http_401", status=401)
    monkeypatch.setattr(remote, "_request", guarded)
    seen = local.post(f"{V1}/remotes/preview", json={"url": "https://proxy.example.org", "code": "c" * 64},
                      headers=PERSON)
    assert seen.status_code == 409 and seen.json()["code"] == "bad_answer"


def test_a_revoked_token_of_this_computer_is_a_conflict_at_home_not_a_sign_in():
    from amemo.service.problems import to_problem

    problem = to_problem(sync.SyncError("the server no longer accepts this device", code="revoked", status=401))
    assert (problem.status, problem.code) == (409, "access_revoked")


# --- client-4: gzip is counted before it is unpacked ---

class _Endless:
    """A gzip answer that never ends: head first, then tail again and again."""

    headers = {"Content-Encoding": "gzip"}
    length = None

    def __init__(self, head: bytes, tail: bytes):
        self.head, self.tail, self.given = head, tail, 0

    def read1(self, n: int) -> bytes:
        if self.head:
            out, self.head = self.head, b""
            return out
        self.given += 1
        if self.given > 5000:                                   # without the repair the read never ends
            raise AssertionError("the endless answer was read past the limit")
        return self.tail


def test_bytes_after_the_end_of_the_gzip_stream_break_the_answer():
    answer = _Endless(gzip.compress(b'{"last": 1}'), b"x" * (64 << 10))
    with pytest.raises(sync.TransportError):
        sync._read(answer)
    assert answer.given <= 1


def test_endless_empty_blocks_end_at_the_limit_of_compressed_bytes():
    header = b"\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\xff"
    answer = _Endless(header, b"\x00\x00\x00\xff\xff" * 13107)        # empty stored blocks, about 64 KiB each
    with pytest.raises(sync.SyncError) as e:
        sync._read(answer)
    assert e.value.code == "page_too_large" and answer.given < 1100


# --- client-5: «Да» to «созданный заново?» holds for «Повторить» ---

def test_the_short_repeat_answer_keeps_the_records_and_the_member_of_the_first_preview(pg2, monkeypatch):
    db.prepare(pg2)
    crystal = {"id": str(uuid7()), "name": "Новый"}
    first = {"crystal": crystal, "role": "member", "device": True, "expires_at": "2026-12-31T00:00:00+00:00",
             "format": sync.FORMAT, "records": [str(uuid7()) for _ in range(3)],
             "member": {"uid": str(uuid7()), "name": "Анна"}}
    answers = [first, {"crystal": crystal, "role": "member", "device": True, "repeat": True,
                       "expires_at": first["expires_at"], "format": sync.FORMAT}]
    monkeypatch.setattr(remote, "_request", lambda method, url, **kw: answers.pop(0))
    remote.preview(pg2, URL, "c" * 64, agent="person:gleb")
    remote.preview(pg2, URL, "c" * 64, agent="person:gleb")
    kept = remote.kept_preview(remote.base_url(URL), "c" * 64)
    assert kept["records"] == first["records"] and kept["member"] == first["member"] and kept["repeat"] is True


# --- door-1, rights-3: removal closes every code that lets this uid in ---

def test_a_removed_author_does_not_come_back_with_a_second_author_invitation(server_, world, kb, store, docs):
    http = server_()
    olga = uuid7()
    authored(kb, store, docs, olga, "Кронштейн")
    admin = auth(world, "admin")
    codes = []
    for _ in range(2):
        made = http.post(f"{V1}/team/invitations", json={"role": "member", "author": str(olga)}, headers=admin)
        assert made.status_code == 201, made.text
        codes.append(made.json()["code"])
    joined = http.post(f"{V1}/join", json={"code": codes[0], "uid": str(olga), "name": "Ольга"})
    assert joined.status_code == 201, joined.text
    assert http.delete(f"{V1}/team/members/{olga}", headers=admin).status_code == 200
    again = http.post(f"{V1}/join", json={"code": codes[1], "uid": str(olga), "name": "Ольга"})
    assert again.status_code == 403 and again.json()["code"] == "invitation_invalid"
    assert team.member(kb, olga)["removed_at"] is not None


# --- F3: «Вы там: Анна» · «Подключить» takes the id from there ---

def test_a_device_link_for_another_id_connects_with_one_press_and_takes_that_id(server_, world, kb, pg2, monkeypatch):
    http = server_()
    db.prepare(pg2)
    monkeypatch.setattr(remote, "_request", _through(http))
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: None)
    monkeypatch.setattr(sync, "attach", lambda conn, name, transport=None, **kw: None)
    before = identity.show(pg2, "person:gleb")["uid"]
    boris = world["member"]["uid"]
    made = team.invite(kb, member=boris)
    seen = api.remote_preview(pg2, agent="person:gleb", url=URL, code=made["code"])
    assert seen["member"]["uid"] == boris and before != boris
    api.remote_connect(pg2, agent="person:gleb", url=URL, code=made["code"], member=boris)
    assert identity.show(pg2, "person:gleb")["uid"] == boris
    assert pg2.execute("SELECT count(*) FROM person WHERE uid = %s", (before,)).fetchone()[0] == 0
    assert str(pg2.execute("SELECT member FROM remote").fetchone()[0]) == boris


def test_a_device_link_for_another_id_is_refused_before_the_code_is_spent_when_connections_hold_the_own_id(
        server_, world, kb, pg2, monkeypatch):
    http = server_()
    db.prepare(pg2)
    monkeypatch.setattr(remote, "_request", _through(http))
    mine = identity.show(pg2, "person:gleb")["uid"]
    pg2.execute("INSERT INTO remote (id, name, url, token, crystal, crystal_name, role, state, sync, member) VALUES "
                "(%s, 'other', 'https://other.example.org', 'amt_x', %s, 'Другой', 'member', 'connected', true, %s)",
                (uuid7(), uuid7(), mine))
    made = team.invite(kb, member=world["member"]["uid"])
    with pytest.raises(remote.RemoteError) as refused:
        api.remote_connect(pg2, agent="person:gleb", url=URL, code=made["code"])
    assert refused.value.code == "identity_remote"
    assert _unused(kb, made) and identity.show(pg2, "person:gleb")["uid"] == mine


def test_an_author_invitation_advises_the_key_file_only_where_it_brings_the_id(server_, world, kb, store, docs, pg2,
                                                                              monkeypatch):
    """a20: on a computer connected under its own id the entered key would become a former one and the join would be
    refused all the same, so the answer is «another id», not the key file."""
    http = server_()
    db.prepare(pg2)
    monkeypatch.setattr(remote, "_request", _through(http))
    olga = uuid7()
    authored(kb, store, docs, olga, "Кронштейн")
    made = team.invite(kb, role="member", author=str(olga))
    with pytest.raises(remote.RemoteError) as refused:
        remote.add(pg2, URL, made["code"], agent="person:gleb")
    assert refused.value.code == "identity_mismatch" and "key file" in str(refused.value)
    pg2.execute("INSERT INTO remote (id, name, url, token, crystal, crystal_name, role, state, sync, member) VALUES "
                "(%s, 'other', 'https://other.example.org', 'amt_x', %s, 'Другой', 'member', 'connected', true, %s)",
                (uuid7(), uuid7(), identity.show(pg2, "person:gleb")["uid"]))
    with pytest.raises(remote.RemoteError) as refused:
        remote.add(pg2, URL, made["code"], agent="person:gleb")
    assert refused.value.code == "identity_remote" and "key file" not in str(refused.value)
    assert _unused(kb, made)


def test_amemo_remote_add_takes_another_id_only_when_told_so(server_, world, kb, pg2, monkeypatch):
    # review-train-1 [server]: the command line changed this base's id without showing or asking
    http = server_()
    db.prepare(pg2)
    monkeypatch.setattr(remote, "_request", _through(http))
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: None)
    monkeypatch.setattr(sync, "attach", lambda conn, name, transport=None, **kw: None)
    mine, boris = identity.show(pg2, "person:gleb")["uid"], world["member"]["uid"]
    made = team.invite(kb, member=boris)
    with pytest.raises(remote.RemoteError) as refused:
        remote.add(pg2, URL, made["code"], agent="person:gleb")
    assert refused.value.code == "identity_mismatch" and "Boris" in str(refused.value)
    assert _unused(kb, made) and identity.show(pg2, "person:gleb")["uid"] == mine
    remote.add(pg2, URL, made["code"], agent="person:gleb", adopt=True)
    assert identity.show(pg2, "person:gleb")["uid"] == boris


# --- rights-6: the token of the request is marked, so «Выйти» closes exactly it ---

def test_the_token_list_marks_the_token_of_the_request(server_, world, kb):
    http = server_()
    listed = http.get(f"{V1}/team/tokens", headers=auth(world, "member")).json()["tokens"]
    assert [t["id"] for t in listed if t["current"]] == [world["member"]["token_id"]]
    everyone = http.get(f"{V1}/team/tokens?all=1", headers=auth(world, "admin")).json()["tokens"]
    assert [t["id"] for t in everyone if t["current"]] == [world["admin"]["token_id"]]
    gone = http.delete(f"{V1}/team/tokens/{world['member']['token_id']}", headers=auth(world, "member"))
    assert gone.status_code == 200 and team.authenticate(kb, world["member"]["token"]) is None


# --- second reading of 270, point 3: a hidden character is one short refusal, its code only in the log ---

def test_a_name_with_a_hidden_character_is_refused_in_one_line_and_the_code_is_kept(server_, world, caplog):
    http = server_()
    made = http.post(f"{V1}/team/invitations", json={"role": "member"}, headers=auth(world, "admin"))
    assert made.status_code == 201, made.text
    code = made.json()["code"]
    with caplog.at_level("INFO", logger="amemo.team"):
        refused = http.post(f"{V1}/join", json={"code": code, "name": "Ан\u200dна"})
    assert refused.status_code == 400 and refused.json()["code"] == "hidden_character"
    assert "U+" not in refused.json()["detail"]
    assert "U+200D" in caplog.text                       # the code of the character stays in the service log
    joined = http.post(f"{V1}/join", json={"code": code, "name": "Анна \u2764\ufe0f"})
    assert joined.status_code == 201, joined.text         # the code is not spent; an honest emoji passes


def test_the_own_name_with_a_hidden_character_is_refused_at_home(local):  # noqa: F811
    refused = local.patch(f"{V1}/identity", json={"name": "Ан\u200dна"}, headers=PERSON)
    assert refused.status_code == 400 and refused.json()["code"] == "hidden_character"
    assert "U+" not in refused.json()["detail"]
    joined = "Анна \U0001f469\u200d\U0001f4bb"             # an emoji made of two: its joiner is honest
    kept = local.patch(f"{V1}/identity", json={"name": joined}, headers=PERSON)
    assert kept.status_code == 200 and kept.json()["name"] == joined


def test_the_app_adopts_only_the_id_the_window_showed(server_, world, kb, pg2, monkeypatch):
    """people-repairs-1: «Подключить» берёт id приглашения устройства, только если окно показало «Вы там» с этим id;
    свежий предпросмотр, назвавший другой (или окно не показало ничего), — identity_mismatch, код цел."""
    http = server_()
    db.prepare(pg2)
    monkeypatch.setattr(remote, "_request", _through(http))
    before = identity.show(pg2, "person:gleb")["uid"]
    made = team.invite(kb, member=world["member"]["uid"])
    with pytest.raises(remote.RemoteError) as refused:
        api.remote_connect(pg2, agent="person:gleb", url=URL, code=made["code"], member=None)
    assert refused.value.code == "identity_mismatch"
    assert _unused(kb, made) and identity.show(pg2, "person:gleb")["uid"] == before
