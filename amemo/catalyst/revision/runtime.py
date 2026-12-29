"""One durable queue job iterates bounded pages. Paid attempts keep the queue's original ledger."""

from uuid import UUID

from psycopg.types.json import Jsonb

from ... import verbatim, visibility
from .. import jobs, orchestrator, scope
from ..dispatch import Refused
from . import findings, incremental, passes

START = 320     # characters of a record a page reads when no fragment of it was chosen


def bind(conn, registry, owner, context, job):
    report = context["report"]
    row = conn.execute(
        "UPDATE catalyst_report SET job=%s WHERE id=%s AND owner=%s AND job IS NULL "
        "RETURNING selection,mode,baseline",
        (job, report, owner),
    ).fetchone()
    if not row:
        raise Refused("preview_consumed", 409)
    selection, mode, baseline = row
    # a record the Catalyst may not read now skips only itself: it is no neighbour of another record (one set)
    with registry.boundary(conn, owner, context):
        unreadable = unreadable_items(conn, report)
    incremental.dependencies(conn, report, selection, unreadable)
    # a full repeat continues a full revision that stopped before its last page; an incremental one takes an
    # unfinished incremental revision, or any unfinished one without a completed baseline, otherwise the baseline
    # (snapshot.unfinished)
    from .snapshot import unfinished
    resume = unfinished(conn, report)
    source = resume or (baseline if mode == "incremental" else None)
    if source:
        with registry.boundary(conn, owner, context):
            incremental.reuse(conn, report, source)
    # the checks without a model go first: their findings are stored before the first model call, so a revision
    # stopped early still names the duplicates and broken links of the pages it did not reach (0080: a finding
    # refers to its page of the snapshot, not to a reviewed unit)
    with registry.boundary(conn, owner, context):
        rest = [str(a) for (a,) in conn.execute(
            "SELECT i.atom FROM catalyst_snapshot_item i WHERE i.report=%s AND NOT (i.atom=ANY(%s::uuid[])) "
            "AND NOT EXISTS (SELECT FROM catalyst_revision_unit u WHERE u.report=i.report AND u.atom=i.atom) "
            "ORDER BY i.atom", (report, unreadable))]
        for unit, values in structural(conn, report, rest).items():
            store(conn, report, unit, values, carry=False)
        carry_declines(conn, report)
    conn.execute("UPDATE catalyst_report SET structural_first=true WHERE id=%s", (report,))


def unreadable_items(conn, report):
    """The snapshot records a page may not show now, read once: their pinned revision or document is hidden, or
    an excerpt of them does not pass the visibility check (it names a record the reader may not see). Each excerpt
    sits in a list of its own, so one check covers all of them."""
    rows = conn.execute(
        "SELECT i.atom::text,i.crystal,i.revision,r.n,r.payload,r.recorded_at,i.fragments,p.language,"
        + item_visible("i") + " FROM catalyst_snapshot_item i JOIN atom_revision r ON r.id=i.revision "
        "JOIN catalyst_report p ON p.id=i.report WHERE i.report=%s",
        (report,),
    ).fetchall()
    hidden = {r[0] for r in rows if not r[8]}
    exact = verbatim.load(conn, "atom", [r[2] for r in rows if r[8]])
    flat = []
    for aid, crystal, rev, n, payload, at, parts, lang, _ in (r for r in rows if r[8]):
        try:
            flat += [(aid, c) for c in excerpts(aid, crystal, rev, n, verbatim.apply(payload, exact.get(rev)), at,
                                               parts, lang)]
        except Refused:
            hidden.add(aid)
    if flat:
        kept = visibility.clean(conn, [[c] for _, c in flat])
        hidden |= {a for (a, c), k in zip(flat, kept, strict=True) if k != [c]}
    return sorted(hidden)


def authorized(conn, report, unit):
    # Every input to every specialist is a dependency, including neighbours the
    # reviewer ultimately chose not to cite in the prose.
    return conn.execute("SELECT " + visible_unit("%s::uuid", "%s::uuid"), (report, unit)).fetchone()[0]


def item_visible(item):
    """The pinned record of a snapshot item, as the reader may read it now (the same tests as visible_unit)."""
    return f"""EXISTS (
          SELECT FROM atom a JOIN atom_revision r ON r.id={item}.revision AND r.atom_id={item}.atom
          WHERE a.id={item}.atom AND a.crystal={item}.crystal
            AND EXISTS (SELECT FROM atom_current cur_rev WHERE cur_rev.atom_id={item}.atom)
            AND {visibility.sql("a")} AND {visibility.revision_sql("r")} AND NOT EXISTS (
              SELECT FROM jsonb_array_elements({item}.metadata->'documents') doc
              WHERE NOT {visibility.object_sql("(doc->>'object')::uuid", "(doc->>'edition')::int")}))"""


def visible_unit(report, unit, *, self_only=False):
    # The caller supplies SQL columns or placeholders, never request text.
    return f"""NOT EXISTS (
          SELECT FROM catalyst_report_dependency d JOIN catalyst_snapshot_item i
            ON i.report=d.report AND i.atom=d.input_id
          LEFT JOIN atom a ON a.id=i.atom AND a.crystal=i.crystal
          LEFT JOIN atom_revision r ON r.id=i.revision AND r.atom_id=i.atom
          WHERE d.report={report} AND d.unit={unit} {"AND d.input_id=d.unit" if self_only else ""} AND (a.id IS NULL OR r.id IS NULL OR
            NOT EXISTS (SELECT FROM atom_current cur_rev WHERE cur_rev.atom_id=i.atom) OR
            NOT {visibility.sql("a")} OR NOT {visibility.revision_sql("r")} OR EXISTS (
              SELECT FROM jsonb_array_elements(i.metadata->'documents') doc
              WHERE NOT {visibility.object_sql("(doc->>'object')::uuid", "(doc->>'edition')::int")})
          ))"""


def page_plan(conn, registry, row):
    rid = row["context"]["report"]
    # One tick skips at most 32 withdrawn units. Cursor and completed page commit together.
    with registry.boundary(conn, row["owner"], row["context"], row["snapshot"]["epoch"]):
        for _ in range(32):
            item = conn.execute(
                """
                SELECT i.atom,i.crystal FROM catalyst_snapshot_item i JOIN catalyst_report r ON r.id=i.report
                WHERE r.id=%s AND (r.cursor_atom IS NULL OR (i.crystal,i.atom)>(r.cursor_crystal,r.cursor_atom))
                  AND NOT EXISTS (SELECT FROM catalyst_revision_unit u WHERE u.report=i.report AND u.atom=i.atom)
                ORDER BY i.crystal,i.atom LIMIT 1
            """,
                (rid,),
            ).fetchone()
            if not item:
                finish(conn, row)
                return None
            atom, crystal = item
            if authorized(conn, rid, atom):
                prefix = str(atom) + "/"
                plan = {
                    prefix + k: {
                        **v,
                        "key": prefix + k,
                        "after": [prefix + p for p in v["after"]],
                        "independent_of": [prefix + p for p in v["independent_of"]],
                    }
                    for k, v in row["plan"].items()
                }
                review = plan[prefix + "reviewer"]
                if conn.execute(
                    "SELECT 1 FROM catalyst_step WHERE job=%s AND step=%s AND status='completed' "
                    "AND result->>'partial'='true'",
                    (row["id"], review["key"]),
                ).fetchone():
                    retry = prefix + "recheck"
                    plan[retry] = {**review, "key": retry, "after": [*review["after"], review["key"]]}
                return plan
            if conn.execute(
                "SELECT 1 FROM catalyst_step WHERE job=%s AND split_part(step,'/',1)=%s AND status='running'",
                (row["id"], str(atom)),
            ).fetchone():
                return None
            commit_unit(conn, rid, atom, crystal, "skipped", [], "source_unavailable")
    return None


def open_steps(conn, row):
    """The steps of the plan that still have to run: all of them while more than one page is left; on the last page
    without those whose answer is stored (its review stays: a second look can follow it)."""
    left = conn.execute(
        "SELECT i.atom::text FROM catalyst_snapshot_item i WHERE i.report=%s AND NOT EXISTS "
        "(SELECT FROM catalyst_revision_unit u WHERE u.report=i.report AND u.atom=i.atom) LIMIT 2",
        (row["context"]["report"],),
    ).fetchall()
    if not left:
        return set()
    answered = set()
    if len(left) == 1:
        answered = {name for (name,) in conn.execute(
            "SELECT split_part(step,'/',2) FROM catalyst_step WHERE job=%s AND split_part(step,'/',1)=%s "
            "AND (status='completed' OR response IS NOT NULL)", (row["id"], left[0][0]))}
    return set(row["plan"]) - (answered - {"reviewer"})


def commit_unit(conn, report, atom, crystal, state, checks, reason=None):
    conn.execute(
        "INSERT INTO catalyst_revision_unit(report,atom,outcome,reason,checks) VALUES (%s,%s,%s,%s,%s)",
        (report, atom, state, reason, list(checks)),
    )
    conn.execute(
        "UPDATE catalyst_report SET cursor_crystal=%s,cursor_atom=%s WHERE id=%s", (crystal, atom, report)
    )


def skip_page(conn, ticket, reason):
    row = ticket["row"]
    rid = row["context"]["report"]
    atom = ticket["spec"]["key"].split("/")[0]
    (crystal,) = conn.execute(
        "SELECT crystal FROM catalyst_snapshot_item WHERE report=%s AND atom=%s", (rid, atom)
    ).fetchone()
    commit_unit(conn, rid, atom, crystal, "skipped", [], reason)
    jobs.change(conn, row["id"], "running")


def finish(conn, row):
    rid = row["context"]["report"]
    partial = conn.execute(
        "SELECT 1 FROM catalyst_revision_unit WHERE report=%s AND outcome IN ('uncertain','skipped') LIMIT 1",
        (rid,),
    ).fetchone()
    conn.execute("UPDATE catalyst_report SET finished_at=clock_timestamp() WHERE id=%s", (rid,))
    jobs.change(conn, row["id"], "partial" if partial else "completed")


def read_inputs(connect, ticket):
    row = ticket["row"]
    with connect() as conn, conn.transaction():
        conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        principal = row["owner"].partition("/")[2]
        policy, epoch = scope.policy_for(conn, principal)
        selected = row["context"]["scope"]
        granted = {UUID(c) for c in selected["crystals"]}
        if epoch != row["snapshot"]["epoch"] or scope.effective(policy, policy, granted) != granted:
            raise Refused("scope_changed", 403)
        with visibility.using(granted, atoms=selected["atoms"]):
            return inputs(conn, row["context"]["report"], ticket["spec"]["key"].split("/")[0])


def excerpts(key, crystal, rev, n, payload, at, parts, lang):
    """The exact excerpts a page shows of one record: the chosen fragments, or the first START characters of its text
    (orchestrator.whole). Two fields share them, a short one leaves its rest to the other."""
    row = (str(crystal), str(rev), n, payload, at.isoformat())
    if not parts:
        parts = orchestrator.whole(key, row, lang)
        size = sum(p["end"] for p in parts)
        parts = [{**p, "end": min(p["end"], max(START // len(parts), START - size + p["end"]))} for p in parts]
    return [orchestrator.excerpt(key, row, p["field"], p["language"], p["start"], p["end"]) for p in parts]


def inputs(conn, report, atom):
    if not authorized(conn, report, atom):
        raise Refused("scope_changed", 403)
    rows = conn.execute(
        """
        SELECT i.atom,i.crystal,i.revision,r.n,r.payload,r.recorded_at,i.metadata,i.fragments,
               p.language,i.schema_id,i.generation
        FROM catalyst_report_dependency d JOIN catalyst_snapshot_item i ON i.report=d.report AND i.atom=d.input_id
        JOIN atom_revision r ON r.id=i.revision JOIN catalyst_report p ON p.id=i.report
        WHERE d.report=%s AND d.unit=%s ORDER BY (i.atom=d.unit) DESC,i.atom
    """,
        (report, atom),
    ).fetchall()
    exact = verbatim.load(conn, "atom", [r[2] for r in rows])
    sources, observations = [], []
    atoms = {str(r[0]) for r in rows}
    for aid, crystal, rev, n, payload, at, meta, parts, lang, schema, generation in rows:
        key = str(aid)
        sources += excerpts(key, crystal, rev, n, verbatim.apply(payload, exact.get(rev)), at, parts, lang)
        observations.append(
            {
                "atom": key,
                "recorded_at": at.isoformat(),
                "schema": schema,
                "generation": generation,
                **{k: v for k, v in meta.items() if k not in ("edges", "documents", "body_key", "link_crystals")},
                "duplicate_body": bool(
                    meta.get("body_key") and sum(r[6].get("body_key") == meta["body_key"] for r in rows) > 1
                ),
                "edges": [e for e in meta.get("edges", []) if {e["src"], e["dst"]} <= atoms][:8],
                "documents": [
                    {k: v for k, v in doc.items() if k != "latest"} for doc in meta.get("documents", [])[:4]
                ],
            }
        )
    if not sources or visibility.clean(conn, {"sources": sources}) != {"sources": sources}:
        raise Refused("source_unavailable", 403)
    return {"anchor": atom, "language": lang, "sources": sources, "observations": observations}


def fence(conn, registry, ticket):
    row = ticket["row"]
    atom = ticket["spec"]["key"].split("/")[0]
    with registry.boundary(conn, row["owner"], row["context"], row["snapshot"]["epoch"]):
        if not authorized(conn, row["context"]["report"], atom):
            raise Refused("scope_changed", 403)


def publish(conn, ticket, result, page):
    if ticket["spec"]["kind"] != "revision_reviewer":
        return
    row, atom = ticket["row"], page["anchor"]
    rid = row["context"]["report"]
    (crystal,) = conn.execute(
        "SELECT crystal FROM catalyst_snapshot_item WHERE report=%s AND atom=%s", (rid, atom)
    ).fetchone()
    if result["partial"] and ticket["spec"]["key"].endswith("/reviewer"):
        return
    state = "uncertain" if result["partial"] else "reviewed"
    commit_unit(conn, rid, atom, crystal, state, passes.CHECKS)
    store(conn, rid, atom, [
        *structural(conn, rid, [atom]).get(atom, []),
        *findings.reviewed(result["value"]["findings"], page),
    ])


def structural(conn, rid, units):
    """The deterministic pass of many pages at once (it reads no model): each unit's page, the group of records with
    the same text anywhere in the snapshot, their excerpts, and the person's own 'these are different' decisions,
    in a few queries whose rows grow with the number of records. Returns unit → findings."""
    if not units:
        return {}
    pages = {}
    for unit, atom in conn.execute(
        "SELECT unit::text,input_id::text FROM catalyst_report_dependency WHERE report=%s AND unit=ANY(%s::uuid[])",
        (rid, list(units)),
    ):
        pages.setdefault(unit, set()).add(atom)
    # every group of the same text that one of the units belongs to, once
    keys = [k for (k,) in conn.execute(
        "SELECT DISTINCT metadata->>'body_key' FROM catalyst_snapshot_item WHERE report=%s AND atom=ANY(%s::uuid[]) "
        "AND metadata ? 'body_key'", (rid, list(units)))]
    members = membership(conn, rid, keys)
    belongs = {key: set(kept) for key, kept in members.items()}
    wanted = sorted({*units, *(a for p in pages.values() for a in p),
                     *(a for g in members.values() for a in g[:findings.CITED])})
    items, cites = {}, {}

    def load(ids):
        rows = conn.execute(
            "SELECT i.atom,i.crystal,i.revision,r.n,r.payload,r.recorded_at,i.metadata,i.fragments,p.language "
            "FROM catalyst_snapshot_item i JOIN atom_revision r ON r.id=i.revision "
            "JOIN catalyst_report p ON p.id=i.report WHERE i.report=%s AND i.atom=ANY(%s::uuid[])",
            (rid, ids),
        ).fetchall()
        exact = verbatim.load(conn, "atom", [r[2] for r in rows])
        for aid, crystal, rev, n, payload, at, meta, parts, lang in rows:
            items[str(aid)] = (str(crystal), meta)
            try:
                cites[str(aid)] = excerpts(str(aid), crystal, rev, n, verbatim.apply(payload, exact.get(rev)), at,
                                           parts, lang)
            except Refused:
                cites[str(aid)] = []

    def broken(unit):
        """The far ends of the unit's invalid links: the topic names them, so evidence and about cite them."""
        edges = items.get(unit, (None, {}))[1].get("edges", [])
        return {e["dst"] if e["src"] == unit else e["src"] for e in edges if not e.get("valid", True)}

    load(wanted)
    load(sorted({a for unit in units for a in broken(unit)} - items.keys()))
    # one check of every excerpt: a unit that cites a record the reader may no longer see is skipped. Each excerpt
    # sits in a list of its own, so a foreign one leaves an empty list in its place instead of a refusal
    hidden, checked, tried = set(), set(), set()
    while True:
        flat = [(a, c) for a, cs in cites.items() if a not in checked for c in cs]
        checked |= cites.keys()
        if flat:
            seen = visibility.clean(conn, [[c] for _, c in flat])
            hidden |= {a for (a, c), kept in zip(flat, seen, strict=True) if kept != [c]}
        # a hidden cited member gives its place to the next one: load and check those too
        more = sorted({a for g in members.values() for a in [x for x in g if x not in hidden][:findings.CITED]}
                      - items.keys() - tried)
        if not more:
            break
        tried |= set(more)
        load(more)
    out = {}
    for unit in units:
        key = items.get(unit, (None, {}))[1].get("body_key")
        # the unit and the ends of its invalid links are named by its findings: one of them hidden skips the unit.
        # A hidden neighbour on the page or a hidden member of the group only drops out: the rest stays.
        if {unit, *broken(unit)} & hidden:
            continue
        group = [a for a in members[key] if a not in hidden] if unit in belongs.get(key, ()) else []
        group = group if len(group) >= 2 else []
        near = {unit, *(a for a in pages.get(unit, ()) if a not in hidden), *group[:findings.CITED], *broken(unit)}
        page = {a: items[a] for a in near if a in items}
        sources = [c for a in sorted(near) for c in cites.get(a, [])]
        out[unit] = findings.structural(unit, page, sources, members=group)
    return out


def membership(conn, rid, keys, *, visible=False):
    """The members of each group of the same text, read for all keys in one statement: snapshot records with the
    text that are not retired (and, with visible, that the reader may see now) and that have at least one other
    member nobody marked as a different thing. Only groups of two or more. key → sorted atoms."""
    keys = sorted({k for k in keys if k})
    if not keys:
        return {}
    seen = (" JOIN atom a ON a.id=i.atom AND " + visibility.sql("a")) if visible else ""
    groups = {}
    for key, atom, status in conn.execute(
        "SELECT i.metadata->>'body_key',i.atom::text,i.metadata->>'status' FROM catalyst_snapshot_item i" + seen
        + " WHERE i.report=%s AND i.metadata->>'body_key'=ANY(%s) ORDER BY 1,2",
        (rid, keys),
    ):
        if status not in findings.RETIRED:
            groups.setdefault(key, []).append(atom)
    groups = {k: g for k, g in groups.items() if len(g) > 1}
    everyone = [a for g in groups.values() for a in g]
    apart = {}
    for a, b in conn.execute(
        "SELECT a::text,b::text FROM distinct_pair WHERE withdrawn_at IS NULL AND a=ANY(%s::uuid[]) "
        "AND b=ANY(%s::uuid[])", (everyone, everyone),
    ):
        apart.setdefault(a, set()).add(b)
        apart.setdefault(b, set()).add(a)
    members = {}
    for key, group in groups.items():
        whole = set(group)
        kept = [a for a in group if len(group) - 1 - len(apart.get(a, set()) & whole) > 0]
        if len(kept) >= 2:
            members[key] = kept
    return members


def groups(conn, rid, keys):
    """Duplicates as the reader may see them now: key → (excerpts of the first members, links between the records
    shown, the number of members). A key with fewer than two members is absent."""
    members = membership(conn, rid, keys, visible=True)
    shown = sorted({a for g in members.values() for a in g[:findings.CITED]})
    rows = conn.execute(
        "SELECT i.atom::text,i.crystal,i.revision,r.n,r.payload,r.recorded_at,i.fragments,p.language "
        "FROM catalyst_snapshot_item i JOIN atom_revision r ON r.id=i.revision "
        "JOIN catalyst_report p ON p.id=i.report WHERE i.report=%s AND i.atom=ANY(%s::uuid[])",
        (rid, shown),
    ).fetchall() if shown else []
    exact = verbatim.load(conn, "atom", [r[2] for r in rows])
    cites = {}
    for aid, crystal, rev, n, payload, at, parts, lang in rows:
        try:
            cites[aid] = excerpts(aid, crystal, rev, n, verbatim.apply(payload, exact.get(rev)), at, parts, lang)[:1]
        except Refused:
            cites[aid] = []
    links = conn.execute(
        "SELECT DISTINCT e->>'src',e->>'dst',e->>'rel' FROM catalyst_snapshot_item i "
        "CROSS JOIN LATERAL jsonb_array_elements(i.metadata->'edges') e WHERE i.report=%s "
        "AND i.atom=ANY(%s::uuid[]) AND e->>'src'=ANY(%s) AND e->>'dst'=ANY(%s) ORDER BY 1,2,3",
        (rid, shown, shown, shown),
    ).fetchall() if shown else []
    out = {}
    for key, group in members.items():
        first = set(group[:findings.CITED])
        out[key] = ([c for a in group[:findings.CITED] for c in cites.get(a, [])],
                    [dict(src=a, dst=b, rel=r) for a, b, r in links if a in first and b in first], len(group))
    return out


def store(conn, rid, atom, values, *, carry=True):
    # a decline is carried only for a topic this report meets for the first time: a finding the person opened
    # again during the run is not folded again by the next page that names it
    known = {t for (t,) in conn.execute("SELECT DISTINCT topic FROM catalyst_finding WHERE report=%s AND topic=ANY(%s)",
                                         (rid, [topic for topic, _ in values]))} if values else set()
    for topic, body in values:
        ids = sorted({s["atom"] for s in body["evidence"]})
        body["edges"] = [
            dict(src=src, dst=dst, rel=rel)
            for src, dst, rel in conn.execute(
                "SELECT DISTINCT e->>'src',e->>'dst',e->>'rel' FROM catalyst_snapshot_item i "
                "CROSS JOIN LATERAL jsonb_array_elements(i.metadata->'edges') e WHERE i.report=%s "
                "AND i.atom=ANY(%s::uuid[]) AND e->>'src'=ANY(%s) AND e->>'dst'=ANY(%s) ORDER BY 1,2,3",
                (rid, ids, ids, ids),
            )
        ]
        conn.execute(
            "INSERT INTO catalyst_finding VALUES (%s,%s,%s,%s) ON CONFLICT DO NOTHING",
            (rid, atom, topic, Jsonb(body)),
        )
    first = [topic for topic, _ in values if topic not in known]
    if carry and first:
        carry_declines(conn, rid, first)


def carry_declines(conn, rid, topics=None):
    """A finding the person declined stays declined while the same records at the same revisions give the same
    topic: the decline is read from the latest earlier report of the same owner and scope that has the topic,
    whatever its state, method or connections."""
    conn.execute(
        """
        UPDATE catalyst_report r SET declined=ARRAY(SELECT DISTINCT t FROM unnest(r.declined || ARRAY(
          SELECT f.topic FROM (SELECT DISTINCT ON (topic) topic,body FROM catalyst_finding
                               WHERE report=r.id AND (%s::text[] IS NULL OR topic=ANY(%s::text[]))) f
          CROSS JOIN LATERAL (
            SELECT b.declined,pf.body FROM catalyst_report b JOIN catalyst_finding pf ON pf.report=b.id
              AND pf.topic=f.topic
            WHERE b.owner=r.owner AND b.scope_key=r.scope_key AND b.id<>r.id AND b.created_at<=r.created_at
            ORDER BY b.created_at DESC,b.id DESC LIMIT 1) prior
          WHERE f.topic=ANY(prior.declined)
            AND (SELECT array_agg(DISTINCT (e->>'atom')||'@'||(e->>'revision') ORDER BY (e->>'atom')||'@'||(e->>'revision'))
                 FROM jsonb_array_elements(coalesce(f.body->'about',f.body->'evidence')) e)
              = (SELECT array_agg(DISTINCT (e->>'atom')||'@'||(e->>'revision') ORDER BY (e->>'atom')||'@'||(e->>'revision'))
                 FROM jsonb_array_elements(coalesce(prior.body->'about',prior.body->'evidence')) e))) t)
        WHERE r.id=%s
        """,
        (topics, topics, rid),
    )
