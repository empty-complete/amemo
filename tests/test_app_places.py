"""Страница «Приложения»: места и семьи (amemo/agents/families.py), дистрибутивы WSL (wsl.py) и VS Code (vscode.py).
Без базы, без настоящих wsl.exe, code и реестра Windows: команды — заглушки в PATH, имена дистрибутивов подменены."""
import json
import re
import shlex
import subprocess
import sys
from pathlib import Path

import pytest
import test_connections as fixtures

from amemo import cli, places
from amemo.agents import connections, families, hostpath, platforms, seen, vscode, wsl

claude, env, home, release_ref = fixtures.claude, fixtures.env, fixtures.home, fixtures.release_ref
LOOK = ["wsl.exe", "--distribution", "Debian", "--exec", "/bin/sh", "-s"]

# code пишет mcp.json профиля сам; wsl.exe отвечает заданным текстом или выполняет сценарий в папке «дистрибутива»
PROGRAM = """#!{python}
import json, os, sys
name, args = os.path.basename(sys.argv[0]), sys.argv[1:]
with open(os.environ["STUB_LOG"], "a", encoding="utf-8") as log:
    log.write(json.dumps([name, *args]) + "\\n")
if name == "code" and "STUB_FAIL" not in os.environ:
    entry = json.loads(args[1])
    server = entry.pop("name")
    with open(os.environ["STUB_MCP"], "w", encoding="utf-8") as config:
        json.dump({{"servers": {{server: entry}}}}, config)
elif name == "code":
    sys.exit("the profile is locked")
elif "STUB_SAID" in os.environ:
    sys.stdout.buffer.write(os.environ["STUB_SAID"].encode("utf-16-le"))
    sys.exit(0 if "amemo:end" in os.environ["STUB_SAID"] else 1)
else:
    os.environ["HOME"] = os.environ["STUB_HOME"]
    os.execv("/bin/sh", ["sh", *args[4:]])
"""


@pytest.fixture
def program(env):
    """Поставить заглушку команды; ответ — список её вызовов."""
    def put(name: str):
        path = Path(env["PATH"]) / name
        path.write_text(PROGRAM.format(python=sys.executable), encoding="utf-8")
        path.chmod(0o755)
        log = Path(env["STUB_LOG"])
        return lambda: [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
    return put


@pytest.fixture
def distros(monkeypatch):
    names = ["Debian", "docker-desktop-data", "work"]
    monkeypatch.setattr(hostpath, "wsl_distros", lambda: list(names))
    return names


def shown(env, state=None, access=None) -> dict[str, dict]:
    """Места страницы по id."""
    found = families.build(connections.rows(env, state), env, state, access)
    assert all(f["places"] and f["total"] == len(f["places"]) for f in found["families"])
    return {p["id"]: p for f in found["families"] for p in f["places"]}


def brief(place: dict) -> tuple:
    return place["state"], place["action"], place["reason"]


# --- этот компьютер ---

def test_only_found_programs_give_places_and_a_press_goes_through_its_states(env, home, tmp_path, monkeypatch):
    state = tmp_path / "state"
    assert families.build(connections.rows(env), env, state) == {"families": [], "connect_all": []}
    (home / ".cursor").mkdir()
    (home / ".codex").mkdir()
    assert brief(shown(env, state)["cursor"]) == ("not_connected", "connect", None)
    with connections.running(state, ["cursor"]):
        now = families.build(connections.rows(env, state), env, state)
        assert [f["id"] for f in now["families"]] == ["chatgpt", "others"] and now["connect_all"] == ["codex"]
        assert now["families"][1]["places"][0]["state"] == "connecting"
    with monkeypatch.context() as broken:
        broken.setattr(connections.install, "install", lambda *a, **k: (_ for _ in ()).throw(PermissionError("no")))
        assert connections.connect("cursor", env, state_dir=state).code == "no_write"
    failed = shown(env, state)["cursor"]
    assert brief(failed) == ("failed", "retry", "no_write") and failed["detail"] == "no"
    assert connections.connect("cursor", env, state_dir=state).changed
    waits = shown(env, state)["cursor"]
    assert brief(waits) == ("waiting", None, None) and waits["menu"] == ["check", "crystals", "disconnect"]
    assert seen.record(state, "model:cursor")
    assert brief(shown(env, state)["cursor"]) == ("connected", None, None)


def test_a_program_connected_anew_waits_for_a_new_call_and_changed_is_honest(env, home, tmp_path):
    (home / ".codex").mkdir()
    state = tmp_path / "state"
    assert connections.connect("codex", env, state_dir=state).changed and seen.record(state, "model:codex")
    assert not connections.connect("codex", env, state_dir=state).changed
    assert shown(env, state)["codex"]["state"] == "connected"                # nothing was written: nothing is forgotten
    assert connections.disconnect("codex", env, state).changed
    assert connections.connect("codex", env, state_dir=state).changed
    assert shown(env, state)["codex"]["state"] == "waiting"


def test_a_file_with_comments_leaves_one_step_until_the_person_adds_the_entry(env, home):
    config = home / ".cursor" / "mcp.json"
    config.parent.mkdir()
    config.write_text('{"mcpServers": {}} // mine\n')
    place = shown(env)["cursor"]
    assert brief(place) == ("step", "show", "by_hand")
    assert place["step"]["kind"] == "paste" and place["step"]["file"] == str(config)
    config.write_text('{"mcpServers": {' + place["step"]["text"] + '}} // mine\n')
    place = shown(env)["cursor"]
    assert place["state"] == "waiting" and place["menu"] == ["check", "crystals"]      # the entry is the person's own


def test_two_descriptions_wait_for_a_choice_and_an_old_plugin_for_a_repair(env, home, claude):
    config = home / ".codex" / "config.toml"
    config.parent.mkdir()
    connections.connect("codex", env)
    config.write_text(config.read_text() + '\n[mcp_servers.amemo]\ncommand = "old"\n', encoding="utf-8")
    old = fixtures.plugin_dir(home / "cache" / "amemo", None)
    env = {**env, "STUB_PLUGINS": json.dumps([{"id": "amemo@amemo", "enabled": True, "installPath": str(old)}])}
    found = shown(env)
    codex, code = found["codex"], found["claude-code"]
    assert brief(codex) == ("choose", "choose", "two_servers") and 'command = "old"' in codex["conflict"]["theirs"]
    assert brief(code) == ("waiting", "repair", "old_plugin") and code["does"] == "plugin"


def test_programs_of_windows_are_not_programs_of_wsl(monkeypatch):
    monkeypatch.setattr(places, "this_side", lambda: "wsl")
    assert hostpath.own_path("/usr/bin:/mnt/c/Program Files/x:/mnt/d/bin/:/mnt/data/bin") == "/usr/bin:/mnt/data/bin"
    monkeypatch.setattr(places, "this_side", lambda: "posix")
    assert hostpath.own_path("/usr/bin:/mnt/c/x") == "/usr/bin:/mnt/c/x"


# --- VS Code ---

def test_vs_code_adds_the_server_itself_and_amemo_removes_only_its_own(env, home, program):
    user = vscode.user_dir(env)
    user.mkdir(parents=True)
    link = shown(env)["vscode"]                                              # no command code: the link for the person
    assert brief(link) == ("step", "show", "no_command")
    assert link["step"]["text"].startswith("vscode:mcp/install?%7B")
    assert connections.connect("vscode", env).left == "link"
    calls, config = program("code"), user / "mcp.json"
    env["STUB_MCP"] = str(config)
    refused = connections.connect("vscode", {**env, "STUB_FAIL": "1"})
    assert (refused.ok, refused.code, refused.error) == (False, "refused", "the profile is locked")
    assert shown(env)["vscode"]["does"] == "ask" and connections.connect("vscode", env).changed
    command, flag, entry = calls()[-1]
    assert (command, flag) == ("code", "--add-mcp") and json.loads(entry) == {
        "name": "amemo", "type": "http", "url": "http://127.0.0.1:8767/mcp",
        "headers": {"X-Amemo-Agent": "model:vscode"}}
    assert shown(env)["vscode"]["state"] == "waiting" and not connections.connect("vscode", env).changed
    data = json.loads(config.read_text())
    config.write_text(json.dumps({"servers": {**data["servers"], "mine": {"command": "x"}}}))
    assert connections.disconnect("vscode", env).changed
    assert json.loads(config.read_text()) == {"servers": {"mine": {"command": "x"}}}
    config.write_text(json.dumps({"servers": {"amemo": {"command": "my own"}}}))
    assert connections.disconnect("vscode", env).changed is False
    assert connections.connect("vscode", env).code == "other_entry"


def test_the_command_line_and_the_uninstaller_of_windows_remove_the_server_of_vs_code(env):
    config = vscode.user_dir(env) / "mcp.json"
    config.parent.mkdir(parents=True)
    config.write_text(before := json.dumps({"servers": {"amemo": vscode.entry(env), "mine": {"command": "x"}}}))
    assert cli.main(["uninstall", "vscode", "--dry-run"], env=env) == 0 and config.read_text() == before
    assert cli.main(["uninstall", "vscode", "--project", str(config.parent)], env=env) == 2
    assert cli.main(["uninstall", "vscode"], env=env) == 0
    assert json.loads(config.read_text()) == {"servers": {"mine": {"command": "x"}}}
    hooks = Path(__file__).resolve().parents[1] / "desktop" / "src-tauri" / "windows" / "hooks.nsh"
    called = re.findall(r'amemo\.exe" uninstall ([\w-]+)', hooks.read_text(encoding="utf-8"))
    assert sorted(called) == sorted(connections.AUTO)                        # every program amemo connects by itself


@pytest.mark.parametrize("name", ["LOCALAPPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)"])
def test_vs_code_of_windows_is_found_without_a_path_by_the_names_the_service_has(env, tmp_path, monkeypatch, name):
    """The service hands over dict(os.environ): its keys on Windows are in upper case, and a plain dict looks no
    further."""
    monkeypatch.setattr(platforms, "system_name", lambda system=None: "windows")
    root = tmp_path / "programs"
    code = (root / "Programs" if name == "LOCALAPPDATA" else root) / "Microsoft VS Code" / "bin" / "code.cmd"
    code.parent.mkdir(parents=True)
    code.touch()
    env |= {"APPDATA": str(tmp_path / "roaming"), name: str(root)}
    vscode.user_dir(env).mkdir(parents=True)
    assert vscode.command(env, connections._which) == str(code)
    assert brief(shown(env)["vscode"]) == ("not_connected", "connect", None)


# --- WSL ---

def test_only_the_press_looks_into_a_distribution_and_only_a_call_connects(env, home, tmp_path, program, distros):
    state, inside = tmp_path / "state", tmp_path / "inside"
    (inside / ".claude").mkdir(parents=True)
    (home / ".claude").mkdir()
    env["STUB_HOME"] = str(inside)
    calls = program("wsl.exe")
    before = shown(env, state)
    assert set(before) == {"claude-code", "wsl:Debian", "wsl:work"} and before["claude-code"]["where"] is None
    assert brief(before["wsl:Debian"]) == ("unchecked", "look", None) and calls() == []
    assert "claude-code" in wsl.look("Debian", env, state).found and calls() == [LOOK]

    after = shown(env, state)
    assert after["claude-code"]["where"] == "Windows" and "wsl:Debian" not in after
    place = after["claude-code@wsl:Debian"]
    assert (place["name"], place["where"], *brief(place)) == ("Claude Code", "Debian", "not_connected", "connect", None)
    assert connections.summary(env, state)["connect_all"] == ["claude-code", "claude-code@wsl:Debian"]
    result = connections.connect("claude-code@wsl:Debian", env, state_dir=state)
    assert (result.ok, result.changed, result.code, result.left) == (False, False, "not_here", "command")
    assert shlex.split(result.command) == [
        "claude", "mcp", "add", "--transport", "stdio", "--scope", "user", "amemo", "--",
        f"$(wslpath {shlex.quote(str(Path(env['PATH']) / 'amemo'))})", "mcp", "--agent", "model:claude-code",
        "--place", "wsl:Debian"]
    assert result.command == shown(env, state)["claude-code@wsl:Debian"]["step"]["text"]

    assert seen.record(state, "model:cowork", 2, client="claude-code", place="wsl:Debian")
    after = shown(env, state)
    assert after["claude-code@wsl:Debian"]["state"] == "connected" and not after["claude-code"]["last_seen"]
    assert after["claude-code@wsl:Debian"]["menu"] == ["look", "crystals", "disconnect"]
    assert "claude-code" in connections.in_use(env, state)                   # its rights are one, wherever it stands
    left = connections.disconnect("claude-code@wsl:Debian", env, state)      # it came by the plugin
    assert left.command == "claude plugin uninstall amemo@amemo --scope user"
    place = shown(env, state)["claude-code@wsl:Debian"]
    assert (place["state"], place["menu"]) == ("not_connected", ["look"]) and calls() == [LOOK] * 3
    assert place["step"] is None and not seen.read(state)

    # Claude Code was removed there and Codex was installed
    assert wsl.look("Debian", {**env, "STUB_SAID": "amemo:codex\namemo:end\n"}, state).found == ("codex",)
    after = shown(env, state)
    assert "claude-code@wsl:Debian" not in after and after["codex@wsl:Debian"]["menu"] == ["look"]
    assert seen.record(state, "model:cowork", 2, client="claude-code", place="wsl:Debian")
    assert shown(env, state)["claude-code@wsl:Debian"]["state"] == "connected"


def test_a_name_is_one_argument_of_the_command(env):
    command = wsl.connect_command("codex", "my Debian; $(x)'s", env)
    assert shlex.split(command)[-1] == "wsl:my Debian; $(x)'s" and command.startswith("codex mcp add amemo -- ")
    assert wsl.split("codex@wsl:my Debian") == ("codex", "my Debian")
    assert wsl.split("cursor@wsl:Debian") is wsl.split("codex@wsl:") is wsl.split("codex") is None


def test_a_look_that_fails_says_why_and_a_fruitless_one_is_remembered(env, tmp_path, program, distros):
    assert wsl.look("Debian", env, tmp_path).reason == "no_wsl"
    program("wsl.exe")
    failed = wsl.look("Debian", {**env, "STUB_SAID": "The distribution is broken."}, tmp_path)
    assert (failed.reason, failed.detail) == ("wsl_failed", "The distribution is broken.")

    def slow(argv, **kwargs):
        raise subprocess.TimeoutExpired(argv, kwargs["timeout"])
    assert wsl.look("Debian", env, tmp_path, run=slow).reason == "timeout" and wsl.looked(tmp_path) == {}
    assert wsl.look("Debian", {**env, "STUB_SAID": "amemo:end\n"}, tmp_path) == wsl.Look()
    assert brief(shown(env, tmp_path)["wsl:Debian"]) == ("unchecked", "look", "nothing_found")


def test_the_command_line_previews_without_starting_wsl(env, capsys, distros, program, tmp_path, monkeypatch):
    from amemo.cli.commands import setup

    calls = program("wsl.exe")
    monkeypatch.setattr(setup, "_check_service", lambda *a: None)
    monkeypatch.setattr(setup, "_check_ocr", lambda *a: None)
    monkeypatch.chdir(tmp_path)
    assert cli.main(["doctor"], env=env) == 1                               # no database
    assert cli.main(["connect"], env=env) == 0 and "wsl:Debian" in capsys.readouterr().out
    assert cli.main(["connect", "codex@wsl:work", "--dry-run"], env=env) == 0
    assert "codex mcp add amemo -- " in capsys.readouterr().out
    assert cli.main(["disconnect", "codex@wsl:work", "--dry-run"], env=env) == 0
    assert capsys.readouterr().out.strip() == "codex mcp remove amemo"
    assert cli.main(["connect", "codex@wsl:nowhere"], env=env) == 2
    assert calls() == []


@pytest.mark.parametrize("shared", [False, True])
def test_connect_all_skips_only_wsl_for_agents_and_shared_services(env, home, tmp_path, capsys, distros, program,
                                                                 shared):
    calls = program("wsl.exe")
    state = tmp_path / "state"
    env["AMEMO_STATE"] = str(state)
    env.update({"AMEMO_TOKENS": str(tmp_path / "tokens.toml")} if shared else {"AMEMO_AS_MODEL": "helper"})
    assert cli.main(["connect", "all"], env=env) == 0
    assert "WSL" not in capsys.readouterr().err
    (home / ".cursor").mkdir()
    assert wsl._keep("Debian", state, found=("claude-code", "codex"))
    assert cli.main(["connect", "all"], env=env) == 0
    output = capsys.readouterr()
    assert "cursor: connected" in output.out and (home / ".cursor/mcp.json").exists()
    assert output.err.count("Skipped WSL") == 1
    for action in ("connect", "disconnect"):
        assert cli.main([action, "codex@wsl:Debian"], env=env) == 2
    assert calls() == []


WSL_PROGRAM = r"""#!/usr/bin/env node
import json, os, sys
from pathlib import Path
name, args = Path(sys.argv[0]).name, sys.argv[1:]
with open(os.environ["STUB_LOG"], "a", encoding="utf-8") as log:
    log.write(json.dumps([name, *args]) + "\n")
if name == "wslpath":
    print("/disks/c/Мои программы/amemo.exe")
    sys.exit(0)
if args[:2] == ["plugin", "uninstall"]:
    sys.exit(0)
config = Path(".claude.json" if name == "claude" else ".codex/config.toml")
if args[:2] == ["mcp", "remove"]:
    config.unlink()
elif args[:2] == ["mcp", "add"]:
    if os.environ.get("FAIL_ADD"):
        print("policy refused the change")
        sys.exit(1)
    exe, *tail = args[args.index("--") + 1:]
    if name == "claude":
        entry = {"command": exe, "args": tail, "type": "stdio", "env": {}}
        config.write_text(json.dumps({"mcpServers": {"amemo": entry}}))
    else:
        config.parent.mkdir(exist_ok=True)
        config.write_text(f"[mcp_servers.amemo]\ncommand = {json.dumps(exe)}\nargs = {json.dumps(tail)}\n")
else:
    sys.exit(1)
"""


@pytest.fixture
def distribution(env, tmp_path, program, distros):
    folder = tmp_path / "inside"
    node = folder / ".nvm/versions/node/v22/bin"
    node.mkdir(parents=True)
    (node / "node").symlink_to(sys.executable)
    for name in ("claude", "codex", "wslpath"):
        path = node / name
        path.write_text(WSL_PROGRAM, encoding="utf-8")
        path.chmod(0o755)
    (folder / ".profile").write_text("exit 91\n")
    env.update(STUB_HOME=str(folder), AMEMO_STATE=str(tmp_path / "state"))
    exe = tmp_path / "Мои программы" / "amemo.exe"
    exe.parent.mkdir()
    exe.symlink_to(Path(env["PATH"]) / "amemo")
    env["AMEMO_LAUNCHER"] = str(exe)
    return folder, program("wsl.exe")


def test_wsl_cli_runs_only_the_programs_commands_and_waits_for_a_real_call(env, distribution, capsys):
    _, calls = distribution
    state = Path(env["AMEMO_STATE"])
    here = "claude-code@wsl:Debian"
    assert wsl.look("Debian", env, state).found == ("claude-code", "codex")
    assert cli.main(["connect", here], env=env) == 0 and "restart" in capsys.readouterr().out
    assert [a for a in calls() if a != LOOK] == [
        ["wslpath", env["AMEMO_LAUNCHER"]],
        ["claude", "mcp", "add", "--transport", "stdio", "--scope", "user", "amemo", "--",
         "/disks/c/Мои программы/amemo.exe", "mcp", "--agent", "model:claude-code", "--place", "wsl:Debian"]]
    assert wsl.looked(state)["Debian"]["waiting"] == ["claude-code"]
    wsl.look("Debian", env, state)
    assert brief(shown(env, state)[here]) == ("waiting", None, None)
    assert connections.summary(env, state)["connect_all"] == ["codex@wsl:Debian"]
    for where in (None, "wsl:work", "wsl:Debian"):
        assert seen.record(state, "model:claude-code", place=where)
    assert not connections.connect(here, env, state_dir=state).changed
    assert shown(env, state)[here]["state"] == "connected"
    assert cli.main(["disconnect", here], env=env) == 0 and "disconnected" in capsys.readouterr().out
    assert calls()[-1] == ["claude", "mcp", "remove", "--scope", "user", "amemo"]
    assert brief(shown(env, state)[here]) == ("not_connected", "connect", None)
    assert {seen.parts(k)[2] for k in seen.read(state)} == {None, "wsl:work"}
    assert seen.record(state, "model:cowork", 2, client="claude-code", place="wsl:Debian")
    assert connections.disconnect(here, env, state).changed
    assert calls()[-1] == ["claude", "plugin", "uninstall", "amemo@amemo", "--scope", "user"]


def test_a_failed_wsl_disconnect_clears_waiting_and_keeps_the_command_only_in_the_reply(env, distribution):
    state, here = Path(env["AMEMO_STATE"]), "codex@wsl:Debian"
    assert connections.connect(here, env, state_dir=state).ok
    assert connections.disconnect(here, env, state, dry_run=True).left == "command"
    assert shown(env, state)[here]["state"] == "waiting"
    result = connections.disconnect(here, {**env, "STUB_SAID": "WSL unavailable"}, state)
    assert not result.ok and result.left == "command" and result.command == "codex mcp remove amemo"
    assert wsl.looked(state)["Debian"]["waiting"] == []
    assert brief(shown(env, state)[here]) == ("not_connected", "connect", None)
    assert here not in connections.pressed(state)[1]


def test_wsl_recognises_a_moved_launcher_and_asks_before_replacing_extra_settings(env, distribution):
    folder, calls = distribution
    state, here = Path(env["AMEMO_STATE"]), "codex@wsl:Debian"
    file = folder / ".codex/config.toml"
    file.parent.mkdir()
    old = ('[mcp_servers.amemo]\ncommand = "/old/amemo.exe"\n'
           'args = ["mcp", "--agent", "model:codex", "--place", "wsl:Debian"]\n')
    file.write_text(old)
    moved = connections.connect(here, env, state_dir=state)
    assert moved.ok and moved.changed and "/old/" not in file.read_text()
    assert [a[1:3] for a in calls() if a[0] == "codex"] == [["mcp", "remove"], ["mcp", "add"]]
    for extra in ('startup_timeout_sec = 10', 'env = {SECRET = "private"}'):
        file.write_text(old + extra)
        answer = connections.connect(here, env, state_dir=state)
        assert answer.left == "decide" and extra.split()[0] in answer.conflict["theirs"]
        assert "private" not in str(answer.conflict) and file.read_text() == old + extra
        assert connections.disconnect(here, env, state).changed and not file.exists()
    file.write_text(old.replace("wsl:Debian", "wsl:work"))
    other = connections.disconnect(here, env, state)
    assert (other.code, other.left, other.command) == ("other_entry", "command", "codex mcp remove amemo")
    assert file.exists() and shown(env, state)[here]["step"] is None


def test_a_later_call_or_terminal_connection_wins_over_a_wsl_conflict(env, distribution):
    folder, _ = distribution
    state, here = Path(env["AMEMO_STATE"]), "claude-code@wsl:Debian"
    file = folder / ".claude.json"
    file.write_text('{"mcpServers":{"amemo":{"command":"other"}}}')
    assert connections.connect(here, env, state_dir=state).conflict
    assert shown(env, state)[here]["state"] == "choose"
    assert seen.record(state, "model:claude-code", place="wsl:Debian")
    assert shown(env, state)[here]["state"] == "connected"
    assert connections.connect(here, env, state_dir=state).conflict
    assert shown(env, state)[here]["state"] == "choose"     # this conflict is newer than the call
    seen.drop(state, lambda _: True)
    assert wsl.connect("claude-code", "Debian", env, state, replace=True).ok   # another process
    assert brief(shown(env, state)[here]) == ("waiting", None, None)


def test_wsl_replaces_only_the_entry_shown_and_reports_a_partial_change(env, distribution):
    folder, calls = distribution
    state, here = Path(env["AMEMO_STATE"]), "claude-code@wsl:Debian"
    file = folder / ".claude.json"
    entry = {"command": "other", "args": ["run", "--header", "Custom: private"], "env": {"SECRET": "private"}}
    old = json.dumps({"mcpServers": {"amemo": entry}})
    file.write_text(old)
    assert connections.connect(here, env, state_dir=state).left == "decide"
    conflict = shown(env, state)[here]["conflict"]
    assert "other" in conflict["theirs"] and "private" not in str(conflict) and "mcp add" in conflict["ours"]
    assert json.loads(conflict["theirs"]) == {"command": "other", "args": ["run", "…"], "env": ["SECRET"]}
    other = connections.disconnect(here, env, state)
    assert (other.code, other.left) == ("other_entry", "command")
    assert other.command == wsl.disconnect_command("claude-code")
    assert file.read_text() == old
    file.write_text(old.replace("other", "new"))
    changed = connections.connect(here, env, state_dir=state, replace=True, shown=conflict["hash"])
    assert changed.code == "changed" and not any(a[0] == "claude" for a in calls())
    shown_now = shown(env, state)[here]["conflict"]["hash"]
    result = connections.connect(here, {**env, "FAIL_ADD": "1"}, state_dir=state, replace=True, shown=shown_now)
    assert not result.ok and result.changed and result.left == "command" and not file.exists()
    assert "policy refused the change" in result.error and "old entry was removed" in result.error
    assert [a[1:3] for a in calls() if a[0] == "claude"] == [["mcp", "remove"], ["mcp", "add"]]
    assert shown(env, state)[here]["state"] == "step"


@pytest.mark.parametrize("agent, headers", [("claude-code", "headers"), ("codex", "http_headers")])
def test_wsl_http_confirmation_shows_only_the_address_and_names(env, distribution, agent, headers):
    folder, calls = distribution
    state, here = Path(env["AMEMO_STATE"]), f"{agent}@wsl:Debian"
    url = "https://private:private@server.test:8443/mcp?token=private#private"
    if agent == "claude-code":
        file = folder / ".claude.json"
        entry = {"type": "http", "url": url, "env": {"ACCOUNT": "private"}, headers: {"Authorization": "private"}}
        text = json.dumps({"mcpServers": {"amemo": entry}})
    else:
        file = folder / ".codex/config.toml"
        file.parent.mkdir()
        text = (f'[mcp_servers.amemo]\nurl = "{url}"\nenv = {{ ACCOUNT = "private" }}\n'
                'http_headers = { Authorization = "private" }\nenv_http_headers = { Scope = "private" }\n')
    file.write_text(text)
    assert connections.connect(here, env, state_dir=state).left == "decide"
    conflict = shown(env, state)[here]["conflict"]
    shown_entry = json.loads(conflict["theirs"])
    assert shown_entry["url"] == "https://server.test:8443/mcp" and "private" not in str(conflict)
    assert shown_entry["env"] == ["ACCOUNT"] and shown_entry[headers] == ["Authorization"]
    if agent == "codex":
        assert shown_entry["env_http_headers"] == ["Scope"]
    file.write_text(text.replace('"private"', '"changed"'))
    answer = connections.connect(here, env, state_dir=state, replace=True, shown=conflict["hash"])
    assert answer.code == "changed" and answer.conflict["theirs"] == conflict["theirs"]
    assert not any(a[0] in ("claude", "codex") for a in calls())


def test_wsl_never_writes_past_an_unreadable_file_or_an_edit_during_the_press(env, distribution):
    folder, calls = distribution
    config = folder / ".claude.json"
    config.write_text('{"private":')
    failed = wsl.connect("claude-code", "Debian", env)
    assert failed.code == "unreadable" and "private" not in str(failed)
    config.write_text("{}")

    def editing(argv, **kwargs):
        if b"amemo:changed" in kwargs["input"]:
            config.write_text('{"mcpServers":{"amemo":{"command":"new"}}}')
        return subprocess.run(argv, **kwargs)

    changed = wsl.connect("claude-code", "Debian", env, run=editing)
    assert changed.code == "changed" and "new" in config.read_text()
    assert not any(a[0] == "claude" for a in calls())


def test_family_discovers_only_on_request_and_keeps_going_after_a_timeout(env, home, distribution, monkeypatch):
    folder, calls = distribution
    state = Path(env["AMEMO_STATE"])
    (home / ".cursor").mkdir()
    (home / ".codex").mkdir()
    original = wsl.look

    def look(name, env, state):
        return wsl.Look(reason="timeout") if name == "Debian" else original(name, env, state)

    monkeypatch.setattr(wsl, "look", look)
    assert [r.program for r in connections.connect_all(env, state, family="others")] == ["cursor"]
    assert [r.program for r in connections.connect_all(env, state, dry_run=True)] == ["codex"] and not calls()
    results = connections.connect_all(env, state, family="chatgpt")
    assert [(r.program, r.code) for r in results] == [
        ("codex", None), ("wsl:Debian", "timeout"), ("codex@wsl:work", None)]
    assert calls()[-1] == ["codex", "mcp", "add", "amemo", "--", "/disks/c/Мои программы/amemo.exe",
                           "mcp", "--agent", "model:codex", "--place", "wsl:work"]
    assert connections.summary(env, state)["connect_all"] == ["claude-code@wsl:work"]
    before = len(calls())
    preview, = connections.connect_all(env, state, dry_run=True)
    assert preview.program == "claude-code@wsl:work" and preview.left == "command" and len(calls()) == before
    result, = connections.connect_all(env, state)
    assert result.program == preview.program and result.changed and not any(a == LOOK for a in calls())
    assert connections.connect_all(env, state) == []
    config = folder / ".codex/config.toml"
    config.write_text('[mcp_servers.amemo]\ncommand = "other"\n')
    assert connections.disconnect("codex@wsl:work", env, state).code == "other_entry"
    result = connections.connect("codex@wsl:work", env, state_dir=state)
    assert result.left == "decide" and not result.changed and "other" in config.read_text()
    assert connections.connect(result.program, env, state_dir=state, replace=True, shown=result.conflict["hash"]).ok
    assert calls()[-2] == ["codex", "mcp", "remove", "amemo"]


def test_wsl_reports_bounded_errors_without_settings_headers_or_tokens(env, program):
    program("wsl.exe")

    def failed(stdout, stderr=b""):
        def run(argv, **kwargs):
            return subprocess.CompletedProcess(argv, 1, stdout, stderr)
        return wsl.connect("codex", "Debian", env, run=run)

    for reason in ("/usr/bin/env: 'node': No such file or directory", "env: 'node': No such file or directory",
                   "env: can't execute 'node': No such file or directory", "exec: node: not found",
                   "/home/u/.local/bin/claude: 3: exec: node: not found", r"wslpath: C:\…: Invalid argument",
                   r"wslpath: C:\some-folder: Invalid argument"):
        assert failed(b"amemo:command\n", reason.encode()).error == f"the command failed: {reason}"
        assert failed(reason.encode()).error == reason
    for secret in ("Authorization: Bearer private", "Custom-Header: private", 'http_headers = {"A": "private"}',
                   "X-Trace-Id: private", "client_secret: private", '{"account": "private"}', 'ACCOUNT = "private"',
                   "API_KEY=private", "--token private", "Bearer private", "amk_private", "sk-private",
                   "https://private@server.test/mcp", "https://server.test/mcp?key=private"):
        result = failed(b"amemo:command\nignored", f"node missing\n{secret}".encode())
        assert result.code == "refused" and "node missing" in result.error
        assert "private" not in result.error and "ignored" not in result.error
    result = failed(b"amemo:settings\n/exe\npresent\nprivate")
    assert result.code == "wsl_failed" and "private" not in result.error
    assert failed("Distribution unavailable".encode("utf-16-le")).error == "Distribution unavailable"
    assert failed(b"ignored", b"permission denied").error == "permission denied"
    assert len(failed(b"x" * 600).error) == 300


def test_wsl_run_uses_bytes_a_deadline_and_no_console_and_keeps_the_command_on_failure(env, program, monkeypatch):
    program("wsl.exe")
    monkeypatch.setattr(connections.install, "amemo_command", lambda env: ([r"C:\Путь с пробелами\amemo.exe"], None))

    def slow(argv, **kwargs):
        assert [Path(argv[0]).name, *argv[1:]] == LOOK
        assert b"\r" not in kwargs["input"]
        script = kwargs["input"].decode("utf-8")
        assert ("Путь с пробелами" in script) == (action is wsl.connect)
        assert ("wslpath" in script) == (action is wsl.connect)
        assert kwargs["creationflags"] == getattr(subprocess, "CREATE_NO_WINDOW", 0)
        assert kwargs["env"]["WSL_UTF8"] == "1" and kwargs["capture_output"] and kwargs["timeout"] > 0
        raise subprocess.TimeoutExpired(argv, kwargs["timeout"])

    for action in (wsl.connect, wsl.disconnect):
        result = action("codex", "Debian", env, run=slow)
        assert (result.ok, result.code, result.left) == (False, "timeout", "command")
        assert result.command.startswith("codex mcp ")


# --- сайты, входы и ключи ---

def grant(id_: str, **over) -> dict:
    return {"id": id_, "kind": "sign_in", "client_name": "App", "redirect_host": None, "name_unverified": True,
            "write": True, "last_used_at": None, "outside": False, "outdated": False, **over}


USED = {"last_used_at": "2026-12-20T10:00:00+00:00"}
CLAUDE = {"redirect_host": "claude.ai"}


@pytest.mark.parametrize("address, over, expected", [
    ("on", None, ("not_connected", "connect", None)),
    ("starting", None, ("connecting", None, "address_wait")),
    ("error", None, ("failed", "retry", "address_down")),
    ("on", {}, ("waiting", None, None)),
    ("on", USED, ("connected", None, None)),
    ("off", USED, ("not_connected", "connect", "address_closed")),
    ("error", USED, ("failed", "retry", "address_down")),
    ("on", {**USED, "outdated": True}, ("failed", "renew", "address_changed")),
])
def test_a_site_is_connected_only_after_a_call_through_an_open_address(env, address, over, expected):
    grants = [] if over is None else [grant("1", **CLAUDE, **over)]
    found = shown(env, access={"state": address, "detail": "why", "grants": grants, "restored": []})
    assert set(found) == {"claude-web", "chatgpt"} and brief(found["claude-web"]) == expected
    assert found["claude-web"]["grants"] == [g["id"] for g in grants]


def test_keys_and_sign_ins_without_a_site_have_places_of_their_own(env):
    here = grant("k1", kind="key", client_name="Zed", name_unverified=False, **USED)
    away = grant("k2", kind="key", client_name="Site", name_unverified=False, outside=True, write=False, **USED)
    found = shown(env, access={"state": "off", "detail": None, "grants": [here, away, grant("g1")],
                               "restored": [grant("k3", kind="key"), grant("c1", **CLAUDE)]})
    assert brief(found["key:k1"]) == ("connected", None, None) and found["key:k1"]["menu"] == ["crystals", "disconnect"]
    assert brief(found["key:k2"]) == ("not_connected", "connect", "address_closed")
    assert found["key:k2"]["write"] is False
    assert found["grant:g1"]["note"] == "unverified" and found["grant:g1"]["where"] is None
    assert brief(found["key:k3"]) == brief(found["claude-web"]) == ("restored", "renew", None)
    assert found["claude-web"]["grants"] == ["c1"]
