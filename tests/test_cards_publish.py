"""Карточка публикуется копией (литература 10.8; lit-14b; П10.30, П10.37). Тесты с базой идут только в CI."""
import inspect

from amemo import bundle, cards, crystals, folders, outgoing, records, reference_list, sync
from sync_support import publish
from test_service_write import MD, QUOTE, fact

pytest_plugins = ["test_team_service", "sync_support"]

HOME = {"keyword": "ветер, снег", "accessed": {"date-parts": [[2026, 12, 1]]}, "URL": "http://192.168.1.10/sp20.pdf"}


def file_of(member):
    (member.docs / "Заметки").mkdir(parents=True, exist_ok=True)
    (member.docs / MD).write_text(f"# Узел\n\n## Кронштейн\n\n{QUOTE}\n", encoding="utf-8")
    from amemo import objects
    return objects.ingest(member.conn, member.store, member.docs, MD, agent=member.agent)


def own_card_and_fact(member):
    version = file_of(member)
    own = {"object": version.ref, "object_version": version.n, "digest": version.digest}
    card = member.write({"kind": "document", "label": {"ru": "СП 20.13330.2016 Нагрузки и воздействия"},
                         "bib": {"type": "standard", "number": "СП 20.13330.2016", "title": "Нагрузки и воздействия",
                                 **HOME}, "sources": [own]}, crystal=member.personal)["records"][0]["record_id"]
    quote = fact(sources=[{**own, "selectors": [{"type": "heading", "value": "Кронштейн"}], "quote": QUOTE}])
    note = member.write(quote, crystal=member.personal)["records"][0]["record_id"]
    body = member.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (note,)).fetchone()[0]
    assert body["sources"][0]["edition"] == f"atm:{card}"          # карточка держит цитату (задвижки нет)
    return str(card), str(note)


def test_p10_37_the_preview_names_the_card_and_exactly_the_fields_that_stay_at_home(two):
    a = two["a"]
    card, note = own_card_and_fact(a)
    preview = sync.publish_preview(a.conn, a.name, [f"atm:{note}"])
    [doc] = preview["documents"]
    assert doc["ref"] == f"atm:{card}" and doc["chain"] is False
    assert doc["stays"] == ["keyword", "accessed", "citation-key", "URL"]     # метку ставит служба, она тоже дома
    assert preview["missing"] == []                                  # карточка — не личная запись цепочки


def test_p10_30_the_record_leaves_with_a_copy_of_its_card_and_the_own_card_stays_whole(two):
    a, server = two["a"], two["server"]
    card, note = own_card_and_fact(a)
    done = publish(a, [note])
    [copy] = [c[4:] for c in done["documents"]]
    assert copy != card
    a.exchange()
    # дома: своя карточка в своём кристалле, с полями, что не уходят; пара found = publish
    home, payload = a.conn.execute("SELECT a.crystal, c.payload FROM atom a JOIN atom_current c ON c.atom_id = a.id "
                                   "WHERE a.id = %s", (card,)).fetchone()
    assert str(home) == str(a.personal) and payload["bib"]["keyword"] == HOME["keyword"]
    assert a.conn.execute("SELECT found FROM version_pair WHERE mine = %s", (card,)).fetchall() == [("publish",)]
    # на сервере: запись и копия, ссылка edition — на копию, поля дома не пришли
    there = server.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (note,)).fetchone()[0]
    assert there["sources"][0]["edition"] == f"atm:{copy}"
    cloud = server.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (copy,)).fetchone()[0]
    assert cloud["bib"]["title"] == "Нагрузки и воздействия" and not set(HOME) & set(cloud["bib"])
    # «Обновить» меняет свою карточку; облачная — только по «Отправить»
    records.commit(a.conn, [records.Item("atom", {**payload, "bib": {**payload["bib"], "title": "Нагрузки"}},
                                         uuid_of(card))], agent="person:alex")
    assert a.conn.execute("SELECT payload->'bib'->>'title' FROM atom_current WHERE atom_id = %s",
                          (copy,)).fetchone()[0] == "Нагрузки и воздействия"
    # второй кристалл — вторая копия и вторая пара; повтор в тот же кристалл ничего не добавляет
    second = crystals.create(a.conn, "Второй", agent="person:alex")["id"]
    other = cards.publish_copy(a.conn, second, card, agent="person:alex")
    assert other not in (uuid_of(card), uuid_of(copy))
    assert cards.publish_copy(a.conn, second, card, agent="person:alex") == other
    assert a.conn.execute("SELECT count(*) FROM version_pair WHERE mine = %s", (card,)).fetchone()[0] == 2


def in_documents(member, filter_="all"):
    """The cards of «Документы» as GET /documents reads them: {card: lies in a cloud crystal}."""
    from amemo import document_list, visibility
    every = [r[0] for r in member.conn.execute("SELECT id FROM crystal")]
    with visibility.using(every):
        items = document_list.rows(member.conn, member.store, filter_=filter_, limit=200)["items"]
    return {r["card"]: r["cloud"] for r in items if r["card"]}


def test_a_published_card_is_one_row_of_documents_and_a_cloud_card_is_no_draft(two):
    """The own card and its cloud copy stood as two rows, and an unchecked card of a colleague stayed in «Черновики»
    for good: «Верно» is not for it (5.7)."""
    a, b = two["a"], two["b"]
    card, note = own_card_and_fact(a)
    publish(a, [note])
    a.exchange()
    assert in_documents(a) == {card: False}
    assert [c["id"] for c in reference_list.collect(a.conn, all=True)] == [f"atm:{card}"]     # nor twice in a file
    b.exchange()
    copy, status = b.conn.execute("SELECT a.id, a.status FROM atom a JOIN remote rm ON rm.crystal = a.crystal "
                                  "WHERE a.kind = 'document'").fetchone()
    assert status != "verified"
    assert in_documents(b) == {str(copy): True} and in_documents(b, "drafts") == {}


def test_the_copy_of_the_card_leaves_before_the_record_that_cites_it(two):
    a = two["a"]
    card, note = own_card_and_fact(a)
    [copy] = [c[4:] for c in publish(a, [note])["documents"]]
    sync.queue_units(a.conn, sync.get(a.conn, a.name))
    order = [str(r) for (units,) in a.conn.execute("SELECT records FROM sync_outbox ORDER BY created_at, id")
             for r in units]
    assert order.index(copy) < order.index(note)
    a.exchange()
    assert a.conn.execute("SELECT count(*) FROM sync_outbox WHERE state = 'rejected'").fetchone()[0] == 0

def test_the_author_edits_a_published_record_that_cites_a_card(two):
    a, server = two["a"], two["server"]
    card, note = own_card_and_fact(a)
    [copy] = [c[4:] for c in publish(a, [note])["documents"]]
    a.exchange()
    current, n = a.conn.execute("SELECT payload, n FROM atom_current WHERE atom_id = %s", (note,)).fetchone()
    assert current["sources"][0]["edition"] == f"atm:{card}"           # дома ссылка — на свою карточку
    a.write(records=[(note, n, {**current, "label": {"ru": "Кронштейн, правка"}})])
    there = server.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (note,)).fetchone()[0]
    assert there["label"] == {"ru": "Кронштейн, правка"} and there["sources"][0]["edition"] == f"atm:{copy}"

def test_a_card_published_by_itself_leaves_as_a_copy_and_stays_at_home(two):
    a = two["a"]
    card, _ = own_card_and_fact(a)
    folders.move(a.conn, f"atm:{card}", "Нормы", agent=a.agent)
    preview = sync.publish_preview(a.conn, a.name, [f"atm:{card}"])
    assert [d["ref"] for d in preview["documents"]] == [f"atm:{card}"] and preview["records"] == []
    assert all("folder" not in i["removed"] for i in preview["outgoing"])      # it does not move, so it keeps its place
    [copy] = [c[4:] for c in publish(a, [card])["documents"]]
    assert copy != card
    home, folder, keyword = a.conn.execute(
        "SELECT a.crystal, a.folder, c.payload->'bib'->>'keyword' FROM atom a JOIN atom_current c "
        "ON c.atom_id = a.id WHERE a.id = %s", (card,)).fetchone()
    assert (str(home), folder, keyword) == (str(a.personal), "Нормы", HOME["keyword"])

def test_a_checked_card_with_the_words_of_a_program_leaves_as_the_person_who_marked_it(two):
    """The server takes «Верно» only from a person: under the name of the program the whole unit was refused."""
    a, server = two["a"], two["server"]
    card, _ = own_card_and_fact(a)
    records.set_status(a.conn, "atom", uuid_of(card), "verified", agent=a.agent)
    [copy] = [uuid_of(c[4:]) for c in publish(a, [card])["documents"]]
    body = a.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (copy,)).fetchone()[0]
    with sync.local_writes(a.conn, sync.get(a.conn, a.name)):       # accepted by the person before the exchange
        records.commit(a.conn, [records.Item("atom", {**body, "bib": {**body["bib"], "edition": "2"}}, copy,
                                             status="verified")], agent="model:claude")
    a.exchange()
    assert a.conn.execute("SELECT agent, state FROM sync_outbox WHERE %s = ANY(records)",
                          (copy,)).fetchall() == [(a.agent, "accepted")]
    assert server.execute("SELECT a.status, c.payload->'bib'->>'edition' FROM atom a JOIN atom_current c "
                          "ON c.atom_id = a.id WHERE a.id = %s", (copy,)).fetchone() == ("verified", "2")


def test_the_road_of_a_record_with_a_card_between_two_computers(two):
    """Автор публикует запись, что цитирует документ с карточкой, правит её; читатель видит запись и карточку; автор
    шлёт свою версию и отзывает её: у читателя запись и карточка прежние, отозванного текста нет."""
    from amemo import api
    from amemo.versions import actions

    a, b, server = two["a"], two["b"], two["server"]
    card, note = own_card_and_fact(a)
    [copy] = [c[4:] for c in publish(a, [note])["documents"]]
    a.exchange()
    current, n = a.conn.execute("SELECT payload, n FROM atom_current WHERE atom_id = %s", (note,)).fetchone()
    a.write(records=[(note, n, {**current, "label": {"ru": "Кронштейн, правка"}})])
    b.exchange()
    seen = b.conn.execute("SELECT payload FROM atom_current c JOIN atom x ON x.id = c.atom_id "
                          "WHERE coalesce(x.origin, x.id) = %s", (note,)).fetchone()[0]
    assert seen["label"] == {"ru": "Кронштейн, правка"} and seen["sources"][0]["edition"].endswith(copy)
    assert b.conn.execute("SELECT payload->'bib'->>'title' FROM atom_current c JOIN atom x ON x.id = c.atom_id "
                          "WHERE coalesce(x.origin, x.id) = %s", (copy,)).fetchone()[0] == "Нагрузки и воздействия"
    # своя версия: правка, отправка предложением, отзыв
    mine = actions.own(a.conn, f"atm:{note}", {}, agent=a.agent, objects=a.store)["ref"]
    body, m = a.conn.execute("SELECT payload, n FROM atom_current WHERE atom_id = %s", (mine[4:],)).fetchone()
    a.write(records=[(mine[4:], m, {**body, "label": {"ru": "Отозванная версия"}})], crystal=None)
    preview = actions.send_preview(a.conn, mine, {"crystal": str(a.crystal)}, agent=a.agent)
    assert preview["blocked"] is None, preview
    head = a.conn.execute("SELECT id FROM atom_current WHERE atom_id = %s", (mine[4:],)).fetchone()[0]
    sent = actions.send(a.conn, mine, {"crystal": str(a.crystal), "digest": preview["digest"], "head": str(head)},
                        agent=a.agent)
    assert sent["proposal"] is not None
    a.exchange()
    item = a.conn.execute("SELECT id FROM review_item WHERE record_id = %s AND state = 'queued' "
                          "AND details->>'proposal' = 'true'", (note,)).fetchone()[0]
    api.review_withdraw(a.conn, item, agent=a.agent, store=a.store)
    b.exchange()
    after = b.conn.execute("SELECT payload FROM atom_current c JOIN atom x ON x.id = c.atom_id "
                           "WHERE coalesce(x.origin, x.id) = %s", (note,)).fetchone()[0]
    assert after == seen and "Отозванная версия" not in str(server.execute(
        "SELECT payload FROM atom_current WHERE atom_id = %s", (note,)).fetchone()[0])

def test_no_lit_12b_gate_is_left():
    for module in (cards, outgoing, bundle):
        assert "lit-14b" not in inspect.getsource(module)
    assert not hasattr(cards, "CARD_HOLDS")


def uuid_of(text):
    import uuid
    return uuid.UUID(str(text))


def test_read5_pages2_a_published_copy_does_not_take_the_file_from_the_own_card(two):
    """read-5 pages-2: after publishing the file has two cards; the own one stays the holder of new quotes."""
    a = two["a"]
    card, _ = own_card_and_fact(a)
    second = crystals.create(a.conn, "Второй", agent="person:alex")["id"]
    copy = cards.publish_copy(a.conn, second, card, agent="person:alex")
    assert str(copy) != card
    obj, version = a.conn.execute("SELECT s.object_id, s.object_version FROM source s JOIN atom_current r "
                                  "ON r.id = s.atom_revision_id WHERE r.atom_id = %s AND s.quote IS NULL",
                                  (card,)).fetchone()
    assert cards.holder(a.conn, obj, version) == f"atm:{card}"
    assert [c["id"] for c in cards.file_cards(a.conn, obj)] == [f"atm:{card}"]
    quote = fact(sources=[{"object": f"obj:{obj}", "object_version": version,
                           "digest": a.conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                                                    (obj, version)).fetchone()[0],
                           "selectors": [{"type": "heading", "value": "Кронштейн"}], "quote": QUOTE}])
    note = a.write(quote, crystal=a.personal)["records"][0]["record_id"]
    body = a.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (note,)).fetchone()[0]
    assert body["sources"][0]["edition"] == f"atm:{card}"


def _second_file(member, name="Снег.md", more=""):
    from amemo import objects
    (member.docs / "Заметки").mkdir(parents=True, exist_ok=True)
    (member.docs / "Заметки" / name).write_text(f"# Снег\n\n## Кронштейн\n\n{QUOTE}\n{more}", encoding="utf-8")
    return objects.ingest(member.conn, member.store, member.docs, f"Заметки/{name}", agent=member.agent)


def test_documents_pages_5_more_file_joins_the_machine_card_of_that_file(two):
    """«Ещё файл» left the automatic card of the second file beside it: two cards, no holder, no edition."""
    from amemo import cards_fill, check
    a = two["a"]
    card, _ = own_card_and_fact(a)
    version = _second_file(a)
    made = check.submit(a.conn, a.store, a.docs, [check.Proposal("atom", {
        "kind": "document", "label": {"ru": "Снег"}, "bib": {"type": "document", "title": "Снег"},
        "sources": [{"object": version.ref, "object_version": version.n, "digest": version.digest}]})],
        agent="model:amemo-files", crystal=a.personal)
    assert made.state == "approved", made.report["issues"]
    spare = made.records[0]["record_id"]
    assert cards_fill.second_file(a.conn, a.store, card, version.ref, agent=a.agent) is True
    assert a.conn.execute("SELECT status FROM atom WHERE id = %s", (spare,)).fetchone()[0] == "superseded"
    assert cards.holder(a.conn, version.object_id, version.n) == f"atm:{card}"


def test_documents_pages_5_a_card_with_more_files_is_not_joined_with_the_file(two):
    """The other card of the file holds another file too, so it is another work: it stays, the two are a pair."""
    from amemo import cards_fill, check
    a = two["a"]
    card, _ = own_card_and_fact(a)
    shared, scan = _second_file(a), _second_file(a, "Снег, приложение.md", "\nПриложение А.\n")
    made = check.submit(a.conn, a.store, a.docs, [check.Proposal("atom", {
        "kind": "document", "label": {"ru": "Снег"}, "bib": {"type": "document", "title": "Снег"},
        "sources": [{"object": v.ref, "object_version": v.n, "digest": v.digest} for v in (shared, scan)]})],
        agent="model:amemo-files", crystal=a.personal)
    assert made.state == "approved", made.report["issues"]
    other = made.records[0]["record_id"]
    assert cards_fill.second_file(a.conn, a.store, card, shared.ref, agent=a.agent) is True
    assert a.conn.execute("SELECT status FROM atom WHERE id = %s", (other,)).fetchone()[0] != "superseded"
    pairs = a.conn.execute("SELECT count(*) FROM review_item WHERE reason = 'duplicate' AND state = 'queued' AND "
                           "%s::text IN (record_id::text, substr(details->>'pair', 5))", (str(other),)).fetchone()[0]
    assert pairs == 1


def test_documents_pages_5_a_published_card_joined_into_another_keeps_its_file_at_home(two):
    """B published (copy C), then joined into A: C counted again beside A, so the file had no holder."""
    from amemo import merges
    a = two["a"]
    card_b, _ = own_card_and_fact(a)
    second = crystals.create(a.conn, "Второй", agent="person:alex")["id"]
    cards.publish_copy(a.conn, second, card_b, agent="person:alex")
    card_a = a.write({"kind": "document", "label": {"ru": "Ветровые нагрузки"},     # no common key: no join by itself
                      "bib": {"type": "book", "title": "Ветровые нагрузки"}}, crystal=a.personal)["records"][0]["record_id"]
    pa, pb = (a.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (x,)).fetchone()[0]
              for x in (card_a, card_b))
    conflicts = merges.plan(pa, pb, f"atm:{card_a}", f"atm:{card_b}")["conflicts"]
    merges.merge(a.conn, card_a, card_b, agent="person:alex", choices={c["field"]: "survivor" for c in conflicts})
    obj, version = a.conn.execute("SELECT s.object_id, s.object_version FROM source s JOIN atom_current r "
                                  "ON r.id = s.atom_revision_id WHERE r.atom_id = %s AND s.quote IS NULL",
                                  (card_a,)).fetchone()
    assert cards.holder(a.conn, obj, version) == f"atm:{card_a}"
    assert in_documents(a) == {str(card_a): False}              # one row in «Документы» as well
