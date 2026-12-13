"""Человек пакета на входах amemo (спецификация 2026-12-13-amemo-person-identity-design): запись человеком и моделью
в локальной службе, через /mcp, amemo mcp и CLI — человек владельца; запись моделью по токену — без человека."""
import json
import uuid

import anyio

from amemo import identity
from test_mcp import _open, _tool, call, connect, http  # noqa: F401 — http — фикстура
from test_service_core import tokens_file
from test_service_write import batch, fact, post_submit

pytest_plugins = ["test_service_write", "test_cli"]     # фикстуры kb, start, env, run

PERSON = "person:ann"           # человек службы и терминала в тестах (USER=ann)


def owner_uid(kb) -> uuid.UUID:
    return uuid.UUID(identity.find(kb, PERSON)["uid"])


def person_of(kb, changeset) -> uuid.UUID | None:
    return kb.execute("SELECT person FROM changeset WHERE id = %s", (changeset,)).fetchone()[0]


def submitted(response) -> str:
    assert response.status_code == 200, response.text
    return response.json()["changeset_id"]


def test_person_and_model_of_the_local_service_write_for_the_owner(start, kb):
    by_person = submitted(post_submit(start(person=True), batch(fact())))
    by_model = submitted(post_submit(start(), batch(fact("@b", label="Анкер ставят в бетон класса B25"))))
    assert kb.execute("SELECT agent FROM changeset WHERE id = %s", (by_model,)).fetchone()[0] == "model:local"
    assert person_of(kb, by_person) == owner_uid(kb)
    assert person_of(kb, by_model) == owner_uid(kb)


def test_model_by_token_writes_for_nobody(start, kb, tmp_path):
    client = start({"AMEMO_TOKENS": tokens_file(tmp_path, ("t-bot", "model:helper", True))})
    client.headers["Authorization"] = "Bearer t-bot"
    changeset = submitted(post_submit(client, batch(fact("@h", label="Шаг анкеров 300 мм"))))
    assert person_of(kb, changeset) is None
    assert identity.find(kb, PERSON) is None                     # для владельца службы модель не писала


def test_amemo_mcp_writes_for_the_owner(env, kb):
    async def main():
        async with connect(env) as client:
            err, done = await call(client, "amemo_submit", proposals=[{"target": "atom", "payload": fact()}])
            assert not err, done
            return done
    assert person_of(kb, anyio.run(main)["changeset_id"]) == owner_uid(kb)


def test_http_mcp_writes_for_the_owner(http, kb):  # noqa: F811 — фикстура http из test_mcp
    client = http()
    sid = _open(client)
    done = _tool(client, sid, "amemo_submit", {"proposals": [{"target": "atom", "payload": fact()}]})
    assert not done.get("isError"), done
    assert person_of(kb, done["structuredContent"]["changeset_id"]) == owner_uid(kb)


def test_cli_model_writes_for_the_owner(run, kb, tmp_path):
    body = tmp_path / "batch.json"
    body.write_text(json.dumps(batch(fact()), ensure_ascii=False), encoding="utf-8")
    code, _, err = run("submit", str(body), "--agent", "model:cli", "--json")
    assert code in (0, 5), err
    [(person,)] = kb.execute("SELECT person FROM changeset WHERE agent = 'model:cli'").fetchall()
    assert person == owner_uid(kb)
