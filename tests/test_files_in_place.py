"""Файл не копируется (lit-1): личная база отмечает файл папки документов и читает его там, где он лежит;
прежние копии читаются; сервер команды по-прежнему держит копию присланного и загруженного файла. Тесты идут
только в CI."""
import hashlib

from amemo import api, objects, records
from amemo.ocfl_store import ObjectStore
from amemo.records import Item
from test_capture_drafts import person
from test_service_4d import _upload
from test_service_write import MD, QUOTE, batch, fact
from test_team_service import auth

pytest_plugins = ["test_team_service"]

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

