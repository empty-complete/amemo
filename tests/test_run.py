"""A page with scripts inside a record (amemo/service/http_run.py): its address and headers letter for letter, who may
press, how long a block waits, and the word of the Windows app. What a browser makes of the headers, the thief tries in
the real app (web/tools/webview-thief.mjs)."""
import json
import os
import re
import socket
from pathlib import Path

import pytest

import contract
from amemo.limits import RUN_BYTES
from amemo.service import http_run, problems
from test_service_core import tokens_file
from test_service_write import V1, problem
from test_team_service import auth, code

pytest_plugins = ["test_service_write", "test_team_service"]
RUN, WORD = "/run", "/desktop/word"
HERE, OTHER = "http://127.0.0.1:8767", "http://localhost:8767"
BLOCK = "<title>Прогиб каната</title><p id=a></p><script>a.textContent = 2 * 21</script>"
POLICY = ("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; "
          "font-src data:; connect-src 'none'; webrtc 'block'; form-action 'none'; base-uri 'none'")
HEADERS = {
    "content-security-policy": f"sandbox allow-scripts; {POLICY}; frame-ancestors {HERE} {OTHER}",
    "connection-allowlist": "()",
    "x-dns-prefetch-control": "off",
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
    "content-type": "text/html; charset=utf-8",
}
FRAME = {"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "iframe"}


def press(client, html=BLOCK, theme="light", here=HERE, headers=None):
    return client.post(f"{here}{V1}{RUN}", json={"html": html, "theme": theme},
                       headers={"Origin": here, **(headers or {})})


def test_a_pressed_block_opens_once_at_the_other_name_of_this_computer(start):
    person = start(person=True)
    for here, other, theme in ((HERE, OTHER, "light"), (OTHER, HERE, "dark")):
        person.get(f"{here}{V1}/session", headers={"Sec-Fetch-Site": "same-origin"})      # a cookie for each name
        pressed = press(person, theme=theme, here=here)
        src = contract.check(pressed, RUN, "post")["src"]
        assert re.fullmatch(rf"{other}/run/[\w-]{{43}}", src) and pressed.headers["cache-control"] == "no-store"
        shown = person.get(src, headers=FRAME)
        assert shown.status_code == 200 and "set-cookie" not in shown.headers
        assert {name: shown.headers.get(name) for name in HEADERS} == HEADERS
        before = shown.text.removesuffix(BLOCK)
        assert before != shown.text and f'<meta http-equiv="Content-Security-Policy" content="{POLICY}">' in before
        assert f"color-scheme:{theme}" in before
        assert person.get(src, headers=FRAME).status_code == 404


def test_the_frame_has_the_colours_and_the_letters_of_the_page():
    css = (Path(__file__).parent.parent / "web" / "src" / "styles" / "theme.css").read_text(encoding="utf-8")
    light, dark = css.split('[data-theme="dark"] {')
    for theme, tokens in (("light", light), ("dark", dark)):
        ground, ink = http_run.THEMES[theme]
        assert f"--background: {ground};" in tokens and f"--foreground: {ink};" in tokens
    assert f"--font: {http_run.FONT};" in light


def test_only_the_person_presses_and_only_on_the_page_of_this_service(start, tmp_path):
    problem(press(start()), 403, "person_required", RUN, "post")                                    # a program
    person = start({"AMEMO_UI_ORIGINS": "http://127.0.0.1:5173"}, person=True)
    problem(press(person, headers={"X-Amemo-Agent": "model:bot"}), 403, "person_required", RUN, "post")
    for origin in ("http://127.0.0.1:5173", None):                      # the development server, no page at all
        response = person.post(f"{V1}{RUN}", json={"html": BLOCK, "theme": "light"},
                               headers={"Origin": origin} if origin else {})
        problem(response, 403, "bad_origin", RUN, "post")
    for body in ({"html": BLOCK}, {"html": 1, "theme": "light"}, {"html": BLOCK, "theme": "sepia"},
                 {"html": BLOCK, "theme": "light", "ref": "atm:a"}, {"html": "\ud800", "theme": "light"}):
        response = person.post(f"{V1}{RUN}", content=json.dumps(body),            # a lone surrogate leaves only so
                               headers={"Origin": HERE, "Content-Type": "application/json"})
        problem(response, 422, "invalid_request", RUN, "post")
    assert press(person, "я" * (RUN_BYTES // 2)).status_code == 200
    problem(press(person, "я" * (RUN_BYTES // 2) + "."), 413, "too_large", RUN, "post")

    shared = start({"AMEMO_TOKENS": tokens_file(tmp_path, ("t-ann", "person:ann", True))})
    assert shared.get("/run/x").status_code == 401
    shared.headers["Authorization"] = "Bearer t-ann"
    problem(press(shared), 403, "person_required", RUN, "post")
    assert shared.get("/run/x").status_code == 404 and shared.get(f"{V1}/session").json()["run_port"] is None


def test_a_team_server_has_no_page_with_scripts(server_, world):
    client = server_()
    for role in world:
        for method, path in (("POST", f"{V1}{RUN}"), ("GET", "/run/x"), ("GET", f"{V1}{WORD}")):
            refused = client.request(method, path, headers=auth(world, role))
            assert (refused.status_code, code(refused)) == (403, "off_in_team"), (role, path)
        assert client.get(f"{V1}/session", headers=auth(world, role)).json()["run_port"] is None


def test_the_port_of_the_cloud_and_a_service_open_to_the_network_do_not_know_it(start):
    person = start(person=True)
    src = press(person).json()["src"]
    cloud = "http://127.0.0.1:8768"
    assert person.get(src.replace(OTHER, cloud)).status_code == 404
    assert person.post(f"{cloud}{V1}{RUN}", json={"html": BLOCK, "theme": "light"}).status_code == 404
    assert person.get(src).status_code == 200                                          # the ticket was not spent
    network = start({"AMEMO_HOST": "127.0.0.2"}, person=True)
    problem(press(network), 404, "not_found", RUN, "post")
    assert network.get(f"{V1}/session").json()["run_port"] is None


def test_a_block_waits_a_minute_and_only_a_few_wait():
    now = [0.0]
    waiting = http_run.Waiting(clock=lambda: now[0])
    first, second, third, *_ = [waiting.put(str(n)) for n in range(http_run.WAITING + 1)]
    assert waiting.take(first) is None                                                      # the oldest went
    now[0] = 59.9
    assert waiting.take(second) == "1" and waiting.take(second) is None
    now[0] = 60.0
    assert waiting.take(third) is None and waiting.pages == {}


def test_no_other_program_answers_for_localhost(monkeypatch):
    monkeypatch.setattr(http_run, "_taken", {})
    with socket.socket(socket.AF_INET6, socket.SOCK_STREAM) as other:
        try:
            other.bind(("::1", 0))
        except OSError:
            pytest.skip("this computer has no IPv6")
        port = other.getsockname()[1]
        with pytest.raises(problems.Problem) as refused:
            http_run.take_other_loopback(port)
        assert (refused.value.status, refused.value.code) == (409, "port_taken")
    http_run.take_other_loopback(port)
    http_run.take_other_loopback(port)                                                      # the next press
    with http_run._taken[port], socket.socket(socket.AF_INET6, socket.SOCK_STREAM) as late, pytest.raises(OSError):
        late.bind(("::1", port))


def test_every_command_of_the_page_but_quitting_wants_the_word():
    """desktop/src-tauri: a command the page may call without from_page is open to every frame of the window."""
    app = Path(__file__).parent.parent / "desktop" / "src-tauri"
    allowed = json.loads((app / "capabilities" / "service.json").read_text(encoding="utf-8"))["permissions"]
    source = (app / "src" / "main.rs").read_text(encoding="utf-8")
    commands = dict(re.findall(r"#\[tauri::command\]\n(?:async )?fn (\w+)\((.*?)\n}\n", source, re.S))
    called = {name.removeprefix("allow-").replace("-", "_") for name in allowed if name.startswith("allow-")}
    wants = {name for name in called if "from_page(&window, word)?;" in commands[name]}
    # a silent service gives no word, and quitting must not hang on it (web/src/api/word.test.ts)
    assert called - wants == {"quit_app"} and "service_page(&window)" in commands["quit_app"]


def test_only_the_own_page_reads_the_word_of_the_app(start):
    person = start(person=True)
    file = person.app.state.settings.state / "keys" / "desktop-word"           # made before the app can ask
    answer = person.get(f"{V1}{WORD}")
    assert contract.check(answer, WORD) == {"word": file.read_text("ascii").strip()}
    assert len(answer.json()["word"]) == 43 and answer.headers["cache-control"] == "no-store"
    if os.name == "posix":
        assert file.stat().st_mode & 0o777 == 0o600
    problem(person.get(f"{V1}{WORD}", headers=FRAME), 403, "bad_origin", WORD)
    problem(person.get(f"{V1}{WORD}", headers={"Origin": "null"}), 403, "bad_origin", WORD)
    problem(start().get(f"{V1}{WORD}"), 403, "person_required", WORD)


def test_the_word_the_app_took_away_comes_back_with_the_page(start):
    """An app that finds a service running forgets the word of an earlier one (service.rs, child_args)."""
    person = start(person=True)
    file = person.app.state.settings.state / "keys" / "desktop-word"
    before = file.read_text("ascii")
    file.unlink()
    assert person.get(f"{V1}/session").status_code == 200 and not file.exists()              # not from a page
    person.get(f"{V1}/session", headers={"Sec-Fetch-Site": "same-origin"})
    after = file.read_text("ascii")
    assert after != before and person.get(f"{V1}{WORD}").json() == {"word": after.strip()}
