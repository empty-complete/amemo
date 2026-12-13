"""Несколько локальных кристаллов (спецификация 2026-12-13-amemo-crystals-design): основной кристалл, действия,
создание записей в кристалле, фильтр crystal на путях чтения — на PostgreSQL 18."""
import uuid

import pytest

from amemo import crystals, db, records
from amemo.records import Item

PERSON = "person:ann"
MODEL = "model:test"


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def atom(kb, label, **kw) -> str:
    payload = {"kind": "fact", "label": {"ru": label}, "summary_plain": {"ru": label}}
    done = records.commit(kb, [Item("atom", payload)], agent=MODEL, **kw)
    return f"atm:{done.revisions[0].record_id}"


def crystal_of(kb, ref) -> uuid.UUID:
    return kb.execute("SELECT crystal FROM atom WHERE id = %s", (ref[4:],)).fetchone()[0]


def base_id(kb) -> uuid.UUID:
    return uuid.UUID(kb.execute("SELECT value #>> '{}' FROM meta WHERE key = 'base_id'").fetchone()[0])


def snapshot(kb) -> tuple:
    return (kb.execute("SELECT * FROM crystal ORDER BY id").fetchall(),
            kb.execute("SELECT id, crystal FROM atom ORDER BY id").fetchall(),
            kb.execute("SELECT count(*) FROM crystal_log").fetchone())


# --- основной кристалл ---

def test_new_base_has_one_main_crystal(kb):
    assert kb.execute("SELECT id, name, retired_at, merged_into FROM crystal").fetchall() == [
        (base_id(kb), "Основной", None, None)]
    assert crystals.main_id(kb) == base_id(kb)
    assert crystal_of(kb, atom(kb, "Анкер М10")) == base_id(kb)          # без кристалла — в основной
    before = snapshot(kb)
    db.prepare(kb)
    assert snapshot(kb) == before


def test_upgrade_puts_every_atom_into_the_main_crystal(pg, migrations_before):
    """База на 0031 с записями и именем: один основной кристалл с id = base_id и этим именем, все атомы в нём;
    повторная подготовка ничего не меняет."""
    with migrations_before("0032_crystal.sql") as pending:
        db.prepare(pg)
        db.set_base_name(pg, "Мастерская")
        refs = [atom(pg, "Ветер"), atom(pg, "Снег")]
    assert db.prepare(pg) == pending == ["0032_crystal.sql"]
    main = base_id(pg)
    assert pg.execute("SELECT id, name, retired_at, merged_into FROM crystal").fetchall() == [
        (main, "Мастерская", None, None)]
    assert {crystal_of(pg, ref) for ref in refs} == {main}
    before = snapshot(pg)
    assert db.prepare(pg) == []
    assert snapshot(pg) == before
