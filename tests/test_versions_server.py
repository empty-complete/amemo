"""Versions on the team server (specification 2026-12-23-amemo-record-versions-design, «Ветки на сервере» and
«Права»; plan, decisions 7 and 10): a sent version always waits as a proposal, whatever its base; one open item per
person, device and record; another member continues a branch; withdraw one's own; features in GET /sync/state."""
import uuid

import pytest

from amemo import check, sync_docs, team
from amemo.ids import uuid7
from test_service_write import V1
from test_sync_server import body, record, unit
from test_team_service import auth

pytest_plugins = ["test_team_service"]          # world, server_ (and kb, start through test_service_write)

MODEL = {"X-Amemo-Agent": "model:claude"}


def payload(label: str) -> dict:
    return {"kind": "document", "label": {"ru": label}}


def push(client, world, kb, *records, role="member", headers=None):
    answer = client.post(f"{V1}/sync/push", json=body(kb, unit(*records)),
                         headers={**auth(world, role), **(headers or {})})
    assert answer.status_code == 200, answer.text
    return answer.json()["units"][0]


def push_token(client, kb, token, *records):
    answer = client.post(f"{V1}/sync/push", json=body(kb, unit(*records)), headers={"Authorization": f"Bearer {token}"})
    assert answer.status_code == 200, answer.text
    return answer.json()["units"][0]


def refusal(got) -> list[str]:
    """Codes of the violations of a refused unit."""
    assert got["state"] == "rejected", got
    return [i["code"] for i in got["report"]["issues"] if i.get("severity") == "violation"]


def next_n(kb, record_id) -> int:
    return kb.execute("SELECT coalesce(max(n), 0) + 1 FROM atom_revision WHERE atom_id = %s",
                      (record_id,)).fetchone()[0]


def version(kb, record_id, parent, label) -> dict:
    """A proposed version of record_id from the server's revision parent."""
    return {"id": str(record_id), "revision": str(uuid7()), "n": next_n(kb, record_id), "payload": payload(label),
            "propose": True, "parent": str(parent)}


def current(kb, record_id) -> tuple:
    return kb.execute("SELECT id, n, payload->'label'->>'ru' FROM atom_current WHERE atom_id = %s",
                      (record_id,)).fetchone()


def texts(kb, record_id) -> dict[int, tuple[str, str]]:
    return {n: (label, state) for n, label, state in kb.execute(
        "SELECT n, payload->'label'->>'ru', review_state FROM atom_revision WHERE atom_id = %s ORDER BY n",
        (record_id,)).fetchall()}


def shown(kb, item) -> dict:
    """The ids of the two texts on the screen: the main version now and the proposal of the item."""
    main = kb.execute("SELECT c.id FROM atom_current c JOIN review_item i ON i.record_id = c.atom_id "
                      "WHERE i.id = %s", (item["id"],)).fetchone()[0]
    return {"main": str(main), "proposal": str(item["revision"])}


def accept(client, world, kb, item, role="member", status=200, digest=None, **extra):
    """Accept item against the texts on the screen; digest — of the places the choices were made on (409 answer)."""
    seen = {**shown(kb, item), **({"digest": digest} if digest else {})}
    answer = client.post(f"{V1}/review/items/{item['id']}/resolve",
                         json={"outcome": "confirmed", "shown": seen, **extra}, headers=auth(world, role))
    assert answer.status_code == status, answer.text
    return answer.json()


def open_proposals(kb, record_id) -> list[dict]:
    rows = kb.execute("SELECT id, atom_revision_id, details FROM review_item WHERE record_id = %s "
                      "AND reason = 'divergence' AND state IN ('queued', 'claimed') ORDER BY created_at, id",
                      (record_id,)).fetchall()
    return [{"id": r[0], "revision": r[1], **r[2]} for r in rows]


@pytest.fixture
def made(server_, world, kb):
    """A record of the team crystal (n = 1), written by the administrator."""
    client = server_()
    first = record("Исходный текст")
    assert push(client, world, kb, first, role="admin")["state"] == "accepted"
    return {"client": client, "id": uuid.UUID(first["id"]), "revision": uuid.UUID(first["revision"])}


# --- a sent version always waits ---

@pytest.mark.parametrize("base", ["equal", "stale", "missing"])
def test_sending_my_version_never_changes_the_current_revision(made, world, kb, base):
    client, rid = made["client"], made["id"]
    if base == "stale":                         # another member moved the main version after my base
        moved = {"id": str(rid), "revision": str(uuid7()), "n": 2, "payload": payload("Правка администратора"),
                 "base": 1}
        assert push(client, world, kb, moved, role="admin")["state"] == "accepted"
    before = current(kb, rid)
    parent = uuid7() if base == "missing" else made["revision"]
    got = push(client, world, kb, version(kb, rid, parent, "Моя версия"))
    assert current(kb, rid) == before
    if base == "missing":
        assert refusal(got) == ["base_unknown"]
        assert open_proposals(kb, rid) == []
        return
    assert got["state"] == "accepted" and got["records"][0]["review_state"] == "pending"
    [item] = open_proposals(kb, rid)
    assert item["proposal"] is True and item["base_revision_id"] == str(made["revision"])
    assert item["current_revision_id"] == str(before[0]) and item["current_revision"] == before[1]
    assert item["person"] == world["member"]["uid"] and item["device"] == str(world["member"]["token_id"])


def test_same_number_from_two_histories_is_not_a_common_base(made, world, kb):
    """The base is named by the server's revision id: a revision 1 of another history, or of another record, is no
    base, even though its number matches."""
    client, rid = made["client"], made["id"]
    other = record("Другая запись")
    push(client, world, kb, other, role="admin")
    for parent in (uuid7(), other["revision"]):
        got = push(client, world, kb, version(kb, rid, parent, "Моя версия"))
        assert refusal(got) == ["base_unknown"]
    assert current(kb, rid)[1] == 1 and open_proposals(kb, rid) == []


def test_a_person_edit_with_the_current_base_still_becomes_main_without_propose(made, world, kb):
    """Today's push with base stays as it was: propose is an explicit flag, an older client is not changed."""
    client, rid = made["client"], made["id"]
    edit = {"id": str(rid), "revision": str(uuid7()), "n": 2, "payload": payload("Правка"), "base": 1}
    assert push(client, world, kb, edit)["state"] == "accepted"
    assert current(kb, rid)[1:] == (2, "Правка")


def test_a_proposal_does_not_raise_the_status(made, world, kb):
    client, rid = made["client"], made["id"]
    before = kb.execute("SELECT status FROM atom WHERE id = %s", (rid,)).fetchone()[0]
    push(client, world, kb, version(kb, rid, made["revision"], "Моя версия"))
    assert kb.execute("SELECT status FROM atom WHERE id = %s", (rid,)).fetchone()[0] == before


@pytest.mark.parametrize("bad", [{"propose": True}, {"parent": "x"}, {"propose": False, "parent": None},
                                 {"propose": True, "parent": None, "base": 1}])
def test_a_malformed_proposal_is_a_bad_request(made, world, kb, bad):
    rec = {"id": str(made["id"]), "revision": str(uuid7()), "n": 2, "payload": payload("x"), **bad}
    if bad.get("parent") == "x":
        rec["parent"] = str(made["revision"])
    answer = made["client"].post(f"{V1}/sync/push", json=body(kb, unit(rec)), headers=auth(world, "member"))
    assert answer.status_code == 400


# --- branches: one open item per person, device and record ---

def test_a_newer_proposal_of_the_same_device_replaces_the_older_one_in_the_queue(made, world, kb):
    client, rid = made["client"], made["id"]
    push(client, world, kb, version(kb, rid, made["revision"], "Версия 1"))
    [first] = open_proposals(kb, rid)
    push(client, world, kb, version(kb, rid, first["revision"], "Версия 2"))
    [second] = open_proposals(kb, rid)
    assert second["id"] != first["id"] and second["base_revision_id"] == str(first["revision"])
    assert texts(kb, rid) == {1: ("Исходный текст", "none"), 2: ("Версия 1", "declined"), 3: ("Версия 2", "pending")}
    state = kb.execute("SELECT state FROM review_item WHERE id = %s", (first["id"],)).fetchone()[0]
    assert state == "obsolete"
    assert current(kb, rid)[1] == 1


def test_two_devices_of_one_person_keep_two_lines(made, world, kb):
    client, rid = made["client"], made["id"]
    laptop = team.join(kb, team.invite(kb, member=world["member"]["uid"])["code"], device="laptop")
    push(client, world, kb, version(kb, rid, made["revision"], "С компьютера"))
    push_token(client, kb, laptop["token"], version(kb, rid, made["revision"], "С ноутбука"))
    items = open_proposals(kb, rid)
    assert len(items) == 2 and {i["person"] for i in items} == {world["member"]["uid"]}
    assert {i["device"] for i in items} == {str(world["member"]["token_id"]), str(laptop["token_id"])}
    assert {i["device_name"] for i in items} >= {"laptop"}


def test_at_most_a_limit_of_waiting_versions_per_member_and_record(made, world, kb, monkeypatch):
    monkeypatch.setattr(check, "PROPOSALS_MAX", 1)
    client, rid = made["client"], made["id"]
    laptop = team.join(kb, team.invite(kb, member=world["member"]["uid"])["code"], device="laptop")
    push(client, world, kb, version(kb, rid, made["revision"], "Одна"))
    got = push_token(client, kb, laptop["token"], version(kb, rid, made["revision"], "Вторая"))
    assert refusal(got) == ["too_many_versions"]
    # the same device continues its own line: that replaces, it does not add
    again = push(client, world, kb, version(kb, rid, made["revision"], "Одна, снова"))
    assert again["state"] == "accepted" and len(open_proposals(kb, rid)) == 1


def test_a_third_member_continues_a_declined_version(made, world, kb):
    """«Оставить веткой» is today's decline: the text stays; another member proposes on that revision."""
    client, rid = made["client"], made["id"]
    push(client, world, kb, version(kb, rid, made["revision"], "Ветка Бориса"))
    [item] = open_proposals(kb, rid)
    declined = client.post(f"{V1}/review/items/{item['id']}/resolve", json={"outcome": "refuted"},
                           headers=auth(world, "admin"))
    assert declined.status_code == 200, declined.text
    assert texts(kb, rid)[2] == ("Ветка Бориса", "declined")
    gleb = team.join(kb, team.invite(kb, role="member")["code"], name="Gleb")
    got = push_token(client, kb, gleb["token"], version(kb, rid, item["revision"], "Глеб продолжил"))
    assert got["state"] == "accepted"
    [cont] = open_proposals(kb, rid)
    assert cont["base_revision_id"] == str(item["revision"]) and cont["person"] == gleb["member"]["uid"]
    docs = {d["id"]: d for d in client.get(f"{V1}/sync/changes", headers=auth(world, "reader")).json()["documents"]
            if d["type"] == "revision"}
    assert docs[str(cont["revision"])]["parents"] == [str(item["revision"])]
    assert docs[str(cont["revision"])]["branch"]["person"] == gleb["member"]["uid"]
    assert "parents" not in docs[str(made["revision"])]                 # an ordinary revision carries none
    assert current(kb, rid)[1] == 1


def test_three_branches_keep_every_text(made, world, kb):
    client, rid = made["client"], made["id"]
    gleb = team.join(kb, team.invite(kb, role="member")["code"], name="Gleb")
    push(client, world, kb, version(kb, rid, made["revision"], "Борис"))
    push(client, world, kb, version(kb, rid, made["revision"], "Анна"), role="admin")
    push_token(client, kb, gleb["token"], version(kb, rid, made["revision"], "Глеб"))
    assert len(open_proposals(kb, rid)) == 3
    assert {label for label, _ in texts(kb, rid).values()} == {"Исходный текст", "Борис", "Анна", "Глеб"}
    assert current(kb, rid)[1] == 1


# --- a person at every door ---

def test_a_model_does_not_propose(made, world, kb):
    got = push(made["client"], world, kb, version(kb, made["id"], made["revision"], "Модель"), headers=MODEL)
    assert refusal(got) == ["person_only"]
    assert open_proposals(kb, made["id"]) == []


def test_a_reader_does_not_propose(made, world, kb):
    rec = version(kb, made["id"], made["revision"], "Читатель")
    answer = made["client"].post(f"{V1}/sync/push", json=body(kb, unit(rec)), headers=auth(world, "reader"))
    assert answer.status_code == 403
    assert open_proposals(kb, made["id"]) == []


@pytest.fixture
def proposed(made, world, kb):
    push(made["client"], world, kb, version(kb, made["id"], made["revision"], "Версия Бориса"))
    [item] = open_proposals(kb, made["id"])
    return {**made, "item": item}


def withdraw(client, item_id, headers):
    return client.post(f"{V1}/review/items/{item_id}/withdraw", json={}, headers=headers)


@pytest.mark.parametrize("who, allowed", [("member", True), ("admin", True), ("reader", False), ("other", False),
                                          ("model", False), ("revoked", False), ("removed", False)])
def test_withdraw_role_matrix(proposed, world, kb, who, allowed):
    client, item = proposed["client"], proposed["item"]
    if who == "other":
        headers = {"Authorization": f"Bearer {team.join(kb, team.invite(kb, role='member')['code'], name='Gleb')['token']}"}
    elif who == "model":
        headers = {**auth(world, "member"), **MODEL}
    elif who == "revoked":
        team.revoke_token(kb, world["member"]["token_id"], actor=None)
        headers = auth(world, "member")
    elif who == "removed":
        team.remove(kb, world["member"]["uid"], actor=None)
        headers = auth(world, "member")
    else:
        headers = auth(world, who)
    answer = withdraw(client, item["id"], headers)
    if allowed:
        assert answer.status_code == 200, answer.text
        assert answer.json() == {"id": str(item["id"]), "revision_id": str(item["revision"]), "state": "withdrawn"}
        assert texts(kb, proposed["id"])[2] == ("Версия Бориса", "declined")         # the text stays, never hidden
        assert open_proposals(kb, proposed["id"]) == []
        assert withdraw(client, item["id"], headers).status_code == 409             # already closed
    else:
        assert answer.status_code in (401, 403), answer.text
        assert len(open_proposals(kb, proposed["id"])) == 1
    assert current(kb, proposed["id"])[1] == 1


def test_withdraw_refuses_an_ordinary_divergence(made, world, kb):
    client, rid = made["client"], made["id"]
    push(client, world, kb, {"id": str(rid), "revision": str(uuid7()), "n": 2, "payload": payload("А"), "base": 1},
         role="admin")
    client.post(f"{V1}/submit", json={"proposals": [{"target": "atom", "record_id": str(rid), "base_revision": 1,
                                                     "payload": payload("Б")}]}, headers=auth(world, "admin"))
    [item] = open_proposals(kb, rid)
    assert "proposal" not in item
    answer = withdraw(client, item["id"], auth(world, "admin"))
    assert answer.status_code in (400, 409) and answer.json()["code"] != "forbidden"


# --- compatibility: features ---

def test_the_server_announces_its_features(server_, world):
    state = server_().get(f"{V1}/sync/state", headers=auth(world, "reader")).json()
    assert {"propose", "withdraw", "branches"} <= set(state["features"])


def test_an_old_server_gets_no_proposal():
    """A new client with an old server: no features — a plain refusal before anything leaves."""
    old = {"format": "amem.sync/1", "base": str(uuid7()), "crystal": str(uuid7()), "last": 0, "mark": None,
           "role": "member"}
    with pytest.raises(sync_docs.SyncError) as e:
        sync_docs.require_feature(old, "propose")
    assert e.value.code == "server_too_old" and e.value.status == 409 and "update" in str(e.value)
    sync_docs.require_feature({**old, "features": ["propose"]}, "propose")


# --- accepting merges (the fault of main: accepting replaced the other person's edit) ---

LINES = "Первая строка\nВторая строка\nТретья строка"


def lines_doc(text: str) -> dict:
    return {"kind": "document", "label": {"ru": "Журнал"}, "body": {"ru": text}}


@pytest.fixture
def three(server_, world, kb):
    """One record (n = 1) and three proposals from it, each changing another line: Boris, Anna and Gleb."""
    client = server_()
    first = {**record("Журнал"), "payload": lines_doc(LINES)}
    push(client, world, kb, first, role="admin")
    rid, base = uuid.UUID(first["id"]), first["revision"]
    gleb = team.join(kb, team.invite(kb, role="member")["code"], name="Gleb")

    def proposal(old, new):
        return {**version(kb, rid, base, ""), "payload": lines_doc(LINES.replace(old, new))}
    push(client, world, kb, proposal("Первая строка", "Первая строка Бориса"))
    push(client, world, kb, proposal("Вторая строка", "Вторая строка Анны"), role="admin")
    push_token(client, kb, gleb["token"], proposal("Третья строка", "Третья строка Глеба"))
    return {"client": client, "id": rid, "items": open_proposals(kb, rid)}


@pytest.mark.parametrize("order", [(0, 1, 2), (2, 1, 0), (1, 2, 0)])
def test_three_proposals_from_one_base_in_any_order_keep_every_edit(three, world, kb, order):
    """Three answers, one per proposal, each against the main version on the screen."""
    client, rid = three["client"], three["id"]
    for i in order:
        accept(client, world, kb, three["items"][i])
    body = kb.execute("SELECT payload->'body'->>'ru' FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
    assert body == "Первая строка Бориса\nВторая строка Анны\nТретья строка Глеба"
    assert open_proposals(kb, rid) == []
    states = [s for _, s in texts(kb, rid).values()]
    assert states.count("accepted") == 3 and "pending" not in states


def test_a_failure_in_the_middle_of_accepting_leaves_nothing_half_done(three, world, kb, monkeypatch):
    from amemo import review
    client, rid = three["client"], three["id"]
    first, second = three["items"][0], three["items"][1]
    accept(client, world, kb, first)
    before = (current(kb, rid), texts(kb, rid))

    def broken(*args, **kwargs):
        raise RuntimeError("the disk is full")
    monkeypatch.setattr(review.records, "decide", broken)        # after the merged revision is written
    with pytest.raises(RuntimeError):
        review.resolve(kb, second["id"], "confirmed", agent=world["member"]["agent"], shown=shown(kb, second))
    assert (current(kb, rid), texts(kb, rid)) == before
    assert kb.execute("SELECT state FROM review_item WHERE id = %s", (second["id"],)).fetchone()[0] == "queued"


def test_accepting_never_raises_the_status(three, world, kb):
    client, rid = three["client"], three["id"]
    from amemo import records
    records.set_status(kb, "atom", rid, "needs_review", agent="person:operator", reason="test")
    accept(client, world, kb, three["items"][0])
    assert kb.execute("SELECT status FROM atom WHERE id = %s", (rid,)).fetchone()[0] == "needs_review"
