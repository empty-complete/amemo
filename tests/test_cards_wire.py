"""Карточка в обмене: вид для отправки, ключ версии, роль ревизии, название полученной карточки (литература 10.3,
10.4, 10.9; lit-14a; П2.5, П4.7, П10.5, П10.6, П10.18, П10.19). Тесты с базой идут только в CI."""
import psycopg
import pytest

import cards_support
from amemo import cards, check, outgoing, records, sync, text_signatures
from amemo.check import Proposal
from amemo.ids import uuid7
from amemo.records import Item
from amemo.versions.store import Keys
from test_service_write import PERSON

pytest_plugins = ["test_service_write"]

HOME = {"abstract": "Аннотация издательства", "note": "моя заметка", "keyword": "ветер, снег",
        "accessed": {"date-parts": [[2026, 12, 1]]}, "citation-key": "sp20", "archive": "Шкаф 3",
        "call-number": "ВН-12"}


def card(**bib) -> dict:
    return {"kind": "document", "label": {"ru": "СП 20.13330.2016 Нагрузки и воздействия"},
            "bib": {**cards_support.SAMPLES["standard"], **bib},
            "bib_by": {"title": PERSON, "number": "pattern", "type": PERSON, "language": "file", "abstract": PERSON}}


# --- П10.5: адрес ---

@pytest.mark.parametrize("url", ["https://user@example.org/a", "https://example.org/a?token=1", "https://example.org/a#x",
                                 "http://localhost:8767/x", "http://192.168.1.10/doc", "http://10.0.0.5/doc",
                                 "http://[::1]/doc", "http://fileserver/doc", "https://intranet.corp/doc",
                                 "ftp://example.org/doc", "file:///C:/doc.pdf"])
def test_p10_5_an_address_with_a_query_an_anchor_a_user_or_a_closed_host_does_not_leave(url):
    assert cards.open_url(url) is None
    assert "URL" not in cards.wire(card(URL=url))["bib"]


def test_an_open_address_leaves():
    assert cards.wire(card(URL="https://docs.cntd.ru/document/456044318"))["bib"]["URL"] == \
        "https://docs.cntd.ru/document/456044318"


# --- 10.3: вид для отправки ---

def test_the_wire_form_keeps_the_fixed_fields_and_leaves_the_home_ones_at_home():
    body = card(**HOME)
    sent, removed = outgoing.wire(body)
    assert set(sent["bib"]) == {"type", "number", "title", "language"}
    assert sent["bib_by"] == {"title": PERSON, "type": PERSON}       # только person: и только поля, что уходят
    assert removed == [] and body["bib"]["abstract"] == HOME["abstract"]           # своё тело не тронуто
    assert outgoing.wire({"kind": "fact", "label": {"ru": "Факт"}, "bib": {"note": "x"}})[0]["bib"] == {"note": "x"}



def test_the_fields_that_stay_at_home_are_named_for_a_card_and_none_for_a_plain_record():
    assert cards.stays(card(**HOME)) == ["abstract", "note", "keyword", "accessed", "citation-key", "call-number"]
    assert cards.stays({}) == [] and cards.stays({"kind": "fact", "bib": {"note": "x"}}) == []


# --- П2.5, П10.6, П10.18: ключ версии ---

def test_p10_6_the_own_card_and_its_wire_form_have_one_version_key():
    keys = Keys(None)
    full, sent = card(**HOME), outgoing.wire(card(**HOME))[0]
    assert keys.key(full) == keys.key(sent)
    # другое происхождение поля, новая метка или своя аннотация — не отличие (10.9)
    assert keys.key(card(abstract="другая")) == keys.key({**card(), "bib_by": {"title": PERSON, "type": PERSON}})
    assert keys.key(card(title="Другое название")) != keys.key(card())


def test_p10_18_an_edition_with_the_own_card_id_and_with_its_cloud_pair_id_gives_one_key():
    own, cloud = uuid7(), uuid7()
    fact = {"kind": "fact", "label": {"ru": "Факт"}, "sources": [{"object": "obj:" + str(uuid7()),
                                                                 "object_version": 1, "digest": "sha256:" + "a" * 64,
                                                                 "quote": "цитата"}]}
    keys = Keys(None)
    keys.ids = {str(own): str(cloud)}
    mine = {**fact, "sources": [{**fact["sources"][0], "edition": f"atm:{own}"}]}
    theirs = {**fact, "sources": [{**fact["sources"][0], "edition": f"atm:{cloud}"}]}
    assert keys.key(mine) == keys.key(theirs)


def test_p2_5_the_hash_of_a_received_card_body_does_not_change(kb, store, docs):
    """П2.5: тело карточки, полученное сервером (received), пишется как пришло — его хэш тот же."""
    sent = outgoing.wire(card(**HOME))[0]
    result = check.submit(kb, store, docs, [Proposal("atom", {**sent, "ref": "@c"})], agent=PERSON, received=True)
    assert result.state == "approved", result.report["issues"]
    stored = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s",
                        (result.records[0]["record_id"],)).fetchone()[0]
    assert stored == sent


# --- 10.3: правка из копии на сервере — поля, которых копия не шлёт, из текста, от которого она начата ---

def on_server() -> dict:
    """Карточка на сервере: поля дома есть в обоих блоках, закрытый адрес — тоже поле дома."""
    return {**card(**HOME, URL="https://example.org/doc?id=5"), "bib_en": {"title": "Loads", "abstract": "Annotation"}}


def edited(**bib) -> tuple[dict, dict]:
    """(текст сервера, тело правки в виде для отправки)."""
    base = on_server()
    return base, outgoing.wire({**base, "bib": {**base["bib"], **bib}})[0]


def test_the_server_fills_in_what_the_copy_never_sends():
    base, sent = edited(title="Новое название")
    whole = cards.filled(base, sent)
    assert whole["bib"] == {**base["bib"], "title": "Новое название"} and whole["bib_en"] == base["bib_en"]
    assert whole["bib_by"] == base["bib_by"]
    # заполненное не входит ни в вид для отправки, ни в ключ версии: подпись правки остаётся верной
    assert outgoing.wire(whole)[0] == sent
    assert text_signatures.text_key(None, None, whole) == text_signatures.text_key(None, None, sent)
    # поле, которое тело несёт, берётся как есть; без основы, у вида без карточки — тело как пришло
    assert cards.filled(base, {**sent, "bib": {**sent["bib"], "note": "другая"}})["bib"]["note"] == "другая"
    assert cards.filled(None, sent) is sent
    assert cards.filled(base, {"kind": "fact", "label": {"ru": "x"}}) == {"kind": "fact", "label": {"ru": "x"}}


def test_a_field_taken_out_travels_as_its_name_and_only_it_goes():
    base, sent = edited()
    names = cards.home(base)
    assert names == sorted([*HOME, "URL"]) + ["bib_en.abstract"]
    kept = {**base, "bib": {k: v for k, v in base["bib"].items() if k != "abstract"}, "bib_en": {"title": "Loads"}}
    gone = cards.home_gone(names, kept)
    assert gone == ["abstract", "bib_en.abstract"]
    whole = cards.filled(base, sent, gone)
    assert whole["bib"] == kept["bib"] and whole["bib_en"] == kept["bib_en"] and "abstract" not in whole["bib_by"]
    assert cards.home_names(gone) and not cards.home_names("abstract") and not cards.home_names([""])


def test_an_older_server_would_lose_every_home_field_but_the_cite_key():
    base, sent = edited(title="Новое название")
    assert "citation-key" in cards.home(base)
    assert cards.home_lost(base, sent) == [n for n in cards.home(base) if n != "citation-key"]
    assert cards.home_lost(card(**{"citation-key": "sp20"}), sent) == [] and cards.home_lost(None, sent) == []


def test_a_copy_writes_its_own_fields_into_a_text_of_the_server_and_can_take_them_off():
    base, sent = edited(title="Новое название")
    there = {**sent, "bib": {**sent["bib"], "citation-key": "sp20", "note": "заметка сервера"}}
    names = [n for n in cards.home(base) if n != "citation-key"]
    here = cards.with_own(base, there, names)
    assert here["bib"] == {**base["bib"], "title": "Новое название", "note": "заметка сервера"}
    assert here["bib_en"] == base["bib_en"] and here["bib_by"] == {**sent["bib_by"], "abstract": PERSON}
    assert outgoing.wire(here)[0] == outgoing.wire(there)[0]
    assert cards.without(here, [n for n in names if n != "note"]) == there
    assert cards.with_own(base, there, []) == there == cards.without(there, [])


def test_an_edit_the_server_took_is_saved_even_when_the_note_about_it_fails():
    class Gone:
        def execute(self, *_):
            raise psycopg.OperationalError("the connection is closed")
    record = str(uuid7())
    sync.own_home_saved(Gone(), [record], {"records": [{"record_id": record, "revision_id": str(uuid7())}]})


# --- П4.7: название полученной карточки ---

def test_p4_7_a_received_card_with_a_label_against_its_rule_gets_an_info_and_is_not_changed(kb, store, docs):
    body = {**card(), "label": {"ru": "Нагрузки"}, "ref": "@c"}
    result = check.submit(kb, store, docs, [Proposal("atom", body)], agent=PERSON, received=True)
    assert result.state == "approved", result.report["issues"]
    assert [i["code"] for i in result.report["issues"] if i["severity"] == "info"] == ["card_label_differs"]
    stored = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s",
                        (result.records[0]["record_id"],)).fetchone()[0]
    assert stored["label"] == {"ru": "Нагрузки"}


# --- П10.19: роль ревизии ---

def test_p10_19_the_service_gives_the_role_by_the_origins_of_the_changed_fields(kb):
    first = records.commit(kb, [Item("atom", card())], agent=PERSON).revisions[0]
    assert cards.origin(kb, first.revision_id) == "author"

    def edit(agent, bib, by):
        # роли в теле нет: её даёт служба по происхождению изменённых полей, а не автор пакета
        body = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (first.record_id,)).fetchone()[0]
        payload = {**body, "bib": {**body["bib"], **bib}, "bib_by": {**body["bib_by"], **by}}
        return records.commit(kb, [Item("atom", payload, first.record_id)], agent=agent).revisions[0].revision_id

    assert cards.origin(kb, edit("model:bot", {"publisher": "Минстрой"}, {"publisher": "agent"})) == "agent"
    assert cards.origin(kb, edit(PERSON, {"issued": {"date-parts": [[2016]]}}, {"issued": "zotero"})) == "sender"
    assert cards.origin(kb, edit(PERSON, {"page": "1-96"}, {"page": "file"})) == "sender"
    assert cards.origin(kb, edit(PERSON, {"status": "действует"}, {"status": PERSON})) == "author"


def test_an_edit_of_a_cloud_card_names_the_fields_its_wire_form_would_cut():
    """cards-page-2: api.submit refuses such an edit on the forward road instead of dropping the fields."""
    before = card()
    typed = card(note="моя заметка", URL="https://example.org/doc?id=5", publisher="Минстрой")
    assert cards.cut(typed, before) == ["note", "URL"]
    assert cards.cut(card(URL="https://example.org/doc"), before) == []
    assert cards.cut(card(note="была"), card(note="была")) == []          # already in the body: nothing new is lost
    assert cards.cut({"kind": "fact", "label": {"ru": "x"}, "bib": {"note": "x"}}, None) == []
