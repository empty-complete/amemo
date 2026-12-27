"""Проверка amemo на Windows в CI (job windows в .github/workflows/ci.yml) — путь пользователя без WSL.

amemo — из PATH: колесо этой ветки, поставленное `uv tool install`; база — PostgreSQL с pgvector на этой же машине,
DSN — первый аргумент. Шаги — как в docs/install-agent.md: amemo init, amemo install claude-code (глобально),
amemo doctor; хуки запускаются так, как их запускает Claude Code (форма exec: command и args, без оболочки);
токены общей службы (два token create разом — замок файла); amemo serve: /health и поиск с токеном (журнал запросов);
копии: amemo backup create, create --snapshot и автобэкап, все — amemo backup verify (pg_dump и pg_restore 18 из
AMEMO_PG_BIN); первый запуск другого пользователя из этого автобэкапа — amemo setup --restore.
Клиенты агентов (claude, codex, opencode) через обёртки .cmd, как их ставит npm: те же командные строки, что у Каталиста,
доходят до программы без изменений (check_client_shims).

HOME намеренно указывает в другую папку: на Windows amemo и агенты живут в %USERPROFILE%.
"""
import json
import os
import shutil
import subprocess
import sys
import time
import tomllib
import urllib.request
from pathlib import Path

for stream in (sys.stdout, sys.stderr):
    stream.reconfigure(encoding="utf-8")         # кириллица в журнале CI: канал на Windows — в кодовой странице ANSI

DSN = sys.argv[1]
PROFILE = Path(os.environ["USERPROFILE"])
TMP = Path(os.environ["RUNNER_TEMP"])
PORT = 8767
EVENTS = {"SessionStart": {"source": "startup"}, "UserPromptSubmit": {"prompt": "проверка amemo на Windows"},
          "PreCompact": {"trigger": "manual", "custom_instructions": ""}}

AMEMO = shutil.which("amemo")
assert AMEMO and Path(AMEMO).suffix.lower() == ".exe", f"amemo в PATH: {AMEMO}"


def amemo(*args: str, env: dict | None = None) -> str:
    print("+ amemo", *args, flush=True)
    done = subprocess.run([AMEMO, *args], capture_output=True, text=True, encoding="utf-8", env=env)
    print(done.stdout, end="")
    print(done.stderr, end="", file=sys.stderr)
    assert done.returncode == 0, f"amemo {' '.join(args)}: код {done.returncode}"
    return done.stdout


def no_cr(path: Path) -> None:
    """Файл amemo записан с \\n, а не \\r\\n (os.open на Windows — текстовый режим без O_BINARY)."""
    assert b"\r" not in path.read_bytes(), f"{path}: в файле \\r"


def check_init() -> None:
    print(amemo("--version"))
    amemo("init", "--dsn", DSN)
    config = PROFILE / ".config" / "amemo" / "amemo.toml"
    assert config.is_file(), config
    no_cr(config)
    assert tomllib.loads(config.read_text(encoding="utf-8"))["dsn"] == DSN


def check_install() -> list[dict]:
    amemo("install", "claude-code")
    user = json.loads((PROFILE / ".claude.json").read_text(encoding="utf-8"))
    server = user["mcpServers"]["amemo"]
    assert Path(server["command"]).is_file() and server["args"][-3:] == ["mcp", "--agent", "model:claude-code"], server
    settings = json.loads((PROFILE / ".claude" / "settings.json").read_text(encoding="utf-8"))
    handlers = []
    for event in EVENTS:
        (group,) = settings["hooks"][event]
        (handler,) = group["hooks"]
        assert handler["args"] == ["hook", event] and Path(handler["command"]).is_file(), handler
        handlers.append(handler)
    for name in ("amemo-remember", "amemo-answer", "amemo-verify"):
        assert (PROFILE / ".claude" / "skills" / name / "SKILL.md").is_file(), name
    return handlers


def check_doctor() -> None:
    amemo("doctor")
    checks = {c["name"]: c for c in json.loads(amemo("doctor", "--json"))["checks"]}
    for name in ("база", "миграции", "id базы", "хранилище", "агент claude-code"):
        assert checks.get(name, {}).get("status") == "ok", (name, checks.get(name))


def check_hooks(handlers: list[dict]) -> None:
    """Хук — как у Claude Code: программа с аргументами без оболочки, JSON события на stdin, CLAUDECODE=1."""
    env = {**os.environ, "CLAUDECODE": "1"}
    for handler in handlers:
        event = handler["args"][-1]
        payload = {"session_id": "ci", "transcript_path": "", "cwd": str(TMP), "hook_event_name": event,
                   **EVENTS[event]}
        done = subprocess.run([handler["command"], *handler["args"]], input=json.dumps(payload).encode("utf-8"),
                              capture_output=True, env=env, timeout=60)
        out = done.stdout.decode("utf-8")
        print(f"hook {event}: код {done.returncode}, {len(out)} знаков", flush=True)
        assert done.returncode == 0, done.stderr.decode("utf-8", "replace")
        if out.strip() and event != "PreCompact":
            assert json.loads(out)["hookSpecificOutput"]["hookEventName"] == event
    log = PROFILE / ".local" / "state" / "amemo" / "hooks.log"
    lines = log.read_text(encoding="utf-8").splitlines() if log.exists() else []
    print("hooks.log:", *lines, sep="\n  ")
    # холодный запуск на машине CI может не уложиться в бюджет — это не сбой; всё прочее в журнале — сбой
    assert all("бюджет" in line for line in lines), lines


def check_tokens() -> tuple[Path, str]:
    tokens = TMP / "amemo-tokens.toml"
    token = json.loads(amemo("token", "create", "person:ci", "--file", str(tokens), "--json"))["token"]
    # два create разом: второй ждёт замка первого и дописывает, а не теряет его запись
    both = [subprocess.Popen([AMEMO, "token", "create", f"model:ci-{i}", "--read-only", "--file", str(tokens)],
                             stdout=subprocess.DEVNULL) for i in (1, 2)]
    assert [p.wait(timeout=60) for p in both] == [0, 0]
    listed = json.loads(amemo("token", "list", "--file", str(tokens), "--json"))
    agents = sorted(t["agent"] for t in listed)
    assert agents == ["model:ci-1", "model:ci-2", "person:ci"], agents
    no_cr(tokens)
    return tokens, token


def get(path: str, token: str | None = None) -> tuple[int, bytes]:
    request = urllib.request.Request(f"http://127.0.0.1:{PORT}{path}")
    if token:
        request.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(request, timeout=10) as response:
        return response.status, response.read()


def check_serve(tokens: Path, token: str) -> None:
    env = {**os.environ, "AMEMO_TOKENS": str(tokens)}
    log = open(TMP / "amemo-serve.log", "wb")
    service = subprocess.Popen([AMEMO, "serve", "--port", str(PORT)], env=env, stdout=log, stderr=subprocess.STDOUT)
    try:
        deadline = time.monotonic() + 90
        while True:
            try:
                status, body = get("/health")
                break
            except OSError:
                assert service.poll() is None, "amemo serve вышла"
                assert time.monotonic() < deadline, "/health не ответил за 90 с"
                time.sleep(1)
        print("/health:", status, body.decode("utf-8"))
        assert status == 200
        status, body = get("/api/v1/search?q=%D0%BF%D1%80%D0%BE%D0%B2%D0%B5%D1%80%D0%BA%D0%B0", token)
        assert status == 200, body
        journal = PROFILE / ".local" / "state" / "amemo" / "queries.jsonl"
        assert journal.is_file(), journal
        no_cr(journal)
        assert json.loads(journal.read_text(encoding="utf-8").splitlines()[-1])["query"] == "проверка"
    finally:
        service.terminate()
        service.wait(timeout=30)
        log.close()
        print((TMP / "amemo-serve.log").read_text(encoding="utf-8", errors="replace"))


def check_backup() -> None:
    """Дамп и полный снимок; verify восстанавливает каждую копию во временную базу (роль с CREATEDB) и ищет."""
    dump = json.loads(amemo("backup", "create", "--json"))
    snapshot = json.loads(amemo("backup", "create", "--snapshot", "--json"))
    for source in (dump["manifest"], snapshot["path"]):
        assert Path(source).exists(), source
        amemo("backup", "verify", source)


def check_autobackup() -> None:
    """Две копии автобэкапа (amemo/autobackup.py) в папке с пробелом и кириллицей; verify из этой папки: такой дамп
    pg_restore читает из stdin."""
    import psycopg

    from amemo import autobackup, settings

    chosen = TMP / "Бэкапы amemo"
    chosen.mkdir()
    with psycopg.connect(DSN) as conn:
        base_id = conn.execute("SELECT value FROM meta WHERE key = 'base_id'").fetchone()[0]
    backup = autobackup.Autobackup(settings.load, base_id)
    backup.save(folder=str(chosen))
    for _ in range(2):
        backup.press()
        backup.look()
        backup.run.thread.join(300)
        view = backup.view()
        assert (view["state"], view["reason"]) == ("idle", None) and view["last"], view
    assert len(list(chosen.glob("amemo-*/*.json"))) == 2 and not list(chosen.rglob("*.tmp"))
    amemo("backup", "verify", str(chosen))


def check_restore() -> None:
    """Кристалл начинается с этих копий на компьютере с другим именем пользователя: база и человек — из копии, новый
    автобэкап пойдёт в ту же папку, а сама она только читается."""
    from amemo.settings import PERSON

    chosen, new = TMP / "Бэкапы amemo", TMP / "restored"
    before = {p: p.stat().st_mtime_ns for p in chosen.rglob("*")}
    copy = json.loads(max(chosen.glob("amemo-*/*.json")).read_text(encoding="utf-8"))
    env = os.environ | {"AMEMO_CONFIG": str(new / "amemo.toml"), "LOGNAME": "boris", "USERNAME": "boris"}
    done = json.loads(amemo("setup", "--pg-bin", os.environ["AMEMO_PG_BIN"], "--data", str(new / "amemo-data"),
                            "--restore", str(chosen), "--no-auto-update", "--json", env=env))
    amemo("pg", "stop", env=env)
    agent = tomllib.loads((new / "amemo.toml").read_text(encoding="utf-8")).get("agent")
    assert done["base_id"] == copy["base_id"] and agent == copy["agent"] and PERSON.fullmatch(agent), (done, agent)
    backup = json.loads((new / "amemo-data" / "state" / "autobackup.json").read_text(encoding="utf-8"))
    assert backup["on"] and Path(backup["folder"]) == chosen, backup
    assert {p: p.stat().st_mtime_ns for p in chosen.rglob("*")} == before


ECHO_PY = """import json, sys
stdin = sys.stdin.buffer.read().decode("utf-8")
print(json.dumps({"type": "result", "subtype": "success", "is_error": False, "result": "OK", "args": sys.argv[1:],
                  "stdin": stdin, "modelUsage": {"claude-opus-5-5": {"canonicalModel": "claude-opus-5-5"}}}))
"""
ECHO_JS = """let s = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { s += d; });
process.stdin.on("end", () => process.stdout.write(JSON.stringify({type: "result", subtype: "success",
  is_error: false, result: "OK", args: process.argv.slice(2), stdin: s,
  modelUsage: {"claude-opus-5-5": {canonicalModel: "claude-opus-5-5"}}})));
"""
# the shim npm (cmd-shim) writes for a package bin
NPM_SHIM = "\r\n".join([
    "@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0", "",
    'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ") ELSE (", '  SET "_prog=node"',
    "  SET PATHEXT=%PATHEXT:;.JS;=;%", ")", "",
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\fake-cli\\cli.js" %*',
    ""])
PROMPT = 'Проверка: "кавычки" & 100% ^ | < >\nвторая строка'


def _echoed(argv: list[str], env: dict, work: Path, label: str) -> dict:
    from amemo.maintenance import executors
    res = executors.spawn(argv, env=env, timeout=60, cwd=work, input_text=PROMPT)
    assert res.state == "done", f"{label}: {res.reason}, код {res.exit_code}: {res.tail}"
    out = json.loads(res.stdout)
    assert out["args"] == argv[1:], f"{label}: дошло {out['args']!r}, ждали {argv[1:]!r}"
    assert out["stdin"] == PROMPT, f"{label}: stdin {out['stdin']!r}"
    print(f"{label}: аргументы и stdin дошли без изменений", flush=True)
    return out


def check_client_shims() -> None:
    """Каталист запускает claude, codex и opencode. На Windows npm ставит их обёртками .cmd, а cmd.exe переразбирает
    аргументы (пустые строки, кавычки, %, переводы строк). Две обёртки: обычная .cmd, которую amemo не разворачивает
    (идёт через cmd.exe), и обёртка npm, которую amemo заменяет на node.exe со скриптом. Заглушки печатают полученные
    аргументы и stdin; сверяются те же командные строки, что у выбора модели, чата Каталиста и фонового прохода."""
    from amemo.agents import chat, opencode, providers
    from amemo.maintenance import executors

    root = TMP / "client-shims"
    plain, npm, work = root / "plain", root / "npm", root / "work"
    for folder in (plain, npm / "node_modules" / "fake-cli", work):
        folder.mkdir(parents=True, exist_ok=True)
    echo = root / "echo_args.py"
    echo.write_text(ECHO_PY, encoding="utf-8")
    for name in ("claude", "codex", "opencode"):
        (plain / f"{name}.cmd").write_bytes(f'@"{sys.executable}" "{echo}" %*\r\n'.encode())
    (npm / "node_modules" / "fake-cli" / "cli.js").write_text(ECHO_JS, encoding="utf-8")
    (npm / "claude.cmd").write_bytes(NPM_SHIM.encode())
    mcp = executors.empty_mcp_config(work)
    turn = executors.claude_turn_argv("claude", model="opus", mcp_config=mcp)

    env = {**os.environ, "PATH": f"{plain}{os.pathsep}{os.environ['PATH']}"}
    assert executors.command_line(turn, env)[0].lower().endswith("claude.cmd")       # через cmd.exe
    _echoed(turn, env, work, "claude.cmd: проверка модели")
    providers.reset()
    assert providers.exact("claude-code", "opus", env) == "claude-opus-5-5"
    _echoed(chat._codex_command(work, "gpt-5.5-codex", work / "answer.txt"), env, work, "codex.cmd: чат")
    _echoed(opencode.command("openai/gpt-5.5"), env, work, "opencode.cmd: чат")
    refused = executors.spawn(["claude", "-p", "--", "две\nстроки"], env=env, timeout=60, cwd=work)
    assert (refused.state, refused.reason) == ("failed", "spawn_failed") and "cmd.exe" in refused.tail, refused

    env = {**os.environ, "PATH": f"{npm}{os.pathsep}{os.environ['PATH']}"}
    unwrapped = executors.command_line(turn, env)
    assert Path(unwrapped[0]).name.lower() == "node.exe" and unwrapped[1].endswith("cli.js"), unwrapped
    _echoed(turn, env, work, "обёртка npm claude.cmd → node.exe: проверка модели")
    providers.reset()
    assert providers.exact("claude-code", "opus", env) == "claude-opus-5-5"
    background = executors.claude_argv("claude", model="claude-opus-5-5", prompt=PROMPT, mcp_config=mcp)
    _echoed(background, env, work, "обёртка npm claude.cmd → node.exe: фоновый проход, запрос в аргументе")


def main() -> None:
    check_client_shims()
    check_init()
    handlers = check_install()
    check_doctor()
    check_hooks(handlers)
    check_serve(*check_tokens())
    check_backup()
    check_autobackup()
    check_restore()
    print("amemo на Windows: всё прошло")


if __name__ == "__main__":
    main()
