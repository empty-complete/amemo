"""Чаты с Каталистом: отдельные разговоры с границами, перенос прежней переписки миграцией 0041, первые вопросы по
состоянию кристалла, блок следующих вопросов из того же ответа модели и имя на языке интерфейса."""
import hashlib
import json
import os
import re
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from amemo import db, lang, records, sync_schema
from amemo.agents import chat
from amemo.records import Item
from test_agent_chat import PROFILE, V1, client, start  # noqa: F401 — client: фикстура с локальным клиентом-заменой

THREADS = V1 + "/chat/threads/linker"
SLOT = V1 + "/chat/conversations/linker"


@pytest.fixture
def connected(client):  # noqa: F811
    start(client)
    return client


def ask(conn, question, *, thread=None, login="ann", reply=None, seen=None):
    def complete(_client, _model, prompt, _env):
        payload = json.loads(prompt.split("\n", 1)[1])
        if seen is not None:
            seen.append(payload["history"])
        return reply if reply is not None else f"Ответ на «{question}»."
    return chat.respond(conn, login=login, owner="person:ann", slot="linker", profile=PROFILE, key=uuid.uuid4(),
                        question=question, env=os.environ, complete=complete, thread=thread)


def _http_login(http):
    agent = http.get(V1 + "/session").json()["agent"]
    return hashlib.sha256(f"agent:{agent}".encode()).hexdigest()


def test_legacy_exchange_is_readable_but_never_enters_a_new_prompt(connected, pg):
    login = _http_login(connected)
    turn = ask(pg, "legacy exchange", login=login)
    pg.execute("UPDATE agent_chat_turn SET policy_crystals=NULL WHERE client_key=%s", (turn["id"],))
    response = connected.get(SLOT, params={"profile": PROFILE, "thread": turn["thread"]})
    assert response.status_code == 200
    assert response.json()["turns"] == [turn]
    seen = []
    ask(pg, "continue", thread=turn["thread"], login=login, seen=seen)
    assert seen == [[]]


def test_followup_block_is_stripped_and_bounded():
    text, questions = chat.split_followups(
        "Нашёл две записи [1].\n\n<followups>\n- Что ещё о датчиках?\n2. Как их связать?\nКак их связать?\n"
        "Покажи статистику\nЛишний четвёртый\n</followups>")
    assert text == "Нашёл две записи [1]."
    assert questions == ["Что ещё о датчиках?", "Как их связать?", "Покажи статистику"]
    assert chat.split_followups("Без блока.") == ("Без блока.", None)        # not asked yet, unlike an empty block
    assert chat.split_followups("Привет!\n<followups></followups>") == ("Привет!", [])
    assert chat.split_followups("Ответ.\n<followups>\nОборван?") == ("Ответ.", ["Оборван?"])


def test_the_name_and_the_words_follow_the_interface_language():
    ru, en = chat.instructions("ru"), chat.instructions("en")
    assert ru.startswith("You are Каталист.") and "никогда не Catalyst" in ru
    assert "семя — Семя — запись без подтверждённых связей." in ru and "<followups>" not in ru
    assert en.startswith("You are Catalyst.") and "Каталист" not in en
    assert "seed — A seed is a record with no accepted links." in en
    assert "Never retell what a card shows" in en and "Never retell what a card shows" in ru
    assert chat.instructions(None) == en
    assert "short and plain" in chat.instructions("en", "brief") and "one or two" in chat.instructions("en", "brief")
    for longer in (None, "balanced", "detailed"):           # «Обычно» and «Подробно» order nothing short
        assert not re.search("short and plain|one or two sentences", chat.instructions("en", longer))
    with lang.using("ru"):
        assert chat.instructions(lang.current()) == ru


def test_every_term_has_both_languages_and_every_starter_a_text():
    for term in chat.GLOSSARY["terms"]:
        for code in ("ru", "en"):
            entry = term[code]
            assert entry["term"] and entry["what"] and entry["use"] and entry["forms"], term["id"]
    assert 5 <= len(chat.GLOSSARY["questions"]) <= 8
    for item in chat.GLOSSARY["questions"]:
        for code in ("ru", "en"):
            assert item[code]["q"] and item[code]["a"].count(". ") <= 2
    for key, starter in chat.GLOSSARY["starters"].items():
        assert starter["ru"] and starter["en"] and starter["task"] in ("ask", "statistics", "organize"), key


@pytest.mark.parametrize("totals,unlinked,expected", [
    ({"atoms": 0, "review_open": 0, "pending_proposals": 0}, 0, ["start", "kinds", "import", "can"]),
    ({"atoms": 2, "review_open": 0, "pending_proposals": 0}, 0, ["recent", "stats", "can", "start"]),
    ({"atoms": 40, "review_open": 3, "pending_proposals": 0}, 2, ["review", "group", "recent", "stats", "can"]),
    ({"atoms": 40, "review_open": 0, "pending_proposals": 1}, 30, ["review", "unlinked", "group", "recent", "stats"]),
    ({"atoms": 40, "review_open": 0, "pending_proposals": 0}, 30, ["unlinked", "group", "recent", "stats", "can"]),
    ({"atoms": 40, "review_open": 0, "pending_proposals": 0}, 6, ["group", "recent", "stats", "can", "start"]),
])
def test_starters_follow_the_state_of_the_crystal(totals, unlinked, expected):
    picked = chat.pick_starters(totals, unlinked)
    assert picked == expected and 4 <= len(picked) <= 6
    assert set(picked) <= set(chat.GLOSSARY["starters"])


def test_starters_from_the_service_without_a_model(connected, pg):
    assert connected.get(V1 + "/chat/starters").json() == {"starters": ["start", "kinds", "import", "can"]}
    for i in range(6):
        records.commit(pg, [Item("atom", {"kind": "note", "label": {"en": f"note {i}"}, "body": {"en": "x"},
                                         "summary_plain": {"en": "x"}, "basis": "author"})], agent="person:ann")
    picked = connected.get(V1 + "/chat/starters").json()["starters"]
    assert {"unlinked", "group"} <= set(picked) and "kinds" not in picked


def test_a_chat_sees_only_its_own_turns_and_keeps_the_followups(connected, pg):
    seen = []
    first = ask(pg, "  Где   мои заметки о насосах и вентилях на объекте номер семь, корпус Б?  ", seen=seen,
                reply="Нашёл [1].\n<followups>\nА о вентилях?\n</followups>")
    assert first["answer"] == "Нашёл [1]." and first["followups"] == ["А о вентилях?"]
    second = ask(pg, "А о вентилях?", thread=first["thread"], seen=seen)
    assert second["thread"] == first["thread"] and second["followups"] == []
    other = ask(pg, "Новый вопрос", seen=seen)
    assert other["thread"] != first["thread"]
    assert seen == [[], [{"user": first["question"], "assistant": "Нашёл [1]."}], []]
    listed = chat.threads(pg, "ann", "linker")["threads"]
    assert [t["id"] for t in listed] == [other["thread"], first["thread"]]
    title = listed[1]["title"]
    assert title.startswith("Где мои заметки о насосах") and title.endswith("…") and len(title) == chat.TITLE_LIMIT
    opened = chat.history(pg, "ann", "linker", PROFILE, os.environ, owner="person:ann", thread=first["thread"])
    assert [t["id"] for t in opened["turns"]] == [first["id"], second["id"]]
    assert chat.history(pg, "ann", "linker", PROFILE, os.environ, owner="person:ann") == {
        "thread": None, "turns": [], "unanswered": []}
    with pytest.raises(chat.ChatError, match="does not exist"):
        chat.history(pg, "bob", "linker", PROFILE, os.environ, owner="person:ann", thread=first["thread"])
    with pytest.raises(chat.ChatError, match="does not exist"):
        ask(pg, "Чужой чат", thread=first["thread"], login="bob")


def test_rename_and_delete_over_http(connected, pg):
    turn = ask(pg, "Привет", login=_http_login(connected))
    url = f"{THREADS}/{turn['thread']}"
    assert connected.patch(url, json={"title": "  Насосы  "}).json()["title"] == "Насосы"
    assert connected.patch(url, json={"title": " "}).status_code == 400
    assert connected.patch(url, json={"name": "x"}).status_code == 400
    assert connected.get(THREADS).json()["threads"][0]["title"] == "Насосы"
    read = connected.get(SLOT, params={"profile": PROFILE, "thread": turn["thread"]}).json()
    assert read["thread"]["title"] == "Насосы" and read["turns"][0]["id"] == turn["id"]
    assert connected.delete(url).json() == {"threads": []}
    assert connected.delete(url).json()["code"] == "no_thread"
    assert pg.execute("SELECT count(*) FROM agent_chat_turn").fetchone()[0] == 0
    assert connected.get(SLOT, params={"profile": PROFILE, "thread": "x"}).status_code == 400
    assert connected.delete(THREADS + "/x").status_code == 400


def test_chats_are_bounded_in_number_length_and_age(connected, pg, monkeypatch):
    monkeypatch.setattr(chat, "THREAD_LIMIT", 2)
    monkeypatch.setattr(chat, "TURN_LIMIT", 2)
    a = ask(pg, "Первый")
    b = ask(pg, "Второй")
    ask(pg, "Ещё", thread=a["thread"])                 # a — самый свежий
    c = ask(pg, "Третий")                             # удаляет самый давний: b
    assert [t["id"] for t in chat.threads(pg, "ann", "linker")["threads"]] == [c["thread"], a["thread"]]
    with pytest.raises(chat.ChatError, match="start a new chat") as full:
        ask(pg, "Слишком длинный", thread=a["thread"])
    assert full.value.code == "thread_full"
    pg.execute("UPDATE agent_chat_thread SET updated_at=%s WHERE id=%s",
               (datetime.now(timezone.utc) - timedelta(days=chat.KEEP_DAYS + 1), a["thread"]))
    assert [t["id"] for t in chat.threads(pg, "ann", "linker")["threads"]] == [c["thread"]]
    assert b["thread"] not in {r[0] for r in pg.execute("SELECT thread::text FROM agent_chat_turn").fetchall()}


def test_chats_stay_on_this_device():
    assert sync_schema.TABLES["agent_chat_thread"] == (sync_schema.LOCAL, None)
    assert sync_schema.TABLES["agent_chat_turn"] == (sync_schema.LOCAL, None)


def test_migration_makes_the_old_conversation_the_first_chat(pg, migrations_before):
    with migrations_before("0041_chat_threads.sql") as new:
        db.migrate(pg)
        assert new[0] == "0041_chat_threads.sql"
        for login, question in [("ann", "Где\n мой   камертон?"), ("ann", "Второй"), ("bob", "Боб спрашивает")]:
            pg.execute("INSERT INTO agent_chat_turn (login, slot, profile, client_key, question, answer, sources) "
                       "VALUES (%s, 'linker', %s, %s, %s, 'ответ', '[]')", (login, PROFILE, uuid.uuid4(), question))
    assert "0041_chat_threads.sql" in db.migrate(pg)
    rows = pg.execute("SELECT th.login, th.title, count(t.id) FROM agent_chat_thread th "
                      "JOIN agent_chat_turn t ON t.thread = th.id GROUP BY th.login, th.title ORDER BY 1").fetchall()
    assert rows == [("ann", "Где мой камертон?", 2), ("bob", "Боб спрашивает", 1)]
    # what was answered before 0089 has no theme and no time, and its follow-up questions are never asked for again
    ann = pg.execute("SELECT t.question, t.followups, t.theme, t.answered_at FROM agent_chat_turn t "
                     "JOIN agent_chat_thread th ON th.id = t.thread WHERE th.login = 'ann' ORDER BY t.id").fetchall()
    assert ann == [("Где\n мой   камертон?", [], None, None), ("Второй", [], None, None)]


def test_scoped_jobs_share_the_thread_without_entering_legacy_history(connected, pg):
    login = _http_login(connected)
    previous = ask(pg, "Before the scoped analysis", login=login)
    rev = records.commit(pg, [Item("atom", {"kind": "note", "label": {"en": "Scope"},
                         "body": {"en": "A private working hypothesis"}, "basis": "author"})],
                         agent="person:ann").revisions[0]
    endpoint = V1 + "/catalyst/dialogue"
    sources = connected.post(endpoint + "/context", json={"atoms": [str(rev.record_id)], "language": "en"}).json()["sources"]
    request = {"client_key": "existing-thread", "intent": "open", "thread": previous["thread"],
               "context": {"message": "/open", "sources": sources, "scope": {
                   "atoms": [sources[0]["atom"]], "crystals": [sources[0]["crystal"]]}}}
    issued = connected.post(endpoint, json=request)
    assert issued.status_code == 200 and issued.json()["thread"] == previous["thread"]
    assert connected.get(SLOT, params={"profile": PROFILE, "thread": previous["thread"]}).json()["turns"] == [previous]
    assert [i["message"] for i in connected.get(endpoint + "/threads/" + previous["thread"]).json()["items"]] == ["/open"]


def test_a_tag_rename_keeps_the_exchanges_that_cite_or_recall_the_record(connected, pg):
    """An exchange pins the revisions it read (memory_context, sources): a tag rename moves the pins with the text,
    so the exchange stays listed (tags._carry_pins), and back again."""
    from psycopg.types.json import Jsonb

    from amemo import tags
    login = _http_login(connected)
    turn = ask(pg, "pins", login=login)
    rec = records.commit(pg, [Item("atom", {"kind": "note", "label": {"en": "Pump"}, "body": {"en": "Pump #pumps"},
                                            "summary_plain": {"en": "Pump"}, "tags": ["pumps"]})],
                         agent="person:ann").revisions[0]
    ref = f"atm:{rec.record_id}"
    other = records.commit(pg, [Item("atom", {"kind": "note", "label": {"en": "Valve"}, "body": {"en": "Valve"},
                                              "summary_plain": {"en": "Valve"}})], agent="person:ann").revisions[0]
    members = [{"ref": ref, "revision": rec.n}, {"ref": f"atm:{other.record_id}", "revision": other.n}]
    pg.execute("UPDATE agent_chat_turn SET memory_context = %s, sources = %s, grouping = %s WHERE client_key = %s",
               ([rec.revision_id], Jsonb([{"ref": ref, "revision": rec.n, "label": "Pump", "snippet": ""}]),
                Jsonb({"id": "g", "name": "Pumps", "rationale": "Both are pump parts.", "members": members}),
                turn["id"]))

    def members_now():
        return pg.execute("SELECT grouping->'members' FROM agent_chat_turn WHERE client_key = %s",
                          (turn["id"],)).fetchone()[0]

    def listed():
        response = connected.get(SLOT, params={"profile": PROFILE, "thread": turn["thread"]})
        assert response.status_code == 200, response.text
        return [[(s["ref"], s["revision"]) for s in t["sources"]] for t in response.json()["turns"]]

    assert listed() == [[(ref, rec.n)]]
    assert tags.rename(pg, "pumps", "насосы", agent="person:ann")["changed"] == 1
    assert listed() == [[(ref, rec.n + 1)]]
    # the group proposed in the answer keeps its members' pins (review T4); the other member is untouched
    assert members_now() == [{"ref": ref, "revision": rec.n + 1}, members[1]]
    assert tags.rename(pg, "насосы", "pumps", agent="person:ann")["changed"] == 1
    assert listed() == [[(ref, rec.n + 2)]]
