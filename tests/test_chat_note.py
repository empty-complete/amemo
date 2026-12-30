"""Out of a talk (0098, amemo/agents/chat_note.py): «Запиши: …» is written at once, a folded thought waits for the
press; the record on the screen goes with a question; the answer names records by links and grows by whole pieces."""
import contextvars
import json
import os
import uuid
from datetime import datetime
from pathlib import Path

import pytest

from amemo import api, authorship, lang, merges, records, rights
from amemo.agents import chat, chat_grow, chat_note, memory
from amemo.catalyst import memory_policy, scope
from amemo.maintenance import executors
from amemo.records import Item
from test_agent_chat import PROFILE, SLOT, V1, client  # noqa: F401 — client: with the local fake client
from test_chat_talk import OWNER, opened, talk
from test_chat_threads import THREADS, _http_login, connected  # noqa: F401 — connected: with Catalyst chosen

ROPE = {"ref": "atm:01a2b3ae-c789-72ac-b78b-21c7559b990e", "label": "Канатная дорога"}
FOLDED = {"how": "folded", "title": "Трос менять весной",
          "text": "Запас сейчас 20 процентов, к весне он кончится. Менять до начала сезона.", "links": [1, 7]}
TALK = "Запас троса 20 процентов, к весне кончится"
DIALOGUE = Path(__file__).resolve().parents[1] / "web" / "src" / "features" / "chat" / "dialogue-i18n"


def put(conn, label, body=None, ref=None, agent=OWNER):
    """A note of the person, or a new text of the one there is (ref)."""
    text = {"ru": body or label}
    [made] = records.commit(conn, [Item("atom", {"kind": "note", "label": {"ru": label}, "body": text,
                                                 "summary_plain": {"ru": label}, "basis": "author"},
                                        record_id=uuid.UUID(ref[4:]) if ref else None)], agent=agent).revisions
    return f"atm:{made.record_id}"


def save(conn, body, ref):
    """The page saves the open record while he answers: outside of the step of Catalyst."""
    rights.forget(conn)
    contextvars.Context().run(put, conn, "Трос", body, ref)


# ---------- the words and the checks, without a base ----------

@pytest.mark.parametrize("question,text", [
    ("Запиши: трос менять весной", "трос менять весной"), ("запишите — два насоса.", "два насоса."),
    ("Write down: grease the rope", "grease the rope"), ("Запиши:\nпервое\n\nвторое", "первое\n\nвторое"),
    ("Запиши это", None), ("Что я записал: трос?", None), ("Запиши:  ", None), ("Записка: трос", None),
])
def test_the_words_after_the_order_are_the_note(question, text):
    assert chat_note.said(question) == text


@pytest.mark.parametrize("said", ["ru", "en"])
def test_the_question_about_the_web_is_the_words_of_its_button(said):
    """One word in one card: «Искать в сети?» over the button «Искать в сети»."""
    button = json.loads((DIALOGUE / f"{said}.json").read_text(encoding="utf-8"))["deeds"]["research"]
    assert chat_note.WAITS["research"][said] == f"{button}?"


@pytest.mark.parametrize("change,good", [
    ({}, True), ({"text": "Коротко."}, False), ({"text": FOLDED["text"] + "\n\nИ ещё."}, False),
    ({"text": "# Трос\n" + FOLDED["text"]}, False), ({"text": "- трос менять весной\n- смазать до мая"}, False),
    ({"text": FOLDED["text"].replace("20", "30")}, False), ({"title": ""}, False), ({"title": "Трос 2030"}, False),
    ({"text": 7}, False), ({"text": "ы" * 1201}, False),
])
def test_a_folded_thought_is_one_thought_and_holds_no_number_nobody_said(change, good):
    offer = chat_note.checked({**FOLDED, **change}, "Зафиксируй", talk=TALK, records=[ROPE])
    assert (offer is not None) is good
    if good:
        assert offer["how"] == "folded" and offer["links"] == [ROPE]        # a number of no record is left out


def test_words_the_model_calls_said_must_stand_in_the_question():
    note = {"how": "said", "text": "трос менять весной"}
    offer = chat_note.checked(note, "Запиши, что трос менять весной", talk="", records=[])
    assert (offer["how"], offer["text"]) == ("said", "трос менять весной")
    assert chat_note.checked({**note, "text": "трос менять осенью"}, "Запиши про трос", talk="", records=[]) is None


def test_a_record_is_named_by_a_link_on_words():
    sources = [{"ref": "atm:a"}, {"ref": "atm:b"}]
    assert chat.linked("Менять [**весной**](2), см. [тут](9).", sources) == "Менять [[atm:b|весной]], см. тут."
    assert chat.linked("| [трос](1) | 5 |", sources) == "| [[atm:a\\|трос]] | 5 |"
    assert chat.linked("Код `f[a](1)` и [сайт](https://a.b) [2]", sources) == "Код `f[a](1)` и [сайт](https://a.b) [2]"


def test_an_answer_grows_by_whole_pieces():
    grown = [chat_grow.pieces(text, [{"ref": "atm:a"}]) for text in (
        "Два насо", "Два насоса [в цехе](1). Перв", "Вот:\n\n1. ", "1. Один\n2. Дв", "Вот:\n\n| a | b |\n",
        "Да.\n<theme>Насосы</theme>\n<followups>\nА ещё?\n", '{"search":"насос. Да"}\n')]
    assert grown == ["", "Два насоса [[atm:a|в цехе]].", "Вот:", "1. Один", "Вот:", "Да.", ""]


def test_the_words_of_claude_are_heard_as_they_come(monkeypatch):
    told, argv = [], []
    lines = [{"type": "system"}, *({"type": "stream_event", "event": {
        "type": "content_block_delta", "delta": {"type": kind, key: text}}} for kind, key, text in (
            ("thinking_delta", "thinking", "hm"), ("text_delta", "text", "Два "), ("text_delta", "text", "насоса.")))]
    lines.append({"type": "result", "is_error": False, "result": "Два насоса."})
    raw = b"no json\n" + b"".join(json.dumps(line, ensure_ascii=False).encode() + b"\n" for line in lines)

    def spawn(cmd, *, heard, **_kw):
        argv.extend(cmd)
        for at in range(0, len(raw), 7):                                # a block ends inside of a letter
            heard(raw[at:at + 7])
        return executors.Result("done", None, raw.decode())
    monkeypatch.setattr(executors, "spawn", spawn)
    assert chat.completion("claude-code", "claude-opus-5-5", "?", {}, grow=told.append) == "Два насоса."
    assert told == ["Два ", "Два насоса."] and "--include-partial-messages" in argv


# ---------- with the base ----------

def body(message, **more):
    return {"profile": PROFILE, "client_key": str(uuid.uuid4()), "message": message, **more}


def test_own_words_are_written_at_once_and_letter_for_letter(connected, pg):  # noqa: F811
    asked = body("Запиши: запасной трос смазать до мая")
    turn = connected.post(SLOT, json=asked).json()
    offer = turn["offer"]
    assert (offer["how"], offer["state"], offer["text"]) == ("said", "written", "запасной трос смазать до мая")
    record = api.record(pg, offer["record"], agent=OWNER)
    assert (record["payload"]["body"], record["agent"]) == ({"ru": "запасной трос смазать до мая"}, OWNER)
    assert "helped" not in record
    assert pg.execute("SELECT how, helped FROM written_here").fetchall() == [("author", False)]
    # the same question again is the same record; put away, the card says so
    assert connected.post(SLOT, json=asked).json() == turn
    connected.post(V1 + "/records/away", json={"refs": [offer["record"]]}).raise_for_status()
    [shown] = connected.get(SLOT, params={"profile": PROFILE, "thread": turn["thread"]}).json()["turns"]
    assert shown["offer"]["state"] == "gone"
    # the page sends the first words of an empty crystal with the same meaning; a program never writes at once
    first = body("Насосов два", write=True, seen=[offer["record"]], selected="трос")
    assert connected.post(SLOT, json=first).json()["offer"]["state"] == "written"
    told = connected.post(SLOT, json=body("Запиши: тайно"), headers={"X-Amemo-Agent": OWNER}).json()
    assert told.get("offer", {}).get("state") != "written"


def test_a_folded_thought_waits_for_the_press(connected, pg):  # noqa: F811
    login, rope = _http_login(connected), put(pg, "Канатная дорога")
    first = talk(pg, [json.dumps({"search": "канатная"}), "Она [канатная](1). Запас 20 процентов."], "Что с тросом?",
                 login=login)
    assert first["answer"] == f"Она [[{rope}|канатная]]. Запас 20 процентов."
    seen = []
    turn = talk(pg, json.dumps({"note": FOLDED, "answer": "Вот."}), "зафиксируй", login=login, seen=seen,
                thread=first["thread"])
    asked, payload = seen[0]
    assert '{"note":' in asked and payload["talk_records"] == [{"number": 1, "title": "Канатная дорога"}]
    assert payload["history"][0]["assistant"] == "Она канатная. Запас 20 процентов."
    offer = turn["offer"]
    assert (offer["state"], offer["record"], offer["title"]) == ("offered", None, FOLDED["title"])
    assert [link["ref"] for link in offer["links"]] == [rope] and turn["followups"] == []
    count = "SELECT count(*) FROM atom"
    before = pg.execute(count).fetchone()

    note = f"{SLOT}/turns/{turn['id']}/note"
    left = connected.patch(note, json={"left": True}).json()["offer"]
    assert left["state"] == "left" and pg.execute(count).fetchone() == before
    assert connected.patch(note, json={"left": False}).json()["offer"] == offer
    text = f"Менять [[{rope}|на канатной]] до мая."
    done = connected.post(note, json={"title": "Трос", "text": text, "links": [rope]})
    assert done.status_code == 200, done.text
    written = done.json()["offer"]
    assert (written["state"], written["title"], written["text"]) == ("written", "Трос", text)
    record = api.record(pg, written["record"], agent=OWNER)
    assert record["helped"] is True and record["agent"] == OWNER
    ends = [written["record"][4:], rope[4:]]                            # the chip and the word name one record
    assert pg.execute("SELECT rel FROM link WHERE src_atom::text=ANY(%s) AND dst_atom::text=ANY(%s)",
                      (ends, ends)).fetchall() == [("see_also",)]
    assert connected.post(note, json={"text": "Другое"}).json()["offer"] == written       # written once
    # any answer can be written down, the page made its card
    other = connected.post(f"{SLOT}/turns/{first['id']}/note", json={"text": first["answer"], "links": []}).json()
    assert (other["offer"]["how"], other["offer"]["state"]) == ("answer", "written")
    assert connected.post(note, json={"text": " "}).status_code == 200                    # it is written already
    assert connected.post(f"{SLOT}/turns/{uuid.uuid4()}/note", json={"text": "x"}).status_code == 404


def test_a_written_note_is_taken_back_into_its_open_card(connected, pg):  # noqa: F811
    turn = connected.post(SLOT, json=body("Запиши: трос смазать до мая")).json()
    note, count = f"{SLOT}/turns/{turn['id']}/note", "SELECT count(*) FROM atom"
    first = turn["offer"]["record"]
    # it was told no place: the card names the usual crystal, and the page sends that one with the words
    usual, = pg.execute("SELECT crystal::text FROM atom WHERE id=%s", (first[4:],)).fetchone()
    given = {"title": turn["offer"]["title"], "text": turn["offer"]["text"], "crystal": usual}
    assert turn["offer"]["crystal"] == usual
    back = connected.patch(note, json={"left": False}).json()["offer"]
    assert (back["state"], back["text"]) == ("offered", "трос смазать до мая")
    assert api.record(pg, first, agent=OWNER)["status"] == "deprecated"
    # × on it and «Вернуть» are as on any card; the same words are the same record, other words a new one
    assert connected.patch(note, json={"left": True}).json()["offer"]["state"] == "left"
    again = connected.post(note, json=given).json()["offer"]
    assert (again["state"], again["record"]) == ("written", first) and pg.execute(count).fetchone() == (1,)
    connected.patch(note, json={"left": False}).raise_for_status()
    other = connected.post(note, json={**given, "text": "трос смазать до июня"}).json()["offer"]
    assert other["state"] == "written" and other["record"] != first and pg.execute(count).fetchone() == (2,)
    # a record that has changed since is put away on its own page
    records.commit(pg, [Item("atom", {"kind": "note", "label": {"ru": "Трос"}, "body": {"ru": "Смазан."},
                                      "summary_plain": {"ru": "Трос"}, "basis": "author"},
                             record_id=uuid.UUID(other["record"][4:]))], agent=OWNER)
    kept = connected.patch(note, json={"left": False}).json()["offer"]
    assert (kept["state"], kept["settled"]) == ("written", True)


def test_words_that_could_not_be_written_wait_and_say_why(connected, pg):  # noqa: F811
    asked = body("Запиши: трос смазать", crystal=str(uuid.uuid4()))
    offer = connected.post(SLOT, json=asked).json()["offer"]
    assert (offer["state"], offer["text"], offer["refused"]) == ("offered", "трос смазать", "crystal_not_found")
    assert pg.execute("SELECT count(*) FROM atom").fetchone() == (0,)


def test_what_is_no_thought_is_said_and_a_newer_card_puts_the_old_one_aside(connected, pg):  # noqa: F811
    first = talk(pg, json.dumps({"note": {**FOLDED, "text": FOLDED["text"].replace("20 ", "")}}), "Зафиксируй мысль")
    assert first["offer"]["state"] == "offered"
    lost = talk(pg, json.dumps({"note": {**FOLDED, "text": "Мало"}}), "Зафиксируй", thread=first["thread"])
    assert lost["offer"] is None and lost["answer"] in chat_note.UNCLEAR.values()
    talk(pg, json.dumps({"action": "research", "topic": "Срок службы троса"}), "Поищи", thread=first["thread"])
    old, _, deed = opened(pg, first["thread"])["turns"]
    assert old["offer"]["state"] == "left"
    assert (deed["offer"]["how"], deed["offer"]["text"]) == ("research", "Срок службы троса")
    # a word of the order is needed: without it the form is not offered and not taken
    seen = []
    plain = talk(pg, json.dumps({"note": FOLDED, "answer": "Хорошо."}), "Что с тросом?", seen=seen)
    assert '{"note":' not in seen[0][0] and (plain["answer"], plain["offer"]) == ("Хорошо.", None)


def test_the_record_on_the_screen_goes_with_the_question(connected, pg):  # noqa: F811
    ref, seen = put(pg, "Трос", "Трос менять в мае."), []
    turn = talk(pg, "Менять [в мае](1).", "Когда?", seen=seen)
    assert "open_records" not in seen[0][1] and turn["sources"] == []
    named = respond(pg, "Менять [в мае](1).", "Когда?", [ref], seen)
    assert seen[1][1]["open_records"] == [{"number": 1, "title": "Трос", "text": "Трос менять в мае."}]
    assert named["answer"] == f"Менять [[{ref}|в мае]]." and [s["ref"] for s in named["sources"]] == [ref]
    only_read = respond(pg, "Не знаю.", "Кто менял?", [ref], seen)
    assert only_read["sources"] == []
    # a record named in the question goes with the open one, each once; only what the answer names stays its source
    other = put(pg, "Лебёдка")
    both = respond(pg, "[Лебёдка](2) стоит рядом.", "А [[Лебёдка]]?", [ref, other, ref], seen)
    assert [r["title"] for r in seen[-1][1]["open_records"]] == ["Трос", "Лебёдка"]
    assert [s["ref"] for s in both["sources"]] == [other]
    with pytest.raises(chat.ChatError):
        respond(pg, "Да.", "Да?", ["atm:x"], seen)
    # it was read with both: a new text of it takes neither away from the page, and none goes to a model again
    put(pg, "Трос", "Трос менять в июне.", ref)
    assert [t["answer"] for t in opened(pg, named["thread"])["turns"]] == [named["answer"]]
    talk(pg, "Да.", "Точно?", thread=named["thread"], seen=seen)
    assert seen[-1][1]["history"] == []


def test_words_selected_in_the_open_record_go_with_it_when_they_are_saved(connected, pg):  # noqa: F811
    rope, seen = put(pg, "Трос"), []
    ref = put(pg, "Лебёдка", f"Тянет [[{rope}|запасной трос]] **весной**, раз в год.")

    def told(selected):
        respond(pg, "Да.", "Что это?", [rope, ref], seen, selected=selected)
        return [record.get("selected") for record in seen[-1][1]["open_records"]]
    # drawn over from the middle of a link on, and as the page draws it: without the signs of its marks
    assert told("трос]] **весной**") == [None, "трос **весной**"] and "«this» means them first" in seen[-1][0]
    assert told("запасной трос весной") == [None, "запасной трос весной"]
    assert told("Тянет цепь") == [None, None] and "means them first" not in seen[-1][0]     # typed, not saved
    with pytest.raises(chat.ChatError):
        told("ы" * 4001)


def test_a_record_out_of_use_keeps_its_exchanges_and_a_closed_one_their_questions(connected, pg):  # noqa: F811
    rope, winch, old, seen = put(pg, "Трос"), put(pg, "Лебёдка"), put(pg, "Старая лебёдка"), []
    thread = respond(pg, "Менять [его](1).", "Что с тросом?", [rope], seen)["thread"]
    respond(pg, "[Она](1) стоит рядом.", "А лебёдка?", [old], seen, thread=thread)
    respond(pg, "Да.", "Точно?", [], seen, thread=thread)

    def read():
        return [(t["question"], t["answer"], t.get("withheld", False)) for t in opened(pg, thread)["turns"]]
    assert api.records_away(pg, [rope], agent=OWNER)["done"] == [rope]
    merges.merge(pg, winch, old, agent=OWNER)
    assert read() == [("Что с тросом?", f"Менять [[{rope}|его]].", False),
                      ("А лебёдка?", f"[[{old}|Она]] стоит рядом.", False), ("Точно?", "Да.", False)]
    respond(pg, "Вот.", "Ещё?", [], seen, thread=thread)
    assert seen[-1][1]["history"] == []                                 # the page keeps them, a model reads none
    pg.execute("INSERT INTO catalyst_exclusion (owner, source_atom) VALUES (%s, %s)", (OWNER, rope[4:]))
    assert read() == [("Что с тросом?", "", True), ("А лебёдка?", "", True), ("Точно?", "", True),
                      ("Ещё?", "Вот.", False)]


def test_a_text_saved_while_he_answers_costs_no_answer(connected, pg):  # noqa: F811
    ref, seen = put(pg, "Трос", "Менять в мае."), []
    thread = respond(pg, "[В мае](1).", "Когда менять?", [ref], seen)["thread"]

    def saved():
        save(pg, "Менять в июне.", ref)
        return "[В мае](1), точно."
    turn = respond(pg, saved, "Точно?", [ref], seen, thread=thread)     # the exchange before leans on that text too
    assert len(seen[-1][1]["history"]) == 1 and turn["answer"] == f"[[{ref}|В мае]], точно."
    assert opened(pg, thread)["turns"][-1] == turn

    def closed():
        pg.execute("INSERT INTO catalyst_exclusion (owner, source_atom) VALUES (%s, %s)", (OWNER, ref[4:]))
        return "[В июне](1)."
    with pytest.raises(chat.ChatError) as refused:
        respond(pg, closed, "А теперь?", [ref], seen, thread=thread)
    assert refused.value.code == "context_changed"


def test_a_record_of_an_earlier_answer_saved_meanwhile_costs_no_answer(connected, pg):  # noqa: F811
    ref, other, key, heard = put(pg, "Трос", "Менять в мае."), put(pg, "Лебёдка", "Одна."), uuid.uuid4(), []
    thread = respond(pg, "[В мае](1).", "Когда менять?", [ref], [])["thread"]

    def saved():
        save(pg, "Менять в июне.", ref)
        return "Точно."
    turn = talk(pg, saved, "Точно?", key=key, seen=heard, thread=thread)    # nothing is open, only the talk names it
    assert len(heard[0][1]["history"]) == 1 and turn["answer"] == "Точно."
    # the same question sent again finds its answer, though the record has a newer text by now
    assert talk(pg, "Другое.", "Точно?", key=key, thread=thread) == turn == opened(pg, thread)["turns"][-1]

    thread = respond(pg, "[Одна](1).", "Сколько их?", [other], [])["thread"]

    def closed():
        pg.execute("INSERT INTO catalyst_exclusion (owner, source_atom) VALUES (%s, %s)", (OWNER, other[4:]))
        return "Точно."
    with pytest.raises(chat.ChatError) as refused:
        talk(pg, closed, "Точно?", thread=thread)
    assert refused.value.code == "context_changed"


@pytest.mark.usefixtures("connected")
def test_a_record_put_away_while_he_answers_leaves_a_line_about_the_missing_note(pg):
    ref = put(pg, "Трос")
    memory_policy.set_consent(pg, OWNER, True, 0)

    def away():
        rights.forget(pg)
        contextvars.Context().run(api.records_away, pg, [ref], agent=OWNER)
        return json.dumps({"remember": "Отвечай короче.", "answer": "Хорошо."})

    with lang.using("ru"):
        turn = respond(pg, away, "Запомни: отвечай короче", [ref], [])
    assert turn["answer"] == "Хорошо.\n\nНе удалось запомнить." and turn["sources"] == []
    assert opened(pg, turn["thread"])["turns"][-1]["answer"] == turn["answer"]


def test_what_he_was_told_to_remember_outlives_the_texts_of_the_open_record(connected, pg, monkeypatch):  # noqa: F811
    ref, seen, path = put(pg, "Трос", "Менять в мае."), [], V1 + "/catalyst/memory"
    memory_policy.set_consent(pg, OWNER, True, 0)

    def saved(reply, body):
        return lambda: save(pg, body, ref) or reply

    def recalled():
        with scope.operation(pg, OWNER):
            return [n["ref"] for n in memory.recall(pg, owner=OWNER)]
    told = json.dumps({"remember": "Отвечай короче.", "answer": "Хорошо."})
    [note] = respond(pg, saved(told, "Менять в июне."), "Запомни: отвечай короче", [ref], seen)["sources"]
    # it names the text he has read, not the one saved meanwhile
    [item] = connected.get(path).json()["items"]
    assert (item["ref"], item["sources"]) == (note["ref"], [{"ref": ref, "revision": 1}])
    assert datetime.fromisoformat(item["at"]) == pg.execute(
        "SELECT recorded_at FROM atom_current WHERE atom_id=%s", (note["ref"][4:],)).fetchone()[0]
    assert recalled() == [note["ref"]]
    # an answer that had the note is kept as well, also when the note came with an exchange before it
    short = respond(pg, "Да.", "Коротко?", [], seen)
    assert respond(pg, saved("В июне.", "Менять в июле."), "Когда?", [ref], seen)["answer"] == "В июне."
    assert [n["ref"] for n in seen[-1][1]["keeper_memory"]] == [note["ref"]]
    with monkeypatch.context() as patch:
        patch.setattr(memory, "recall", lambda *_args, **_kw: [])
        late = respond(pg, saved("Точно.", "Менять в августе."), "Точно?", [ref], seen, thread=short["thread"])
    assert late["answer"] == "Точно." and len(seen[-1][1]["history"]) == 1
    # the settings correct it, and a record closed to him hides it
    atom = note["ref"][4:]
    corrected = {"action": "correct", "revision": 1, "text": "Отвечай в двух словах."}
    assert connected.post(f"{path}/{atom}", json=corrected).status_code == 200
    assert recalled() == [note["ref"]]
    pg.execute("INSERT INTO catalyst_exclusion (owner, source_atom) VALUES (%s, %s)", (OWNER, ref[4:]))
    assert recalled() == [] and connected.get(path).json()["items"] == []


@pytest.mark.parametrize("action", ["forget", "delete"])
def test_forgetting_what_he_was_told_closes_no_record_and_takes_no_other_note(connected, pg, action):  # noqa: F811
    rope, old = put(pg, "Трос", "Менять в мае."), put(pg, "Лебёдка", agent=authorship.KEEPER_AGENT)
    seen, path = [], V1 + "/catalyst/memory"
    memory_policy.set_consent(pg, OWNER, True, 0)
    # the first is told in the talk whose answer names the record, the second while the first is recalled
    thread = respond(pg, "[В мае](1).", "Когда менять?", [rope], seen)["thread"]
    first, second = (respond(pg, json.dumps({"remember": text, "answer": "Хорошо."}), f"Запомни: {text}", [rope, old],
                             seen, thread=thread)["sources"][0]["ref"] for text in ("Отвечай короче.", "Без таблиц."))
    assert [n["ref"] for n in seen[-1][1]["keeper_memory"]] == [first]
    asked = {"action": action, "revision": 1}
    assert connected.post(f"{path}/{first[4:]}", json=asked).status_code == 200
    listed = connected.get(path).json()
    [kept] = listed["items"]
    assert kept["ref"] == second and {s["ref"] for s in kept["sources"]} == {rope, old}
    assert [n["ref"] for n in listed["legacy"]] == [old]    # a note of his own that lay open is not in the memory yet
    closed = {r[0] for r in pg.execute("SELECT source_atom FROM catalyst_exclusion WHERE owner=%s", (OWNER,))}
    assert closed == ({uuid.UUID(first[4:])} if action == "forget" else set())
    # what was said without that note stands, and he goes on reading the record and the other note
    [stands] = opened(pg, thread)["turns"]
    assert (stands["question"], stands["answer"]) == ("Когда менять?", f"[[{rope}|В мае]].")
    again = respond(pg, json.dumps({"remember": "Отвечай короче.", "answer": "Да."}), "Точно?", [rope], seen)
    assert [r["title"] for r in seen[-1][1]["open_records"]] == ["Трос"]
    assert [n["ref"] for n in seen[-1][1]["keeper_memory"]] == [second]
    if action == "forget":
        assert again["sources"] == []                                   # the same words are not taken down again


def respond(conn, reply, question, refs, seen, **more):
    def complete(_client, _model, prompt, _env, **_more):
        seen.append((prompt.split("\n", 1)[0], json.loads(prompt.split("\n", 1)[1])))
        return reply() if callable(reply) else reply
    return chat.respond(conn, login="ann", owner=OWNER, slot="linker", profile=PROFILE, key=uuid.uuid4(),
                        question=question, env=os.environ, complete=complete, seen=refs, **more)


def test_a_talk_takes_the_name_of_its_first_theme(connected, pg):  # noqa: F811
    turn = talk(pg, "Два.\n<theme>Насосы</theme>", "Сколько насосов?")
    talk(pg, "Пять.\n<theme>Вентили</theme>", "А вентилей?", thread=turn["thread"])
    [named] = chat.threads(pg, "ann", "linker", owner=OWNER)["threads"]
    assert named["title"] == "Насосы"
    chat.rename_thread(pg, "ann", "linker", turn["thread"], "Моё")
    talk(pg, "Три.\n<theme>Краны</theme>", "А кранов?", thread=turn["thread"])
    assert chat.threads(pg, "ann", "linker", owner=OWNER)["threads"][0]["title"] == "Моё"


def test_a_talk_is_not_called_by_the_words_of_a_withheld_answer(connected, pg, monkeypatch):  # noqa: F811
    rope, seen, calls, activity = put(pg, "Трос"), [], [], chat.Activity()
    reply = "Менять [его](1).\n<theme>Трос мачты</theme>"
    first, second, mine = (respond(pg, reply, question, [rope], seen)["thread"]
                           for question in ("Что с ним?", "Менять?", "Точно?"))
    chat.rename_thread(pg, "ann", "linker", mine, "Моё")
    activity.begin("ann", "linker", chat.Asking("a", first, "А теперь?", "ask", PROFILE, ""))

    def names():
        listed = {t["id"]: t["title"] for t in chat.threads(pg, "ann", "linker", owner=OWNER)["threads"]}
        refusal = chat._busy(pg, "ann", "linker", activity, OWNER).extra
        return [listed[first], listed[second], listed[mine], opened(pg, first)["thread"]["title"],
                refusal["thread_title"]]
    assert names() == ["Трос мачты", "Трос мачты", "Моё", "Трос мачты", "Трос мачты"]
    pg.execute("INSERT INTO catalyst_exclusion (owner, source_atom) VALUES (%s, %s)", (OWNER, rope[4:]))
    assert names() == ["Что с ним?", "Менять?", "Моё", "Что с ним?", "Что с ним?"]
    look = chat._open_to
    monkeypatch.setattr(chat, "_open_to", lambda *args: calls.append(args) or look(*args))
    chat.threads(pg, "ann", "linker", owner=OWNER)
    assert len(calls) == 1                                              # once for the whole list


def test_the_page_reads_an_answer_as_it_grows(connected, pg):  # noqa: F811
    activity, key, during = chat.Activity(), str(uuid.uuid4()), []

    def works():
        activity.now("ann", "linker").text = "Два насоса. Перв"
        during.append(chat.growing(activity, "ann", "linker", key))
        return "Два насоса. Первый в цехе."
    talk(pg, works, "Сколько?", key=key, activity=activity)
    assert during == [{"stage": "working", "text": "Два насоса."}]
    with pytest.raises(chat.ChatError) as gone:
        chat.growing(activity, "ann", "linker", key)
    assert gone.value.status == 404

    def stopped():
        activity.now("ann", "linker").text = "Два насоса. Перв"
        activity.now("ann", "linker").cancel.set()
        raise chat.ChatError(503, "cancelled", "killed")
    turn = talk(pg, stopped, "А ещё?", activity=activity)                # «Стоп» in the middle: what came stays
    assert (turn["answer"], turn["cut"], turn["followups"]) == ("Два насоса.", True, [])
    assert opened(pg, turn["thread"], activity=activity)["unanswered"] == []
    assert connected.get(f"{SLOT}/turns/{key}/events").status_code == 404 and connected.get(THREADS).status_code == 200
