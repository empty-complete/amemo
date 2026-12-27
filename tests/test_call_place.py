"""Место в обращении программы (amemo/agents/seen.py, X-Amemo-Place, amemo mcp --place): вызов из WSL не отмечает
программу Windows, проверка «Подключений» не отмечает никого. Без базы, без WSL и без реестра Windows."""
import io
import json
from types import SimpleNamespace

import pytest

from amemo import mcp_bridge, places
from amemo.agents import hostpath, seen
from amemo.service import mcp

CODE = "model:claude-code"


@pytest.fixture(autouse=True)
def windows_service(monkeypatch):
    monkeypatch.setattr(places, "this_side", lambda: "win")
    seen.forget()


def test_a_place_is_a_named_distribution_or_this_computer():
    assert seen.place("wsl:Debian") == "wsl:Debian" and seen.place(" wsl:Alma-9.4 ") == "wsl:Alma-9.4"
    assert seen.place(seen.place_header("wsl:Мой Debian")) == "wsl:Мой Debian"
    assert seen.place_header("wsl:Мой Debian").isascii()
    for value in (None, "", "wsl:", "wsl:*", "wsl:${WSL_DISTRO_NAME:-*}", "Debian", "wsl:a/b", "wsl:a\nb", "wsl:a@b"):
        assert seen.place(value) is None, value


def test_a_service_inside_the_distribution_takes_its_programs_as_its_own(monkeypatch):
    monkeypatch.setattr(places, "this_side", lambda: "wsl")
    monkeypatch.setattr(places, "this_distro", lambda: "Debian")
    assert seen.place("wsl:Debian") is None and seen.place("wsl:work") == "wsl:work"
    monkeypatch.setattr(places, "this_distro", lambda: None)           # the own name is unknown
    assert seen.place("wsl:Debian") is None


def test_the_journal_keeps_places_apart_and_reads_what_an_older_amemo_wrote(tmp_path):
    old = {"model:codex": {"at": "2026-12-01T00:00:00+00:00", "plugin": None}}
    (tmp_path / seen.FILENAME).write_text(json.dumps(old))
    assert seen.record(tmp_path, CODE, client="claude-code", place="wsl:Debian")
    assert seen.record(tmp_path, CODE, client="claude-code")            # the same minute, another place
    assert not seen.record(tmp_path, CODE, client="claude-code", place="wsl:Debian")
    assert seen.record(tmp_path, "model:codex", place="wsl:work")
    assert [seen.parts(k) for k in seen.read(tmp_path)] == [
        ("model:codex", None, None), (CODE, "claude-code", "wsl:Debian"), (CODE, "claude-code", None),
        ("model:codex", None, "wsl:work")]

    seen.drop(tmp_path, lambda k: seen.parts(k)[2] == "wsl:Debian")
    assert [seen.parts(k)[2] for k in seen.read(tmp_path)] == [None, None, "wsl:work"]
    assert seen.record(tmp_path, CODE, client="claude-code", place="wsl:Debian")       # noted again at once


def test_a_folder_names_the_distribution_of_a_plugin_that_does_not():
    def distro(path, names, there=()):
        return hostpath.distro(path, windows=True, distros=lambda: list(names), exists=lambda p: p in there)

    assert distro("/home/ann/repo", ["Debian"]) == distro("/mnt/c/repo", ["Debian"]) == "Debian"
    there = {r"\\wsl.localhost\work\home\ann\repo"}
    assert distro("/home/ann/repo", ["Debian", "work"], there) == "work"
    assert distro("/mnt/c/repo", ["Debian", "work"], there) == distro("/home/x", ["Debian", "work"], there) == "*"
    assert distro(r"C:\repo", ["Debian"]) is distro("${cwd}", ["Debian"]) is distro(None, ["Debian"]) is None
    assert hostpath.distro("/home/ann/repo", windows=False) is None


def test_service_distributions_are_left_out(monkeypatch):
    monkeypatch.setattr(hostpath, "wsl_distros", lambda: ["docker-desktop", "Debian", "docker-desktop-data", "work",
                                                          "podman-machine-default", "rancher-desktop"])
    assert hostpath.person_distros() == ["Debian", "work"]


def _ctx(**headers):
    request = SimpleNamespace(headers={mcp.SESSION_HEADER: "s1", **headers}, scope={"state": {"mcp_agent": CODE}})
    client = SimpleNamespace(client_info=SimpleNamespace(name="claude-code"))
    return SimpleNamespace(request_context=SimpleNamespace(request=request),
                           session=SimpleNamespace(client_params=client))


def test_a_call_from_wsl_never_lights_the_windows_program(tmp_path, monkeypatch):
    def noted(**headers):
        seen.forget()
        (tmp_path / seen.FILENAME).unlink(missing_ok=True)
        runtime.note_call(_ctx(**headers))
        return [seen.parts(k)[2] for k in seen.read(tmp_path)]

    runtime = mcp.ServiceRuntime(SimpleNamespace(state=tmp_path))
    assert noted() == [None] and noted(**{seen.PLACE_HEADER: "wsl:*"}) == [None]
    assert noted(**{seen.PLACE_HEADER: "wsl:Debian"}) == ["wsl:Debian"]
    assert noted(**{seen.PLACE_HEADER: "wsl:Debian", seen.PROBE_HEADER: "1"}) == []
    # a plugin of 0.1.0a19 does not name its place: the folder of its hook does
    monkeypatch.setattr(hostpath, "distro", lambda folder: "*" if folder == "/home/ann/repo" else None)
    runtime.note_folder(_ctx(), "/home/ann/repo")
    assert noted() == [seen.SOMEWHERE]
    assert noted(**{mcp.SESSION_HEADER: "s2"}) == [None]


@pytest.mark.parametrize("said, sent", (({}, {}), ({"place": "wsl:Debian"}, {mcp_bridge.PLACE_HEADER: "wsl:Debian"}),
                                        ({"probe": True}, {mcp_bridge.PROBE_HEADER: "1"})))
def test_the_bridge_passes_the_place_and_the_check_on(monkeypatch, said, sent):
    """Без заголовка проверки мост превращал «Проверить» в обращение программы."""
    assert (mcp_bridge.PLACE_HEADER, mcp_bridge.PROBE_HEADER) == (seen.PLACE_HEADER, seen.PROBE_HEADER)
    calls = []
    monkeypatch.setattr(mcp_bridge, "_http", lambda url, method, body=None, headers=None, **kw:
                        calls.append(headers) or (200, {}, b'{"jsonrpc":"2.0","id":1,"result":{}}'))
    line = {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}
    mcp_bridge.Bridge("http://127.0.0.1:1", CODE, io.BytesIO(), **said).send(json.dumps(line).encode(), line)
    assert {k: v for k, v in calls[0].items() if k in (mcp_bridge.PLACE_HEADER, mcp_bridge.PROBE_HEADER)} == sent
