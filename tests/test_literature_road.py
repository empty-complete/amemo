"""Дороги литературы (план литературы, раздел 3.1; П2.6): после каждого слияния файл без копии публикуется и доходит,
снимок бэкапа проходит и восстанавливается, цитата в файле на месте сверяется. Его создала lit-1; следующие части
прогоняют и дополняют его. Тесты идут только в CI."""
import json
import zipfile
from pathlib import Path

from amemo import api, backup, bundle, db, notes_md, objects, records
from amemo.ocfl_store import ObjectStore
from samples import make_docs, make_xlsx
from sync_support import doc, publish
from test_backup import AGENT, NOW, fill
from test_service_write import MD, QUOTE, batch, fact
from test_team_service import auth

pytest_plugins = ["test_team_service", "sync_support"]

V1 = "/api/v1"
PERSON = "person:ann"
XLSX = "Таблицы/нагрузки.xlsx"
SHEET = {"Нагрузки": [["Район", "w0, кПа"], ["II", 0.3], ["III", 0.38]]}


def verdict(conn, record_id) -> str:
    return conn.execute("SELECT s.verdict FROM source s JOIN atom_current c ON c.id = s.atom_revision_id "
                        "WHERE c.atom_id = %s ORDER BY s.position LIMIT 1", (record_id,)).fetchone()[0]


def saved(result) -> str:
    assert result.get("state", "approved") == "approved", result
    return str(result["records"][0]["record_id"])


def no_copies(store: ObjectStore) -> bool:
    return not store.root.exists()


# --- дорога 3: сверка цитат ---

def test_a_quote_in_a_file_in_place_is_checked_ok(kb, store, docs):
    ref = saved(api.submit(kb, store, docs, agent=PERSON, proposals=batch(fact())["proposals"]))
    assert verdict(kb, ref) == "ok"
    assert no_copies(store)


# --- дорога 1: публикация (П10.29, П6.35 — читатель сервера) ---

def test_a_file_cited_in_place_is_published_and_arrives(two, tmp_path):
    """Файл процитирован на месте, запись опубликована, обмен прошёл дважды: в хранилище этого файла нет, GET
    /sync/objects не было; сервер держит копию и отдаёт её читателю; второй участник открывает файл через кэш просмотра."""
    a, b, http, world = two["a"], two["b"], two["http"], two["world"]
    text = "# Отчёт\n\n## Пункт\n\nФайл лежит на месте.\n"
    (a.docs / "отчёт.md").write_text(text, encoding="utf-8")
    make_xlsx(a.docs / XLSX, SHEET)
    md = objects.ingest(a.conn, a.store, a.docs, "отчёт.md", agent=a.agent)
    book = objects.ingest(a.conn, a.store, a.docs, XLSX, agent=a.agent)
    record = records.commit(a.conn, [records.Item("atom", {**doc("Отчёт на месте"), "sources": [
        {"object": md.ref, "object_version": 1, "digest": md.digest, "quote": "Файл лежит на месте."},
        {"object": book.ref, "object_version": 1, "digest": book.digest}]})], agent=a.agent).revisions[0].record_id
    publish(a, [record], files=True)
    a.exchange()
    a.exchange()
    assert a.store.head(md.object_id) == a.store.head(book.object_id) == 0
    assert not [c for c in a.transport.calls if c[0] == "GET" and "/sync/objects" in c[1]]
    assert [c for c in a.transport.calls if c[0] == "PUT" and "/sync/objects/" in c[1]]

    server = two["server"]
    served = {}
    for version in (md, book):
        [(oid,)] = server.execute("SELECT object_id FROM object_version WHERE digest = %s", (version.digest,))
        served[version.digest] = oid
    reader = auth(world, "reader")
    content = http.get(f"{V1}/objects/{served[md.digest]}/versions/1/content", headers=reader)
    assert content.status_code == 200, content.text
    assert content.content == text.encode()
    pages = http.get(f"{V1}/objects/{served[md.digest]}/versions/1/text", headers=reader)
    assert pages.status_code == 200 and "Файл лежит на месте." in pages.json()["pages"][0]
    sheet = http.get(f"{V1}/objects/{served[book.digest]}/versions/1/sheet", params={"name": "Нагрузки"},
                     headers=reader)
    assert sheet.status_code == 200, sheet.text
    assert sheet.json()["rows"][1] == ["II", "0.3"]

    b.exchange()
    [(oid, n)] = b.conn.execute("SELECT object_id, n FROM object_version WHERE digest = %s", (md.digest,))
    # the file of a document does not come by itself (lit-31): «Открыть» brings it into the view cache
    assert objects.file_state(b.conn, b.store, oid, n) == "not_found"
    from amemo import sync, view_cache
    view_cache.configure(tmp_path)
    try:
        view_cache.open_(b.conn, sync.get(b.conn, "team"), md.digest, transport=b.transport)
        assert objects.locate(b.conn, b.store, oid, n).read_bytes() == text.encode()
        assert objects.file_state(b.conn, b.store, oid, n) == "in_cloud"
    finally:
        view_cache.configure(None)


# --- дорога 2: снимок бэкапа (П10.17) ---

def test_snapshot_without_a_store_root_keeps_the_file_in_place_outside(pgdb, tmp_path, docs):
    src, dst = pgdb(), pgdb()
    store = ObjectStore(tmp_path / "objects", docs)
    with db.connect(src) as conn:
        db.prepare(conn)
        version = objects.ingest(conn, store, docs, MD, agent=AGENT)
    assert no_copies(store)
    snap = backup.snapshot(src, store.root, tmp_path / "snap", now=NOW, docs=docs)
    assert snap["objects"]["file_versions"] == []
    assert [(v["object"], v["n"]) for v in snap["objects"]["outside"]] == [(str(version.object_id), 1)]
    report = backup.restore(snap["path"], dst, objects_root=tmp_path / "restored")
    assert (report["objects"]["file_versions"], report["objects"]["outside"]) == (0, 1)
    with db.connect(dst) as conn:
        restored = ObjectStore(tmp_path / "restored", docs)
        assert objects.locate(conn, restored, version.object_id, 1).read_bytes() == (docs / MD).read_bytes()


def test_snapshot_with_one_copy_and_one_file_in_place(pgdb, tmp_path, docs):
    src, dst = pgdb(), pgdb()
    fill(src, tmp_path / "objects", docs)                       # копия, как у базы 0.1.0a18
    store = ObjectStore(tmp_path / "objects", docs)
    with db.connect(src) as conn:
        version = objects.ingest(conn, store, docs, MD, agent=AGENT)
    snap = backup.snapshot(src, store.root, tmp_path / "snap", now=NOW, docs=docs)
    assert len(snap["objects"]["file_versions"]) == 1 and snap["objects"]["missing"] == []
    assert [v["object"] for v in snap["objects"]["outside"]] == [str(version.object_id)]
    backup.restore(snap["path"], dst, objects_root=tmp_path / "restored")
    restored = ObjectStore(tmp_path / "restored", docs)
    with db.connect(dst) as conn:
        [copy] = snap["objects"]["file_versions"]
        assert objects.file_state(conn, restored, copy["object"], copy["n"]) == "copy"
        assert objects.file_state(conn, restored, version.object_id, 1) == "in_place"


def test_an_old_snapshot_without_the_outside_list_restores(pgdb, tmp_path, docs):
    src, dst = pgdb(), pgdb()
    fill(src, tmp_path / "objects", docs)
    snap = backup.snapshot(src, tmp_path / "objects", tmp_path / "snap", now=NOW)
    root = Path(snap["path"])
    manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    del manifest["objects"]["outside"]                          # так пишет снимок 0.1.0a18
    (root / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    report = backup.restore(root, dst, objects_root=tmp_path / "restored")
    assert (report["objects"]["file_versions"], report["objects"]["outside"]) == (1, 0)


# --- П6.33: все дороги отдают файл без копии ---

def test_every_reader_takes_a_file_in_place(serve, kb, store, docs, tmp_path, pg2, store2):
    make_xlsx(docs / XLSX, SHEET)
    ref = saved(api.submit(kb, store, docs, agent=PERSON, proposals=batch(fact())["proposals"]))
    book = objects.ingest(kb, store, docs, XLSX, agent=PERSON)
    [(oid,)] = kb.execute("SELECT object_id FROM object_path WHERE path = %s", (MD,))
    raw = (docs / MD).read_bytes()
    assert no_copies(store)

    state = tmp_path / "state"
    client = serve({"AMEMO_DOCS": str(docs), "AMEMO_STATE": str(state)})
    client.get(f"{V1}/session", headers={"Sec-Fetch-Site": "same-origin"}).raise_for_status()
    assert client.get(f"{V1}/objects/{oid}/versions/1/content").content == raw
    assert QUOTE in client.get(f"{V1}/objects/{oid}/versions/1/text").json()["pages"][0]
    sheet = client.get(f"{V1}/objects/{book.object_id}/versions/1/sheet", params={"name": "Нагрузки"})
    assert sheet.status_code == 200 and sheet.json()["rows"][2] == ["III", "0.38"]
    opened = client.post(f"{V1}/documents/{oid}/open", json={"version": 1})
    assert opened.status_code == 200, opened.text
    ticket = opened.json()
    assert (state / "document-open" / f"{ticket['ticket']}{ticket['extension']}.ready").read_bytes() == raw
    # исследование Каталиста читает документ через objects.text (research.read): текст не из кэша
    with kb.transaction():                   # текст страниц — не кэш (0070): только с настройкой amemo.text_forget
        kb.execute("SELECT set_config('amemo.text_forget', 'on', true)")
        kb.execute("DELETE FROM object_text")
    assert QUOTE in objects.text(kb, store, oid, 1)[0]

    full = tmp_path / "full"
    bundle.export(kb, store=store, folder=full, selection=bundle.Selection(), agent=PERSON, with_files=True)
    [(digest,)] = kb.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = 1", (oid,))
    assert (full / "objects" / "sha256" / digest.split(":", 1)[1]).read_bytes() == raw
    picked = tmp_path / "picked"
    bundle.export(kb, store=store, folder=picked, selection=bundle.Selection(refs=(f"atm:{ref}",)), agent=PERSON,
                  with_files=True)
    assert len(list((picked / "objects" / "sha256").iterdir())) == 1
    notes = tmp_path / "notes.zip"
    notes_md.export(kb, store=store, out=notes, selection=bundle.Selection(refs=(f"atm:{ref}",)), agent=PERSON)
    with zipfile.ZipFile(notes) as z:
        assert raw in [z.read(name) for name in z.namelist()]
    assert no_copies(store)

    # подборка без файлов в базу, где тот же файл лежит на месте: файл известен, цитата сверена
    db.prepare(pg2)
    bare = tmp_path / "bare"
    bundle.export(kb, store=store, folder=bare, selection=bundle.Selection(refs=(f"atm:{ref}",)), agent=PERSON)
    docs2 = make_docs(store2.docs)
    objects.ingest(pg2, store2, docs2, MD, agent=PERSON)
    bundle.import_(pg2, store2, bare, agent=PERSON)
    assert verdict(pg2, ref) == "ok"
    assert no_copies(store2)

