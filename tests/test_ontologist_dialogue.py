"""/ontology in plain words: one ontologist run, a proposal in the wizard's preview, applied only by the person."""
import json

import pytest

from amemo import crystals, db, mine
from amemo.agents import accounts
from amemo.catalyst import recovery
from amemo.maintenance.attest import ModelEvidence
from amemo.ontology import registry as ontology
from test_mine import inspection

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


def test_a_proposal_for_a_large_crystal_fits_a_step_answer(monkeypatch):
    """The preview lists every revision of the crystal; the stored answer must not, or 1,600 revisions refuse it."""
    from types import SimpleNamespace
    from uuid import uuid4

    from amemo.catalyst import ontologist, scope
    from amemo.ontology import changes

    home = str(uuid4())
    doc = {"id": "ontology", "version": "1.0.0", "concepts": [], "templates": []}
    monkeypatch.setattr(ontologist, "_current", lambda conn, crystal: ({}, doc))
    monkeypatch.setattr(ontologist.artifact, "verify", lambda lock, raw: None)
    monkeypatch.setattr(scope, "current_step", lambda: SimpleNamespace(owner="owner"))
    monkeypatch.setattr(changes, "preview_for_ontologist", lambda conn, crystal, request, owner: {
        "preview": str(uuid4()), "diff": {"added": ["concept.kind.sample"], "removed": [], "changed": []},
        "conflicts": [], "revisions": [str(uuid4()) for _ in range(2000)]})
    result = ontologist.propose(None, "owner", {"inputs": {"crystal": home}}, PROPOSAL)
    assert result["preview"]["preview"] and len(json.dumps(result)) <= 64000


def test_a_proposal_fits_a_step_answer_when_other_kinds_have_long_starting_texts(serve, pg):
    """A Russian letter takes six bytes there, and the wizard needs the definitions that change, not every one."""
    db.prepare(pg)
    for code in ("walk", "round"):
        mine.put(pg, code, {**inspection(), "start": {"ru": "## Ход\n\n" + "осмотр " * 2200}}, agent="person:owner")
    *_, step, _ = run(serve, pg, json.dumps(PROPOSAL))
    assert step["state"] == "completed", step
    preview = step["result"]["preview"]
    assert preview["diff"]["added"] == ["concept.kind.sample"]
    assert [c["code"] for c in preview["definitions"]["concepts"]] == ["sample"]


def test_ontology_in_words_on_a_cloud_crystal_is_refused_before_the_model(monkeypatch):
    """The server changes the schema of a cloud crystal: a plain refusal at once, not a run held as scope_changed."""
    from types import SimpleNamespace
    from uuid import UUID, uuid4

    from amemo import visibility
    from amemo.catalyst import ontologist
    from amemo.catalyst.dispatch import Refused

    home = str(uuid4())
    monkeypatch.setattr(visibility, "current", lambda: frozenset({UUID(home)}))
    monkeypatch.setattr(visibility, "current_atoms", lambda: None)

    class Conn:
        def execute(self, sql, args=()):
            return SimpleNamespace(fetchone=lambda: (1,) if "FROM remote" in sql else None)

    context = {"scope": {"crystals": [home], "atoms": None}, "message": "Образцы для опытов", "sources": []}
    with pytest.raises(Refused) as refused:
        ontologist.resolve(Conn(), "owner", context, connections=lambda conn: [])
    assert refused.value.code == "cloud_ontology"
