"""Ключ на сервере и компьютеры (net-6; спецификация 2026-12-24-amemo-person-keys-design, «Ключ на сервере»,
«Компьютеры», «Сбои»): таблица how × состояние id, 7 дней, замены, которые не принимаются, один id у двух uid,
21-й и шестой за сутки компьютер, PUT без изменений не пишет sync_log, отзыв закрывает токены, «Принять» и
«Отклонить», поле keys документа person."""
import uuid
from datetime import timedelta

import pytest

from amemo import keys, limits, person_keys, sync_docs, team


pytest_plugins = ["test_service_write", "test_team_service"]   # фикстуры kb и world

AT = "2026-12-26T10:00:00Z"


class Who:
    """Человек с секретом и компьютерами: оболочки утверждений и открытые ключи."""

    def __init__(self, seed: int):
        self.pair = keys.derive(bytes([seed]) * 16, "identity")
        self.id = self.pair.id()
        self.computers: list = []

    def computer(self, n: int = 0):
        while len(self.computers) <= n:
            self.computers.append(keys.derive(bytes([len(self.computers) + 7, self.id.encode()[0]]) * 16,
                                              "computer"))
        return self.computers[n]

    def person(self, uid, n: int = 0) -> dict:
        c = self.computer(n)
        return keys.sign_claim(c, {"what": "person", "at": AT, "uid": str(uid), "id": self.id, "key": c.id()})

    def vouch(self, n: int = 0) -> dict:
        return keys.sign_claim(self.pair, {"what": "computer", "at": AT, "id": self.id, "key": self.computer(n).id()})

    def cancel(self, n: int, at: str = AT) -> dict:
        return keys.sign_claim(self.pair, {"what": "cancel", "at": at, "id": self.id, "key": self.computer(n).id()})

    def public(self) -> dict:
        out = {self.id: keys.b64url(self.pair.public())}
        out.update({c.id(): keys.b64url(c.public()) for c in self.computers})
        return out


def replace(old: Who, new: Who, uid, why="lost") -> dict:
    return keys.sign_claim(old.pair, {"what": "replace", "at": AT, "uid": str(uid), "from": old.id, "to": new.id,
                                      "why": why}, pair_to=new.pair)


def principal(kb, person: dict) -> team.Principal:
    return team.Principal(token_id=uuid.UUID(person["token_id"]), person=uuid.UUID(person["uid"]),
                          agent=person["agent"], name=None, role="member")


def put(kb, person: dict, who: Who, *statements, n: int = 0, stolen: bool = False) -> dict:
    who.computer(n)
    body = {"statements": list(statements) or [who.person(person["uid"], n), who.vouch(n)], "public": who.public()}
    if stolen:
        body["stolen"] = True
    return person_keys.put(kb, principal(kb, person), body, crystal=sync_docs.team_crystal(kb))


def state_of(kb, uid, id_) -> str | None:
    row = kb.execute("SELECT state FROM person_key WHERE person = %s AND id = %s AND crystal IS NOT NULL",
                     (uuid.UUID(str(uid)), id_)).fetchone()
    return row[0] if row else None


def present(kb, uid, who: Who, how: str, n: int = 0) -> str:
    who.computer(n)
    person_keys.keep_public(kb, who.public())
    with kb.transaction():
        return person_keys.present(kb, uuid.UUID(str(uid)), {"person": who.person(uid, n), "computer": who.vouch(n)},
                                   how, crystal=sync_docs.team_crystal(kb))


@pytest.mark.parametrize("how,first,second_new,second_old", [
    ("invite", "bound", "waiting", "bound"),
    ("author", "bound", "bound", "barred"),
    ("device_admin", "bound", "bound", "barred"),
    ("device_own", "waiting", "waiting", "bound"),
    ("put", "waiting", "waiting", "bound"),
])
def test_every_cell_of_how(kb, world, how, first, second_new, second_old):
    """Новый id и id у человека с принятым: таблица how; тот же принятый id — добавляется компьютер; barred — отказ."""
    uid = world["member"]["uid"]
    a, b = Who(1), Who(2)
    assert present(kb, uid, a, how) == first
    if first != "bound":
        kb.execute("UPDATE person_key SET state = 'bound' WHERE id = %s", (a.id,))
    assert present(kb, uid, b, how) == second_new
    assert state_of(kb, uid, a.id) == second_old
    if state_of(kb, uid, a.id) == "bound":
        assert present(kb, uid, a, how, n=1) == "bound"           # тот же id: второй компьютер
        assert kb.execute("SELECT count(*) FROM computer_key WHERE id = %s", (a.id,)).fetchone()[0] == 2
    else:
        with pytest.raises(person_keys.KeysRefused) as e:
            present(kb, uid, a, how, n=1)
        assert e.value.code == "barred"


def test_first_presentation_of_a_token_is_its_join(kb, world):
    """Участник вошёл по обычному приглашению: первый PUT — bound сразу, ключ записан в токен; второй PUT без
    изменений — same и ни одной строки sync_log."""
    anna, who = world["member"], Who(3)
    out = put(kb, anna, who)
    assert out["results"] == ["kept", "kept"] and out["ids"][0]["state"] == "bound"
    key = kb.execute("SELECT key FROM access_token WHERE id = %s", (anna["token_id"],)).fetchone()[0]
    assert key == who.computer(0).id()
    seq = kb.execute("SELECT max(seq) FROM sync_log").fetchone()[0]
    again = put(kb, anna, who)
    assert again["results"] == ["same", "same"] and not again["changed"]
    assert kb.execute("SELECT max(seq) FROM sync_log").fetchone()[0] == seq


def test_person_only_for_the_uid_of_the_token(kb, world):
    vera, boris = world["reader"], world["member"]
    who = Who(4)
    out = put(kb, vera, who, who.person(boris["uid"]), who.vouch())
    assert out["results"][0] == "refused" and state_of(kb, boris["uid"], who.id) is None


def test_waiting_becomes_bound_after_seven_days_only_alone(kb, world):
    uid = world["member"]["uid"]
    a = Who(5)
    assert present(kb, uid, a, "put") == "waiting"
    crystal = sync_docs.team_crystal(kb)
    assert person_keys.accept_by_time(kb, crystal) == 0
    kb.execute("UPDATE person_key SET seen = now() - %s WHERE id = %s", (timedelta(days=limits.ID_AUTO_DAYS, hours=1),
                                                                        a.id))
    b = Who(6)
    present(kb, uid, b, "put")                                   # второй id — ждут оба
    assert person_keys.accept_by_time(kb, crystal) == 0
    kb.execute("DELETE FROM person_key WHERE id = %s", (b.id,))
    assert person_keys.accept_by_time(kb, crystal) == 1 and state_of(kb, uid, a.id) == "bound"
    row = kb.execute("SELECT detail FROM access_log WHERE action = 'key_accept' ORDER BY id DESC LIMIT 1").fetchone()
    assert row[0]["by"] == "time"


def test_replaces_that_are_never_taken(kb, world):
    """waiting и сразу replace — ждёт администратора; от barred — отказ; вторая другая замена — отказ."""
    uid = uuid.UUID(world["member"]["uid"])
    crystal = sync_docs.team_crystal(kb)
    a, b, c = Who(7), Who(8), Who(9)
    present(kb, uid, a, "invite")
    present(kb, uid, b, "put")
    person_keys.keep_public(kb, {**a.public(), **b.public(), **c.public()})
    with kb.transaction():
        assert person_keys.apply_replace(kb, uid, crystal, replace(a, b, uid)) == "kept"
    assert state_of(kb, uid, a.id) == "bound" and state_of(kb, uid, b.id) == "waiting"   # b не «знали»
    with kb.transaction():
        assert person_keys.apply_replace(kb, uid, crystal, replace(a, c, uid)) == "refused"
        assert person_keys.apply_replace(kb, uid, crystal, replace(b, a, uid)) == "refused"   # от waiting
    kb.execute("UPDATE person_key SET state = 'barred' WHERE id = %s", (b.id,))
    with kb.transaction():
        assert person_keys.apply_replace(kb, uid, crystal, replace(b, c, uid)) == "refused"


def test_one_id_for_two_uids_is_not_an_error(kb, world):
    who = Who(10)
    present(kb, world["member"]["uid"], who, "invite")
    # another uid presented this id first: the second waits for the administrator, who lets it in
    assert present(kb, world["reader"]["uid"], who, "invite") == "waiting"
    assert present(kb, world["reader"]["uid"], who, "device_admin") == "bound"
    same = person_keys.waiting(kb, sync_docs.team_crystal(kb))["same"]
    assert same == [{"id": who.id, "uids": sorted([world["member"]["uid"], world["reader"]["uid"]])}]


def test_twenty_first_computer_and_sixth_a_day(kb, world):
    uid = world["member"]["uid"]
    who = Who(11)
    for n in range(limits.COMPUTERS):
        if n and n % limits.COMPUTERS_A_DAY == 0:
            with pytest.raises(person_keys.KeysRefused) as e:          # шестой за сутки
                present(kb, uid, who, "invite", n=n)
            assert e.value.code == "too_many"
            kb.execute("UPDATE computer_key SET first_seen = first_seen - interval '2 days'")
        present(kb, uid, who, "invite", n=n)
    kb.execute("UPDATE computer_key SET first_seen = first_seen - interval '2 days'")
    with pytest.raises(person_keys.KeysRefused) as e:                  # двадцать первый
        present(kb, uid, who, "invite", n=limits.COMPUTERS)
    assert e.value.code == "too_many"


def test_cancel_closes_the_tokens_of_that_key_and_counts_from_the_earlier_time(kb, world):
    anna, who = world["member"], Who(12)
    put(kb, anna, who)
    future = "2099-01-01T00:00:00Z"
    out = put(kb, anna, who, who.cancel(0, at=future))
    assert out["results"] == ["kept"]
    revoked, closed = kb.execute("SELECT revoked_at IS NOT NULL, closed FROM access_token WHERE id = %s",
                                 (anna["token_id"],)).fetchone()
    assert revoked and closed
    cancelled = kb.execute("SELECT cancelled < now() + interval '1 minute' FROM computer_key WHERE key = %s",
                           (who.computer(0).id(),)).fetchone()[0]
    assert cancelled                                             # не 2099: меньшее из at и времени сервера


def test_accept_and_decline(kb, world):
    uid = uuid.UUID(world["member"]["uid"])
    crystal = sync_docs.team_crystal(kb)
    admin = uuid.UUID(world["admin"]["uid"])
    a, b, c = Who(13), Who(14), Who(15)
    present(kb, uid, a, "invite")
    present(kb, uid, b, "put")
    rows = person_keys.waiting(kb, crystal)["waiting"]
    assert [(r["id"], r["first"]) for r in rows] == [(b.id, False)]
    assert person_keys.waiting_count(kb, crystal)["waiting"] == 1
    person_keys.decide(kb, crystal, uid, b.id, True, actor=admin)
    assert state_of(kb, uid, b.id) == "bound" and state_of(kb, uid, a.id) == "barred"

    put(kb, world["member"], b)
    original = uuid.UUID(world["member"]["token_id"])

    def join_device(label, issuer):
        invitation = team.invite(kb, member=uid, actor=uid, token=issuer)
        device = team.join(kb, invitation["code"], uid=str(uid), device=label)
        return uuid.UUID(device["token_id"])

    first, second = join_device("phone", original), join_device("laptop", original)
    for n, token in enumerate((first, second), 1):
        put(kb, {**world["member"], "token_id": str(token)}, c, n=n)
    child = join_device("tablet", first)
    agent = uuid.UUID(team.agent_token(kb, uid, "helper", token=child)["token_id"])
    unused = team.invite(kb, member=uid, actor=uid, token=second)
    waiting = person_keys.waiting(kb, crystal)["waiting"]
    assert [(r["id"], r["shown"]) for r in waiting] == [(c.id, keys.shown(c.id))]
    person_keys.decide(kb, crystal, uid, c.id, False, actor=admin)
    assert state_of(kb, uid, c.id) == "barred" and state_of(kb, uid, b.id) == "bound"
    for token in (first, second, child, agent, original):
        state = kb.execute("SELECT revoked_at IS NOT NULL, closed FROM access_token WHERE id = %s",
                           (token,)).fetchone()
        assert state == ((False, False) if token == original else (True, True))
    assert kb.execute("SELECT 1 FROM invitation WHERE id = %s", (unused["id"],)).fetchone() is None


def test_the_person_document_carries_keys_when_the_row_is_the_person(kb, world):
    """Строка журнала — сам человек: документ person с полем keys; ожидающего id в нём нет; при записях (строка не о
    человеке) документ прежний."""
    anna, who = world["member"], Who(16)
    uid = uuid.UUID(anna["uid"])
    crystal = sync_docs.team_crystal(kb)
    put(kb, anna, who)
    other = Who(17)
    put(kb, anna, other, other.person(anna["uid"]), other.vouch())           # ждёт: участникам не уходит
    put(kb, anna, who, who.cancel(0))
    assert kb.execute("SELECT count(*) FROM sync_log WHERE kind = 'person' AND ref = %s", (uid,)).fetchone()[0] >= 1
    plain = sync_docs._person_rows(kb, [uid], [], crystal=crystal, journal=set())
    assert "keys" not in plain[0]
    doc = sync_docs._person_rows(kb, [uid], [], crystal=crystal, journal={uid})[0]
    field = doc["keys"]
    assert [i["id"] for i in field["ids"]] == [who.id]
    whats = sorted(keys.parse_signed(e["signed"])["what"] for e in field["statements"])
    assert whats == ["cancel", "computer", "person"]   # computer — ключа, подписавшего тексты, или отозванного
    assert set(field["public"]) >= {who.id, who.computer(0).id()}


def test_state_names_the_mark_and_the_waiting_for_an_administrator(kb, world):
    anna, who = world["member"], Who(18)
    put(kb, anna, who)
    st = sync_docs.state(kb, "admin", None, person=uuid.UUID(anna["uid"]))
    assert "keys" in st["features"] and st["key_sets"] == [keys.SET]
    assert st["keys_mark"] == person_keys.mine(kb, uuid.UUID(anna["uid"]), sync_docs.team_crystal(kb))["keys_mark"]
    assert st["team_ids"]["waiting"] == 0


class _Conn:
    """Соединение без базы: каждая выборка находит строку, транзакция — пустой контекст."""

    def __init__(self):
        self.sql: list[str] = []
        self.uid = uuid.uuid4()

    def execute(self, sql, params=()):
        self.sql.append(sql)
        return self

    def fetchone(self):
        return (self.uid,)

    def transaction(self):
        import contextlib
        return contextlib.nullcontext()


def team_token(person, device: str, **extra) -> dict:
    return {"id": str(uuid.uuid4()), "person": str(person), "device": device, "created_at": AT,
            "last_used_at": None, "revoked_at": None, **extra}


def revoked_tokens(*tokens: dict) -> dict:
    return {"tokens": [{**t, "revoked_at": "2026-12-26T10:01:00Z", "closed": True} for t in tokens],
            "invitations_deleted": 0}


def test_revoke_closes_access_on_a_computer_without_its_own_key(monkeypatch):
    """keys-3: второй компьютер, подключённый до обновления, своего ключа не имеет — «Отозвать» без пароля всё равно
    закрывает токены украденного на каждом сервере."""
    from types import SimpleNamespace

    from amemo import keyfile

    lost = keys.derive(b"\x05" * 32, "computer").id()
    remote = SimpleNamespace(name="lab", crystal=uuid.uuid4(), state=None)
    closed = []
    monkeypatch.setattr(keyfile, "_own", lambda conn: None)
    monkeypatch.setattr(keyfile, "read", lambda state: None)
    monkeypatch.setattr(person_keys, "_remotes", lambda conn: [remote])
    monkeypatch.setattr(person_keys, "_close_there", lambda conn, r, key, t=None: closed.append(key) or True)
    got = person_keys.revoke(_Conn(), None, uuid.uuid4(), lost)
    assert closed == [lost]
    assert got["crystals"] == [{"crystal": str(remote.crystal), "name": "lab", "state": "closed"}]
    with pytest.raises(person_keys.KeysRefused):   # подписать cancel без ключа по-прежнему нечем
        person_keys.revoke(_Conn(), None, uuid.uuid4(), lost, secret=b"\x01" * 32)


def test_retry_sends_the_signed_cancel_again_and_a_disconnected_crystal_does_not_wait(monkeypatch):
    """keys-access-1: «Повторить» — тот же вызов без секрета. Кристалл без связи ждёт дальше, подписанный раньше
    cancel уходит снова; отключённый здесь не ждёт: повторить нечем, «закройте на его сервере»."""
    from types import SimpleNamespace

    from amemo import keyfile

    lost = keys.derive(b"\x05" * 32, "computer").id()
    brief = SimpleNamespace(name="kitchen", crystal=uuid.uuid4(), state="offline")
    gone = SimpleNamespace(name="lab", crystal=uuid.uuid4(), state="detached")
    asked, pushed = [], []

    def silent(conn, r, key, t=None):
        asked.append(r.name)
        raise OSError("no connection")
    monkeypatch.setattr(keyfile, "_own", lambda conn: None)
    monkeypatch.setattr(keyfile, "read", lambda state: None)
    monkeypatch.setattr(person_keys, "_remotes", lambda conn: [brief, gone])
    monkeypatch.setattr(person_keys, "_close_there", silent)
    monkeypatch.setattr(person_keys, "_push_all", lambda conn, transports=None, lost=(): pushed.append(True))
    got = person_keys.revoke(_Conn(), None, uuid.uuid4(), lost)
    assert [c["state"] for c in got["crystals"]] == ["waiting", "unknown"]
    assert asked == ["kitchen"] and pushed == [True] and got["signed"] is False


@pytest.mark.parametrize("failure", ["offline", "GET", "POST"])
def test_revoke_waits_for_a_silent_or_refusing_server_and_retries_in_brief(monkeypatch, failure):
    """Без связи и при 403 на чтение или закрытие доступов результат один. Повтор возможен и без обмена."""
    from types import SimpleNamespace

    from amemo import keyfile, sync

    lost = keys.derive(b"\x05" * 32, "computer").id()
    remote = SimpleNamespace(id=uuid.uuid4(), name="lab", crystal=uuid.uuid4(), state=None, sync=False)
    conn = _Conn()
    laptop = team_token(conn.uid, "laptop", key=lost)
    calls = []

    def request(method, path, json_body=None):
        calls.append((method, path, json_body))
        if failure == "offline":
            raise sync.TransportError("no answer")
        if method == failure:
            return sync.Answer(403, b"")
        body = {"tokens": [laptop], "device_invitations": []} if method == "GET" else revoked_tokens(laptop)
        return SimpleNamespace(status=200, json=lambda: body)

    monkeypatch.setattr(keyfile, "_own", lambda conn: None)
    monkeypatch.setattr(keyfile, "read", lambda state: None)
    monkeypatch.setattr(person_keys, "_remotes", lambda conn: [remote])
    monkeypatch.setattr(person_keys, "_push_all", lambda *args: None)
    transports = {remote.name: SimpleNamespace(request=request)}
    get = ("GET", "/api/v1/team/tokens", None)
    post = ("POST", "/api/v1/team/tokens/revoke", {"tokens": [laptop["id"]]})
    result = person_keys.revoke(conn, None, conn.uid, lost, transports=transports)
    assert result["crystals"][0]["state"] == "waiting"
    assert calls == ([get, post] if failure == "POST" else [get])
    assert not any("array_remove" in sql for sql in conn.sql)

    calls.clear()
    failure = None
    result = person_keys.revoke(conn, None, conn.uid, lost, transports=transports)
    assert result["crystals"][0]["state"] == "closed"
    assert calls == [get, post]
    assert any("array_remove" in sql for sql in conn.sql)


def test_revoke_writes_what_waits_before_it_asks_a_server(monkeypatch):
    """a20: список полон до первого запроса — amemo, закрытый посреди, закроет остальное следующим обменом. Уходит из
    него только дошедшее; отключённый здесь кристалл не ждёт никогда."""
    from types import SimpleNamespace

    from amemo import keyfile, sync

    class Row(_Conn):
        closing: list = []

        def execute(self, sql, params=()):
            if "SET closing = %s" in sql:
                self.closing = list(params[0])
            elif "SET closing = array_remove" in sql:
                self.closing.remove(params[0])
            return super().execute(sql, params)

    servers = [("kitchen", "offline"), ("lab", None), ("store", None), ("old", "detached")]
    kitchen, lab, store, gone = (SimpleNamespace(name=n, crystal=uuid.uuid4(), state=s) for n, s in servers)
    conn, seen, skipped = Row(), [], []

    def close(conn, r, key, t=None):
        seen.append((r.name, list(conn.closing)))
        if r is kitchen:
            raise sync.TransportError("no answer")
        return "unknown" if r is store else True
    monkeypatch.setattr(keyfile, "_own", lambda conn: None)
    monkeypatch.setattr(keyfile, "read", lambda state: None)
    monkeypatch.setattr(person_keys, "_remotes", lambda conn: [kitchen, lab, store, gone])
    monkeypatch.setattr(person_keys, "_close_there", close)
    monkeypatch.setattr(person_keys, "_push_all", lambda conn, transports, lost: skipped.append(lost))
    got = person_keys.revoke(conn, None, uuid.uuid4(), keys.derive(b"\x05" * 32, "computer").id())
    person_keys.retry_closing(conn, gone, None)
    connected = [kitchen.crystal, lab.crystal, store.crystal]
    assert sorted(seen) == [(name, connected) for name in ("kitchen", "lab", "store")]
    assert conn.closing == [kitchen.crystal, store.crystal] and skipped == [{"kitchen", "old"}]
    assert [c["state"] for c in got["crystals"]] == ["waiting", "closed", "unknown", "unknown"]


def test_another_computer_on_the_same_server_does_not_invalidate_a_confirmation(kb, tmp_path):
    from types import SimpleNamespace

    from amemo import sync
    from test_rights import server_crystal

    lab = server_crystal(kb, "lab")
    uid, who = uuid.uuid4(), Who(57)
    first, second = who.computer(0).id(), who.computer(1).id()
    kb.execute("INSERT INTO computer_key (id, key, person, closing) VALUES (%s, %s, %s, %s), (%s, %s, %s, NULL)",
               (who.id, first, uid, [lab], who.id, second, uid))
    unknown = SimpleNamespace(request=lambda *args: sync.Answer(200, b'{"tokens":[{"id":"legacy"}]}'))
    replies = []

    def delayed(method, path):
        replies.append(person_keys.revoke(kb, tmp_path, uid, second, transports={"lab": unknown}))
        return sync.Answer(200, b'{"tokens":[]}')

    person_keys.retry_closing(kb, sync.get(kb, "lab"), SimpleNamespace(request=delayed))
    assert replies[0]["crystals"][0]["state"] == "unknown"
    assert dict(kb.execute("SELECT key, closing FROM computer_key WHERE id = %s", (who.id,))) == {
        first: [], second: [lab]}


def test_a_silent_server_holds_a_press_for_a_short_time(monkeypatch):
    """a20: «Отозвать» ждёт молчащий сервер KEYS_WAIT, а не минуту обмена, спрашивает остальные в то же время и второй
    раз, с cancel, к молчащему не идёт. «Да» и «Повторить» шлют тем же коротким путём."""
    import threading
    from types import SimpleNamespace

    from amemo import keyfile, limits, sync

    class Silent:
        def __init__(self):
            self.timeout, self.asked = 60.0, []

        def request(self, method, path, **kw):
            both.wait(5)                                           # по очереди второй сервер сюда не придёт
            self.asked.append((path, self.timeout))
            raise sync.TransportError("no answer", sent=True)

    both = threading.Barrier(2)
    ways = {"kitchen": Silent(), "lab": Silent()}
    remotes = [SimpleNamespace(name=n, crystal=uuid.uuid4(), state=None) for n in ways]
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: ways[name])
    monkeypatch.setattr(keyfile, "_own", lambda conn: None)
    monkeypatch.setattr(keyfile, "read", lambda state: None)
    monkeypatch.setattr(person_keys, "_remotes", lambda conn: remotes)
    got = person_keys.revoke(_Conn(), None, uuid.uuid4(), keys.derive(b"\x05" * 32, "computer").id())
    assert [c["state"] for c in got["crystals"]] == ["waiting", "waiting"]
    assert [w.asked for w in ways.values()] == [[("/api/v1/team/tokens", limits.KEYS_WAIT)]] * 2
    person_keys._push_all(_Conn())
    assert [w.asked[1:] for w in ways.values()] == [[("/api/v1/sync/state", limits.KEYS_WAIT)]] * 2
    bare = object()                                                # у транспорта теста срока может не быть
    assert sync.within(bare, 1.0) is bare


@pytest.mark.parametrize("body", [{}, {"tokens": None}, {"tokens": {}}, {"tokens": ""}, {"tokens": []}])
def test_only_an_actual_empty_list_confirms_that_no_token_is_left(body):
    from types import SimpleNamespace

    calls = []

    def request(method, path, **kwargs):
        calls.append((method, path))
        return SimpleNamespace(status=200, json=lambda: body)

    result = person_keys._close_there(_Conn(), SimpleNamespace(id=uuid.uuid4()), "K" * 43,
                                      SimpleNamespace(request=request))
    assert result is (body == {"tokens": []})
    assert calls == [("GET", "/api/v1/team/tokens")]


def test_revoke_needs_confirmation_for_every_token_of_the_lost_computer():
    from types import SimpleNamespace

    import contract

    conn, remote = _Conn(), SimpleNamespace(id=uuid.uuid4())
    lost = keys.derive(b"\x05" * 32, "computer").id()
    laptop = team_token(conn.uid, "laptop", key=lost)
    child = team_token(conn.uid, "child", via=laptop["id"])
    here = team_token(conn.uid, "here", key=lost, current=True)
    old = team_token(conn.uid, "old", key=lost, revoked_at=AT)
    listed = {"tokens": [child, here, laptop, old], "device_invitations": []}
    contract.component("TeamTokenList", listed)
    ids = sorted([laptop["id"], child["id"]])

    def close(reply):
        calls = []

        def request(method, path, json_body=None):
            calls.append((method, path, json_body))
            return SimpleNamespace(status=200, json=lambda: listed if method == "GET" else reply)

        result = person_keys._close_there(conn, remote, lost, SimpleNamespace(request=request))
        assert calls == [("GET", "/api/v1/team/tokens", None),
                         ("POST", "/api/v1/team/tokens/revoke", {"tokens": ids})]
        return result

    full = revoked_tokens(laptop, child)
    full["tokens"].sort(key=lambda t: t["id"], reverse=True)
    first, second = full["tokens"]
    first.pop("closed")
    second["closed"] = False              # the token was already revoked when the POST arrived
    schema = contract.response_ref("/team/tokens/revoke", "post", 200, "application/json")
    assert schema is not None
    contract.validate(full, schema)
    assert close(full) is True
    for bad in (None, [], {}, {"tokens": full["tokens"]}, {**full, "invitations_deleted": False}):
        assert close(bad) is False, bad
    for invalid in (None, {}, "", [], [first], [first, first], [first, None], [first, second, first],
                    [first, {**second, "id": old["id"]}]):
        assert close({**full, "tokens": invalid}) is False, invalid
    for field in ("id", "person", "device", "created_at", "last_used_at", "revoked_at"):
        partial = {k: v for k, v in second.items() if k != field}
        assert close({**full, "tokens": [first, partial]}) is False, field
    for change in ({"revoked_at": None, "closed": True}, {"revoked_at": "bad"}, {"revoked_at": True},
                   {"person": "bad"}, {"last_used_at": "bad"}):
        assert close({**full, "tokens": [first, {**second, **change}]}) is False, change


def test_revoke_does_not_say_closed_while_a_token_without_a_key_is_left():
    """keys-1: сервер 0.1.0a18 ключей токенов не отдаёт (или токен после нового подключения ключа ещё не получил) —
    «Отозвать» отвечает «закройте на его сервере», а не «закрыто»; свой токен (current) не закрывается."""
    from types import SimpleNamespace

    conn = _Conn()
    tokens = [team_token(conn.uid, "lost"), team_token(conn.uid, "mine", current=True)]

    def request(method, path, **kwargs):
        assert (method, path) == ("GET", "/api/v1/team/tokens")
        return SimpleNamespace(status=200, json=lambda: {"tokens": tokens, "device_invitations": []})

    t = SimpleNamespace(request=request)
    remote = SimpleNamespace(id=uuid.uuid4(), name="lab", crystal=uuid.uuid4())
    assert person_keys._close_there(conn, remote, "K" * 43, t) == "unknown"


def test_a_forged_computer_statement_beside_a_genuine_one_is_not_stored(kb, world):
    """keys-6: участник кладёт рядом с подлинным computer чужого id V поддельный {V, свой ключ} — сервер проверяет
    каждое утверждение, подделка не хранится и vouched её не признаёт."""
    victim, attacker = Who(30), Who(31)
    boris = world["member"]
    k = attacker.computer(0)
    claim = {"what": "person", "at": AT, "uid": boris["uid"], "id": victim.id, "key": k.id()}
    person = keys.sign_claim(k, claim)
    genuine = victim.vouch(0)
    forged = {"signed": keys.sign_claim(victim.pair, {"what": "computer", "at": AT, "id": victim.id,
                                                       "key": k.id()})["signed"], "sig": keys.b64url(b"\x00" * 64)}
    body = {"statements": [person, genuine, forged], "public": {**victim.public(), **attacker.public()}}
    person_keys.put(kb, principal(kb, boris), body, crystal=sync_docs.team_crystal(kb))
    assert not person_keys.vouched(kb, victim.id, k.id())


def test_closing_a_key_closes_what_came_from_its_token(kb, world):
    """keys-7: токен закрытого ключа не оставляет ни токена для AI, взятого им, ни неиспользованного кода устройства."""
    anna, who = world["member"], Who(32)
    put(kb, anna, who)
    mine = uuid.UUID(anna["token_id"])
    ai = team.agent_token(kb, uuid.UUID(anna["uid"]), "helper", token=mine)
    code = team._invite(kb, role=None, member=uuid.UUID(anna["uid"]), expires=timedelta(hours=24),
                        actor=uuid.UUID(anna["uid"]), by_token=mine)
    with kb.transaction():
        person_keys._close_tokens(kb, uuid.UUID(anna["uid"]), who.computer(0).id(), actor=None)
    revoked, closed = kb.execute("SELECT revoked_at IS NOT NULL, closed FROM access_token WHERE id = %s",
                                 (uuid.UUID(ai["token_id"]),)).fetchone()
    assert revoked and closed
    assert kb.execute("SELECT 1 FROM invitation WHERE id = %s", (uuid.UUID(code["id"]),)).fetchone() is None


def test_an_id_another_uid_presented_first_waits_and_is_not_accepted_by_time(kb, world):
    """repairs-net-2: Anna's id X waits (a member from before the update, how = put); Eve, newly invited, presents
    the same X with her own computer key. Eve's row waits too, and only Anna's is accepted by time."""
    anna, eve = world["member"]["uid"], world["reader"]["uid"]
    x = Who(8)
    assert present(kb, anna, x, "put") == "waiting"
    assert present(kb, eve, x, "invite", n=1) == "waiting"
    crystal = sync_docs.team_crystal(kb)
    days = limits.ID_AUTO_DAYS
    kb.execute("UPDATE person_key SET seen = now() - %s WHERE person = %s AND id = %s",
               (timedelta(days=days + 1), uuid.UUID(str(anna)), x.id))
    kb.execute("UPDATE person_key SET seen = now() - %s WHERE person = %s AND id = %s",
               (timedelta(days=days, hours=1), uuid.UUID(str(eve)), x.id))
    assert person_keys.accept_by_time(kb, crystal) == 1
    assert state_of(kb, anna, x.id) == "bound" and state_of(kb, eve, x.id) == "waiting"


# --- второй компьютер ---

def test_a_presented_computer_changes_the_mark_and_counts_as_vouched_only_after_the_signature(kb, world):
    """Первый компьютер читает расклад по keys_mark: ключ второго, пришедший без подписи, меняет её («Ноутбук ваш?»),
    но заверенным не считается, пока подписи нет."""
    anna, who = world["member"], Who(33)
    uid, crystal = uuid.UUID(anna["uid"]), sync_docs.team_crystal(kb)
    put(kb, anna, who)
    before = person_keys.server_mark(kb, uid, crystal)
    put(kb, anna, who, who.person(uid, 1), n=1)
    presented = person_keys.server_mark(kb, uid, crystal)
    assert presented != before and not person_keys.vouched(kb, who.id, who.computer(1).id())
    assert person_keys.mine(kb, uid, crystal)["keys_mark"] == presented
    put(kb, anna, who, who.vouch(1), n=1)
    assert person_keys.server_mark(kb, uid, crystal) not in (before, presented)
    assert person_keys.vouched(kb, who.id, who.computer(1).id())


def test_live_counts_the_other_computers_that_can_still_vouch(kb, world):
    """live — другие компьютеры с заверенным ключом, чей вход не закрыт, и открытые токены ещё без ключа; токен для
    AI не считается."""
    anna, who = world["member"], Who(34)
    uid, first = uuid.UUID(anna["uid"]), uuid.UUID(anna["token_id"])
    put(kb, anna, who)
    second = uuid.UUID(team.join(kb, team.invite(kb, member=uid, actor=uid)["code"], uid=anna["uid"],
                                 device="phone")["token_id"])
    team.agent_token(kb, uid, "helper", token=first)

    def live(token):
        return person_keys.mine(kb, uid, sync_docs.team_crystal(kb), token)["live"]
    assert live(second) == 1 and live(first) == 1
    kb.execute("UPDATE access_token SET key = %s WHERE id = %s", (who.computer(1).id(), second))
    assert live(first) == 0                        # его ключ не заверен: заверить другой он не может
    team.revoke_token(kb, str(first), actor=uid)
    assert live(second) == 0
    kb.execute("UPDATE access_token SET closed = false WHERE id = %s", (first,))
    assert live(second) == 1                       # отозван, но не закрыт: вернётся по ключу


@pytest.mark.parametrize("ids,computers,want", [
    ([("a", "bound"), ("b", "waiting")], [("a", "Рабочий", True, False)], ("a", "Рабочий")),
    ([("a", "barred"), ("b", "waiting")], [("a", "Рабочий", True, False), ("b", "Дача", True, False)], ("b", "Дача")),
    ([("a", "bound")], [("a", "Старый", True, True), ("a", "Рабочий", True, False)], ("a", "Рабочий")),
    ([("a", "bound")], [("a", None, True, False)], ("a", None)),
    ([("a", "barred")], [("a", "Рабочий", True, False)], (None, "Рабочий")),
    ([("a", "replaced")], [], (None, None)),
])
def test_the_question_names_an_id_that_counts_and_its_vouched_computer(ids, computers, want):
    """«Ваш id сделан на «Рабочий». Это вы?»: отклонённый и заменённый id не предлагаются — «Да» не показывается."""
    name = {"a": Who(35).id, "b": Who(36).id, None: None}
    got = {"ids": [{"id": name[i], "state": s} for i, s in ids],
           "computers": [{"id": name[i], "key": "k", "label": label, "signed": signed,
                          "cancelled": AT if cancelled else None} for i, label, signed, cancelled in computers]}
    assert person_keys._asked(got) == (name[want[0]], want[1])
