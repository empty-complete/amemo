"""Починки по рецензии lit-1 (briefs/review-lit-1.md): ничего не теряется, копия считается только своей редакцией,
имя в «Загрузках» свободно и в базе, прочитанный текст служит без файла. Тесты идут только в CI."""
import hashlib
from datetime import datetime, timezone

import pytest

from amemo import check, objects, sources
from amemo.check import Proposal
from amemo.ocfl_store import ObjectStore
from test_service_write import MD, QUOTE, fact

pytest_plugins = ["test_service_write"]

PERSON = "person:ann"
MODEL = "model:bot"


def digest_of(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def verdict(kb, rid) -> str:
    return kb.execute("SELECT s.verdict FROM source s JOIN atom_current c ON c.id = s.atom_revision_id "
                      "WHERE c.atom_id = %s", (rid,)).fetchone()[0]


# --- readers-1: известный digest — ещё не копия ---

def test_an_attachment_with_a_known_digest_keeps_its_bytes_when_the_file_in_place_goes(kb, store, docs, tmp_path):
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    attachment = tmp_path / "vault" / "узел.md"
    attachment.parent.mkdir()
    attachment.write_bytes((docs / MD).read_bytes())
    got = objects.store_file(kb, store, attachment, "узел.md", agent=PERSON)
    assert (got.object_id, got.n, got.created) == (version.object_id, 1, False)
    (docs / MD).unlink()
    attachment.unlink()                                           # старое хранилище заметок удалено
    assert objects.file_state(kb, store, version.object_id, 1) == "copy"
    assert objects.locate(kb, store, version.object_id, 1).read_bytes().startswith(b"#")


def test_a_file_in_place_does_not_stop_the_attachment_copy(kb, store, docs, tmp_path):
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    attachment = tmp_path / "a.md"
    attachment.write_bytes((docs / MD).read_bytes())
    objects.store_file(kb, store, attachment, "a.md", agent=PERSON)
    assert objects._copy_file(store, version.object_id, 1, version.digest) is not None


# --- lost-2: копия по номеру считается только с тем же digest ---

def test_a_copy_of_another_edition_under_the_same_number_is_not_this_version(kb, store, docs, tmp_path):
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    other = tmp_path / "other.md"
    other.write_text("# Чужое\n\nДругая редакция.\n", encoding="utf-8")
    objects.init_store(kb, store)
    store.add_version(version.object_id, 1, other, "узел.md", digest_of(other.read_bytes()), user=PERSON,
                      message="left after a crash")
    assert objects.file_state(kb, store, version.object_id, 1) == "in_place"
    assert QUOTE in objects.text(kb, store, version.object_id, 1)[0]


# --- readers-9, lost-11: имя занято строкой object_path другого объекта ---

def test_a_name_held_by_another_object_in_the_base_is_not_free(kb, store, docs, tmp_path):
    (docs / objects.UPLOADS).mkdir(exist_ok=True)
    (docs / objects.UPLOADS / "a.md").write_text("# A\n\nПервый.\n", encoding="utf-8")
    first = objects.ingest(kb, store, docs, f"{objects.UPLOADS}/a.md", agent=PERSON)
    (docs / objects.UPLOADS / "a.md").unlink()                    # файл ушёл, строка пути осталась
    second = objects.ingest(kb, store, docs, MD, agent=PERSON)
    src = tmp_path / "b.md"
    src.write_bytes((docs / MD).read_bytes())
    key = objects.to_uploads(kb, store.docs, second.object_id, src, "a.md", second.digest, datetime.now(timezone.utc))
    assert key == f"{objects.UPLOADS}/a (2).md"
    owners = dict(kb.execute("SELECT path, object_id FROM object_path WHERE path LIKE %s", (f"{objects.UPLOADS}/%",)))
    assert owners == {f"{objects.UPLOADS}/a.md": first.object_id, key: second.object_id}


# --- lost-6, readers-5: прочитанный текст служит, когда файла нет, и OCR включили позже ---

def test_stored_text_is_used_when_the_file_is_gone_and_ocr_came_later(kb, store, docs, monkeypatch):
    (docs / "скан.md").write_text("# Скан\n\nПервая страница.\n", encoding="utf-8")
    version = objects.ingest(kb, store, docs, "скан.md", agent=PERSON)
    kb.execute("INSERT INTO object_text (digest, page, text, text_source) VALUES (%s, 1, 'Первая страница.', 'layer'),"
               " (%s, 2, '', 'image')", (version.digest, version.digest))
    (docs / "скан.md").unlink()
    monkeypatch.setattr(sources, "ocr_languages", lambda: ["rus"])
    got = objects.extraction(kb, store, version.object_id, 1)
    assert got.pages == ["Первая страница.", ""] and got.image == frozenset({2})


# --- paths-5: файл, который пишут, пока считается digest ---

def test_a_file_written_while_it_is_hashed_is_refused_and_not_remembered(kb, store, docs, monkeypatch):
    real = hashlib.file_digest

    def growing(f, name):
        out = real(f, name)
        with open(docs / MD, "ab") as w:
            w.write(b"\nappended while hashing\n")
        return out

    monkeypatch.setattr(hashlib, "file_digest", growing)
    with pytest.raises(objects.ObjectError, match="changing"):
        objects.ingest(kb, store, docs, MD, agent=PERSON)
    assert str((docs / MD).resolve()) not in objects._DIGESTS


# --- lost-9, readers-12: хранилище без папки документов, папка дана проверке ---

def test_the_check_reads_the_file_in_the_folder_it_was_given(kb, store, docs):
    bare = ObjectStore(store.root)                                 # пример README из 0.1.0a18
    result = check.submit(kb, bare, docs, [Proposal("atom", fact())], agent=PERSON)
    assert result.state != "rejected", result.report["issues"]
    assert verdict(kb, result.records[0]["record_id"]) == "ok"
    false = fact(ref="@b", label="Ложная цитата", sources=[{"path": MD, "selectors": [{"type": "heading",
                                                                                       "value": "Кронштейн"}],
                                                          "quote": "Кронштейн КБ-14 крепится к стене клеем."}])
    rejected = check.submit(kb, bare, docs, [Proposal("atom", false)], agent=MODEL)
    assert "no_file" not in {i["code"] for i in rejected.report["issues"]}


# --- paths-6: агент не видит полного пути файла ---

def test_an_unreadable_file_is_reported_without_its_full_path(kb, store, docs, monkeypatch):
    def locked(path, suffix=None):
        raise PermissionError(13, "Permission denied", "/home/ann/Документы/заказчик/узел.md")

    monkeypatch.setattr(sources, "extract_text", locked)
    result = check.submit(kb, store, docs, [Proposal("atom", fact())], agent=MODEL)
    messages = " ".join(i["message"] for i in result.report["issues"])
    assert "Permission denied" in messages and "/home/ann" not in messages


# --- lost-4, readers-2: снимок говорит правду ---

def _a18_base(dsn, tmp_path, docs) -> tuple[ObjectStore, objects.Version, objects.Version]:
    """База как после 0.1.0a18: версия 1 — копия; файл потом изменён на месте и процитирован снова (версия 2)."""
    from amemo import db
    store = ObjectStore(tmp_path / "objects", docs)
    with db.connect(dsn) as conn:
        db.prepare(conn)
        v1 = objects.ingest(conn, store, docs, MD, agent=PERSON)
        objects.init_store(conn, store)
        store.add_version(v1.object_id, 1, docs / MD, "узел.md", v1.digest, user=PERSON, message="amemo 0.1.0a18")
        (docs / MD).write_text("# Узел\n\n## Кронштейн\n\nДругая редакция.\n", encoding="utf-8")
        v2 = objects.ingest(conn, store, docs, MD, agent=PERSON)
    return store, v1, v2


def test_a_snapshot_with_the_store_volume_away_is_refused_as_in_0_1_0a18(pgdb, tmp_path, docs):
    import shutil

    from amemo import backup
    src = pgdb()
    store, _, _ = _a18_base(src, tmp_path, docs)
    shutil.rmtree(store.root)                                       # том хранилища не подключён
    with pytest.raises(backup.BackupError, match="no store root"):
        backup.snapshot(src, store.root, tmp_path / "snap", docs=docs)


def test_a_snapshot_with_a_lost_copy_names_the_version_found_nowhere(pgdb, tmp_path, docs):
    import shutil

    from amemo import backup
    src = pgdb()
    store, v1, v2 = _a18_base(src, tmp_path, docs)
    shutil.rmtree(store.object_dir(v1.object_id))                   # одна папка объекта потерялась
    snap = backup.snapshot(src, store.root, tmp_path / "snap", docs=docs)
    assert [(v["object"], v["n"], v["name"]) for v in snap["objects"]["missing"]] == \
        [(str(v1.object_id), 1, "узел.md")]
    assert [(v["object"], v["n"]) for v in snap["objects"]["outside"]] == \
        [(str(v1.object_id), 1), (str(v2.object_id), 2)]


# --- lost-5, readers-3: экспорт идёт без ушедших файлов и называет их ---

def test_an_export_goes_through_without_an_edition_that_is_gone_and_names_it(kb, store, docs, tmp_path):
    import zipfile

    from amemo import bundle, notes_md, records
    from amemo.records import Item
    v1 = objects.ingest(kb, store, docs, MD, agent=PERSON)
    store.init(create=True)                                         # корень, как после amemo init
    (docs / MD).write_text("# Узел\n\n## Кронштейн\n\nВторая редакция.\n", encoding="utf-8")
    v2 = objects.ingest(kb, store, docs, MD, agent=PERSON)
    payload = {"kind": "fact", "label": {"ru": "Узел"}, "sources": [
        {"object": v2.ref, "object_version": 2, "digest": v2.digest}]}
    ref = records.commit(kb, [Item("atom", payload)], agent=PERSON).revisions[0].record_id
    full = bundle.export(kb, store=store, folder=tmp_path / "full", selection=bundle.Selection(), agent=PERSON,
                         with_files=True)
    assert any("узел.md v1" in w for w in full["warnings"])
    kept = {p.name for p in (tmp_path / "full" / "objects" / "sha256").iterdir()}
    assert kept == {v2.digest.split(":", 1)[1]} and v1.digest.split(":", 1)[1] not in kept
    made = notes_md.export(kb, store=store, out=tmp_path / "notes.zip",
                           selection=bundle.Selection(refs=(f"atm:{ref}",)), agent=PERSON)
    assert made["counts"]["files"] == 1 and "узел.md v1" in made["warnings"][0]
    with zipfile.ZipFile(tmp_path / "notes.zip") as z:
        assert (docs / MD).read_bytes() in [z.read(n) for n in z.namelist()]


def test_a_snapshot_with_a_damaged_copy_of_a_file_with_a_path_is_refused(pgdb, tmp_path, docs):
    # second reading (readers-2): the copy is listed in the inventory with its digest, its content file is gone
    from amemo import backup
    src = pgdb()
    store, v1, _ = _a18_base(src, tmp_path, docs)
    store.content(v1.object_id, 1).unlink()
    with pytest.raises(backup.BackupError):
        backup.snapshot(src, store.root, tmp_path / "snap", docs=docs)

# --- lost-3, readers-4: личная база становится сервером команды ---

def test_team_init_copies_the_files_in_place_and_names_what_it_could_not(kb, store, docs):
    from amemo import team
    kept = objects.ingest(kb, store, docs, MD, agent=PERSON)
    (docs / "отчёт.md").write_text("# Отчёт\n\nПервая.\n", encoding="utf-8")
    old = objects.ingest(kb, store, docs, "отчёт.md", agent=PERSON)
    (docs / "отчёт.md").write_text("# Отчёт\n\nВторая.\n", encoding="utf-8")
    new = objects.ingest(kb, store, docs, "отчёт.md", agent=PERSON)
    result = team.init(kb, store=store, agent=PERSON)
    assert sorted((v["object"], v["n"]) for v in result["not_copied"]) == [(str(old.object_id), 1)]   # v1 ушла
    assert objects.file_state(kb, store, kept.object_id, 1) == "copy"
    # v2 стоит в хранилище: тот же файл занял место ушедшей v1 (second reading readers-4)
    assert objects.file_state(kb, store, new.object_id, 2) == "copy"
    assert objects.file_state(kb, store, old.object_id, 1) == "not_found"


def test_a_reader_of_a_server_does_not_make_it_read_the_disk_again(kb, store, docs):
    # read-20 files-0: an attachment asked with now=1 took the file as it is now into the base, from a GET of a reader
    from amemo import api, team
    v = objects.ingest(kb, store, docs, MD, agent=PERSON)
    team.init(kb, store=store, agent=PERSON)
    store.content(v.object_id, 1).unlink()
    (docs / MD).write_text("# Другой текст\n", encoding="utf-8")
    with pytest.raises(api.CopyMissing):
        api.object_content(kb, store, str(v.object_id), 1, now=True)
    assert kb.execute("SELECT max(n) FROM object_version WHERE object_id = %s", (v.object_id,)).fetchone()[0] == 1


def _server_with_a_gap(dsn, tmp_path, docs):
    """Personal base: отчёт.md cited, edited in place, cited again (v1 has no bytes); then team init."""
    from amemo import db, team
    store = ObjectStore(tmp_path / "objects", docs)
    conn = db.connect(dsn)
    db.prepare(conn)
    (docs / "отчёт.md").write_text("# Отчёт\n\nПервая.\n", encoding="utf-8")
    objects.ingest(conn, store, docs, "отчёт.md", agent=PERSON)
    (docs / "отчёт.md").write_text("# Отчёт\n\nВторая.\n", encoding="utf-8")
    v2 = objects.ingest(conn, store, docs, "отчёт.md", agent=PERSON)
    team.init(conn, store=store, agent=PERSON)
    return conn, store, v2


def test_a_document_with_a_gone_edition_takes_its_next_edition_on_the_server(pgdb, tmp_path, docs):
    # second reading r2-lost-3-gap (a), readers-4 (b): 0.1.0a18 took it, lit-1 gave «the next version is 1, not 3»
    from amemo import backup
    src = pgdb()
    conn, store, v2 = _server_with_a_gap(src, tmp_path, docs)
    with conn:
        (docs / "отчёт.md").write_text("# Отчёт\n\nТретья.\n", encoding="utf-8")
        v3 = objects.ingest(conn, store, docs, "отчёт.md", agent=PERSON)
        assert (v3.object_id, v3.n) == (v2.object_id, 3)
        assert objects.file_state(conn, store, v3.object_id, 3) == "copy"
    snap = backup.snapshot(src, store.root, tmp_path / "snap", docs=docs)
    assert [(v["object"], v["n"]) for v in snap["objects"]["missing"]] == [(str(v2.object_id), 1)]


def test_citing_a_kept_file_again_keeps_it_once(pgdb, tmp_path, docs):
    # second reading r2-lost-3-gap (b): every citation of the path wrote one more «Загрузки/отчёт (k).md»
    src = pgdb()
    conn, store, v2 = _server_with_a_gap(src, tmp_path, docs)
    with conn:
        for _ in range(3):
            again = objects.ingest(conn, store, docs, "отчёт.md", agent=PERSON)
            assert (again.object_id, again.n) == (v2.object_id, 2)
        assert objects.file_state(conn, store, v2.object_id, 2) == "copy"
        assert not (docs / objects.UPLOADS).exists()
        assert conn.execute("SELECT count(*) FROM object_path WHERE object_id = %s", (v2.object_id,)).fetchone()[0] == 1


# --- lost-10, readers-8: init следует had_copies ---

@pytest.fixture
def cli_env(dsn, tmp_path, docs, monkeypatch):
    import os
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    return {"AMEMO_DSN": dsn, "HOME": str(tmp_path / "home"), "USER": "ann", "AMEMO_DATA": str(tmp_path / "objects"),
            "AMEMO_STATE": str(tmp_path / "state"), "AMEMO_BACKUPS": str(tmp_path / "backups"),
            "AMEMO_DOCS": str(docs), "PATH": os.environ.get("PATH", "")}


def test_init_makes_the_store_for_files_in_place_and_asks_a_person_when_copies_are_gone(kb, store, docs, cli_env,
                                                                                         capsys):
    from amemo import api, cli
    objects.ingest(kb, store, docs, MD, agent=PERSON)               # файл на месте, корня хранилища нет
    assert cli.main(["init"], env=cli_env) == 0                     # 0.1.0a18 здесь отказывал
    assert (store.root / api.STORE_MARK).is_file()
    capsys.readouterr()
    (docs / "отчёт.md").write_text("# Отчёт\n\nТекст.\n", encoding="utf-8")
    objects.ingest(kb, store, docs, "отчёт.md", agent=PERSON)
    (docs / "отчёт.md").unlink()
    import shutil
    shutil.rmtree(store.root)                                       # копий нет, и файла нет: том не подключён?
    assert cli.main(["init"], env=cli_env) != 0
    assert "--new-store" in capsys.readouterr().err
    assert cli.main(["init", "--new-store"], env=cli_env) == 0      # человек выбрал: копии и правда ушли
    assert (store.root / api.STORE_MARK).is_file()


# --- readers-10: сверка цитат с новой редакцией без файла ---

def test_candidates_without_the_file_say_so_and_do_not_fail(kb, store, docs, monkeypatch):
    from amemo import documents, records
    from amemo.catalyst import scope
    from amemo.catalyst.dispatch import Refused
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    pin = {"object": version.ref, "object_version": 1, "digest": version.digest, "quote": QUOTE}
    rec = records.commit(kb, [records.Item("atom", {"kind": "note", "label": {"ru": "Узел"}, "body": {"ru": QUOTE},
                                                     "sources": [pin]})], agent=PERSON).revisions[0]

    def gone(*_a, **_k):
        raise objects.NotHere("the file is not here")
    monkeypatch.setattr(objects, "text", gone)
    with scope.operation(kb, PERSON), pytest.raises(Refused) as e:
        documents.candidates(kb, store, PERSON, version.object_id, rec.revision_id)
    assert e.value.code == "file_not_here"


# --- second reading r2-tests-pass-without-repair (readers-11): research with a document whose file is gone ---

def test_research_with_a_document_whose_file_is_gone_is_source_unavailable(kb, store, docs):
    from amemo.catalyst import research
    from amemo.catalyst.dispatch import Refused

    class Registry:
        def __init__(self):
            self.ops, self.dynamic_connections, self.verify_research_source = {}, {}, None

        def register_operation(self, name, fn):
            self.ops[name] = fn

        def __getattr__(self, name):
            return lambda *args, **kwargs: None

    registry = Registry()
    research.register(registry, store=store)
    (docs / "ушёл.md").write_text("# Ушёл\n\nТекст.\n", encoding="utf-8")
    v = objects.ingest(kb, store, docs, "ушёл.md", agent=PERSON)
    (docs / "ушёл.md").unlink()
    kb.execute("DELETE FROM object_text WHERE digest = %s", (v.digest,))
    snap = {"inputs": {"words": "", "url": None, "dynamic": False, "browser_generation": 0,
                       "documents": [{"object": str(v.object_id), "version": v.n}]}}
    with pytest.raises(Refused) as e:
        registry.ops["read_research_sources"](kb, "person:ann", snap, {})
    assert (e.value.code, e.value.status) == ("source_unavailable", 409)
