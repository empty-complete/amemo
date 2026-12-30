"""The fields of a document card that never leave a computer (literature 10.3, cards.home) and the edits that come to
the server from the copies: an abstract or a note written on the server's own page stays when a member edits the title
from a copy, goes only when that member took it out, and an older server that would erase it gets no such edit. The
tests with the base run only in CI; the ones without it are in test_cards_wire."""
import uuid

import pytest

from amemo import api, cards, records, sync, sync_docs, text_signatures
from amemo.ids import uuid7
from amemo.versions.errors import VersionError
from sync_support import doc, outgoing, publish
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


# --- typed in a new card here: the server never has them, the page of this copy does ---

def test_an_abstract_typed_in_a_new_card_stays_on_its_page_until_the_person_takes_it_out(two, monkeypatch):
    a, own = two["a"], "Аннотация, набранная в копии"
    card_id = a.write(card_payload(abstract=own))["records"][0]["record_id"]
    a.exchange()
    assert "abstract" not in there(two, card_id)[1]["bib"]

    def seen() -> dict:
        bib = a.conn.execute("SELECT payload->'bib' FROM atom_current WHERE atom_id = %s", (card_id,)).fetchone()[0]
        return {name: bib.get(name) for name in ("title", "abstract", "note")}

    page(two, card_id, title="Отчёт о кронштейнах", note=NOTE)      # n = 2: a text that knows nothing of it
    a.exchange()
    assert seen() == {"title": "Отчёт о кронштейнах", "abstract": own, "note": NOTE}
    edit(a, card_id, title="Отчёт")                                 # n = 3, from this copy
    assert seen() == {"title": "Отчёт", "abstract": own, "note": NOTE}
    page(two, card_id, out=("note",))                               # n = 4: what the server had goes here as well
    a.exchange()
    assert seen() == {"title": "Отчёт", "abstract": own, "note": None}

    # n = 5: taken out here, and the exchange beside brings the new text before the answer to the edit is read
    real = sync.forward

    def beside(conn, remote, method, path, *args, **more):
        done = real(conn, remote, method, path, *args, **more)
        if path.endswith("/submit"):
            a.exchange()
        return done
    with monkeypatch.context() as patched:
        patched.setattr(sync, "forward", beside)
        edit(a, card_id, out=("abstract",))
    assert there(two, card_id)[0] == 5 and seen()["abstract"] is None
    page(two, card_id, title="Отчёт, часть 2")
    a.exchange()
    assert seen() == {"title": "Отчёт, часть 2", "abstract": None, "note": None}

    was = a.conn.execute("SELECT payload FROM atom_revision WHERE atom_id = %s AND n = 2", (card_id,)).fetchone()[0]
    api.submit(a.conn, a.store, a.docs, agent=a.agent, crystal=str(a.crystal),
               proposals=[proposal(card_id, 6, was, restore_revision=2)])
    assert seen() == {"title": "Отчёт о кронштейнах", "abstract": own, "note": NOTE}
    assert own not in outgoing(a) and all("home_removed" not in p for p in submitted(a))


def test_an_abstract_of_the_server_stands_over_the_own_one_only_while_it_is_there(two):
    a, own = two["a"], "Аннотация, набранная в копии"
    card_id = a.write(card_payload(abstract=own))["records"][0]["record_id"]
    a.exchange()

    def seen() -> str | None:
        return a.conn.execute("SELECT payload->'bib'->>'abstract' FROM atom_current WHERE atom_id = %s",
                              (card_id,)).fetchone()[0]

    page(two, card_id, abstract=ABSTRACT)
    a.exchange()
    assert seen() == ABSTRACT
    edit(a, card_id, title="Отчёт о кронштейнах")                   # an edit from here takes neither of them out
    assert seen() == ABSTRACT and all("home_removed" not in p for p in submitted(a))
    page(two, card_id, out=("abstract",))
    a.exchange()
    assert seen() == own

    a.transport.cut = True                                          # an edit that never arrived leaves no trace
    with pytest.raises(sync.SyncError):
        edit(a, card_id, out=("abstract",))
    a.transport.cut = False
    assert a.conn.execute("SELECT value ? 'next' FROM meta WHERE key = 'card_home:' || %s::text",
                          (card_id,)).fetchone() == (False,)
    assert seen() == own and own not in outgoing(a)


def test_turning_the_copy_off_keeps_a_card_with_an_abstract_no_server_has(two):
    a, own = two["a"], "Аннотация, набранная в копии"
    kept, _ = (a.write(card_payload(title=title, **more))["records"][0]["record_id"] for title, more in (
        ("Отчёт о кронштейнах", {"abstract": own}), ("Каталог анкеров", {})))
    a.exchange()
    page(two, kept, note=NOTE)
    a.exchange()
    plan = sync.plan(a.conn, a.name, "disable")
    assert (plan["only_here"], plan["removed"]) == (1, plan["records"] - 1)
    sync.disable(a.conn, a.name, confirm=True, agent=a.agent)
    left = a.conn.execute("SELECT c.atom_id::text, c.payload->'bib'->>'abstract' FROM atom_current c JOIN atom a "
                          "ON a.id = c.atom_id WHERE a.crystal = %s", (a.crystal,)).fetchall()
    assert left == [(kept, own)]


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


def test_a_lost_card_text_with_an_abstract_of_this_copy_comes_back_under_its_id(two):
    a, own = two["a"], "Аннотация, набранная в копии"
    card_id = uuid.UUID(a.write(card_payload(abstract=own))["records"][0]["record_id"])
    a.exchange()
    page(two, card_id, note=NOTE)
    a.exchange()
    body = a.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (card_id,)).fetchone()[0]
    with sync.applying(a.conn, a.crystal):
        lost = records.commit(a.conn, [records.Item(
            "atom", {**body, "bib": {**body["bib"], "title": "Потеряно сервером"}}, card_id, checkpoint=True)],
            agent=a.agent).revisions[0].revision_id
        a.conn.execute("INSERT INTO sync_known (ref, remote, kind, confirmed) SELECT %s, id, 'revision', false "
                       "FROM remote", (lost,))
        sync._say_own_home(a.conn, card_id, lost, {"abstract": str(lost)})
    assert sync.resend_lost(a.conn, a.name, agent=a.agent, transport=a.transport)["failed"] == []
    bib = there(two, card_id)[1]["bib"]
    assert (bib["title"], bib["note"]) == ("Потеряно сервером", NOTE) and "abstract" not in bib
    here = a.conn.execute("SELECT id, payload->'bib'->>'abstract' FROM atom_current WHERE atom_id = %s",
                          (card_id,)).fetchone()
    assert here == (lost, own) and sync.get(a.conn, a.name).state == "in_sync"


def test_a_lost_version_of_a_card_goes_again_as_a_version_and_takes_no_field_out(two, held, monkeypatch):
    from test_sync_recheck import _lost_waiting
    a = two["a"]
    base, body = a.conn.execute("SELECT id, payload FROM atom_current WHERE atom_id = %s", (held,)).fetchone()
    _lost_waiting(a, uuid.UUID(str(held)), cards.wire(written(body, title="Моя версия")),
                  proposal=True, base_revision=2, base_revision_id=str(base))
    page(two, held, edition="2")                                    # the server has moved on
    with monkeypatch.context() as patched:
        older(patched)                                              # accepting the version there would erase them
        done = sync.resend_lost(a.conn, a.name, agent=a.agent, transport=a.transport)
        assert done["resent"] == [] and [f["code"] for f in done["failed"]] == ["card_home_old"]
    done = sync.resend_lost(a.conn, a.name, agent=a.agent, transport=a.transport)
    assert (done["resent"], done["skipped"], done["failed"]) == ([f"atm:{held}"], [], [])
    [(details,)] = two["server"].execute("SELECT details FROM review_item WHERE record_id = %s "
                                         "AND reason = 'divergence'", (held,)).fetchall()
    # a version, not an edit whose text says that the abstract and the note were taken out (review._whole)
    assert details["proposal"] is True and details["base_revision"] == 2 and "card_whole" not in details


def test_a_lost_card_a_program_made_of_a_checked_record_waits_again_with_its_origins(two):
    from amemo.cite import citekeys
    from test_sync_recheck import _lost_revision, _texts, rid
    a, server = two["a"], two["server"]
    record_id, last = rid(a.write(doc("Отчёт"))), rid(a.write(doc("Последняя")))
    a.exchange()
    bib = card_payload()["bib"]                                     # as the server wrote it: origins and a cite key
    _lost_revision(a, record_id, cards.named({**doc("Отчёт"), "bib": {**bib, "citation-key": citekeys.make(bib, ())},
                                              "bib_by": dict.fromkeys(bib, "agent")}, None), agent="model:claude")
    _lost_revision(a, last, "Последняя, правка")
    assert a.conn.execute("SELECT status FROM atom WHERE id = %s", (record_id,)).fetchone()[0] == "verified"
    done = sync.resend_lost(a.conn, a.name, agent=a.agent, transport=a.transport)
    assert (set(done["resent"]), done["failed"]) == ({f"atm:{record_id}", f"atm:{last}"}, [])
    assert _texts(server, record_id) == _texts(a.conn, record_id) == [("Отчёт", "none"), (bib["title"], "pending")]
    assert server.execute("SELECT status FROM atom WHERE id = %s", (record_id,)).fetchone()[0] == "verified"
    assert sync.summary(a.conn, a.crystal)["lost"] == 0


def test_a_lost_text_of_a_program_never_brings_the_mark_of_a_person_to_a_card(two):
    from test_sync_recheck import _lost_revision, rid
    a, server = two["a"], two["server"]
    card_id, last = rid(a.write(card_payload())), rid(a.write(doc("Последняя")))
    a.exchange()

    def lose(edition: str) -> uuid.UUID:
        """A person marked the card as right, and the server lost the words of a program after them."""
        records.set_status(server, "atom", card_id, "verified", agent="person:anna")
        a.exchange()
        body = a.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (card_id,)).fetchone()[0]
        _lost_revision(a, last, f"Последняя, правка {edition}")
        return _lost_revision(a, card_id, {**body, "bib": {**body["bib"], "edition": edition}}, agent="model:claude")

    def states() -> list[str]:
        return [conn.execute("SELECT status FROM atom WHERE id = %s", (card_id,)).fetchone()[0]
                for conn in (server, a.conn)]

    lost = lose("2")
    assert states() == ["verified", "verified"]
    done = sync.resend_lost(a.conn, a.name, agent=a.agent, transport=a.transport)
    assert (set(done["resent"]), done["failed"]) == ({f"atm:{card_id}", f"atm:{last}"}, [])
    assert server.execute("SELECT id FROM atom_current WHERE atom_id = %s", (card_id,)).fetchone()[0] == lost
    assert states() == ["auto_verified", "auto_verified"]           # nobody checked these words: a draft again

    lost = lose("3")
    page(two, card_id, publisher="Стройиздат")                      # the server has moved on: only an edit can go
    done = sync.resend_lost(a.conn, a.name, agent=a.agent, transport=a.transport)
    assert [(f["ref"], f["code"]) for f in done["failed"]] == [(f"atm:{card_id}", "check_rejected")]
    assert done["resent"] == [f"atm:{last}"]
    assert a.conn.execute("SELECT 1 FROM atom_revision WHERE id = %s", (lost,)).fetchone() is not None
    assert states()[0] == "verified" and there(two, card_id)[1]["bib"].get("edition") == "2"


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


def test_a_card_edit_the_person_typed_is_signed_as_the_server_stores_it(signing, monkeypatch):
    two = signing
    a, b = two["a"], two["b"]
    card_id = a.write(card_payload(abstract="Аннотация, набранная в копии"))["records"][0]["record_id"]
    a.exchange()

    def typed(title: str) -> dict:
        """Alex types a new title in the window: the text on the server, its signature there is of an author."""
        n, body = a.conn.execute("SELECT n, payload FROM atom_current WHERE atom_id = %s", (card_id,)).fetchone()
        api.submit(a.conn, a.store, a.docs, agent=a.agent, crystal=str(a.crystal), typed=True,
                   proposals=[proposal(card_id, n, written(body, title=title))])
        now, stored = there(two, card_id)
        assert now == n + 1 and two["server"].execute(
            "SELECT s.role FROM revision_signature s JOIN atom_current c ON c.id = s.revision WHERE c.atom_id = %s",
            (card_id,)).fetchall() == [("author",)]
        return stored

    def read(member) -> tuple[bool | None, dict | None]:
        """How the copy of this member reads the signature of the current text."""
        member.exchange()
        [(revision, fits)] = member.conn.execute(
            "SELECT s.revision, s.fits FROM revision_signature s JOIN atom_current c ON c.id = s.revision "
            "WHERE c.atom_id = %s AND s.role <> 'none'", (card_id,)).fetchall()
        return fits, text_signatures.check(member.conn, revision)

    # the name and the origins the server writes are in the version key: they left with the edit, and were signed
    stored = typed("Отчёт о кронштейнах")
    assert stored["bib_by"]["title"] == a.agent and "Отчёт о кронштейнах" in stored["label"]["ru"]
    typed("Отчёт о кронштейнах, часть 2")
    assert read(b) == (True, None) and read(a) == (True, None)

    real = cards.filled                                   # the abstract of this copy hides no word the server adds
    monkeypatch.setattr(cards, "filled", lambda *x: {
        **(whole := real(*x)), "bib": {**whole["bib"], "note": "Этого Алекс не писал"}})
    typed("Отчёт о кронштейнах, часть 3")
    assert read(a)[0] is False and read(b)[0] is False
