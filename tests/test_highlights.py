"""Выделения документа (литература, lit-36; спецификация 9.5): П9.8, П9.9, П9.18 (одна строка), П11.3.
Без базы — чтение PDF, разбор выделения Zotero и слияние; запись из выделения — с базой, только в CI."""
import uuid
from pathlib import Path

from amemo import highlights
from amemo.zotero import annotations
from fixtures.highlights.make import make
from test_service_write import PERSON

pytest_plugins = ["test_service_write"]
ROOT = Path(__file__).resolve().parents[1]
PAGES = ["Introduction to the facade study of the station.",
         "The brackets lose a third of the heat of the whole wall in winter.",
         "Measurements were taken in January at minus twenty degrees."]


def test_p9_8_highlights_saved_in_the_pdf_are_read_without_zotero(tmp_path):
    path = make(tmp_path / "study.pdf", PAGES, [
        (2, "lose a third of the heat", "the main figure", "highlight"),
        (3, "in January", None, "underline"),
        (1, "facade study", None, "ink")], labels=33)
    got = highlights.of_pdf(path)
    assert [(h["page"], h["text"], h["kind"]) for h in got] == [
        (2, "lose a third of the heat", "highlight"), (3, "in January", "underline")]   # a drawing is no quote
    assert got[0]["comment"] == "the main figure" and got[0]["page_label"] == "34"


def test_read5_pages6_a_pdf_with_many_marks_is_read_within_limits(tmp_path, monkeypatch):
    path = make(tmp_path / "many.pdf", PAGES, [
        (2, "lose a third of the heat", None, "highlight"),
        (3, "in January", None, "underline")])
    monkeypatch.setattr(highlights, "_CACHE", {})
    monkeypatch.setattr(highlights, "MAX_ANNOTS", 1)
    assert [h["text"] for h in highlights.of_pdf(path)] == ["lose a third of the heat"]
    monkeypatch.setattr(highlights, "_CACHE", {})
    monkeypatch.setattr(highlights, "MAX_ANNOTS", 2000)
    monkeypatch.setattr(highlights, "DEADLINE", -1.0)          # time is up before the first page
    assert highlights.of_pdf(path) == []
    monkeypatch.setattr(highlights, "DEADLINE", 4.0)
    assert highlights.of_pdf(path) == []                       # the same file is not read again: the answer is kept
    monkeypatch.setattr(highlights, "_CACHE", {})
    assert len(highlights.of_pdf(path)) == 2


def test_read5_pages3_the_same_words_with_two_comments_are_two_highlights(tmp_path, monkeypatch):
    monkeypatch.setattr(highlights, "_CACHE", {})
    path = make(tmp_path / "twice.pdf", PAGES, [
        (2, "lose a third of the heat", "wind note", "highlight"),
        (2, "lose a third of the heat", "snow note", "highlight")])
    got = highlights.of_pdf(path)
    assert len(got) == 2 and highlights._mark(got[0]) != highlights._mark(got[1])
    a, b = uuid.uuid4(), uuid.uuid4()
    found = [(a, highlights.norm("wind note")), (b, highlights.norm("snow note"))]
    assert highlights._pick(found, "lose a third of the heat", "snow note", alone=False) == b
    assert highlights._pick(found[:1], "lose a third of the heat", "snow note", alone=False) is None
    assert highlights._pick(found[:1], "lose a third of the heat", "snow note", alone=True) == a


def test_p9_8_missing_fields_of_a_zotero_highlight_do_not_stop_the_reading():
    bare = annotations.parse({"key": "H2J3K4L5", "version": 3, "data": {
        "itemType": "annotation", "parentItem": "P2Q3R4S5", "annotationText": "brackets lose a third"}})
    assert bare["text"] == "brackets lose a third" and bare["page_index"] is None and bare["comment"] is None
    odd = annotations.parse({"key": "H2J3K4L6", "data": {
        "itemType": "annotation", "parentItem": "P2Q3R4S5", "annotationPosition": "not json"}})
    assert odd["page_index"] is None
    assert annotations.parse({"key": "N2N3N4N5", "data": {"itemType": "note"}}) is None


def test_p9_18_a_zotero_highlight_and_the_same_one_in_the_pdf_are_one_row():
    position = annotations.parse({"key": "H2J3K4L5", "data": {
        "itemType": "annotation", "parentItem": "P2Q3R4S5", "annotationPosition": '{"pageIndex": 1, "rects": []}'}})
    assert position["page_index"] + 1 == 2                              # the page of the file counts from one
    zotero = [{"id": "z.user.H2J3K4L5", "page": 2, "page_label": "34", "text": "lose a third of the heat",
               "comment": "the main figure", "color": "#ffd400", "sort": "1"}]
    pdf = [{"id": "p.x", "page": 2, "page_label": "34", "text": "lose a third of the he-  at", "comment": "pdf note",
            "color": "#ffff00", "order": 0},
           {"id": "p.y", "page": 3, "page_label": "35", "text": "in January", "comment": None, "color": None,
            "order": 1}]
    rows = highlights.join(pdf, zotero)
    assert [r["id"] for r in rows] == ["z.user.H2J3K4L5", "p.y"]
    assert rows[0]["comment"] == "the main figure" and rows[0]["color"] == "#ffd400"


def test_p11_3_no_tool_of_a_program_reads_highlights():
    for path in [ROOT / "amemo" / "service" / "mcp.py", *(ROOT / "amemo" / "agents").rglob("*.py")]:
        text = path.read_text(encoding="utf-8")
        assert "highlights" not in text and "zotero_annotation" not in text, path


# --- с базой (CI)


def test_p9_9_a_highlight_becomes_a_record_once_and_then_shows_its_record(kb, store, docs, tmp_path):
    from amemo import objects
    path = make(docs / "study.pdf", PAGES, [(2, "lose a third of the heat", "the main figure", "highlight")])
    version = objects.add_file(kb, store, path, agent=PERSON).version
    [row] = highlights.for_document(kb, store, uuid.UUID(str(version.object_id)))["highlights"]
    assert row["can"] and row["record"] is None and row["page"] == 2
    made = highlights.to_record(kb, store, docs, row["id"], agent=PERSON)
    assert made["created"]
    source = kb.execute("SELECT s.quote, s.verdict, s.selectors FROM source s JOIN atom_current c ON "
                        "c.id = s.atom_revision_id WHERE c.atom_id = %s",
                        (uuid.UUID(made["record"][4:]),)).fetchone()
    assert source[0] == "lose a third of the heat" and source[1] == "ok"
    assert source[2] == [{"type": "page", "value": "2"}]
    [again] = highlights.for_document(kb, store, uuid.UUID(str(version.object_id)))["highlights"]
    assert again["record"] == made["record"] and not again["can"]         # used: no button
    assert highlights.to_record(kb, store, docs, row["id"], agent=PERSON) == {**made, "created": False}


def test_read5_pages5_a_retired_record_gives_the_button_back(kb, store, docs, tmp_path):
    from amemo import objects
    path = make(docs / "study2.pdf", PAGES, [(2, "lose a third of the heat", "the main figure", "highlight")])
    oid = uuid.UUID(str(objects.add_file(kb, store, path, agent=PERSON).version.object_id))
    [row] = highlights.for_document(kb, store, oid)["highlights"]
    made = highlights.to_record(kb, store, docs, row["id"], agent=PERSON)
    kb.execute("UPDATE atom SET status = 'deprecated' WHERE id = %s", (uuid.UUID(made["record"][4:]),))
    [again] = highlights.for_document(kb, store, oid)["highlights"]
    assert again["record"] is None and again["can"]
    second = highlights.to_record(kb, store, docs, row["id"], agent=PERSON)
    assert second["created"] and second["record"] != made["record"]


def test_read5_pages3_the_second_comment_becomes_its_own_record(kb, store, docs, tmp_path):
    from amemo import objects
    path = make(docs / "twice.pdf", PAGES, [(2, "lose a third of the heat", "wind note", "highlight"),
                                            (2, "lose a third of the heat", "snow note", "highlight")])
    oid = uuid.UUID(str(objects.add_file(kb, store, path, agent=PERSON).version.object_id))
    rows = highlights.for_document(kb, store, oid)["highlights"]
    snow = next(r for r in rows if r["comment"] == "snow note")
    made = highlights.to_record(kb, store, docs, snow["id"], agent=PERSON)
    body = kb.execute("SELECT payload->'body' FROM atom_current WHERE atom_id = %s",
                      (uuid.UUID(made["record"][4:]),)).fetchone()[0]
    assert "snow note" in str(body)
    after = {r["comment"]: r["record"] for r in highlights.for_document(kb, store, oid)["highlights"]}
    assert after == {"snow note": made["record"], "wind note": None}
