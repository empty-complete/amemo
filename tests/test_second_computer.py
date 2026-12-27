"""The second computer of one person (net-6, net-10; specs «Личность» and «Доступ», «Второй компьютер»). It comes under
the id of the first one by one press: «Да» on «Ваш id сделан на «Рабочий». Это вы?» for computers connected already,
«Подключить» for a pasted own link. Its key goes to the server unsigned under that id, and the first computer vouches
for it by «Ноутбук ваш?» · «Да». A server alone gives this computer no id, and a presented key is not vouched before the
first computer signed it.

One server in this process and two bases; person_keys.HOME is one for the process, so each step names its computer."""
import json
import uuid

import pytest
from psycopg.types.json import Jsonb

from amemo import db, identity, keyfile, keys, pair, person_keys, remote, sync, team, text_signatures
from sync_support import connect, doc

pytest_plugins = ["test_team_service", "sync_support"]

AGENT = "person:alex"


class Home:
    """The server and the computers of Alex: «Рабочий» with the key, «Ноутбук» after second()."""

    def __init__(self, server, http, tmp_path, world, conn, other):
        self.server, self.http, self.tmp, self.world, self.other = server, http, tmp_path, world, other
        self.transports, self.folders = {}, {}
        self.work = self._computer(conn, "work", "Рабочий")
        self.uid = uuid.UUID(self.work.uid)
        self.id = keyfile.make(conn, self.at(self.work), self.uid)["id"]
        self.exchange(self.work)

    def _computer(self, conn, folder: str, device: str, code: str | None = None):
        person_keys.HOME[0] = None
        member = connect(self.server, self.http, conn, self.tmp / folder, "alex", code=code, device=device)
        self.transports[id(conn)] = member.transport
        self.folders[id(conn)] = self.tmp / folder / "state"
        return member

    def second(self, **invited):
        """«Ноутбук» joined by a device invitation and has not exchanged yet: no key, no question."""
        code = team.invite(self.server, member=self.uid, **(invited or {"actor": self.uid}))["code"]
        db.prepare(self.other)
        identity.adopt(self.other, AGENT, self.uid)
        return self._computer(self.other, "laptop", "Ноутбук", code)

    def at(self, member):
        """The service of this computer is the one that works now."""
        person_keys.HOME[0] = self.folders[id(member.conn)]
        return person_keys.HOME[0]

    def exchange(self, member):
        self.at(member)
        return member.exchange()

    def view(self, member) -> dict:
        return keyfile.view(member.conn, self.at(member), self.uid)

    def yes(self, laptop) -> str:
        """«Это вы?» — «Да»; the key of the laptop."""
        person_keys.answer(laptop.conn, self.at(laptop), self.uid, str(laptop.crystal), self.id)
        return self.view(laptop)["computers"][0]["key"]

    def vouch(self, key: str) -> None:
        """«Ноутбук ваш?» — «Да» on the first computer."""
        state = self.at(self.work)
        secret = keys.unb64url(keyfile.read(state)["person"]["secret"])
        person_keys.vouch(self.work.conn, state, self.uid, key, secret)

    def on_the_server(self) -> tuple[dict, dict]:
        """The ids of Alex with their states, the computers with «vouched»."""
        ids = self.server.execute("SELECT id, state FROM person_key WHERE person = %s AND crystal IS NOT NULL",
                                  (self.uid,)).fetchall()
        computers = self.server.execute("SELECT key, signed IS NOT NULL FROM computer_key WHERE person = %s",
                                        (self.uid,)).fetchall()
        return dict(ids), dict(computers)


@pytest.fixture
def home(server_, world, kb, pg2, pg3, tmp_path, monkeypatch):
    http = server_()
    monkeypatch.setattr(person_keys, "HOME", [None])      # after the start of the service: it names its own folder
    made = Home(kb, http, tmp_path, world, pg2, pg3)
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: made.transports[id(conn)])
    return made


def _marks(conn, label: str) -> list:
    """The mark beside the name of every row of this text here, the own one and the one of the cloud crystal."""
    rows = conn.execute("SELECT id FROM atom_revision WHERE payload->'label'->>'ru' = %s", (label,)).fetchall()
    assert rows, label
    return [text_signatures.check(conn, rev) for (rev,) in rows]


def test_one_yes_on_the_second_computer_and_one_on_the_first(home):
    laptop = home.second()
    first = home.view(home.work)["computers"][0]["key"]
    home.exchange(laptop)
    shown = home.view(laptop)
    assert shown["id"] is None and shown["key"]["state"] == "none"        # the server alone gives no id
    named = laptop.conn.execute("SELECT name FROM remote").fetchone()[0]
    assert shown["asks"] == [{"kind": "made_on", "crystal": str(laptop.crystal), "crystal_name": named,
                              "name": "Рабочий", "id": home.id, "shown": keys.shown(home.id)}]
    assert home.on_the_server() == ({home.id: "bound"}, {first: True})    # and nothing left this computer

    key = home.yes(laptop)
    shown = home.view(laptop)
    assert shown["id"] == home.id and shown["key"]["state"] == "absent" and shown["asks"] == []
    assert shown["computers"][0]["waits_for"] == "Рабочий"
    assert home.on_the_server() == ({home.id: "bound"}, {first: True, key: False})
    assert not person_keys.vouched(home.server, home.id, key)

    home.exchange(home.work)
    (ask,) = [c for c in home.view(home.work)["computers"] if c["state"] == "ask"]
    assert (ask["key"], ask["label"]) == (key, "Ноутбук")
    assert ask["shown"] == shown["computers"][0]["shown"] == keys.shown(key)      # the code to compare on both
    assert not person_keys.vouched(home.work.conn, home.id, key)
    home.vouch(key)
    assert home.on_the_server() == ({home.id: "bound"}, {first: True, key: True})
    assert [c["state"] for c in home.view(home.work)["computers"]] == ["this", "other"]

    home.exchange(laptop)
    assert person_keys.vouched(laptop.conn, home.id, key)
    assert "waits_for" not in home.view(laptop)["computers"][0]


def test_an_answer_about_another_id_or_crystal_writes_nothing(home):
    laptop = home.second()
    home.exchange(laptop)
    stranger = keys.derive(bytes([77]) * 16, "identity").id()
    for crystal, id_, code in ((str(laptop.crystal), stranger, "changed"), (str(uuid.uuid4()), home.id, "not_found")):
        with pytest.raises(person_keys.KeysRefused) as refused:
            person_keys.answer(laptop.conn, home.at(laptop), home.uid, crystal, id_)
        assert refused.value.code == code
    # another crystal names another id: neither is taken by «Да»
    laptop.conn.execute("INSERT INTO meta (key, value) VALUES (%s, %s)", (f"keys_ask:{uuid.uuid4()}", Jsonb(
        {"ids": [stranger], "id": stranger, "computers": ["Чужой"]})))
    with pytest.raises(person_keys.KeysRefused) as refused:
        person_keys.answer(laptop.conn, home.at(laptop), home.uid, str(laptop.crystal), home.id)
    assert refused.value.code == "changed"
    assert home.view(laptop)["id"] is None and len(home.on_the_server()[1]) == 1


def test_a_new_key_on_the_first_computer_asks_the_laptop_again(home):
    """The laptop holds the id without its secret: the server declined that id and accepted another, so the question
    comes with the new one, and «Да» changes the id here."""
    laptop = home.second()
    home.exchange(laptop)
    home.yes(laptop)
    new = keys.derive(bytes([78]) * 16, "identity").id()
    home.server.execute("UPDATE person_key SET state = 'barred' WHERE id = %s AND crystal IS NOT NULL", (home.id,))
    home.server.execute("INSERT INTO person_key (person, crystal, id, state, by) SELECT person, crystal, %s, 'bound', "
                        "by FROM person_key WHERE id = %s AND crystal IS NOT NULL", (new, home.id))
    home.exchange(laptop)
    shown = home.view(laptop)
    assert (shown["id"], shown["key"]["state"], [a["id"] for a in shown["asks"]]) == (home.id, "absent", [new])
    home.exchange(laptop)                                                 # asked once, and the question stays
    assert [a["id"] for a in home.view(laptop)["asks"]] == [new]
    person_keys.answer(laptop.conn, home.at(laptop), home.uid, str(laptop.crystal), new)
    shown = home.view(laptop)
    assert (shown["id"], shown["asks"], [w["id"] for w in shown["was"]]) == (new, [], [home.id])
    assert home.on_the_server()[0] == {home.id: "barred", new: "bound"}


def test_an_access_revoked_but_not_closed_keeps_the_question(home):
    """A restored server and «Отключить» revoke the token of the first computer; it comes back by its key, so its id is
    alive and the laptop makes none of its own."""
    laptop = home.second(actor=uuid.UUID(home.world["admin"]["uid"]))
    home.server.execute("UPDATE access_token SET revoked_at = now() WHERE id = %s", (home.work.extra["token_id"],))
    home.exchange(laptop)
    shown = home.view(laptop)
    assert shown["key"]["state"] == "none" and [a["id"] for a in shown["asks"]] == [home.id]
    assert home.on_the_server()[0] == {home.id: "bound"}


def test_the_texts_of_both_computers_carry_no_mark(home):
    """The promise of the point: the own texts are not «Автор не подтверждён», neither while «Ноутбук ваш?» waits nor
    after it, on both computers."""
    from test_text_signatures import _published

    laptop = home.second()
    home.exchange(laptop)
    key = home.yes(laptop)
    home.at(laptop)
    _published(laptop, doc("С ноутбука до ответа"))
    home.exchange(home.work)
    assert not any(_marks(home.work.conn, "С ноутбука до ответа"))
    home.vouch(key)
    home.at(laptop)
    _published(laptop, doc("С ноутбука после ответа"))
    home.at(home.work)
    _published(home.work, doc("С рабочего"))
    home.exchange(laptop)
    home.exchange(home.work)
    for member in (home.work, laptop):
        for label in ("С ноутбука до ответа", "С ноутбука после ответа", "С рабочего"):
            assert not any(_marks(member.conn, label)), (member.docs, label)
    signed_by = dict(home.server.execute(
        "SELECT r.payload->'label'->>'ru', s.key FROM revision_signature s JOIN atom_revision r ON r.id = s.revision "
        "WHERE s.role = 'author'").fetchall())
    assert signed_by["С ноутбука до ответа"] == signed_by["С ноутбука после ответа"] == key
    assert signed_by["С рабочего"] != key


def test_a_pasted_own_link_is_the_press(home, monkeypatch):
    """The link carries the id (never the secret); «Подключить» takes it for a computer connected before too."""
    laptop = home.second()
    monkeypatch.setattr(remote, "_request", lambda *a, **k: {"code": "a-code"})
    state = home.at(home.work)
    link = pair.make(home.work.conn, agent=AGENT)["link"]
    assert pair.decode(link)["id"] == home.id
    assert keyfile.read(state)["person"]["secret"] not in json.dumps(pair.decode(link))
    home.at(laptop)
    done = pair.connect(laptop.conn, link, agent=AGENT)
    assert [c["state"] for c in done["crystals"]] == ["connected"]
    shown = home.view(laptop)
    assert shown["id"] == home.id and shown["key"]["state"] == "absent"
    key = shown["computers"][0]["key"]
    assert home.on_the_server()[1][key] is False                          # presented, and only «Да» there vouches


def test_after_every_earlier_computer_was_closed_the_new_one_makes_its_key_itself(home):
    """«Потеряно всё»: the administrator closed the earlier computers with the device invitation (live 0), so nobody
    can vouch and there is nothing to ask."""
    laptop = home.second(actor=uuid.UUID(home.world["admin"]["uid"]), close=[home.work.extra["token_id"]])
    home.exchange(laptop)
    shown = home.view(laptop)
    assert shown["key"]["state"] == "open" and shown["id"] not in (None, home.id) and shown["asks"] == []
    assert home.on_the_server()[0] == {home.id: "barred", shown["id"]: "bound"}


def test_a_server_that_does_not_count_the_computers_is_asked_about_as_before(home):
    """A server older than `live`: no key is made by itself, the question stays."""
    laptop = home.second(actor=uuid.UUID(home.world["admin"]["uid"]), close=[home.work.extra["token_id"]])

    def older(method, path, answer):
        if (method, path) != ("GET", "/api/v1/sync/keys"):
            return answer
        got = answer.json()
        del got["live"]
        return sync.Answer(answer.status, json.dumps(got).encode(), "application/json")
    laptop.transport.rewrite = older
    home.exchange(laptop)
    shown = home.view(laptop)
    assert shown["key"]["state"] == "none" and [a["id"] for a in shown["asks"]] == [home.id]
