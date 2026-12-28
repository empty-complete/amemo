"""A copy of today beside a server that names only what 0.1.0a19 could (sync_docs.FEATURES of that release): cards, a
link of Catalyst and the writes of a program go there as before; what such a server would spoil is refused with words,
and nothing typed is lost."""
import pytest

from amemo import rights, sync, sync_docs
from sync_support import doc, outgoing
from test_card_home import ABSTRACT, edit, page, there
from test_cards_exchange import card_payload
from test_catalyst_in_cloud import KEEPER, let, linked, shared
from test_program_names import CLAUDE, by_program, rid, writers

pytest_plugins = ["test_team_service", "sync_support"]

A19 = {"propose", "withdraw", "branches", "merge", "name", "agent_token", "pass_on", "keys", "same", "about",
       "neighbours", "cards", "signatures", "live", "together", "people", "ask", "files_optional", "join_key",
       "together_alone"}


@pytest.fixture
def older(two, monkeypatch):
    """The server as 0.1.0a19 names itself; both copies have asked it."""
    now = sync_docs.FEATURES
    monkeypatch.setattr(sync_docs, "FEATURES", tuple(f for f in now if f in A19))
    for member in (two["a"], two["b"]):
        member.exchange()
    assert not sync.server_has(two["a"].conn, two["a"].crystal, "card_home")
    return {**two, "update": lambda: monkeypatch.setattr(sync_docs, "FEATURES", now)}


def card_here(member, card_id) -> tuple:
    return member.conn.execute("SELECT payload->'bib'->>'title', payload->'bib'->>'abstract' FROM atom_current "
                               "WHERE atom_id = %s", (card_id,)).fetchone()


def test_cards_go_to_an_older_server_and_no_abstract_is_lost(older):
    a, own = older["a"], "Аннотация, набранная в копии"
    card, held = (rid(a.write(card_payload(title=title, **more))) for title, more in (
        ("Отчёт о кронштейнах", {"abstract": own}), ("Каталог анкеров", {})))
    a.exchange()
    page(older, card, publisher="ЦНИИСК")                    # the next text of the server knows no abstract
    page(older, held, abstract=ABSTRACT)
    a.exchange()
    assert card_here(a, card) == ("Отчёт о кронштейнах", own)

    edit(a, card, title="Отчёт")                             # the server has nothing of it to erase: the edit leaves
    assert there(older, card)[1]["bib"]["title"] == "Отчёт" and card_here(a, card) == ("Отчёт", own)

    with pytest.raises(sync.SyncError) as refused:           # here it would erase the abstract of its own page
        edit(a, held, title="Каталог анкеров 2026")
    assert refused.value.code == "card_home_old" and "update amemo there" in str(refused.value)
    assert card_here(a, held) == ("Каталог анкеров", ABSTRACT)
    assert there(older, held)[1]["bib"]["abstract"] == ABSTRACT

    older["update"]()                                        # the same edit leaves for the updated server
    edit(a, held, title="Каталог анкеров 2026")
    bib = there(older, held)[1]["bib"]
    assert (bib["title"], bib["abstract"]) == ("Каталог анкеров 2026", ABSTRACT)
    assert own not in outgoing(a) and ABSTRACT not in outgoing(a)


def test_catalyst_and_a_program_write_to_an_older_server_under_the_name_of_the_member(older):
    a, server = older["a"], older["server"]
    mine, theirs = shared(older)
    let(a)
    link = linked(a.conn, theirs, mine)
    a.exchange()
    assert server.execute("SELECT agent FROM link WHERE id = %s", (link,)).fetchone() == (KEEPER,)

    def write(*new, **more):
        with rights.using(a.conn, rights.of(a.conn, a.agent, ("claude-code",))):
            return by_program(a, *new, **more)

    def records() -> int:
        return a.conn.execute("SELECT count(*) FROM atom").fetchone()[0]

    before = records()
    with pytest.raises(rights.CrystalReadOnly) as refused:   # a cloud crystal is only read until the person opens it
        write(doc("Насос"))
    assert "Settings → Apps → Claude Code → Crystals" in str(refused.value) and records() == before
    rights.choose(a.conn, a.agent, "claude-code", seen=rights.version(a.conn, a.agent), crystal=a.crystal,
                  mode="service")
    made = rid(write(doc("Насос")))
    a.exchange()
    write(records=[(made, 1, doc("Насос, правка"))])
    assert writers(older, made) == [f"{CLAUDE}.alex"] * 2
