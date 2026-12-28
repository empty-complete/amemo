"""Answers to a proposed version that lose nothing (S9 of the page of a record): «Принять» is offered and taken only
while nobody wrote in the crystal after the proposal began, else the two texts are merged; not accepting keeps the text,
says so and is taken back, twice in a row too; an accept is taken back by the changeset it names."""
import uuid

import pytest

from amemo import api, cards
from amemo.versions import actions, view
from amemo.versions.errors import VersionError
from test_cards_exchange import push as push_cards
from test_service_write import V1
from test_sync_server import record
from test_team_service import ORIGIN, auth
from test_versions_accept import (BORIS, LINES, _old_server, _proposal_seen_by_b, item_state, lines_version, main_body,
                                  main_edit)
from test_versions_review_259_server import answer, preview, versions
from test_versions_server import current, lines_doc, open_proposals, push, texts, version

pytest_plugins = ["test_team_service", "sync_support"]


@pytest.fixture
def journal(server_, world, kb):
    """A record of three lines written by the administrator (Anna), and a waiting version of the member (Boris)."""
    client = server_()
    first = {**record("Журнал"), "payload": lines_doc(LINES)}
    push(client, world, kb, first, role="admin")
    rid = uuid.UUID(first["id"])
    push(client, world, kb, lines_version(kb, rid, first["revision"], BORIS))
    [item] = open_proposals(kb, rid)
    return {"client": client, "id": rid, "base": first["revision"], "item": item, "anna": auth(world, "admin"),
            "boris": auth(world, "member")}


def waiting(j) -> dict:
    [node] = [n for n in versions(j["client"], j["id"], j["anna"])["nodes"] if n["proposal"]]
    return node


def say(j, item, what: str, status: int = 200, who: str = "anna", **body) -> dict:
    got = answer(j["client"], j["id"], item, j[who], {"answer": what, **body})
    assert got.status_code == status, got.text
    return got.json()


def test_a_proposal_is_accepted_at_once_while_nobody_wrote_since(journal, kb):
    j, rid = journal, journal["id"]
    node = waiting(j)
    assert node["can"] == ["accept", "branch"]
    done = say(j, node["proposal"], "accept")
    assert main_body(kb, rid) == BORIS
    [merged] = [n for n in versions(j["client"], rid, j["anna"])["nodes"] if n["current"]]
    assert merged["event"] == {"kind": "accepted", "who": node["who"]}
    # taken back by the changeset it names: the text before it, and the proposal waits again
    undone = j["client"].post(f"{V1}/changesets/{done['changeset_id']}/revert", json={}, headers=j["anna"])
    assert undone.status_code == 200, undone.text
    assert main_body(kb, rid) == LINES and waiting(j)["can"] == ["accept", "branch"]


def test_a_text_written_since_is_merged_and_never_replaced(journal, world, kb):
    j, rid, item = journal, journal["id"], journal["item"]
    main_edit(j["client"], world, kb, rid, LINES.replace("Третья строка", "Третья строка Анны"))
    before = texts(kb, rid)
    assert waiting(j)["can"] == ["merge", "branch"]
    heads = {"mine": str(current(kb, rid)[0]), "other": str(item["revision"])}
    for body in ({}, {"heads": heads}):                      # naming the text of now is not looking at the merge
        assert say(j, item["id"], "accept", 409, **body)["code"] == "version_moved"
    assert texts(kb, rid) == before and item_state(kb, item["id"]) == "queued"
    seen = preview(j["client"], rid, item["id"], j["anna"]).json()
    assert seen["places"] == []
    say(j, item["id"], "accept", heads=seen["heads"], digest=seen["result"]["digest"])
    assert main_body(kb, rid) == "Первая строка Бориса\nВторая строка\nТретья строка Анны"


def test_the_next_step_of_an_accepted_version_is_accepted_without_a_question(journal, world, kb):
    j, rid = journal, journal["id"]
    say(j, j["item"]["id"], "accept")
    # the same line once more: only the author of the proposal has touched it since the common text
    further = BORIS.replace("Первая строка Бориса", "Первая строка Бориса и ещё слово")
    push(j["client"], world, kb, lines_version(kb, rid, j["item"]["revision"], further))
    node = waiting(j)
    assert node["can"] == ["accept", "branch"]
    say(j, node["proposal"], "accept")
    assert main_body(kb, rid) == further


# --- a document card: an abstract, a note or a cite key never leaves a computer, so no sent text shows them ---

ABSTRACT = "Как строят метеостанции"


@pytest.fixture
def desk(server_, world):
    return {"client": server_(), "id": None, "anna": auth(world, "admin"), "boris": auth(world, "member")}


def save_card(j, who: str, base: int | None = None, page: bool = False, **bib) -> None:
    """The card saved whole, base — the number of the text it was begun from; page — on the server's own page, where a
    browser names the page it came from, else by the amemo of a member. The name goes as the form shows it, that of the
    fields: another one would be a new title (cards.titled)."""
    bib = {"type": "book", "title": "Метеостанции", "language": "ru", **bib}
    one = {"target": "atom", "payload": {"kind": "document", "label": {"ru": bib["title"]}, "bib": bib}}
    if base is not None:
        one |= {"record_id": str(j["id"]), "base_revision": base}
    got = j["client"].post(f"{V1}/submit", json={"proposals": [one]}, headers={**j[who], **(ORIGIN if page else {})})
    assert got.status_code == 200, got.text
    j["id"] = uuid.UUID(got.json()["records"][0]["record_id"])


def main_card(kb, rid) -> tuple:
    return kb.execute("SELECT id, payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()


def test_an_abstract_written_since_is_a_text_to_merge(desk, kb):
    j = desk
    save_card(j, "anna")
    save_card(j, "anna", 1, abstract=ABSTRACT)
    save_card(j, "boris", 1, title="Метеостанции России")
    node = waiting(j)
    assert node["can"] == ["merge", "branch"]
    assert say(j, node["proposal"], "accept", 409)["code"] == "version_moved"
    seen = preview(j["client"], j["id"], node["proposal"], j["anna"]).json()
    assert seen["places"] == []
    say(j, node["proposal"], "accept", heads=seen["heads"], digest=seen["result"]["digest"])
    bib = main_card(kb, j["id"])[1]["bib"]
    assert (bib["title"], bib["abstract"]) == ("Метеостанции России", ABSTRACT)


@pytest.mark.parametrize("page", [False, True])
def test_an_edit_from_an_older_text_takes_out_only_what_its_author_saw(desk, kb, page):
    """Boris began from the text with an abstract and a note, Anna wrote meanwhile. His amemo sends neither field: both
    stay. On the server's page he saw the note and took it out: it goes."""
    j, home = desk, {"abstract": ABSTRACT, "note": "Полка 3"}
    save_card(j, "anna", page=True, **home)
    save_card(j, "anna", 1, page=True, title="Метеостанции России", **home)
    save_card(j, "boris", 1, page=page, publisher="Гидрометеоиздат", **({"abstract": ABSTRACT} if page else {}))
    node = waiting(j)
    seen = preview(j["client"], j["id"], node["proposal"], j["anna"]).json()
    assert seen["places"] == []
    say(j, node["proposal"], "accept", heads=seen["heads"], digest=seen["result"]["digest"])
    bib = main_card(kb, j["id"])[1]["bib"]
    assert (bib["title"], bib["publisher"]) == ("Метеостанции России", "Гидрометеоиздат")
    assert {k: bib[k] for k in home if k in bib} == ({"abstract": ABSTRACT} if page else home)


def test_a_program_behind_the_main_card_takes_no_field_from_the_person(desk, world, kb):
    """A program's edit is a patch over the card of now, whatever text it began from: the title Anna wrote meanwhile
    stays hers in the waiting text, and nobody is asked about it."""
    j, anna = desk, world["admin"]["agent"]
    save_card(j, "anna")
    save_card(j, "anna", 1, title="Метеостанции России")
    one = {"target": "atom", "record_id": str(j["id"]), "base_revision": 1,
           "payload": {"kind": "document", "bib": {"volume": "12"}}}
    got = j["client"].post(f"{V1}/submit", json={"proposals": [one]},
                           headers={**j["boris"], "X-Amemo-Agent": "model:bot"})
    assert got.status_code == 200, got.text
    [item] = open_proposals(kb, j["id"])
    text = kb.execute("SELECT payload FROM atom_revision WHERE id = %s", (item["revision"],)).fetchone()[0]
    assert (text["bib"]["title"], text["bib"]["volume"]) == ("Метеостанции России", "12")
    assert (text["bib_by"]["title"], text["bib_by"]["volume"]) == (anna, "agent")
    seen = preview(j["client"], j["id"], item["id"], j["anna"])
    assert seen.status_code == 200 and seen.json()["places"] == [], seen.text


def test_an_accepted_sent_version_leaves_what_a_card_never_sends(desk, world, kb):
    """Boris's computer sent the card without its abstract and cite key: he did not take them out. The second version
    goes on from the first, and nobody else wrote: it is accepted without a question too."""
    j = desk
    save_card(j, "anna", abstract=ABSTRACT)
    parent, first = main_card(kb, j["id"])
    for title in ("Метеостанции России", "Метеостанции мира"):
        sent = cards.wire({**first, "label": {"ru": title}, "bib": {**first["bib"], "title": title},
                           "bib_by": {**first["bib_by"], "title": world["member"]["agent"]}})
        assert not {"abstract", "citation-key"} & set(sent["bib"])
        one = {**version(kb, j["id"], parent, title), "payload": sent}
        got = push_cards(j["client"], world, kb, one)
        assert got.status_code == 200, got.text
        node = waiting(j)
        assert node["can"] == ["accept", "branch"]
        say(j, node["proposal"], "accept")
        assert main_card(kb, j["id"])[1]["bib"] == {**first["bib"], "title": title}
        parent = one["revision"]


def test_not_accepting_is_taken_back_twice_in_a_row(journal, kb):
    def signed(it):
        shown = api.review_item(kb, it)
        return shown["item"]["author"], shown["proposed"]["agent"]

    j, rid, item = journal, journal["id"], str(journal["item"]["id"])
    author, writer = waiting(j)["who"], signed(item)
    for _ in range(2):
        say(j, item, "branch")
        nodes = versions(j["client"], rid, j["anna"])["nodes"]
        assert [n["event"]["kind"] for n in nodes if n.get("event", {}).get("kind") == "declined"] == ["declined"]
        assert not any(n["proposal"] for n in nodes)
        kept = len(texts(kb, rid))
        back = say(j, item, "reopen")["proposal"]
        assert say(j, item, "reopen")["proposal"] == back != item            # pressed twice: nothing more is written
        assert len(texts(kb, rid)) == kept + 1
        item = back
    node = waiting(j)
    # it is still its author's, not of the person who took the answer back
    assert (node["proposal"], node["who"], node["can"]) == (item, author, ["accept", "branch"])
    assert signed(item) == writer
    assert main_body(kb, rid) == LINES
    say(j, item, "accept")
    assert main_body(kb, rid) == BORIS


def test_what_was_withdrawn_or_sent_anew_is_not_brought_back(journal, world, kb):
    j, rid, item = journal, journal["id"], str(journal["item"]["id"])
    say(j, item, "branch")
    push(j["client"], world, kb, lines_version(kb, rid, j["base"], BORIS.replace("Вторая", "Другая")))
    [newer] = open_proposals(kb, rid)
    assert say(j, item, "reopen", 409)["code"] == "review_stale"             # one waiting version for a computer
    say(j, newer["id"], "withdraw", who="boris")
    assert say(j, newer["id"], "reopen", 409)["code"] == "review_closed"
    assert open_proposals(kb, rid) == [] and main_body(kb, rid) == LINES


# --- through a member's own amemo ---

def test_a_member_takes_both_answers_back_on_the_server(two):
    b, server = two["b"], two["server"]
    rid, item = _proposal_seen_by_b(two)

    def seen() -> dict:
        [node] = [n for n in view.graph(b.conn, f"atm:{rid}", agent=b.agent)["nodes"] if n["proposal"]]
        return node

    before, author = main_body(server, rid), seen()["who"]
    for _ in range(2):
        actions.proposal_answer(b.conn, f"atm:{rid}", item, {"answer": "branch"}, agent=b.agent)
        back = actions.proposal_answer(b.conn, f"atm:{rid}", item, {"answer": "reopen"}, agent=b.agent)
        assert back["proposal"] != str(item) and back["changeset_id"] is None
        item = back["proposal"]
        assert item_state(server, item) == item_state(b.conn, item) == "queued"
    node = seen()
    assert (node["proposal"], node["who"], node["can"]) == (item, author, ["accept", "branch"])
    done = actions.proposal_answer(b.conn, f"atm:{rid}", item, {"answer": "accept"}, agent=b.agent)
    assert main_body(server, rid) == main_body(b.conn, rid) == "Первая Алекса\nВторая"
    api.revert_changeset(b.conn, done["changeset_id"], agent=b.agent, store=b.store)
    assert main_body(server, rid) == main_body(b.conn, rid) == before


def test_a_text_the_copy_has_not_received_stops_an_accept_on_the_server(two):
    a, b, server = two["a"], two["b"], two["server"]
    rid, item = _proposal_seen_by_b(two)
    a.exchange()
    n, payload = a.conn.execute("SELECT n, payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()
    a.write(records=[(rid, n, {**payload, "body": {"ru": "Первая\nВторая, позже"}})])
    a.exchange()
    assert main_body(b.conn, rid) == "Первая\nВторая"                         # b does not know it yet
    with pytest.raises(VersionError) as e:
        actions.proposal_answer(b.conn, f"atm:{rid}", item, {"answer": "accept"}, agent=b.agent)
    assert e.value.code == "version_moved" and main_body(server, rid) == "Первая\nВторая, позже"
    b.exchange()
    [node] = [n for n in view.graph(b.conn, f"atm:{rid}", agent=b.agent)["nodes"] if n["proposal"]]
    assert node["can"] == ["merge", "branch"]


def test_an_older_server_is_not_asked_to_take_an_answer_back(two):
    b, server = two["b"], two["server"]
    rid, item = _proposal_seen_by_b(two)
    actions.proposal_answer(b.conn, f"atm:{rid}", item, {"answer": "branch"}, agent=b.agent)
    _old_server(b, "reopen")
    with pytest.raises(VersionError) as e:
        actions.proposal_answer(b.conn, f"atm:{rid}", item, {"answer": "reopen"}, agent=b.agent)
    assert e.value.code == "server_too_old"
    assert not any(path.endswith(f"/proposals/{item}") for _, path in b.transport.calls)
    assert item_state(server, item) == "done"
