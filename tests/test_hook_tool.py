"""Ответ хука для инструмента amemo_hook (amemo/agents/hook_tool.py) на настоящей базе."""
import json

import pytest

from amemo import db, rights
from amemo.agents import hook_tool, hooks
from amemo.catalyst import scope
from test_hooks import OWNER, git_folder, hooks_log, sees_what_the_tools_see


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    db.prepare(pg)
    return pg


@pytest.fixture
def env(dsn, tmp_path):
    return {"AMEMO_DSN": dsn, "HOME": str(tmp_path / "home"), "AMEMO_STATE": str(tmp_path / "state")}


def text(answer: dict) -> str:
    return answer["hookSpecificOutput"]["additionalContext"]


def transcript(tmp_path, *tools) -> str:
    lines = [json.dumps({"type": "user", "message": {"role": "user", "content": "do"}})]
    lines += [json.dumps({"type": "assistant", "message": {"role": "assistant", "content": [
        {"type": "tool_use", "id": f"t{i}", "name": tool, "input": {}}]}}) for i, tool in enumerate(tools)]
    path = tmp_path / "session.jsonl"
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return str(path)


def test_the_plugin_hook_sees_what_the_tools_of_the_program_see(kb, env, tmp_path):
    def ask(name, **fields):
        with scope.operation(kb, OWNER, who=rights.program_of("model:cowork")):        # так зовёт mcp._authorized_tool
            answer = hook_tool.answer(kb, name, {"session_id": "s-1", **fields}, env)
        return text(answer) if answer else ""

    sees_what_the_tools_see(kb, ask, str(git_folder(tmp_path, "alpha")))
    assert hooks_log(env) == ""


def test_first_prompt_of_a_session_carries_the_session_start_text_once(kb, env):
    data = {"session_id": "s-1", "cwd": "/nowhere", "prompt": "привет"}
    first = hook_tool.answer(kb, "UserPromptSubmit", data, env)
    assert first["hookSpecificOutput"]["hookEventName"] == "UserPromptSubmit"
    assert hooks.REMINDER[0] in text(first)
    assert hook_tool.answer(kb, "UserPromptSubmit", data, env) == {}
    other = hook_tool.answer(kb, "UserPromptSubmit", {**data, "session_id": "s-2"}, env)
    assert hooks.REMINDER[0] in text(other)


def test_a_failed_search_keeps_the_session_start_of_the_first_prompt(kb, env, monkeypatch):
    """Метка начала сессии уже стоит: потерянный с поиском текст не пришёл бы до конца сессии."""
    def broken(*_args):
        raise RuntimeError("no answer")

    monkeypatch.setattr(hooks, "confident", broken)
    data = {"session_id": "s-1", "cwd": "/nowhere", "prompt": "привет"}
    assert hooks.REMINDER[0] in text(hook_tool.answer(kb, "UserPromptSubmit", data, env))
    assert hook_tool.answer(kb, "UserPromptSubmit", data, env) == {}
    assert hooks_log(env).count("UserPromptSubmit records: RuntimeError: no answer") == 2


def test_session_start_after_compaction_lists_opened_records_and_reminds(kb, env):
    opened = ["atm:1", "atm:2", "atm:1"]
    after = hook_tool.answer(kb, "SessionStart", {"session_id": "s-1", "source": "compact"}, env, opened=opened)
    assert hooks.REMINDER[0] in text(after)
    assert "atm:1, atm:2" in text(after) and hook_tool.COMPACTED in text(after)
    cleared = hook_tool.answer(kb, "SessionStart", {"session_id": "s-1", "source": "clear"}, env, opened=opened)
    assert "atm:1" not in text(cleared) and hook_tool.COMPACTED not in text(cleared)
    # текст начала сессии уже отдан — первый запрос его не повторяет
    assert hook_tool.answer(kb, "UserPromptSubmit", {"session_id": "s-1", "prompt": "привет"}, env) == {}


def test_only_the_last_opened_records_are_listed(kb, env):
    opened = [f"atm:{i}" for i in range(hook_tool.OPENED_MAX + 5)]
    after = text(hook_tool.answer(kb, "SessionStart", {"session_id": "s-1", "source": "compact"}, env,
                                  opened=opened))
    assert "atm:4," not in after and f"atm:{hook_tool.OPENED_MAX + 4}" in after


def test_unsubstituted_placeholders_count_as_absent(kb, env):
    data = {"session_id": "${session_id}", "cwd": "${cwd}", "prompt": "${prompt}"}
    assert hook_tool.answer(kb, "UserPromptSubmit", data, env) == {}


def test_stop_reminds_once_and_reads_the_flag_as_text(kb, env, tmp_path):
    data = {"session_id": "s-1", "transcript_path": transcript(tmp_path, "Read", "Edit")}
    assert hook_tool.answer(kb, "Stop", {**data, "stop_hook_active": "true"}, env) == {}
    assert text(hook_tool.answer(kb, "Stop", {**data, "stop_hook_active": "false"}, env)) == hooks.STOP
    assert hook_tool.answer(kb, "Stop", data, env) == {}


def test_unknown_event_and_failure_answer_nothing(kb, env, tmp_path):
    assert hook_tool.answer(kb, "PreCompact", {"session_id": "s-1"}, env) == {}

    class Broken:
        def execute(self, *args, **kwargs):
            raise RuntimeError("the database is down")

    assert hook_tool.answer(Broken(), "UserPromptSubmit", {"session_id": "s-9", "prompt": "x"}, env) == {}
    assert "the database is down" in (tmp_path / "state" / "hooks.log").read_text(encoding="utf-8")


def test_environ_carries_the_settings_of_the_service(tmp_path):
    from amemo import settings

    loaded = settings.load({"AMEMO_DSN": "postgresql://x/db", "HOME": str(tmp_path), "USER": "ann",
                            "AMEMO_STATE": str(tmp_path / "state")})
    env = hook_tool.environ(loaded)
    assert env["AMEMO_DSN"] == "postgresql://x/db" and env["AMEMO_STATE"] == str(tmp_path / "state")
