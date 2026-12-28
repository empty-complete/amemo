"""Which end a link starts in, and what becomes of a verdict that cannot be written: the rules alone, without a
database (link_review.link_start, maintenance.runs.apply_review)."""
import contextlib
import uuid

import psycopg
import pytest

from amemo.catalyst import scope
from amemo.link_review import link_start
from amemo.maintenance import access, runs

A, B = uuid.UUID(int=1), uuid.UUID(int=2)


@pytest.mark.parametrize("starts, symmetric, ends", [
    ({A, B}, False, (A, B)), ({A, B}, True, (A, B)),
    ({A}, False, (A, B)), ({A}, True, (A, B)),            # it starts where it may already
    ({B}, True, (B, A)),                                  # the same relation, turned round
    ({B}, False, None),                                   # turned round, it would say something else
    (set(), False, None), (set(), True, None)])
def test_a_link_starts_where_catalyst_may_write_it(starts, symmetric, ends):
    assert link_start(A, B, starts, symmetric) == ends


class Conn:
    def transaction(self):
        return contextlib.nullcontext()


@pytest.fixture
def verdict(monkeypatch):
    """(apply one verdict whose writing raises this error, the reasons it was put aside with)."""
    marks, aside = [], []
    monkeypatch.setattr(runs, "run_operation", lambda *_: contextlib.nullcontext())
    monkeypatch.setattr(scope, "recheck", lambda _conn: None)
    monkeypatch.setattr(access, "refusal", lambda *_: "cloud_record")

    def failed_before(_conn, _run, mark):
        marks.append(mark)
        return marks.count(mark) > 1

    monkeypatch.setattr(runs, "failed_before", failed_before)

    def write(error):
        def apply(*_):
            raise error
        return runs.apply_review(Conn(), ("review", "linker", "reviewer", [A, B]), apply, None,
                                 lambda _conn, _review, reason: aside.append(reason))
    return write, aside


def test_what_the_database_refuses_is_put_aside_at_once(verdict):
    write, aside = verdict
    refusal = psycopg.errors.RaiseException("amemo_sync: change its records through the server")
    assert write(refusal) == "void:cloud_record" and aside == ["cloud_record"]


def test_another_failure_falls_once_and_is_put_aside_the_second_time(verdict):
    write, aside = verdict
    with pytest.raises(KeyError):
        write(KeyError("kind"))
    assert aside == []
    assert write(KeyError("kind")) == "void:not_written" and aside == ["not_written"]


def test_a_deadlock_is_never_the_fault_of_the_verdict(verdict):
    write, aside = verdict
    for _ in range(3):
        with pytest.raises(psycopg.OperationalError):
            write(psycopg.errors.DeadlockDetected("deadlock"))
    assert aside == []
