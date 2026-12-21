"""Only trusted application code registers handlers. An executor receives a scoped call, never a DB connection."""
from __future__ import annotations

import uuid
from contextlib import contextmanager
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
    cost: int | None = None    # hard upper bounds, including any adapter retries
    tokens: int | None = None
    calls: int | None = None

    def __post_init__(self):
        if any(v is not None and (type(v) is not int or not 0 <= v <= 10**12)
               for v in (self.cost, self.tokens, self.calls)):
            raise ValueError("invalid_bounds")
        if self.client not in ("local", "codex-api", "claude-api"):
            raise ValueError("adapter_unavailable")
        if self.client != "local":
            from ..maintenance.attest import pin
            pin(self.model, client=self.client)


@dataclass(frozen=True)
class StepType:
    role: str
    instruction: str
    tools: frozenset[str]
    handle: Callable
    connections: tuple[Connection, ...] = (Connection(cost=0, tokens=0, calls=0),)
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
    generate: Callable = field(repr=False)


class Registry:
    def __init__(self, *, resolve, operations):
        # resolve(conn, owner, context) -> {scope, revision, inputs, tools}. The
        # snapshot is compared before every action, dispatch and result read.
        from .adapters import text_response
        self.complete = text_response
        self.resolve, self.operations = resolve, dict(operations)
        self.capabilities = {name: name for name in operations}
        self.steps, self.intents, self.resolvers = {}, {}, {}
        self.dynamic_connections = {}
        self.previews = {}
        self.document_changed = None
        self.report_finding = None
        self.verify_research_source = None
        self.dialogue_intents = set()
        self.dialogue_roles = {name: name for name in ROLES}
        self.dialogue_roles.update(catalyst="Каталист", archivist="Архивист", librarian="Библиотекарь",
                                   linker="Связующий", analyst="Аналитик", dialectician="Диалектик",
                                   researcher="Исследователь", verifier="Верификатор", reviewer="Рецензент",
                                   profiler="Профилировщик", ontologist="Онтолог")

    def register_dialogue_intent(self, name, planner, *, resolve):
        self.register_intent(name, planner, resolve=resolve)
        self.dialogue_intents.add(name)

    def register_preview(self, command, handler):
        if command in self.previews or not command.isidentifier() or not callable(handler):
            raise ValueError('invalid_preview')
        self.previews[command] = handler

    @contextmanager
    def boundary(self, conn, owner, context, epoch=None):
        from .. import team
        if team.initialised(conn):
            raise Refused("scope_unavailable", 403)
        selection = context.get("scope") if isinstance(context, dict) else None
        if not isinstance(selection, dict) or set(selection) != {"crystals", "atoms"}:
            raise Refused("scope_unavailable", 403)
        lists = [selection["crystals"]]
        if selection["atoms"] is not None:
            lists.append(selection["atoms"])
        if any(not isinstance(ids, list) or len(ids) > 256 for ids in lists):
            raise Refused("invalid_scope")
        from .scope import Selection, operation
        from .. import api, visibility

        _, _, principal = owner.partition("/")
        try:
            crystals = frozenset(uuid.UUID(k) for k in selection["crystals"])
            atoms = None if selection["atoms"] is None else frozenset(uuid.UUID(k) for k in selection["atoms"])
        except (ValueError, TypeError, AttributeError):
            raise Refused("invalid_scope") from None
        try:
            with operation(conn, principal, granted=crystals, selection=Selection(crystals, atoms), epoch=epoch) as rev:
                # The epoch write and job result must serialize. operation rechecks
                # on exit as well, including revocation followed by restoration.
                locked = conn.execute("SELECT epoch FROM catalyst_policy_epoch WHERE owner=%s FOR SHARE",
                                      (principal,)).fetchone()
                if not locked or rev != locked[0] or visibility.current() != crystals:
                    raise Refused("scope_changed", 403)
                yield rev
        except (api.Forbidden, api.Conflict) as exc:
            raise Refused("scope_changed", 403) from exc

    def snapshot(self, conn, owner, context, intent, epoch=None):
        if intent not in self.intents:
            raise Refused("unknown_intent")
        resolver = self.resolvers.get(intent, self.resolve)
        with self.boundary(conn, owner, context, epoch) as rev:
            snapshot = resolver(conn, owner, context)
            if (set(snapshot) != {"scope", "revision", "inputs", "tools"} or snapshot["scope"] != context["scope"]
                    or not isinstance(snapshot["inputs"], dict) or not set(snapshot["tools"]) <= self.operations.keys()):
                raise Refused("invalid_scope_projection", 403)
            return {**snapshot, "epoch": rev}

    def register_operation(self, name, handler, *, capability="read"):
        if name in self.operations or not callable(handler) or capability not in {"usage", "read"}:
            raise ValueError("invalid_operation")
        self.operations[name] = handler
        self.capabilities[name] = capability

    def role_tools(self, role):
        return frozenset(name for name, cap in self.capabilities.items() if cap in ROLES[role])

    def register_step(self, name, definition):
        if (name in self.steps or definition.role not in ROLES or not definition.instruction.strip()
                or not definition.tools <= self.role_tools(definition.role)
                or not definition.connections or not callable(definition.handle)):
            raise ValueError("invalid_step_type")
        self.steps[name] = definition

    def register_intent(self, name, planner, *, resolve=None):
        if name in self.intents or not callable(planner):
            raise ValueError("invalid_intent")
        self.intents[name] = planner
        if resolve is not None:
            self.resolvers[name] = resolve


def empty_scope(conn, owner, context):
    if context != {"scope": {"crystals": [], "atoms": []}}:
        raise Refused("scope_unavailable", 403)
    return {"scope": context["scope"], "revision": "empty/1", "inputs": {}, "tools": ["usage"]}


def _usage(conn, owner, snapshot, args):
    if args:
        raise Refused("invalid_arguments")
    from psycopg.types.json import Jsonb
    rows = conn.execute(
        """SELECT s.role, count(*), count(*) FILTER (WHERE s.status='completed'),
                  count(*) FILTER (WHERE s.status='failed'),
                  CASE WHEN count(u.cost)=count(*) THEN sum(u.cost) END
           FROM catalyst_job j JOIN catalyst_step s ON s.job=j.id
           LEFT JOIN catalyst_usage u ON u.attempt_id=s.attempt_id AND u.billing_event='settled'
           WHERE j.owner=%s AND j.snapshot=%s AND s.status<>'running' GROUP BY s.role ORDER BY s.role""",
        (owner, Jsonb(snapshot))).fetchall()
    roles = {r: dict(role=r, attempts=n, completed=a, failed=f, refused=0, accepted_fraction=a / n,
                     cost=int(c) if c is not None else None) for r, n, a, f, c in rows}
    denied = conn.execute("SELECT d->>'role',count(*) FROM catalyst_job j, jsonb_array_elements(j.denials) d "
                          "WHERE j.owner=%s AND j.snapshot=%s GROUP BY d->>'role'", (owner, Jsonb(snapshot)))
    for role, count in denied:
        item = roles.setdefault(role, dict(role=role, attempts=0, completed=0, failed=0, accepted_fraction=None, cost=0))
        item["refused"] = count
    return {"roles": [roles[r] for r in sorted(roles)]}



def default_registry(*, store=None):
    registry = Registry(resolve=empty_scope, operations={"usage": _usage})
    registry.register_step("usage", StepType("catalyst", "Report the owner's measured execution usage by role.",
                                             frozenset({"usage"}), lambda e: Outcome(e.call("usage", {}), 0, 0, 0)))
    registry.register_intent("usage", lambda snapshot: [Step("summary", "usage")])
    from . import orchestrator
    from ..ontology.changes import preview_for_ontologist
    orchestrator.register(registry)
    from . import research
    research.register(registry, store=store)
    registry.register_preview("ontology", preview_for_ontologist)
    return registry
