"""Owner CLI conversations, sources, isolation and explicit one-agent maintenance."""
import json
import os
import sys
import uuid

import pytest

from amemo import records
from amemo.agents import chat
from amemo.records import Item

V1 = "/api/v1"
SAME = {"Sec-Fetch-Site": "same-origin"}
PROFILE = "codex:gpt-5.5-codex"
SLOT = V1 + "/chat/conversations/linker"
AGENTS = V1 + "/chat/agents"


@pytest.fixture
def client(serve, tmp_path, monkeypatch):
    # This is a local executable with deterministic replies: never start an installed model client.
    script = tmp_path / "fake_client.py"
    script.write_text(
        "import json, os, sys\nfrom pathlib import Path\n"
        "args = sys.argv[1:]\nassert 'exec' in args and '--ignore-user-config' in args and '--ignore-rules' in args\n"
        "assert 'shell_tool' in args and 'unified_exec' in args and 'read-only' in args and 'mcp_servers={}' in args\n"
        "catalog_arg=next(v for v in args if v.startswith('model_catalog_json='))\n"
        "catalog=json.loads(Path(json.loads(catalog_arg.split('=',1)[1])).read_text(encoding='utf-8'))['models'][0]\n"
        "assert catalog['shell_type']=='disabled' and catalog['apply_patch_tool_type'] is None\n"
        "assert catalog['node_repl_disabled'] and '--json' in args and 'view_image' in args and 'apps' in args\n"
        "assert not any(k.startswith(('AMEMO_', 'PG')) for k in os.environ)\n"
        "prompt=sys.stdin.read()\nassert not any('widget' in s for s in args)\n"
        "assert 'TOP-SECRET' not in prompt\n"
        "payload=json.loads(prompt.split('\\n', 1)[1])\n"
        "if 'connected_pairs' in payload:\n"
        " assert len(payload['search_results'])==2 and payload['connected_pairs']==[[1,2]]\n"
        " answer=json.dumps({'answer':'Consider these notes [1], [2].', 'grouping':"
        "{'name':'Workshop','rationale':'Two parts of one experiment','members':[1,2]}})\n"
        "elif 'news_events' in payload:\n"
        " assert [e['label'] for e in payload['news_events']]==['Import: Boris decided']\n"
        " assert payload['news_events'][0]['snippet'].startswith('Decision')\n"
        " answer='Boris made one decision.'\n"
        "elif 'search_results' in payload:\n"
        " assert len(payload['search_results'])==1 and 'widget' in payload['search_results'][0]['label']\n"
        " answer = 'Found your widget [1].'\n"
        "elif payload['question']=='Again?':\n"
        " assert payload['history'][-1]['assistant']=='Found your widget [1].'\n"
        " answer='I remember.'\n"
        "else: answer=json.dumps({'search':'widget'})\n"
        "Path(args[args.index('--output-last-message')+1]).write_text(answer,encoding='utf-8')\n"
        "print(json.dumps({'type':'turn.completed','usage':{'input_tokens':10,'cached_input_tokens':4,"
        "'output_tokens':2}}))\n", encoding="utf-8")
    if os.name == "nt":
        (tmp_path / "codex.cmd").write_text(f'@"{sys.executable}" "{script}" %*\r\n')
    else:
        f = tmp_path / "codex"
        f.write_text(f"#!{sys.executable}\n" + script.read_text(encoding="utf-8"))
        f.chmod(0o700)
    monkeypatch.setenv("PATH", str(tmp_path))
    return serve()


def start(client):
    assert client.get(V1 + "/session", headers=SAME).json()["owner"]
    r = client.put(AGENTS, json={"slot": "linker", "profile": PROFILE})
    assert r.status_code == 200, r.text
    return r.json()


def test_real_local_client_search_history_retry_and_clear(client, pg):
    state = start(client)
    assert [(a["slot"], a["connected"]) for a in state["agents"]] == [("linker", True), ("reviewer", True)]
    assert state["agents"][1]["source"] == "keeper"                   # the keeper reviews in its own run
    for label, scope in [("violet widget", {}), ("TOP-SECRET widget", {"visibility": "private"})]:
        records.commit(pg, [Item("atom", {"kind": "note", "label": {"en": label}, "body": {"en": label},
                                         "summary_plain": {"en": label}, "scope": scope, "basis": "author"})],
                       agent="person:ann")
    msg = {"client_key": str(uuid.uuid4()), "message": "Where did I write about widget?", "profile": PROFILE}
    r = client.post(SLOT, json=msg)
    assert r.status_code == 200, r.text
    assert r.json()["answer"] == "Found your widget [1]."
    assert [s["label"] for s in r.json()["sources"]] == ["violet widget"]
    assert client.post(SLOT, json=msg).json() == r.json()
    assert client.post(SLOT, json={**msg, "message": "Changed"}).status_code == 409
    thread = r.json()["thread"]
    params = {"profile": PROFILE, "thread": thread}
    assert client.get(SLOT, params=params).json()["turns"] == [r.json()]
    follow = client.post(SLOT, json={**msg, "message": "Again?", "client_key": str(uuid.uuid4()), "thread": thread})
    assert follow.json()["answer"] == "I remember." and follow.json()["thread"] == thread
    # the journal of costs: the choice of the kind and its answer, then a question answered at once
    assert pg.execute("SELECT purpose, asked, client, input, cache_read, output, own_key, state FROM model_run "
                      "ORDER BY started_at, id").fetchall() == [
        (purpose, True, "codex", 6, 4, 2, False, "done") for purpose in ("route", "answer", "answer")]
    threads = V1 + "/chat/threads/linker"
    assert [t["id"] for t in client.get(threads).json()["threads"]] == [thread]
    assert client.delete(threads + "/" + thread).json() == {"threads": []}
    assert client.get(SLOT, params={"profile": PROFILE}).json() == {"thread": None, "turns": [], "unanswered": []}


def test_only_owner_and_current_profile_can_invoke_an_agent(client):
    body = {"slot": "linker", "profile": PROFILE}
    assert client.get(AGENTS).status_code == 403
    assert client.put(AGENTS, json=body).status_code == 403
    assert client.post(SLOT, json={}).status_code == 403
    start(client)
    for spec in ["sh:gpt-5.5-codex", "codex:gpt-5.5 --evil", ["codex"]]:
        assert client.put(AGENTS, json={**body, "profile": spec}).status_code == 400
    msg = {"client_key": str(uuid.uuid4()), "message": "hi", "profile": "codex:gpt-4"}
    assert client.post(SLOT, json=msg).json()["code"] == "agent_changed"
    assert client.post(SLOT, json={**msg, "profile": PROFILE, "message": "a <private>x"}).json()["code"] == "private_message"
    assert client.put(AGENTS, json={**body, "profile": None}).json()["agents"][0]["connected"] is False
    assert client.post(SLOT, json={**msg, "profile": PROFILE}).json()["code"] == "agent_not_connected"


@pytest.fixture
def proposed_group(client, pg):
    from test_derived import link, note

    start(client)
    a = note(pg, "thought", "Plan an experiment.")
    b = note(pg, "result", "Write up the result.")
    note(pg, "secret", "TOP-SECRET", scope={"visibility": "private"})
    note(pg, "marked", "A public title with a <\n private>TOP-SECRET tail.")
    link(pg, "see_also", a, b)
    msg = {"client_key": str(uuid.uuid4()), "message": "Suggest a grouping.", "profile": PROFILE, "task": "organize"}
    reply = client.post(SLOT, json=msg)
    assert reply.status_code == 200, reply.text
    turn = reply.json()
    group = turn["grouping"]
    assert group["molecule_id"] is None and group["name"] == "Workshop"
    assert {m["ref"]: m["revision"] for m in group["members"]} == {a: 1, b: 1}
    assert client.post(SLOT, json=msg).json() == turn
    return turn, SLOT + "/turns/" + turn["id"] + "/apply", {"profile": PROFILE, "proposal_id": group["id"], "confirm": True}


def test_grouping_is_owner_confirmed_with_exact_saved_members_and_an_idempotent_receipt(client, pg, proposed_group):
    turn, url, body = proposed_group
    for bad_body in [{**body, "confirm": False}, {**body, "confirm": 1}, {**body, "members": []}]:
        assert client.post(url, json=bad_body).status_code == 400
    assert client.post(url, json={**body, "proposal_id": str(uuid.uuid4())}).status_code == 404
    assert client.post(url, json={**body, "profile": "codex:another"}).json()["code"] == "agent_changed"
    with pytest.raises(chat.ChatError, match="no such proposal"):
        chat.apply_grouping(pg, login="different-login", owner="person:ann", slot="linker", profile=PROFILE,
                            turn_id=turn["id"], proposal_id=body["proposal_id"], env=os.environ)
    assert pg.execute("SELECT count(*) FROM molecule").fetchone()[0] == 0
    created = client.post(url, json=body)
    assert created.status_code == 200, created.text
    mid = created.json()["grouping"]["molecule_id"]
    molecule = client.get(V1 + "/molecules/" + mid).json()
    assert molecule["version"] == 1 and molecule["name"] == "Workshop"
    assert {m["ref"] for m in molecule["members"]} == {m["ref"] for m in turn["grouping"]["members"]}
    assert client.post(url, json=body).json() == created.json()
    assert client.get(SLOT, params={"profile": PROFILE, "thread": turn["thread"]}).json()["turns"] == [created.json()]
    assert pg.execute("SELECT count(*) FROM molecule_event").fetchone()[0] == 1
    client.delete(V1 + "/chat/threads/linker/" + turn["thread"])
    assert client.post(url, json=body).status_code == 404
    assert client.get(V1 + "/molecules/" + mid).status_code == 200
    client.cookies.clear()
    assert client.post(url, json=body).status_code == 403


@pytest.mark.parametrize("already_applied", [False, True])
def test_grouping_checks_original_grants_before_creation_or_replay(pg, proposed_group, client, already_applied):
    from amemo.catalyst import scope

    turn, url, body = proposed_group
    if already_applied:
        assert client.post(url, json=body).status_code == 200
    login, = pg.execute("SELECT login FROM agent_chat_turn WHERE client_key=%s", (turn["id"],)).fetchone()
    with scope.operation(pg, "person:ann", selection=scope.Selection(crystals=frozenset()), service=True):
        with pytest.raises(chat.ChatError) as failure:
            chat.apply_grouping(pg, login=login, owner="person:ann", slot="linker", profile=PROFILE,
                                turn_id=turn["id"], proposal_id=body["proposal_id"], env=os.environ)
        assert failure.value.code == "stale_grouping"
    assert pg.execute("SELECT count(*) FROM molecule").fetchone()[0] == int(already_applied)


@pytest.mark.parametrize("change", ["edit", "private", "deprecate", "unlink"])
def test_grouping_refuses_stale_private_or_disconnected_members(client, pg, proposed_group, change):
    from test_derived import current

    turn, url, body = proposed_group
    ref = turn["grouping"]["members"][0]["ref"]
    aid = uuid.UUID(ref[4:])
    if change == "unlink":
        cs = pg.execute("SELECT changeset_id FROM link WHERE retired_at IS NULL").fetchone()[0]
        assert client.post(f"{V1}/changesets/{cs}/revert", json={}).status_code == 200
        expected = "not_connected"
    else:
        expected = "stale_grouping"
        if change == "deprecate":
            records.set_status(pg, "atom", aid, "deprecated", agent="person:ann")
        else:
            payload = current(pg, ref)[1]
            if change == "edit":
                payload["body"] = {"en": "Revised experiment."}
            else:
                payload["scope"] = {"visibility": "private"}
            records.commit(pg, [Item("atom", payload, record_id=aid)], agent="person:ann")
    response = client.post(url, json=body)
    assert response.status_code == 409 and response.json()["code"] == expected, response.text
    assert pg.execute("SELECT count(*) FROM molecule").fetchone()[0] == 0


@pytest.mark.parametrize("members", [[1, 3], [1, 1], [True, 2], [1, 4], ["1", 2], ["atm:invented", 2]])
def test_grouping_discards_unconnected_duplicate_or_invented_citations(members):
    from amemo.agents import grouping

    sources = [{"ref": "atm:" + str(uuid.uuid4()), "revision": 7} for _ in range(3)]
    assert grouping.proposal({"name": "Topic", "rationale": "Shared work", "members": members},
                             sources, [(1, 2), (2, 3)]) is None


def test_private_conversation_separate_by_login_and_connection(client, pg):
    start(client)
    def ask(conn, *, login, text):
        return chat.respond(conn, login=login, owner="person:ann", slot="linker", profile=PROFILE, key=uuid.uuid4(),
                            question=text, env=os.environ, complete=lambda *_: text + "!")
    thread = ask(pg, login="token_a", text="Ann")["thread"]
    assert chat.threads(pg, "token_b", "linker", owner="person:ann") == {"threads": []}
    with pytest.raises(chat.ChatError, match="does not exist"):
        chat.history(pg, "token_b", "linker", PROFILE, os.environ, thread=thread, owner="person:ann")
    chat.configure(pg, "linker", "codex:gpt-5.4", os.environ)
    # the chat stays the owner's after a model change; the next answer comes from the new model
    assert len(chat.history(pg, "token_a", "linker", "codex:gpt-5.4", os.environ, thread=thread, owner="person:ann")["turns"]) == 1


def test_one_connected_codex_also_reviews_in_a_separate_run(client, pg):
    from test_maintenance_runner import go
    start(client)
    out, spawn, _ = go(pg)
    assert out["result"] == "done"
    assert [c["role"] for c in spawn.seen] == ["linker", "reviewer"]
    assert out["publication"] == {"enabled": True, "reason": None}
    assert out["executors"]["reviewer"]["source"] == "keeper"


def test_shared_service_restricts_chat_and_executor_selection_to_owner(serve, tmp_path):
    from test_service_core import tokens_file

    path = tokens_file(tmp_path, ("owner-ro", "person:ann", False), ("other", "person:lee", True))
    shared = serve({"AMEMO_TOKENS": path})
    for token in ("owner-ro", "other"):
        shared.headers["Authorization"] = "Bearer " + token
        assert shared.get(AGENTS).status_code == 403
        assert shared.get(SLOT, params={"profile": PROFILE}).status_code == 403
        assert shared.put(AGENTS, json={"profile": PROFILE, "slot": "linker"}).status_code == 403
        assert shared.put(V1 + "/maintenance", json={"linker": PROFILE}).status_code == 403


def test_on_save_choice_is_persisted_even_if_legacy_timer_removal_fails(client, tmp_path, monkeypatch):
    from amemo.maintenance import runs, schedule

    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "cfg"))
    monkeypatch.setenv("AMEMO_STATE", str(tmp_path / "state"))
    def missing_scheduler(report, *args, **kwargs):
        assert report.remove
        raise schedule.ScheduleError("test scheduler unavailable")
    monkeypatch.setattr(schedule, "apply", missing_scheduler)
    assert start(client)["enabled"]                                   # the first agent turns the work on
    with client.app.state.pool.connection() as conn:
        runs.set_flags(conn, enabled=False)
    state = client.put(AGENTS, json={"slot": "linker", "profile": PROFILE, "process_new": True})
    assert state.status_code == 200 and state.json()["enabled"]
    with client.app.state.pool.connection() as conn:
        assert runs.state(conn)["schedule_error"] == "test scheduler unavailable"
        runs.set_flags(conn, paused=True)
    state = client.put(AGENTS, json={"slot": "reviewer", "profile": "claude-code:claude-opus-5-5"})
    assert state.json()["enabled"] and state.json()["paused"]
    assert all(a["connected"] for a in state.json()["agents"])


def test_keeper_reads_real_counts_and_recent_excerpts_and_preserves_snapshots(client, pg):
    import json

    assert start(client)["activity"]["state"] == "idle"
    for label, scope in [("Workshop", {}), ("TOP-SECRET", {"visibility": "private"})]:
        records.commit(pg, [Item("atom", {"kind": "note", "label": {"en": label}, "body": {"en": label},
                                         "summary_plain": {"en": label}, "scope": scope, "basis": "author"})],
                       agent="person:ann")
    progress = chat.Activity()
    stages = []
    def complete(_client, _model, prompt, env):
        assert "Catalyst" in prompt and "TOP-SECRET" not in prompt
        payload = json.loads(prompt.split("\n", 1)[1])
        stages.append(chat.connections(pg, env, login="test", activity=progress)["activity"]["state"])
        if "statistics" in payload:
            assert payload["statistics"]["atoms"] == 1
            assert "objects counts stored files: call them files" in prompt
            return "Counted."
        if "search_results" in payload:
            assert [s["label"] for s in payload["search_results"]] == ["Workshop"]
            return "Use Workshop as a starting point [1]."
        return json.dumps({"action": "statistics"})

    args = dict(login="test", owner="person:ann", slot="linker", profile=PROFILE, activity=progress, complete=complete)
    totals = chat.respond(pg, key=uuid.uuid4(), question="How many atoms?", **args)
    assert totals["statistics"] == {"atoms": 1, "objects": 0, "links": 0, "review_open": 0, "pending_proposals": 0,
                                   "review_reasons": {}, "review_oldest_days": None}
    org = chat.respond(pg, key=uuid.uuid4(), question="Help me organize", task="organize", thread=totals["thread"],
                       **args)
    assert org["statistics"] is None and org["sources"][0]["revision"] == 1
    # the routing call runs while «working»; the model that writes each reply runs while «answering»
    # (statistics and organizing are the gathering steps just before it)
    assert stages == ["working", "answering", "answering"]
    assert chat.history(pg, "test", "linker", PROFILE, os.environ, thread=totals["thread"], owner="person:ann")["turns"] == [totals, org]
    with pytest.raises(chat.ChatError, match="message key"):
        chat.respond(pg, key=org["id"], question=org["question"], task="statistics", **args)


def test_keeper_status_scopes_client_failure_recovers_and_tracks_search(client, pg):
    start(client)
    progress = chat.Activity()
    def state(login):
        return chat.connections(pg, os.environ, login=login, activity=progress)["activity"]
    def fail(*args):
        raise chat.ChatError(503, "auth_required", "sign in")
    args = dict(login="test", owner="person:ann", slot="linker", profile=PROFILE, activity=progress, question="Where?")
    with pytest.raises(chat.ChatError):
        chat.respond(pg, key=uuid.uuid4(), complete=fail, **args)
    [first] = chat.threads(pg, "test", "linker", owner="person:ann")["threads"]
    assert state("test") == {"state": "error", "reason": "auth_required", "thread": first["id"]}
    assert state("other") == {"state": "idle", "reason": None}
    def search(_client, _model, prompt, _env):
        if '"search_results":' in prompt:
            # the model writes the reply now: «answering», not «searching»
            assert state("test")["state"] == "answering"
            return "No matching record."
        return '{"search":"unmatched"}'
    chat.respond(pg, key=uuid.uuid4(), complete=search, **args)
    assert state("test") == {"state": "idle", "reason": None}
    # a failure while answering never leaves the stage behind
    def broken(_client, _model, prompt, _env):
        if '"search_results":' in prompt:
            assert state("test")["state"] == "answering"
            raise chat.ChatError(504, "client_timeout", "late")
        return '{"search":"unmatched"}'
    with pytest.raises(chat.ChatError):
        chat.respond(pg, key=uuid.uuid4(), complete=broken, thread=first["id"], **args)
    assert state("test") == {"state": "error", "reason": "client_timeout", "thread": first["id"]}
    chat.delete_thread(pg, "test", "linker", first["id"], progress, owner="person:ann")
    assert state("test") == {"state": "idle", "reason": None}


def test_keeper_status_reflects_real_background_runs_and_missing_client(client, pg, tmp_path):
    from amemo.maintenance import runs

    def state():
        return client.get(AGENTS).json()["activity"]
    start(client)
    assert chat.connections(pg, {"PATH": str(tmp_path / "absent")})["activity"] == {
        "state": "offline", "reason": "executor_missing"}
    pg.execute("UPDATE maintenance_state SET reading_since = now()")
    assert state() == {"state": "reading", "reason": None}
    pg.execute("UPDATE maintenance_state SET reading_since = now() - interval '1 hour'")    # it was cut off
    assert state()["state"] == "idle"
    with runs.lease(pg, holder="test-keeper") as got:
        assert got
        run = runs.start(pg, role="linker", client="codex", requested=PROFILE.split(":")[1], interval_end=None)
        assert state()["state"] == "organizing"
        runs.finish(pg, run, state="done")
        review = runs.start(pg, role="reviewer", client="claude-code", requested="other-model", interval_end=None)
        assert state()["state"] == "reviewing"
        runs.finish(pg, review, state="done")
    assert state()["state"] == "idle"
    with runs.lease(pg, holder="test-keeper"):
        run = runs.start(pg, role="linker", client="codex", requested=PROFILE.split(":")[1], interval_end=None)
        runs.finish(pg, run, state="failed", reason="timeout")
        runs.set_result(pg, "failed", ["timeout"])
    assert state() == {"state": "background_error", "reason": "timeout"}
    for reason in runs.AGREED:                             # the person said so; then a pass waits for the week
        run = runs.start(pg, role="linker", client="codex", requested=PROFILE.split(":")[1], interval_end=None)
        runs.finish(pg, run, state="skipped", reason=reason)
        runs.set_result(pg, "skipped", ["week_full"])
        assert state() == {"state": "idle", "reason": None}


@pytest.mark.skipif(os.name == "nt", reason="POSIX fake executables")
def test_owner_reads_providers_and_models_and_saves_a_listed_model(serve, tmp_path, monkeypatch):
    from test_agent_providers import tool
    from amemo.agents import providers

    providers.reset()
    tool(tmp_path, "codex", "if args == ['login', 'status']:\n    print('Logged in using ChatGPT')\n    sys.exit(0)\n"
                            "print(json.dumps({'models': [{'slug': 'gpt-5.6-luna', 'display_name': 'GPT-5.6 Luna',"
                            " 'visibility': 'list'}]}))\n")
    monkeypatch.setenv("PATH", str(tmp_path))
    c = serve()
    assert c.get(V1 + "/chat/providers").status_code == 403
    assert c.get(V1 + "/session", headers=SAME).json()["owner"]
    states = {p["id"]: p["account"]["state"] for p in c.get(V1 + "/chat/providers").json()["providers"]}
    assert states == {"claude": "missing", "openai": "signed_in", "opencode": "missing"}
    models = c.get(V1 + "/chat/providers/openai/models").json()
    assert models == {"provider": "openai", "client": "codex", "source": "cli", "stale": False, "checked": None,
                      "models": [{"id": "gpt-5.6-luna", "label": "GPT-5.6 Luna", "exact": True, "aliases": [],
                                  "efforts": [], "default_effort": None}]}
    assert c.get(V1 + "/chat/providers/antigravity/models").status_code == 404
    missing = c.get(V1 + "/chat/providers/claude/models")
    assert missing.status_code == 409 and missing.json()["code"] == "executor_missing"
    saved = c.put(AGENTS, json={"slot": "linker", "profile": "codex:gpt-5.6-luna"}).json()
    assert saved["agents"][0]["model"] == "gpt-5.6-luna" and saved["agents"][0]["connected"]
    assert "clients" not in saved and saved["independent_review"] is False
    assert saved["agents"][1]["source"] == "keeper" and saved["agents"][1]["connected"]


def test_a_chosen_model_that_cannot_run_answers_why_with_what_the_client_said(client):
    # в PATH службы нет claude: проверка псевдонима не может запустить Claude Code
    assert client.get(V1 + "/session", headers=SAME).json()["owner"]
    r = client.put(AGENTS, json={"slot": "linker", "profile": "claude-code:opus"})
    assert r.status_code == 503, r.text
    body = r.json()
    assert body["code"] == "agent_missing" and "PATH" in body["detail"]
    assert body["exit_code"] is None and "claude" in body["client_output"]


def test_chat_rechecks_policy_before_history_replay_and_statistics(client, pg):
    from amemo import crystals

    start(client)
    records.commit(pg, [Item("atom", {"kind": "note", "label": {"en": "violet widget"},
                                     "body": {"en": "violet widget"}})], agent="person:ann")
    msg = {"client_key": str(uuid.uuid4()), "message": "Where did I write about widget?", "profile": PROFILE}
    first = client.post(SLOT, json=msg)
    assert first.status_code == 200 and first.json()["sources"]
    policy_path = V1 + "/catalyst/policy"
    version = client.get(policy_path).json()["version"]
    main = str(crystals.main_id(pg))
    priority = {"version": version, "crystal": main, "priority": "high"}
    edit = client.put(policy_path, json=priority)
    assert edit.status_code == 200 and edit.json()["version"] == version + 1
    assert client.put(policy_path, json=priority).status_code == 409
    params = {"profile": PROFILE, "thread": first.json()["thread"]}
    assert client.get(SLOT, params=params).json()["turns"] == [first.json()]
    assert client.post(SLOT, json=msg).json() == first.json()
    saved = client.put(V1 + "/rights", json={"version": edit.json()["version"], "who": "catalyst", "crystal": main,
                                             "mode": "deny"})
    assert saved.status_code == 200
    history = client.get(SLOT, params={"profile": PROFILE, "thread": first.json()["thread"]})
    [closed] = history.json()["turns"]
    assert (closed["question"], closed["answer"], closed["sources"]) == (msg["message"], "", []) and closed["withheld"]
    assert client.post(SLOT, json=msg).status_code == 409
    assert client.get(V1 + "/chat/starters").json()["starters"][0] == "start"


def test_catalyst_answers_find_duplicates_with_the_pairs_and_their_review_items(client, pg):
    """G19: «найди дубликаты» — пары тем же поиском, что очередь проверки (duplicates.pairs и открытые пункты
    «дубликат»), без второго детектора; ответ хранит пары для карточек с «Объединить» и «Это разные»."""
    import json

    from amemo import duplicates
    from merge_support import owner_pair

    start(client)
    a, b = owner_pair(pg)
    prompts = []

    def complete(_client, _model, prompt, env):
        payload = json.loads(prompt.split("\n", 1)[1])
        prompts.append(payload)
        if "duplicate_pairs" in payload:
            return f"Found {len(payload['duplicate_pairs'])} pair."
        return json.dumps({"action": "duplicates"})

    args = dict(login="test", owner="person:ann", slot="linker", profile=PROFILE, complete=complete)
    first = chat.respond(pg, key=uuid.uuid4(), question="Найди дубликаты", **args)
    assert len(prompts) == 1                    # явная просьба — без вызова модели для выбора задачи
    assert first["answer"] == "Found 1 pair." and first["task"] == "ask"
    [pair] = first["duplicates"]
    assert (pair["a"]["ref"], pair["b"]["ref"], pair["item"]) == (f"atm:{a}", f"atm:{b}", None)
    assert pair["rule"] == "same_name" and pair["a"]["label"] == "Пальчиковский В.В." and pair["a"]["kind"] == "person"
    assert pg.execute("SELECT count(*) FROM review_item WHERE reason = 'duplicate'").fetchone()[0] == 0  # не пишет

    duplicates.scan(pg)
    [item] = [str(r[0]) for r in pg.execute("SELECT id FROM review_item WHERE reason = 'duplicate'")]
    worded = chat.respond(pg, key=uuid.uuid4(), question="Are some records here twice?", thread=first["thread"],
                          **args)
    assert worded["duplicates"][0]["item"] == item and len(worded["duplicates"]) == 1
    direct = chat.respond(pg, key=uuid.uuid4(), question="Check", task="duplicates", thread=first["thread"], **args)
    assert direct["task"] == "duplicates" and direct["duplicates"] == worded["duplicates"]
    turns = chat.history(pg, "test", "linker", PROFILE, os.environ, thread=first["thread"], owner="person:ann")["turns"]
    assert [t["duplicates"] for t in turns] == [first["duplicates"], worded["duplicates"], direct["duplicates"]]


def test_no_duplicates_is_said_without_cards(client, pg):
    import json

    start(client)
    records.commit(pg, [Item("atom", {"kind": "note", "label": {"en": "One"}, "body": {"en": "One"},
                                     "basis": "author"})], agent="person:ann")
    def complete(_client, _model, prompt, env):
        payload = json.loads(prompt.split("\n", 1)[1])
        assert payload["duplicate_pairs"] == []
        return "No duplicates were found."
    turn = chat.respond(pg, key=uuid.uuid4(), question="find duplicates", login="test", owner="person:ann",
                        slot="linker", profile=PROFILE, complete=complete)
    assert turn["answer"] == "No duplicates were found." and turn["duplicates"] is None


def test_the_answer_about_duplicates_says_that_cloud_crystals_were_not_looked_through(client, pg):
    from maintenance_support import cloud
    from merge_support import owner_pair

    cloud(pg, *(f"atm:{x}" for x in owner_pair(pg)))
    start(client)
    turn = chat.respond(pg, key=uuid.uuid4(), question="find duplicates", login="test", owner="person:ann",
                        slot="linker", profile=PROFILE, complete=lambda *_, **__: "No duplicates were found.")
    assert turn["duplicates"] is None and turn["answer"].startswith("No duplicates were found.\n\n")
    assert turn["answer"].endswith(tuple(chat.OWN_NOTE.values()))


def _two_pairs(pg):
    """Две пары дубликатов: Пальчиковский (люди, одно название) и Лебедев."""
    from merge_support import owner_pair, put

    a, b = owner_pair(pg)
    c = put(pg, {"kind": "person", "label": {"ru": "Лебедев К.Н."}, "summary_plain": {"ru": "Мачта."}})
    d = put(pg, {"kind": "person", "label": {"ru": "Лебедев К.Н."}, "summary_plain": {"ru": "Датчики."}})
    return a, b, c, d


def _pairs_reply(_client, _model, prompt, env):
    import json

    payload = json.loads(prompt.split("\n", 1)[1])
    if "duplicate_pairs" in payload:
        return f"Found {len(payload['duplicate_pairs'])} pairs."
    return "Noted."


def test_merging_one_pair_keeps_the_answer_the_other_pair_and_the_later_turns(client, pg):
    """C1: записи пар не закрепляются в memory_context обмена — объединение одной пары из карточки не прячет ни
    ответ, ни вторую пару, ни следующие обмены этого чата."""
    from amemo import merges

    start(client)
    a, b, c, d = _two_pairs(pg)
    args = dict(login="test", owner="person:ann", slot="linker", profile=PROFILE, complete=_pairs_reply)
    found = chat.respond(pg, key=uuid.uuid4(), question="Найди дубликаты", **args)
    assert len(found["duplicates"]) == 2
    later = chat.respond(pg, key=uuid.uuid4(), question="Thanks", thread=found["thread"], **args)
    merges.merge(pg, a, b, agent="person:ann")
    turns = chat.history(pg, "test", "linker", PROFILE, os.environ, thread=found["thread"], owner="person:ann")["turns"]
    assert [t["id"] for t in turns] == [found["id"], later["id"]]
    assert turns[0]["answer"] == "Found 2 pairs."
    assert {p["a"]["ref"] for p in turns[0]["duplicates"]} == {f"atm:{a}", f"atm:{c}"}
    assert {p["a"]["ref"]: p["state"] for p in turns[0]["duplicates"]} == {f"atm:{a}": "merged", f"atm:{c}": "open"}


def test_a_forgotten_record_drops_only_its_own_pair(client, pg):
    """C5: запись, исключённая «забыть», не роняет «найди дубликаты» с 409 и убирает только свою пару."""
    start(client)
    a, b, c, d = _two_pairs(pg)
    args = dict(login="test", owner="person:ann", slot="linker", profile=PROFILE, complete=_pairs_reply)
    before = chat.respond(pg, key=uuid.uuid4(), question="Найди дубликаты", **args)
    pg.execute("INSERT INTO catalyst_exclusion (owner, source_atom) VALUES (%s, %s)", ("person:ann", d))
    found = chat.respond(pg, key=uuid.uuid4(), question="Найди дубликаты", thread=before["thread"], **args)
    assert [p["a"]["ref"] for p in found["duplicates"]] == [f"atm:{a}"]
    turns = chat.history(pg, "test", "linker", PROFILE, os.environ, thread=before["thread"], owner="person:ann")["turns"]
    assert [[p["a"]["ref"] for p in t["duplicates"]] for t in turns] == [[f"atm:{a}"], [f"atm:{a}"]]


def test_an_answer_naming_a_forgotten_record_is_hidden_and_not_sent_again(client, pg):
    """M14: модель могла назвать запись пары в словах ответа. Когда читающий эту запись больше не видит, текст
    такого ответа скрыт в истории и не уходит в следующие запросы к модели; пары, которые он видит, остаются."""
    import json

    start(client)
    a, b, c, d = _two_pairs(pg)
    prompts = []

    def complete(_client, _model, prompt, env):
        payload = json.loads(prompt.split("\n", 1)[1])
        prompts.append(payload)
        if "duplicate_pairs" in payload:
            return ("Пары: Пальчиковский В.В. и Лебедев К.Н.\n<theme>Лебедев К.Н.</theme>\n"
                    "<followups>\nЧто известно о Лебедеве К.Н.?\n</followups>")
        return "Noted."

    args = dict(login="test", owner="person:ann", slot="linker", profile=PROFILE, complete=complete)
    found = chat.respond(pg, key=uuid.uuid4(), question="Найди дубликаты", **args)
    assert found["followups"] == ["Что известно о Лебедеве К.Н.?"]
    assert found["theme"] == "Duplicates"       # a fixed word: the model's own name could be a record hidden later
    chat.respond(pg, key=uuid.uuid4(), question="Thanks", thread=found["thread"], **args)
    assert any(h["assistant"].startswith("Пары:") for h in prompts[-1]["history"])
    pg.execute("INSERT INTO catalyst_exclusion (owner, source_atom) VALUES (%s, %s)", ("person:ann", d))
    chat.respond(pg, key=uuid.uuid4(), question="And now?", thread=found["thread"], **args)
    assert all("Лебедев" not in h["assistant"] for h in prompts[-1]["history"])
    turns = chat.history(pg, "test", "linker", PROFILE, os.environ, thread=found["thread"], owner="person:ann")["turns"]
    assert turns[0]["withheld"] is True and turns[0]["answer"] == "" and turns[0]["followups"] == []  # D3
    assert [p["a"]["ref"] for p in turns[0]["duplicates"]] == [f"atm:{a}"]
    assert "withheld" not in turns[1] and turns[1]["answer"] == "Noted."


def test_a_decided_pair_keeps_its_outcome_from_the_server_and_is_not_offered_again(client, pg):
    """C4, C21: «это разные» человека — исход пары с сервера, после перечитывания истории тоже; новый поиск пару
    не предлагает. M1: утверждение модели «это разные» идёт с парой вместе с её причиной."""
    from amemo import duplicates

    start(client)
    a, b, c, d = _two_pairs(pg)
    args = dict(login="test", owner="person:ann", slot="linker", profile=PROFILE, complete=_pairs_reply)
    found = chat.respond(pg, key=uuid.uuid4(), question="Найди дубликаты", **args)
    assert [p["state"] for p in found["duplicates"]] == ["open", "open"]
    duplicates.mark_distinct(pg, c, d, agent="person:ann", reason="Отец и сын.")
    turns = chat.history(pg, "test", "linker", PROFILE, os.environ, thread=found["thread"], owner="person:ann")["turns"]
    assert {p["a"]["ref"]: p["state"] for p in turns[0]["duplicates"]} == {f"atm:{a}": "open", f"atm:{c}": "different"}
    again = chat.respond(pg, key=uuid.uuid4(), question="Найди дубликаты", thread=found["thread"], **args)
    assert [p["a"]["ref"] for p in again["duplicates"]] == [f"atm:{a}"]
    duplicates.mark_distinct(pg, a, b, agent="model:claude", reason="Разные отчества в источниках.")
    [claimed] = chat.history(pg, "test", "linker", PROFILE, os.environ, thread=found["thread"],
                             owner="person:ann")["turns"][-1]["duplicates"]
    assert claimed["state"] == "open" and claimed["claim"] == {"agent": "model:claude",
                                                               "reason": "Разные отчества в источниках."}


def test_namesakes_without_a_rule_do_not_hide_a_real_pair(client, pg):
    """C2: семь «Иван …» с разными фамилиями дают 21 кандидата с общим словом и без признака; настоящая пара,
    записанная позже, всё равно находится: число режется после проверки признака."""
    from merge_support import owner_pair, put

    start(client)
    for surname in ("Абрамов", "Белов", "Волков", "Глебов", "Демин", "Ершов", "Жуков"):
        put(pg, {"kind": "person", "label": {"ru": f"Иван {surname}"}})
    a, b = owner_pair(pg)
    found = chat.respond(pg, key=uuid.uuid4(), question="Найди дубликаты", login="test", owner="person:ann",
                         slot="linker", profile=PROFILE, complete=_pairs_reply)
    assert [(p["a"]["ref"], p["b"]["ref"]) for p in found["duplicates"]] == [(f"atm:{a}", f"atm:{b}")]


def test_a_real_pair_behind_the_first_page_of_candidates_is_found(client, pg, monkeypatch):
    """M17, D0: кандидаты читаются одним запросом пачками (в службе — по 2000), признак проверяется у каждой пачки;
    настоящая пара за первой пачкой всё равно находится, а не «дубликатов нет»."""
    from merge_support import owner_pair, put

    start(client)
    for surname in ("Абрамов", "Белов", "Волков", "Глебов", "Демин", "Ершов", "Жуков"):
        put(pg, {"kind": "person", "label": {"ru": f"Иван {surname}"}})
    a, b = owner_pair(pg)
    from amemo import duplicates

    monkeypatch.setattr(duplicates, "SEARCH_BATCH", 3)
    found = chat.respond(pg, key=uuid.uuid4(), question="Найди дубликаты", login="test", owner="person:ann",
                         slot="linker", profile=PROFILE, complete=_pairs_reply)
    # пустой ответ с пометкой «проверена часть записей» — поиск прерван по сроку, а не пара потеряна
    assert [(p["a"]["ref"], p["b"]["ref"]) for p in found["duplicates"] or []] == [(f"atm:{a}", f"atm:{b}")], \
        found["answer"]


def test_a_search_cut_by_time_tells_the_model_and_the_person(client, pg, monkeypatch):
    """D1: поиск в чате не дольше срока; прерванный — модель знает об этом (search_cut), а человек читает, что
    проверена часть записей, и никогда — что дубликатов нет."""
    import json

    from amemo import duplicates
    from merge_support import put

    start(client)
    for surname in ("Абрамов", "Белов", "Волков", "Глебов", "Демин", "Ершов", "Жуков"):
        put(pg, {"kind": "person", "label": {"ru": f"Иван {surname}"}})
    monkeypatch.setattr(duplicates, "SEARCH_BATCH", 3)
    monkeypatch.setattr(duplicates, "SEARCH_SECONDS", 0)
    seen = []

    def complete(_client, _model, prompt, env):
        seen.append(json.loads(prompt.split("\n", 1)[1]))
        return "Пар нет."

    turn = chat.respond(pg, key=uuid.uuid4(), question="Найди дубликаты", login="test", owner="person:ann",
                        slot="linker", profile=PROFILE, complete=complete)
    assert seen[-1]["search_cut"] is True and seen[-1]["duplicate_pairs"] == []
    assert turn["answer"].startswith("Пар нет.") and turn["answer"].endswith(tuple(chat.CUT_NOTE.values()))


def _clear_pair(pg, name, agent="model:cowork"):
    """Two cards of one person about one project: a clear pair, joined by the pass itself unless a person wrote them."""
    from merge_support import put

    checked = "auto_verified" if agent.startswith("model:") else None
    project = put(pg, {"kind": "project", "label": {"ru": f"Мост: {name}"}}, status="auto_verified")
    card = {"kind": "person", "label": {"ru": name}, "about": [f"atm:{project}"]}
    return [put(pg, {**card, "summary_plain": {"ru": text}}, agent=agent, status=checked)
            for text in ("Главный инженер проекта.", "Подписал акт приёмки.")]


def test_an_order_joins_what_the_pass_joins_by_itself_and_the_service_counts_it(client, pg):
    """o16-83-2: «Объедини дубликаты» — the scan of the background with its rules, its switch and its undo."""
    from amemo import merges
    from amemo.maintenance import runs
    from merge_support import status

    start(client)
    _, b = _clear_pair(pg, "Пальчиковский В.В.")
    c, d = _clear_pair(pg, "Лебедев К.Н.", agent="person:ann")
    prompts = []

    def ask(question="Объедини дубликаты"):
        return chat.respond(pg, key=uuid.uuid4(), question=question, login="test", owner="person:ann", slot="linker",
                            profile=PROFILE, complete=lambda *args, **_: prompts.append(args[2]) or "Two pairs.")

    runs.set_flags(pg, auto_merge=False)
    assert ask()["answer"] == "Two pairs." and "Nothing was merged now" in prompts.pop()
    runs.set_flags(pg, auto_merge=True)
    assert len(ask("Найди дубликаты")["duplicates"]) == 2 and "Nothing was merged now" not in prompts.pop()
    assert status(pg, b) == "auto_verified"                 # neither of the two joined anything
    turn = ask()
    assert turn["answer"] == "Merged: 1. Undo is on the record page." and prompts == []
    assert status(pg, b) == "superseded" and status(pg, d) != "superseded"
    assert [(p["a"]["ref"], p["state"]) for p in turn["duplicates"]] == [(f"atm:{c}", "open")]
    merges.undo(pg, merges.live_merge_of(pg, b), agent="person:ann")
    assert ask()["answer"] == "Two pairs." and status(pg, b) == "auto_verified"     # taken back by the person


def test_an_order_that_ends_midway_leaves_what_it_has_joined_and_tells_the_number(client, pg, monkeypatch):
    """Each pair is joined by itself: «Стоп», a right taken away and a failure end the order between two of them."""
    from amemo import api, duplicates, merges
    from merge_support import status

    start(client)
    newer = [_clear_pair(pg, name)[1] for name in ("Пальчиковский В.В.", "Лебедев К.Н.", "Ершов И.П.")]
    activity = chat.Activity()
    told = "Merged: 1. Undo is on the record page."
    halted = told + " The rest did not work: ask again."

    def then(real, act):
        def call(*args, **more):
            out = real(*args, **more)
            act()
            return out
        return call

    def order(thread=None):
        return chat.respond(pg, key=uuid.uuid4(), question="Объедини дубликаты", login="test", owner="person:ann",
                            slot="linker", profile=PROFILE, activity=activity, thread=thread,
                            complete=lambda *_, **__: "None.")

    def joined():
        return [status(pg, b) for b in newer].count("superseded")

    def stop():
        activity.now("test", "linker").cancel.set()

    def close():                                            # what rights.choose does when Catalyst gets less
        pg.execute("UPDATE catalyst_policy_epoch SET epoch = epoch + 1 WHERE owner = 'person:ann'")

    def fail(*_):
        raise RuntimeError("the search has failed")

    with monkeypatch.context() as during:
        during.setattr(duplicates, "find", then(duplicates.find, stop))
        with pytest.raises(chat.ChatError, match="stopped"):
            order()
    assert joined() == 0
    with monkeypatch.context() as during:
        during.setattr(merges, "merge", then(merges.merge, stop))
        turn = order()
    assert (turn["answer"], turn["cut"], joined()) == (told, True, 1)
    with monkeypatch.context() as during:
        during.setattr(merges, "merge", then(merges.merge, close))
        with pytest.raises(api.Conflict, match="policy"):
            order(turn["thread"])
    turns = chat.history(pg, "test", "linker", PROFILE, os.environ, thread=turn["thread"], owner="person:ann")["turns"]
    assert ([t["answer"] for t in turns], joined()) == ([told, halted], 2)
    monkeypatch.setattr(chat, "_duplicate_pairs", fail)
    turn = order()
    assert (turn["answer"], turn["duplicates"], joined()) == (halted, None, 3) and "cut" not in turn


@pytest.mark.parametrize("question,order", [
    ("Объедини дубликаты", True), ("Пожалуйста, объединить все повторы", True), ("убери дубликаты, пожалуйста!", True),
    ("Merge the duplicates", True), ("join duplicate records", True), ("Убери явные повторы", True),
    ("убрать повторы записей", True), ("Убери повторы", False), ("Убери все повторы", False),
    ("Объединить дубликаты?", False), ("Merge duplicates?", False),
    ("Найди дубликаты", False), ("find duplicates", False), ("Не объединяй дубликаты", False),
    ("Убери повторы из этого текста", False), ("Как объединить дубликаты?", False), ("Объедини заметки", False),
])
def test_only_a_clear_order_joins_duplicates(question, order):
    assert chat.orders_joining(question) is order
    assert chat.wants_duplicates(question) or not order


@pytest.mark.parametrize("question,wanted", [
    ("Найди дубликаты", True), ("Покажи все дубликаты!", True), ("дубликаты?", True), ("find duplicates", True),
    ("Are there any duplicates?", True),
    ("Что я писал про поездку в Дублин?", False), ("Кто дублёр Иванова на проекте?", False),
    ("Что решили про дублирование каналов связи?", False), ("Запомни: счета дублируем бухгалтеру", False),
    ("Не ищи дубликаты, а найди заметку про X", False), ("why did we duplicate the payment service?", False),
])
def test_only_a_clear_request_goes_straight_to_the_duplicate_search(question, wanted):
    """C3: сразу к поиску дубликатов ведёт только явная просьба; остальное решает модель."""
    assert chat.wants_duplicates(question) is wanted


def test_what_is_new_begins_with_what_waits_for_the_person_and_tells_what_catalyst_did(client, pg, monkeypatch):
    """«Что нового?»: the questions of the page and his own work, in numbers and without a text of a record;
    a question on a topic is about the records of that topic only."""
    from amemo import review
    from amemo.catalyst import done

    start(client)
    note = {"kind": "note", "label": {"ru": "Кровля"}, "body": {"ru": "Кровля"}, "summary_plain": {"ru": "Кровля"},
            "basis": "author"}
    made = records.commit(pg, [Item("atom", note)], agent="person:ann")
    monkeypatch.setattr(done, "counts", lambda *_: {"compared": 3})
    seen = []
    question = "Что нового?"
    review.enqueue(pg, f"atm:{made.revisions[0].record_id}", "audit", agent="person:ann")
    assert client.get(V1 + "/chat/starters").json()["starters"][0] == "news"
    assert _respond(pg, question, seen, "Один вопрос ждёт вас.")["answer"] == "Один вопрос ждёт вас."
    assert seen[0]["waiting"] == [{"what": chat.NEWS_WAITING["rule"], "count": 1}]
    assert seen[0]["done"] == [{"what": chat.NEWS_DONE["compared"], "count": 3}]
    assert "Кровля" not in json.dumps(seen[0], ensure_ascii=False)
    _respond(pg, "Что нового по теме фасады?", seen)
    assert "waiting" not in seen[-1]


def test_a_job_that_waits_for_a_paid_key_is_told_in_the_talk(client, pg):
    """The jobs belong to the person in this base (app.state.catalyst_owner), not to the bare name of the talk."""
    from test_needs import paid

    start(client)
    note = {"kind": "note", "label": {"ru": "Кровля"}, "body": {"ru": "Кровля"}, "summary_plain": {"ru": "Кровля"},
            "basis": "author"}
    records.commit(pg, [Item("atom", note)], agent="person:ann")
    assert "news" not in client.get(V1 + "/chat/starters").json()["starters"]
    paid(pg, owner=client.app.state.catalyst_owner)
    assert client.get(V1 + "/chat/starters").json()["starters"][0] == "news"
    seen = []
    _respond(pg, "Что нового?", seen)
    assert seen[0]["waiting"] == [{"what": chat.NEWS_WAITING["paid"], "count": 1}]


def test_the_talk_has_words_for_every_kind_of_question_and_of_work():
    from amemo import needs
    from amemo.catalyst import done

    assert set(chat.NEWS_WAITING) == set(needs.CASES) - {"mine", "made_on", "key", "backup"}
    assert set(chat.NEWS_DONE) == set(done.GROUPS)


def test_catalyst_answers_what_is_new_over_http_and_never_moves_the_read_mark(client, pg):
    """4.7: «что нового (по теме)» в чате — «Новое» видимых кристаллов карточками, без поиска по словам; отметка
    «прочитано» остаётся, где была; пустой ответ — одна короткая фраза."""
    from amemo import api

    start(client)
    main = pg.execute("SELECT amemo_main_crystal()").fetchone()[0]
    msg = {"client_key": str(uuid.uuid4()), "message": "What's new?", "profile": PROFILE}
    empty = client.post(SLOT, json=msg)
    assert empty.status_code == 200, empty.text
    assert empty.json()["answer"] == "Nothing new." and empty.json()["sources"] == []
    decision = {"kind": "decision", "label": {"en": "Import: Boris decided"},
                "summary_plain": {"en": "Import: Boris decided"}, "basis": "author"}
    records.commit(pg, [Item("atom", decision)], agent="person:boris")
    records.commit(pg, [Item("atom", {**decision, "label": {"en": "Mine"}, "summary_plain": {"en": "Mine"}})],
                   agent="person:ann")
    before = api.crystal_news(pg, main, owner="person:ann", agent="person:ann")
    assert before["unread"] == 1
    reply = client.post(SLOT, json={**msg, "client_key": str(uuid.uuid4()), "thread": empty.json()["thread"]})
    assert reply.status_code == 200, reply.text
    turn = reply.json()
    assert turn["answer"] == "Boris made one decision."
    assert [s["label"] for s in turn["sources"]] == ["Import: Boris decided"]
    # the card says what happened and who did it, in its own field
    assert turn["sources"][0]["event"].startswith("Decision") and "boris" in turn["sources"][0]["event"].lower()
    after = api.crystal_news(pg, main, owner="person:ann", agent="person:ann")
    assert (after["unread"], after["mark"]) == (before["unread"], before["mark"])


@pytest.mark.parametrize("question,topic", [
    ("Что нового?", ""), ("что нового в кристалле?", ""), ("Что новенького в моих заметках", ""),
    ("Что нового по теме ветер?", "ветер"), ("Какие новости про фасады?", "фасады"),
    ("Что изменилось в СП 20.13330 после 2016 года?", "СП 20.13330 после 2016 года"),
    ("What's new?", ""), ("What's new about tariffs?", "tariffs"),
    ("Где я писал про ветер?", None), ("Новая заметка о фасадах", None), ("Что нужно изменить в узле?", None),
    ("How do I add something new?", None),
])
def test_the_topic_of_a_news_question(question, topic):
    """4.7: «что нового (по теме X)» узнаётся по словам; остальные вопросы — не новости (None)."""
    assert chat.news_topic(question) == topic


def _respond(pg, question, seen, answer="Ответ из базы."):
    def complete(_client, _model, prompt, env):
        seen.append(json.loads(prompt.split("\n", 1)[1]))
        return answer

    return chat.respond(pg, key=uuid.uuid4(), question=question, login="test", owner="person:ann", slot="linker",
                        profile=PROFILE, complete=complete)


def test_a_question_with_a_topic_and_no_news_is_an_ordinary_question(client, pg):
    """Review of PR 275 (news-swallows-questions): «Что изменилось в СП …» with no event on that topic is not
    answered «Нового нет.» without a search: it goes to the model as any question. With an event it is news."""
    start(client)
    seen = []
    turn = _respond(pg, "Что изменилось в СП 20.13330 после 2016 года?", seen)
    assert turn["answer"] == "Ответ из базы." and seen and "news_events" not in seen[-1]
    decision = {"kind": "decision", "label": {"ru": "Решение по СП 20.13330"},
                "summary_plain": {"ru": "Решение по СП 20.13330"}, "basis": "author"}
    records.commit(pg, [Item("atom", decision)], agent="person:boris")
    seen.clear()
    turn = _respond(pg, "Что нового по теме СП 20.13330?", seen, "Борис принял решение.")
    assert [e["label"] for e in seen[-1]["news_events"]] == ["Решение по СП 20.13330"]


def test_news_without_a_link_to_the_cloud_crystal_says_so(client, pg, monkeypatch):
    """Review of PR 275 (news-offline): a cloud crystal that cannot be asked gives «Нет связи с облачным
    кристаллом.», not «Нового нет.»; its cached news, not chosen by the topic, is no answer to a question on one."""
    from amemo import api, sync

    start(client)
    real = api.crystal_news

    def unreachable(*args, **kwargs):
        raise sync.SyncError("no link")

    monkeypatch.setattr(api, "crystal_news", unreachable)
    seen = []
    assert _respond(pg, "Что нового?", seen)["answer"] in chat.NEWS_OFFLINE.values()
    assert not seen                                                     # no model call for that line
    decision = {"kind": "decision", "label": {"ru": "Кровля"}, "summary_plain": {"ru": "Кровля"}, "basis": "author"}
    records.commit(pg, [Item("atom", decision)], agent="person:boris")

    def cached(conn, crystal, **kwargs):
        return {**real(conn, crystal, **{**kwargs, "topic": None}), "topic": None, "offline": True}

    monkeypatch.setattr(api, "crystal_news", cached)
    turn = _respond(pg, "Что нового про фасады?", seen)
    assert turn["answer"] == "Ответ из базы." and "news_events" not in seen[-1]
    seen.clear()
    turn = _respond(pg, "Что нового?", seen, "Одно решение.")
    assert [e["label"] for e in seen[-1]["news_events"]] == ["Кровля"]
    assert turn["answer"].endswith(tuple(chat.NEWS_OFFLINE.values()))
