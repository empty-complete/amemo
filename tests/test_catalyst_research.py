"""The production consent, queue, evidence and confirmation paths with an offline provider."""

import json
import threading

import pytest

from amemo import records
from amemo.agents import accounts
from amemo.catalyst import browser, credits, jobs, recovery
from amemo.catalyst.dispatch import Refused
from amemo.catalyst.research import research_allowed
from amemo.maintenance.attest import ModelEvidence
from amemo.ontology import registry as ontology

BASE = "/api/v1/catalyst/"
OFFERS = BASE + "research/offers"
DECISIONS = BASE + "research/decisions"


def test_interest_does_not_authorize_research():
    assert not research_allowed("a", None, set())
    assert research_allowed("a", "a", set())
    assert not research_allowed("b", "a", set())
    assert research_allowed("b", None, {"b"})


def test_the_verifier_keeps_only_sources_with_a_place():
    from amemo.catalyst.dispatch import default_registry

    check = default_registry().verify_research_source
    assert check({"url": "https://doi.org/10.1234/x", "text": "Quote."})
    assert check({"object": "9b1c", "version": 2, "page": 1, "digest": "d", "text": "Quote."})
    assert not check({"text": "Quote without a place."})
    assert not check({"url": "javascript:alert(1)", "text": "Quote."})
    assert not check({"object": "9b1c", "version": 2, "text": "No page."})


@pytest.fixture
def case(serve, pg, monkeypatch):
    client = serve()
    assert client.post(OFFERS, json={}).status_code == 403
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"}).raise_for_status()
    topic = "What does this MLP result imply for perception?"
    atom = records.commit(
        pg,
        [
            records.Item(
                "atom",
                {
                    "kind": "note",
                    "label": {"en": "Perception"},
                    "body": {"en": "Perception uses a predictive representation."},
                    "basis": "assumed",
                },
            )
        ],
        agent="person:ann",
    ).revisions[0]
    (src,) = client.post(BASE + "dialogue/context", json={"atoms": [str(atom.record_id)], "language": "en"}).json()[
        "sources"
    ]
    request = {
        "thread": None,
        "topic": topic,
        "action": "literature_review",
        "cost": 100,
        "words": "",
        "context": {
            "message": topic,
            "sources": [src],
            "scope": {"atoms": [src["atom"]], "crystals": [src["crystal"]]},
        },
    }
    accounts.add(pg, "openai", "test", "fixture-only")
    client.put(BASE + "settings", json={"cost": 1000, "tokens": 100000, "calls": 8}).raise_for_status()
    calls = []

    def transport(choice, keys, instruction, inputs, parents, attempt):
        calls.append(choice.model)
        item = {
            "claim": "The MLP is an analogy for predictive perception.",
            "kind": "hypothesis",
            "status": "provisional",
            "limitations": "One experiment.",
            "alternative": "Shared training conditions.",
            "action": "compare",
            "evidence": [src],
        }
        if "verified" in parents:
            item["citations"] = [{"index": 0, "quote": "Perception in the MLP."}]
        return (
            json.dumps({"findings": [item]}),
            ModelEvidence(
                choice.client, choice.model, choice.model, "observed", str(attempt), str(attempt), (choice.model,)
            ),
            50,
        )

    client.app.state.catalyst_registry.complete = transport
    return client, request, calls


def decision(offer, action):
    return {"id": offer["id"], "fingerprint": offer["fingerprint"], "decision": action, "client_key": "owner-request"}


def test_research_is_separately_approved_and_signed_once(case, pg, monkeypatch):
    client, request, calls = case
    sites = []

    def search(words, rules):
        sites.append(words)
        assert rules()["enabled"]
        return [{"url": "https://doi.org/10.1234/perception", "text": "Perception in the MLP.", "author": "D. Author"}]

    monkeypatch.setattr(browser, "search", search)
    client.put(
        BASE + "research/browser", json={"enabled": True, "generation": 0, "allowed": [], "denied": []}
    ).raise_for_status()
    offer = client.post(OFFERS, json={**request, "words": "MLP perception"}).json()
    n = pg.execute("SELECT count(*) FROM atom_revision").fetchone()[0]
    assert not sites and not calls and pg.execute("SELECT count(*) FROM catalyst_job").fetchone() == (0,)
    forbidden = {**request["context"], "offer": offer["id"]}
    assert (
        client.post(
            BASE + "dialogue", json={"context": forbidden, "thread": None, "intent": "research", "client_key": "direct"}
        ).status_code
        == 403
    )
    assert client.post(DECISIONS, json=decision(offer, "auto")).status_code == 403
    assert client.post(DECISIONS, json=decision(offer, "permit_day")).json() == {"status": "permitted"}
    job = client.post(DECISIONS, json=decision(offer, "auto"))
    assert job.status_code == 200, job.text
    assert client.post(DECISIONS, json=decision(offer, "auto")).json() == job.json()
    state = client.app.state
    for _ in range(4):
        recovery.tick(state.pool.connection, state.catalyst_registry, state.catalyst_owner, lambda: True)
    assert sites == ["MLP perception"] and len(calls) == 2
    assert pg.execute("SELECT count(*) FROM atom_revision").fetchone() == (n,)
    endpoint = BASE + "dialogue/" + job.json()["id"]
    offer = client.post(endpoint + "/proposal", json={"mode": "create", "finding": 0})
    assert offer.status_code == 200, offer.text
    plan = offer.json()
    assert plan["author"]["role"] == "reviewer" and "Perception in the MLP." in plan["after"]
    dest = plan["destination"]
    previous = ontology.state(pg, dest)
    body = {k: plan[k] for k in ("id", "fingerprint")}
    assert client.post(endpoint + "/confirm", json={**body, "confirm": False}).status_code == 400
    result = client.post(endpoint + "/confirm", json={**body, "confirm": True})
    assert result.status_code == 200, result.text
    assert client.post(endpoint + "/confirm", json={**body, "confirm": True}).json() == result.json()
    rid = result.json()["revision"]
    assert credits.revisions(pg, [rid])[rid]["observed_model"] == calls[-1]
    assert pg.execute("SELECT payload->'sources'->0->>'quote' FROM atom_revision WHERE id=%s", (rid,)).fetchone() == (
        "Perception in the MLP.",
    )
    # the record and, for its DOI, a document card «Без файла» its source points to (П11.6, 3b2ef4ff)
    edition = pg.execute("SELECT payload->'sources'->0->>'edition' FROM atom_revision WHERE id=%s",
                         (rid,)).fetchone()[0]
    assert edition and pg.execute("SELECT payload->'bib'->>'DOI' FROM atom_current WHERE atom_id = %s",
                                  (edition[4:],)).fetchone() == ("10.1234/perception",)
    assert pg.execute("SELECT count(*) FROM atom_revision").fetchone() == (n + 2,)
    assert ontology.state(pg, dest) == previous
    undo = "/api/v1/changesets/" + result.json()["changeset"] + "/revert"
    assert client.post(undo, json={}).json()["retired"]
    assert client.post(endpoint + "/confirm", json={**body, "confirm": True}).json() == result.json()
    assert pg.execute("SELECT status FROM atom WHERE id=%s", (result.json()["atom"],)).fetchone()[0] != "deprecated"
    # a blocked site added later does not hide the finished answer
    rules = client.get(BASE + "research/browser").json()
    client.put(BASE + "research/browser", json={**rules, "denied": ["blocked.example"]}).raise_for_status()
    finished = client.get(BASE + "jobs/" + job.json()["id"])
    assert finished.status_code == 200 and finished.json()["state"] in ("completed", "partial")


def test_public_search_needs_consent_and_respects_the_current_domain_policy(case, pg):
    client, request, calls = case
    route = BASE + "research/browser"
    defaults = client.get(route).json()
    assert defaults.pop("dynamic") in (True, False, None)
    assert defaults == {"enabled": True, "generation": 0, "allowed": [], "denied": []}
    query = {**request, "words": "MLP perception"}
    offer = client.post(OFFERS, json=query)
    assert offer.status_code == 200 and offer.json()["status"] == "offered"
    client.put(route, json={**defaults, "denied": ["ebi.ac.uk"]}).raise_for_status()
    assert client.post(OFFERS, json=query).status_code == 403
    assert client.post(DECISIONS, json=decision(offer.json(), "once")).status_code == 409
    assert not calls and pg.execute("SELECT count(*) FROM catalyst_job").fetchone() == (0,)


def test_expiry_skip_and_changed_report_finding(case, pg):
    client, request, calls = case
    endpoint = client.app.state.catalyst_registry
    src = request["context"]["sources"][0]
    f = {"report": src["revision"], "topic": "t1"}
    req = {k: v for k, v in request.items() if k != "context"} | {"finding": f}
    assert client.post(OFFERS, json=req).status_code == 404
    endpoint.report_finding = None
    assert client.post(OFFERS, json=req).status_code == 409
    received = []

    def select(conn, owner, report, topic):
        received.append((owner, report, topic))
        return {"finding": {"claim": request["topic"], "evidence": [src]}, "fingerprint": "v1"}

    endpoint.report_finding = select
    assert client.post(OFFERS, json={**req, "context": request["context"]}).status_code == 400
    offer = client.post(OFFERS, json=req).json()

    def refuse(*args):
        raise Refused("report_changed", 409)

    endpoint.report_finding = refuse
    assert client.post(DECISIONS, json=decision(offer, "once")).status_code == 409
    assert received == [(client.app.state.catalyst_owner, f["report"], "t1")]
    endpoint.report_finding = select
    assert client.post(DECISIONS, json=decision(offer, "skip")).json() == {"status": "skipped"}
    assert client.post(OFFERS, json={**req, "action": "develop"}).json()["status"] == "skipped"
    local = client.post(OFFERS, json=request).json()
    pg.execute("UPDATE catalyst_research_offer SET expires_at=now()-interval '1 second' WHERE id=%s", (local["id"],))
    assert client.post(DECISIONS, json=decision(local, "once")).status_code == 409
    assert not calls and pg.execute("SELECT count(*) FROM catalyst_job").fetchone() == (0,)


def test_a_press_asks_the_same_question_again_when_its_research_is_over(case, pg):
    client, request, calls = case
    press = lambda key: client.post(DECISIONS, json={**decision(client.post(OFFERS, json=request).json(), "once"),
                                                     "client_key": key})
    client.post(DECISIONS, json=decision(client.post(OFFERS, json=request).json(), "skip")).raise_for_status()
    # a skip of last week does not hold back a press of today
    first = press("first")
    assert first.status_code == 200, first.text
    assert press("first").json() == first.json()            # a lost answer: the same job
    assert press("second").json()["code"] == "already_started"
    pg.execute("UPDATE catalyst_job SET state='cancelled' WHERE id=%s", (first.json()["id"],))
    again = press("second")
    assert again.status_code == 200 and again.json()["id"] != first.json()["id"]


def test_a_research_asked_again_takes_its_records_along_and_stays_of_its_kind(case, pg):
    client, request, _ = case
    sent = {**request, "words": "MLP perception"}
    first = client.post(DECISIONS, json=decision(client.post(OFFERS, json=sent).json(), "once")).json()
    body = {k: v for k, v in sent.items() if k != "context"} | {"thread": first["thread"], "again": first["id"]}
    assert client.post(OFFERS, json=body).json()["code"] == "invalid_transition"      # its answer may still come
    pg.execute("UPDATE catalyst_job SET state='cancelled' WHERE id=%s", (first["id"],))
    assert client.post(OFFERS, json={**body, "context": request["context"]}).json()["code"] == "invalid_finding"
    (src,) = request["context"]["sources"]
    records.commit(pg, [records.Item("atom", {"kind": "note", "label": {"en": "Perception"}, "basis": "assumed",
                   "body": {"en": "Perception, corrected."}}, record_id=src["atom"])], agent="person:ann")
    offer = client.post(OFFERS, json=body)
    assert offer.status_code == 200, offer.text
    # the record goes along without being chosen again, as it is now
    assert [(s["atom"], s["quote"]) for s in offer.json()["sources"]] == [(src["atom"], "Perception, corrected.")]
    second = client.post(DECISIONS, json={**decision(offer.json(), "once"), "client_key": "second"}).json()
    items = client.get(BASE + "dialogue/threads/" + first["thread"]).json()["items"]
    known = {"action": "literature_review", "words": "MLP perception", "url": ""}
    assert [(i["job"]["id"], i.get("again"), i["research"]) for i in items] == [
        (first["id"], None, known), (second["id"], [first["id"]], known)]


@pytest.mark.parametrize("first", ["literature", "critique"])
def test_closing_the_app_while_both_lanes_run_keeps_the_job(case, pg, monkeypatch, first):
    client, request, calls = case
    monkeypatch.setattr(browser, "search", lambda words, rules: [
        {"url": "https://doi.org/10.1234/perception", "text": "Perception in the MLP.", "author": "D. Author"}])
    client.put(
        BASE + "research/browser", json={"enabled": True, "generation": 0, "allowed": [], "denied": []}
    ).raise_for_status()
    offer = client.post(OFFERS, json={**request, "words": "MLP perception"}).json()
    client.post(DECISIONS, json=decision(offer, "permit_day")).raise_for_status()
    job = client.post(DECISIONS, json=decision(offer, "auto")).json()["id"]
    state = client.app.state
    reg, owner, connect = state.catalyst_registry, state.catalyst_owner, state.pool.connection
    lanes = {}
    with connect() as conn:
        recovery.expired(conn, reg, owner)
        for _ in range(2):
            ticket = jobs.claim(conn, reg, owner, job, lambda: True)
            lanes[ticket["spec"]["key"]] = ticket
    assert set(lanes) == {"literature", "critique"}
    closed = []
    send = reg.complete

    def closing(*args):
        reply = send(*args)
        closed.append(True)   # the app closes while the answer arrives
        return reply
    reg.complete = closing
    for key in (first, *({"literature", "critique"} - {first})):
        jobs.execute(connect, reg, lanes[key], lambda: not closed)
    reg.complete = send
    # nothing ends: the job waits in the queue for the next session
    assert pg.execute("SELECT state FROM catalyst_job WHERE id=%s", (job,)).fetchone() == ("queued",)
    paid = len(calls)
    for _ in range(6):
        recovery.tick(connect, reg, owner, lambda: True)
    assert pg.execute("SELECT state FROM catalyst_job WHERE id=%s", (job,)).fetchone()[0] in ("completed", "partial")
    # the critique answer that arrived as the app closed is replayed, not bought again
    assert len(calls) == 2 and paid == 1


@pytest.mark.parametrize("available", [False, True])
def test_dynamic_pages_are_known_before_the_research_starts(case, pg, monkeypatch, available):
    client, request, calls = case
    monkeypatch.setattr(browser, "isolation_available", lambda: available)
    route = BASE + "research/browser"
    policy = client.get(route).json()
    assert policy["dynamic"] is available
    assert client.put(route, json=policy).json()["generation"] == 1
    query = {**request, "url": "https://example.org/page", "dynamic": True}
    offer = client.post(OFFERS, json=query)
    if available:
        assert offer.status_code == 200, offer.text
    else:
        assert offer.status_code == 409 and offer.json()["code"] == "browser_isolation_unavailable"
        assert pg.execute("SELECT count(*) FROM catalyst_research_offer").fetchone() == (0,)
    assert not calls and pg.execute("SELECT count(*) FROM catalyst_job").fetchone() == (0,)


def _trial_done():
    for thread in threading.enumerate():
        if thread.name == "amemo-browser-trial":
            thread.join(5)


def test_dynamic_pages_are_decided_by_a_real_trial_and_a_failure_is_tried_again_later(monkeypatch):
    monkeypatch.setattr(browser, "_tools", lambda: True)
    monkeypatch.setattr(browser, "_trial", {"running": False, "result": None, "failed_at": 0.0})
    gate, runs, outcome = threading.Event(), [], [None]

    def render(raw):
        runs.append(raw)
        gate.wait(5)
        if outcome[0] is None:
            raise Refused("browser_isolation_unavailable", 409)
        return outcome[0]

    monkeypatch.setattr(browser, "render", render)
    assert browser.isolation_available() is None  # still unknown: neither yes nor no
    assert browser.isolation_available() is None and len(runs) == 1  # one trial at a time
    gate.set()
    _trial_done()
    assert browser.isolation_available() is False and len(runs) == 1  # a failure holds for a while
    outcome[0] = b"amemo-trial-ok"
    browser._trial["failed_at"] -= browser.RETRY_AFTER
    browser.isolation_available()  # starts the second trial off the request path
    _trial_done()
    assert browser.isolation_available() is True and len(runs) == 2
    browser._trial["failed_at"] -= browser.RETRY_AFTER
    assert browser.isolation_available() is True and len(runs) == 2  # a success holds for the process


@pytest.mark.parametrize(("moment", "paid", "end"), [
    ("literature", None, None),        # ends at the literature step: the critique lane, run at the same time,
                                       # may have sent its call already (then kept and shown) or not (nothing paid)
    ("critique", 1, "partial"),        # the critique answer that was being received is kept and shown
    ("after_lanes", 1, "partial"),     # both lanes answered, the next step never starts
])
def test_browser_rules_saved_during_a_research_end_it_and_keep_what_it_found(case, pg, monkeypatch, moment, paid,
                                                                             end):
    """The consent named the browser rules: new rules end the research for good (browser_policy_changed), it is
    not planned again, and an answer that is already there is shown."""
    client, request, calls = case
    route = BASE + "research/browser"

    def save_rules():
        rules = client.get(route).json()
        client.put(route, json={**rules, "denied": ["blocked.example"]}).raise_for_status()

    def search(words, rules):
        if moment == "literature":
            save_rules()            # while the literature step reads the web
        rules()
        return [{"url": "https://doi.org/10.1234/perception", "text": "Perception in the MLP.", "author": "D. Author"}]

    monkeypatch.setattr(browser, "search", search)
    registry = client.app.state.catalyst_registry
    answer = registry.complete

    def answering(*args):
        if moment == "critique":
            save_rules()            # while the critique's answer is being received
        return answer(*args)
    registry.complete = answering
    client.put(route, json={"enabled": True, "generation": 0, "allowed": [], "denied": []}).raise_for_status()
    offer = client.post(OFFERS, json={**request, "words": "MLP perception"}).json()
    client.post(DECISIONS, json=decision(offer, "permit_day")).raise_for_status()
    job = client.post(DECISIONS, json=decision(offer, "auto")).json()["id"]
    state = client.app.state
    tick = lambda: recovery.tick(state.pool.connection, state.catalyst_registry, state.catalyst_owner, lambda: True)
    tick()
    if moment == "after_lanes":
        save_rules()                # both lanes answered, the next step has not started
    for _ in range(4):
        tick()
    finished = client.get(BASE + "jobs/" + job)
    assert finished.status_code == 200, finished.text
    value = finished.json()
    if paid is None:
        paid, end = len(calls), ("partial" if calls else "failed")
        assert paid <= 1
    assert value["state"] == end and value["ended"] == "browser_policy_changed"
    # a paid answer that arrived is kept and shown, and nothing was paid twice
    assert len(calls) == paid
    if paid:
        assert any(s["state"] == "completed" and s["role"] != "reviewer" for s in value["steps"])


def test_browser_rules_saved_while_a_cut_off_research_lay_still_end_it_at_the_next_start(case, pg):
    client, request, _ = case
    route = BASE + "research/browser"
    client.put(route, json={"enabled": True, "generation": 0, "allowed": [], "denied": []}).raise_for_status()
    offer = client.post(OFFERS, json={**request, "words": "MLP perception"}).json()
    client.post(DECISIONS, json=decision(offer, "permit_day")).raise_for_status()
    job = client.post(DECISIONS, json=decision(offer, "auto")).json()["id"]
    state = client.app.state
    reg, owner = state.catalyst_registry, state.catalyst_owner
    lanes = {jobs.claim(pg, reg, owner, job, lambda: True)["spec"]["key"] for _ in range(2)}
    assert lanes == {"literature", "critique"}
    client.put(route, json={**client.get(route).json(), "denied": ["blocked.example"]}).raise_for_status()
    pg.execute("UPDATE catalyst_step SET lease_until=now()")        # the app closed while both steps ran

    def now():
        return pg.execute("SELECT state,held,ended FROM catalyst_job").fetchone()

    over = ("failed", None, "browser_policy_changed")
    with pg.transaction(force_rollback=True):
        recovery.expired(pg, reg, owner)
        assert now() == over
    with pg.transaction(force_rollback=True):
        # the paid answer is lost: the job does not end in silence, and the talk still shows it
        pg.execute("UPDATE catalyst_step SET dispatched=true,uncertain=true WHERE step='critique'")
        recovery.expired(pg, reg, owner)
        assert now() == ("waiting_user", None, None)
        shown = jobs.inspect(pg, reg, owner, job)
        assert [s["reason"] for s in shown["steps"] if s["step"] == "critique"] == ["unconfirmed_dispatch"]
        assert (shown["held"], shown["proposal"]) == (None, None)
    # held by an earlier service: the next try ends it instead of moving the time for ever
    pg.execute("UPDATE catalyst_step SET status='interrupted'")
    pg.execute("UPDATE catalyst_job SET state='paused',held='browser_policy_changed',retry_at=now()")
    assert not recovery.tick(state.pool.connection, reg, owner, lambda: True)
    assert now() == over
    assert client.get(BASE + "jobs/" + job).json()["ended"] == "browser_policy_changed"


def test_browser_rules_saved_while_a_research_asks_end_it_at_once(case, pg):
    client, request, _ = case
    route = BASE + "research/browser"

    def start(name, words):
        offer = client.post(OFFERS, json={**request, "words": words}).json()
        begun = client.post(DECISIONS, json={**decision(offer, "once"), "client_key": name})
        assert begun.status_code == 200, begun.text
        return begun.json()["id"]

    local, web = start("local", ""), start("web", "MLP perception")
    asked = {"id": "q", "step": "critique", "switch": "provider_refused", "clients": [], "cost": None}
    pg.execute("UPDATE catalyst_job SET state='waiting_user',proposal=%s::jsonb", (json.dumps(asked),))
    client.put(route, json={**client.get(route).json(), "denied": ["blocked.example"]}).raise_for_status()
    # only the second one was agreed to under the old rules: no answer to its question could move it
    now = {job: over for job, *over in pg.execute("SELECT id::text,state,ended FROM catalyst_job")}
    assert now == {local: ["waiting_user", None], web: ["failed", "browser_policy_changed"]}
    assert client.get(BASE + "jobs/" + web).json()["ended"] == "browser_policy_changed"


def test_six_long_records_fit_a_research_after_consent(monkeypatch):
    """Whole records of 4000 Cyrillic characters are cut to the budget of the mode, not refused as plan_limit."""
    from types import SimpleNamespace
    from uuid import uuid4

    from amemo.catalyst import dispatch, jobs, orchestrator, research, resources, scope, tariffs

    crystal = str(uuid4())
    sources = [{"atom": str(uuid4()), "crystal": crystal, "revision": str(uuid4()), "number": 1, "field": "body",
                "language": "ru", "start": 0, "end": 4000, "quote": "ж" * 4000} for _ in range(6)]
    spec = {"context": {"scope": {"crystals": [crystal], "atoms": [s["atom"] for s in sources]}}, "sources": "d",
            "epoch": 1, "browser_generation": None, "words": [], "url": None, "dynamic": False, "action": "read"}

    class Conn:
        def execute(self, sql, args=()):
            row = (spec,) if "catalyst_research_offer" in sql else None
            return SimpleNamespace(fetchone=lambda: row, fetchall=lambda: [])

    monkeypatch.setattr(research, "context_snapshot", lambda conn, owner, ctx: {
        "scope": ctx["scope"], "revision": {}, "inputs": {"sources": sources, "message": "?", "documents": []},
        "tools": []})
    monkeypatch.setattr(jobs, "digest", lambda snap: "d")
    monkeypatch.setattr(tariffs, "signins", lambda conn: [dispatch.Connection()])
    monkeypatch.setattr(scope, "current_step", lambda: SimpleNamespace(epoch=1))
    monkeypatch.setattr(resources, "settings", lambda conn, owner, **kw: {"mode": "balanced"})
    registry = dispatch.default_registry()
    offer = str(uuid4())
    snap = registry.resolvers["research"](Conn(), "owner", {**spec["context"], "offer": offer})
    assert orchestrator.sent(snap["inputs"]) <= resources.CONTEXT_BYTES["balanced"]
    assert snap["inputs"]["cut"] == 6
    jobs.build(registry, "research", snap, {"mode": "balanced"})


def test_p11_6_a_research_source_with_a_doi_or_an_address_makes_or_finds_a_card(pg, store, docs, monkeypatch):
    from amemo import db
    from amemo.catalyst.research import card_for
    from test_service_write import PERSON

    monkeypatch.setenv("AMEMO_BACKEND", "none")
    db.prepare(pg)
    kb = pg
    crystal = kb.execute("SELECT id FROM crystal ORDER BY created_at LIMIT 1").fetchone()[0]
    first = card_for(kb, store, docs, "https://doi.org/10.1234/Wind.7", agent=PERSON, crystal=crystal)
    assert first and card_for(kb, store, docs, "doi:10.1234/wind.7", agent=PERSON, crystal=crystal) == first
    bib = kb.execute("SELECT payload -> 'bib' FROM atom_current WHERE atom_id = %s", (first[4:],)).fetchone()[0]
    assert bib["DOI"] == "10.1234/wind.7"
    page = card_for(kb, store, docs, "https://example.org/wind-loads", agent=PERSON, crystal=crystal)
    assert page and page != first
    assert card_for(kb, store, docs, "https://example.org/wind-loads", agent=PERSON, crystal=crystal) == page
    assert card_for(kb, store, docs, "a page of a book", agent=PERSON, crystal=crystal) is None
