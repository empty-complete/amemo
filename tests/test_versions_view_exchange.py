"""The versions graph on the real path (review 2026-12-24, view-7, view-1, view-10): the usual member who has no own
version sees the proposals as branches of their author and answers them from the graph; the author sees their sent
text; after synchronisation is turned off the record keeps a line «disconnected» with the date of the last
exchange, and an agent still gets the record."""
import uuid

import pytest

from amemo import api, sync
from amemo.versions import actions, view
from sync_support import doc, upload

pytest_plugins = ["test_team_service", "sync_support"]


def own(member, label) -> uuid.UUID:
    made = member.write(doc(label), crystal=None)
    return uuid.UUID(str(made["records"][0]["record_id"]))


def head(conn, record_id):
    return conn.execute("SELECT c.id, c.n, c.payload FROM atom_current c WHERE c.atom_id = %s",
                        (record_id,)).fetchone()


def cloud_row(member, record_id):
    return member.conn.execute("SELECT id FROM atom WHERE crystal = %s AND coalesce(origin, id) = %s",
                               (member.crystal, record_id)).fetchone()[0]


@pytest.fixture
def uploaded(two, tmp_path):
    b = two["b"]
    ps = [own(b, f"Запись {i}") for i in range(2)]
    upload(b, two["server"], two["world"]["admin"]["agent"], tmp_path, ps)
    b.exchange()
    return {**two, "ps": ps}


def send(b, p, label):
    _, n, payload = head(b.conn, p)
    b.write(records=[(p, n, {**payload, "label": {"ru": label}})], crystal=None)
    preview = actions.send_preview(b.conn, f"atm:{p}", {"crystal": str(b.crystal)}, agent=b.agent)
    assert preview["blocked"] is None, preview
    return actions.send(b.conn, f"atm:{p}", {"crystal": str(b.crystal), "digest": preview["digest"],
                                             "head": str(head(b.conn, p)[0])}, agent=b.agent)


def test_a_member_without_an_own_version_answers_a_proposal_from_the_graph(uploaded):
    a, b, p = uploaded["a"], uploaded["b"], uploaded["ps"][0]
    send(b, p, "Версия Беллы")
    a.exchange()
    t = cloud_row(a, p)
    shown = view.graph(a.conn, f"atm:{t}", agent=a.agent)
    first = shown["versions"][0]
    assert first["kind"] == "cloud" and first["ref"] == f"atm:{t}" and first["connection"] == "online"
    branches = [line for line in shown["versions"] if line["kind"] == "branch"]
    assert len(branches) == 1 and branches[0]["who"] is not None and branches[0]["other_device"] is False
    waiting = [n for n in shown["nodes"] if n["proposal"]]
    assert len(waiting) == 1 and waiting[0]["line"] == branches[0]["id"]
    assert waiting[0]["can"] == ["accept", "branch"]
    main = [n for n in shown["nodes"] if n["line"] == "cloud"]
    assert main and all(n["can"] == ["own"] for n in main)          # «Вести свою версию» from any dot
    # the answer goes through with the item the graph names
    preview = actions.proposal_preview(a.conn, f"atm:{t}", waiting[0]["proposal"], agent=a.agent)
    actions.proposal_answer(a.conn, f"atm:{t}", waiting[0]["proposal"],
                            {"answer": "take", "heads": preview["heads"]}, agent=a.agent)
    a.exchange()
    assert head(a.conn, t)[2]["label"] == {"ru": "Версия Беллы"}


def test_the_proposal_of_another_member_can_be_taken_into_my_own_version(uploaded):
    a, b, p = uploaded["a"], uploaded["b"], uploaded["ps"][0]
    a.exchange()
    made = actions.own(a.conn, f"atm:{cloud_row(a, p)}", {}, agent=a.agent)
    send(a, uuid.UUID(made["ref"][4:]), "Версия Алекса")
    b.exchange()
    [waiting] = [n for n in view.graph(b.conn, f"atm:{p}", agent=b.agent)["nodes"] if n["proposal"]]
    # the revisions of a published record have ids of their own in the copy: the text it began from is found by them
    assert waiting["can"] == ["accept", "branch", "take"]
    actions.take(b.conn, f"atm:{p}", {"revision": waiting["id"], "head": str(head(b.conn, p)[0])}, agent=b.agent)
    assert head(b.conn, p)[2]["label"] == {"ru": "Версия Алекса"}
    assert head(b.conn, cloud_row(b, p))[2]["label"] == {"ru": "Запись 0"}         # the main text there stays


def test_the_author_sees_the_sent_text_and_may_withdraw_it(uploaded):
    b, p = uploaded["b"], uploaded["ps"][1]
    send(b, p, "Моя отправленная версия")
    shown = view.graph(b.conn, f"atm:{p}", agent=b.agent)
    assert shown["versions"][0]["kind"] == "own"
    waiting = [n for n in shown["nodes"] if n["proposal"]]
    assert len(waiting) == 1 and waiting[0]["can"] == ["withdraw"] and waiting[0]["sent"] is True
    line = next(x for x in shown["versions"] if x["id"] == waiting[0]["line"])
    assert line["kind"] == "branch" and line["other_device"] is False
    assert any(n["sent"] for n in shown["nodes"] if n["line"] == "mine")


def test_a_version_that_waits_again_is_its_authors_and_not_of_who_took_the_answer_back(uploaded):
    a, b, p = uploaded["a"], uploaded["b"], uploaded["ps"][0]
    a.exchange()
    t = cloud_row(a, p)
    mine = uuid.UUID(actions.own(a.conn, f"atm:{t}", {}, agent=a.agent)["ref"][4:])

    def say(*answers) -> None:                                  # Alex, about the version that waits
        [node] = [n for n in view.graph(a.conn, f"atm:{t}", agent=a.agent)["nodes"] if n["proposal"]]
        for answer in answers:
            actions.proposal_answer(a.conn, f"atm:{t}", node["proposal"], {"answer": answer}, agent=a.agent)

    send(a, mine, "Версия Алекса")
    say("withdraw")                                             # Alex has sent one of his own before
    b.exchange()
    send(b, p, "Версия Беллы")
    a.exchange()
    say("branch", "reopen")
    b.exchange()
    strip = view.record_versions(b.conn, p, agent=b.agent)
    assert strip["other"]["state"] == "suggested_mine" and strip["can"]["send"] is False
    assert view.record_versions(a.conn, mine, agent=a.agent)["other"]["state"] == "suggested_other"


def test_after_sync_is_off_the_record_keeps_a_disconnected_line_and_an_agent_still_gets_it(uploaded):
    b, p = uploaded["b"], uploaded["ps"][0]
    sync.disable(b.conn, "team", confirm=True, agent=b.agent)
    shown = view.record_versions(b.conn, p, agent=b.agent)
    # the pair stays with the date of the last exchange; it names no row that is gone
    assert shown is not None and shown["other"]["state"] == "gone"
    assert shown["other"]["connection"] == "disconnected" and shown["other"]["ref"] == f"atm:{p}"
    lines = view.graph(b.conn, f"atm:{p}", agent=b.agent)["versions"]
    gone = [line for line in lines if line["kind"] == "cloud"]
    assert gone and gone[0]["ref"] is None and gone[0]["connection"] == "disconnected"
    assert gone[0]["synced_at"] is not None
    got = api.record_for_agent(b.conn, f"atm:{p}")
    assert got["ref"] == f"atm:{p}"
