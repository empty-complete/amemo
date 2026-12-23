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
