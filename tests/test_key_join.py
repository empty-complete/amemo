"""Вход по ключу (net-10; «Доступ», «Вход по ключу», «Доказательство», «Копии»): доказательство подписано для этого
сервера, этого кристалла и этой минуты; вход никого не делает участником, исключённого не возвращает, закрытый с
другого компьютер не пускает; до «Впустить» на восстановленном сервере никто не входит; сервер без join_key
доказательства не получает; адрес не из файла, ссылки или crystal.mirror — 400 и ни одного запроса наружу; секрет не
уходит с компьютера."""
import json
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from amemo import key_join, keys, person_keys, remote, sync_docs, team
from test_person_keys import Who, present

pytest_plugins = ["test_service_write", "test_team_service"]   # фикстуры kb и world

SERVER = "https://team.example"


def _proof(kb, uid, who: Who, *, server=SERVER, crystal=None, at=None, nonce="nonce-0001", n=0) -> dict:
    c = who.computer(n)
    claim = {"what": "join", "at": at or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
             "server": server, "crystal": str(crystal or sync_docs.team_crystal(kb)), "uid": str(uid),
             "id": who.id, "key": c.id(), "nonce": nonce}
    return {"join": keys.sign_claim(c, claim), "keys": [who.person(uid, n), who.vouch(n)], "public": who.public()}


def _bound(kb, person: dict, seed: int = 21) -> Who:
    who = Who(seed)
    assert present(kb, person["uid"], who, "invite") == "bound"
    return who


def _join(kb, proof, device="Laptop"):
    return key_join.join(kb, proof, device=device, server=SERVER)


# --- база (GitHub) ---

def test_a_bound_member_joins_by_key_and_the_old_tokens_of_that_computer_go(kb, world):
    anna = world["member"]
    who = _bound(kb, anna)
    first = _join(kb, _proof(kb, anna["uid"], who, nonce="nonce-000a"))
    assert first["member"]["uid"] == anna["uid"] and first["member"]["role"] == "member"
    assert team.authenticate(kb, first["token"]).person == uuid.UUID(anna["uid"])
    second = _join(kb, _proof(kb, anna["uid"], who, nonce="nonce-000b"))
    assert team.authenticate(kb, first["token"]) is None and team.authenticate(kb, second["token"]) is not None
    assert kb.execute("SELECT count(*) FROM access_log WHERE action = 'join_key'").fetchone()[0] == 2


def test_a_cancel_of_a_former_id_this_server_never_knew_does_not_stop_the_login(kb, world):
    """read-7 keys-people-2: a stolen laptop revoked under the old id, then «Новый ключ», then this crystal joined."""
    anna = world["member"]
    who, former = _bound(kb, anna), Who(77)
    proof = _proof(kb, anna["uid"], who, nonce="nonce-old-cancel")
    proof["keys"].append(former.cancel(0))
    proof["public"] = {**proof["public"], **former.public()}
    assert _join(kb, proof)["member"]["uid"] == anna["uid"]


@pytest.mark.parametrize("change", ["server", "crystal", "clock", "nonce", "signature"])
def test_the_proof_holds_for_this_server_this_crystal_and_this_moment(kb, world, change):
    anna = world["member"]
    who = _bound(kb, anna)
    if change == "nonce":
        _join(kb, _proof(kb, anna["uid"], who, nonce="nonce-once"))
        proof = _proof(kb, anna["uid"], who, nonce="nonce-once")
    elif change == "signature":
        proof = _proof(kb, anna["uid"], who)
        proof["join"]["signed"] = proof["join"]["signed"].replace("nonce-0001", "nonce-0002")
    else:
        proof = _proof(kb, anna["uid"], who, server="https://other.example" if change == "server" else SERVER,
                       crystal=uuid.uuid4() if change == "crystal" else None,
                       at=(datetime.now(timezone.utc) - timedelta(minutes=6)).isoformat() if change == "clock"
                       else None)
    with pytest.raises(team.TeamError) as e:
        _join(kb, proof)
    assert e.value.code == "proof_invalid" and e.value.status == 400
    if change == "clock":
        assert e.value.extra["reason"] == "clock" and "server_time" in e.value.extra


def test_nobody_becomes_a_member_and_a_removed_one_does_not_come_back(kb, world):
    """Не участник с годным ключом, исключённый, id не bound здесь — один и тот же 403 key_refused."""
    stranger, who = str(uuid.uuid4()), Who(30)
    with pytest.raises(team.TeamError) as e:
        _join(kb, _proof(kb, stranger, who))
    assert e.value.code == "key_refused" and e.value.status == 403
    boris = world["member"]
    mine = _bound(kb, boris, 31)
    team.remove(kb, boris["uid"], actor=None)
    with pytest.raises(team.TeamError) as e:
        _join(kb, _proof(kb, boris["uid"], mine))
    assert e.value.code == "key_refused"
    assert kb.execute("SELECT removed_at IS NOT NULL FROM member WHERE person = %s",
                      (uuid.UUID(boris["uid"]),)).fetchone()[0]
    assert kb.execute("SELECT count(*) FROM member").fetchone()[0] == 3


def test_a_computer_closed_from_another_does_not_come_back_by_key(kb, world):
    anna = world["member"]
    who = _bound(kb, anna)
    made = _join(kb, _proof(kb, anna["uid"], who, nonce="nonce-000c"))
    kb.execute("UPDATE access_token SET revoked_at = now(), closed = true WHERE id = %s", (made["token_id"],))
    with pytest.raises(team.TeamError) as e:
        _join(kb, _proof(kb, anna["uid"], who, nonce="nonce-000d"))
    assert e.value.code == "key_refused"


def test_before_let_in_nobody_enters_by_key_after_it_they_do(kb, world):
    anna = world["member"]
    who = _bound(kb, anna)
    assert key_join.hold(kb, "2026-12-20T10:00:00Z")
    assert team.team_settings(kb, admin=True)["held"]["copied_at"] == "2026-12-20T10:00:00Z"
    with pytest.raises(team.TeamError) as e:
        _join(kb, _proof(kb, anna["uid"], who, nonce="nonce-000e"))
    assert e.value.code == "restored" and e.value.status == 409
    assert team.authenticate(kb, anna["token"]) is not None        # нынешние токены не тронуты
    key_join.admit(kb, actor=uuid.UUID(world["admin"]["uid"]), token=uuid.UUID(world["admin"]["token_id"]))
    assert key_join.held(kb) is None
    assert _join(kb, _proof(kb, anna["uid"], who, nonce="nonce-000f"))["token"]
    assert kb.execute("SELECT count(*) FROM access_log WHERE action = 'admit'").fetchone()[0] == 1


def test_an_old_client_joins_by_code_as_before(kb, world):
    """Код и proof вместе — обычный вход по коду: доказательство не нужно и не мешает."""
    made = team.join(kb, team.invite(kb, role="reader")["code"], name="Gleb")
    assert made["member"]["role"] == "reader"


def test_a_link_after_access_closed_lets_the_key_try_again_later(kb):
    """read-7 keys-people-3: remote._store (the road of every link) forgets «Доступ закрыт»."""
    from versions_support import cloud_crystal
    lab = cloud_crystal(kb)
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, role, sync, sync_state) VALUES "
               "(uuidv7(), 'lab', 'https://lab.example', '', %s, 'member', false, 'revoked')", (lab,))
    key_join.note(kb, lab, "closed")
    remote._store(kb, "https://lab.example", {"crystal": {"id": str(lab), "name": "lab"}, "token": "new",
                                              "member": {"role": "member"}}, None)
    assert key_join.noted(kb, lab) is None


# --- без базы ---

class _NoRows:
    """Соединение без строк: ни зеркала, ни запомненных отметок сервера."""

    autocommit = True

    def execute(self, *a, **kw):
        return self

    def fetchone(self):
        return None

    def fetchall(self):
        return []

    def transaction(self):
        import contextlib
        return contextlib.nullcontext()


def test_an_address_not_from_a_file_a_link_or_a_copy_is_refused_without_a_request(monkeypatch):
    def nothing(*a, **kw):
        raise AssertionError("no request may leave")
    monkeypatch.setattr(remote, "_request", nothing)
    crystal = str(uuid.uuid4())
    with pytest.raises(remote.RemoteError) as e:
        key_join.checked_address(_NoRows(), "https://evil.example", crystal)
    assert e.value.code == "address_unknown" and e.value.status == 400
    key_join.offer([("https://lab.example/", crystal)], uid=str(uuid.uuid4()))
    assert key_join.checked_address(_NoRows(), "https://LAB.example", crystal) == "https://lab.example"
    monkeypatch.setattr(key_join, "_clock", lambda: 10.0 ** 12)        # 10 минут прошли: файл вводят снова
    with pytest.raises(remote.RemoteError):
        key_join.checked_address(_NoRows(), "https://lab.example", crystal)


def test_a_server_without_join_key_is_never_sent_a_proof(monkeypatch):
    from amemo import identity, keyfile

    sent = []

    def answer(method, url, *, body=None, **kw):
        sent.append((method, url, body))
        return {"crystal": {"id": "x"}, "features": ["keys", "ask"], "key_sets": [keys.SET]}
    monkeypatch.setattr(remote, "_request", answer)
    monkeypatch.setattr(person_keys, "HOME", ["/nowhere"])
    monkeypatch.setattr(keyfile, "works", lambda: True)
    monkeypatch.setattr(identity, "show", lambda conn, agent: {"uid": str(uuid.uuid4()), "name": "Анна"})
    with pytest.raises(remote.RemoteError) as e:
        key_join.connect(_NoRows(), "https://old.example", uuid.uuid4(), agent="person:ann")
    assert e.value.code == "key_refused"
    assert [(m, u) for m, u, _ in sent] == [("POST", "https://old.example/api/v1/join/preview")]
    assert "proof" not in json.dumps([b for *_, b in sent])


def test_the_proof_carries_no_secret_and_a_new_nonce_each_time(monkeypatch):
    from amemo import keyfile

    who, uid = Who(40), uuid.uuid4()
    computer_secret, person_secret = bytes([9]) * 32, bytes([5]) * 16
    computer = keys.derive(computer_secret, "computer")
    person = keys.sign_claim(computer, {"what": "person", "at": "2026-12-26T10:00:00Z", "uid": str(uid),
                                        "id": who.id, "key": computer.id()})
    doc = {"computer": {"id": computer.id(), "secret": keys.b64url(computer_secret)},
           "person": {"state": "open", "id": who.id, "secret": keys.b64url(person_secret)}}
    monkeypatch.setattr(person_keys, "own_statements", lambda conn, state, u: ([person], {}))
    monkeypatch.setattr(keyfile, "read", lambda state: doc)
    monkeypatch.setattr(keyfile, "_bytes", lambda text, size=None: keys.unb64url(text))
    one = key_join.proof(_NoRows(), "/state", uid, server=SERVER, crystal=uuid.uuid4())
    two = key_join.proof(_NoRows(), "/state", uid, server=SERVER, crystal=uuid.uuid4())
    text = json.dumps([one, two])
    for secret in (computer_secret, person_secret):
        assert keys.b64url(secret) not in text and secret.hex() not in text
    assert keys.check(one["join"], "join", computer.public()) == keys.FITS
    claims = [keys.parse_signed(p["join"]["signed"]) for p in (one, two)]
    assert claims[0]["nonce"] != claims[1]["nonce"] and claims[0]["server"] == SERVER


def test_the_crystals_of_an_entered_key_file_offer_only_their_own_addresses(monkeypatch):
    """Ввести ключ (net-10): кристаллы файла получают строки «Подключить»; адрес для POST /remotes/key — только из
    файла, и до нажатия ни одного запроса наружу."""
    from amemo import keyfile

    def nothing(*a, **kw):
        raise AssertionError("no request may leave before «Подключить»")
    monkeypatch.setattr(remote, "_request", nothing)
    lab, kitchen = str(uuid.uuid4()), str(uuid.uuid4())
    rows = keyfile._offer(_NoRows(), uuid.uuid4(), [
        {"id": lab, "name": "Лаборатория", "url": "https://lab.example/"},
        {"id": kitchen, "name": "Кухня", "url": "ftp://kitchen.example"},      # не адрес сервера: строки нет
        {"id": "not a uuid", "name": "?", "url": "https://x.example"},
    ])
    assert rows == [{"id": lab, "name": "Лаборатория", "url": "https://lab.example", "connected": False}]
    assert key_join.checked_address(_NoRows(), "https://lab.example", lab) == "https://lab.example"
    with pytest.raises(remote.RemoteError) as e:                         # адрес страницы, а не файла
        key_join.checked_address(_NoRows(), "https://evil.example", lab)
    assert e.value.code == "address_unknown"


def test_go_to_a_moved_crystal_logs_in_by_key_only_at_the_checked_address(monkeypatch):
    """«Перейти» (net-10, net-17): адрес — из утверждения владельца, проверенного здесь (about.moved); нет его — 400
    address_unknown и ни одного запроса наружу; отказ нового сервера не ставит «Доступ закрыт»."""
    from amemo import about, api

    def nothing(*a, **kw):
        raise AssertionError("no request may leave")
    monkeypatch.setattr(remote, "_request", nothing)
    crystal = uuid.uuid4()
    monkeypatch.setattr(about, "moved", lambda conn, cid: None)
    with pytest.raises(remote.RemoteError) as e:
        api.remote_key(_NoRows(), str(crystal), agent="person:ann", moved=True)
    assert e.value.code == "address_unknown" and e.value.status == 400
    went, notes = [], []
    monkeypatch.setattr(about, "moved", lambda conn, cid: {"url": "https://new.example", "host": "new.example",
                                                           "n": 2, "from": "server"})
    monkeypatch.setattr(key_join, "note", lambda conn, c, outcome: notes.append(outcome))

    def refused(conn, url, c, *, agent, moved=False, brief=False):
        went.append((url, c, moved))
        raise remote.RemoteError("refused", code="key_refused", status=403)
    monkeypatch.setattr(key_join, "connect", refused)
    with pytest.raises(remote.RemoteError):
        api.remote_key(_NoRows(), str(crystal), agent="person:ann", moved=True)
    assert went == [("https://new.example", crystal, True)] and notes == []


def test_a_new_connection_forgets_the_closed_note_and_the_paused_tries(monkeypatch):
    """read-7 keys-people-3: after «Доступ закрыт» the person comes back by a link; a later 401 tries the key again."""
    deleted = []

    class _Meta(_NoRows):
        def execute(self, sql, params=None):
            if sql.startswith("DELETE FROM meta"):
                deleted.append(params[0])
            return self
    crystal = uuid.uuid4()
    monkeypatch.setitem(key_join._TRIES, "lab", (0.0, float("inf")))
    key_join.forget(_Meta(), crystal, "lab")
    assert deleted == [f"key_join:{crystal}"] and "lab" not in key_join._TRIES
