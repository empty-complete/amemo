"""Owner and specialist partitions. Revision dependencies are recorded only by trusted service operations."""
from __future__ import annotations

import hashlib
import unicodedata

from .. import api, private, records, search, visibility

from . import scope as access

ACTIVE = ("draft", "needs_review", "auto_verified", "verified")
SHOWN = (*ACTIVE, "deprecated", "superseded", "rejected")          # what the person has read stays read
UNNAMED = "…"                                                      # a talk whose question is empty (chat.title_of)


def recallable(row, partition, visible, consent):
    return (row["partition"] == partition and not row.get("forgotten", False)
            and (row["purpose"] != "profile" or consent)
            and row["sources"] is not None and set(row["sources"]).issubset(visible))


def scope(owner):
    step = access.current_step()
    if step is None or step.owner != owner or visibility.current_atoms() is not None:
        return frozenset()
    return visibility.current() or frozenset()


def consent(conn, owner):
    row = conn.execute("SELECT profile, epoch FROM catalyst_consent WHERE owner=%s", (owner,)).fetchone()
    return {"profile": row[0], "epoch": row[1]} if row else {"profile": False, "epoch": 0}


def lock(conn, owner, *, invalidating=False):
    # All writers take the policy barrier before the memory lock, including run_operation's existing share lock.
    conn.execute("INSERT INTO catalyst_policy_epoch(owner) VALUES (%s) ON CONFLICT DO NOTHING", (owner,))
    mode = "UPDATE" if invalidating else "SHARE"
    conn.execute(f"SELECT epoch FROM catalyst_policy_epoch WHERE owner=%s FOR {mode}", (owner,))
    access.recheck(conn)
    conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,46))", (owner,))


def newest(conn, revisions):
    """{revision: the current one of its record}."""
    if not revisions:
        return {}
    return dict(conn.execute("SELECT r.id, (SELECT c.id FROM atom_current c WHERE c.atom_id=r.atom_id) "
                             "FROM atom_revision r WHERE r.id=ANY(%s::uuid[])", (list(revisions),)))


def eligible(conn, owner, partition, *, needed=(), management=False, shown=False):
    """Current eligible memory heads and readable ordinary source revisions. Cycles cannot prove their basis. What the
    person asked to remember (profile) stands on the newest text of its sources, a note of another purpose on the very
    text it was made from. shown — for the page, where the person has read it already: a record out of use counts too,
    and every note stands on the newest text."""
    crystals = scope(owner)
    if not crystals:
        return {}, set()
    statuses = list(SHOWN if shown else ACTIVE)
    on_record = "true" if shown else "i.purpose='profile'"
    source = (f"CASE WHEN {on_record} THEN (SELECT s.id FROM atom_current s WHERE s.atom_id=r.atom_id) "
              "ELSE r.id END")
    rows = conn.execute(
        "SELECT i.atom, c.id, i.purpose, i.known_basis, "
        f"ARRAY(SELECT {source} FROM catalyst_dependency d JOIN atom_revision r ON r.id=d.source_revision "
        "WHERE d.result_id=i.atom) "
        "FROM catalyst_memory_item i JOIN atom a ON a.id=i.atom JOIN atom_current c ON c.atom_id=i.atom "
        "JOIN catalyst_destination t ON t.owner=i.owner AND t.purpose='catalyst' AND t.crystal=a.crystal "
        "WHERE i.owner=%s AND i.partition=%s AND NOT i.forgotten AND a.status=ANY(%s) "
        "AND a.crystal=ANY(%s::uuid[]) AND c.payload #>> '{scope,visibility}' IS DISTINCT FROM 'private'",
        (owner, partition, statuses, list(crystals))).fetchall()
    pending = {head: (atom, {"partition": partition, "purpose": purpose, "sources": sources if known else None})
               for atom, head, purpose, known, sources in rows}
    candidates = set(needed)
    for _, row in pending.values():
        candidates.update(row["sources"] or ())
    visible = set()
    if candidates:
        # Keep() is an exception for restoring cloud edit links. A memory source never inherits that exception.
        with visibility.using(crystals):
            ordinary = conn.execute(
                "SELECT c.id,c.payload FROM atom_current c JOIN atom a ON a.id=c.atom_id "
                "WHERE c.id=ANY(%s::uuid[]) AND a.crystal=ANY(%s::uuid[]) AND a.status=ANY(%s) "
                "AND c.payload #>> '{scope,visibility}' IS DISTINCT FROM 'private' "
                "AND NOT EXISTS (SELECT FROM catalyst_memory_item i WHERE i.atom=a.id) "
                "AND NOT EXISTS (SELECT FROM catalyst_exclusion e WHERE e.owner=%s AND e.source_atom=a.id) "
                f"AND {visibility.sql('a')}", (list(candidates), list(crystals), statuses, owner))
            visible = {rev for rev, payload in ordinary if not private.marked_fields(payload)}
    # Only the owner settings routes may display a disabled profile for inspection or erasure.
    profile = management or consent(conn, owner)["profile"]
    result = {}
    while pending:
        ready = [head for head, (_, row) in pending.items() if recallable(row, partition, visible, profile)]
        if not ready:
            break
        clean = {head for head, payload in conn.execute(
            "SELECT id,payload FROM atom_current WHERE id=ANY(%s::uuid[])", (ready,))
                 if not private.marked_fields(payload)}
        for head in ready:
            atom, _ = pending.pop(head)
            if head in clean:
                result[atom] = head
        visible.update(clean)
    return result, visible


def fingerprint(text):
    normalized = " ".join(unicodedata.normalize("NFC", text).casefold().split())
    return hashlib.sha256(normalized.encode()).hexdigest()


def register(conn, atom, *, owner, partition, purpose, sources, beside=False):
    """beside — the note was not drawn from these sources, they only stood by when it was told: a closed one hides it
    too, but forgetting (invalidate, http_catalyst_memory) does not go from one to the other."""
    conn.execute("INSERT INTO catalyst_memory_item(atom,owner,partition,purpose,known_basis) VALUES (%s,%s,%s,%s,%s)",
                 (atom, owner, partition, purpose, sources is not None))
    search.refresh_record(conn, "atom", atom)
    for revision in set(sources or ()):
        conn.execute("INSERT INTO catalyst_dependency(result_id,source_revision,beside) VALUES (%s,%s,%s)",
                     (atom, revision, beside))


def impacted(conn, owner, seeds):
    """The notes among these records and all that was drawn from them, whichever text of theirs it was."""
    return [r[0] for r in conn.execute(
        "WITH RECURSIVE affected(atom) AS (SELECT unnest(%s::uuid[]) UNION "
        "SELECT d.result_id FROM affected z JOIN atom_revision r ON r.atom_id=z.atom "
        "JOIN catalyst_dependency d ON d.source_revision=r.id JOIN catalyst_memory_item i ON i.atom=d.result_id "
        "WHERE i.owner=%s AND NOT d.beside) SELECT z.atom FROM affected z JOIN catalyst_memory_item i ON i.atom=z.atom "
        "WHERE i.owner=%s", (list(seeds), owner, owner))]


def invalidate(conn, owner, seeds, *, forget=False):
    atoms = impacted(conn, owner, seeds)
    # Advance the durable delegation barrier even when there are no active credentials: replaying an old
    # run binding after the owner re-enables profiling must still fail.
    access.revoke(conn, owner)
    if not atoms:
        return
    # a talk called by the theme of such an exchange loses the name with it; the first one of the theme gave it
    conn.execute("UPDATE agent_chat_thread h SET title=%s FROM agent_chat_turn t WHERE t.thread=h.id "
                 "AND t.memory_context && ARRAY(SELECT id FROM atom_revision WHERE atom_id=ANY(%s::uuid[])) "
                 "AND t.id=(SELECT min(n.id) FROM agent_chat_turn n WHERE n.thread=h.id AND n.theme=h.title)",
                 (UNNAMED, atoms))
    # Retain the idempotency key so a retry cannot re-execute a revoked request.
    conn.execute("UPDATE agent_chat_turn SET memory_context=NULL,question='',answer='',sources='[]',"
                 "statistics=NULL,grouping=NULL,applied_molecule=NULL,followups='[]',duplicates=NULL,"
                 "theme=NULL,files=NULL,offer=NULL,offer_record=NULL "
                 "WHERE memory_context && ARRAY(SELECT id FROM atom_revision WHERE atom_id=ANY(%s::uuid[]))", (atoms,))
    if forget:
        conn.execute("UPDATE catalyst_memory_item SET forgotten=true WHERE owner=%s AND atom=ANY(%s::uuid[])",
                     (owner, atoms))
        for atom in atoms:
            records.set_status(conn, "atom", atom, "deprecated", agent=owner, reason="Forgotten memory")
        # a note told beside a forgotten one stays, and stands on it no longer
        conn.execute("DELETE FROM catalyst_dependency d USING atom_revision r WHERE r.id=d.source_revision "
                     "AND d.beside AND r.atom_id=ANY(%s::uuid[])", (atoms,))
    conn.execute("DELETE FROM search_document WHERE record_id=ANY(%s::uuid[])", (atoms,))
    conn.execute("DELETE FROM search_code WHERE record_id=ANY(%s::uuid[])", (atoms,))
    conn.execute("DELETE FROM record_name WHERE record_id=ANY(%s::uuid[])", (atoms,))
    conn.execute("DELETE FROM embedding WHERE revision_id IN (SELECT id FROM atom_revision WHERE atom_id=ANY(%s::uuid[]))",
                 (atoms,))


def set_consent(conn, owner, profile, epoch):
    if type(profile) is not bool or type(epoch) is not int:
        raise api.BadRequest("profile and its current epoch are required")
    with conn.transaction():
        lock(conn, owner, invalidating=True)
        state = consent(conn, owner)
        if state["epoch"] != epoch:
            raise api.Conflict("refresh memory settings", code="stale_consent")
        if state["profile"] != profile or state["epoch"] == 0:
            conn.execute("INSERT INTO catalyst_consent(owner,profile,epoch) VALUES (%s,%s,1) "
                         "ON CONFLICT(owner) DO UPDATE SET profile=EXCLUDED.profile, epoch=catalyst_consent.epoch+1",
                         (owner, profile))
            if state["profile"] and not profile:
                seeds = [r[0] for r in conn.execute("SELECT atom FROM catalyst_memory_item WHERE owner=%s "
                                                    "AND purpose='profile'", (owner,))]
                invalidate(conn, owner, seeds)
        return consent(conn, owner)
