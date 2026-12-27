"""The owner's policy: which crystals Catalyst reads and writes, and how soon he looks at them.

Kept apart from scope, which acts on it: the command hook (amemo/agents/hooks.py) asks at every prompt from a process
of its own, within a budget of a second, and cannot afford to import the whole write path for one question. The right
itself is answered by amemo/rights.py, for Catalyst and for every program alike."""
from __future__ import annotations

import uuid
from collections.abc import Mapping

from .. import rights

MODES = rights.MODES
PRIORITIES = ("auto", "low", "normal", "high")


def effective(policy, granted, selected, *, service=False):
    """Intersect grants with the operation and selection: what is read, or with service what is written. None selects
    every granted crystal; a crystal the policy does not name is closed."""
    modes = {"service"} if service else {"service", "read"}
    allowed = frozenset(c for c in granted if policy.get(c, "deny") in modes)
    return allowed if selected is None else allowed.intersection(selected)


def policy_for(conn, owner) -> tuple[Mapping[uuid.UUID, str], int]:
    """Catalyst's current modes (including server ceilings) and revocation epoch, in one snapshot."""
    data = settings(conn, owner)
    return {uuid.UUID(row["crystal"]): row["effective"] for row in data["crystals"]}, data["epoch"]


def readable(conn, owner, who=rights.CATALYST) -> frozenset[uuid.UUID]:
    """The crystals an agent of this owner reads: the same set scope.operation opens for a reading MCP tool, asked
    without its writes. who — Catalyst or a program (rights.program_of). No trusted owner is an error, never «every
    crystal»."""
    return rights.of(conn, owner, who).visible


def settings(conn, owner):
    rows = conn.execute(
        "SELECT coalesce(e.epoch, 0), coalesce(e.epoch + e.priority_edits + e.right_edits, 0), c.id, c.name, "
        "amemo_right_chosen(actor.owner, 'catalyst', c.id), coalesce(p.priority, 'auto'), amemo_right_server(c.id), "
        "amemo_right(actor.owner, 'catalyst', c.id) "
        "FROM (VALUES (%s::text)) actor(owner) LEFT JOIN catalyst_policy_epoch e USING (owner) "
        "LEFT JOIN crystal c ON c.retired_at IS NULL "
        "LEFT JOIN catalyst_policy p ON p.crystal=c.id AND p.owner=actor.owner ORDER BY lower(c.name), c.id",
        (owner,)).fetchall()
    return {"epoch": rows[0][0], "version": rows[0][1], "crystals": [
        {"crystal": str(cid), "name": name, "mode": mode, "priority": priority, "server": server, "effective": allowed}
        for _, _, cid, name, mode, priority, server, allowed in rows if cid is not None]}
