"""Таблица bib_style (литература 4.5, lit-23a; П4.16). Тесты идут только в CI."""
import psycopg
import pytest

from amemo import db
from amemo.cite import styles


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def test_p4_16_an_added_row_without_a_file_and_a_file_over_1_mb_are_refused_a_removed_style_stays(kb):
    for body in (None, "", "x" * (1048576 + 1)):
        with pytest.raises(psycopg.errors.CheckViolation):
            kb.execute("INSERT INTO bib_style (id, origin, body) VALUES ('mine', 'added', %s)", (body,))
    kb.execute("INSERT INTO bib_style (id, origin, removed_at) VALUES ('apa', 'shipped', now())")
    assert kb.execute("SELECT count(*) FROM bib_style WHERE id = 'apa'").fetchone()[0] == 1
    assert "apa" not in [c["id"] for c in styles.choices(kb)]
    styles.use(kb, "gost-2018")
    assert styles.last(kb) == "gost-2018"
