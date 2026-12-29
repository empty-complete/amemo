"""Расход лимитов провайдеров (amemo.agents.usage): Claude Code — отчёт /usage в stream-json, Codex — app-server
account/rateLimits/read; у остальных провайдеров и у учётных записей с ключом API поддерживаемого пути нет, и цифры
нет. Только поддельные клиенты; настоящий не запускается."""
import json
import os
import sys

import pytest

from amemo.agents import providers, usage

pytestmark = pytest.mark.skipif(os.name == "nt", reason="POSIX fake executables")

V1 = "/api/v1"
SAME = {"Sec-Fetch-Site": "same-origin"}

# форма — с настоящего вывода `claude -p /usage --output-format stream-json --verbose` (2.1.330), значения выдуманы
CLAUDE_REPORT = {
    "type": "assistant", "message": {"model": "<synthetic>", "content": [{"type": "text", "text": "..."}]},
    "usage_report": {"session": {"total_cost_usd": 0}, "rate_limits": {"limits": [
        {"kind": "session", "group": "session", "percent": 13, "resets_at": "2026-12-14T20:10:00+00:00",
         "scope": None, "severity": "normal", "is_active": False},
        {"kind": "weekly_all", "group": "weekly", "percent": 34, "resets_at": "2026-12-20T17:00:00+00:00",
         "scope": None, "severity": "normal", "is_active": False},
        {"kind": "weekly_scoped", "group": "weekly", "percent": 36, "resets_at": "2026-12-20T17:00:00+00:00",
         "scope": {"model": {"display_name": "Fable"}, "surface": None}, "severity": "normal", "is_active": True},
    ], "extra_usage": {"is_enabled": False}}},
}
# форма — GetAccountRateLimitsResponse из `codex app-server generate-json-schema` (0.174.0)
CODEX_RESULT = {"rateLimits": {"limitId": "codex", "primary": {"usedPercent": 44, "windowDurationMins": 10080,
                                                               "resetsAt": 1797659494},
                               "secondary": None, "planType": "plus"}}


def tool(bin_, name, body):
    exe = bin_ / name
    exe.write_text(f"#!{sys.executable}\nimport json, sys\nargs = sys.argv[1:]\n" + body, encoding="utf-8")
    exe.chmod(0o755)


def logged(calls):
    return f"open({str(calls)!r}, 'a').write(' '.join(args) + '\\n')\n" if calls else ""


def claude_cli(tmp_path, report=CLAUDE_REPORT, calls=None):
    tool(tmp_path, "claude", logged(calls) +
         "if args[:3] == ['--setting-sources=', 'auth', 'status']:\n"
         "    print(json.dumps({'loggedIn': True, 'authMethod': 'claude.ai', 'email': 'ann@example.com'}))\n"
         "    sys.exit(0)\n"
         "assert args[:2] == ['-p', '/usage'] and 'stream-json' in args, args\n"
         "print(json.dumps({'type': 'system', 'subtype': 'init'}))\n"
         f"print({json.dumps(report)!r})\n"
         "print(json.dumps({'type': 'result', 'num_turns': 0, 'total_cost_usd': 0}))\n")


def codex_cli(tmp_path, result=CODEX_RESULT, answer=True, silent=None, gate=None, calls=None):
    # отвечает, только пока ввод открыт: на конце ввода настоящий app-server выходит, не ответив; silent — вызов,
    # который молчит, пока нет файла gate
    def hold(call):
        return f"while not os.path.exists({str(gate)!r}): time.sleep(0.02)\n" if call == silent else "pass\n"
    reply = (f"{{'id': m['id'], 'result': json.loads({json.dumps(result)!r})}}" if answer
             else "{'id': m['id'], 'error': {'code': -32600, 'message': 'no'}}")
    tool(tmp_path, "codex", "import os, time\n" + logged(calls) +
         f"if args == ['login', 'status']:\n    {hold('login')}"
         "    print('Logged in using ChatGPT')\n    sys.exit(0)\n"
         "assert args == ['app-server'], args\n"
         "for line in sys.stdin:\n"
         "    m = json.loads(line)\n"
         "    if m.get('method') == 'initialize':\n"
         "        assert m['params']['clientInfo']['name'] == 'amemo'\n"
         "        print(json.dumps({'id': 0, 'result': {}}), flush=True)\n"
         "        print(json.dumps({'method': 'remoteControl/status/changed', 'params': {}}), flush=True)\n"
         f"    elif m.get('method') == 'account/rateLimits/read':\n        {hold('app-server')}"
         f"        print(json.dumps({reply}), flush=True)\n")


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    providers.reset()
    usage.reset()
    monkeypatch.setattr(usage, "WAIT", 60)          # медленная машина CI: ответа ждём, сколько нужно
    yield
    usage.reset()                                   # и дальше никто не следит за лимитом


def env_for(tmp_path, **extra):
    return {"PATH": str(tmp_path), "HOME": str(tmp_path), **extra}


def by_id(out):
    return {p["provider"]: p for p in out["providers"]}


def expire():
    for key, (_, value) in list(usage._cache.items()):
        usage._cache[key] = (0.0, value)


def test_claude_windows_come_from_the_usage_report_of_the_slash_command(tmp_path):
    claude_cli(tmp_path)
    claude = by_id(usage.summary(env_for(tmp_path)))["claude"]
    assert claude["state"] == "ok" and claude["read_at"]
    assert claude["windows"] == [
        {"kind": "session", "percent": 13, "resets_at": "2026-12-14T20:10:00+00:00", "minutes": 300, "scope": None},
        {"kind": "week", "percent": 34, "resets_at": "2026-12-20T17:00:00+00:00", "minutes": 10080, "scope": None},
        {"kind": "model", "percent": 36, "resets_at": "2026-12-20T17:00:00+00:00", "minutes": None,
         "scope": "Fable"},
    ]


def test_codex_windows_come_from_the_app_server_rate_limits_read(tmp_path):
    codex_cli(tmp_path)
    openai = by_id(usage.summary(env_for(tmp_path)))["openai"]
    assert openai["state"] == "ok"
    assert openai["windows"] == [{"kind": "week", "percent": 44, "resets_at": "2026-12-19T05:51:34+00:00",
                                   "minutes": 10080, "scope": None}]


def test_a_short_codex_window_is_the_session_window():
    out = usage.codex_windows({"rateLimits": {"primary": {"usedPercent": 7.6, "windowDurationMins": 300,
                                                          "resetsAt": None},
                                              "secondary": {"usedPercent": 120, "windowDurationMins": 10080}}})
    assert [(w["kind"], w["percent"], w["resets_at"]) for w in out] == [("session", 8, None), ("week", 100, None)]


def test_reads_are_cached_and_refresh_reads_again(tmp_path):
    calls = tmp_path / "calls.txt"
    claude_cli(tmp_path, calls=calls)
    env = env_for(tmp_path)
    usage.summary(env)
    usage.summary(env)
    assert calls.read_text().count("/usage") == 1
    expire()
    usage.summary(env, refresh=True)
    assert calls.read_text().count("/usage") == 2


def test_a_client_without_a_report_is_unavailable_and_keeps_the_last_read(tmp_path):
    claude_cli(tmp_path)
    env = env_for(tmp_path)
    first = by_id(usage.summary(env))["claude"]
    claude_cli(tmp_path, report={"type": "assistant", "message": {}})
    expire()
    again = by_id(usage.summary(env, refresh=True))["claude"]
    assert again["state"] == "unavailable"
    assert again["windows"] == first["windows"] and again["read_at"] == first["read_at"]


def test_a_refused_codex_read_is_unavailable(tmp_path):
    codex_cli(tmp_path, answer=False)
    openai = by_id(usage.summary(env_for(tmp_path)))["openai"]
    assert openai == {"provider": "openai", "name": "OpenAI", "client": "codex", "state": "unavailable",
                       "windows": [], "read_at": None}


@pytest.mark.parametrize("silent", ["login", "app-server"])
def test_a_silent_client_holds_neither_the_answer_nor_the_other_figures(tmp_path, monkeypatch, silent):
    """Codex молчит на пробе входа или на чтении расхода: Claude с цифрами отдаётся сразу, у Codex — прошлые окна и
    reading, по «Обновить» тоже; сколько бы раз ни спросили, клиент запущен один раз, и его ответ не теряется."""
    claude_cli(tmp_path)
    codex_cli(tmp_path)
    env = env_for(tmp_path)
    first = by_id(usage.summary(env))["openai"]
    gate, calls = tmp_path / "gate", tmp_path / "calls.txt"
    codex_cli(tmp_path, silent=silent, gate=gate, calls=calls)
    for cache, key in ((providers._cache, ("account", "openai")), (usage._cache, ("openai", None))):
        cache[key] = (float("-inf"), cache[key][1])
    monkeypatch.setattr(usage, "WAIT", 0.5)
    out = by_id(usage.summary(env))
    assert out["claude"]["state"] == "ok" and out["claude"]["windows"]
    assert out["openai"] == {**first, "state": "reading"}
    assert by_id(usage.summary(env, refresh=True))["openai"]["state"] == "reading"
    gate.touch()
    monkeypatch.setattr(usage, "WAIT", 60)
    done = by_id(usage.summary(env))["openai"]
    assert done["state"] == "ok" and done["windows"] == first["windows"]
    assert calls.read_text().split("\n") == ["login status", "app-server", ""]


def test_a_sign_in_check_that_never_answers_does_not_say_signed_out(tmp_path, monkeypatch):
    """Codex молчит на пробе входа до конца срока: вход неизвестен, цифры — прошлые; через минуту проба идёт снова."""
    codex_cli(tmp_path)
    env, gate = env_for(tmp_path), tmp_path / "gate"
    first = by_id(usage.summary(env))["openai"]
    codex_cli(tmp_path, silent="login", gate=gate)
    providers.reset()
    with monkeypatch.context() as patch:
        patch.setattr(providers, "TIMEOUT", 0.5)
        assert by_id(usage.summary(env))["openai"] == {**first, "state": "unavailable"}
    assert providers.known_account("openai") == {"state": "unknown", "label": None}
    gate.touch()
    at, account = providers._cache[("account", "openai")]
    providers._cache[("account", "openai")] = (at - providers.UNKNOWN_TTL, account)
    assert by_id(usage.summary(env))["openai"] == first


def test_providers_without_a_supported_way_have_no_figure(tmp_path):
    """OpenAI с ключом API, OpenCode: поддерживаемого чтения лимита нет — unsupported, клиент не
    спрашивается."""
    tool(tmp_path, "opencode", "print('anthropic/claude-opus-5-5')\n")
    calls = tmp_path / "calls.txt"
    tool(tmp_path, "codex", logged(calls) +
         "if args == ['login', 'status']:\n    print('Logged in using an API key')\n")
    out = by_id(usage.summary(env_for(tmp_path, OPENAI_API_KEY="sk-test")))
    assert out["opencode"]["state"] == "unsupported" and out["opencode"]["windows"] == []
    assert out["openai"]["state"] == "unsupported"
    assert "app-server" not in calls.read_text()


def test_a_claude_api_key_account_has_no_figure(tmp_path):
    calls = tmp_path / "calls.txt"
    claude_cli(tmp_path, calls=calls)
    claude = by_id(usage.summary(env_for(tmp_path), keyed=frozenset({"claude"})))["claude"]
    assert claude["state"] == "unsupported" and claude["windows"] == []
    assert "/usage" not in calls.read_text()


def test_signed_out_and_missing_providers_are_left_out(tmp_path):
    tool(tmp_path, "claude", "print(json.dumps({'loggedIn': False}))\nsys.exit(1)\n")
    assert usage.summary(env_for(tmp_path)) == {"providers": []}


def test_http_usage_is_owner_only_reads_the_clients_and_keeps_what_they_said(serve, pg, tmp_path, monkeypatch):
    claude_cli(tmp_path)
    codex_cli(tmp_path)
    monkeypatch.setenv("PATH", str(tmp_path))
    monkeypatch.setenv("HOME", str(tmp_path))
    c = serve()
    assert c.get(V1 + "/chat/usage").status_code == 403
    assert c.get(V1 + "/session", headers=SAME).json()["owner"]
    # «Расходы» with the bar switched off reads it for itself: the passes of Catalyst do not follow it
    assert by_id(c.get(V1 + "/chat/usage?once=true").json())["claude"]["state"] == "ok" and not usage.wanted()
    r = c.get(V1 + "/chat/usage")
    assert r.status_code == 200, r.text
    out = by_id(r.json())
    assert [w["percent"] for w in out["claude"]["windows"]] == [13, 34, 36]
    assert [w["percent"] for w in out["openai"]["windows"]] == [44]
    assert usage.wanted()
    assert c.get(V1 + "/chat/usage?refresh=true").status_code == 200
    kept = pg.execute("SELECT DISTINCT provider, kind, scope, percent FROM limit_reading "
                      "ORDER BY provider, percent").fetchall()
    assert kept == [("claude", "session", None, 13), ("claude", "week", None, 34), ("claude", "model", "Fable", 36),
                    ("openai", "week", None, 44)]
    assert "ann" not in pg.execute("SELECT string_agg(limit_reading::text, ' ') FROM limit_reading").fetchone()[0]
    monkeypatch.setattr(providers, "key_refused", lambda *_: False)
    added = c.post(V1 + "/chat/providers/claude/accounts", json={"label": "Work", "key": "sk-ant-account-key-9876"},
                   headers=SAME)
    assert added.status_code == 200, added.text
    assert by_id(c.get(V1 + "/chat/usage").json())["claude"]["state"] == "unsupported"
