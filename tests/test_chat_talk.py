"""The talk with Catalyst (0089): the theme of every exchange, the follow-up questions, a question in work that stays
from its start, «Стоп», the news for other windows and one order for questions and jobs."""
import json
import os
import re
import threading
import uuid
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

import pytest
from psycopg.types.json import Jsonb

from amemo import limits, records, rights
from amemo.agents import chat, chat_followups
from amemo.catalyst import memory_policy, recovery, scope
from amemo.maintenance.executors import Result, Usage
from amemo.records import Item
from test_agent_chat import AGENTS, PROFILE, SLOT, V1, client  # noqa: F401 — client: with the local fake client
from test_catalyst_orchestrator import dialogue_run  # noqa: F401 — dialogue_run: a client with a scripted job
from test_chat_threads import THREADS, _http_login, connected  # noqa: F401 — connected: with Catalyst chosen

OWNER = "person:ann"
AGENT = {"slot": "linker", "connected": True, "available": True, "client": "codex", "model": "gpt-5.5-codex"}


def talk(conn, replies, question="Вопрос", *, login="ann", profile=PROFILE, key=None, seen=None, **more):
    """One exchange whose model gives these replies one after another: a text, a failure, or a function that writes
    the reply while the question is in work."""
    said = iter(replies if isinstance(replies, list) else [replies])

    def complete(_client, _model, prompt, _env, **_effort):
        if seen is not None:
            seen.append((prompt.split("\n", 1)[0], json.loads(prompt.split("\n", 1)[1])))
        reply = next(said)
        if isinstance(reply, Exception):
            raise reply
        return reply() if callable(reply) else reply
    return chat.respond(conn, login=login, owner=OWNER, slot="linker", profile=profile, key=key or uuid.uuid4(),
                        question=question, env=os.environ, complete=complete, **more)


def opened(conn, thread, *, login="ann", **more):
    return chat.history(conn, login, "linker", PROFILE, os.environ, thread, owner=OWNER, **more)


# ---------- themes ----------

def test_the_theme_line_leaves_the_reply_before_the_questions():
    assert chat.split_theme("Да.\n\n<theme>Насосы</theme>\n<followups>\nА ещё?\n</followups>") == (
        "Да.\n\n\n<followups>\nА ещё?\n</followups>", "Насосы")
    assert chat.split_theme("Да. <theme>Насосы\n<followups>\nА ещё?") == ("Да. \n<followups>\nА ещё?", "Насосы")
    assert chat.split_theme("<theme>one</theme>\nYes.\n<THEME>two</THEME>") == ("Yes.", "two")
    assert chat.split_theme("Да.\n<theme>\nНасосы\n</theme>") == ("Да.", "\nНасосы\n")
    assert chat.split_theme("Да.\n<theme>Насосы<followups>\nА ещё?") == ("Да.\n<followups>\nА ещё?", "Насосы")
    assert chat.split_theme("Без строки.") == ("Без строки.", None)
    # a JSON object stays whole when the model put the tag into its field and never closed it
    for rest in ('"}', '","grouping":null}', '"\n}'):
        assert chat.split_theme('{"answer":"Да.","theme":"<theme>Насосы' + rest) == (
            '{"answer":"Да.","theme":"' + rest, "Насосы")
    assert chat.split_theme('Да.\n<theme>Насосы "Гном"') == ("Да.", 'Насосы "Гном"')


@pytest.mark.parametrize("raw,current,name", [
    ("Насосы и вентили", None, "Насосы и вентили"), (" «Насосы».", "Вентили", "Насосы"), ("насосы", "Насосы", "Насосы"),
    ("same", "Насосы", "Насосы"), ("Та же тема", "Насосы", "Насосы"), ("same", None, None), (" ", "Насосы", None),
    (None, "Насосы", None), ("<private>x</private>", None, None), ("а\x00б", None, None),
    ("б" * 60, None, "б" * 39 + "…"),
])
def test_the_name_of_a_theme_is_cleaned_or_left_out(raw, current, name):
    assert chat.clean_theme(raw, current) == name


def test_every_exchange_keeps_the_name_of_its_theme(connected, pg):  # noqa: F811
    seen = []
    first = talk(pg, "Два насоса.\n<theme>Насосы</theme>\n<followups>\nА вентили?\n</followups>", seen=seen)
    assert (first["answer"], first["theme"], first["followups"]) == ("Два насоса.", "Насосы", ["А вентили?"])
    thread = first["thread"]
    assert talk(pg, "Да.\n<theme>same</theme>", thread=thread, seen=seen)["theme"] == "Насосы"
    assert talk(pg, "Без строки.", thread=thread, seen=seen)["theme"] is None
    assert talk(pg, "Пять.\n<theme>Вентили</theme>", thread=thread, seen=seen)["theme"] == "Вентили"
    # the theme so far is that of the latest exchange that has one, from the same exchanges the model reads
    assert [payload["talk_theme"] for _, payload in seen] == [None, "Насосы", "Насосы", "Насосы"]
    assert all("<theme>" in asked for asked, _ in seen)
    assert [t["theme"] for t in opened(pg, thread)["turns"]] == ["Насосы", "Насосы", None, "Вентили"]


def test_a_reply_that_is_a_json_object_names_its_theme_inside(connected, pg):  # noqa: F811
    first = talk(pg, json.dumps({"remember": "Fridays", "answer": "Noted.", "theme": "Weekly review",
                                 "followups": ["When is it?", 7, "When is it?", "- Who comes?"]}))
    assert (first["answer"], first["theme"]) == ("Noted.", "Weekly review")
    assert first["followups"] == ["When is it?", "Who comes?"]
    # the reply that only chose the kind has no say in the theme; the one that answers has
    again = talk(pg, ['{"action":"organize"}\n<theme>Wrong</theme>',
                      json.dumps({"answer": "No group.", "grouping": None, "theme": "same"})], thread=first["thread"])
    assert (again["answer"], again["theme"]) == ("No group.", "Weekly review")
    for named in ("<theme>Valves</theme>", "<theme>Valves"):                 # the tags inside the field
        tagged = talk(pg, json.dumps({"answer": "No group.", "grouping": None, "theme": named}), task="organize")
        assert (tagged["answer"], tagged["theme"]) == ("No group.", "Valves")
    # the application's own words belong to no theme
    news = talk(pg, '{"action":"news","topic":""}\n<theme>Wrong</theme>', thread=first["thread"])
    assert (news["answer"], news["theme"]) == ("Nothing new.", None)


def test_a_forgotten_exchange_forgets_its_theme(connected, pg):  # noqa: F811
    turn, mine, first = (talk(pg, "О болезни.\n<theme>Болезнь</theme>") for _ in range(3))
    chat.rename_thread(pg, "ann", "linker", mine["thread"], "Моё")
    later = talk(pg, "Да.\n<theme>same</theme>", thread=first["thread"])
    forgotten = [turn["id"], mine["id"], later["id"]]
    rec = records.commit(pg, [Item("atom", {"kind": "note", "label": {"ru": "Болезнь"}, "body": {"ru": "Болезнь"}})],
                         agent=OWNER).revisions[0]
    memory_policy.register(pg, rec.record_id, owner=OWNER, partition="linker", purpose="agreement", sources=None)
    pg.execute("UPDATE agent_chat_turn SET memory_context=%s WHERE client_key=ANY(%s::uuid[])",
               ([rec.revision_id], forgotten))
    memory_policy.invalidate(pg, OWNER, [rec.record_id])
    assert pg.execute("SELECT question, answer, theme FROM agent_chat_turn WHERE client_key=ANY(%s::uuid[])",
                      (forgotten,)).fetchall() == [("", "", None)] * 3

    def names():
        listed = {t["id"]: t["title"] for t in chat.threads(pg, "ann", "linker", owner=OWNER)["threads"]}
        return [listed[t["thread"]] for t in (turn, mine, first)]
    # the talk it gave its name to loses that name, until the next theme; one named by hand or by another keeps it
    assert names() == ["…", "Моё", "Болезнь"]
    talk(pg, "Да.\n<theme>Вентили</theme>", thread=turn["thread"])
    assert names() == ["Вентили", "Моё", "Болезнь"]


def test_a_long_chat_is_read_whole(connected, pg):  # noqa: F811
    turn = talk(pg, "Первый.\n<theme>Насосы</theme>")
    pg.execute("INSERT INTO agent_chat_turn (login, slot, profile, client_key, question, answer, sources, thread, "
               "memory_context, policy_epoch, policy_crystals) SELECT login, slot, profile, gen_random_uuid(), "
               "'q' || g, 'a', sources, thread, memory_context, policy_epoch, policy_crystals FROM agent_chat_turn, "
               "generate_series(1, 44) g")
    turns = opened(pg, turn["thread"])["turns"]
    assert len(turns) == 45 and turns[0]["id"] == turn["id"]


def test_a_talk_is_read_while_nobody_can_answer(connected, pg):  # noqa: F811
    turn = talk(pg, "Два.", "Сколько насосов?")
    chat.configure(pg, "linker", None, os.environ)
    assert [t["answer"] for t in opened(pg, turn["thread"])["turns"]] == ["Два."]


# ---------- the questions under an answer ----------

def questions(conn, thread, reply="<followups>\nА вентили?\n</followups>", calls=None):
    def complete(_client, _model, prompt, _env, **_effort):
        if calls is not None:
            calls.append(json.loads(prompt.split("\n", 1)[1]))
        if isinstance(reply, Exception):
            raise reply
        return reply
    return chat_followups.ask(conn, None, login="ann", owner=OWNER, jobs_owner="", slot="linker", thread=thread,
                              env=os.environ, complete=complete)["questions"]


def test_an_answer_without_questions_gets_them_once(connected, pg):  # noqa: F811
    turn = talk(pg, "Два насоса.")
    assert turn["followups"] == [] and turn["followups_pending"]
    calls = []
    assert questions(pg, turn["thread"], calls=calls) == ["А вентили?"]
    assert calls == [{"question": "Вопрос", "answer": "Два насоса."}]
    assert questions(pg, turn["thread"], calls=calls) == ["А вентили?"] and len(calls) == 1
    [kept] = opened(pg, turn["thread"])["turns"]
    assert kept["followups"] == ["А вентили?"] and not kept["followups_pending"]
    # an answer that came with its questions, or with none to ask, is not asked about again
    talk(pg, "Привет!\n<followups></followups>", thread=turn["thread"])
    assert questions(pg, turn["thread"], calls=calls) == [] and len(calls) == 1
    # a run that failed is kept as «none»: the page does not ask in a circle
    talk(pg, "Пять.", thread=turn["thread"])
    assert questions(pg, turn["thread"], chat.ChatError(503, "timeout", "late"), calls) == [] and len(calls) == 2
    assert questions(pg, turn["thread"], calls=calls) == [] and len(calls) == 2


def test_an_answer_that_is_no_longer_shown_is_not_sent_to_a_model(connected, pg):  # noqa: F811
    turn, calls = talk(pg, "Два насоса."), []
    rec = records.commit(pg, [Item("atom", {"kind": "note", "label": {"ru": "Насос"}, "body": {"ru": "Насос"}})],
                         agent=OWNER).revisions[0]
    pg.execute("UPDATE agent_chat_turn SET memory_context=%s WHERE client_key=%s", ([rec.revision_id], turn["id"]))
    assert len(opened(pg, turn["thread"])["turns"]) == 1
    rights.choose(pg, OWNER, "catalyst", seen=rights.version(pg, OWNER), sort="own", mode="deny")
    [closed] = opened(pg, turn["thread"])["turns"]
    assert (closed["answer"], closed["withheld"], closed["followups_pending"]) == ("", True, False)
    with pytest.raises(chat.ChatError) as refused:
        questions(pg, turn["thread"], calls=calls)
    assert refused.value.code == "policy_changed" and not calls


def test_an_answer_made_under_other_rights_stays_and_is_not_sent_to_a_model(connected, pg):  # noqa: F811
    turn, calls = talk(pg, "Два насоса."), []
    scope.revoke(pg, OWNER)
    [shown] = opened(pg, turn["thread"])["turns"]
    assert shown["answer"] == "Два насоса." and shown["followups_pending"]
    assert questions(pg, turn["thread"], calls=calls) == [] and not calls
    assert not opened(pg, turn["thread"])["turns"][0]["followups_pending"]              # and it is not asked again


def test_the_questions_can_be_turned_off(connected, pg):  # noqa: F811
    settings = V1 + "/catalyst/settings"
    assert connected.get(settings).json()["followups"] is True
    before = talk(pg, "Да.\n<followups>\nА ещё?\n</followups>")
    revision = "SELECT revision FROM catalyst_settings"
    stood = pg.execute(revision).fetchone()
    assert connected.put(settings, json={"followups": "no"}).status_code == 400
    assert connected.put(settings, json={"followups": False}).json()["followups"] is False
    assert pg.execute(revision).fetchone() == stood                     # a step of a job that runs is not fenced out
    seen = []
    turn = talk(pg, "Да.\n<theme>Насосы</theme>", thread=before["thread"], seen=seen)
    assert "<theme>" in seen[0][0] and "<followups>" not in seen[0][0].replace(chat.THEME, "")
    assert turn["theme"] == "Насосы"
    assert [(t["followups"], t["followups_pending"]) for t in opened(pg, turn["thread"])["turns"]] == [([], False)] * 2
    assert questions(pg, turn["thread"], calls=seen) == [] and len(seen) == 1
    connected.put(settings, json={"followups": True})
    assert [t["followups"] for t in opened(pg, turn["thread"])["turns"]] == [["А ещё?"], []]


def test_a_job_gets_its_questions_too(dialogue_run, pg, monkeypatch):  # noqa: F811
    http, state, body, _, _ = dialogue_run
    thread = http.post(V1 + "/catalyst/dialogue", json=body).json()["thread"]
    asked = []
    monkeypatch.setattr(chat, "_agents", lambda *_: [AGENT])
    monkeypatch.setattr(chat_followups.providers, "efforts", lambda *_: ["high", "low", "medium"])
    monkeypatch.setattr(chat, "completion", lambda _c, _m, prompt, _env, **more: asked.append((prompt, more)) or (
        "<followups>\nWhat changed?\n</followups>"))
    route = f"{V1}/chat/threads/linker/{thread}/followups"
    items = f"{V1}/catalyst/dialogue/threads/{thread}"
    assert http.post(route).json() == {"questions": []}                 # it still works: nothing is asked or kept
    for _ in range(2):
        assert recovery.tick(state.pool.connection, state.catalyst_registry, state.catalyst_owner, lambda: True)
    [item] = http.get(items).json()["items"]
    assert item["followups"] == [] and item["followups_pending"] and not asked
    assert http.post(route).json() == http.post(route).json() == {"questions": ["What changed?"]}
    [(prompt, more)] = asked
    assert json.loads(prompt.split("\n", 1)[1]) == {"question": body["context"]["message"],
                                                    "answer": "Original analysis\n\nIndependent synthesis"}
    assert more == {"timeout": chat_followups.TIMEOUT, "effort": "low"}
    [item] = http.get(items).json()["items"]
    assert item["followups"] == ["What changed?"] and not item["followups_pending"]


# ---------- a question in work ----------

def test_a_question_is_kept_from_its_start(connected, pg):  # noqa: F811
    first = talk(pg, "Два.")
    activity, during = chat.Activity(), {}

    def works():
        during["asking"] = chat.connections(pg, os.environ, login="ann", activity=activity)["asking"]
        during["chat"] = opened(pg, first["thread"], activity=activity)
        return "Пять."
    key = str(uuid.uuid4())
    turn = talk(pg, works, "Сколько вентилей?", key=key, thread=first["thread"], activity=activity)
    asking = during["asking"]
    assert asking == {"id": key, "thread": first["thread"], "question": "Сколько вентилей?", "task": "ask",
                      "client": "codex", "created_at": turn["created_at"], "state": "working",
                      "stage": "working", "reason": None}
    assert [t["id"] for t in during["chat"]["turns"]] == [first["id"]] and during["chat"]["unanswered"] == [asking]
    after = opened(pg, first["thread"], activity=activity)
    assert after["turns"] == [first, turn] and after["unanswered"] == []
    assert turn["answered_at"] > turn["created_at"] > first["answered_at"]
    assert chat.connections(pg, os.environ, login="ann", activity=activity)["asking"] is None


def test_a_question_without_an_answer_stays_and_is_asked_again(connected, pg):  # noqa: F811
    activity, key, seen = chat.Activity(), str(uuid.uuid4()), []
    with pytest.raises(chat.ChatError) as failed:
        talk(pg, chat.ChatError(503, "auth_required", "sign in"), "Где насосы?", key=key, activity=activity)
    [chat_] = chat.threads(pg, "ann", "linker", owner=OWNER)["threads"]
    assert failed.value.extra["question_thread"] == chat_["id"]     # the page learns where its first question stands
    [kept] = opened(pg, chat_["id"], activity=activity)["unanswered"]
    assert (kept["id"], kept["question"], kept["client"]) == (key, "Где насосы?", "codex")
    assert (kept["state"], kept["reason"], kept["stage"]) == ("failed", "auth_required", None)
    # a service that has just started knows nothing of the failure: the question is there, whole and cut off
    [kept] = opened(pg, chat_["id"], activity=chat.Activity())["unanswered"]
    assert (kept["question"], kept["state"], kept["reason"]) == ("Где насосы?", "interrupted", None)
    # it never enters the next prompt, and asks for no questions under an answer
    assert talk(pg, "Привет!", "Привет", thread=chat_["id"], seen=seen)["thread"] == chat_["id"]
    assert seen[0][1]["history"] == []
    with pytest.raises(chat.ChatError) as changed:
        talk(pg, "Нет.", "Где вентили?", key=key)
    assert changed.value.code == "key_reused"
    # asked again it stands at the end of its own chat, also when the page has lost the name of the chat
    turn = talk(pg, "В цехе.", "Где насосы?", key=key, seen=seen, activity=activity)
    now = opened(pg, chat_["id"], activity=activity)
    assert [t["question"] for t in now["turns"]] == ["Привет", "Где насосы?"] and now["unanswered"] == []
    # and it is never answered twice, whatever model was chosen meanwhile
    chat.configure(pg, "linker", "codex:gpt-5.4", os.environ)
    assert talk(pg, "Не там.", "Где насосы?", key=key, profile="codex:gpt-5.4", seen=seen) == turn and len(seen) == 2


def test_only_an_answer_pushes_the_oldest_chat_out(connected, pg, monkeypatch):  # noqa: F811
    monkeypatch.setattr(chat, "THREAD_LIMIT", 2)
    first, second = talk(pg, "Два."), talk(pg, "Пять.")
    activity, key = chat.Activity(), str(uuid.uuid4())

    def kept():
        return [t["id"] for t in chat.threads(pg, "ann", "linker", owner=OWNER)["threads"]]

    def pressed():
        assert len(kept()) == 4                             # the chat of the question in work is there too
        assert activity.stop("ann", "linker", key)
        return "Поздно."
    with pytest.raises(chat.ChatError):
        talk(pg, chat.ChatError(503, "usage_limit", "later"), "Где насосы?")
    with pytest.raises(chat.ChatError) as stopped:
        talk(pg, pressed, "Где вентили?", key=key, activity=activity)
    assert stopped.value.code == "stopped"
    asked = kept()[:2]                                      # both questions are kept, and both chats with an answer
    assert kept() == [*asked, second["thread"], first["thread"]]
    assert [opened(pg, t["thread"])["turns"] for t in (first, second)] == [[first], [second]]
    third = talk(pg, "Семь.")
    assert kept() == [third["thread"], *asked, second["thread"]]


def test_one_question_at_a_time_and_the_refusal_names_the_chat_that_works(connected, pg):  # noqa: F811
    login, refused = _http_login(connected), []
    first, key = talk(pg, "Два.", "Сколько насосов?", login=login), str(uuid.uuid4())

    def works():
        assert connected.get(AGENTS).json()["asking"]["id"] == key
        body = {"profile": PROFILE, "message": "А вентилей?"}
        refused.append(connected.post(SLOT, json={**body, "client_key": key, "thread": first["thread"]}))
        refused.append(connected.post(SLOT, json={**body, "client_key": str(uuid.uuid4())}))
        refused.append(connected.delete(f"{THREADS}/{first['thread']}"))
        return "Пять."
    talk(pg, works, "А вентилей?", key=key, login=login, thread=first["thread"],
         activity=connected.app.state.keeper_activity)
    assert [(r.status_code, r.json()["code"], r.json()["thread"], r.json()["thread_title"]) for r in refused] == [
        (409, "chat_busy", first["thread"], "Сколько насосов?")] * 3
    shown = connected.get(SLOT, params={"profile": PROFILE, "thread": first["thread"]}).json()
    assert [t["answer"] for t in shown["turns"]] == ["Два.", "Пять."] and shown["unanswered"] == []


# ---------- «Стоп» ----------

@pytest.mark.parametrize("run", [1, 2])
def test_stop_kills_the_run_and_keeps_the_question(connected, pg, monkeypatch, run):  # noqa: F811
    login, key, activity = _http_login(connected), str(uuid.uuid4()), connected.app.state.keeper_activity
    pressed, runs = [], []

    def press():
        pressed.append(connected.post(SLOT + "/stop", json={"client_key": key}).json())
    button = threading.Thread(target=press)

    def spawn(argv, *, cancel, **_kw):
        runs.append(argv)
        if len(runs) < run:                                 # the run that only chooses the kind of the answer
            Path(argv[argv.index("--output-last-message") + 1]).write_text('{"search":"насос"}', encoding="utf-8")
            return Result("done", None, usage=Usage(10, 0, 0, 2))
        button.start()
        assert cancel.wait(10)
        return Result("failed", "cancelled", usage=Usage(30, 0, 0, 5))
    monkeypatch.setattr(chat.executors, "spawn", spawn)
    with pytest.raises(chat.ChatError) as stopped:
        chat.respond(pg, login=login, owner=OWNER, slot="linker", profile=PROFILE, key=key, question="Где насосы?",
                     env=os.environ, activity=activity)
    button.join()
    assert (stopped.value.status, stopped.value.code) == (409, "stopped") and pressed == [{"stopped": True}]
    assert len(runs) == run                                 # nothing is started after a stop
    # its tokens are in the statistics; the status line shows no failure
    assert pg.execute("SELECT state, reason, input, output FROM model_run ORDER BY started_at, id").fetchall() == [
        ("done", None, 10, 2)] * (run - 1) + [("failed", "cancelled", 30, 5)]
    assert connected.get(AGENTS).json()["activity"] == {"state": "idle", "reason": None}
    [chat_] = connected.get(THREADS).json()["threads"]
    for known in (activity, chat.Activity()):               # and after a restart of the service
        [kept] = opened(pg, chat_["id"], login=login, activity=known)["unanswered"]
        assert (kept["id"], kept["question"], kept["state"], kept["reason"]) == (key, "Где насосы?", "stopped", None)
    assert connected.post(SLOT + "/stop", json={"client_key": key}).json() == {"stopped": False}
    assert connected.post(SLOT + "/stop", json={"client_key": "x"}).status_code == 400
    assert connected.post(SLOT + "/stop", json={}).status_code == 400
    assert talk(pg, "В цехе.", "Где насосы?", key=key, login=login)["answer"] == "В цехе."
    assert opened(pg, chat_["id"], login=login)["unanswered"] == []


def test_stop_cancels_the_own_search_of_the_application(connected, pg, monkeypatch):  # noqa: F811
    activity, key, done = chat.Activity(), str(uuid.uuid4()), []
    button = threading.Thread(target=lambda: done.append(chat.stop(activity, "ann", "linker", key)))

    def search(conn, **_kw):
        button.start()
        conn.execute("SELECT pg_sleep(15)")
        done.append("searched to the end")
    monkeypatch.setattr(chat.duplicates, "find", search)
    with pytest.raises(chat.ChatError) as stopped:
        talk(pg, [], "Найди дубликаты", key=key, activity=activity)
    button.join()
    assert stopped.value.code == "stopped" and done == [{"stopped": True}]
    [chat_] = chat.threads(pg, "ann", "linker", owner=OWNER)["threads"]
    [kept] = opened(pg, chat_["id"], activity=activity)["unanswered"]
    assert (kept["id"], kept["state"]) == (key, "stopped")


def test_a_stop_after_the_answer_came_is_too_late():
    activity, asking = chat.Activity(), chat.Asking("a", "t", "Вопрос", "ask", PROFILE, "")
    activity.begin("ann", "linker", asking)
    assert activity.stop("ann", "linker", "b") is None and activity.stop("bob", "linker", "a") is None
    activity.save(asking)
    assert activity.stop("ann", "linker", "a") is None and not asking.cancel.is_set()
    late = chat.Asking("a", "t", "Вопрос", "ask", PROFILE, "")
    activity.begin("ann", "linker", late)
    assert activity.stop("ann", "linker", "a") is late
    for step in (lambda: activity.save(late), lambda: activity.stage(late, "answering"), late.go_on):
        with pytest.raises(chat.ChatError, match="stopped"):
            step()


# ---------- news for the other windows ----------

def heard_by(http, login):
    """The events of a window whose stream is open for the talk of this login."""
    told = []
    http.app.state.relay.tabs[login] = SimpleNamespace(id=login, crystals=[], marks=set(), talk=login,
                                                       push=lambda event, data: told.append((event, data)))
    return told


def test_other_windows_hear_that_the_talk_changed_and_no_word_of_it(connected, monkeypatch):  # noqa: F811
    told, others = heard_by(connected, _http_login(connected)), heard_by(connected, "bob")
    replies = iter(["Два.", "<followups>\nА вентили?\n</followups>", chat.ChatError(503, "auth_required", "sign in")])

    def completion(*_args, **_kw):
        reply = next(replies)
        if isinstance(reply, Exception):
            raise reply
        return reply
    monkeypatch.setattr(chat, "completion", completion)
    body = {"profile": PROFILE, "message": "Сколько насосов?", "client_key": str(uuid.uuid4())}
    thread = connected.post(SLOT, json=body).json()["thread"]
    news = ("talk", {"thread": thread})
    assert told == [news] * 2                                           # it is asked, it is answered
    assert connected.post(SLOT, json=body).status_code == 200 and len(told) == 2           # nothing new
    for _ in range(2):                                                  # the kept questions are no news either
        assert connected.post(f"{THREADS}/{thread}/followups").json() == {"questions": ["А вентили?"]}
    assert told == [news] * 3
    failed = {**body, "client_key": str(uuid.uuid4()), "thread": thread}
    assert connected.post(SLOT, json=failed).json()["code"] == "auth_required" and told == [news] * 5
    connected.patch(f"{THREADS}/{thread}", json={"title": "Насосы"}).raise_for_status()
    connected.delete(f"{THREADS}/{thread}").raise_for_status()
    assert told == [news] * 7 and others == []


def test_other_windows_hear_of_a_job(dialogue_run):  # noqa: F811
    http, _, body, _, _ = dialogue_run
    told = heard_by(http, _http_login(http))
    thread = http.post(V1 + "/catalyst/dialogue", json=body).json()["thread"]
    assert told == [("talk", {"thread": thread})]


def test_a_window_may_listen_to_the_talk_alone(connected, monkeypatch):  # noqa: F811
    monkeypatch.setattr(limits, "LIVE_TABS", 0)                         # the stream itself never ends: stop before it
    assert connected.get(V1 + "/live").json()["code"] == "bad_request"
    assert connected.get(V1 + "/live", params={"talk": "true"}).json()["code"] == "live_full"


# ---------- one order ----------

def test_questions_and_jobs_stand_in_one_order_of_time(dialogue_run, pg, monkeypatch):  # noqa: F811
    http, state, body, _, _ = dialogue_run
    monkeypatch.setattr(chat, "_agents", lambda *_: [AGENT])
    login = _http_login(http)
    first = talk(pg, "Два.", login=login)
    thread = http.post(V1 + "/catalyst/dialogue", json={**body, "thread": first["thread"]}).json()["thread"]
    last = talk(pg, "Пять.", login=login, thread=thread)

    def job():
        [item] = http.get(f"{V1}/catalyst/dialogue/threads/{thread}").json()["items"]
        return item["created_at"], item["answered_at"]

    def when(*times):
        return [datetime.fromisoformat(t) for t in times]
    asked, answered = job()
    assert answered is None and when(first["answered_at"]) < when(asked) < when(last["created_at"])
    for _ in range(2):
        assert recovery.tick(state.pool.connection, state.catalyst_registry, state.catalyst_owner, lambda: True)
    assert job()[0] == asked and when(last["answered_at"]) < when(job()[1])


# ---------- the length of an answer ----------

@pytest.mark.parametrize("task,reply,briefly", [
    ("ask", "Два.", ["Write short and plain."]), ("statistics", "Два.", ["concisely"]),
    ("duplicates", "Нет.", ["Say in one or two sentences"]),
])
def test_every_answer_has_the_length_the_person_chose(connected, pg, task, reply, briefly):  # noqa: F811
    from amemo.catalyst.team import styles

    def asked(detail):
        config = {} if detail is None else {"style": "own", "styles": {"own": {**styles.presets()["companion"],
                                                                                "id": "own", "detail": detail}}}
        if detail:
            pg.execute("INSERT INTO catalyst_team (owner, config) SELECT (value #>> '{}') || '/' || %s, %s FROM meta "
                       "WHERE key='base_id' ON CONFLICT (owner) DO UPDATE SET config=excluded.config",
                       (OWNER, Jsonb(config)))
        seen = []
        talk(pg, reply, task=task, seen=seen)
        return seen[-1][0]
    brief = asked(None)                                     # nothing chosen: the companion, brief as before
    assert asked("brief") == brief and all(words in brief for words in briefly)
    for detail in ("balanced", "detailed"):
        longer = asked(detail)
        assert f"{detail} detail" in longer
        assert not re.search("short and plain|one or two sentences|concisely", longer)
