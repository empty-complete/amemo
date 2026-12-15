"""Названия записей для поиска дубликатов (record_name): производная текущей ревизии, строится вместе с поиском и
перестраивается после смены версии проекции (план 2026-12-15-amemo-duplicates, задача 3)."""
import psycopg
import pytest
from psycopg.types.json import Jsonb

from amemo import db, records, search

AGENT = "model:tester"


def put(pg, body, record_id=None):
    return records.commit(pg, [records.Item("atom", body, record_id)], agent=AGENT).revisions[0].record_id


def keys(pg, record_id):
    return {k for (k,) in pg.execute("SELECT key FROM record_name WHERE record_id = %s", (record_id,))}


def test_record_name_follows_the_current_revision(pg):
    db.prepare(pg)
    rid = put(pg, {"kind": "person", "label": {"ru": "Пальчиковский В.В."}, "aliases": ["Вадим Пальчиковский"]})
    assert keys(pg, rid) == {"n:пальчиковский в в", "w:пальчиковский", "n:вадим пальчиковский", "w:вадим"}
    put(pg, {"kind": "person", "label": {"ru": "Иванов"}}, rid)
    assert keys(pg, rid) == {"n:иванов", "w:иванов"}


def test_rebuild_fills_record_name(pg):
    db.prepare(pg)
    rid = put(pg, {"kind": "person", "label": {"ru": "Петров"}})
    pg.execute("DELETE FROM record_name")
    search.rebuild_search(pg)
    assert keys(pg, rid) == {"n:петров", "w:петров"}


def test_prepare_builds_names_for_a_base_of_an_earlier_projection(pg):
    db.prepare(pg)
    rid = put(pg, {"kind": "organization", "label": {"ru": "ООО «Ромашка»"}})
    pg.execute("DELETE FROM record_name")
    pg.execute("UPDATE meta SET value = %s WHERE key = 'search_projection'", (Jsonb(search.UNICODE_CASE_PROJECTION),))
    db.prepare(pg)
    assert keys(pg, rid) == {"n:ооо ромашка"}                       # слова имени — только у людей (M4)


def test_merge_and_distinct_rows_cannot_be_deleted(pg):
    db.prepare(pg)
    a, b = sorted([put(pg, {"kind": "person", "label": {"ru": "А"}}), put(pg, {"kind": "person", "label": {"ru": "Б"}})])
    pg.execute("INSERT INTO agent (id) VALUES ('person:o') ON CONFLICT DO NOTHING")
    pg.execute("INSERT INTO distinct_pair (id, a, b, reason, agent, created_at) VALUES "
               "('01900000-0000-7000-8000-000000000001', %s, %s, 'two people', 'person:o', now())", (a, b))
    with pytest.raises(psycopg.errors.RaiseException):
        pg.execute("DELETE FROM distinct_pair")
    with pytest.raises(psycopg.errors.CheckViolation):
        pg.execute("INSERT INTO distinct_pair (id, a, b, reason, agent, created_at) VALUES "
                   "('01900000-0000-7000-8000-000000000002', %s, %s, 'two people', 'person:o', now())", (b, a))


def test_m4_kinds_that_name_nothing_get_no_names(pg):
    db.prepare(pg)
    note = put(pg, {"kind": "note", "label": {"ru": "Итоги недели"}, "body": {"ru": "Текст."}})
    assert keys(pg, note) == set()
