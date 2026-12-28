"""The fields of a document card that never leave a computer (literature 10.3, cards.home) and the edits that come to
the server from the copies: an abstract or a note written on the server's own page stays when a member edits the title
from a copy, goes only when that member took it out, and an older server that would erase it gets no such edit. The
tests with the base run only in CI; the ones without it are in test_cards_wire."""
import uuid

import pytest

from amemo import api, cards, records, sync, sync_docs, text_signatures
from amemo.ids import uuid7
from amemo.versions.errors import VersionError
from sync_support import outgoing, publish
from test_card_sync import _card_and_note, _cards_of_work, _person_edit, _send_cards
from test_cards_exchange import card_payload
from test_service_write import V1
from test_sync_server import body as push_body
from test_team_service import ORIGIN, auth

pytest_plugins = ["test_team_service", "sync_support", "test_text_signatures"]

ABSTRACT, NOTE = "Аннотация, написанная на странице сервера", "Стоит в шкафу 3"


def there(two, card_id, n: int | None = None) -> tuple[int, dict]:
    """(number, text) of a card on the server: the current one or revision n."""
    if n is None:
        return two["server"].execute("SELECT n, payload FROM atom_current WHERE atom_id = %s", (card_id,)).fetchone()
    return two["server"].execute("SELECT n, payload FROM atom_revision WHERE atom_id = %s AND n = %s",
                                 (card_id, n)).fetchone()


def written(body: dict, out=(), **bib) -> dict:
    """The card as a window saves it: whole, without the origins — the service writes them."""
    kept = {k: v for k, v in body["bib"].items() if k not in out}
    return {**{k: v for k, v in body.items() if k != "bib_by"}, "bib": {**kept, **bib}}


def proposal(card_id, base: int, payload: dict, **extra) -> dict:
    return {"target": "atom", "record_id": str(card_id), "base_revision": base, "payload": payload, **extra}


def page(two, card_id, base: int | None = None, out=(), **bib) -> None:
    """The administrator saves the card on the server's own page: a browser names the page a request comes from."""
    n, body = there(two, card_id, base)
    got = two["http"].post(f"{V1}/submit", json={"proposals": [proposal(card_id, n, written(body, out, **bib))]},
                           headers=auth(two["world"], "admin", **ORIGIN))
    assert got.status_code == 200, got.text


def edit(member, card_id, out=(), **bib) -> dict:
    """The member saves the card in the window of their own amemo, from the text of the copy."""
    n, body = member.conn.execute("SELECT n, payload FROM atom_current WHERE atom_id = %s", (card_id,)).fetchone()
    return member.write(records=[(card_id, n, written(body, out, **bib))])


def submitted(member) -> list[dict]:
    return [p for s in member.transport.sent if s["path"].endswith("/submit") for p in s["json"]["proposals"]]


def older(monkeypatch) -> None:
    """The server as 0.1.0a19: it does not name card_home."""
    monkeypatch.setattr(sync_docs, "FEATURES", tuple(f for f in sync_docs.FEATURES if f != "card_home"))


@pytest.fixture
def held(two):
    """A card of the cloud crystal (n = 2 on the server): Alex wrote it in the copy, the administrator added an
    abstract and a note on the server's own page."""
    card_id = two["a"].write(card_payload())["records"][0]["record_id"]
    two["a"].exchange()
    page(two, card_id, abstract=ABSTRACT, note=NOTE)
    two["a"].exchange()
    return card_id


# --- the server fills in, a removal travels as a name ---

def test_an_edit_from_a_copy_keeps_the_fields_it_never_sends_and_takes_out_only_the_named(two, held):
    a = two["a"]
    edit(a, held, title="Отчёт о кронштейнах")
    bib = there(two, held)[1]["bib"]
    assert (bib["title"], bib["abstract"], bib["note"]) == ("Отчёт о кронштейнах", ABSTRACT, NOTE)
    a.exchange()
    edit(a, held, out=("abstract",))
    bib = there(two, held)[1]["bib"]
    assert "abstract" not in bib and (bib["title"], bib["note"]) == ("Отчёт о кронштейнах", NOTE)
    first, second = submitted(a)
    assert "home_removed" not in first and second["home_removed"] == ["abstract"]
    assert ABSTRACT not in outgoing(a) and NOTE not in outgoing(a)                  # names travel, never a value


def test_a_member_on_an_older_amemo_takes_nothing_out_and_the_page_of_the_server_does(two, held):
    n, body = there(two, held)
    sent = cards.wire(written(body, title="Отчёт о кронштейнах"))
    assert "abstract" not in sent["bib"]
    got = two["a"].transport.request("POST", f"{V1}/submit", json_body={"proposals": [proposal(held, n, sent)]})
    assert got.status == 200, got.body
    bib = there(two, held)[1]["bib"]
    assert (bib["title"], bib["abstract"], bib["note"]) == ("Отчёт о кронштейнах", ABSTRACT, NOTE)
    page(two, held, out=("note",))                                  # the page shows every field: absent is taken out
    bib = there(two, held)[1]["bib"]
    assert "note" not in bib and bib["abstract"] == ABSTRACT


def test_a_text_brought_back_from_a_copy_is_the_one_it_was(two, held):
    a = two["a"]
    page(two, held, out=("abstract", "note"), title="Отчёт о кронштейнах")
    a.exchange()
    was = a.conn.execute("SELECT payload FROM atom_revision WHERE atom_id = %s AND n = 2", (held,)).fetchone()[0]
    api.submit(a.conn, a.store, a.docs, agent=a.agent, crystal=str(a.crystal),
               proposals=[proposal(held, 3, was, restore_revision=2)])
    assert there(two, held) == (4, there(two, held, 2)[1])


# --- a server of 0.1.0a19 would erase them: nothing leaves ---

def test_an_older_server_gets_no_edit_that_would_erase_the_fields(two, held, monkeypatch):
    a = two["a"]
    plain = a.write(card_payload(title="Каталог анкеров"))["records"][0]["record_id"]
    older(monkeypatch)
    a.exchange()
    before = there(two, held)
    with pytest.raises(sync.SyncError) as refused:
        edit(a, held, title="Отчёт о кронштейнах")
    assert refused.value.code == "card_home_old" and ABSTRACT not in str(refused.value)
    assert there(two, held) == before and submitted(a) == []
    edit(a, plain, title="Каталог анкеров 2026")                    # nothing to lose: the edit leaves as before
    assert there(two, plain)[1]["bib"]["title"] == "Каталог анкеров 2026"


def test_an_older_server_is_not_asked_to_accept_a_text_that_would_erase_them(two, held, monkeypatch):
    a = two["a"]
    page(two, held, title="Отчёт о кронштейнах")
    page(two, held, base=2, out=("abstract", "note"), edition="2")  # begun from n = 2: waits for a decision
    a.exchange()
    item = a.conn.execute("SELECT id FROM review_item WHERE record_id = %s AND reason = 'divergence' "
                          "AND state = 'queued'", (held,)).fetchone()[0]
    before = there(two, held)
    older(monkeypatch)
    a.exchange()
    with pytest.raises(sync.SyncError) as refused:
        api.review_resolve(a.conn, item, agent=a.agent, outcome="confirmed", store=a.store)
    assert refused.value.code == "card_home_old" and there(two, held) == before


# --- the road of the exchange: a pushed edit, a lost revision, own cards ---

def test_a_pushed_edit_says_what_becomes_of_the_fields_or_is_refused(two, held):
    def push(title, reason=None, **extra) -> dict:
        n, body = there(two, held)
        one = {"id": str(held), "revision": str(uuid7()), "n": n + 1, "base": n,
               "payload": cards.wire(written(body, title=title)), **extra}
        unit = {"id": str(uuid7()), "reason": reason, "records": [one], "links": []}
        got = two["http"].post(f"{V1}/sync/push", json={**push_body(two["server"], unit), "features": ["cards"]},
                               headers=auth(two["world"], "member"))
        assert got.status_code == 200, got.text
        return got.json()["units"][0]

    # a lost revision 0.1.0a19 sends again: refused, and that client sends the text as an edit (POST /submit)
    refused = push("Первое")
    assert refused["state"] == "rejected" and refused["report"]["issues"][0]["code"] == "card_home"
    assert ABSTRACT not in str(refused)
    for title, extra in (("Второе", {"reason": sync_docs.CARD_REASON}), ("Третье", {"home_removed": []})):
        assert push(title, **extra)["state"] == "accepted"
        bib = there(two, held)[1]["bib"]
        assert (bib["title"], bib["abstract"], bib["note"]) == (title, ABSTRACT, NOTE)
    assert push("Четвёртое", home_removed=["note"])["state"] == "accepted"
    bib = there(two, held)[1]["bib"]
    assert "note" not in bib and bib["abstract"] == ABSTRACT


def test_a_card_text_the_server_lost_comes_back_whole(two, held):
    a = two["a"]
    body = a.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (held,)).fetchone()[0]
    kept = {k: v for k, v in body["bib"].items() if k != "note"}
    with sync.applying(a.conn, a.crystal):
        lost = records.commit(a.conn, [records.Item(
            "atom", {**body, "bib": {**kept, "title": "Потеряно сервером"}}, uuid.UUID(str(held)), checkpoint=True)],
            agent=a.agent).revisions[0].revision_id
        a.conn.execute("INSERT INTO sync_known (ref, remote, kind, confirmed) SELECT %s, id, 'revision', false "
                       "FROM remote", (lost,))
    done = sync.resend_lost(a.conn, a.name, agent=a.agent, transport=a.transport)
    assert done["resent"] == [f"atm:{held}"] and done["failed"] == []
    bib = there(two, held)[1]["bib"]
    assert (bib["title"], bib["abstract"]) == ("Потеряно сервером", ABSTRACT) and "note" not in bib
    # the same revision under its own id: the copy is whole again
    assert two["server"].execute("SELECT 1 FROM atom_revision WHERE id = %s", (lost,)).fetchone() is not None
    assert sync.summary(a.conn, a.crystal)["lost"] == 0 and sync.get(a.conn, a.name).state == "in_sync"
    assert ABSTRACT not in outgoing(a)


def test_own_cards_leave_the_fields_of_the_cloud_card_and_wait_for_an_older_server(two, monkeypatch):
    a, server = two["a"], two["server"]
    mine, note = _card_and_note(a)
    publish(a, [note])
    a.exchange()
    [cloud] = _cards_of_work(server)
    page(two, cloud, abstract=ABSTRACT)
    a.exchange()
    _person_edit(a, mine, volume="12")
    with monkeypatch.context() as patched:
        older(patched)
        with pytest.raises(VersionError) as refused:
            _send_cards(a)
        assert refused.value.code == "card_home_old" and "volume" not in there(two, cloud)[1]["bib"]
    assert _send_cards(a)["done"] == 1
    bib = there(two, cloud)[1]["bib"]
    assert (bib["volume"], bib["abstract"]) == ("12", ABSTRACT)


# --- the signature covers what left, and only that ---

def test_a_signature_stands_beside_filled_fields_and_not_beside_words_nobody_wrote(signing, monkeypatch):
    two = signing
    a, b, server = two["a"], two["b"], two["server"]
    mine, note = _card_and_note(a)
    publish(a, [note])
    a.exchange()
    [cloud] = _cards_of_work(server)
    page(two, cloud, abstract=ABSTRACT)
    a.exchange()

    def sent(volume: str) -> tuple[str, bool | None, dict | None]:
        """Alex sends the changed card; the revision on the server, and how Bella's copy reads its signature."""
        _person_edit(a, mine, volume=volume)
        assert _send_cards(a)["done"] == 1
        b.exchange()
        revision = str(server.execute("SELECT id FROM atom_current WHERE atom_id = %s", (cloud,)).fetchone()[0])
        [(here, fits)] = b.conn.execute(
            "SELECT s.revision, s.fits FROM revision_signature s JOIN atom_revision r ON r.id = s.revision "
            "WHERE coalesce(r.origin, r.id) = %s AND s.role <> 'none'", (revision,)).fetchall()
        return revision, fits, text_signatures.check(b.conn, here)

    revision, fits, mark = sent("12")
    assert there(two, cloud)[1]["bib"]["abstract"] == ABSTRACT and fits is True and mark is None

    # a copy of 0.1.0a19 reads the signature over the whole text: it gets none instead of a false «not confirmed»
    def signed(features: str) -> bool:
        got = two["http"].get(f"{V1}/sync/changes", params={"features": features},
                              headers=auth(two["world"], "reader")).json()
        [doc] = [d for d in got["documents"] if d["type"] == "revision" and d["id"] == revision]
        return bool(doc.get("signatures"))
    assert signed("cards,files_optional,card_home") and not signed("cards,files_optional")

    real = cards.filled

    def forged(base, body, removed=()):
        whole = real(base, body, removed)
        return {**whole, "bib": {**whole["bib"], "note": "Этого Алекс не писал"}}
    monkeypatch.setattr(cards, "filled", forged)
    _, fits, mark = sent("13")
    assert fits is False and mark["why"] == "bad"


def test_a_card_edit_the_person_typed_is_signed_as_the_server_stores_it(signing):
    two = signing
    a, b = two["a"], two["b"]
    card_id = a.write(card_payload())["records"][0]["record_id"]
    a.exchange()
    for n, title in ((2, "Отчёт о кронштейнах"), (3, "Отчёт о кронштейнах, часть 2")):
        base, body = a.conn.execute("SELECT n, payload FROM atom_current WHERE atom_id = %s", (card_id,)).fetchone()
        api.submit(a.conn, a.store, a.docs, agent=a.agent, crystal=str(a.crystal), typed=True,
                   proposals=[proposal(card_id, base, written(body, title=title))])
        # the name and the origins the server writes are in the version key: they left with the edit, and were signed
        now, stored = there(two, card_id)
        assert now == n and stored["bib_by"]["title"] == a.agent and title in stored["label"]["ru"]
        assert two["server"].execute("SELECT s.role FROM revision_signature s JOIN atom_current c ON c.id = s.revision "
                                     "WHERE c.atom_id = %s", (card_id,)).fetchall() == [("author",)]
    b.exchange()
    seen = b.conn.execute("SELECT r.id, s.role, s.fits FROM atom_revision r JOIN revision_signature s "
                          "ON s.revision = r.id WHERE r.atom_id = %s AND r.n > 1 ORDER BY r.n", (card_id,)).fetchall()
    assert [row[1:] for row in seen] == [("author", True)] * 2
    assert [text_signatures.check(b.conn, row[0]) for row in seen] == [None, None]
