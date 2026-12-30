"""The share of the limit that went to Catalyst (amemo.catalyst.share), on invented rows. No database."""
from datetime import datetime, timedelta, timezone

from amemo.catalyst.share import Reading, Run, Share, share

START = datetime(2026, 12, 21, tzinfo=timezone.utc)
WEEK = 7 * 24 * 60


def at(hours):
    return START + timedelta(hours=hours)


def read(hours, percent, week=0):
    return Reading(at(hours + week * 168), percent, at((week + 1) * 168))


def run(hours, length=0.5, weight=100, week=0):
    return Run(at(hours + week * 168), at(hours + length + week * 168), weight)


def told(readings, runs, since=START):
    return share(readings, runs, minutes=WEEK, since=since)


def test_the_bound_is_the_growth_around_our_runs_and_one_point_for_each_row_of_them():
    readings = [read(10, 4), read(11, 6), read(12, 7), read(20, 30), read(21, 31)]
    # 4 → 6 → 7 around two neighbouring runs is one row, 30 → 31 is another; 7 → 30 was spent by other programs
    assert told(readings, [run(10.2), run(11.2), run(20.2)]) == Share("bound", 3 + 1 + 1 + 1)
    # a run over the reading at 11 joins its intervals; one that ends exactly at a reading does not reach the next
    assert told(readings, [run(10.5, 1)]) == Share("bound", 3 + 1)
    assert told(readings, [run(11.5, 0.5)]) == Share("bound", 1 + 1)
    # before the first reading the window began with its own zero
    assert told([read(10, 4), read(11, 6)], [run(9)]) == Share("bound", 4 + 1)
    assert told([read(10, 4)], [run(9)]) == Share("bound", 4)                     # never above what is used
    assert told([read(10, 0), read(11, 0)], [run(10.2)]) == Share("bound", 1)     # less than a point still is not zero


def test_nothing_is_said_of_a_window_that_is_not_known_whole():
    readings, runs = [read(10, 4), read(11, 6)], [run(10.2)]
    assert told(readings, []) == told([], runs) == told(readings, runs, since=None) == Share("tokens")
    assert told(readings, runs, since=at(1)) == Share("tokens")                   # the window is older than the journal
    assert told(readings, [run(12)]) == Share("tokens")                          # not read since the run
    assert share(readings, runs, minutes=None, since=START) == Share("tokens")
    assert told([*readings, Reading(at(170), 0, None)], runs) == Share("tokens")    # the next window has not begun
    # a fall under the same reset time: the limit was given back early, and what was before is not comparable
    assert told([*readings, read(12, 0), read(13, 2)], [*runs, run(12.2)]) == Share("tokens")
    # one point down is rounding
    assert told([*readings, read(12, 5), read(13, 6)], runs) == Share("bound", 3)


def test_growth_never_runs_over_a_reset():
    readings = [read(160, 80), read(5, 3, week=1), read(6, 5, week=1)]
    assert told(readings, [run(165, 6)]) == Share("bound", 4)                     # 0 → 3 of the new week, not 80 → 3
    assert told(readings, [run(5.2, week=1)]) == Share("bound", 3)
    # the provider names the same reset with some seconds of difference
    moved = Reading(at(168 + 7), 6, at(2 * 168) + timedelta(seconds=40))
    assert told([*readings, moved], [run(6.2, week=1)]) == Share("bound", 2)


def history(growths, weight=100):
    """The week before: one run between two readings for each growth, with an hour of quiet after it."""
    readings, runs, percent = [read(0, 0)], [], 0
    for n, growth in enumerate(growths):
        readings.append(read(2 * n + 1, percent))
        runs.append(run(2 * n + 1.2, weight=weight))
        percent += growth
        readings.append(read(2 * n + 2, percent))
    return readings, runs


NOW = [read(1, 10, week=1), read(2, 30, week=1), read(3, 31, week=1)]


def test_enough_clear_rows_give_an_estimate_and_never_more_than_the_bound():
    readings, runs = history([4, 4, 5, 12, 20])
    # the low quarter: 4 points for a weight of 100; others spent the rest of 10 → 30
    assert told(readings + NOW, [*runs, run(1.2, weight=150, week=1)]) == Share("estimate", 6)
    assert told(readings + NOW, [*runs, run(2.2, weight=500, week=1)]) == Share("estimate", 1 + 1)
    # one of the five is too small to say anything, or has a run without a price: only the bound
    small, before = history([4, 4, 5, 12, 2])
    few = told(small + NOW, [*before, run(2.2, week=1)])
    assert few == Share("bound", 2) and few.price is None
    unknown = [Run(runs[0].start, runs[0].end, None), *runs[1:]]
    assert told(readings + NOW, [*unknown, run(2.2, week=1)]) == Share("bound", 2)
    # a run of this week told no tokens: no estimate, but the price is known for the others
    silent = told(readings + NOW, [*runs, run(2.2, weight=None, week=1)])
    assert silent == Share("bound", 2) and silent.price == 4 / 100


def test_a_run_the_readings_do_not_hold_whole_gives_no_price():
    readings, runs = history([4, 4, 5, 12, 20])
    late = [*runs[:-1], Run(runs[-1].start, at(24), 100)]                         # went on after the last reading
    assert told(readings + NOW, [*late, run(2.2, week=1)]) == Share("bound", 2)
    # two at the same time are one run with both weights: 4 points for 200
    both = [Run(r.start + timedelta(minutes=5), r.end, r.weight) for r in runs]
    assert told(readings + NOW, [*runs, *both, run(1.2, weight=150, week=1)]) == Share("estimate", 3)
