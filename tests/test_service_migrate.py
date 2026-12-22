"""Перенос из Obsidian в HTTP v1 и CLI (спецификация 2026-12-13-amemo-migration-obsidian-design): ответы по контракту,
фоновый перенос с ходом и итогом, повторный запуск в тот же кристалл, папка по пути — только владельцу локальной
службы, архив .zip — через загрузку; amemo migrate obsidian. starlette.testclient на настоящей базе (PostgreSQL 18)."""
import shutil
import time
from pathlib import Path

import pytest

import contract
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
    problem(client.post(f"{V1}/migrations/inspect", json={"path": str(vault / "нет")}), 404, "not_found",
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


def test_another_vault_with_the_same_paths_comes_in_as_new_records(start, kb, vault, tmp_path):
    """Аудит C7: заметка другого хранилища по одному пути не заменяет чужую запись — новая запись рядом."""
    client = start(person=True)
    crystal = _migrated(client, vault)
    other = Path(shutil.copytree(VAULT, tmp_path / "Работа"))
    (other / "Справочник.md").write_text("# Справочник\n\nРабочий справочник.\n", encoding="utf-8")
    into = contract.check(client.post(f"{V1}/migrations/inspect", json={"path": str(other), "crystal": crystal}),
                          "/migrations/inspect", "post")["into"]
    assert into["changed"] == 0 and into["new"] == 7 and into["foreign"] is True and into["missing"] == 0, into
    before = kb.execute("SELECT count(*) FROM atom WHERE crystal = %s", (crystal,)).fetchone()[0]
    wait(client, client.post(f"{V1}/migrations", json={"path": str(other), "crystal": crystal}).json()["id"])
    assert kb.execute("SELECT count(*) FROM atom WHERE crystal = %s", (crystal,)).fetchone()[0] == before + 7
    first = kb.execute("SELECT r.payload FROM atom a JOIN atom_current r ON r.atom_id = a.id WHERE a.crystal = %s "
                       "AND r.payload->'provenance'->>'import_vault' = 'Хранилище' "
                       "AND r.payload->'provenance'->>'import_path' = 'Справочник.md'", (crystal,)).fetchone()[0]
    assert "Рабочий справочник" not in str(first)


def test_records_moved_before_the_source_was_recorded_need_the_box(start, kb, vault, monkeypatch):
    """Аудит C7: у записей, перенесённых раньше, источник неизвестен — изменённая заметка не заменяет их без явного
    согласия."""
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
    assert (into["unknown"], into["unknown_list"], into["changed"]) == (1, ["Входящие/Идея.md"], 0), into


def test_links_left_to_write_make_a_migration_again_worth_running(start, kb, vault):
    """Аудит C16: заметки уже записаны, связей нет (запуск остановлен на связях) — просмотр их считает."""
    client = start(person=True)
    crystal = _migrated(client, vault)
    made = kb.execute("SELECT count(*) FROM link WHERE rel = 'see_also' AND retired_at IS NULL").fetchone()[0]
    assert made > 0
    from amemo import records

    for (link_id,) in kb.execute("SELECT id FROM link WHERE rel = 'see_also' AND retired_at IS NULL").fetchall():
        records.retire_link(kb, link_id, agent=PERSON, reason="связи не дописаны")
    into = client.post(f"{V1}/migrations/inspect", json={"path": str(vault), "crystal": crystal}).json()["into"]
    assert (into["new"], into["changed"], into["links"]) == (0, 0, made), into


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
