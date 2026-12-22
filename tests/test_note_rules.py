"""Правила заметок Каталиста (спецификация 2026-12-15, раздел 3): что проходит и что отказывается, на двух языках,
и дословный текст правил и отказов для агента."""
import pytest

from amemo import api, authorship, db
from amemo.catalyst import memory_policy, scope
from amemo.agents import memory
from amemo.agents import note_rules as nr
from amemo.maintenance import runs

PASS = ["Связи между нормами СП стоит проверять по разделам", "Владелец считает нагрузки в килопаскалях",
        "The owner prefers metric units in loads", "Owner agreed to keep drafts for a week",
        "Договорились: черновики встреч хранить неделю.\nПотом — в архив."]
FAIL = {"tool_name": ["amemo_link_propose отказал из-за смещений", "The amemo_keeper_note call failed"],
        "record_id": ["Запись atm:0193b7c2-5e1a-7d40-9f2e-000000000001 дублирует другую",
                      "Proposal 01a27668-91c5-72e3-8c46-50b2525a847b was a probe"],
        "escape": ["Итог:\\n\\nнет", "Line one\\tline two"],
        "code": ["поле `quote` пустое", "Use `start` here"],
        "about_tools": ["Offsets are counted from the label", "Смещения считать от начала названия",
                        "The payload needs a label"]}


@pytest.mark.parametrize("text", PASS)
def test_passes(text):
    assert nr.problems(text) == []
    assert nr.problems(text, "Нагрузки — в килопаскалях") == []


@pytest.mark.parametrize("code,text", [(c, t) for c, ts in FAIL.items() for t in ts])
def test_fails(code, text):
    assert code in nr.problems(text)


def test_title_rules():
    assert "title_long" in nr.problems("ok", "x" * 81)
    assert nr.problems("ok", "x" * 80) == []
    assert "tool_name" in nr.problems("ok", "amemo_search")


def test_the_note_from_the_owners_screenshot_is_refused():
    text = ("My amemo_link_propose call failed: offsets for 01a27668-91c5-72e3-8c46-50b2525a847b were wrong."
            "\\n\\nNext time count from the label.")
    assert set(nr.problems(text)) == {"tool_name", "record_id", "escape", "about_tools"}


def test_rules_and_refusals_are_exact_english():
    assert nr.RULES == (
        "Notes rules. A note is about the owner's knowledge only: a conclusion from the owner's records, an "
        "agreement with the owner, or an observation about the owner's material. Never about your own mistakes, "
        "tools, calls, ids, formats or offsets. Write in the owner's language, in plain words, one thought per note. "
        "Title: a statement or a topic, at most 80 characters. No tool names, no record ids (link records instead), "
        "no \\n or \\t typed as text, no code or backticks. At most 3 notes per pass; none is a normal result. "
        "Lessons about how tools work go to amemo_keeper_lesson.")
    assert nr.refusal(["tool_name"]) == ("Refused: the note names a tool (amemo_...). Notes are about the owner's "
                                         "knowledge; save lessons about tools with amemo_keeper_lesson.")
    for text in (nr.RULES, nr.LIMIT, nr.PLACEHOLDER, nr.TAIL, *nr.REFUSALS.values()):
        assert not any("Ѐ" <= c <= "ӿ" for c in text)


@pytest.mark.parametrize("reason,expected", [
    ("probe", True), ("test 1", True), ("тест", True), ("ok", True), ("probe test 42", True),
    ("Проба проба тест", True), ("The second note gives the load for the first", False),
    ("Уточняет определение", False), ("Same standard", False),
    ("Норма даёт значение для расчёта", False), ("A test result supports the claim", False)])
def test_placeholder_reasons(reason, expected):
    assert nr.placeholder(reason) is expected


@pytest.fixture
def kb(pg):
    db.prepare(pg, owner="person:ann")
    memory_policy.set_consent(pg, "person:ann", True, 0)
    return pg


def write_memory(conn, *args, **kwargs):
    with scope.operation(conn, "person:ann"):
        return memory.write(conn, *args, **kwargs)


def run_note(conn, *args, **kwargs):
    with scope.operation(conn, "person:ann", service=True):
        return api.keeper_note(conn, *args, **kwargs)


def keeper_notes(conn):
    return api.record_list(conn, author="keeper", owner="person:ann")["items"]


def test_write_refuses_a_note_that_breaks_the_rules(kb, store):
    with pytest.raises(api.Rejected) as refused:
        write_memory(kb, store, None, "amemo_link_propose failed:\\n\\noffsets were wrong", owner="person:ann")
    assert refused.value.code == "note_rules" and refused.value.rules == ["tool_name", "escape", "about_tools"]
    assert str(refused.value).startswith("Refused: the note names a tool")
    assert keeper_notes(kb) == []
    assert write_memory(kb, store, None, "Владелец считает нагрузки в килопаскалях", owner="person:ann")["ref"].startswith("atm:")


def test_at_most_three_notes_per_pass(kb, store):
    with scope.operation(kb, "person:ann", service=True):
        run = runs.start(kb, role="linker", client="claude-code", requested="claude-opus-5-5", interval_end=None)
    principal = runs.RunPrincipal(run_id=run, role="linker", agent="model:claude-code", model=None,
                                  model_source="unknown")
    for i in range(3):
        run_note(kb, store, None, principal=principal, owner="person:ann", text=f"Наблюдение номер {i + 1} о материале владельца")
    with pytest.raises(api.Rejected) as refused:
        run_note(kb, store, None, principal=principal, owner="person:ann", text="Четвёртое наблюдение о материале")
    assert refused.value.code == "note_limit"
    assert len(keeper_notes(kb)) == 3
    # в чате предела за обход нет
    write_memory(kb, store, None, "Договорённость из разговора с владельцем", owner="person:ann")
    assert len(keeper_notes(kb)) == 4
    origins = authorship.origins(kb, [n["ref"] for n in keeper_notes(kb)])
    assert set(origins.values()) == {authorship.KEEPER_AGENT}


def test_the_note_limit_counts_the_whole_pass(kb, store):
    """L3: предел три заметки — на обход: второй запуск того же обхода продолжает счёт."""
    with scope.operation(kb, "person:ann", service=True):
        first = runs.start(kb, role="linker", client="claude-code", requested="claude-opus-5-5", interval_end=None)
        later = runs.start(kb, role="reviewer", client="claude-code", requested="claude-opus-5-5", interval_end=None)
    for i in range(3):
        write_memory(kb, store, None, f"Наблюдение номер {i + 1} о материале владельца", run_id=first, owner="person:ann")
    with pytest.raises(api.Rejected) as refused:
        write_memory(kb, store, None, "Ещё одно наблюдение о материале", run_id=later, owner="person:ann")
    assert refused.value.code == "note_limit"
