"""«Обновить» из Zotero против поддельного Zotero (литература, lit-34b; спецификация 9.2): П5.3 (Zotero), П9.1
(изменённый и удалённый элемент, другой Zotero-Server-ID, 412), П9.14–П9.16. Тесты идут только в CI."""
import copy
from types import SimpleNamespace

import pytest

import fake_zotero
from amemo import check, doc_jobs, document_list, visibility
from amemo.zotero import client, files, read
from amemo.zotero.client import ZoteroError
from test_service_write import PERSON

pytest_plugins = ["test_service_write"]

ARTICLE, BOOK, REPORT = "A2B3C4D5", "B2C3D4E5", "R2S3T4U5"


@pytest.fixture
def zotero(tmp_path):
    with fake_zotero.serve(tmp_path) as fake:
        yield fake


def first_read(kb, store, docs, zotero, **choice):
    read.set_settings(kb, {"enabled": True, "whole": True, **choice})
    return read.read(kb, store, docs, agent=PERSON, base=zotero.base)


def refresh(kb, store, docs, zotero):
    zotero.requests.clear()
    return read.read(kb, store, docs, agent=PERSON, base=zotero.base)


def card_of(kb, key) -> tuple:
    row = kb.execute("SELECT r.atom_id, r.n, r.payload FROM zotero_item z JOIN atom_current r ON r.atom_id = z.atom_id "
                     "WHERE z.item_key = %s LIMIT 1", (key,)).fetchone()
    return row


def item_rows(kb, key) -> list:
    return kb.execute("SELECT attachment_key, trashed_at IS NOT NULL, gone_at IS NOT NULL FROM zotero_item "
                      "WHERE item_key = %s ORDER BY attachment_key", (key,)).fetchall()


def items_of_article(kb) -> list:
    """Элементы статьи и её второго экземпляра: (состояние карточки, с которой элемент появился, ключ, карточка)."""
    return kb.execute("SELECT a.status, z.item_key, a.id FROM zotero_item z JOIN atom a ON a.id = z.atom_id WHERE "
                      "z.item_key IN ('A2B3C4D5', 'A3B3C4D5') AND z.attachment_key = ''").fetchall()


def remove(zotero, key):
    """Элемент удалён в Zotero насовсем — вместе со своими вложениями и выделениями."""
    for child in [k for k, i in zotero.items().items() if i["data"].get("parentItem") == key]:
        remove(zotero, child)
    zotero.remove(key)


def test_p9_1_a_changed_item_follows_zotero_and_asks_only_for_what_is_new(kb, store, docs, zotero):
    first_read(kb, store, docs, zotero)
    zotero.change(ARTICLE, title="Тепловые мосты: новые замеры", volume="15")
    got = refresh(kb, store, docs, zotero)
    assert (got["new"], got["changed"], got["gone"]) == (0, 1, 0)
    assert all(r.query.get("since") for r in zotero.seen("GET", "/api/users/0/items") if "format" not in r.query)
    _, n, payload = card_of(kb, ARTICLE)
    assert (n, payload["bib"]["title"], payload["bib"]["volume"]) == (2, "Тепловые мосты: новые замеры", "15")
    assert payload["bib_by"]["title"] == "zotero"


def test_p5_3_a_field_the_person_edited_stays_and_zotero_s_value_waits(kb, store, docs, zotero):
    first_read(kb, store, docs, zotero)
    atom, n, payload = card_of(kb, ARTICLE)
    mine = {**payload, "bib": {**payload["bib"], "volume": "14а"}}
    assert check.submit(kb, store, docs, [check.Proposal("atom", mine, record_id=atom, base_revision=n)],
                        agent=PERSON).state == "approved"
    zotero.change(ARTICLE, volume="15", pages="33-48")
    refresh(kb, store, docs, zotero)
    _, _, after = card_of(kb, ARTICLE)
    assert after["bib"]["volume"] == "14а" and after["bib_by"]["volume"] == PERSON
    assert after["bib"]["page"] == "33-48"                          # поле Zotero следует за Zotero
    offers = [f for (f,) in kb.execute("SELECT fields FROM card_proposal WHERE atom_id = %s AND state = 'open'",
                                       (atom,))]
    assert {"volume": {"value": "15", "origin": "zotero"}} in offers


@pytest.mark.parametrize("where", ["group", "own library"])
def test_a_change_of_the_second_item_of_one_card_is_only_offered(kb, store, docs, tmp_path, where):
    """A copy of a paper in a group, or twice in the own library, joins its card without a question. The fields then
    follow one item: another member's edit neither replaces nor empties a field of the person's own card."""
    lib, attached = fake_zotero._load("library.json"), fake_zotero._load("files.json")
    article = next(i for i in lib["items"] if i["key"] == ARTICLE)
    if where == "own library":
        lib["items"].append({**article, "key": "A3B3C4D5"})
    with fake_zotero.serve(tmp_path, (lib, attached)) as zotero:
        group = zotero.add_group(42, "Лаборатория", [article]) if where == "group" else zotero
        first_read(kb, store, docs, zotero, groups=["group:42"] if where == "group" else [])
        [(leads, atom)] = [r[1:] for r in items_of_article(kb) if r[0] != "superseded"]
        [(second, _)] = [r[1:] for r in items_of_article(kb) if r[0] == "superseded"]

        def card() -> dict:
            return kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (atom,)).fetchone()[0]["bib"]
        before = card()
        group.change(second, volume="99", pages="")
        assert refresh(kb, store, docs, zotero)["changed"] == 0
        assert card() == before and before["volume"] == "14" and before["page"] == "33-47"
        offers = [f for (f,) in kb.execute("SELECT fields FROM card_proposal WHERE atom_id = %s AND state = 'open'",
                                           (atom,))]
        assert {"volume": {"value": "99", "origin": "zotero"}} in offers
        zotero.change(leads, volume="15")
        assert refresh(kb, store, docs, zotero)["changed"] == 1 and card()["volume"] == "15"


def test_p9_14_a_removed_item_is_found_by_the_full_list_and_its_card_stays(kb, store, docs, zotero):
    first_read(kb, store, docs, zotero)
    atom = card_of(kb, BOOK)[0]
    remove(zotero, BOOK)
    zotero.change(REPORT, deleted=True)                             # в корзину
    got = refresh(kb, store, docs, zotero)
    assert (got["gone"], got["gone_known"]) == (1, True)
    assert not zotero.seen("GET", "/api/users/0/deleted")          # /deleted у местного Zotero нет
    assert item_rows(kb, BOOK) == [("", False, True), ("E2F3G4H5", False, True)]
    assert card_of(kb, BOOK)[0] == atom                             # карточка цела
    report = card_of(kb, REPORT)[0]
    assert read.trashed(kb, report) and all(not gone for _, _, gone in item_rows(kb, REPORT))


def test_p9_14_the_file_of_a_removed_item_reads_not_found_in_the_list_and_on_the_card(kb, store, docs, zotero):
    """After «Ушло: 1» the row said «Копия» and stood under «С копией», though amemo never had a copy of the file."""
    first_read(kb, store, docs, zotero)
    files.start(kb, agent=PERSON, base=zotero.base)
    doc_jobs.tick(kb, SimpleNamespace(store=store, forbidden=()), budget=60)
    atom = card_of(kb, REPORT)[0]

    def states(filter_="all") -> dict:
        with visibility.using([r[0] for r in kb.execute("SELECT id FROM crystal")]):
            return {r["card"]: r["state"] for r in document_list.rows(kb, store, filter_=filter_, limit=200)["items"]}
    assert states()[str(atom)] == "in_zotero"
    remove(zotero, REPORT)
    assert refresh(kb, store, docs, zotero)["gone"] == 1
    assert states()[str(atom)] == "not_found" and str(atom) in states("not_found")
    assert str(atom) not in states("copy")
    with visibility.using([r[0] for r in kb.execute("SELECT id FROM crystal")]):
        assert [f["state"] for f in document_list.card(kb, store, atom)["files"]] == ["not_found"]


def test_p9_14_an_item_that_left_the_picked_collection_is_not_gone(kb, store, docs, zotero):
    first_read(kb, store, docs, zotero, whole=False, picked=["C2D3E4F5"])
    zotero.change(ARTICLE, collections=[])
    got = refresh(kb, store, docs, zotero)
    assert got["gone"] == 0
    assert all(not gone for _, _, gone in item_rows(kb, ARTICLE))


@pytest.mark.parametrize("fault", ["short_list", "bump_after"])
def test_p9_15_an_incomplete_list_or_a_moving_library_marks_nothing_gone(kb, store, docs, zotero, fault):
    first_read(kb, store, docs, zotero)
    remove(zotero, BOOK)
    if fault == "short_list":
        zotero.short_list = True
    else:
        zotero._lists, zotero.bump_after = 0, 1     # первый список «Обновить» — прежней версии, дальше она растёт
    got = refresh(kb, store, docs, zotero)
    assert got["gone_known"] is False and got["gone"] == 0
    assert all(not gone for _, _, gone in item_rows(kb, BOOK))


def test_p9_1_another_server_id_and_412_read_the_picked_collections_whole(kb, store, docs, zotero, monkeypatch):
    first_read(kb, store, docs, zotero)
    zotero.new_server_id()
    got = refresh(kb, store, docs, zotero)
    assert got["new"] == 0 and got["known"] == 4
    assert not [r for r in zotero.seen("GET", "/api/users/0/items") if "since" in r.query]
    pages = client.pages

    def refuse_since(path, params=None, **kw):
        if params and "since" in params:
            raise ZoteroError("changed", status=412)
        return pages(path, params, **kw)
    monkeypatch.setattr(client, "pages", refuse_since)
    zotero.change(BOOK, title="Stone and Glass, revised")
    got = refresh(kb, store, docs, zotero)
    assert got["changed"] == 1 and card_of(kb, BOOK)[2]["bib"]["title"] == "Stone and Glass, revised"


def test_p9_16_a_key_that_comes_back_lives_again_and_the_same_file_under_a_new_key_is_found(kb, store, docs, zotero):
    first_read(kb, store, docs, zotero)
    saved = copy.deepcopy([i for i in zotero.library["items"] if i["key"] in (BOOK, "E2F3G4H5")])
    report_atom = card_of(kb, REPORT)[0]
    md5 = zotero.items()["K2L3M4N5"]["data"]["md5"]
    remove(zotero, BOOK)
    remove(zotero, REPORT)
    refresh(kb, store, docs, zotero)
    assert item_rows(kb, BOOK)[0][2] is True
    zotero.library["items"].extend(saved)                           # ключ появился снова
    zotero.library["libraryVersion"] += 1
    new_parent = {"key": "R9S9T9U9", "version": zotero.version, "data": {
        "itemType": "report", "title": "Отчёт об испытаниях условного стеклопакета", "tags": [], "collections": [],
        "relations": {}}}
    new_file = {"key": "K9L9M9N9", "version": zotero.version, "data": {
        "itemType": "attachment", "parentItem": "R9S9T9U9", "linkMode": "imported_file", "title": "Отчёт.pdf",
        "contentType": "application/pdf", "filename": "otchet-17-2024.pdf", "md5": md5, "tags": [],
        "relations": {}}}
    zotero.library["items"].extend([new_parent, new_file])
    got = refresh(kb, store, docs, zotero)
    assert got["new"] == 0
    assert all(not gone for _, _, gone in item_rows(kb, BOOK))
    assert card_of(kb, "R9S9T9U9")[0] == report_atom                # тот же файл по md5 — та же карточка


def test_p9_16_a_chapter_under_a_new_key_is_not_tied_to_another_chapter_of_the_same_isbn(kb, store, docs, zotero):
    chapter = {"key": "G2H3J4K5", "version": zotero.version + 1, "data": {
        "itemType": "bookSection", "title": "Глава о кронштейнах", "bookTitle": "Сборник условных статей",
        "ISBN": "978-0-00-000000-2", "tags": [], "collections": [], "relations": {}}}
    zotero.library["libraryVersion"] += 1
    zotero.library["items"].append(chapter)
    first_read(kb, store, docs, zotero)
    old = card_of(kb, "G2H3J4K5")[0]
    zotero.remove("G2H3J4K5")
    zotero.library["libraryVersion"] += 1
    zotero.library["items"].append({"key": "G6H7J8K9", "version": zotero.version, "data": {
        **chapter["data"], "title": "Глава об анкерах"}})
    got = refresh(kb, store, docs, zotero)
    assert got["new"] == 1 and got["gone"] == 1
    assert card_of(kb, "G6H7J8K9")[0] != old


def test_a_collection_ticked_after_a_reading_brings_its_older_items(kb, store, docs, zotero):
    """zotero-3: with the version of the first reading «Обновить» asked the new collection only for items changed
    later, so its older items never came."""
    first_read(kb, store, docs, zotero, whole=False, picked=["C2D3E4F5"])
    assert card_of(kb, BOOK) is None
    read.set_settings(kb, {"picked": ["C2D3E4F5", "C6D7E8F9"]})
    got = refresh(kb, store, docs, zotero)
    assert card_of(kb, BOOK) is not None and got["new"] == 1
    cards = kb.execute("SELECT count(DISTINCT atom_id) FROM zotero_item WHERE item_key = %s", (ARTICLE,)).fetchone()
    assert cards[0] == 1


def test_the_same_pdf_under_another_work_does_not_take_over_a_living_card(kb, store, docs, zotero):
    """zotero-6: a removed attachment's md5 led any new item with the same PDF to the old card, even when that card's
    item was alive and the new item was another work."""
    first_read(kb, store, docs, zotero)
    report_atom, _, report = card_of(kb, REPORT)
    md5 = zotero.items()["K2L3M4N5"]["data"]["md5"]
    zotero.remove("K2L3M4N5")                                       # the attachment goes; the report stays
    refresh(kb, store, docs, zotero)
    zotero.library["libraryVersion"] += 1
    zotero.library["items"].extend([
        {"key": "B9C9D9E9", "version": zotero.version, "data": {
            "itemType": "journalArticle", "title": "Совсем другая статья о стёклах", "tags": [], "collections": [],
            "relations": {}}},
        {"key": "F9G9H9J9", "version": zotero.version, "data": {
            "itemType": "attachment", "parentItem": "B9C9D9E9", "linkMode": "imported_file", "title": "PDF",
            "contentType": "application/pdf", "filename": "other.pdf", "md5": md5, "tags": [], "relations": {}}}])
    got = refresh(kb, store, docs, zotero)
    assert got["new"] == 1 and card_of(kb, "B9C9D9E9")[0] != report_atom
    assert card_of(kb, REPORT)[2]["bib"]["title"] == report["bib"]["title"]


def test_a_key_zotero_gives_later_is_one_more_name_and_the_label_stays(kb, store, docs, zotero):
    # lists-5: «Обновить» keeps the label amemo made; Zotero's citationKey resolves to the card as an extra name
    from amemo.cite import citekeys
    first_read(kb, store, docs, zotero)
    atom, _, payload = card_of(kb, ARTICLE)
    label = payload["bib"]["citation-key"]
    zotero.change(ARTICLE, citationKey="zotero_key_2020", volume="15")
    refresh(kb, store, docs, zotero)
    _, _, after = card_of(kb, ARTICLE)
    assert after["bib"]["citation-key"] == label and after["bib"]["volume"] == "15"
    assert citekeys.main(kb, atom) == label and citekeys.resolve(kb, "zotero_key_2020") == atom
