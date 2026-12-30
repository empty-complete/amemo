"""GET/PUT /api/v1/maintenance and POST /api/v1/maintenance/run: the Settings contract over HTTP."""
import threading

import pytest

from amemo.maintenance import runs

pytestmark = pytest.mark.usefixtures("schedule_command_recorder")

V1 = "/api/v1"
SAME = {"Sec-Fetch-Site": "same-origin"}


@pytest.fixture
def client(serve, tmp_path, monkeypatch):
    monkeypatch.setenv("PATH", str(tmp_path / "empty-bin"))           # the service reads its own environment
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "cfg"))
    c = serve({"PATH": str(tmp_path / "empty-bin"), "XDG_CONFIG_HOME": str(tmp_path / "cfg")})
    c.started, c.compared, c.os_calls = [], [], []
    c.app.state.maintenance_compare = lambda app, item: c.compared.append(item)
    c.app.state.maintenance_pass = lambda app: c.started.append(app)     # never a real agent client in tests
    c.app.state.schedule_runner = lambda argv, env: c.os_calls.append(argv)   # never the real OS scheduler
    return c


def person(client):
    assert client.get(f"{V1}/session", headers=SAME).status_code == 200
    return client


def test_get_status_is_readable_by_anyone(client):
    r = client.get(f"{V1}/maintenance")
    assert r.status_code == 200
    s = r.json()
    assert s["state"] == "off" and s["schedule"]["name"].startswith("amemo-maintain-") and s["schedule"]["error"] is None
    assert s["executors"]["linker"]["reason"] == "executor_missing"


def test_person_enables_and_pauses(client, pg):
    person(client)
    r = client.put(f"{V1}/maintenance", json={"enabled": True}, headers=SAME)
    assert r.status_code == 200 and r.json()["state"] == "idle"
    r = client.put(f"{V1}/maintenance", json={"paused": True}, headers=SAME)
    assert r.json()["state"] == "paused"
    r = client.put(f"{V1}/maintenance", json={"enabled": True}, headers=SAME)
    assert r.json()["paused"] is True


def test_person_configures_reviewer(client):
    person(client)
    r = client.put(f"{V1}/maintenance", json={"independent_review": True,
                                              "reviewer": "claude-code:claude-sonnet-5-5"}, headers=SAME)
    assert r.status_code == 200 and r.json()["executors"]["reviewer"]["source"] == "settings"
    r = client.put(f"{V1}/maintenance", json={"reviewer": "claude-code:sonnet"}, headers=SAME)
    assert r.status_code == 400 and r.json()["code"] == "model_unpinned"
    r = client.put(f"{V1}/maintenance", json={"reviewer": None}, headers=SAME)
    assert r.json()["executors"]["reviewer"]["source"] == "default"


def test_owner_turns_on_checking_with_another_model(client):
    s = client.get(f"{V1}/maintenance").json()
    assert s["independent_review"] is False and s["executors"]["reviewer"]["source"] == "keeper"
    assert client.put(f"{V1}/maintenance", json={"independent_review": True}).status_code == 403
    person(client)
    s = client.put(f"{V1}/maintenance", headers=SAME, json={"independent_review": True}).json()
    assert s["independent_review"] is True and s["executors"]["reviewer"]["source"] == "default"
    bad = client.put(f"{V1}/maintenance", headers=SAME, json={"independent_review": "yes"})
    assert bad.status_code == 400


@pytest.mark.parametrize("body", [{}, {"enabled": "yes"}, {"checkpoint": None}, {"enabled": True, "x": 1}])
def test_bad_bodies(client, body):
    person(client)
    assert client.put(f"{V1}/maintenance", json=body, headers=SAME).status_code == 400


def test_model_cannot_change_or_run(client):
    assert client.put(f"{V1}/maintenance", json={"enabled": True}).status_code == 403
    assert client.post(f"{V1}/maintenance/run").status_code == 403
    assert client.started == []


def test_run_starts_one_background_pass(client):
    person(client)
    r = client.post(f"{V1}/maintenance/run", headers=SAME)
    assert r.status_code == 202 and set(r.json()) >= {"state", "last_run"}
    assert len(client.started) == 1


def test_the_owner_says_when_and_how_much(client, pg):
    said = {"when": "week", "week_share": 20, "offers": False}
    assert client.put(f"{V1}/maintenance", json=said).status_code == 403
    person(client)
    s = client.put(f"{V1}/maintenance", json=said, headers=SAME).json()
    assert {key: s[key] for key in said} == said and runs.state(pg)["run_when"] == "week"
    assert client.put(f"{V1}/maintenance", json={"week_share": None}, headers=SAME).json()["week_share"] is None
    for bad in ({"when": "daily"}, {"week_share": 15}, {"week_share": True}, {"offers": None}):
        assert client.put(f"{V1}/maintenance", json=bad, headers=SAME).status_code == 400


def test_a_running_pass_is_asked_to_stop(client, pg):
    from datetime import datetime, timedelta, timezone

    import contract

    def stop():
        return contract.check(client.post(f"{V1}/maintenance/stop", headers=SAME), "/maintenance/stop", "post")

    assert client.post(f"{V1}/maintenance/stop").status_code == 403
    person(client)
    assert stop()["state"] == "off" and not runs.stop_asked(pg)          # nothing runs, nothing is remembered
    runs.force_holder(pg, "other", until=datetime.now(timezone.utc) + timedelta(minutes=5))
    assert stop()["state"] == "running" and runs.stop_asked(pg)


def test_run_refuses_while_a_pass_holds_the_lease(client, pg):
    from datetime import datetime, timedelta, timezone
    person(client)
    runs.force_holder(pg, "other", until=datetime.now(timezone.utc) + timedelta(minutes=5))
    r = client.post(f"{V1}/maintenance/run", headers=SAME)
    assert r.status_code == 409 and r.json()["code"] == "maintenance_running"
    assert client.started == []


def test_one_record_is_compared_on_the_word_of_the_person(client, pg, monkeypatch):
    from datetime import datetime, timedelta, timezone

    import contract
    from amemo import records
    from amemo.maintenance import runner, verify

    def ask(ref, status):
        response = client.post(f"{V1}/records/{ref}/compare", headers=SAME)
        assert response.status_code == status, response.text
        answer = contract.check(response, "/records/{ref}/compare", "post")
        return answer if status == 202 else answer["code"]

    done = records.commit(pg, [records.Item("atom", {"kind": "fact", "label": {"ru": "Без источника"}})],
                          agent="person:ann")
    ref = f"atm:{done.revisions[0].record_id}"
    assert client.post(f"{V1}/records/{ref}/compare").status_code == 403                   # a program does not ask
    person(client)
    assert ask(ref, 409) == "agent_missing"
    role = runner.Role("linker", "claude-code", "claude-opus-5-5", "settings", None)
    monkeypatch.setattr(runner, "configured", lambda *_, **__: {"linker": role, "reviewer": role})
    assert ask(ref, 409) == "nothing_to_compare"
    assert ask("atm:0193b7c2-5e1a-7d40-9f2e-000000000001", 404) == "not_found"
    item = "0193b7c2-5e1a-7d40-9f2e-000000000002"
    monkeypatch.setattr(verify, "ask", lambda conn, ref, *, agent: {"ref": ref, "item": item})
    assert client.compared == [] and ask(ref, 202) == {"ref": ref, "item": item} and client.compared == [item]
    runs.force_holder(pg, "other", until=datetime.now(timezone.utc) + timedelta(minutes=5))
    assert ask(ref, 409) == "maintenance_running" and client.compared == [item]


def test_one_press_looks_again_and_compares_what_can_be_compared(client, pg, monkeypatch):
    from datetime import datetime, timedelta, timezone

    from amemo import records
    from amemo.maintenance import runner, verify

    done = records.commit(pg, [records.Item("atom", {"kind": "fact", "label": {"ru": "Вес опоры"}})],
                          agent="person:ann")
    ref, item = f"atm:{done.revisions[0].record_id}", "0193b7c2-5e1a-7d40-9f2e-000000000002"
    person(client)

    def press():
        """«Перепроверить» at the record; the items whose comparing has begun by now."""
        response = client.post(f"{V1}/records/{ref}/marks", json={"kind": "again"}, headers=SAME)
        assert response.status_code == 201, response.text
        return client.compared
    assert press() == []                                                    # no agent that can work
    role = runner.Role("linker", "claude-code", "claude-opus-5-5", "settings", None)
    monkeypatch.setattr(runner, "configured", lambda *_, **__: {"linker": role, "reviewer": role})
    assert press() == []                                                    # nothing to compare with
    monkeypatch.setattr(verify, "ask", lambda conn, ref, *, agent: {"ref": ref, "item": item})
    assert press() == [item]
    runs.force_holder(pg, "other", until=datetime.now(timezone.utc) + timedelta(minutes=5))
    assert press() == [item]                                                # a pass runs: the item waits
    assert pg.execute("SELECT count(*) FROM note_mark WHERE kind = 'again'").fetchone() == (1,)


def test_default_pass_runs_runner_in_a_thread(serve, tmp_path, monkeypatch):
    from amemo.maintenance import runner
    from amemo.service import maintenance_http
    done = threading.Event()
    seen = {}

    def fake_run_once(conn, env, **kw):
        seen.update(kw)
        done.set()
        return {"result": "done"}
    monkeypatch.setattr(runner, "run_once", fake_run_once)
    c = serve({"PATH": str(tmp_path / "empty-bin")})
    maintenance_http.start_pass(c.app)
    assert done.wait(10) and seen["scheduled"] is False


def test_synthetic_mode_for_ui_tests(serve, tmp_path, monkeypatch, pg):
    monkeypatch.setenv("AMEMO_MAINTENANCE_SYNTHETIC", "waiting")
    c = serve({"PATH": str(tmp_path / "empty-bin")})
    s = c.get(f"{V1}/maintenance").json()
    assert s["publication"]["reason"] == "model_unattested" and s["pending"] == {"reviewer_unavailable": 3}
    person(c)
    assert c.put(f"{V1}/maintenance", json={"paused": True}, headers=SAME).json()["state"] == "paused"
    assert c.get(f"{V1}/maintenance").json()["paused"] is True
    assert c.put(f"{V1}/maintenance", json={"reviewer": "claude-code:claude-sonnet-5-5"},
                 headers=SAME).json()["executors"]["reviewer"]["model"] == "claude-sonnet-5-5"
    assert c.put(f"{V1}/maintenance", json={"paused": False}, headers=SAME).status_code == 200
    r = c.post(f"{V1}/maintenance/run", headers=SAME)
    assert r.status_code == 202 and r.json()["last_run"]["result"] == "done"
    assert runs.state(pg)["paused"] is False and runs.recent(pg) == []          # nothing real happened


def test_every_reason_code_has_an_english_label():
    from amemo.maintenance import runner
    codes = ["executor_missing", "spawn_failed", "timeout", "cancelled", "killed", "output_undecodable",
             "auth_required", "usage_limit", "model_unavailable", "client_error", "scan_incomplete",
             "linker_incomplete", "runner_error", "interrupted", "same_model", "model_unattested", "model_unpinned",
             "executor_unsupported", "reviewer_unavailable", "disabled", "paused", "text_only", "lease_held",
             "run_incomplete", "same_run", "agent_not_connected", "tools_missing", "runs_limit",
             "week_share", "week_full", "stopped", "links_weekly", "linker_off"]
    for code in codes:
        assert runner.reason_label(code) != code and runner.reason_label(code).isascii(), code
    assert runner.reason_label("exit_3") == "The agent client exited with code 3."


def test_enable_in_settings_needs_no_os_registration(client):
    person(client)
    s = client.put(f"{V1}/maintenance", json={"enabled": True}, headers=SAME).json()
    assert s["enabled"] and not s["schedule"]["installed"] and s["schedule"]["error"] is None
    client.put(f"{V1}/maintenance", json={"enabled": True}, headers=SAME)
    client.put(f"{V1}/maintenance", json={"paused": True}, headers=SAME)
    assert client.os_calls == []
    s = client.put(f"{V1}/maintenance", json={"enabled": False}, headers=SAME).json()
    assert s["schedule"]["installed"] is False


def test_cleanup_failure_is_shown_and_retry_works(client, pg):
    from amemo.maintenance import schedule

    def broken(argv, env):
        raise schedule.ScheduleError("schtasks: Access is denied.")
    from amemo.maintenance import activation
    import os
    schedule.apply(schedule.plan(os.environ, amemo=["amemo"], windows=False, vault=activation.vault_id(pg)),
                   os.environ, runner=lambda *_: None)
    client.app.state.schedule_runner = broken
    person(client)
    s = client.put(f"{V1}/maintenance", json={"enabled": True}, headers=SAME).json()
    assert s["enabled"] and s["schedule"]["installed"] and "Access is denied" in s["schedule"]["error"]
    assert "Access is denied" in client.get(f"{V1}/maintenance").json()["schedule"]["error"]
    client.app.state.schedule_runner = lambda argv, env: client.os_calls.append(argv)
    s = client.put(f"{V1}/maintenance", json={"enabled": True}, headers=SAME).json()
    assert not s["schedule"]["installed"] and s["schedule"]["error"] is None


def test_wording_permission_off_until_owner_enables_it(client):
    assert client.get(f"{V1}/maintenance").json()["allow_clarity"] is False
    assert client.put(f"{V1}/maintenance", json={"allow_clarity": True}).status_code == 403
    person(client)
    assert client.put(f"{V1}/maintenance", headers=SAME, json={"allow_clarity": True}).json()["allow_clarity"]
    assert client.put(f"{V1}/maintenance", headers=SAME, json={"allow_clarity": False}).json()["allow_clarity"] is False


def test_tidying_of_records_is_off_until_the_owner_turns_it_on(client, pg):
    import contract
    assert client.get(f"{V1}/maintenance").json()["tidies"] is False
    assert client.put(f"{V1}/maintenance", json={"tidies": True}).status_code == 403
    person(client)
    s = contract.check(client.put(f"{V1}/maintenance", headers=SAME, json={"tidies": True}), "/maintenance", "put")
    assert s["tidies"] is True and runs.state(pg)["tidies"] is True
    assert client.put(f"{V1}/maintenance", headers=SAME, json={"tidies": False}).status_code == 200
    assert pg.execute("SELECT 1 FROM need_mark m JOIN person p ON p.uid = m.person "
                      "WHERE m.key = 'tidy:old' AND m.seen_at IS NOT NULL AND p.agent = %s",
                      (client.app.state.settings.agent,)).fetchone()
