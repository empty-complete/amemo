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
def serve():
    started = []

    def make(handler):
        server, url = _serve(handler)
        started.append(server)
        return url
    yield make
    for server in started:
        server.shutdown()


def test_a_large_answer_is_refused_without_reading_it_whole(serve, monkeypatch):
    monkeypatch.setattr(remote, "ANSWER_MAX", 1000)
    url = serve(_answer(200, b'{"x": "' + b"a" * 5000 + b'"}'))
    with pytest.raises(remote.RemoteError) as e:
        remote._request("GET", f"{url}/api/v1/session")
    assert e.value.code == "bad_answer" and e.value.status == 502


@pytest.mark.parametrize("body", [b"<html>a proxy page</html>", b"[1, 2]", b'"text"'])
def test_an_answer_that_is_not_a_json_object_is_a_remote_error(serve, body):
    url = serve(_answer(200, body, "text/html"))
    with pytest.raises(remote.RemoteError) as e:
        remote._request("GET", f"{url}/api/v1/session")
    assert e.value.code == "bad_answer" and "not JSON" in str(e.value)


def test_a_large_error_answer_is_dropped_and_the_status_stays(serve):
    url = serve(_answer(500, b"x" * (3 * remote.ERROR_MAX), "text/plain"))
    with pytest.raises(remote.RemoteError) as e:
        remote._request("GET", f"{url}/api/v1/session")
    assert e.value.code == "http_500" and e.value.status == 500 and len(str(e.value)) < 1000


def test_an_error_answer_keeps_its_code(serve):
    url = serve(_answer(403, b'{"code": "invitation_invalid", "detail": "the invitation code is not valid"}'))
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
def test_a_slow_answer_ends_at_the_deadline_of_the_whole_request(serve, handler):
    url = serve(handler)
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


def test_the_exchange_reads_error_answers_with_a_limit_too(serve):
    url = serve(_answer(502, b"x" * (3 * remote.ERROR_MAX), "text/plain"))
    answer = sync.UrlTransport(url, "amt_token", timeout=5).request("GET", "/api/v1/sync/state")
    assert answer.status == 502 and answer.body == b""
    small = serve(_answer(409, b'{"code": "format_newer"}'))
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
def test_the_deadline_holds_for_a_refusal_a_chunk_size_line_and_the_status_line(serve, handler):
    url = serve(handler)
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


def test_a_greeting_that_is_not_http_is_not_an_amemo_server(serve):
    url = serve(_NotHttp)
    with pytest.raises(remote.RemoteError) as e:
        remote._request("GET", f"{url}/api/v1/session", deadline=5.0)
    assert e.value.code == "bad_answer"


def test_a_cut_chunk_is_a_broken_answer(serve):
    url = serve(_CutChunk)
    with pytest.raises(remote.RemoteError) as e:
        remote._request("GET", f"{url}/api/v1/session", deadline=5.0)
    assert e.value.code == "unreachable"
    refusal = serve(_CutChunkRefusal)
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
def test_an_answer_to_the_join_that_did_not_arrive_whole_says_connect_again(serve, pg, status, length, body):
    from amemo import db

    db.prepare(pg)
    url = serve(_join_answer(status, length, body))
    with pytest.raises(remote.RemoteError) as e:
        remote.add(pg, url, "c" * 64, agent="person:gleb")
    assert e.value.code == "unreachable" and "same code" in str(e.value), str(e.value)
    assert pg.execute("SELECT count(*) FROM remote").fetchone()[0] == 0
