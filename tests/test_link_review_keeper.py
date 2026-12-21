"""One keeper reviews its own proposals in a separate run (plan 2026-12-08-amemo-keeper-agents §2). Every applied
review records whether it was independent; independence is required only when the owner turns it on."""
import pytest

from amemo import link_review, records
import test_link_review as base
from test_link_review import (active_links, finished, proposal_state, review_rows, running, seal, seal_both,
                              staged_accept)

kb, pair, staged_pair = base.kb, base.pair, base.staged_pair      # the fixtures of the base module


def independence(kb, on=True):
    kb.execute("UPDATE maintenance_state SET independent_review = %s WHERE id = 1", (on,))


def independent_flag(kb, pid):
    return kb.execute("SELECT independent FROM link_review WHERE proposal_id = %s AND outcome = 'applied'",
                      (pid,)).fetchone()[0]


def test_migration_0028_starts_with_one_keeper(kb):
    assert kb.execute("SELECT independent_review FROM maintenance_state WHERE id = 1").fetchone() == (False,)
    assert "0028_keeper_review.sql" in [r[0] for r in kb.execute("SELECT name FROM schema_migrations")]


def test_one_keeper_publishes_its_own_proposal_after_a_separate_review_run(kb, staged_pair):
    pid, lnk, rev = staged_pair
    out = seal_both(kb, lnk, rev, lm="claude-opus-5-5", rm="claude-opus-5-5")
    assert out["published"] == 1
    [(link_id, *_)] = active_links(kb)
    assert proposal_state(kb, pid) == ("published", None, link_id, None)
    assert independent_flag(kb, pid) is False
    assert link_review.review_classes(kb) == {link_id: "reviewed"}


@pytest.mark.parametrize("rm, rs", [(None, "unknown"), ("gpt-5.5-codex", "claimed")])
def test_an_unconfirmed_model_publishes_as_reviewed(kb, staged_pair, rm, rs):
    pid, lnk, rev = staged_pair
    seal_both(kb, lnk, rev, rm=rm, rs=rs)
    [(link_id, *_)] = active_links(kb)
    assert independent_flag(kb, pid) is False and link_review.review_classes(kb) == {link_id: "reviewed"}


def test_two_observed_models_are_recorded_as_independent(kb, staged_pair):
    pid, lnk, rev = staged_pair
    seal_both(kb, lnk, rev)                                   # claude-opus-5-5 and gpt-5.5-codex, both observed
    [(link_id, *_)] = active_links(kb)
    assert independent_flag(kb, pid) is True and link_review.review_classes(kb) == {link_id: "accepted"}


def test_the_proposing_run_cannot_be_its_own_review(kb, staged_pair):
    pid, lnk, rev = staged_pair
    seal_both(kb, lnk, rev, rm="claude-opus-5-5", sha="a" * 64)     # one client output sealed twice
    assert active_links(kb) == [] and proposal_state(kb, pid)[:2] == ("pending", "same_run")


def test_without_runner_records_nothing_publishes(kb, staged_pair):
    pid, lnk, rev = staged_pair
    link_review.complete_run(kb, finished(lnk, "claude-opus-5-5"))
    link_review.complete_run(kb, finished(rev, "claude-opus-5-5"))
    assert active_links(kb) == [] and proposal_state(kb, pid)[1] == "run_incomplete"


@pytest.mark.parametrize("rm, rs, reason", [
    ("claude-opus-5-5", "observed", "same_model"),
    ("claude-opus-5-5-20261101", "observed", "same_model"),
    (None, "unknown", "model_unattested")])
def test_with_checking_by_another_model_on_the_same_model_waits(kb, staged_pair, rm, rs, reason):
    independence(kb)
    pid, lnk, rev = staged_pair
    out = seal_both(kb, lnk, rev, rm=rm, rs=rs)
    assert out["published"] == 0 and active_links(kb) == []
    assert proposal_state(kb, pid) == ("pending", reason, None, None)
    assert review_rows(kb, pid)[0][:2] == ("void", reason)


def test_turning_the_option_off_lets_a_waiting_proposal_publish_on_the_next_review(kb, staged_pair):
    independence(kb)
    pid, lnk, rev = staged_pair
    seal_both(kb, lnk, rev, rm="claude-opus-5-5")
    assert proposal_state(kb, pid)[1] == "same_model"
    independence(kb, on=False)
    again = running(kb)
    staged_accept(kb, pid, again)
    seal(kb, again, "claude-opus-5-5")
    assert proposal_state(kb, pid)[0] == "published"
    assert [row[:2] for row in review_rows(kb, pid)] == [("void", "same_model"), ("applied", None)]


def test_decisions_applied_before_0028_stay_accepted(kb, staged_pair):
    pid, lnk, rev = staged_pair
    seal_both(kb, lnk, rev)
    [(link_id, *_)] = active_links(kb)
    kb.execute("UPDATE link_review SET independent = NULL WHERE proposal_id = %s", (pid,))   # the row as 0014 wrote it
    assert link_review.review_classes(kb) == {link_id: "accepted"}


def test_legacy_machine_links_without_a_review_stay_unknown(kb, pair):
    q, a = pair
    legacy = records.commit(kb, [], [{"rel": "answers", "src": a, "dst": q}], agent="model:claude-code").links[0]
    assert link_review.review_classes(kb) == {legacy: "unknown"}


def test_classify_names_a_same_model_review():
    assert link_review.classify("model:amemo-link-review", True, independent=False) == "reviewed"
    assert link_review.classify("model:amemo-link-review", True) == "accepted"
    assert link_review.classify("person:ann", True, independent=False) == "manual"
