"""amemo пишет сервер MCP в настройки программ: Claude Desktop, Gemini CLI, Cursor, Kimi Code; у Codex — запас
времени на запуск и вручную вставленное второе описание amemo (спецификация 2026-12-15, часть 2).

Всё — на временном HOME; программы не запускаются.
"""
import json
import tomllib
from pathlib import Path

import pytest

from amemo import cli
from amemo.agents import install, platforms


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    from amemo.agents import connections

    monkeypatch.setattr(connections, "release_ref", lambda fresh=False: True)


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
    return {"HOME": str(home), "USERPROFILE": str(home), "PATH": str(bin_dir)}


def read_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


# --- Claude Desktop ---

def test_desktop_paths_per_system(home, env):
    mac, none = platforms.desktop_configs(env, "darwin")
    assert mac == home / "Library" / "Application Support" / "Claude" / "claude_desktop_config.json" and none is None
    assert platforms.desktop_configs(env, "linux") == (None, None)
    win = {**env, "APPDATA": str(home / "Roaming"), "LOCALAPPDATA": str(home / "Local")}
    plain, msix = platforms.desktop_configs(win, "windows")
    assert plain == home / "Roaming" / "Claude" / "claude_desktop_config.json" and msix is None
    assert platforms.desktop_config(win, "windows") == plain


def test_desktop_msix_without_a_private_copy_writes_the_plain_file(home, env, monkeypatch):
    """The Store app reads the real %APPDATA% file while it has no private copy: amemo writes that file and creates
    no copy that would hide the person's later edits."""
    win = {**env, "APPDATA": str(home / "Roaming"), "LOCALAPPDATA": str(home / "Local")}
    package = home / "Local" / "Packages" / "Claude_pzs8sxrjxfjjc"
    package.mkdir(parents=True)
    plain, msix = platforms.desktop_configs(win, "windows")
    assert msix == package / "LocalCache" / "Roaming" / "Claude" / "claude_desktop_config.json"
    assert platforms.desktop_config(win, "windows") == plain
    monkeypatch.setattr(platforms, "system_name", lambda system=None: "windows")
    install.install("claude-desktop", win)
    assert read_json(plain)["mcpServers"]["amemo"]["args"][-3:] == ["mcp", "--agent", "model:claude-desktop"]
    assert not msix.exists()


def test_desktop_msix_with_a_private_copy_writes_the_copy(home, env, monkeypatch):
    win, plain, msix = _store(home, env, monkeypatch)
    msix.parent.mkdir(parents=True)
    msix.write_text(json.dumps({"mcpServers": {"fs": {"command": "fs"}}}), encoding="utf-8")
    install.install("claude-desktop", win)
    assert "amemo" in read_json(msix)["mcpServers"] and not plain.exists()


def test_desktop_keeps_other_servers_and_settings_and_removes_only_its_own(home, env, monkeypatch):
    monkeypatch.setattr(platforms, "system_name", lambda system=None: "darwin")
    path = platforms.desktop_config(env, "darwin")
    path.parent.mkdir(parents=True)
    original = {"globalShortcut": "Ctrl+Space",
                "mcpServers": {"files": {"command": "npx", "args": ["-y", "server-files", "/x"]}}}
    path.write_text(json.dumps(original, indent=2) + "\n", encoding="utf-8")
    report = install.install("claude-desktop", env)
    data = read_json(path)
    assert data["globalShortcut"] == "Ctrl+Space" and data["mcpServers"]["files"] == original["mcpServers"]["files"]
    amemo = data["mcpServers"]["amemo"]
    assert set(amemo) == {"command", "args", "env"} and amemo["env"] == {"AMEMO_AS_MODEL": "claude-desktop"}
    assert path.with_name(path.name + install.BACKUP).exists()
    assert any("Claude Desktop" in note for note in report.notes)
    assert install.install("claude-desktop", env).changes == []          # second install changes nothing
    install.uninstall("claude-desktop", env)
    assert read_json(path) == original


def test_desktop_broken_file_is_not_overwritten(home, env, monkeypatch):
    monkeypatch.setattr(platforms, "system_name", lambda system=None: "darwin")
    path = platforms.desktop_config(env, "darwin")
    path.parent.mkdir(parents=True)
    path.write_text('{"mcpServers": {', encoding="utf-8")
    with pytest.raises(install.InstallError, match="not JSON"):
        install.install("claude-desktop", env)
    assert path.read_text(encoding="utf-8") == '{"mcpServers": {'


def test_desktop_on_linux_is_refused_in_words(env, monkeypatch):
    monkeypatch.setattr(platforms, "system_name", lambda system=None: "linux")
    with pytest.raises(install.InstallError, match="no Linux build"):
        install.install("claude-desktop", env)


# --- адресом: Gemini CLI, Cursor, Kimi Code ---

@pytest.mark.parametrize(("agent", "where", "key"), [
    ("gemini", ".gemini/settings.json", "httpUrl"),
    ("cursor", ".cursor/mcp.json", "url"),
    ("kimi", ".kimi-code/mcp.json", "url"),
])
def test_url_programs_get_the_local_address_and_lose_only_it(home, env, agent, where, key):
    path = home / where
    path.parent.mkdir(parents=True)
    original = {"theme": "dark", "mcpServers": {"other": {key: "https://example.org/mcp"}}}
    path.write_text(json.dumps(original), encoding="utf-8")
    install.install(agent, env)
    server = read_json(path)["mcpServers"]["amemo"]
    assert server == {key: "http://127.0.0.1:8767/mcp", "headers": {"X-Amemo-Agent": f"model:{agent}"}}
    assert read_json(path)["theme"] == "dark"
    assert install.inspect(agent, env).status == "ok"
    install.uninstall(agent, env)
    assert read_json(path) == original


def test_url_programs_follow_amemo_url_and_kimi_home(home, env, tmp_path):
    kimi = tmp_path / "kimi"
    install.install("kimi", {**env, "KIMI_CODE_HOME": str(kimi), "AMEMO_URL": "http://127.0.0.1:9000/"})
    assert read_json(kimi / "mcp.json")["mcpServers"]["amemo"]["url"] == "http://127.0.0.1:9000/mcp"
    assert not (home / ".kimi-code").exists()


def test_server_programs_have_no_project_install(env, tmp_path):
    with pytest.raises(install.InstallError, match="without --project"):
        install.install("cursor", env, tmp_path)


def test_failed_read_back_restores_the_previous_file(home, env, monkeypatch):
    path = home / ".cursor" / "mcp.json"
    path.parent.mkdir()
    path.write_text('{"a": 1}\n', encoding="utf-8")
    monkeypatch.setattr(install, "_parses", lambda path, text: False)
    with pytest.raises(install.InstallError, match="previous contents are restored"):
        install.install("cursor", env)
    assert path.read_text(encoding="utf-8") == '{"a": 1}\n'
    fresh = home / ".gemini" / "settings.json"
    with pytest.raises(install.InstallError):
        install.install("gemini", env)
    assert not fresh.exists()


# --- Codex ---

def test_codex_block_sets_a_startup_timeout(home, env):
    install.install("codex", env)
    server = tomllib.loads((home / ".codex" / "config.toml").read_text())["mcp_servers"]["amemo"]
    assert server["startup_timeout_sec"] == platforms.CODEX_STARTUP == 60


HAND = '[mcp_servers.amemo]\ncommand = "C:\\\\amemo.exe"\nargs = ["mcp"]\n\n[mcp_servers.amemo.env]\nX = "1"\n'


def test_codex_hand_written_duplicate_is_shown_and_replaced_only_on_request(home, env, capsys):
    codex = home / ".codex"
    codex.mkdir()
    config = codex / "config.toml"
    before = 'model = "o4"\n\n' + HAND + '\n[projects."/w"]\ntrust_level = "trusted"\n'
    config.write_text(before, encoding="utf-8")
    with pytest.raises(install.InstallError) as refused:
        install.install("codex", env)
    message = str(refused.value)
    assert "amemo.exe" in message and "startup_timeout_sec" in message and "--replace" in message
    assert config.read_text(encoding="utf-8") == before
    install.install("codex", env, replace=True)
    parsed = tomllib.loads(config.read_text(encoding="utf-8"))
    assert parsed["model"] == "o4" and parsed["projects"] == {"/w": {"trust_level": "trusted"}}
    assert parsed["mcp_servers"]["amemo"]["command"] != "C:\\amemo.exe"
    assert config.read_text(encoding="utf-8").count("[mcp_servers.amemo]") == 1


def test_codex_second_table_next_to_the_block_is_found_although_the_file_does_not_parse(home, env):
    install.install("codex", env)
    config = home / ".codex" / "config.toml"
    config.write_text(config.read_text(encoding="utf-8") + "\n" + HAND, encoding="utf-8")
    with pytest.raises(tomllib.TOMLDecodeError):
        tomllib.loads(config.read_text(encoding="utf-8"))           # the owner's case: Codex fails to start
    with pytest.raises(install.InstallError, match="outside the block"):
        install.install("codex", env)
    assert cli.main(["install", "codex", "--replace"], env=env) == 0
    text = config.read_text(encoding="utf-8")
    assert text.count("[mcp_servers.amemo]") == 1 and "amemo.exe" not in text
    tomllib.loads(text)


def test_outside_tables_ignore_the_amemo_block_and_other_tables():
    text = ('[a]\nx = 1\n\n[mcp_servers.amemo]\ncommand = "x"\n[mcp_servers.amemo.env]\nA = "1"\n\n[b]\ny = 2\n'
            '# amemo:begin — m\n[mcp_servers.amemo]\ncommand = "y"\n# amemo:end\n[mcp_servers."amemo"]\ncommand = "z"\n')
    spans = install.outside_tables(text)
    assert [text[a:b] for a, b in spans] == [
        '[mcp_servers.amemo]\ncommand = "x"\n[mcp_servers.amemo.env]\nA = "1"\n\n', '[mcp_servers."amemo"]\ncommand = "z"\n']
    assert install.outside_tables('[mcp_servers.other]\ncommand = "o"\n') == []


def test_cli_lists_the_new_programs(home, env, capsys, monkeypatch):
    assert cli.main(["install", "cursor", "--json"], env=env) == 0
    data = json.loads(capsys.readouterr().out)
    assert data["agent"] == "cursor" and data["changes"] == [{"path": str(home / ".cursor" / "mcp.json"),
                                                              "action": "создан"}]
    assert cli.main(["uninstall", "cursor"], env=env) == 0
    assert not (home / ".cursor" / "mcp.json").exists()


# --- Claude Desktop из Microsoft Store (MSIX): какой файл читает приложение ---

def _store(home, env, monkeypatch, family="Claude_pzs8sxrjxfjjc"):
    monkeypatch.setattr(platforms, "system_name", lambda system=None: "windows")
    win = {**env, "APPDATA": str(home / "Roaming"), "LOCALAPPDATA": str(home / "Local")}
    (home / "Local" / "Packages" / family).mkdir(parents=True)
    plain = home / "Roaming" / "Claude" / "claude_desktop_config.json"
    msix = home / "Local" / "Packages" / family / "LocalCache" / "Roaming" / "Claude" / "claude_desktop_config.json"
    return win, plain, msix


@pytest.mark.parametrize(("old", "new", "mark", "active"), [
    (True, False, False, "old"), (False, True, False, "new"),
    (True, True, True, "new"), (True, True, False, "new"),
    (True, False, True, "new"), (False, False, False, "plain"),
])
def test_desktop_follows_the_store_move(home, env, monkeypatch, old, new, mark, active):
    from amemo.agents import connections

    monkeypatch.setattr(platforms, "system_name", lambda system=None: "windows")
    moved = home / "AppData/Local/Claude-Data/claude_pzs8sxrjxfjjc/claude_desktop_config.json"
    moved.parent.mkdir(parents=True)
    plain, msix = platforms.desktop_configs(env)
    if old:
        msix = home / "AppData/Local/Packages" / platforms.MSIX_FAMILY / "LocalCache/Roaming/Claude" / moved.name
        msix.parent.mkdir(parents=True)
        ours = install.server_entry("stdio", install.amemo_command(env)[0], "claude-desktop", env)
        msix.write_text(json.dumps({"mcpServers": {"amemo": ours}}))
    if mark:
        (msix.parent / (".user-data-left.claude_pzs8sxrjxfjjc" if new else ".user-data-left.old")).touch()
    if new:
        moved.write_text('{"preferences":{"theme":"dark"}}')
    expected = {"new": moved, "plain": plain, "old": msix}[active]
    assert platforms.desktop_config(env) == platforms.layout("claude-desktop", env).servers_json == expected
    app = connections.row(connections.BY_ID["claude-desktop"], env)
    assert app.installed and app.state == ("never_called" if active == "old" else "not_connected")
    assert connections.row(connections.BY_ID["claude-code"], env).state == "not_installed"
    assert (install.inspect("claude-desktop", env) is not None) == (active == "old")


def test_connect_and_disconnect_after_the_store_move(home, env, monkeypatch):
    from amemo.agents import connections

    win, plain, msix = _store(home, env, monkeypatch)
    moved = home / "Local/Claude-Data" / platforms.MSIX_FAMILY.lower() / plain.name
    ours = install.server_entry("stdio", install.amemo_command(win)[0], "claude-desktop", win)
    mine = {"command": "personal"}
    original = {"preferences": {"theme": "dark"}, "mcpServers": {"other": mine}}
    for path, data in ((plain, {"mcpServers": {"amemo": mine, "a": mine}}),
                       (msix, {"mcpServers": {"amemo": ours, "b": mine}}), (moved, original)):
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps(data))
    dead = {path: path.read_bytes() for path in (plain, msix)}
    assert platforms.desktop_configs(win) == (moved, None)
    assert connections.connect("claude-desktop", win).changed
    assert read_json(moved) == {**original, "mcpServers": {"other": mine, "amemo": ours}}
    assert read_json(install._backup_path(moved)) == original
    assert all(path.read_bytes() == text and not install._backup_path(path).exists() for path, text in dead.items())
    assert connections.disconnect("claude-desktop", win).changed
    assert read_json(moved) == original and read_json(msix) == {"mcpServers": {"b": mine}}
    assert plain.read_bytes() == dead[plain]


def test_desktop_aborts_if_claude_moves_or_writes_during_connect(home, env, monkeypatch):
    win, plain, msix = _store(home, env, monkeypatch)
    msix.parent.mkdir(parents=True)
    msix.write_text("{}")
    plan = install.plan("claude-desktop", win)
    (msix.parent / ".user-data-left.claude_pzs8sxrjxfjjc").touch()
    with pytest.raises(install.InstallError, match="changed while"):
        install.apply(plan, win)
    assert msix.read_text() == "{}" and not plain.exists()
    moved = platforms.desktop_config(win)
    assert not moved.exists()
    install.install("claude-desktop", win)
    assert "amemo" in read_json(moved)["mcpServers"] and msix.read_text() == "{}"
    moved.write_text("{}")
    monkeypatch.setattr(install, "backup", lambda path: path.write_text('{"preferences":{"size":2}}'))
    with pytest.raises(install.InstallError, match="changed while"):
        install.install("claude-desktop", win)
    assert read_json(moved) == {"preferences": {"size": 2}}


def test_disconnect_keeps_the_new_file_even_when_empty_and_skips_a_broken_old_copy(home, env, monkeypatch):
    win, plain, msix = _store(home, env, monkeypatch)
    moved = home / "Local/Claude-Data" / platforms.MSIX_FAMILY.lower() / plain.name
    ours = install.server_entry("stdio", install.amemo_command(win)[0], "claude-desktop", win)
    for path in (plain, msix, moved):
        path.parent.mkdir(parents=True)
    plain.write_text('{"mcpServers":{"amemo":{"command":"personal"}}}')
    msix.write_text("{")
    moved.write_text(json.dumps({"mcpServers": {"amemo": ours}}))
    report = install.uninstall("claude-desktop", win)
    assert read_json(moved) == {} and platforms.desktop_config(win) == moved
    assert len(report.warnings) == 2 and msix.read_text() == "{"
    assert read_json(plain)["mcpServers"]["amemo"] == {"command": "personal"}


def test_desktop_plain_file_with_servers_and_no_private_copy_gets_amemo_and_no_copy(home, env, monkeypatch):
    win, plain, msix = _store(home, env, monkeypatch)
    plain.parent.mkdir(parents=True)
    mine = {"mcpServers": {"filesystem": {"command": "npx", "args": ["fs"]}, "github": {"command": "gh-mcp"}},
            "globalShortcut": "Ctrl+Space"}
    plain.write_text(json.dumps(mine), encoding="utf-8")
    install.install("claude-desktop", win)
    data = read_json(plain)                        # the file the Store app reads while it has no private copy
    assert data["mcpServers"]["filesystem"] == mine["mcpServers"]["filesystem"] and "amemo" in data["mcpServers"]
    assert not msix.exists()


def test_desktop_two_files_with_different_servers_are_refused_with_both_paths(home, env, monkeypatch):
    win, plain, msix = _store(home, env, monkeypatch)
    for path, servers in ((plain, {"a": {"command": "a"}}), (msix, {"b": {"command": "b"}})):
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps({"mcpServers": servers}), encoding="utf-8")
    with pytest.raises(install.InstallError) as refused:
        install.install("claude-desktop", win)
    assert str(plain) in str(refused.value) and str(msix) in str(refused.value)
    assert "amemo" not in read_json(plain)["mcpServers"] and "amemo" not in read_json(msix)["mcpServers"]


def test_desktop_unknown_package_family_writes_nothing_and_the_row_says_so(home, env, monkeypatch):
    from amemo.agents import connections

    win, plain, msix = _store(home, env, monkeypatch, family="Claude_someoneelse")
    plain.parent.mkdir(parents=True)
    with pytest.raises(install.InstallError, match="cannot tell"):
        install.install("claude-desktop", win)
    assert not plain.exists() and not msix.exists()
    row = connections.row(connections.BY_ID["claude-desktop"], win)
    assert row.state == "broken" and "cannot tell" in row.detail and "connect" not in row.actions


# --- чужая запись amemo в JSON программ: не меняется и не удаляется без --replace ---

def test_json_programs_keep_an_amemo_entry_that_amemo_did_not_write(home, env):
    from amemo.agents import connections

    path = home / ".cursor" / "mcp.json"
    path.parent.mkdir()
    team = {"url": "https://team.example.org/mcp", "headers": {"Authorization": "Bearer t"}}
    path.write_text(json.dumps({"mcpServers": {"amemo": team}}), encoding="utf-8")
    with pytest.raises(install.InstallError) as refused:
        install.install("cursor", env)
    assert "team.example.org" in str(refused.value) and "--replace" in str(refused.value)
    report = install.uninstall("cursor", env)
    assert report.warnings and read_json(path)["mcpServers"]["amemo"] == team
    row = connections.row(connections.BY_ID["cursor"], env)
    assert row.way == "manual" and "connect" not in row.actions and "fix" not in row.actions
    install.install("cursor", env, replace=True)
    assert read_json(path)["mcpServers"]["amemo"]["url"] == "http://127.0.0.1:8767/mcp"
    assert len(list(path.parent.glob("mcp.json.amemo-2*"))) == 1


def test_json_programs_update_their_own_entry_and_remove_only_it(home, env):
    install.install("gemini", {**env, "AMEMO_URL": "http://127.0.0.1:9000"})
    install.install("gemini", env)                       # amemo's own entry: updated without --replace
    path = home / ".gemini" / "settings.json"
    assert read_json(path)["mcpServers"]["amemo"]["httpUrl"] == "http://127.0.0.1:8767/mcp"
    install.uninstall("gemini", env)                      # the file existed before the second install: it stays
    assert "amemo" not in read_json(path).get("mcpServers", {})


# --- оформление файла: отступ, концы строк, порядок ключей; повторы и комментарии ---

def test_json_write_keeps_indent_line_endings_and_key_order(home, env):
    path = home / ".cursor" / "mcp.json"
    path.parent.mkdir()
    original = ('{\r\n\t"zeta": 1,\r\n\t"alpha": "\\u0436",\r\n\t"mcpServers": {\r\n\t\t"x": {\r\n'
                '\t\t\t"url": "u"\r\n\t\t}\r\n\t}\r\n}\r\n')
    path.write_bytes(original.encode("utf-8"))
    install.install("cursor", env)
    text = path.read_bytes().decode("utf-8")
    assert "\r\n" in text and "\n\t\"zeta\"" in text.replace("\r", "") and text.endswith("}\r\n")
    assert list(json.loads(text)) == ["zeta", "alpha", "mcpServers"]
    install.uninstall("cursor", env)
    assert path.read_bytes().decode("utf-8") == original


def test_json_with_a_duplicate_key_is_refused(home, env):
    path = home / ".cursor" / "mcp.json"
    path.parent.mkdir()
    path.write_text('{"mcpServers": {}, "mcpServers": {"x": {}}}', encoding="utf-8")
    with pytest.raises(install.InstallError, match="occurs twice"):
        install.install("cursor", env)


def test_json_with_comments_is_left_to_the_person_with_the_entry_to_paste(home, env):
    from amemo.agents import connections

    path = home / ".gemini" / "settings.json"
    path.parent.mkdir()
    text = '{\n  // my theme\n  "theme": "dark"\n}\n'
    path.write_text(text, encoding="utf-8")
    with pytest.raises(install.ManualEntry):
        install.install("gemini", env)
    assert path.read_text(encoding="utf-8") == text
    row = connections.row(connections.BY_ID["gemini"], env)
    assert row.state == "manual_entry" and row.actions == [] and '"httpUrl"' in row.paste
    assert all(r.program != "gemini" for r in connections.connect_all(env))


# --- одновременные правки ---

def test_a_file_changed_after_the_plan_is_not_overwritten(home, env):
    path = home / ".cursor" / "mcp.json"
    path.parent.mkdir()
    path.write_text('{"a": 1}', encoding="utf-8")
    report = install.plan("cursor", env)
    path.write_text('{"a": 2}', encoding="utf-8")          # Cursor wrote its settings meanwhile
    with pytest.raises(install.InstallError, match="changed while"):
        install.apply(report, env)
    assert path.read_text(encoding="utf-8") == '{"a": 2}'


def test_connects_wait_for_each_other(home, env, tmp_path):
    import threading
    import time

    from amemo.agents import connections

    (home / ".cursor").mkdir()
    order = []
    with connections.connect_lock(env, tmp_path):
        worker = threading.Thread(target=lambda: order.append(connections.connect("cursor", env, state_dir=tmp_path).ok))
        worker.start()
        time.sleep(0.5)
        assert order == []                                  # waits for the lock
        order.append("held")
    worker.join(10)
    assert order == ["held", True]


def test_a_failed_multi_file_install_restores_the_files_already_written(home, env, monkeypatch):
    codex = home / ".codex"
    codex.mkdir()
    (codex / "config.toml").write_text('model = "o4"\n', encoding="utf-8")
    (codex / "AGENTS.md").write_text("# Mine\n", encoding="utf-8")
    real = install.write_atomic

    def flaky(path, text, mode=0o644):
        if Path(path).name == "AGENTS.md":
            raise PermissionError("locked by another program")
        return real(path, text, mode)

    monkeypatch.setattr(install, "write_atomic", flaky)
    with pytest.raises(PermissionError):
        install.install("codex", env)
    assert (codex / "config.toml").read_text(encoding="utf-8") == 'model = "o4"\n'
    assert (codex / "AGENTS.md").read_text(encoding="utf-8") == "# Mine\n"
    assert not (codex / "hooks.json").exists()


def test_desktop_uninstall_cleans_both_the_plain_file_and_the_msix_copy(home, env, monkeypatch):
    win, plain, msix = _store(home, env, monkeypatch)
    ours = install.server_entry("stdio", install.amemo_command(win)[0], "claude-desktop", win)
    for path in (plain, msix):
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps({"mcpServers": {"amemo": ours, "fs": {"command": "fs"}}}), encoding="utf-8")
    msix.with_name(msix.name + install.BACKUP).write_text("{}")      # the copy existed before amemo: it stays
    report = install.uninstall("claude-desktop", win)
    assert read_json(plain)["mcpServers"] == {"fs": {"command": "fs"}}
    assert read_json(msix)["mcpServers"] == {"fs": {"command": "fs"}}
    assert any("private copy stays" in n for n in report.notes)


def test_desktop_uninstall_removes_a_private_copy_amemo_created_that_equals_the_plain_file(home, env, monkeypatch):
    win, plain, msix = _store(home, env, monkeypatch)
    ours = install.server_entry("stdio", install.amemo_command(win)[0], "claude-desktop", win)
    plain.parent.mkdir(parents=True)
    plain.write_text(json.dumps({"mcpServers": {"fs": {"command": "fs"}}}), encoding="utf-8")
    msix.parent.mkdir(parents=True)                  # an earlier build of amemo created this shadow copy
    msix.write_text(json.dumps({"mcpServers": {"fs": {"command": "fs"}, "amemo": ours}}), encoding="utf-8")
    install.uninstall("claude-desktop", win)
    assert not msix.exists() and read_json(plain) == {"mcpServers": {"fs": {"command": "fs"}}}


@pytest.mark.parametrize("url", ["http://[::1]:8767", "http://172.20.0.1:8767", "http://amemo.lan:9000"])
def test_amemo_keeps_managing_its_own_entry_at_the_amemo_url_host(home, env, url):
    moved = {**env, "AMEMO_URL": url}
    install.install("gemini", moved)
    install.install("gemini", moved)                  # its own entry: no refusal
    install.uninstall("gemini", moved)
    path = home / ".gemini" / "settings.json"
    assert not path.exists() or "amemo" not in read_json(path).get("mcpServers", {})


def test_jsonc_with_trailing_commas_is_a_manual_entry_too(home, env):
    from amemo.agents import connections

    path = home / ".gemini" / "settings.json"
    path.parent.mkdir()
    path.write_text('{\n  // theme\n  "theme": "dark",\n  "list": [1, 2,],\n}\n', encoding="utf-8")
    with pytest.raises(install.ManualEntry):
        install.install("gemini", env)
    assert connections.row(connections.BY_ID["gemini"], env).state == "manual_entry"


def test_undo_keeps_a_write_the_program_made_after_amemo(home, env, monkeypatch):
    codex = home / ".codex"
    codex.mkdir()
    config = codex / "config.toml"
    config.write_text('model = "o4"\n', encoding="utf-8")
    real = install.write_atomic

    def flaky(path, text, mode=0o644):
        if Path(path).name == "AGENTS.md":
            config.write_text(config.read_text() + 'model_reasoning = "high"\n', encoding="utf-8")   # Codex wrote
            raise PermissionError("locked")
        return real(path, text, mode)

    monkeypatch.setattr(install, "write_atomic", flaky)
    with pytest.raises(PermissionError):
        install.install("codex", env)
    assert 'model_reasoning = "high"' in config.read_text(encoding="utf-8")


def test_the_connect_lock_has_a_time_limit_and_install_takes_it(home, env, tmp_path, capsys, monkeypatch):
    from amemo.agents import connections

    (home / ".cursor").mkdir()
    state = tmp_path / "state"
    monkeypatch.setattr(connections, "LOCK_WAIT", 0.5)
    with connections.connect_lock(env, state):          # another connect holds the lock
        result = connections.connect("cursor", env, state_dir=state)
        assert not result.ok and "try again" in result.error
        assert cli.main(["install", "cursor"], env={**env, "AMEMO_STATE": str(state)}) != 0
        assert "try again" in capsys.readouterr().err
    assert not (home / ".cursor" / "mcp.json").exists()
    assert cli.main(["install", "cursor"], env={**env, "AMEMO_STATE": str(state)}) == 0


def test_jsonc_with_a_comma_then_a_comment_before_the_brace_is_a_manual_entry(home, env):
    path = home / ".gemini" / "settings.json"
    path.parent.mkdir()
    path.write_text('{\n  "theme": "dark", // mine\n  "list": [1, /* last */],\n}\n', encoding="utf-8")
    with pytest.raises(install.ManualEntry):
        install.install("gemini", env)


def test_desktop_uninstall_removes_a_seeded_copy_that_amemo_later_edited(home, env, monkeypatch):
    """An earlier build seeded the private copy from the plain file and a later install edited it (so it has a
    backup): its backup holds amemo's entry and otherwise the plain file, so the copy is amemo's and goes."""
    win, plain, msix = _store(home, env, monkeypatch)
    ours = install.server_entry("stdio", install.amemo_command(win)[0], "claude-desktop", win)
    plain.parent.mkdir(parents=True)
    plain.write_text(json.dumps({"mcpServers": {"fs": {"command": "fs"}}}), encoding="utf-8")
    msix.parent.mkdir(parents=True)
    seeded = {"mcpServers": {"fs": {"command": "fs"}, "amemo": {**ours, "command": "old-amemo"}}}
    msix.with_name(msix.name + install.BACKUP).write_text(json.dumps(seeded), encoding="utf-8")
    msix.write_text(json.dumps({"mcpServers": {"fs": {"command": "fs"}, "amemo": ours}}), encoding="utf-8")
    install.uninstall("claude-desktop", win)
    assert not msix.exists() and read_json(plain) == {"mcpServers": {"fs": {"command": "fs"}}}


@pytest.mark.serial(reason="measures time")
def test_the_start_up_install_waits_for_a_running_connect(home, env, tmp_path, monkeypatch):
    import threading
    import time

    from amemo.agents import connections

    state = tmp_path / "state"
    monkeypatch.setattr(connections, "LOCK_WAIT", 0.3)       # a plain install would give up after 0.3 s
    taken, release = threading.Event(), threading.Event()

    def long_connect():
        with connections.connect_lock(env, state):
            taken.set()
            release.wait(5)

    holder = threading.Thread(target=long_connect)
    holder.start()
    taken.wait(5)
    threading.Timer(1.0, release.set).start()
    started = time.monotonic()
    code = cli.main(["install", "claude-code", "--unless-synced"], env={**env, "AMEMO_STATE": str(state)})
    holder.join(5)
    assert code == 0 and time.monotonic() - started >= 0.9
