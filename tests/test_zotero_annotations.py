"""Выделения Zotero (литература, lit-36; спецификация 9.5) против поддельного Zotero: П9.18, П9.19. Только в CI."""
import uuid

from amemo import highlights
from amemo.zotero import read
from test_service_write import PERSON
from test_zotero_files import read_all

pytest_plugins = ["test_service_write", "test_zotero_files"]
ARTICLE, MARK = "A2B3C4D5", "H2J3K4L5"


def read_with_notes(kb, store, docs, zotero):
    read.set_settings(kb, {"enabled": True, "whole": True, "notes": True})
    return read_all(kb, store, docs, zotero)


def card(kb):
    return kb.execute("SELECT atom_id FROM zotero_item WHERE item_key = %s AND atom_id IS NOT NULL LIMIT 1",
                      (ARTICLE,)).fetchone()[0]


def test_p9_18_the_page_of_a_zotero_highlight_is_page_index_plus_one_and_its_label_printed(kb, store, docs, zotero):
    read_with_notes(kb, store, docs, zotero)
    row = kb.execute("SELECT page_index, page_label, kind FROM zotero_annotation WHERE annotation_key = %s",
                     (MARK,)).fetchone()
    assert row == (1, "34", "highlight")
    rows = highlights.for_document(kb, store, card(kb))["highlights"]
    mark = next(r for r in rows if r["id"] == f"z.user.{MARK}")
    assert (mark["page"], mark["page_label"], mark["comment"]) == (2, "34", "главная цифра")
    assert sum(1 for r in rows if r["page"] == 2) == 1


def test_a_highlight_of_an_unread_file_stands_on_the_card_and_in_record_reads_the_file(kb, store, docs, zotero):
    """9.3: a file is read when it is first quoted; before, the row had no «В запись» until «Прочитать файлы»."""
    read.set_settings(kb, {"enabled": True, "whole": True, "notes": True})
    read.read(kb, store, docs, agent=PERSON, base=zotero.base)
    atom_id = card(kb)
    mark = next(r for r in highlights.for_document(kb, store, atom_id)["highlights"] if r["id"] == f"z.user.{MARK}")
    assert mark["can"] and mark["record"] is None
    made = highlights.to_record(kb, store, docs, mark["id"], agent=PERSON)
    assert made["created"]
    object_id = kb.execute("SELECT object_id FROM zotero_item WHERE attachment_key = 'P2Q3R4S5'").fetchone()[0]
    assert object_id is not None
    assert kb.execute("SELECT s.object_id FROM source s JOIN atom_current c ON c.id = s.atom_revision_id "
                      "WHERE c.atom_id = %s", (uuid.UUID(made["record"][4:]),)).fetchone()[0] == object_id


def test_without_the_box_no_highlight_is_asked(kb, store, docs, zotero):
    read_all(kb, store, docs, zotero)
    assert not [r for r in zotero.requests if r.query.get("itemType") == ["annotation"]]
    assert kb.execute("SELECT count(*) FROM zotero_annotation").fetchone()[0] == 0


def test_p9_19_a_record_from_a_highlight_stays_when_the_highlight_is_removed(kb, store, docs, zotero):
    read_with_notes(kb, store, docs, zotero)
    made = highlights.to_record(kb, store, docs, f"z.user.{MARK}", agent=PERSON)
    atom = uuid.UUID(made["record"][4:])
    before = kb.execute("SELECT n, payload FROM atom_current WHERE atom_id = %s", (atom,)).fetchone()
    zotero.remove(MARK)
    read.read(kb, store, docs, agent=PERSON, base=zotero.base)
    assert kb.execute("SELECT gone_at IS NOT NULL FROM zotero_annotation WHERE annotation_key = %s",
                      (MARK,)).fetchone()[0]
    assert kb.execute("SELECT n, payload FROM atom_current WHERE atom_id = %s", (atom,)).fetchone() == before
