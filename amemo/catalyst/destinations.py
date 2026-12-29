"""Personal write destinations. Owner and operation origin come from the service session."""
from .. import api, crystals, ids, rights, team, visibility

NAMES = {p: crystals.DEFAULT_NAMES[p]["ru"] for p in ("inbox", "agent_inbox", "catalyst")}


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
    """Point the inbox or the agent inbox at another active crystal of this computer. A crystal serves one purpose;
    a connected cloud crystal is never a personal destination. Catalyst's memory stays in its own crystal: moving it
    would change what every earlier chat and unfinished job may read (deviation from plan 01, see the PR)."""
    if not isinstance(purpose, str) or purpose not in NAMES:
        raise api.BadRequest("purpose: inbox, agent_inbox or catalyst")
    if purpose == "catalyst":
        raise api.Conflict("catalyst memory fixed", code="catalyst_memory_fixed")
    if not owner or not owner.startswith("person:") or team.initialised(conn):
        raise api.Forbidden("personal destinations exist only on a local service")
    target = crystals.as_id(crystal)
    granted = visibility.current()
    if granted is not None and target not in granted:
        raise api.Forbidden("destination unavailable")
    ensure(conn, owner)
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (crystals.CRYSTALS_LOCK,))
        # the row lock waits for a merge of the target and for records being written into it
        crystals.require_active(conn, target, lock="FOR UPDATE")
        if conn.execute("SELECT to_regclass('remote') IS NOT NULL").fetchone()[0] and conn.execute(
                "SELECT 1 FROM remote WHERE crystal=%s", (target,)).fetchone():
            raise api.Forbidden("a cloud crystal cannot be a personal destination")
        if conn.execute("SELECT 1 FROM catalyst_destination WHERE crystal=%s AND NOT (owner=%s AND purpose=%s)",
                        (target, owner, purpose)).fetchone():
            raise api.Conflict("destination taken", code="destination_taken")
        conn.execute("UPDATE catalyst_destination SET crystal=%s WHERE owner=%s AND purpose=%s",
                     (target, owner, purpose))
    return listing(conn, owner)


def destination(explicit, bound, *, external, defaults, allowed):
    target = explicit if explicit is not None else bound
    if target is None:
        target = defaults.get("agent_inbox" if external else "inbox")
    if target is not None and target in allowed:
        return target
    if external and explicit is None and bound is None:
        raise api.Forbidden("the crystal for new records of agents is closed here: name another one in crystal, or "
                            "ask the person to open it in the amemo settings")
    raise api.Forbidden("destination unavailable")


def for_submit(conn, proposals, explicit, *, bound=None, external, owner):
    if team.initialised(conn):
        return explicit if explicit is not None else bound
    creating = isinstance(proposals, list) and any(isinstance(p, dict) and p.get("record_id") is None
                                                    for p in proposals)
    if not creating:
        return explicit
    roles = ensure(conn, owner)
    active = {r[0] for r in conn.execute("SELECT id FROM crystal WHERE retired_at IS NULL")}
    granted, writable = visibility.current(), rights.writable()
    if explicit is not None:
        explicit = crystals.as_id(explicit)
        if granted is not None and explicit not in granted:
            raise api.Missing("no such crystal")
        crystals.require_active(conn, explicit)
    named = explicit if explicit is not None else bound
    if named in active and (granted is None or named in granted):
        rights.require(conn, [named])                 # only read: said in words, not «destination unavailable»
    if granted is not None:
        active.intersection_update(granted)
    if writable is not None:
        active.intersection_update(writable)
    target = destination(explicit, bound, external=external, defaults=roles, allowed=active)
    if conn.execute("SELECT 1 FROM catalyst_destination WHERE crystal=%s AND purpose='catalyst'", (target,)).fetchone():
        raise api.Forbidden("use the personal memory action")
    return target
