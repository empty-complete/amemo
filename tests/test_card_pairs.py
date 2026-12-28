"""Одна работа (литература, lit-21; раздел 5.8): П5.11–П5.18, по одной проверке на утверждение. Тесты идут только
в CI: карточка, записанная check.submit, встречает другие по ключам сама (card_pairs.meet)."""
import pymupdf
import pytest

from amemo import card_pairs, check, duplicates, merges, objects
from amemo.check import Proposal
from test_service_write import PERSON

pytest_plugins = ["test_service_write"]


def pdf(path, text):
    doc = pymupdf.open()
    doc.new_page().insert_text((72, 72), text)
    doc.save(path)
    doc.close()
    return path


def card(kb, store, docs, bib, *, file=None, origins=None) -> str:
    body = {"ref": "@c", "kind": "document", "label": {"ru": "x"}, "bib": bib}
    if file is not None:
        body["sources"] = [{"object": f"obj:{file.object_id}", "object_version": file.n, "digest": file.digest}]
    result = check.submit(kb, store, docs, [Proposal("atom", body)], agent=PERSON, origins=origins)
    assert result.state == "approved", result.report["issues"]
    return str(result.records[0]["record_id"])


def status(kb, atom_id) -> str:
    return kb.execute("SELECT status FROM atom WHERE id = %s", (atom_id,)).fetchone()[0]


def pairs(kb, *ids) -> int:
    return kb.execute("SELECT count(*) FROM review_item WHERE reason = 'duplicate' AND state = 'queued' "
                      "AND record_id = ANY(%s::uuid[])", (list(ids),)).fetchone()[0]


def file(kb, store, tmp_path, name, text):
    return objects.add_file(kb, store, pdf(tmp_path / name, text), agent=PERSON).version


ARTICLE = {"type": "article-journal", "title": "Wind loads on tall buildings", "DOI": "10.1000/wind.1"}


def test_a_third_file_is_compared_to_the_surviving_card(kb, store, docs, tmp_path):
    a, b, c = [card(kb, store, docs, ARTICLE, file=file(kb, store, tmp_path, f"{i}.pdf", f"Wind study {i}"))
               for i in range(3)]
    assert pairs(kb, a, b, c) == 2
    merged = merges.merge(kb, b, a, agent=PERSON)
    assert pairs(kb, a, b, c) == 1
    assert kb.execute("SELECT details->>'pair' FROM review_item WHERE reason = 'duplicate' "
                      "AND state = 'queued' AND record_id = %s", (c,)).fetchone() == (f"atm:{b}",)
    merges.undo(kb, merged["id"], agent=PERSON)
    assert pairs(kb, a, b, c) == 2


def test_withdrawing_different_reopens_the_card_pair(kb, store, docs):
    a = card(kb, store, docs, ARTICLE)
    b = card(kb, store, docs, ARTICLE, origins={"DOI": "pattern"})
    assert pairs(kb, a, b) == 1
    mark = duplicates.mark_distinct(kb, a, b, agent=PERSON)
    assert pairs(kb, a, b) == 0
    duplicates.withdraw_distinct(kb, mark["id"], agent=PERSON)
    assert pairs(kb, a, b) == 1


def test_p5_11_one_trusted_doi_merges_and_a_doi_from_a_pattern_only_proposes(kb, store, docs):
    a = card(kb, store, docs, ARTICLE)
    b = card(kb, store, docs, {**ARTICLE, "volume": "12"})
    assert status(kb, b) == "superseded" and status(kb, a) != "superseded"
    c = card(kb, store, docs, {"type": "document", "DOI": "10.1000/wind.2", "title": "Ветер"})
    d = card(kb, store, docs, {"type": "document", "DOI": "10.1000/wind.2", "title": "Ветер"},
             origins={"DOI": "pattern"})
    assert status(kb, d) != "superseded" and pairs(kb, c, d) == 1


def test_p5_12_two_papers_of_one_volume_with_one_pdf_stay_two_cards(kb, store, docs, tmp_path):
    v = file(kb, store, tmp_path, "volume.pdf", "Proceedings of the wind conference")
    one = card(kb, store, docs, {"type": "paper-conference", "title": "Gusts", "ISBN": "9780262035613"}, file=v)
    two = card(kb, store, docs, {"type": "paper-conference", "title": "Vortex", "ISBN": "9780262035613"}, file=v)
    assert status(kb, one) != "superseded" and status(kb, two) != "superseded" and pairs(kb, one, two) == 0


def test_p5_13_a_chapter_and_its_book_with_one_isbn_stay_two_cards(kb, store, docs):
    book = card(kb, store, docs, {"type": "book", "title": "Wind engineering", "ISBN": "9780262035613"})
    chapter = card(kb, store, docs, {"type": "chapter", "title": "Gust factors", "ISBN": "9780262035613"})
    assert status(kb, book) != "superseded" and status(kb, chapter) != "superseded"


def test_p5_14_the_doi_of_a_volume_on_the_first_page_of_each_paper_merges_nothing(kb, store, docs):
    one = card(kb, store, docs, {"type": "paper-conference", "title": "Gusts", "DOI": "10.1000/volume"},
               origins={"DOI": "pattern"})
    two = card(kb, store, docs, {"type": "paper-conference", "title": "Vortex", "DOI": "10.1000/volume"},
               origins={"DOI": "pattern"})
    assert status(kb, one) != "superseded" and status(kb, two) != "superseded"


def test_p5_15_a_patent_without_its_kind_code_only_proposes(kb, store, docs):
    a = card(kb, store, docs, {"type": "patent", "number": "2637215", "authority": "RU", "title": "Мельница"})
    b = card(kb, store, docs, {"type": "patent", "number": "2637215", "authority": "RU", "title": "Мельница"})
    assert status(kb, b) != "superseded" and pairs(kb, a, b) == 1


def test_p5_16_a_preprint_and_its_article_stay_two_cards_and_a_merge_can_be_undone(kb, store, docs):
    pre = card(kb, store, docs, {"type": "article", "title": "Wind loads on tall buildings", "arxiv": "2401.01234"})
    art = card(kb, store, docs, ARTICLE)
    assert status(kb, pre) != "superseded" and status(kb, art) != "superseded"
    done = merges.merge(kb, art, pre, agent=PERSON, choices={"bib.type": "survivor"})
    assert status(kb, pre) == "superseded"
    merges.undo(kb, done["id"], agent=PERSON)
    assert status(kb, pre) != "superseded"


def test_p5_17_a_standard_as_issued_and_with_amendments_are_two_editions_of_one_card(kb, store, docs, tmp_path):
    std = {"type": "standard", "number": "СП 20.13330.2016", "title": "Нагрузки и воздействия"}
    first = file(kb, store, tmp_path, "sp20.pdf", "SP 20.13330.2016 as issued")
    second = file(kb, store, tmp_path, "sp20-izm.pdf", "SP 20.13330.2016 with amendments 1-6")
    a = card(kb, store, docs, std, file=first)
    b = card(kb, store, docs, std, file=second)
    assert status(kb, b) != "superseded" and pairs(kb, a, b) == 1
    done = card_pairs.edition(kb, store, a, b, agent=PERSON)
    assert len(done["editions"]) == 2 and status(kb, b) == "superseded"
    held = kb.execute("SELECT count(*) FROM atom a JOIN atom_current r ON r.atom_id = a.id WHERE a.kind = 'edition' "
                      "AND r.payload->>'edition_of' = %s", (f"atm:{a}",)).fetchone()[0]
    body = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (a,)).fetchone()[0]
    assert held == 2 and not body.get("sources")
    assert merges.undoable(kb, done["merge"]) == (True, None)


def test_editions_of_cards_with_other_values_are_refused_before_anything_is_written(kb, store, docs, tmp_path):
    std = {"type": "standard", "number": "СП 20.13330.2016", "title": "Нагрузки и воздействия"}
    first = file(kb, store, tmp_path, "sp20.pdf", "SP 20.13330.2016 as issued")
    second = file(kb, store, tmp_path, "sp20-izm.pdf", "SP 20.13330.2016 with amendments 1-6")
    a = card(kb, store, docs, {**std, "note": "Действует с 2017 года"}, file=first)
    b = card(kb, store, docs, {**std, "note": "Изменения 1-6 учтены"}, file=second)
    with pytest.raises(merges.MergeError) as refused:
        card_pairs.edition(kb, store, a, b, agent=PERSON)
    assert refused.value.code == "merge_choice_required" and status(kb, b) != "superseded"
    assert kb.execute("SELECT count(*) FROM atom WHERE kind = 'edition'").fetchone()[0] == 0


def test_cards_programs_2_what_the_editions_hold_needs_no_choice(kb, store, docs, tmp_path):
    """A title or a date of the younger card asked for a choice, though its own edition record keeps it (5.9)."""
    std = {"type": "standard", "number": "СП 20.13330.2016", "title": "Нагрузки и воздействия"}
    first = file(kb, store, tmp_path, "sp20.pdf", "SP 20.13330.2016 as issued")
    second = file(kb, store, tmp_path, "sp20-izm.pdf", "SP 20.13330.2016 with amendments 1-6")
    a = card(kb, store, docs, std, file=first)
    b = card(kb, store, docs, {**std, "title": "Нагрузки и воздействия (с изменениями 1-6)"}, file=second)
    done = card_pairs.edition(kb, store, a, b, agent=PERSON)
    assert len(done["editions"]) == 2 and status(kb, b) == "superseded"
    labels = [r[0] for r in kb.execute("SELECT r.payload->'label'->>'ru' FROM atom_current r "
                                       "WHERE r.atom_id = ANY(%s::uuid[])", (done["editions"],))]
    assert sum("(с изменениями 1-6)" in (x or "") for x in labels) == 1
    title = kb.execute("SELECT payload->'bib'->>'title' FROM atom_current WHERE atom_id = %s", (a,)).fetchone()[0]
    assert title == "Нагрузки и воздействия"


def test_cards_programs_3_the_undo_of_another_edition_takes_its_editions_away(kb, store, docs, tmp_path):
    """The undo restored both cards but left the edition of B's file under A: quotes of B's file named work A."""
    from amemo import cards
    std = {"type": "standard", "number": "СП 20.13330.2016", "title": "Нагрузки и воздействия"}
    first = file(kb, store, tmp_path, "sp20.pdf", "SP 20.13330.2016 as issued")
    second = file(kb, store, tmp_path, "sp20-izm.pdf", "SP 20.13330.2016 with amendments 1-6")
    a = card(kb, store, docs, std, file=first)
    b = card(kb, store, docs, std, file=second)
    done = card_pairs.edition(kb, store, a, b, agent=PERSON)
    assert cards.holder(kb, second.object_id, second.n) in [f"atm:{e}" for e in done["editions"]]
    merges.undo(kb, done["merge"], agent=PERSON)
    assert {status(kb, e) for e in done["editions"]} == {"deprecated"}
    assert cards.holder(kb, second.object_id, second.n) == f"atm:{b}"
    assert cards.holder(kb, first.object_id, first.n) == f"atm:{a}"


def test_p5_18_iso_12543_and_its_adoption_as_gost_are_two_cards(kb, store, docs):
    iso = card(kb, store, docs, {"type": "standard", "number": "ISO 12543-1:2011", "title": "Laminated glass"})
    gost = card(kb, store, docs, {"type": "standard", "number": "ГОСТ Р ИСО 12543-1-2014", "title": "Laminated glass"})
    assert status(kb, iso) != "superseded" and status(kb, gost) != "superseded" and pairs(kb, iso, gost) == 0


def test_a_join_the_person_undid_is_not_made_again_by_the_next_save(kb, store, docs):
    a = card(kb, store, docs, ARTICLE)
    b = card(kb, store, docs, {**ARTICLE, "volume": "12"})
    assert status(kb, b) == "superseded"
    done = kb.execute("SELECT id FROM record_merge WHERE retired = %s", (b,)).fetchone()[0]
    merges.undo(kb, done, agent=PERSON)
    body = kb.execute("SELECT n, payload FROM atom_current WHERE atom_id = %s", (b,)).fetchone()
    payload = {k: v for k, v in body[1].items() if k != "bib_by"}
    payload["bib"] = {**payload["bib"], "issue": "3"}
    edit = Proposal("atom", payload, record_id=b, base_revision=body[0])
    edited = check.submit(kb, store, docs, [edit], agent=PERSON)
    assert edited.state == "approved", edited.report["issues"]
    assert status(kb, b) != "superseded" and pairs(kb, a, b) == 1


def test_a_join_that_would_add_values_to_a_checked_card_is_only_proposed(kb, store, docs):
    a = card(kb, store, docs, ARTICLE)
    kb.execute("UPDATE atom SET status = 'verified' WHERE id = %s", (a,))
    b = card(kb, store, docs, {**ARTICLE, "volume": "12"})
    assert status(kb, b) != "superseded" and status(kb, a) == "verified" and pairs(kb, a, b) == 1


def test_read9_live_screens_2_the_card_the_window_showed_stays_and_gets_the_chosen_values(kb, store, docs, tmp_path):
    """An imported card keeps its older id but is written here later: the window orders the pair by id, the server
    by created_at. With the survivor the window showed, the values the person clicked are the ones written."""
    from amemo import api
    std = {"type": "standard", "number": "СП 20.13330.2016", "title": "Нагрузки и воздействия"}
    first = file(kb, store, tmp_path, "sp20.pdf", "SP 20.13330.2016 as issued")
    second = file(kb, store, tmp_path, "sp20-izm.pdf", "SP 20.13330.2016 with amendments 1-6")
    a = card(kb, store, docs, {**std, "note": "Действует с 2017 года"}, file=first)
    b = card(kb, store, docs, {**std, "note": "Изменения 1-6 учтены"}, file=second)
    kb.execute("UPDATE atom SET created_at = created_at + interval '1 day' WHERE id = %s", (a,))  # a: older id only
    api.card_editions(kb, a=f"atm:{b}", b=f"atm:{a}", agent=PERSON, store=store,
                      choices={"bib.note": "retired"}, survivor=f"atm:{a}")
    assert status(kb, b) == "superseded" and status(kb, a) != "superseded"
    note = kb.execute("SELECT payload->'bib'->>'note' FROM atom_current WHERE atom_id = %s", (a,)).fetchone()[0]
    assert note == "Изменения 1-6 учтены"
