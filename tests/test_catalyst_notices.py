"""What Catalyst says by himself: the offers to spend less (fixed rules, one at a time) and the message about the new
defaults with its «Вернуть»."""
import time
import uuid
from dataclasses import replace

import pytest
from psycopg.types.json import Jsonb

import contract
from amemo import api, db
from amemo.agents import accounts
from amemo.catalyst import notices, offers, spending
from amemo.catalyst.offers import Facts
from amemo.ids import uuid7
from amemo.maintenance import runs
from test_catalyst_usage import MINE, add, insert, read
from test_review_batch import item, kb, run  # noqa: F401 — kb and run are fixtures

URL = "/catalyst/notices"
SAME = {"Sec-Fetch-Site": "same-origin"}
OPUS, SONNET = "claude-code:claude-opus-5-5", "claude-code:claude-sonnet-5-5"
STATE = {"links_weekly": False, "verify_budget": 100, "linker": OPUS, "cards_model": None, "run_when": "day"}
FEW = Facts(tokens={"links": 10, "answer": 90}, links=(2, 20))           # links that are rarely kept


def found(facts, **st):
    return [(o.kind, o.old, o.new) for o in offers.offers(STATE | st, facts)]


# ---------- the rules, without a database ----------

def test_a_rule_speaks_only_of_work_that_costs_and_was_looked_at():
    links = [("links", {"links_weekly": False}, {"links_weekly": True})]
    dear, cheap = {"links": 9, "links_review": 1, "answer": 90}, {"links": 9, "answer": 91}
    assert found(Facts(tokens=dear, links=(2, 20))) == links
    assert offers.offers(STATE, Facts(tokens=dear, links=(2, 20)))[0].data == {"percent": 10, "kept": 2, "of": 20}
    for facts in (Facts(tokens=cheap, links=(2, 20)), Facts(tokens=dear, links=(3, 20)),
                  Facts(tokens=dear, links=(0, 19))):
        assert found(facts) == []
    checks = {"records_check": 10, "answer": 90}
    assert found(Facts(tokens=checks, checks=(19, 20))) == [("clean", {"verify_budget": 100}, {"verify_budget": 30})]
    assert found(Facts(tokens=checks, checks=(18, 20))) == []
    assert found(Facts(tokens=checks, checks=(19, 20)), verify_budget=30) == []


def test_a_cheaper_model_is_one_of_the_same_program_only():
    cards = Facts(tokens={"card": 10, "answer": 90})
    assert found(cards) == [("cards", {"cards_model": None}, {"cards_model": SONNET})]
    for linker in (None, SONNET, "codex:gpt-6.2-sol"):
        assert found(cards, linker=linker) == []
    assert found(cards, cards_model=SONNET) == []


def test_three_whole_weeks_make_the_work_rarer_or_give_it_back():
    agreed = ({"old_value": {"when": "day"}, "new_value": {"when": "week"}},
              {"old_value": {"links_weekly": False}, "new_value": {"links_weekly": True}})
    assert found(Facts(weeks=(100, 100, 100))) == [("limit", {"when": "day"}, {"when": "week"})]
    assert found(Facts(weeks=(100, 100, 100)), run_when="week") == []
    assert found(Facts(weeks=(100, 99, 100))) == found(Facts(weeks=(100, 100))) == []
    assert found(Facts(weeks=(50, 0, 10), agreed=agreed)) == [
        ("plenty", {"when": "week", "links_weekly": True}, {"when": "day", "links_weekly": False})]
    assert found(Facts(weeks=(51, 0, 10), agreed=agreed)) == found(Facts(weeks=(50, 0, 10))) == []


# ---------- one at a time ----------

@pytest.fixture
def told(kb, monkeypatch):  # noqa: F811
    """A week of statistics in which two rules hold: the links are rarely kept, and the limit runs out."""
    add(kb, 8 * 24)
    monkeypatch.setattr(offers, "_facts", lambda *_: replace(FEW, weeks=(100, 100, 100)))
    return kb


def later(conn, days):
    conn.execute("UPDATE catalyst_notice SET created_at = created_at - %(d)s * interval '1 day', "
                 "answered_at = answered_at - %(d)s * interval '1 day', "
                 "quiet_until = quiet_until - %(d)s * interval '1 day'", {"d": days})


def said(conn):
    """What stands open after one more look for offers."""
    offers.look(conn)
    return notices.listing(conn)["open"]


def test_one_offer_is_open_and_the_next_comes_after_a_week(told):
    first = said(told)
    assert first["kind"] == "links" and first["data"] == {"percent": 10, "kept": 2, "of": 20}
    assert said(told) == first
    notices.answer(told, first["id"], "no")
    assert said(told) is None
    later(told, 8)
    second = said(told)
    assert second["kind"] == "limit"                                     # the refused one is silent for a month
    notices.answer(told, second["id"], "later")
    later(told, 8)
    again = said(told)
    assert again["kind"] == "limit" and again["id"] != second["id"]
    notices.answer(told, again["id"], "yes")
    assert runs.state(told)["run_when"] == "week"
    assert [n["id"] for n in notices.listing(told)["agreed"]] == [again["id"]]
    later(told, 31)
    third = said(told)
    assert third["kind"] == "links"
    notices.answer(told, third["id"], "no")                              # the second time: for good
    later(told, 400)
    assert said(told) is None


def test_no_offers_without_a_week_of_statistics_or_when_the_person_wants_none(kb, told):  # noqa: F811
    runs.set_flags(kb, offers=False)
    assert said(kb) is None
    runs.set_flags(kb, offers=True)
    kb.execute("DELETE FROM model_run")
    add(kb, 24)
    assert said(kb) is None and kb.execute("SELECT count(*) FROM catalyst_notice").fetchone() == (0,)


def test_an_answer_never_overrides_what_the_person_set_by_hand(told):
    first = said(told)
    notices.answer(told, first["id"], "later")
    later(told, 8)
    told.execute("UPDATE maintenance_state SET links_weekly = true")
    limit = said(told)
    assert limit["kind"] == "limit" and limit["from"] == {"when": "day"}
    runs.set_when(told, "button")
    assert notices.listing(told)["open"] is None                         # no longer true
    notices.answer(told, limit["id"], "yes")
    assert runs.state(told)["run_when"] == "button" and notices.listing(told)["agreed"] == []


def test_undo_brings_the_old_value_back_and_keeps_the_rule_silent(told):
    first = said(told)
    notices.answer(told, first["id"], "yes")
    assert runs.state(told)["links_weekly"]
    later(told, 400)
    spending.sweep(told)                                                 # an agreement does not grow too old to undo
    notices.answer(told, first["id"], "undo")
    assert not runs.state(told)["links_weekly"] and notices.listing(told) == {"open": None, "agreed": []}
    later(told, 8)
    assert said(told)["kind"] == "limit"


def test_an_answer_taken_back_opens_the_question_with_the_settings_it_had(told):
    first = said(told)
    for word in ("no", "yes"):
        notices.answer(told, first["id"], word)
        notices.answer(told, first["id"], "back")
        assert not runs.state(told)["links_weekly"]
        assert notices.listing(told) == {"open": {**first, "seen": True}, "agreed": []}
    notices.answer(told, first["id"], "later")
    later(told, 8)
    assert said(told)["id"] != first["id"]
    with pytest.raises(api.Conflict):                                    # it is asked anew already
        notices.answer(told, first["id"], "back")


def test_the_facts_are_read_from_the_journal_and_the_queue(kb, store, docs, run, monkeypatch):  # noqa: F811
    monkeypatch.setattr(spending, "account", lambda *_: MINE)
    runs.set_executor(kb, "linker", OPUS)
    compared, record = item(kb, store, docs, 1)
    insert(kb, "catalyst_verdict", {
        "id": uuid7(), "run_id": run, "review_item_id": compared, "revision_id": record["revision_id"],
        "kind": "verdict", "outcome": "confirmed", "reason": "the source says so", "state": "applied",
        "decided_at": spending.now()})
    add(kb, 1)
    for week, percent in ((2, 100), (1, 90), (0, 40)):
        read(kb, 2 + 168 * week, percent, left=-1 - 168 * week)
    assert offers._facts(kb, runs.state(kb), spending.now()) == Facts(
        tokens={"links": 460}, checks=(1, 1), weeks=(100, 90, 40))
    accounts.add(kb, "claude", "Mine", "fixture-key")             # that limit is not the one he spends now
    assert offers._facts(kb, runs.state(kb), spending.now()).weeks == ()


def test_cards_are_filled_by_the_agreed_model_of_the_same_connection(kb, monkeypatch):  # noqa: F811
    from amemo import cards_fill
    from amemo.agents import chat

    asked = []
    keeper = {"slot": "linker", "connected": True, "available": True, "client": "claude-code",
              "model": "claude-opus-5-5"}
    monkeypatch.setattr(chat, "_agents", lambda *_: [keeper])
    monkeypatch.setattr(chat, "completion", lambda client, model, prompt, env: asked.append(f"{client}:{model}"))
    for client, agreed in (("claude-code", None), ("claude-code", SONNET), ("claude-api", SONNET)):
        keeper["client"] = client
        kb.execute("UPDATE maintenance_state SET cards_model = %s", (agreed,))
        cards_fill.model(kb)("prompt")
    assert asked == [OPUS, SONNET, "claude-api:claude-opus-5-5"]         # never from a sign-in to an own key


# ---------- the message about the new defaults ----------

OLD = {"when": "now", "week_share": None, "catalyst_verifies": False, "auto_merge": False, "verify_budget": 100}
NEW = {"when": "day", "week_share": 10, "catalyst_verifies": True, "auto_merge": True, "verify_budget": 200}


def standing(conn):
    st = runs.state(conn)
    return {name: st[notices.SETTINGS[name]] for name in OLD}


def updated(pg, migrations_before, **before):
    """A base of the release before 0092 with these settings, updated."""
    with migrations_before("0092_background.sql"):
        db.prepare(pg)
        for name, value in before.items():
            pg.execute(f"UPDATE maintenance_state SET {name} = %s", (value,))
    db.prepare(pg)
    return runs.state(pg)


def after_a_pass(conn):
    """What stands open once Catalyst went through under the new rules."""
    conn.execute("UPDATE maintenance_state SET last_success = now() + interval '1 second'")
    return notices.listing(conn)["open"]


def test_the_new_defaults_are_told_once_after_the_first_pass_and_can_be_taken_back(pg, migrations_before):
    st = updated(pg, migrations_before, enabled=True, linker=OPUS)
    assert standing(pg) == NEW and not st["off_by_hand"]
    assert notices.listing(pg)["open"] is None
    message = after_a_pass(pg)
    assert (message["kind"], message["from"], message["to"]) == ("defaults", OLD, NEW)      # one message, all five
    # the update left the clock of the ids alone: the next record is not from the future
    assert max(uuid.UUID(message["id"]).int, uuid7().int) >> 80 <= time.time() * 1000 + 60_000
    with pytest.raises(api.BadRequest):
        notices.answer(pg, message["id"], "no")
    with runs.lease(pg, holder="pass"):
        notices.answer(pg, message["id"], "undo")
        assert runs.stop_asked(pg)
    assert standing(pg) == OLD and notices.listing(pg) == {"open": None, "agreed": []}


def test_the_message_is_about_what_the_update_changed_and_the_undo_leaves_what_the_person_set(pg, migrations_before):
    updated(pg, migrations_before, enabled=True, linker=OPUS, catalyst_verifies=True, verify_budget=50)
    assert standing(pg) == {**NEW, "verify_budget": 50}                  # a number of the person stays
    message = after_a_pass(pg)
    assert message["from"] == {"when": "now", "week_share": None, "auto_merge": False}
    runs.set_when(pg, "week")                                            # after the update, by hand
    notices.answer(pg, message["id"], "undo")
    assert standing(pg) == {"when": "week", "week_share": None, "catalyst_verifies": True, "auto_merge": False,
                            "verify_budget": 50}


def test_a_message_that_is_only_read_leaves_what_the_person_set(kb):  # noqa: F811
    old, new = {"when": "now", "week_share": None}, {"when": "day", "week_share": 10}
    message = uuid7()
    insert(kb, "catalyst_notice", {"id": message, "kind": "defaults", "key": "defaults", "setting": "maintenance",
                                   "old_value": Jsonb(old), "new_value": Jsonb(new)})

    def after(word):
        notices.answer(kb, message, word)
        st = runs.state(kb)
        return {"when": st["run_when"], "week_share": st["week_share"]}

    runs.set_when(kb, "now")                                             # by hand, the values of the old release
    runs.set_week_share(kb, None)
    assert after("yes") == old                                           # «Хорошо»: it is read
    assert after("undo") == old and after("yes") == new                  # only after an undo it sets them
    assert after("back") == new and after("undo") == old and after("back") == new
    assert notices.listing(kb)["open"] is None                           # before a pass there is nothing to tell


def test_who_had_the_work_off_keeps_it_off_and_hears_only_after_a_pass_of_their_own(pg, migrations_before):
    assert updated(pg, migrations_before, linker=OPUS)["off_by_hand"]
    assert not runs.set_executor(pg, "linker", SONNET)["enabled"]
    assert notices.listing(pg)["open"] is None
    three = ("catalyst_verifies", "auto_merge", "verify_budget")         # when he works was not on, so not changed
    assert after_a_pass(pg)["from"] == {name: OLD[name] for name in three}


def test_a_new_base_has_the_new_defaults_and_nothing_to_tell(kb):  # noqa: F811
    assert standing(kb) == NEW and after_a_pass(kb) is None


# ---------- HTTP ----------

def test_only_the_person_of_this_computer_reads_and_answers(serve, pg, monkeypatch):
    client = serve()
    denied = client.get(f"/api/v1{URL}", headers=SAME)
    assert denied.status_code == 403 and contract.check(denied, URL, "get")["code"] == "person_required"
    client.get("/api/v1/session", headers=SAME)
    add(pg, 8 * 24)
    monkeypatch.setattr(offers, "_facts", lambda *_: FEW)
    offers.look(pg)

    def answer(notice, word):
        response = client.post(f"/api/v1{URL}/{notice}", json={"answer": word}, headers=SAME)
        return response.status_code, contract.check(response, URL + "/{id}", "post")

    offer = contract.check(client.get(f"/api/v1{URL}", headers=SAME), URL, "get")["open"]
    assert offer["kind"] == "links" and offer["seen"] is False
    assert answer(offer["id"], "seen")[1]["open"]["seen"] is True
    assert answer(offer["id"], "maybe")[0] == 400 and answer(uuid7(), "yes")[0] == 404
    status, told = answer(offer["id"], "yes")
    assert status == 200 and told["open"] is None and told["agreed"][0]["to"] == {"links_weekly": True}
