"""Pass Card, служба (a20): подписанные «Сайт» и «Ссылка», подпись без показа, три дороги, которыми непоказанная визитка
могла бы уйти, и пометка первого шага. Правила самой визитки — test_people_cards.py."""
import json
import uuid
from datetime import date, timedelta

import pytest

from amemo import keys, people

pytest_plugins = ["test_service_write", "test_team_service"]   # фикстуры kb и world

TODAY = date(2026, 12, 24)
N = people.next_n(TODAY, None)
PAIR = keys.derive(bytes(range(16)), "identity")
ID = PAIR.id()
OTHERS = [keys.derive(bytes([n]) * 16, "identity").id() for n in (201, 202, 203)]


def card(**kw) -> dict:
    return people.sign_own(PAIR, ID, **({"name": "Анна Петрова", "n": N, "today": TODAY} | kw))


# --- «Сайт» и «Ссылка» ---

def test_site_and_link_are_signed_fields_of_the_card():
    env = card(site=" https://lab.example.org ", link="@anna_p")
    verdict, fields = people.judge_card(env, PAIR.public(), today=TODAY)
    assert (verdict, fields["site"], fields["link"]) == ("fits", "https://lab.example.org", "@anna_p")
    assert people.more(env["signed"]) == {"site": "https://lab.example.org", "link": "@anna_p"}
    changed = {**env, "signed": env["signed"].replace("lab.example.org", "bad.example.org")}
    assert people.judge_card(changed, PAIR.public(), today=TODAY)[0] == "bad"
    assert "site" not in card(site=" ")["signed"] and people.more(card()["signed"]) == {"site": None, "link": None}


@pytest.mark.parametrize("fields,code", [
    ({"site": "s" * 81}, "site_too_long"),
    ({"link": "l" * 81}, "link_too_long"),
    ({"site": "https://lab.example.org/\u202egro"}, "hidden_character"),         # знак направления
    ({"link": "@anna\u0007"}, "hidden_character"),
    ({"link": "@anna\n@boris"}, "hidden_character"),
])
def test_site_and_link_keep_the_limits_also_in_a_card_that_is_already_here(fields, code):
    """Сборка, которая полей не знает, такую визитку примет и сохранит: после обновления её поле не показывается."""
    with pytest.raises(people.CardError) as refused:
        card(**fields)
    assert refused.value.code == code
    env = keys.sign_claim(PAIR, {"what": "card", "at": TODAY.isoformat(), "id": ID, "n": N, "name": "Анна", **fields})
    assert people.judge_card(env, PAIR.public(), today=TODAY)[0] == "bad"
    assert people.more(env["signed"]) == {"site": None, "link": None}


@pytest.mark.parametrize("rest", [{"now": OTHERS[0]}, {"gone": True}])
def test_a_pointer_and_a_revocation_carry_no_site(rest):
    env = keys.sign_claim(PAIR, {"what": "card", "at": TODAY.isoformat(), "id": ID, "n": N, "site": "x.org", **rest})
    assert people.judge_card(env, PAIR.public(), today=TODAY)[0] == "bad"


def test_a_card_full_to_its_limits_passes_every_gate():
    """Самые длинные поля из самых длинных знаков, три прежних id и «Это не я»: строка — до 4096 байт (и столбец, и
    keys.MAX_SIGNED), оболочка в JSON — до 16384."""
    big = "\U0001d400"                                       # 4 байта в UTF-8, 12 знаков в JSON
    env = card(name=big * 80, about=big * 500, site=big * 80, link=big * 80, was=OTHERS, denies=True)
    assert len(env["signed"].encode("utf-8")) <= min(people.CARD_SIGNED_MAX, keys.MAX_SIGNED)
    assert len(json.dumps({**env, "public": {ID: keys.b64url(PAIR.public())}})) <= people.CARD_MAX
    assert people.judge_card(env, PAIR.public(), today=TODAY)[0] == "fits"


def _a19(monkeypatch) -> None:
    """Правило визитки, как оно вышло в 0.1.0a19 (keys.SCHEMA и people.card_fields тега v0.1.0a19): сборка в поле его не
    сменит, поэтому здесь копия. people.judge_card и keys.check с тех пор те же."""
    schema = {"id": (True, "str"), "n": (True, "int"), "name": (False, "str"), "about": (False, "str"),
              "was": (False, "strs"), "now": (False, "str"), "not": (False, "true"), "gone": (False, "true"),
              "key": (False, "str")}

    def card_fields(claim: dict) -> dict:
        kid, n, at = claim.get("id"), claim.get("n"), claim.get("at")
        if not isinstance(kid, str) or not people.ID.match(kid) or type(n) is not int or n <= 0 \
                or not isinstance(at, str):
            raise people.CardError("id, n and at are required")
        day = date.fromisoformat(at)
        if len(at) != 10 or people.card_day(n) != day:
            raise people.CardError("n does not belong to the day at")
        out = {"id": kid, "n": n, "at": day, "gone": False, "name": None, "about": None, "was": None, "now_id": None,
               "denies": False}
        if claim.get("gone") is True:
            if set(claim) - {"v", "set", "what", "at", "id", "n", "gone", "key"}:
                raise people.CardError("a revocation carries only id, n and at")
            return {**out, "gone": True}
        if "key" in claim:
            raise people.CardError("key only in a revocation")
        if "now" in claim:
            if not people.ID.match(str(claim["now"])) or claim["now"] == kid or {"name", "about", "not"} & set(claim):
                raise people.CardError("a pointer carries only now")
            return {**out, "now_id": claim["now"]}
        name = people._plain(claim.get("name"), "name", 80).strip()
        if not name:
            raise people.CardError("name: 1 to 80 characters")
        about = people._plain(claim.get("about", ""), "about", 500, lines=True)
        was = claim.get("was") or []
        if len(was) > 3 or any(not people.ID.match(w) or w == kid for w in was):
            raise people.CardError("was: up to 3 other ids")
        return {**out, "name": name, "about": about or None, "was": was or None, "denies": claim.get("not") is True}

    monkeypatch.setitem(keys.SCHEMA, "card", schema)
    monkeypatch.setitem(keys.FIELDS, "card", frozenset(keys.COMMON) | frozenset(schema))
    monkeypatch.setattr(people, "card_fields", card_fields)


def test_a_reader_of_0_1_0a19_takes_the_card_with_the_new_fields(monkeypatch):
    env = card(about="Лаборатория", site="https://lab.example.org", link="@anna_p")
    _a19(monkeypatch)
    assert keys.check(env, "card", PAIR.public()) == keys.UNCHECKED                  # it does not know the fields
    verdict, fields = people.judge_card(env, PAIR.public(), today=TODAY)
    assert (verdict, fields["name"], fields["about"]) == ("fits", "Анна Петрова", "Лаборатория")
    assert "site" not in fields


def test_a_server_of_0_1_0a19_carries_the_new_fields_to_a_newer_member(kb, world, monkeypatch):
    """Сервер 0.1.0a19 кладёт и отдаёт строку как есть; дома у обновлённого участника «Сайт» и «Ссылка» на месте, по ним
    находится человек, и у прежнего участника эта же визитка — с именем и «О себе»."""
    from amemo import ids, people_net, sync_docs
    from test_people_cards import _member, _own
    boris, member = _member(kb, world)
    env = _own(boris, about="Теплица", site="https://greenhouse.example.org", link="@boris")
    remote = type("R", (), {"id": ids.uuid7(), "name": "lab"})()
    with monkeypatch.context() as old:
        _a19(old)
        crystal = sync_docs.team_crystal(kb)
        taken = people_net.take(kb, member, {"cards": [env], "mine": [boris.id]}, crystal=crystal)
        assert taken["results"] == ["kept"]
        [sent] = people_net.listing(kb, after=0, limit=100)["cards"]
        assert sent["signed"] == env["signed"]
        kb.execute("INSERT INTO remote (id, name, url, token, crystal_name) VALUES (%s, 'lab', "
                   "'https://lab.example.org', 'amt_x', 'Лаборатория')", (remote.id,))
        kb.execute("DELETE FROM people_card")
        assert people_net._take_home(kb, remote, sent, page=1) == 1
        assert kb.execute("SELECT name, about FROM people_card").fetchall() == [("Борис", "Теплица")]
        kb.execute("DELETE FROM people_card")
    kb.execute("DELETE FROM person_key")                                     # home: nobody holds the id here
    assert people_net._take_home(kb, remote, sent, page=1) == 1
    shown = people.person(kb, boris.id, None)["card"]
    assert (shown["id"], shown["site"], shown["link"]) == (boris.id, "https://greenhouse.example.org", "@boris")
    assert [r["who"] for r in people.listing(kb, None, q="greenhouse")["not_met"]] == [boris.id]


# --- своя визитка: черновик и подпись ---

def _remote(kb, name: str = "lab") -> str:
    from amemo import ids
    remote = str(ids.uuid7())
    kb.execute("INSERT INTO remote (id, name, url, token, crystal_name) VALUES (%s, %s, %s, 'amt_x', 'Лаборатория')",
               (remote, name, f"https://{name}.example.org"))
    return remote


@pytest.fixture
def me(kb, monkeypatch) -> str:
    """Человек со своим ключом под паролем: секрет открывает только {password}."""
    from amemo import keyfile
    uid = str(uuid.uuid4())

    def opened(state, opener):
        if opener is None:
            raise keyfile.KeyfileError("bad_request", "the password", 400)
        return bytes(range(16))
    monkeypatch.setattr(keyfile, "read", lambda state: {"person": {"state": "locked"}})
    monkeypatch.setattr(keyfile, "opened", opened)
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, NULL, %s, 'own', 'here')",
               (uid, ID))
    return uid


OPEN = {"password": "x"}


def _text(card: dict) -> tuple:
    return card["about"], card["site"], card["link"]


def test_site_and_link_stay_when_the_window_of_an_older_build_edits_the_card(kb, me):
    """Тело без «Сайта» и «Ссылки» их не стирает — ни в черновике, ни в визитке; пустое поле стирает. Новый «Сайт» при
    том же «О себе» — новая версия. «Убрать» возвращает текст в черновик."""
    remote = _remote(kb)

    def show(**body) -> dict:
        people.save_draft(kb, me, {"where": [remote], **body})
        return people.show(kb, None, me, "Анна", OPEN, today=TODAY)["card"]
    assert _text(show(about="раз", site="lab.example.org", link="@anna")) == ("раз", "lab.example.org", "@anna")
    assert _text(show(about="два")) == ("два", "lab.example.org", "@anna")
    kb.execute("UPDATE people_note SET draft = NULL")                       # another window, no draft at all
    assert _text(show(about="два")) == ("два", "lab.example.org", "@anna")
    before = kb.execute("SELECT n FROM people_card WHERE id = %s", (ID,)).fetchone()[0]
    assert _text(show(about="два", site="")) == ("два", None, "@anna")
    assert kb.execute("SELECT n FROM people_card WHERE id = %s", (ID,)).fetchone()[0] == before + 1
    draft = people.remove_own(kb, None, me, "Анна", today=TODAY)["draft"]
    assert (draft["about"], draft["link"], draft["where"]) == ("два", "@anna", [])


def test_the_draft_holds_only_what_is_not_on_the_card(kb, me):
    """Подписанный текст уходит из черновика: иначе версия с другого своего компьютера ждала бы под ним, и следующая
    подпись вернула бы старые слова. «Убрать» набранного не заменяет."""
    remote = _remote(kb)
    people.save_draft(kb, me, {"about": "раз", "site": "lab.example.org", "where": [remote]})
    assert people.show(kb, None, me, "Анна", OPEN, today=TODAY)["draft"] == {"where": [remote], "was": []}
    people.save_draft(kb, me, {"about": "набрано", "where": []})
    draft = people.remove_own(kb, None, me, "Анна", today=TODAY)["draft"]
    assert (draft["about"], draft["site"]) == ("набрано", "lab.example.org")


@pytest.mark.parametrize("field,limit", [("about", 2000), ("site", 320), ("link", 320)])
def test_a_text_far_over_the_limit_is_refused_by_its_word(kb, field, limit):
    with pytest.raises(people.PeopleError) as refused:
        people.save_draft(kb, str(uuid.uuid4()), {field: "x" * (limit + 1)})
    assert refused.value.code == f"{field}_too_long"


@pytest.mark.parametrize("waits,mine,theirs,draft", [
    # компьютер на 0.1.0a19 подписал заново: «Сайта» он не знает, а «О себе» то же
    ({}, {"about": "Лаборатория", "site": "lab.example.org"}, {"about": "Лаборатория"}, {"site": "lab.example.org"}),
    # то же, а здесь набрано и не подписано новое «О себе»
    ({"about": "новое"}, {"about": "раз", "site": "lab.example.org"}, {"about": "раз"},
     {"about": "новое", "site": "lab.example.org"}),
    # здесь ждёт «Сайт», а там изменили только «О себе»
    ({"about": "раз", "site": "lab.example.org"}, {"about": "раз"}, {"about": "два"},
     {"about": "раз", "site": "lab.example.org"}),
    ({}, {"about": "раз"}, {"about": "два", "link": "@anna"}, {"about": "раз"}),
])
def test_a_newer_version_of_another_own_computer_loses_no_text_here(kb, me, waits, mine, theirs, draft):
    """Побеждает новая версия; проигравший подписанный текст ложится в черновик, а набранный здесь стоит, где стоял."""
    from amemo import people_net
    remote = type("R", (), {"id": uuid.UUID(_remote(kb)), "name": "lab"})()
    today = date.today()
    first, second = (people.sign_own(PAIR, ID, name="Анна", n=people.next_n(today, None) + k, today=today, **text)
                     for k, text in ((0, mine), (1, theirs)))
    people.keep_card(kb, first, PAIR.public(), people.judge_card(first, PAIR.public())[1])
    if waits:
        people.save_draft(kb, me, waits)
    assert people_net._take_home(kb, remote, {**second, "public": {ID: keys.b64url(PAIR.public())}}, page=1) == 1
    page = people.mine(kb, me, "Анна")
    assert _text(page["card"]) == (theirs["about"], None, theirs.get("link"))
    assert {k: v for k, v in page["draft"].items() if k not in ("where", "was")} == draft


def test_not_me_signs_the_card_as_it_stands(kb, me):
    """«Это не я» жмут, не видя черновика: набранное и не показанное в подпись не идёт и ждёт дальше."""
    remote = _remote(kb)
    people.save_draft(kb, me, {"about": "раз", "site": "lab.example.org", "where": [remote]})
    people.show(kb, None, me, "Анна", OPEN)
    waits = people.save_draft(kb, me, {"about": "два", "site": "", "where": [remote]})
    page = people.deny(kb, None, me, "Анна", OPEN)
    assert _text(page["card"]) == ("раз", "lab.example.org", None) and page["draft"] == waits
    assert kb.execute("SELECT denies FROM people_card WHERE id = %s", (ID,)).fetchone() == (True,)


# --- подпись без показа: три дороги, которыми визитка могла бы уйти ---

class _Answer:
    def __init__(self, body):
        self.status, self._body = 200, body

    def json(self):
        return self._body


class _Server:
    """Сервер со списком cards: берёт всё и помнит, чьи визитки ему принесли и какие из них — отзывы."""

    def __init__(self, *cards: dict):
        self.cards = list(cards)
        self.brought: list[str] = []
        self.revoked: list[bool] = []

    def request(self, method, path, json_body=None):
        if method != "PUT":
            return _Answer({"cards": self.cards, "next": 0, "more": False})
        claims = [keys.parse_signed(c["signed"]) for c in json_body["cards"]]
        self.brought += [c["id"] for c in claims]
        self.revoked += [c.get("gone", False) for c in claims]
        return _Answer({"results": ["kept"] * len(json_body["cards"])})


def _keep(kb, pair, **kw) -> dict:
    """Визитка чужого человека (или прежнего id) лежит здесь; ответ — её оболочка."""
    today = date.today()
    env = people.sign_own(pair, pair.id(), **({"n": people.next_n(today, None), "today": today} | kw))
    people.keep_card(kb, env, pair.public(), people.judge_card(env, pair.public())[1])
    return env


def _listed(kb, after: int = 0) -> list[str]:
    from amemo import people_net
    return [keys.parse_signed(c["signed"])["id"] for c in people_net.listing(kb, after=after, limit=100)["cards"]]


def test_the_exchange_carries_no_card_that_was_only_signed(kb, me, monkeypatch):
    """Дороги «своя Pass Card» и «Передавать»: кристалл в черновике отмечен, «Передавать» включено, визитка лежит здесь
    больше недели — на сервер едет только чужая. После «Показать» едет и своя, без новой подписи."""
    from amemo import ids, keyfile, people_net
    monkeypatch.setattr(keyfile, "works", lambda: True)
    rid, server = _remote(kb), _Server()
    remote = type("R", (), {"id": uuid.UUID(rid), "name": "lab"})()
    state = {"features": ["keys", "people"], "key_sets": [keys.SET], "people": 0}
    boris = keys.derive(bytes([44]) * 16, "identity")
    _keep(kb, boris, name="Борис")
    people_net.set_settings(kb, {"pass": True})
    people.save_draft(kb, me, {"about": "Лаборатория", "where": [rid]})
    page = people.sign(kb, None, me, "Анна", OPEN)
    assert page["card"]["about"] == "Лаборатория" and [c["want"] for c in page["crystals"]] == [False]
    kb.execute("UPDATE people_card SET got_at = now() - interval '8 days'")
    people_net.exchange(kb, remote, server, state)
    assert server.brought == [boris.id()]
    with kb.transaction(force_rollback=True):                     # база из копии: строки своего ключа ещё нет
        kb.execute("DELETE FROM person_key")
        assert [c["id"] for c in people_net.candidates(kb, ids.uuid7(), [])] == [boris.id()]
    people.show(kb, None, me, "Анна")                                # the same text: no password, the same signature
    people_net.exchange(kb, remote, server, state)
    assert server.brought == [boris.id(), ID]


def test_a_removal_that_waits_goes_as_a_revocation_also_after_a_new_signature(kb, me, monkeypatch):
    """«Убрать» без связи, а потом новая подпись без показа: на сервер едет отзыв, хотя на его месте здесь уже новая
    визитка. Токеном он снял бы её только у себя, а копии у других остались бы."""
    from amemo import keyfile, people_net
    monkeypatch.setattr(keyfile, "works", lambda: True)
    rid, server = _remote(kb), _Server()
    remote = type("R", (), {"id": uuid.UUID(rid), "name": "lab"})()
    state = {"features": ["keys", "people"], "key_sets": [keys.SET], "people": 0}
    people.save_draft(kb, me, {"about": "раз", "where": [rid]})
    people.show(kb, None, me, "Анна", OPEN)
    people_net.exchange(kb, remote, server, state)
    people.remove_own(kb, None, me, "Анна")
    for about in ("два", "три"):
        people.save_draft(kb, me, {"about": about})
        people.sign(kb, None, me, "Анна", OPEN)
    for _ in range(2):                                       # второй обмен ничего не повторяет
        people_net.exchange(kb, remote, server, state)
    assert (server.brought, server.revoked) == ([ID, ID], [False, True])
    assert people.mine(kb, me, "Анна")["card"]["about"] == "три" and people.hidden(kb) == [ID]
    people.save_draft(kb, me, {"about": "три", "where": [rid]})
    people.show(kb, None, me, "Анна")
    people_net.exchange(kb, remote, server, state)
    assert server.revoked == [False, True, False]


def test_a_removal_that_waits_stays_a_revocation_when_the_card_is_shown_in_another_crystal(kb, me, monkeypatch):
    """«Убрать» без связи, а потом «Показать» только в другом кристалле: первый сервер получает отзыв, а не токен."""
    from amemo import keyfile, people_net
    monkeypatch.setattr(keyfile, "works", lambda: True)
    lab, kitchen, server = _remote(kb), _remote(kb, "kitchen"), _Server()
    remote = type("R", (), {"id": uuid.UUID(lab), "name": "lab"})()
    state = {"features": ["keys", "people"], "key_sets": [keys.SET], "people": 0}
    for where in (lab, kitchen):
        people.save_draft(kb, me, {"about": "раз", "where": [where]})
        people.show(kb, None, me, "Анна", OPEN)
        if where == lab:
            people_net.exchange(kb, remote, server, state)
            people.remove_own(kb, None, me, "Анна")
    people_net.exchange(kb, remote, server, state)
    assert (server.brought, server.revoked) == ([ID, ID], [False, True])
    assert {c["remote"]: c["want"] for c in people.mine(kb, me, "Анна")["crystals"]} == {lab: False, kitchen: True}


@pytest.mark.parametrize("road", ["show", "a member brings it"])
def test_a_base_that_became_a_server_does_not_list_the_card_of_its_owner_that_was_not_shown(kb, me, world, road):
    """Третья дорога: список сервера отдал бы визитку каждому участнику. Не отдаёт ни её, ни указатель прежнего id на
    неё — до «Показать» или пока её не принёс тот, у кого она есть; тогда её видит и тот, кто список уже дочитал."""
    from amemo import people_net, sync_docs
    from test_people_cards import _member
    boris, member = _member(kb, world)
    former = keys.derive(bytes([46]) * 16, "identity")
    people.sign(kb, None, me, "Анна", OPEN)
    _keep(kb, former, now=ID)
    _keep(kb, boris.pair, name="Борис")
    assert _listed(kb) == [boris.id]
    read = people_net.listing(kb, after=0, limit=100)["next"]
    if road == "show":
        people.save_draft(kb, me, {"where": [_remote(kb)]})
        people.show(kb, None, me, "Анна")
    else:
        signed, sig, public = kb.execute("SELECT signed, sig, public FROM people_card WHERE id = %s", (ID,)).fetchone()
        body = {"cards": [people_net.envelope_of(signed, sig, public, ID)], "mine": []}
        assert people_net.take(kb, member, body, crystal=sync_docs.team_crystal(kb))["results"] == ["same"]
    assert set(_listed(kb, after=read)) == {ID, former.id()}


def test_signing_asks_for_the_key_once_and_leaves_a_shown_card_alone(kb, me):
    """Тот же текст второй раз не подписывается. «Это не я» непоказанную не показывает. Показанную меняет только
    «Показать»; после «Убрать» подпись снова остаётся здесь; версия, пришедшая с сервера, — показанная."""
    from amemo import keyfile, people_net
    rid = _remote(kb)

    def refused(call) -> str:
        with pytest.raises(people.PeopleError) as e:
            call()
        return e.value.code
    people.save_draft(kb, me, {"about": "раз", "site": "lab.example.org", "where": [rid]})
    with pytest.raises(keyfile.KeyfileError):
        people.sign(kb, None, me, "Анна")
    assert _text(people.sign(kb, None, me, "Анна", OPEN)["card"]) == ("раз", "lab.example.org", None)
    n = kb.execute("SELECT n FROM people_card WHERE id = %s", (ID,)).fetchone()[0]
    assert people.sign(kb, None, me, "Анна")["revocable"] is True
    assert kb.execute("SELECT n FROM people_card WHERE id = %s", (ID,)).fetchone()[0] == n
    assert refused(lambda: people.deny(kb, None, me, "Анна", OPEN)) == "no_card"
    people.show(kb, None, me, "Анна")
    assert refused(lambda: people.sign(kb, None, me, "Анна", OPEN)) == "shown"
    people.remove_own(kb, None, me, "Анна")
    assert people.sign(kb, None, me, "Анна", OPEN)["card"]["gone"] is False and people.hidden(kb) == [ID]
    today = date.today()
    newer = people.sign_own(PAIR, ID, name="Анна", n=people.next_n(today, None) + 50, today=today)
    remote = type("R", (), {"id": uuid.UUID(rid), "name": "lab"})()
    assert people_net._take_home(kb, remote, {**newer, "public": {ID: keys.b64url(PAIR.public())}}, page=1) == 1
    assert people.hidden(kb) == [] and refused(lambda: people.sign(kb, None, me, "Анна", OPEN)) == "shown"


def test_a_card_whose_crystal_is_gone_is_changed_without_one(kb, me):
    """Показать её негде, и «Показать» отвечает no_crystal: новые данные подписываются и ждут здесь, как у непоказанной.
    Пока визитка стоит хоть где-то — нет."""
    lab, kitchen = _remote(kb), _remote(kb, "kitchen")
    people.save_draft(kb, me, {"about": "раз", "where": [lab, kitchen]})
    people.show(kb, None, me, "Анна", OPEN)
    people.save_draft(kb, me, {"about": "два"})
    kb.execute("DELETE FROM remote WHERE id = %s", (lab,))
    with pytest.raises(people.PeopleError, match="shown"):
        people.sign(kb, None, me, "Анна", OPEN)
    kb.execute("DELETE FROM remote WHERE id = %s", (kitchen,))
    assert _text(people.sign(kb, None, me, "Анна", OPEN)["card"]) == ("два", None, None) and people.hidden(kb) == [ID]


def test_another_own_computer_knows_where_the_card_stands(kb, me):
    """Показал первый компьютер, а этот прочёл список: кристалл отмечен и здесь, иначе Профиль сказал бы «Видите только
    вы». Отсюда визитку убирают, снимают галочку и отвечают «Это не я» так же, как с первого."""
    from amemo import people_net
    lab, kitchen, today = _remote(kb), _remote(kb, "kitchen"), date.today()
    remote = type("R", (), {"id": uuid.UUID(lab), "name": "lab"})()
    env = people.sign_own(PAIR, ID, name="Анна", about="раз", n=people.next_n(today, None), today=today)
    assert people_net._take_home(kb, remote, {**env, "public": {ID: keys.b64url(PAIR.public())}}, page=1) == 1

    def places(page: dict) -> dict:
        return {c["remote"]: (c["want"], c["result"]) for c in page["crystals"]}
    assert places(people.mine(kb, me, "Анна")) == {lab: (True, "seen"), kitchen: (False, None)}
    with kb.transaction(force_rollback=True):                # визитка прежнего id там же: это не «старая» — новая рядом
        kb.execute("INSERT INTO people_there (remote, id, want, result) VALUES (%s, %s, true, 'seen')",
                   (lab, OTHERS[0]))
        assert not any(c.get("former") for c in people.mine(kb, me, "Анна")["crystals"])
    with kb.transaction(force_rollback=True):
        assert places(people.remove_own(kb, None, me, "Анна")) == {lab: (False, "remove"), kitchen: (False, None)}
    with kb.transaction(force_rollback=True):
        assert places(people.deny(kb, None, me, "Анна", OPEN)) == {lab: (True, None), kitchen: (False, None)}
    people.save_draft(kb, me, {"about": "раз", "where": [kitchen]})
    assert places(people.show(kb, None, me, "Анна", OPEN)) == {lab: (False, "unshow"), kitchen: (True, None)}


def _from_another_computer(kb, sync: bool = True):
    """Визитку показал в «Лаборатории» другой свой компьютер, этот прочёл её в списке: (кристалл, её оболочка)."""
    from amemo import people_net
    from versions_support import cloud_crystal
    remote, today = type("R", (), {"id": uuid.UUID(_remote(kb)), "name": "lab"})(), date.today()
    kb.execute("UPDATE remote SET crystal = %s, sync = %s WHERE id = %s", (cloud_crystal(kb), sync, remote.id))
    env = people.sign_own(PAIR, ID, name="Анна", about="раз", n=people.next_n(today, None), today=today)
    env["public"] = {ID: keys.b64url(PAIR.public())}
    assert people_net._take_home(kb, remote, env, page=0) == 1
    return remote, env


def _place(kb, me, remote) -> tuple:
    return next((c["want"], c["result"]) for c in people.mine(kb, me, "Анна")["crystals"]
                if c["remote"] == str(remote.id))


@pytest.mark.parametrize("press", ["not me", "another text", "one more crystal"])
@pytest.mark.parametrize("here", [False, True])
def test_a_card_taken_off_with_another_own_computer_is_not_laid_there_again(kb, me, press, here):
    """Снятую визитку список сервера не называет, и этот компьютер о ней не узнал. Любое нажатие, где кристалл отмечен
    сам собой, сначала спрашивает: нет её там — не кладёт и больше не считает показанной, есть — кладёт новую версию.
    here — её показывали и отсюда. Включённый заново кристалл кладёт её как в первый раз."""
    from amemo import people_net
    remote, env = _from_another_computer(kb)
    if here:
        kb.execute("UPDATE people_there SET want = true, result = 'seen'")
    where = [str(remote.id), *([_remote(kb, "kitchen")] if press == "one more crystal" else [])]

    def go() -> tuple:
        if press == "not me":
            people.deny(kb, None, me, "Анна", OPEN)
        else:
            people.save_draft(kb, me, {"about": "два" if press == "another text" else "раз", "where": where})
            people.show(kb, None, me, "Анна", OPEN)
        return _place(kb, me, remote)
    with kb.transaction(force_rollback=True):
        stands = _Server(env)
        assert go() == (True, None)
        people_net._send_own(kb, remote, stands)
        assert stands.brought == [ID] and _place(kb, me, remote) == (True, "kept")
    gone = _Server()
    assert go() == (True, None)
    for _ in range(2):
        people_net._send_own(kb, remote, gone)
    assert gone.brought == [] and _place(kb, me, remote) == (False, None)
    people.save_draft(kb, me, {"where": [str(remote.id)]})
    people.show(kb, None, me, "Анна", OPEN)
    people_net._send_own(kb, remote, gone)
    assert gone.brought == [ID]


@pytest.mark.parametrize("here", [False, True])
def test_a_card_taken_off_elsewhere_is_not_said_to_be_seen_after_a_day(kb, me, monkeypatch, here):
    """Раз в день, когда список дочитан, обмен спрашивает, стоит ли она ещё. Иначе «Видят: Лаборатория» держалось бы
    месяцами. Стоит — остаётся; сервер не ответил — тоже."""
    from amemo import keyfile, people_net
    monkeypatch.setattr(keyfile, "works", lambda: True)
    remote, env = _from_another_computer(kb)
    state = {"features": ["keys", "people"], "key_sets": [keys.SET], "people": 1}
    kb.execute("UPDATE remote SET people_after = 1")
    if here:
        kb.execute("UPDATE people_there SET want = true, result = 'seen'")

    class Silent:
        def request(self, method, path, json_body=None):
            return type("A", (), {"status": 503, "json": lambda self: None})()
    for server, place in ((_Server(), (True, "seen")), (Silent(), (True, "seen")), (_Server(env), (True, "seen")),
                          (_Server(), (True, "seen")), (_Server(), (False, None))):
        people_net.exchange(kb, remote, server, state)             # первый и четвёртый — в тот же день: не спрашивает
        assert _place(kb, me, remote) == place
        if place[0] and not (isinstance(server, _Server) and server.cards):
            kb.execute("UPDATE people_there SET at = current_date - 1")
    assert people.sign(kb, None, me, "Анна", OPEN)["card"]["about"] == "раз"        # не стоит нигде: меняется и так


def test_a_press_reaches_a_crystal_in_brief_where_another_own_computer_showed_the_card(kb, me, monkeypatch):
    """Список кристалла «кратко» не читается, и вопрос с новой версией идут этим нажатием. Список длинный — вопрос
    продолжается с прочитанного места."""
    from amemo import far, people_net, sync
    remote, env = _from_another_computer(kb, sync=False)
    boris = keys.derive(bytes([44]) * 16, "identity")
    other, asked = _keep(kb, boris, name="Борис"), []

    class Long(_Server):
        def request(self, method, path, json_body=None):
            if method == "PUT":
                return super().request(method, path, json_body)
            asked.append(int(path.split("after=")[1].split("&")[0]))
            last = asked[-1] == 4
            return _Answer({"cards": [env if last else other], "next": asked[-1] + 1, "more": not last})
    server = Long()
    monkeypatch.setattr(sync, "get", lambda conn, name: remote)
    monkeypatch.setattr(far, "bring", lambda conn, r, card: people_net._send_own(conn, r, server, pressed=card))
    people.save_draft(kb, me, {"about": "два", "where": [str(remote.id)]})
    people.show(kb, None, me, "Анна", OPEN)
    assert people_net.send_in_brief(kb) is True and (server.brought, asked) == ([], [0, 1, 2])
    assert _place(kb, me, remote) == (True, None)
    assert people_net.send_in_brief(kb) is True and (server.brought, asked[3:]) == ([ID], [3, 4])
    assert _place(kb, me, remote) == (True, "kept")


def test_a_card_in_the_last_month_of_its_year_is_signed_anew_with_the_same_text(kb, me):
    remote = _remote(kb)
    people.save_draft(kb, me, {"about": "раз", "where": [remote]})
    days = [TODAY + timedelta(days=n) for n in (0, 330, 340)]
    signed = [people.show(kb, None, me, "Анна", OPEN, today=day)["card"]["at"] for day in days]
    assert signed == [days[0].isoformat(), days[0].isoformat(), days[2].isoformat()]


@pytest.mark.parametrize("why", ["absent", "missing", "other base"])
def test_a_card_is_not_signed_where_the_key_is_not(kb, tmp_path, why):
    """Ключ на другом компьютере, файла нет, файл другой базы: пароль тут ничего не откроет, второй ключ не делается,
    чужим ключом визитка не подписывается. Ответ один — «Ввести ключ»."""
    from amemo import identity, keyfile
    me, state = identity.ensure(kb, "person:ann"), tmp_path / "state"
    path = keyfile.folder(state) / keyfile.NAME
    if why == "absent":
        keyfile.take(kb, state, me, ID)
    else:
        keyfile.make(kb, state, me)
        held = json.loads(path.read_text(encoding="utf-8"))
        path.unlink()
        if why == "other base":
            kb.execute("DELETE FROM person_key")
            path.write_text(json.dumps({**held, "base": "another"}), encoding="utf-8")
    before = path.read_bytes() if path.exists() else None
    for opener in (None, OPEN):
        with pytest.raises((people.PeopleError, keyfile.KeyfileError)) as refused:
            people.sign(kb, state, str(me), "Анна", opener)
        assert (refused.value.code, refused.value.status) == ("key_elsewhere", 409)
    assert (path.read_bytes() if path.exists() else None) == before
    assert kb.execute("SELECT count(*) FROM people_card").fetchone()[0] == 0


def test_the_card_is_signed_through_the_service_with_a_window_of_its_own(start, kb):
    """Ключа ещё нет: его делает само «Готово». Подпись тратит окно; без окна, без двери и модели — 403."""
    import contract
    from test_keyfile import window
    from test_service_write import V1, problem
    path, person = "/people/me/sign", start(person=True)
    assert person.put(f"{V1}/people/me", json={"about": "Лаборатория", "link": "@anna"}).status_code == 200
    problem(person.post(f"{V1}{path}", json={"window": window(person, "save")}), 403, "window", path, "post")
    w = window(person, "card")
    problem(person.post(f"{V1}{path}", json={"window": w}, headers={"X-Amemo-Door": "x"}), 403, "door", path, "post")
    signed = person.post(f"{V1}{path}", json={"window": w})
    body = contract.check(signed, path, "post")
    assert signed.headers["cache-control"] == "no-store" and _text(body["card"]) == ("Лаборатория", None, "@anna")
    assert contract.check(person.get(f"{V1}/identity"), "/identity", "get")["key"]["state"] == "open"
    problem(person.post(f"{V1}{path}", json={"window": w}), 403, "window", path, "post")
    assert start().post(f"{V1}{path}", json={"window": w}).status_code == 403


@pytest.mark.parametrize("shown", [False, True])
def test_done_after_a_restore_makes_a_new_key_and_loses_no_id(start, kb, shown):
    """Копия приходит без ключа: шаг — как у всех, одно «Готово» делает новый. Прежний id — «Раньше», текст визитки тот
    же — и когда прежнюю уже показали. Файл ключа просто пропал — шага нет."""
    import contract
    from amemo import card_step, keyfile
    from test_keyfile import window
    from test_service_write import V1
    person = start(person=True)
    state = person.app.state.settings.state

    def me() -> dict:
        return contract.check(person.get(f"{V1}/identity"), "/identity", "get")

    def done() -> tuple:
        signed = person.post(f"{V1}/people/me/sign", json={"window": window(person, "card")})
        return _text(contract.check(signed, "/people/me/sign", "post")["card"])
    assert person.put(f"{V1}/people/me", json={"about": "Лаборатория", "link": "@anna"}).status_code == 200
    text, was = done(), me()["id"]
    if shown:
        people.reveal(kb, was)
    kb.execute("UPDATE people_note SET draft = NULL")                     # текст — только на прежней визитке
    (keyfile.folder(state) / keyfile.NAME).unlink()
    assert me()["card_step"] == "passed"
    card_step.mark_restored(state)
    assert me()["card_step"] == "due"
    assert done() == text == ("Лаборатория", None, "@anna")
    now = me()
    assert (now["card_step"], now["key"]["state"]) == ("passed", "open")
    assert now["id"] != was and [w["id"] for w in now["was"]] == [was]


def test_the_signature_is_checked_again_for_the_page_of_one_person(start, kb):
    """«Подпись верна» — ответ проверки при этом запросе: подпись в базе испорчена — verified ложно. В списке людей
    подписей нет."""
    import contract
    from test_keyfile import window
    from test_service_write import V1
    person = start(person=True)
    own = person.post(f"{V1}/people/me/sign", json={"window": window(person, "card")}).json()["card"]
    assert own["verified"] is True and len(keys.unb64url(own["sig"])) == keys.SIG_SIZE
    page = f"{V1}/people/{person.get(f'{V1}/identity').json()['uid']}"

    def seals() -> list[tuple]:
        both = (contract.check(person.get(page), "/people/{who}", "get"),
                contract.check(person.get(f"{V1}/people/me"), "/people/me", "get"))
        return [(answer["card"]["sig"], answer["card"]["verified"]) for answer in both]
    assert seals() == [(own["sig"], True)] * 2
    kb.execute("UPDATE people_card SET sig = set_byte(sig, 9, get_byte(sig, 9) # 1)")
    assert [right for _, right in seals()] == [False, False]
    assert '"sig"' not in person.get(f"{V1}/people").text


def test_the_list_says_from_what_id_a_portrait_is_drawn(start, kb):
    """Портрет в списке — из id визитки, которая стоит: нет её или она убрана — null."""
    import contract
    from test_keyfile import window
    from test_service_write import V1
    person, boris = start(person=True), keys.derive(bytes([44]) * 16, "identity")
    _keep(kb, boris, name="Борис")

    def portraits() -> tuple:
        listed = contract.check(person.get(f"{V1}/people"), "/people", "get")
        page = contract.check(person.get(f"{V1}/people/{listed['me']['who']}"), "/people/{who}", "get")
        assert page["portrait"] == listed["me"]["portrait"]
        return listed["me"]["portrait"], [row["portrait"] for row in listed["not_met"]]
    assert person.put(f"{V1}/people/me", json={"about": "Лаборатория"}).status_code == 200
    assert portraits() == (None, [boris.id()])
    own = person.post(f"{V1}/people/me/sign", json={"window": window(person, "card")}).json()["id"]
    assert portraits() == (own, [boris.id()])
    assert person.post(f"{V1}/people/me/remove").status_code == 200 and portraits()[0] is None


# --- первый шаг: пройден, пора или здесь не сделать ---

def test_the_first_step_comes_where_a_key_can_be_made_and_bars_nobody(tmp_path, monkeypatch):
    from amemo import card_step

    def now(*keys_: str) -> list[str]:
        return [card_step.now(tmp_path, key) for key in keys_]
    assert now("none", "no_work", "open", "locked", "absent", "missing") == ["due", "cannot"] + ["passed"] * 4
    card_step.skip(tmp_path, "open")
    assert not (tmp_path / card_step.FILE).exists()                       # ключ есть: помечать нечего
    card_step.skip(tmp_path, "no_work")
    assert now("no_work", "none") == ["passed", "due"]                    # подпись заработала: шаг возможен
    card_step.skip(tmp_path, "none")                                      # сбой службы
    assert now("no_work", "none") == ["passed", "passed"]
    monkeypatch.setattr(card_step, "__version__", "99.0")
    assert now("no_work", "none") == ["passed", "due"]                    # новая версия спрашивает ещё раз
    (tmp_path / card_step.FILE).write_text('{"card": 999}\n', encoding="utf-8")   # тесты и съёмка экранов
    assert now("no_work", "none") == ["passed", "passed"]


def test_the_first_step_comes_after_a_restore_until_there_is_a_key(tmp_path):
    from amemo import card_step
    card_step.mark_restored(tmp_path)
    assert [card_step.now(tmp_path, key) for key in ("missing", "no_work", "missing")] == ["due", "cannot", "due"]
    assert card_step.now(tmp_path, "open") == "passed"
    assert card_step.now(tmp_path, "missing") == "passed"                 # файл ключа пропал потом: ввести в Профиле
    card_step.mark_restored(tmp_path)
    card_step.skip(tmp_path, "missing")                                   # сбой службы не запирает и здесь
    assert card_step.now(tmp_path, "missing") == "passed"


def test_the_state_says_whether_the_first_step_is_due(start, kb, monkeypatch):
    """GET /identity: due, после подписи — passed. Подпись не работает или служба открыта в сеть без входа — cannot, и
    «дальше» помнится и после перезапуска."""
    import contract
    from amemo import keyfile
    from test_keyfile import window
    from test_service_write import V1
    path, person = "/people/me/step", start(person=True)

    def step(client) -> str:
        return contract.check(client.get(f"{V1}/identity"), "/identity", "get")["card_step"]
    assert step(person) == "due" and step(start({"AMEMO_HOST": "0.0.0.0"}, person=True)) == "cannot"
    with monkeypatch.context() as broken:
        broken.setattr(keyfile, "works", lambda: False)
        assert step(person) == "cannot"
        assert start().post(f"{V1}{path}").status_code == 403                          # модель шага не проходит
        assert contract.check(person.post(f"{V1}{path}"), path, "post") == {"card_step": "passed"}
        assert step(start(person=True)) == "passed"
    assert step(person) == "due"
    assert person.post(f"{V1}/people/me/sign", json={"window": window(person, "card")}).status_code == 200
    assert step(person) == "passed"
