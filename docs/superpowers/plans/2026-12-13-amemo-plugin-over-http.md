# Plugin over HTTP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Плагин amemo для аккаунта Claude перестаёт запускать `amemo.exe` и работает одинаково в Windows и WSL: сервер MCP — служба amemo по адресу, хуки — вызовы инструмента этого сервера.

**Architecture:** В плагине `.mcp.json` описывает сервер вида `http` с адресом `${AMEMO_URL:-http://127.0.0.1:8767}/mcp`. Все хуки плагина имеют вид `mcp_tool` и вызывают новый инструмент `amemo_hook`; его логика живёт в `amemo/agents/hook_tool.py` и переиспользует функции `amemo/agents/hooks.py`. Пути из события (`cwd`, `transcript_path`) переводятся между WSL и Windows в `amemo/agents/hostpath.py`.

**Tech Stack:** Python 3, Starlette, MCP SDK (`MCPServer`), psycopg, pytest. Спецификация: `docs/superpowers/specs/2026-12-12-amemo-plugin-over-http-design.md`.

**Тесты в этом репозитории запускаются только в GitHub Actions** (workflow `ci.yml`: `ruff check amemo tests tools`, затем `pytest -q -p no:cacheprovider -rA`). Локально тесты не запускаются. Поэтому шаг «проверить» в каждой задаче — `git push` и `gh pr checks --watch`. Черновой PR открывается в задаче 0. Если запуски висят — закрыть и переоткрыть PR.

---

## Файлы

| Файл | Что делает |
|------|-----------|
| `amemo/agents/hostpath.py` (новый) | перевод пути клиента (WSL ↔ Windows) в путь, который читает служба |
| `amemo/agents/hook_tool.py` (новый) | ответ хука для инструмента `amemo_hook`: первое обращение сессии, после сжатия, Stop |
| `amemo/service/mcp.py` | инструмент `amemo_hook`; память «какие записи открыты в сессии»; строка в `INSTRUCTIONS` |
| `amemo/agents/cowork.py` | сборка плагина: сервер по адресу, хуки `mcp_tool`, без путей машины |
| `amemo/agents/install.py` | `synced_plugin` принимает сервер по адресу |
| `amemo/agents/plugin/commands/status.md` | команда `amemo` без пути; что делать, если служба недоступна |
| `docs/install-agent.md` | `AMEMO_URL`, WSL, что плагин не передаёт |
| `tests/test_hostpath.py`, `tests/test_hook_tool.py` (новые) | тесты двух новых модулей |
| `tests/test_mcp.py`, `tests/test_cowork_plugin.py`, `tests/test_install.py` | правки под новое поведение |

---

### Task 0: Ветка, спецификации, черновой PR

**Files:**
- Commit: `docs/superpowers/specs/2026-12-12-amemo-plugin-over-http-design.md`
- Commit: `docs/superpowers/specs/2026-12-12-amemo-team-base-overview.md`
- Commit: `docs/superpowers/plans/2026-12-13-amemo-plugin-over-http.md`

- [ ] **Step 1: Создать ветку от main**

Неотслеживаемые файлы спецификаций и плана переходят в новую ветку вместе с рабочей папкой.

```bash
git fetch origin
git switch -c fix/plugin-over-http origin/main
```

- [ ] **Step 2: Закоммитить документы**

```bash
git add docs/superpowers/specs/2026-12-12-amemo-plugin-over-http-design.md \
        docs/superpowers/specs/2026-12-12-amemo-team-base-overview.md \
        docs/superpowers/plans/2026-12-13-amemo-plugin-over-http.md
git commit -m "docs(spec): crystals overview and the plugin over HTTP design and plan"
```

- [ ] **Step 3: Открыть черновой PR**

```bash
git push -u origin fix/plugin-over-http
gh pr create --draft --base main --title "fix(plugin): connect the account plugin over HTTP" \
  --body "The account plugin no longer launches amemo.exe: MCP over HTTP, hooks through the amemo_hook tool. Spec: docs/superpowers/specs/2026-12-12-amemo-plugin-over-http-design.md"
```

Expected: адрес PR в выводе.

---

### Task 1: Перевод путей между WSL и Windows

**Files:**
- Create: `amemo/agents/hostpath.py`
- Test: `tests/test_hostpath.py`

- [ ] **Step 1: Написать тесты**

`tests/test_hostpath.py`:

```python
"""Перевод пути клиента в путь службы (amemo/agents/hostpath.py): WSL ↔ Windows, без обращения к диску и реестру."""
from amemo.agents import hostpath


def windows(path, *, distros=(), there=()):
    return hostpath.local(path, windows=True, distros=lambda: list(distros), exists=lambda p: p in there)


def posix(path, *, there=()):
    return hostpath.local(path, windows=False, exists=lambda p: p in there)


def test_own_paths_stay_as_they_are():
    assert windows(r"C:\work\repo") == r"C:\work\repo"
    assert windows(r"\\wsl.localhost\Ubuntu\home\ann") == r"\\wsl.localhost\Ubuntu\home\ann"
    assert posix("/home/ann/repo") == "/home/ann/repo"


def test_windows_service_reads_a_wsl_mount_as_a_drive():
    assert windows("/mnt/c/work/repo") == r"C:\work\repo"
    assert windows("/mnt/d") == "D:\\"


def test_windows_service_finds_the_distro_that_has_the_path():
    there = {r"\\wsl.localhost\Debian\home\ann\repo"}
    assert windows("/home/ann/repo", distros=("Ubuntu", "Debian"), there=there) == \
        r"\\wsl.localhost\Debian\home\ann\repo"
    assert windows("/home/ann/repo", distros=("Ubuntu",), there=there) is None
    assert windows("/home/ann/repo") is None


def test_posix_service_reads_a_windows_drive_under_mnt():
    assert posix(r"C:\work\repo", there={"/mnt/c/work/repo"}) == "/mnt/c/work/repo"
    assert posix("C:/work/repo", there={"/mnt/c/work/repo"}) == "/mnt/c/work/repo"
    assert posix(r"C:\work\repo") is None


def test_not_a_path_is_none():
    for value in (None, 5, "", "   ", "a\0b", "${cwd}"):
        assert windows(value) is None and posix(value) is None
```

- [ ] **Step 2: Написать модуль**

`amemo/agents/hostpath.py`:

```python
"""Путь из события Claude Code → путь, который читает этот процесс.

Плагин amemo обращается к службе по адресу, поэтому Claude Code и служба бывают в разных системах одной машины:
Claude Code в WSL, служба в Windows — или наоборот. Пути в событии хука (cwd, transcript_path) — системы клиента.

- служба в Windows: `/mnt/c/…` → `C:\\…`; другой путь от корня → `\\\\wsl.localhost\\<дистрибутив>\\…` у первого
  дистрибутива WSL, где такой путь есть (имена — из реестра, HKCU\\…\\Lxss);
- служба не в Windows: `C:\\…` или `C:/…` → `/mnt/c/…`, если он есть;
- свой путь возвращается как есть; не путь, пустая строка, неподставленное `${…}` — None; чужой путь, которого
  здесь нет, — None: хук тогда молчит о проекте и о работе в сессии.

Модуль ничего не пишет и не бросает."""
from __future__ import annotations

import os
import re
from typing import Callable

LXSS = r"Software\Microsoft\Windows\CurrentVersion\Lxss"
_DRIVE = re.compile(r"([A-Za-z]):[\\/](.*)", re.S)
_MNT = re.compile(r"/mnt/([a-z])(?:/(.*))?", re.S)


def wsl_distros() -> list[str]:
    """Имена дистрибутивов WSL этого пользователя Windows; не Windows или WSL нет — пусто."""
    try:
        import winreg
    except ImportError:
        return []
    names: list[str] = []
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, LXSS) as root:
            for index in range(winreg.QueryInfoKey(root)[0]):
                try:
                    with winreg.OpenKey(root, winreg.EnumKey(root, index)) as key:
                        names.append(str(winreg.QueryValueEx(key, "DistributionName")[0]))
                except OSError:
                    continue
    except OSError:
        return []
    return names


def local(path, *, windows: bool | None = None, distros: Callable[[], list[str]] = wsl_distros,
          exists: Callable[[str], bool] = os.path.exists) -> str | None:
    """Путь клиента как путь этого процесса или None (см. описание модуля)."""
    if not isinstance(path, str) or not path.strip() or "\0" in path or path.startswith("${"):
        return None
    if os.name == "nt" if windows is None else windows:
        if not path.startswith("/"):
            return path
        mount = _MNT.fullmatch(path)
        if mount:
            return f"{mount.group(1).upper()}:\\" + (mount.group(2) or "").replace("/", "\\")
        tail = path.replace("/", "\\")
        for name in distros():
            candidate = f"\\\\wsl.localhost\\{name}{tail}"
            if exists(candidate):
                return candidate
        return None
    drive = _DRIVE.fullmatch(path)
    if drive:
        candidate = f"/mnt/{drive.group(1).lower()}/" + drive.group(2).replace("\\", "/")
        return candidate if exists(candidate) else None
    return path
```

- [ ] **Step 3: Закоммитить и проверить в CI**

```bash
git add amemo/agents/hostpath.py tests/test_hostpath.py
git commit -m "feat(agents): translate hook paths between WSL and Windows"
git push
gh pr checks --watch
```

Expected: `ci` зелёный; в логе pytest — `tests/test_hostpath.py` 5 passed.

---

### Task 2: Ответ хука для инструмента

**Files:**
- Create: `amemo/agents/hook_tool.py`
- Test: `tests/test_hook_tool.py`

Модуль собирает текст из готовых функций `amemo/agents/hooks.py`: `session_start(conn, cwd, env)`, `prompt_submit(conn, prompt, session, env)`, `stop(data, env)`, `_mark_reminded(env, session, kind)` (метка «уже отдавал» в `AMEMO_STATE/hooks/<kind>-<session>`), `log(env, event, message)`.

- [ ] **Step 1: Написать тесты**

`tests/test_hook_tool.py`:

```python
"""Ответ хука для инструмента amemo_hook (amemo/agents/hook_tool.py) на настоящей базе."""
import json

import pytest

from amemo import db
from amemo.agents import hook_tool, hooks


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


def test_first_prompt_of_a_session_carries_the_session_start_text_once(kb, env):
    data = {"session_id": "s-1", "cwd": "/nowhere", "prompt": "привет"}
    first = hook_tool.answer(kb, "UserPromptSubmit", data, env)
    assert first["hookSpecificOutput"]["hookEventName"] == "UserPromptSubmit"
    assert hooks.REMINDER[0] in text(first)
    assert hook_tool.answer(kb, "UserPromptSubmit", data, env) == {}
    other = hook_tool.answer(kb, "UserPromptSubmit", {**data, "session_id": "s-2"}, env)
    assert hooks.REMINDER[0] in text(other)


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
```

- [ ] **Step 2: Написать модуль**

`amemo/agents/hook_tool.py`:

```python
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
- значения приходят подстановкой `${поле}` из входа события: неподставленное `${…}` и пустая строка — как нет
  значения; stop_hook_active приходит и строкой «true».

Любой сбой — {} и строка в hooks.log: ошибка инструмента показалась бы пользователю ошибкой хука."""
from __future__ import annotations

import os
from typing import Iterable, Mapping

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


def _start(conn, data: Mapping, env: Mapping[str, str]) -> str:
    return hooks.session_start(conn, hostpath.local(_value(data, "cwd")), env)


def _text(conn, event: str, data: Mapping, env: Mapping[str, str], opened: Iterable[str]) -> str:
    session = _session(data)
    if event == "SessionStart":
        parts = [_start(conn, data, env)]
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
            parts.append(_start(conn, data, env))
        parts.append(hooks.prompt_submit(conn, _value(data, "prompt"), session, env))
        return "\n\n".join(part for part in parts if part)
    if event == "Stop":
        active = _value(data, "stop_hook_active")
        return hooks.stop({"session_id": session, "stop_hook_active": active is True or str(active).lower() == "true",
                           "transcript_path": hostpath.local(_value(data, "transcript_path"))}, env)
    return ""


def answer(conn, event: str, data: Mapping, env: Mapping[str, str], *, opened: Iterable[str] = ()) -> dict:
    """Ответ хука event на вход data (поля события) по соединению conn; opened — ссылки на записи, которые эта
    сессия MCP открывала. Не бросает."""
    try:
        conn.execute(f"SET statement_timeout = {int(hooks.STATEMENT_TIMEOUT_MS)}")
        try:
            text = _text(conn, event, data, env, opened)
        finally:
            conn.execute("RESET statement_timeout")
    except Exception as exc:              # noqa: BLE001 — хук не показывает агенту ошибку ни при каком сбое
        hooks.log(env, event, f"{type(exc).__name__}: {exc}")
        return {}
    if not text:
        return {}
    return {"hookSpecificOutput": {"hookEventName": event, "additionalContext": text}}
```

- [ ] **Step 3: Закоммитить и проверить в CI**

```bash
git add amemo/agents/hook_tool.py tests/test_hook_tool.py
git commit -m "feat(agents): answer Claude Code hooks for the MCP hook tool"
git push
gh pr checks --watch
```

Expected: `ci` зелёный; `tests/test_hook_tool.py` 7 passed на каждой базе из `TEST_DSNS`.

Если `test_first_prompt…` падает из-за того, что вторая подсказка не пуста (запрос «привет» дал строку `TOPIC`), заменить в тестах запрос на `"zzz"`: проверяется только текст начала сессии.

---

### Task 3: Инструмент `amemo_hook` и память открытых записей

**Files:**
- Modify: `amemo/service/mcp.py` — класс `Runtime` (строка ~120), инструмент `amemo_get` (~353), список `TOOLS` (~735), `INSTRUCTIONS` (~71)
- Test: `tests/test_mcp.py`

- [ ] **Step 1: Написать тесты**

В `tests/test_mcp.py` в `test_tools_list_matches_spec` заменить `assert len(mcp.TOOLS) == 33` на:

```python
        assert len(mcp.TOOLS) == 34
```

В конец `tests/test_mcp.py` добавить (фикстуры `env`, `base` и функции `connect`, `call`, `sync` в файле уже есть):

```python
# --- amemo_hook: хуки плагина идут через сервер MCP ---

def test_hook_tool_starts_the_session_once_and_lists_opened_records_after_compaction(env, base):
    from amemo.agents import hook_tool, hooks

    async def main():
        async with connect(env) as client:
            err, first = await call(client, "amemo_hook", event="UserPromptSubmit", session_id="s-1", prompt="zzz")
            assert not err and hooks.REMINDER[0] in first["hookSpecificOutput"]["additionalContext"]
            err, again = await call(client, "amemo_hook", event="UserPromptSubmit", session_id="s-1", prompt="zzz")
            assert not err and again == {}

            _, found = await call(client, "amemo_search", query="кронштейн")
            _, got = await call(client, "amemo_get", refs=[found["items"][0]["ref"]])
            opened = got["records"][0]["ref"]
            err, after = await call(client, "amemo_hook", event="SessionStart", session_id="s-1", source="compact")
            context = after["hookSpecificOutput"]["additionalContext"]
            assert not err and opened in context and hook_tool.COMPACTED in context

            err, unknown = await call(client, "amemo_hook", event="PreCompact", session_id="s-1")
            assert not err and unknown == {}
    sync(main)


def test_hook_tool_answer_is_one_text_block_with_the_hook_json(env, base):
    async def main():
        async with connect(env) as client:
            result = await client.call_tool("amemo_hook", {"event": "UserPromptSubmit", "session_id": "s-2",
                                                           "prompt": "zzz"})
            assert len(result.content) == 1 and result.content[0].type == "text"
            assert json.loads(result.content[0].text) == result.structured_content
    sync(main)
```

- [ ] **Step 2: Память открытых записей в `Runtime`**

В `amemo/service/mcp.py` рядом с константой `SESSIONS_KEPT` добавить:

```python
OPENED_KEPT = 64              # ссылок на открытые записи на сессию: хук после сжатия называет последние
```

В `Runtime.__init__` после `self._lock = threading.Lock()` добавить:

```python
        self._opened: collections.OrderedDict[str, list[str]] = collections.OrderedDict()
```

В класс `Runtime` после метода `activity` добавить:

```python
    def note_opened(self, session: str, refs: list[str]) -> None:
        """Запомнить, что сессия открывала записи refs (amemo_get): хук после сжатия назовёт их агенту."""
        with self._lock:
            kept = [ref for ref in self._opened.get(session, []) if ref not in refs] + list(refs)
            self._opened[session] = kept[-OPENED_KEPT:]
            self._opened.move_to_end(session)
            while len(self._opened) > SESSIONS_KEPT:
                self._opened.popitem(last=False)

    def opened(self, session: str) -> list[str]:
        with self._lock:
            return list(self._opened.get(session, []))
```

- [ ] **Step 3: `amemo_get` запоминает открытое**

В `amemo_get` после строки `visits = [(record["ref"], record["revision"]) for record in out if record["target"] == "atom"]` добавить:

```python
            runtime.note_opened(caller.session, [ref for ref, _ in visits])
```

- [ ] **Step 4: Инструмент `amemo_hook`**

В начало `amemo/service/mcp.py` к импортам пакета добавить:

```python
from ..agents import hook_tool
```

После определения `amemo_get` (перед `amemo_card`) добавить:

```python
    @server.tool(annotations=READ, description=(
        "Служебный: ответ хука Claude Code; его вызывает плагин amemo, агенту он не нужен. / Internal: answers the "
        "Claude Code hooks of the amemo plugin; agents do not call it."))
    async def amemo_hook(
            event: Annotated[str, Field(description="SessionStart | UserPromptSubmit | Stop")],
            ctx: Context,
            session_id: Annotated[str | None, Field(description="session_id события")] = None,
            cwd: Annotated[str | None, Field(description="cwd события")] = None,
            prompt: Annotated[str | None, Field(description="prompt события UserPromptSubmit")] = None,
            source: Annotated[str | None, Field(description="source события SessionStart")] = None,
            transcript_path: Annotated[str | None, Field(description="transcript_path события Stop")] = None,
            stop_hook_active: Annotated[str | bool | None, Field(description="stop_hook_active события Stop")] = None,
    ) -> CallToolResult:
        data = {"session_id": session_id, "cwd": cwd, "prompt": prompt, "source": source,
                "transcript_path": transcript_path, "stop_hook_active": stop_hook_active}
        return await call(ctx, lambda conn, caller: hook_tool.answer(
            conn, event, data, hook_tool.environ(runtime.settings), opened=runtime.opened(caller.session)))
```

В кортеж `TOOLS` добавить `"amemo_hook"` последним элементом.

- [ ] **Step 5: Просьба в указаниях сервера**

Сразу после определения `INSTRUCTIONS` добавить:

```python
INSTRUCTIONS += (" When the conversation is compacted, keep unsaved findings and the atm: references of records "
                 "that helped in the summary.")
```

Проверить, что тесты не сверяют полный текст указаний:

```bash
grep -rn "INSTRUCTIONS" tests/
```

Expected: либо пусто, либо сравнение с `mcp.INSTRUCTIONS` (менять нечего). Если есть сравнение с текстом в кавычках — дописать в него эту строку.

- [ ] **Step 6: Найти другие упоминания числа инструментов**

```bash
grep -rn "33 tools\|33 инструмент\|== 33" amemo tests docs README.md README.ru.md
```

Expected: только уже исправленная строка в `tests/test_mcp.py`. Остальные найденные места исправить на 34.

- [ ] **Step 7: Закоммитить и проверить в CI**

```bash
git add amemo/service/mcp.py tests/test_mcp.py
git commit -m "feat(mcp): amemo_hook tool answers plugin hooks; remember records a session opened"
git push
gh pr checks --watch
```

Expected: `ci` зелёный, включая `test_tools_list_matches_spec` и два новых теста.

---

### Task 4: Плагин без путей машины

**Files:**
- Modify: `amemo/agents/cowork.py` — описание модуля, импорты, `plugin_files`, `plugin_texts`, `build`; удалить `_uv_cache`, `ephemeral`
- Modify: `amemo/agents/plugin/commands/status.md`
- Test: `tests/test_cowork_plugin.py`

- [ ] **Step 1: Обновить тесты**

В `tests/test_cowork_plugin.py`:

1. В `test_build_writes_a_plugin_zip_with_manifest_server_and_skills` заменить строку с `assert f"`{install.show(install.amemo_command(env)[0])} doctor`" in files["commands/status.md"]` на:

```python
    assert "`amemo doctor`" in files["commands/status.md"] and "AMEMO_URL" in files["commands/status.md"]
```

2. В том же тесте заменить блок от `server = json.loads(files[".mcp.json"])…` до `assert install.is_our_hook(groups[0]["hooks"][0])` включительно на:

```python
    server = json.loads(files[".mcp.json"])["mcpServers"]["amemo"]
    assert server == {"type": "http", "url": "${AMEMO_URL:-http://127.0.0.1:8767}/mcp",
                      "headers": {"X-Amemo-Agent": "model:cowork"}}
    for name in platforms.SKILLS:
        assert files[f"skills/{name}/SKILL.md"] == install.skill_text(name)
    # хуки — вызовы инструмента сервера MCP плагина: программа не запускается; PreCompact плагин не передаёт
    hooks = json.loads(files["hooks/hooks.json"])["hooks"]
    assert set(hooks) == {"SessionStart", "UserPromptSubmit", "Stop"}
    common = {"session_id": "${session_id}", "cwd": "${cwd}"}
    inputs = {"SessionStart": {"source": "${source}"}, "UserPromptSubmit": {"prompt": "${prompt}"},
              "Stop": {"transcript_path": "${transcript_path}", "stop_hook_active": "${stop_hook_active}"}}
    for event, groups in hooks.items():
        assert groups == [{"hooks": [{"type": "mcp_tool", "server": "plugin:amemo:amemo", "tool": "amemo_hook",
                                      "input": {"event": event, **common, **inputs[event]},
                                      "timeout": platforms.HOOK_TIMEOUT}]}]
```

3. В `test_rebuild_is_stable_and_byte_identical` заменить последнюю строку на:

```python
    assert cowork.zip_bytes(cowork.plugin_files()) == first
```

4. Удалить целиком тесты `test_amemo_from_a_temporary_environment_is_refused` и `test_plugin_uses_the_launcher_of_the_windows_app`: путь к команде в плагин больше не попадает.

5. Добавить после `test_rebuild_is_stable_and_byte_identical`:

```python
def test_plugin_holds_no_path_of_this_machine(home, env, tmp_path):
    launcher = tmp_path / "Local App" / "amemo" / "bin" / "amemo.exe"
    launcher.parent.mkdir(parents=True)
    launcher.write_text("")
    plain = cowork.plugin_files()
    assert cowork.build({**env, "AMEMO_LAUNCHER": str(launcher)}).action == "создан"
    files = read_zip(home / cowork.FILENAME)
    assert files == plain                                     # сборка не зависит от машины
    for name, body in files.items():
        assert str(tmp_path) not in body and "amemo.exe" not in body and '"command"' not in body, name


def test_build_works_without_amemo_in_path(home):
    report = cowork.build({"HOME": str(home), "USERPROFILE": str(home), "PATH": ""})
    assert report.action == "создан" and report.to_json()["command"] is None
```

Если `test_cowork_cli_formats_actions_and_warnings` или `test_cli_install_and_uninstall_cowork` сверяют поле `command` с путём — ожидать `None`.

- [ ] **Step 2: Текст команды `/amemo:status`**

В `amemo/agents/plugin/commands/status.md` заменить пункт 1:

```markdown
1. Run `amemo doctor` in the terminal. If a terminal is not available here, or the command is missing, call
   `amemo_search` with the query `amemo` instead and read `semantic` and `embedding_coverage` from the result.
```

И добавить в конец файла:

```markdown

If the `amemo_*` tools are missing, the amemo app is not running or listens on another address. Tell the user to
start amemo, or to set the `AMEMO_URL` environment variable (default `http://127.0.0.1:8767`) and restart the
agent. In WSL with NAT networking `127.0.0.1` is not the Windows host: `AMEMO_URL` must hold the host address.
```

- [ ] **Step 3: Сборка плагина**

В `amemo/agents/cowork.py`:

Заменить в описании модуля абзацы про `.mcp.json`, `hooks/hooks.json` и абзац «Команда amemo — запускатель…» на:

```python
- .mcp.json — сервер MCP `amemo` по адресу: `${AMEMO_URL:-http://127.0.0.1:8767}/mcp` с заголовком
  X-Amemo-Agent: model:cowork. Плагин не запускает программу и не хранит путей машины: он синхронизируется через
  аккаунт на все машины человека (Windows и WSL), и путь одной из них на другой не существует. Служба amemo
  должна работать на этой машине (приложение или `amemo serve`); в облачной сессии и в чате на claude.ai её нет;
- hooks/hooks.json — хуки SessionStart, UserPromptSubmit и Stop вида mcp_tool: вызов инструмента amemo_hook
  сервера `plugin:amemo:amemo` (amemo/agents/hook_tool.py). SessionStart при запуске сессии Claude Code у таких
  хуков пропускает — текст начала сессии приходит с первым запросом. PreCompact плагин не передаёт: указания к
  сводке сжатия берутся только из stdout хука-команды;
```

Обновить дату сверки и константы:

```python
FORMAT = "claude-plugin/2026-12-13"
DOCS = ("https://claude.com/docs/plugins/build", "https://claude.com/docs/plugins/platform-support",
        "https://code.claude.com/docs/en/plugins-reference", "https://code.claude.com/docs/en/hooks",
        "https://code.claude.com/docs/en/mcp")
```

После константы `HOMEPAGE` добавить:

```python
URL_VAR = "AMEMO_URL"
SERVER_URL = "${%s:-http://127.0.0.1:%d}/mcp" % (URL_VAR, DEFAULT_PORT)
PLUGIN_SERVER = f"plugin:{NAME}:{SERVER}"       # имя сервера плагина для хуков mcp_tool
HOOK_TOOL = "amemo_hook"
# поля события, которые хук передаёт инструменту (подстановка ${поле} из входа события)
HOOK_INPUTS = {"SessionStart": {"source": "${source}"},
               "UserPromptSubmit": {"prompt": "${prompt}"},
               "Stop": {"transcript_path": "${transcript_path}", "stop_hook_active": "${stop_hook_active}"}}
```

Импорты привести к виду (убрать `sys`, `amemo_command`, `hook_handler`, `mcp_entry`, `ALL_EVENTS`; добавить `DEFAULT_PORT`, `HOOK_TIMEOUT`):

```python
from .. import __version__
from ..portable import home
from ..settings import DEFAULT_PORT
from .install import InstallError, action_label, show, skill_text
from .platforms import HOOK_TIMEOUT, SERVER, SKILLS
```

Заменить `plugin_files` и `plugin_texts`:

```python
def server_entry() -> dict:
    return {"type": "http", "url": SERVER_URL, "headers": {"X-Amemo-Agent": f"model:{MODEL}"}}


def hook_entry(event: str) -> dict:
    return {"type": "mcp_tool", "server": PLUGIN_SERVER, "tool": HOOK_TOOL,
            "input": {"event": event, "session_id": "${session_id}", "cwd": "${cwd}", **HOOK_INPUTS[event]},
            "timeout": HOOK_TIMEOUT}


def plugin_files() -> dict[str, str]:
    """Файлы плагина: путь в zip → текст. От машины сборки не зависят."""
    hooks = {event: [{"hooks": [hook_entry(event)]}] for event in HOOK_INPUTS}
    files = {".claude-plugin/plugin.json": _json(manifest()),
             ".mcp.json": _json({"mcpServers": {SERVER: server_entry()}}),
             "hooks/hooks.json": _json({"hooks": hooks})}
    for name in SKILLS:
        files[f"skills/{name}/SKILL.md"] = skill_text(name)
    files.update(plugin_texts())
    return files


PLUGIN_PARTS = ("commands", "agents")       # commands/ИМЯ.md — команда /amemo:ИМЯ; agents/ИМЯ.md — помощник amemo:ИМЯ


def plugin_texts() -> dict[str, str]:
    """Команды и помощники плагина (amemo/agents/plugin): путь в zip → текст."""
    root = resources.files("amemo") / "agents" / "plugin"
    files = {}
    for part in PLUGIN_PARTS:
        for item in sorted((root / part).iterdir(), key=lambda entry: entry.name):
            if item.name.endswith(".md"):
                files[f"{part}/{item.name}"] = item.read_text(encoding="utf-8")
    return files
```

Удалить функции `_uv_cache` и `ephemeral`.

В `build` заменить строки от `command, note = amemo_command(env)` до `if note: report.notes.append(note)` включительно на:

```python
    files = plugin_files()
    data = zip_bytes(files)
    report = PluginReport(path, dry_run, files=sorted(files))
```

и заменить второй элемент списка `report.notes += [...]` (про локальный сервер Cowork) на:

```python
                     f"The plugin reaches the amemo service on this computer at http://127.0.0.1:{DEFAULT_PORT}. "
                     f"Keep the amemo app running. Set {URL_VAR} if the service listens elsewhere. "
                     "Cloud sessions and claude.ai chat cannot reach it.",
```

Поле `command` у `PluginReport` остаётся (в JSON — `null`): его читают вызывающие `amemo install cowork --json`.

Проверить, что `{amemo}` больше нигде не подставляется:

```bash
grep -rn "{amemo}" amemo/
```

Expected: пусто.

- [ ] **Step 4: Закоммитить и проверить в CI**

```bash
git add amemo/agents/cowork.py amemo/agents/plugin/commands/status.md tests/test_cowork_plugin.py
git commit -m "fix(plugin): reach amemo over HTTP instead of launching amemo.exe"
git push
gh pr checks --watch
```

Expected: `ci` зелёный; `ruff` не находит неиспользуемых импортов в `cowork.py`.

---

### Task 5: `--unless-synced` узнаёт плагин с сервером по адресу

**Files:**
- Modify: `amemo/agents/install.py` — `synced_plugin` (~745), новая `_reachable` перед `_runnable` (~803)
- Test: `tests/test_install.py`

- [ ] **Step 1: Написать тест**

В `tests/test_install.py` после функции `synced` добавить:

```python
def test_synced_plugin_server_by_url_fits_any_machine(env):
    assert install._reachable({"type": "http", "url": "${AMEMO_URL:-http://127.0.0.1:8767}/mcp"}, env)
    assert not install._reachable({"type": "http", "url": "  "}, env)
    assert not install._reachable({"command": "/nowhere/amemo", "args": ["mcp"]}, env)
    assert not install._reachable(None, env) and not install._reachable({}, env)
```

- [ ] **Step 2: Реализация**

В `amemo/agents/install.py` перед `def _runnable` добавить:

```python
def _reachable(server, env: Mapping[str, str]) -> bool:
    """Сервер MCP плагина годится этой машине: по адресу (url) — всегда (плагин без путей машины, служба отвечает
    или нет — видно в агенте), по команде — только если команда здесь есть."""
    if not isinstance(server, dict):
        return False
    url = server.get("url")
    if isinstance(url, str):
        return bool(url.strip())
    return _runnable([str(server.get("command") or "")], env)
```

В `synced_plugin` заменить условие

```python
        if manifest.get("name") != "amemo" or not _runnable([str(server.get("command") or "")], env):
```

на

```python
        if manifest.get("name") != "amemo" or not _reachable(server, env):
```

и в описании функции заменить «Годится, только если его сервер MCP запускает команду, которая есть на этой машине: плагин, собранный на другом компьютере, ведёт к чужому пути.» на «Годится, если его сервер MCP задан адресом или запускает команду, которая есть на этой машине: старый плагин, собранный на другом компьютере, ведёт к чужому пути.»

- [ ] **Step 3: Закоммитить и проверить в CI**

```bash
git add amemo/agents/install.py tests/test_install.py
git commit -m "fix(install): accept the account plugin whose MCP server is a URL"
git push
gh pr checks --watch
```

Expected: `ci` зелёный.

---

### Task 6: Документация

**Files:**
- Modify: `docs/install-agent.md` — раздел про установку в агентов (строки ~270–300)

- [ ] **Step 1: Добавить абзац**

В `docs/install-agent.md` после абзаца, который начинается с «On native Windows the commands are the same.», добавить:

```markdown
**The account plugin (`amemo install cowork`)** launches nothing. Its MCP server is the running amemo service at
`http://127.0.0.1:8767/mcp`, and its hooks call the `amemo_hook` tool of that server. The same plugin file works
on Windows and in WSL, so keep the amemo app (or `amemo serve`) running.

- Another address or port: set the `AMEMO_URL` environment variable, for example `AMEMO_URL=http://127.0.0.1:9001`,
  and restart the agent.
- WSL: with `networkingMode=mirrored` in `.wslconfig` the default address works. With NAT networking, set
  `AMEMO_URL` to the Windows host address and start the service with `--host` on an address WSL can reach
  (a non-loopback address requires `AMEMO_TOKENS`).
- The plugin has three hooks: the first prompt of a session brings the session-start text, each prompt brings
  confident hits, and the end of an answer reminds the agent to save findings. It has no PreCompact hook. After a
  compaction the agent is told which records it opened in the session. A direct installation
  (`amemo install claude-code`) keeps all four hooks.
```

- [ ] **Step 2: Закоммитить**

```bash
git add docs/install-agent.md
git commit -m "docs(install): the account plugin connects over HTTP"
git push
gh pr checks --watch
```

Expected: `ci` и `commits` зелёные.

---

### Task 7: Проверка на машине и готовность PR

Автотесты не видят Claude Code. Эти проверки делает человек на Windows с WSL; результаты записываются в описание PR.

- [ ] **Step 1: Собрать плагин и проверить его состав**

На Windows, из ветки:

```bash
amemo install cowork --out ./amemo-plugin.zip
claude plugin validate ./amemo-plugin.zip
```

Expected: `validate` без ошибок. Если `validate` не принимает zip — распаковать и передать папку.

- [ ] **Step 2: Загрузить плагин в аккаунт**

Claude → Customize → Plugins → amemo → Remove, затем Add → Upload plugin → `amemo-plugin.zip`. Приложение amemo запущено.

- [ ] **Step 3: Сессия в WSL**

Запустить `claude` в папке репозитория внутри WSL. Проверить и записать:

1. Сообщения `SessionStart:startup hook failed` нет.
2. `/mcp` показывает сервер `plugin:amemo:amemo` подключённым.
3. После первого сообщения агент получил текст начала сессии: спросить «что тебе сказано про amemo в этом разговоре?» — в ответе есть правило «search amemo first».
4. Проект определился: в папке репозитория с проверенным атомом вида `project` в тексте начала сессии есть строка `Project atm:…`. Это проверяет перевод пути WSL → `\\wsl.localhost\…`.
5. Открыть запись через `amemo_get`, выполнить `/compact`, спросить «какие записи amemo ты открывал?» — агент называет ссылку.

- [ ] **Step 4: Сессия в Windows**

То же, что пункты 1–3 шага 3, в `claude` из PowerShell.

- [ ] **Step 5: Служба не запущена**

Закрыть приложение amemo, начать новую сессию, отправить сообщение. Записать дословно, что показывает Claude Code. Работа не должна блокироваться. Если на каждое сообщение появляется заметная ошибка хука — завести отдельную задачу и не выпускать плагин, пока не решено, как её скрыть.

- [ ] **Step 6: Что пришло в `stop_hook_active`**

В `%LOCALAPPDATA%`-папке состояния amemo (или `AMEMO_STATE`) открыть `hooks.log`: ошибок от события `Stop` быть не должно. Если инструмент получил нестроковое значение и вызов отклонён проверкой аргументов — убрать `stop_hook_active` из `HOOK_INPUTS` в `amemo/agents/cowork.py` и из теста: повтор напоминания и так ограничен меткой «раз за сессию».

- [ ] **Step 7: Снять статус черновика**

```bash
gh pr ready
```

Слияние и выпуск версии — по решению владельца.

---

## Самопроверка плана по спецификации

| Требование спецификации | Задача |
|-------------------------|--------|
| Сервер MCP по адресу с `AMEMO_URL` и заголовком агента | 4 |
| Хуки через `amemo_hook`, три события | 3, 4 |
| Текст начала сессии с первым запросом | 2, 3 |
| После сжатия — открытые записи и напоминание | 2, 3 |
| Просьба в `INSTRUCTIONS` | 3 |
| Перевод путей | 1, 2 |
| `commands/status.md` без пути машины | 4 |
| Сборке не нужен путь к amemo | 4 |
| `--unless-synced` узнаёт новый плагин | 5 |
| Описание `AMEMO_URL`, WSL | 4, 6 |
| Ручная проверка, служба не запущена | 7 |
| Прямая установка не меняется | код `install.py` для неё не трогается |
