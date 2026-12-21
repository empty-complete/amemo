"""Personal write destinations. Owner and operation origin come from the service session."""
from .. import api, crystals, ids, team, visibility

NAMES = {"inbox": "Входящие", "agent_inbox": "От агентов", "catalyst": "Каталист"}


def assignments(conn, owner):
    return dict(conn.execute("SELECT purpose, crystal FROM catalyst_destination WHERE owner=%s", (owner,)))


def ensure(conn, owner):
    if not owner or not owner.startswith("person:") or team.initialised(conn):
        return {}
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (crystals.CRYSTALS_LOCK,))
        roles = assignments(conn, owner)
        if roles.keys() == NAMES.keys():
            return roles
        taken = {name.casefold() for name, in conn.execute("SELECT name FROM crystal WHERE retired_at IS NULL")}
        for purpose, base in NAMES.items():
            if purpose in roles:
                continue
            name, number = base, 1
            while name.casefold() in taken:
                number += 1
                name = f"{base} ({number})"
            crystal = ids.uuid7()
            conn.execute("INSERT INTO crystal(id,name) VALUES (%s,%s)", (crystal, name))
            conn.execute("INSERT INTO catalyst_destination(owner,purpose,crystal) VALUES (%s,%s,%s)",
                         (owner, purpose, crystal))
            roles[purpose] = crystal
            taken.add(name.casefold())
        return roles


def listing(conn, owner):
    """The owner's three destinations in a fixed order: where their own new notes go (inbox), where notes from
    connected agents go (agent_inbox) and Catalyst's own crystal (catalyst, its memory)."""
    roles = ensure(conn, owner)
    names = dict(conn.execute("SELECT id,name FROM crystal WHERE id=ANY(%s)", (list(roles.values()),)).fetchall())
    return {"destinations": [{"purpose": p, "crystal": str(roles[p]), "name": names.get(roles[p])}
                             for p in NAMES if p in roles]}


def assign(conn, owner, purpose, crystal):
    """Point one destination at another active crystal of this computer. A crystal serves one purpose; a connected
    team crystal is never a personal destination.

    Catalyst's memory moves only to an empty crystal that is not the main one, and it moves there whole: every
    record of the old memory crystal follows in the same transaction, so nothing Catalyst remembers drops out of
    Settings, recall, forget or delete."""
    if not isinstance(purpose, str) or purpose not in NAMES:
        raise api.BadRequest("purpose: inbox, agent_inbox or catalyst")
    if not owner or not owner.startswith("person:") or team.initialised(conn):
        raise api.Forbidden("personal destinations exist only on a local service")
    target = crystals.as_id(crystal)
    granted = visibility.current()
    if granted is not None and target not in granted:
        raise api.Forbidden("destination unavailable")
    ensure(conn, owner)
    with conn.transaction():
        if purpose == "catalyst":
            from . import memory_policy
            memory_policy.lock(conn, owner, invalidating=True)
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (crystals.CRYSTALS_LOCK,))
        crystals.require_active(conn, target)
        if conn.execute("SELECT to_regclass('remote') IS NOT NULL").fetchone()[0] and conn.execute(
                "SELECT 1 FROM remote WHERE crystal=%s", (target,)).fetchone():
            raise api.Forbidden("a team crystal cannot be a personal destination")
        if conn.execute("SELECT 1 FROM catalyst_destination WHERE crystal=%s AND NOT (owner=%s AND purpose=%s)",
                        (target, owner, purpose)).fetchone():
            raise api.Conflict("this crystal already serves another destination", code="destination_taken")
        if purpose == "catalyst":
            _move_memory(conn, owner, target)
        conn.execute("UPDATE catalyst_destination SET crystal=%s WHERE owner=%s AND purpose=%s",
                     (target, owner, purpose))
    return listing(conn, owner)


def _move_memory(conn, owner, target):
    from .. import records
    old, = conn.execute("SELECT crystal FROM catalyst_destination WHERE owner=%s AND purpose='catalyst'",
                        (owner,)).fetchone()
    if old == target:
        return
    if target == crystals.main_id(conn) or conn.execute("SELECT 1 FROM atom WHERE crystal=%s LIMIT 1",
                                                        (target,)).fetchone():
        raise api.Conflict("Catalyst's memory moves only to an empty crystal that is not the main one",
                           code="catalyst_memory_crystal")
    atoms = [r[0] for r in conn.execute("SELECT id FROM atom WHERE crystal=%s ORDER BY id", (old,))]
    if not atoms:
        return
    person = crystals._actor(conn, owner)
    last = records._lock_many(conn, [("atom", atom) for atom in atoms])
    at = max(crystals._now(), last) if last else crystals._now()
    conn.execute("UPDATE atom SET crystal=%s WHERE id=ANY(%s::uuid[])", (target, atoms))
    crystals._log_moves(conn, [(atom, old) for atom in atoms], agent=owner, person=person, crystal=target, at=at)


def destination(explicit, bound, *, external, defaults, allowed):
    target = explicit if explicit is not None else bound
    if target is None:
        target = defaults.get("agent_inbox" if external else "inbox")
    if target is None or target not in allowed:
        raise api.Forbidden("destination unavailable")
    return target


def for_submit(conn, proposals, explicit, *, bound=None, external, owner):
    if team.initialised(conn):
        return explicit if explicit is not None else bound
    creating = isinstance(proposals, list) and any(isinstance(p, dict) and p.get("record_id") is None
                                                    for p in proposals)
    if not creating:
        return explicit
    roles = ensure(conn, owner)
    active = {r[0] for r in conn.execute("SELECT id FROM crystal WHERE retired_at IS NULL")}
    granted = visibility.current()
    if granted is not None:
        active.intersection_update(granted)
    if explicit is not None:
        explicit = crystals.as_id(explicit)
        if granted is not None and explicit not in granted:
            raise api.Forbidden("destination unavailable")
        crystals.require_active(conn, explicit)
    target = destination(explicit, bound, external=external, defaults=roles, allowed=active)
    if conn.execute("SELECT 1 FROM catalyst_destination WHERE crystal=%s AND purpose='catalyst'", (target,)).fetchone():
        raise api.Forbidden("use the personal memory action")
    return target
