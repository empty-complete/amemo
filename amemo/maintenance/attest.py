"""Model evidence for a maintenance run and the independence rule for publishing a machine edge.

Sources (plan docs/superpowers/plans/2026-12-04-amemo-linking-agents.md §2.1):

* ``observed`` — amemo started the client process itself with an exact ``--model``, the process completed, and the
  either Claude Code's structured usage or every authenticated Codex API response identifies that same model.
* ``claimed`` — any self-report: ``AMEMO_AS_MODEL``, ``X-Amemo-Agent``, ``--agent``, note text, an interactive
  session. It is stored for display and never publishes.
* ``unknown`` — everything else, including a run whose output names no model, several models or another model.

Publishing a machine edge needs two different finished runs (separate). Whether they were also independent — two
observed runs of different exact models (independent) — is recorded on every review and required only when the
owner turns on independent_review. Client labels (claude-code, codex, opencode) never decide independence. The
reasons returned are the shared ``pending_reason`` values ``same_run``, ``model_unattested`` and ``same_model``;
``Verdict.detail`` names the finer cause.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

SOURCES = ("observed", "claimed", "unknown")
# Owner decision D1. The switch can only narrow: _attested() also requires source == "observed".
PUBLISHABLE_SOURCES = frozenset({"observed"})
# An exact model ID: lowercase, ends in a version component. Aliases (opus, sonnet, latest, default) fail.
EXACT = re.compile(r"[a-z0-9][a-z0-9._-]*-[0-9][a-z0-9._-]*")
_CONTEXT = re.compile(r"\[[0-9a-z]+\]$")              # claude-opus-5-5[1m]: same model, larger context window
_SNAPSHOT = re.compile(r"-(?:20[0-9]{2}(?:[0-9]{4}|-[0-9]{2}-[0-9]{2}))$")           # claude-opus-5-5-20261101: dated snapshot of one model


class Unpinned(ValueError):
    code = "model_unpinned"


@dataclass(frozen=True)
class ModelEvidence:
    client: str                      # label only: claude-code | codex | codex-api | opencode
    requested: str | None            # the exact --model amemo passed
    model: str | None                # the exact ID the client reported, when it matches the request
    source: str                      # observed | claimed | unknown
    evidence_sha256: str             # sha256 of the raw client output (the output itself is never stored)
    run_id: str | None = None        # maintenance_run.id; compared when both sides carry it
    models: tuple[str, ...] = field(default=())   # every model the client reported for the run
    reason: str | None = None        # why the source is not observed (no_model, multiple_models, run_failed, …)

    def __post_init__(self):
        if self.source not in SOURCES:
            raise ValueError(f"model source {self.source!r} is not one of {SOURCES}")


@dataclass(frozen=True)
class Verdict:
    ok: bool
    reason: str | None = None        # model_unattested | same_model
    detail: str | None = None


def pin(model, *, client=None) -> str:
    """Return an exact model ID unchanged, or raise Unpinned for an alias, an empty value or a context variant."""
    if client == "opencode" and isinstance(model, str):
        provider, sep, version = model.partition("/")
        name = version.rsplit("/", 1)[-1]
        if (sep and re.fullmatch(r"[a-z0-9][a-z0-9_-]*", provider)
                and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*(?:/[A-Za-z0-9][A-Za-z0-9._-]*)*", version)
                and re.search(r"[0-9]", name) and not name.lower().endswith("-latest")):
            return model
        raise Unpinned("OpenCode needs provider/exact-model, for example openai/gpt-5.5")
    if not isinstance(model, str) or not EXACT.fullmatch(model):
        raise Unpinned(f"model {model!r}: an exact model ID is required (for example claude-opus-5-5), not an alias")
    return model


def family(model: str) -> str:
    """One model behind its context-window suffix and dated snapshot; used only to refuse, never to accept."""
    return _SNAPSHOT.sub("", _CONTEXT.sub("", model))


def _why_unattested(e: ModelEvidence) -> str | None:
    if e.source != "observed" or e.source not in PUBLISHABLE_SOURCES:
        return "unpublishable_source"
    if not e.model:
        return "model_missing"
    if e.model != e.requested or any(m != e.model for m in e.models):
        return "model_mismatch"
    return None


def independent(a: ModelEvidence, b: ModelEvidence) -> Verdict:
    for side in (a, b):
        why = _why_unattested(side)
        if why:
            return Verdict(False, "model_unattested", why)
    if (a.run_id and b.run_id and a.run_id == b.run_id) or (
            a.evidence_sha256 and a.evidence_sha256 == b.evidence_sha256):
        return Verdict(False, "model_unattested", "same_run")
    if a.model == b.model:
        return Verdict(False, "same_model", "same_model")
    if family(a.model) == family(b.model):
        return Verdict(False, "same_model", "same_model_family")
    return Verdict(True)


def separate(a: ModelEvidence, b: ModelEvidence) -> Verdict:
    """Two different finished runs; the model may be the same or unknown. One keeper reviews its own proposals in a
    separate run unless the owner asked for a second model."""
    if (a.run_id and b.run_id and a.run_id == b.run_id) or (
            a.evidence_sha256 and a.evidence_sha256 == b.evidence_sha256):
        return Verdict(False, "same_run", "same_run")
    return Verdict(True)
