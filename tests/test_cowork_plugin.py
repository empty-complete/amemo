"""Плагин amemo для Claude Cowork: `amemo install|uninstall cowork` собирает и убирает zip (amemo/agents/cowork.py).

Всё — на временном HOME; в PATH — заглушка amemo, хотя сборке плагина она не нужна.
"""
import json
import zipfile
from pathlib import Path

import pytest

from amemo import cli
from amemo.agents import cowork, install, platforms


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


def read_zip(path: Path) -> dict[str, str]:
    with zipfile.ZipFile(path) as archive:
        return {name: archive.read(name).decode("utf-8") for name in archive.namelist()}


def test_build_writes_a_plugin_zip_with_manifest_server_and_skills(home, env):
    report = cowork.build(env)
    path = home / cowork.FILENAME
    assert report.path == path and report.action == "создан" and path.exists()
    files = read_zip(path)
    assert set(files) == {".claude-plugin/plugin.json", ".mcp.json", "hooks/hooks.json",
                          *(f"skills/{name}/SKILL.md" for name in platforms.SKILLS),
                          "commands/status.md", "commands/remember.md", "commands/search.md", "commands/verify.md",
                          "commands/ingest.md", "commands/news.md", "agents/verifier.md", "agents/ingester.md",
                          "agents/linker.md", "agents/link-reviewer.md"}
    # команды /amemo:ИМЯ и помощник: у каждого описание в шапке, путей машины нет
    for name in ("commands/status.md", "commands/remember.md", "commands/search.md", "commands/verify.md",
                 "commands/ingest.md", "commands/news.md", "agents/verifier.md", "agents/ingester.md"):
        assert files[name].startswith("---\n") and "\ndescription: " in files[name] and "{amemo}" not in files[name]
    assert "`amemo doctor`" in files["commands/status.md"] and "AMEMO_URL" in files["commands/status.md"]
    assert "`amemo_news`" in files["commands/news.md"] and "does not mark it as read" in files["commands/news.md"]
    assert "\nname: verifier\n" in files["agents/verifier.md"]
    for helper, skill in (("linker", "amemo-link"), ("link-reviewer", "amemo-link-review")):
        assert f"\nname: {helper}\n" in files[f"agents/{helper}.md"]
        assert f"`{skill}`" in files[f"agents/{helper}.md"]
        assert files[f"skills/{skill}/SKILL.md"] == install.skill_text(skill)
    manifest = json.loads(files[".claude-plugin/plugin.json"])
    assert manifest["name"] == "amemo" and manifest["version"] and manifest["license"] == "MIT"
    assert {"displayName", "description", "author", "homepage"} <= set(manifest)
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
    assert not any(name.startswith("bin/") for name in files)     # bin/ нельзя в плагине из настроек claude.ai
    assert any("Upload plugin" in note for note in report.notes)


def test_rebuild_is_stable_and_byte_identical(home, env):
    cowork.build(env)
    first = (home / cowork.FILENAME).read_bytes()
    again = cowork.build(env)
    assert again.action is None and (home / cowork.FILENAME).read_bytes() == first
    assert cowork.zip_bytes(cowork.plugin_files()) == first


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


def test_dry_run_writes_nothing(home, env):
    report = cowork.build(env, dry_run=True)
    assert report.action == "создан" and not (home / cowork.FILENAME).exists()


def test_foreign_file_is_not_overwritten_and_not_removed(home, env):
    target = home / "notes.zip"
    target.write_bytes(b"not a plugin")
    with pytest.raises(install.InstallError, match="not an amemo plugin"):
        cowork.build(env, target)
    report = cowork.remove(env, target)
    assert report.action is None and report.warnings and target.read_bytes() == b"not a plugin"


def test_custom_out_path_and_folder_is_refused(home, env, tmp_path):
    out = tmp_path / "dist" / "amemo.zip"
    assert cowork.build(env, out).path == out and cowork.is_ours(out)
    with pytest.raises(install.InstallError, match="this is a folder"):
        cowork.build(env, tmp_path)


def test_cli_install_and_uninstall_cowork(home, env, capsys):
    assert cli.main(["install", "cowork", "--json"], env=env) == 0
    data = json.loads(capsys.readouterr().out)
    assert data["agent"] == "cowork" and data["format"] == cowork.FORMAT and data["changed"]
    assert data["path"] == str(home / cowork.FILENAME) and ".mcp.json" in data["files"]
    assert cli.main(["install", "cowork", "--json"], env=env) == 0
    assert json.loads(capsys.readouterr().out)["changed"] is False
    assert cli.main(["uninstall", "cowork"], env=env) == 0
    assert not (home / cowork.FILENAME).exists()


def test_cowork_cli_formats_actions_and_warnings(home, env, capsys):
    target = home / "Плагин.zip"
    args = ["cowork", "--out", str(target), "--dry-run", "--lang", "ru"]
    assert cli.main(["install", *args], env=env) == 0
    captured = capsys.readouterr()
    assert f"Would create: {target}" in captured.out
    assert f"Upload {target}" in captured.err and cowork.UPLOAD in captured.err
    assert cli.main(["install", *args, "--json"], env=env) == 0
    assert json.loads(capsys.readouterr().out)["changes"] == [{"path": str(target), "action": "создан"}]
    target.write_bytes(b"foreign contents")
    assert cli.main(["uninstall", *args], env=env) == 0
    captured = capsys.readouterr()
    assert f"No changes: {target}" in captured.out
    assert f"warning: {target}" in captured.err and "left in place" in captured.err


def test_cli_rejects_project_for_cowork_and_out_for_other_agents(home, env, tmp_path):
    assert cli.main(["install", "cowork", "--project", str(tmp_path)], env=env) == 2
    assert cli.main(["install", "codex", "--out", str(tmp_path / "x.zip")], env=env) == 2
