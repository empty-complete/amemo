"""When a pass nobody asked for is due («Когда»): a day begins at 03:00 of this computer. No database."""
from datetime import datetime, timedelta

from amemo.maintenance.when import due


def at(day, hour, minute=0):
    return datetime(2026, 12, day, hour, minute).astimezone()


def state(last=None, result="done", **kw):
    return {"enabled": True, "paused": False, "run_when": "day", "last_run_at": last, "last_result": result, **kw}


def test_the_first_pass_is_due_at_once_and_only_while_the_switch_is_on():
    assert due(state(), at(10, 12)) and due(state(run_when="week"), at(10, 12))
    for off in ({"enabled": False}, {"paused": True}, {"run_when": "button"}):
        assert not due(state(**off), at(10, 12))


def test_once_a_day_after_three_and_a_missed_week_is_one_pass():
    assert not due(state(at(9, 4)), at(10, 2, 59)) and due(state(at(9, 4)), at(10, 3, 1))
    assert not due(state(at(10, 3, 1)), at(10, 23))
    assert due(state(at(1, 9)), at(10, 14)) and not due(state(at(10, 14)), at(10, 15))
    assert due(state(at(9, 4), run_when="now"), at(10, 3, 1))                  # the pass of the day stays there too


def test_once_a_week_comes_on_the_same_day_of_the_week():
    weekly = state(at(3, 10), run_when="week")
    assert not due(weekly, at(9, 23)) and not due(weekly, at(10, 2)) and due(weekly, at(10, 4))


def test_a_pass_that_failed_is_tried_again_in_three_hours_not_at_once():
    for result in ("failed", "skipped", "refused"):
        tried = state(at(10, 9), result)
        assert not due(tried, at(10, 11)) and due(tried, at(10, 9) + timedelta(hours=3))
    assert not due(state(at(10, 9), "partial"), at(10, 23))                    # the person stopped it
