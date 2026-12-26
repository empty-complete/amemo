"""«Забрать файл» (lit-31, литература 10.7; П10.14): отправитель или администратор убирает байты файла с сервера,
другой участник — нет; запись остаётся. Тесты с базой идут только в CI."""
import pytest

from amemo import sync, sync_docs
from test_card_sync import _card_and_note

pytest_plugins = ["test_service_write", "test_team_service", "sync_support"]


def _sent_file(two):
    """A publishes a record with its file ticked: the server holds the bytes."""
    a = two["a"]
    _, note = _card_and_note(a)
    preview = sync.publish_preview(a.conn, a.name, [f"atm:{note}"])
    digests = {d for item in preview["outgoing"] for f in item["files"] for d in f["digests"]}
    files = {d: True for d in digests}
    preview = sync.publish_preview(a.conn, a.name, [f"atm:{note}"], files=files)
    sync.publish(a.conn, a.name, [f"atm:{note}"], with_links=False, agent=a.agent, digest=preview["digest"],
                 files=files)
    a.exchange()
    [digest] = sorted(digests)
    return note, digest


def test_p10_14_the_sender_takes_the_file_back_another_member_may_not_and_the_record_stays(two):
    a, b, server = two["a"], two["b"], two["server"]
    note, digest = _sent_file(two)
    assert sync_docs.stored(server, sync_docs.team_crystal(server), digest)
    with pytest.raises(sync.SyncError) as refused:
        sync.take_back(b.conn, b.name, digest)
    assert refused.value.code == "not_yours"
    assert sync.take_back(a.conn, a.name, digest, store=a.store) == {"digest": digest, "taken": True}
    assert not sync_docs.stored(server, sync_docs.team_crystal(server), digest)
    assert server.execute("SELECT count(*) FROM atom WHERE id = %s", (note,)).fetchone()[0] == 1
    b.exchange()                                   # B learns it by the journal: the version has no bytes there
    assert b.conn.execute("SELECT stored FROM cloud_file WHERE digest = %s", (digest,)).fetchone() == (False,)


def test_a_file_taken_back_leaves_the_full_backup_of_the_server_possible(two, tmp_path):
    """Reading files-lists-3: the row of the dropped copy goes with it, so a full snapshot leaves the version outside
    instead of demanding a copy that is not there any more."""
    from amemo import backup
    from amemo.ocfl_store import ObjectStore
    a, server = two["a"], two["server"]
    _, digest = _sent_file(two)
    assert server.execute("SELECT count(*) FROM object_copy WHERE digest = %s", (digest,)).fetchone()[0] == 1
    sync.take_back(a.conn, a.name, digest, store=a.store)
    assert server.execute("SELECT count(*) FROM object_copy WHERE digest = %s", (digest,)).fetchone()[0] == 0
    store = ObjectStore(tmp_path / "objects")
    kept, outside, _ = backup._split_versions(server, store, backup._file_versions(server))
    kept, outside = backup._required(server, store, kept, outside)
    assert digest not in {v["digest"] for v in kept} and digest in {v["digest"] for v in outside}
