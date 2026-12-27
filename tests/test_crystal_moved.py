"""«Кристалл переехал» (net-17; spec «Кристаллы»): only a statement signed by the owner's remembered id moves the row;
an older one, one about another crystal, one to a plain http address or dated after tomorrow does not count; the
server keeps the owner's statement and gives it without sign-in; a server never replaces the remembered owner id;
«Перейти» connects the same copy at the new address and its unsent edits stay. Nothing moves by itself."""
import json
import secrets
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from amemo import about, keys, team

pytest_plugins = ["test_team_service", "sync_support"]       # the fixtures kb and two

CRYSTAL = uuid.UUID("0190a000-0000-7000-8000-000000000001")


def _pair():
    return keys.derive(secrets.token_bytes(16), "identity")


def _at(delta=timedelta(0)) -> str:
    return (datetime.now(timezone.utc) + delta).isoformat(timespec="seconds").replace("+00:00", "Z")


def statement(pair, *, crystal=CRYSTAL, url="https://new.example.org", n=1, at=None, id_=None) -> dict:
    env = keys.sign_claim(pair, {"what": "crystal", "at": at or _at(), "crystal": str(crystal), "url": url, "n": n,
                                 "id": id_ or pair.id()})
    return {**env, "public": keys.b64url(pair.public())}


# --- no database ---

def test_the_owners_statement_fits():
    owner = _pair()
    claim = about.judge_moved(statement(owner), owner_id=owner.id(), crystal=CRYSTAL, moved_n=None)
    assert claim["url"] == "https://new.example.org" and claim["n"] == 1


def test_a_statement_of_another_key_is_refused_even_when_it_names_the_owner():
    owner, other = _pair(), _pair()
    with pytest.raises(about.AboutError) as e:
        about.judge_moved(statement(other), owner_id=owner.id(), crystal=CRYSTAL, moved_n=None)
    assert e.value.code == "not_owner"
    forged = {**statement(other, id_=owner.id()), "public": keys.b64url(owner.public())}
    with pytest.raises(about.AboutError) as e:
        about.judge_moved(forged, owner_id=owner.id(), crystal=CRYSTAL, moved_n=None)
    assert e.value.code == "bad_signature"


def test_without_a_remembered_owner_nothing_counts():
    owner = _pair()
    with pytest.raises(about.AboutError) as e:
        about.judge_moved(statement(owner), owner_id=None, crystal=CRYSTAL, moved_n=None)
    assert e.value.code == "owner_unknown"


@pytest.mark.parametrize("change, code", [
    ({"n": 3}, "moved_old"),
    ({"crystal": uuid.UUID("0190a000-0000-7000-8000-000000000002")}, "other_crystal"),
    ({"url": "http://new.example.org"}, "bad_address"),
    ({"url": "https://new.example.org/path"}, "bad_address"),
    ({"at": _at(timedelta(days=3))}, "clock"),
])
def test_an_old_a_foreign_a_plain_or_a_future_statement_is_refused(change, code):
    owner = _pair()
    with pytest.raises(about.AboutError) as e:
        about.judge_moved(statement(owner, **{"n": 4, **change}), owner_id=owner.id(), crystal=CRYSTAL, moved_n=3)
    assert e.value.code == code


@pytest.mark.parametrize("n", [0, 2**31 - 1, 2**31, 3_000_000_000])
def test_read6_a_move_number_outside_an_integer_or_ahead_of_its_time_is_refused(n):
    owner = _pair()
    with pytest.raises(about.AboutError) as e:
        about.judge_moved(statement(owner, n=n), owner_id=owner.id(), crystal=CRYSTAL, moved_n=None)
    assert e.value.code == "bad_request"


def test_a_pasted_address_must_be_the_one_of_the_statement():
    owner = _pair()
    with pytest.raises(about.AboutError) as e:
        about.judge_moved(statement(owner), owner_id=owner.id(), crystal=CRYSTAL, moved_n=None,
                          url="https://elsewhere.example.org")
    assert e.value.code == "other_address"


def test_the_hash_of_the_page_follows_the_statement_the_owner_and_the_neighbours():
    """a20: a member reads the page again only when this hash changed. A crystal without them keeps the hash of a19."""
    row = {"about": "Фасады", "topics": ["узлы"], "owner": None, "moved_n": None}
    plain = about.page_hash(CRYSTAL, "lab", row)
    assert plain == about.page_hash(CRYSTAL, "lab", row, None, []) == "0903c1a07a2c546c"
    owned = {**row, "owner": uuid.UUID(int=7)}
    seen = [plain, *(about.page_hash(CRYSTAL, "lab", {**row, "moved_n": n}) for n in (1, 2)),
            *(about.page_hash(CRYSTAL, "lab", owned, {"name": name, "id": id_})
              for name, id_ in (("Anna", None), ("Anna", "K" * 43), ("Vera", "K" * 43))),
            *(about.page_hash(CRYSTAL, "lab", row, None, [{"id": id_}]) for id_ in ("1", "2"))]
    assert len(set(seen)) == len(seen)


# --- a database ---

def _bound(server, uid, crystal, pair) -> None:
    server.execute("INSERT INTO key_public (id, set, public) VALUES (%s, %s, %s) ON CONFLICT DO NOTHING",
                   (pair.id(), keys.SET, pair.public()))
    server.execute("INSERT INTO person_key (person, crystal, id, state, by, since) VALUES (%s, %s, %s, 'bound', "
                   "'here', now())", (uid, crystal, pair.id()))


def test_the_owners_key_the_address_and_a_neighbour_come_with_an_ordinary_exchange(two):
    """a20: the page of a member stayed without them until «Обновить» — and after the server is gone nobody could learn
    the id of the owner, so even a pasted statement was refused."""
    server, a, owner = two["server"], two["a"], _pair()
    uid, crystal = uuid.UUID(two["world"]["admin"]["uid"]), a.crystal

    def page():
        return a.conn.execute("SELECT owner_id, about FROM remote WHERE crystal = %s", (crystal,)).fetchone()
    about.set_owner(server, uid, actor=uid)
    a.exchange()
    assert page()[0] is None and page()[1]["owner"]["uid"] == str(uid)
    _bound(server, uid, crystal, owner)
    a.exchange()
    assert page()[0] == owner.id()
    about.moved_look(a.conn, crystal, statement=json.dumps(statement(owner, crystal=crystal)))       # it fits
    about.moved_put(server, statement(owner, crystal=crystal, n=2), actor=uid)
    about.neighbour_add(server, {"url": "https://kitchen.example.org", "link": "https://kitchen.example.org/about#code",
                                 "crystal": str(uuid.uuid4()), "name": "Кухня"}, actor=uid)
    a.exchange()
    assert about.moved(a.conn, crystal) == {"url": "https://new.example.org", "host": "new.example.org", "n": 2,
                                            "from": "server"}
    assert [n["name"] for n in page()[1]["neighbours"]] == ["Кухня"]
    read = a.transport.calls.count(("GET", "/api/v1/about"))
    a.exchange()
    assert a.transport.calls.count(("GET", "/api/v1/about")) == read                # nothing changed: nothing is read


def _connected(kb, owner_id=None):
    from versions_support import cloud_crystal
    lab = cloud_crystal(kb)
    rid = kb.execute("SELECT uuidv7()").fetchone()[0]
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, role, sync, sync_state) VALUES "
               "(%s, 'lab', 'https://old.example.org', 't', %s, 'member', true, 'in_sync')", (rid, lab))
    if owner_id:
        about.store(kb, lab, {"hash": "h", "crystal": {"id": str(lab), "name": "lab"},
                              "owner": {"uid": str(uuid.uuid4()), "name": "Anna", "id": owner_id}})
    return lab, rid


def test_the_owner_id_is_remembered_once_and_a_later_page_does_not_replace_it(kb):
    owner, thief = _pair(), _pair()
    lab, _ = _connected(kb, owner.id())
    about.store(kb, lab, {"hash": "h2", "owner": {"uid": str(uuid.uuid4()), "name": "X", "id": thief.id()}})
    assert kb.execute("SELECT owner_id FROM remote WHERE crystal = %s", (lab,)).fetchone()[0] == owner.id()
    about.store(kb, lab, {"hash": "h3", "moved": statement(thief, crystal=lab)})
    assert about.moved(kb, lab) is None


def test_a_checked_statement_from_the_server_shows_the_row_and_moves_nothing(kb):
    owner = _pair()
    lab, _ = _connected(kb, owner.id())
    about.store(kb, lab, {"hash": "h2", "owner": {"uid": str(uuid.uuid4()), "name": "Anna", "id": owner.id()},
                          "moved": statement(owner, crystal=lab)})
    assert about.moved(kb, lab) == {"url": "https://new.example.org", "host": "new.example.org", "n": 1,
                                    "from": "server"}
    assert kb.execute("SELECT url, token FROM remote WHERE crystal = %s", (lab,)).fetchone() == \
        ("https://old.example.org", "t")


def test_a_pasted_statement_counts_only_while_the_former_address_is_silent(kb):
    owner = _pair()
    lab, _ = _connected(kb, owner.id())
    env = statement(owner, crystal=lab)
    kb.execute("UPDATE remote SET about = about || jsonb_build_object('moved_seen', %s::jsonb) WHERE crystal = %s",
               (__import__("json").dumps(env), lab))
    assert about.moved(kb, lab) is None                        # in_sync: the old server still answers
    kb.execute("UPDATE remote SET sync_state = 'offline' WHERE crystal = %s", (lab,))
    assert about.moved(kb, lab)["from"] == "pasted"
    # the crystal moved once more: the later statement counts, whichever way it came
    later = statement(owner, crystal=lab, url="https://third.example.org", n=2)
    kb.execute("UPDATE remote SET about = about || jsonb_build_object('moved', %s::jsonb, 'moved_seen', %s::jsonb) "
               "WHERE crystal = %s", (json.dumps(env), json.dumps(later), lab))
    assert about.moved(kb, lab)["host"] == "third.example.org"
    kb.execute("UPDATE remote SET url = 'https://third.example.org' WHERE crystal = %s", (lab,))
    assert about.moved(kb, lab) is None                        # there already: the earlier one leads nowhere


def test_a_pasted_statement_itself_is_checked_and_asks_nobody(kb, monkeypatch):
    """people-network-5: the text under «Заявление» goes into the same field as the address. In brief there is no
    exchange that would stand, so it counts at once; in full — while the former address is silent, as before."""
    import json

    from amemo import remote
    monkeypatch.setattr(remote, "outside", lambda *a, **kw: pytest.fail("nothing leaves the computer"))
    owner, other = _pair(), _pair()
    lab, _ = _connected(kb, owner.id())
    text = json.dumps(statement(owner, crystal=lab), ensure_ascii=False, separators=(",", ":"))
    assert about.moved_look(kb, lab, statement=text) is None               # in_sync: the old server still answers
    kb.execute("UPDATE remote SET about = about - 'moved_seen', sync = false, sync_state = NULL")
    assert about.moved(kb, lab) is None
    assert about.moved_look(kb, lab, statement=f"  {text}\n") == {
        "url": "https://new.example.org", "host": "new.example.org", "n": 1, "from": "pasted"}
    for wrong, code in ((json.dumps(statement(other, crystal=lab)), "not_owner"), ("not a statement", "bad_statement"),
                        ("[1]", "bad_statement"), (7, "bad_statement"), ("x" * 40_000, "bad_statement")):
        with pytest.raises(about.AboutError) as e:
            about.moved_look(kb, lab, statement=wrong)
        assert e.value.code == code
    with pytest.raises(about.AboutError):
        about.moved_look(kb, lab, "https://new.example.org", text)


def test_an_earlier_pasted_statement_does_not_replace_a_later_one(kb):
    owner = _pair()
    lab, _ = _connected(kb, owner.id())
    kb.execute("UPDATE remote SET sync_state = 'offline' WHERE crystal = %s", (lab,))
    for url, n in (("https://third.example.org", 2), ("https://new.example.org", 1)):
        text = json.dumps(statement(owner, crystal=lab, url=url, n=n), ensure_ascii=False, separators=(",", ":"))
        assert about.moved_look(kb, lab, statement=text)["host"] == "third.example.org"


def test_the_kept_page_names_the_remembered_owner_not_the_one_of_the_server(kb):
    """people-network-5: after «Назначить владельцем» without a signature the members' amemo still knows the first id,
    so the new owner gets no «Новый адрес»: a statement of theirs would count nowhere."""
    first, later = _pair(), _pair()
    lab, _ = _connected(kb, first.id())
    about.store(kb, lab, {"hash": "h2", "owner": {"uid": str(uuid.uuid4()), "name": "Boris", "id": later.id()},
                          "owner_id": later.id()})
    page = about.kept(kb, lab)
    assert page["owner"]["id"] == later.id() and page["owner_id"] == first.id()


def test_moving_keeps_the_row_and_the_unsent_edits(kb):
    from amemo import remote
    owner = _pair()
    lab, rid = _connected(kb, owner.id())
    about.store(kb, lab, {"hash": "h2", "owner": {"uid": str(uuid.uuid4()), "name": "Anna", "id": owner.id()},
                          "moved": statement(owner, crystal=lab)})
    unsent = kb.execute("SELECT count(*) FROM sync_outbox WHERE remote = %s AND state = 'unsent'", (rid,)).fetchone()[0]
    assert remote.taken(kb, "https://new.example.org", lab) is not None          # without «Перейти» — a refusal
    assert remote.taken(kb, "https://new.example.org", lab, moved=True) is None
    assert remote.taken(kb, "https://other.example.org", lab, moved=True) is not None
    stored = remote._store(kb, "https://new.example.org", {"crystal": {"id": str(lab), "name": "lab"},
                                                           "token": "new", "member": {"role": "member"}}, None,
                           moved=True)
    assert stored is not None
    row = kb.execute("SELECT id, url, token FROM remote WHERE crystal = %s", (lab,)).fetchone()
    assert row == (rid, "https://new.example.org", "new")
    assert kb.execute("SELECT count(*) FROM sync_outbox WHERE remote = %s AND state = 'unsent'",
                      (rid,)).fetchone()[0] == unsent
    assert about.moved(kb, lab) is None                        # at the new address the statement is done


def test_the_server_keeps_the_owners_statement_and_refuses_another(kb):
    from amemo import person_keys
    made = team.init(kb)
    anna = team.join(kb, made["invitation"]["code"], name="Anna", device="laptop")
    uid = uuid.UUID(anna["member"]["uid"])
    about.set_owner(kb, uid, actor=uid)
    crystal, _ = about._crystal(kb)
    owner, other = _pair(), _pair()
    _bound(kb, uid, crystal, owner)
    assert person_keys.public(kb, owner.id()) is not None
    assert about.page(kb)["owner"]["id"] == owner.id()
    with pytest.raises(about.AboutError):
        about.moved_put(kb, statement(other, crystal=crystal), actor=uid)
    kept = about.moved_put(kb, statement(owner, crystal=crystal), actor=uid)
    assert kept == about.moved_get(kb) and about.page(kb)["moved"] == kept
    with pytest.raises(about.AboutError) as e:
        about.moved_put(kb, statement(owner, crystal=crystal), actor=uid)       # the same n again
    assert e.value.code == "moved_old"
    assert kb.execute("SELECT count(*) FROM access_log WHERE action = 'moved_put'").fetchone()[0] == 1


# --- read-6 live-moved-1: «Перейти» connects, in both cases of net-17 ---

@pytest.mark.parametrize("state", ["in_sync", "offline"])
def test_go_there_previews_and_connects_the_same_row_at_the_new_address(kb, monkeypatch, state):
    from amemo import api, remote, sync
    from test_service_write import PERSON
    owner = _pair()
    lab, rid = _connected(kb, owner.id())
    env = statement(owner, crystal=lab)
    key = "moved" if state == "in_sync" else "moved_seen"
    kb.execute("UPDATE remote SET token = 'old-token-secret' WHERE crystal = %s", (lab,))
    kb.execute("UPDATE remote SET sync_state = %s, about = about || jsonb_build_object(%s::text, %s::jsonb) "
               "WHERE crystal = %s", (state, key, __import__("json").dumps(env), lab))
    assert about.moved(kb, lab)["url"] == "https://new.example.org"
    unsent = kb.execute("SELECT count(*) FROM sync_outbox WHERE remote = %s AND state = 'unsent'", (rid,)).fetchone()[0]
    crystal = {"id": str(lab), "name": "lab"}

    def server(method, url, **kw):
        assert url.startswith("https://new.example.org/")          # the old address is never asked
        assert "old-token-secret" not in str(kw)                    # nor its token sent to the new one
        if url.endswith("/join/preview"):
            return {"crystal": crystal, "role": "member", "device": False, "expires_at": "2099-12-31T00:00:00Z",
                    "format": sync.FORMAT}
        assert url.endswith("/join")
        return {"crystal": crystal, "token": "new", "token_id": None,
                "member": {"uid": kw["body"]["uid"], "role": "member", "name": "Anna"}}
    monkeypatch.setattr(remote, "_request", server)
    monkeypatch.setattr(sync, "attach", lambda conn, name, **kw: None)
    with pytest.raises(remote.RemoteError):                          # without «Перейти» it stays refused
        api.remote_preview(kb, agent=PERSON, url="https://new.example.org", code="c" * 64)
    seen = api.remote_preview(kb, agent=PERSON, url="https://new.example.org", code="c" * 64, moved=True)
    assert seen["connected"] is False and seen["detached"] is True
    api.remote_connect(kb, agent=PERSON, url="https://new.example.org", code="c" * 64, moved=True)
    assert kb.execute("SELECT id, url, token FROM remote WHERE crystal = %s", (lab,)).fetchone() == \
        (rid, "https://new.example.org", "new")
    assert kb.execute("SELECT count(*) FROM sync_outbox WHERE remote = %s AND state = 'unsent'",
                      (rid,)).fetchone()[0] == unsent


def test_read6_a_hostile_page_does_not_take_the_crystal_list_away(kb):
    from amemo import api
    thief = _pair()
    lab, _ = _connected(kb, thief.id())
    kb.execute("UPDATE remote SET url = 'https://new.example.org' WHERE crystal = %s", (lab,))
    about.store(kb, lab, {"hash": "h2", "moved": statement(thief, crystal=lab, n=3_000_000_000)})
    listed = {c["id"]: c for c in api.crystal_list(kb)["crystals"]}
    assert listed[str(lab)]["remote"]["moved"] is None


@pytest.mark.parametrize("keep", ["full", "brief"])
def test_go_there_by_key_takes_the_checked_address_and_asks_the_new_server_itself(kb, monkeypatch, keep):
    """net-10: «Перейти» by key, without a code. The address is the one of the owner's statement; the join_key mark
    of the old server does not count for the new one: a new server without it is never sent a proof. A crystal kept
    in brief stays in brief at the new address."""
    from amemo import api, identity, key_join, keyfile, keys as keys_, person_keys, remote, sync
    from psycopg.types.json import Jsonb
    from test_service_write import PERSON
    owner = _pair()
    lab, rid = _connected(kb, owner.id())
    kb.execute("UPDATE remote SET token = 'old-token-secret', sync_state = 'offline', about = about || "
               "jsonb_build_object('moved', %s::jsonb) WHERE crystal = %s",
               (__import__("json").dumps(statement(owner, crystal=lab)), lab))
    kb.execute("INSERT INTO meta (key, value) VALUES (%s, %s)", (f"versions_features:{lab}", Jsonb(["join_key"])))
    me = identity.find(kb, PERSON) or identity.show(kb, PERSON)
    monkeypatch.setattr(person_keys, "HOME", ["/state"])
    monkeypatch.setattr(keyfile, "works", lambda: True)
    monkeypatch.setattr(key_join, "proof", lambda conn, state, uid, *, server, crystal: {"join": {"server": server}})
    monkeypatch.setattr(sync, "attach", lambda conn, name, **kw: None if kw == {"brief": keep == "brief"}
                        else pytest.fail("another choice"))
    crystal = {"id": str(lab), "name": "lab"}
    features, asked = [], []

    def server(method, url, *, body=None, **kw):
        asked.append(url)
        assert url.startswith("https://new.example.org/") and "old-token-secret" not in str(kw)
        if url.endswith("/join/preview"):
            return {"crystal": crystal, "features": features, "key_sets": [keys_.SET]}
        assert body["proof"]["join"]["server"] == "https://new.example.org"
        return {"crystal": crystal, "token": "new", "token_id": None,
                "member": {"uid": me["uid"], "role": "member", "name": "Anna"}}
    monkeypatch.setattr(remote, "_request", server)
    with pytest.raises(remote.RemoteError) as e:
        api.remote_key(kb, str(lab), agent=PERSON, moved=True)
    assert e.value.code == "key_refused" and asked == ["https://new.example.org/api/v1/join/preview"]
    features.append("join_key")
    kb.execute("UPDATE remote SET sync = %s WHERE crystal = %s", (keep == "full", lab))
    assert api.remote_key(kb, str(lab), agent=PERSON, moved=True)["keep"] == keep
    assert kb.execute("SELECT id, url, token, sync FROM remote WHERE crystal = %s", (lab,)).fetchone() == \
        (rid, "https://new.example.org", "new", keep == "full")
    # «Подключить» by key at the same address, after the access was closed there: the choice stays as well
    assert api.remote_key(kb, str(lab), agent=PERSON)["keep"] == keep
    assert kb.execute("SELECT sync FROM remote WHERE crystal = %s", (lab,)).fetchone()[0] is (keep == "full")
