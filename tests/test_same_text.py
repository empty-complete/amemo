"""Тот же текст для цитирования (литература, lit-9; спецификация, раздел 6.6): П6.12, П6.13."""
import pytest

from amemo import api, db, moved, objects, page_text, records
from samples import make_pdf

TEXT = "<p>Средняя скорость ветра на высоте десяти метров составила 4,2 м/с.</p>"
QUOTE = "Средняя скорость ветра на высоте десяти метров составила 4,2 м/с."
OTHER = "<p>Приложение к отчёту: описание площадки и порядок наблюдений, без измерений.</p>"
CHANGED = "<p>Скорость ветра пересчитана по новым данным трёх станций: теперь это 3,9 м/с.</p>"


@pytest.fixture
def pg(pg):
    db.prepare(pg)                       # the kinds of the packs: a citing record is of the kind fact
    return pg


def _cited(pg, store, file, page=1, quote=QUOTE):
    v = objects.add_file(pg, store, file, agent="person:ann").version
    digest = pg.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                        (v.object_id, v.n)).fetchone()[0]
    payload = {"kind": "fact", "label": {"ru": "Ветер"}, "body": {"ru": "4,2 м/с."},
               "sources": [{"object": f"obj:{v.object_id}", "object_version": v.n, "digest": digest,
                            "quote": quote, "selectors": [{"type": "page", "value": str(page)}]}]}
    records.commit(pg, [records.Item("atom", payload)], agent="person:ann")
    pg.execute("UPDATE source SET verdict = 'ok', page = %s, anchor = %s, checked_at = now() WHERE object_id = %s",
               (page, quote, v.object_id))
    return v


def _items(pg):
    return pg.execute("SELECT count(*) FROM review_item WHERE reason = 'source_changed'").fetchone()[0]


def test_cover_pages_do_not_move_a_quote_from_an_unread_page(pg, store, tmp_path, monkeypatch):
    from amemo import review

    file = make_pdf(tmp_path / "away" / "report.pdf", [TEXT, OTHER, OTHER, OTHER, TEXT, OTHER])
    old = _cited(pg, store, file, page=5)
    make_pdf(file, [TEXT, OTHER, OTHER, OTHER, CHANGED, OTHER])
    with monkeypatch.context() as patch:
        patch.setattr(moved, "arrived", lambda *args, **kwargs: None)
        new = objects.add_file(pg, store, file, agent="person:ann", only=objects.COVER_PAGES).version
    assert (new.object_id, new.n) == (old.object_id, 2)
    assert review._version_text(pg, new.object_id, new.n) is None
    assert _items(pg) == 1
    moved.arrived(pg, store, new.digest)
    assert review._version_text(pg, new.object_id, new.n) is not None
    assert pg.execute("SELECT state FROM review_item WHERE reason = 'source_changed'").fetchall() == [("queued",)]
    assert not pg.execute("SELECT 1 FROM doc_quote_location").fetchall()


@pytest.mark.parametrize("quote", [QUOTE, "скорость вет", "4,2"])       # also one cut inside a word, and a short one
def test_p6_12_the_same_text_with_other_bytes_is_a_new_version_without_questions(pg, store, tmp_path, quote):
    file = make_pdf(tmp_path / "away" / "ветер.pdf", [TEXT])
    v = _cited(pg, store, file, quote=quote)
    revisions = pg.execute("SELECT count(*) FROM atom_revision").fetchone()[0]
    make_pdf(file, [TEXT + "<p></p>"])            # a reader saved its highlights: other bytes, the same text
    n = moved.new_version(pg, store, v.object_id, file, agent="person:ann")
    assert n == 2
    assert pg.execute("SELECT count(*) FROM object_text_equal").fetchone()[0] == 1
    assert _items(pg) == 0
    assert pg.execute("SELECT count(*) FROM atom_revision").fetchone()[0] == revisions
    # the records still cite version 1: its page opens from the file of version 2, and «Показать в папке» finds it
    assert api._copy(pg, store, v.object_id, 1) == file
    assert objects.edition_file(pg, store.docs, v.object_id, 1) == file


def test_a_fraction_inside_another_fraction_does_not_make_two_versions_equal(pg, store, tmp_path):
    quote = "Прогиб не более 1/20"
    file = make_pdf(tmp_path / "away" / "span.pdf", [TEXT + f"<p>{quote}</p>"])
    v = _cited(pg, store, file, quote=quote)
    make_pdf(file, [TEXT + f"<p>{quote}0</p>"])
    assert moved.new_version(pg, store, v.object_id, file, agent="person:ann") == 2
    assert _items(pg) == 1
    assert not pg.execute("SELECT 1 FROM object_text_equal").fetchall()


@pytest.mark.parametrize(("quote", "questions"), [(QUOTE, 0), ("4,2", 1)])
def test_after_forgetting_only_a_long_quote_can_stand_without_the_old_text(pg, store, tmp_path, quote, questions):
    file = make_pdf(tmp_path / "away" / "wind.pdf", [TEXT])
    v = _cited(pg, store, file, quote=quote)
    page_text.forget(pg, v.object_id)
    make_pdf(file, [TEXT + CHANGED])
    assert moved.new_version(pg, store, v.object_id, file, agent="person:ann") == 2
    assert _items(pg) == questions


def test_p6_13_a_changed_text_gives_source_changed(pg, store, tmp_path):
    file = make_pdf(tmp_path / "away" / "ветер.pdf", [TEXT])
    v = _cited(pg, store, file)
    make_pdf(file, [CHANGED])
    assert moved.new_version(pg, store, v.object_id, file, agent="person:ann") == 2
    assert pg.execute("SELECT count(*) FROM object_text_equal").fetchone()[0] == 0
    assert _items(pg) == 1


def test_check_files_counts_changed_and_not_found(pg, store, tmp_path):
    file = make_pdf(tmp_path / "away" / "ветер.pdf", [TEXT])
    _cited(pg, store, file)
    gone = make_pdf(tmp_path / "away" / "пропал.pdf", ["<p>Этот файл исчезнет.</p>"])
    objects.add_file(pg, store, gone, agent="person:ann")
    gone.unlink()
    make_pdf(file, [CHANGED])
    assert moved.check_all(pg, store, agent="person:ann") == {"not_found": 1, "changed": 1}


def test_a_document_with_a_card_added_again_with_an_unquoted_typo_fixed_raises_no_questions(pg, store, tmp_path):
    from amemo import cards_fill, review
    file = make_pdf(tmp_path / "away" / "ветер.pdf", [TEXT + "<p>Наблюдения вела станция МС-1 в январе.</p>"])
    v = _cited(pg, store, file)
    cards_fill.from_file(pg, store, v.object_id, v.n, agent="person:ann", file=file)
    make_pdf(file, [TEXT + "<p>Наблюдения вела станция МС-2 в январе.</p>"])
    again = objects.add_file(pg, store, file, agent="person:ann").version
    assert (again.object_id, again.n) == (v.object_id, 2)
    assert _items(pg) == 0
    revision = pg.execute("SELECT s.atom_revision_id FROM source s WHERE s.object_id = %s AND s.quote IS NOT NULL",
                          (v.object_id,)).fetchone()[0]
    assert review._stale_sources(pg, "atom", revision) == []        # a later edit of the record asks nothing either


def test_a_newer_version_with_an_added_paragraph_is_never_shown_by_the_older_file(pg, store, tmp_path):
    """documents-pages-1: kin() was symmetrical, so a quote from the new paragraph opened the copy of version 1."""
    from amemo import same_text
    file = make_pdf(tmp_path / "away" / "ветер.pdf", [TEXT])
    v = _cited(pg, store, file)
    make_pdf(file, [TEXT + "<p>Добавлен абзац о порывах до 12 м/с.</p>"])
    assert moved.new_version(pg, store, v.object_id, file, agent="person:ann") == 2
    assert pg.execute("SELECT count(*) FROM object_text_equal").fetchone()[0] == 1      # the old quotes stand in 2
    assert same_text.kin(pg, v.object_id, 1) == [2]
    assert same_text.kin(pg, v.object_id, 2) == []
