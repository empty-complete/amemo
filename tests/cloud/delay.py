"""A slow network for one member of the live cloud check: a CONNECT proxy that holds every byte for half the delay in
each direction and passes it on as it comes (it never waits for a whole answer: a stream such as /api/v1/live keeps
flowing). It does not open TLS. Standard library only.

    proxy = Delay(300, allowed={"team.amemo.test"}, upstream=("127.0.0.1", wire.port))
    env https_proxy=http://127.0.0.1:<proxy.port>

delay — milliseconds there and back together. allowed — the hosts a tunnel may go to (anything else gets 403 and
never leaves). upstream — another CONNECT proxy behind this one (the member's Wire, which records the traffic):
the tunnel is asked of it, and its refusal (502 with no connection) comes back as it is.
"""
from __future__ import annotations

import heapq
import socket
import threading
import time


class Delay:
    def __init__(self, delay_ms: float, *, allowed: set[str] | None = None,
                 upstream: tuple[str, int] | None = None) -> None:
        self.half = max(0.0, delay_ms) / 2000.0
        self.allowed = set(allowed) if allowed is not None else None
        self.upstream = upstream
        self._listener = socket.create_server(("127.0.0.1", 0))
        self.port = self._listener.getsockname()[1]
        self.tunnels = 0
        threading.Thread(target=self._accept, daemon=True, name=f"delay-{self.port}").start()

    def close(self) -> None:
        try:
            self._listener.close()
        except OSError:
            pass

    def _accept(self) -> None:
        while True:
            try:
                client, _ = self._listener.accept()
            except OSError:
                return
            threading.Thread(target=self._tunnel, args=(client,), daemon=True).start()

    def _tunnel(self, client: socket.socket) -> None:
        upstream = None
        try:
            head = _read_head(client)
            if not head:
                return
            line = head.split(b"\r\n", 1)[0].split(b" ")
            if len(line) < 2 or line[0] != b"CONNECT":
                client.sendall(b"HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\n\r\n")
                return
            target = line[1].decode()
            host, _, port = target.rpartition(":")
            if self.allowed is not None and host not in self.allowed:
                client.sendall(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
                return
            if self.upstream:
                upstream = socket.create_connection(self.upstream, timeout=30)
                upstream.sendall(f"CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n\r\n".encode())
                answer = _read_head(upstream) or b""
                if b" 200 " not in answer.split(b"\r\n", 1)[0] + b" ":
                    client.sendall(answer or b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n")
                    return
            else:
                upstream = socket.create_connection((host, int(port or 443)), timeout=30)
            upstream.settimeout(None)
            client.sendall(b"HTTP/1.1 200 Connection established\r\n\r\n")
            self.tunnels += 1
            done = threading.Event()
            pumps = [threading.Thread(target=self._pump, args=(a, b, done), daemon=True)
                     for a, b in ((client, upstream), (upstream, client))]
            for p in pumps:
                p.start()
            for p in pumps:
                p.join()
        except OSError:
            pass
        finally:
            for sock in (client, upstream):
                if sock is not None:
                    try:
                        sock.close()
                    except OSError:
                        pass

    def _pump(self, source: socket.socket, sink: socket.socket, done: threading.Event) -> None:
        """Bytes of one direction: each chunk leaves half the delay after it arrived, in order."""
        queue: list[tuple[float, int, bytes]] = []
        ready = threading.Condition()
        closed = [False]
        order = [0]

        def writer() -> None:
            while True:
                with ready:
                    while not queue and not closed[0]:
                        ready.wait()
                    if not queue:
                        break
                    due, _, chunk = queue[0]
                    wait = due - time.monotonic()
                    if wait > 0:
                        ready.wait(wait)
                        continue
                    heapq.heappop(queue)
                try:
                    sink.sendall(chunk)
                except OSError:
                    break
            try:
                sink.shutdown(socket.SHUT_WR)
            except OSError:
                pass

        out = threading.Thread(target=writer, daemon=True)
        out.start()
        try:
            while not done.is_set():
                chunk = source.recv(65536)
                if not chunk:
                    break
                with ready:
                    order[0] += 1
                    heapq.heappush(queue, (time.monotonic() + self.half, order[0], chunk))
                    ready.notify()
        except OSError:
            pass
        with ready:
            closed[0] = True
            ready.notify()
        out.join()


def _read_head(sock: socket.socket) -> bytes | None:
    """Bytes up to and including the blank line after the headers (read one at a time: nothing after it is taken)."""
    data = b""
    while b"\r\n\r\n" not in data:
        chunk = sock.recv(1)
        if not chunk:
            return data or None
        data += chunk
    return data
