"""One abortable model turn on the person's draft. No program, network or speech recognition in these tests."""
import json
import threading
import uuid
from types import SimpleNamespace

import anyio
import pytest

import contract
from amemo import crystals, oauth, rights, sync
from amemo.agents import chat, own_model, providers, spoken
from amemo.catalyst import resources, spending
from amemo.maintenance import executors, runner
from amemo.service import http_spoken
from test_rights import choose, note, server_crystal
from versions_support import snapshot, write

V1 = "/api/v1"
PATH = "/records/{ref}/spoken"
BODY = {"order": "Unpublished order", "title": "Unsaved title", "text": "😀 12 m in draft only",
        "selection": [3, 5], "language": "en"}
ANSWER = '{"edits":[{"before":"12","after":"14"}]}'


def path(record):
    return V1 + PATH.format(ref=f"atm:{record}")


@pytest.fixture
def page(serve, monkeypatch):
    monkeypatch.setattr(sync, "exchange_all", lambda *args, **kw: True)
    monkeypatch.setattr(executors, "available", lambda *args, **kw: None)
    monkeypatch.setattr(executors, "spawn", lambda *args, **kw: pytest.fail("unexpected program"))
    monkeypatch.setattr(own_model, "_request", lambda *args, **kw: pytest.fail("unexpected model address"))
    monkeypatch.setenv(runner.ENV["linker"], "codex:gpt-5.4")
    client = serve(page=True)
    assert client.get(V1 + "/session").json()["owner"]
    return client


def test_the_page_supplies_the_text_and_only_the_cost_remains(page, pg, monkeypatch, caplog):
    record = write(pg, note("Stored words"))
    saved = snapshot(pg, record)
    calls = []

    def answer(client, model, prompt, env, *, effort, cancel, **kw):
        assert not cancel.is_set() and not kw.get("own")
        calls.append((client, model, effort, prompt))
        usage = executors.Usage(input=19, output=7)
        spending.note(client, model, spending.now(), executors.Result("done", None, usage=usage), effort=effort)
        return ANSWER

    monkeypatch.setattr(providers, "efforts", lambda *args: ["high", "low", "minimal"])
    monkeypatch.setattr(chat, "completion", answer)
    contract.check_request(BODY, PATH, "post")
    response = page.post(path(record), json=BODY)
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    assert contract.check(response, PATH, "post") == {
        "edits": [{"before": "12", "after": "14"}], "numbers": ["12 → 14"], "negations": []}
    (client, model, effort, prompt), = calls
    assert (client, model, effort) == ("codex", "gpt-5.4", "minimal")
    assert "Stored words" not in prompt and json.loads(prompt.split("\nDATA\n")[1])["SELECTION"] == "12"
    assert snapshot(pg, record) == saved
    assert pg.execute("SELECT count(*) FROM agent_chat_turn").fetchone() == (0,)
    assert pg.execute("SELECT purpose, asked, input, output, ref, items FROM model_run").fetchall() == [
        ("spoken", True, 19, 7, None, None)]
    report = contract.check(page.get(V1 + "/catalyst/usage"), "/catalyst/usage")
    assert report["purposes"] == [{"purpose": "spoken", "runs": 1, "tokens": 26, "partial": False}]
    journal = pg.execute("SELECT model_run::text FROM model_run").fetchone()[0]
    for word in ("draft only", BODY["order"], BODY["title"]):
        assert word in prompt and word not in journal + str(report) + caplog.text


def test_own_panel_model_takes_the_turn_instead_of_the_background_agent(page, pg, monkeypatch):
    record = write(pg, note())
    pg.execute("INSERT INTO own_model (address, secret, name, result, checked_at) "
               "VALUES ('https://model.example/v1', '', 'panel', 'no_search', now())")
    asked = []

    def answer(model, prompt, cancel):
        asked.append((model.name, model.address))
        assert not cancel.is_set()
        return "unclear"

    monkeypatch.setattr(own_model, "answer", answer)
    assert page.post(path(record), json=BODY).json() == {"edits": [], "numbers": [], "negations": []}
    assert asked == [("panel", "https://model.example/v1")]


def test_refusals_precede_the_model_and_never_repeat_the_draft(page, pg, serve, monkeypatch, caplog):
    record = write(pg, note())
    monkeypatch.setattr(chat, "completion", lambda *args, **kw: pytest.fail("unexpected model call"))

    def refused(status, code, *, client=page, target=record, fields=None, headers=None):
        response = client.post(path(target), json={**BODY, **(fields or {})}, headers=headers)
        assert response.status_code == status and contract.check(response, PATH, "post")["code"] == code
        assert all(w not in response.text + caplog.text for w in ("draft only", BODY["order"], BODY["title"]))

    refused(403, "person_required", client=serve())
    refused(403, "bad_origin", headers={"Origin": "https://foreign.example"})
    refused(403, "person_required", headers={"X-Amemo-Agent": "model:codex"})
    refused(403, "forbidden", headers={"Authorization": "Bearer " + oauth.KEY_PREFIX + "A" * 43})
    refused(404, "not_found", target=uuid.uuid4())
    refused(422, "private_text", fields={"text": "< private >draft only"})
    refused(422, "private_text", fields={"title": "Unsaved title<private>"})
    refused(422, "spoken_too_long", fields={"text": "a" * (spoken.TEXT + 1)})
    refused(400, "bad_request", fields={"selection": [1, 5]})
    refused(403, "catalyst_denied", target=write(pg, note("Hidden", scope={"visibility": "private"})))
    with monkeypatch.context() as patch:
        patch.delenv(runner.ENV["linker"])
        refused(409, "agent_not_connected")
    owner = resources.owner_of(pg, "person:ann")
    resources.settings(pg, owner)
    pg.execute("""UPDATE catalyst_settings SET policy = '{"runs": 0}' WHERE owner = %s""", (owner,))
    refused(429, "runs_limit")
    choose(pg, "catalyst", "deny", crystal=crystals.main_id(pg))
    refused(403, "catalyst_denied")
    assert pg.execute("SELECT count(*) FROM model_run").fetchone() == (0,)


def test_the_person_must_be_a_writer_in_the_cloud_but_catalyst_may_only_read(page, pg, monkeypatch):
    crystal = server_crystal(pg, "lab")
    with sync.applying(pg, crystal):
        record = write(pg, note(), crystal=crystal)
    assert crystal not in rights.of(pg, "person:ann").writable
    calls = []

    def answer(*args, **kw):
        calls.append(True)
        if len(calls) == 2:
            choose(pg, "catalyst", "deny", crystal=crystal)     # the person closed access during the turn
        return ANSWER

    monkeypatch.setattr(chat, "completion", answer)
    assert page.post(path(record), json=BODY).json()["numbers"] == ["12 → 14"]
    pg.execute("UPDATE remote SET role = 'reader' WHERE crystal = %s", (crystal,))
    assert page.post(path(record), json=BODY).json()["code"] == "record_read_only"
    pg.execute("UPDATE remote SET role = 'member' WHERE crystal = %s", (crystal,))
    for _ in range(2):
        assert page.post(path(record), json=BODY).json()["code"] == "catalyst_denied"
    assert calls == [True, True]


def test_program_refusals_keep_the_same_code_before_and_after_start(page, pg, monkeypatch):
    record = write(pg, note())
    calls = []

    def fail(client, model, prompt, *args, **kw):
        calls.append(reason)
        raise chat.ChatError(503, reason, prompt)

    monkeypatch.setattr(chat, "completion", fail)
    for reason, code in (("executor_missing", "agent_missing"), ("auth_required", "agent_signed_out"),
                         ("model_unavailable", "agent_model_unavailable"), ("executor_incompatible", "agent_failed"),
                         ("timeout", "agent_failed")):
        calls.clear()
        for problem in (reason, None):
            monkeypatch.setattr(executors, "available", lambda *args, **kw: problem)
            response = page.post(path(record), json=BODY)
            assert response.status_code == 503 and response.json()["code"] == code
            assert BODY["order"] not in response.text
            assert calls == ([] if problem else [reason])


@pytest.mark.parametrize("reason", ["usage_limit", "agent_failed"])
def test_a_client_diagnostic_cannot_repeat_the_prompt(page, pg, monkeypatch, caplog, reason):
    record = write(pg, note())

    def fail(client, model, prompt, *args, **kw):
        if reason == "agent_failed":
            raise RuntimeError(prompt)
        raise chat.ChatError(503, "usage_limit", prompt, client_output=prompt)

    monkeypatch.setattr(chat, "completion", fail)
    response = page.post(path(record), json=BODY)
    assert response.status_code == 503 and response.json()["code"] == reason
    assert all(w not in response.text + caplog.text for w in ("draft only", BODY["order"], BODY["title"]))


def test_aborting_the_post_stops_the_worker_before_returning(monkeypatch):
    running, ended = threading.Event(), threading.Event()

    async def call(request, work):
        return await anyio.to_thread.run_sync(work, None)

    async def receive():
        assert await anyio.to_thread.run_sync(running.wait, 2)
        return {"type": "http.disconnect"}

    def work(conn, cancel):
        running.set()
        assert cancel.wait(2)
        ended.set()

    monkeypatch.setattr(http_spoken, "_call", call)
    anyio.run(http_spoken._until_closed, SimpleNamespace(receive=receive), work)
    assert ended.is_set()
