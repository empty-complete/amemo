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
    preview = sync.publish_preview(a.conn, a.name, refs)
    with pytest.raises(sync.SyncError) as e:
        sync.publish(a.conn, a.name, refs, with_links=False, agent=a.agent, digest=preview["digest"], store=a.store)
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
    objects.init_store(b.conn, b.store)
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
    objects.init_store(b.conn, b.store)
    b.store.add_version(cloud, 1, b.docs / "облако.md", "облако.md", digest_of(data), user=b.agent, message="fetched")
    api._files_arrived(b.conn, b.store, "atm:x", payload)
