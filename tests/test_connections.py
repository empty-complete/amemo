"""Экран «Подключения» и «Подключить всё» (amemo/agents/connections.py, amemo/service/http_connections.py) и журнал
обращений (amemo/agents/seen.py). Спецификация 2026-12-15: части 1 и 2, мастер.

Всё — на временном HOME; программы — заглушки в PATH; настоящие Claude, Codex и прочие не запускаются.
"""
import json
import shutil
import sys
from pathlib import Path

import pytest

from amemo import cli
from amemo.agents import connections, cowork, install, seen

V1 = "/api/v1"
PERSON = {"Sec-Fetch-Site": "same-origin"}

CLAUDE = """#!{python}
import json, os, sys
args = sys.argv[1:]
with open(os.environ["STUB_LOG"], "a", encoding="utf-8") as log:
    log.write(json.dumps(args) + "\\n")
if args[:3] == ["plugin", "list", "--json"]:
    print(os.environ.get("STUB_PLUGINS", "[]"))
sys.exit(int(os.environ.get("STUB_EXIT", "0")) if args[:1] == ["plugin"] and args[1:2] != ["list"] else 0)
"""

SERVER = """import json, sys
for line in sys.stdin:
    msg = json.loads(line)
    if "id" not in msg:
        continue
    if msg["method"] == "initialize":
        result = {"protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "amemo", "version": "x"}}
    else:
        result = {"content": [{"type": "text", "text": "{}"}], "isError": sys.argv[1] == "fail"}
    print(json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": result}), flush=True)
"""


@pytest.fixture(autouse=True)
def release_ref(monkeypatch):
    """No network in tests: the plugin's release branch exists unless a test says otherwise."""
    state = {"exists": True}
    monkeypatch.setattr(connections, "release_ref", lambda fresh=False: state["exists"])
    return state


@pytest.fixture
def home(tmp_path):
    folder = tmp_path / "home"
    folder.mkdir()
    return folder


@pytest.fixture
def env(home, tmp_path):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    fake = bin_dir / "amemo"
    fake.write_text("#!/bin/sh\n")
    fake.chmod(0o755)
    seen.forget()
    return {"HOME": str(home), "USERPROFILE": str(home), "PATH": str(bin_dir), "STUB_LOG": str(tmp_path / "stub.log")}


@pytest.fixture
def claude(env):
    connections.forget_plugins()
    path = Path(env["PATH"]) / "claude"
    path.write_text(CLAUDE.format(python=sys.executable), encoding="utf-8")
    path.chmod(0o755)
    log = Path(env["STUB_LOG"])
    return lambda: [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []


def by_id(rows) -> dict:
    return {r.id: r for r in rows}


def plugin_dir(root: Path, api: int | None, version: str = "0.1.0a18") -> Path:
    (root / ".claude-plugin").mkdir(parents=True)
    (root / ".claude-plugin" / "plugin.json").write_text(json.dumps({"name": "amemo", "version": version}))
    headers = {"X-Amemo-Agent": "model:cowork", **({"X-Amemo-Plugin": str(api)} if api else {})}
    (root / ".mcp.json").write_text(json.dumps({"mcpServers": {"amemo": {"type": "http", "url": "http://x/mcp",
                                                                         "headers": headers}}}))
    return root


# --- строки ---

def test_empty_machine_lists_every_program_folded_and_cloud_chats_with_reasons(env):
    rows = by_id(connections.rows(env))
    assert set(rows) == {p.id for p in connections.PROGRAMS}
    for program in connections.AUTO:
        assert rows[program].installed is False and rows[program].state == "not_installed"
    assert rows["chatgpt"].state == "unavailable" and rows["chatgpt"].reason == "needs_cloud"
    assert {r.id for r in rows.values() if r.kind == "cloud"} == {"chatgpt", "claude-web"}    # only what can connect
    assert all(r.state in connections.STATES for r in rows.values())


def test_found_program_goes_from_not_connected_to_never_called_to_connected(env, home, tmp_path):
    (home / ".codex").mkdir()
    row = connections.row(connections.BY_ID["codex"], env)
    assert (row.installed, row.state, row.actions) == (True, "not_connected", ["connect"])
    result = connections.connect("codex", env)
    assert result.ok and result.changed
    row = connections.row(connections.BY_ID["codex"], env)
    assert row.state == "never_called" and row.way == "command" and row.actions == ["check", "disconnect"]
    state = tmp_path / "state"
    assert seen.record(state, "model:codex")
    row, = [r for r in connections.rows(env, state) if r.id == "codex"]
    assert row.state == "connected" and row.last_seen


def test_codex_duplicate_is_never_replaced_by_one_button_only_by_an_explicit_replace(env, home, capsys):
    (home / ".codex").mkdir()
    install.install("codex", env)
    config = home / ".codex" / "config.toml"
    config.write_text(config.read_text() + '\n[mcp_servers.amemo]\ncommand = "old"\n', encoding="utf-8")
    before = config.read_text()
    row = connections.row(connections.BY_ID["codex"], env)
    assert "two_servers" in row.problems and row.state == "broken" and "fix" in row.actions
    assert 'command = "old"' in row.conflict["theirs"] and "startup_timeout_sec" in row.conflict["ours"]
    results = {r.program: r for r in connections.connect_all(env)}
    assert results["codex"].left == "decide" and not results["codex"].ok
    assert cli.main(["connect", "all"], env=env) != 0 and "codex: needs your decision" in capsys.readouterr().out
    assert not connections.connect("codex", env).ok                 # no replace: refused
    assert config.read_text() == before
    assert connections.connect("codex", env, replace=True).ok        # the row's «Fix» after the confirmation
    row = connections.row(connections.BY_ID["codex"], env)
    assert row.problems == [] and row.conflict is None and row.state == "never_called"
    copies = list((home / ".codex").glob("config.toml.amemo-2*"))
    assert len(copies) == 1 and copies[0].read_text() == before      # a dated copy of what was replaced


def test_codex_single_hand_written_table_is_the_persons_connection(env, home):
    (home / ".codex").mkdir()
    config = home / ".codex" / "config.toml"
    mine = '[mcp_servers.amemo]\ncommand = "amemo"\nargs = ["mcp", "--agent", "model:team"]\nenv = { AMEMO_DSN = "x" }\n'
    config.write_text(mine, encoding="utf-8")
    row = connections.row(connections.BY_ID["codex"], env)
    assert row.way == "manual" and row.problems == [] and row.conflict is None
    assert "connect" not in row.actions and "fix" not in row.actions
    assert all(r.program != "codex" for r in connections.connect_all(env))
    assert config.read_text() == mine


@pytest.mark.parametrize("mine", [
    {"type": "local", "command": ["amemo", "mcp"], "environment": {"AMEMO_DSN": "x"}},
    {"type": "remote", "url": "https://amemo.example.org/mcp"}])
def test_a_hand_written_opencode_entry_is_the_persons_connection(env, home, mine):
    config = home / ".config" / "opencode" / "opencode.json"
    config.parent.mkdir(parents=True)
    config.write_text(json.dumps({"mcp": {"servers": {"amemo": mine}}}), encoding="utf-8")
    row = connections.row(connections.BY_ID["opencode"], env)      # the skills of amemo are missing: no reason to write
    assert row.way == "manual" and row.state == "never_called"
    assert "fix" not in row.actions and "connect" not in row.actions
    assert all(r.program != "opencode" for r in connections.connect_all(env))
    assert json.loads(config.read_text())["mcp"]["servers"]["amemo"] == mine


def test_missing_and_old_parts_of_amemo_are_named_and_put_back_by_connect_all(env, home, monkeypatch):
    monkeypatch.setattr(connections.wsl, "names", lambda: [])
    (home / ".codex").mkdir()
    install.install("codex", env)
    (home / ".codex" / "AGENTS.md").unlink()
    skill = home / ".agents" / "skills" / "amemo-answer" / "SKILL.md"
    skill.write_text("of another version", encoding="utf-8")
    row = connections.row(connections.BY_ID["codex"], env)
    assert row.state == "never_called" and row.actions[0] == "fix" and "missing: AGENTS.md block" in row.detail
    assert connections.connect_all(env, family="chatgpt") == []            # the family skips configured programs
    results = {r.program: r for r in connections.connect_all(env)}
    assert results["codex"].ok and results["codex"].changed
    row = connections.row(connections.BY_ID["codex"], env)
    assert row.actions == ["check", "disconnect"] and row.detail is None
    assert skill.read_text(encoding="utf-8") == install.skill_text("amemo-answer")


def test_http_replace_is_only_for_one_program(app):
    bad = app.post(f"{V1}/connections/connect", json={"program": "all", "replace": True}, headers=PERSON)
    assert bad.status_code == 400
    bad = app.post(f"{V1}/connections/connect", json={"program": "codex", "replace": "yes"}, headers=PERSON)
    assert bad.status_code == 400


def test_the_claude_app_is_connected_by_its_settings_unless_its_account_plugin_works(env, home, tmp_path, monkeypatch):
    from amemo.agents import platforms

    monkeypatch.setattr(platforms, "system_name", lambda system=None: "darwin")
    config = platforms.desktop_config(env, "darwin")
    config.parent.mkdir(parents=True)
    synced = home / ".claude" / "plugins" / "synced" / "01abc"
    plugin_dir(synced / "amemo", None, "0.1.0a11")
    plugin_dir(synced / "amemo~g2", cowork.PLUGIN_API)
    (synced / "other").mkdir()
    assert len(connections.account_plugins(env)) == 2
    desktop, state = connections.BY_ID["claude-desktop"], tmp_path / "state"
    assert connections.row(desktop, env).actions == ["connect"]                  # a copy that never called is no link
    assert seen.record(state, "model:cowork", cowork.PLUGIN_API, client="claude-ai")
    row = connections.row(desktop, env, seen.read(state))
    assert (row.state, row.way, row.actions) == ("connected", "upload", ["check"])
    assert all(r.program != "claude-desktop" for r in connections.connect_all(env, state)) and not config.exists()


@pytest.fixture
def claude_data(home, env, monkeypatch):
    from amemo.agents import platforms

    monkeypatch.setattr(platforms, "system_name", lambda system=None: "windows")
    monkeypatch.setattr(connections.wsl, "names", lambda: [])
    env["LOCALAPPDATA"] = str(home / "Local")
    folder = home / "Local/Claude-Data/claude_pzs8sxrjxfjjc"
    folder.mkdir(parents=True)
    return folder


def rpm_plugin(data, api=cowork.PLUGIN_API, *, account="aa001122", updated=100, version="0.1.0a19"):
    folder = data / "rpm" / account / "01020304"
    name = "plugin_Aa00Bb11"
    plugin_dir(folder / name, api, version)
    path = folder / "manifest.json"
    path.write_text(json.dumps({"lastUpdated": updated, "plugins": [{"name": "amemo", "id": name}]}))
    return path


def test_account_plugins_read_the_newest_manifest_first_and_keep_synced_separate(env, home, claude_data):
    first = rpm_plugin(claude_data, updated=10, version="older")
    second = rpm_plugin(claude_data, account="bb112233", updated=20, version="newer")
    plugin_dir(home / ".claude/plugins/synced/account/amemo~g2", cowork.PLUGIN_API, "shared")
    copies = connections.account_plugins(env)
    assert [(p["source"], p["version"]) for p in copies] == [
        ("rpm", "newer"), ("older_rpm", "older"), ("synced", "shared")]
    assert [Path(p["path"]).parent for p in copies[:2]] == [second.parent, first.parent]
    rows = by_id(connections.rows(env))
    assert rows["claude-desktop"].plugin_version == rows["claude-code"].plugin_version == "newer"


def test_an_older_rpm_copy_only_leaves_an_account_note(env, home, claude_data):
    from types import SimpleNamespace

    from amemo.agents import families, platforms
    from amemo.cli.commands import local

    rpm_plugin(claude_data, updated=10)
    newest = rpm_plugin(claude_data, account="bb112233", updated=20)
    newest.write_text('{"lastUpdated":20,"plugins":[]}')
    config = claude_data / platforms.DESKTOP_CONFIG
    config.write_text("{}")
    assert not connections.row(connections.BY_ID["claude-code"], env).installed
    (home / ".claude").mkdir()
    rows = connections.rows(env)
    app = by_id(rows)["claude-desktop"]
    assert app.state == by_id(rows)["claude-code"].state == "not_connected"
    assert app.actions == ["connect"] and install.synced_plugin(env) is None
    assert connections.check(app.id, env).reason == "not_configured"
    listed = families.build(rows, env, None)
    place, = [p for f in listed["families"] for p in f["places"] if p["id"] == app.id]
    assert (place["action"], place["note"]) == ("connect", "account_copy")
    assert app.id in listed["connect_all"]
    ctx = SimpleNamespace(env=env, settings=SimpleNamespace(state=home / "state"))
    assert local._connect(ctx, app.id).changed
    assert "amemo" in json.loads(config.read_text())["mcpServers"]
    assert "desktop_and_app" not in connections.row(connections.BY_ID[app.id], env).problems
    assert connections.disconnect(app.id, env).changed
    result = {r.program: r for r in connections.connect_all(env)}[app.id]
    assert result.ok and result.changed and result.left == "restart"
    assert "amemo" in json.loads(config.read_text())["mcpServers"]
    newest.write_text("{")
    assert connections.row(connections.BY_ID["claude-code"], env).way == "plugin"


def test_manifest_ids_are_checked_before_they_become_paths(env, claude_data, monkeypatch):
    manifest = rpm_plugin(claude_data)
    names = [r"..\x", "plugin_../x", "plugin_short", "plugin_" + "x" * 65, "plugin_aabbccdd\n",
             "plugin_пппппппп", "plugin_0000000-", None, {}]
    manifest.write_text(json.dumps({"lastUpdated": 1, "plugins": [{"name": "amemo", "id": n} for n in names]}))
    monkeypatch.setattr(connections, "_plugin_info", lambda path: pytest.fail(f"unexpected path {path}"))
    assert connections.account_plugins(env) == []


@pytest.mark.parametrize("case", ["missing", "other", "broken", "huge", "bad_id", "bad_plugin", "bad_server"])
def test_leftover_rpm_folders_connect_neither_program(env, home, claude_data, case):
    (home / ".claude").mkdir()
    path = rpm_plugin(claude_data)
    if case == "missing":
        path.unlink()
    elif case == "other":
        path.write_text(path.read_text().replace('"amemo"', '"other"'))
    elif case == "broken":
        path.write_text('{"plugins": [')
    elif case == "huge":
        path.write_text(path.read_text() + " " * connections.PLUGIN_JSON_LIMIT)
    elif case == "bad_id":
        path.write_text(path.read_text().replace("plugin_Aa00Bb11", "plugin_../x"))
    elif case == "bad_plugin":
        (path.parent / "plugin_Aa00Bb11/.claude-plugin/plugin.json").write_text("[]")
    else:
        (path.parent / "plugin_Aa00Bb11/.mcp.json").write_text('{"mcpServers":{"amemo":{"headers":[]}}}')
    rows = by_id(connections.rows(env))
    assert rows["claude-desktop"].state == rows["claude-code"].state == "not_connected"


def test_the_store_manifest_connects_the_app_without_a_call_and_setup_leaves_it_alone(env, home, claude_data):
    from types import SimpleNamespace

    from amemo.agents import families, platforms
    from amemo.cli.commands import local

    old = home / "Local/Packages" / platforms.MSIX_FAMILY / "LocalCache/Roaming/Claude"
    old.mkdir(parents=True)
    (old / ".user-data-left.claude_pzs8sxrjxfjjc").touch()
    ours = install.server_entry("stdio", install.amemo_command(env)[0], "claude-desktop", env)
    (old / platforms.DESKTOP_CONFIG).write_text(json.dumps({"mcpServers": {"amemo": ours}}))
    config = claude_data / platforms.DESKTOP_CONFIG
    config.write_text('{"mcpServers":{},"preferences":{"theme":"dark"}}')
    (home / ".claude/plugins/synced/account").mkdir(parents=True)
    rpm_plugin(claude_data)
    before = config.read_bytes()
    rows = connections.rows(env)
    app, code = by_id(rows)["claude-desktop"], by_id(rows)["claude-code"]
    assert (app.state, app.way, app.actions, app.problems) == ("connected", "upload", ["check"], [])
    assert app.last_seen is None and app.plugin_api == cowork.PLUGIN_API
    assert (code.state, code.way) == ("never_called", "plugin")
    listed = families.build(rows, env, None)
    family, = [f for f in listed["families"] if f["id"] == "claude"]
    place, = [p for p in family["places"] if p["id"] == app.id]
    assert family["connected"] == 1 and place["state"] == "connected" and place["last_seen"] is None
    assert listed["connect_all"] == [] and connections.connect_all(env) == []
    assert connections.connect_all(env, family="claude") == []
    ctx = SimpleNamespace(env=env, settings=SimpleNamespace(state=home / "state"))
    for program in (app.id, code.id):
        result = local._connect(ctx, program)
        assert result.ok and not result.changed
    assert config.read_bytes() == before and not (home / ".claude.json").exists()
    assert not connections.connect(app.id, env).changed
    install.install(app.id, env)                  # an existing second connection is still shown
    assert connections.row(connections.BY_ID[app.id], env).problems == ["desktop_and_app"]


def test_only_the_code_tab_can_use_rpm_when_the_command_is_absent(env, claude_data):
    rpm_plugin(claude_data)
    code = connections.row(connections.BY_ID["claude-code"], env)
    assert (code.installed, code.way) == (True, "plugin")
    assert install.synced_plugin(env)["source"] == "rpm"


def test_an_app_only_plugin_preserves_the_direct_install_on_reconcile_and_connect(env, home, claude_data):
    from amemo.agents import families

    rpm_plugin(claude_data)
    assert not install.prefer_plugin(env)[0].changes and install.inspect("claude-code", env) is None
    install.install("claude-code", env)
    files = [home / ".claude.json", home / ".claude/settings.json"]
    before = [file.read_bytes() for file in files]
    report, found = install.prefer_plugin(env)                 # at startup and every hour
    assert found and not report.changes and not report.commands and not report.notes
    rows = connections.rows(env)
    row = by_id(rows)["claude-code"]
    assert row.problems == [] and row.actions == ["check", "disconnect"]
    listed = families.build(rows, env, None)
    place, = [p for f in listed["families"] for p in f["places"] if p["id"] == row.id]
    assert place["action"] is place["reason"] is None and "disconnect" in place["menu"]
    assert listed["connect_all"] == [] and connections.connect_all(env) == []
    assert cli.main(["connect", "all"], env=env) == 0
    result = connections.connect(row.id, env)
    assert result.ok and not result.changed and result.left is None
    assert [file.read_bytes() for file in files] == before
    assert install.inspect("claude-code", env).status == "ok"
    assert connections.disconnect(row.id, env).changed and install.inspect(row.id, env) is None
    assert connections.row(connections.BY_ID[row.id], env).way == "plugin"
    install.install(row.id, env)
    plugin_dir(home / ".claude/plugins/synced/account/amemo", cowork.PLUGIN_API)
    assert "plugin_and_direct" in connections.row(connections.BY_ID[row.id], env).problems
    assert install.prefer_plugin(env)[1] and install.inspect("claude-code", env) is None


def test_replace_saves_the_persons_entry_beside_an_app_only_plugin(env, home, claude_data, capsys):
    rpm_plugin(claude_data)
    config = home / ".claude.json"
    mine = {"mcpServers": {"amemo": {"type": "http", "url": "https://example.org/mcp"}}, "theme": "dark"}
    config.write_text(json.dumps(mine))
    result = connections.connect("claude-code", env)
    assert result.ok and not result.changed and result.notes == [install.OWN_ENTRY]
    command = ["connect", "claude-code", "--replace"]
    assert cli.main([*command, "--dry-run"], env=env) == 0
    assert "would connect" in capsys.readouterr().out
    assert json.loads(config.read_text()) == mine and not list(home.glob(".claude.json.amemo-2*"))
    assert cli.main(command, env=env) == 0
    assert "claude-code: connected" in capsys.readouterr().out
    copy, = home.glob(".claude.json.amemo-2*")
    assert json.loads(copy.read_text()) == mine
    saved = json.loads(config.read_text())
    assert saved["theme"] == "dark"
    assert saved["mcpServers"]["amemo"] == install.mcp_entry(install.amemo_command(env)[0], "claude-code")


def test_the_claude_command_uses_its_own_list_even_with_an_app_plugin(env, claude_data, claude):
    rpm_plugin(claude_data)
    rows = by_id(connections.rows(env))
    assert rows["claude-desktop"].state == "connected" and rows["claude-code"].state == "not_connected"
    assert install.synced_plugin(env) is None


def test_an_old_rpm_plugin_needs_a_person_to_update_it(env, home, claude_data):
    from amemo.agents import families

    (home / ".claude").mkdir()
    rpm_plugin(claude_data, account="bb112233", updated=10)     # the previous account has a good copy
    rpm_plugin(claude_data, api=cowork.MIN_PLUGIN_API - 1)
    rows = connections.rows(env)
    app = by_id(rows)["claude-desktop"]
    assert (app.state, app.way, app.actions) == ("old_version", "upload", ["check"])
    assert connections.check(app.id, env).reason == "old_version"
    result = connections.connect(app.id, env)
    assert not result.ok and result.left == "decide" and not (claude_data / "claude_desktop_config.json").exists()
    assert by_id(rows)["claude-code"].state == "not_connected"
    listed = families.build(rows, env, None)
    place, = [p for f in listed["families"] for p in f["places"] if p["id"] == app.id]
    assert (place["state"], place["reason"], place["action"]) == ("failed", "old_plugin", None)


def test_connect_all_adds_no_second_way_beside_a_plugin_of_the_account(env, home, tmp_path, monkeypatch):
    """After the Windows setup the plugin is in the account and has not called yet."""
    from amemo.agents import families, platforms

    monkeypatch.setattr(platforms, "system_name", lambda system=None: "darwin")
    config = platforms.desktop_config(env, "darwin")
    config.parent.mkdir(parents=True)
    copy = plugin_dir(home / ".claude" / "plugins" / "synced" / "01abc" / "amemo", cowork.PLUGIN_API)
    desktop, state = connections.BY_ID["claude-desktop"], tmp_path / "state"

    def place() -> tuple:
        listed = families.build(connections.rows(env, state), env, state)
        found, = [p for family in listed["families"] for p in family["places"] if p["id"] == "claude-desktop"]
        return found["action"], found["note"], "claude-desktop" in listed["connect_all"]
    assert place() == ("connect", "account_copy", False)
    left = {r.program: r for r in connections.connect_all(env, state)}["claude-desktop"]
    assert (left.ok, left.left) == (False, "decide") and not config.exists()
    assert connections.connect("claude-desktop", env, state_dir=state).left == "restart"         # its own button does
    assert config.exists() and connections.row(desktop, env).problems == ["desktop_and_app"]
    assert connections.disconnect("claude-desktop", env, state).changed
    shutil.rmtree(copy)
    plugin_dir(copy, None, "0.1.0a11")                                           # too old to count as a way
    assert place() == ("connect", None, True)
    results = {r.program: r for r in connections.connect_all(env, state)}
    assert results["claude-desktop"].left == "restart" and config.exists()
    assert not (home / cowork.FILENAME).exists()                                 # no plugin file for the person


def plugin_list(home, **plugins) -> str:
    """The answer of `claude plugin list --json`: origin → the version of the plugin's wiring."""
    return json.dumps([{"id": f"amemo@{origin}", "enabled": True,
                        "installPath": str(plugin_dir(home / "cache" / origin, api, f"{origin}-{api}"))}
                       for origin, api in plugins.items()])


def test_an_old_copy_of_the_account_is_not_a_fault_of_claude_code(env, home, claude):
    """Claude Code does not load amemo@synced beside amemo@amemo: the row was red for ever, and no press helped."""
    plugin_dir(home / ".claude" / "plugins" / "synced" / "x" / "amemo", None, "0.1.0a11")
    env = {**env, "STUB_PLUGINS": plugin_list(home, synced=None, amemo=cowork.PLUGIN_API)}
    row = connections.row(connections.BY_ID["claude-code"], env)
    assert (row.state, row.problems, row.plugin_api) == ("never_called", [], cowork.PLUGIN_API)
    assert row.plugin_version == f"amemo-{cowork.PLUGIN_API}" and "update_plugin" not in row.actions
    assert connections.check("claude-code", {**env, "AMEMO_URL": "http://127.0.0.1:9"}).reason == "service_down"


def test_an_old_own_plugin_is_updated_and_the_answer_is_what_happened(env, home, claude):
    env = {**env, "STUB_PLUGINS": plugin_list(home, amemo=None)}
    row = connections.row(connections.BY_ID["claude-code"], env)
    assert row.state == "old_version" and "update_plugin" in row.actions
    result = connections.connect("claude-code", env)               # Claude Code kept the old one
    assert not result.ok and result.error == "Claude Code keeps the old one"     # the reason alone, said once
    assert ["plugin", "marketplace", "update", "amemo"] in claude()
    assert ["plugin", "update", "amemo@amemo", "--scope", "user"] in claude()
    shutil.rmtree(home / "cache" / "amemo")
    plugin_dir(home / "cache" / "amemo", cowork.PLUGIN_API)        # now it did update
    first = connections.connect("claude-code", env)                # the settings of the catalogue are written
    again = connections.connect("claude-code", env)
    assert first.ok and first.changed and again.ok and not again.changed


def test_claude_code_plugin_and_direct_install_at_once(env, home, claude):
    root = plugin_dir(home / "cache" / "amemo", cowork.PLUGIN_API)
    env = {**env, "STUB_PLUGINS": json.dumps([{"id": "amemo@amemo", "enabled": True, "installPath": str(root)}])}
    install.install("claude-code", env)                     # a direct installation as well
    row = connections.row(connections.BY_ID["claude-code"], env)
    assert row.way == "plugin" and "plugin_and_direct" in row.problems and "fix" in row.actions
    assert row.state == "never_called"


def test_without_the_claude_command_the_plugin_is_judged_by_its_files(env, home):
    """Claude Code inside the Claude app has no command in PATH: a direct installation beside the plugin of the account
    connected amemo twice."""
    plugin_dir(home / ".claude" / "plugins" / "synced" / "01abc" / "amemo", cowork.PLUGIN_API)
    code, settings = connections.BY_ID["claude-code"], home / ".claude" / "settings.json"
    row = connections.row(code, env)
    assert (row.state, row.way, row.problems) == ("never_called", "plugin", [])
    assert install.prefer_plugin(env)[1] and not connections.connect("claude-code", env).changed
    assert install.inspect("claude-code", env) is None and not settings.exists()
    settings.write_text(json.dumps({"enabledPlugins": {"amemo@synced": False}}))        # the person turned it off
    assert not install.prefer_plugin(env)[1] and connections.row(code, env).way == "direct"
    kept = json.loads(settings.read_text())
    settings.write_text(json.dumps({**kept, "enabledPlugins": {"amemo@amemo": True}}))  # the one of the catalogue
    assert "plugin_and_direct" in connections.row(code, env).problems
    assert install.prefer_plugin(env)[1] and install.inspect("claude-code", env) is None


def test_connect_all_keeps_the_persons_own_claude_code_entry_beside_a_plugin(env, home):
    plugin_dir(home / ".claude" / "plugins" / "synced" / "01abc" / "amemo", cowork.PLUGIN_API)
    own = json.dumps({"mcpServers": {"amemo": {"type": "http", "url": "https://amemo.example.org/mcp"}}})
    (home / ".claude.json").write_text(own)
    assert "fix" not in connections.row(connections.BY_ID["claude-code"], env).actions
    assert all(r.program != "claude-code" for r in connections.connect_all(env))
    shutil.rmtree(home / ".claude" / "plugins")
    row = connections.row(connections.BY_ID["claude-code"], env)       # the entry alone: described by hand, not a fault
    assert (row.way, row.state) == ("manual", "never_called") and not {"fix", "switch_plugin"} & set(row.actions)
    assert all(r.program != "claude-code" for r in connections.connect_all(env))
    assert connections.connect("claude-code", env).code == "other_entry"          # nor does «Повторить» of a broken row
    assert (home / ".claude.json").read_text() == own


def test_the_plugin_of_claude_code_goes_beside_the_persons_own_entry_only_in_its_place(env, home, claude):
    """The plugin beside an entry the person wrote is amemo twice: refused; with replace the entry goes."""
    config = home / ".claude.json"
    own = json.dumps({"mcpServers": {"amemo": {"command": "wsl.exe", "args": ["--", "amemo", "mcp"]}}})
    config.write_text(own)
    assert connections.connect("claude-code", env).code == "other_entry"
    assert not [c for c in claude() if c[:2] == ["plugin", "install"]]
    env = {**env, "STUB_PLUGINS": plugin_list(home, amemo=cowork.PLUGIN_API)}
    assert connections.connect("claude-code", env, replace=True).ok
    assert ["mcp", "remove", "--scope", "user", "amemo"] in claude()
    assert [copy.read_text() for copy in home.glob(".claude.json.amemo-2*")] == [own]


def test_connect_claude_code_uses_the_marketplace_with_auto_update_and_drops_the_direct_install(env, home, claude):
    install.install("claude-code", env)
    settings = home / ".claude" / "settings.json"
    data = json.loads(settings.read_text())
    data["model"] = "opus"
    settings.write_text(json.dumps(data))
    root = plugin_dir(home / "cache" / "amemo", cowork.PLUGIN_API)
    listed = json.dumps([{"id": "amemo@amemo", "enabled": True, "installPath": str(root)}])
    stub = Path(env["PATH"]) / "claude"                     # the list shows the plugin once it is installed
    stub.write_text(stub.read_text().replace(
        'print(os.environ.get("STUB_PLUGINS", "[]"))',
        'print(os.environ.get("STUB_PLUGINS", "[]") if not any("install" in json.loads(l) for l in '
        f'open(os.environ["STUB_LOG"]).read().splitlines()) else {listed!r})'))
    result = connections.connect("claude-code", env)
    assert result.ok, result.error
    calls = claude()
    assert ["plugin", "marketplace", "add", "empty-complete/amemo#plugin-stable", "--scope", "user"] in calls
    assert ["plugin", "install", "amemo@amemo", "--scope", "user"] in calls
    after = json.loads(settings.read_text())
    assert after["model"] == "opus"
    assert after["extraKnownMarketplaces"]["amemo"] == {
        "source": {"source": "github", "repo": "empty-complete/amemo", "ref": "plugin-stable"}, "autoUpdate": True}
    assert "hooks" not in after or not any(install.is_our_hook(h) for groups in after["hooks"].values()
                                           for g in groups for h in g.get("hooks", []))


def test_a_failed_plugin_install_leaves_no_marketplace_and_falls_back_to_the_direct_install(env, home, claude):
    result = connections.connect("claude-code", {**env, "STUB_EXIT": "1"})
    assert result.ok and any("direct installation" in n for n in result.notes)
    settings = json.loads((home / ".claude" / "settings.json").read_text())
    assert "extraKnownMarketplaces" not in settings
    assert install.inspect("claude-code", env) is not None


def test_connect_all_connects_every_found_program_once_and_leaves_an_old_account_plugin_to_the_person(env, home):
    for folder in (".codex", ".cursor", ".gemini"):
        (home / folder).mkdir()
    plugin_dir(home / ".claude" / "plugins" / "synced" / "x" / "amemo", None)
    results = {r.program: r for r in connections.connect_all(env)}
    assert {"codex", "cursor", "gemini", "claude-code"} == set(results)
    assert all(r.ok for r in results.values()), results
    assert not (home / cowork.FILENAME).exists()
    again = {r.program for r in connections.connect_all(env)}
    assert not again & {"codex", "cursor", "gemini"}


def test_cloud_programs_cannot_be_connected(env):
    assert not connections.connect("chatgpt", env).ok
    assert connections.check("chatgpt", env).reason == "not_configured"


# --- проверка ---

def test_check_runs_the_programs_own_command(env, home, tmp_path):
    script = tmp_path / "server.py"
    script.write_text(SERVER)
    path = home / ".cursor" / "mcp.json"
    path.parent.mkdir()
    for mode, reason in (("ok", "ok"), ("fail", "failed")):
        path.write_text(json.dumps({"mcpServers": {"amemo": {"command": sys.executable, "args": [str(script), mode]}}}))
        # Cursor itself gets an address from amemo; a command entry is read the same way
        assert connections.check("cursor", env).reason == reason
    path.write_text(json.dumps({"mcpServers": {"amemo": {"command": str(tmp_path / "nowhere")}}}))
    assert connections.check("cursor", env).reason == "not_configured"
    path.write_text(json.dumps({"mcpServers": {}}))
    assert connections.check("cursor", env).reason == "not_configured"


def test_check_by_address_tells_that_the_service_is_down(env):
    install.install("gemini", {**env, "AMEMO_URL": "http://127.0.0.1:9"})
    result = connections.check("gemini", env)
    assert result.reason == "service_down" and not result.ok


# --- журнал обращений и мастер ---

def test_seen_record_is_throttled_and_keeps_no_request_data(tmp_path):
    seen.forget()
    ticks = iter([0.0, 10.0, 100.0])
    assert seen.record(tmp_path, "model:codex", clock=lambda: next(ticks))
    assert not seen.record(tmp_path, "model:codex", clock=lambda: next(ticks))
    assert seen.record(tmp_path, "model:codex", 2, clock=lambda: next(ticks))
    assert not seen.record(tmp_path, "person:ann")
    data = seen.read(tmp_path)
    assert set(data) == {"model:codex"} and data["model:codex"]["plugin"] == 2 and data["model:codex"]["at"]
    assert seen.plugin_api("2") == 2 and seen.plugin_api("x") is None and seen.plugin_api(None) is None
    (tmp_path / seen.FILENAME).write_text("{broken")
    assert seen.read(tmp_path) == {}


def test_wizard_opens_once(tmp_path):
    assert connections.wizard_due(tmp_path)
    connections.wizard_done(tmp_path, {"connect": "accepted", "cloud": "skipped", "x": "maybe"})
    assert not connections.wizard_due(tmp_path)
    saved = json.loads((tmp_path / connections.WIZARD_FILE).read_text())
    assert saved["steps"] == {"connect": "accepted", "cloud": "skipped"}
    (tmp_path / connections.WIZARD_FILE).write_text(json.dumps({"wizard": 0}))
    assert connections.wizard_due(tmp_path)                 # a newer wizard opens once more

    connections.wizard_done(tmp_path, {})                   # nothing to offer: seen quietly for this amemo
    assert not connections.wizard_due(tmp_path)
    saved = json.loads((tmp_path / connections.WIZARD_FILE).read_text())
    assert saved["quiet"] is True
    saved["amemo"] = "0.0.1"                                 # after an amemo update it is offered once more
    (tmp_path / connections.WIZARD_FILE).write_text(json.dumps(saved))
    assert connections.wizard_due(tmp_path)


# --- CLI ---

def test_cli_lists_connects_and_checks(env, home, capsys):
    (home / ".cursor").mkdir()
    assert cli.main(["connect", "--json"], env=env) == 0
    rows = {r["id"]: r for r in json.loads(capsys.readouterr().out)["programs"]}
    assert rows["cursor"]["state"] == "not_connected"
    assert cli.main(["connect", "cursor"], env=env) == 0
    assert "cursor: connected" in capsys.readouterr().out
    assert cli.main(["connect", "cursor", "--check", "--json"], env={**env, "AMEMO_URL": "http://127.0.0.1:9"}) != 0
    assert cli.main(["connect", "nothing"], env=env) == 2


# --- HTTP ---

@pytest.fixture
def app(serve, pg, docs, tmp_path, env, monkeypatch):
    monkeypatch.setattr(connections, "environment", lambda: dict(env))
    client = serve({"AMEMO_DOCS": str(docs), "AMEMO_STATE": str(tmp_path / "state")})
    client.get(f"{V1}/session", headers=PERSON)               # the person's cookie
    return client


def test_http_lists_and_connects_for_the_person_only(app, home):
    from contract import check as contract_check

    (home / ".cursor").mkdir()
    listed = contract_check(app.get(f"{V1}/connections", headers=PERSON), "/connections", "get")
    assert listed["wizard_due"] is True
    assert {r["id"]: r for r in listed["programs"]}["cursor"]["state"] == "not_connected"
    done = contract_check(app.post(f"{V1}/connections/connect", json={"program": "all"}, headers=PERSON),
                          "/connections/connect", "post")
    assert [r["program"] for r in done["results"] if r["program"] == "cursor"] == ["cursor"]
    assert {r["id"]: r for r in done["programs"]}["cursor"]["state"] == "never_called"
    checked = contract_check(app.post(f"{V1}/connections/check", json={"program": "cursor"}, headers=PERSON),
                             "/connections/check", "post")
    assert checked["reason"] in ("ok", "service_down", "failed")
    wizard = app.post(f"{V1}/connections/wizard", json={"steps": {"connect": "accepted"}}, headers=PERSON)
    assert wizard.json() == {"wizard_due": False}
    assert app.get(f"{V1}/connections", headers=PERSON).json()["wizard_due"] is False
    bad = app.post(f"{V1}/connections/connect", json={"program": "nothing"}, headers=PERSON)
    assert bad.status_code == 400


def test_http_disconnect_removes_only_what_amemo_wrote_and_keeps_the_backup(app, home):
    """«Отключить»: сервер amemo уходит из настроек программы, чужой остаётся, копия .amemo-backup — тоже."""
    import json

    from contract import check as contract_check

    config = home / ".cursor" / "mcp.json"
    config.parent.mkdir()
    config.write_text(json.dumps({"mcpServers": {"mine": {"command": "my-tool"}}}), encoding="utf-8")
    app.post(f"{V1}/connections/connect", json={"program": "cursor"}, headers=PERSON)
    row = {r["id"]: r for r in app.get(f"{V1}/connections", headers=PERSON).json()["programs"]}["cursor"]
    assert "disconnect" in row["actions"] and row["state"] != "not_connected"
    assert "amemo" in json.loads(config.read_text(encoding="utf-8"))["mcpServers"]
    refused = app.post(f"{V1}/connections/disconnect", json={"program": "cursor"},
                       headers={**PERSON, "X-Amemo-Agent": "model:helper"})
    assert refused.status_code == 403
    done = contract_check(app.post(f"{V1}/connections/disconnect", json={"program": "cursor"}, headers=PERSON),
                          "/connections/disconnect", "post")
    assert done["results"][0]["ok"] and done["results"][0]["changed"]
    row = {r["id"]: r for r in done["programs"]}["cursor"]
    assert row["state"] == "not_connected" and "disconnect" not in row["actions"]
    assert json.loads(config.read_text(encoding="utf-8"))["mcpServers"] == {"mine": {"command": "my-tool"}}
    assert (config.parent / "mcp.json.amemo-backup").exists()
    cloud = app.post(f"{V1}/connections/disconnect", json={"program": "chatgpt"}, headers=PERSON).json()
    assert cloud["results"][0]["ok"] is False


def test_http_gives_places_and_only_the_person_can_wake_wsl(app, home, env, monkeypatch):
    from contract import check as contract_check

    from amemo.agents import hostpath, wsl

    (home / ".cursor").mkdir()
    monkeypatch.setattr(hostpath, "wsl_distros", lambda: ["Debian", "docker-desktop"])
    looks = []
    monkeypatch.setattr(wsl, "look", lambda name, env, state: looks.append(name) or wsl.Look(("codex",)))
    listed = contract_check(app.get(f"{V1}/connections", headers=PERSON), "/connections", "get")
    places = {p["id"]: p for family in listed["families"] for p in family["places"]}
    assert places["cursor"]["action"] == "connect" and listed["connect_all"] == ["cursor"]
    assert places["wsl:Debian"]["state"] == "unchecked" and "wsl:docker-desktop" not in places
    assert looks == []
    for path, body in (("connect", {"program": "all", "family": "chatgpt"}),
                       ("connect", {"program": "codex@wsl:Debian"}), ("disconnect", {"program": "codex@wsl:Debian"})):
        refused = app.post(f"{V1}/connections/{path}", json=body, headers={**PERSON, "X-Amemo-Agent": "model:helper"})
        assert refused.status_code == 403 and refused.json()["code"] == "person_required"
    for body in ({"program": "codex", "family": "chatgpt"}, {"program": "all", "family": "wsl"},
                 {"program": "all", "family": None}, {"program": "codex@wsl:Debian", "replace": True}):
        assert app.post(f"{V1}/connections/connect", json=body, headers=PERSON).status_code == 400
    command = contract_check(app.post(f"{V1}/connections/connect", json={"program": "codex@wsl:Debian"},
                                      headers=PERSON), "/connections/connect", "post")["results"][0]
    assert command["left"] == "command" and "--place wsl:Debian" in command["command"] and not command["changed"]
    assert command["code"] == "no_wsl" and looks == []
    found = contract_check(app.post(f"{V1}/connections/look", json={"place": "wsl:Debian"}, headers=PERSON),
                           "/connections/look", "post")
    assert looks == ["Debian"] and found["found"] == ["codex@wsl:Debian"]
    for path, body in (("look", {"place": "wsl:nowhere"}), ("connect", {"program": "codex@wsl:nowhere"}),
                       ("connect", {"program": "cursor@wsl:Debian"}), ("check", {"program": "codex@wsl:Debian"})):
        assert app.post(f"{V1}/connections/{path}", json=body, headers=PERSON).status_code == 400, body
    refused = app.post(f"{V1}/connections/look", json={"place": "wsl:Debian"},
                       headers={**PERSON, "X-Amemo-Agent": "model:helper"})
    assert refused.status_code == 403 and looks == ["Debian"]
    calls = []

    def connect(program, name, env, state, *, replace, shown):
        calls.append((program, name, replace, shown))
        return connections.Result(wsl.place(program, name), True, True, left="restart")

    monkeypatch.setattr(wsl, "connect", connect)
    done = contract_check(app.post(f"{V1}/connections/connect", json={"program": "all", "family": "chatgpt"},
                                   headers=PERSON), "/connections/connect", "post")
    assert [r["program"] for r in done["results"]] == ["codex@wsl:Debian"] and looks == ["Debian"] * 2
    assert calls == [("codex", "Debian", False, None)]
    replace = {"program": "codex@wsl:Debian", "replace": True, "shown": "sha256:shown"}
    assert app.post(f"{V1}/connections/connect", json=replace, headers=PERSON).status_code == 200
    assert calls[-1] == ("codex", "Debian", True, "sha256:shown")


def test_http_refuses_a_model_and_an_agent_header(app):
    with_agent = app.post(f"{V1}/connections/connect", json={"program": "all"},
                          headers={**PERSON, "X-Amemo-Agent": "model:helper"})
    assert with_agent.status_code == 403 and with_agent.json()["code"] == "person_required"
    app.cookies.clear()
    assert app.get(f"{V1}/connections").status_code == 403
    refused = app.post(f"{V1}/connections/check", json={"program": "codex"})
    assert refused.status_code == 403 and refused.json()["code"] == "person_required"


def test_one_plugin_in_claude_code_and_in_the_claude_app_has_separate_last_calls(env, tmp_path):
    seen.forget()
    assert seen.record(tmp_path, "model:cowork", 2, client="claude-code")
    log = seen.read(tmp_path)
    code = connections._last_seen(connections.BY_ID["claude-code"], log)
    app = connections._last_seen(connections.BY_ID["claude-desktop"], log)
    assert code[0] and code[1] == 2 and app == (None, None)
    assert seen.record(tmp_path, "model:cowork", 2, client="claude-ai")
    assert connections._last_seen(connections.BY_ID["claude-desktop"], seen.read(tmp_path))[0]


def test_check_tells_the_server_that_it_is_a_probe(env, home, tmp_path):
    script = tmp_path / "server.py"
    marker = tmp_path / "probe.txt"
    script.write_text(SERVER.replace("import json, sys", f"import json, os, sys\nopen({str(marker)!r}, 'w')"
                                     f".write(os.environ.get('AMEMO_PROBE', ''))"))
    path = home / ".cursor" / "mcp.json"
    path.parent.mkdir()
    path.write_text(json.dumps({"mcpServers": {"amemo": {"command": sys.executable, "args": [str(script), "ok"]}}}))
    assert connections.check("cursor", env).reason == "ok"
    assert marker.read_text() == "1"


def test_marketplace_keeps_the_persons_auto_update_and_foreign_source():
    off = {"extraKnownMarketplaces": {"amemo": {"source": {"source": "github", "repo": "empty-complete/amemo"},
                                                "autoUpdate": False}}}
    entry = connections.marketplace_settings(off)["extraKnownMarketplaces"]["amemo"]
    assert entry["autoUpdate"] is False and entry["source"]["ref"] == "plugin-stable"
    dev = {"extraKnownMarketplaces": {"amemo": {"source": {"source": "directory", "path": "/src/amemo"}}}}
    assert connections.marketplace_settings(dev) == dev
    assert connections.other_marketplace(dev) == {"source": "directory", "path": "/src/amemo"}


def test_a_foreign_amemo_marketplace_is_shown_on_the_claude_code_row(env, home):
    (home / ".claude").mkdir()
    (home / ".claude" / "settings.json").write_text(json.dumps(
        {"extraKnownMarketplaces": {"amemo": {"source": {"source": "directory", "path": "/src/amemo"}}}}))
    row = connections.row(connections.BY_ID["claude-code"], env)
    assert "other_marketplace" in row.problems and "/src/amemo" in row.detail


def test_autostart_outside_windows_is_read_from_the_login_entries_and_listed(env, monkeypatch, tmp_path):
    monkeypatch.setattr(connections.os, "name", "posix")
    monkeypatch.setattr(connections, "_in_container", lambda: False)
    monkeypatch.setattr(connections, "_autostart_files",
                        lambda home, config: sorted((config / "autostart").glob("*.desktop")))
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    home = tmp_path / "home"
    assert connections.autostart(home) is False               # Linux or macOS without an entry: say so
    folder = home / ".config" / "autostart"
    folder.mkdir(parents=True)
    (folder / "timer.desktop").write_text("[Desktop Entry]\nExec=/usr/bin/amemo maintain run\n")
    assert connections.autostart(home) is False               # the maintenance pass is not the service
    (folder / "amemo.desktop").write_text("[Desktop Entry]\nExec=/home/a/.venv/bin/amemo serve --port 8767\n")
    assert connections.autostart(home) is True
    monkeypatch.setattr(connections, "_in_container", lambda: True)
    assert connections.autostart(home) is None                # in a container the host decides
    monkeypatch.setattr(connections, "autostart", lambda: False)
    assert connections.summary(env)["autostart"] is False


def test_a_launchd_agent_and_an_enabled_systemd_unit_count_as_autostart(monkeypatch, tmp_path):
    import plistlib
    monkeypatch.setattr(connections.os, "name", "posix")
    monkeypatch.setattr(connections, "_in_container", lambda: False)
    agents = tmp_path / "Library" / "LaunchAgents"
    agents.mkdir(parents=True)
    job = {"Label": "app.amemo", "ProgramArguments": ["/usr/local/bin/amemo", "serve"], "RunAtLoad": True}
    (agents / "amemo.plist").write_bytes(plistlib.dumps(job, fmt=plistlib.FMT_BINARY))   # binary plists too
    assert connections._starts_amemo(agents / "amemo.plist")
    (agents / "amemo.plist").write_bytes(plistlib.dumps({**job, "RunAtLoad": False}))
    assert not connections._starts_amemo(agents / "amemo.plist")              # launchd does not start it at login
    (agents / "amemo.plist").write_bytes(plistlib.dumps({**job, "RunAtLoad": False, "KeepAlive": True}))
    assert connections._starts_amemo(agents / "amemo.plist")
    wants = tmp_path / ".config" / "systemd" / "user" / "default.target.wants"
    wants.mkdir(parents=True)
    (wants / "amemo.service").write_text("[Service]\nExecStart=/usr/bin/python3 -m amemo.service\n")
    found = connections._autostart_files(tmp_path, tmp_path / ".config")
    assert {p.name for p in found} >= {"amemo.plist", "amemo.service"}
    assert connections._starts_amemo(wants / "amemo.service")


def test_a_broken_plist_is_not_autostart_and_does_not_break_the_answer(env, monkeypatch, tmp_path):
    monkeypatch.setattr(connections.os, "name", "posix")
    monkeypatch.setattr(connections, "_in_container", lambda: False)
    agents = tmp_path / "Library" / "LaunchAgents"
    agents.mkdir(parents=True)
    (agents / "half.plist").write_text('<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>'
                                       "<key>RunAtLoad</key><true/>")                 # truncated while written
    (agents / "date.plist").write_text("<plist><dict><key>at</key><date>garbage</date></dict></plist>")
    monkeypatch.setattr(connections, "_autostart_files", lambda home, config: sorted(agents.glob("*.plist")))
    assert connections.autostart(tmp_path, {}) is False
    assert connections.summary(env)["autostart"] is False


def test_a_disabled_desktop_entry_is_not_autostart_and_xdg_config_home_is_read(monkeypatch, tmp_path):
    monkeypatch.setattr(connections.os, "name", "posix")
    monkeypatch.setattr(connections, "_in_container", lambda: False)
    home, config = tmp_path / "home", tmp_path / "xdg"
    folder = config / "autostart"
    folder.mkdir(parents=True)
    entry = "[Desktop Entry]\nExec=/usr/bin/amemo serve\n"
    (folder / "amemo.desktop").write_text(entry)
    env = {"XDG_CONFIG_HOME": str(config)}
    assert connections.autostart(home, env) is True                     # found under XDG_CONFIG_HOME
    assert connections.autostart(home, {}) is False                      # not under ~/.config
    (folder / "amemo.desktop").write_text(entry + "Hidden=true\n")
    assert connections.autostart(home, env) is False
    (folder / "amemo.desktop").write_text(entry + "X-GNOME-Autostart-enabled=false\n")
    assert connections.autostart(home, env) is False


def test_a_kimi_command_alone_is_not_kimi_code(env, tmp_path):
    fake = Path(env["PATH"]) / "kimi"
    fake.write_text("#!/bin/sh\n")
    fake.chmod(0o755)
    assert not connections.row(connections.BY_ID["kimi"], env).installed


def test_a_working_direct_claude_code_install_is_not_switched_by_connect_all(env, home):
    install.install("claude-code", env)
    row = connections.row(connections.BY_ID["claude-code"], env)
    assert row.way == "direct" and "switch_plugin" in row.actions and "connect" not in row.actions
    assert all(r.program != "claude-code" for r in connections.connect_all(env))


def test_a_dry_run_says_would_and_writes_nothing(env, home, capsys):
    (home / ".cursor").mkdir()
    assert cli.main(["connect", "cursor", "--dry-run"], env=env) == 0
    assert "cursor: would connect" in capsys.readouterr().out
    assert not (home / ".cursor" / "mcp.json").exists()
    assert not list(home.rglob("connections.lock"))            # a dry run leaves no lock file either


def test_the_claude_code_plugin_list_is_read_once_a_minute(env, claude):
    connections.forget_plugins()
    connections.claude_plugins(env)
    connections.claude_plugins(env)
    assert [c for c in claude() if c[:2] == ["plugin", "list"]] == [["plugin", "list", "--json"]]
    connections.forget_plugins()
    connections.claude_plugins(env)
    assert len([c for c in claude() if c[:2] == ["plugin", "list"]]) == 2


def test_without_the_release_branch_there_is_no_switch_and_no_plugin_attempt(env, home, claude, release_ref):
    release_ref["exists"] = False
    install.install("claude-code", env)
    row = connections.row(connections.BY_ID["claude-code"], env)
    assert "switch_plugin" not in row.actions
    install.uninstall("claude-code", env)
    result = connections.connect("claude-code", env)
    assert result.ok and any("does not exist yet" in n for n in result.notes)
    assert not [c for c in claude() if c[:2] in (["plugin", "marketplace"], ["plugin", "install"])]


def test_an_entry_for_our_repo_without_a_ref_is_updated_before_the_plugin_is_added(env, home, claude):
    (home / ".claude").mkdir()
    settings = home / ".claude" / "settings.json"
    settings.write_text(json.dumps({"extraKnownMarketplaces": {"amemo": {
        "source": {"source": "github", "repo": "empty-complete/amemo"}, "autoUpdate": False}}}))
    connections.connect("claude-code", {**env, "STUB_EXIT": "1"})
    entry = json.loads(settings.read_text())["extraKnownMarketplaces"]["amemo"]
    assert entry["source"]["ref"] == "plugin-stable" and entry["autoUpdate"] is False


def test_the_release_branch_answer_is_kept_for_an_hour(monkeypatch):
    monkeypatch.undo()                                     # drop the autouse stub: test the real check
    calls = []

    class Answer:
        status = 200

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

    def fake(request, timeout):
        calls.append((request.full_url, timeout))
        return Answer()

    monkeypatch.setattr(connections.urllib.request, "urlopen", fake)
    monkeypatch.setattr(connections, "_REF", {})
    assert connections.release_ref() is True and connections.release_ref() is True
    assert len(calls) == 1 and calls[0][0].endswith("/git/ref/heads/plugin-stable") and calls[0][1] <= 5


def test_a_replace_goes_only_while_the_file_holds_the_text_that_was_shown(env, home):
    (home / ".codex").mkdir()
    install.install("codex", env)
    config = home / ".codex" / "config.toml"
    config.write_text(config.read_text() + '\n[mcp_servers.amemo]\ncommand = "old"\n', encoding="utf-8")
    shown = connections.row(connections.BY_ID["codex"], env).conflict["hash"]
    config.write_text(config.read_text().replace('"old"', '"edited meanwhile"'), encoding="utf-8")
    before = config.read_text()
    result = connections.connect("codex", env, replace=True, shown=shown)
    assert not result.ok and "changed after you looked" in result.error and config.read_text() == before
    fresh = connections.row(connections.BY_ID["codex"], env).conflict["hash"]
    assert connections.connect("codex", env, replace=True, shown=fresh).ok


def test_http_replace_needs_the_shown_hash(app):
    bad = app.post(f"{V1}/connections/connect", json={"program": "codex", "replace": True}, headers=PERSON)
    assert bad.status_code == 400 and "shown" in bad.json()["detail"]


def test_kimi_code_is_found_in_kimi_code_home(env, tmp_path):
    folder = tmp_path / "kimi-home"
    folder.mkdir()
    assert connections.row(connections.BY_ID["kimi"], {**env, "KIMI_CODE_HOME": str(folder)}).installed


@pytest.mark.serial(reason="measures time")
def test_the_screen_never_waits_for_github_for_the_release_branch(monkeypatch):
    import threading
    import time

    monkeypatch.undo()                                     # the real check, with a fake network
    calls, gate = [], threading.Event()

    class Answer:
        status = 200

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

    def slow(request, timeout):
        calls.append(timeout)
        if len(calls) > 1:
            gate.wait(5)                                   # the refresh is slow: the screen must not wait for it
        return Answer()

    monkeypatch.setattr(connections.urllib.request, "urlopen", slow)
    monkeypatch.setattr(connections, "_REF", {})
    assert connections.release_ref() is True and calls == [connections.REF_FIRST_TIMEOUT] and calls[0] <= 1
    connections._REF["ref"] = (time.monotonic() - connections.REF_CACHE_FOR - 1, False)   # stale and «no»
    started = time.monotonic()
    assert connections.release_ref() is False              # the old answer at once
    assert time.monotonic() - started < 0.5
    gate.set()
    for _ in range(50):
        if connections._REF["ref"][1] is True:
            break
        time.sleep(0.05)
    assert connections._REF["ref"][1] is True               # refreshed in the background


def test_a_lock_that_cannot_be_taken_is_a_result_not_a_crash(env, home, tmp_path):
    (home / ".cursor").mkdir()
    blocked = tmp_path / "state-is-a-file"
    blocked.write_text("")
    result = connections.connect("cursor", env, state_dir=blocked)
    assert not result.ok and "connect lock" in result.error
    everything, = connections.connect_all(env, blocked)
    assert not everything.ok and "connect lock" in everything.error


def test_disconnect_claude_code_removes_the_amemo_plugin_and_the_catalogue_amemo_added(env, home, claude):
    """«Отключить» и удаление приложения: плагин из каталога amemo уходит, каталог — только если его добавил amemo."""
    root = plugin_dir(home / "cache" / "amemo", cowork.PLUGIN_API)
    env = {**env, "STUB_PLUGINS": json.dumps([{"id": "amemo@amemo", "enabled": True, "installPath": str(root)}])}
    result = connections.disconnect("claude-code", env)
    assert result.ok and result.changed, result.error
    calls = claude()
    assert ["plugin", "uninstall", "amemo@amemo", "--scope", "user"] in calls
    assert ["plugin", "marketplace", "remove", cowork.MARKETPLACE, "--scope", "user"] in calls


def test_disconnect_keeps_the_persons_own_amemo_catalogue(env, home, claude):
    settings = home / ".claude" / "settings.json"
    settings.parent.mkdir()
    settings.write_text(json.dumps({"extraKnownMarketplaces": {"amemo": {"source": {"source": "directory",
                                                                                    "path": "/src/amemo"}}}}))
    root = plugin_dir(home / "cache" / "amemo", cowork.PLUGIN_API)
    env = {**env, "STUB_PLUGINS": json.dumps([{"id": "amemo@amemo", "enabled": True, "installPath": str(root)}])}
    assert connections.disconnect("claude-code", env).ok
    calls = claude()
    assert ["plugin", "uninstall", "amemo@amemo", "--scope", "user"] in calls
    assert not [c for c in calls if c[:3] == ["plugin", "marketplace", "remove"]]
    assert connections.disconnect("chatgpt", env).ok is False
