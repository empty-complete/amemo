# amemo · Semantic link proposals and independent review: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A machine can propose a typed edge between two exact atom revisions. An independent run with a different, observed model reviews it. Only then is it published as an ordinary `link` row, atomically. The edge disappears from every normal read path as soon as either end gets a new current revision, or when the owner withdraws it. Owner withdrawal blocks republication until the owner restores it explicitly.

**Architecture:** Proposals, verdicts and owner blocks live in new tables (`amemo/sql/0014_link_review.sql`). A machine edge reaches the `link` table only through one gate, `linkreview.apply_verdict`. Every existing reader (`lookup.links`, `recipes.*`, `api.graph`, `api.timeline`, `api.base`, bundle export) already filters `link.retired_at IS NULL`. Suppression is therefore done by retiring the link row in the same transaction that makes the revision current, and those readers need no changes. Model identity comes only from completed, runner-owned `maintenance_run` rows (linking-agents plan, migration 0015). A header, alias or client label is never used.

**Tech Stack:** Python 3.12, psycopg 3, PostgreSQL 18 (tests use `AMEMO_TEST_DSNS`), Starlette (HTTP v1), the MCP SDK (tools are wired by the linking-agents plan), pytest.

**Spec and registry IDs:** [linking policy](../specs/2026-12-04-amemo-agent-linking-policy.md) («Контракт обхода и проверки», «Приёмка через TDD» §3) · [personal memory design §4 «Связи», §6 stage 3](../specs/2026-12-04-amemo-personal-memory-design.md) · registry **C3** (separate roles, technical uncertainty state without an owner queue), **C1** (restore keeps accepted and withdrawn links), **W4** (manual and agent typed links, undo), **H6** (rebuild reproduces edges).

**Sibling plans this one must agree with:** [linking agents](2026-12-04-amemo-linking-agents.md) (runner, run credentials, `attest.independent`, MCP tools, skills) and [graph roles](2026-12-04-amemo-graph-roles.md) (seam IN-1 `recipes._link_review_class`). Section 3 lists the exact contract. Migration numbers were set by the coordinator: **0014 = this plan**, 0015 = maintenance (the linking-agents plan currently says `0014_maintenance.sql` and must be renamed `0015_maintenance.sql`), 0016 = offline capture.

---

## 1. Verified facts (checked in the working tree at `67ac07d` + uncommitted changes, 2026-12-04)

| # | Fact | Where | Consequence |
|---|---|---|---|
| F1 | `link` is append-only. A trigger allows only `retired_at`/`retired_by` to change, once. `DELETE` and `TRUNCATE` are refused. | `amemo/sql/0001_core.sql` (`amem_link_retire`), renamed in `0013_rename_amemo.sql` | A suppressed edge is a retired row. Republication means a **new** row. History is never lost. |
| F2 | Unique index `link_active (rel, ends)` WHERE `retired_at IS NULL`. Symmetric rels (`contradicts`, `same_as`, `see_also`) use `least/greatest` ends. | `0001_core.sql` | Two identical active edges cannot exist. A race between publication and a manual write ends in `UniqueViolation`, which `records._write_link` already turns into "use the existing link". |
| F3 | Every reader of edges filters `retired_at IS NULL`: `lookup.links` (`amemo/lookup.py:432`), `recipes._graph_edges` (`amemo/recipes.py:525`), `_OVERVIEW_DEGREE` (`recipes.py:764`), `api.base` counts (`api.py:1055`), `mine.py:274`, `search.py:268`, `profile.py:209`. Bundle export includes retired links with `retired_at` set (`bundle.py:306`). | grep `FROM link` | If only accepted, current machine edges exist as active rows, no read path needs a filter change. That is the suppression design. |
| F4 | Only `amemo/records.py` writes `atom_revision`. The current revision of an atom changes only in `_write_revision` (`records.py:387`), `decide` (`:643`) and `revert` (`:673`). All three call `_refresh`. | grep `INSERT INTO atom_revision` / `_refresh(` | Three choke points for eager stale suppression. Each one already holds the atom row lock. |
| F5 | `atom_current` = latest `none`/`accepted` revision, else latest `pending`. A queued edit (`pending`) does not replace the current revision. | `0001_core.sql` view | A pending edit does not stale an edge. Accepting it does, through `decide`. |
| F6 | Lock discipline: writers lock records `FOR NO KEY UPDATE` in ascending id (`records._lock`, `_lock_many`). The time is taken after the locks: `at = max(now, last change)`. | `records.py:173-198, 585-592` | The lifecycle uses the same order and adds tables after it. Section 6 gives the order. |
| F7 | `records.retire_link` locks only the link row. Its callers are bundle import (`bundle.py:1507`) and tests. There is **no HTTP route** that retires a link today. | grep `retire_link` | Owner withdrawal is a new person-only route. It is the backend for the UI «Убрать связь». |
| F8 | `api.submit` requires a non-empty `proposals` list. `links` in the same batch are written directly into `link` with the caller's agent, models included (`api.py:1462-1475`, `check/__init__.py:244`). | | Legacy machine links exist with no review record. They are classified `unknown` (section 3.3) and can be re-verified (Task 7). `submit` keeps working for old clients. |
| F9 | Local service: a request without the cookie is the single `AMEMO_MODEL_AGENT`. `/mcp` takes `X-Amemo-Agent` as given. Shared service: token → agent. **Nothing authenticates the actual model.** | `amemo/service/session.py:160-182`, `amemo/service/mcp.py:604-618`, `amemo/settings.py:111-115` | Independence cannot come from agent ids or headers. It comes from `maintenance_run.observed_model` with `model_source='observed'` on a **finished** run (linking-agents §2.1, coordinator message). A run's evidence is recorded only after the client process exits. So publication happens after the reviewer run completes, in `link_reconcile`, not inside `link_review_resolve`. |
| F10 | There is no per-atom ACL. Access is per entry point (person cookie, token for the whole vault). | `session.py`, linking-agents C17 | `api.can_read(conn, principal, atom_id)` returns `True` for an existing atom. Tests pin the hook, so a later ACL changes one function. |
| F11 | `backup.restore` compares `counts` of the `COUNTED` tables in the manifest with the restored DB **as whole dicts** (`backup.py:62-64, 306, 688-690`). | | Adding new tables to `COUNTED` unconditionally would break restore of every older backup: the new table would not exist after `pg_restore`, or the dict keys would differ. New tables are counted only when `0014_link_review.sql` is among the applied migrations (Task 9). |
| F12 | Bundle import plans links in `bundle._plan_links` (`bundle.py:1060-1110`). For "retired locally", it keeps the link retired and adds a warning. It writes through `records.commit`, so the link agent becomes the importer. | | Import must respect owner blocks the same way: skip and warn. Imported links are not `manual` evidence (section 3.3). |
| F13 | `test_sql_schema.test_every_check_list_is_known` requires every `CHECK (… IN (…))` list to be either a schema enum or listed in `NOT_ENUM`. The comments there advise `OR` chains instead of `IN` for non-enum checks. | `tests/test_sql_schema.py:13-37, 97` | New enum-like columns are added to `NOT_ENUM`. Other checks use `OR`. |
| F14 | Check issue codes are a schema enum: `amemo/schema/amemo_v1.yaml` → `tools/gen_schema.py` → `amemo/model_v1.py`, `amemo_v1.schema.json`. | `model_v1.py:194` | A new level-1 code `link_withdrawn` is added in the YAML and regenerated, never hand-edited. |
| F15 | HTTP contract: every path in `docs/api/http-v1.openapi.yaml` must be served and nothing else (`tests/test_service_contract.py:61-81`). The packaged copy `amemo/service/http-v1.openapi.yaml` must equal it (`tests/test_service_read.py:91`). | | Both files change together in Task 8. |
| F16 | Domain errors follow `TaskError(code=…)` and are mapped in `amemo/service/problems.py` tables (`TASK`, `REVIEW`). `api.Conflict` does not exist yet, although the linking-agents plan expects it "as today". | `tasks.py:38`, `problems.py:61-71` | This plan adds `api.Conflict(message, code=…)`, mapped to 409 with that code. |
| F17 | The rel vocabulary (`amemo/packs/core/vocab/rel.yaml`) allows `atom>atom` for all six policy codes. `contradicts` and `see_also` are symmetric. | | The proposal table allows exactly these six. Symmetric pairs are stored canonically, with `src_atom < dst_atom`. |

## 2. Decisions locked by this plan

1. **Storage is separate from `link`.** A proposal is never an active `link` row. A published proposal points to the `link` row it created. Pending, rejected, deferred, stale and withdrawn proposals therefore cannot leak into graph, card, search neighbourhood or counts.
2. **One decision per relation instance.** The dedup key is `(rel, src_atom, dst_atom, src_revision, dst_revision, rules_version)`, with symmetric ends canonicalised. A second linker that proposes the same thing gets `state: "duplicate"` and the existing `proposal_id`.
3. **Verdicts take effect at the gate, not at the call.** `link_review_resolve` records an immutable verdict. `link_reconcile` applies it only when both runs are finished and `attest.independent(proposer, reviewer)` is OK. Until then the proposal stays `pending` with `pending_reason`: `run_incomplete`, `model_unattested` or `same_model`. This holds for `reject` too: a same-model reject does not close a proposal. Fail closed, and no owner task is created.
4. **Staleness is eager and also swept.** The three revision choke points (F4) retire dependent published links in the writer's own transaction. `link_reconcile` sweeps again as a crash backstop. A stale proposal is terminal. Re-proposal on the new revisions creates a new proposal, and the old one stays in history.
5. **Owner withdrawal is a block at the level of permanent ids.** `(rel, src, dst)` is canonical for symmetric rels. While active, the block refuses (a) any proposal or publication of that rel on that pair, (b) any machine `see_also` on that pair, so a withdrawn type cannot come back as `see_also`, and (c) any `records` write of the exact rel on that pair, including person writes and bundle import. Only `restore` (person-only, the block must be active) lifts it. Restore does not republish by itself. The optional `relink: true` recreates the edge as a manual person link in the same transaction.
6. **Legacy machine links stay visible as `unknown`.** Proposing the same rel on a pair with an active `unknown` link is allowed (re-verification). On publication, the legacy row is retired and the reviewed row inserted in one transaction.
7. **Text addressing.** Quotes are offsets into `linkreview.revision_text(payload)`: the `label`, `summary_plain`, `body` LangStrings in that order, each language sorted by code, joined with `"\n\n"`, as Python `str` indices. `link_review_claim` returns the same text. The quote must equal `text[start:end]` exactly, after `private.strip`. An empty quote is refused.

## 3. Contracts for the sibling plans

### 3.1 Python API (`amemo/api.py`, consumed by the linking-agents plan)

`principal` is the linking-agents `RunPrincipal` (`run_id`, `role`, `agent`, `model`, `model_source`). This plan only reads those attributes. Its tests use a local dataclass with the same fields.

```python
def can_read(conn, principal, atom_id) -> bool
    # True if the atom exists (no per-atom ACL yet, F10). Called at propose, claim and publication.

def link_propose(conn, *, principal, rel: str, src: dict, dst: dict, reason: str, rules_version: str) -> dict
    # role must be "linker" → else api.Forbidden
    # src/dst = {"ref": "atm:<uuid>", "revision": int, "quote": str, "start": int, "end": int}
    # rules_version: "YYYY-MM-DD" (the runner passes RULES_VERSION)
    # → {"proposal_id": str | None,
    #    "state": "pending" | "duplicate" | "owner_withdrawn",
    #    "link": str | None,          # set when an active manual/accepted link already exists (state duplicate)
    #    "block": str | None,         # set when state owner_withdrawn
    #    "warnings": [{"code": "private_removed", "ref": "", "path": "reason"}]}
    # raises api.BadRequest (bad shape, quote mismatch, empty quote after private.strip, rel outside the six,
    #        same atom twice), api.Forbidden (role, can_read false), records.RecordNotFound (no atom/revision),
    #        api.Conflict(code="stale_revision") when revision is not current, api.Conflict(code="inactive")
    #        when an end is rejected/deprecated/superseded

def link_review_claim(conn, *, principal, limit: int = 1) -> list[dict]
    # role must be "reviewer"; limit 1..20; lease LEASE = 30 min, FOR UPDATE SKIP LOCKED
    # never returns: own-run proposals, proposals this run already resolved, proposals blocked by the owner,
    #   proposals whose proposer run requested the same exact model as this run (maintenance_run.requested_model;
    #   the gate re-checks observed models)
    # → [{"proposal_id", "rel", "symmetric": bool, "rules_version", "reason",
    #     "src": {"ref", "revision", "quote", "start", "end", "text"},
    #     "dst": {...same...}, "proposer": {"run_id"}, "claimed_until"}]

def link_review_resolve(conn, proposal_id, *, principal, verdict: str, reason: str,
                        counter: dict | None = None) -> dict
    # role "reviewer"; verdict "accept" | "reject" | "defer" | "counter"; reason required (private.strip)
    # counter = {"rel", "src", "dst", "reason"} on the same unordered atom pair, current revisions
    # idempotent per (proposal, principal.run_id): the same verdict again returns the first answer;
    #   a different verdict from the same run → api.Conflict(code="run_reused")
    # → {"state": "pending" | "published" | "rejected", "pending_reason": str | None,
    #    "verdict_id": str, "counter_proposal": str | None}
    # In v1 accept/reject/counter return state "pending", pending_reason "run_incomplete": the reviewer run
    # is still running, so its model is not observed yet. defer returns "pending" with the previous reason.

def link_reconcile(conn, *, since=None) -> dict
    # 1) stale sweep  2) release expired claims  3) apply unapplied verdicts through the gate
    # → {"requeued": int, "hidden": int, "published": int, "rejected": int, "waiting": int}
    # requeued = proposals moved to stale (their atoms' new revisions are already inside the next linker
    #   interval); hidden = published links retired as stale; since is accepted for the runner's call shape
    #   and echoed back; the sweep is always complete

def link_mark_waiting(conn, *, reason: str) -> int
    # reason in {"reviewer_unavailable"}; sets pending_reason on pending proposals that have no unapplied
    # accept/reject/counter verdict and no stronger reason (owner_withdrawn, access_changed); creates no
    # review_item and no task
```

Shared `pending_reason` values (CHECK in 0014): `model_unattested`, `same_model`, `reviewer_unavailable`, `run_incomplete`, `stale_revision`, `owner_withdrawn`, `access_changed`. **`run_incomplete` is new to the shared list.** The linking-agents plan must add it to its §3 list.

**Required change in the linking-agents runner (`run_once`):** call `api.link_reconcile(conn, since=None)` once more **after** `runs.finish(reviewer_run)` (and after `record_evidence`). Without that call, accepted verdicts publish only at the start of the next daily pass. The call is idempotent.

**Run evidence seam owned by this plan:** `linkreview.run_evidence(conn, run_id) -> attest.ModelEvidence | None`. It reads `maintenance_run` (0015): `None` while `state='running'`; for `done`, `ModelEvidence(client, requested_model, observed_model, model_source, evidence_sha256 or "")`; for `failed`/`skipped`, a missing row or a missing table (`to_regclass('maintenance_run') IS NULL`), `ModelEvidence(source="unknown", …)`. The gate imports `amemo.maintenance.attest.independent` (linking-agents Task 1: pure, no I/O). **Ordering dependency:** linking-agents Task 1 lands before Task 4 of this plan. Migration 0015 may add `FOREIGN KEY (proposer_run)`/`(reviewer_run) REFERENCES maintenance_run (id)` with `NOT VALID`. This plan stores plain UUIDs because 0014 precedes 0015.

### 3.2 MCP and HTTP

- MCP tools `amemo_link_propose`, `amemo_link_review_claim`, `amemo_link_review_resolve` are **owned by the linking-agents plan** (its Task 7). They call the functions above with the run principal. This plan adds no MCP tool. Withdraw and restore are person-only, and `/mcp` is always a model (F9).
- HTTP routes added here (Task 8), read and owner operations only:
  - `GET  /api/v1/link-proposals?atom=atm:…&state=…&limit=…` → `{"items": [LinkProposalView]}`. History by rights: pending, published, rejected, stale, withdrawn and retired, with verdicts and published evidence.
  - `POST /api/v1/links/{id}/withdraw` `{reason}`, person only → `{"link", "block", "changeset_id", "proposal": id|null}`
  - `GET  /api/v1/link-blocks?atom=…&active=true|false` → `{"items": [LinkBlockView]}`
  - `POST /api/v1/link-blocks/{id}/restore` `{reason, relink?: bool}`, person only → `{"block", "changeset_id", "link": id|null}`
  - `GET /api/v1/records/{ref}/links` (existing). Every `LinkView` gains `review_class` (`manual|accepted|unknown`) and, for `accepted`, `review: {proposal, rules_version, reason, src: {revision, quote, start, end}, dst: {…}, proposer: {agent, run_id, model}, reviewer: {agent, run_id, model}, published_at}`.

### 3.3 Projection contract for the graph-roles plan (seam IN-1)

The migration creates the view below. It covers active links only.

```sql
CREATE VIEW link_review_class AS
SELECT l.id AS link_id,
       CASE WHEN p.id IS NOT NULL THEN 'accepted'
            WHEN l.agent LIKE 'person:%'
                 AND NOT EXISTS (SELECT 1 FROM import_history h WHERE h.changeset_id = l.changeset_id)
                 THEN 'manual'
            ELSE 'unknown' END AS review_class
  FROM link l
  LEFT JOIN link_proposal p ON p.link_id = l.id AND p.state = 'published'
 WHERE l.retired_at IS NULL;
```

- `accepted`: a machine edge published by the gate on revisions that were current at publication. It stays active only while they are current.
- `manual`: a person wrote it (UI, CLI, `restore relink`), excluding bundle imports.
- `unknown`: legacy machine links (F8), bundle-imported links, anything else.
- Pending, rejected, stale, withdrawn and retired proposals have **no** active `link` row. Graph-roles replaces `recipes._link_review_class(agent)` with a join: `SELECT l.src_atom, l.dst_atom, v.review_class FROM link l JOIN link_review_class v ON v.link_id = l.id WHERE …`. Python helper for the same: `linkreview.review_class(conn, link_ids) -> dict[str, str]`.
- A published link's `link.agent` is the **proposer** run's agent (`model:<client>`). The graph seam, keyed by agent, therefore stays conservative (`unknown`) until the join lands.
- Invalidation: every change that affects the active edge set is an insert or a retirement in `link`. A snapshot key such as `(SELECT max(greatest(created_at, coalesce(retired_at, created_at))) FROM link)` changes on every publish, stale suppression, withdraw and relink.

### 3.4 Skill contract (linking-agents Task 5)

The wording the skills may rely on: the six rel codes; `rules_version` is opaque to the agent and passed through; quotes are exact substrings of the `text` returned by `link_review_claim` (and of `amemo_get` with `revision`); `duplicate` and `owner_withdrawn` answers are final for that pair in this pass; a `stale_revision` conflict means "re-read with amemo_get and propose on the current revision, or skip"; `pending` after resolve is normal and is never retried with a different verdict from the same run.

## 4. State machine

```
link_proposal.state
  pending ──(gate: accept, independent, current, readable, not blocked)──▶ published
  pending ──(gate: accept, but an equal manual/accepted link already active)──▶ redundant
  pending ──(gate: reject | counter, independent)──▶ rejected
  pending ──(an end got a new current revision | end inactive at gate)──▶ stale
  published ──(an end got a new current revision)──▶ stale        [link retired in the same txn]
  published ──(owner withdraw)──▶ withdrawn                        [link retired + link_block]
  published ──(revert of the publication changeset | records.retire_link e.g. bundle import)──▶ retired
pending_reason (only while pending): run_incomplete | model_unattested | same_model | reviewer_unavailable
                                     | owner_withdrawn | access_changed | NULL
link_verdict: immutable row; applied_at/outcome set once by the gate
  outcome: published | rejected | redundant | ignored   (ignored = not independent, or the proposal was already closed)
link_block: active (restored_at NULL) ──(person restore)──▶ restored   (one active block per canonical (rel, src, dst))
```

The DB triggers enforce these transitions (Task 1). Allowed updates: `pending → published|rejected|redundant|stale`, `published → stale|withdrawn|retired`.

## 5. File structure

| File | Status | Responsibility |
|---|---|---|
| `amemo/sql/0014_link_review.sql` | NEW | `link_proposal`, `link_verdict`, `link_block`, triggers, indexes, view `link_review_class` |
| `amemo/linkreview.py` | NEW | Domain logic: `revision_text`, end validation, propose, claim, resolve, gate/publication, stale sweep and hook, withdraw, restore, blocks, `run_evidence`, `review_class`. SQL only; no HTTP. |
| `amemo/records.py` | modify | `insert_link` (returns `(id, created)`) with the owner-block guard; stale hook in `_write_revision`, `decide`, `revert`; proposals locked before links in `revert` and `retire_link` |
| `amemo/api.py` | modify | `Conflict`; `can_read`; `link_propose`, `link_review_claim`, `link_review_resolve`, `link_reconcile`, `link_mark_waiting`; `link_withdraw`, `link_restore`, `link_blocks`, `link_proposals`; `links()` gains `review_class`/`review` |
| `amemo/check/level1.py` | modify | `check_link`: violation `link_withdrawn` for an active block |
| `amemo/schema/amemo_v1.yaml` (+ regenerated `model_v1.py`, `amemo_v1.schema.json`) | modify | CheckCode `link_withdrawn` |
| `amemo/bundle.py` | modify | `_plan_links`: skip blocked links with a warning |
| `amemo/backup.py` | modify | `COUNTED_SINCE` for the new tables |
| `amemo/service/http_v1.py`, `amemo/service/problems.py` | modify | four routes; `LinkReviewError` and `api.Conflict` mapping |
| `docs/api/http-v1.openapi.yaml`, `amemo/service/http-v1.openapi.yaml` | modify | contract for the routes and the `LinkView` fields |
| `tests/link_support.py` | NEW | fixtures: thoughts, ends, fake run principals, fake evidence |
| `tests/test_link_review_sql.py`, `tests/test_link_review.py`, `tests/test_link_review_lifecycle.py`, `tests/test_link_review_service.py` | NEW | tests per task |
| `tests/test_sql_schema.py`, `tests/test_backup_restore.py`, `tests/test_bundle_import.py` | modify | `NOT_ENUM`; restore of a pre-0014 dump; import skips blocked links |

## 6. Concurrency and failure rules (they apply to every task)

- **Lock order:** records (atom/entity rows, ascending id, `records._lock_many`) → `link_proposal` rows (ascending id) → `link` rows → `link_block` rows. Every function that touches more than one of these takes them in this order. A function that knows a proposal id but not its atoms reads the atoms without a lock, locks the records, then locks the proposal `FOR UPDATE` and re-checks. `revert` and `retire_link` lock the affected proposals **before** they update `link` (Task 5).
- **Time:** `at = max(now, records._lock_many(...), row.created_at …)`, after the locks, as in `records.commit`. `link.retired_at` is written as `greatest(at, created_at)`, because of the CHECK `retired_at >= created_at`.
- **Atomicity:** each publication, stale suppression, withdrawal and restore is one `conn.transaction()`. `link_reconcile` applies each verdict in its own transaction, so one failure leaves the others applied and itself unapplied. The next reconcile retries it.
- **Retries:** `link_propose` is idempotent by the dedup key. `link_review_resolve` is idempotent by `UNIQUE (proposal_id, reviewer_run)`. Publication is idempotent because `link_verdict.applied_at` is set in the same transaction as the `link` insert.
- **Connection mode:** all functions require `autocommit=True` (`records._require_autocommit`), as the rest of the write path does.

## 7. Safe commands

- Test DB: `docker compose --profile test up -d --wait db-test` (`postgresql://test:test@localhost:5433/test`). Every test gets its own schema (`tests/conftest.py:113-146`). **Never** point `AMEMO_TEST_DSNS` or `AMEMO_DSN` at the owner's vault, and never run `amemo` commands against it while implementing.
- Work in a worktree (superpowers:using-git-worktrees). Do not commit the pre-existing modified files listed in `git status`. Stage only the files of each task.

---

### Task 1: Migration 0014: proposals, verdicts, blocks, view

**Files:**
- Create: `amemo/sql/0014_link_review.sql`
- Modify: `tests/test_sql_schema.py:31-37` (`NOT_ENUM`)
- Test: `tests/test_link_review_sql.py`

- [x] **Step 1: Write the failing test**

```python
# tests/test_link_review_sql.py
"""0014: proposals, verdicts and owner blocks are append-only with guarded transitions."""
import psycopg
import pytest

from amemo import db, records
from amemo.ids import uuid7
from link_support import PERSON, thoughts


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def _rev(kb, ref):
    return kb.execute("SELECT id FROM atom_current WHERE atom_id = %s", (ref.split(":")[1],)).fetchone()[0]


def _insert(kb, a, b, *, rel="answers", state="pending"):
    pid = uuid7()
    kb.execute(
        "INSERT INTO link_proposal (id, rel, src_atom, dst_atom, src_revision, dst_revision, src_quote, dst_quote, "
        "reason, rules_version, proposer_run, proposer_agent, state, created_at) VALUES "
        "(%s, %s, %s, %s, %s, %s, '{}', '{}', 'r', '2026-12-04', %s, 'model:claude-code', %s, now())",
        (pid, rel, a.split(":")[1], b.split(":")[1], _rev(kb, a), _rev(kb, b), uuid7(), state))
    return pid


def test_migration_creates_tables_and_view(kb):
    names = {r[0] for r in kb.execute("SELECT table_name FROM information_schema.tables "
                                      "WHERE table_schema = current_schema()")}
    assert {"link_proposal", "link_verdict", "link_block", "link_review_class"} <= names


def test_proposal_is_inserted_pending_and_cannot_be_deleted(kb):
    kb.execute("INSERT INTO agent (id) VALUES ('model:claude-code') ON CONFLICT DO NOTHING")
    a, b = thoughts(kb, "Q", "A")
    with pytest.raises(psycopg.errors.RaiseException, match="created pending"):
        _insert(kb, a, b, state="published")
    pid = _insert(kb, a, b)
    with pytest.raises(psycopg.errors.RaiseException, match="cannot be deleted"):
        kb.execute("DELETE FROM link_proposal WHERE id = %s", (pid,))
    with pytest.raises(psycopg.errors.RaiseException):
        kb.execute("TRUNCATE link_proposal CASCADE")


def test_revision_must_belong_to_its_atom(kb):
    kb.execute("INSERT INTO agent (id) VALUES ('model:claude-code') ON CONFLICT DO NOTHING")
    a, b = thoughts(kb, "Q", "A")
    with pytest.raises(psycopg.errors.RaiseException, match="another atom"):
        kb.execute(
            "INSERT INTO link_proposal (id, rel, src_atom, dst_atom, src_revision, dst_revision, src_quote, "
            "dst_quote, reason, rules_version, proposer_run, proposer_agent, state, created_at) VALUES "
            "(%s, 'answers', %s, %s, %s, %s, '{}', '{}', 'r', '2026-12-04', %s, 'model:claude-code', 'pending', "
            "now())", (uuid7(), a.split(":")[1], b.split(":")[1], _rev(kb, b), _rev(kb, a), uuid7()))


def test_symmetric_rel_requires_canonical_order(kb):
    kb.execute("INSERT INTO agent (id) VALUES ('model:claude-code') ON CONFLICT DO NOTHING")
    a, b = thoughts(kb, "X", "Y")
    lo, hi = sorted([a, b], key=lambda r: records.as_uuid(r.split(":")[1]))
    with pytest.raises(psycopg.errors.CheckViolation):
        _insert(kb, hi, lo, rel="contradicts")
    _insert(kb, lo, hi, rel="contradicts")


def test_only_allowed_transitions(kb):
    kb.execute("INSERT INTO agent (id) VALUES ('model:claude-code') ON CONFLICT DO NOTHING")
    a, b = thoughts(kb, "Q", "A")
    pid = _insert(kb, a, b)
    kb.execute("UPDATE link_proposal SET state = 'rejected', decided_at = now() WHERE id = %s", (pid,))
    with pytest.raises(psycopg.errors.RaiseException, match="not allowed"):
        kb.execute("UPDATE link_proposal SET state = 'pending', decided_at = NULL WHERE id = %s", (pid,))
    with pytest.raises(psycopg.errors.RaiseException, match="only its state"):
        kb.execute("UPDATE link_proposal SET reason = 'changed' WHERE id = %s", (pid,))


def test_dedup_key_is_unique(kb):
    kb.execute("INSERT INTO agent (id) VALUES ('model:claude-code') ON CONFLICT DO NOTHING")
    a, b = thoughts(kb, "Q", "A")
    _insert(kb, a, b)
    with pytest.raises(psycopg.errors.UniqueViolation):
        _insert(kb, a, b)


def test_one_active_block_per_relation(kb):
    a, b = thoughts(kb, "Q", "A")
    link = records.commit(kb, [], [{"rel": "answers", "src": b, "dst": a}], agent=PERSON).links[0]
    cs = records.new_changeset(kb, agent=PERSON, reason="t")
    row = ("answers", b.split(":")[1], "atom", a.split(":")[1], "atom", link, "no", PERSON, cs)
    sql = ("INSERT INTO link_block (id, rel, src, src_target, dst, dst_target, link_id, reason, withdrawn_by, "
           "withdrawn_at, withdraw_changeset) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, now(), %s)")
    kb.execute(sql, (uuid7(), *row))
    with pytest.raises(psycopg.errors.UniqueViolation):
        kb.execute(sql, (uuid7(), *row))
```

Create `tests/link_support.py` now (later tasks extend it):

```python
# tests/link_support.py
"""Fixtures for the link review lifecycle: personal thoughts, quote ends, fake run principals and evidence."""
from __future__ import annotations

import uuid
from dataclasses import dataclass

from amemo import records
from amemo.ids import uuid7
from amemo.records import Item

PERSON = "person:ann"
RULES = "2026-12-04"


@dataclass(frozen=True)
class Run:                               # same attributes as maintenance.runs.RunPrincipal
    run_id: uuid.UUID
    role: str
    agent: str
    model: str | None = None
    model_source: str = "unknown"
    requested: str | None = None


def run(role: str, client: str = "claude-code", requested: str | None = None) -> Run:
    return Run(uuid7(), role, f"model:{client}", requested=requested)


def thought(name: str, text: str, kind: str = "fact") -> Item:
    return Item("atom", {"ref": f"@{name}", "kind": kind, "label": {"en": text}})


def thoughts(kb, *texts: str, agent: str = PERSON) -> list[str]:
    written = records.commit(kb, [thought(f"t{i}", t) for i, t in enumerate(texts)], agent=agent)
    return [written.refs[f"@t{i}"] for i in range(len(texts))]


def end(ref: str, text: str, quote: str, revision: int = 1) -> dict:
    start = text.index(quote)
    return {"ref": ref, "revision": revision, "quote": quote, "start": start, "end": start + len(quote)}


def edit(kb, ref: str, text: str, agent: str = PERSON):
    return records.commit(kb, [Item("atom", {"kind": "fact", "label": {"en": text}},
                                    record_id=ref.split(":")[1])], agent=agent).revisions[0]
```

- [x] **Step 2: Run the test to verify it fails**

Run: `python3 -m pytest tests/test_link_review_sql.py -q`
Expected: FAIL. `test_migration_creates_tables_and_view` asserts on missing names, and the other tests fail with `psycopg.errors.UndefinedTable: relation "link_proposal" does not exist`.

- [x] **Step 3: Write the migration**

```sql
-- amemo/sql/0014_link_review.sql
-- Semantic link proposals, independent verdicts and owner withdrawals
-- (docs/superpowers/plans/2026-12-04-amemo-link-review.md). A machine edge becomes a link row only through the
-- review gate; pending, rejected, stale and withdrawn proposals never exist as active links. Compatible with
-- PostgreSQL 16+. Run ids refer to maintenance_run (0015), which adds the foreign keys.

CREATE TABLE link_proposal (
    id              uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    rel             text NOT NULL CHECK (rel IN ('answers', 'refines', 'example_of', 'depends_on', 'contradicts',
                                                 'see_also')),
    src_atom        uuid NOT NULL REFERENCES atom (id),
    dst_atom        uuid NOT NULL REFERENCES atom (id),
    src_revision    uuid NOT NULL REFERENCES atom_revision (id),
    dst_revision    uuid NOT NULL REFERENCES atom_revision (id),
    src_quote       jsonb NOT NULL CHECK (jsonb_typeof(src_quote) = 'object'),   -- {quote, start, end}
    dst_quote       jsonb NOT NULL CHECK (jsonb_typeof(dst_quote) = 'object'),
    reason          text NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
    rules_version   text NOT NULL CHECK (rules_version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
    proposer_run    uuid NOT NULL,
    proposer_agent  text NOT NULL REFERENCES agent (id),
    counter_of      uuid REFERENCES link_proposal (id),
    legacy_link     uuid REFERENCES link (id),               -- an unknown-class link this proposal re-verifies
    state           text NOT NULL CHECK (state IN ('pending', 'published', 'rejected', 'redundant', 'stale',
                                                   'withdrawn', 'retired')),
    pending_reason  text CHECK (pending_reason IN ('model_unattested', 'same_model', 'reviewer_unavailable',
                                                   'run_incomplete', 'stale_revision', 'owner_withdrawn',
                                                   'access_changed')),
    claimed_run     uuid,
    claimed_until   timestamptz,
    link_id         uuid UNIQUE REFERENCES link (id),
    evidence        jsonb CHECK (evidence IS NULL OR jsonb_typeof(evidence) = 'object'),
    created_at      timestamptz NOT NULL,
    decided_at      timestamptz,
    CHECK (src_atom <> dst_atom),
    CHECK (NOT (rel = 'contradicts' OR rel = 'see_also') OR src_atom < dst_atom),
    CHECK ((state = 'pending') = (decided_at IS NULL)),
    CHECK (decided_at IS NULL OR decided_at >= created_at),
    CHECK (pending_reason IS NULL OR state = 'pending'),
    CHECK ((claimed_run IS NULL) = (claimed_until IS NULL)),
    CHECK (claimed_run IS NULL OR state = 'pending'),
    CHECK (NOT (state = 'published' OR state = 'withdrawn' OR state = 'retired') OR link_id IS NOT NULL),
    CHECK (NOT (state = 'pending' OR state = 'rejected' OR state = 'redundant') OR link_id IS NULL),
    CHECK (NOT (state = 'published') OR evidence IS NOT NULL)
);
CREATE UNIQUE INDEX link_proposal_key
    ON link_proposal (rel, src_atom, dst_atom, src_revision, dst_revision, rules_version);
CREATE INDEX link_proposal_pending ON link_proposal (created_at, id) WHERE state = 'pending';
CREATE INDEX link_proposal_src ON link_proposal (src_atom) WHERE state = 'pending' OR state = 'published';
CREATE INDEX link_proposal_dst ON link_proposal (dst_atom) WHERE state = 'pending' OR state = 'published';

CREATE TABLE link_verdict (
    id                uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    proposal_id       uuid NOT NULL REFERENCES link_proposal (id),
    reviewer_run      uuid NOT NULL,
    reviewer_agent    text NOT NULL REFERENCES agent (id),
    verdict           text NOT NULL CHECK (verdict IN ('accept', 'reject', 'defer', 'counter')),
    reason            text NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
    counter_proposal  uuid REFERENCES link_proposal (id),
    outcome           text CHECK (outcome IN ('published', 'rejected', 'redundant', 'ignored')),
    applied_at        timestamptz,
    created_at        timestamptz NOT NULL,
    CHECK ((verdict = 'counter') = (counter_proposal IS NOT NULL)),
    CHECK ((applied_at IS NULL) = (outcome IS NULL)),
    CHECK (NOT (verdict = 'defer') OR applied_at IS NULL),
    UNIQUE (proposal_id, reviewer_run)
);
CREATE INDEX link_verdict_unapplied ON link_verdict (created_at, id) WHERE applied_at IS NULL;

CREATE TABLE link_block (
    id                  uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    rel                 text NOT NULL,
    src                 uuid NOT NULL,
    src_target          text NOT NULL CHECK (src_target = 'atom' OR src_target = 'entity'),
    dst                 uuid NOT NULL,
    dst_target          text NOT NULL CHECK (dst_target = 'atom' OR dst_target = 'entity'),
    link_id             uuid NOT NULL REFERENCES link (id),
    reason              text NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
    withdrawn_by        text NOT NULL REFERENCES agent (id) CHECK (withdrawn_by LIKE 'person:%'),
    withdrawn_at        timestamptz NOT NULL,
    withdraw_changeset  uuid NOT NULL REFERENCES changeset (id),
    restored_by         text REFERENCES agent (id) CHECK (restored_by IS NULL OR restored_by LIKE 'person:%'),
    restored_at         timestamptz,
    restore_reason      text CHECK (restore_reason IS NULL OR length(restore_reason) BETWEEN 1 AND 1000),
    restore_changeset   uuid REFERENCES changeset (id),
    CHECK (src <> dst),
    CHECK ((restored_at IS NULL) = (restored_by IS NULL)),
    CHECK ((restored_at IS NULL) = (restore_reason IS NULL)),
    CHECK ((restored_at IS NULL) = (restore_changeset IS NULL)),
    CHECK (restored_at IS NULL OR restored_at >= withdrawn_at)
);
CREATE UNIQUE INDEX link_block_active ON link_block (rel, src, dst) WHERE restored_at IS NULL;
CREATE INDEX link_block_pair ON link_block (least(src, dst), greatest(src, dst)) WHERE restored_at IS NULL;

CREATE FUNCTION amemo_link_proposal_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'amemo: a link proposal cannot be deleted';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW.state <> 'pending' THEN
            RAISE EXCEPTION 'amemo: a link proposal is created pending, not %', NEW.state;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM atom_revision WHERE id = NEW.src_revision AND atom_id = NEW.src_atom)
           OR NOT EXISTS (SELECT 1 FROM atom_revision WHERE id = NEW.dst_revision AND atom_id = NEW.dst_atom) THEN
            RAISE EXCEPTION 'amemo: a proposal revision belongs to another atom';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'state' - 'pending_reason' - 'claimed_run' - 'claimed_until' - 'link_id' - 'evidence'
        - 'decided_at')
       IS DISTINCT FROM (to_jsonb(OLD) - 'state' - 'pending_reason' - 'claimed_run' - 'claimed_until' - 'link_id'
        - 'evidence' - 'decided_at') THEN
        RAISE EXCEPTION 'amemo: a link proposal changes only its state, claim and publication';
    END IF;
    IF OLD.link_id IS NOT NULL AND NEW.link_id IS DISTINCT FROM OLD.link_id
       OR OLD.evidence IS NOT NULL AND NEW.evidence IS DISTINCT FROM OLD.evidence THEN
        RAISE EXCEPTION 'amemo: the publication of a link proposal is final';
    END IF;
    IF NEW.state <> OLD.state AND NOT (
           (OLD.state = 'pending' AND NEW.state IN ('published', 'rejected', 'redundant', 'stale'))
        OR (OLD.state = 'published' AND NEW.state IN ('stale', 'withdrawn', 'retired'))) THEN
        RAISE EXCEPTION 'amemo: link proposal % → % is not allowed', OLD.state, NEW.state;
    END IF;
    IF NEW.state = OLD.state AND OLD.state <> 'pending' THEN
        RAISE EXCEPTION 'amemo: a decided link proposal does not change';
    END IF;
    RETURN NEW;
END
$$;

CREATE FUNCTION amemo_link_verdict_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'amemo: a link verdict cannot be deleted';
    END IF;
    IF (to_jsonb(NEW) - 'outcome' - 'applied_at') IS DISTINCT FROM (to_jsonb(OLD) - 'outcome' - 'applied_at')
       OR OLD.applied_at IS NOT NULL THEN
        RAISE EXCEPTION 'amemo: a link verdict is applied once and never changes';
    END IF;
    RETURN NEW;
END
$$;

CREATE FUNCTION amemo_link_block_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'amemo: an owner withdrawal cannot be deleted';
    END IF;
    IF (to_jsonb(NEW) - 'restored_by' - 'restored_at' - 'restore_reason' - 'restore_changeset')
       IS DISTINCT FROM (to_jsonb(OLD) - 'restored_by' - 'restored_at' - 'restore_reason' - 'restore_changeset')
       OR OLD.restored_at IS NOT NULL THEN
        RAISE EXCEPTION 'amemo: an owner withdrawal is restored once and never changes';
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER link_proposal_check BEFORE INSERT OR UPDATE OR DELETE ON link_proposal
    FOR EACH ROW EXECUTE FUNCTION amemo_link_proposal_check();
CREATE TRIGGER link_verdict_check BEFORE UPDATE OR DELETE ON link_verdict
    FOR EACH ROW EXECUTE FUNCTION amemo_link_verdict_check();
CREATE TRIGGER link_block_check BEFORE UPDATE OR DELETE ON link_block
    FOR EACH ROW EXECUTE FUNCTION amemo_link_block_check();
CREATE TRIGGER link_proposal_no_truncate BEFORE TRUNCATE ON link_proposal
    FOR EACH STATEMENT EXECUTE FUNCTION amemo_forbid_change();
CREATE TRIGGER link_verdict_no_truncate BEFORE TRUNCATE ON link_verdict
    FOR EACH STATEMENT EXECUTE FUNCTION amemo_forbid_change();
CREATE TRIGGER link_block_no_truncate BEFORE TRUNCATE ON link_block
    FOR EACH STATEMENT EXECUTE FUNCTION amemo_forbid_change();

-- Review class of each active link for graph projections (contract §3.3 of the plan).
CREATE VIEW link_review_class AS
SELECT l.id AS link_id,
       CASE WHEN p.id IS NOT NULL THEN 'accepted'
            WHEN l.agent LIKE 'person:%'
                 AND NOT EXISTS (SELECT 1 FROM import_history h WHERE h.changeset_id = l.changeset_id)
                 THEN 'manual'
            ELSE 'unknown' END AS review_class
  FROM link l
  LEFT JOIN link_proposal p ON p.link_id = l.id AND p.state = 'published'
 WHERE l.retired_at IS NULL;
```

In `tests/test_sql_schema.py`, extend `NOT_ENUM` with a comment:

```python
            ("task", "state"),
            # link review lifecycle (amemo/linkreview.py): service state, not LinkML enums
            ("link_proposal", "rel"), ("link_proposal", "state"), ("link_proposal", "pending_reason"),
            ("link_verdict", "verdict"), ("link_verdict", "outcome")}
```

`link.rel` is already covered by the existing test. If `test_every_check_list_is_known` reports another list, add exactly that pair here.

- [x] **Step 4: Run the tests to verify they pass**

Run: `python3 -m pytest tests/test_link_review_sql.py tests/test_sql_schema.py tests/test_db.py -q`
Expected: all PASS. `test_db.py` covers the migration plan and `rehearse`.

- [x] **Step 5: Commit**

```bash
git add amemo/sql/0014_link_review.sql tests/test_link_review_sql.py tests/link_support.py tests/test_sql_schema.py
git commit -m "feat(db): link proposals, verdicts and owner withdrawals (migration 0014)"
```

### Task 2: Revision text, ends and `link_propose`

**Files:**
- Create: `amemo/linkreview.py`
- Modify: `amemo/api.py` (add `Conflict` next to `class Forbidden` at `:63`; add `can_read`, `link_propose`), `amemo/records.py` (split `_write_link` into `insert_link`)
- Test: `tests/test_link_review.py`

- [x] **Step 1: Write the failing tests**

```python
# tests/test_link_review.py
import threading

import psycopg
import pytest

from amemo import api, db, linkreview
from link_support import PERSON, RULES, edit, end, run, thoughts

Q = "How do I find my place in a book in the evening?"
A = "Left two words on the bookmark. In the evening they found the paragraph."


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def propose(kb, who, a, b, *, rel="answers", qa="two words", qb="find my place", reason="closes the question"):
    return api.link_propose(kb, principal=who, rel=rel, src=end(a, A, qa), dst=end(b, Q, qb),
                            reason=reason, rules_version=RULES)


def test_revision_text_is_label_summary_body_sorted_by_language():
    payload = {"label": {"ru": "б", "en": "a"}, "summary_plain": {"en": "s"}, "body": {"en": "body"}}
    assert linkreview.revision_text(payload) == "a\n\nб\n\ns\n\nbody"


def test_propose_stores_both_revisions_and_quotes(kb):
    b, a = thoughts(kb, Q, A)
    out = propose(kb, run("linker"), a, b)
    assert out["state"] == "pending" and out["warnings"] == []
    row = kb.execute("SELECT rel, src_quote->>'quote', dst_quote->>'quote', state FROM link_proposal "
                     "WHERE id = %s", (out["proposal_id"],)).fetchone()
    assert row == ("answers", "two words", "find my place", "pending")
    assert kb.execute("SELECT count(*) FROM link").fetchone()[0] == 0          # nothing published


def test_quote_must_match_offsets_of_that_revision(kb):
    b, a = thoughts(kb, Q, A)
    bad = {**end(a, A, "two words"), "start": 0}
    with pytest.raises(api.BadRequest, match="src.quote"):
        api.link_propose(kb, principal=run("linker"), rel="answers", src=bad, dst=end(b, Q, "find my place"),
                         reason="r", rules_version=RULES)


def test_private_reason_is_stripped_with_warning_and_private_quote_refused(kb):
    b, a = thoughts(kb, Q, A)
    with pytest.raises(api.BadRequest, match="quote"):
        api.link_propose(kb, principal=run("linker"), rel="answers",
                         src={"ref": a, "revision": 1, "quote": "<private>x</private>", "start": 0, "end": 20},
                         dst=end(b, Q, "find my place"), reason="r", rules_version=RULES)
    out = propose(kb, run("linker"), a, b, reason="closes <private>pin 4711</private> it")
    assert {w["code"] for w in out["warnings"]} == {"private_removed"}
    assert "4711" not in str(kb.execute("SELECT * FROM link_proposal").fetchall())


def test_stale_revision_is_a_conflict_with_the_current_number(kb):
    b, a = thoughts(kb, Q, A)
    edit(kb, a, A + " Worked again.")
    with pytest.raises(api.Conflict) as e:
        propose(kb, run("linker"), a, b)
    assert e.value.code == "stale_revision" and "revision 2" in str(e.value)


def test_role_and_access_are_checked(kb, monkeypatch):
    b, a = thoughts(kb, Q, A)
    with pytest.raises(api.Forbidden):
        propose(kb, run("reviewer"), a, b)
    monkeypatch.setattr(api, "can_read", lambda conn, principal, atom: str(atom) != b.split(":")[1])
    with pytest.raises(api.Forbidden):
        propose(kb, run("linker"), a, b)


def test_identical_proposals_of_two_runs_collapse(kb):
    b, a = thoughts(kb, Q, A)
    first = propose(kb, run("linker"), a, b)
    second = propose(kb, run("linker", client="codex"), a, b)
    assert second == {**first, "state": "duplicate", "link": None, "block": None}
    assert kb.execute("SELECT count(*) FROM link_proposal").fetchone()[0] == 1


def test_symmetric_ends_are_canonical(kb):
    x, y = thoughts(kb, "The sample held ten cycles without failure.", "In the same test it failed at cycle eight.")
    who = run("linker")
    one = api.link_propose(kb, principal=who, rel="contradicts",
                           src=end(x, "The sample held ten cycles without failure.", "held ten cycles"),
                           dst=end(y, "In the same test it failed at cycle eight.", "failed at cycle eight"),
                           reason="incompatible outcomes", rules_version=RULES)
    two = api.link_propose(kb, principal=run("linker", client="codex"), rel="contradicts",
                           src=end(y, "In the same test it failed at cycle eight.", "failed at cycle eight"),
                           dst=end(x, "The sample held ten cycles without failure.", "held ten cycles"),
                           reason="incompatible outcomes", rules_version=RULES)
    assert two["state"] == "duplicate" and two["proposal_id"] == one["proposal_id"]


def test_existing_manual_link_is_a_duplicate_but_unknown_link_can_be_reverified(kb):
    from amemo import records
    b, a = thoughts(kb, Q, A)
    manual = records.commit(kb, [], [{"rel": "answers", "src": a, "dst": b}], agent=PERSON).links[0]
    out = propose(kb, run("linker"), a, b)
    assert out == {"proposal_id": None, "state": "duplicate", "link": str(manual), "block": None, "warnings": []}
    c, d = thoughts(kb, Q, A)
    legacy = records.commit(kb, [], [{"rel": "answers", "src": d, "dst": c}], agent="model:claude-code").links[0]
    out = propose(kb, run("linker"), d, c)
    assert out["state"] == "pending"
    assert kb.execute("SELECT legacy_link FROM link_proposal WHERE id = %s",
                      (out["proposal_id"],)).fetchone()[0] == legacy


def test_rel_outside_policy_and_self_link_are_refused(kb):
    b, a = thoughts(kb, Q, A)
    for rel in ("supersedes", "same_as", "about"):
        with pytest.raises(api.BadRequest, match="rel"):
            propose(kb, run("linker"), a, b, rel=rel)
    with pytest.raises(api.BadRequest, match="itself"):
        api.link_propose(kb, principal=run("linker"), rel="refines", src=end(a, A, "two words"),
                         dst=end(a, A, "paragraph"), reason="r", rules_version=RULES)


def test_concurrent_identical_proposals_make_one_row(kb, dsn):
    b, a = thoughts(kb, Q, A)
    results, barrier = [], threading.Barrier(2)

    def go(client):
        with psycopg.connect(dsn, autocommit=True) as conn:
            barrier.wait()
            results.append(propose(conn, run("linker", client=client), a, b)["state"])
    threads = [threading.Thread(target=go, args=(c,)) for c in ("claude-code", "codex")]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert sorted(results) == ["duplicate", "pending"]
    assert kb.execute("SELECT count(*) FROM link_proposal").fetchone()[0] == 1
```

- [x] **Step 2: Run the tests to verify they fail**

Run: `python3 -m pytest tests/test_link_review.py -q`
Expected: FAIL with `ModuleNotFoundError: No module named 'amemo.linkreview'`.

- [x] **Step 3: Implement**

In `amemo/records.py`, replace `_write_link` (`:510-533`) with `insert_link` plus a thin wrapper. The block guard is added in Task 6.

```python
def insert_link(conn, plan: _LinkPlan, cs: uuid.UUID, agent: str, at: datetime, *, keep_id: bool = False,
                label: str = "") -> tuple[uuid.UUID, bool]:
    """Write the link of the plan, or return the equal active link: (id, created)."""
    payload, rel = plan.payload, plan.payload["rel"]
    existing = _active_link(conn, rel, plan.ends)
    if existing is not None:
        return existing, False
    link_id = _link_id(conn, payload, keep_id, label)
    try:
        with conn.transaction():             # savepoint: a concurrent duplicate does not abort the whole batch
            conn.execute(
                "INSERT INTO link (id, rel, src_atom, src_entity, dst_atom, dst_entity, note, qualifiers, confidence, "
                "changeset_id, agent, created_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                (link_id, rel, plan.src if plan.src_kind == "atom" else None,
                 plan.src if plan.src_kind == "entity" else None, plan.dst if plan.dst_kind == "atom" else None,
                 plan.dst if plan.dst_kind == "entity" else None,
                 Jsonb(payload["note"]) if payload.get("note") else None,
                 Jsonb(payload["qualifiers"]) if payload.get("qualifiers") else None,
                 payload.get("confidence"), cs, agent, at))
    except psycopg.errors.UniqueViolation:
        existing = _active_link(conn, rel, plan.ends)     # a concurrent writer just wrote the same link
        if existing is None:
            raise
        return existing, False
    return link_id, True


def _write_link(conn, plan: _LinkPlan, cs: uuid.UUID, agent: str, at: datetime, keep_id: bool = False,
                label: str = "") -> uuid.UUID:
    return insert_link(conn, plan, cs, agent, at, keep_id=keep_id, label=label)[0]
```

In `amemo/api.py`, after `class Forbidden`:

```python
class Conflict(Exception):
    """409 with a code: the request is valid, but the state of the base does not allow it now
    (stale_revision, inactive, closed, run_reused, not_withdrawn)."""

    def __init__(self, message: str, *, code: str):
        super().__init__(message)
        self.code = code
```

Create `amemo/linkreview.py`:

```python
"""Semantic link proposals and their independent review (plan docs/superpowers/plans/2026-12-04-amemo-link-review.md).

A machine edge becomes a link row only through the gate (apply_verdict): both runs finished, attest.independent
OK, both revisions still current, both atoms readable and active, no owner block. Everything else lives in
link_proposal / link_verdict / link_block (0014) and never in an active link row, so every existing reader of
link stays correct without a filter. Lock order: records → link_proposal → link → link_block.
"""
from __future__ import annotations

import re
import unicodedata
import uuid
from collections.abc import Callable
from datetime import datetime, timedelta, timezone

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from . import private, records
from .ids import uuid7

SEMANTIC = ("answers", "refines", "example_of", "depends_on", "contradicts", "see_also")
ACTIVE = ("draft", "needs_review", "auto_verified", "verified")
TEXT_FIELDS = ("label", "summary_plain", "body")
RULES = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
QUOTE_MAX = 500
REASON_MAX = 1000
LEASE = timedelta(minutes=30)
CLAIM_MAX = 20


class LinkReviewError(ValueError):
    """code: invalid | forbidden | not_found | stale_revision | inactive | closed | run_reused | not_withdrawn."""

    def __init__(self, message: str, *, code: str, **extra):
        super().__init__(message)
        self.code = code
        self.extra = extra


def _now(now: datetime | None = None) -> datetime:
    return now or datetime.now(timezone.utc)


def revision_text(payload: dict) -> str:
    """The text quotes point into: label, summary_plain, body; languages sorted; parts joined by a blank line."""
    parts = []
    for name in TEXT_FIELDS:
        value = payload.get(name) or {}
        if isinstance(value, dict):
            parts += [value[code] for code in sorted(value) if isinstance(value[code], str) and value[code]]
    return "\n\n".join(parts)


def clean(value, where: str, warnings: list[dict], *, limit: int) -> str:
    """private.strip a free-text field; private_removed warning; empty or too long → invalid."""
    if not isinstance(value, str):
        raise LinkReviewError(f"{where}: a string is required", code="invalid")
    stripped = private.strip(value).strip()
    if stripped != value.strip():
        warnings.append({"code": "private_removed", "ref": "", "path": where})
    if not stripped or len(stripped) > limit:
        raise LinkReviewError(f"{where}: 1 to {limit} characters are required (after removing <private>)",
                              code="invalid")
    return stripped


def concept(conn, rel) -> dict:
    if rel not in SEMANTIC:
        raise LinkReviewError(f"rel {rel!r}: one of {', '.join(SEMANTIC)} is required", code="invalid")
    row = conn.execute("SELECT data FROM concept WHERE scheme = 'rel' AND code = %s", (rel,)).fetchone()
    if row is None or "atom>atom" not in (row[0].get("pairs") or []):
        raise LinkReviewError(f"rel {rel!r}: the loaded packs do not allow it between atoms", code="invalid")
    return row[0]


def atom_of(conn, raw, where: str) -> uuid.UUID:
    if not isinstance(raw, dict) or not isinstance(raw.get("ref"), str):
        raise LinkReviewError(f"{where}: {{ref, revision, quote, start, end}} is required", code="invalid")
    target, atom_id = records.resolve(conn, raw["ref"])           # RecordNotFound → 404
    if target != "atom":
        raise LinkReviewError(f"{where}.ref: an atom (atm:) is required", code="invalid")
    return atom_id


def place(conn, atom_id: uuid.UUID, raw: dict, where: str) -> tuple[uuid.UUID, dict]:
    """Verify one end on its revision: it is current and text[start:end] == quote. → (revision id, quote json)."""
    n, start, stop = raw.get("revision"), raw.get("start"), raw.get("end")
    if not all(isinstance(v, int) and not isinstance(v, bool) for v in (n, start, stop)) or n < 1 \
            or not 0 <= start < stop:
        raise LinkReviewError(f"{where}: revision ≥ 1 and 0 ≤ start < end are required", code="invalid")
    quote = raw.get("quote")
    if not isinstance(quote, str) or private.strip(quote) != quote or not quote.strip() or len(quote) > QUOTE_MAX:
        raise LinkReviewError(f"{where}.quote: 1 to {QUOTE_MAX} characters of the revision text, without <private>",
                              code="invalid")
    row = conn.execute(
        "SELECT r.id, r.payload, c.id = r.id, c.n FROM atom_revision r "
        "LEFT JOIN atom_current c ON c.atom_id = r.atom_id WHERE r.atom_id = %s AND r.n = %s",
        (atom_id, n)).fetchone()
    if row is None:
        raise records.RecordNotFound(f"{where}: atm:{atom_id} has no revision {n}")
    revision_id, payload, current, current_n = row
    if not current:
        raise LinkReviewError(f"{where}: atm:{atom_id} revision {n} is not current (current: revision {current_n})",
                              code="stale_revision", current=current_n)
    text = unicodedata.normalize("NFC", revision_text(payload))
    if text[start:stop] != unicodedata.normalize("NFC", quote):
        raise LinkReviewError(f"{where}.quote: not found at {start}..{stop} of revision {n}", code="invalid")
    return revision_id, {"quote": quote, "start": start, "end": stop}


def require_active(conn, atom_ids) -> None:
    bad = conn.execute("SELECT id, status FROM atom WHERE id = ANY(%s) AND NOT status = ANY(%s)",
                       (list(atom_ids), list(ACTIVE))).fetchall()
    if bad:
        raise LinkReviewError(f"atm:{bad[0][0]} is {bad[0][1]}: only active atoms are linked", code="inactive")


def block_for(conn, rel: str, a: uuid.UUID, b: uuid.UUID, *, symmetric: bool, machine: bool) -> uuid.UUID | None:
    """Active owner block that forbids rel between a and b. A machine see_also is blocked by any rel on the pair."""
    ends = [(a, b), (b, a)] if symmetric else [(a, b)]
    for src, dst in ends:
        row = conn.execute("SELECT id FROM link_block WHERE rel = %s AND src = %s AND dst = %s AND restored_at IS NULL",
                           (rel, src, dst)).fetchone()
        if row:
            return row[0]
    if machine and rel == "see_also":
        row = conn.execute("SELECT id FROM link_block WHERE least(src, dst) = least(%s::uuid, %s::uuid) "
                           "AND greatest(src, dst) = greatest(%s::uuid, %s::uuid) AND restored_at IS NULL "
                           "ORDER BY id LIMIT 1", (a, b, a, b)).fetchone()
        if row:
            return row[0]
    return None


def review_class_of(conn, link_id: uuid.UUID) -> str | None:
    row = conn.execute("SELECT review_class FROM link_review_class WHERE link_id = %s", (link_id,)).fetchone()
    return row[0] if row else None


def propose_locked(conn, who, *, rel: str, a: uuid.UUID, b: uuid.UUID, src: dict, dst: dict, reason: str,
                   rules_version: str, at: datetime, counter_of: uuid.UUID | None = None) -> dict:
    """Body of link_propose after the records of a and b are locked (callers: api.link_propose, counter)."""
    data = concept(conn, rel)
    symmetric = bool(data.get("symmetric"))
    if a == b:
        raise LinkReviewError("a link cannot point to itself", code="invalid")
    src_rev, src_q = place(conn, a, src, "src")
    dst_rev, dst_q = place(conn, b, dst, "dst")
    require_active(conn, (a, b))
    if symmetric and b < a:
        a, b, src_rev, dst_rev, src_q, dst_q = b, a, dst_rev, src_rev, dst_q, src_q
    block = block_for(conn, rel, a, b, symmetric=symmetric, machine=True)
    if block is not None:
        return {"proposal_id": None, "state": "owner_withdrawn", "link": None, "block": str(block)}
    legacy = records._active_link(conn, rel, [(a, b)] + ([(b, a)] if symmetric else []))
    if legacy is not None and review_class_of(conn, legacy) != "unknown":
        return {"proposal_id": None, "state": "duplicate", "link": str(legacy), "block": None}
    records._ensure_agent(conn, who.agent)
    row = conn.execute(
        "INSERT INTO link_proposal (id, rel, src_atom, dst_atom, src_revision, dst_revision, src_quote, dst_quote, "
        "reason, rules_version, proposer_run, proposer_agent, counter_of, legacy_link, state, created_at) "
        "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'pending', %s) "
        "ON CONFLICT (rel, src_atom, dst_atom, src_revision, dst_revision, rules_version) DO NOTHING RETURNING id",
        (uuid7(), rel, a, b, src_rev, dst_rev, Jsonb(src_q), Jsonb(dst_q), reason, rules_version, who.run_id,
         who.agent, counter_of, legacy, at)).fetchone()
    if row is not None:
        return {"proposal_id": str(row[0]), "state": "pending", "link": None, "block": None}
    same = conn.execute("SELECT id FROM link_proposal WHERE rel = %s AND src_atom = %s AND dst_atom = %s "
                        "AND src_revision = %s AND dst_revision = %s AND rules_version = %s",
                        (rel, a, b, src_rev, dst_rev, rules_version)).fetchone()
    return {"proposal_id": str(same[0]), "state": "duplicate", "link": None, "block": None}


def lock_atoms(conn, *atom_ids: uuid.UUID) -> datetime:
    return records._lock_many(conn, sorted({("atom", x) for x in atom_ids}, key=lambda pair: pair[1]))
```

In `amemo/api.py`, after the task section:

```python
# --- semantic link review (amemo/linkreview.py) ---

def can_read(conn: psycopg.Connection, principal, atom_id) -> bool:
    """Can principal read the atom? No per-atom ACL yet: every existing atom of the vault is readable."""
    return conn.execute("SELECT 1 FROM atom WHERE id = %s", (atom_id,)).fetchone() is not None


def _run_role(principal, role: str) -> None:
    if getattr(principal, "role", None) != role or getattr(principal, "run_id", None) is None:
        raise Forbidden(f"only a {role} run may do this, not {getattr(principal, 'agent', principal)}")


def _linkreview_call(work):
    try:
        return work()
    except linkreview.LinkReviewError as e:
        if e.code == "invalid":
            raise BadRequest(str(e)) from e
        if e.code == "forbidden":
            raise Forbidden(str(e)) from e
        raise Conflict(str(e), code=e.code) from e


def link_propose(conn: psycopg.Connection, *, principal, rel, src, dst, reason, rules_version) -> dict:
    """Propose a typed edge between two current atom revisions for independent review (plan §3.1)."""
    _run_role(principal, "linker")
    warnings: list[dict] = []

    def work():
        text = linkreview.clean(reason, "reason", warnings, limit=linkreview.REASON_MAX)
        if not isinstance(rules_version, str) or not linkreview.RULES.fullmatch(rules_version):
            raise BadRequest("rules_version: YYYY-MM-DD is required")
        a, b = linkreview.atom_of(conn, src, "src"), linkreview.atom_of(conn, dst, "dst")
        if not (can_read(conn, principal, a) and can_read(conn, principal, b)):
            raise Forbidden("the run cannot read both atoms")
        records._require_autocommit(conn)
        with conn.transaction():
            at = max(datetime.now(timezone.utc), linkreview.lock_atoms(conn, a, b))
            out = linkreview.propose_locked(conn, principal, rel=rel, a=a, b=b, src=src, dst=dst, reason=text,
                                            rules_version=rules_version, at=at)
        return {**out, "warnings": warnings}
    return _linkreview_call(work)
```

Add `linkreview` to the `from . import …` line of `api.py`. If `datetime` and `timezone` are not imported yet, import them from `datetime`. The `a == b` check runs inside `propose_locked`, and `lock_atoms` of a single atom is fine.

- [x] **Step 4: Run the tests to verify they pass**

Run: `python3 -m pytest tests/test_link_review.py tests/test_records.py -q`
Expected: all PASS. `test_records.py` proves the `insert_link` split changed nothing.

- [x] **Step 5: Commit**

```bash
git add amemo/linkreview.py amemo/api.py amemo/records.py tests/test_link_review.py
git commit -m "feat(links): propose an edge between two exact revisions for independent review"
```

### Task 3: Claim and resolve (verdicts are recorded, not applied)

**Files:**
- Modify: `amemo/linkreview.py`, `amemo/api.py`
- Test: `tests/test_link_review.py` (append)

- [x] **Step 1: Write the failing tests**

```python
def test_claim_returns_full_texts_and_skips_own_run_and_same_requested_model(kb, monkeypatch):
    b, a = thoughts(kb, Q, A)
    linker = run("linker", requested="claude-opus-5-5")
    pid = propose(kb, linker, a, b)["proposal_id"]
    requested = {linker.run_id: "claude-opus-5-5"}
    monkeypatch.setattr(linkreview, "requested_model", lambda conn, run_id: requested.get(run_id))
    same = run("reviewer", requested="claude-opus-5-5")
    requested[same.run_id] = "claude-opus-5-5"
    assert api.link_review_claim(kb, principal=same, limit=5) == []
    other = run("reviewer", client="codex", requested="gpt-5.5-codex")
    requested[other.run_id] = "gpt-5.5-codex"
    [item] = api.link_review_claim(kb, principal=other, limit=5)
    assert item["proposal_id"] == pid and item["src"]["text"] == A and item["dst"]["text"] == Q
    assert item["src"]["quote"] == "two words" and item["proposer"] == {"run_id": str(linker.run_id)}
    assert api.link_review_claim(kb, principal=run("reviewer", client="codex"), limit=5) == []   # leased


def test_resolve_records_verdict_and_waits_for_attestation(kb):
    b, a = thoughts(kb, Q, A)
    pid = propose(kb, run("linker"), a, b)["proposal_id"]
    rev = run("reviewer", client="codex")
    out = api.link_review_resolve(kb, pid, principal=rev, verdict="accept", reason="closes the question")
    assert out["state"] == "pending" and out["pending_reason"] == "run_incomplete"
    assert kb.execute("SELECT count(*) FROM link").fetchone()[0] == 0
    again = api.link_review_resolve(kb, pid, principal=rev, verdict="accept", reason="closes the question")
    assert again == out                                                   # retry of the same run is idempotent
    with pytest.raises(api.Conflict) as e:
        api.link_review_resolve(kb, pid, principal=rev, verdict="reject", reason="changed my mind")
    assert e.value.code == "run_reused"


def test_reviewer_cannot_resolve_own_counter_or_propose(kb):
    b, a = thoughts(kb, Q, A)
    pid = propose(kb, run("linker"), a, b)["proposal_id"]
    rev = run("reviewer", client="codex")
    out = api.link_review_resolve(kb, pid, principal=rev, verdict="counter", reason="it refines, not answers",
                                  counter={"rel": "refines", "src": end(a, A, "two words"),
                                           "dst": end(b, Q, "find my place"), "reason": "adds a condition"})
    assert out["counter_proposal"] is not None
    with pytest.raises(api.Forbidden):
        api.link_review_resolve(kb, out["counter_proposal"], principal=rev, verdict="accept", reason="mine")
    with pytest.raises(api.Forbidden):
        propose(kb, rev, a, b)


def test_counter_must_stay_on_the_same_pair(kb):
    b, a, c = thoughts(kb, Q, A, "Another note.")
    pid = propose(kb, run("linker"), a, b)["proposal_id"]
    with pytest.raises(api.BadRequest, match="same pair"):
        api.link_review_resolve(kb, pid, principal=run("reviewer", client="codex"), verdict="counter",
                                reason="other", counter={"rel": "see_also", "src": end(a, A, "two words"),
                                                         "dst": end(c, "Another note.", "Another"), "reason": "x"})


def test_defer_keeps_pending_and_allows_another_reviewer(kb):
    b, a = thoughts(kb, Q, A)
    pid = propose(kb, run("linker"), a, b)["proposal_id"]
    out = api.link_review_resolve(kb, pid, principal=run("reviewer", client="codex"), verdict="defer",
                                  reason="the result is not written yet")
    assert out["state"] == "pending" and out["pending_reason"] is None
    assert api.link_review_claim(kb, principal=run("reviewer", client="gemini"), limit=1)[0]["proposal_id"] == pid
```

- [x] **Step 2: Run the tests to verify they fail**

Run: `python3 -m pytest tests/test_link_review.py -q -k "claim or resolve or counter or defer"`
Expected: FAIL with `AttributeError: module 'amemo.api' has no attribute 'link_review_claim'`.

- [x] **Step 3: Implement**

Append to `amemo/linkreview.py`:

```python
VERDICTS = ("accept", "reject", "defer", "counter")


def requested_model(conn, run_id) -> str | None:
    """Requested exact model of a maintenance run (0015); None without the table or the row. A claim pre-filter
    only: publication decides by the observed models (apply_verdict)."""
    if conn.execute("SELECT to_regclass('maintenance_run')").fetchone()[0] is None:
        return None
    row = conn.execute("SELECT requested_model FROM maintenance_run WHERE id = %s", (run_id,)).fetchone()
    return row[0] if row else None


def _end_view(conn, atom_id, revision_id, quote: dict) -> dict:
    n, payload = conn.execute("SELECT n, payload FROM atom_revision WHERE id = %s", (revision_id,)).fetchone()
    return {"ref": f"atm:{atom_id}", "revision": n, **quote, "text": revision_text(payload)}


def claim(conn, who, *, limit: int, readable: Callable[[uuid.UUID], bool], now=None) -> list[dict]:
    """Lease up to limit pending proposals to a reviewer run (FOR UPDATE SKIP LOCKED: two reviewers never get
    the same one). Skips own-run proposals, already resolved ones, blocked or unreadable ones and proposals whose
    proposer requested the same exact model."""
    at = _now(now)
    mine = requested_model(conn, who.run_id)
    out: list[dict] = []
    with conn.transaction(), conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(
            "SELECT p.* FROM link_proposal p WHERE p.state = 'pending' AND p.proposer_run <> %(run)s "
            "AND (p.claimed_run IS NULL OR p.claimed_until < %(at)s OR p.claimed_run = %(run)s) "
            "AND (p.pending_reason IS NULL OR NOT p.pending_reason = ANY(%(blocked)s)) "
            "AND NOT EXISTS (SELECT 1 FROM link_verdict v WHERE v.proposal_id = p.id AND v.reviewer_run = %(run)s) "
            "ORDER BY p.created_at, p.id FOR UPDATE OF p SKIP LOCKED",
            {"run": who.run_id, "at": at, "blocked": ["owner_withdrawn", "access_changed"]}).fetchall()
        for p in rows:
            if len(out) >= limit:
                break
            if mine is not None and requested_model(conn, p["proposer_run"]) == mine:
                continue
            if not (readable(p["src_atom"]) and readable(p["dst_atom"])):
                continue
            conn.execute("UPDATE link_proposal SET claimed_run = %s, claimed_until = %s WHERE id = %s",
                         (who.run_id, at + LEASE, p["id"]))
            symmetric = p["rel"] in ("contradicts", "see_also")
            out.append({"proposal_id": str(p["id"]), "rel": p["rel"], "symmetric": symmetric,
                        "rules_version": p["rules_version"], "reason": p["reason"],
                        "src": _end_view(conn, p["src_atom"], p["src_revision"], p["src_quote"]),
                        "dst": _end_view(conn, p["dst_atom"], p["dst_revision"], p["dst_quote"]),
                        "proposer": {"run_id": str(p["proposer_run"])},
                        "claimed_until": (at + LEASE).isoformat()})
    return out


def resolve(conn, who, proposal_id: uuid.UUID, *, verdict: str, reason: str, counter: dict | None,
            readable: Callable[[uuid.UUID], bool], warnings: list[dict], now=None) -> dict:
    if verdict not in VERDICTS:
        raise LinkReviewError(f"verdict: one of {', '.join(VERDICTS)} is required", code="invalid")
    head = conn.execute("SELECT src_atom, dst_atom FROM link_proposal WHERE id = %s", (proposal_id,)).fetchone()
    if head is None:
        raise records.RecordNotFound(f"no link proposal {proposal_id}")
    with conn.transaction():
        records._ensure_agent(conn, who.agent)
        at = max(_now(now), lock_atoms(conn, *head))
        p = conn.execute("SELECT state, proposer_run, pending_reason, src_atom, dst_atom FROM link_proposal "
                         "WHERE id = %s FOR UPDATE", (proposal_id,)).fetchone()
        prior = conn.execute("SELECT id, verdict, counter_proposal FROM link_verdict "
                             "WHERE proposal_id = %s AND reviewer_run = %s", (proposal_id, who.run_id)).fetchone()
        if prior is not None:
            if prior[1] != verdict:
                raise LinkReviewError(f"this run already answered {prior[1]} for {proposal_id}", code="run_reused")
            return _resolved(p[0], p[2], prior[0], prior[2], prior[1])
        if p[0] != "pending":
            raise LinkReviewError(f"the proposal {proposal_id} is already {p[0]}", code="closed")
        if p[1] == who.run_id:
            raise LinkReviewError("a run does not review its own proposal", code="forbidden")
        counter_id = None
        if verdict == "counter":
            if not isinstance(counter, dict):
                raise LinkReviewError("counter: {rel, src, dst, reason} is required", code="invalid")
            a, b = atom_of(conn, counter.get("src"), "counter.src"), atom_of(conn, counter.get("dst"), "counter.dst")
            if {a, b} != {p[3], p[4]}:
                raise LinkReviewError("counter: the same pair of atoms is required", code="invalid")
            made = propose_locked(conn, who, rel=counter.get("rel"), a=a, b=b, src=counter["src"],
                                  dst=counter["dst"],
                                  reason=clean(counter.get("reason"), "counter.reason", warnings, limit=REASON_MAX),
                                  rules_version=conn.execute("SELECT rules_version FROM link_proposal WHERE id = %s",
                                                             (proposal_id,)).fetchone()[0],
                                  at=at, counter_of=proposal_id)
            if made["proposal_id"] is None:
                raise LinkReviewError(f"counter: {made['state']}", code="closed", **made)
            counter_id = uuid.UUID(made["proposal_id"])
        vid = uuid7()
        conn.execute("INSERT INTO link_verdict (id, proposal_id, reviewer_run, reviewer_agent, verdict, reason, "
                     "counter_proposal, created_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                     (vid, proposal_id, who.run_id, who.agent, verdict, reason, counter_id, at))
        reason_now = p[2] if verdict == "defer" else "run_incomplete"
        conn.execute("UPDATE link_proposal SET pending_reason = %s, claimed_run = NULL, claimed_until = NULL "
                     "WHERE id = %s", (reason_now, proposal_id))
    return _resolved("pending", reason_now, vid, counter_id, verdict)


def _resolved(state, pending_reason, verdict_id, counter_id, verdict) -> dict:
    return {"state": "pending" if state == "pending" else ("published" if state == "published" else "rejected"),
            "pending_reason": pending_reason if state == "pending" else None, "verdict_id": str(verdict_id),
            "counter_proposal": str(counter_id) if counter_id else None}
```

Two notes on idempotency. A retried `resolve` from the same run returns `_resolved(...)` built from the stored verdict. Its `pending_reason` is the current one, so the first answer and the retry are equal while nothing else changed, which is what the test asserts. A `counter` keeps the original's `rules_version`.

In `amemo/api.py`:

```python
def link_review_claim(conn: psycopg.Connection, *, principal, limit=1) -> list[dict]:
    _run_role(principal, "reviewer")
    limit = _int(limit, "limit", low=1, high=linkreview.CLAIM_MAX, default=1)
    records._require_autocommit(conn)
    return _linkreview_call(lambda: linkreview.claim(conn, principal, limit=limit,
                                                     readable=lambda atom: can_read(conn, principal, atom)))


def link_review_resolve(conn: psycopg.Connection, proposal_id, *, principal, verdict, reason, counter=None) -> dict:
    _run_role(principal, "reviewer")
    warnings: list[dict] = []

    def work():
        pid = _uuid_arg(proposal_id, "proposal")
        text = linkreview.clean(reason, "reason", warnings, limit=linkreview.REASON_MAX)
        records._require_autocommit(conn)
        return {**linkreview.resolve(conn, principal, pid, verdict=verdict, reason=text, counter=counter,
                                     readable=lambda atom: can_read(conn, principal, atom), warnings=warnings),
                "warnings": warnings}
    return _linkreview_call(work)


def _uuid_arg(value, name: str) -> uuid.UUID:
    try:
        return uuid.UUID(str(value))
    except ValueError as e:
        raise BadRequest(f"{name} {value!r}: not a UUID") from e
```

The idempotency test compares `out == again` including `warnings`. Both calls pass the same reason, so the warnings are equal.

- [x] **Step 4: Run the tests to verify they pass**

Run: `python3 -m pytest tests/test_link_review.py -q`
Expected: all PASS.

- [x] **Step 5: Commit**

```bash
git add amemo/linkreview.py amemo/api.py tests/test_link_review.py
git commit -m "feat(links): pair review claim with lease and immutable verdicts"
```

### Task 4: The gate: attested independence and atomic publication

**Depends on:** linking-agents Task 1 (`amemo/maintenance/attest.py`) is merged.

**Files:**
- Modify: `amemo/linkreview.py`, `amemo/api.py`
- Test: `tests/test_link_review_lifecycle.py`

- [x] **Step 1: Write the failing tests**

```python
# tests/test_link_review_lifecycle.py
"""Lifecycle through normal read paths: the gate, staleness, withdrawal, restore, retries and crash recovery."""
import threading

import psycopg
import pytest

from amemo import api, db, linkreview, records
from amemo.maintenance.attest import ModelEvidence
from link_support import PERSON, RULES, edit, end, run, thoughts

Q = "How do I find my place in a book in the evening?"
A = "Left two words on the bookmark. In the evening they found the paragraph."


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


@pytest.fixture
def evidence(monkeypatch):
    """Finished runs and their observed models; a run absent here is still running (run_incomplete)."""
    seen: dict = {}

    def observe(who, model, source="observed"):
        seen[who.run_id] = ModelEvidence(who.agent.split(":")[1], model, model if source == "observed" else None,
                                         source, "0" * 64)
    monkeypatch.setattr(linkreview, "run_evidence", lambda conn, run_id: seen.get(run_id))
    return observe


def proposed(kb, a, b, linker=None):
    linker = linker or run("linker")
    out = api.link_propose(kb, principal=linker, rel="answers", src=end(a, A, "two words"),
                           dst=end(b, Q, "find my place"), reason="closes the question", rules_version=RULES)
    return out["proposal_id"], linker


def accepted(kb, pid, client="codex"):
    rev = run("reviewer", client=client)
    api.link_review_resolve(kb, pid, principal=rev, verdict="accept", reason="the observation closes it")
    return rev


def degree(kb, ref):
    nodes = {n["ref"]: n for n in api.graph(kb, limit="all")["nodes"]}
    return nodes[ref]["degree"]


def test_independent_accept_publishes_once_and_is_visible_everywhere(kb, evidence):
    b, a = thoughts(kb, Q, A)
    pid, linker = proposed(kb, a, b)
    rev = accepted(kb, pid)
    evidence(linker, "claude-opus-5-5")
    evidence(rev, "gpt-5.5-codex")
    out = api.link_reconcile(kb)
    assert out["published"] == 1
    assert api.link_reconcile(kb)["published"] == 0                       # idempotent
    [link] = api.links(kb, a)
    assert link["rel"] == "answers" and link["review_class"] == "accepted"
    assert link["review"]["src"]["quote"] == "two words" and link["review"]["reviewer"]["model"] == "gpt-5.5-codex"
    assert degree(kb, a) == 1 and degree(kb, b) == 1
    assert [e["rel"] for e in api.timeline(kb, b)["links"]] == ["answers"]
    assert kb.execute("SELECT review_class FROM link_review_class").fetchall() == [("accepted",)]


@pytest.mark.parametrize("linker_model, reviewer_model, source, reason", [
    ("claude-opus-5-5", "claude-opus-5-5", "observed", "same_model"),   # other wrapper, same model
    ("claude-opus-5-5", None, "unknown", "model_unattested"),           # unknown model
])
def test_not_independent_waits_without_owner_task(kb, evidence, linker_model, reviewer_model, source, reason):
    b, a = thoughts(kb, Q, A)
    pid, linker = proposed(kb, a, b)
    rev = accepted(kb, pid, client="cowork")
    evidence(linker, linker_model)
    evidence(rev, reviewer_model, source)
    items_before = kb.execute("SELECT count(*) FROM review_item").fetchone()[0]
    out = api.link_reconcile(kb)
    assert out["published"] == 0 and out["waiting"] == 1
    assert kb.execute("SELECT state, pending_reason FROM link_proposal WHERE id = %s", (pid,)).fetchone() == \
        ("pending", reason)
    assert kb.execute("SELECT count(*) FROM link").fetchone()[0] == 0 and degree(kb, a) == 0
    assert kb.execute("SELECT count(*) FROM review_item").fetchone()[0] == items_before
    rev2 = accepted(kb, pid, client="gemini")                             # a later independent reviewer
    evidence(rev2, "gemini-3-pro")
    assert api.link_reconcile(kb)["published"] == 1


def test_running_reviewer_is_run_incomplete(kb, evidence):
    b, a = thoughts(kb, Q, A)
    pid, linker = proposed(kb, a, b)
    accepted(kb, pid)
    evidence(linker, "claude-opus-5-5")                                   # reviewer still running
    assert api.link_reconcile(kb)["waiting"] == 1
    assert kb.execute("SELECT pending_reason FROM link_proposal").fetchone()[0] == "run_incomplete"


def test_independent_reject_closes_and_never_changes_metrics(kb, evidence):
    b, a = thoughts(kb, Q, A)
    pid, linker = proposed(kb, a, b)
    rev = run("reviewer", client="codex")
    api.link_review_resolve(kb, pid, principal=rev, verdict="reject", reason="intention, no result yet")
    evidence(linker, "claude-opus-5-5")
    evidence(rev, "gpt-5.5-codex")
    assert api.link_reconcile(kb)["rejected"] == 1
    assert kb.execute("SELECT state FROM link_proposal").fetchone()[0] == "rejected"
    assert degree(kb, a) == 0


def test_equal_manual_link_written_meanwhile_makes_it_redundant(kb, evidence):
    b, a = thoughts(kb, Q, A)
    pid, linker = proposed(kb, a, b)
    rev = accepted(kb, pid)
    manual = records.commit(kb, [], [{"rel": "answers", "src": a, "dst": b}], agent=PERSON).links[0]
    evidence(linker, "claude-opus-5-5")
    evidence(rev, "gpt-5.5-codex")
    api.link_reconcile(kb)
    assert kb.execute("SELECT state FROM link_proposal").fetchone()[0] == "redundant"
    assert [l["id"] for l in api.links(kb, a)] == [str(manual)]


def test_reverified_legacy_link_is_replaced_in_one_transaction(kb, evidence):
    b, a = thoughts(kb, Q, A)
    legacy = records.commit(kb, [], [{"rel": "answers", "src": a, "dst": b}], agent="model:claude-code").links[0]
    assert api.links(kb, a)[0]["review_class"] == "unknown"
    pid, linker = proposed(kb, a, b)
    rev = accepted(kb, pid)
    evidence(linker, "claude-opus-5-5")
    evidence(rev, "gpt-5.5-codex")
    api.link_reconcile(kb)
    [link] = api.links(kb, a)
    assert link["id"] != str(legacy) and link["review_class"] == "accepted"
    assert kb.execute("SELECT retired_at IS NOT NULL FROM link WHERE id = %s", (legacy,)).fetchone()[0]


def test_crash_inside_publication_leaves_nothing_and_the_retry_publishes(kb, evidence, monkeypatch):
    b, a = thoughts(kb, Q, A)
    pid, linker = proposed(kb, a, b)
    rev = accepted(kb, pid)
    evidence(linker, "claude-opus-5-5")
    evidence(rev, "gpt-5.5-codex")
    real = records.insert_link

    def crash(*args, **kw):
        real(*args, **kw)
        raise RuntimeError("power loss after the insert")
    monkeypatch.setattr(records, "insert_link", crash)
    with pytest.raises(RuntimeError):
        api.link_reconcile(kb)
    assert kb.execute("SELECT count(*) FROM link").fetchone()[0] == 0
    assert kb.execute("SELECT applied_at FROM link_verdict").fetchone()[0] is None
    monkeypatch.setattr(records, "insert_link", real)
    assert api.link_reconcile(kb)["published"] == 1


def test_two_concurrent_reconciles_publish_one_link(kb, evidence, dsn):
    b, a = thoughts(kb, Q, A)
    pid, linker = proposed(kb, a, b)
    rev = accepted(kb, pid)
    evidence(linker, "claude-opus-5-5")
    evidence(rev, "gpt-5.5-codex")
    barrier, results = threading.Barrier(2), []

    def go():
        with psycopg.connect(dsn, autocommit=True) as conn:
            barrier.wait()
            results.append(api.link_reconcile(conn)["published"])
    threads = [threading.Thread(target=go) for _ in range(2)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert sorted(results) == [0, 1]
    assert kb.execute("SELECT count(*) FROM link WHERE retired_at IS NULL").fetchone()[0] == 1
```

The crash test raises from inside `link_reconcile`. That is the intended contract: reconcile re-raises unexpected errors after its per-verdict transaction rolled back. `RuntimeError` is not swallowed, so the runner logs it and the next pass retries.

- [x] **Step 2: Run the tests to verify they fail**

Run: `python3 -m pytest tests/test_link_review_lifecycle.py -q`
Expected: FAIL with `AttributeError: module 'amemo.linkreview' has no attribute 'run_evidence'` (raised by the `evidence` fixture's `monkeypatch.setattr`).

- [x] **Step 3: Implement**

Append to `amemo/linkreview.py`:

```python
from .maintenance import attest            # linking-agents Task 1 (pure)


def run_evidence(conn, run_id) -> "attest.ModelEvidence | None":
    """Observed model of a finished runner-owned run (maintenance_run, 0015). None — the run is still running.
    No table, no row, or a failed/skipped run → source unknown (fail closed: model_unattested)."""
    unknown = attest.ModelEvidence(client="", requested=None, model=None, source="unknown", evidence_sha256="")
    if conn.execute("SELECT to_regclass('maintenance_run')").fetchone()[0] is None:
        return unknown
    row = conn.execute("SELECT state, client, requested_model, observed_model, model_source, evidence_sha256 "
                       "FROM maintenance_run WHERE id = %s", (run_id,)).fetchone()
    if row is None:
        return unknown
    if row[0] == "running":
        return None
    if row[0] != "done":
        return unknown
    return attest.ModelEvidence(client=row[1], requested=row[2], model=row[3], source=row[4],
                                evidence_sha256=row[5] or "")


def _evidence_json(e: "attest.ModelEvidence", run_id, agent) -> dict:
    return {"run_id": str(run_id), "agent": agent, "client": e.client, "model": e.model, "source": e.source,
            "evidence_sha256": e.evidence_sha256}


def apply_verdict(conn, verdict_id: uuid.UUID, *, readable: Callable[[uuid.UUID], bool], now=None) -> str:
    """Apply one verdict through the gate in its own transaction. → published | rejected | redundant | stale |
    waiting | ignored."""
    head = conn.execute("SELECT p.src_atom, p.dst_atom FROM link_verdict v JOIN link_proposal p "
                        "ON p.id = v.proposal_id WHERE v.id = %s", (verdict_id,)).fetchone()
    if head is None:
        return "ignored"
    with conn.transaction(), conn.cursor(row_factory=dict_row) as cur:
        last = lock_atoms(conn, *head)
        v = cur.execute("SELECT * FROM link_verdict WHERE id = %s", (verdict_id,)).fetchone()
        p = cur.execute("SELECT * FROM link_proposal WHERE id = %s FOR UPDATE", (v["proposal_id"],)).fetchone()
        cur.execute("SELECT 1 FROM link_verdict WHERE id = %s FOR UPDATE", (verdict_id,))
        if v["applied_at"] is not None:
            return "ignored"
        at = max(_now(now), last, v["created_at"])

        def applied(outcome: str) -> None:
            conn.execute("UPDATE link_verdict SET outcome = %s, applied_at = %s WHERE id = %s",
                         (outcome, at, verdict_id))

        def waiting(reason: str) -> str:
            conn.execute("UPDATE link_proposal SET pending_reason = %s WHERE id = %s", (reason, p["id"]))
            return "waiting"

        if p["state"] != "pending":
            applied("ignored")
            return "ignored"
        proposer, reviewer = run_evidence(conn, p["proposer_run"]), run_evidence(conn, v["reviewer_run"])
        if proposer is None or reviewer is None:
            return waiting("run_incomplete")
        check = attest.independent(proposer, reviewer)
        if not check.ok:
            applied("ignored")
            return waiting(check.reason)
        if v["verdict"] in ("reject", "counter"):
            conn.execute("UPDATE link_proposal SET state = 'rejected', pending_reason = NULL, claimed_run = NULL, "
                         "claimed_until = NULL, decided_at = %s WHERE id = %s", (at, p["id"]))
            applied("rejected")
            return "rejected"
        current = conn.execute("SELECT (SELECT id FROM atom_current WHERE atom_id = %s), "
                               "(SELECT id FROM atom_current WHERE atom_id = %s)",
                               (p["src_atom"], p["dst_atom"])).fetchone()
        inactive = conn.execute("SELECT 1 FROM atom WHERE id = ANY(%s) AND NOT status = ANY(%s)",
                                ([p["src_atom"], p["dst_atom"]], list(ACTIVE))).fetchone()
        if current != (p["src_revision"], p["dst_revision"]) or inactive:
            _to_stale(conn, p["id"], None, at, None)
            applied("ignored")
            return "stale"
        if not (readable(p["src_atom"]) and readable(p["dst_atom"])):
            return waiting("access_changed")                     # verdict stays unapplied: retried later
        symmetric = p["rel"] in ("contradicts", "see_also")
        if block_for(conn, p["rel"], p["src_atom"], p["dst_atom"], symmetric=symmetric, machine=True):
            return waiting("owner_withdrawn")                    # unapplied: a restore lets it publish
        records._ensure_agent(conn, v["reviewer_agent"])
        cs = records._new_changeset(conn, agent=v["reviewer_agent"], activity=None,
                                    reason=f"link review {p['id']}: published after independent review",
                                    state="approved", check_report=None, at=at)
        if p["legacy_link"] is not None:
            conn.execute("UPDATE link SET retired_at = greatest(%s, created_at), retired_by = %s "
                         "WHERE id = %s AND retired_at IS NULL", (at, cs, p["legacy_link"]))
        plan = records._plan_link(conn, {"rel": p["rel"], "src": f"atm:{p['src_atom']}",
                                         "dst": f"atm:{p['dst_atom']}", "note": {"en": p["reason"]}}, {}, "review")
        link_id, created = records.insert_link(conn, plan, cs, p["proposer_agent"], at)
        if not created:
            conn.execute("UPDATE link_proposal SET state = 'redundant', pending_reason = NULL, claimed_run = NULL, "
                         "claimed_until = NULL, decided_at = %s WHERE id = %s", (at, p["id"]))
            applied("redundant")
            return "redundant"
        snapshot = {"verdict": str(verdict_id),
                    "proposer": _evidence_json(proposer, p["proposer_run"], p["proposer_agent"]),
                    "reviewer": _evidence_json(reviewer, v["reviewer_run"], v["reviewer_agent"])}
        conn.execute("UPDATE link_proposal SET state = 'published', pending_reason = NULL, claimed_run = NULL, "
                     "claimed_until = NULL, link_id = %s, evidence = %s, decided_at = %s WHERE id = %s",
                     (link_id, Jsonb(snapshot), at, p["id"]))
        applied("published")
        return "published"


def _to_stale(conn, proposal_id, link_id, at: datetime, cs) -> None:
    if link_id is not None:
        conn.execute("UPDATE link SET retired_at = greatest(%s, created_at), retired_by = %s "
                     "WHERE id = %s AND retired_at IS NULL", (at, cs, link_id))
    conn.execute("UPDATE link_proposal SET state = 'stale', pending_reason = NULL, claimed_run = NULL, "
                 "claimed_until = NULL, decided_at = greatest(%s, created_at) WHERE id = %s", (at, proposal_id))


def reconcile(conn, *, readable: Callable[[uuid.UUID], bool], now=None) -> dict:
    out = {"requeued": 0, "hidden": 0, "published": 0, "rejected": 0, "waiting": 0}
    swept = sweep_stale(conn, now=now)                                       # Task 5
    out["requeued"], out["hidden"] = swept["requeued"], swept["hidden"]
    conn.execute("UPDATE link_proposal SET claimed_run = NULL, claimed_until = NULL "
                 "WHERE claimed_until < %s", (_now(now),))
    ids = [r[0] for r in conn.execute(
        "SELECT v.id FROM link_verdict v JOIN link_proposal p ON p.id = v.proposal_id WHERE v.applied_at IS NULL "
        "AND v.verdict <> 'defer' AND p.state = 'pending' ORDER BY v.created_at, v.id").fetchall()]
    for verdict_id in ids:
        result = apply_verdict(conn, verdict_id, readable=readable, now=now)
        if result == "stale":
            out["requeued"] += 1
        elif result in out:
            out[result] += 1
    waiting = conn.execute("SELECT count(*) FROM link_proposal WHERE state = 'pending' AND pending_reason = ANY(%s)",
                           (["run_incomplete", "model_unattested", "same_model", "access_changed",
                             "owner_withdrawn"],)).fetchone()[0]
    out["waiting"] = waiting
    return out
```

`apply_verdict` takes its locks in this order: records → proposal row → verdict row. The verdict row is selected `FOR UPDATE` after the proposal, so two reconciles serialise on the proposal and the second one sees `applied_at` set or the proposal decided.

Until Task 5 lands, add a stub so this task's tests run:

```python
def sweep_stale(conn, *, now=None) -> dict:          # replaced in Task 5
    return {"requeued": 0, "hidden": 0}
```

In `amemo/api.py`:

```python
def link_reconcile(conn: psycopg.Connection, *, since=None) -> dict:
    """Sweep stale proposals and links, release expired claims, apply verdicts through the gate (plan §3.1)."""
    records._require_autocommit(conn)
    out = linkreview.reconcile(conn, readable=lambda atom: can_read(conn, None, atom))
    return {**out, "since": since.isoformat() if hasattr(since, "isoformat") else since}
```

Extend `api.links` (`api.py:612-624`) so each item carries `review_class` and, for `accepted`, `review`:

```python
    classes = linkreview.review_class(conn, [row["id"] for row in rows])
    reviews = linkreview.reviews(conn, [row["id"] for row in rows if classes.get(row["id"]) == "accepted"])
    ...
        out.append({..., "review_class": classes.get(row["id"], "unknown"),
                    **({"review": reviews[row["id"]]} if row["id"] in reviews else {})})
```

with, in `linkreview.py`:

```python
def review_class(conn, link_ids) -> dict[str, str]:
    rows = conn.execute("SELECT link_id, review_class FROM link_review_class WHERE link_id = ANY(%s::uuid[])",
                        (list(link_ids),)).fetchall()
    return {str(link_id): cls for link_id, cls in rows}


def reviews(conn, link_ids) -> dict[str, dict]:
    out = {}
    with conn.cursor(row_factory=dict_row) as cur:
        for p in cur.execute(
                "SELECT p.*, l.created_at AS published_at, sr.n AS src_n, dr.n AS dst_n FROM link_proposal p "
                "JOIN link l ON l.id = p.link_id JOIN atom_revision sr ON sr.id = p.src_revision "
                "JOIN atom_revision dr ON dr.id = p.dst_revision WHERE p.link_id = ANY(%s::uuid[])",
                (list(link_ids),)).fetchall():
            ev = p["evidence"]
            out[str(p["link_id"])] = {
                "proposal": str(p["id"]), "rules_version": p["rules_version"], "reason": p["reason"],
                "src": {"revision": p["src_n"], **p["src_quote"]}, "dst": {"revision": p["dst_n"], **p["dst_quote"]},
                "proposer": {k: ev["proposer"][k] for k in ("agent", "run_id", "model")},
                "reviewer": {k: ev["reviewer"][k] for k in ("agent", "run_id", "model")},
                "published_at": p["published_at"].isoformat()}
    return out
```

- [x] **Step 4: Run the tests to verify they pass**

Run: `python3 -m pytest tests/test_link_review_lifecycle.py tests/test_link_review.py tests/test_service_read.py -q`
Expected: all PASS. `test_service_read.py` must stay green. If its `LinkView` contract check fails on the new fields, extend `LinkView` in both OpenAPI files now. Task 8 assumes this was done.

- [x] **Step 5: Commit**

```bash
git add amemo/linkreview.py amemo/api.py tests/test_link_review_lifecycle.py
git commit -m "feat(links): publish a machine edge only after an attested independent review"
```

### Task 5: Stale suppression in the writer's transaction, plus the sweep

**Files:**
- Modify: `amemo/linkreview.py` (`suppress_stale`, `sweep_stale`, `retire_published_by`, `on_link_retired`), `amemo/records.py:387-418, 643-667, 673-754, 757-770`
- Test: `tests/test_link_review_lifecycle.py` (append)

- [x] **Step 1: Write the failing tests**

```python
def published(kb, evidence, a, b):
    pid, linker = proposed(kb, a, b)
    rev = accepted(kb, pid)
    evidence(linker, "claude-opus-5-5")
    evidence(rev, "gpt-5.5-codex")
    assert api.link_reconcile(kb)["published"] == 1
    return pid


def test_editing_an_end_hides_the_edge_in_the_same_transaction(kb, evidence):
    b, a = thoughts(kb, Q, A)
    pid = published(kb, evidence, a, b)
    edit(kb, a, A + " Next week a reference book needed the page number.")
    assert api.links(kb, a) == [] and degree(kb, a) == 0 and degree(kb, b) == 0
    assert api.graph(kb, a)["edges"] == []                                  # neighbourhood
    assert kb.execute("SELECT state FROM link_proposal WHERE id = %s", (pid,)).fetchone()[0] == "stale"
    history = api.link_proposals(kb, atom=a)["items"]
    assert [(p["state"], p["review"]["reason"]) for p in history] == [("stale", "closes the question")]
    assert api.record(kb, a, revision=1)["payload"]["label"]["en"] == A   # the old words stay readable


def test_pending_edit_does_not_stale_until_it_is_accepted(kb, evidence):
    b, a = thoughts(kb, Q, A)
    published(kb, evidence, a, b)
    pending = records.commit(kb, [records.Item("atom", {"kind": "fact", "label": {"en": "edited"}},
                                               record_id=a.split(":")[1], review_state="pending")],
                             agent="model:claude-code").revisions[0]
    assert len(api.links(kb, a)) == 1
    records.decide(kb, "atom", pending.revision_id, True, agent=PERSON)
    assert api.links(kb, a) == []


def test_revert_of_the_publication_retires_and_marks_retired(kb, evidence):
    b, a = thoughts(kb, Q, A)
    pid = published(kb, evidence, a, b)
    cs = kb.execute("SELECT l.changeset_id FROM link l JOIN link_proposal p ON p.link_id = l.id").fetchone()[0]
    records.revert(kb, cs, agent=PERSON)
    assert api.links(kb, a) == []
    assert kb.execute("SELECT state FROM link_proposal WHERE id = %s", (pid,)).fetchone()[0] == "retired"


def test_pending_proposal_on_an_edited_atom_goes_stale_and_is_never_published(kb, evidence):
    b, a = thoughts(kb, Q, A)
    pid, linker = proposed(kb, a, b)
    rev = accepted(kb, pid)
    edit(kb, b, Q + " (paper books)")
    evidence(linker, "claude-opus-5-5")
    evidence(rev, "gpt-5.5-codex")
    out = api.link_reconcile(kb)
    assert out["published"] == 0
    assert kb.execute("SELECT state FROM link_proposal").fetchone()[0] == "stale"


def test_sweep_repairs_a_missed_hook(kb, evidence, monkeypatch):
    b, a = thoughts(kb, Q, A)
    published(kb, evidence, a, b)
    monkeypatch.setattr(linkreview, "suppress_stale", lambda *args, **kw: 0)     # simulate a missed hook
    edit(kb, a, A + " changed")
    assert len(api.links(kb, a)) == 1
    monkeypatch.undo()
    out = api.link_reconcile(kb)
    assert out["hidden"] == 1 and api.links(kb, a) == []


def test_publication_racing_an_edit_never_leaves_a_stale_active_edge(kb, evidence, dsn):
    for i in range(10):
        b, a = thoughts(kb, f"{Q} {i}", f"{A} {i}")
        pid, linker = proposed_text(kb, a, b, i)
        rev = accepted(kb, pid)
        evidence(linker, "claude-opus-5-5")
        evidence(rev, "gpt-5.5-codex")
        barrier = threading.Barrier(2)

        def publish():
            with psycopg.connect(dsn, autocommit=True) as conn:
                barrier.wait()
                api.link_reconcile(conn)

        def change():
            with psycopg.connect(dsn, autocommit=True) as conn:
                barrier.wait()
                edit(conn, a, f"{A} {i} edited")
        threads = [threading.Thread(target=publish), threading.Thread(target=change)]
        [t.start() for t in threads]
        [t.join() for t in threads]
    bad = kb.execute(
        "SELECT count(*) FROM link_proposal p JOIN link l ON l.id = p.link_id AND l.retired_at IS NULL "
        "WHERE p.src_revision <> (SELECT id FROM atom_current WHERE atom_id = p.src_atom) "
        "OR p.dst_revision <> (SELECT id FROM atom_current WHERE atom_id = p.dst_atom)").fetchone()[0]
    assert bad == 0


def proposed_text(kb, a, b, i):
    linker = run("linker")
    out = api.link_propose(kb, principal=linker, rel="answers", src=end(a, f"{A} {i}", "two words"),
                           dst=end(b, f"{Q} {i}", "find my place"), reason="closes", rules_version=RULES)
    return out["proposal_id"], linker
```

`api.link_proposals` is defined in this task (read-only history listing), so the first test can read the history.

- [x] **Step 2: Run the tests to verify they fail**

Run: `python3 -m pytest tests/test_link_review_lifecycle.py -q -k "stale or revert or sweep or racing or pending_edit"`
Expected: FAIL. After `edit`, `api.links(kb, a)` still returns the published edge, so the assertion `== []` fails.

- [x] **Step 3: Implement**

In `amemo/linkreview.py`, replace the `sweep_stale` stub:

```python
STALE_REASON = "link review: an end has a new current revision; the edge waits for a new review"
_STALE_SQL = (
    "SELECT p.id, p.state, p.link_id FROM link_proposal p "
    "LEFT JOIN atom_current s ON s.atom_id = p.src_atom LEFT JOIN atom_current d ON d.atom_id = p.dst_atom "
    "WHERE (p.state = 'pending' OR p.state = 'published') "
    "AND (p.src_revision IS DISTINCT FROM s.id OR p.dst_revision IS DISTINCT FROM d.id) {extra} "
    "ORDER BY p.id FOR UPDATE OF p")


def suppress_stale(conn, atom_id: uuid.UUID, *, agent: str, at: datetime, changeset: uuid.UUID | None = None) -> int:
    """Inside the writer's transaction, after the atom's current revision may have changed (records hooks):
    published edges on an old revision are retired, their proposals and pending ones become stale."""
    rows = conn.execute(_STALE_SQL.format(extra="AND (p.src_atom = %(a)s OR p.dst_atom = %(a)s)"),
                        {"a": atom_id}).fetchall()
    if not rows:
        return 0
    records._ensure_agent(conn, agent)
    cs = changeset or records._new_changeset(conn, agent=agent, activity=None, reason=STALE_REASON,
                                             state="approved", check_report=None, at=at)
    for proposal_id, state, link_id in rows:
        _to_stale(conn, proposal_id, link_id if state == "published" else None, at, cs)
    return len(rows)


def sweep_stale(conn, *, now=None) -> dict:
    """Backstop for suppress_stale (crash, missed hook): one transaction per atom, records locked first."""
    out = {"requeued": 0, "hidden": 0}
    atoms = conn.execute(
        "SELECT DISTINCT x FROM (" + _STALE_SQL.format(extra="").replace(" FOR UPDATE OF p", "") +
        ") q, LATERAL (SELECT src_atom FROM link_proposal WHERE id = q.id "
        "UNION SELECT dst_atom FROM link_proposal WHERE id = q.id) e(x)").fetchall()
    for (atom_id,) in atoms:
        with conn.transaction():
            at = max(_now(now), lock_atoms(conn, atom_id))
            rows = conn.execute(_STALE_SQL.format(extra="AND (p.src_atom = %(a)s OR p.dst_atom = %(a)s)"),
                                {"a": atom_id}).fetchall()
            if rows:
                records._ensure_agent(conn, "model:amemo-link-reconcile")
                cs = records._new_changeset(conn, agent="model:amemo-link-reconcile", activity=None,
                                            reason=STALE_REASON, state="approved", check_report=None, at=at)
                for proposal_id, state, link_id in rows:
                    _to_stale(conn, proposal_id, link_id if state == "published" else None, at, cs)
                    out["requeued"] += 1
                    out["hidden"] += state == "published"
    return out


def retire_published_by(conn, changeset_id: uuid.UUID, *, at: datetime, cs: uuid.UUID) -> int:
    """revert: lock the proposals of links created by changeset_id, then retire the links (lock order)."""
    conn.execute("SELECT id FROM link_proposal WHERE link_id IN (SELECT id FROM link WHERE changeset_id = %s "
                 "AND retired_at IS NULL) ORDER BY id FOR UPDATE", (changeset_id,))
    ids = [r[0] for r in conn.execute("UPDATE link SET retired_at = greatest(%s, created_at), retired_by = %s "
                                      "WHERE changeset_id = %s AND retired_at IS NULL RETURNING id",
                                      (at, cs, changeset_id)).fetchall()]
    on_link_retired(conn, ids, at=at)
    return len(ids)


def on_link_retired(conn, link_ids, *, at: datetime) -> None:
    conn.execute("UPDATE link_proposal SET state = 'retired', decided_at = greatest(%s, created_at) "
                 "WHERE link_id = ANY(%s::uuid[]) AND state = 'published'", (at, list(link_ids)))
```

`_ensure_agent` runs before `_new_changeset` because `changeset.agent` references `agent`.

Hooks in `amemo/records.py`:

```python
# _write_revision, after search.refresh_record (inside the try that labels errors):
        if target == "atom":
            from . import linkreview
            linkreview.suppress_stale(conn, record_id, agent=agent, at=at, changeset=cs)

# decide, after search.refresh_record:
            if target == "atom":
                from . import linkreview
                linkreview.suppress_stale(conn, record_id, agent=agent, at=at)

# revert, in the `for t, record_id in touched:` loop, after review.close_stale:
            if t == "atom":
                linkreview.suppress_stale(conn, record_id, agent=agent, at=at, changeset=new_cs)
# revert, replace the link UPDATE at :752-753:
        out["links"] = linkreview.retire_published_by(conn, cs, at=at, cs=new_cs)

# retire_link: before `SELECT created_at FROM link ... FOR UPDATE`:
        conn.execute("SELECT id FROM link_proposal WHERE link_id = %s FOR UPDATE", (link_id,))
# and after the UPDATE link:
        linkreview.on_link_retired(conn, [link_id], at=at)
```

In `revert`, import `linkreview` next to the existing `from . import review`. `retire_published_by` covers every link of the reverted changeset, so it replaces the old `UPDATE` entirely and keeps the `links` count in the result.

Add the read-only history listing to `amemo/api.py`:

```python
LINK_PROPOSALS_LIMIT = 200


def link_proposals(conn: psycopg.Connection, *, atom=None, state=None, limit=None) -> dict:
    """History of link proposals by rights: every state, newest first, with verdicts and publication evidence."""
    limit = _int(limit, "limit", low=1, high=LINK_PROPOSALS_LIMIT, default=50)
    state = _enum(state, "state", ("pending", "published", "rejected", "redundant", "stale", "withdrawn", "retired"))
    atom_id = records.resolve(conn, _ref(atom, "atom"))[1] if atom not in (None, "") else None
    return {"items": linkreview.history(conn, atom=atom_id, state=state, limit=limit)}
```

and in `linkreview.py`:

```python
def history(conn, *, atom, state, limit: int) -> list[dict]:
    where, params = ["true"], {"limit": limit}
    if atom is not None:
        where.append("(p.src_atom = %(atom)s OR p.dst_atom = %(atom)s)")
        params["atom"] = atom
    if state is not None:
        where.append("p.state = %(state)s")
        params["state"] = state
    out = []
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(
            "SELECT p.*, sr.n AS src_n, dr.n AS dst_n FROM link_proposal p "
            "JOIN atom_revision sr ON sr.id = p.src_revision JOIN atom_revision dr ON dr.id = p.dst_revision "
            f"WHERE {' AND '.join(where)} ORDER BY p.created_at DESC, p.id DESC LIMIT %(limit)s", params).fetchall()
        for p in rows:
            verdicts = cur.execute("SELECT verdict, reason, reviewer_agent, reviewer_run, outcome, created_at "
                                   "FROM link_verdict WHERE proposal_id = %s ORDER BY created_at, id",
                                   (p["id"],)).fetchall()
            out.append({
                "id": str(p["id"]), "rel": p["rel"], "state": p["state"], "pending_reason": p["pending_reason"],
                "src": f"atm:{p['src_atom']}", "dst": f"atm:{p['dst_atom']}",
                "link": str(p["link_id"]) if p["link_id"] else None,
                "review": {"reason": p["reason"], "rules_version": p["rules_version"],
                           "src": {"revision": p["src_n"], **p["src_quote"]},
                           "dst": {"revision": p["dst_n"], **p["dst_quote"]},
                           "proposer": {"agent": p["proposer_agent"], "run_id": str(p["proposer_run"])},
                           "evidence": p["evidence"]},
                "verdicts": [{**{k: v[k] for k in ("verdict", "reason", "outcome")},
                              "reviewer": {"agent": v["reviewer_agent"], "run_id": str(v["reviewer_run"])},
                              "created_at": v["created_at"].isoformat()} for v in verdicts],
                "created_at": p["created_at"].isoformat(),
                "decided_at": p["decided_at"].isoformat() if p["decided_at"] else None})
    return out
```

- [x] **Step 4: Run the tests to verify they pass**

Run: `python3 -m pytest tests/test_link_review_lifecycle.py tests/test_records.py tests/test_revert.py tests/test_recipes_graph.py tests/test_bundle_import.py -q`
Expected: all PASS. `test_revert.py` keeps its `links` counts. `test_bundle_import.py` still retires through `retire_link`.

- [x] **Step 5: Commit**

```bash
git add amemo/linkreview.py amemo/records.py amemo/api.py tests/test_link_review_lifecycle.py
git commit -m "feat(links): a new current revision hides dependent machine edges in the same transaction"
```

### Task 6: Owner withdrawal, guarded restoration, blocks everywhere

> **As built.** Blocks are `link_veto` rows (`withdraw`, `restore` in `amemo/link_review.py`); they stop proposals, the `see_also` bypass and bundle imports (`bundle.py`, `tests/test_bundle_import.py`). The `link_withdrawn` CheckCode was not added: `machine_link_requires_review` (`check/level1.py`) already rejects every machine semantic link in `/submit`, and the policy blocks re-*publication*, so the owner may still write the relation by hand. Restore lifts the veto without relinking; a new proposal and review are needed.

**Files:**
- Modify: `amemo/linkreview.py` (`withdraw`, `restore`, `blocks`), `amemo/records.py` (`insert_link` guard), `amemo/check/level1.py:431-462`, `amemo/schema/amemo_v1.yaml` (CheckCode `link_withdrawn`; regenerate), `amemo/bundle.py:1060-1110`, `amemo/api.py`
- Test: `tests/test_link_review_lifecycle.py` (append), `tests/test_bundle_import.py` (append)

- [x] **Step 1: Write the failing tests**

```python
def test_withdraw_hides_blocks_and_restore_lifts(kb, evidence):
    b, a = thoughts(kb, Q, A)
    pid = published(kb, evidence, a, b)
    link_id = api.links(kb, a)[0]["id"]
    with pytest.raises(api.Forbidden):
        api.link_withdraw(kb, link_id, agent="model:claude-code", reason="no")
    out = api.link_withdraw(kb, link_id, agent=PERSON, reason="not what I meant")
    assert api.links(kb, a) == [] and degree(kb, a) == 0
    assert kb.execute("SELECT state FROM link_proposal WHERE id = %s", (pid,)).fetchone()[0] == "withdrawn"
    # the same relation cannot come back: proposal, see_also bypass, manual write, re-index of both ends
    again = proposed_state(kb, a, b, "answers")
    assert again["state"] == "owner_withdrawn" and again["block"] == out["block"]
    assert proposed_state(kb, a, b, "see_also")["state"] == "owner_withdrawn"
    with pytest.raises(records.RecordError, match="withdrew"):
        records.commit(kb, [], [{"rel": "answers", "src": a, "dst": b}], agent=PERSON)
    from amemo import search
    search.rebuild_search(kb)
    edit(kb, a, A + " (re-indexed)")
    assert kb.execute("SELECT count(*) FROM link_block WHERE restored_at IS NULL").fetchone()[0] == 1
    # guarded restore
    with pytest.raises(api.Forbidden):
        api.link_restore(kb, out["block"], agent="model:claude-code", reason="x")
    restored = api.link_restore(kb, out["block"], agent=PERSON, reason="I was wrong", relink=True)
    with pytest.raises(api.Conflict) as e:
        api.link_restore(kb, out["block"], agent=PERSON, reason="twice")
    assert e.value.code == "not_withdrawn"
    [link] = api.links(kb, a)
    assert link["id"] == restored["link"] and link["review_class"] == "manual"


def proposed_state(kb, a, b, rel):
    text_a = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (a.split(":")[1],)).fetchone()[0]
    n = kb.execute("SELECT n FROM atom_current WHERE atom_id = %s", (a.split(":")[1],)).fetchone()[0]
    return api.link_propose(kb, principal=run("linker"), rel=rel,
                            src=end(a, linkreview.revision_text(text_a), "two words", revision=n),
                            dst=end(b, Q, "find my place"), reason="r", rules_version=RULES)


def test_pending_proposal_waits_while_blocked_and_publishes_after_restore(kb, evidence):
    b, a = thoughts(kb, Q, A)
    manual = records.commit(kb, [], [{"rel": "answers", "src": a, "dst": b}], agent=PERSON).links[0]
    block = api.link_withdraw(kb, str(manual), agent=PERSON, reason="later")["block"]
    pid, linker = proposed(kb, a, b)
    assert pid is None                                                    # refused at propose time
    api.link_restore(kb, block, agent=PERSON, reason="ok now")
    pid, linker = proposed(kb, a, b)
    rev = accepted(kb, pid)
    evidence(linker, "claude-opus-5-5")
    evidence(rev, "gpt-5.5-codex")
    assert api.link_reconcile(kb)["published"] == 1


def test_model_submit_of_a_withdrawn_link_is_rejected_by_the_check(kb, store, docs):
    from amemo import check
    b, a = thoughts(kb, Q, A)
    manual = records.commit(kb, [], [{"rel": "answers", "src": a, "dst": b}], agent=PERSON).links[0]
    api.link_withdraw(kb, str(manual), agent=PERSON, reason="no")
    result = check.submit(kb, store, docs, [check.Proposal("atom", {"kind": "fact", "label": {"en": "x"}})],
                          [{"rel": "answers", "src": a, "dst": b}], agent="model:claude-code")
    assert result.state == "rejected"
    assert "link_withdrawn" in {i["code"] for i in result.report["issues"]}
```

```python
# tests/test_bundle_import.py (append; reuse the module's export/import helpers and fixtures pg, pg2)
def test_import_keeps_an_owner_withdrawn_link_out(pg, pg2, store, store2, tmp_path):
    """A link withdrawn locally by the owner is skipped on import, with a warning, like a locally retired one."""
```

Write its body with the module's existing helpers: export a bundle from `pg` with one active `answers` link, import it into `pg2`, withdraw that link in `pg2` with `api.link_withdraw`, then import the same bundle again. Assert that no active `answers` link exists in `pg2` and that a warning containing `withdrawn locally` is present.

- [x] **Step 2: Run the tests to verify they fail**

Run: `python3 -m pytest tests/test_link_review_lifecycle.py -q -k "withdraw or blocked or submit"`
Expected: FAIL with `AttributeError: module 'amemo.api' has no attribute 'link_withdraw'`.

- [x] **Step 3: Implement**

`amemo/linkreview.py`:

```python
def _canonical(rel: str, src, dst, symmetric: bool):
    return (min(src, dst), max(src, dst)) if symmetric else (src, dst)


def withdraw(conn, agent: str, link_id: uuid.UUID, *, reason: str, now=None) -> dict:
    """Owner withdrawal: retire the link (if still active), close its proposal, block the relation."""
    row = conn.execute("SELECT rel, coalesce(src_atom, src_entity), src_atom IS NOT NULL, "
                       "coalesce(dst_atom, dst_entity), dst_atom IS NOT NULL FROM link WHERE id = %s",
                       (link_id,)).fetchone()
    if row is None:
        raise records.RecordNotFound(f"no link {link_id}")
    rel, src, src_atom, dst, dst_atom = row
    targets = [("atom" if src_atom else "entity", src), ("atom" if dst_atom else "entity", dst)]
    symmetric = bool((conn.execute("SELECT data FROM concept WHERE scheme = 'rel' AND code = %s",
                                   (rel,)).fetchone() or [{}])[0].get("symmetric"))
    with conn.transaction():
        records._ensure_agent(conn, agent)
        last = records._lock_many(conn, sorted(targets, key=lambda pair: pair[1]))
        proposals = [r[0] for r in conn.execute("SELECT id FROM link_proposal WHERE link_id = %s ORDER BY id "
                                                "FOR UPDATE", (link_id,)).fetchall()]
        created, retired = conn.execute("SELECT created_at, retired_at FROM link WHERE id = %s FOR UPDATE",
                                        (link_id,)).fetchone()
        at = max(_now(now), last, created)
        cs = records._new_changeset(conn, agent=agent, activity=None, reason=f"withdraw link: {reason}",
                                    state="approved", check_report=None, at=at)
        if retired is None:
            conn.execute("UPDATE link SET retired_at = %s, retired_by = %s WHERE id = %s", (at, cs, link_id))
        conn.execute("UPDATE link_proposal SET state = 'withdrawn', decided_at = greatest(%s, created_at) "
                     "WHERE link_id = %s AND state = 'published'", (at, link_id))
        a, b = _canonical(rel, src, dst, symmetric)
        a_target = targets[0][0] if a == src else targets[1][0]
        b_target = targets[1][0] if b == dst else targets[0][0]
        block = conn.execute(
            "INSERT INTO link_block (id, rel, src, src_target, dst, dst_target, link_id, reason, withdrawn_by, "
            "withdrawn_at, withdraw_changeset) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) "
            "ON CONFLICT (rel, src, dst) WHERE restored_at IS NULL DO NOTHING RETURNING id",
            (uuid7(), rel, a, a_target, b, b_target, link_id, reason, agent, at, cs)).fetchone()
        if block is None:
            block = conn.execute("SELECT id FROM link_block WHERE rel = %s AND src = %s AND dst = %s "
                                 "AND restored_at IS NULL", (rel, a, b)).fetchone()
        conn.execute(
            "UPDATE link_proposal SET pending_reason = 'owner_withdrawn' WHERE state = 'pending' "
            "AND ((rel = %(rel)s AND src_atom = %(a)s AND dst_atom = %(b)s) OR (rel = 'see_also' "
            "AND least(src_atom, dst_atom) = least(%(a)s::uuid, %(b)s::uuid) "
            "AND greatest(src_atom, dst_atom) = greatest(%(a)s::uuid, %(b)s::uuid)))", {"rel": rel, "a": a, "b": b})
    return {"link": str(link_id), "block": str(block[0]), "changeset_id": str(cs),
            "proposal": str(proposals[0]) if proposals else None}


def restore(conn, agent: str, block_id: uuid.UUID, *, reason: str, relink: bool = False, now=None) -> dict:
    head = conn.execute("SELECT rel, src, src_target, dst, dst_target, link_id FROM link_block WHERE id = %s",
                        (block_id,)).fetchone()
    if head is None:
        raise records.RecordNotFound(f"no owner withdrawal {block_id}")
    rel, src, src_target, dst, dst_target, old_link = head
    with conn.transaction():
        records._ensure_agent(conn, agent)
        last = records._lock_many(conn, sorted([(src_target, src), (dst_target, dst)], key=lambda pair: pair[1]))
        restored, withdrawn_at = conn.execute("SELECT restored_at, withdrawn_at FROM link_block WHERE id = %s "
                                              "FOR UPDATE", (block_id,)).fetchone()
        if restored is not None:
            raise LinkReviewError(f"the withdrawal {block_id} is already restored", code="not_withdrawn")
        at = max(_now(now), last, withdrawn_at)
        cs = records._new_changeset(conn, agent=agent, activity=None, reason=f"restore link: {reason}",
                                    state="approved", check_report=None, at=at)
        conn.execute("UPDATE link_block SET restored_by = %s, restored_at = %s, restore_reason = %s, "
                     "restore_changeset = %s WHERE id = %s", (agent, at, reason, cs, block_id))
        conn.execute("UPDATE link_proposal SET pending_reason = NULL WHERE state = 'pending' "
                     "AND pending_reason = 'owner_withdrawn'")
        new_link = None
        if relink:
            note = conn.execute("SELECT note, src_atom IS NOT NULL, dst_atom IS NOT NULL FROM link WHERE id = %s",
                                (old_link,)).fetchone()
            prefix = {"atom": "atm", "entity": "ent"}
            payload = {"rel": rel, "src": f"{prefix[src_target]}:{src}", "dst": f"{prefix[dst_target]}:{dst}",
                       **({"note": note[0]} if note[0] else {})}
            new_link, _ = records.insert_link(conn, records._plan_link(conn, payload, {}, "relink"), cs, agent, at)
    return {"block": str(block_id), "changeset_id": str(cs), "link": str(new_link) if new_link else None}


def blocks(conn, *, atom=None, active=True) -> list[dict]:
    where = ["restored_at IS NULL" if active else "restored_at IS NOT NULL"]
    params: dict = {}
    if atom is not None:
        where.append("(src = %(atom)s OR dst = %(atom)s)")
        params["atom"] = atom
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(f"SELECT * FROM link_block WHERE {' AND '.join(where)} ORDER BY withdrawn_at DESC, id",
                           params).fetchall()
    prefix = {"atom": "atm", "entity": "ent"}
    return [{"id": str(r["id"]), "rel": r["rel"], "src": f"{prefix[r['src_target']]}:{r['src']}",
             "dst": f"{prefix[r['dst_target']]}:{r['dst']}", "link": str(r["link_id"]), "reason": r["reason"],
             "withdrawn_by": r["withdrawn_by"], "withdrawn_at": r["withdrawn_at"].isoformat(),
             "restored_by": r["restored_by"],
             "restored_at": r["restored_at"].isoformat() if r["restored_at"] else None} for r in rows]
```

Restore clears every `owner_withdrawn` reason. A proposal still blocked by **another** active block gets the reason back at its next gate pass, which re-checks `block_for`. This is simpler than computing which proposals one block covered. The restore test covers the single-block case.

The guard in `records.insert_link`, before `_active_link`:

```python
    from . import linkreview
    blocked = linkreview.block_for(conn, rel, plan.src, plan.dst, symmetric=len(plan.ends) == 2,
                                   machine=agent.startswith("model:"))
    if blocked is not None:
        raise RecordError(f"{label}: the owner withdrew the link {rel} {plan.src} → {plan.dst} "
                          f"(withdrawal {blocked}); restore it first")
```

`plan.src`/`plan.dst` are strings and `block_for` compares them as `uuid`. Pass `uuid.UUID(plan.src)`. `restore(relink=True)` runs after the block row is updated in the same transaction, so the guard no longer sees it.

`amemo/check/level1.py`, at the end of `check_link` before `return _Link(...)`:

```python
        if src.identity[0] == "record" and dst.identity[0] == "record":
            from .. import linkreview
            blocked = linkreview.block_for(self.conn, rel, src.identity[1], dst.identity[1],
                                           symmetric=bool(concept.get("symmetric")),
                                           machine=bool(self.agent and self.agent.startswith("model:")))
            if blocked is not None:
                self.add("violation", "link_withdrawn", label,
                         f"The owner withdrew the link {rel} between these records; it is not written again "
                         f"until the owner restores it.", rel=rel, block=str(blocked))
```

Check the real attribute names on `_Node` and the checker (`identity`, `self.conn`, `self.agent`) against `level1.py` before typing. Adapt the two names if they differ, and keep the logic.

`amemo/schema/amemo_v1.yaml`: add `link_withdrawn` to the CheckCode enum next to `link_pair`, with `label_en: "link withdrawn by the owner"`. Then run `python3 tools/gen_schema.py` and commit the regenerated `amemo/model_v1.py` and `amemo/schema/amemo_v1.schema.json`.

`amemo/bundle.py` `_plan_links`: before `create.append(...)` for a new active link:

```python
            if linkreview.block_for(conn, rel, uuid.UUID(str(src)), uuid.UUID(str(dst)), symmetric=symmetric,
                                    machine=False):
                warnings.append(f"{where}: withdrawn locally by the owner — it stays withdrawn")
                continue
```

`amemo/api.py`:

```python
def link_withdraw(conn: psycopg.Connection, link_id, *, agent: str, reason) -> dict:
    """Owner withdrawal of any link (UI «Убрать связь»): retired now, blocked until restored."""
    if not isinstance(agent, str) or not agent.startswith("person:"):
        raise Forbidden(f"only a person (person:) withdraws a link, not {agent}")
    warnings: list[dict] = []
    records._require_autocommit(conn)
    return _linkreview_call(lambda: linkreview.withdraw(
        conn, agent, _uuid_arg(link_id, "link"),
        reason=linkreview.clean(reason, "reason", warnings, limit=linkreview.REASON_MAX)))


def link_restore(conn: psycopg.Connection, block_id, *, agent: str, reason, relink=False) -> dict:
    if not isinstance(agent, str) or not agent.startswith("person:"):
        raise Forbidden(f"only a person (person:) restores a withdrawn link, not {agent}")
    warnings: list[dict] = []
    records._require_autocommit(conn)
    return _linkreview_call(lambda: linkreview.restore(
        conn, agent, _uuid_arg(block_id, "block"),
        reason=linkreview.clean(reason, "reason", warnings, limit=linkreview.REASON_MAX),
        relink=_bool(relink, "relink", default=False)))


def link_blocks(conn: psycopg.Connection, *, atom=None, active=None) -> dict:
    atom_id = records.resolve(conn, _ref(atom, "atom"))[1] if atom not in (None, "") else None
    return {"items": linkreview.blocks(conn, atom=atom_id, active=_bool(active, "active", default=True))}
```

- [x] **Step 4: Run the tests to verify they pass**

Run: `python3 -m pytest tests/test_link_review_lifecycle.py tests/test_check_level1.py tests/test_v1_generated.py tests/test_bundle_import.py tests/test_records.py -q`
Expected: all PASS.

- [x] **Step 5: Commit**

```bash
git add amemo/linkreview.py amemo/records.py amemo/check/level1.py amemo/schema/amemo_v1.yaml amemo/model_v1.py \
        amemo/schema/amemo_v1.schema.json amemo/bundle.py amemo/api.py tests/test_link_review_lifecycle.py \
        tests/test_bundle_import.py
git commit -m "feat(links): owner withdrawal blocks republication until an explicit restore"
```

### Task 7: Waiting without an owner queue

**Files:**
- Modify: `amemo/api.py` (`link_mark_waiting`)
- Test: `tests/test_link_review_lifecycle.py` (append)

- [x] **Step 1: Write the failing test**

```python
def test_unavailable_reviewer_marks_waiting_and_creates_no_owner_work(kb, evidence):
    b, a = thoughts(kb, Q, A)
    pid, _ = proposed(kb, a, b)
    before = (kb.execute("SELECT count(*) FROM review_item").fetchone()[0],
              kb.execute("SELECT count(*) FROM task").fetchone()[0])
    assert api.link_mark_waiting(kb, reason="reviewer_unavailable") == 1
    assert api.link_mark_waiting(kb, reason="reviewer_unavailable") == 1        # idempotent, still one
    assert kb.execute("SELECT pending_reason FROM link_proposal").fetchone()[0] == "reviewer_unavailable"
    assert (kb.execute("SELECT count(*) FROM review_item").fetchone()[0],
            kb.execute("SELECT count(*) FROM task").fetchone()[0]) == before
    with pytest.raises(api.BadRequest):
        api.link_mark_waiting(kb, reason="owner_withdrawn")
    rev = accepted(kb, pid)                                   # an unapplied verdict is not "waiting for a reviewer"
    assert kb.execute("SELECT pending_reason FROM link_proposal").fetchone()[0] == "run_incomplete"
    assert api.link_mark_waiting(kb, reason="reviewer_unavailable") == 0
```

- [x] **Step 2: Run the test to verify it fails**

Run: `python3 -m pytest tests/test_link_review_lifecycle.py::test_unavailable_reviewer_marks_waiting_and_creates_no_owner_work -q`
Expected: FAIL with `AttributeError: module 'amemo.api' has no attribute 'link_mark_waiting'`.

- [x] **Step 3: Implement**

```python
WAITING_REASONS = ("reviewer_unavailable",)


def link_mark_waiting(conn: psycopg.Connection, *, reason) -> int:
    """Mark pending proposals as waiting for a reviewer; never creates owner work (no review_item, no task)."""
    reason = _enum(reason, "reason", WAITING_REASONS)
    if reason is None:
        raise BadRequest(f"reason: one of {', '.join(WAITING_REASONS)} is required")
    return conn.execute(
        "UPDATE link_proposal p SET pending_reason = %s WHERE p.state = 'pending' "
        "AND (p.pending_reason IS NULL OR p.pending_reason = %s) "
        "AND NOT EXISTS (SELECT 1 FROM link_verdict v WHERE v.proposal_id = p.id AND v.applied_at IS NULL "
        "AND v.verdict <> 'defer')", (reason, reason)).rowcount
```

- [x] **Step 4: Run the test to verify it passes**

Run: `python3 -m pytest tests/test_link_review_lifecycle.py -q`
Expected: all PASS.

- [x] **Step 5: Commit**

```bash
git add amemo/api.py tests/test_link_review_lifecycle.py
git commit -m "feat(links): mark proposals waiting for a reviewer without owner work"
```

### Task 8: HTTP routes, problems and the OpenAPI contract

**Files:**
- Modify: `amemo/service/http_v1.py:753-801` (routes) and handlers, `amemo/service/problems.py` (map `api.Conflict`, `linkreview.LinkReviewError`), `docs/api/http-v1.openapi.yaml`, `amemo/service/http-v1.openapi.yaml`
- Test: `tests/test_link_review_service.py`

- [x] **Step 1: Write the failing test**

```python
# tests/test_link_review_service.py
"""HTTP v1: owner withdrawal and restore are person-only; history and LinkView follow the contract."""
import contract
import pytest

from amemo import records
from link_support import PERSON, thoughts

V1 = "/api/v1"


@pytest.fixture
def person(serve, pg):
    from amemo import db
    db.prepare(pg)
    client = serve()
    assert client.get(f"{V1}/session", headers={"Sec-Fetch-Site": "same-origin"}).json()["agent"].startswith("person:")
    return client


def test_withdraw_restore_and_blocks_over_http(person, serve, pg):
    agent = person.get(f"{V1}/session").json()["agent"]
    a, b = thoughts(pg, "Q?", "A.", agent=agent)
    link = records.commit(pg, [], [{"rel": "answers", "src": a, "dst": b}], agent=agent).links[0]
    model = serve()                                                # no cookie: the model agent
    assert model.post(f"{V1}/links/{link}/withdraw", json={"reason": "x"}).status_code == 403
    out = contract.check(person.post(f"{V1}/links/{link}/withdraw", json={"reason": "not this"}),
                         "/links/{id}/withdraw", "post")
    blocks = contract.check(person.get(f"{V1}/link-blocks", params={"atom": a}), "/link-blocks")
    assert [x["id"] for x in blocks["items"]] == [out["block"]]
    links = contract.check(person.get(f"{V1}/records/{a}/links"), "/records/{ref}/links")
    assert links == []
    again = person.post(f"{V1}/link-blocks/{out['block']}/restore", json={"reason": "ok", "relink": True})
    restored = contract.check(again, "/link-blocks/{id}/restore", "post")
    assert restored["link"]
    second = person.post(f"{V1}/link-blocks/{out['block']}/restore", json={"reason": "ok"})
    assert second.status_code == 409 and second.json()["code"] == "not_withdrawn"
    [view] = contract.check(person.get(f"{V1}/records/{a}/links"), "/records/{ref}/links")
    assert view["review_class"] == "manual"


def test_link_proposals_history_route(person, pg):
    body = contract.check(person.get(f"{V1}/link-proposals"), "/link-proposals")
    assert body == {"items": []}
```

- [x] **Step 2: Run the test to verify it fails**

Run: `python3 -m pytest tests/test_link_review_service.py tests/test_service_contract.py -q`
Expected: FAIL. `/links/{id}/withdraw` returns 404, and `contract.check` raises on the unknown path.

- [x] **Step 3: Implement**

Handlers in `amemo/service/http_v1.py`, following `resolve_review_item`:

```python
async def get_link_proposals(request: Request) -> JSONResponse:
    q = request.query_params
    return JSONResponse(await _call(request, lambda conn: api.link_proposals(
        conn, atom=q.get("atom"), state=q.get("state"), limit=q.get("limit"))))


async def withdraw_link(request: Request) -> JSONResponse:
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.link_withdraw(
        conn, request.path_params["id"], agent=request.state.agent, reason=body.get("reason"))))


async def get_link_blocks(request: Request) -> JSONResponse:
    q = request.query_params
    return JSONResponse(await _call(request, lambda conn: api.link_blocks(
        conn, atom=q.get("atom"), active=q.get("active"))))


async def restore_link_block(request: Request) -> JSONResponse:
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.link_restore(
        conn, request.path_params["id"], agent=request.state.agent, reason=body.get("reason"),
        relink=body.get("relink", False))))
```

Routes, in the list next to `/review/…`:

```python
    Route(f"{API}/link-proposals", get_link_proposals, methods=["GET"]),
    Route(f"{API}/links/{{id}}/withdraw", withdraw_link, methods=["POST"]),
    Route(f"{API}/link-blocks", get_link_blocks, methods=["GET"]),
    Route(f"{API}/link-blocks/{{id}}/restore", restore_link_block, methods=["POST"]),
```

`_call` must treat these POSTs as writes, as it does for the others. Read-only tokens are already refused by `Guard` for every write method (`session.py:178`).

`amemo/service/problems.py`, before the generic `BadRequest`/`ValueError` branch:

```python
    if isinstance(exc, api.Conflict):
        return Problem(409, exc.code, message)
```

Add titles to the `TITLES` table: `"stale_revision": "The revision is no longer current"`, `"inactive": "The record is not active"`, `"closed": "Already decided"`, `"run_reused": "This run already answered"`, `"not_withdrawn": "Not withdrawn"`. Keep `Conflict` above the `ValueError` fallback; `Conflict` is not a `ValueError`, so ordering matters only for readability.

OpenAPI, in both files and identical. Under `paths`, add the four operations: `operationId` `listLinkProposals`, `withdrawLink`, `listLinkBlocks`, `restoreLinkBlock`. Request bodies are `{reason: string (1..1000), relink?: boolean}`. Responses are 200 JSON, plus 403 and 409 `Problem`. Under `components.schemas`, add `LinkProposalView`, `LinkBlockView`, `LinkReview` (the `review` object of §3.2) and add to `LinkView` the property `review_class: {type: string, enum: [manual, accepted, unknown]}` (required) and the optional `review: {$ref: '#/components/schemas/LinkReview'}`. Copy the shapes from the dicts built in `linkreview.history`, `linkreview.blocks` and `linkreview.reviews`. Every key there is a property, and nullable keys are `nullable: true`.

- [x] **Step 4: Run the tests to verify they pass**

Run: `python3 -m pytest tests/test_link_review_service.py tests/test_service_contract.py tests/test_service_read.py tests/test_service_write.py -q`
Expected: all PASS. In `test_service_write.py::write_requests`, add the two new POST routes to the read-only-token refusal list **on purpose**, so a read-only token is shown to get 403 for them.

- [x] **Step 5: Commit**

```bash
git add amemo/service/http_v1.py amemo/service/problems.py docs/api/http-v1.openapi.yaml \
        amemo/service/http-v1.openapi.yaml tests/test_link_review_service.py tests/test_service_write.py
git commit -m "feat(service): owner withdrawal, restore and link review history over HTTP v1"
```

### Task 9: Backup, restore and migration behaviour

**Files:**
- Modify: `amemo/backup.py:62-64, 299-306`
- Test: `tests/test_backup_restore.py` (append), `tests/test_link_review_lifecycle.py` (append)

- [x] **Step 1: Write the failing tests**

```python
# tests/test_backup_restore.py (append; uses the module's pgdb-based helpers)
def test_counts_include_link_review_tables_only_after_0014(pgdb, tmp_path):
    """A pre-0014 base has no link review tables: its manifest and its restore compare equal."""
```

Write the body with the existing helpers of `tests/test_backup_restore.py`:

1. Prepare a DB, then insert a row in `schema_migrations` lookups: call `backup._facts(conn)` and assert that `"link_proposal" in facts["counts"]`.
2. Monkeypatch `backup._applied_names` (introduced below) to return the names without `0014_link_review.sql`, and assert that `"link_proposal" not in facts["counts"]`.
3. Run the full `create` → `restore` round trip on a base with one published proposal, one withdrawn block and a stale proposal. After restore, assert equal counts in the manifest and the DB, the same `link_review_class` rows, the same `link_block` rows, and that `api.links` shows the same edges.

```python
# tests/test_link_review_lifecycle.py (append)
def test_rebuild_projections_and_search_keep_the_edge_set(kb, evidence):
    from amemo import search
    b, a = thoughts(kb, Q, A)
    published(kb, evidence, a, b)
    before = sorted((l["rel"], l["direction"]) for l in api.links(kb, a))
    records.rebuild_projections(kb)
    search.rebuild_search(kb)
    assert sorted((l["rel"], l["direction"]) for l in api.links(kb, a)) == before
    assert api.link_reconcile(kb) == {**api.link_reconcile(kb)}                  # stable after rebuild
```

- [x] **Step 2: Run the tests to verify they fail**

Run: `python3 -m pytest tests/test_backup_restore.py -q -k link_review`
Expected: FAIL with `AttributeError: module 'amemo.backup' has no attribute '_applied_names'`.

- [x] **Step 3: Implement** in `amemo/backup.py`:

```python
# tables counted only once their migration is applied: older manifests and restores compare equal (F11)
COUNTED_SINCE = {"0014_link_review.sql": ("link_proposal", "link_verdict", "link_block")}


def _applied_names(conn: psycopg.Connection) -> set[str]:
    return {name for (name,) in conn.execute("SELECT name FROM schema_migrations")}


def _counted(conn: psycopg.Connection) -> tuple[str, ...]:
    applied = _applied_names(conn)
    return COUNTED + tuple(t for name, tables in COUNTED_SINCE.items() if name in applied for t in tables)
```

and in `_facts` replace `for table in COUNTED` with `for table in _counted(conn)`.

Migration behaviour to state in `docs/api/README.md` (Task 10): `0014` creates empty tables and a view, with no backfill. Legacy links are classified by the view (`unknown` or `manual`) and keep their visibility. `db.rehearse` covers the migration (`tests/test_db.py`). A pre-0014 backup restores unchanged, and the next service start migrates it. Bundles carry links, not proposals: an imported link is `unknown` in the target base, and owner blocks of the target base win (Task 6).

- [x] **Step 4: Run the tests to verify they pass**

Run: `python3 -m pytest tests/test_backup_restore.py tests/test_backup.py tests/test_link_review_lifecycle.py -q`
Expected: all PASS. The restore tests need the PostgreSQL 18 client (`AMEMO_PG_BIN`); without it they are skipped exactly as today. Report a skip as a skip.

- [x] **Step 5: Commit**

```bash
git add amemo/backup.py tests/test_backup_restore.py tests/test_link_review_lifecycle.py
git commit -m "fix(backup): count link review tables only on bases that have them"
```

### Task 10: Spec acceptance pass, docs, index refresh

**Files:**
- Modify: `docs/api/README.md` (link review section: states, reasons, routes, migration notes), `tests/test_link_review_lifecycle.py` (acceptance test)

- [x] **Step 1: Write the acceptance test** (spec «Приёмка» §3: lifecycle)

```python
def test_lifecycle_acceptance_original_words_author_and_exact_search_survive(kb, evidence):
    from amemo import search as search_
    b, a = thoughts(kb, Q, A)
    pid = published(kb, evidence, a, b)                       # accepted edge visible once
    assert len(api.links(kb, a)) == 1 and degree(kb, a) == 1
    p2, l2 = proposed_text_pending(kb)                        # pending, rejected: no metric change
    link_id = api.links(kb, a)[0]["id"]
    api.link_withdraw(kb, link_id, agent=PERSON, reason="no")
    assert degree(kb, a) == 0
    hits = api.search(kb, "two words on the bookmark", agent=PERSON)
    assert a in {item["ref"] for item in hits["items"]}       # exact search of the original thought
    first = kb.execute("SELECT cs.agent, r.payload FROM atom_revision r JOIN changeset cs ON cs.id = r.changeset_id "
                       "WHERE r.atom_id = %s AND r.n = 1", (a.split(":")[1],)).fetchone()
    assert first == (PERSON, {"kind": "fact", "label": {"en": A}}) or first[0] == PERSON
    assert api.record(kb, a)["ref"] == a                      # permanent address


def proposed_text_pending(kb):
    c, d = thoughts(kb, "Another question?", "Another remark.")
    linker = run("linker")
    out = api.link_propose(kb, principal=linker, rel="see_also", src=end(d, "Another remark.", "remark"),
                           dst=end(c, "Another question?", "question"), reason="weak", rules_version=RULES)
    return out["proposal_id"], linker
```

Check the `api.search` result shape (`items[].ref`) against `api._search_result` before running. If the key differs, keep the intent: the original atom is among the results.

- [x] **Step 2: Run the whole link suite and the affected suites**

Run:

```bash
python3 -m pytest tests/test_link_review_sql.py tests/test_link_review.py tests/test_link_review_lifecycle.py \
  tests/test_link_review_service.py tests/test_records.py tests/test_revert.py tests/test_recipes_graph.py \
  tests/test_service_read.py tests/test_service_write.py tests/test_service_contract.py tests/test_sql_schema.py \
  tests/test_check_level1.py tests/test_bundle_import.py tests/test_backup.py tests/test_backup_restore.py \
  tests/test_v1_generated.py tests/test_db.py -q
```

Expected: all PASS (backup restore may report skips without a PostgreSQL 18 client). Keep the RED outputs of Tasks 1–9 and this GREEN output for the final report (superpowers:verification-before-completion).

- [x] **Step 3: Document** in `docs/api/README.md`, in English: the state machine of §4, the `pending_reason` values, the four routes, the `LinkView.review_class` contract, withdrawal and restore semantics, and the migration and backup notes from Task 9.

- [x] **Step 4: Refresh the indexes** (`AGENTS.md`):

```bash
graphify update .
python3 tools/index-text.py build
```

- [x] **Step 5: Commit**

```bash
git add docs/api/README.md tests/test_link_review_lifecycle.py
git commit -m "docs(links): link review lifecycle, routes and acceptance test"
```

---

## 8. Spec coverage

| Spec requirement | Task |
|---|---|
| Pair = two «atom + revision + quote place», code, short basis, rules version, proposal origin | 1, 2 (`proposer_run`, `proposer_agent`, `counter_of`, `legacy_link` are the origin) |
| The service attaches attested executor and separate reviewer run data; two established, different actual model IDs; client name or self-report do not count | 4 (`run_evidence` from finished runner-owned runs + `attest.independent`; headers never read) |
| Reviewer unavailable → the proposal waits automatically, no owner task | 4 (`run_incomplete`), 7 |
| Re-check access, both revisions, activity, typed ends, manual ban before publication; atomic verdict + publication | 4 (`apply_verdict`, one transaction), 6 (block) |
| Identical proposals of two executors → one decision; only symmetric types fold swapped ends | 1 (key, canonical CHECK), 2 |
| Rules update allows re-review with history kept | 1 (key includes `rules_version`; a new version is a new proposal row) |
| Changed source revision requires a new review; hidden from the map, the link list, answers and weight until re-accepted; old decision kept in history | 5 (eager hook + sweep; `link_proposals` history) |
| Manual withdrawal blocks republication by permanent IDs until explicit owner restore; no `see_also` bypass | 6 |
| Separate pair operation; `submit` needs no dummy edit; human-reserved operations keep their powers | 2–3; withdraw/restore person-only (6, 8); `submit` unchanged except the block check |
| Legacy machine edges with unknown review counted apart until re-verified | 3.3 view; 2 + 4 (re-verification replaces the legacy row) |
| Acceptance §3: repeated two processes, other wrapper of the same model, unknown model, unavailable reviewer, stale revisions, owner withdrawal, permission change, crash recovery; accepted edge seen once; rejected/pending/withdrawn do not change metrics; both versions and the basis readable; original text, author, address and exact search survive | 2 (concurrent duplicates), 4 (same_model, model_unattested, crash, concurrent reconcile, access_changed path), 5, 6, 7, 10 |
| Personal memory §3: restore keeps accepted and withdrawn links (registry C1) | 9 |

## 9. Blocking dependencies and open points

- **Ordering, not a blocker:** linking-agents Task 1 (`amemo/maintenance/attest.py`) must land before Task 4 here. Migration 0015 (`maintenance_run`) can land before or after: `run_evidence` fails closed without it, and the Task 4 tests stub `run_evidence`.
- **Change requested in the linking-agents plan:** rename `0014_maintenance.sql` → `0015_maintenance.sql`; add `run_incomplete` to the shared `pending_reason` list; call `api.link_reconcile` after `runs.finish(reviewer)`; its Task 6 test expects `api.BadRequest` for a private-only quote, which Task 2 here provides. Its `rules_version="2026-12-04"` matches the format here.
- **Change requested in the graph-roles plan:** replace `recipes._link_review_class(agent)` with the `link_review_class` view join (§3.3). The seam's current answer (`unknown` for every model link) is the safe interim behaviour.
- **No owner decision is needed for this plan.** Owner decision D1 of the linking-agents plan (accept `observed` as «установленный») changes `attest.PUBLISHABLE_SOURCES` only. The gate here follows it unchanged.
- **Out of scope:** the web UI for «Убрать связь» and restore (it uses the routes of Task 8), exporting proposals and verdicts in bundles, and per-atom ACL (the hook is `api.can_read`).
