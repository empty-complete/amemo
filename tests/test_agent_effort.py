"""Усилие выбранной модели и один провайдер OpenAI (настройки Каталиста после 0.1.0a18): уровень хранится с выбором
слота, проверяется по списку модели и уходит в каждый ход — чат, фоновые запуски, проверочный ход; клиент OpenAI
следует активному аккаунту; миграция 0037 переносит прежний выбор «ChatGPT» / «OpenAI API» без потерь."""
import json
from pathlib import Path

import pytest

from amemo import db
from amemo.agents import accounts, chat, providers
from amemo.maintenance import executors, runner, runs
from test_maintenance_runner import FakeExecutors, FakeStore, Spawner, something_new

OPENAI_KEY = "sk-proj-openai-key-5555"


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    runs.set_flags(pg, enabled=True)
    return pg


@pytest.fixture(autouse=True)
def fresh():
    providers.reset()


class EffortExecutors(FakeExecutors):
    """FakeExecutors, который принимает уровень усилия, как настоящие executors; запрос остаётся последним."""
    OBSERVABLE = ("claude-code", "codex")

    def claude_argv(self, claude, *, model, prompt, mcp_config, effort=None):
        return ["claude", "-p", prompt, "--model", model, *(["--effort", effort] if effort else [])]

    def codex_argv(self, codex, *, model, prompt, amemo, effort=None):
        level = ["-c", f"model_reasoning_effort={json.dumps(effort)}"] if effort else []
        return ["codex", "exec", "--json", "-m", model, *level, prompt]


# --- argv: каждый ход несёт выбранный уровень, без выбора — ни флага ---

def test_claude_turns_pass_the_effort_flag_only_when_chosen(tmp_path):
    mcp = executors.empty_mcp_config(tmp_path)
    turn = executors.claude_turn_argv("claude", model="claude-opus-5-5", mcp_config=mcp, effort="high")
    assert turn[turn.index("--effort") + 1] == "high" and "" not in turn
    assert "--effort" not in executors.claude_turn_argv("claude", model="claude-opus-5-5", mcp_config=mcp)
    run = executors.claude_argv("claude", model="claude-opus-5-5", prompt="p", mcp_config=mcp, effort="xhigh")
    assert run[run.index("--effort") + 1] == "xhigh" and run[-2:] == ["--", "p"]
    init = executors.claude_init_argv("claude", mcp_config=mcp)
    assert "--model" not in init and "--effort" not in init and "" not in init


def test_codex_turns_pass_model_reasoning_effort_and_name_it_in_the_catalog(tmp_path):
    run = executors.codex_argv("codex", model="gpt-6.2-sol", prompt="p", amemo=["amemo"], effort="medium")
    assert run[run.index("model_reasoning_effort=\"medium\"") - 1] == "-c" and run[-2:] == ["--", "p"]
    assert not any("reasoning" in a for a in executors.codex_argv("codex", model="gpt-6.2-sol", prompt="p",
                                                                   amemo=["amemo"]))
    limits = executors.codex_tool_limits(tmp_path, "gpt-6.2-sol", "x", "high")
    catalog = json.loads(Path(json.loads(next(a for a in limits if a.startswith("model_catalog_json="))
                                         .split("=", 1)[1])).read_text(encoding="utf-8"))["models"][0]
    assert catalog["supported_reasoning_levels"] == [{"effort": "high", "description": "high"}]
    assert catalog["default_reasoning_level"] == "high" and 'model_reasoning_effort="high"' in limits


def test_chat_completion_passes_the_effort(monkeypatch):
    seen = []

    def spawn(cmd, *, env, **_kw):
        seen.append(cmd)
        return executors.Result("done", None, json.dumps({"type": "result", "result": "OK"}))
    monkeypatch.setattr(executors, "spawn", spawn)
    assert chat.completion("claude-code", "claude-opus-5-5", "hi", {"PATH": "/usr/bin"}, effort="low") == "OK"
    assert seen[0][seen[0].index("--effort") + 1] == "low"


# --- хранение и проверка уровня ---

def test_the_effort_is_stored_with_the_choice_and_checked_against_the_models_levels(kb, monkeypatch):
    monkeypatch.setattr(providers, "_cache", {("models", "claude", "claude-code"): (float("inf"), {"models": [
        {"id": "claude-opus-4-6", "efforts": ["low", "medium", "high", "max"]},
        {"id": "claude-haiku-4-5-20251001", "efforts": []}]})})
    chat.configure(kb, "linker", "claude-code:claude-opus-4-6", {}, "max")
    assert (runs.state(kb)["linker"], runs.state(kb)["linker_effort"]) == ("claude-code:claude-opus-4-6", "max")
    roles = runner.configured(kb, {"PATH": "/usr/bin"}, executors=FakeExecutors())
    assert roles["linker"].effort == "max" and roles["reviewer"].effort == "max"     # the keeper reviews itself
    assert roles["linker"].to_json()["effort"] == "max"
    for effort, code in (("xhigh", "effort_unsupported"), ("high", "effort_unsupported"), ("HIGH", "bad_request")):
        model = "claude-opus-4-6" if effort != "high" else "claude-haiku-4-5-20251001"
        with pytest.raises(chat.ChatError) as e:
            chat.configure(kb, "linker", "claude-code:" + model, {}, effort)
        assert e.value.code == code
    with pytest.raises(chat.ChatError):
        chat.configure(kb, "linker", None, {}, "low")                  # no model, no effort
    chat.configure(kb, "linker", "claude-code:claude-opus-4-6", {})
    assert runs.state(kb)["linker_effort"] is None                       # the client's default again


def test_background_runs_pass_the_effort_of_each_role(kb):
    runs.set_flags(kb, independent_review=True)
    runs.set_executor(kb, "linker", "claude-code:claude-opus-5-5", "high")
    runs.set_executor(kb, "reviewer", "codex:gpt-6.2-sol", "low")
    spawn = Spawner(kb)
    with something_new():
        runner.run_once(kb, {"PATH": "/usr/bin"}, spawn=spawn, store=FakeStore(), executors=EffortExecutors(),
                        amemo=["amemo"])
    linker, reviewer = spawn.seen
    assert linker["argv"][linker["argv"].index("--effort") + 1] == "high"
    assert 'model_reasoning_effort="low"' in reviewer["argv"]


# --- один провайдер OpenAI: клиент следует аккаунту ---

def test_the_openai_client_follows_the_active_account(kb):
    runs.set_executor(kb, "linker", "codex:gpt-6.2-sol", "low")
    env = {"PATH": "/usr/bin", "OPENAI_API_KEY": "service"}
    assert runner.configured(kb, accounts.effective(kb, env), executors=FakeExecutors())["linker"].client == "codex"
    account = accounts.add(kb, "openai", "Team", OPENAI_KEY)
    current = accounts.effective(kb, env)
    assert current["OPENAI_API_KEY"] == OPENAI_KEY and accounts.openai_client(current) == "codex-api"
    linker = runner.configured(kb, current, executors=FakeExecutors())["linker"]
    assert (linker.client, linker.model, linker.effort) == ("codex-api", "gpt-6.2-sol", "low")
    accounts.activate(kb, "openai", "system")
    assert runner.configured(kb, accounts.effective(kb, env), executors=FakeExecutors())["linker"].client == "codex"
    # the private marker never reaches a child
    assert accounts.OPENAI_ACCOUNT not in chat._client_env(current, "codex-api")
    assert accounts.OPENAI_ACCOUNT not in accounts.drop_private(current)
    accounts.remove(kb, "openai", account)


# --- миграция 0037: прежний выбор сохраняется ---

def _before(pg, migrations_before, linker, reviewer=None, *, key_active=True):
    with migrations_before("0037_agent_effort.sql"):
        db.prepare(pg)
        pg.execute("UPDATE maintenance_state SET linker = %s, reviewer = %s WHERE id = 1", (linker, reviewer))
        accounts.add(pg, "openai", "Team", OPENAI_KEY, activate=key_active)
    db.prepare(pg)
    st = runs.state(pg)
    active = pg.execute("SELECT active, secret FROM keeper_account WHERE provider = 'openai'").fetchone()
    return st, active


def test_migration_keeps_a_chatgpt_choice_on_the_codex_sign_in_and_keeps_the_key(pg, migrations_before):
    st, (active, secret) = _before(pg, migrations_before, "codex:gpt-5.5-codex", "codex-api:gpt-5.4-2026-03-05")
    assert st["linker"] == "codex:gpt-5.5-codex" and st["reviewer"] == "codex:gpt-5.4-2026-03-05"
    assert not active and secret == OPENAI_KEY
    assert st["linker_effort"] is None and st["reviewer_effort"] is None


def test_migration_keeps_an_openai_api_choice_on_its_key(pg, migrations_before):
    st, (active, secret) = _before(pg, migrations_before, "codex-api:gpt-5.4-2026-03-05")
    assert st["linker"] == "codex-api:gpt-5.4-2026-03-05" and active and secret == OPENAI_KEY


def test_migration_moves_an_api_choice_without_an_account_to_the_codex_sign_in(pg, migrations_before):
    st, (active, _) = _before(pg, migrations_before, "codex-api:gpt-5.4-2026-03-05", key_active=False)
    assert st["linker"] == "codex:gpt-5.4-2026-03-05" and not active


def test_migration_leaves_other_providers_alone(pg, migrations_before):
    st, (active, _) = _before(pg, migrations_before, "claude-code:claude-opus-5-5")
    assert st["linker"] == "claude-code:claude-opus-5-5" and active
