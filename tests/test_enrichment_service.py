"""Public entry of enrichment, mounted in the real service on PostgreSQL: agents propose and review through /mcp
with server-issued one-run credentials, the runner seals both runs through enrichment.STORE (runner._store), and the
owner reads and overrides kinds and proposals over HTTP v1 (amemo/service/http_enrichment.py). The store itself is
tested in tests/test_enrichment.py."""
import hashlib
import json
from datetime import datetime, timezone

import contract
import pytest

from amemo import db, enrichment, records
from amemo.maintenance import attest, runner, runs
from amemo.records import Item

PERSON = "person:ann"           # the service person in tests (USER=ann)
V1 = "/api/v1"
SAME = {"Sec-Fetch-Site": "same-origin"}
INIT = {"jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}}}
MCP_HEADERS = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def note(kb, key, text, kind="note"):
    written = records.commit(kb, [Item("atom", {"ref": f"@{key}", "kind": kind, "label": {"ru": key},
                                                "body": {"ru": text}, "codes": [], "basis": "author"})], agent=PERSON)
    return written.refs[f"@{key}"]


def person(client):
    assert client.get(f"{V1}/session", headers=SAME).json()["agent"] == PERSON
    return client


def problem(response, status, code):
    assert response.status_code == status, response.text
    assert response.json()["code"] == code, response.json()
    return response.json()


class Mcp:
    """A JSON-RPC session over the service's /mcp with one bearer credential."""

    def __init__(self, client, secret):
        self.client, self.headers = client, {**MCP_HEADERS, "Authorization": f"Bearer {secret}"}
        r = self.client.post("/mcp", content=json.dumps(INIT), headers=self.headers)
        assert r.status_code == 200, r.text
        self.headers["Mcp-Session-Id"] = r.headers["mcp-session-id"]
        r = self.client.post("/mcp", content=json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}),
                             headers=self.headers)
        assert r.status_code == 202, r.text

    def __call__(self, name, **arguments):
        r = self.client.post("/mcp", content=json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/call",
                                                         "params": {"name": name, "arguments": arguments}}),
                             headers=self.headers)
        assert r.status_code == 200, r.text
        result = r.json()["result"]
        return result.get("isError", False), result.get("structuredContent")


def finish(kb, run, client, model):
    """What the runner does after the client process exits done: record the observed model, close, seal."""
    runs.record_evidence(kb, run, attest.ModelEvidence(client=client, requested=model, model=model, source="observed",
                                                       evidence_sha256=hashlib.sha256(run.bytes).hexdigest(),
                                                       run_id=str(run)))
    state, reason = runs.finish(kb, run, state="done")
    assert state == "done", reason
    runner._seal(kb, runner._store(), run)


def test_runner_store_is_the_shared_sealing_adapter():
    assert runner._store() is enrichment.STORE


def test_agents_classify_through_mcp_and_the_runner_applies_after_sealing(serve, kb):
    q = note(kb, "q", "Как найти вечером место в книге?")
    client = serve()
    lrun = runs.start(kb, role="linker", client="claude-code", requested="claude-opus-5-5",
                      interval_end=datetime.now(timezone.utc))
    linker = Mcp(client, runs.issue_credential(kb, lrun))
    cursor = None
    while True:                                   # a done linker must have paged through its whole window
        error, page = linker("amemo_link_changes", limit=50, **({"cursor": cursor} if cursor else {}))
        assert not error, page
        if page["complete"]:
            break
        cursor = page["next"]
    error, proposed = linker("amemo_enrich_propose", op="classify", body={
        "items": [{"atom": q, "revision": 1, "kind": "question", "reason": "it asks how"}]})
    assert not error and proposed["state"] == "pending", proposed
    error, refused = linker("amemo_enrich_queue")
    assert error and refused["code"] == "role_forbidden"

    rrun = runs.start(kb, role="reviewer", client="codex", requested="gpt-5.5-codex",
                      interval_end=datetime.now(timezone.utc))
    reviewer = Mcp(client, runs.issue_credential(kb, rrun))
    error, queue = reviewer("amemo_enrich_queue")
    assert not error and [i["id"] for i in queue["items"]] == [proposed["id"]]
    assert queue["items"][0]["texts"][q].endswith("Как найти вечером место в книге?")
    error, staged = reviewer("amemo_enrich_review", proposal=proposed["id"], verdict="accept", reason="a question")
    assert not error and staged["outcome"] == "staged", staged
    assert kb.execute("SELECT kind FROM atom WHERE id = %s", (q[4:],)).fetchone()[0] == "note"

    finish(kb, lrun, "claude-code", "claude-opus-5-5")
    finish(kb, rrun, "codex", "gpt-5.5-codex")
    assert kb.execute("SELECT kind FROM atom WHERE id = %s", (q[4:],)).fetchone()[0] == "question"

    owner = person(client)
    card = contract.check(owner.get(f"{V1}/records/{q}/kind"), "/records/{ref}/kind")
    assert card["kind"] == "question" and card["history"][0]["action"] == "auto"
    assert card["history"][0]["agent"] == enrichment.PUBLISHER
    listed = contract.check(owner.get(f"{V1}/enrichment/proposals", params={"atom": q}), "/enrichment/proposals")
    assert listed["items"][0]["state"] == "applied"
    assert listed["items"][0]["review"]["reviewer_model"] == "gpt-5.5-codex"


def test_enrich_tools_refuse_without_a_run_credential(serve, kb):
    client = serve()
    r = client.post("/mcp", content=json.dumps(INIT), headers=MCP_HEADERS)
    sid = r.headers["mcp-session-id"]
    headers = {**MCP_HEADERS, "Mcp-Session-Id": sid}
    client.post("/mcp", content=json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}), headers=headers)
    r = client.post("/mcp", content=json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {
        "name": "amemo_enrich_propose", "arguments": {"op": "classify", "body": {"items": []}}}}), headers=headers)
    result = r.json()["result"]
    assert result["isError"] and result["structuredContent"]["code"] == "run_credential_required"
    assert kb.execute("SELECT count(*) FROM enrich_proposal").fetchone()[0] == 0


def test_owner_changes_pins_and_unpins_kind_over_http(serve, kb):
    q = note(kb, "q", "Как найти место?")
    client = serve()
    problem(client.put(f"{V1}/records/{q}/kind", json={"kind": "question", "revision": 1}), 403, "forbidden")
    owner = person(client)
    problem(owner.put(f"{V1}/records/{q}/kind", json={"kind": "question", "revision": 7}), 409, "stale_revision")
    body = {"kind": "question", "revision": 1, "reason": "it asks"}
    contract.check_request(body, "/records/{ref}/kind", "put")
    card = contract.check(owner.put(f"{V1}/records/{q}/kind", json=body), "/records/{ref}/kind", "put")
    assert card["kind"] == "question" and card["revision"] == 2 and card["pin"]["kind"] == "question"
    assert card["can_change"] and [e["action"] for e in card["history"]] == ["set", "pin"]
    card = contract.check(owner.post(f"{V1}/records/{q}/kind/unpin", json={}), "/records/{ref}/kind/unpin", "post")
    assert card["pin"] is None
    card = contract.check(owner.post(f"{V1}/records/{q}/kind/pin", json={"reason": "keep"}),
                          "/records/{ref}/kind/pin", "post")
    assert card["pin"]["kind"] == "question" and card["pin"]["reason"] == "keep"


def test_owner_withdraws_and_others_cannot_read_proposals(serve, kb):
    from dataclasses import dataclass
    import uuid

    @dataclass(frozen=True)
    class Run:
        run_id: uuid.UUID
        role: str
        model: str | None
        model_source: str

    q = note(kb, "q", "Как найти место?")
    p = enrichment.propose(kb, principal=Run(uuid.uuid4(), "linker", None, "unknown"), op="classify",
                           body={"items": [{"atom": q, "revision": 1, "kind": "question", "reason": "asks"}]})
    client = serve()
    problem(client.get(f"{V1}/enrichment/proposals"), 403, "forbidden")
    problem(client.post(f"{V1}/enrichment/proposals/{p['id']}/withdraw", json={}), 403, "forbidden")
    owner = person(client)
    done = contract.check(owner.post(f"{V1}/enrichment/proposals/{p['id']}/withdraw", json={"reason": "no"}),
                          "/enrichment/proposals/{id}/withdraw", "post")
    assert done["state"] == "withdrawn" and done["labels"][q]["label"] == "q"


def test_owner_rolls_back_a_reviewed_kind_definition_over_http(serve, kb):
    import uuid
    from dataclasses import dataclass, replace

    from amemo import link_review

    @dataclass(frozen=True)
    class Run:
        run_id: uuid.UUID
        role: str
        model: str | None
        model_source: str
        requested: str | None = None
        evidence_sha256: str | None = None
        client: str = "claude-code"

    def done(run, model):
        return replace(run, model=model, model_source="observed", requested=model,
                       evidence_sha256=hashlib.sha256(run.run_id.bytes).hexdigest())

    draft = {"label": {"ru": "Визит"}, "target": "atom", "family": "source", "form": [], "body": "wanted",
             "widgets": ["sources"]}
    lnk, rev = Run(uuid.uuid4(), "linker", None, "unknown"), Run(uuid.uuid4(), "reviewer", None, "unknown")
    p = enrichment.propose(kb, principal=lnk, op="define", body={"code": "visit", "draft": draft, "reason": "recurs"})
    enrichment.review(kb, p["id"], principal=rev, verdict="accept", reason="recurring")
    enrichment.complete_run(kb, done(lnk, "claude-opus-5-5"), read_run=link_review.sealed_evidence)
    enrichment.complete_run(kb, done(rev, "gpt-5.5-codex"), read_run=link_review.sealed_evidence)
    client = serve()
    problem(client.post(f"{V1}/enrichment/proposals/{p['id']}/rollback", json={}), 403, "forbidden")
    owner = person(client)
    listed = contract.check(owner.get(f"{V1}/enrichment/proposals", params={"op": "define"}), "/enrichment/proposals")
    assert listed["items"][0]["inputs"] == [{"kind": "visit", "version": None}]
    back = contract.check(owner.post(f"{V1}/enrichment/proposals/{p['id']}/rollback", json={"reason": "no"}),
                          "/enrichment/proposals/{id}/rollback", "post")
    assert back["result"]["rollback"]["version"] is None
    assert kb.execute("SELECT 1 FROM concept WHERE code = 'visit'").fetchone() is None
    problem(owner.post(f"{V1}/enrichment/proposals/{p['id']}/rollback", json={}), 409, "already_rolled_back")


def _linker(kb, client):
    run = runs.start(kb, role="linker", client="claude-code", requested="claude-opus-5-5",
                     interval_end=datetime.now(timezone.utc))
    session = Mcp(client, runs.issue_credential(kb, run))
    cursor = None
    while True:
        error, page = session("amemo_link_changes", limit=50, **({"cursor": cursor} if cursor else {}))
        assert not error, page
        if page["complete"]:
            return run, session
        cursor = page["next"]


def test_reviewed_alias_through_mcp_is_found_by_ordinary_lookup_and_rolls_back(serve, kb):
    q = note(kb, "q", "Мысль о закладках.")
    client = serve()
    lrun, linker = _linker(kb, client)
    error, proposed = linker("amemo_enrich_propose", op="define", body={
        "code": "thought", "alias_of": "note", "label": {"ru": "Мысль", "en": "Thought"},
        "reason": "the owner calls short notes thoughts"})
    assert not error and proposed["state"] == "pending", proposed
    error, refused = linker("amemo_enrich_propose", op="define", body={
        "code": "fact", "alias_of": "note", "label": {"ru": "Ещё"}, "reason": "x"})
    assert error and refused["code"] == "alias_collision"
    rrun = runs.start(kb, role="reviewer", client="codex", requested="gpt-5.5-codex",
                      interval_end=datetime.now(timezone.utc))
    reviewer = Mcp(client, runs.issue_credential(kb, rrun))
    error, queue = reviewer("amemo_enrich_queue")
    assert not error and [i["id"] for i in queue["items"]] == [proposed["id"]]
    error, staged = reviewer("amemo_enrich_review", proposal=proposed["id"], verdict="accept", reason="a common word")
    assert not error and staged["outcome"] == "staged"
    finish(kb, lrun, "claude-code", "claude-opus-5-5")
    finish(kb, rrun, "codex", "gpt-5.5-codex")

    owner = person(client)
    kinds = contract.check(owner.get(f"{V1}/vocab/kind"), "/vocab/{scheme}")
    entry = next(k for k in kinds if k["code"] == "note")
    assert entry["aliases"] == [{"code": "thought", "label": {"ru": "Мысль", "en": "Thought"}}]
    found = owner.get(f"{V1}/records", params={"kind": "thought"}).json()
    assert [r["ref"] for r in found["items"]] == [q]
    card = contract.check(owner.put(f"{V1}/records/{q}/kind", json={"kind": "thought", "revision": 1}),
                          "/records/{ref}/kind", "put")
    assert card["kind"] == "note"                     # same kind: the alias is a name, the stored code stays
    back = contract.check(owner.post(f"{V1}/enrichment/proposals/{proposed['id']}/rollback", json={"reason": "no"}),
                          "/enrichment/proposals/{id}/rollback", "post")
    assert back["result"]["rollback"]["alias"] == "thought"
    kinds = owner.get(f"{V1}/vocab/kind").json()
    assert next(k for k in kinds if k["code"] == "note")["aliases"] == []
    assert owner.get(f"{V1}/records", params={"kind": "thought"}).json()["items"] == []


def test_owner_takes_or_declines_a_proposed_title_over_http(serve, kb):
    import uuid
    from dataclasses import dataclass

    @dataclass(frozen=True)
    class Run:
        run_id: uuid.UUID
        role: str
        model: str | None
        model_source: str

    def propose(ref, *variants):
        return enrichment.propose(kb, principal=Run(uuid.uuid4(), "linker", None, "unknown"), op="clarify", body={
            "atom": ref, "revision": 1, "field": "label", "lang": "ru", "before": ref_label[ref],
            "variants": list(variants), "reason": "a claim reads better"})

    a, b = note(kb, "a", "Лучше понемногу каждый день."), note(kb, "b", "Как найти место в книге")
    ref_label = {a: "a", b: "b"}
    first, second = propose(a, "Регулярность важнее объёма", "Малый шаг каждый день"), propose(b, "Как найти место?")
    client = serve()
    problem(client.post(f"{V1}/enrichment/proposals/{first['id']}/accept", json={"choice": 0}), 403, "forbidden")
    owner = person(client)
    body = {"choice": 1}
    contract.check_request(body, "/enrichment/proposals/{id}/accept", "post")
    done = contract.check(owner.post(f"{V1}/enrichment/proposals/{first['id']}/accept", json=body),
                          "/enrichment/proposals/{id}/accept", "post")
    assert done["state"] == "applied" and done["result"]["label"] == "Малый шаг каждый день"
    assert owner.get(f"{V1}/records/{a}").json()["payload"]["label"]["ru"] == "Малый шаг каждый день"
    kept = contract.check(owner.post(f"{V1}/enrichment/proposals/{second['id']}/reject", json={}),
                          "/enrichment/proposals/{id}/reject", "post")
    assert kept["state"] == "rejected" and kept["pending_reason"] == "owner_rejected"
    assert owner.get(f"{V1}/records/{b}").json()["payload"]["label"]["ru"] == "b"
    problem(owner.post(f"{V1}/enrichment/proposals/{second['id']}/accept", json={"choice": 0}), 409,
            "proposal_closed")
