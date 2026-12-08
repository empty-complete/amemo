"""Model evidence and the independence rule for publishing a machine edge (linking-agents plan, Task 1)."""
import pytest

from amemo.maintenance import attest
from amemo.maintenance.attest import ModelEvidence


def ev(model, source="observed", client="claude-code", run_id=None, sha=None, requested=None):
    return ModelEvidence(client=client, requested=requested or model, model=model, source=source,
                         evidence_sha256=sha or (model or "x").encode().hex().ljust(64, "0")[:64],
                         run_id=run_id or f"run-{model}")


def test_distinct_observed_models_from_distinct_runs_are_independent():
    v = attest.independent(ev("claude-opus-5-5"), ev("claude-sonnet-5-5"))
    assert v.ok and v.reason is None


def test_same_model_through_another_wrapper_is_not_independent():
    v = attest.independent(ev("claude-opus-5-5"), ev("claude-opus-5-5", client="cowork", run_id="r2", sha="1" * 64))
    assert not v.ok and v.reason == "same_model"


@pytest.mark.parametrize("other", ["claude-opus-5-5-20261101", "claude-opus-5-5[1m]", "claude-opus-5-5-20261101[1m]"])
def test_snapshot_or_context_variant_of_one_model_is_the_same_model(other):
    v = attest.independent(ev("claude-opus-5-5"), ev(other, run_id="r2", sha="1" * 64))
    assert not v.ok and v.reason == "same_model" and v.detail == "same_model_family"


@pytest.mark.parametrize("source", ["claimed", "unknown"])
def test_unattested_side_fails_closed(source):
    v = attest.independent(ev("claude-opus-5-5"), ev("gpt-5.6-luna", source=source, client="codex"))
    assert not v.ok and v.reason == "model_unattested" and v.detail == "unpublishable_source"


def test_missing_model_fails_closed_even_if_source_says_observed():
    bad = ModelEvidence(client="codex", requested="gpt-5.6-luna", model=None, source="observed", evidence_sha256="0" * 64,
                        run_id="r2")
    v = attest.independent(ev("claude-opus-5-5"), bad)
    assert v.reason == "model_unattested" and v.detail == "model_missing"


def test_observed_model_must_equal_requested():
    drifted = ev("claude-sonnet-5-5", requested="claude-opus-5-5")
    v = attest.independent(ev("claude-haiku-5-5"), drifted)
    assert v.reason == "model_unattested" and v.detail == "model_mismatch"


def test_same_run_on_both_sides_is_not_independent():
    a = ev("claude-opus-5-5", run_id="r1")
    b = ev("claude-sonnet-5-5", run_id="r1")
    v = attest.independent(a, b)
    assert not v.ok and v.reason == "model_unattested" and v.detail == "same_run"


def test_reused_client_output_is_not_a_second_run():
    a = ev("claude-opus-5-5", run_id="r1", sha="a" * 64)
    b = ev("claude-sonnet-5-5", run_id="r2", sha="a" * 64)
    assert attest.independent(a, b).detail == "same_run"


def test_run_ids_are_optional_but_compared_when_both_present():
    a = ModelEvidence("claude-code", "claude-opus-5-5", "claude-opus-5-5", "observed", "a" * 64)
    b = ModelEvidence("claude-code", "claude-sonnet-5-5", "claude-sonnet-5-5", "observed", "b" * 64)
    assert attest.independent(a, b).ok


def test_several_contributing_models_are_not_attested():
    mixed = ModelEvidence("claude-code", "claude-opus-5-5", None, "unknown", "0" * 64, run_id="r2",
                          models=("claude-opus-5-5", "claude-sonnet-5-5"), reason="multiple_models")
    assert attest.independent(ev("claude-haiku-5-5"), mixed).reason == "model_unattested"


def test_observed_with_several_models_listed_is_rejected_even_if_forged():
    forged = ModelEvidence("claude-code", "claude-opus-5-5", "claude-opus-5-5", "observed", "0" * 64, run_id="r2",
                           models=("claude-opus-5-5", "claude-sonnet-5-5"))
    v = attest.independent(ev("claude-haiku-5-5"), forged)
    assert v.reason == "model_unattested" and v.detail == "model_mismatch"


@pytest.mark.parametrize("alias", ["opus", "sonnet", "haiku", "latest", "", "default", "claude-opus", "best",
                                   "opusplan", "Claude-Opus-5-5", "claude-opus-5-5 ", None, 5])
def test_aliases_are_unpinned(alias):
    with pytest.raises(attest.Unpinned) as e:
        attest.pin(alias)
    assert e.value.code == "model_unpinned"


@pytest.mark.parametrize("exact", ["claude-opus-5-5", "gpt-5.6-luna", "claude-opus-5-5-20261101"])
def test_exact_id_is_pinned(exact):
    assert attest.pin(exact) == exact


def test_context_suffix_is_not_a_pinned_request():
    with pytest.raises(attest.Unpinned):
        attest.pin("claude-opus-5-5[1m]")


@pytest.mark.parametrize("model,family", [
    ("claude-opus-5-5", "claude-opus-5-5"),
    ("claude-opus-5-5-20261101", "claude-opus-5-5"),
    ("claude-opus-5-5[1m]", "claude-opus-5-5"),
    ("gpt-5.6-luna", "gpt-5.6-luna"),
])
def test_family(model, family):
    assert attest.family(model) == family


def test_unknown_source_value_is_rejected():
    with pytest.raises(ValueError):
        ModelEvidence("claude-code", "a-1", "a-1", "trusted", "0" * 64)


def test_publishable_sources_switch(monkeypatch):
    monkeypatch.setattr(attest, "PUBLISHABLE_SOURCES", frozenset())   # owner decision D1 = "nothing yet"
    assert attest.independent(ev("a-1"), ev("b-1")).reason == "model_unattested"


def test_claimed_never_publishes_even_if_owner_widens_to_it_by_mistake(monkeypatch):
    monkeypatch.setattr(attest, "PUBLISHABLE_SOURCES", frozenset({"observed", "claimed"}))
    assert attest.independent(ev("a-1"), ev("b-1", source="claimed")).reason == "model_unattested"


def test_separate_runs_need_not_differ_in_model():
    assert attest.separate(ev("claude-opus-5-5", run_id="r1"), ev("claude-opus-5-5", run_id="r2", sha="1" * 64)).ok
    same = attest.separate(ev("claude-opus-5-5", run_id="r1"), ev("claude-opus-5-5", run_id="r1"))
    assert not same.ok and same.reason == "same_run"
    digest = attest.separate(ev("a-1", run_id="r1", sha="a" * 64), ev("b-1", run_id="r2", sha="a" * 64))
    assert digest.reason == "same_run"
