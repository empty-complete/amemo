"""Client and provider contracts. All model responses are offline fixtures, including the real CLI CI case."""
import http.client
import io
import json
import os
import shutil
import sys
import urllib.request
from pathlib import Path

import pytest

from amemo.agents import chat, install, opencode
from amemo.maintenance import attest, executors, responses

FIX = Path(__file__).parent / "fixtures" / "linking"
EVENTS = (FIX / "codex_exec_events.jsonl").read_text()
MODEL = "gpt-5.4-2026-03-05"
STREAM = (FIX / "synthetic_openai_responses.sse").read_bytes()


class Upstream(io.BytesIO):
    status = 200

    def getheader(self, name):
        return "text/event-stream" if name == "Content-Type" else None

    def getheaders(self):
        return [("Content-Type", "text/event-stream")]


def mock_openai(monkeypatch, stream=STREAM):
    class TLS:
        def __init__(self, host, timeout):
            assert host == "api.openai.com"

        def request(self, method, path, body, headers):
            assert (method, path) == ("POST", "/v1/responses")
            assert headers["Authorization"] == "Bearer fixture-key"
            payload = json.loads(body)
            assert payload["model"] == MODEL and payload["store"] is False
            assert payload["stream"] is True

        def getresponse(self):
            return Upstream(stream)

        def close(self):
            pass

    # urllib builds its default opener on the first urlopen and reads HTTPSConnection then; built before the fake,
    # the test does not depend on whether another test in this process made a request first (CI runs in parts)
    monkeypatch.setattr(urllib.request, "_opener", urllib.request.build_opener())
    monkeypatch.setattr(http.client, "HTTPSConnection", TLS)


def request(url, token):
    body = json.dumps({"model": MODEL, "stream": True}).encode()
    with urllib.request.urlopen(urllib.request.Request(url + "/responses", data=body,
                                                      headers={"Authorization": "Bearer " + token}), timeout=5) as response:
        return response.read()


@pytest.mark.parametrize("stream, observed", [
    (STREAM, True),
    (STREAM.replace(MODEL.encode(), b"gpt-5.3-other"), False),
    (STREAM.replace(b'"status":"completed"', b'"status":"failed"'), False),
    (STREAM[:STREAM.index(b"event: response.completed")], False),
    (STREAM.replace(b'"status":"completed"', b'"model":"duplicate","status":"completed"'), False),
    (STREAM.replace(b'"status":"in_progress"', b'"headers":{"OpenAI-Model":"gpt-5.3-other"},"status":"in_progress"'), False),
    (STREAM.replace(b'"model":"' + MODEL.encode() + b'",', b""), False),
])
def test_observation_belongs_to_authenticated_per_run_stream(monkeypatch, stream, observed):
    mock_openai(monkeypatch, stream)
    with responses.provider("fixture-key", MODEL) as (url, token, observation):
        request(url, token)
    ev = observation.evidence(MODEL, EVENTS, "review")
    assert (ev.source == "observed") == observed
    assert (ev.model == MODEL) == observed
    assert ev.run_id == "review"
    assert ev.evidence_sha256 and "fixture-key" not in repr(ev)


def test_codex_api_requires_a_unique_complete_exchange_for_every_call(monkeypatch):
    mock_openai(monkeypatch)
    with responses.provider("fixture-key", MODEL) as (url, token, observation):
        with pytest.raises(urllib.error.HTTPError) as unauthenticated:
            request(url, "another-run")
        assert unauthenticated.value.code == 403
        assert observation.evidence(MODEL, EVENTS, "review").source == "unknown"
        assert request(url, token) == STREAM
        assert request(url, token) == STREAM  # same response ID twice
    assert observation.evidence(MODEL, EVENTS, "review").source == "unknown"
    assert executors.evidence("codex-api", MODEL, STREAM).source == "unknown"
    assert attest.family(MODEL) == "gpt-5.4"


def test_the_relay_counts_the_tokens_of_every_exchange(monkeypatch):
    mock_openai(monkeypatch)
    with responses.provider("fixture-key", MODEL) as (url, token, observation):
        request(url, token)
        request(url, token)
    assert observation.usage() == executors.Usage(20, None, None, 10, None, model=MODEL)
    observation.refused(observation.begin())            # an error answer used nothing: the sum stays whole
    assert observation.usage().input == 20
    observation.begin()                                 # an exchange cut off in the middle is unknown, not zero
    assert observation.usage() is None


def test_api_slot_reports_missing_credentials(tmp_path):
    exe = tmp_path / "codex"
    exe.write_text("#!/bin/sh\n")
    exe.chmod(0o755)
    assert executors.available("codex-api", {"PATH": str(tmp_path)}) == "auth_required"


def test_opencode_install_preserves_other_servers_and_settings(tmp_path):
    cfg = tmp_path / "config"
    cfg.mkdir()
    original = {"mcp": {"servers": {"other": {"type": "local", "command": ["other"]}}}, "share": "manual"}
    p = cfg / "opencode.json"
    p.write_text(json.dumps(original))
    env = {"HOME": str(tmp_path), "OPENCODE_CONFIG_DIR": str(cfg), "PATH": ""}
    install.install("opencode", env)
    servers = json.loads(p.read_text())["mcp"]["servers"]
    assert servers["other"] == original["mcp"]["servers"]["other"]
    assert servers["amemo"]["command"][-3:] == ["mcp", "--agent", "model:opencode"]
    assert not install.install("opencode", env).changes
    assert install.inspect("opencode", env).status == "ok"
    install.uninstall("opencode", env)
    assert json.loads(p.read_text()) == original


@pytest.mark.skipif(os.name == "nt", reason="POSIX fake executable")
def test_opencode_chat_executes_selected_client_and_returns_only_text(tmp_path):
    exe = tmp_path / "opencode"
    exe.write_text(f"#!{sys.executable}\n" + """
import json, os, sys
assert sys.argv[1:] == ["run", "--standalone", "--archived", "--title", "amemo", "--format", "json", "--model", "openai/gpt-5.4"]
assert sys.stdin.read() == "notes question"
assert not any(k.startswith("AMEMO_") for k in os.environ)
config = json.loads(os.environ["OPENCODE_CONFIG_CONTENT"])
assert config["permissions"] == [{"action":"*", "resource":"*", "effect":"deny"}]
print(json.dumps({"type":"reasoning","part":{"text":"hidden"}}))
print(json.dumps({"type":"text","part":{"text":"My answer"}}))
print(json.dumps({"type":"text","part":{"text":"."}}))
""")
    exe.chmod(0o755)
    assert chat.completion("opencode", "openai/gpt-5.4", "notes question",
                           {"PATH": str(tmp_path), "AMEMO_DSN": "vault"}) == "My answer."
    with pytest.raises(attest.Unpinned):
        opencode.command("openai/default")


SAID = '{"type":"step_start"}\n\n{"type":"text","part":{"text":"I have no tools."}}\n{"type":"step_finish"}\n'


@pytest.mark.parametrize("stdout, idle", [
    (SAID, True),
    (SAID + '{"type":"tool_use","part":{"tool":"amemo_amemo_link_changes","state":{"status":"error"}}}', False),
    (SAID + '{"type":"tool.called"}', False),           # a renamed event
    (SAID + '{"type":"te', False), (SAID + "[]", False), ("", False), (None, False)])
def test_opencode_is_idle_only_when_its_output_surely_names_no_tool(stdout, idle):
    assert opencode.idle(stdout) is idle


@pytest.mark.skipif(not os.environ.get("AMEMO_TEST_CODEX_BIN"), reason="pinned Codex installed by CI")
def test_real_codex_uses_provider_and_reports_success(monkeypatch, tmp_path):
    mock_openai(monkeypatch)
    # the npm launcher is `#!/usr/bin/env node`: keep only Node's own directory beside the system path
    node = shutil.which("node")
    path = os.pathsep.join([str(Path(node).parent), os.defpath] if node else [os.defpath])
    env = {"PATH": path, "HOME": str(tmp_path), "CODEX_HOME": str(tmp_path)}
    argv = executors.codex_argv(os.environ["AMEMO_TEST_CODEX_BIN"], model=MODEL, prompt="Reply READY",
                                amemo=[sys.executable, "-m", "amemo.cli"])
    argv[2:2] = executors.codex_tool_limits(tmp_path, MODEL, "Use only the supplied amemo MCP tools.")
    with responses.provider("fixture-key", MODEL) as (url, token, observation):
        env[responses.TOKEN_ENV] = token
        argv[2:2] = responses.provider_args(url)
        res = executors.spawn(argv, cwd=tmp_path, env=env, timeout=60)
    assert res.state == "done", res.reason
    evidence = observation.evidence(MODEL, res.stdout, "review")
    kinds = [json.loads(line).get("type") for line in res.stdout.splitlines() if line.startswith("{")]
    print("codex events:", kinds, "reason:", evidence.reason, "results:", observation.results)
    for line in res.stdout.splitlines():
        if '"item.' in line:
            print("codex item:", line[:400])
    assert evidence.source == "observed", evidence.reason


@pytest.mark.skipif(os.name == "nt", reason="POSIX fake executable")
def test_legacy_opencode_is_reported_incompatible_before_sending_a_prompt(tmp_path):
    exe = tmp_path / "opencode"
    exe.write_text(f"#!{sys.executable}\nimport sys\nassert sys.argv[1:] == ['run', '--help']\nprint('--model --format')")
    exe.chmod(0o755)
    assert executors.available("opencode", {"PATH": str(tmp_path)}) == "executor_incompatible"
