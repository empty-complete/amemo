"""Ответ хука Claude Code для инструмента MCP amemo_hook (плагин amemo: хуки вида mcp_tool).

Плагин не запускает `amemo hook СОБЫТИЕ`: его хуки вызывают инструмент сервера MCP, а тот зовёт answer. Формат
ответа — тот же JSON, что печатает amemo/agents/hooks.py: {"hookSpecificOutput": {"hookEventName",
"additionalContext"}}; нечего сказать — {}.

Отличия от `amemo hook`:
- SessionStart при запуске сессии Claude Code у хуков mcp_tool пропускает (серверы MCP ещё не подключены),
  поэтому текст начала сессии идёт с первым UserPromptSubmit сессии (метка start-<session_id> в AMEMO_STATE/hooks);
- SessionStart после сжатия (source = compact) добавляет ссылки на записи, открытые в этой сессии MCP, и
  напоминание записать выводы — вместо указаний к сводке сжатия, которые умеет передать только хук-команда;
- пути события — системы клиента: cwd и transcript_path переводит hostpath.local;
- кристаллы, которые видит программа, уже ограничила служба (mcp._authorized_tool); hooks.seen это оставляет как есть;
- значения приходят подстановкой `${поле}` из входа события: неподставленное `${…}` и пустая строка — как нет
  значения; stop_hook_active приходит и строкой «true».

Любой сбой — {} и строка в hooks.log: ошибка инструмента показалась бы пользователю ошибкой хука. Не нашлись только
записи к запросу — текст начала сессии, который идёт с первым запросом, остаётся: второй раз он не придёт."""
from __future__ import annotations

import os
from typing import Callable, Iterable, Mapping

from . import hooks, hostpath

EVENTS = ("SessionStart", "UserPromptSubmit", "Stop")
OPENED_MAX = 20               # ссылок на открытые записи после сжатия, последние
COMPACTED = ("The context was compacted. Save findings that are not yet in amemo with the amemo-remember skill "
             "and amemo_submit.")
OPENED = "Records opened in this session: {refs}. Read them again with amemo_get if you need them."


def environ(settings) -> dict[str, str]:
    """Окружение для функций hooks: база и папка состояния — этой службы, остальное — процесса."""
    return {**os.environ, "AMEMO_DSN": settings.dsn or "", "AMEMO_STATE": str(settings.state)}


def _value(data: Mapping, key: str):
    value = data.get(key)
    if isinstance(value, str) and (not value.strip() or value.startswith("${")):
        return None
    return value


def _session(data: Mapping) -> str | None:
    session = _value(data, "session_id")
    return session if isinstance(session, str) and hooks._SESSION_ID.fullmatch(session) else None


def root(data: Mapping) -> str | None:
    """Корень репозитория сессии в той форме, в какой его видит хук (ключ доверия amemo.binding); нет — None."""
    found = hooks.project_root(hostpath.local(_value(data, "cwd")))
    return str(found) if found is not None else None


def _start(conn, data: Mapping, env: Mapping[str, str], bind: Callable | None = None) -> str:
    """Текст начала сессии; привязка проекта (amemo.binding) запоминается службой для этой сессии MCP (bind)."""
    return hooks.session_start(conn, hostpath.local(_value(data, "cwd")), env, session=_session(data),
                               remembered=bind is not None, on_binding=bind)


def _text(conn, event: str, data: Mapping, env: Mapping[str, str], opened: Iterable[str],
          bind: Callable | None = None) -> str:
    session = _session(data)
    if event == "SessionStart":
        parts = [_start(conn, data, env, bind)]
        if session:
            hooks._mark_reminded(env, session, "start")
        if _value(data, "source") == "compact":
            refs = list(dict.fromkeys(opened))[-OPENED_MAX:]
            if refs:
                parts.append(OPENED.format(refs=", ".join(refs)))
            parts.append(COMPACTED)
        return "\n".join(part for part in parts if part)
    if event == "UserPromptSubmit":
        parts = []
        if session and hooks._mark_reminded(env, session, "start"):
            parts.append(_start(conn, data, env, bind))
        prompt = _value(data, "prompt")
        parts.append(hooks._records(env, event, lambda: hooks.prompt_submit(conn, prompt, session, env)))
        return "\n\n".join(part for part in parts if part)
    if event == "Stop":
        active = _value(data, "stop_hook_active")
        return hooks.stop({"session_id": session, "stop_hook_active": active is True or str(active).lower() == "true",
                           "transcript_path": hostpath.local(_value(data, "transcript_path"))}, env)
    return ""


def answer(conn, event: str, data: Mapping, env: Mapping[str, str], *, opened: Iterable[str] = (),
           bind: Callable | None = None) -> dict:
    """Ответ хука event на вход data (поля события) по соединению conn; opened — ссылки на записи, которые эта
    сессия MCP открывала; bind(crystal) — запомнить привязку проекта для этой сессии MCP. Не бросает."""
    try:
        conn.execute(f"SET statement_timeout = {int(hooks.STATEMENT_TIMEOUT_MS)}")
        try:
            with hooks.seen(conn, event, env):
                text = _text(conn, event, data, env, opened, bind)
        finally:
            conn.execute("RESET statement_timeout")
    except Exception as exc:              # noqa: BLE001 — хук не показывает агенту ошибку ни при каком сбое
        hooks.log(env, event, f"{type(exc).__name__}: {exc}")
        return {}
    if not text:
        return {}
    return {"hookSpecificOutput": {"hookEventName": event, "additionalContext": text}}
