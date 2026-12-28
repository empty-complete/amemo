"""One name of a program per member of a server (amemo/identity.py, on_server): model:claude-code of person:anna writes
there as model:claude-code.anna, whatever the version of the server; the server of today adds the member to a name that
came without one (tests/test_team_service.py)."""
import uuid

import pytest
from psycopg.types.json import Jsonb

from amemo import authorship, identity, link_review, records, sync
from sync_support import doc

pytest_plugins = ["test_team_service", "sync_support"]

CLAUDE = "model:claude-code"


@pytest.mark.parametrize("agent, there", [
    (CLAUDE, "model:claude-code.anna"), ("model:claude-code.anna", "model:claude-code.anna"),
    ("model:gpt-5.2", "model:gpt-5.2.anna"), ("model:keeper", "model:keeper.anna"),
    (link_review.PUBLISHER, "model:keeper.anna"), ("model:amemo-enrichment", "model:keeper.anna")])
def test_a_program_carries_its_member_on_a_server(agent, there):
    assert identity.on_server(agent, "person:anna") == there
    assert len(identity.on_server(agent, "person:" + "a" * 300)) <= identity.AGENT_MAX


@pytest.mark.parametrize("agent, home", [
    ("model:claude-code.anna", CLAUDE), ("model:claude-code.anna-k.2", CLAUDE), (CLAUDE, CLAUDE),
    ("model:gpt-5.2", "model:gpt-5.2"), ("model:gpt-5.2.anna", "model:gpt-5.2"), ("person:anna.k", "person:anna.k"),
    ("model:cloud-claude.ai-00dd", "model:cloud-claude.ai-00dd"), ("model:cloud-key-1a2b.anna", "model:cloud-key-1a2b"),
    ("model:cloud-claude.ai-00dd.anna-k.2", "model:cloud-claude.ai-00dd")])
def test_at_home_a_program_has_its_own_name(agent, home):
    assert identity.at_home(agent) == home


@pytest.mark.parametrize("agent, member, home", [
    ("model:cloud-claude.ai-00dd.anna", "person:anna", "model:cloud-claude.ai-00dd"),
    ("model:cloud-claude.ai-00dd", "person:anna", "model:cloud-claude.ai-00dd"),
    ("model:cloud-chatgpt.com-1a2b.anna-k.2", "person:anna-k.2", "model:cloud-chatgpt.com-1a2b"),
    ("model:claude-code.anna", "person:anna", CLAUDE), ("model:gpt-5.2.anna", "person:anna", "model:gpt-5.2"),
    ("person:k.anna", "person:anna", "person:k.anna")])
def test_only_the_known_member_is_taken_off(agent, member, home):
    """The address in the name of a site has a dot of its own (oauth.agent_for)."""
    assert identity.at_home(agent, member) == home


def test_the_catalyst_of_a_member_is_catalyst():
    assert authorship.classify("model:keeper.anna", "person:anna") == "keeper"
    assert authorship.classify("model:keepers", "person:anna") == "agent"
    assert authorship.classify("model:keeper.anna", "person:anna", role="extractor") == "agent"


def rid(made) -> uuid.UUID:
    return uuid.UUID(str(made["records"][0]["record_id"]))


def by_program(member, *payloads, agent=CLAUDE, **kw):
    before, member.agent = member.agent, agent
    try:
        return member.write(*payloads, **kw)
    finally:
        member.agent = before


def writers(two, record) -> list[str]:
    return [r[0] for r in two["server"].execute(
        "SELECT c.agent FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id WHERE r.atom_id = %s "
        "ORDER BY r.n", (record,)).fetchall()]


def asked(member) -> int:
    return sum(call == ("GET", "/api/v1/session") for call in member.transport.calls)


def test_the_same_program_of_two_members_writes_on_one_server(two):
    """New records by the exchange and an edit straight to the server: the second member is not refused, and the name
    of the member is asked once."""
    made = {}
    for who in ("a", "b"):
        member = two[who]
        made[who] = rid(by_program(member, doc(f"Заметка {who}")))
        member.exchange()
        by_program(member, records=[(made[who], 1, doc(f"Заметка {who}, правка"))])
        assert asked(member) == 1
    assert writers(two, made["a"]) == [f"{CLAUDE}.alex"] * 2
    assert writers(two, made["b"]) == [f"{CLAUDE}.bella"] * 2
    assert sync.known_member(two["a"].conn, two["a"].crystal) == "person:alex"


def test_a_person_needs_no_name_of_a_program(two):
    a = two["a"]
    a.write(doc("Человек"))
    a.exchange()
    assert asked(a) == 0


def test_what_a_server_refused_for_the_name_of_a_program_goes_again(two):
    """A link Catalyst made leaves as Catalyst of this member; before a20 the server refused the name of the service
    itself (bad_agent), and such a unit waited for good."""
    a = two["a"]
    one, other = (rid(a.write(doc(label))) for label in ("Насос", "Шум насоса"))
    a.exchange()
    with sync.local_writes(a.conn, sync.get(a.conn, "team")):
        link = records.commit(a.conn, [], [{"rel": "see_also", "src": f"atm:{one}", "dst": f"atm:{other}"}],
                              agent=link_review.PUBLISHER, crystal=a.crystal).links[0]
    sync.queue_units(a.conn, sync.get(a.conn, "team"))
    refused = {"schema": "amem.check/1", "issues": [{"code": "bad_agent", "message": "the names of the program"}]}
    assert a.conn.execute("UPDATE sync_outbox SET state = 'rejected', reason = %s WHERE %s = ANY(links)",
                          (Jsonb(refused), link)).rowcount == 1
    a.exchange()
    assert two["server"].execute("SELECT agent FROM link WHERE id = %s", (link,)).fetchone() == ("model:keeper.alex",)
    assert a.conn.execute("SELECT agent FROM link WHERE id = %s", (link,)).fetchone() == (link_review.PUBLISHER,)
    assert a.conn.execute("SELECT state FROM sync_outbox WHERE %s = ANY(links)", (link,)).fetchone() == ("accepted",)


def test_without_a_connection_nothing_is_sent_under_another_name(two):
    a = two["a"]
    record = rid(a.write(doc("Известна серверу")))
    a.exchange()
    a.transport.cut = True
    with pytest.raises(sync.SyncError) as e:
        by_program(a, records=[(record, 1, doc("Правка программы"))])
    assert e.value.code == "needs_connection" and sync.known_member(a.conn, a.crystal) is None
    a.transport.cut = False
    assert writers(two, record) == [a.agent]
