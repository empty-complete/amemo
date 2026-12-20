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
