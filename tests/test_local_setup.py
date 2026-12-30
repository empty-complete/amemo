"""amemo setup и amemo pg (amemo/localpg.py, amemo/cli/commands/local.py).

Без PostgreSQL: свободный порт, amemo.toml (запись, права, чтение настройками), строка подключения, отказы до любых
изменений — агент с --embed/--ocr, переменные окружения, чужой amemo.toml, старый PostgreSQL, amemo pg без своего
кластера. Отказы проверяются на поддельных программах PostgreSQL (скрипты sh, поэтому не на Windows).

С PostgreSQL: AMEMO_TEST_PG_SERVER_BIN — каталог initdb, pg_ctl и postgres 18+ с pgvector (в CI —
/usr/lib/postgresql/18/bin из пакетов PGDG). Полный setup во временной папке, повторный запуск ничего не ломает,
amemo pg stop|status|start; первый запуск из бэкапа. Без переменной тест пропускается.
"""
import json
import os
import re
import socket
import stat
import sys
from pathlib import Path

import pytest

from amemo import cli, localpg, settings
from amemo.cli import first_restore
from amemo.cli.commands import local

AGENT_VARS = ("CLAUDECODE", "AMEMO_AS_MODEL", "CODEX_SANDBOX", "CODEX_SANDBOX_NETWORK_DISABLED", "CODEX_HOME")
SERVER_BIN = os.environ.get("AMEMO_TEST_PG_SERVER_BIN", "").strip()


@pytest.fixture
def env(tmp_path, monkeypatch):
    """Чистое окружение человека: свой HOME, без AMEMO_* и без признаков агента."""
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    home = tmp_path / "home"
    home.mkdir()
    environ = {k: v for k, v in os.environ.items() if not k.startswith("AMEMO_") and k not in AGENT_VARS}
    environ.update({"HOME": str(home), "USERPROFILE": str(home), "USER": "ann", "AMEMO_BACKEND": "none"})
    return environ


@pytest.fixture
def run(env, capsys):
    def call(*argv, extra=None):
        environ = dict(env)
        for key, value in (extra or {}).items():
            if value is None:
                environ.pop(key, None)
            else:
                environ[key] = value
        code = cli.main(list(argv), env=environ)
        out, err = capsys.readouterr()
        return code, out, err
    return call


def fake_bin(folder: Path, version: str = "18.1") -> Path:
    """Поддельные initdb, pg_ctl, postgres: pg_ctl --version печатает version, остальное — ошибка (не должно
    вызываться в тестах отказов)."""
    folder.mkdir(parents=True, exist_ok=True)
    for name in localpg.TOOLS:
        body = (f'[ "$1" = --version ] && echo "pg_ctl (PostgreSQL) {version}" && exit 0\n' if name == "pg_ctl"
                else "")
        script = folder / name
        script.write_text(f"#!/bin/sh\n{body}echo 'не должен запускаться' >&2\nexit 9\n", encoding="utf-8")
        script.chmod(0o755)
    return folder


def no_restore(monkeypatch) -> None:
    """Вместо базы кластера: она есть, и прерванного восстановления в нём нет."""
    from types import SimpleNamespace

    monkeypatch.setattr(localpg, "ensure_database", lambda dsn: [])
    monkeypatch.setattr(first_restore, "alone", lambda dsn: SimpleNamespace(close=lambda: None))
    monkeypatch.setattr(first_restore, "settle", lambda *args: False)
    monkeypatch.setattr(first_restore, "_empty", lambda dsn: True)


posix_only = pytest.mark.skipif(sys.platform == "win32", reason="поддельные программы — скрипты sh")


# --- без PostgreSQL ---

def test_free_port_skips_a_busy_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as busy:
        busy.bind(("127.0.0.1", 0))
        busy.listen()
        taken = busy.getsockname()[1]
        assert localpg.free_port(taken, tries=4) != taken


def test_dsn_quotes_the_password():
    assert localpg.dsn("a/b@c:d", 5436) == "postgresql://amemo:a%2Fb%40c%3Ad@127.0.0.1:5436/amemo"


def test_conf_lines_listen_only_on_tcp_loopback():
    lines = localpg.conf_lines(5440)
    assert lines["listen_addresses"] == "'127.0.0.1'" and lines["port"] == "5440"
    assert lines["unix_socket_directories"] == "''"


def test_native_paths_for_postgresql_on_windows(monkeypatch, tmp_path):
    """Путь вне кодовой страницы ANSI — короткое имя 8.3; нет его — отказ с подсказкой; ANSI-путь — как есть."""
    assert localpg.native(tmp_path) == str(tmp_path)              # не Windows (или ANSI) — без изменений
    monkeypatch.setattr(localpg, "WINDOWS", True)
    monkeypatch.setattr(localpg, "_ansi", lambda text: text.isascii())
    assert localpg.native(Path("C:/amemo-data")) == str(Path("C:/amemo-data"))
    monkeypatch.setattr(localpg, "_short", lambda text: "C:\\Users\\ANNA~1\\AMEMO-~1")
    assert localpg.native(Path("C:/Users/Анна/amemo-data")) == "C:\\Users\\ANNA~1\\AMEMO-~1"
    monkeypatch.setattr(localpg, "_short", lambda text: None)
    with pytest.raises(localpg.LocalPgError, match="Latin letters"):
        localpg.native(Path("C:/Users/Анна/amemo-data"))


def test_set_config_value_replaces_one_line(tmp_path):
    path = tmp_path / "amemo.toml"
    local.write_config(path, {"dsn": "postgresql://x", "pg_bin": "/old/bin", "lang": "ru"})
    new = tmp_path / "runtime" / "0.2.0" / "pgsql" / "bin"
    local.set_config_value(path, "pg_bin", new)
    local.set_config_value(path, "port", 8770)
    found = settings.load({"AMEMO_CONFIG": str(path), "HOME": str(tmp_path)})
    assert found.pg_bin == new and found.lang == "ru" and found.port == 8770
    assert path.read_text(encoding="utf-8").count("pg_bin =") == 1 and "port = " in path.read_text(encoding="utf-8")


def test_language_update_preserves_other_toml_values(tmp_path):
    config = tmp_path / "amemo.toml"
    untouched = "docs = '''a path with a newline\nlang = still part of the path\n'''\n# owner preference\n"
    config.write_text(untouched + "\"lang\" = '''\nru'''\nauto_update = false\n", encoding="utf-8")
    local.set_config_value(config, "lang", "en")
    assert config.read_text(encoding="utf-8") == untouched + 'lang = "en"\nauto_update = false\n'


@pytest.mark.parametrize(("saved", "choice"), [("ru", "en"), ("en", "ru"), (None, "ru"), ("ru", None)])
def test_repeat_setup_language_choice(run, env, tmp_path, monkeypatch, saved, choice):
    data = tmp_path / "data"
    binaries = tmp_path / "pgsql" / "bin"
    config = Path(env["HOME"]) / ".config" / "amemo" / "amemo.toml"
    local.write_config(config, {"dsn": "postgresql://localhost/amemo", "pg_bin": str(binaries),
                                "pg_data": str(data / "pg"), "lang": saved, "auto_update": False})
    before = config.read_bytes()
    monkeypatch.setattr(localpg.Cluster, "check", lambda self: 18)
    monkeypatch.setattr(localpg.Cluster, "start", lambda self: False)
    monkeypatch.setattr(localpg.Cluster, "port", lambda self: 5436)
    no_restore(monkeypatch)
    monkeypatch.setattr("amemo.cli.commands.setup.prepare", lambda ctx: ([], {"base_id": "test"}, data / "objects"))

    flags = ["--lang", choice] if choice is not None else []
    code, _, err = run("setup", "--pg-bin", str(binaries), "--data", str(data), "--json", *flags)

    assert code == 0, err
    assert settings.load(env).lang == (choice or saved)
    assert settings.load(env).auto_update is False
    if choice is None:
        assert config.read_bytes() == before


def test_config_round_trips_through_settings(tmp_path):
    path = tmp_path / "cfg" / "amemo.toml"
    data = tmp_path / "данные \"с кавычками\""
    local.write_config(path, {"dsn": localpg.dsn("pw", 5436), "data": data / "objects", "docs": None,
                              "lang": "ru", "pg_bin": tmp_path / "bin", "pg_data": data / "pg", "auto_update": False})
    if os.name == "posix":
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert "docs" not in path.read_text(encoding="utf-8")
    loaded = settings.load({"AMEMO_CONFIG": str(path), "HOME": str(tmp_path)})
    assert loaded.dsn == localpg.dsn("pw", 5436)
    assert loaded.data == data / "objects" and loaded.pg_data == data / "pg" and loaded.pg_bin == tmp_path / "bin"
    assert loaded.auto_update is False


@pytest.mark.parametrize(("command", "phrase"), [
    ("init", "Prepare the database"), ("setup", "Set up local PostgreSQL"), ("serve", "HTTP service"),
    ("mcp", "MCP server"), ("base", "base name"), ("pg", "local PostgreSQL"),
    ("pg start", "Start the cluster"), ("pg stop", "Stop the cluster"), ("pg status", "cluster is running"),
    ("install", "Install"), ("uninstall", "Remove"), ("hook", "hook event"),
])
def test_setup_command_help(run, command, phrase):
    code, out, err = run(*command.split(), "--help", extra={"AMEMO_LANG": "ru"})
    assert code == 0 and phrase in out, out + err
    assert not re.search("[А-Яа-яЁё]", out)


@pytest.fixture
def without_pg(tmp_path, monkeypatch) -> Path:
    """Кластер, база и миграции подменены: amemo setup доходит до шагов после них. Ответ — папка данных."""
    data = tmp_path / "Данные проекта"
    monkeypatch.setattr(localpg.Cluster, "check", lambda self: 18)
    monkeypatch.setattr(localpg.Cluster, "init", lambda self, password, port: None)
    monkeypatch.setattr(localpg.Cluster, "start", lambda self: True)
    monkeypatch.setattr(localpg.Cluster, "stop", lambda self: False)
    monkeypatch.setattr(localpg.Cluster, "running", lambda self: False)
    monkeypatch.setattr(localpg.Cluster, "port", lambda self: 5436)
    no_restore(monkeypatch)
    monkeypatch.setattr("amemo.cli.commands.setup.prepare", lambda ctx: ([], {"base_id": "test"}, data / "objects"))
    return data


def test_setup_and_pg_reports(run, tmp_path, monkeypatch, without_pg):
    from types import SimpleNamespace

    data = without_pg
    config = tmp_path / "настройки.toml"
    binaries = tmp_path / "bin"
    monkeypatch.setattr("amemo.agents.install.install",
                        lambda *args, **more: SimpleNamespace(changes=[], commands=[], warnings=[], notes=[]))
    monkeypatch.setattr("amemo.cli.commands.embed.enable", lambda *args: {"model": {"name": "Поиск"}})
    monkeypatch.setattr("amemo.cli.commands.ocr.install", lambda *args: {"installed": [], "already": ["rus"]})

    extra = {"AMEMO_CONFIG": str(config)}
    code, out, err = run("setup", "--pg-bin", str(binaries), "--data", str(data), "--port", "5436", "--lang", "ru",
                         "--agents", "claude-code,codex", "--embed", "--ocr", "rus", "--progress", extra=extra)
    assert code == 0, out + err
    for phrase in ("PostgreSQL 18", f"Settings: {config}", f"File store: {data / 'objects'}",
                   "Semantic search: Поиск", "OCR languages: rus", "claude-code: already connected",
                   "codex: already connected", "amemo pg start"):
        assert phrase in out, out
    assert [json.loads(line) for line in err.splitlines()] == [
        {"stage": stage, "state": state}
        for stage in ("database", "store", "search", "ocr", "agents") for state in ("running", "done")]
    assert settings.load(extra).lang == "ru"
    for action in ("status", "stop"):
        code, out, err = run("pg", action, extra=extra)
        assert code == 0 and f"PostgreSQL stopped: {data / 'pg'}, port 5436" in out, out + err
        assert ("already stopped" in out) == (action == "stop")
    monkeypatch.setattr(localpg.Cluster, "running", lambda self: True)
    code, out, err = run("pg", "start", extra=extra)
    assert code == 0 and f"PostgreSQL running: {data / 'pg'}, port 5436" in out, out + err


def test_init_and_base_labels_preserve_names(run, tmp_path, monkeypatch):
    from amemo import api
    from amemo.cli.context import Context

    config = tmp_path / "amemo.toml"
    config.write_text('lang = "ru"\n', encoding="utf-8")
    extra = {"AMEMO_CONFIG": str(config)}
    root = tmp_path / "Файлы"
    base = {"base_id": "test-id", "name": "Личная база", "amem_version": "1", "counts": {"atoms": 2}, "review_open": 3}
    monkeypatch.setattr("amemo.cli.commands.setup.prepare", lambda ctx: (["001"], base, root))
    code, out, err = run("init", "--dsn", "postgresql://localhost/test", extra=extra)
    assert code == 0 and "Crystal ready: test-id (Личная база)" in out and f"File store: {root}" in out
    assert "--dsn was not saved" in err and str(config) in err
    monkeypatch.setattr(Context, "connect", lambda self: object())
    monkeypatch.setattr(api, "base", lambda conn, **_: base)
    code, out, err = run("base", extra=extra)
    assert code == 0 and "Database test-id" in out and "Личная база" in out, out + err
    assert "needs you: 3, to compare: 0" in out
    assert run("base", "name", extra=extra)[:2] == (0, "Личная база\n")
    base["name"] = None
    assert run("base", "name", extra=extra)[:2] == (0, "No database name set.\n")


def test_init_first_run_ocr_prompt(run, tmp_path, monkeypatch):
    import io

    answer = io.StringIO("rus eng\n")
    monkeypatch.setattr(answer, "isatty", lambda: True)
    monkeypatch.setattr(sys, "stdin", answer)
    monkeypatch.setattr("amemo.sources.ocr_setup", lambda settings: None)
    monkeypatch.setattr("amemo.cli.commands.setup.prepare",
                        lambda ctx: ([], {"base_id": "test", "name": None}, tmp_path / "objects"))
    monkeypatch.setattr("amemo.cli.commands.ocr.install", lambda ctx, languages: {
        "data": str(tmp_path / "Языки"), "installed": [], "already": languages})
    code, out, err = run("init", "--lang", "ru", extra={"CI": None})
    assert code == 0 and "Recognize text in scanned PDFs?" in err
    assert f"OCR languages: rus, eng ({tmp_path / 'Языки'})" in out


def test_agent_cannot_ask_for_embed_or_ocr(run, tmp_path):
    for flag in (["--embed"], ["--ocr", "rus"], ["--restore", str(tmp_path)]):
        code, _, err = run("setup", "--pg-bin", str(tmp_path / "bin"), "--data", str(tmp_path / "d"), *flag,
                           extra={"CLAUDECODE": "1"})
        assert code == 2, err
        assert "only a person" in err
    assert not (tmp_path / "d").exists()


def test_env_overrides_are_refused(run, tmp_path):
    code, out, err = run("setup", "--pg-bin", str(tmp_path / "bin"), "--data", str(tmp_path / "d"), "--json",
                       extra={"AMEMO_DSN": "postgresql://x@127.0.0.1/x"})
    assert code == 2 and json.loads(out)["code"] == "env_overrides", err
    assert not (tmp_path / "d").exists()


def test_a_folder_without_a_backup_stops_the_setup_with_a_word_for_the_wizard(run, tmp_path, without_pg):
    code, out, err = run("setup", "--pg-bin", str(tmp_path / "bin"), "--data", str(without_pg), "--progress", "--json",
                         "--restore", str(tmp_path))
    assert code == 1 and json.loads(out)["code"] == "restore_none", out + err
    assert [json.loads(line) for line in err.splitlines() if line.startswith("{")][-2:] == [
        {"stage": "restore", "state": "running"}, {"stage": "restore", "state": "failed", "message": "none"}]


def test_a_refused_backup_leaves_nothing_and_another_data_folder_can_be_chosen(run, env, tmp_path, without_pg,
                                                                               monkeypatch):
    """Кластер и amemo.toml, которые сделал отказавший запуск, уходят; прежняя установка остаётся как была."""
    def init(cluster, password, port):
        cluster.data.mkdir(parents=True)
        (cluster.data / "PG_VERSION").write_text("18\n", encoding="utf-8")

    monkeypatch.setattr(localpg.Cluster, "init", init)
    config, other = Path(env["HOME"]) / ".config" / "amemo" / "amemo.toml", tmp_path / "другая"

    def setup(data: Path, *more: str) -> tuple[int, dict]:
        code, out, err = run("setup", "--pg-bin", str(tmp_path / "bin"), "--data", str(data), "--json", *more)
        assert out, err
        return code, json.loads(out)

    code, problem = setup(without_pg, "--restore", str(tmp_path))
    assert (code, problem["code"]) == (1, "restore_none")
    assert not config.exists() and list(without_pg.iterdir()) == []
    assert setup(other)[0] == 0 and settings.load(env).pg_data == other / "pg"
    before = config.read_bytes()
    code, problem = setup(other, "--restore", str(tmp_path))
    assert (code, problem["code"]) == (1, "restore_none")
    assert config.read_bytes() == before and (other / "pg" / "PG_VERSION").is_file()


def test_another_setup_waits_for_the_last_step_of_this_one(run, tmp_path, without_pg, monkeypatch):
    from types import SimpleNamespace

    done = []
    monkeypatch.setattr(first_restore, "alone", lambda dsn: SimpleNamespace(close=lambda: done.append("free")))
    monkeypatch.setattr("amemo.cli.commands.embed.enable", lambda *args: done.append("search"))
    code, out, err = run("setup", "--pg-bin", str(tmp_path / "bin"), "--data", str(without_pg), "--embed", "--json")
    assert (code, done) == (0, ["search", "free"]), out + err


def test_unknown_agent_is_refused(run, tmp_path):
    code, out, err = run("setup", "--pg-bin", str(tmp_path / "bin"), "--agents", "claude-code,cowork", "--json")
    problem = json.loads(out)
    assert code == 2 and problem["code"] == "bad_agents", err
    _, out, err = run("setup", "--pg-bin", str(tmp_path / "bin"), "--agents", "claude-code,cowork")
    assert "amemo install cowork" in out + err                       # the plugin file is made there, on request


def test_a_program_that_refuses_does_not_stop_the_setup(run, env, tmp_path, without_pg):
    """У Cursor повреждён файл настроек: Gemini CLI подключается, установка кончается, а Cursor назван в конце шага."""
    home = Path(env["HOME"])
    (home / ".cursor").mkdir()
    (home / ".cursor" / "mcp.json").write_text("{", encoding="utf-8")
    code, out, err = run("setup", "--pg-bin", str(tmp_path / "bin"), "--data", str(without_pg), "--progress", "--json",
                         "--agents", "cursor,gemini")
    assert code == 0, out + err
    done = {a["agent"]: a["ok"] for a in json.loads(out)["agents"]}
    assert done == {"cursor": False, "gemini": True}
    lines = err.splitlines()
    assert json.loads(lines[-1]) == {"stage": "agents", "state": "done", "left": ["cursor"]}
    assert any(line.startswith("amemo: cursor: ") for line in lines), err       # why — for the log of the Windows app
    assert (home / ".cursor" / "mcp.json").read_text(encoding="utf-8") == "{"
    assert "amemo" in json.loads((home / ".gemini" / "settings.json").read_text(encoding="utf-8"))["mcpServers"]


def test_setup_writes_nothing_beside_the_account_plugin_or_the_persons_own_entry(run, env, tmp_path, monkeypatch,
                                                                                without_pg):
    """Годный плагин amemo из аккаунта уже и в Claude Code (команды claude нет), и в приложении Claude, а в Cursor и
    OpenCode человек описал amemo сам: второй записи нет нигде, своя остаётся."""
    from amemo.agents import cowork, platforms

    monkeypatch.setattr(platforms, "system_name", lambda system=None: "darwin")
    home = Path(env["HOME"])
    app = home / "Library" / "Application Support" / "Claude" / "claude_desktop_config.json"
    own = {home / ".cursor" / "mcp.json": {"mcpServers": {"amemo": {"command": "my-amemo", "args": ["mcp"]}}},
           home / ".config" / "opencode" / "opencode.json":
               {"mcp": {"servers": {"amemo": {"type": "remote", "url": "https://amemo.example.org/mcp"}}}}}
    plugin = home / ".claude" / "plugins" / "synced" / "01abc" / "amemo"
    files = {**{path: json.dumps(data) for path, data in own.items()},
             **{plugin / name: text for name, text in cowork.plugin_files().items()}}
    for path, text in files.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    app.parent.mkdir(parents=True)
    code, out, err = run("setup", "--pg-bin", str(tmp_path / "bin"), "--data", str(without_pg), "--json",
                         "--agents", "claude-code,claude-desktop,cursor,opencode",
                         extra={"PATH": str(tmp_path / "no-programs"), "XDG_CONFIG_HOME": None,
                                "OPENCODE_CONFIG_DIR": None, "CLAUDE_CONFIG_DIR": None})
    assert code == 0, out + err
    assert all(a["ok"] and not a["changed"] and a["notes"] for a in json.loads(out)["agents"]), out
    assert not app.exists() and not (home / ".claude.json").exists()
    assert not (home / ".claude" / "settings.json").exists()
    assert all(json.loads(path.read_text(encoding="utf-8")) == data for path, data in own.items())


def test_the_persons_own_entry_in_claude_code_stays_in_the_setup_and_in_every_check_after_it(run, env, tmp_path,
                                                                                            without_pg):
    """Claude Code в Windows обращается к amemo в WSL (docs/install-agent.md): ни установка, ни ежечасная сверка
    приложения не переводят его на новую пустую базу."""
    config = Path(env["HOME"]) / ".claude.json"
    own = json.dumps({"mcpServers": {"amemo": {
        "type": "stdio", "command": "wsl.exe",
        "args": ["-d", "Ubuntu", "--", "/home/ann/.local/bin/amemo", "mcp", "--agent", "model:claude-code"],
        "env": {}}}})
    config.write_text(own, encoding="utf-8")
    extra = {"PATH": str(tmp_path / "no-programs"), "CLAUDE_CONFIG_DIR": None}
    code, out, err = run("setup", "--pg-bin", str(tmp_path / "bin"), "--data", str(without_pg), "--json",
                         "--agents", "claude-code", extra=extra)
    assert code == 0, out + err
    done, = json.loads(out)["agents"]
    assert done["ok"] and not done["changed"] and done["notes"] == ["the amemo entry you wrote yourself stays"]
    code, out, err = run("install", "claude-code", "--unless-synced", "--json", extra=extra)
    assert code == 0 and json.loads(out)["changed"] is False, out + err
    assert config.read_text(encoding="utf-8") == own and not (config.parent / ".claude").exists()


def test_the_wizard_offers_the_programs_amemo_connects():
    """Один список у страницы «Приложения», amemo setup и мастера: в Rust — что искать, на странице — имена."""
    from amemo.agents import connections, cowork, families, platforms

    here = [p for _, programs in families.FAMILIES for p in programs if p in connections.AUTO]
    assert local.AGENTS == tuple(here) and set(here) == set(connections.AUTO)
    root = Path(__file__).resolve().parent.parent
    rust = (root / "desktop" / "src-tauri" / "src" / "programs.rs").read_text(encoding="utf-8")
    listed = re.search(r"pub const PROGRAMS: &\[&str\] =\s*&\[(.+?)\];", rust, re.S).group(1)
    assert re.findall(r'"([\w-]+)"', listed) == here
    assert f"const MIN_PLUGIN_API: u32 = {cowork.MIN_PLUGIN_API};" in rust       # an older plugin is not «подключено»
    assert f'const CLAUDE_PACKAGE: &str = "{platforms.MSIX_FAMILY}";' in rust
    assert f'const CLAUDE_CONFIG: &str = "{platforms.DESKTOP_CONFIG}";' in rust
    assert f"const PLUGIN_JSON_LIMIT: usize = {connections.PLUGIN_JSON_LIMIT:_};" in rust
    page = (root / "web" / "src" / "setup" / "bridge.ts").read_text(encoding="utf-8")
    listed = re.search(r"export const PROGRAMS = \{(.+?)\} as const;", page, re.S).group(1)
    assert re.findall(r'^\s*"?([\w-]+)"?: "', listed, re.M) == [*here, "orca"]


def test_missing_pg_programs(run, tmp_path):
    code, out, err = run("setup", "--pg-bin", str(tmp_path / "нет"), "--data", str(tmp_path / "d"), "--json")
    assert code == 1 and json.loads(out)["code"] == "pg_bin", err


@posix_only
def test_old_postgresql_is_refused(run, tmp_path):
    code, out, err = run("setup", "--pg-bin", str(fake_bin(tmp_path / "bin", "16.4")), "--data", str(tmp_path / "d"),
                       "--json")
    assert code == 1, err
    problem = json.loads(out)
    assert problem["code"] == "pg_bin" and "PostgreSQL 16" in problem["detail"] and "18 or newer" in problem["detail"]


@posix_only
def test_foreign_config_is_not_overwritten(run, env, tmp_path):
    config = Path(env["HOME"]) / ".config" / "amemo" / "amemo.toml"
    config.parent.mkdir(parents=True)
    config.write_text('dsn = "postgresql://someone@127.0.0.1:5432/kb"\n', encoding="utf-8")
    code, out, err = run("setup", "--pg-bin", str(fake_bin(tmp_path / "bin")), "--data", str(tmp_path / "d"), "--json")
    assert code == 2 and json.loads(out)["code"] == "config_exists", err
    assert config.read_text(encoding="utf-8") == 'dsn = "postgresql://someone@127.0.0.1:5432/kb"\n'


@posix_only
def test_orphan_cluster_is_not_reused(run, tmp_path):
    data = tmp_path / "d"
    (data / "pg").mkdir(parents=True)
    (data / "pg" / "PG_VERSION").write_text("18\n", encoding="utf-8")
    code, out, err = run("setup", "--pg-bin", str(fake_bin(tmp_path / "bin")), "--data", str(data), "--json")
    assert code == 1 and json.loads(out)["code"] == "cluster_orphan", err


def test_config_path_may_not_exist_yet(run, tmp_path):
    """AMEMO_CONFIG на ещё не созданный файл (его выбирает установщик): setup доходит до программ PostgreSQL."""
    code, out, err = run("setup", "--pg-bin", str(tmp_path / "нет"), "--json",
                         extra={"AMEMO_CONFIG": str(tmp_path / "cfg" / "amemo.toml")})
    assert code == 1 and json.loads(out)["code"] == "pg_bin", out + err


def test_pg_without_own_cluster(run):
    code, out, err = run("pg", "status", "--json")
    assert code == 1 and json.loads(out)["code"] == "no_local_pg", err


# --- с PostgreSQL ---

@pytest.mark.skipif(not SERVER_BIN, reason="нужен AMEMO_TEST_PG_SERVER_BIN — каталог initdb, pg_ctl, postgres 18+")
def test_setup_creates_cluster_base_and_config(run, env, tmp_path):
    data = tmp_path / "amemo-data"
    cluster = localpg.Cluster(Path(SERVER_BIN), data / "pg")
    try:
        code, out, err = run("setup", "--pg-bin", SERVER_BIN, "--data", str(data), "--lang", "ru",
                             "--no-auto-update", "--progress", "--json")
        assert code == 0, err
        first = json.loads(out)
        progress = [json.loads(line) for line in err.splitlines() if line.startswith('{"stage"')]
        assert [(p["stage"], p["state"]) for p in progress] == [
            ("database", "running"), ("database", "done"), ("store", "running"), ("store", "done"),
            ("search", "skipped"), ("ocr", "skipped"), ("agents", "skipped")], err
        assert first["base_id"] and first["migrations_applied"]
        assert first["pg_data"] == str(data / "pg") and first["store"] == str(data / "objects")
        assert first["port"] >= localpg.PORT_FROM
        config = Path(env["HOME"]) / ".config" / "amemo" / "amemo.toml"
        text = config.read_text(encoding="utf-8")
        assert "auto_update = false" in text and 'lang = "ru"' in text
        assert localpg.conf_lines(first["port"])["unix_socket_directories"] in (data / "pg" / "postgresql.conf"
                                                                                ).read_text(encoding="utf-8")

        # повторный запуск: тот же кластер, тот же пароль, база та же, миграций нет
        code, out, err = run("setup", "--pg-bin", SERVER_BIN, "--data", str(data), "--json")
        assert code == 0, err
        again = json.loads(out)
        assert again["base_id"] == first["base_id"] and again["migrations_applied"] == []
        assert config.read_text(encoding="utf-8") == text

        # новый комплект: та же мажорная версия из другой папки — pg_bin переписан, база та же
        moved = tmp_path / "runtime-2" / "bin"
        moved.parent.mkdir()
        try:
            moved.symlink_to(SERVER_BIN, target_is_directory=True)
        except OSError:                       # Windows без права на символьные ссылки — эту часть не проверить
            moved = None
        if moved is not None:
            code, out, err = run("setup", "--pg-bin", str(moved), "--data", str(data), "--json")
            assert code == 0, err
            switched = json.loads(out)
            assert switched["base_id"] == first["base_id"]
            assert f"PostgreSQL binaries: {moved}" in switched["steps"], switched["steps"]
            text = config.read_text(encoding="utf-8")
            assert f"pg_bin = {json.dumps(str(moved))}" in text and "auto_update = false" in text

        code, out, err = run("doctor", "--json")
        checks = {c["name"]: c["status"] for c in json.loads(out)["checks"]}
        for name in ("база", "миграции", "id базы", "хранилище"):
            assert checks.get(name) == "ok", (name, checks, err)

        code, out, err = run("pg", "stop", "--json")
        assert code == 0 and json.loads(out) | {"pg_data": None} == {
            "action": "stop", "changed": True, "running": False, "pg_data": None, "port": first["port"]}, err
        code, out, _ = run("pg", "status", "--json")
        assert json.loads(out)["running"] is False
        code, out, err = run("pg", "start", "--json")
        assert code == 0 and json.loads(out)["changed"] is True and json.loads(out)["running"] is True, err
        code, out, _ = run("pg", "start", "--json")
        assert json.loads(out)["changed"] is False
    finally:
        if cluster.exists:
            cluster.stop()


def test_pg_ctl_start_gets_a_hidden_console_on_windows(monkeypatch, tmp_path):
    """pg_ctl start на Windows — со своей скрытой консолью и своей группой процессов, а не без консоли: без неё
    cmd.exe, которым pg_ctl запускает postgres, открывал окно, и закрытие окна останавливало PostgreSQL."""
    seen = {}

    def run(argv, **kw):
        seen.update(argv=argv, flags=kw.get("creationflags"))
        return localpg.subprocess.CompletedProcess(argv, 0, "", "")

    monkeypatch.setattr(localpg, "WINDOWS", True)
    monkeypatch.setattr(localpg.subprocess, "CREATE_NEW_PROCESS_GROUP", 0x0000_0200, raising=False)
    monkeypatch.setattr(localpg.subprocess, "run", run)
    cluster = localpg.Cluster(tmp_path / "bin", tmp_path / "data")
    cluster._run(["pg_ctl", "start"], "pg_ctl start", detach=True)
    assert seen["flags"] == 0x0000_0200 | 0x0800_0000          # CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW
    assert not seen["flags"] & 0x0000_0008                      # не DETACHED_PROCESS


@pytest.mark.skipif(not SERVER_BIN, reason="нужен AMEMO_TEST_PG_SERVER_BIN — каталог initdb, pg_ctl, postgres 18+")
def test_a_new_computer_begins_with_the_backup(run, tmp_path, docs, monkeypatch):
    """Компьютер ann сделал автобэкап, новый, с другим именем пользователя, начинает с него. Прервали до замены базы —
    нет ничего, после — база целая. Та же папка ещё раз ничего не меняет, поверх новых записей копия не встаёт, а сама
    она только читается."""
    from psycopg.conninfo import make_conninfo

    from amemo import db
    from amemo.autobackup import Autobackup
    from test_autobackup import make, note, sha256, tree
    from test_backup import fill

    monkeypatch.setenv("AMEMO_PG_BIN", SERVER_BIN)
    chosen = tmp_path / "Бэкапы amemo"
    chosen.mkdir()

    def config(name: str) -> Path:                           # своя папка: бэкап рядом с настройками amemo не встаёт
        return tmp_path / f"{name}-settings" / "amemo.toml"

    def setup(name: str, user: str, *more: str) -> tuple:
        code, out, err = run("setup", "--pg-bin", SERVER_BIN, "--data", str(tmp_path / name), "--progress", "--json",
                             *more, extra={"AMEMO_CONFIG": str(config(name)), "LOGNAME": user})
        said = [json.loads(line) for line in err.splitlines() if line.startswith('{"stage": "restore"')]
        return code, json.loads(out) if out.strip() else {}, [(s["state"], s.get("message")) for s in said]

    def loaded(name: str, user: str) -> settings.Settings:
        return settings.load({"AMEMO_CONFIG": str(config(name)), "HOME": str(tmp_path), "LOGNAME": user})

    def cut(*args):
        raise KeyboardInterrupt

    def cut_in_the_switch(admin, *more):
        with first_restore._connect(admin) as conn:
            conn.execute("DROP DATABASE amemo")
        cut()

    again = ("new", "boris", "--restore", str(chosen))
    try:
        assert setup("old", "ann")[0] == 0
        old = loaded("old", "ann")
        base_id = fill(old.dsn, old.data, docs)["base_id"]
        held = f"sha256-{sha256(b'%PDF held')}"
        (old.state / "held").mkdir(exist_ok=True)
        (old.state / "held" / held).write_bytes(b"%PDF held")
        service = Autobackup(lambda: old, base_id)
        service.save(folder=str(chosen))
        assert make(service)["state"] == "idle"
        copy = tree(chosen)

        with monkeypatch.context() as power:
            power.setattr(first_restore, "_switch", cut_in_the_switch)
            assert setup(*again)[0] == 130
        code, empty, said = setup("new", "boris")
        assert code == 0 and empty["base_id"] != base_id and said == []
        assert not (tmp_path / "new" / "restore.tmp").exists() and loaded("new", "boris").agent == "person:boris"

        with monkeypatch.context() as power:
            power.setattr(first_restore, "_finish", cut)
            assert setup(*again)[0] == 130
        code, whole, _ = setup("new", "boris")
        assert (code, whole["base_id"]) == (0, base_id)
        new = loaded("new", "boris")
        assert new.agent == "person:ann" and tree(new.data) == tree(old.data)
        assert [p.name for p in (new.state / "held").iterdir()] == [held]
        backup = json.loads((new.state / "autobackup.json").read_text(encoding="utf-8"))
        assert (backup["on"], backup["folder"], backup["last"]) == (True, str(chosen), None)

        code, same, said = setup(*again)
        assert (code, same["base_id"], said) == (0, base_id, [("running", None), ("done", None)])
        note(new.dsn, "new", "Новое")
        code, problem, said = setup(*again)
        assert (code, problem["code"], said) == (1, "restore_taken", [("running", None), ("failed", "taken")])

        # человек сам завёл рядом базу amemo_restore и вписал её в amemo.toml: setup её не сносит, а восстановление,
        # которое видит только её, не трогает записи в amemo
        with first_restore._connect(new.dsn) as conn:
            conn.execute("CREATE DATABASE amemo_restore")
        (tmp_path / "own").mkdir()
        for key, value in (("dsn", make_conninfo(new.dsn, dbname="amemo_restore")),
                           ("data", tmp_path / "own" / "objects")):
            local.set_config_value(config("new"), key, value)
        code, own, _ = setup("new", "boris")
        assert code == 0 and own["base_id"] != base_id
        code, problem, said = setup(*again)
        assert (code, problem["code"], said) == (1, "restore_base", [("running", None)])
        with db.connect(new.dsn) as conn:
            assert conn.execute("SELECT count(*) FROM atom").fetchone()[0] == 4
        assert tree(chosen) == copy
    finally:
        for name in ("old", "new"):
            cluster = localpg.Cluster(Path(SERVER_BIN), tmp_path / name / "pg")
            if cluster.exists:
                cluster.stop()
