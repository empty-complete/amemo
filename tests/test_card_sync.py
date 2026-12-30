"""Карточки в облачном кристалле (литература, lit-32; 10.8, 10.9): сравнение в виде для отправки — без базы; пара
по ключам — на базе (CI). П10.15, П10.16."""
import uuid

import pytest

from amemo import card_sync

BIB = {"type": "article-journal", "title": "Wind loads on facades", "DOI": "10.1234/wind.2020.1",
       "issued": {"date-parts": [[2020]]}, "language": "en"}


def card(bib=None, **rest) -> dict:
    return {"kind": "document", "label": {"en": "Wind"}, "bib": dict(bib or BIB), **rest}


def test_p10_16_origins_a_label_and_a_home_field_are_no_difference():
    own = card({**BIB, "abstract": "home only", "note": "mine"}, bib_by={"title": "zotero", "DOI": "person:ann"},
               label={"en": "wind-2020"})
    cloud = card(bib_by={"title": "person:bob"})
    assert card_sync.same(own, cloud)
    assert card_sync.classify(None, own, cloud) == "same"


def test_one_side_moved_is_changed_or_newer_and_never_a_question():
    base = card()
    moved = card({**BIB, "volume": "12"})
    assert card_sync.classify(base, moved, base) == "changed"
    assert card_sync.classify(base, base, moved) == "newer"
    assert card_sync.classify(None, moved, base) == "changed"
    assert card_sync.counts([(base, moved, base)] * 300 + [(base, base, moved)] * 12) == {
        "changed": 300, "newer": 12, "clash": 0}


def test_both_sides_merge_by_fields_and_only_the_same_field_is_to_look_at():
    base = card()
    own = card({**BIB, "volume": "12"})
    cloud = card({**BIB, "page": "1-10", "language": None})
    cloud["bib"].pop("language")
    assert card_sync.classify(base, own, cloud) == "changed"
    body = card_sync.merged(base, own, cloud)
    assert body["bib"]["volume"] == "12" and body["bib"]["page"] == "1-10" and "language" not in body["bib"]
    other = card({**BIB, "volume": "13"})
    assert card_sync.classify(base, own, other) == "clash"
    assert card_sync.classify(base, own, card({**BIB, "volume": "12"})) == "same"


pytest_plugins = ["test_service_write", "test_team_service", "sync_support", "test_text_signatures"]


HOME = {"abstract": "at home", "note": "mine", "keyword": "wind", "accessed": {"date-parts": [[2026, 1, 2]]},
        "citation-key": "wind2020", "URL": "http://intranet.local/wind"}


def test_export_lists_0_taking_the_cloud_card_keeps_the_home_fields_of_the_own_card(kb):
    from amemo import cards
    from amemo.versions import actions
    from versions_support import cloud_crystal, cloud_edit, head, twin, write
    lab = cloud_crystal(kb)
    mine = write(kb, card({**BIB, **HOME}))
    sent = cards.wire(head(kb, mine)[2])
    cloud = twin(kb, mine, lab, sent)
    rev = cloud_edit(kb, cloud, {"bib": {**sent["bib"], "title": "Wind loads on glass facades"}})
    actions.take(kb, f"atm:{mine}", {"revision": str(rev), "head": str(head(kb, mine)[0])}, agent="person:ann")
    bib = head(kb, mine)[2]["bib"]
    assert bib["title"] == "Wind loads on glass facades"
    assert {k: bib.get(k) for k in HOME} == HOME


def _write(kb, store, docs, bib, crystal=None):
    """Карточка человека; в кристалл crystal она пишется сразу: встреча lit-21 идёт только внутри одного кристалла."""
    from amemo import check
    from amemo.check import Proposal
    from test_service_write import PERSON
    result = check.submit(kb, store, docs, [Proposal("atom", {"ref": "@c", "kind": "document", "label": {"en": "x"},
                                                              "bib": bib})], agent=PERSON, crystal=crystal)
    assert result.state == "approved", result.report["issues"]
    return uuid.UUID(str(result.records[0]["record_id"]))


@pytest.fixture
def cloud_crystal(kb):
    from amemo import crystals
    return uuid.UUID(str(crystals.create(kb, "Облако", agent="person:ann")["id"]))


def test_p10_15_the_same_work_from_two_computers_becomes_one_pair(kb, store, docs, cloud_crystal):
    mine = _write(kb, store, docs, BIB)
    # a title written a little otherwise still agrees (card_pairs.TITLE_AGREE, 90): the same work by its DOI
    theirs = _write(kb, store, docs, {**BIB, "title": "Wind loads on the facades"}, crystal=cloud_crystal)
    other = _write(kb, store, docs, {**BIB, "DOI": "10.1234/other", "title": "Snow"}, crystal=cloud_crystal)
    assert card_sync.find(kb, cloud_crystal, mine) == theirs
    assert card_sync.meet(kb, cloud_crystal, mine) == theirs
    assert card_sync.meet(kb, cloud_crystal, mine) == theirs                  # once
    assert kb.execute("SELECT count(*) FROM version_pair WHERE mine = %s", (mine,)).fetchone()[0] == 1
    from amemo.sync_ids import held
    assert mine in held(kb, cloud_crystal, [mine])
    assert other != theirs


def test_a_colleagues_file_of_a_work_i_have_a_card_of_stays_in_the_list(kb, store, docs):
    """My card has no file, the cloud card of the same work has a PDF: hidden behind mine, no list showed the PDF."""
    from amemo import document_list, objects, visibility
    from versions_support import cloud_crystal, twin, write
    lab = cloud_crystal(kb)
    file = docs / "wind.pdf"
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_bytes(b"%PDF-1.4 wind loads")
    version = objects.store_file(kb, store, file, "wind.pdf", agent="person:bob")
    held = {"sources": [{"object": f"obj:{version.object_id}", "object_version": version.n, "digest": version.digest}]}
    mine = write(kb, card())
    theirs = twin(kb, mine, lab, card(**held))

    def listed() -> dict:
        with visibility.using([r[0] for r in kb.execute("SELECT id FROM crystal")]):
            return {r["card"]: r["object"] for r in document_list.rows(kb, store, limit=200)["items"]}
    assert listed() == {str(mine): None, str(theirs): str(version.object_id)}
    write(kb, card(**held), record_id=mine)                  # «Ещё файл»: the own card holds the same bytes now
    assert listed() == {str(mine): str(version.object_id)}


def test_export_lists_5_a_private_own_card_is_neither_counted_sent_nor_met(kb, store, docs, cloud_crystal):
    from versions_support import twin, write
    private = {"scope": {"visibility": "private"}}
    mine = write(kb, card({**BIB, "volume": "12"}, **private))
    twin(kb, mine, cloud_crystal, card())
    assert card_sync.rows(kb, cloud_crystal) == []
    theirs = _write(kb, store, docs, {**BIB, "DOI": "10.1234/snow", "title": "Snow"}, crystal=cloud_crystal)
    closed = write(kb, card({**BIB, "DOI": "10.1234/snow", "title": "Snow"}, **private))
    assert card_sync.find(kb, cloud_crystal, closed) == theirs
    assert card_sync.meet(kb, cloud_crystal, closed) is None


def test_export_lists_6_the_summary_names_the_cards_to_look_at(kb):
    from amemo.versions import store
    from versions_support import cloud_crystal, twin, write
    lab = cloud_crystal(kb)
    mine = write(kb, card({**BIB, "volume": "12"}))
    twin(kb, mine, lab, card({**BIB, "volume": "13"}))
    documents = store.summary(kb, lab, agent="person:ann")["documents"]
    assert documents["look"] == 1
    assert documents["look_cards"] == [{"ref": f"atm:{mine}", "label": "Wind"}]


def _published(kb, body):
    """My card, its cloud card with the same text and the silent answer «same» of the publication."""
    from versions_support import cloud_crystal, twin, write
    lab = cloud_crystal(kb)
    mine = write(kb, body)
    cloud = twin(kb, mine, lab)
    pair = kb.execute("SELECT id FROM version_pair WHERE mine = %s", (mine,)).fetchone()[0]
    card_sync.shared(kb, pair, card_sync._cloud_head(kb, cloud))
    return lab, mine, cloud


def test_summary_counts_shared_records_separately_from_equal_and_changed_cards(kb):
    from amemo.versions import actions, store
    from versions_support import cloud_edit, my_edit, twin, write

    lab, changed, _ = _published(kb, card())
    my_edit(kb, changed, {"bib": {**BIB, "volume": "12"}})
    equal = write(kb, card({**BIB, "title": "Snow", "DOI": "10.1234/snow"}))
    twin(kb, equal, lab)
    waiting = write(kb, card({**BIB, "title": "Ice", "DOI": "10.1234/ice"}))
    store.make_pair(kb, waiting, lab, waiting, None, "publish")  # no cloud row to count or subtract
    cards = store.summary(kb, lab)
    assert cards["total"] == cards["shared"] == 0 and not any(cards["counts"].values())
    assert cards["documents"] == {"changed": 1, "newer": 0, "look": 0}
    plain, rest = store.crystal_pairs_split(kb, lab)
    assert plain == 0 and {p.mine for p in rest} == {changed, waiting}

    # A document without bib is a regular library record. Only the note needs an update.
    twin(kb, write(kb, {"kind": "document", "label": {"ru": "План работ"}}), lab)
    note = write(kb, {"kind": "note", "label": {"ru": "Ветер"}, "summary_plain": {"ru": "Штиль"}, "basis": "author"})
    cloud_edit(kb, twin(kb, note, lab), {"summary_plain": {"ru": "Сильный ветер"}})
    mixed = store.summary(kb, lab)
    assert mixed["total"] == mixed["shared"] == 2
    assert {row: n for row, n in mixed["counts"].items() if n} == {"same": 1, "newer": 1}
    assert mixed["documents"] == cards["documents"]
    assert set(store.shown(kb, lab, mixed["stamp"]).heads) == {str(store.pairs_of(kb, note)[0].id)}

    actions.different(kb, f"atm:{note}", {"crystal": str(lab)}, agent="person:ann")
    apart = store.summary(kb, lab)
    assert (apart["total"], apart["shared"]) == (2, 1)
    assert store.shown(kb, lab, apart["stamp"]).heads == {}


@pytest.mark.parametrize("cloud_card", [False, True])
def test_a_document_card_on_either_side_is_not_a_shared_library_record(kb, cloud_card):
    from amemo.versions import store
    from versions_support import cloud_crystal, twin, write

    lab = cloud_crystal(kb)
    document = {"kind": "document", "label": {"en": "Wind"}}
    mine = write(kb, document if cloud_card else card())
    twin(kb, mine, lab, card() if cloud_card else document)
    summary = store.summary(kb, lab)
    assert summary["total"] == (0 if cloud_card else 1)
    assert summary["shared"] == summary["counts"]["same"] == 0
    assert store.shown(kb, lab, summary["stamp"]).heads == {}


def test_the_preview_of_sending_a_version_takes_no_home_field_of_the_cloud_card_for_a_removal(kb):
    """The cloud card has an abstract, my version leaves without one: a server with card_home keeps it, so it is
    neither a place to decide nor a change of the main text."""
    from amemo import sync
    from amemo.versions import actions
    from versions_support import cloud_edit, my_edit
    lab, mine, cloud = _published(kb, card({**BIB, "abstract": "theirs"}))
    cloud_edit(kb, cloud, {"bib": {**BIB, "abstract": "theirs, longer"}})
    my_edit(kb, mine, {"bib": {**BIB, "volume": "12"}})
    sync.remember_features(kb, lab, {"features": ["propose", "card_home"]})
    seen = actions.send_preview(kb, f"atm:{mine}", {"crystal": str(lab)}, agent="person:ann")
    assert (seen["blocked"], seen["places"]) == ("offline", 0)              # no server here: nothing else stops it
    [change] = [c for c in seen["changes"] if c["field"] == "bib"]
    assert "theirs, longer" in change["from"] and "theirs, longer" in change["to"] and '"12"' in change["to"]


@pytest.mark.parametrize("theirs", ["13", None])
def test_keys_cards_0_a_text_both_sides_reached_without_an_answer_is_common(kb, theirs):
    """Both cards got volume 12 separately (the same look-up, or the answer to «Отправить» was lost), then the
    colleague put the old text back (None) or wrote 13: the base was the published text, so my 12 read as a change."""
    from versions_support import cloud_edit, my_edit
    lab, mine, cloud = _published(kb, card())
    my_edit(kb, mine, {"bib": {**BIB, "volume": "12"}})
    cloud_edit(kb, cloud, {"bib": {**BIB, "volume": "12"}})
    cloud_edit(kb, cloud, {"bib": {**BIB, **({"volume": theirs} if theirs else {})}})
    assert [r["what"] for r in card_sync.rows(kb, lab)] == ["newer"]
    assert card_sync.summary(kb, lab)["changed"] == 0


def test_keys_cards_2_a_card_kept_against_the_cloud_text_is_neither_sent_nor_updated(kb):
    """«Оставить мою» made the colleague's text the base, so my older value read as my change and «Отправить» would
    have sent it over the correction."""
    from amemo.versions import actions
    from versions_support import cloud_edit, head, my_edit
    lab, mine, cloud = _published(kb, card())
    cloud_edit(kb, cloud, {"bib": {**BIB, "volume": "13"}})
    assert card_sync.summary(kb, lab)["newer"] == 1
    actions.keep(kb, f"atm:{mine}", {"with": str(head(kb, cloud)[0])}, agent="person:ann")
    assert [r["what"] for r in card_sync.rows(kb, lab)] == ["kept"]
    assert {k: card_sync.summary(kb, lab)[k] for k in ("changed", "newer", "look")} == {
        "changed": 0, "newer": 0, "look": 0}
    my_edit(kb, mine, {"bib": {**BIB, "page": "1-10"}})
    # an own edit is counted again, but the volume refused stays a question: «Отправить» would bring it home
    assert {k: card_sync.summary(kb, lab)[k] for k in ("changed", "newer", "look")} == {
        "changed": 0, "newer": 0, "look": 1}


def test_read10_exchange_cards_2_a_colleague_edit_after_keep_does_not_bring_the_refused_value_home(kb):
    """After «Оставить мою» the colleague changed another field: «Обновить» took the refused volume with it."""
    from amemo.versions import actions
    from versions_support import cloud_edit, head
    lab, mine, cloud = _published(kb, card())
    cloud_edit(kb, cloud, {"bib": {**BIB, "volume": "13"}})
    actions.keep(kb, f"atm:{mine}", {"with": str(head(kb, cloud)[0])}, agent="person:ann")
    cloud_edit(kb, cloud, {"bib": {**BIB, "volume": "13", "page": "1-10"}})
    assert [r["what"] for r in card_sync.rows(kb, lab)] == ["clash"]


# --- два компьютера и облачный кристалл (CI: сервер и два участника) ---

def _card_and_note(member, title="Wind loads on facades"):
    """Своя карточка работы BIB с файлом и запись, которая цитирует файл: edition записи — эта карточка."""
    from test_cards_publish import file_of
    from test_service_write import QUOTE, fact
    version = file_of(member)
    own = {"object": version.ref, "object_version": version.n, "digest": version.digest}
    card = member.write({"kind": "document", "label": {"en": title},
                         "bib": {**BIB, "title": title, "abstract": "at home"}, "sources": [own]},
                        crystal=member.personal)["records"][0]["record_id"]
    quote = fact(sources=[{**own, "selectors": [{"type": "heading", "value": "Кронштейн"}], "quote": QUOTE}])
    note = member.write(quote, crystal=member.personal)["records"][0]["record_id"]
    return uuid.UUID(str(card)), uuid.UUID(str(note))


def _cards_of_work(server) -> list:
    return [r[0] for r in server.execute("SELECT DISTINCT k.atom_id FROM card_key k JOIN atom a ON a.id = k.atom_id "
                                         "WHERE k.kind = 'doi' AND k.value = %s AND a.status <> 'deprecated'",
                                         ("10.1234/wind.2020.1",)).fetchall()]


def test_p10_15_the_second_computer_sends_a_card_already_there_and_gets_one_card(two):
    from sync_support import publish
    from amemo import sync
    a, b, server = two["a"], two["b"], two["server"]
    _, note_a = _card_and_note(a)
    publish(a, [note_a])
    a.exchange()
    card_b, note_b = _card_and_note(b, "Wind loads on the facades")
    b.exchange()
    preview = sync.publish_preview(b.conn, b.name, [f"atm:{note_b}"])
    assert [d["ref"] for d in preview["already_there"]] == [f"atm:{card_b}"] and preview["documents"] == []
    done = publish(b, [note_b])
    assert done["documents"] == []                          # no copy: the pair with the card there
    b.exchange()
    [cloud] = _cards_of_work(server)
    there = server.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (note_b,)).fetchone()[0]
    assert there["sources"][0]["edition"] == f"atm:{cloud}"
    # the own card stays whole at home
    home = b.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (card_b,)).fetchone()[0]
    assert home["bib"]["abstract"] == "at home" and home["bib"]["title"] == "Wind loads on the facades"


def test_a_link_to_a_card_the_crystal_has_already_is_not_promised_to_stay_home(two):
    """read-11: publish pairs the card with the one there, so the link leaves; the window said it stays."""
    from sync_support import doc, publish
    from amemo import sync
    a, b, server = two["a"], two["b"], two["server"]
    _, note_a = _card_and_note(a)
    publish(a, [note_a])
    a.exchange()
    card_b, _ = _card_and_note(b, "Wind loads on the facades")
    b.exchange()
    note = b.write(doc("Смотри статью", ref="@y"), links=[{"rel": "see_also", "src": "@y", "dst": f"atm:{card_b}"}],
                   crystal=b.personal)["records"][0]["record_id"]
    preview = sync.publish_preview(b.conn, b.name, [f"atm:{note}"])
    assert [d["ref"] for d in preview["already_there"]] == [f"atm:{card_b}"] and preview["home_links"] == []
    publish(b, [uuid.UUID(str(note))])
    b.exchange()
    assert sync.links_home(b.conn, b.crystal) == set()
    assert server.execute("SELECT count(*) FROM link WHERE src_atom = %s", (note,)).fetchone()[0] == 1


def test_p10_15_card_exists_pairs_the_card_and_sends_the_unit_again_not_a_refusal(two):
    """Both publish before either exchanged: the server answers the second card_exists, the second computer pairs
    its card with the first and its record arrives citing that card; nothing is refused."""
    from sync_support import publish
    a, b, server = two["a"], two["b"], two["server"]
    card_a, note_a = _card_and_note(a)
    card_b, note_b = _card_and_note(b)
    publish(a, [note_a])
    [copy_b] = [c[4:] for c in publish(b, [note_b])["documents"]]
    a.exchange()
    b.exchange()
    [cloud] = _cards_of_work(server)
    there = server.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (note_b,)).fetchone()[0]
    assert there["sources"][0]["edition"] == f"atm:{cloud}"
    assert b.conn.execute("SELECT count(*) FROM sync_outbox WHERE state = 'rejected'").fetchone()[0] == 0
    pair = b.conn.execute("SELECT c.crystal = p.crystal, coalesce(c.origin, c.id) FROM version_pair p "
                          "JOIN atom c ON c.id = p.cloud WHERE p.mine = %s", (card_b,)).fetchone()
    assert pair == (True, cloud)
    assert b.conn.execute("SELECT status FROM atom WHERE id = %s", (copy_b,)).fetchone()[0] == "deprecated"


def test_read10_exchange_cards_0_the_record_waiting_with_its_card_leaves_after_it_once_the_pull_brought_it(two):
    """B has read the server before (cursor above 0), so its exchange pushes before it pulls: the card waits, and in
    the second push of the same exchange it still goes before the record that cites it."""
    from sync_support import doc, publish
    a, b, server = two["a"], two["b"], two["server"]
    a.write(doc("Записано раньше"))
    a.exchange()
    b.exchange()
    assert b.conn.execute("SELECT cursor FROM remote WHERE name = %s", (b.name,)).fetchone()[0] > 0
    _, note_a = _card_and_note(a)
    card_b, note_b = _card_and_note(b)
    publish(a, [note_a])
    publish(b, [note_b])
    a.exchange()
    b.exchange()
    assert b.conn.execute("SELECT count(*) FROM sync_outbox WHERE state = 'rejected'").fetchone()[0] == 0
    [cloud] = _cards_of_work(server)
    there = server.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (note_b,)).fetchone()[0]
    assert there["sources"][0]["edition"] == f"atm:{cloud}"


def test_export_lists_2_a_card_written_in_the_cloud_crystal_beside_one_there_is_refused_not_looped(two):
    """No own card at home: the unit cannot pair and resend, so it is refused once with the id of the card there."""
    from sync_support import publish
    a, b, server = two["a"], two["b"], two["server"]
    _, note_a = _card_and_note(a)
    publish(a, [note_a])
    a.exchange()
    b.exchange()
    copy = uuid.UUID(str(b.write(card(label={"en": "Wind loads on facades"}))["records"][0]["record_id"]))
    b.exchange()
    named = b.conn.execute("SELECT k.atom_id FROM card_key k JOIN atom a ON a.id = k.atom_id WHERE k.kind = 'doi' "
                           "AND k.value = %s AND a.crystal = %s AND a.id <> %s",
                           ("10.1234/wind.2020.1", b.crystal, copy)).fetchone()[0]
    units = b.conn.execute("SELECT state, reason FROM sync_outbox WHERE %s = ANY(records)", (copy,)).fetchall()
    assert [u[0] for u in units] == ["rejected"]
    [issue] = units[0][1]["issues"]
    assert issue["code"] == "card_exists" and f"atm:{named}" in issue["message"]
    b.exchange()
    assert b.conn.execute("SELECT count(*) FROM sync_outbox WHERE %s = ANY(records)", (copy,)).fetchone()[0] == 1
    assert len(_cards_of_work(server)) == 1


def test_p10_16_a_changed_card_is_one_line_one_click_and_the_other_member_updates_by_one_click(two):
    from sync_support import publish
    from amemo import records
    from amemo.versions import actions, store
    a, b, server = two["a"], two["b"], two["server"]
    card_a, note_a = _card_and_note(a)
    publish(a, [note_a])
    a.exchange()
    card_b, note_b = _card_and_note(b)
    b.exchange()
    publish(b, [note_b])
    b.exchange()
    body = a.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (card_a,)).fetchone()[0]
    records.commit(a.conn, [records.Item("atom", {**body, "bib": {**body["bib"], "volume": "12"}}, card_a)],
                   agent="model:zotero")                   # a machine changed it (Zotero «Обновить»)
    cloud_id = a.conn.execute("SELECT crystal FROM remote WHERE name = %s", (a.name,)).fetchone()[0]
    seen = store.summary(a.conn, cloud_id, agent=a.agent)
    assert seen["documents"] == {"changed": 1, "newer": 0, "look": 0}
    assert seen["counts"]["look"] == 0                      # no question, no line of records
    run = actions.crystal_apply(a.conn, cloud_id, {"action": "send_cards"}, agent=a.agent, objects=a.store)
    assert run["done"] == 1
    [cloud] = _cards_of_work(server)
    assert server.execute("SELECT payload->'bib'->>'volume' FROM atom_current WHERE atom_id = %s",
                          (cloud,)).fetchone()[0] == "12"
    b.exchange()
    b_cloud = b.conn.execute("SELECT crystal FROM remote WHERE name = %s", (b.name,)).fetchone()[0]
    assert store.summary(b.conn, b_cloud, agent=b.agent)["documents"] == {"changed": 0, "newer": 1, "look": 0}
    actions.crystal_apply(b.conn, b_cloud, {"action": "update_cards"}, agent=b.agent, objects=b.store)
    home = b.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (card_b,)).fetchone()[0]
    assert home["bib"]["volume"] == "12" and home["bib"]["abstract"] == "at home"
    assert store.summary(b.conn, b_cloud, agent=b.agent)["documents"] == {"changed": 0, "newer": 0, "look": 0}


def test_documents_pages_0_a_colleague_putting_an_earlier_value_back_is_newer_not_overwritten(two):
    """The base was the newest cloud text equal to ANY text my card ever had: a value put back read as my change."""
    from sync_support import publish
    from amemo.versions import actions, store
    a, b = two["a"], two["b"]
    card_a, note_a = _card_and_note(a)
    publish(a, [note_a])
    a.exchange()
    card_b, note_b = _card_and_note(b)
    b.exchange()
    publish(b, [note_b])
    b.exchange()
    _person_edit(a, card_a, volume="11")
    assert _send_cards(a)["done"] == 1
    _person_edit(a, card_a, volume="12")
    assert _send_cards(a)["done"] == 1
    b.exchange()
    b_cloud = b.conn.execute("SELECT crystal FROM remote WHERE name = %s", (b.name,)).fetchone()[0]
    actions.crystal_apply(b.conn, b_cloud, {"action": "update_cards"}, agent=b.agent, objects=b.store)
    _person_edit(b, card_b, volume="11")                     # the colleague puts the earlier value back
    assert _send_cards(b)["done"] == 1
    a.exchange()
    a_cloud = a.conn.execute("SELECT crystal FROM remote WHERE name = %s", (a.name,)).fetchone()[0]
    assert store.summary(a.conn, a_cloud, agent=a.agent)["documents"] == {"changed": 0, "newer": 1, "look": 0}
    assert _send_cards(a)["done"] == 0


def test_documents_pages_2_one_card_the_server_refuses_does_not_hold_back_the_others(two):
    """A colleague changed one of two cards since my last exchange: the unit was refused whole, «Отправлено: 0»."""
    from sync_support import publish
    from test_service_write import QUOTE, fact
    from amemo import objects
    a, b, server = two["a"], two["b"], two["server"]
    card_1, note_1 = _card_and_note(a)
    (a.docs / "Заметки" / "Снег.md").write_text(f"# Снег\n\n## Кронштейн\n\n{QUOTE}\n", encoding="utf-8")
    version = objects.ingest(a.conn, a.store, a.docs, "Заметки/Снег.md", agent=a.agent)
    own = {"object": version.ref, "object_version": version.n, "digest": version.digest}
    card_2 = uuid.UUID(str(a.write({"kind": "document", "label": {"en": "Snow loads on roofs"},
                                    "bib": {**BIB, "title": "Snow loads on roofs", "DOI": "10.1234/snow.2021.2"},
                                    "sources": [own]}, crystal=a.personal)["records"][0]["record_id"]))
    note_2 = a.write(fact(sources=[{**own, "selectors": [{"type": "heading", "value": "Кронштейн"}],
                                    "quote": QUOTE}]), crystal=a.personal)["records"][0]["record_id"]
    publish(a, [note_1, note_2])
    a.exchange()
    b.exchange()
    there, n = b.conn.execute("SELECT c.atom_id, c.n FROM card_key k JOIN atom x ON x.id = k.atom_id "
                              "JOIN atom_current c ON c.atom_id = k.atom_id WHERE k.kind = 'doi' AND k.value = %s "
                              "AND x.crystal = %s", ("10.1234/snow.2021.2", b.crystal)).fetchone()
    body = b.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (there,)).fetchone()[0]
    b.write(records=[(there, n, {k: v for k, v in {**body, "bib": {**body["bib"], "edition": "2"}}.items()
                                 if k != "bib_by"})])
    b.exchange()                                        # a has not read the colleague's change yet
    _person_edit(a, card_1, volume="7")
    _person_edit(a, card_2, volume="7")
    run = _send_cards(a)
    assert (run["done"], run["skipped"]) == (1, 1)
    [cloud_1] = _cards_of_work(server)
    assert server.execute("SELECT payload->'bib'->>'volume' FROM atom_current WHERE atom_id = %s",
                          (cloud_1,)).fetchone()[0] == "7"


def test_read10_exchange_cards_1_a_quote_written_into_the_cloud_crystal_after_a_join_cites_the_cloud_card(two):
    """A published card joined into another own card: the file's holder is that card now, and a new quote written
    straight into the cloud crystal names the cloud card of the joined one, not a record outside the crystal."""
    from sync_support import publish
    from test_cards_publish import file_of
    from test_service_write import QUOTE, fact
    from amemo import merges
    a = two["a"]
    card_1, note = _card_and_note(a)
    publish(a, [note])
    a.exchange()
    cloud = a.conn.execute("SELECT p.cloud FROM version_pair p WHERE p.mine = %s AND p.crystal = %s",
                           (card_1, a.crystal)).fetchone()[0]
    card_2 = a.write({"kind": "document", "label": {"ru": "Ветровые нагрузки"},     # no common key: no join by itself
                      "bib": {"type": "book", "title": "Ветровые нагрузки"}}, crystal=a.personal)["records"][0]["record_id"]
    pa, pb = (a.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (x,)).fetchone()[0]
              for x in (card_2, card_1))
    conflicts = merges.plan(pa, pb, f"atm:{card_2}", f"atm:{card_1}")["conflicts"]
    merges.merge(a.conn, card_2, card_1, agent=a.agent, choices={c["field"]: "survivor" for c in conflicts})
    version = file_of(a)
    own = {"object": version.ref, "object_version": version.n, "digest": version.digest}
    done = a.write(fact(sources=[{**own, "selectors": [{"type": "heading", "value": "Кронштейн"}], "quote": QUOTE}]))
    body = a.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s",
                          (done["records"][0]["record_id"],)).fetchone()[0]
    assert body["sources"][0]["edition"] == f"atm:{cloud}"


def _person_edit(member, card_id, **bib):
    from amemo import records
    body = member.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (card_id,)).fetchone()[0]
    records.commit(member.conn, [records.Item("atom", {**body, "bib": {**body["bib"], **bib}}, card_id)],
                   agent=member.agent)


def _send_cards(member):
    from amemo.versions import actions
    crystal = member.conn.execute("SELECT crystal FROM remote WHERE name = %s", (member.name,)).fetchone()[0]
    return actions.crystal_apply(member.conn, crystal, {"action": "send_cards"}, agent=member.agent,
                                 objects=member.store)


def test_export_lists_1_cards_sent_by_send_are_signed_and_stay_mine(signing):
    from amemo import text_signatures
    from sync_support import publish
    a, server = signing["a"], signing["server"]
    card_a, note_a = _card_and_note(a)
    publish(a, [note_a])
    a.exchange()
    _person_edit(a, card_a, volume="12")
    assert _send_cards(a)["done"] == 1
    [cloud] = _cards_of_work(server)
    there = server.execute("SELECT id FROM atom_current WHERE atom_id = %s", (cloud,)).fetchone()[0]
    assert [r[0] for r in server.execute("SELECT role FROM revision_signature WHERE revision = %s",
                                         (there,)).fetchall()] not in ([], ["none"])
    here = a.conn.execute("SELECT c.id FROM version_pair p JOIN atom_current c ON c.atom_id = p.cloud "
                          "WHERE p.mine = %s", (card_a,)).fetchone()[0]
    assert a.conn.execute("SELECT payload->'bib'->>'volume' FROM atom_revision WHERE id = %s",
                          (here,)).fetchone()[0] == "12"
    assert not a.conn.execute("SELECT 1 FROM revision_signature WHERE revision = %s AND role = 'none'",
                              (here,)).fetchone()
    assert text_signatures.check(a.conn, here) is None


def test_export_lists_4_send_gives_the_cloud_card_its_new_name_and_keeps_checked(two):
    from sync_support import publish
    a, server = two["a"], two["server"]
    card_a, note_a = _card_and_note(a)
    a.conn.execute("UPDATE atom SET status = 'verified' WHERE id = %s", (card_a,))
    publish(a, [note_a])
    a.exchange()
    _person_edit(a, card_a, title="Wind loads on glass facades")
    a.conn.execute("UPDATE atom SET status = 'verified' WHERE id = %s", (card_a,))
    assert _send_cards(a)["done"] == 1
    [cloud] = _cards_of_work(server)
    label, status = server.execute("SELECT c.payload->'label', a.status FROM atom a JOIN atom_current c "
                                   "ON c.atom_id = a.id WHERE a.id = %s", (cloud,)).fetchone()
    assert label == {"en": "Wind loads on glass facades"} and status == "verified"


def test_cards_programs_1_a_merge_with_an_unchecked_cloud_field_leaves_as_a_draft_and_unsigned(signing):
    """B changed a field of the cloud card without «Верно», A changed another field of a checked own card: «Отправить»
    sent the merge as checked and signed, so B's value became «Проверено» for all and in A's own card."""
    from sync_support import publish
    a, b, server = signing["a"], signing["b"], signing["server"]
    card_a, note_a = _card_and_note(a)
    publish(a, [note_a])
    a.exchange()
    b.exchange()
    [cloud] = _cards_of_work(server)
    copy, n, body = b.conn.execute("SELECT a.id, c.n, c.payload FROM atom a JOIN atom_current c ON c.atom_id = a.id "
                                   "WHERE a.crystal = %s AND coalesce(a.origin, a.id) = %s",
                                   (b.crystal, cloud)).fetchone()
    b.write(records=[(copy, n, {k: v for k, v in body.items() if k != "bib_by"} | {"bib": {**body["bib"],
                                                                                         "page": "12-20"}})])
    b.exchange()
    assert server.execute("SELECT status FROM atom WHERE id = %s", (cloud,)).fetchone()[0] != "verified"
    a.exchange()
    _person_edit(a, card_a, title="Wind loads on glass facades")
    a.conn.execute("UPDATE atom SET status = 'verified' WHERE id = %s", (card_a,))
    assert _send_cards(a)["done"] == 1
    there, status, page = server.execute("SELECT c.id, a.status, c.payload->'bib'->>'page' FROM atom a "
                                         "JOIN atom_current c ON c.atom_id = a.id WHERE a.id = %s",
                                         (cloud,)).fetchone()
    assert (status, page) == ("auto_verified", "12-20")
    assert server.execute("SELECT count(*) FROM revision_signature WHERE revision = %s", (there,)).fetchone()[0] == 0
    home = a.conn.execute("SELECT a.status, c.payload->'bib'->>'page' FROM atom a JOIN atom_current c "
                          "ON c.atom_id = a.id WHERE a.id = %s", (card_a,)).fetchone()
    assert home == ("auto_verified", "12-20")


def test_p10_28_a_document_goes_only_with_its_tick_which_is_off(two):
    """lit-31: the preview names the cited file with send false; the record leaves without the bytes; the tick on
    sends them. An older server would get the file as before (file_choice asks files_optional)."""
    from sync_support import publish
    from amemo import sync
    a, server = two["a"], two["server"]
    _, note = _card_and_note(a)
    preview = sync.publish_preview(a.conn, a.name, [f"atm:{note}"])
    files = [f for item in preview["outgoing"] for f in item["files"]]
    assert files and all(f["send"] is False for f in files) and preview["server_files"] is True
    publish(a, [note])
    a.exchange()
    digest = files[0]["digests"][0]
    assert server.execute("SELECT sent_by FROM sync_file WHERE digest = %s", (digest,)).fetchone() == (None,)


def test_documents_pages_2_the_records_a_refusal_names_are_read_as_the_push_reads_them():
    report = {"issues": [{"severity": "violation", "where": "items[1]", "code": "revision_stale"},
                         {"severity": "warning", "where": "", "code": "x"}]}
    assert card_sync._refused_at(report, 3) == {1}
    assert card_sync._refused_at({"issues": [{"severity": "violation", "where": "", "code": "cross_crystal"}]}, 3) \
        == set()
    assert card_sync._refused_at({"issues": [{"severity": "violation", "where": "items[5]"}]}, 3) == set()
