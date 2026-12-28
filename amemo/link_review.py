"""Link review lifecycle: typed proposals, staged verdicts, one published link (migration 0014).

Spec 2026-12-04-amemo-agent-linking-policy, «Контракт обхода и проверки». Flow:

1. A linker run calls propose(): a typed relation between two atoms, pinned to two exact revisions, with the
   smallest sufficient quote from each (offsets index revision_text() of that revision) and a one-line reason.
   Identical proposals (same code, ends and revisions; ends ordered for symmetric codes) are one decision.
2. A reviewer run calls claim() and resolve(). resolve() validates and *stages* the verdict; it never publishes:
   a headless client reports its exact model only when the run completes.
3. The trusted runner calls complete_run() with the evidence of each finished run. That seals the run (no more
   writes under its id) and, once both the proposer and the reviewer runs are sealed, applies every staged verdict
   atomically: publication needs gate(): two different finished runs (two different observed models only when the
   owner turned on independent_review), current revisions, active atoms, allowed typed ends, readable atoms and no
   owner veto. Otherwise the proposal waits with a reason.

Principals are structural (RunPrincipal); the integration builds them only from a server-issued run credential.
Client labels, agent strings and model headers are never read here. Owner operations take a person:* agent that
the caller has authenticated as the human owner.
"""
from __future__ import annotations

import contextlib
import difflib
import logging
import re
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from functools import wraps
from typing import Callable, Iterable, Protocol

import psycopg
from psycopg.rows import dict_row

from . import lang, private, records, textform, verbatim, visibility
from .authorship import KEEPER_THERE
from .maintenance import access, attest, runs
from .ids import uuid7

log = logging.getLogger("amemo.maintenance")

SEMANTIC_RELS = ("answers", "refines", "example_of", "depends_on", "contradicts", "see_also")
SYMMETRIC = ("contradicts", "see_also")                # the same from either end (vocabulary rel, symmetric)
ROLES = ("linker", "reviewer")
SOURCES = ("observed", "claimed", "unknown")
VERDICTS = ("accept", "reject", "defer", "counter")
INACTIVE = ("rejected", "deprecated", "superseded")
REPLACED = "superseded"                                # its place is taken: the links pinned to it end for good
TEXT_FIELDS = ("label", "summary_plain", "body", "description")
CLAIM_LEASE = timedelta(hours=2)                       # covers the run until the runner seals it
PUBLISHER = "model:amemo-link-review"                  # agent of the changeset that publishes or hides a link


def in_use_sql(edge: str) -> str:
    """Neither end of a link or a proposal (alias edge) is put away or refuted. Two plain EXISTS: over the whole base
    PostgreSQL reads the records out of use once, for a few links it looks each end up."""
    return "(" + " AND ".join(
        f"NOT EXISTS (SELECT 1 FROM atom {end}_rec WHERE {end}_rec.id = {edge}.{end}_atom "
        f"AND {end}_rec.status IN ('rejected', 'deprecated'))" for end in ("src", "dst")) + ")"


def shown_sql(link: str = "l") -> str:
    """A reviewed machine link rests while an end of it is out of use: the row stays live (a retired row never comes
    back, the same proposal is never made twice), every reader of links leaves it out, and it is there again with the
    record. Links of people stay as they are."""
    return f"({link}.agent <> '{PUBLISHER}' OR {in_use_sql(link)})"


class LinkReviewError(Exception):
    status = 400

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


class Invalid(LinkReviewError):
    status = 400


class Denied(LinkReviewError):
    status = 403


class NotFound(LinkReviewError):
    status = 404


class Conflict(LinkReviewError):
    status = 409


class RunPrincipal(Protocol):
    run_id: uuid.UUID
    role: str
    model: str | None
    model_source: str


@dataclass(frozen=True)
class _Run:
    run_id: uuid.UUID
    role: str
    model: str | None
    model_source: str


@dataclass(frozen=True)
class _End:
    atom: uuid.UUID
    revision: int
    quote: str
    start: int
    end: int


def _now() -> datetime:
    return datetime.now(timezone.utc)


# --- principals ----------------------------------------------------------------------------------------------

def _principal(value, role: str | None = None) -> _Run:
    """A structurally valid run principal, or Denied. Strings and mappings (labels, headers, JSON) are refused."""
    if isinstance(value, (str, bytes, dict)) or not all(hasattr(value, a) for a in ("run_id", "role", "model",
                                                                                   "model_source")):
        raise Denied("principal_invalid", "a run principal from a server-issued run credential is required")
    run_id = value.run_id
    if not isinstance(run_id, uuid.UUID):
        try:
            run_id = uuid.UUID(str(run_id))
        except ValueError:
            raise Denied("principal_invalid", "the run principal has no run id") from None
    model = value.model
    if value.role not in ROLES or value.model_source not in SOURCES or not (model is None or isinstance(model, str)):
        raise Denied("principal_invalid", "the run principal has an unknown role or model source")
    run = _Run(run_id, value.role, model or None, value.model_source)
    if role is not None and run.role != role:
        raise Denied("role_forbidden", f"this operation needs a {role} run, not a {run.role} run")
    return run


def bound(role, validate=_principal):
    """Apply the original delegation even for a direct store call with a trusted principal."""
    def decorate(fn):
        @wraps(fn)
        def checked(conn, *args, principal, **kwargs):
            run = validate(principal, role)
            with runs.run_operation(conn, run.run_id):
                return fn(conn, *args, principal=run, **kwargs)
        return checked
    return decorate


def _open_run(conn, run: _Run) -> None:
    if not conn.execute("SELECT 1 FROM maintenance_run r WHERE id=%s AND role=%s AND state='running' "
                        "AND NOT EXISTS (SELECT 1 FROM link_run l WHERE l.run_id=r.id)",
                        (run.run_id, run.role)).fetchone():
        raise Denied("run_closed", "this run has completed; it can no longer write")


def can_read(conn, principal, atom_id) -> bool:
    """Access to an endpoint in this operation."""
    return conn.execute(f"SELECT 1 FROM atom a WHERE a.id = %s AND {visibility.sql('a')}", (atom_id,)).fetchone() is not None


# --- text and ends -------------------------------------------------------------------------------------------

def revision_text(payload: dict) -> str:
    """The full text of an atom revision that quotes index: every language slot of label, summary_plain, body and
    description in that order, a repeated piece read once, joined by blank lines, with <private> parts removed."""
    pieces: list[str] = []
    for name in TEXT_FIELDS:
        for _slot, text in lang.texts(payload.get(name)):
            if text not in pieces:
                pieces.append(text)
    return private.strip("\n\n".join(pieces))


def _atom_id(ref) -> uuid.UUID:
    if not isinstance(ref, str) or not ref.startswith("atm:"):
        raise Invalid("end_not_atom", f"{ref!r}: both ends must be atoms (atm:<uuid>)")
    try:
        return uuid.UUID(ref[4:])
    except ValueError:
        raise Invalid("end_not_atom", f"{ref!r}: not an atom id") from None


def visible_proposal(alias="p") -> str:
    ends = f"ARRAY[{alias}.src_atom, {alias}.dst_atom]"
    pins = " AND ".join(access.revision_sql(f"(SELECT ar.id FROM atom_revision ar WHERE "
                                           f"ar.atom_id={alias}.{side}_atom AND ar.n={alias}.{side}_revision)")
                        for side in ("src", "dst"))
    return (f"({visibility.edge_sql(alias + '.src_atom', alias + '.dst_atom')} AND "
            f"{pins} AND {runs.delegated_sql(alias + '.proposer_run_id', ends)} AND "
            f"{access.references_sql(alias + '.reason')} AND {access.references_sql(alias + '.src_quote')} AND "
            f"{access.references_sql(alias + '.dst_quote')})")


def _current(conn, atom: uuid.UUID) -> tuple[int, str, dict] | None:
    return conn.execute("SELECT c.n, a.status, c.payload FROM atom a JOIN atom_current c ON c.atom_id = a.id "
                        f"WHERE a.id = %s AND {visibility.sql('a')} AND {access.references_sql('c.payload')}", (atom,)).fetchone()


def _find_quote(text: str, quote: str, label: str, rev: int) -> tuple[int, int]:
    """Единственное место цитаты в тексте ревизии; нет — quote_not_found, несколько — quote_ambiguous."""
    hits = [i for i in range(len(text)) if text.startswith(quote, i)] if quote.strip() else []
    if not hits:
        raise Invalid("quote_not_found", f"{label}: the quote is not in revision {rev}; copy it exactly from the text")
    if len(hits) > 1:
        raise Invalid("quote_ambiguous", f"{label}: the quote occurs {len(hits)} times in revision {rev}; give a "
                                         "longer quote, or start and end")
    return hits[0], hits[0] + len(quote)


def _end(conn, value, label: str) -> _End:
    """Parse and verify one end against the exact revision it names."""
    if not isinstance(value, dict):
        raise Invalid("end_invalid", f"{label}: an object with ref, revision, quote, start and end is required")
    atom = _atom_id(value.get("ref"))
    rev, quote, start, stop = (value.get(k) for k in ("revision", "quote", "start", "end"))
    by_text = start is None and stop is None          # цитата текстом: место в ревизии служба находит сама
    if not by_text and not all(isinstance(v, int) and not isinstance(v, bool) for v in (start, stop)):
        raise Invalid("end_invalid", f"{label}: start and end are integers, or leave both out and give the quote")
    if not isinstance(rev, int) or isinstance(rev, bool) or not isinstance(quote, str):
        raise Invalid("end_invalid", f"{label}: revision is an integer and quote is text")
    row = conn.execute("SELECT payload, id FROM atom_revision WHERE atom_id = %s AND n = %s "
                       f"AND review_state <> 'declined' AND {visibility.record_sql('atom_revision.atom_id')} "
                       f"AND {access.references_sql('payload')} "
                       f"AND {visibility.revision_sql('atom_revision')}", (atom, rev)).fetchone()
    if row is None:
        raise NotFound("revision_missing", f"{label}: atm:{atom} has no revision {rev}")
    if by_text:
        start, stop = _find_quote(revision_text(row[0]), quote, label, rev)
    if not quote.strip() or not verbatim.quote_at(conn, "atom", row[1], row[0], revision_text, start, stop, quote):
        raise Invalid("quote_mismatch", f"{label}: the quote is not at [{start}:{stop}] of revision {rev}")
    return _End(atom, rev, quote, start, stop)


def _concept(conn, rel: str) -> dict:
    if rel not in SEMANTIC_RELS:
        raise Invalid("rel_not_allowed", f"{rel!r}: a proposal takes one of {', '.join(SEMANTIC_RELS)}")
    row = conn.execute("SELECT data FROM concept WHERE scheme = 'rel' AND code = %s", (rel,)).fetchone()
    if row is None or "atom>atom" not in row[0].get("pairs", []):
        raise Invalid("rel_not_allowed", f"{rel}: atom → atom is not allowed by the loaded vocabulary")
    return row[0]


def _order(concept: dict, src: _End, dst: _End) -> tuple[_End, _End]:
    if concept.get("symmetric") and dst.atom < src.atom:
        return dst, src
    return src, dst


def link_start(src: uuid.UUID, dst: uuid.UUID, starts, symmetric: bool) -> tuple[uuid.UUID, uuid.UUID] | None:
    """(start, end) of the link to write, or None when it cannot be written. A link belongs to the crystal it starts
    in, so it starts in the end Catalyst may write it at (starts, access.starts): the own record of the two, or a cloud
    one when both are in that crystal. A symmetric relation is turned round for that; a directed one would say
    something else."""
    if src in starts:
        return src, dst
    return (dst, src) if symmetric and dst in starts else None


def startable_sql(alias: str = "p") -> str:
    """link_start in SQL: a proposal whose link can be written."""
    codes = ", ".join(f"'{rel}'" for rel in SYMMETRIC)
    return (f"EXISTS (SELECT 1 FROM atom s_end, atom d_end WHERE s_end.id = {alias}.src_atom "
            f"AND d_end.id = {alias}.dst_atom AND ({access.start_sql('s_end', 'd_end')} "
            f"OR ({alias}.rel IN ({codes}) AND {access.start_sql('d_end', 's_end')})))")


def _strip_text(value, label: str, warnings: list) -> str:
    if not isinstance(value, str):
        raise Invalid("reason_invalid", f"{label} must be text")
    kept = private.strip(value).strip()
    if kept != value.strip():
        warnings.append({"code": "private_removed", "path": label})
    if not kept:
        raise Invalid("reason_invalid", f"{label} is empty")
    return kept


def _active_link(conn, rel: str, a: uuid.UUID, b: uuid.UUID, symmetric: bool):
    ends = [(a, b), (b, a)] if symmetric else [(a, b)]
    for x, y in ends:
        row = conn.execute("SELECT id, agent FROM link WHERE rel = %s AND src_atom = %s AND dst_atom = %s "
                           "AND retired_at IS NULL", (rel, x, y)).fetchone()
        if row is not None:
            return row
    return None


def _vetoed(conn, rel: str, a: uuid.UUID, b: uuid.UUID, symmetric: bool) -> bool:
    """An active owner veto on this relation, or — for see_also — on any relation between the two atoms (a refused
    type cannot come back as an association with the same basis)."""
    if rel == "see_also":
        sql = ("SELECT 1 FROM link_veto WHERE lifted_at IS NULL AND ((a_atom = %(a)s AND b_atom = %(b)s) "
               "OR (a_atom = %(b)s AND b_atom = %(a)s))")
    elif symmetric:
        sql = ("SELECT 1 FROM link_veto WHERE lifted_at IS NULL AND rel = %(rel)s AND a_atom = least(%(a)s, %(b)s) "
               "AND b_atom = greatest(%(a)s, %(b)s)")
    else:
        sql = "SELECT 1 FROM link_veto WHERE lifted_at IS NULL AND rel = %(rel)s AND a_atom = %(a)s AND b_atom = %(b)s"
    return conn.execute(sql, {"rel": rel, "a": a, "b": b}).fetchone() is not None


def _manual(agent: str) -> bool:
    return agent.startswith("person:")


def _others(conn, link_id, agent: str) -> bool:
    """A link this program did not make and that says the same already: a person's, or any link of a cloud crystal made
    by another member or their agent. It stays, and no second one is made."""
    return _manual(agent) or agent != PUBLISHER and _cloud(conn, link_id) is not None


def _cloud(conn, link_id):
    """The connection of the cloud crystal a link lies in; None — it lies in an own one."""
    from . import sync
    return sync.by_crystal(conn, conn.execute("SELECT a.crystal FROM link l JOIN atom a ON a.id = l.src_atom "
                                              "WHERE l.id = %s", (link_id,)).fetchone()[0])


# --- propose -------------------------------------------------------------------------------------------------

def _insert_proposal(conn, *, rel, concept, src: _End, dst: _End, reason, rules_version, origin, parent, run: _Run):
    """Insert or find the one proposal for (rel, ordered ends, revisions); returns (id, created)."""
    src, dst = _order(concept, src, dst)
    pid = uuid7()
    row = conn.execute(
        "INSERT INTO link_proposal (id, rel, src_atom, src_revision, src_quote, src_start, src_end, dst_atom, "
        "dst_revision, dst_quote, dst_start, dst_end, reason, rules_version, origin, parent_id, proposer_run_id, "
        "proposer_model, proposer_model_source) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, "
        "%s, %s, %s, %s) ON CONFLICT (rel, src_atom, src_revision, dst_atom, dst_revision) DO NOTHING RETURNING id",
        (pid, rel, src.atom, src.revision, src.quote, src.start, src.end, dst.atom, dst.revision, dst.quote,
         dst.start, dst.end, reason, rules_version, origin, parent, run.run_id, run.model, run.model_source)).fetchone()
    if row is not None:
        return row[0], True
    existing = conn.execute("SELECT id FROM link_proposal p WHERE rel = %s AND src_atom = %s AND src_revision = %s "
                            f"AND dst_atom = %s AND dst_revision = %s AND {visible_proposal()}",
                            (rel, src.atom, src.revision, dst.atom, dst.revision)).fetchone()
    if existing is None:
        raise Conflict("proposal_unavailable", "proposal unavailable")
    return existing[0], False


def _check_pair(conn, run: _Run, rel: str, concept: dict, src: _End, dst: _End) -> None:
    if src.atom == dst.atom:
        raise Invalid("same_atom", "a record cannot point to itself")
    from .versions import view as versions_view
    if conn.execute(f"SELECT {versions_view.paired_sql('%(a)s::uuid', '%(b)s::uuid')}",
                    {"a": src.atom, "b": dst.atom}).fetchone()[0]:
        raise Invalid("same_atom", "these are two versions of one record: a record cannot point to itself")
    for e, label in ((src, "src"), (dst, "dst")):
        cur = _current(conn, e.atom)
        if cur is None or not can_read(conn, run, e.atom):
            raise NotFound("revision_missing", f"{label}: no such atom")
        if cur[0] != e.revision:
            raise Conflict("stale_revision", f"{label}: revision {e.revision} is not current ({cur[0]})")
        if cur[1] in INACTIVE:
            raise Conflict("atom_inactive", f"{label}: the atom is {cur[1]}")
    if _vetoed(conn, rel, src.atom, dst.atom, bool(concept.get("symmetric"))):
        raise Conflict("vetoed", "the owner withdrew this relation between these atoms")
    if link_start(src.atom, dst.atom, access.starts(conn, src.atom, dst.atom),
                  bool(concept.get("symmetric"))) is None:
        raise Conflict("cloud_record", "a link starts in a crystal Catalyst may write; from a cloud crystal it goes "
                                       "only to a record of the same one")


@bound("linker")
def propose(conn, *, principal, rel: str, src: dict, dst: dict, reason: str, rules_version: str,
            dry_run: bool = False) -> dict:
    """A linker's typed proposal pinned to two exact current revisions. Idempotent: the same decision again returns
    the stored proposal with state duplicate. An identical active link of a person, or of another member in a cloud
    crystal, makes it unneeded (state exists).

    Конец — {ref, revision, quote} и необязательные start, end: без смещений служба сама находит единственное место
    цитаты (_find_quote). Причина-заглушка (note_rules.placeholder: probe, test, меньше трёх слов) — отказ
    reason_placeholder. dry_run — те же проверки без записи: state would_create, duplicate или exists и найденные
    смещения обоих концов."""
    from .agents import note_rules

    run = principal
    concept = _concept(conn, rel)
    warnings: list[dict] = []
    reason = _strip_text(reason, "reason", warnings)
    if not access.permits_value(conn, [reason, rules_version]):
        raise NotFound("reference_missing", "a proposal input is unavailable")
    if note_rules.placeholder(reason):
        raise Invalid("reason_placeholder", note_rules.PLACEHOLDER)
    if dry_run:
        return _dry_run(conn, run, rel, concept, src, dst, warnings)
    if not isinstance(rules_version, str) or not rules_version.strip():
        raise Invalid("rules_version_missing", "rules_version is required")
    with conn.transaction():
        _open_run(conn, run)
        a, b = _end(conn, src, "src"), _end(conn, dst, "dst")
        _check_pair(conn, run, rel, concept, a, b)
        existing = _active_link(conn, rel, a.atom, b.atom, bool(concept.get("symmetric")))
        if existing is not None and _others(conn, *existing):
            return {"proposal_id": None, "state": "exists", "link_id": str(existing[0]), "warnings": warnings}
        pid, created = _insert_proposal(conn, rel=rel, concept=concept, src=a, dst=b, reason=reason,
                                        rules_version=rules_version.strip(), origin="linker", parent=None, run=run)
    return {"proposal_id": str(pid), "state": "pending" if created else "duplicate", "link_id": None,
            "warnings": warnings}


def _dry_run(conn, run: _Run, rel: str, concept: dict, src: dict, dst: dict, warnings: list) -> dict:
    """Проверить предложение целиком и ответить, что было бы создано; ничего не пишет."""
    _open_run(conn, run)
    a, b = _end(conn, src, "src"), _end(conn, dst, "dst")
    _check_pair(conn, run, rel, concept, a, b)
    existing = _active_link(conn, rel, a.atom, b.atom, bool(concept.get("symmetric")))
    side = lambda e: {"ref": f"atm:{e.atom}", "revision": e.revision, "quote": e.quote,  # noqa: E731
                      "start": e.start, "end": e.end}
    if existing is not None and _others(conn, *existing):
        state = "exists"
    else:
        x, y = _order(concept, a, b)
        found = conn.execute("SELECT id FROM link_proposal p WHERE rel = %s AND src_atom = %s AND src_revision = %s "
                             f"AND dst_atom = %s AND dst_revision = %s AND {visible_proposal()}",
                             (rel, x.atom, x.revision, y.atom, y.revision)).fetchone()
        state = "duplicate" if found else "would_create"
    return {"proposal_id": None, "state": state, "link_id": None, "dry_run": True, "src": side(a), "dst": side(b),
            "warnings": warnings}


def withdraw_placeholders(conn) -> int:
    """Снять ждущие предложения с причиной-заглушкой (спецификация 2026-12-15, раздел 4): состояние withdrawn,
    pending_reason placeholder_reason, поставленные вердикты — void. Зовёт бегун в начале обхода. Число снятых."""
    from .agents import note_rules

    rows = conn.execute(f"SELECT id, reason FROM link_proposal p WHERE state = 'pending' AND {visible_proposal()}").fetchall()
    ids = [r[0] for r in rows if note_rules.placeholder(r[1])]
    if ids:
        with conn.transaction():
            ids = [row[0] for row in conn.execute("UPDATE link_proposal p SET state = 'withdrawn', pending_reason = 'placeholder_reason', "
                         "claimed_by=NULL, claimed_until=NULL, decided_at=now() WHERE id=ANY(%s) AND state='pending' "
                          f"AND {visible_proposal()} RETURNING id", (ids,))]
            _void_staged(conn, ids, "placeholder_reason")
    return len(ids)


def withdraw_unwritable(conn) -> int:
    """Close the waiting proposals whose link Catalyst may not write (startable_sql): state withdrawn, reason
    cloud_record. No run is started for them. The runner calls it after the replay of unfinished runs, so that a
    verdict that is already there is used. Returns how many were closed."""
    with conn.transaction():
        ids = [row[0] for row in conn.execute(
            "UPDATE link_proposal p SET state = 'withdrawn', pending_reason = 'cloud_record', claimed_by = NULL, "
            f"claimed_until = NULL, decided_at = now() WHERE state = 'pending' AND NOT {startable_sql()} "
            f"AND {visible_proposal()} RETURNING p.id").fetchall()]
        _void_staged(conn, ids, "cloud_record")
    return len(ids)


# --- review class of active links (graph projection) ---------------------------------------------------------

def classify(agent: str, accepted: bool, independent: bool = True) -> str:
    """manual — a person's link; accepted — a machine link published by a review in a separate run on a different
    observed model (or before migration 0028); reviewed — published by a review in a separate run on the same or an
    unconfirmed model; unknown — any other machine link (legacy, no review record)."""
    if _manual(agent):
        return "manual"
    if not accepted:
        return "unknown"
    return "accepted" if independent else "reviewed"


def review_classes(conn, link_ids: Iterable | None = None) -> dict[uuid.UUID, str]:
    """{link id: manual | accepted | reviewed | unknown} for active links (all of them, or those among link_ids).
    Retired links — withdrawn, hidden as stale, replaced — and those that rest (shown_sql) are absent, so pending,
    rejected and stale decisions never count. A review applied before 0028 has independent NULL and stays accepted."""
    sql = ("SELECT l.id, l.agent, "
           "EXISTS (SELECT 1 FROM link_proposal p WHERE p.link_id = l.id AND p.state = 'published' "
           "AND p.link_created), "
           "NOT EXISTS (SELECT 1 FROM link_review r WHERE r.link_id = l.id AND r.outcome = 'applied' "
           "AND r.independent = false) "
           f"FROM link l WHERE l.retired_at IS NULL AND {shown_sql()} "
           f"AND {visibility.edge_sql('l.src_atom', 'l.dst_atom')}")
    params: tuple = ()
    if link_ids is not None:
        sql += " AND l.id = ANY(%s::uuid[])"
        params = ([str(i) for i in link_ids],)
    return {row[0]: classify(row[1], row[2], row[3]) for row in conn.execute(sql, params)}


# --- sealing runs and applying staged verdicts ---------------------------------------------------------------

def runner_evidence(conn, run_id) -> attest.ModelEvidence | None:
    """Evidence of a finished run from the runner's own record (maintenance_run, migration 0015): None when there is
    no such record, the run did not finish as done, or the table is absent. This is the default at publication."""
    if conn.execute("SELECT to_regclass('maintenance_run')").fetchone()[0] is None:
        return None
    row = runs.get(conn, run_id)
    if row is None or row["state"] != "done":
        return None
    return attest.ModelEvidence(client=row["client"], requested=row["requested_model"], model=row["observed_model"],
                                source=row["model_source"], evidence_sha256=row["evidence_sha256"] or "",
                                run_id=str(row["id"]))


def sealed_evidence(conn, run_id) -> attest.ModelEvidence | None:
    """Evidence as the sealing caller passed it to complete_run (link_run). Only for a caller that is itself the
    trusted runner without maintenance_run, such as the standalone store tests; never the service default."""
    row = _sealed(conn, run_id)
    if row is None:
        return None
    return attest.ModelEvidence(client=row["client"] or "", requested=row["requested_model"], model=row["model"],
                                source=row["model_source"], evidence_sha256=row["evidence_sha256"] or "",
                                run_id=str(row["run_id"]))


def require_independent(conn) -> bool:
    """The owner's «Проверять другой моделью» (maintenance_state.independent_review, migration 0028)."""
    row = conn.execute("SELECT independent_review FROM maintenance_state WHERE id = 1").fetchone()
    return bool(row and row[0])


def gate(conn, proposer, reviewer) -> tuple[str | None, bool]:
    """(pending reason or None, independent) for the trusted records of two finished runs.

    Always: both runs finished (a runner record exists) and they are two different runs. independent — two different
    observed exact models (attest.independent); it is recorded on the review and required only when the owner turned
    on independent_review. Used by link publication and by enrichment.apply_ready."""
    strict = require_independent(conn)
    if proposer is None or reviewer is None:
        return ("model_unattested" if strict else "run_incomplete"), False
    verdict = attest.independent(proposer, reviewer)
    if strict:
        return (None if verdict.ok else verdict.reason), verdict.ok
    apart = attest.separate(proposer, reviewer)
    return (None if apart.ok else apart.reason), verdict.ok


def _seal(conn, run: _Run, evidence) -> None:
    extra = tuple(getattr(evidence, name, None) for name in ("client", "requested", "evidence_sha256"))
    row = conn.execute("INSERT INTO link_run (run_id, role, model, model_source, client, requested_model, "
                       "evidence_sha256) VALUES (%s, %s, %s, %s, %s, %s, %s) ON CONFLICT (run_id) DO NOTHING "
                       "RETURNING 1", (run.run_id, run.role, run.model, run.model_source, *extra)).fetchone()
    if row is None:
        sealed = conn.execute("SELECT role, model, model_source FROM link_run WHERE run_id = %s",
                              (run.run_id,)).fetchone()
        if tuple(sealed) != (run.role, run.model, run.model_source):
            raise Conflict("evidence_conflict", "this run was already sealed with other evidence")


def _ready(conn, run):
    """Staged verdicts whose reviewer run and proposer run are both sealed."""
    return conn.execute(
        "SELECT r.id, p.proposer_run_id, r.reviewer_run_id, ARRAY[p.src_atom, p.dst_atom] "
        "FROM link_review r JOIN link_proposal p ON p.id = r.proposal_id "
        "JOIN link_run rr ON rr.run_id = r.reviewer_run_id JOIN link_run pr ON pr.run_id = p.proposer_run_id "
        f"WHERE r.outcome = 'staged' AND %s IN (p.proposer_run_id, r.reviewer_run_id) "
        f"AND {visible_proposal()} ORDER BY r.id", (run,)).fetchall()


def complete_run(conn, evidence, *, read_run: Callable = runner_evidence) -> dict:
    """Seal a finished run with its trusted model evidence and apply every staged verdict that is now ready.

    evidence — run_id, role, model and model_source of the finished run, built by the runner from its own run
    record (never from the agent). After sealing, the run can no longer write. Each verdict is applied in its own
    transaction under row locks, so a concurrent or repeated call applies it once. Independence is decided by
    attest.independent on read_run(conn, run_id) for both runs, re-read inside that transaction."""
    run = _principal(evidence)
    records._require_autocommit(conn)
    with runs.run_operation(conn, run.run_id):
        _seal(conn, run, evidence)
    counts = {"published": 0, "rejected": 0, "deferred": 0, "countered": 0, "void": {}, "waiting": {}}
    for row in _ready(conn, run.run_id):
        result = runs.apply_review(conn, row, _apply, read_run, _put_aside)
        if result is None:
            continue
        kind, _, reason = result.partition(":")
        if reason:
            counts[kind][reason] = counts[kind].get(reason, 0) + 1
        else:
            counts[result] += 1
    return counts


def _sealed(conn, run_id) -> dict:
    with conn.cursor(row_factory=dict_row) as cur:
        return cur.execute("SELECT * FROM link_run WHERE run_id = %s", (run_id,)).fetchone()


def _put_aside(conn, review_id, reason: str) -> None:
    """Close a staged verdict that cannot be written, and its proposal: no pass takes it again (runs.apply_review)."""
    pid = conn.execute("UPDATE link_review SET outcome = 'void', void_reason = %s, finalized_at = now() WHERE id = %s "
                       "RETURNING proposal_id", (reason, review_id)).fetchone()[0]
    conn.execute("UPDATE link_proposal SET state = 'withdrawn', pending_reason = %s, claimed_by = NULL, "
                 "claimed_until = NULL, decided_at = now() WHERE id = %s AND state = 'pending'", (reason, pid))


def _apply(conn, review_id, read_run: Callable) -> str | None:
    """Apply or void one staged verdict; returns the counter key, void:<reason>, waiting:<reason> when the verdict stays
    for the next pass, or None if already done."""
    with conn.cursor(row_factory=dict_row) as cur:
        ends = cur.execute("SELECT p.id, p.src_atom, p.dst_atom FROM link_proposal p "
                           "JOIN link_review r ON r.proposal_id=p.id "
                           f"WHERE r.id=%s AND {visible_proposal()}", (review_id,)).fetchone()
        if ends is None:
            return None
        _lock_atoms(conn, ends["src_atom"], ends["dst_atom"])     # atoms before rows, as withdraw() does
        p = cur.execute(f"SELECT * FROM link_proposal p WHERE id = %s AND {visible_proposal()} FOR UPDATE",
                        (ends["id"],)).fetchone()
        if p is None:
            return None
        review = cur.execute(f"SELECT * FROM link_review r WHERE id=%s AND {access.references_sql('r.reason')} "
                             f"AND {access.references_sql('r.counter')} FOR UPDATE", (review_id,)).fetchone()
    if review is None or review["outcome"] != "staged":
        return None                                       # a concurrent call applied it
    reviewer = _sealed(conn, review["reviewer_run_id"])
    trusted_p, trusted_r = read_run(conn, p["proposer_run_id"]), read_run(conn, review["reviewer_run_id"])
    for table, prefix, row_id, ev in (("link_review", "reviewer", review_id, trusted_r),
                                      ("link_proposal", "proposer", p["id"], trusted_p)):
        conn.execute(f"UPDATE {table} SET {prefix}_model = %s, {prefix}_model_source = %s WHERE id = %s",
                     (ev.model if ev else None, ev.source if ev else "unknown", row_id))

    def void(reason: str, *, state: str = "pending", pending: str | None = None) -> str:
        conn.execute("UPDATE link_review SET outcome = 'void', void_reason = %s, finalized_at = now() WHERE id = %s",
                     (reason, review_id))
        if p["state"] == "pending":
            conn.execute("UPDATE link_proposal SET state = %s, pending_reason = %s, claimed_by = NULL, "
                         "claimed_until = NULL, decided_at = CASE WHEN %s <> 'pending' THEN now() END WHERE id = %s",
                         (state, pending, state, p["id"]))
        return "void:" + reason

    def never(why: str) -> str:
        """Closed for good and not work done: the verdict has the reason the counters leave out (access.PUT_ASIDE)."""
        if why != "cloud_record":
            log.warning("the verdict %s on the proposal %s cannot be applied: %s", review_id, p["id"], why)
            why = "not_written"
        return void(why, state="withdrawn", pending=why)

    if p["state"] != "pending":
        return void("proposal_closed")
    if p["claimed_by"] != review["reviewer_run_id"] or p["claimed_until"] < reviewer["completed_at"]:
        return void("lease_expired")
    if review["verdict"] == "defer":
        return _finish(conn, review_id, p["id"], state="pending", pending="deferred", key="deferred")
    waiting, independent = gate(conn, trusted_p, trusted_r)
    if waiting:
        return void(waiting, pending=waiting)
    conn.execute("UPDATE link_review SET independent = %s WHERE id = %s", (independent, review_id))
    principal = _Run(reviewer["run_id"], "reviewer", trusted_r.model, trusted_r.source)
    problem = _recheck(conn, principal, p)
    if problem == "stale_revision":
        return void(problem, state="stale", pending=problem)
    if problem == "vetoed":
        return void(problem, state="withdrawn", pending="owner_withdrawn")
    if problem == "rel_not_allowed":                      # the vocabulary lost the relation: nothing to wait for
        return never(problem)
    if problem:
        return void(problem, pending=problem)
    if review["verdict"] == "reject":
        return _finish(conn, review_id, p["id"], state="rejected", key="rejected")
    if review["verdict"] == "counter":
        return _counter(conn, review_id, review["counter"], p, principal, void, never)
    published = _publish(conn, p)
    if published == "external_link":
        return void(published, pending=published)
    if published == "cloud_record":
        return never(published)
    if published == "not_answered":
        return "waiting:" + published
    link_id, created = published
    conn.execute("UPDATE link_proposal SET state = 'published', link_id = %s, link_created = %s WHERE id = %s",
                 (link_id, created, p["id"]))
    conn.execute("UPDATE link_review SET link_id = %s WHERE id = %s", (link_id, review_id))
    return _finish(conn, review_id, p["id"], state="published", key="published")


def _finish(conn, review_id, pid, *, state: str, key: str, pending: str | None = None) -> str:
    conn.execute("UPDATE link_review SET outcome = 'applied', finalized_at = now() WHERE id = %s", (review_id,))
    conn.execute("UPDATE link_proposal SET state = %s, pending_reason = %s, claimed_by = NULL, claimed_until = NULL, "
                 "decided_at = CASE WHEN %s <> 'pending' THEN now() END WHERE id = %s", (state, pending, state, pid))
    return key


def _lock_atoms(conn, *atoms: uuid.UUID) -> None:
    """Lock both atoms in id order, as records.commit does: no edit lands between the check and the publication."""
    for atom in sorted(set(atoms)):
        conn.execute("SELECT 1 FROM atom WHERE id = %s FOR NO KEY UPDATE", (atom,))


def _recheck(conn, principal: _Run, p: dict) -> str | None:
    """The publication gate on the pinned ends, under atom locks; None when the pair may be published."""
    _lock_atoms(conn, p["src_atom"], p["dst_atom"])
    concept = conn.execute("SELECT data FROM concept WHERE scheme = 'rel' AND code = %s", (p["rel"],)).fetchone()
    if concept is None or "atom>atom" not in concept[0].get("pairs", []):
        return "rel_not_allowed"
    for side in ("src", "dst"):
        atom = p[f"{side}_atom"]
        cur = _current(conn, atom)
        if cur is None or not can_read(conn, principal, atom):
            return "access_changed"
        if cur[0] != p[f"{side}_revision"]:
            return "stale_revision"
        if cur[1] in INACTIVE:
            return "atom_inactive"
    if _vetoed(conn, p["rel"], p["src_atom"], p["dst_atom"], bool(concept[0].get("symmetric"))):
        return "vetoed"
    return None


def _retire(conn, link_id, *, agent: str, reason: str) -> None:
    at = max(_now(), conn.execute("SELECT created_at FROM link WHERE id = %s", (link_id,)).fetchone()[0])
    cs = records.new_changeset(conn, agent=agent, reason=reason, at=at)
    conn.execute("UPDATE link SET retired_at = %s, retired_by = %s WHERE id = %s AND retired_at IS NULL",
                 (at, cs, link_id))
    conn.execute("UPDATE link_proposal p SET state = 'stale', pending_reason = 'replaced' "
                 f"WHERE link_id = %s AND state = 'published' AND {visible_proposal()}", (link_id,))


def _publish(conn, p: dict) -> tuple[uuid.UUID, bool] | str:
    """Make exactly one active link for the proposal: keep a manual one, retire any machine one, insert ours. Returns
    (link id, whether we made it), or the reason why there is none: cloud_record — it may not start in either record,
    external_link — another program's link stands there, not_answered — the record it starts in is on its way to the
    server (_on_its_way). The ends of a proposal of a symmetric relation are stored in order; its link starts where
    Catalyst may write it (link_start).

    A link that starts in a record of a cloud crystal is made here and leaves with the next exchange, as Catalyst of
    this member (sync.queue_units, identity.on_server); the server checks it like any other. What stands there already
    is not made a second time: another member's link is kept, our own one goes on for the new texts."""
    symmetric = p["rel"] in SYMMETRIC
    existing = _active_link(conn, p["rel"], p["src_atom"], p["dst_atom"], symmetric)
    if existing is not None and _manual(existing[1]):
        return existing[0], False
    ends = link_start(p["src_atom"], p["dst_atom"], access.starts(conn, p["src_atom"], p["dst_atom"]), symmetric)
    if ends is None:
        return "cloud_record"
    if existing is not None:
        if _cloud(conn, existing[0]) is not None:
            return existing[0], existing[1] == PUBLISHER
        owned = conn.execute(f"SELECT 1 FROM link_proposal p WHERE link_id=%s AND link_created "
                             f"AND state='published' AND {visible_proposal()} FOR UPDATE", (existing[0],)).fetchone()
        if existing[1] != PUBLISHER or not owned:
            return "external_link"
    if _on_its_way(conn, ends[0]):
        return "not_answered"
    link_id = uuid7()
    with _writing(conn, ends[0]):
        if existing is not None:
            _retire(conn, existing[0], agent=PUBLISHER, reason=f"replaced by reviewed proposal {p['id']}")
        at = _now()
        cs = records.new_changeset(conn, agent=PUBLISHER, reason=f"reviewed proposal {p['id']}", at=at)
        try:
            with conn.transaction():
                conn.execute("INSERT INTO link (id, rel, src_atom, dst_atom, changeset_id, agent, created_at) "
                             "VALUES (%s, %s, %s, %s, %s, %s, %s)",
                             (link_id, p["rel"], *ends, cs, PUBLISHER, at))
        except psycopg.errors.UniqueViolation:
            existing = _active_link(conn, p["rel"], p["src_atom"], p["dst_atom"], symmetric)
            if existing is None or not _manual(existing[1]):
                raise
            return existing[0], False                     # a person wrote the same link a moment ago
    return link_id, True


def _on_its_way(conn, record: uuid.UUID) -> bool:
    """The record has left for the server of its cloud crystal and the answer has not come: until it does, the guard of
    the copy (0059) takes nothing of this record, a link that starts there either."""
    return conn.execute(
        "SELECT EXISTS (SELECT 1 FROM atom a JOIN remote r ON r.crystal = a.crystal JOIN sync_outbox o "
        "ON o.remote = r.id WHERE a.id = %s AND o.state = 'sent' AND a.id = ANY(o.records))", (record,)).fetchone()[0]


def _writing(conn, start: uuid.UUID):
    """The way into the crystal of the record a link starts at: a connected one is written as an own write that waits
    for the exchange (sync.local_writes, which asks the right once more)."""
    from . import sync
    remote = sync.by_crystal(conn, conn.execute("SELECT crystal FROM atom WHERE id = %s", (start,)).fetchone()[0])
    return contextlib.nullcontext() if remote is None else sync.local_writes(conn, remote)


def _counter(conn, review_id, body: dict, p: dict, principal: _Run, void, never) -> str:
    """Open the reviewer's corrected proposal (its run is the proposer) and close the original as countered."""
    try:
        concept = _concept(conn, body["rel"])
        src, dst = _end(conn, body["src"], "counter.src"), _end(conn, body["dst"], "counter.dst")
        if {src.atom, dst.atom} != {p["src_atom"], p["dst_atom"]}:
            return void("counter_pair")
        _check_pair(conn, principal, body["rel"], concept, src, dst)
        reason = body.get("reason") or conn.execute("SELECT reason FROM link_review WHERE id = %s",
                                                    (review_id,)).fetchone()[0]
        counter_id, _created = _insert_proposal(conn, rel=body["rel"], concept=concept, src=src, dst=dst,
                                                reason=reason, rules_version=p["rules_version"], origin="counter",
                                                parent=p["id"], run=principal)
    except Conflict as e:
        if e.code in ("cloud_record", "proposal_unavailable"):       # the correction can never be opened
            return never(e.code)
        return void(e.code, state="stale" if e.code == "stale_revision" else "pending",
                    pending=e.code)
    except LinkReviewError as e:
        return void(e.code)
    conn.execute("UPDATE link_review SET counter_id = %s WHERE id = %s", (counter_id, review_id))
    return _finish(conn, review_id, p["id"], state="countered", key="countered")


# --- review operations (amemo/link_review_claims.py) ---------------------------------------------------------

def claim(conn, *, principal, limit: int = 1) -> list[dict]:
    from . import link_review_claims
    return link_review_claims.claim(conn, principal=principal, limit=limit)


def release(conn, proposal_id, *, principal) -> dict:
    from . import link_review_claims
    return link_review_claims.release(conn, proposal_id, principal=principal)


def resolve(conn, proposal_id, *, principal, verdict: str, reason: str, counter: dict | None = None) -> dict:
    from . import link_review_claims
    return link_review_claims.resolve(conn, proposal_id, principal=principal, verdict=verdict, reason=reason,
                                      counter=counter)


# --- reconcile and waiting -----------------------------------------------------------------------------------

WAITING_REASONS = ("reviewer_unavailable", "run_incomplete", "same_run", "model_unattested", "same_model",
                   "access_changed")

_OUTDATED = """
EXISTS (SELECT 1 FROM atom a JOIN atom_current c ON c.atom_id = a.id
        WHERE a.id IN (p.src_atom, p.dst_atom)
          AND (c.n <> CASE WHEN a.id = p.src_atom THEN p.src_revision ELSE p.dst_revision END
               OR a.status = %(replaced)s))
"""


def _void_staged(conn, pids: list, reason: str) -> None:
    """Close the staged verdicts of proposals that just closed, with the reason that closed them."""
    if pids:
        conn.execute("UPDATE link_review r SET outcome='void', void_reason=%s, finalized_at=now() "
                     "FROM link_proposal p WHERE r.proposal_id=p.id AND r.outcome='staged' AND p.id=ANY(%s::uuid[]) "
                     f"AND {visible_proposal()} AND {runs.delegated_sql('r.reviewer_run_id', 'ARRAY[p.src_atom,p.dst_atom]')}",
                     (reason, [str(i) for i in pids]))


def reconcile(conn, *, atoms: Iterable | None = None) -> dict:
    """Hide published machine links whose pinned revisions are no longer current (or whose atom was replaced by
    another): the link is retired, the decision stays in history as stale, and the linker may propose again on the
    new revisions. Pending proposals on outdated revisions become stale and their staged verdicts void with
    stale_revision. Manual links are never touched. A record put away or refuted may come back: its links and
    proposals only rest meanwhile (shown_sql; a reviewer is not given such a proposal).

    atoms — only proposals touching these atoms (the writer passes the atom it just changed, inside its own
    transaction); None — the full background sweep over every open proposal."""
    records._require_autocommit(conn)
    params: dict = {"replaced": REPLACED}
    scope = f" AND {visible_proposal()}"
    if atoms is not None:
        params["atoms"] = [str(a) for a in atoms]
        if not params["atoms"]:
            return {"stale": 0, "hidden": 0}
        scope += " AND (p.src_atom = ANY(%(atoms)s::uuid[]) OR p.dst_atom = ANY(%(atoms)s::uuid[]))"
    hidden = 0
    with conn.transaction():
        rows = conn.execute(
            f"SELECT p.id, p.link_id, p.link_created, p.state FROM link_proposal p WHERE p.state IN "
            f"('pending', 'published'){scope} AND {_OUTDATED} ORDER BY p.id FOR UPDATE OF p", params).fetchall()
        for pid, link_id, created, state in rows:
            # the ends of the link may stand the other way round (link_start)
            if state == "published" and created and conn.execute(
                    "SELECT 1 FROM link l JOIN link_proposal p ON p.link_id=l.id AND p.rel=l.rel "
                    "AND (l.src_atom, l.dst_atom) IN ((p.src_atom, p.dst_atom), (p.dst_atom, p.src_atom)) "
                    "JOIN atom a ON a.id = l.src_atom "
                    f"WHERE p.id=%s AND l.id=%s AND l.agent=%s AND l.retired_at IS NULL AND {access.own_sql('a')} "
                    "FOR UPDATE OF l", (pid, link_id, PUBLISHER)).fetchone():
                _retire(conn, link_id, agent=PUBLISHER, reason=f"pinned revision changed: proposal {pid}")
                hidden += 1
            # the claim columns stay: a reviewer that held it is told stale_revision, not claim_not_held
            conn.execute("UPDATE link_proposal SET state = 'stale', pending_reason = 'stale_revision', "
                         "decided_at = now() WHERE id = %s", (pid,))
        _void_staged(conn, [r[0] for r in rows], "stale_revision")
    return {"stale": len(rows), "hidden": hidden}


def catalysts_sql(link: str = "l", batch: str = "c", remote: str = "r") -> str:
    """A link of a cloud crystal that Catalyst of this member put there, here or on another computer of theirs, alone in
    its batch: that batch is the member's own to take back on the server. batch — its changeset, remote — the
    connection of the crystal."""
    return (f"(({link}.agent = '{PUBLISHER}' OR (starts_with({link}.agent, '{KEEPER_THERE}') "
            f"AND {batch}.person = {remote}.member)) "
            f"AND NOT EXISTS (SELECT 1 FROM link o WHERE o.changeset_id = {batch}.id AND o.id <> {link}.id) "
            f"AND NOT EXISTS (SELECT 1 FROM atom_revision o WHERE o.changeset_id = {batch}.id))")


def end_there(conn, link_id, *, agent: str, reason: str) -> bool:
    """End a link of Catalyst in a cloud crystal (catalysts_sql); False — it is not one. The server ends it, by undoing
    the batch that holds nothing else, and the copy catches up; a link that has not left yet ends here. agent — the
    person, or PUBLISHER when Catalyst takes back his own. No connection, or a refusal of the server — SyncError."""
    from . import api, sync
    row = conn.execute(
        "SELECT a.crystal, c.id, EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = l.id), EXISTS (SELECT 1 FROM "
        "sync_outbox o WHERE o.remote = r.id AND o.state = 'sent' AND l.id = ANY(o.links)) FROM link l "
        "JOIN atom a ON a.id = l.src_atom JOIN remote r ON r.crystal = a.crystal JOIN changeset c "
        f"ON c.id = l.changeset_id WHERE l.id = %s AND l.retired_at IS NULL AND {catalysts_sql()}",
        (link_id,)).fetchone()
    if row is None:
        return False
    crystal, batch, there, sent = row
    remote = sync.by_crystal(conn, crystal)
    if there:
        for unit in sync.batches_there(conn, remote, batch):
            sync.forward(conn, remote, "POST", f"/api/v1/changesets/{unit}/revert", {"reason": reason}, agent=agent)
        api._catch_up(conn, remote, None)
    elif sent:                                            # it left and the server has not answered yet
        raise sync.SyncError("the link was sent and the server has not answered yet: exchange first",
                             state="offline", code="needs_connection")
    else:
        # the record it starts at is on the server, and the guard takes any change of such a link for one of the record
        with sync.applying(conn, crystal):
            _retire(conn, link_id, agent=agent, reason=reason)
    return True


def take_back(conn) -> int:
    """End the links of Catalyst in cloud crystals whose text has changed since (reconcile has closed their
    proposals): he does it under his own name, and looks for a link on the new text as in the own crystals. A server
    that did not answer is asked again at the next pass; one that lets only a person do it (access.server_sql) keeps
    the link until they do. How many ended."""
    from . import sync
    rows = conn.execute(
        "SELECT DISTINCT a.crystal, l.id FROM link_proposal p JOIN link l ON l.id = p.link_id "
        "JOIN atom a ON a.id = l.src_atom JOIN remote r ON r.crystal = a.crystal "
        "WHERE p.state = 'stale' AND p.link_created AND l.agent = %s AND l.retired_at IS NULL "
        "AND NOT EXISTS (SELECT 1 FROM link_proposal q WHERE q.link_id = l.id AND q.state = 'published') "
        f"AND {access.work_sql('a')} AND {access.server_sql('a')} AND {visible_proposal()} "
        "ORDER BY a.crystal, l.id", (PUBLISHER,)).fetchall()
    ended, silent = 0, set()
    for crystal, link_id in rows:
        if crystal in silent:
            continue
        try:
            with runs.publication(conn):
                ended += end_there(conn, link_id, agent=PUBLISHER, reason="an end of the link has changed")
        except sync.SyncError as e:
            log.info("the links of a cloud crystal are taken back at the next pass: %s", e)
            silent.add(crystal)
    return ended


def revive(conn, atom: uuid.UUID) -> int:
    """amemo 0.1.0a19 retired a published machine link when an end of it went out of use, and the same proposal is never
    made twice. The record is in use again: a decision about the very texts that stand now gets a new link, since a
    retired row never comes back. In the caller's transaction; the number of new links."""
    params = {"atom": atom, "publisher": PUBLISHER, "replaced": REPLACED}
    retired = ("FROM link_proposal p JOIN link l ON l.id = p.link_id WHERE %(atom)s IN (p.src_atom, p.dst_atom) "
               "AND p.state = 'stale' AND p.pending_reason = 'stale_revision' AND p.link_created "
               "AND l.agent = %(publisher)s AND l.retired_at IS NOT NULL")
    ends = [r[0] for r in conn.execute(f"SELECT DISTINCT unnest(ARRAY[p.src_atom, p.dst_atom]) {retired}", params)]
    if not ends:
        return 0
    _lock_atoms(conn, *ends)                              # no edit lands between the check and the publication
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(
            f"SELECT p.id, p.rel, p.src_atom, p.dst_atom, p.link_id {retired} AND {in_use_sql('p')} "
            f"AND {visible_proposal()} AND NOT {_OUTDATED} ORDER BY p.id FOR UPDATE OF p", params).fetchall()
    made = 0
    for p in rows:
        symmetric = p["rel"] in SYMMETRIC
        if _vetoed(conn, p["rel"], p["src_atom"], p["dst_atom"], symmetric) or _active_link(
                conn, p["rel"], p["src_atom"], p["dst_atom"], symmetric):
            continue
        published = _publish(conn, p)
        if isinstance(published, str):                    # the link would start in a record of a cloud crystal
            continue
        goes_on(conn, p["id"], p["link_id"], *published)
        made += 1
    return made


def stands_at(conn, atom: uuid.UUID, n: int) -> int | None:
    """The number of the current revision, when it has the very text of revision n (an undo writes a former text anew)
    and the record is not replaced by another."""
    row = conn.execute("SELECT c.n FROM atom_current c JOIN atom_revision r ON r.atom_id = c.atom_id "
                       "AND r.content_hash = c.content_hash JOIN atom a ON a.id = c.atom_id WHERE c.atom_id = %s "
                       "AND r.n = %s AND a.status <> %s", (atom, n, REPLACED)).fetchone()
    return row and row[0]


def goes_on(conn, proposal: uuid.UUID, was: uuid.UUID, link: uuid.UUID, created: bool = True, *,
            pins: tuple = (None, None), when=None) -> None:
    """A decision that has lost its link (was) holds for another row: a retired one never comes back. pins — the numbers
    of the current revisions with the texts it is about, when — when it was made; None — as they are."""
    conn.execute("UPDATE link_proposal SET state = 'published', pending_reason = NULL, link_id = %s, "
                 "link_created = %s, src_revision = coalesce(%s, src_revision), "
                 "dst_revision = coalesce(%s, dst_revision), "
                 "decided_at = coalesce(%s::timestamptz, decided_at) WHERE id = %s",
                 (link, created, *pins, when, proposal))
    conn.execute("UPDATE link_review SET link_id = %s WHERE proposal_id = %s AND link_id = %s AND outcome = 'applied'",
                 (link, proposal, was))


_WORD = re.compile(r"\S+\s*|\s+")


def _same(old: str, new: str) -> list[tuple[int, int, int]]:
    """The pieces two texts share, in order: (start in old, start in new, length). The common start and end are cut
    first; the middle is aligned word by word, so a long note costs about as much as its words, not its letters
    squared."""
    head = 0
    limit = min(len(old), len(new))
    while head < limit and old[head] == new[head]:
        head += 1
    tail = 0
    while tail < limit - head and old[-1 - tail] == new[-1 - tail]:
        tail += 1
    pieces = [(0, 0, head)] if head else []
    a = [m for m in _WORD.finditer(old, head, len(old) - tail)]
    b = [m for m in _WORD.finditer(new, head, len(new) - tail)]
    for i, j, size in difflib.SequenceMatcher(None, [m.group() for m in a], [m.group() for m in b],
                                              autojunk=False).get_matching_blocks():
        if size:
            pieces.append((a[i].start(), b[j].start(), a[i + size - 1].end() - a[i].start()))
    if tail:
        pieces.append((len(old) - tail, len(new) - tail, tail))
    merged: list[tuple[int, int, int]] = []
    for o, n, size in pieces:                       # neighbours in both texts are one piece
        if merged and merged[-1][0] + merged[-1][2] == o and merged[-1][1] + merged[-1][2] == n:
            merged[-1] = (merged[-1][0], merged[-1][1], merged[-1][2] + size)
        else:
            merged.append((o, n, size))
    return merged


def _moved(old: str, new: str, start: int, end: int,
           same: list[tuple[int, int, int]] | None = None) -> tuple[int, int] | None:
    """Where the quote old[start:end] stands in new: the place it moved to when it lies in a piece both texts share
    (_same: a title cut at another word or a hashtag renamed elsewhere does not lose it), else the same letters in the
    text with the tidied layout (textform.moved), else its first occurrence in new; None when the quote no longer
    stands in new (it held the changed hashtag). same — _same(old, new), when the caller already has it."""
    if old == new:
        return start, end
    for o, n, size in same if same is not None else _same(old, new):
        if o <= start and end <= o + size:
            return n + start - o, n + end - o
    if at := textform.moved(old, new, start, end):
        return at
    at = new.find(old[start:end])               # its own place is gone (a title cut earlier), the same words stand
    return None if at < 0 else (at, at + end - start)


def _places(conn, atom_id, n: int, old_texts: list[str], new_texts: list[str]):
    """Each side of a pending or published proposal that is pinned to revision n of the atom, with the place of its
    quote in the new texts: (proposal, state, side, (quote, start, end) or None)."""
    aligned: dict[tuple[int, int], list] = {}        # each pair of texts is aligned once per record

    def place(old: int, new: int, start: int, end: int):
        if old_texts[old] == new_texts[new]:
            return start, end
        if (old, new) not in aligned:
            aligned[old, new] = _same(old_texts[old], new_texts[new])
        return _moved(old_texts[old], new_texts[new], start, end, aligned[old, new])

    rows = conn.execute(
        "SELECT id, state, src_atom, src_revision, src_quote, src_start, src_end, dst_atom, dst_revision, dst_quote, "
        "dst_start, dst_end FROM link_proposal WHERE state IN ('pending', 'published') "
        "AND ((src_atom = %(a)s AND src_revision = %(n)s) OR (dst_atom = %(a)s AND dst_revision = %(n)s)) "
        "ORDER BY id FOR UPDATE", {"a": atom_id, "n": n}).fetchall()
    for pid, state, *ends in rows:
        for side, (atom, rev, quote, start, end) in zip(("src", "dst"), (ends[:5], ends[5:])):
            if atom != atom_id or rev != n:
                continue
            old = next((i for i, t in enumerate(old_texts) if t[start:end] == quote), None)
            at = None if old is None else next(
                ((text, m) for i, text in enumerate(new_texts) if (m := place(old, i, start, end)) is not None), None)
            yield pid, state, side, None if at is None else (at[0][slice(*at[1])], *at[1])


def torn(conn, atom_id, revision_id, body: dict) -> bool:
    """Would a new layout of this revision end a published link of the atom: the words it rests on do not stand
    together in the new body, and carry() leaves it behind."""
    n, payload = conn.execute("SELECT n, payload FROM atom_revision WHERE id = %s", (revision_id,)).fetchone()
    old_texts = [revision_text(p) for p in verbatim.payloads(conn, "atom", revision_id, payload)]
    return any(state == "published" and at is None
               for _, state, _, at in _places(conn, atom_id, n, old_texts, [revision_text(body)]))


def carry(conn, atom_id, *, old_n: int, old_texts: list[str], new_n: int, new_texts: list[str]) -> int:
    """Move the pending and published proposals pinned to revision old_n of the atom onto new_n where the quote still
    stands in the text; return how many sides moved. What it cannot move is left for reconcile(). Used by a tag
    rename and a tidied layout (amemo/tags.py), which do not change the content: its staged verdicts stay; a quote
    takes the layout of the new text. old_texts and new_texts — revision_text() of the exact and the canonical body
    of each revision (verbatim.payloads)."""
    moved = 0
    for pid, _, side, at in _places(conn, atom_id, old_n, old_texts, new_texts):
        if at is not None:
            quote, start, end = at
            conn.execute(f"UPDATE link_proposal SET {side}_revision = %s, {side}_quote = %s, {side}_start = %s, "
                         f"{side}_end = %s WHERE id = %s", (new_n, quote, start, end, pid))
            moved += 1
    return moved


def repin(conn, atom_id, old_n: int, new_n: int) -> None:
    """Revision old_n of a locked atom is about to go, and new_n has the very same text: every proposal pinned to it, a
    closed one too, is pinned to new_n, its quotes where they stood. The same relation may stand on new_n already: one
    of the two stays, the published or else the newer, with the verdicts of both."""
    for side, end in (("src", "dst"), ("dst", "src")):
        for old, new, holds in conn.execute(
                "SELECT o.id, n.id, o.state = 'published' AND n.state <> 'published' FROM link_proposal o "
                f"JOIN link_proposal n ON n.rel = o.rel AND n.{side}_atom = o.{side}_atom AND n.{side}_revision = %s "
                f"AND n.{end}_atom = o.{end}_atom AND n.{end}_revision = o.{end}_revision "
                f"WHERE o.{side}_atom = %s AND o.{side}_revision = %s ORDER BY o.id FOR UPDATE",
                (new_n, atom_id, old_n)).fetchall():
            kept, gone = (old, new) if holds else (new, old)
            for table, column in (("link_review", "proposal_id"), ("link_review", "counter_id"),
                                  ("link_proposal", "parent_id")):
                conn.execute(f"UPDATE {table} SET {column} = %s WHERE {column} = %s", (kept, gone))
            conn.execute("DELETE FROM link_proposal WHERE id = %s", (gone,))
        conn.execute(f"UPDATE link_proposal SET {side}_revision = %s WHERE {side}_atom = %s AND {side}_revision = %s",
                     (new_n, atom_id, old_n))


def mark_waiting(conn, *, reason: str) -> int:
    """Record why pending proposals wait (no claim, no staged verdict). Creates no owner review item."""
    if reason not in WAITING_REASONS:
        raise Invalid("reason_invalid", f"reason is one of {', '.join(WAITING_REASONS)}")
    return conn.execute(
        "UPDATE link_proposal p SET pending_reason = %s WHERE state = 'pending' "
        f"AND {visible_proposal()} AND (claimed_until IS NULL OR claimed_until < now()) "
        "AND NOT EXISTS (SELECT 1 FROM link_review r WHERE r.proposal_id = p.id AND r.outcome = 'staged')",
        (reason,)).rowcount


# --- owner withdrawal ----------------------------------------------------------------------------------------

def _owner(owner) -> str:
    if not isinstance(owner, str) or not owner.startswith("person:"):
        raise Denied("owner_required", "only the owner (a person) can withdraw or restore a relation")
    return owner


def _veto_ends(conn, rel: str, src, dst) -> tuple[uuid.UUID, uuid.UUID, bool]:
    concept = _concept(conn, rel)
    a, b = _atom_id(src), _atom_id(dst)
    if a == b:
        raise Invalid("same_atom", "a record cannot point to itself")
    symmetric = bool(concept.get("symmetric"))
    if not can_read(conn, None, a) or not can_read(conn, None, b):
        raise NotFound("revision_missing", "no such atom")
    return (min(a, b), max(a, b), symmetric) if symmetric else (a, b, symmetric)


def withdraw(conn, *, owner, rel: str, src: str, dst: str, reason: str) -> dict:
    """The owner withdraws a relation between two permanent ids: the active link (any author) is retired, open and
    published proposals of it — and of see_also between the pair — are closed, and a veto blocks republishing on
    any revision until restore(). Repeating it returns the same veto. A link a cloud server has is ended before this,
    by that server (end_there): here only the veto is left to write."""
    owner = _owner(owner)
    records._require_autocommit(conn)
    reason = _strip_text(reason, "reason", [])
    a, b, symmetric = _veto_ends(conn, rel, src, dst)
    with conn.transaction():
        records._ensure_agent(conn, owner)
        _lock_atoms(conn, a, b)
        row = conn.execute("SELECT id FROM link_veto WHERE rel = %s AND a_atom = %s AND b_atom = %s "
                           "AND lifted_at IS NULL", (rel, a, b)).fetchone()
        veto = row[0] if row else uuid7()
        if row is None:
            conn.execute("INSERT INTO link_veto (id, rel, a_atom, b_atom, owner, reason) VALUES (%s, %s, %s, %s, %s, %s)",
                         (veto, rel, a, b, owner, reason))
        existing = _active_link(conn, rel, a, b, symmetric)
        if existing is not None and not conn.execute("SELECT 1 FROM sync_known WHERE ref = %s",
                                                     (existing[0],)).fetchone():
            _retire(conn, existing[0], agent=owner, reason=reason)
        rels = [rel, "see_also"]
        closed = [r[0] for r in conn.execute(
            "UPDATE link_proposal SET state = 'withdrawn', pending_reason = 'owner_withdrawn', claimed_by = NULL, "
            "claimed_until = NULL, decided_at = now() WHERE state IN ('pending', 'published', 'stale') "
            "AND rel = ANY(%s) AND least(src_atom, dst_atom) = least(%s::uuid, %s::uuid) "
            "AND greatest(src_atom, dst_atom) = greatest(%s::uuid, %s::uuid) "
            "AND (rel = 'see_also' OR %s OR (src_atom = %s AND dst_atom = %s)) RETURNING id",
            (rels, a, b, a, b, symmetric, a, b))]
        _void_staged(conn, closed, "owner_withdrawn")
    return {"veto_id": str(veto), "retired_link_id": str(existing[0]) if existing else None,
            "withdrawn": len(closed)}


def restore(conn, *, owner, rel: str, src: str, dst: str) -> bool:
    """Lift the owner's veto; nothing is republished by itself — a new proposal and review are needed."""
    owner = _owner(owner)
    a, b, _symmetric = _veto_ends(conn, rel, src, dst)
    with conn.transaction():
        records._ensure_agent(conn, owner)
        return conn.execute("UPDATE link_veto SET lifted_at = now(), lifted_by = %s WHERE rel = %s AND a_atom = %s "
                            "AND b_atom = %s AND lifted_at IS NULL", (owner, rel, a, b)).rowcount == 1


def beside(conn, proposal: uuid.UUID) -> list[list]:
    """The other open proposals about the two records of this one, which withdraw() closes with it, for put_back():
    [id, state, pending_reason, decided_at]."""
    return [[str(id_), state, why, at and at.isoformat()] for id_, state, why, at in conn.execute(
        "SELECT o.id, o.state, o.pending_reason, o.decided_at FROM link_proposal p JOIN link_proposal o "
        "ON o.id <> p.id AND o.rel IN (p.rel, 'see_also') "
        "AND least(o.src_atom, o.dst_atom) = least(p.src_atom, p.dst_atom) "
        "AND greatest(o.src_atom, o.dst_atom) = greatest(p.src_atom, p.dst_atom) "
        "WHERE p.id = %s AND o.state IN ('pending', 'published', 'stale') ORDER BY o.id", (proposal,)).fetchall()]


def put_back(conn, proposal: uuid.UUID, *, owner: str, when: str, others: list) -> bool:
    """Undo of withdraw() of a link Catalyst made: the veto is lifted, the proposals closed with this one stand as they
    stood (others — beside() of before), and the decision gets a new link and its former time (when). In a cloud crystal
    it is an own write of his that leaves with the next exchange. False — it is not what the withdrawal left: a text or
    the use of its record has changed, or the person has refused the relation once more; the caller rolls back."""
    from . import sync
    from .catalyst import scope
    read = ("SELECT p.id, p.rel, p.src_atom, p.src_revision, p.dst_atom, p.dst_revision, p.link_id, p.decided_at "
            "FROM link_proposal p WHERE p.id = %s AND p.state = 'withdrawn' AND p.pending_reason = 'owner_withdrawn' "
            f"AND {in_use_sql('p')}")
    with conn.cursor(row_factory=dict_row) as cur:
        p = cur.execute(read, (proposal,)).fetchone()
        if p is None:
            return False
        a, b = p["src_atom"], p["dst_atom"]
        _lock_atoms(conn, a, b)                           # no edit lands between the check and the publication
        p = cur.execute(f"{read} FOR UPDATE OF p", (proposal,)).fetchone()
    pins = p and (stands_at(conn, a, p["src_revision"]), stands_at(conn, b, p["dst_revision"]))
    if not pins or None in pins:
        return False
    restore(conn, owner=owner, rel=p["rel"], src=f"atm:{a}", dst=f"atm:{b}")
    if _vetoed(conn, p["rel"], a, b, p["rel"] in SYMMETRIC):
        return False
    published = _publish(conn, p)
    if published == "cloud_record":                       # only a step of his knows the cloud crystals he may write in
        with scope.operation(conn, runs.owner(), service=True):
            published = _publish(conn, p)
    if published == "not_answered":
        raise sync.SyncError("the record is on its way to the server and the answer has not come", state="offline",
                             code="needs_connection")
    if isinstance(published, str):
        return False
    goes_on(conn, p["id"], p["link_id"], *published, pins=pins, when=when)
    for id_, state, why, at in others:                    # those this withdrawal closed: in one statement with p
        conn.execute("UPDATE link_proposal p SET state = %s, pending_reason = %s, decided_at = %s WHERE p.id = %s "
                     "AND p.state = 'withdrawn' AND p.pending_reason = 'owner_withdrawn' AND p.decided_at = %s "
                     "AND (%s <> 'published' OR EXISTS (SELECT 1 FROM link l WHERE l.id = p.link_id "
                     "AND l.retired_at IS NULL))", (state, why, at, id_, p["decided_at"], state))
    return True


# --- privacy-safe history ------------------------------------------------------------------------------------

def _view(conn, p: dict) -> dict:
    with conn.cursor(row_factory=dict_row) as cur:
        reviews = cur.execute("SELECT r.verdict, r.reason, r.outcome, r.void_reason, r.reviewer_model, "
                              "r.reviewer_model_source, r.counter_id, r.link_id, r.created_at, r.finalized_at "
                              "FROM link_review r JOIN link_proposal p ON p.id=r.proposal_id WHERE p.id=%s "
                              f"AND {runs.delegated_sql('r.reviewer_run_id', 'ARRAY[p.src_atom,p.dst_atom]')} "
                              f"AND {access.references_sql('r.reason')} AND {access.references_sql('r.counter')} "
                              "ORDER BY r.id", (p["id"],)).fetchall()
    side = lambda s: {"ref": f"atm:{p[f'{s}_atom']}", "revision": p[f"{s}_revision"], "quote": p[f"{s}_quote"],  # noqa: E731
                      "start": p[f"{s}_start"], "end": p[f"{s}_end"]}
    ids = lambda v: str(v) if v is not None else None  # noqa: E731
    return {"proposal_id": str(p["id"]), "rel": p["rel"], "src": side("src"), "dst": side("dst"),
            "reason": p["reason"], "rules_version": p["rules_version"], "origin": p["origin"],
            "parent_id": ids(p["parent_id"]), "state": p["state"], "pending_reason": p["pending_reason"],
            "link_id": ids(p["link_id"]), "proposer_model": p["proposer_model"],
            "proposer_model_source": p["proposer_model_source"], "created_at": p["created_at"].isoformat(),
            "decided_at": p["decided_at"].isoformat() if p["decided_at"] else None,
            "reviews": [{**r, "counter_id": ids(r["counter_id"]), "link_id": ids(r["link_id"]),
                         "created_at": r["created_at"].isoformat(),
                         "finalized_at": r["finalized_at"].isoformat() if r["finalized_at"] else None}
                        for r in reviews]}


def proposal_view(conn, proposal_id, *, readable: Callable[[uuid.UUID], bool]) -> dict | None:
    """One proposal with its review history, or None when it does not exist or either atom is not readable for the
    caller (readable — the entry point's access check). Quotes and reasons are stored privacy-stripped."""
    try:
        pid = uuid.UUID(str(proposal_id))
    except ValueError:
        return None
    with conn.cursor(row_factory=dict_row) as cur:
        p = cur.execute(f"SELECT * FROM link_proposal p WHERE id = %s AND {visible_proposal()}", (pid,)).fetchone()
    if p is None or not (readable(p["src_atom"]) and readable(p["dst_atom"])):
        return None
    return _view(conn, p)


def history(conn, ref: str, *, readable: Callable[[uuid.UUID], bool], limit: int = 50) -> list[dict]:
    """Proposals touching an atom, newest first; a pair with an unreadable other end is left out entirely."""
    atom = _atom_id(ref)
    if not readable(atom):
        return []
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(f"SELECT * FROM link_proposal p WHERE %s IN (src_atom, dst_atom) AND {visible_proposal()} "
                           "ORDER BY id DESC LIMIT %s",
                           (atom, limit)).fetchall()
    return [_view(conn, p) for p in rows if readable(p["src_atom"]) and readable(p["dst_atom"])]
