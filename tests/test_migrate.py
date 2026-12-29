"""Перенос хранилища Obsidian в кристалл на PostgreSQL 18 (спецификация 2026-12-13-amemo-migration-obsidian-design,
«Проверка»): просмотр даёт точные числа образца и ничего не пишет в базу; перенос — новый кристалл с заданным именем,
атомы, связи, файлы и теги — как в просмотре, заметка с нарушением — в отчёте; повторный перенос без изменений
ничего не создаёт, изменённая заметка — новая ревизия, удалённая — в отчёте; прерванный перенос продолжается."""
import shutil
import threading
from pathlib import Path

import pytest

from amemo import api, db, document_list, held, objects, places, visibility
from amemo.migrate import obsidian, writer

VAULT = Path(__file__).parent / "fixtures" / "obsidian-vault"
PERSON = "person:alice"
COUNTS = {"notes": 8, "atoms": 7, "folders": 4, "tags": 6, "links": 7, "dangling": 2, "files": 3, "unused": 1,
          "rejected": 1}
KEPT = ("atom", "atom_revision", "link", "object", "object_version", "crystal", "folder_log")


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "none")         # уровень 4 — только текст
    db.prepare(pg)
    return pg


@pytest.fixture
def vault(tmp_path) -> Path:
    return Path(shutil.copytree(VAULT, tmp_path / "Хранилище"))


def rows(conn) -> dict[str, int]:
    """Число строк каждой таблицы схемы теста."""
    tables = [r[0] for r in conn.execute("SELECT tablename FROM pg_tables WHERE schemaname = current_schema() "
                                         "ORDER BY tablename")]
    return {t: conn.execute(f'SELECT count(*) FROM "{t}"').fetchone()[0] for t in tables}


def migrate(kb, store, docs, vault, **kw) -> dict:
    return api.migration_run(kb, store, docs, agent=PERSON, path=str(vault), **kw)


@pytest.fixture
def own_folder(monkeypatch):
    """Папка теста лежит во временной: здесь она — обычная папка человека, а держать байты негде."""
    monkeypatch.setattr(places, "TEMP_ROOTS", ())
    monkeypatch.setattr(held, "_ROOT", [])


def attached(kb, crystal, path: str) -> dict[str, tuple]:
    """Вложения записи заметки path: имя → (id объекта, версия)."""
    return {a["name"]: (a["object"][4:], a["object_version"])
            for a in atoms(kb, crystal)[path][1]["attachments"]}


def atoms(kb, crystal) -> dict[str, tuple]:
    """Атомы кристалла: путь заметки → (id, тело текущей ревизии, номер ревизии, папка)."""
    found = kb.execute("SELECT a.id, r.payload, r.n, a.folder FROM atom a JOIN atom_current r ON r.atom_id = a.id "
                       "WHERE a.crystal = %s", (crystal,)).fetchall()
    return {p["provenance"]["import_path"]: (rid, p, n, folder) for rid, p, n, folder in found}


def links(kb, ids) -> set[frozenset]:
    return {frozenset(r) for r in kb.execute("SELECT src_atom, dst_atom FROM link WHERE rel = 'see_also' "
                                             "AND retired_at IS NULL AND src_atom = ANY(%s)", (list(ids),))}


def test_preview_gives_exact_numbers_and_writes_nothing(kb, vault, tmp_path, own_folder):
    before = rows(kb)
    report = api.migration_inspect(kb, tmp_path / "state", agent=PERSON, owner=PERSON, local_owner=True,
                                   path=str(vault))
    assert rows(kb) == before
    assert not (tmp_path / "objects").exists()                         # хранилище копий не тронуто
    size = sum(f.stat().st_size for f in (vault / "Вложения").iterdir())
    assert report["counts"] == {**COUNTS, "files_size": size, "elsewhere": 0, "edited": 0, "same_elsewhere": 0,
                                "in_place": 1}
    assert report["source"] == "obsidian" and report["name"] == "Хранилище"
    assert report["dangling"] == [{"path": "Входящие/Идея.md", "text": "[[Несуществующая заметка]]"},
                                  {"path": "Проекты/Кампус/Расчёты/Сводка.md", "text": "[в никуда](../Нет%20такой.md)"}]
    assert report["unused"] == ["Вложения/лишний.txt"]
    assert report["unsupported"] == [{"kind": k, "count": 1}
                                     for k in ("block_ref", "canvas", "dataview", "settings", "templater")]
    assert [r["path"] for r in report["rejected"]] == ["Ошибка.md"]
    assert "nosuchkind" in report["rejected"][0]["reason"]
    assert report["warnings"] == ["Глубоко/1/2/3/4/5/6/7/8/Дно.md: the folder is deeper than 8 levels — placed into "
                                  "Глубоко/1/2/3/4/5/6/7"]


def test_import_into_a_new_crystal_matches_the_preview(kb, store, docs, vault):
    plan = writer.preview(kb, obsidian.read(vault), agent=PERSON)["counts"]
    done = migrate(kb, store, docs, vault, name="Из Obsidian")
    crystal = done["crystal"]
    assert crystal["name"] == "Из Obsidian"
    assert kb.execute("SELECT name FROM crystal WHERE id = %s", (crystal["id"],)).fetchone()[0] == "Из Obsidian"
    found = atoms(kb, crystal["id"])
    assert len(found) == plan["atoms"] == done["counts"]["atoms"] == 7
    ids = {path: rid for path, (rid, *_) in found.items()}
    made = links(kb, ids.values())
    assert len(made) == plan["links"] == done["counts"]["links"] == 7
    summary = ids["Проекты/Кампус/Расчёты/Сводка.md"]                # ссылки Markdown — те же связи
    assert {frozenset((summary, ids[p])) for p in ("Глубоко/1/2/3/4/5/6/7/8/Дно.md", "Проекты/Кампус/Снег.md",
                                                    "Проекты/Кампус/Нагрузка ветра.md", "Справочник.md")} <= made
    assert len({t for _, p, *_ in found.values() for t in p.get("tags", [])}) == plan["tags"] == done["counts"]["tags"]
    assert kb.execute("SELECT count(*) FROM object").fetchone()[0] == plan["files"] == done["counts"]["files"] == 3
    assert [r["path"] for r in done["rejected"]] == ["Ошибка.md"] and "Ошибка.md" not in found
    assert done["unused"] == ["Вложения/лишний.txt"] and done["missing"] == []
    # связь [[Снег#Нормативы]] — с ближайшим Снегом; автор записей — тот, кто переносит
    assert frozenset((ids["Проекты/Кампус/Нагрузка ветра.md"], ids["Проекты/Кампус/Снег.md"])) in made
    assert not [pair for pair in made if ids["Входящие/Снег.md"] in pair]
    agents = kb.execute("SELECT DISTINCT c.agent FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
                        "WHERE r.atom_id = ANY(%s)", (list(ids.values()),)).fetchall()
    assert agents == [(PERSON,)]


def test_a_record_keeps_text_tags_aliases_files_folder_and_provenance(kb, store, docs, vault):
    done = migrate(kb, store, docs, vault, name="Из Obsidian")
    found = atoms(kb, done["crystal"]["id"])
    _, wind, _, folder = found["Проекты/Кампус/Нагрузка ветра.md"]
    assert wind["label"] == {"ru": "Нагрузка ветра"} and folder == "Проекты/Кампус"
    assert "[[Снег#Нормативы]]" in wind["body"]["ru"]                   # запись [[ ]] в тексте остаётся
    assert wind["tags"] == ["расчёт", "проект/кампус"]
    assert [a["name"] for a in wind["attachments"]] == ["схема.png", "отчёт.pdf"]
    assert all(a["digest"].startswith("sha256:") for a in wind["attachments"])
    provenance = wind["provenance"]
    assert provenance["import_source"] == "obsidian" and provenance["import_path"] == "Проекты/Кампус/Нагрузка ветра.md"
    assert provenance["import_hash"] == obsidian.digest((vault / "Проекты/Кампус/Нагрузка ветра.md").read_bytes())
    _, ref, _, _ = found["Справочник.md"]
    assert ref["aliases"] == ["Глоссарий", "Словарь терминов"]
    assert (ref["provenance"]["import_created"], ref["provenance"]["import_updated"]) == ("2024-03-01", "2024-05-02")
    assert found["Глубоко/1/2/3/4/5/6/7/8/Дно.md"][3] == "Глубоко/1/2/3/4/5/6/7"           # восьмой уровень
    assert found["Справочник.md"][3] is None


def test_repeated_import(kb, store, docs, vault):
    crystal = migrate(kb, store, docs, vault, name="Из Обсидиана")["crystal"]["id"]
    before = rows(kb)
    again = migrate(kb, store, docs, vault, crystal=crystal)
    assert {k: again["counts"][k] for k in ("atoms", "revised", "same", "links")} == \
        {"atoms": 0, "revised": 0, "same": 7, "links": 0}
    after = rows(kb)
    assert {t: after[t] for t in KEPT} == {t: before[t] for t in KEPT}          # ничего не создано
    snow = vault / "Входящие" / "Снег.md"
    snow.write_text("Снег во входящих: правка в Obsidian.\n", encoding="utf-8")
    (vault / "Входящие" / "Идея.md").unlink()
    changed = migrate(kb, store, docs, vault, crystal=crystal)
    assert {k: changed["counts"][k] for k in ("atoms", "revised", "same")} == {"atoms": 0, "revised": 1, "same": 5}
    found = atoms(kb, crystal)
    rid, body, n, _ = found["Входящие/Снег.md"]
    assert n == 2 and body["body"]["ru"] == "Снег во входящих: правка в Obsidian."
    assert changed["missing"] == [{"path": "Входящие/Идея.md", "ref": f"atm:{found['Входящие/Идея.md'][0]}"}]
    assert len(found) == 7                                             # удалённое в источнике не удаляется


WIND = "Проекты/Кампус/Нагрузка ветра.md"
COPIES = "SELECT count(*) FROM object_copy c JOIN object_version v ON v.digest = c.digest WHERE v.object_id = %s"
LIVE = "SELECT value FROM object_place WHERE object_id = %s AND kind = 'path' AND gone_at IS NULL"


def test_p6_22_an_embedded_pdf_stays_in_the_vault_and_a_picture_is_copied(kb, store, docs, vault, own_folder):
    file = vault / "Вложения" / "отчёт.pdf"
    before = file.read_bytes()
    seen = writer.preview(kb, obsidian.read(vault, in_place=True), agent=PERSON)["counts"]
    done = migrate(kb, store, docs, vault, name="Из Obsidian")
    assert seen["in_place"] == done["counts"]["in_place"] == 1 and done["counts"]["files"] == 3
    files = attached(kb, done["crystal"]["id"], WIND)
    pdf, picture = files["отчёт.pdf"], files["схема.png"]
    # the PDF: no copy, its path in the vault is its place, and the note opens it there
    assert kb.execute(COPIES, (pdf[0],)).fetchone()[0] == 0 and store.head(pdf[0]) == 0
    assert kb.execute(LIVE, (pdf[0],)).fetchall() == [(places.form(file).value,)]
    assert objects.file_state(kb, store, *pdf) == "in_place"
    assert objects.locate(kb, store, *pdf).read_bytes() == before == file.read_bytes()
    # the picture is a part of the note: a copy, as before
    assert kb.execute(COPIES, (picture[0],)).fetchone()[0] == 1
    assert objects.locate(kb, store, *picture).is_file() and not kb.execute(LIVE, (picture[0],)).fetchall()
    # a second run changes nothing, the place is still one
    rows_before = rows(kb)
    again = migrate(kb, store, docs, vault, crystal=done["crystal"]["id"])
    after = rows(kb)
    assert again["counts"]["same"] == 7 and again["counts"]["in_place"] == 1
    tables = (*KEPT, "object_place", "object_copy", "object_text")
    assert {t: after[t] for t in tables} == {t: rows_before[t] for t in tables}
    # a highlight saved into the PDF in the vault: the attachment opens the file as it is now, a quote would not
    file.write_bytes(before + b"% highlighted")
    with pytest.raises(api.CopyMissing):
        api.object_content(kb, store, str(pdf[0]), pdf[1])
    assert api.object_content(kb, store, str(pdf[0]), pdf[1], now=True).path.read_bytes() == file.read_bytes()
    assert kb.execute("SELECT max(n) FROM object_version WHERE object_id = %s", (pdf[0],)).fetchone()[0] == 2


def test_a_document_that_a_cloud_drive_keeps_online_does_not_stop_the_move(kb, store, docs, vault, own_folder,
                                                                            monkeypatch):
    """The person pressed the move: the drive downloads the document, as it does the notes and pictures beside it."""
    monkeypatch.setattr(places, "online_only", lambda file, st=None: Path(file).name == "отчёт.pdf")
    done = migrate(kb, store, docs, vault, name="Из Obsidian")
    assert done["counts"]["in_place"] == 1 and len(atoms(kb, done["crystal"]["id"])) == 7
    pdf = attached(kb, done["crystal"]["id"], WIND)["отчёт.pdf"]
    assert objects.file_state(kb, store, *pdf) == "not_downloaded"


def test_an_unpacked_archive_and_a_temporary_folder_keep_a_copy(kb, store, docs, vault, monkeypatch, own_folder):
    """Файлу архива негде остаться: распакованное amemo сотрёт. То же с папкой, которую чистит система, пока держать
    байты негде."""
    target = api._migration_target(kb, agent=PERSON, can_write=True, name="Архив", crystal=None)
    done = writer.write(kb, store, docs, obsidian.read(vault), crystal=target["id"], agent=PERSON)
    pdf = attached(kb, target["id"], WIND)["отчёт.pdf"]
    assert done["counts"]["in_place"] == 0 and kb.execute(COPIES, (pdf[0],)).fetchone()[0] == 1
    source = obsidian.read(vault, in_place=True)
    file = vault / "Вложения" / "отчёт.pdf"
    assert writer.stays(kb, source, file)
    monkeypatch.setattr(places, "TEMP_ROOTS", (vault.parent,))
    assert not writer.stays(kb, source, file)
    monkeypatch.setattr(held, "_ROOT", [vault.parent / "state"])       # служба: байты ждут места, копии нет
    assert writer.stays(kb, source, file)


def test_a_pdf_of_the_notes_is_a_row_of_documents_and_leaves_the_list_without_breaking_the_note(
        kb, store, docs, vault, own_folder):
    crystal = migrate(kb, store, docs, vault, name="Из Obsidian")["crystal"]["id"]
    pdf = attached(kb, crystal, WIND)["отчёт.pdf"]
    every = [r[0] for r in kb.execute("SELECT id FROM crystal")]
    with visibility.using(every):
        page = document_list.rows(kb, store)
        assert [r["name"] for r in page["items"] if r["name"] in ("отчёт.pdf", "схема.png")] == ["отчёт.pdf"]
        assert next(r for r in page["items"] if r["name"] == "отчёт.pdf")["state"] == "in_place"
        assert document_list.remove(kb, [pdf[0]], agent=PERSON)["removed"] == 1
        assert "отчёт.pdf" not in [r["name"] for r in document_list.rows(kb, store)["items"]]
    assert objects.locate(kb, store, *pdf).is_file()                    # the note still opens its file


def test_an_interrupted_import_continues(kb, store, docs, vault, monkeypatch):
    monkeypatch.setattr(writer, "BATCH", 2)
    source = obsidian.read(vault)
    target = api._migration_target(kb, agent=PERSON, can_write=True, name="Из Obsidian", crystal=None)
    stop = threading.Event()

    def progress(state):
        if state["phase"] == "notes":
            assert state["brought"] == 2
            stop.set()                                     # после первой пачки заметок
    with pytest.raises(writer.Interrupted):
        writer.write(kb, store, docs, source, crystal=target["id"], agent=PERSON, progress=progress, cancel=stop)
    assert len(atoms(kb, target["id"])) == 2
    # Ещё одна остановка при разборе уже записанных заметок показывает всё те же две.
    stop.clear()
    with pytest.raises(writer.Interrupted):
        writer.write(kb, store, docs, source, crystal=target["id"], agent=PERSON, progress=progress, cancel=stop)
    assert len(atoms(kb, target["id"])) == 2
    done = writer.write(kb, store, docs, obsidian.read(vault), crystal=target["id"], agent=PERSON)
    assert done["counts"]["same"] == 2 and done["counts"]["atoms"] == 5 and done["counts"]["links"] == 7
    assert len(atoms(kb, target["id"])) == 7


def test_refusals(kb, store, docs, vault, tmp_path):
    with pytest.raises(api.Forbidden):
        api.migration_inspect(kb, tmp_path, agent=PERSON, owner=PERSON, local_owner=False, path=str(vault))
    with pytest.raises(api.Forbidden):
        api.migration_run(kb, store, docs, agent="model:bot", path=str(vault), name="Модель")
    with pytest.raises(api.BadRequest):
        api.migration_run(kb, store, docs, agent=PERSON, path=str(vault))                 # ни имени, ни кристалла
    with pytest.raises(api.BadRequest):
        api.migration_inspect(kb, tmp_path, agent=PERSON, owner=PERSON, local_owner=True, path=str(vault),
                              upload_id="x")
    with pytest.raises(api.BadRequest):
        api.migration_inspect(kb, tmp_path, agent=PERSON, owner=PERSON, local_owner=True, path=str(vault),
                              source="onenote")
    assert kb.execute("SELECT count(*) FROM crystal").fetchone()[0] == 1


def _tags_by_path(kb, crystal) -> dict[str, list]:
    return {path: p.get("tags") for path, (_, p, _, _) in atoms(kb, crystal).items()}


def test_the_writer_takes_the_spelling_the_pool_has(kb, store, docs, tmp_path):
    """Тег заметки — в написании, которое уже есть в пуле (drafts.spelling в writer.write), а не как в хранилище."""
    from amemo import records
    from amemo.records import Item

    records.commit(kb, [Item("atom", {"kind": "note", "label": {"ru": "Пул"}, "tags": ["Работа"]})], agent=PERSON)
    assert [t["tag"] for t in api.tag_counts(kb, q="работа")] == ["Работа"]
    vault = tmp_path / "Пул"
    vault.mkdir()
    (vault / "1.md").write_text("---\ntags: [работа]\n---\nТекст", encoding="utf-8")
    done = migrate(kb, store, docs, vault, name="Пул")
    assert _tags_by_path(kb, done["crystal"]["id"]) == {"1.md": ["Работа"]}


def test_one_run_gives_one_spelling_per_tag(kb, store, docs, tmp_path):
    """Пул пуст: две заметки одного запуска с «Работа» и «работа» получают одно написание — первое в запуске."""
    vault = tmp_path / "Случай"
    vault.mkdir()
    (vault / "1.md").write_text("---\ntags: [Работа]\n---\nПервая", encoding="utf-8")
    (vault / "2.md").write_text("Вторая #работа", encoding="utf-8")
    done = migrate(kb, store, docs, vault, name="Случай")
    assert _tags_by_path(kb, done["crystal"]["id"]) == {"1.md": ["Работа"], "2.md": ["Работа"]}
