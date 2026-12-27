"""Публичный адрес одной кнопкой (план 2026-12-21-amemo-cloud-address-button): помощник amemo-gate под управлением
службы. Настоящий помощник (Go, tsnet) здесь не запускается: вместо него — поддельный, который печатает те же строки
JSON и ждёт закрытия stdin. Проверка адреса снаружи подменена (фикстура svc из test_cloud_access)."""
import json
import sys
import time
from types import SimpleNamespace

import pytest

from amemo import oauth
from amemo.agents import connections
from amemo.service import gate as gate_
from amemo.service import http_cloud
from amemo.service.gate import Gate

pytest_plugins = ["test_service_write"]     # fixture kb

V1 = "/api/v1"
API = f"{V1}/cloud-access"
PUBLIC = "https://amemo.example.ts.net"
PERSON = {"Sec-Fetch-Site": "same-origin"}

ADDRESS = "https://amemo.tail0000.ts.net"
SIGN_IN = "https://login.tailscale.com/a/0123456789"
APPROVE = "https://login.tailscale.com/f/funnel?node=n0123"
# the details of a wait: gate/main.go
NOT_COVERED = "the permission has not reached this computer: the Tailscale policy may not cover it"
NEW_COMPUTER = "the tailnet asks its admin to approve a new computer"
UNREACHABLE = "cannot reach Tailscale yet"

FAKE = """#!{python}
import json, os, sys, time
plan_path = {plan!r}
plan = json.load(open(plan_path))
with open({log!r}, "a") as f:
    f.write(json.dumps(sys.argv[1:]) + "\\n")
    if hasattr(os, "getpgid"):
        f.write(f"pgid {{os.getpgid(0)}}\\n")
    f.write("env " + json.dumps(sorted(os.environ)) + "\\n")
for i, line in enumerate(plan["lines"]):
    if plan.get("steps") and i:
        while not os.path.exists(f"{{plan_path}}.{{i}}"):
            time.sleep(0.02)
    print(json.dumps(line), flush=True)
if plan.get("exit") is not None:
    sys.exit(plan["exit"])
sys.stdin.read()
print(json.dumps({{"state": "stopped"}}), flush=True)
with open({log!r}, "a") as f:
    f.write("stopped\\n")
"""


class Listener:
    """Облачный порт службы (server.CloudListener): free — свободен ли порт для этой службы при ensure()."""

    def __init__(self):
        self.listening, self.free, self.ensured = True, True, 0

    async def ensure(self):
        self.ensured += 1
        self.listening = self.free


@pytest.fixture
def svc(serve, kb, docs, tmp_path, monkeypatch):
    """Личная служба (как в test_cloud_access): human() — cookie человека, open_() — доступ со своим адресом PUBLIC.
    Облачный порт держит эта служба (Listener; в тестах сервера uvicorn нет)."""
    monkeypatch.setattr(oauth, "check_address", lambda cloud, **kw: (True, "ok"))
    client = serve({"AMEMO_DOCS": str(docs), "AMEMO_STATE": str(tmp_path / "state")})
    client.app.state.cloud_listener = Listener()

    def human():
        assert client.get(f"{V1}/session", headers=PERSON).status_code == 200

    def open_():
        human()
        assert client.put(f"{API}/address", json={"address": PUBLIC}).status_code == 200
        body = client.post(f"{API}/start").json()
        assert body["state"] == "on", body
        return body

    client.human, client.open_ = human, open_
    yield client
    helper = client.app.state.gate
    if helper is not None:
        helper.stop()


class Fake:
    def __init__(self, tmp_path, lines, *, exit=None, steps=False):
        self.plan = tmp_path / "plan.json"
        self.plan.write_text(json.dumps({"lines": lines, "exit": exit, "steps": steps}))
        self.log = tmp_path / "gate.log"
        self.script = tmp_path / "fake-gate"
        self.script.write_text(FAKE.format(python=sys.executable, plan=str(self.plan), log=str(self.log)))
        self.script.chmod(0o755)
        self.step = 0

    def next(self):
        self.step += 1
        (self.plan.parent / f"{self.plan.name}.{self.step}").touch()

    def runs(self) -> list[list[str]]:
        if not self.log.exists():
            return []
        return [json.loads(line) for line in self.log.read_text().splitlines() if line.startswith("[")]

    def groups(self) -> list[int]:
        if not self.log.exists():
            return []
        return [int(line.split()[1]) for line in self.log.read_text().splitlines() if line.startswith("pgid ")]

    def env(self) -> list[str]:
        if not self.log.exists():
            return []
        found = [json.loads(line[4:]) for line in self.log.read_text().splitlines() if line.startswith("env ")]
        return found[-1] if found else []

    def stopped(self) -> bool:
        return self.log.exists() and "stopped" in self.log.read_text().splitlines()


def _helper(client, tmp_path, lines, **kw) -> Fake:
    fake = Fake(tmp_path, lines, **kw)
    client.app.state.gate = Gate(state_dir=tmp_path / "state" / "gate", binary=fake.script,
                                 digest=gate_.sha256(fake.script))
    return fake


def _restart(client):
    """Служба «перезапускается»: в новом процессе помощник ещё не нужен и не запущен (resume решит сам)."""
    client.app.state.gate_wanted = False
    client.app.state.gate.stop()


def _until(client, check, tries=200):
    body = None
    for _ in range(tries):
        body = client.get(API).json()
        if check(body):
            return body
        time.sleep(0.05)
    raise AssertionError(body)


def _wait(predicate, tries=200):
    for _ in range(tries):
        if predicate():
            return
        time.sleep(0.05)
    raise AssertionError("timed out")


def test_one_button_signs_in_approves_and_gives_a_checked_address(svc, tmp_path):
    fake = _helper(svc, tmp_path, [{"state": "starting"}, {"state": "needs_sign_in", "url": SIGN_IN},
                                   {"state": "needs_approval", "url": APPROVE},
                                   {"state": "ready", "address": ADDRESS}], steps=True)
    svc.human()
    first = svc.post(f"{API}/start").json()
    assert first["enabled"] is True and first["one_button"] is True and first["state"] == "starting", first
    fake.next()
    body = _until(svc, lambda b: b["state"] == "needs_sign_in")
    assert body["action_url"] == SIGN_IN and body["address"] is None
    fake.next()
    body = _until(svc, lambda b: b["state"] == "needs_approval")
    assert body["action_url"] == APPROVE
    fake.next()
    body = _until(svc, lambda b: b["state"] == "on")
    assert body["address"] == ADDRESS and body["connector_url"] == f"{ADDRESS}/mcp" and body["own_address"] is False
    # только облачный порт, порт службы — никогда; состояние узла — в AMEMO_STATE/gate
    (args,) = fake.runs()
    port = args[args.index("--port") + 1]
    assert port == "8768" and "8767" not in args
    assert args[args.index("--dir") + 1] == str(tmp_path / "state" / "gate" / "node")
    assert args[args.index("--hostname") + 1] == "amemo"


def test_every_wait_of_the_helper_is_told_and_none_asks_for_an_address(tmp_path):
    """A helper that says starting again after the permission and names what holds it; the older one says neither
    (the test above): its wait simply ends with ready."""
    fake = Fake(tmp_path, [{"state": "starting", "detail": UNREACHABLE},
                           {"state": "needs_approval", "url": APPROVE, "detail": NOT_COVERED}, {"state": "starting"},
                           {"state": "ready", "address": ADDRESS}], steps=True)
    helper = Gate(state_dir=tmp_path / "gate", binary=fake.script, digest=gate_.sha256(fake.script))
    app = SimpleNamespace(state=SimpleNamespace(gate=helper, gate_wanted=True,
                                                settings=SimpleNamespace(cloud_port=8768)))
    told = lambda: http_cloud.state_of(app, oauth.Cloud(enabled=True, public_url=None, instance="x"))  # noqa: E731
    helper.start(8768, 8767)
    try:
        for state, url, detail in (("starting", None, UNREACHABLE),
                                   ("needs_approval", APPROVE, NOT_COVERED), ("starting", None, None)):
            _wait(lambda: helper.status == gate_.Status(state=state, url=url, detail=detail))
            body = told()
            assert (body["state"], body["action_url"], body["detail"]) == (state, url, detail), body
            fake.next()
        _wait(lambda: helper.status.state == "ready")
        body = told()                       # ready, the address is not written yet: no «no public address yet»
        assert (body["state"], body["detail"]) == ("starting", None), body
    finally:
        helper.stop()


def test_the_helper_never_starts_without_the_persons_click(svc, tmp_path):
    fake = _helper(svc, tmp_path, [{"state": "starting"}])
    assert svc.get(API).json()["state"] == "off"
    assert svc.post(f"{API}/start").json()["code"] == "person_required"
    svc.human()
    assert svc.post(f"{API}/start", headers={"X-Amemo-Agent": "model:x"}).json()["code"] == "person_required"
    time.sleep(0.3)
    assert fake.runs() == [] and svc.get(API).json()["enabled"] is False


def test_a_failing_helper_rolls_back_to_off_and_says_why(svc, tmp_path):
    reason = "this tailnet does not allow public addresses: its admin must turn on Funnel"
    fake = _helper(svc, tmp_path, [{"state": "starting"}, {"state": "error", "detail": reason}], exit=1)
    svc.human()
    svc.post(f"{API}/start")
    body = _until(svc, lambda b: not b["enabled"])
    assert body["state"] == "off" and body["detail"] == reason and body["address"] is None
    assert len(fake.runs()) == 1
    # and a helper that just ends: the same, with the general sentence
    again = tmp_path / "again"
    again.mkdir()
    _helper(svc, again, [{"state": "starting"}], exit=0)
    svc.post(f"{API}/start")
    body = _until(svc, lambda b: not b["enabled"])
    assert body["detail"] == gate_.STOPPED


def test_a_damaged_helper_is_refused_and_access_stays_off(svc, tmp_path):
    fake = Fake(tmp_path, [{"state": "starting"}])
    svc.app.state.gate = Gate(state_dir=tmp_path / "state" / "gate", binary=fake.script, digest="0" * 64)
    svc.human()
    body = svc.post(f"{API}/start").json()
    assert body["enabled"] is False and body["state"] == "off" and body["detail"] == gate_.DAMAGED
    assert fake.runs() == []
    # a copy changed after it was verified once is refused too: the original is the trust root
    svc.app.state.gate = Gate(state_dir=tmp_path / "state" / "gate", binary=fake.script,
                              digest=gate_.sha256(fake.script))
    copy = svc.app.state.gate.verified()
    copy.write_text(copy.read_text() + "\n# changed\n")
    assert svc.app.state.gate.verified().read_text() == fake.script.read_text()


def test_without_the_helper_one_button_is_not_offered_and_nothing_is_left_on(svc, tmp_path):
    svc.app.state.gate = Gate(state_dir=tmp_path / "state" / "gate")
    status = svc.get(API).json()
    assert status["one_button"] is False
    svc.human()
    body = svc.post(f"{API}/start").json()
    assert body["enabled"] is False and body["detail"] == gate_.NOT_SHIPPED


def test_stop_ends_the_helper_cleanly(svc, tmp_path):
    fake = _helper(svc, tmp_path, [{"state": "starting"}, {"state": "ready", "address": ADDRESS}])
    svc.human()
    svc.post(f"{API}/start")
    _until(svc, lambda b: b["state"] == "on")
    body = svc.post(f"{API}/stop").json()
    assert body["enabled"] is False and body["detail"] is None
    _wait(fake.stopped)
    assert not svc.app.state.gate.running


def test_own_address_replaces_the_helper(svc, tmp_path):
    fake = _helper(svc, tmp_path, [{"state": "starting"}, {"state": "needs_sign_in", "url": SIGN_IN}])
    svc.human()
    svc.post(f"{API}/start")
    _until(svc, lambda b: b["state"] == "needs_sign_in")
    body = svc.put(f"{API}/address", json={"address": PUBLIC}).json()
    assert body["own_address"] is True and body["address"] == PUBLIC
    _wait(fake.stopped)
    body = svc.post(f"{API}/start").json()
    assert body["state"] == "on" and body["connector_url"] == f"{PUBLIC}/mcp"
    assert len(fake.runs()) == 1                       # the own address needs no helper


def test_a_late_check_of_an_old_address_is_not_written_to_the_new_one(svc, monkeypatch):
    # recheck M2: «Проверить» on a typo, the address corrected while that check still runs
    import threading
    other = "https://amemo2.example.ts.net"

    def check(cloud, **kw):
        if cloud.public_url == PUBLIC:
            time.sleep(0.8)
            return False, "the address does not answer"
        return True, "ok"

    svc.open_()
    monkeypatch.setattr(oauth, "check_address", check)
    late = threading.Thread(target=lambda: svc.post(f"{API}/check"))
    late.start()
    time.sleep(0.2)
    body = svc.put(f"{API}/address", json={"address": other}).json()
    assert body["state"] == "on", body
    late.join()
    body = svc.get(API).json()
    assert body["address"] == other and body["state"] == "on", body
    with svc.app.state.pool.connection() as conn:
        assert oauth.state(conn).check_ok is True


@pytest.mark.serial(reason="measures time")
def test_closing_access_does_not_wait_for_the_outside_check(svc, monkeypatch):
    # recheck M1: the check of an own address takes up to 10 s; closing must take effect at once
    import threading

    def slow(cloud, **kw):
        time.sleep(1.5)
        return False, "the address does not answer"

    svc.open_()
    svc.post(f"{API}/stop")
    monkeypatch.setattr(oauth, "check_address", slow)
    opening = threading.Thread(target=lambda: svc.post(f"{API}/start"))
    opening.start()
    time.sleep(0.3)
    began = time.monotonic()
    body = svc.post(f"{API}/stop").json()
    assert time.monotonic() - began < 1.0, "closing waited for the check"
    assert body["enabled"] is False, body
    opening.join()
    with svc.app.state.pool.connection() as conn:
        assert oauth.state(conn).enabled is False


def test_clearing_the_address_switches_access_off(svc):
    body = svc.open_()
    assert body["enabled"] is True
    body = svc.put(f"{API}/address", json={"address": None}).json()
    assert body["enabled"] is False and body["address"] is None


def test_an_outside_check_that_cannot_pass_from_this_computer_is_only_a_note(svc, tmp_path, monkeypatch):
    # with Tailscale already on this computer the name leads into the tailnet, and a Funnel-only listener does not
    # answer there: readiness comes from the helper (node up, Funnel serving, certificate issued), not this check
    monkeypatch.setattr(oauth, "check_address", lambda cloud, **kw: (False, "the address does not answer"))
    monkeypatch.setattr(http_cloud, "CHECK_WINDOW", 0.2)
    monkeypatch.setattr(http_cloud, "CHECK_EVERY", 0.0)
    fake = _helper(svc, tmp_path, [{"state": "starting"}, {"state": "ready", "address": ADDRESS}])
    svc.human()
    svc.post(f"{API}/start")
    # until the check passes or its window ends, nothing claims the address answers: a waiting line (recheck N4)
    body = _until(svc, lambda b: b["address"] == ADDRESS)
    assert body["state"] == "starting" and body["enabled"] is True and body["detail"] == http_cloud.CHECKING, body
    rows = {r["id"]: r for r in svc.get("/api/v1/connections", headers=PERSON).json()["programs"]}
    assert rows["claude-web"]["state"] == "unavailable"
    body = _until(svc, lambda b: b["state"] == "on")
    assert body["enabled"] is True and body["detail"] == http_cloud.NOT_FROM_HERE
    time.sleep(0.3)
    assert not fake.stopped() and svc.app.state.gate.running
    rows = {r["id"]: r for r in svc.get("/api/v1/connections", headers=PERSON).json()["programs"]}
    assert rows["claude-web"]["state"] == "not_connected"
    svc.post(f"{API}/stop")


def test_a_restart_never_waits_again_for_a_check_that_cannot_pass_from_this_computer(svc, tmp_path, monkeypatch):
    # recheck C1: with Tailscale on this computer the check never passes; once its window ended for this address,
    # a restart and a re-open show «on» with the note at once instead of 10 more minutes of «checking»
    monkeypatch.setattr(oauth, "check_address", lambda cloud, **kw: (False, "the address does not answer"))
    monkeypatch.setattr(http_cloud, "CHECK_WINDOW", 0.2)
    monkeypatch.setattr(http_cloud, "CHECK_EVERY", 0.0)
    fake = _helper(svc, tmp_path, [{"state": "starting"}, {"state": "ready", "address": ADDRESS}])
    svc.human()
    svc.post(f"{API}/start")
    body = _until(svc, lambda b: b["state"] == "on")
    assert body["detail"] == http_cloud.NOT_FROM_HERE, body
    with svc.app.state.pool.connection() as conn:
        assert oauth.state(conn).check_ok is False             # the ended window is remembered with the address
    _restart(svc)
    _wait(fake.stopped)
    svc.app.state.gate_checked_done, svc.app.state.gate_since, svc.app.state.gate_note = False, None, None
    monkeypatch.setattr(http_cloud, "CHECK_WINDOW", 600.0)       # a second wait would now take 10 minutes
    svc.portal.call(http_cloud.resume, svc.app)
    _wait(lambda: svc.app.state.gate.status.state == "ready")
    body = svc.get(API).json()
    assert body["state"] == "on" and body["detail"] == http_cloud.NOT_FROM_HERE, body
    # closing and opening again: the same address, no new wait either
    svc.post(f"{API}/stop")
    svc.post(f"{API}/start")
    _wait(lambda: svc.app.state.gate.status.state == "ready")
    body = svc.get(API).json()
    assert body["state"] == "on" and body["detail"] == http_cloud.NOT_FROM_HERE, body
    svc.post(f"{API}/stop")


def test_a_restart_shows_an_address_that_passed_the_check_as_on_at_once(svc, tmp_path, monkeypatch):
    # recheck NEW-1: with Tailscale on this computer the check fails after every start; an address that already
    # passed must not wait 10 minutes behind «checking» again
    fake = _helper(svc, tmp_path, [{"state": "starting"}, {"state": "ready", "address": ADDRESS}])
    svc.human()
    svc.post(f"{API}/start")
    _until(svc, lambda b: b["state"] == "on")
    with svc.app.state.pool.connection() as conn:
        assert oauth.state(conn).check_ok is True              # remembered with the address
    _restart(svc)
    _wait(fake.stopped)
    svc.app.state.gate_checked_done, svc.app.state.gate_since, svc.app.state.gate_note = False, None, None
    monkeypatch.setattr(oauth, "check_address", lambda cloud, **kw: (False, "the address does not answer"))
    svc.portal.call(http_cloud.resume, svc.app)
    _wait(lambda: svc.app.state.gate.status.state == "ready")
    body = svc.get(API).json()
    assert body["state"] == "on" and body["address"] == ADDRESS, body
    rows = {r["id"]: r for r in svc.get("/api/v1/connections", headers=PERSON).json()["programs"]}
    assert rows["claude-web"]["state"] == "not_connected"
    svc.post(f"{API}/stop")


def test_an_own_address_that_answers_late_after_a_start_turns_on_by_itself(svc, monkeypatch):
    # the computer starts before its network: the first checks fail, then the address answers; nothing is recorded
    # as «does not answer» inside the window and the person does not have to press «Проверить»
    svc.open_()
    http_cloud.forget_own_checks(svc.app)                         # the service starts again
    answers = iter([False, False])
    monkeypatch.setattr(oauth, "check_address", lambda cloud, **kw: (next(answers, True), "-"))
    monkeypatch.setattr(http_cloud, "CHECK_EVERY", 0.0)
    for _ in range(2):
        svc.portal.call(http_cloud.recheck_own, svc.app)
        body = svc.get(API).json()
        assert body["state"] == "starting" and body["detail"] == http_cloud.CHECKING, body
        with svc.app.state.pool.connection() as conn:
            assert oauth.state(conn).check_ok is not False        # not recorded as false inside the window
    svc.portal.call(http_cloud.recheck_own, svc.app)
    assert svc.get(API).json()["state"] == "on"


@pytest.mark.serial(reason="depends on real time")
def test_an_own_address_that_stays_down_is_rechecked_slowly_and_comes_back(svc, monkeypatch):
    svc.open_()
    http_cloud.forget_own_checks(svc.app)
    up = {"now": False}
    calls = []

    def check(cloud, **kw):
        calls.append(1)
        return up["now"], "-"

    monkeypatch.setattr(oauth, "check_address", check)
    monkeypatch.setattr(http_cloud, "CHECK_WINDOW", 0.2)
    monkeypatch.setattr(http_cloud, "CHECK_EVERY", 0.0)
    monkeypatch.setattr(http_cloud, "OWN_RETRY", 0.3)
    svc.portal.call(http_cloud.recheck_own, svc.app)
    time.sleep(0.3)
    svc.portal.call(http_cloud.recheck_own, svc.app)
    assert svc.get(API).json()["state"] == "error"                # the window ended: said honestly
    count = len(calls)
    svc.portal.call(http_cloud.recheck_own, svc.app)
    assert len(calls) == count                                    # the slow pace: not again at once
    up["now"] = True
    time.sleep(0.35)
    svc.portal.call(http_cloud.recheck_own, svc.app)
    assert svc.get(API).json()["state"] == "on"                   # back by itself
    count = len(calls)
    time.sleep(0.35)
    svc.portal.call(http_cloud.recheck_own, svc.app)
    assert len(calls) == count                                    # passed once: no more checks in this run
    svc.post(f"{API}/stop")
    http_cloud.forget_own_checks(svc.app)
    svc.portal.call(http_cloud.recheck_own, svc.app)
    assert len(calls) == count                                    # access off: nothing is checked


def test_a_helper_address_without_its_file_is_not_shown_as_on_until_checked_here(svc, tmp_path, monkeypatch):
    # recheck M3: the state folder changed or address.json was lost; the stored check_ok belongs to another run
    fake = _helper(svc, tmp_path, [{"state": "starting"}, {"state": "ready", "address": ADDRESS}])
    svc.human()
    svc.post(f"{API}/start")
    _until(svc, lambda b: b["state"] == "on")
    _restart(svc)
    _wait(fake.stopped)
    (tmp_path / "state" / "gate" / "address.json").unlink()
    http_cloud.forget_own_checks(svc.app)                         # a new process has checked nothing yet
    monkeypatch.setattr(oauth, "check_address", lambda cloud, **kw: (False, "the address does not answer"))
    monkeypatch.setattr(http_cloud, "CHECK_WINDOW", 0.3)
    monkeypatch.setattr(http_cloud, "CHECK_EVERY", 0.0)
    monkeypatch.setattr(http_cloud, "OWN_RETRY", 600.0)           # the first check past the window must not wait
    svc.portal.call(http_cloud.resume, svc.app)
    body = svc.get(API).json()
    assert body["state"] != "on", body                            # no helper runs: nothing answers there
    svc.portal.call(http_cloud.recheck_own, svc.app)              # inside the window: still checking
    assert svc.get(API).json()["state"] == "starting"
    time.sleep(0.4)
    svc.portal.call(http_cloud.recheck_own, svc.app)              # the window ended: «does not answer»
    body = svc.get(API).json()
    assert body["state"] == "error" and body["detail"] == "the address does not answer as this amemo", body
    assert len(fake.runs()) == 1


def test_the_helper_remembers_its_address_through_a_temporary_file(tmp_path, monkeypatch):
    import os
    helper = Gate(state_dir=tmp_path / "gate")
    replaced = []
    real = os.replace
    monkeypatch.setattr(os, "replace", lambda a, b: (replaced.append((str(a), str(b))), real(a, b)))
    helper._remember(ADDRESS)
    assert helper.known_address == ADDRESS
    assert replaced and replaced[0][1] == str(tmp_path / "gate" / "address.json")


def test_cloud_rows_follow_the_helper_not_an_old_check(svc, tmp_path):
    fake = _helper(svc, tmp_path, [{"state": "starting"}, {"state": "ready", "address": ADDRESS}])
    svc.human()
    svc.post(f"{API}/start")
    _until(svc, lambda b: b["state"] == "on")
    _restart(svc)                                   # the address and its old check stay in the database
    _wait(fake.stopped)
    body = svc.get(API).json()
    assert body["state"] != "on", body
    rows = {r["id"]: r for r in svc.get("/api/v1/connections", headers=PERSON).json()["programs"]}
    # access is open and only its address is not ready: the row does not ask to open it
    assert rows["claude-web"]["state"] == "unavailable" and rows["claude-web"]["reason"] == "address_wait"


def test_restart_brings_back_only_a_helper_address(svc, tmp_path):
    fake = _helper(svc, tmp_path, [{"state": "starting"}, {"state": "ready", "address": ADDRESS}])
    svc.human()
    svc.post(f"{API}/start")
    _until(svc, lambda b: b["state"] == "on")
    _restart(svc)
    _wait(fake.stopped)
    # the service starts again with access on: the helper comes back without a new click
    svc.portal.call(http_cloud.resume, svc.app)
    _wait(lambda: len(fake.runs()) == 2)
    svc.post(f"{API}/stop")


def test_restart_never_publishes_a_cloud_port_another_program_holds(svc, tmp_path, monkeypatch):
    monkeypatch.setattr(http_cloud, "PORT_RETRY", 0.0)
    fake = _helper(svc, tmp_path, [{"state": "starting"}, {"state": "ready", "address": ADDRESS}])
    svc.human()
    svc.post(f"{API}/start")
    _until(svc, lambda b: b["state"] == "on")
    _restart(svc)
    _wait(fake.stopped)
    # amemo starts again while another program holds the cloud port: the helper does not start
    listener = svc.app.state.cloud_listener
    listener.free = False
    svc.portal.call(listener.ensure)
    svc.portal.call(http_cloud.resume, svc.app)
    for _ in range(5):
        body = svc.get(API).json()
        assert body["enabled"] is True and body["state"] == "error" and "busy" in body["detail"], body
    time.sleep(0.3)
    assert len(fake.runs()) == 1 and not svc.app.state.gate.running
    # the port is free again: the address comes back by itself, without a click
    listener.free = True
    _until(svc, lambda b: b["state"] == "on")
    assert len(fake.runs()) == 2
    svc.post(f"{API}/stop")


def test_a_helper_is_stopped_when_the_service_loses_the_cloud_port(svc, tmp_path):
    fake = _helper(svc, tmp_path, [{"state": "starting"}, {"state": "ready", "address": ADDRESS}])
    svc.human()
    svc.post(f"{API}/start")
    _until(svc, lambda b: b["state"] == "on")
    svc.app.state.cloud_listener.listening = False
    svc.app.state.cloud_listener.free = False
    body = svc.get(API).json()
    assert body["state"] == "error" and "busy" in body["detail"]
    _wait(fake.stopped)
    assert not svc.app.state.gate.running


def test_the_click_does_not_start_the_helper_without_the_cloud_port(svc, tmp_path):
    fake = _helper(svc, tmp_path, [{"state": "starting"}])
    svc.app.state.cloud_listener.free = False
    svc.human()
    body = svc.post(f"{API}/start").json()
    assert body["enabled"] is False and "busy" in body["detail"]
    svc.app.state.cloud_listener = None                # a service that does not serve the cloud port at all
    body = svc.post(f"{API}/start").json()
    assert body["enabled"] is False and "busy" in body["detail"]
    time.sleep(0.3)
    assert fake.runs() == []


def test_a_file_error_while_preparing_the_helper_is_a_refusal_not_a_crash(tmp_path):
    fake = Fake(tmp_path, [{"state": "starting"}])
    state = tmp_path / "gate"
    state.mkdir()
    (state / "bin").write_text("not a folder")            # the copy cannot be written (disk, rights, antivirus)
    helper = Gate(state_dir=state, binary=fake.script, digest=gate_.sha256(fake.script))
    with pytest.raises(gate_.GateError) as refused:
        helper.start(8768, 8767)
    assert refused.value.retry is True and str(refused.value).startswith(gate_.PREPARE)
    assert fake.runs() == []


def test_a_file_error_at_restart_never_stops_the_service_and_access_comes_back(svc, tmp_path, monkeypatch):
    monkeypatch.setattr(http_cloud, "BACKOFF", (0.0,))
    fake = _helper(svc, tmp_path, [{"state": "starting"}, {"state": "ready", "address": ADDRESS}])
    svc.human()
    svc.post(f"{API}/start")
    _until(svc, lambda b: b["state"] == "on")
    _restart(svc)
    _wait(fake.stopped)
    blocker = tmp_path / "state" / "gate" / "bin"
    for item in blocker.iterdir():
        item.unlink()
    blocker.rmdir()
    blocker.write_text("not a folder")
    svc.portal.call(http_cloud.resume, svc.app)            # returns: the lifespan goes on
    body = svc.get(API).json()
    assert body["enabled"] is True and body["state"] == "error", body
    assert body["detail"].startswith(gate_.PREPARE)
    with svc.app.state.pool.connection() as conn:
        assert oauth.state(conn).enabled is True
    blocker.unlink()                                       # the cause passes: the address comes back by itself
    _until(svc, lambda b: b["state"] == "on")
    assert len(fake.runs()) == 2
    svc.post(f"{API}/stop")


def test_a_helper_failure_while_the_click_is_saved_is_not_lost(svc, tmp_path, monkeypatch):
    import threading
    reason = "cannot start: boom"
    fake = _helper(svc, tmp_path, [{"state": "error", "detail": reason}], exit=1)
    configure = oauth.configure

    def slow(conn, **kw):                       # the click is stored after the helper already failed
        if kw.get("enabled") is True:
            time.sleep(0.8)
        return configure(conn, **kw)

    monkeypatch.setattr(oauth, "configure", slow)
    svc.human()
    click = threading.Thread(target=lambda: svc.post(f"{API}/start"))
    click.start()
    while click.is_alive():                     # the status is read meanwhile, as the watch and the UI do
        svc.get(API)
        time.sleep(0.05)
    body = _until(svc, lambda b: not b["enabled"])
    assert body["detail"] == reason, body
    assert len(fake.runs()) == 1


@pytest.mark.serial(reason="measures time")
def test_the_helper_lock_never_holds_up_the_service(svc, tmp_path):
    import threading

    import anyio
    _helper(svc, tmp_path, [{"state": "starting"}])
    helper = svc.app.state.gate
    helper._lock.acquire()                      # start() holds it while it hashes, copies and launches
    threading.Timer(1.0, helper._lock.release).start()

    async def probe():
        async with anyio.create_task_group() as tasks:
            tasks.start_soon(http_cloud.sync, svc.app)
            begun = anyio.current_time()
            await anyio.sleep(0.05)             # the event loop answers other requests meanwhile
            return anyio.current_time() - begun

    assert svc.portal.call(probe) < 0.5


def test_a_stop_during_a_slow_start_never_leaves_a_helper_running_with_access_off(svc, tmp_path, monkeypatch):
    # recheck F2: Escape while «Принять» is pending sends /stop while /start still launches the helper
    import threading
    _helper(svc, tmp_path, [{"state": "starting"}])
    launch = Gate.start

    def slow(self, *a, **kw):                   # on Windows hashing and copying the helper takes seconds
        time.sleep(0.8)
        return launch(self, *a, **kw)

    monkeypatch.setattr(Gate, "start", slow)
    svc.human()
    click = threading.Thread(target=lambda: svc.post(f"{API}/start"))
    click.start()
    time.sleep(0.2)
    svc.post(f"{API}/stop")
    click.join()
    time.sleep(0.3)
    body = svc.get(API).json()
    assert body["enabled"] is False, body
    assert not svc.app.state.gate.running
    with svc.app.state.pool.connection() as conn:
        assert oauth.state(conn).enabled is False


@pytest.mark.serial(reason="depends on real time")
def test_an_unfinished_sign_in_ends_after_a_time_limit(svc, tmp_path, monkeypatch):
    monkeypatch.setattr(http_cloud, "PENDING_LIMIT", 0.5)
    fake = _helper(svc, tmp_path, [{"state": "starting"}, {"state": "needs_sign_in", "url": SIGN_IN}])
    svc.human()
    svc.post(f"{API}/start")
    _until(svc, lambda b: b["state"] == "needs_sign_in")
    body = _until(svc, lambda b: not b["enabled"])
    assert body["state"] == "off" and body["detail"] == http_cloud.NOT_FINISHED, body
    _wait(fake.stopped)


@pytest.mark.parametrize("state, detail, over, reason", [
    ("needs_sign_in", None, 1, http_cloud.NOT_FINISHED),
    ("needs_approval", NOT_COVERED, 1, http_cloud.NOT_FINISHED),    # a guess: the person may not have allowed yet
    ("needs_approval", NEW_COMPUTER, 1, NEW_COMPUTER),
    ("starting", UNREACHABLE, 1, UNREACHABLE),
    ("starting", None, 1, None),                                    # the person is done, the certificate is coming
    ("starting", None, http_cloud.ISSUE_LIMIT + 1, http_cloud.NOT_FINISHED)])
def test_a_wait_that_ran_out_ends_with_a_fact_or_with_press_again(state, detail, over, reason):
    status = gate_.Status(state=state, detail=detail)
    assert http_cloud._wait_ended(status, http_cloud.PENDING_LIMIT) is None
    assert http_cloud._wait_ended(status, http_cloud.PENDING_LIMIT + over) == reason


def test_the_details_of_a_wait_are_the_words_of_the_helper():
    from pathlib import Path
    said = (Path(__file__).resolve().parents[1] / "gate" / "main.go").read_text(encoding="utf-8")
    assert all(f'"{detail}"' in said for detail in (NOT_COVERED, NEW_COMPUTER, UNREACHABLE))
    assert gate_.POLICY_GUESS in NOT_COVERED


def test_restart_does_not_relaunch_a_helper_that_never_gave_an_address(svc, tmp_path):
    fake = _helper(svc, tmp_path, [{"state": "starting"}, {"state": "needs_sign_in", "url": SIGN_IN}])
    svc.human()
    svc.post(f"{API}/start")
    _until(svc, lambda b: b["state"] == "needs_sign_in")
    _restart(svc)
    _wait(fake.stopped)
    svc.portal.call(http_cloud.resume, svc.app)
    body = svc.get(API).json()
    assert body["enabled"] is False and body["detail"] == http_cloud.NOT_FINISHED, body
    time.sleep(0.3)
    assert len(fake.runs()) == 1


def test_restart_switches_off_access_left_on_without_an_address(svc, tmp_path):
    svc.app.state.gate = Gate(state_dir=tmp_path / "state" / "gate")
    with svc.app.state.pool.connection() as conn:
        svc.app.state.cloud = oauth.configure(conn, enabled=True)
    svc.portal.call(http_cloud.resume, svc.app)
    body = svc.get(API).json()
    assert body["enabled"] is False and body["detail"] == gate_.NOT_SHIPPED


@pytest.mark.skipif(sys.platform == "win32", reason="process groups of POSIX")
def test_ctrl_c_in_the_terminal_does_not_reach_the_helper(tmp_path):
    import os
    fake = Fake(tmp_path, [{"state": "starting"}])
    helper = Gate(state_dir=tmp_path / "gate", binary=fake.script, digest=gate_.sha256(fake.script))
    helper.start(8768, 8767)
    try:
        _wait(lambda: fake.groups())
        assert fake.groups()[0] != os.getpgid(0)      # its own process group: the terminal's SIGINT is not its
    finally:
        helper.stop()


def test_a_helper_that_stops_cleanly_by_itself_is_not_a_failure(tmp_path):
    fake = Fake(tmp_path, [{"state": "starting"}, {"state": "ready", "address": ADDRESS}, {"state": "stopped"}],
                exit=0)
    helper = Gate(state_dir=tmp_path / "gate", binary=fake.script, digest=gate_.sha256(fake.script))
    helper.start(8768, 8767)
    _wait(lambda: fake.runs() and not helper.running and helper._proc is None)
    assert helper.forget_failure() is None and helper.status.state == "idle"


def test_stopping_the_service_never_switches_cloud_access_off(svc, tmp_path):
    fake = _helper(svc, tmp_path, [{"state": "starting"}, {"state": "ready", "address": ADDRESS}])
    svc.human()
    svc.post(f"{API}/start")
    _until(svc, lambda b: b["state"] == "on")
    # the service is stopping (Ctrl+C, SIGTERM, the app quits) and the helper ends abruptly meanwhile
    svc.app.state.closing = True
    svc.app.state.gate._proc.kill()
    _wait(lambda: svc.app.state.gate.status.state == "failed")
    for _ in range(3):
        svc.get(API)
    with svc.app.state.pool.connection() as conn:
        assert oauth.state(conn).enabled is True
    assert svc.app.state.cloud_failure is None
    assert len(fake.runs()) == 1


def test_a_lost_address_is_said_honestly_and_the_helper_comes_back(svc, tmp_path):
    lost = {"state": "lost", "detail": "the node is not running any more (NeedsLogin)"}
    fake = _helper(svc, tmp_path, [{"state": "starting"}, {"state": "ready", "address": ADDRESS}, lost], exit=3,
                   steps=True)
    svc.human()
    svc.post(f"{API}/start")
    fake.next()
    _until(svc, lambda b: b["state"] == "on")
    # the next run of the helper gives the address again; the restart waits for its pause
    fake.plan.write_text(json.dumps({"lines": [{"state": "starting"}, {"state": "ready", "address": ADDRESS}],
                                     "exit": None, "steps": False}))
    svc.app.state.gate_retry_at = float("inf")
    fake.next()                                       # the node is signed out: the address is gone
    body = _until(svc, lambda b: b["state"] == "error")
    assert body["enabled"] is True and body["detail"] == gate_.LOST, body
    with svc.app.state.pool.connection() as conn:
        assert oauth.state(conn).enabled is True
    rows = {r["id"]: r for r in svc.get("/api/v1/connections", headers=PERSON).json()["programs"]}
    assert rows["claude-web"]["state"] == "unavailable"
    svc.app.state.gate_retry_at = 0.0                 # the pause is over
    _until(svc, lambda b: b["state"] == "on")
    assert len(fake.runs()) == 2
    svc.post(f"{API}/stop")


def test_the_helper_tells_a_lost_address_from_a_failed_start(tmp_path):
    for lines, kind in (([{"state": "starting"}, {"state": "ready", "address": ADDRESS}], "lost"),
                        ([{"state": "starting"}], "exit")):
        folder = tmp_path / kind
        folder.mkdir()
        fake = Fake(folder, lines, exit=1)
        helper = Gate(state_dir=folder / "gate", binary=fake.script, digest=gate_.sha256(fake.script))
        helper.start(8768, 8767)
        _wait(lambda: helper.status.state == "failed")
        failure = helper.forget_failure()
        assert failure.kind == kind
        assert failure.detail == (gate_.LOST if kind == "lost" else gate_.STOPPED)


def test_a_relative_state_folder_is_given_to_the_helper_as_an_absolute_one(tmp_path, monkeypatch):
    import os
    fake = Fake(tmp_path, [{"state": "starting"}])
    monkeypatch.chdir(tmp_path)
    helper = Gate(state_dir="state/gate", binary=fake.script, digest=gate_.sha256(fake.script))
    helper.start(8768, 8767)
    try:
        _wait(lambda: fake.runs())
        (args,) = fake.runs()
        folder = args[args.index("--dir") + 1]
        assert os.path.isabs(folder) and folder == str(tmp_path / "state" / "gate" / "node")
    finally:
        helper.stop()


def test_the_helper_gets_no_secrets_of_the_service(tmp_path, monkeypatch):
    monkeypatch.setenv("AMEMO_DSN", "postgresql://amemo:secret@localhost/amemo")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-secret")
    monkeypatch.setenv("TS_AUTHKEY", "tskey-secret")
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.local:3128")
    fake = Fake(tmp_path, [{"state": "starting"}])
    helper = Gate(state_dir=tmp_path / "gate", binary=fake.script, digest=gate_.sha256(fake.script))
    helper.start(8768, 8767)
    try:
        _wait(lambda: fake.env())
        env = fake.env()
        assert "AMEMO_DSN" not in env and "OPENAI_API_KEY" not in env and "TS_AUTHKEY" not in env
        assert "HTTPS_PROXY" in env and "PATH" in env and "TS_NO_LOGS_NO_SUPPORT" in env
    finally:
        helper.stop()


def test_helper_never_opens_the_service_port(tmp_path):
    fake = Fake(tmp_path, [{"state": "starting"}])
    helper = Gate(state_dir=tmp_path / "gate", binary=fake.script, digest=gate_.sha256(fake.script))
    with pytest.raises(gate_.GateError):
        helper.start(8767, 8767)
    assert fake.runs() == []


def test_every_platform_has_a_pinned_checksum():
    for key in ("linux-amd64", "linux-arm64", "darwin-amd64", "darwin-arm64", "windows-amd64", "windows-arm64"):
        digest = gate_.pinned_digest(key)
        assert digest and len(digest) == 64 and int(digest, 16) >= 0, key
    assert gate_.platform_key("linux", "x86_64") == "linux-amd64"
    assert gate_.platform_key("win32", "AMD64") == "windows-amd64"
    assert gate_.platform_key("darwin", "arm64") == "darwin-arm64"
    assert gate_.platform_key("linux", "armv7l") is None


def test_windows_on_arm_with_an_x64_python_checks_the_binary_it_runs(tmp_path, monkeypatch):
    # an x64 Python under emulation: platform.machine() names the host (ARM64), the wheel holds the amd64 binary
    monkeypatch.setattr(gate_.platform, "machine", lambda: "ARM64")
    monkeypatch.setattr(gate_.sysconfig, "get_platform", lambda: "win-amd64")
    assert gate_.platform_key("win32") == "windows-amd64"
    # the wheel says what it holds, and that wins over the machine
    monkeypatch.setattr(gate_, "shipped_binary", lambda: None)
    monkeypatch.setattr(gate_, "shipped_target", lambda: "windows-amd64")
    assert Gate.default(tmp_path).digest == gate_.pinned_digest("windows-amd64")
    assert gate_.pinned_digest("windows-amd64") != gate_.pinned_digest("windows-arm64")


def test_amemo_web_installs_where_no_helper_wheel_fits():
    # no marker on amemo-gate: pip takes the platform wheel where one fits and the wheel without a binary elsewhere
    # (musl without a tag, 32-bit Python, other CPUs), so amemo[web] installs and updates everywhere
    import importlib.util
    import tomllib
    from pathlib import Path

    root = Path(__file__).resolve().parents[1]
    extra = tomllib.loads((root / "pyproject.toml").read_text(encoding="utf-8"))["project"]["optional-dependencies"]
    (pin,) = [entry for entry in extra["web"] if entry.startswith("amemo-gate")]
    assert ";" not in pin, pin
    spec = importlib.util.spec_from_file_location("gate_tool", root / "tools" / "gate.py")
    tool = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(tool)
    assert tool.FALLBACK == "py3-none-any"
    linux = [tag for (goos, _), tag in tool.TARGETS.items() if goos == "linux"]
    assert linux and all("musllinux" in tag for tag in linux)       # the static Linux binaries suit musl too
    # Go 1.27 binaries need macOS 13 (LC_BUILD_VERSION minos 13.0): older macOS takes the wheel without a binary
    mac = [tag for (goos, _), tag in tool.TARGETS.items() if goos == "darwin"]
    assert mac and all(tag.startswith("macosx_13_0_") for tag in mac), mac


def test_amemo_gate_declares_every_licence_it_ships(tmp_path):
    import importlib.util
    import tomllib
    from pathlib import Path

    root = Path(__file__).resolve().parents[1]
    meta = tomllib.loads((root / "gate" / "python" / "pyproject.toml").read_text(encoding="utf-8"))["project"]
    assert set(meta["license"].split(" AND ")) == {"AGPL-3.0-only", "BSD-3-Clause", "BSD-2-Clause", "Apache-2.0",
                                                   "MIT", "ISC"}
    spec = importlib.util.spec_from_file_location("gate_tool", root / "tools" / "gate.py")
    tool = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(tool)
    for name in ("LICENSE", "NOTICE.md", "license_test.go", "main.go", "PATENTS"):
        (tmp_path / name).write_text("x")
    assert [p.name for p in tool.licence_files(tmp_path)] == ["LICENSE", "NOTICE.md", "PATENTS"]


def test_the_contract_states_what_setting_the_address_does():
    from pathlib import Path

    import yaml
    root = Path(__file__).resolve().parents[1]
    spec = yaml.safe_load((root / "docs" / "api" / "http-v1.openapi.yaml").read_text(encoding="utf-8"))
    summary = spec["paths"]["/cloud-access/address"]["put"]["summary"]
    assert "stops the public address helper" in summary and "switches cloud access off" in summary


def test_cloud_chat_rows_follow_the_real_access():
    def rows():
        return [{"id": "chatgpt", "state": "unavailable", "reason": "needs_cloud", "way": None, "last_seen": None},
                {"id": "claude-web", "state": "unavailable", "reason": "needs_cloud", "way": None, "last_seen": None},
                {"id": "alice", "state": "unavailable", "reason": "needs_cloud", "way": None, "last_seen": None},
                {"id": "kimi-chat", "state": "unavailable", "reason": "no_mcp", "way": None, "last_seen": None}]

    assert connections.with_cloud(rows(), False, []) == rows()
    waits = {r["id"]: r["reason"] for r in connections.with_cloud(rows(), False, [], enabled=True)}
    assert waits["claude-web"] == "address_wait" and waits["kimi-chat"] == "no_mcp"
    grants = [{"redirect_host": "claude.ai", "write": False, "last_used_at": "2026-12-20T10:00:00+00:00"},
              {"redirect_host": "claude.ai", "write": True, "last_used_at": None}]
    by = {r["id"]: r for r in connections.with_cloud(rows(), True, grants)}
    assert by["claude-web"]["state"] == "connected" and by["claude-web"]["last_seen"] == "2026-12-20T10:00:00+00:00"
    assert by["claude-web"]["write"] is True                    # one of its two accesses writes
    assert connections.with_cloud(rows(), True, grants[:1])[1]["write"] is False
    assert by["chatgpt"]["state"] == "not_connected" and by["chatgpt"]["reason"] is None
    assert by["alice"]["state"] == "not_connected"
    assert by["kimi-chat"]["state"] == "unavailable" and by["kimi-chat"]["reason"] == "no_mcp"
    # an access key returns nowhere: it is no sign-in of a chat, whatever the person called it
    key = {"client_name": "Claude", "redirect_host": None, "write": True, "last_used_at": None}
    assert connections.with_cloud(rows(), True, [key])[1]["state"] == "not_connected"


def test_connections_screen_shows_cloud_rows_on(svc, monkeypatch):
    svc.open_()
    rows = {r["id"]: r for r in svc.get("/api/v1/connections", headers=PERSON).json()["programs"]}
    assert rows["chatgpt"]["state"] == "not_connected" and rows["claude-web"]["state"] == "not_connected"
    # the answer of a press («Подключить», «Отключить») says the same: it replaces the rows on the screen
    monkeypatch.setattr(connections, "disconnect", lambda program, env, state_dir:
                        connections.Result(program, ok=True, changed=False))
    done = svc.post("/api/v1/connections/disconnect", json={"program": "cursor"}).json()
    after = {r["id"]: r for r in done["programs"]}
    assert after["chatgpt"]["state"] == "not_connected" and after["claude-web"]["state"] == "not_connected"
