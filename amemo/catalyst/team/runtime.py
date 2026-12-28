"""Pin definition and style at admission; verify the live assignment at every execution boundary."""

from dataclasses import replace

from .. import orchestrator

from ..builtins import ROLES
from ..dispatch import Connection, Refused, Step, StepType
from . import registry, styles


def register(runtime):
    # Reuse the installed text-only adapter and checked findings contract.
    original = runtime.steps["dialectician"]
    protocol = (
        "Use only the supplied data. Return JSON with a findings array. For each finding include "
        "kind, claim, status, limitations, alternative, action and evidence. A citation uses the exact "
        "atom, revision, field, language, quote and absolute Unicode start and end offsets.\n"
        + orchestrator.PROTOCOL_FILES
    )
    runtime.register_step("team_specialist", StepType("analyst", protocol, frozenset(), original.handle))
    runtime.dynamic_connections["team_specialist"] = runtime.dynamic_connections["dialectician"]

    def resolve(conn, owner, context):
        snap = orchestrator.resolve(conn, owner, context, allow_empty=True)
        # the role's own instructions come on top of the protocol: room for them is kept as for a long one
        return orchestrator.fitted(conn, owner, snap, runtime.dynamic_connections["team_specialist"](conn),
                                   [runtime.steps["team_specialist"].instruction + " " * ROLE_TEXT])

    runtime.register_dialogue_intent(
        "specialist", lambda snap: [Step("specialist", "team_specialist")], resolve=resolve
    )


ROLE_TEXT = 5000    # bytes kept for the own instructions of a role (its prompt, 2400 characters) on an API key

# the roles of the comparison answer through compare; these built-in roles are inner steps of research and of the
# ontology wizard and have no answer of their own to a person: «$» does not offer them
COMPARING = frozenset({"catalyst", "dialectician", "reviewer"})
INNER = frozenset({"researcher", "ontologist"})


def filter_inputs(role, inputs):
    allowed = role["sources"]
    result = dict(inputs)
    if "selection" not in allowed:
        result.update(sources=[], edges=[], recorded_at={})
    if "draft" not in allowed:
        result["drafts"] = []
    if "document" not in allowed:
        result["documents"] = []
    result["mentions"] = []
    return result


def told(config, key) -> str:
    return registry.told(config.get("tasks", {}).get(key))


def room(conn, owner) -> str:
    """As many spaces as the longest rewritten task takes: a question to a key leaves room for it."""
    tasks = registry.config_for(conn, owner).get("tasks", {}).values()
    return " " * max((len(registry.told(t).encode()) for t in tasks), default=0)


def pin(conn, runtime, owner, context, intent, snap):
    if intent not in runtime.dialogue_intents:
        return
    config = registry.config_for(conn, owner)
    ids = [m["id"] for m in context.get("mentions", []) if m["kind"] == "role"]
    if ids:
        known = registry.aliases(conn, owner, runtime)
        if any(key not in known for key in ids):
            raise Refused("role_unavailable", 409)
    language = (
        context.get("ui_language", "system") if config.get("language", "system") == "system" else config["language"]
    )
    if language not in ("system", "en", "ru"):
        raise Refused("invalid_language")
    style = styles.prompt({**config, "language": language})
    instructions = {
        step.kind: runtime.steps[step.kind].instruction + told(config, runtime.steps[step.kind].role)
        for step in runtime.intents[intent](snap)
        if step.kind in runtime.steps
    }
    snap["team"] = dict(style=style, instructions=instructions)
    if intent == "specialist":
        if len(ids) != 1 or ids[0] in COMPARING:
            raise Refused("one_custom_role_required")
        key = ids[0]
        if key in ROLES:
            # a built-in role answers with its factory instructions on the connections of the team (no own binding)
            if key in INNER or key not in registry.factory():
                raise Refused("role_unavailable", 409)
            role = {**registry.factory()[key], "sources": ["selection", "draft", "document"], "tools": []}
            role["instruction"] += told(config, key)
            snap["team"].update(role=role, binding=None, tools=[])
            snap["team"]["labels"] = {r: v["alias"] for r, v in registry.role_states(conn, owner).items() if v["alias"]}
            return
        record = conn.execute(
            "SELECT archived,connection_id,definition,job_id,expires_at<=now(),read_selected FROM catalyst_role_state "
            "WHERE owner=%s AND role_id=%s FOR UPDATE",
            (owner, key),
        ).fetchone()
        if not record or record[0] or record[3] or record[4]:
            raise Refused("role_unavailable", 409)
        role = record[2] or config["roles"].get(key)
        if role is None:
            raise Refused("role_unavailable", 409)
        tools = (
            ["open_sources"] if record[5] and "open_sources" in role["tools"] and "selection" in role["sources"] else []
        )
        if role["model"] == "inherit":
            role = {**role, "model": config.get("model_policy", "inherit")}
        # without a model of its own it answers on the connections of the team, as a built-in one does
        snap["team"].update(role=role, binding=record[1], tools=tools)
    snap["team"]["labels"] = {r: v["alias"] for r, v in registry.role_states(conn, owner).items() if v["alias"]}


def definition(step, kind, snap):
    team = snap.get("team", {})
    if kind in team.get("instructions", {}):
        step = replace(step, instruction=team["instructions"][kind])
    if kind == "team_specialist":
        role = team["role"]
        pool = snap["revision"]["connections"]
        preference = role["model"]
        if preference in ("economy", "quality"):
            bounded = [c["cost"] for c in pool if c["cost"] is not None]
            if bounded:
                target = min(bounded) if preference == "economy" else max(bounded)
                pool = [c for c in pool if c["cost"] == target]
        elif preference != "inherit":
            pool = [c for c in pool if c["model"] == preference]
        candidates = [
            Connection(**c)
            for c in pool
            if team["binding"] is None
            or "|".join(c[k] or "" for k in ("id", "client", "model", "effort")) == team["binding"]
        ]
        if candidates and role["effort"] != "inherit" and candidates[0].effort != role["effort"]:
            raise Refused("effort_unavailable", 409)
        if not candidates:
            raise Refused("local_assignment_changed", 409)

        def handle(envelope):
            if "open_sources" in team.get("tools", []):
                result = envelope.call("open_sources", {})
                if result["sources"] != envelope.inputs["sources"]:
                    raise Refused("selection_changed", 409)
            return step.handle(envelope)

        return replace(
            step,
            handle=handle,
            tools=frozenset(team.get("tools", [])),
            role=role["id"],
            connections=tuple(candidates),
            instruction=role["instruction"] + "\n" + step.instruction + "\n" + team["style"],
        )
    if team.get("style"):
        return replace(step, instruction=step.instruction + "\n" + team["style"])
    return step


def check_roles(conn, owner, plan, snap, job=None):
    for role in sorted({s["role"] for s in plan.values()}):
        row = conn.execute(
            "SELECT archived,connection_id,job_id,expires_at<=now(),read_selected FROM catalyst_role_state "
            "WHERE owner=%s AND role_id=%s FOR SHARE",
            (owner, role),
        ).fetchone()
        if row and (row[0] or row[3] or (row[2] is not None and str(row[2]) != str(job))):
            raise Refused("role_unavailable", 409)
        if "role" in snap.get("team", {}) and snap["team"]["binding"] is not None and (
            not row or row[1] != snap["team"]["binding"] or (snap["team"].get("tools") and not row[4])
        ):
            raise Refused("local_assignment_changed", 403)


def used(conn, owner, job, plan):
    for role in {s["role"] for s in plan.values()}:
        conn.execute(
            "UPDATE catalyst_role_state SET last_used=now(),job_id=CASE WHEN expires_at IS NOT NULL "
            "THEN %s ELSE NULL END WHERE owner=%s AND role_id=%s",
            (job, owner, role),
        )
