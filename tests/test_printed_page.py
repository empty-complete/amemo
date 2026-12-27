"""Печатная страница (литература 7.2, lit-19): П7.2. Подпись страницы PDF, иначе поле page карточки со сдвигом, иначе
ничего — запись показывает «стр. файла 3». Первые тесты без базы; последний — с базой, идёт только в CI."""
import pymupdf

from amemo import cards, check, objects
from amemo.check import Proposal

pytest_plugins = ["test_service_write"]
PERSON = "person:ann"
# Latin letters: the built-in font of insert_text has no Cyrillic, such a page reads back as dots
TEXT = "The wind load on the facade is found by the code of rules, page {n}."


def pdf(path, pages=3, labels=None):
    doc = pymupdf.open()
    for n in range(1, pages + 1):
        doc.new_page().insert_text((72, 72), TEXT.format(n=n))
    if labels:
        doc.set_page_labels(labels)
    doc.save(path)
    doc.close()
    return path


def test_p7_2_printed_page_from_pdf_labels_else_from_the_card_range_else_none(tmp_path):
    labelled = pdf(tmp_path / "a.pdf", labels=[{"startpage": 0, "prefix": "", "style": "D", "firstpagenum": 113}])
    labels = cards.pdf_labels(labelled)
    assert labels == ["113", "114", "115"]
    assert cards.printed(2, labels, None, None, 3) == "114"
    assert cards.pdf_labels(pdf(tmp_path / "b.pdf")) is None
    assert cards.pdf_labels(tmp_path / "missing.pdf") is None
    # без подписей: первое число поля page карточки, когда диапазон сходится с числом страниц файла
    assert cards.printed(2, None, {"page": "101-103"}, None, 3) == "102"
    assert cards.printed(2, None, {"page": "101-120"}, None, 3) is None
    # карточка диапазона part: сдвиг от начала диапазона в страницах файла
    assert cards.printed(5, None, {"page": "201–203"}, (4, 6), 40) == "202"
    assert cards.printed(2, None, {}, None, 3) is None
    assert cards.short({"author": [{"family": "Иванов", "given": "И."}], "issued": {"date-parts": [[2020]]}},
                       "ru", "12") == "Иванов, 2020, с. 12"
    assert cards.short({"author": [{"family": "Ivanov"}], "issued": {"date-parts": [[2020]]}}, "en",
                       None, 3) == "Ivanov, 2020, file page 3"


def test_p7_2_the_check_writes_the_printed_page_into_the_selector_label(kb, store, docs):
    file = pdf(docs / "labelled.pdf", labels=[{"startpage": 0, "prefix": "", "style": "D", "firstpagenum": 113}])
    v = objects.add_file(kb, store, file, agent=PERSON).version
    plain = objects.add_file(kb, store, pdf(docs / "plain.pdf"), agent=PERSON).version

    def note(version, page):
        return {"ref": f"@n{page}", "kind": "note", "label": {"ru": f"Заметка {page}"},
                "summary_plain": {"ru": f"Ветровая нагрузка, страница {page}."},
                "sources": [{"object": f"obj:{version.object_id}", "object_version": version.n,
                             "digest": version.digest, "selectors": [{"type": "page", "value": str(page)}],
                             "quote": TEXT.format(n=page)}]}

    result = check.submit(kb, store, docs, [Proposal("atom", note(v, 2)), Proposal("atom", note(plain, 3))],
                          agent=PERSON)
    assert result.state == "approved", result.report["issues"]
    got = {r["payload"]["label"]["ru"]: r["payload"]["sources"][0]["selectors"][0] for r in
           (dict(payload=kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s",
                                    (x["record_id"],)).fetchone()[0]) for x in result.records)}
    assert got["Заметка 2"] == {"type": "page", "value": "2", "label": "114"}
    assert "label" not in got["Заметка 3"]          # запись показывает «стр. файла 3»
