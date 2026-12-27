"""Файлы без пути (литература, lit-8; спецификация, раздел 6.3): П6.8, П6.9, П6.4 (/documents/find), П10.36."""
import hashlib
import json
import os

from amemo import backup, places, records
from amemo.service import tickets

PDF = (b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj "
       b"3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n")
ADD = "/api/v1/documents/add"
BYTES = {"Content-Type": "application/octet-stream"}
NOTHING = {"bound": 0, "found": 0, "total": 0, "cut": False}      # the answer of /documents/find: nothing waits


def _pdf(tag: str) -> bytes:
    return PDF + f"%{tag}\n".encode()


def _client(serve, tmp_path):
    client = serve({"AMEMO_DOCS": str(tmp_path / "docs"), "AMEMO_STATE": str(tmp_path / "state")})
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"}).raise_for_status()
    return client


def _drop(client, name, data):
    got = client.post(ADD, params={"name": name, "source": "drop"}, content=data, headers=BYTES)
    assert got.status_code == 200, got.text
    return got.json()["added"][0]


def test_the_guard_lets_a_dropped_file_through_as_bytes_and_nothing_else(tmp_path):
    """no-path-0: documents/add takes application/octet-stream (a drop, «Выбрать»); other routes still refuse it."""
    from starlette.applications import Starlette
    from starlette.responses import Response
    from starlette.routing import Route

    from amemo import settings
    from amemo.service import session

    def ok(request):
        return Response(status_code=204)

    app = Starlette(routes=[Route(ADD, ok, methods=["POST"]), Route("/api/v1/documents/{id:uuid}", ok,
                                                                    methods=["POST"]),
                            Route("/api/v1/references/import/inspect", ok, methods=["POST"]),
                            Route("/api/v1/references/import", ok, methods=["POST"]),
                            Route("/api/v1/references/export", ok, methods=["POST"])])
    guard = session.Guard(app, settings=settings.load({"AMEMO_STATE": str(tmp_path)}), secret="s")

    def refused(path, media):
        scope = {"type": "http", "method": "POST", "path": path, "app": app, "query_string": b"",
                 "headers": [(b"host", b"127.0.0.1"), (b"content-type", media.encode())]}
        try:
            got = guard._refusal(scope)
        except Exception:                       # past the guard of the body: the rest needs a running service
            return None
        return got.status_code if got is not None else None

    assert refused(ADD, "application/octet-stream") != 415
    assert refused(ADD, "text/plain") == 415
    assert refused("/api/v1/documents/0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5b", "application/octet-stream") == 415
    # lit-27: a reference list goes to the import as bytes (read-8 import-second-0)
    assert refused("/api/v1/references/import/inspect", "application/octet-stream") != 415
    assert refused("/api/v1/references/import", "application/octet-stream") != 415
    assert refused("/api/v1/references/import", "text/plain") == 415
    assert refused("/api/v1/references/export", "application/octet-stream") == 415


def _held_files(tmp_path):
    root = tmp_path / "state" / "held"
    return sorted(p.name for p in root.iterdir()) if root.is_dir() else []


def test_p6_9_a_dropped_file_found_in_a_known_place_is_in_place_one_in_the_trash_stays_held(
        serve, pg, tmp_path, monkeypatch):
    monkeypatch.setattr(places, "TEMP_ROOTS", (tmp_path / "Trash",))
    (tmp_path / "docs" / "Статьи").mkdir(parents=True)
    (tmp_path / "docs" / "Статьи" / "обзор.pdf").write_bytes(_pdf("review"))
    (tmp_path / "Trash").mkdir()
    (tmp_path / "Trash" / "старое.pdf").write_bytes(_pdf("old"))
    client = _client(serve, tmp_path)
    found = _drop(client, "обзор.pdf", _pdf("review"))
    assert found["state"] == "in_place" and _held_files(tmp_path) == []
    # the person once pointed at the trash folder: a file found only there keeps its bytes held
    assert client.post("/api/v1/documents/find", json={"paths": [str(tmp_path / "Trash")]}).json() == NOTHING
    trash = _drop(client, "старое.pdf", _pdf("old"))
    assert trash["state"] == "no_place" and len(_held_files(tmp_path)) == 1
    assert pg.execute("SELECT count(*) FROM object_place WHERE object_id = %s", (trash["id"],)).fetchone()[0] == 1


def test_p6_8_held_bytes_survive_a_restart_save_puts_them_in_uploads_delete_keeps_a_cited_file(
        serve, pg, tmp_path, monkeypatch):
    monkeypatch.setattr(places, "TEMP_ROOTS", ())
    (tmp_path / "docs").mkdir()
    client = _client(serve, tmp_path)
    one = _drop(client, "журнал.pdf", _pdf("journal"))
    two = _drop(client, "замеры.pdf", _pdf("readings"))
    assert one["state"] == two["state"] == "no_place" and len(_held_files(tmp_path)) == 2
    again = _client(serve, tmp_path)                                  # a restart of the service
    rows = {r["object"]: r for r in again.get("/api/v1/documents").json()["items"]}
    assert rows[one["id"]]["state"] == rows[two["id"]]["state"] == "no_place"
    assert again.get("/api/v1/documents/held").json()["count"] == 2
    # a cited file is not deleted: «Записи: 1»
    digest = rows[one["id"]]["digest"]
    records.commit(pg, [records.Item("atom", {"kind": "note", "label": {"ru": "Журнал"}, "body": {"ru": "Запись"},
                                              "sources": [{"object": f"obj:{one['id']}", "object_version": 1,
                                                           "digest": digest, "quote": "журнал"}]})],
                   agent="person:ann")
    got = again.delete(f"/api/v1/documents/held/{digest}")
    assert got.status_code == 409 and got.json()["code"] == "records" and got.json()["count"] == 1
    assert len(_held_files(tmp_path)) == 2
    # the line of the care says it before the press: which of them cannot be deleted
    [line] = [x for x in again.get("/api/v1/documents/care").json()["lines"] if x["code"] == "no_place"]
    assert [(f["name"], f["cited"]) for f in line["files"]] == [("журнал.pdf", 1), ("замеры.pdf", 0)]
    other = rows[two["id"]]["digest"]
    assert again.delete(f"/api/v1/documents/held/{other}").json() == {"deleted": 1, "left": 1}
    assert len(_held_files(tmp_path)) == 1
    # «Сохранить»: the held bytes go to «Загрузки», the store of copies stays empty
    assert again.post("/api/v1/documents/held/save", json={}).json() == {"saved": 1}
    assert (tmp_path / "docs" / "Загрузки" / "журнал.pdf").read_bytes() == _pdf("journal")
    assert _held_files(tmp_path) == []
    store = tmp_path / "objects"
    assert not store.exists() or not any(p.is_file() for p in store.rglob("*"))
    rows = {r["object"]: r for r in again.get("/api/v1/documents").json()["items"]}
    assert rows[one["id"]]["state"] == "in_place"
    # «Удалить» touches only rows «Без места»
    assert again.delete(f"/api/v1/documents/held/{digest}").json() == {"deleted": 0, "left": 0}


def test_p6_4_the_ticket_of_pick_folder_works_once(serve, pg, tmp_path):
    (tmp_path / "folder").mkdir()
    client = _client(serve, tmp_path)
    root = tmp_path / "state" / tickets.ADD
    root.mkdir(parents=True, exist_ok=True)
    ticket = "0193b7c2-5e1a-7d40-9f2e-0000000000bb"
    (root / f"{ticket}.ready").write_text(json.dumps({"kind": "folder", "paths": [str(tmp_path / "folder")]}))
    assert client.post("/api/v1/documents/find", json={"ticket": ticket}).json() == NOTHING
    got = client.post("/api/v1/documents/find", json={"ticket": ticket})
    assert got.status_code == 409 and got.json()["code"] == "ticket_unavailable"
    model = serve({"AMEMO_DOCS": str(tmp_path / "docs"), "AMEMO_STATE": str(tmp_path / "state")})
    got = model.post("/api/v1/documents/find", json={"paths": [str(tmp_path / "folder")]})
    assert got.status_code == 403 and got.json()["code"] == "person_required"      # П6.3


def test_p10_36_the_snapshot_carries_the_held_bytes(serve, pg, dsn, tmp_path, monkeypatch):
    monkeypatch.setattr(places, "TEMP_ROOTS", ())
    (tmp_path / "docs").mkdir()
    client = _client(serve, tmp_path)
    _drop(client, "без-места.pdf", _pdf("nowhere"))
    made = backup.snapshot(dsn, tmp_path / "objects", tmp_path / "snapshots", docs=tmp_path / "docs",
                           held=tmp_path / "state")
    held = made["held"]
    assert len(held) == 1 and made["objects"]["missing"] == []
    copied = os.path.join(made["path"], "held", held[0]["file"])
    assert open(copied, "rb").read() == _pdf("nowhere")


def test_a_held_file_deleted_later_does_not_stop_the_snapshot(serve, pg, dsn, tmp_path, monkeypatch):
    """no-path-1: a file «Без места» is a file outside the store, also after «Удалить»: listed as missing."""
    monkeypatch.setattr(places, "TEMP_ROOTS", ())
    (tmp_path / "docs").mkdir()
    client = _client(serve, tmp_path)
    dropped = _drop(client, "удалённый.pdf", _pdf("deleted"))
    digest = {r["object"]: r for r in client.get("/api/v1/documents").json()["items"]}[dropped["id"]]["digest"]
    assert client.delete(f"/api/v1/documents/held/{digest}").json() == {"deleted": 1, "left": 0}
    made = backup.snapshot(dsn, tmp_path / "objects", tmp_path / "snapshots", docs=tmp_path / "docs",
                           held=tmp_path / "state")
    assert "held" not in made and len(made["objects"]["missing"]) == 1       # held is listed only when not empty


def test_a_dropped_file_goes_only_to_the_person_until_for_ai(serve, pg, tmp_path, monkeypatch):
    """no-path-3: rule 4 of 6.2 holds for a file «Без места», also after «Удалить»."""
    monkeypatch.setattr(places, "TEMP_ROOTS", ())
    (tmp_path / "docs").mkdir()
    client = _client(serve, tmp_path)
    oid = _drop(client, "договор.pdf", _pdf("contract"))["id"]
    model = serve({"AMEMO_DOCS": str(tmp_path / "docs"), "AMEMO_STATE": str(tmp_path / "state")})   # no cookie
    urls = (f"/api/v1/objects/{oid}/versions/1/content", f"/api/v1/objects/{oid}/versions/1/text")
    for url in urls:
        got = model.get(url)
        assert got.status_code == 403 and got.json()["code"] == "person_required", url
    digest = {r["object"]: r for r in client.get("/api/v1/documents").json()["items"]}[oid]["digest"]
    assert client.delete(f"/api/v1/documents/held/{digest}").json() == {"deleted": 1, "left": 0}
    got = model.get(urls[1])
    assert got.status_code == 403 and got.json()["code"] == "person_required"


def test_after_delete_the_row_says_not_found_and_never_copy(serve, pg, tmp_path, monkeypatch):
    """no-path-5: «Удалить» erases the only bytes; the list says «Не найден», as the page of the object does."""
    monkeypatch.setattr(places, "TEMP_ROOTS", ())
    (tmp_path / "docs").mkdir()
    client = _client(serve, tmp_path)
    oid = _drop(client, "черновик.pdf", _pdf("draft"))["id"]
    digest = {r["object"]: r for r in client.get("/api/v1/documents").json()["items"]}[oid]["digest"]
    assert client.delete(f"/api/v1/documents/held/{digest}").json() == {"deleted": 1, "left": 0}
    row = {r["object"]: r for r in client.get("/api/v1/documents").json()["items"]}[oid]
    assert row["state"] == "not_found"


def test_a_dropped_pdf_with_a_text_layer_is_read_by_its_name(serve, pg, tmp_path, monkeypatch):
    """no-path-2: the bytes lie under <uuid>.part, the text is read by the name the person dropped."""
    import pymupdf

    monkeypatch.setattr(places, "TEMP_ROOTS", ())
    (tmp_path / "docs").mkdir()
    doc = pymupdf.open()
    page = doc.new_page()
    for k in range(6):
        page.insert_text((50, 72 + 20 * k), f"Wind load on the facade is 0.6 kPa by calculation, line {k}.")
    data = doc.tobytes()
    client = _client(serve, tmp_path)
    oid = _drop(client, "статья.pdf", data)["id"]
    got = client.get(f"/api/v1/objects/{oid}/versions/1/text")
    assert got.status_code == 200 and "facade" in json.dumps(got.json())


def test_p6_21_a_pdf_of_the_capture_field_is_a_source_that_nothing_copies(serve, pg, tmp_path, monkeypatch):
    """«Запись» sends a document as bytes (source=capture): it is cited by its page and quote, held «Без места», and
    neither the documents folder nor the store of amemo gets a copy; a picture is stored as before."""
    from amemo.ocfl_store import ObjectStore
    from samples import make_pdf
    from test_capture_drafts import note
    from test_service_4d import _upload

    monkeypatch.setattr(places, "TEMP_ROOTS", ())
    docs = tmp_path / "docs"
    docs.mkdir()
    client = _client(serve, tmp_path)
    quote = "Ветровая нагрузка на фасад равна 0,6 кПа"
    other = "Лист отчёта о ветровой нагрузке на фасады этого здания"      # a page under 50 characters reads as a scan
    pages = [f"<p>{quote if n == 3 else other}, страница {n}.</p>" for n in range(1, 6)]
    data = make_pdf(tmp_path / "made" / "отчёт.pdf", pages).read_bytes()
    (tmp_path / "made" / "отчёт.pdf").unlink()
    got = client.post(ADD, params={"name": "отчёт.pdf", "source": "capture"}, content=data, headers=BYTES)
    assert got.status_code == 200, got.text
    added = got.json()["added"][0]
    assert added["state"] == "no_place" and added["card"]
    picture = _upload(client, b"\x89PNG picture", name="схема.png").json()
    view = client.get(f"/api/v1/objects/{added['id']}").json()
    proposal = note("Нагрузка из отчёта.")[0]
    proposal["payload"]["sources"] = [{"object": f"obj:{added['id']}", "object_version": added["version"],
                                       "digest": view["versions"][0]["digest"],
                                       "selectors": [{"type": "page", "value": "3"}], "quote": quote}]
    proposal["payload"]["attachments"] = [{"object": f"obj:{picture['id']}", "object_version": 1}]
    saved = client.post("/api/v1/submit", json={"proposals": [proposal], "client_key": "capture-pdf-in-place"})
    assert saved.status_code == 200, saved.text
    record = client.get(f"/api/v1/records/{saved.json()['records'][0]['ref']}").json()
    assert [s["quote"] for s in record["sources"]] == [quote]
    assert not [p.name for p in docs.rglob("*") if p.suffix == ".pdf"]
    assert len([p.name for p in docs.rglob("*") if p.suffix == ".png"]) == 1
    assert ObjectStore(tmp_path / "objects", docs).head(added["id"]) == 0
    row = {r["object"]: r for r in client.get("/api/v1/documents").json()["items"]}[added["id"]]
    assert row["state"] == "no_place" and len(_held_files(tmp_path)) == 1


def test_a_document_over_the_old_limit_is_taken_and_one_over_the_upload_limit_refused(serve, pg, tmp_path, monkeypatch):
    """A PDF of the capture field may be as large as any upload: the bytes go to the disk, not to the memory."""
    from amemo.service import http_held

    monkeypatch.setattr(places, "TEMP_ROOTS", ())
    (tmp_path / "docs").mkdir()
    client = _client(serve, tmp_path)
    assert http_held.UPLOAD_LIMIT > 1024**3
    monkeypatch.setattr(http_held, "UPLOAD_LIMIT", 100)
    got = client.post(ADD, params={"name": "атлас.pdf", "source": "capture"}, content=_pdf("atlas"), headers=BYTES)
    assert got.status_code == 413 and got.json()["code"] == "document_too_large"
    assert _held_files(tmp_path) == [] and not list((tmp_path / "state" / "held-incoming").iterdir())


def test_a_search_that_stops_at_the_limit_says_so(tmp_path):
    """no-path-7: the walk of a large folder stops at its limit and says so («Укажите папку точнее»); a folder walked
    to its end does not, however many files lie in it."""
    from amemo import held

    for k in range(5):
        (tmp_path / f"{k}.txt").write_bytes(b"x")
    flat: list = []
    assert held._search([tmp_path], "нет.pdf", 3, "sha256:0", limit=2, cut=flat) is None and flat == []
    deep = tmp_path / "глубже" / "нет.pdf"
    deep.parent.mkdir()
    deep.write_bytes(b"pdf")
    digest = held._sha(deep)
    cut: list = []
    assert held._search([tmp_path], "нет.pdf", 3, digest, limit=2, cut=cut) is None and cut == [True]
    found: list = []
    assert held._search([tmp_path, deep.parent], "нет.pdf", 3, digest, limit=2, cut=found) == deep and found == []
    assert held._search([tmp_path], "нет.pdf", 3, digest, limit=10, cut=found) == deep and found == []


def test_many_files_are_looked_for_in_one_walk_of_the_folder(tmp_path, monkeypatch):
    from amemo import held

    data = {name: _pdf(name) for name in ("a", "b", "c")}
    for name in ("a", "b"):
        (tmp_path / f"{name}.pdf").write_bytes(data[name])
    (tmp_path / "b.pdf").rename(tmp_path / "другое имя.pdf")
    wanted = [("sha256:" + hashlib.sha256(d).hexdigest(), f"{n}.pdf", len(d)) for n, d in data.items()]
    walks, walk = [], os.walk
    monkeypatch.setattr(os, "walk", lambda top, *a, **kw: walks.append(top) or walk(top, *a, **kw))
    got = held._search_all([tmp_path], wanted, limit=10)
    assert {d: f.name for d, f in got.items()} == {wanted[0][0]: "a.pdf", wanted[1][0]: "другое имя.pdf"}
    assert walks == [tmp_path]


def test_a_search_of_a_job_pauses_between_the_files_of_a_folder(tmp_path, monkeypatch):
    """«Стоп» waited for the whole folder: the walk had no place between two steps."""
    from amemo import held

    monkeypatch.setattr(held, "PAUSE", 2)
    for k in range(6):
        (tmp_path / f"{k}.txt").write_bytes(b"x" * k)
    data = _pdf("a")
    (tmp_path / "другое имя.pdf").write_bytes(data)
    digest = "sha256:" + hashlib.sha256(data).hexdigest()
    got = list(held.search([tmp_path], [(digest, "a.pdf", len(data))], limit=10))
    assert [one for one in got if one] == [(digest, tmp_path / "другое имя.pdf")]
    assert got.count(None) == 4                             # the folder itself, then every second file of seven


def test_a_folder_past_the_limit_of_folders_is_named_unless_a_taken_one_holds_it(tmp_path, monkeypatch):
    from types import SimpleNamespace

    from amemo import held

    monkeypatch.setattr(held, "FOLDERS_MAX", 2)
    monkeypatch.setattr(held, "_remembered", list)
    docs, inside, hidden, far, farther = (tmp_path / p for p in ("docs", "docs/статьи", "docs/.old", "far", "farther"))
    for folder in (docs, inside, hidden, far, farther):
        folder.mkdir()

    def look(*known):
        def execute(sql):
            forms = [places.form(p) for p in known]
            rows = [("object_place",)] if "to_regclass" in sql else [(f.host, f.value + "/") for f in forms]
            return SimpleNamespace(fetchone=lambda: rows[0], fetchall=lambda: rows)
        cut: list = []
        return held._folders(SimpleNamespace(execute=execute), docs, cut=cut), cut
    assert look(far, inside) == ([docs, far], [])
    assert look(inside, far) == ([docs, far], [])               # the walk of docs reads the inner one too
    assert look(far, farther) == ([docs, far], [True])
    assert look(far, hidden) == ([docs, far], [True])           # the walk of docs passes a hidden folder by


def test_a_drop_that_was_not_looked_for_everywhere_says_so_and_its_bytes_are_held(serve, pg, tmp_path, monkeypatch):
    from amemo import held

    monkeypatch.setattr(places, "TEMP_ROOTS", ())
    (tmp_path / "docs" / "глубже").mkdir(parents=True)
    (tmp_path / "docs" / "а.txt").write_bytes(b"x")
    (tmp_path / "docs" / "глубже" / "б.pdf").write_bytes(_pdf("b"))
    client = _client(serve, tmp_path)
    with monkeypatch.context() as m:
        m.setattr(held, "SEARCH_MAX", 0)
        got = _drop(client, "б.pdf", _pdf("b"))
    assert (got["state"], got.get("cut")) == ("no_place", True) and len(_held_files(tmp_path)) == 1
    everywhere = _drop(client, "в.pdf", _pdf("c"))
    assert everywhere["state"] == "no_place" and "cut" not in everywhere


def _backup_file(folder, data):
    """data as an autobackup keeps it: <own folder>/files/<two letters>/<sha256>."""
    name = hashlib.sha256(data).hexdigest()
    file = folder / "amemo-DESKTOP-3f9a1c07" / "files" / name[:2] / name
    file.parent.mkdir(parents=True)
    file.write_bytes(data)
    return file


def test_a_file_of_a_backup_is_never_a_place_of_a_document(tmp_path, monkeypatch):
    """The rotation of a backup deletes its files (a20): the last copy of the person's bytes would go with them."""
    from amemo import held

    monkeypatch.setattr(places, "TEMP_ROOTS", ())
    monkeypatch.setattr(places, "DOCS_ROOTS", [tmp_path])
    data = _pdf("a")
    kept = _backup_file(tmp_path / "Бэкапы", data)
    wanted = [("sha256:" + hashlib.sha256(data).hexdigest(), kept.name, len(data))]
    for folder in (tmp_path, kept.parents[2], kept.parent):         # also when the walk begins inside the backup
        assert held._search_all([folder], wanted, limit=100) == {}
    assert not places.counts(kept) and not places.counter()(str(kept))
    own = tmp_path / "amemo-notes" / "a.pdf"                        # an ordinary folder with a name of that kind
    own.parent.mkdir()
    own.write_bytes(data)
    assert held._search_all([tmp_path], wanted, limit=100) == {wanted[0][0]: own}
    assert places.counts(own) and places.counter()(str(own))


def test_bytes_dropped_into_the_window_stay_held_when_only_a_backup_has_them(serve, pg, tmp_path, monkeypatch):
    monkeypatch.setattr(places, "TEMP_ROOTS", ())
    (tmp_path / "docs").mkdir()
    _backup_file(tmp_path / "docs", _pdf("a"))
    client = _client(serve, tmp_path)
    assert _drop(client, "а.pdf", _pdf("a"))["state"] == "no_place" and len(_held_files(tmp_path)) == 1
    asked = client.post("/api/v1/documents/find", json={"paths": [str(tmp_path / "docs")]}).json()
    assert asked["bound"] == asked["found"] == 0 and len(_held_files(tmp_path)) == 1
    # only the row of held bytes, which is gone from its start (objects.add_held)
    assert pg.execute("SELECT count(*) FROM object_place WHERE gone_at IS NULL").fetchone()[0] == 0


def test_a_document_picked_in_a_temporary_folder_is_held_and_let_go_when_it_has_a_place(
        serve, pg, tmp_path, monkeypatch):
    """no-path-4: a path inside a temporary folder is noted and its bytes are held all the same («Без места»);
    the same bytes added later from the documents folder let the held bytes go («На месте»)."""
    monkeypatch.setattr(places, "TEMP_ROOTS", (tmp_path / "Temp",))
    (tmp_path / "Temp").mkdir()
    (tmp_path / "docs").mkdir()
    attachment = tmp_path / "Temp" / "вложение.pdf"
    attachment.write_bytes(_pdf("attachment"))
    client = _client(serve, tmp_path)
    oid = client.post(ADD, json={"paths": [str(attachment)]}).json()["added"][0]["id"]
    assert len(_held_files(tmp_path)) == 1
    attachment.unlink()                                               # the system cleans its temporary folder
    row = {r["object"]: r for r in client.get("/api/v1/documents").json()["items"]}[oid]
    assert row["state"] == "no_place"
    kept = tmp_path / "docs" / "вложение.pdf"
    kept.write_bytes(_pdf("attachment"))
    client.post(ADD, json={"paths": [str(kept)]}).raise_for_status()
    assert _held_files(tmp_path) == []
    row = {r["object"]: r for r in client.get("/api/v1/documents").json()["items"]}[oid]
    assert row["state"] == "in_place"
