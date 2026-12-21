from concurrent.futures import ThreadPoolExecutor

import pytest

from amemo import documents, objects, records
from amemo.catalyst.dispatch import Refused

BASE = "/api/v1/documents"


def test_duplicate_is_a_noop_but_lost_update_is_a_conflict():
    assert documents.version_action(2, 2, "a", "a") == "unchanged"
    assert documents.version_action(2, 2, "a", "b") == "append"
    with pytest.raises(Refused, match="version_conflict"):
        documents.version_action(1, 2, "a", "b")


@pytest.fixture
def document(serve, pg, store, tmp_path):
    client = serve()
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
    assert client.get(BASE).json()["items"] == [doc]
    graph = client.get(path + "/graph").json()
    assert {a["id"] for a in graph["items"]} == visible and graph["edges"] == []
    assert client.get(path + "/atoms").json() == {"items": graph["items"], "next": None}
    assert str(hidden.record_id) not in str(graph)
    assert client.post(path + "/attachments", content=b"new bytes").status_code == 403
    assert client.post(path + "/preference", json={"action": "archive", "expected_version": 1}).status_code == 403


def test_two_writers_create_one_edition_and_keep_old_evidence(document, pg, store):
    client, v, src = document
    note = cite(pg, src, 0)
    path = BASE + "/" + str(v.object_id)

    def stage(raw):
        res = client.post(path + "/attachments", content=raw)
        assert res.status_code == 200, res.text
        return {"expected_version": 1, "attachment": res.json()["attachment"]}

    same = client.post(path + "/versions", json=stage(store.content(v.object_id, 1).read_bytes()))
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
    assert preview["allowed"] and preview["bytes_freed"] == 0 and client.get(path).json()["url"] is None
    client.post(path + "/preference", json={**remote, "fingerprint": preview["fingerprint"]}).raise_for_status()
    assert client.get(path).json()["url"] == "https://doi.org/10.1234/edition"
    assert client.get(f"/api/v1/records/atm:{note.record_id}").json()["sources"] == old
