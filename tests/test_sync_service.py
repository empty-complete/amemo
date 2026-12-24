"""Своя служба и CLI участника с подключённым кристаллом (план 2026-12-14-amemo-crystal-sync, задачи 12–13):
поля GET /crystals, действия синхронизации и публикации, пауза фонового обмена, amemo remote sync и status."""
import json

import pytest
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from starlette.testclient import TestClient

import contract
from amemo import api, cli, settings, sync
from amemo.service import app as service_app, create_app
from sync_support import doc

pytest_plugins = ["test_team_service", "sync_support"]

V1 = "/api/v1"
PERSON = {"Sec-Fetch-Site": "same-origin"}


def _dsn(conn) -> str:
    params = conninfo_to_dict(conn.info.dsn)
    params["password"] = conn.info.password
    return make_conninfo(**params)


@pytest.fixture
def local(two, tmp_path, monkeypatch):
    """Своя служба участника a на его базе; любой обмен идёт его транспортом."""
    a = two["a"]
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: a.transport)
    monkeypatch.setattr(service_app, "_sync_once", lambda app: True)      # фоновый обмен не мешает тесту
    environ = {"AMEMO_DSN": _dsn(a.conn), "HOME": str(tmp_path / "home-a"), "USER": "alex",
               "AMEMO_DATA": str(tmp_path / "objects-alex"), "AMEMO_BACKUPS": str(tmp_path / "backups-a")}
    client = TestClient(create_app(settings.load(environ)), base_url="http://127.0.0.1:8767")
    client.__enter__()
    client.get(f"{V1}/session", headers=PERSON)
    yield client
    client.__exit__(None, None, None)


def test_crystals_show_the_exchange_of_a_connected_crystal(two):
    a = two["a"]
    a.transport.cut = True
    a.write(doc("Не отправлена"))
    listed = {c["id"]: c for c in api.crystal_list(a.conn)["crystals"]}
    remote = listed[str(a.crystal)]["remote"]
    assert remote["name"] == "team" and remote["role"] == "member" and remote["sync"] is True
    assert remote["unsent"] == 1 and remote["rejected"] == 0 and remote["diverged"] == 0
    assert listed[a.personal]["remote"] is None


def test_the_local_service_lists_and_exchanges(local, two):
    a = two["a"]
    a.transport.cut = True
    a.write(doc("Через службу"))
    a.transport.cut = False
    body = contract.check(local.get(f"{V1}/crystals"), "/crystals")
    team = next(c for c in body["crystals"] if c["id"] == str(a.crystal))
    assert team["remote"]["unsent"] == 1
    done = local.post(f"{V1}/crystals/{a.crystal}/sync", json={"action": "now"}, headers=PERSON)
    assert done.status_code == 200, done.text
    after = local.get(f"{V1}/crystals").json()
    assert next(c for c in after["crystals"] if c["id"] == str(a.crystal))["remote"]["unsent"] == 0


def test_disable_needs_confirmation_through_the_service(local, two):
    a = two["a"]
    response = local.post(f"{V1}/crystals/{a.crystal}/sync", json={"action": "disable"}, headers=PERSON)
    assert response.status_code == 400 and response.json()["code"] == "confirm_required"
    assert sync.get(a.conn, "team").sync is True


def test_a_model_does_not_publish(two):
    a = two["a"]
    personal = a.write(doc("Личная"), crystal=None)["records"][0]["ref"]
    with pytest.raises(api.Forbidden):
        api.crystal_publish(a.conn, a.crystal, agent="model:claude", refs=[personal])
    assert a.conn.execute("SELECT crystal FROM atom WHERE id = %s", (personal[4:],)).fetchone()[0] != a.crystal


def test_the_pause_grows_after_failures_and_is_capped():
    assert service_app.sync_delay(0) == 30.0
    assert service_app.sync_delay(1) == 60.0
    assert service_app.sync_delay(3) == 240.0
    assert service_app.sync_delay(50) == service_app.SYNC_MAX


def test_the_exchange_loop_stops_with_the_service(local):
    """Служба с фоновым обменом закрывается без ожидания паузы (фикстура закрывает её после теста)."""
    assert local.get("/health").status_code == 200


def test_cli_remote_status_and_sync(two, tmp_path, capsys, monkeypatch):
    a = two["a"]
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: a.transport)
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    env = {"AMEMO_DSN": _dsn(a.conn), "HOME": str(tmp_path / "home-cli"), "USER": "alex",
           "AMEMO_DATA": str(tmp_path / "objects-cli"), "AMEMO_STATE": str(tmp_path / "state-cli"),
           "AMEMO_BACKUPS": str(tmp_path / "backups-cli")}
    a.transport.cut = True
    a.write(doc("Из CLI"))
    a.transport.cut = False
    assert cli.main(["remote", "status"], env=env) == 0
    assert "1 unsent" in capsys.readouterr().out
    assert cli.main(["remote", "sync", "team", "--json"], env=env) == 0
    out = json.loads(capsys.readouterr().out)
    assert out[0]["accepted"] == 1 and out[0]["state"] == "in_sync"
    assert cli.main(["remote", "sync", "team", "--off"], env=env) != 0
    assert sync.get(a.conn, "team").sync is True


def test_a_refusal_whose_body_broke_off_keeps_the_unit_sent_and_sends_it_again(two):
    """net-5: сервер ответил на push отказом 409, а тело оборвалось. Это обрыв связи, а не отказ: единица остаётся
    отправленной (не отклонённой без причины) и следующий обмен отправляет её с тем же id."""
    import http.server
    import threading

    class Broken(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_POST(self):
            self.rfile.read(int(self.headers.get("Content-Length") or 0))
            self.send_response(409)
            self.send_header("Content-Type", "application/problem+json")
            self.send_header("Content-Length", "200")
            self.end_headers()
            self.wfile.write(b'{"code": "ontology_ch')
            self.wfile.flush()
            self.close_connection = True

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Broken)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    a = two["a"]
    real = a.transport
    broken = sync.UrlTransport(f"http://127.0.0.1:{server.server_port}", "amt_token", timeout=5)

    class PushBreaks(sync.Transport):
        def request(self, method, path, **kw):
            if path.endswith("/sync/push"):
                return broken.request(method, path, **kw)
            return real.request(method, path, **kw)
    try:
        before = {r[0] for r in a.conn.execute("SELECT id FROM sync_outbox").fetchall()}
        a.transport.cut = True
        a.write(doc("Правка, которую нельзя потерять"))
        a.transport.cut = False
        with pytest.raises(sync.SyncError) as e:
            sync.exchange(a.conn, "team", PushBreaks(), store=a.store)
        assert e.value.state == "offline"
        new = [r for r in a.conn.execute("SELECT id, state FROM sync_outbox").fetchall() if r[0] not in before]
        assert [state for _, state in new] == ["sent"]
        a.exchange()
        assert a.conn.execute("SELECT state FROM sync_outbox WHERE id = %s", (new[0][0],)).fetchone()[0] == \
            "accepted"
    finally:
        server.shutdown()
