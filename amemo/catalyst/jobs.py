"""Durable job graph, owner receipts and fenced attempts. External calls run after claim commits."""
from __future__ import annotations

import hashlib
import json
import uuid
from contextlib import contextmanager
from dataclasses import asdict, dataclass, replace
from datetime import datetime, timezone

from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from ..agents import accounts
from ..ids import uuid7
from ..maintenance import attest
from . import adapters, orchestrator, resources
from .team import runtime as team_runtime
from .dispatch import Connection, Envelope, Outcome, Refused, permitted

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
        definition = orchestrator.definition(registry, step.kind, snap)
        if (not definition.tools <= set(snap["tools"]) or not set(step.independent_of) <= set(step.after)):
            raise Refused("scope_unavailable", 403)
        result[key(step.key)] = {**asdict(step), "revision": definition.revision,
                                 "instruction": digest(definition.instruction), "role": definition.role,
                                 "connections": digest([asdict(c) for c in definition.connections]),
                                 "tools": sorted(definition.tools)}
    levels = layers({k: p["after"] for k, p in result.items()})
    if len(levels) > resources.DEPTH[policy["mode"]] or len(json.dumps(snap["inputs"]).encode()) > resources.CONTEXT_BYTES[policy["mode"]]:
        raise Refused("plan_limit")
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
    if row["intent"] == "research":
        from .research import recheck_origin
        recheck_origin(conn, registry, row)
    snap = registry.snapshot(conn, row["owner"], row["context"], row["intent"], row["snapshot"]["epoch"])
    if "team" in row["snapshot"]:
        snap["team"] = row["snapshot"]["team"]
    if snap != row["snapshot"]:
        raise Refused("scope_changed", 403)
    return snap


def receipt(row):
    return {"id": str(row["id"]), "state": row["state"], "version": row["version"]}


def normalized(context):
    if not isinstance(context, dict) or "scope" not in context or len(json.dumps(context)) > 64000:
        raise Refused("explicit_scope_required")
    scope = context["scope"]
    if not isinstance(scope, dict) or set(scope) != {"crystals", "atoms"}:
        raise Refused("scope_unavailable", 403)
    result = {}
    for key, ids in scope.items():
        if key == "atoms" and ids is None:
            result[key] = None
        else:
            if not isinstance(ids, list) or len(ids) > 256:
                raise Refused("invalid_scope")
            try:
                result[key] = sorted({str(uuid.UUID(s)) for s in ids})
            except (TypeError, ValueError, AttributeError):
                raise Refused("invalid_scope") from None
    return {**context, "scope": result}


def create(conn, registry, owner, body):
    if set(body) != {"client_key", "thread", "intent", "context", "limits"}:
        raise Refused("invalid_job")
    client, thread, intent = (key(body[k]) for k in ("client_key", "thread", "intent"))
    context, budget = normalized(body["context"]), resources.limits(body["limits"])
    fp = digest({**body, "context": context})
    with conn.transaction():
        policy = resources.settings(conn, owner, lock=True)
        prior = conn.execute("SELECT job,fingerprint,receipt FROM catalyst_request WHERE owner=%s AND client_key=%s",
                             (owner, client)).fetchone()
        if not prior and not policy["enabled"]:
            raise Refused("catalyst_off", 409)
        if prior:
            if prior[1] != fp:
                raise Refused("key_conflict", 409)
            row = _row(conn, owner, prior[0])
            verify(conn, registry, row)
            return prior[2]
        if intent == "research":
            from .research import require_start
            require_start(conn, owner, context)
        snap = registry.snapshot(conn, owner, context, intent)
        team_runtime.pin(conn, registry, owner, context, intent, snap)
        plan = build(registry, intent, snap, policy)
        team_runtime.check_roles(conn, owner, plan, snap)
        work = digest([thread, intent, context, snap, plan, policy, budget])
        row = conn.execute("SELECT id FROM catalyst_job WHERE owner=%s AND work_key=%s "
                           "AND state IN ('queued','running','waiting_user','waiting_budget','paused') LIMIT 1",
                           (owner, work)).fetchone()
        job = row[0] if row else uuid7()
        if not row:
            count, = conn.execute("SELECT count(*) FROM catalyst_job WHERE owner=%s AND NOT (state=ANY(%s))",
                                  (owner, list(TERMINAL))).fetchone()
            if count >= 128:
                raise Refused("queue_full", 429)
            conn.execute("INSERT INTO catalyst_job(id,owner,thread,intent,context,snapshot,limits,plan,work_key) "
                         "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                         (job, owner, thread, intent, Jsonb(context), Jsonb(snap), Jsonb(budget), Jsonb(plan), work))
            team_runtime.used(conn, owner, job, plan)
            if intent == "deep_revision":
                from .revision import runtime
                runtime.bind(conn, registry, owner, context, job)
        result = receipt(_row(conn, owner, job))
        conn.execute("INSERT INTO catalyst_request(owner,client_key,fingerprint,job,receipt) VALUES (%s,%s,%s,%s,%s)",
                     (owner, client, fp, job, Jsonb(result)))
        return result


def inspect(conn, registry, owner, job):
    with conn.transaction():
        row = _row(conn, owner, job, True)
        if row["intent"] == "deep_revision":
            # Page inputs and draft specialist answers are private. The report
            # endpoint projects only reviewed findings under today's authority.
            from .revision import reports
            report = row["context"]["report"]
            item = reports.projection(conn, owner, report, detail=False)
            proposal = row["proposal"]
            if proposal:
                proposal = {**proposal, "step": proposal["step"].rsplit("/", 1)[-1]}
            return {**receipt(row), "state": item["state"], "report": report, "steps": [], "proposal": proposal}
        verify(conn, registry, row)
        steps = conn.execute("""
            SELECT s.step,s.attempt_id,s.attempt,s.role,s.status,s.result->'value',r.connection_id,r.client,r.requested_model,
                   b.observed_model,r.effort,b.cost,b.tokens,b.calls,
                   CASE WHEN s.status='interrupted' AND s.uncertain AND s.response IS NULL
                        THEN 'unconfirmed_dispatch' ELSE s.reason END
            FROM catalyst_step s JOIN catalyst_usage r ON r.attempt_id=s.attempt_id AND r.billing_event='reserved'
            LEFT JOIN catalyst_usage b ON b.attempt_id=s.attempt_id AND b.billing_event='settled'
            WHERE s.job=%s ORDER BY s.step,s.attempt""", (job,)).fetchall()
        return {**receipt(row), "steps": [
            {"step": name, "attempt_id": str(attempt_id), "attempt": n, "role": role, "state": state, "result": value, "reason": reason,
             "label": row["snapshot"].get("team", {}).get("labels", {}).get(role, role),
             "connection": {"id": account, "client": client, "model": model, "effort": effort},
             "observed_model": observed, "usage": {"cost": cost, "tokens": tokens, "calls": calls}}
            for name, attempt_id, n, role, state, value, account, client, model, observed, effort, cost, tokens, calls, reason in steps],
            "proposal": row["proposal"]}


def change(conn, job, state, proposal=None):
    # The durable dispatch flag is set before releasing a credential. A stopped
    # attempt which never reached that boundary has a known zero charge.
    conn.execute("""
        INSERT INTO catalyst_usage(attempt_id,billing_event,connection_id,client,requested_model,effort,cost,tokens,calls)
        SELECT s.attempt_id,'settled',r.connection_id,r.client,r.requested_model,r.effort,0,0,0
        FROM catalyst_step s JOIN catalyst_usage r ON r.attempt_id=s.attempt_id AND r.billing_event='reserved'
        WHERE s.job=%s AND s.status IN ('failed','interrupted') AND NOT s.dispatched
        ON CONFLICT DO NOTHING""", (job,))
    if state in TERMINAL:
        conn.execute("UPDATE catalyst_report SET finished_at=coalesce(finished_at,clock_timestamp()) WHERE job=%s", (job,))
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
        if row["intent"] != "deep_revision" or op not in ("cancel", "pause"):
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
            if op == "cancel" and conn.execute("SELECT 1 FROM catalyst_step WHERE job=%s AND status='completed' LIMIT 1",
                                               (job,)).fetchone():
                next_state = "partial"
            conn.execute("UPDATE catalyst_step SET status='interrupted' WHERE job=%s AND status='running'", (job,))
        elif op == "resume" and state in ("paused", "waiting_budget"):
            next_state = "queued"
        elif op in ("confirm", "wait") and state == "waiting_user" and proposal:
            if proposal["id"] != body.get("proposal_id") or proposal["expires"] <= datetime.now(timezone.utc).timestamp():
                raise Refused("proposal_expired", 409)
            next_state = "queued" if op == "confirm" else "waiting_budget"
            if proposal.get("switch"):
                # the answer covers the whole job: every remaining step goes on the key, or waits for the subscription
                conn.execute("UPDATE catalyst_job SET switch=%s WHERE id=%s", ("paid" if op == "confirm" else "wait", job))
                proposal = None
            else:
                proposal = {**proposal, "approved": True} if op == "confirm" else None
        else:
            raise Refused("invalid_transition", 409)
        switched = bool((row["proposal"] or {}).get("switch")) and op in ("confirm", "wait")
        conn.execute("UPDATE catalyst_job SET wait_for_reset=%s WHERE id=%s", (op == "wait" and not switched, job))
        change(conn, job, next_state, proposal if op == "confirm" else None)
        if switched and op == "wait":
            conn.execute("UPDATE catalyst_job SET retry_at=now()+interval '15 minutes' WHERE id=%s", (job,))
        out = receipt(_row(conn, owner, job))
        conn.execute("INSERT INTO catalyst_decision VALUES (%s,%s,%s,%s)", (job, action_key, digest(body), Jsonb(out)))
        return out


def _refused(conn, job, *, lift=False):
    """Sign-in connections refused in this job (no login, a limit, a time-out), remembered for every step. After the
    owner chose to wait, a limit or a time-out is lifted so the subscription is tried again; no login stays."""
    reasons = ["provider_refused"] if lift else list(adapters.REFUSED_TURN)
    return {tuple(r) for r in conn.execute(
        "SELECT r.connection_id,r.client,r.requested_model,r.effort FROM catalyst_step s "
        "JOIN catalyst_usage r ON r.attempt_id=s.attempt_id AND r.billing_event='reserved' "
        "WHERE s.job=%s AND s.status='failed' AND s.reason=ANY(%s)", (job, reasons))}


def _untried(conn, row, options, *, lift=None):
    refused = _refused(conn, row["id"], lift=row.get("switch") == "wait" if lift is None else lift)
    return [c for c in options if (c.id, c.client, c.model, c.effort) not in refused]


def _signin_refusal(conn, job):
    """The reason of the latest refused sign-in turn of this job, or None."""
    row = conn.execute("SELECT s.reason FROM catalyst_step s JOIN catalyst_usage r ON r.attempt_id=s.attempt_id "
                       "AND r.billing_event='reserved' WHERE s.job=%s AND s.status='failed' AND s.reason=ANY(%s) "
                       "AND r.client=ANY(%s) ORDER BY s.attempt_id DESC LIMIT 1",
                       (job, list(adapters.REFUSED_TURN), list(adapters.SIGNIN))).fetchone()
    return row and row[0]


def _switch_offer(step, connection, reason):
    """One question per job: continue on the API key or wait. 12 hours, inside the one-day job deadline."""
    return {"id": str(uuid7()), "step": step, "connection": asdict(connection), "switch": reason,
            "expires": int(datetime.now(timezone.utc).timestamp()) + 12 * 3600}


def _fall_through(conn, row, definition, attempt, reason):
    """After a refused sign-in turn: another signed-in client may take over at once; a paid key is only offered,
    once per job, and the answer covers every remaining step; with nothing that can run the job stops (False)."""
    step, = conn.execute("SELECT step FROM catalyst_step WHERE attempt_id=%s", (attempt,)).fetchone()
    policy = resources.settings(conn, row["owner"])
    options = _untried(conn, row, resources.ordered(definition, policy), lift=False)
    if any(c.client in adapters.SIGNIN for c in options):
        change(conn, row["id"], "running")
        return True
    background = row["intent"] not in ("chat", "compare", "open", "specialist")
    ready = [c for c in options if resources.available(conn, row["owner"], row["id"], policy, row["limits"], c,
                                                       background=background) == "ready"]
    if row["switch"] == "wait":
        if reason == "provider_refused":
            return False        # waiting does not bring a login back
        change(conn, row["id"], "waiting_budget")
        conn.execute("UPDATE catalyst_job SET retry_at=now()+interval '15 minutes' WHERE id=%s", (row["id"],))
        return True
    if ready and row["switch"] == "paid":
        change(conn, row["id"], "running")
        return True
    if ready:
        change(conn, row["id"], "waiting_user", _switch_offer(step, ready[0], reason))
        return True
    return False


def settle_signin(conn, attempt):
    """A sign-in turn cut off by a pause, a refusal or a restart has a known, free outcome: settle it at no cost
    (once) so the step can be repeated instead of waiting as an unconfirmed dispatch."""
    row = conn.execute("SELECT connection_id,client,requested_model,effort FROM catalyst_usage "
                       "WHERE attempt_id=%s AND billing_event='reserved'", (attempt,)).fetchone()
    if not row or row[1] not in adapters.SIGNIN:
        return False
    if not conn.execute("SELECT 1 FROM catalyst_usage WHERE attempt_id=%s AND billing_event='settled'",
                        (attempt,)).fetchone():
        resources.record(conn, attempt, "settled", Connection(row[0], row[1], row[2], row[3], 0, 0, 1), (0, None, 1))
    conn.execute("UPDATE catalyst_step SET uncertain=false WHERE attempt_id=%s", (attempt,))
    return True


def _independent(conn, row, options, prior, policy, background):
    """With independent review on, a step that checks others takes a connection of another model family whose model
    can be confirmed (Codex never names its model), and only one that is ready now. Otherwise the owner's order."""
    families = {attest.family(p.get("model") or p.get("requested") or "") for p in prior if p}
    for c in options:
        if c.client == "codex" or attest.family(c.model) in families:
            continue
        if resources.available(conn, row["owner"], row["id"], policy, row["limits"], c, background=background) == "ready":
            return c
    return None


def _pick(conn, row, name, definition, policy, prior=(), strict=False):
    # A refused sign-in turn falls through to the next connection instead of being tried again.
    options = _untried(conn, row, resources.ordered(definition, policy))
    if not options:
        return None, "waiting_user", None
    background = row["intent"] not in ("chat", "compare", "open", "specialist")
    # amemo never moves a job to a paid key on its own: after a refused sign-in it only asks (once per job)
    stopped = row["switch"] != "paid" and options[0].client not in adapters.SIGNIN and _signin_refusal(conn, row["id"])
    if stopped:
        if row["switch"] == "wait":
            return None, "failed", None     # only a client without a login was left to wait for
        for c in options:
            if resources.available(conn, row["owner"], row["id"], policy, row["limits"], c,
                                   background=background) == "ready":
                return None, "waiting_user", _switch_offer(name, c, stopped)
        return None, "failed", None
    if strict and prior and not (row["proposal"] or {}).get("approved"):
        second = _independent(conn, row, options, prior, policy, background)
        if second:
            return second, "ready", None
    proposal = row["proposal"]
    if proposal and proposal.get("approved") and proposal["step"] == name:
        if proposal["expires"] <= datetime.now(timezone.utc).timestamp():
            return None, "waiting_budget", None
        options = [c for c in options if asdict(c) == proposal["connection"]]
    if row["wait_for_reset"]:
        options = options[:1]
    for i, candidate in enumerate(options):
        state = resources.available(conn, row["owner"], row["id"], policy, row["limits"], candidate,
                                   background=background)
        if state == "busy":
            return None, "busy", None
        if state == "ready":
            if i:
                return None, "waiting_user", {"id": str(uuid7()), "step": name, "connection": asdict(candidate),
                                              "expires": int(datetime.now(timezone.utc).timestamp()) + 600}
            return candidate, "ready", None
    return None, "waiting_budget", None


def claim(conn, registry, owner, job, live):
    from . import recovery
    with conn.transaction():
        session_id = recovery.holder()
        if not live() or not recovery.valid(conn, session_id):
            return None
        policy = resources.settings(conn, owner, lock=True)
        row = _row(conn, owner, job, True)
        if row["state"] == "waiting_budget" and row["retry_at"] <= datetime.now(timezone.utc):
            row["state"] = "queued"
        if row["state"] not in ACTIVE:
            return None
        if row["deadline"] <= datetime.now(timezone.utc):
            conn.execute("UPDATE catalyst_step SET status='interrupted' WHERE job=%s AND status='running'", (job,))
            completed = conn.execute("SELECT 1 FROM catalyst_step WHERE job=%s AND status='completed' LIMIT 1", (job,))
            change(conn, job, "partial" if completed.fetchone() else "failed")
            return None
        try:
            snap = verify(conn, registry, row)
            team_runtime.check_roles(conn, owner, row["plan"], snap, job=row["id"])
            current = build(registry, row["intent"], snap, policy)
            if digest(current) != digest(row["plan"]):
                raise Refused("plan_changed")
        except Refused:
            conn.execute("UPDATE catalyst_step SET status='interrupted' WHERE job=%s AND status='running'", (job,))
            change(conn, job, "paused")
            return None
        plan = row["plan"]
        if row["intent"] == "deep_revision":
            from .revision import runtime
            plan = runtime.page_plan(conn, registry, row)
            if plan is None:
                return None
        attempts = conn.execute("SELECT DISTINCT ON(step) step,status,attempt,result,uncertain,response,attempt_id "
                                "FROM catalyst_step WHERE job=%s AND step=ANY(%s) ORDER BY step,attempt DESC", (job, list(plan))).fetchall()
        latest = {s: (status, n, result, uncertain and not settle_signin(conn, a) if status == "interrupted" else uncertain,
                      response) for s, status, n, result, uncertain, response, a in attempts}
        complete = {s: r for s, (st, _, r, _, _) in latest.items() if st == "completed"}
        running = any(a[0] == "running" for a in latest.values())
        for name, spec in plan.items():
            status, n, _, uncertain, cached = latest.get(name, ("queued", 0, None, False, None))
            if status in ("completed", "running") or not set(spec["after"]) <= complete.keys():
                continue
            if status == "interrupted" and uncertain and cached is None:
                if not running:
                    change(conn, job, "waiting_user")
                return None
            if n >= MAX_ATTEMPTS:
                if not running:
                    change(conn, job, "partial" if complete else "failed")
                return None
            definition = orchestrator.definition(registry, spec["kind"], snap)
            flag = conn.execute("SELECT independent_review FROM maintenance_state WHERE id=1").fetchone()
            prior = [complete[k]["evidence"] for k in spec["independent_of"]]
            if (flag and flag[0] and prior and not cached
                    and any(not p or p.get("source") != "observed" for p in prior)):
                # Independent review cannot be proven against a step whose model was never confirmed (Codex does
                # not report it): refuse before any paid review turn, not after it.
                attempt = uuid7()
                conn.execute("INSERT INTO catalyst_step(attempt_id,job,step,attempt,role,app_session,lease_until,"
                             "status,uncertain,reason) VALUES (%s,%s,%s,%s,%s,%s,clock_timestamp(),'failed',false,"
                             "'independence_unprovable')", (attempt, job, name, n + 1, definition.role, session_id))
                options = resources.ordered(definition, policy)
                if options:
                    resources.record(conn, attempt, "reserved", options[0], (0, 0, 0))
                    resources.record(conn, attempt, "settled", options[0], (0, 0, 0))
                if not running:
                    change(conn, job, "partial" if complete else "failed")
                return None
            if cached:
                candidate = next((c for c in resources.ordered(definition, policy)
                                  if asdict(c) == cached["connection"]), None)
                if candidate is None:
                    if not running:
                        change(conn, job, "paused")
                    return None
                reservation = replace(candidate, cost=0, tokens=0, calls=0)
                state = resources.available(conn, owner, row["id"], policy, row["limits"], reservation, background=False)
                proposal = None
                if state != "ready":
                    candidate = None
            else:
                candidate, state, proposal = _pick(conn, row, name, definition, policy, prior,
                                                   strict=bool(flag and flag[0]))
                reservation = candidate
            if not candidate:
                if not running and state != "busy":
                    denied = {"step": name, "role": definition.role, "reason": state}
                    if denied not in row["denials"]:
                        conn.execute("UPDATE catalyst_job SET denials=denials || %s WHERE id=%s", (Jsonb([denied]), job))
                    change(conn, job, state, proposal)
                return None
            parents = {k: complete[k]["value"] for k in spec["after"]}
            attempt = uuid7()
            conn.execute("UPDATE catalyst_job SET wait_for_reset=false WHERE id=%s", (job,))
            conn.execute("INSERT INTO catalyst_step(attempt_id,job,step,attempt,role,app_session,lease_until,status,uncertain,response) "
                         "VALUES (%s,%s,%s,%s,%s,%s,clock_timestamp()+interval '90 seconds','running',false,%s)",
                         (attempt, job, name, n + 1, definition.role, session_id, Jsonb(cached) if cached else None))
            resources.record(conn, attempt, "reserved", candidate, (reservation.cost, reservation.tokens, reservation.calls))
            change(conn, job, "running")
            revision, = conn.execute("SELECT revision FROM catalyst_settings WHERE owner=%s", (owner,)).fetchone()
            flag = conn.execute("SELECT independent_review FROM maintenance_state WHERE id=1").fetchone()
            strict = bool(flag and flag[0])
            return dict(row=row, strict=strict, session_id=session_id, policy_revision=revision, context_limit=resources.CONTEXT_BYTES[policy["mode"]], spec=spec, definition=definition, connection=candidate, attempt=attempt, cached=cached,
                        parents=parents, retried=status == "interrupted", evidence=[complete[k]["evidence"] for k in spec["independent_of"]])
        if not running and len(complete) == len(row["plan"]):
            change(conn, job, "partial" if any(r["partial"] for r in complete.values()) else "completed")
        return None


def fenced(conn, registry, ticket, live):
    from . import recovery
    prior = ticket["row"]
    revision, = conn.execute("SELECT revision FROM catalyst_settings WHERE owner=%s FOR SHARE",
                             (prior["owner"],)).fetchone()
    if revision != ticket["policy_revision"]:
        raise Refused("settings_changed", 409)
    row = _row(conn, prior["owner"], prior["id"], True)
    active = conn.execute("SELECT 1 FROM catalyst_step WHERE job=%s AND attempt_id=%s AND status='running' "
                          "AND lease_until > clock_timestamp()", (row["id"], ticket["attempt"])).fetchone()
    if (not live() or ticket["session_id"] != recovery.holder() or not recovery.valid(conn, ticket["session_id"])
            or row["state"] != "running" or not active or row["deadline"] <= datetime.now(timezone.utc)):
        raise Refused("attempt_expired", 409)
    if row["intent"] == "deep_revision":
        from .revision import runtime
        runtime.fence(conn, registry, ticket)
    snap = verify(conn, registry, row)
    team_runtime.check_roles(conn, row["owner"], row["plan"], snap, job=row["id"])
    return snap


def execute(connect, registry, ticket, live):
    definition, candidate = ticket["definition"], ticket["connection"]
    row, attempt = ticket["row"], ticket["attempt"]

    def call(name, args):
        with connect() as conn, conn.transaction():
            snapshot = fenced(conn, registry, ticket, live)
            role_tools = snapshot.get("team", {}).get("tools", registry.role_tools(definition.role))
            if name not in permitted(snapshot["tools"], role_tools, definition.tools):
                raise Refused("forbidden", 403)
            with registry.boundary(conn, row["owner"], row["context"], snapshot["epoch"]):
                return registry.operations[name](conn, row["owner"], snapshot, args)

    observed = None
    measured_tokens = None

    def generate():
        nonlocal observed, measured_tokens
        if ticket["cached"]:
            with connect() as conn, conn.transaction():
                fenced(conn, registry, ticket, live)
                observed = attest.ModelEvidence(**ticket["cached"]["evidence"])
                resources.record(conn, attempt, "settled", candidate, (0, 0, 0),
                                 observed.model if observed.source == "observed" else None)
                return ticket["cached"]["text"]
        signin = candidate.client in adapters.SIGNIN
        if signin:
            # The owner's own Claude Code or Codex: no key leaves the database, the client keeps its own login.
            if candidate.calls != 1 or candidate.id != "signin":
                raise Refused("adapter_unavailable")
        elif (candidate.client not in adapters.PROVIDERS or candidate.calls != 1 or not candidate.tokens
              or candidate.id == "system"):
            raise Refused("adapter_unavailable")
        with connect() as conn, conn.transaction():
            fenced(conn, registry, ticket, live)
            keys = {} if signin else accounts.for_attempt(conn, provider=adapters.PROVIDERS[candidate.client],
                                                           account=candidate.id)
            if not conn.execute("UPDATE catalyst_step SET dispatched=true,uncertain=true WHERE attempt_id=%s AND NOT dispatched "
                                "RETURNING 1", (attempt,)).fetchone():
                raise Refused("already_dispatched", 409)
        try:
            text, observed, measured_tokens = registry.complete(candidate, keys, prompt, snapshot["inputs"],
                                                               ticket["parents"], attempt)
        except Refused as exc:
            if signin:
                # The owner's own client answered with a refusal (no login, a limit, a timeout): the outcome is
                # known and costs nothing, so the step fails plainly and the run leaves the 24-hour window.
                with connect() as conn, conn.transaction():
                    resources.record(conn, attempt, "settled", candidate, (0, None, getattr(exc, "runs", 1)))
                    conn.execute("UPDATE catalyst_step SET uncertain=false WHERE attempt_id=%s", (attempt,))
            raise
        with connect() as conn, conn.transaction():
            # The charge belongs to this attempt even when cancellation won the race.
            # A subscription run has no per-token price: it settles at 0 and counts as one run.
            resources.record(conn, attempt, "settled", candidate, (0 if signin else None, measured_tokens, 1),
                             observed.model if observed.source == "observed" else None)
            # Keep the authenticated response against its original scope. A crash
            # during the handler can replay it without another model submission.
            conn.execute("UPDATE catalyst_step SET response=%s WHERE attempt_id=%s",
                         (Jsonb({"connection": asdict(candidate), "evidence": asdict(observed), "text": text}), attempt))
        with connect() as conn, conn.transaction():
            fenced(conn, registry, ticket, live)
        return text

    try:
        with connect() as conn, conn.transaction():
            snapshot = fenced(conn, registry, ticket, live)
        if "role" in snapshot.get("team", {}):
            snapshot = {**snapshot, "inputs": team_runtime.filter_inputs(snapshot["team"]["role"], snapshot["inputs"])}
        if row["intent"] == "deep_revision":
            from .revision import runtime
            snapshot["inputs"] = runtime.read_inputs(connect, ticket)
            page_bytes = json.dumps([snapshot["inputs"], ticket["parents"]], ensure_ascii=False).encode()
            if len(page_bytes) > ticket["context_limit"]:
                raise Refused("input_limit")
        prompt = definition.instruction
        if ticket["retried"]:
            prompt = RESUME + "\n" + prompt
        out = definition.handle(Envelope(str(row["id"]), ticket["spec"]["key"], str(attempt), prompt,
                                         snapshot["inputs"], ticket["parents"], candidate, call, generate))
        if not isinstance(out, Outcome) or not isinstance(out.value, dict) or len(json.dumps(out.value)) > 64000:
            raise Refused("invalid_result")
        evidence = observed
        if candidate.client != "local" and (not isinstance(evidence, attest.ModelEvidence)
                                             or evidence.requested != candidate.model or evidence.client != candidate.client):
            raise Refused("model_unattested")
        # A second model is required only when the owner asked for independent review (Settings → Catalyst).
        # Otherwise a reviewer on the same model still runs separately and its result says so.
        independent = True
        for prior in ticket["evidence"]:
            if not prior or not evidence:
                raise Refused("independence_unverified")
            if not attest.independent(attest.ModelEvidence(**prior), evidence).ok:
                if ticket.get("strict", True) or not attest.separate(attest.ModelEvidence(**prior), evidence).ok:
                    raise Refused("independence_unverified")
                independent = False
        result = {"value": out.value, "partial": out.partial, "evidence": asdict(evidence) if evidence else None}
        if not independent:
            result["independent"] = False
        with connect() as conn, conn.transaction():
            fenced(conn, registry, ticket, live)
            if candidate.client == "local":
                resources.record(conn, attempt, "settled", candidate, (out.cost, out.tokens, out.calls))
            conn.execute("UPDATE catalyst_step SET status='completed',result=%s WHERE attempt_id=%s",
                         (Jsonb(result), attempt))
            if row["intent"] == "deep_revision":
                runtime.publish(conn, ticket, result, snapshot["inputs"])
                change(conn, row["id"], "running")
                return
            pending = conn.execute("SELECT count(*) FROM catalyst_step WHERE job=%s AND status='completed'",
                                   (row["id"],)).fetchone()[0]
            partial = conn.execute("SELECT 1 FROM catalyst_step WHERE job=%s AND result->>'partial'='true' LIMIT 1",
                                   (row["id"],)).fetchone()
            change(conn, row["id"], ("partial" if partial else "completed") if pending == len(row["plan"]) else "running")
    except Exception as exc:
        # Never store adapter errors (they may contain input or credentials).
        # An unknown bill retains its reservation. An expired ticket cannot publish.
        with connect() as conn, conn.transaction():
            curr = _row(conn, row["owner"], row["id"], True)
            if curr["state"] == "running":
                uncertain = conn.execute("SELECT dispatched AND NOT EXISTS (SELECT FROM catalyst_usage u "
                                         "WHERE u.attempt_id=s.attempt_id AND u.billing_event='settled') "
                                         "FROM catalyst_step s WHERE attempt_id=%s", (attempt,)).fetchone()[0]
                reason = exc.code if isinstance(exc, Refused) and exc.code in (
                    "invalid_result", "model_unattested", "scope_changed", "attempt_expired", "forbidden",
                    "settings_changed", "independence_unverified", "adapter_unavailable", "input_limit",
                    "output_limit", "incomplete_response", *adapters.REFUSED_TURN, "browser_isolation_unavailable",
                    "browser_timeout", "site_blocked", "browser_unavailable", "document_too_large", "unsupported_document",
                    "redirect_limit", "unverified_citation", "source_unavailable") else "executor_failed"
                updated = conn.execute("UPDATE catalyst_step SET status=%s,reason=%s WHERE attempt_id=%s AND status='running' "
                                       "AND lease_until > clock_timestamp() RETURNING 1",
                                       ("interrupted" if uncertain else "failed", reason, attempt)).fetchone()
                if (updated and not uncertain and reason in adapters.REFUSED_TURN and candidate.client in adapters.SIGNIN
                        and _fall_through(conn, curr, definition, attempt, reason)):
                    return
                if updated:
                    conn.execute("UPDATE catalyst_step SET status='interrupted' WHERE job=%s AND status='running'",
                                 (row["id"],))
                    if uncertain:
                        change(conn, row["id"], "waiting_user")
                        return
                    if row["intent"] == "deep_revision" and isinstance(exc, Refused) and exc.code in (
                        "source_unavailable", "input_limit",
                    ):
                        from .revision import runtime
                        runtime.skip_page(conn, ticket, exc.code)
                        return
                    change(conn, row["id"], "partial" if conn.execute(
                        "SELECT 1 FROM catalyst_step WHERE job=%s AND status='completed' LIMIT 1", (row["id"],)).fetchone()
                           else "failed")


@dataclass(frozen=True)
class StepCredit:
    role: str
    evidence: attest.ModelEvidence
    effort: str | None


@contextmanager
def source_step(conn, registry, owner, job, attempt_id):
    """Hold the scope and successful attempt through 03's revision/credits.from_step transaction."""
    with conn.transaction():
        row = _row(conn, owner, job, True)
        snap = verify(conn, registry, row)
        with registry.boundary(conn, owner, row["context"], snap["epoch"]):
            result = conn.execute("SELECT s.role,s.result->'evidence',r.effort FROM catalyst_step s "
                                  "JOIN catalyst_usage r ON r.attempt_id=s.attempt_id AND r.billing_event='reserved' "
                                  "WHERE s.job=%s AND s.attempt_id=%s AND s.status='completed'",
                                  (job, attempt_id)).fetchone()
            if not result or not result[1]:
                raise Refused("source_step_unavailable", 404)
            yield StepCredit(result[0], attest.ModelEvidence(**result[1]), result[2])
