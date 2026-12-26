"""«Прочитать» в разделе Zotero против поддельного Zotero (литература, lit-34a; спецификация 9.1–9.3): П9.1 (чтение),
П9.2, П9.4, П9.7, П9.17, П9.29. Тесты с базой идут только в CI; настоящий Zotero не нужен."""
import hashlib
import shutil
import time

import pytest

import fake_zotero
from amemo import objects
from amemo.zotero import map as zmap
from amemo.zotero import read
from test_service_write import PERSON

pytest_plugins = ["test_service_write"]


@pytest.fixture
def zotero(tmp_path):
    with fake_zotero.serve(tmp_path) as fake:
        yield fake


def turn_on(kb, *, whole=True, picked=()):
    read.set_settings(kb, {"enabled": True, "whole": whole, "picked": list(picked)})


def cards(kb) -> dict:
    """Карточки из Zotero: название → тело."""
    rows = kb.execute("SELECT r.payload FROM atom_current r JOIN zotero_item z ON z.atom_id = r.atom_id").fetchall()
    return {p["bib"].get("title"): p for (p,) in rows}


# --- без базы: строка раздела и перевод полей


def test_p9_1_one_line_for_each_answer_of_zotero(zotero):
    assert read.connect(base=zotero.base) == {"state": "ready", "version": "10.0.11"}
    zotero.no_version = True
    assert read.connect(base=zotero.base)["state"] == "version"
    zotero.no_version, zotero.status = False, 403
    assert read.connect(base=zotero.base)["state"] == "forbidden"
    zotero.status, zotero.drop = None, True
    assert read.connect(base=zotero.base)["state"] == "silent"        # оборвал — не значит закрыт
    zotero.close()
    assert read.connect(base=zotero.base)["state"] == "closed"


def test_an_item_in_a_third_language_gets_a_label_slot_of_ru_or_en():
    """zotero-4: the label slot was the item's language («de»), which the schema refuses, so German, French and
    Chinese items never became cards."""
    from amemo import cards
    german = zmap.bib({"itemType": "book", "title": "Glasbau", "language": "de-DE"})
    assert german["language"] == "de"                                   # the citation keeps the language
    assert read._body(german, "Glasbau", None, "@z0")["label"] == {"en": "Glasbau"}
    assert cards.language({"language": "uk", "title": "Скло"}) == "ru"
    assert cards.language({"language": "en"}) == "en" and cards.language({}) == "ru"


def test_fields_of_an_item_become_the_card_by_amemo_s_own_table():
    items = {i["key"]: i["data"] for i in fake_zotero._load("library.json")["items"]}
    article = zmap.bib(items["A2B3C4D5"])
    assert article["type"] == "article-journal"
    assert article["container-title"] == "Вестник условной строительной физики"
    assert article["author"][0] == {"family": "Кравцова", "given": "Ирина"}
    assert article["issued"] == {"date-parts": [[2021]]} and article["page"] == "33-47"
    assert "issue" not in article and "keyword" not in article                # пустое не переносится, теги — нет
    book = zmap.bib(items["B2C3D4E5"])
    assert (book["type"], book["ISBN"], book["publisher-place"], book["language"]) == (
        "book", "978-0-00-000000-2", "Leeds", "en")
    report = zmap.bib(items["R2S3T4U5"])
    assert report["author"] == [{"literal": "Лаборатория условных испытаний"}]
    assert (report["number"], report["publisher"], report["issued"]) == ("17/2024", "Условный институт",
                                                                          {"date-parts": [[2024, 5]]})
    assert zmap.bib({"itemType": "somethingNew", "title": "X"}) == {"type": "document", "title": "X", "language": "en"}


def test_the_title_of_an_attachment_without_a_parent_is_the_file_name_without_its_extension():
    def title(title, filename):
        return zmap.attachment_title({"itemType": "attachment", "title": title, "filename": filename})
    assert title("scan-07.pdf", "scan-07.pdf") == "scan-07"            # Zotero назвал его именем файла
    assert title("Отчёт.PDF", "otchet-17-2024.pdf") == "Отчёт"
    assert title("", "scan-07.pdf") == "scan-07"
    assert title("Обзор фасадов", "scan-07.pdf") == "Обзор фасадов"
    assert title("СП 20.13330.2016", "СП 20.13330.2016") == "СП 20.13330.2016"


# --- с базой


def test_p9_1_switched_off_amemo_asks_zotero_nothing(kb, store, docs, zotero):
    assert read.settings(kb)["enabled"] is False
    with pytest.raises(read.ReadError) as refused:
        read.read(kb, store, docs, agent=PERSON, base=zotero.base)
    assert refused.value.code == "zotero_off"
    with pytest.raises(read.ReadError):
        read.collections(kb, base=zotero.base)
    read.set_settings(kb, {"whole": True})                    # выбор без переключателя тоже ничего не спрашивает
    assert zotero.requests == []


def test_p9_1_the_whole_library_gives_cards_and_places_without_reading_a_file(kb, store, docs, zotero):
    turn_on(kb)
    got = read.read(kb, store, docs, agent=PERSON, base=zotero.base)
    assert (got["new"], got["known"], got["failed"], got["complete"]) == (4, 0, 0, True)
    made = cards(kb)
    assert set(made) == {"Тепловые мосты в навесных фасадах: опыт натурных замеров",
                         "Stone and Glass: A Field Guide", "Отчёт об испытаниях условного стеклопакета", "scan-07"}
    article = made["Тепловые мосты в навесных фасадах: опыт натурных замеров"]
    assert set(article["bib_by"].values()) == {"zotero"}
    assert made["scan-07"]["bib"]["type"] == "document"               # вложение без родителя: только название
    rows = kb.execute("SELECT item_key, attachment_key, md5, object_id FROM zotero_item ORDER BY 1, 2").fetchall()
    attached = {(i, a): (md5, obj) for i, a, md5, obj in rows if a}
    assert attached[("A2B3C4D5", "P2Q3R4S5")][0] == zotero.items()["P2Q3R4S5"]["data"]["md5"]
    assert attached[("W2X3Y4Z5", "W2X3Y4Z5")][1] is None
    atom = kb.execute("SELECT atom_id FROM zotero_item WHERE attachment_key = 'P2Q3R4S5'").fetchone()[0]
    assert read.state_of(kb, atom) == "in_zotero"
    assert kb.execute("SELECT count(*) FROM card_raw WHERE format = 'zotero'").fetchone()[0] == 4
    assert not [r for r in zotero.requests if "/file" in r.path or "fulltext" in r.path]
    again = read.read(kb, store, docs, agent=PERSON, base=zotero.base)
    assert (again["new"], again["known"], again["refresh"]) == (0, 0, True)      # «Обновить»: нового нет
    assert set(cards(kb)) == set(made)                                # второй раз карточек не даёт
    assert kb.execute("SELECT count(DISTINCT atom_id) FROM zotero_item").fetchone()[0] == 4


def test_p9_1_a_picked_collection_brings_its_items_with_their_attachments(kb, store, docs, zotero):
    turn_on(kb, whole=False, picked=["C2D3E4F5"])
    got = read.read(kb, store, docs, agent=PERSON, base=zotero.base)
    assert got["new"] == 2
    keys = {r[0] for r in kb.execute("SELECT attachment_key FROM zotero_item WHERE attachment_key <> ''")}
    assert keys == {"P2Q3R4S5", "K2L3M4N5"}
    assert not zotero.seen("GET", "/api/users/0/items/B2C3D4E5")


def test_p9_2_an_unticked_group_library_is_not_read(kb, store, docs, zotero):
    turn_on(kb)
    kb.execute("INSERT INTO zotero_link (library, enabled, whole) VALUES ('group:42', false, true)")
    read.read(kb, store, docs, agent=PERSON, base=zotero.base)
    assert not [r for r in zotero.requests if "/groups/" in r.path]


def test_p9_4_three_thousand_items_give_cards_within_a_minute(kb, store, docs, tmp_path):
    with fake_zotero.serve(tmp_path, fake_zotero.big_library(3000)) as fake:
        turn_on(kb)
        began = time.monotonic()
        got = read.read(kb, store, docs, agent=PERSON, base=fake.base)
        assert time.monotonic() - began < 60
        items = fake.seen("GET", "/api/users/0/items")
        assert items and all(r.query.get("itemType") == ["-note"] for r in items)    # ни одной заметки не просили
        assert not [r for r in fake.requests if "/file" in r.path or "fulltext" in r.path]
    parents = sum(1 for i in fake.library["items"] if i["data"]["itemType"] == "journalArticle")
    assert got["new"] == parents
    assert kb.execute("SELECT count(*) FROM object_place WHERE kind = 'zotero'").fetchone()[0] == 0
    lone = kb.execute("SELECT count(*) FROM zotero_item WHERE attachment_key <> '' AND object_id IS NULL").fetchone()
    assert lone[0] == got["attachments"] > 0                         # все — «В Zotero»: файлы не читались


def test_p9_7_tags_of_zotero_wait_as_a_proposal_not_in_the_card(kb, store, docs, zotero):
    turn_on(kb)
    read.read(kb, store, docs, agent=PERSON, base=zotero.base)
    article = cards(kb)["Тепловые мосты в навесных фасадах: опыт натурных замеров"]
    assert "keyword" not in article["bib"] and not article.get("tags")
    atom = kb.execute("SELECT atom_id FROM zotero_item WHERE item_key = 'A2B3C4D5' AND attachment_key = ''").fetchone()
    proposal = kb.execute("SELECT origin, fields, state FROM card_proposal WHERE atom_id = %s", atom).fetchone()
    assert proposal == ("zotero", {"tags": ["фасады", "теплотехника"]}, "open")


def test_p9_17_a_file_amemo_knows_is_recognised_in_zotero_by_md5_without_reading(kb, store, docs, zotero):
    source = zotero.file_path("K2L3M4N5")
    shutil.copy(source, docs / "otchet.pdf")
    version = objects.ingest(kb, store, docs, "otchet.pdf", agent=PERSON)
    kb.execute("INSERT INTO object_facts (digest, md5) VALUES (%s, %s) ON CONFLICT (digest) DO UPDATE SET md5 = "
               "EXCLUDED.md5", (version.digest, hashlib.md5(source.read_bytes()).hexdigest()))
    turn_on(kb)
    got = read.read(kb, store, docs, agent=PERSON, base=zotero.base)
    assert got["files_known"] == 1
    row = kb.execute("SELECT object_id, n FROM zotero_item WHERE attachment_key = 'K2L3M4N5'").fetchone()
    assert row == (version.object_id, version.n)
    place = kb.execute("SELECT object_id, value FROM object_place WHERE kind = 'zotero'").fetchone()
    assert place == (version.object_id, "user/K2L3M4N5")
    report = cards(kb)["Отчёт об испытаниях условного стеклопакета"]
    assert report["sources"][0]["object"] == f"obj:{version.object_id}"
    assert not [r for r in zotero.requests if "/file" in r.path or "fulltext" in r.path]


def test_p9_29_zotero_without_the_minus_filter_still_gives_no_note_cards(kb, store, docs, zotero):
    zotero.no_minus_note = True
    turn_on(kb)
    got = read.read(kb, store, docs, agent=PERSON, base=zotero.base)
    assert got["new"] == 4
    assert "Список на лето: две книги о стекле." not in str(cards(kb))


def test_an_interrupted_reading_leaves_no_card_without_its_key(kb, store, docs, zotero, monkeypatch):
    """zotero-5: cards were committed package by package and their zotero_item rows only at the end, so a reading
    that broke off left orphan cards and the next «Прочитать» wrote every one of them again."""
    turn_on(kb)
    monkeypatch.setattr(read, "BATCH", 1)
    real, calls = read.check.submit, []

    def breaks(*args, **kwargs):
        calls.append(1)
        if len(calls) == 3:
            raise RuntimeError("the app was closed")
        return real(*args, **kwargs)
    monkeypatch.setattr(read.check, "submit", breaks)
    with pytest.raises(RuntimeError):
        read.read(kb, store, docs, agent=PERSON, base=zotero.base)
    monkeypatch.setattr(read.check, "submit", real)
    orphans = kb.execute("SELECT count(*) FROM atom_current r WHERE r.payload ->> 'kind' = 'document' AND NOT EXISTS "
                         "(SELECT 1 FROM zotero_item z WHERE z.atom_id = r.atom_id)").fetchone()[0]
    assert orphans == 0
    read.read(kb, store, docs, agent=PERSON, base=zotero.base)
    twice = kb.execute("SELECT item_key FROM zotero_item GROUP BY item_key "
                       "HAVING count(DISTINCT atom_id) > 1").fetchall()
    assert twice == [] and len(cards(kb)) == 4


def test_two_items_with_one_doi_and_other_unread_files_stay_two_cards_and_become_a_pair(kb, store, docs, tmp_path):
    lib, files = fake_zotero._load("library.json"), fake_zotero._load("files.json")
    items = {i["key"]: i for i in lib["items"]}
    twin = {**items["A2B3C4D5"], "key": "A3B3C4D5", "data": {**items["A2B3C4D5"]["data"], "key": "A3B3C4D5"}}
    pdf = {**items["P2Q3R4S5"], "key": "P3Q3R4S5",
           "data": {**items["P2Q3R4S5"]["data"], "key": "P3Q3R4S5", "parentItem": "A3B3C4D5"}}
    lib["items"] += [twin, pdf]
    files["P3Q3R4S5"] = {"pages": ["Another edition of the paper with other text."]}
    with fake_zotero.serve(tmp_path, (lib, files)) as zotero:
        turn_on(kb)
        read.read(kb, store, docs, agent=PERSON, base=zotero.base)
    atoms = [r[0] for r in kb.execute("SELECT DISTINCT atom_id FROM zotero_item WHERE item_key IN ('A2B3C4D5', "
                                      "'A3B3C4D5')")]
    assert len(atoms) == 2
    assert kb.execute("SELECT count(*) FROM atom WHERE id = ANY(%s) AND status = 'superseded'",
                      (atoms,)).fetchone()[0] == 0
    assert kb.execute("SELECT count(*) FROM review_item WHERE reason = 'duplicate' AND record_id = ANY(%s)",
                      (atoms,)).fetchone()[0] == 1
