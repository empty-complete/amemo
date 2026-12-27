"""Pass Card, служба (a20): подписанные «Сайт» и «Ссылка», подпись без показа, три дороги, которыми непоказанная визитка
могла бы уйти, и пометка первого шага. Правила самой визитки — test_people_cards.py."""
import json
import uuid
from datetime import date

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


@pytest.mark.parametrize("field,limit", [("about", 2000), ("site", 320), ("link", 320)])
def test_a_text_far_over_the_limit_is_refused_by_its_word(kb, field, limit):
    with pytest.raises(people.PeopleError) as refused:
        people.save_draft(kb, str(uuid.uuid4()), {field: "x" * (limit + 1)})
    assert refused.value.code == f"{field}_too_long"


def test_a_version_of_an_older_computer_leaves_the_site_in_the_draft(kb, me):
    """Второй компьютер на 0.1.0a19 подписал визитку заново: «Сайта» в ней нет, а «О себе» то же. Побеждает она, а
    «Сайт» ждёт в черновике рядом с нынешним «О себе», а не пропадает молча."""
    from amemo import people_net
    remote = type("R", (), {"id": uuid.UUID(_remote(kb)), "name": "lab"})()
    today = date.today()
    first, second = (people.sign_own(PAIR, ID, name="Анна", about="Лаборатория", n=people.next_n(today, None) + k,
                                     today=today, **rest) for k, rest in ((0, {"site": "lab.example.org"}), (1, {})))
    people.keep_card(kb, first, PAIR.public(), people.judge_card(first, PAIR.public())[1])
    assert people_net._take_home(kb, remote, {**second, "public": {ID: keys.b64url(PAIR.public())}}, page=1) == 1
    page = people.mine(kb, me, "Анна")
    assert page["card"]["site"] is None
    assert (page["draft"]["about"], page["draft"]["site"]) == ("Лаборатория", "lab.example.org")
