"""GET /api/v1/graph/roles and /graph/roles/bridge: compact roles on one snapshot, scope before counting, witnesses
of one selected bridge on demand, the full map /graph unchanged."""
import pytest

import contract
from amemo import db, records
from amemo.records import Item

V1 = "/api/v1"
OWNER, AI = "person:ann", "model:ai"         # the person of the test service (USER=ann)


def atom(key, about=()):
    return Item("atom", {"kind": "fact", "key": key, "label": {"ru": f"Мысль {key}"}, "summary_plain": {"ru": key},
                         "about": list(about)})


@pytest.fixture
def nine(pg):
    db.prepare(pg)
    topic = records.commit(pg, [Item("atom", {"kind": "project", "key": "topic",
                                              "label": {"ru": "Тема"}})], agent=OWNER).revisions[0].record_id

    def write(key, agent):
        return f"atm:{records.commit(pg, [atom(key, [f'ent:{topic}'])], agent=agent).revisions[0].record_id}"

    refs = {"X": write("X", AI)} | {k: write(k, OWNER) for k in "ABCDEFLO"}
    pairs = ["AB", "BC", "CA", "DE", "EF", "FD", "CX", "XD", "AL"]
    records.commit(pg, [], [{"rel": "refines", "src": refs[p[0]], "dst": refs[p[1]]} for p in pairs]
                   + [{"rel": "see_also", "src": refs["C"], "dst": refs["O"]}], agent=OWNER)
    return refs


def test_roles_over_http(serve, nine):
    client = serve()
    body = contract.check(client.get(f"{V1}/graph/roles"), "/graph/roles")
    # the project topic is an atom too (a node without semantic pairs: about is a mention)
    assert body["scope"] == "all" and body["totals"]["atoms"] == 10 and body["totals"]["pairs"] == 9
    assert body["totals"]["two_core_atoms"] == 7 and body["totals"]["tight_core_atoms"] == 0
    nodes = {n["ref"]: n for n in body["nodes"]}
    assert nodes[nine["X"]]["label"] == "Мысль X" and nodes[nine["O"]]["stage"] == "seed"
    assert body["bridges"] == [{"ref": nine["X"], "parts_after_removal": 2, "cyclic_groups": 2,
                                "criterion": body["bridges"][0]["criterion"]}]
    assert body == contract.check(client.get(f"{V1}/graph/roles"), "/graph/roles")        # the same snapshot


def test_bridge_detail_over_http_with_labels(serve, nine):
    client = serve()
    summary = client.get(f"{V1}/graph/roles").json()
    params = {"ref": nine["X"], "snapshot": summary["snapshot"]}
    body = contract.check(client.get(f"{V1}/graph/roles/bridge", params=params), "/graph/roles/bridge")
    assert body["ref"] == nine["X"] and body["snapshot"] == summary["snapshot"] and body["scope"] == "all"
    assert [g["path"] for g in body["groups"]] == [[nine["X"], nine["C"]], [nine["X"], nine["D"]]]
    assert body["labels"][nine["C"]] == "Мысль C" and set(body["labels"]) >= {r for g in body["groups"]
                                                                             for r in g["atoms"]}


def test_bridge_detail_not_found_and_stale_snapshot(serve, nine, pg):
    client = serve()
    summary = client.get(f"{V1}/graph/roles").json()
    missing = client.get(f"{V1}/graph/roles/bridge", params={"ref": nine["C"], "snapshot": summary["snapshot"]})
    assert missing.status_code == 404 and contract.check(missing, "/graph/roles/bridge")["code"] == "not_found"
    hidden = client.get(f"{V1}/graph/roles/bridge", params={"ref": nine["X"], "scope": "mine"})
    assert hidden.status_code == 404
    records.commit(pg, [], [{"rel": "answers", "src": nine["B"], "dst": nine["E"]}], agent=OWNER)
    stale = client.get(f"{V1}/graph/roles/bridge", params={"ref": nine["X"], "snapshot": summary["snapshot"]})
    assert stale.status_code == 409 and contract.check(stale, "/graph/roles/bridge")["code"] == "snapshot_stale"


def test_mine_scope_over_http_hides_x(serve, nine):
    client = serve()
    response = client.get(f"{V1}/graph/roles", params={"scope": "mine"})
    body = contract.check(response, "/graph/roles")
    assert body["totals"]["atoms"] == 9 and body["totals"]["pairs"] == 7 and body["bridges"] == []   # with topic
    assert nine["X"] not in response.text


@pytest.mark.parametrize("path, params", [("/graph/roles", {"scope": "theirs"}),
                                          ("/graph/roles/bridge", {"ref": "atm:x", "scope": "theirs"}),
                                          ("/graph/roles/bridge", {})])
def test_bad_parameters_are_400(serve, nine, path, params):
    response = serve().get(f"{V1}{path}", params=params)
    assert response.status_code == 400 and response.json()["code"] == "bad_request"


def test_full_map_keeps_every_node_and_edge_kind(serve, nine):
    """Roles do not narrow the map: the full overview still holds the isolate O, the object and about/see_also."""
    graph = contract.check(serve().get(f"{V1}/graph", params={"limit": "all"}), "/graph")
    refs = {n["ref"] for n in graph["nodes"]}
    topic = next(n["ref"] for n in graph["nodes"] if n["kind_or_class"] == "project")
    assert set(nine.values()) <= refs and topic not in nine.values()
    assert next(n for n in graph["nodes"] if n["ref"] == topic)["family"] == "object"
    assert {"about", "see_also", "refines"} <= {e["rel"] for e in graph["edges"]}
