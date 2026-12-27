"""Шаг 1 по образцу (литература, lit-20): П5.9 и части набора П5.22, без базы, и шаг 1 у добавленного файла (CI)."""
import time

from amemo.cite.patterns import designations, dois, find

pytest_plugins = ["test_service_write"]


def test_p5_9_a_catalogue_made_by_a_gost_does_not_become_a_standard():
    first = ("Каталог продукции 2023\nСтеклопакеты клееные строительного назначения\n"
             "Продукция изготовлено по ГОСТ 30698-2014 и проверена.")
    got = find(first)
    assert got.get("type") != "standard" and "number" not in got


def test_p5_22_a_designation_in_the_title_area_typed_with_latin_look_alikes_is_a_standard():
    first = "CП 20.13330.2016\nНагрузки и воздействия\nАктуализированная редакция СНиП 2.01.07-85*"
    got = find(first)
    assert got["type"] == "standard" and got["number"] == "СП 20.13330.2016"
    assert got["title"] == "Нагрузки и воздействия" and got["language"] == "ru"
    assert [d for _, d in designations(first)] == ["СП 20.13330.2016", "СНиП 2.01.07-85*"]


def test_p5_22_doi_from_xmp_first_without_trailing_marks_and_never_only_from_the_references():
    assert dois("see doi:10.1000/abc.12). Next") == ["10.1000/abc.12"]
    assert dois("(https://doi.org/10.1000/x(1)2).") == ["10.1000/x(1)2"]
    got = find("A study of wind\n doi 10.1000/page.1", last="References\n10.9999/other.7",
               xmp="<prism:doi>10.1000/xmp.1</prism:doi>")
    assert got["DOI"] == "10.1000/xmp.1"
    assert "DOI" not in find("A study of wind without an id", last="References 10.9999/other.7")


def test_p5_22_isbns_with_a_right_check_digit_all_kept_and_thesis_words_give_the_type():
    first = "Автореферат диссертации\nISBN 978-0-262-03561-3\nISBN 978-0-262-03561-4\nISBN 0-262-03561-8\n2017"
    got = find(first)
    assert got["ISBN"] == ["9780262035613", "0262035618"]
    assert got["type"] == "thesis" and got["genre"] == "автореферат" and got["issued"] == {"date-parts": [[2017]]}


def test_the_largest_text_without_letters_is_not_a_title():
    """Шрифт без кириллицы: вместо букв точки; такое название заменило бы верное из свойств PDF."""
    from amemo.cards_fill import _largest

    def page(*spans):
        return {"blocks": [{"lines": [{"spans": [{"size": size, "text": text} for size, text in spans]}]}]}
    assert _largest(page((20, "········ ········ ·· ·····"), (10, "Station 5"))) is None
    assert _largest(page((40, "2017"), (10, "Wind loads"))) is None
    assert _largest(page((20, "Ветер в городе"), (10, "Журнал, 2017"))) == "Ветер в городе"


def test_an_added_article_gets_its_title_year_and_doi_by_pattern_without_the_net(kb, store, docs, tmp_path):
    import pymupdf

    from amemo import cards_fill, objects
    from test_service_write import PERSON
    path = tmp_path / "wind.pdf"
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 90), "Wind loads on tall buildings", fontsize=20)
    page.insert_text((72, 130), "Journal of Wind, 2019. doi:10.1000/wind.2019.1.", fontsize=10)
    doc.save(path)
    doc.close()
    v = objects.add_file(kb, store, path, agent=PERSON).version
    atom_id = cards_fill.from_file(kb, store, v.object_id, v.n, agent=PERSON, file=path)
    body = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (atom_id,)).fetchone()[0]
    assert body["bib"]["DOI"] == "10.1000/wind.2019.1" and body["bib_by"]["DOI"] == "pattern"
    assert body["bib"]["title"] == "Wind loads on tall buildings" and body["bib"]["issued"] == {"date-parts": [[2019]]}
    trusted = kb.execute("SELECT trusted FROM card_key WHERE atom_id = %s AND kind = 'doi'", (atom_id,)).fetchone()[0]
    assert trusted is False


def test_a_doi_followed_by_very_many_brackets_is_cleaned_at_once():
    started = time.monotonic()
    assert dois("doi: 10.1234/abc" + ")" * 200_000) == ["10.1234/abc"]
    assert time.monotonic() - started < 2


def test_a_short_paper_without_its_own_doi_does_not_take_one_from_its_reference_list():
    first = "Ветровая нагрузка на навесной фасад\nИванов И. И.\nТекст статьи о нагрузке."
    second = "Окончание статьи.\nСписок литературы\n1. Holmes J. Wind loading. doi: 10.1016/j.jweia.2011.01.001"
    assert "DOI" not in find(first, second)
    assert "DOI" not in find(f"{first}\n{second}")
    assert find("Paper 10.1000/own.1\nReferences\n1. 10.1016/j.jweia.2011.01.001")["DOI"] == "10.1000/own.1"
