"""When a pass nobody asked for is due («Когда», maintenance_state.run_when): a function of the clock and the last pass.

A day begins at 03:00 of this computer. The pass of the day is due after it and goes in the first calm minute while
the app is open (service.capture_work). Days on which the computer was off are caught up by one pass, not by one each.
"""
from __future__ import annotations

from datetime import datetime, timedelta

HOUR = 3
AGAIN = timedelta(hours=3)               # after a pass that did not come to its end


def due(st: dict, now: datetime) -> bool:
    """st — runs.state(conn). In the mode «now» this is only the pass of the day: a saved record wakes the others."""
    if not st["enabled"] or st["paused"] or st["run_when"] == "button":
        return False
    last = st["last_run_at"]
    if last is None:
        return True
    if st["last_result"] not in ("done", "partial"):
        return now - last >= AGAIN
    begin = now.astimezone().replace(hour=HOUR, minute=0, second=0, microsecond=0)
    if begin > now:
        begin -= timedelta(days=1)
    return last < begin - timedelta(days=6 if st["run_when"] == "week" else 0)
