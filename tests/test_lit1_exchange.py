"""Починки обмена по рецензии lit-1: своя копия у полученного файла, только свои байты уходят, частные редакции не
спрашиваются, публикация без файла отказывает до переноса, версия 2 нового объекта доходит до сервера. Тесты идут
только в CI."""
import hashlib

import pytest

from amemo import objects, sync
from amemo.ids import uuid7
from sync_support import doc, publish

pytest_plugins = ["test_team_service", "sync_support"]


def digest_of(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def edited_twice(member, name="отчёт.md") -> tuple[objects.Version, objects.Version, bytes]:
    """Файл процитирован, изменён на месте и процитирован снова: у версии 1 байтов больше нигде нет."""
    file = member.docs / name
    first = b"# First\n\nOne.\n"
    file.write_bytes(first)
    v1 = objects.ingest(member.conn, member.store, member.docs, name, agent=member.agent)
    file.write_bytes(b"# Second\n\nTwo.\n")
    v2 = objects.ingest(member.conn, member.store, member.docs, name, agent=member.agent)
    assert (v1.n, v2.n, v1.object_id) == (1, 2, v2.object_id)
    return v1, v2, first


def citing(member, version) -> str:
    result = member.write(doc(f"Документ {version.n}", sources=[
        {"object": version.ref, "object_version": version.n, "digest": version.digest}]), crystal=None)
    return str(result["records"][0]["record_id"])


# --- paths-4 и lost-7: версия 2 доходит, версия 1 не спрашивается ---

def test_a_record_citing_version_2_reaches_the_server_and_version_1_is_never_asked(two):
    a, server = two["a"], two["server"]
    v1, v2, _ = edited_twice(a)
    publish(a, [citing(a, v2)])
    a.exchange()
    assert a.conn.execute("SELECT count(*) FROM sync_outbox WHERE state IN ('unsent', 'sent', 'rejected')"
                          ).fetchone()[0] == 0
    assert server.execute("SELECT n FROM object_version WHERE digest = %s", (v2.digest,)).fetchall() == [(2,)]
    a.exchange()
    assert a.conn.execute("SELECT count(*) FROM sync_fetch WHERE digest = %s", (v1.digest,)).fetchone()[0] == 0
    assert not any(v1.digest in s["path"] for s in a.transport.sent)


# --- lost-8: публикация с ушедшим файлом отказывает до переноса ---

def test_publishing_a_record_whose_file_is_gone_is_refused_before_anything_moves(two):
    a = two["a"]
    v1, _, _ = edited_twice(a, "старое.md")
    record = citing(a, v1)
    refs = [f"atm:{record}"]
    files = {v1.digest: True}                      # the tick «Отправить файл» is on (lit-31): the bytes are asked for
    preview = sync.publish_preview(a.conn, a.name, refs, files=files)
    with pytest.raises(sync.SyncError) as e:
        sync.publish(a.conn, a.name, refs, with_links=False, agent=a.agent, digest=preview["digest"], store=a.store,
                     files=files)
    assert e.value.code == "file_missing" and "старое.md" in str(e.value)
    assert a.conn.execute("SELECT crystal FROM atom WHERE id = %s", (record,)).fetchone()[0] != a.crystal


# --- paths-3: байты облачного файла — только от своей родни ---

def test_the_bytes_of_a_cloud_file_are_never_taken_from_a_private_file(two):
    b = two["b"]
    r = sync.get(b.conn, "team")
    (b.docs / "личное.md").write_bytes(b"# Mine\n\nPrivate.\n")
    private = objects.ingest(b.conn, b.store, b.docs, "личное.md", agent=b.agent)
    cloud = uuid7()
    b.conn.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'file', 'x.md', now())",
                   (cloud,))
    b.conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                   "VALUES (%s, 'file', 1, %s, %s, now())", (cloud, private.digest, (b.docs / "личное.md").stat().st_size))
    b.conn.execute("INSERT INTO sync_object (object_id, remote, origin) VALUES (%s, %s, 'pulled')", (cloud, r.id))
    assert objects.locate(b.conn, b.store, cloud, 1) is not None                 # без ограничения — нашёлся бы
    with pytest.raises(objects.NotHere):
        objects.locate(b.conn, b.store, cloud, 1, among=sync._kin(b.conn, cloud, private.digest, r.id))


# --- lost-1: полученный файл получает свою копию и из копии родни ---

def test_a_received_file_gets_its_own_copy_also_from_a_kins_copy(two, tmp_path):
    b = two["b"]
    r = sync.get(b.conn, "team")
    data = b"# Shared\n\nSame bytes.\n"
    src = tmp_path / "shared.md"
    src.write_bytes(data)
    pa, pb = uuid7(), uuid7()
    for oid in (pa, pb):
        b.conn.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'file', 'shared.md', now())",
                       (oid,))
        b.conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                       "VALUES (%s, 'file', 1, %s, %s, now())", (oid, digest_of(data), len(data)))
        b.conn.execute("INSERT INTO sync_object (object_id, remote, origin) VALUES (%s, %s, 'pulled')", (oid, r.id))
    b.store.init(create=True)
    b.store.add_version(pa, 1, src, "shared.md", digest_of(data), user="person:bella", message="PA came first")
    sync.fetch_files(b.conn, r, b.transport, b.store)
    assert objects._copy_file(b.store, pb, 1, digest_of(data)) is not None
    assert objects.locate(b.conn, b.store, pb, 1, among=[]).read_bytes() == data   # без родни — своя копия


# --- lost-12, readers-13: личная копия ждёт файла, который обмен ещё не принёс ---

def test_a_personal_copy_waits_for_a_file_that_the_exchange_has_not_brought(two):
    from amemo import api
    b = two["b"]
    r = sync.get(b.conn, "team")
    data = b"# Cloud\n\nNot here yet.\n"
    cloud = uuid7()
    b.conn.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'file', 'облако.md', now())",
                   (cloud,))
    b.conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                   "VALUES (%s, 'file', 1, %s, %s, now())", (cloud, digest_of(data), len(data)))
    b.conn.execute("INSERT INTO sync_object (object_id, remote, origin) VALUES (%s, %s, 'pulled')", (cloud, r.id))
    payload = {"kind": "note", "sources": [{"object": f"obj:{cloud}", "object_version": 1, "digest": digest_of(data)}]}
    with pytest.raises(api.Conflict) as e:
        api._files_arrived(b.conn, b.store, "atm:x", payload)
    assert e.value.code == "copy_file_missing"
    (b.docs / "облако.md").write_bytes(data)                                    # обмен принёс файл
    b.store.init(create=True)
    b.store.add_version(cloud, 1, b.docs / "облако.md", "облако.md", digest_of(data), user=b.agent, message="fetched")
    api._files_arrived(b.conn, b.store, "atm:x", payload)


# --- second reading r2-sync-2: a version kept in «Загрузки» is not kept again at every exchange ---

def test_a_version_out_of_row_is_kept_in_uploads_once(two, tmp_path):
    b = two["b"]
    r = sync.get(b.conn, "team")
    data = b"# Shared\n\nSecond edition elsewhere.\n"
    src = tmp_path / "shared.md"
    src.write_bytes(data)
    pa, pb = uuid7(), uuid7()
    for oid, n in ((pa, 1), (pb, 2)):
        b.conn.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'file', 'shared.md', now())",
                       (oid,))
        b.conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                       "VALUES (%s, 'file', %s, %s, %s, now())", (oid, n, digest_of(data), len(data)))
        b.conn.execute("INSERT INTO sync_object (object_id, remote, origin) VALUES (%s, %s, 'pulled')", (oid, r.id))
    b.store.init(create=True)
    b.store.add_version(pa, 1, src, "shared.md", digest_of(data), user="person:bella", message="PA came first")
    sync.fetch_files(b.conn, r, b.transport, b.store)
    assert sync.fetch_files(b.conn, r, b.transport, b.store) == 0
    assert sync.fetch_files(b.conn, r, b.transport, b.store) == 0
    uploads = b.docs / objects.UPLOADS
    assert [f.name for f in uploads.iterdir()] == ["shared.md"]
    assert b.conn.execute("SELECT count(*) FROM object_path WHERE object_id = %s", (pb,)).fetchone()[0] == 1


# --- second reading r2-objects-1: to_uploads takes the file it kept before ---

def test_to_uploads_takes_the_file_it_kept_before(two, tmp_path):
    b = two["b"]
    data = b"# Kept\n\nOnce.\n"
    src = tmp_path / "kept.md"
    src.write_bytes(data)
    oid = uuid7()
    b.conn.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'file', 'kept.md', now())",
                   (oid,))
    keys = []
    for _ in range(2):
        with b.conn.transaction():
            at = objects._lock(b.conn)
            keys.append(objects.to_uploads(b.conn, b.docs, oid, src, "kept.md", digest_of(data), at))
    assert keys == [f"{objects.UPLOADS}/kept.md"] * 2
    assert [f.name for f in (b.docs / objects.UPLOADS).iterdir()] == ["kept.md"]


# --- copies-files-2: «Вести свою версию» does not wait for the file of a document, the exchange never brings it ---

def test_an_own_version_of_a_record_citing_a_document_is_made_without_its_file(two):
    import shutil

    from amemo.versions import actions
    a, b = two["a"], two["b"]
    (a.docs / "облачный.md").write_bytes(b"# Cloud\n\nText of the file.\n")
    made = a.write(doc("Облачная с файлом", sources=[{"path": "облачный.md"}]))
    cloud = made["records"][0]["record_id"]
    a.exchange()
    b.exchange()
    oid, digest = b.conn.execute(
        "SELECT v.object_id, v.digest FROM object_version v JOIN sync_object so ON so.object_id = v.object_id "
        "AND so.origin = 'pulled' WHERE v.digest IS NOT NULL").fetchone()
    shutil.rmtree(b.store.object_dir(oid), ignore_errors=True)          # the file has not come yet
    b.conn.execute("DELETE FROM object_text WHERE digest = %s", (digest,))
    assert objects.file_state(b.conn, b.store, oid, 1) == "not_found"
    assert not sync.brings(b.conn, oid, 1)                             # cited by a source: never fetched (lit-31)
    assert actions.own(b.conn, f"atm:{cloud}", {}, agent=b.agent, objects=b.store)["created"] is True


# --- second reading r2-tests-pass-without-repair: paths-3 through a real push ---

def _cloud_file_without_its_copy(a, name="доклад.md"):
    """A cloud record cites a file (its team copy T); the copy then goes. Returns (record id, T, bytes, digest)."""
    import shutil
    data = f"# {name}\n\nBytes of the cloud file.\n".encode()
    (a.docs / name).write_bytes(data)
    made = a.write(doc("Облачная запись с файлом", sources=[{"path": name}]))
    record = made["records"][0]["record_id"]
    (a.docs / name).unlink()
    t = a.conn.execute("SELECT object_id FROM object_version WHERE digest = %s", (digest_of(data),)).fetchone()[0]
    shutil.rmtree(a.store.object_dir(t), ignore_errors=True)     # a cloud record keeps the place, not a copy (lit-3)
    return record, t, data, digest_of(data)


def test_push_never_sends_the_bytes_of_a_private_file_with_the_same_digest(two):
    a = two["a"]
    _, _, data, digest = _cloud_file_without_its_copy(a)
    private = uuid7()                                   # another object of this computer with the same bytes
    a.conn.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'file', 'личное.md', now())",
                   (private,))
    a.conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                   "VALUES (%s, 'file', 1, %s, %s, now())", (private, digest, len(data)))
    a.conn.execute("INSERT INTO object_path (path, object_id, added_at) VALUES ('личное.md', %s, now())", (private,))
    (a.docs / "личное.md").write_bytes(data)
    a.exchange()
    assert not [s for s in a.transport.sent if s["method"] == "PUT" and digest in s["path"]]


# --- paths-2: a file that changes between locate and the read is not sent ---

def test_push_does_not_send_a_file_that_changed_after_it_was_found(two, monkeypatch):
    from pathlib import Path
    a = two["a"]
    data = b"# Changing\n\nBefore.\n"
    (a.docs / "меняется.md").write_bytes(data)
    a.write(doc("Облачная, файл меняется", sources=[{"path": "меняется.md"}]))
    digest = digest_of(data)
    real = Path.read_bytes

    def changed(self):
        got = real(self)
        return got + b"changed" if got == data else got

    monkeypatch.setattr(Path, "read_bytes", changed)
    a.exchange()
    assert not [s for s in a.transport.sent if s["method"] == "PUT" and digest in s["path"]]


# --- copies-files-2 through api.personal_copy: the file of a document is not waited for ---

def test_a_personal_copy_of_a_record_citing_a_document_is_made_without_its_file(two):
    import shutil

    from amemo import api
    a, b = two["a"], two["b"]
    (a.docs / "придёт.md").write_bytes(b"# Later\n\nText.\n")
    cloud = a.write(doc("Облачная, файл придёт", sources=[{"path": "придёт.md"}]))["records"][0]["record_id"]
    a.exchange()
    b.exchange()
    oid, digest = b.conn.execute(
        "SELECT v.object_id, v.digest FROM object_version v JOIN sync_object so ON so.object_id = v.object_id "
        "AND so.origin = 'pulled' WHERE v.digest IS NOT NULL").fetchone()
    shutil.rmtree(b.store.object_dir(oid), ignore_errors=True)
    b.conn.execute("DELETE FROM object_text WHERE digest = %s", (digest,))
    assert api.personal_copy(b.conn, b.store, b.docs, f"atm:{cloud}", agent=b.agent)["created"] is True


def test_a_copy_does_not_wait_for_a_file_the_server_holds_no_bytes_of(two):
    """copies-files-2: a version sent without its bytes (stored false) is never fetched, so the copy goes on."""
    from amemo import api
    b = two["b"]
    r = sync.get(b.conn, "team")
    data = b"# Cloud\n\nNever sent.\n"
    cloud = uuid7()
    b.conn.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'file', 'облако.md', now())",
                   (cloud,))
    b.conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                   "VALUES (%s, 'file', 1, %s, %s, now())", (cloud, digest_of(data), len(data)))
    b.conn.execute("INSERT INTO sync_object (object_id, remote, origin) VALUES (%s, %s, 'pulled')", (cloud, r.id))
    payload = {"kind": "note", "sources": [{"object": f"obj:{cloud}", "object_version": 1, "digest": digest_of(data)}]}
    with pytest.raises(api.Conflict):
        api._files_arrived(b.conn, b.store, "atm:x", payload)                # the exchange still brings it
    b.conn.execute("INSERT INTO cloud_file (remote, digest, stored) VALUES (%s, %s, false)", (r.id, digest_of(data)))
    api._files_arrived(b.conn, b.store, "atm:x", payload)
