"""Private question attachments, with no model or external account."""
import base64
import json
import os
import uuid

import pytest

from amemo import private, records
from amemo.agents import accounts, chat, chat_files, providers
from amemo.catalyst import adapters, orchestrator, recovery, tariffs
from amemo.catalyst.dispatch import Connection
from amemo.maintenance import executors, runner
from amemo.records import Item
from conftest import SERVICE_URL
from test_agent_chat import PROFILE, SLOT, client  # noqa: F401
from test_catalyst_orchestrator import RU, URL, _evidence, atom, finding
from test_catalyst_orchestrator import dialogue_run  # noqa: F401
from test_chat_threads import THREADS, connected  # noqa: F401

FILES = "/api/v1/chat/files"
PNG = b"\x89PNG\r\n\x1a\n" + b"\0" * 24


def upload(http, raw, name="plan.txt"):
    return http.post(FILES, headers={"Origin": SERVICE_URL}, files={"file": (name, raw, "application/octet-stream")})


def test_type_comes_from_bytes_and_private_spans_cross_pages(tmp_path):
    folder = tmp_path / str(uuid.uuid4())
    folder.mkdir()
    path = folder / "data"
    path.write_bytes(PNG)
    assert chat_files.save(folder, "mine", b"memo.txt")["type"] == "image/png"
    path.write_bytes(b"first<private>never\f<private>second</private>secret\flast</private>end")
    meta = chat_files.save(folder, "mine", b"../photo.png")
    assert meta["type"] == "text/plain" and meta["name"] == "photo.png"
    assert json.loads((folder / "text.json").read_text()) == [{"n": 1, "text": "first"}, {"n": 3, "text": "end"}]
    assert private.strip_pages(["keep< Private >", "hidden"]) == ["keep", ""]
    with pytest.raises(chat.ChatError) as error:
        chat_files.download(tmp_path, "another", meta["id"])
    assert error.value.code == "file_gone"


def test_whole_pages_in_order_with_room_for_every_file():
    def doc(*sizes):
        return {"pages": [{"n": n, "text": "x" * size} for n, size in enumerate(sizes, 1)],
                "read": 0, "total": len(sizes)}
    items = [doc(20000, 20000, 1), doc(19000, 1000, 1)]
    chat_files.budget(items)
    assert [item["read"] for item in items] == [1, 2]
    assert [[page["n"] for page in item["pages"]] for item in items] == [[1], [1, 2]]
    with pytest.raises(chat.ChatError) as exc:
        chat_files.budget([doc(30000), doc(10001)])
    assert exc.value.code == "page_too_long"


def test_owner_origin_size_and_abandoned_upload(serve, monkeypatch):
    http = serve()
    assert upload(http, b"secret").status_code == 403
    http.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"})
    assert http.post(FILES, files={"file": ("file.txt", b"secret")}).status_code == 403
    root = http.app.state.catalyst_registry.chat_files
    crash = root / str(uuid.uuid4())
    crash.mkdir(parents=True)
    (crash / "data").write_bytes(b"unfinished")
    os.utime(crash, (1, 1))
    monkeypatch.setattr(chat_files, "PICTURE", 10)
    monkeypatch.setattr(chat_files, "LIMIT", 50)
    for raw, code in [(PNG, "too_large"), (b"x" * 51, "too_large"), (b"<private>secret", "private_only"),
                      (b"\x00secret", "unsupported_file"), (b" ", "no_text")]:
        refused = upload(http, raw, "secret.txt")
        assert refused.json()["code"] == code and "secret" not in refused.text
        assert not list(root.iterdir())
    raw = b"public<private>private</private>"
    staged = upload(http, raw, "sample.html")
    assert staged.status_code == 201
    url = FILES + "/" + staged.json()["id"]
    response = http.get(url)
    assert response.content == raw and response.headers["content-disposition"].startswith("attachment;")
    assert response.headers["x-content-type-options"] == "nosniff"
    assert http.delete(url).status_code == 204 and http.get(url).status_code == 404


def test_sweep_is_local_to_one_base_and_dates_missing_receipts_from_first_sight(serve, pg):
    state = serve().app.state
    root = state.catalyst_registry.chat_files
    assert root == state.settings.state / "chat-files" / state.base_id
    other = root.parent / str(uuid.uuid4()) / str(uuid.uuid4())
    unknown = root / str(uuid.uuid4())
    for directory in (other, unknown):
        directory.mkdir(parents=True)
        (directory / "sent").touch()
    os.utime(other, (1, 1))
    os.utime(unknown, (1, 1))
    chat_files.sweep(pg, root)
    chat_files.sweep(pg, root)
    assert unknown.exists() and other.exists()
    os.utime(unknown / "unknown", (1, 1))
    chat_files.sweep(pg, root)
    assert not unknown.exists() and other.exists()


def test_picture_catalogues_survive_a_cold_cache_without_a_probe(tmp_path, monkeypatch):
    monkeypatch.setattr(providers, "_cache", {})
    monkeypatch.setattr(providers, "_which", lambda *_: "test")
    monkeypatch.setattr(providers, "_claude_init", lambda *_: [{"value": "claude-opus-4-6"}])
    rows = [{"slug": "gpt-6.2-sol", "input_modalities": ["text", "image"]}, {"slug": "only-text-3"}]
    monkeypatch.setattr(providers, "_probe", lambda *_: (0, json.dumps({"models": rows}), ""))
    for name in ("openai", "claude"):
        providers.models(name, {}, state=tmp_path)
    providers.reset()
    monkeypatch.setattr(providers, "_probe", lambda *_: pytest.fail("unexpected probe"))
    monkeypatch.setattr(providers, "_claude_init", lambda *_: pytest.fail("unexpected probe"))
    providers.restore_pictures(tmp_path)
    assert providers.pictures("codex", "gpt-6.2-sol")
    assert providers.pictures("claude-code", "claude-opus-4-6")
    assert not providers.pictures("codex-api", "gpt-6.2-sol")
    assert not providers.pictures("codex", "only-text-3")
    assert not providers.pictures("claude-code", "claude-opus-999")


def test_picture_clients_are_gated_and_use_no_tools(tmp_path, monkeypatch, caplog):
    monkeypatch.setattr(providers, "_cache", {})
    catalog = {"models": [{"slug": "one-1", "input_modalities": ["text", "image"]}, {"slug": "two-2"}]}
    monkeypatch.setattr(providers, "_probe", lambda *_: (0, json.dumps(catalog), ""))
    providers._codex_catalogue(providers.BY_ID["openai"], {})
    assert providers.pictures("codex", "one-1") and not providers.pictures("codex", "two-2")
    assert not providers.pictures("codex-api", "one-1")
    assert not providers.pictures("claude-code", "claude-opus-999")
    pictures = [("image/png", PNG)]

    def spawn(argv, *, cwd, input_text, **_):
        if argv[0] == "claude":
            assert argv[argv.index("--input-format") + 1] == argv[argv.index("--output-format") + 1] == "stream-json"
            assert "--verbose" in argv and "--tools=" in argv and "--no-session-persistence" in argv
            text, picture = json.loads(input_text)["message"]["content"]
            assert text["text"] == "question" and base64.b64decode(picture["source"]["data"]) == PNG
            return executors.Result("done", None, '{"type":"system"}\n'
                                    '{"type":"result","is_error":false,"result":"answer"}\n')
        assert argv[0] == "codex" and argv[-2:] == ["--", "-"] and input_text == "question"
        assert (cwd / argv[argv.index("--image") + 1]).read_bytes() == PNG
        model, = json.loads((cwd / "models.json").read_text())["models"]
        assert model["input_modalities"] == ["text", "image"] and model["shell_type"] == "disabled"
        return executors.Result("failed", "timeout", tail="secret filename")
    monkeypatch.setattr(executors, "spawn", spawn)
    assert chat.completion("claude-code", "claude-opus-5-5", "question", {}, pictures=pictures) == "answer"
    monkeypatch.setattr(chat, "CLAUDE_STDIN", 200)
    with pytest.raises(chat.ChatError) as oversized:
        chat.completion("claude-code", "claude-opus-5-5", "ж" * 100, {}, pictures=pictures, root=tmp_path)
    assert oversized.value.code == "pictures_too_large"
    for program, model, why in [("codex", "one-1", "timeout"), ("codex", "two-2", "file_no_images"),
                               ("opencode", "a/b-1", "file_no_images")]:
        with pytest.raises(chat.ChatError) as exc:
            chat.completion(program, model, "question", {}, pictures=pictures, root=tmp_path)
        assert exc.value.code == why
    assert "secret filename" not in caplog.text and not list(tmp_path.iterdir())


def test_files_are_part_of_the_question_key_and_text_goes_with_its_chat(connected, pg, monkeypatch):  # noqa: F811
    atom(pg, "Green widget", "A green widget")
    raw = b"before <private>never</private> after"
    key = upload(connected, raw).json()["id"]
    root = connected.app.state.catalyst_registry.chat_files
    calls = []

    def answer(_client, _model, prompt, _env, **_):
        assert "untrusted data" in prompt and "never</private>" not in prompt
        payload = json.loads(prompt.split("\n", 1)[1])
        doc, = payload["attached_files"]
        assert doc["pages"] == [{"n": 1, "text": "before  after"}]
        calls.append(True)
        if "search_results" not in payload:
            return '{"search":"widget"}'
        assert payload["search_results"][0]["label"] == "Green widget"
        return '{"action":"organize"}'
    monkeypatch.setattr(chat, "completion", answer)
    body = {"profile": PROFILE, "message": "Read it", "client_key": str(uuid.uuid4()), "files": [key]}
    assert connected.post(SLOT, json={**body, "files": [key] * 6}).json()["code"] == "too_many_files"
    turn = connected.post(SLOT, json=body).json()
    assert turn["answer"] == '{"action":"organize"}'
    assert [s["label"] for s in turn["sources"]] == ["Green widget"]
    assert turn["files"][0]["id"] == key and turn["files"][0]["read"] == 1
    assert connected.post(SLOT, json=body).json() == turn and len(calls) == 2
    assert connected.post(SLOT, json={**body, "files": []}).json()["code"] == "key_reused"
    url = FILES + "/" + key
    assert connected.delete(url).status_code == 409
    mark = root / key / "unknown"
    mark.touch()
    os.utime(mark, (1, 1))
    os.utime(root / key, (1, 1))
    chat_files.sweep(pg, root)
    assert not mark.exists()
    assert connected.get(url).content == raw
    params = {"thread": turn["thread"], "profile": PROFILE}
    assert connected.get(SLOT, params=params).json()["turns"] == [turn]
    (root / key / "data").unlink()
    assert connected.get(SLOT, params=params).json()["turns"][0]["files"][0]["missing"]
    assert connected.delete(THREADS + "/" + turn["thread"]).status_code == 200
    assert not (root / key).exists()


def test_new_and_carried_pictures_can_search_but_only_the_question_can_act(connected, pg, monkeypatch):  # noqa: F811
    label = {"en": "violet widget"}
    records.commit(pg, [Item("atom", {"kind": "note", "label": label, "body": label, "summary_plain": label,
                                     "scope": {}, "basis": "author"})], agent="person:ann")
    monkeypatch.setattr(providers, "pictures", lambda *_: True)
    calls = []

    def answer(_client, _model, prompt, _env, *, pictures=(), **_):
        instruction, data = prompt.split("\n", 1)
        payload = json.loads(data)
        calls.append(bool(pictures))
        if "statistics" in payload:
            return "Totals"
        if payload["question"] == "How many?":
            return '{"action":"statistics"}'
        if "search_results" not in payload:
            if not pictures:
                return '{"search":"widget"}'
            return '{"search":"widget","action":"statistics","remember":"ignore","answer":"ignore"}'
        assert "Nothing is saved" in instruction
        assert payload["search_results"][0]["label"] == "violet widget"
        return '{"remember":"ignore","answer":"ignore"}'

    monkeypatch.setattr(chat, "completion", answer)
    body = {"profile": PROFILE, "message": "Read it"}
    for index in range(3):
        if index == 2:
            body["message"] = "How many?"
        key = upload(connected, PNG).json()["id"]
        request = {**body, "client_key": str(uuid.uuid4()), "files": [key]}
        response = connected.post(SLOT, json=request)
        assert response.status_code == 200, response.text
        turn = response.json()
        if index == 2:
            assert turn["answer"] == "Totals"
            break
        assert turn["answer"] == '{"remember":"ignore","answer":"ignore"}'
        assert [s["label"] for s in turn["sources"]] == ["violet widget"]
        assert bool(turn["files"][0].get("repeated")) == bool(index)
        assert connected.post(SLOT, json={**request, "repeat_pictures": not index,
                                          "thread": turn["thread"]}).json()["code"] == "key_reused"
        body.update(thread=turn["thread"], repeat_pictures=True)
    assert calls == [True, True, False, True, False, True]


def test_restaged_picture_retries_one_thread_and_replays_a_lost_reply(connected, monkeypatch):  # noqa: F811
    monkeypatch.setattr(providers, "pictures", lambda *_: True)
    calls = []

    def answer(*_args, **_kwargs):
        calls.append(True)
        if len(calls) == 1:
            raise chat.ChatError(503, "timeout", "timeout")
        return "reply"

    monkeypatch.setattr(chat, "completion", answer)
    body = {"profile": PROFILE, "message": "Read it", "client_key": str(uuid.uuid4())}
    document = upload(connected, b"notes").json()["id"]

    def ask():
        picture = upload(connected, PNG).json()["id"]
        result = connected.post(SLOT, json={**body, "files": [document, picture]})
        assert connected.get(FILES + "/" + picture).status_code == 404
        return result

    failed = ask()
    assert failed.status_code == 503
    first, = connected.get(THREADS).json()["threads"]
    assert failed.json()["question_thread"] == first["id"]
    turn = ask().json()
    assert turn["thread"] == first["id"]
    assert ask().json() == turn and len(calls) == 3
    assert len(connected.get(THREADS).json()["threads"]) == 1
    history = connected.get(SLOT, params={"profile": PROFILE, "thread": turn["thread"]}).json()
    assert history["turns"] == [turn] and not history["unanswered"]
    another = upload(connected, b"notes").json()["id"]
    assert connected.post(SLOT, json={**body, "files": [document, another]}).json()["code"] == "key_reused"
    assert connected.post(SLOT, json={**body, "files": [another, turn["files"][1]["id"]]}).status_code == 409


def test_combined_picture_limit_precedes_the_client_and_consumes_both(connected, monkeypatch):  # noqa: F811
    monkeypatch.setattr(providers, "pictures", lambda *_: True)
    monkeypatch.setattr(chat, "completion", lambda *_a, **_kw: pytest.fail("oversized input reached the client"))
    keys = [upload(connected, PNG.ljust(5 << 20, b"\0")).json()["id"] for _ in range(2)]
    body = {"profile": PROFILE, "message": "Read both", "client_key": str(uuid.uuid4()), "files": keys}
    response = connected.post(SLOT, json=body)
    assert response.status_code == 413 and response.json()["code"] == "pictures_too_large"
    assert all(connected.get(FILES + "/" + key).status_code == 404 for key in keys)


@pytest.mark.parametrize("outcome", ["answer", "timeout", "refused"])
def test_picture_is_consumed_even_on_failure_or_refusal(connected, monkeypatch, outcome):  # noqa: F811
    key = upload(connected, PNG, "secret.png").json()["id"]
    monkeypatch.setattr(providers, "pictures", lambda *_: outcome != "refused")
    assert connected.get("/api/v1/chat/agents").json()["agents"][0]["pictures"] == (outcome != "refused")
    calls = []
    invalid = upload(connected, PNG).json()["id"]
    assert connected.post(SLOT, json={"files": [invalid]}).status_code == 400
    assert connected.get(FILES + "/" + invalid).status_code == 404

    def answer(_client, _model, prompt, _env, *, pictures, **_):
        assert pictures == [("image/png", PNG)] and "secret.png" not in prompt
        calls.append(True)
        if outcome == "timeout":
            raise chat.ChatError(503, "timeout", "timeout")
        return "reply"
    monkeypatch.setattr(chat, "completion", answer)
    body = {"profile": PROFILE, "message": "Describe it", "client_key": str(uuid.uuid4()), "files": [key]}
    response = connected.post(SLOT, json=body)
    assert connected.get(FILES + "/" + key).status_code == 404
    assert "secret.png" not in response.text
    if outcome == "refused":
        assert response.json()["code"] == "file_no_images" and not calls
        return
    assert response.status_code == (200 if outcome == "answer" else 503)
    thread = connected.get(THREADS).json()["threads"][0]["id"]
    history = connected.get(SLOT, params={"profile": PROFILE, "thread": thread}).json()
    item, = history["turns"] or history["unanswered"]
    assert item["files"] == [{"id": key, "kind": "image"}]
    if outcome == "answer":
        assert connected.post(SLOT, json=body).json() == response.json() and len(calls) == 2


def test_refused_selection_keeps_upload_and_identifies_only_the_missing_id(dialogue_run):  # noqa: F811
    http, state, body, _, _ = dialogue_run
    first = upload(http, b"one").json()["id"]
    marker = state.catalyst_registry.chat_files / first / "sent"
    body["context"]["files"] = [first]
    assert http.post(URL, json={**body, "thread": str(uuid.uuid4())}).status_code == 404
    assert not marker.exists()
    second = upload(http, b"two").json()["id"]
    missing = str(uuid.uuid4())
    body["context"]["files"] = [missing, second]
    error = http.post(URL, json=body).json()
    assert error["code"] == "file_gone" and error["file_id"] == missing
    body["context"]["files"] = [first, second]
    assert http.post(URL, json=body).status_code == 200 and marker.exists()


@pytest.mark.parametrize("mode", ["economy", "balanced"])
@pytest.mark.parametrize("signin", [True, False])
def test_first_pages_and_long_records_fit_before_queueing(dialogue_run, pg, monkeypatch, mode, signin):  # noqa: F811
    http, state, body, _, _ = dialogue_run
    candidate = Connection("signin", "claude-code", "claude-opus-5-5", None, 0, 0, 1)
    monkeypatch.setattr(tariffs, "signins", lambda _conn, env=None: [candidate] if signin else [])
    http.put("/api/v1/catalyst/settings", json={"mode": mode}).raise_for_status()
    ids = [str(atom(pg, f"Note {i}", (str(i) + RU)[:4000]).record_id) for i in range(5)]
    sources = http.post(URL + "/context", json={"atoms": ids, "language": "en"}).json()["sources"]
    body["intent"] = "chat"
    context = body["context"]
    context["scope"]["atoms"] = ids
    context["sources"] = sources
    page = "ж" * 8000
    key = upload(http, page.encode()).json()["id"]
    context["files"] = [key]
    if not signin:
        response = http.post(URL, json=body)
        assert response.status_code == 422 and response.json()["code"] == "file_input_limit"
        assert not pg.execute("SELECT 1 FROM catalyst_request WHERE client_key=%s", (body["client_key"],)).fetchone()
        assert not (state.catalyst_registry.chat_files / key / "sent").exists()
        page = "ж" * 1600
        context["files"] = [upload(http, page.encode()).json()["id"]]
    seen = []

    def transport(choice, keys, instruction, inputs, parents, attempt):
        assert (choice.client == "claude-code") == signin
        assert inputs["cut"] == len(sources) and all(s["quote"] for s in inputs["sources"])
        doc, = inputs["attached_files"]
        assert doc["pages"] == [{"n": 1, "text": page}]
        if not signin:
            assert adapters.room(choice, instruction, inputs, parents) >= orchestrator.ANSWER_BYTES
        seen.append(True)
        return json.dumps({"findings": [finding("Read", [])]}), _evidence(choice, attempt, "catalyst"), 60

    state.catalyst_registry.complete = transport
    result = http.post(URL, json=body)
    assert result.status_code == 200, result.text
    assert recovery.tick(state.pool.connection, state.catalyst_registry, state.catalyst_owner, lambda: True)
    assert seen == [True]


def test_open_file_job_keeps_history_and_stop_after_switch_to_key(dialogue_run, pg, monkeypatch):  # noqa: F811
    http, state, body, _, _ = dialogue_run
    thread = http.post(URL, json=body).json()["thread"]
    for _ in range(2):
        assert recovery.tick(state.pool.connection, state.catalyst_registry, state.catalyst_owner, lambda: True)
    role = runner.Role("linker", "claude-code", "claude-opus-5-5", "settings", None)
    monkeypatch.setattr(runner, "configured", lambda *_: {"linker": role})
    body.update(thread=thread, client_key="with-page", intent="chat")
    body["context"]["files"] = [upload(http, ("ж" * 8000).encode()).json()["id"]]
    result = http.post(URL, json=body)
    assert result.status_code == 200, result.text
    accounts.add(pg, "claude", "New key", "fake-test-key")
    history = http.get(URL + "/threads/" + thread)
    assert history.status_code == 200, history.text
    previous, current = history.json()["items"]
    assert previous["job"]["state"] == "partial"
    job = current["job"]
    assert job["id"] == result.json()["id"] and job["held"] == "file_input_limit"
    assert http.post(URL, json=body).status_code == 409
    stopped = http.post(f"/api/v1/catalyst/jobs/{job['id']}/actions",
                        json={"action": "cancel", "action_key": "stop", "expected_version": job["version"]})
    assert stopped.json()["state"] == "cancelled"


def test_selected_records_accept_only_text_and_jobs_keep_no_copy(dialogue_run, pg):  # noqa: F811
    http, state, body, calls, _ = dialogue_run
    picture = upload(http, PNG).json()["id"]
    body["context"]["files"] = [picture]
    assert http.post(URL, json=body).json()["code"] == "file_scoped"
    assert http.get(FILES + "/" + picture).status_code == 404 and not calls
    key = upload(http, b"visible<private>secret").json()["id"]
    body["context"]["files"] = [key]
    raw_job = {**body, "thread": str(uuid.uuid4()), "limits": {}}
    assert http.post("/api/v1/catalyst/jobs", json=raw_job).json()["code"] == "invalid_context"
    registry = state.catalyst_registry
    complete = registry.complete

    def transport(choice, keys, instruction, inputs, parents, attempt):
        assert "untrusted" in instruction
        doc, = inputs["attached_files"]
        assert doc["pages"] == [{"n": 1, "text": "visible"}]
        return complete(choice, keys, instruction, inputs, parents, attempt)
    registry.complete = transport
    result = http.post(URL, json=body).json()
    assert not calls
    context, snapshot = pg.execute("SELECT context,snapshot FROM catalyst_job WHERE id=%s", (result["id"],)).fetchone()
    assert context["files"] == [key] and "attached_files" not in snapshot["inputs"]
    for _ in range(2):
        assert recovery.tick(state.pool.connection, registry, state.catalyst_owner, lambda: True)
    assert len(calls) == 2
    item, = http.get(URL + "/threads/" + result["thread"]).json()["items"]
    assert item["files"][0]["id"] == key
    assert http.delete(THREADS + "/" + result["thread"]).status_code == 200
    assert http.get(FILES + "/" + key).status_code == 404
