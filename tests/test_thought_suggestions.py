import contract
from amemo import records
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

    def note(title, body, **extra):
        records.commit(pg, [Item("atom", {"kind": "note", "label": {"en": title},
                                          "body": {"en": body}, **extra})], agent="person:ann")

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
    assert pg.execute("SELECT COUNT(*) FROM retrieval").fetchone()[0] == 0
    assert not log.exists()
