"""Карточка от программы (литература, lit-16; разделы 5.4, 11.1): заплатка по полям. Тесты идут только в CI."""
import uuid

from amemo import check
from amemo.check import Proposal
from test_service_write import PERSON

pytest_plugins = ["test_service_write"]

BOT = "model:bot"
BIB = {"type": "book", "title": "Метеостанции", "publisher": "Гидрометеоиздат", "language": "ru"}


def _card(kb, store, docs, bib=BIB, agent=PERSON) -> uuid.UUID:
    result = check.submit(kb, store, docs, [Proposal("atom", {"kind": "document", "label": {"ru": "x"}, "bib": bib})],
                          agent=agent)
    assert result.state == "approved", result.report["issues"]
    return uuid.UUID(str(result.records[0]["record_id"]))


def _now(kb, card):
    return kb.execute("SELECT r.payload, r.n FROM atom_current r WHERE r.atom_id = %s", (card,)).fetchone()


def test_p5_5_a_field_outside_the_patch_of_a_program_is_not_changed(kb, store, docs):
    card = _card(kb, store, docs, {"type": "book", "title": "Метеостанции", "language": "ru"}, agent=BOT)
    payload, n = _now(kb, card)
    result = check.submit(kb, store, docs, [Proposal("atom", {"kind": "document", "bib": {"issued": {
        "date-parts": [[2019]]}}}, card, base_revision=n)], agent=BOT)
    assert result.state == "approved", result.report["issues"]
    after, _ = _now(kb, card)
    assert after["bib"]["title"] == "Метеостанции" and after["bib"]["issued"] == {"date-parts": [[2019]]}
    assert after["bib_by"]["issued"] == "agent" and after["label"]
    assert payload["bib"]["title"] == after["bib"]["title"]


def test_p11_4_a_program_does_not_change_a_field_of_a_person_and_leaves_a_proposal(kb, store, docs):
    card = _card(kb, store, docs)
    kb.execute("UPDATE atom SET status = 'draft' WHERE id = %s", (card,))     # a draft with fields of the person
    _, n = _now(kb, card)
    result = check.submit(kb, store, docs, [Proposal("atom", {"kind": "document", "bib": {
        "title": "Weather stations"}}, card, base_revision=n)], agent=BOT)
    assert result.state == "rejected"
    owned = [i for i in result.report["issues"] if i["code"] == "card_field_owned"]
    assert owned and owned[0]["details"]["fields"] == ["title"]
    assert _now(kb, card)[0]["bib"]["title"] == "Метеостанции"
    proposal = kb.execute("SELECT origin, fields, state FROM card_proposal WHERE atom_id = %s", (card,)).fetchone()
    assert proposal[0] == "agent" and proposal[1]["title"]["value"] == "Weather stations" and proposal[2] == "open"

    # with a free field beside it: the free field is written, the person's field waits as a proposal
    result = check.submit(kb, store, docs, [Proposal("atom", {"kind": "document", "bib": {
        "title": "Weather stations", "edition": "2"}}, card, base_revision=n)], agent=BOT)
    assert result.state == "approved", result.report["issues"]
    assert [i["severity"] for i in result.report["issues"] if i["code"] == "card_field_owned"] == ["warning"]
    after = _now(kb, card)[0]
    assert after["bib"]["edition"] == "2" and after["bib"]["title"] == "Метеостанции"


def test_p11_4_a_checked_card_is_not_changed_by_a_program_at_all(kb, store, docs):
    card = _card(kb, store, docs, {"type": "book", "title": "Метеостанции"}, agent=BOT)
    kb.execute("UPDATE atom SET status = 'verified' WHERE id = %s", (card,))
    _, n = _now(kb, card)
    result = check.submit(kb, store, docs, [Proposal("atom", {"kind": "document", "bib": {"edition": "2"}}, card,
                                                     base_revision=n)], agent=BOT)
    assert result.state == "rejected" and "card_field_owned" in [i["code"] for i in result.report["issues"]]
    assert "edition" not in _now(kb, card)[0]["bib"]


def test_a_patch_without_bib_keeps_the_card(kb, store, docs):
    """programs-1: an edit of a program without bib turned the card into a plain record."""
    card = _card(kb, store, docs, agent=BOT)                    # the last revision is a program's
    _, n = _now(kb, card)
    result = check.submit(kb, store, docs, [Proposal("atom", {"kind": "document", "label": {"ru": "x"},
                                                              "summary_plain": {"ru": "О станциях."}}, card,
                                                     base_revision=n)], agent=BOT)
    assert result.state == "approved", result.report["issues"]
    after = _now(kb, card)[0]
    assert {k: v for k, v in after["bib"].items() if k != "citation-key"} == BIB
    assert after["summary_plain"] == {"ru": "О станциях."}


def test_a_program_changes_nothing_outside_bib_of_a_checked_card(kb, store, docs):
    """programs-2: sources, bib_en and texts of a checked card were taken from the program."""
    card = _card(kb, store, docs)
    kb.execute("UPDATE atom SET status = 'verified' WHERE id = %s", (card,))
    before, n = _now(kb, card)
    result = check.submit(kb, store, docs, [Proposal("atom", {"kind": "document", "bib": {},
                                                              "bib_en": {"title": "Weather stations"},
                                                              "summary_plain": {"ru": "Другое."}}, card,
                                                     base_revision=n)], agent=BOT)
    assert result.state == "rejected"
    [owned] = [i for i in result.report["issues"] if i["code"] == "card_field_owned"]
    assert owned["details"]["fields"] == ["bib_en", "summary_plain"]
    assert _now(kb, card) == (before, n)


def test_a_patch_without_base_revision_is_pinned_to_the_revision_it_was_built_from(kb, store, docs):
    """programs-4: a person's save while the patch was checked was overwritten by the body built before it."""
    card = _card(kb, store, docs, agent=BOT)
    _, n = _now(kb, card)
    patch = Proposal("atom", {"kind": "document", "bib": {"edition": "2"}}, card)
    [pinned] = check._card_patches(kb, [patch], [])
    assert pinned.base_revision == n
    [loose] = check._card_patches(kb, [patch], [], pin=False)        # a team server: a stale edit diverges
    assert loose.base_revision is None


def test_a_date_of_a_wrong_shape_from_a_program_is_refused_with_the_right_form(kb, store, docs):
    """programs-5: the check names the CSL form instead of storing a date the list cannot read."""
    card = _card(kb, store, docs, {"type": "document"}, agent=BOT)
    _, n = _now(kb, card)
    result = check.submit(kb, store, docs, [Proposal("atom", {"kind": "document", "bib": {
        "issued": {"date-parts": [2019]}}}, card, base_revision=n)], agent=BOT)
    assert result.state == "rejected"
    assert [i["details"]["field"] for i in result.report["issues"] if i["code"] == "schema"] == ["bib.issued"]


def test_a_program_making_a_card_of_a_checked_record_waits_for_the_person(kb, store, docs):
    """witness-programs-0: a body with bib over a checked record that is no card replaced it at once, «Проверено»."""
    made = check.submit(kb, store, docs, [Proposal("atom", {"kind": "note", "label": {"ru": "Метеостанции"},
                                                            "basis": "author", "body": {"ru": "Своё."},
                                                            "summary_plain": {"ru": "Кратко."}})], agent=PERSON)
    assert made.state == "approved", made.report["issues"]
    note = uuid.UUID(str(made.records[0]["record_id"]))
    assert kb.execute("SELECT status FROM atom WHERE id = %s", (note,)).fetchone()[0] == "verified"
    _, n = _now(kb, note)
    result = check.submit(kb, store, docs, [Proposal("atom", {"kind": "document", "label": {"ru": "x"},
                                                              "bib": {"type": "document", "title": "Метеостанции"}},
                                                     note, base_revision=n)], agent=BOT)
    assert result.state == "approved", result.report["issues"]
    current, now = _now(kb, note)
    assert now == n and current["kind"] == "note" and "bib" not in current         # the current text stays
    assert kb.execute("SELECT status FROM atom WHERE id = %s", (note,)).fetchone()[0] == "verified"
    waiting = kb.execute("SELECT r.payload FROM review_item i JOIN atom_revision r ON r.id = i.atom_revision_id "
                         "WHERE i.record_id = %s AND i.reason = 'edit' AND i.state = 'queued'", (note,)).fetchone()
    assert waiting is not None
    body = waiting[0]
    assert body["kind"] == "document" and body["bib"]["title"] == "Метеостанции"
    assert body["body"] == {"ru": "Своё."} and body["summary_plain"] == {"ru": "Кратко."} and body["basis"] == "author"
