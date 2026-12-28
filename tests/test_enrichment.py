"""Autonomous enrichment and the owner's kind override (spec 2026-12-04-amemo-personal-memory-design,
«Периодическая таблица», «Расщепление», «Молекула»; amemo/enrichment.py, migration 0019_enrichment.sql).

Machine classification, splits and named groups are proposals pinned to every input revision. A reviewer run stages
a verdict; the whole batch is applied in one transaction only after the trusted runner sealed both runs with
independent observed models (the link_run sealing path of link_review). The owner's pin, undo and dissolve win."""
import hashlib
import uuid
from dataclasses import dataclass, replace

import pytest

from maintenance_support import before_the_rule, cloud, historical_definition, run_id

from ontology_support import activate_library

from amemo import authorship, db, derived, enrichment, link_review, mine, records
from amemo.catalyst import credits
from amemo.ontology import registry
from amemo.records import Item
from amemo.service import mcp_explorer

OWNER = "person:owner"
TEXT = "Проверить крепление. После испытания сравнить два покрытия."


@dataclass(frozen=True)
class Run:
    run_id: uuid.UUID
    role: str
    model: str | None
    model_source: str
    requested: str | None = None
    evidence_sha256: str | None = None
    client: str = "claude-code"


def linker(kb, model="claude-opus-5-5", source="observed"):
    return Run(run_id(kb, "linker"), "linker", model, source)


def reviewer(kb, model="gpt-5.5-codex", source="observed"):
    return Run(run_id(kb, "reviewer"), "reviewer", model, source)


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


@pytest.fixture
def strict(kb):
    """«Проверять другой моделью» on: today's two-model attestation (plan 2026-12-08-amemo-keeper-agents, D4)."""
    kb.execute("UPDATE maintenance_state SET independent_review = true WHERE id = 1")


def note(kb, key, text, kind="note", agent=OWNER, **extra):
    written = records.commit(kb, [Item("atom", {
        "ref": f"@{key}", "kind": kind, "key": key, "label": {"ru": key}, "body": {"ru": text}, "codes": [],
        "basis": "author", **extra})], agent=agent)
    return written.refs[f"@{key}"]


def uid(ref):
    return uuid.UUID(ref.split(":", 1)[1])


def head(kb, ref):
    return kb.execute("SELECT c.n, c.payload, a.kind, a.status FROM atom_current c JOIN atom a ON a.id = c.atom_id "
                      "WHERE c.atom_id = %s", (uid(ref),)).fetchone()


def edit(kb, ref, text):
    n, payload, _kind, _status = head(kb, ref)
    records.commit(kb, [Item("atom", {**payload, "body": {"ru": text}}, record_id=uid(ref))], agent=OWNER)


def link(kb, rel, src, dst):
    return records.commit(kb, [], [{"rel": rel, "src": src, "dst": dst}], agent=OWNER).links[0]


def finished(run, model, source="observed"):
    """The evidence the runner holds once the client exited: requested and reported model, digest of its output."""
    return replace(run, model=model, model_source=source, requested=model,
                   evidence_sha256=hashlib.sha256(run.run_id.bytes).hexdigest())


def complete(kb, run, model=None, source="observed"):
    """The trusted runner seals one finished run (standalone store: evidence as sealed, link_review.sealed_evidence)."""
    return enrichment.complete_run(kb, finished(run, model or run.model, source), read_run=link_review.sealed_evidence)


def seal(kb, lnk, rev, lm="claude-opus-5-5", rm="gpt-5.5-codex", ls="observed", rs="observed"):
    complete(kb, lnk, lm, ls)
    return complete(kb, rev, rm, rs)


def classify(kb, lnk, *items):
    return enrichment.propose(kb, principal=lnk, op="classify", body={"items": [
        {"atom": ref, "revision": head(kb, ref)[0], "kind": kind, "reason": f"reads as a {kind}"}
        for ref, kind in items]})


def accept(kb, proposal, rev):
    return enrichment.review(kb, proposal["id"], principal=rev, verdict="accept", reason="the text supports it")


def strict_kind(kb):
    """A user kind whose template requires `about`: a plain note cannot satisfy it."""
    mine.put(kb, "visit", {"label": {"ru": "Визит", "en": "Visit"}, "target": "atom", "family": "source",
                           "description": {"ru": "Визит к объекту."},
                           "form": [{"key": "about", "path": "about", "label": {"ru": "Куда"}, "type": "object",
                                     "required": True}],
                           "body": "wanted", "widgets": ["sources"]}, agent=OWNER)
    activate_library(kb)
    return "visit"


# --- owner override ---------------------------------------------------------------------------------------------

def test_owner_sets_and_pins_kind_keeping_id_text_author_links_and_history(kb):
    q = note(kb, "q", "Как найти вечером место в книге?", agent="model:claude-code")
    other = note(kb, "o", "Оставил на закладке два слова.")
    link_id = link(kb, "see_also", other, q)
    edit(kb, q, "Как вечером найти место, где остановился в книге?")
    n, before, _, _ = head(kb, q)
    out = enrichment.kind_set(kb, q, "question", agent="person:second", revision=n, reason="it is a question")
    assert credits.current_writer(kb, q) == OWNER
    n2, after, kind, _ = head(kb, q)
    assert out["kind"] == "question" and out["pin"]["kind"] == "question" and out["revision"] == n2 == n + 1
    assert kind == "question" and after["kind"] == "question"
    assert {k: v for k, v in after.items() if k != "kind"} == {k: v for k, v in before.items() if k != "kind"}
    assert authorship.origins(kb, [q])[q] == "model:claude-code"          # the original author stays
    assert kb.execute("SELECT retired_at FROM link WHERE id = %s", (link_id,)).fetchone()[0] is None
    assert [r[0] for r in kb.execute("SELECT n FROM atom_revision WHERE atom_id = %s ORDER BY n", (uid(q),))] \
        == [1, 2, 3]                                                      # earlier edits stay in history
    state = enrichment.kind_state(kb, q)
    assert [e["action"] for e in state["history"]] == ["set", "pin"]
    assert state["history"][0]["before"] == "note" and state["history"][0]["after"] == "question"


def test_a_record_becomes_a_formula(kb):
    """«Формула» is in the schema of the crystal and in no pack."""
    q = note(kb, "q", "R = 1,2 / k: сопротивление по коэффициенту.")
    out = enrichment.kind_set(kb, q, "formula", agent=OWNER, revision=1)
    assert out["kind"] == "formula" and head(kb, q)[2] == "formula"
    opened = mcp_explorer.browse(kb, ref=q, revision=None, query=None, provider=None, agent=OWNER)
    assert opened["note"]["kind_label"] == {"ru": "формула", "en": "formula"}


def test_owner_kind_change_refuses_stale_revision_and_non_person(kb):
    q = note(kb, "q", "Как найти место?")
    with pytest.raises(enrichment.Conflict) as e:
        enrichment.kind_set(kb, q, "question", agent=OWNER, revision=5)
    assert e.value.code == "stale_revision"
    with pytest.raises(enrichment.Denied):
        enrichment.kind_set(kb, q, "question", agent="model:claude-code", revision=1)
    with pytest.raises(enrichment.Invalid) as e:
        enrichment.kind_set(kb, q, "no-such-kind", agent=OWNER, revision=1)
    assert e.value.code == "bad_kind"


def test_kind_whose_template_is_unmet_keeps_the_current_kind_with_a_reason(kb):
    code = strict_kind(kb)
    q = note(kb, "q", "Съездил на объект.")
    with pytest.raises(enrichment.Conflict) as e:
        enrichment.kind_set(kb, q, code, agent=OWNER, revision=1)
    assert e.value.code == "template_unmet" and e.value.detail["issues"]
    assert head(kb, q)[2] == "note" and head(kb, q)[0] == 1


def test_pin_and_unpin_are_recorded(kb):
    q = note(kb, "q", "Как найти место?")
    pinned = enrichment.kind_pin(kb, q, agent=OWNER, reason="keep as note")
    assert pinned["pin"]["kind"] == "note"
    assert enrichment.kind_pin(kb, q, agent=OWNER)["replayed"] is True
    released = enrichment.kind_unpin(kb, q, agent=OWNER, reason="let the agent decide")
    assert released["pin"] is None
    assert [e["action"] for e in enrichment.kind_state(kb, q)["history"]] == ["pin", "unpin"]


# --- automatic classification ----------------------------------------------------------------------------------

def test_classification_applies_only_after_both_runs_are_sealed_and_independent(kb):
    q = note(kb, "q", "Как найти вечером место в книге?")
    lnk, rev = linker(kb), reviewer(kb)
    p = classify(kb, lnk, (q, "question"))
    assert p["state"] == "pending" and p["inputs"] == [{"atom": q, "revision": 1}]
    accept(kb, p, rev)
    assert head(kb, q)[2] == "note"                        # staged, not applied
    out = seal(kb, lnk, rev)
    assert out["enrichment"]["applied"] == 1
    n, payload, kind, _ = head(kb, q)
    assert kind == "question" and n == 2 and payload["body"] == {"ru": "Как найти вечером место в книге?"}
    assert authorship.origins(kb, [q])[q] == OWNER
    view = enrichment.proposal(kb, p["id"])
    assert view["state"] == "applied" and view["review"]["reviewer_model"] == "gpt-5.5-codex"
    assert view["review"]["proposer_model"] == "claude-opus-5-5"
    agent = kb.execute("SELECT c.agent FROM atom_current r JOIN changeset c ON c.id = r.changeset_id "
                       "WHERE r.atom_id = %s", (uid(q),)).fetchone()[0]
    assert agent == enrichment.PUBLISHER
    assert [e["action"] for e in enrichment.kind_state(kb, q)["history"]] == ["auto"]


def test_a_cloud_record_is_changed_there_and_not_by_a_proposal(kb):
    own, theirs = note(kb, "own", "Как найти вечером место в книге?"), note(kb, "theirs", "Где лежит ключ от склада?")
    cloud(kb, theirs)
    lnk, rev = linker(kb), reviewer(kb)
    for offer in (lambda: classify(kb, lnk, (own, "question"), (theirs, "question")),
                  lambda: retitle(kb, theirs, "Ключ от склада", lnk=lnk)):
        with pytest.raises(enrichment.Conflict) as refused:
            offer()
        assert refused.value.code == "cloud_record"
    with before_the_rule():
        stuck, good = (classify(kb, lnk, (ref, "question")) for ref in (theirs, own))
        title = retitle(kb, theirs, "Ключ от склада", lnk=lnk)
        for p in (stuck, good):
            accept(kb, p, rev)
        out = seal(kb, lnk, rev)["enrichment"]                      # the database refuses the first (0036)
    assert (out["applied"], out["withdrawn"]) == (1, 1)
    assert head(kb, own)[2] == "question" and head(kb, theirs)[2] == "note"
    assert enrichment.withdraw_unwritable(kb) == 1                  # the title that waited for the owner
    for p in (stuck, title):
        view = enrichment.proposal(kb, p["id"])
        assert (view["state"], view["pending_reason"]) == ("withdrawn", "cloud_record")
    # the crystal is left, the record is the owner's own again: nobody declined a title for it
    kb.execute("DELETE FROM remote")
    assert retitle(kb, theirs, "Где искать ключ")["state"] == "pending"


@pytest.mark.parametrize("lm,rm,ls,rs,reason", [
    ("claude-opus-5-5", "claude-opus-5-5-20261101", "observed", "observed", "same_model"),
    ("claude-opus-5-5", "gpt-5.5-codex", "observed", "claimed", "model_unattested"),
    ("claude-opus-5-5", None, "observed", "unknown", "model_unattested"),
])
def test_classification_waits_without_genuine_independent_runs(kb, lm, rm, ls, rs, reason, strict):
    q = note(kb, "q", "Как найти место?")
    lnk, rev = linker(kb), reviewer(kb)
    p = classify(kb, lnk, (q, "question"))
    accept(kb, p, rev)
    seal(kb, lnk, rev, lm=lm, rm=rm, ls=ls, rs=rs)
    view = enrichment.proposal(kb, p["id"])
    assert view["state"] == "pending" and view["pending_reason"] == reason
    assert head(kb, q)[2] == "note"


def test_one_keeper_classification_applies_and_is_recorded_as_not_independent(kb):
    q = note(kb, "q", "Как найти место?")
    lnk, rev = linker(kb), reviewer(kb)
    p = classify(kb, lnk, (q, "question"))
    accept(kb, p, rev)
    seal(kb, lnk, rev, lm="claude-opus-5-5", rm="claude-opus-5-5")
    assert enrichment.proposal(kb, p["id"])["state"] == "applied" and head(kb, q)[2] == "question"
    assert kb.execute("SELECT independent FROM enrich_review WHERE proposal_id = %s",
                      (p["id"],)).fetchone() == (False,)


def test_owner_pin_wins_over_automatic_classification(kb):
    q = note(kb, "q", "Как найти место?")
    lnk, rev = linker(kb), reviewer(kb)
    p = classify(kb, lnk, (q, "question"))
    enrichment.kind_pin(kb, q, agent=OWNER, reason="it stays a note")
    accept(kb, p, rev)
    seal(kb, lnk, rev)
    view = enrichment.proposal(kb, p["id"])
    assert view["state"] == "withdrawn" and view["pending_reason"] == "owner_pinned"
    assert head(kb, q)[2] == "note"
    with pytest.raises(enrichment.Conflict) as e:
        classify(kb, linker(kb), (q, "question"))
    assert e.value.code == "owner_pinned"


def test_edit_after_proposal_makes_it_stale(kb):
    q = note(kb, "q", "Как найти место?")
    lnk, rev = linker(kb), reviewer(kb)
    p = classify(kb, lnk, (q, "question"))
    accept(kb, p, rev)
    edit(kb, q, "Нашёл место по закладке.")
    seal(kb, lnk, rev)
    view = enrichment.proposal(kb, p["id"])
    assert view["state"] == "stale" and head(kb, q)[2] == "note"


def test_unmet_template_rejects_the_classification_and_keeps_the_kind(kb):
    code = strict_kind(kb)
    q = note(kb, "q", "Съездил на объект.")
    lnk, rev = linker(kb), reviewer(kb)
    p = classify(kb, lnk, (q, code))
    accept(kb, p, rev)
    seal(kb, lnk, rev)
    view = enrichment.proposal(kb, p["id"])
    assert view["state"] == "rejected" and view["pending_reason"] == "template_unmet"
    assert view["result"]["issues"]
    assert head(kb, q)[2] == "note"


def test_batch_is_atomic(kb):
    a, b = note(kb, "a", "Как найти место?"), note(kb, "b", "Решили брать закладки.")
    lnk, rev = linker(kb), reviewer(kb)
    p = classify(kb, lnk, (a, "question"), (b, "decision"))
    accept(kb, p, rev)
    enrichment.kind_pin(kb, b, agent=OWNER)
    seal(kb, lnk, rev)
    assert head(kb, a)[2] == "note" and head(kb, b)[2] == "note"
    assert enrichment.proposal(kb, p["id"])["state"] == "withdrawn"


def test_identical_proposals_are_one_decision_and_retries_apply_once(kb):
    q = note(kb, "q", "Как найти место?")
    lnk, rev = linker(kb), reviewer(kb)
    p1 = classify(kb, lnk, (q, "question"))
    p2 = classify(kb, linker(kb), (q, "question"))
    assert p2["id"] == p1["id"] and p2["replayed"]
    accept(kb, p1, rev)
    assert accept(kb, p1, rev)["replayed"]
    with pytest.raises(enrichment.Conflict):
        enrichment.review(kb, p1["id"], principal=reviewer(kb), verdict="accept", reason="me too")
    seal(kb, lnk, rev)
    again = seal(kb, lnk, rev)
    assert again["enrichment"]["applied"] == 0 and head(kb, q)[0] == 2


def test_roles_runs_and_principals_are_enforced(kb):
    q = note(kb, "q", "Как найти место?")
    lnk = linker(kb)
    with pytest.raises(enrichment.Denied):
        enrichment.propose(kb, principal="model:claude-code", op="classify", body={"items": []})
    with pytest.raises(enrichment.Denied):
        enrichment.propose(kb, principal=reviewer(kb), op="classify",
                           body={"items": [{"atom": q, "revision": 1, "kind": "question", "reason": "x"}]})
    p = classify(kb, lnk, (q, "question"))
    with pytest.raises(enrichment.Denied):
        enrichment.review(kb, p["id"], principal=lnk, verdict="accept", reason="mine")
    complete(kb, lnk)
    with pytest.raises(enrichment.Denied) as e:
        classify(kb, lnk, (q, "fact"))
    assert e.value.code == "run_closed"


def test_reject_and_defer(kb):
    q = note(kb, "q", "Как найти место?")
    lnk, rev = linker(kb), reviewer(kb)
    p = classify(kb, lnk, (q, "question"))
    enrichment.review(kb, p["id"], principal=rev, verdict="reject", reason="it is a statement")
    seal(kb, lnk, rev)
    assert enrichment.proposal(kb, p["id"])["state"] == "rejected" and head(kb, q)[2] == "note"


# --- automatic split ---------------------------------------------------------------------------------------------

def parts(kb, ref):
    text = link_review.revision_text(head(kb, ref)[1])
    a, b = "Проверить крепление.", "После испытания сравнить два покрытия."
    return [{"start": text.index(a), "end": text.index(a) + len(a)},
            {"start": text.index(b), "end": text.index(b) + len(b),
             "text": "После испытания крепления сравнить два покрытия."}]


def split(kb, lnk, ref):
    return enrichment.propose(kb, principal=lnk, op="split", body={
        "parent": ref, "revision": head(kb, ref)[0], "parts": parts(kb, ref), "reason": "two independent tasks"})


def test_verified_split_publishes_whole_group_as_ai_children(kb):
    parent = note(kb, "parent", TEXT, qualifiers=[{"label": {"ru": "только для фасада"}}])
    before = head(kb, parent)
    lnk, rev = linker(kb), reviewer(kb)
    p = split(kb, lnk, parent)
    assert [x["quote"] for x in p["body"]["parts"]] == ["Проверить крепление.",
                                                       "После испытания сравнить два покрытия."]
    assert p["preview"]["qualifiers"] == [{"label": {"ru": "только для фасада"}}]
    accept(kb, p, rev)
    assert kb.execute("SELECT count(*) FROM derived_op").fetchone()[0] == 0
    seal(kb, lnk, rev)
    view = enrichment.proposal(kb, p["id"])
    assert view["state"] == "applied"
    op = derived.splits(kb, parent)["as_parent"][0]
    assert op["agent"] == enrichment.PUBLISHER and len(op["children"]) == 2 and op["op_id"] == view["result"]["op_id"]
    assert head(kb, parent) == before
    for child in op["children"]:
        assert authorship.classes(kb, [child["ref"]], OWNER)[child["ref"]] == "agent"
        assert head(kb, child["ref"])[1]["qualifiers"] == [{"label": {"ru": "только для фасада"}}]


def test_split_keeps_plain_words_for_an_unresolved_link(kb):
    parent = note(kb, "parent", TEXT)
    pieces = parts(kb, parent)
    pieces[1]["text"] = "После испытания [[@mount|крепления]] сравнить два покрытия."
    p = enrichment.propose(kb, principal=linker(kb), op="split", body={
        "parent": parent, "revision": 1, "parts": pieces, "reason": "two independent tasks"})
    assert p["body"]["parts"][1]["text"] == "После испытания крепления сравнить два покрытия."


def test_owner_undo_of_a_machine_split_blocks_its_return(kb):
    parent = note(kb, "parent", TEXT)
    lnk, rev = linker(kb), reviewer(kb)
    p = split(kb, lnk, parent)
    accept(kb, p, rev)
    seal(kb, lnk, rev)
    derived.split_undo(kb, enrichment.proposal(kb, p["id"])["result"]["op_id"], agent=OWNER)
    with pytest.raises(enrichment.Conflict) as e:
        split(kb, linker(kb), parent)
    assert e.value.code == "owner_undone"


def test_machine_children_are_not_split_again(kb):
    parent = note(kb, "parent", TEXT)
    lnk, rev = linker(kb), reviewer(kb)
    p = split(kb, lnk, parent)
    accept(kb, p, rev)
    seal(kb, lnk, rev)
    child = derived.splits(kb, parent)["as_parent"][0]["children"][1]["ref"]
    text = link_review.revision_text(head(kb, child)[1])
    with pytest.raises(enrichment.Invalid) as e:
        enrichment.propose(kb, principal=linker(kb), op="split", body={
            "parent": child, "revision": 1, "reason": "smaller",
            "parts": [{"start": 0, "end": 10}, {"start": 11, "end": len(text)}]})
    assert e.value.code == "recursive_decomposition"


def test_split_stale_when_owner_edits_parent_before_sealing(kb):
    parent = note(kb, "parent", TEXT)
    lnk, rev = linker(kb), reviewer(kb)
    p = split(kb, lnk, parent)
    accept(kb, p, rev)
    edit(kb, parent, TEXT + " И ещё.")
    seal(kb, lnk, rev)
    assert enrichment.proposal(kb, p["id"])["state"] == "stale"
    assert kb.execute("SELECT count(*) FROM derived_op").fetchone()[0] == 0


def test_split_follows_the_tidied_layout_of_its_parent(kb):
    """«Поправить оформление» (tags.tidy) keeps the words: the proposed parts are the same letters of the new text."""
    from amemo import tags

    parent = note(kb, "parent", "Проверить крепление.  После испытания сравнить  два покрытия.")
    text = link_review.revision_text(head(kb, parent)[1])
    quotes = ["Проверить крепление.", "После испытания сравнить  два покрытия."]
    lnk, rev = linker(kb), reviewer(kb)
    p = enrichment.propose(kb, principal=lnk, op="split", body={
        "parent": parent, "revision": 1, "reason": "two independent tasks",
        "parts": [{"start": text.index(q), "end": text.index(q) + len(q)} for q in quotes]})
    accept(kb, p, rev)
    assert tags.tidy(kb, uid(parent), 1, agent=OWNER) == (2, True)
    moved = enrichment.proposal(kb, p["id"])["body"]
    assert moved["revision"] == 2 and [x["quote"] for x in moved["parts"]] == [x["text"] for x in moved["parts"]] == [
        "Проверить крепление.", "После испытания сравнить два покрытия."]
    seal(kb, lnk, rev)
    assert enrichment.proposal(kb, p["id"])["state"] == "applied"


# --- automatic named groups --------------------------------------------------------------------------------------

def group(kb, lnk, members, name="Закладка"):
    return enrichment.propose(kb, principal=lnk, op="group", body={
        "name": name, "rationale": "question, observation and decision about one bookmark",
        "members": [{"atom": m, "revision": head(kb, m)[0]} for m in members]})


def test_verified_group_becomes_a_molecule_and_owner_dissolve_is_respected(kb):
    q, o = note(kb, "q", "Как найти место?"), note(kb, "o", "Нашёл по закладке.")
    link(kb, "answers", o, q)
    lnk, rev = linker(kb), reviewer(kb)
    p = group(kb, lnk, [q, o])
    accept(kb, p, rev)
    seal(kb, lnk, rev)
    view = enrichment.proposal(kb, p["id"])
    assert view["state"] == "applied"
    m = derived.molecule(kb, view["result"]["molecule_id"])
    assert m["agent"] == enrichment.PUBLISHER and sorted(m["members"]) == sorted([q, o])
    assert kb.execute("SELECT count(*) FROM link WHERE retired_at IS NULL").fetchone()[0] == 1
    derived.molecule_dissolve(kb, m["id"], agent=OWNER, version=m["version"], reason="not a group")
    with pytest.raises(enrichment.Conflict) as e:
        group(kb, linker(kb), [q, o], name="Другое имя")
    assert e.value.code == "owner_dissolved"


def test_group_of_unconnected_atoms_is_refused(kb):
    q, o = note(kb, "q", "Как найти место?"), note(kb, "o", "Купил хлеб.")
    with pytest.raises(enrichment.Conflict) as e:
        group(kb, linker(kb), [q, o])
    assert e.value.code == "not_connected"


# --- the shared sealing adapter -------------------------------------------------------------------------------

def test_store_adapter_seals_links_and_enrichment_together(kb):
    q = note(kb, "q", "Как найти место?")
    lnk, rev = linker(kb), reviewer(kb)
    p = classify(kb, lnk, (q, "question"))
    accept(kb, p, rev)
    store = enrichment.STORE
    assert store.revision_text is link_review.revision_text      # everything else is the link store itself
    store.complete_run(kb, finished(lnk, lnk.model), read_run=link_review.sealed_evidence)
    out = store.complete_run(kb, finished(rev, rev.model), read_run=link_review.sealed_evidence)
    assert out["enrichment"]["applied"] == 1 and "published" in out


def test_owner_withdraws_a_pending_proposal(kb):
    q = note(kb, "q", "Как найти место?")
    lnk, rev = linker(kb), reviewer(kb)
    p = classify(kb, lnk, (q, "question"))
    enrichment.withdraw(kb, p["id"], agent=OWNER, reason="no")
    accept_err = pytest.raises(enrichment.Conflict)
    with accept_err:
        accept(kb, p, rev)
    listed = enrichment.proposals(kb, atom=q)
    assert [x["state"] for x in listed] == ["withdrawn"]


# --- reviewed kind definitions (the «Мои виды» registry, versioned) ------------------------------------------------

def visit_draft(required=False, label="Визит"):
    return {"label": {"ru": label, "en": "Visit"}, "target": "atom", "family": "source",
            "description": {"ru": "Визит к объекту."},
            "form": [{"key": "about", "path": "about", "label": {"ru": "Куда"}, "type": "object",
                      "required": required}],
            "body": "wanted", "widgets": ["sources"]}


@pytest.mark.parametrize("body", [
    {"code": "visit", "draft": visit_draft()},
    {"code": "fact", "draft": visit_draft()},
    {"code": "thought", "alias_of": "note", "label": {"en": "Thought"}},
    {"code": "idea", "alias_of": "thought", "label": {"en": "Idea"}},
])
def test_registry_changes_and_replay_require_the_owner(kb, body):
    lnk, rev = linker(kb), reviewer(kb)
    before = enrichment.resolve_kind(kb, body["code"])
    with pytest.raises(enrichment.Denied) as error:
        enrichment.propose(kb, principal=lnk, op="define", body=body)
    assert error.value.code == "owner_decides"
    legacy = historical_definition(kb, body, proposer=lnk.run_id, reviewer=rev.run_id)
    assert enrichment.queue(kb, principal=rev) == []
    with pytest.raises(enrichment.NotFound):
        accept(kb, legacy, rev)
    seal(kb, lnk, rev)
    complete(kb, rev)
    assert enrichment.proposal(kb, legacy["id"])["state"] == "pending"
    assert enrichment.resolve_kind(kb, body["code"]) == before
    assert not kb.execute("SELECT id FROM kind_alias").fetchall()
    with pytest.raises(mine.MineError):
        mine.put(kb, "other", visit_draft(), agent="model:claude-code")


def test_owner_can_roll_back_a_historical_definition_change(kb):
    historical_definition(kb, {"code": "visit", "draft": visit_draft()}, applied=True)
    ref = note(kb, "q", "Съездил на объект.", kind="visit")
    original = head(kb, ref)
    renamed = historical_definition(kb, {"code": "visit", "draft": visit_draft(label="Выезд")}, applied=True)
    back = enrichment.define_rollback(kb, renamed["id"], agent=OWNER)
    assert back["result"]["rollback"]["version"] == "1.0.2"
    assert kb.execute("SELECT data->'label'->>'ru' FROM concept WHERE code='visit'").fetchone() == ("Визит",)
    assert registry.concept(kb, None, "kind", "visit")[0]["label"]["ru"] == "Выезд"
    activate_library(kb)
    assert registry.concept(kb, None, "kind", "visit")[0]["label"]["ru"] == "Визит"
    assert head(kb, ref) == original and original[2] == "visit"
    with pytest.raises(enrichment.Conflict):
        enrichment.define_rollback(kb, renamed["id"], agent=OWNER)


def test_rollback_of_a_new_kind_removes_it_unless_records_use_it(kb):
    p = historical_definition(kb, {"code": "visit", "draft": visit_draft()}, applied=True)
    q = note(kb, "q", "Съездил на объект.", kind="visit")
    with pytest.raises(enrichment.Conflict) as e:
        enrichment.define_rollback(kb, p["id"], agent=OWNER)
    assert e.value.code == "in_use"
    enrichment.kind_set(kb, q, "note", agent=OWNER, revision=1)
    enrichment.define_rollback(kb, p["id"], agent=OWNER)
    assert enrichment.resolve_kind(kb, "visit") is None


def applied_alias(kb, code="thought", of="note"):
    return historical_definition(kb, {"code": code, "alias_of": of, "label": {"ru": "Мысль", "en": "Thought"}},
                                 applied=True)


def test_historical_alias_is_found_where_the_kind_is_found_and_old_codes_stay(kb):
    from amemo import api, vocab

    q = note(kb, "q", "Мысль о закладках.")
    view = applied_alias(kb)
    assert view["state"] == "applied" and view["result"]["alias"] == "thought"
    assert enrichment.resolve_kind(kb, "thought") == "note" and enrichment.resolve_kind(kb, "note") == "note"
    entry = next(e for e in vocab.entries(kb, "kind") if e["code"] == "note")
    assert entry["aliases"] == [{"code": "thought", "label": {"ru": "Мысль", "en": "Thought"}}]
    listed = api.record_list(kb, kind="thought")
    assert [r["ref"] for r in listed["items"]] == [q]
    assert head(kb, q)[2] == "note"                                   # atom codes are not rewritten
    f = note(kb, "f", "Крепление проверено.", kind="fact")
    enrichment.kind_set(kb, f, "thought", agent=OWNER, revision=1)
    assert head(kb, f)[2] == "note"                                   # selection by alias stores the kind


def test_alias_rollback_retires_it_and_reads_back(kb):
    from amemo import vocab

    view = applied_alias(kb)
    back = enrichment.define_rollback(kb, view["id"], agent=OWNER, reason="not my word")
    assert back["result"]["rollback"]["alias"] == "thought"
    assert enrichment.resolve_kind(kb, "thought") is None
    assert next(e for e in vocab.entries(kb, "kind") if e["code"] == "note")["aliases"] == []
    with pytest.raises(enrichment.Conflict):
        enrichment.define_rollback(kb, view["id"], agent=OWNER)
    again = applied_alias(kb)                                          # the code may be proposed again
    assert again["state"] == "applied" and enrichment.resolve_kind(kb, "thought") == "note"


def test_own_kind_cannot_shadow_active_reviewed_alias(kb):
    view = applied_alias(kb)
    with pytest.raises(mine.MineError) as error:
        mine.put(kb, "thought", visit_draft(), agent=OWNER)
    assert error.value.code == "exists"
    assert enrichment.resolve_kind(kb, "thought") == "note"
    enrichment.define_rollback(kb, view["id"], agent=OWNER)
    mine.put(kb, "thought", visit_draft(), agent=OWNER)
    assert enrichment.resolve_kind(kb, "thought") == "thought"


def test_delete_custom_kind_requires_retiring_its_alias(kb):
    mine.put(kb, "visit", visit_draft(), agent=OWNER)
    view = applied_alias(kb, code="trip", of="visit")
    with pytest.raises(mine.MineError) as error:
        mine.delete(kb, "visit", agent=OWNER)
    assert error.value.code == "in_use"
    assert enrichment.resolve_kind(kb, "trip") == "visit"
    enrichment.define_rollback(kb, view["id"], agent=OWNER)
    mine.delete(kb, "visit", agent=OWNER)
    assert enrichment.resolve_kind(kb, "trip") is None


def test_pre_rollback_proposal_cannot_reuse_owner_retired_alias(kb):
    lnk, rev = linker(kb), reviewer(kb)
    p = historical_definition(kb, {"code": "thought", "alias_of": "question", "label": {"en": "Inquiry"}},
                              proposer=lnk.run_id, reviewer=rev.run_id)
    view = applied_alias(kb)
    enrichment.define_rollback(kb, view["id"], agent=OWNER)
    seal(kb, lnk, rev)
    assert enrichment.proposal(kb, p["id"])["state"] == "pending"
    assert enrichment.resolve_kind(kb, "thought") is None


def test_clarify_requires_consent_at_proposal_and_publication(kb):
    ref = note(kb, "exact", "Я бы бы хотел записать 12 км.")
    lnk, rev = linker(kb), reviewer(kb)
    body = {"atom": ref, "revision": 1, "lang": "ru", "before": "бы бы", "after": "бы",
            "reason": "Remove a repeated word."}
    with pytest.raises(enrichment.Denied, match="disabled"):
        enrichment.propose(kb, principal=lnk, op="clarify", body=body)
    kb.execute("UPDATE maintenance_state SET allow_clarity = true")
    p = enrichment.propose(kb, principal=lnk, op="clarify", body=body)
    accept(kb, p, rev)
    kb.execute("UPDATE maintenance_state SET allow_clarity = false")
    seal(kb, lnk, rev)
    assert head(kb, ref)[0] == 1
    assert enrichment.proposal(kb, p["id"])["pending_reason"] == "clarity_disabled"


def test_clarify_drops_only_the_link_added_by_catalyst(kb):
    ref = note(kb, "exact", "[[@old|Старое]] крепление нужно проверить.")
    kb.execute("UPDATE maintenance_state SET allow_clarity = true")
    lnk, rev = linker(kb), reviewer(kb)
    body = {"atom": ref, "revision": 1, "lang": "ru", "before": "нужно проверить",
            "after": "следует [[@check|осмотреть]]", "reason": "Use a more precise verb."}
    p = enrichment.propose(kb, principal=lnk, op="clarify", body=body)
    accept(kb, p, rev)
    seal(kb, lnk, rev)
    assert head(kb, ref)[1]["body"]["ru"] == "[[@old|Старое]] крепление следует осмотреть."


def test_clarify_publishes_one_attributed_revision_with_original_in_history(kb):
    from amemo import api

    ref = note(kb, "exact", "Decompose\u0301. Я бы бы хотел записать 12 км.")
    kb.execute("UPDATE maintenance_state SET allow_clarity = true")
    lnk, rev = linker(kb), reviewer(kb)
    body = {"atom": ref, "revision": 1, "lang": "ru", "before": "бы бы", "after": "бы",
            "reason": "Remove a repeated word."}
    p = enrichment.propose(kb, principal=lnk, op="clarify", body=body)
    accept(kb, p, rev)
    seal(kb, lnk, rev)
    head_now, first = api.record(kb, ref), api.record(kb, ref, revision=1)
    assert first["payload"]["body"]["ru"] == "Decompose\u0301. Я бы бы хотел записать 12 км."
    assert head_now["payload"]["body"]["ru"] == first["payload"]["body"]["ru"].replace("бы бы", "бы")
    assert head_now["revision"] == 2 and head_now["agent"] == "model:" + lnk.model
    assert first["agent"] == OWNER
    assert {k: v for k, v in head_now["payload"].items() if k != "body"} == {
        k: v for k, v in first["payload"].items() if k != "body"
    }
    # The next scan cannot polish its own output again.
    with pytest.raises(enrichment.Conflict, match="human"):
        enrichment.propose(kb, principal=linker(kb), op="clarify", body={**body, "revision": 2})
    records.commit(kb, [Item("atom", first["payload"], record_id=uid(ref))], agent=OWNER)
    assert api.record(kb, ref)["revision"] == 3
    with pytest.raises(enrichment.Conflict) as restored:
        enrichment.propose(kb, principal=linker(kb), op="clarify", body={**body, "revision": 3})
    assert restored.value.code == "owner_restored"


def test_a_wording_edit_takes_the_mark_of_a_person_off(kb):
    """«Проверено» is the word of a person about the words that stood there: new words of a model do not inherit it."""
    ref = note(kb, "checked", "Я бы бы хотел записать.")
    records.set_status(kb, "atom", uid(ref), "verified", agent=OWNER)
    kb.execute("UPDATE maintenance_state SET allow_clarity = true")
    lnk, rev = linker(kb), reviewer(kb)
    p = enrichment.propose(kb, principal=lnk, op="clarify", body={
        "atom": ref, "revision": 1, "lang": "ru", "before": "бы бы", "after": "бы", "reason": "Remove a repeated word."})
    accept(kb, p, rev)
    seal(kb, lnk, rev)
    n, payload, _kind, status = head(kb, ref)
    assert (n, payload["body"]["ru"], status) == (2, "Я бы хотел записать.", "auto_verified")


def test_clarify_rejects_ambiguous_spans_numbers_private_and_stale(kb):
    kb.execute("UPDATE maintenance_state SET allow_clarity = true")
    ref = note(kb, "scope", "путь 12 км, путь открыт")
    body = {"atom": ref, "revision": 1, "lang": "ru", "before": "12 км", "after": "12 километров",
            "reason": "Expand the abbreviation."}
    for fields in ({"before": "путь", "after": "дорога"}, {"after": "24 километра"},
                   {"after": "<private>draft</private>"}):
        with pytest.raises(enrichment.Invalid):
            enrichment.propose(kb, principal=linker(kb), op="clarify", body={**body, **fields})
    lnk, rev = linker(kb), reviewer(kb)
    p = enrichment.propose(kb, principal=lnk, op="clarify", body=body)
    accept(kb, p, rev)
    edit(kb, ref, "изменено человеком")
    seal(kb, lnk, rev)
    assert enrichment.proposal(kb, p["id"])["state"] == "stale"
    assert head(kb, ref)[1]["body"]["ru"] == "изменено человеком"


def retitle(kb, ref, *variants, lnk=None, before=None):
    n, payload, _kind, _status = head(kb, ref)
    return enrichment.propose(kb, principal=lnk or linker(kb), op="clarify", body={
        "atom": ref, "revision": n, "field": "label", "lang": "ru", "before": before or payload["label"]["ru"],
        "variants": list(variants), "reason": "A thought reads best as a claim one can argue with."})


def test_a_proposed_title_waits_for_the_owner_and_applies_as_the_owners_edit(kb):
    """Title rules, step 2: the keeper proposes up to three titles; no reviewer run judges them, nothing changes
    until the owner takes one; the revision is the owner's and keeps the text."""
    ref = note(kb, "habits", "Лучше читать по десять страниц каждый день, чем сто раз в месяц.",
               label={"ru": "Привычки"}, summary_plain={"ru": "Привычки"})
    p = retitle(kb, ref, "Регулярность важнее объёма", "Малый шаг каждый день")
    assert p["state"] == "pending" and p["body"]["variants"] == ["Регулярность важнее объёма", "Малый шаг каждый день"]
    assert enrichment.queue(kb, principal=reviewer(kb)) == []
    with pytest.raises(enrichment.Denied) as refused:
        accept(kb, p, reviewer(kb))
    assert refused.value.code == "owner_decides"
    with pytest.raises(enrichment.Conflict) as twice:
        retitle(kb, ref, "Другой заголовок")
    assert twice.value.code == "title_pending"
    with pytest.raises(enrichment.Invalid):
        enrichment.title_accept(kb, p["id"], agent=OWNER, choice=2)
    with pytest.raises(enrichment.Denied):
        enrichment.title_accept(kb, p["id"], agent="model:writer", choice=0)
    done = enrichment.title_accept(kb, p["id"], agent=OWNER, choice=1)
    assert done["state"] == "applied" and done["result"]["label"] == "Малый шаг каждый день"
    n, payload, _kind, _status = head(kb, ref)
    assert n == 2 and payload["label"] == {"ru": "Малый шаг каждый день"}
    assert payload["summary_plain"] == {"ru": "Малый шаг каждый день"}
    assert payload["body"]["ru"].startswith("Лучше читать")
    agent = kb.execute("SELECT cs.agent FROM atom_current c JOIN changeset cs ON cs.id = c.changeset_id "
                       "WHERE c.atom_id = %s", (uid(ref),)).fetchone()[0]
    assert agent == OWNER
    assert credits.current_writer(kb, ref) == authorship.KEEPER_AGENT
    assert enrichment.title_accept(kb, p["id"], agent=OWNER, choice=1)["replayed"] is True


def test_a_taken_title_goes_back_and_comes_again_by_its_batches(kb):
    """«Отменить» and «Вернуть» of the page of a record: each takes back the batch written last."""
    ref = note(kb, "habits", "Лучше читать понемногу каждый день.", label={"ru": "Привычки"})
    p = retitle(kb, ref, "Регулярность важнее объёма")
    taken = enrichment.title_accept(kb, p["id"], agent=OWNER, choice=0)["result"]["changeset_id"]
    back = records.revert(kb, taken, agent=OWNER)
    assert back["restored"] == [ref] and head(kb, ref)[1]["label"] == {"ru": "Привычки"}
    again = records.revert(kb, back["changeset_id"], agent=OWNER)
    assert again["restored"] == [ref] and head(kb, ref)[1]["label"] == {"ru": "Регулярность важнее объёма"}


def test_owner_who_rewords_a_proposed_title_is_credited(kb):
    ref = note(kb, "habits", "Read every day.", label={"ru": "Привычки"})
    p = retitle(kb, ref, "Один шаг каждый день")
    done = enrichment.title_accept(kb, p["id"], agent=OWNER, choice=0, title="Десять страниц в день")
    assert done["body"]["variants"] == ["Один шаг каждый день"]
    assert done["result"]["label"] == "Десять страниц в день"
    assert credits.current_writer(kb, ref) == OWNER


def test_a_declined_title_is_not_proposed_again_and_bad_titles_are_refused(kb):
    ref = note(kb, "habits", "Лучше читать понемногу каждый день.", label={"ru": "Привычки"})
    for bad in (["Итог: всё"], ["a/b"], ["x" * 81], ["Привычки"], [], ["Один", "Один"], ["1", "2", "3", "4"]):
        with pytest.raises(enrichment.Invalid):
            retitle(kb, ref, *bad)
    with pytest.raises(enrichment.Invalid):
        retitle(kb, ref, "Регулярность важнее объёма", before="Не тот заголовок")
    p = retitle(kb, ref, "Регулярность важнее объёма")
    done = enrichment.title_reject(kb, p["id"], agent=OWNER, reason="keep mine")
    assert done["state"] == "rejected" and done["pending_reason"] == "owner_rejected"
    assert head(kb, ref)[1]["label"] == {"ru": "Привычки"}
    with pytest.raises(enrichment.Conflict) as again:
        retitle(kb, ref, "Регулярность важнее объёма")
    assert again.value.code == "owner_declined"
    with pytest.raises(enrichment.Conflict):
        enrichment.title_accept(kb, p["id"], agent=OWNER, choice=0)


def test_a_title_proposal_goes_stale_when_the_owner_edits_the_record(kb):
    ref = note(kb, "habits", "Лучше читать понемногу каждый день.", label={"ru": "Привычки"})
    p = retitle(kb, ref, "Регулярность важнее объёма")
    edit(kb, ref, "Изменено человеком")
    with pytest.raises(enrichment.Conflict) as stale:
        enrichment.title_accept(kb, p["id"], agent=OWNER, choice=0)
    assert stale.value.code == "stale_revision"
    assert enrichment.proposal(kb, p["id"])["state"] == "stale"
    assert head(kb, ref)[1]["label"] == {"ru": "Привычки"}


def test_machine_titles_and_wording_edits_stay_separate(kb):
    """A title proposal needs no wording-edit permission (the owner decides each one); a body edit still does."""
    ref = note(kb, "habits", "Я бы бы читал каждый день.", label={"ru": "Привычки"})
    assert retitle(kb, ref, "Регулярность важнее объёма")["state"] == "pending"
    with pytest.raises(enrichment.Denied, match="disabled"):
        enrichment.propose(kb, principal=linker(kb), op="clarify", body={
            "atom": ref, "revision": 1, "lang": "ru", "before": "бы бы", "after": "бы", "reason": "repeat"})


def test_multi_atom_enrichment_stays_atomic_under_a_narrower_run(kb):
    from amemo.catalyst import scope
    from amemo.maintenance import runs

    first = note(kb, "visible", "Как найти оборудование?")
    second = note(kb, "other", "Что нужно заменить?")
    broad, rev = linker(kb), reviewer(kb)
    p = classify(kb, broad, (first, "question"), (second, "question"))
    with scope.operation(kb, runs.owner(), selection=scope.Selection(atoms=frozenset({uid(first)})), service=True):
        narrow = reviewer(kb)
        assert enrichment.queue(kb, principal=narrow) == []
        with pytest.raises(enrichment.NotFound):
            accept(kb, p, narrow)
    accept(kb, p, rev)
    kb.execute("UPDATE enrich_review SET reviewer_run_id=%s WHERE proposal_id=%s", (narrow.run_id, p["id"]))
    seal(kb, broad, narrow)
    assert enrichment.proposal(kb, p["id"])["state"] == "pending"
    assert head(kb, first)[0] == head(kb, second)[0] == 1
    assert kb.execute("SELECT outcome FROM enrich_review WHERE proposal_id=%s", (p["id"],)).fetchone() == ("staged",)


def test_a_tag_rename_carries_the_pending_proposals_whose_text_still_stands(kb):
    """A rename changes a label (amemo/tags.py): a kind proposal and a title proposal move to the new revision and
    still apply; a wording edit whose passage held the renamed hashtag stays pinned and closes as stale."""
    from amemo import tags

    kb.execute("UPDATE maintenance_state SET allow_clarity = true")
    q = note(kb, "q", "Как найти место? #поиск", tags=["поиск"])
    t = note(kb, "habits", "Лучше читать по десять страниц каждый день. #поиск", label={"ru": "Привычки"},
             summary_plain={"ru": "Привычки"}, tags=["поиск"])
    lnk, rev = linker(kb), reviewer(kb)
    kind = classify(kb, lnk, (q, "question"))
    accept(kb, kind, rev)
    title = retitle(kb, t, "Регулярность важнее объёма")
    wording = enrichment.propose(kb, principal=lnk, op="clarify", body={
        "atom": q, "revision": head(kb, q)[0], "lang": "ru", "before": "место? #поиск", "after": "место #поиск",
        "reason": "Drop the question mark."})
    assert tags.rename(kb, "поиск", "найти", agent=OWNER)["changed"] == 2
    moved = enrichment.proposal(kb, kind["id"])
    assert [i["revision"] for i in moved["inputs"]] == [2] and moved["body"]["items"][0]["revision"] == 2
    assert enrichment.proposal(kb, wording["id"])["inputs"][0]["revision"] == 1
    assert enrichment.title_accept(kb, title["id"], agent=OWNER, choice=0)["state"] == "applied"
    seal(kb, lnk, rev)
    assert enrichment.proposal(kb, kind["id"])["state"] == "applied" and head(kb, q)[2] == "question"
    assert head(kb, t)[1]["label"] == {"ru": "Регулярность важнее объёма"}
    assert head(kb, t)[1]["tags"] == ["найти"]


def test_a_title_suggestion_follows_a_mechanical_title_rebuilt_by_a_rename(kb):
    """The mechanical title holds the renamed tag: the suggestion moves with the new title, the variants still fit
    the text, and taking one works (review T3)."""
    from amemo import tags, titles

    text = "#поиск купить датчик влажности для станции"
    t = note(kb, "buy", text, label={"ru": titles.title_of(text)}, tags=["поиск"])
    title = retitle(kb, t, "Купить датчик влажности")
    assert tags.rename(kb, "поиск", "найти", agent=OWNER)["changed"] == 1
    label = head(kb, t)[1]["label"]["ru"]
    moved = enrichment.proposal(kb, title["id"])
    assert moved["state"] == "pending" and moved["body"]["before"] == label and label.startswith("найти")
    assert enrichment.title_accept(kb, title["id"], agent=OWNER, choice=0)["state"] == "applied"
    assert head(kb, t)[1]["label"] == {"ru": "Купить датчик влажности"}
