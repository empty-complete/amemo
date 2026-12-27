"""The talk with Catalyst (0089): the theme of every exchange, the follow-up questions, a question in work that stays
from its start, «Стоп», the news for other windows and one order for questions and jobs."""
import json
import os
import uuid

import pytest

from amemo import records
from amemo.agents import chat
from amemo.catalyst import memory_policy
from amemo.records import Item
from test_agent_chat import PROFILE, client  # noqa: F401 — client: the fixture with the local fake client
from test_chat_threads import connected  # noqa: F401 — connected: the same with Catalyst chosen

OWNER = "person:ann"


def talk(conn, replies, question="Вопрос", *, thread=None, key=None, seen=None, task="ask", **more):
    """One exchange whose model gives these replies one after another."""
    said = iter(replies if isinstance(replies, list) else [replies])

    def complete(_client, _model, prompt, _env, **_effort):
        if seen is not None:
            seen.append((prompt.split("\n", 1)[0], json.loads(prompt.split("\n", 1)[1])))
        return next(said)
    return chat.respond(conn, login="ann", owner=OWNER, slot="linker", profile=PROFILE, key=key or uuid.uuid4(),
                        question=question, env=os.environ, complete=complete, thread=thread, task=task, **more)


def opened(conn, thread, **more):
    return chat.history(conn, "ann", "linker", PROFILE, os.environ, thread, owner=OWNER, **more)


# ---------- themes ----------

def test_the_theme_line_leaves_the_reply_before_the_questions():
    assert chat.split_theme("Да.\n\n<theme>Насосы</theme>\n<followups>\nА ещё?\n</followups>") == (
        "Да.\n\n\n<followups>\nА ещё?\n</followups>", "Насосы")
    assert chat.split_theme("Да. <theme>Насосы\n<followups>\nА ещё?") == ("Да. \n<followups>\nА ещё?", "Насосы")
    assert chat.split_theme("<theme>one</theme>\nYes.\n<THEME>two</THEME>") == ("Yes.", "two")
    assert chat.split_theme("Без строки.") == ("Без строки.", None)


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
    first = talk(pg, json.dumps({"remember": "Fridays", "answer": "Noted.", "theme": "Weekly review"}))
    assert (first["answer"], first["theme"]) == ("Noted.", "Weekly review")
    # the reply that only chose the kind has no say in the theme; the one that answers has
    again = talk(pg, ['{"action":"organize"}\n<theme>Wrong</theme>',
                      json.dumps({"answer": "No group.", "grouping": None, "theme": "same"})], thread=first["thread"])
    assert (again["answer"], again["theme"]) == ("No group.", "Weekly review")
    # the application's own words belong to no theme
    news = talk(pg, '{"action":"news","topic":""}\n<theme>Wrong</theme>', thread=first["thread"])
    assert (news["answer"], news["theme"]) == ("Nothing new.", None)


def test_a_forgotten_exchange_forgets_its_theme(connected, pg):  # noqa: F811
    turn = talk(pg, "О болезни.\n<theme>Болезнь</theme>")
    rec = records.commit(pg, [Item("atom", {"kind": "note", "label": {"ru": "Болезнь"}, "body": {"ru": "Болезнь"}})],
                         agent=OWNER).revisions[0]
    memory_policy.register(pg, rec.record_id, owner=OWNER, partition="linker", purpose="agreement", sources=None)
    pg.execute("UPDATE agent_chat_turn SET memory_context=%s WHERE client_key=%s", ([rec.revision_id], turn["id"]))
    memory_policy.invalidate(pg, OWNER, [rec.record_id])
    assert pg.execute("SELECT question, answer, theme FROM agent_chat_turn").fetchall() == [("", "", None)]


def test_a_long_chat_is_read_whole(connected, pg):  # noqa: F811
    turn = talk(pg, "Первый.\n<theme>Насосы</theme>")
    pg.execute("INSERT INTO agent_chat_turn (login, slot, profile, client_key, question, answer, sources, thread, "
               "memory_context, policy_epoch, policy_crystals) SELECT login, slot, profile, gen_random_uuid(), "
               "'q' || g, 'a', sources, thread, memory_context, policy_epoch, policy_crystals FROM agent_chat_turn, "
               "generate_series(1, 44) g")
    turns = opened(pg, turn["thread"])["turns"]
    assert len(turns) == 45 and turns[0]["id"] == turn["id"]
