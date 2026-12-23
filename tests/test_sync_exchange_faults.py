"""Faults of the exchange found by the design reviews that are also in main (present-faults.md): loss-30, simple-23,
loss-26. Each test fails without its fix."""
from sync_support import doc

pytest_plugins = ["test_team_service", "sync_support"]


def test_one_exchange_asks_the_server_for_its_state_once(two):
    a = two["a"]
    a.write(doc("Запись"))
    a.transport.calls.clear()
    a.exchange()
    assert [p for m, p in a.transport.calls if p.endswith("/sync/state")] == ["/api/v1/sync/state"]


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
