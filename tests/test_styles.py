"""Таблица «Стили» (литература 8.7, lit-25; П8.21, П8.22, П8.25). Тесты идут только в CI."""
from pathlib import Path

import pytest

from amemo import db
from amemo.cite import styles

HERE = Path(__file__).parent / "fixtures" / "csl"
SHIPPED = [s.id for s in styles.SHIPPED]


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def ids(conn) -> list[str]:
    return [c["id"] for c in styles.choices(conn)]


def test_p8_21_remove_undo_restore_keep_an_added_style_and_the_last_one_stays(kb):
    styles.add(kb, (HERE / "nature.csl").read_bytes())
    styles.remove(kb, "apa")
    assert "apa" not in ids(kb)
    styles.undo(kb, "apa")
    assert "apa" in ids(kb)
    for style_id in ("apa", "ieee", "nature"):
        styles.remove(kb, style_id)
    styles.restore(kb)
    assert ids(kb) == SHIPPED                      # «Вернуть исходные» does not bring back a person's style
    styles.undo(kb, "nature")
    assert ids(kb) == [*SHIPPED, "nature"]
    styles.use(kb, "nature")
    assert styles.last(kb) == "nature"             # a list made with a person's style is the last choice too
    with pytest.raises(styles.StyleRefused) as known:
        styles.add(kb, (HERE / "nature.csl").read_bytes())
    assert known.value.code == "style_known"
    changed = (HERE / "nature.csl").read_bytes().replace(b"<title>Nature</title>", b"<title>Nature, mine</title>")
    with pytest.raises(styles.StyleRefused) as replace:
        styles.add(kb, changed)
    assert replace.value.code == "style_replace"
    assert styles.add(kb, changed, replace=True)["name"] == "Nature, mine"
    for style_id in ids(kb)[:-1]:
        styles.remove(kb, style_id)
    with pytest.raises(styles.StyleRefused) as last:
        styles.remove(kb, ids(kb)[0])
    assert last.value.code == "style_last"


def test_p8_22_the_last_choice_removed_opens_on_elsevier_and_without_it_on_the_first(kb):
    styles.use(kb, "ieee")
    assert styles.last(kb) == "ieee"
    styles.remove(kb, "ieee")
    assert styles.last(kb) == "elsevier-with-titles"
    styles.remove(kb, "elsevier-with-titles")
    assert styles.last(kb) == ids(kb)[0] == "elsevier-harvard"
    with pytest.raises(styles.StyleUnknown):
        styles.render([], "ieee", conn=kb)


def test_p8_25_a_dependent_style_prints_by_its_parent_needs_it_and_works_after_it_is_removed(kb):
    acta = styles.add(kb, (HERE / "acta-materialia.csl").read_bytes())
    assert acta["name"] == "Acta Materialia"
    card = [{"id": "w", "bib": {"type": "article-journal", "title": "On X", "author": [{"family": "Smith",
                                                                                        "given": "A. B."}],
                                "container-title": "Eng. Struct.", "volume": "12", "issued": {"date-parts": [[2020]]}}}]
    by_child = styles.render(card, "acta-materialia", conn=kb)["lines"][0]["text"]
    assert by_child == styles.render(card, "elsevier-with-titles", conn=kb)["lines"][0]["text"]
    with pytest.raises(styles.StyleRefused) as needs:
        styles.add(kb, (HERE / "nature-biotechnology.csl").read_bytes())
    assert needs.value.code == "style_parent" and needs.value.details == {"parent": "nature", "name": "Nature"}
    styles.add(kb, (HERE / "nature.csl").read_bytes())
    styles.add(kb, (HERE / "nature-biotechnology.csl").read_bytes())
    styles.remove(kb, "nature")
    styles.remove(kb, "elsevier-with-titles")
    assert styles.render(card, "nature-biotechnology", conn=kb)["lines"][0]["text"]
    assert styles.render(card, "acta-materialia", conn=kb)["lines"][0]["text"] == by_child


def test_styles_0_a_style_with_a_date_postgres_cannot_give_back_leaves_the_table_readable(kb, monkeypatch):
    # the insert and its first reading are one transaction: a row the table cannot read is never committed
    import dataclasses

    from amemo.cite import style_file, styles
    from test_style_file import style
    real = style_file.read
    monkeypatch.setattr(style_file, "read", lambda data: dataclasses.replace(real(data), updated="infinity"))
    try:
        styles.add(kb, style(), timeout=10)
    except Exception:            # noqa: BLE001 — psycopg cannot read the date back
        pass
    assert all(c["id"] != "t" for c in styles.choices(kb))
