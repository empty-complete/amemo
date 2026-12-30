"""Расход лимитов учётной записи у провайдеров хранителя: сколько процентов окна израсходовано и когда оно
обновится (строка состояния, как «Used» в Orca).

Только документированные и поддерживаемые пути; ни закрытых адресов, ни чужих токенов входа, ни разбора экрана.
Проверено 2026-12-14:
* Claude Code — `claude -p /usage --output-format stream-json --verbose`: сообщение assistant с отчётом /usage несёт
  usage_report.rate_limits.limits (SDKUsageReport, https://code.claude.com/docs/en/agent-sdk/typescript: «Structured
  form of the /usage report, carried as usage_report on the SDKAssistantMessage that delivers a /usage result»).
  Это местная команда: ход модели не идёт, токены не тратятся (num_turns 0, total_cost_usd 0).
* Codex (вход ChatGPT) — `codex app-server`, метод account/rateLimits/read (https://learn.chatgpt.com/docs/app-server:
  «account/rateLimits/read - fetch ChatGPT rate limits»); форма ответа — `codex app-server generate-json-schema`,
  GetAccountRateLimitsResponse: rateLimits.primary/secondary {usedPercent, windowDurationMins, resetsAt (секунды)}.
* OpenAI API и Claude с ключом — у API нет чтения лимита учётной записи: заголовки x-ratelimit-* и
  anthropic-ratelimit-* приходят только на ответ модели и говорят о минутной пропускной способности, не о лимите
  плана. Цифры нет.
* OpenCode — в https://opencode.ai/docs/cli/ нет команды, которая сообщает лимиты. Цифры нет.
"""
from __future__ import annotations

import json
import logging
import queue
import subprocess
import tempfile
import threading
import time
from concurrent.futures import Future, wait
from datetime import UTC, datetime

from ..maintenance import executors
from . import providers

log = logging.getLogger("amemo.agents")

TIMEOUT = 20                     # секунд на одно чтение у клиента
TTL = 300                        # секунд прочитанное считается свежим
WAIT = 3                         # секунд ответ ждёт всех вместе; кто не успел, дочитывается в своём потоке
FOLLOWED = 24 * 3600             # секунд после вопроса строки состояния лимит вправе прочитать и обход
SUPPORTED = ("claude-code", "codex")
_cache: dict = {}
_running: dict = {}              # начатые и не законченные чтения: (провайдер, вход клиента) → Future
_asked: float | None = None      # когда лимит спрашивала строка состояния
_guard = threading.Lock()


class UsageError(RuntimeError):
    """Клиент не дал отчёта: не запустился, не ответил в срок или ответил не по форме."""


def reset() -> None:
    """Забыть прочитанное (тесты; следующее чтение спросит клиента снова)."""
    global _asked
    _cache.clear()
    _running.clear()
    _asked = None


def asked() -> None:
    """Лимит спросила строка состояния."""
    global _asked
    _asked = time.monotonic()


def wanted() -> bool:
    """Человек следит за лимитом: чтение выключают на экране, и служба знает о нём только по вопросам строки
    состояния (вопрос «Расходов» при выключенной полосе не в счёт). Скрытое окно не спрашивает, поэтому срок — сутки, а
    не минуты."""
    return _asked is not None and time.monotonic() - _asked < FOLLOWED


def _iso(value) -> str | None:
    """Время сброса строкой ISO 8601 в UTC: из секунд эпохи или из строки ISO; иначе None."""
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return datetime.fromtimestamp(value, UTC).isoformat()
    if isinstance(value, str):
        try:
            return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(UTC).isoformat()
        except ValueError:
            return None
    return None


def _percent(value) -> int | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return max(0, min(100, round(value)))


def _env(p: providers.Provider, env) -> dict:
    from .chat import _client_env

    return _client_env(env, p.client)


# --- Claude Code -----------------------------------------------------------------------------------------------

CLAUDE_KINDS = {"session": "session", "weekly_all": "week", "weekly_scoped": "model"}


def claude_windows(lines: str) -> list[dict]:
    """Окна из вывода stream-json: usage_report.rate_limits.limits сообщения assistant. Строки другого вида
    пропускаются; нет отчёта — UsageError."""
    for line in lines.splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        report = event.get("usage_report") if isinstance(event, dict) else None
        if not isinstance(report, dict):
            continue
        limits = (report.get("rate_limits") or {}).get("limits")
        if not isinstance(limits, list):
            return []
        out = []
        for row in limits:
            if not isinstance(row, dict) or (percent := _percent(row.get("percent"))) is None:
                continue
            kind = CLAUDE_KINDS.get(row.get("kind"), "other")
            scope = ((row.get("scope") or {}).get("model") or {}).get("display_name")
            out.append({"kind": kind, "percent": percent, "resets_at": _iso(row.get("resets_at")),
                        "minutes": {"session": 300, "week": 10080}.get(kind),
                        "scope": scope if isinstance(scope, str) and scope else None})
        return out
    raise UsageError("Claude Code did not return a /usage report")


def _claude(p: providers.Provider, env) -> list[dict]:
    child = _env(p, env)
    argv = [p.executable, "-p", "/usage", "--output-format", "stream-json", "--verbose", "--setting-sources=",
            "--no-session-persistence", "--strict-mcp-config"]
    with tempfile.TemporaryDirectory(prefix="amemo-usage-") as tmp:
        try:
            res = subprocess.run(executors.command_line(argv, child), env=child, cwd=tmp, stdin=subprocess.DEVNULL,
                                 capture_output=True, timeout=TIMEOUT)
        except (OSError, subprocess.SubprocessError) as e:
            raise UsageError("Claude Code did not answer") from e
    return claude_windows(res.stdout.decode("utf-8", "replace"))


# --- Codex -----------------------------------------------------------------------------------------------------

def codex_windows(result: dict) -> list[dict]:
    """Окна из ответа account/rateLimits/read: rateLimits.primary и secondary."""
    limits = result.get("rateLimits") if isinstance(result, dict) else None
    if not isinstance(limits, dict):
        return []
    out = []
    for name in ("primary", "secondary"):
        w = limits.get(name)
        if not isinstance(w, dict) or (percent := _percent(w.get("usedPercent"))) is None:
            continue
        minutes = w.get("windowDurationMins")
        minutes = minutes if isinstance(minutes, int) and not isinstance(minutes, bool) else None
        kind = "session" if minutes is not None and minutes <= 24 * 60 else "week" if minutes else "other"
        out.append({"kind": kind, "percent": percent, "resets_at": _iso(w.get("resetsAt")), "minutes": minutes,
                    "scope": None})
    return out


def _codex(p: providers.Provider, env) -> list[dict]:
    """Рукопожатие app-server (initialize, затем initialized) и один account/rateLimits/read. Поток держим открытым до
    ответа: на конце ввода app-server выходит, не ответив."""
    child = _env(p, env)
    messages = [{"method": "initialize", "id": 0,
                 "params": {"clientInfo": {"name": "amemo", "title": "amemo", "version": "1"}}},
                {"method": "initialized", "params": {}},
                {"method": "account/rateLimits/read", "id": 1, "params": {"excludeResetCreditDetails": True}}]
    with tempfile.TemporaryDirectory(prefix="amemo-usage-") as tmp:
        try:
            proc = subprocess.Popen(executors.command_line([p.executable, "app-server"], child), env=child, cwd=tmp,
                                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        except OSError as e:
            raise UsageError("Codex did not start") from e
        lines: queue.Queue = queue.Queue()
        threading.Thread(target=lambda: [lines.put(x) for x in iter(proc.stdout.readline, b"")] + [lines.put(None)],
                         daemon=True).start()
        try:
            proc.stdin.write("".join(json.dumps(m) + "\n" for m in messages).encode())
            proc.stdin.flush()
            deadline = time.monotonic() + TIMEOUT
            while (left := deadline - time.monotonic()) > 0:
                try:
                    line = lines.get(timeout=left)
                except queue.Empty:
                    break
                if line is None:
                    break
                try:
                    answer = json.loads(line)
                except ValueError:
                    continue
                if isinstance(answer, dict) and answer.get("id") == 1:
                    if "result" not in answer:
                        raise UsageError("Codex refused the usage read")
                    return codex_windows(answer["result"])
            raise UsageError("Codex did not answer")
        except OSError as e:
            raise UsageError("Codex closed the connection") from e
        finally:
            proc.kill()
            proc.wait()


READERS = {"claude-code": _claude, "codex": _codex}


# --- Сводка ----------------------------------------------------------------------------------------------------

def _now() -> str:
    return datetime.now(UTC).isoformat()


def _entry(p: providers.Provider, state: str, last: dict | None = None) -> dict:
    """ProviderUsage без новых цифр: окна — прошлые, если их уже читали."""
    return {"provider": p.id, "name": p.name, "client": p.client, "state": state,
            "windows": last["windows"] if last else [], "read_at": last["read_at"] if last else None}


def _read(p: providers.Provider, account: dict, env, refresh: bool, system: bool) -> dict:
    key = (p.id, account.get("label"))
    hit = _cache.get(key)
    if p.client in SUPPORTED and system and account.get("state") == "unknown":     # промолчал уже на пробе входа
        return _entry(p, "unavailable", hit[1] if hit else None)
    if p.client not in SUPPORTED or account.get("state") != "signed_in" or not system:
        return _entry(p, "unsupported")
    if hit and time.monotonic() - hit[0] < (5 if refresh else TTL):
        return hit[1]
    try:
        value = {**_entry(p, "ok"), "windows": READERS[p.client](p, env), "read_at": _now()}
    except UsageError as e:
        log.info("usage of %s unavailable: %s", p.id, e)
        value = _entry(p, "unavailable", hit[1] if hit else None)
    _cache[key] = (time.monotonic(), value)
    return value


def _start(p: providers.Provider, env, refresh: bool, system: bool) -> Future:
    """Чтение одного провайдера — вход, затем расход — в своём потоке. Прошлое чтение ещё идёт — оно же: клиент,
    который молчит, не получает второй запрос. Поток кончается сам, по срокам клиента (TIMEOUT)."""
    key, job = (p.id, system), Future()

    def work() -> None:
        value = None
        try:
            row = providers.row(p, env)
            if row and row["installed"] and row["account"]["state"] in ("signed_in", "api_key", "unknown"):
                value = _read(p, row["account"], env, refresh, system)
        except Exception:
            log.exception("usage of %s failed", p.id)
            value = _entry(p, "unavailable")
        with _guard:
            if _running.get(key) is job:
                del _running[key]
        job.set_result(value)

    with _guard:
        if key in _running:
            return _running[key]
        threading.Thread(target=work, name=f"amemo-usage-{p.id}", daemon=True).start()
        _running[key] = job
    return job


def _reading(p: providers.Provider, system: bool) -> dict:
    """Клиент ещё не ответил: окна — прошлые, того входа, который был известен последним."""
    account = providers.known_account(p.id) if system else None
    hit = _cache.get((p.id, account.get("label"))) if account else None
    return _entry(p, "reading", hit[1] if hit else None)


def summary(env, *, refresh: bool = False, keyed: frozenset = frozenset(), patience: float | None = None) -> dict:
    """{providers: [ProviderUsage]} — по каждому установленному провайдеру, у которого есть вход: окна (вид, процент,
    время сброса), когда прочитано и состояние: ok, unsupported (поддерживаемого пути нет), unavailable (клиент не
    ответил; окна — прошлое прочитанное), reading (клиент ещё не ответил, окна — прошлые; спросить через несколько
    секунд). Провайдеры читаются разом, и ответ ждёт их не дольше WAIT секунд (или patience). Прочитанное
    живёт TTL секунд; refresh читает заново.

    env — окружение службы без закрытых переменных amemo (вход клиента на этом компьютере); keyed — провайдеры, у
    которых владелец выбрал учётную запись с ключом API: для них цифры нет (лимит ключа не читается)."""
    jobs = [(p, p.id not in keyed) for p in providers.REGISTRY]
    started = [_start(p, env, refresh, system) for p, system in jobs]
    wait(started, timeout=WAIT if patience is None else patience)
    rows = [job.result() if job.done() else _reading(p, system) for (p, system), job in zip(jobs, started)]
    return {"providers": [r for r in rows if r is not None]}
