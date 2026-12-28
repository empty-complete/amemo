"""Ответ сервера при подключении читается с пределом (amemo/remote.py, abuse-21a): не больше ANSWER_MAX байт, весь
запрос не дольше срока (и медленные заголовки, и медленное тело), ответ не JSON — RemoteError bad_answer; тела
отказов (здесь и в sync) — не больше ERROR_MAX. Сервер — настоящий http.server на 127.0.0.1."""
import http.server
import threading
import time

import pytest

from amemo import remote, sync


def _serve(handler):
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_port}"


class _Quiet(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass


def _answer(status: int, body: bytes, content_type: str = "application/json"):
    class Handler(_Quiet):
        def do_GET(self):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            try:
                self.wfile.write(body)
            except OSError:
                pass
    return Handler


@pytest.fixture
def answering():
    started = []

    def make(handler):
        server, url = _serve(handler)
        started.append(server)
        return url
    yield make
    for server in started:
        server.shutdown()


def test_a_large_answer_is_refused_without_reading_it_whole(answering, monkeypatch):
    monkeypatch.setattr(remote, "ANSWER_MAX", 1000)
    url = answering(_answer(200, b'{"x": "' + b"a" * 5000 + b'"}'))
    with pytest.raises(remote.RemoteError) as e:
        remote._request("GET", f"{url}/api/v1/session")
    assert e.value.code == "bad_answer" and e.value.status == 502


@pytest.mark.parametrize("body", [b"<html>a proxy page</html>", b"[1, 2]", b'"text"'])
def test_an_answer_that_is_not_a_json_object_is_a_remote_error(answering, body):
    url = answering(_answer(200, body, "text/html"))
    with pytest.raises(remote.RemoteError) as e:
        remote._request("GET", f"{url}/api/v1/session")
    assert e.value.code == "bad_answer" and "not JSON" in str(e.value)


def test_a_large_error_answer_is_dropped_and_the_status_stays(answering):
    url = answering(_answer(500, b"x" * (3 * remote.ERROR_MAX), "text/plain"))
    with pytest.raises(remote.RemoteError) as e:
        remote._request("GET", f"{url}/api/v1/session")
    assert e.value.code == "http_500" and e.value.status == 500 and len(str(e.value)) < 1000


def test_an_error_answer_keeps_its_code(answering):
    url = answering(_answer(403, b'{"code": "invitation_invalid", "detail": "the invitation code is not valid"}'))
    with pytest.raises(remote.RemoteError) as e:
        remote._request("GET", f"{url}/api/v1/join")
    assert e.value.code == "invitation_invalid" and "not valid" in str(e.value)


class _SlowHead(_Quiet):
    """Заголовки по байту: каждое чтение сокета успевает до своего тайм-аута, а весь ответ не кончается никогда."""

    def do_GET(self):
        try:
            self.wfile.write(b"HTTP/1.1 200 OK\r\n")
            self.wfile.flush()
            for _ in range(200):
                self.wfile.write(b"X-Slow: a\r\n")
                self.wfile.flush()
                time.sleep(0.2)
        except OSError:
            pass


class _SlowBody(_Quiet):
    def do_GET(self):
        try:
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", "100000")
            self.end_headers()
            self.wfile.write(b'{"x": "')
            for _ in range(200):
                self.wfile.write(b"a")
                self.wfile.flush()
                time.sleep(0.2)
        except OSError:
            pass


@pytest.mark.serial(reason="measures time")
@pytest.mark.parametrize("handler", [_SlowHead, _SlowBody], ids=["headers", "body"])
def test_a_slow_answer_ends_at_the_deadline_of_the_whole_request(answering, handler):
    url = answering(handler)
    started = time.monotonic()
    with pytest.raises(remote.RemoteError) as e:
        remote._request("GET", f"{url}/api/v1/session", deadline=1.0)
    assert time.monotonic() - started < 5
    assert e.value.code == "unreachable" and "too slowly" in str(e.value)


def test_read_bounded_stops_at_the_limit_and_the_deadline():
    import io

    assert remote.read_bounded(io.BytesIO(b"abc"), 3) == b"abc"
    with pytest.raises(remote.Unbounded) as e:
        remote.read_bounded(io.BytesIO(b"abcd"), 3)
    assert e.value.what == "too_large"
    with pytest.raises(remote.Unbounded) as e:
        remote.read_bounded(io.BytesIO(b"abc"), 10, deadline=time.monotonic() - 1)
    assert e.value.what == "too_slow"


def test_the_exchange_reads_error_answers_with_a_limit_too(answering):
    url = answering(_answer(502, b"x" * (3 * remote.ERROR_MAX), "text/plain"))
    answer = sync.UrlTransport(url, "amt_token", timeout=5).request("GET", "/api/v1/sync/state")
    assert answer.status == 502 and answer.body == b""
    small = answering(_answer(409, b'{"code": "format_newer"}'))
    answer = sync.UrlTransport(small, "amt_token", timeout=5).request("GET", "/api/v1/sync/state")
    assert answer.status == 409 and answer.body == b'{"code": "format_newer"}'


# --- net-1, net-2: срок держится и для тела отказа, и для строки куска chunked ---

class _SlowRefusal(_Quiet):
    """403 с Content-Length 1 000 000, тело — по байту: urllib уже забыл сокет, а срок всё равно держится."""

    def do_GET(self):
        try:
            self.send_response(403)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", "1000000")
            self.end_headers()
            for _ in range(200):
                self.wfile.write(b" ")
                self.wfile.flush()
                time.sleep(0.2)
        except OSError:
            pass


class _SlowChunkSize(_Quiet):
    """chunked: строка размера куска по байту без конца строки (read1 ждёт её конца внутри одного вызова)."""

    protocol_version = "HTTP/1.1"

    def do_GET(self):
        try:
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            self.wfile.write(b"1;")
            for _ in range(200):
                self.wfile.write(b"a")
                self.wfile.flush()
                time.sleep(0.2)
        except OSError:
            pass


class _SlowStatus(_Quiet):
    """Строка статуса по байту: сторож обрывает её посередине (BadStatusLine, не OSError)."""

    def do_GET(self):
        try:
            for byte in b"HTTP/1.1 200 OK\r\n" * 20:
                self.wfile.write(bytes([byte]))
                self.wfile.flush()
                time.sleep(0.2)
        except OSError:
            pass


@pytest.mark.parametrize("handler", [_SlowRefusal, _SlowChunkSize, _SlowStatus],
                         ids=["refusal-body", "chunk-size", "status-line"])
@pytest.mark.serial(reason="measures time")
def test_the_deadline_holds_for_a_refusal_a_chunk_size_line_and_the_status_line(answering, handler):
    url = answering(handler)
    started = time.monotonic()
    with pytest.raises(remote.RemoteError) as e:
        remote._request("GET", f"{url}/api/v1/session", deadline=1.0)
    assert time.monotonic() - started < 5
    assert e.value.code == "unreachable" and "too slowly" in str(e.value)


def test_the_watch_shuts_the_socket_it_recorded_after_connect():
    """urllib ставит connection.sock = None после заголовков; сторож закрывает сокет, записанный при соединении."""
    import socket

    a, b = socket.socketpair()
    try:
        class Connection:
            sock = a
        watch = remote._Watch()
        connection = Connection()
        watch.add(connection)
        watch.connected(connection)
        connection.sock = None
        watch.kill()
        assert a.recv(1) == b""                         # закрыт на чтение
        with pytest.raises(TimeoutError):               # соединение, закончившееся после срока, не используется
            watch.connected(Connection())
    finally:
        a.close()
        b.close()


# --- net-4: http.client.HTTPException и слишком глубокий JSON — не сырые исключения ---

class _NotHttp(_Quiet):
    def handle(self):
        try:
            self.wfile.write(b"* OK IMAP4rev1 ready\r\n")
            self.wfile.flush()
        except OSError:
            pass


class _CutChunk(_Quiet):
    protocol_version = "HTTP/1.1"
    status = 200

    def do_GET(self):
        self.send_response(self.status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        self.wfile.write(b"40\r\n{\"code\": \"")
        self.wfile.flush()
        self.close_connection = True


class _CutChunkRefusal(_CutChunk):
    status = 409


def test_a_greeting_that_is_not_http_is_not_an_amemo_server(answering):
    url = answering(_NotHttp)
    with pytest.raises(remote.RemoteError) as e:
        remote._request("GET", f"{url}/api/v1/session", deadline=5.0)
    assert e.value.code == "bad_answer"


def test_a_cut_chunk_is_a_broken_answer(answering):
    url = answering(_CutChunk)
    with pytest.raises(remote.RemoteError) as e:
        remote._request("GET", f"{url}/api/v1/session", deadline=5.0)
    assert e.value.code == "unreachable"
    refusal = answering(_CutChunkRefusal)
    with pytest.raises(remote.RemoteError) as e:
        remote._request("GET", f"{refusal}/api/v1/session", deadline=5.0)
    assert e.value.code == "unreachable"
    with pytest.raises(sync.TransportError) as t:          # обмен: обрыв, а не отказ и не сырое исключение
        sync.UrlTransport(refusal, "amt_token", timeout=5).request("GET", "/api/v1/sync/state")
    assert t.value.sent is True
    with pytest.raises(sync.TransportError):
        sync.UrlTransport(url, "amt_token", timeout=5).request("GET", "/api/v1/sync/state")


def test_deeply_nested_json_is_not_json_here():
    url_body = b"[" * 200_000
    with pytest.raises(ValueError):
        remote.parse_json(url_body)
    with pytest.raises(sync.SyncError):
        sync.Answer(200, url_body).json()


# --- net-3: ответ на вход, который не дошёл целым, — потерянный ответ с подсказкой ---

PREVIEW = (b'{"crystal": {"id": "01938a4c-0000-7000-8000-000000000003", "name": "T"}, "role": "member", '
           b'"device": false, "expires_at": "2026-12-31T00:00:00+00:00", "format": "amem.sync/1"}')


def _join_answer(status: int, length: int, body: bytes):
    class Handler(_Quiet):
        def do_POST(self):
            self.rfile.read(int(self.headers.get("Content-Length") or 0))
            if self.path.endswith("/join/preview"):
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(PREVIEW)))
                self.end_headers()
                self.wfile.write(PREVIEW)
                return
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(length))
            self.end_headers()
            self.wfile.write(body)
            self.wfile.flush()
            self.close_connection = True
    return Handler


@pytest.mark.parametrize("status,length,body", [
    (201, 400, b""),                                   # оборвался до тела
    (201, 400, b'{"token": "amt_abcdefgh'),            # оборвался посреди тела (20 байт)
    (201, 0, b""),                                     # пустое тело
    (201, 2, b"{}"),                                   # без токена
    (502, 0, b""),                                     # фронт без службы за ним
], ids=["cut-0", "cut-20", "empty", "no-token", "502"])
def test_an_answer_to_the_join_that_did_not_arrive_whole_says_connect_again(answering, pg, status, length, body,
                                                                             monkeypatch):
    from amemo import db

    monkeypatch.setattr(remote, "RETRY_WAITS", (0.0, 0.0))
    db.prepare(pg)
    url = answering(_join_answer(status, length, body))
    with pytest.raises(remote.RemoteError) as e:
        remote.add(pg, url, "c" * 64, agent="person:gleb")
    assert e.value.code == "unreachable" and "same code" in str(e.value), str(e.value)
    assert pg.execute("SELECT count(*) FROM remote").fetchone()[0] == 0


JOINED = (b'{"token": "amt_' + b"a" * 43 + b'", "token_id": "01938a4c-0000-7000-8000-000000000009", '
          b'"member": {"uid": "01938a4c-0000-7000-8000-00000000000a", "name": "Gleb", "agent": "person:gleb", '
          b'"role": "member"}, "crystal": {"id": "01938a4c-0000-7000-8000-000000000003", "name": "T"}}')


def _joined(pg, agent: str = "person:gleb") -> bytes:
    """JOINED for the person who joins: an honest server answers the uid that was sent."""
    from amemo import identity

    return JOINED.replace(b"01938a4c-0000-7000-8000-00000000000a", identity.show(pg, agent)["uid"].encode())


def _flaky_join(answers: list, seen: list, preview: bytes = PREVIEW):
    """Предпросмотр — первый раз ответ, дальше 403 (код использован); вход — по очереди из answers: None — обрыв
    до тела, иначе (статус, тело)."""
    previews = []

    class Handler(_Quiet):
        def do_POST(self):
            body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            seen.append((self.path, json.loads(body)))
            if self.path.endswith("/join/preview"):
                previews.append(1)
                status, out = (200, preview) if len(previews) == 1 else \
                    (403, b'{"code": "invitation_invalid", "detail": "the invitation code is not valid"}')
            else:
                answer = answers.pop(0)
                status, out = answer if answer else (201, b"")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(400 if answer_cut(self.path, out) else len(out)))
            self.end_headers()
            self.wfile.write(out)
            self.wfile.flush()
            self.close_connection = True
    return Handler


def answer_cut(path: str, out: bytes) -> bool:
    return not path.endswith("/join/preview") and out == b""


def test_a_lost_join_answer_is_asked_again_after_2_and_5_seconds(answering, pg, monkeypatch):
    """fix-1: ответ на вход не дошёл — тот же запрос (код, uid, устройство) уходит ещё раз через 2 с, потом через
    5 с; дошёл — подключение записано, второго кода не нужно."""
    from amemo import db

    db.prepare(pg)
    waited = []
    monkeypatch.setattr(remote, "_sleep", waited.append)
    seen = []
    url = answering(_flaky_join([None, (201, _joined(pg))], seen))
    made = remote.add(pg, url, "c" * 64, agent="person:gleb", device="laptop")
    assert made["name"] and waited == [2.0]
    joins = [body for path, body in seen if path.endswith("/api/v1/join")]
    assert len(joins) == 2 and joins[0] == joins[1] and joins[0]["device"] == "laptop"
    seen.clear()
    # another crystal: the first one is connected now, and the same id would be refused as crystal_taken first
    other = PREVIEW.replace(b"000000000003", b"000000000033")
    url = answering(_flaky_join([None, None, None], seen, other))
    waited.clear()
    with pytest.raises(remote.RemoteError) as e:
        remote.add(pg, url, "d" * 64, agent="person:gleb", device="laptop")
    assert e.value.code == "unreachable" and waited == [2.0, 5.0]
    assert len([p for p, _ in seen if p.endswith("/api/v1/join")]) == 3


def test_retry_after_a_lost_join_goes_without_a_second_preview(answering, pg, monkeypatch):
    """«Повторить»: код уже использован, предпросмотр его отвергает — своя служба 15 минут помнит ответ первого
    раза и входит тем же кодом; сервер видит повтор и даёт новый токен. Чужой код без памяти — обычный отказ."""
    from amemo import db

    db.prepare(pg)
    monkeypatch.setattr(remote, "RETRY_WAITS", (0.0, 0.0))
    seen = []
    url = answering(_flaky_join([None, None, None, (201, _joined(pg))], seen))
    with pytest.raises(remote.RemoteError):
        remote.add(pg, url, "e" * 64, agent="person:gleb", device="laptop")
    made = remote.add(pg, url, "e" * 64, agent="person:gleb", device="laptop")
    assert made["name"] and pg.execute("SELECT count(*) FROM remote").fetchone()[0] == 1
    assert [p for p, _ in seen].count("/api/v1/join/preview") == 2
    with pytest.raises(remote.RemoteError) as e:               # другой код: ответа первого раза нет
        remote.add(pg, url, "f" * 64, agent="person:gleb", device="laptop")
    assert e.value.code == "invitation_invalid"


# --- net-1: remote.outside() — сервер без подключения («Доступ», «Адреса»; общая страница, раздел 10) ---
# Сервер — настоящий https на 127.0.0.1 с сертификатом теста (openssl), клиент верит только ему (context=).

import json
import socket
import ssl
import subprocess

from amemo import limits, settings


@pytest.fixture(scope="module")
def tls_files(tmp_path_factory):
    folder = tmp_path_factory.mktemp("tls")
    cert, key = folder / "cert.pem", folder / "key.pem"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=127.0.0.1",
                    "-addext", "subjectAltName=IP:127.0.0.1,DNS:two.test", "-keyout", str(key), "-out", str(cert)],
                   check=True, capture_output=True)
    return cert, key


@pytest.fixture
def tls(tls_files):
    """make(handler) → (адрес https://127.0.0.1:порт, список полученных запросов: путь и заголовки)."""
    cert, key = tls_files
    server_side = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server_side.load_cert_chain(cert, key)
    started = []

    def make(handler):
        seen = []

        class Recorded(handler):
            def parse_request(self):
                ok = super().parse_request()
                if ok:
                    seen.append({"path": self.path, "headers": dict(self.headers)})
                return ok
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Recorded)
        server.daemon_threads = True
        server.socket = server_side.wrap_socket(server.socket, server_side=True)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        started.append(server)
        return f"https://127.0.0.1:{server.server_port}", seen
    yield make
    for server in started:
        server.shutdown()


@pytest.fixture
def trust(tls_files):
    return ssl.create_default_context(cafile=str(tls_files[0]))


def _json(status: int, payload, headers=()):
    body = json.dumps(payload).encode()

    class Handler(_Quiet):
        def _send(self):
            self.rfile.read(int(self.headers.get("Content-Length") or 0))
            self.send_response(status)
            for name, value in headers:
                self.send_header(name, value)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            try:
                self.wfile.write(body)
            except OSError:
                pass
        do_GET = do_POST = _send
    return Handler


LOCAL = ("127.0.0.1",)


def test_outside_asks_a_listed_private_name_and_sends_no_authorization(tls, trust):
    url, seen = tls(_json(200, {"crystal": "kitchen"}))
    assert remote.outside("POST", f"{url}/api/v1/asks/look", {"code_hash": "x"}, private=LOCAL,
                          context=trust) == {"crystal": "kitchen"}
    assert [r["path"] for r in seen] == ["/api/v1/asks/look"]
    assert not any(name.lower() == "authorization" for name in seen[0]["headers"])
    assert "token" not in remote.outside.__code__.co_varnames       # и передать токен некуда


def test_outside_refuses_http_without_a_request(answering):
    hits = []

    class Counted(_Quiet):
        def do_GET(self):
            hits.append(self.path)
            self.send_response(200)
            self.end_headers()
    url = answering(Counted)
    with pytest.raises(remote.RemoteError) as e:
        remote.outside("GET", f"{url}/api/v1/about", private=LOCAL)
    assert e.value.code == "not_https" and hits == []


def test_outside_refuses_a_private_address_without_a_request(tls, trust):
    url, seen = tls(_json(200, {}))
    with pytest.raises(remote.RemoteError) as e:
        remote.outside("GET", f"{url}/api/v1/about", private=(), context=trust)
    assert e.value.code == "address_private" and seen == []


@pytest.mark.parametrize("address,public", [
    ("93.184.216.34", True), ("2606:2800:220:1:248:1893:25c8:1946", True),
    ("10.0.0.5", False), ("192.168.1.1", False), ("172.30.0.2", False), ("127.0.0.1", False), ("::1", False),
    ("169.254.169.254", False), ("fe80::1", False), ("fec0::2", False), ("fd00::1", False), ("100.64.0.1", False), ("0.0.0.0", False),
    ("::ffff:10.0.0.5", False), ("::ffff:127.0.0.1", False), ("2002:0a00:0005::1", False), ("224.0.0.1", False),
    ("64:ff9b::a00:1", False), ("64:ff9b::5db8:d822", True), ("64:ff9b:1::1", False),   # NAT64: IPv4 внутри
])
def test_public_address_unwraps_ipv4_inside_ipv6(address, public):
    assert remote.public_address(address) is public


def _names(answers):
    """getaddrinfo с заданными ответами по очереди вызовов (последний повторяется); calls — сколько раз спросили."""
    calls = []

    def getaddrinfo(host, port, *a, **kw):
        calls.append(host)
        found = answers[min(len(calls), len(answers)) - 1]
        return [(socket.AF_INET6 if ":" in ip else socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, port))
                for ip in found]
    return getaddrinfo, calls


def _no_connect(monkeypatch):
    tried = []

    def connect(self, address):                  # outside() connects a socket to the checked address itself
        tried.append(address[0])
        raise OSError("no network in this test")
    monkeypatch.setattr(socket.socket, "connect", connect)
    return tried


def test_outside_refuses_a_name_with_one_private_answer_among_several(monkeypatch):
    getaddrinfo, calls = _names([["93.184.216.34", "10.0.0.5"]])
    monkeypatch.setattr(socket, "getaddrinfo", getaddrinfo)
    tried = _no_connect(monkeypatch)
    with pytest.raises(remote.RemoteError) as e:
        remote.outside("GET", "https://two.example/api/v1/about", private=())
    assert e.value.code == "address_private" and tried == []


def test_outside_connects_to_the_address_it_checked(monkeypatch):
    """Имя разрешается один раз: второй ответ (частный, подмена DNS между проверкой и соединением) не спрошен."""
    getaddrinfo, calls = _names([["93.184.216.34"], ["127.0.0.1"]])
    monkeypatch.setattr(socket, "getaddrinfo", getaddrinfo)
    tried = _no_connect(monkeypatch)
    with pytest.raises(remote.RemoteError) as e:
        remote.outside("GET", "https://rebind.example/api/v1/about", private=())
    assert e.value.code == "unreachable"
    assert tried == ["93.184.216.34"] and calls == ["rebind.example"]


def test_outside_ends_a_slow_name_lookup_at_the_deadline(monkeypatch):
    def slow(*a, **kw):
        time.sleep(3)
        return []
    monkeypatch.setattr(socket, "getaddrinfo", slow)
    monkeypatch.setattr(limits, "OUTSIDE_DEADLINE", 0.5)
    started = time.monotonic()
    with pytest.raises(remote.RemoteError) as e:
        remote.outside("GET", "https://slow.example/a", private=())
    assert time.monotonic() - started < 2 and e.value.code == "unreachable" and "too slowly" in str(e.value)


def test_outside_does_not_follow_a_redirect(tls, trust):
    target, reached = tls(_json(200, {"crystal": "elsewhere"}))
    url, seen = tls(_json(302, {}, headers=[("Location", f"{target}/api/v1/about")]))
    with pytest.raises(remote.RemoteError) as e:
        remote.outside("GET", f"{url}/api/v1/about", private=LOCAL, context=trust)
    assert e.value.code == "http_302" and len(seen) == 1 and reached == []


def test_outside_reads_at_most_64_kib(tls, trust):
    fits, _ = tls(_json(200, {"x": "a" * (limits.OUTSIDE_MAX - 100)}))
    assert len(remote.outside("GET", f"{fits}/a", private=LOCAL, context=trust)["x"]) == limits.OUTSIDE_MAX - 100
    large, _ = tls(_json(200, {"x": "a" * (65 << 10)}))             # 65 КБ: больше 64 КиБ
    with pytest.raises(remote.RemoteError) as e:
        remote.outside("GET", f"{large}/a", private=LOCAL, context=trust)
    assert e.value.code == "bad_answer"
    refusal, _ = tls(_json(409, {"code": "c" * (65 << 10)}))         # и тело отказа
    with pytest.raises(remote.RemoteError) as e:
        remote.outside("GET", f"{refusal}/a", private=LOCAL, context=trust)
    assert e.value.code == "bad_answer"


def test_outside_keeps_the_code_of_a_refusal(tls, trust):
    url, _ = tls(_json(403, {"code": "ask_closed", "detail": "the link is closed"}))
    with pytest.raises(remote.RemoteError) as e:
        remote.outside("POST", f"{url}/api/v1/asks", {"name": "Anna"}, private=LOCAL, context=trust)
    assert e.value.code == "ask_closed" and e.value.status == 403


@pytest.mark.parametrize("handler", [_SlowHead, _SlowBody, _SlowStatus], ids=["headers", "body", "status-line"])
def test_outside_ends_a_slow_answer_at_the_deadline(tls, trust, monkeypatch, handler):
    monkeypatch.setattr(limits, "OUTSIDE_DEADLINE", 1.0)
    url, _ = tls(handler)
    started = time.monotonic()
    with pytest.raises(remote.RemoteError) as e:
        remote.outside("GET", f"{url}/api/v1/about", private=LOCAL, context=trust)
    assert time.monotonic() - started < 5
    assert e.value.code == "unreachable" and "too slowly" in str(e.value)


def test_outside_ends_a_stalled_handshake_at_the_deadline_after_a_late_connection(monkeypatch):
    """The TLS handshake runs on what is left of the same deadline: a port that accepts and stays silent, a
    connection that takes 0.7 s of the 1.0 s. Before the repair the handshake had a fresh budget after connect."""
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.bind(("127.0.0.1", 0))
    listener.listen(4)
    held = []
    stop = threading.Event()

    def accept():
        listener.settimeout(0.2)
        while not stop.is_set():
            try:
                held.append(listener.accept()[0])         # accepted, never a byte of TLS back
            except OSError:
                continue
    threading.Thread(target=accept, daemon=True).start()
    real = socket.socket.connect

    def late(sock, address):
        time.sleep(0.7)
        return real(sock, address)
    monkeypatch.setattr(socket.socket, "connect", late)
    monkeypatch.setattr(limits, "OUTSIDE_DEADLINE", 1.0)
    port = listener.getsockname()[1]
    started = time.monotonic()
    try:
        with pytest.raises(remote.RemoteError) as e:
            remote.outside("GET", f"https://127.0.0.1:{port}/api/v1/about", private=LOCAL)
        assert time.monotonic() - started < 1.5 and e.value.code == "unreachable"
    finally:
        stop.set()
        for sock in held:
            sock.close()
        listener.close()


def test_outside_takes_the_private_names_from_settings(tls, trust, tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.delenv("AMEMO_CONFIG", raising=False)
    monkeypatch.delenv("AMEMO_OUTSIDE_PRIVATE", raising=False)
    assert settings.load().outside_private == ()                   # по умолчанию пусто
    url, seen = tls(_json(200, {"ok": True}))
    with pytest.raises(remote.RemoteError) as e:
        remote.outside("GET", f"{url}/a", context=trust)
    assert e.value.code == "address_private" and seen == []
    monkeypatch.setenv("AMEMO_OUTSIDE_PRIVATE", "other.amemo.test")  # имя не из списка — отказ
    with pytest.raises(remote.RemoteError) as e:
        remote.outside("GET", f"{url}/a", context=trust)
    assert e.value.code == "address_private" and seen == []
    monkeypatch.setenv("AMEMO_OUTSIDE_PRIVATE", "other.amemo.test, 127.0.0.1")
    assert settings.load().outside_private == ("other.amemo.test", "127.0.0.1")
    assert remote.outside("GET", f"{url}/a", context=trust) == {"ok": True} and len(seen) == 1


def test_outside_private_must_be_names(tmp_path):
    with pytest.raises(settings.SettingsError):
        settings.load({"HOME": str(tmp_path), "AMEMO_OUTSIDE_PRIVATE": "https://team.example"})


@pytest.mark.parametrize("url", ["https://[x", "https://[::1/a", "https://127.0.0.1:99999/a", "https://a..b/a"])
def test_outside_calls_a_broken_address_a_bad_address(url):
    with pytest.raises(remote.RemoteError) as e:
        remote.outside("GET", url, private=LOCAL)
    assert e.value.code == "bad_address"


def test_outside_encodes_a_path_and_a_query_outside_ascii(tls, trust):
    url, seen = tls(_json(200, {"ok": True}))
    assert remote.outside("GET", f"{url}/страница с пробелом?имя=Анна&x=%41", private=LOCAL, context=trust) == \
        {"ok": True}
    assert seen[0]["path"] == ("/%D1%81%D1%82%D1%80%D0%B0%D0%BD%D0%B8%D1%86%D0%B0%20%D1%81%20%D0%BF%D1%80%D0%BE%D0"
                               "%B1%D0%B5%D0%BB%D0%BE%D0%BC?%D0%B8%D0%BC%D1%8F=%D0%90%D0%BD%D0%BD%D0%B0&x=%41")


def test_outside_tries_the_next_address_when_the_first_refuses_to_connect(tls, trust, monkeypatch):
    """У имени два адреса, первый не принимает соединения (на 127.0.0.2 этот порт никто не слушает): второй — тот
    же срок, тот же запрос, сертификат по имени."""
    url, seen = tls(_json(200, {"ok": True}))
    port = int(url.rsplit(":", 1)[1])
    getaddrinfo, calls = _names([["127.0.0.2", "127.0.0.1"]])
    monkeypatch.setattr(socket, "getaddrinfo", getaddrinfo)
    assert remote.outside("GET", f"https://two.test:{port}/a", private=("two.test",), context=trust) == {"ok": True}
    assert len(seen) == 1 and calls == ["two.test"]


def test_outside_closes_the_socket_that_tls_refused(answering):
    url = answering(_answer(200, b"{}"))
    port = int(url.rsplit(":", 1)[1])
    opened = []

    class Refusing:
        verify_mode, check_hostname = ssl.CERT_REQUIRED, True   # what HTTPSConnection reads on 3.12

        def wrap_socket(self, sock, server_hostname=None):
            opened.append(sock)
            raise ssl.SSLError("refused by the test")
    with pytest.raises(remote.RemoteError) as e:
        remote.outside("GET", f"https://127.0.0.1:{port}/a", private=LOCAL, context=Refusing())
    assert e.value.code == "unreachable" and len(opened) == 1 and opened[0].fileno() == -1
