"""Человек пакета на входах amemo (спецификация 2026-12-13-amemo-person-identity-design): запись человеком и моделью
в локальной службе, через /mcp, amemo mcp и CLI — человек владельца; запись моделью по токену — без человека."""
import json
import uuid

import anyio

import contract
from amemo import cli, identity, ids, records
from amemo.records import Item
from test_cli import js
from test_mcp import _open, _tool, call, connect, http  # noqa: F401 — http — фикстура
from test_service_core import tokens_file
from test_service_write import MODEL, V1, batch, fact, post_submit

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
    [(person,)] = kb.execute("SELECT DISTINCT person FROM changeset WHERE agent = 'model:cli'").fetchall()
    assert person == owner_uid(kb)


def test_amemo_identity_show_name_adopt(run, kb):
    code, out, _ = run("identity", "--json")
    assert code == 0 and js(out)["agent"] == PERSON and js(out)["name"] == "ann"
    code, out, _ = run("identity", "--name", "Анна", "--json")
    assert code == 0 and js(out)["name"] == "Анна"
    born = str(ids.uuid7())
    code, out, _ = run("identity", "adopt", born, "--json")
    assert code == 0 and js(out)["uid"] == born
    code, out, _ = run("identity")
    assert code == 0 and "Анна (person:ann)" in out and born in out
    assert "key none" in out                                       # личного ключа ещё нет; секрета команда не даёт
    assert js(run("identity", "--json")[1])["key"] == {"state": "none", "id": None, "shown": None}


def test_amemo_identity_refuses_a_taken_id_and_a_model(run, kb):
    records.commit(kb, [Item("atom", {"kind": "fact", "label": {"ru": "Боб"}, "summary_plain": {"ru": "Боб"}})],
                   agent="person:bob")
    code, _, err = run("identity", "adopt", identity.find(kb, "person:bob")["uid"])
    assert code == 6 and "person:bob" in err
    code, _, err = run("identity", "--name", "Модель", "--agent", "model:x")
    assert code == 2 and "only a person" in err


def test_amemo_identity_help_is_english(capsys, tmp_path):
    assert cli.main(["identity", "--help"], env={"HOME": str(tmp_path), "AMEMO_LANG": "ru"}) == 0
    out, err = capsys.readouterr()
    assert err == "" and "adopt" in out and "--name" in out and "--json" in out


def test_api_shows_the_person_of_revisions_and_the_session(start, kb):
    client = start()
    assert contract.check(client.get(f"{V1}/session"), "/session", "get")["person"] is None   # ещё не писал
    done = post_submit(client, batch(fact())).json()
    ann = identity.find(kb, PERSON)
    ref = done["records"][0]["ref"]
    assert contract.check(client.get(f"{V1}/session"), "/session", "get")["person"] == ann
    view = contract.check(client.get(f"{V1}/records/{ref}"), "/records/{ref}", "get")
    assert view["person"] == ann and view["agent"] == MODEL
    listed = contract.check(client.get(f"{V1}/records"), "/records", "get")
    assert {item["ref"]: item["person"] for item in listed["items"]}[ref] == ann
    events = contract.check(client.get(f"{V1}/changes"), "/changes", "get")["events"]
    assert [e["person"] for e in events if e["type"] == "revision" and e["ref"] == ref] == [ann]
