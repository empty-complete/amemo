"""Маршруты синхронизации сервера команды (план 2026-12-14-amemo-crystal-sync, задачи 4 и 6): состояние, порции,
push с id участника, повтор, отказы и роли."""
import hashlib
import uuid

import pytest

from amemo.ids import uuid7
from amemo.ontology import registry
from test_service_write import V1
from test_team_service import auth

pytest_plugins = ["test_team_service"]          # фикстуры world, server_ (и kb, start — через test_service_write)


def body(kb, *units) -> dict:
    crystal = kb.execute("SELECT value #>> '{}' FROM meta WHERE key = 'base_id'").fetchone()[0]
    schema = registry.state(kb, crystal)          # a client sends the pin of the schema its records were checked with
    return {"format": "amem.sync/1", "base": crystal, "crystal": crystal, "units": list(units),
            "ontology": {key: schema[key] for key in ("digest", "generation")}}


def record(label: str, **payload) -> dict:
    return {"id": str(uuid7()), "revision": str(uuid7()), "n": 1,
            "payload": {"kind": "document", "label": {"ru": label}, **payload}}


def unit(*records, links=(), **extra) -> dict:
    return {"id": str(uuid7()), "reason": "без сети", "records": list(records), "links": list(links), **extra}


def push(client, world, kb, *units, role="member"):
    return client.post(f"{V1}/sync/push", json=body(kb, *units), headers=auth(world, role))


def test_reader_reads_state_and_changes_and_nobody_without_a_token(server_, world, kb):
    client = server_()
    state = client.get(f"{V1}/sync/state", headers=auth(world, "reader"))
    assert state.status_code == 200 and state.json()["format"] == "amem.sync/1"
    assert state.json()["role"] == "reader"
    changes = client.get(f"{V1}/sync/changes", headers=auth(world, "reader")).json()
    assert changes["after"] == 0 and isinstance(changes["documents"], list)
    assert client.get(f"{V1}/sync/changes").status_code == 401
    assert client.get(f"{V1}/sync/changes", headers={"Authorization": "Bearer nope"}).status_code == 401


def test_sync_routes_are_404_outside_team_mode(start):
    client = start(person=True)
    assert client.get(f"{V1}/sync/state").status_code == 404


def test_a_member_pushes_new_records_and_a_link_with_their_ids(server_, world, kb):
    client = server_()
    a, b = record("Узел А"), record("Узел Б")
    link = {"id": str(uuid7()), "rel": "see_also", "src": f"atm:{a['id']}", "dst": f"atm:{b['id']}"}
    u = unit(a, b, links=[link])
    answer = push(client, world, kb, u)
    assert answer.status_code == 200, answer.text
    got = answer.json()["units"][0]
    assert got["state"] == "accepted" and got["replayed"] is False, got
    for r in (a, b):
        row = kb.execute("SELECT r.atom_id, r.n, r.changeset_id FROM atom_revision r WHERE r.id = %s",
                         (r["revision"],)).fetchone()
        assert row == (uuid.UUID(r["id"]), 1, uuid.UUID(u["id"]))
    person = kb.execute("SELECT person FROM changeset WHERE id = %s", (u["id"],)).fetchone()[0]
    assert str(person) == world["member"]["uid"]
    assert kb.execute("SELECT src_atom, dst_atom FROM link WHERE id = %s", (link["id"],)).fetchone() == \
        (uuid.UUID(a["id"]), uuid.UUID(b["id"]))
    changes = client.get(f"{V1}/sync/changes", headers=auth(world, "reader")).json()
    assert {a["id"], b["id"]} <= {d["id"] for d in changes["documents"] if d["type"] == "record"}


def test_the_same_push_twice_creates_nothing_new(server_, world, kb):
    client = server_()
    u = unit(record("Один раз"))
    first = push(client, world, kb, u).json()["units"][0]

    def counts():
        return kb.execute("SELECT (SELECT count(*) FROM changeset), (SELECT count(*) FROM atom_revision), "
                          "(SELECT count(*) FROM sync_log)").fetchone()

    before = counts()
    second = push(client, world, kb, u).json()["units"][0]
    assert counts() == before
    assert second["replayed"] is True and second["state"] == first["state"] == "accepted"
    assert second["records"] == first["records"]


def test_a_rejected_unit_is_answered_the_same_on_repeat(server_, world, kb):
    client = server_()
    u = unit(record("Без вида", kind="no_such_kind_code"))
    first = push(client, world, kb, u).json()["units"][0]
    assert first["state"] == "rejected" and first["report"]["issues"]
    second = push(client, world, kb, u).json()["units"][0]
    assert second["state"] == "rejected" and second["replayed"] is True


def test_a_push_cannot_carry_a_status_person_or_another_crystal(server_, world, kb):
    client = server_()
    bad = record("Со статусом")
    bad["status"] = "verified"
    assert push(client, world, kb, unit(bad)).status_code == 400
    assert push(client, world, kb, unit(record("Ч"), person=world["admin"]["uid"])).status_code == 400
    other = body(kb, unit(record("Чужой кристалл")))
    other["crystal"] = str(uuid7())
    assert client.post(f"{V1}/sync/push", json=other, headers=auth(world, "member")).status_code == 400


def test_a_reader_cannot_push(server_, world, kb):
    assert push(server_(), world, kb, unit(record("Читатель")), role="reader").status_code == 403


def test_a_link_outside_the_team_crystal_is_refused(server_, world, kb):
    client = server_()
    a = record("Ссылается наружу")
    link = {"id": str(uuid7()), "rel": "see_also", "src": f"atm:{a['id']}", "dst": f"atm:{uuid7()}"}
    got = push(client, world, kb, unit(a, links=[link])).json()["units"][0]
    assert got["state"] == "rejected"
    assert got["report"]["issues"][0]["code"] == "cross_crystal"
    assert kb.execute("SELECT 1 FROM atom WHERE id = %s", (a["id"],)).fetchone() is None


def test_a_taken_revision_id_is_never_overwritten(server_, world, kb):
    client = server_()
    first = record("Первая")
    push(client, world, kb, unit(first))
    clash = record("Вторая")
    clash["revision"] = first["revision"]
    got = push(client, world, kb, unit(clash)).json()["units"][0]
    assert got["state"] == "rejected"
    label = kb.execute("SELECT payload->'label'->>'ru' FROM atom_revision WHERE id = %s",
                       (first["revision"],)).fetchone()[0]
    assert label == "Первая"


def test_a_source_without_its_object_is_refused(server_, world, kb):
    client = server_()
    a = record("С файлом", sources=[{"object": f"obj:{uuid7()}", "object_version": 1,
                                     "digest": "sha256:" + "ab" * 32, "quote": "цитата"}])
    got = push(client, world, kb, unit(a)).json()["units"][0]
    assert got["state"] == "rejected"
    assert got["report"]["issues"][0]["code"] == "object_missing"


def test_an_upload_is_checked_against_its_digest(server_, world):
    client = server_()
    data = "содержимое файла".encode()
    digest = "sha256:" + hashlib.sha256(data).hexdigest()
    octet = {"Content-Type": "application/octet-stream"}
    ok = client.put(f"{V1}/sync/objects/{digest}", content=data, headers=auth(world, "member", **octet))
    assert ok.status_code == 200, ok.text
    wrong = client.put(f"{V1}/sync/objects/{'sha256:' + '00' * 32}", content=data,
                       headers=auth(world, "member", **octet))
    assert wrong.status_code == 400
    assert client.put(f"{V1}/sync/objects/{digest}", content=data,
                      headers=auth(world, "reader", **octet)).status_code == 403
    assert client.put(f"{V1}/sync/objects/{digest}", content=data, headers=auth(world, "member")).status_code == 415


@pytest.mark.parametrize("after", ["-1", "x"])
def test_bad_positions_are_400(server_, world, after):
    response = server_().get(f"{V1}/sync/changes", params={"after": after}, headers=auth(world, "reader"))
    assert response.status_code == 400


def test_an_unknown_position_is_cursor_unknown(server_, world):
    response = server_().get(f"{V1}/sync/changes", params={"after": 999999, "mark": str(uuid.uuid4())},
                             headers=auth(world, "reader"))
    assert response.status_code == 409 and response.json()["code"] == "cursor_unknown"
