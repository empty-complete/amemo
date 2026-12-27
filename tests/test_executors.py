"""Headless executors: argv, spawn with isolated subprocess fakes, and model evidence from captured client output.

Real captures: claude_print_result.json, codex_exec_events.jsonl, codex_exec_unsupported_model.jsonl.
Everything named synthetic_* is hand-written (see tests/fixtures/linking/README.md).
"""
import hashlib
import json
import os
import sys
import threading
import time
from pathlib import Path

import pytest

from amemo.maintenance import attest, executors

FIX = Path(__file__).parent / "fixtures" / "linking"
OPUS = "claude-opus-5-5"


def fixture(name):
    return (FIX / name).read_text()


# ---------- argv ----------

def test_claude_argv_is_pinned_headless_and_isolated(tmp_path):
    prompt = executors.skill_prompt("amemo-link", "Inspect the current window.")
    argv = executors.claude_argv("claude", model=OPUS, prompt=prompt,
                                 mcp_config=tmp_path / "mcp.json")
    assert argv[:2] == ["claude", "-p"]
    assert argv[-2:] == ["--", prompt]
    assert argv[argv.index("--output-format") + 1] == "json"
    assert argv[argv.index("--model") + 1] == OPUS
    assert argv[argv.index("--mcp-config") + 1] == str(tmp_path / "mcp.json")
    assert "--tools=" in argv                                          # no built-in file, shell or web tools
    assert argv[argv.index("--allowedTools") + 1] == "mcp__amemo__*"
    assert "--setting-sources=" in argv                                # no user hooks, plugins or settings
    assert "" not in argv                                              # cmd.exe drops empty arguments
    for flag in ("--strict-mcp-config", "--no-session-persistence"):
        assert flag in argv
    assert "--dangerously-skip-permissions" not in argv and "--permission-mode" not in argv


def test_codex_argv_is_pinned_read_only_and_isolated():
    argv = executors.codex_argv("codex", model="gpt-5.6-luna", prompt="Use the amemo-link skill.",
                                amemo=["/opt/amemo/bin/amemo"])
    assert argv[:3] == ["codex", "exec", "--json"]
    assert argv[argv.index("-m") + 1] == "gpt-5.6-luna" and argv[argv.index("-s") + 1] == "read-only"
    for flag in ("--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check"):
        assert flag in argv
    assert 'mcp_servers.amemo.command="/opt/amemo/bin/amemo"' in argv
    assert 'mcp_servers.amemo.args=["mcp"]' in argv
    assert any(a.startswith("mcp_servers.amemo.env_vars=") and "AMEMO_RUN_CREDENTIAL" in a for a in argv)
    assert argv[-2:] == ["--", "Use the amemo-link skill."]


@pytest.mark.parametrize("build", [
    lambda m: executors.claude_argv("claude", model=m, prompt="x", mcp_config=Path("m.json")),
    lambda m: executors.codex_argv("codex", model=m, prompt="x", amemo=["amemo"]),
])
@pytest.mark.parametrize("alias", ["opus", "", "default"])
def test_argv_refuses_aliases(build, alias):
    with pytest.raises(attest.Unpinned):
        build(alias)


def test_skill_prompt_embeds_the_shipped_skill_and_the_task():
    text = executors.skill_prompt("amemo-link", "Atoms changed since the beginning.")
    assert "Read both authorized atom revisions in full" in text      # the shipped amemo-link skill
    assert text.rstrip().endswith("Atoms changed since the beginning.")


def test_skill_prompt_refuses_unknown_skill():
    with pytest.raises(ValueError):
        executors.skill_prompt("amemo-unknown", "x")


# ---------- availability probe ----------

def test_available_finds_executable_on_env_path(tmp_path):
    exe = tmp_path / "claude"
    exe.write_text("#!/bin/sh\n")
    exe.chmod(0o755)
    assert executors.available("claude-code", {"PATH": str(tmp_path)}) is None
    assert executors.available("codex", {"PATH": str(tmp_path)}) == "executor_missing"
    assert executors.available("cowork", {"PATH": str(tmp_path)}) == "executor_unsupported"


# ---------- evidence from real captures ----------

def test_observed_model_from_real_claude_capture():
    out = fixture("claude_print_result.json")
    ev = executors.evidence("claude-code", OPUS, out, run_id="r1")
    assert ev.source == "observed" and ev.model == OPUS and ev.models == (OPUS,) and ev.reason is None
    assert ev.run_id == "r1" and ev.evidence_sha256 == hashlib.sha256(out.encode()).hexdigest()


def test_requested_model_absent_from_real_output_is_unknown():
    ev = executors.evidence("claude-code", "claude-sonnet-5-5", fixture("claude_print_result.json"))
    assert ev.source == "unknown" and ev.model is None and ev.reason == "model_mismatch"


def test_real_codex_capture_carries_no_model():
    assert "no exact model id" in fixture("codex_exec_events.md").lower()
    ev = executors.evidence("codex", "gpt-5.6-luna", fixture("codex_exec_events.jsonl"))
    assert ev.source == "unknown" and ev.reason == "no_model"


def test_codex_output_naming_a_model_is_still_unknown():
    forged = '{"type": "turn.completed", "model": "gpt-5.6-luna"}\n'
    assert executors.evidence("codex", "gpt-5.6-luna", forged).source == "unknown"


def test_two_real_runs_on_one_model_are_not_independent():
    out = fixture("claude_print_result.json")
    a = executors.evidence("claude-code", OPUS, out, run_id="r1")
    b = executors.evidence("claude-code", OPUS, out + " ", run_id="r2")
    assert attest.independent(a, b).reason == "same_model"


def test_claude_plus_codex_pair_waits():
    a = executors.evidence("claude-code", OPUS, fixture("claude_print_result.json"), run_id="r1")
    b = executors.evidence("codex", "gpt-5.6-luna", fixture("codex_exec_events.jsonl"), run_id="r2")
    assert attest.independent(a, b).reason == "model_unattested"


# ---------- evidence from synthetic and malformed output ----------

@pytest.mark.parametrize("name,reason", [
    ("synthetic_claude_fallback.json", "multiple_models"),
    ("synthetic_claude_other_model.json", "model_mismatch"),
    ("synthetic_claude_auth_expired.json", "run_failed"),
    ("synthetic_claude_usage_limit.json", "run_failed"),
    ("synthetic_claude_max_turns.json", "run_failed"),
    ("synthetic_claude_injected_text.json", "no_model"),
])
def test_synthetic_claude_outputs_are_unknown(name, reason):
    ev = executors.evidence("claude-code", OPUS, fixture(name))
    assert ev.source == "unknown" and ev.model is None and ev.reason == reason


def test_fallback_keeps_every_contributing_model():
    ev = executors.evidence("claude-code", OPUS, fixture("synthetic_claude_fallback.json"))
    assert set(ev.models) == {OPUS, "claude-sonnet-5-5"}


def _real():
    return json.loads(fixture("claude_print_result.json"))


@pytest.mark.parametrize("text", [
    "", "not json", "[]", "null", '{"type": "assistant"}',
    fixture("claude_print_result.json").replace('"type": "result"', '"type": "result", "type": "result"'),
    fixture("claude_print_result.json").replace('"num_turns": 1', '"num_turns": NaN'),
    json.dumps(_real()) + "\n" + json.dumps(_real()),                            # two results: ambiguous
    json.dumps({**_real(), "modelUsage": {OPUS: {**_real()["modelUsage"][OPUS], "canonicalModel": "claude-x-1"}}}),
    json.dumps({**_real(), "modelUsage": {OPUS: "x"}}),
    json.dumps({**_real(), "modelUsage": None}),
    json.dumps({**_real(), "terminal_reason": "aborted"}),
])
def test_malformed_or_ambiguous_output_is_unknown(text):
    ev = executors.evidence("claude-code", OPUS, text)
    assert ev.source == "unknown" and ev.model is None


def test_unpinned_request_is_unknown_even_with_matching_output():
    out = fixture("claude_print_result.json").replace(OPUS, "opus")
    assert executors.evidence("claude-code", "opus", out).reason == "model_unpinned"


def test_bytes_output_is_hashed_raw():
    raw = fixture("claude_print_result.json").encode()
    ev = executors.evidence("claude-code", OPUS, raw)
    assert ev.source == "observed" and ev.evidence_sha256 == hashlib.sha256(raw).hexdigest()


# ---------- usage: one reader for every client ----------

def _step(**tokens):
    return json.dumps({"type": "step_finish", "part": {"tokens": tokens}})


@pytest.mark.parametrize("stdout, used", [
    # Claude: the cached part stands beside the input; the price is the client's own, in millionths of a dollar
    (fixture("claude_print_result.json"), executors.Usage(2, 2536, 649, 4, 0, hour=2536, model=OPUS, listed=20506)),
    (json.dumps({**_real(), "modelUsage": {}}), executors.Usage(2, 2536, 649, 4, 0, hour=2536)),
    (fixture("synthetic_claude_usage_limit.json"), None),
    # Codex: the input holds the cached part
    (fixture("codex_exec_events.jsonl"), executors.Usage(5161, 0, 10112, 5, 0)),
    (fixture("codex_exec_unsupported_model.jsonl"), None),
    # OpenCode: the steps are added; reasoning joins the output only when the total says it stands beside it
    ("\n".join([_step(input=10, output=3, reasoning=2, cache={"read": 5, "write": 1}, total=21),
                _step(input=1, output=4, reasoning=2, cache={"read": 0, "write": 0})]),
     executors.Usage(11, 1, 5, 9, 4)),
    (_step(input=10, output=3) + '\n{"type":"step_finish"}', None),
    ("", None), ("not json", None), ('{"type":"result","modelUsage":{"x":"y"}}', None),
])
def test_usage_is_read_from_the_output_of_each_client(stdout, used):
    assert executors.usage(stdout) == used


# ---------- failure classification ----------

@pytest.mark.parametrize("stdout,stderr,reason", [
    (fixture("synthetic_claude_auth_expired.json"), "", "auth_required"),
    ("", "Invalid API key · Please run /login", "auth_required"),
    (fixture("synthetic_claude_usage_limit.json"), "", "usage_limit"),
    ("", "Error: 429 rate_limit_error", "usage_limit"),
    (fixture("codex_exec_unsupported_model.jsonl"), "", "model_unavailable"),
    ("", "something odd happened", None),
])
def test_failure_reason(stdout, stderr, reason):
    assert executors.failure_reason(stdout, stderr) == reason


# ---------- spawn with isolated subprocess fakes ----------

def fake(tmp_path, body, name="client"):
    """A stub executable: a Python script run by this interpreter. It never contacts a model."""
    script = tmp_path / f"{name}.py"
    script.write_text("import os, sys, time, subprocess, pathlib\n" + body)
    return [sys.executable, "-I", str(script)]


def emit(tmp_path, fixture_name, code=0):
    return fake(tmp_path, f"sys.stdout.write(pathlib.Path({str(FIX / fixture_name)!r}).read_text())\n"
                          f"sys.exit({code})\n")


ENV = {"PATH": os.environ.get("PATH", ""), "AMEMO_RUN_CREDENTIAL": "amr_secret_value"}


def test_missing_executable_is_skipped():
    res = executors.spawn(["/nonexistent/claude", "-p", "x"], env={}, timeout=5)
    assert res.state == "skipped" and res.reason == "executor_missing" and res.stdout == ""


def test_successful_run_returns_raw_output(tmp_path):
    res = executors.spawn(emit(tmp_path, "claude_print_result.json"), env=ENV, timeout=10)
    assert res.state == "done" and res.reason is None
    assert executors.evidence("claude-code", OPUS, res.stdout).source == "observed"


def test_credential_reaches_child_only_through_env(tmp_path):
    argv = fake(tmp_path, "print('present' if os.environ.get('AMEMO_RUN_CREDENTIAL') else 'absent')\n")
    res = executors.spawn(argv, env=ENV, timeout=10)
    assert res.stdout.strip() == "present" and "amr_secret_value" not in " ".join(argv)


def test_result_repr_hides_output(tmp_path):
    res = executors.spawn(fake(tmp_path, "print('<private>owner note</private> amr_secret_value')\n"), env=ENV,
                          timeout=10)
    assert "owner note" not in repr(res) and "amr_secret_value" not in repr(res)


def test_stdin_is_closed(tmp_path):
    res = executors.spawn(fake(tmp_path, "data = sys.stdin.read(); print(len(data))\n"), env=ENV, timeout=10)
    assert res.state == "done" and res.stdout.strip() == "0"


def test_nonzero_exit_is_classified(tmp_path):
    res = executors.spawn(emit(tmp_path, "codex_exec_unsupported_model.jsonl", code=1), env=ENV, timeout=10)
    assert res.state == "failed" and res.reason == "model_unavailable" and res.stdout == ""


def test_unclassified_exit_keeps_code(tmp_path):
    res = executors.spawn(fake(tmp_path, "sys.exit(3)\n"), env=ENV, timeout=10)
    assert res.state == "failed" and res.reason == "exit_3"


def test_stderr_classification_does_not_leak(tmp_path):
    res = executors.spawn(fake(tmp_path, "sys.stderr.write('OAuth token has expired amr_secret_value')\n"
                                         "sys.exit(1)\n"), env=ENV, timeout=10)
    assert res.reason == "auth_required" and "amr_secret_value" not in repr(res)


def test_exit_zero_with_error_result_is_failed(tmp_path):
    res = executors.spawn(emit(tmp_path, "synthetic_claude_usage_limit.json"), env=ENV, timeout=10)
    assert res.state == "failed" and res.reason == "usage_limit"


def test_exit_zero_with_codex_turn_failed_is_failed(tmp_path):
    res = executors.spawn(emit(tmp_path, "codex_exec_unsupported_model.jsonl"), env=ENV, timeout=10)
    assert res.state == "failed" and res.reason == "model_unavailable"


@pytest.mark.parametrize("code, reason", [(0, "client_error"), (3, "exit_3")])
def test_a_failed_run_still_names_its_tokens(tmp_path, code, reason):
    res = executors.spawn(emit(tmp_path, "synthetic_claude_max_turns.json", code=code), env=ENV, timeout=10)
    assert res.state == "failed" and res.reason == reason and res.stdout == ""
    assert (res.usage.input, res.usage.cache_write, res.usage.cache_read, res.usage.output) == (2, 2536, 649, 4)


def _alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    try:                                   # a zombie is dead for our purpose
        return Path(f"/proc/{pid}/stat").read_text().split(")")[1].split()[0] != "Z"
    except OSError:
        return True


def _grandchild(tmp_path, then):
    pidfile = tmp_path / "child.pid"
    body = (f"c = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
            f"pathlib.Path({str(pidfile)!r}).write_text(str(c.pid))\n{then}")
    return fake(tmp_path, body), pidfile


def _wait_dead(pid, seconds=5):
    end = time.monotonic() + seconds
    while time.monotonic() < end and _alive(pid):
        time.sleep(0.05)
    return not _alive(pid)


@pytest.mark.serial(reason="measures time")
@pytest.mark.skipif(os.name == "nt", reason="POSIX process groups")
def test_timeout_kills_the_whole_process_tree(tmp_path):
    argv, pidfile = _grandchild(tmp_path, "time.sleep(60)\n")
    started = time.monotonic()
    res = executors.spawn(argv, env=ENV, timeout=1)
    assert res.state == "failed" and res.reason == "timeout" and time.monotonic() - started < 10
    assert _wait_dead(int(pidfile.read_text()))


@pytest.mark.skipif(os.name == "nt", reason="POSIX process groups")
def test_children_left_behind_by_a_finished_client_are_reaped(tmp_path):
    argv, pidfile = _grandchild(tmp_path, "print('ok')\n")
    res = executors.spawn(argv, env=ENV, timeout=10)
    assert res.state == "done"
    assert _wait_dead(int(pidfile.read_text()))


@pytest.mark.serial(reason="measures time")
@pytest.mark.skipif(os.name == "nt", reason="POSIX process groups")
def test_cancel_stops_the_run_and_its_children(tmp_path):
    argv, pidfile = _grandchild(tmp_path, "time.sleep(60)\n")
    cancel = threading.Event()
    threading.Timer(0.8, cancel.set).start()
    started = time.monotonic()
    res = executors.spawn(argv, env=ENV, timeout=60, cancel=cancel)
    assert res.state == "failed" and res.reason == "cancelled" and time.monotonic() - started < 10
    assert _wait_dead(int(pidfile.read_text()))


@pytest.mark.skipif(os.name == "nt", reason="POSIX signals")
def test_client_killed_by_a_signal_is_failed(tmp_path):
    res = executors.spawn(fake(tmp_path, "import signal; os.kill(os.getpid(), signal.SIGTERM)\n"), env=ENV,
                          timeout=10)
    assert res.state == "failed" and res.reason == "killed"


def test_windows_tree_kill_uses_taskkill(monkeypatch):
    calls = []
    monkeypatch.setattr(executors, "_WINDOWS", True)
    monkeypatch.setattr(executors.subprocess, "run", lambda argv, **kw: calls.append(argv))

    class Proc:
        pid = 4242

        def kill(self):
            calls.append("kill")

    executors._kill_tree(Proc())
    assert calls[0] == ["taskkill", "/T", "/F", "/PID", "4242"] and calls[1] == "kill"


# ---------- sanitizing ----------

@pytest.mark.parametrize("secret", [
    "amr_AbCdEf0123456789_-xyz", "Bearer abc.def-ghi", "sk-ant-oat01-AAAABBBBCCCC", "sk-proj-AAAABBBBCCCCDDDD",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl",
])
def test_sanitize_redacts_credentials(secret):
    assert secret not in executors.sanitize(f"error near {secret} here")


def test_sanitize_drops_private_text_including_unclosed():
    out = executors.sanitize("a <private>diary</private> b <private>rest of the note")
    assert "diary" not in out and "rest of the note" not in out and out.startswith("a ")


def test_sanitize_bounds_length():
    assert len(executors.sanitize("x" * 10_000)) <= executors.DETAIL_LIMIT


# ---------- командная строка на Windows и конец текста неудачи ----------

NPM_SHIM = """@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\\node.exe" (
  SET "_prog=%dp0%\\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\{target}" %*
"""


def _file(path, text="", executable=True):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    if executable:
        path.chmod(0o755)
    return path


def test_claude_turn_argv_has_no_empty_or_inline_json_arguments(tmp_path):
    mcp = executors.empty_mcp_config(tmp_path)
    argv = executors.claude_turn_argv("claude", model="opus", mcp_config=mcp)
    assert "" not in argv and not any(a.startswith("{") for a in argv)
    assert "--setting-sources=" in argv and "--tools=" in argv
    assert argv[argv.index("--mcp-config") + 1] == str(mcp)
    assert json.loads(mcp.read_text(encoding="utf-8")) == {"mcpServers": {}}


def test_an_npm_shim_runs_node_with_its_script_not_cmd(tmp_path):
    shim = _file(tmp_path / "claude.cmd", NPM_SHIM.format(target="node_modules\\@anthropic-ai\\claude-code\\cli.js"))
    node = _file(tmp_path / "node.exe")
    script = _file(tmp_path / "node_modules" / "@anthropic-ai" / "claude-code" / "cli.js", executable=False)
    argv = executors.command_line([str(shim), "-p", "--setting-sources=", "line one\nline two"], windows=True)
    assert argv == [str(node), str(script), "-p", "--setting-sources=", "line one\nline two"]


def test_an_npm_shim_of_a_native_program_runs_that_exe(tmp_path):
    shim = _file(tmp_path / "claude.cmd", NPM_SHIM.format(target="node_modules\\claude\\bin\\claude.exe"))
    exe = _file(tmp_path / "node_modules" / "claude" / "bin" / "claude.exe")
    assert executors.command_line([str(shim), "-p"], windows=True) == [str(exe), "-p"]


def test_an_extensionless_sh_shim_is_replaced_by_its_cmd_sibling(tmp_path):
    sh = _file(tmp_path / "claude", "#!/bin/sh\n")
    _file(tmp_path / "claude.cmd", NPM_SHIM.format(target="node_modules\\claude\\bin\\claude.exe"))
    exe = _file(tmp_path / "node_modules" / "claude" / "bin" / "claude.exe")
    assert executors.command_line([str(sh), "-p"], windows=True) == [str(exe), "-p"]


def test_a_cmd_that_cannot_be_unwrapped_refuses_arguments_cmd_would_change(tmp_path):
    shim = _file(tmp_path / "claude.cmd", "@python \"%~dp0echo.py\" %*\n")
    safe = [str(shim), "-p", "--setting-sources=", "--mcp-config", str(tmp_path / "m.json"), 'a="b"']
    assert executors.command_line(safe, windows=True) == safe
    for bad in ("two\nlines", "50%", "a&b", "a|b", "a>b", "a^b"):
        with pytest.raises(executors.UnsafeShim):
            executors.command_line([str(shim), bad], windows=True)


def test_the_program_is_found_on_the_path_of_the_child_environment(tmp_path):
    tool = _file(tmp_path / "bin" / "fake-client", "#!/bin/sh\n")
    assert executors.command_line(["fake-client", "x"], {"Path": str(tmp_path / "bin")}, windows=False) == [
        str(tool), "x"]


def test_tail_prefers_the_json_error_redacts_and_is_bounded():
    out = json.dumps({"type": "result", "is_error": True, "result": "Invalid API key · Please run /login"})
    assert executors.tail(out, "ignored stderr") == "Invalid API key · Please run /login"
    assert executors.tail("", "\x1b[31merror:\x1b[0m key sk-ant-api03-abcdefghijkl refused\n") == (
        "error: key [redacted] refused")
    assert executors.tail("not json at all", "") == "not json at all"
    long = executors.tail("", "x" * 1000 + " the end")
    assert len(long) == executors.TAIL_LIMIT and long.endswith("the end") and long.startswith("…")
    # ответ удачного хода — никогда не tail
    ok = json.dumps({"type": "result", "is_error": False, "result": "secret reply"})
    assert executors.tail(ok, "") == ""


@pytest.mark.skipif(os.name == "nt", reason="POSIX fake executables")
def test_a_failed_client_carries_its_exit_code_and_tail(tmp_path):
    fake = _file(tmp_path / "fake", f"#!{sys.executable}\nimport sys\nsys.stderr.write('boom: Bearer abc.def\\n')\n"
                                    "sys.exit(7)\n")
    res = executors.spawn([str(fake)], env={"PATH": str(tmp_path)}, timeout=10)
    assert (res.state, res.reason, res.exit_code) == ("failed", "exit_7", 7)
    assert res.tail == "boom: [redacted]" and "boom" not in repr(res)
