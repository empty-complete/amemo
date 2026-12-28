"""The routes of the autobackup (amemo/service/http_autobackup.py): the contract, the refusals and the rights. A run
itself is in tests/test_autobackup.py; here its near half is false (Source)."""
import time
from datetime import datetime, timezone

import contract
from amemo.autobackup import failure
from amemo.service import access
from test_autobackup import Source
from test_service_write import V1, problem

pytest_plugins = ["test_service_write"]
AUTO = "/autobackup"
RUN = AUTO + "/run"


def test_the_person_turns_the_backup_on_and_makes_a_copy(start, tmp_path):
    person, folder = start(person=True), tmp_path / "Бэкапы amemo"
    folder.mkdir()
    person.app.state.autobackup.dump = Source(tmp_path / "near")

    def put(**body):
        return person.put(V1 + AUTO, json=body)

    def ended() -> dict:
        for _ in range(200):
            view = contract.check(person.get(V1 + AUTO), AUTO, "get")
            if view["state"] != "running":
                return view
            time.sleep(0.05)
        raise AssertionError(view)

    got = person.get(V1 + AUTO)
    assert got.headers["cache-control"] == "no-store"
    assert contract.check(got, AUTO, "get") == {"on": False, "folder": None, "every": "day", "keep": 10, "last": None,
                                                "state": "idle", "reason": None, "name": None}
    problem(put(on=True), 409, "folder_needed", AUTO, "put")
    problem(person.post(V1 + RUN), 409, "folder_needed", RUN, "post")
    problem(put(on=True, folder=str(folder / "нет")), 409, "no_folder", AUTO, "put")
    for body in ({}, {"on": 1}, {"folder": None}, {"every": "year"}, {"keep": 4}, {"keep": True}, {"when": "now"}):
        problem(put(**body), 422, "invalid_request", AUTO, "put")
    assert contract.check(put(on=True, folder=str(folder), keep=5), AUTO, "put")["on"]
    first = ended()
    assert (first["state"], first["keep"], first["reason"]) == ("idle", 5, None) and first["last"]
    contract.check(put(on=False), AUTO, "put")
    pressed = person.post(V1 + RUN)
    assert pressed.status_code == 202 and contract.check(pressed, RUN, "post")["folder"] == str(folder)
    ended()
    assert len(list(folder.glob("amemo-*/*.json"))) == 2


def test_a_copy_that_failed_is_a_question_that_cannot_be_put_off(start):
    person, now = start(person=True), datetime.now(timezone.utc)
    state = person.app.state.autobackup.state

    def rows() -> list[dict]:
        return contract.check(person.get(V1 + "/needs"), "/needs", "get")["items"]

    state.change(lambda d: d.update(on=True, folder="/b", path="/b",
                                    fail=failure(d, "full", None, now, pressed=False)))
    [row] = rows()
    assert (row["kind"], row["values"]) == ("backup", {"reason": "full", "name": None, "last": None})
    assert person.post(f"{V1}/needs/{row['key']}/later").status_code == 400
    state.change(lambda d: d.update(fail=None, last={"at": now.isoformat(), "name": "x", "size": 1}))
    assert rows() == []


def test_a_state_that_is_held_is_an_error_and_not_an_answer(start, monkeypatch):
    def held():
        raise PermissionError(13, "held")

    person = start(person=True)
    monkeypatch.setattr(person.app.state.autobackup.state, "read", held)
    problem(person.get(V1 + AUTO), 503, "state_unavailable", AUTO)


def test_a_program_and_a_team_server_have_no_backup(start):
    program = start()
    problem(program.get(V1 + AUTO), 403, "person_required", AUTO)
    problem(program.put(V1 + AUTO, json={"on": True}), 403, "person_required", AUTO, "put")
    problem(program.post(V1 + RUN), 403, "person_required", RUN, "post")
    for op in (("GET", V1 + AUTO), ("PUT", V1 + AUTO), ("POST", V1 + RUN)):
        assert access.HTTP[op].role == access.OFF
