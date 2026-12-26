"""Добавленный стиль — вещь этого компьютера (литература 8.7, lit-25; П8.27): он в бэкапе и после восстановления,
а в обмен, подборку и облачный кристалл не идёт. Тест идёт только в CI."""
import os
import shutil
from pathlib import Path

import pytest

from amemo import backup, db, sync_schema
from amemo.cite import styles

HERE = Path(__file__).parent / "fixtures" / "csl"


def test_p8_27_an_added_style_is_in_the_backup_and_never_leaves_with_a_crystal(pgdb, tmp_path):
    if not os.environ.get("AMEMO_PG_BIN") and shutil.which("pg_dump") is None:
        pytest.fail("нужен клиент PostgreSQL 18: AMEMO_PG_BIN или pg_dump в PATH", pytrace=False)
    source, target = pgdb(), pgdb()
    with db.connect(source) as conn:
        db.prepare(conn)
        styles.add(conn, (HERE / "nature.csl").read_bytes())
        conn.commit()
    made = backup.create(source, tmp_path / "copies")
    backup.restore(Path(made["manifest"]), target)
    with db.connect(target) as conn:
        assert "nature" in [c["id"] for c in styles.choices(conn)]
    assert sync_schema.TABLES["bib_style"][0] == sync_schema.LOCAL
