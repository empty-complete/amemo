"""Правила карточки (литература, lit-12b; П4.6, П4.14, П5.2, П5.3, П5.5, П5.10, П5.20). Тесты идут только в CI."""
from amemo import cards, check, objects, records
from amemo.check import Proposal
from test_service_write import MD, PERSON, QUOTE, fact

pytest_plugins = ["test_service_write"]

MODEL = "model:bot"
STANDARD = {"type": "standard", "number": "СП 20.13330.2016", "title": "Нагрузки и воздействия", "language": "ru"}


def own(version) -> dict:
    """Собственный источник карточки: файл без цитаты."""
    return {"object": version.ref, "object_version": version.n, "digest": version.digest}


def card(label="Карточка", **fields) -> dict:
    return {"ref": "@c", "kind": "document", "label": {"ru": label}, **fields}


def write(kb, store, docs, body, agent=PERSON, **kw):
    result = check.submit(kb, store, docs, [Proposal("atom", body)], agent=agent, **kw)
    assert result.state == "approved", result.report["issues"]
    return result.records[0]


def body_of(kb, record_id) -> dict:
    return kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()[0]


# --- П5.2: название по правилу ---

def test_a_date_of_a_wrong_shape_gives_no_year_and_no_error():
    """programs-5: {"date-parts": [2019]} raised TypeError in _year and closed «Документы» with 500."""
    from amemo.cite import citekeys
    wrong = {"type": "book", "title": "Ветер", "issued": {"date-parts": [2019]}}
    assert cards._year(wrong) == "" and citekeys._base(wrong) == "veter"
    assert cards._year({"issued": {"date-parts": [[2019]]}}) == "2019"


def test_p5_2_the_label_follows_its_rule():
    assert cards.label(STANDARD) == {"ru": "СП 20.13330.2016 Нагрузки и воздействия"}
    assert cards.label({"type": "book", "title": "Метеостанции"}) == {"ru": "Метеостанции"}
    assert cards.label({"type": "book"}, None, "НД/Отчёт 2019.pdf") == {"ru": "Отчёт 2019"}
    assert cards.label({"type": "article-journal", "title": "Ветер", "language": "ru"},
                       {"title": "Wind"}) == {"ru": "Ветер", "en": "Wind"}


def test_a_name_typed_over_a_card_becomes_its_title():
    """The page of a document has one title: the label is made of the bibliography, and the typed one was lost."""
    old = {"label": cards.label(STANDARD), "bib": STANDARD}

    def after(ru, **fields):
        return cards.named(cards.titled({"label": {"ru": ru}, "bib": {**STANDARD, **fields}}, old), old)
    renamed = after("СП 20.13330.2016 Нагрузки на здания")
    assert (renamed["bib"]["title"], renamed["label"]) == \
        ("Нагрузки на здания", {"ru": "СП 20.13330.2016 Нагрузки на здания"})
    assert after("Нагрузки на здания")["label"] == renamed["label"]              # the number is a field of its own
    assert "title" not in after("СП 20.13330.2016")["bib"]
    # the number changed in its own field, and the old one still in the name
    moved = after("СП 20.13330.2016 Нагрузки на здания", number="СП 20.13330.2025")
    assert (moved["bib"]["title"], moved["label"]) == \
        ("Нагрузки на здания", {"ru": "СП 20.13330.2025 Нагрузки на здания"})
    # a title changed in its own field, and a name nobody touched
    assert after("СП 20.13330.2016 Иначе", title="Воздействия")["bib"]["title"] == "Воздействия"
    assert after("СП 20.13330.2016 Нагрузки и воздействия") == {**old, "label": cards.label(STANDARD)}
    latin = {"label": {"ru": "Ветер", "en": "Wind"}, "bib": {"type": "book", "title": "Ветер", "language": "ru"},
             "bib_en": {"title": "Wind"}}
    typed = cards.titled({**latin, "label": {"ru": "Ветер", "en": "Wind loads"}}, latin)
    assert (typed["bib"], typed["bib_en"]) == (latin["bib"], {"title": "Wind loads"})


def test_p5_2_a_written_card_gets_the_label_of_its_rule_and_the_file_name_without_a_title(kb, store, docs):
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    got = write(kb, store, docs, card("Набрано руками", bib=STANDARD, sources=[own(version)]))
    assert body_of(kb, got["record_id"])["label"] == {"ru": "СП 20.13330.2016 Нагрузки и воздействия"}
    nameless = write(kb, store, docs, card("Что угодно", bib={"type": "report"}, sources=[own(version)]))
    assert body_of(kb, nameless["record_id"])["label"] == {"ru": "узел"}


def test_a_card_has_its_origins_set_by_the_service_and_no_review(kb, store, docs):
    got = write(kb, store, docs, card(bib=STANDARD, bib_by={"title": "zotero"}))
    body = body_of(kb, got["record_id"])
    assert body["bib_by"] == {name: PERSON for name in STANDARD}          # из тела bib_by не берётся
    assert got["status"] == "auto_verified"
    assert kb.execute("SELECT count(*) FROM review_item WHERE record_id = %s",
                      (got["record_id"],)).fetchone()[0] == 0
    keys = {(k, v) for k, v in kb.execute("SELECT kind, value FROM card_key WHERE atom_id = %s",
                                          (got["record_id"],))}
    assert ("number", cards._fold("СП 20.13330.2016")) in keys


# --- П5.3, П5.5: заплатка машины ---

def test_p5_3_a_field_of_a_person_is_never_changed_by_a_machine_and_the_difference_is_kept():
    bib, by = {"title": "Нагрузки"}, {"title": "person:ann"}
    for origin in ("agent", "import", "zotero", "service", "pattern", "file"):
        new, new_by, offers = cards.patch(bib, by, {"title": "Нагрузки и воздействия"}, origin)
        assert (new, new_by) == (bib, by)
        assert offers == {"title": {"value": "Нагрузки и воздействия", "origin": origin}}


def test_p5_5_a_field_missing_from_the_patch_of_an_agent_is_not_changed():
    bib, by = {"title": "Ветер", "issued": {"date-parts": [[2019]]}}, {"title": "file", "issued": "import"}
    new, new_by, offers = cards.patch(bib, by, {"title": "Ветер и снег", "publisher": "Стройиздат"}, "agent")
    assert new == {"title": "Ветер и снег", "issued": {"date-parts": [[2019]]}, "publisher": "Стройиздат"}
    assert new_by == {"title": "agent", "issued": "import", "publisher": "agent"}
    assert offers == {}
    lower, _, offered = cards.patch(new, new_by, {"title": "Ветер"}, "pattern")         # образец ниже агента
    assert lower["title"] == "Ветер и снег" and offered["title"]["origin"] == "pattern"
    kept, _, all_offered = cards.patch(new, new_by, {"publisher": "Другой"}, "zotero", verified=True)
    assert kept == new and "publisher" in all_offered                     # «Проверено»: ничего не меняется


# --- П5.10: одинаковые названия ---

def test_p5_10_two_cards_with_the_same_title_are_both_written_without_a_pair(kb, store, docs):
    old = {**STANDARD, "number": "СНиП 2.01.07-85*"}
    first = write(kb, store, docs, card(bib=STANDARD))
    second = write(kb, store, docs, {**card(bib=old), "ref": "@d"})
    assert first["record_id"] != second["record_id"]
    ids = [first["record_id"], second["record_id"]]
    assert kb.execute("SELECT count(*) FROM review_item WHERE record_id = ANY(%s::uuid[])", ([str(i) for i in ids],)).fetchone()[0] == 0
    assert kb.execute("SELECT count(*) FROM record_name WHERE record_id = ANY(%s::uuid[])", ([str(i) for i in ids],)).fetchone()[0] == 0
    same = write(kb, store, docs, {**card(bib={"type": "book", "title": "Нагрузки и воздействия"}), "ref": "@e"})
    assert same["status"] == "auto_verified"


# --- П4.6: документ без bib ---

def test_p4_6_a_document_without_bib_keeps_its_label(kb, store, docs):
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    body = card("Набрано руками", sources=[own(version)])
    got = write(kb, store, docs, body)
    assert body_of(kb, got["record_id"])["label"] == {"ru": "Набрано руками"}
    edited = {**body_of(kb, got["record_id"]), "summary_plain": {"ru": "Правка машины."}}
    result = check.submit(kb, store, docs, [Proposal("atom", edited, record_id=got["record_id"],
                                                     base_revision=1)], agent=MODEL)
    assert result.state == "approved", result.report["issues"]
    records.rebuild_projections(kb)
    assert body_of(kb, got["record_id"])["label"] == {"ru": "Набрано руками"}
    received = write(kb, store, docs, {**card("Пришло так", sources=[own(version)]), "ref": "@r"}, received=True)
    assert body_of(kb, received["record_id"])["label"] == {"ru": "Пришло так"}


def test_the_first_bib_without_a_title_keeps_the_label_of_an_old_document_record(kb, store, docs):
    """cards-page-4: a save of the card form with only an author gave the record the name of its file."""
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    got = write(kb, store, docs, card("Отчёт об испытаниях кронштейнов", sources=[own(version)]))
    first = {**body_of(kb, got["record_id"]), "bib": {"type": "document", "author": [{"family": "Иванов"}]}}
    result = check.submit(kb, store, docs, [Proposal("atom", first, record_id=got["record_id"], base_revision=1)],
                          agent=PERSON)
    assert result.state == "approved", result.report["issues"]
    assert body_of(kb, got["record_id"])["label"] == {"ru": "Отчёт об испытаниях кронштейнов"}
    now = {k: v for k, v in body_of(kb, got["record_id"]).items() if k != "bib_by"}     # bib_by is the service's
    second = {**now, "bib": {**first["bib"], "issued": {"date-parts": [[2019]]}}}
    result = check.submit(kb, store, docs, [Proposal("atom", second, record_id=got["record_id"], base_revision=2)],
                          agent=PERSON)
    assert result.state == "approved", result.report["issues"]
    assert body_of(kb, got["record_id"])["label"] == {"ru": "Отчёт об испытаниях кронштейнов"}


# --- П4.14: полученное тело не дописывается ---

def test_p4_14_a_received_body_is_not_changed(kb, store, docs):
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    records.commit(kb, [records.Item("atom", {"kind": "edition", "label": {"ru": "Редакция"},
                                              "sources": [own(version)]})], agent=PERSON)
    got = write(kb, store, docs, card("Не по правилу", bib=STANDARD, sources=[own(version)]), received=True)
    body = body_of(kb, got["record_id"])
    assert body["label"] == {"ru": "Не по правилу"} and "bib_by" not in body
    quote = fact(sources=[{**own(version), "selectors": [{"type": "heading", "value": "Кронштейн"}], "quote": QUOTE}])
    note = write(kb, store, docs, quote, received=True)
    assert "edition" not in body_of(kb, note["record_id"])["sources"][0]


# --- П5.20: держатель файла ---

def test_p5_20_a_quote_in_a_file_with_one_edition_and_one_card_gets_the_edition(kb, store, docs):
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    made = records.commit(kb, [records.Item("atom", {"kind": "edition", "label": {"ru": "Редакция"},
                                                     "sources": [own(version)]})], agent=PERSON)
    edition = f"atm:{made.revisions[0].record_id}"
    write(kb, store, docs, card(bib=STANDARD, sources=[own(version)]))
    quote = fact(sources=[{**own(version), "selectors": [{"type": "heading", "value": "Кронштейн"}], "quote": QUOTE}])
    note = write(kb, store, docs, quote)
    assert body_of(kb, note["record_id"])["sources"][0]["edition"] == edition


def test_the_one_card_of_a_file_is_the_holder(kb, store, docs):
    """lit-14b снял задвижку lit-12b: единственная карточка файла держит его цитаты."""
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    made = write(kb, store, docs, card(bib=STANDARD, sources=[own(version)]))
    assert cards.holder(kb, version.object_id, version.n) == f"atm:{made['record_id']}"


def test_a_machine_never_changes_or_offers_a_label_the_card_has():
    # lists-5: a label is never changed by a machine (8.3); an empty one is still filled
    from amemo import cards as card_rules
    bib, by, offers = card_rules.patch({"citation-key": "smith2020"}, {}, {"citation-key": "Smith_2020"}, "zotero")
    assert bib["citation-key"] == "smith2020" and offers == {}
    bib, by, _ = card_rules.patch({}, {}, {"citation-key": "Smith_2020"}, "zotero")
    assert bib["citation-key"] == "Smith_2020" and by["citation-key"] == "zotero"
