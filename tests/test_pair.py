"""«Добавить компьютер» (net-10; spec «Доступ», «Второй компьютер»): the link of the first computer carries a device
invitation of every connected crystal and only them; a crystal without a connection goes in without a code; the
second computer joins every crystal and answers with one row each, a refusal of one does not stop the others. The
id of the link becomes the id of the second computer, without the secret (test_second_computer.py: with a server)."""
import base64
import json
import uuid

import pytest
from psycopg.types.json import Jsonb

from amemo import identity, ids, keyfile, keys, pair, person_keys, remote, sync

pytest_plugins = ["test_service_write"]       # фикстура kb

PERSON = "person:ann"


@pytest.fixture(autouse=True)
def no_keys(monkeypatch):
    """No folder of keys unless a test names one: a service started by another test leaves its own in the module."""
    monkeypatch.setattr(person_keys, "HOME", [None])


def _link(doc: dict) -> str:
    return "amemo-add:" + base64.urlsafe_b64encode(json.dumps(doc).encode()).decode().rstrip("=")


# --- no database ---

def test_a_link_is_read_inside_a_message_and_anything_else_is_bad_link():
    doc = {"v": 1, "uid": str(uuid.uuid4()), "name": "Анна",
           "crystals": [{"url": "https://a.example", "crystal": str(uuid.uuid4()), "name": "Лаб", "code": "c"}]}
    assert pair.decode(f"вот ссылка: {_link(doc)} — вставь")["name"] == "Анна"
    for bad in ("https://a.example/join#c", "amemo-add:", "amemo-add:!!!", _link({**doc, "v": 2}),
                _link({**doc, "crystals": []}), _link({**doc, "crystals": doc["crystals"] * 21}),
                "amemo-add:" + "A" * 9000):
        with pytest.raises(pair.PairError) as e:
            pair.decode(bad)
        assert e.value.code == "bad_link"


# --- a database ---

def _remote(kb, name: str, url: str, token: str = "t"):
    crystal = ids.uuid7()
    kb.execute("INSERT INTO crystal (id, name) VALUES (%s, %s)", (crystal, name))
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, role, state) VALUES "
               "(%s, %s, %s, %s, %s, 'member', 'connected')", (ids.uuid7(), name, url, token, crystal))
    return crystal


def test_the_link_holds_a_device_invitation_of_each_crystal_and_no_code_without_a_connection(kb, monkeypatch):
    lab = _remote(kb, "lab", "https://lab.example", "tok-lab")
    kitchen = _remote(kb, "kitchen", "https://kitchen.example", "tok-kitchen")
    asked = []

    def answer(method, url, *, body=None, token=None, opener=None, **kw):
        asked.append((method, url, token, body))
        if url.startswith("https://kitchen.example"):
            raise remote.RemoteError("no connection", code="unreachable", status=503)
        return {"code": "code-lab"}

    monkeypatch.setattr(remote, "_request", answer)
    made = pair.make(kb, agent=PERSON)
    me = identity.show(kb, PERSON)
    assert [(m, u, t) for m, u, t, _ in asked] == [("POST", "https://kitchen.example/api/v1/team/invitations",
                                                    "tok-kitchen"),
                                                   ("POST", "https://lab.example/api/v1/team/invitations", "tok-lab")]
    assert all(b == {"member": me["uid"], "hours": 24} for *_, b in asked)
    assert {c["crystal"]: c["state"] for c in made["crystals"]} == {str(lab): "ready", str(kitchen): "unreachable"}
    doc = pair.decode(made["link"])
    assert doc["uid"] == me["uid"]
    assert {c["crystal"]: c.get("code") for c in doc["crystals"]} == {str(lab): "code-lab", str(kitchen): None}


def test_nothing_connected_gives_no_link(kb):
    with pytest.raises(pair.PairError) as e:
        pair.make(kb, agent=PERSON)
    assert e.value.code == "nothing_connected"


def test_the_second_computer_joins_each_crystal_and_one_refusal_does_not_stop_the_others(kb):
    here = _remote(kb, "here", "https://here.example")
    crystals = [{"url": "https://a.example", "crystal": str(uuid.uuid4()), "name": "A", "code": "ca"},
                {"url": "https://b.example", "crystal": str(uuid.uuid4()), "name": "B", "code": "cb"},
                {"url": "https://c.example", "crystal": str(uuid.uuid4()), "name": "C"},
                {"url": "https://here.example", "crystal": str(here), "name": "H", "code": "ch"}]
    joined = []

    def one(url, code, uid):
        joined.append(code)
        if url == "https://b.example":
            raise remote.RemoteError("spent", code="invitation_invalid", status=403)
        return {"name": url.split("//")[1].split(".")[0]}

    me = identity.show(kb, PERSON)
    done = pair.connect(kb, _link({"v": 1, "uid": me["uid"], "name": "Анна Новая", "crystals": crystals}),
                        agent=PERSON, connect_one=one)
    assert joined == ["ca", "cb"]
    assert [r["state"] for r in done["crystals"]] == ["connected", "refused", "waits", "connected"]
    assert done["remotes"] == ["a"]
    assert identity.show(kb, PERSON)["name"] == "Анна Новая"      # the uid of the link is this one: its name too


def test_a_crystal_without_a_code_joins_by_the_key_of_this_computer(kb, monkeypatch):
    """net-10: a second computer that holds the key joins the crystals the link names without a code (or with a spent
    one) by key; their addresses count as given now (key_join.offer)."""
    from amemo import key_join, keyfile

    me = identity.show(kb, PERSON)
    monkeypatch.setattr(keyfile, "_own", lambda conn: ("id-of-anna", uuid.UUID(me["uid"])))
    crystals = [{"url": "https://c.example", "crystal": str(uuid.uuid4()), "name": "C"},
                {"url": "https://d.example", "crystal": str(uuid.uuid4()), "name": "D", "code": "spent"}]
    keyed = []

    def one(url, code, uid):
        raise remote.RemoteError("spent", code="invitation_invalid", status=403)

    def by_key(url, crystal):
        assert key_join.offered(url, crystal) == me["uid"]
        keyed.append(url)
        return {"name": url[8:9]}

    done = pair.connect(kb, _link({"v": 1, "uid": me["uid"], "name": me["name"], "crystals": crystals}),
                        agent=PERSON, connect_one=one, key_one=by_key)
    assert keyed == ["https://c.example", "https://d.example"]
    assert [r["state"] for r in done["crystals"]] == ["connected", "connected"]


def test_a_fresh_second_computer_takes_the_id_of_the_link_and_a_server_naming_another_person_is_refused(
        kb, monkeypatch):
    """The real api.remote_connect: the base here has its own fresh id, the device invitation names the id of the
    link (asks-pair-0); a server whose preview names somebody else is refused before the code is spent."""
    anna, boris = str(uuid.uuid4()), str(uuid.uuid4())
    crystals = {"https://b.example": (str(uuid.uuid4()), boris), "https://a.example": (str(uuid.uuid4()), anna)}
    joins = []

    def answer(method, url, *, body=None, token=None, opener=None, **kw):
        base = url.split("/api/")[0]
        crystal, uid = crystals[base]
        seen = {"crystal": {"id": crystal, "name": base[8:9].upper()}, "role": "member", "format": sync.FORMAT,
                "device": True, "member": {"uid": uid, "name": "Анна" if uid == anna else "Борис"}}
        if url.endswith("/join/preview"):
            return seen
        joins.append((base, body["uid"]))
        return {**seen, "token": f"amt_{base[8]}", "token_id": str(uuid.uuid4()),
                "member": {"uid": body["uid"], "name": "Анна", "role": "member"}}

    monkeypatch.setattr(remote, "_request", answer)
    monkeypatch.setattr(sync, "attach", lambda conn, name, transport=None, **kw: None)
    mine = identity.show(kb, PERSON)["uid"]
    assert mine != anna
    link = _link({"v": 1, "uid": anna, "name": "Анна", "crystals": [
        {"url": url, "crystal": crystal, "name": "X", "code": f"code-{url[8]}"}
        for url, (crystal, _) in crystals.items()]})
    done = pair.connect(kb, link, agent=PERSON)
    assert [(r["state"], r.get("code")) for r in done["crystals"]] == [("refused", "identity_mismatch"),
                                                                        ("connected", None)]
    assert joins == [("https://a.example", anna)]                    # no join where another person was named
    me = identity.show(kb, PERSON)
    assert me["uid"] == anna and me["name"] == "Анна"


# --- the id of the link ---

@pytest.fixture
def home(tmp_path, no_keys, monkeypatch):
    """The folder of keys of this computer, as the service names it at its start; the crystals of a link name its id."""
    person_keys.HOME[0] = tmp_path / "state"
    monkeypatch.setattr(pair, "_there", lambda conn, crystal: [{"id": _id(3), "state": "bound"}])
    return person_keys.HOME[0]


def _id(n: int) -> str:
    return keys.derive(bytes([n]) * 16, "identity").id()


def _press(kb, *, one=lambda url, code, uid: {"name": "a"}, by_key=None, code="ca", **fields) -> list[str]:
    """«Подключить» on a link of this person with the id _id(3); the states of its rows."""
    crystal = {"url": "https://a.example", "crystal": str(uuid.uuid4()), "name": "A"}
    if code:
        crystal["code"] = code
    link = {"v": 1, "uid": identity.show(kb, PERSON)["uid"], "name": "Анна", "id": _id(3), "crystals": [crystal],
            **fields}
    done = pair.connect(kb, _link(link), agent=PERSON, connect_one=one, key_one=by_key)
    return [row["state"] for row in done["crystals"]]


def _shown(kb, home) -> tuple[str, str | None]:
    view = keyfile.view(kb, home, uuid.UUID(identity.show(kb, PERSON)["uid"]))
    return view["key"]["state"], view["id"]


def test_the_link_names_the_id_only_while_this_computer_goes_by_one(kb, home, monkeypatch):
    _remote(kb, "lab", "https://lab.example")
    monkeypatch.setattr(remote, "_request", lambda *a, **k: {"code": "c"})

    def named():
        return pair.decode(pair.make(kb, agent=PERSON)["link"]).get("id")
    assert named() is None                                           # no key yet
    made = keyfile.make(kb, home, uuid.UUID(identity.show(kb, PERSON)["uid"]))["id"]
    assert named() == made
    (keyfile.folder(home) / keyfile.NAME).unlink()
    assert named() is None                                           # the key was lost: nobody here can vouch


@pytest.mark.parametrize("fields,want", [
    ({}, ("absent", _id(3))),
    ({"id": None}, ("none", None)),                                   # a link of an amemo without a key
    ({"id": "not an id"}, ("none", None)),
    ({"uid": "0193b7c2-0000-7000-8000-0000000000a1"}, ("none", None)),  # the uid of the link was not taken here
])
def test_connect_takes_the_id_of_the_link_only_for_the_same_person(kb, home, fields, want):
    assert _press(kb, **fields) == ["connected"]
    assert _shown(kb, home) == want


@pytest.mark.parametrize("named", [[], [{"id": _id(4), "state": "bound"}], [{"id": _id(3), "state": "barred"}]])
def test_an_id_no_crystal_confirms_is_not_taken(kb, home, monkeypatch, named):
    """Every member knows the uid, so a link of somebody else could name a foreign id: the crystals are connected, the
    id waits for the question of the next exchange."""
    monkeypatch.setattr(pair, "_there", lambda conn, crystal: named)
    assert _press(kb) == ["connected"] and _shown(kb, home) == ("none", None)


def test_a_link_never_changes_an_id_held_here_without_its_secret(kb, home, monkeypatch):
    """read-20 keys-0: the server of a link somebody sent says «replaced»; a new id of one's own comes with the question
    of the next exchange, where the full id is shown."""
    keyfile.take(kb, home, uuid.UUID(identity.show(kb, PERSON)["uid"]), _id(4))
    monkeypatch.setattr(pair, "_there", lambda conn, crystal: [{"id": _id(4), "state": "barred"},
                                                               {"id": _id(3), "state": "bound"}])
    assert _press(kb) == ["connected"] and _shown(kb, home) == ("absent", _id(4))


def test_with_a_crystal_connected_before_only_its_word_counts(kb, home):
    """The crystal that came in the same link names whatever the author of the link wants."""
    old = str(_remote(kb, "lab", "https://lab.example"))
    assert _press(kb) == ["connected"] and _shown(kb, home) == ("none", None)
    _press(kb, crystals=[{"url": "https://lab.example", "crystal": old, "name": "Лаб", "code": "c"}])
    assert _shown(kb, home) == ("absent", _id(3))


def test_a_crystal_that_knows_no_id_yet_leaves_a_question(kb, home, monkeypatch):
    """A server of an older amemo, or the key of the first computer has not come there: the question waits, or the next
    exchange would make a second key by itself. It never takes the place of a question the server has asked."""
    monkeypatch.setattr(pair, "_there", lambda conn, crystal: [])
    _press(kb)
    assert [(q["id"], q["ids"]) for q in person_keys.asked_by(kb).values()] == [(_id(3), [_id(3)])]
    ((crystal, _),) = person_keys.asked_by(kb).items()
    kb.execute("UPDATE meta SET value = %s WHERE key = %s", (Jsonb({"ids": [_id(4)], "id": _id(4)}),
                                                              f"keys_ask:{crystal}"))
    _press(kb, crystals=[{"url": "https://a.example", "crystal": crystal, "name": "A", "code": "c"}])
    assert person_keys.asked_by(kb)[crystal]["id"] == _id(4)


def test_a_later_link_takes_the_place_of_the_question_of_an_earlier_one(kb, home, monkeypatch):
    """read-21 keys-4: the first computer made a new key and a new link; the question of the old link named an id
    nobody goes by, and no crystal has said it, so none stands beside it."""
    monkeypatch.setattr(pair, "_there", lambda conn, crystal: [])
    crystal = str(_remote(kb, "lab", "https://lab.example"))
    row = {"url": "https://lab.example", "crystal": crystal, "name": "Лаб", "code": "c"}
    for n in (3, 4):
        _press(kb, id=_id(n), crystals=[row])
        view = keyfile.view(kb, home, uuid.UUID(identity.show(kb, PERSON)["uid"]))
        assert [(a["id"], a["crystal_name"]) for a in view["asks"]] == [(_id(n), None)]
    # a crystal that names the id settles it: the question of a link does not stand in the way
    monkeypatch.setattr(pair, "_there", lambda conn, crystal: [{"id": _id(5), "state": "bound"}])
    _press(kb, id=_id(5), crystals=[row])
    assert _shown(kb, home) == ("absent", _id(5))


@pytest.mark.parametrize("answer", ["<html>", "[1, 2]", '{"ids": 5}', '{"ids": ["x"]}', None])
def test_a_crystal_that_answers_nonsense_names_no_ids(kb, monkeypatch, answer):
    crystal = str(_remote(kb, "lab", "https://lab.example"))

    class Odd(sync.Transport):
        timeout = 60.0

        def request(self, method, path, **kw):
            assert self.timeout <= 10
            if answer is None:
                raise OSError("reset")
            return sync.Answer(200, answer.encode(), "application/json")
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: Odd())
    assert pair._there(kb, crystal) == []


def test_a_refused_link_gives_no_id(kb, home):
    def refused(url, code, uid):
        raise remote.RemoteError("spent", code="invitation_invalid", status=403)
    assert _press(kb, one=refused) == ["refused"] and _shown(kb, home) == ("none", None)


def test_an_own_key_and_another_id_named_by_a_server_stay(kb, home):
    kb.execute("INSERT INTO meta (key, value) VALUES (%s, %s)", (f"keys_ask:{uuid.uuid4()}", Jsonb(
        {"ids": [_id(4)], "id": _id(4), "computers": ["Рабочий"]})))
    _press(kb)
    assert _shown(kb, home) == ("none", None)                        # «Ваш id сделан …» stays: two ids, one person
    kb.execute("DELETE FROM meta WHERE key LIKE 'keys_ask:%'")
    uid = uuid.UUID(identity.show(kb, PERSON)["uid"])
    own = keyfile.make(kb, home, uid)["id"]
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, %s, %s, 'waiting', 'server')",
               (uid, uuid.uuid4(), own))
    _press(kb)
    assert _shown(kb, home) == ("open", own)                         # a crystal knows it


def test_an_own_key_nobody_knows_gives_way_and_opens_no_crystal(kb, home):
    """a20: the key of the first launch. A crystal of the link without a code is not asked by it (every server would
    refuse), and a crystal that names the id of the link puts that id here."""
    keyfile.make(kb, home, uuid.UUID(identity.show(kb, PERSON)["uid"]))
    tried = []
    assert _press(kb, code=None, by_key=lambda url, crystal: tried.append(url)) == ["waits"] and tried == []
    assert _shown(kb, home)[0] == "open"
    _press(kb)
    assert _shown(kb, home) == ("absent", _id(3))


def test_a_crystal_that_knows_this_computer_under_another_id_says_so(kb):
    """Access is not closed there and a new link would answer the same: a row of its own."""
    def other(url, code, uid):
        raise remote.RemoteError("connected under another id", code="identity_remote", status=409)
    assert _press(kb, one=other) == ["other_id"]


def test_a_key_the_first_computer_has_not_vouched_for_is_not_tried(kb, home):
    uid = uuid.UUID(identity.show(kb, PERSON)["uid"])
    keyfile.take(kb, home, uid, _id(3))
    tried = []

    def by_key(url, crystal):
        tried.append(url)
        return {"name": "a"}
    assert _press(kb, code=None, by_key=by_key) == ["waits"] and tried == []
    kb.execute("INSERT INTO computer_key (id, key, person, signed, sig) VALUES (%s, %s, %s, 'x', '\\x00')",
               (_id(3), person_keys.this_key(home), uid))
    assert _press(kb, code=None, by_key=by_key) == ["connected"] and tried == ["https://a.example"]


def test_the_same_link_again_leaves_the_connected_alone_and_brings_the_one_that_waited(kb, home):
    """«Повторить» in the window (a20): nothing is spent or joined twice, and the crystal without a code comes in by
    key once the first computer has vouched for this one."""
    uid = uuid.UUID(identity.show(kb, PERSON)["uid"])
    keyfile.take(kb, home, uid, _id(3))
    crystals = [{"url": "https://a.example", "crystal": str(ids.uuid7()), "name": "A", "code": "ca"},
                {"url": "https://b.example", "crystal": str(ids.uuid7()), "name": "B"}]
    joined, keyed = [], []

    def one(url, code, member):
        joined.append(url)
        kb.execute("INSERT INTO crystal (id, name) VALUES (%s, 'A')", (crystals[0]["crystal"],))
        kb.execute("INSERT INTO remote (id, name, url, token, crystal, role, state) VALUES "
                   "(%s, 'a', %s, 't', %s, 'member', 'connected')", (ids.uuid7(), url, crystals[0]["crystal"]))
        return {"name": "a"}

    def by_key(url, crystal):
        keyed.append(url)
        return {"name": "b"}
    assert _press(kb, one=one, by_key=by_key, crystals=crystals) == ["connected", "waits"] and keyed == []
    kb.execute("INSERT INTO computer_key (id, key, person, signed, sig) VALUES (%s, %s, %s, 'x', '\\x00')",
               (_id(3), person_keys.this_key(home), uid))
    assert _press(kb, one=one, by_key=by_key, crystals=crystals) == ["connected", "connected"]
    assert joined == ["https://a.example"] and keyed == ["https://b.example"]
