"""Список литературы: служба и инструмент (литература 8.4, lit-23b; П8.29, П8.30, П11.7). Тесты идут только в CI."""
from amemo import folders, merges, objects, reference_list
from test_mcp import call, connect, sync
from test_service_write import MD, PERSON, QUOTE, fact, written

pytest_plugins = ["test_service_write", "test_cli"]

V1 = "/api/v1"
ARTICLE = {"type": "article-journal", "language": "en", "title": "Molecular structure of nucleic acids",
           "author": [{"family": "Watson", "given": "J. D."}], "container-title": "Nature", "volume": "171",
           "page": "737-738", "issued": {"date-parts": [[1953]]}}
STANDARD = {"type": "standard", "language": "ru", "number": "СП 20.13330.2016", "title": "Нагрузки и воздействия",
            "issued": {"date-parts": [[2018]]}}


def setup(kb, store, docs):
    """Карточка с файлом и заметка с цитатой из него; вторая карточка без файла. (заметка, карточка, стандарт)"""
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    own = {"object": version.ref, "object_version": version.n, "digest": version.digest}
    card = written(kb, store, docs, {"ref": "@c", "kind": "document", "label": {"ru": "x"}, "bib": ARTICLE,
                                     "sources": [own]}, agent=PERSON)
    standard = written(kb, store, docs, {"ref": "@s", "kind": "document", "label": {"ru": "x"}, "bib": STANDARD},
                       agent=PERSON)
    note = written(kb, store, docs, fact(sources=[{**own, "selectors": [{"type": "heading", "value": "Кронштейн"}],
                                                   "quote": QUOTE}], tags=["узлы"]), agent=PERSON)
    ids = [f"atm:{r.records[0]['record_id']}" for r in (note, card, standard)]
    folders.move(kb, ids[0], "Статья", agent=PERSON)
    return ids


def test_p8_30_a_list_from_records_a_folder_and_a_tag_has_the_cards_of_their_sources(start, kb, store, docs):
    note, card, standard = setup(kb, store, docs)
    client = start(person=True)
    for body in ({"refs": [note, standard]}, {"folder": "Статья"}, {"tag": "узлы"}):
        got = client.post(f"{V1}/references/list", json=body)
        assert got.status_code == 200, got.text
        lines = got.json()["lines"]
        assert lines[0]["id"] == card and lines[0]["text"].startswith("[1] J.D. Watson, Molecular structure")
    every = client.post(f"{V1}/references/list", json={"all": True}).json()          # «Список» under «Ещё»
    assert [line["id"] for line in every["lines"]] == [card, standard]
    assert client.post(f"{V1}/references/list", json={"all": False}).status_code == 400
    both = client.post(f"{V1}/references/list", json={"refs": [note, standard], "style": "gost-2018"}).json()
    assert [line["id"] for line in both["lines"]] == [card, standard]
    styles = client.get(f"{V1}/references/styles").json()
    assert styles["last"] == "gost-2018" and len(styles["styles"]) == 9


def test_p8_29_p11_7_the_tool_gives_the_list_of_the_window_and_refuses_a_removed_style(start, kb, store, docs, env):
    note, card, _ = setup(kb, store, docs)
    window = start(person=True).post(f"{V1}/references/list", json={"refs": [note], "style": "apa"}).json()
    kb.execute("INSERT INTO bib_style (id, origin, removed_at) VALUES ('ieee', 'shipped', now())")

    async def main():
        async with connect(env) as client:
            error, same = await call(client, "amemo_references", refs=[note], style="apa")
            assert not error and same["lines"] == window["lines"] and same["text"] == window["text"]
            error, refused = await call(client, "amemo_references", refs=[note], style="ieee")
            assert error and refused["code"] == "style_unknown" and "ieee" not in refused["styles"]
    sync(main)


def test_a_card_with_its_label_only_in_cite_key_prints_that_label(kb, store, docs):
    # lists-1: a received body has no citation-key; \bibitem takes the main row of cite_key, not a newly made name
    from amemo import reference_list
    note, card, _ = setup(kb, store, docs)
    kb.execute("UPDATE cite_key SET key = 'watson1953a' WHERE atom_id = %s AND main", (card[4:],))
    with kb.transaction():          # a body received so: stored revisions are not changed otherwise
        kb.execute("SET LOCAL session_replication_role = replica")
        kb.execute("UPDATE atom_revision SET payload = payload #- '{bib,citation-key}' WHERE atom_id = %s",
                   (card[4:],))
    got = reference_list.make(kb, style="gost-2018", refs=[note])
    assert "\\bibitem{watson1953a}" in got["latex"]


def test_a_card_of_a_file_without_a_title_is_printed_under_the_file_name(kb, store, docs):
    # lists-4: {type: document} of a scan prints the file name, not «[Без названия]»
    from amemo import reference_list
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    own = {"object": version.ref, "object_version": version.n, "digest": version.digest}
    card = written(kb, store, docs, {"ref": "@c", "kind": "document", "label": {"ru": "x"},
                                     "bib": {"type": "document"}, "sources": [own]}, agent=PERSON)
    ref = f"atm:{card.records[0]['record_id']}"
    name = kb.execute("SELECT original_name FROM object WHERE id = %s", (version.ref[4:],)).fetchone()[0]
    line = reference_list.make(kb, style="gost-2018", refs=[ref])["lines"][0]["text"]
    assert name.rsplit(".", 1)[0] in line and "Без названия" not in line


def test_a_record_that_quotes_a_joined_card_lists_the_card_that_stays(kb, store, docs):
    stays = written(kb, store, docs, {"ref": "@s", "kind": "document", "label": {"ru": "x"},
                                      "bib": {**ARTICLE, "DOI": "10.1038/171737a0"}}, agent=PERSON)
    stays = stays.records[0]["record_id"]
    note, card, _ = setup(kb, store, docs)
    card = card.removeprefix("atm:")
    assert kb.execute("SELECT status FROM atom WHERE id = %s", (card,)).fetchone()[0] != "superseded"
    merges.merge(kb, stays, card, agent=PERSON)
    assert [str(c) for c in reference_list.cards_of_records(kb, [note.removeprefix("atm:")])] == [str(stays)]
