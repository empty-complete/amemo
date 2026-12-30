"""«Убрать» and «Вернуть» (amemo/away.py, POST /records/away and /records/back): nothing is deleted, the record leaves
lists, numbers and search and comes back whole. Its machine links — tests/test_link_review.py, a card with its file —
tests/test_documents_cards.py. Everything but the first test runs on PostgreSQL 18."""
from datetime import datetime, timezone

import pytest

import contract
from amemo import api, away, crystals, db, find, folders, merges, objects, records, review, review_batch
from amemo.ids import uuid7
from amemo.maintenance import runs
from amemo.records import Item
from amemo.service import access
from merge_support import active_links, status
from test_review_batch import recommend
from test_service_write import BOT, MD, PERSON, QUOTE, V1, fact, problem, ref_of, written
from test_team_kinds import decision, deviation, ref as made_ref, supersedes, write as submit
from versions_support import cloud_crystal, head, snapshot, twin, write

pytest_plugins = ["test_service_write"]                         # фикстуры kb, start

AWAY, BACK = "/records/away", "/records/back"
LIVE = ["draft", "needs_review", "auto_verified", "verified"]


@pytest.mark.parametrize("facts, away_why, back_why", [
    ({"status": "draft"}, None, "already"), ({"status": "rejected"}, "already", None),
    ({"status": "superseded"}, "already", None), ({"status": "superseded", "joined": True}, "joined", None),
    ({"status": "deprecated", "forgotten": True}, "already", "missing"),
    ({"status": "verified", "cloud": True}, "cloud", "cloud"),
    ({"status": "superseded", "joined": True, "cloud": True}, "cloud", "cloud")])
def test_why_a_record_stays_as_it_is(facts, away_why, back_why):
    now = away.Facts(**{"since": datetime.now(timezone.utc), "kind": "note", "cloud": False, "joined": False,
                        "forgotten": False, **facts})
    assert (away._left(now, back=False), away._left(now, back=True)) == (away_why, back_why)


def note(text: str, **extra) -> dict:
    return {"kind": "note", "label": {"ru": text}, "summary_plain": {"ru": text}, "basis": "author",
            "tags": ["вода"], **extra}


def asked(kb, record) -> list[tuple]:
    """The open questions about a record: why, about which revision, who asked, after which verdict."""
    return kb.execute("SELECT i.reason, r.n, i.created_by, i.details->>'undo_of' FROM review_item i "
                      "JOIN atom_revision r ON r.id = i.atom_revision_id WHERE i.record_id = %s "
                      "AND i.state = 'queued' ORDER BY 1, 2", (record,)).fetchall()


def ask(kb, record, revision, why, **details) -> None:
    with kb.transaction():
        records._ensure_agent(kb, BOT)
        review.insert_item(kb, "atom", record, revision, why, changeset_id=None, details=details, agent=BOT,
                           at=records._now())


def press(client, path, refs):
    body = {"refs": refs}
    contract.check_request(body, path, "post")
    return contract.check(client.post(f"{V1}{path}", json=body), path, "post")


def test_a_record_leaves_lists_numbers_and_search_and_comes_back_whole(start, kb):
    main, lab = crystals.main_id(kb), cloud_crystal(kb, agent=PERSON)
    mine, paired = (write(kb, note(text), agent=PERSON, status="verified") for text in ("Насос дренажный", "Клапан"))
    cloud = twin(kb, paired, lab)
    refs = [f"atm:{mine}", f"atm:{paired}"]
    for one in refs:
        folders.move(kb, one, "Проекты/Вода", agent=PERSON)
    records.commit(kb, [], [{"rel": "depends_on", "src": refs[0], "dst": refs[1]}], agent=PERSON)
    api.review_enqueue(kb, agent=PERSON, ref=refs[0], reason="audit")
    edit = records.commit(kb, [Item("atom", note("Насос дренажный, 5 кВт"), mine, review_state="pending")],
                          agent=BOT).revisions[0]
    ask(kb, mine, edit.revision_id, "edit")
    questions = asked(kb, mine)
    assert questions == [("audit", 1, PERSON, None), ("edit", 2, BOT, None)]

    def numbers():
        tree = folders.tree(kb, crystal=main)
        tags = {t["tag"]: t["count"] for t in api.tag_counts(kb, crystal=str(main))}
        return ({f["path"]: f["count"] for f in tree["folders"]}["Проекты"], tree["total"],
                crystals.get(kb, main)["atoms"], api.base(kb, crystal=str(main))["counts"]["atoms"],
                tags.get("вода", 0), next(t["records"] for t in api.templates(kb) if t["code"] == "note"))

    def found():
        groups = (api.search(kb, "насос дренажный", agent=PERSON)["items"], api.suggest(kb, q="Насос"),
                  find.find(kb, "Насос", groups="records")["records"]["items"])
        return [refs[0] in {x["ref"] for x in rows} for rows in groups]

    def everywhere():
        return {x["ref"] for x in api.record_list(kb, status=LIVE)["items"]}

    before, whole = numbers(), [snapshot(kb, x) for x in (mine, paired, cloud)]
    links = active_links(kb, mine)
    assert before == (2, 2, 2, 2, 2, 2) and found() == [True] * 3 and everywhere() == set(refs)
    client = start(person=True)
    assert press(client, AWAY, [*refs, refs[0]]) == {"done": refs, "skipped": []}       # twice named, once done
    assert numbers() == (0, 0, 0, 0, 0, 0) and found() == [False] * 3 and asked(kb, mine) == []
    # «все кристаллы»: the cloud version stands for the record meanwhile, and nobody touches it
    assert everywhere() == {f"atm:{cloud}"} and snapshot(kb, cloud) == whole[2]
    assert kb.execute("SELECT count(*) FROM sync_outbox").fetchone()[0] == 0
    view = contract.check(client.get(f"{V1}/records/{refs[0]}"), "/records/{ref}")
    since = kb.execute("SELECT status_changed_at FROM atom WHERE id = %s", (mine,)).fetchone()[0]
    assert view["status"] == "deprecated" and datetime.fromisoformat(view["away_at"]) == since

    assert press(client, BACK, refs) == {"done": refs, "skipped": []}
    for _ in range(2):                                          # and the second press changes nothing
        assert numbers() == before and found() == [True] * 3 and everywhere() == set(refs)
        assert [snapshot(kb, x) for x in (mine, paired, cloud)] == whole
        assert asked(kb, mine) == questions and active_links(kb, mine) == links
        assert press(client, BACK, refs)["skipped"] == [{"ref": x, "why": "already"} for x in refs]
    assert "away_at" not in contract.check(client.get(f"{V1}/records/{refs[0]}"), "/records/{ref}")
    events = contract.check(client.get(f"{V1}/changes"), "/changes")["events"]
    assert [e["status"] for e in events if e["type"] == "status" and e["ref"] == refs[0]] == [
        "verified", "deprecated", "verified"]


def test_the_status_before_returns_while_it_is_still_true(kb, store, docs):
    original = made_ref(submit(kb, store, docs, decision()))
    made = made_ref(submit(kb, store, docs, deviation(original), links=supersedes(original)))
    x, link_id = kb.execute("SELECT src_atom, id FROM link WHERE rel = 'supersedes' AND retired_at IS NULL").fetchone()
    assert made == f"atm:{x}" and status(kb, x) == "verified"

    def round_trip(one):
        assert away.put_away(kb, [one], agent=PERSON)["done"] == [one]
        assert away.bring_back(kb, [one], agent=PERSON)["done"] == [one]

    round_trip(made)
    assert status(kb, x) == "verified" and asked(kb, x) == []
    # its kind requires the link, and the link is gone: no longer checked, and an item says so
    records.retire_link(kb, link_id, agent=PERSON, reason="not it")
    round_trip(made)
    assert status(kb, x) == "needs_review" and asked(kb, x) == [("audit", 1, PERSON, None)]
    # replaced without a merge: out of use already, and it comes back as any other
    assert away.put_away(kb, [original], agent=PERSON) == {"done": [], "skipped": [{"ref": original, "why": "already"}]}
    assert away.bring_back(kb, [original], agent=PERSON)["done"] == [original]
    assert status(kb, original[4:]) == "verified"

    # refuted in a review: the question comes back with the record
    a, b = (write(kb, note(text), agent=PERSON, status="verified") for text in ("Марка стали", "Марка бетона"))
    verdicts = {}
    for one in (a, b):
        item = api.review_enqueue(kb, agent=PERSON, ref=f"atm:{one}", reason="audit")["item_id"]
        verdicts[one] = str(api.review_resolve(kb, item, agent=PERSON, outcome="refuted")["verification_id"])
        assert status(kb, one) == "rejected" and api.record(kb, f"atm:{one}")["away_at"]
    write(kb, note("Марка бетона В25"), record_id=b, agent=PERSON)      # nobody has checked these words
    # a log that knows no status before: the record was written as retired
    c = write(kb, note("Старая запись"), agent=PERSON, status="deprecated")
    assert away.bring_back(kb, [f"atm:{one}" for one in (a, b, c)], agent=PERSON)["skipped"] == []
    assert [status(kb, one) for one in (a, b, c)] == ["verified", "needs_review", "needs_review"]
    assert asked(kb, a) == [("audit", 1, PERSON, verdicts[a])] and asked(kb, b) == [("audit", 2, PERSON, verdicts[b])]
    assert asked(kb, c) == [("audit", 1, PERSON, None)]


def test_each_record_stands_on_its_own(kb, dsn, monkeypatch):
    monkeypatch.setattr(away, "PORTION", 2)
    monkeypatch.setattr(away, "WAIT", 0.3)
    free, held, theirs, keep, double, last = (
        write(kb, note(text, **({"key": "pump"} if text == "Насос" else {})), agent=PERSON, status="verified")
        for text in ("Насос", "Клапан", "Общая", "Труба", "Труба", "Муфта"))
    merges.merge(kb, keep, double, agent=PERSON)
    work = crystals.create(kb, "Команда", agent=PERSON)["id"]
    crystals.move(kb, work, [f"atm:{theirs}"], agent=PERSON)
    kb.execute("INSERT INTO remote (id, name, url, token, token_id, crystal, crystal_name, role, member, state) "
               "VALUES (%s, 'team', 'http://127.0.0.1:1', 'amt_x', %s, %s, 'Команда', 'member', %s, 'connected')",
               (uuid7(), uuid7(), work, uuid7()))
    nobody = f"atm:{uuid7()}"
    refs = [f"atm:{i}" for i in (free, held, theirs, keep, double, last)]
    with db.connect(dsn) as holder, holder.transaction():
        holder.execute("SELECT 1 FROM atom WHERE id = %s FOR UPDATE", (held,))
        got = away.put_away(kb, ["atm:pump", "мусор", nobody, *refs], agent=PERSON)
    assert got == {"done": [refs[0], refs[3], refs[5]], "skipped": [
        {"ref": "мусор", "why": "missing"}, {"ref": nobody, "why": "missing"}, {"ref": refs[1], "why": "busy"},
        {"ref": refs[2], "why": "cloud"}, {"ref": refs[4], "why": "joined"}]}
    assert [status(kb, i) for i in (held, theirs)] == ["verified", "verified"]
    assert records.resolve(kb, refs[4], follow_merge=True)[1] == keep          # the redirect still leads there
    # joined: separated by the undo of the merge, and only while that is possible
    assert away.bring_back(kb, [refs[4]], agent=PERSON)["skipped"] == [{"ref": refs[4], "why": "joined"}]
    assert away.bring_back(kb, [refs[3], refs[2]], agent=PERSON) == {
        "done": [refs[3]], "skipped": [{"ref": refs[2], "why": "cloud"}]}
    assert away.bring_back(kb, [refs[4]], agent=PERSON) == {"done": [refs[4]], "skipped": []}
    assert [status(kb, i) for i in (keep, double)] == ["verified", "verified"]
    assert records.merged_into(kb, double) is None


def test_a_file_that_changed_meanwhile_is_compared(start, kb, store, docs):
    made = written(kb, store, docs, fact(), agent=PERSON)
    one, record = ref_of(made), made.records[0]["record_id"]
    before, text, client = status(kb, record), (docs / MD).read_text(encoding="utf-8"), start(person=True)

    def back_after(new: str) -> list[tuple]:
        """The file gets a new text while the record is away; what is asked when the record is back, and of whom."""
        assert press(client, AWAY, [one])["done"] == [one]
        (docs / MD).write_text(new, encoding="utf-8")
        objects.ingest(kb, store, docs, MD, agent=PERSON)
        assert asked(kb, record) == []
        assert press(client, BACK, [one])["done"] == [one] and status(kb, record) == before
        return kb.execute(f"SELECT ri.reason, {review.lane_sql()} FROM review_item ri WHERE ri.record_id = %s "
                          "AND ri.state = 'queued'", (record,)).fetchall()

    assert QUOTE in text and back_after(text + "\nДобавлено: шайба М10.\n") == []     # the quote still stands
    assert back_after(text.replace("М10", "М12")) == [("source_changed", "catalyst")]


def test_a_question_about_two_records_waits_for_both(kb):
    older, newer = (write(kb, note("Муфта"), agent=PERSON, status="verified") for _ in range(2))
    ask(kb, newer, head(kb, newer)[0], "duplicate", pair=f"atm:{older}", rule="same_name")
    waits = asked(kb, newer)
    assert away.put_away(kb, [f"atm:{older}"], agent=PERSON)["skipped"] == [] and asked(kb, newer) == []
    away.put_away(kb, [f"atm:{newer}"], agent=PERSON)
    away.bring_back(kb, [f"atm:{older}"], agent=PERSON)
    assert asked(kb, newer) == []
    away.bring_back(kb, [f"atm:{newer}"], agent=PERSON)
    assert asked(kb, newer) == waits == [("duplicate", 1, BOT, None)]


def test_a_question_about_a_record_somebody_holds_makes_one_record_busy(kb, dsn, monkeypatch):
    monkeypatch.setattr(away, "WAIT", 0.3)
    older, newer, free = (write(kb, note(text), agent=PERSON, status="verified")
                          for text in ("Муфта", "Муфта", "Труба"))
    ask(kb, newer, head(kb, newer)[0], "duplicate", pair=f"atm:{older}", rule="same_name")
    waits, refs = asked(kb, newer), [f"atm:{older}", f"atm:{free}"]
    assert away.put_away(kb, refs, agent=PERSON)["skipped"] == []
    with db.connect(dsn) as holder, holder.transaction():
        holder.execute("SELECT 1 FROM atom WHERE id = %s FOR UPDATE", (newer,))
        got = away.bring_back(kb, refs, agent=PERSON)
    assert got == {"done": [refs[1]], "skipped": [{"ref": refs[0], "why": "busy"}]}
    assert status(kb, older) == "deprecated" and asked(kb, newer) == []         # nothing of it is half done
    assert away.bring_back(kb, refs[:1], agent=PERSON)["done"] == refs[:1] and asked(kb, newer) == waits


def test_the_advice_of_catalyst_stays_with_the_question(kb):
    older, newer = (write(kb, note("Муфта"), agent=PERSON, status="verified") for _ in range(2))
    text, refs = head(kb, newer)[0], [f"atm:{older}", f"atm:{newer}"]
    ask(kb, newer, text, "audit")
    ask(kb, newer, text, "duplicate", pair=refs[0], rule="same_name")
    run = runs.start(kb, role="verifier", client="claude-code", requested="claude-opus-5-5", interval_end=None)

    def items() -> dict:
        return dict(kb.execute("SELECT reason, id FROM review_item WHERE record_id = %s AND state = 'queued'",
                               (newer,)).fetchall())

    def advice() -> dict:
        told = review_batch.recommendations(kb, items().values())
        return {why: told.get(str(i)) for why, i in items().items()}

    for item in items().values():
        recommend(kb, run, item, {"revision_id": text})
    before = advice()
    assert set(before) == {"audit", "duplicate"} and all(before.values())
    assert away.put_away(kb, refs, agent=PERSON)["skipped"] == [] and advice() == {}
    assert away.bring_back(kb, refs, agent=PERSON)["skipped"] == [] and advice() == before
    # other words: nobody gave advice about them
    away.put_away(kb, refs, agent=PERSON)
    write(kb, note("Муфта чугунная"), record_id=newer, agent=PERSON)
    assert away.bring_back(kb, refs, agent=PERSON)["skipped"] == [] and advice() == {"audit": None, "duplicate": None}


def test_only_the_person_of_the_app(start, kb):
    record = f"atm:{write(kb, note('Насос'), agent=PERSON, status='verified')}"
    person, model = start(person=True), start()
    for path in (AWAY, BACK):
        problem(model.post(f"{V1}{path}", json={"refs": [record]}), 403, "person_required", path, "post")
        problem(person.post(f"{V1}{path}", json={"refs": [record]}, headers={"X-Amemo-Agent": BOT}), 403,
                "person_required", path, "post")
        for bad in ([], [1], None):
            problem(person.post(f"{V1}{path}", json={"refs": bad}), 400, "bad_request", path, "post")
        rule = access.HTTP[("POST", f"{V1}{path}")]
        assert access.decide(rule, None, model=False, what="putting records away").code == "off_in_team"
    with pytest.raises(api.Forbidden):
        api.records_away(kb, [record], agent=BOT)
    assert status(kb, record[4:]) == "verified"
