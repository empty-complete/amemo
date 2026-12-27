"""The joined view of a record and its versions (plan part 3, (d); the check, rights: «Messages about 'another
version' can leak a crystal»).

This is the only place that reads an own record and its version in a cloud crystal together. Both rows go through
the visibility rules of the call (visibility.record_sql and revision_sql): when the other row is hidden, the answer
is exactly the answer for a record without versions — no strip, no mark, no count, no crystal name. Search, lists,
the map, similar records, the duplicate check of level 4, link proposals, amemo_search and amemo_get use it.
"""
from __future__ import annotations

import json
import re
import uuid
from collections.abc import Iterable, Mapping, Sequence
from typing import Any

import psycopg

from .. import lang as lang_
from .. import legacy_entities, search, visibility
from . import content, store
from . import family as fam
from .state import Kind
from .store import PairFacts

# what the strip shows first when a record has several versions
IMPORTANCE = ("suggested_other", "suggested_mine", "apart_same", "apart_clean", "newer", "retired", "mine_newer",
              "unknown", "gone", "own_retired", "same")
MARKED = {"newer": "newer", "mine_newer": "mine_newer", "apart_clean": "apart", "apart_same": "apart",
          "retired": "retired"}
TEXT_FIELDS = ("label", "summary_plain", "body", "description", "retrieval_context")
REF_SETS = ("about", "derived_from")
SOURCE_SETS = ("sources", "attachments")
STRING_SETS = ("tags", "aliases", "codes")


# the statuses that take a record out of use (state.RETIRED), as an SQL array literal
_RETIRED = "ARRAY[" + ", ".join(f"'{s}'" for s in store.RETIRED) + "]::text[]"


def _home(alias: str) -> str:
    """SQL: the own row alias lies at home, in a personal crystal. A pair whose own record was published to another
    cloud crystal sleeps: no screen reads it (its answers stay and act again when the record comes home); the two
    cloud rows are one record through their family instead (atom_family, net-2)."""
    return f"EXISTS (SELECT 1 FROM crystal cr WHERE cr.id = {alias}.crystal AND {store.PERSONAL_CRYSTAL})"


def _family_sql(alias: str, passes: str) -> str:
    """SQL: the cloud row alias stands under the row of another crystal (atom_family folded, not «Разные записи»)
    and that row is visible to the call, passes the same filters (passes, written on vpo, read on afh) and is in
    use unless alias itself is retired: a live row never hides under a retired one. Only the id of alias is asked:
    the map (recipes.overview) folds rows that carry no status."""
    head = re.sub(r"\bvpo\b", "afh", passes)
    return (f"EXISTS (SELECT 1 FROM atom_family aff JOIN atom afh ON afh.id = aff.head JOIN atom afr ON afr.id = aff.atom "
            f"WHERE aff.atom = {alias}.id AND aff.folded_at IS NOT NULL AND aff.apart IS NULL "
            f"AND {visibility.sql('afh')} "
            f"AND (afh.status <> ALL({_RETIRED}) OR afr.status = ANY({_RETIRED})) AND ({head}) "
            # two versions of one own record the call may read: the sibling rule alone decides between them
            f"AND NOT EXISTS (SELECT 1 FROM version_pair afp JOIN version_pair afq ON afq.mine = afp.mine "
            f"AND afq.different IS NULL JOIN atom afm ON afm.id = afp.mine WHERE afp.cloud = aff.atom "
            f"AND afq.cloud = aff.head AND afp.different IS NULL AND {visibility.sql('afm')} AND {_home('afm')}))")


def _steps_back_from(cloud: str) -> str:
    """FROM … WHERE of the one rule «this cloud row steps back for its own version»: a pair of the cloud row (an
    SQL expression naming an atom id) not marked different, whose own row vpo this call may read and is in use.
    Every screen asks it here (lists, totals, folder and tag counts, search, similar, the map, pick): one rule, not
    one per screen."""
    return (f"FROM version_pair vpf JOIN atom vpo ON vpo.id = vpf.mine WHERE vpf.cloud = {cloud} "
            f"AND vpf.different IS NULL AND vpo.status <> ALL({_RETIRED}) AND {visibility.sql('vpo')} "
            f"AND {_home('vpo')}")


def steps_back_sql(cloud: str, passes: str = "TRUE") -> str:
    """SQL: the cloud row steps back — its own version is visible, in use, and passes the same filters (passes:
    conditions on the own row vpo, as the screen applies them to the cloud row). A cloud row whose own version is
    retired, hidden, or left out by a filter stays: then it is the only row of the record on the screen."""
    return f"EXISTS (SELECT 1 {_steps_back_from(cloud)} AND ({passes}))"


# the order of the cloud versions of one own record when the own one does not stand for them: in use first, then
# the smaller id (Python compares uuid.UUID as PostgreSQL compares uuid)
def _sibling_key(live: bool, atom: uuid.UUID) -> tuple:
    return (not live, atom)


def _sibling_first_sql(alias: str, passes: str) -> str:
    """SQL: another cloud version vps of the same own record comes first (_sibling_key), is visible and passes the
    same filters (passes, written on vpo, read on vps): one own record may have a version in each of several cloud
    crystals, and when its own row does not stand for them only the first of them is shown. Two cloud rows are one
    record only through an own row this call may read (exposure-r4-4): through a hidden one they stay two, as for a
    caller that never heard of it."""
    sibling = re.sub(r"\bvpo\b", "vps", passes)
    return (f"EXISTS (SELECT 1 FROM version_pair vpf JOIN version_pair vpg ON vpg.mine = vpf.mine "
            f"AND vpg.cloud <> vpf.cloud AND vpg.different IS NULL JOIN atom vps ON vps.id = vpg.cloud "
            f"JOIN atom vpx ON vpx.id = vpf.cloud JOIN atom vpm ON vpm.id = vpf.mine "
            f"WHERE vpf.cloud = {alias}.id AND vpf.different IS NULL AND {_home('vpm')} "
            f"AND {visibility.sql('vps')} AND {visibility.sql('vpm')} AND (vps.status <> ALL({_RETIRED}), vpx.id) > "
            f"(vpx.status <> ALL({_RETIRED}), vps.id) AND ({sibling}))")


def folded_sql(alias: str, passes: str = "TRUE") -> str:
    """SQL: the row alias is shown in «Все кристаллы» — it is not a cloud row that steps back (steps_back_sql), nor
    a second cloud version of a record whose first one is shown (_sibling_first_sql). Lists, their totals and the
    folder counters show and count the record once."""
    return (f"NOT {steps_back_sql(f'{alias}.id', passes)} AND NOT {_sibling_first_sql(alias, passes)} "
            f"AND NOT {_family_sql(alias, passes)}")


def shown_as_sql(alias: str) -> str:
    """SQL: the id the row alias counts as in «Все кристаллы»: its own version when it steps back, else the first of
    the cloud versions of the same own record that this call may read (_sibling_key) — only through an own row it
    may read (exposure-r4-4) —, else itself. Tag counts count distinct such ids, so a tag on both versions, or only
    on one, counts the record once."""
    return (f"coalesce((SELECT vpf.mine {_steps_back_from(f'{alias}.id')} LIMIT 1), "
            f"(SELECT vps.id FROM version_pair vpf JOIN version_pair vpg ON vpg.mine = vpf.mine "
            f"AND vpg.different IS NULL JOIN atom vps ON vps.id = vpg.cloud JOIN atom vpm ON vpm.id = vpf.mine "
            f"WHERE vpf.cloud = {alias}.id AND vpf.different IS NULL AND {visibility.sql('vps')} "
            f"AND {visibility.sql('vpm')} AND {_home('vpm')} ORDER BY vps.status <> ALL({_RETIRED}) DESC, vps.id "
            f"LIMIT 1), (SELECT aff.head FROM atom_family aff JOIN atom afh ON afh.id = aff.head "
            f"WHERE aff.atom = {alias}.id AND aff.folded_at IS NOT NULL AND aff.apart IS NULL "
            f"AND {visibility.sql('afh')} LIMIT 1), {alias}.id)")


def paired_sql(a: str, b: str) -> str:
    """SQL: the records a and b (expressions naming atom ids) are two versions of one record: an own row and its
    cloud version, or two cloud versions of one own record this call may read (view-r4-second-cloud-version).
    Level 4, similar records and link proposals leave such pairs out: a version is never a duplicate of, or linked
    to, itself."""
    return (f"(EXISTS (SELECT 1 FROM version_pair vpv WHERE vpv.different IS NULL AND ((vpv.mine = {a} AND "
            f"vpv.cloud = {b}) OR (vpv.mine = {b} AND vpv.cloud = {a}))) OR EXISTS (SELECT 1 FROM version_pair vpv "
            f"JOIN version_pair vpw ON vpw.mine = vpv.mine AND vpw.different IS NULL JOIN atom vpm ON vpm.id = vpv.mine "
            f"WHERE vpv.cloud = {a} AND vpw.cloud = {b} AND vpv.different IS NULL AND {visibility.sql('vpm')} "
            f"AND {_home('vpm')}) OR EXISTS (SELECT 1 FROM atom_family vpq WHERE vpq.apart IS NULL "
            f"AND ((vpq.atom = {a} AND vpq.head = {b}) OR (vpq.atom = {b} AND vpq.head = {a}))))")


def _same_record_select(record: str) -> str:
    """SELECT of one column: the other versions of the record (an SQL expression naming an atom id) that this call
    may read. From an own row: its cloud versions; from a cloud row: its own row and, through the own row when the
    call may read it, the versions of the same record in other cloud crystals (view-r4-second-cloud-version)."""
    return (f"SELECT vpx.id FROM (SELECT vps.cloud AS id FROM version_pair vps WHERE vps.mine = {record} "
            f"AND vps.cloud IS NOT NULL AND vps.different IS NULL "
            f"UNION SELECT vps.mine FROM version_pair vps WHERE vps.cloud = {record} AND vps.different IS NULL "
            f"UNION SELECT vpt.cloud FROM version_pair vps JOIN version_pair vpt ON vpt.mine = vps.mine "
            f"AND vpt.cloud <> vps.cloud AND vpt.different IS NULL JOIN atom vpm ON vpm.id = vps.mine "
            f"WHERE vps.cloud = {record} AND vps.different IS NULL AND {visibility.sql('vpm')} AND {_home('vpm')} "
            f"UNION SELECT aff.head FROM atom_family aff WHERE aff.atom = {record} AND aff.head IS NOT NULL "
            f"AND aff.apart IS NULL AND aff.folded_at IS NOT NULL UNION SELECT aff.atom FROM atom_family aff "
            f"WHERE aff.head = {record} AND aff.atom IS NOT NULL AND aff.apart IS NULL AND aff.folded_at IS NOT NULL"
            f") vpx "
            f"JOIN atom vpa ON vpa.id = vpx.id WHERE vpx.id <> {record} AND {visibility.sql('vpa')}")


def versions_of(conn, ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, uuid.UUID]:
    """The other versions of the given records that this call may read (_same_record_select), each → the given
    record it belongs to; versions that are themselves among the given records are left out (they stand for
    themselves). The map, the neighbourhood and the links of a record read the links of these versions too and draw
    them from the given record (view-r4-map-loses-cloud-links, view-r4-around-misses-cloud-links)."""
    ids = list(dict.fromkeys(i for i in ids if i is not None))
    if not ids:
        return {}
    out: dict[uuid.UUID, uuid.UUID] = {}
    given = set(ids)
    for node, other in conn.execute(
            "WITH ids AS (SELECT DISTINCT unnest(%(ids)s::uuid[]) AS id), x AS ("
            "SELECT p.mine AS node, p.cloud AS other FROM version_pair p JOIN ids ON ids.id = p.mine "
            "WHERE p.different IS NULL AND p.cloud IS NOT NULL "
            "UNION SELECT p.cloud, p.mine FROM version_pair p JOIN ids ON ids.id = p.cloud WHERE p.different IS NULL "
            "UNION SELECT p.cloud, q.cloud FROM version_pair p JOIN ids ON ids.id = p.cloud JOIN version_pair q "
            "ON q.mine = p.mine AND q.cloud <> p.cloud AND q.different IS NULL JOIN atom vpm ON vpm.id = p.mine "
            f"WHERE p.different IS NULL AND {visibility.sql('vpm')} AND {_home('vpm')} "
            "UNION SELECT f.atom, f.head FROM atom_family f JOIN ids ON ids.id = f.atom WHERE f.head IS NOT NULL "
            "AND f.apart IS NULL AND f.folded_at IS NOT NULL UNION SELECT f.head, f.atom FROM atom_family f "
            "JOIN ids ON ids.id = f.head WHERE f.atom IS NOT NULL AND f.apart IS NULL AND f.folded_at IS NOT NULL) "
            f"SELECT x.node, x.other FROM x JOIN atom vpa ON vpa.id = x.other WHERE {visibility.sql('vpa')} "
            "ORDER BY x.node, x.other", {"ids": ids}):
        if other not in given:
            out.setdefault(other, node)
    return out


def shown_as(conn, ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, uuid.UUID]:
    """shown_as_sql of the given records: id → the version it is shown as in «Все кристаллы», only for those shown
    as another one. The far end of a link of a record goes through it, so a link that both versions have is one
    link (view-r4-links-twice)."""
    ids = list(dict.fromkeys(i for i in ids if i is not None))
    if not ids:
        return {}
    return {a: b for a, b in conn.execute(
        f"SELECT a.id, {shown_as_sql('a')} FROM atom a WHERE a.id = ANY(%s::uuid[])", (ids,)) if a != b}


def _visible(conn, ids: Iterable[uuid.UUID]) -> set[uuid.UUID]:
    """Which of the records this call may read (visibility of the call; locally every record)."""
    ids = [i for i in ids if i is not None]
    if not ids:
        return set()
    if visibility.current() is None:
        return set(ids)
    return {r[0] for r in conn.execute(
        f"SELECT a.id FROM atom a WHERE a.id = ANY(%s::uuid[]) AND {visibility.sql('a')}", (ids,))}


def state_name(f: PairFacts) -> str | None:
    """The contract's VersionState of a pair as the strip labels it (None: marked different, nothing shown): while a
    proposal waits on the server, suggested_mine or suggested_other. Rights, marks and agents go by real_name."""
    s = f.state
    if s is None or s.kind == Kind.DIFFERENT:
        return None
    if f.proposal is not None and s.kind != Kind.SAME:
        return "suggested_mine" if f.proposal.get("mine") else "suggested_other"
    return real_name(f)


def real_name(f: PairFacts) -> str | None:
    """The state of the pair itself, whether or not a proposal waits (a waiting proposal changes neither text)."""
    s = f.state
    if s is None or s.kind == Kind.DIFFERENT:
        return None
    return {Kind.OWN_RETIRED: "own_retired", Kind.OWN_ALONE: "gone", Kind.SAME: "same",
            Kind.CLOUD_RETIRED: "retired", Kind.UNKNOWN: "unknown", Kind.OWN_GOES_ON: "mine_newer",
            Kind.CLOUD_NEWER: "newer"}.get(s.kind) or ("apart_clean" if s.places == 0 else "apart_same")


def _remote(conn, crystal: uuid.UUID) -> dict:
    row = conn.execute("SELECT role, sync_state, synced_at, sync, token_id, member FROM remote WHERE crystal = %s",
                       (crystal,)).fetchone()
    if row is None:
        return {"role": None, "connection": "disconnected", "synced_at": None, "member": None, "device": None}
    role, sync_state, synced_at, sync, token, member = row
    # sync off (sync.disable keeps the remote row with sync_state NULL) or detached: no longer connected
    connection = "disconnected" if not sync or sync_state == "detached" else \
        "online" if sync_state in (None, "in_sync", "partial") else \
        "offline" if sync_state == "offline" else "stopped"
    return {"role": role, "connection": connection, "synced_at": synced_at.isoformat() if synced_at else None,
            "member": str(member) if member else None, "device": str(token) if token else None}


def server_ok(conn, crystal: uuid.UUID) -> bool | None:
    """The server of the crystal takes proposals: the features of its GET /sync/state, as the last preview or
    sending saw them (meta versions_features:<crystal>). None — not asked yet: the preview asks."""
    row = conn.execute("SELECT value FROM meta WHERE key = %s", (f"versions_features:{crystal}",)).fetchone()
    if row is None:
        return None
    return isinstance(row[0], list) and "propose" in row[0]


def _who(conn, agent: str | None, person=None, credit: Mapping | None = None) -> dict:
    """VersionPerson: the name of a person this base knows (the agent, when it is a person, or the person the
    changeset was written for); agent — the model that wrote it for that person, with observed_model and effort
    from the revision's credit (RevisionCredit). The exchange brings the changeset and the credit, so a copy
    answers as the server does. A model with no known person: name null, agent set; nothing known: «другие». A
    call limited to some crystals (a cloud chat) gets no model name. A service revision (authorship.service_sql) is
    of the one who wrote its text, or of nobody known: the program that changed its form is not an author."""
    from .. import authorship, identity
    credit = credit or {}
    writer = credit.get("writer")
    if agent == authorship.MIGRATION_AGENT:
        agent, person = writer, (credit.get("person") or {}).get("uid")
    elif isinstance(writer, str) and writer.startswith("model:"):
        agent = writer
    name, uid = None, None
    if person is not None:
        row = conn.execute("SELECT name FROM person WHERE uid = %s", (person,)).fetchone()
        name, uid = (row[0], str(person)) if row else (None, None)
    if name is None and agent and agent.startswith("person:"):
        found = identity.find(conn, agent) or {}
        name, uid = found.get("name"), found.get("uid") and str(found["uid"])
    shown = agent is not None and not agent.startswith("person:") and visibility.current() is None
    model = agent if shown else None
    return {"name": name, "uid": uid if name else None, "others": name is None and model is None, "agent": model,
            "observed_model": credit.get("observed_model") if shown else None,
            "effort": credit.get("effort") if shown else None}


def _sign(conn, revision, recorded_at) -> dict:
    """net-11: {"sign": {state, date}} точки «Версий» — «без подписи», «подписано 3 марта» или причина пометки
    у имени; ничего, когда сказать нечего (верная подпись ничего не показывает)."""
    from .. import text_signatures
    got = text_signatures.sign_line(conn, revision, recorded_at)
    return {"sign": got} if got is not None else {}


def _credits(conn, revisions) -> dict[str, dict]:
    from ..catalyst import credits
    wanted = [r for r in revisions if r is not None]
    return credits.revisions(conn, wanted) if wanted else {}


# the changeset of the one who wrote revision r: a proposal that waits again is written anew by the person who took the
# decision back, and its question keeps the changeset of its author (review.reopen)
_WRITTEN_IN = ("JOIN changeset cs ON cs.id = coalesce((SELECT ri.changeset_id FROM review_item ri "
               "WHERE ri.record_id = r.atom_id AND ri.atom_revision_id = r.id AND ri.reason = 'divergence' "
               "AND ri.details->>'reopened_from' IS NOT NULL ORDER BY ri.created_at, ri.id LIMIT 1), r.changeset_id)")


def _author(conn, revision) -> tuple[str | None, Any, dict | None]:
    """(changeset agent, changeset person, credit) of a revision (local id)."""
    row = conn.execute(f"SELECT cs.agent, cs.person FROM atom_revision r {_WRITTEN_IN} WHERE r.id = %s",
                       (revision,)).fetchone() if revision is not None else None
    if row is None:
        return None, None, None
    return row[0], row[1], _credits(conn, [revision]).get(str(revision))


def _crystal(conn, crystal_id: uuid.UUID) -> dict:
    row = conn.execute("SELECT name FROM crystal WHERE id = %s", (crystal_id,)).fetchone()
    return {"id": str(crystal_id), "name": row[0] if row else ""}


def exposure(conn, own_crystal: uuid.UUID, cloud_crystal: uuid.UUID, *, agent: str | None = None) -> dict:
    """Readers of my crystal that cannot read the cloud one: taking cloud text into my record lets them read it.
    The confirmation names them (the check, rights: «Copied cloud text becomes visible …»)."""
    chats = [{"id": str(i), "name": n} for i, n in conn.execute(
        "SELECT id, client_name FROM oauth_grant WHERE revoked_at IS NULL AND %s = ANY(crystals) "
        "AND NOT %s = ANY(crystals) ORDER BY client_name, id", (own_crystal, cloud_crystal))]
    catalyst = False
    try:
        from ..catalyst import scope
        policy, _ = scope.policy_for(conn, agent or "")
        catalyst = policy.get(own_crystal, "service") != "deny" and policy.get(cloud_crystal, "service") == "deny"
    except Exception:                         # noqa: BLE001 — without a policy the Catalyst reads by default
        catalyst = False
    return {"chats": chats, "catalyst": catalyst}


# --- RecordView.versions ---

def _crystal_seen(crystal: uuid.UUID) -> bool:
    """The call may read the crystal (a pair whose cloud copy is gone has no row to check)."""
    allowed = visibility.current()
    return allowed is None or crystal in allowed


def _shown_pair(f: PairFacts, seen: set[uuid.UUID]) -> bool:
    """A pair this call may know of: both rows readable, or, when the cloud copy is gone, the own row and the
    crystal — else the answer is the one of a record without versions."""
    if state_name(f) is None or f.own.atom not in seen:
        return False
    return f.cloud.atom in seen if f.cloud is not None else _crystal_seen(f.pair.crystal)


def _merged(conn, record_id: uuid.UUID) -> list[uuid.UUID]:
    """Records merged into this one (merged_into, amemo/merges.py): their versions are a line of this record."""
    return [r[0] for r in conn.execute("SELECT src_atom FROM link WHERE rel = 'merged_into' AND dst_atom = %s "
                                       "AND retired_at IS NULL ORDER BY src_atom", (record_id,))]


def _with_merged(conn, merged_ids: Sequence[uuid.UUID], items: list[PairFacts],
                 seen: set[uuid.UUID]) -> tuple[list[PairFacts], set[uuid.UUID]]:
    """items and seen of a record together with the own pairs of the records merged into it (merged_ids): a
    duplicate merged away keeps its cloud version, whose later edits are shown in «Версии» of the record that
    stays."""
    items, seen = list(items), set(seen)
    for merged in merged_ids:
        more, more_seen = _pairs(conn, merged)
        items += [f for f in more if f.own.atom == merged]
        seen |= more_seen
    return items, seen


def _pairs(conn, record_id: uuid.UUID) -> tuple[list[PairFacts], set[uuid.UUID]]:
    # reading only (decision 3, view-2): a READ ONLY route (GET /review/items/{id}) calls it too; the moved base and
    # an accepted proposal of mine are computed in memory, and store.settle writes them in an action or exchange
    items = store.record_facts(conn, record_id)
    seen = _visible(conn, [record_id] + [f.own.atom for f in items] + [f.cloud.atom for f in items if f.cloud])
    return items, seen


def record_versions(conn: psycopg.Connection, record_id: uuid.UUID, *, agent: str | None = None,
                    pairs=None) -> dict | None:
    """RecordView.versions for this call, or None when the record has no version the call may read. held — the cloud
    crystals that already hold a version of it (net-2): «Опубликовать» offers only the others. pairs — _pairs of the
    record, when the caller has read them."""
    out = _record_versions(conn, record_id, agent=agent, pairs=pairs)
    if out is not None:
        out["held"] = [str(c) for c in fam.holding(conn, record_id)]
    return out


def _record_versions(conn: psycopg.Connection, record_id: uuid.UUID, *, agent: str | None = None,
                     pairs=None) -> dict | None:
    items, seen = pairs or _pairs(conn, record_id)
    row = conn.execute(f"SELECT a.crystal, a.status, {store.CLOUD_CRYSTAL} FROM atom a JOIN crystal cr "
                       "ON cr.id = a.crystal WHERE a.id = %s", (record_id,)).fetchone()
    if row is None:
        return None
    crystal_id, status, cloud_row = row
    merged = [] if cloud_row else _merged(conn, record_id)
    items, seen = _with_merged(conn, merged, items, seen)
    family = {record_id, *merged}
    shown = [f for f in items if _shown_pair(f, seen)]
    if cloud_row:
        # a pair whose own record was published into another cloud crystal sleeps (_home): not the own version here
        # (read-8 import-second-7); that row is shown through the family, and «Вести свою версию» is offered again
        mine = [f for f in shown if f.cloud is not None and f.cloud.atom == record_id
                and not store.is_cloud(conn, f.own.crystal)]
        # the rows of other cloud crystals that are this record (atom_family): «Такой же текст», «Другой текст»,
        # «Одна запись», «Разные записи»; only rows the call may read
        kin = fam.members(conn, record_id)
        readable = _visible(conn, [uuid.UUID(k["record"][4:]) for k in kin])
        kin = [k for k in kin if uuid.UUID(k["record"][4:]) in readable]
        kin_dot = any(k["folded"] and not k["same"] for k in kin)
        if not mine:
            if kin and not str(agent or "").startswith("person:"):
                return {"total": 1 + len(kin), "other": None, "dot": kin_dot, "family": kin,
                        "can": {"update": False, "merge": False, "keep": False, "send": False, "own": False,
                                "compare": True}, "send_off": None}
            if not str(agent or "").startswith("person:"):
                return None
            # «Вести свою версию» writes the cloud text into the main personal crystal: who would read it there is
            # asked before, in the record menu as on the versions screen (svc2-1)
            from .. import crystals
            main = crystals.main_id(conn)
            return {"total": 1 + len(kin), "other": None, "dot": kin_dot, "family": kin,
                    "exposes": exposure(conn, main, crystal_id, agent=agent) if main is not None
                    else {"chats": [], "catalyst": False},
                    "can": {"update": False, "merge": False, "keep": False, "send": False,
                            "own": status in store.LIVE, "compare": False}, "send_off": None}
        f = mine[0]
        return {"total": 1 + len(mine) + len(kin), "other": _other(conn, f, mine_side=True), "dot": kin_dot,
                "family": kin, "can": {"update": False, "merge": False, "keep": False, "send": False, "own": False,
                        "compare": True}, "send_off": None}
    shown = [f for f in shown if f.own.atom in family and (f.cloud is not None or f.pair.cloud is None)]
    if not shown:
        return None
    # the record's own pairs first, then those of the records merged into it; within each, the most important
    shown.sort(key=lambda f: (f.own.atom != record_id, IMPORTANCE.index(state_name(f) or "same")))
    f = shown[0]
    real = real_name(f)
    remote = _remote(conn, f.pair.crystal)
    quiet = bool(f.state and f.state.quiet)
    # rights follow the real state; a proposal waiting on the server changes neither text (suggested_* is a label)
    live = f.cloud is not None and f.own.atom == record_id and real not in ("gone", "own_retired", "unknown", "same")
    send_off = _send_off(conn, f, remote)
    return {
        "total": 1 + len(shown), "other": _other(conn, f, mine_side=False, remote=remote), "dot": quiet,
        "exposes": exposure(conn, crystal_id, f.pair.crystal, agent=agent),
        "can": {"update": live and real in ("newer", "apart_clean", "apart_same") and not quiet,
                "merge": live and real in ("apart_clean", "apart_same", "newer") and not quiet,
                "keep": live and real in ("newer", "apart_clean", "apart_same", "retired") and not quiet,
                "send": live and send_off is None and real in ("mine_newer", "apart_clean", "apart_same")
                and not _sent_already(f),
                "own": False, "compare": f.cloud is not None},
        "send_off": send_off}


def _sent_already(f: PairFacts) -> bool:
    """My current text is the one I last sent and it still waits: sending it again would change nothing. After a
    new edit a new proposal replaces the waiting one."""
    last = f.last
    return bool(last is not None and last.answer == "send" and last.mine_after == f.own.revision
                and f.proposal is not None and f.proposal.get("mine"))


def _send_off(conn, f: PairFacts, remote: Mapping) -> str | None:
    if remote["role"] == "reader":
        return "reader"
    if remote["connection"] != "online":
        return "offline"
    payload = f.own.payload or {}
    if (payload.get("scope") or {}).get("visibility") == "private" or "<private>" in json.dumps(payload):
        return "private"
    if payload.get("kind") == "person":
        return "person"
    if server_ok(conn, f.pair.crystal) is False:
        return "old_server"
    return None


def _other(conn, f: PairFacts, *, mine_side: bool, remote: Mapping | None = None) -> dict:
    remote = remote or _remote(conn, f.pair.crystal)
    side = f.own if mine_side else f.cloud
    crystal = _crystal(conn, f.own.crystal if mine_side else f.pair.crystal)
    name = state_name(f) or "same"
    places = f.state.places if f.state and f.state.places else 0
    split = conn.execute("SELECT count(*) FROM derived_part p JOIN derived_op o ON o.id = p.op_id "
                         "WHERE o.state = 'applied' AND o.parent_atom = %s", (f.own.atom,)).fetchone()[0] \
        if not mine_side else 0
    # the cloud copy is gone (disconnected): no reference to a row that is not here — the own record stands for it
    out = {"ref": f"atm:{side.atom}" if side else f"atm:{f.own.atom}", "crystal": crystal,
           "state": name, "who": _who(conn, *(_author(conn, side.revision) if side else (None, None, None))),
           "at": side.recorded_at.isoformat() if side and side.recorded_at else None,
           "places": places if name == "apart_same" else 0, "kept": bool(f.last and f.last.answer == "keep"),
           "synced_at": remote["synced_at"], "connection": remote["connection"],
           "head": str(side.revision) if side and side.revision else
           str((f.last.seen_revision if f.last else None) or f.base_revision or f.pair.wire), "mine": mine_side,
           "proposal": str(f.proposal["item"]) if f.proposal else None}
    if name in ("suggested_mine", "suggested_other") and f.proposal and f.proposal.get("local"):
        # the suggestion's author and time, and its LOCAL dot for «Сравнить»; head stays the main cloud text, which
        # take, keep and merge carry (decision 7 of the review of PR 259)
        local = f.proposal["local"]
        out["who"] = _who(conn, *_author(conn, local))
        at = f.proposal.get("at")
        out["at"] = at.isoformat() if hasattr(at, "isoformat") else at
        out["suggested"] = str(local)
    else:
        out["suggested"] = None
    if split:
        out["parts"] = split
    if not mine_side and side is not None and side.status in store.RETIRED:
        out["status"] = side.status
        into = _in_its_place(conn, side.atom) if side.status == "superseded" else None
        if into is not None:
            out["into"] = into
    return out


def _in_its_place(conn, atom: uuid.UUID) -> dict | None:
    """The record that took the place of a replaced one ({ref, label}): where its merge leads (merged_into), else the
    one that supersedes it; None — not known, or a record this call may not read."""
    from .. import lang, lookup
    row = conn.execute(
        "SELECT CASE WHEN rel = 'merged_into' THEN dst_atom ELSE src_atom END FROM link WHERE retired_at IS NULL "
        f"AND {visibility.edge_sql('link.src_atom', 'link.dst_atom')} AND ((rel = 'merged_into' AND src_atom = %(a)s) "
        "OR (rel = 'supersedes' AND dst_atom = %(a)s)) ORDER BY rel = 'merged_into' DESC, created_at DESC, id LIMIT 1",
        {"a": atom}).fetchone()
    if row is None:
        return None
    ref = f"atm:{row[0]}"
    return {"ref": ref, "label": (lookup.labels(conn, [ref], lang=lang.current()).get(ref) or {}).get("label") or ref}


# --- marks in search and lists ---

def other_versions(conn: psycopg.Connection, refs: Sequence[str]) -> dict[str, dict]:
    """OtherVersion of each ref that has a version this call may read in state newer, mine_newer, apart or retired
    (not after «Оставить мою»), else of each cloud row that stands in another cloud crystal with another text (also,
    other_text: _other_rows): ref → {ref, crystal, state}."""
    ids = {}
    for ref in refs:
        if isinstance(ref, str) and ref.startswith(("atm:", "ent:")):
            try:
                ids[uuid.UUID(ref.split(":", 1)[1])] = ref
            except ValueError:
                pass
    if not ids:
        return {}
    pairs = [store._pair(r) for r in conn.execute(
        f"SELECT {store.PAIR_COLUMNS} FROM version_pair WHERE different IS NULL AND (mine = ANY(%(ids)s::uuid[]) "
        "OR cloud = ANY(%(ids)s::uuid[])) AND EXISTS (SELECT 1 FROM atom m WHERE m.id = version_pair.mine "
        f"AND {_home('m')})", {"ids": list(ids)})]
    items = store.facts(conn, pairs)
    seen = _visible(conn, [f.own.atom for f in items] + [f.cloud.atom for f in items if f.cloud])
    out: dict[str, dict] = {}
    for f in sorted(items, key=lambda f: IMPORTANCE.index(state_name(f) or "same")):
        mark = MARKED.get(real_name(f) or "")       # a waiting proposal does not take the mark away
        if mark is None or f.cloud is None or (f.state and f.state.quiet):
            continue
        if f.last is not None and f.last.answer == "keep":       # «Оставить мою»: no mark until the next change
            continue
        if f.own.atom not in seen or f.cloud.atom not in seen:
            continue
        for here, there, crystal in ((f.own.atom, f.cloud.atom, f.pair.crystal),
                                     (f.cloud.atom, f.own.atom, f.own.crystal)):
            if here in ids and ids[here] not in out:
                # seen from the row: a cloud row that is itself the newer one gets no mark (decision 15)
                if here == f.cloud.atom and mark == "newer":
                    continue
                out[ids[here]] = {"ref": f"atm:{there}", "crystal": _crystal(conn, crystal), "state": mark}
    for here, mark in _other_rows(conn, list(ids)).items():
        out.setdefault(ids[here], mark)                      # the mark of the own version comes first
    return out


def _other_rows(conn, ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, dict]:
    """Of the given records, the cloud rows that are one record with a row of another cloud crystal (atom_family) this
    call may read, with another text: other_text — the person joined the two («Одна запись»), one row stands; also —
    both stand. The words of the versions icon (versionsTip) say the same. One query for all of them; the texts are
    read only of the rows it finds, and it leaves out the rows folded by proof: their texts are equal (family._fold)."""
    rows = conn.execute(
        "SELECT x.here, vpo.id, cr.id, cr.name, x.folded FROM ("
        "SELECT f.atom AS here, f.head AS other, f.folded_at IS NOT NULL AS folded, f.found, f.created_at, f.id "
        "FROM atom_family f WHERE f.atom = ANY(%(ids)s::uuid[]) AND f.apart IS NULL "
        "UNION ALL SELECT f.head, f.atom, f.folded_at IS NOT NULL, f.found, f.created_at, f.id "
        "FROM atom_family f WHERE f.head = ANY(%(ids)s::uuid[]) AND f.apart IS NULL) x "
        "JOIN atom vpo ON vpo.id = x.other JOIN crystal cr ON cr.id = vpo.crystal "
        f"WHERE (NOT x.folded OR x.found = ANY(%(clicked)s::text[])) AND {visibility.sql('vpo')} "
        "ORDER BY x.folded DESC, x.created_at, x.id", {"ids": list(ids), "clicked": list(fam.CLICKED)}).fetchall()
    if not rows:
        return {}
    keys = fam._keys(conn, list({r[0] for r in rows} | {r[1] for r in rows}))
    out: dict[uuid.UUID, dict] = {}
    for here, other, crystal, name, folded in rows:
        mine, theirs = keys.get(here, (None, True))[0], keys.get(other, (None, True))[0]
        if mine is not None and theirs is not None and mine != theirs:
            out.setdefault(here, {"ref": f"atm:{other}", "crystal": {"id": str(crystal), "name": name or ""},
                                  "state": "other_text" if folded else "also"})
    return out


def fold_search(conn: psycopg.Connection, items: list[dict]) -> list[dict]:
    """One record in search: when both versions are hits and the own one is in use, the own one stays (it matched);
    else the first cloud hit by rank stays, with its crystal (one own record may have a version in each of several
    cloud crystals) — a retired own hit does not hide a live cloud one (view-r4-search-hides-live-cloud), as in
    lists. Marks are added for newer, apart and retired versions."""
    refs = [i["ref"] for i in items]
    ids = {}
    for r in refs:
        if r.startswith("atm:"):
            try:
                ids[uuid.UUID(r.split(":", 1)[1])] = r
            except ValueError:
                pass
    place = {r: n for n, r in reversed(list(enumerate(refs)))}
    drop: set[str] = set()
    if len(ids) > 1:
        for mine, (own, clouds) in _by_mine(conn, list(ids)).items():
            hits = sorted((ids[c] for _, c in clouds), key=place.__getitem__)
            drop.update(hits if own else hits[1:])
    kept = [i for i in items if i["ref"] not in drop]
    # two cloud rows of one record (atom_family): the row stands back when its head is a hit too; a word found
    # only in the hidden row shows it, with its crystal
    hits = {uuid.UUID(i["ref"][4:]) for i in kept if i["ref"] in ids.values()}
    under = {f"atm:{row}" for row, head in fam.heads(conn, hits).items() if head in hits}
    kept = [i for i in kept if i["ref"] not in under]
    marks = other_versions(conn, [i["ref"] for i in kept])
    for hit in kept:
        if hit["ref"] in marks:
            hit["other_version"] = marks[hit["ref"]]
    return kept


def row_records(conn: psycopg.Connection, crystal: uuid.UUID, row: str) -> list[str]:
    """Own records (atm:…) of one row of the summary of a cloud crystal, newest change first; only records and
    versions this call may read."""
    return [f"atm:{i}" for _, i in row_keys(conn, crystal, row)]


def row_keys(conn: psycopg.Connection, crystal: uuid.UUID, row: str) -> list[tuple[Any, uuid.UUID]]:
    """row_records as (sort time, own id), newest first: the cursor of the list is the last record shown, so a
    record that leaves the row (updated meanwhile) shifts nothing."""
    if row == "equal":                 # equal records written separately: «Считать одной записью»
        pairs = store.equal_candidates(conn, crystal)
        seen = _visible(conn, [i for pair in pairs for i in pair])
        # newest first has no time here: the id, descending as the cursor of every row compares (view-r4-equal-paging-loops)
        return sorted(((None, m) for m, c in pairs if m in seen and c in seen), key=lambda k: str(k[1]), reverse=True)
    items = store.facts(conn, store.crystal_pairs(conn, crystal))
    seen = _visible(conn, [f.own.atom for f in items] + [f.cloud.atom for f in items if f.cloud])
    chosen = [f for f in items if store.row_of(f) == row and f.own.atom in seen
              and (f.cloud is None or f.cloud.atom in seen)]
    keyed = [(f.cloud.recorded_at if f.cloud and f.cloud.recorded_at else f.own.recorded_at, f.own.atom)
             for f in chosen]
    keyed.sort(key=lambda k: (k[0], str(k[1])), reverse=True)
    return keyed


def _by_mine(conn, ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, tuple[bool, list[tuple[bool, uuid.UUID]]]]:
    """The cloud versions among ids grouped by their own record: own id → (the own row is among ids, in use and
    readable — it stands for them —, [(cloud in use, cloud id)]). Cloud rows whose own row this call may not read
    are left out (exposure-r4-4): through a hidden record two cloud rows are not one record."""
    by_mine: dict[uuid.UUID, tuple[bool, list[tuple[bool, uuid.UUID]]]] = {}
    for mine, cloud, own, live in conn.execute(
            f"SELECT vpf.mine, vpf.cloud, vpf.mine = ANY(%(i)s::uuid[]) AND vpo.status <> ALL({_RETIRED}), "
            f"vpc.status <> ALL({_RETIRED}) FROM version_pair vpf "
            "JOIN atom vpo ON vpo.id = vpf.mine JOIN atom vpc ON vpc.id = vpf.cloud "
            f"WHERE vpf.cloud = ANY(%(i)s::uuid[]) AND vpf.different IS NULL AND {visibility.sql('vpo')} "
            f"AND {_home('vpo')}",
            {"i": list(ids)}):
        by_mine.setdefault(mine, (own, []))[1].append((live, cloud))
    return by_mine


def _groups(conn, ids: Sequence[uuid.UUID]) -> list[list[uuid.UUID]]:
    """The versions of one record among the given records (already filtered and visible to the call), the one that
    stands for the others first: the own version when it is among them and in use (the rule of steps_back_sql),
    else the first cloud version (_sibling_key) — one own record may have a version in each of several cloud
    crystals. Only groups of two or more."""
    if len(ids) < 2:
        return []
    out = []
    for mine, (own, clouds) in _by_mine(conn, ids).items():
        group = ([mine] if own else []) + [c for _, c in sorted(clouds, key=lambda x: _sibling_key(*x))]
        if len(group) > 1:
            out.append(group)
    return out


def stepping_back(conn: psycopg.Connection, ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, uuid.UUID]:
    """Of the given records (already filtered and visible to the call), the cloud rows that step back for another
    version among them (_groups): for their own version when it is in use, else for the first cloud version of the
    same own record. cloud → the version it steps back for."""
    ids = list(dict.fromkeys(i for i in ids if i is not None))
    out = {other: group[0] for group in _groups(conn, ids) for other in group[1:]}
    given = set(ids)
    # two cloud rows of one record (atom_family): the row stands back for its head when the head is among them
    for row, head in fam.heads(conn, ids).items():
        if row not in out and head in given and head not in out and head != row:
            out[row] = out.get(head, head)
    return out


def fold_ids(conn: psycopg.Connection, ids: Iterable[uuid.UUID]) -> set[uuid.UUID]:
    """Of the given records, the cloud rows that step back for another version among them (stepping_back): the map
    and lists show one record and leave these out."""
    return set(stepping_back(conn, ids))


def fold_refs(conn: psycopg.Connection, refs: Sequence[str]) -> list[str]:
    """refs (atm:…) without the cloud rows that step back for another version among them; order kept."""
    ids = {}
    for ref in refs:
        if isinstance(ref, str) and ref.startswith("atm:"):
            try:
                ids[uuid.UUID(ref[4:])] = ref
            except ValueError:
                pass
    drop = {ids[c] for c in stepping_back(conn, ids)}
    return [r for r in refs if r not in drop]


LEXICAL = ("code_exact", "code_prefix", "fts", "fts_any", "code_fuzzy")
# the lexical channels from the strongest match to the weakest: the exact code, every word, the start of a code, then
# any one word or a code with a typing error
STRENGTH = {"code_exact": 0, "fts": 1, "code_prefix": 2, "fts_any": 3, "code_fuzzy": 3}


def fold_channels(conn: psycopg.Connection, channels: Mapping[str, list[dict] | None]) -> dict:
    """Search channels with one row per record, before ranking and the limit: when both versions of a record are
    candidates, one of them stands for both. The cloud row stays when it matched by its words more strongly than the
    own one (STRENGTH: the exact code before its start, every word before any word; the own one found only by
    meaning is weakest) — the specification: «Если искомое слово есть только в облачной версии, показывается она»;
    else the own row. The kept row takes, in each channel, the better rank of the two, so the
    record stands at the better place of the two and a page of 10 holds 10 records."""
    ids: dict[uuid.UUID, str] = {}
    for rows in channels.values():
        for row in rows or []:
            try:
                ids.setdefault(uuid.UUID(str(row["record_id"])), row["ref"])
            except (KeyError, ValueError):
                pass
    groups = _groups(conn, list(ids))
    if not groups:
        return dict(channels)
    # how strongly each row matched by its words: its strongest lexical channel (STRENGTH), and within «any of the
    # words» its match value there — a weak match of one version does not stand for an exact one of another
    # (view-r4-any-word-is-enough); a row found only by meaning is weakest
    weakest = (len(LEXICAL), 0)
    strength: dict[str, tuple[int, int]] = {}
    for name in LEXICAL:
        for row in channels.get(name) or []:
            # within «any of the words» the match value (ts_rank_cd, higher is better), not the position: equal
            # texts are a tie, and a tie keeps the own row (r4v-any-word-tie-shows-cloud)
            mine = (STRENGTH[name], -(row.get("source_rank") or 0) if name == "fts_any" else 0)
            strength[row["ref"]] = min(strength.get(row["ref"], weakest), mine)
    into: dict[str, str] = {}
    for group in groups:                # the first stands for all, unless another one matched more strongly
        refs = [ids[i] for i in group]
        best = min(strength.get(r, weakest) for r in refs)
        kept = refs[0] if strength.get(refs[0], weakest) <= best else \
            next(r for r in refs if strength.get(r, weakest) == best)
        into |= {r: kept for r in refs if r != kept}
    rows_of: dict[str, dict] = {}
    for rows in channels.values():
        for row in rows or []:
            rows_of.setdefault(row["ref"], row)
    out: dict = {}
    for name, rows in channels.items():
        if rows is None:
            out[name] = None
            continue
        best: dict[str, dict] = {}
        for row in rows:
            ref = into.get(row["ref"], row["ref"])
            if ref != row["ref"]:
                kept = rows_of[ref]
                row = {**row, "ref": ref, "target": kept["target"], "record_id": kept["record_id"],
                       "revision_id": kept["revision_id"]}
            if ref not in best or row["rank"] < best[ref]["rank"]:
                best[ref] = row
        out[name] = sorted(best.values(), key=lambda r: r["rank"])
    return out


def same_record_sql(record: str) -> str:
    """SQL: the ids of the other versions of the record (an expression naming an atom id) that this call may read
    — «о записи» is also about its version in a cloud crystal, as about records merged into it."""
    return f"({_same_record_select(record)})"


# --- comparing two bodies in plain words ---

def _labels(conn, refs: Iterable[str]) -> dict[str, str]:
    from .. import api
    return {r: v["label"] for r, v in api._labels(conn, list(refs)).items()}


def _text(value) -> str | None:
    if value is None or isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False, sort_keys=True)


def changes(conn: psycopg.Connection, a: Mapping[str, Any], b: Mapping[str, Any]) -> list[dict]:
    """VersionChange list from a to b. References compare by their shared id and files by digest (the version key
    rules), so the same target under another local id is no difference; values come as readable labels. The words of
    `description` that one side wrote into the body are no difference either: both are read with one text then. Nor
    is the form of a body written before 0029 (legacy_entities)."""
    a, b = legacy_entities.as_atom_payload(a), legacy_entities.as_atom_payload(b)
    if bool(lang_.texts(a.get("description"))) != bool(lang_.texts(b.get("description"))):
        a, b = search.one_text(a), search.one_text(b)
    keys = store.Keys(conn)
    keys.prepare([a, b])
    ka = content.key_body(a, ids=keys.ids, files=keys.files)
    kb = content.key_body(b, ids=keys.ids, files=keys.files)
    back = {v: k for k, v in keys.ids.items()}
    out: list[dict] = []
    for name in sorted(set(ka) | set(kb)):
        x, y = ka.get(name), kb.get(name)
        if x == y:
            continue
        if name in TEXT_FIELDS and (isinstance(x, (dict, str)) or isinstance(y, (dict, str))):
            xs = x if isinstance(x, dict) else {None: x} if x is not None else {}
            ys = y if isinstance(y, dict) else {None: y} if y is not None else {}
            for slot in sorted(set(xs) | set(ys), key=lambda s: s or ""):
                if xs.get(slot) != ys.get(slot):
                    # the texts as written (a, b), not as compared: the reader sees the words
                    ra, rb = a.get(name), b.get(name)
                    fa = ra.get(slot) if isinstance(ra, dict) else ra
                    fb = rb.get(slot) if isinstance(rb, dict) else rb
                    out.append({"field": name, "slot": slot, "kind": "text", "from": _text(fa), "to": _text(fb),
                                "added": [], "removed": []})
            continue
        if name in STRING_SETS + REF_SETS + SOURCE_SETS or (isinstance(x, list) or isinstance(y, list)):
            xs = [json.dumps(v, ensure_ascii=False, sort_keys=True) for v in x or []]
            ys = [json.dumps(v, ensure_ascii=False, sort_keys=True) for v in y or []]
            added = [json.loads(v) for v in ys if v not in xs]
            removed = [json.loads(v) for v in xs if v not in ys]
            kind = "refs" if name in REF_SETS else "sources" if name in SOURCE_SETS else "set"
            out.append({"field": name, "slot": None, "kind": kind, "from": None, "to": None,
                        "added": _values(conn, added, back), "removed": _values(conn, removed, back)})
            continue
        out.append({"field": name, "slot": None, "kind": "value", "from": _text(x), "to": _text(y), "added": [],
                    "removed": []})
    return out


def _local(v: Any, back: Mapping[str, str]) -> Any:
    """An item as compared (references by their shared id) with its references turned back to local ids."""
    if isinstance(v, str) and v.startswith("atm:"):
        return f"atm:{back.get(v.split(':', 1)[1], v.split(':', 1)[1])}"
    if isinstance(v, dict):
        return {k: _local(x, back) for k, x in v.items()}
    if isinstance(v, list):
        return [_local(x, back) for x in v]
    return v


def _values(conn, items: list, back: Mapping[str, str]) -> list[dict]:
    """VersionValue: a readable label and, next to it, the item itself (two sources with one quote and another page
    differ only there; show/S5-service)."""
    refs = []
    for v in items:
        if isinstance(v, str) and v.startswith("atm:"):
            local = back.get(v.split(":", 1)[1], v.split(":", 1)[1])
            refs.append(f"atm:{local}")
    labels = _labels(conn, refs) if refs else {}
    out = []
    for v in items:
        if isinstance(v, str) and v.startswith("atm:"):
            ref = f"atm:{back.get(v.split(':', 1)[1], v.split(':', 1)[1])}"
            out.append({"label": labels.get(ref, ref), "ref": ref, "value": ref})
        elif isinstance(v, dict):
            label = v.get("quote") or v.get("title") or v.get("digest") or json.dumps(v, ensure_ascii=False)
            out.append({"label": str(label), "ref": None, "value": _local(v, back)})
        else:
            out.append({"label": str(v), "ref": None, "value": v})
    return out


# --- the screen «Версии»: lines and dots ---

def _of_program_sql() -> str:
    """SQL over cs (changeset) and ac (its activity): the program itself wrote the revision, so it may be technical
    (_technical). A join of two records by the Catalyst is an edit like any other, whatever its text."""
    from .. import identity, merges
    return (f"((starts_with(cs.agent, '{identity.SERVICE_PREFIX}') AND cs.agent <> '{merges.CATALYST}') "
            "OR coalesce(ac.kind = 'migration', FALSE))")


_REVISIONS = ("FROM atom_revision r JOIN changeset cs ON cs.id = r.changeset_id "
              "LEFT JOIN activity ac ON ac.id = cs.activity WHERE r.atom_id = ANY(%s::uuid[]) AND ")


def _rows(conn, atoms: Sequence[uuid.UUID]) -> list[dict]:
    """The revisions of these records that the call may read; a body written before 0029 in the form of today."""
    rows = [dict(zip(("id", "atom", "wire", "n", "parents", "recorded_at", "agent", "review_state", "payload",
                      "person", "together", "changeset", "of_program"), r))
            for r in conn.execute(
                "SELECT r.id, r.atom_id, coalesce(r.origin, r.id), r.n, r.parents, r.recorded_at, cs.agent, "
                f"r.review_state, r.payload, cs.person, r.together, cs.id, {_of_program_sql()} {_REVISIONS}"
                f"{visibility.revision_sql('r')} ORDER BY r.atom_id, r.n", (list(atoms),))]
    for r in rows:
        r["payload"] = legacy_entities.as_atom_payload(r["payload"])
    return rows


def _parents(rows: Sequence[Mapping]) -> dict[uuid.UUID, list[uuid.UUID]]:
    """What each revision was made from, by local ids: the parents it names, else the main one before it in its row."""
    local = {r["wire"]: r["id"] for r in rows}
    out: dict[uuid.UUID, list[uuid.UUID]] = {}
    before: dict[uuid.UUID, uuid.UUID] = {}
    for r in rows:
        out[r["id"]] = [local.get(p, p) for p in r["parents"] or []] or \
            ([before[r["atom"]]] if r["atom"] in before else [])
        if r["review_state"] in ("none", "accepted"):
            before[r["atom"]] = r["id"]
    return out


def _technical(rows: Sequence[Mapping], parents: Mapping, keys: store.Keys) -> set[uuid.UUID]:
    """The revisions that are no version for a reader: the program wrote them and the text is that of their only
    parent (the upgrade to 0029). Both halves are needed: a change by the program is a version, and so is an equal
    text a person saved. The bodies must be prepared in keys."""
    by_id = {r["id"]: r for r in rows}
    out = set()
    for r in rows:
        if r["of_program"] and len(parents[r["id"]]) == 1:
            under = by_id.get(parents[r["id"]][0])
            if under is not None and keys.key(under["payload"]) == keys.key(r["payload"]):
                out.add(r["id"])
    return out


CODE = 7            # signs of the short name of a change; the last ones: the first of a uuid7 are its time


def codes(wires: Iterable[uuid.UUID]) -> dict[uuid.UUID, str]:
    """The short name of each change: the last signs of its shared id, one longer while two of them are equal."""
    out: dict[uuid.UUID, str] = {}
    left, size = set(wires), CODE
    while left:
        by_tail: dict[str, list[uuid.UUID]] = {}
        for wire in left:
            by_tail.setdefault(wire.hex[-size:], []).append(wire)
        out |= {same[0]: tail for tail, same in by_tail.items() if len(same) == 1}
        left = {wire for same in by_tail.values() if len(same) > 1 for wire in same}
        size += 1
    return out


def _refused(conn, revisions: Sequence[uuid.UUID]) -> set[uuid.UUID]:
    """Of these declined revisions, those a person decided against. A version its author took back is declined too,
    but its question is closed without a decision (obsolete)."""
    if not revisions:
        return set()
    return {r[0] for r in conn.execute(
        "SELECT atom_revision_id FROM review_item WHERE atom_revision_id = ANY(%s::uuid[]) AND state = 'done' "
        "AND reason IN ('divergence', 'edit', 'imported')", (list(revisions),))}


def _events(conn, rows: Sequence[Mapping], keys: store.Keys, signed: Mapping, asked: Mapping,
            technical: set[uuid.UUID]) -> dict[uuid.UUID, dict]:
    """VersionNode.event: how a version came about, by what is kept with the revision (its parents, its credit, the
    decision about it), never by the words of a reason. A version somebody just wrote has none. asked — the
    divergence questions about these revisions (_proposal_items)."""
    from .. import merges
    by_wire: dict[uuid.UUID, list[Mapping]] = {}
    for r in rows:
        by_wire.setdefault(r["wire"], []).append(r)
        if r["id"] != r["wire"]:
            by_wire.setdefault(r["id"], []).append(r)
    refused = _refused(conn, [r["id"] for r in rows if r["review_state"] == "declined"])
    again = {x["reopened_from"] for x in asked.values() if x["reopened_from"]}     # a decision that was taken back
    joined = merges.of_batches(conn, {r["changeset"] for r in rows})

    def by(r: Mapping) -> dict:
        return {"who": _who(conn, r["agent"], r["person"], signed.get(str(r["id"])))}

    out: dict[uuid.UUID, dict] = {}
    for r in rows:
        if r["id"] in technical:
            continue
        if r["review_state"] == "declined":
            if r["id"] in refused and str(r["wire"]) not in again:
                out[r["id"]] = {"kind": "declined"}
            continue
        source = (signed.get(str(r["id"])) or {}).get("restored_from")
        if source is not None:
            back = next((x for x in by_wire.get(uuid.UUID(source), []) if x["atom"] == r["atom"]), None)
            out[r["id"]] = {"kind": "restored", **({"from": {"id": str(back["id"]),
                                                             "at": back["recorded_at"].isoformat()}} if back else {})}
            continue
        others = by_wire.get(r["parents"][1], []) if len(r["parents"] or []) == 2 else []
        proposal = next((x for x in others if x["atom"] == r["atom"] and x["review_state"] == "accepted"
                         and (x["id"] in asked or len(x["parents"] or []) == 1)), None)
        taken = next((x for x in others if x["atom"] != r["atom"]
                      and keys.key(x["payload"]) == keys.key(r["payload"])), None)
        if proposal is not None:
            out[r["id"]] = {"kind": "accepted", **by(proposal)}
        elif taken is not None:
            out[r["id"]] = {"kind": "taken", **by(taken)}
        elif len(r["parents"] or []) == 2 or r["changeset"] in joined:
            out[r["id"]] = {"kind": "merge"}
        elif r["n"] == 1:
            out[r["id"]] = {"kind": "created"}
    return out


def _together(value) -> dict | None:
    """The together of a revision as the screen shows it: names as the server set them, «другие» when more. None when
    the writer alone typed it."""
    if not isinstance(value, dict) or not (value.get("with") or value.get("more")):
        return None
    names = [w.get("name") for w in value.get("with") or [] if isinstance(w, dict)][:10]
    return {"with": [n for n in names if isinstance(n, str)], "more": bool(value.get("more"))
            or any(not isinstance(n, str) for n in names)}


def _lost(conn, atoms: Sequence[uuid.UUID]) -> set[uuid.UUID]:
    """Revisions of these cloud rows that the server lost, by the rule of sync.lost_revisions, but every one of them,
    not only the newest: an accepted revision the server knew before the reconnection (its sync_known row is not
    confirmed again) and newer than every revision it confirmed, of a record the server still has. Nothing counts
    until the complete read after the reconnection has reached the end (remote.complete); an edit made here that
    was never sent has no sync_known row — it waits to be sent and is not lost. One statement for the page."""
    if not atoms:
        return set()
    return {r[0] for r in conn.execute(
        "SELECT r.id FROM atom_revision r JOIN atom a ON a.id = r.atom_id "
        "JOIN remote rm ON rm.crystal = a.crystal AND rm.complete AND rm.cursor > 0 "
        "JOIN sync_known ka ON ka.ref = a.id AND ka.confirmed AND ka.remote = rm.id "
        "WHERE r.atom_id = ANY(%s::uuid[]) AND r.review_state IN ('none', 'accepted') "
        "AND EXISTS (SELECT 1 FROM sync_known kr WHERE kr.ref = r.id AND kr.remote = rm.id AND NOT kr.confirmed) "
        "AND r.n > coalesce((SELECT max(r2.n) FROM atom_revision r2 JOIN sync_known k2 ON k2.ref = r2.id "
        "AND k2.confirmed WHERE r2.atom_id = a.id AND r2.origin_n IS NULL), 0)", (list(atoms),)).fetchall()}


def server_head(conn, atom: uuid.UUID) -> tuple[set[str], tuple[uuid.UUID, dict] | None]:
    """For a cloud row whose server lost revisions (_lost): the wire ids of the lost ones, and (wire id, body) of
    the newest revision the server confirmed — what a sent version must name as its base. Nothing lost: (set(),
    None)."""
    lost = _lost(conn, [atom])
    if not lost:
        return set(), None
    wires = {str(r[0]) for r in conn.execute("SELECT coalesce(origin, id) FROM atom_revision WHERE id = ANY(%s)",
                                             (list(lost),)).fetchall()}
    row = conn.execute("SELECT coalesce(origin, id), payload FROM atom_revision WHERE atom_id = %s "
                       "AND review_state IN ('none', 'accepted') AND NOT (id = ANY(%s)) ORDER BY n DESC LIMIT 1",
                       (atom, list(lost))).fetchone()
    return wires, (row[0], row[1]) if row else None


def confirmed_on_server(conn, atom: uuid.UUID) -> tuple[bool, set[str]]:
    """(whether the read of this cloud row's server is complete, the wire ids of the row's revisions that server
    confirmed): a revision without a confirmed sync_known row is no base the server has, whatever its state — a lost
    one, a declined branch it never sent back (send-r6-base-lost-branch-never-ends). One statement."""
    row = conn.execute(
        "SELECT rm.complete AND rm.cursor > 0, coalesce(array_agg(coalesce(r.origin, r.id)::text) FILTER "
        "(WHERE r.id IS NOT NULL), '{}') FROM atom a JOIN remote rm ON rm.crystal = a.crystal "
        "LEFT JOIN atom_revision r ON r.atom_id = a.id AND EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = r.id "
        "AND k.remote = rm.id AND k.confirmed) WHERE a.id = %s GROUP BY rm.complete, rm.cursor", (atom,)).fetchone()
    return (bool(row[0]), set(row[1])) if row else (False, set())


def point(conn, revision: uuid.UUID | None) -> dict | None:
    """VersionPoint of a revision (local or wire id)."""
    if revision is None:
        return None
    row = conn.execute("SELECT r.id, r.atom_id, r.n, r.recorded_at, cs.agent, a.crystal, cs.person FROM atom_revision r "
                       f"JOIN atom a ON a.id = r.atom_id {_WRITTEN_IN} "
                       "WHERE r.id = %(r)s OR r.origin = %(r)s ORDER BY (r.id = %(r)s) DESC LIMIT 1",
                       {"r": revision}).fetchone()
    if row is None:
        return None
    rid, atom, n, at, agent, crystal, person = row
    line = "mine" if not store.is_cloud(conn, crystal) else _crystal(conn, crystal)["name"]
    return {"revision_id": str(rid), "ref": f"atm:{atom}", "line": line, "n": n, "who": _who(conn, agent, person, _credits(conn, [rid]).get(str(rid))),
            "at": at.isoformat()}


def _proposal_items(conn, revisions: Sequence[uuid.UUID]) -> dict[uuid.UUID, dict]:
    """The open texts among revisions (local ids): revision → {item, open, person, device, proposal, reopened_from
    (the shared id of the version this one brought back, when a decision was taken back), author (agent and person of
    the changeset that sent it), details}. Every review item divergence counts: a proposal (details.proposal; its
    details name the author and the device it was sent from) and an ordinary divergence (an edit saved from an older
    revision), which opens the same way (decision 4 of the review of PR 259); only a proposal can be withdrawn."""
    out: dict[uuid.UUID, dict] = {}
    if not revisions:
        return out
    for rid, item, state, details, *author in conn.execute(
            "SELECT ri.atom_revision_id, ri.id, ri.state, ri.details, cs.agent, cs.person FROM review_item ri "
            "LEFT JOIN changeset cs ON cs.id = ri.changeset_id WHERE ri.atom_revision_id = ANY(%s::uuid[]) "
            "AND ri.reason = 'divergence' ORDER BY ri.created_at, ri.id",
            (list(revisions),)):
        d = details or {}
        out[rid] = {"item": item, "open": state in ("queued", "claimed"), "person": d.get("person"),
                    "device": d.get("device"), "proposal": d.get("proposal") is True,
                    "reopened_from": d.get("reopened_from"), "author": author, "details": d}
    return out


def _deciding(*, team: bool, principal, remote: Mapping | None) -> tuple[str | None, str | None, bool]:
    """Who looks at the graph, for the proposals: (their person on the server, their device, may they decide). On
    the server — the member who came in; on a member's amemo — the member of the connection, while it is online
    and not a reader's."""
    if team:
        role = getattr(principal, "role", None) if principal is not None else "admin"
        person = getattr(principal, "person", None)
        device = getattr(principal, "token_id", None)
        return (str(person) if person else None, str(device) if device else None, role in ("member", "admin"))
    if remote is None:
        return None, None, False
    return remote["member"], remote["device"], remote["role"] not in (None, "reader") and \
        remote["connection"] == "online"


def _answers(conn, r: Mapping, found: Mapping, main: Mapping | None, *, take: bool) -> list[str]:
    """What a person who decides may do with another's version that waits. accept — only while the crystal has nothing
    the version does not come from, so it can lose no text (review.nothing_since, the rule proposal_answer keeps too);
    after somebody wrote there, merge in its place. take — its text into my own version, when there is one."""
    from .. import review
    free = main is None or review.nothing_since(conn, r["atom"], found["details"], main["payload"], r["payload"])
    return ["accept" if free else "merge", "branch", *(["take"] if take else [])]


def _own_and_pairs(conn, record_id: uuid.UUID, items: list[PairFacts], seen: set[uuid.UUID], *,
                   team: bool = False) -> tuple[uuid.UUID | None, list[PairFacts]]:
    """What stands in «Версии» of a record: (my own row, or None — then the opened cloud row is the first line; the
    pairs whose cloud rows are the other lines)."""
    if team or store.is_cloud(conn, _atom_crystal(conn, record_id)):
        # a cloud record (or the record on the server): its own version, if this computer keeps one
        own_rows = [f for f in items if _shown_pair(f, seen) and f.cloud is not None and f.cloud.atom == record_id]
        own_atom = own_rows[0].own.atom if own_rows and not team else None
        return own_atom, [f for f in own_rows if f.own.atom == own_atom] if own_atom else []
    merged = _merged(conn, record_id)
    items, seen = _with_merged(conn, merged, items, seen)
    family = {record_id, *merged}
    return record_id, [f for f in items if _shown_pair(f, seen) and f.own.atom in family]


def _count(conn, atoms: Sequence[uuid.UUID]) -> int:
    """How many rows «Версии» has for these lines: every revision the call may read but the technical ones. Bodies
    are read only where the program wrote a revision, for a few records of an old base."""
    total, of_program = conn.execute(
        f"SELECT count(*), count(*) FILTER (WHERE {_of_program_sql()}) {_REVISIONS}{visibility.revision_sql('r')}",
        (list(atoms),)).fetchone()
    if not of_program:
        return total
    rows = _rows(conn, atoms)
    keys = store.Keys(conn)
    keys.prepare([r["payload"] for r in rows])
    return len(rows) - len(_technical(rows, _parents(rows), keys))


def of_record(conn: psycopg.Connection, record_id: uuid.UUID, *, agent: str | None = None) -> tuple[dict | None, int]:
    """(RecordView.versions, RecordView.version_count) for this call: the pairs of the record are read once. The
    number is of the rows «Версии» will show, so a version the call may not read is not in it."""
    items, seen = _pairs(conn, record_id)
    own_atom, own_rows = _own_and_pairs(conn, record_id, items, seen)
    atoms = [own_atom or record_id, *(f.cloud.atom for f in own_rows if f.cloud is not None)]
    found, count = record_versions(conn, record_id, agent=agent, pairs=(items, seen)), _count(conn, atoms)
    return found and {**found, "count": count}, count


def graph(conn: psycopg.Connection, ref, *, at=None, cursor=None, limit=50, agent=None, team=False,
          principal=None, revision=None) -> dict:
    """VersionGraph (GET /records/{ref}/versions). The lines: mine first when there is an own version; the main
    version of each cloud crystal (on the server, and for a cloud record without an own version, it is the first
    line); one line per person and device for the proposals and branches on the server. A crystal whose copy is
    gone keeps its line with the date of the last exchange. Every dot is returned (the browser folds long runs);
    revision or at names a dot that must be in the answer (_wanted), and wanted says whether it is there."""
    from .. import records
    _, record_id = records.resolve(conn, ref)
    items, seen = _pairs(conn, record_id)
    if record_id not in seen:
        raise records.RecordNotFound(f"no record {ref}")
    person = str(agent or "").startswith("person:")
    record_crystal = _atom_crystal(conn, record_id)
    own_atom, own_rows = _own_and_pairs(conn, record_id, items, seen, team=team)
    has_own = own_atom is not None
    lines: list[dict] = []
    line_of: dict[uuid.UUID, str] = {}
    remotes: dict[str, dict | None] = {}
    if has_own:
        own_crystal = _atom_crystal(conn, own_atom)
        lines.append({"id": "mine", "ref": f"atm:{own_atom}", "kind": "own", "crystal": _crystal(conn, own_crystal),
                      "who": None, "other_device": False, "head": None, "state": None, "base": None,
                      "synced_at": None, "connection": None, "answer": None, "can": [],
                      "retired": _retired(conn, own_atom)})
        line_of[own_atom] = "mine"
    else:
        remote = None if team else _remote(conn, record_crystal)
        lines.append({"id": "cloud", "ref": f"atm:{record_id}", "kind": "cloud",
                      "crystal": _crystal(conn, record_crystal), "who": None, "other_device": False, "head": None,
                      "state": None, "base": None, "synced_at": remote["synced_at"] if remote else None,
                      "connection": "server" if team else remote["connection"], "answer": None,
                      "can": ["compare"], "retired": _retired(conn, record_id)})
        line_of[record_id] = "cloud"
        remotes["cloud"] = remote
    for i, f in enumerate(own_rows):
        remote = _remote(conn, f.pair.crystal)
        last = f.last
        key = f"cloud{i}"
        remotes[key] = remote
        if f.cloud is not None:
            line_of[f.cloud.atom] = key
        lines.append({"id": key, "ref": f"atm:{f.cloud.atom}" if f.cloud is not None else None, "kind": "cloud",
                      "crystal": _crystal(conn, f.pair.crystal), "who": None, "other_device": False,
                      "head": str(f.cloud.revision) if f.cloud is not None and f.cloud.revision else
                      str((last.seen_revision if last else None) or f.base_revision or f.pair.wire),
                      "state": state_name(f), "base": str(f.base_revision) if f.base_revision else None,
                      "synced_at": remote["synced_at"], "connection": remote["connection"],
                      "answer": {"id": str(last.id), "answer": last.answer, "at": last.at.isoformat()}
                      if last and last.answer in ("keep", "update", "merge", "own", "send", "same") else None,
                      # the version of a record merged into this one: compare only — the actions settle the pairs
                      # of the open record, not of the merged one (view-r4-merged-line)
                      "can": [] if f.cloud is None else ["compare"] if not person or f.own.atom != own_atom
                      else ["compare", "different"],
                      "retired": f.cloud is not None and _retired(conn, f.cloud.atom)})
    merged_lines = {f.cloud.atom for f in own_rows if f.cloud is not None and f.own.atom != own_atom}
    atoms = list(line_of)
    rows = _rows(conn, atoms)
    signed = _credits(conn, [r["id"] for r in rows])
    # revisions of a cloud row the server lost (restored from an older copy): they stand above the cloud head with
    # the mark «есть только у вас»; the head is the newest one the server confirmed (versions-lost-on-server)
    lost = _lost(conn, [a for a in atoms if line_of[a] != "mine"])
    heads = {}
    for r in rows:
        if r["review_state"] in ("none", "accepted") and r["id"] not in lost:
            heads[r["atom"]] = r["id"]
    for line in lines:
        atom = next((a for a, k in line_of.items() if k == line["id"]), None)
        if atom is not None and heads.get(atom):
            line["head"] = str(heads[atom])
    if lines[0]["head"] is None:
        lines[0]["head"] = str(heads.get(atoms[0]) or (rows[-1]["id"] if rows else uuid.UUID(int=0)))
    bases = {f.base_revision for f in own_rows if f.base_revision}
    answers = [a for f in own_rows for a in f.answers if a.undone_at is None]
    kept = {a.seen_revision for a in answers if a.answer == "keep"}
    sent_cloud = {a.proposal for a in answers if a.answer == "send" and a.proposal}   # the sent revision, not the seen text
    sent_own = {a.mine_after for a in answers if a.answer == "send"}
    own_keys = store.Keys(conn)
    own_keys.prepare([r["payload"] for r in rows])
    parents_of = _parents(rows)
    technical = _technical(rows, parents_of, own_keys)
    names = codes(r["wire"] for r in rows)
    cloud_keys = {own_keys.key(r["payload"]) for r in rows if r["atom"] != own_atom}
    asked = _proposal_items(conn, [r["id"] for r in rows if r["review_state"] != "none"])
    for r in rows:                         # a version that waits again is its author's, not of who took the answer back
        if r["id"] in asked and asked[r["id"]]["reopened_from"] and asked[r["id"]]["author"][0]:
            r["agent"], r["person"] = asked[r["id"]]["author"]
    events = _events(conn, rows, own_keys, signed, asked, technical)
    proposals = {r["id"]: asked[r["id"]] for r in rows if r["id"] in asked and r["atom"] != own_atom
                 and r["review_state"] in ("pending", "declined")}
    send_ok = False
    if has_own and person and not team and own_atom == record_id:
        strip = record_versions(conn, own_atom, agent=agent)
        send_ok = bool(strip and strip["can"]["send"])
    elif has_own and person and not team:
        strip = record_versions(conn, own_atom, agent=agent)
        send_ok = bool(strip and strip["can"]["send"] and strip["other"]
                       and strip["other"]["ref"] == f"atm:{record_id}")
    by_id = {r["id"]: r for r in rows}
    live_atoms = {r[0] for r in conn.execute("SELECT id FROM atom WHERE id = ANY(%s::uuid[]) AND status = ANY(%s)",
                                             (atoms, list(store.LIVE)))}
    nodes = []
    branch_lines: dict[tuple, str] = {}
    for r in rows:
        line = line_of.get(r["atom"], "mine")
        is_own = has_own and r["atom"] == own_atom
        found = proposals.get(r["id"])
        remote = remotes.get(line)
        me, my_device, decides = _deciding(team=team, principal=principal, remote=remote)
        # a version on the server that was not taken into the main one: a proposal waiting, or a kept branch
        branch = not is_own and r["review_state"] in ("pending", "declined") and \
            (found is not None or bool(r["parents"]))
        author_mine = False
        if branch:
            author = (line, (found or {}).get("person") or r["agent"] or "?", (found or {}).get("device"))
            author_mine = found is not None and found["proposal"] and me is not None and found["person"] == me
            if author not in branch_lines:
                key = f"branch{len(branch_lines)}"
                branch_lines[author] = key
                home = next(x for x in lines if x["id"] == line)
                crystal = home["crystal"]
                lines.append({"id": key, "ref": home["ref"], "kind": "branch", "crystal": crystal,
                              "who": _who(conn, r["agent"], r["person"], signed.get(str(r["id"]))),
                              "other_device": bool(author_mine and found.get("device") and my_device
                                                   and found["device"] != my_device),
                              "head": str(r["id"]), "state": None, "base": None,
                              "synced_at": home["synced_at"], "connection": home["connection"], "answer": None,
                              "can": ["compare"], "retired": False})
            line = branch_lines[author]
            next(x for x in lines if x["id"] == line)["head"] = str(r["id"])
        current = heads.get(r["atom"]) == r["id"]
        waiting = found is not None and found["open"] and r["review_state"] == "pending"
        if not person:
            can = []
        elif waiting:
            can = ["withdraw"] if author_mine else [] if not decides else \
                _answers(conn, r, found, by_id.get(heads.get(r["atom"])),
                         take=has_own and not team and r["atom"] not in merged_lines)
        elif team:
            # on the server's own page: proposals are answered above, and a person who decides there (a member or an
            # administrator, not a reader) may return the record to an older accepted revision (svc2-3, decision 16)
            can = ["restore"] if decides and not current and r["review_state"] in ("none", "accepted") \
                and r["atom"] in live_atoms else []
        elif is_own:
            # my current dot offers sending whenever the strip's can.send would (also after «Оставить мою»)
            can = (["send"] if send_ok else []) if current else ["take"]
        elif r["atom"] in merged_lines:
            can = []                    # a dot of a merged record's version: compare only (view-r4-merged-line)
        else:
            can = ["take", "merge"] if has_own else ["own"]
            # an older accepted revision of a cloud record is written again through /submit with restore_revision
            if not current and r["review_state"] in ("none", "accepted") and r["id"] not in lost \
                    and _may_write(remote) and r["atom"] in live_atoms:
                can.append("restore")
        nodes.append({"id": str(r["id"]), "wire": str(r["wire"]), "code": names[r["wire"]], "line": line, "n": r["n"],
                      "parents": [str(p) for p in parents_of[r["id"]]], "at": r["recorded_at"].isoformat(),
                      "who": _who(conn, r["agent"], r["person"], signed.get(str(r["id"]))), "current": current,
                      **({"technical": True} if r["id"] in technical else {}),
                      **({"event": events[r["id"]]} if r["id"] in events else {}),
                      **_sign(conn, r["id"], r["recorded_at"]),
                      # a revision of a shared text: «Борис, вместе: Анна» (0065); an old client reads it as Boris's
                      **({"together": shown} if (shown := _together(r.get("together"))) else {}),
                      "shared": r["wire"] in bases or (is_own and r["id"] in bases),
                      "merge": len(r["parents"] or []) > 1,
                      "sent": (is_own and r["id"] in sent_own) or (not is_own and r["wire"] in sent_cloud),
                      "only_yours": r["id"] in lost or
                      (is_own and bool(own_rows) and own_keys.key(r["payload"]) not in cloud_keys),
                      "kept": r["wire"] in kept, "has_text": True,
                      "proposal": str(found["item"]) if waiting else None, "can": can})
    nodes.sort(key=lambda n: (n["at"], n["id"]), reverse=True)
    wanted, named = None, at if revision is None else revision
    at = None
    if named is not None:
        at = _wanted(nodes, str(named), line_of.get(record_id))
        wanted = {"revision": str(named), "id": at, "found": at is not None}
    start = int(cursor) if isinstance(cursor, str) and cursor.isdigit() else 0
    first = start
    if at is not None and first == 0:
        # from the newest dot through the page that holds the named one: the page does not start in the middle, where
        # the newer dots, the current ones among them, could never be loaded (r2-web-11)
        start = (next(i for i, n in enumerate(nodes) if n["id"] == at) // limit) * limit
    page = nodes[first:start + limit]
    shown = at if at is not None else lines[0]["head"]
    server = "old" if any(server_ok(conn, f.pair.crystal) is False for f in own_rows) else "ok"
    # every line but mine: who would read its text after it is taken into my version's crystal, or into the main
    # personal crystal when there is no own version («Вести свою»)
    if not team:
        from .. import crystals
        target = _atom_crystal(conn, own_atom) if has_own else crystals.main_id(conn)
        for line in lines:
            if line["kind"] != "own" and line["crystal"]:
                line["exposes"] = exposure(conn, target, uuid.UUID(line["crystal"]["id"]), agent=agent)
    return {"shown": shown, "versions": lines, "nodes": page,
            "next": str(start + limit) if start + limit < len(nodes) else None, "shortened": False,
            "server": server, "wanted": wanted}


def _atom_crystal(conn, atom: uuid.UUID) -> uuid.UUID:
    return conn.execute("SELECT crystal FROM atom WHERE id = %s", (atom,)).fetchone()[0]


def _retired(conn, atom: uuid.UUID) -> bool:
    row = conn.execute("SELECT status FROM atom WHERE id = %s", (atom,)).fetchone()
    return bool(row and row[0] in store.RETIRED)


def _may_write(remote: Mapping | None) -> bool:
    """The person may write into the cloud crystal now: a member or administrator of an online connection."""
    return remote is not None and remote.get("role") not in (None, "reader") and remote.get("connection") == "online"


_TAIL = re.compile(rf"[0-9a-f]{{{CODE},32}}")


def _wanted(nodes: list[dict], revision: str, line: str | None) -> str | None:
    """The dot an address names: a number on the line of the opened record (a chat link ?revision=n names a revision
    of that record, never of another version), a revision id of this computer, or the shared id, whole or its last
    signs (CODE of them or more). A tail that fits two changes names none: nothing is guessed. The same change may
    stand on two lines (a published text); then it is the one of the opened record."""
    if revision.isdigit():
        n = int(revision)
        found = next((x["id"] for x in nodes if x["line"] == line and x["n"] == n), None)
        if found is not None:
            return found
    signs = revision.replace("-", "").lower()
    if not _TAIL.fullmatch(signs):
        return None
    if len(signs) == 32 and any(x["id"] == str(uuid.UUID(signs)) for x in nodes):
        return str(uuid.UUID(signs))
    fit = [x for x in nodes if x["wire"].replace("-", "").endswith(signs)]
    if len({x["wire"] for x in fit}) != 1:
        return None
    return next((x for x in fit if x["line"] == line), fit[0])["id"]


def compare(conn: psycopg.Connection, ref, a, b, *, agent=None, team=False, principal=None) -> dict:
    """VersionCompare (GET /records/{ref}/versions/compare): two dots of this record or of its versions."""
    from .. import records
    _, record_id = records.resolve(conn, ref)
    items, seen = _pairs(conn, record_id)
    if record_id not in seen:
        raise records.RecordNotFound(f"no record {ref}")
    if not team and not store.is_cloud(conn, _atom_crystal(conn, record_id)):
        # the versions of the records merged into it are lines of «Версии» too (graph): their dots compare as well
        # (view-r4-merged-line)
        items, seen = _with_merged(conn, _merged(conn, record_id), items, seen)
    allowed = {record_id} | {f.own.atom for f in items if f.own.atom in seen} | \
        {f.cloud.atom for f in items if f.cloud and f.cloud.atom in seen}
    bodies = []
    for revision in (a, b):
        row = conn.execute(f"SELECT r.atom_id, r.payload FROM atom_revision r WHERE (r.id = %(r)s OR r.origin = %(r)s) "
                           f"AND {visibility.revision_sql('r')} ORDER BY (r.id = %(r)s) DESC LIMIT 1",
                           {"r": revision}).fetchone()
        if row is None or row[0] not in allowed:
            raise records.RecordNotFound(f"no revision {revision} of {ref}")
        bodies.append(row[1])
    found = changes(conn, bodies[0], bodies[1])
    return {"from": point(conn, a), "to": point(conn, b), "same": not found, "changes": found}


# --- for agents (amemo_get) ---

def for_agent(conn: psycopg.Connection, record_id: uuid.UUID) -> list[dict]:
    """versions of a record for an agent: [{ref, crystal, state, at}] of the versions it may read that are newer or
    apart; nothing about the others."""
    items, seen = _pairs(conn, record_id)
    out = []
    for f in items:
        name = real_name(f)
        if name not in ("newer", "apart_clean", "apart_same", "mine_newer") or f.cloud is None:
            continue
        if f.own.atom not in seen or f.cloud.atom not in seen:
            continue
        other = f.cloud if f.own.atom == record_id else f.own
        crystal = f.pair.crystal if f.own.atom == record_id else f.own.crystal
        state = "newer" if (name == "newer") == (f.own.atom == record_id) and name != "mine_newer" else \
            "apart" if name.startswith("apart") else "older"
        out.append({"ref": f"atm:{other.atom}", "crystal": _crystal(conn, crystal), "state": state,
                    "at": other.recorded_at.isoformat() if other.recorded_at else None})
    return out
