"""Durable job graph, owner receipts and fenced attempts. External calls run after claim commits."""
from __future__ import annotations

import hashlib
import json
import uuid
from contextlib import contextmanager
from dataclasses import asdict, dataclass, replace
from datetime import datetime, timedelta, timezone

from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from ..agents import accounts, chat, chat_files
from ..ids import uuid7
from ..maintenance import attest
from . import adapters, orchestrator, resources, spending
from . import evidence as findings
from .team import runtime as team_runtime
from .dispatch import Connection, Envelope, Outcome, Refused, permitted

MAX_STEPS, MAX_EDGES, MAX_ATTEMPTS = 64, 128, 3
# A job whose input keeps changing stops re-planning and pauses for the owner.
MAX_REPLANS = 3
ACTIVE = ("queued", "running")
# What changed under an open job that plans again by itself: its inputs, its connections or its settings.
RENEWABLE = ("scope_changed", "selection_changed", "graph_changed", "finding_unavailable", "connection_required",
             "settings_changed", "file_input_limit")
TERMINAL = ("completed", "partial", "failed", "cancelled")
READS_FILES = ("chat", "compare", "specialist")      # intents whose model reads the attached files
WAITED = ("chat", "compare", "open", "specialist")   # intents whose answer the person waits for in the chat
# what a run is for in the journal of costs (spending); a kind that is not here is «other»
PURPOSES = {**dict.fromkeys(WAITED, "answer"), "research": "research", "deep_revision": "revision"}
# Days a job may take; one day unless named here. A deep revision of an ordinary crystal runs for days on the
# subscription's daily runs (plan 04 T3): it gets a month.
DEADLINE_DAYS = {"deep_revision": 30}
LIMITS = ("provider_limit", "runs_limit")
RENEW = ("key_changed", "amount_spent")
COUNTED = ("runs_limit", "key_budget")      # questions asked before any try: only another number or connection helps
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
    if len(levels) > resources.DEPTH[policy["mode"]] or orchestrator.sent(snap["inputs"]) > resources.CONTEXT_BYTES[policy["mode"]]:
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
    if row["state"] in TERMINAL:
        return settled(conn, registry, row)
    if row["intent"] == "research":
        from .research import recheck_origin
        recheck_origin(conn, registry, row)
    snap = registry.snapshot(conn, row["owner"], row["context"], row["intent"], row["snapshot"]["epoch"])
    if "team" in row["snapshot"]:
        snap["team"] = row["snapshot"]["team"]
    if snap != row["snapshot"]:
        raise Refused("scope_changed", 403)
    return snap


def settled(conn, registry, row):
    """A finished answer needs no connection, price, type rules or web settings any more: only its scope and epoch
    still hold and every source it read is still visible. Saving a finding keeps its own check of the target."""
    from .. import visibility
    with registry.boundary(conn, row["owner"], row["context"], row["snapshot"]["epoch"]):
        sources = [s for s in row["snapshot"]["inputs"].get("sources", []) if isinstance(s, dict) and "atom" in s]
        if sources and visibility.clean(conn, {"sources": sources}) != {"sources": sources}:
            raise Refused("source_unavailable", 403)
    return row["snapshot"]


def in_scope(conn, registry, row):
    """The job's crystals and permission epoch still hold (only its inputs or connections changed)."""
    try:
        with registry.boundary(conn, row["owner"], row["context"], row["snapshot"]["epoch"]):
            return True
    except Refused:
        return False


def _read(value):
    """What a model reads: the inputs without revision ids, revision numbers and record dates."""
    if isinstance(value, dict):
        return {k: _read(v) for k, v in value.items() if k not in ("revision", "number", "recorded_at")}
    if isinstance(value, list):
        return [_read(v) for v in value]
    return value


def _moved(value, moves):
    """A stored answer cited the earlier revisions of records whose text it read is unchanged: cite the new ones."""
    if isinstance(value, dict):
        out = {k: _moved(v, moves) for k, v in value.items()}
        if "atom" in value and value.get("revision") in moves and "number" in value:
            out["number"] = moves[value["revision"]][1]
        return out
    if isinstance(value, list):
        return [_moved(v, moves) for v in value]
    if isinstance(value, str):
        for old, (new, _) in moves.items():
            value = value.replace(old, new)
    return value


def _signins(snap):
    revision = snap.get("revision")
    listed = revision.get("connections", []) if isinstance(revision, dict) else []
    return {c.get("client") for c in listed if isinstance(c, dict) and c.get("client") in adapters.SIGNIN}


def _renewed(conn, registry, row):
    """The job's context as its records are now, or None (also for research, whose consent names its exact sources)."""
    if row["intent"] == "research":
        return None
    return renewed(conn, registry, row["owner"], row["context"], row["snapshot"]["epoch"])


def renewed(conn, registry, owner, context, epoch=None):
    """The context with its whole-record sources at the records' current revisions and the edges between its records
    as they are now, or None: nothing changed, or a source is a fragment the person chose."""
    if not isinstance(context.get("sources"), list):
        return None
    try:
        with registry.boundary(conn, owner, context, epoch):
            sources = orchestrator.renew(conn, context["sources"])
            graph = orchestrator.edges(conn, context["scope"]["atoms"]) if "edges" in context else None
    except Refused:
        return None
    if sources is None:
        return None
    fresh = {**context, "sources": sources, **({"edges": graph} if graph is not None else {})}
    return None if fresh == context else fresh


def replan(conn, registry, row, policy):
    """A changed input builds a new plan from the current snapshot instead of pausing the job.

    A record edited since the request is read again when the job named it whole; a fragment the person chose is
    not. A changed scope or permission epoch still refuses in verify, and so does a plan the current settings cannot
    build. A step that runs or whose paid call is uncertain is never repeated, so the job then keeps the old plan.

    Money: a step whose answer is stored (completed or not) keeps it while the model would read the same text; its
    citations move to the new revisions and the answer is replayed for nothing. A question that waits for the person
    is dropped and asked again with today's keys and prices. A job that asked, was answered, or lost a sign-in never
    again spends on a key without a question that names it («ask»); «wait» stays «wait». A job paused by the service
    goes back to the queue. Returns the row, re-planned or unchanged."""
    if row["intent"] == "deep_revision" or row["state"] in TERMINAL or row["replans"] >= MAX_REPLANS:
        return row
    context = row["context"]

    def current(ctx):
        if row["intent"] == "research":
            from .research import recheck_origin
            recheck_origin(conn, registry, {**row, "context": ctx})
        return registry.snapshot(conn, row["owner"], ctx, row["intent"], row["snapshot"]["epoch"])
    try:
        snap = current(context)
    except Refused as exc:
        if (exc.code not in ("selection_changed", "graph_changed")
                or (context := _renewed(conn, registry, row)) is None):
            return row
        try:
            snap = current(context)
        except Refused:
            return row
    if "team" in row["snapshot"]:
        snap["team"] = row["snapshot"]["team"]
    old = row["snapshot"]
    if snap == old or snap["scope"] != old["scope"]:
        return row
    if conn.execute("SELECT 1 FROM catalyst_step WHERE job=%s AND (status='running' OR (status='interrupted' "
                    "AND uncertain AND response IS NULL)) LIMIT 1", (row["id"],)).fetchone():
        return row
    try:
        plan = build(registry, row["intent"], snap, policy)
        team_runtime.check_roles(conn, row["owner"], plan, snap, job=row["id"])
    except Refused:
        return row
    kept = []
    if _read(snap["inputs"]) == _read(old["inputs"]):
        # the latest attempt of a step that has an answer: completed, or stored before a fence stopped it
        kept = [k for k, done in conn.execute(
            "SELECT DISTINCT ON (step) step,status='completed' OR response IS NOT NULL FROM catalyst_step "
            "WHERE job=%s AND step=ANY(%s) ORDER BY step,attempt DESC",
            (row["id"], [k for k in row["plan"] if k in plan])) if done]
        moves = {}
        fresh = {s["atom"]: s for s in snap["inputs"].get("sources", []) if isinstance(s, dict)}
        for src in old["inputs"].get("sources", []):
            new = fresh.get(src.get("atom")) if isinstance(src, dict) else None
            if new and new.get("revision") != src.get("revision") and isinstance(src.get("revision"), str):
                moves[src["revision"]] = (new["revision"], new.get("number"))
        if moves:
            for attempt, result, response in conn.execute(
                    "SELECT attempt_id,result,response FROM catalyst_step WHERE job=%s AND step=ANY(%s)",
                    (row["id"], kept)).fetchall():
                conn.execute("UPDATE catalyst_step SET result=%s,response=%s WHERE attempt_id=%s",
                             (Jsonb(_moved(result, moves)) if result is not None else None,
                              Jsonb(_moved(response, moves)) if response is not None else None, attempt))
    dropped = [k for k in row["plan"] if k not in kept]
    # only a re-plan that throws away a step already sent counts towards the limit (waiting re-plans are free)
    # (a refused free try is not one: only a stored answer or a charge)
    sent = conn.execute("SELECT 1 FROM catalyst_step s WHERE s.job=%s AND s.step=ANY(%s) AND (s.response IS NOT NULL "
                        "OR EXISTS (SELECT FROM catalyst_usage u WHERE u.attempt_id=s.attempt_id "
                        "AND u.billing_event='settled' AND (u.cost IS NULL OR u.cost>0))) LIMIT 1",
                        (row["id"], dropped)).fetchone()
    n = row["replans"] + (1 if sent else 0)
    conn.execute("UPDATE catalyst_step SET step=step||'~'||%s WHERE job=%s AND step=ANY(%s)",
                 (row["version"], row["id"], dropped))
    state, proposal, switch = row["state"], row["proposal"], row["switch"]
    asked = state == "waiting_user" or row["offered"] or bool(proposal and proposal.get("clients"))
    if switch is None and (asked or _signins(old) - _signins(snap)):
        switch = "ask"      # the next paid turn asks first, with today's keys and prices
    retry, consent = row["retry_at"], None
    timed = state == "waiting_budget" and proposal and proposal.get("waiting")
    tried = proposal and proposal.get("manual") and proposal["switch"] not in COUNTED
    if proposal and (tried or timed == "retry" or (timed == "subscription" and _signins(snap))):
        # a wait goes on at its own time, and the count of waits grows only after a real refused try; the key it
        # offers is named again at once, with today's keys and prices, so «continue» covers what the page names
        question = _question(registry, row, snap, plan, set(kept), policy, proposal["step"], proposal)
        consent = {"keys": question.pop("keys"), "cost": question["cost"], "left": question["total_cost"]}
        proposal = {**proposal, **question}
    elif state in ("waiting_user", "waiting_budget") or (state == "paused" and row["held"]):
        if state != "paused":
            _extend(conn, row)
        state, proposal, retry = "queued", None, None
    version, = conn.execute(
        "UPDATE catalyst_job SET context=%s,snapshot=%s,plan=%s,replans=%s,state=%s,proposal=%s,switch=%s,"
        "held=CASE WHEN %s='queued' THEN NULL ELSE held END,retry_at=%s,version=version+1 WHERE id=%s "
        "RETURNING version",
        (Jsonb(context), Jsonb(snap), Jsonb(plan), n, state, Jsonb(proposal) if proposal else None, switch,
         state, retry, row["id"])).fetchone()
    if consent is not None and consent["keys"]:
        # kept with the job as change() keeps it; a «continue» given earlier holds only for the same keys
        conn.execute("UPDATE catalyst_job SET consent=CASE WHEN switch IS DISTINCT FROM 'paid' THEN %s ELSE consent END "
                     "WHERE id=%s", (Jsonb(consent), row["id"]))
    return {**row, "context": context, "snapshot": snap, "plan": plan, "replans": n, "state": state,
            "proposal": proposal, "switch": switch, "held": None if state == "queued" else row["held"],
            "retry_at": retry, "version": version}


def receipt(row):
    return {"id": str(row["id"]), "state": row["state"], "version": row["version"]}


def about(row):
    """What the page needs to tell jobs apart and explain them: the kind, when it was made, the answer given to the
    paid key question in this job (paid | wait), whether a paid key was offered and why it was closed (job_deadline),
    and whether a desktop session can run it now (without one a queued job waits for the app)."""
    from . import recovery
    return {"intent": row["intent"], "created": int(row["created_at"].timestamp()), "switch": row["switch"],
            "offered": row["offered"], "ended": row["ended"], "held": row["held"], "session": recovery.live()}


def measured(context):
    """The context as the size check before planning sees it: the quotes of whole records (from the start of a
    field) do not count, because fit cuts them to the budget later and resolve holds them to orchestrator.SOURCES of
    4000 characters."""
    sources = context.get("sources")
    if not isinstance(sources, list) or len(sources) > orchestrator.SOURCES:
        return context
    return {**context, "sources": [
        {**s, "quote": ""} if isinstance(s, dict) and s.get("start") == 0 and isinstance(s.get("quote"), str)
        and len(s["quote"]) <= orchestrator.WHOLE else s for s in sources]}


def normalized(context):
    if not isinstance(context, dict) or "scope" not in context or orchestrator.sent(measured(context)) > 64000:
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


def create(conn, registry, owner, body, *, dialogue_files=False):
    if set(body) != {"client_key", "thread", "intent", "context", "limits"}:
        raise Refused("invalid_job")
    client, thread, intent = (key(body[k]) for k in ("client_key", "thread", "intent"))
    context, budget = normalized(body["context"]), resources.limits(body["limits"])
    if {"files", "file_bytes"} & context.keys() and not dialogue_files:
        raise Refused("invalid_context")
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
        try:
            snap = registry.snapshot(conn, owner, context, intent)
        except Refused as exc:
            # At creation the pages are too large. For an existing job the available input has changed.
            if exc.code == "file_input_limit":
                raise Refused(exc.code, 422) from exc
            raise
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
            conn.execute("INSERT INTO catalyst_job(id,owner,thread,intent,context,snapshot,limits,plan,work_key,"
                         "deadline) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,clock_timestamp()+make_interval(days => %s))",
                         (job, owner, thread, intent, Jsonb(context), Jsonb(snap), Jsonb(budget), Jsonb(plan), work,
                          DEADLINE_DAYS.get(intent, 1)))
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
            return {**receipt(row), **about(row), "state": item["state"], "report": report, "steps": [],
                    "held": reports.lost(row["state"], proposal) or row["held"], "proposal": proposal}
        row = replan(conn, registry, row, resources.settings(conn, owner))
        try:
            verify(conn, registry, row)
        except Refused as exc:
            if exc.code == "browser_policy_changed" and row["state"] == "waiting_user" and not row["proposal"]:
                # not ended, because the answer of a paid step is lost: the job says so and can be stopped
                return {**receipt(row), **about(row), "steps": _steps(conn, row), "proposal": None}
            # An open job whose crystals and epoch still hold stays visible. While a step runs it shows its state
            # and steps (it plans again by itself when the step ends); a job that stands still shows why, and Stop.
            if (row["state"] in TERMINAL or exc.code not in RENEWABLE or not in_scope(conn, registry, row)):
                raise
            edited = exc.code in ("selection_changed", "graph_changed")     # the old excerpts are not shown again
            if row["state"] in ACTIVE and row["replans"] < MAX_REPLANS and (edited or conn.execute(
                    "SELECT 1 FROM catalyst_step WHERE job=%s AND status='running' LIMIT 1", (job,)).fetchone()):
                return {**receipt(row), **about(row), "held": None,
                        "steps": [] if edited else _steps(conn, row), "proposal": None}
            held = row["held"] or ("replan_limit" if row["replans"] >= MAX_REPLANS
                                   else exc.code if exc.code in ("connection_required", "selection_changed",
                                                                 "finding_unavailable", "file_input_limit")
                                   else "input_changed")
            return {**receipt(row), **about(row), "held": held,
                    "steps": [] if edited else _steps(conn, row), "proposal": None}
        from . import dialogue
        return {**receipt(row), **about(row), **dialogue.saved(conn, row),
                "steps": _steps(conn, row), "proposal": row["proposal"]}


def _steps(conn, row):
    job = row["id"]
    steps = conn.execute("""
        SELECT s.step,s.attempt_id,s.attempt,s.role,s.status,s.result->'value',r.connection_id,r.client,r.requested_model,
               b.observed_model,r.effort,b.cost,b.tokens,b.calls,
               CASE WHEN s.status='interrupted' AND s.uncertain AND s.response IS NULL
                    THEN 'unconfirmed_dispatch' ELSE s.reason END
        FROM catalyst_step s JOIN catalyst_usage r ON r.attempt_id=s.attempt_id AND r.billing_event='reserved'
        LEFT JOIN catalyst_usage b ON b.attempt_id=s.attempt_id AND b.billing_event='settled'
        WHERE s.job=%s AND s.step=ANY(%s) ORDER BY s.step,s.attempt""", (job, list(row["plan"]))).fetchall()
    return [
        {"step": name, "attempt_id": str(attempt_id), "attempt": n, "role": role, "state": state,
         "result": findings.answer(value), "reason": reason,
         "label": row["snapshot"].get("team", {}).get("labels", {}).get(role, role),
         "connection": {"id": account, "client": client, "model": model, "effort": effort},
         "observed_model": observed, "usage": {"cost": cost, "tokens": tokens, "calls": calls}}
        for name, attempt_id, n, role, state, value, account, client, model, observed, effort, cost, tokens, calls, reason in steps]


def end(conn, job, reason):
    """The job ends for good with its reason (the browser rules a research was consented under changed): what is
    already answered is kept and shown (partial). With the answer of a paid step lost it does not end by itself: the
    person hears first that the payment may have gone through."""
    conn.execute("UPDATE catalyst_step SET status='interrupted' WHERE job=%s AND status='running'", (job,))
    lost = _lost(conn, job)
    conn.execute("UPDATE catalyst_job SET held=NULL,ended=%s WHERE id=%s", (None if lost else reason, job))
    if lost:
        change(conn, job, "waiting_user")
        return
    completed = conn.execute("SELECT 1 FROM catalyst_step WHERE job=%s AND status='completed' LIMIT 1", (job,))
    change(conn, job, "partial" if completed.fetchone() else "failed")


def _why(conn, registry, row, code):
    """The reason of a refusal as a held job keeps it."""
    if row["replans"] >= MAX_REPLANS:
        return "replan_limit"
    if code == "scope_changed" and in_scope(conn, registry, row):
        return "input_changed"      # its crystals are still open to it: only what it reads is other now
    return code


def hold(conn, registry, row, code):
    """The service, not the person, pauses the job: it keeps why and tries again in a minute."""
    code = _why(conn, registry, row, code)
    change(conn, row["id"], "paused")
    conn.execute("UPDATE catalyst_job SET held=%s,retry_at=now()+interval '1 minute' WHERE id=%s", (code, row["id"]))


def _may_pay(conn, registry, row, snap, policy):
    """Whether a step this check still has to run can go to a key."""
    from .revision import runtime
    return any(c.client in adapters.PROVIDERS for name in runtime.open_steps(conn, row)
               for c in resources.ordered(orchestrator.definition(registry, row["plan"][name]["kind"], snap), policy))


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
    # A question names its keys and price (keys, kept out of the page): «continue» covers exactly these. A new
    # question while the job holds a «continue» asks about other keys or prices, so that answer no longer holds.
    keys = None
    if proposal and "keys" in proposal:
        if proposal["keys"]:
            keys = {"keys": proposal["keys"], "cost": proposal.get("cost"), "left": proposal.get("total_cost")}
        proposal = {k: v for k, v in proposal.items() if k != "keys"}
    renew = state == "waiting_user" or (proposal or {}).get("switch") in RENEW
    conn.execute("UPDATE catalyst_job SET state=%s,version=version+1,proposal=%s,"
                 "retry_at=CASE WHEN %s THEN now()+interval '1 minute' END,"
                 "consent=CASE WHEN %s::jsonb IS NOT NULL AND (switch IS DISTINCT FROM 'paid' OR %s) "
                 "THEN %s::jsonb ELSE consent END,"
                 "switch=CASE WHEN %s::jsonb IS NOT NULL AND %s AND switch='paid' THEN 'ask' "
                 "ELSE switch END WHERE id=%s",
                 (state, Jsonb(proposal) if proposal else None, state == "waiting_budget",
                  Jsonb(keys) if keys else None, renew, Jsonb(keys) if keys else None,
                  Jsonb(keys) if keys else None, renew, job))


def signed_in(conn, owner, clients):
    """A fresh check of the program's own login wakes only its outstanding refusals for this owner."""
    if clients:
        conn.execute(
            "UPDATE catalyst_job j SET retry_at=now(),version=version+1,"
            "proposal=proposal||jsonb_build_object('signed_in',true),"
            "switch=CASE WHEN switch IS NULL OR switch='ask' THEN 'wait' ELSE switch END WHERE j.owner=%s "
            "AND j.proposal->>'signed_in' IS DISTINCT FROM 'true' "
            "AND j.state IN ('waiting_budget','waiting_user') "
            "AND j.proposal->>'switch'='provider_refused' AND EXISTS ("
            "SELECT FROM catalyst_step s JOIN catalyst_usage u ON u.attempt_id=s.attempt_id "
            "WHERE s.job=j.id AND s.reason='provider_refused' AND u.billing_event='reserved' AND u.client=ANY(%s) "
            "AND (j.free_after IS NULL OR u.recorded_at>=j.free_after))", (owner, clients))


def action(conn, registry, owner, job, body):
    if set(body) - {"action_key", "expected_version", "action", "proposal_id"} or not {
            "action_key", "action"} <= body.keys():
        raise Refused("invalid_action")
    action_key, op = key(body["action_key"]), key(body["action"])
    if op != "cancel" and "expected_version" not in body:
        raise Refused("invalid_action")
    if "expected_version" in body and type(body["expected_version"]) is not int:
        raise Refused("invalid_version")
    with conn.transaction():
        row = _row(conn, owner, job, True)
        # the version and state the page knows: a re-plan here must not refuse the resume
        seen, before = row["version"], row["state"]
        asked = row["proposal"] or {}
        resume = before in ("paused", "waiting_budget") or (
            before == "waiting_user" and (asked.get("manual") or asked.get("switch") in adapters.REFUSED_TURN))
        if op == "resume":
            # A fresh decision by the person allows another round of automatic re-plans.
            if resume and seen == body["expected_version"] and row["replans"]:
                conn.execute("UPDATE catalyst_job SET replans=0 WHERE id=%s", (job,))
                row = {**row, "replans": 0}
            row = replan(conn, registry, row, resources.settings(conn, owner))
        # a stop needs no check: it works in every state, also when the inputs or connections changed
        if op != "cancel" and (row["intent"] != "deep_revision" or op != "pause"):
            verify(conn, registry, row)
        prior = conn.execute("SELECT fingerprint,receipt FROM catalyst_decision WHERE job=%s AND action_key=%s",
                             (job, action_key)).fetchone()
        if prior:
            if digest(body) != prior[0]:
                raise Refused("key_conflict", 409)
            return prior[1]
        state = row["state"]
        if op == "cancel":
            if state in TERMINAL:
                return receipt(row)
        elif seen != body["expected_version"] or state in TERMINAL:
            raise Refused("state_conflict", 409)
        proposal = row["proposal"] or {}
        if op in ("pause", "cancel"):
            next_state = "paused" if op == "pause" else "cancelled"
            if op == "cancel" and conn.execute("SELECT 1 FROM catalyst_step WHERE job=%s AND status='completed' LIMIT 1",
                                               (job,)).fetchone():
                next_state = "partial"
            conn.execute("UPDATE catalyst_step SET status='interrupted' WHERE job=%s AND status='running'", (job,))
            conn.execute("UPDATE catalyst_job SET held=NULL WHERE id=%s", (job,))   # the person's own pause
            change(conn, job, next_state)
        elif op == "resume" and resume:
            # a resume tries the subscription again at once; a refusal then costs nothing and uses no attempt
            conn.execute("UPDATE catalyst_job SET free_after=now(),reset_at=NULL,held=NULL,waits=0 WHERE id=%s",
                         (job,))
            change(conn, job, "queued")
        elif op in ("confirm", "wait") and proposal.get("switch") and (
                state == "waiting_user" or (state == "waiting_budget" and proposal.get("clients") and
                                            (op == "confirm" or (proposal.get("waiting") == "subscription"
                                                                 and row["switch"] != "paid")))):
            # One answer per job, valid while the job lives (budgets are checked on every step anyway).
            if proposal["id"] != body.get("proposal_id"):
                raise Refused("proposal_expired", 409)
            # nothing to wait for when only a key can check, or while the runs of a day are set to nothing
            still = proposal["switch"] in ("independent_review", *RENEW, "key_budget") or (
                proposal["switch"] == "runs_limit" and proposal.get("manual"))
            if (op == "confirm" and not proposal.get("clients")) or (op == "wait" and still):
                raise Refused("invalid_transition", 409)
            conn.execute("UPDATE catalyst_job SET switch=%s WHERE id=%s", ("paid" if op == "confirm" else "wait", job))
            if op == "confirm":
                conn.execute("UPDATE catalyst_job SET consent=consent||jsonb_build_object('since',clock_timestamp()) "
                             "WHERE id=%s", (job,))
                change(conn, job, "queued")
            elif state == "waiting_budget":
                # «Wait» in News acknowledges the existing wait without pushing the retry back.
                conn.execute("UPDATE catalyst_job SET version=version+1 WHERE id=%s", (job,))
            else:
                # the person's own answer begins a new round of tries, also when the automatic ones are over
                _wait(conn, {**row, "waits": 0}, {k: v for k, v in proposal.items() if k != "manual"})
        else:
            raise Refused("invalid_transition", 409)
        if op in ("resume", "confirm"):
            _extend(conn, row)
        out = receipt(_row(conn, owner, job))
        if op == "cancel" and out["state"] == "partial":
            out["stopped"] = True          # otherwise indistinguishable from an earlier partial result
        conn.execute("INSERT INTO catalyst_decision VALUES (%s,%s,%s,%s)", (job, action_key, digest(body), Jsonb(out)))
        return out


WAITS = (15, 30, 60)        # minutes between tries of the subscription after «Подождать»
SOON = 3                    # minutes before a temporary failure is tried again by itself (twice)


def _extend(conn, row, start=None):
    """Time waiting for resources or for an answer is outside the job's execution window."""
    row["deadline"], = conn.execute(
        "UPDATE catalyst_job SET deadline=greatest(deadline,coalesce(%s,now())+make_interval(days => %s)) "
        "WHERE id=%s RETURNING deadline", (start, DEADLINE_DAYS.get(row["intent"], 1), row["id"])).fetchone()


def _wait(conn, row, proposal, *, runs_at=None, budget_at=None):
    now = datetime.now(timezone.utc)
    resets = [at for at in (row["reset_at"], runs_at) if at and at > now]
    retry = min(resets) if resets else now + timedelta(minutes=WAITS[min(row["waits"], len(WAITS) - 1)])
    exhausted = not resets and row["waits"] >= 6
    proposal = {k: v for k, v in proposal.items() if k not in ("signed_in", "retry_estimated")}
    if budget_at and (proposal.get("waiting") == "budget" or exhausted or budget_at <= retry):
        # The day of the key is closed: the wait names no key, so an answer given for one stays as it is.
        # Checking the rolling budget does not lift a refusal of the subscription.
        change(conn, row["id"], "waiting_budget",
               {"id": str(uuid7()), "step": proposal["step"], "switch": "key_budget", "clients": [], "cost": None,
                "waiting": "budget", "retry": int(budget_at.timestamp()),
                **({"will_ask": True} if proposal.get("will_ask") else {})})
        conn.execute("UPDATE catalyst_job SET retry_at=%s WHERE id=%s", (budget_at, row["id"]))
        _extend(conn, row, budget_at)
        return
    if exhausted:
        question = {k: v for k, v in proposal.items() if k not in ("waiting", "retry", "late")}
        change(conn, row["id"], "waiting_user", {**question, "id": str(uuid7()), "manual": True})
        return
    if not resets:
        proposal["retry_estimated"] = True
    change(conn, row["id"], "waiting_budget", {**proposal, "id": str(uuid7()), "waiting": "subscription",
                                               "retry": int(retry.timestamp())})
    conn.execute("UPDATE catalyst_job SET waits=%s,retry_at=%s,offered=offered OR %s WHERE id=%s",
                 (0 if resets else row["waits"] + 1, retry, bool(proposal.get("clients")), row["id"]))
    _extend(conn, row, retry)


def _free(conn, row, name):
    """Connections without payment per use that were refused in this job since the last wait: identity → (reason,
    when to try again). No login, a missing program or a limit keep the client out of the job (None). A temporary
    failure of this step is tried again by itself, twice, a few minutes apart; a completed turn starts the count
    again."""
    rows = conn.execute(
        "SELECT r.connection_id,r.client,r.requested_model,r.effort,s.reason,b.recorded_at,s.step FROM catalyst_step s "
        "JOIN catalyst_usage r ON r.attempt_id=s.attempt_id AND r.billing_event='reserved' "
        "JOIN catalyst_usage b ON b.attempt_id=s.attempt_id AND b.billing_event='settled' "
        "WHERE s.job=%s AND s.status='failed' AND s.reason=ANY(%s) "
        "AND (%s::timestamptz IS NULL OR b.recorded_at > %s) ORDER BY b.recorded_at",
        (row["id"], list(adapters.REFUSED_TURN), row["free_after"], row["free_after"])).fetchall()
    turns = dict(conn.execute(
        "SELECT r.client,max(b.recorded_at) FROM catalyst_step s "
        "JOIN catalyst_usage r ON r.attempt_id=s.attempt_id AND r.billing_event='reserved' "
        "JOIN catalyst_usage b ON b.attempt_id=s.attempt_id AND b.billing_event='settled' "
        "WHERE s.job=%s AND s.status='completed' GROUP BY r.client", (row["id"],)).fetchall())
    done = max(turns.values(), default=None)
    hard, temporary = {}, {}
    for *identity, reason, at, step in rows:
        # After «continue on the key» the answer covers the whole job: a client that kept failing stays out until
        # the next wait or resume, like a limit, instead of being tried again on every later step. A time-out the
        # client has recovered from (a later completed turn of it) does not count: the key is used only where the
        # person agreed to it, not for steps a working sign-in can do.
        if reason not in adapters.TEMPORARY:
            hard[tuple(identity)] = (reason, None)
        elif row["switch"] == "paid":
            if turns.get(identity[1]) is None or at > turns[identity[1]]:
                hard[tuple(identity)] = (reason, None)
        elif step == name and (done is None or at > done):
            n = temporary.get(tuple(identity), (0,))[0] + 1
            temporary[tuple(identity)] = (n, reason, at)
    now, out = datetime.now(timezone.utc), {}
    for identity, (n, reason, at) in temporary.items():
        retry = at + timedelta(minutes=SOON) if n < 3 and not row["waits"] else None
        if retry is None or retry > now:        # a temporary failure whose time has come is tried again
            out[identity] = (reason, retry)
    return out | hard


def _first(definition, policy, candidate, every):
    """The owner put this paid key first: the role is assigned to it, or the order puts it before every sign-in of
    the step (also when no sign-in was chosen at all)."""
    if resources.assigned(definition, policy) is not None:
        return True     # an assignment that no longer names a connection is not consent
    order = policy["order"]

    def rank(client):
        return order.index(client) if client in order else len(order)
    return all(rank(candidate.client) < rank(c.client) for c in every if c.client not in adapters.PROVIDERS)


def _balance(conn, row):
    """The agreed sum less settled charges and still outstanding reservations since this answer."""
    consent = row.get("consent") or {}
    if row["switch"] != "paid" or consent.get("left") is None or not consent.get("since"):
        return row
    used, = conn.execute(
        "SELECT coalesce(sum(coalesce(b.cost,r.cost)),0) FROM catalyst_step s "
        "JOIN catalyst_usage r ON r.attempt_id=s.attempt_id AND r.billing_event='reserved' "
        "LEFT JOIN catalyst_usage b ON b.attempt_id=s.attempt_id AND b.billing_event='settled' "
        "WHERE s.job=%s AND r.recorded_at>=%s::timestamptz", (row["id"], consent["since"])).fetchone()
    return {**row, "consent": {**consent, "left": consent["left"] - int(used)}}


def _covered(row, candidate, *, price_only=False):
    """The person's «continue on the key» named this connection and a price it does not exceed."""
    consent = row.get("consent") or {}
    named = [candidate.id, candidate.client] in consent.get("keys", [])
    cost = consent.get("cost")
    left = None if price_only else consent.get("left")
    return named and all(limit is None or (candidate.cost is not None and candidate.cost <= limit)
                         for limit in (cost, left))


def _consented(row, definition, policy, candidate, every):
    """A paid turn without a question: the owner assigned the role to the key, or the job never asked, never lost a
    sign-in, and the owner's order puts the key first (or no sign-in was connected)."""
    if row["switch"] == "paid":
        return _covered(row, candidate)
    if resources.assigned(definition, policy) is not None:
        return True
    return row["switch"] is None and not row["offered"] and _first(definition, policy, candidate, every)


def _pick(conn, row, name, definition, policy, prior=(), strict=False):
    """The connection for one step, by one rule. A paid turn runs without a question only when (a) the role is
    assigned to that key, (b) the owner's order puts the key before the sign-ins, (c) the owner chose no sign-in
    at all, or (d) the person answered «continue on the key» in this job. In every other case the job asks, once."""
    background = row["intent"] not in WAITED
    row = _balance(conn, row)
    spent = False
    every = resources.ordered(definition, policy)
    options, independent = every, None
    if strict and prior:
        # Independent review: never send or offer a turn on the checked step's model family, and never one whose
        # model cannot be confirmed (Codex does not report it).
        families = {attest.family(p.get("model") or p.get("requested") or "") for p in prior if p}
        other = [c for c in every if attest.family(c.model or "") not in families]
        options = [c for c in other if c.client != "codex"]
        if not options:
            return None, "independence_codex" if other else "independence_unavailable", None
        if (any(c.client not in adapters.PROVIDERS for c in every)
                and all(c.client in adapters.PROVIDERS for c in options)):
            independent = "independent_review"      # only a paid key is left for the check
    refused, reasons, soon, offer = _free(conn, row, name), [], None, None
    runs_at = budget_at = opens_at = None
    for candidate in options:
        paid = candidate.client in adapters.PROVIDERS
        if not paid and (out := refused.get((candidate.id, candidate.client, candidate.model, candidate.effort))):
            reasons.append(out[0])
            soon = min(soon or out[1], out[1]) if out[1] else soon
            continue
        state, opens = resources.admission(conn, row["owner"], row["id"], policy, row["limits"], candidate,
                                          background=background)
        if state == "busy":
            return None, "busy", None
        if state == "runs_limit":
            reasons.append(state)
            if opens:
                runs_at = min(runs_at or opens, opens)
            continue
        if state != "ready":
            if opens and (not paid or _consented(row, definition, policy, candidate, every)):
                budget_at = min(budget_at or opens, opens)
            elif opens:
                opens_at = min(opens_at or opens, opens)
            continue
        if not paid or _consented(row, definition, policy, candidate, every):
            return candidate, "ready", None
        if row["switch"] == "paid" and _covered(row, candidate, price_only=True):
            spent = True
        offer = offer or candidate
    # a job that already asked or was answered asks again before a key its answer did not name; «wait» waits, unless
    # no sign-in is left among the step's connections: then there is nothing to wait for
    lost = row["switch"] == "wait" and not any(c.client not in adapters.PROVIDERS for c in every)
    again = offer is not None and (row["switch"] in ("ask", "paid") or (row["switch"] is None and row["offered"])
                                   or lost)
    # One rule for a step that cannot start:
    #   rolling limits       -> the earliest free or already approved paid try
    #   the day of a key     -> its opening, also of one the person has not agreed to: it is offered then
    #   new price or sum     -> renew only the paid offer alongside that wait
    #   no possible reset    -> a question, with no expiry
    #   no named reset       -> at most six automatic waits, then the same question
    limit = "runs_limit" if runs_at else "provider_limit" if "provider_limit" in reasons else None
    renew = "amount_spent" if spent else None
    if offer and row["switch"] == "paid" and not spent and not independent:
        renew = "key_changed"
    reason = renew or independent or limit or (reasons[0] if reasons else ("key_changed" if again else None))
    if soon and not renew and all(soon < at for at in (budget_at, runs_at, row["reset_at"]) if at):
        return None, "waiting_budget", {"switch": reason, "waiting": "retry", "retry": soon}
    if limit:
        return None, "waiting_budget", {"switch": reason, "waiting": "subscription", "ready": bool(offer),
                                        "runs_at": runs_at, "budget_at": budget_at}
    will_ask = not budget_at and not reasons and not offer
    if will_ask:
        budget_at = opens_at
    if budget_at:
        return None, "waiting_budget", {"waiting": "budget", "budget_at": budget_at,
                                        **({"will_ask": True} if will_ask else {})}
    login = {}
    if reason == "provider_refused":
        login["signin_clients"] = sorted({key[1] for key, (why, _) in refused.items() if why == reason})
    if offer and reason and (row["switch"] is None or again or independent):
        return None, "waiting_user", {"switch": reason, "manual": reason in LIMITS, **login}
    if reasons and row["switch"] in ("wait", "paid") and "runs_limit" not in reasons:
        return None, "waiting_budget", {"switch": reason, "waiting": "subscription", "ready": bool(offer), **login}
    return None, "waiting_user", {"switch": reason or "key_budget", "ready": bool(offer),
                                  "manual": reason != "provider_refused", **login}


def _question(registry, row, snap, plan, complete, policy, name, proposal, *, pages=1):
    """Keep the per-step price for consent and older pages. Quote the whole unfinished plan separately."""
    paid, total = [], 0
    revision = row["intent"] == "deep_revision"
    for key, spec in plan.items():
        repeats = pages - int(key in complete)
        if revision:
            # Each page can need a second review. A partial review adds that step to this page's plan.
            if key.endswith("/reviewer"):
                repeats += pages - int(key in complete)
            elif key.endswith("/recheck"):
                repeats = int(key not in complete)
        if not repeats:
            continue
        definition = orchestrator.definition(registry, spec["kind"], snap)
        options = [c for c in resources.ordered(definition, policy) if c.client in adapters.PROVIDERS]
        paid.extend(options)
        total += repeats * max((c.cost or 0 for c in options), default=0)
    costs = [c.cost for c in paid]
    known = bool(costs) and None not in costs
    ready = proposal.get("ready", "clients" not in proposal or bool(proposal["clients"]))
    ready = ready and proposal.get("waiting") != "retry"
    clients = list(dict.fromkeys(c.client for c in paid)) if ready else []
    # A deep review hides steps, so name the refused programs on the question itself.
    signins = proposal.get("signin_clients")
    # keys: the exact connections the answer covers (change() keeps them with the job, not on the page)
    return {"id": str(uuid7()), "step": name, "switch": proposal["switch"], "clients": clients,
            **({"signin_clients": signins} if signins else {}),
            **({"manual": True} if proposal.get("manual") else {}),
            "cost": max(costs) if known else None, "total_cost": total if known else None,
            "keys": [list(k) for k in dict.fromkeys((c.id, c.client) for c in paid)] if clients else []}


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


def _lost(conn, job):
    """Whether the answer of a paid step did not come: it is never sent again, so nothing after it is paid either."""
    cut = conn.execute("SELECT attempt_id FROM catalyst_step WHERE job=%s AND status='interrupted' AND uncertain "
                       "AND response IS NULL", (job,)).fetchall()
    return any([not settle_signin(conn, attempt) for (attempt,) in cut])


def _refuse_before(conn, job, name, n, role, session_id, options, reason):
    """A step refused before any turn is sent: a failed attempt with its reason and a zero charge."""
    attempt = uuid7()
    conn.execute("INSERT INTO catalyst_step(attempt_id,job,step,attempt,role,app_session,lease_until,"
                 "status,uncertain,reason) VALUES (%s,%s,%s,%s,%s,%s,clock_timestamp(),'failed',false,%s)",
                 (attempt, job, name, n + 1, role, session_id, reason))
    if options:
        resources.record(conn, attempt, "reserved", options[0], (0, 0, 0))
        resources.record(conn, attempt, "settled", options[0], (0, 0, 0))


def claim(conn, registry, owner, job, live):
    from . import recovery
    with conn.transaction():
        session_id = recovery.holder()
        if not live() or not recovery.valid(conn, session_id):
            return None
        policy = resources.settings(conn, owner, lock=True)
        row = _row(conn, owner, job, True)
        proposal = row["proposal"] or {}
        limited = proposal.get("switch") in LIMITS and not proposal.get("manual")
        if limited and (row["state"] == "waiting_user" or
                        (row["state"] == "waiting_budget" and proposal.get("late"))):
            # Questions left by an older service also get their free retry.
            _wait(conn, row, {k: v for k, v in proposal.items() if k != "late"})
            return None
        if row["state"] in ("waiting_budget", "waiting_user"):
            # A question stays open. Only a scheduled retry, a login or a change of the budget wakes it.
            if not row["retry_at"] or row["retry_at"] > datetime.now(timezone.utc):
                return None
            if row["deadline"] <= datetime.now(timezone.utc):
                _extend(conn, row)
            if row["state"] == "waiting_user" or proposal.get("waiting") == "subscription":
                row["free_after"], = conn.execute("UPDATE catalyst_job SET free_after=now(),reset_at=NULL "
                                                  "WHERE id=%s RETURNING free_after", (job,)).fetchone()
                row["reset_at"] = None
            row["state"] = "queued"
        held = row["state"] == "paused" and row["held"]
        if row["state"] not in ACTIVE and not held:
            return None
        if held == "ready" and row["deadline"] <= datetime.now(timezone.utc):
            _extend(conn, row)      # only the person's answer is missing: a question has no deadline
        if row["deadline"] <= datetime.now(timezone.utc):
            conn.execute("UPDATE catalyst_step SET status='interrupted' WHERE job=%s AND status='running'", (job,))
            conn.execute("UPDATE catalyst_job SET ended='job_deadline' WHERE id=%s", (job,))
            completed = conn.execute("SELECT 1 FROM catalyst_step WHERE job=%s AND status='completed' LIMIT 1", (job,))
            change(conn, job, "partial" if completed.fetchone() else "failed")
            return None
        if held:
            # paused by the service (its input or connections changed), not by the person: each minute it plans
            # again and runs the checks of a claim; the reason kept is that of the last try, and only another one
            # is a new version of the job
            row = replan(conn, registry, row, policy)
            if row["state"] == "paused":
                try:
                    snap = verify(conn, registry, row)
                    team_runtime.check_roles(conn, owner, row["plan"], snap, job=row["id"])
                    if digest(build(registry, row["intent"], snap, policy)) != digest(row["plan"]):
                        raise Refused("plan_changed")
                    # nothing stands in the way now, but a check that can spend on a key waits for the person's press
                    lost = _lost(conn, job)
                    why = "ready" if row["intent"] == "deep_revision" and not lost and _may_pay(
                        conn, registry, row, snap, policy) else None
                except Refused as exc:
                    if exc.code == "browser_policy_changed":
                        end(conn, job, exc.code)        # held so by an earlier service: the old rules never come back
                        return None
                    why = _why(conn, registry, row, exc.code)
                if why:
                    conn.execute("UPDATE catalyst_job SET held=%s,retry_at=now()+interval '1 minute',"
                                 "version=version+(held<>%s)::int WHERE id=%s", (why, why, job))
                    return None
                conn.execute("UPDATE catalyst_job SET held=NULL WHERE id=%s", (job,))
                change(conn, job, "waiting_user" if lost else "queued")
            return None
        if row["state"] not in ACTIVE:
            return None
        try:
            row = replan(conn, registry, row, policy)
            snap = verify(conn, registry, row)
            team_runtime.check_roles(conn, owner, row["plan"], snap, job=row["id"])
            current = build(registry, row["intent"], snap, policy)
            if digest(current) != digest(row["plan"]):
                raise Refused("plan_changed")
        except Refused as exc:
            if row["intent"] != "deep_revision" and conn.execute(
                    "SELECT 1 FROM catalyst_step WHERE job=%s AND status='running' LIMIT 1", (job,)).fetchone():
                return None     # the running step ends first: its end stores the answer and plans again
            if exc.code == "browser_policy_changed":
                end(conn, job, exc.code)
                return None
            conn.execute("UPDATE catalyst_step SET status='interrupted' WHERE job=%s AND status='running'", (job,))
            hold(conn, registry, row, exc.code)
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
        # a refused turn that cost nothing is not one of a step's three attempts
        used = dict(conn.execute("SELECT step,count(*) FILTER (WHERE NOT (status='failed' AND reason=ANY(%s))) "
                                 "FROM catalyst_step WHERE job=%s GROUP BY step",
                                 (list(adapters.REFUSED_TURN), job)).fetchall())
        for name, spec in plan.items():
            status, n, _, uncertain, cached = latest.get(name, ("queued", 0, None, False, None))
            if status in ("completed", "running") or not set(spec["after"]) <= complete.keys():
                continue
            if status == "interrupted" and uncertain and cached is None:
                if not running:
                    change(conn, job, "waiting_user")
                return None
            if n >= 1000 or used.get(name, 0) >= MAX_ATTEMPTS:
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
                _refuse_before(conn, job, name, n, definition.role, session_id, resources.ordered(definition, policy),
                               "independence_unprovable")
                if not running:
                    change(conn, job, "partial" if complete else "failed")
                return None
            if cached:
                # a stored answer is replayed for nothing, also when its connection is gone
                candidate = next((c for c in resources.ordered(definition, policy)
                                  if asdict(c) == cached["connection"]), None) or Connection(**cached["connection"])
                reservation = replace(candidate, cost=0, tokens=0, calls=0)
                state = resources.available(conn, owner, row["id"], policy, row["limits"], reservation, background=False)
                proposal = None
                if state != "ready":
                    candidate = None
                    state = "waiting_budget" if state == "runs_limit" else state
            else:
                candidate, state, proposal = _pick(conn, row, name, definition, policy, prior,
                                                   strict=bool(flag and flag[0]))
                reservation = candidate
            if not candidate:
                # While another step of the job runs (research lanes) nothing changes: the question waits until
                # that step has finished and is settled, and the next claim asks it.
                if running or state == "busy":
                    return None
                if state in ("independence_unavailable", "independence_codex"):
                    _refuse_before(conn, job, name, n, definition.role, session_id,
                                   resources.ordered(definition, policy), state)
                    state = "failed"
                if state == "failed":
                    if proposal and proposal.get("ended"):
                        conn.execute("UPDATE catalyst_job SET ended=%s WHERE id=%s", (proposal["ended"], job))
                    change(conn, job, "partial" if complete else "failed")
                    return None
                denied = {"step": name, "role": definition.role, "reason": state}
                if denied not in row["denials"]:
                    conn.execute("UPDATE catalyst_job SET denials=denials || %s WHERE id=%s", (Jsonb([denied]), job))
                if proposal and proposal.get("waiting") == "budget":
                    _wait(conn, row, {**proposal, "step": name}, budget_at=proposal["budget_at"])
                    return None
                pages = 1
                if proposal and row["intent"] == "deep_revision":
                    # The preview's max_cost is not stored. Count the current and later pages, excluding reused ones.
                    pages, = conn.execute(
                        "SELECT count(*) FROM catalyst_snapshot_item i WHERE i.report=%s AND NOT EXISTS "
                        "(SELECT FROM catalyst_revision_unit u WHERE u.report=i.report AND u.atom=i.atom)",
                        (row["context"]["report"],)).fetchone()
                question = proposal and _question(registry, row, snap, plan, complete, policy, name, proposal,
                                                  pages=pages)
                if proposal and proposal.get("waiting") == "subscription":
                    _wait(conn, row, question, runs_at=proposal.get("runs_at"), budget_at=proposal.get("budget_at"))
                elif proposal and proposal.get("waiting") == "retry":
                    change(conn, job, state, {**question, "waiting": "retry",
                                              "retry": int(proposal["retry"].timestamp())})
                    conn.execute("UPDATE catalyst_job SET retry_at=%s WHERE id=%s", (proposal["retry"], job))
                else:
                    change(conn, job, state, question)
                    if question and question["clients"]:
                        conn.execute("UPDATE catalyst_job SET offered=true WHERE id=%s", (job,))
                return None
            parents = {k: complete[k]["value"] for k in spec["after"]}
            attempt = uuid7()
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
    if row["context"].get("files") and row["intent"] in ("chat", "compare"):
        if not conn.execute("SELECT 1 FROM catalyst_turn_job WHERE job=%s AND thread=%s::uuid AND files IS NOT NULL "
                            "FOR SHARE", (row["id"], row["thread"])).fetchone():
            raise Refused("source_unavailable", 409)
    if row["intent"] == "deep_revision":
        from .revision import runtime
        runtime.fence(conn, registry, ticket)
    try:
        snap = verify(conn, registry, row)
    except Refused as exc:
        # new browser rules end a research, but a step under way that reads no web page (its read is checked by
        # the rules themselves) still stores its answer: the job ends at its next claim and shows it
        if exc.code != "browser_policy_changed":
            raise
        snap = row["snapshot"]
    team_runtime.check_roles(conn, row["owner"], row["plan"], snap, job=row["id"])
    return snap


def _attachments(connect, registry, row, room):
    """Authorize each read against the still-linked question, never a caller's context."""
    with connect() as conn, conn.transaction():
        linked = conn.execute("SELECT h.login,t.files FROM catalyst_turn_job t "
                              "JOIN agent_chat_thread h ON h.id=t.thread WHERE t.job=%s AND h.id=%s::uuid",
                              (row["id"], row["thread"])).fetchone()
        if not linked or not linked[1]:
            raise Refused("source_unavailable", 404)
        try:
            files = [f["id"] for f in linked[1]]
            if files != chat_files.ids(row["context"]["files"]):
                raise Refused("source_unavailable", 404)
            attached = chat_files.load(conn, registry.chat_files, linked[0], files, scoped=True)
        except chat.ChatError as exc:
            raise Refused("source_unavailable", exc.status) from None
    # A sign-in has only the whole-page character limit already applied by load.
    docs = attached.documents
    if room is not None and orchestrator.sent(docs) > room:
        remaining = room - orchestrator.sent([{**d, "pages": []} for d in docs])
        for doc in docs:
            doc["read"] = 0
        try:
            chat_files.budget(docs, room=remaining)
        except chat.ChatError:
            raise Refused("input_limit") from None
    return docs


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
        if not signin and adapters.room(candidate, prompt, snapshot["inputs"], ticket["parents"]) < 16:
            # the request cannot hold the input: nothing is sent, nothing is owed, the step fails plainly (raised
            # after the commit: inside it the refusal would take the settlement back and the reservation would stay)
            with connect() as conn, conn.transaction():
                fenced(conn, registry, ticket, live)
                resources.record(conn, attempt, "settled", candidate, (0, 0, 0))
            raise Refused("input_limit")
        with connect() as conn, conn.transaction():
            fenced(conn, registry, ticket, live)
            keys = {} if signin else accounts.for_attempt(conn, provider=adapters.PROVIDERS[candidate.client],
                                                           account=candidate.id)
            if not conn.execute("UPDATE catalyst_step SET dispatched=true,uncertain=true WHERE attempt_id=%s AND NOT dispatched "
                                "RETURNING 1", (attempt,)).fetchone():
                raise Refused("already_dispatched", 409)
        try:
            with spending.journal(connect, asked=row["intent"] in WAITED, ref_kind="job", ref=row["id"],
                                  purpose=PURPOSES.get(row["intent"], "other")):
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
        prompt = definition.instruction
        if ticket["retried"]:
            prompt = RESUME + "\n" + prompt
        if row["context"].get("files") and row["intent"] in ("chat", "compare"):
            prompt += orchestrator.ATTACHMENT_PROMPT
            rest = {**snapshot["inputs"], "attached_files": []}
            room = None
            if candidate.client in adapters.PROVIDERS and candidate.tokens:
                room = adapters.room(candidate, prompt, rest, ticket["parents"]) - orchestrator.ANSWER_BYTES
            files = _attachments(connect, registry, row, room)
            snapshot = {**snapshot, "inputs": {**rest, "attached_files": files}}
        if row["intent"] in READS_FILES and snapshot["inputs"].get("documents"):
            # the model reads the attached files: their pages, not only their ids (orchestrator.read_documents); on
            # an API key as many as its request holds besides the rest and the answer, in UTF-8 bytes
            room = None
            if candidate.client in adapters.PROVIDERS and candidate.tokens:
                rest = {**snapshot["inputs"], "documents": [], "read": []}
                room = adapters.room(candidate, prompt, rest, ticket["parents"]) - orchestrator.ANSWER_BYTES
            pages, read = orchestrator.read_documents(connect, registry.store, snapshot["inputs"]["documents"],
                                                      max(room, 0) if room is not None else None)
            snapshot = {**snapshot, "inputs": {**snapshot["inputs"], "documents": pages, "read": read}}
        if row["intent"] == "deep_revision":
            from .revision import runtime
            snapshot["inputs"] = runtime.read_inputs(connect, ticket)
            page_bytes = json.dumps([snapshot["inputs"], ticket["parents"]], ensure_ascii=False).encode()
            if len(page_bytes) > ticket["context_limit"]:
                raise Refused("input_limit")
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
            if row["waits"]:
                conn.execute("UPDATE catalyst_job SET waits=0 WHERE id=%s", (row["id"],))
            if row["intent"] == "deep_revision":
                runtime.publish(conn, ticket, result, snapshot["inputs"])
                change(conn, row["id"], "running")
                return
            # steps of an earlier plan (renamed by replan) are not part of this one
            pending = conn.execute("SELECT count(*) FROM catalyst_step WHERE job=%s AND status='completed' "
                                   "AND step=ANY(%s)", (row["id"], list(row["plan"]))).fetchone()[0]
            partial = conn.execute("SELECT 1 FROM catalyst_step WHERE job=%s AND result->>'partial'='true' "
                                   "AND step=ANY(%s) LIMIT 1", (row["id"], list(row["plan"]))).fetchone()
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
                    "redirect_limit", "unverified_citation", "source_unavailable", "selection_changed",
                    "connection_required", "graph_changed", "finding_unavailable", "browser_policy_changed",
                    "file_input_limit",
                ) else "executor_failed"
                stored = conn.execute("SELECT response IS NOT NULL FROM catalyst_step WHERE attempt_id=%s",
                                      (attempt,)).fetchone()[0]
                if reason == "attempt_expired" and (stored or not uncertain or candidate is None
                                                       or candidate.client in adapters.SIGNIN):
                    # The app closed, the service paused or the lease was lost: that never ends a job, whatever its
                    # intent. A step that sent nothing, a free step or one whose answer is stored is interrupted and
                    # the next session goes on (replaying a stored answer for nothing); a paid call that was sent
                    # and has no answer stays uncertain below.
                    conn.execute("UPDATE catalyst_step SET status='interrupted',reason=%s WHERE attempt_id=%s "
                                 "AND status='running'", (reason, attempt))
                    if not conn.execute("SELECT 1 FROM catalyst_step WHERE job=%s AND status='running' LIMIT 1",
                                        (row["id"],)).fetchone():
                        change(conn, row["id"], "queued")
                    return
                updated = conn.execute("UPDATE catalyst_step SET status=%s,reason=%s WHERE attempt_id=%s AND status='running' "
                                       "AND lease_until > clock_timestamp() RETURNING 1",
                                       ("interrupted" if uncertain else "failed", reason, attempt)).fetchone()
                if updated and not uncertain and reason in adapters.REFUSED_TURN and candidate.client in adapters.SIGNIN:
                    # A refused turn of a client without payment per use is free and known. The job stays running
                    # (a parallel step is not cut off); the next claim picks another connection, retries, asks once
                    # or stops, by one rule (_pick).
                    if getattr(exc, "reset", None):
                        # with two subscriptions the earliest reset counts
                        conn.execute("UPDATE catalyst_job SET reset_at=CASE WHEN reset_at IS NULL OR reset_at <= now() "
                                     "OR reset_at > %s THEN %s ELSE reset_at END WHERE id=%s",
                                     (exc.reset, exc.reset, row["id"]))
                    return
                renewable = row["intent"] != "deep_revision" and reason in RENEWABLE
                # (a research whose browser rules changed ends, but the other lane's answer is kept: it settles first)
                if updated and (renewable or reason == "browser_policy_changed") and not uncertain and conn.execute(
                        "SELECT 1 FROM catalyst_step WHERE job=%s AND status='running' LIMIT 1", (row["id"],)).fetchone():
                    # a parallel step is in flight: it settles first, then the job plans again and replays both
                    # stored answers for nothing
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
                    if renewable:
                        # the input, the connections or the settings changed under the step: plan again from the
                        # current snapshot; a stored answer is kept and replayed, never paid again
                        fresh = replan(conn, registry, curr, resources.settings(conn, row["owner"]))
                        if fresh["version"] != curr["version"] or reason == "settings_changed":
                            change(conn, row["id"], "queued")
                            return
                        # it cannot plan now (no connection, a chosen fragment changed): it waits with its answer
                        hold(conn, registry, curr, reason)
                        return
                    if reason == "browser_policy_changed":
                        conn.execute("UPDATE catalyst_job SET ended=%s WHERE id=%s", (reason, row["id"]))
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
