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
