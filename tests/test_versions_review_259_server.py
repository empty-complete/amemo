"""The service half of the review of PR 259 on the team server and on a member's amemo, over the real routes:
an ordinary divergence opens as a proposal (decision 4), its preview takes choices and accept writes only the
previewed text (5), a branch line names its record, crystal and connection (9), the answers name the true cause
(11), and an own version of a deviation says that it became a note (13)."""
import uuid

import pytest

from sync_support import doc
from test_service_write import V1, batch, fact
from test_sync_server import record
from test_team_crystal_ui import PERSON, _cloud_record
from test_team_service import auth
from test_versions_server import push, version

pytest_plugins = ["test_team_service", "sync_support", "test_team_crystal_ui"]


def edit(client, world, role, record_id, base, label):
    body = {"proposals": [{"target": "atom", "record_id": record_id, "base_revision": base,
                           "payload": fact(label=label)}]}
    response = client.post(f"{V1}/submit", json=body, headers=auth(world, role))
    assert response.status_code == 200, response.text
    return response.json()["records"][0]


@pytest.fixture
def diverged(server_, world, kb):
    """A record (n=1); a member edits from 1 (n=2, current); the administrator edits from 1 too: an ordinary
    divergence, details.base_revision = 1 and no details.proposal."""
    client = server_()
    made = client.post(f"{V1}/submit", json=batch(fact(label="Исходный текст")), headers=auth(world, "admin")).json()
    record_id = made["records"][0]["record_id"]
    edit(client, world, "member", record_id, 1, "Правка участника")
    edit(client, world, "admin", record_id, 1, "Правка администратора")
    [item] = kb.execute("SELECT id, details FROM review_item WHERE record_id = %s AND reason = 'divergence' "
                        "AND state IN ('queued', 'claimed')", (record_id,)).fetchall()
    assert "proposal" not in item[1] and item[1]["base_revision"] == 1
    return {"client": client, "id": record_id, "item": str(item[0])}


def versions(client, record_id, headers, **params) -> dict:
    answer = client.get(f"{V1}/records/atm:{record_id}/versions", params=params, headers=headers)
    assert answer.status_code == 200, answer.text
    return answer.json()


def preview(client, record_id, item, headers, body=None):
    path = f"{V1}/records/atm:{record_id}/versions/proposals/{item}/preview"
    return client.post(path, json=body, headers=headers) if body is not None else client.post(path, headers=headers)


def answer(client, record_id, item, headers, body):
    return client.post(f"{V1}/records/atm:{record_id}/versions/proposals/{item}", json=body, headers=headers)


# --- decision 4: every waiting divergence opens as a proposal ---

def test_an_ordinary_divergence_opens_as_a_proposal_with_its_base(diverged, world):
    client, rid, item = diverged["client"], diverged["id"], diverged["item"]
    shown = versions(client, rid, auth(world, "member"))
    [waiting] = [n for n in shown["nodes"] if n["proposal"]]
    # the member's edit stands there since: the two texts are merged, not accepted one over the other
    assert waiting["proposal"] == item and waiting["can"] == ["merge", "branch"]
    got = preview(client, rid, item, auth(world, "member"))
    assert got.status_code == 200, got.text
    assert got.json()["base"] is not None and got.json()["base"]["n"] == 1
    # only a proposal can be withdrawn: the author of an ordinary divergence is not offered it
    admin = versions(client, rid, auth(world, "admin"))
    assert [n for n in admin["nodes"] if n["proposal"]][0]["can"] == ["merge", "branch"]


# --- decision 5: the preview takes choices; accept writes only the previewed text ---

def test_accept_writes_the_previewed_text_by_its_result_digest(diverged, world, kb):
    client, rid, item = diverged["client"], diverged["id"], diverged["item"]
    member = auth(world, "member")
    first = preview(client, rid, item, member).json()
    [place] = [p for p in first["places"] if p["field"] == "label"]
    assert first["result"]["open"] == len(first["places"])
    choices = [{"id": p["id"], "take": "other"} for p in first["places"]]
    chosen = preview(client, rid, item, member, {"choices": choices, "digest": first["digest"]})
    assert chosen.status_code == 200, chosen.text
    chosen = chosen.json()
    assert chosen["result"]["open"] == 0 and chosen["result"]["payload"]["label"]["ru"] == "Правка администратора"
    wrong = answer(client, rid, item, member, {"answer": "accept", "heads": chosen["heads"], "choices": choices,
                                               "digest": "sha256:" + "0" * 64})
    assert wrong.status_code == 409 and wrong.json()["code"] == "version_moved"
    done = answer(client, rid, item, member, {"answer": "accept", "heads": chosen["heads"], "choices": choices,
                                              "digest": chosen["result"]["digest"]})
    assert done.status_code == 200, done.text
    label = kb.execute("SELECT payload->'label'->>'ru' FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
    assert label == "Правка администратора"


# --- decision 11: the answers name the true cause ---

def test_an_answered_suggestion_says_review_closed_and_open_places_say_choice_missing(diverged, world):
    client, rid, item = diverged["client"], diverged["id"], diverged["item"]
    member = auth(world, "member")
    first = preview(client, rid, item, member).json()
    assert first["result"]["open"] > 0
    missing = answer(client, rid, item, member, {"answer": "accept", "heads": first["heads"],
                                                 "digest": first["result"]["digest"]})
    assert missing.status_code == 400 and missing.json()["code"] == "choice_missing"
    kept = answer(client, rid, item, member, {"answer": "branch"})
    assert kept.status_code == 200, kept.text
    again = answer(client, rid, item, auth(world, "admin"), {"answer": "branch"})
    assert again.status_code == 409 and again.json()["code"] == "review_closed"


# --- decision 9: a branch line names its record, crystal and connection; decision 2 on the server ---

def test_a_branch_line_names_its_record_crystal_and_connection(server_, world, kb):
    client = server_()
    first = record("Исходный текст")
    assert push(client, world, kb, first, role="admin")["state"] == "accepted"
    rid, rev = uuid.UUID(first["id"]), uuid.UUID(first["revision"])
    push(client, world, kb, version(kb, rid, rev, "Версия Бориса"))
    shown = versions(client, rid, auth(world, "admin"))
    main = shown["versions"][0]
    [branch] = [line for line in shown["versions"] if line["kind"] == "branch"]
    assert branch["ref"] == main["ref"] == f"atm:{rid}"
    assert branch["crystal"] == main["crystal"] and branch["connection"] == "server"
    assert all("folded" not in n for n in shown["nodes"]) and shown["wanted"] is None
    wanted = versions(client, rid, auth(world, "admin"), revision="1")["wanted"]
    assert wanted["found"] is True and wanted["id"] == str(next(n["id"] for n in shown["nodes"] if n["n"] == 1))


# --- decision 13: an own version of a deviation says that it became a note ---

def test_an_own_version_of_a_deviation_says_its_kind_changed(local, two):
    a = two["a"]
    target = a.write(doc("Регламент обхода"))["records"][0]["ref"]
    origin = _cloud_record(a, {"kind": "deviation", "label": {"ru": "Обход раз в неделю"},
                               "body": {"ru": "Раз в день не успевали."}, "description": {"ru": "Раз в неделю."},
                               "about": [target]}, agent="person:alex")
    made = local.post(f"{V1}/records/{origin}/versions/own", json={}, headers=PERSON)
    assert made.status_code == 200, made.text
    assert made.json()["created"] is True and made.json()["kind_changed"] == "note"
    # the cloud text is a member's draft: the own version waits for review (it was 400, person_status 'draft')
    assert made.json()["status"] == "needs_review"
    # and waiting for review means an item in the queue, where the person can check it (as the personal copy)
    assert a.conn.execute("SELECT reason FROM review_item WHERE record_id = %s AND state = 'queued'",
                          (made.json()["ref"][4:],)).fetchone()[0] == "audit"


# --- second reading, svc2-3: «Вернуть» on the server's own page, for a person who decides there ---

def test_an_older_accepted_revision_offers_restore_on_the_server_to_a_member_not_a_reader(server_, world, kb):
    client = server_()
    made = client.post(f"{V1}/submit", json=batch(fact(label="Исходный текст")), headers=auth(world, "admin")).json()
    record_id = made["records"][0]["record_id"]
    edit(client, world, "member", record_id, 1, "Правка участника")
    for role, can in (("member", ["restore"]), ("admin", ["restore"]), ("reader", [])):
        shown = versions(client, record_id, auth(world, role))
        [first] = [n for n in shown["nodes"] if n["n"] == 1]
        [current] = [n for n in shown["nodes"] if n["n"] == 2]
        assert first["can"] == can, (role, first["can"])
        assert "restore" not in current["can"]


# --- second reading, svc2-5: a place written by hand with a <private> part is previewed as it will be written ---

def test_a_place_written_with_a_private_part_is_previewed_cut_and_accepted(diverged, world, kb):
    client, rid, item = diverged["client"], diverged["id"], diverged["item"]
    member = auth(world, "member")
    first = preview(client, rid, item, member).json()
    choices = [{"id": p["id"], "take": "text", "text": "Своя подпись <private>тайна</private>"}
               if p["field"] == "label" else {"id": p["id"], "take": "other"} for p in first["places"]]
    assert any(c["take"] == "text" for c in choices)
    chosen = preview(client, rid, item, member, {"choices": choices, "digest": first["digest"]})
    assert chosen.status_code == 200, chosen.text
    shown = chosen.json()["result"]["payload"]["label"]["ru"]
    assert "тайна" not in shown and "Своя подпись" in shown
    done = answer(client, rid, item, member, {"answer": "accept", "heads": chosen.json()["heads"],
                                              "choices": choices, "digest": chosen.json()["result"]["digest"]})
    assert done.status_code == 200, done.text
    label = kb.execute("SELECT payload->'label'->>'ru' FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
    assert label == shown
