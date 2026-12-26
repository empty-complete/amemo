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


def test_p10_32_a_members_copy_stays_when_the_author_takes_the_file_back(two, tmp_path):
    """B opened the file and kept a copy before A took it back: the copy stays, B sees «Автор забрал файл: 1»,
    the view cache lets the file go; «Оставить» keeps the copy and the line goes."""
    from amemo import api, cloud_file, copies, objects, view_cache
    a, b = two["a"], two["b"]
    note, digest = _sent_file(two)
    b.exchange()
    [(oid, n)] = b.conn.execute("SELECT object_id, n FROM object_version WHERE digest = %s", (digest,)).fetchall()
    assert objects.file_state(b.conn, b.store, oid, n) == "not_found"          # not fetched by itself (lit-31)
    assert api.object_view(b.conn, oid, b.store)["versions"][-1]["state"] == "in_cloud"
    view_cache.configure(tmp_path)
    try:
        with b.conn.transaction():
            view_cache.open_(b.conn, sync.get(b.conn, b.name), digest, transport=b.transport)
        copies.keep(b.conn, b.store, oid, n, by=b.agent)
        sync.take_back(a.conn, a.name, digest, store=a.store)
        assert view_cache.file_of(digest) is not None                          # still in B's view cache
        b.exchange()
        assert view_cache.file_of(digest) is None                              # let go at the exchange
        assert objects.file_state(b.conn, b.store, oid, n) == "copy"           # the copy stays
        cloud = api.object_view(b.conn, oid, b.store)["cloud"]
        assert cloud["taken"] == 1 and cloud["stored"] is False and not cloud["may_take_back"]
        assert cloud_file.settle(b.conn, b.store, oid, remove=False, by=b.agent) == {"removed": 0}
        assert objects.file_state(b.conn, b.store, oid, n) == "copy"
        assert api.object_view(b.conn, oid, b.store)["cloud"]["taken"] == 0
    finally:
        view_cache.configure(None)


def test_a_taken_file_answers_with_a_plain_line(two):
    from amemo.service import http_v1
    b = two["b"]
    _, digest = _sent_file(two)
    sync.take_back(two["a"].conn, two["a"].name, digest, store=two["a"].store)
    b.exchange()
    [(oid, n)] = b.conn.execute("SELECT object_id, n FROM object_version WHERE digest = %s", (digest,)).fetchall()

    class Request:
        path_params = {"id": str(oid), "n": str(n)}
        headers = {"accept-language": "ru"}

    line = http_v1._cloud_line(Request(), b.conn, None)
    assert line.status_code == 404 and line.media_type.startswith("text/plain")
    assert line.body.decode() == "Автор забрал файл."


def test_an_older_server_names_no_state_and_the_file_is_there(two):
    """A server of 0.1.0a18 sends no stored: a pulled file counts as on the server, as before; a member may not
    take it back (only an administrator, whom the server asks itself)."""
    from amemo import cloud_file
    b = two["b"]
    _, digest = _sent_file(two)
    b.exchange()
    b.conn.execute("DELETE FROM cloud_file WHERE digest = %s", (digest,))
    [(oid,)] = b.conn.execute("SELECT object_id FROM object_version WHERE digest = %s", (digest,)).fetchall()
    view = cloud_file.view(b.conn, oid, digest)
    assert view["stored"] is True and view["mine"] is False and view["may_take_back"] is False


def test_a_pdf_attached_to_a_note_is_off_and_a_picture_on(two):
    """read-7 files-lists-5: the tick follows the type of the file, not its role (literature 6.9)."""
    import hashlib
    import uuid

    from sync_support import doc
    from amemo.ids import uuid7
    a = two["a"]
    attached = []
    for name, data in (("договор.pdf", b"%PDF-1.4 contract"), ("схема.png", b"\x89PNG picture")):
        oid, digest = uuid7(), "sha256:" + hashlib.sha256(data).hexdigest()
        a.conn.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'file', %s, now())",
                       (oid, name))
        a.conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                       "VALUES (%s, 'file', 1, %s, %s, now())", (oid, digest, len(data)))
        attached.append((name, digest, {"object": f"obj:{oid}", "object_version": 1}))
    note = a.write({**doc("Заметка с вложениями"), "attachments": [x[2] for x in attached]},
                   crystal=a.personal)["records"][0]["record_id"]
    choice = sync.file_choice(a.conn, sync.get(a.conn, a.name), [uuid.UUID(str(note))], None)
    assert choice == {attached[0][1]: False}                # the PDF is off; the picture is not named: it goes
