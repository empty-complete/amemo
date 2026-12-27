"""Текст страниц (литература, lit-11; спецификация, разделы 6.8 и 7.3): П6.19, П6.20, П7.3."""
import pytest

from amemo import db, objects, page_text, records, sources
from samples import make_pdf

TEXT = ("Скорость ветра на площадке измерялась в течение трёх зимних месяцев. Средняя скорость ветра на высоте "
        "десяти метров составила 4,2 м/с. Порывы до 18 м/с отмечены в январе. Данные сверены с метеостанцией.")
QUOTE = "Средняя скорость ветра на высоте десяти метров составила 4,2 м/с."


@pytest.fixture
def pg(pg):
    db.prepare(pg)                       # the kinds of the packs: a citing record is of the kind fact
    return pg


def _rows(pg, digest):
    return pg.execute("SELECT page, text, text_source FROM object_text WHERE digest = %s ORDER BY page",
                      (digest,)).fetchall()


def _add(pg, store, tmp_path, name="ветер.pdf", pages=(f"<p>{TEXT}</p>",)):
    file = make_pdf(tmp_path / "docs" / name, list(pages))
    got = objects.add_file(pg, store, file, agent="person:ann")
    digest = pg.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                        (got.version.object_id, got.version.n)).fetchone()[0]
    return got.version, digest


def _cite(pg, version, digest, agent):
    payload = {"kind": "fact", "label": {"ru": "Ветер"}, "body": {"ru": "Средняя скорость ветра 4,2 м/с."},
               "sources": [{"object": f"obj:{version.object_id}", "object_version": version.n, "digest": digest,
                            "quote": QUOTE}]}
    return records.commit(pg, [records.Item("atom", payload)], agent=agent).revisions[0]


def test_p7_3_around_is_shown_while_the_text_is_stored_and_gone_after_forget(pg, store, tmp_path):
    version, digest = _add(pg, store, tmp_path)
    got = page_text.around(pg, version.object_id, version.n, 1, QUOTE)
    assert got is not None and got["page"] == 1
    assert got["before"].strip().endswith("месяцев.") and got["after"].strip().startswith("Порывы")
    assert page_text.forget(pg, version.object_id) == 1
    assert page_text.around(pg, version.object_id, version.n, 1, QUOTE) is None


def test_p6_20_forgotten_text_stays_forgotten_until_a_new_quote_of_the_person(pg, store, tmp_path):
    version, digest = _add(pg, store, tmp_path)
    _cite(pg, version, digest, "person:ann")
    page_text.forget(pg, version.object_id)
    assert _rows(pg, digest) == []
    # opening again and the next check read the text into memory only
    assert objects.extraction(pg, store, version.object_id, version.n).pages[0].startswith("Скорость")
    objects.add_file(pg, store, tmp_path / "docs" / "ветер.pdf", agent="person:ann")
    assert _rows(pg, digest) == [] and page_text.forgotten(pg, digest)
    # a quote of an agent does not take the mark away
    rev = _cite(pg, version, digest, "model:helper")
    assert page_text.remember_quotes(pg, rev.revision_id, "model:helper") == 0 and page_text.forgotten(pg, digest)
    # a new quote of the person does
    rev = _cite(pg, version, digest, "person:ann")
    assert page_text.remember_quotes(pg, rev.revision_id, "person:ann") == 1
    assert not page_text.forgotten(pg, digest)
    objects.extraction(pg, store, version.object_id, version.n)
    assert len(_rows(pg, digest)) == 1


def test_forget_unused_keeps_cited_and_newest_versions(pg, store, tmp_path):
    old, old_digest = _add(pg, store, tmp_path, "журнал.pdf", (f"<p>Первая редакция журнала. {TEXT}</p>",))
    make_pdf(tmp_path / "docs" / "журнал.pdf", [f"<p>Вторая редакция журнала. {TEXT}</p>"])
    new = objects.add_file(pg, store, tmp_path / "docs" / "журнал.pdf", agent="person:ann").version
    cited, cited_digest = _add(pg, store, tmp_path)
    _cite(pg, cited, cited_digest, "person:ann")
    if new.object_id == old.object_id:            # a second version of the same file: the first is unused
        assert page_text.forget_unused(pg) == 1
        assert _rows(pg, old_digest) == []
    else:
        assert page_text.forget_unused(pg) == 0
    assert _rows(pg, cited_digest) != []
    assert page_text.size(pg) > 0


def test_p6_19_a_scan_gets_its_text_when_recognition_appears_and_no_text_page_changes(
        pg, store, tmp_path, monkeypatch):
    version, digest = _add(pg, store, tmp_path, "скан.pdf", (f"<p>{TEXT}</p>", "<p>Скан.</p>"))
    pg.execute("SELECT set_config('amemo.text_forget', 'on', false)")
    pg.execute("UPDATE object_text SET text = '', text_source = 'image' WHERE digest = %s AND page = 2", (digest,))
    pg.execute("SELECT set_config('amemo.text_forget', 'off', false)")
    before = _rows(pg, digest)[0]
    monkeypatch.setattr(sources, "ocr_languages", lambda *a, **k: "rus")
    monkeypatch.setattr(sources, "extract_text", lambda *a, **k: sources.Extracted(
        ["Другой текст первой страницы.", "Распознанный скан."], ocr=frozenset({1, 2})))
    got = objects.extraction(pg, store, version.object_id, version.n)
    rows = _rows(pg, digest)
    assert rows[0] == before
    assert rows[1][1:] == ("Распознанный скан.", "ocr")
    assert got.pages == [before[1], "Распознанный скан."]


def test_p7_3_a_document_from_zotero_shows_its_kept_around_until_forget(pg, store, tmp_path):
    from amemo.zotero import text as zotero_text
    version, digest = _add(pg, store, tmp_path, "zotero.pdf", ("<p>Только для окружения.</p>",))
    pg.execute("SELECT set_config('amemo.text_forget', 'on', false)")
    pg.execute("DELETE FROM object_text WHERE digest = %s", (digest,))
    pg.execute("SELECT set_config('amemo.text_forget', 'off', false)")
    assert zotero_text.around(pg, digest, QUOTE, 3, TEXT, origin="zotero")
    got = page_text.around(pg, version.object_id, version.n, 3, QUOTE)
    assert got is not None and got["page"] == 3 and got["after"].startswith(" Порывы")
    assert page_text.forget(pg, version.object_id) == 1
    assert page_text.around(pg, version.object_id, version.n, 3, QUOTE) is None
    assert pg.execute("SELECT count(*) FROM quote_around WHERE digest = %s", (digest,)).fetchone()[0] == 0
    # forgotten: the text around is not written again
    assert not zotero_text.around(pg, digest, QUOTE, 3, TEXT, origin="zotero")
