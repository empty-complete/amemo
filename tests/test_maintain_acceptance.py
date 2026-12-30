"""Acceptance: `amemo maintain run --once` as a real process with stub agent clients that drive the real `amemo mcp`
over stdio with the one-run credential. Temporary HOME and config, the isolated test schema; no real client starts.
"""
import json
import os
import subprocess
import sys
import threading
from pathlib import Path

import pytest

from amemo import db, link_review, records
from amemo.maintenance import runs
from amemo.records import Item

REPO = Path(__file__).resolve().parents[1]
FAKE = Path(__file__).parent / "fake_agents"
OWNER = "person:ann"
QUESTION = "Where did I keep the invoice for the boiler repair?"
ANSWER = "The boiler repair invoice is in the blue folder on the bookshelf."


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def atom(conn, text):
    done = records.commit(conn, [Item("atom", {"kind": "fact", "label": {"en": text}})], agent=OWNER)
    rev = done.revisions[0]
    return {"ref": f"atm:{rev.record_id}", "revision": rev.n}


def end(conn, a, quote):
    text = link_review.revision_text(conn.execute("SELECT payload FROM atom_revision WHERE atom_id = %s AND n = %s",
                                                  (a["ref"][4:], a["revision"])).fetchone()[0])
    start = text.index(quote)
    return {**a, "quote": quote, "start": start, "end": start + len(quote)}


@pytest.fixture
def menv(kb, dsn, tmp_path):
    bin_ = tmp_path / "bin"
    bin_.mkdir()
    py = bin_ / "python3"                       # a symlinked venv python would lose the venv's packages
    py.write_text(f'#!/bin/sh\nexec "{sys.executable}" "$@"\n')
    py.chmod(0o755)
    amemo = bin_ / "amemo"
    amemo.write_text(f'#!/bin/sh\nexec "{sys.executable}" -m amemo.cli "$@"\n')
    amemo.chmod(0o755)
    claude_only = tmp_path / "claude-only"
    claude_only.mkdir()
    (claude_only / "claude").symlink_to(FAKE / "claude")
    return {"AMEMO_DSN": dsn, "HOME": str(tmp_path / "home"), "XDG_CONFIG_HOME": str(tmp_path / "cfg"),
            "AMEMO_DATA": str(tmp_path / "objects"), "AMEMO_AGENT": OWNER, "AMEMO_BACKEND": "none",
            "PYTHONPATH": str(REPO), "PATH": f"{bin_}{os.pathsep}{FAKE}{os.pathsep}/usr/bin{os.pathsep}/bin",
            "AMEMO_MAINTAIN_WINDOW_LAG": "0", "AMEMO_MAINTAIN_LINKER": "claude-code:claude-opus-5-5",
            "AMEMO_MAINTAIN_REVIEWER": "claude-code:claude-sonnet-5-5",
            "AMEMO_STUB_LOG": str(tmp_path / "agents.jsonl"), "_claude_only": str(claude_only), "_bin": str(bin_)}


@pytest.fixture
def pair(kb, menv):
    q, a = atom(kb, QUESTION), atom(kb, ANSWER)
    propose = {"rel": "answers", "src": end(kb, a, "blue folder on the bookshelf"),
               "dst": end(kb, q, "invoice for the boiler repair"),
               "reason": "The note says where the invoice the question asks about is kept.",
               "rules_version": "2026-12-04"}
    menv["AMEMO_FAKE_SCRIPT_LINKER"] = json.dumps(["changes", ["call", "amemo_link_propose", propose]])
    menv["AMEMO_FAKE_SCRIPT_REVIEWER"] = json.dumps(["accept_all"])
    return q, a


@pytest.fixture
def strict(kb):
    kb.execute("UPDATE maintenance_state SET independent_review = true WHERE id = 1")


def maintain(env, *args):
    env = {k: v for k, v in env.items() if not k.startswith("_")}
    p = subprocess.run([sys.executable, "-m", "amemo.cli", "maintain", *args, "--json"], env=env, cwd=REPO,
                       capture_output=True, text=True, timeout=240)
    assert p.stdout.strip(), p.stderr
    return json.loads(p.stdout)


def published(conn):
    return conn.execute("SELECT count(*) FROM link WHERE rel = 'answers' AND retired_at IS NULL").fetchone()[0]


def pending_reasons(conn):
    return [r[0] for r in conn.execute("SELECT pending_reason FROM link_proposal WHERE state = 'pending'")]


def test_first_pass_backfills_and_publishes_after_independent_review(kb, menv, pair):
    out = maintain(menv, "run", "--once")
    log = Path(menv["AMEMO_STUB_LOG"])
    assert out["result"] == "done" and "backfill" in out["flags"], (
        out["reasons"], out["linker"], out.get("reviewer"), log.read_text() if log.exists() else "no agent log",
        Path(str(log) + ".err").read_text()[-3000:] if Path(str(log) + ".err").exists() else "")
    assert out["linker"]["model_source"] == "observed" and out["reviewer"]["model_source"] == "observed"
    assert published(kb) == 1
    assert runs.state(kb)["checkpoint"] is not None
    secretless = Path(menv["AMEMO_STUB_LOG"]).read_text()
    assert "amr_" not in secretless


def test_same_model_is_refused_and_nothing_runs(kb, menv, pair, strict):
    menv["AMEMO_MAINTAIN_REVIEWER"] = "claude-code:claude-opus-5-5"
    out = maintain(menv, "run", "--once")
    assert out["result"] == "refused" and out["reasons"] == ["same_model"]
    assert published(kb) == 0 and runs.recent(kb) == []


def test_reviewer_without_model_evidence_leaves_proposal_pending(kb, menv, pair, strict):
    menv["AMEMO_FAKE_MODEL_REVIEWER"] = ""
    out = maintain(menv, "run", "--once")
    assert out["reviewer"]["model_source"] == "unknown" and "model_unattested" in out["reasons"]
    assert published(kb) == 0 and pending_reasons(kb)


def test_default_codex_reviewer_waits_without_owner_task(kb, menv, pair, strict):
    menv.pop("AMEMO_MAINTAIN_REVIEWER")
    out = maintain(menv, "run", "--once")
    assert out["publication"]["reason"] == "model_unattested" and out["reviewer"]["state"] == "skipped"
    assert published(kb) == 0 and pending_reasons(kb) == ["reviewer_unavailable"]
    assert kb.execute("SELECT count(*) FROM review_item WHERE state = 'queued'").fetchone()[0] == 0


def test_one_keeper_links_and_reviews_in_two_runs(kb, menv, pair):
    menv.pop("AMEMO_MAINTAIN_REVIEWER")
    out = maintain(menv, "run", "--once")
    assert out["result"] == "done" and out["publication"] == {"enabled": True, "reason": None}
    assert out["linker"]["run"] != out["reviewer"]["run"]
    assert out["linker"]["observed_model"] == out["reviewer"]["observed_model"] == "claude-opus-5-5"
    assert published(kb) == 1
    assert list(link_review.review_classes(kb).values()) == ["reviewed"]


def test_linker_that_never_reads_the_window_keeps_the_checkpoint(kb, menv, pair):
    menv["AMEMO_FAKE_SCRIPT_LINKER"] = json.dumps([])
    out = maintain(menv, "run", "--once")
    assert out["result"] == "failed" and "scan_incomplete" in out["reasons"]
    assert runs.state(kb)["checkpoint"] is None
    menv["AMEMO_FAKE_SCRIPT_LINKER"] = json.dumps(["changes"])
    assert maintain(menv, "run", "--once")["result"] == "done"
    assert runs.state(kb)["checkpoint"] is not None


def test_missing_linker_client_skips_and_catches_up(kb, menv, pair):
    out = maintain({**menv, "PATH": f"{menv['_bin']}{os.pathsep}/usr/bin{os.pathsep}/bin"}, "run", "--once")
    assert out["result"] == "skipped" and "executor_missing" in out["reasons"]
    assert runs.state(kb)["checkpoint"] is None
    assert maintain(menv, "run", "--once")["result"] == "done" and published(kb) == 1


def test_two_concurrent_passes_yield_one(kb, menv, pair):
    results = []
    threads = [threading.Thread(target=lambda: results.append(maintain(menv, "run", "--once"))) for _ in range(2)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert sorted(r["result"] for r in results) == ["done", "lease_held"]
    assert published(kb) == 1


def test_paused_stays_paused(kb, menv, pair):
    maintain(menv, "pause")
    assert maintain(menv, "run", "--once")["result"] == "paused"
    assert maintain(menv, "status")["paused"] is True and runs.recent(kb) == []


def test_status_after_a_pass_shows_evidence(kb, menv, pair):
    maintain(menv, "run", "--once")
    s = maintain(menv, "status")
    reviewer, linker = s["runs"][:2]
    assert linker["observed_model"] == "claude-opus-5-5" and reviewer["observed_model"] == "claude-sonnet-5-5"
    assert s["last_run"]["result"] == "done" and s["publication"]["enabled"] is True


def test_saving_a_thought_wakes_linker_and_publishes_reviewed_evidence(serve, kb, menv, monkeypatch):
    """The service wakes its real runner. Only the two external model replies are scripted."""
    import time
    from datetime import timedelta

    from amemo.catalyst import recovery
    from amemo.maintenance import executors, scan

    question = atom(kb, QUESTION)
    kb.execute("UPDATE maintenance_state SET checkpoint=%s WHERE id=1", (scan.window_end(kb, lag=timedelta()),))
    for key, value in menv.items():
        if not key.startswith("_"):
            monkeypatch.setenv(key, value)
    monkeypatch.setenv("AMEMO_MCP_BRIDGE", "0")
    monkeypatch.setenv("AMEMO_FAKE_SCRIPT_REVIEWER", '["accept_all"]')
    launch = executors.spawn

    def fake_agent(argv, *, env, **options):
        if env["AMEMO_FAKE_SCRIPT"] == "new-note":
            with db.connect(env["AMEMO_DSN"]) as conn:
                row = conn.execute("SELECT atom_id, n FROM atom_current WHERE payload->'body'->>'en' = %s",
                                   (ANSWER,)).fetchone()
                ref = {"ref": f"atm:{row[0]}", "revision": row[1]}
                propose = {"rel": "answers", "src": end(conn, ref, "blue folder on the bookshelf"),
                           "dst": end(conn, question, "invoice for the boiler repair"),
                           "reason": "The saved note answers the question about the boiler invoice.",
                           "rules_version": "2026-12-04"}
            env["AMEMO_FAKE_SCRIPT"] = json.dumps(["changes", ["call", "amemo_link_propose", propose]])
        return launch(argv, env=env, **options)

    monkeypatch.setenv("AMEMO_FAKE_SCRIPT_LINKER", "new-note")
    monkeypatch.setattr(executors, "spawn", fake_agent)
    # The in-app linker is only active while the desktop heartbeat is live.
    monkeypatch.setattr(recovery, "_deadline", time.monotonic() + 90)
    client = serve()
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"})
    runs.set_flags(kb, enabled=True)
    runs.set_when(kb, "now")                  # by default the pass waits for the night, not for a saved note
    label = {"en": ANSWER}
    written = client.post("/api/v1/submit", json={"proposals": [{"target": "atom", "payload": {
        "ref": "@answer", "kind": "note", "basis": "author", "label": label, "summary_plain": label, "body": label}}]})
    assert written.status_code == 200
    until = time.monotonic() + 35
    while time.monotonic() < until and not published(kb):
        time.sleep(0.1)
    assert published(kb) == 1
    assert {row["model_source"] for row in runs.recent(kb) if "empty" not in row["flags"]} == {"observed"}


def test_opencode_background_uses_run_scoped_mcp_and_leaves_proposals_pending(kb, menv, pair, strict):
    kb.execute("UPDATE maintenance_state SET explicit_agents = true WHERE id=1")
    menv["AMEMO_MAINTAIN_LINKER"] = "opencode:openai/gpt-5.4"
    out = maintain(menv, "run", "--once")
    assert out["linker"]["state"] == "done" and out["linker"]["model_source"] == "unknown"
    assert out["publication"]["reason"] == "model_unattested"
    assert published(kb) == 0 and pending_reasons(kb)


@pytest.mark.parametrize("mismatch", [False, True])
def test_codex_api_review_seals_only_authenticated_independent_models(kb, menv, pair, monkeypatch, mismatch, strict):
    import http.client
    from test_keeper_clients import MODEL, STREAM, Upstream
    from amemo.maintenance import runner

    reviewer = "gpt-5.3-other"
    env = {**menv, "OPENAI_API_KEY": "fixture-key", "AMEMO_MAINTAIN_LINKER": "codex-api:" + MODEL,
           "AMEMO_MAINTAIN_REVIEWER": "codex-api:" + reviewer}

    class TLS:
        def __init__(self, host, timeout):
            assert host == "api.openai.com"

        def request(self, method, path, body, headers):
            assert headers["Authorization"] == "Bearer fixture-key"
            self.model = json.loads(body)["model"]

        def getresponse(self):
            assert self.model in (MODEL, reviewer)
            serving = MODEL if mismatch else self.model
            return Upstream(STREAM.replace(MODEL.encode(), serving.encode()))

        def close(self):
            pass

    monkeypatch.setattr(http.client, "HTTPSConnection", TLS)
    out = runner.run_once(kb, env)
    assert out["linker"]["model_source"] == "observed"
    assert out["reviewer"]["model_source"] == ("unknown" if mismatch else "observed")
    assert published(kb) == int(not mismatch)
    assert bool(pending_reasons(kb)) == mismatch


def _keep_client_stderr(monkeypatch, executors):
    """Keep what the client wrote to stderr (the service reads it only on a failure), so a failed assertion shows it.
    The client runs as before: only a copy of each block its stderr pipe gives is kept."""
    errors, streams = [], []
    real = subprocess.Popen

    class Keeping(real):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            if kwargs.get("stderr") == subprocess.PIPE:
                errors.append(self.stderr)

    drain = executors._drain

    def keep(pipe, sink, *more):
        streams.append((pipe, sink))
        drain(pipe, sink, *more)

    monkeypatch.setattr(executors.subprocess, "Popen", Keeping)
    monkeypatch.setattr(executors, "_drain", keep)
    return errors, streams


def _stderr_tail(errors, streams, lines=40):
    """The last lines of the client's stderr, keys and addresses with secrets taken out."""
    import re

    from amemo.maintenance import executors
    text = "".join(b"".join(sink).decode("utf-8", "replace") for pipe, sink in streams if pipe in errors)
    text = executors._SECRETS.sub("[redacted]", text)
    text = re.sub(r"(?i)\b([a-z][a-z0-9+.-]*://)[^/\s@]+@", r"\1[redacted]@", text)
    text = re.sub(r"(?i)([?&](?:[a-z_]*(?:key|token|secret|sig|signature|password|auth)[a-z_]*)=)[^&\s]+",
                  r"\1[redacted]", text)
    return "\n".join(text.splitlines()[-lines:]) or "(empty)"


@pytest.mark.skipif(not os.environ.get("AMEMO_TEST_OPENCODE_BIN"), reason="pinned OpenCode installed by CI")
def test_real_opencode_uses_scoped_mcp_tools(kb, menv, monkeypatch):
    """A synthetic provider asks the published OpenCode CLI to page the real amemo MCP server."""
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from amemo.agents import opencode
    from amemo.maintenance import executors, runner

    calls = []

    class Provider(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            if self.path != "/v1/responses":
                self.send_error(404)
                return
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            names = [tool.get("name", "") for tool in body.get("tools", [])]
            returned = any(i.get("type") == "function_call_output" for i in body["input"])
            calls.append((names, returned))
            tool = next((name for name in names if name.endswith("amemo_link_changes")), None)
            if tool and not returned:           # a later request too: the first start may go on without the tools
                item = {"type": "function_call", "name": tool, "arguments": '{"limit":2}',
                        "status": "completed", "id": "fc_fixture", "call_id": "call_fixture"}
            else:
                item = {"type": "message", "role": "assistant", "status": "completed", "id": "msg_fixture",
                        "content": [{"type": "output_text", "text": "DONE", "annotations": []}]}
            response = {"id": "resp_" + str(len(calls)), "object": "response", "model": "fixture-1"}
            events = [{"type": "response.created", "response": {**response, "status": "in_progress"}},
                      {"type": "response.output_item.added", "output_index": 0, "item": {**item, "status": "in_progress"}},
                      {"type": "response.output_item.done", "output_index": 0, "item": item},
                      {"type": "response.completed", "response": {**response, "output": [item], "status": "completed",
                                                                  "usage": {"input_tokens": 10, "output_tokens": 4,
                                                                            "total_tokens": 14}}}]
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            for e in events:
                self.wfile.write(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n".encode())

    atom(kb, "Offline OpenCode acceptance note")
    kb.execute("UPDATE maintenance_state SET explicit_agents = true WHERE id=1")
    env = {**menv, "PATH": str(Path(os.environ["AMEMO_TEST_OPENCODE_BIN"]).parent) + os.pathsep + menv["PATH"],
           "AMEMO_MAINTAIN_LINKER": "opencode:fixture/fixture-1", "AMEMO_MAINTAIN_REVIEWER": "",
           "OPENCODE_DISABLE_MODELS_FETCH": "true", "OPENCODE_DB": ":memory:", "FIXTURE_API_KEY": "fixture-only",
           "HTTP_PROXY": "http://127.0.0.1:1", "HTTPS_PROXY": "http://127.0.0.1:1", "NO_PROXY": "127.0.0.1"}
    with ThreadingHTTPServer(("127.0.0.1", 0), Provider) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        configure = opencode.environment

        def local_provider(env, cwd, amemo=None):
            child = configure(env, cwd, amemo)
            config = json.loads(child["OPENCODE_CONFIG_CONTENT"])
            config["providers"] = {"fixture": {"models": {"fixture-1": {"name": "Offline fixture"}},
                "package": "@opencode/ai/providers/openai/responses", "env": ["FIXTURE_API_KEY"],
                "settings": {"baseURL": f"http://127.0.0.1:{server.server_port}/v1", "transport": "http"}}}
            child["OPENCODE_CONFIG_CONTENT"] = json.dumps(config)
            return child

        monkeypatch.setattr(opencode, "environment", local_provider)
        monkeypatch.setattr(runner, "TIMEOUT", 90)
        errors, streams = _keep_client_stderr(monkeypatch, executors)
        try:
            out = runner.run_once(kb, env)
        finally:
            server.shutdown()
            thread.join()
    why = f"linker: {out.get('linker')}; provider calls: {calls}; opencode stderr:\n{_stderr_tail(errors, streams)}"
    assert out["linker"]["state"] == "done", why
    assert out["linker"]["model_source"] == "unknown"
    assert any(returned for _, returned in calls), why
    assert not any(n in {"shell", "read", "edit"} for names, _ in calls for n in names)
