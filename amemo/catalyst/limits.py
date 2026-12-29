"""The readings of the provider's limit (limit_reading, 0091): a level stretch is kept as its two ends.

The status bar reads the limit every few minutes (agents.usage). While the percent and the reset stay the same, the
newest row moves on to the newest reading: the journal knows when a window was read last, and a run in a quiet time
lies between two readings too. A pass reads once before its first model and once after its last, so that what it spent
is not mixed with a whole day of other work; the freshness of agents.usage holds for it too. When the person took the
limit off the status bar, only the open page of his spending asks the client: a pass then reads nothing. Nothing here
ever breaks the work.
"""
from __future__ import annotations

import logging
from collections import Counter
from contextlib import contextmanager, nullcontext
from datetime import datetime

from ..ids import uuid7
from . import share, spending

log = logging.getLogger("amemo.catalyst")
PATIENCE = 10                            # seconds a pass waits for a reading; a late one comes with the status bar


def store(target, providers) -> None:
    """Keep the windows of agents.usage.summary. target — the connection, or a function that opens one."""
    try:
        read = [p for p in providers if p["state"] == "ok" and p["read_at"] and p["windows"]]
        if not read:
            return
        with (target() if callable(target) else nullcontext(target)) as conn, conn.transaction():
            spending.sweep(conn)
            for p in read:
                account, at = spending.account(p["provider"]), datetime.fromisoformat(p["read_at"])
                same = Counter(_name(w) for w in p["windows"])
                for w in p["windows"]:
                    if same[_name(w)] == 1:                   # two windows of one name cannot be told apart later
                        _store(conn, p["provider"], account, w, at)
    except Exception:
        log.warning("the reading of the limit was not kept", exc_info=True)


def _name(w) -> tuple:
    return w["kind"], w["scope"] and w["scope"][:160], w["minutes"] or None


def _store(conn, provider, account, w, at: datetime) -> None:
    kind, scope, minutes = _name(w)
    percent, resets = w["percent"], datetime.fromisoformat(w["resets_at"]) if w["resets_at"] else None
    last = conn.execute(
        "SELECT id, read_at, percent, resets_at FROM limit_reading WHERE provider = %s AND kind = %s "
        "AND account IS NOT DISTINCT FROM %s AND scope IS NOT DISTINCT FROM %s AND minutes IS NOT DISTINCT FROM %s "
        "ORDER BY read_at DESC, id DESC LIMIT 2", (provider, kind, account, scope, minutes)).fetchall()
    if last and last[0][1] >= at:                                 # the cached reading, again
        return
    if len(last) == 2 and all(_same(row[2], row[3], percent, resets) for row in last):
        conn.execute("UPDATE limit_reading SET read_at = %s, resets_at = %s WHERE id = %s", (at, resets, last[0][0]))
        return
    conn.execute("INSERT INTO limit_reading (id, provider, account, kind, scope, minutes, percent, resets_at, read_at) "
                 "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                 (uuid7(), provider, account, kind, scope, minutes, percent, resets, at))


def _same(before: int, reset, percent: int, resets) -> bool:
    """The window has not moved since that row; the reset of an unused one moves by itself."""
    return before == percent and (percent == 0 or share.same_reset(reset, resets))


@contextmanager
def around(conn, env):
    """What to call before each model of a pass: the first call reads the limit, and the end of the pass reads it
    again if there was one. env — the environment of the pass, without the chosen accounts."""
    read = None

    def begin() -> None:
        nonlocal read
        if read is None:
            read = _read(conn, env)
    try:
        yield begin
    finally:
        if read:
            _read(conn, env)


def _read(conn, env) -> bool:
    from ..agents import accounts, usage

    if not usage.wanted():
        return False
    try:
        out = usage.summary(accounts.drop_private(env), keyed=accounts.keyed(conn), patience=PATIENCE)
        store(conn, out["providers"])
    except Exception:
        log.warning("the limit was not read around a pass", exc_info=True)
    return True
