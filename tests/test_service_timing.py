import logging

from amemo.service import timing


def test_a_slow_request_logs_its_phases(caplog):
    with caplog.at_level(logging.INFO, logger="amemo.service"):
        with timing.request("POST", "/api/v1/submit", slow_ms=0, client="device=12;key=1") as t:
            with t.phase("pool"):
                pass
            with t.phase("operation"):
                pass
    [line] = [r.getMessage() for r in caplog.records if r.getMessage().startswith("slow request")]
    assert "POST /api/v1/submit" in line and "pool=" in line and "operation=" in line
    assert "client[device=12;key=1]" in line


def test_a_fast_request_logs_nothing(caplog):
    with caplog.at_level(logging.INFO, logger="amemo.service"):
        with timing.request("GET", "/health", slow_ms=10_000, client=None):
            pass
    assert not [r for r in caplog.records if r.getMessage().startswith("slow request")]


def test_client_phases_are_sanitised():
    assert timing.client_phases("device=12;key=1") == "device=12;key=1"
    assert timing.client_phases("x" * 500) is None
    assert timing.client_phases("device=1\nfake log") is None
