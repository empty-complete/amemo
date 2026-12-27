"""The owner's policy: which crystals an agent may read or serve.

Kept apart from scope, which acts on it: the command hook (amemo/agents/hooks.py) asks at every prompt from a process
of its own, within a budget of a second, and cannot afford to import the whole write path for one question."""
from __future__ import annotations

import uuid
from collections.abc import Mapping

MODES = ("deny", "read", "service")
PRIORITIES = ("auto", "low", "normal", "high")


def effective(policy, granted, selected, *, service=False):
    """Intersect grants with the operation and selection. None selects every granted crystal."""
    modes = {"service"} if service else {"service", "read"}
    allowed = frozenset(c for c in granted if policy.get(c, "service") in modes)
    return allowed if selected is None else allowed.intersection(selected)


def policy_for(conn, owner) -> tuple[Mapping[uuid.UUID, str], int]:
    """Current modes (including server ceilings) and revocation epoch, in one snapshot."""
    data = settings(conn, owner)
    return {uuid.UUID(row["crystal"]): row["effective"] for row in data["crystals"]}, data["epoch"]


def readable(conn, owner) -> frozenset[uuid.UUID]:
    """The crystals a program of this owner reads: the same set scope.operation opens for a reading MCP tool, asked
    without its writes. The one place to ask it. No trusted owner is an error, never «every crystal»."""
    if not isinstance(owner, str) or not owner.startswith("person:"):
        raise ValueError("a trusted owner is required")
    modes, _ = policy_for(conn, owner)
    return effective(modes, modes, None)


def settings(conn, owner):
    rows = conn.execute(
        "SELECT coalesce(e.epoch, 0), coalesce(e.priority_edits, 0), c.id, c.name, "
        "coalesce(p.mode, 'service'), coalesce(p.priority, 'auto'), "
        "amemo_catalyst_server_mode(r) "
        "FROM (VALUES (%s::text)) actor(owner) LEFT JOIN catalyst_policy_epoch e USING (owner) "
        "LEFT JOIN crystal c ON c.retired_at IS NULL LEFT JOIN remote r ON r.crystal=c.id "
        "LEFT JOIN catalyst_policy p ON p.crystal=c.id AND p.owner=actor.owner ORDER BY lower(c.name), c.id",
        (owner,)).fetchall()
    return {"epoch": rows[0][0], "version": rows[0][0] + rows[0][1], "crystals": [
        {"crystal": str(cid), "name": name, "mode": mode, "priority": priority, "server": server,
         "effective": min(mode, server, key=MODES.index)}
        for _, _, cid, name, mode, priority, server in rows if cid is not None]}
