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


def test_a_folder_path_only_for_the_owner_of_the_local_service(start, kb, vault, tmp_path):
    model = start()                                         # локальная служба, но не человек
    shared = start({"AMEMO_TOKENS": tokens_file(tmp_path, ("t-ann", PERSON, True))})
    shared.headers["Authorization"] = "Bearer t-ann"       # тот же человек, но служба общая
    for client in (model, shared):
        for path, body in (("/migrations/inspect", {"path": str(vault)}),
                           ("/migrations", {"path": str(vault), "name": "Чужое"})):
            assert "local service" in problem(client.post(f"{V1}{path}", json=body), 403, "forbidden", path,
                                              "post")["detail"]
    assert kb.execute("SELECT count(*) FROM crystal").fetchone()[0] == 1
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
