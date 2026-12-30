"""What part of a provider's limit went to the work of Catalyst: pure functions over the readings and the runs.

No provider says which program spent a percent. So there are three levels, and the best one that can be defended is
told:
  tokens    nothing is known about the limit yet, only the tokens of the runs;
  bound     «not more than N points»: what the limit grew by between the readings around our runs, and one point more
            for rounding for each unbroken row of them. Other programs of the account can only make it larger, and it
            needs no guess about how a plan weighs tokens;
  estimate  «about N points»: enough earlier rows with a clear growth give the price of a weighted token. The low
            quarter of these prices is taken, because other programs only push a price up. Never above the bound.

Only readings of one account and one window are compared. A window begins with its own zero, so a growth never runs over
a reset. A window that began before the journal did has no share: our earlier runs in it are not known.
"""
from __future__ import annotations

from bisect import bisect_left, bisect_right
from dataclasses import dataclass, field
from datetime import datetime, timedelta

SLACK = timedelta(minutes=10)            # the provider names the same reset a little differently from read to read
FALL = 3                                 # points; a smaller step down is rounding, a larger one is a reset
GROWTH = 3                               # points; a smaller growth says nothing about a price
ENOUGH = 5                               # rows with such a growth before an estimate is told


@dataclass(frozen=True)
class Reading:
    at: datetime
    percent: int
    resets_at: datetime | None


@dataclass(frozen=True)
class Run:
    start: datetime
    end: datetime
    weight: int | None                   # tokens weighted by the list price; None — not known


@dataclass(frozen=True)
class Share:
    level: str                           # tokens | bound | estimate
    points: int | None = None
    price: float | None = field(default=None, compare=False)     # points for a weighted token, once it can be told


@dataclass
class _Window:
    points: list[tuple[datetime, int]]
    resets_at: datetime
    whole: bool = True                   # known from its beginning


@dataclass
class _Row:
    """Neighbouring intervals that a run joins, or one interval without a run."""
    growth: int
    runs: list[Run] = field(default_factory=list)
    clean: bool = True                   # every run of it lies inside the readings

    @property
    def weight(self) -> int | None:
        weights = [r.weight for r in self.runs]
        return None if None in weights else sum(weights)


def same_reset(a: datetime | None, b: datetime | None) -> bool:
    return a == b or (a is not None and b is not None and abs(a - b) <= SLACK)


def _windows(readings: list[Reading], length: timedelta) -> list[_Window]:
    """readings — in the order of time."""
    out: list[_Window] = []
    for r in readings:
        if r.resets_at is None:                               # nobody has used the window: it has not begun
            continue
        last = out[-1] if out else None
        if last and same_reset(last.resets_at, r.resets_at):
            if r.percent > last.points[-1][1] - FALL:
                last.points.append((r.at, r.percent))
            else:                                             # reset ahead of time: what was before is not comparable
                out.append(_Window([(r.at, r.percent)], r.resets_at, whole=False))
        else:
            begin = min(r.resets_at - length, r.at)
            out.append(_Window([(begin, 0), (r.at, r.percent)], r.resets_at))
    return out


def _merged(runs) -> list[Run]:
    """Runs that went at the same time are one: a reading cannot tell them apart."""
    out: list[Run] = []
    for r in sorted(runs, key=lambda r: r.start):
        if out and r.start <= out[-1].end:
            last = out[-1]
            weight = None if last.weight is None or r.weight is None else last.weight + r.weight
            out[-1] = Run(last.start, max(last.end, r.end), weight)
        else:
            out.append(r)
    return out


def _rows(window: _Window, runs: list[Run]) -> list[_Row]:
    """The window cut at every reading that no run was going over. runs — _merged ones."""
    out: list[_Row] = []
    for (begin, low), (end, high) in zip(window.points, window.points[1:]):
        first = bisect_right(runs, begin, key=lambda r: r.end)
        here = runs[first:bisect_left(runs, end, lo=first, key=lambda r: r.start)]
        crossed = bool(here) and here[0].start < begin
        if crossed and out:
            out[-1].growth += max(0, high - low)
            out[-1].runs += here[1:]
        else:
            out.append(_Row(max(0, high - low), here, clean=not crossed))
    if out and out[-1].runs and out[-1].runs[-1].end > window.points[-1][0]:
        out[-1].clean = False                                 # the last reading was before the end of the run
    return out


def _bound(rows: list[_Row], used: int) -> int | None:
    total, busy = None, False
    for row in rows:
        if row.runs:
            total = (total or 0) + row.growth + (not busy)
        busy = bool(row.runs)
    return None if total is None else min(total, max(used, 1))


def share(readings, runs, *, minutes: int | None, since: datetime | None) -> Share:
    """The share of our runs in the newest window of these readings, in points of the limit.

    readings — of one account and one window, the old ones too: they give the price. runs — the ones that may have
    spent it. minutes — how long the window lasts. since — when the journal began."""
    readings = sorted(readings, key=lambda r: r.at)
    if not readings or readings[-1].resets_at is None or not minutes or since is None:
        return Share("tokens")
    windows = _windows(readings, timedelta(minutes=minutes))
    current, merged = windows[-1], _merged(runs)
    if not current.whole or current.points[0][0] < since:
        return Share("tokens")
    rows = _rows(current, merged)
    bound = _bound(rows, current.points[-1][1])
    if bound is None:
        return Share("tokens")
    prices = sorted(row.growth / row.weight for w in windows for row in _rows(w, merged)
                    if row.clean and row.growth >= GROWTH and row.weight)
    if len(prices) < ENOUGH:
        return Share("bound", bound)
    weights = [r.weight for row in rows for r in row.runs]
    price, spent = prices[(len(prices) - 1) // 4], sum(w or 0 for w in weights)
    price = min(price, bound / spent) if spent else price
    if None in weights:                                       # a run told no tokens: not «about», the price stands
        return Share("bound", bound, price)
    return Share("estimate", min(round(price * spent), bound), price)


def over(readings, *, minutes: int, now: datetime) -> list[tuple[datetime, int]]:
    """The windows that are over: when each was reset and the most that was used in it, the oldest first."""
    windows = _windows(sorted(readings, key=lambda r: r.at), timedelta(minutes=minutes))
    return [(w.resets_at, max(percent for _, percent in w.points)) for w in windows if w.resets_at <= now]
