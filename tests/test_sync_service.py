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
def member_app(two, tmp_path, monkeypatch):
    """Своя служба участника a на его базе; любой обмен идёт его транспортом."""
    a = two["a"]
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: a.transport)
    monkeypatch.setattr(service_app, "_sync_names", lambda app: [])      # фоновый обмен не мешает тесту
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


def test_the_local_service_lists_and_exchanges(member_app, two):
    a = two["a"]
    a.transport.cut = True
    a.write(doc("Через службу"))
    a.transport.cut = False
    body = contract.check(member_app.get(f"{V1}/crystals"), "/crystals")
    team = next(c for c in body["crystals"] if c["id"] == str(a.crystal))
    assert team["remote"]["unsent"] == 1
    done = member_app.post(f"{V1}/crystals/{a.crystal}/sync", json={"action": "now"}, headers=PERSON)
    assert done.status_code == 200, done.text
    after = member_app.get(f"{V1}/crystals").json()
    assert next(c for c in after["crystals"] if c["id"] == str(a.crystal))["remote"]["unsent"] == 0


def test_disable_needs_confirmation_through_the_service(member_app, two):
    a = two["a"]
    response = member_app.post(f"{V1}/crystals/{a.crystal}/sync", json={"action": "disable"}, headers=PERSON)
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


def _run_loop(monkeypatch, exchange, seconds: float, names):
    """The background exchange for `seconds` with a fake list and a fake exchange of one connection."""
    import anyio

    monkeypatch.setattr(service_app, "_sync_names", lambda app: list(names))
    monkeypatch.setattr(service_app, "_sync_server", lambda app, name: exchange(name))
    monkeypatch.setattr(service_app, "SYNC_WAKE_GAP", 0.1)
    monkeypatch.setattr(service_app, "SYNC_WAKE_STEP", 0.02)

    async def run():
        with anyio.move_on_after(seconds):
            await service_app._sync_loop(None)
    anyio.run(run)


def test_a_silent_server_holds_back_no_other_and_four_exchange_at_once(monkeypatch):
    """«Кристаллы», «Обмен отдельной задачей»: a task per server; of six at most four at once."""
    import threading
    import time

    lock, now, peak, done = threading.Lock(), [0], [0], {}

    def exchange(name):
        with lock:
            now[0] += 1
            peak[0] = max(peak[0], now[0])
        time.sleep(3.0 if name == "silent" else 0.2)
        with lock:
            now[0] -= 1
            done[name] = done.get(name, 0) + 1
        return True
    _run_loop(monkeypatch, exchange, 1.5, ["silent", "b", "c", "d", "e", "f"])
    assert peak[0] <= 4
    assert {"b", "c", "d", "e", "f"} <= set(done)        # none waited for the silent one


def test_look_starts_the_exchange_of_that_server_at_once(monkeypatch):
    seen: list[str] = []

    def exchange(name):
        seen.append(name)
        if seen.count("a") == 1:
            sync.look("a")                              # the server said look while this exchange ran
        return True
    _run_loop(monkeypatch, exchange, 0.8, ["a", "b"])
    assert seen.count("a") >= 2 and seen.count("b") == 1    # the pause of b is still 30 s


def test_the_exchange_loop_stops_with_the_service(member_app):
    """Служба с фоновым обменом закрывается без ожидания паузы (фикстура закрывает её после теста)."""
    assert member_app.get("/health").status_code == 200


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


class _Answer:
    """Ответ urllib для sync._read: тело по частям (read1), заголовки, остаток length как у HTTPResponse."""

    def __init__(self, body: bytes, encoding: str = "", status: int = 200):
        import io
        from email.message import Message

        self.stream, self.status, self.length = io.BytesIO(body), status, len(body)
        self.headers = Message()
        self.headers["Content-Type"] = "application/json"
        if encoding:
            self.headers["Content-Encoding"] = encoding

    def read1(self, n: int = -1) -> bytes:
        chunk = self.stream.read1(n)
        self.length -= len(chunk)
        return chunk

    read = read1

    def close(self) -> None:                     # HTTPError closes its body (tempfile closer) when it is collected
        self.stream.close()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def test_a_gzip_answer_reads_the_same_as_a_plain_one(monkeypatch):
    """«Сжатые ответы»: обмен просит gzip; ответ со сжатием и без даёт те же записи, отказ сервера тоже читается."""
    import gzip
    import urllib.error

    from amemo import remote

    page = json.dumps({"documents": [{"id": f"atm:{i}", "label": "Кронштейн " * 40} for i in range(300)],
                       "last": 300}, ensure_ascii=False).encode()
    assert sync._read(_Answer(page)) == sync._read(_Answer(gzip.compress(page), "gzip")) == page
    asked = []

    def opened(request, timeout):
        asked.append(request)
        return _Answer(gzip.compress(page), "gzip")
    monkeypatch.setattr(remote, "_open", opened)
    answer = sync.UrlTransport("https://team.test", "amt_x").request("GET", "/api/v1/sync/changes")
    assert asked[0].get_header("Accept-encoding") == "gzip" and json.loads(answer.body) == json.loads(page)

    refusal = json.dumps({"code": "cursor_unknown", "detail": "нет такой отметки"}, ensure_ascii=False).encode()

    def refused(request, timeout):
        body = _Answer(gzip.compress(refusal), "gzip", 409)
        raise urllib.error.HTTPError(request.full_url, 409, "Conflict", body.headers, body)
    monkeypatch.setattr(remote, "_open", refused)
    answer = sync.UrlTransport("https://team.test", "amt_x").request("GET", "/api/v1/sync/changes")
    assert answer.status == 409 and json.loads(answer.body)["code"] == "cursor_unknown"


def test_a_small_gzip_answer_that_unpacks_past_64_mib_is_refused():
    """Предел — по распакованному: 64 КБ сжатого, которые разворачиваются больше чем в 64 МиБ, обрываются
    page_too_large, не заполняя память; ровно 64 МиБ проходят; битое и оборванное сжатие — обрыв связи."""
    import gzip
    import zlib

    bomb = gzip.compress(b"\0" * (sync.BODY_MAX + 1), compresslevel=9)
    assert len(bomb) < (128 << 10)
    with pytest.raises(sync.SyncError) as e:
        sync._read(_Answer(bomb, "gzip"))
    assert e.value.code == "page_too_large"
    exact = gzip.compress(b"\0" * sync.BODY_MAX, compresslevel=9)
    assert len(sync._read(_Answer(exact, "gzip"))) == sync.BODY_MAX
    whole = gzip.compress(b'{"last": 1}')
    for broken in (whole[:-6], whole[:10] + bytes(16)):
        with pytest.raises(sync.TransportError):
            sync._read(_Answer(broken, "gzip"))
    with pytest.raises(sync.SyncError) as e:                   # не просили — не читаем
        sync._read(_Answer(zlib.compress(b"{}"), "br"))
    assert e.value.code == "bad_answer"


def test_together_travels_with_a_revision_and_a_wrong_form_is_dropped(two):
    """«Сейчас», «Данные»: the optional field together of a revision document; a wrong form does not hold the
    document back, the revision is applied without it, and the parked list stays empty."""
    import uuid

    a, b = two["a"], two["b"]
    a.write(doc("Вместе"), doc("Сломано"))
    a.exchange()
    remote = sync.get(b.conn, "team")
    batch = b.transport.request("GET", f"{V1}/sync/changes",
                                params={"after": remote.cursor, "mark": str(remote.cursor_mark)}).json()
    good = {"room": str(uuid.uuid4()), "version": 812, "with": [{"uid": str(uuid.uuid4()), "name": "Анна"}],
            "more": False}
    for d in batch["documents"]:
        if d["type"] == "revision":
            d["together"] = good if d["payload"]["label"]["ru"] == "Вместе" else {"room": "nope", "with": "all"}
    sync.apply_batch(b.conn, remote, batch)
    got = dict(b.conn.execute("SELECT r.payload->'label'->>'ru', r.together FROM atom_revision r "
                              "JOIN atom t ON t.id = r.atom_id WHERE t.crystal = %s", (b.crystal,)).fetchall())
    assert got == {"Вместе": good, "Сломано": None}
    assert b.conn.execute("SELECT count(*) FROM sync_parked").fetchone()[0] == 0
