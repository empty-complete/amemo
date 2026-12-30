from concurrent.futures import ThreadPoolExecutor

import pytest

from amemo import documents, objects, records
from amemo.catalyst.dispatch import Refused

BASE = "/api/v1/documents"
BINARY = {"Content-Type": "application/octet-stream"}


def test_duplicate_is_a_noop_but_lost_update_is_a_conflict():
    assert documents.version_action(2, 2, "a", "a") == "unchanged"
    assert documents.version_action(2, 2, "a", "b") == "append"
    with pytest.raises(Refused, match="version_conflict"):
        documents.version_action(1, 2, "a", "b")


@pytest.fixture
def document(serve, pg, store, tmp_path):
    # the documents folder is tmp_path: the edition lies there without a copy, a replacement that cannot follow the
    # last copy goes to its uploads folder (lit-1)
    client = serve({"AMEMO_DOCS": str(tmp_path)})
    assert client.get(BASE).status_code == 403
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"}).raise_for_status()
    path = tmp_path / "edition.txt"
    path.write_text("Old introduction. Predictive perception is uncertain. Old conclusion.", encoding="utf-8")
    v = objects.ingest(pg, store, tmp_path, path.name, agent="person:ann")
    src = {
        "object": v.ref,
        "object_version": 1,
        "digest": v.digest,
        "quote": "Predictive perception is uncertain.",
        "prefix": "introduction. ",
        "suffix": " Old conclusion.",
    }
    return client, v, src


def cite(pg, src, num, *, hidden=False, twice=False):
    payload = {
        "kind": "note",
        "label": {"en": f"Source note {num}"},
        "body": {"en": f"Observation {num}"},
        "sources": [src, src] if twice else [src],
    }
    if hidden:
        payload["scope"] = {"visibility": "private"}
    return records.commit(pg, [records.Item("atom", payload)], agent="person:ann").revisions[0]


def test_hidden_dependencies_count_and_graph(document, pg):
    client, v, src = document
    visible = {str(cite(pg, src, n, twice=(n == 1)).record_id) for n in range(12)}
    hidden = cite(pg, src, 12, hidden=True)
    path = BASE + "/" + str(v.object_id)
    doc = client.get(path).json()
    assert doc["count"] == 12 and not doc["manage"]
    (row,) = client.get(BASE).json()["items"]                    # the private record is not in the count either
    assert (row["id"], row["version"], row["size"], row["records"]) == (doc["id"], 1, doc["size"], 12)
    graph = client.get(path + "/graph").json()
    assert {a["id"] for a in graph["items"]} == visible and graph["edges"] == []
    assert client.get(path + "/atoms").json() == {"items": graph["items"], "next": None}
    assert str(hidden.record_id) not in str(graph)
    assert client.post(path + "/attachments", content=b"new bytes", headers=BINARY).status_code == 403
    assert client.post(path + "/preference", json={"action": "archive", "expected_version": 1}).status_code == 403


def test_attachment_requires_owner_and_binary_body(document, pg):
    client, v, src = document
    cite(pg, src, 0)
    path = f"{BASE}/{v.object_id}"
    for headers in ({}, {"Content-Type": "application/json"}, {"Content-Type": "text/plain"}):
        response = client.post(path + "/attachments", content=b'{"path":"edition.txt"}', headers=headers)
        assert response.status_code == 415
    assert client.post(path + "/versions", content=b"edition.txt", headers=BINARY).status_code == 415
    assert client.post(path + "/versions", json={"expected_version": 1, "attachment": "edition.txt"}).status_code == 400
    client.cookies.clear()
    for headers in (BINARY, {**BINARY, "Cookie": "amemo_session=invalid"}):
        response = client.post(path + "/attachments", content=b"new bytes", headers=headers)
        assert response.status_code == 403 and response.json()["code"] == "person_required"
    assert pg.execute("SELECT count(*) FROM document_attachment").fetchone() == (0,)


def test_staged_bytes_can_only_replace_their_target_before_expiry(document, pg, store, tmp_path):
    client, v, src = document
    cite(pg, src, 0)
    other_path = tmp_path / "other.txt"
    other_path.write_bytes(b"Another document")
    other = objects.ingest(pg, store, tmp_path, other_path.name, agent="person:ann")
    cite(pg, {"object": other.ref, "object_version": 1, "digest": other.digest}, 1)
    path = f"{BASE}/{v.object_id}"
    staged = client.post(path + "/attachments", content=b"New edition", headers=BINARY)
    staged.raise_for_status()
    token = staged.json()["attachment"]
    body = {"expected_version": 1, "attachment": token}
    wrong_target = client.post(f"{BASE}/{other.object_id}/versions", json=body)
    assert wrong_target.status_code == 404 and wrong_target.json()["code"] == "attachment_unavailable"
    pg.execute("UPDATE document_attachment SET expires_at=now() WHERE id=%s", (token,))
    expired = client.post(path + "/versions", json=body)
    assert expired.status_code == 404 and expired.json()["code"] == "attachment_unavailable"
    assert client.get(path).json()["version"] == client.get(f"{BASE}/{other.object_id}").json()["version"] == 1


def test_two_writers_create_one_edition_and_keep_old_evidence(document, pg, store, tmp_path):
    client, v, src = document
    note = cite(pg, src, 0)
    path = BASE + "/" + str(v.object_id)

    def stage(raw):
        res = client.post(path + "/attachments", content=raw, headers=BINARY)
        assert res.status_code == 200, res.text
        return {"expected_version": 1, "attachment": res.json()["attachment"]}

    same = client.post(path + "/versions", json=stage((tmp_path / "edition.txt").read_bytes()))
    assert same.json()["action"] == "unchanged"
    old = client.get(f"/api/v1/records/atm:{note.record_id}").json()["sources"]
    updates = [stage(b"Different edition A."), stage(b"Different edition B.")]
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda body: client.post(path + "/versions", json=body), updates))
    assert sorted(r.status_code for r in results) == [200, 409], [r.text for r in results]
    winner = next((body, r) for body, r in zip(updates, results) if r.status_code == 200)
    assert client.post(path + "/versions", json=winner[0]).json() == winner[1].json()
    assert pg.execute(
        "SELECT array_agg(n ORDER BY n) FROM object_version WHERE object_id=%s", (v.object_id,)
    ).fetchone() == ([1, 2],)
    assert client.get(path).json()["version"] == 2
    # version 1 has no copy, so version 2 cannot follow it in the store: it lies in the uploads folder (lit-1)
    kept = pg.execute("SELECT path FROM object_path WHERE object_id=%s AND path LIKE %s",
                      (v.object_id, objects.UPLOADS + "/%")).fetchall()
    assert len(kept) == 1
    assert (tmp_path / kept[0][0]).read_bytes() in (b"Different edition A.", b"Different edition B.")
    assert pg.execute(
        "SELECT count(*) FROM review_item WHERE reason='source_changed' AND atom_revision_id=%s", (note.revision_id,)
    ).fetchone() == (1,)
    assert client.get(f"/api/v1/records/atm:{note.record_id}").json()["sources"] == old
    assert old[0]["prefix"] == src["prefix"] and old[0]["object_version"] == 1
    assert client.get(f"{path}/revisions/{note.revision_id}/candidates").json() == {"version": 2, "items": [None]}
    before = {"expected_version": 2, "action": "archive"}
    preview = client.post(path + "/preference", json=before).json()
    assert not preview["allowed"] and preview["revisions"] == 1
    assert client.post(path + "/preference", json={**before, "fingerprint": preview["fingerprint"]}).status_code == 409
    remote = {"expected_version": 2, "action": "remote", "url": "doi:10.1234/edition"}
    preview = client.post(path + "/preference", json=remote).json()
    assert preview["allowed"] and "bytes_freed" not in preview and client.get(path).json()["url"] is None
    client.post(path + "/preference", json={**remote, "fingerprint": preview["fingerprint"]}).raise_for_status()
    assert client.get(path).json()["url"] == "https://doi.org/10.1234/edition"
    assert client.get(f"/api/v1/records/atm:{note.record_id}").json()["sources"] == old


@pytest.mark.parametrize("mode", ["deny", "read"])
def test_catalyst_rule_does_not_limit_the_person(document, pg, mode):
    from amemo import crystals

    client, v, src = document
    cite(pg, src, 0)
    chosen = "/api/v1/rights"
    version = client.get(chosen, params={"who": "catalyst"}).json()["version"]
    main = str(crystals.main_id(pg))
    client.put(chosen, json={"version": version, "who": "catalyst", "crystal": main, "mode": mode}).raise_for_status()
    path = f"{BASE}/{v.object_id}"
    listed = client.get(BASE).json()["items"]
    assert [item["id"] for item in listed] == [str(v.object_id)]
    doc = client.get(path).json()
    assert doc["count"] == 1 and doc["manage"]
    staged = client.post(path + "/attachments", content=b"New edition", headers=BINARY)
    assert staged.status_code == 200, staged.text
    body = {"expected_version": 1, "attachment": staged.json()["attachment"]}
    replaced = client.post(path + "/versions", json=body)
    assert replaced.status_code == 200 and replaced.json()["version"] == 2
