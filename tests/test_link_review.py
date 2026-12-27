"""Link review lifecycle (spec 2026-12-04-amemo-agent-linking-policy, «Контракт обхода и проверки»).

A machine edge between two atoms exists only as a typed proposal pinned to two exact revisions, with quotes. It
becomes one active link only after a review in a separate run accepts it on current revisions; with the owner's
independent_review on, the two runs need different exact models."""
import threading
import uuid
from dataclasses import dataclass

import pytest

from maintenance_support import before_the_rule, cloud, run_id

from amemo import db, link_review, records
from amemo.records import Item
from conftest import app_connect

OWNER = "person:owner"


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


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


def note(kb, key, text, kind="fact", agent=OWNER):
    written = records.commit(kb, [Item("atom", {
        "ref": f"@{key}", "kind": kind, "key": key, "label": {"ru": key}, "summary_plain": {"ru": key},
        "body": {"ru": text}, "codes": []})], agent=agent)
    return written.refs[f"@{key}"]


def edit(kb, ref, text):
    payload = current_payload(kb, ref)
    payload["body"] = {"ru": text}
    records.commit(kb, [Item("atom", payload, record_id=ref.split(":", 1)[1])], agent=OWNER)


def current_payload(kb, ref):
    return kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (ref.split(":", 1)[1],)).fetchone()[0]


def revision(kb, ref):
    return kb.execute("SELECT n FROM atom_current WHERE atom_id = %s", (ref.split(":", 1)[1],)).fetchone()[0]


def end(kb, ref, quote, rev=None):
    text = link_review.revision_text(current_payload(kb, ref))
    start = text.index(quote)
    return {"ref": ref, "revision": rev or revision(kb, ref), "quote": quote, "start": start, "end": start + len(quote)}


QUESTION = "Как найти вечером место, где остановился в книге?"
ANSWER = "Оставил на закладке два слова. Вечером по ним нашёл нужный абзац."


@pytest.fixture
def pair(kb):
    q = note(kb, "question", QUESTION, kind="question")
    a = note(kb, "answer", ANSWER)
    return q, a


def propose(kb, pair, principal=None, rel="answers", reason="the observation closes the question"):
    q, a = pair
    return link_review.propose(kb, principal=principal or linker(kb), rel=rel,
                               src=end(kb, a, "по ним нашёл нужный абзац"), dst=end(kb, q, "место, где остановился"),
                               reason=reason, rules_version="linking/1")


def active_links(kb, rel=None):
    sql = "SELECT id, rel, src_atom, dst_atom, agent FROM link WHERE retired_at IS NULL"
    return kb.execute(sql + (" AND rel = %s" if rel else ""), (rel,) if rel else ()).fetchall()


@pytest.fixture
def strict(kb):
    """«Проверять другой моделью» on: today's two-model attestation (plan 2026-12-08-amemo-keeper-agents, D4)."""
    kb.execute("UPDATE maintenance_state SET independent_review = true WHERE id = 1")


# --- migration ------------------------------------------------------------------------------------------------

def test_migration_0014_creates_the_review_store_before_0015(kb):
    names = [r[0] for r in kb.execute("SELECT name FROM schema_migrations ORDER BY name")]
    assert "0014_link_review.sql" in names
    assert all(name < "0014" or name >= "0014_link_review.sql" for name in names)
    for table in ("link_proposal", "link_review", "link_veto"):
        assert kb.execute("SELECT to_regclass(%s)", (table,)).fetchone()[0] is not None


# --- revision text --------------------------------------------------------------------------------------------

def test_revision_text_is_the_full_privacy_stripped_text():
    text = link_review.revision_text({"label": {"ru": "Ключ"}, "summary_plain": {"ru": "Ключ"},
                                      "body": {"ru": "Открыл <private>код 1234</private>мастерскую", "en": "Opened"}})
    assert "1234" not in text and "private" not in text
    assert "Ключ" in text and "мастерскую" in text and "Opened" in text
    assert text.count("Ключ") == 1                                  # a label repeated in the summary is read once


# --- propose --------------------------------------------------------------------------------------------------

def test_linker_proposal_is_pinned_to_two_exact_revisions_with_quotes(kb, pair):
    q, a = pair
    run = linker(kb)
    out = propose(kb, pair, run)
    assert out["state"] == "pending" and out["link_id"] is None
    row = kb.execute("SELECT rel, src_atom, src_revision, dst_atom, dst_revision, src_quote, dst_quote, state, "
                     "proposer_run_id, proposer_model, proposer_model_source FROM link_proposal WHERE id = %s",
                     (out["proposal_id"],)).fetchone()
    assert row == ("answers", uuid.UUID(a[4:]), 1, uuid.UUID(q[4:]), 1, "по ним нашёл нужный абзац",
                   "место, где остановился", "pending", run.run_id, "claude-opus-5-5", "observed")
    assert active_links(kb) == []                                  # a proposal never issues a link


def test_identical_proposal_from_another_linker_is_one_decision(kb, pair):
    first = propose(kb, pair)
    again = propose(kb, pair, linker(kb, model="claude-sonnet-5-5"))
    assert again == {**first, "state": "duplicate"}
    assert kb.execute("SELECT count(*) FROM link_proposal").fetchone()[0] == 1


def test_symmetric_code_normalises_the_ends(kb, pair):
    q, a = pair
    one = link_review.propose(kb, principal=linker(kb), rel="see_also", src=end(kb, a, "закладке"),
                              dst=end(kb, q, "в книге"), reason="same reading habit", rules_version="linking/1")
    two = link_review.propose(kb, principal=linker(kb), rel="see_also", src=end(kb, q, "в книге"),
                              dst=end(kb, a, "закладке"), reason="same reading habit", rules_version="linking/1")
    assert two["proposal_id"] == one["proposal_id"] and two["state"] == "duplicate"


def test_quote_must_sit_at_the_stated_place_of_that_revision(kb, pair):
    q, a = pair
    src = end(kb, a, "два слова")
    src["start"] += 1
    with pytest.raises(link_review.Invalid) as e:
        link_review.propose(kb, principal=linker(kb), rel="answers", src=src, dst=end(kb, q, "в книге"),
                            reason="the note answers the question", rules_version="linking/1")
    assert e.value.code == "quote_mismatch"


def test_quote_of_private_text_is_impossible(kb):
    a = note(kb, "secret", "Код <private>1234</private> от мастерской")
    q = note(kb, "ask", "Где ключ от мастерской?", kind="question")
    text = "Код <private>1234</private> от мастерской"
    with pytest.raises(link_review.NotFound) as e:
        link_review.propose(kb, principal=linker(kb), rel="answers",
                            src={"ref": a, "revision": 1, "quote": "1234", "start": text.index("1234"),
                                 "end": text.index("1234") + 4},
                            dst=end(kb, q, "ключ"), reason="the note answers the question", rules_version="linking/1")
    assert e.value.code == "revision_missing"


@pytest.mark.parametrize("rel", ["same_as", "supersedes", "about", "part_of"])
def test_only_semantic_codes_can_be_proposed(kb, pair, rel):
    with pytest.raises(link_review.Invalid) as e:
        propose(kb, pair, rel=rel)
    assert e.value.code == "rel_not_allowed"


def test_proposal_on_an_old_revision_is_stale(kb, pair):
    q, a = pair
    old = end(kb, a, "два слова")
    edit(kb, a, ANSWER + " Работает.")
    with pytest.raises(link_review.Conflict) as e:
        link_review.propose(kb, principal=linker(kb), rel="answers", src=old, dst=end(kb, q, "в книге"),
                            reason="the note answers the question", rules_version="linking/1")
    assert e.value.code == "stale_revision"


def test_reviewer_cannot_propose_and_labels_are_not_principals(kb, pair):
    with pytest.raises(link_review.Denied) as e:
        propose(kb, pair, reviewer(kb))
    assert e.value.code == "role_forbidden"
    for fake in ({"run_id": uuid.uuid4(), "role": "linker", "model": "x-1", "model_source": "observed"},
                 "model:claude-code", Run(uuid.uuid4(), "linker", "x-1", "header")):
        with pytest.raises(link_review.Denied) as e:
            propose(kb, pair, fake)
        assert e.value.code == "principal_invalid"


def test_reason_is_privacy_stripped_with_a_warning(kb, pair):
    out = propose(kb, pair, reason="it closes the question <private>my PIN 1234</private>")
    assert [w["code"] for w in out["warnings"]] == ["private_removed"]
    stored = kb.execute("SELECT reason FROM link_proposal WHERE id = %s", (out["proposal_id"],)).fetchone()[0]
    assert "1234" not in stored
    with pytest.raises(link_review.Invalid):
        propose(kb, pair, reason="<private>only secret</private>")


def test_identical_manual_link_makes_the_proposal_unneeded(kb, pair):
    q, a = pair
    manual = records.commit(kb, [], [{"rel": "answers", "src": a, "dst": q}], agent=OWNER).links[0]
    out = propose(kb, pair)
    assert out["state"] == "exists" and out["link_id"] == str(manual)
    assert kb.execute("SELECT count(*) FROM link_proposal").fetchone()[0] == 0


# --- review class adapter (graph-roles IN-1) ------------------------------------------------------------------

@pytest.mark.parametrize("agent, accepted, expected", [
    ("person:ann", False, "manual"), ("person:ann", True, "manual"),
    ("model:claude-code", False, "unknown"), ("model:amemo-link-review", True, "accepted")])
def test_classify_is_manual_accepted_or_unknown(agent, accepted, expected):
    assert link_review.classify(agent, accepted) == expected


def test_review_classes_cover_active_links_only(kb, pair):
    q, a = pair
    c = note(kb, "third", "Два слова помогли в рассказе.")
    manual, legacy = records.commit(kb, [], [{"rel": "refines", "src": c, "dst": a},
                                             {"rel": "answers", "src": a, "dst": q}], agent=OWNER).links
    machine = records.commit(kb, [], [{"rel": "see_also", "src": c, "dst": q}], agent="model:claude-code").links[0]
    retired = records.commit(kb, [], [{"rel": "example_of", "src": c, "dst": q}], agent="model:claude-code").links[0]
    records.retire_link(kb, retired, agent=OWNER, reason="wrong")
    classes = link_review.review_classes(kb)
    assert classes == {manual: "manual", legacy: "manual", machine: "unknown"}
    assert link_review.review_classes(kb, [machine, retired]) == {machine: "unknown"}


# --- sealing runs and applying staged verdicts -----------------------------------------------------------------

import hashlib  # noqa: E402
from dataclasses import replace  # noqa: E402

from amemo import link_review_claims as claims  # noqa: E402


def finished(run, model, source="observed", sha=None):
    """The evidence the runner holds once the client exited: requested and reported model, digest of its output."""
    return replace(run, model=model, model_source=source, requested=model,
                   evidence_sha256=sha or hashlib.sha256(run.run_id.bytes).hexdigest())


def seal(conn, run, model, source="observed", sha=None):
    return link_review.complete_run(conn, finished(run, model, source, sha), read_run=link_review.sealed_evidence)


def running(kb, role="reviewer"):
    """A headless run that is still running: its exact model is known only once the client exits."""
    return Run(run_id(kb, role), role, None, "unknown")


def staged_accept(kb, pid, rev, verdict="accept", reason="the result closes the question", counter=None):
    held = kb.execute("SELECT claimed_by FROM link_proposal WHERE id = %s", (pid,)).fetchone()[0]
    if held != rev.run_id:
        assert pid in [i["proposal_id"] for i in claims.claim(kb, principal=rev, limit=20)]
    return claims.resolve(kb, pid, principal=rev, verdict=verdict, reason=reason, counter=counter)


def proposal_state(kb, pid):
    return kb.execute("SELECT state, pending_reason, link_id, claimed_by FROM link_proposal WHERE id = %s",
                      (pid,)).fetchone()


def review_rows(kb, pid):
    return kb.execute("SELECT outcome, void_reason, reviewer_model, reviewer_model_source, link_id FROM link_review "
                      "WHERE proposal_id = %s ORDER BY id", (pid,)).fetchall()


@pytest.fixture
def staged_pair(kb, pair):
    """A linker run proposed answers(A → Q) and finished; a reviewer run staged accept and is still running."""
    lnk, rev = running(kb, "linker"), running(kb)
    pid = propose(kb, pair, lnk)["proposal_id"]
    staged_accept(kb, pid, rev)
    return pid, lnk, rev


def test_staged_accept_is_hidden_until_both_independent_runs_are_sealed(kb, pair, staged_pair):
    pid, lnk, rev = staged_pair
    q, a = pair
    assert active_links(kb) == [] and proposal_state(kb, pid)[0] == "pending"
    out = seal(kb, rev, "gpt-5.5-codex")
    assert out["published"] == 0 and active_links(kb) == []           # the proposer run is not sealed yet
    out = seal(kb, lnk, "claude-opus-5-5")
    assert out["published"] == 1
    [(link_id, rel, src, dst, agent)] = active_links(kb)
    assert (rel, src, dst, agent) == ("answers", uuid.UUID(a[4:]), uuid.UUID(q[4:]), link_review.PUBLISHER)
    assert proposal_state(kb, pid) == ("published", None, link_id, None)
    assert review_rows(kb, pid) == [("applied", None, "gpt-5.5-codex", "observed", link_id)]
    assert link_review.review_classes(kb) == {link_id: "accepted"}
    again = seal(kb, lnk, "claude-opus-5-5")
    assert again["published"] == 0 and len(active_links(kb)) == 1      # sealing twice publishes once


def seal_both(kb, lnk, rev, lm="claude-opus-5-5", rm="gpt-5.5-codex", ls="observed", rs="observed", sha=None):
    seal(kb, lnk, lm, ls, sha)
    return seal(kb, rev, rm, rs, sha)


@pytest.mark.parametrize("lm, rm, reason", [
    ("claude-opus-5-5", "claude-opus-5-5", "same_model"),
    ("claude-opus-5-5", "claude-opus-5-5-20261101", "same_model"),
    ("claude-opus-5-5", None, "model_unattested")])
def test_same_or_unknown_model_defers_and_publishes_nothing(kb, staged_pair, lm, rm, reason, strict):
    pid, lnk, rev = staged_pair
    out = seal_both(kb, lnk, rev, lm=lm, rm=rm, rs="observed" if rm else "unknown")
    assert out["published"] == 0 and active_links(kb) == []
    assert proposal_state(kb, pid) == ("pending", reason, None, None)
    assert review_rows(kb, pid)[0][:2] == ("void", reason)


def test_claimed_model_never_publishes(kb, staged_pair, strict):
    pid, lnk, rev = staged_pair
    seal_both(kb, lnk, rev, rs="claimed")
    assert active_links(kb) == [] and proposal_state(kb, pid)[1] == "model_unattested"


def test_sealed_run_cannot_write_again(kb, pair, staged_pair):
    pid, lnk, rev = staged_pair
    seal_both(kb, lnk, rev)
    with pytest.raises(link_review.Denied) as e:
        propose(kb, pair, lnk, rel="refines")
    assert e.value.code == "run_closed"
    with pytest.raises(link_review.Denied):
        claims.claim(kb, principal=rev)


def test_expired_lease_voids_the_staged_verdict(kb, staged_pair):
    pid, lnk, rev = staged_pair
    kb.execute("UPDATE link_proposal SET claimed_until = now() - interval '1 second' WHERE id = %s", (pid,))
    seal_both(kb, lnk, rev)
    assert active_links(kb) == []
    assert proposal_state(kb, pid) == ("pending", None, None, None)
    assert review_rows(kb, pid)[0][:2] == ("void", "lease_expired")


def test_revision_edited_before_sealing_makes_the_proposal_stale(kb, pair, staged_pair):
    pid, lnk, rev = staged_pair
    edit(kb, pair[1], ANSWER + " Повторил ещё раз.")
    seal_both(kb, lnk, rev)
    assert active_links(kb) == []
    assert proposal_state(kb, pid)[:2] == ("stale", "stale_revision")
    assert review_rows(kb, pid)[0][:2] == ("void", "stale_revision")


def test_reject_and_defer_are_applied_after_sealing(kb, pair):
    q, a = pair
    lnk, rev = running(kb, "linker"), running(kb)
    rejected = propose(kb, pair, lnk)["proposal_id"]
    deferred = link_review.propose(kb, principal=lnk, rel="see_also", src=end(kb, a, "закладке"),
                                   dst=end(kb, q, "в книге"), reason="the same reading habit", rules_version="linking/1")["proposal_id"]
    staged_accept(kb, rejected, rev, verdict="reject", reason="intent only")
    staged_accept(kb, deferred, rev, verdict="defer", reason="needs the third note")
    out = seal_both(kb, lnk, rev)
    assert (out["rejected"], out["deferred"]) == (1, 1)
    assert proposal_state(kb, rejected)[:2] == ("rejected", None)
    assert proposal_state(kb, deferred) == ("pending", "deferred", None, None)
    assert active_links(kb) == []


def test_counter_opens_a_corrected_proposal_owned_by_the_reviewer_run(kb, pair):
    q, a = pair
    lnk, rev = running(kb, "linker"), running(kb)
    pid = propose(kb, pair, lnk, rel="refines")["proposal_id"]
    counter = {"rel": "answers", "src": end(kb, a, "два слова"), "dst": end(kb, q, "в книге"), "reason": "it answers"}
    staged_accept(kb, pid, rev, verdict="counter", reason="the type is answers", counter=counter)
    out = seal_both(kb, lnk, rev)
    assert out["countered"] == 1 and active_links(kb, "refines") == []
    assert proposal_state(kb, pid)[0] == "countered"
    row = kb.execute("SELECT p.rel, p.origin, p.parent_id, p.proposer_run_id, p.proposer_model, p.state "
                     "FROM link_review r JOIN link_proposal p ON p.id = r.counter_id WHERE r.proposal_id = %s",
                     (pid,)).fetchone()
    assert row[:2] == ("answers", "counter") and str(row[2]) == pid
    assert row[3:] == (rev.run_id, "gpt-5.5-codex", "pending")


def test_publication_preserves_a_machine_edge_without_a_delegation(kb, pair):
    q, a = pair
    legacy = records.commit(kb, [], [{"rel": "answers", "src": a, "dst": q}], agent="model:claude-code").links[0]
    lnk, rev = running(kb, "linker"), running(kb)
    pid = propose(kb, pair, lnk)["proposal_id"]
    staged_accept(kb, pid, rev)
    seal_both(kb, lnk, rev)
    [(link_id, *_)] = active_links(kb, "answers")
    assert link_id == legacy and link_review.review_classes(kb) == {legacy: "unknown"}
    assert proposal_state(kb, pid)[:2] == ("pending", "external_link")
    assert review_rows(kb, pid)[0][:2] == ("void", "external_link")
    # no model is asked about it again while the other link stands
    assert not claims.waiting(kb) and claims.claim(kb, principal=running(kb), limit=20) == []
    records.retire_link(kb, legacy, agent=OWNER, reason="wrong")
    assert claims.waiting(kb)


def test_manual_edge_written_meanwhile_is_kept_and_referenced(kb, pair, staged_pair):
    pid, lnk, rev = staged_pair
    q, a = pair
    manual = records.commit(kb, [], [{"rel": "answers", "src": a, "dst": q}], agent=OWNER).links[0]
    seal_both(kb, lnk, rev)
    assert [r[0] for r in active_links(kb)] == [manual]
    assert proposal_state(kb, pid)[:3] == ("published", None, manual)
    assert link_review.review_classes(kb) == {manual: "manual"}


def test_concurrent_sealing_publishes_exactly_once(kb, pg_dsn_two, staged_pair):
    pid, lnk, rev = staged_pair
    seal(kb, lnk, "claude-opus-5-5")
    final = finished(rev, "gpt-5.5-codex")
    errors, barrier = [], threading.Barrier(2)

    def seal_in(dsn):
        try:
            with app_connect(dsn, autocommit=True) as conn:
                barrier.wait()
                link_review.complete_run(conn, final, read_run=link_review.sealed_evidence)
        except Exception as e:      # noqa: BLE001
            errors.append(e)

    threads = [threading.Thread(target=seal_in, args=(pg_dsn_two,)) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert errors == [] and len(active_links(kb)) == 1
    assert [r[0] for r in review_rows(kb, pid)] == ["applied"]


def test_concurrent_identical_proposals_store_one(kb, pg_dsn_two, pair):
    results, barrier = [], threading.Barrier(2)

    def go():
        with app_connect(pg_dsn_two, autocommit=True) as conn:
            barrier.wait()
            results.append(propose(conn, pair)["state"])

    threads = [threading.Thread(target=go) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == ["duplicate", "pending"]
    assert kb.execute("SELECT count(*) FROM link_proposal").fetchone()[0] == 1


@pytest.fixture
def pg_dsn_two(kb):
    """DSN of the test's own schema for a second connection."""
    from psycopg.conninfo import conninfo_to_dict, make_conninfo

    params = conninfo_to_dict(kb.info.dsn)
    params["password"] = kb.info.password
    return make_conninfo(**params)


# --- independence through the runner's finished records (0014 + 0015) ------------------------------------------

def test_identical_evidence_digest_is_one_run_and_publishes_nothing(kb, staged_pair, strict):
    pid, lnk, rev = staged_pair
    seal_both(kb, lnk, rev, sha="a" * 64)
    assert active_links(kb) == [] and proposal_state(kb, pid)[1] == "model_unattested"


def test_default_publication_reads_runner_records_not_the_caller(kb, staged_pair, strict):
    """A direct caller that seals observed evidence without finished maintenance runs publishes nothing."""
    pid, lnk, rev = staged_pair
    link_review.complete_run(kb, finished(lnk, "claude-opus-5-5"))
    link_review.complete_run(kb, finished(rev, "gpt-5.5-codex"))
    assert active_links(kb) == [] and proposal_state(kb, pid)[1] == "model_unattested"


def runner_run(kb, role, model, *, source="observed", state="done"):
    from amemo.maintenance import attest, runs
    run_id = runs.start(kb, role=role, client="claude-code", requested=model, interval_end=None)
    return run_id, (lambda: (runs.record_evidence(kb, run_id, attest.ModelEvidence(
        client="claude-code", requested=model, model=model if source == "observed" else None, source=source,
        evidence_sha256=hashlib.sha256(run_id.bytes).hexdigest(), run_id=str(run_id))),
        runs.finish(kb, run_id, state=state)))


@pytest.mark.parametrize("reviewer_model, reviewer_state, published", [
    ("gpt-5.5-codex", "done", True),
    ("claude-opus-5-5-20261101", "done", False),          # same family behind a dated snapshot
    ("gpt-5.5-codex", "failed", False)])                  # a reviewer that did not finish as done
def test_publication_with_real_maintenance_runs(kb, pair, reviewer_model, reviewer_state, published, strict):
    lnk_id, finish_lnk = runner_run(kb, "linker", "claude-opus-5-5")
    rev_id, finish_rev = runner_run(kb, "reviewer", reviewer_model, state=reviewer_state)
    lnk, rev = Run(lnk_id, "linker", None, "unknown"), Run(rev_id, "reviewer", None, "unknown")
    pid = propose(kb, pair, lnk)["proposal_id"]
    staged_accept(kb, pid, rev)
    finish_lnk()
    link_review.complete_run(kb, Run(lnk_id, "linker", "claude-opus-5-5", "observed"))
    finish_rev()
    link_review.complete_run(kb, Run(rev_id, "reviewer", reviewer_model, "observed"))
    assert (len(active_links(kb)) == 1) is published
    assert proposal_state(kb, pid)[0] == ("published" if published else "pending")


# --- a record of a connected cloud crystal ---------------------------------------------------------------------

@pytest.mark.parametrize("theirs", [0, 1])
def test_a_link_with_a_cloud_record_starts_in_the_own_one(kb, pair, theirs):
    """The ends of a symmetric proposal are stored in the order of their ids. Its link is turned round when it would
    start in the cloud record, and an edit of the own record still finds it."""
    ends = sorted(pair)
    own = ends[1 - theirs]
    cloud(kb, ends[theirs])
    lnk, rev = running(kb, "linker"), running(kb)
    q, a = pair
    pid = link_review.propose(kb, principal=lnk, rel="see_also", src=end(kb, a, "закладке"), dst=end(kb, q, "в книге"),
                              reason="the same reading habit", rules_version="linking/1")["proposal_id"]
    staged_accept(kb, pid, rev)
    assert seal_both(kb, lnk, rev)["published"] == 1
    [(link_id, _rel, src, dst, _agent)] = active_links(kb, "see_also")
    assert (src, dst) == (uuid.UUID(own[4:]), uuid.UUID(ends[theirs][4:]))
    edit(kb, own, "Теперь о другом.")
    assert active_links(kb) == [] and proposal_state(kb, pid)[:3] == ("stale", "stale_revision", link_id)


def test_a_directed_link_from_a_cloud_record_is_not_offered(kb, pair):
    cloud(kb, pair[1])
    with pytest.raises(link_review.Conflict) as e:
        propose(kb, pair)
    assert e.value.code == "cloud_record"
    with before_the_rule():
        pid = propose(kb, pair)["proposal_id"]
        assert claims.waiting(kb)
    assert not claims.waiting(kb) and claims.claim(kb, principal=running(kb), limit=20) == []
    assert link_review.withdraw_unwritable(kb) == 1 and link_review.withdraw_unwritable(kb) == 0
    assert proposal_state(kb, pid) == ("withdrawn", "cloud_record", None, None)


def test_the_guard_refuses_one_verdict_and_the_next_is_published(kb, pair):
    """The database has the last word (0036): nothing of the refused verdict stays, and the run goes on."""
    q, a = pair
    own = note(kb, "third", "Два слова помогли в рассказе.")
    cloud(kb, a)
    lnk, rev = running(kb, "linker"), running(kb)
    with before_the_rule():
        refused = propose(kb, pair, lnk)["proposal_id"]
        good = link_review.propose(kb, principal=lnk, rel="refines", src=end(kb, own, "Два слова"),
                                   dst=end(kb, q, "в книге"), reason="a case of the same question",
                                   rules_version="linking/1")["proposal_id"]
        for pid in (refused, good):
            staged_accept(kb, pid, rev)
        out = seal_both(kb, lnk, rev)
    assert out["void"] == {"cloud_record": 1} and out["published"] == 1
    assert proposal_state(kb, refused) == ("withdrawn", "cloud_record", None, None)
    assert review_rows(kb, refused)[0][:2] == ("void", "cloud_record")
    assert [row[2] for row in active_links(kb)] == [uuid.UUID(own[4:])]


@pytest.mark.parametrize("gone", ["relation", "correction"])
def test_a_verdict_closed_for_good_is_no_work_done(kb, pair, monkeypatch, gone):
    """The vocabulary lost the relation, or the reviewer's correction can never be opened: the reason is one the
    counters of a pass leave out and the history has words for."""
    from datetime import datetime, timezone

    from amemo.maintenance import progress, runner

    def unavailable(*_args, **_kwargs):
        raise link_review.Conflict("proposal_unavailable", "proposal unavailable")

    q, a = pair
    lnk, rev = running(kb, "linker"), running(kb)
    pid = propose(kb, pair, lnk)["proposal_id"]
    if gone == "relation":
        staged_accept(kb, pid, rev)
        monkeypatch.setattr(link_review, "_recheck", lambda *_: "rel_not_allowed")
    else:
        staged_accept(kb, pid, rev, verdict="counter", reason="it only narrows the question", counter={
            "rel": "refines", "src": end(kb, a, "два слова"), "dst": end(kb, q, "в книге"), "reason": "it narrows it"})
        monkeypatch.setattr(link_review, "_insert_proposal", unavailable)
    assert runner._handled(kb, rev.run_id, "reviewer") == 1
    assert seal_both(kb, lnk, rev)["void"] == {"not_written": 1}
    assert proposal_state(kb, pid) == ("withdrawn", "not_written", None, None)
    assert review_rows(kb, pid)[0][:2] == ("void", "not_written")
    assert runner._handled(kb, rev.run_id, "reviewer") == 0
    counts = progress._events(kb, [lnk.run_id, rev.run_id], datetime.now(timezone.utc))[1]
    assert counts == {"links": 0, "groups": 0, "other": 0, "verdicts": 0}


def test_a_relation_that_left_the_vocabulary_holds_up_no_reviewer(kb, pair, monkeypatch):
    propose(kb, pair)

    def gone(_conn, rel):
        raise link_review.Invalid("rel_not_allowed", rel)

    monkeypatch.setattr(link_review, "_concept", gone)
    assert not claims.waiting(kb) and claims.claim(kb, principal=running(kb), limit=20) == []


# --- stale reconciliation, waiting, owner withdrawal, history ---------------------------------------------------

@pytest.fixture
def published(kb, pair, staged_pair):
    pid, lnk, rev = staged_pair
    seal_both(kb, lnk, rev)
    [(link_id, *_)] = active_links(kb)
    return pid, link_id


def test_editing_a_pinned_atom_hides_its_published_link_at_once(kb, pair, published):
    pid, link_id = published
    edit(kb, pair[0], QUESTION + " И утром тоже.")
    assert active_links(kb) == [] and link_review.review_classes(kb) == {}
    assert proposal_state(kb, pid)[:3] == ("stale", "stale_revision", link_id)     # history keeps the decision
    assert link_review.reconcile(kb) == {"stale": 0, "hidden": 0}


def test_editing_an_atom_makes_its_pending_proposals_stale_at_once(kb, pair):
    pid = propose(kb, pair)["proposal_id"]
    edit(kb, pair[1], ANSWER + " Ещё раз.")
    assert proposal_state(kb, pid)[:2] == ("stale", "stale_revision")
    assert link_review.reconcile(kb) == {"stale": 0, "hidden": 0}


@pytest.mark.parametrize("away", ["deprecated", "rejected"])
def test_links_and_proposals_of_a_record_out_of_use_rest_and_are_back_with_it(kb, pair, published, away):
    """Nothing is retired by it: a retired row never comes back, and a closed proposal is never made again."""
    from amemo import api, lookup
    from amemo.maintenance import status

    pid, link_id = published
    q, a = pair
    again = link_review.propose(kb, principal=linker(kb), rel="refines", src=end(kb, a, "закладке"),
                                dst=end(kb, q, "в книге"), reason="it narrows it", rules_version="linking/1")
    records.commit(kb, [], [{"rel": "example_of", "src": a, "dst": q}], agent=OWNER)      # a link of the person

    def seen():
        return (sorted(x["rel"] for x in lookup.links(kb, q[4:])), set(link_review.review_classes(kb).values()),
                api.base(kb)["counts"]["links"], claims.waiting(kb), sum(status._pending(kb).values()))

    whole = seen()
    assert whole == (["answers", "example_of"], {"manual", "accepted"}, 2, True, 1)
    records.set_status(kb, "atom", uuid.UUID(a[4:]), away, agent=OWNER)
    assert seen() == (["example_of"], {"manual"}, 1, False, 0)
    assert link_review.reconcile(kb) == {"stale": 0, "hidden": 0}                         # nor by the sweep
    records.set_status(kb, "atom", uuid.UUID(a[4:]), "needs_review", agent=OWNER)
    assert seen() == whole and proposal_state(kb, pid)[:3] == ("published", None, link_id)
    assert proposal_state(kb, again["proposal_id"])[0] == "pending"
    records.set_status(kb, "atom", uuid.UUID(a[4:]), away, agent=OWNER)
    edit(kb, q, QUESTION + " И утром тоже.")                         # its other end says something else meanwhile
    records.set_status(kb, "atom", uuid.UUID(a[4:]), "needs_review", agent=OWNER)
    assert seen() == (["example_of"], {"manual"}, 1, False, 0)
    assert proposal_state(kb, pid)[:2] == ("stale", "stale_revision")


@pytest.mark.parametrize("meanwhile", ["nothing", "edited", "withdrawn"])
def test_a_link_that_a19_retired_with_its_record_is_back_as_a_new_one(kb, pair, published, meanwhile):
    """0.1.0a19 retired the link when an end went out of use. «Вернуть» gives the decision a new one while both texts
    are the reviewed ones and the owner did not withdraw the relation."""
    from amemo import away

    pid, link_id = published
    q, a = pair
    assert away.put_away(kb, [a], agent=OWNER)["done"] == [a]
    with kb.transaction():
        link_review._retire(kb, link_id, agent=link_review.PUBLISHER, reason="as 0.1.0a19 did")
        kb.execute("UPDATE link_proposal SET pending_reason = 'stale_revision' WHERE id = %s", (pid,))
    assert active_links(kb) == [] and proposal_state(kb, pid)[:3] == ("stale", "stale_revision", link_id)
    if meanwhile == "edited":
        edit(kb, q, QUESTION + " И утром тоже.")
    if meanwhile == "withdrawn":
        link_review.withdraw(kb, owner=OWNER, rel="answers", src=a, dst=q, reason="не об этом")
    assert away.bring_back(kb, [a], agent=OWNER)["done"] == [a]
    if meanwhile != "nothing":
        assert active_links(kb) == []
        return
    [(new, *link)] = active_links(kb)
    assert new != link_id and link == ["answers", uuid.UUID(a[4:]), uuid.UUID(q[4:]), link_review.PUBLISHER]
    assert proposal_state(kb, pid) == ("published", None, new, None) and review_rows(kb, pid)[0][4] == new
    assert link_review.review_classes(kb) == {new: "accepted"}


def test_background_sweep_catches_a_change_that_skipped_the_writer(kb, pair, published):
    """A status set outside records (an old client, a restore) is caught by the full sweep, not by a scoped one."""
    pid, link_id = published
    other = note(kb, "other", "Несвязанная заметка.")
    kb.execute("UPDATE atom SET status = 'superseded' WHERE id = %s", (pair[1][4:],))
    assert link_review.reconcile(kb, atoms=[uuid.UUID(other[4:])]) == {"stale": 0, "hidden": 0}
    assert len(active_links(kb)) == 1
    assert link_review.reconcile(kb) == {"stale": 1, "hidden": 1}
    assert active_links(kb) == [] and proposal_state(kb, pid)[:2] == ("stale", "stale_revision")
    assert link_review.reconcile(kb) == {"stale": 0, "hidden": 0}


def test_mark_waiting_sets_a_reason_without_an_owner_task(kb, pair):
    pid = propose(kb, pair)["proposal_id"]
    items = kb.execute("SELECT count(*) FROM review_item").fetchone()[0]
    assert link_review.mark_waiting(kb, reason="reviewer_unavailable") == 1
    assert proposal_state(kb, pid)[:2] == ("pending", "reviewer_unavailable")
    assert kb.execute("SELECT count(*) FROM review_item").fetchone()[0] == items
    with pytest.raises(link_review.Invalid):
        link_review.mark_waiting(kb, reason="anything")


def test_owner_withdrawal_retires_the_link_and_blocks_republishing(kb, pair, published):
    pid, link_id = published
    q, a = pair
    out = link_review.withdraw(kb, owner=OWNER, rel="answers", src=a, dst=q, reason="not an answer")
    assert out["retired_link_id"] == str(link_id) and active_links(kb) == []
    assert proposal_state(kb, pid)[:2] == ("withdrawn", "owner_withdrawn")
    edit(kb, a, ANSWER + " Снова.")                                 # new revisions do not lift the veto
    with pytest.raises(link_review.Conflict) as e:
        propose(kb, pair)
    assert e.value.code == "vetoed"
    with pytest.raises(link_review.Conflict):                       # nor does an association with the same basis
        link_review.propose(kb, principal=linker(kb), rel="see_also", src=end(kb, a, "закладке"),
                            dst=end(kb, q, "в книге"), reason="the note answers the question", rules_version="linking/1")
    assert link_review.withdraw(kb, owner=OWNER, rel="answers", src=a, dst=q, reason="again")["veto_id"] == out["veto_id"]
    assert link_review.restore(kb, owner=OWNER, rel="answers", src=a, dst=q) is True
    assert propose(kb, pair)["state"] == "pending"
    assert link_review.restore(kb, owner=OWNER, rel="answers", src=a, dst=q) is False


def test_withdrawal_during_staging_wins_over_the_verdict(kb, pair, staged_pair):
    pid, lnk, rev = staged_pair
    q, a = pair
    link_review.withdraw(kb, owner=OWNER, rel="answers", src=a, dst=q, reason="no")
    seal_both(kb, lnk, rev)
    assert active_links(kb) == [] and proposal_state(kb, pid)[0] == "withdrawn"
    assert review_rows(kb, pid)[0][:2] == ("void", "owner_withdrawn")


@pytest.mark.parametrize("owner", ["model:claude-code", Run(uuid.uuid4(), "linker", "x-1", "observed"), "ann"])
def test_only_a_person_can_withdraw(kb, pair, owner):
    q, a = pair
    with pytest.raises(link_review.Denied) as e:
        link_review.withdraw(kb, owner=owner, rel="answers", src=a, dst=q, reason="no")
    assert e.value.code == "owner_required"


def test_proposal_view_is_privacy_safe_and_carries_the_review_history(kb, pair, published):
    pid, link_id = published
    q, a = pair
    view = link_review.proposal_view(kb, pid, readable=lambda atom: True)
    assert view["state"] == "published" and view["link_id"] == str(link_id)
    assert view["src"] == {"ref": a, "revision": 1, "quote": "по ним нашёл нужный абзац",
                           "start": view["src"]["start"], "end": view["src"]["end"]}
    assert [r["verdict"] for r in view["reviews"]] == ["accept"]
    assert view["reviews"][0]["outcome"] == "applied" and view["reviews"][0]["reviewer_model"] == "gpt-5.5-codex"
    assert link_review.proposal_view(kb, pid, readable=lambda atom: str(atom) != q[4:]) is None
    assert [v["proposal_id"] for v in link_review.history(kb, a, readable=lambda atom: True)] == [pid]
    assert link_review.history(kb, a, readable=lambda atom: str(atom) != q[4:]) == []


def test_review_operations_are_reachable_from_the_store_module(kb, pair):
    pid = propose(kb, pair)["proposal_id"]
    rev = running(kb)
    assert [i["proposal_id"] for i in link_review.claim(kb, principal=rev)] == [pid]
    assert link_review.release(kb, pid, principal=rev)["released"] is True
    link_review.claim(kb, principal=rev)
    assert link_review.resolve(kb, pid, principal=rev, verdict="defer", reason="later")["outcome"] == "staged"


@pytest.mark.parametrize("role", ["linker", "reviewer"])
@pytest.mark.parametrize("verdict", ["accept", "reject", "defer"])
def test_sealing_restored_verdict_requires_both_original_selections(kb, pair, role, verdict):
    from amemo.catalyst import scope
    from amemo.maintenance import runs

    lnk, rev = running(kb, "linker"), running(kb)
    pid = propose(kb, pair, lnk)["proposal_id"]
    staged_accept(kb, pid, rev, verdict=verdict)
    # A restored journal can point at a real run whose selection lacked the second endpoint.
    with scope.operation(kb, runs.owner(), selection=scope.Selection(atoms=frozenset({uuid.UUID(pair[0][4:])})),
                         service=True):
        narrow = running(kb, role)
    if role == "linker":
        kb.execute("UPDATE link_proposal SET proposer_run_id=%s WHERE id=%s", (narrow.run_id, pid))
        lnk = narrow
    else:
        kb.execute("UPDATE link_review SET reviewer_run_id=%s WHERE proposal_id=%s", (narrow.run_id, pid))
        kb.execute("UPDATE link_proposal SET claimed_by=%s WHERE id=%s", (narrow.run_id, pid))
        rev = narrow
    for _ in range(2):
        seal_both(kb, lnk, rev)
        assert proposal_state(kb, pid) == ("pending", None, None, rev.run_id)
        assert review_rows(kb, pid)[0][0] == "staged"
        assert not active_links(kb)


def test_revoking_after_staging_preserves_other_owner_and_manual_recovery(kb, pair, staged_pair):
    from amemo import api
    from amemo.catalyst import scope
    from amemo.maintenance import runs

    pid, lnk, rev = staged_pair
    secret = runs.issue_credential(kb, rev.run_id)
    with scope.operation(kb, "person:second", service=True):
        other = running(kb)
        other_secret = runs.issue_credential(kb, other.run_id)
        assert not claims.claim(kb, principal=other)
    seal(kb, lnk, "claude-opus-5-5")
    scope.revoke(kb, runs.owner())
    assert runs.principal(kb, secret) is None
    with pytest.raises(api.Conflict):
        seal(kb, rev, "gpt-5.5-codex")
    with scope.operation(kb, "person:second", service=True):
        assert runs.principal(kb, other_secret).run_id == other.run_id
        assert not claims.claim(kb, principal=other)
    assert not active_links(kb) and review_rows(kb, pid)[0][0] == "staged"
    link_review.withdraw(kb, owner=OWNER, rel="answers", src=pair[1], dst=pair[0], reason="owner retired decision")
    assert proposal_state(kb, pid)[0] == "withdrawn" and review_rows(kb, pid)[0][0] == "void"


def test_unbound_legacy_run_cannot_publish_or_clear_staged_work_on_takeover(kb, staged_pair):
    from amemo import api
    from amemo.maintenance import runs

    pid, lnk, rev = staged_pair
    seal(kb, lnk, "claude-opus-5-5")
    kb.execute("DELETE FROM catalyst_run_scope WHERE run_id=%s", (rev.run_id,))
    with pytest.raises(api.Forbidden):
        seal(kb, rev, "gpt-5.5-codex")
    with runs.lease(kb, holder="replacement") as acquired:
        assert acquired
    assert proposal_state(kb, pid) == ("pending", None, None, rev.run_id)
    assert review_rows(kb, pid)[0][0] == "staged" and not active_links(kb)


@pytest.mark.parametrize("mode", ["read", "deny"])
def test_claim_skips_inaccessible_first_candidate_before_limit(kb, pair, mode):
    from amemo import crystals, rights
    from amemo.catalyst import scope
    from amemo.maintenance import runs

    other = crystals.create(kb, "Work", agent=OWNER)["id"]
    restricted = note(kb, "restricted", ANSWER)
    kb.execute("UPDATE atom SET crystal=%s WHERE id=%s", (other, restricted[4:]))
    owner = runs.owner()
    rights.choose(kb, owner, "catalyst", seen=rights.version(kb, owner), crystal=uuid.UUID(other), mode=mode)
    lnk = running(kb, "linker")
    # a closed record is not there for him; one he only reads may be the other end of a link, never its start
    with pytest.raises(link_review.NotFound if mode == "deny" else link_review.Conflict) as refused:
        propose(kb, (pair[0], restricted), lnk)
    assert mode == "deny" or refused.value.code == "cloud_record"
    with scope.operation(kb, "person:second", service=True):
        foreign = propose(kb, (pair[0], restricted), running(kb, "linker"))["proposal_id"]
    visible = propose(kb, pair, lnk)["proposal_id"]
    rev = running(kb)
    assert [i["proposal_id"] for i in claims.claim(kb, principal=rev, limit=1)] == [visible]
    with pytest.raises(link_review.NotFound):
        claims.resolve(kb, foreign, principal=rev, verdict="reject", reason="outside the grant")
    assert proposal_state(kb, foreign) == ("pending", None, None, None)
    with scope.operation(kb, owner, service=True):
        assert link_review.mark_waiting(kb, reason="reviewer_unavailable") == 0
    assert proposal_state(kb, foreign) == ("pending", None, None, None)
