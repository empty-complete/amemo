"""read-7 witness-programs-1: a witness whose time lies outside 2000 … tomorrow is not taken (a year past 9999 or
before 1 would be stored and then stop every reader of the crystal). No database."""
import pytest

from amemo import witness

CLAIM = {"record": "01900000-0000-7000-8000-000000000001", "text": "vk1:x", "source": "0",
         "digest": "sha256:" + "ab" * 32, "quote": "sha256:" + "cd" * 32, "verdict": "ok"}


@pytest.mark.parametrize("at", ["9999-12-31T23:59:59-12:00", "0001-01-01T00:00:00+14:00", "1999-12-31T23:00:00Z",
                                "2999-01-01T00:00:00Z", "2026-12-26T00:00:00"])
def test_a_time_out_of_range_or_without_a_zone_is_refused(at):
    assert witness._fields({**CLAIM, "at": at}) is None


def test_a_time_of_today_is_taken_in_utc():
    got = witness._fields({**CLAIM, "at": "2026-12-26T05:00:00+05:00"})
    assert got is not None and got["at"].utcoffset().total_seconds() == 0 and got["at"].hour == 0
