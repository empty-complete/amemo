"""The state of a pair «own record — cloud record» (specification 2026-12-23-amemo-record-versions-design,
«Состояния»; the check, scenarios: «The state machine»).

The state is computed from facts only, so it is the same after every exchange and restart. The first state that
matches wins:

0 DIFFERENT      the person marked «это разные записи»: nothing is shown;
1 OWN_RETIRED    the own record is rejected, deprecated or superseded: a line in «Версии»; bulk actions skip it;
2 OWN_ALONE      no cloud copy (disconnected, or the copy is gone): the date of the last exchange in «Версии»;
3 SAME           equal version keys: nothing; the base moves silently (move_base);
4 CLOUD_RETIRED  the cloud record is out of use: one line with the reason; «Отклонить и мою» is only offered;
5 UNKNOWN        no proven common past: «Сравнить»; bulk actions skip it;
6 OWN_GOES_ON    the cloud did not change since the base: quiet;
7 CLOUD_NEWER    only the cloud changed: «есть новее»;
8 BOTH_CHANGED   both changed: places == 0 «изменили разные места», else «изменили одно и то же: N мест».

The base is the cloud text of the newest answer that is not undone; before the first answer, the proven common
revision (content.common_revision). After «Оставить мою» states 7 and 8 are quiet: only a dot on the versions
icon, no strip and no counter. An answer loses its force only when the cloud text changes: then the base is still
the text it saw, and only changes after it count.

Pure functions: no database. A state never makes a review item (rule 6 of the promise).
"""
from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from enum import IntEnum


class Kind(IntEnum):
    DIFFERENT = 0
    OWN_RETIRED = 1
    OWN_ALONE = 2
    SAME = 3
    CLOUD_RETIRED = 4
    UNKNOWN = 5
    OWN_GOES_ON = 6
    CLOUD_NEWER = 7
    BOTH_CHANGED = 8


# answers kept in version_answer, by the names of migration 0059 (its CHECK); every one of them remembers the
# cloud text it saw. different marks the pair (state 0) and is not a base
ANSWERS = ("keep", "update", "merge", "own", "send", "same", "different", "base")
KEPT = "keep"
# the statuses of the schema (model_v1.Status) that take a record out of use
RETIRED = ("rejected", "deprecated", "superseded")


@dataclass(frozen=True)
class Answer:
    """One row of version_answer as the state needs it, oldest first in a list."""
    answer: str
    seen_key: str | None
    undone: bool = False


@dataclass(frozen=True)
class Facts:
    """What decides the state. own_key and cloud_key are version keys (content.version_key; cloud_key None when there
    is no cloud copy); base_key is the key of the base (base_of), None without a proven common past; places is the
    number of places that both sides changed (len(merge3(...).places)), needed only for state 8."""
    own_key: str
    cloud_key: str | None = None
    base_key: str | None = None
    different: bool = False
    own_retired: bool = False
    cloud_retired: bool = False
    last_answer: str | None = None
    places: int | None = None


@dataclass(frozen=True)
class State:
    """kind; quiet — only a dot (after «Оставить мою»); asks — a strip on the record asks about the cloud text;
    move_base — SAME with another base: write the silent answer «same»; places — for BOTH_CHANGED."""
    kind: Kind
    quiet: bool = False
    asks: bool = False
    move_base: bool = False
    places: int | None = None

    @property
    def mergeable(self) -> bool:
        """BOTH_CHANGED with no place to choose: merged in one click."""
        return self.kind == Kind.BOTH_CHANGED and self.places == 0


def retired(status: str | None) -> bool:
    return status in RETIRED


def newest(answers: Sequence[Answer]) -> Answer | None:
    """The newest answer that is not undone."""
    for a in reversed(answers):
        if not a.undone:
            return a
    return None


def base_of(answers: Sequence[Answer], common_key: str | None) -> str | None:
    """The key of the base: the cloud text the newest valid answer saw; before any answer, the proven common one."""
    a = newest(answers)
    if a is not None and a.seen_key is not None:
        return a.seen_key
    return common_key


def state(f: Facts) -> State:
    """The state of a pair: the first that matches (see the module text)."""
    if f.different:
        return State(Kind.DIFFERENT)
    if f.own_retired:
        return State(Kind.OWN_RETIRED)
    if f.cloud_key is None:
        return State(Kind.OWN_ALONE)
    if f.own_key == f.cloud_key:
        return State(Kind.SAME, move_base=f.base_key != f.cloud_key)
    if f.cloud_retired:
        return State(Kind.CLOUD_RETIRED)
    if f.base_key is None:
        return State(Kind.UNKNOWN)
    if f.cloud_key == f.base_key:
        return State(Kind.OWN_GOES_ON)
    quiet = f.last_answer == KEPT
    if f.own_key == f.base_key:
        return State(Kind.CLOUD_NEWER, quiet=quiet, asks=not quiet)
    return State(Kind.BOTH_CHANGED, quiet=quiet, asks=not quiet, places=f.places)
