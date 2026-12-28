"""Keeper accounts like Orca's Settings → Accounts (spec 2026-12-10-amemo-ui-polish-design, item 13): Claude Code runs
on the subscription — no child ever gets the service's ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN unless the owner
added and chose an API-key account; keys are stored in the vault, masked in every answer and left out of dumps."""
import json
import os
import urllib.error
import uuid

import pytest

from amemo import backup, db
from amemo.agents import accounts, chat, providers
from amemo.maintenance import executors, runner

V1 = "/api/v1"
SAME = {"Sec-Fetch-Site": "same-origin"}
AMBIENT = {"ANTHROPIC_API_KEY": "sk-ant-ambient-0000", "ANTHROPIC_AUTH_TOKEN": "ambient-token", "PATH": "/usr/bin",
           "HOME": "/home/ann"}
ACCOUNT_KEY = "sk-ant-account-key-9876"


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


@pytest.fixture(autouse=True)
def fresh():
    providers.reset()


# --- the child environment of every Claude Code run ---

def test_claude_child_env_never_has_the_service_api_key_for_the_system_login():
    env = chat._client_env(AMBIENT, "claude-code", "opus")
    assert "ANTHROPIC_API_KEY" not in env and "ANTHROPIC_AUTH_TOKEN" not in env
    assert env["PATH"] == "/usr/bin" and env["HOME"] == "/home/ann"
    # Windows keeps names in any case
    assert "anthropic_api_key" not in chat._client_env({"anthropic_api_key": "x", "PATH": "p"}, "claude-code")


def test_only_the_chosen_account_key_reaches_claude_code():
    env = chat._client_env({**AMBIENT, accounts.CLAUDE_KEY: ACCOUNT_KEY}, "claude-code")
    assert env["ANTHROPIC_API_KEY"] == ACCOUNT_KEY and "ANTHROPIC_AUTH_TOKEN" not in env
    assert accounts.CLAUDE_KEY not in env


def test_other_clients_never_see_the_private_account_variable():
    for client in ("codex", "codex-api", "opencode"):
        assert accounts.CLAUDE_KEY not in chat._client_env({**AMBIENT, accounts.CLAUDE_KEY: ACCOUNT_KEY}, client,
                                                          "anthropic/claude")


def test_background_run_env_strips_the_key_for_claude_code_only():
    env = {**AMBIENT, "AMEMO_DSN": "postgresql://x"}
    claude = runner._child_env(env, "linker", "amr_secret", "claude-code")
    assert "ANTHROPIC_API_KEY" not in claude and "ANTHROPIC_AUTH_TOKEN" not in claude
    assert claude["AMEMO_RUN_CREDENTIAL"] == "amr_secret"
    chosen = runner._child_env({**env, accounts.CLAUDE_KEY: ACCOUNT_KEY}, "linker", "amr_secret", "claude-code")
    assert chosen["ANTHROPIC_API_KEY"] == ACCOUNT_KEY and accounts.CLAUDE_KEY not in chosen
    codex = runner._child_env({**env, accounts.CLAUDE_KEY: ACCOUNT_KEY}, "reviewer", "amr_secret", "codex")
    assert accounts.CLAUDE_KEY not in codex


def test_every_claude_run_keeps_its_prompt_cache_for_five_minutes_only():
    env = {**AMBIENT, "Claude_Code_Prompt_Cache_TTL": "1h"}
    for child in (chat._client_env(env, "claude-code"), runner._child_env(env, "linker", "amr_secret", "claude-code")):
        assert {k.upper(): v for k, v in child.items()}[accounts.CACHE_TTL] == "5m"
    assert accounts.CACHE_TTL not in chat._client_env(AMBIENT, "codex")


def test_background_pass_spawns_claude_code_without_the_key(kb):
    from test_maintenance_runner import go

    _, spawn, _ = go(kb, {"ANTHROPIC_API_KEY": "sk-ant-ambient-0000", "ANTHROPIC_AUTH_TOKEN": "t"})
    assert [c["role"] for c in spawn.seen] == ["linker", "reviewer"]
    for child in spawn.seen:
        assert "ANTHROPIC_API_KEY" not in child["env"] and "ANTHROPIC_AUTH_TOKEN" not in child["env"]
    accounts.add(kb, "claude", "Work", ACCOUNT_KEY)
    _, spawn, _ = go(kb, {"ANTHROPIC_API_KEY": "sk-ant-ambient-0000"})
    assert {c["env"].get("ANTHROPIC_API_KEY") for c in spawn.seen} == {ACCOUNT_KEY}


def test_chat_completion_probe_and_alias_resolution_strip_the_key(monkeypatch):
    seen = []

    def spawn(cmd, *, env, **_kw):
        seen.append(env)
        out = {"type": "result", "result": "OK", "modelUsage": {"claude-opus-5-5": {"canonicalModel": "claude-opus-5-5"}}}
        return executors.Result("done", None, json.dumps(out))
    monkeypatch.setattr(executors, "spawn", spawn)
    assert chat.completion("claude-code", "claude-opus-5-5", "hi", AMBIENT) == "OK"
    assert providers.exact("claude-code", "opus", AMBIENT) == "claude-opus-5-5"

    class Done:
        returncode, stdout, stderr = 0, b'{"loggedIn": true, "authMethod": "claude.ai"}', b""

    def run(argv, *, env, **_kw):
        seen.append(env)
        return Done()
    monkeypatch.setattr(providers.subprocess, "run", run)
    providers._probe(providers.BY_ID["claude"], ["auth", "status"], AMBIENT)
    assert len(seen) == 3
    assert all("ANTHROPIC_API_KEY" not in e and "ANTHROPIC_AUTH_TOKEN" not in e for e in seen)


@pytest.mark.skipif(os.name == "nt", reason="POSIX fake executables")
def test_system_login_shows_the_email_without_a_plan_name_read_without_the_key(tmp_path):
    from test_agent_providers import tool

    tool(tmp_path, "claude", "import os\nassert args == ['--setting-sources=', 'auth', 'status']\n"
                             "assert 'ANTHROPIC_API_KEY' not in os.environ\n"
                             "print(json.dumps({'loggedIn': True, 'authMethod': 'claude.ai', "
                             "'email': 'ann@example.com', 'subscriptionType': 'max'}))\n")
    env = {"PATH": str(tmp_path), "HOME": str(tmp_path), "ANTHROPIC_API_KEY": "sk-ant-ambient-0000"}
    claude = {p["id"]: p for p in providers.listing(env)["providers"]}["claude"]
    assert claude["account"] == {"state": "signed_in", "label": "ann@example.com"}


def test_login_opens_a_terminal_on_windows_without_the_key(tmp_path):
    claude = tmp_path / "claude"
    claude.write_text("")
    claude.chmod(0o755)
    calls = []
    env = {**AMBIENT, "PATH": str(tmp_path), accounts.CLAUDE_KEY: ACCOUNT_KEY}
    out = providers.login("claude", env, windows=True, popen=lambda argv, **kw: calls.append((argv, kw["env"])))
    assert out == {"opened": True, "command": "claude /login"}
    (argv, child), = calls
    assert argv == ["cmd", "/c", "start", "", "cmd", "/k", "claude", "/login"]
    assert "ANTHROPIC_API_KEY" not in child and "ANTHROPIC_AUTH_TOKEN" not in child
    assert accounts.CLAUDE_KEY not in child
    assert providers.login("claude", env, windows=False) == {"opened": False, "command": "claude /login"}
    with pytest.raises(providers.ProviderError):
        providers.login("antigravity", env, windows=True)


# --- storage, masking, choice ---

def test_accounts_are_stored_masked_and_one_is_active_per_provider(kb):
    listing = accounts.listing(kb)
    assert listing["claude"] == [{"id": "system", "kind": "system", "label": None, "hint": None, "active": True}]
    first = accounts.add(kb, "claude", "Work", ACCOUNT_KEY)
    second = accounts.add(kb, "claude", "Home", "sk-ant-second-key-1234", activate=False)
    rows = accounts.listing(kb)["claude"]
    assert [(a["id"], a["kind"], a["label"], a["hint"], a["active"]) for a in rows] == [
        ("system", "system", None, None, False), (first, "api_key", "Work", "…9876", True),
        (second, "api_key", "Home", "…1234", False)]
    assert ACCOUNT_KEY not in json.dumps(accounts.listing(kb))
    assert accounts.effective(kb, AMBIENT)[accounts.CLAUDE_KEY] == ACCOUNT_KEY
    accounts.activate(kb, "claude", second)
    assert accounts.effective(kb, AMBIENT)[accounts.CLAUDE_KEY] == "sk-ant-second-key-1234"
    accounts.activate(kb, "claude", "system")
    assert accounts.CLAUDE_KEY not in accounts.effective(kb, AMBIENT)
    accounts.activate(kb, "claude", first)
    accounts.remove(kb, "claude", first)
    assert accounts.listing(kb)["claude"][0]["active"] and accounts.CLAUDE_KEY not in accounts.effective(kb, AMBIENT)
    with pytest.raises(accounts.AccountError):
        accounts.remove(kb, "claude", "system")
    with pytest.raises(accounts.AccountError):
        accounts.add(kb, "chatgpt", "x", ACCOUNT_KEY)
    for bad in ("short", "has space in it", "x" * 401):
        with pytest.raises(accounts.AccountError):
            accounts.add(kb, "claude", "Bad", bad)


def test_openai_account_becomes_the_api_key_of_the_openai_client(kb):
    accounts.add(kb, "openai", "Team", "sk-proj-openai-key-5555")
    assert accounts.effective(kb, {"OPENAI_API_KEY": "service"})["OPENAI_API_KEY"] == "sk-proj-openai-key-5555"


def test_keys_never_go_into_a_backup_dump():
    assert {"keeper_account", "own_model"} <= set(backup.NO_DATA)


def test_a_key_its_provider_does_not_know_is_not_kept(serve, pg, tmp_path, monkeypatch):
    monkeypatch.setenv("PATH", str(tmp_path))
    c, code = serve(), 401
    assert c.get(V1 + "/session", headers=SAME).json()["owner"]

    def answer(url, headers):
        assert url.startswith("https://api.openai.com/") and headers == {"Authorization": "Bearer " + ACCOUNT_KEY}
        raise urllib.error.HTTPError(url, code, "", None, None)

    monkeypatch.setattr(providers, "_answer", answer)
    body = {"label": "Work", "key": ACCOUNT_KEY}
    r = c.post(V1 + "/chat/providers/openai/accounts", json=body, headers=SAME)
    assert (r.status_code, r.json()["code"]) == (400, "invalid_key") and ACCOUNT_KEY not in r.text
    assert pg.execute("SELECT count(*) FROM keeper_account").fetchone() == (0,)
    code = 403                                      # it may not list the models: no word about the key itself
    assert c.post(V1 + "/chat/providers/openai/accounts", json=body, headers=SAME).status_code == 200


def test_http_accounts_are_owner_only_and_never_return_the_key(serve, tmp_path, monkeypatch):
    monkeypatch.setenv("PATH", str(tmp_path))
    monkeypatch.setattr(providers, "_answer", lambda *_: {"data": []})
    c = serve()
    assert c.post(V1 + "/chat/providers/claude/accounts", json={"label": "Work", "key": ACCOUNT_KEY}).status_code == 403
    assert c.get(V1 + "/session", headers=SAME).json()["owner"]
    r = c.post(V1 + "/chat/providers/claude/accounts", json={"label": "Work", "key": ACCOUNT_KEY}, headers=SAME)
    assert r.status_code == 200, r.text
    assert ACCOUNT_KEY not in r.text
    claude = {p["id"]: p for p in r.json()["providers"]}["claude"]
    assert claude["api_keys"] and claude["login"] == "claude /login"
    system, work = claude["accounts"]
    assert system["kind"] == "system" and not system["active"]
    assert work["kind"] == "api_key" and work["hint"] == "…9876" and work["active"]
    openai = {p["id"]: p for p in r.json()["providers"]}["openai"]
    assert openai["api_keys"] and openai["accounts"][0]["id"] == "system" and openai["client"] == "codex"
    assert "chatgpt" not in {p["id"] for p in r.json()["providers"]}
    listed = c.get(V1 + "/chat/providers")
    assert ACCOUNT_KEY not in listed.text
    back = c.put(V1 + "/chat/providers/claude/accounts", json={"active": "system"}, headers=SAME).json()
    assert {p["id"]: p for p in back["providers"]}["claude"]["accounts"][0]["active"]
    gone = c.delete(V1 + f"/chat/providers/claude/accounts/{work['id']}", headers=SAME)
    assert gone.status_code == 200 and len({p["id"]: p for p in gone.json()["providers"]}["claude"]["accounts"]) == 1
    assert c.delete(V1 + f"/chat/providers/claude/accounts/{uuid.uuid4()}", headers=SAME).status_code == 404
    assert c.post(V1 + "/chat/providers/chatgpt/accounts", json={"label": "x", "key": ACCOUNT_KEY},
                  headers=SAME).status_code == 404
    assert c.post(V1 + "/chat/providers/claude/accounts", json={"label": "x"}, headers=SAME).status_code == 400
    login = c.post(V1 + "/chat/providers/claude/login", headers=SAME)
    assert login.status_code == 200 and login.json()["command"] == "claude /login"
    if os.name != "nt":
        assert login.json()["opened"] is False


def test_keeper_writes_switch_is_owner_only_and_on_by_default(serve):
    c = serve()
    c.get(V1 + "/session", headers=SAME)
    assert c.get(V1 + "/maintenance").json()["keeper_writes"] is True
    r = c.put(V1 + "/maintenance", json={"keeper_writes": False}, headers=SAME)
    assert r.status_code == 200 and r.json()["keeper_writes"] is False
    assert c.put(V1 + "/maintenance", json={"keeper_writes": "no"}, headers=SAME).status_code == 400

