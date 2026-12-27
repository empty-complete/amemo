"""Файл не копируется (lit-1): личная база отмечает файл папки документов и читает его там, где он лежит;
прежние копии читаются; сервер команды по-прежнему держит копию присланного и загруженного файла. Тесты идут
только в CI."""
import hashlib
import os
import shutil
import unicodedata

from amemo import api, backup, db, objects, places, records, sync
from amemo.ids import uuid7
from amemo.ocfl_store import ObjectStore
from amemo.records import Item
from test_backup import NOW
from test_capture_drafts import person
from test_service_4d import _upload
from test_service_write import MD, QUOTE, batch, fact
from test_team_service import auth

pytest_plugins = ["test_team_service", "sync_support"]

V1 = "/api/v1"
PERSON = "person:ann"


def digest_of(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def as_before_the_update(conn, store: ObjectStore, version, file) -> None:
    """Копия версии, как её делала 0.1.0a18: в хранилище, следом за прошлой."""
    objects.init_store(conn, store)
    store.add_version(version.object_id, version.n, file, file.name, version.digest, user=PERSON,
                      message="amemo 0.1.0a18")


def cite(conn, version, quote=None) -> str:
    source = {"object": version.ref, "object_version": version.n, "digest": version.digest}
    if quote:
        source["quote"] = quote
    payload = {"kind": "fact", "label": {"ru": f"Источник {version.object_id}"}, "sources": [source]}
    return str(records.commit(conn, [Item("atom", payload)], agent=PERSON).revisions[0].record_id)


# --- П2.1: папка документов, по пути, перетаскиванием и из поля записи ---

def test_a_file_from_the_documents_folder_leaves_the_store_empty(serve, kb, store, docs, tmp_path):
    client = person(serve({"AMEMO_DOCS": str(docs)}))
    by_path = objects.ingest(kb, store, docs, "НД/СП 99.pdf", agent=PERSON)          # по пути
    dropped = _upload(client, b"# Dropped\n\nOne line.\n", name="dropped.md")       # перетаскиванием
    assert dropped.status_code == 201, dropped.text
    written = client.post(f"{V1}/submit", json=batch(fact()))                          # из поля записи
    assert written.status_code == 200, written.text
    assert not store.root.exists() and not (tmp_path / "objects").exists()
    [(md,)] = kb.execute("SELECT object_id FROM object_path WHERE path = %s", (MD,))
    for oid in (by_path.object_id, dropped.json()["id"], md):
        view = client.get(f"{V1}/objects/{oid}").json()
        assert [v["state"] for v in view["versions"]] == ["in_place"], view
    content = client.get(f"{V1}/objects/{md}/versions/1/content")
    assert content.status_code == 200 and content.content == (docs / MD).read_bytes()


def test_open_gets_a_ticket_for_a_file_in_place(serve, kb, store, docs, tmp_path):
    state = tmp_path / "state"
    client = person(serve({"AMEMO_DOCS": str(docs), "AMEMO_STATE": str(state)}))
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    cite(kb, version, QUOTE)
    opened = client.post(f"{V1}/documents/{version.object_id}/open", json={"version": 1})
    assert opened.status_code == 200, opened.text
    ticket = opened.json()
    assert ticket["extension"] == ".md"
    ready = state / "document-open" / f"{ticket['ticket']}.md.ready"
    assert ready.read_bytes() == (docs / MD).read_bytes()
    assert not store.root.exists()


# --- П6.14: нет файла и нет текста — no_file; прочитанная страница сверяется без файла ---

def test_a_quote_on_a_read_page_is_checked_without_the_file(kb, store, docs):
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    assert QUOTE in objects.text(kb, store, version.object_id, 1)[0]          # страница прочитана и сохранена
    (docs / MD).unlink()
    assert objects.file_state(kb, store, version.object_id, 1) == "not_found"
    result = api.submit(kb, store, docs, agent=PERSON, proposals=batch(fact(sources=[
        {"object": version.ref, "object_version": 1, "digest": version.digest,
         "selectors": [{"type": "heading", "value": "Кронштейн"}], "quote": QUOTE}]))["proposals"])
    rid = result["records"][0]["record_id"]
    assert kb.execute("SELECT s.verdict FROM source s JOIN atom_current c ON c.id = s.atom_revision_id "
                      "WHERE c.atom_id = %s", (rid,)).fetchone() == ("ok",)


def test_no_file_and_no_text_is_no_file_without_a_store_error(kb, store, docs):
    (docs / "пусто.md").write_text("# Пусто\n\nНичего.\n", encoding="utf-8")
    version = objects.ingest(kb, store, docs, "пусто.md", agent=PERSON)
    (docs / "пусто.md").unlink()
    result = api.submit(kb, store, docs, agent=PERSON, proposals=batch(fact(sources=[
        {"object": version.ref, "object_version": 1, "digest": version.digest, "quote": "Ничего."}]))["proposals"])
    rid = result["records"][0]["record_id"]
    assert kb.execute("SELECT s.verdict FROM source s JOIN atom_current c ON c.id = s.atom_revision_id "
                      "WHERE c.atom_id = %s", (rid,)).fetchone() == ("no_file",)


# --- П6.17: копии, сделанные до обновления, читаются ---

def test_copies_made_before_the_update_are_read(serve, kb, store, docs):
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    raw = (docs / MD).read_bytes()
    as_before_the_update(kb, store, version, docs / MD)
    cite(kb, version, QUOTE)
    (docs / MD).unlink()                                             # файла на месте больше нет — копия есть
    assert objects.file_state(kb, store, version.object_id, 1) == "copy"
    client = person(serve({"AMEMO_DOCS": str(docs)}))
    assert client.get(f"{V1}/objects/{version.object_id}/versions/1/content").content == raw
    assert client.get(f"{V1}/objects/{version.object_id}").json()["versions"][0]["state"] == "copy"
    assert client.get(f"{V1}/settings/documents").json()["earlier_copies"] is True


def test_a_new_base_has_no_earlier_copies(serve, kb, store, docs):
    objects.ingest(kb, store, docs, MD, agent=PERSON)
    client = person(serve({"AMEMO_DOCS": str(docs)}))
    assert client.get(f"{V1}/settings/documents").json()["earlier_copies"] is False


# --- П6.37: нет корня хранилища; версии 1, 2, 3 ---

def test_without_a_store_root_a_pasted_file_and_a_fetched_file_are_kept(kb, store, docs, tmp_path):
    objects.ingest(kb, store, docs, MD, agent=PERSON)               # один файл на месте, корня хранилища нет
    assert not store.root.exists()
    pasted = tmp_path / "pasted.png"
    pasted.write_bytes(b"\x89PNG\r\n\x1a\n pasted")
    image = objects.store_file(kb, store, pasted, "pasted.png", agent=PERSON)
    assert store.head(image.object_id) == 1
    data = b"file from the exchange"
    got = tmp_path / "got.txt"
    got.write_bytes(data)
    oid = "01900000-0000-7000-8000-0000000000aa"
    record = {"id": oid, "kind": "file", "original_name": "got.txt", "media_type": "text/plain", "logical_paths": [],
              "versions": [{"n": 1, "digest": digest_of(data), "size": len(data),
                            "recorded_at": "2026-12-24T00:00:00+00:00"}]}
    assert objects.adopt(kb, store, record, files={digest_of(data): got}, agent=PERSON) == []
    assert objects.locate(kb, store, oid, 1).read_bytes() == data


def test_copy_of_1_and_2_in_place_put_version_3_into_uploads(kb, store, docs, tmp_path):
    report = docs / "отчёт.txt"
    report.write_bytes(b"edition one")
    v1 = objects.ingest(kb, store, docs, "отчёт.txt", agent=PERSON)
    as_before_the_update(kb, store, v1, report)
    report.write_bytes(b"edition two")
    v2 = objects.ingest(kb, store, docs, "отчёт.txt", agent=PERSON)
    assert v2.n == 2 and store.head(v1.object_id) == 1
    third = tmp_path / "third.txt"
    third.write_bytes(b"edition three")
    versions = [{"n": n, "digest": digest_of(raw), "size": len(raw), "recorded_at": "2026-12-24T00:00:00+00:00"}
                for n, raw in ((1, b"edition one"), (2, b"edition two"), (3, b"edition three"))]
    record = {"id": str(v1.object_id), "kind": "file", "original_name": "отчёт.txt", "media_type": "text/plain",
              "logical_paths": ["отчёт.txt"], "versions": versions}
    assert objects.adopt(kb, store, record, files={versions[2]["digest"]: third}, agent=PERSON) == []
    assert store.head(v1.object_id) == 1                            # хранилище не приняло версию 3 не подряд
    [(path,)] = kb.execute("SELECT path FROM object_path WHERE object_id = %s AND path LIKE %s",
                           (v1.object_id, objects.UPLOADS + "/%"))
    assert (docs / path).read_bytes() == b"edition three"
    states = [objects.file_state(kb, store, v1.object_id, n) for n in (1, 2, 3)]
    assert states == ["copy", "in_place", "in_place"]
    assert [objects.locate(kb, store, v1.object_id, n).read_bytes() for n in (1, 2, 3)] == \
        [b"edition one", b"edition two", b"edition three"]


def test_a_bundle_with_a_gap_in_versions_keeps_the_file_readable_on_a_team_server(world, kb, store, tmp_path):
    # review-train-1 [files]: v2 went to «Загрузки», which a team server never reads, and every snapshot was refused
    data = b"edition two, carried by the bundle"
    second = tmp_path / "second.txt"
    second.write_bytes(data)
    oid = "01900000-0000-7000-8000-0000000000ab"
    record = {"id": oid, "kind": "file", "original_name": "отчёт.txt", "media_type": "text/plain", "logical_paths": [],
              "versions": [{"n": 1, "digest": digest_of(b"edition one, not kept"), "size": 21},
                           {"n": 2, "digest": digest_of(data), "size": len(data)}]}
    assert objects.adopt(kb, store, record, files={digest_of(data): second}, agent=PERSON) == []
    assert objects.locate(kb, store, oid, 2).read_bytes() == data
    kept, outside, missing = backup._split_versions(kb, store, backup._file_versions(kb))
    assert [(v["object"], v["n"]) for v in missing if v["object"] == oid] == [(oid, 1)]
    assert (oid, 2) in {(v["object"], v["n"]) for v in kept}
    # the autobackup asks nobody where the files are: the same two lists, the third stays empty
    assert backup._split_versions(kb, store, backup._file_versions(kb), look=False) == (kept, outside, [])
    backup._check_store(store.root, [v for v in kept if v["object"] == oid], "snapshot")


# --- П6.35: сервер команды отдаёт загруженный файл, когда исходный ушёл из папки ---

def test_the_team_server_serves_an_accepted_file_after_it_left_the_folder(server_, world, kb, docs):
    client = server_()
    raw = (docs / MD).read_bytes()
    saved = client.post(f"{V1}/submit", json=batch(fact(label="Принятый файл")), headers=auth(world, "member"))
    assert saved.status_code == 200, saved.text
    [(oid,)] = kb.execute("SELECT object_id FROM object_path WHERE path = %s", (MD,))
    (docs / MD).unlink()
    content = client.get(f"{V1}/objects/{oid}/versions/1/content", headers=auth(world, "reader"))
    assert content.status_code == 200, content.text
    assert content.content == raw
    text = client.get(f"{V1}/objects/{oid}/versions/1/text", headers=auth(world, "reader"))
    assert text.status_code == 200 and QUOTE in text.json()["pages"][0]



# --- lit-3. П2.1: запись прямо в облачный кристалл копии не оставляет; П10.35: отключение не трогает личное ---

def _team_md(text: str) -> str:
    return f"# Договор\n\n## Пункт\n\n{text}\n"


def _team_fact(label: str, *paths_and_quotes) -> dict:
    return {"kind": "fact", "label": {"ru": label}, "summary_plain": {"ru": "Командная запись."},
            "sources": [{"path": path, "selectors": [{"type": "heading", "value": "Пункт"}], "quote": quote}
                        for path, quote in paths_and_quotes]}


def _cited(conn, record_id) -> list[tuple]:
    return conn.execute("SELECT s.object_id, s.object_version, v.digest FROM source s JOIN atom_current c "
                        "ON c.id = s.atom_revision_id JOIN object_version v ON v.object_id = s.object_id "
                        "AND v.n = s.object_version WHERE c.atom_id = %s ORDER BY s.position",
                        (record_id,)).fetchall()


def test_a_record_written_straight_into_a_cloud_crystal_leaves_no_copy_and_no_unticked_file(two):
    a, server = two["a"], two["server"]
    text = _team_md("Анкер держит кронштейн.")
    (a.docs / "узел.md").write_text(text, encoding="utf-8")
    made = a.write(_team_fact("Командная с файлом", ("узел.md", "Анкер держит кронштейн.")))
    [(oid, n, digest)] = _cited(a.conn, made["records"][0]["record_id"])
    assert a.conn.execute("SELECT 1 FROM sync_object WHERE object_id = %s", (oid,)).fetchone()   # объект копии
    assert not a.store.root.exists()
    assert objects.file_state(a.conn, a.store, oid, n) == "in_place"
    assert a.conn.execute("SELECT host, value FROM object_place WHERE object_id = %s AND gone_at IS NULL",
                          (oid,)).fetchall() == [(places.this_side(), str((a.docs / "узел.md").resolve()))]
    a.exchange()
    assert a.store.head(oid) == 0                                                             # копии нет
    # read-7 files-lists-0: a document goes only with its tick, and nobody ticked it — the record goes alone
    assert not [c for c in a.transport.calls if c[0] == "PUT" and "/sync/objects/" in c[1]]
    assert server.execute("SELECT object_id FROM object_version WHERE digest = %s", (digest,)).fetchall() == [(oid,)]
    assert server.execute("SELECT sent_by FROM sync_file WHERE digest = %s", (digest,)).fetchall() == [(None,)]


def test_disconnecting_removes_the_copy_and_keeps_the_personal_object_and_its_place(two):
    a = two["a"]
    (a.docs / "мой.md").write_text(_team_md("Общий текст."), encoding="utf-8")
    shutil.copyfile(a.docs / "мой.md", a.docs / "копия.md")
    (a.docs / "только.md").write_text(_team_md("Текст только облака."), encoding="utf-8")
    mine = objects.ingest(a.conn, a.store, a.docs, "мой.md", agent=a.agent)
    made = a.write(_team_fact("Командная", ("копия.md", "Общий текст."), ("только.md", "Текст только облака.")))
    (team, _, same), (alone, _, alone_digest) = _cited(a.conn, made["records"][0]["record_id"])
    assert team != mine.object_id and same == mine.digest
    token = objects.TEAM_OBJECTS.set(sync.get(a.conn, "team").id)      # путь личного файла — в облачный кристалл
    try:
        again = objects.ingest(a.conn, a.store, a.docs, "мой.md", agent=a.agent)
    finally:
        objects.TEAM_OBJECTS.reset(token)
    assert (again.object_id, again.created) == (team, False)
    owners = dict(a.conn.execute("SELECT value, object_id FROM object_place WHERE gone_at IS NULL"))
    where = {name: str((a.docs / name).resolve()) for name in ("мой.md", "копия.md", "только.md")}
    # место, которое держит личный объект, за ним и осталось; путь копии — у объекта облачного кристалла
    assert owners == {where["мой.md"]: mine.object_id, where["копия.md"]: team, where["только.md"]: alone}
    assert a.conn.execute("SELECT count(*) FROM object_text WHERE digest = %s", (alone_digest,)).fetchone()[0] > 0
    a.exchange()

    sync.disable(a.conn, "team", confirm=True, agent=a.agent)
    assert a.conn.execute("SELECT count(*) FROM object WHERE id = ANY(%s)", ([team, alone],)).fetchone()[0] == 0
    assert a.conn.execute("SELECT 1 FROM object WHERE id = %s", (mine.object_id,)).fetchone()
    # живой путь копии перешёл к личному объекту с тем же отпечатком; место файла только облака ушло с ним
    assert dict(a.conn.execute("SELECT value, object_id FROM object_place WHERE gone_at IS NULL")) == {
        where["мой.md"]: mine.object_id, where["копия.md"]: mine.object_id}
    assert objects.file_state(a.conn, a.store, mine.object_id, 1) == "in_place"
    # текст отпечатка, у которого осталась версия, на месте; текст файла только облака ушёл, как сегодня
    assert a.conn.execute("SELECT count(*) FROM object_text WHERE digest = %s", (mine.digest,)).fetchone()[0] > 0
    assert a.conn.execute("SELECT count(*) FROM object_text WHERE digest = %s", (alone_digest,)).fetchone()[0] == 0


def test_a_version_known_only_by_its_place_stays_outside_the_snapshot(pgdb, tmp_path, docs):
    src, dst = pgdb(), pgdb()
    store = ObjectStore(tmp_path / "objects", docs)
    file = tmp_path / "elsewhere" / "a.md"
    file.parent.mkdir()
    file.write_text("# A\n\nТекст вне папки документов.\n", encoding="utf-8")
    oid = uuid7()
    with db.connect(src) as conn:
        db.prepare(conn)
        conn.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'file', 'a.md', now())",
                     (oid,))
        conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                     "VALUES (%s, 'file', 1, %s, %s, now())", (oid, digest_of(file.read_bytes()), file.stat().st_size))
        with conn.transaction():
            places.note(conn, oid, 1, file, added_by=PERSON, at=NOW)
        assert objects.locate(conn, store, oid, 1) == file
    snap = backup.snapshot(src, store.root, tmp_path / "snap", now=NOW)
    assert snap["objects"]["file_versions"] == []
    assert [(v["object"], v["n"]) for v in snap["objects"]["outside"]] == [(str(oid), 1)]
    backup.restore(snap["path"], dst, objects_root=tmp_path / "restored")
    with db.connect(dst) as conn:
        assert objects.locate(conn, ObjectStore(tmp_path / "restored", docs), oid, 1) == file


# --- рецензия lit-3: место файла держит другой объект; место ушло к новой версии; разложенное имя ---

def _sent_with_its_file(a, server, http, world, record_id, text: str) -> None:
    """Запись ушла вместе с файлом: PUT сделан, единица принята, копии нет, сервер отдаёт байты."""
    [(oid, n, digest)] = _cited(a.conn, record_id)
    # the tick «Отправить файл» (lit-31): without it a document stays here (read-7 files-lists-0)
    a.conn.execute("INSERT INTO cloud_file (remote, digest, send) SELECT id, %s, true FROM remote WHERE name = %s "
                   "ON CONFLICT (remote, digest) DO UPDATE SET send = true", (digest, a.name))
    a.exchange()
    assert [c for c in a.transport.calls if c[0] == "PUT" and "/sync/objects/" in c[1]]
    assert {s for (s,) in a.conn.execute("SELECT state FROM sync_outbox")} == {"accepted"}
    assert a.store.head(oid) == 0
    assert server.execute("SELECT object_id FROM object_version WHERE digest = %s", (digest,)).fetchall() == [(oid,)]
    content = http.get(f"{V1}/objects/{oid}/versions/{n}/content", headers=auth(world, "reader"))
    assert content.status_code == 200 and content.content == text.encode()


def test_a_file_cited_personally_first_is_sent_when_cited_into_a_cloud_crystal(two):
    a, server, http, world = two["a"], two["server"], two["http"], two["world"]
    text = _team_md("Анкер держит кронштейн.")
    (a.docs / "a.md").write_text(text, encoding="utf-8")
    mine = objects.ingest(a.conn, a.store, a.docs, "a.md", agent=a.agent)        # место пути — за личным объектом
    made = a.write(_team_fact("Командная", ("a.md", "Анкер держит кронштейн.")))
    record_id = made["records"][0]["record_id"]
    [(oid, _, _)] = _cited(a.conn, record_id)
    assert oid != mine.object_id
    assert not a.conn.execute("SELECT 1 FROM object_place WHERE object_id = %s", (oid,)).fetchone()
    _sent_with_its_file(a, server, http, world, record_id, text)


def test_a_file_whose_place_another_cloud_crystal_holds_is_sent(two):
    a, server, http, world = two["a"], two["server"], two["http"], two["world"]
    text = _team_md("Закладная бетонируется заранее.")
    (a.docs / "a.md").write_text(text, encoding="utf-8")
    first = objects.ingest(a.conn, a.store, a.docs, "a.md", agent=a.agent)
    other = uuid7()                                     # первый облачный кристалл: место — у объекта его копии
    a.conn.execute("INSERT INTO remote (id, name, url, token) VALUES (%s, 'other', 'https://other.example', 'amt_x')",
                   (other,))
    a.conn.execute("INSERT INTO sync_object (object_id, remote, origin) VALUES (%s, %s, 'local')",
                   (first.object_id, other))
    made = a.write(_team_fact("Командная", ("a.md", "Закладная бетонируется заранее.")))
    _sent_with_its_file(a, server, http, world, made["records"][0]["record_id"], text)


def test_a_file_whose_place_an_object_of_another_server_holds_is_sent(two):
    # review-train-1 [files]: the holder came from the other server (pulled), push found no bytes and the unit was refused
    a, server, http, world = two["a"], two["server"], two["http"], two["world"]
    text = _team_md("Анкер ставится до заливки.")
    (a.docs / "b.md").write_text(text, encoding="utf-8")
    first = objects.ingest(a.conn, a.store, a.docs, "b.md", agent=a.agent)
    other = uuid7()
    a.conn.execute("INSERT INTO remote (id, name, url, token) VALUES (%s, 'other', 'https://other.example', 'amt_x')",
                   (other,))
    a.conn.execute("INSERT INTO sync_object (object_id, remote, origin) VALUES (%s, %s, 'pulled')",
                   (first.object_id, other))
    made = a.write(_team_fact("Командная", ("b.md", "Анкер ставится до заливки.")))
    _sent_with_its_file(a, server, http, world, made["records"][0]["record_id"], text)


def test_a_place_moved_to_a_new_version_leaves_the_old_one_outside_the_snapshot(pgdb, tmp_path, docs):
    src = pgdb()
    store = ObjectStore(tmp_path / "objects", docs)
    store.init(create=True)                             # корень есть: ненайденная версия не останавливает снимок
    file = tmp_path / "elsewhere" / "план.md"
    file.parent.mkdir()
    old, new = uuid7(), uuid7()
    with db.connect(src) as conn:
        db.prepare(conn)
        for oid, text in ((old, "# План\n\nПервая редакция.\n"), (new, "# План\n\nВторая редакция, длиннее.\n")):
            file.write_text(text, encoding="utf-8")
            conn.execute("INSERT INTO object (id, kind, original_name, created_at) "
                         "VALUES (%s, 'file', 'план.md', now())", (oid,))
            conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) VALUES "
                         "(%s, 'file', 1, %s, %s, now())", (oid, digest_of(file.read_bytes()), file.stat().st_size))
            with conn.transaction():
                places.note(conn, oid, 1, file, added_by=PERSON, at=objects._now())
        rows = conn.execute("SELECT object_id, gone_at IS NULL FROM object_place ORDER BY added_at, id").fetchall()
        assert rows == [(old, False), (new, True)]       # прежняя строка — след прежней версии, живая — новая
    snap = backup.snapshot(src, store.root, tmp_path / "snap", now=NOW)
    assert snap["objects"]["file_versions"] == []
    assert {(v["object"], v["n"]) for v in snap["objects"]["outside"]} == {(str(old), 1), (str(new), 1)}
    assert [(v["object"], v["n"]) for v in snap["objects"]["missing"]] == [(str(old), 1)]


def test_a_decomposed_name_cited_into_a_cloud_crystal_is_found_and_sent(two, monkeypatch):
    a, server, http, world = two["a"], two["server"], two["http"], two["world"]
    text = _team_md("Узел крепления.")
    name = unicodedata.normalize("NFD", "узел й.md")      # «й» из двух знаков: файл из архива macOS
    (a.docs / name).write_text(text, encoding="utf-8")

    def as_on_a_windows_drive(path, **kwargs):            # значение места в NFC, как у вида win (раздел 6.4)
        value = unicodedata.normalize("NFC", str(path))
        return places.Form("posix", value, value)

    monkeypatch.setattr(places, "form", as_on_a_windows_drive)
    made = a.write(_team_fact("Командная", (name, "Узел крепления.")))
    record_id = made["records"][0]["record_id"]
    [(oid, n, _)] = _cited(a.conn, record_id)
    [(value,)] = a.conn.execute("SELECT value FROM object_place WHERE object_id = %s", (oid,)).fetchall()
    assert not os.path.exists(value)                     # пути как есть на диске нет
    assert objects.locate(a.conn, a.store, oid, n).name == name
    _sent_with_its_file(a, server, http, world, record_id, text)
