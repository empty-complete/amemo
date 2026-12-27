"""Ground the keeper's proposed molecule in the numbered excerpts supplied in this exchange."""
from __future__ import annotations

import uuid

from .. import derived, private, rights, visibility


def source_edges(conn, sources):
    numbers = {uuid.UUID(source["ref"][4:]): n for n, source in enumerate(sources, 1)}
    return sorted({tuple(sorted((numbers[a], numbers[b]))) for a, b in derived.molecule_edges(conn, list(numbers))})


def _text(value, limit):
    return (isinstance(value, str) and 0 < len(value.strip()) <= limit and not private.marked(value)
            and "\x00" not in value and not any(0xD800 <= ord(c) <= 0xDFFF for c in value))


def proposal(value, sources, edges):
    if not isinstance(value, dict) or not _text(value.get("name"), 160) or not _text(value.get("rationale"), 1500):
        return None
    members = value.get("members")
    if (not isinstance(members, list) or not 2 <= len(members) <= len(sources)
            or any(type(n) is not int or not 1 <= n <= len(sources) for n in members)
            or len(set(members)) != len(members) or derived.unconnected_members(members, edges)):
        return None
    return {"id": str(uuid.uuid4()), "name": value["name"].strip(), "rationale": value["rationale"].strip(),
            "members": [{"ref": sources[n - 1]["ref"], "revision": sources[n - 1]["revision"]} for n in members]}


def visible_pins(conn, refs):
    """Current shareable revision for each requested atom. Inactive and whole-private notes have no pin."""
    ids = [uuid.UUID(ref[4:]) for ref in refs]
    if not ids:
        return {}
    rows = conn.execute("SELECT c.atom_id, c.n, c.payload FROM atom_current c JOIN atom a ON a.id=c.atom_id "
                        "WHERE NOT EXISTS (SELECT FROM catalyst_memory_item i WHERE i.atom=a.id) AND a.id = ANY(%s::uuid[]) AND a.status IN ('draft','needs_review','auto_verified','verified') "
                        f"AND {visibility.sql('a')}"
                        " AND coalesce(c.payload->'scope'->>'visibility','') <> 'private'", (ids,))
    return {f"atm:{aid}": n for aid, n, payload in rows if not private.marked_fields(payload)}


def create(conn, group, owner):
    pins = {m["ref"]: m["revision"] for m in group["members"]}
    # Record writers lock these rows before changing status or revisions. Re-read the heads after acquiring them.
    crystals = {crystal for crystal, in conn.execute(
        "SELECT crystal FROM atom WHERE id = ANY(%s::uuid[]) ORDER BY id FOR SHARE",
        ([uuid.UUID(ref[4:]) for ref in pins],))}
    if pins != visible_pins(conn, pins):
        raise derived.Conflict("stale_grouping", "a proposed member has changed or is no longer available")
    with rights.pressed(conn, crystals):                  # the owner pressed it: made as theirs, whatever Catalyst may
        return derived.molecule_create(conn, agent=owner, name=group["name"], rationale=group["rationale"],
                                       members=list(pins), client_key="keeper:" + group["id"])
