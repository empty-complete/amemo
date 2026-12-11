"""Agent providers (plan 2026-12-08-amemo-keeper-agents, Task 5): which CLIs are installed, sign-in state, model
lists from the provider, and the exact ID saved for a Claude alias. Fake CLIs only; no real client starts."""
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


def test_nothing_installed_lists_the_main_providers_as_missing(tmp_path):
    out = providers.listing(env_for(tmp_path))["providers"]
    assert [p["id"] for p in out] == ["claude", "chatgpt", "openai", "opencode"]
    assert [p["name"] for p in out] == ["Claude", "ChatGPT", "OpenAI API", "OpenCode"]
    assert all(not p["installed"] and p["account"] == {"state": "missing", "label": None} for p in out)


def test_claude_account_comes_from_auth_status(tmp_path):
    tool(tmp_path, "claude", "assert args == ['auth', 'status']\n"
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


def test_claude_models_are_aliases_without_an_api_key_and_no_prompt_is_sent(tmp_path):
    tool(tmp_path, "claude", "sys.exit(3)\n")
    out = providers.models("claude", env_for(tmp_path))
    assert out["source"] == "aliases" and [m["id"] for m in out["models"]] == ["opus", "sonnet", "haiku"]
    assert not any(m["exact"] for m in out["models"])


def test_claude_models_come_from_the_api_with_an_account_key(tmp_path, monkeypatch):
    tool(tmp_path, "claude", "sys.exit(3)\n")
    seen = {}

    def fake(url, headers):
        seen.update(url=url, headers=headers)
        return {"data": [{"id": "claude-opus-5-5", "display_name": "Claude Opus 5.5"},
                         {"id": "claude-haiku-5-5", "display_name": "Claude Haiku 5.5"}], "has_more": False}
    monkeypatch.setattr(providers, "_http_json", fake)
    # an ANTHROPIC_API_KEY of the service is not the owner's account: Claude Code stays on the subscription
    assert providers.models("claude", env_for(tmp_path, ANTHROPIC_API_KEY="ambient"))["source"] == "aliases"
    providers.reset()
    out = providers.models("claude", env_for(tmp_path, **{accounts.CLAUDE_KEY: "k"}))
    assert out["source"] == "api"
    assert out["models"][0] == {"id": "claude-opus-5-5", "label": "Claude Opus 5.5", "exact": True}
    assert seen["url"].startswith("https://api.anthropic.com/v1/models") and seen["headers"]["x-api-key"] == "k"


def test_chatgpt_lists_the_accounts_codex_models(tmp_path):
    tool(tmp_path, "codex", "if args == ['login', 'status']:\n"
                            "    print('Logged in using ChatGPT', file=sys.stderr)\n"
                            "    sys.exit(0)\n"
                            "assert args == ['debug', 'models']\n"
                            "print(json.dumps({'models': [\n"
                            "    {'slug': 'gpt-5.6-luna', 'display_name': 'GPT-5.6 Luna', 'visibility': 'list'},\n"
                            "    {'slug': 'gpt-5.5-old', 'display_name': 'Old', 'visibility': 'hide'},\n"
                            "    {'slug': 'codex-auto', 'display_name': 'Auto', 'visibility': 'list'}]}))\n")
    assert listed(tmp_path)["chatgpt"]["account"] == {"state": "signed_in", "label": None}
    assert providers.models("chatgpt", env_for(tmp_path)) == {
        "provider": "chatgpt", "source": "cli",
        "models": [{"id": "gpt-5.6-luna", "label": "GPT-5.6 Luna", "exact": True}]}


def test_a_failing_model_list_is_an_error_not_an_empty_list(tmp_path):
    tool(tmp_path, "codex", "sys.exit(2)\n")
    with pytest.raises(providers.ProviderError) as e:
        providers.models("chatgpt", env_for(tmp_path))
    assert (e.value.status, e.value.code) == (503, "models_unavailable")


def test_openai_api_needs_a_key_and_lists_text_models(tmp_path, monkeypatch):
    tool(tmp_path, "codex", "sys.exit(1)\n")
    with pytest.raises(providers.ProviderError) as e:
        providers.models("openai", env_for(tmp_path))
    assert (e.value.status, e.value.code) == (409, "auth_required")
    ids = ("gpt-5.4-2026-03-05", "gpt-4o-realtime-preview-2025-06-03", "text-embedding-3-large",
           "o4-mini-2025-04-16", "dall-e-3")
    monkeypatch.setattr(providers, "_http_json", lambda url, headers: {"data": [{"id": i} for i in ids]})
    out = providers.models("openai", env_for(tmp_path, OPENAI_API_KEY="k"))
    assert [m["id"] for m in out["models"]] == ["gpt-5.4-2026-03-05", "o4-mini-2025-04-16"]
    assert listed(tmp_path, OPENAI_API_KEY="k")["openai"]["account"]["state"] == "api_key"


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


def test_a_claude_alias_is_saved_as_the_exact_model_one_minimal_run_reports(tmp_path):
    tool(tmp_path, "claude", "assert args[args.index('--model') + 1] == 'opus'\n"
                             "assert args[args.index('--tools') + 1] == ''\n"
                             "assert '-p' in args and sys.stdin.read()\n"
                             "print(json.dumps({'type': 'result', 'subtype': 'success', 'is_error': False,\n"
                             "    'modelUsage': {'claude-opus-5-5': {'canonicalModel': 'claude-opus-5-5'}}}))\n")
    assert providers.exact("claude-code", "opus", env_for(tmp_path)) == "claude-opus-5-5"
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
