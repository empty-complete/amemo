"""What an agent may do in each crystal: see nothing (deny), read (read), read and write (service).

One place for Catalyst and for the programs that call amemo. The database answers (amemo_right of 0096); this module
puts the answer around an operation and asks it before a write. The person is never bound by it: with no limit set
writable() is None, as visibility.current() is.

A step of an agent carries two sets: visible (what it reads — amemo.visibility) and writable (what it changes). Three
nets hold the second one: require() at the start of an operation, so that the refusal has words of its own; the same
require() in sync.forward and sync.local_writes, the only ways into a cloud crystal; the trigger amemo_right_guard,
which reads the setting amemo.writable of the connection. There are two ways round, and a test keeps their callers:
pressed(), the person's own press inside a step of an agent, and exchanging(), the exchange with a server, which acts
for nobody.

Light on purpose: the command hook (amemo/agents/hooks.py) imports it at every prompt."""
from __future__ import annotations

import contextlib
import logging
import re
import uuid
from collections.abc import Iterable, Iterator
from contextvars import ContextVar
from dataclasses import dataclass

from . import visibility

MODES = ("deny", "read", "service")
SORTS = ("own", "cloud")
CATALYST, OTHERS = "catalyst", "*"          # Catalyst; every program without a choice of its own
_NAME = re.compile(r"[a-z0-9-]{1,40}")
log = logging.getLogger("amemo.rights")


class CrystalReadOnly(Exception):
    """A write into a crystal this agent may only read. Nothing hidden is named: a crystal that is not seen at all is
    «no such record» instead (closed)."""

    def __init__(self, message: str, *, crystal: uuid.UUID | None, name: str | None = None, ref: str | None = None):
        super().__init__(message)
        self.crystal, self.name, self.ref = crystal, name, ref

    @property
    def extra(self) -> dict:
        if self.crystal is None:
            return {}
        return {"crystal": {"id": str(self.crystal), "name": self.name}, **({"ref": self.ref} if self.ref else {})}


@dataclass(frozen=True)
class Rights:
    who: tuple[str, ...]
    visible: frozenset[uuid.UUID]
    writable: frozenset[uuid.UUID]


@dataclass(frozen=True)
class _Limit:
    who: tuple[str, ...]
    writable: frozenset[uuid.UUID]


_limit: ContextVar[_Limit | None] = ContextVar("amemo_rights_limit", default=None)


# --- who ---

def program_of(agent: str, client: str | None = None) -> tuple[str, ...]:
    """The program behind the agent of a call, as crystal_right names it (the ids of connections.PROGRAMS); client is
    clientInfo.name of MCP. One plugin (model:cowork) works in Claude Code and in the Claude app: while the client is
    not known, both, and the lower right of the two holds. A name that cannot have a choice of its own is «every other
    program»; so is model:catalyst — no program gets the rights of Catalyst by calling itself so."""
    name = agent.removeprefix("model:")
    if name == "cowork":
        if client is None:
            return ("claude-code", "claude-desktop")
        return ("claude-code",) if client.startswith("claude-code") else ("claude-desktop",)
    return (name,) if _NAME.fullmatch(name) and name != CATALYST else (OTHERS,)


def unnamed(conn, owner) -> tuple[str, ...]:
    """A program that did not say its name (the command hook of Windows has no place for it): every one that has a
    choice of its own together with «every other program», so that the lowest right of them holds."""
    return (OTHERS, *(name for name, in conn.execute(
        "SELECT DISTINCT who FROM crystal_right WHERE owner = %s AND who NOT IN ('catalyst', '*') ORDER BY who",
        (owner,))))


def _owner(owner) -> str:
    """No trusted owner is an error, never «every crystal»."""
    if not isinstance(owner, str) or not owner.startswith("person:"):
        raise ValueError("a trusted owner is required")
    return owner


# --- the answer of the database ---

def modes(conn, owner, who=CATALYST, *, grant: Iterable | None = None) -> dict[uuid.UUID, str]:
    """The right in force in every active crystal; several names — the lowest of them. grant — the crystals the person
    gave a site or a key: such a grant is narrowed only by a choice for all programs that names the crystal, never by
    a default that came later, and by the server of the crystal."""
    _owner(owner)
    if grant is not None:
        return dict(conn.execute(
            "SELECT c.id, least(coalesce((SELECT r.mode FROM crystal_right r WHERE r.owner = %s AND r.who = '*' "
            "AND r.crystal = c.id), 'service') COLLATE \"C\", amemo_right_server(c.id) COLLATE \"C\") "
            "FROM crystal c WHERE c.retired_at IS NULL AND c.id = ANY(%s::uuid[])",
            (owner, [str(c) for c in grant])).fetchall())
    names = [who] if isinstance(who, str) else list(who)
    return dict(conn.execute(
        "SELECT c.id, (SELECT min(amemo_right(%s, n.who, c.id) COLLATE \"C\") FROM unnest(%s::text[]) AS n(who)) "
        "FROM crystal c WHERE c.retired_at IS NULL", (owner, names)).fetchall())


def of(conn, owner, who=CATALYST, *, grant: Iterable | None = None) -> Rights:
    """The two sets of an agent. A crystal missing from the answer is closed."""
    found = modes(conn, owner, who, grant=grant)
    return Rights((who,) if isinstance(who, str) else tuple(who),
                  frozenset(c for c, mode in found.items() if mode != "deny"),
                  frozenset(c for c, mode in found.items() if mode == "service"))


# --- around an operation ---

def writable() -> frozenset[uuid.UUID] | None:
    """The crystals this call may change; None — the person (or the exchange) acts, no limit."""
    limit = _limit.get()
    if limit is None:
        return None
    return frozenset() if visibility.current() == frozenset() else limit.writable


def access(crystal) -> dict:
    """What an agent is told of a crystal in a list; nothing for the person."""
    allowed = writable()
    if allowed is None:
        return {}
    return {"access": "read_write" if uuid.UUID(str(crystal)) in allowed else "read"}


def acting() -> tuple[str, ...]:
    """Who acts under the present limit (crystal_right.who); empty — the person."""
    limit = _limit.get()
    return () if limit is None else limit.who


@contextlib.contextmanager
def using(conn, rights: Rights, *, atoms: Iterable | None = None,
          revocation: visibility.Revocation | None = None) -> Iterator[frozenset[uuid.UUID]]:
    """The two sets for the time of a step, never wider than those of the step around it."""
    around = writable()
    allowed = rights.writable if around is None else rights.writable & around
    with visibility.using(rights.visible, atoms=atoms, revocation=revocation) as seen:
        with _limited(conn, _Limit(rights.who, allowed & seen)):
            yield seen


@contextlib.contextmanager
def held(conn, owner) -> Iterator[None]:
    """Around a write of a program that came by HTTP or by a command (a tool of MCP does the same in _authorized_tool):
    one transaction that holds the row choose() waits for, with the rights read again under it. So a choice of the
    person made since the call began holds for this write, and after a later one is answered no older call writes. The
    person has no limit, and nothing is held for them."""
    who = acting()
    if not who:
        yield
        return
    from . import api

    refused = None
    with conn.transaction():
        conn.execute("INSERT INTO catalyst_policy_epoch(owner) SELECT %s WHERE NOT EXISTS "
                     "(SELECT 1 FROM catalyst_policy_epoch WHERE owner = %s) ON CONFLICT DO NOTHING",
                     (_owner(owner), owner))
        conn.execute("SELECT 1 FROM catalyst_policy_epoch WHERE owner = %s FOR SHARE", (owner,))
        try:
            with using(conn, of(conn, owner, who)):
                yield
        except api.CheckRejected as e:
            refused = e              # no record is written, but what the batch asks of the person (a file) stays
    if refused is not None:
        raise refused


@contextlib.contextmanager
def pressed(conn, crystals: Iterable) -> Iterator[None]:
    """The person's own press inside a step of an agent (an offer in the talk, a memory they correct): these crystals
    are written as by the person themself. What the step sees stays narrow. tests/test_rights.py holds the callers."""
    if writable() is None:
        yield
        return
    with _limited(conn, _Limit(acting(), frozenset(uuid.UUID(str(c)) for c in crystals))):
        yield


@contextlib.contextmanager
def exchanging(conn) -> Iterator[None]:
    """An exchange with a server that began inside a call of an agent: it brings and sends what is due, whoever waits
    for it. A right never changes what is received or sent."""
    if writable() is None and visibility.current() is None:
        yield
        return
    with visibility.whole(), _limited(conn, None):
        yield


@contextlib.contextmanager
def _limited(conn, limit: _Limit | None) -> Iterator[None]:
    value = "" if limit is None else "{" + ",".join(sorted(map(str, limit.writable))) + "}"
    before = conn.execute(
        "WITH old AS MATERIALIZED (SELECT current_setting('amemo.writable', true) AS v) "
        "SELECT v, set_config('amemo.writable', %s, false) FROM old", (value,)).fetchone()[0]
    token = _limit.set(limit)
    try:
        yield
    finally:
        _limit.reset(token)
        _put_back(conn, before)


def _put_back(conn, before: str | None) -> None:
    """In a failed transaction the rollback puts the setting back by itself; a broken connection goes away."""
    from psycopg.pq import TransactionStatus

    if not conn.closed and conn.info.transaction_status in (TransactionStatus.IDLE, TransactionStatus.INTRANS):
        conn.execute("SELECT set_config('amemo.writable', %s, false)", (before or "",))


def forget(conn) -> None:
    """reset= of the pools: a connection never carries the limit of one call into the next."""
    conn.execute("SELECT set_config('amemo.writable', '', false)")


def writable_sql(alias: str) -> str:
    """The condition «this call may change the record alias» (a row with the column crystal), for the queries that pick
    work; without a limit — TRUE. The ids are literals of uuid.UUID, as in visibility.sql."""
    allowed = writable()
    if allowed is None:
        return "TRUE"
    if not allowed:
        return "FALSE"
    return f"{alias}.crystal = ANY('{{{','.join(sorted(map(str, allowed)))}}}'::uuid[])"


def require(conn, crystals: Iterable, *, ref: str | None = None) -> None:
    """Refuse before the first write when one of the crystals is not this call's to change."""
    allowed = writable()
    if allowed is None:
        return
    for crystal in sorted({uuid.UUID(str(c)) for c in crystals if c is not None}):
        if crystal not in allowed:
            raise closed(conn, crystal, ref=ref)


def require_records(conn, records: Iterable) -> None:
    """require() for the crystals of these records; the first closed one is named by its address. A record the agent
    does not see does not exist for it, whatever its crystal."""
    allowed = writable()
    ids = [str(r).rpartition(":")[2] for r in records] if allowed is not None else []
    if not ids:
        return
    for atom, crystal, seen in conn.execute(
            f"SELECT a.id, a.crystal, {visibility.sql('a')} FROM atom a WHERE a.id = ANY(%s::uuid[]) ORDER BY a.id",
            (ids,)).fetchall():
        if crystal not in allowed:
            if not seen:
                from . import api

                raise api.Missing("no such record")
            raise closed(conn, crystal, ref=f"atm:{atom}")


def closed(conn, crystal: uuid.UUID, *, ref: str | None = None) -> Exception:
    """The refusal of a write. A crystal the agent does not see does not exist for it: the same answer as for a record
    that never was. Else one sentence: what is closed and where the person opens it. The name of a crystal is data of
    its administrator and stays out of the sentence."""
    seen = visibility.current()
    if seen is not None and crystal not in seen:
        from . import api

        return api.Missing("no such record")
    row = conn.execute("SELECT name, amemo_right_server(id) FROM crystal WHERE id = %s", (crystal,)).fetchone()
    name, server = row if row is not None else (None, "service")
    log.info("%s may only read the crystal %s: a write was refused", " or ".join(acting()) or "an agent", crystal)
    return CrystalReadOnly(sentence(crystal, acting(), server=server), crystal=crystal, name=name, ref=ref)


def sentence(crystal, who: tuple[str, ...] = (), *, server: str = "service") -> str:
    if server != "service":
        return f"you can only read the crystal {crystal}: its server gives this person no right to write"
    en, ru = _where(who)
    return f"you can only read the crystal {crystal}: the person opens it for writing in amemo, {en} ({ru})"


def shut_place() -> CrystalReadOnly:
    """No crystal was named and the usual one is closed to the agent: which one it is, is not told."""
    en, ru = _where(acting())
    return CrystalReadOnly(f"the crystal for new records is closed to you: the person opens it in amemo, {en} ({ru})",
                           crystal=None)


def not_whole(who: tuple[str, ...]) -> str:
    """For what is not divided by crystals: only an agent that reads every one of them may ask it."""
    en, ru = _where(who)
    return f"this needs every crystal and one is closed to you: the person opens it in amemo, {en} ({ru})"


def _where(who: tuple[str, ...]) -> tuple[str, str]:
    """The place in the settings that opens a crystal to this agent, in both languages of the interface."""
    if who == (CATALYST,):
        return "Settings → Catalyst → Crystals", "Настройки → Каталист → Кристаллы"
    from .agents import connections

    program = connections.BY_ID.get(who[0]) if len(who) == 1 else None
    step = f" → {program.name}" if program is not None else ""
    return f"Settings → Apps{step} → Crystals", f"Настройки → Приложения{step} → Кристаллы"


# --- the person's choice ---

def version(conn, owner, *, lock: bool = False) -> int:
    """The number a page of rights is saved with; 0 before the first use. lock — hold back every writing call of an
    agent until the choice is stored."""
    if lock:
        conn.execute("INSERT INTO catalyst_policy_epoch(owner) VALUES (%s) ON CONFLICT DO NOTHING", (owner,))
    row = conn.execute("SELECT epoch + priority_edits + right_edits FROM catalyst_policy_epoch WHERE owner = %s"
                       + (" FOR UPDATE" if lock else ""), (owner,)).fetchone()
    return row[0] if row is not None else 0


def _groups(conn, owner, who) -> dict[str, str]:
    """The right of all own and of all cloud crystals: the choice for this one, else for all programs, else the rule."""
    stored = {(name, sort): mode for name, sort, mode in conn.execute(
        "SELECT who, sort, mode FROM crystal_right WHERE owner = %s AND sort IS NOT NULL", (owner,))}
    rule = {"own": "service", "cloud": "read"}
    general = {sort: mode if who == CATALYST else stored.get((OTHERS, sort), mode) for sort, mode in rule.items()}
    return {sort: stored.get((who, sort), mode) for sort, mode in general.items()}


def listing(conn, owner, who: str) -> dict:
    """The page «Crystals» of one agent. mode — the choice, effective — with the limit of the server; named — chosen
    for this crystal by name; folder — the trusted folder that opens it; memory — Catalyst's own memory."""
    _owner(owner)
    rows = conn.execute(
        "SELECT c.id, c.name, amemo_crystal_sort(c.id), amemo_right_chosen(%(owner)s, %(who)s, c.id), "
        "amemo_right_server(c.id), amemo_right(%(owner)s, %(who)s, c.id), "
        "EXISTS (SELECT 1 FROM crystal_right r WHERE r.owner = %(owner)s AND r.crystal = c.id "
        "AND (r.who = %(who)s OR (r.who = '*' AND %(who)s <> 'catalyst'))), "
        "EXISTS (SELECT 1 FROM crystal_right r WHERE r.owner = %(owner)s AND r.who = %(who)s AND %(who)s <> '*' "
        "AND r.sort = amemo_crystal_sort(c.id)), "
        "(SELECT t.root FROM project_trust t WHERE t.crystal = c.id AND t.state = 'trusted' "
        "ORDER BY t.decided_at, t.root LIMIT 1), "
        "EXISTS (SELECT 1 FROM catalyst_destination d WHERE d.owner = %(owner)s AND d.purpose = 'catalyst' "
        "AND d.crystal = c.id) FROM crystal c WHERE c.retired_at IS NULL ORDER BY lower(c.name), c.id",
        {"owner": owner, "who": who}).fetchall()
    groups = _groups(conn, owner, who)
    crystals = []
    for cid, name, sort, mode, server, effective, named, grouped, root, memory in rows:
        opened = root is not None and not (named or grouped or who == CATALYST)
        folder = re.split(r"[\\/]", root.rstrip("\\/"))[-1] if opened else None
        crystals.append({"id": str(cid), "name": name, "sort": sort, "mode": mode, "named": named, "folder": folder,
                         "server": server, "effective": effective, "memory": memory})
    return {"version": version(conn, owner), "who": who, "own": {"mode": groups["own"]},
            "cloud": {"mode": groups["cloud"]}, "crystals": crystals}


def choose(conn, owner, who: str, *, seen: int, sort: str | None = None, crystal: uuid.UUID | None = None,
           mode: str | None) -> dict:
    """Store one choice of the person: for a crystal, or for all own or all cloud ones; mode None takes it away. A
    choice equal to what would hold without it is not kept: the crystal follows its group again. seen — the version
    the page was read with. The row of the owner is held FOR UPDATE and every writing call of an agent holds it FOR
    SHARE, so after the answer no older call writes. Narrowing Catalyst raises the epoch and stops his run; widening
    him, and any choice for a program, does not."""
    from . import api
    from .catalyst import scope

    _owner(owner)
    if (sort is None) == (crystal is None) or (sort is not None and sort not in SORTS) \
            or (mode is not None and mode not in MODES):
        raise api.BadRequest("expected one of sort and crystal, and mode deny, read, service or null")
    with conn.transaction():
        if version(conn, owner, lock=True) != seen:
            raise api.Conflict("refresh the rights before saving", code="policy_changed")
        if crystal is not None and not conn.execute(
                "SELECT 1 FROM crystal WHERE id = %s AND retired_at IS NULL FOR SHARE", (crystal,)).fetchone():
            raise api.Missing("no such crystal")
        cloud = sort == "cloud" if crystal is None else \
            conn.execute("SELECT amemo_crystal_sort(%s)", (crystal,)).fetchone()[0] == "cloud"
        if who == CATALYST and cloud and mode == "service":
            raise api.Rejected("Catalyst only reads cloud crystals", code="catalyst_reads_cloud")
        before = of(conn, owner, who)
        conn.execute("DELETE FROM crystal_right WHERE owner = %s AND who = %s AND sort IS NOT DISTINCT FROM %s "
                     "AND crystal IS NOT DISTINCT FROM %s", (owner, who, sort, crystal))
        without = _groups(conn, owner, who)[sort] if crystal is None else conn.execute(
            "SELECT amemo_right_chosen(%s, %s, %s)", (owner, who, crystal)).fetchone()[0]
        if mode is not None and mode != without:
            conn.execute("INSERT INTO crystal_right(owner, who, sort, crystal, mode, chosen_at) "
                         "VALUES (%s, %s, %s, %s, %s, now())", (owner, who, sort, crystal, mode))
        after = of(conn, owner, who)
        if who == CATALYST and not (before.visible <= after.visible and before.writable <= after.writable):
            scope.revoke(conn, owner)
        else:
            conn.execute("UPDATE catalyst_policy_epoch SET right_edits = right_edits + 1 WHERE owner = %s", (owner,))
        if who != CATALYST:
            _notice_done(conn, owner)                     # the person has just decided about programs themself
        return listing(conn, owner, who)


# --- told once: agents now only read cloud crystals ---

def notice_due(conn, owner) -> bool:
    return conn.execute("SELECT EXISTS (SELECT 1 FROM catalyst_policy_epoch e WHERE e.owner = %s "
                        "AND e.right_notice = 'due') AND EXISTS (SELECT 1 FROM crystal c WHERE c.retired_at IS NULL "
                        "AND amemo_crystal_sort(c.id) = 'cloud')", (_owner(owner),)).fetchone()[0]


def answer_notice(conn, owner, *, undo: bool) -> None:
    """The answer of the person. undo — programs write in cloud crystals again, as before the update; it is a choice
    like any other and can be changed in the settings. An answer from a page left open says nothing any more."""
    with conn.transaction():
        seen = version(conn, _owner(owner), lock=True)
        if not notice_due(conn, owner):
            return
        if undo:
            choose(conn, owner, OTHERS, seen=seen, sort="cloud", mode="service")
        _notice_done(conn, owner)


def _notice_done(conn, owner) -> None:
    conn.execute("UPDATE catalyst_policy_epoch SET right_notice = 'done' WHERE owner = %s AND right_notice = 'due'",
                 (owner,))
