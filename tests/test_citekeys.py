"""Метка ссылки (литература 8.3, lit-22; П8.8, П8.9). Тесты с базой идут только в CI."""
from amemo import check, merges, objects
from amemo.check import Proposal
from amemo.cite import citekeys, translit
from test_service_write import MD, PERSON, QUOTE, fact

pytest_plugins = ["test_service_write"]

KOLMOGOROV = {"type": "article-journal", "language": "ru", "title": "Локальная структура турбулентности",
              "author": [{"family": "Колмогоров", "given": "А. Н."}], "issued": {"date-parts": [[1941]]}}


def write(kb, store, docs, body, record_id=None):
    extra = {"base_revision": 1} if record_id else {}
    result = check.submit(kb, store, docs, [Proposal("atom", body, record_id, **extra)], agent=PERSON)
    assert result.state == "approved", result.report["issues"]
    return result.records[0]["record_id"]


def card(bib, ref="@c", **fields) -> dict:
    return {"ref": ref, "kind": "document", "label": {"ru": "x"}, "bib": bib, **fields}


def bib_of(kb, record_id) -> dict:
    return kb.execute("SELECT payload -> 'bib' FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()[0]


def names(kb, record_id) -> set:
    return {tuple(r) for r in kb.execute("SELECT key, main, origin FROM cite_key WHERE atom_id = %s",
                                         (record_id,)).fetchall()}


def test_a_new_label_is_ascii_family_and_year_with_a_tail_when_taken():
    assert translit.latin("Щукин Юрий") == "Shchukin Yuriy"
    assert citekeys.make(KOLMOGOROV, set()) == "kolmogorov1941"
    assert citekeys.make(KOLMOGOROV, {"kolmogorov1941", "kolmogorov1941a"}) == "kolmogorov1941b"
    assert citekeys.make({"title": "Müller und die Welt"}, set()) == "muller"
    assert citekeys.make({"type": "standard", "number": "СП 20.13330.2016"}, set()) == "sp20133302016"


def test_the_free_tail_of_a_long_row_is_found_in_a_few_questions():
    taken, asked = set(), []

    def busy(key):
        asked.append(key)
        return key in taken
    for n in range(2000):
        asked.clear()
        key = citekeys.make({"title": f"Отчёт {n}"}, busy)
        assert key == "otchet" + citekeys._tail(n) and len(asked) < 60
        taken.add(key)


def test_p8_10_from_text_takes_pandoc_and_cite_labels_and_not_a_bare_name():
    text = (r"As shown [@watson1953; see @kolmogorov1941, p. 3] and \citep[ch.~2]{gelman2013, cormen2009}. "
            r"@ann wrote it; mail ann@example.org; \textcite{watson1953} again; [-@shannon1948]. "
            r"\cite*{hoare1969}\parencite{brin1998}")
    assert citekeys.scan(text) == ["watson1953", "kolmogorov1941", "gelman2013", "cormen2009", "shannon1948",
                                   "hoare1969", "brin1998"]
    assert citekeys.scan("@ann and @bob talked; email x@y.z") == []


def test_p8_8_the_label_stays_after_an_edit_of_the_year_and_after_a_merge(kb, store, docs):
    a = write(kb, store, docs, card(KOLMOGOROV))
    assert bib_of(kb, a)["citation-key"] == "kolmogorov1941"
    edited = card({**KOLMOGOROV, "issued": {"date-parts": [[1942]]}})
    edited.pop("ref")
    write(kb, store, docs, edited, a)
    assert bib_of(kb, a)["citation-key"] == "kolmogorov1941"
    b = write(kb, store, docs, card({**KOLMOGOROV, "title": "Локальная структура турбулентности (перевод)"}, "@d"))
    assert bib_of(kb, b)["citation-key"] == "kolmogorov1941a"
    merges.merge(kb, a, b, agent=PERSON, choices={"bib.title": "survivor", "bib.issued": "survivor"})
    assert bib_of(kb, a)["citation-key"] == "kolmogorov1941"
    assert names(kb, a) == {("kolmogorov1941", True, "made"), ("kolmogorov1941a", False, "merge")}
    assert citekeys.resolve(kb, "kolmogorov1941a") == a                # вторая заменена: имя ведёт к первой


def test_files_lists_6_a_written_bib_file_keeps_the_label_a_merged_card_brought(kb, store, docs):
    from amemo import reference_list
    from amemo.cite import bibtex
    a = write(kb, store, docs, card(KOLMOGOROV))
    b = write(kb, store, docs, card({**KOLMOGOROV, "title": "Локальная структура турбулентности (перевод)"}, "@d"))
    merges.merge(kb, a, b, agent=PERSON, choices={"bib.title": "survivor", "bib.issued": "survivor"})
    text = bibtex.write(reference_list.collect(kb, refs=[f"atm:{a}"]))
    assert "{kolmogorov1941," in text and "{kolmogorov1941a," in text


def test_cards_programs_4_a_merged_card_is_one_bibitem_for_latex_and_both_names_in_the_bib_file(kb, store, docs):
    """A list of records gave the label a merge brought as a second \\bibitem: the work printed twice, numbered twice."""
    from amemo import reference_list
    from amemo.cite import bibtex
    a = write(kb, store, docs, card(KOLMOGOROV))
    b = write(kb, store, docs, card({**KOLMOGOROV, "title": "Локальная структура турбулентности (перевод)"}, "@d"))
    merges.merge(kb, a, b, agent=PERSON, choices={"bib.title": "survivor", "bib.issued": "survivor"})
    latex = reference_list.make(kb, refs=[f"atm:{a}"], use=False)["latex"]
    assert latex.count("\\bibitem") == 1 and "{kolmogorov1941}" in latex
    text = bibtex.write(reference_list.collect(kb, refs=[f"atm:{a}"]))
    assert "{kolmogorov1941," in text and "{kolmogorov1941a," in text


def test_p8_9_a_label_of_two_cards_stays_an_external_source(kb, store, docs):
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    own = {"object": version.ref, "object_version": version.n, "digest": version.digest}
    a = write(kb, store, docs, card(KOLMOGOROV, sources=[own]))
    cited = fact(sources=[{"identifier": "bib:kolmogorov1941", "selectors": [{"type": "heading", "value": "Кронштейн"}],
                           "quote": QUOTE}])
    one = write(kb, store, docs, cited)
    got = kb.execute("SELECT payload -> 'sources' -> 0 FROM atom_current WHERE atom_id = %s", (one,)).fetchone()[0]
    assert got["object"] == version.ref and got["edition"] == f"atm:{a}"
    write(kb, store, docs, card({**KOLMOGOROV, "citation-key": "kolmogorov1941", "title": "Другая"}, "@d"))
    assert citekeys.resolve(kb, "kolmogorov1941") is None
    two = write(kb, store, docs, fact(ref="@b", sources=cited["sources"]))
    got = kb.execute("SELECT payload -> 'sources' -> 0 FROM atom_current WHERE atom_id = %s", (two,)).fetchone()[0]
    assert got["object"] != version.ref and "edition" not in got


def test_repairs_docs_4_a_label_held_by_another_card_gives_the_new_card_a_main_label_of_its_own(kb, store, docs):
    # a body from Zotero (or typed) with another card's label left the card without a main label: two \bibitem{…}
    a = write(kb, store, docs, card(KOLMOGOROV))
    b = write(kb, store, docs, card({**KOLMOGOROV, "citation-key": "kolmogorov1941", "title": "Другая"}, "@d"))
    assert citekeys.main(kb, a) == "kolmogorov1941"
    assert citekeys.main(kb, b) == "kolmogorov1941a"
    assert any(key == "kolmogorov1941" and not is_main for key, is_main, _ in names(kb, b))
    before = names(kb, b)
    write(kb, store, docs, card({**KOLMOGOROV, "citation-key": "kolmogorov1941", "title": "Другая, 2"}, "@d"), b)
    assert names(kb, b) == before                                      # the next save changes nothing
