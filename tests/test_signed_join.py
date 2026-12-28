"""Доказательство рядом с кодом приглашения и в заявке (keys-access-4; «Доступ», «Состояния uid», «Доказательство»,
«Заявки»): id, принятый здесь, впускает автора и исключённого по обычному приглашению и ставит в заявку «Анна · автор
128 записей»; доказательство держится этого сервера, кристалла, кода, ссылки и минуты; id, который здесь не принят,
не меняет ничего; без доказательства, у прежнего сервера и у прежнего клиента всё идёт как прежде."""
import json
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from amemo import about, asks, ids, key_join, keyfile, keys, person_keys, remote, sync, sync_docs, team
from sync_support import connect
from test_key_join import _NoRows
from test_person_keys import AT, Who, present, state_of
from test_team_crystal_ui import _through
from test_team_service import PUBLIC_URL

pytest_plugins = ["test_team_service", "sync_support"]

SERVER = "https://team.example"


def _proof(kb, uid, who: Who, code: str, *, link=None, server=SERVER, crystal=None, at=None, n=0, vouch=True,
           **fields) -> dict:
    """What the own amemo of this person sends beside the code (link — in a request by this crystal link)."""
    c = who.computer(n)
    claim = {"what": "join", "at": at or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
             "server": server, "crystal": str(crystal or sync_docs.team_crystal(kb)), "uid": str(uid),
             "id": who.id, "key": c.id(), "code": team.digest(code),
             **({"link": team.digest(link)} if link is not None else {}), **fields}
    claim = {k: v for k, v in claim.items() if v is not None}
    return {"join": keys.sign_claim(c, claim), "keys": [who.person(uid, n), *([who.vouch(n)] if vouch else [])],
            "public": who.public()}


def _join(kb, code: str, uid, proof=None, *, name="Анна", server=SERVER) -> dict:
    return team.join(kb, code, name=name, uid=str(uid), proof=proof, server=server)


def _author(kb, seed: int, how: str = "invite") -> tuple[uuid.UUID, Who]:
    """A uid the server knows only as an author, with an id: how — invite makes it bound here, put leaves it waiting."""
    uid, who = ids.uuid7(), Who(seed)
    kb.execute("INSERT INTO person (uid, name) VALUES (%s, 'Ольга')", (uid,))
    present(kb, uid, who, how)
    return uid, who


def _admin(world) -> uuid.UUID:
    return uuid.UUID(world["admin"]["uid"])


def _rows(kb) -> list[dict]:
    return asks.listing(kb)["asks"]


# --- the join with a code ---

def test_an_author_signs_with_the_accepted_id_and_joins_by_an_ordinary_invitation(kb, world):
    olga, who = _author(kb, 51)
    code = team.invite(kb, role="member", actor=_admin(world))["code"]
    came = _join(kb, code, olga, _proof(kb, olga, who, code))
    assert came["member"]["uid"] == str(olga) and came["member"]["role"] == "member"
    entry = team.access_log(kb)["entries"][0]
    assert entry["action"] == "join" and entry["detail"]["as_author"] == 0 and entry["detail"]["id"] == who.id


@pytest.mark.parametrize("state", ["waiting", "import", "other"])
def test_an_id_that_is_not_accepted_here_proves_nothing(kb, world, state):
    """An id that waits, one of a bundle and one the server never saw: 409 and «Называет себя автором», as unsigned."""
    olga, who = _author(kb, 52, "put" if state == "waiting" else "invite")
    if state == "import":
        kb.execute("UPDATE person_key SET by = 'import' WHERE id = %s", (who.id,))
    signer = Who(53) if state == "other" else who
    code = team.invite(kb, role="member", actor=_admin(world))["code"]
    with pytest.raises(team.TeamError) as e:
        _join(kb, code, olga, _proof(kb, olga, signer, code))
    assert e.value.code == "identity_taken" and e.value.extra == {"reason": "known", "asked": True}
    (row,) = _rows(kb)
    assert (row["known"], row["proven"], row["role"]) == ("author", False, "member")


@pytest.mark.parametrize("change", ["unvouched", "cancelled here", "cancelled in the proof", "closed"])
def test_a_computer_the_id_does_not_hold_any_more_proves_nothing(kb, world, change):
    boris, who = world["member"], Who(54)
    present(kb, boris["uid"], who, "invite")
    n = 1 if change == "unvouched" else 0
    if change == "cancelled here":
        with kb.transaction():
            person_keys.apply_cancel(kb, uuid.UUID(boris["uid"]), who.cancel(0))
    if change == "closed":                                   # closed from another computer, then removed
        kb.execute("UPDATE access_token SET key = %s, revoked_at = now(), closed = true WHERE id = %s",
                   (who.computer(0).id(), boris["token_id"]))
    team.remove(kb, boris["uid"], actor=_admin(world))
    code = team.invite(kb, role="reader", actor=_admin(world))["code"]
    proof = _proof(kb, boris["uid"], who, code, n=n, vouch=change != "unvouched")
    if change == "cancelled in the proof":
        proof["keys"].append(who.cancel(0))
    with pytest.raises(team.TeamError) as e:
        _join(kb, code, boris["uid"], proof)
    assert e.value.code == "identity_taken" and _rows(kb)[0]["proven"] is False
    assert team.uid_state(kb, boris["uid"]) == "removed"


def test_a_removed_member_comes_back_only_by_an_invitation_made_after_the_removal(kb, world):
    boris, who, admin = world["member"], Who(55), _admin(world)
    present(kb, boris["uid"], who, "invite")
    early = team.invite(kb, role="reader", actor=admin)["code"]
    team.remove(kb, boris["uid"], actor=admin)
    with pytest.raises(team.TeamError) as e:                  # made before: the administrator decides
        _join(kb, early, boris["uid"], _proof(kb, boris["uid"], who, early), name="Борис")
    assert e.value.extra == {"reason": "known", "asked": True}
    (row,) = _rows(kb)
    assert (row["name"], row["known"], row["proven"], row["role"]) == ("Борис", "removed", True, "reader")

    later = team.invite(kb, role="reader", actor=admin)["code"]
    with pytest.raises(team.TeamError) as e:                  # the same invitation without a signature
        _join(kb, later, boris["uid"])
    assert e.value.code == "identity_taken" and team.uid_state(kb, boris["uid"]) == "removed"
    came = _join(kb, later, boris["uid"], _proof(kb, boris["uid"], who, later), name="Борис")
    assert (came["member"]["uid"], came["member"]["role"]) == (boris["uid"], "reader")
    assert team.uid_state(kb, boris["uid"]) == "member" and team.authenticate(kb, boris["token"]) is None
    detail = team.access_log(kb)["entries"][0]["detail"]
    assert detail["readmitted"]["role"] == "reader" and detail["id"] == who.id


def test_the_invitation_of_a_member_brings_no_removed_one_back(kb, world):
    boris, who, admin = world["member"], Who(56), _admin(world)
    present(kb, boris["uid"], who, "invite")
    team.remove(kb, boris["uid"], actor=admin)
    team.set_pass_on(kb, True, actor=admin)                   # «Приглашают: все»
    code = team.invite(kb, role="reader", actor=uuid.UUID(world["reader"]["uid"]))["code"]
    with pytest.raises(team.TeamError) as e:
        _join(kb, code, boris["uid"], _proof(kb, boris["uid"], who, code))
    assert e.value.code == "identity_taken" and team.uid_state(kb, boris["uid"]) == "removed"


@pytest.mark.parametrize("change", ["server", "crystal", "code", "link", "nonce", "person", "signature", "shape"])
def test_a_proof_for_something_else_is_refused_and_the_code_stays(kb, world, change):
    olga, who = _author(kb, 57)
    code = team.invite(kb, role="member", actor=_admin(world))["code"]
    signed = {"server": {"server": "https://other.example"}, "crystal": {"crystal": uuid.uuid4()},
              "link": {"link": "abcdefgh123"},
              "nonce": {"code": None, "nonce": "nonce-0001"}}.get(change, {})
    if change == "code":
        proof = _proof(kb, olga, who, team.invite(kb, role="admin", actor=_admin(world))["code"])
    elif change == "nonce":                                   # the claim of a login by key
        proof = _proof(kb, olga, who, "x")
        c = who.computer(0)
        claim = {**keys.parse_signed(proof["join"]["signed"]), **signed}
        proof["join"] = keys.sign_claim(c, {k: v for k, v in claim.items() if v is not None})
    elif change == "shape":
        proof = {"join": "signed"}
    else:
        proof = _proof(kb, ids.uuid7() if change == "person" else olga, who, code, **signed)
    if change == "signature":
        proof["join"]["signed"] = proof["join"]["signed"].replace(str(olga), str(ids.uuid7()))
    with pytest.raises(team.TeamError) as e:
        _join(kb, code, olga, proof)
    assert (e.value.code, e.value.status) == ("proof_invalid", 400) and _rows(kb) == []
    assert kb.execute("SELECT used_at IS NULL FROM invitation WHERE hash = %s", (team.digest(code),)).fetchone()[0]
    assert _join(kb, code, olga, _proof(kb, olga, who, code))["member"]["uid"] == str(olga)


def test_a_new_person_joins_as_before_and_leaves_no_keys_of_the_join_behind(kb, world):
    """A proof of an id the server does not know, a server that cannot check it (no public address) and none at all."""
    who = Who(58)
    for server, signed in ((SERVER, True), (None, True), (SERVER, False)):
        uid, code = ids.uuid7(), team.invite(kb, role="reader")["code"]
        came = _join(kb, code, uid, _proof(kb, uid, who, code) if signed else None, server=server)
        assert came["member"]["uid"] == str(uid) and came["member"]["role"] == "reader"
    assert kb.execute("SELECT count(*) FROM key_public WHERE id = %s", (who.id,)).fetchone()[0] == 0
    code = team.invite(kb, role="reader")["code"]
    with pytest.raises(team.TeamError) as e:
        _join(kb, code, ids.uuid7(), {"join": {}, "public": {"a": "b" * key_join.MAX_PROOF}})
    assert (e.value.code, e.value.status) == ("too_large", 413)


def test_the_preview_of_an_ordinary_invitation_and_the_page_of_a_link_name_the_sets(kb, world):
    admin = _admin(world)
    link = about.link_create(kb, "для лаборатории", actor=admin)["code"]
    assert key_join.reads(team.preview(kb, team.invite(kb, role="reader", actor=admin)["code"]))
    assert key_join.reads(about.look(kb, link))
    assert "key_sets" not in team.preview(kb, team.invite(kb, member=world["member"]["uid"], actor=admin)["code"])


# --- a request by a crystal link ---

def _ask(kb, world, uid, who: Who, *, name="Анна", **kw) -> tuple[str, str, dict]:
    """(the code of the asker, the secret of the link, the answer of the server) of a signed request."""
    link = about.link_create(kb, "для лаборатории", actor=_admin(world))["code"]
    code, hashed = asks.new_code()
    out = asks.ask(kb, {"link": link, "code_hash": hashed, "name": name,
                        "proof": _proof(kb, uid, who, code, **{"link": link, **kw})}, server=SERVER)
    return code, link, out


def test_a_signed_request_of_an_author_is_accepted_with_a_role_and_only_the_same_id_joins(kb, world):
    olga, who = _author(kb, 60)
    code, _, out = _ask(kb, world, olga, who)
    assert out == {"state": "waiting"}                        # the asker learns nothing of what the server knows
    (row,) = _rows(kb)
    assert (row["name"], row["uid"], row["known"], row["proven"]) == ("Анна", str(olga), "author", True)
    assert row["known_name"] == "Ольга"                       # the signature proves the uid, not the name typed
    assert row["person_id"] == row["accepted_id"] == who.id
    assert "role" not in row and row["invited_at"] is None    # nothing is held yet: the administrator chooses it
    asks.answer(kb, row["id"], {"accept": True, "role": "member", "as": "author"}, actor=_admin(world))
    for proof in (None, _proof(kb, olga, Who(61), code)):     # the code and the uid without the key of the request
        with pytest.raises(team.TeamError) as e:
            _join(kb, code, olga, proof)
        assert (e.value.code, e.value.extra.get("reason")) == ("proof_invalid", "other_id")
    assert _join(kb, code, olga, _proof(kb, olga, who, code))["member"]["role"] == "member"


def test_a_signed_request_of_a_removed_member_waits_for_readmit(kb, world):
    boris, who = world["member"], Who(62)
    present(kb, boris["uid"], who, "invite")
    team.remove(kb, boris["uid"], actor=_admin(world))
    code, _, _ = _ask(kb, world, boris["uid"], who, name="Борис")
    (row,) = _rows(kb)
    assert (row["known"], row["proven"]) == ("removed", True) and row["removed_at"]
    name = kb.execute("SELECT name FROM person WHERE uid = %s", (boris["uid"],)).fetchone()[0]
    assert (row["name"], row["known_name"]) == ("Борис", name)
    with pytest.raises(asks.AskError):                        # not a stranger: a plain «Принять» is refused
        asks.answer(kb, row["id"], {"accept": True}, actor=_admin(world))
    assert team.uid_state(kb, boris["uid"]) == "removed"      # the signature alone brings nobody back
    asks.answer(kb, row["id"], {"accept": True, "role": "reader", "as": "readmit"}, actor=_admin(world))
    assert _join(kb, code, boris["uid"], _proof(kb, boris["uid"], who, code))["member"]["uid"] == boris["uid"]


def test_an_active_member_who_asks_is_here_already(kb, world):
    boris, who = world["member"], Who(63)
    present(kb, boris["uid"], who, "invite")
    with pytest.raises(asks.AskError) as e:
        _ask(kb, world, boris["uid"], who)
    assert (e.value.code, e.value.status) == ("member", 409) and _rows(kb) == []


@pytest.mark.parametrize("state", ["bundle", "stranger", "service"])
def test_an_id_that_is_not_accepted_only_claims_the_author_and_one_answer_lets_them_in(kb, world, state):
    """A server made again from a bundle holds only ids of the bundle: the row is «Называет себя автором N записей» at
    once, and after «Это автор» the same code joins at the first «Подключить», without a second round."""
    olga, who = _author(kb, 69)
    if state == "bundle":
        kb.execute("UPDATE person_key SET by = 'import' WHERE id = %s", (who.id,))
    if state == "service":                                    # a person of the server: an agent, but no member
        kb.execute("INSERT INTO agent (id) VALUES ('person:olga')")
        kb.execute("UPDATE person SET agent = 'person:olga' WHERE uid = %s", (olga,))
    signer = who if state == "bundle" else Who(70)
    code, _, out = _ask(kb, world, olga, signer)
    assert out == {"state": "waiting"}                        # the asker learns nothing of what the server knows
    (row,) = _rows(kb)
    assert (row["name"], row["uid"], row["known"], row["proven"]) == ("Анна", str(olga), "author", False)
    # both ids whole, to compare: an id of the bundle was accepted by nobody here
    assert (row["person_id"], row["accepted_id"]) == (signer.id, None if state == "bundle" else who.id)
    with pytest.raises(asks.AskError):                        # a claim is not taken for a new person
        asks.answer(kb, row["id"], {"accept": True, "role": "member"}, actor=_admin(world))
    asks.answer(kb, row["id"], {"accept": True, "role": "member", "as": "author"}, actor=_admin(world))
    came = _join(kb, code, olga, _proof(kb, olga, signer, code))
    assert (came["member"]["uid"], came["member"]["role"]) == (str(olga), "member") and _rows(kb) == []


def test_an_id_the_asker_does_not_hold_is_not_shown(kb, world):
    """An id is public: named without its signature it would stand beside the accepted one as the same."""
    olga, who = _author(kb, 71)
    code = team.invite(kb, role="reader", actor=_admin(world))["code"]
    stranger = Who(72)
    lied = _proof(kb, olga, stranger, code, vouch=False, id=who.id)
    for proof, shown in ((lied, None), (_proof(kb, olga, stranger, code), stranger.id), (None, stranger.id)):
        with pytest.raises(team.TeamError) as e:              # a refused join waits as a request
            _join(kb, code, olga, proof)
        assert e.value.code == "identity_taken"
        (row,) = _rows(kb)
        assert (row["person_id"], row["accepted_id"], row["proven"]) == (shown, who.id, False)


@pytest.mark.parametrize("state", ["member", "removed"])
def test_an_id_that_is_not_accepted_names_no_member(kb, world, state):
    """Naming the uid of a member with an own key says nothing: «Называет себя: Анна», no uid, no «Вы уже здесь». A
    removed one stays unnamed too."""
    boris = world["member"]["uid"]
    if state == "removed":
        team.remove(kb, boris, actor=_admin(world))
    _ask(kb, world, boris, Who(64))
    (row,) = _rows(kb)
    assert "uid" not in row and "proven" not in row


@pytest.mark.parametrize("change", ["link", "server", "clock", "code"])
def test_a_request_signed_for_something_else_is_refused(kb, world, change):
    olga, who = _author(kb, 65)
    link = about.link_create(kb, "для лаборатории", actor=_admin(world))["code"]
    code, hashed = asks.new_code()
    late = (datetime.now(timezone.utc) - timedelta(minutes=6)).isoformat()
    proof = {"link": lambda: _proof(kb, olga, who, code),     # signed for a join, not for this link
             "server": lambda: _proof(kb, olga, who, code, link=link, server="https://other.example"),
             "clock": lambda: _proof(kb, olga, who, code, link=link, at=late),
             "code": lambda: _proof(kb, olga, who, "another", link=link)}[change]()
    with pytest.raises(team.TeamError) as e:
        asks.ask(kb, {"link": link, "code_hash": hashed, "name": "Анна", "proof": proof}, server=SERVER)
    assert e.value.code == "proof_invalid" and _rows(kb) == []
    assert (e.value.extra.get("reason") == "clock") is (change == "clock")


def test_an_id_closed_before_the_answer_is_only_a_claim_again(kb, world):
    """The press on the old row «Анна · автор …» accepts nobody; the row read again is a claim to check by voice."""
    olga, who = _author(kb, 66)
    code, _, _ = _ask(kb, world, olga, who)
    (seen,) = _rows(kb)
    kb.execute("UPDATE person_key SET state = 'barred' WHERE id = %s", (who.id,))
    answer = {"accept": True, "as": "author"}
    with pytest.raises(asks.AskError) as e:
        asks.answer(kb, seen["id"], {**answer, "proven": seen["proven"]}, actor=_admin(world))
    assert (e.value.code, e.value.status) == ("barred", 409)
    (row,) = _rows(kb)
    assert row["known"] == "author" and row["proven"] is False
    assert kb.execute("SELECT count(*) FROM invitation WHERE ask = %s", (row["id"],)).fetchone()[0] == 0
    asks.answer(kb, row["id"], answer, actor=_admin(world))      # «Это автор», by voice
    assert _join(kb, code, olga)["member"]["uid"] == str(olga)


def test_an_unsigned_request_that_turns_out_to_be_a_removed_member_comes_back_as_a_request(kb, world):
    """The administrator accepted «Называет себя: Вера»: the invitation is for a new person, whoever signs the join."""
    boris, who, admin = world["member"], Who(67), _admin(world)
    present(kb, boris["uid"], who, "invite")
    team.remove(kb, boris["uid"], actor=admin)
    link = about.link_create(kb, "для лаборатории", actor=admin)["code"]
    code, hashed = asks.new_code()
    asks.ask(kb, {"link": link, "code_hash": hashed, "name": "Вера"}, server=SERVER)
    asks.answer(kb, _rows(kb)[0]["id"], {"accept": True, "role": "member"}, actor=admin)
    with pytest.raises(team.TeamError) as e:
        _join(kb, code, boris["uid"], _proof(kb, boris["uid"], who, code))
    assert e.value.extra == {"reason": "known", "asked": True}
    (row,) = _rows(kb)
    assert (row["known"], row["proven"], row["role"]) == ("removed", True, "member")


def test_a_try_without_a_signature_does_not_take_the_proof_back(kb, world):
    boris, who, admin = world["member"], Who(68), _admin(world)
    present(kb, boris["uid"], who, "invite")
    code = team.invite(kb, role="reader", actor=admin)["code"]
    team.remove(kb, boris["uid"], actor=admin)
    for name, signed, proven in (("Мэллори", False, False), ("Борис", True, True), ("Мэллори", False, True)):
        with pytest.raises(team.TeamError):
            _join(kb, code, boris["uid"], _proof(kb, boris["uid"], who, code) if signed else None, name=name)
        (row,) = _rows(kb)
        assert row["proven"] is proven and row["name"] == ("Борис" if proven else "Мэллори")


# --- the own amemo ---

def test_the_own_amemo_of_a_removed_member_signs_the_join_and_comes_back(server_, world, kb, pg2, tmp_path,
                                                                         monkeypatch):
    """Through the service and over two bases: the key is known here from the exchange, the member is removed, an
    administrator sends an ordinary link, and the join by it is signed."""
    http = server_()
    monkeypatch.setattr(person_keys, "HOME", [None])          # after the start of the service: it names its own folder
    alex = connect(kb, http, pg2, tmp_path, "alex")
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: alex.transport)
    person_keys.HOME[0] = tmp_path / "state"
    id_ = keyfile.make(pg2, tmp_path / "state", uuid.UUID(alex.uid))["id"]
    alex.exchange()
    assert state_of(kb, alex.uid, id_) == "bound"
    team.remove(kb, alex.uid, actor=_admin(world))
    pg2.execute("UPDATE remote SET url = %s, sync_state = 'revoked'", (PUBLIC_URL,))
    sent, through = [], _through(http)

    def request(method, url, *, body=None, **kw):
        if url.endswith("/api/v1/join"):
            sent.append(body)
        return through(method, url, body=body, **kw)
    monkeypatch.setattr(remote, "_request", request)
    code = team.invite(kb, role="reader", actor=_admin(world))["code"]
    remote.add(pg2, PUBLIC_URL, code, agent=alex.agent)
    assert team.uid_state(kb, alex.uid) == "member" and team.member(kb, alex.uid)["role"] == "reader"
    (body,) = sent
    assert key_join._size(body["proof"]) < key_join.MAX_PROOF
    assert "secret" not in json.dumps(body["proof"]) and code not in json.dumps(body["proof"])


# --- no database ---

def test_the_proof_beside_a_code_names_the_code_and_only_this_computer(monkeypatch):
    who, uid = Who(70), uuid.uuid4()
    secret = bytes([9]) * 32
    computer = keys.derive(secret, "computer")

    def said(what: str, key: str) -> dict:
        return keys.sign_claim(who.pair if what != "person" else computer,
                               {"what": what, "at": AT, "id": who.id, "key": key,
                                **({"uid": str(uid)} if what == "person" else {})})
    others = [who.computer(n).id() for n in range(8)]
    items = [said("person", computer.id()), *(said("computer", key) for key in (computer.id(), *others)),
             said("cancel", others[0])]
    public = {**who.public(), computer.id(): keys.b64url(computer.public())}
    monkeypatch.setattr(person_keys, "own_statements", lambda conn, state, u: (items, public))
    monkeypatch.setattr(keyfile, "read", lambda state: {"computer": {"secret": keys.b64url(secret)}})
    made = key_join.proof(_NoRows(), "/state", uid, server=SERVER, crystal=uuid.uuid4(), code="the code", link="secret")
    claim = keys.parse_signed(made["join"]["signed"])
    assert keys.check(made["join"], "join", computer.public()) == keys.FITS
    assert (claim["code"], claim["link"]) == (team.digest("the code"), team.digest("secret")) and "nonce" not in claim
    assert [keys.parse_signed(e["signed"])["what"] for e in made["keys"]] == ["person", "computer"]
    assert set(made["public"]) == {who.id, computer.id()} and key_join._size(made) < key_join.MAX_PROOF


@pytest.mark.parametrize("sets", [None, [], ["other"], 7, keys.SET])
def test_a_server_that_does_not_name_the_set_gets_no_proof(sets):
    assert not key_join.reads({"key_sets": sets}) and not key_join.reads({})
    assert key_join.reads({"key_sets": [keys.SET]})


def test_without_an_own_key_there_is_no_proof_and_no_error(monkeypatch):
    from amemo import identity

    def show(conn, agent):
        return {"uid": str(uuid.uuid4()), "name": "Анна"}
    monkeypatch.setattr(identity, "show", show)
    monkeypatch.setattr(keyfile, "works", lambda: True)

    def made(crystal="c") -> dict | None:
        return key_join.proof_by_code(_NoRows(), "person:ann", server=SERVER, crystal=crystal, code="c")
    monkeypatch.setattr(person_keys, "HOME", [None])          # the command line
    assert made() is None
    monkeypatch.setattr(person_keys, "HOME", ["/nowhere"])
    monkeypatch.setattr(person_keys, "own_statements", lambda conn, state, uid: ([], {}))
    monkeypatch.setattr(keyfile, "read", lambda state: None)
    assert made() is None and made(crystal=None) is None


def test_a_request_signed_by_a_key_of_before_is_over_at_connect(kb):
    """«Новый ключ» between the request and «Подключить»: the row closes, so the screen offers a new request."""
    for n, reason in enumerate(("other_id", "clock")):
        aid = ids.uuid7()
        kb.execute("INSERT INTO asked (id, url, name, link, code, state, role) VALUES "
                   "(%s, %s, 'Кухня', 'secret', %s, 'yes', 'member')", (aid, SERVER, f"code-{n}"))

        def refuse(url, code):
            raise remote.RemoteError("not accepted", code="proof_invalid", status=400, extra={"reason": reason})
        with pytest.raises(remote.RemoteError):
            asks.mine_connect(kb, aid, agent="person:test", connect=refuse)
        state = kb.execute("SELECT state FROM asked WHERE id = %s", (aid,)).fetchone()[0]
        assert state == ("closed" if reason == "other_id" else "yes")


def test_a_valid_code_is_not_stopped_by_the_limit_of_refused_proofs(monkeypatch):
    """429 counts refusals of the whole address (a common NAT); the correct code alone always passes."""
    sent = []

    def answer(method, url, body=None, **kw):
        sent.append("proof" in body)
        if "proof" in body:
            raise remote.RemoteError("too many", code="too_many_requests", status=429, extra={"retry_after": 600})
        return {"token": "amt_x"}
    monkeypatch.setattr(remote, "_request", answer)
    assert remote._join(SERVER, {"code": "c", "proof": {"join": {}}}, None)["token"] == "amt_x"
    assert sent == [True, False]


@pytest.mark.parametrize("why", ["proof_invalid", "too_large"])
def test_a_server_that_refused_the_proof_gets_the_same_request_without_it(monkeypatch, why):
    """A server people reach by another name than its public_url: nobody who joins today is stopped."""
    sent = []

    def answer(method, url, body=None, **kw):
        sent.append(body)
        if "proof" in body:
            raise remote.RemoteError("not accepted", code=why, status=400)
        return {"token": "amt_x", "state": "waiting"}
    monkeypatch.setattr(remote, "_request", answer)
    monkeypatch.setattr(remote, "outside", answer)
    plain = {"code": "c", "uid": "u"}
    assert remote._join(SERVER, {**plain, "proof": {"join": {}}}, None)["token"] == "amt_x"
    asks._send_ask(f"{SERVER}/api/v1/asks", plain, {"join": {}})
    assert sent == [{**plain, "proof": {"join": {}}}, plain] * 2

    def refuse(method, url, body=None, **kw):
        sent.append(body)
        raise remote.RemoteError("used", code="invitation_invalid", status=403)
    monkeypatch.setattr(remote, "_request", refuse)
    with pytest.raises(remote.RemoteError):                   # another refusal goes out at once
        remote._join(SERVER, {**plain, "proof": {"join": {}}}, None)
    assert len(sent) == 5
