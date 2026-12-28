"""Original authorship of a record and the author scope (All, or any of Mine / Agents / Keeper / Others and names).

The original author is the creator of revision 1, never the latest editor: an agent's edit of a person's note keeps
the person as its author. Revision 1 written by a bundle import keeps the author recorded by the source base: the
import marks its changeset with a structured report (IMPORT_REPORT) that names the author of every record it
creates. Older imports (known only by structural marks of the same changeset) and migrations without a proven
author are unknown. Only server code writes a changeset report, and api.submit refuses the origin fields of
provenance on a new record, so a client cannot claim someone else's authorship.

Dictated or verbatim notes: the spec (personal memory §3) keeps a person's origin for a verbatim record written by
an agent on the person's explicit instruction, but no secured channel carries that instruction yet. The author is
the authenticated agent of revision 1 (the owner's session — owner; a model client — agent); a self-asserted
X-Amemo-Agent, a client name, the reason text or provenance.origin_agent never make a model's write the person's.
Until such a channel exists, a model's verbatim copy of a dictation is classed agent, not owner.

Author filters classify the current revision writer; a tag rename, a tidied layout and the service revision of 0029
(neutral_sql) are looked through. Classes are relative to the owner (settings.agent): owner, keeper (KEEPER_AGENT —
the vault keeper's own notes), agent (any other model:…), person (another human) and unknown.
Scopes: all — every visible record. AUTHORS — mine: class owner; agents: class agent (models and agents of anybody,
except the keeper); keeper: class keeper; others: classes person and unknown. A filter may hold several authors and
single names (the id of a writer, person:… or model:…): a record of any of them passes, and the four together are all.
library excludes registered memory; it stands alone or beside authors and narrows them. memory selects the owner's
active memory entries and stands alone. ai — agents and keeper together (the older switch, kept for old callers).
check_scope gives the one written form of a filter: every caller, cache key and answer uses it.
A scope is a condition inside each search channel and list query, so it applies before ranking, the limit and
counting."""
from __future__ import annotations

import re

import psycopg

from .legacy_entities import MIGRATION_AGENT

CLASSES = ("owner", "agent", "keeper", "person", "unknown")
AUTHORS = ("mine", "agents", "keeper", "others")       # in the order of a written filter; several may be chosen
AUTHOR_OF = {"owner": "mine", "agent": "agents", "keeper": "keeper", "person": "others", "unknown": "others"}
SCOPES = ("all", "library", "memory", *AUTHORS, "ai")
WRITER = re.compile(r"(person|model):[a-z0-9_.-]+")     # a single name in a filter: RevisionCredit.writer
# The vault keeper's identity: the author of the notes it writes itself (its memory, agents.memory). One place.
KEEPER_AGENT = "model:keeper"
KEEPER_THERE = KEEPER_AGENT + "."       # on a server: model:keeper.anna, Catalyst of that member (identity.on_server)
ORIGIN_FIELDS = ("origin_base", "origin_revision_hash", "origin_agent")
_PREFIX = {"atom": "atm"}
_TARGET = {"atm": "atom", "ent": "atom"}     # ent: — permanent alias of atm: (objects-as-atoms design, 2.4)


IMPORT_REPORT = "amem.import/1"         # changeset.check_report of a bundle import: written only by amemo.bundle


def import_report(origin_base: str, authors: dict[str, str | None],
                  persons: dict[str, str | None] | None = None) -> dict:
    """check_report of an import changeset: the structured mark of an import and the original author of every
    record it creates — authors: ref → agent id, author_persons: ref → person uid (amemo.identity); None — unknown.
    Clients cannot write a changeset report."""
    return {"format": IMPORT_REPORT, "origin_base": origin_base, "authors": authors, "author_persons": persons or {}}


TAG_REPORT = "amem.tags/1"             # changeset.check_report of a tag rename: written only by amemo.tags


def tag_report(source: str, target: str) -> dict:
    """check_report of a tag rename changeset (amemo/tags.py). Such a revision changes a label, not the content:
    where the program asks who wrote the text or when it changed, it looks through it."""
    return {"format": TAG_REPORT, "from": source, "to": target}


FORM_REPORT = "amem.form/1"            # changeset.check_report of a tidied layout: written only by amemo.tags


def form_report() -> dict:
    """check_report of a changeset that only tidied the layout of a text, at a person's press (amemo/textform.py) or in
    Catalyst's pass (amemo/maintenance/tidy.py): the words are the same, so the text and its author are of the revision
    under it, as with tag_report."""
    return {"format": FORM_REPORT}


RELABELLED = (TAG_REPORT, FORM_REPORT)

REQUEST_REPORT = "amem.requests/1"     # changeset.check_report of what Catalyst did at the words of a note, or of an
#                                        answer of the person to his question: written only by amemo.catalyst

BACK_REPORT = "amem.back/1"            # changeset.check_report of «Отменить» of a revert: written by amemo.way_back


def back_report(batch) -> dict:
    """check_report of a changeset that puts back what the reverting of batch took away (amemo/way_back.py): what it
    holds is of that batch, so the batch can be reverted once more (records.revert)."""
    return {"format": BACK_REPORT, "of": str(batch)}


def renamed_sql(changeset: str) -> str:
    """SQL condition: a tag rename (tag_report) wrote the changeset. The format of a report has a column of its own,
    report_format (0082): the check report of a package describes each of its records and may take hundreds of
    kilobytes, so a question about the kind of a package never opens it."""
    return f"(coalesce({changeset}.report_format, '') = '{TAG_REPORT}')"


def relabelled_sql(changeset: str) -> str:
    """SQL condition: the changeset renamed a tag or tidied the layout (tag_report, form_report). An import and the
    versions of a record ask for renamed_sql alone: to them a tidied text is an edit made here."""
    return f"(coalesce({changeset}.report_format, '') IN {RELABELLED!r})"


def service_sql(changeset: str, n: str) -> str:
    """SQL condition: the changeset wrote a service revision (legacy_entities): when objects became atoms (0029), the
    program wrote the current body of each object once more in the new form. Nothing but the form changed, so the text
    and its author are of the revision under it. n — the number of the revision: the first one has none under it."""
    return f"({changeset}.agent = '{MIGRATION_AGENT}' AND {n} > 1)"


def neutral_sql(changeset: str, n: str) -> str:
    """SQL condition: the changeset left the words of its revision (number n) as they were: a tag rename, a tidied
    layout or 0029."""
    return f"({relabelled_sql(changeset)} OR {service_sql(changeset, n)})"


def requested_sql(changeset: str) -> str:
    """SQL condition: the changeset carried out requests that stand in a note (amemo/catalyst/requests.py). Its text is
    the text of the person with the words of the requests taken out."""
    return f"(coalesce({changeset}.report_format, '') = '{REQUEST_REPORT}')"


def _text_revision(record: str, n: str, column: str, service: bool = True, requested: bool = False) -> str:
    neutral = neutral_sql("t_cs", "t_r.n") if service else relabelled_sql("t_cs")
    if requested:
        neutral = f"({neutral} OR ({requested_sql('t_cs')} AND t_r.n > 1))"
    return (f"(SELECT {column} FROM atom_revision t_r JOIN changeset t_cs ON t_cs.id = t_r.changeset_id "
            f"WHERE t_r.atom_id = {record} AND t_r.n <= {n} "
            f"AND (t_r.n = {n} OR t_r.review_state IN ('none', 'accepted')) "
            f"AND NOT {neutral} ORDER BY t_r.n DESC LIMIT 1)")


def text_revision_sql(record: str, n: str, *, service: bool = True) -> str:
    """SQL expression: the id of the revision that holds the text of the record — its current revision (number n),
    or, when a tag rename, a tidied layout (relabelled_sql) or the upgrade to 0029 (service_sql) wrote that one, the
    newest acting revision under it that they did not write; NULL when there is none. service=False — do not look
    through 0029. record and n are SQL expressions from code, never from a request. The caller passes the number of
    the current revision itself: a condition on a column does not reach inside the view atom_current (see
    profile.py)."""
    return _text_revision(record, n, "t_r.id", service)


def same_text_sql(record: str, n: str, other: str) -> str:
    """SQL condition: the revision n of the record holds the text of its revision other. A tag rename under either of
    them is not an edit of the text (text_revision_sql), and neither is that text put back word for word, as it was or
    with the new tag: an undo writes the former text as a new revision."""
    return (f"EXISTS (SELECT 1 FROM atom_revision s_r WHERE s_r.atom_id = {record} "
            f"AND s_r.content_hash = {_text_revision(record, n, 't_r.content_hash')} "
            f"AND (s_r.n = {other} OR s_r.review_state IN ('none', 'accepted')) "
            f"AND {text_revision_sql('s_r.atom_id', 's_r.n')} = {text_revision_sql(record, other)})")


def text_agent_sql(record: str, n: str) -> str:
    """SQL expression: the agent of the changeset that wrote the text revision (text_revision_sql), or NULL. Where
    Catalyst only took the words of a request out, the text is of the person who wrote the note: titles and typos go on
    there. text_revision_sql itself does not look through that: the words did change."""
    return _text_revision(record, n, "t_cs.agent", requested=True)


def text_changeset_sql(record: str, n: str) -> str:
    """SQL expression: the id of that changeset (text_agent_sql), for a caller that needs its person too, or NULL."""
    return _text_revision(record, n, "t_cs.id", requested=True)


def leaves_as_sql(record: str, n: str, payload: str) -> str:
    """SQL expression: the agent a record the server does not know leaves as, or NULL: who wrote its text
    (text_agent_sql). A server takes the basis «author» only from a person (check.level1, basis_author_model), and no
    program sets it here either: under a letter that Catalyst corrected, a kind he changed and a part he cut out of a
    note stands the word of a person, so the record leaves as theirs. So does a document card a person marked as right
    here (literature 5.7) before it went into the cloud crystal: only a person's request may bring that mark. The
    signature of both still says that a program wrote the text (text_signatures.role)."""
    def person(record: str, n: str) -> str:
        return ("(SELECT w_cs.agent FROM atom_revision w_r JOIN changeset w_cs ON w_cs.id = w_r.changeset_id "
                f"WHERE w_r.atom_id = {record} AND w_r.n <= {n} AND w_r.review_state IN ('none', 'accepted') "
                f"AND starts_with(w_cs.agent, 'person:') AND NOT {neutral_sql('w_cs', 'w_r.n')} "
                "ORDER BY w_r.n DESC LIMIT 1)")
    whole = (f"(SELECT {person('w_op.parent_atom', 'w_op.parent_revision')} FROM derived_part w_p "
             f"JOIN derived_op w_op ON w_op.id = w_p.op_id WHERE w_p.atom_id = {record})")
    marked = ("(SELECT m_s.agent FROM status_log m_s JOIN atom m_a ON m_a.id = m_s.record_id AND m_a.status = "
              f"'verified' WHERE m_s.record_id = {record} AND m_s.status = 'verified' "
              "AND starts_with(m_s.agent, 'person:') ORDER BY m_s.changed_at DESC, m_s.id DESC LIMIT 1)")
    return (f"coalesce(CASE WHEN {payload}->>'basis' = 'author' THEN coalesce({person(record, n)}, {whole}) END, "
            f"CASE WHEN {payload}->>'kind' = 'document' AND jsonb_typeof({payload}->'bib') = 'object' "
            f"THEN {marked} END, {text_agent_sql(record, n)})")


def text_head(conn: psycopg.Connection, record_id) -> tuple | None:
    """(revision id, number, agent) of the text revision of one record, or None (no current revision)."""
    current = conn.execute("SELECT n FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()
    if current is None:
        return None
    return conn.execute(
        "SELECT r.id, r.n, cs.agent FROM atom_revision r JOIN changeset cs ON cs.id = r.changeset_id "
        f"WHERE r.id = {text_revision_sql('%(id)s', '%(n)s')}", {"id": record_id, "n": current[0]}).fetchone()


def text_owner(conn: psycopg.Connection, record_id) -> str | None:
    """The agent whose text the record holds now; a tag rename is looked through (text_agent_sql). None — no current
    revision. Under the lock of the record no newer one appears."""
    row = conn.execute(f"SELECT coalesce({text_agent_sql('r.atom_id', 'r.n')}, c.agent) FROM atom_current r "
                       "JOIN changeset c ON c.id = r.changeset_id WHERE r.atom_id = %s", (record_id,)).fetchone()
    return None if row is None else row[0]


def is_persons(conn: psycopg.Connection, record_id, status: str) -> bool:
    """The text belongs to a person, or a person checked it: a program does not write into it and does not mark it in
    silence, it asks (check._decide, maintenance.tidy, review._apply)."""
    owner = text_owner(conn, record_id)
    return status == "verified" or owner is None or owner.startswith("person:")


def text_stands(conn: psycopg.Connection, record_id, n: int) -> bool:
    """Does the record still hold the text it had at its revision n (same_text_sql)."""
    return conn.execute(f"SELECT {same_text_sql('c.atom_id', 'c.n', '%(n)s')} FROM atom_current c "
                        "WHERE c.atom_id = %(id)s", {"id": record_id, "n": n}).fetchone() == (True,)


def origin_sql(table: str, record: str) -> str:
    """SQL expression: the original author (agent id) of the record whose id is the SQL expression record, or NULL
    when it is unknown. table — atom (entity is the deprecated name of the same table). Only revision 1 and its own changeset
    decide: a later edit, re-import or import_history row of another changeset never rewrites the author.

    1. The revision-1 changeset is marked amem.import/1 — the author that the import recorded for the record.
    2. An import before the mark (67ac07d and older) is known only by what server code wrote into the same
       changeset: an atom created there (n = 1) with provenance.origin_base (a former object had no provenance,
       so an object imported beside an atom is known by its atom), an import_history row of this record in this
       changeset, or a review item imported with details.origin_base. Then only that n = 1 history row of the
       same changeset names the author, and not when its payload carries origin_base itself (in the source base
       revision 1 was an import too, so its agent is an importer). Otherwise unknown. The changeset reason text
       decides nothing.
    3. A migration — unknown. 4. Otherwise the agent of the revision-1 changeset.
    An import report of a former object (before migration 0029) names it ent:<id>: both prefixes are read."""
    table = _table(table)
    history = ("(SELECT o_h.agent FROM import_history o_h WHERE "
               f"o_h.record_id = o_r1.{table}_id AND o_h.n = 1 AND o_h.changeset_id = o_cs.id "
               "AND NOT coalesce(o_h.payload->'provenance' ? 'origin_base', false) "
               "ORDER BY o_h.recorded_at LIMIT 1)")
    return (
        "(SELECT CASE "
        f"WHEN o_cs.report_format = '{IMPORT_REPORT}' "
        f"THEN coalesce(o_cs.check_report->'authors'->>('atm:' || o_r1.{table}_id::text), "
        f"o_cs.check_report->'authors'->>('ent:' || o_r1.{table}_id::text)) "
        f"WHEN {_legacy_import(table)} THEN {history} "
        "WHEN o_act.kind = 'migration' THEN NULL "
        f"ELSE o_cs.agent END {_revision_one(table, record)})")


def origin_person_sql(table: str, record: str) -> str:
    """SQL expression: the person uid (amemo.identity) of the original author of the record whose id is the SQL
    expression record, or NULL when it is unknown. Decided like origin_sql, by revision 1 and its own changeset: an
    amem.import/1 changeset — the person its report recorded for the record (author_persons); an import before the
    mark and a migration — unknown; otherwise the person of the revision-1 changeset."""
    table = _table(table)
    return (
        "(SELECT CASE "
        f"WHEN o_cs.report_format = '{IMPORT_REPORT}' "
        f"THEN (o_cs.check_report->'author_persons'->>('atm:' || o_r1.{table}_id::text))::uuid "
        f"WHEN {_legacy_import(table)} THEN NULL "
        "WHEN o_act.kind = 'migration' THEN NULL "
        f"ELSE o_cs.person END {_revision_one(table, record)})")


def _table(table: str) -> str:
    if table == "entity":
        table = "atom"
    if table not in _PREFIX:
        raise ValueError(f"unknown record target {table!r}")
    return table


def _legacy_import(table: str, *, cs="o_cs", revision="o_r1") -> str:
    """Condition «the revision-1 changeset is an import before the amem.import/1 mark» (origin_sql, point 2). The first
    part is worded as the index atom_revision_old_import (0082), the second as review_item_old_import (0105): only so
    are they answered from there."""
    return (f"{cs}.id IN (SELECT l_a.changeset_id FROM atom_revision l_a "
            "WHERE l_a.n = 1 AND l_a.payload->'provenance' ? 'origin_base') "
            f"OR {cs}.id IN (SELECT l_q.changeset_id FROM review_item l_q WHERE l_q.reason = 'imported' "
            "AND l_q.changeset_id IS NOT NULL AND l_q.details ? 'origin_base') "
            f"OR EXISTS (SELECT 1 FROM import_history l_h WHERE l_h.record_id = {revision}.{table}_id "
            f"AND l_h.changeset_id = {cs}.id)")


def keeper_sql(agent: str) -> str:
    """SQL condition: agent is Catalyst, at home or of a member of a server. The expression is written once, so it may
    be a query of its own; no agent — NULL."""
    return f"({agent} ~ '^{KEEPER_AGENT}([.]|$)')"


def _revision_one(table: str, record: str) -> str:
    """FROM of the origin expressions: revision 1 of the record, its changeset and the changeset's task."""
    return (f"FROM {table}_revision o_r1 JOIN changeset o_cs ON o_cs.id = o_r1.changeset_id "
            "LEFT JOIN activity o_act ON o_act.id = o_cs.activity "
            f"WHERE o_r1.{table}_id = {record} AND o_r1.n = 1")


def classify(origin: str | None, owner: str | None, *, role: str | None = None) -> str:
    """Class of a writer relative to the owner. A missing author is unknown, never guessed."""
    if not isinstance(origin, str) or not origin:
        return "unknown"
    if owner is not None and origin == owner:
        return "owner"
    if origin.startswith("model:"):
        is_keeper = role == "catalyst" if role is not None else \
            origin == KEEPER_AGENT or origin.startswith(KEEPER_THERE)
        return "keeper" if is_keeper else "agent"
    if origin.startswith("person:"):
        return "person"
    return "unknown"


def check_scope(value, name: str = "author") -> str:
    """The written form of an author filter: a word of SCOPES, or library, authors and names joined by commas in one
    order, so that agents,mine and mine,agents are one filter. value — None, a word, words with commas or a list of
    them; nothing and the four authors together — all. name — how the caller calls the filter, for the refusal."""
    parts = [value] if isinstance(value, str) else [] if value is None else value
    if not isinstance(parts, (list, tuple, set, frozenset)) or not all(isinstance(part, str) for part in parts):
        raise ValueError(f"{name} {value!r}: a word or a list of words is required")
    words = {word.strip() for part in parts for word in part.split(",")} - {""}
    for word in sorted(words):
        if word not in SCOPES and not WRITER.fullmatch(word):
            raise ValueError(f"{name} {word!r}: one of {', '.join(SCOPES)} or the id of a writer (person:…, model:…) "
                             "is required")
    if len(words) < 2:
        return next(iter(words), "all")
    if alone := words & {"all", "memory"}:
        raise ValueError(f"{name} {', '.join(sorted(words))}: {min(alone)} stands alone")
    if "ai" in words:
        words = words - {"ai"} | {"agents", "keeper"}
    library, names = words & {"library"}, sorted(words - set(SCOPES))
    if words >= set(AUTHORS):                   # every record has an author of one of the four
        return "library" if library else "all"
    return ",".join([*library, *(author for author in AUTHORS if author in words), *names])


def memory_sql(record: str, *, owner, active: bool, params: dict) -> str:
    """Only registered entries belong to memory, regardless of who wrote their current text."""
    if active:
        params["memory_owner"] = owner
        return (f"EXISTS (SELECT 1 FROM catalyst_memory_item cm WHERE cm.atom = {record} "
                "AND cm.owner = %(memory_owner)s AND NOT cm.forgotten)")
    return f"EXISTS (SELECT 1 FROM catalyst_memory_item cm WHERE cm.atom = {record})"


# the author (AUTHORS) of the text w: as AUTHOR_OF of classify. A specialist can write through the keeper account, so
# the account name decides only for an unsigned text, which has no role
_AUTHOR_SQL = ("CASE WHEN w.writer = %(author_owner)s::text THEN 'mine' WHEN left(w.writer, 6) = 'model:' THEN "
               f"CASE WHEN coalesce(w.role = 'catalyst', {keeper_sql('w.writer')}) THEN 'keeper' ELSE 'agents' END "
               "ELSE 'others' END")
# the program of the text w without the member its name carries on a server (identity.at_home): one choice in a filter
# a site has a dot of its own, in its address (oauth.agent_for)
PROGRAM_SQL = ("CASE WHEN starts_with(w.writer, 'model:cloud-') "
               "THEN substring(w.writer from '^(model:cloud-.*?-[0-9a-f]{4})[.][a-z]') "
               "WHEN starts_with(w.writer, 'model:') THEN substring(w.writer from '^(model:.*?)[.][a-z]') END")


def named_writer_sql(param: str) -> str:
    """Match the exact writer or the program across all members."""
    names = f"ANY(%({param})s::text[])"
    return f"w.writer = {names} OR {PROGRAM_SQL} = {names}"


def writers_sql(record: str, key: str, owner: str | None, params: dict) -> str:
    """The text of the record is by one of params[key]: a name, unknown, or a group of AUTHORS. A list without a group
    needs only the name of the writer."""
    from .catalyst import credits
    groups = [value for value in params[key] if value in AUTHORS]
    if not groups:
        return (f"(SELECT {named_writer_sql(key)} "
                f"FROM (SELECT coalesce({credits.writer_sql(record)}, 'unknown') AS writer OFFSET 0) w)")
    params |= {"author_owner": owner, f"{key}_groups": groups}
    return credits.text_sql(record, f"{_AUTHOR_SQL} = ANY(%({key}_groups)s::text[]) "
                                    f"OR (w.writer IS NULL AND 'unknown' = ANY(%({key})s::text[])) "
                                    f"OR coalesce({named_writer_sql(key)}, false)")


def scope_condition(conn, table: str, record: str, scope, owner: str | None,
                    conditions: list[str], params: dict) -> None:
    """Add the scope condition for the record expression record of table; all and None add nothing. Who wrote the
    text is worked out once for a record, however many authors are chosen."""
    words = check_scope(scope).split(",")
    if words == ["all"]:
        return
    if words == ["memory"]:
        conditions.append(memory_sql(record, owner=owner, active=True, params=params))
        return
    if "library" in words:
        conditions.append(f"NOT ({memory_sql(record, owner=owner, active=False, params=params)})")
        words.remove("library")
    if words == ["ai"]:
        words = ["agents", "keeper"]
    authors, names, chosen = [w for w in words if w in AUTHORS], [w for w in words if w not in AUTHORS], []
    if authors:
        params |= {"author_owner": owner, "author_who": authors}
        chosen.append(f"{_AUTHOR_SQL} = ANY(%(author_who)s::text[])")
    if names:
        params["author_names"] = names
        chosen.append(named_writer_sql("author_names"))
    if chosen:
        from .catalyst import credits
        conditions.append(credits.text_sql(record, " OR ".join(chosen)))


def origins(conn: psycopg.Connection, refs) -> dict[str, str | None]:
    """Original authors of records atm:/ent: by reference (keyed by the reference as given); a reference to a missing
    record is left out."""
    wanted = _wanted(refs)
    if not wanted:
        return {}
    rows = conn.execute(f"SELECT rec.id, {origin_sql('atom', 'rec.id')} FROM atom rec "
                        "WHERE rec.id = ANY(%(ids)s::uuid[])", {"ids": list(wanted)}).fetchall()
    return {ref: row[1] for row in rows for ref in wanted.get(str(row[0]), [])}


def origin_persons(conn: psycopg.Connection, refs) -> dict[str, dict | None]:
    """The person of the original author of records atm:/ent: by reference (keyed by the reference as given):
    {uid, name} or None — unknown; a reference to a missing record is left out. The name is this base's (a person
    known only from moved records keeps the name the bundle brought)."""
    wanted = _wanted(refs)
    if not wanted:
        return {}
    rows = conn.execute(f"SELECT rec.id, p.uid, p.name FROM atom rec LEFT JOIN person p "
                        f"ON p.uid = {origin_person_sql('atom', 'rec.id')} "
                        "WHERE rec.id = ANY(%(ids)s::uuid[])", {"ids": list(wanted)}).fetchall()
    return {ref: ({"uid": str(uid), "name": name} if uid is not None else None)
            for record_id, uid, name in rows for ref in wanted.get(str(record_id), [])}


def _wanted(refs) -> dict[str, list[str]]:
    wanted: dict[str, list[str]] = {}
    for ref in dict.fromkeys(refs):
        prefix, _, record_id = ref.partition(":")
        if prefix in _TARGET and record_id:
            wanted.setdefault(record_id.lower(), []).append(ref)
    return wanted


def classes(conn: psycopg.Connection, refs, owner: str | None) -> dict[str, str]:
    """Author classes of records by reference; a missing record — unknown."""
    refs = list(refs)
    from .catalyst import credits
    found = credits.current(conn, refs)
    return {ref: classify_credit(found.get(ref, {}), owner) for ref in refs}


def classify_credit(credit: dict, owner: str | None) -> str:
    return classify(credit.get("writer"), owner, role=credit.get("role"))
