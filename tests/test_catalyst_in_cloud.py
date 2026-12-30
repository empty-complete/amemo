"""Catalyst in a cloud crystal (amemo/maintenance/access.py, link_review.py, enrichment.py): where the person let him
write, he writes there through its server alone, as Catalyst of this member. Everybody's records he links; the words,
the title and the kind he changes only in what this member wrote, and the server decides as about any other edit."""
import uuid

import pytest

from amemo import api, enrichment, identity, link_review, needs, rights, sync, sync_docs
from amemo.catalyst import credits, done, scope
from amemo.maintenance import runs, scan
from test_enrichment import accept, classify, head, linker, reviewer, seal
from test_link_review import end, proposal_state, running, seal_both, staged_accept
from test_maintenance_scan import linker as reading
from test_program_names import CLAUDE, by_program, rid, writers

pytest_plugins = ["test_team_service", "sync_support"]

KEEPER = "model:keeper.alex"


def note(text: str, **extra) -> dict:
    return {"kind": "note", "label": {"ru": text}, "summary_plain": {"ru": text}, "body": {"ru": text},
            "basis": "author", **extra}


def let(member) -> None:
    """«Читать и писать» for Catalyst in the cloud crystals."""
    owner = runs.owner()
    rights.choose(member.conn, owner, "catalyst", seen=rights.version(member.conn, owner), sort="cloud", mode="service")


def shared(two) -> tuple:
    """A record of each member, on the server and in both copies. The first one holds its author's own words."""
    a, b = two["a"], two["b"]
    mine = rid(a.write(note("Вечером ищу место в книге")))
    theirs = rid(b.write(note("Закладка хранит место")))
    for member in (a, b, a):
        member.exchange()
    return mine, theirs


def checked(conn, src, dst) -> tuple:
    """A link offered by one run and accepted by another: (the proposal, the two runs)."""
    lnk, rev = running(conn, "linker"), running(conn)
    pid = link_review.propose(conn, principal=lnk, rel="refines", src=end(conn, f"atm:{src}", "место"),
                              dst=end(conn, f"atm:{dst}", "место"), reason="one habit explains the other",
                              rules_version="linking/1")["proposal_id"]
    staged_accept(conn, pid, rev)
    return pid, lnk, rev


def linked(conn, src, dst):
    """A link of Catalyst the whole way: checked, and written when both runs are over."""
    pid, lnk, rev = checked(conn, src, dst)
    assert seal_both(conn, lnk, rev)["published"] == 1
    return conn.execute("SELECT link_id FROM link_proposal WHERE id = %s", (pid,)).fetchone()[0]


def deaf(member) -> None:
    """The server writes what this member sends, and the answer does not reach them."""
    def lost(_method, path, answer):
        if path.endswith("/submit"):
            raise sync.TransportError("the answer was lost", sent=True)
        return answer

    member.transport.rewrite = lost


def ended(conn, link) -> bool:
    return conn.execute("SELECT retired_at IS NOT NULL FROM link WHERE id = %s", (link,)).fetchone()[0]


def test_he_only_reads_a_cloud_crystal_until_the_person_lets_him_write(two):
    mine, theirs = shared(two)
    with pytest.raises(link_review.Conflict) as e:
        linked(two["a"].conn, theirs, mine)
    assert e.value.code == "cloud_record"
    with pytest.raises(enrichment.Conflict) as e:
        classify(two["a"].conn, linker(two["a"].conn), (f"atm:{mine}", "question"))
    assert e.value.code == "cloud_record"


def test_his_link_is_made_there_and_taken_back_there_when_its_text_changes(two):
    a, b, server = two["a"], two["b"], two["server"]
    mine, theirs = shared(two)
    let(a)
    link = linked(a.conn, theirs, mine)                      # it starts in a record of another member
    a.exchange()
    assert server.execute("SELECT agent FROM link WHERE id = %s", (link,)).fetchone() == (KEEPER,)
    b.write(records=[(theirs, 1, note("Теперь о другом"))])
    a.exchange()
    link_review.reconcile(a.conn)
    assert not ended(a.conn, link)                           # the copy changes nothing of the server by itself
    with scope.operation(a.conn, runs.owner(), service=True):
        assert (link_review.take_back(a.conn), link_review.take_back(a.conn)) == (1, 0)
    assert ended(server, link) and ended(a.conn, link)


def test_a_link_from_a_record_on_its_way_waits_for_the_answer(two):
    a, server = two["a"], two["server"]
    mine, _ = shared(two)
    let(a)
    fresh = rid(a.write(note("Новое место для закладки")))
    a.transport.drop_answer = 1
    with pytest.raises(sync.SyncError):
        sync.push(a.conn, "team", a.transport)
    pid, lnk, rev = checked(a.conn, fresh, mine)
    assert seal_both(a.conn, lnk, rev)["waiting"] == {"not_answered": 1}
    assert proposal_state(a.conn, pid)[0] == "pending"
    a.exchange()
    seal_both(a.conn, lnk, rev)                              # as the next pass does with a verdict that is still there
    state, _, link, _ = proposal_state(a.conn, pid)
    assert state == "published"
    a.exchange()
    assert server.execute("SELECT agent FROM link WHERE id = %s", (link,)).fetchone() == (KEEPER,)


def test_what_he_did_there_is_in_the_list_and_goes_back_with_a_connection(two):
    a, server = two["a"], two["server"]
    mine, theirs = shared(two)
    let(a)
    link = linked(a.conn, theirs, mine)
    a.exchange()
    [group] = done.view(a.conn)["days"][0]["groups"]
    assert (group["group"], group["n"]) == ("linked", 1)
    a.transport.cut = True
    with pytest.raises(sync.SyncError) as e:
        done.undo(a.conn, agent=a.agent, key=group["rows"][0]["key"])
    assert e.value.code == "needs_connection" and not ended(a.conn, link)
    a.transport.cut = False
    assert done.undo(a.conn, agent=a.agent, key=group["rows"][0]["key"]) == {"undone": 1, "skipped": []}
    assert ended(server, link) and ended(a.conn, link)
    with pytest.raises(link_review.Conflict) as e:
        linked(a.conn, theirs, mine)
    assert e.value.code == "vetoed"


def test_a_link_taken_back_there_is_put_back_and_leaves_with_the_exchange(two):
    a, server = two["a"], two["server"]
    mine, theirs = shared(two)
    let(a)
    link = linked(a.conn, theirs, mine)
    a.exchange()
    told = done.view(a.conn)
    call = needs.Call(a.conn, uuid.UUID(str(a.uid)), a.agent, store=a.store)
    out = done.take_back(call, key=told["days"][0]["groups"][0]["rows"][0]["key"])
    assert out["undone"] == 1 and ended(server, link)
    a.transport.cut = True                                   # it is written here, as he wrote the first one
    assert needs.undo(call, uuid.UUID(out["undo"])) == {"undone": 1, "skipped": []}
    assert done.view(a.conn) == told
    a.transport.cut = False
    a.exchange()
    assert server.execute("SELECT agent FROM link WHERE src_atom = %s AND dst_atom = %s AND retired_at IS NULL",
                          (theirs, mine)).fetchall() == [(KEEPER,)]


def test_a_whole_day_goes_back_and_what_is_there_waits_for_a_connection(two):
    a, server = two["a"], two["server"]
    mine, theirs = shared(two)
    let(a)
    own = [rid(a.write(note(text), crystal=None)) for text in ("Тихое место для чтения", "Кресло и место у окна")]
    there, here = linked(a.conn, theirs, mine), linked(a.conn, *own)
    a.exchange()
    [day] = done.view(a.conn)["days"]
    assert [(g["group"], g["n"]) for g in day["groups"]] == [("linked", 2)]
    a.transport.cut = True
    out = done.undo(a.conn, agent=a.agent, day=day["day"], group="linked")
    assert out["undone"] == 1
    assert [(s["ref"], s["code"]) for s in out["skipped"]] == [(f"atm:{theirs}", "needs_connection")]
    assert ended(a.conn, here) and not ended(a.conn, there)
    a.transport.cut = False
    assert done.undo(a.conn, agent=a.agent, day=day["day"], group="linked") == {"undone": 1, "skipped": []}
    assert ended(server, there) and ended(a.conn, there)


def test_the_server_lets_him_take_back_his_own_links_and_nothing_else(two):
    a, b, server = two["a"], two["b"], two["server"]
    mine, theirs = shared(two)
    let(a)
    link = linked(a.conn, theirs, mine)
    a.exchange()
    links, = server.execute("SELECT changeset_id FROM link WHERE id = %s", (link,)).fetchone()
    text, = server.execute("SELECT changeset_id FROM atom_revision WHERE atom_id = %s", (mine,)).fetchone()

    def revert(member, agent, batch, path="revert") -> int:
        return two["http"].post(f"/api/v1/changesets/{batch}/{path}", json={}, headers={
            "Authorization": f"Bearer {member.transport.token}", "X-Amemo-Agent": agent}).status_code

    assert revert(a, KEEPER, text) == 403                    # a text goes back only by a person
    assert revert(a, f"{CLAUDE}.alex", links) == 403         # another program of the same member
    assert revert(b, "model:keeper.bella", links) == 403     # Catalyst of another member
    assert not ended(server, link)
    assert revert(a, KEEPER, links) == 200 and ended(server, link)
    assert revert(a, KEEPER, links, "revert/undo") == 403    # «Отменить» is the press of a person


def test_he_reads_every_text_there_and_only_links_what_is_not_his_persons_alone(two, monkeypatch):
    a, b = two["a"], two["b"]
    mine, theirs = shared(two)

    def read() -> list:
        with scope.operation(a.conn, runs.owner(), service=True):
            items = {i["ref"]: i.get("links_only", False)
                     for i in scan.changed(a.conn, reading(a.conn)[1], limit=200)["items"]}
        return [items.get(f"atm:{record}") for record in (mine, theirs)]

    assert read() == [None, None]
    let(a)
    assert read() == [False, True]
    with monkeypatch.context() as patch:                     # a server of 0.1.0a19 takes only links from him
        patch.setattr(sync_docs, "FEATURES", tuple(f for f in sync_docs.FEATURES if f != "catalyst"))
        a.exchange()
    assert read() == [True, True]
    a.exchange()
    b.write(records=[(mine, 1, note("Вечером ищу место, где остановился"))])
    a.exchange()
    assert read() == [True, True]


def test_the_pass_knows_his_own_words_there_from_those_of_another_catalyst(two):
    a, b = two["a"], two["b"]
    made = []
    for member, first, now in ((a, "Как вечером найти место?", "Место вечером находит закладка"),
                               (b, "Чем точить ножи?", "Ножи точит мягкий камень")):
        made.append(rid(by_program(member, note(first, basis="assumed"))))
        member.exchange()
        by_program(member, records=[(made[-1], 1, note(now, basis="assumed"))], agent="model:keeper")
    a.exchange()
    let(a)
    assert [writers(two, record)[-1] for record in made] == [KEEPER, "model:keeper.bella"]
    with scope.operation(a.conn, runs.owner(), service=True):
        by = {i["ref"]: i["by"] for i in scan.changed(a.conn, reading(a.conn)[1], limit=200)["items"]}
    assert [by[f"atm:{record}"] for record in made] == ["me", "program"]


def test_a_kind_is_changed_there_and_a_text_the_person_typed_waits_for_them(two):
    a, server = two["a"], two["server"]
    mine, theirs = shared(two)
    with identity.using(a.agent):
        made = rid(by_program(a, note("Как вечером найти место?", basis="assumed")))
    a.exchange()
    let(a)
    home = rid(a.write(note("Где ключ от склада?"), crystal=a.personal))
    lnk, rev = linker(a.conn), reviewer(a.conn)
    for records, code in (((theirs,), "cloud_record"), ((made, home), "mixed_crystals")):
        with pytest.raises(enrichment.Conflict) as e:
            classify(a.conn, lnk, *((f"atm:{record}", "question") for record in records))
        assert e.value.code == code
    p = classify(a.conn, lnk, *((f"atm:{record}", "question") for record in (made, mine)))
    accept(a.conn, p, rev)
    assert seal(a.conn, lnk, rev)["enrichment"]["applied"] == 1
    assert writers(two, made) == [f"{CLAUDE}.alex", KEEPER] and writers(two, mine) == [a.agent, KEEPER]
    waits = {i["atom"]: i.get("waits", False) for i in enrichment.proposal(a.conn, p["id"])["result"]["items"]}
    assert waits == {f"atm:{made}": False, f"atm:{mine}": True}
    for conn in (server, a.conn):
        assert [head(conn, f"atm:{record}")[2] for record in (made, mine)] == ["question", "note"]
        # the words are still of the program that wrote them
        assert identity.at_home(credits.current_writer(conn, f"atm:{made}")) == CLAUDE


def test_what_cannot_be_sent_now_waits_and_is_done_later(two):
    a, server = two["a"], two["server"]
    mine, _ = shared(two)
    a.conn.execute("UPDATE maintenance_state SET allow_clarity = true")
    let(a)
    with identity.using(a.agent):
        made = rid(by_program(a, note("Как вечером найти место?", basis="assumed")))          # it has not left yet
    lnk, rev = linker(a.conn), reviewer(a.conn)
    kind = classify(a.conn, lnk, (f"atm:{made}", "question"))
    words = enrichment.propose(a.conn, principal=lnk, op="clarify", body={
        "atom": f"atm:{mine}", "revision": 1, "lang": "ru", "before": "ищу", "after": "искал",
        "reason": "Keep the tense of the note."})
    for p in (kind, words):
        accept(a.conn, p, rev)
    a.transport.cut = True
    out = seal(a.conn, lnk, rev)["enrichment"]
    assert (out["applied"], out["waiting"]) == (0, {"not_sent": 1, "needs_connection": 1})
    a.transport.cut = False
    a.exchange()
    assert enrichment.apply_ready(a.conn, read_run=link_review.sealed_evidence)["applied"] == 2
    assert head(server, f"atm:{made}")[2] == "question"
    assert enrichment.proposal(a.conn, words["id"])["result"]["waits"] is True        # the person typed these words
    assert server.execute("SELECT payload->'body'->>'ru', review_state FROM atom_revision WHERE atom_id = %s "
                          "ORDER BY n DESC LIMIT 1", (mine,)).fetchone() == ("Вечером искал место в книге", "pending")
    assert done.view(a.conn) == {"days": []}                 # nothing of the person has changed yet


def test_an_edit_whose_answer_was_lost_is_found_on_the_server_and_not_sent_again(two):
    """The head has moved by his own edit, and by others after it: that is no stale proposal."""
    a, b = two["a"], two["b"]
    mine, _ = shared(two)
    a.conn.execute("UPDATE maintenance_state SET allow_clarity = true")
    let(a)
    with identity.using(a.agent):
        made = rid(by_program(a, note("Как вечером найти место?", basis="assumed")))
    a.exchange()
    lnk, rev = linker(a.conn), reviewer(a.conn)
    kind = classify(a.conn, lnk, (f"atm:{made}", "question"))
    words = enrichment.propose(a.conn, principal=lnk, op="clarify", body={
        "atom": f"atm:{mine}", "revision": 1, "lang": "ru", "before": "ищу", "after": "искал",
        "reason": "Keep the tense of the note."})
    for p in (kind, words):
        accept(a.conn, p, rev)
    deaf(a)
    assert seal(a.conn, lnk, rev)["enrichment"]["waiting"] == {"needs_connection": 2}
    a.transport.rewrite = None
    b.exchange()
    b.write(records=[(made, 2, note("Где вечером искать место?", kind="question"))])
    a.exchange()
    asked, = a.conn.execute("SELECT id FROM review_item WHERE record_id = %s AND reason = 'edit' AND state = 'queued'",
                            (mine,)).fetchone()
    api.review_resolve(a.conn, asked, agent=a.agent, outcome="confirmed", store=a.store)
    a.transport.calls.clear()
    assert enrichment.apply_ready(a.conn, read_run=link_review.sealed_evidence)["applied"] == 2
    assert ("POST", "/api/v1/submit") not in a.transport.calls
    assert writers(two, made) == [f"{CLAUDE}.alex", KEEPER, b.agent] and writers(two, mine) == [a.agent, KEEPER]
    [item] = enrichment.proposal(a.conn, kind["id"])["result"]["items"]
    assert (item["revision"], "waits" in item) == (2, False)
    found = enrichment.proposal(a.conn, words["id"])["result"]
    assert (found["revision"], found["waits"]) == (2, True)                           # the person decided about it


def test_a_title_whose_answer_was_lost_is_accepted_by_the_next_press(two):
    a = two["a"]
    mine, _ = shared(two)
    let(a)
    title = enrichment.propose(a.conn, principal=linker(a.conn), op="clarify", body={
        "atom": f"atm:{mine}", "revision": 1, "field": "label", "lang": "ru", "before": "Вечером ищу место в книге",
        "variants": ["Место в книге вечером"], "reason": "The title names the topic."})
    deaf(a)
    with pytest.raises(sync.SyncError):
        enrichment.title_accept(a.conn, title["id"], agent=a.agent, choice=0)
    a.transport.rewrite = None
    assert enrichment.title_accept(a.conn, title["id"], agent=a.agent, choice=0)["state"] == "applied"
    assert writers(two, mine) == [a.agent, a.agent]
