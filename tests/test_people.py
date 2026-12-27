"""«Люди» своего amemo (net-4; спецификация 2026-12-24-amemo-people-directory-design, «Имена», «Кто кому кто»,
«Агенты»): номера у тёзок, «Имя у меня», «Убрать» и «Вернуть», «Один человек» и «Разделить», «Разные люди»; агенту —
403 на каждом адресе, а номера и «Имени у меня» нет ни в поиске модели, ни у сервера."""
import pytest

from amemo import identity, ids, people
from test_service_write import PERSON, V1, problem

pytest_plugins = ["test_service_write"]


def _people(kb, *names) -> list[str]:
    """Люди перенесённых записей, по одному, по порядку появления (uid по времени)."""
    made = []
    for name in names:
        uid = str(ids.uuid7())
        identity.register(kb, [{"uid": uid, "name": name}])
        made.append(uid)
    return made


def test_equal_names_keep_their_numbers_when_one_is_removed(kb):
    first, middle, third = _people(kb, "Анна", "анна", "АННА ")
    assert [people.person(kb, w, None)["num"] for w in (first, middle, third)] == [None, 2, 3]
    people.remove(kb, middle)
    assert people.person(kb, third, None)["num"] == 3          # номер хранится и не сдвигается
    assert people.person(kb, middle, None)["removed"] is True
    people.remove(kb, middle, back=True)
    assert people.person(kb, middle, None)["removed"] is False


def test_remove_changes_no_record_name_or_signature(kb):
    uid, = _people(kb, "Борис")
    tables = ("person", "changeset", "atom_revision", "revision_signature")
    before = {t: kb.execute(f"SELECT to_jsonb(x)::text FROM {t} x ORDER BY 1").fetchall() for t in tables}
    people.set_label(kb, uid, "Боря с кухни")
    people.remove(kb, uid)
    after = {t: kb.execute(f"SELECT to_jsonb(x)::text FROM {t} x ORDER BY 1").fetchall() for t in tables}
    assert after == before
    assert people.person(kb, uid, None)["label"] == "Боря с кухни"


def test_same_person_joins_two_rows_and_separate_parts_them(kb):
    old, new = _people(kb, "Вера Ivanova", "Вера")
    assert people.person(kb, new, None)["like"] is None         # одно слово — не «похоже»
    a, b = _people(kb, "Вера Петрова", "Петрова Вера")
    like = people.person(kb, b, None)["like"]
    assert like["who"] == a and like["why"] == "name"           # строка стоит у позднего и называет раннего
    people.apart(kb, b, a)
    assert people.person(kb, b, None)["like"] is None
    people.one(kb, new, old)
    page = people.person(kb, new, None)
    assert [p["who"] for p in page["also"]] == [old]
    people.separate(kb, new)
    assert people.person(kb, new, None)["also"] == []
    assert people.person(kb, old, None)["also"] == []


def test_a_label_follows_the_rule_of_names(kb):
    uid, = _people(kb, "Глеб")
    with pytest.raises(people.PeopleError) as refused:
        people.set_label(kb, uid, "Глеб\u200b")
    assert refused.value.code == "hidden_character"
    with pytest.raises(people.PeopleError):
        people.set_label(kb, uid, "Г" * 81)
    people.set_label(kb, uid, "  ")
    assert people.person(kb, uid, None)["label"] is None


def test_adopt_moves_the_notes_to_the_new_uid(kb):
    identity.ensure(kb, PERSON)
    me = identity.find(kb, PERSON)["uid"]
    people.refresh(kb)
    kb.execute("UPDATE people_note SET label = 'я' WHERE who = %s", (me,))
    other = str(ids.uuid7())
    identity.adopt(kb, PERSON, other)
    assert kb.execute("SELECT label FROM people_note WHERE who = %s", (other,)).fetchone() == ("я",)
    assert kb.execute("SELECT 1 FROM people_note WHERE who = %s", (me,)).fetchone() is None


def test_people_are_the_person_s_own_and_a_model_gets_403_everywhere(start, kb):
    anna, = _people(kb, "Анна")
    person = start(person=True)
    listed = person.get(f"{V1}/people")
    assert listed.status_code == 200, listed.text
    assert listed.json()["me"]["who"] == identity.find(kb, PERSON)["uid"]
    named = person.patch(f"{V1}/people/{anna}", json={"label": "Аня"})
    assert named.status_code == 200 and named.json()["label"] == "Аня"
    assert person.delete(f"{V1}/people/{anna}").status_code == 204
    assert person.get(f"{V1}/people", params={"group": "removed"}).json()["removed"] == 1
    assert person.post(f"{V1}/people/{anna}/return").status_code == 204
    problem(person.get(f"{V1}/people/anna"), 400, "bad_request", "/people/{who}")
    model = start()
    for method, path, body in (("GET", "/people", None), ("GET", f"/people/{anna}", None),
                               ("PATCH", f"/people/{anna}", {"label": "x"}), ("DELETE", f"/people/{anna}", None),
                               ("POST", f"/people/{anna}/return", None), ("POST", f"/people/{anna}/one", {"with": anna}),
                               ("DELETE", f"/people/{anna}/one", None), ("POST", f"/people/{anna}/apart", {"from": anna})):
        refused = model.request(method, f"{V1}{path}", json=body)
        assert (refused.status_code, refused.json()["code"]) == (403, "person_required"), (method, path)
    agent = person.get(f"{V1}/people", headers={"X-Amemo-Agent": "model:helper"})
    assert agent.status_code == 403
    assert kb.execute("SELECT label FROM people_note WHERE who = %s", (anna,)).fetchone() == ("Аня",)


def test_the_search_reads_about_of_everybody_and_limit_cuts_the_rows_not_the_counts(start, kb):
    """«Люди»: q ищет и в «О себе» среди всех, limit — сколько строк группы пришло («Показать ещё»); числа полные."""
    from amemo import keys
    from test_people_pass import _card
    for seed, about in ((40, "Повар, kitchen.example.org"), (41, "Лаборатория"), (42, "")):
        kid, env = _card(seed, about=about)
        public = keys.unb64url(env["public"][kid])
        people.keep_card(kb, env, public, people.judge_card(env, public)[1])
    person = start(person=True)
    found = person.get(f"{V1}/people", params={"q": "KITCHEN.example"}).json()
    assert [r["name"] for r in found["not_met"]] == ["Человек 40"] and found["not_met_count"] == 1
    cut = person.get(f"{V1}/people", params={"limit": 2}).json()
    assert (len(cut["not_met"]), cut["not_met_count"]) == (2, 3)
    # the last one is outside of the cut, and the search still finds it
    last = next(n for n in ("Человек 40", "Человек 41", "Человек 42") if n not in [r["name"] for r in cut["not_met"]])
    again = person.get(f"{V1}/people", params={"limit": 2, "q": last}).json()
    assert [r["name"] for r in again["not_met"]] == [last]
    problem(person.get(f"{V1}/people", params={"limit": "all"}), 400, "bad_request", "/people")


def test_the_same_id_of_two_members_is_told_only_to_the_administrator(kb):
    """«Тот же id: Анна (2)»: один id назван у двух uid кристалла — строку получает только администратор его, пока
    подключён; участнику, при другом id и при слове «import» — null."""
    from amemo import keys
    first, second, other = _people(kb, "Анна", "Анна", "Борис")
    shared, alone = (keys.derive(bytes([seed]) * 16, "identity").id() for seed in (50, 51))
    crystal = ids.uuid7()
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, crystal_name, role) VALUES "
               "(%s, 'lab', 'https://lab.example.org', 'amt_x', %s, 'Лаборатория', 'member')", (ids.uuid7(), crystal))
    for uid, kid in ((first, shared), (second, shared), (other, alone)):
        kb.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, %s, %s, 'bound', 'server')",
                   (uid, crystal, kid))
    assert people.person(kb, first, None)["same_id"] is None                      # участник: не администратор
    kb.execute("UPDATE remote SET role = 'admin'")
    assert people.person(kb, first, None)["same_id"] == {
        "crystal": "Лаборатория", "crystal_id": str(crystal), "uid": second, "name": "Анна", "num": 2}
    assert people.person(kb, second, None)["same_id"]["uid"] == first
    assert people.person(kb, other, None)["same_id"] is None
    kb.execute("UPDATE person_key SET by = 'import' WHERE person = %s", (second,))
    assert people.person(kb, first, None)["same_id"] is None                      # слово пакета — не слово сервера
    kb.execute("UPDATE person_key SET by = 'server'")
    kb.execute("UPDATE remote SET token = ''")
    assert people.person(kb, first, None)["same_id"] is None                      # отключён: «Команды» нет


def test_numbers_and_labels_reach_only_the_person_not_a_model(start, kb):
    """Поиск модели — имя как сегодня; человеку своего приложения — ещё num и label (people.decorate)."""
    persons = [{"uid": u, "name": "Анна"} for u in _people(kb, "Анна", "Анна")]
    people.refresh(kb)
    people.set_label(kb, persons[1]["uid"], "Аня")
    people.decorate(kb, persons)
    assert [(p["num"], p["label"]) for p in persons] == [(None, None), (2, "Аня")]
    model = start()
    hits = model.get(f"{V1}/search", params={"q": "Анна"}).json()["items"]
    assert all("num" not in ((h.get("credit") or {}).get("person") or {}) for h in hits)


def test_the_similar_name_line_stands_at_the_one_who_took_the_name_too():
    """people-repairs-2: Борис, известный здесь раньше, назвался «Анна» — строка «Похожее имя» стоит и на его
    странице; имя «Анна (2)» похоже на «Анна»."""
    from datetime import datetime, timezone

    from amemo import people as P

    def person(who, name, month):
        return {"who": who, "name": name, "one": None, "apart": [], "num": None, "label": None,
                "first_at": datetime(2026, month, 1, tzinfo=timezone.utc)}

    boris, anna = person("b", "Анна", 3), person("a", "Анна", 5)
    everyone = [boris, anna]
    assert P._like(boris, everyone, {})["who"] == "a"
    assert P._like(anna, everyone, {})["who"] == "b"
    assert P.similar("Анна (2)", "Анна")


def test_remove_and_back_on_the_page_of_the_earlier_of_two_joined(kb):
    """people-repairs-3: после «Один человек с…» страница раннего называет позднего, «Убрать» и «Вернуть» на ней
    меняют общую строку."""
    early, late = _people(kb, "Анна", "Анна")
    people.one(kb, early, late)
    assert [p["who"] for p in people.person(kb, early, None)["also"]] == [late]
    people.remove(kb, early)
    assert people.person(kb, early, None)["removed"] is True
    assert people.person(kb, late, None)["removed"] is True
    people.remove(kb, early, back=True)
    assert people.person(kb, early, None)["removed"] is False
