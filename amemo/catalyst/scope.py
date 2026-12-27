"""Owner policy and the authority delegated to one operation of an agent: Catalyst's own, or a call of a program."""
from __future__ import annotations

import uuid
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass

from .. import api, private, rights, visibility
from .policy import PRIORITIES, effective, policy_for, settings


@dataclass(frozen=True)
class Step:
    owner: str
    epoch: int
    granted: frozenset[uuid.UUID]
    service: bool
    revocation: visibility.Revocation
    writable: frozenset[uuid.UUID] = frozenset()
    who: tuple[str, ...] = (rights.CATALYST,)
    grant: frozenset[uuid.UUID] | None = None       # a site or a key: the crystals the person gave it


_step: ContextVar[Step | None] = ContextVar("catalyst_step", default=None)


def current_step():
    return _step.get()


def _modes(conn, owner, who, grant):
    """The rights in force for this agent and the epoch of the owner."""
    if who == (rights.CATALYST,) and grant is None:
        return policy_for(conn, owner)
    epoch = conn.execute("SELECT epoch FROM catalyst_policy_epoch WHERE owner=%s", (owner,)).fetchone()
    return rights.modes(conn, owner, who, grant=grant), epoch[0] if epoch else 0


def recheck(conn):
    """The step still has at least what it started with; more than that stops nothing."""
    step = current_step()
    if step is not None:
        if step.revocation.closed:
            raise api.Conflict("the delegated policy has changed", code="policy_changed")
        modes, epoch = _modes(conn, step.owner, step.who, step.grant)
        if (epoch != step.epoch or not step.granted <= effective(modes, modes, None)
                or not step.writable <= effective(modes, modes, None, service=True)):
            raise api.Conflict("the delegated policy has changed", code="policy_changed")


def revoke(conn, owner) -> int:
    """Advance this owner's epoch and revoke its credentials atomically with the caller's mutation.

    A deliberate revocation can return its receipt. Any further agent reads in the same step see an empty scope.
    """
    if not isinstance(owner, str) or not owner.startswith("person:"):
        raise api.Forbidden("a trusted owner is required")
    with conn.transaction():
        epoch, = conn.execute("INSERT INTO catalyst_policy_epoch(owner, epoch) VALUES (%s, 1) "
                              "ON CONFLICT (owner) DO UPDATE SET epoch=catalyst_policy_epoch.epoch+1 "
                              "RETURNING epoch", (owner,)).fetchone()
        conn.execute("UPDATE run_credential c SET revoked_at=now() FROM catalyst_run_scope s "
                     "WHERE s.owner=%s AND c.run_id=s.run_id AND c.revoked_at IS NULL", (owner,))
        step = current_step()
        if step is not None and step.owner == owner:
            step.revocation.closed = True
        return epoch


def update(conn, owner, body):
    """How soon Catalyst looks at a crystal. What he may do there is a right (rights.choose)."""
    if (set(body) != {"version", "crystal", "priority"} or type(body["version"]) is not int
            or body["version"] < 0 or body["priority"] not in PRIORITIES):
        raise api.BadRequest("expected version, crystal and priority")
    try:
        crystal = uuid.UUID(str(body["crystal"]))
    except ValueError:
        raise api.BadRequest("expected a crystal UUID") from None
    with conn.transaction():
        if body["version"] != rights.version(conn, owner, lock=True):
            raise api.Conflict("refresh the policy before saving", code="policy_changed")
        if not conn.execute("SELECT 1 FROM crystal WHERE id=%s AND retired_at IS NULL FOR SHARE",
                            (crystal,)).fetchone():
            raise api.Missing("no such crystal")
        old = conn.execute("SELECT priority FROM catalyst_policy WHERE owner=%s AND crystal=%s",
                           (owner, crystal)).fetchone() or ("auto",)
        if old[0] != body["priority"]:
            conn.execute("INSERT INTO catalyst_policy(owner, crystal, priority) VALUES (%s,%s,%s) "
                         "ON CONFLICT (owner, crystal) DO UPDATE SET priority=excluded.priority",
                         (owner, crystal, body["priority"]))
            conn.execute("UPDATE catalyst_policy_epoch SET priority_edits=priority_edits+1 WHERE owner=%s", (owner,))
        return settings(conn, owner)


@dataclass(frozen=True)
class Selection:
    """Immutable ceiling supplied by the trusted caller. UUIDs are validated on entry."""
    crystals: frozenset[uuid.UUID] | None = None
    atoms: frozenset[uuid.UUID] | None = None
    writable: frozenset[uuid.UUID] | None = None


@contextmanager
def operation(conn, owner, *, who=None, granted=None, grant=None, selection=Selection(), service=False, epoch=None):
    """Re-enter at each step. A stale delegation cannot read even if access was subsequently restored.

    The step sees every crystal this agent reads or writes and changes only those it writes (rights.writable). who —
    a program (rights.program_of); without it the agent of the step around, else Catalyst. grant — the crystals of a
    site or a key. service — the step is going to write: only such a step delegates a maintenance run."""
    if not isinstance(owner, str) or not owner.startswith("person:"):
        raise api.Forbidden("a trusted owner is required")
    parent = current_step()
    if parent is not None:
        if parent.owner != owner:
            raise api.Forbidden("cannot change the owner of a delegated step")
        if service and not parent.service:
            raise api.Forbidden("read access cannot delegate a maintenance run")
        recheck(conn)
        service = service or parent.service
        who = who or parent.who
        grant = parent.grant if grant is None else grant
    who = who or (rights.CATALYST,)
    # Register first use so revocation by the team server advances this owner's epoch as well.
    conn.execute("INSERT INTO catalyst_policy_epoch(owner) SELECT %s WHERE NOT EXISTS "
                 "(SELECT 1 FROM catalyst_policy_epoch WHERE owner=%s) ON CONFLICT DO NOTHING", (owner, owner))
    modes, current = _modes(conn, owner, who, grant)
    if epoch is not None and current != epoch:
        raise api.Conflict("the delegated policy has changed", code="policy_changed")
    given = modes.keys() if granted is None else modes.keys() & set(granted)
    writable = effective(modes, given, selection.crystals, service=True)
    if selection.writable is not None:
        writable &= selection.writable
    sets = rights.Rights(who, effective(modes, given, selection.crystals), writable)
    barrier = parent.revocation if parent else visibility.Revocation()
    with rights.using(conn, sets, atoms=selection.atoms, revocation=barrier) as ceiling:
        token = _step.set(Step(owner, current, ceiling, service, barrier, rights.writable() or frozenset(), who, grant))
        try:
            yield current
            if not barrier.closed:
                recheck(conn)
        finally:
            _step.reset(token)


def bind_run(conn, run_id):
    """Call inside the transaction that creates the run, from the runner's trusted service context."""
    step = current_step()
    if step is None or not step.service or visibility.current() is None:
        raise api.Forbidden("a trusted maintenance scope is required")
    # Synchronize with policy changes until the binding and the run are committed together.
    with conn.transaction():
        conn.execute("SELECT epoch FROM catalyst_policy_epoch WHERE owner=%s FOR SHARE", (step.owner,))
        recheck(conn)
        atoms = visibility.current_atoms()
        conn.execute("INSERT INTO catalyst_run_scope(run_id, owner, epoch, crystals, atoms, writable) "
                     "VALUES (%s,%s,%s,%s,%s,%s)",
                     (run_id, step.owner, step.epoch, sorted(visibility.current()),
                      None if atoms is None else sorted(atoms), sorted(step.writable)))


@contextmanager
def run_operation(conn, owner, run_id):
    """Authorize one bounded read or publication. Hold the revocation barrier through its transaction."""
    with conn.transaction():
        row = conn.execute("SELECT s.epoch, s.crystals, s.atoms, coalesce(s.writable, s.crystals) "
                           "FROM catalyst_run_scope s JOIN catalyst_policy_epoch p USING (owner) "
                           "WHERE s.owner=%s AND s.run_id=%s FOR SHARE OF p", (owner, run_id)).fetchone()
        if row is None:
            raise api.Forbidden("no trusted delegation for this run")
        epoch, crystals, atoms, writable = row
        selection = Selection(frozenset(crystals), None if atoms is None else frozenset(atoms), frozenset(writable))
        with operation(conn, owner, selection=selection, epoch=epoch, service=True) as current:
            yield current


@dataclass(frozen=True)
class Fragment:
    atom: uuid.UUID
    revision: uuid.UUID
    language: str
    start: int
    end: int


def read_fragment(conn, owner, fragment: Fragment, *, epoch, granted=None, selection=Selection()):
    """Return only the selected body slice of a still-current revision (Unicode character offsets)."""
    with operation(conn, owner, granted=granted, selection=selection, epoch=epoch):
        row = conn.execute(
            "SELECT c.payload->'body'->>%s FROM atom a JOIN atom_current c ON c.atom_id=a.id "
            f"WHERE a.id=%s AND c.id=%s AND {visibility.sql('a')}",
            (fragment.language, fragment.atom, fragment.revision)).fetchone()
        if (row is None or not isinstance(row[0], str) or private.marked(row[0])
                or type(fragment.start) is not int or type(fragment.end) is not int
                or not 0 <= fragment.start < fragment.end <= len(row[0])):
            raise api.Missing("fragment unavailable")
        return {"atom": str(fragment.atom), "revision": str(fragment.revision),
                "text": row[0][fragment.start:fragment.end]}


@contextmanager
def fragment_operation(conn, owner, fragment, *, epoch, granted=None, selection=Selection()):
    """Delegate a verified quote while every general atom, document and graph query has an empty ceiling."""
    with operation(conn, owner, granted=granted, selection=selection, epoch=epoch):
        quote = read_fragment(conn, owner, fragment, epoch=epoch, granted=granted, selection=selection)
        with visibility.using([], atoms=[]):
            yield quote
