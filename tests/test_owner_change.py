"""«Назначить владельцем» with the signature of the former owner (a20; the rules without a database — in
test_owner_chain.py): the change signed in the amemo of the owner leads every member on, and the new owner's address
counts for them; a change without a signature names who can still sign it, one former owner after another; the server
keeps no step but the owner's; nothing is signed for an id this amemo does not know itself; the last address of the
former owner outlives the hand-over."""
import json
import secrets
import uuid
from types import SimpleNamespace

import pytest

import contract
from amemo import about, api, keys, owner_chain, person_keys, sync, team
from test_crystal_moved import _bound, _connected, statement
from test_keyfile import window
from test_owner_chain import step
from test_person_keys import Who, replace
from test_service_write import V1, problem

pytest_plugins = ["test_team_service", "sync_support"]       # the fixtures kb, start and two

NEW, THIRD = "https://new.example.org", "https://third.example.org"


def _key() -> SimpleNamespace:
    secret = secrets.token_bytes(16)
    pair = keys.derive(secret, "identity")
    return SimpleNamespace(secret=secret, pair=pair, id=pair.id())


@pytest.fixture
def lab(two):
    """Alex owns the crystal, Bella is an administrator; each has a private key the server knows, and the amemo of
    each knows the id of the other and remembers Alex as the owner."""
    server, a, b = two["server"], two["a"], two["b"]
    alex, bella = _key(), _key()
    for me, key, other, known in ((a, alex, b, bella), (b, bella, a, alex)):
        me.key = key
        server.execute("UPDATE member SET role = 'admin' WHERE person = %s", (me.uid,))
        _bound(server, me.uid, me.crystal, key.pair)
        me.conn.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, NULL, %s, 'own', 'here'), "
                        "(%s, %s, %s, 'bound', 'server')", (me.uid, key.id, other.uid, me.crystal, known.id))
    about.set_owner(server, a.uid, actor=uuid.UUID(a.uid))
    for me in (a, b):
        me.exchange()
        assert remembered(me) == alex.id
    return SimpleNamespace(server=server, http=two["http"], a=a, b=b, crystal=a.crystal)


def remembered(me) -> str:
    """The owner this amemo follows: one id in the connection and in the crystal row."""
    (row,) = me.conn.execute("SELECT r.owner_id, c.mirror->>'owner_id' FROM remote r JOIN crystal c "
                             "ON c.id = r.crystal").fetchall()
    assert row[0] == row[1]
    return row[0]


def sign(lab, *, to=None) -> dict:
    """The press of Alex: Bella becomes the owner."""
    return api.crystal_owner_sign(lab.a.conn, lab.crystal, lab.b.uid, agent=lab.a.agent,
                                  to=to or lab.b.key.id, secret=lab.a.key.secret)


def logged(server, action: str) -> list:
    return [r[0] for r in server.execute("SELECT detail FROM access_log WHERE action = %s ORDER BY id", (action,))]


def refusal(call) -> str:
    with pytest.raises((about.AboutError, sync.SyncError)) as e:
        call()
    return e.value.code


def test_a_signed_change_leads_the_members_to_the_new_owner_and_to_their_address(lab):
    a, b = lab.a, lab.b
    assert api.crystal_owner_to(a.conn, lab.crystal, b.uid, agent=a.agent) == {"to": b.key.id}
    page = sign(lab)
    assert page["owner"]["uid"] == b.uid and page["owner_id"] == b.key.id == remembered(a)
    assert "handover" not in page and "owners" not in page
    assert logged(lab.server, "owner_change")[-1] == {"n": 1} and logged(lab.server, "owner_sign") == []
    b.exchange()
    assert remembered(b) == b.key.id
    # only the new owner signs an address now, and every member goes there
    assert refusal(lambda: about.moved_sign(a.conn, lab.crystal, NEW, a.key.secret)) == "not_owner"
    env = about.moved_sign(b.conn, lab.crystal, NEW, b.key.secret)
    about.moved_put(lab.server, env, actor=uuid.UUID(b.uid))
    for me in (a, b):
        me.exchange()
        assert about.moved(me.conn, lab.crystal)["url"] == NEW


def test_a_change_without_a_signature_names_who_can_sign_it_and_is_signed_later(lab):
    a, b, server = lab.a, lab.b, lab.server
    about.set_owner(server, b.uid, actor=uuid.UUID(b.uid))                    # in the browser of the server
    for me in (a, b):
        me.exchange()
        assert remembered(me) == a.key.id
    waits = about.kept(a.conn, lab.crystal)["handover"]
    assert (waits["uid"], waits["able"], waits["mine"], waits["to"]) == (a.uid, True, True, b.key.id)
    waits = about.kept(b.conn, lab.crystal)["handover"]
    assert (waits["able"], waits["mine"], waits["to"]) == (True, False, None)
    # nobody can sign when the former owner is no administrator any more
    server.execute("UPDATE member SET role = 'member' WHERE person = %s", (a.uid,))
    assert about.page(server)["handover"]["able"] is False
    server.execute("UPDATE member SET role = 'admin' WHERE person = %s", (a.uid,))
    changes = len(logged(server, "owner_change"))
    assert "handover" not in sign(lab)
    assert len(logged(server, "owner_change")) == changes and logged(server, "owner_sign") == [{"n": 1}]
    b.exchange()
    assert remembered(b) == b.key.id and "handover" not in about.kept(b.conn, lab.crystal)


def test_two_changes_without_a_signature_are_signed_one_after_another(lab):
    """Alex → Bella → Vera, nobody signed: the members of the first days remember Alex, so he signs first. The amemo
    of Bella never took her own key for the owner's, and yet she signs her step: some members remember her."""
    a, b, server, vera = lab.a, lab.b, lab.server, _key()
    uid = team.join(server, team.invite(server, role="member")["code"], name="Vera",
                    uid=str(uuid.uuid4()))["member"]["uid"]
    server.execute("UPDATE member SET role = 'admin' WHERE person = %s", (uid,))
    _bound(server, uid, lab.crystal, vera.pair)
    for one in (b.uid, uid):
        about.set_owner(server, one, actor=uuid.UUID(one))
    for me in (a, b):
        me.conn.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, %s, %s, 'bound', "
                        "'server')", (uid, lab.crystal, vera.id))
        me.exchange()
        assert remembered(me) == a.key.id

    def late(me) -> dict:
        return api.crystal_owner_sign(me.conn, lab.crystal, uid, agent=me.agent, to=vera.id, secret=me.key.secret)

    def waits(me) -> tuple:
        change = about.kept(me.conn, lab.crystal)["handover"]
        return change["uid"], change["able"], change["mine"], change["to"]
    assert waits(a) == (a.uid, True, True, vera.id) and waits(b) == (a.uid, True, False, None)
    assert refusal(lambda: late(b)) == "changed"                     # it is not her turn
    assert late(a)["handover"]["uid"] == b.uid
    b.exchange()
    assert remembered(b) == vera.id and waits(b) == (b.uid, True, True, vera.id)
    assert "handover" not in late(b) and logged(server, "owner_sign") == [{"n": 1}, {"n": 2}]
    steps = about.page(server)["owners"]
    for former in (a.key.id, b.key.id):
        assert owner_chain.follow(steps, owner_id=former, crystal=lab.crystal)[0] == vera.id


def test_the_server_keeps_no_step_but_the_owners_and_changes_nothing_on_a_refusal(lab):
    a, b, server = lab.a, lab.b, lab.server
    alex, bella, stranger, cid = a.key.pair, b.key.pair, _key().pair, str(lab.crystal)
    before = about.page(server)["hash"]
    for handover, code in ((step(stranger, bella, 1, crystal=cid), "not_owner"),
                           (step(bella, stranger, 1, crystal=cid), "not_owner"),
                           (step(stranger, bella, 1, crystal=cid, id_=alex.id()), "not_owner"),
                           (step(alex, stranger, 1, crystal=cid), "changed"),
                           (step(alex, bella, 1), "other_crystal"),
                           ({**step(alex, bella, 1, crystal=cid), "sig": keys.b64url(bytes(keys.SIG_SIZE))},
                            "bad_signature"),
                           ("signed", "bad_request"), ({}, "bad_request")):
        assert refusal(lambda: about.set_owner(server, b.uid, actor=uuid.UUID(a.uid), handover=handover)) == code
    assert about.page(server)["hash"] == before and "owners" not in about.page(server)
    assert server.execute("SELECT count(*) FROM crystal_owner_step").fetchone()[0] == 0
    about.set_owner(server, b.uid, actor=uuid.UUID(a.uid), handover=step(alex, bella, 1, crystal=cid))
    # the number is taken, and the owner of before signs nothing any more
    assert refusal(lambda: about.set_owner(server, a.uid, actor=uuid.UUID(b.uid),
                                           handover=step(bella, alex, 1, crystal=cid))) == "changed"
    assert refusal(lambda: about.set_owner(server, a.uid, actor=uuid.UUID(a.uid),
                                           handover=step(alex, bella, 2, crystal=cid))) == "not_owner"
    assert about.page(server)["owner"]["uid"] == b.uid and len(about.page(server)["owners"]) == 1
    assert "owners" not in about.page(server, agent=True)


def test_nothing_is_signed_for_an_id_this_amemo_does_not_know(lab):
    """A seized server names its own key for Bella: the known id differs, and the press is refused before any
    signature. An older server names none and keeps no steps: the change goes as before."""
    a, b, other = lab.a, lab.b, _key()

    def ask():
        return api.crystal_owner_to(a.conn, lab.crystal, b.uid, agent=a.agent)
    lab.server.execute("INSERT INTO key_public (id, set, public) VALUES (%s, %s, %s)",
                       (other.id, keys.SET, other.pair.public()))
    lab.server.execute("UPDATE person_key SET id = %s WHERE person = %s", (other.id, b.uid))
    assert refusal(ask) == refusal(lambda: sign(lab)) == refusal(lambda: sign(lab, to=other.id)) == "changed"
    assert ("PUT", "/api/v1/about/owner") not in a.transport.calls

    def older(method, path, answer):
        if not path.startswith("/api/v1/team/members"):
            return answer
        listed = [{k: v for k, v in m.items() if k != "id"} for m in answer.json()["members"]]
        return sync.Answer(200, json.dumps({"members": listed}).encode(), "application/json")
    a.transport.rewrite = older
    assert ask() == {"to": None}
    a.transport.rewrite = None
    a.conn.execute("UPDATE person_key SET state = 'replaced' WHERE state = 'own'")    # the key is on another computer
    assert ask() == {"to": None}


def test_nothing_is_signed_for_an_id_only_the_server_vouches_for(lab):
    """The seized server sends its own id for Bella in the exchange as well, so both words of it agree: her first id
    is known here, and only its signature under the replacement makes another one hers."""
    a, b, other = lab.a, lab.b, Who(61)

    def came(by: str) -> tuple:
        a.conn.execute("UPDATE person_key SET by = %s WHERE id = %s", (by, b.key.id))
        return person_keys.proven(a.conn, b.uid, lab.crystal)
    a.conn.execute("UPDATE person_key SET seen = seen - interval '1 hour' WHERE person = %s", (b.uid,))
    assert came("import") == came("server") == (b.key.id, True)      # in a bundle, and the server took it later
    person_keys.keep_public(lab.server, other.public())
    lab.server.execute("UPDATE person_key SET id = %s WHERE person = %s", (other.id, b.uid))

    def exchange(*more):
        statements = [other.person(b.uid), *more]
        person_keys.take_person_keys(a.conn, uuid.UUID(b.uid), lab.crystal, {
            "ids": [{"id": b.key.id, "state": "replaced"}, {"id": other.id, "state": "bound"}],
            "statements": statements, "public": {**other.public(), b.key.id: keys.b64url(b.key.pair.public())}})

    def ask():
        return api.crystal_owner_to(a.conn, lab.crystal, b.uid, agent=a.agent)
    exchange()
    assert came("import") == came("server") == (other.id, False)
    assert ask() == {"to": None, "new": other.id}                    # the window names it as new
    assert refusal(lambda: sign(lab, to=other.id)) == refusal(lambda: sign(lab)) == "changed"
    assert ("PUT", "/api/v1/about/owner") not in a.transport.calls
    exchange(replace(b.key, other, b.uid))
    assert ask() == {"to": other.id}


def test_the_last_address_of_the_former_owner_outlives_the_hand_over(lab):
    a, b = lab.a, lab.b
    env = about.moved_sign(a.conn, lab.crystal, NEW, a.key.secret)
    about.moved_put(lab.server, env, actor=uuid.UUID(a.uid))
    sign(lab)                                                        # Bella has not seen the address yet
    b.exchange()
    assert remembered(b) == b.key.id and about.moved(b.conn, lab.crystal)["url"] == NEW
    # GET /about/moved and the text under «Заявление» carry the steps for those who still remember Alex
    seen = contract.check(lab.http.get(f"{V1}/about/moved"), "/about/moved", "get")
    assert len(seen["owners"]) == 1 and seen["signed"] == env["signed"]
    later = about.moved_sign(b.conn, lab.crystal, THIRD, b.key.secret)
    text = about.statement_text(b.conn, lab.crystal, later)
    assert json.loads(text)["owners"] == seen["owners"] and len(text) <= about.MOVED_MAX * 7
    about.moved_put(lab.server, later, actor=uuid.UUID(b.uid))
    a.exchange()
    assert about.moved(a.conn, lab.crystal)["url"] == THIRD          # the newest statement of the newest owner


# --- the amemo of one member, no server ---

def test_a_pasted_statement_of_the_new_owner_brings_the_steps_to_them(kb):
    alex, bella, stranger = _key(), _key(), _key()
    lab, _ = _connected(kb, alex.id)
    me = SimpleNamespace(conn=kb)
    kb.execute("UPDATE remote SET sync_state = 'offline' WHERE crystal = %s", (lab,))
    steps = [step(alex.pair, bella.pair, 2, crystal=str(lab))]

    def look(env, **more):
        return about.moved_look(kb, lab, statement=json.dumps({**env, **more}))
    theirs = statement(bella.pair, crystal=lab, n=3)
    assert refusal(lambda: look(theirs)) == "not_owner"
    assert refusal(lambda: look(statement(stranger.pair, crystal=lab), owners=steps)) == "not_owner"
    assert remembered(me) == alex.id                                 # a refused text leaves nothing behind
    assert look(theirs, owners=steps)["url"] == NEW and remembered(me) == bella.id
    # the former owner has signed the hand-over: a greater number of theirs leads nobody away
    assert refusal(lambda: look(statement(alex.pair, crystal=lab, url=THIRD, n=9), owners=steps)) == "not_owner"
    assert about.moved(kb, lab)["url"] == NEW


def test_a_new_member_meets_the_present_owner_and_the_address_left_by_the_former_one(kb):
    alex, bella = _key(), _key()
    lab, _ = _connected(kb)
    left = statement(alex.pair, crystal=lab, n=1)
    page = {"hash": "h", "owner": {"uid": str(uuid.uuid4()), "name": "Bella", "id": bella.id}, "moved": left,
            "owners": [step(alex.pair, bella.pair, 2, crystal=str(lab), moved=left)]}
    about.store(kb, lab, page)
    assert remembered(SimpleNamespace(conn=kb)) == bella.id and about.moved(kb, lab)["url"] == NEW
    # a page never replaces the remembered owner without a step
    about.store(kb, lab, {**page, "owner": {**page["owner"], "id": alex.id}, "owners": []})
    assert remembered(SimpleNamespace(conn=kb)) == bella.id
    # nor does a page of nonsense, and it still opens
    about.store(kb, lab, {**page, "owner": "x", "owners": 7, "handover": {"uid": "x", "able": True}})
    assert about.kept(kb, lab)["handover"]["to"] is None and about.kept(kb, lab)["owner_id"] == bella.id


# --- the addresses of the own service ---

def test_the_change_is_signed_only_in_a_window_of_its_own(start, kb, monkeypatch):
    person, at = start(person=True), f"{V1}/crystals/{uuid.uuid4()}/about/owner"
    contracted = "/crystals/{id}/about/owner"
    uid, to = str(uuid.uuid4()), _key().id
    monkeypatch.setattr(api, "crystal_owner_to", lambda *args, **more: {"to": to})

    def ask():
        return contract.check(person.get(at, params={"uid": uid}), contracted, "get")["to"]
    # no key on this computer: nothing to sign, and no server is asked
    assert ask() is None
    assert person.post(f"{V1}/identity/make").status_code == 200
    assert ask() == to
    body = {"uid": uid, "to": to, "window": window(person, "moved")}
    problem(person.post(at, json=body), 403, "window", contracted, "post")
    # a plain browser without the code would only be refused, so the change goes without a signature
    del person.headers["X-Amemo-Door"]
    problem(person.post(at, json=body), 403, "door", contracted, "post")
    assert ask() is None
