"""Durable job graph, owner receipts and fenced attempts. External calls run after claim commits."""
from __future__ import annotations

import hashlib
import json
from dataclasses import asdict
from datetime import datetime, timezone

from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from ..agents import accounts
from ..ids import uuid7
from ..maintenance import attest
from . import resources
from .builtins import ROLES
from .dispatch import Envelope, Outcome, Refused, permitted

MAX_STEPS, MAX_EDGES, MAX_ATTEMPTS = 64, 128, 3
ACTIVE = ("queued", "running")
TERMINAL = ("completed", "partial", "failed", "cancelled")
RESUME = "The previous run was interrupted. Resume from the last verified checkpoint. Do not repeat completed actions."


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=True, separators=(",", ":"),
                                     allow_nan=False).encode()).hexdigest()


def layers(deps):
    if not 0 < len(deps) <= MAX_STEPS or sum(map(len, deps.values())) > MAX_EDGES:
        raise Refused("invalid_dependencies")
    remaining = {node: set(parents) for node, parents in deps.items()}
    result = []
    while remaining:
        ready = tuple(sorted(node for node, parents in remaining.items() if not parents))
        if not ready:
            raise Refused("invalid_dependencies")
        result.append(ready)
        remaining = {n: p.difference(ready) for n, p in remaining.items() if n not in ready}
    return result


def key(value):
    if not isinstance(value, str) or not 0 < len(value) <= 128 or not value.isprintable():
        raise Refused("invalid_key")
    return value


def build(registry, intent, snap, policy):
    if intent not in registry.intents:
        raise Refused("unknown_intent")
    result = {}
    for step in registry.intents[intent](snap):
        if len(result) >= resources.MODES[policy["mode"]][1] or step.key in result or step.kind not in registry.steps:
            raise Refused("invalid_plan")
        definition = registry.steps[step.kind]
        if (not definition.tools <= set(snap["tools"]) or not set(step.independent_of) <= set(step.after)):
            raise Refused("scope_unavailable", 403)
        result[key(step.key)] = {**asdict(step), "revision": definition.revision,
                                 "instruction": digest(definition.instruction), "role": definition.role}
    layers({k: p["after"] for k, p in result.items()})
    return result


def _row(conn, owner, job, lock=False):
    with conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT * FROM catalyst_job WHERE owner=%s AND id=%s" + (" FOR UPDATE" if lock else ""),
                    (owner, job))
        row = cur.fetchone()
    if not row:
        raise Refused("not_found", 404)
    return row


def verify(conn, registry, row):
    snap = registry.resolve(conn, row["owner"], row["context"])
    if snap != row["snapshot"]:
        raise Refused("scope_changed", 403)
    return snap


def receipt(row):
    return {"id": str(row["id"]), "state": row["state"], "version": row["version"]}


def create(conn, registry, owner, body):
    if set(body) != {"client_key", "thread", "intent", "context", "limits"}:
        raise Refused("invalid_job")
    client, thread, intent = (key(body[k]) for k in ("client_key", "thread", "intent"))
    context, budget = body["context"], resources.limits(body["limits"])
    if not isinstance(context, dict) or "scope" not in context or len(json.dumps(context)) > 64000:
        raise Refused("explicit_scope_required")
    fp = digest(body)
    with conn.transaction():
        policy = resources.settings(conn, owner, lock=True)
        prior = conn.execute("SELECT job,fingerprint FROM catalyst_request WHERE owner=%s AND client_key=%s",
                             (owner, client)).fetchone()
        if prior:
            if prior[1] != fp:
                raise Refused("key_conflict", 409)
            row = _row(conn, owner, prior[0])
            verify(conn, registry, row)
            return receipt(row)
        snap = registry.resolve(conn, owner, context)
        plan = build(registry, intent, snap, policy)
        work = digest([thread, intent, context, snap, plan, policy, budget])
        row = conn.execute("SELECT id FROM catalyst_job WHERE owner=%s AND work_key=%s "
                           "AND state IN ('queued','running','waiting_user','waiting_budget','paused') LIMIT 1",
                           (owner, work)).fetchone()
        job = row[0] if row else uuid7()
        if not row:
            conn.execute("INSERT INTO catalyst_job(id,owner,thread,intent,context,snapshot,limits,plan,work_key) "
                         "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                         (job, owner, thread, intent, Jsonb(context), Jsonb(snap), Jsonb(budget), Jsonb(plan), work))
        conn.execute("INSERT INTO catalyst_request VALUES (%s,%s,%s,%s)", (owner, client, fp, job))
        return receipt(_row(conn, owner, job))


def inspect(conn, registry, owner, job):
    with conn.transaction():
        row = _row(conn, owner, job, True)
        verify(conn, registry, row)
        steps = conn.execute("SELECT step,attempt,status,result->'value' FROM catalyst_step WHERE job=%s "
                             "ORDER BY step,attempt", (job,)).fetchall()
        return {**receipt(row), "steps": [dict(step=s, attempt=a, state=t, result=r) for s, a, t, r in steps],
                "proposal": row["proposal"]}


def change(conn, job, state, proposal=None):
    conn.execute("UPDATE catalyst_job SET state=%s,version=version+1,proposal=%s,"
                 "retry_at=CASE WHEN %s THEN now()+interval '1 minute' END WHERE id=%s",
                 (state, Jsonb(proposal) if proposal else None, state == "waiting_budget", job))


def action(conn, registry, owner, job, body):
    if set(body) - {"action_key", "expected_version", "action", "proposal_id"} or not {
            "action_key", "expected_version", "action"} <= body.keys():
        raise Refused("invalid_action")
    action_key, op = key(body["action_key"]), key(body["action"])
    if type(body["expected_version"]) is not int:
        raise Refused("invalid_version")
    with conn.transaction():
        row = _row(conn, owner, job, True)
        verify(conn, registry, row)
        prior = conn.execute("SELECT fingerprint,receipt FROM catalyst_decision WHERE job=%s AND action_key=%s",
                             (job, action_key)).fetchone()
        if prior:
            if digest(body) != prior[0]:
                raise Refused("key_conflict", 409)
            return prior[1]
        state = row["state"]
        if row["version"] != body["expected_version"] or state in TERMINAL:
            raise Refused("state_conflict", 409)
        proposal = row["proposal"]
        if op in ("pause", "cancel"):
            next_state = "paused" if op == "pause" else "cancelled"
            if op == "cancel" and conn.execute("SELECT FROM catalyst_step WHERE job=%s AND status='completed' LIMIT 1",
                                               (job,)).fetchone():
                next_state = "partial"
            conn.execute("UPDATE catalyst_step SET status='interrupted' WHERE job=%s AND status='running'", (job,))
        elif op == "resume" and state in ("paused", "waiting_budget"):
            next_state = "queued"
        elif op in ("confirm", "wait") and state == "waiting_user" and proposal:
            if proposal["id"] != body.get("proposal_id") or proposal["expires"] <= datetime.now(timezone.utc).timestamp():
                raise Refused("proposal_expired", 409)
            next_state = "queued" if op == "confirm" else "waiting_budget"
            proposal = {**proposal, "approved": True} if op == "confirm" else None
        else:
            raise Refused("invalid_transition", 409)
        conn.execute("UPDATE catalyst_job SET wait_for_reset=%s WHERE id=%s", (op == "wait", job))
        change(conn, job, next_state, proposal if op == "confirm" else None)
        out = receipt(_row(conn, owner, job))
        conn.execute("INSERT INTO catalyst_decision VALUES (%s,%s,%s,%s)", (job, action_key, digest(body), Jsonb(out)))
        return out


def _pick(conn, row, name, definition, policy):
    options = resources.ordered(definition, policy)
    if not options:
        return None, "waiting_user", None
    proposal = row["proposal"]
    if proposal and proposal.get("approved") and proposal["step"] == name:
        if proposal["expires"] <= datetime.now(timezone.utc).timestamp():
            return None, "waiting_budget", None
        options = [c for c in options if asdict(c) == proposal["connection"]]
    if row["wait_for_reset"]:
        options = options[:1]
    for i, candidate in enumerate(options):
        state = resources.available(conn, row["owner"], row["id"], policy, row["limits"], candidate,
                                   background=row["intent"] != "chat")
        if state == "busy":
            return None, "busy", None
        if state == "ready":
            if i:
                return None, "waiting_user", {"id": str(uuid7()), "step": name, "connection": asdict(candidate),
                                              "expires": int(datetime.now(timezone.utc).timestamp()) + 600}
            return candidate, "ready", None
    return None, "waiting_budget", None


def claim(conn, registry, owner, job, live):
    with conn.transaction():
        if not live():
            return None
        policy = resources.settings(conn, owner, lock=True)
        row = _row(conn, owner, job, True)
        if row["state"] == "waiting_budget" and row["retry_at"] <= datetime.now(timezone.utc):
            row["state"] = "queued"
        if row["state"] not in ACTIVE:
            return None
        try:
            snap = verify(conn, registry, row)
            current = build(registry, row["intent"], snap, policy)
            if digest(current) != digest(row["plan"]):
                raise Refused("plan_changed")
        except Refused:
            conn.execute("UPDATE catalyst_step SET status='interrupted' WHERE job=%s AND status='running'", (job,))
            change(conn, job, "paused")
            return None
        attempts = conn.execute("SELECT DISTINCT ON(step) step,status,attempt,result,uncertain "
                                "FROM catalyst_step WHERE job=%s ORDER BY step,attempt DESC", (job,)).fetchall()
        latest = {s: (status, n, result, uncertain) for s, status, n, result, uncertain in attempts}
        complete = {s: r for s, (st, _, r, _) in latest.items() if st == "completed"}
        running = any(a[0] == "running" for a in latest.values())
        for name, spec in row["plan"].items():
            status, n, _, uncertain = latest.get(name, ("queued", 0, None, False))
            if status in ("completed", "running") or not set(spec["after"]) <= complete.keys():
                continue
            if status == "interrupted" and uncertain:
                if not running:
                    change(conn, job, "waiting_user")
                return None
            if n >= MAX_ATTEMPTS:
                if not running:
                    change(conn, job, "partial" if complete else "failed")
                return None
            definition = registry.steps[spec["kind"]]
            candidate, state, proposal = _pick(conn, row, name, definition, policy)
            if not candidate:
                if not running and state != "busy":
                    change(conn, job, state, proposal)
                return None
            parents = {k: complete[k]["value"] for k in spec["after"]}
            attempt = uuid7()
            conn.execute("UPDATE catalyst_job SET wait_for_reset=false WHERE id=%s", (job,))
            conn.execute("INSERT INTO catalyst_step(attempt_id,job,step,attempt,role,lease_until,status,uncertain) "
                         "VALUES (%s,%s,%s,%s,%s,clock_timestamp()+interval '90 seconds','running',%s)",
                         (attempt, job, name, n + 1, definition.role, candidate.client != "local"))
            resources.record(conn, attempt, "reserved", candidate, (candidate.cost, candidate.tokens, candidate.calls))
            change(conn, job, "running")
            return dict(row=row, spec=spec, definition=definition, connection=candidate, attempt=attempt,
                        parents=parents, retried=n != 0, evidence=[complete[k]["evidence"] for k in spec["independent_of"]])
        if not running and len(complete) == len(row["plan"]):
            change(conn, job, "partial" if any(r["partial"] for r in complete.values()) else "completed")
        return None


def fenced(conn, registry, ticket, live):
    prior = ticket["row"]
    row = _row(conn, prior["owner"], prior["id"], True)
    active = conn.execute("SELECT 1 FROM catalyst_step WHERE job=%s AND attempt_id=%s AND status='running' "
                          "AND lease_until > clock_timestamp()", (row["id"], ticket["attempt"])).fetchone()
    if not live() or row["state"] != "running" or not active:
        raise Refused("attempt_expired", 409)
    return verify(conn, registry, row)


def execute(connect, registry, ticket, live):
    definition, candidate = ticket["definition"], ticket["connection"]
    row, attempt = ticket["row"], ticket["attempt"]

    def call(name, args):
        with connect() as conn, conn.transaction():
            snapshot = fenced(conn, registry, ticket, live)
            if name not in permitted(snapshot["tools"], ROLES[definition.role], definition.tools):
                raise Refused("forbidden", 403)
            return registry.operations[name](conn, row["owner"], snapshot, args)

    def credentials():
        with connect() as conn, conn.transaction():
            fenced(conn, registry, ticket, live)
            provider = {"claude-code": "claude", "codex": "openai", "codex-api": "openai"}.get(candidate.client)
            if not provider:
                raise Refused("connection_unavailable")
            return accounts.for_attempt(conn, provider=provider, account=candidate.id)

    try:
        with connect() as conn, conn.transaction():
            snapshot = fenced(conn, registry, ticket, live)
        prompt = definition.instruction
        if ticket["retried"]:
            prompt = RESUME + "\n" + prompt
        out = definition.handle(Envelope(str(row["id"]), ticket["spec"]["key"], str(attempt), prompt,
                                         snapshot["inputs"], ticket["parents"], candidate, call, credentials))
        if not isinstance(out, Outcome) or not isinstance(out.value, dict) or len(json.dumps(out.value)) > 64000:
            raise Refused("invalid_result")
        evidence = out.evidence
        if candidate.client != "local" and (not isinstance(evidence, attest.ModelEvidence)
                                             or evidence.requested != candidate.model or evidence.client != candidate.client):
            raise Refused("model_unattested")
        for prior in ticket["evidence"]:
            if not prior or not evidence or not attest.independent(attest.ModelEvidence(**prior), evidence).ok:
                raise Refused("independence_unverified")
        result = {"value": out.value, "partial": out.partial, "evidence": asdict(evidence) if evidence else None}
        with connect() as conn, conn.transaction():
            fenced(conn, registry, ticket, live)
            resources.record(conn, attempt, "settled", candidate, (out.cost, out.tokens, out.calls),
                             evidence.model if evidence and evidence.source == "observed" else None)
            conn.execute("UPDATE catalyst_step SET status='completed',result=%s WHERE attempt_id=%s",
                         (Jsonb(result), attempt))
            pending = conn.execute("SELECT count(*) FROM catalyst_step WHERE job=%s AND status='completed'",
                                   (row["id"],)).fetchone()[0]
            partial = conn.execute("SELECT 1 FROM catalyst_step WHERE job=%s AND result->>'partial'='true' LIMIT 1",
                                   (row["id"],)).fetchone()
            change(conn, row["id"], ("partial" if partial else "completed") if pending == len(row["plan"]) else "running")
    except Exception:
        # Never store adapter errors (they may contain input or credentials).
        # An unknown bill retains its reservation. An expired ticket cannot publish.
        with connect() as conn, conn.transaction():
            curr = _row(conn, row["owner"], row["id"], True)
            if curr["state"] == "running":
                updated = conn.execute("UPDATE catalyst_step SET status='failed' WHERE attempt_id=%s AND status='running' "
                                       "AND lease_until > clock_timestamp() RETURNING 1", (attempt,)).fetchone()
                if updated:
                    conn.execute("UPDATE catalyst_step SET status='interrupted' WHERE job=%s AND status='running'",
                                 (row["id"],))
                    change(conn, row["id"], "partial" if conn.execute(
                        "SELECT 1 FROM catalyst_step WHERE job=%s AND status='completed' LIMIT 1", (row["id"],)).fetchone()
                           else "failed")
