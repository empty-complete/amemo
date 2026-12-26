"""Public thought capture pins supplemental files independently of source citations."""

import contract
from amemo import api, backup, bundle, db, objects
from amemo.ocfl_store import ObjectStore
from test_capture_drafts import note, person
from test_service_4d import _upload

V1 = "/api/v1"
OWNER = "person:ann"


def test_capture_mixed_files_and_read_historical_version(serve, pg, docs, store):
    client = person(serve({"AMEMO_DOCS": str(docs)}))
    citation = _upload(client, b"# Notes\n\nTaken in the field.\n", name="reference.md").json()
    photo = _upload(client, b"photo version one", name="photo.jpg").json()
    proposal = note("Remember the field trip.", "en")[0]
    proposal["payload"]["sources"] = [{"object": f"obj:{citation['id']}", "object_version": 1,
                                       "digest": citation["versions"][0]["digest"],
                                       "selectors": [{"type": "heading", "value": "Notes"}],
                                       "quote": "Taken in the field."}]
    proposal["payload"]["attachments"] = [{"object": f"obj:{photo['id']}", "object_version": 1}]
    request = {"proposals": [proposal], "client_key": "capture-mixed-files"}
    saved = client.post(f"{V1}/submit", json=request)
    assert saved.status_code == 200, saved.text
    ref = saved.json()["records"][0]["ref"]
    replay = client.post(f"{V1}/submit", json=request)
    assert replay.json()["replayed"] and replay.json()["records"][0]["ref"] == ref

    path = f"{V1}/records/{ref}"
    view = contract.check(client.get(path), "/records/{ref}")
    digest = photo["versions"][0]["digest"]
    pin = {**proposal["payload"]["attachments"][0], "digest": digest}
    assert view["payload"]["attachments"] == [pin]
    assert view["attachments"] == [{**pin, "label": "photo.jpg", "media_type": "image/jpeg"}]
    assert [s["quote"] for s in view["sources"]] == ["Taken in the field."]
    photo_path = photo["logical_paths"][0]
    (docs / photo_path).write_bytes(b"photo version two")
    assert objects.ingest(pg, store, docs, photo_path, agent=OWNER).n == 2
    # the file changed in place and amemo keeps no copy (lit-1): version 1 is not here until its bytes come back
    assert client.get(f"{V1}/objects/{photo['id']}/versions/1/content").status_code == 404
    old = _upload(client, b"photo version one", name="original.jpg")
    old_view = contract.check(old, "/objects", "post")
    assert old_view["id"] == photo["id"] and old_view["uploaded_version"] == 1
    assert [v["n"] for v in old_view["versions"]] == [1, 2]
    assert client.get(f"{V1}/objects/{photo['id']}/versions/1/content").content == b"photo version one"

    edit = {"target": "atom", "record_id": ref[4:], "base_revision": 1,
            "payload": {**view["payload"], "attachments": []}}
    result = client.post(f"{V1}/submit", json={"proposals": [edit]})
    assert result.status_code == 200, result.text
    assert client.get(path).json()["attachments"] == []
    assert client.get(path, params={"revision": 1}).json()["attachments"] == view["attachments"]
    reverted = client.post(f"{V1}/changesets/{result.json()['changeset_id']}/revert", json={})
    assert reverted.status_code == 200, reverted.text
    assert client.get(path).json()["attachments"] == view["attachments"]


def test_bad_attachment_rejects_batch_and_can_be_retried(serve, pg, docs):
    client = person(serve({"AMEMO_DOCS": str(docs)}))
    file = _upload(client, b"local data", name="data.bin").json()
    valid = {"object": f"obj:{file['id']}", "object_version": 1}
    url = objects.web(pg, "https://example.org/reference")
    proposal = note("Data from the field.", "en")[0]
    for bad, code in [
        ({**valid, "object_version": 2}, "version_missing"),
        ({**valid, "digest": "sha256:" + "0" * 64}, "digest_mismatch"),
        ({"object": f"obj:{url.object_id}", "object_version": 1}, "version_missing"),
    ]:
        proposal["payload"]["attachments"] = [valid, bad]
        response = client.post(f"{V1}/submit", json={"client_key": "capture-invalid-files", "proposals": [proposal]})
        assert response.status_code == 422, response.text
        assert any(issue["code"] == code and issue["path"] == "attachments[1]" for issue in response.json()["issues"])
        assert pg.execute("SELECT count(*) FROM atom_revision").fetchone()[0] == 0
    proposal["payload"]["attachments"] = [valid]
    saved = client.post(f"{V1}/submit", json={"client_key": "capture-invalid-files", "proposals": [proposal]})
    assert saved.status_code == 200, saved.text


def test_attachment_only_objects_travel_with_bundle(pg, pg2, store, store2, docs, tmp_path):
    db.prepare(pg)
    db.prepare(pg2)
    for name in ("local.bin", "new.bin"):
        (docs / name).write_bytes(name.encode())
    local = objects.ingest(pg2, store2, docs, "local.bin", agent=OWNER)
    files = [objects.ingest(pg, store, docs, name, agent=OWNER) for name in ("local.bin", "new.bin")]
    proposal = note("Materials for the trip.", "en")[0]
    proposal["payload"]["attachments"] = [{"object": f"obj:{f.object_id}", "object_version": f.n} for f in files]
    selected_name = "cafe\N{COMBINING ACUTE ACCENT}.bin"
    proposal["payload"]["attachments"][0]["name"] = selected_name
    ref = api.submit(pg, store, docs, agent=OWNER, proposals=[proposal])["records"][0]["ref"]
    folder = tmp_path / "export"
    manifest = bundle.export(pg, store=store, folder=folder, selection=bundle.Selection(), with_files=True, agent=OWNER)
    assert manifest["counts"]["objects"] == 2 and manifest["counts"]["sources"] == 0
    first = bundle.import_(pg2, store2, folder, agent=OWNER)
    assert first.counts["objects"] == 1 and first.counts["created"] == 1
    view = api.record(pg2, ref)
    assert view["sources"] == []
    assert [a["object"] for a in view["attachments"]] == [f"obj:{local.object_id}", f"obj:{files[1].object_id}"]
    assert [a["label"] for a in view["attachments"]] == [selected_name, "new.bin"]
    # local.bin lies in the documents folder of the second base without a copy; new.bin came with the bundle and is
    # copied (lit-1)
    here = ObjectStore(store2.root, docs)
    for attachment, expected in zip(view["attachments"], (b"local.bin", b"new.bin"), strict=True):
        content = objects.locate(pg2, here, attachment["object"][4:], attachment["object_version"])
        assert content.read_bytes() == expected
    assert store2.head(files[1].object_id) == 1
    assert bundle.import_(pg2, store2, folder, agent=OWNER).counts["unchanged"] == 1


def test_snapshot_restores_attachment_content_and_revision(pgdb, docs, store, tmp_path):
    source_dsn, restored_dsn = pgdb(), pgdb()
    (docs / "scan.bin").write_bytes(b"field scan")
    with db.connect(source_dsn) as source:
        db.prepare(source)
        scan = objects.ingest(source, store, docs, "scan.bin", agent=OWNER)
        proposal = note("From the field.", "en")[0]
        proposal["payload"]["attachments"] = [{"object": f"obj:{scan.object_id}", "object_version": scan.n}]
        ref = api.submit(source, store, docs, agent=OWNER, proposals=[proposal])["records"][0]["ref"]
        expected = api.record(source, ref)["attachments"]
    snapshot = backup.snapshot(source_dsn, store.root, tmp_path / "snapshot", docs=docs)
    # the file lies in the documents folder without a copy: it stays outside the snapshot (lit-1)
    assert [v["object"] for v in snapshot["objects"]["outside"]] == [str(scan.object_id)]
    restored_store = ObjectStore(tmp_path / "restored", docs)
    backup.restore(snapshot["path"], restored_dsn, objects_root=restored_store.root)
    with db.connect(restored_dsn) as restored:
        assert api.record(restored, ref)["attachments"] == expected
        assert objects.locate(restored, restored_store, scan.object_id, scan.n).read_bytes() == b"field scan"
