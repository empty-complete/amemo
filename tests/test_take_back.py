"""«Убрать из облака» (lit-31, литература 10.7; П10.14): отправитель или администратор убирает байты файла с сервера,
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
    """B opened the file and kept a copy before A took it back: the copy stays, B sees «Файл убран из облака»,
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
        view_cache.configure(tmp_path / "a")                                   # the computer of A has its own cache
        sync.take_back(a.conn, a.name, digest, store=a.store)
        view_cache.configure(tmp_path)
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
    b.exchange()                                   # the file was in the cloud crystal for B before it was taken back
    sync.take_back(two["a"].conn, two["a"].name, digest, store=two["a"].store)
    b.exchange()
    [(oid, n)] = b.conn.execute("SELECT object_id, n FROM object_version WHERE digest = %s", (digest,)).fetchall()

    class Request:
        path_params = {"id": str(oid), "n": str(n)}
        headers = {"accept-language": "ru"}

    line = http_v1._cloud_line(Request(), b.conn, None)
    assert line.status_code == 404 and line.media_type.startswith("text/plain")
    assert line.body.decode() == "Файл убран из облака."
    request = Request()
    request.headers = {"accept-language": "en"}
    assert http_v1._cloud_line(request, b.conn, None).body.decode() == "The file was removed from the cloud."


def test_a_file_that_never_went_is_not_told_as_taken_back(two):
    """A document cited without «Отправить» stays with its author: nobody took it back, and nobody says so."""
    from amemo import view_cache
    from amemo.service import http_copies, http_v1
    from test_files_optional import cite, publish
    a, b = two["a"], two["b"]
    record, version = cite(a)
    publish(a, record)
    a.exchange()
    b.exchange()
    [(oid, n)] = b.conn.execute("SELECT object_id, n FROM object_version WHERE digest = %s",
                                (version.digest,)).fetchall()

    class Request:
        path_params = {"id": str(oid), "n": str(n)}
        headers = {"accept-language": "ru"}

    assert http_v1._cloud_line(Request(), b.conn, None).body.decode() == "Файла нет в облачном кристалле."
    with pytest.raises(view_cache.ViewError) as refused:
        http_copies.view_cloud(b.conn, b.store, oid, n)
    assert refused.value.code == "not_sent" and http_copies._problem(refused.value).status == 404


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


def test_read7_files_lists_1_taking_back_leaves_the_same_file_another_member_sent(two):
    """A and B each write a record with the same file into the cloud crystal, each ticked. A takes the file back:
    B's object keeps its bytes, B is now its sender, and the file stays readable."""
    from test_files_in_place import _cited, _team_fact, _team_md
    a, b, server = two["a"], two["b"], two["server"]
    digests = set()
    for m in (a, b):
        (m.docs / "договор.md").write_text(_team_md("Срок поставки десять дней."), encoding="utf-8")
        made = m.write(_team_fact("Командная", ("договор.md", "Срок поставки десять дней.")))
        [(_, _, digest)] = _cited(m.conn, made["records"][0]["record_id"])
        m.conn.execute("INSERT INTO cloud_file (remote, digest, send) SELECT id, %s, true FROM remote WHERE name = %s "
                       "ON CONFLICT (remote, digest) DO UPDATE SET send = true", (digest, m.name))
        m.exchange()
        digests.add(digest)
    [digest] = digests
    held = {r[0] for r in server.execute("SELECT DISTINCT object_id FROM object_version WHERE digest = %s", (digest,))}
    if len(held) < 2:
        pytest.skip("B's record cited A's object: one sending, nothing to keep apart")
    sync.take_back(a.conn, a.name, digest, store=a.store)
    crystal = sync_docs.team_crystal(server)
    assert sync_docs.stored(server, crystal, digest)
    b_uid = b.conn.execute("SELECT uid FROM person WHERE agent = %s", (b.agent,)).fetchone()[0]
    assert server.execute("SELECT sent_by FROM sync_file WHERE digest = %s", (digest,)).fetchone() == (b_uid,)


def test_read7_files_lists_2_a_taken_file_gives_no_text_and_no_bytes(two):
    from test_team_service import auth
    a, server, http, world = two["a"], two["server"], two["http"], two["world"]
    _, digest = _sent_file(two)
    [(oid, n)] = server.execute("SELECT object_id, n FROM object_version WHERE digest = %s", (digest,)).fetchall()
    reader = auth(world, "reader")
    assert http.get(f"/api/v1/objects/{oid}/versions/{n}/content", headers=reader).status_code == 200
    sync.take_back(a.conn, a.name, digest, store=a.store)
    assert server.execute("SELECT count(*) FROM object_text WHERE digest = %s", (digest,)).fetchone() == (0,)
    for what in ("content", "text"):
        answer = http.get(f"/api/v1/objects/{oid}/versions/{n}/{what}", headers=reader)
        assert answer.status_code == 404 and answer.json()["code"] == "not_sent", (what, answer.text)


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


def test_read8_copies_files_0_taken_back_never_drops_the_persons_own_file(two, tmp_path):
    """The author's own document gets no «Файл убран из облака». «Удалить у себя» on a colleague's file keeps
    the bytes when they are the only file of the person's own twin document."""
    from amemo import api, cloud_file, copies, objects, view_cache
    from amemo.ids import uuid7
    a, b = two["a"], two["b"]
    note, digest = _sent_file(two)
    [(own, n)] = a.conn.execute("SELECT object_id, n FROM object_version WHERE digest = %s", (digest,)).fetchall()
    # an administrator, or A's second computer, took it back: the journal brings stored false to this computer
    a.conn.execute("INSERT INTO cloud_file (remote, digest, stored, taken_at) SELECT id, %s, false, now() FROM remote "
                   "WHERE name = %s ON CONFLICT (remote, digest) DO UPDATE SET stored = false, taken_at = now()",
                   (digest, a.name))
    assert cloud_file.taken(a.conn, own) == []
    assert api.object_view(a.conn, own, a.store)["cloud"]["taken"] == 0

    b.exchange()
    [(pulled, m)] = b.conn.execute("SELECT object_id, n FROM object_version WHERE digest = %s", (digest,)).fetchall()
    view_cache.configure(tmp_path)
    try:
        with b.conn.transaction():
            view_cache.open_(b.conn, sync.get(b.conn, b.name), digest, transport=b.transport)
        copies.keep(b.conn, b.store, pulled, m, by=b.agent)
        twin = uuid7()                               # B's own document of the same PDF: its bytes are only that copy
        b.conn.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'file', 'twin.pdf', "
                       "now())", (twin,))
        b.conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) SELECT %s, 'file', "
                       "1, digest, size, now() FROM object_version WHERE object_id = %s AND n = %s", (twin, pulled, m))
        sync.take_back(a.conn, a.name, digest, store=a.store)
        b.exchange()
        assert view_cache.file_of(digest) is None
        assert cloud_file.taken(b.conn, pulled) == [m]
        assert cloud_file.settle(b.conn, b.store, pulled, remove=True, by=b.agent) == {"removed": 0}
        assert objects.file_state(b.conn, b.store, twin, 1) == "copy"
        assert cloud_file.taken(b.conn, pulled) == []
    finally:
        view_cache.configure(None)


@pytest.mark.parametrize("order", ["a_ticked_b_not", "a_not_b_ticked"])
def test_read9_files_import_0_a_colleague_without_the_tick_keeps_no_file_after_taking_back(two, tmp_path, order):
    """Two members cite one file under two objects, only one with the tick. The sender takes it back: the bytes go,
    the file is not stored, its page text goes, and the full snapshot leaves both versions outside."""
    from amemo import backup
    from amemo.ocfl_store import ObjectStore
    from test_files_optional import cite, publish
    from test_service_write import V1
    from test_team_service import auth
    a, b, server, http, world = two["a"], two["b"], two["server"], two["http"], two["world"]
    record, version = cite(a)
    publish(a, record, files={version.digest: order == "a_ticked_b_not"})
    a.exchange()
    mine, same = cite(b, "мой протокол.md")
    assert same.digest == version.digest and same.object_id != version.object_id
    publish(b, mine, files={same.digest: order == "a_not_b_ticked"})
    b.exchange()
    sender = a if order == "a_ticked_b_not" else b
    sync.take_back(sender.conn, sender.name, version.digest, store=sender.store)
    assert not sync_docs.stored(server, sync_docs.team_crystal(server), version.digest)
    assert server.execute("SELECT count(*) FROM object_text WHERE digest = %s", (version.digest,)).fetchone() == (0,)
    reader = auth(world, "reader")
    held = server.execute("SELECT object_id, n FROM object_version WHERE digest = %s", (version.digest,)).fetchall()
    assert len(held) == 2
    for oid, n in held:
        answer = http.get(f"{V1}/objects/{oid}/versions/{n}/text", headers=reader)
        assert answer.status_code == 404 and answer.json()["code"] == "not_sent", answer.text
    store = ObjectStore(tmp_path / "objects")
    kept, outside, _ = backup._split_versions(server, store, backup._file_versions(server))
    kept, outside = backup._required(server, store, kept, outside)
    assert version.digest not in {v["digest"] for v in kept}
    assert len([v for v in outside if v["digest"] == version.digest]) == 2


def test_read9_files_import_2_a_taken_file_goes_again_with_a_new_tick_and_not_with_an_edit(two):
    """After «Убрать из облака» an edit of the record leaves the file with its author; a new record with the tick sends
    it again, and the server keeps it."""
    import hashlib
    from test_files_optional import TEXT, cite, publish
    from test_service_write import V1
    from test_team_service import auth
    a, http, world = two["a"], two["http"], two["world"]
    record, version = cite(a)
    publish(a, record, files={version.digest: True})
    a.exchange()
    sync.take_back(a.conn, a.name, version.digest, store=a.store)
    assert a.conn.execute("SELECT send FROM cloud_file WHERE digest = %s", (version.digest,)).fetchone() == (False,)
    reader = auth(world, "reader")
    current, n = a.conn.execute("SELECT payload, n FROM atom_current WHERE atom_id = %s", (record,)).fetchone()
    a.write(records=[(record, n, {**current, "label": {"ru": "Опора, правка"}})])
    a.exchange()
    got = http.get(f"{V1}/sync/objects/{version.digest}", headers=reader)
    assert got.status_code == 404 and got.json()["code"] == "not_sent"
    again, same = cite(a)
    assert same.object_id == version.object_id
    publish(a, again, files={version.digest: True})
    a.exchange()
    got = http.get(f"{V1}/sync/objects/{version.digest}", headers=reader)
    assert got.status_code == 200, got.text
    assert "sha256:" + hashlib.sha256(got.content).hexdigest() == version.digest == \
        "sha256:" + hashlib.sha256(TEXT.encode()).hexdigest()
