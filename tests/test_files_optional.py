"""A record whose file is not sent (literature 10.5, 10.7; plan part lit-29): the server takes it with a file version
without bytes, the other member gets it with an honest state of the file, and nothing about the file leaves by
itself. П4.13, П10.13, П10.26, П10.28, the main road of П10.1 with the service, and the reading of lit-3 (an older
server). The tests run only in CI."""
import hashlib

import pytest

from amemo import objects, records, sync
from sync_support import doc
from test_service_write import V1
from test_team_service import auth

pytest_plugins = ["test_team_service", "sync_support"]

TEXT = "# Протокол\n\n## Пункт\n\nОпора выдержала нагрузку.\n"


def cite(member, name="протокол.md", text=TEXT):
    """A file in the documents folder of the member (in place, no copy) and a personal record citing it."""
    (member.docs / name).write_text(text, encoding="utf-8")
    version = objects.ingest(member.conn, member.store, member.docs, name, agent=member.agent)
    record = records.commit(member.conn, [records.Item("atom", {**doc("Опора"), "sources": [
        {"object": f"obj:{version.object_id}", "object_version": 1, "digest": version.digest,
         "quote": "Опора выдержала нагрузку."}]})], agent=member.agent).revisions[0].record_id
    return record, version


def publish(member, record, files=None):
    """As the window will do with the box of lit-31: the preview with the choice, then the click with its digest."""
    refs = [f"atm:{record}"]
    preview = sync.publish_preview(member.conn, member.name, refs, files=files)
    return preview, sync.publish(member.conn, member.name, refs, with_links=False, agent=member.agent,
                                 digest=preview["digest"], files=files)


def objects_sent(member) -> list[dict]:
    return [o for s in member.transport.sent if s["path"].endswith("/sync/push")
            for u in s["json"]["units"] for o in u["objects"]]


# --- the main road: the box off, the record goes, the bytes stay ---

def test_a_record_whose_file_is_not_sent_arrives_with_an_honest_state_and_no_bytes_leave(two):
    a, b, server, http, world = two["a"], two["b"], two["server"], two["http"], two["world"]
    record, version = cite(a)
    preview, _ = publish(a, record, files={version.digest: False})
    assert [f["send"] for i in preview["outgoing"] for f in i["files"]] == [False]
    # П10.28: the choice is written by the publication itself and survives a restart before the sending
    assert a.conn.execute("SELECT send FROM cloud_file WHERE digest = %s", (version.digest,)).fetchone() == (False,)
    a.exchange()
    assert not [s for s in a.transport.sent if s["method"] == "PUT" and "/sync/objects/" in s["path"]]   # no bytes
    [wire] = objects_sent(a)
    assert wire["versions"][0]["stored"] is False and wire["versions"][0]["digest"] == version.digest
    assert server.execute("SELECT sent_by FROM sync_file WHERE digest = %s", (version.digest,)).fetchone() == (None,)
    assert server.execute("SELECT need FROM sync_need").fetchall() == [("files_optional",)]
    # П10.13: the bytes are asked for once and the answer says why, not a store error
    got = http.get(f"{V1}/sync/objects/{version.digest}", headers=auth(world, "reader"))
    assert got.status_code == 404 and got.json()["code"] == "not_sent"
    b.exchange()
    assert b.conn.execute("SELECT count(*) FROM atom WHERE id = %s", (record,)).fetchone() == (1,)
    assert b.conn.execute("SELECT stored FROM cloud_file WHERE digest = %s", (version.digest,)).fetchone() == (False,)
    assert not [s for s in b.transport.sent if "/sync/objects/" in s["path"]]   # nothing asked for by itself


def split(conn, root):
    """The versions a full backup must hold and the ones it may leave outside, as backup.snapshot reads them."""
    from amemo import backup
    from amemo.ocfl_store import ObjectStore
    store = ObjectStore(root) if (root / "0=ocfl_1.1").is_file() else None
    kept, outside, _ = backup._split_versions(conn, store, backup._file_versions(conn))
    return [{v["digest"] for v in part} for part in backup._required(conn, store, kept, outside)]


def test_a_file_not_sent_leaves_the_full_backup_of_the_server_and_the_member_possible(two, tmp_path):
    """A version without bytes is outside the snapshot on the server and on the member who got it, not a copy that
    must be there (reading copies-send-1): the snapshot does not fail for good."""
    a, b, server = two["a"], two["b"], two["server"]
    record, version = cite(a)
    publish(a, record, files={version.digest: False})
    a.exchange()
    b.exchange()
    for conn, root in ((server, tmp_path / "objects"), (b.conn, b.store.root)):
        kept, outside = split(conn, root)
        assert version.digest not in kept and version.digest in outside


def test_a_file_sent_with_its_bytes_is_stored_and_says_so(two):
    a, b, server = two["a"], two["b"], two["server"]
    record, version = cite(a, "акт.md", "# Акт\n\n## Пункт\n\nАкт подписан.\n")
    publish(a, record, files={version.digest: True})
    a.exchange()
    assert [s["method"] for s in a.transport.sent if "/sync/objects/" in s["path"]] == ["PUT"]
    assert server.execute("SELECT sent_by IS NOT NULL FROM sync_file WHERE digest = %s",
                          (version.digest,)).fetchone() == (True,)
    assert server.execute("SELECT count(*) FROM sync_need").fetchone() == (0,)
    b.exchange()
    assert b.conn.execute("SELECT stored FROM cloud_file WHERE digest = %s", (version.digest,)).fetchone() == (True,)


def test_the_record_of_the_server_names_the_file_of_a_source_while_the_server_holds_it(two):
    """people-network-11: a reader who keeps the crystal in brief has the page of the record alone; the digest at the
    source is the address of the file there. Taken back — no address, the name stays."""
    from amemo import api
    a, http, reader = two["a"], two["http"], auth(two["world"], "reader")
    record, version = cite(a)
    publish(a, record, files={version.digest: True})
    a.exchange()

    def source():
        [one] = http.get(f"{V1}/records/atm:{record}", headers=reader).json()["sources"]
        return one
    assert source()["digest"] == version.digest and source()["object_name"] == "протокол.md"
    got = http.get(f"{V1}/sync/objects/{source()['digest']}", headers=reader)
    assert got.status_code == 200 and got.content == TEXT.encode()
    assert "digest" not in api.record(a.conn, f"atm:{record}")["sources"][0]     # at home the file opens as before
    sync.take_back(a.conn, a.name, version.digest, store=a.store)
    assert "digest" not in source() and source()["object_name"] == "протокол.md"


def test_a_picture_of_a_note_comes_to_the_other_member_with_the_exchange(two):
    """A picture is an attachment, no source names it: the server gives it all the same, and only of its own notes."""
    a, b, http, world = two["a"], two["b"], two["http"], two["world"]
    data = b"\x89PNG picture of the mast"
    (a.docs / "мачта.png").write_bytes(data)
    picture = objects.store_file(a.conn, a.store, a.docs / "мачта.png", "мачта.png", agent=a.agent)
    note = {**doc("Мачта"), "attachments": [{"object": f"obj:{picture.object_id}", "object_version": picture.n}]}
    record = a.write(note, crystal=a.personal)["records"][0]["record_id"]
    assert http.get(f"{V1}/sync/objects/{picture.digest}", headers=auth(world, "reader")).status_code == 404
    publish(a, record)
    a.exchange()
    got = http.get(f"{V1}/sync/objects/{picture.digest}", headers=auth(world, "reader"))
    assert got.status_code == 200 and got.content == data
    b.exchange()
    [(oid, n)] = b.conn.execute("SELECT object_id, n FROM object_version WHERE digest = %s",
                                (picture.digest,)).fetchall()
    assert b.store.content(oid, n).read_bytes() == data


# --- a file not here: a new server takes the record without it; an older one waits (reading of lit-3) ---

def test_a_file_gone_before_the_sending_goes_without_bytes_to_a_new_server(two):
    a, server = two["a"], two["server"]
    record, version = cite(a)
    publish(a, record, files={version.digest: True})
    (a.docs / "протокол.md").unlink()
    a.exchange()
    assert sync.get(a.conn, "team").state != "conflict"
    [wire] = objects_sent(a)
    assert wire["versions"][0]["stored"] is False
    assert server.execute("SELECT count(*) FROM atom WHERE id = %s", (record,)).fetchone() == (1,)


def older_server(member):
    """The state as a server of 0.1.0a18 gives it: no files_optional."""
    def rewrite(method, path, answer):
        if method == "GET" and path.endswith("/sync/state"):
            import json
            state = json.loads(answer.body)
            state["features"] = [f for f in state.get("features") or [] if f != "files_optional"]
            return sync.Answer(answer.status, json.dumps(state).encode(), "application/json")
        return answer
    member.transport.rewrite = rewrite
    member.exchange()                                # the preview reads what the last exchange learned of the server


def test_an_older_server_gets_no_unit_whose_file_is_not_here_until_the_file_is_back(two):
    a, server = two["a"], two["server"]
    older_server(a)
    record, version = cite(a)
    publish(a, record)
    (a.docs / "протокол.md").unlink()
    a.exchange()
    assert not objects_sent(a)
    state, reason = a.conn.execute("SELECT state, reason FROM sync_outbox WHERE %s = ANY(records)",
                                   (record,)).fetchone()
    assert state == "unsent" and reason["issues"][0]["code"] == "file_not_here"
    assert "протокол.md" in reason["issues"][0]["message"]
    (a.docs / "протокол.md").write_text(TEXT, encoding="utf-8")
    a.exchange()
    assert a.conn.execute("SELECT state FROM sync_outbox WHERE %s = ANY(records)", (record,)).fetchone() == \
        ("accepted",)
    assert server.execute("SELECT count(*) FROM atom WHERE id = %s", (record,)).fetchone() == (1,)


def test_an_older_server_refuses_nothing_for_a_changed_file_it_is_named_to_cite_again(two):
    a = two["a"]
    older_server(a)
    record, version = cite(a)
    publish(a, record)
    (a.docs / "протокол.md").write_text(TEXT + "\nДописано позже.\n", encoding="utf-8")
    a.exchange()
    reason = a.conn.execute("SELECT reason FROM sync_outbox WHERE %s = ANY(records)", (record,)).fetchone()[0]
    assert reason["issues"][0]["code"] in ("file_changed", "file_not_here")


def test_a_choice_not_to_send_does_not_go_to_an_older_server(two):
    a = two["a"]
    older_server(a)
    record, version = cite(a)
    # the click itself is refused with the reason, before anything waits in the outbox (outgoing.batch)
    with pytest.raises(sync.SyncError) as refused:
        publish(a, record, files={version.digest: False})
    assert refused.value.code == "server_too_old"
    a.exchange()
    assert not objects_sent(a)
    assert a.conn.execute("SELECT count(*) FROM sync_outbox WHERE %s = ANY(records)", (record,)).fetchone() == (0,)


# --- П4.13, П10.26 ---

def test_p4_13_the_state_names_files_optional_beside_cards(two):
    features = two["http"].get(f"{V1}/sync/state", params={"features": "cards,files_optional"},
                               headers=auth(two["world"], "reader")).json()["features"]
    assert {"cards", "files_optional"} <= set(features) and len(features) == len(set(features))


def test_p10_26_pages_and_stored_go_only_to_a_client_that_named_files_optional(two):
    a, http, world = two["a"], two["http"], two["world"]
    record, version = cite(a, "лист.md", "# Лист\n\n## Пункт\n\nЛист один.\n")
    publish(a, record, files={version.digest: True})
    a.exchange()

    def versions(features):
        params = {"features": features} if features else {}
        page = http.get(f"{V1}/sync/changes", params=params, headers=auth(world, "reader")).json()
        return [v for d in page["documents"] if d["type"] == "object" for v in d["versions"]]

    assert all("stored" not in v and "pages" not in v for v in versions(None))
    assert all("stored" not in v for v in versions("cards"))
    assert [v["stored"] for v in versions("cards,files_optional")] == [True]


def test_a_version_without_bytes_and_without_its_size_is_refused(two):
    from amemo.ids import uuid7
    from test_sync_server import body
    http, world, server = two["http"], two["world"], two["server"]
    oid, digest = uuid7(), "sha256:" + hashlib.sha256(b"x").hexdigest()
    rec = {"id": str(uuid7()), "revision": str(uuid7()), "n": 1,
           "payload": {**doc("Без размера"), "sources": [{"object": f"obj:{oid}", "object_version": 1,
                                                         "digest": digest, "quote": "x"}]}}
    unit = {"id": str(uuid7()), "records": [rec], "links": [],
            "objects": [{"id": str(oid), "kind": "file", "original_name": "x.md",
                         "versions": [{"n": 1, "digest": digest, "stored": False}]}]}
    got = http.post(f"{V1}/sync/push", json=body(server, unit), headers=auth(world, "member"))
    assert got.status_code == 400 and got.json()["code"] == "bad_request"


def test_a_record_without_its_file_leaves_a_file_sent_before_the_update_with_every_member(two):
    """A file sent to a server of 0.1.0a18 has no row of sync_file. Another member's record without the file, under
    another object id and the same digest, does not mark it as never sent (reading copies-send-3)."""
    a, b, server, http, world = two["a"], two["b"], two["server"], two["http"], two["world"]
    record, version = cite(a)
    publish(a, record, files={version.digest: True})
    a.exchange()
    server.execute("DELETE FROM sync_file WHERE digest = %s", (version.digest,))      # as 0.1.0a18 left it
    mine, same = cite(b, "мой протокол.md")
    assert same.digest == version.digest and same.object_id != version.object_id
    publish(b, mine, files={same.digest: False})
    b.exchange()
    assert server.execute("SELECT count(*) FROM atom WHERE id = %s", (mine,)).fetchone() == (1,)
    assert server.execute("SELECT count(*) FROM sync_file WHERE digest = %s", (version.digest,)).fetchone() == (0,)
    got = http.get(f"{V1}/sync/objects/{version.digest}", headers=auth(world, "reader"))
    assert got.status_code == 200 and got.content == TEXT.encode("utf-8")


def test_a_file_that_could_not_be_read_is_named_and_goes_with_the_next_record_that_cites_it(two):
    """Reading copies-send-4: the unit says which file it left behind, and bytes that come later with another record
    citing the same version are kept, so the members get the file after all."""
    a, server, http, world = two["a"], two["server"], two["http"], two["world"]
    record, version = cite(a)
    publish(a, record, files={version.digest: True})
    (a.docs / "протокол.md").unlink()
    a.exchange()
    state, reason = a.conn.execute("SELECT state, reason FROM sync_outbox WHERE %s = ANY(records)",
                                   (record,)).fetchone()
    assert state == "accepted" and reason["issues"][0]["code"] == "file_left_here"
    assert "протокол.md" in reason["issues"][0]["message"]
    # reading copies-files-4: the author is told, in the list and on the page of the record
    [mark] = [r for r in sync.record_states(a.conn, a.crystal) if r["ref"] == f"atm:{record}"]
    assert (mark["state"], mark["reason"]) == ("file_left", "протокол.md")
    (a.docs / "протокол.md").write_text(TEXT, encoding="utf-8")
    second = records.commit(a.conn, [records.Item("atom", {**doc("Опора, второй акт"), "sources": [
        {"object": f"obj:{version.object_id}", "object_version": 1, "digest": version.digest,
         "quote": "Опора выдержала нагрузку."}]})], agent=a.agent).revisions[0].record_id
    publish(a, second, files={version.digest: True})
    a.exchange()
    assert server.execute("SELECT sent_by IS NOT NULL FROM sync_file WHERE digest = %s",
                          (version.digest,)).fetchone() == (True,)
    got = http.get(f"{V1}/sync/objects/{version.digest}", headers=auth(world, "reader"))
    assert got.status_code == 200 and got.content == TEXT.encode("utf-8")
    a.conn.execute("INSERT INTO cloud_file (remote, digest, stored) SELECT id, %s, true FROM remote WHERE name = %s "
                   "ON CONFLICT (remote, digest) DO UPDATE SET stored = true", (version.digest, a.name))
    assert f"atm:{record}" not in {r["ref"] for r in sync.record_states(a.conn, a.crystal)}   # the server holds it


def test_the_files_of_a_unit_are_read_one_at_a_time_just_before_each_sending(two, monkeypatch):
    """Reading copies-send-5: a unit with many large files does not hold all of them in memory before the first PUT."""
    import pathlib
    a = two["a"]
    names = ["первый акт.md", "второй акт.md"]
    sources, ticks = [], {}
    for i, name in enumerate(names):
        (a.docs / name).write_text(f"# Акт {i}\n\n## Пункт\n\nАкт {i} подписан.\n", encoding="utf-8")
        v = objects.ingest(a.conn, a.store, a.docs, name, agent=a.agent)
        ticks[v.digest] = True
        sources.append({"object": f"obj:{v.object_id}", "object_version": 1, "digest": v.digest,
                        "quote": f"Акт {i} подписан."})
    record = records.commit(a.conn, [records.Item("atom", {**doc("Два акта"), "sources": sources})],
                            agent=a.agent).revisions[0].record_id
    publish(a, record, files=ticks)
    events = []
    real_read, real_request = pathlib.Path.read_bytes, a.transport.request

    def read(self):
        if self.name in names:
            events.append(("read", self.name))
        return real_read(self)

    def request(method, path, **kw):
        if method == "PUT" and "/sync/objects/" in path:
            events.append(("PUT", path))
        return real_request(method, path, **kw)
    monkeypatch.setattr(pathlib.Path, "read_bytes", read)
    monkeypatch.setattr(a.transport, "request", request)
    a.exchange()
    puts = [i for i, e in enumerate(events) if e[0] == "PUT"]
    assert len(puts) == 2
    assert len({e[1] for e in events[:puts[0]]}) == 1                  # one file read before the first sending


@pytest.mark.parametrize("order", ["ticked_then_not", "sent_before_the_update", "not_then_ticked", "taken_back"])
def test_read8_copies_files_1_one_file_under_two_objects_leaves_the_server_snapshot_possible(two, tmp_path, order):
    """Two members cite one file under two objects; only one object holds the bytes on the server. The full snapshot
    keeps the other version outside: its bytes are in the snapshot under the first object (reading copies-files-1)."""
    from amemo import backup
    from amemo.ocfl_store import ObjectStore
    a, b, server = two["a"], two["b"], two["server"]
    record, version = cite(a)
    publish(a, record, files={version.digest: order != "not_then_ticked"})
    a.exchange()
    if order == "sent_before_the_update":
        server.execute("DELETE FROM sync_file WHERE digest = %s", (version.digest,))
    mine, same = cite(b, "мой протокол.md")
    assert same.digest == version.digest and same.object_id != version.object_id
    publish(b, mine, files={same.digest: order not in ("ticked_then_not", "sent_before_the_update")})
    b.exchange()
    if order == "taken_back":
        sync.take_back(a.conn, a.name, version.digest, store=a.store)
    root = tmp_path / "objects"
    store = ObjectStore(root)
    versions = [v for v in backup._file_versions(server) if v["digest"] == version.digest]
    assert len(versions) == 2
    kept, outside, missing = backup._split_versions(server, store, backup._file_versions(server), store)
    kept, outside = backup._required(server, store, kept, outside)
    backup._check_store(root, kept, "snapshot")                  # no «no version 1 of the object»
    assert len([v for v in kept if v["digest"] == version.digest]) == 1
    assert len([v for v in outside if v["digest"] == version.digest]) == 1
    assert version.digest not in {v["digest"] for v in missing}
