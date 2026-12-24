"""The versions graph on the team server (review 2026-12-24, view-7): the record there has no own version; its
proposals are lines of one person and device each, a waiting one carries its review item and offers accept and
branch to a member, withdraw to its author, nothing to a reader; no dot offers «take»."""
import uuid

import pytest

from amemo import team
from test_service_write import V1
from test_sync_server import record
from test_team_service import auth
from test_versions_server import open_proposals, push, push_token, version

pytest_plugins = ["test_team_service"]


@pytest.fixture
def proposed(server_, world, kb):
    client = server_()
    first = record("Исходный текст")
    assert push(client, world, kb, first, role="admin")["state"] == "accepted"
    rid, rev = uuid.UUID(first["id"]), uuid.UUID(first["revision"])
    push(client, world, kb, version(kb, rid, rev, "Версия Бориса"))
    return {"client": client, "id": rid, "revision": rev}


def graph(client, rid, headers) -> dict:
    answer = client.get(f"{V1}/records/atm:{rid}/versions", headers=headers)
    assert answer.status_code == 200, answer.text
    return answer.json()


@pytest.mark.parametrize("role,can", [("admin", ["accept", "branch"]), ("member", ["withdraw"]), ("reader", [])])
def test_the_server_graph_shows_a_proposal_as_a_branch_of_its_author(proposed, world, kb, role, can):
    shown = graph(proposed["client"], proposed["id"], auth(world, role))
    first = shown["versions"][0]
    assert first["kind"] == "cloud" and first["connection"] == "server"
    [branch] = [line for line in shown["versions"] if line["kind"] == "branch"]
    assert branch["who"] is not None and branch["other_device"] is False
    [item] = open_proposals(kb, proposed["id"])
    [waiting] = [n for n in shown["nodes"] if n["proposal"]]
    assert waiting["proposal"] == str(item["id"]) and waiting["line"] == branch["id"] and waiting["can"] == can
    assert all(n["can"] == [] for n in shown["nodes"] if not n["proposal"])         # no «take» on the server


def test_two_devices_of_one_person_are_two_lines_and_one_is_the_other_device(proposed, world, kb):
    laptop = team.join(kb, team.invite(kb, member=world["member"]["uid"])["code"], device="laptop")
    push_token(proposed["client"], kb, laptop["token"],
               version(kb, proposed["id"], proposed["revision"], "С ноутбука"))
    shown = graph(proposed["client"], proposed["id"], auth(world, "member"))
    branches = [line for line in shown["versions"] if line["kind"] == "branch"]
    assert len(branches) == 2
    assert sorted(line["other_device"] for line in branches) == [False, True]
