"""Плагин amemo для Claude Cowork: `amemo install|uninstall cowork` собирает и убирает zip (amemo/agents/cowork.py).

Всё — на временном HOME; в PATH — заглушка amemo, хотя сборке плагина она не нужна.
"""
import json
import re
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


def test_build_writes_a_thin_plugin_zip_with_manifest_server_hooks_and_helpers(home, env):
    report = cowork.build(env)
    path = home / cowork.FILENAME
    assert report.path == path and report.action == "создан" and path.exists()
    files = read_zip(path)
    # тонкий плагин: навыки и команды отдаёт сервер MCP (amemo/service/mcp_skills.py), в плагине — обвязка
    assert set(files) == {".claude-plugin/plugin.json", ".mcp.json", "hooks/hooks.json", "agents/ingester.md",
                          "agents/linker.md", "agents/link-reviewer.md"}
    ingester = files["agents/ingester.md"]
    assert ingester.startswith("---\n") and "\ndescription: " in ingester and "{amemo}" not in ingester
    # the card of a document comes before its records: the helper fills it and makes no second record of the document
    assert "`amemo_document(ref)`" in files["agents/ingester.md"] and "`record_id`" in files["agents/ingester.md"]
    for guide in (ingester, install.skill_text("amemo-remember")):
        assert all(field in guide for field in ("`amemo_vocab kind`", "`properties`", "`start`"))
    for helper, skill in (("linker", "amemo-link"), ("link-reviewer", "amemo-link-review")):
        assert f"\nname: {helper}\n" in files[f"agents/{helper}.md"]
        assert f"`{skill}`" in files[f"agents/{helper}.md"]
    manifest = json.loads(files[".claude-plugin/plugin.json"])
    assert manifest["name"] == "amemo" and manifest["version"] and manifest["license"] == "AGPL-3.0-only"
    assert {"displayName", "description", "author", "homepage"} <= set(manifest)
    server = json.loads(files[".mcp.json"])["mcpServers"]["amemo"]
    assert server == {"type": "http", "url": "${AMEMO_URL:-http://127.0.0.1:8767}/mcp",
                      "headers": {"X-Amemo-Agent": "model:cowork", "X-Amemo-Plugin": str(cowork.PLUGIN_API),
                                  "X-Amemo-Place": "wsl:${WSL_DISTRO_NAME:-*}"}}     # a default: never unset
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
    assert any("claude plugin list" in note for note in report.notes)


# skill://… names a text the server itself gives, not an address
ADDRESS = re.compile(r"\b(?!skill://)(?:[a-z][a-z0-9+.-]*://)([^/\s\"'$:]+)|\b(\d{1,3}(?:\.\d{1,3}){3})\b")


def test_plugin_archive_holds_no_address_but_127_0_0_1_and_no_machine_data(home, env, tmp_path):
    """Спецификация 2026-12-15: в собранном архиве нет адресов, кроме 127.0.0.1, нет токенов, имён и путей машины.
    Плагин один для всех: у каждого он обращается к своему amemo."""
    secret = "amt_" + "Zx9" * 12
    machine = {**env, "AMEMO_TOKEN": secret, "AMEMO_URL": "https://my-crystal.example.net",
               "USER": "ownername", "USERNAME": "ownername", "COMPUTERNAME": "OWNER-PC",
               "AMEMO_DSN": "postgresql://amemo:pw@10.1.2.3/amemo"}
    cowork.build(machine)
    data = (home / cowork.FILENAME).read_bytes()
    files = read_zip(home / cowork.FILENAME)
    hosts = {m.group(1) or m.group(2) for body in files.values() for m in ADDRESS.finditer(body)}
    assert hosts <= {"127.0.0.1", "github.com", "code.claude.com"}, hosts
    assert {h for h in hosts if re.fullmatch(r"[\d.]+", h)} == {"127.0.0.1"}
    for needle in (secret, "my-crystal", "ownername", "OWNER-PC", "10.1.2.3", "postgresql", str(home), str(tmp_path),
                   "Authorization", "Bearer"):
        assert needle.encode() not in data, needle
        assert all(needle not in body for body in files.values()), needle
    with zipfile.ZipFile(home / cowork.FILENAME) as archive:
        assert all(info.date_time == (2026, 1, 1, 0, 0, 0) for info in archive.infolist())


def test_repository_marketplace_matches_the_generated_plugin():
    """Каталог плагинов в репозитории (.claude-plugin/marketplace.json, plugins/amemo) — тот же тонкий плагин без
    version: Claude Code ставит его из каталога и следит за коммитами. Расхождение — `python -m amemo.agents.cowork
    --write-repo`."""
    root = Path(__file__).resolve().parent.parent
    wanted = cowork.repo_files()
    on_disk = {p.relative_to(root).as_posix(): p.read_text(encoding="utf-8")
               for p in (root / cowork.REPO_PLUGIN).rglob("*") if p.is_file()}
    on_disk[".claude-plugin/marketplace.json"] = (root / ".claude-plugin" / "marketplace.json").read_text(encoding="utf-8")
    assert on_disk == wanted, "run python -m amemo.agents.cowork --write-repo"
    market = json.loads(wanted[".claude-plugin/marketplace.json"])
    assert market["name"] == cowork.MARKETPLACE and market["owner"]["name"]
    assert market["plugins"] == [{**market["plugins"][0], "name": "amemo", "source": "./plugins/amemo"}]
    manifest = json.loads(wanted["plugins/amemo/.claude-plugin/plugin.json"])
    assert "version" not in manifest and "version" not in market["plugins"][0]
    assert {k: v for k, v in cowork.plugin_files().items() if k != ".claude-plugin/plugin.json"} == \
        {k[len("plugins/amemo/"):]: v for k, v in wanted.items()
         if k.startswith("plugins/amemo/") and not k.endswith("plugin.json")}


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


def test_repository_plugin_hooks_only_call_the_mcp_tool():
    """The marketplace plugin updates on every machine: its hooks may only call the amemo MCP tool, never a command."""
    root = Path(__file__).resolve().parent.parent
    hooks = json.loads((root / cowork.REPO_PLUGIN / "hooks" / "hooks.json").read_text(encoding="utf-8"))["hooks"]
    handlers = [h for groups in hooks.values() for group in groups for h in group["hooks"]]
    assert handlers and all(h["type"] == "mcp_tool" and h["server"] == cowork.PLUGIN_SERVER for h in handlers)
    assert not (root / cowork.REPO_PLUGIN / "bin").exists()
    # a stdio server would run a command just as a command hook would: the plugin's servers are addresses only
    servers = json.loads((root / cowork.REPO_PLUGIN / ".mcp.json").read_text(encoding="utf-8"))["mcpServers"]
    assert servers and all(set(v) <= {"type", "url", "headers"} and v["type"] == "http" for v in servers.values())


def test_release_moves_the_plugin_channel_first_and_only_forward():
    """plugin-stable moves before any release file is uploaded, never with --force, after the descent check."""
    import yaml

    root = Path(__file__).resolve().parent.parent
    jobs = yaml.safe_load((root / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8"))["jobs"]
    job = next(j for j in jobs.values()            # the job that moves the channel (the check job only reads it)
               if any("refs/heads/plugin-stable" in str(step.get("run", "")) for step in j.get("steps", [])))
    names = [step.get("name") or step.get("uses", "") for step in job["steps"]]
    channel = next(i for i, step in enumerate(job["steps"]) if "refs/heads/plugin-stable" in str(step.get("run", "")))
    uploads = [i for i, step in enumerate(job["steps"]) if "gh release" in str(step.get("run", ""))
               or "download-artifact" in str(step.get("uses", ""))]
    assert uploads and channel < min(uploads), names
    script = job["steps"][channel]["run"]
    assert "--force" not in script and "merge-base --is-ancestor" in script
    assert job["steps"][0]["with"]["fetch-depth"] == 0


def test_the_plan_names_the_release_branch_of_the_marketplace():
    root = Path(__file__).resolve().parent.parent
    plan = (root / "docs" / "superpowers" / "plans" / "2026-12-15-amemo-connections.md").read_text(encoding="utf-8")
    assert f"marketplace add {cowork.MARKETPLACE_REPO}#{cowork.MARKETPLACE_REF}" in plan
    assert f"marketplace add {cowork.MARKETPLACE_REPO}`" not in plan and "autoUpdate = true" not in plan


def test_a_tag_off_the_plugin_channel_stops_the_release_before_pypi():
    """The descent check runs in its own job, and PyPI publish needs it: a bad tag publishes nothing."""
    import yaml

    root = Path(__file__).resolve().parent.parent
    jobs = yaml.safe_load((root / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8"))["jobs"]
    check = jobs["plugin-channel"]
    script = " ".join(str(step.get("run", "")) for step in check["steps"])
    assert "merge-base --is-ancestor" in script and "git push" not in script
    assert check["steps"][0]["with"]["fetch-depth"] == 0
    needs = jobs["publish"]["needs"]
    assert "plugin-channel" in (needs if isinstance(needs, list) else [needs])
