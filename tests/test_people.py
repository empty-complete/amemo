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
