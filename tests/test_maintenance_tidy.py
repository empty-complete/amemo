"""«Прибирать записи» (amemo/maintenance/tidy.py): what is taken for the same text in parts, whose text gets a new
version and whose a proposal, how it is taken back, and what is never asked."""
import re
import uuid

import pytest

import contract
from amemo import authorship, crystals, db, identity, needs, records, review, rights
from amemo.agents import chat
from amemo.catalyst import credits, done
from amemo.ids import uuid7
from amemo.maintenance import runner, runs, tidy
from check_support import CHECK_PACK
from maintenance_support import cloud
from test_link_review import QUESTION
from test_maintenance_runner import FakeExecutors, go
from test_service_write import BOT, PERSON
from test_tags_links import pins, publish, retired, tagged
from versions_support import head, write

SPAN = "0194a3c0-0000-7000-8000-000000000001"
LINK = f"[[atm:{SPAN}|S-3]]"
WALL = (f"The deck is 42 m long. It is made of larch planks 140 mm wide. The gap between them is 8 mm. The span {LINK} "
        "is raised by 200 mm. At −5 °C the gap grows to 9 mm. Three things are checked every spring: the bolts M10, "
        "the planks, the oil. The boat hire asked for more room under the deck. Nobody walks here at night. The old "
        "rail stays as it is. A new one is ordered for May, and the painter comes in June to look at it.")
PARTS = f"""## The deck

The deck is 42 m long. It is made of larch planks 140 mm wide. The gap between them is 8 mm.

The span {LINK} is raised by 200 mm. At −5 °C the gap grows to 9 mm.

Three things are checked every spring:

- the bolts M10
- the planks
- the oil

The boat hire asked for more room under the deck. Nobody walks here at night.

The old rail stays as it is. A new one is ordered for May, and the painter comes in June to look at it."""


# --- the proof, no database ---

def test_the_same_words_in_parts_are_taken():
    assert tidy.laid_out(WALL, PARTS) == PARTS


@pytest.mark.parametrize("was, now", [
    ("42 m", "43 m"), ("−5 °C", "5 °C"), ("M10", "M12"), ("larch ", ""), ("The boat", "The small boat"),
    ("May, and", "May and"), (LINK, "S-3"), (SPAN, SPAN[:-1] + "2"), ("The old rail", "the old rail"),
    ("- the planks\n- the oil", "- the oil\n- the planks"), ("at night.", "at night. It is dark."),
    ("## The deck", "## The deck 2"), (PARTS, WALL), (PARTS, "")])
def test_any_other_word_number_code_or_link_is_not_taken(was, now):
    assert was in PARTS and tidy.laid_out(WALL, PARTS.replace(was, now)) is None


@pytest.mark.parametrize("old, new, same", [
    (f"Sizes: deck 42 m, rail 2,4 m. The span {LINK}: 200 mm.",
     "Sizes:\n\n| What | Size |\n|---|---|\n| deck | 42 m |\n| rail | 2,4 m |\n"
     f"| The span [[atm:{SPAN}\\|S-3]] | 200 mm |", True),
    ("Look at: 1) the bolts; 2) the oil.", "Look at:\n\n1. the bolts\n2. the oil", True),
    ("He wrote: «the bolts, then the oil».", "He wrote:\n\n- «the bolts\n- then the oil».", True),
    ("The gap is 8 – 9 mm.", "- The gap is 8\n- 9 mm.", False),
    ("Boards – larch, rails – pine.", "| Part | Wood |\n|---|---|\n| Boards | larch |\n| rails | pine |", True),
    # a dash before a number may be its minus: it neither goes, nor comes, nor moves to the start of a cell
    ("Works down to – 40 °C, width – 3 m.", "- Works down to – 40 °C\n- width – 3 m", True),
    ("Works down to – 40 °C.", "| What | Limit |\n|---|---|\n| Works down to | 40 °C |", False),
    ("Lower limit: – **5 °C**.", "- Lower limit\n- 5 °C", False),
    (f"It holds – [[atm:{SPAN}|5 kN]].", f"It holds\n\n[[atm:{SPAN}|5 kN]]", False),
    ("Width – 3 m.", "- Width\n- – 3 m", False),
    ("Upper limit: 5 °C.", "- Upper limit\n- – 5 °C", False),
    ("Upper limit: 5 °C.", "- Upper limit –\n- 5 °C", False),
    ("The scale is 1 : 50 here.", "The scale is 1\n\n50 here.", False),
    ("It is 2.4 m wide.", "It is 2\n\n4 m wide.", False),
    ("«See [[atm:1|the span]] first».", "«See [[atm\n\n1|the span]] first».", False)])
def test_only_signs_at_the_edges_of_the_parts_may_go(old, new, same):
    assert tidy.same(old, new) is same


def wall(text: str, again: bool = False) -> tidy.Wall:
    return tidy.Wall(uuid7(), uuid7(), "", {}, {"en": text}, again)


def test_the_answers_find_their_records_and_a_question_is_never_too_long():
    walls = [wall("one\n\ntwo"), wall("three")]
    asked = tidy.ask(walls, "ab12")
    assert tidy.read(walls, "ab12", asked) == [["one\n\ntwo"], ["three"]]
    assert tidy.read(walls, "ab12", asked.replace("<<<ab12 2>>>", "")) == [["one\n\ntwo"], [None]]
    assert tidy.read(walls, "cd34", asked) == [[None], [None]]

    def sizes(walls):
        return [len(part) for part in tidy.questions(walls)]
    assert sizes([wall("x")] * 7) == [5, 2] and sizes([wall("x" * 7000)] * 2) == [1, 1]
    assert sizes([wall("x"), wall("x", again=True), wall("x"), wall("x")]) == [1, 1, 2]


# --- a pass ---

@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_PACKS", str(CHECK_PACK))
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setattr(review, "AUDIT_RATE", 0.0)
    db.prepare(pg)
    runs.set_flags(pg, enabled=True, tidies=True)
    return pg


class Model:
    """Gives back every text as lay says."""

    def __init__(self, lay=lambda text: text):
        self.lay, self.asked = lay, []

    def __call__(self, client, model, prompt, env, effort=None, *, cancel=None, timeout=None):
        texts = re.findall(r"<<<(\w+) (\d+)>>>\n(.*?)\n<<<\1 end>>>", prompt, re.S)
        self.asked.append([text for _, _, text in texts])
        return "\n".join(f"<<<{mark} {n}>>>\n{self.lay(text)}\n<<<{mark} end>>>" for mark, n, text in texts)


@pytest.fixture
def model(monkeypatch):
    made = Model()
    monkeypatch.setattr(chat, "completion", made)
    return made


def put(kb, name: str, text: str, agent=BOT, **extra) -> uuid.UUID:
    return write(kb, {"kind": "note", "label": {"en": name}, "summary_plain": {"en": f"{name}: what is known."},
                      "body": {"en": text}}, agent=agent, **extra)


def texts(kb) -> tuple[str, str]:
    """The wall and its parts with a link to a record of this base."""
    span = str(put(kb, "The span", "It stands over the canal."))
    return WALL.replace(SPAN, span), PARTS.replace(SPAN, span)


def body(kb, record) -> str:
    return head(kb, record)[2]["body"]["en"]


def test_the_text_of_a_program_is_laid_out_and_comes_back_in_one_press(kb, model):
    whole, parts = texts(kb)
    good, bad = put(kb, "Footbridge", whole), put(kb, "Quay", whole + " The sand weighs 3 t.")
    model.lay = lambda text: parts if text == whole else f"{parts}\n\nThe sand weighs 4 t."
    before = head(kb, good)
    out, *_ = go(kb)
    assert (out["result"], out["tidy"]) == ("done", {"state": "done", "reason": None, "handled": 1})
    _, n, payload, status = head(kb, good)
    assert (n, payload, status) == (2, {**before[2], "body": {"en": parts}}, before[3])
    assert credits.current(kb, [f"atm:{good}"])[f"atm:{good}"]["writer"] == BOT
    assert head(kb, bad)[1] == 1                             # a number was changed: the text stays as it was

    told = done.view(kb)
    contract.component("CatalystDone", told)
    [group] = told["days"][0]["groups"]
    assert (group["group"], group["rows"][0]["refs"][0]["ref"]) == ("tidied", f"atm:{good}")
    call, key = needs.Call(kb, identity.ensure(kb, PERSON), PERSON), group["rows"][0]["key"]
    undone = done.take_back(call, key=key)
    assert undone["undone"] == 1 and head(kb, good)[1:] == (3, *before[2:]) and done.view(kb) == {"days": []}
    assert needs.undo(call, uuid.UUID(undone["undo"])) == {"undone": 1, "skipped": []}
    assert body(kb, good) == parts and done.view(kb) == told
    assert done.undo(kb, agent=PERSON, key=key) == {"undone": 1, "skipped": []}
    assert head(kb, good)[1:] == (5, *before[2:]) and done.view(kb) == {"days": []}
    # what did not come out and what was taken back is not asked about again
    assert go(kb)[0]["tidy"]["reason"] == "nothing_to_tidy" and len(model.asked) == 1


def test_what_was_changed_since_is_not_taken_back(kb, model):
    whole, parts = texts(kb)
    record = put(kb, "Footbridge", whole)
    model.lay = lambda _: parts
    go(kb)
    [group] = done.view(kb)["days"][0]["groups"]
    write(kb, {**head(kb, record)[2], "body": {"en": "The deck is closed."}}, record_id=record, agent=PERSON)
    assert done.undo(kb, agent=PERSON, key=group["rows"][0]["key"])["undone"] == 0
    assert body(kb, record) == "The deck is closed."


def test_the_text_of_a_person_is_only_proposed_in_one_row(kb, model, tmp_path):
    whole, parts = texts(kb)
    mine = [put(kb, name, whole, agent=PERSON) for name in ("Footbridge", "Quay")]
    mine.append(put(kb, "Lock", whole))
    records.set_status(kb, "atom", mine[2], "verified", agent=PERSON)
    model.lay = lambda _: parts
    uid = identity.ensure(kb, PERSON)

    def stand() -> list[tuple]:
        written = credits.current(kb, [f"atm:{r}" for r in mine])
        return [(head(kb, r)[3], written[f"atm:{r}"]["writer"]) for r in mine]
    before = stand()

    def call() -> needs.Call:
        return needs.Call(kb, uid, PERSON, state=tmp_path, owner="ann")

    assert go(kb)[0]["tidy"]["handled"] == 3 and [head(kb, r)[1] for r in mine] == [1, 1, 1]
    [row] = needs.page(call())["items"]
    assert (row["kind"], row["n"], row["values"]) == ("edit", 3, {})
    assert [i["values"] for i in row["items"]] == [{"fields": ["layout"], "value": None}] * 3
    with kb.transaction():                                   # another question about the same words
        review.insert_item(kb, "atom", mine[0], head(kb, mine[0])[0], "semantic", changeset_id=None, details={},
                           agent=BOT, at=records._now())

    undo = needs.answer(call(), row["key"], "right")["undo"]
    assert [body(kb, r) for r in mine] == [parts] * 3 and stand() == before
    assert kb.execute("SELECT i.reason, r.n FROM review_item i JOIN atom_revision r ON r.id = i.atom_revision_id "
                      "WHERE i.record_id = %s AND i.state = 'queued'", (mine[0],)).fetchall() == [("semantic", 2)]
    assert needs.undo(call(), uuid.UUID(undo)) == {"undone": 3, "skipped": []}
    assert [body(kb, r) for r in mine] == [whole] * 3 and needs.page(call())["items"][0]["n"] == 3


def test_a_layout_goes_back_with_what_rests_on_the_words(kb, tmp_path):
    """A link of Catalyst and an exchange of the chat about the text of a person."""
    whole, parts = texts(kb)
    mine, thread = put(kb, "Footbridge", whole, agent=PERSON), uuid7()
    pid, link = publish(kb, tagged(kb, "question", QUESTION, ()), f"atm:{mine}", "The gap between them is 8 mm.")
    kb.execute("INSERT INTO agent_chat_thread (id, login, slot, title) VALUES (%s, 'ann', 'linker', 'Bridge')",
               (thread,))
    kb.execute("INSERT INTO agent_chat_turn (thread, login, slot, profile, client_key, question, answer, sources, "
               "memory_context) VALUES (%s, 'ann', 'linker', 'one', %s, 'How wide?', '8 mm', '[]', %s)",
               (thread, uuid7(), [head(kb, mine)[0]]))
    [found] = tidy.waiting(kb)
    with kb.transaction():
        assert tidy.settle(kb, found, [parts])
    uid = identity.ensure(kb, PERSON)

    def call() -> needs.Call:
        return needs.Call(kb, uid, PERSON, state=tmp_path, owner="ann")

    def agree() -> uuid.UUID:
        [row] = [i for i in needs.page(call())["items"] if i["kind"] == "edit"]
        return uuid.UUID(needs.answer(call(), row["key"], "right")["undo"])

    def rests() -> tuple:
        [recalled] = kb.execute("SELECT memory_context FROM agent_chat_turn").fetchone()
        return retired(kb, link), pins(kb, pid)[0], recalled == [head(kb, mine)[0]]

    undo = agree()
    assert body(kb, mine) == parts and rests() == (None, 2, True)
    assert needs.undo(call(), undo) == {"undone": 1, "skipped": []}
    assert body(kb, mine) == whole and rests() == (None, 3, True)
    agree()                                                  # asked again it is the same layout, not a new text
    assert rests() == (None, 4, True) and authorship.text_head(kb, mine)[1] == 1


def test_only_the_crystals_he_may_write_are_tidied(kb, model):
    whole, _ = texts(kb)
    reading = uuid.UUID(crystals.create(kb, "Reading", agent=PERSON)["id"])
    put(kb, "Quay", whole, crystal=reading)
    rights.choose(kb, PERSON, "catalyst", seen=rights.version(kb, PERSON), crystal=reading, mode="read")
    cloud(kb, f"atm:{put(kb, 'Lock', whole)}")
    assert go(kb, owner=PERSON)[0]["tidy"]["reason"] == "nothing_to_tidy" and model.asked == []
    put(kb, "Footbridge", whole)
    go(kb, owner=PERSON)
    assert model.asked == [[whole]]


def test_nothing_is_asked_while_it_is_off_without_a_model_or_over_the_limit(kb, model, monkeypatch):
    put(kb, "Footbridge", texts(kb)[0])
    assert go(kb, executors=FakeExecutors(missing={"claude-code"}))[0]["tidy"]["reason"] == "executor_missing"
    with monkeypatch.context() as patch:
        patch.setattr(runner, "_waits", lambda *_: "runs_limit")
        assert go(kb)[0]["tidy"]["reason"] == "runs_limit"
    runs.set_flags(kb, tidies=False)
    assert go(kb)[0]["tidy"]["reason"] == "tidy_off" and model.asked == []


def test_a_question_without_an_answer_waits_a_week_and_goes_alone(kb, monkeypatch):
    whole, _ = texts(kb)
    for name in ("Footbridge", "Quay"):
        put(kb, name, whole)

    def failing(code):
        def completion(*_args, **_kw):
            raise chat.ChatError(503, code, "the agent could not complete its reply")
        monkeypatch.setattr(chat, "completion", completion)
        return go(kb)[0]
    assert failing("usage_limit")["tidy"] == {"state": "failed", "reason": "usage_limit", "handled": 0}
    assert len(tidy.waiting(kb)) == 2                        # the client is down: the texts are not at fault
    out = failing("timeout")
    assert out["tidy"]["reason"] == "timeout" and "timeout" in out["reasons"] and tidy.waiting(kb) == []
    kb.execute("UPDATE catalyst_tidy SET tried_at = now() - interval '8 days'")
    assert [len(part) for part in tidy.questions(tidy.waiting(kb))] == [1, 1]
