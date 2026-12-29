"""Документы и их карточки, служба (литература, lit-15): П5.1, П4.9, П5.19, П6.25. Тесты идут только в CI."""
import pymupdf
import pytest

import contract
from amemo import api, away, cards_fill, check, crystals, document_list, objects, page_text, places, rights, \
    visibility
from amemo.catalyst import destinations, scope
from amemo.check import Proposal
from test_service_write import MD, MODEL, PERSON, V1, batch, fact, post_submit

pytest_plugins = ["test_service_write"]


def pdf(path, *, title=None, text="Ветровая нагрузка на фасад определяется по своду правил."):
    path.parent.mkdir(parents=True, exist_ok=True)
    doc = pymupdf.open()
    doc.new_page().insert_text((72, 72), text)
    if title:
        doc.set_metadata({"title": title})
    doc.save(path)
    doc.close()
    return path


def cards_count(kb) -> int:
    return kb.execute("SELECT count(*) FROM atom a JOIN atom_current r ON r.atom_id = a.id "
                      "WHERE a.kind = 'document' AND r.payload ? 'bib' AND a.status <> 'deprecated'").fetchone()[0]


def live_places(kb, version) -> int:
    return kb.execute("SELECT count(*) FROM object_place WHERE object_id = %s AND gone_at IS NULL",
                      (version.object_id,)).fetchone()[0]


def rows(kb, store, **kw) -> dict:
    with visibility.using([r[0] for r in kb.execute("SELECT id FROM crystal")]):
        return document_list.rows(kb, store, **kw)


def test_citation_count_looks_up_the_current_revision_of_each_citing_record():
    assert visibility.current_sql("cr.atom_id") in document_list.RECORDS
    assert "atom_current" not in document_list.RECORDS


def test_p5_1_every_added_file_has_a_card_also_when_only_its_name_is_known(start, tmp_path, monkeypatch):
    monkeypatch.setattr(places, "TEMP_ROOTS", ())            # папка тестов сама лежит во временной
    client = start(person=True)
    titled = pdf(tmp_path / "elsewhere" / "wind.pdf", title="Ветер в городе")
    bare = pdf(tmp_path / "elsewhere" / "scan_0042.pdf", text="")
    got = client.post(f"{V1}/documents/add", json={"paths": [str(titled), str(bare)]})
    assert got.status_code == 200, got.text
    assert all(a["card"] for a in got.json()["added"])
    by_doi = client.post(f"{V1}/documents/add", json={"identifier": "https://doi.org/10.1234/Wind.5"})
    assert by_doi.status_code == 200, by_doi.text
    assert len(by_doi.json()["cards"]) == 1
    listed = client.get(f"{V1}/documents").json()
    labels = {r["label"]: r for r in listed["items"]}
    assert {"Ветер в городе", "scan_0042", "10.1234/wind.5"} <= set(labels)
    assert all(r["card"] and r["status"] == "draft" for r in labels.values())
    assert labels["10.1234/wind.5"]["state"] == "no_file" and labels["Ветер в городе"]["state"] == "in_place"
    card = client.get(f"{V1}/documents/{labels['Ветер в городе']['card']}").json()
    assert card["bib"]["title"] == "Ветер в городе" and card["bib_by"]["title"] == "file"     # самое слабое
    assert card["files"][0]["name"] == "wind.pdf"


@pytest.mark.parametrize("state", ["busy", "offline"])
def test_preview_preserves_the_catalogue_failure(start, monkeypatch, state):
    from amemo.cite import lookup

    monkeypatch.setattr(lookup, "look", lambda *args, **kw: {"state": state})
    client = start(person=True)
    response = client.post(f"{V1}/documents/add", json={"identifier": "10.1234/Example", "preview": True})
    assert response.status_code == 503 and response.json()["code"] == "lookup_" + state


def test_preview_sends_only_the_identifier_and_writes_only_after_add(start, monkeypatch):
    from amemo.cite import lookup

    calls = []

    def answer(bib, **options):
        calls.append(bib)
        return {"state": "found", "candidates": [{"line": "An example", "csl": {"title": "An example"}}]}

    monkeypatch.setattr(lookup, "look", answer)
    client = start(person=True)

    def send(**params):
        body = {"identifier": "10.1234/Example", **params}
        contract.check_request(body, "/documents/add", "post")
        return contract.check(client.post(f"{V1}/documents/add", json=body), "/documents/add", "post")

    preview = send(preview=True)["preview"]
    assert preview["line"] == "An example" and not client.get(f"{V1}/documents").json()["items"]
    [card] = send(details=preview["bib"])["cards"]
    assert send(preview=True)["preview"]["known"] == card
    assert calls == [{"DOI": "10.1234/example"}]


def test_one_address_one_card(kb, store):
    """An address has no key of a card: the card of this crystal with the same address is given, not a second one."""
    address = "https://example.org/wind/loads"
    first = cards_fill.from_identifier(kb, store, address, agent=PERSON)
    assert cards_fill.from_identifier(kb, store, f" {address} ", agent=PERSON) == first
    assert cards_fill.from_identifier(kb, store, address + "/2", agent=PERSON) != first and cards_count(kb) == 2


def test_p4_9_the_service_makes_no_card_for_old_files_and_create_makes_them_all(kb, store, docs, tmp_path):
    for i in range(3):
        objects.add_file(kb, store, pdf(tmp_path / f"old{i}.pdf", text=f"Старый файл номер {i}."), agent=PERSON)
    page = rows(kb, store)
    assert cards_count(kb) == 0 and page["no_card"] == 3
    assert sorted(r["label"] for r in page["items"] if r["card"] is None) == ["old0.pdf", "old1.pdf", "old2.pdf"]
    assert cards_fill.create_all(kb, store, agent=PERSON, limit=2) == {"created": 2, "left": 1}
    assert cards_fill.create_all(kb, store, agent=PERSON) == {"created": 1, "left": 0}
    page = rows(kb, store)
    assert cards_count(kb) == 3 and page["no_card"] == 0
    assert sorted(r["label"] for r in page["items"]) == ["old0", "old1", "old2"]


def test_a_file_an_agent_quotes_has_a_card_at_once_and_an_old_one_still_waits(start, kb, store, docs):
    """«Без карточки» grew with every quoted file of the documents folder; also when the check rejects the batch."""
    old = "старый.md"
    (docs / old).write_text("# Старый\n\nАнкер ставят в бетон.\n", encoding="utf-8")
    objects.ingest(kb, store, docs, old, agent=PERSON)
    agent = start()
    false = {"path": MD, "selectors": [{"type": "heading", "value": "Кронштейн"}], "quote": "Этой фразы нет нигде"}
    assert post_submit(agent, batch(fact(sources=[false]))).status_code == 422
    assert cards_count(kb) == 1 and rows(kb, store)["no_card"] == 1             # the file is in amemo already
    assert post_submit(agent, batch(fact())).status_code == 200
    first = {"path": old, "selectors": [{"type": "heading", "value": "Старый"}], "quote": "Анкер ставят в бетон."}
    assert post_submit(agent, batch(fact("@b", label="Анкер ставят в бетон", sources=[first]))).status_code == 200
    assert cards_count(kb) == 1 and rows(kb, store)["no_card"] == 1             # an old file waits for «Создать» (П4.9)


def test_an_agent_that_may_not_write_to_the_main_crystal_leaves_no_card_there(kb, store, docs):
    """The record went into the inbox of agents, and the card of its file into the crystal closed for them."""
    destinations.ensure(kb, PERSON)
    rights.choose(kb, PERSON, "catalyst", seen=rights.version(kb, PERSON), crystal=crystals.main_id(kb), mode="read")
    asked = batch(fact())["proposals"]
    with scope.operation(kb, PERSON, service=True):
        inbox = destinations.for_submit(kb, asked, None, external=True, owner=PERSON)
        api.submit(kb, store, docs, agent=MODEL, proposals=asked, crystal=str(inbox))
    assert kb.execute("SELECT crystal FROM atom WHERE kind = 'fact'").fetchall() == [(inbox,)]
    assert cards_count(kb) == 0 and rows(kb, store)["no_card"] == 1             # «Создать» of the person makes it


def test_the_filter_not_found_gives_the_files_the_list_marks_so(kb, store, docs, tmp_path, monkeypatch):
    """A folder moved since the last check: the rows read «Не найден» and «Не найдены» was empty."""
    for i in range(5):
        file = pdf(tmp_path / ("moved" if i % 2 else "here") / f"f{i}.pdf", text=f"Файл номер {i}.")
        v = objects.add_file(kb, store, file, agent=PERSON).version
        cards_fill.from_file(kb, store, v.object_id, v.n, agent=PERSON, file=file)
    assert rows(kb, store, filter_="not_found")["items"] == []
    (tmp_path / "moved").rename(tmp_path / "away")
    lost = {r["id"] for r in rows(kb, store)["items"] if r["state"] == "not_found"}
    page = rows(kb, store, filter_="not_found")
    assert len(lost) == 2 and {r["id"] for r in page["items"]} == lost and page["cursor"] is None
    # a page at a time, with small steps over the base
    monkeypatch.setattr(document_list, "SCAN", 1)
    one = rows(kb, store, filter_="not_found", limit=1)
    two = rows(kb, store, filter_="not_found", limit=1, cursor=one["cursor"])
    assert [len(one["items"]), len(two["items"])] == [1, 1] and two["cursor"] is None
    assert {one["items"][0]["id"], two["items"][0]["id"]} == lost
    # a slow disk: a step ends in time, with what it found and the place to go on from
    monkeypatch.setattr(document_list, "SCAN_SECONDS", -1)
    seen, cursor, steps = [], None, 0
    while steps == 0 or cursor:
        step = rows(kb, store, filter_="not_found", cursor=cursor)
        seen, cursor, steps = seen + [r["id"] for r in step["items"]], step["cursor"], steps + 1
    assert set(seen) == lost and len(seen) == 2 and steps == 6


def test_p5_19_a_file_held_by_an_old_edition_gets_no_second_record(kb, store, docs, tmp_path):
    file = pdf(tmp_path / "sp20.pdf", text="СП 20.13330.2016 Нагрузки и воздействия.")
    v = objects.add_file(kb, store, file, agent=PERSON).version
    edition = {"ref": "@e", "kind": "edition", "label": {"ru": "СП 20.13330.2016 с изм. 1–6"},
               "sources": [{"object": f"obj:{v.object_id}", "object_version": v.n, "digest": v.digest}]}
    result = check.submit(kb, store, docs, [Proposal("atom", edition)], agent=PERSON)
    assert result.state == "approved", result.report["issues"]
    before = kb.execute("SELECT count(*) FROM atom").fetchone()[0]
    again = objects.add_file(kb, store, file, agent=PERSON).version
    held = cards_fill.from_file(kb, store, again.object_id, again.n, agent=PERSON, file=file)
    assert str(held) == str(result.records[0]["record_id"])
    assert kb.execute("SELECT count(*) FROM atom").fetchone()[0] == before and cards_count(kb) == 0


def test_an_edition_without_edition_of_is_a_row_of_its_own_and_can_be_removed(kb, store, docs, tmp_path):
    """cards-page-6: the file of such an edition was held, so neither it nor the edition gave a row (5.9)."""
    file = pdf(tmp_path / "sp20.pdf", text="СП 20.13330.2016 Нагрузки и воздействия.")
    v = objects.add_file(kb, store, file, agent=PERSON).version
    edition = {"ref": "@e", "kind": "edition", "label": {"ru": "СП 20.13330.2016 с изм. 1–6"},
               "sources": [{"object": f"obj:{v.object_id}", "object_version": v.n, "digest": v.digest}]}
    result = check.submit(kb, store, docs, [Proposal("atom", edition)], agent=PERSON)
    assert result.state == "approved", result.report["issues"]
    edition_id = str(result.records[0]["record_id"])
    [row] = rows(kb, store, q="СП 20")["items"]
    assert (row["id"], row["status"], row["object"]) == (edition_id, None, str(v.object_id))
    with visibility.using([r[0] for r in kb.execute("SELECT id FROM crystal")]):
        assert document_list.remove(kb, [edition_id], agent=PERSON)["removed"] == 1
    assert rows(kb, store, q="СП 20")["items"] == []


def test_a_file_edited_in_place_and_added_again_is_the_next_version_of_its_document(kb, store, docs, tmp_path):
    file = pdf(tmp_path / "a.pdf", text="Первая редакция документа.")
    first = objects.add_file(kb, store, file, agent=PERSON).version
    card = cards_fill.from_file(kb, store, first.object_id, first.n, agent=PERSON, file=file)
    pdf(file, text="Вторая редакция документа, исправленная.")
    again = objects.add_file(kb, store, file, agent=PERSON).version
    assert (again.object_id, again.n) == (first.object_id, 2)
    assert str(cards_fill.from_file(kb, store, again.object_id, again.n, agent=PERSON, file=file)) == str(card)
    assert cards_count(kb) == 1


def test_a_reading_that_fails_once_while_adding_stores_no_text(kb, store, tmp_path, monkeypatch):
    from amemo import sources

    def broken(*args, **kw):
        raise sources.OcrError("tesseract failed")

    monkeypatch.setattr(sources, "extract_text", broken)
    added = objects.add_file(kb, store, pdf(tmp_path / "скан.pdf"), agent=PERSON)
    assert not added.changing and added.pages is None
    assert kb.execute("SELECT count(*) FROM object_text WHERE digest = %s",
                      (added.version.digest,)).fetchone()[0] == 0


def test_removing_one_of_two_cards_of_a_file_leaves_the_place_and_text_to_the_other(kb, store, docs, tmp_path):
    file = pdf(tmp_path / "sp20.pdf")
    v = objects.add_file(kb, store, file, agent=PERSON).version
    first = cards_fill.from_file(kb, store, v.object_id, v.n, agent=PERSON, file=file)
    second = {"ref": "@c", "kind": "document", "label": {"ru": "СП 20.13330.2016, часть 2"},
              "bib": {"type": "standard", "title": "Нагрузки и воздействия"},
              "sources": [{"object": f"obj:{v.object_id}", "object_version": v.n, "digest": v.digest}]}
    result = check.submit(kb, store, docs, [Proposal("atom", second)], agent=PERSON)
    assert result.state == "approved", result.report["issues"]
    document_list.remove(kb, [str(first)], agent=PERSON)
    assert live_places(kb, v) == 1
    assert kb.execute("SELECT count(*) FROM object_text WHERE digest = %s", (v.digest,)).fetchone()[0] > 0
    # the file went with the last of its cards; the card that comes back first brings it
    document_list.remove(kb, [str(result.records[0]["record_id"])], agent=PERSON)
    assert live_places(kb, v) == 0 and page_text.forgotten(kb, v.digest)
    document_list.restore(kb, [str(first)], agent=PERSON)
    assert live_places(kb, v) == 1 and not page_text.forgotten(kb, v.digest)


def test_p6_25_remove_refuses_a_cited_document_and_otherwise_keeps_file_copy_and_held_bytes(kb, store, docs,
                                                                                            tmp_path):
    text = "Ветровая нагрузка на фасад определяется по своду правил."
    cited = pdf(tmp_path / "cited.pdf", text=text)
    a = objects.add_file(kb, store, cited, agent=PERSON).version
    card_a = cards_fill.from_file(kb, store, a.object_id, a.n, agent=PERSON, file=cited)
    note = {"ref": "@n", "kind": "document", "label": {"ru": "Заметка о фасаде"},
            "sources": [{"object": f"obj:{a.object_id}", "object_version": a.n, "digest": a.digest, "quote": text,
                         "selectors": [{"type": "page", "value": "1"}]}]}
    assert check.submit(kb, store, docs, [Proposal("atom", note)], agent=PERSON).state == "approved"
    assert document_list.card(kb, store, card_a)["records"] == 1
    assert next(r for r in rows(kb, store)["items"] if r["card"] == str(card_a))["records"] == 1
    with pytest.raises(document_list.Cited) as refused:
        document_list.remove(kb, [str(card_a)], agent=PERSON)
    assert refused.value.records == 1
    assert kb.execute("SELECT status FROM atom WHERE id = %s", (card_a,)).fetchone()[0] == "auto_verified"
    # не цитируют: карточка выходит из оборота, место ушло, текст забыт, файл на диске цел
    free = pdf(tmp_path / "free.pdf", text="Каталог анкеров для навесных фасадов.")
    b = objects.add_file(kb, store, free, agent=PERSON).version
    card_b = cards_fill.from_file(kb, store, b.object_id, b.n, agent=PERSON, file=free)
    # единственная копия: файл старой базы, байты только в хранилище
    old = pdf(tmp_path / "old.pdf", text="Отчёт об испытаниях кронштейнов.")
    c = objects.store_file(kb, store, old, "old.pdf", agent=PERSON)
    old.unlink()
    card_c = cards_fill.from_file(kb, store, c.object_id, c.n, agent=PERSON)
    assert next(r for r in rows(kb, store)["items"] if r["card"] == str(card_c))["state"] == "copy"
    # придержанные байты того же файла
    kb.execute("INSERT INTO object_held (digest, name, size, source, held_at) VALUES (%s, 'free.pdf', 1, 'drop', "
               "now())", (b.digest,))
    assert document_list.remove(kb, [str(card_b), str(card_c)], agent=PERSON) == {
        "removed": 2, "kept": {"files": 1, "copies": 1, "waiting": 1}}
    page = rows(kb, store)
    listed = {r["card"] for r in page["items"]}
    assert str(card_b) not in listed and str(card_c) not in listed and str(card_a) in listed
    # the file of a removed card does not come back as a row without a card, and «Создать» has nothing to make
    assert not {str(b.object_id), str(c.object_id)} & {r["object"] for r in page["items"]}
    assert page["no_card"] == 0
    assert kb.execute("SELECT count(*) FROM object_place WHERE object_id = %s AND gone_at IS NULL",
                      (b.object_id,)).fetchone()[0] == 0
    assert kb.execute("SELECT count(*) FROM object_text WHERE digest = %s", (b.digest,)).fetchone()[0] == 0
    assert free.read_bytes().startswith(b"%PDF")
    assert store.head(c.object_id) == 1 and objects.locate(kb, store, c.object_id, 1).is_file()
    assert kb.execute("SELECT count(*) FROM object_held WHERE digest = %s", (b.digest,)).fetchone()[0] == 1


def test_removed_ones_have_a_filter_of_their_own_and_come_back_as_they_were(start, kb, store, tmp_path):
    """«Убрать из списка» had no way back: the card, its place and its text could not be returned."""
    path = pdf(tmp_path / "back.pdf", text="Каталог анкеров для навесных фасадов.")
    v = objects.add_file(kb, store, path, agent=PERSON).version
    card = cards_fill.from_file(kb, store, v.object_id, v.n, agent=PERSON, file=path)
    w = objects.add_file(kb, store, pdf(tmp_path / "bare.pdf", text="Отчёт без карточки."), agent=PERSON).version
    with visibility.using([r[0] for r in kb.execute("SELECT id FROM crystal")]):
        cards_fill.mark_checked(kb, store, [str(card)], agent=PERSON)
    page_text.forget(kb, w.object_id)                       # «Забыть текст» of the person, before «Убрать»
    client, ids = start(person=True), [str(card), str(w.object_id)]

    def listed(filter_: str = "all") -> list[dict]:
        return contract.check(client.get(f"{V1}/documents", params={"filter": filter_}), "/documents")["items"]

    before = listed()
    assert [r["id"] for r in listed("no_card")] == [ids[1]]
    assert {r["id"]: r["status"] for r in before} == {ids[0]: "checked", ids[1]: None}
    removed = client.post(f"{V1}/documents/remove", json={"ids": ids})
    assert contract.check(removed, "/documents/remove", "post")["removed"] == 2
    assert listed() == [] and {r["id"]: r["state"] for r in listed("removed")} == dict.fromkeys(ids)
    with visibility.using([r[0] for r in kb.execute("SELECT id FROM crystal")]):
        assert document_list.counts(kb) == {"drafts": 0, "proposals": 0, "copy": 0, "removed": 2, "all": 0}
    back = client.post(f"{V1}/documents/restore", json={"ids": ids})
    assert contract.check(back, "/documents/restore", "post") == {"restored": 2}
    assert listed() == before and listed("removed") == []
    assert not page_text.forgotten(kb, v.digest) and page_text.forgotten(kb, w.digest)
    assert client.post(f"{V1}/documents/restore", json={"ids": ids}).status_code == 404


def test_a_card_put_away_as_a_record_goes_with_its_file(kb, store, docs, tmp_path):
    """POST /records/away: «Убрать» of «Документы» by another door, or the file would stay there without a card. A file
    that records cite stays in use, and only the card goes."""
    text = "Ветровая нагрузка на фасад определяется по своду правил."
    files = [pdf(tmp_path / "free.pdf", text="Каталог анкеров для навесных фасадов."),
             pdf(tmp_path / "cited.pdf", text=text)]
    free, cited = (objects.add_file(kb, store, f, agent=PERSON).version for f in files)
    cards_ = [cards_fill.from_file(kb, store, v.object_id, v.n, agent=PERSON, file=f)
              for v, f in zip((free, cited), files)]
    note = {"ref": "@n", "kind": "document", "label": {"ru": "Заметка о фасаде"},
            "sources": [{"object": f"obj:{cited.object_id}", "object_version": cited.n, "digest": cited.digest,
                         "quote": text, "selectors": [{"type": "page", "value": "1"}]}]}
    assert check.submit(kb, store, docs, [Proposal("atom", note)], agent=PERSON).state == "approved"

    def seen():
        return [kb.execute("SELECT status FROM atom WHERE id = %s", (c,)).fetchone()[0] for c in cards_]

    refs, before = [f"atm:{c}" for c in cards_], seen()
    assert away.put_away(kb, refs, agent=PERSON) == {"done": refs, "skipped": []}
    assert seen() == ["deprecated"] * 2 and (live_places(kb, free), live_places(kb, cited)) == (0, 1)
    assert str(free.object_id) not in {x["object"] for x in rows(kb, store)["items"]}
    assert away.bring_back(kb, refs, agent=PERSON) == {"done": refs, "skipped": []}
    assert seen() == before and (live_places(kb, free), live_places(kb, cited)) == (1, 1)
    assert set(map(str, cards_)) <= {x["card"] for x in rows(kb, store)["items"]}


def test_a_file_with_no_live_place_has_its_text_back_and_no_older_place(kb, store, tmp_path):
    """The moment of «Убрать» was taken from the places of the file alone: with none that went then, its text stayed
    forgotten and an older place came alive."""
    old, gone, told = (objects.add_file(kb, store, pdf(tmp_path / f"{name}.pdf", text=f"Отчёт {name} без карточки."),
                                        agent=PERSON).version for name in ("old", "gone", "told"))
    kb.execute("DELETE FROM object_place WHERE object_id = ANY(%s)", ([old.object_id, told.object_id],))
    kb.execute("UPDATE object_place SET gone_at = now() - interval '1 day' WHERE object_id = %s", (gone.object_id,))
    page_text.forget(kb, told.object_id)                    # «Забыть текст» of the person, before «Убрать»
    ids = [str(v.object_id) for v in (old, gone, told)]
    document_list.remove(kb, ids, agent=PERSON)
    assert all(page_text.forgotten(kb, v.digest) for v in (old, gone, told))
    assert document_list.restore(kb, ids, agent=PERSON) == {"restored": 3}
    assert [page_text.forgotten(kb, v.digest) for v in (old, gone, told)] == [False, False, True]
    assert live_places(kb, gone) == 0
    assert kb.execute("SELECT value FROM meta WHERE key = %s", (document_list.REMOVED_AT,)).fetchone()[0] == {}


def test_a_removed_file_added_again_has_its_own_card_and_a_second_one_is_a_pair(kb, store, tmp_path):
    """«Добавить» made a second card of a removed file, and «Вернуть» then left two cards of it without a word."""
    path = pdf(tmp_path / "again.pdf", text="Каталог анкеров для навесных фасадов.")
    v = objects.add_file(kb, store, path, agent=PERSON).version
    card = cards_fill.from_file(kb, store, v.object_id, v.n, agent=PERSON, file=path)
    with visibility.using([r[0] for r in kb.execute("SELECT id FROM crystal")]):
        cards_fill.mark_checked(kb, store, [str(card)], agent=PERSON)
    document_list.remove(kb, [str(card)], agent=PERSON)
    objects.add_file(kb, store, path, agent=PERSON)
    assert cards_fill.from_file(kb, store, v.object_id, v.n, agent=PERSON, file=path) == card
    assert kb.execute("SELECT status FROM atom WHERE id = %s", (card,)).fetchone()[0] == "verified"
    assert cards_count(kb) == 1 and live_places(kb, v) == 1 and not page_text.forgotten(kb, v.digest)
    # a base where the second card was made before: both stay, and «повторы» counts them
    document_list.remove(kb, [str(card)], agent=PERSON)
    [second] = cards_fill._write(kb, store, [(v.object_id, v.n, "again.pdf", v.digest, path)], agent=PERSON)
    document_list.restore(kb, [str(card)], agent=PERSON)
    assert cards_count(kb) == 2
    assert kb.execute("SELECT record_id, details->>'pair' FROM review_item WHERE reason = 'duplicate' "
                      "AND state = 'queued'").fetchall() == [(second, f"atm:{card}")]


def test_removed_document_is_marked_forgotten_and_a_later_read_does_not_store_its_text_again(kb, store, tmp_path):
    # text-lookup-3: «Убрать» deleted the text without the mark, so the next read of the kept copy stored it again
    path = pdf(tmp_path / "gone.pdf", text="Расчёт стеклопакета на снеговую нагрузку.")
    v = objects.add_file(kb, store, path, agent=PERSON).version
    card = cards_fill.from_file(kb, store, v.object_id, v.n, agent=PERSON, file=path)
    objects.extraction(kb, store, v.object_id, v.n)
    assert document_list.remove(kb, [str(card)], agent=PERSON)["removed"] == 1
    assert page_text.forgotten(kb, v.digest)
    objects.extraction(kb, store, v.object_id, v.n)
    assert kb.execute("SELECT count(*) FROM object_text WHERE digest = %s", (v.digest,)).fetchone()[0] == 0


def test_check_files_and_find_leave_a_removed_document_alone(kb, store, docs, tmp_path):
    from amemo import moved
    kept = pdf(tmp_path / "away" / "kept.pdf", text="Каталог кронштейнов для навесных фасадов.")
    v = objects.add_file(kb, store, kept, agent=PERSON).version
    card = cards_fill.from_file(kb, store, v.object_id, v.n, agent=PERSON, file=kept)
    lost = pdf(tmp_path / "away" / "lost.pdf", text="Отчёт об испытаниях анкеров в бетоне.")
    w = objects.add_file(kb, store, lost, agent=PERSON).version
    other = cards_fill.from_file(kb, store, w.object_id, w.n, agent=PERSON, file=lost)
    document_list.remove(kb, [str(card), str(other)], agent=PERSON)
    lost.unlink()
    assert moved.check_all(kb, store, agent=PERSON) == {"not_found": 0, "changed": 0}
    assert moved.find_folder(kb, store, tmp_path / "away", agent=PERSON) == (0, 0)
    assert kb.execute("SELECT count(*) FROM object_place WHERE object_id = %s AND gone_at IS NULL",
                      (v.object_id,)).fetchone()[0] == 0


def test_a_capital_cyrillic_letter_hides_no_document_in_a_base_without_a_locale(kb):
    """The app makes its own base without a locale, where lower() leaves Cyrillic as it is: «сп 20» missed «СП 20»."""
    kb.execute('CREATE TEMP TABLE x (card uuid, label text COLLATE "C", name text COLLATE "C", bib jsonb)')
    kb.execute("INSERT INTO x VALUES (NULL, 'СП 20 Нагрузки', 'СКАН.pdf', '{}')")
    for q in ("сп 20", "НАГРУЗКИ", "скан.PDF"):
        args: dict = {}
        where = document_list._matches(q, args)
        assert kb.execute(f"SELECT count(*) FROM x WHERE {where}", args).fetchone()[0] == 1, q
