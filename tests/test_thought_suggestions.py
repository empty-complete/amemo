import contract
from amemo import crystals, records
from amemo.records import Item
from test_service_core import tokens_file


def test_composer_reads_recent_and_ranked_visible_thoughts_without_recording_drafts(serve, pg, tmp_path):
    log = tmp_path / "queries.jsonl"
    token_file = tokens_file(tmp_path, ("reader", "person:reader", False))
    client = serve({"AMEMO_QUERY_LOG": str(log), "AMEMO_TOKENS": token_file})
    endpoint = "/api/v1/thought-suggestions"
    headers = {"Authorization": "Bearer reader", "Accept-Language": "ru"}
    assert client.post(endpoint, json={"text": ""}).status_code == 401

    def suggest(text):
        response = client.post(endpoint, json={"text": text}, headers=headers)
        assert response.status_code == 200, response.text
        assert response.headers["cache-control"] == "no-store"
        contract.validate(response.json(), contract.pointer("paths", "/thought-suggestions", "post",
                                                            "responses", "200", "content", "application/json", "schema"))
        return [r["title"] for r in response.json()]

    def note(title, body, crystal=None, **extra):
        records.commit(pg, [Item("atom", {"kind": "note", "label": {"en": title},
                                          "body": {"en": body}, **extra})], agent="person:ann", crystal=crystal)

    assert suggest("") == []
    note("Orchard compost", "Soil and mulch")
    note("Field notes", "An orchard near the road")
    note("Ветер", "Шум за окном")
    note("Shopping list", "Oats")
    note("Hidden orchard", "orchard compost", scope={"visibility": "private"})
    assert suggest("") == ["Shopping list", "Ветер", "Field notes"]
    assert suggest("orchard compost notebook") == ["Orchard compost", "Field notes"]
    assert suggest("compass") == []
    assert suggest("orchard< pRİVAtE >secret marker") == []
    assert client.post(endpoint, json={"text": "a" * 513}, headers=headers).status_code == 400
    # crystal narrows the thoughts to one crystal; every thought names its crystal
    work = crystals.create(pg, "Работа", agent="person:ann")["id"]
    note("Orchard plan", "Work orchard", crystal=work)
    main = str(crystals.main_id(pg))
    rows = client.post(endpoint, json={"text": ""}, headers=headers).json()
    assert [(r["title"], r["crystal"]["id"]) for r in rows][:2] == [("Orchard plan", work),
                                                                     ("Shopping list", main)]
    assert rows[0]["crystal"]["name"] == "Работа"
    only = client.post(endpoint, json={"text": "orchard", "crystal": work}, headers=headers).json()
    assert [(r["title"], r["crystal"]["id"]) for r in only] == [("Orchard plan", work)]
    mains = client.post(endpoint, json={"text": "", "crystal": main}, headers=headers).json()
    assert "Orchard plan" not in [r["title"] for r in mains]
    assert client.post(endpoint, json={"text": "", "crystal": "x"}, headers=headers).status_code == 400
    assert pg.execute("SELECT COUNT(*) FROM retrieval").fetchone()[0] == 0
    assert not log.exists()


def test_suggestions_exclude_memory_but_keep_ordinary_catalyst_notes(pg):
    from amemo import api, authorship, db
    from amemo.agents import memory
    from amemo.catalyst import scope

    db.prepare(pg, owner="person:ann")
    records.commit(pg, [Item("atom", {"kind": "note", "label": {"en": "Owner thought"}, "body": {"en": "x"}})],
                   agent="person:ann")
    records.commit(pg, [Item("atom", {"kind": "note", "label": {"en": "Catalyst conclusion"}, "body": {"en": "y"}})],
                   agent=authorship.KEEPER_AGENT)
    with scope.operation(pg, "person:ann", service=True):
        memory.write(pg, None, None, "Confidential agreement", owner="person:ann", purpose="agreement", sources=())
    assert {r["title"] for r in api.thought_suggestions(pg, "")} == {"Owner thought", "Catalyst conclusion"}
    assert api.thought_suggestions(pg, "Confidential agreement") == []
    assert [r["title"] for r in api.thought_suggestions(pg, "Catalyst conclusion")] == ["Catalyst conclusion"]
