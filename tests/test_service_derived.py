"""HTTP journeys for reversible splits and named groups (amemo/service/http_derived.py over amemo/derived.py): the
owner previews, applies, retries and undoes a split, creates and changes a group of connected records; a model, a
read-only token or another person get 403 whatever they call themselves; stale revisions and versions are 409;
private records stay hidden from everyone but the owner. Every answer is checked against the contract."""
import uuid

import pytest

import contract
from amemo import away, db, derived, link_review, records
from amemo.records import Item
from test_service_core import tokens_file

V1 = "/api/v1"
OWNER = "person:ann"                         # the person of the test service (USER=ann)
TEXT = "Проверить крепление. После испытания сравнить два покрытия."
SAME = {"Sec-Fetch-Site": "same-origin"}


def note(pg, key, text, agent=OWNER, **extra):
    return records.commit(pg, [Item("atom", {"ref": f"@{key}", "kind": "fact", "key": key, "label": {"ru": key},
                                             "body": {"ru": text}, "codes": [], **extra})], agent=agent).refs[f"@{key}"]


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    refs = {"parent": note(pg, "parent", TEXT), "a": note(pg, "a", "Вопрос о покрытии"),
            "b": note(pg, "b", "Наблюдение после дождя"), "c": note(pg, "c", "Решение: второе покрытие"),
            "lone": note(pg, "lone", "Ни с чем не связано"),
            "secret": note(pg, "secret", "Личное", scope={"visibility": "private"})}
    records.commit(pg, [], [{"rel": "answers", "src": refs["c"], "dst": refs["a"]},
                            {"rel": "refines", "src": refs["b"], "dst": refs["a"]},
                            {"rel": "see_also", "src": refs["secret"], "dst": refs["a"]}], agent=OWNER)
    return refs


def person(client):
    assert client.get(f"{V1}/session", headers=SAME).json()["agent"] == OWNER
    return client


def spans(pg, ref, *quotes):
    text = link_review.revision_text(pg.execute("SELECT payload FROM atom_current WHERE atom_id = %s",
                                                (ref[4:],)).fetchone()[0])
    return [{"start": text.index(q), "end": text.index(q) + len(q)} for q in quotes]


def problem(response, status, code):
    assert response.status_code == status, response.text
    assert response.json()["code"] == code, response.text


def test_split_journey_preview_apply_retry_undo(serve, kb, pg):
    client = person(serve())
    card = contract.check(client.get(f"{V1}/records/{kb['parent']}/derived"), "/records/{ref}/derived")
    assert card["can_edit"] and card["as_parent"] == [] and card["as_child"] is None and TEXT in card["text"]
    parts = spans(pg, kb["parent"], "Проверить крепление.", "После испытания сравнить два покрытия.")
    parts[1]["text"] = "После испытания крепления сравнить два покрытия."          # shared qualifier kept
    preview = contract.check(client.post(f"{V1}/records/{kb['parent']}/split/preview", json={"parts": parts}),
                             "/records/{ref}/split/preview", "post")
    assert preview["revision"] == card["revision"] and preview["warnings"] == []
    assert [p["quote"] for p in preview["parts"]] == ["Проверить крепление.", "После испытания сравнить два покрытия."]
    body = {"parts": parts, "revision": preview["revision"], "client_key": "split:test:0001"}
    made = client.post(f"{V1}/records/{kb['parent']}/split", json=body)
    assert made.status_code == 201, made.text
    op = contract.check(made, "/records/{ref}/split", "post")
    again = client.post(f"{V1}/records/{kb['parent']}/split", json=body)             # lost response, retry
    assert again.status_code == 200 and again.json()["replayed"] is True
    assert [c["ref"] for c in again.json()["children"]] == [c["ref"] for c in op["children"]]
    problem(client.post(f"{V1}/records/{kb['parent']}/split", json={**body, "client_key": "split:test:0002"}),
            409, "already_split")
    child = op["children"][1]["ref"]
    as_child = contract.check(client.get(f"{V1}/records/{child}/derived"), "/records/{ref}/derived")["as_child"]
    assert as_child["parent"] == kb["parent"] and as_child["quote"] == "После испытания сравнить два покрытия."
    # the child is edited after the split: undo keeps it and reports it
    records.commit(pg, [Item("atom", {"kind": "fact", "label": {"ru": "правка"}, "body": {"ru": "Правка"},
                                      "codes": [], "derived_from": [kb["parent"]]}, record_id=uuid.UUID(child[4:]))], agent=OWNER)
    undo = contract.check(client.post(f"{V1}/splits/{op['op_id']}/undo", json={}), "/splits/{id}/undo", "post")
    assert [m["ref"] for m in undo["modified"]] == [child] and undo["replayed"] is False
    assert client.post(f"{V1}/splits/{op['op_id']}/undo", json={}).json()["replayed"] is True
    after = contract.check(client.get(f"{V1}/records/{kb['parent']}/derived"), "/records/{ref}/derived")
    assert after["as_parent"][0]["state"] == "undone"
    assert {c["status"] for c in after["as_parent"][0]["children"]} == {"deprecated"}


def test_split_on_a_stale_revision_is_409(serve, kb, pg):
    client = person(serve())
    parts = spans(pg, kb["parent"], "Проверить крепление.", "После испытания сравнить два покрытия.")
    revision = client.get(f"{V1}/records/{kb['parent']}/derived").json()["revision"]
    records.commit(pg, [Item("atom", {"kind": "fact", "key": "parent", "label": {"ru": "parent"},
                                      "body": {"ru": TEXT + " Ещё."}, "codes": []}, record_id=uuid.UUID(kb["parent"][4:]))], agent=OWNER)
    stale = client.post(f"{V1}/records/{kb['parent']}/split", json={"parts": parts, "revision": revision})
    problem(stale, 409, "stale_revision")
    assert stale.json()["current"] == revision + 1
    contract.check(stale, "/records/{ref}/split", "post")


def test_writes_need_the_signed_in_owner(serve, kb, pg, tmp_path):
    parts = spans(pg, kb["parent"], "Проверить крепление.", "После испытания сравнить два покрытия.")
    model = serve()                                 # no session cookie: the model agent of the local service
    for path, body in ((f"{V1}/records/{kb['parent']}/split", {"parts": parts, "revision": 1}),
                       (f"{V1}/records/{kb['parent']}/split/preview", {"parts": parts}),
                       (f"{V1}/molecules", {"name": "g", "rationale": "r", "members": [kb["a"], kb["b"]]})):
        denied = model.post(path, json={**body, "agent": OWNER}, headers={"X-Amemo-Agent": OWNER})
        problem(denied, 403, "forbidden")
    path = tokens_file(tmp_path, ("t-owner-ro", OWNER, False), ("t-other", "person:bob", True))
    shared = serve({"AMEMO_TOKENS": path})
    shared.headers["Authorization"] = "Bearer t-other"
    problem(shared.post(f"{V1}/molecules", json={"name": "g", "rationale": "r", "members": [kb["a"], kb["b"]]}),
            403, "forbidden")
    shared.headers["Authorization"] = "Bearer t-owner-ro"
    problem(shared.post(f"{V1}/molecules", json={"name": "g", "rationale": "r", "members": [kb["a"], kb["b"]]}),
            403, "read_only")
    assert pg.execute("SELECT count(*) FROM molecule").fetchone()[0] == 0
    assert pg.execute("SELECT count(*) FROM derived_op").fetchone()[0] == 0


def test_molecule_journey_and_versions(serve, kb, pg):
    client = person(serve())
    problem(client.post(f"{V1}/molecules", json={"name": "Ни при чём", "rationale": "r",
                                                  "members": [kb["a"], kb["lone"]]}), 409, "not_connected")
    body = {"name": "Покрытие", "rationale": "Вопрос, наблюдение и решение об одном покрытии",
            "members": [kb["a"], kb["c"]], "client_key": "mol:test:0001"}
    made = client.post(f"{V1}/molecules", json=body)
    assert made.status_code == 201, made.text
    group = contract.check(made, "/molecules", "post")
    assert client.post(f"{V1}/molecules", json=body).json()["replayed"] is True
    assert [link["rel"] for link in group["links"]] == ["answers"]
    links_before = pg.execute("SELECT count(*) FROM link").fetchone()[0]
    mid, v = group["id"], group["version"]
    assert group["rationale"] == body["rationale"]
    add = {"ref": kb["b"], "version": v, "reason": "наблюдение уточняет вопрос", "client_key": "mol:add:0001"}
    added = contract.check(client.post(f"{V1}/molecules/{mid}/members/add", json=add),
                           "/molecules/{id}/members/add", "post")
    assert added["version"] == v + 1 and len(added["members"]) == 3
    retry = client.post(f"{V1}/molecules/{mid}/members/add", json=add)              # same change, lost response
    assert retry.status_code == 200 and retry.json()["replayed"] is True
    stale = client.post(f"{V1}/molecules/{mid}/members/remove",
                        json={"ref": kb["b"], "version": v, "reason": "лишнее"})
    problem(stale, 409, "version_conflict")
    removed = contract.check(client.post(f"{V1}/molecules/{mid}/members/remove",
                                         json={"ref": kb["b"], "version": v + 1}),
                             "/molecules/{id}/members/remove", "post")
    dissolved = client.post(f"{V1}/molecules/{mid}/dissolve", json={"version": removed["version"]})
    assert contract.check(dissolved, "/molecules/{id}/dissolve", "post")["state"] == "dissolved"
    card = client.get(f"{V1}/records/{kb['a']}/derived").json()
    assert card["molecules"] == []
    restored = client.post(f"{V1}/molecules/{mid}/restore",
                           json={"version": dissolved.json()["version"]})
    back = contract.check(restored, "/molecules/{id}/restore", "post")
    assert back["state"] == "active" and back["members"] == group["members"]
    assert back["history"][1]["detail"]["reason"] == add["reason"]
    assert back["history"][-1]["detail"]["reason"] is None
    renamed = client.patch(f"{V1}/molecules/{mid}", json={"version": restored.json()["version"], "name": "Покрытие 2"})
    assert contract.check(renamed, "/molecules/{id}", "patch")["name"] == "Покрытие 2"
    view = contract.check(client.get(f"{V1}/molecules/{mid}"), "/molecules/{id}")
    assert [h["action"] for h in view["history"]] == ["create", "add", "remove", "dissolve", "restore", "update"]
    assert pg.execute("SELECT count(*) FROM link").fetchone()[0] == links_before          # no edges invented


def test_group_needs_only_a_name_and_linked_members(serve, kb):
    client = person(serve())
    body = {"name": "Пара", "members": [kb["a"], kb["c"]]}
    made = contract.check(client.post(f"{V1}/molecules", json=body), "/molecules", "post")
    assert made["rationale"] == body["name"]
    add = {"version": made["version"], "ref": kb["b"], "client_key": "mol:add:0002"}
    path = f"{V1}/molecules/{made['id']}/members/add"
    assert client.post(path, json=add).json()["version"] == 2
    assert client.post(path, json=add).json()["replayed"] is True


def test_a_group_leaves_out_a_machine_link_that_rests(serve, kb, pg):
    """A link found by review rests while its end is put away (link_review.shown_sql): the group keeps the record."""
    records.commit(pg, [], [{"rel": "refines", "src": kb["lone"], "dst": kb["a"]}], agent=link_review.PUBLISHER)
    client, pair = person(serve()), [kb["a"], kb["lone"]]
    group = client.post(f"{V1}/molecules", json={"name": "Пара", "rationale": "r", "members": pair}).json()

    def links():
        view = contract.check(client.get(f"{V1}/molecules/{group['id']}"), "/molecules/{id}")
        assert len(view["members"]) == 2
        return [x["rel"] for x in view["links"]], len(derived.molecule_edges(pg, [uuid.UUID(r[4:]) for r in pair]))

    assert links() == (["refines"], 1)
    assert away.put_away(pg, [kb["lone"]], agent=OWNER)["skipped"] == [] and links() == ([], 0)
    assert away.bring_back(pg, [kb["lone"]], agent=OWNER)["skipped"] == [] and links() == (["refines"], 1)


def test_private_records_are_hidden_from_others(serve, kb, pg, tmp_path):
    owner = person(serve())
    group = owner.post(f"{V1}/molecules", json={"name": "С личным", "rationale": "r",
                                                 "members": [kb["a"], kb["secret"]]}).json()
    other = serve({"AMEMO_TOKENS": tokens_file(tmp_path, ("t-bob", "person:bob", True))})
    other.headers["Authorization"] = "Bearer t-bob"
    problem(other.get(f"{V1}/records/{kb['secret']}/derived"), 404, "not_found")
    seen = contract.check(other.get(f"{V1}/molecules/{group['id']}"), "/molecules/{id}")
    hidden = next(m for m in seen["members"] if m["ref"] == kb["secret"])
    assert hidden == {"ref": kb["secret"], "hidden": True} and seen["can_edit"] is False
    assert seen["links"] == [] and seen["history"][0]["detail"] == {}
    card = contract.check(other.get(f"{V1}/records/{kb['a']}/derived"), "/records/{ref}/derived")
    assert card["labels"][kb["secret"]] == {"ref": kb["secret"], "hidden": True} and card["can_edit"] is False
    model = serve()                                     # a program is not told that the record is there at all
    problem(model.get(f"{V1}/records/{kb['secret']}/derived"), 404, "not_found")
    for path in (f"molecules/{group['id']}", f"records/{kb['a']}/derived"):
        answer = model.get(f"{V1}/{path}")
        assert answer.status_code == 200 and kb["secret"] not in answer.text, answer.text
    mine = contract.check(owner.get(f"{V1}/molecules/{group['id']}"), "/molecules/{id}")
    assert {m.get("label") for m in mine["members"]} == {"a", "secret"}


def test_missing_and_bad_refs(serve, kb):
    client = person(serve())
    problem(client.get(f"{V1}/records/atm:00000000-0000-7000-8000-000000000000/derived"), 404, "not_found")
    problem(client.get(f"{V1}/records/ent:00000000-0000-7000-8000-000000000000/derived"), 400, "not_atom")
    problem(client.get(f"{V1}/molecules/00000000-0000-7000-8000-000000000000"), 404, "no_molecule")
    problem(client.post(f"{V1}/records/{kb['parent']}/split", json={"parts": [], "revision": 1}), 400, "bad_parts")


def test_split_child_takes_an_ordinary_edit_and_undo_keeps_it(serve, kb, pg):
    """QA: a split child had no summary_plain, so the ordinary /submit edit of the card was refused (has_label).
    Children are valid by construction: summary_plain is the exact pinned fragment, in the parent's language."""
    client = person(serve())
    parts = spans(pg, kb["parent"], "Проверить крепление.", "После испытания сравнить два покрытия.")
    parts[1]["text"] = "После испытания крепления сравнить два покрытия."
    op = client.post(f"{V1}/records/{kb['parent']}/split", json={"parts": parts, "revision": 1}).json()
    child = op["children"][1]["ref"]
    shown = contract.check(client.get(f"{V1}/records/{child}"), "/records/{ref}")
    assert shown["payload"]["summary_plain"] == {"ru": "После испытания сравнить два покрытия."}
    payload = {**shown["payload"], "body": {"ru": "После испытания крепления сравнить три покрытия."}}
    edited = client.post(f"{V1}/submit", json={"proposals": [
        {"target": "atom", "payload": payload, "record_id": child[4:], "base_revision": shown["revision"]}]})
    assert edited.status_code == 200, edited.text
    assert edited.json()["records"][0]["created"] is True
    undo = contract.check(client.post(f"{V1}/splits/{op['op_id']}/undo", json={}), "/splits/{id}/undo", "post")
    assert [m["ref"] for m in undo["modified"]] == [child] and undo["modified"][0]["revision"] == 2
    after = contract.check(client.get(f"{V1}/records/{child}"), "/records/{ref}")          # the address still reads
    assert after["status"] == "deprecated" and after["revision"] == 2
    assert after["payload"]["body"] == {"ru": "После испытания крепления сравнить три покрытия."}
