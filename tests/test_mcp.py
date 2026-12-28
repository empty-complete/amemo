"""MCP (подпроект 4, часть 4b, задача 11): инструменты amemo_* через клиент SDK на настоящей базе (PostgreSQL 18).

Клиент SDK в памяти процесса (Client(server): протокол 2026-07-28 и, mode="legacy", рукопожатие initialize) — над
StdioRuntime, как у `amemo mcp`; /mcp службы — сырым JSON-RPC через starlette.testclient (Host, Origin, токены, агент)
и клиентом SDK поверх ASGI (две сессии — две задачи); `python -m amemo.cli mcp` — подпроцессом.
"""
import base64
import contextlib
import json
import logging
import os
import re
import struct
import sys
import tomllib
from pathlib import Path

import anyio
import httpx2
import pytest
from mcp import Client
from mcp.client.stdio import StdioServerParameters
from mcp.client.streamable_http import streamable_http_client

from amemo import away, folders, service, settings
from amemo.service import mcp
from test_service_core import tokens_file
from test_service_write import fact, queued, ref_of, written

pytest_plugins = ["test_service_write", "test_cli"]     # фикстуры kb, env, run, base

AGENT = "model:claude-code"
PERSON = "person:ann"
SECRET = "ghp_" + "a1B2" * 9                  # форма токена GitHub (private.secret_like)
INIT = {"jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}}}
MCP_HEADERS = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}


@contextlib.asynccontextmanager
async def connect(environ, agent=AGENT, mode="auto"):
    """Клиент SDK в памяти к серверу amemo над своим пулом и своей задачей сессии (как отдельный amemo mcp)."""
    with mcp.open_stdio(settings.load(environ), agent=agent) as runtime:
        async with Client(mcp.build(runtime), mode=mode) as client:
            yield client


async def call(client, name, **arguments):
    """Вызов инструмента: (ошибка?, structured_content)."""
    result = await client.call_tool(name, arguments)
    return result.is_error, result.structured_content


def sync(fn):
    """Тело теста — корутина без аргументов; anyio.run на asyncio."""
    anyio.run(fn)


# --- инструменты ---

@pytest.mark.parametrize("mode", ["auto", "legacy"])
def test_tools_list_matches_spec(env, kb, mode):
    async def main():
        async with connect(env, mode=mode) as client:
            tools = (await client.list_tools()).tools
        assert {t.name for t in tools} == set(mcp.TOOLS)
        assert len(mcp.TOOLS) == 42
        # П11.8: no tool adds, downloads or removes a style or writes to Zotero
        assert not [t.name for t in tools if re.search(r"style|zotero", t.name)]
        assert set({t.name: t.input_schema for t in tools}["amemo_references"]["properties"]) == {
            "refs", "keys", "text", "style", "order", "language", "latin", "format"}
        for tool in tools:
            assert tool.description and len(tool.description) < 400, tool.name
        submit = next(t.description for t in tools if t.name == "amemo_submit")
        assert "При первом упоминании" in submit and "create missing records in the same batch" in submit
        hints = {t.name: t.annotations.read_only_hint for t in tools}
        assert hints["amemo_search"] and hints["amemo_get"] and not hints["amemo_submit"] and not hints["amemo_move"]
        idempotent = {t.name for t in tools if t.annotations.idempotent_hint}
        assert idempotent == {"amemo_move", "amemo_helpful", "amemo_mark_object", "amemo_task_release", "amemo_task_done",
                              "amemo_link_review_release"}
        assert hints["amemo_tasks"] and not hints["amemo_task_claim"] and not hints["amemo_task_done"]
        assert not hints["amemo_task_cancel"]
        mark = next(t for t in tools if t.name == "amemo_mark_object")
        assert "кристалл" in mark.description
        schema = {t.name: t.input_schema for t in tools}
        assert schema["amemo_search"]["required"] == ["query"]
        assert schema["amemo_review_resolve"]["required"] == ["item", "outcome", "confidence"]
        assert schema["amemo_link_propose"]["required"] == ["rel", "src", "dst", "reason", "rules_version"]
        assert set(schema["amemo_link_propose"]["properties"]["rel"]["enum"]) == {
            "answers", "refines", "example_of", "depends_on", "contradicts", "see_also"}
        assert schema["amemo_link_review_resolve"]["required"] == ["proposal", "verdict", "reason"]
        assert not hints["amemo_link_review_claim"] and not hints["amemo_link_changes"]   # they record leases/progress
    sync(main)


def test_search_in_three_steps_and_query_log(env, base, tmp_path):
    async def main():
        async with connect(env) as client:
            err, found = await call(client, "amemo_search", query="кронштейн")
            assert not err, found
            assert found["retrieval_id"] and found["items"]
            assert set(found["items"][0]) == {"ref", "label", "kind", "status", "snippet", "author"}
            ref = next(i["ref"] for i in found["items"] if i["ref"] == base["@bracket"])

            err, around = await call(client, "amemo_timeline", ref=ref)
            assert not err and around["record"]["ref"] == ref and around["events"]
            assert [link["rel"] for link in around["links"]] == ["depends_on"]

            err, full = await call(client, "amemo_get", refs=[ref, base["@node"]])
            assert not err
            first, node = full["records"]
            assert first["ref"] == ref and first["payload"]["kind"] == "fact" and first["sources"]
            assert node["target"] == "atom" and node["ref"].startswith("atm:")

            err, card = await call(client, "amemo_card", ref="Узел крепления")    # текст с явным лидером
            assert not err and card["format"] == "amem.card/2" and card["record"]["ref"] == base["@node"]

            err, similar = await call(client, "amemo_similar", ref=ref)
            assert not err and "retrieval_id" in similar
            err, both = await call(client, "amemo_similar", ref=ref, query="анкер")
            assert err and both["code"] == "bad_request"

            err, vocab = await call(client, "amemo_vocab", scheme="kind")
            assert not err and "fact" in {e["code"] for e in vocab["entries"]}
            # a kind comes with its fields and the place each is written to
            fields = {e["code"]: [f["path"] for f in e.get("properties", [])] for e in vocab["entries"]}
            assert fields["decision"] == ["valid_from"] and fields["formula"] == []
            err, objects = await call(client, "amemo_vocab", scheme="entity_class")      # устарело до 0.3.0
            assert not err and objects["deprecated"] is True
            assert "artifact" in {e["code"] for e in objects["entries"]}
            err, body = await call(client, "amemo_vocab", scheme="нет_такой")
            assert err and body["code"] == "bad_request" and "kind" in body["detail"]
    sync(main)
    lines = [json.loads(line) for line in (tmp_path / "state" / "queries.jsonl").read_text().splitlines()]
    assert [(l["recipe"], l["agent"]) for l in lines] == [("exact_fact", AGENT), ("similar", AGENT)]
    assert lines[0]["query"] == "кронштейн" and lines[0]["retrieval_id"]


def test_the_agent_does_not_find_a_record_that_was_put_away(env, base, kb):
    """«Убрать»: the search of an agent leaves the record out, its address still opens it, with the status that says
    so; «Вернуть»: it is found again."""
    ref = base["@bracket"]

    async def look():
        async with connect(env) as client:
            err, found = await call(client, "amemo_search", query="кронштейн")
            assert not err, found
            err, full = await call(client, "amemo_get", refs=[ref])
            assert not err, full
            return ref in {i["ref"] for i in found["items"]}, full["records"][0]["status"]

    before = anyio.run(look)
    assert before[0] and before[1] != "deprecated"
    assert away.put_away(kb, [ref], agent=PERSON)["done"] == [ref]
    assert anyio.run(look) == (False, "deprecated")
    assert away.bring_back(kb, [ref], agent=PERSON)["done"] == [ref]
    assert anyio.run(look) == before


def test_query_log_strips_private_and_turns_off(env, base, tmp_path):
    """<private> не попадает в журнал MCP; AMEMO_QUERY_LOG=off — журнала нет."""
    path = tmp_path / "state" / "queries.jsonl"

    async def search(environ):
        async with connect(environ) as client:
            err, found = await call(client, "amemo_search", query="кронштейн <private>скрытое</private>")
            assert not err, found
            err, found = await call(client, "amemo_similar", query="анкер <private>скрытое</private>")
            assert not err, found

    sync(lambda: search({**env, "AMEMO_QUERY_LOG": "off"}))
    assert not path.exists()
    sync(lambda: search(env))
    lines = [json.loads(line) for line in path.read_text().splitlines()]
    assert [l["recipe"] for l in lines] == ["exact_fact", "similar"]
    assert "скрытое" not in path.read_text() and "private" not in path.read_text()


def test_helpful_only_for_own_session(env, base, kb, store, docs):
    async def main():
        async with connect(env) as mine, connect(env, agent="model:other") as other:
            _, found = await call(mine, "amemo_search", query="кронштейн")
            rid = found["retrieval_id"]
            atom = next(i["ref"] for i in found["items"] if i["ref"].startswith("atm:"))

            err, body = await call(other, "amemo_helpful", retrieval_id=rid, refs=[atom])
            assert err and body["code"] == "forbidden" and body["status"] == 403
            assert "not from this session" in body["detail"]
            # A rolled-back first write must not leave the second client with a dangling activity ID.
            err, result = await call(other, "amemo_search", query="кронштейн")
            assert not err and result["retrieval_id"]
            err, body = await call(mine, "amemo_helpful", retrieval_id=rid, refs=[atom])
            assert not err and body == {"retrieval_id": rid, "marked": [atom]}
            err, body = await call(mine, "amemo_helpful", retrieval_id=rid, refs=["atm:019a0000-0000-7000-8000-0000"
                                                                                   "00000000"])
            assert err and body["code"] == "not_found"
            different = ref_of(written(kb, store, docs, fact(label="Другой вывод об анкерном креплении")))
            err, body = await call(mine, "amemo_helpful", retrieval_id=rid, refs=[different])
            assert err and "is not in this result" in body["detail"]
            err, body = await call(mine, "amemo_helpful", retrieval_id="не-uuid", refs=[atom])
            assert err and body["code"] == "bad_request"
    sync(main)
    agent, = kb.execute("SELECT agent FROM atom_use").fetchone()
    assert agent == AGENT
    labels = {r[0] for r in kb.execute("SELECT label FROM activity WHERE kind = 'session'")}
    assert len(labels) == 2 and all(label.startswith("mcp:stdio:") for label in labels)


def test_bad_arguments_and_unknown_tool_answer_problem(env, kb):
    """Отказы SDK до инструмента — в той же форме, что прочие ошибки: isError и problem+json bad_request."""
    async def main():
        async with connect(env) as client:
            for name, arguments, word in [("amemo_search", {}, "query"),
                                          ("amemo_search", {"query": "анкер", "limit": "много"}, "limit"),
                                          ("amemo_review_resolve", {"item": "x", "outcome": "confirmed"}, "confidence"),
                                          ("amemo_nope", {}, "amemo_nope")]:
                result = await client.call_tool(name, arguments)
                assert result.is_error, (name, arguments)
                body = result.structured_content
                assert body["code"] == "bad_request" and body["status"] == 400, body
                assert word in body["detail"] and result.content[0].text.startswith("bad_request:")
    sync(main)


@pytest.mark.parametrize("mode", ["auto", "legacy"])
def test_server_names_itself_amemo_with_a_small_png(mode):
    """Имя и значок для панели в чате: PNG 64–128 px прямо в ответе, без ссылки и SVG; файл едет в пакете."""
    async def main():
        async with Client(mcp.build(None), mode=mode) as client:      # no call is made, so no runtime is needed
            return client.server_info
    info = anyio.run(main)
    assert info.name == info.title == "amemo" and info.website_url.startswith("https://")
    [icon] = info.icons
    kind, _, body = icon.src.partition(",")
    raw = base64.b64decode(body, validate=True)
    assert kind == "data:image/png;base64" and icon.mime_type == "image/png"
    assert raw[:8] == b"\x89PNG\r\n\x1a\n" and len(raw) < 2048       # serverInfo is repeated in every answer
    width, height = struct.unpack(">II", raw[16:24])
    assert width == height and 64 <= width <= 128 and icon.sizes == [f"{width}x{height}"]
    project = tomllib.loads((Path(__file__).parents[1] / "pyproject.toml").read_text(encoding="utf-8"))
    assert "service/icon.png" in project["tool"]["setuptools"]["package-data"]["amemo"]


def test_building_server_leaves_root_logger_alone(dsn, tmp_path):
    """MCPServer зовёт logging.basicConfig — у службы корневой логгер после create_app без новых обработчиков."""
    root = logging.getLogger()
    saved, level = root.handlers[:], root.level
    root.handlers.clear()                    # у pytest свои обработчики: без них basicConfig сработал бы
    try:
        service.create_app(settings.load({"AMEMO_DSN": dsn, "HOME": str(tmp_path / "home"), "USER": "ann"}))
        assert root.handlers == [] and root.level == level
    finally:
        root.handlers[:] = saved


def test_submit_as_model_with_private_and_secret_warnings(env, kb):
    payload = fact(label="Кронштейн крепится к закладной анкером <private>по договору</private>")
    payload["summary_plain"] = {"ru": f"Кронштейн держится на одном анкере; ключ {SECRET}"}

    async def main():
        async with connect(env) as client:
            err, done = await call(client, "amemo_submit", proposals=[{"target": "atom", "payload": payload}],
                                   reason="разбор заметки")
            assert not err, done
            assert {w["code"] for w in done["warnings"]} == {"private_removed", "secret_like"}
            assert SECRET not in json.dumps(done["warnings"])
            assert done["records"][0]["ref"].startswith("atm:")
            return done
    done = anyio.run(main)
    inbox = kb.execute("SELECT crystal FROM catalyst_destination WHERE purpose='agent_inbox' AND owner=%s",
                       (settings.load(env).agent,)).fetchone()[0]
    assert done["crystal"] == str(inbox)
    assert kb.execute("SELECT crystal FROM atom WHERE id=%s", (done["records"][0]["record_id"],)).fetchone() == (inbox,)
    agent, activity = kb.execute("SELECT agent, activity FROM changeset WHERE id = %s",
                                 (done["changeset_id"],)).fetchone()
    assert agent == AGENT and activity is not None
    assert "по договору" not in json.dumps(
        kb.execute("SELECT payload FROM atom_revision").fetchone()[0], ensure_ascii=False)

    async def rejected():                # отказ проверки — ошибка с отчётом
        async with connect(env) as client:
            result = await client.call_tool("amemo_submit", {"proposals": [{"target": "atom",
                                                                           "payload": {"ref": "@x", "kind": "fact"}}]})
            assert result.is_error and result.structured_content["code"] == "check_rejected"
            assert result.structured_content["issues"] and "check_rejected:" in result.content[0].text
    sync(rejected)


def test_submit_judges_how_a_record_is_written(env, kb):
    """Инструмент — внешний вход: название длиннее 80 знаков — отказ, и в нём сказано, что сделать."""
    async def main():
        async with connect(env) as client:
            long = {"target": "atom", "payload": fact(label="К" * 81)}
            err, done = await call(client, "amemo_submit", proposals=[long])
            assert err and [i["code"] for i in done["issues"] if i["severity"] == "violation"] == ["label_long"]
            assert "put the claim into body" in json.dumps(done["issues"])
            # оформление служба поправляет сама (amemo/textform.py)
            err, done = await call(client, "amemo_submit", proposals=[
                {"target": "atom", "payload": fact(body={"ru": "Нужно:\n• анкер\n• плита"})}])
            assert not err, done
    sync(main)
    # у цитируемого файла появилась и своя карточка
    assert kb.execute("SELECT payload->'body'->>'ru' FROM atom_current WHERE payload->>'kind' = 'fact'"
                      ).fetchall() == [("Нужно:\n\n- анкер\n- плита",)]


def test_person_agent_is_refused(env, kb, run):
    with pytest.raises(ValueError, match="model:"):
        with mcp.open_stdio(settings.load(env), agent=PERSON):
            pass
    code, _, err = run("mcp", "--agent", PERSON)
    assert code == 2 and "model:" in err
    code, _, err = run("mcp", extra={"AMEMO_DSN": None})
    assert code == 1 and "AMEMO_DSN" in err


def test_move_to_existing_folder_only(env, base, kb):
    folders.create(kb, "Проекты/Альфа", agent=PERSON)

    async def main():
        async with connect(env) as client:
            err, moved = await call(client, "amemo_move", ref=base["@bracket"], folder="Проекты/Альфа")
            assert not err and moved["folder"] == "Проекты/Альфа" and moved["ref"] == base["@bracket"]
            err, body = await call(client, "amemo_move", ref=base["@bracket"], folder="Проекты/Новая")
            assert err and body["code"] == "folder_not_found"
            err, moved = await call(client, "amemo_move", ref=base["@bracket"], folder=None)
            assert not err and moved.get("folder") is None
    sync(main)
    assert kb.execute("SELECT count(*) FROM folder WHERE path = 'Проекты/Новая'").fetchone()[0] == 0


def test_review_claim_release_resolve_semantic(env, kb, store, docs):
    by_bot = written(kb, store, docs, fact(label="Анкер ставят в бетон класса B25"))
    item = queued(by_bot, "semantic")

    async def main():
        async with connect(env, agent="model:judge") as judge, connect(env, agent="model:other") as other:
            err, got = await call(judge, "amemo_review_claim", reasons=["semantic"])
            assert not err and [i["id"] for i in got["items"]] == [item]
            assert got["items"][0]["claimed_by"] == "model:judge" and got["items"][0]["sources"]
            err, body = await call(other, "amemo_review_release", item=item)
            assert err and body["code"] == "review_forbidden"
            err, body = await call(judge, "amemo_review_release", item=item)
            assert not err and body == {"id": item, "state": "queued"}

            err, got = await call(judge, "amemo_review_claim")
            assert not err and [i["id"] for i in got["items"]] == [item]
            err, body = await call(judge, "amemo_review_resolve", item=item, outcome="confirmed", confidence=0.95,
                                   note="цитата подтверждает")
            assert not err and body["status"] and body["verification_id"]
            err, body = await call(judge, "amemo_review_resolve", item=item, outcome="refuted", confidence=0.9)
            assert err and body["code"] == "review_closed"
    sync(main)
    assert kb.execute("SELECT state FROM review_item WHERE id = %s", (item,)).fetchone()[0] == "done"


def test_ambiguous_text_answers_candidates_not_error(env, base):
    async def main():
        async with connect(env) as client:
            result = await client.call_tool("amemo_get", {"refs": [base["@node"], "кронштейн"]})
            assert not result.is_error
            body = result.structured_content
            assert body["ambiguous"] is True and body["ref"] == "кронштейн"
            assert {c["ref"] for c in body["candidates"]} >= {base["@bracket"], base["@anchor"]}
            err, body = await call(client, "amemo_timeline", ref="кронштейн")
            assert not err and body["ambiguous"] is True
            result = await client.call_tool("amemo_timeline", {"ref": "atm:019a0000-0000-7000-8000-000000000000"})
            assert result.is_error and result.structured_content["code"] == "not_found"
            assert "amemo_search" in result.content[0].text
    sync(main)


def test_object_status_and_mark(env, base, kb):
    async def main():
        async with connect(env) as client:
            err, status = await call(client, "amemo_object_status", path="Заметки/узел.md")
            assert not err and status["object"].startswith("obj:") and status["status"] is None
            assert status["cited_by"] >= 1
            err, marked = await call(client, "amemo_mark_object", path="Заметки/узел.md", status="parsed",
                                     note="всё <private>лишнее</private>")
            assert not err and marked["status"] == "parsed" and marked["agent"] == AGENT
            assert marked["note"].strip() == "всё" and "лишнее" not in marked["note"]
            err, status = await call(client, "amemo_object_status", path=marked["object"])
            assert not err and status["status"] == "parsed" and "note" not in status
            err, status = await call(client, "amemo_object_status", path="заметка.md")
            assert not err and status["object"] is None and status["status"] is None
            err, marked = await call(client, "amemo_mark_object", path="заметка.md", status="skipped")
            assert err and marked["code"] == "not_found"
            assert kb.execute("SELECT 1 FROM object_path WHERE path='заметка.md'").fetchone() is None
            err, body = await call(client, "amemo_mark_object", path="заметка.md", status="done")
            assert err and body["code"] == "bad_request"
            err, body = await call(client, "amemo_mark_object", path="нет/такого.md", status="parsed")
            assert err
    sync(main)


def test_task_from_http_claimed_and_done_through_mcp(http, env, kb, store, docs):
    """Задачу ставят по HTTP, модель берёт и закрывает её через MCP, GET /tasks видит done."""
    from amemo import objects

    client = http()
    version = objects.ingest(kb, store, docs, "Заметки/узел.md", agent=PERSON)
    made = client.post("/api/v1/tasks", json={"kind": "parse", "object": str(version.object_id),
                                              "version": version.n, "note": "разобрать узел"})
    assert made.status_code == 202, made.text
    task_id = made.json()["task_id"]

    async def main():
        async with connect(env) as agent, connect(env, agent="model:other") as other:
            err, listed = await call(agent, "amemo_tasks")
            assert not err and [t["id"] for t in listed["tasks"]] == [task_id]
            assert listed["tasks"][0]["state"] == "open" and listed["tasks"][0]["note"] == "разобрать узел"
            err, taken = await call(agent, "amemo_task_claim", task=task_id)
            assert not err and taken["task"]["state"] == "claimed" and taken["task"]["claimed_by"] == AGENT
            err, body = await call(other, "amemo_task_claim", task=task_id)
            assert err and body["code"] == "task_claimed" and body["status"] == 409
            err, none = await call(other, "amemo_task_claim")
            assert not err and none == {"task": None}                            # свободных нет
            err, mine = await call(agent, "amemo_tasks")
            assert not err and [t["id"] for t in mine["tasks"]] == [task_id]     # своя взятая — в списке
            err, foreign = await call(other, "amemo_tasks")
            assert not err and foreign["tasks"] == []
            err, body = await call(other, "amemo_task_release", task=task_id)
            assert err and body["code"] == "task_claimed"
            err, refused = await call(agent, "amemo_task_done", task=task_id,
                                      result={"refs": ["atm:019a0000-0000-7000-8000-000000000001"]})
            assert err and refused["code"] == "not_found"
            result = {"refs": [ref_of(written(kb, store, docs, fact()))], "note": "один атом"}
            err, closed = await call(agent, "amemo_task_done", task=task_id, result=result)
            assert not err and closed["task"]["state"] == "done" and closed["task"]["result"] == result
            err, body = await call(agent, "amemo_task_done", task=task_id)
            assert err and body["code"] == "task_closed"
            err, body = await call(agent, "amemo_task_claim", task="не-uuid")
            assert err and body["code"] == "bad_request"
    sync(main)
    assert client.get("/api/v1/tasks").json() == []                         # без state — только незакрытые
    [view] = client.get("/api/v1/tasks", params={"state": "done"}).json()
    assert (view["id"], view["state"], view["claimed_by"]) == (task_id, "done", AGENT)


def test_task_cancel_and_secret_like_through_mcp(http, env, kb, store, docs):
    """amemo_task_cancel: свою задачу модель отменяет, чужую (поставил человек) — forbidden; result задачи,
    похожий на секрет, записывается с предупреждением secret_like, как у submit."""
    from amemo import objects, tasks

    http()
    version = objects.ingest(kb, store, docs, "Заметки/узел.md", agent=PERSON)
    other = objects.ingest(kb, store, docs, "заметка.md", agent=PERSON)
    by_person, _ = tasks.create(kb, "parse", version.object_id, version.n, agent=PERSON)

    async def main():
        async with connect(env) as agent:
            err, body = await call(agent, "amemo_task_cancel", task=str(by_person["id"]))
            assert err and body["code"] == "forbidden" and body["status"] == 403
            own, _ = tasks.create(kb, "parse", other.object_id, other.n, agent=AGENT)
            err, cancelled = await call(agent, "amemo_task_cancel", task=str(own["id"]))
            assert not err and cancelled["task"]["state"] == "cancelled"
            err, body = await call(agent, "amemo_task_cancel", task=str(own["id"]))
            assert err and body["code"] == "task_closed"
            err, taken = await call(agent, "amemo_task_claim", task=str(by_person["id"]))
            assert not err
            err, closed = await call(agent, "amemo_task_done", task=str(by_person["id"]),
                                     result={"refs": [], "note": f"токен {SECRET}"})
            assert not err and closed["task"]["state"] == "done"
            [warning] = closed["warnings"]
            assert warning["code"] == "secret_like" and warning["path"] == "note" and SECRET not in str(warning)
    sync(main)


# --- /mcp службы ---

@pytest.fixture
def http(serve, kb, docs, tmp_path):
    """Служба с /mcp; post(body, session=None, **headers) — запрос JSON-RPC."""
    def start(env=None, **kw):
        client = serve({"AMEMO_DOCS": str(docs), "AMEMO_STATE": str(tmp_path / "state"), **(env or {})}, **kw)

        def post(body, session=None, **headers):
            extra = {**MCP_HEADERS, **({"Mcp-Session-Id": session} if session else {}), **headers}
            return client.post("/mcp", content=json.dumps(body), headers=extra)
        client.mcp = post
        return client
    return start


def _open(client, **headers) -> str:
    """initialize и initialized: id сессии SDK."""
    response = client.mcp(INIT, **headers)
    assert response.status_code == 200, response.text
    sid = response.headers["mcp-session-id"]
    note = client.mcp({"jsonrpc": "2.0", "method": "notifications/initialized"}, session=sid, **headers)
    assert note.status_code == 202, note.text
    return sid


def _tool(client, sid, name, arguments, **headers) -> dict:
    response = client.mcp({"jsonrpc": "2.0", "id": 2, "method": "tools/call",
                           "params": {"name": name, "arguments": arguments}}, session=sid, **headers)
    assert response.status_code == 200, response.text
    return response.json()["result"]


def test_http_mcp_is_guarded_by_host_origin_and_fetch_site(http):
    client = http()
    refused = client.mcp(INIT, Host="evil.example:8767")         # Host проверяет Guard, не SDK
    assert refused.status_code == 421 and refused.headers["content-type"].startswith("application/problem+json")
    assert refused.json()["code"] == "bad_host"
    assert client.mcp(INIT, Host="Localhost:8767").status_code == 200       # имя — без учёта регистра
    refused = client.mcp(INIT, Origin="http://evil.example")
    assert refused.status_code == 403 and refused.json()["code"] == "bad_origin"
    assert client.mcp(INIT, **{"Sec-Fetch-Site": "cross-site"}).status_code == 403
    stream = client.get("/mcp", headers={"Accept": "text/event-stream", "Sec-Fetch-Site": "cross-site"})
    assert stream.status_code == 403
    assert client.mcp(INIT, Origin="http://127.0.0.1:8767").status_code == 200       # свой источник
    sid = _open(client)
    tools = client.mcp({"jsonrpc": "2.0", "id": 3, "method": "tools/list"}, session=sid).json()["result"]["tools"]
    assert {t["name"] for t in tools} == set(mcp.TOOLS)


def test_http_mcp_agent_header_is_model_only(http, kb, docs):
    client = http()
    refused = client.mcp(INIT, **{"X-Amemo-Agent": PERSON})
    assert refused.status_code == 400 and refused.json()["code"] == "bad_agent"
    program = client.mcp(INIT, **{"X-Amemo-Agent": "model:amemo-catalyst"})          # D4 перепроверки
    assert program.status_code == 400 and program.json()["code"] == "bad_agent"
    sid = _open(client, **{"X-Amemo-Agent": "model:installer"})
    body = {"proposals": [{"target": "atom", "payload": fact()}]}
    done = _tool(client, sid, "amemo_submit", body, **{"X-Amemo-Agent": "model:installer"})
    assert not done.get("isError"), done
    changeset = done["structuredContent"]["changeset_id"]
    assert kb.execute("SELECT agent FROM changeset WHERE id = %s", (changeset,)).fetchone()[0] == "model:installer"
    # cookie человека /mcp не делает человеком: без заголовка — AMEMO_MODEL_AGENT
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"})
    sid = _open(client)
    done = _tool(client, sid, "amemo_submit", {"proposals": [{"target": "atom", "payload": fact(
        label="Анкер ставят в бетон класса B25")}]})
    assert kb.execute("SELECT agent FROM changeset WHERE id = %s",
                      (done["structuredContent"]["changeset_id"],)).fetchone()[0] == "model:local"
    # сессия привязана к агенту, который её открыл: чужому SDK отвечает «сессии нет»
    taken = client.mcp({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {
        "name": "amemo_search", "arguments": {"query": "анкер"}}}, session=sid, **{"X-Amemo-Agent": "model:intruder"})
    assert taken.status_code == 404
    assert not _tool(client, sid, "amemo_search", {"query": "анкер"}).get("isError")


def test_http_mcp_tokens_bearer_and_read_only(http, tmp_path):
    path = tokens_file(tmp_path, ("tok-write", "model:writer", True), ("tok-read", "person:vera", False))
    client = http({"AMEMO_TOKENS": str(path)})
    assert client.mcp(INIT).status_code == 401
    assert client.mcp(INIT, Authorization="Bearer wrong").status_code == 401
    auth = {"Authorization": "Bearer tok-read"}
    sid = _open(client, **auth)
    found = _tool(client, sid, "amemo_search", {"query": "анкер"}, **auth)
    assert not found.get("isError"), found
    refused = _tool(client, sid, "amemo_submit", {"proposals": [{"target": "atom", "payload": fact()}]}, **auth)
    assert refused["isError"] and refused["structuredContent"]["code"] == "read_only"
    writer = {"Authorization": "Bearer tok-write"}
    # чужая сессия: другой токен с её id — 404 на любой метод, и DELETE её не закрывает
    other = client.mcp({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {
        "name": "amemo_search", "arguments": {"query": "анкер"}}}, session=sid, **writer)
    assert other.status_code == 404
    assert client.mcp({"jsonrpc": "2.0", "id": 3, "method": "tools/list"}, session=sid, **writer).status_code == 404
    assert client.delete("/mcp", headers={"Mcp-Session-Id": sid, **writer}).status_code == 404
    listed = client.mcp({"jsonrpc": "2.0", "id": 4, "method": "tools/list"}, session=sid, **auth)
    assert listed.status_code == 200 and {t["name"] for t in listed.json()["result"]["tools"]} == set(mcp.TOOLS)
    assert client.delete("/mcp", headers={"Mcp-Session-Id": sid, **auth}).status_code == 200    # свой — закрывает
    assert client.mcp({"jsonrpc": "2.0", "id": 5, "method": "tools/list"}, session=sid, **auth).status_code == 404
    sid = _open(client, **writer)
    refused = client.mcp(INIT, **writer, **{"X-Amemo-Agent": "model:someone"})
    assert refused.status_code == 403                                                  # токен выдан model:writer
    done = _tool(client, sid, "amemo_submit", {"proposals": [{"target": "atom", "payload": fact()}]}, **writer)
    assert not done.get("isError"), done


def test_http_mcp_sessions_with_sdk_client(dsn, kb, store, docs, tmp_path):
    """Клиент SDK через ASGI: у двух сессий /mcp — свои задачи; выдачу чужой сессии helpful не отмечает. Клиент без
    сессии (2026-07-28): выдачу сверяют по агенту и входу, задача режется по простою."""
    environ = {"AMEMO_DSN": dsn, "HOME": str(tmp_path / "home"), "USER": "ann", "AMEMO_DATA": str(tmp_path / "objects"),
               "AMEMO_STATE": str(tmp_path / "state"), "AMEMO_DOCS": str(docs)}
    app = service.create_app(settings.load(environ))
    written(kb, store, docs, fact())
    seen = {}

    async def main():
        async with app.router.lifespan_context(app):
            def http_client(agent):
                return httpx2.AsyncClient(transport=httpx2.ASGITransport(app=app), base_url="http://127.0.0.1:8767",
                                          headers={"X-Amemo-Agent": agent})

            async with http_client("model:one") as h1, http_client("model:two") as h2:
                async with Client(streamable_http_client("http://127.0.0.1:8767/mcp", http_client=h1),
                                  mode="legacy") as one, \
                        Client(streamable_http_client("http://127.0.0.1:8767/mcp", http_client=h2),
                               mode="legacy") as two:
                    _, found = await call(one, "amemo_search", query="кронштейн")
                    atom = found["items"][0]["ref"]
                    err, body = await call(two, "amemo_helpful", retrieval_id=found["retrieval_id"], refs=[atom])
                    assert err and body["code"] == "forbidden" and "not from this session" in body["detail"]
                    err, retry = await call(two, "amemo_search", query="кронштейн")
                    assert not err and retry["retrieval_id"]
                    err, body = await call(one, "amemo_helpful", retrieval_id=found["retrieval_id"], refs=[atom])
                    assert not err, body
                async with Client(streamable_http_client("http://127.0.0.1:8767/mcp", http_client=h1)) as modern, \
                        Client(streamable_http_client("http://127.0.0.1:8767/mcp", http_client=h2)) as stranger:
                    err, found = await call(modern, "amemo_search", query="кронштейн")
                    assert not err and found["retrieval_id"]
                    rid, atom = found["retrieval_id"], found["items"][0]["ref"]
                    err, body = await call(stranger, "amemo_helpful", retrieval_id=rid, refs=[atom])
                    assert err and body["code"] == "forbidden"                   # другой агент
                    runtime = app.state.mcp.runtime
                    started = runtime.clock()
                    runtime.clock = lambda: started + mcp.IDLE_CUT + 1           # полчаса тишины: задача разрезана
                    err, body = await call(modern, "amemo_helpful", retrieval_id=rid, refs=[atom])
                    assert not err, body                                         # выдача своя — отметка проходит
                    err, again = await call(modern, "amemo_search", query="кронштейн")
                    assert not err
                    seen.update(first=rid, again=again["retrieval_id"])
    sync(main)
    labels = sorted(r[0] for r in kb.execute("SELECT label FROM activity WHERE kind = 'session'"))
    assert len(labels) == 4 and all(label.startswith("mcp:http:") for label in labels)
    rows = kb.execute("SELECT a.label FROM retrieval r JOIN activity a ON a.id = r.activity "
                      "WHERE r.id::text = ANY(%s)", ([seen["first"], seen["again"]],)).fetchall()
    open_labels = {label for label, in rows}
    assert len(open_labels) == 2                                                 # после простоя — новая задача
    assert all(re.fullmatch(r"mcp:http:[0-9a-f]{24}:[0-9a-f]{32}", label) for label in open_labels)
    assert {r[0] for r in kb.execute("SELECT agent FROM atom_use")} == {"model:one"}
    used, = kb.execute("SELECT u.activity = r.activity FROM atom_use u JOIN retrieval r ON r.id = u.retrieval_id "
                       "WHERE r.id = %s", (seen["first"],)).fetchone()
    assert used                                                                  # отметка — в задаче выдачи


def test_open_client_task_is_cut_by_idle(dsn, tmp_path):
    """Клиент без сессии: та же метка задачи, пока он не молчит IDLE_CUT; другие вход или агент — свои метки."""
    runtime = mcp.ServiceRuntime(settings.load({"AMEMO_DSN": dsn, "HOME": str(tmp_path / "home"), "USER": "ann"}))
    now = [1000.0]
    runtime.clock = lambda: now[0]
    first = runtime.open_label("p1")
    now[0] += mcp.IDLE_CUT - 1
    assert runtime.open_label("p1") == first                                    # тишина короче — та же задача
    now[0] += mcp.IDLE_CUT - 1
    assert runtime.open_label("p1") == first                                    # отсчёт — от последнего вызова
    now[0] += mcp.IDLE_CUT + 1
    second = runtime.open_label("p1")
    assert second != first and second.startswith(runtime.issued_to("p1")) and first.startswith(runtime.issued_to("p1"))
    assert not runtime.open_label("p2").startswith(runtime.issued_to("p1"))


# --- stdio ---

def test_stdio_subprocess_initialize_and_list_tools(env, base):
    environ = {**{k: v for k, v in os.environ.items() if not k.startswith(("AMEMO_", "CLAUDECODE", "CODEX_"))},
               **env, "AMEMO_BACKEND": "none", "AMEMO_MCP_BRIDGE": "0",          # сам, без моста к службе
               "PYTHONPATH": str(Path(mcp.__file__).resolve().parents[2])}     # код этого дерева, а не установленный
    params = StdioServerParameters(command=sys.executable, args=["-m", "amemo.cli", "mcp", "--agent", "model:stdio"],
                                   env=environ)

    async def main():
        with anyio.fail_after(60):
            async with Client(params, mode="legacy") as client:
                tools = (await client.list_tools()).tools
                assert {t.name for t in tools} == set(mcp.TOOLS)
                err, found = await call(client, "amemo_search", query="анкер М10")
                assert not err and found["items"]
    sync(main)


# --- graph roles (rules graph-roles/1): the same computed summary and bridge witnesses as /graph/roles ---

def _nine_roles(conn):
    """A..F, L, O by the owner person:ann, X by a model; triangles ABC and DEF joined through X; G makes ABCG a
    tight core. Returns letter → atm: ref."""
    from amemo import records
    from amemo.records import Item

    def write(key, agent):
        payload = {"kind": "fact", "key": f"role-{key}", "label": {"ru": f"Роль {key}"},
                   "summary_plain": {"ru": key}}
        return f"atm:{records.commit(conn, [Item('atom', payload)], agent=agent).revisions[0].record_id}"

    refs = {"X": write("X", AGENT)} | {k: write(k, PERSON) for k in "ABCDEFLOG"}
    pairs = ["AB", "BC", "CA", "DE", "EF", "FD", "CX", "XD", "AL", "GA", "GB", "GC"]
    records.commit(conn, [], [{"rel": "refines", "src": refs[p[0]], "dst": refs[p[1]]} for p in pairs],
                   agent=PERSON)
    return refs


def test_graph_role_tools_read_the_scoped_summary_and_one_bridge(env, kb):
    refs = _nine_roles(kb)

    async def main():
        async with connect(env) as client:
            tools = {t.name: t for t in (await client.list_tools()).tools}
            assert tools["amemo_graph_roles"].annotations.read_only_hint
            assert tools["amemo_graph_bridge"].annotations.read_only_hint

            error, summary = await call(client, "amemo_graph_roles")
            assert not error and summary["rules"] == "graph-roles/1" and summary["scope"] == "all"
            assert summary["totals"]["tight_core_atoms"] == 4 and summary["totals"]["two_core_atoms"] == 8
            assert {b["ref"] for b in summary["bridges"]} == {refs["C"], refs["X"]}
            # one atom's role on the same snapshot, without the whole graph
            error, one = await call(client, "amemo_graph_roles", ref=refs["A"])
            assert not error and one["snapshot"] == summary["snapshot"] and one["totals"] == summary["totals"]
            assert one["node"]["neighbours"] == 4 and one["node"]["stage"] == "tree"
            assert one["tight_core"]["size"] == 4 and one["bridge"] is None and "nodes" not in one

            error, bridge = await call(client, "amemo_graph_bridge", ref=refs["X"], snapshot=summary["snapshot"])
            assert not error and bridge["snapshot"] == summary["snapshot"]
            assert [g["path"] for g in bridge["groups"]] == [[refs["X"], refs["C"]], [refs["X"], refs["D"]]]
            assert bridge["labels"][refs["C"]] == "Роль C"

            error, body = await call(client, "amemo_graph_bridge", ref=refs["L"])
            assert error and body["code"] == "not_found"
            # the owner's scope hides the model's X: no bridge there, and nothing about X leaks
            error, mine = await call(client, "amemo_graph_roles", scope="mine")
            assert not error and refs["X"] not in json.dumps(mine)
            error, body = await call(client, "amemo_graph_bridge", ref=refs["X"], scope="mine")
            assert error and body["code"] == "not_found"
            error, body = await call(client, "amemo_graph_roles", scope="theirs")
            assert error and body["code"] == "bad_request"

            from amemo import records
            records.commit(kb, [], [{"rel": "answers", "src": refs["B"], "dst": refs["E"]}], agent=PERSON)
            error, body = await call(client, "amemo_graph_bridge", ref=refs["X"], snapshot=summary["snapshot"])
            assert error and body["code"] == "snapshot_stale"

    sync(main)


def test_atom_explorer_receipts_and_widget_over_read_only_http(http, base, tmp_path):
    from amemo.service import mcp_explorer

    path = tokens_file(tmp_path, ("read", "model:reader", False))
    client = http({"AMEMO_TOKENS": str(path)})
    auth = {"Authorization": "Bearer read"}
    sid = _open(client, **auth)

    def rpc(method, **params):
        return client.mcp({"jsonrpc": "2.0", "id": 6, "method": method, "params": params}, session=sid,
                          **auth).json()["result"]

    def use(name, **args):
        result = _tool(client, sid, name, args, **auth)
        assert not result.get("isError"), result
        assert json.loads(result["content"][0]["text"]) == result["structuredContent"]   # text-only host fallback
        return result["structuredContent"]

    tools = {t["name"]: t for t in rpc("tools/list")["tools"]}
    uri = tools["amemo_explore"]["_meta"]["ui"]["resourceUri"]
    assert uri == mcp_explorer.URI and all(tools[name]["annotations"]["readOnlyHint"]
                                            for name in ("amemo_browse", "amemo_explore", "amemo_explorer_view"))
    assert tools["amemo_explorer_view"]["_meta"]["ui"] == {"visibility": ["app"]}
    assert uri in [r["uri"] for r in rpc("resources/list")["resources"]]
    resource, = rpc("resources/read", uri=uri)["contents"]
    assert resource["mimeType"] == "text/html;profile=mcp-app" and "ui/initialize" in resource["text"]
    assert resource["_meta"]["ui"]["csp"] == {"connectDomains": [], "resourceDomains": []}
    assert base["@bracket"] not in resource["text"]
    first, second = base["@bracket"], base["@anchor"]
    found = use("amemo_browse", query="кронштейн")
    assert first in [i["ref"] for i in found["hits"]] and "read_id" not in found
    assert use("amemo_explore")["visits"] == []
    get = use("amemo_get", refs=[first, base["@node"], second])
    read = use("amemo_browse", ref=first)
    assert read["note"]["ref"] == first and read["note"]["body"]
    assert [(n["ref"], n["rel"]) for n in read["neighbors"]] == [(second, "depends_on")]
    trail = use("amemo_explore", read_ids=[read["read_id"], get["read_id"], read["read_id"]])
    # объект @node — тоже атом (спецификация objects-as-atoms): его чтение — такое же посещение
    assert [v["ref"] for v in trail["visits"]] == [first, base["@node"], second, first]
    assert trail["note"] == read["note"]
    other = _open(client, **auth)
    denied = _tool(client, other, "amemo_explore", {"read_ids": [get["read_id"]]}, **auth)
    assert denied["isError"] and denied["structuredContent"]["code"] == "not_found"
    assert _tool(client, other, "amemo_explore", {}, **auth)["structuredContent"]["visits"] == []
    opened = _tool(client, sid, "amemo_explore", {"read_ids": [read["read_id"]]}, **auth)
    panel = opened["_meta"]["amemo/explorer"]["panel"]
    assert panel not in json.dumps(opened["content"]) and opened["structuredContent"]["live"]
    assert _tool(client, other, "amemo_explorer_view", {"panel": panel}, **auth)["isError"]
    assert use("amemo_explorer_view", panel=panel, ref=second)["note"]["ref"] == second
    assert [v["ref"] for v in use("amemo_explorer_view", panel=panel)["visits"]] == [first]
    use("amemo_get", refs=[second])
    assert [v["ref"] for v in use("amemo_explorer_view", panel=panel)["visits"]] == [first, second]


def test_sessionless_explorer_never_combines_unidentified_conversations(http, base, tmp_path):
    client = http({"AMEMO_TOKENS": str(tokens_file(tmp_path, ("one", "model:reader", False),
                                                   ("two", "model:reader", False)))})
    ref = base["@bracket"]

    def use(name, token="one", chat=None, **args):
        version = "2026-07-28"
        meta = {"io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {}}
        if chat:
            meta["openai/session"] = chat
        response = client.mcp({"jsonrpc": "2.0", "id": 2, "method": "tools/call",
                               "params": {"_meta": meta, "name": name, "arguments": args}},
                              Authorization=f"Bearer {token}", **{"Mcp-Protocol-Version": version,
                              "Mcp-Method": "tools/call", "Mcp-Name": name})
        assert response.status_code == 200, response.text
        return response.json()["result"]

    use("amemo_get", chat="first", refs=[ref])
    opened = use("amemo_explore", chat="first")
    panel = opened["_meta"]["amemo/explorer"]["panel"]
    assert opened["structuredContent"]["live"] and opened["structuredContent"]["visits"][0]["ref"] == ref
    for token, chat in (("one", "second"), ("two", "first"), ("one", None)):
        assert use("amemo_explore", token, chat)["structuredContent"]["visits"] == []
        assert use("amemo_explorer_view", token, chat, panel=panel)["isError"]
    receipt = use("amemo_browse", ref=ref)["structuredContent"]["read_id"]
    initial = use("amemo_explore")["structuredContent"]
    assert not initial["live"] and initial["visits"] == []
    assert use("amemo_explore", read_ids=[receipt])["structuredContent"]["visits"][0]["ref"] == ref


def test_explorer_hides_private_revisions_in_search_open_links_and_trail(env, kb):
    from amemo import records
    from amemo.records import Item

    def note(label, body, **kwargs):
        return {"kind": "note", "label": {"en": label}, "body": {"en": body}, "basis": "author", **kwargs}

    payloads = [note("violet", "public words"), note("violet hidden", "private", scope={"visibility": "private"}),
                note("violet marked", "< PRIVATE > do not share"), note("violet old", "later private")]
    batch = records.commit(kb, [Item("atom", p) for p in payloads], agent=PERSON)
    refs = [f"atm:{r.record_id}" for r in batch.revisions]
    records.commit(kb, [], [{"src": refs[0], "dst": ref, "rel": "see_also"} for ref in refs[1:]], agent=PERSON)

    async def main():
        async with connect(env) as client:
            ok, before = await call(client, "amemo_browse", ref=refs[-1])
            assert not ok
            opened = await client.call_tool("amemo_explore", {})
            panel = opened.meta["amemo/explorer"]["panel"]
            assert opened.structured_content["note"]["ref"] == refs[-1]
            records.commit(kb, [Item("atom", {**payloads[-1], "scope": {"visibility": "private"}},
                                     record_id=batch.revisions[-1].record_id)], agent=PERSON)
            err, found = await call(client, "amemo_browse", query="violet")
            assert not err and [h["ref"] for h in found["hits"]] == [refs[0]]
            for ref in refs[1:]:
                err, result = await call(client, "amemo_browse", ref=ref, revision=1)
                assert err and result["code"] == "not_found"
            err, read = await call(client, "amemo_browse", ref=refs[0])
            assert not err and read["neighbors"] == []
            err, trail = await call(client, "amemo_explore", read_ids=[read["read_id"], before["read_id"]])
            assert not err and [v["ref"] for v in trail["visits"]] == [refs[0]]
            assert all(ref not in json.dumps(trail) for ref in refs[1:])
            err, live = await call(client, "amemo_explorer_view", panel=panel)
            assert not err and [v["ref"] for v in live["visits"]] == [refs[0]]
    sync(main)


# --- amemo_hook: хуки плагина идут через сервер MCP ---

def test_hook_tool_starts_the_session_once_and_lists_opened_records_after_compaction(env, base):
    from amemo.agents import hook_tool, hooks

    async def main():
        async with connect(env) as client:
            err, first = await call(client, "amemo_hook", event="UserPromptSubmit", session_id="s-1", prompt="zzz")
            assert not err and hooks.REMINDER[0] in first["hookSpecificOutput"]["additionalContext"]
            err, again = await call(client, "amemo_hook", event="UserPromptSubmit", session_id="s-1", prompt="zzz")
            assert not err and again == {}

            _, found = await call(client, "amemo_search", query="кронштейн")
            _, got = await call(client, "amemo_get", refs=[found["items"][0]["ref"]])
            opened = got["records"][0]["ref"]
            err, after = await call(client, "amemo_hook", event="SessionStart", session_id="s-1", source="compact")
            context = after["hookSpecificOutput"]["additionalContext"]
            assert not err and opened in context and hook_tool.COMPACTED in context

            err, unknown = await call(client, "amemo_hook", event="PreCompact", session_id="s-1")
            assert not err and unknown == {}
    sync(main)


def test_one_closed_crystal_does_not_silence_the_hook_of_the_plugin(env, kb, tmp_path):
    """Закрытый кристалл отказывал хуку целиком, а ссылка на невидимую запись в словах человека роняла его."""
    from amemo.agents import hooks
    from test_hooks import HIDDEN, git_folder, hidden_base

    refs, _closed = hidden_base(kb)

    async def main():
        async with connect(env) as client:
            err, start = await call(client, "amemo_hook", event="SessionStart", session_id="s-1", source="startup",
                                    cwd=str(git_folder(tmp_path, "alpha")))
            assert not err, start
            said = start["hookSpecificOutput"]["additionalContext"]
            assert hooks.REMINDER[0] in said and refs["@open"] in said
            assert not [why for why in HIDDEN if refs[f"@{why}"] in said]
            err, hint = await call(client, "amemo_hook", event="UserPromptSubmit", session_id="s-1",
                                   prompt=f"Сравни {refs['@private']} с ВН-70")
            assert not err and refs["@open"] in hint["hookSpecificOutput"]["additionalContext"], hint
            err, silent = await call(client, "amemo_hook", event="UserPromptSubmit", session_id="s-1",
                                     prompt=f"Открой {refs['@private']}, марка ВН-73")
            assert not err and silent == {}, silent
    sync(main)


def test_hook_tool_answer_is_one_text_block_with_the_hook_json(env, base):
    async def main():
        async with connect(env) as client:
            result = await client.call_tool("amemo_hook", {"event": "UserPromptSubmit", "session_id": "s-2",
                                                           "prompt": "zzz"})
            assert len(result.content) == 1 and result.content[0].type == "text"
            assert json.loads(result.content[0].text) == result.structured_content
    sync(main)


def test_server_serves_skills_and_commands_for_a_thin_plugin(http):
    """Тонкий плагин: навыки — расширением MCP Skills (skill://…), команды — подсказками MCP (amemo/service/mcp_skills.py)."""
    from amemo.agents import install, platforms
    from amemo.service import mcp_skills

    client = http()
    opened = client.mcp(INIT)
    assert opened.status_code == 200, opened.text
    sid = opened.headers["mcp-session-id"]
    client.mcp({"jsonrpc": "2.0", "method": "notifications/initialized"}, session=sid)

    def rpc(method, **params):
        body = client.mcp({"jsonrpc": "2.0", "id": 7, "method": method, "params": params}, session=sid).json()
        assert "result" in body, body
        return body["result"]

    listed = rpc("skills/list")
    assert [s["uri"] for s in listed["skills"]] == [f"skill://{name}/SKILL.md" for name in platforms.SKILLS]
    answer = next(s for s in listed["skills"] if s["frontmatter"]["name"] == "amemo-answer")
    assert answer["resources"][0]["digest"].startswith("sha256:") and answer["frontmatter"]["description"]
    assert rpc("skills/get", uri="skill://amemo-answer/SKILL.md")["skill"] == answer
    unknown = client.mcp({"jsonrpc": "2.0", "id": 8, "method": "skills/get", "params": {"uri": "skill://x/SKILL.md"}},
                         session=sid).json()
    assert unknown["error"]["code"] == -32602
    content, = rpc("resources/read", uri="skill://amemo-answer/SKILL.md")["contents"]
    assert content["mimeType"] == "text/markdown" and content["text"] == install.skill_text("amemo-answer")

    prompts = {p["name"]: p for p in rpc("prompts/list")["prompts"]}
    assert set(prompts) == set(mcp_skills.command_texts()) >= {"search", "remember", "status", "verify"}
    assert prompts["search"]["description"] == "Search amemo memory and answer with sources"
    message, = rpc("prompts/get", name="search", arguments={"arguments": "кронштейн"})["messages"]
    text = message["content"]["text"]
    assert "for: кронштейн" in text and not text.startswith("---") and "$ARGUMENTS" not in text


def test_skills_extension_is_declared_to_a_2026_client(env, kb):
    """The Skills extension is a 2026-07-28 capability: a client of that revision sees it in the server's capabilities
    (a legacy initialize does not carry extensions, so it is checked through the SDK client)."""
    async def main():
        async with connect(env) as client:
            extensions = client.server_capabilities.extensions or {}
            assert "io.modelcontextprotocol/skills" in extensions
            prompts = {p.name for p in (await client.list_prompts()).prompts}
            assert {"search", "remember"} <= prompts
    sync(main)


def test_connections_log_skips_probes_and_keeps_the_client_name(env, kb, monkeypatch):
    """«Проверить» (AMEMO_PROBE) is not a call of the program; a real call is noted with the MCP client's name."""
    from amemo.agents import seen

    state = settings.load(env).state
    seen.forget()
    monkeypatch.setenv(seen.PROBE_ENV, "1")

    async def search():
        async with connect(env) as client:
            error, _ = await call(client, "amemo_search", query="кронштейн")
            assert not error

    sync(search)
    assert not any(k.startswith(AGENT) for k in seen.read(state))
    monkeypatch.delenv(seen.PROBE_ENV)
    seen.forget()
    sync(search)
    keys = [k for k in seen.read(state) if k.startswith(AGENT)]
    assert len(keys) == 1 and "@" in keys[0]          # the SDK client sends its clientInfo name


def test_connections_log_tells_wsl_from_this_computer(http, tmp_path):
    """The place travels in the header of the plugin and of amemo mcp --place, and lands in the journal."""
    from amemo.agents import seen

    seen.forget()
    client = http()
    for name in ("Debian", "*"):
        said = {"X-Amemo-Agent": "model:codex", "X-Amemo-Place": f"wsl:{name}"}
        assert not _tool(client, _open(client, **said), "amemo_search", {"query": "кронштейн"}, **said)["isError"]
    assert [seen.parts(k)[2] for k in seen.read(tmp_path / "state")] == ["wsl:Debian", None]


def test_what_a_refused_submit_asks_of_the_person_reaches_them(env, kb, store, docs):
    """programs-0: the file request and the proposals of a checked card were rolled back with the refusal."""
    from amemo import check
    from amemo.check import Proposal
    made = check.submit(kb, store, docs, [Proposal("atom", {"kind": "document", "label": {"ru": "x"},
                                                            "bib": {"type": "book", "title": "Метеостанции"}})],
                        agent=PERSON)
    card = made.records[0]["record_id"]
    kb.execute("UPDATE atom SET status = 'verified' WHERE id = %s", (card,))
    n = kb.execute("SELECT n FROM atom_current WHERE atom_id = %s", (card,)).fetchone()[0]

    async def main():
        async with connect(env) as client:
            source = {"path": "/home/ann/Загрузки/статья.pdf", "selectors": [{"type": "page", "value": "1"}],
                      "quote": "Кронштейн крепится к закладной"}
            err, done = await call(client, "amemo_submit", proposals=[{"target": "atom", "payload": fact(
                sources=[source])}])
            assert err and done["code"] == "check_rejected"
            err, done = await call(client, "amemo_submit", proposals=[{
                "target": "atom", "record_id": str(card), "base_revision": n,
                "payload": {"kind": "document", "bib": {"edition": "2"}}}])
            assert err and done["code"] == "check_rejected"
    sync(main)
    assert kb.execute("SELECT path FROM file_request WHERE state = 'open'").fetchall() == [
        ("/home/ann/Загрузки/статья.pdf",)]
    assert kb.execute("SELECT fields FROM card_proposal WHERE atom_id = %s AND state = 'open'",
                      (card,)).fetchone()[0]["edition"]["value"] == "2"
