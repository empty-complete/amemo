"""The fourteen checks between the model and a note (amemo/catalyst/requests_check.py): each lets the clean act through
and refuses its own case. No model and no database."""
import uuid
from dataclasses import replace
from datetime import date

import pytest

from amemo.catalyst import requests_check as rc
from amemo.catalyst import requests_text as words
from amemo.catalyst import who

ROAD, LAST, ANNA, TIM, HOME, WORK = (uuid.UUID(int=i) for i in range(1, 7))


def decide(name, sure, asked):
    if who.fits(name, ["Анна Белова"]):
        return who.Decision("bind", ANNA, sure)
    return who.Decision("ask", kind="who")


LISTS = rc.Lists(
    records={"R0": rc.Named(LAST, ("Опоры моста",)), "R1": rc.Named(ROAD, ("Канатная дорога",))},
    people={"P1": rc.Named(ANNA, ("Анна Белова",))},
    kinds={"K1": rc.Named("decision", ("решение", "decision"))},
    folders={"F1": rc.Named("Работа/Расчёты", ("Расчёты",))},
    crystals={"C1": rc.Named(WORK, ("Работа",))},
    spell=lambda tag: {"расчет": "расчёт"}.get(tag, tag), decide=decide)


def note(text, olds=(), **more):
    return rc.Note(**{"text": text, "day": date(2026, 12, 31), "new": words.new_places(text, olds),
                      "olds": tuple(olds), "crystal": HOME, **more})


def act(do, say, cut=True, **more):
    return {"do": do, "say": say, "cut": cut, **more}


CLEAN = {
    "link": (act("link", "Свяжи с канатной дорогой", to="R1"), {"to": ROAD}),
    "latest": (act("link", "привяжи к прошлой заметке", to="R0"), {"to": LAST}),
    "tag": (act("tag", "поставь тег расчёт", name="расчет"), {"name": "расчёт"}),
    "person": (act("person", "привяжи Анну", to="P1", name="Анна"), {"to": ANNA, "sure": True}),
    "kind": (act("kind", "запиши как решение", to="K1"), {"to": "decision"}),
    "folder": (act("folder", "положи в папку Расчёты", to="F1"), {"to": "Работа/Расчёты"}),
    "crystal": (act("crystal", "перенеси в кристалл Работа", to="C1"), {"to": WORK}),
    "title": (act("title", "назови «Запас по тросу»", name="Запас по тросу"), {"name": "Запас по тросу"}),
    "date": (act("date", "поставь дату 12 ноября", name="2026-11-12"), {"name": "2026-11-12"}),
    "tomorrow": (act("date", "поставь дату завтра", name="2030-01-01"), {"name": "2027-01-01"}),
    "again": (act("again", "перепроверь потом"), {}),
}


def read(say):
    return note(f"Запас 20 %. {say}.")


@pytest.mark.parametrize("name", CLEAN)
def test_a_clean_request_is_let_through(name):
    raw, expected = CLEAN[name]
    got = rc.check(read(raw["say"]), [raw], LISTS)
    [done] = got.do
    assert (got.skipped, got.ask, got.left, got.refused) == (None, [], [], [])
    assert done.do == raw["do"] and done.cut and not done.already
    assert {k: getattr(done, k) for k in expected} == expected


LINK, TAG = CLEAN["link"][0], CLEAN["tag"][0]


@pytest.mark.parametrize("no, state, acts", [
    (1, {"whole": False}, [LINK]), (2, {"fresh": False}, [LINK]), (3, {"typed": False}, [LINK]),
    (5, {}, [LINK] * 9)])
def test_a_whole_note_is_left_alone(no, state, acts):
    got = rc.check(replace(read(LINK["say"]), **state), acts, LISTS)
    assert got.skipped == no and not (got.do or got.ask or got.left)


@pytest.mark.parametrize("no, text, raw, why", [
    (4, "Удали эту запись.", act("remove", "Удали эту запись"), None),
    (4, "Свяжи с канатной дорогой.", {**LINK, "to": "R9"}, None),                        # an id nobody gave
    (4, "Свяжи с канатной дорогой.", {**LINK, "to": "P1"}, None),                        # an id of another list
    (4, "Каталист, пришли это Анне.", act("other", "Каталист, пришли это Анне"), "unknown"),
    (6, "Запас 20 %.", LINK, None),                                                      # words that are not there
    (6, "Свяжи с канатной дорогой. Свяжи с канатной дорогой.", LINK, None),
    (8, "Он пишет: «Свяжи с канатной дорогой».", LINK, None),
    (8, "> Свяжи с канатной дорогой", LINK, None),
    (8, "Он сказал: «Тимур, привет».", act("person", "Тимур", False, name="Тимур"), None),
    (9, "привяжи к той заметке", act("link", "привяжи к той заметке", to="R0"), "unknown"),    # which was not said
    (10, "поставь тег опоры", act("tag", "поставь тег опоры", name="расчёт"), "unknown"),
    (10, "назови А", act("title", "назови А", name="А"), "unknown"),
    (10, "назови Трос: запас", act("title", "назови Трос: запас", name="Трос: запас"), "unknown"),
    (10, "запиши как вопрос", act("kind", "запиши как вопрос", to="K1"), "unknown"),
    (11, "поставь дату 13 ноября", act("date", "поставь дату 13 ноября", name="2026-11-12"), "unknown"),
    (11, "поставь дату 12 ноября 2025", act("date", "поставь дату 12 ноября 2025", name="2026-11-12"), "unknown"),
    (13, "положи в папку Опоры", act("folder", "положи в папку Опоры", to=None, name="Опоры"), "missing"),
    (13, "перенеси в кристалл Стройка", act("crystal", "перенеси в кристалл Стройка", to=None), "missing"),
])
def test_an_act_is_refused_and_its_words_stay(no, text, raw, why):
    got = rc.check(note(text), [raw], LISTS)
    assert not got.do and not got.ask and got.refused == [(no, raw["say"])]
    assert got.left == ([{"say": raw["say"], "why": why}] if why else [])


def test_the_other_refusals():
    say = LINK["say"]
    # 1: he only reads here: nothing is done, one line says why
    got = rc.check(replace(read(say), writable=False), [LINK], LISTS)
    assert not got.do and got.left == [{"say": say, "why": "rights"}]
    # 5: one folder, five tags; the clean ones before are done
    six = ["трос", "крюк", "мост", "ветер", "опора", "крыша"]
    got = rc.check(note(", ".join(f"тег {t}" for t in six)), [act("tag", f"тег {t}", name=t) for t in six], LISTS)
    assert [a.name for a in got.do] == six[:5] and got.refused == [(5, "тег крыша")]
    # 7: the words he has read before
    text = f"Запас 20 %. {say}."
    assert rc.check(note(text + " Купить крюк.", [text]), [LINK], LISTS).refused == [(7, say)]
    # 8: a pasted piece is a quotation too
    got = rc.check(replace(read(say), pasted=((0, 200),)), [LINK], LISTS)
    assert got.refused == [(8, say)]
    # 12: the kind does not take this record
    raw = CLEAN["kind"][0]
    got = rc.check(read(raw["say"]), [raw], replace(LISTS, allowed=lambda kind: False))
    assert got.refused == [(12, raw["say"])]
    # 14: it is so already: nothing to do, the words go
    got = rc.check(replace(read(TAG["say"]), tags=("Расчёт",)), [TAG], LISTS)
    assert got.do[0].already and got.do[0].cut


def test_an_unclear_aim_becomes_a_question():
    say = "свяжи с расчётом опор"
    got = rc.check(read(say), [act("link", say, to=None, like=["R0", "R1"], name="расчётом опор")], LISTS)
    [q] = got.ask
    assert (q.kind, q.name, q.options, q.cut, got.do) == ("link", "расчётом опор", (ROAD,), True, [])
    # a name nobody has: the word stays where it is, the question shows it in the nominative
    got = rc.check(note("Вес 5 т, это Тимура слова."), [act("person", "Тимура", False, name="Тимур")], LISTS)
    [q] = got.ask
    assert (q.kind, q.word, q.name, q.key, q.cut) == ("who", "Тимура", "Тимур", "тимур", False)
    # one question for one name; a name the model made up is not shown
    twice = [act("person", "Тимур", False, name="Тимур Ким")] * 2
    [q] = rc.check(note("Сказал Тимур."), twice, LISTS).ask
    assert q.name == "Тимур"


def test_a_person_is_a_thought_and_her_words_stay():
    got = rc.check(note("Запас двадцать процентов, это Анна сказала."),
                   [act("person", "Анна", True, to="P1", name="Анна", sure=False)], LISTS)
    [done] = got.do
    assert (done.to, done.sure, done.cut) == (ANNA, False, False)
    # in a quotation a known person is bound and an unknown one is not asked about
    got = rc.check(note("Он пишет: «Анна уехала»."), [act("person", "Анна", False, to="P1", name="Анна")], LISTS)
    assert [a.to for a in got.do] == [ANNA]
    # one of two is at the record already: nothing to ask
    either = replace(LISTS, decide=lambda *_: who.Decision("ask", kind="which", options=(TIM, ANNA)))
    raw = [act("person", "Анна", False, name="Анна")]
    assert [q.kind for q in rc.check(note("Анна уехала."), raw, either).ask] == ["which"]
    got = rc.check(note("Анна уехала.", about=frozenset({ANNA})), raw, either)
    assert got.ask == [] and [(a.to, a.already) for a in got.do] == [(ANNA, True)]
