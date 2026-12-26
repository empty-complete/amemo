"""amemo team (оператор сервера) и amemo remote (участник): CLI над amemo/team.py и amemo/remote.py. Сервер команды
в тестах — своя схема (pg2) и TestClient; amemo remote ходит к нему через подменённый urlopen."""
import io
import json
import urllib.error
import uuid

import pytest
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from starlette.testclient import TestClient

from amemo import db, identity, remote, settings, team
from amemo.service import create_app
from test_cli import js

pytest_plugins = ["test_service_write", "test_cli"]      # фикстуры kb, run, env

SERVER = "http://127.0.0.1:8767"


def test_amemo_team_init_invite_members_role_remove_log(run, kb):
    code, out, err = run("team", "init", "--json")
    assert code == 0, err
    made = js(out)
    assert made["created"] and made["invitation"]["link"] is None and len(made["invitation"]["code"]) == 64
    code, out, _ = run("team", "init")
    assert code == 0 and "No new invitation" in out and made["invitation"]["code"] not in out
    anna = team.join(kb, made["invitation"]["code"], name="Anna")
    code, out, _ = run("team", "invite", "--role", "member", "--json",
                       extra={"AMEMO_PUBLIC_URL": "https://team.example.org"})
    invited = js(out)
    assert code == 0 and invited["link"] == f"https://team.example.org/join#{invited['code']}"
    boris = team.join(kb, invited["code"], name="Boris")["member"]["uid"]
    code, out, _ = run("team", "invite", "--member", boris, "--json")
    assert code == 0 and js(out)["member"] == boris
    code, out, _ = run("team", "members", "--json")
    assert {m["name"]: m["role"] for m in js(out)["members"]} == {"Anna": "admin", "Boris": "member"}
    assert run("team", "role", boris, "reader")[0] == 0
    code, _, err = run("team", "remove", anna["member"]["uid"])
    assert code == 6 and "last administrator" in err
    assert run("team", "remove", boris)[0] == 0
    code, out, _ = run("team", "log", "--json")
    actions = [e["action"] for e in js(out)["entries"]]
    assert {"team_init", "invite", "device_invite_for_member", "join", "role_change", "member_remove"} <= set(actions)
    assert not any(made["invitation"]["code"] in json.dumps(e) for e in js(out)["entries"])


def test_amemo_team_is_for_a_person(run, kb):
    code, _, err = run("team", "init", "--agent", "model:helper")
    assert code == 2 and "only a person" in err
    assert not team.initialised(kb)


# --- amemo remote ---

@pytest.fixture
def server(pg2, tmp_path):
    """Сервер команды на второй схеме: (TestClient, соединение, администратор)."""
    db.prepare(pg2)
    params = conninfo_to_dict(pg2.info.dsn)
    params["password"] = pg2.info.password
    app = create_app(settings.load({"AMEMO_DSN": make_conninfo(**params), "HOME": str(tmp_path / "srv"),
                                    "USER": "server", "AMEMO_PUBLIC_URL": "https://team.example.org",
                                    "AMEMO_DATA": str(tmp_path / "srv-objects")}))
    made = team.init(pg2)
    admin = team.join(pg2, made["invitation"]["code"], name="Server admin")
    client = TestClient(app, base_url=SERVER)
    client.__enter__()
    yield client, pg2, admin
    client.__exit__(None, None, None)


@pytest.fixture
def wire(server, monkeypatch):
    """urlopen amemo.remote → TestClient сервера; запросы записываются (без тел)."""
    client = server[0]
    seen = []

    class Answer(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *exc):
            self.close()

    def urlopen(request, timeout=None):
        url = request.full_url
        assert url.startswith(SERVER), url
        response = client.request(request.get_method(), url[len(SERVER):], content=request.data,
                                  headers=dict(request.header_items()))
        seen.append((request.get_method(), url[len(SERVER):], response.status_code))
        if response.status_code >= 400:
            raise urllib.error.HTTPError(url, response.status_code, "refused", response.headers,
                                         io.BytesIO(response.content))
        return Answer(response.content)
    monkeypatch.setattr(remote, "_open", urlopen)
    return seen


def test_amemo_remote_add_list_remove(run, kb, server, wire, monkeypatch):
    _, srv, _ = server
    invitation = team.invite(srv, role="member")
    monkeypatch.setattr("sys.stdin", io.StringIO(invitation["code"] + "\n"))      # код — не в аргументах
    code, out, err = run("remote", "add", SERVER, "--device", "laptop", "--json")
    assert code == 0, err
    added = js(out)
    assert invitation["code"] not in out and "amt_" not in out             # ни кода, ни токена в выводе
    me = identity.find(kb, "person:ann")
    assert added["member"] == me["uid"] and added["role"] == "member" and added["state"] == "connected"
    member = team.member(srv, me["uid"])                                    # на сервере — тот же uid
    assert (member["name"], member["role"], member["tokens"]) == (me["name"], "member", 1)
    token = kb.execute("SELECT token FROM remote WHERE name = %s", (added["name"],)).fetchone()[0]
    assert team.authenticate(srv, token).person == uuid.UUID(me["uid"])

    team.set_role(srv, me["uid"], "reader", actor=None)
    code, out, _ = run("remote", "list", "--check", "--json")
    assert code == 0 and [(r["name"], r["role"], r["state"]) for r in js(out)] == [(added["name"], "reader", "connected")]

    again = team.invite(srv, role="member")                                 # тот же человек обычным приглашением
    code, _, err = run("remote", "add", SERVER, again["code"])
    assert code == 6 and "device invitation" in err

    code, out, _ = run("remote", "remove", added["name"], "--json")
    assert code == 0 and js(out)["token_revoked"] is True
    assert team.authenticate(srv, token) is None
    assert kb.execute("SELECT count(*) FROM remote").fetchone()[0] == 0


def test_the_person_of_the_base_joins_the_server_under_the_same_id(run, kb, server, wire, monkeypatch):
    """loss-3c: личная база стала сервером, её человек пишет записи и не участник. Приглашение для его uid
    (author, amemo team invite --author) впускает только этот uid; его amemo входит под тем же uid администратором."""
    _, srv, _ = server
    me = {"uid": str(identity.ensure(kb, "person:ann"))}
    srv.execute("INSERT INTO agent (id) VALUES ('person:owner')")
    srv.execute("INSERT INTO person (uid, name, agent) VALUES (%s, 'Хозяин', 'person:owner')", (me["uid"],))
    made = team.invite(srv, role="admin", author=me["uid"])
    code, out, err = run("remote", "add", SERVER, made["code"], "--device", "laptop", "--json")
    assert code == 0, err
    added = js(out)
    assert added["member"] == me["uid"] and added["role"] == "admin"
    member = team.member(srv, me["uid"])
    assert member["agent"] == "person:owner" and member["tokens"] == 1


def test_amemo_team_invite_for_the_person_of_this_base(run, kb):
    """amemo team invite --role admin --author <uid>: приглашение для человека базы (он писал записи и не участник);
    --author без --role — ошибка использования, неизвестный uid — not_found, нового приглашения нет."""
    me = {"uid": str(identity.ensure(kb, "person:ann"))}
    assert run("team", "init")[0] == 0
    before = kb.execute("SELECT count(*) FROM invitation").fetchone()[0]           # приглашение init
    code, out, err = run("team", "invite", "--author", me["uid"])
    assert code != 0 and "--role" in err, (code, out, err)
    code, out, err = run("team", "invite", "--role", "member", "--author", "01938a4c-0000-7000-8000-0000000000ff")
    assert code != 0 and "no person" in err, (code, out, err)
    assert kb.execute("SELECT count(*) FROM invitation").fetchone()[0] == before   # нового нет
    code, out, err = run("team", "invite", "--role", "admin", "--author", me["uid"],
                         extra={"AMEMO_PUBLIC_URL": "https://team.example.org", "AMEMO_AGENT": "person:amemo-server"})
    assert code == 0, err
    assert f"the id {me['uid']} joins under itself" in out and "role admin" in out
    assert "amemo remote add" in out


def test_a_device_invitation_of_another_id_says_what_to_do_and_keeps_the_code(run, kb, server, wire):
    _, srv, admin = server
    made = team.invite(srv, member=admin["member"]["uid"])
    code, _, err = run("remote", "add", SERVER, made["code"])
    assert code != 0 and "identity adopt" in err and "This is me on another machine" in err
    assert srv.execute("SELECT used_at FROM invitation WHERE id = %s", (made["id"],)).fetchone()[0] is None
    assert kb.execute("SELECT count(*) FROM remote").fetchone()[0] == 0


def test_amemo_remote_needs_https_and_a_person(run, kb):
    code, _, err = run("remote", "add", "http://team.example.org", "code")
    assert code == 2 and "only over https" in err
    code, _, err = run("remote", "add", "https://team.example.org", "code", "--agent", "model:x")
    assert code == 2 and "only a person" in err


def test_amemo_remote_wrong_code(run, kb, server, wire):
    code, _, err = run("remote", "add", SERVER, "wrong")
    assert code == 2 and "not valid" in err
    assert kb.execute("SELECT count(*) FROM remote").fetchone()[0] == 0


def test_remote_does_not_follow_a_redirect_with_the_token():
    """Переадресация (в том числе на другой адрес и на http) не выполняется, и токен туда не уходит."""
    import http.server
    import threading

    seen = []

    class Sink(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            seen.append(self.headers.get("Authorization"))
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"{}")

        def log_message(self, *a):
            pass
    sink = http.server.HTTPServer(("127.0.0.1", 0), Sink)

    class Bounce(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(302)
            self.send_header("Location", f"http://127.0.0.1:{sink.server_port}/x")
            self.end_headers()

        def log_message(self, *a):
            pass
    bounce = http.server.HTTPServer(("127.0.0.1", 0), Bounce)
    for server_ in (sink, bounce):
        threading.Thread(target=server_.serve_forever, daemon=True).start()
    try:
        with pytest.raises(remote.RemoteError) as e:
            remote._request("GET", f"http://127.0.0.1:{bounce.server_port}/api/v1/session", token="amt_secret")
        assert e.value.status == 302 and "amt_secret" not in str(e.value)
    finally:
        sink.shutdown()
        bounce.shutdown()
    assert seen == []


def test_amemo_remote_add_needs_a_code_on_stdin_when_none_is_given(run, kb, monkeypatch):
    monkeypatch.setattr("sys.stdin", io.StringIO(""))
    code, _, err = run("remote", "add", "https://team.example.org")
    assert code == 2 and "invitation code is required" in err
