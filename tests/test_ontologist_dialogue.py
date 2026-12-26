"""/ontology in plain words: one ontologist run, a proposal in the wizard's preview, applied only by the person."""
import json

import pytest

from amemo import crystals
from amemo.agents import accounts
from amemo.catalyst import recovery
from amemo.maintenance.attest import ModelEvidence
from amemo.ontology import registry as ontology

URL = "/api/v1/catalyst/dialogue"
PROPOSAL = {
    "concepts": [
        {"scheme": "kind", "code": "sample", "family": "work", "label": {"ru": "Образец", "en": "Sample"},
         "definition": {"ru": "Образец для опыта.", "en": "A sample for a test."}},
    ],
    "templates": [],
}


def run(serve, pg, answer):
    client = serve()
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"})
    state = client.app.state
    home = str(crystals.main_id(pg))
    accounts.add(pg, "openai", "Saved key", "fake-test-key")
    client.put("/api/v1/catalyst/settings", json={"cost": 1000, "tokens": 100000, "calls": 4}).raise_for_status()
    seen = []

    def transport(choice, keys, instruction, inputs, parents, attempt):
        seen.append((instruction, inputs))
        return answer, ModelEvidence(choice.client, choice.model, choice.model, "observed", "ontologist",
                                     str(attempt), (choice.model,)), 60

    state.catalyst_registry.complete = transport
    before = ontology.state(pg, home)
    previews = pg.execute("SELECT count(*) FROM ontology_preview").fetchone()[0]
    body = {"thread": None, "client_key": "ontologist-" + str(len(answer)), "intent": "ontology",
            "context": {"scope": {"crystals": [home], "atoms": None}, "message": "Образцы для опытов с клеем", "sources": [],
                        "ui_language": "ru"}}
    receipt = client.post(URL, json=body)
    assert receipt.status_code == 200, receipt.text
    assert recovery.tick(state.pool.connection, state.catalyst_registry, state.catalyst_owner, lambda: True)
    items = client.post(URL + "/threads/" + receipt.json()["thread"], json={}).json()["items"]
    step, = items[0]["job"]["steps"]
    return client, home, before, previews, step, seen


def test_plain_words_give_a_proposal_the_person_applies(serve, pg):
    client, home, before, _, step, seen = run(serve, pg, json.dumps(PROPOSAL))
    instruction, inputs = seen[0]
    assert inputs["message"] == "Образцы для опытов с клеем" and inputs["crystal"] == home
    assert "JSON" in instruction
    assert step["state"] == "completed", step
    result = step["result"]
    assert result["crystal"] == home and "invalid" not in result
    preview = result["preview"]
    assert "concept.kind.sample" in preview["diff"]["added"] and not preview["diff"]["removed"]
    # nothing is applied by the run
    assert ontology.state(pg, home) == before
    applied = client.post(f"/api/v1/crystals/{home}/ontology/apply", json={"preview": preview["preview"]})
    assert applied.status_code == 200, applied.text
    kinds = {row["code"] for row in client.get("/api/v1/vocab/kind", params={"crystal": home}).json()}
    assert "sample" in kinds


@pytest.mark.parametrize("answer", [
    "Вот схема: образец и опыт.",
    json.dumps({"concepts": [{"scheme": "kind", "code": "Bad Code"}], "templates": []}),
])
def test_an_answer_that_is_not_a_schema_stores_nothing(serve, pg, answer):
    _, home, before, previews, step, _ = run(serve, pg, answer)
    assert step["state"] == "completed", step
    assert step["result"] == {"crystal": home, "invalid": True}
    assert ontology.state(pg, home) == before
    assert pg.execute("SELECT count(*) FROM ontology_preview").fetchone()[0] == previews
