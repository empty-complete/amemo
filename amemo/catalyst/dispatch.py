"""Only trusted application code registers handlers. An executor receives a scoped call, never a DB connection."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable

from .builtins import ROLES


class Refused(ValueError):
    def __init__(self, code, status=400):
        super().__init__(code)
        self.code, self.status = code, status


def permitted(grant, role, requested):
    return frozenset(grant).intersection(role, requested)


@dataclass(frozen=True)
class Connection:
    id: str = "local"
    client: str = "local"
    model: str | None = None
    effort: str | None = None
    cost: int | None = 0       # hard upper bounds, including any adapter retries
    tokens: int | None = 0
    calls: int | None = 0

    def __post_init__(self):
        if any(v is not None and (type(v) is not int or not 0 <= v <= 10**12)
               for v in (self.cost, self.tokens, self.calls)):
            raise ValueError("invalid_bounds")
        if self.client != "local":
            from ..maintenance.attest import pin
            pin(self.model, client=self.client)


@dataclass(frozen=True)
class StepType:
    role: str
    instruction: str
    tools: frozenset[str]
    handle: Callable
    connections: tuple[Connection, ...] = (Connection(),)
    revision: str = "1"


@dataclass(frozen=True)
class Step:
    key: str
    kind: str
    after: tuple[str, ...] = ()
    independent_of: tuple[str, ...] = ()


@dataclass(frozen=True)
class Outcome:
    value: dict
    cost: int | None = None
    tokens: int | None = None
    calls: int | None = None
    evidence: object = None
    partial: bool = False


@dataclass(frozen=True)
class Envelope:
    job: str
    step: str
    attempt: str
    instruction: str
    inputs: dict
    parents: dict
    connection: Connection
    call: Callable
    credentials: Callable = field(repr=False)


class Registry:
    def __init__(self, *, resolve, operations):
        # resolve(conn, owner, context) -> {scope, revision, inputs, tools}. The
        # snapshot is compared before every action, dispatch and result read.
        self.resolve, self.operations = resolve, dict(operations)
        self.steps, self.intents = {}, {}

    def register_step(self, name, definition):
        if (name in self.steps or definition.role not in ROLES or not definition.instruction.strip()
                or not definition.tools <= ROLES[definition.role] or not definition.tools <= self.operations.keys()
                or not definition.connections or not callable(definition.handle)):
            raise ValueError("invalid_step_type")
        self.steps[name] = definition

    def register_intent(self, name, planner):
        if name in self.intents or not callable(planner):
            raise ValueError("invalid_intent")
        self.intents[name] = planner


def empty_scope(conn, owner, context):
    if context != {"scope": {"crystals": [], "atoms": []}}:
        raise Refused("scope_unavailable", 403)
    return {"scope": context["scope"], "revision": "empty/1", "inputs": {}, "tools": ["usage"]}


def _usage(conn, owner, snapshot, args):
    if args:
        raise Refused("invalid_arguments")
    rows = conn.execute(
        """SELECT s.role, count(*), count(*) FILTER (WHERE s.status='completed'),
                  count(*) FILTER (WHERE s.status='failed'),
                  CASE WHEN count(u.cost)=count(*) THEN sum(u.cost) END
           FROM catalyst_job j JOIN catalyst_step s ON s.job=j.id
           LEFT JOIN catalyst_usage u ON u.attempt_id=s.attempt_id AND u.billing_event='settled'
           WHERE j.owner=%s AND s.status<>'running' GROUP BY s.role ORDER BY s.role""", (owner,)).fetchall()
    return {"roles": [dict(role=r, attempts=n, completed=a, failed=f, cost=int(c) if c is not None else None)
                      for r, n, a, f, c in rows]}


def default_registry():
    registry = Registry(resolve=empty_scope, operations={"usage": _usage})
    registry.register_step("usage", StepType("catalyst", "Report the owner's measured execution usage by role.",
                                             frozenset({"usage"}), lambda e: Outcome(e.call("usage", {}), 0, 0, 0)))
    registry.register_intent("usage", lambda snapshot: [Step("summary", "usage")])
    return registry
