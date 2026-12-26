"""Faults of the exchange found by the design reviews that are also in main (present-faults.md): loss-30, simple-23,
loss-26. Each test fails without its fix."""
import pytest
from sync_support import doc

pytest_plugins = ["test_team_service", "sync_support"]


def test_one_exchange_asks_the_server_for_its_state_once(two):
    a = two["a"]
    a.write(doc("Запись"))
    a.transport.calls.clear()
    a.exchange()
    assert [p for m, p in a.transport.calls if p.endswith("/sync/state")] == ["/api/v1/sync/state"]


@pytest.mark.serial(reason="measures time")
def test_a_server_that_takes_the_connection_and_never_answers_is_given_up_on_soon():
    import socket
    import threading
    import time

    import pytest

    from amemo import sync

    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    listener.listen(1)
    held = []
    threading.Thread(target=lambda: held.append(listener.accept()), daemon=True).start()
    transport = sync.UrlTransport(f"http://127.0.0.1:{listener.getsockname()[1]}", "t", first_timeout=0.5)
    start = time.monotonic()
    with pytest.raises(sync.TransportError):
        transport.request("GET", "/api/v1/sync/state")
    assert time.monotonic() - start < 5                 # not the 60 s of a request to a server that answered
    listener.close()


@pytest.mark.serial(reason="depends on real time")
def test_one_slow_crystal_does_not_hold_the_exchange_of_the_others(monkeypatch):
    import contextlib
    import threading
    import time

    from amemo import sync

    class Names:
        def execute(self, *args):
            return self

        def fetchall(self):
            return [("slow",), ("quick",)]
    done = {}
    release = threading.Event()

    def exchange(conn, name, store=None):
        if name == "slow":
            release.wait(10)
        done[name] = time.monotonic()
    monkeypatch.setattr(sync, "exchange", exchange)
    monkeypatch.setattr(sync, "_BACKOFF", {})
    runner = threading.Thread(target=lambda: sync.exchange_all(Names(), connect=lambda: contextlib.nullcontext(None)))
    runner.start()
    deadline = time.monotonic() + 5
    while "quick" not in done and time.monotonic() < deadline:
        time.sleep(0.05)
    assert "quick" in done and "slow" not in done        # the quick crystal did not wait for the slow one
    release.set()
    runner.join(10)
    assert "slow" in done


def test_a_record_the_server_refuses_does_not_keep_the_others_of_its_unit_from_going(two):
    import json
    import uuid

    from amemo import sync

    b, server = two["b"], two["server"]
    done = b.write(doc("Первая"), doc("Вторая"))                   # one batch: one unit of two records
    ids = [uuid.UUID(r["ref"].split(":", 1)[1]) for r in done["records"]]
    plain, refused = b.transport.request, []

    def refuse_the_second(method, path, **kw):
        if path.endswith("/sync/push") and not refused:
            unit = kw["json_body"]["units"][0]
            refused.append(unit["records"][1]["id"])
            answer = {"format": sync.FORMAT, "units": [{"id": unit["id"], "state": "rejected", "records": [],
                      "report": {"schema": "amem.check/1", "issues": [
                          {"level": 1, "severity": "violation", "code": "schema", "where": "@s1: label",
                           "message": "refused by the test"}]}}]}
            return sync.Answer(200, json.dumps(answer).encode(), "application/json")
        return plain(method, path, **kw)
    b.transport.request = refuse_the_second
    b.exchange()
    first, second = (ids if str(ids[1]) == refused[0] else ids[::-1])
    units = b.conn.execute("SELECT records, state FROM sync_outbox ORDER BY created_at").fetchall()
    assert ([second], "rejected") in [(list(r), s) for r, s in units]
    assert ([first], "unsent") in [(list(r), s) for r, s in units]
    b.exchange()                                                   # the rest goes by itself
    assert server.execute("SELECT 1 FROM atom WHERE id = %s", (first,)).fetchone() is not None
    assert server.execute("SELECT 1 FROM atom WHERE id = %s", (second,)).fetchone() is None


@pytest.mark.serial(reason="depends on real time")
def test_the_background_exchange_leaves_the_person_a_connection_while_servers_do_not_answer(monkeypatch):
    """A pool of 4: the names are read on a connection that goes back before the exchanges start, and at most
    PARALLEL crystals hold one while their servers do not answer; a page request still gets one at once."""
    import contextlib
    import threading

    from amemo import sync

    pool = threading.BoundedSemaphore(4)

    class Names:
        def execute(self, *args):
            return self

        def fetchall(self):
            return [(f"c{i}",) for i in range(6)]

    @contextlib.contextmanager
    def connect():
        assert pool.acquire(timeout=10), "the pool is exhausted"
        try:
            yield Names()
        finally:
            pool.release()
    release = threading.Event()
    monkeypatch.setattr(sync, "exchange", lambda conn, name, store=None: release.wait(10))
    monkeypatch.setattr(sync, "_BACKOFF", {})
    runner = threading.Thread(target=lambda: sync.exchange_all(None, connect=connect))
    runner.start()
    try:
        threading.Event().wait(0.5)                     # the exchanges hold their connections now
        got = pool.acquire(timeout=0.5)                 # a page request of the person
        assert got, "no connection was left for the person"
        pool.release()
    finally:
        release.set()
        runner.join(20)


def _silent_server():
    import socket
    import threading
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    listener.listen(4)
    held = []

    def accept():
        while True:
            try:
                held.append(listener.accept())
            except OSError:
                return
    threading.Thread(target=accept, daemon=True).start()
    return listener


@pytest.mark.serial(reason="measures time")
def test_only_a_first_state_request_gets_the_short_wait():
    import time

    import pytest

    from amemo import sync
    listener = _silent_server()
    url = f"http://127.0.0.1:{listener.getsockname()[1]}"
    try:
        transport = sync.UrlTransport(url, "t", timeout=3, first_timeout=0.5)
        start = time.monotonic()
        with pytest.raises(sync.TransportError):
            transport.request("POST", "/api/v1/submit", json_body={})       # a forwarded action: the full wait
        assert time.monotonic() - start >= 2.5
        transport = sync.UrlTransport(url, "t", timeout=3, first_timeout=0.5)
        start = time.monotonic()
        with pytest.raises(sync.TransportError):
            transport.request("GET", "/api/v1/sync/state")                  # the exchange: the short wait
        assert time.monotonic() - start < 2
    finally:
        listener.close()
