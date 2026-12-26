"""Сверка цитаты в документе из Zotero (литература, lit-35; таблица «Документ из Zotero» раздела 7.4): П7.9–П7.12,
П7.14, по строке таблицы на проверку. Текст Zotero может только подтвердить цитату: «не найдена» говорит только файл.
Тесты идут только в CI."""
from test_zotero_files import FILE, LATIN, cite, put_file, read_all, text_rows, version_of

pytest_plugins = ["test_service_write", "test_zotero_files"]

LONE = "W2X3Y4Z5"


def origin(kb, digest) -> list:
    return [r[0] for r in kb.execute("SELECT origin FROM quote_around WHERE digest = %s", (digest,))]


def test_p7_9_zotero_open_md5_the_same_the_page_in_its_text_confirms(kb, store, docs, zotero):
    put_file(zotero, FILE, LATIN)
    read_all(kb, store, docs, zotero)
    *_, digest = version_of(kb, FILE)
    assert cite(kb, store, docs, FILE, 3, LATIN[2])[:2] == ("ok", 3)
    assert origin(kb, digest) == ["zotero"]
    assert zotero.seen("GET", f"/api/users/0/items/{FILE}/fulltext")


def test_p7_10_the_quote_written_otherwise_in_zotero_is_decided_by_the_file(kb, store, docs, zotero):
    said = [*LATIN[:2], "The ther-\nmal resis tance of the sample was meas ured twice.", *LATIN[3:]]
    put_file(zotero, FILE, LATIN, said=said)
    read_all(kb, store, docs, zotero)
    *_, digest = version_of(kb, FILE)
    assert cite(kb, store, docs, FILE, 3, LATIN[2])[:2] == ("ok", 3)       # не «не найдена»
    assert origin(kb, digest) == ["file"]
    assert text_rows(kb, digest) == 0


def test_p7_11_a_page_zotero_did_not_read_comes_from_the_file(kb, store, docs, zotero):
    """В спецификации — 300 страниц, у Zotero 200, цитата со страницы 250; здесь то же в малом: 5, 3 и 5."""
    put_file(zotero, FILE, LATIN, said=LATIN, indexed=3)
    read_all(kb, store, docs, zotero)
    *_, digest = version_of(kb, FILE)
    assert cite(kb, store, docs, FILE, 5, LATIN[4])[:2] == ("ok", 5)
    assert origin(kb, digest) == ["file"]


def test_p7_9_an_attachment_without_zotero_text_is_read_from_the_file(kb, store, docs, zotero):
    put_file(zotero, LONE, LATIN[:2])
    zotero.files[LONE]["fulltext"] = False                                  # 404: текста у Zotero ещё нет
    read_all(kb, store, docs, zotero)
    *_, digest = version_of(kb, LONE)
    assert cite(kb, store, docs, LONE, 2, LATIN[1])[:2] == ("ok", 2)
    assert origin(kb, digest) == ["file"]


def test_p7_14_zotero_text_with_a_wrong_split_is_not_used_for_pages(kb, store, docs, zotero):
    said = [LATIN[0], LATIN[1] + "\fextra part", LATIN[2]]
    put_file(zotero, FILE, LATIN, said=said, indexed=3)
    read_all(kb, store, docs, zotero)
    *_, digest = version_of(kb, FILE)
    assert cite(kb, store, docs, FILE, 3, LATIN[2])[:2] == ("ok", 3)
    assert origin(kb, digest) == ["file"]


def test_p7_9_another_md5_of_the_attachment_does_not_use_its_text(kb, store, docs, zotero):
    said = [*LATIN[:2], "Quite another text that Zotero has for a new file.", *LATIN[3:]]
    put_file(zotero, FILE, LATIN, said=said)
    read_all(kb, store, docs, zotero)
    *_, digest = version_of(kb, FILE)
    kb.execute("UPDATE zotero_item SET md5 = %s WHERE attachment_key = %s", ("0" * 32, FILE))
    verdict, _, _ = cite(kb, store, docs, FILE, 3, "Quite another text that Zotero has for a new file.")
    assert verdict != "ok"                                                  # решил файл, а не чужой текст
    assert origin(kb, digest) == []


def test_p7_12_zotero_closed_the_hint_checks_and_without_the_file_the_record_stays(kb, store, docs, zotero):
    put_file(zotero, FILE, LATIN)
    read_all(kb, store, docs, zotero)
    object_id, n, digest = version_of(kb, FILE)
    zotero.close()
    assert cite(kb, store, docs, FILE, 2, LATIN[1])[:2] == ("ok", 2)         # по подсказке
    zotero.file_path(FILE).unlink()
    verdict, page, result = cite(kb, store, docs, FILE, 4, LATIN[3], label="Фотографии образца приложены")
    assert result.state == "approved" and verdict == "no_file" and page is None
    assert text_rows(kb, digest) == 0
