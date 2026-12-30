"""«Поправить оформление» записи (amemo/textform.py, amemo/tags.py, tidy): новая версия с теми же словами — автор,
статус и открытые вопросы прежние. Что смотрит сквозь неё — tests/test_tags_neutral.py; цитаты связей —
tests/test_tags_links.py; части разбивки — tests/test_enrichment.py. Настоящая база (PostgreSQL 18)."""
import pytest

import contract
from amemo import api, crystals, records, review, tags
from amemo.catalyst import credits
from amemo.ids import uuid7
from amemo.records import Item
from amemo.service import access
from test_service_write import BOT, PERSON, V1, problem

pytest_plugins = ["test_service_write"]                         # фикстуры kb, start

PATH = "/records/{ref}/tidy"
UNTIDY = "Нужно:\n- доски\n- масло\n\n\n\nНочью  -5 °C."
TIDY = "Нужно:\n\n- доски\n- масло\n\nНочью −5 °C."


def put(kb, text=UNTIDY, record_id=None, agent=BOT, **extra) -> records.Revision:
    payload = {"kind": "note", "label": {"ru": "Настил"}, "summary_plain": {"ru": "Уход  за настилом."},
               "body": {"ru": text}, "tags": ["мост"]}
    return records.commit(kb, [Item("atom", payload, record_id, **extra)], agent=agent).revisions[0]


def head(kb, rev) -> tuple[int, dict]:
    return kb.execute("SELECT n, payload FROM atom_current WHERE atom_id = %s", (rev.record_id,)).fetchone()


def press(client, rev, **body):
    return client.post(f"{V1}/records/atm:{rev.record_id}/tidy", json=body)


def test_the_press_changes_the_layout_and_nothing_else(start, kb):
    rev = put(kb, status="needs_review")
    with kb.transaction():
        review.insert_item(kb, "atom", rev.record_id, rev.revision_id, "semantic", changeset_id=None, details={},
                           agent=BOT, at=records._now())
    was = head(kb, rev)[1]
    client = start(person=True)
    got = contract.check(press(client, rev, n=1), PATH, "post")
    assert got == {"ref": f"atm:{rev.record_id}", "revision": 2, "changed": True}
    assert head(kb, rev) == (2, {**was, "body": {"ru": TIDY}})
    assert kb.execute("SELECT c.agent, c.check_report FROM atom_current r JOIN changeset c ON c.id = r.changeset_id "
                      "WHERE r.atom_id = %s", (rev.record_id,)).fetchone() == (PERSON, {"format": "amem.form/1"})
    ref = f"atm:{rev.record_id}"
    assert credits.current(kb, [ref])[ref]["writer"] == BOT
    assert kb.execute("SELECT status FROM atom WHERE id = %s", (rev.record_id,)).fetchone()[0] == "needs_review"
    assert kb.execute("SELECT i.reason, r.n FROM review_item i JOIN atom_revision r ON r.id = i.atom_revision_id "
                      "WHERE i.record_id = %s AND i.state = 'queued'", (rev.record_id,)).fetchall() == [("semantic", 2)]
    # второе нажатие ничего не пишет, и повтор первого тоже
    for n in (2, 1):
        assert contract.check(press(client, rev, n=n), PATH, "post") == {**got, "changed": False}
    assert head(kb, rev)[0] == 2


def test_nothing_is_written_over_another_version(start, kb):
    client = start(person=True)
    edited, waiting, shared = put(kb), put(kb), put(kb)
    put(kb, UNTIDY + "\n\nИ навес.", edited.record_id, agent=PERSON)
    put(kb, UNTIDY + "\n\nИ навес.", waiting.record_id, review_state="pending")
    work = crystals.create(kb, "Команда", agent=PERSON)["id"]
    crystals.move(kb, work, [f"atm:{shared.record_id}"], agent=PERSON)
    kb.execute("INSERT INTO remote (id, name, url, token, token_id, crystal, crystal_name, role, member, state) "
               "VALUES (%s, 'team', 'http://127.0.0.1:1', 'amt_x', %s, %s, 'Команда', 'member', %s, 'connected')",
               (uuid7(), uuid7(), work, uuid7()))
    before = kb.execute("SELECT count(*) FROM atom_revision").fetchone()[0]
    for rev, code in ((edited, "version_moved"), (waiting, "version_waits"), (shared, "team_remote")):
        problem(press(client, rev, n=1), 409, code, PATH, "post")
    problem(press(client, edited), 400, "bad_request", PATH, "post")
    assert kb.execute("SELECT count(*) FROM atom_revision").fetchone()[0] == before


def test_only_the_person_of_the_app(start, kb):
    rev = put(kb)
    problem(press(start(), rev, n=1), 403, "person_required", PATH, "post")
    with pytest.raises(api.Forbidden):
        api.record_tidy(kb, f"atm:{rev.record_id}", 1, agent=BOT)
    with pytest.raises(PermissionError):
        tags.tidy(kb, rev.record_id, 1, agent=BOT)
    rule = access.HTTP[("POST", f"{V1}{PATH}")]
    assert access.decide(rule, None, model=False, what="tidying a text").code == "off_in_team"
    assert head(kb, rev)[0] == 1
