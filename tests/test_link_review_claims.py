"""Pending review operations over the link review store (migration 0014): claim, release and resolve.

A reviewer run claims a pending proposal under a DB lease, then stages one verdict. Nothing is published here: the
staged link_review row waits until the runner seals both runs with their model evidence."""
import threading
import uuid

import pytest

from maintenance_support import run_id

from amemo import db, link_review, link_review_claims as claims
from test_link_review import ANSWER, OWNER, QUESTION, Run, active_links, edit, end, linker, note, propose, reviewer
from conftest import app_connect


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


@pytest.fixture
def pair(kb):
    return note(kb, "question", QUESTION, kind="question"), note(kb, "answer", ANSWER)


def running_reviewer(kb):
    """A real headless reviewer that is still running: its model is known only at exit."""
    return Run(run_id(kb, "reviewer"), "reviewer", None, "unknown")


def staged(kb, pid):
    return kb.execute("SELECT reviewer_run_id, verdict, reason, counter, outcome, reviewer_model, "
                      "reviewer_model_source, counter_id, link_id, finalized_at FROM link_review "
                      "WHERE proposal_id = %s ORDER BY id", (pid,)).fetchall()


def proposal(kb, pid):
    return kb.execute("SELECT state, pending_reason, claimed_by, claimed_until IS NOT NULL, link_id "
                      "FROM link_proposal WHERE id = %s", (pid,)).fetchone()


def counter_body(kb, pair, rel="refines", reason="it narrows the question"):
    q, a = pair
    return {"rel": rel, "src": end(kb, a, "два слова"), "dst": end(kb, q, "в книге"), "reason": reason}


@pytest.fixture
def pid(kb, pair):
    return propose(kb, pair)["proposal_id"]


# --- claim -----------------------------------------------------------------------------------------------------

def test_claim_returns_pinned_ends_with_full_private_safe_text_and_a_db_lease(kb, pair, pid):
    q, a = pair
    rev = running_reviewer(kb)
    items = claims.claim(kb, principal=rev)
    assert [i["proposal_id"] for i in items] == [pid]
    item = items[0]
    assert item["rel"] == "answers" and item["symmetric"] is False and item["rules_version"] == "linking/1"
    assert item["reason"] == "the observation closes the question" and item["origin"] == "linker"
    src = item["src"]
    assert {k: src[k] for k in ("ref", "revision", "quote")} == {"ref": a, "revision": 1,
                                                                  "quote": "по ним нашёл нужный абзац"}
    assert src["text"][src["start"]:src["end"]] == src["quote"]
    assert item["dst"]["ref"] == q and item["dst"]["text"][item["dst"]["start"]:item["dst"]["end"]] == "место, где остановился"
    assert set(item["proposer"]) == {"run_id"}
    row = kb.execute("SELECT claimed_by, claimed_until > now() + interval '1 hour 59 minutes', "
                     "claimed_until <= now() + interval '2 hours' FROM link_proposal WHERE id = %s", (pid,)).fetchone()
    assert row == (rev.run_id, True, True)


def test_claim_text_never_carries_private_parts(kb, pair):
    q, a = pair
    hidden = note(kb, "secret", ANSWER + " <private>под ковриком 1234</private>")
    run = linker(kb)
    with pytest.raises(link_review.NotFound) as error:
        propose(kb, (q, hidden), run)
    assert error.value.code == "revision_missing"

    # Older releases could queue a public quote from an atom containing a private passage.
    legacy = propose(kb, pair, run)["proposal_id"]
    pin = end(kb, hidden, "по ним нашёл нужный абзац")
    kb.execute("UPDATE link_proposal SET src_atom=%s, src_revision=%s, src_start=%s, src_end=%s WHERE id=%s",
               (uuid.UUID(hidden[4:]), pin["revision"], pin["start"], pin["end"], legacy))
    allowed = propose(kb, pair, run)["proposal_id"]
    items = claims.claim(kb, principal=reviewer(kb), limit=2)
    assert [item["proposal_id"] for item in items] == [allowed]
    assert items[0]["src"]["ref"] == a and ANSWER in items[0]["src"]["text"]
    assert "1234" not in items[0]["src"]["text"] and "<private>" not in items[0]["src"]["text"]
    assert proposal(kb, legacy)[2:4] == (None, False)


def test_only_a_valid_reviewer_principal_can_claim(kb, pid):
    with pytest.raises(link_review.Denied) as e:
        claims.claim(kb, principal=linker(kb))
    assert e.value.code == "role_forbidden"
    for fake in ({"run_id": uuid.uuid4(), "role": "reviewer", "model": None, "model_source": "unknown"},
                 "model:codex", Run(uuid.uuid4(), "reviewer", "x-1", "header")):
        with pytest.raises(link_review.Denied) as e:
            claims.claim(kb, principal=fake)
        assert e.value.code == "principal_invalid"


def test_a_sealed_run_cannot_claim(kb, pid):
    rev = reviewer(kb)
    kb.execute("INSERT INTO link_run (run_id, role, model, model_source) VALUES (%s, 'reviewer', %s, 'observed')",
               (rev.run_id, rev.model))
    with pytest.raises(link_review.Denied) as e:
        claims.claim(kb, principal=rev)
    assert e.value.code == "run_closed"


@pytest.mark.parametrize("limit", [0, 21, "1", True])
def test_claim_limit_is_bounded(kb, pid, limit):
    with pytest.raises(link_review.Invalid) as e:
        claims.claim(kb, principal=reviewer(kb), limit=limit)
    assert e.value.code == "limit_invalid"


def test_no_self_review_and_no_same_exact_model(kb, pair):
    run = Run(run_id(kb, "linker"), "linker", "gpt-5.5-codex", "observed")
    pid = propose(kb, pair, run)["proposal_id"]
    with pytest.raises(link_review.Denied) as error:
        claims.claim(kb, principal=Run(run.run_id, "reviewer", None, "unknown"))
    assert error.value.code == "run_closed"
    assert claims.claim(kb, principal=reviewer(kb, model="gpt-5.5-codex")) == []
    assert proposal(kb, pid)[2:4] == (None, False)
    items = claims.claim(kb, principal=reviewer(kb, model="claude-sonnet-5-5"))
    assert [item["proposal_id"] for item in items] == [pid]


def test_an_active_claim_is_not_handed_out_twice_until_the_lease_expires(kb, pid):
    first, second = running_reviewer(kb), running_reviewer(kb)
    assert len(claims.claim(kb, principal=first)) == 1
    assert claims.claim(kb, principal=second) == []
    kb.execute("UPDATE link_proposal SET claimed_until = now() - interval '1 second' WHERE id = %s", (pid,))
    assert [i["proposal_id"] for i in claims.claim(kb, principal=second)] == [pid]
    with pytest.raises(link_review.Conflict) as e:                       # the first reviewer lost the lease
        claims.resolve(kb, pid, principal=first, verdict="accept", reason="fits")
    assert e.value.code == "claim_not_held"


def test_stale_inactive_or_vetoed_pairs_are_not_claimed(kb, pair, pid):
    q, a = pair
    edit(kb, a, "Оставил на закладке два слова. Вечером по ним нашёл нужный абзац. Работает.")
    assert claims.claim(kb, principal=reviewer(kb)) == []
    other = note(kb, "other", "Закладка из двух слов помогла.")
    link_review.propose(kb, principal=linker(kb), rel="refines", src=end(kb, other, "Закладка"),
                        dst=end(kb, q, "в книге"), reason="it narrows the question", rules_version="linking/1")
    kb.execute("INSERT INTO link_veto (id, rel, a_atom, b_atom, owner, reason) VALUES (%s, 'refines', %s, %s, %s, 'no')",
               (link_review.uuid7(), uuid.UUID(other[4:]), uuid.UUID(q[4:]), OWNER))
    assert claims.claim(kb, principal=reviewer(kb)) == []
    third = note(kb, "third", "Два слова на закладке.")
    link_review.propose(kb, principal=linker(kb), rel="example_of", src=end(kb, third, "закладке"),
                        dst=end(kb, q, "в книге"), reason="a concrete instance of it", rules_version="linking/1")
    kb.execute("UPDATE atom SET status = 'deprecated' WHERE id = %s", (uuid.UUID(third[4:]),))
    assert claims.claim(kb, principal=reviewer(kb)) == []


# --- concurrent reviewers --------------------------------------------------------------------------------------

def _second_connection(kb):
    from conftest import TEST_DSNS
    path = kb.execute("SHOW search_path").fetchone()[0]
    dsn = next(d for d in TEST_DSNS if d.rsplit(":", 1)[-1].split("/")[0] == str(kb.info.port))
    return app_connect(dsn, autocommit=True, options=f"-c search_path={path}")


def test_a_locked_proposal_is_skipped_not_waited_for(kb, pair):
    first = propose(kb, pair)["proposal_id"]
    second = propose(kb, pair, rel="refines")["proposal_id"]
    with _second_connection(kb) as other:
        reviewer_a = reviewer(kb)
        reviewer_b = reviewer(other, model="claude-sonnet-5-5")
        with kb.transaction():                                            # reviewer A holds its row lock open
            got_a = claims.claim(kb, principal=reviewer_a)
            other.execute("SET lock_timeout = '2s'")
            got_b = claims.claim(other, principal=reviewer_b)
    assert [i["proposal_id"] for i in got_a] == [first]
    assert [i["proposal_id"] for i in got_b] == [second]
    assert proposal(kb, first)[2] == reviewer_a.run_id
    assert proposal(kb, second)[2] == reviewer_b.run_id


def test_two_concurrent_reviewers_get_disjoint_claims(kb, pair):
    q, a = pair
    pids = {propose(kb, pair, rel=rel)["proposal_id"] for rel in ("answers", "refines", "example_of", "depends_on")}
    barrier, results, errors = threading.Barrier(2), [], []

    def work(conn):
        try:
            barrier.wait(5)
            results.append([i["proposal_id"] for i in claims.claim(conn, principal=running_reviewer(conn), limit=3)])
        except Exception as exc:                                          # pragma: no cover - reported below
            errors.append(exc)

    with _second_connection(kb) as other:
        threads = [threading.Thread(target=work, args=(c,)) for c in (kb, other)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(10)
    assert errors == []
    one, two = results
    assert not set(one) & set(two) and set(one) | set(two) == pids and len(one) + len(two) == 4


# --- release ---------------------------------------------------------------------------------------------------

def test_release_returns_the_proposal_to_the_queue(kb, pid):
    rev = running_reviewer(kb)
    claims.claim(kb, principal=rev)
    with pytest.raises(link_review.Conflict) as e:
        claims.release(kb, pid, principal=running_reviewer(kb))
    assert e.value.code == "claim_not_held"
    assert claims.release(kb, pid, principal=rev) == {"proposal_id": pid, "released": True}
    assert proposal(kb, pid)[2:4] == (None, False)
    assert len(claims.claim(kb, principal=running_reviewer(kb))) == 1


def test_release_of_a_missing_proposal_is_not_found(kb, pid):
    for bad in (str(uuid.uuid4()), "nope"):
        with pytest.raises(link_review.NotFound) as e:
            claims.release(kb, bad, principal=reviewer(kb))
        assert e.value.code == "proposal_missing"


# --- resolve ---------------------------------------------------------------------------------------------------

def test_resolve_stages_the_verdict_and_never_publishes(kb, pid):
    rev = running_reviewer(kb)
    claims.claim(kb, principal=rev)
    out = claims.resolve(kb, pid, principal=rev, verdict="accept", reason="both texts support it")
    assert out["proposal_id"] == pid and out["verdict"] == "accept" and out["outcome"] == "staged"
    assert out["state"] == "pending" and out["pending_reason"] == "run_incomplete"
    assert out["counter_proposal"] is None and out["warnings"] == []
    uuid.UUID(out["verdict_id"])
    assert staged(kb, pid) == [(rev.run_id, "accept", "both texts support it", None, "staged",
                                None, None, None, None, None)]
    assert proposal(kb, pid) == ("pending", None, rev.run_id, True, None)   # claim kept until sealing
    assert active_links(kb) == []


@pytest.mark.parametrize("verdict", ["reject", "defer"])
def test_reject_and_defer_are_staged(kb, pid, verdict):
    rev = reviewer(kb)
    claims.claim(kb, principal=rev)
    out = claims.resolve(kb, pid, principal=rev, verdict=verdict, reason="not supported")
    assert out["state"] == "pending" and out["outcome"] == "staged"
    assert out["pending_reason"] == ("run_incomplete" if verdict == "reject" else None)
    assert [r[1] for r in staged(kb, pid)] == [verdict]
    assert active_links(kb) == []


def test_counter_is_validated_and_stored_in_the_proposal_end_format(kb, pair, pid):
    q, a = pair
    rev = running_reviewer(kb)
    claims.claim(kb, principal=rev)
    body = counter_body(kb, pair, reason="narrows it <private>PIN 1234</private>")
    out = claims.resolve(kb, pid, principal=rev, verdict="counter", reason="refines, not answers", counter=body)
    assert out["counter_proposal"] is None and [w["path"] for w in out["warnings"]] == ["counter.reason"]
    stored = staged(kb, pid)[0]
    assert stored[1] == "counter" and stored[7] is None
    assert stored[3] == {"rel": "refines", "src": {k: body["src"][k] for k in ("ref", "revision", "quote", "start", "end")},
                         "dst": {k: body["dst"][k] for k in ("ref", "revision", "quote", "start", "end")},
                         "reason": "narrows it"}
    assert kb.execute("SELECT count(*) FROM link_proposal").fetchone()[0] == 1   # no new proposal before sealing


def test_symmetric_counter_ends_are_ordered(kb, pair, pid):
    q, a = pair
    rev = reviewer(kb)
    claims.claim(kb, principal=rev)
    body = {"rel": "see_also", "src": end(kb, a, "два слова"), "dst": end(kb, q, "в книге"), "reason": "related"}
    claims.resolve(kb, pid, principal=rev, verdict="counter", reason="only related", counter=body)
    stored = staged(kb, pid)[0][3]
    assert uuid.UUID(stored["src"]["ref"][4:]) < uuid.UUID(stored["dst"]["ref"][4:])


@pytest.mark.parametrize("change, code", [
    (lambda b, kb, pair: b.update(src=end(kb, note(kb, "x", "Чужая заметка про абзац."), "абзац")), "counter_other_pair"),
    (lambda b, kb, pair: b["src"].update(start=b["src"]["start"] + 1), "quote_mismatch"),
    (lambda b, kb, pair: b.update(rel="same_as"), "rel_not_allowed"),
    (lambda b, kb, pair: b.update(reason="<private>x</private>"), "reason_invalid"),
    (lambda b, kb, pair: b.update(rel="answers", src=end(kb, pair[1], "по ним нашёл нужный абзац"),
                                  dst=end(kb, pair[0], "место, где остановился")), "counter_same"),
])
def test_bad_counter_is_refused_and_stages_nothing(kb, pair, pid, change, code):
    rev = reviewer(kb)
    claims.claim(kb, principal=rev)
    body = counter_body(kb, pair)
    change(body, kb, pair)
    with pytest.raises(link_review.LinkReviewError) as e:
        claims.resolve(kb, pid, principal=rev, verdict="counter", reason="r", counter=body)
    assert e.value.code == code
    assert staged(kb, pid) == []


def test_counter_must_come_only_with_the_counter_verdict(kb, pair, pid):
    rev = reviewer(kb)
    claims.claim(kb, principal=rev)
    for verdict, counter in (("counter", None), ("accept", counter_body(kb, pair)), ("publish", None)):
        with pytest.raises(link_review.Invalid) as e:
            claims.resolve(kb, pid, principal=rev, verdict=verdict, reason="r", counter=counter)
        assert e.value.code in ("counter_invalid", "verdict_invalid")


def test_only_the_assigned_claim_may_resolve(kb, pid):
    with pytest.raises(link_review.Conflict) as e:                        # nobody claimed it
        claims.resolve(kb, pid, principal=reviewer(kb), verdict="accept", reason="fits")
    assert e.value.code == "claim_not_held"
    claims.claim(kb, principal=reviewer(kb))
    with pytest.raises(link_review.Conflict) as e:                        # someone else holds it
        claims.resolve(kb, pid, principal=reviewer(kb), verdict="accept", reason="fits")
    assert e.value.code == "claim_not_held"
    assert staged(kb, pid) == []


def test_stale_revision_at_resolve_is_refused(kb, pair, pid):
    q, a = pair
    rev = reviewer(kb)
    claims.claim(kb, principal=rev)
    edit(kb, q, QUESTION_EDIT)
    with pytest.raises(link_review.Conflict) as e:
        claims.resolve(kb, pid, principal=rev, verdict="accept", reason="fits")
    assert e.value.code == "stale_revision"
    with pytest.raises(link_review.Conflict) as e:        # the edit closed the proposal at once (eager reconcile)
        claims.resolve(kb, pid, principal=rev, verdict="defer", reason="the question changed")
    assert e.value.code == "stale_revision"
    with pytest.raises(link_review.Conflict) as e:        # another run is not told about the closed claim
        claims.resolve(kb, pid, principal=reviewer(kb), verdict="accept", reason="fits")
    assert e.value.code == "claim_not_held"


QUESTION_EDIT = "Как найти вечером место, где остановился в книге? Без закладки."


def test_resolve_is_idempotent_per_run_and_refuses_a_second_verdict(kb, pid):
    rev = running_reviewer(kb)
    claims.claim(kb, principal=rev)
    first = claims.resolve(kb, pid, principal=rev, verdict="reject", reason="no support")
    again = claims.resolve(kb, pid, principal=rev, verdict="reject", reason="no support, retried")
    assert again == {**first, "warnings": []}
    with pytest.raises(link_review.Conflict) as e:
        claims.resolve(kb, pid, principal=rev, verdict="accept", reason="changed my mind")
    assert e.value.code == "run_reused"
    assert len(staged(kb, pid)) == 1


def test_a_run_never_gets_a_proposal_it_already_decided(kb, pid):
    rev = reviewer(kb)
    claims.claim(kb, principal=rev)
    claims.resolve(kb, pid, principal=rev, verdict="defer", reason="ambiguous")
    kb.execute("UPDATE link_proposal SET claimed_by = NULL, claimed_until = NULL WHERE id = %s", (pid,))
    assert claims.claim(kb, principal=rev) == []
    with pytest.raises(link_review.Conflict) as e:                        # a staged verdict waits for sealing
        claims.release(kb, pid, principal=rev)
    assert e.value.code == "claim_not_held"


def test_a_proposal_with_a_staged_verdict_is_not_handed_to_another_reviewer(kb, pid):
    rev = reviewer(kb)
    claims.claim(kb, principal=rev)
    claims.resolve(kb, pid, principal=rev, verdict="accept", reason="fits")
    kb.execute("UPDATE link_proposal SET claimed_until = now() - interval '1 second' WHERE id = %s", (pid,))
    assert claims.claim(kb, principal=reviewer(kb, model="claude-sonnet-5-5")) == []


def test_reason_is_privacy_stripped_with_a_warning(kb, pid):
    rev = reviewer(kb)
    claims.claim(kb, principal=rev)
    out = claims.resolve(kb, pid, principal=rev, verdict="accept", reason="fits <private>PIN 1234</private>")
    assert [w["code"] for w in out["warnings"]] == ["private_removed"]
    assert "1234" not in staged(kb, pid)[0][2]


def test_a_sealed_run_cannot_resolve(kb, pid):
    rev = reviewer(kb)
    claims.claim(kb, principal=rev)
    kb.execute("INSERT INTO link_run (run_id, role, model, model_source) VALUES (%s, 'reviewer', %s, 'observed')",
               (rev.run_id, rev.model))
    with pytest.raises(link_review.Denied) as e:
        claims.resolve(kb, pid, principal=rev, verdict="accept", reason="fits")
    assert e.value.code == "run_closed"
