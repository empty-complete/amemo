"""tests/cloud/delay.py: the slow network of the live cloud check passes bytes on as they come, not as a whole answer,
holds them for the delay asked (half each way, within 20 %), refuses other hosts, and gives back the refusal of the
proxy behind it."""
import importlib.util
import socket
import threading
import time
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location("cloud_delay", Path(__file__).parent / "cloud" / "delay.py")
delay = importlib.util.module_from_spec(spec)
spec.loader.exec_module(delay)


def _server(handler) -> int:
    listener = socket.create_server(("127.0.0.1", 0))

    def run():
        while True:
            try:
                conn, _ = listener.accept()
            except OSError:
                return
            threading.Thread(target=handler, args=(conn,), daemon=True).start()
    threading.Thread(target=run, daemon=True).start()
    return listener.getsockname()[1]


def _tunnel(proxy_port: int, target: str) -> tuple[socket.socket, bytes]:
    sock = socket.create_connection(("127.0.0.1", proxy_port), timeout=10)
    sock.sendall(f"CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n\r\n".encode())
    head = b""
    while b"\r\n\r\n" not in head:
        chunk = sock.recv(1)
        if not chunk:
            break
        head += chunk
    return sock, head


def _echo(conn):
    with conn:
        while data := conn.recv(65536):
            conn.sendall(data)


@pytest.mark.parametrize("ms", [100, 300])
def test_a_round_trip_takes_the_delay_asked(ms):
    port = _server(_echo)
    proxy = delay.Delay(ms, allowed={"127.0.0.1"})
    sock, head = _tunnel(proxy.port, f"127.0.0.1:{port}")
    assert head.startswith(b"HTTP/1.1 200")
    took = []
    for i in range(3):
        started = time.monotonic()
        sock.sendall(f"ping {i}".encode())
        assert sock.recv(100) == f"ping {i}".encode()
        took.append(time.monotonic() - started)
    sock.close()
    proxy.close()
    for t in took:
        assert ms / 1000 * 0.8 <= t <= ms / 1000 * 1.2, took


def test_bytes_pass_on_as_they_come_not_as_a_whole_answer():
    second = threading.Event()

    def slow(conn):
        with conn:
            conn.recv(100)
            conn.sendall(b"first part;")
            second.wait(5)                              # the second part is sent only after the first arrived
            conn.sendall(b"second part")
    port = _server(slow)
    proxy = delay.Delay(200, allowed={"127.0.0.1"})
    sock, _ = _tunnel(proxy.port, f"127.0.0.1:{port}")
    sock.sendall(b"go")
    assert sock.recv(100) == b"first part;"             # it came before the answer was whole
    second.set()
    assert sock.recv(100) == b"second part"
    sock.close()
    proxy.close()


def test_another_host_is_refused_and_never_reached():
    proxy = delay.Delay(100, allowed={"team.amemo.test"})
    sock, head = _tunnel(proxy.port, "example.org:443")
    assert head.startswith(b"HTTP/1.1 403") and proxy.tunnels == 0
    sock.close()
    proxy.close()


def test_the_refusal_of_the_proxy_behind_comes_back():
    def refusing(conn):
        with conn:
            conn.recv(1000)
            conn.sendall(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n")
    upstream = _server(refusing)
    proxy = delay.Delay(100, upstream=("127.0.0.1", upstream))
    sock, head = _tunnel(proxy.port, "team.amemo.test:443")
    assert head.startswith(b"HTTP/1.1 502")
    sock.close()
    proxy.close()


def test_through_the_proxy_behind_the_bytes_reach_the_server():
    port = _server(_echo)

    def plain_proxy(conn):                              # a CONNECT proxy like Wire, without opening TLS
        head = b""
        while b"\r\n\r\n" not in head:
            head += conn.recv(1)
        up = socket.create_connection(("127.0.0.1", port))
        conn.sendall(b"HTTP/1.1 200 Connection established\r\n\r\n")
        data = conn.recv(100)
        up.sendall(data)
        conn.sendall(up.recv(100))
        up.close()
        conn.close()
    behind = _server(plain_proxy)
    proxy = delay.Delay(100, allowed={"team.amemo.test"}, upstream=("127.0.0.1", behind))
    sock, head = _tunnel(proxy.port, "team.amemo.test:443")
    assert head.startswith(b"HTTP/1.1 200")
    sock.sendall(b"hello")
    assert sock.recv(100) == b"hello"
    sock.close()
    proxy.close()
