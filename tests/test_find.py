"""Поиск окна (GET /find, amemo/find.py): порядок, недописанное слово, место находки, отбор, версии, права. Место и
запрос слова — без базы; остальное — на PostgreSQL 18."""
import uuid
from datetime import datetime

import pytest

import cards_support
import contract
from amemo import api, cards, crystals, find, lang, objects, visibility
from amemo.check import Proposal, submit
from test_service_write import PERSON, V1
from versions_support import cloud_crystal, twin, write

pytest_plugins = ["test_service_write"]


# --- без базы: место находки и слово ---

def place(text, title, body, typing=True):
    payload = {"kind": "fact", "label": {"ru": title}, "body": {"ru": body}}
    return find._place(payload, title, text, find._patterns(text, typing))


def marked(found) -> list[str]:
    """The marked words as a browser cuts them: by UTF-16 units."""
    units = found["text"].encode("utf-16-le")
    return [units[2 * a:2 * b].decode("utf-16-le") for a, b in found["marks"]]


def test_the_place_is_cut_at_word_edges_around_the_word_and_marked_in_utf_16():
    body = "Начало записи 𝛼𝛽. " + "Мачта стоит на крыше. " * 5 + "При порывах 𝛾 ВЕТРА больше обычного " + "ждём. " * 40
    found = place("порывы ветра", "Наблюдение", body)
    assert marked(found) == ["порывах", "ВЕТРА"]
    assert found["text"].startswith("…") and found["text"].endswith("…") and len(found["text"]) < 110
    cut = found["text"].strip("…")
    assert f" {cut} " in f" {' '.join(body.split())} "                      # целые слова с обеих сторон


def test_no_place_when_the_title_holds_the_word_or_nothing_does():
    assert place("вет", "Ветровая нагрузка", "Порывы ветра") is None
    assert place("тровая", "Ветровая нагрузка", "Порывы ветра") is None
    assert place("снег", "Наблюдение", "Порывы ветра") is None
    # слово ищется и по началу без окончания; дописанный предлог места не даёт
    assert marked(place("ветровые ", "Наблюдение", "Нагрузка ветровая", typing=False)) == ["ветровая"]
    assert place("ветер на ", "Ветер", "Поставлен на крыше", typing=False) is None


def test_the_unfinished_word_is_one_quoted_word_and_its_stem_may_be_shorter():
    assert lang.beginning("o'k\\:*") == r"'o''k\\:*':*"
    assert lang.stems("calculat") == "'calcula' | 'calcul' | 'calcu' | 'calc'"
    assert lang.stems("runni") == "'runn' | 'run'" and lang.stems("вет") == ""
    # словарь языка видит слово целиком, а слово из частей — недописанным: первая его часть хранится основой
    assert lang.stemmed("усил", "'усил':*") == "'усил'" and lang.stemmed("снего-ветр", "asked") == "asked"


# --- записи ---

def put(kb, label, text=None, *, crystal=None, agent=PERSON, **more) -> str:
    body = {"kind": "fact", "label": {"ru": label}, "summary_plain": {"ru": text or label}, **more}
    return f"atm:{write(kb, body, crystal=crystal, agent=agent)}"


def refs(kb, q=None, **kw) -> list[str]:
    return [item["ref"] for item in find.find(kb, q, **{"limit": 50, **kw})["records"]["items"]]


def test_the_order_is_title_mark_beginning_middle_mark_beginning_words(kb):
    words = put(kb, "Прибор", "Рядом работает МС-1 на мачте")
    begins_mark = put(kb, "Паспорт", codes=["МС-1/2"])
    holds, begins = put(kb, "Погрешность МС-1"), put(kb, "МС-1 на крыше")
    mark, title = put(kb, "Метеостанция", codes=["МС-1"]), put(kb, "мс-1")
    put(kb, "Крыша", "Без прибора")
    order = [title, mark, begins, holds, begins_mark, words]
    assert refs(kb, "МС-1") == order == refs(kb, "мс-1")                     # марка — без учёта регистра, как название
    first = find.find(kb, "МС-1", limit=2)
    assert [i["ref"] for i in first["records"]["items"]] == order[:2] and first["records"]["more"]
    assert first["exact"] == title and "place" not in first["records"]["items"][0]
    last = find.find(kb, "МС-1", limit=4, offset=2, groups=["records"])
    assert [i["ref"] for i in last["records"]["items"]] == order[2:] and not last["records"]["more"]
    assert marked(last["records"]["items"][-1]["place"]) == ["МС-1"]
    assert "exact" not in find.find(kb, "МС-1 на")


def test_the_last_word_may_be_unfinished_in_both_languages(kb):
    wind = put(kb, "Наблюдение", "Порывы ветра усиливаются у кровли")
    steady = put(kb, "Расчёт", "Проверена устойчивость стойки")

    def english(label, text):
        return f"atm:{write(kb, {'kind': 'fact', 'label': {'en': label}, 'summary_plain': {'en': text}})}"
    gusts, force = english("Observation", "He calculates the GUSTS"), english("Load", "The force on a post")
    frame = put(kb, "Изделие", "Алюминиево-деревянное окно")
    put(kb, "Условие", "Установка по уставу")
    for q, found in (("порывы вет", wind), ("ВЕТРА УСИЛ", wind), ("calcu", gusts), ("calculates gus", gusts),
                     # слово ищется по набранным буквам, а не по их основе «ус»; «for» — и предлог, и начало «force»
                     ("усил", wind), ("for", force), ("алюминиево-дер", frame), ("порывы при", wind),
                     # буква за основой слова: «calculates» хранится как calcul, «устойчивость» — как устойчив
                     ("calculat", gusts), ("устойчивос", steady)):
        assert refs(kb, q) == [found], q
    assert refs(kb, "порывы вет ") == []                                     # пробел: слово целое, такого нет
    assert refs(kb, "порывы ветра ") == [wind]
    assert refs(kb, "порывы щук") == []                                      # короткое слово требуется, как всякое
    assert refs(kb, "ветра -усиливаются") == [] == refs(kb, "п")             # одна буква — только в названиях
    assert refs(kb, "н") == [wind]


def test_signs_of_like_are_signs_and_a_capital_letter_hides_nothing(kb):
    percent, line = put(kb, "ЗАПАС 5%"), put(kb, "Деталь", codes=["Т_5"])
    put(kb, "Запас 50")
    put(kb, "Узел", codes=["ТА5"])
    assert refs(kb, "%") == [percent] and refs(kb, "запас 5%")[0] == percent
    assert refs(kb, "Т_")[0] == line and find.find(kb, "Т_5")["exact"] == line


def test_a_filter_narrows_records_and_without_a_text_shows_the_newest(kb):
    work, home = (uuid.UUID(crystals.create(kb, name, agent=PERSON)["id"]) for name in ("Работа", "Дом"))
    main = put(kb, "Ветер один", tags=["крыша", "ветер"])
    here = put(kb, "Ветер два", crystal=work, tags=["крыша"])
    there = put(kb, "Ветер три", crystal=home, tags=["крыша", "ветер"], agent="model:bot")
    kb.execute("UPDATE search_document SET updated_at = '2026-01-01T00:00:00Z' WHERE record_id = %s", (main[4:],))
    assert set(refs(kb, "ветер")) == {main, here, there}
    assert set(refs(kb, "ветер", crystal=[str(work), str(home)])) == {here, there}
    assert set(refs(kb, "ветер", tag=["ветер", "крыша"])) == {main, there}
    assert refs(kb, tag=["крыша"]) == [there, here, main]
    assert refs(kb, " ", since="2026-06-01T00:00:00Z") == [there, here]
    assert refs(kb, author=["agents"], owner=PERSON, kind=["fact"]) == [there]
    assert refs(kb, tag=["крыша"], limit=1, offset=1, groups=["records"]) == [here]
    # без текста — одни записи; отбор не сужает теги, и их в ответе нет
    assert set(find.find(kb, tag="крыша", documents=True)) == {"records"}
    assert set(find.find(kb, "ветер", tag="крыша")) == {"records"}
    assert find.find(kb, "вет")["tags"] == {"items": ["ветер"], "more": False}
    for wrong in ({}, {"q": "<private>тайна</private>"}, {"q": "ветер", "offset": 1}, {"q": "ветер", "limit": 51},
                  {"q": "ветер", "groups": ["people"]}):
        with pytest.raises(api.BadRequest):
            find.find(kb, **wrong)


def test_a_record_and_its_cloud_version_are_one_row(kb):
    lab = cloud_crystal(kb)
    mine = uuid.UUID(put(kb, "Насос", "Стоит в подвале")[4:])
    cloud = twin(kb, mine, lab, {"kind": "fact", "label": {"ru": "Насос"},
                                 "summary_plain": {"ru": "Насос заменён, новый демпфер"}})
    assert refs(kb, "насос") == [f"atm:{mine}"]
    assert refs(kb, "демпф") == [f"atm:{cloud}"]                             # слово есть только в облачной версии
    assert refs(kb, "насос", crystal=[str(lab)]) == [f"atm:{cloud}"]


def test_a_limited_call_finds_neither_another_crystal_nor_a_private_record(kb):
    work = uuid.UUID(crystals.create(kb, "Работа", agent=PERSON)["id"])
    seen = put(kb, "Ветер", codes=["В-1"])
    put(kb, "Ветер", crystal=work, codes=["В-1"])
    put(kb, "Ветер", codes=["В-1"], scope={"visibility": "private"})
    with visibility.using([crystals.main_id(kb)]):
        for q in ("ветер", "вет", "В-1"):
            assert refs(kb, q) == [seen], q
        assert refs(kb, kind="fact") == [seen]


def test_a_row_carries_the_first_value_in_the_window_and_on_the_page_of_results(kb, start):
    """The rows of both are alike: value, and place only for a word the title does not hold. /search adds the time."""
    values = {"values": [{"property": "speed", "amount": 12, "unit": "m/s"}, {"property": "speed", "amount": 15}]}
    limit = put(kb, "Остановка работ", "При порывах ветра спуск не начинают", content=values)
    plain = put(kb, "Порывы на стройке")
    client = start(person=True)
    for path in ("/find", "/search"):
        body = contract.check(client.get(f"{V1}{path}", params={"q": "порывы"}), path)
        rows = {row["ref"]: row for row in (body["records"] if path == "/find" else body)["items"]}
        assert rows[limit]["value"] == {"amount": 12, "unit": "m/s"}, path
        assert marked(rows[limit]["place"]) == ["порывах"], path
        assert not rows[plain].keys() & {"value", "place"}, path
    since = kb.execute("SELECT recorded_at FROM atom_current WHERE atom_id = %s", (limit[4:],)).fetchone()[0]
    assert datetime.fromisoformat(rows[limit]["recorded_at"]) == since


# --- путь ---

def test_the_route_answers_by_groups_and_writes_nothing(start, kb, store, docs, tmp_path):
    fact = put(kb, "Нагрузка на стойку", "Считается по своду правил", tags=["нагрузка"])
    card, = cards_support.write(kb, store, docs, [cards_support.body("Свод", {
        "type": "standard", "number": "СП 20.13330.2016", "title": "Нагрузки и воздействия", "language": "ru",
        "issued": {"date-parts": [[2016]]}})])
    objects.ingest(kb, store, docs, "НД/СП 99.pdf", agent=PERSON)
    person, agent = start(person=True), start()
    before = kb.execute("SELECT count(*) FROM retrieval").fetchone()[0]

    def ask(client, **params):
        return contract.check(client.get(f"{V1}/find", params=params), "/find")

    found = ask(person, q="нагрузк")
    assert [i["ref"] for i in found["records"]["items"]] == [fact] and found["tags"]["items"] == ["нагрузка"]
    # карточка документа — в своей группе, а не среди записей
    place = {"id": str(crystals.main_id(kb)), "name": "Основной"}
    assert found["documents"] == {"more": False, "items": [
        {"id": str(card["record_id"]), "label": "СП 20.13330.2016 Нагрузки и воздействия", "type": None,
         "year": "2016", "crystal": place}]}
    named = ask(person, q="сп", **{"in": "documents"})
    assert set(named) == {"documents"}
    assert {(i["label"], i["type"]) for i in named["documents"]["items"]} == {
        ("СП 20.13330.2016 Нагрузки и воздействия", None), ("СП 99.pdf", "pdf")}
    # поле пустое, раздел открыт: последние в нём, без отбора и с ним
    assert [i["ref"] for i in ask(person, **{"in": "records"})["records"]["items"]] == [fact]
    newest = ask(person, **{"in": "documents"})
    assert set(newest) == {"documents"} and {i["label"] for i in newest["documents"]["items"]} == {
        "СП 20.13330.2016 Нагрузки и воздействия", "СП 99.pdf"}
    # документы — страница человека: у агента этой группы нет, и это не отказ
    assert set(ask(agent, q="нагрузк")) == {"records", "tags"}
    # поэтому карточку он находит по её номеру среди записей, как в /search; у человека она — в своей группе
    number, ref = "СП 20.13330.2016", f"atm:{card['record_id']}"
    known = ask(agent, q=number)
    assert known["exact"] == ref and [i["ref"] for i in known["records"]["items"]] == [ref]
    assert ask(person, q=number)["records"]["items"] == []
    assert set(ask(person, q="нагрузк", kind="fact")) == {"records"}
    answer = person.get(f"{V1}/find")
    assert answer.status_code == 400 and contract.check(answer, "/find")["code"] == "bad_request"
    assert kb.execute("SELECT count(*) FROM retrieval").fetchone()[0] == before
    assert not list(tmp_path.rglob("queries.jsonl"))


def test_documents_are_narrowed_by_their_card(start, kb, store, docs):
    work = uuid.UUID(crystals.create(kb, "Работа", agent=PERSON)["id"])

    def card(title, number, **kw):
        body = cards_support.body(title, {"type": "standard", "number": number, "title": title, "language": "ru"},
                                  tags=["ветер"] if kw else [])
        done = submit(kb, store, docs, [Proposal("atom", body)], agent=PERSON, **kw)
        assert done.state == "approved", done.report["issues"]
        return str(done.records[0]["record_id"])

    here, there = card("НАГРУЗКИ", "СП 20"), card("Нагрузки ветровые", "СП 21", crystal=work)
    client = start(person=True)

    def ids(**params):
        found = contract.check(client.get(f"{V1}/find", params={"q": "нагрузки", **params}), "/find")
        return [item["id"] for item in found["documents"]["items"]]

    assert ids(q="СП 2") == [there, here] and ids(q="нагрузки ветровые") == [there]
    assert ids(crystal=str(work)) == [there] == ids(tag="ветер")
    assert ids(author="agents") == [] and ids(since="2100-01-01T00:00:00Z") == []
    assert ids(limit=1, offset=1, **{"in": "documents"}) == [here]
    assert ids(q="", crystal=str(work), **{"in": "documents"}) == [there]    # поле пустое: последние под отбором
    # копия карточки в облачном кристалле строкой не идёт, и под его отбором стоит своя карточка
    lab = cloud_crystal(kb)
    cards.publish_copy(kb, lab, here, agent=PERSON)
    assert ids() == [there, here] and ids(crystal=str(lab)) == [here]
