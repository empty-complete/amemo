"""One durable queue job iterates bounded pages. Paid attempts keep the queue's original ledger."""

from uuid import UUID

from psycopg.types.json import Jsonb

from ... import verbatim, visibility
from .. import jobs, orchestrator, scope
from ..dispatch import Refused
from . import findings, incremental, passes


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
    incremental.dependencies(conn, report, selection)
    if mode == "incremental" and baseline:
        with registry.boundary(conn, owner, context):
            incremental.reuse(conn, report, baseline)


def authorized(conn, report, unit):
    # Every input to every specialist is a dependency, including neighbours the
    # reviewer ultimately chose not to cite in the prose.
    return conn.execute("SELECT " + visible_unit("%s::uuid", "%s::uuid"), (report, unit)).fetchone()[0]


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
        payload = verbatim.apply(payload, exact.get(rev))
        row = (str(crystal), str(rev), n, payload, at.isoformat())
        if not parts:
            for field in ("body", "summary_plain", "label"):
                slots = payload.get(field)
                if isinstance(slots, dict):
                    language = next(
                        (k for k in (lang, "en", "ru") if isinstance(slots.get(k), str) and slots[k]), None
                    )
                    if language:
                        parts = [
                            dict(field=field, language=language, start=0, end=min(320, len(slots[language])))
                        ]
                        break
        for p in parts:
            sources.append(orchestrator.excerpt(key, row, p["field"], p["language"], p["start"], p["end"]))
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
        *structural(conn, rid, atom, page),
        *findings.reviewed(result["value"]["findings"], page),
    ])


def structural(conn, rid, atom, page):
    """The deterministic pass of one page: pinned metadata, the person's own 'these are different' decisions."""
    ids = [o["atom"] for o in page["observations"]]
    items = {
        str(a): (str(c), meta)
        for a, c, meta in conn.execute(
            "SELECT atom,crystal,metadata FROM catalyst_snapshot_item WHERE report=%s AND atom=ANY(%s::uuid[])",
            (rid, ids),
        )
    }
    distinct = frozenset(
        frozenset((str(a), str(b)))
        for a, b in conn.execute(
            "SELECT a,b FROM distinct_pair WHERE withdrawn_at IS NULL AND a=ANY(%s::uuid[]) AND b=ANY(%s::uuid[])",
            (ids, ids),
        )
    )
    return findings.structural(atom, items, page["sources"], distinct)


def store(conn, rid, atom, values):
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
        keep_declined(conn, rid, topic, body)


def cited(body):
    return sorted({(s["atom"], s["revision"]) for s in body["evidence"]})


def keep_declined(conn, rid, topic, body):
    """A finding the person declined in the baseline stays declined when the same records at the same revisions
    give the same topic again."""
    for (prior,) in conn.execute(
        "SELECT f.body FROM catalyst_report r JOIN catalyst_report b ON b.id=r.baseline "
        "JOIN catalyst_finding f ON f.report=b.id AND f.topic=%s "
        "WHERE r.id=%s AND %s=ANY(b.declined) AND NOT %s=ANY(r.declined)",
        (topic, rid, topic, topic),
    ).fetchall():
        if cited(prior) == cited(body):
            conn.execute("UPDATE catalyst_report SET declined=array_append(declined,%s) WHERE id=%s", (topic, rid))
            return
