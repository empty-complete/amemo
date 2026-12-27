"""Public service side of the link review lifecycle: the old /submit path, backups, bundle import and the HTTP/MCP
adapters over amemo/link_review.py. The store itself is tested in tests/test_link_review.py."""
import contract
import pytest

from amemo import db, records, review
from amemo.records import Item
from maintenance_support import run_id

PERSON = "person:ann"           # the service person in tests (USER=ann)
V1 = "/api/v1"
MD = "Заметки/узел.md"
QUOTE = "Кронштейн КБ-14 крепится к закладной анкером М10."
SEMANTIC = ("answers", "refines", "example_of", "depends_on", "contradicts", "see_also")


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_AGENT", "person:ann")
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setattr(review, "AUDIT_RATE", 0.0)
    db.prepare(pg)
    return pg


@pytest.fixture
def start(serve, kb, docs):
    def run(*, person=False):
        client = serve({"AMEMO_DOCS": str(docs)})
        if person:
            assert client.get(f"{V1}/session", headers={"Sec-Fetch-Site": "same-origin"}).json()["agent"] == PERSON
        return client
    return run


def fact(ref, label):
    return {"ref": ref, "kind": "fact", "label": {"ru": label},
            "summary_plain": {"ru": "Кронштейн держится на одном анкере."},
            "sources": [{"path": MD, "selectors": [{"type": "heading", "value": "Кронштейн"}], "quote": QUOTE}]}


def two_facts_linked(rel, src="@a", dst="@b"):
    return {"proposals": [{"target": "atom", "payload": fact("@a", "Кронштейн крепится к закладной анкером")},
                          {"target": "atom", "payload": fact("@b", "Закладная держит кронштейн одним анкером")}],
            "links": [{"rel": rel, "src": src, "dst": dst}]}


def active_links(kb):
    return kb.execute("SELECT rel, agent FROM link WHERE retired_at IS NULL ORDER BY rel").fetchall()


# --- the old /submit path cannot publish a machine semantic edge ----------------------------------------------

@pytest.mark.parametrize("rel", SEMANTIC)
def test_model_submit_of_a_semantic_link_is_rejected_and_writes_nothing(start, kb, rel):
    client = start()                                                    # no cookie: the model agent
    response = client.post(f"{V1}/submit", json=two_facts_linked(rel))
    assert response.status_code == 422, response.text
    body = contract.check(response, "/submit", "post")
    codes = {issue["code"] for issue in body["issues"]}
    assert "machine_link_requires_review" in codes
    issue = next(i for i in body["issues"] if i["code"] == "machine_link_requires_review")
    assert issue["ref"] == "links[0]"
    assert active_links(kb) == []
    # the whole batch is refused; the file it quotes is in amemo now and keeps its card
    assert kb.execute("SELECT count(*) FROM atom WHERE kind <> 'document'").fetchone()[0] == 0


def test_model_submit_keeps_structural_links(start, kb):
    """part_of between objects and the atom fields about/derived_from are not semantic edges between thoughts."""
    client = start()
    body = {"proposals": [
        {"target": "atom", "payload": {"ref": "@site", "kind": "project", "label": {"ru": "Площадка"}}},
        {"target": "atom", "payload": {"ref": "@st", "kind": "artifact", "label": {"ru": "Метеостанция"}}}],
        "links": [{"rel": "part_of", "src": "@st", "dst": "@site"}]}
    response = client.post(f"{V1}/submit", json=body)
    assert response.status_code == 200, response.text
    assert active_links(kb) == [("part_of", "model:local")]


@pytest.mark.parametrize("rel", ["answers", "see_also"])
def test_person_submit_of_a_semantic_link_is_manual_and_allowed(start, kb, rel):
    client = start(person=True)
    response = client.post(f"{V1}/submit", json=two_facts_linked(rel))
    assert response.status_code == 200, response.text
    assert active_links(kb) == [(rel, PERSON)]


def test_legacy_machine_links_are_kept_and_readable(start, kb):
    """Links that models wrote before the guard stay as they were: the guard only refuses new machine writes."""
    written = records.commit(kb, [Item("atom", {"ref": "@x", "kind": "fact", "label": {"ru": "x"}}),
                                  Item("atom", {"ref": "@y", "kind": "question", "label": {"ru": "y?"}})],
                             [{"rel": "answers", "src": "@x", "dst": "@y"}], agent="model:claude")
    client = start(person=True)
    x = written.refs["@x"]
    links = contract.check(client.get(f"{V1}/records/{x}/links"), "/records/{ref}/links")
    assert [(l["rel"], l["agent"]) for l in links] == [("answers", "model:claude")]


# --- backups: new tables are counted only on bases that have them ---------------------------------------------

REVIEW_TABLES = {"0014_link_review.sql": ("link_run", "link_proposal", "link_review", "link_veto"),
                 "0015_maintenance.sql": ("maintenance_run",)}


def test_backup_counts_the_review_tables_once_their_migration_is_applied(kb):
    from amemo import backup
    counts = backup._facts(kb)["counts"]
    for tables in REVIEW_TABLES.values():
        for table in tables:
            assert counts[table] == 0
    assert set(backup.COUNTED) <= set(counts)


def test_backup_facts_of_a_pre_0014_base_keep_the_old_manifest_shape(kb):
    """A dump taken before 0014 restores into a base without these tables: its manifest counts must still equal the
    facts of the restored base, so neither side may name the new tables."""
    from amemo import backup
    kb.execute("DROP VIEW IF EXISTS link_review_class")
    for name in sorted(REVIEW_TABLES, reverse=True):
        for table in reversed(REVIEW_TABLES[name]):
            kb.execute(f"DROP TABLE {table} CASCADE")
        kb.execute("DELETE FROM schema_migrations WHERE name = %s", (name,))
    # 0029 stays recorded: the entity tables it removed are gone from this base, so they are not counted either;
    # migrations after it are forgotten like the rest (0032 adds counted tables of its own)
    kb.execute("DELETE FROM schema_migrations WHERE name > '0014' AND name <> '0029_objects_as_atoms.sql'")
    applied = {r[0] for r in kb.execute("SELECT name FROM schema_migrations")}
    counts = backup._facts(kb)["counts"]
    assert set(counts) == set(backup.counted_tables(applied)) == set(backup.COUNTED)


# --- review class on the normal read route ---------------------------------------------------------------------

def test_links_route_shows_the_review_class_of_each_active_edge(start, kb):
    written = records.commit(kb, [Item("atom", {"ref": "@x", "kind": "fact", "label": {"ru": "x"}}),
                                  Item("atom", {"ref": "@y", "kind": "question", "label": {"ru": "y?"}}),
                                  Item("atom", {"ref": "@z", "kind": "fact", "label": {"ru": "z"}})],
                             [{"rel": "answers", "src": "@x", "dst": "@y"}], agent="model:claude")      # legacy
    records.commit(kb, [], [{"rel": "refines", "src": written.refs["@z"], "dst": written.refs["@x"]}], agent=PERSON)
    client = start(person=True)
    links = contract.check(client.get(f"{V1}/records/{written.refs['@x']}/links"), "/records/{ref}/links")
    assert sorted((l["rel"], l["review_class"]) for l in links) == [("answers", "unknown"), ("refines", "manual")]


# --- transport: who may call what --------------------------------------------------------------------------------

RUN_ROUTES = [("post", "/link-proposals", {"rel": "answers", "src": {}, "dst": {}, "reason": "r", "rules_version": "1"}),
              ("post", "/link-reviews/claim", {"limit": 1}),
              ("post", "/link-proposals/01a24210-5f2e-7146-ae48-cb0f85e85cbb/resolve",
               {"verdict": "accept", "reason": "r"}),
              ("post", "/link-proposals/01a24210-5f2e-7146-ae48-cb0f85e85cbb/release", None),
              ("get", "/link-changes", None)]


@pytest.mark.parametrize("method, path, body", RUN_ROUTES)
def test_run_operations_need_a_run_credential_not_a_label(start, kb, method, path, body):
    client = start()                                                    # a model without a one-run credential
    headers = {"X-Amemo-Agent": "model:claude-opus-5-5", "X-Amemo-Model": "claude-opus-5-5"}
    response = getattr(client, method)(f"{V1}{path}", headers=headers,
                                       **({"json": body} if body is not None else {}))
    assert response.status_code == 401, response.text
    assert response.json()["code"] == "run_credential_required"
    person = start(person=True)                                         # the owner is not a run either
    response = getattr(person, method)(f"{V1}{path}", **({"json": body} if body is not None else {}))
    assert response.status_code == 401 and response.json()["code"] == "run_credential_required"
    assert kb.execute("SELECT count(*) FROM link_proposal").fetchone()[0] == 0


def _legacy_link(kb):
    written = records.commit(kb, [Item("atom", {"ref": "@x", "kind": "fact", "label": {"ru": "x"}}),
                                  Item("atom", {"ref": "@y", "kind": "question", "label": {"ru": "y?"}})],
                             [{"rel": "answers", "src": "@x", "dst": "@y"}], agent="model:claude")
    return written.links[0]


def test_only_the_authenticated_owner_withdraws_or_restores(start, serve, kb, tmp_path):
    from test_service_core import tokens_file
    link = _legacy_link(kb)
    veto = "01a24210-5f2e-7146-ae48-cb0f85e85cbb"
    model = start()
    for path in (f"/links/{link}/withdraw", f"/link-vetoes/{veto}/restore"):
        response = model.post(f"{V1}{path}", json={"reason": "not mine"})
        assert response.status_code == 403 and response.json()["code"] == "forbidden", response.text
    tokens = tokens_file(tmp_path, ("t-read", PERSON, False), ("t-bob", "person:bob", True))
    shared = serve({"AMEMO_TOKENS": tokens})
    shared.headers["Authorization"] = "Bearer t-read"                   # the owner's name, read-only
    assert shared.post(f"{V1}/links/{link}/withdraw", json={"reason": "x"}).status_code == 403
    shared.headers["Authorization"] = "Bearer t-bob"                    # another person with write access
    response = shared.post(f"{V1}/links/{link}/withdraw", json={"reason": "x"})
    assert response.status_code == 403 and "owner" in response.json()["detail"]
    assert kb.execute("SELECT retired_at FROM link WHERE id = %s", (link,)).fetchone()[0] is None


def test_mcp_link_tools_need_a_run_credential_whatever_the_agent_says(kb, dsn, tmp_path):
    from test_mcp import call, connect, sync

    environ = {"AMEMO_DSN": dsn, "HOME": str(tmp_path / "home"), "USER": "ann",
               "AMEMO_DATA": str(tmp_path / "objects")}

    async def main():
        async with connect(environ, agent="model:claude-opus-5-5") as client:   # a label, not a credential
            for tool, args in (("amemo_link_propose", {"rel": "answers", "src": {}, "dst": {}, "reason": "r",
                                                       "rules_version": "1"}),
                               ("amemo_link_review_claim", {}),
                               ("amemo_link_review_resolve", {"proposal": "01a24210-5f2e-7146-ae48-cb0f85e85cbb",
                                                              "verdict": "accept", "reason": "r"}),
                               ("amemo_link_review_release", {"proposal": "01a24210-5f2e-7146-ae48-cb0f85e85cbb"}),
                               ("amemo_link_changes", {})):
                error, body = await call(client, tool, **args)
                assert error and body["code"] == "run_credential_required", (tool, body)
    sync(main)
    assert kb.execute("SELECT count(*) FROM link_proposal").fetchone()[0] == 0


# --- scoped history, owner withdrawal and restore through the real routes ---------------------------------------

import uuid as _uuid
from dataclasses import dataclass


@dataclass(frozen=True)
class _Run:
    run_id: _uuid.UUID
    role: str
    model: str | None
    model_source: str


def _proposed(kb):
    from amemo import link_review
    written = records.commit(kb, [Item("atom", {"ref": "@q", "kind": "question", "label": {"ru": "Где ключ?"}}),
                                  Item("atom", {"ref": "@a", "kind": "fact", "label": {"ru": "Ключ на гвозде."}})],
                             agent=PERSON)
    q, a = written.refs["@q"], written.refs["@a"]

    def end(ref, quote):
        text = link_review.revision_text(kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s",
                                                    (ref[4:],)).fetchone()[0])
        start = text.index(quote)
        return {"ref": ref, "revision": 1, "quote": quote, "start": start, "end": start + len(quote)}
    out = link_review.propose(kb, principal=_Run(run_id(kb, "linker"), "linker", "claude-opus-5-5", "observed"),
                              rel="answers", src=end(a, "на гвозде"), dst=end(q, "ключ"), reason="it answers the question",
                              rules_version="2026-12-04")
    return q, a, out["proposal_id"]


def test_proposal_history_is_scoped_before_the_total(start, kb, monkeypatch):
    from amemo import link_review
    q, a, pid = _proposed(kb)
    client = start(person=True)
    body = contract.check(client.get(f"{V1}/link-proposals", params={"atom": q}), "/link-proposals")
    assert body["total"] == 1 and body["items"][0]["proposal_id"] == pid
    assert body["items"][0]["src"]["quote"] == "на гвозде" and body["items"][0]["state"] == "pending"
    one = contract.check(client.get(f"{V1}/link-proposals/{pid}"), "/link-proposals/{id}")
    assert one["proposal_id"] == pid
    hidden = a[4:]
    monkeypatch.setattr(link_review, "can_read", lambda conn, principal, atom: str(atom) != hidden)
    assert client.get(f"{V1}/link-proposals", params={"atom": q}).json() == {"items": [], "total": 0}
    assert client.get(f"{V1}/link-proposals").json()["total"] == 0
    response = client.get(f"{V1}/link-proposals/{pid}")
    assert response.status_code == 404 and response.json()["code"] == "not_found"


def test_owner_withdraws_and_restores_a_link_over_http(start, kb):
    link = _legacy_link(kb)
    src, dst = kb.execute("SELECT src_atom, dst_atom FROM link WHERE id = %s", (link,)).fetchone()
    owner = start(person=True)
    assert owner.get(f"{V1}/session").json()["owner"] is True
    assert start().get(f"{V1}/session").json()["owner"] is False         # a model without the cookie
    out = contract.check(owner.post(f"{V1}/links/{link}/withdraw", json={"reason": "not what I meant"}),
                         "/links/{id}/withdraw", "post")
    assert out["retired_link_id"] == str(link)
    links = contract.check(owner.get(f"{V1}/records/atm:{src}/links"), "/records/{ref}/links")
    assert links == []                                                   # gone from the normal read route
    vetoes = contract.check(owner.get(f"{V1}/link-vetoes", params={"atom": f"atm:{src}"}), "/link-vetoes")
    assert [v["veto_id"] for v in vetoes["items"]] == [out["veto_id"]]
    again = contract.check(owner.post(f"{V1}/links/{link}/withdraw", json={"reason": "again"}),
                           "/links/{id}/withdraw", "post")
    assert again["veto_id"] == out["veto_id"]                            # repeating returns the same veto
    restored = contract.check(owner.post(f"{V1}/link-vetoes/{out['veto_id']}/restore"),
                              "/link-vetoes/{id}/restore", "post")
    assert restored == {"veto_id": out["veto_id"], "restored": True}
    second = owner.post(f"{V1}/link-vetoes/{out['veto_id']}/restore")
    assert second.status_code == 409 and second.json()["code"] == "not_withdrawn"
    assert owner.get(f"{V1}/records/atm:{src}/links").json() == []       # nothing republished by itself
    assert owner.get(f"{V1}/link-vetoes", params={"active": "false"}).json()["total"] == 1


def test_withdraw_refuses_a_structural_link(start, kb):
    written = records.commit(kb, [Item("atom", {"ref": "@p", "kind": "project", "label": {"ru": "П"}}),
                                  Item("atom", {"ref": "@d", "kind": "document", "label": {"ru": "Д"}})],
                             [{"rel": "part_of", "src": "@d", "dst": "@p"}], agent=PERSON)
    response = start(person=True).post(f"{V1}/links/{written.links[0]}/withdraw", json={"reason": "x"})
    assert response.status_code == 400 and response.json()["code"] == "bad_request"


# --- an accepted edge is visible everywhere, and hidden everywhere as soon as an end changes ----------------------

@dataclass(frozen=True)
class _Evidence:                        # what the trusted runner passes to complete_run for a finished run
    run_id: _uuid.UUID
    role: str
    model: str | None
    model_source: str
    client: str = "test"
    requested: str | None = None
    evidence_sha256: str = "0" * 64


def _published(kb):
    from amemo import link_review
    own = {"summary_plain": {"ru": "Своя заметка."}, "basis": "author"}       # passes the check when edited
    written = records.commit(kb, [Item("atom", {"ref": "@q", "kind": "question", "label": {"ru": "Где ключ?"}, **own}),
                                  Item("atom", {"ref": "@a", "kind": "fact", "label": {"ru": "Ключ на гвозде."}, **own})],
                             agent=PERSON)
    q, a = written.refs["@q"], written.refs["@a"]
    linker = _Run(run_id(kb, "linker"), "linker", "claude-opus-5-5", "observed")
    reviewer = _Run(run_id(kb, "reviewer"), "reviewer", "gpt-5.5-codex", "observed")

    def end(ref, quote):
        text = link_review.revision_text(kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s",
                                                    (ref[4:],)).fetchone()[0])
        start = text.index(quote)
        return {"ref": ref, "revision": 1, "quote": quote, "start": start, "end": start + len(quote)}
    pid = link_review.propose(kb, principal=linker, rel="answers", src=end(a, "на гвозде"), dst=end(q, "ключ"),
                              reason="it answers the question", rules_version="2026-12-04")["proposal_id"]
    assert [c["proposal_id"] for c in link_review.claim(kb, principal=reviewer, limit=5)] == [pid]
    link_review.resolve(kb, pid, principal=reviewer, verdict="accept", reason="the fact closes the question")
    done = [link_review.complete_run(kb, _Evidence(run.run_id, run.role, run.model, run.model_source,
                                                   requested=run.model, evidence_sha256=run.run_id.hex * 2),
                                     read_run=link_review.sealed_evidence)
            for run in (linker, reviewer)]
    assert done[-1]["published"] == 1, done
    return q, a, pid


def _edges(client, a, b):
    graph = client.get(f"{V1}/graph", params={"limit": "all"}).json()
    return [e for e in graph["edges"] if {e["src"], e["dst"]} == {a, b}]


def test_accepted_edge_shows_in_graph_links_history_and_stats_then_hides_on_edit(start, kb):
    q, a, pid = _published(kb)
    client = start(person=True)
    [link] = contract.check(client.get(f"{V1}/records/{a}/links"), "/records/{ref}/links")
    assert (link["rel"], link["review_class"]) == ("answers", "accepted")
    assert len(_edges(client, a, q)) == 1
    assert client.get(f"{V1}/base").json()["counts"]["links"] == 1
    events = client.get(f"{V1}/records/{a}/history").json()["events"]
    assert "link_created" in {e["type"] for e in events}
    # the owner edits the answer through the ordinary write route; no maintenance pass runs in between
    payload = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (a[4:],)).fetchone()[0]
    payload["label"] = {"ru": "Ключ теперь в ящике."}
    response = client.post(f"{V1}/submit", json={"proposals": [{"target": "atom", "payload": payload,
                                                                "record_id": a[4:]}]})
    assert response.status_code == 200, response.text
    assert client.get(f"{V1}/records/{a}/links").json() == []
    assert _edges(client, a, q) == []
    assert client.get(f"{V1}/base").json()["counts"]["links"] == 0
    view = client.get(f"{V1}/link-proposals/{pid}").json()
    assert view["state"] == "stale" and view["pending_reason"] == "stale_revision"
    assert "link_retired" in {e["type"] for e in client.get(f"{V1}/records/{a}/history").json()["events"]}


# --- an ordinary revert of the publication changeset ------------------------------------------------------------

def test_revert_of_a_publication_unpublishes_everywhere_and_keeps_the_acceptance_in_history(start, kb):
    from amemo import link_review
    q, a, pid = _published(kb)
    client = start(person=True)
    published = client.get(f"{V1}/link-proposals/{pid}").json()
    assert published["state"] == "published"
    link_id = published["link_id"]
    cs = kb.execute("SELECT changeset_id FROM link WHERE id = %s", (link_id,)).fetchone()[0]

    response = client.post(f"{V1}/changesets/{cs}/revert", json={"reason": "undo this edge"})
    assert response.status_code == 200, response.text
    assert response.json()["links"] == 1

    def check_unpublished():
        view = contract.check(client.get(f"{V1}/link-proposals/{pid}"), "/link-proposals/{id}")
        assert view["state"] != "published"
        assert (view["state"], view["pending_reason"]) == ("stale", "reverted")
        assert view["link_id"] == link_id                                # which link it was stays in history
        assert [(r["verdict"], r["outcome"]) for r in view["reviews"]] == [("accept", "applied")]
        listed = contract.check(client.get(f"{V1}/link-proposals", params={"atom": a}), "/link-proposals")
        assert [(i["proposal_id"], i["state"]) for i in listed["items"]] == [(pid, "stale")]
        assert client.get(f"{V1}/link-proposals", params={"state": "published"}).json()["total"] == 0
        assert client.get(f"{V1}/records/{a}/links").json() == []
        assert _edges(client, a, q) == []
        assert client.get(f"{V1}/base").json()["counts"]["links"] == 0
        assert link_review.review_classes(kb) == {}
        events = client.get(f"{V1}/records/{a}/history").json()["events"]
        assert {"link_created", "link_retired"} <= {e["type"] for e in events}
        # an ordinary revert is not an owner veto: nothing blocks a later review, no withdrawal is listed
        assert client.get(f"{V1}/link-vetoes", params={"atom": a}).json() == {"items": [], "total": 0}

    check_unpublished()
    again = client.post(f"{V1}/changesets/{cs}/revert", json={"reason": "twice"})       # a repeat changes nothing
    assert again.status_code == 200 and again.json()["links"] == 0, again.text
    check_unpublished()


def test_owner_withdrawal_stays_distinct_from_a_revert(start, kb):
    q, a, pid = _published(kb)
    client = start(person=True)
    link_id = client.get(f"{V1}/link-proposals/{pid}").json()["link_id"]
    out = client.post(f"{V1}/links/{link_id}/withdraw", json={"reason": "not this"}).json()
    view = client.get(f"{V1}/link-proposals/{pid}").json()
    assert (view["state"], view["pending_reason"]) == ("withdrawn", "owner_withdrawn")
    assert [v["veto_id"] for v in client.get(f"{V1}/link-vetoes", params={"atom": a}).json()["items"]] == \
        [out["veto_id"]]


def test_ordinary_retirement_of_a_published_link_is_not_published_either(start, kb):
    q, a, pid = _published(kb)
    link_id = kb.execute("SELECT link_id FROM link_proposal WHERE id = %s", (pid,)).fetchone()[0]
    records.retire_link(kb, link_id, agent=PERSON, reason="retired in the source base")
    view = start(person=True).get(f"{V1}/link-proposals/{pid}").json()
    assert (view["state"], view["pending_reason"], view["link_id"]) == ("stale", "retired", str(link_id))
