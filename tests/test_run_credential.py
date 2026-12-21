"""A one-run credential reaches the server in both MCP modes; headers and labels grant nothing."""
import json

import pytest

from amemo import cli, db
from amemo.maintenance import runs

INIT = {"jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}}}
MCP_HEADERS = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_AGENT", "person:ann")
    db.prepare(pg)
    return pg


def live(kb, role="linker"):
    run = runs.start(kb, role=role, client="claude-code", requested="claude-opus-5-5", interval_end=None)
    return run, runs.issue_credential(kb, run)


def test_bridge_forwards_bearer_on_post_and_delete(monkeypatch):
    from amemo import mcp_bridge
    seen = []

    def fake_http(url, method, body=None, headers=None, **kw):
        seen.append((method, dict(headers)))
        return 200, {mcp_bridge.SESSION_HEADER: "s1"}, b'{"jsonrpc":"2.0","id":1,"result":{}}'
    monkeypatch.setattr(mcp_bridge, "_http", fake_http)
    import io
    b = mcp_bridge.Bridge("http://127.0.0.1:1", "model:claude-code", io.BytesIO(), credential="amr_x")
    b.send(json.dumps(INIT).encode())
    b.session = "s1"
    b.close()
    assert all(h.get("Authorization") == "Bearer amr_x" for _, h in seen) and {m for m, _ in seen} == {"POST", "DELETE"}


def test_bridge_without_credential_sends_no_authorization(monkeypatch):
    from amemo import mcp_bridge
    seen = []
    monkeypatch.setattr(mcp_bridge, "_http", lambda url, method, body=None, headers=None, **kw:
                        seen.append(headers) or (200, {}, b'{"jsonrpc":"2.0","id":1,"result":{}}'))
    import io
    mcp_bridge.Bridge("http://127.0.0.1:1", "model:claude-code", io.BytesIO()).send(json.dumps(INIT).encode())
    assert "Authorization" not in seen[0]


def test_http_run_credential_sets_principal_read_only(serve, kb):
    from amemo.service import session
    seen = {}
    real = session.Guard._refusal

    client = serve()
    run, secret = live(kb)
    app = client.app

    async def probe(scope, receive, send):
        seen.update(scope["state"])
        from starlette.responses import JSONResponse
        await JSONResponse({})(scope, receive, send)
    app.state.mcp.manager.handle_request = probe
    r = client.post("/mcp", headers={**MCP_HEADERS, "Authorization": f"Bearer {secret}"}, json=INIT)
    assert r.status_code == 200, r.text
    p = seen["run_principal"]
    assert p.run_id == run and p.role == "linker" and seen["mcp_agent"] == "model:claude-code"
    assert seen["can_write"] is False and secret not in repr(seen)
    assert real is session.Guard._refusal


def test_http_invalid_or_revoked_credential_is_401(serve, kb):
    client = serve()
    run, secret = live(kb)
    runs.finish(kb, run, state="done")
    for token in (secret, "amr_nonsense"):
        r = client.post("/mcp", headers={**MCP_HEADERS, "Authorization": f"Bearer {token}"}, json=INIT)
        assert r.status_code == 401 and r.json()["code"] == "run_credential_invalid"


def test_http_run_credential_only_reaches_mcp(serve, kb):
    client = serve()
    _, secret = live(kb)
    r = client.get("/api/v1/maintenance", headers={"Authorization": f"Bearer {secret}"})
    assert r.status_code == 403 and r.json()["code"] == "forbidden"


def test_http_header_cannot_impersonate_run(serve, kb):
    client = serve()
    seen = {}

    async def probe(scope, receive, send):
        seen.update(scope["state"])
        from starlette.responses import JSONResponse
        await JSONResponse({})(scope, receive, send)
    client.app.state.mcp.manager.handle_request = probe
    client.post("/mcp", headers={**MCP_HEADERS, "X-Amemo-Agent": "model:claude-opus-5-5"}, json=INIT)
    assert seen.get("run_principal") is None


def test_http_header_conflicting_with_run_is_refused(serve, kb):
    client = serve()
    _, secret = live(kb)
    r = client.post("/mcp", headers={**MCP_HEADERS, "Authorization": f"Bearer {secret}",
                                     "X-Amemo-Agent": "model:other"}, json=INIT)
    assert r.status_code == 403


def test_stdio_caller_revalidates_each_call(kb, dsn, tmp_path):
    from amemo import settings
    from amemo.service import mcp
    run, secret = live(kb, role="reviewer")
    s = settings.load({"AMEMO_DSN": dsn, "HOME": str(tmp_path)})
    with mcp.open_stdio(s, agent="model:claude-code", run_credential=secret) as rt:
        c = rt.caller(None)
        assert c.run_principal.role == "reviewer" and c.can_write is False and c.agent == "model:claude-code"
        runs.finish(kb, run, state="done")
        with pytest.raises(mcp._Refused) as e:
            rt.caller(None)
        assert e.value.problem.code == "run_credential_invalid"


def test_stdio_without_credential_has_no_run_principal(kb, dsn, tmp_path):
    from amemo import settings
    from amemo.service import mcp
    s = settings.load({"AMEMO_DSN": dsn, "HOME": str(tmp_path)})
    with mcp.open_stdio(s, agent="model:claude-code") as rt:
        assert rt.caller(None).run_principal is None and rt.caller(None).can_write is True


def test_amemo_mcp_refuses_invalid_credential(kb, dsn, tmp_path, capsys):
    env = {"AMEMO_DSN": dsn, "HOME": str(tmp_path), "AMEMO_RUN_CREDENTIAL": "amr_stale"}
    code = cli.main(["mcp"], env=env)
    assert code != 0 and "run_credential_invalid" in capsys.readouterr().err


def test_amemo_mcp_run_agent_comes_from_run_not_env(kb, dsn, tmp_path, monkeypatch, capsys):
    from amemo import mcp_bridge
    from amemo.service import mcp
    _, secret = live(kb)
    seen = {}

    class Stop(Exception):
        pass

    def fake_open(settings, *, agent, ready=None, run_credential=None, **kw):
        seen.update(agent=agent, run_credential=run_credential)
        raise Stop
    monkeypatch.setattr(mcp, "open_stdio", fake_open)
    monkeypatch.setattr(mcp_bridge, "find", lambda *a, **k: None)
    env = {"AMEMO_DSN": dsn, "HOME": str(tmp_path), "AMEMO_RUN_CREDENTIAL": secret, "AMEMO_AS_MODEL": "pretend-9"}
    assert cli.main(["mcp"], env=env) != 0             # Stop surfaces as an internal error after the call
    assert seen == {"agent": "model:claude-code", "run_credential": secret}


@pytest.mark.parametrize("method,path,ok", [
    ("POST", "/mcp", True), ("GET", "/mcp", True), ("DELETE", "/mcp", True),
    ("GET", "/api/v1/link-changes", True), ("POST", "/api/v1/link-proposals", True),
    ("POST", "/api/v1/link-reviews/claim", True), ("POST", "/api/v1/link-proposals/abc/resolve", True),
    ("POST", "/api/v1/link-proposals/abc/release", True),
    ("GET", "/api/v1/link-proposals", False), ("POST", "/api/v1/submit", False),
    ("POST", "/api/v1/link-proposals/abc/withdraw", False), ("PUT", "/api/v1/maintenance", False),
    ("POST", "/api/v1/link-proposals/a/b/resolve", False), ("GET", "/mcp/x", False)])
def test_run_credential_routes(method, path, ok):
    from amemo.service import session
    assert session.run_route(method, path) is ok


def test_verifier_run_cannot_resolve_or_claim_through_any_tool(kb, dsn, tmp_path):
    """Ключ стадии проверки: решать пункт (amemo_review_resolve), захватывать его (amemo_review_claim) и писать
    (amemo_submit) он не может — только ставить вердикты и рекомендации своими инструментами."""
    import anyio
    from dataclasses import replace
    from mcp import Client

    from amemo import settings
    from amemo.service import mcp
    _, secret = live(kb, role="verifier")
    s = settings.load({"AMEMO_DSN": dsn, "HOME": str(tmp_path), "AMEMO_AGENT": runs.owner()})

    async def main():
        with mcp.open_stdio(replace(s, agent="person:other"), agent="model:claude-code", run_credential=secret) as rt:
            async with Client(mcp.build(rt)) as client:
                result = await client.call_tool("amemo_verify_queue", {})
                assert result.is_error and result.structured_content["code"] == "forbidden"
        with mcp.open_stdio(s, agent="model:claude-code", run_credential=secret) as rt:
            async with Client(mcp.build(rt)) as client:
                for name, args in (("amemo_review_resolve", {"item": "0193b7c2-5e1a-7d40-9f2e-000000000001",
                                                             "outcome": "confirmed", "confidence": 0.99}),
                                   ("amemo_review_claim", {"reasons": ["warning"]}),
                                   ("amemo_submit", {"proposals": []})):
                    result = await client.call_tool(name, args)
                    assert result.is_error and result.structured_content["code"] == "read_only", name
                result = await client.call_tool("amemo_link_propose", {
                    "rel": "answers", "src": {}, "dst": {}, "reason": "The note answers the question",
                    "rules_version": "1"})
                assert result.is_error
                result = await client.call_tool("amemo_verify_queue", {})
                assert not result.is_error and result.structured_content["items"] == []
    anyio.run(main)
