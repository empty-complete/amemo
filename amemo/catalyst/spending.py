"""The journal of what Catalyst's work costs (0091): one row per start of a model and the readings of the limit.

A start is noted in memory where the client is run (note) and written when the whole operation is over (journal),
after its transaction: a question whose answer failed or was stopped has its tokens spent all the same. A journal
that cannot be written is logged and forgotten: it never breaks the work it counts.

Only numbers and names of programs and models: no question, no title, no id of a record; an account only as a hash.
catalyst_usage stays the ledger of the reservations of jobs and gets nothing from here; what the journal gives back
is the number of runs of the day (resources.runs_used).
"""
from __future__ import annotations

import hashlib
import logging
import re
from contextlib import contextmanager, nullcontext
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from ..agents import accounts
from ..ids import uuid7
from . import prices

log = logging.getLogger("amemo.catalyst")

KEEP = timedelta(days=90)                # runs and readings
KEEP_NOTICE = timedelta(days=365)        # answered notices; a «Да» stays, it is the only way back («Вернуть»)
PROVIDERS = {"claude-code": "claude", "claude-api": "claude", "codex": "openai", "codex-api": "openai"}
SIGNIN = ("claude-code", "codex")
NEVER_RAN = ("executor_missing", "spawn_failed")
# Refused before the model started, so no tokens are missing from the totals.
UNUSED = ("auth_required", "usage_limit", "provider_refused", "own_key_refused", "own_no_model")
_current: ContextVar[Journal | None] = ContextVar("amemo_model_journal", default=None)


@dataclass
class Start:
    """One start of a model, kept until its operation ends."""
    client: str
    model: str
    started_at: datetime
    finished_at: datetime
    state: str
    reason: str | None
    usage: object | None                 # executors.Usage
    effort: str | None
    account: str | None
    own_key: bool
    purpose: str
    items: int | None = None


@dataclass
class Journal:
    asked: bool
    purpose: str
    ref_kind: str | None = None
    ref: object | None = None
    items: int | None = None
    starts: list[Start] = field(default_factory=list)


def now() -> datetime:
    return datetime.now(timezone.utc)


def account(provider: str, key: str | None = None) -> str | None:
    """A hash that tells one account of a provider from another; None — the program does not name its account."""
    from ..agents import providers

    name = "key " + accounts.hint(key) if key else (providers.known_account(provider) or {}).get("label")
    return hashlib.sha256(f"{provider}\0{name}".encode()).hexdigest() if name else None


def key_of(client: str, env) -> str | None:
    """The person's own key in the environment of a child; None — the client runs on its own sign-in."""
    name = {"claude-code": "ANTHROPIC_API_KEY", "codex-api": "OPENAI_API_KEY"}.get(client)
    return env.get(name) or None if name else None


def _word(reason) -> str | None:
    """The code of a reason without its detail."""
    return re.sub(r"[^a-z0-9_-]+", "_", str(reason or "").split(":", 1)[0].lower())[:64] or None


@contextmanager
def journal(target, *, asked: bool, purpose: str = "other", items: int | None = None, ref_kind: str | None = None,
            ref=None):
    """Every model started inside is one row, done or failed. target — the connection, or a function that opens one."""
    book = Journal(asked, purpose, ref_kind, ref, items)
    token = _current.set(book)
    try:
        yield book
    finally:
        _current.reset(token)
        save(target, book)


def note(client: str, model: str, started_at: datetime, result, *, used=None, effort: str | None = None,
         key: str | None = None) -> None:
    """A model was started and ended with this executors.Result; used — its tokens when something better than its
    output counted them. Nothing is kept without an open journal or when the program did not start."""
    book = _current.get()
    if book is None or result.state == "skipped" or result.reason in NEVER_RAN:
        return
    try:
        provider = PROVIDERS.get(client, client)
        book.starts.append(Start(client, model, started_at, max(now(), started_at), result.state, _word(result.reason),
                                 used or getattr(result, "usage", None), effort, account(provider, key), bool(key),
                                 book.purpose, book.items))
    except Exception:
        log.warning("a model run was not noted", exc_info=True)


def last_was(purpose: str) -> None:
    """What the last start turned out to be for: a first reply of the chat is the answer or only the choice of the
    kind, and that is known after it."""
    book = _current.get()
    if book is not None and book.starts:
        book.starts[-1].purpose = purpose


def save(target, book: Journal) -> None:
    if not book.starts:
        return
    try:
        with (target() if callable(target) else nullcontext(target)) as conn, conn.transaction():
            sweep(conn)
            for start in book.starts:
                _insert(conn, book, start)
    except Exception:
        log.warning("the journal of model runs was not written", exc_info=True)


def _insert(conn, book: Journal, s: Start) -> None:
    used = s.usage
    named = getattr(used, "model", None)                          # the model the run itself named
    # A name at the person's address says nothing about who serves it or what they charge.
    weight = None if s.client == "own" else prices.weight(used, named or s.model)
    conn.execute(
        "INSERT INTO model_run (id, started_at, finished_at, purpose, asked, provider, client, model, observed, "
        "effort, account, own_key, input, cache_write, cache_read, output, reasoning, weight, cost_micros, state, "
        "reason, items, ref_kind, ref) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
        (uuid7(), s.started_at, s.finished_at, s.purpose, book.asked, PROVIDERS.get(s.client, s.client), s.client,
         (named or s.model)[:160], named is not None, s.effort, s.account, s.own_key,
         *(getattr(used, name, None) for name in ("input", "cache_write", "cache_read", "output", "reasoning")),
         weight, weight if s.own_key else None, s.state, s.reason, s.items, book.ref_kind, book.ref))


def runs_today(conn) -> int:
    """Starts of Claude Code and Codex in the last 24 hours, without the steps of jobs (the ledger counts those) and
    without the ones the provider refused."""
    return conn.execute("SELECT count(*) FROM model_run WHERE started_at > now() - interval '24 hours' "
                        "AND client = ANY(%s) AND ref_kind IS DISTINCT FROM 'job' "
                        "AND (reason IS NULL OR reason <> ALL(%s))", (list(SIGNIN), list(UNUSED))).fetchone()[0]


def sweep(conn) -> None:
    """Before a write: the first one of a day deletes what is too old."""
    if conn.execute("SELECT EXISTS (SELECT 1 FROM model_run WHERE started_at >= date_trunc('day', now())) OR EXISTS "
                    "(SELECT 1 FROM limit_reading WHERE read_at >= date_trunc('day', now()))").fetchone()[0]:
        return
    conn.execute("DELETE FROM model_run WHERE started_at < now() - %s", (KEEP,))
    conn.execute("DELETE FROM limit_reading WHERE read_at < now() - %s", (KEEP,))
    conn.execute("DELETE FROM catalyst_notice WHERE answered_at < now() - %s AND answer <> 'yes' AND (quiet_until IS "
                 "NULL OR quiet_until < now())", (KEEP_NOTICE,))


def erase(conn) -> None:
    """«Стереть статистику»: the runs and the readings. The notices are answers of the person and stay."""
    with conn.transaction():
        conn.execute("DELETE FROM model_run")
        conn.execute("DELETE FROM limit_reading")
