"""Перенос из Obsidian в HTTP v1 и CLI (спецификация 2026-12-13-amemo-migration-obsidian-design): ответы по контракту,
фоновый перенос с ходом и итогом, повторный запуск в тот же кристалл, папка по пути — только владельцу локальной
службы, архив .zip — через загрузку; amemo migrate obsidian. starlette.testclient на настоящей базе (PostgreSQL 18)."""
import shutil
import time
import uuid
from pathlib import Path

import pytest

import contract
from amemo.ids import uuid7
from test_cli import js
from test_service_core import tokens_file
from test_service_write import ORIGIN, PERSON, V1, problem

pytest_plugins = ["test_service_write", "test_cli"]     # фикстуры kb, start, run

VAULT = Path(__file__).parent / "fixtures" / "obsidian-vault"


@pytest.fixture
def vault(tmp_path) -> Path:
    return Path(shutil.copytree(VAULT, tmp_path / "Хранилище"))


def wait(client, run_id: str) -> dict:
    """Ход переноса по контракту, пока он не закончится."""
    deadline = time.monotonic() + 120
    while True:
        body = contract.check(client.get(f"{V1}/migrations/{run_id}"), "/migrations/{id}")
        if body["state"] != "running":
            return body
        assert body["progress"]["done"] <= body["progress"]["total"]
        assert time.monotonic() < deadline, body
        time.sleep(0.1)


def test_preview_then_migrate_a_folder_in_the_background(start, kb, vault):
    client = start(person=True)
    preview = contract.check(client.post(f"{V1}/migrations/inspect", json={"path": str(vault)}),
                             "/migrations/inspect", "post")
    assert preview["name"] == "Хранилище" and preview["counts"]["atoms"] == 7
    started = client.post(f"{V1}/migrations", json={"path": str(vault), "name": "Из Obsidian"})
    assert started.status_code == 202, started.text
    run = contract.check(started, "/migrations", "post")
    assert run["state"] in ("running", "done") and run["crystal"]["name"] == "Из Obsidian"
    done = wait(client, run["id"])
    assert done["state"] == "done", done
    counts = done["report"]["counts"]
    assert {k: counts[k] for k in ("atoms", "links", "files", "tags")} == \
        {k: preview["counts"][k] for k in ("atoms", "links", "files", "tags")}
    assert [r["path"] for r in done["report"]["rejected"]] == ["Ошибка.md"]
    again = client.post(f"{V1}/migrations", json={"path": str(vault), "crystal": done["crystal"]["id"]})
    repeated = wait(client, contract.check(again, "/migrations", "post")["id"])
    assert repeated["report"]["counts"]["same"] == 7 and repeated["report"]["counts"]["atoms"] == 0
    problem(client.post(f"{V1}/migrations", json={"path": str(vault), "name": "из obsidian"}), 409,
            "crystal_exists", "/migrations", "post")
    problem(client.get(f"{V1}/migrations/0193b7c2-5e1a-7d40-9f2e-000000000099"), 404, "not_found",
            "/migrations/{id}")
    assert start().get(f"{V1}/migrations/{run['id']}").status_code == 404           # чужой запуск не виден
    problem(client.post(f"{V1}/migrations/inspect", json={"path": str(vault / "нет")}), 404, "folder_not_found",
            "/migrations/inspect", "post")
    problem(client.post(f"{V1}/migrations/inspect", json={}), 400, "bad_request", "/migrations/inspect", "post")


def test_a_preview_into_an_existing_crystal_tells_what_is_new_changed_and_gone(start, kb, vault):
    """Аудит G11: повторный перенос из приложения — до подтверждения видно, что новое, что изменилось и чего в
    источнике больше нет (эти записи остаются)."""
    client = start(person=True)
    first = client.post(f"{V1}/migrations", json={"path": str(vault), "name": "Из Obsidian"})
    done = wait(client, contract.check(first, "/migrations", "post")["id"])
    crystal = done["crystal"]["id"]
    plain = contract.check(client.post(f"{V1}/migrations/inspect", json={"path": str(vault)}),
                           "/migrations/inspect", "post")
    assert "into" not in plain
    (vault / "Входящие" / "Идея.md").write_text("# Идея\n\nДругой текст идеи.\n", encoding="utf-8")
    (vault / "Справочник.md").unlink()
    (vault / "Новое.md").write_text("# Новое\n\nЗаметка после первого переноса.\n", encoding="utf-8")
    preview = contract.check(client.post(f"{V1}/migrations/inspect", json={"path": str(vault), "crystal": crystal}),
                             "/migrations/inspect", "post")
    into = preview["into"]
    assert into["crystal"] == {"id": crystal, "name": "Из Obsidian"}
    assert (into["new"], into["changed"], into["same"], into["missing"]) == (1, 1, 5, 1), into
    assert [m["path"] for m in into["missing_list"]] == ["Справочник.md"]
    assert kb.execute("SELECT count(*) FROM atom WHERE crystal = %s", (crystal,)).fetchone()[0] == 7   # не пишет
    again = wait(client, contract.check(client.post(f"{V1}/migrations", json={"path": str(vault), "crystal": crystal}),
                                        "/migrations", "post")["id"])
    counts = again["report"]["counts"]
    assert (counts["atoms"], counts["revised"], counts["same"]) == (1, 1, 5)
    assert again["progress"]["brought"] == 2  # пять прежних записей не перенесены этим запуском
    assert [m["path"] for m in again["report"]["missing"]] == ["Справочник.md"]
    problem(client.post(f"{V1}/migrations/inspect", json={"path": str(vault),
                                                          "crystal": "0193b7c2-5e1a-7d40-9f2e-000000000099"}),
            404, "crystal_not_found", "/migrations/inspect", "post")


def _migrated(client, vault, name="Из Obsidian") -> str:
    first = client.post(f"{V1}/migrations", json={"path": str(vault), "name": name})
    done = wait(client, contract.check(first, "/migrations", "post")["id"])
    assert done["state"] == "done" and done["existing"] is False, done
    return done["crystal"]["id"]


def _record(kb, crystal: str, path: str):
    return kb.execute("SELECT a.id, r.payload FROM atom a JOIN atom_current r ON r.atom_id = a.id WHERE a.crystal = %s "
                      "AND r.payload->'provenance'->>'import_path' = %s", (crystal, path)).fetchone()


def test_a_note_edited_in_amemo_is_not_overwritten_without_the_box(start, kb, vault):
    """Аудит C6, C12: заметка, правленная в amemo после переноса, не заменяется текстом источника по умолчанию;
    просмотр и запуск считают одинаково; с overwrite — заменяется."""
    from amemo import records

    client = start(person=True)
    crystal = _migrated(client, vault)
    rid, body = _record(kb, crystal, "Входящие/Идея.md")
    edited = {**body, "summary_plain": {"ru": "Правка в amemo"}}
    records.commit(kb, [records.Item("atom", edited, rid)], agent=PERSON, reason="правка в amemo")
    (vault / "Входящие" / "Идея.md").write_text("# Идея\n\nДругой текст идеи.\n", encoding="utf-8")
    preview = contract.check(client.post(f"{V1}/migrations/inspect", json={"path": str(vault), "crystal": crystal}),
                             "/migrations/inspect", "post")
    into = preview["into"]
    assert (into["changed"], into["edited"], into["edited_list"]) == (0, 1, ["Входящие/Идея.md"]), into
    assert preview["holders"][0]["id"] == crystal
    kept = wait(client, contract.check(client.post(f"{V1}/migrations", json={"path": str(vault), "crystal": crystal}),
                                       "/migrations", "post")["id"])
    assert kept["existing"] is True and kept["report"]["counts"]["kept"] == 1
    assert kept["report"]["kept"] == ["Входящие/Идея.md"]
    assert _record(kb, crystal, "Входящие/Идея.md")[1]["summary_plain"] == {"ru": "Правка в amemo"}
    taken = wait(client, contract.check(client.post(f"{V1}/migrations", json={
        "path": str(vault), "crystal": crystal, "overwrite": True}), "/migrations", "post")["id"])
    assert taken["report"]["counts"]["revised"] == 1
    assert "Другой текст" in str(_record(kb, crystal, "Входящие/Идея.md")[1])


def test_a_note_tidied_in_amemo_keeps_its_layout(start, kb, vault):
    """«Поправить оформление» — правка в amemo: повторный перенос не пишет поверх неё прежнее оформление."""
    client = start(person=True)
    idea = vault / "Входящие" / "Идея.md"
    idea.write_text("Нужно:\n- трос\n- смазка\n", encoding="utf-8")
    crystal = _migrated(client, vault)
    rid = _record(kb, crystal, "Входящие/Идея.md")[0]
    n = kb.execute("SELECT n FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
    assert client.post(f"{V1}/records/atm:{rid}/tidy", json={"n": n}).json()["changed"] is True
    idea.write_text("Нужно:\n- трос\n- смазка\n- ветошь\n", encoding="utf-8")
    again = wait(client, client.post(f"{V1}/migrations", json={"path": str(vault), "crystal": crystal}).json()["id"])
    assert again["report"]["kept"] == ["Входящие/Идея.md"]
    assert _record(kb, crystal, "Входящие/Идея.md")[1]["body"] == {"ru": "Нужно:\n\n- трос\n- смазка"}


def test_records_moved_before_the_source_was_recorded_are_matched_by_their_notes(start, kb, vault, monkeypatch):
    """Записи, перенесённые до того, как источник стал записываться: то ли это хранилище, решают заметки — при
    совпадении путей это повторный перенос."""
    from amemo.migrate import writer

    client = start(person=True)
    with monkeypatch.context() as old:            # перенос до этой правки: источник не записывался
        made = writer.payload
        old.setattr(writer, "payload", lambda note, kind, attachments=None, vault=None: made(note, kind, attachments))
        crystal = _migrated(client, vault)
    assert "import_vault" not in str(_record(kb, crystal, "Входящие/Идея.md")[1])
    (vault / "Входящие" / "Идея.md").write_text("# Идея\n\nДругой текст идеи.\n", encoding="utf-8")
    into = contract.check(client.post(f"{V1}/migrations/inspect", json={"path": str(vault), "crystal": crystal}),
                          "/migrations/inspect", "post")["into"]
    assert (into["changed"], into["changed_list"], into["other"], into["foreign"]) == \
        (1, ["Входящие/Идея.md"], 0, False), into


def test_links_left_to_write_make_a_migration_again_worth_running(start, kb, vault, monkeypatch):
    """Аудит C16: заметки уже записаны, связей нет (запуск остановлен на связях) — просмотр их считает; связь,
    которую человек убрал в amemo, не возвращается (K4)."""
    from amemo import records
    from amemo.migrate import writer

    client = start(person=True)
    with monkeypatch.context() as stopped:             # первый запуск остановлен до связей
        stopped.setattr(writer, "pairs", lambda source, accepted, more=None: [])
        crystal = _migrated(client, vault)
    assert kb.execute("SELECT count(*) FROM link WHERE rel = 'see_also'").fetchone()[0] == 0
    wanted = len(writer.pairs(writer_source(vault), {n.path for n in writer_source(vault).notes} - {"Ошибка.md"}))
    into = client.post(f"{V1}/migrations/inspect", json={"path": str(vault), "crystal": crystal}).json()["into"]
    assert (into["new"], into["changed"], into["links"]) == (0, 0, wanted), into
    wait(client, client.post(f"{V1}/migrations", json={"path": str(vault), "crystal": crystal}).json()["id"])
    link_id = kb.execute("SELECT id FROM link WHERE rel = 'see_also' AND retired_at IS NULL LIMIT 1").fetchone()[0]
    records.retire_link(kb, link_id, agent=PERSON, reason="лишняя связь")
    into = client.post(f"{V1}/migrations/inspect", json={"path": str(vault), "crystal": crystal}).json()["into"]
    assert into["links"] == 0, into
    again = wait(client, client.post(f"{V1}/migrations", json={"path": str(vault), "crystal": crystal}).json()["id"])
    assert again["report"]["counts"]["links"] == 0


def writer_source(vault):
    from amemo.migrate import obsidian

    return obsidian.read(vault)


def test_a_merged_record_is_neither_promised_nor_missing(start, kb, vault):
    """Аудит C19: заметка слитой записи пропускается и в просмотре, и в запуске."""
    client = start(person=True)
    crystal = _migrated(client, vault)
    rid, _ = _record(kb, crystal, "Входящие/Идея.md")
    kb.execute("UPDATE atom SET status = 'superseded' WHERE id = %s", (rid,))
    (vault / "Входящие" / "Идея.md").write_text("# Идея\n\nДругой текст идеи.\n", encoding="utf-8")
    into = client.post(f"{V1}/migrations/inspect", json={"path": str(vault), "crystal": crystal}).json()["into"]
    assert (into["changed"], into["retired"]) == (0, 1), into
    run = wait(client, client.post(f"{V1}/migrations", json={"path": str(vault), "crystal": crystal}).json()["id"])
    assert run["report"]["counts"]["retired"] == 1
    assert [r["path"] for r in run["report"]["rejected"]] == ["Ошибка.md"]           # только всегда не принятая


def test_catalysts_memory_crystal_takes_no_migration_or_bundle(start, kb, vault):
    """Аудит C17: кристалл памяти Каталиста — не цель переноса и импорта."""
    client = start(person=True)                    # the service makes the person's destinations at its start
    memory = str(kb.execute("SELECT crystal FROM catalyst_destination WHERE purpose = 'catalyst'").fetchone()[0])
    problem(client.post(f"{V1}/migrations/inspect", json={"path": str(vault), "crystal": memory}), 409,
            "crystal_service", "/migrations/inspect", "post")
    problem(client.post(f"{V1}/migrations", json={"path": str(vault), "crystal": memory}), 409,
            "crystal_service", "/migrations", "post")


def test_a_folder_path_only_for_the_owner_of_the_local_service(start, kb, vault, tmp_path):
    model = start()                                         # локальная служба, но не человек
    shared = start({"AMEMO_TOKENS": tokens_file(tmp_path, ("t-ann", PERSON, True))})
    shared.headers["Authorization"] = "Bearer t-ann"       # тот же человек, но служба общая
    before = set(kb.execute("SELECT id, name FROM crystal"))
    for client in (model, shared):
        for path, body in (("/migrations/inspect", {"path": str(vault)}),
                           ("/migrations", {"path": str(vault), "name": "Чужое"})):
            assert "local service" in problem(client.post(f"{V1}{path}", json=body), 403, "forbidden", path,
                                              "post")["detail"]
    assert set(kb.execute("SELECT id, name FROM crystal")) == before
    assert kb.execute("SELECT count(*) FROM atom").fetchone()[0] == 0


def test_a_running_migration_stops_and_a_new_run_continues_it(start, kb, vault, monkeypatch):
    """«Остановить»: the run ends as interrupted between steps; a run into the same crystal takes the rest."""
    from amemo.migrate import writer
    real = writer.write

    def held(*args, cancel=None, **kwargs):
        deadline = time.monotonic() + 30
        while cancel is not None and not cancel.is_set() and time.monotonic() < deadline:
            time.sleep(0.02)
        return real(*args, cancel=cancel, **kwargs)

    monkeypatch.setattr(writer, "write", held)
    client = start(person=True)
    assert client.get(f"{V1}/session").json()["local"] is True
    assert start().get(f"{V1}/session").json()["local"] is False
    run = contract.check(client.post(f"{V1}/migrations", json={"path": str(vault), "name": "Стоп"}),
                         "/migrations", "post")
    problem(start().post(f"{V1}/migrations/{run['id']}/stop"), 404, "not_found", "/migrations/{id}/stop", "post")
    stopped = contract.check(client.post(f"{V1}/migrations/{run['id']}/stop"), "/migrations/{id}/stop", "post")
    assert stopped["id"] == run["id"]
    done = wait(client, run["id"])
    assert done["state"] == "interrupted" and "again" in done["error"]
    assert done["progress"]["brought"] == 0  # остановка после первого вложения
    monkeypatch.setattr(writer, "write", real)
    again = client.post(f"{V1}/migrations", json={"path": str(vault), "crystal": run["crystal"]["id"]})
    finished = wait(client, contract.check(again, "/migrations", "post")["id"])
    counts = finished["report"]["counts"]
    assert finished["state"] == "done" and counts["atoms"] + counts["same"] == 7
    assert contract.check(client.post(f"{V1}/migrations/{run['id']}/stop"), "/migrations/{id}/stop",
                          "post")["state"] == "interrupted"
    problem(client.post(f"{V1}/migrations/0193b7c2-5e1a-7d40-9f2e-000000000099/stop"), 404, "not_found",
            "/migrations/{id}/stop", "post")


def test_a_zip_goes_through_the_upload(start, kb, vault, tmp_path):
    client = start(person=True)
    archive = shutil.make_archive(str(tmp_path / "vault"), "zip", vault.parent, vault.name)
    with open(archive, "rb") as f:
        up = client.post(f"{V1}/bundles/inspect", files={"file": ("vault.zip", f, "application/zip")},
                         headers={"Origin": ORIGIN})
    assert up.status_code == 200, up.text
    upload_id = up.json()["upload_id"]
    preview = contract.check(client.post(f"{V1}/migrations/inspect", json={"upload_id": upload_id}),
                             "/migrations/inspect", "post")
    assert preview["name"] == "Хранилище" and preview["counts"]["atoms"] == 7
    done = wait(client, contract.check(client.post(f"{V1}/migrations", json={"upload_id": upload_id,
                                                                            "name": "Архив"}),
                                       "/migrations", "post")["id"])
    assert done["state"] == "done" and done["report"]["counts"]["atoms"] == 7


def test_amemo_migrate_obsidian(run, kb, vault):
    code, out, err = run("migrate", "obsidian", str(vault), "--dry-run")
    assert code == 0, err
    assert "notes 8, records to make 7" in out and "Not moved: canvas — 1" in out
    assert kb.execute("SELECT count(*) FROM atom").fetchone()[0] == 0
    code, out, err = run("migrate", "obsidian", str(vault), "--name", "Из Obsidian", "--json")
    assert code == 0, err
    done = js(out)
    assert done["crystal"]["name"] == "Из Obsidian" and done["counts"]["atoms"] == 7
    code, out, err = run("migrate", "obsidian", str(vault), "--into", done["crystal"]["id"])
    assert code == 0 and "unchanged 7" in out, err
    code, _, err = run("migrate", "obsidian", str(vault))
    assert code == 2 and "--name" in err
    code, _, err = run("migrate", "obsidian", str(vault), "--name", "Модель", "--agent", "model:x")
    assert code == 2 and "only a person" in err


# --- Notion и Evernote (спецификация 2026-12-14-amemo-migration-notion-evernote-design) ---

FIXTURES = Path(__file__).parent / "fixtures"
NOTION = FIXTURES / "notion-export"
EVERNOTE = FIXTURES / "evernote"
NOTION_COUNTS = {"notes": 6, "atoms": 6, "folders": 3, "tags": 3, "links": 5, "dangling": 2, "files": 3,
                 "unused": 1, "rejected": 0}
EVERNOTE_COUNTS = {"notes": 6, "atoms": 6, "folders": 2, "tags": 4, "links": 1, "dangling": 2, "files": 3,
                   "unused": 1, "rejected": 0}


def upload(client, path: Path, name: str, mime: str) -> dict:
    with open(path, "rb") as f:
        up = client.post(f"{V1}/bundles/inspect", files={"file": (name, f, mime)}, headers={"Origin": ORIGIN})
    assert up.status_code == 200, up.text
    return up.json()


def payloads(kb, crystal: str) -> dict[str, dict]:
    """Тела атомов кристалла по названию."""
    found = kb.execute("SELECT r.payload FROM atom a JOIN atom_current r ON r.atom_id = a.id WHERE a.crystal = %s",
                       (crystal,)).fetchall()
    return {next(iter(p["label"].values())): p for (p,) in found}


@pytest.fixture
def notion_parts(tmp_path) -> Path:
    from test_migrate_notion import parts
    return parts(Path(shutil.copytree(NOTION, tmp_path / "Export-5f1e")), tmp_path / "zips")


def test_a_notion_export_in_parts_through_the_upload(start, kb, notion_parts):
    client = start(person=True)
    up = upload(client, notion_parts, "Export-5f1e.zip", "application/zip")
    assert up["report"]["format"] == "parts"
    body = {"source": "notion", "upload_id": up["upload_id"]}
    preview = contract.check(client.post(f"{V1}/migrations/inspect", json=body), "/migrations/inspect", "post")
    assert preview["source"] == "notion" and preview["name"] == "Notion"
    assert {k: preview["counts"][k] for k in NOTION_COUNTS} == NOTION_COUNTS
    assert {u["kind"]: u["count"] for u in preview["unsupported"]} == {"database": 1, "embed": 2}
    run = contract.check(client.post(f"{V1}/migrations", json={**body, "name": "Из Notion"}), "/migrations", "post")
    done = wait(client, run["id"])
    assert done["state"] == "done" and done["source"] == "notion", done
    counts = done["report"]["counts"]
    assert {k: counts[k] for k in ("atoms", "links", "files", "tags")} == {"atoms": 6, "links": 5, "files": 3,
                                                                         "tags": 3}
    found = payloads(kb, done["crystal"]["id"])
    assert sorted(found) == ["Входящие", "Заказать стекло", "Кампус", "Проверить снег", "Проекты", "Расчёт ветра"]
    assert {p["provenance"]["import_source"] for p in found.values()} == {"notion"}
    assert found["Проверить снег"]["tags"] == ["снег", "расчёт"]
    assert "[[Кампус|кампус]]" in found["Входящие"]["body"]["ru"]
    assert [a["name"] for a in found["Расчёт ветра"]["attachments"]] == ["схема.png"]
    again = wait(client, contract.check(client.post(f"{V1}/migrations", json={**body, "crystal": done["crystal"]["id"]}),
                                        "/migrations", "post")["id"])
    assert again["report"]["counts"]["same"] == 6 and again["report"]["counts"]["atoms"] == 0


def test_evernote_notebooks_as_several_uploads(start, kb):
    client = start(person=True)
    ups = [upload(client, EVERNOTE / name, name, "application/xml") for name in ("Рабочий блокнот.enex", "Личное.enex")]
    assert [u["report"]["format"] for u in ups] == ["enex", "enex"]
    body = {"source": "evernote", "upload_id": [u["upload_id"] for u in ups]}
    preview = contract.check(client.post(f"{V1}/migrations/inspect", json=body), "/migrations/inspect", "post")
    assert preview["name"] == "Evernote"
    assert {k: preview["counts"][k] for k in EVERNOTE_COUNTS} == EVERNOTE_COUNTS
    assert {u["kind"]: u["count"] for u in preview["unsupported"]} == {"encrypted": 1, "missing_media": 1,
                                                                       "reminder": 1}
    assert any("same created time and title" in w for w in preview["warnings"])
    done = wait(client, contract.check(client.post(f"{V1}/migrations", json={**body, "name": "Из Evernote"}),
                                       "/migrations", "post")["id"])
    assert done["state"] == "done" and done["report"]["counts"]["links"] == 1, done
    snow = payloads(kb, done["crystal"]["id"])["Снеговая нагрузка"]
    assert snow["provenance"]["import_url"] == "https://example.org/sp20"
    assert snow["provenance"]["import_author"] == "Анна Петрова"
    assert snow["provenance"]["import_created"] == "2024-01-15T09:30:00Z"
    assert sorted(a["name"] for a in snow["attachments"]) == ["отчёт.pdf", "схема.png", "черновик.txt"]
    single = contract.check(client.post(f"{V1}/migrations/inspect", json={**body, "upload_id": ups[1]["upload_id"]}),
                            "/migrations/inspect", "post")
    assert single["name"] == "Личное" and single["counts"]["notes"] == 2
    problem(client.post(f"{V1}/migrations/inspect", json={"source": "notion", "upload_id": body["upload_id"]}), 400,
            "bad_request", "/migrations/inspect", "post")


def test_notion_and_evernote_folders_by_path(start, kb):
    client = start(person=True)
    notion = contract.check(client.post(f"{V1}/migrations/inspect", json={"source": "notion", "path": str(NOTION)}),
                            "/migrations/inspect", "post")
    assert notion["name"] == "notion-export" and notion["counts"]["atoms"] == 6
    books = contract.check(client.post(f"{V1}/migrations/inspect", json={"source": "evernote",
                                                                          "path": str(EVERNOTE)}),
                           "/migrations/inspect", "post")
    assert books["counts"]["atoms"] == 6 and books["counts"]["files"] == 3
    problem(client.post(f"{V1}/migrations/inspect", json={"source": "onenote", "path": str(NOTION)}), 400,
            "bad_request", "/migrations/inspect", "post")
    assert "local service" in problem(start().post(f"{V1}/migrations/inspect", json={"source": "evernote",
                                                                                      "path": str(EVERNOTE)}),
                                      403, "forbidden", "/migrations/inspect", "post")["detail"]
    assert kb.execute("SELECT count(*) FROM atom").fetchone()[0] == 0


def test_amemo_migrate_notion_and_evernote(run, kb, notion_parts):
    code, out, err = run("migrate", "notion", str(notion_parts), "--dry-run")
    assert code == 0, err
    assert "notes 6, records to make 6" in out and "Not moved: database — 1" in out
    assert kb.execute("SELECT count(*) FROM atom").fetchone()[0] == 0
    code, out, err = run("migrate", "notion", str(notion_parts), "--name", "Из Notion", "--json")
    assert code == 0, err
    assert js(out)["counts"]["atoms"] == 6 and js(out)["counts"]["links"] == 5
    books = [str(EVERNOTE / "Рабочий блокнот.enex"), str(EVERNOTE / "Личное.enex")]
    code, out, err = run("migrate", "evernote", *books, "--name", "Из Evernote", "--json")
    assert code == 0, err
    done = js(out)
    assert done["counts"]["atoms"] == 6 and done["counts"]["links"] == 1 and done["counts"]["files"] == 3
    code, out, err = run("migrate", "evernote", *books, "--into", done["crystal"]["id"])
    assert code == 0 and "unchanged 6" in out, err
    code, _, err = run("migrate", "evernote", str(EVERNOTE / "нет.enex"), "--dry-run")
    assert code != 0 and "no such file" in err


# --- повторный перенос: источник узнаётся по заметкам, а не по имени (recheck-round4, K0–K2, K5) ---

def _into(client, body: dict, crystal: str) -> dict:
    return contract.check(client.post(f"{V1}/migrations/inspect", json={**body, "crystal": crystal}),
                          "/migrations/inspect", "post")


def test_one_notebook_after_two_is_the_same_source(start, kb, tmp_path):
    """Evernote: блокноты переносились вместе, потом один из них — заметки находятся по пути, а не по имени."""
    client = start(person=True)
    first = wait(client, client.post(f"{V1}/migrations", json={
        "source": "evernote", "path": str(EVERNOTE), "name": "Из Evernote"}).json()["id"])
    crystal = first["crystal"]["id"]
    alone = tmp_path / "один"
    alone.mkdir()
    shutil.copy(EVERNOTE / "Личное.enex", alone / "Личное.enex")
    preview = _into(client, {"source": "evernote", "path": str(alone)}, crystal)
    assert preview["name"] == "Личное" and preview["holders"][0]["id"] == crystal
    into = preview["into"]
    assert (into["new"], into["same"], into["missing"], into["foreign"]) == (0, 2, 4, False), into


def test_a_notion_export_from_another_folder_is_the_same_source(start, kb, tmp_path):
    client = start(person=True)
    first = wait(client, client.post(f"{V1}/migrations", json={
        "source": "notion", "path": str(NOTION), "name": "Из Notion"}).json()["id"])
    again = Path(shutil.copytree(NOTION, tmp_path / "notion-january"))
    into = _into(client, {"source": "notion", "path": str(again)}, first["crystal"]["id"])["into"]
    assert (into["new"], into["same"], into["foreign"]) == (0, 6, False), into


def test_a_renamed_vault_is_the_same_vault(start, kb, vault, tmp_path):
    client = start(person=True)
    crystal = _migrated(client, vault)
    renamed = Path(shutil.copytree(vault, tmp_path / "Переименованное"))
    preview = _into(client, {"path": str(renamed)}, crystal)
    assert preview["holders"][0]["id"] == crystal
    into = preview["into"]
    assert (into["new"], into["same"], into["other"], into["foreign"]) == (0, 7, 0, False), into


def test_two_vaults_with_one_name_are_told_apart_by_their_notes(start, kb, vault, tmp_path):
    """Два хранилища с одним именем папки: по общему пути ничего не заменяется без галочки — заметка пишется
    рядом, а экран называет пути, которые есть в обоих."""
    client = start(person=True)
    crystal = _migrated(client, vault)
    work = tmp_path / "работа" / "Хранилище"
    work.mkdir(parents=True)
    (work / "Справочник.md").write_text("# Справочник\n\nРабочий справочник.\n", encoding="utf-8")
    for name in ("План", "Совещание", "Задачи"):
        (work / f"{name}.md").write_text(f"# {name}\n\nРабочая заметка {name}.\n", encoding="utf-8")
    into = _into(client, {"path": str(work)}, crystal)["into"]
    assert (into["new"], into["other"], into["other_list"], into["changed"], into["missing"]) == \
        (3, 1, ["Справочник.md"], 0, 0), into
    assert into["foreign"] is True
    before = _record(kb, crystal, "Справочник.md")
    wait(client, client.post(f"{V1}/migrations", json={"path": str(work), "crystal": crystal}).json()["id"])
    assert kb.execute("SELECT r.payload FROM atom_current r WHERE r.atom_id = %s", (before[0],)).fetchone()[0] \
        == before[1]
    texts = [str(p) for p in payloads(kb, crystal).values()]
    assert any("Рабочий справочник" in t for t in texts)


def test_a_note_with_amemo_id_keeps_an_edit_made_in_amemo(start, kb, tmp_path):
    """Заметка выгружена из amemo (amemo_id в шапке): то же содержание — без изменений; запись сделана или правлена
    в amemo — остаётся как есть без галочки."""
    from amemo import records

    client = start(person=True)
    made = records.commit(kb, [records.Item("atom", {
        "kind": "note", "label": {"ru": "Записка"}, "summary_plain": {"ru": "Записка"},
        "body": {"ru": "Текст из amemo."}, "basis": "author"}),
        records.Item("atom", {"kind": "note", "label": {"ru": "Вторая"}, "summary_plain": {"ru": "Вторая"},
                              "body": {"ru": "Как было."}, "basis": "author"})], agent=PERSON, reason="правка")
    first, second = (rev.record_id for rev in made.revisions)
    home = str(kb.execute("SELECT crystal FROM atom WHERE id = %s", (first,)).fetchone()[0])
    folder = tmp_path / "выгрузка"
    folder.mkdir()
    (folder / "Записка.md").write_text(f"---\namemo_id: atm:{first}\n---\n# Записка\n\nСтарый текст из файла.\n",
                                       encoding="utf-8")
    (folder / "Вторая.md").write_text(f"---\namemo_id: atm:{second}\n---\n# Вторая\n\nКак было.\n", encoding="utf-8")
    into = _into(client, {"path": str(folder)}, home)["into"]
    assert (into["edited"], into["edited_list"], into["same"], into["changed"]) == (1, ["Записка.md"], 1, 0), into
    run = wait(client, client.post(f"{V1}/migrations", json={"path": str(folder), "crystal": home}).json()["id"])
    assert run["report"]["kept"] == ["Записка.md"]
    body = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (first,)).fetchone()[0]
    assert body["body"] == {"ru": "Текст из amemo."}


def test_an_edit_made_during_the_run_stays(start, kb, vault, monkeypatch):
    """K5: запись правят в amemo, пока идёт перенос, — правка остаётся, а отчёт называет заметку."""
    from amemo import records
    from amemo.migrate import writer

    client = start(person=True)
    crystal = _migrated(client, vault)
    (vault / "Входящие" / "Идея.md").write_text("# Идея\n\nДругой текст идеи.\n", encoding="utf-8")
    planned = writer.plan

    def edit_meanwhile(conn, source, target, existing=None):
        out = planned(conn, source, target, existing)
        rid, body = _record(kb, crystal, "Входящие/Идея.md")
        records.commit(kb, [records.Item("atom", {**body, "summary_plain": {"ru": "Правка на ходу"}}, rid)],
                       agent=PERSON, reason="правка на ходу")
        return out
    monkeypatch.setattr(writer, "plan", edit_meanwhile)
    run = wait(client, client.post(f"{V1}/migrations", json={"path": str(vault), "crystal": crystal}).json()["id"])
    assert run["report"]["kept"] == ["Входящие/Идея.md"] and run["report"]["counts"]["revised"] == 0, run["report"]
    assert _record(kb, crystal, "Входящие/Идея.md")[1]["summary_plain"] == {"ru": "Правка на ходу"}


# --- каждый источник дважды: второй запуск ничего не пишет (recheck-round5, правила 1–13) ---

def _run(client, body: dict, target: dict) -> dict:
    done = wait(client, contract.check(client.post(f"{V1}/migrations", json={**body, **target}), "/migrations",
                                       "post")["id"])
    assert done["state"] == "done", done
    return done


def _nothing(report: dict) -> None:
    c = report["counts"]
    assert (c["atoms"], c["revised"], c["elsewhere"], c["links"]) == (0, 0, 0, 0), report


def _atoms(kb, crystal: str) -> int:
    return kb.execute("SELECT count(*) FROM atom WHERE crystal = %s", (crystal,)).fetchone()[0]


def _vault(root: Path, notes: dict[str, str]) -> Path:
    for path, text in notes.items():
        file = root / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, encoding="utf-8")
    return root


def _plain(tmp_path, client, kb):
    vault = Path(shutil.copytree(VAULT, tmp_path / "Хранилище"))
    first = _run(client, {"path": str(vault)}, {"name": "Сад"})
    return first["crystal"]["id"], {"path": str(vault)}, None


def _decomposed(tmp_path, client, kb):
    import unicodedata

    names = ["Рабочий стол", "Мой план", "Чёрновик", "Лес"]
    vault = _vault(tmp_path / "Мак", {unicodedata.normalize("NFD", f"{n}.md"): f"# {n}\n\nТекст {n}.\n"
                                      for n in names})
    first = _run(client, {"path": str(vault)}, {"name": "Мак"})
    assert first["report"]["counts"]["atoms"] == 4
    return first["crystal"]["id"], {"path": str(vault)}, None


def _renamed(tmp_path, client, kb):
    vault = Path(shutil.copytree(VAULT, tmp_path / "Хранилище"))
    crystal = _run(client, {"path": str(vault)}, {"name": "Сад"})["crystal"]["id"]
    again = Path(shutil.copytree(vault, tmp_path / "Переименованное"))
    second = _run(client, {"path": str(again)}, {"crystal": crystal})
    _nothing(second["report"])
    vaults = {r[0] for r in kb.execute("SELECT DISTINCT r.payload->'provenance'->>'import_vault' FROM atom a "
                                       "JOIN atom_current r ON r.atom_id = a.id WHERE a.crystal = %s", (crystal,))}
    assert vaults == {"Хранилище"}
    return crystal, {"path": str(again)}, None


def _same_name(tmp_path, client, kb):
    vault = Path(shutil.copytree(VAULT, tmp_path / "a" / "Хранилище"))
    crystal = _run(client, {"path": str(vault)}, {"name": "Сад"})["crystal"]["id"]
    before = _record(kb, crystal, "Справочник.md")
    work = _vault(tmp_path / "b" / "Хранилище", {
        "Справочник.md": "# Справочник\n\nРабочий справочник.\n", "План.md": "# План\n\nРабочий план.\n",
        "Задачи.md": "# Задачи\n\nРабочие задачи.\n"})
    second = _run(client, {"path": str(work)}, {"crystal": crystal})
    assert second["report"]["counts"]["atoms"] == 3

    def check():
        assert kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (before[0],)).fetchone()[0] \
            == before[1]
    return crystal, {"path": str(work)}, check


def _small_next_to_large(tmp_path, client, kb):
    notes = {f"Заметка {i}.md": f"# Заметка {i}\n\nТекст {i}.\n" for i in range(12)}
    notes["README.md"] = "# README\n\nЛичное хранилище.\n"
    notes["index.md"] = "# index\n\nОглавление личного.\n"
    large = _vault(tmp_path / "Личное", notes)
    crystal = _run(client, {"path": str(large)}, {"name": "Личное"})["crystal"]["id"]
    readme = _record(kb, crystal, "README.md")
    small = _vault(tmp_path / "Рецепты", {"README.md": "# README\n\nРецепты: о чём.\n",
                                          "index.md": "# index\n\nОглавление рецептов.\n",
                                          "Борщ.md": "# Борщ\n\nСвёкла и капуста.\n"})
    into = _into(client, {"path": str(small)}, crystal)["into"]
    assert (into["other"], into["new"], into["changed"], into["missing"]) == (2, 1, 0, 0), into
    second = _run(client, {"path": str(small)}, {"crystal": crystal})
    assert second["report"]["counts"]["atoms"] == 3

    def check():
        assert kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (readme[0],)).fetchone()[0] \
            == readme[1]
    return crystal, {"path": str(small)}, check


def _moved_to_folders(tmp_path, client, kb):
    notes = {f"Н{i:03}.md": f"# Н{i:03}\n\nСвоё содержание {i}.\n" for i in range(100)}
    vault = _vault(tmp_path / "Сотня", notes)
    crystal = _run(client, {"path": str(vault)}, {"name": "Сотня"})["crystal"]["id"]
    (vault / "Архив").mkdir()
    for i in range(60):
        (vault / f"Н{i:03}.md").rename(vault / "Архив" / f"Н{i:03}.md")
    second = _run(client, {"path": str(vault)}, {"crystal": crystal})
    c = second["report"]["counts"]
    assert (c["atoms"], c["revised"], c["same"]) == (0, 60, 40), c
    assert _atoms(kb, crystal) == 100
    return crystal, {"path": str(vault)}, lambda: _atoms(kb, crystal) == 100


def _notion_zip_then_folder(tmp_path, client, kb):
    import zipfile

    packed = tmp_path / "Export-1a2b.zip"
    with zipfile.ZipFile(packed, "w") as z:
        for file in NOTION.rglob("*"):
            if file.is_file():
                z.write(file, file.relative_to(NOTION).as_posix())
    up = upload(client, packed, packed.name, "application/zip")          # a .zip comes through an upload
    first = _run(client, {"source": "notion", "upload_id": up["upload_id"]}, {"name": "Notion"})
    crystal = first["crystal"]["id"]
    folder = tmp_path / "Export-1a2b"
    with zipfile.ZipFile(packed) as z:
        z.extractall(folder)
    second = _run(client, {"source": "notion", "path": str(folder)}, {"crystal": crystal})
    _nothing(second["report"])
    return crystal, {"source": "notion", "path": str(folder)}, None


def _notion_renamed_parent(tmp_path, client, kb):
    root = Path(shutil.copytree(NOTION, tmp_path / "notion"))
    crystal = _run(client, {"source": "notion", "path": str(root)}, {"name": "Notion"})["crystal"]["id"]
    parent = root / "Проекты 1a2b3c4d5e6f40718293a4b5c6d7e8f9"
    old = parent / "Кампус 2b3c4d5e6f70418293a4b5c6d7e8f9a0"
    old.rename(parent / "Кампус 2027 2b3c4d5e6f70418293a4b5c6d7e8f9a0")
    second = _run(client, {"source": "notion", "path": str(root)}, {"crystal": crystal})
    assert second["report"]["counts"]["atoms"] == 0, second["report"]
    return crystal, {"source": "notion", "path": str(root)}, None


def _evernote(tmp_path, client, kb):
    up = upload(client, EVERNOTE / "Рабочий блокнот.enex", "Рабочий блокнот.enex", "application/xml")
    body = {"source": "evernote", "upload_id": [up["upload_id"]]}               # as the app sends a notebook
    first = _run(client, body, {"name": "Evernote"})
    return first["crystal"]["id"], body, None


def _exported_with_own_sources(tmp_path, client, kb):
    from amemo import bundle, notes_md, records
    import zipfile

    own = "Вывод по книге.\n\n## Источники\n\n- Иванов, 2019\n\n## Дальше\n\nГлавная мысль."
    made = records.commit(kb, [records.Item("atom", {
        "kind": "note", "label": {"ru": "Книга"}, "summary_plain": {"ru": "Книга"}, "body": {"ru": own},
        "basis": "author", "tags": ["чтение"]})], agent=PERSON, reason="правка")
    rid = made.revisions[0].record_id
    home = str(kb.execute("SELECT crystal FROM atom WHERE id = %s", (rid,)).fetchone()[0])
    out = tmp_path / "notes.zip"
    store = client.app.state.store
    notes_md.export(kb, store=store, out=out, selection=bundle.Selection(tags=("чтение",)), agent=PERSON)
    root = tmp_path / "выгрузка"
    with zipfile.ZipFile(out) as z:
        z.extractall(root)
    (root / notes_md.MANIFEST).unlink()
    into = _into(client, {"path": str(root)}, home)["into"]
    assert into["same"] == 1 and into["changed"] == into["edited"] == 0, into
    first = _run(client, {"path": str(root)}, {"crystal": home})
    _nothing(first["report"])

    def check():
        body = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
        assert body["body"] == {"ru": own}
    return home, {"path": str(root)}, check


def _published_away(tmp_path, client, kb):
    from amemo import crystals

    vault = Path(shutil.copytree(VAULT, tmp_path / "Хранилище"))
    crystal = _run(client, {"path": str(vault)}, {"name": "Сад"})["crystal"]["id"]
    rid, _ = _record(kb, crystal, "Справочник.md")
    left = _atoms(kb, crystal) - 1
    team = crystals.create(kb, "Облачный", agent=PERSON)["id"]
    crystals.move(kb, team, [f"atm:{rid}"], agent=PERSON)           # публикация: перенос в облачный кристалл
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, crystal_name, role) "
               "VALUES (%s, 'team', 'https://team.example.org', 't', %s, 'Облачный', 'member')", (uuid7(), team))
    into = _into(client, {"path": str(vault)}, crystal)["into"]
    assert into["away_list"] == [{"path": "Справочник.md", "crystal": "Облачный", "code": "away"}], into
    second = _run(client, {"path": str(vault)}, {"crystal": crystal})
    _nothing(second["report"])
    assert second["report"]["skipped"][0]["code"] == "away"
    # the file is moved in Obsidian afterwards: still the published record, not a new one
    (vault / "Архив").mkdir()
    (vault / "Справочник.md").rename(vault / "Архив" / "Справочник.md")
    third = _run(client, {"path": str(vault)}, {"crystal": crystal})
    _nothing(third["report"])
    return crystal, {"path": str(vault)}, lambda: _atoms(kb, crystal) == left


def _renamed_tag(tmp_path, client, kb):
    from amemo import tags

    vault = Path(shutil.copytree(VAULT, tmp_path / "Хранилище"))
    crystal = _run(client, {"path": str(vault)}, {"name": "Сад"})["crystal"]["id"]
    tags.rename(kb, "расчёт", "вычисление", agent=PERSON)
    snow = vault / "Проекты" / "Кампус" / "Снег.md"
    snow.write_text(snow.read_text(encoding="utf-8") + "\nДобавлено в Obsidian.\n", encoding="utf-8")
    into = _into(client, {"path": str(vault)}, crystal)["into"]
    assert into["edited"] == 0 and "Проекты/Кампус/Снег.md" in into["changed_list"], into
    second = _run(client, {"path": str(vault)}, {"crystal": crystal})
    assert second["report"]["counts"]["revised"] == 1
    body = _record(kb, crystal, "Проекты/Кампус/Снег.md")[1]
    assert "вычисление" in body["tags"] and "расчёт" not in body["tags"], body
    return crystal, {"path": str(vault)}, None


def _a18_edited_twice(tmp_path, client, kb):
    """Записи 0.1.0a18 (без import_vault): правка, перенос, ещё правка, перенос — ни одной новой записи."""
    from amemo.migrate import writer

    vault = Path(shutil.copytree(VAULT, tmp_path / "Сад"))
    with pytest.MonkeyPatch.context() as old:
        made = writer.payload
        old.setattr(writer, "payload", lambda note, kind, attachments=None, vault=None: made(note, kind, attachments))
        crystal = _run(client, {"path": str(vault)}, {"name": "Сад"})["crystal"]["id"]
    before = _atoms(kb, crystal)
    idea = vault / "Входящие" / "Идея.md"
    for text in ("Первая правка.", "Вторая правка."):
        idea.write_text(f"# Идея\n\n{text}\n", encoding="utf-8")
        run = _run(client, {"path": str(vault)}, {"crystal": crystal})
        assert (run["report"]["counts"]["atoms"], run["report"]["counts"]["revised"]) == (0, 1), run["report"]
    assert _atoms(kb, crystal) == before
    assert "import_vault" not in _record(kb, crystal, "Входящие/Идея.md")[1]["provenance"]
    return crystal, {"path": str(vault)}, lambda: _atoms(kb, crystal) == before


def _moved_after_an_amemo_edit(tmp_path, client, kb):
    """Заметку правили в amemo, потом перенесли файл в Obsidian: правка остаётся, меняются путь и папка."""
    from amemo import records

    vault = Path(shutil.copytree(VAULT, tmp_path / "Хранилище"))
    crystal = _run(client, {"path": str(vault)}, {"name": "Сад"})["crystal"]["id"]
    rid, body = _record(kb, crystal, "Справочник.md")
    records.commit(kb, [records.Item("atom", {**body, "body": {"ru": "Большая правка в amemo."}}, rid)],
                   agent=PERSON, reason="правка в amemo")
    (vault / "Архив").mkdir()
    (vault / "Справочник.md").rename(vault / "Архив" / "Справочник.md")
    into = _into(client, {"path": str(vault)}, crystal)["into"]
    assert into["changed_list"] == ["Архив/Справочник.md"] and into["changed"] == 1, into
    run = _run(client, {"path": str(vault)}, {"crystal": crystal})
    assert (run["report"]["counts"]["atoms"], run["report"]["counts"]["revised"]) == (0, 1), run["report"]
    now, folder = kb.execute("SELECT r.payload, a.folder FROM atom a JOIN atom_current r ON r.atom_id = a.id "
                             "WHERE a.id = %s", (rid,)).fetchone()
    assert now["body"] == {"ru": "Большая правка в amemo."} and now["tags"] == body["tags"], now
    assert now["provenance"]["import_path"] == "Архив/Справочник.md" and folder == "Архив"
    return crystal, {"path": str(vault)}, None


def _empty_notes_prove_nothing(tmp_path, client, kb):
    """Пустые заметки есть в обоих хранилищах: это не делает их одним хранилищем, README не заменяется."""
    notes = {f"Заметка {i}.md": f"# Заметка {i}\n\nТекст {i}.\n" for i in range(50)}
    notes |= {"README.md": "# README\n\nЛичное.\n", "index.md": "# index\n\nОглавление.\n", "Без названия.md": ""}
    large = _vault(tmp_path / "Личное", notes)
    crystal = _run(client, {"path": str(large)}, {"name": "Личное"})["crystal"]["id"]
    readme = _record(kb, crystal, "README.md")
    small = _vault(tmp_path / "Рецепты", {"README.md": "# README\n\nРецепты.\n", "Борщ.md": "# Борщ\n\nСвёкла.\n",
                                          "Без названия.md": "", **{f"Черновики/Без названия {i}.md": ""
                                                                    for i in range(6)}})
    into = _into(client, {"path": str(small)}, crystal)["into"]
    assert into["other_list"] == ["README.md"] and into["changed"] == 0 and not into["known"], into
    _run(client, {"path": str(small)}, {"crystal": crystal})

    def check():
        assert kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (readme[0],)).fetchone()[0] \
            == readme[1]
    return crystal, {"path": str(small)}, check


def _daily_notes_of_two_vaults(tmp_path, client, kb):
    """Два хранилища с дневными заметками тех же дат: рабочее растёт, личные заметки не меняются."""
    days = [f"Дневник/2026-01-{d:02}.md" for d in range(1, 31)]
    personal = _vault(tmp_path / "Личное", {**{f"Личная {i}.md": f"# Личная {i}\n\nЛичное {i}.\n" for i in range(40)},
                                           **{d: f"# {d}\n\nЛичный день {d}.\n" for d in days}})
    crystal = _run(client, {"path": str(personal)}, {"name": "Дневники"})["crystal"]["id"]

    def bodies():
        return [p for (p,) in kb.execute("SELECT r.payload FROM atom a JOIN atom_current r ON r.atom_id = a.id "
                                         "WHERE a.crystal = %s", (crystal,)).fetchall()]
    before = {p["provenance"]["import_path"]: p for p in bodies()}
    work = _vault(tmp_path / "Работа", {**{f"Рабочая {i}.md": f"# Рабочая {i}\n\nРабота {i}.\n" for i in range(30)},
                                       **{d: f"# {d}\n\nРабочий день {d}.\n" for d in days[:20]}})
    _run(client, {"path": str(work)}, {"crystal": crystal})
    for d in days[20:]:
        (work / d).write_text(f"# {d}\n\nРабочий день {d}.\n", encoding="utf-8")
    (work / days[3]).write_text(f"# {days[3]}\n\nРабочий день, дополнено.\n", encoding="utf-8")
    run = _run(client, {"path": str(work)}, {"crystal": crystal})
    assert (run["report"]["counts"]["atoms"], run["report"]["counts"]["revised"]) == (10, 1), run["report"]

    def check():
        for p in bodies():
            if p["provenance"].get("import_vault") == "Личное":
                assert p == before[p["provenance"]["import_path"]]
    return crystal, {"path": str(work)}, check


def _export(client, kb, tmp_path, tag: str, into: Path) -> list[Path]:
    """Выгрузка заметок с тегом tag (как кнопка «Выгрузить»), распакованная в папку into: файлы заметок."""
    import zipfile

    from amemo import bundle, notes_md

    out = tmp_path / f"{tag}.zip"
    notes_md.export(kb, store=client.app.state.store, out=out, selection=bundle.Selection(tags=(tag,)), agent=PERSON)
    with zipfile.ZipFile(out) as z:
        names = [n for n in z.namelist() if n.endswith(".md")]
        for n in names:
            (into / n).parent.mkdir(parents=True, exist_ok=True)
            (into / n).write_bytes(z.read(n))
    return [into / n for n in names]


def _edit_then_move_twice(tmp_path, client, kb):
    """Правка в amemo, перенос файла, ещё перенос, потом правка файла: текст из amemo остаётся без галочки."""
    from amemo import records

    vault = Path(shutil.copytree(VAULT, tmp_path / "Хранилище"))
    crystal = _run(client, {"path": str(vault)}, {"name": "Сад"})["crystal"]["id"]
    rid, body = _record(kb, crystal, "Справочник.md")
    records.commit(kb, [records.Item("atom", {**body, "body": {"ru": "Правка в amemo."}}, rid)], agent=PERSON,
                   reason="правка в amemo")
    (vault / "Архив").mkdir()
    (vault / "Справочник.md").rename(vault / "Архив" / "Справочник.md")
    _run(client, {"path": str(vault)}, {"crystal": crystal})
    (vault / "Архив").rename(vault / "Старое")
    _run(client, {"path": str(vault)}, {"crystal": crystal})
    file = vault / "Старое" / "Справочник.md"
    file.write_text(file.read_text(encoding="utf-8") + "\nДописано в Obsidian.\n", encoding="utf-8")
    run = _run(client, {"path": str(vault)}, {"crystal": crystal})
    assert run["report"]["kept"] == ["Старое/Справочник.md"], run["report"]

    def check():
        now = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
        assert now["body"] == {"ru": "Правка в amemo."} and now["tags"] == body["tags"], now
    return crystal, {"path": str(vault)}, check


def _export_unpacked_in_the_vault(tmp_path, client, kb):
    """Выгрузку распаковали в папку того же хранилища, потом правят оригинал: текст не скачет между пулами."""
    vault = _vault(tmp_path / "Сад", {"Мысль.md": "---\ntags: [сад]\n---\n# Мысль\n\nТекст 1.\n",
                                      "Другая.md": "# Другая\n\nЕщё одна.\n"})
    crystal = _run(client, {"path": str(vault)}, {"name": "Сад"})["crystal"]["id"]
    rid, _ = _record(kb, crystal, "Мысль.md")
    (vault / "Выгрузка").mkdir()
    _export(client, kb, tmp_path, "сад", vault / "Выгрузка")
    _run(client, {"path": str(vault)}, {"crystal": crystal})
    (vault / "Мысль.md").write_text("---\ntags: [сад]\n---\n# Мысль\n\nТекст 2.\n", encoding="utf-8")
    run = _run(client, {"path": str(vault)}, {"crystal": crystal})
    assert run["report"]["counts"]["revised"] == 1, run["report"]

    def check():
        now = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
        assert now["body"] == {"ru": "Текст 2."}, now
    return crystal, {"path": str(vault)}, check


def _exported_note_renamed_and_a_new_one_under_its_name(tmp_path, client, kb):
    """Выгруженную «Задачи.md» переименовали, под старым именем начали новую: старая запись не меняется."""
    rid = _made_in_amemo(kb, "Задачи", "Старые задачи.", tags=["дела"])
    home = _home(kb, rid)
    vault = tmp_path / "Выгрузка"
    vault.mkdir()
    [file] = _export(client, kb, tmp_path, "дела", vault)
    _run(client, {"path": str(vault)}, {"crystal": home})
    file.rename(file.with_name("Задачи 2025.md"))
    file.write_text("# Задачи\n\nНовые задачи.\n", encoding="utf-8")
    run = _run(client, {"path": str(vault)}, {"crystal": home})
    assert (run["report"]["counts"]["atoms"], run["report"]["counts"]["revised"]) == (1, 0), run["report"]

    def check():
        now = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
        assert now["body"] == {"ru": "Старые задачи."}, now
    return home, {"path": str(vault)}, check


def _copy_keeps_its_record_after_the_original_is_deleted(tmp_path, client, kb):
    """Копия выгруженной заметки получила свою запись; оригинал удалили: запись оригинала не берёт текст копии."""
    rid = _made_in_amemo(kb, "Записка", "Текст записки.")
    home = _home(kb, rid)
    folder = _vault(tmp_path / "выгрузка", {
        "Записка.md": f"---\namemo_id: atm:{rid}\n---\n# Записка\n\nТекст записки.\n",
        "Записка 1.md": f"---\namemo_id: atm:{rid}\n---\n# Записка\n\nСовсем другая мысль.\n"})
    first = _run(client, {"path": str(folder)}, {"crystal": home})
    assert first["report"]["counts"]["atoms"] == 1
    (folder / "Записка.md").unlink()
    run = _run(client, {"path": str(folder)}, {"crystal": home})
    assert (run["report"]["counts"]["revised"], run["report"]["counts"]["atoms"]) == (0, 0), run["report"]

    def check():
        now = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
        assert now["body"] == {"ru": "Текст записки."}, now
    return home, {"path": str(folder)}, check


def _payload(kb, rid) -> dict:
    return kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]


def _changed_in_amemo(change: str, then: str):
    """В amemo меняют не текст (картинка, имя от объединения) или правят текст, а потом отклоняют предложение; затем
    файл правят (edit) или переносят и правят (move): изменение в amemo остаётся без галочки."""
    def case(tmp_path, client, kb):
        from amemo import authorship, merges, records

        vault = Path(shutil.copytree(VAULT, tmp_path / "Хранилище"))
        crystal = _run(client, {"path": str(vault)}, {"name": "Сад"})["crystal"]["id"]
        rid, body = _record(kb, crystal, "Справочник.md")
        if change == "picture":
            [picture] = [p["attachments"][0] for (p,) in kb.execute(
                "SELECT r.payload FROM atom a JOIN atom_current r ON r.atom_id = a.id WHERE a.crystal = %s",
                (crystal,)) if p.get("attachments")][:1]
            records.commit(kb, [records.Item("atom", {**body, "attachments": [picture]}, rid)], agent=PERSON,
                           reason="картинка")
        elif change == "alias":
            twin = _made_in_amemo(kb, "Глоссарий проекта", "Термины.")
            kb.execute("UPDATE atom SET crystal = %s WHERE id = %s", (crystal, twin))
            merges.merge(kb, rid, twin, agent=PERSON)
        else:
            records.commit(kb, [records.Item("atom", {**body, "body": {"ru": "Правка человека."}}, rid)],
                           agent=PERSON, reason="правка в amemo")
            pending = records.commit(kb, [records.Item("atom", {**body, "body": {"ru": "Предложение."}}, rid,
                                                       review_state="pending", checkpoint=True)],
                                     agent=authorship.KEEPER_AGENT).revisions[0]
            records.decide(kb, "atom", pending.revision_id, False, agent=PERSON)
        kept = {k: v for k, v in _payload(kb, rid).items() if k != "provenance"}
        file = vault / "Справочник.md"
        if then == "move":
            (vault / "Архив").mkdir()
            file = file.rename(vault / "Архив" / "Справочник.md")
            moved = _run(client, {"path": str(vault)}, {"crystal": crystal})
            assert moved["report"]["counts"]["atoms"] == 0, moved["report"]
        file.write_text(file.read_text(encoding="utf-8") + "\nДописано в Obsidian.\n", encoding="utf-8")
        run = _run(client, {"path": str(vault)}, {"crystal": crystal})
        assert run["report"]["kept"] == [str(file.relative_to(vault))], run["report"]

        def check():
            assert {k: v for k, v in _payload(kb, rid).items() if k != "provenance"} == kept
        return crystal, {"path": str(vault)}, check
    case.__name__ = f"_{change}_in_amemo_then_{then}"
    return case


def _another_readme(away: str):
    """«Проект А/README.md» удалён, его запись слита (merged), опубликована (published) или правлена в amemo
    (edited); новый «Проект В/README.md» с другим текстом — новая запись, старая не меняется."""
    def case(tmp_path, client, kb):
        from amemo import crystals, merges, records

        vault = _vault(tmp_path / "Проекты", {"Проект А/README.md": "# README\n\nПроект А: стены.\nСроки: март.\n",
                                              "Проект А/План.md": "# План\n\nСтены и окна.\n",
                                              "Общее.md": "# Общее\n\nОбо всём.\n"})
        crystal = _run(client, {"path": str(vault)}, {"name": "Проекты"})["crystal"]["id"]
        rid, body = _record(kb, crystal, "Проект А/README.md")
        if away == "merged":
            merges.merge(kb, _record(kb, crystal, "Общее.md")[0], rid, agent=PERSON)
        elif away == "published":
            team = crystals.create(kb, "Облачный", agent=PERSON)["id"]
            crystals.move(kb, team, [f"atm:{rid}"], agent=PERSON)
            kb.execute("INSERT INTO remote (id, name, url, token, crystal, crystal_name, role) "
                       "VALUES (%s, 'team', 'https://team.example.org', 't', %s, 'Облачный', 'member')", (uuid7(), team))
        else:
            records.commit(kb, [records.Item("atom", {**body, "body": {"ru": "Проект А, правка."}}, rid)],
                           agent=PERSON, reason="правка в amemo")
        before = _payload(kb, rid)
        (vault / "Проект А" / "README.md").unlink()
        _vault(vault, {"Проект В/README.md": "# README\n\nСовсем новые В.\n"})
        run = _run(client, {"path": str(vault)}, {"crystal": crystal})
        assert run["report"]["counts"]["atoms"] == 1, run["report"]
        assert _record(kb, crystal, "Проект В/README.md") is not None

        def check():
            assert _payload(kb, rid) == before
        return crystal, {"path": str(vault)}, check
    case.__name__ = f"_readme_of_another_project_{away}"
    return case


def _daily_notes_with_one_shared_template(tmp_path, client, kb):
    """Личное и рабочее хранилища с дневными заметками тех же дат и одним общим шаблоном: рабочее — другое."""
    days = [f"Дневник/2026-02-{d:02}.md" for d in range(1, 13)]
    template = {"Шаблоны/Дневная.md": "# {{date}}\n\n## Дела\n"}
    personal = _vault(tmp_path / "Личное", {**template, **{d: f"# {d}\n\nЛичный {d}.\n" for d in days}})
    crystal = _run(client, {"path": str(personal)}, {"name": "Дневники"})["crystal"]["id"]
    before = {p["provenance"]["import_path"]: p for (p,) in kb.execute(
        "SELECT r.payload FROM atom a JOIN atom_current r ON r.atom_id = a.id WHERE a.crystal = %s", (crystal,))}
    work = _vault(tmp_path / "Работа", {**template, **{d: f"# {d}\n\nРабочий {d}.\n" for d in days},
                                       **{f"Рабочая {i}.md": f"# Рабочая {i}\n\nРабота {i}.\n" for i in range(8)}})
    into = _into(client, {"path": str(work)}, crystal)["into"]
    assert (into["known"], into["changed"], into["other"], into["new"]) == (False, 0, 12, 8), into
    run = _run(client, {"path": str(work)}, {"crystal": crystal})
    assert (run["report"]["counts"]["atoms"], run["report"]["counts"]["revised"]) == (20, 0), run["report"]

    def check():
        for (p,) in kb.execute("SELECT r.payload FROM atom a JOIN atom_current r ON r.atom_id = a.id "
                               "WHERE a.crystal = %s AND r.payload->'provenance'->>'import_vault' = 'Личное'",
                               (crystal,)):
            assert p == before[p["provenance"]["import_path"]]
    return crystal, {"path": str(work)}, check


def _folder_renamed_onto_the_other_vault(tmp_path, client, kb):
    """Папку «Daily» личного хранилища переименовали в «Дневник», а такая же есть у рабочего: те же записи."""
    from amemo import records

    dates = [f"2026-03-{d:02}.md" for d in range(1, 11)]
    personal = _vault(tmp_path / "Личное", {f"Daily/{d}": f"# {d}\n\nЛичный {d}.\n" for d in dates})
    crystal = _run(client, {"path": str(personal)}, {"name": "Дневники"})["crystal"]["id"]
    work = _vault(tmp_path / "Работа", {f"Дневник/{d}": f"# {d}\n\nРабочий {d}.\n" for d in dates})
    _run(client, {"path": str(work)}, {"crystal": crystal})
    rid, body = _record(kb, crystal, f"Daily/{dates[0]}")
    records.commit(kb, [records.Item("atom", {**body, "body": {"ru": "Дополнено в amemo."}}, rid)], agent=PERSON,
                   reason="правка в amemo")
    before = _atoms(kb, crystal)
    (personal / "Daily").rename(personal / "Дневник")
    into = _into(client, {"path": str(personal)}, crystal)["into"]
    assert (into["other"], into["new"], into["missing"]) == (0, 0, 0), into
    run = _run(client, {"path": str(personal)}, {"crystal": crystal})
    assert (run["report"]["counts"]["atoms"], run["report"]["counts"]["revised"]) == (0, 10), run["report"]
    assert _atoms(kb, crystal) == before
    now = _payload(kb, rid)
    assert now["body"] == {"ru": "Дополнено в amemo."} and now["provenance"]["import_path"] == f"Дневник/{dates[0]}"
    return crystal, {"path": str(personal)}, None


@pytest.mark.parametrize("case", [_plain, _decomposed, _renamed, _same_name, _small_next_to_large, _moved_to_folders,
                                  _notion_zip_then_folder, _notion_renamed_parent, _evernote,
                                  _exported_with_own_sources, _published_away, _renamed_tag, _a18_edited_twice,
                                  _moved_after_an_amemo_edit, _empty_notes_prove_nothing, _daily_notes_of_two_vaults,
                                  _edit_then_move_twice, _export_unpacked_in_the_vault,
                                  _exported_note_renamed_and_a_new_one_under_its_name,
                                  _copy_keeps_its_record_after_the_original_is_deleted,
                                  *[_changed_in_amemo(c, t) for c in ("picture", "alias", "declined")
                                    for t in ("edit", "move")],
                                  *[_another_readme(a) for a in ("merged", "published", "edited")],
                                  _daily_notes_with_one_shared_template, _folder_renamed_onto_the_other_vault],
                         ids=lambda f: f.__name__.strip("_"))
def test_a_source_pulled_again_writes_nothing(start, kb, tmp_path, case):
    client = start(person=True)
    crystal, body, check = case(tmp_path, client, kb)
    before = _atoms(kb, crystal)
    again = _run(client, body, {"crystal": crystal})
    _nothing(again["report"])
    assert _atoms(kb, crystal) == before
    if check is not None:
        assert check() is not False


@pytest.mark.parametrize("history", ["stopped", "a19", "failed"])
def test_a_continued_first_run_keeps_its_choice(start, kb, vault, monkeypatch, history):
    """again_of: продолжение первого переноса — «создан», галочки переходят."""
    from amemo.migrate import writer

    client = start(person=True)
    monkeypatch.setattr(writer, "BATCH", 2)
    real = writer.write
    stops = iter(("notes", "files", None))

    def stopped(*a, progress, **kw):
        phase = next(stops)

        def watch(state):
            progress(state)
            if state["phase"] == phase:
                raise writer.Interrupted("stopped for the test")
        return real(*a, progress=watch, **kw)
    monkeypatch.setattr(writer, "write", stopped)
    first = wait(client, client.post(f"{V1}/migrations", json={"path": str(vault), "name": "Сад",
                                                               "overwrite": True}).json()["id"])
    assert first["state"] == "interrupted" and first["existing"] is False and first["overwrite"] is True
    assert first["progress"]["brought"] == 2
    runs = client.app.state.migrations
    meta = runs._read(first["id"])
    if history == "a19":
        del meta["progress"]["brought"]
    elif history == "failed":  # две записи в кристалле, а до отчёта о пачке не дошло
        meta["state"] = "failed"
        meta["progress"]["brought"] = 0
    runs._save(first["id"], meta)
    target = {"path": str(vault), "crystal": first["crystal"]["id"]}
    second = client.post(f"{V1}/migrations", json={**target, "again_of": first["id"]})
    resumed = contract.check(second, "/migrations", "post")
    stopped_again = wait(client, resumed["id"])
    assert stopped_again["state"] == "interrupted"
    for run in (resumed, stopped_again):
        if history == "stopped":
            assert run["progress"]["brought"] == 2
        else:
            assert "brought" not in run["progress"]
    continued = client.post(f"{V1}/migrations", json={**target, "again_of": stopped_again["id"]})
    again = wait(client, continued.json()["id"])
    assert again["state"] == "done" and again["existing"] is False and again["overwrite"] is True, again
    assert again["progress"]["brought"] == 7 and again["report"]["counts"]["same"] == 2
    problem(client.post(f"{V1}/migrations", json={"path": str(vault), "crystal": first["crystal"]["id"],
                                                  "again_of": "0193b7c2-5e1a-7d40-9f2e-000000000099"}), 404,
            "not_found", "/migrations", "post")


def test_notes_of_a_cloud_crystal_are_skipped_with_a_reason(start, kb, tmp_path):
    """Заметка с amemo_id записи облачного кристалла (подключённого и отключённого) пропускается, перенос идёт."""
    from amemo import crystals, records

    client = start(person=True)
    made = records.commit(kb, [records.Item("atom", {"kind": "note", "label": {"ru": "Общая"},
                                                     "summary_plain": {"ru": "Общая"}, "body": {"ru": "Было."},
                                                     "basis": "author"})], agent=PERSON, reason="правка")
    rid = made.revisions[0].record_id
    team = crystals.create(kb, "Команда", agent=PERSON)["id"]
    crystals.move(kb, team, [f"atm:{rid}"], agent=PERSON)
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, crystal_name, role) "
               "VALUES (%s, 'team', 'https://team.example.org', 't', %s, 'Команда', 'member')", (uuid7(), team))
    folder = _vault(tmp_path / "выгрузка", {"Общая.md": f"---\namemo_id: atm:{rid}\n---\n# Общая\n\nСтало.\n",
                                            "Своя.md": "# Своя\n\nСвоя заметка.\n"})
    preview = contract.check(client.post(f"{V1}/migrations/inspect", json={"path": str(folder)}),
                             "/migrations/inspect", "post")
    assert [c["path"] for c in preview["cloud_list"]] == ["Общая.md"] and preview["counts"]["atoms"] == 1
    run = _run(client, {"path": str(folder)}, {"name": "Своё"})
    assert run["report"]["skipped"][0]["path"] == "Общая.md" and run["report"]["counts"]["atoms"] == 1
    kb.execute("UPDATE remote SET sync_state = 'detached'")
    again = _run(client, {"path": str(folder)}, {"crystal": run["crystal"]["id"]})
    assert "connect it again" in again["report"]["skipped"][0]["reason"]


def test_a_record_found_by_amemo_id_keeps_its_sources_and_counts_by_its_crystal(start, kb, tmp_path):
    """Правка записи, найденной по amemo_id, начинается с текущего тела (источники, значения остаются); запись
    другого кристалла считается в elsewhere — и с новым кристаллом, и в существующий."""
    from amemo import records

    client = start(person=True)
    body = {"kind": "note", "label": {"ru": "С источником"}, "summary_plain": {"ru": "Кратко"},
            "body": {"ru": "Старый текст."}, "basis": "author", "aliases": ["Другое имя"]}
    made = records.commit(kb, [records.Item("atom", body)], agent=PERSON, reason=writer_reason())
    rid = made.revisions[0].record_id
    folder = _vault(tmp_path / "выгрузка", {"Запись.md": f"---\namemo_id: atm:{rid}\n---\n# С источником\n\n"
                                                         "Новый текст.\n"})
    preview = contract.check(client.post(f"{V1}/migrations/inspect", json={"path": str(folder)}),
                             "/migrations/inspect", "post")
    assert preview["elsewhere_list"] == ["Запись.md"] and preview["counts"]["atoms"] == 0, preview
    run = _run(client, {"path": str(folder)}, {"name": "Новый"})
    assert run["report"]["counts"]["elsewhere"] == 1 and run["report"]["elsewhere"] == ["Запись.md"]
    now = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
    assert now["body"] == {"ru": "Новый текст."} and now["aliases"] == ["Другое имя"] and now["summary_plain"] == \
        {"ru": "Кратко"}


def writer_reason() -> str:
    from amemo.migrate import writer

    return writer.REASON


def test_a_new_crystal_with_exported_notes_says_they_stay(start, kb, tmp_path):
    """Заметки, выгруженные из amemo, чьи записи сделаны в amemo: новый кристалл их не обещает, отчёт говорит, что
    они остались."""
    from amemo import records

    client = start(person=True)
    made = records.commit(kb, [records.Item("atom", {"kind": "note", "label": {"ru": "Своя"},
                                                     "summary_plain": {"ru": "Своя"}, "body": {"ru": "Текст."},
                                                     "basis": "author"})], agent=PERSON, reason="правка")
    rid = made.revisions[0].record_id
    folder = _vault(tmp_path / "выгрузка", {"Своя.md": f"---\namemo_id: atm:{rid}\n---\n# Своя\n\nДругой текст.\n",
                                            "Новая.md": "# Новая\n\nНовая заметка.\n"})
    preview = client.post(f"{V1}/migrations/inspect", json={"path": str(folder)}).json()
    assert preview["edited_list"] == ["Своя.md"] and preview["counts"]["atoms"] == 1, preview
    run = _run(client, {"path": str(folder)}, {"name": "Новый"})
    assert run["report"]["kept"] == ["Своя.md"] and run["report"]["counts"]["atoms"] == 1


def _made_in_amemo(kb, title: str, text: str, reason: str = "правка", **more) -> uuid.UUID:
    from amemo import records

    made = records.commit(kb, [records.Item("atom", {"kind": "note", "label": {"ru": title}, "summary_plain": {"ru": title},
                                                     "body": {"ru": text}, "basis": "author", **more})],
                          agent=PERSON, reason=reason)
    return made.revisions[0].record_id


def _home(kb, rid) -> str:
    return str(kb.execute("SELECT crystal FROM atom WHERE id = %s", (rid,)).fetchone()[0])


def test_of_two_notes_with_one_amemo_id_the_untouched_original_keeps_it(start, kb, tmp_path):
    """Правило 9: копия выгруженной заметки («Записка 1.md» идёт по имени раньше) не забирает запись."""
    client = start(person=True)
    rid = _made_in_amemo(kb, "Записка", "Текст записки.")
    folder = _vault(tmp_path / "выгрузка", {
        "Записка.md": f"---\namemo_id: atm:{rid}\n---\n# Записка\n\nТекст записки.\n",
        "Записка 1.md": f"---\namemo_id: atm:{rid}\n---\n# Записка\n\nСовсем другая мысль.\n"})
    preview = client.post(f"{V1}/migrations/inspect", json={"path": str(folder), "crystal": _home(kb, rid)}).json()
    into = preview["into"]
    assert (into["same"], into["new"], into["edited"]) == (1, 1, 0), into
    assert any("Записка 1.md" in w for w in preview["warnings"]), preview["warnings"]
    run = _run(client, {"path": str(folder)}, {"crystal": _home(kb, rid)})
    assert run["report"]["counts"]["atoms"] == 1
    assert kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]["body"] == \
        {"ru": "Текст записки."}


def test_pictures_of_a_note_with_amemo_id_are_attached_to_its_record(start, kb, tmp_path):
    """Правило 12: картинка заметки, выгруженной из amemo, — у её записи."""
    client = start(person=True)
    rid = _made_in_amemo(kb, "Схема", "Было.", reason=writer_reason(), aliases=["Чертёж"])
    folder = _vault(tmp_path / "выгрузка", {"Схема.md": f"---\namemo_id: atm:{rid}\n---\n# Схема\n\nСтало.\n\n"
                                                        "![[схема.png]]\n"})
    (folder / "схема.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 64)
    run = _run(client, {"path": str(folder)}, {"crystal": _home(kb, rid)})
    assert run["report"]["counts"]["revised"] == 1, run["report"]
    now = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
    assert [a["name"] for a in now.get("attachments") or []] == ["схема.png"] and now["aliases"] == ["Чертёж"], now


def test_an_edit_below_a_persons_own_sources_section_is_brought_in(start, kb, tmp_path):
    """Правило 11 и круг 6: выгрузка всегда ставит метку, так что правка под своим «## Источники» доходит до записи,
    а текст, дописанный под меткой, не теряется молча."""
    import zipfile

    from amemo import bundle, notes_md

    client = start(person=True)
    own = "Вывод.\n\n## Источники\n\n- Иванов, 2019\n\n## Дальше\n\nМысль."
    rid = _made_in_amemo(kb, "Книга", own, reason=writer_reason(), tags=["чтение"])
    out = tmp_path / "notes.zip"
    notes_md.export(kb, store=client.app.state.store, out=out, selection=bundle.Selection(tags=("чтение",)),
                    agent=PERSON)
    root = tmp_path / "выгрузка"
    with zipfile.ZipFile(out) as z:
        z.extractall(root)
    (root / notes_md.MANIFEST).unlink()
    [file] = list(root.rglob("*.md"))
    text = file.read_text(encoding="utf-8")
    assert "<!-- amemo: generated below: 0 -->" in text
    file.write_text(text.replace("- Иванов, 2019", "- Иванов, 2019\n- Петров, 2021") + "\nДописано под меткой.\n",
                    encoding="utf-8")
    preview = client.post(f"{V1}/migrations/inspect", json={"path": str(root), "crystal": _home(kb, rid)}).json()
    assert preview["into"]["changed"] == 1, preview["into"]
    assert any(notes_md.BELOW in w for w in preview["warnings"]), preview["warnings"]
    run = _run(client, {"path": str(root)}, {"crystal": _home(kb, rid)})
    assert any(notes_md.BELOW in w for w in run["report"]["warnings"])
    body = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]["body"]["ru"]
    assert "Петров, 2021" in body and "Мысль." in body and "Дописано" not in body, body


def test_an_old_export_that_becomes_a_new_record_keeps_its_own_section(start, kb, tmp_path):
    """Круг 6: старая выгрузка без метки в базе, где записи нет, — новая запись со всем текстом, свой раздел тоже."""
    client = start(person=True)
    folder = _vault(tmp_path / "выгрузка", {"Книга.md": "---\namemo_id: atm:0193b7c2-5e1a-7d40-9f2e-0000000000aa\n---\n"
                                                        "# Книга\n\nВывод новый.\n\n## Источники\n\n- Иванов\n\n"
                                                        "## Дальше\n\nМысль.\n"})
    run = _run(client, {"path": str(folder)}, {"name": "Книги"})
    rid, body = _record(kb, run["crystal"]["id"], "Книга.md")
    assert body["body"]["ru"].startswith("Вывод новый.") and "Иванов" in body["body"]["ru"] \
        and body["body"]["ru"].endswith("Мысль."), body


def test_a_run_that_ends_while_it_is_read_is_never_interrupted(tmp_path):
    """The thread saves done and leaves between reading meta.json and asking whether it lives: the run is running
    (the next read says done), not interrupted. Under load this window let a finished pull look interrupted."""
    from amemo.migrate.runs import Runs

    runs = Runs(tmp_path, connect=None, store=None, docs=None)
    run_id = str(uuid.uuid4())
    runs._folder(run_id).mkdir(parents=True)
    meta = {"id": run_id, "owner": "o", "state": "running", "crystal": {"id": "c", "name": "c"},
            "started_at": 0.0}
    runs._save(run_id, meta)
    assert not runs.busy()
    runs.threads[run_id] = object()
    assert runs.busy()                                       # the autobackup waits for it
    read = runs._read

    def read_then_finish(rid):
        seen = read(rid)
        runs._save(rid, {**meta, "state": "done", "finished_at": 1.0})
        runs.threads.pop(rid)
        return seen

    runs._read = read_then_finish
    assert runs.get(run_id, owner="o")["state"] == "running" and not runs.busy()
    runs._read = read
    assert runs.get(run_id, owner="o")["state"] == "done"
