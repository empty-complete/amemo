"""Owner settings and reservations. All admission decisions take the same owner row lock."""
from __future__ import annotations

from dataclasses import asdict

from psycopg.types.json import Jsonb

from . import spending
from .dispatch import Refused

DIMENSIONS = ("cost", "tokens", "calls")
MODES = {"economy": (1, 8), "balanced": (2, 32), "quality": (4, 64)}
CONTEXT_BYTES = {"economy": 8192, "balanced": 32768, "quality": 65536}
DEPTH = {"economy": 3, "balanced": 8, "quality": 16}
PRIORITY = ("claude-code", "codex", "opencode", "claude-api", "codex-api")
SIGNIN = ("claude-code", "codex")
# cost bounds API keys: cents of a rolling day, 0 — nothing is spent. tokens and calls bound them further only when a
# number is set; 0 is no limit, the money alone holds. A subscription has no per-token price: its runs are counted
# separately ("runs", per rolling 24 hours), each run bounded in time by the adapter. Background work gives way to every
# start: jobs, chat, cards and passes together. A job the person waits for is held back only by the steps of jobs.
# enabled — the rollback switch (plans 02–04): off stops new jobs; running ones finish or are cancelled.
# followups — «Вопросы под ответом» of the chat (agents.chat.preferences): off, the model is not asked for them.
DEFAULTS = {"mode": "balanced", "currency": "USD", "cost": 0, "tokens": 0, "calls": 0, "runs": 40,
            "chat_reserve": 0, "parallel": 2, "order": list(PRIORITY), "roles": {}, "enabled": True,
            "followups": True}


def runs_reserve(policy):
    """Runs of the day kept for jobs that are not background (questions in the chat): a quarter of them."""
    return policy["runs"] // 4


def background_runs(policy):
    """Runs of the day a background job may use."""
    return policy["runs"] - runs_reserve(policy)


def job_runs(conn, owner):
    """Runs of Claude Code and Codex in the last 24 hours that were steps of jobs, by the ledger: a step holds its run
    until it is settled."""
    return int(conn.execute(
        """SELECT coalesce(sum(coalesce(b.calls,r.calls)),0) FROM catalyst_job j JOIN catalyst_step s ON s.job=j.id
           JOIN catalyst_usage r ON r.attempt_id=s.attempt_id AND r.billing_event='reserved'
           LEFT JOIN catalyst_usage b ON b.attempt_id=s.attempt_id AND b.billing_event='settled'
           WHERE j.owner=%s AND r.client=ANY(%s)
             AND (b.attempt_id IS NULL OR b.recorded_at > now()-interval '24 hours')""",
        (owner, list(SIGNIN))).fetchone()[0])


def runs_used(conn, owner):
    """Every run of Claude Code and Codex in the last 24 hours: the steps of jobs, and the other starts by the
    journal."""
    return job_runs(conn, owner) + spending.runs_today(conn)


def owner_of(conn, agent):
    """The owner of the jobs and settings of agent, the person this computer writes as: app.state.catalyst_owner."""
    base = conn.execute("SELECT value #>> '{}' FROM meta WHERE key='base_id'").fetchone()[0]
    return f"{base}/{agent}"


def background_left(conn, agent):
    """Runs of the day left for work nobody asked for; agent — the person this computer writes as."""
    owner = owner_of(conn, agent)
    return background_runs(settings(conn, owner)) - runs_used(conn, owner)


def admit(remaining, reserve, upper_bound, needs_consent):
    if reserve < 0 or (upper_bound is not None and upper_bound < 0):
        raise ValueError("invalid_budget")
    if needs_consent:
        return "waiting_user"
    if remaining is not None and (upper_bound is None or upper_bound + reserve > remaining):
        return "waiting_budget"
    return "ready"


def limits(data, *, settings=False):
    keys = {*DIMENSIONS, "parallel"} | (set(DEFAULTS) if settings else set())
    if not isinstance(data, dict) or data.keys() - keys:
        raise Refused("invalid_limits")
    for key in (*DIMENSIONS, "parallel", "chat_reserve", "runs"):
        if key in data and (type(data[key]) is not int or not 0 <= data[key] <= 10**12):
            raise Refused("invalid_limits")
    if not 1 <= data.get("parallel", 1) <= 4:
        raise Refused("invalid_limits")
    if any(key in data and type(data[key]) is not bool for key in ("enabled", "followups")):
        raise Refused("invalid_limits")
    return data


def settings(conn, owner, *, lock=False):
    # A plain read takes no row lock: inspect() and action() read the settings while they hold a job row, and
    # configure() locks the settings before the jobs. INSERT … ON CONFLICT would wait for an open update of the
    # settings row and close a cycle, so it runs only when the row is missing.
    query = "SELECT policy FROM catalyst_settings WHERE owner=%s" + (" FOR UPDATE" if lock else "")
    row = None if lock else conn.execute(query, (owner,)).fetchone()
    if row is None:
        conn.execute("INSERT INTO catalyst_settings (owner) VALUES (%s) ON CONFLICT DO NOTHING", (owner,))
        row = conn.execute(query, (owner,)).fetchone()
    return DEFAULTS | row[0]


def configure(conn, owner, registry, body):
    limits(body, settings=True)
    with conn.transaction():
        before = settings(conn, owner, lock=True)
        result = before | body
        order, roles = result["order"], result["roles"]
        if (result["mode"] not in tuple(MODES) or result["currency"] != "USD"
                or not isinstance(order, list) or not all(isinstance(s, str) for s in order)
                or len(order) != len(PRIORITY) or set(order) != set(PRIORITY)
                or not isinstance(roles, dict)):
            raise Refused("invalid_settings")
        # Only the assignments this request changes are checked; a stored one that no longer names a connection
        # (the keeper's model changed, a key was removed) is dropped instead of refusing every other change.
        options = choices(registry, conn)
        roles = result["roles"] = dict(roles)

        def valid(role, assignment):
            return isinstance(assignment, dict) and (assignment in options.get(role, []) or (
                assignment.get("client") in SIGNIN
                and any(c["client"] == assignment["client"] for c in options.get(role, []))))
        for role, assignment in list(roles.items()):
            if valid(role, assignment):
                continue
            if before["roles"].get(role) == assignment:
                del roles[role]
            else:
                raise Refused("invalid_assignment")
        if result != before:
            # The stop switch refuses only new jobs; the order and the limits are read again whenever the next step
            # picks its connection: a step already running is fenced on the revision and must not end because one
            # of them moved. The questions under an answer of the chat are nothing to a job.
            def fenced(policy):
                out = {k: v for k, v in policy.items()
                       if k not in ("enabled", "order", "cost", "tokens", "calls", "runs", "chat_reserve", "parallel",
                                    "followups")}
                out["roles"] = {r: a for r, a in policy["roles"].items() if valid(r, a)}
                return out

            bump = ", revision=revision+1" if fenced(result) != fenced(before) else ""
            conn.execute("UPDATE catalyst_settings SET policy=%s" + bump + " WHERE owner=%s", (Jsonb(result), owner))
            conn.execute("UPDATE catalyst_job SET retry_at=now() WHERE owner=%s AND state='waiting_budget'", (owner,))
            # A question no press can move: a greater number helps it, and so does another connection of the step. The
            # job only looks again; a paid turn still needs its consent.
            moved = order != before["order"] or roles != before["roles"]
            wake = ["runs_limit"] if moved or result["runs"] > before["runs"] else []
            if moved or result["cost"] > before["cost"] or result["chat_reserve"] < before["chat_reserve"] or any(
                    before[k] and (not result[k] or result[k] > before[k]) for k in ("calls", "tokens")):
                wake.append("key_budget")
            if wake:
                conn.execute("UPDATE catalyst_job SET retry_at=now() WHERE owner=%s AND state='waiting_user' "
                             "AND proposal->>'switch'=ANY(%s)", (owner, wake))
        return result


def usage(conn, owner, *, snapshot=None):
    """Aggregate the owner's last day of work. Never return inputs, keys, or record identifiers."""
    from . import scope

    principal = owner.partition("/")[2]
    allowed, epoch = scope.policy_for(conn, principal)
    crystals = [str(c) for c, mode in allowed.items() if mode != "deny"]
    # Count one acceptance per successful attempt with findings, even when a
    # finding was saved several times. Saving a human rewrite isn't acceptance.
    rows = conn.execute("""
        WITH eligible AS (
            SELECT j.id,j.denials FROM catalyst_job j
            WHERE j.owner=%s AND j.intent<>'usage' AND j.created_at >= now()-interval '24 hours'
              AND j.snapshot->'epoch'=%s AND j.snapshot->'scope'->'crystals' <@ %s
              AND (%s::jsonb IS NULL OR j.snapshot=%s)
        ), measured AS (
            SELECT s.role, count(*) AS attempts, count(*) FILTER (WHERE s.status='completed') AS completed,
                   count(*) FILTER (WHERE s.status='failed') AS failed,
                   CASE WHEN count(u.cost)=count(*) THEN sum(u.cost) END AS cost,
                   CASE WHEN count(coalesce(u.cost,r.cost))=count(*) THEN sum(coalesce(u.cost,r.cost)) END AS ceiling,
                   CASE WHEN count(u.tokens)=count(*) THEN sum(u.tokens) END AS tokens,
                   CASE WHEN count(u.calls)=count(*) THEN sum(u.calls) END AS calls,
                   count(*) FILTER (WHERE s.status='completed' AND s.result->'value'->'findings'->0 IS NOT NULL)
                       AS offered,
                   count(*) FILTER (WHERE s.status='completed' AND s.result->'value'->'findings'->0 IS NOT NULL
                       AND EXISTS (SELECT 1 FROM catalyst_text_proposal p WHERE p.job=s.job
                           AND p.plan->>'attempt'=s.attempt_id::text AND p.receipt IS NOT NULL
                           AND p.plan->>'human'='false')) AS accepted
            FROM eligible j JOIN catalyst_step s ON s.job=j.id
            JOIN catalyst_usage r ON r.attempt_id=s.attempt_id AND r.billing_event='reserved'
            LEFT JOIN catalyst_usage u ON u.attempt_id=s.attempt_id AND u.billing_event='settled'
            WHERE s.status<>'running' GROUP BY s.role
        ), denied AS (
            SELECT d->>'role' AS role,count(*) AS refused FROM eligible j, jsonb_array_elements(j.denials) d
            GROUP BY d->>'role'
        )
        SELECT role, attempts, completed, failed, refused, cost, ceiling, tokens, calls, offered, accepted
        FROM measured FULL JOIN denied USING(role) ORDER BY role
        """, (owner, Jsonb(epoch), Jsonb(crystals), Jsonb(snapshot) if snapshot is not None else None,
              Jsonb(snapshot))).fetchall()
    def amount(value, attempts):
        return int(value) if value is not None else (None if attempts else 0)

    return [dict(role=role, attempts=n or 0, completed=completed or 0, failed=failed or 0, refused=refused or 0,
                 cost=amount(cost, n), cost_ceiling=amount(ceiling, n), tokens=amount(tokens, n), calls=amount(calls, n),
                 accepted_fraction=accepted / offered if offered else None)
            for role, n, completed, failed, refused, cost, ceiling, tokens, calls, offered, accepted in rows]


def identity(connection):
    return {k: connection[k] for k in ("id", "client", "model", "effort")}


def choices(registry, conn=None):
    out = {}
    for name, step in registry.steps.items():
        if name == "team_specialist":
            continue  # owner-local bindings are managed in the team builder
        role = out.setdefault(step.role, [])
        if name in registry.dynamic_connections:
            try:
                options = registry.dynamic_connections[name](conn) if conn is not None else ()
            except Refused:
                options = ()
        else:
            options = step.connections
        for option in options:
            item = identity(asdict(option))
            if item not in role:
                role.append(item)
    return out


def matches(assignment, connection):
    """A role assignment names this connection. A sign-in follows the keeper's model and effort, so it is matched
    by its client; a key by its exact identity."""
    if assignment.get("client") in SIGNIN:
        return connection.client == assignment["client"]
    return identity(asdict(connection)) == assignment


def assigned(definition, policy):
    """The connections the owner assigned to this role, or None when nothing is assigned or the assignment no longer
    names any connection (then the owner's order counts and nothing is taken as consent for a key). The exact stored
    identity wins: with two models of one sign-in (the keeper and a separate reviewer on Claude Code) the role runs on
    the one chosen; the match by client is only for a sign-in whose model has changed since."""
    fixed = policy["roles"].get(definition.role)
    if fixed is None:
        return None
    exact = [c for c in definition.connections if identity(asdict(c)) == fixed]
    return exact or [c for c in definition.connections if matches(fixed, c)] or None


def live(roles, connections):
    """The role assignments that still name one of these connections (identity dicts). A stale one changes nothing
    the owner runs, so it stays out of the fingerprints that stop running work (the revision's method and the
    settings revision): dropping or keeping it must not end a deep revision or a running step."""
    def named(assignment, c):
        if not isinstance(assignment, dict):
            return False
        if assignment.get("client") in SIGNIN:
            return c.get("client") == assignment["client"]
        return identity(c) == assignment
    return {role: a for role, a in roles.items() if any(named(a, c) for c in connections)}


def ordered(definition, policy):
    options = list(definition.connections)
    fixed = assigned(definition, policy)
    if fixed is not None:
        return fixed
    order = policy["order"]
    return sorted(options, key=lambda c: order.index(c.client) if c.client in order else len(order))


def available(conn, owner, job, policy, budget, conn_spec, *, background):
    return admission(conn, owner, job, policy, budget, conn_spec, background=background)[0]


def admission(conn, owner, job, policy, budget, conn_spec, *, background):
    """State and the first time a charge holding this turn can leave the rolling day. A job ceiling,
    or a turn too large even for an empty day, has no reset time."""
    # Job ceilings last for the job. The owner's window is rolling 24h, with
    # outstanding/uncertain reservations retained until billing is reconciled.
    row = conn.execute(
        """WITH ledger AS (
             SELECT j.id=%s AS same_job, s.status='running' AS active, r.client=ANY(%s) AS signin,
                    (b.attempt_id IS NULL OR b.recorded_at > now()-interval '24 hours') AS in_window,
                    CASE WHEN b.attempt_id IS NOT NULL THEN b.recorded_at + interval '24 hours'
                         WHEN s.status='running' THEN now() + interval '1 minute' END AS opens,
                    coalesce(b.cost,r.cost) AS cost, coalesce(b.tokens,r.tokens) AS tokens,
                    coalesce(b.calls,r.calls) AS calls
             FROM catalyst_job j JOIN catalyst_step s ON s.job=j.id
             JOIN catalyst_usage r ON r.attempt_id=s.attempt_id AND r.billing_event='reserved'
             LEFT JOIN catalyst_usage b ON b.attempt_id=s.attempt_id AND b.billing_event='settled'
             WHERE j.owner=%s AND (j.id=%s OR b.attempt_id IS NULL OR b.recorded_at > now()-interval '24 hours'))
           SELECT count(*) FILTER (WHERE active), count(*) FILTER (WHERE active AND same_job),
                  coalesce(sum(cost) FILTER (WHERE in_window),0), coalesce(sum(tokens) FILTER (WHERE in_window),0),
                  coalesce(sum(calls) FILTER (WHERE in_window AND NOT signin),0),
                  coalesce(sum(cost) FILTER (WHERE same_job),0),
                  coalesce(sum(tokens) FILTER (WHERE same_job),0), coalesce(sum(calls) FILTER (WHERE same_job),0),
                  min(opens) FILTER (WHERE in_window AND cost>0), min(opens) FILTER (WHERE in_window AND tokens>0),
                  min(opens) FILTER (WHERE in_window AND calls>0 AND NOT signin),
                  min(opens) FILTER (WHERE in_window AND calls>0 AND signin)
           FROM ledger""", (job, list(SIGNIN), owner, job)).fetchone()
    if row[0] >= min(policy["parallel"], MODES[policy["mode"]][0]) or row[1] >= budget.get("parallel", 4):
        return "busy", None
    signin = conn_spec.client in SIGNIN
    if signin:
        # A quarter of the day's runs stays for the open chat.
        used, reserve = (runs_used(conn, owner), runs_reserve(policy)) if background else (job_runs(conn, owner), 0)
        if admit(policy["runs"], reserve, conn_spec.calls, False) != "ready":
            return "runs_limit", None
        if admit(max(policy["runs"] - used, 0), reserve, conn_spec.calls, False) != "ready":
            retry = row[11]
            if background:
                other, = conn.execute(
                    "SELECT min(started_at)+interval '24 hours' FROM model_run WHERE started_at>now()-interval "
                    "'24 hours' AND client=ANY(%s) AND ref_kind IS DISTINCT FROM 'job' "
                    "AND (reason IS NULL OR reason<>ALL(%s))", (list(SIGNIN), list(spending.UNUSED))).fetchone()
                if other:
                    retry = min(other, retry or other)
            return "runs_limit", retry
    opens = []
    for i, key in enumerate(DIMENSIONS):
        upper = getattr(conn_spec, key)
        if upper == 0 or (signin and key == "calls"):
            continue    # a turn that uses none of it is not held back by it (a sign-in's calls are its runs)
        if key in budget and admit(budget[key] - row[5+i], 0, upper, False) != "ready":
            return "waiting_budget", None
        if key == "cost" or policy[key]:
            reserve = policy["chat_reserve"] if background and key == "tokens" else 0
            if admit(policy[key] - row[2+i], reserve, upper, False) != "ready":
                if admit(policy[key], reserve, upper, False) != "ready" or not row[8+i]:
                    return "waiting_budget", None
                opens.append(row[8+i])
    return ("waiting_budget", min(opens)) if opens else ("ready", None)


def record(conn, attempt, event, spec, amounts, observed=None):
    if any(v is not None and (type(v) is not int or not 0 <= v <= 10**15) for v in amounts):
        raise Refused("invalid_usage")
    values = (spec.id, spec.client, spec.model, observed, spec.effort, *amounts)
    row = conn.execute(
        """INSERT INTO catalyst_usage(attempt_id,billing_event,connection_id,client,requested_model,
                                     observed_model,effort,cost,tokens,calls)
           VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING RETURNING 1""",
        (attempt, event, *values)).fetchone()
    if not row:
        prior = conn.execute("SELECT connection_id,client,requested_model,observed_model,effort,cost,tokens,calls "
                             "FROM catalyst_usage WHERE attempt_id=%s AND billing_event=%s", (attempt, event)).fetchone()
        if prior != values:
            raise Refused("billing_conflict", 409)
