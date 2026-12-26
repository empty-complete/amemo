"""Файлы Zotero (литература, lit-35; спецификация 9.4): П9.26 — без базы; П9.5, П9.6 и чтение файлов против
поддельного Zotero — тесты с базой идут только в CI. Здесь же помощники тестов lit-35 (test_zotero_text,
test_zotero_quotes)."""
import hashlib
import uuid
from pathlib import Path
from types import SimpleNamespace

import pytest

import fake_zotero
from amemo import check, doc_jobs, objects
from amemo.check import Proposal
from amemo.zotero import files, read
from amemo.zotero.files import FileRefused
from test_service_write import PERSON

pytest_plugins = ["test_service_write"]

REPORT, FILE = "R2S3T4U5", "K2L3M4N5"
# у PDF поддельного Zotero шрифт без кириллицы: страницы, которые решает сам файл, — латиницей
LATIN = ["Report 17/2024. The object under test and its frame.",
         "Scheme of the sample mounting in the climate chamber.",
         "The thermal resistance of the sample was measured twice in the chamber.",
         "Annex A. Photographs of the sample before and after.",
         "Annex B. Records of the instruments for each night."]


@pytest.fixture
def zotero(tmp_path, monkeypatch):
    with fake_zotero.serve(tmp_path / "zotero") as fake:
        monkeypatch.setattr(files, "BASE", fake.base)       # the check of a quote asks this Zotero, not the default one
        yield fake


def put_file(zotero, key: str, pages: list, *, said: list | None = None, indexed: int | None = None) -> Path:
    """Файл вложения key — эти страницы; текст Zotero — said (по умолчанию те же) и indexedPages."""
    path = zotero.file_path(key)
    fake_zotero._pdf(path, pages)
    data = zotero.items()[key]["data"]
    data["md5"] = hashlib.md5(path.read_bytes()).hexdigest()
    data["mtime"] = int(path.stat().st_mtime * 1000)
    said = pages if said is None else said
    zotero.files[key] = {"pages": said, "indexedPages": len(said) if indexed is None else indexed}
    return path


def read_all(kb, store, docs, zotero) -> dict:
    """Включить Zotero, прочитать всю библиотеку и файлы вложений (работа zotero_files до конца)."""
    read.set_settings(kb, {"enabled": True, "whole": True})
    read.read(kb, store, docs, agent=PERSON, base=zotero.base)
    job = files.start(kb, agent=PERSON, base=zotero.base)
    doc_jobs.tick(kb, SimpleNamespace(store=store, forbidden=()), budget=60)
    return job


def version_of(kb, key: str) -> tuple:
    return kb.execute("SELECT z.object_id, z.n, v.digest FROM zotero_item z JOIN object_version v ON v.object_id = "
                      "z.object_id AND v.n = z.n WHERE z.attachment_key = %s", (key,)).fetchone()


def cite(kb, store, docs, key: str, page: int, quote: str, *, agent=PERSON, label="Образец испытан в камере"):
    """Факт с цитатой со страницы page файла вложения key: (итог сверки, страница, результат submit)."""
    object_id, n, digest = version_of(kb, key)
    body = {"ref": "@q", "kind": "fact", "label": {"ru": label},
            "summary_plain": {"ru": "Сопротивление образца измерено в камере."},
            "sources": [{"object": f"obj:{object_id}", "object_version": n, "digest": digest,
                         "selectors": [{"type": "page", "value": str(page)}], "quote": quote}]}
    result = check.submit(kb, store, docs, [Proposal("atom", body)], agent=agent)
    if result.state != "approved":
        return None, None, result
    row = kb.execute("SELECT verdict, page FROM source WHERE atom_revision_id = %s AND position = 0",
                     (result.records[0]["revision_id"],)).fetchone()
    return row[0], row[1], result


def text_rows(kb, digest: str) -> int:
    return kb.execute("SELECT count(*) FROM object_text WHERE digest = %s", (digest,)).fetchone()[0]


# --- П9.26: адресу Zotero не верят на слово (без базы) ---

def test_p9_26_spaces_and_cyrillic_in_the_address_open(tmp_path):
    pdf = tmp_path / "storage" / "P2Q3R4S5" / "Kravtsova 2021 - Тепловые мосты.pdf"
    fake_zotero._pdf(pdf, ["page"])
    assert files.resolve(pdf.as_uri()) == pdf
    assert files.resolve(pdf.as_uri().replace("file://", "file://localhost")) == pdf


@pytest.mark.parametrize("url, code", [
    ("file://nas/share/a.pdf", "path_remote"),
    ("file:////nas/share/a.pdf", "path_remote"),
    ("http://localhost/a.pdf", "path_invalid"),
    ("file:///tmp/a.pdf?x=1", "path_invalid"),
    ("file:///tmp/%ff.pdf", "path_invalid"),
])
def test_p9_26_another_machine_a_network_path_or_a_strange_address_is_refused(url, code):
    with pytest.raises(FileRefused) as e:
        files.resolve(url)
    assert e.value.code == code


def test_p9_26_a_text_file_and_a_file_in_the_folders_of_amemo_are_refused(tmp_path):
    note = tmp_path / "storage" / "AAAA1111" / "notes.txt"
    note.parent.mkdir(parents=True)
    note.write_text("not a document", encoding="utf-8")
    with pytest.raises(FileRefused) as e:
        files.resolve(note.as_uri())
    assert e.value.code == "path_not_document"
    settings = tmp_path / "amemo-settings"
    pdf = settings / "a.pdf"
    fake_zotero._pdf(pdf, ["page"])
    with pytest.raises(FileRefused) as e:
        files.resolve(pdf.as_uri(), forbidden=(settings,))
    assert e.value.code == "path_in_amemo"


def test_p9_26_a_windows_address_goes_through_hostpath(tmp_path):
    pdf = tmp_path / "a.pdf"
    fake_zotero._pdf(pdf, ["page"])
    seen = []

    def local(path):
        seen.append(path)
        return str(pdf)
    assert files.resolve("file:///C:/Users/ann/Zotero/storage/K2L3M4N5/a%20b.pdf", local=local) == pdf
    assert seen == ["C:/Users/ann/Zotero/storage/K2L3M4N5/a b.pdf"]     # раскодирован до hostpath.local


# --- с базой ---

def test_reading_the_files_makes_versions_with_a_zotero_place_and_no_text(kb, store, docs, zotero):
    read_all(kb, store, docs, zotero)
    object_id, n, digest = version_of(kb, FILE)
    assert kb.execute("SELECT value FROM object_place WHERE object_id = %s AND n = %s AND kind = 'zotero' "
                      "AND gone_at IS NULL", (object_id, n)).fetchone() == (f"user/{FILE}",)
    assert not kb.execute("SELECT 1 FROM object_place WHERE object_id = %s AND kind = 'path'", (object_id,)).fetchone()
    assert text_rows(kb, digest) == 0
    md5 = kb.execute("SELECT md5 FROM object_facts WHERE digest = %s", (digest,)).fetchone()[0]
    assert md5 == zotero.items()[FILE]["data"]["md5"]
    card = kb.execute("SELECT r.payload FROM zotero_item z JOIN atom_current r ON r.atom_id = z.atom_id WHERE "
                      "z.item_key = %s AND z.attachment_key = ''", (REPORT,)).fetchone()[0]
    assert any(s.get("object") == f"obj:{object_id}" and s.get("object_version") == n for s in card["sources"])
    assert objects.had_copies(kb, store) is False               # файл Zotero — не потерянная копия


def test_p9_5_reading_the_files_stops_and_continues(kb, store, docs, zotero, monkeypatch):
    read.set_settings(kb, {"enabled": True, "whole": True})
    read.read(kb, store, docs, agent=PERSON, base=zotero.base)
    job = files.start(kb, agent=PERSON, base=zotero.base)
    assert job["total"] == 4                                    # P2Q3R4S5, E2F3G4H5, K2L3M4N5, W2X3Y4Z5
    step = doc_jobs.STEPS["zotero_files"]

    def one_then_stop(conn, ctx, params, cursor):
        got = step(conn, ctx, params, cursor)
        doc_jobs.stop(conn, job["id"])
        return got
    monkeypatch.setitem(doc_jobs.STEPS, "zotero_files", one_then_stop)
    ctx = SimpleNamespace(store=store, forbidden=())
    doc_jobs.tick(kb, ctx, budget=60)
    stopped = doc_jobs._row(kb, uuid.UUID(job["id"]))
    assert stopped["state"] == "stopped" and stopped["done"] + stopped["failed"] == 1
    monkeypatch.setitem(doc_jobs.STEPS, "zotero_files", step)
    doc_jobs.resume(kb, job["id"])
    doc_jobs.tick(kb, ctx, budget=60)
    done = doc_jobs._row(kb, uuid.UUID(job["id"]))
    assert done["state"] == "done" and done["done"] + done["failed"] == 4


def test_p9_6_a_renamed_item_resolves_again_and_the_file_opens(kb, store, docs, zotero):
    read_all(kb, store, docs, zotero)
    object_id, n, _ = version_of(kb, FILE)
    old = zotero.file_path(FILE)
    new = old.with_name("Отчёт 17-2024 (переименован).pdf")
    old.rename(new)
    zotero.items()[FILE]["data"]["filename"] = new.name         # Zotero 8 переименовал файл вслед за данными
    assert objects.locate(kb, store, object_id, n) == new
    assert kb.execute("SELECT path_seen FROM zotero_item WHERE attachment_key = %s", (FILE,)).fetchone()[0] == str(new)


def test_zotero_closed_the_hint_and_the_storage_folder_still_find_the_file(kb, store, docs, zotero):
    read_all(kb, store, docs, zotero)
    object_id, n, _ = version_of(kb, FILE)
    path = zotero.file_path(FILE)
    assert objects.locate(kb, store, object_id, n) == path
    zotero.close()
    assert objects.locate(kb, store, object_id, n) == path              # подсказка
    moved = path.with_name("renamed while closed.pdf")
    path.rename(moved)
    assert objects.locate(kb, store, object_id, n) == moved             # папка хранения этого вложения
    moved.unlink()
    with pytest.raises(objects.NotHere):
        objects.locate(kb, store, object_id, n)


def test_switched_off_zotero_is_not_asked_where_the_file_is(kb, store, docs, zotero):
    read_all(kb, store, docs, zotero)
    object_id, n, _ = version_of(kb, FILE)
    read.set_settings(kb, {"enabled": False})
    zotero.requests.clear()
    assert objects.locate(kb, store, object_id, n) == zotero.file_path(FILE)    # по подсказке
    assert zotero.requests == []
    assert objects.file_state(kb, store, object_id, n) == "in_place"


def test_a_file_from_zotero_is_read_by_programs_only_with_the_box_for_ai(kb, store, docs, zotero):
    """zotero-2: a file read from Zotero had no place of the person, so programs read its text and bytes without the
    box «Для AI»."""
    read_all(kb, store, docs, zotero)
    object_id, _, _ = version_of(kb, FILE)
    assert objects.person_only(kb, object_id) is True
    objects.set_agents(kb, object_id, True, by=PERSON)
    assert objects.person_only(kb, object_id) is False


def test_show_in_folder_finds_a_file_from_zotero(kb, store, docs, zotero):
    """zotero-7: «В папке» looked only at places of kind path and the documents folder, so a file from Zotero always
    answered edition_not_in_documents although «Открыть» beside it worked."""
    read_all(kb, store, docs, zotero)
    object_id, n, _ = version_of(kb, FILE)
    assert objects.edition_file(kb, docs, object_id, n, forbidden=(store.root,)) == zotero.file_path(FILE)


def test_a_row_and_the_card_of_a_document_from_zotero_name_its_item(kb, store, docs, zotero):
    """lit-34a joins: «В Zotero» on the row of «Документы» and on the card opens the item (zotero://select)."""
    from amemo import document_list, visibility

    read_all(kb, store, docs, zotero)
    atom_id = kb.execute("SELECT atom_id FROM zotero_item WHERE item_key = %s AND attachment_key = ''",
                         (REPORT,)).fetchone()[0]
    with visibility.using([r[0] for r in kb.execute("SELECT id FROM crystal")]):
        got = document_list.rows(kb, store, limit=200)["items"]
        card = document_list.card(kb, store, atom_id)
    row = next(r for r in got if r["card"] == str(atom_id))
    assert row["zotero"] == {"library": "user", "item": REPORT, "trash": False}
    assert card["zotero"] == row["zotero"]


def test_p11_2_the_tool_reads_a_file_of_zotero_only_with_the_box_keeps_nothing_and_names_no_path(
        kb, store, docs, zotero, monkeypatch):
    """lit-34a joins: amemo_document gives the pages of a file from Zotero only with «Для AI», reads them for the call
    (object_text stays empty), never a path or a highlight; Zotero closed and the file gone — text_unavailable."""
    import json

    from amemo import document_tool

    put_file(zotero, FILE, LATIN)
    read_all(kb, store, docs, zotero)
    object_id, _, digest = version_of(kb, FILE)
    got = document_tool.read(kb, store, f"obj:{object_id}")
    assert got["files"][0]["text"] is None
    objects.set_agents(kb, object_id, True, by=PERSON)
    got = document_tool.read(kb, store, f"obj:{object_id}", pages=[3])
    assert got["files"][0]["text"]["pages"] == [{"page": 3, "text": LATIN[2]}]
    assert text_rows(kb, digest) == 0
    said = json.dumps(got, ensure_ascii=False)
    assert str(zotero.file_path(FILE).parent) not in said and "highlight" not in said and "annotation" not in said
    zotero.file_path(FILE).unlink()
    monkeypatch.setattr(files, "BASE", "http://127.0.0.1:9/api/")              # Zotero closed
    got = document_tool.read(kb, store, f"obj:{object_id}")
    assert got["files"][0]["text"] is None and got["files"][0]["refused"] == "text_unavailable"


def test_a_full_snapshot_finds_and_takes_a_file_from_zotero_in_its_read_only_transaction(kb, store, docs, zotero,
                                                                                          tmp_path):
    """backup.snapshot splits and carries the versions inside the read-only transaction of its dump: asking the
    running Zotero writes nothing there (reading copies-send-2), with «С файлами» and without."""
    from amemo import backup
    from amemo.ocfl_store import ObjectStore
    read_all(kb, store, docs, zotero)
    _, _, digest = version_of(kb, FILE)
    finder = ObjectStore(store.root, docs)
    have = store if (store.root / "0=ocfl_1.1").is_file() else None
    with kb.transaction(force_rollback=True):
        kb.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        _, outside, missing = backup._split_versions(kb, have, backup._file_versions(kb), finder)
        carried = backup._carry(kb, finder, outside, tmp_path / "carried")
    assert digest in {v["digest"] for v in outside} and digest not in {v["digest"] for v in missing}
    assert digest in {c["digest"] for c in carried}
