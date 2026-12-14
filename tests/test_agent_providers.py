"""Agent providers (plan 2026-12-08-amemo-keeper-agents, Task 5): which CLIs are installed, sign-in state, model
lists from the client or the provider, effort levels, and the exact ID saved for a Claude alias. Fake CLIs only; no
real client starts."""
import json
import os
import sys

import pytest

from amemo.agents import accounts, providers

pytestmark = pytest.mark.skipif(os.name == "nt", reason="POSIX fake executables")


def tool(bin_, name, body):
    """A fake CLI: `args` are its arguments; it may print and sys.exit like the real one."""
    exe = bin_ / name
    exe.write_text(f"#!{sys.executable}\nimport json, sys\nargs = sys.argv[1:]\n" + body, encoding="utf-8")
    exe.chmod(0o755)


@pytest.fixture(autouse=True)
def fresh():
    providers.reset()


def env_for(tmp_path, **extra):
    return {"PATH": str(tmp_path), "HOME": str(tmp_path), **extra}


def listed(tmp_path, **extra):
    return {p["id"]: p for p in providers.listing(env_for(tmp_path, **extra))["providers"]}


# Ответ Claude Code 2.1.330 на initialize (сокращён): строки псевдонимов и точных моделей, уровни усилия.
INIT_MODELS = [
    {"value": "default", "resolvedModel": "claude-opus-5-5", "displayName": "Default (recommended)",
     "supportsEffort": True, "supportedEffortLevels": ["low", "medium", "high", "xhigh", "max"]},
    {"value": "opus", "resolvedModel": "claude-opus-5-5", "displayName": "Opus 5.5",
     "supportsEffort": True, "supportedEffortLevels": ["low", "medium", "high", "xhigh", "max"]},
    {"value": "fable", "resolvedModel": "claude-fable-5-2", "displayName": "Fable 5.2",
     "supportsEffort": True, "supportedEffortLevels": ["low", "medium", "high", "xhigh", "max"]},
    {"value": "opus[1m]", "resolvedModel": "claude-opus-5-5[1m]", "displayName": "Opus 5.5 (1M context)"},
    {"value": "claude-opus-4-6", "resolvedModel": "claude-opus-4-6", "displayName": "Opus 4.6",
     "supportsEffort": True, "supportedEffortLevels": ["low", "medium", "high", "max"]},
    {"value": "claude-haiku-4-5-20251001", "resolvedModel": "claude-haiku-4-5-20251001", "displayName": "Haiku 4.5"},
]


def claude_init(tmp_path, models=INIT_MODELS, other=""):
    """Claude Code, который на initialize в stdin отвечает списком моделей и выходит без хода модели."""
    tool(tmp_path, "claude",
         "if '--input-format' in args:\n"
         "    assert args[args.index('--input-format') + 1] == 'stream-json' and '--setting-sources=' in args\n"
         "    assert '--tools=' in args and '--model' not in args\n"
         "    request = json.loads(sys.stdin.readline())\n"
         "    assert request['request'] == {'subtype': 'initialize'}\n"
         "    print(json.dumps({'type': 'control_response', 'response': {'subtype': 'success', "
         f"'request_id': request['request_id'], 'response': {{'models': {models!r}}}}}}}))\n"
         "    sys.exit(0)\n" + other)


def test_nothing_installed_lists_one_provider_per_company_as_missing(tmp_path):
    out = providers.listing(env_for(tmp_path))["providers"]
    assert [p["id"] for p in out] == ["claude", "openai", "opencode"]
    assert [p["name"] for p in out] == ["Claude", "OpenAI", "OpenCode"]
    assert all(not p["installed"] and p["account"] == {"state": "missing", "label": None} for p in out)


def test_claude_account_comes_from_auth_status(tmp_path):
    tool(tmp_path, "claude", "assert args == ['--setting-sources=', 'auth', 'status']\n"
                             "print(json.dumps({'loggedIn': True, 'authMethod': 'claude.ai', "
                             "'email': 'ann@example.com'}))\n")
    claude = listed(tmp_path)["claude"]
    assert claude["installed"] and claude["client"] == "claude-code"
    assert claude["account"] == {"state": "signed_in", "label": "ann@example.com", "plan": None}


def test_claude_signed_out_and_api_key_states(tmp_path):
    tool(tmp_path, "claude", "print(json.dumps({'loggedIn': False, 'authMethod': 'none'}))\nsys.exit(1)\n")
    assert listed(tmp_path)["claude"]["account"] == {"state": "signed_out", "label": None}
    providers.reset()
    tool(tmp_path, "claude", "print(json.dumps({'loggedIn': True, 'authMethod': 'api_key'}))\n")
    assert listed(tmp_path)["claude"]["account"] == {"state": "api_key", "label": None}


def test_claude_lists_its_own_models_with_versions_aliases_and_effort_without_a_turn(tmp_path):
    claude_init(tmp_path)
    out = providers.models("claude", env_for(tmp_path, ANTHROPIC_API_KEY="ambient"))
    assert (out["source"], out["stale"], out["client"]) == ("cli", False, "claude-code")
    by = {m["id"]: m for m in out["models"]}
    assert list(by) == ["claude-opus-5-5", "claude-fable-5-2", "claude-opus-4-6", "claude-haiku-4-5-20251001"]
    assert by["claude-opus-5-5"]["label"] == "Opus 5.5" and by["claude-opus-5-5"]["aliases"] == ["default", "opus"]
    assert by["claude-fable-5-2"]["aliases"] == ["fable"]
    assert by["claude-opus-5-5"]["efforts"] == ["low", "medium", "high", "xhigh", "max"]
    assert by["claude-opus-4-6"]["efforts"] == ["low", "medium", "high", "max"]
    assert by["claude-haiku-4-5-20251001"]["efforts"] == []            # no effort setting: no control
    assert all(m["default_effort"] is None and m["exact"] for m in out["models"])
    assert providers.efforts("claude-code", "claude-opus-4-6") == ["low", "medium", "high", "max"]


def test_claude_without_a_list_falls_back_to_the_dated_file_and_says_so(tmp_path):
    tool(tmp_path, "claude", "sys.exit(3)\n")
    out = providers.models("claude", env_for(tmp_path))
    data = json.loads(providers.FALLBACK.read_text(encoding="utf-8"))
    assert out["source"] == "fallback" and out["stale"] and out["checked"] == data["checked"]
    assert data["source"].startswith("https://code.claude.com/docs/")
    assert [m["id"] for m in out["models"]] == [m["id"] for m in data["claude"]]
    assert {"fable", "opus", "sonnet", "haiku"} <= {a for m in out["models"] for a in m["aliases"]}


def test_claude_models_come_from_the_api_with_an_account_key_when_the_client_gives_none(tmp_path, monkeypatch):
    tool(tmp_path, "claude", "sys.exit(3)\n")
    seen = {}

    def fake(url, headers):
        seen.update(url=url, headers=headers)
        return {"data": [{"id": "claude-opus-5-5", "display_name": "Claude Opus 5.5"},
                         {"id": "claude-haiku-5-5", "display_name": "Claude Haiku 5.5"}], "has_more": False}
    monkeypatch.setattr(providers, "_http_json", fake)
    # an ANTHROPIC_API_KEY of the service is not the owner's account: no API call
    assert providers.models("claude", env_for(tmp_path, ANTHROPIC_API_KEY="ambient"))["source"] == "fallback"
    providers.reset()
    out = providers.models("claude", env_for(tmp_path, **{accounts.CLAUDE_KEY: "k"}))
    assert out["source"] == "api" and not out["stale"]
    assert out["models"][0] == {"id": "claude-opus-5-5", "label": "Claude Opus 5.5", "exact": True, "aliases": [],
                                "efforts": [], "default_effort": None}
    assert seen["url"].startswith("https://api.anthropic.com/v1/models") and seen["headers"]["x-api-key"] == "k"


CODEX = ("if args == ['login', 'status']:\n"
         "    print('Logged in using ChatGPT', file=sys.stderr)\n"
         "    sys.exit(0)\n"
         "assert args == ['debug', 'models']\n"
         "print(json.dumps({'models': [\n"
         "    {'slug': 'gpt-6.2-sol', 'display_name': 'GPT-6.2-Sol', 'visibility': 'list',\n"
         "     'default_reasoning_level': 'low', 'supported_reasoning_levels': [\n"
         "         {'effort': 'low'}, {'effort': 'medium'}, {'effort': 'high'}, {'effort': 'ultra'}]},\n"
         "    {'slug': 'gpt-5.5-old', 'display_name': 'Old', 'visibility': 'hide'},\n"
         "    {'slug': 'codex-auto', 'display_name': 'Auto', 'visibility': 'list'}]}))\n")


def test_openai_signed_in_to_codex_lists_the_accounts_models_with_effort_levels(tmp_path):
    tool(tmp_path, "codex", CODEX)
    openai = listed(tmp_path)["openai"]
    assert openai["account"] == {"state": "signed_in", "label": None} and openai["client"] == "codex"
    assert providers.models("openai", env_for(tmp_path)) == {
        "provider": "openai", "client": "codex", "source": "cli", "stale": False, "checked": None,
        "models": [{"id": "gpt-6.2-sol", "label": "GPT-6.2-Sol", "exact": True, "aliases": [],
                    "efforts": ["low", "medium", "high", "ultra"], "default_effort": "low"}]}


def test_openai_with_a_key_account_lists_the_api_models_with_codex_effort_levels(tmp_path, monkeypatch):
    tool(tmp_path, "codex", CODEX)
    ids = ("gpt-6.2-sol", "gpt-5.4-2026-03-05", "gpt-4o-realtime-preview-2025-06-03", "text-embedding-3-large",
           "dall-e-3")
    seen = {}

    def fake(url, headers):
        seen.update(headers)
        return {"data": [{"id": i} for i in ids]}
    monkeypatch.setattr(providers, "_http_json", fake)
    env = env_for(tmp_path, OPENAI_API_KEY="sk-proj-chosen", **{accounts.OPENAI_ACCOUNT: "1"})
    out = providers.models("openai", env)
    assert (out["client"], out["source"]) == ("codex-api", "api") and seen["Authorization"] == "Bearer sk-proj-chosen"
    assert [m["id"] for m in out["models"]] == ["gpt-5.4-2026-03-05", "gpt-6.2-sol"]
    assert out["models"][1]["efforts"] == ["low", "medium", "high", "ultra"] and out["models"][0]["efforts"] == []
    # без аккаунта с ключом — список входа Codex: ключ службы не делает OpenAI ключевым аккаунтом
    assert providers.models("openai", env_for(tmp_path, OPENAI_API_KEY="service"))["client"] == "codex"


def test_a_failing_model_list_is_an_error_not_an_empty_list(tmp_path):
    tool(tmp_path, "codex", "sys.exit(2)\n")
    with pytest.raises(providers.ProviderError) as e:
        providers.models("openai", env_for(tmp_path))
    assert (e.value.status, e.value.code) == (503, "models_unavailable")


def test_opencode_keeps_exact_provider_model_lines(tmp_path):
    tool(tmp_path, "opencode", "assert args == ['models']\n"
                               "print('anthropic/claude-opus-5-5\\nopenai/gpt-5.4\\nopenai/gpt-latest\\n"
                               "not a model')\n")
    out = providers.models("opencode", env_for(tmp_path))
    assert [m["id"] for m in out["models"]] == ["anthropic/claude-opus-5-5", "openai/gpt-5.4"]
    assert listed(tmp_path)["opencode"]["account"]["state"] == "signed_in"


def test_model_lists_are_cached_until_refresh(tmp_path):
    counter = tmp_path / "calls"
    tool(tmp_path, "opencode", f"open({str(counter)!r}, 'a').write('x')\nprint('openai/gpt-5.4')\n")
    providers.models("opencode", env_for(tmp_path))
    providers.models("opencode", env_for(tmp_path))
    assert counter.read_text() == "x"
    providers.models("opencode", env_for(tmp_path), refresh=True)
    assert counter.read_text() == "xx"


def test_unknown_or_unlisted_provider_is_not_found(tmp_path):
    for name in ("nope", "antigravity"):
        with pytest.raises(providers.ProviderError) as e:
            providers.models(name, env_for(tmp_path))
        assert (e.value.status, e.value.code) == (404, "not_found")


def test_antigravity_is_listed_only_with_a_supported_isolating_cli(tmp_path, monkeypatch):
    tool(tmp_path, "agy", "print('Usage: agy --print --model --output-format --mcp-config --allowed-tools')\n")
    assert "antigravity" not in listed(tmp_path)          # amemo has no executor for agy yet
    monkeypatch.setattr(providers.executors, "SUPPORTED", (*providers.executors.SUPPORTED, "antigravity"))
    providers.reset()
    assert listed(tmp_path)["antigravity"]["name"] == "Antigravity"
    tool(tmp_path, "agy", "print('Usage: agy -p --model --output-format --sandbox')\n")   # today's agy
    providers.reset()
    assert "antigravity" not in listed(tmp_path)


def test_a_claude_alias_resolves_from_the_clients_list_without_a_model_turn(tmp_path):
    claude_init(tmp_path, other="raise SystemExit('a model turn ran')\n")
    assert providers.exact("claude-code", "fable", env_for(tmp_path)) == "claude-fable-5-2"
    assert providers.exact("claude-code", "default", env_for(tmp_path)) == "claude-opus-5-5"


def test_a_claude_alias_is_saved_as_the_exact_model_one_minimal_run_reports(tmp_path):
    """Только клиент, который не отдаёт список (старый claude), проверяется ходом; уровень усилия идёт в ход."""
    tool(tmp_path, "claude", "if '--input-format' in args:\n    sys.exit(2)\n"
                             "assert args[args.index('--model') + 1] == 'opus'\n"
                             "assert args[args.index('--effort') + 1] == 'high'\n"
                             "assert '--tools=' in args and '--setting-sources=' in args and '' not in args\n"
                             "assert json.load(open(args[args.index('--mcp-config') + 1])) == {'mcpServers': {}}\n"
                             "assert '-p' in args and sys.stdin.read()\n"
                             "print(json.dumps({'type': 'result', 'subtype': 'success', 'is_error': False,\n"
                             "    'modelUsage': {'claude-opus-5-5': {'canonicalModel': 'claude-opus-5-5'}}}))\n")
    assert providers.exact("claude-code", "opus", env_for(tmp_path), "high") == "claude-opus-5-5"
    assert providers.exact("claude-code", "claude-sonnet-5-5", env_for(tmp_path)) == "claude-sonnet-5-5"
    assert providers.exact("codex", "gpt-5.6-luna", env_for(tmp_path)) == "gpt-5.6-luna"


def test_an_alias_that_names_two_models_is_refused(tmp_path):
    tool(tmp_path, "claude", "sys.stdin.read()\n"
                             "print(json.dumps({'type': 'result', 'subtype': 'success', 'is_error': False,\n"
                             "    'modelUsage': {'claude-opus-5-5': {'canonicalModel': 'claude-opus-5-5'},\n"
                             "                   'claude-opus-5-6': {'canonicalModel': 'claude-opus-5-6'}}}))\n")
    with pytest.raises(providers.ProviderError) as e:
        providers.exact("claude-code", "opus", env_for(tmp_path))
    assert (e.value.status, e.value.code) == (503, "model_unresolved")


# ---------- почему выбранная модель не запустилась (класс на причину) и правдивая строка входа ----------

def failing_claude(tmp_path, body):
    """Claude Code, у которого ход без окна (-p) выполняет body; `auth status` говорит: вход не выполнен."""
    tool(tmp_path, "claude", "if '-p' not in args:\n"
                             "    print(json.dumps({'loggedIn': False, 'authMethod': 'none'})); sys.exit(1)\n"
                             "sys.stdin.read()\n" + body)


def check_fails(tmp_path, **extra):
    with pytest.raises(providers.ProviderError) as e:
        providers.exact("claude-code", "opus", env_for(tmp_path, **extra))
    return e.value


def result_error(text):
    return ("print(json.dumps({'type': 'result', 'subtype': 'success', 'is_error': True, "
            f"'result': {text!r}}}))\nsys.exit(1)\n")


def test_a_missing_client_says_where_to_install_it(tmp_path):
    e = check_fails(tmp_path)
    assert (e.status, e.code) == (503, "agent_missing")
    assert "computer where amemo runs" in str(e) and "PATH" in str(e)
    assert e.extra["client_output"] and "claude" in e.extra["client_output"]


def test_a_signed_out_client_says_to_sign_in_on_this_computer(tmp_path):
    failing_claude(tmp_path, result_error("Not logged in · Please run /login"))
    e = check_fails(tmp_path)
    assert e.code == "agent_signed_out" and "not inside WSL" in str(e)
    assert e.extra == {"client_output": "Not logged in · Please run /login", "exit_code": 1}
    assert "Not logged in · Please run /login" in str(e)


def test_a_key_only_in_claude_settings_is_named_as_not_passed_on(tmp_path):
    tool(tmp_path, "claude", "if '-p' in args or '--setting-sources=' in args:\n"
                             "    sys.stdin.read() if '-p' in args else None\n"
                             "    print(json.dumps({'type': 'result', 'is_error': True, "
                             "'result': 'Invalid API key · Please run /login'})); sys.exit(1)\n"
                             "print(json.dumps({'loggedIn': True, 'authMethod': 'api_key', "
                             "'apiKeySource': 'ANTHROPIC_API_KEY'}))\n")
    e = check_fails(tmp_path)
    assert e.code == "agent_key_ignored" and e.extra["note"] == "settings_key"
    assert "its own settings" in str(e)


def test_an_api_key_of_the_service_is_named_as_not_passed_on(tmp_path):
    failing_claude(tmp_path, result_error("Invalid API key · Please run /login"))
    e = check_fails(tmp_path, ANTHROPIC_API_KEY="sk-ant-api03-servicekey0000")
    assert e.code == "agent_key_ignored" and e.extra["note"] == "env_key"
    assert "ANTHROPIC_API_KEY of the amemo service" in str(e)
    assert "servicekey" not in str(e) and "servicekey" not in repr(e.extra)


def test_a_refused_account_key_is_its_own_class(tmp_path):
    failing_claude(tmp_path, "import os\nassert os.environ['ANTHROPIC_API_KEY'] == 'sk-ant-api03-chosen00000'\n"
                   + result_error("Invalid API key · Please run /login"))
    e = check_fails(tmp_path, **{accounts.CLAUDE_KEY: "sk-ant-api03-chosen00000"})
    assert e.code == "agent_key_refused" and "chosen00000" not in str(e)


def test_a_model_the_account_cannot_use_is_its_own_class(tmp_path):
    failing_claude(tmp_path, result_error("There's an issue with the selected model (opus). It may not exist or you "
                                          "may not have access to it."))
    assert check_fails(tmp_path).code == "agent_model_unavailable"


def test_a_usage_limit_is_its_own_class(tmp_path):
    failing_claude(tmp_path, result_error("Claude AI usage limit reached|1765000000"))
    assert check_fails(tmp_path).code == "agent_limit"


def test_a_client_that_does_not_finish_in_time_is_a_timeout(tmp_path, monkeypatch):
    monkeypatch.setattr(providers, "CHECK_TIMEOUT", 1)
    failing_claude(tmp_path, "import time\ntime.sleep(30)\n")
    e = check_fails(tmp_path)
    assert e.code == "agent_timeout" and "1 seconds" in str(e)


def test_output_that_is_not_the_expected_json_is_its_own_class(tmp_path):
    failing_claude(tmp_path, "print('Welcome to Claude Code! Choose a theme')\n")
    e = check_fails(tmp_path)
    assert e.code == "agent_bad_output" and e.extra["client_output"] == "Welcome to Claude Code! Choose a theme"


def test_any_other_failure_names_the_exit_code_and_what_the_client_said(tmp_path, caplog):
    failing_claude(tmp_path, "sys.stderr.write('panic: Bearer abc.def at C:/x\\n')\nsys.exit(9)\n")
    with caplog.at_level("WARNING", logger="amemo.agents"):
        e = check_fails(tmp_path, AMEMO_DSN="postgresql://u:secretpw@h/db")
    assert e.code == "agent_failed" and e.extra["exit_code"] == 9 and "exit code 9" in str(e)
    assert e.extra["client_output"] == "panic: [redacted] at C:/x"
    logged = caplog.text
    assert "agent_failed" in logged and "exit_9" in logged and "panic: [redacted]" in logged
    assert "secretpw" not in logged and "secretpw" not in str(e)


def test_claude_signed_in_only_through_its_settings_is_shown_signed_out_with_the_reason(tmp_path):
    tool(tmp_path, "claude", "if '--setting-sources=' in args:\n"
                             "    print(json.dumps({'loggedIn': False, 'authMethod': 'none'})); sys.exit(1)\n"
                             "print(json.dumps({'loggedIn': True, 'authMethod': 'api_key_helper', "
                             "'apiKeySource': 'apiKeyHelper'}))\n")
    assert listed(tmp_path)["claude"]["account"] == {"state": "signed_out", "label": None, "note": "settings_key"}


def test_claude_signed_out_with_a_service_key_says_the_key_is_not_passed_on(tmp_path):
    tool(tmp_path, "claude", "import os\nassert 'ANTHROPIC_API_KEY' not in os.environ\n"
                             "print(json.dumps({'loggedIn': False, 'authMethod': 'none'})); sys.exit(1)\n")
    account = listed(tmp_path, ANTHROPIC_API_KEY="sk-ant-api03-ambient0000")["claude"]["account"]
    assert account == {"state": "signed_out", "label": None, "note": "env_key"}


def test_claude_signed_in_for_the_headless_turn_is_not_flagged(tmp_path):
    tool(tmp_path, "claude", "assert '--setting-sources=' in args\n"
                             "print(json.dumps({'loggedIn': True, 'authMethod': 'claude.ai', 'email': 'a@b.c'}))\n")
    account = listed(tmp_path, ANTHROPIC_API_KEY="sk-ant-api03-ambient0000")["claude"]["account"]
    assert account == {"state": "signed_in", "label": "a@b.c", "plan": None}
