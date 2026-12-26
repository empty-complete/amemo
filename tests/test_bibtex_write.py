"""Запись .bib, .ris и CSL-JSON (литература 8.1, lit-26): имена, знаки, entrysubtype, названия; TT и TA в RIS, стандарт
стандартом. Чистые функции — без базы."""
import json
import re
from pathlib import Path

from amemo.cite import bibtex, csljson, ris

CARDS = json.loads((Path(__file__).parent / "fixtures" / "cite" / "cards.json").read_text(encoding="utf-8"))["cards"]


def one(bib: dict, key: str = "k", **kw) -> str:
    return bibtex.write([{"id": "atm:1", "bib": bib, "key": key}], **kw)


def test_a_cyrillic_name_is_one_whole_and_a_latin_accent_is_a_command():
    text = one(CARDS["article_ru"])
    assert "author = {{Колмогоров А. Н.}}" in text
    text = one({"type": "book", "language": "de", "title": "Über Wärme", "author": [{"family": "Müller", "given": "Jürgen"}]})
    assert 'author = {M{\\"u}ller, J{\\"u}rgen}' in text and "Müller" not in text
    assert 'title = {{{\\"U}ber W{\\"a}rme}}' in text and "langid = {ngerman}" in text


def test_signs_are_escaped_except_in_doi_and_url():
    text = one({"type": "article-journal", "language": "en", "title": "50% of R&D_x #1 costs $5",
                "container-title": "A&B", "DOI": "10.1000/a_b%c", "URL": "https://x.org/a_b#c"})
    assert "title = {50\\% of {R\\&D\\_x} \\#1 costs \\$5}" in text
    assert "journal = {A\\&B}" in text
    assert "doi = {10.1000/a_b%c}" in text and "url = {https://x.org/a_b#c}" in text


def test_an_english_title_keeps_inner_capitals_and_another_language_is_braced_whole():
    text = one({"type": "article-journal", "language": "en", "title": "The DNA of LaTeX and Watson"})
    assert "title = {The {DNA} of {LaTeX} and {Watson}}" in text
    assert "title = {{Нагрузки и воздействия}}" not in one(CARDS["article_en"])
    assert "title = {{СП 20.13330.2016 Нагрузки и воздействия}}" in one(CARDS["standard"])


def test_entry_names_and_entrysubtype_follow_the_table_of_8_1():
    entries = {k: re.match(r"@(\w+)\{", one(v)).group(1) for k, v in CARDS.items()}
    assert entries["article_en"] == "article" and entries["book_1"] == "book"
    assert entries["chapter"] == "incollection" and entries["paper"] == "inproceedings"
    assert entries["thesis_abstract"] == "phdthesis" and entries["report"] == "techreport"
    assert {entries[k] for k in ("standard", "patent", "law", "webpage")} == {"misc"}
    assert "entrysubtype = {standard}" in one(CARDS["standard"]) and "@standard" not in one(CARDS["standard"])
    assert "entrysubtype = {webpage}" in one(CARDS["webpage"])
    assert "type = {автореферат" in one(CARDS["thesis_abstract"])
    assert "month = apr," in one(CARDS["article_en"]) and "pages = {737--738}" in one(CARDS["article_en"])


def test_paths_go_only_with_the_choice_and_labels_stay_unique():
    card = {"id": "atm:1", "bib": CARDS["book_3"], "key": "goodfellow2016"}
    assert "file" not in bibtex.write([card])
    assert "file = {/home/u/Deep.pdf}" in bibtex.write([card], paths={"atm:1": ["/home/u/Deep.pdf"]})
    two = bibtex.write([card, {**card, "id": "atm:2"}])
    assert two.count("@book{goodfellow2016,") == 1 and "@book{goodfellow2016a," in two


def test_ris_writes_stand_tt_ta_and_paths_only_when_asked():
    text = ris.write([{"id": "atm:1", "bib": CARDS["standard"]}])
    assert text.startswith("TY  - STAND\r\n") and "M1  - СП 20.13330.2016\r\n" in text and text.count("ER  -") == 1
    en = {"title": "Local structure of turbulence", "author": [{"family": "Kolmogorov", "given": "A. N."}]}
    text = ris.write([{"id": "atm:1", "bib": CARDS["article_ru"], "bib_en": en}], paths={"atm:1": ["/p/a.pdf"]})
    assert "TT  - Local structure of turbulence\r\n" in text and "TA  - Kolmogorov, A. N.\r\n" in text
    assert "AU  - Колмогоров, Андрей Николаевич\r\n" in text and "L1  - /p/a.pdf\r\n" in text
    assert "SP  - 299\r\n" in text and "EP  - 303\r\n" in text and "PY  - 1941\r\n" in text
    assert "L1" not in ris.write([{"id": "atm:1", "bib": CARDS["article_ru"]}])


def test_csl_json_keeps_the_standard_a_standard_and_has_no_paths():
    items = json.loads(csljson.write([{"id": "atm:1", "bib": CARDS["standard"], "key": "sp2016"}],
                                     paths={"atm:1": ["/p/a.pdf"]}))
    assert items[0]["type"] == "standard" and items[0]["id"] == "sp2016" and items[0]["number"] == "СП 20.13330.2016"
    assert "/p/a.pdf" not in json.dumps(items)


def test_export_lists_3_tex_signs_of_a_card_never_run_or_break_the_file():
    text = one({"type": "article-journal", "language": "en", "title": 'x}} @preamble{"\\immediate\\write18{t}"} \\input{/etc/passwd} ~^',
                "DOI": "10.1/x}, note={hi", "URL": "https://x.org/a b\\c"})
    assert "\\input" not in text and "\\immediate" not in text
    assert [line for line in text.splitlines() if line.startswith("@")] == ["@article{k,"]     # no entry is added
    assert text.count("{") - text.count("\\{") == text.count("}") - text.count("\\}")     # braces balance
    assert "{\\textbackslash}input{\\textbraceleft}" in text and "{\\textasciitilde}{\\textasciicircum}" in text
    assert "url = {https://x.org/a%20b%5Cc}" in text and "doi =" not in text       # % of a DOI breaks elsarticle
    alone = one({"type": "article-journal", "title": "x", "DOI": "10.1/x}, note={hi"})
    assert "url = {https://doi.org/10.1/x%7D,%20note=%7Bhi}" in alone and "doi =" not in alone
    card = {"id": "atm:1", "bib": CARDS["book_3"], "key": "k"}
    assert "file = {C:\\Users\\u\\Deep.pdf}" in bibtex.write([card], paths={"atm:1": ["C:\\Users\\u\\Deep.pdf"]})
    # a path is written as it is on the disk: \\_ or a TeX accent would point other programs to no file
    assert "file = {/home/u/my_notes/Café & 50%.pdf}" in bibtex.write(
        [card], paths={"atm:1": ["/home/u/my_notes/Café & 50%.pdf"]})


def test_export_lists_7_an_edited_book_keeps_its_editors():
    book = {"type": "book", "language": "en", "title": "Handbook", "editor": [{"family": "Varshneya", "given": "Arun"}]}
    assert "editor = {Varshneya, Arun}" in one(book)
    with_author = one({**book, "author": [{"family": "Smith", "given": "J."}]})
    assert "author = {Smith, J.}" in with_author and "editor" not in with_author


def test_files_lists_6_another_name_of_a_card_is_written_once_more_unless_a_card_holds_it():
    cards = [{"id": "atm:1", "bib": CARDS["article_ru"], "key": "petrov2019", "keys": ["petrov2019a", "ivanov2020"]},
             {"id": "atm:2", "bib": CARDS["article_ru"], "key": "ivanov2020"}]
    keys = re.findall(r"^@\w+\{([^,\n]+)", bibtex.write(cards), re.M)
    assert keys == ["petrov2019", "petrov2019a", "ivanov2020"]
    assert [i["id"] for i in json.loads(csljson.write(cards))] == ["petrov2019", "petrov2019a", "ivanov2020"]
