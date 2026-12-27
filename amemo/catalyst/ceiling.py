"""How much of the weekly limit the passes nobody asked for may take («Не больше за неделю», 0092).

Two brakes, both only for a sign-in: an own key has no weekly limit, and Claude Code may run on one too.
  week_full   the week is used to FULL percent, by whatever program. This is the provider's own number for the whole
              account, and what is left of it is the person's.
  week_share  the passes have used week_share percent. That can be said only when a token has a price (share).
              «Not more than N points» would stop them for the work of other programs, so until there is a price
              only the runs of the day hold them (resources.background_left). A run that told no tokens is not counted.
What the person asked for never waits here and is not counted in week_share.
"""
from __future__ import annotations

from datetime import datetime, timedelta

from psycopg.rows import dict_row

from ..agents import accounts
from . import spending, spending_report as journal

FULL = 90
REASONS = ("week_share", "week_full")


def signed_in(conn, client: str) -> str | None:
    """The provider whose weekly limit this client spends; None — it runs on a key of the person."""
    provider = spending.PROVIDERS[client] if client in spending.SIGNIN else None
    return None if provider in accounts.keyed(conn) else provider


def weeks(conn, provider: str) -> tuple[str | None, list[list[dict]]]:
    """The account in use and the readings of its weekly windows, one list for each window, in the order of time."""
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute("SELECT account, kind, scope, minutes, percent, resets_at, read_at FROM limit_reading "
                           "WHERE provider = %s AND kind IN ('week', 'model') ORDER BY read_at, id",
                           (provider,)).fetchall()
    # not known since the start of the service: the one that was read last
    account = spending.account(provider) or (rows[-1]["account"] if rows else None)
    windows: dict = {}
    for r in rows:
        if r["account"] == account:
            windows.setdefault((r["kind"], r["scope"], r["minutes"]), []).append(r)
    return account, list(windows.values())


def held(conn, client: str, model: str, now: datetime | None = None) -> dict | None:
    """Why a pass by this client and model waits, and until when; None — it may go on."""
    now, provider = now or spending.now(), signed_in(conn, client)
    if provider is None:
        return None
    account, windows = weeks(conn, provider)
    mine = [w for w in windows if w[-1]["resets_at"] and journal.goes_on(w[-1], now)
            and journal.within(w[-1]["scope"], model)]
    if not mine:
        return None
    full = [w[-1]["resets_at"] for w in mine if w[-1]["percent"] >= FULL]
    if full:
        return {"reason": "week_full", "until": max(full)}
    allowed = conn.execute("SELECT week_share FROM maintenance_state WHERE id = 1").fetchone()[0]
    if allowed is None:
        return None
    since, runs = journal.begun(conn), journal.of_account(journal.kept(conn), provider, account)
    used = [w[-1]["resets_at"] for w in mine if _passes(w, runs, account, since) >= allowed]
    return {"reason": "week_share", "until": max(used)} if used else None


def _passes(readings, runs, account, since) -> float:
    """Points of this window that went to passes nobody asked for, the runs since the last reading too; 0 — unknown."""
    last = readings[-1]
    runs = [r for r in runs if journal.within(last["scope"], r["model"])]
    price = journal.told(readings, runs, account, since).price
    begin = last["resets_at"] - timedelta(minutes=journal.length(last) or journal.WEEK)
    return (price or 0) * sum(r["weight"] or 0 for r in runs
                              if r["ref_kind"] == "pass" and not r["asked"] and r["finished_at"] > begin)
