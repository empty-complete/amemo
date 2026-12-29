"""Drive the same HTTP preview, confirmation, durable worker and report paths as the desktop."""

import hashlib
import json

import pytest

from amemo import crystals, needs, records
from amemo.agents import accounts
from amemo.catalyst import jobs, recovery
from amemo.catalyst.revision import findings, passes, reports
from amemo.maintenance import executors
from amemo.maintenance.attest import ModelEvidence
from merge_support import link

API = "/api/v1/catalyst"
PREVIEW, DIALOGUE, REPORTS = API + "/revision/preview", API + "/dialogue", API + "/reports"


def note(pg, title, *, body=None, tags=(), crystal=None, old=None, private=False):
    payload = {
        "kind": "note",
        "label": {"en": title},
        "body": {"en": body or title},
        "summary_plain": {"en": title},
        "tags": list(tags),
        "basis": "assumed",
    }
    if private:
        payload["scope"] = {"visibility": "private"}
    return (
        records.commit(
            pg, [records.Item("atom", payload, record_id=old)], crystal=crystal, agent="person:ann"
        )
        .revisions[0]
        .record_id
    )


class Audit:
    def __init__(self, client, pg):
        self.client, self.pg, self.calls = client, pg, []
        self.crystal = str(crystals.main_id(pg))
        self.state = client.app.state
        self.answer = self.finding
        self.state.catalyst_registry.complete = self.complete

    def finding(self, inputs):
        cite = inputs["sources"][0]
        return [
            {
                "kind": "attribution",
                "claim": cite["quote"],
                "alternative": "Another source may exist",
                "status": "needs_context",
                "limitations": "Selected excerpts",
                "action": "verify",
                "evidence": [cite],
            }
        ]

    def complete(self, choice, keys, instruction, inputs, parents, attempt):
        assert len({s["atom"] for s in inputs["sources"]}) <= 4
        self.calls.append((inputs, choice.model, parents))
        return (
            json.dumps({"findings": self.answer(inputs)}),
            ModelEvidence(
                choice.client,
                choice.model,
                choice.model,
                "observed",
                str(attempt),
                str(attempt),
                (choice.model,),
            ),
            60,
        )

    def preview(self, atoms=None, *, mode="incremental", sources=None, crystals=None):
        selection = {
            "crystals": crystals or [self.crystal],
            "atoms": None if atoms is None else list(map(str, atoms)),
        }
        r = self.client.post(
            PREVIEW, json={"scope": selection, "language": "en", "sources": sources or [], "mode": mode}
        )
        assert r.status_code == 200, r.text
        return r.json()

    def start(self, offer):
        context = dict(
            message="/deep_revision", sources=[], scope=offer["scope"], report=offer["report"], confirm=True
        )
        request = dict(thread=None, intent="deep_revision", client_key=offer["report"], context=context)
        reply = self.client.post(DIALOGUE, json=request)
        assert reply.status_code == 200, reply.text
        assert self.client.post(DIALOGUE, json=request).json() == reply.json()
        return reply.json()

    def tick(self):
        return recovery.tick(
            self.state.pool.connection, self.state.catalyst_registry, self.state.catalyst_owner, lambda: True
        )

    def finish(self, offer):
        for _ in range(offer["max_calls"] + 3):
            if not self.tick():
                break
        r = self.client.get(REPORTS + "/" + offer["report"])
        assert r.status_code == 200, r.text
        return r.json()


@pytest.fixture
def audit(serve, pg, monkeypatch, tmp_path):
    # documents of these tests lie in tmp_path without a copy (lit-1): the service reads them there
    client = serve({"AMEMO_DOCS": str(tmp_path)})
    assert client.post(PREVIEW, json={}).status_code == 403
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"})
    accounts.add(pg, "openai", "Revision account", "fixture-key")
    client.put(API + "/settings", json={"cost": 100000, "calls": 1000, "tokens": 10000000}).raise_for_status()
    return Audit(client, pg)


def knowledge_state(pg):
    tables = (
        "atom",
        "atom_revision",
        "link",
        "status_log",
        "distinct_pair",
        "record_merge",
        "review_item",
        "verification",
        "retrieval",
        "retrieval_item",
        "atom_use",
        "maintenance_state",
        "maintenance_run",
        "catalyst_memory",
        "catalyst_memory_item",
        "link_proposal",
        "changeset",
    )
    return {
        t: pg.execute(
            f"SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)),'[]') FROM {t} r"
        ).fetchone()
        for t in tables
    }


def test_http_readonly_snapshot_resumes_exact_fragment_after_crash(audit, pg):
    a = note(pg, "Position", body="Hidden preamble. Only this. Hidden afterword.")
    other = note(pg, "Should stay outside", crystal=crystals.create(pg, "Other", agent="person:ann")["id"])
    (s,) = audit.client.post(DIALOGUE + "/context", json={"atoms": [str(a)], "language": "en"}).json()[
        "sources"
    ]
    pos = s["quote"].index("Only this.")
    s.update(start=pos, end=pos + 10, quote="Only this.")
    before_preview = knowledge_state(pg)
    offer = audit.preview([a, other], sources=[s])
    assert offer["atoms"] == 1
    receipt = audit.start(offer)
    assert knowledge_state(pg) == before_preview
    later = note(pg, "Added after preview")
    before = knowledge_state(pg)
    for _ in range(2):
        assert audit.tick()
    assert len(audit.calls) == 2
    # A new worker claims the same durable job and never repeats a settled invocation.
    from amemo.catalyst.dispatch import default_registry

    audit.state.catalyst_registry = default_registry()
    audit.state.catalyst_registry.complete = audit.complete
    result = audit.finish(offer)
    assert result["state"] == "completed" and len(audit.calls) == 6
    assert result["coverage"] == dict(
        atoms=1, structural=1, model=1, reused=0, skipped=0, pending=0, uncertain=0, completed_checks=6
    )
    for inputs, _, _ in audit.calls:
        assert inputs["sources"] == [s]
        assert "Hidden" not in json.dumps(inputs) and str(later) not in json.dumps(inputs)
    assert knowledge_state(pg) == before
    assert pg.execute(
        "SELECT cursor_atom FROM catalyst_report WHERE job=%s", (receipt["id"],)
    ).fetchone() == (a,)
    assert audit.client.delete("/api/v1/chat/threads/linker/" + receipt["thread"]).status_code == 200
    assert audit.client.get(REPORTS + "/" + offer["report"]).json()["findings"] == result["findings"]
    assert audit.client.delete(REPORTS + "/" + offer["report"]).json() == {"deleted": True}
    assert audit.client.get(REPORTS + "/" + offer["report"]).status_code == 404
    assert pg.execute(
        "SELECT count(*) FROM catalyst_report_dependency WHERE report=%s", (offer["report"],)
    ).fetchone() == (0,)


def test_empty_explicit_scope_and_unconfirmed_request_never_expand(audit, pg):
    a = note(pg, "Visible")
    for selected in ({"crystals": [audit.crystal], "atoms": []}, {"crystals": [], "atoms": None}):
        body = {"scope": selected, "language": "en", "sources": [], "mode": "full"}
        assert audit.client.post(PREVIEW, json=body).json()["code"] == "empty_selection"
    full = audit.client.post(
        PREVIEW, json={"scope": None, "language": "en", "sources": [], "mode": "full"}
    ).json()
    assert full["atoms"] >= 1 and full["scope"]["atoms"] is None
    offer = audit.preview([a])
    ctx = dict(
        report=offer["report"], sources=[], scope=offer["scope"], message="/deep_revision", confirm=False
    )
    assert (
        audit.client.post(
            DIALOGUE, json=dict(thread=None, client_key="reject", intent="deep_revision", context=ctx)
        ).status_code
        == 400
    )
    assert not audit.calls and pg.execute("SELECT count(*) FROM catalyst_job").fetchone() == (0,)


def test_changed_edge_and_new_candidate_reopen_prior_topics_while_unrelated_is_reused(audit, pg):
    a, b = note(pg, "Early thesis", tags=["copper"]), note(pg, "Later thesis", tags=["copper"])
    isolated = note(pg, "Unrelated")
    first = audit.preview()
    audit.start(first)
    baseline = audit.finish(first)
    assert baseline["state"] == "completed"
    # the baseline's reviewer ran on the same model: a report made of its reused pages says so too
    pg.execute("UPDATE catalyst_step SET result = result || '{\"independent\": false}'::jsonb "
               "WHERE role='reviewer' AND status='completed'")
    count = len(audit.calls)
    unchanged = audit.preview()
    audit.start(unchanged)
    reused = audit.finish(unchanged)
    assert reused["independent"] is False
    assert len(audit.calls) == count and reused["coverage"]["model"] == 0
    assert reused["findings"] == baseline["findings"] and reused["coverage"]["reused"] == first["atoms"]

    c = note(pg, "Counterexample", tags=["copper"])
    link(pg, "see_also", a, b)
    changed = audit.preview()
    audit.start(changed)
    result = audit.finish(changed)
    assert {s["anchor"] for s, _, _ in audit.calls[count:]} == set(map(str, (a, b, c)))
    assert result["coverage"]["reused"] >= 1 and str(isolated) not in {
        s["anchor"] for s, _, _ in audit.calls[count:]
    }
    full = audit.client.post(PREVIEW, json={"prior": changed["report"], "mode": "full"}).json()
    audit.start(full)
    repeated = audit.finish(full)
    assert repeated["coverage"]["reused"] == 0 and repeated["findings"] == result["findings"]
    compared = audit.client.get(REPORTS + "/" + full["report"], params={"against": first["report"]}).json()[
        "comparison"
    ]
    assert {c["change"] for c in compared} >= {"new", "persistent"}
    # the reused pages keep their same-model note after the earlier report is deleted
    audit.client.delete(REPORTS + "/" + first["report"]).raise_for_status()
    assert audit.client.get(REPORTS + "/" + unchanged["report"]).json()["independent"] is False


def test_revoked_pages_disappear_from_both_sides_and_job_respects_budget(audit, pg):
    a = note(pg, "Confidential hypothesis")
    offer = audit.preview([a])
    receipt = audit.start(offer)
    audit.client.put(API + "/settings", json={"cost": 0}).raise_for_status()
    assert not audit.tick()
    current = audit.client.get(REPORTS + "/" + offer["report"]).json()
    assert current["state"] == "waiting_user" and current["coverage"]["model"] == 0
    assert current["job"]["proposal"]["switch"] == "key_budget" and current["job"]["proposal"]["manual"]
    assert not audit.calls
    audit.client.put(API + "/settings", json={"cost": 100000}).raise_for_status()
    result = audit.finish(offer)
    assert result["state"] == "completed"
    denied = audit.client.put(
        "/api/v1/rights", json={"version": 0, "who": "catalyst", "crystal": audit.crystal, "mode": "deny"}
    )
    assert denied.status_code == 200
    assert audit.client.get(REPORTS).json() == {"reports": []}
    assert (
        audit.client.get(REPORTS + "/" + offer["report"], params={"against": offer["report"]}).status_code
        == 404
    )
    assert audit.client.get(DIALOGUE + "/threads/" + receipt["thread"]).json()["items"] == []


def test_a_check_the_service_holds_says_why_and_asks_before_it_spends_again(audit, pg):
    offer = audit.preview([note(pg, "Only page")])
    audit.start(offer)
    settings, report = API + "/settings", REPORTS + "/" + offer["report"]
    usual = audit.client.get(settings).json()["mode"]

    def tried(mode):
        """The service looks again after the mode was saved: no step runs, the report and the news say why."""
        audit.client.put(settings, json={"mode": mode}).raise_for_status()
        pg.execute("UPDATE catalyst_job SET retry_at=now()")
        assert not audit.tick() and not audit.tick() and not audit.calls
        job = audit.client.get(report).json()["job"]
        assert (job["state"], job["proposal"]) == ("paused", None)
        (asked,) = needs._paid(needs.Call(pg, None, "person:ann", owner=audit.state.catalyst_owner))
        assert (asked.values["id"], asked.values["reason"]) == (job["id"], job["held"])
        assert asked.values["text"] is None and asked.values["intent"] == "deep_revision"
        assert pg.execute("SELECT retry_at>now() FROM catalyst_job").fetchone() == (True,)
        return job

    assert tried("economy")["held"] == "method_changed"
    assert tried(usual)["held"] == "ready"
    assert tried("economy")["held"] == "method_changed"     # changed once more before the press
    job = tried(usual)
    assert job["held"] == "ready" and tried(usual)["version"] == job["version"]
    pg.execute("UPDATE catalyst_job SET deadline=now()")
    assert tried(usual)["version"] == job["version"]        # an open question has no deadline
    audit.client.post(API + "/jobs/" + job["id"] + "/actions", json=dict(
        action="resume", action_key="go", expected_version=job["version"])).raise_for_status()
    # the paid answer of a page is lost: its step stays inside, the job says it, and nothing sends the page again
    pg.execute("UPDATE catalyst_job SET state='waiting_user'")
    lost = [audit.client.get(url).json() for url in (report, API + "/jobs/" + job["id"])]
    assert [j["held"] for j in (lost[0]["job"], lost[1])] == ["unconfirmed_dispatch"] * 2
    pg.execute("UPDATE catalyst_job SET state='queued'")
    assert audit.finish(offer)["state"] == "completed"


def test_a_held_check_goes_on_by_itself_when_no_open_step_can_go_to_a_key(audit, pg, monkeypatch):
    monkeypatch.setattr(executors, "available", lambda client, env=None: None if client == "claude-code"
                        else "executor_missing")
    settings = API + "/settings"
    now = audit.client.get(settings).json()
    # the first step of a page goes to the key, the others to the subscription
    roles = {role: next(c for c in now["choices"][role]
                        if c["client"] == ("codex-api" if role == "linker" else "claude-code"))
             for role in passes.CHECKS}
    audit.client.put(settings, json={"roles": roles}).raise_for_status()
    offer = audit.preview([note(pg, "Only page")])
    job = audit.start(offer)["id"]
    assert audit.tick()
    assert pg.execute("SELECT step LIKE '%/linker' AND status='completed' FROM catalyst_step").fetchall() == [(True,)]
    audit.client.put(settings, json={"mode": "economy"}).raise_for_status()
    assert not audit.tick()
    audit.client.put(settings, json={"mode": now["mode"]}).raise_for_status()

    def tried():
        pg.execute("UPDATE catalyst_job SET retry_at=now()")
        assert jobs.claim(pg, audit.state.catalyst_registry, audit.state.catalyst_owner, job, lambda: True) is None
        return pg.execute("SELECT state,held FROM catalyst_job").fetchone()

    with pg.transaction(force_rollback=True):
        # with the paid answer lost the page can never end: nothing more is spent on it
        pg.execute("UPDATE catalyst_step SET status='interrupted',uncertain=true,response=NULL")
        assert tried() == ("waiting_user", None)
    with pg.transaction(force_rollback=True):
        pg.execute("UPDATE catalyst_step SET status='failed',response=NULL")
        assert tried() == ("paused", "ready")       # the step on the key would run again
    assert tried() == ("queued", None)
    assert audit.finish(offer)["state"] == "completed"


def test_a_held_check_names_the_reason_of_its_last_try(audit, pg, monkeypatch):
    monkeypatch.setattr(executors, "available", lambda client, env=None: "executor_missing")
    offer = audit.preview([note(pg, "Only page")])
    audit.start(offer)
    (key,) = [a["id"] for a in accounts.listing(pg)["openai"] if a["kind"] == "api_key"]
    accounts.remove(pg, "openai", key)

    def tried():
        pg.execute("UPDATE catalyst_job SET retry_at=now()")
        assert not audit.tick() and not audit.calls
        return pg.execute("SELECT held,version FROM catalyst_job").fetchone()

    held, version = tried()
    assert held == "connection_required"
    assert tried() == (held, version)       # the same reason is no news
    # another key is another method: a sign-in would change nothing any more
    accounts.add(pg, "openai", "Another account", "another-fixture-key")
    assert tried() == ("method_changed", version + 1)


def test_private_replacement_after_snapshot_and_incomplete_page_do_not_count_as_resolution(audit, pg):
    a, b = note(pg, "First"), note(pg, "Second")
    offer = audit.preview()
    audit.start(offer)
    for _ in range(6):
        assert audit.tick()
    assert audit.tick()  # One specialist on the next page, without the independent review.
    job = audit.client.get(REPORTS + "/" + offer["report"]).json()["job"]
    r = audit.client.post(
        API + "/jobs/" + job["id"] + "/actions",
        json=dict(action="cancel", action_key="stop", expected_version=job["version"]),
    )
    assert r.json()["state"] == "partial"
    partial = audit.client.get(REPORTS + "/" + offer["report"]).json()
    assert partial["coverage"]["completed_checks"] == 6 and partial["coverage"]["pending"] >= 1
    nxt = audit.preview()
    audit.start(nxt)
    note(pg, "Second", old=b, private=True)
    count = len(audit.calls)
    result = audit.finish(nxt)
    # plan 04 T3: the repeat takes the page the stopped revision reviewed (First); Second is new work
    assert result["coverage"]["atoms"] == nxt["atoms"] - 1 and result["coverage"]["reused"] == 1
    # The privacy trigger revokes the entire job epoch. No new call may
    # consume the old consent, even for an unrelated page that stayed visible.
    assert pg.execute("SELECT state FROM catalyst_job WHERE id=%s", (result["job"]["id"],)).fetchone() == (
        "paused",
    )
    assert len(audit.calls) == count
    fresh = audit.preview()
    assert fresh["atoms"] == nxt["atoms"] - 1
    audit.start(fresh)
    # the privacy trigger moved the epoch: nothing of the old consent is reused, every page is read again
    done = audit.finish(fresh)
    assert done["state"] == "completed" and done["coverage"]["reused"] == 0
    assert all(str(b) not in json.dumps(s) for s, _, _ in audit.calls[count:])
    assert any(s["anchor"] == str(a) for s, _, _ in audit.calls[count:])
    assert reports.compare({"claim": "Old"}, None, False) == "unverified"


def test_reviewer_distinguishes_chronology_and_disagreement_and_counts_one_original_per_work():
    def doc(id_, edition):
        return {
            "object": "work",
            "id": id_,
            "edition": edition,
            "role": "primary",
            "verdict": "ok",
            "page": 5,
            "quote_hash": hashlib.sha256(b"claim").hexdigest(),
        }

    inputs = {
        "anchor": "a",
        "observations": [
            {"atom": "a", "documents": [doc("first", 1)]},
            {"atom": "b", "documents": [doc("second", 2)]},
        ],
    }
    cites = [{"atom": "a", "quote": "claim"}, {"atom": "b", "quote": "claim"}]
    chron, clash = list(
        findings.reviewed(
            [{"kind": "refinement", "evidence": cites}, {"kind": "contradiction", "evidence": cites}], inputs
        )
    )
    assert chron[0] != clash[0] and chron[1]["primary_count"] == clash[1]["primary_count"] == 1
    assert {d["edition"] for d in chron[1]["documents"]} == {1, 2}
    assert (
        next(
            findings.reviewed(
                [{"kind": "attribution", "evidence": [{"atom": "a", "quote": "other"}]}], inputs
            )
        )[1]["primary_count"]
        == 0
    )


def test_research_handoff_rechecks_owner_sources_and_freshness(audit, pg):
    from amemo.catalyst.dispatch import Refused

    a = note(pg, "One finding")
    offer = audit.preview([a])
    audit.start(offer)
    result = audit.finish(offer)
    topic = result["findings"][0]["topic"]
    args = (audit.state.catalyst_owner, offer["report"], topic)
    handoff = reports.selected_finding(pg, *args)
    assert handoff["finding"]["evidence"] == result["findings"][0]["evidence"]
    assert handoff["fingerprint"] == reports.selected_finding(pg, *args)["fingerprint"]
    with pytest.raises(Refused):
        reports.selected_finding(pg, "other/person:ann", offer["report"], topic)
    before = pg.execute("SELECT count(*) FROM catalyst_job").fetchone()
    preview = audit.client.post(API + "/research/offers", json={
        "finding": {"report": offer["report"], "topic": topic},
        "topic": "One finding", "words": "", "action": "develop", "cost": 100,
    })
    assert preview.status_code == 200, preview.text
    consent = preview.json()
    assert consent["sources"] == handoff["finding"]["evidence"]
    assert consent["cost"] == 100 and consent["status"] == "offered"
    assert pg.execute("SELECT count(*) FROM catalyst_job").fetchone() == before
    note(pg, "Revised", old=a)
    with pytest.raises(Refused):
        reports.selected_finding(pg, *args)
    rejected = audit.client.post(API + "/research/decisions", json={
        "id": consent["id"], "fingerprint": consent["fingerprint"], "decision": "once",
        "client_key": "do-not-release-stale-evidence",
    })
    assert rejected.status_code == 404 and rejected.json()["code"] == "finding_unavailable"
    assert pg.execute("SELECT count(*) FROM catalyst_job").fetchone() == before


def test_replacing_shared_document_and_activating_schema_invalidates_verified_units(
    audit, pg, tmp_path, store
):
    from amemo import objects
    from amemo.catalyst.dispatch import Refused

    file = tmp_path / "source.txt"
    file.write_text("First edition.")
    first = objects.ingest(pg, store, tmp_path, file.name, agent="person:ann")
    a = records.commit(
        pg,
        [
            records.Item(
                "atom",
                {
                    "kind": "note",
                    "label": {"en": "Document"},
                    "summary_plain": {"en": "First edition."},
                    "body": {"en": "First edition."},
                    "sources": [
                        {
                            "object": first.ref,
                            "digest": first.digest,
                            "object_version": 1,
                            "role": "primary",
                            "quote": "First edition.",
                        }
                    ],
                },
            )
        ],
        agent="person:ann",
    ).revisions[0]
    pg.execute(
        "UPDATE source SET verdict='ok',page=1,checked_at=clock_timestamp() WHERE atom_revision_id=%s",
        (a.revision_id,),
    )
    initial = audit.preview([a.record_id])
    audit.start(initial)
    result = audit.finish(initial)
    (finding,) = result["findings"]
    assert finding["primary_count"] == 1 and finding["documents"][0]["edition"] == 1
    count = len(audit.calls)
    file.write_text("Revised edition.")
    second = objects.ingest(pg, store, tmp_path, file.name, agent="person:ann")
    assert second.object_id == first.object_id and second.n == 2
    with pytest.raises(Refused):
        reports.selected_finding(pg, audit.state.catalyst_owner, initial["report"], finding["topic"])
    revised = audit.preview([a.record_id])
    audit.start(revised)
    assert audit.finish(revised)["coverage"]["reused"] == 0 and len(audit.calls) == count + 6
    offer = audit.client.post(
        DIALOGUE + "/preview",
        json={"command": "ontology", "crystal": audit.crystal, "request": {"builtin": "research"}},
    ).json()["preview"]
    audit.client.post(
        "/api/v1/crystals/" + audit.crystal + "/ontology/apply", json={"preview": offer["preview"]}
    ).raise_for_status()
    new_schema = audit.preview([a.record_id])
    audit.start(new_schema)
    assert audit.finish(new_schema)["coverage"]["reused"] == 0 and len(audit.calls) == count + 12


def _cited_document(pg, store, tmp_path):
    from amemo import objects

    file = tmp_path / "source.txt"
    file.write_text("First edition.")
    doc = objects.ingest(pg, store, tmp_path, file.name, agent="person:ann")
    source = {"object": doc.ref, "digest": doc.digest, "object_version": 1, "role": "primary", "quote": "First edition."}
    payload = {"kind": "note", "label": {"en": "Document"}, "summary_plain": {"en": "First edition."},
               "body": {"en": "First edition."}, "sources": [source]}
    cited = records.commit(pg, [records.Item("atom", payload)], agent="person:ann").revisions[0].record_id
    return file, doc, cited


def _marks(audit, offer):
    findings = audit.client.get(REPORTS + "/" + offer["report"]).json()["findings"]
    return {f["evidence"][0]["atom"]: f["document_changed"] for f in findings}


def _revise(audit, atoms):
    offer = audit.preview(atoms)
    audit.start(offer)
    audit.finish(offer)
    return offer


def _replace(audit, doc, expected, content):
    path = f"/api/v1/documents/{doc.object_id}"
    staged = audit.client.post(path + "/attachments", content=content,
                               headers={"Content-Type": "application/octet-stream"})
    staged.raise_for_status()
    audit.client.post(path + "/versions", json={"expected_version": expected, "attachment": staged.json()["attachment"]}
                      ).raise_for_status()


def test_a_panel_edition_marks_only_findings_whose_own_evidence_read_it(audit, pg, tmp_path, store):
    file, doc, cited = _cited_document(pg, store, tmp_path)
    # selected together, each atom is the other's neighbour: the neighbour's document does not mark this finding
    other = note(pg, "Unrelated")
    offer = _revise(audit, [cited, other])
    assert _marks(audit, offer) == {str(cited): False, str(other): False}
    _replace(audit, doc, 1, b"Second edition.")
    assert _marks(audit, offer) == {str(cited): True, str(other): False}
    # editions A, B, A: the newest content is the one the finding read
    _replace(audit, doc, 2, file.read_bytes())
    assert _marks(audit, offer) == {str(cited): False, str(other): False}


def test_an_edition_from_the_documents_folder_marks_until_a_revision_sees_it(audit, pg, tmp_path, store):
    from amemo import objects

    file, doc, cited = _cited_document(pg, store, tmp_path)
    first = _revise(audit, [cited])
    assert _marks(audit, first) == {str(cited): False}
    file.write_text("Revised edition.")
    assert objects.ingest(pg, store, tmp_path, file.name, agent="person:ann").n == 2
    assert _marks(audit, first) == {str(cited): True}
    # a repeated revision saw edition 2: it is not marked, until edition 3 arrives
    again = _revise(audit, [cited])
    assert _marks(audit, again) == {str(cited): False}
    file.write_text("Third edition.")
    assert objects.ingest(pg, store, tmp_path, file.name, agent="person:ann").n == 3
    assert _marks(audit, again) == {str(cited): True} and _marks(audit, first) == {str(cited): True}


def test_independent_reviewer_reopens_unverified_evidence_once_and_reports_partial(audit, pg):
    a = note(pg, "Early thesis", body="Originally all observations fit the rule.")
    b = note(pg, "Refinement", body="The later edition explicitly limits the rule to dry samples.")

    def analyse(inputs):
        return [
            {
                "kind": "refinement",
                "claim": "A later limit is not a contradiction.",
                "status": "refined",
                "alternative": "The observations concern distinct samples.",
                "limitations": "Only two excerpts.",
                "action": "compare_revisions",
                "evidence": inputs["sources"],
            },
            {
                "kind": "contradiction",
                "claim": "The readings might conflict.",
                "status": "unresolved",
                "alternative": "The dates may differ.",
                "limitations": "The second source is missing.",
                "action": "seek_source",
                "evidence": inputs["sources"][:1],
            },
        ]

    audit.answer = analyse
    offer = audit.preview([a, b])
    audit.start(offer)
    result = audit.finish(offer)
    assert result["state"] == "partial" and result["coverage"]["uncertain"] == 2
    assert len(audit.calls) == 14
    refined = next(f for f in result["findings"] if f["kind"] == "refinement")
    assert len(refined["evidence"]) == 2 and refined["status"] == "refined"
    assert all(f["unverified"] for f in result["findings"] if f["kind"] == "contradiction")
    assert result["independent"] is True
    pg.execute("UPDATE catalyst_step SET result = result || '{\"independent\": false}'::jsonb "
               "WHERE role='reviewer' AND status='completed'")
    same = audit.client.get(REPORTS + "/" + offer["report"]).json()
    assert same["independent"] is False
    assert same["stopped"] is None or same["state"] == "partial"
    pg.execute("UPDATE catalyst_step SET status='failed', reason='provider_limit' "
               "WHERE attempt_id=(SELECT attempt_id FROM catalyst_step WHERE role='reviewer' ORDER BY attempt_id DESC LIMIT 1)")
    stopped = audit.client.get(REPORTS + "/" + offer["report"]).json()
    # every page was reached: a refusal on the way is not why the revision stopped
    assert stopped["state"] == "partial" and stopped["stopped"] is None
    step, = pg.execute("SELECT step FROM catalyst_step WHERE role='reviewer' ORDER BY attempt_id DESC LIMIT 1").fetchone()
    pg.execute("DELETE FROM catalyst_revision_unit WHERE report=%s AND atom::text=split_part(%s,'/',1)",
               (offer["report"], step))
    pending = audit.client.get(REPORTS + "/" + offer["report"]).json()
    assert pending["coverage"]["pending"] == 1 and pending["stopped"] == "provider_limit"


def test_structural_pass_is_deterministic_and_needs_no_model():
    def cite(atom):
        return {"atom": atom, "quote": atom.upper(), "field": "body", "language": "en", "start": 0, "end": 1}

    items = {
        "a": ("m", {"body_key": "x", "kind_known": False, "unconfirmed_sources": True, "link_crystals": {"o": 3},
                    "edges": [{"src": "a", "dst": "b", "valid": False, "cross_crystal": True},
                              {"src": "c", "dst": "a", "valid": True, "cross_crystal": True}]}),
        "b": ("o", {"body_key": "x", "kind_known": True}),
        "c": ("o", {"body_key": "y", "kind_known": True}),
    }
    sources = [cite("a"), cite("b"), cite("c")]
    found = findings.structural("a", items, sources)
    assert found == findings.structural("a", items, sources)
    kinds = {body["kind"]: {s["atom"] for s in body["evidence"]} for _, body in found}
    assert kinds == {"duplicate": {"a", "b"}, "unknown_kind": {"a"}, "invalid_link": {"a", "b"},
                     "unconfirmed_source": {"a"}, "placement": {"a", "b", "c"}}
    assert all(body["structural"] and body["claim"] == "A" and not body["unverified"] for _, body in found)
    # the same pair seen from the other page is the same topic
    assert {t for t, b in found if b["kind"] == "duplicate"} == {
        t for t, b in findings.structural("b", items, sources) if b["kind"] == "duplicate"}
    # a topic names only its records: other neighbours on the page or a third link change nothing
    def topic(found, kind):
        return {t for t, b in found if b["kind"] == kind}
    alone = {k: v for k, v in items.items() if k != "c"}
    more = {**items, "a": ("m", {**items["a"][1], "link_crystals": {"o": 4}})}
    for kind in ("placement", "duplicate"):
        assert topic(found, kind) == topic(findings.structural("a", alone, sources), kind) == topic(
            findings.structural("a", more, sources), kind)
    # a selected fragment carries no pinned metadata: nothing to check structurally
    assert findings.structural("a", {"a": ("m", {})}, [cite("a")]) == []

    def kinds_of(found):
        return {body["kind"] for _, body in found}
    # a merged, rejected or deprecated copy is resolved already, and so is a pair the person called different
    for status in findings.RETIRED:
        retired = {**items, "b": ("o", {**items["b"][1], "status": status})}
        assert "duplicate" not in kinds_of(findings.structural("a", retired, sources))
        assert "duplicate" not in kinds_of(findings.structural("b", retired, sources))
    assert "duplicate" not in kinds_of(findings.structural("a", items, sources, frozenset({frozenset("ab")})))
    # links the page does not show count too: one link inside the record's own crystal keeps it in place
    spread = {**items, "a": ("m", {**items["a"][1], "link_crystals": {"o": 3, "m": 1}})}
    assert "placement" not in kinds_of(findings.structural("a", spread, sources))
    assert "placement" not in kinds_of(findings.structural("a", {**items, "a": ("m", {**items["a"][1],
                                                                 "link_crystals": {"o": 2, "n": 1}})}, sources))


def test_structural_pass_reports_a_duplicate_the_models_did_not_name(audit, pg):
    a = note(pg, "Copper", body="Copper conducts heat well.")
    b = note(pg, "Copper again", body="Copper conducts heat well.")
    audit.answer = lambda inputs: []
    offer = audit.preview([a, b])
    audit.start(offer)
    result = audit.finish(offer)
    assert result["state"] == "completed" and result["coverage"]["structural"] == 2
    (duplicate,) = [f for f in result["findings"] if f["kind"] == "duplicate"]
    assert duplicate["structural"] and {s["atom"] for s in duplicate["evidence"]} == {str(a), str(b)}


def test_vanished_topic_is_resolved_only_after_its_pages_were_reviewed_again(audit, pg):
    a = note(pg, "Claim to recheck")
    first = audit.preview([a])
    audit.start(first)
    (finding,) = audit.finish(first)["findings"]
    audit.answer = lambda inputs: []

    def repeat():
        offer = audit.client.post(PREVIEW, json={"prior": first["report"], "mode": "full"}).json()
        audit.start(offer)
        assert audit.finish(offer)["findings"] == []
        return offer

    def change(offer):
        reply = audit.client.get(REPORTS + "/" + offer["report"], params={"against": first["report"]})
        (row,) = reply.json()["comparison"]
        assert row["topic"] == finding["topic"]
        return row["change"]

    # nothing changed: the model only stopped naming it
    assert change(repeat()) == "unverified"
    note(pg, "Claim to recheck", body="Claim to recheck, corrected", old=a)
    again = repeat()
    assert change(again) == "resolved"
    # a page that was skipped (or only reused) in the later report proves nothing
    pg.execute("UPDATE catalyst_revision_unit SET outcome='skipped' WHERE report=%s", (again["report"],))
    assert change(again) == "unverified"


def test_declined_finding_stays_declined_after_reload(audit, pg):
    a = note(pg, "Finding to dismiss")
    offer = audit.preview([a])
    audit.start(offer)
    (finding,) = audit.finish(offer)["findings"]
    assert finding["declined"] is False
    url = REPORTS + "/" + offer["report"] + "/declined"
    before = knowledge_state(pg)
    reply = audit.client.post(url, json={"topic": finding["topic"], "declined": True})
    assert reply.json() == {"topic": finding["topic"], "declined": True}
    assert audit.client.post(url, json={"topic": finding["topic"], "declined": True}).json()["declined"] is True
    assert knowledge_state(pg) == before
    (reloaded,) = audit.client.get(REPORTS + "/" + offer["report"]).json()["findings"]
    assert reloaded["declined"] is True
    assert audit.client.post(url, json={"topic": "0" * 64, "declined": True}).status_code == 404
    audit.client.post(url, json={"topic": finding["topic"], "declined": False}).raise_for_status()
    assert audit.client.get(REPORTS + "/" + offer["report"]).json()["findings"][0]["declined"] is False


def test_declined_finding_stays_declined_in_the_next_report(audit, pg):
    a = note(pg, "Finding to keep dismissed")
    first = audit.preview([a])
    audit.start(first)
    (finding,) = audit.finish(first)["findings"]
    audit.client.post(REPORTS + "/" + first["report"] + "/declined",
                      json={"topic": finding["topic"], "declined": True}).raise_for_status()
    # a reused page and a page reviewed again on the same revisions give the same finding: it stays declined
    for mode in ("incremental", "full"):
        offer = audit.client.post(PREVIEW, json={"prior": first["report"], "mode": mode}).json()
        audit.start(offer)
        (again,) = audit.finish(offer)["findings"]
        assert again["topic"] == finding["topic"] and again["declined"] is True
    # declining is not a change of the finding
    url = REPORTS + "/" + offer["report"]
    audit.client.post(url + "/declined", json={"topic": finding["topic"], "declined": False}).raise_for_status()
    (row,) = audit.client.get(url, params={"against": first["report"]}).json()["comparison"]
    assert row["change"] == "persistent"
    audit.client.post(url + "/declined", json={"topic": finding["topic"], "declined": True}).raise_for_status()
    # a new revision of the record is a new ground: the finding opens again
    note(pg, "Finding to keep dismissed", body="Finding to keep dismissed, edited", old=a)
    edited = audit.client.post(PREVIEW, json={"prior": first["report"], "mode": "full"}).json()
    audit.start(edited)
    (opened,) = audit.finish(edited)["findings"]
    assert opened["declined"] is False


def test_a_pair_marked_as_different_is_no_duplicate_in_the_next_incremental_report(audit, pg):
    from amemo import duplicates

    a = note(pg, "Copper", body="Copper conducts heat well.")
    b = note(pg, "Copper again", body="Copper conducts heat well.")
    audit.answer = lambda inputs: []
    first = audit.preview([a, b])
    audit.start(first)
    assert [f["kind"] for f in audit.finish(first)["findings"]] == ["duplicate"]
    duplicates.mark_distinct(pg, a, b, agent="person:ann")
    for _ in range(2):
        offer = audit.client.post(PREVIEW, json={"prior": first["report"], "mode": "incremental"}).json()
        audit.start(offer)
        result = audit.finish(offer)
        # both pages are reused, and their structural findings are made again from today's decisions
        assert result["coverage"]["reused"] == 2
        assert [f for f in result["findings"] if f["kind"] == "duplicate"] == []


def test_placement_counts_every_link_the_reader_may_see(audit, pg):
    audit.answer = lambda inputs: []
    work = crystals.create(pg, "Work", agent="person:ann")["id"]
    home = crystals.create(pg, "Home", agent="person:ann")["id"]
    basis = [note(pg, f"Basis {n}") for n in range(3)]
    payload = {"kind": "note", "label": {"en": "Conclusion"}, "body": {"en": "Conclusion"}, "basis": "assumed",
               "derived_from": [f"atm:{b}" for b in basis]}
    conclusion = records.commit(pg, [records.Item("atom", payload)], agent="person:ann").revisions[0].record_id
    elsewhere = [note(pg, f"Work {n}", crystal=work) for n in range(2)]
    for far in elsewhere:
        link(pg, "see_also", conclusion, far)

    def placed(offer, record):
        audit.start(offer)
        reach, = pg.execute("SELECT metadata->'link_crystals' FROM catalyst_snapshot_item WHERE report=%s AND atom=%s",
                            (offer["report"], record)).fetchone()
        own = [f for f in audit.finish(offer)["findings"]
               if f["kind"] == "placement" and f["evidence"][0]["atom"] == str(record)]
        return reach, own

    # derived_from inside its own crystal counts: three links stay at home
    first = audit.preview([conclusion, *basis])
    reach, found = placed(first, conclusion)
    assert reach == {audit.crystal: 3, str(work): 2} and found == []
    # the set-based count gives what a count per record gives
    assert dict(pg.execute("SELECT atom::text,metadata->'link_crystals' FROM catalyst_snapshot_item WHERE report=%s",
                           (first["report"],)).fetchall()) == dict(pg.execute(REACH_PER_RECORD, (first["report"],)))
    # links into a crystal outside this revision count too
    lone = note(pg, "Lone")
    for far in elsewhere:
        link(pg, "see_also", lone, far)
    for n in range(5):
        link(pg, "see_also", lone, note(pg, f"Home {n}", crystal=home))
    reach, found = placed(audit.preview([lone, *elsewhere], crystals=[audit.crystal, str(work)]), lone)
    assert reach == {str(work): 2, str(home): 5} and found == []


# the count of 0057 before it was set-based: one lateral query per record (no private records in these tests)
REACH_PER_RECORD = """
    SELECT i.atom::text,coalesce((SELECT jsonb_object_agg(k.crystal,k.n) FROM (
      SELECT far.crystal::text crystal,count(*) n FROM (
        SELECT dst_atom far_id FROM link WHERE src_atom=i.atom AND retired_at IS NULL
        UNION ALL SELECT src_atom FROM link WHERE dst_atom=i.atom AND retired_at IS NULL
        UNION ALL SELECT about_id FROM atom_about WHERE revision_id=i.revision
        UNION ALL SELECT atom_id FROM atom_derived WHERE revision_id=i.revision
        UNION ALL SELECT cur.atom_id FROM atom_about ab JOIN atom_current cur ON cur.id=ab.revision_id
          WHERE ab.about_id=i.atom
        UNION ALL SELECT cur.atom_id FROM atom_derived dv JOIN atom_current cur ON cur.id=dv.revision_id
          WHERE dv.atom_id=i.atom
      ) l JOIN atom far ON far.id=l.far_id WHERE far.id<>i.atom GROUP BY far.crystal) k),'{}'::jsonb)
    FROM catalyst_snapshot_item i WHERE i.report=%s
"""


def misplaced(audit, pg):
    """A note in main whose two links lead into Work, reviewed with the two Work notes: one placement finding."""
    audit.answer = lambda inputs: []
    work = crystals.create(pg, "Work", agent="person:ann")["id"]
    lone = note(pg, "Misplaced")
    far = [note(pg, f"Work note {n}", crystal=work) for n in range(2)]
    for other in far:
        link(pg, "see_also", lone, other)
    first = audit.preview([lone, *far], crystals=[audit.crystal, str(work)], mode="full")
    audit.start(first)
    (finding,) = [f for f in audit.finish(first)["findings"]
                  if f["kind"] == "placement" and f["evidence"][0]["atom"] == str(lone)]
    return work, lone, far, first, finding


def test_a_note_outside_the_revision_reuses_every_page_and_still_moves_placement(audit, pg):
    work, lone, far, first, finding = misplaced(audit, pg)
    # a new note in a crystal outside the revision links to the misplaced one: no model reads link_crystals, so
    # every page is reused, and the structural pass sees the new link
    home = crystals.create(pg, "Home", agent="person:ann")["id"]
    link(pg, "see_also", lone, note(pg, "Home note", crystal=home))
    count = len(audit.calls)
    offer = audit.client.post(PREVIEW, json={"prior": first["report"], "mode": "incremental"}).json()
    audit.start(offer)
    result = audit.finish(offer)
    assert result["coverage"]["reused"] == 3 and len(audit.calls) == count
    assert not [f for f in result["findings"] if f["topic"] == finding["topic"]]


def test_a_declined_placement_stays_declined_when_only_its_neighbours_change(audit, pg):
    work, lone, far, first, finding = misplaced(audit, pg)
    audit.client.post(REPORTS + "/" + first["report"] + "/declined",
                      json={"topic": finding["topic"], "declined": True}).raise_for_status()
    note(pg, "Work note 0", body="Work note 0, edited", old=far[0])
    link(pg, "see_also", lone, note(pg, "Work note 2", crystal=work))
    offer = audit.client.post(PREVIEW, json={"prior": first["report"], "mode": "full"}).json()
    audit.start(offer)
    (again,) = [f for f in audit.finish(offer)["findings"] if f["topic"] == finding["topic"]]
    assert again["declined"] is True


def test_one_duplicate_finding_per_group_of_the_same_text(audit, pg):
    from amemo.catalyst.revision import runtime

    same = [note(pg, f"Copy {n}", body="The same sentence in every note.") for n in range(60)]
    blank = [note(pg, f"Blank {n}", body="   ") for n in range(2)]
    offer = audit.preview([*same, *blank])
    units = [str(a) for a in [*same, *blank]]
    found = runtime.structural(pg, offer["report"], units)
    duplicates = {topic: body for unit in units for topic, body in found.get(unit, []) if body["kind"] == "duplicate"}
    (body,) = duplicates.values()
    # the group is one finding; it cites the first five members by id and counts all of them
    assert body["members"] == 60 and [s["atom"] for s in body["evidence"]] == sorted(map(str, same))[:5]
    # each member's page stores the same finding, blank notes are no duplicates
    assert sum(1 for unit in units for _, b in found.get(unit, []) if b["kind"] == "duplicate") == 60
    assert pg.execute("SELECT count(*) FROM catalyst_snapshot_item WHERE report=%s AND atom=ANY(%s) "
                      "AND metadata->>'body_key' IS NOT NULL", (offer["report"], blank)).fetchone() == (0,)


def test_the_map_reads_a_derived_note_and_a_note_that_mentions_another_alone(audit, pg):
    basis = note(pg, "Basis")
    payload = {"kind": "note", "label": {"en": "Derived"}, "body": {"en": "Derived"}, "basis": "assumed",
               "derived_from": [f"atm:{basis}"]}
    derived = records.commit(pg, [records.Item("atom", payload)], agent="person:ann").revisions[0].record_id
    mentions = note(pg, "Mentions", body=f"See [[atm:{basis}|Basis]] for the ground.")
    for record in (derived, mentions):
        reply = audit.client.post(DIALOGUE + "/context", json={"atoms": [str(record)], "language": "en", "map": True})
        assert reply.status_code == 200, reply.text
        assert reply.json()["missing"] == 0 and [n["atom"] for n in reply.json()["nodes"]] == [str(record)]


def test_a_decline_survives_a_stopped_report_and_a_new_connection(audit, pg):
    a = note(pg, "Finding to keep dismissed after a stop")
    first = audit.preview([a])
    audit.start(first)
    (finding,) = audit.finish(first)["findings"]
    audit.client.post(REPORTS + "/" + first["report"] + "/declined",
                      json={"topic": finding["topic"], "declined": True}).raise_for_status()
    # a repeat that is stopped before its page: the decline is still the latest word on this topic
    stopped = audit.client.post(PREVIEW, json={"prior": first["report"], "mode": "full"}).json()
    job = audit.start(stopped)
    version = audit.client.get(API + "/jobs/" + job["id"]).json()["version"]
    audit.client.post(API + "/jobs/" + job["id"] + "/actions",
                      json=dict(action="cancel", action_key="stop", expected_version=version)).raise_for_status()
    # another connection changes the method: there is no baseline, the decline is still carried over
    accounts.add(pg, "claude", "Second account", "second-fixture-key")
    offer = audit.preview([a], mode="full")
    audit.start(offer)
    (again,) = audit.finish(offer)["findings"]
    assert again["topic"] == finding["topic"] and again["declined"] is True


def test_resolved_needs_every_page_that_found_the_topic(audit, pg):
    a, b = note(pg, "Left claim"), note(pg, "Right claim")
    link(pg, "see_also", a, b)
    # both pages cite the same record: one topic found on two pages
    audit.answer = lambda inputs: [{**audit.finding(inputs)[0], "evidence": [
        min(inputs["sources"], key=lambda s: s["atom"])]}]
    first = audit.preview([a, b])
    audit.start(first)
    (finding,) = audit.finish(first)["findings"]
    assert pg.execute("SELECT count(*) FROM catalyst_finding WHERE report=%s", (first["report"],)).fetchone() == (2,)
    audit.answer = lambda inputs: []
    note(pg, "Left claim", body="Left claim, corrected", old=a)
    note(pg, "Right claim", body="Right claim, corrected", old=b)
    again = audit.client.post(PREVIEW, json={"prior": first["report"], "mode": "full"}).json()
    audit.start(again)
    audit.finish(again)

    def change():
        reply = audit.client.get(REPORTS + "/" + again["report"], params={"against": first["report"]})
        (row,) = reply.json()["comparison"]
        assert row["topic"] == finding["topic"]
        return row["change"]

    assert change() == "resolved"
    pg.execute("DELETE FROM catalyst_revision_unit WHERE report=%s AND atom=%s", (again["report"], b))
    assert change() == "unverified"


def test_the_map_gets_the_readable_records_and_the_chat_gets_all_or_none(audit, pg):
    a = note(pg, "Readable")
    hidden = note(pg, "Hidden", private=True)
    unknown = "0193b7c2-5e1a-7d40-9f2e-000000000000"
    for other in (hidden, unknown):
        ids = [str(a), str(other)]
        assert audit.client.post(DIALOGUE + "/context", json={"atoms": ids, "language": "en"}).status_code == 403
        reply = audit.client.post(DIALOGUE + "/context", json={"atoms": ids, "language": "en", "map": True})
        assert reply.status_code == 200, reply.text
        body = reply.json()
        # an unknown and a hidden record look the same
        assert body["missing"] == 1 and [n["atom"] for n in body["nodes"]] == [str(a)]
        (node,) = body["nodes"]
        assert node["title"] == "Readable" and node["kind"] == "note" and node["crystal"]["id"] == audit.crystal
    assert "missing" not in audit.client.post(DIALOGUE + "/context",
                                              json={"atoms": [str(a)], "language": "en"}).json()


def test_a_note_citing_a_hidden_record_skips_only_its_own_unit(audit, pg):
    audit.answer = lambda inputs: []
    hidden = note(pg, "Hidden", private=True)
    odd = note(pg, "Only an id", body=f"atm:{hidden}")
    a = note(pg, "Copper", body="Copper conducts heat well.")
    b = note(pg, "Copper again", body="Copper conducts heat well.")
    first = audit.preview([odd, a, b])
    audit.start(first)
    done = audit.finish(first)
    # a record whose revision the Catalyst may not read skips only itself: it is no neighbour of the copies
    assert done["coverage"]["skipped"] == 1 and sum(done["skip_reasons"].values()) == 1
    assert [f["kind"] for f in done["findings"] if f["kind"] == "duplicate"] == ["duplicate"]
    # the incremental start runs the structural pass of every reused unit in one call: the odd note does not stop it
    offer = audit.client.post(PREVIEW, json={"prior": first["report"], "mode": "incremental"}).json()
    context = dict(message="/deep_revision", sources=[], scope=offer["scope"], report=offer["report"], confirm=True)
    reply = audit.client.post(DIALOGUE, json=dict(thread=None, intent="deep_revision", client_key=offer["report"],
                                                   context=context))
    assert reply.status_code == 200, reply.text
    result = audit.finish(offer)
    assert [f["kind"] for f in result["findings"] if f["kind"] == "duplicate"] == ["duplicate"]



@pytest.mark.scale(reason="a bound on time or size: by hand before a tag")
def test_probe_the_start_of_an_incremental_repeat_with_2000_records(audit, pg):
    """A probe on Actions: the start (snapshot, dependencies, reuse) of a repeat over 2000 unchanged records."""
    import time

    items = [records.Item("atom", {"kind": "note", "label": {"en": f"Note {n}"}, "body": {"en": f"Body {n}"},
                                   "summary_plain": {"en": f"Note {n}"}, "tags": [f"t{n % 40}", f"u{n % 7}"],
                                   "basis": "assumed"}) for n in range(2000)]
    for at in range(0, 2000, 500):
        records.commit(pg, items[at:at + 500], agent="person:ann")
    first = audit.preview(mode="full")
    job = audit.start(first)["id"]
    # the baseline is filled in SQL, without a model: every page reviewed, the job completed
    pg.execute("INSERT INTO catalyst_revision_unit(report,atom,outcome,checks) SELECT report,atom,'reviewed','{}' "
               "FROM catalyst_snapshot_item WHERE report=%s ON CONFLICT DO NOTHING", (first["report"],))
    pg.execute("UPDATE catalyst_job SET state='completed' WHERE id=%s", (job,))
    pg.execute("UPDATE catalyst_report SET finished_at=now() WHERE id=%s", (first["report"],))
    offer = audit.client.post(PREVIEW, json={"prior": first["report"], "mode": "incremental"}).json()
    started = time.perf_counter()
    audit.start(offer)
    took = time.perf_counter() - started
    deps, = pg.execute("SELECT count(*) FROM catalyst_report_dependency WHERE report=%s",
                       (offer["report"],)).fetchone()
    print(f"start of an incremental repeat over 2000 records: {took:.2f} s, {deps} dependencies")
    reused, = pg.execute("SELECT count(*) FROM catalyst_revision_unit WHERE report=%s AND outcome='reused'",
                         (offer["report"],)).fetchone()
    print(f"{reused} pages reused")
    assert deps >= 2000 and reused >= 2000
    # a guard against quadratic growth only: a shared runner varies too much for a tight limit
    assert took < 20, f"the start took {took:.2f} s"


def test_a_revision_closed_during_a_page_goes_on_next_session(audit, pg):
    for n in range(6):
        note(pg, f"Page {n}", body=f"Text of page {n}.", tags=[f"p{n}"])
    offer = audit.preview(mode="full")
    reply = audit.start(offer)
    sent, closed, base = [], [], audit.state.catalyst_registry.complete

    def send(choice, keys, instruction, inputs, parents, attempt):
        # one call is one check of one page: the six checks of a page share its inputs, not their instruction
        sent.append(json.dumps([instruction, inputs], sort_keys=True))
        return base(choice, keys, instruction, inputs, parents, attempt)
    audit.state.catalyst_registry.complete = send
    assert audit.tick()

    def closing(*args):
        answer = send(*args)
        closed.append(True)   # the app closes while this page's answer arrives
        return answer
    audit.state.catalyst_registry.complete = closing
    recovery.tick(audit.state.pool.connection, audit.state.catalyst_registry, audit.state.catalyst_owner,
                  lambda: not closed)
    audit.state.catalyst_registry.complete = send
    assert pg.execute("SELECT state FROM catalyst_job WHERE id=%s", (reply["id"],)).fetchone() == ("queued",)
    report = audit.finish(offer)
    assert report["job"]["state"] in ("completed", "partial") and not report["coverage"]["pending"]
    # the check whose answer arrived as the app closed is replayed, not sent again: no check of a page twice
    assert len(sent) == len(set(sent)) == len(audit.calls)


def test_a_hidden_member_leaves_the_group_and_the_finding_stays(audit, pg):
    text = "Twelve notes say the very same thing."
    same = [note(pg, f"Copy {n}", body=text) for n in range(12)]
    audit.answer = lambda inputs: []
    offer = audit.preview(same)
    audit.start(offer)

    def duplicate():
        report = audit.client.get(REPORTS + "/" + offer["report"]).json()
        return [f for f in report["findings"] if f["kind"] == "duplicate"]
    (found,) = [f for f in audit.finish(offer)["findings"] if f["kind"] == "duplicate"]
    assert found["members"] == 12
    note(pg, "Copy 4", body=text, old=same[4], private=True)
    (found,) = duplicate()
    visible = sorted(str(a) for n, a in enumerate(same) if n != 4)
    assert found["members"] == 11 and [s["atom"] for s in found["evidence"]] == visible[:5]
    assert str(same[4]) not in json.dumps(found)
    for n in range(1, 12):
        if n != 4:
            note(pg, f"Copy {n}", body=text, old=same[n], private=True)
    assert duplicate() == []


def test_a_note_marked_different_from_the_others_is_no_member(audit, pg):
    from amemo import duplicates
    from amemo.catalyst.revision import runtime

    text = "Three notes say the very same thing."
    a, b, c = (note(pg, f"Copy {n}", body=text) for n in range(3))
    audit.answer = lambda inputs: []
    offer = audit.preview([a, b, c])
    audit.start(offer)
    (found,) = [f for f in audit.finish(offer)["findings"] if f["kind"] == "duplicate"]
    assert found["members"] == 3
    duplicates.mark_distinct(pg, c, a, agent="person:ann")
    duplicates.mark_distinct(pg, c, b, agent="person:ann")
    # the report shows the group without it; a new pass neither cites nor counts it
    report = audit.client.get(REPORTS + "/" + offer["report"]).json()
    (found,) = [f for f in report["findings"] if f["kind"] == "duplicate"]
    assert found["members"] == 2 and str(c) not in [s["atom"] for s in found["evidence"]]
    again = audit.preview([a, b, c])
    units = list(map(str, (a, b, c)))
    bodies = [body for unit in units for _, body in runtime.structural(pg, again["report"], units).get(unit, [])
              if body["kind"] == "duplicate"]
    assert bodies and all(body["members"] == 2 and str(c) not in json.dumps(body["evidence"]) for body in bodies)


def test_a_denied_crystal_leaves_the_report_and_the_comparison_at_once(audit, pg):
    """Two crystals, a full report and its repeat (reused pages and carried findings), a duplicate across both
    crystals: after the policy denies the second crystal, the report, the comparison and their counts leave its
    record out at the next read."""
    other = crystals.create(pg, "Optics", agent="person:ann")["id"]
    secret = "Mineral optics are confidential"
    note(pg, "Ripple", body="The same sentence in both crystals.")
    hidden = note(pg, secret, body="The same sentence in both crystals.", crystal=other)
    note(pg, "Third", body="The same sentence in both crystals.")
    both = [audit.crystal, str(other)]
    first = audit.preview(crystals=both, mode="full")
    audit.start(first)
    audit.finish(first)
    repeat = audit.client.post(PREVIEW, json={"prior": first["report"], "mode": "incremental"}).json()
    audit.start(repeat)
    shown = audit.finish(repeat)
    assert str(hidden) in json.dumps(shown)
    policy = audit.client.get(API + "/policy").json()
    denied = audit.client.put("/api/v1/rights", json={"version": policy["version"], "who": "catalyst",
                                                      "crystal": str(other), "mode": "deny"})
    assert denied.status_code == 200, denied.text
    for params in ({}, {"against": first["report"]}):
        r = audit.client.get(REPORTS + "/" + repeat["report"], params=params)
        assert r.status_code == 200, r.text
        text = json.dumps(r.json(), ensure_ascii=False)
        assert str(hidden) not in text and secret not in text and str(other) not in text
        assert r.json()["coverage"]["atoms"] == 2
        duplicate = [f for f in r.json()["findings"] if f["kind"] == "duplicate"]
        assert [f["members"] for f in duplicate] == [2]


def test_a_long_revision_goes_on_for_days_and_a_repeat_takes_the_reviewed_pages(audit, pg, monkeypatch):
    """Plan 04 T3: a deep revision has a month, not a day: days pass (a moved clock) and the job goes on. When it
    still ends before its last page, a repeat takes the pages it reviewed and pays only for the rest. An estimate
    above the day's runs says about how many days it takes, only when every connection is a sign-in: the runs of a
    day hold back nothing else (review of PR 275, days-for-api-key)."""
    from amemo.catalyst import tariffs
    from amemo.catalyst.dispatch import Connection

    for n in range(5):
        note(pg, f"Long page {n}", body=f"Text of long page {n}.", tags=[f"long{n}"])
    with monkeypatch.context() as patched:
        patched.setattr(tariffs, "candidates",
                        lambda conn: (Connection("signin", "claude-code", "claude-opus-5-5", None, 0, 0, 1),))
        signin = audit.preview(mode="full")
    assert signin["max_calls"] == 35 and signin["days"] == 2    # 35 runs, 30 of the 40 a day are for the background
    offer = audit.preview(mode="full")
    assert offer["max_calls"] == 35 and "days" not in offer     # an API key is not held back by the runs of a day
    reply = audit.start(offer)
    deadline, created = pg.execute("SELECT deadline, created_at FROM catalyst_job WHERE id=%s",
                                   (reply["id"],)).fetchone()
    assert (deadline - created).days >= 29
    reviewed = "SELECT count(*) FROM catalyst_revision_unit WHERE report=%s AND outcome='reviewed'"
    while not pg.execute(reviewed, (offer["report"],)).fetchone()[0]:
        assert audit.tick()
    first = len(audit.calls)
    # five days later the job is still open and goes on
    pg.execute("UPDATE catalyst_job SET created_at=created_at-interval '5 days', deadline=deadline-interval '5 days' "
               "WHERE id=%s", (reply["id"],))
    assert audit.tick() and len(audit.calls) == first + 1
    assert pg.execute("SELECT state FROM catalyst_job WHERE id=%s", (reply["id"],)).fetchone()[0] in (
        "queued", "running")
    # the month is over before the last page: the job closes with what it reviewed
    pg.execute("UPDATE catalyst_job SET deadline=now()-interval '1 minute' WHERE id=%s", (reply["id"],))
    audit.tick()
    assert pg.execute("SELECT state, ended FROM catalyst_job WHERE id=%s", (reply["id"],)).fetchone() == (
        "partial", "job_deadline")
    done = pg.execute(reviewed, (offer["report"],)).fetchone()[0]
    assert 1 <= done < 5
    again = audit.client.post(PREVIEW, json={"prior": offer["report"], "mode": "full"})
    assert again.status_code == 200, again.text
    repeat = again.json()
    assert repeat["max_calls"] == (5 - done) * 7
    before = len(audit.calls)
    audit.start(repeat)
    result = audit.finish(repeat)
    assert result["state"] == "completed" and result["coverage"]["reused"] == done
    pages = {json.dumps(sorted(i["sources"][0].items())) for i, _, _ in audit.calls[before:]}
    assert len(pages) == 5 - done          # the reviewed pages are not sent to a model again



def test_the_checks_without_a_model_are_stored_before_the_first_model_call(audit, pg):
    """Plan 04 T2 (0080): the structural pass runs at the start; when the first model call fails, the report over
    HTTP still names the duplicate of the pages no model reviewed."""
    a = note(pg, "Tin", body="Tin melts at a low temperature.")
    b = note(pg, "Tin again", body="Tin melts at a low temperature.")
    from amemo.catalyst.dispatch import Refused

    tried = []

    def refuse(choice, keys, instruction, inputs, parents, attempt):
        tried.append(attempt)
        raise Refused("provider_failed")

    audit.state.catalyst_registry.complete = refuse
    offer = audit.preview([a, b])
    audit.start(offer)
    early = audit.client.get(REPORTS + "/" + offer["report"]).json()
    assert [f["kind"] for f in early["findings"]] == ["duplicate"]
    # The structural count includes pages checked before the model finished.
    assert early["coverage"]["structural"] == 2
    for _ in range(4):
        audit.tick()
    assert tried, "the model was called and failed"
    report = audit.client.get(REPORTS + "/" + offer["report"]).json()
    (duplicate,) = [f for f in report["findings"] if f["kind"] == "duplicate"]
    assert duplicate["structural"] and {s["atom"] for s in duplicate["evidence"]} == {str(a), str(b)}


def _stop_after_one_page(audit, pg, offer):
    """Start a revision, let a model review a page, then let its month run out: it ends partial before its end."""
    reply = audit.start(offer)
    reviewed = "SELECT count(*) FROM catalyst_revision_unit WHERE report=%s AND outcome='reviewed'"
    while not pg.execute(reviewed, (offer["report"],)).fetchone()[0]:
        assert audit.tick()
    pg.execute("UPDATE catalyst_job SET deadline=now()-interval '1 minute' WHERE id=%s", (reply["id"],))
    audit.tick()
    assert pg.execute("SELECT state FROM catalyst_job WHERE id=%s", (reply["id"],)).fetchone() == ("partial",)
    done = pg.execute(reviewed, (offer["report"],)).fetchone()[0]
    assert 1 <= done < 5
    return done


def test_checking_changes_after_a_stopped_full_revision_keeps_the_pages_of_the_completed_one(audit, pg):
    """Review of PR 275 (full-repeat-reuses): with a completed revision, a full one stopped after a page does not
    replace it as the source of «Проверить снова»: every unchanged page comes from the completed baseline."""
    for n in range(5):
        note(pg, f"Base page {n}", body=f"Text of base page {n}.", tags=[f"base{n}"])
    first = audit.preview(mode="full")
    audit.start(first)
    assert audit.finish(first)["state"] == "completed"
    full = audit.client.post(PREVIEW, json={"prior": first["report"], "mode": "full"}).json()
    _stop_after_one_page(audit, pg, full)
    check = audit.client.post(PREVIEW, json={"prior": first["report"], "mode": "incremental"})
    assert check.status_code == 200, check.text
    before = len(audit.calls)
    audit.start(check.json())
    result = audit.finish(check.json())
    assert result["coverage"]["reused"] == 5 and len(audit.calls) == before


def test_the_estimate_of_a_repeat_is_never_below_what_it_reads(audit, pg):
    """Review of PR 275 (repeat-estimate-understated): when a page changed since a revision stopped (here a new
    record), the repeat cannot know which neighbours go to a model again, so «Вызовов до» counts every page."""
    for n in range(5):
        note(pg, f"Stop page {n}", body=f"Text of stop page {n}.", tags=[f"stop{n}"])
    offer = audit.preview(mode="full")
    done = _stop_after_one_page(audit, pg, offer)
    same = audit.client.post(PREVIEW, json={"prior": offer["report"], "mode": "full"}).json()
    assert same["max_calls"] == (5 - done) * 7          # nothing changed: the reviewed pages are taken
    note(pg, "Stop page 5", body="Text of stop page 5.", tags=["stop5"])
    changed = audit.client.post(PREVIEW, json={"prior": offer["report"], "mode": "full"}).json()
    assert changed["atoms"] == 6 and changed["max_calls"] == 6 * 7
