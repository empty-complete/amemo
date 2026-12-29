"""The panel's one model. Only the test server ever gets a question or a key."""
import http.server
import json
import socket
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor

import pytest

import contract
from amemo import cards_fill, db
from amemo.agents import chat, chat_followups, own_model, providers
from amemo.catalyst import spending, spending_report
from amemo.maintenance import executors, runner, runs

KEY = "provider-test-key-7263"
NAME = "local/qwen3:8b"
OWN = "/chat/own-model"
V1 = "/api/v1"


def reply(text):
    return {"choices": [{"message": {"content": text, "reasoning_content": "private thought"}},
                        {"message": {"content": "not the first one"}}],
            "usage": {"prompt_tokens": 40, "prompt_tokens_details": {"cached_tokens": 5},
                      "completion_tokens": 9, "completion_tokens_details": {"reasoning_tokens": 3}}}


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        self.respond(self.server.list_status, self.server.models)

    def do_POST(self):
        data = self.server.reply
        self.respond(self.server.status, data.pop(0) if isinstance(data, list) else data)

    def respond(self, status, data):
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        self.server.calls.append((self.path, self.headers.get("Authorization"), json.loads(body) if body else None))
        raw = data if isinstance(data, bytes) else json.dumps(data).encode()
        if self.server.mute:
            self.server.finish.wait(5)
            return
        self.send_response(status)
        if self.server.redirect:
            self.send_header("Location", self.server.redirect)
        self.send_header("Content-Length", str(len(raw) + self.server.missing))
        self.end_headers()
        try:
            self.wfile.write(raw[:1])
            self.server.reading.set()
            if self.server.slow:
                self.server.finish.wait(5)
            self.wfile.write(raw[1:])
        except OSError:
            pass


@pytest.fixture
def site():
    servers = []

    def make():
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        servers.append(server)
        server.url = f"http://127.0.0.1:{server.server_port}/api/v1"
        server.status = server.list_status = 200
        server.reply = reply('<think>thinking</think>\n{"search":"rain"}')
        server.models = {"data": [{"id": NAME}, {"id": KEY}, None]}
        server.calls = []
        server.redirect = None
        server.missing = 0
        server.slow = server.mute = False
        server.reading, server.finish = threading.Event(), threading.Event()
        threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True).start()
        return server
    yield make
    for server in servers:
        server.finish.set()
        server.shutdown()
        server.server_close()


def found(*asked):
    """What the check says of the model; the rest of its answer has a test of its own."""
    out = own_model.check(*asked)
    return {"result": out["result"], "models": out["models"]}


def test_check_asks_only_for_search_and_never_relies_on_the_list(site, caplog, monkeypatch):
    s = site()
    monkeypatch.setenv("HTTP_PROXY", "http://localhost:1")
    monkeypatch.setenv("NO_PROXY", "")
    url = s.url.replace("127.0.0.1", "localhost") + "/"
    assert found(url, KEY, NAME) == {"result": "answers", "models": [NAME]}
    auth = "Bearer " + KEY
    assert s.calls == [("/api/v1/models", auth, None),
                       ("/api/v1/chat/completions", auth, {"stream": False, "model": NAME,
                                                           "messages": [{"role": "user", "content": own_model.PROBE}]})]
    s.list_status = 403
    s.reply = reply('```json\n{"search": "rain"}\n```')
    assert found(url, "", NAME) == {"result": "answers", "models": []}
    assert [c[1] for c in s.calls[-2:]] == [None, None]
    for status, text, code in ((200, "I do not know", "no_search"), (200, '{"search":""}', "no_search"),
                               (502, KEY, "silent"), (401, KEY, "key_refused"), (403, KEY, "key_refused"),
                               (404, KEY, "no_model"), (200, KEY, "no_search")):
        s.status, s.reply = status, reply(text)
        assert found(url, KEY, NAME) == {"result": code, "models": []}
    assert KEY not in caplog.text
    assert KEY not in repr(own_model.Model(url, KEY, NAME))


def test_without_a_name_the_first_model_of_this_computer_is_tried_and_sizes_are_told(site, monkeypatch):
    s = site()
    rows = [{"id": "nomic-embed-text"}, {"id": NAME}, {"id": "phi-4-mini"}]
    s.models = {"data": rows, "models": [{"name": NAME, "size": 9_300_000_000}, {"name": "phi-4-mini", "size": "2 GB"},
                                         {"name": "gone", "size": 1}, None]}
    names = [m["id"] for m in rows]
    out = own_model.check(s.url, "", "")
    assert out.pop("seconds") > 0
    assert out == {"result": "answers", "models": names, "sizes": {}, "name": NAME}
    assert [c[0] for c in s.calls] == ["/api/v1/models", "/api/v1/chat/completions"]
    assert s.calls[-1][2]["model"] == NAME
    monkeypatch.setitem(own_model.SIZES, s.server_port, own_model.SIZES[11434])
    s.calls.clear()
    assert own_model.check(s.url, "", "phi-4-mini")["sizes"] == {NAME: 9_300_000_000}
    assert [c[0] for c in s.calls] == ["/api/v1/models", "/api/tags", "/api/v1/chat/completions"]
    # nothing to try: only the list was asked for
    for status, models, result in ((200, {"data": [{"id": "nomic-embed-text"}]}, "no_model"), (200, {}, "no_model"),
                                   (401, {}, "key_refused"), (404, {}, "silent")):
        s.list_status, s.models = status, models
        s.calls.clear()
        out = own_model.check(s.url, "", "")
        assert (out["result"], out["name"], out["seconds"]) == (result, "", None)
        assert not [c for c in s.calls if c[2]]
    # neither the list nor the answers are there: the address is wrong, not the name
    s.status = 404
    assert own_model.check(s.url, "", NAME)["result"] == "silent"
    with pytest.raises(chat.ChatError) as err:
        own_model.check("https://models.example/v1", "", "")
    assert err.value.code == "own_name_invalid"


def test_missing_model_messages_are_recognized_but_never_repeated(site, caplog):
    s = site()
    for status, message, result in ((400, "x is not a valid model ID", "no_model"),
                                    (422, "Model x does not exist", "no_model"),
                                    (400, "MODEL x NOT FOUND", "no_model"),
                                    (422, "Invalid request", "silent")):
        s.status, s.reply = status, {"error": {"code": status, "message": f"{message} ({KEY})"}}
        assert found(s.url, KEY, NAME) == {"result": result, "models": [NAME]}
        with pytest.raises(chat.ChatError) as err:
            own_model.answer(own_model.Model(s.url, KEY, NAME), "hello")
        assert err.value.code == "own_" + result
        assert KEY not in str(err.value) and message not in str(err.value)
        assert KEY not in caplog.text and message not in caplog.text


def test_thoughts_never_reach_the_answer_and_a_familiar_name_has_no_known_price(site, pg):
    db.prepare(pg)
    s = site()
    s.reply = reply("  <think>\nprivate thought\n</think>\n <think>more</think> The answer. ")
    with spending.journal(pg, asked=True, purpose="answer"):
        assert own_model.answer(own_model.Model(s.url, KEY, "gpt-5.4"), "one question") == "The answer."
    assert s.calls[0][2]["messages"] == [{"role": "user", "content": "one question"}]
    rows = pg.execute("SELECT client, input, cache_read, output, reasoning, weight, cost_micros FROM model_run")
    assert rows.fetchall() == [("own", 35, 5, 9, 3, None, None)]
    report = spending_report.report(pg)
    assert report["tokens"] == 49 and report["money"]["partial"]


def test_refused_or_unreachable_checks_leave_weekly_totals_complete(site, pg):
    db.prepare(pg)
    s, checks = site(), own_model.Checks()
    body = {"address": s.url, "key": KEY, "name": NAME}
    for status, result in ((401, "key_refused"), (404, "no_model")):
        s.status = status
        assert checks.test(pg, body)["result"] == result
    with socket.socket() as closed:
        closed.bind(("127.0.0.1", 0))  # keep the port reserved without listening
        url = f"http://127.0.0.1:{closed.getsockname()[1]}/v1"
        assert checks.test(pg, {**body, "address": url})["result"] == "silent"
    report = spending_report.report(pg)
    assert report["runs"] == 0 and report["partial"] is False and report["money"] is None


def test_a_request_without_any_answer_in_time_counts_as_an_unmeasured_run(site, pg, monkeypatch):
    db.prepare(pg)
    s = site()
    s.mute = True
    monkeypatch.setattr(own_model, "HERE", 0.5)
    with spending.journal(pg, asked=True, purpose="answer"), pytest.raises(chat.ChatError) as err:
        own_model.answer(own_model.Model(s.url, KEY, NAME), "hello")
    assert err.value.code == "own_silent" and len(s.calls) == 1
    report = spending_report.report(pg)
    assert report["runs"] == 1 and report["partial"] is True


def test_answers_mask_echoed_keys_but_keep_short_placeholders(site, caplog):
    s = site()
    assert own_model.Model("https://ollama.example/v1", "ollama", NAME).host == "ollama.example"
    s.models = {"data": [{"id": NAME}]}
    assert own_model.check(s.url, "local", NAME)["models"] == [NAME]
    for key in ("ollama", "EMPTY"):
        s.reply = reply(f"Use {key} here.")
        assert own_model.answer(own_model.Model(s.url, key, NAME), "hello") == f"Use {key} here."
    for key in ("12347263", KEY):
        s.reply = reply(f"Use {key} here, or remove {key}.")
        assert own_model.answer(own_model.Model(s.url, key, NAME), "hello") == "Use …7263 here, or remove …7263."
        assert key not in caplog.text
        with pytest.raises(chat.ChatError):
            own_model.Model(s.url, key, "local/" + key)
        with pytest.raises(chat.ChatError):
            own_model.Model(s.url + "/" + key, key, NAME)


def test_broken_empty_oversized_and_redirected_answers_never_repeat_the_key(site, monkeypatch, caplog):
    s, other = site(), site()
    model = own_model.Model(s.url, KEY, NAME)
    monkeypatch.setattr(own_model, "ANSWER_BYTES", 512)
    for data, missing in ((b"{", 0), (reply("abc"), 7), (reply("x" * 513), 0),
                          (reply("<think>finished</think> <think>unfinished"), 0), ({"choices": []}, 0)):
        s.reply, s.missing = data, missing
        with pytest.raises(chat.ChatError) as err:
            own_model.answer(model, "hello")
        assert err.value.code == "own_silent" and KEY not in str(err.value)
    s.redirect = other.url.replace("127.0.0.1", "localhost")
    s.status = s.list_status = 307
    assert found(s.url, KEY, NAME) == {"result": "silent", "models": []}
    assert not other.calls and KEY not in caplog.text


def test_stop_interrupts_a_read_before_the_rest_of_the_body_arrives(site):
    s = site()
    s.slow = True
    cancel = threading.Event()
    with ThreadPoolExecutor(1) as pool:
        future = pool.submit(own_model.answer, own_model.Model(s.url, "", NAME), "hello", cancel)
        try:
            assert s.reading.wait(2)
            cancel.set()
            with pytest.raises(chat.ChatError) as err:
                future.result(timeout=1.5)
            assert err.value.code == "cancelled"
        finally:
            s.finish.set()


@pytest.mark.parametrize("stage", ["dns", "connect"])
def test_stop_interrupts_lookup_or_first_connection_without_trying_another_address(stage, monkeypatch):
    entered, finish, cancel = threading.Event(), threading.Event(), threading.Event()
    tried = []

    def stall():
        entered.set()
        finish.wait(5)

    def lookup(host, port, **_):
        if stage == "dns":
            stall()
        return [(socket.AF_INET, socket.SOCK_STREAM, 0, "", (ip, port)) for ip in ("93.184.216.34", "8.8.8.8")]

    def connect(sock, address):
        tried.append(address)
        if stage == "connect":
            stall()
        raise OSError

    monkeypatch.setattr(socket, "getaddrinfo", lookup)
    monkeypatch.setattr(socket.socket, "connect", connect)
    with ThreadPoolExecutor(1) as pool:
        model = own_model.Model("https://model.example/v1", KEY, NAME)
        future = pool.submit(own_model.answer, model, "hello", cancel)
        try:
            assert entered.wait(2)
            cancel.set()
            with pytest.raises(chat.ChatError) as err:
                future.result(timeout=1.5)
            assert err.value.code == "cancelled"
            assert tried == ([] if stage == "dns" else [("93.184.216.34", 443)])
        finally:
            finish.set()


def test_stop_interrupts_a_tls_handshake():
    cancel = threading.Event()
    with socket.socket() as listener, ThreadPoolExecutor(1) as pool:
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        listener.settimeout(3)
        model = own_model.Model(f"https://127.0.0.1:{listener.getsockname()[1]}/v1", KEY, NAME)
        future = pool.submit(own_model.answer, model, "hello", cancel)
        with listener.accept()[0] as peer:
            peer.settimeout(3)
            assert peer.recv(1)  # TLS started, but the server gives no answer
            cancel.set()
            with pytest.raises(chat.ChatError) as err:
                future.result(timeout=1.5)
            assert err.value.code == "cancelled"


def test_address_rules_and_deadlines():
    for host in ("127.0.0.1", "localhost", "[::1]"):
        assert own_model.Model(f"http://{host}:11434/v1", "", NAME).timeout == 300
    assert own_model.Model("https://models.example/api/v1", "", NAME).timeout == 90
    for url in ("http://example.org", "http://127.0.0.2", "http://[::1]bad", "https://user:token@host",
                "https://@host", "https://host/path?", "https://host?x", "https://host/#", "https://host#x",
                "https://host:0", "file:///v1", "http://", "https://[::1", "https://host\n/path"):
        with pytest.raises(chat.ChatError):
            own_model.Model(url, "", NAME)
    with pytest.raises(chat.ChatError):
        own_model.Model("https://models.example", KEY + "\r\nAnother: header", NAME)


def test_one_private_address_refuses_the_name_and_a_good_one_is_pinned(monkeypatch):
    addresses, tried = ["93.184.216.34", "10.0.0.1"], []

    def lookup(host, port, **_):
        assert host == "model.example"
        return [(socket.AF_INET, socket.SOCK_STREAM, 0, "", (ip, port)) for ip in addresses]

    def connect(sock, address):
        tried.append(address)
        raise OSError

    monkeypatch.setattr(socket, "getaddrinfo", lookup)
    monkeypatch.setattr(socket.socket, "connect", connect)
    model = own_model.Model("https://model.example/v1", KEY, NAME)
    with pytest.raises(chat.ChatError) as err:
        own_model.answer(model, "hello")
    assert err.value.code == "address_private" and tried == []
    addresses.pop()
    with pytest.raises(chat.ChatError) as err:
        own_model.answer(model, "hello")
    assert err.value.code == "own_silent" and tried == [("93.184.216.34", 443)]


def test_panel_selection_preserves_default_and_environment_roles_without_connecting_cards(site, pg, monkeypatch):
    db.prepare(pg)
    monkeypatch.setattr(executors, "available", lambda *_, **kw: None)
    monkeypatch.delenv(runner.ENV["linker"], raising=False)
    runs.set_flags(pg, enabled=True, independent_review=True)
    env = {runner.ENV["linker"]: "codex:gpt-5.4"}
    both = {**env, runner.ENV["reviewer"]: "claude-code:claude-opus-5-5"}

    def background():
        return runs.state(pg), [runner.configured(pg, e) for e in ({}, env, both)]

    before = background()
    assert before[0]["linker"] is None and before[1][0]["linker"].source == "default"
    assert before[1][1]["reviewer"].source == "default"
    checks = own_model.Checks()
    body = {"address": site().url, "name": NAME}
    checks.test(pg, body)
    assert background() == before
    checks.save(pg, body)
    assert background() == before
    with pytest.raises(cards_fill.Refused) as err:
        cards_fill.model(pg)
    assert err.value.code == "agent_not_connected"
    chat.configure(pg, "linker", "own:" + NAME, both)
    assert background() == before
    checks.remove(pg)
    assert background() == before


def test_own_answers_do_not_change_the_saved_background_or_reviewer(site, pg, monkeypatch):
    db.prepare(pg)
    monkeypatch.setattr(executors, "available", lambda *_, **kw: None)
    s, checks = site(), own_model.Checks()
    body = {"address": s.url, "name": NAME}
    checks.test(pg, body)
    checks.save(pg, body)
    assert not runs.state(pg)["enabled"]
    assert not providers.pictures("own", NAME)
    with pytest.raises(chat.ChatError) as err:
        chat.completion("own", NAME, "question", {}, pictures=[("image/png", b"picture")])
    assert err.value.code == "file_no_images"
    chat.configure(pg, "linker", "codex:gpt-5.4", {}, "low")
    assert not own_model.read(pg)["model"]["active"]
    before, state = runner.configured(pg, {}), runs.state(pg)
    assert before["linker"].client == "codex"
    chat.configure(pg, "linker", "own:" + NAME, {})
    with pytest.raises(chat.ChatError):
        chat.configure(pg, "reviewer", "own:" + NAME, {})
    assert runner.configured(pg, {}) == before and runs.state(pg) == state
    panel, reviewer = chat.connections(pg, {})["agents"]
    assert (panel["client"], panel["model"], panel["pictures"]) == ("own", NAME, False)
    assert reviewer["client"] == chat._agents(pg, {}, runs.state(pg))[0]["client"] == "codex"
    assert not chat_followups._write(pg, "linker", {}, "a question", "answer", {}, pytest.fail)
    assert len(s.calls) == 2
    checks.remove(pg)
    assert runner.configured(pg, {}) == before and runs.state(pg) == state
    assert chat.connections(pg, {})["agents"][0]["client"] == "codex"


def test_the_background_agent_changes_beside_an_own_model_found_without_a_name(site, pg, monkeypatch):
    db.prepare(pg)
    monkeypatch.setattr(executors, "available", lambda *_, **kw: None)
    s, checks = site(), own_model.Checks()
    assert checks.test(pg, {"address": s.url, "name": ""})["name"] == NAME
    with pytest.raises(chat.ChatError) as err:
        checks.save(pg, {"address": s.url, "name": ""})
    assert err.value.code == "own_not_checked"
    checks.save(pg, {"address": s.url, "name": NAME})
    chat.configure(pg, "linker", "codex:gpt-5.4", {}, "low", background=True)
    worker = runner.configured(pg, {})["linker"]
    assert (worker.client, worker.model, worker.effort) == ("codex", "gpt-5.4", "low")
    assert chat.connections(pg, {})["agents"][0]["client"] == "own"
    for slot, spec in (("reviewer", "codex:gpt-5.4"), ("linker", "own:" + NAME), ("linker", None)):
        with pytest.raises(chat.ChatError) as err:
            chat.configure(pg, slot, spec, {}, background=True)
        assert err.value.code == "bad_request"
    assert runner.configured(pg, {})["linker"] == worker and own_model.selected(pg).name == NAME


def test_return_to_the_environment_client_keeps_the_saved_panel_model(site, serve, pg, monkeypatch):
    managed = "codex:gpt-5.4"
    monkeypatch.setenv(runner.ENV["linker"], managed)
    monkeypatch.setattr(executors, "available", lambda *_, **kw: None)
    monkeypatch.setattr(providers, "exact", lambda *_: pytest.fail("environment choice cannot probe aliases"))
    s, client = site(), serve(page=True)
    assert client.get(V1 + "/session").json()["owner"]
    before = runs.state(pg)
    body = {"address": s.url, "key": KEY, "name": NAME}
    assert client.post(V1 + OWN + "/check", json=body).json()["result"] == "answers"
    saved = client.put(V1 + OWN, json=body).json()["model"]

    def select(profile, status=200):
        response = client.put(V1 + "/chat/agents", json={"slot": "linker", "profile": profile})
        assert response.status_code == status
        return response.json()

    beside = {"slot": "linker", "profile": managed, "background": True}
    contract.check_request(beside, "/chat/agents", "put")
    for flag, status, code in ((True, 409, "agent_managed"), ("yes", 400, "bad_request")):
        refused = client.put(V1 + "/chat/agents", json={**beside, "background": flag})
        assert (refused.status_code, refused.json()["code"]) == (status, code)
    assert client.get(V1 + OWN).json()["model"] == saved
    for profile in (managed, None):
        assert select("claude-code:opus", 409)["code"] == "agent_managed"
        assert client.get(V1 + OWN).json()["model"] == saved
        linker = select(profile)["agents"][0]
        assert linker["source"] == "env" and linker["client"] + ":" + linker["model"] == managed
        assert client.get(V1 + OWN).json()["model"] == {**saved, "active": False}
        assert select(profile, 409)["code"] == "agent_managed"
        assert select("own:" + NAME)["agents"][0]["client"] == "own"
        assert own_model.selected(pg).key == KEY and runs.state(pg) == before
    assert len(s.calls) == 2


def test_panel_activity_tracks_the_own_conversation_and_the_background_client(site, pg, monkeypatch):
    db.prepare(pg)
    monkeypatch.setattr(executors, "available", lambda *_, **kw: None)
    chat.configure(pg, "linker", "codex:gpt-5.4", {})
    checks, body = own_model.Checks(), {"address": site().url, "name": NAME}
    checks.test(pg, body)
    checks.save(pg, body)
    activity = chat.Activity()

    def status():
        return chat.connections(pg, {}, login="ann", activity=activity)["activity"]

    with runs.lease(pg, holder="test-panel") as held:
        assert held
        run = runs.start(pg, role="linker", client="codex", requested="gpt-5.4", interval_end=None)
        assert status()["state"] == "organizing"
        asking = chat.Asking("a", "t", "Hello", "ask", "own:" + NAME, "", stage="answering")
        activity.begin("ann", "linker", asking)
        assert status()["state"] == "answering"
        activity.end("ann", "linker", asking)
        runs.finish(pg, run, state="done")
        review = runs.start(pg, role="reviewer", client="codex", requested="gpt-5.4", interval_end=None)
        assert status()["state"] == "reviewing"
        runs.finish(pg, review, state="done")
    run = runs.start(pg, role="linker", client="codex", requested="gpt-5.4", interval_end=None)
    runs.finish(pg, run, state="failed", reason="auth_required")
    runs.set_result(pg, "failed", ["auth_required"])
    assert status() == {"state": "background_error", "reason": "auth_required"}
    runs.set_executor(pg, "linker", "codex:gpt-5.5-codex")
    assert status()["state"] == "idle"


def test_a_turn_without_search_stays_marked_after_the_model_changes(site, pg, monkeypatch):
    db.prepare(pg)
    s, checks = site(), own_model.Checks()
    body = {"address": s.url, "name": NAME}
    s.reply = reply("No JSON")
    checked = checks.test(pg, body)
    with pg.transaction():
        pg.execute("SET LOCAL TIME ZONE 'Asia/Tokyo'")
        assert checks.save(pg, body)["model"]["checked_at"] == checked["checked_at"]
    monkeypatch.setattr(chat.memory, "recall", lambda *a, **kw: pytest.fail("memory search"))
    monkeypatch.setattr(chat, "_search", lambda *a, **kw: pytest.fail("record search"))
    s.reply = reply("<think>hidden</think> From this conversation.")
    turn = chat.respond(pg, owner="person:ann", login="ann", slot="linker", profile="own:" + NAME,
                        key=uuid.uuid4(), question="Find duplicates", env={})
    assert turn["answer"] == "From this conversation." and turn["without_search"]
    assert not turn["sources"] and not turn["followups_pending"]
    assert len(s.calls) == 3
    prompt = s.calls[-1][2]["messages"][0]["content"]
    assert "without searching" in prompt and '"question": "Find duplicates"' in prompt
    chat.configure(pg, "linker", "codex:gpt-5.4", {})
    history = chat.history(pg, "ann", "linker", "codex:gpt-5.4", {}, turn["thread"], owner="person:ann")
    assert history["turns"] == [turn]


def test_a_search_cannot_send_the_second_question_to_a_new_address(site, pg, monkeypatch):
    db.prepare(pg)
    first, second, checks = site(), site(), own_model.Checks()

    def choose(server):
        body = {"address": server.url, "name": NAME}
        checks.test(pg, body)
        checks.save(pg, body)

    def change_during_search(*_):
        choose(second)
        return []

    choose(first)
    monkeypatch.setattr(chat, "_search", change_during_search)
    with pytest.raises(chat.ChatError) as err:
        chat.respond(pg, owner="person:ann", login="ann", slot="linker", profile="own:" + NAME,
                     key=uuid.uuid4(), question="Where did I mention rain?", env={})
    assert err.value.code == "agent_changed"
    assert len(first.calls) == 3 and len(second.calls) == 2  # only the check reached the new address


def test_only_the_local_person_can_check_save_read_or_remove_the_exact_model(site, serve, caplog):
    s, other, client = site(), site(), serve()
    body = {"address": s.url, "key": KEY, "name": NAME}
    routes = [("get", OWN), ("put", OWN), ("post", OWN + "/check"), ("delete", OWN)]
    for headers in ({}, {"X-Amemo-Agent": "model:editor"}):
        if headers:
            assert client.get(V1 + "/session", headers={"Sec-Fetch-Site": "same-origin"}).json()["owner"]
        for method, path in routes:
            data = body if method in ("put", "post") else None
            assert client.request(method, V1 + path, json=data, headers=headers).status_code == 403
    assert not s.calls

    def request(method="get", data=None, status=200):
        path = OWN + ("/check" if method == "post" else "")
        if data is not None:
            contract.check_request(data, path, method)
        response = client.request(method, V1 + path, json=data)
        assert response.status_code == status and KEY not in response.text
        return contract.check(response, path, method)

    assert request() == {"model": None}
    assert request("put", body, 409)["code"] == "own_not_checked"
    assert not s.calls
    check = request("post", body)
    assert check["result"] == "answers" and check["models"] == [NAME]
    for change in ({"address": other.url}, {"key": ""}, {"key": KEY + "x"}, {"name": NAME + "x"}):
        assert request("put", {**body, **change}, 409)["code"] == "own_not_checked"
    saved = request("put", body)
    assert request() == saved == {"model": {"address": s.url, "hint": "…7263", "name": NAME, "active": True,
                                            "result": "answers", "checked_at": check["checked_at"]}}
    assert len(s.calls) == 2 and not other.calls
    again = serve(page=True)
    assert again.get(V1 + "/session").json()["owner"]
    assert again.put(V1 + OWN, json=body).json()["code"] == "own_not_checked"
    same = {"address": s.url, "name": NAME}
    s.status = 401
    assert request("post", same)["result"] == "key_refused"
    assert all(call[1] == "Bearer " + KEY for call in s.calls)
    assert request("put", same, 409)["code"] == "own_not_checked"
    moved = {**same, "address": other.url}
    other.models = {"data": []}
    assert request("post", moved)["result"] == "answers"
    assert [call[1] for call in other.calls] == [None, None]
    assert request("put", moved)["model"]["hint"] is None
    assert request("delete") == request() == {"model": None}
    assert request("put", moved, 409)["code"] == "own_not_checked"
    assert KEY not in caplog.text


def test_a_panel_question_uses_the_checked_address_and_the_normal_search_prompt(site, serve, monkeypatch, caplog):
    s, client = site(), serve(page=True)
    assert client.get(V1 + "/session").json()["owner"]
    body = {"address": s.url, "key": KEY, "name": NAME}
    assert client.post(V1 + OWN + "/check", json=body).json()["result"] == "answers"
    assert client.put(V1 + OWN, json=body).status_code == 200
    panel = contract.check(client.get(V1 + "/chat/agents"), "/chat/agents")
    assert panel["agents"][0]["client"] == "own" and KEY not in str(panel)
    s.reply = [reply('{"search":"rain"}'), reply("<think>thinking</think>Nothing found.")]
    asked = []
    monkeypatch.setattr(chat, "_search", lambda conn, query, owner, provider: asked.append(query) or [])
    message = {"profile": "own:" + NAME, "client_key": str(uuid.uuid4()), "message": "Where did I mention rain?"}
    path = V1 + "/chat/conversations/linker"
    refused = client.post(path, json=message, headers={"X-Amemo-Agent": "model:editor"})
    assert refused.status_code == 403 and len(s.calls) == 2
    turn = contract.check(client.post(path, json=message), "/chat/conversations/{slot}", "post")
    assert turn["answer"] == "Nothing found." and not turn.get("without_search") and asked == ["rain"]
    assert KEY not in str(turn) and KEY not in caplog.text
    assert client.post(path, json=message).json() == turn and len(s.calls) == 4
    for _, auth, sent in s.calls[2:]:
        assert auth == "Bearer " + KEY and KEY not in str(sent)
        assert message["message"] in sent["messages"][0]["content"] and sent["stream"] is False
    assert '"search_results": []' in s.calls[-1][2]["messages"][0]["content"]
