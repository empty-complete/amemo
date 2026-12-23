"""Accepting a proposed version on the team server: the review of 2026-12-23, chapter «server» (server-1 to
server-16). Each confirmed scenario of the review is a test here, named after what the person must be able to rely on:
accepting merges with everything since the fork of the branch, only the texts that were shown, written text is checked
and cleaned like any edit, undo gives back exactly the main version, nothing is lost or replaced silently."""
import json
import uuid

import pytest

from amemo import api, records, review, sync, team
from amemo.catalyst import credits
from amemo.ids import uuid7
from amemo.service import problems
from sync_support import doc
from test_service_write import V1
from test_sync_server import body, record, unit
from test_team_service import auth
from test_versions_server import (LINES, MODEL, accept, current, lines_doc, next_n, open_proposals, push, push_token,
                                  refusal, shown, texts, version)

pytest_plugins = ["test_team_service", "sync_support"]

BORIS = LINES.replace("Первая строка", "Первая строка Бориса")


def main_body(kb, rid) -> str:
    return kb.execute("SELECT payload->'body'->>'ru' FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]


def lines_version(kb, rid, parent, text: str, **extra) -> dict:
    """A proposed version of the lines record from the server's revision parent."""
    return {**version(kb, rid, parent, ""), "payload": {**lines_doc(text), **extra}}


def main_edit(client, world, kb, rid, text: str, role="admin", **extra) -> dict:
    """An edit of the main version from the current revision (an ordinary push with base)."""
    n = kb.execute("SELECT n FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
    got = push(client, world, kb, {"id": str(rid), "revision": str(uuid7()), "n": next_n(kb, rid),
                                   "payload": {**lines_doc(text), **extra}, "base": n}, role=role)
    assert got["state"] == "accepted", got
    return got


def gleb(kb) -> dict:
    return team.join(kb, team.invite(kb, role="member")["code"], name="Gleb")


def writer(kb, revision_id) -> str:
    return credits.revisions(kb, [revision_id])[str(revision_id)]["writer"]


def agent_of(kb, revision_id) -> str:
    return kb.execute("SELECT c.agent FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
                      "WHERE r.id = %s", (revision_id,)).fetchone()[0]


def item_state(kb, item_id) -> str:
    return kb.execute("SELECT state FROM review_item WHERE id = %s", (item_id,)).fetchone()[0]


@pytest.fixture
def lines(server_, world, kb):
    """A record of three lines (n = 1), written by the administrator."""
    client = server_()
    first = {**record("Журнал"), "payload": lines_doc(LINES)}
    push(client, world, kb, first, role="admin")
    return {"client": client, "id": uuid.UUID(first["id"]), "base": first["revision"]}


@pytest.fixture
def conflict(lines, world, kb):
    """Anna changed the first line of the main version; Boris proposes another first line from revision 1."""
    client, rid = lines["client"], lines["id"]
    main_edit(client, world, kb, rid, LINES.replace("Первая строка", "Первая строка Анны"))
    push(client, world, kb, lines_version(kb, rid, lines["base"], BORIS))
    [item] = open_proposals(kb, rid)
    asked = accept(client, world, kb, item, status=409)
    assert asked["code"] == "merge_places"
    return {**lines, "item": item, "asked": asked, "place": asked["places"][0]["path"], "digest": asked["digest"]}


# --- server-1: a continued branch is merged with everything since its fork ---

@pytest.mark.parametrize("boris_state", ["declined", "waiting"])
def test_accepting_a_continued_branch_keeps_the_earlier_steps_of_the_branch(lines, world, kb, boris_state):
    client, rid = lines["client"], lines["id"]
    push(client, world, kb, lines_version(kb, rid, lines["base"], BORIS))
    [boris] = open_proposals(kb, rid)
    if boris_state == "declined":            # «Оставить веткой»
        answer = client.post(f"{V1}/review/items/{boris['id']}/resolve", json={"outcome": "refuted"},
                             headers=auth(world, "admin"))
        assert answer.status_code == 200, answer.text
    g = gleb(kb)
    push_token(client, kb, g["token"],
               lines_version(kb, rid, boris["revision"], BORIS.replace("Вторая строка", "Вторая строка Глеба")))
    [cont] = [p for p in open_proposals(kb, rid) if p["person"] == g["member"]["uid"]]
    accept(client, world, kb, cont)
    assert main_body(kb, rid) == "Первая строка Бориса\nВторая строка Глеба\nТретья строка"


def test_a_second_version_of_the_same_device_keeps_the_first_one(lines, world, kb):
    client, rid = lines["client"], lines["id"]
    push(client, world, kb, lines_version(kb, rid, lines["base"], BORIS))
    [first] = open_proposals(kb, rid)
    push(client, world, kb, lines_version(kb, rid, first["revision"], BORIS.replace("Третья строка", "Третья Бориса")))
    [second] = open_proposals(kb, rid)
    accept(client, world, kb, second)
    assert main_body(kb, rid) == "Первая строка Бориса\nВторая строка\nТретья Бориса"


def test_continuing_a_branch_without_a_change_still_brings_the_branch(lines, world, kb):
    client, rid = lines["client"], lines["id"]
    push(client, world, kb, lines_version(kb, rid, lines["base"], BORIS))
    [boris] = open_proposals(kb, rid)
    g = gleb(kb)
    push_token(client, kb, g["token"], lines_version(kb, rid, boris["revision"], BORIS))
    [cont] = [p for p in open_proposals(kb, rid) if p["person"] == g["member"]["uid"]]
    accept(client, world, kb, cont)
    assert main_body(kb, rid) == BORIS


# --- server-2: choices and «take whole» apply only to the texts that were shown ---

def test_the_places_answer_names_the_texts_that_were_shown(conflict, kb):
    asked, item = conflict["asked"], conflict["item"]
    assert asked["main"] == shown(kb, item)["main"] and asked["proposal"] == str(item["revision"])


@pytest.mark.parametrize("how", [{"choices": "cloud"}, {"whole": True}])
def test_a_choice_made_on_an_older_main_version_writes_nothing(conflict, world, kb, how):
    client, rid, item, asked = conflict["client"], conflict["id"], conflict["item"], conflict["asked"]
    # Anna saves again in the same line before the member's second click
    main_edit(client, world, kb, rid, LINES.replace("Первая строка", "Первая строка Анны и длинный новый текст"))
    before = (current(kb, rid), texts(kb, rid))
    extra = {"choices": {conflict["place"]: "cloud"}} if "choices" in how else {"whole": True}
    answer = client.post(f"{V1}/review/items/{item['id']}/resolve",
                         json={"outcome": "confirmed", "shown": {"main": asked["main"], "proposal": asked["proposal"],
                                                                 "digest": asked["digest"]},
                               **extra}, headers=auth(world, "member"))
    assert answer.status_code == 409, answer.text
    moved = answer.json()
    assert moved["code"] == "version_moved" and moved["main"] != asked["main"]
    assert moved["places"][0]["own"].startswith("Первая строка Анны и длинный новый текст")
    assert (current(kb, rid), texts(kb, rid)) == before
    assert item_state(kb, item["id"]) == "queued"
    accept(conflict["client"], world, kb, item, digest=moved["digest"], choices={moved["places"][0]["path"]: "own"})
    assert main_body(kb, rid).startswith("Первая строка Анны и длинный новый текст")


@pytest.mark.parametrize("extra", [{"choices": {"body.ru@0-1": "cloud"}}, {"whole": True}])
def test_choices_and_whole_without_the_shown_texts_are_refused(conflict, world, kb, extra):
    before = texts(kb, conflict["id"])
    answer = conflict["client"].post(f"{V1}/review/items/{conflict['item']['id']}/resolve",
                                     json={"outcome": "confirmed", **extra}, headers=auth(world, "member"))
    assert answer.status_code == 400, answer.text
    assert texts(kb, conflict["id"]) == before


def test_an_older_client_accept_merges_only_against_the_main_version_it_was_asked_with(lines, world, kb):
    client, rid = lines["client"], lines["id"]
    push(client, world, kb, lines_version(kb, rid, lines["base"], BORIS))
    [item] = open_proposals(kb, rid)
    main_edit(client, world, kb, rid, LINES.replace("Третья строка", "Третья строка Анны"))
    before = texts(kb, rid)
    plain = client.post(f"{V1}/review/items/{item['id']}/resolve", json={"outcome": "confirmed"},
                        headers=auth(world, "member"))
    assert plain.status_code == 409 and plain.json()["code"] == "version_moved", plain.text
    assert texts(kb, rid) == before
    # the same request when nothing moved merges (the outgoing test of an older client covers the whole path); the
    # new version of the same device replaces the older one in the queue
    push(client, world, kb, lines_version(kb, rid, shown(kb, item)["main"],
                                          LINES.replace("Вторая строка", "Вторая Б").replace("Третья строка",
                                                                                              "Третья строка Анны")))
    [fresh] = open_proposals(kb, rid)
    ok = client.post(f"{V1}/review/items/{fresh['id']}/resolve", json={"outcome": "confirmed"},
                     headers=auth(world, "member"))
    assert ok.status_code == 200, ok.text
    assert "Вторая Б" in main_body(kb, rid) and "Третья строка Анны" in main_body(kb, rid)


# --- server-3: undoing an accept gives back the main text from before it ---

def test_undoing_an_accept_restores_the_main_version_and_the_proposal_waits_again(lines, world, kb):
    client, rid = lines["client"], lines["id"]
    anna = main_edit(client, world, kb, rid, LINES.replace("Вторая строка", "Вторая строка Анны"))
    push(client, world, kb, lines_version(kb, rid, lines["base"], BORIS))
    [item] = open_proposals(kb, rid)
    anna_body = kb.execute("SELECT payload FROM atom_revision WHERE id = %s",
                           (anna["records"][0]["revision"],)).fetchone()[0]
    accept(client, world, kb, item)
    assert main_body(kb, rid) == "Первая строка Бориса\nВторая строка Анны\nТретья строка"
    merged_cs = kb.execute("SELECT r.changeset_id FROM atom_current r WHERE r.atom_id = %s", (rid,)).fetchone()[0]
    undo = client.post(f"{V1}/changesets/{merged_cs}/revert", json={}, headers=auth(world, "member"))
    assert undo.status_code == 200, undo.text
    assert undo.json()["reopened"] == [f"atm:{rid}"]
    now = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
    assert now == anna_body                                       # exactly r2, not the raw proposal
    [again] = open_proposals(kb, rid)
    assert texts(kb, rid)[kb.execute("SELECT n FROM atom_revision WHERE id = %s",
                                     (again["revision"],)).fetchone()[0]][1] == "pending"
    assert kb.execute("SELECT payload->'body'->>'ru' FROM atom_revision WHERE id = %s",
                      (again["revision"],)).fetchone()[0] == BORIS
    accept(client, world, kb, again)                              # and it can be accepted once more
    assert main_body(kb, rid) == "Первая строка Бориса\nВторая строка Анны\nТретья строка"


# --- server-4: text written in a place loses its private part, like any edit ---

def test_text_written_in_a_place_loses_its_private_part(conflict, world, kb):
    got = accept(conflict["client"], world, kb, conflict["item"], digest=conflict["digest"],
                 choices={conflict["place"]: {"write": "Новая строка <private>пароль 123</private>"}})
    assert "пароль" not in json.dumps(kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s",
                                                 (conflict["id"],)).fetchone()[0], ensure_ascii=False)
    assert main_body(kb, conflict["id"]).startswith("Новая строка")
    assert [w["code"] for w in got["warnings"]] == ["private_removed"]


def test_the_server_itself_cuts_a_private_part_sent_by_another_client(conflict, world, kb):
    item = conflict["item"]
    review.resolve(kb, item["id"], "confirmed", agent=world["member"]["agent"],
                   shown={**shown(kb, item), "digest": conflict["digest"]},
                   choices={conflict["place"]: {"write": "Строка <private>секрет</private>"}})
    assert "секрет" not in main_body(kb, conflict["id"])


# --- server-5: the merged body passes the same check as any other text ---

def test_a_non_string_written_in_a_text_place_is_refused_and_nothing_changes(conflict, world, kb):
    before = texts(kb, conflict["id"])
    answer = accept(conflict["client"], world, kb, conflict["item"], status=400, digest=conflict["digest"],
                    choices={conflict["place"]: {"write": {"x": 1}}})
    assert answer["code"] == "review_bad"
    assert texts(kb, conflict["id"]) == before and item_state(kb, conflict["item"]["id"]) == "queued"


def test_a_value_that_does_not_fit_its_place_changes_nothing(lines, world, kb):
    client, rid = lines["client"], lines["id"]
    main_edit(client, world, kb, rid, LINES, label={"ru": "Журнал Анны"})
    push(client, world, kb, lines_version(kb, rid, lines["base"], LINES, label={"ru": "Журнал Бориса"}))
    [item] = open_proposals(kb, rid)
    asked = accept(client, world, kb, item, status=409)
    before = texts(kb, rid)
    answer = accept(client, world, kb, item, status=400, digest=asked["digest"],
                    choices={asked["places"][0]["path"]: {"write": 5}})
    assert answer["code"] == "review_bad"
    assert texts(kb, rid) == before and item_state(kb, item["id"]) == "queued"


def test_a_merged_kind_must_be_allowed_in_the_crystal(lines, world, kb):
    """The merged body goes through the same kinds check as any edit (check.validate, used before writing)."""
    from amemo import check, team_kinds
    rid = lines["id"]
    team_kinds.store(kb, team.crystal(kb)["id"], ["document"], agent=None)
    body_ = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
    assert check.validate(kb, "atom", rid, body_, agent=world["member"]["agent"]) == []
    issues = check.validate(kb, "atom", rid, {**body_, "kind": "decision"}, agent=world["member"]["agent"])
    assert "kind_not_allowed" in [i["code"] for i in issues]


# --- server-6: the merged revision is signed by the person who accepted ---

def test_a_merge_is_signed_by_the_accepter_and_names_both_parents(lines, world, kb):
    client, rid = lines["client"], lines["id"]
    main_edit(client, world, kb, rid, LINES.replace("Первая строка", "Первая строка Анны"))
    main = current(kb, rid)[0]
    g = gleb(kb)
    push_token(client, kb, g["token"], lines_version(kb, rid, lines["base"], BORIS))
    [item] = open_proposals(kb, rid)
    asked = accept(client, world, kb, item, status=409)
    accept(client, world, kb, item, digest=asked["digest"],
           choices={asked["places"][0]["path"]: {"write": "Строка, которую написал я"}})
    merged = current(kb, rid)[0]
    assert writer(kb, merged) == world["member"]["agent"]            # Boris accepted and wrote; Gleb did not
    assert agent_of(kb, item["revision"]) == g["member"]["agent"] != world["member"]["agent"]
    parents = kb.execute("SELECT parents FROM atom_revision WHERE id = %s", (merged,)).fetchone()[0]
    assert [str(p) for p in parents] == [str(main), str(item["revision"])]


def test_a_merge_equal_to_the_proposal_keeps_the_proposers_signature(lines, world, kb):
    client, rid = lines["client"], lines["id"]
    g = gleb(kb)
    push_token(client, kb, g["token"], lines_version(kb, rid, lines["base"], BORIS))
    [item] = open_proposals(kb, rid)
    accept(client, world, kb, item)
    assert writer(kb, current(kb, rid)[0]) == agent_of(kb, item["revision"]) == g["member"]["agent"]


# --- server-7 and -8: an equal text is what it is; two at the same moment both arrive ---

def test_the_same_text_as_another_members_waiting_version_is_my_own_version(lines, world, kb):
    client, rid = lines["client"], lines["id"]
    g = gleb(kb)
    push_token(client, kb, g["token"], lines_version(kb, rid, lines["base"], LINES.replace("Первая", "Т1")))
    [t1] = open_proposals(kb, rid)
    push(client, world, kb, lines_version(kb, rid, lines["base"], LINES.replace("Первая", "Т2")))
    got = push_token(client, kb, g["token"], lines_version(kb, rid, lines["base"], LINES.replace("Первая", "Т2")))
    assert got["state"] == "accepted" and got["records"][0]["review_state"] == "pending"
    waiting = open_proposals(kb, rid)
    assert len(waiting) == 2 and {p["person"] for p in waiting} == {world["member"]["uid"], g["member"]["uid"]}
    assert item_state(kb, t1["id"]) == "obsolete"
    mine = [p for p in waiting if p["person"] == g["member"]["uid"]][0]
    assert str(mine["revision"]) == got["records"][0]["revision"]


def test_a_version_equal_to_the_main_one_is_answered_as_already_there(lines, world, kb):
    client, rid = lines["client"], lines["id"]
    push(client, world, kb, lines_version(kb, rid, lines["base"], BORIS))
    [older] = open_proposals(kb, rid)
    revisions_before = len(texts(kb, rid))
    same = unit(lines_version(kb, rid, lines["base"], LINES))
    answers = [client.post(f"{V1}/sync/push", json=body(kb, same), headers=auth(world, "member")).json()["units"][0]
               for _ in range(2)]
    for got in answers:
        assert got["state"] == "accepted"
        assert got["records"] == [{"id": str(rid), "revision": lines["base"], "status": got["records"][0]["status"],
                                   "review_state": "none", "n": 1, "same": "main"}]
    assert answers[1]["replayed"] is True
    assert len(texts(kb, rid)) == revisions_before                # nothing new was written
    assert item_state(kb, older["id"]) == "obsolete" and open_proposals(kb, rid) == []
    assert texts(kb, rid)[2][1] == "declined"


def test_two_versions_sent_at_the_same_moment_both_arrive(lines, world, kb):
    client, rid = lines["client"], lines["id"]
    g = gleb(kb)
    boris = lines_version(kb, rid, lines["base"], BORIS)
    other = lines_version(kb, rid, lines["base"], LINES.replace("Третья", "Глеб"))
    assert boris["n"] == other["n"]                               # both copies knew the same last number
    first = push(client, world, kb, boris)
    second = push_token(client, kb, g["token"], other)
    assert first["state"] == second["state"] == "accepted", second
    assert first["records"][0]["n"] != second["records"][0]["n"]
    assert len(open_proposals(kb, rid)) == 2


# --- server-9 and -10: through the person's own amemo ---

def test_the_places_of_a_server_problem_reach_the_local_answer():
    error = sync.SyncError("both changed", code="merge_places", status=409,
                           extra={"places": [{"path": "label.ru"}], "whole_removes": ["label"], "headers": "x",
                                  "main": "m", "proposal": "p"})
    problem = problems.to_problem(error)
    assert problem.status == 409 and problem.code == "merge_places"
    assert problem.extra["places"] == [{"path": "label.ru"}] and problem.extra["main"] == "m"
    assert "headers" not in problem.extra


def _proposal_seen_by_b(two):
    """Alex proposes a version through the server; Bella's copy receives it with its item."""
    a, b, server = two["a"], two["b"], two["server"]
    made = a.write(doc("Журнал", body={"ru": "Первая\nВторая"}))
    rid = uuid.UUID(str(made["records"][0]["record_id"]))
    a.exchange()
    b.exchange()
    first = server.execute("SELECT id FROM atom_revision WHERE atom_id = %s AND n = 1", (rid,)).fetchone()[0]
    state = a.transport.request("GET", "/api/v1/sync/state").json()
    remote = sync.get(a.conn, "team")
    proposal = {"id": str(rid), "revision": str(uuid7()), "n": 2, "propose": True, "parent": str(first),
                "payload": doc("Журнал", body={"ru": "Первая Алекса\nВторая"})}
    a.transport.request("POST", "/api/v1/sync/push", json_body={
        "format": "amem.sync/1", "base": str(remote.base), "crystal": str(remote.crystal),
        "units": [{"id": str(uuid7()), "records": [proposal]}],
        **({"ontology": {k: state["ontology"][k] for k in ("digest", "generation")}} if state.get("ontology")
           else {})})
    b.exchange()
    item = b.conn.execute("SELECT id FROM review_item WHERE record_id = %s AND reason = 'divergence' "
                          "AND state = 'queued'", (rid,)).fetchone()[0]
    return rid, item


def _old_server(member, feature):
    def older(method, path, answer):
        if path.endswith("/sync/state") and answer.status == 200:
            got = answer.json()
            got["features"] = [f for f in got.get("features") or [] if f != feature]
            return sync.Answer(answer.status, json.dumps(got).encode(), answer.content_type)
        return answer
    member.transport.rewrite = older


@pytest.mark.parametrize("action, feature", [("accept", "merge"), ("withdraw", "withdraw")])
def test_an_older_server_is_never_sent_an_accept_or_a_withdraw(two, action, feature):
    b, server = two["b"], two["server"]
    rid, item = _proposal_seen_by_b(two)
    before = server.execute("SELECT id FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
    _old_server(b, feature)
    with pytest.raises(sync.SyncError) as e:
        if action == "accept":
            api.review_resolve(b.conn, item, agent=b.agent, outcome="confirmed", store=b.store)
        else:
            api.review_withdraw(b.conn, item, agent=b.agent, store=b.store)
    assert e.value.code == "server_too_old" and "update" in str(e.value)
    assert not any(path.endswith(("/resolve", "/withdraw")) for _, path in b.transport.calls)
    assert server.execute("SELECT id FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0] == before
    assert server.execute("SELECT state FROM review_item WHERE id = %s", (item,)).fetchone()[0] == "queued"


# --- server-11: open questions about the main text stay open ---

def test_an_open_question_about_the_main_text_moves_to_the_merged_revision(lines, world, kb):
    client, rid = lines["client"], lines["id"]
    push(client, world, kb, lines_version(kb, rid, lines["base"], BORIS))
    [item] = open_proposals(kb, rid)
    audit = review.enqueue(kb, f"atm:{rid}", "audit", agent=world["admin"]["agent"])
    accept(client, world, kb, item)
    merged = current(kb, rid)[0]
    assert item_state(kb, audit) == "obsolete"
    moved = kb.execute("SELECT state, details FROM review_item WHERE atom_revision_id = %s AND reason = 'audit'",
                       (merged,)).fetchone()
    assert moved is not None and moved[0] == "queued" and moved[1]["carried_from"] == str(audit)


# --- server-12: the merge carries its two parents to every copy ---

def test_the_merged_revision_carries_both_parents_in_its_document(conflict, world, kb):
    accept(conflict["client"], world, kb, conflict["item"], digest=conflict["digest"],
           choices={conflict["place"]: "both"})
    merged = current(kb, conflict["id"])[0]
    docs = {d["id"]: d for d in conflict["client"].get(f"{V1}/sync/changes", headers=auth(world, "reader"))
            .json()["documents"] if d["type"] == "revision"}
    assert docs[str(merged)]["parents"] == [conflict["asked"]["main"], str(conflict["item"]["revision"])]
    assert docs[str(conflict["item"]["revision"])]["parents"] == [conflict["base"]]


# --- server-13 and -14: the fields that always stay those of the main version ---

def test_a_proposal_whose_key_is_taken_elsewhere_is_still_accepted(lines, world, kb):
    client, rid = lines["client"], lines["id"]
    assert push(client, world, kb, record("Другая", key="weld_a"), role="admin")["state"] == "accepted"
    main_edit(client, world, kb, rid, LINES, key="weld")
    got = push(client, world, kb, lines_version(kb, rid, lines["base"], BORIS, key="weld_a"))
    assert got["state"] == "accepted", got
    [item] = open_proposals(kb, rid)
    accept(client, world, kb, item)
    assert kb.execute("SELECT key FROM atom WHERE id = %s", (rid,)).fetchone()[0] == "weld"
    assert main_body(kb, rid) == BORIS


def test_taking_whole_keeps_the_confidence_and_has_no_key_where_main_has_none(server_, world, kb):
    client = server_()
    first = {**record("Журнал"), "payload": {**lines_doc(LINES), "confidence": 0.9}}     # a model's record
    assert push(client, world, kb, first, headers=MODEL)["state"] == "accepted"
    rid = uuid.UUID(first["id"])
    got = push(client, world, kb, lines_version(kb, rid, first["revision"], BORIS, key="boris_key"))
    assert got["state"] == "accepted", got
    [item] = open_proposals(kb, rid)
    accept(client, world, kb, item, whole=True)
    now = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
    assert now["confidence"] == 0.9 and "key" not in now and now["body"]["ru"] == BORIS


# --- server-15 and -16: the same computer, a retired record ---

def test_the_same_computer_after_a_new_invitation_keeps_one_branch(lines, world, kb):
    client, rid = lines["client"], lines["id"]
    member = world["member"]
    device = kb.execute("SELECT device FROM access_token WHERE id = %s", (member["token_id"],)).fetchone()[0]
    push(client, world, kb, lines_version(kb, rid, lines["base"], BORIS))
    [first] = open_proposals(kb, rid)
    team.revoke_token(kb, member["token_id"], actor=None)               # disconnected
    again = team.join(kb, team.invite(kb, member=member["uid"])["code"], device=device)
    push_token(client, kb, again["token"], lines_version(kb, rid, lines["base"], LINES.replace("Вторая", "Снова")))
    [second] = open_proposals(kb, rid)
    assert second["id"] != first["id"] and item_state(kb, first["id"]) == "obsolete"


def test_the_installation_names_the_same_computer(lines, world, kb):
    client, rid = lines["client"], lines["id"]
    laptop = team.join(kb, team.invite(kb, member=world["member"]["uid"])["code"], device="laptop")
    installation = "sha256:" + "a" * 64
    for token, text in ((world["member"]["token"], BORIS), (laptop["token"], LINES.replace("Вторая", "Снова"))):
        answer = client.post(f"{V1}/sync/push", headers={"Authorization": f"Bearer {token}"},
                             json={**body(kb, unit(lines_version(kb, rid, lines["base"], text))),
                                   "installation": installation})
        assert answer.status_code == 200 and answer.json()["units"][0]["state"] == "accepted", answer.text
    [only] = open_proposals(kb, rid)
    assert only["installation"] == installation


def test_a_version_proposed_to_a_rejected_record_is_refused_in_a_plain_sentence(lines, world, kb):
    client, rid = lines["client"], lines["id"]
    records.set_status(kb, "atom", rid, "rejected", agent="person:operator", reason="test")
    got = push(client, world, kb, lines_version(kb, rid, lines["base"], BORIS))
    assert refusal(got) == ["retired_record"]
    message = [i["message"] for i in got["report"]["issues"] if i["code"] == "retired_record"][0]
    assert "rejected" in message and "restore" in message
    assert open_proposals(kb, rid) == []
