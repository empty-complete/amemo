"""Таблицы Zotero (литература, 0073, lit-34a): П4.15 — окружение цитаты документа из Zotero не кэш, как текст страниц
(0070): меняется и удаляется только с настройкой amemo.text_forget, и каждая сторона не длиннее 300 знаков. Тесты идут
только в CI."""
import psycopg
import pytest

from amemo import sync_schema

pytest_plugins = ["test_service_write"]          # фикстура kb

ROW = ("sha256:" + "a" * 64, "q1", 3)
FORGET = "SELECT set_config('amemo.text_forget', 'on', true)"


def _around(kb, before="до цитаты", after="после цитаты"):
    kb.execute("INSERT INTO quote_around (digest, quote_hash, page, before, after, origin, taken_at) "
               "VALUES (%s, %s, %s, %s, %s, 'zotero', now())", (*ROW, before, after))


@pytest.mark.parametrize("statement", [
    "UPDATE quote_around SET before = 'другое' WHERE digest = %s",
    "DELETE FROM quote_around WHERE digest = %s",
    "TRUNCATE quote_around",
])
def test_p4_15_the_words_around_a_quote_change_only_with_the_setting(kb, statement):
    _around(kb)
    with pytest.raises(psycopg.errors.RaiseException, match="amemo.text_forget"):
        kb.execute(statement, (ROW[0],) if "%s" in statement else None)
    with kb.transaction():
        kb.execute(FORGET)
        kb.execute(statement, (ROW[0],) if "%s" in statement else None)


def test_p4_15_a_side_longer_than_300_characters_is_refused(kb):
    with pytest.raises(psycopg.errors.CheckViolation):
        _around(kb, before="я" * 301)
    _around(kb, before="я" * 300, after="z" * 300)
    assert {sync_schema.TABLES[t] for t in ("zotero_link", "zotero_item", "zotero_annotation", "zotero_sent",
                                            "quote_around")} == {(sync_schema.LOCAL, None)}
