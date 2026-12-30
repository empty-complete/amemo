"""Файл переехал (литература, lit-9; спецификация, раздел 6.5): П6.11, П6.4 (…/place)."""
import json
import shutil

import pytest

import contract
from amemo import api, copies, held, moved, objects, places
from amemo.ids import uuid7
from amemo.service import tickets
from samples import make_pdf

PAGE = "<p>Журнал наблюдений станции МС-1: скорость ветра, температура, влажность за январь.</p>"


def _add(pg, store, file):
    return objects.add_file(pg, store, file, agent="person:ann").version


def test_p6_11_a_moved_file_is_found_by_size_then_fingerprint_another_with_the_same_name_is_refused(
        pg, store, tmp_path):
    first = make_pdf(tmp_path / "elsewhere" / "журнал.pdf", [PAGE])
    v = _add(pg, store, first)
    # moved within the same folder under another name: found by size, then fingerprint
    shutil.move(first, tmp_path / "elsewhere" / "журнал-январь.pdf")
    found = objects.locate(pg, store, v.object_id, v.n)
    assert found.name == "журнал-январь.pdf"
    live = pg.execute("SELECT count(*) FROM object_place WHERE object_id = %s AND gone_at IS NULL",
                      (v.object_id,)).fetchone()[0]
    gone = pg.execute("SELECT count(*) FROM object_place WHERE object_id = %s AND gone_at IS NOT NULL",
                      (v.object_id,)).fetchone()[0]
    assert (live, gone) == (1, 1)
    # a file with the same name and other bytes is not it: «Указать» refuses it
    other = make_pdf(tmp_path / "other" / "журнал.pdf", ["<p>Другой журнал другой станции.</p>"])
    with pytest.raises(moved.MovedError) as e:
        moved.bind(pg, store, v.object_id, v.n, other, agent="person:ann")
    assert e.value.code == "other_file"
    # moved into the documents folder: found there
    (tmp_path / "docs").mkdir(exist_ok=True)
    shutil.move(found, tmp_path / "docs" / "журнал.pdf")
    assert objects.locate(pg, store, v.object_id, v.n) == tmp_path / "docs" / "журнал.pdf"


def test_find_folder_binds_the_documents_not_found(pg, store, tmp_path):
    a = _add(pg, store, make_pdf(tmp_path / "old" / "a.pdf", ["<p>Первый отчёт об испытаниях.</p>"]))
    _add(pg, store, make_pdf(tmp_path / "old" / "b.pdf", ["<p>Второй отчёт об испытаниях.</p>"]))
    shutil.move(tmp_path / "old", tmp_path / "moved-away")
    (tmp_path / "new").mkdir()
    shutil.move(tmp_path / "moved-away" / "a.pdf", tmp_path / "new" / "a.pdf")
    found, total = moved.find_folder(pg, store, tmp_path / "new", agent="person:ann")
    assert (found, total) == (1, 2)
    assert objects.file_state(pg, store, a.object_id, a.n) == "in_place"


def test_a_search_that_a_limit_stopped_says_so(pg, store, tmp_path, monkeypatch):
    """«Найти», «Проверить файлы» and opening stopped at a limit of the folder and called the file not found."""
    v = _add(pg, store, make_pdf(tmp_path / "old" / "a.pdf", [PAGE]))
    deep = tmp_path / "docs" / "глубже"
    deep.mkdir(parents=True, exist_ok=True)
    (tmp_path / "docs" / "x.txt").write_text("x", encoding="utf-8")
    shutil.move(tmp_path / "old" / "a.pdf", deep / "a.pdf")
    with monkeypatch.context() as m:
        m.setattr(moved, "FOLDER_MAX", 0)
        m.setattr(held, "SEARCH_MAX", 0)
        found, opened = [], []
        assert moved.find_folder(pg, store, tmp_path / "docs", agent="person:ann", cut=found) == (0, 1)
        assert moved.check_all(pg, store, agent="person:ann") == {"not_found": 1, "changed": 0, "cut": True}
        with pytest.raises(objects.NotHere):
            objects.locate(pg, store, v.object_id, v.n, cut=opened)
        assert found == opened == [True]
    assert moved.check_all(pg, store, agent="person:ann") == {"not_found": 0, "changed": 0}


def test_opening_a_lost_file_says_that_not_every_folder_was_searched(serve, pg, tmp_path, monkeypatch):
    monkeypatch.setattr(places, "TEMP_ROOTS", ())
    deep = tmp_path / "docs" / "глубже"
    deep.mkdir(parents=True)
    (tmp_path / "docs" / "x.txt").write_text("x", encoding="utf-8")
    client = serve({"AMEMO_DOCS": str(tmp_path / "docs"), "AMEMO_STATE": str(tmp_path / "state")})
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"}).raise_for_status()
    file = make_pdf(tmp_path / "away" / "отчёт.pdf", [PAGE])
    added = client.post("/api/v1/documents/add", json={"paths": [str(file)]}).json()["added"][0]
    shutil.move(file, deep / "отчёт.pdf")
    url, body = f"/api/v1/documents/{added['id']}/open", {"version": added["version"]}
    content = f"/api/v1/objects/{added['id']}/versions/{added['version']}/content"
    tab = {"Accept": "text/html,*/*;q=0.8", "Accept-Language": "ru"}
    with monkeypatch.context() as m:
        m.setattr(held, "SEARCH_MAX", 0)
        lost = client.post(url, json=body)
        look, asked, line = client.head(content), client.get(content), client.get(content, headers=tab)
    assert lost.status_code == 404 and lost.json()["cut"] is True, lost.text
    # the panel of a source asks by HEAD: no body, so the header says it; a tab of the browser gets the words
    assert look.status_code == 404 and look.headers["x-amemo-cut"] == "1"
    assert contract.check(asked, "/objects/{id}/versions/{n}/content")["cut"] is True
    assert (line.status_code, line.text) == (404, "Файл не найден. Искали не везде.")
    assert client.post(url, json=body).status_code == 200
    assert "x-amemo-cut" not in client.head(content).headers


def test_p6_4_the_ticket_of_locate_works_once(serve, pg, tmp_path):
    client = serve({"AMEMO_DOCS": str(tmp_path / "docs"), "AMEMO_STATE": str(tmp_path / "state")})
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"}).raise_for_status()
    file = make_pdf(tmp_path / "away" / "отчёт.pdf", [PAGE])
    added = client.post("/api/v1/documents/add", json={"paths": [str(file)]}).json()["added"][0]
    root = tmp_path / "state" / tickets.ADD
    root.mkdir(parents=True, exist_ok=True)
    ticket = "0193b7c2-5e1a-7d40-9f2e-0000000000cc"
    (root / f"{ticket}.ready").write_text(json.dumps({"kind": "file", "paths": [str(file)]}))
    url = f"/api/v1/objects/{added['id']}/versions/{added['version']}/place"
    assert client.post(url, json={"ticket": ticket}).json() == {"state": "in_place"}
    got = client.post(url, json={"ticket": ticket})
    assert got.status_code == 409 and got.json()["code"] == "ticket_unavailable"


def test_another_file_met_by_locate_joins_the_card_by_the_same_ticket(serve, pg, tmp_path):
    """6.5: «Это другой файл.» and «Ещё файл»: the file the person has just chosen is added and joins the card as one
    more file of the same work, without a second dialog; the ticket still works once."""
    client = serve({"AMEMO_DOCS": str(tmp_path / "docs"), "AMEMO_STATE": str(tmp_path / "state")})
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"}).raise_for_status()
    file = make_pdf(tmp_path / "away" / "отчёт.pdf", [PAGE])
    added = client.post("/api/v1/documents/add", json={"paths": [str(file)]}).json()["added"][0]
    file.unlink()
    other = make_pdf(tmp_path / "away" / "скан.pdf", ["<p>Скан того же отчёта с другой печатью.</p>"])
    root = tmp_path / "state" / tickets.ADD
    root.mkdir(parents=True, exist_ok=True)
    ticket = "0193b7c2-5e1a-7d40-9f2e-0000000000cd"
    (root / f"{ticket}.ready").write_text(json.dumps({"kind": "file", "paths": [str(other)]}))
    url = f"/api/v1/objects/{added['id']}/versions/{added['version']}/place"
    got = client.post(url, json={"ticket": ticket})
    assert got.status_code == 409 and got.json()["code"] == "other_file"
    second = client.post("/api/v1/documents/add", json={"ticket": ticket}).json()["added"][0]
    assert client.post("/api/v1/documents/add", json={"ticket": ticket}).json()["code"] == "ticket_unavailable"
    assert list(root.iterdir()) == []
    joined = client.post(f"/api/v1/documents/{added['card']}/files",
                         json={"object": second["id"], "version": second["version"]})
    assert joined.json() == {"added": True}
    card = client.get(f"/api/v1/documents/{added['card']}").json()
    assert {f["object"] for f in card["files"]} == {added["id"], second["id"]}


def test_p7_7_after_a_file_is_bound_the_own_check_runs_and_catalyst_can_compare_the_record(
        pg, pg2, monkeypatch, store, store2, docs, tmp_path):
    """П7.7: подборка без файлов — источник no_file, пункт imported ждёт молча; «Указать» тот же файл — своя сверка
    даёт ok, и пункт сам переходит Каталисту: запись всё ещё needs_review, закрыть её вопрос может только сравнение."""
    from amemo import bundle, lookup, review
    from test_bundle_import import OTHER, _export, _prepare, _seed, _source_row

    _prepare(pg, monkeypatch); _prepare(pg2, monkeypatch)
    refs = _seed(pg, store, docs)
    _export(pg, store, tmp_path / "bare", with_files=False)
    r = bundle.import_(pg2, store2, tmp_path / "bare", agent=OTHER)
    assert _source_row(pg2, refs["@m"]) == ("no_file", None)
    [item] = [q for q in r.queued if q["reason"] == "imported"]
    assert review.lane(pg2, item["id"]) == "quiet"
    oid = lookup.get(pg2, "atom", refs["@m"])["sources"][0]["object"].split(":", 1)[1]
    elsewhere = tmp_path / "elsewhere" / "заметка.md"
    elsewhere.parent.mkdir()
    shutil.copyfile(docs / "заметка.md", elsewhere)
    moved.bind(pg2, store2, oid, 1, elsewhere, agent="person:ann")
    assert _source_row(pg2, refs["@m"])[0] == "ok"
    assert review.item(pg2, item["id"])["state"] == "queued" and review.lane(pg2, item["id"]) == "catalyst"


def test_a_known_file_renamed_onto_another_path_is_not_a_new_version_of_it(pg, store, tmp_path):
    a = _add(pg, store, make_pdf(tmp_path / "work" / "a.pdf", ["<p>Отчёт А об испытаниях.</p>"]))
    b = _add(pg, store, make_pdf(tmp_path / "work" / "b.pdf", ["<p>Отчёт Б о других испытаниях.</p>"]))
    (tmp_path / "docs").mkdir(exist_ok=True)
    shutil.move(tmp_path / "work" / "a.pdf", tmp_path / "docs" / "a.pdf")
    shutil.move(tmp_path / "work" / "b.pdf", tmp_path / "work" / "a.pdf")
    assert moved.check_all(pg, store, agent="person:ann") == {"not_found": 0, "changed": 0}
    assert pg.execute("SELECT count(*) FROM object_version WHERE object_id = %s", (a.object_id,)).fetchone()[0] == 1
    assert objects.locate(pg, store, b.object_id, b.n) == tmp_path / "work" / "a.pdf"
    assert objects.locate(pg, store, a.object_id, a.n) == tmp_path / "docs" / "a.pdf"


def test_check_files_adds_no_version_to_a_file_of_a_cloud_crystal(pg, store, tmp_path):
    file = make_pdf(tmp_path / "work" / "общий.pdf", ["<p>Общий отчёт облачного кристалла.</p>"])
    v = _add(pg, store, file)
    remote = uuid7()
    pg.execute("INSERT INTO remote (id, name, url, token) VALUES (%s, 'team', 'https://team.example', 'amt_x')",
               (remote,))
    pg.execute("INSERT INTO sync_object (object_id, remote, origin) VALUES (%s, %s, 'local')", (v.object_id, remote))
    make_pdf(file, ["<p>Общий отчёт облачного кристалла, исправленный.</p>"])
    assert moved.check_all(pg, store, agent="person:ann")["changed"] == 0
    assert pg.execute("SELECT count(*) FROM object_version WHERE object_id = %s", (v.object_id,)).fetchone()[0] == 1


def test_p6_5_open_through_the_address_finds_a_file_renamed_in_its_folder(serve, pg, tmp_path):
    client = serve({"AMEMO_DOCS": str(tmp_path / "docs"), "AMEMO_STATE": str(tmp_path / "state")})
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"}).raise_for_status()
    file = make_pdf(tmp_path / "away" / "отчёт.pdf", [PAGE])
    added = client.post("/api/v1/documents/add", json={"paths": [str(file)]}).json()["added"][0]
    shutil.move(file, tmp_path / "away" / "отчёт-январь.pdf")
    got = client.post(f"/api/v1/documents/{added['id']}/open", json={"version": added["version"]})
    assert got.status_code == 200, got.text
    assert got.json()["extension"] == ".pdf"



def test_a_file_put_back_to_its_earlier_bytes_is_found_and_its_next_edit_is_seen(pg, store, tmp_path):
    """documents-pages-6: the restored file stayed «Не найден» for ever and its later edits were never noticed."""
    file = make_pdf(tmp_path / "away" / "журнал.pdf", [PAGE])
    v = _add(pg, store, file)
    first = file.read_bytes()
    make_pdf(file, [PAGE + "<p>Добавлены данные за февраль.</p>"])
    assert moved.check_all(pg, store, agent="person:ann") == {"not_found": 0, "changed": 1}
    file.write_bytes(first)                               # put back from a backup
    assert moved.check_all(pg, store, agent="person:ann") == {"not_found": 0, "changed": 0}
    assert api.object_view(pg, v.object_id, store)["back"] == 1          # the block «Файл» shows version 1
    make_pdf(file, [PAGE + "<p>Добавлены данные за март.</p>"])
    assert moved.check_all(pg, store, agent="person:ann") == {"not_found": 0, "changed": 1}
    assert pg.execute("SELECT max(n) FROM object_version WHERE object_id = %s", (v.object_id,)).fetchone()[0] == 3


def test_an_old_copy_does_not_stand_for_a_lost_last_version(pg, store, tmp_path):
    """documents-lookup-0, road A: version 1 kept as a copy by 0.1.0a18, version 2 edited under a19 and then moved
    away: the document is not found, «Найти» looks for version 2 and the card gets no version put back."""
    file = make_pdf(tmp_path / "away" / "журнал.pdf", [PAGE])
    v = _add(pg, store, file)
    copies.keep(pg, store, v.object_id, v.n, by="person:ann")
    pg.execute("UPDATE object_copy SET origin = 'before'")              # a copy of 0.1.0a18 is not followed
    make_pdf(file, [PAGE + "<p>Добавлены данные за февраль.</p>"])
    assert moved.check_all(pg, store, agent="person:ann") == {"not_found": 0, "changed": 1}
    (tmp_path / "hidden").mkdir()
    shutil.move(file, tmp_path / "hidden" / "журнал.pdf")
    view = api.object_view(pg, v.object_id, store)
    assert [x["state"] for x in view["versions"]] == ["copy", "not_found"] and "back" not in view
    assert moved.check_all(pg, store, agent="person:ann") == {"not_found": 1, "changed": 0}
    assert moved.find_folder(pg, store, tmp_path / "hidden", agent="person:ann") == (1, 1)
    assert objects.file_state(pg, store, v.object_id, 2) == "in_place"


def test_the_same_bytes_in_another_folder_do_not_hide_a_lost_last_version(pg, store, tmp_path):
    """documents-lookup-0, road B: one file added from two folders, the one in b edited and moved away: version 1
    in a does not make the document found."""
    a = make_pdf(tmp_path / "a" / "журнал.pdf", [PAGE])
    v = _add(pg, store, a)
    b = tmp_path / "b" / "журнал.pdf"
    b.parent.mkdir()
    shutil.copyfile(a, b)
    assert _add(pg, store, b).n == v.n
    make_pdf(b, [PAGE + "<p>Добавлены данные за февраль.</p>"])
    assert moved.check_all(pg, store, agent="person:ann") == {"not_found": 0, "changed": 1}
    (tmp_path / "hidden").mkdir()
    shutil.move(b, tmp_path / "hidden" / "журнал.pdf")
    assert "back" not in api.object_view(pg, v.object_id, store)
    assert moved.check_all(pg, store, agent="person:ann") == {"not_found": 1, "changed": 0}
    assert moved.find_folder(pg, store, tmp_path / "hidden", agent="person:ann") == (1, 1)


def test_find_binds_every_file_even_when_the_own_check_fails(pg, store, tmp_path, monkeypatch):
    """witness-programs-5: an error of the own check after the first file ended «Найти» and «Указать» with an error."""
    a = _add(pg, store, make_pdf(tmp_path / "old" / "a.pdf", ["<p>Первый отчёт об испытаниях.</p>"]))
    b = _add(pg, store, make_pdf(tmp_path / "old" / "b.pdf", ["<p>Второй отчёт об испытаниях.</p>"]))
    shutil.move(tmp_path / "old", tmp_path / "new")

    def broken(*args, **kwargs):
        raise RuntimeError("the own check failed")
    monkeypatch.setattr(moved, "recheck", broken)
    assert moved.find_folder(pg, store, tmp_path / "new", agent="person:ann") == (2, 2)
    assert objects.file_state(pg, store, b.object_id, b.n) == "in_place"
    shutil.move(tmp_path / "new" / "a.pdf", tmp_path / "a.pdf")
    moved.bind(pg, store, a.object_id, a.n, tmp_path / "a.pdf", agent="person:ann")
    assert objects.file_state(pg, store, a.object_id, a.n) == "in_place"


def test_opening_a_source_notices_a_file_changed_at_its_place(serve, pg, store, tmp_path, monkeypatch):
    """The source of a file edited a moment ago said «Файл не найден» until «Проверить файлы»: its look reads the file
    anew. The other bytes are not served for the quote, unless the text is the same."""
    monkeypatch.setattr(places, "TEMP_ROOTS", ())            # amemo holds the bytes of a file in a temporary folder
    client = serve({"AMEMO_DOCS": str(tmp_path / "docs"), "AMEMO_STATE": str(tmp_path / "state")})
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"}).raise_for_status()
    file = make_pdf(tmp_path / "away" / "отчёт.pdf", [PAGE])
    added = client.post("/api/v1/documents/add", json={"paths": [str(file)]}).json()["added"][0]
    url = f"/api/v1/objects/{added['id']}"

    def states():
        return [v["state"] for v in client.get(url).json()["versions"]]
    make_pdf(file, [PAGE + "<p>Добавлены данные за февраль.</p>"])
    with pytest.raises(api.CopyMissing):
        api.object_content(pg, store, added["id"], 1)                  # not for the person: the file is not read
    assert states() == ["not_found"]
    assert client.head(f"{url}/versions/1/content").status_code == 404
    assert states() == ["not_found", "in_place"]
    second = file.read_bytes()
    file.write_bytes(second + b"\n% saved again\n")
    got = client.get(f"{url}/versions/2/content")
    assert got.status_code == 200 and got.content == file.read_bytes()
    assert states() == ["not_found", "not_found", "in_place"]
    # the earlier bytes put back are no new version; the text is the same, so the first look already shows it
    file.write_bytes(second)
    assert client.head(f"{url}/versions/3/content").status_code == 200
    assert states() == ["not_found", "in_place", "not_found"]
