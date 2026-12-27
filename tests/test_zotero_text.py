"""Текст документа из Zotero (литература, lit-35; спецификация 6.8): деление текста Zotero — без базы; П6.29, П6.30,
П6.31 против поддельного Zotero — тесты с базой идут только в CI."""
import shutil

from amemo import objects
from amemo.zotero import text
from amemo.zotero.client import Fulltext
from test_service_write import PERSON
from test_zotero_files import FILE, LATIN, cite, put_file, read_all, text_rows, version_of

pytest_plugins = ["test_service_write", "test_zotero_files"]

QUOTE = "Сопротивление теплопередаче образца составило 0,72."


def full(content, pages=None, total=None, chars=None):
    return Fulltext(content, pages, total, chars, chars, 1)


def test_p7_14_the_split_is_trusted_only_with_exactly_indexed_pages():
    assert text.trusted_split(full("a\fb\fc", 3, 5)) == ["a", "b", "c"]
    assert text.trusted_split(full("a\fb\fc\f", 3, 3)) == ["a", "b", "c"]       # \f после последней страницы
    assert text.trusted_split(full("a\fb\fx\fc", 3, 3)) is None                # частей больше, чем indexedPages
    assert text.trusted_split(full("a\fb", 3, 3)) is None
    assert text.trusted_split(full("all of the book", chars=15)) is None         # EPUB: страниц нет
    assert text.trusted_split(None) is None


def test_the_surroundings_are_at_most_300_characters_each_side():
    page = "а" * 500 + " " + QUOTE + " " + "б" * 500
    start = page.index(QUOTE)
    assert text._span(page, QUOTE) == (start, start + len(QUOTE))
    assert text._span(page.replace(" ", "\n"), QUOTE.replace(" ", "  ")) is not None   # пробелы иные — найдена


def test_p6_29_no_line_of_object_text_after_the_check_and_the_text_of_a_page(kb, store, docs, zotero):
    put_file(zotero, FILE, LATIN, indexed=3)                 # Zotero прочитал 3 страницы из 5: весь текст — из файла
    read_all(kb, store, docs, zotero)
    object_id, n, digest = version_of(kb, FILE)
    verdict, page, result = cite(kb, store, docs, FILE, 3, LATIN[2])
    assert (verdict, page) == ("ok", 3), result.report
    pages = objects.extraction(kb, store, object_id, n).pages            # «Текст страницы»: в память
    assert pages and len(pages) == 5
    assert text_rows(kb, digest) == 0
    around = kb.execute("SELECT page, origin, char_length(before) <= 300 AND char_length(after) <= 300 "
                        "FROM quote_around WHERE digest = %s", (digest,)).fetchall()
    assert around == [(3, "zotero", True)]


def test_p6_30_text_kept_before_the_document_came_into_zotero_stays(kb, store, docs, zotero):
    path = put_file(zotero, FILE, LATIN)
    copy = docs / "copy of the report.pdf"
    shutil.copy(path, copy)
    added = objects.add_file(kb, store, copy, agent=PERSON)
    digest = added.version.digest
    before = text_rows(kb, digest)
    assert before == 5
    read_all(kb, store, docs, zotero)
    object_id, n, same = version_of(kb, FILE)
    assert (object_id, same) == (added.version.object_id, digest)        # те же байты — та же версия, место Zotero
    copy.unlink()
    assert LATIN[2] in objects.extraction(kb, store, object_id, n).pages[2]
    assert text_rows(kb, digest) == before


def test_p6_31_a_forgotten_text_writes_no_surroundings_again(kb, store, docs, zotero):
    """Сама кнопка «Забыть текст» — page_text.forget (lit-20); здесь — что после неё сверка и открытие ничего
    не пишут."""
    read_all(kb, store, docs, zotero)
    object_id, n, digest = version_of(kb, FILE)
    kb.execute("UPDATE object_facts SET forgotten_at = now() WHERE digest = %s", (digest,))
    verdict, _, _ = cite(kb, store, docs, FILE, 3, QUOTE)
    assert verdict == "ok"                                                 # цитата сверена
    objects.extraction(kb, store, object_id, n)
    assert text_rows(kb, digest) == 0
    assert kb.execute("SELECT count(*) FROM quote_around WHERE digest = %s", (digest,)).fetchone()[0] == 0
