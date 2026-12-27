"""The readings of the provider's limit (limit_reading, 0091): kept when a window changed, and around a pass.

The status bar reads the limit every few minutes (agents.usage); what it read is stored when the percent or the reset
is not what the last row says. A pass reads once before its first model and once after its last, so that what it spent
is not mixed with a whole day of other work; the freshness of agents.usage holds for it too. When the person turned the
reading of the limit off nobody asks the client: a pass then reads nothing. Nothing here ever breaks the work.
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


def store(target, providers, *, always: bool = False) -> None:
    """Keep the windows of agents.usage.summary. target — the connection, or a function that opens one; always — also
    a window that did not change (around a pass)."""
    try:
        read = [p for p in providers if p["state"] == "ok" and p["read_at"] and p["windows"]]
        if not read:
            return
        with (target() if callable(target) else nullcontext(target)) as conn, conn.transaction():
            for p in read:
                account, at = spending.account(p["provider"]), datetime.fromisoformat(p["read_at"])
                same = Counter(_name(w) for w in p["windows"])
                for w in p["windows"]:
                    if same[_name(w)] == 1:                   # two windows of one name cannot be told apart later
                        _store(conn, p["provider"], account, w, at, always)
    except Exception:
        log.warning("the reading of the limit was not kept", exc_info=True)


def _name(w) -> tuple:
    return w["kind"], w["scope"] and w["scope"][:160], w["minutes"] or None


def _store(conn, provider, account, w, at: datetime, always: bool) -> None:
    kind, scope, minutes = _name(w)
    resets = datetime.fromisoformat(w["resets_at"]) if w["resets_at"] else None
    last = conn.execute(
        "SELECT percent, resets_at, read_at FROM limit_reading WHERE provider = %s AND kind = %s "
        "AND account IS NOT DISTINCT FROM %s AND scope IS NOT DISTINCT FROM %s AND minutes IS NOT DISTINCT FROM %s "
        "ORDER BY read_at DESC LIMIT 1", (provider, kind, account, scope, minutes)).fetchone()
    if last and (last[2] >= at or not (always or _changed(last, w["percent"], resets))):
        return
    spending.sweep(conn)
    conn.execute("INSERT INTO limit_reading (id, provider, account, kind, scope, minutes, percent, resets_at, read_at) "
                 "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                 (uuid7(), provider, account, kind, scope, minutes, w["percent"], resets, at))


def _changed(last, percent: int, resets) -> bool:
    if last[0] != percent:
        return True
    return percent > 0 and not share.same_reset(last[1], resets)      # the reset of an unused window moves by itself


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
        store(conn, out["providers"], always=True)
    except Exception:
        log.warning("the limit was not read around a pass", exc_info=True)
    return True
