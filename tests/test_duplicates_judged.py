"""Doubles that Catalyst decides himself (a20): what the service must see besides his word, what forbids a join, how the
join leaves the words of a person alone, and the way back."""
import uuid

import pytest
from psycopg.types.json import Jsonb

from amemo import api, authorship, db, duplicates, identity, merges, needs, objects, records, review, tags
from amemo.catalyst import done, scope
from amemo.link_review import PUBLISHER
from amemo.maintenance import doubles, runs, verify
from check_support import MD, PDF
from maintenance_support import cloud
from merge_support import MODEL, OWNER, PERSON, active_links, edit, link, put, retired_at, status
from test_maintenance_verify import finish, verifier
from test_maintenance_verify_pass import Agent, go
from versions_support import cloud_crystal, head, twin

WHY = "Both sign the same reports of one site."


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def named(kb, name, kind="person", **body):
    return put(kb, {"kind": kind, "label": {"ru": name}, **body})


def found(kb) -> set:
    """The older card of every pair one search has marked for Catalyst."""
    return {q["pair"] for q in duplicates.scan(kb)["queued"]}


def answered(kb) -> None:
    kb.execute("UPDATE review_item SET state = 'done', closed_at = now() WHERE reason = 'duplicate' "
               "AND state = 'queued'")


# --- the lane of a pair ---

def test_look_again_never_takes_a_double(kb):
    """The pair waits for him, but it is no record to compare: only a run that names doubles gets it, his own cards
    too."""
    for words in ("Главный инженер.", "Подписал акт."):
        newer = put(kb, {**OWNER, "summary_plain": {"ru": words}}, agent=authorship.KEEPER_AGENT)
    [item] = duplicates.scan(kb)["queued"]
    assert review.lane(kb, item["id"]) == "catalyst" and verify.open_count(kb, doubles=True) == 1
    assert (verify.open_count(kb), api.base(kb)["to_compare"], verify.progress(kb)["open_semantic"]) == (0, 0, 0)
    with pytest.raises(api.Conflict) as e:
        verify.ask(kb, f"atm:{newer}", agent=PERSON)
    assert e.value.code == "nothing_to_compare"
    run = verifier(kb)
    assert verify.queue(kb, principal=run)["items"] == []
    [given] = review.claim(kb, agent=authorship.KEEPER_AGENT, reasons=["duplicate"], limit=5, run_id=run.run_id)
    assert given["record_id"] == newer


# --- which pairs he is given ---

def test_what_the_service_must_see(kb, store, docs):
    """The table of proofs, a line each: two names, two bodies, the fact that is there, and is Catalyst asked."""
    one, other = ({"sources": [{"object": f"obj:{v.object_id}", "object_version": v.n, "digest": v.digest}]}
                  for v in (objects.ingest(kb, store, docs, path, agent=PERSON) for path in (MD, PDF)))
    quoted = {"sources": [one["sources"][0] | {"quote": "Кронштейн"}]}
    bridge, tunnel = ({"about": [f"atm:{named(kb, name, 'project')}"]} for name in ("Мост", "Тоннель"))
    lines = [
        # equal and in full: nothing more is needed
        ("Абрамов Кирилл Ильич", "Абрамов Кирилл Ильич", one, other, True),
        # two words, initials, another name: one common fact, or two equal names without any source
        ("Лебедев К.Н.", "Лебедев К.Н.", {}, {}, True),
        ("Волков К.Н.", "Волков К.Н.", one, other, False),
        ("Глебов К.Н.", "Глебов К.Н.", one, one, True),
        ("Демин К.Н.", "Демин К.Н.", bridge, bridge, True),
        ("Ершов К.Н.", "Ершов К.Н.", bridge, tunnel, False),
        ("Жуков Пётр Сергеевич", "Жуков П.С.", {}, {}, False),
        ("Зайцев Пётр Сергеевич", "Зайцев П.С.", bridge, bridge, True),
        ("Исаев Пётр", "Лаптев Фёдор", {}, {"aliases": ["Исаев Пётр"]}, False),
        # a surname with one initial: a common project is not enough, the same quoted place is
        ("Карпов П.", "Карпов П.", bridge, bridge, False),
        ("Макаров П.", "Макаров П.", quoted, quoted, True),
    ]
    pairs = {(x, i): named(kb, x, **a) for i, (x, _, a, _, _) in enumerate(lines)}
    for _, y, _, b, _ in lines:
        named(kb, y, **b)
    things = {name: named(kb, name, "organization", **a) for name, a in (("ООО Ромашка", {}), ("Анкер-10", one))}
    named(kb, "ооо ромашка", "organization")
    named(kb, "Анкер 10", "organization")
    linked = named(kb, "Лосев П.")
    link(kb, "same_as", linked, named(kb, "Лосев П."))
    marked = found(kb)
    assert [(x, f"atm:{pairs[x, i]}" in marked) for i, (x, *_) in enumerate(lines)] == [
        (x, wanted) for x, *_, wanted in lines]
    assert {name: f"atm:{ref}" in marked for name, ref in things.items()} == {"ООО Ромашка": True, "Анкер-10": False}
    assert f"atm:{linked}" in marked


def test_what_forbids_a_join(kb):
    """Each of these has the proof, one full name and one project, and something that no answer of his outweighs."""
    bridge, tunnel = (f"atm:{named(kb, name, 'project')}" for name in ("Мост", "Тоннель"))
    firms = [named(kb, name, "organization") for name in ("СМУ-1", "СМУ-2")]
    got, wanted = {}, {}

    def two(surname, why, one=None, second=None):
        a, b = (named(kb, f"{surname} Пётр Ильич", **{"about": [bridge], **(body or {})}) for body in (one, second))
        wanted[surname] = why
        got[surname] = lambda: duplicates.judge_blocker(kb, a, b, "same_name")
        return a, b

    free, _ = two("Абрамов", None)
    a, b = two("Белов", "person")
    duplicates.mark_distinct(kb, a, b, agent=PERSON, reason="Отец и сын.")
    # a third card: the person parted it from the first, then joined it into the second
    a, b = two("Волков", "person")
    c = named(kb, "Волков Пётр Ильич")
    duplicates.mark_distinct(kb, a, c, agent=PERSON, reason="Отец и сын.")
    merges.merge(kb, b, c, agent=PERSON)
    # the same with a join they took back
    a, b = two("Глебов", "person")
    c = named(kb, "Глебов Пётр Ильич")
    merges.undo(kb, merges.merge(kb, a, c, agent=PERSON)["id"], agent=PERSON)
    merges.merge(kb, b, c, agent=PERSON)
    link(kb, "see_also", *two("Демин", "linked:see_also"))
    link(kb, "contradicts", *two("Ершов", "contradiction:contradicts"))
    two("Жуков", "names", {"aliases": ["Жуков Сергей Ильич"]})
    for person, firm in zip(two("Зайцев", "organization"), firms):
        link(kb, "part_of", person, firm)
    two("Исаев", "conflict:valid_from", {"valid_from": "2024-01-01"}, {"valid_from": "2025-01-01"})
    two("Карпов", "private", {"scope": {"visibility": "private"}}, {"scope": {"visibility": "private"}})
    _, b = two("Лосев", "waits")
    records.commit(kb, [records.Item("atom", {**OWNER, "label": {"ru": "Лосев Пётр Ильич"}}, b,
                                     review_state="pending")], agent="model:other")
    _, b = two("Макаров", "status")
    records.set_status(kb, "atom", b, "rejected", agent=PERSON)
    for person, note in zip(two("Носов", "link_words"), ("Вёл расчёт.", "Принимал работы.")):
        records.commit(kb, [], [{"rel": "used_in", "src": f"atm:{person}", "dst": bridge, "note": note}], agent=PERSON)
    x, y = (named(kb, "Ромашка", "organization", about=[ref]) for ref in (bridge, tunnel))
    assert {surname: why() for surname, why in got.items()} == wanted
    assert duplicates.judge_blocker(kb, x, y, "same_name") == "about"
    assert found(kb) == {f"atm:{free}"}


def test_a_hidden_member_still_forbids_and_a_hidden_link_too(kb):
    secret = named(kb, "Тайный проект", "project")
    a, b, c = (named(kb, "Абрамов Кирилл Ильич") for _ in range(3))
    duplicates.mark_distinct(kb, a, c, agent=PERSON, reason="Отец и сын.")
    merges.merge(kb, b, c, agent=PERSON)
    d, e = (named(kb, "Белов Кирилл Ильич") for _ in range(2))
    link(kb, "used_in", e, secret)
    assert duplicates.judge_blocker(kb, d, e, "same_name") is None
    seen = frozenset(r[0] for r in kb.execute("SELECT id FROM atom WHERE NOT id = ANY(%s)", ([c, secret],)))
    with scope.operation(kb, runs.owner(), selection=scope.Selection(atoms=seen), service=True):
        assert duplicates.judge_blocker(kb, a, b, "same_name") == "person"
        assert duplicates.judge_blocker(kb, d, e, "same_name") == "hidden"


def test_a_settled_pair_stays_settled(kb, monkeypatch):
    """An answer holds for a week and for as long as neither text is new, at both doors: the search and the linker."""
    body = {"kind": "person", "label": {"ru": "Лебедев К.Н."}, "tags": ["вода"]}
    a, b = put(kb, body), put(kb, body)

    def asked():
        try:
            by_linker = duplicates.propose(kb, f"atm:{a}", f"atm:{b}", WHY)["item"] is not None
        except duplicates.ProposeError as e:
            assert e.code == "distinct"
            by_linker = False
        answered(kb)
        return by_linker

    assert found(kb) == {f"atm:{a}"} and duplicates.propose(kb, f"atm:{a}", f"atm:{b}", WHY)["item"] is None
    answered(kb)
    assert found(kb) == set() and not asked()
    monkeypatch.setattr(duplicates, "ANSWERED", "0 seconds")             # a week has gone by
    tags.rename(kb, "вода", "насосы", agent=PERSON)                      # and a renamed tag is no new text
    assert found(kb) == set() and not asked()
    edit(kb, b, {**body, "tags": ["насосы"], "aliases": ["Лебедев Кирилл"]})
    monkeypatch.setattr(duplicates, "ANSWERED", "7 days")
    assert found(kb) == set() and not asked()                            # a new text, but the answer is of today
    monkeypatch.setattr(duplicates, "ANSWERED", "0 seconds")
    assert found(kb) == {f"atm:{a}"}
    answered(kb)
    monkeypatch.setattr(duplicates, "ANSWERED", "7 days")
    duplicates.mark_distinct(kb, a, b, agent=PERSON, reason="Отец и сын.")
    assert found(kb) == set() and not asked()
    duplicates.withdraw_distinct(kb, duplicates.distinct_mark(kb, a, b)["id"], agent=PERSON)
    assert found(kb) == {f"atm:{a}"}                                     # taken back: open at once


def test_a_programs_different_needs_a_strong_fact(kb):
    a, b = (named(kb, "Абрамов Кирилл Ильич") for _ in range(2))
    duplicates.mark_distinct(kb, a, b, agent="model:cowork", reason="Two engineers of one firm.")
    assert found(kb) == set()                                            # one full name is no longer enough
    link(kb, "same_as", a, b)
    [queued] = duplicates.scan(kb)["queued"]
    details = kb.execute("SELECT details FROM review_item WHERE id = %s", (queued["id"],)).fetchone()[0]
    assert details["claim"]["reason"] == "Two engineers of one firm."


def test_an_unfit_row_is_closed_and_a_bad_pair_does_not_end_the_search(kb, monkeypatch):
    a, b = (named(kb, "Лебедев К.Н.") for _ in range(2))
    assert found(kb) == {f"atm:{a}"}
    link(kb, "see_also", a, b)
    broken, _, good, _ = (named(kb, name) for name in ("Абрамов К.Н.", "Абрамов К.Н.", "Белов К.Н.", "Белов К.Н."))
    judge = duplicates.judge_blocker

    def judged(conn, older, newer, rule, **kw):
        if older == broken:
            conn.execute("SELECT 1 / 0")
        return judge(conn, older, newer, rule, **kw)

    monkeypatch.setattr(duplicates, "judge_blocker", judged)
    assert found(kb) == {f"atm:{good}"}
    assert kb.execute("SELECT state FROM review_item WHERE record_id = %s", (b,)).fetchall() == [("obsolete",)]


def test_server_and_cloud_copy_are_left_alone(kb):
    a, b = (named(kb, "Абрамов Кирилл Ильич") for _ in range(2))
    cloud(kb, f"atm:{a}", f"atm:{b}")
    assert duplicates.judge_blocker(kb, a, b, "same_name") == "read_only" and found(kb) == set()
    c, d = (named(kb, "Белов Кирилл Ильич") for _ in range(2))
    lab = cloud_crystal(kb)
    twin(kb, d, lab)
    assert duplicates.judge_blocker(kb, c, d, "same_name") is None       # the one with a version in the cloud stays
    twin(kb, c, lab)
    assert duplicates.judge_blocker(kb, c, d, "same_name") == "versions"
    # a team server has no Catalyst: there every pair of names is put before its members, as before
    e, f = (named(kb, name) for name in ("Карпов П.", "Карпов П."))
    kb.execute("INSERT INTO meta (key, value) VALUES ('team', %s)", (Jsonb({"since": "2026-12-15T00:00:00Z"}),))
    assert duplicates.judge_blocker(kb, e, f, "same_name") == "team" and f"atm:{e}" in found(kb)


# --- the join ---

def judged(kb, older, newer, rule="same_name", item=None) -> dict:
    """What the service does with «one and the same» of Catalyst."""
    return merges.merge(kb, older, newer, agent=duplicates.CATALYST, judged=True, rule=rule, review_item=item)


def test_which_card_stays(kb):
    def stays(one: dict, second: dict, agent=MODEL, version=False):
        name = {"kind": "person", "label": {"ru": "Лебедев К.Н."}}
        a, b = put(kb, {**name, **one}), put(kb, {**name, **second}, agent=agent)
        if version:
            twin(kb, b, cloud_crystal(kb))
        survivor, _ = duplicates.stays(kb, a, b, *(head(kb, x)[2] for x in (a, b)))
        return "older" if survivor == a else "newer"

    text, more = ({"summary_plain": {"ru": words}}
                  for words in ("Главный инженер.", "Главный инженер.\n\nПодписал акт."))
    full = {"label": {"ru": "Лебедев Кирилл Николаевич"}}
    assert [stays(more, {}, agent=PERSON), stays(more, {}, version=True), stays(text, more), stays({}, full),
            stays(full, more | {"label": {"ru": "Лебедев К.Н."}}), stays({}, {}), stays(text, text)] == [
        "newer", "newer", "newer", "newer", "newer", "older", "older"]
    assert stays(text, {"summary_plain": {"ru": "Главный инженер. Подписал акт."}}) == "older"    # a part of a sentence


def test_a_persons_card_is_not_written(kb):
    """A double that would add only a name or a tag is joined at once and leaves the person's words as they are."""
    about = {"about": [f"atm:{named(kb, 'Мост', 'project')}"]}
    theirs = named(kb, "Лебедев К.Н.", tags=["люди"], confidence=0.6, **about)
    mine = put(kb, {"kind": "person", "label": {"ru": "Лебедев Кирилл Николаевич"},
                    "summary_plain": {"ru": "Главный инженер."}, **about}, agent=PERSON)
    before = head(kb, mine)
    done = judged(kb, theirs, mine, "initials")
    assert (done["survivor"], done["retired"]) == (f"atm:{mine}", f"atm:{theirs}")
    assert status(kb, theirs) == "superseded" and head(kb, mine) == before
    assert authorship.is_persons(kb, mine, "auto_verified")
    assert records.resolve(kb, f"atm:{theirs}", follow_merge=True) == ("atom", mine)
    merges.undo(kb, done["id"], agent=PERSON)
    assert head(kb, mine) == before and status(kb, theirs) == "draft"
    assert duplicates.judge_blocker(kb, theirs, mine, "initials") == "person"
    longer = named(kb, "Лебедев К.Н.", summary_plain={"ru": "Подписал акт."}, **about)
    with pytest.raises(merges.MergeError) as e:
        judged(kb, mine, longer, "initials")
    assert e.value.why == "person_text" and head(kb, mine) == before and status(kb, longer) == "draft"


def test_marks_and_verdicts_follow_the_joined_text(kb, store, docs):
    """The joined text is compared with its sources like any other, and so is each of the two after the way back."""
    file = objects.ingest(kb, store, docs, PDF, agent=PERSON)

    def sourced(words, page):
        record = named(kb, "Лебедев Кирилл Николаевич", summary_plain={"ru": words}, sources=[
            {"object": f"obj:{file.object_id}", "object_version": file.n, "digest": file.digest, "quote": words,
             "selectors": [{"type": "page", "value": str(page)}]}])
        kb.execute("UPDATE source SET verdict = 'ok', page = %s, checked_at = now() WHERE atom_revision_id = %s",
                   (page, head(kb, record)[0]))
        return record

    def quotes(record):
        return kb.execute("SELECT quote, verdict, page FROM source WHERE atom_revision_id = %s ORDER BY position",
                          (head(kb, record)[0],)).fetchall()

    def marks(record):
        return kb.execute(f"SELECT ri.reason, {review.lane_sql()} FROM review_item ri WHERE ri.record_id = %s "
                          "AND ri.state = 'queued' AND ri.reason <> 'duplicate'", (record,)).fetchall()

    a, b = sourced("Отвечает за мачту.", 1), sourced("Принимал датчики.", 2)
    third = named(kb, "Лебедев Кирилл Николаевич")
    records.set_status(kb, "atom", a, "needs_review", agent=MODEL)
    with kb.transaction():
        review.insert_item(kb, "atom", b, head(kb, b)[0], "semantic", changeset_id=None, details={}, agent=MODEL,
                           at=records._now())
    rows = {q["record"]: q["id"] for q in duplicates.scan(kb)["queued"]}
    one, two = quotes(a), quotes(b)
    done = judged(kb, a, b, item=rows[f"atm:{b}"])
    assert done["survivor"] == f"atm:{a}" and quotes(a) == one + two == [
        ("Отвечает за мачту.", "ok", 1), ("Принимал датчики.", "ok", 2)]
    assert marks(a) == [("semantic", "catalyst")] and marks(b) == [] and status(kb, a) == "needs_review"
    states = dict(kb.execute("SELECT id::text, state FROM review_item WHERE reason = 'duplicate'").fetchall())
    assert states == {rows[f"atm:{b}"]: "done", rows[f"atm:{third}"]: "queued"}      # he goes on to the third card
    merges.undo(kb, done["id"], agent=PERSON)
    assert (quotes(a), quotes(b)) == (one, two) and (marks(a), marks(b)) == ([], [("semantic", "catalyst")])
    assert (status(kb, a), status(kb, b)) == ("needs_review", "draft")
    assert f"atm:{b}" not in {q["record"] for q in duplicates.scan(kb)["queued"] if q["pair"] == f"atm:{a}"}


def test_the_question_stays_with_the_words_another_card_holds(kb):
    """The third card says a part of what the second one does, and only the second waited to be compared. Without the
    second its words stay for the third, and the question about them stays too."""
    a, b, c = (named(kb, "Лебедев Кирилл Николаевич", summary_plain={"ru": words}) for words in (
        "Отвечает за мачту.", "Принимал датчики.\n\nПодписал акт.", "Принимал датчики."))
    with kb.transaction():
        review.insert_item(kb, "atom", b, head(kb, b)[0], "semantic", changeset_id=None, details={}, agent=MODEL,
                           at=records._now())
    first, _ = judged(kb, a, b), judged(kb, a, c)
    merges.undo(kb, first["id"], agent=PERSON)
    assert head(kb, a)[2]["summary_plain"]["ru"] == "Отвечает за мачту.\n\nПринимал датчики."
    assert {record for record, in kb.execute(
        "SELECT i.record_id FROM review_item i JOIN atom_current r ON r.id = i.atom_revision_id "
        "WHERE i.state = 'queued' AND i.reason = 'semantic'")} == {a, b}


@pytest.mark.parametrize("seen", [True, False])
def test_a_link_of_a_person_goes_along_when_it_is_seen(kb, seen):
    a, b = (named(kb, "Лебедев Кирилл Николаевич") for _ in range(2))
    target = named(kb, "Мост", "project")
    edge = link(kb, "see_also", b, target, agent=PERSON)
    atoms = frozenset(r[0] for r in kb.execute("SELECT id FROM atom") if seen or r[0] != target)
    with scope.operation(kb, runs.owner(), selection=scope.Selection(atoms=atoms), service=True):
        if seen:
            judged(kb, a, b)
        else:
            with pytest.raises(merges.MergeError) as e:
                judged(kb, a, b)
            assert e.value.why == "hidden"
    assert (retired_at(kb, edge) is not None) is seen
    assert kb.execute("SELECT src_atom, agent FROM link WHERE rel = 'see_also' AND retired_at IS NULL").fetchall() == [
        (a if seen else b, PERSON)]


def test_a_persons_link_wins_over_a_machine_link(kb):
    a, b, target = put(kb, OWNER), put(kb, OWNER), put(kb, {"kind": "project", "label": {"ru": "Мост"}})
    machine, theirs = link(kb, "used_in", a, target, agent=PUBLISHER), link(kb, "used_in", b, target, agent=PERSON)

    def writers(record):
        return [r[0] for r in kb.execute("SELECT agent FROM link WHERE retired_at IS NULL AND rel = 'used_in' "
                                         "AND src_atom = %s", (record,))]

    done = merges.merge(kb, a, b, agent=PERSON)
    assert writers(a) == [PERSON] and retired_at(kb, machine) is not None and retired_at(kb, theirs) is not None
    assert [x["how"] for x in done["moved"]] == ["moved"]                # the answer keeps its three words
    merges.undo(kb, done["id"], agent=PERSON)
    assert (writers(a), writers(b)) == ([PUBLISHER], [PERSON])
    # the other way round the machine's own double goes, as before
    merges.merge(kb, b, a, agent=PERSON)
    assert writers(b) == [PERSON] and active_links(kb, a) == [("merged_into", a, b)] and status(kb, a) == "superseded"


# --- his run ---

def reads(kb, said) -> tuple[list, runs.RunPrincipal]:
    """A run of his over the marked pairs: what it is shown and the run. said — the name on the cards → his answer."""
    run = verifier(kb, 12, flags=[doubles.FLAG])
    given = verify.queue(kb, principal=run)["items"]
    for pair in given:
        outcome, sure = said[pair["records"][1]["record"]["label"]["ru"]]
        verify.record(kb, principal=run, item=pair["item"], outcome=outcome, confidence=sure, reason=WHY)
    return given, run


def test_two_cards_of_one_person_are_joined_and_come_back(kb):
    """One person on two cards, twice: nothing in common but the name, and one project. «Вернуть» is the last word."""
    bridge = {"about": [f"atm:{named(kb, 'Мост', 'project')}"]}
    cards = [[named(kb, name, summary_plain={"ru": words}, **body)
              for words in ("Главный инженер.", "Подписал акт на 5 опор.")]
             for name, body in (("Лебедев К.Н.", {}), ("Пальчиковский В.В.", bridge))]
    link(kb, "used_in", cards[1][1], named(kb, "Акт", "project"))
    before = [head(kb, card)[2:] for pair in cards for card in pair]
    assert found(kb) == {f"atm:{older}" for older, _ in cards}
    given, run = reads(kb, {"Лебедев К.Н.": ("confirmed", 0.9), "Пальчиковский В.В.": ("confirmed", 0.9)})
    shown = {pair["records"][0]["ref"]: pair for pair in given}
    assert set(shown) == {f"atm:{older}" for older, _ in cards}
    second = shown[f"atm:{cards[1][0]}"]["records"][1]
    assert (second["ref"], second["about"], second["text_by"]) == (f"atm:{cards[1][1]}", ["Мост"], "a program")
    assert second["near"] == [{"link": "used_in", "from": "this record", "text": "Акт"}]
    assert finish(kb, run) == {"joined": 2, "different": 0, "left": 0, "void": 0}
    assert [status(kb, card) for pair in cards for card in pair] == ["draft", "superseded"] * 2
    [group] = done.view(kb)["days"][0]["groups"]
    assert (group["group"], group["n"]) == ("merged", 2)
    call = needs.Call(kb, identity.ensure(kb, PERSON), PERSON)
    assert [done.take_back(call, key=row["key"])["undone"] for row in group["rows"]] == [1, 1]
    assert [head(kb, card)[2:] for pair in cards for card in pair] == before
    assert done.view(kb) == {"days": []} and found(kb) == set()


def test_only_a_sure_answer_about_what_he_read_joins(kb):
    said = {"Абрамов К.Н.": ("refuted", 0.9), "Белов К.Н.": ("doubt", 0.9), "Волков К.Н.": ("confirmed", 0.7),
            "Глебов К.Н.": ("confirmed", 0.9), "Демин К.Н.": ("confirmed", 0.9)}
    cards = {name: [named(kb, name) for _ in range(2)] for name in said}
    assert len(found(kb)) == 5
    _, run = reads(kb, said)
    link(kb, "see_also", *cards["Глебов К.Н."])                          # a bar has come meanwhile
    edit(kb, cards["Демин К.Н."][0], {**OWNER, "label": {"ru": "Демин К.Н."}, "body": {"ru": "Проверил расчёт."}})
    assert finish(kb, run) == {"joined": 0, "different": 1, "left": 3, "void": 1}
    assert {status(kb, card) for pair in cards.values() for card in pair} == {"draft"}
    states = dict(kb.execute("SELECT r.payload->'label'->>'ru', ri.state FROM review_item ri JOIN atom_revision r "
                             "ON r.id = ri.atom_revision_id WHERE ri.reason = 'duplicate'").fetchall())
    assert states == {**dict.fromkeys(said, "done"), "Демин К.Н.": "queued"}         # he reads the new text first
    mark = duplicates.distinct_mark(kb, *cards["Абрамов К.Н."])
    assert (mark["agent"], mark["reason"]) == (duplicates.CATALYST, WHY)


def test_a_person_is_asked_once_before_a_join_adds_to_their_words(kb, monkeypatch):
    """The common text waits as one edit. Taken, it joins the cards, and one step back returns both; refused, it is not
    offered again until the person writes anew."""
    monkeypatch.setattr(duplicates, "ANSWERED", "0 seconds")             # his own answer holds no longer than the texts
    uid = identity.ensure(kb, PERSON)
    about = {"about": [f"atm:{named(kb, 'Мост', 'project')}"]}
    words = {"kind": "person", "label": {"ru": "Лебедев К.Н."}, "summary_plain": {"ru": "Главный инженер."}, **about}
    mine = put(kb, words, agent=PERSON)
    theirs = named(kb, "Лебедев К.Н.", summary_plain={"ru": "Подписал акт."}, confidence=0.6, **about)

    def call():
        return needs.Call(kb, uid, PERSON)

    def asked():
        before = head(kb, mine)
        assert found(kb) == {f"atm:{mine}"}
        assert finish(kb, reads(kb, {"Лебедев К.Н.": ("confirmed", 0.9)})[1])["left"] == 1
        assert (head(kb, mine), status(kb, theirs), found(kb)) == (before, "draft", set())
        [row] = needs._rows(call(), "edit")
        assert [r["ref"] for r in row.refs] == [f"atm:{mine}", f"atm:{theirs}"]
        assert row.who["agent"] == duplicates.CATALYST
        return row.key

    assert needs.answer(call(), asked(), "left")["undo"]
    edit(kb, theirs, {**words, "summary_plain": {"ru": "Подписал два акта."}, "confidence": 0.6})
    assert found(kb) == set() and duplicates.judge_blocker(kb, mine, theirs, "same_name") == "declined"
    edit(kb, mine, {**words, "body": {"ru": "Ведёт мост."}}, agent=PERSON)
    before = head(kb, mine)[2:]
    undo = needs.answer(call(), asked(), "right")["undo"]
    joined = head(kb, mine)[2]
    assert status(kb, theirs) == "superseded" and "confidence" not in joined
    assert joined["summary_plain"] == {"ru": "Главный инженер.\n\nПодписал два акта."}
    assert needs.undo(call(), uuid.UUID(undo)) == {"undone": 1, "skipped": []}
    assert (head(kb, mine)[2:], status(kb, theirs)) == (before, "draft")
    assert needs._rows(call(), "edit") == [] and found(kb) == set()
    assert duplicates.judge_blocker(kb, mine, theirs, "same_name") == "person"


def test_the_marks_of_both_cards_come_back_after_an_accepted_text(kb, store, docs):
    """The common text says that a file of one of the two has changed; one step back asks about each what was asked."""
    note = docs / "Заметки" / "акт.md"
    note.write_text("# Акт\n\nПодписал акт приёмки.\n", encoding="utf-8")
    file = objects.ingest(kb, store, docs, "Заметки/акт.md", agent=PERSON)
    about = {"about": [f"atm:{named(kb, 'Мост', 'project')}"]}
    mine = put(kb, {**OWNER, "summary_plain": {"ru": "Главный инженер."}, **about}, agent=PERSON)
    theirs = put(kb, {**OWNER, "summary_plain": {"ru": "Подписал акт."}, **about, "sources": [
        {"object": file.ref, "object_version": 1, "digest": file.digest, "quote": "Подписал акт приёмки."}]})
    note.write_text("# Акт\n\nАкт отозван.\n", encoding="utf-8")
    objects.ingest(kb, store, docs, "Заметки/акт.md", agent=PERSON)
    with kb.transaction():
        for card in (mine, theirs):
            review.insert_item(kb, "atom", card, head(kb, card)[0], "semantic", changeset_id=None, details={},
                               agent=MODEL, at=records._now())

    def marks():
        return [[r[0] for r in kb.execute("SELECT i.reason FROM review_item i JOIN atom_current c ON "
                                          "c.id = i.atom_revision_id WHERE i.record_id = %s AND i.state = 'queued' "
                                          "ORDER BY i.reason", (card,))] for card in (mine, theirs)]

    before = marks()
    assert before == [["semantic"], ["semantic", "source_changed"]]
    with kb.transaction():
        assert merges.offer(kb, mine, theirs, rule="same_name")
    uid = identity.ensure(kb, PERSON)
    [row] = needs._rows(needs.Call(kb, uid, PERSON), "edit")
    undo = needs.answer(needs.Call(kb, uid, PERSON), row.key, "right")["undo"]
    assert status(kb, theirs) == "superseded" and marks() == [["source_changed"], []]
    assert needs.undo(needs.Call(kb, uid, PERSON), uuid.UUID(undo)) == {"undone": 1, "skipped": []}
    assert marks() == before


def test_only_the_text_is_taken_when_a_bar_has_come(kb):
    uid = identity.ensure(kb, PERSON)
    mine = put(kb, {**OWNER, "summary_plain": {"ru": "Главный инженер."}}, agent=PERSON)
    theirs = put(kb, {**OWNER, "summary_plain": {"ru": "Подписал акт."}})
    before = head(kb, mine)[2:]
    with kb.transaction():
        assert merges.offer(kb, mine, theirs, rule="same_name")
    link(kb, "see_also", mine, theirs)
    [row] = needs._rows(needs.Call(kb, uid, PERSON), "edit")
    undo = needs.answer(needs.Call(kb, uid, PERSON), row.key, "right")["undo"]
    assert status(kb, theirs) == "draft"
    assert head(kb, mine)[2]["summary_plain"] == {"ru": "Главный инженер.\n\nПодписал акт."}
    assert needs.undo(needs.Call(kb, uid, PERSON), uuid.UUID(undo)) == {"undone": 1, "skipped": []}
    [again] = needs._rows(needs.Call(kb, uid, PERSON), "edit")
    assert head(kb, mine)[2:] == before and again.refs == row.refs


def test_the_trouble_of_one_pair_is_its_own(kb, monkeypatch):
    broken, fine = ([named(kb, name) for _ in range(2)] for name in ("Абрамов К.Н.", "Белов К.Н."))
    found(kb)
    _, run = reads(kb, {"Абрамов К.Н.": ("confirmed", 0.9), "Белов К.Н.": ("confirmed", 0.9)})
    merge = merges.merge

    def fails(conn, older, *args, **kwargs):
        if older == broken[0]:
            raise RuntimeError("no such luck")
        return merge(conn, older, *args, **kwargs)

    monkeypatch.setattr(merges, "merge", fails)
    with pytest.raises(RuntimeError):
        finish(kb, run)
    out = verify.seal(kb, run.run_id)                                    # the next pass goes on with the same answers
    assert (out["left"], [status(kb, x) for x in (*broken, *fine)]) == (1, ["draft"] * 3 + ["superseded"])
    assert found(kb) == set()


def test_five_namesakes_in_one_pass(kb):
    """A join ends only the rows of the card that leaves: the others are read in the same run."""
    words = ("Главный инженер.", "Подписал акт.", "Вёл надзор.", "Проверил расчёт.", "Принимал опоры.")
    cards = [named(kb, "Лебедев К.Н.", summary_plain={"ru": text}) for text in words]
    agent = Agent(kb)
    out = go(kb, agent)
    assert [s["role"] for s in agent.seen] == ["verifier", "linker", "reviewer"]
    assert (out["doubles"]["handled"], [status(kb, x) for x in cards]) == (4, ["draft"] + ["superseded"] * 4)
    assert head(kb, cards[0])[2]["summary_plain"] == {"ru": "\n\n".join(words)} and found(kb) == set()


def test_no_pair_no_run(kb):
    """Names alone start no model, and neither does a marked pair while the switch is off."""
    named(kb, "Жуков Пётр Сергеевич")
    named(kb, "Жуков П.С.")
    agent = Agent(kb)
    nothing = {"state": "skipped", "reason": "nothing_to_verify", "runs": [], "handled": 0}
    assert go(kb, agent)["doubles"] == nothing
    for _ in range(2):
        named(kb, "Лебедев К.Н.")
    runs.set_flags(kb, auto_merge=False)
    assert go(kb, agent)["doubles"] == {**nothing, "reason": "merging_off"}
    assert verify.open_count(kb, doubles=True) == 1 and "verifier" not in {s["role"] for s in agent.seen}
