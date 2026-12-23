"""The joined view of a record and its versions (plan part 3, (d)): the only place that reads both rows."""
from __future__ import annotations

from .errors import not_ready


def graph(conn, ref, *, at=None, cursor=None, limit=50, agent, team=False, principal=None):
    raise not_ready("the versions of a record")


def compare(conn, ref, a, b, *, agent, team=False, principal=None):
    raise not_ready("comparing versions")
