"""Owner-only projections. Redact both sides of comparisons before computing counts or changes."""

from uuid import UUID

from psycopg.types.json import Jsonb

from ... import cloud_scope, visibility
from .. import jobs, scope
from ..dispatch import Refused
from . import runtime, snapshot
from .scope import report_id


# A finding is marked when a document pinned for its own evidence atoms (its unit when it has no evidence) got an
# edition after the report was pinned, newer than the newest it saw then, and the reader's newest edition differs in
# content from the edition the finding read. Computed on every read: editions from the documents folder, sync or the
# Documents panel all count, also for findings published later. A repeated revision pins the new 'latest' and is not
# marked until a further edition arrives; putting the old file back clears the mark.
def _document_changed():
    return f"""EXISTS (
    SELECT FROM catalyst_snapshot_item own CROSS JOIN LATERAL jsonb_array_elements(own.metadata->'documents') doc
    CROSS JOIN LATERAL (SELECT ov.n,ov.digest FROM object_version ov WHERE ov.object_id=(doc->>'object')::uuid
                        AND {visibility.object_sql("ov.object_id")} ORDER BY ov.n DESC LIMIT 1) newest
    WHERE own.report=f.report AND (own.atom IN (SELECT (e->>'atom')::uuid FROM jsonb_array_elements(f.body->'evidence') e)
          OR (jsonb_array_length(coalesce(f.body->'evidence','[]'))=0 AND own.atom=f.unit))
      AND (doc->>'latest')::int < newest.n AND newest.digest IS DISTINCT FROM doc->>'digest')"""


def compare(previous, present, checked_resolution):
    if present:
        if checked_resolution and previous:
            return "resolved"
        return ("persistent" if previous == present else "changed") if previous else "new"
    return ("resolved" if checked_resolution else "unverified") if previous else "absent"


def projection(conn, owner, report, *, detail=True):
    header = conn.execute(
        "SELECT r.selection,r.created_at,r.finished_at,r.mode,r.method,r.scope_key,j.id,j.state,"
        "j.version,j.proposal,j.ended,j.switch,j.offered,j.held,r.declined,r.structural_first FROM catalyst_report r "
        "JOIN catalyst_job j ON j.id=r.job "
        "WHERE r.id=%s AND r.owner=%s",
        (report, owner),
    ).fetchone()
    if not header:
        raise Refused("not_found", 404)
    (selected, created, finished, mode, method, key, job, state, version, proposal, ended, switch, offered, held,
     declined, first) = header
    granted = frozenset(UUID(c) for c in selected["crystals"])
    with scope.operation(
        conn,
        owner.partition("/")[2],
        selection=scope.Selection(
            granted, None if selected["atoms"] is None else frozenset(UUID(a) for a in selected["atoms"])
        ),
    ):
        predicate = runtime.visible_unit("item.report", "item.atom")
        rows = conn.execute(
            f"""
            WITH items AS MATERIALIZED (SELECT item.atom,u.outcome,u.checks,u.reason,{predicate} AS reviewed_visible
                FROM catalyst_snapshot_item item
                LEFT JOIN catalyst_revision_unit u ON u.report=item.report AND u.atom=item.atom
                WHERE item.report=%s AND {runtime.visible_unit("item.report","item.atom",self_only=True)}),
            allowed AS (SELECT atom, reviewed_visible, CASE WHEN reviewed_visible THEN outcome END outcome,
                CASE WHEN reviewed_visible THEN checks END checks, CASE WHEN reviewed_visible THEN reason END reason FROM items)
            SELECT count(*), count(*) FILTER(WHERE CASE WHEN %s THEN outcome IS DISTINCT FROM 'skipped'
                   OR reason IS DISTINCT FROM 'source_unavailable' ELSE outcome IN ('reviewed','uncertain','reused') END),
               count(*) FILTER(WHERE outcome='reused'), count(*) FILTER(WHERE outcome='skipped'),
               count(*) FILTER(WHERE outcome='uncertain'), count(*) FILTER(WHERE outcome IS NULL),
               (SELECT count(DISTINCT d.input_id) FROM allowed a JOIN catalyst_report_dependency d ON
                d.report=%s AND d.unit=a.atom WHERE a.reviewed_visible AND EXISTS (SELECT FROM catalyst_step s WHERE s.job=%s
                AND split_part(s.step,'/',1)=a.atom::text AND s.dispatched AND s.response IS NOT NULL)),
               coalesce(sum(cardinality(checks)),0),
               (SELECT coalesce(jsonb_object_agg(reason,n),'{{}}') FROM (
                    SELECT reason,count(*) n FROM allowed WHERE reason IS NOT NULL GROUP BY reason
                ) reasons)
            FROM allowed
        """,
            (report, first, report, job),
        ).fetchone()
        total, structural, reused, skipped, uncertain, pending, read, checks, reasons = rows
        if not total:
            raise Refused("not_found", 404)
        if state in ("completed", "partial") or (state in ("cancelled", "failed") and (checks or read)):
            state = "partial" if skipped or uncertain or pending else "completed"
        summary = {
            "id": str(report),
            "created": created.isoformat(),
            "finished": finished.isoformat() if finished else None,
            "mode": mode,
            "state": state,
            # what the revision waits for (the subscription, a retry of its own, amemo's runs) and why it closed
            "waiting": proposal.get("waiting") if proposal and state == "waiting_budget" else None,
            "cause": proposal.get("switch") if proposal and state == "waiting_budget" else None,
            "ended": ended,
            "skip_reasons": reasons,
            "coverage": {
                "atoms": total,
                # pages whose pinned metadata went through the deterministic pass (findings.structural): since 0080
                # every page but one a model may not read goes through it at the start (structural_first)
                "structural": structural,
                "model": read,
                "reused": reused,
                "skipped": skipped,
                "pending": pending,
                "uncertain": uncertain,
                "completed_checks": checks,
            },
        }
        if not detail:
            return summary
        rows = conn.execute(
            f"""
            SELECT DISTINCT ON (f.topic) f.topic,f.body,{_document_changed()} FROM catalyst_finding f
            JOIN catalyst_snapshot_item item ON item.report=f.report AND item.atom=f.unit
            WHERE item.report=%s AND CASE WHEN coalesce((f.body->>'structural')::boolean,false)
              -- a structural finding reads no page: only its unit is checked here, the records it cites by
              -- runtime.groups() and visibility.clean() below (a hidden end of an invalid link drops it there)
              THEN {runtime.visible_unit("item.report", "item.atom", self_only=True)} ELSE {predicate} END
            ORDER BY f.topic,f.unit
            """,
            (report,),
        )
        rows = rows.fetchall()
        # a member that is hidden now leaves its group, it does not hide the finding (only fewer than two do)
        live = runtime.groups(conn, report, [b.get("body_key") for _, b, _ in rows if b.get("kind") == "duplicate"])
        values = []
        for topic, body, changed in rows:
            if body.get("kind") == "duplicate" and body.get("body_key"):
                if body["body_key"] not in live:
                    continue
                cited, links, count = live[body["body_key"]]
                body = {**body, "evidence": cited, "edges": links, "members": count}
            # what a decline holds for and the text key stay inside; a duplicate's members were checked above
            shown = {k: v for k, v in body.items() if k not in ("about", "body_key")}
            try:
                if visibility.clean(conn, checked := shown if "body_key" in body else body) == checked:
                    values.append({"topic": topic, **shown, "declined": topic in declined,
                                   "document_changed": changed})
            except cloud_scope.OutsideGrant:
                continue
        if proposal:
            proposal = {**proposal, "step": proposal["step"].rsplit("/", 1)[-1]}
        independent = _independent(conn, report, job)
        # Why the revision stopped before its last page: the last attempt of a step that failed and was never
        # repeated, on a page that was not skipped, and only while pages are still pending.
        stopped = pending and conn.execute(
            "SELECT s.reason FROM catalyst_step s WHERE s.job=%s AND s.status='failed' AND s.reason IS NOT NULL "
            "AND NOT EXISTS (SELECT FROM catalyst_step l WHERE l.job=s.job AND l.step=s.step AND l.attempt>s.attempt) "
            "AND NOT EXISTS (SELECT FROM catalyst_revision_unit u WHERE u.report=%s "
            "AND u.atom::text=split_part(s.step,'/',1) AND u.outcome='skipped') "
            "ORDER BY s.attempt_id DESC LIMIT 1", (job, report)).fetchone()
        return {
            **summary,
            "independent": independent,
            "stopped": stopped[0] if stopped and state in ("partial", "failed") else None,
            "method": method,
            "findings": values,
            "scope_key": key,
            "job": {"id": str(job), "state": state, "version": version, "proposal": proposal, "steps": [],
                    "switch": switch, "offered": offered, "ended": ended, "held": lost(state, proposal) or held,
                    "session": _live()},
        }


def lost(state, proposal):
    """The steps of a check stay inside, so the job itself says that the answer of a paid one did not come: nothing
    else asks the person without a question."""
    return "unconfirmed_dispatch" if state == "waiting_user" and not proposal else None


def _live():
    from .. import recovery  # recovery imports jobs; read the session only when a report is projected
    return recovery.live()


def history(conn, owner):
    items = []
    for (rid,) in conn.execute(
        "SELECT id FROM catalyst_report WHERE owner=%s AND job IS NOT NULL ORDER BY created_at DESC,id DESC",
        (owner,),
    ).fetchall():
        try:
            items.append(projection(conn, owner, rid, detail=False))
        except Refused as exc:
            if exc.status != 404:
                raise
    return {"reports": items}


def _independent(conn, report, job):
    """False when a reviewer of this report ran on the same model as the steps it checked (a separate run, not an
    independent review), or when the pages it reused carried that note (kept with the report: the earlier report
    may be deleted)."""
    if conn.execute("SELECT 1 FROM catalyst_step WHERE job=%s AND status='completed' "
                    "AND result->>'independent'='false' LIMIT 1", (job,)).fetchone():
        return False
    return not conn.execute("SELECT reused_same_model FROM catalyst_report WHERE id=%s", (report,)).fetchone()[0]


def read(conn, owner, report, against=None):
    value = projection(conn, owner, report)
    key = value.pop("scope_key")
    if against is not None:
        base = projection(conn, owner, against)
        if base["scope_key"] != key or base["method"] != value["method"]:
            raise Refused("incompatible_reports", 409)
        # a decline folds a finding in one report; it does not change the finding itself
        previous = {f["topic"]: {k: v for k, v in f.items() if k != "declined"} for f in base["findings"]}
        present = {f["topic"]: {k: v for k, v in f.items() if k != "declined"} for f in value["findings"]}
        shown = {f["topic"]: f for f in [*base["findings"], *value["findings"]]}
        value["comparison"] = [
            {
                "topic": t,
                "finding": shown[t],
                "change": compare(
                    previous.get(t),
                    present.get(t),
                    bool(
                        present.get(t)
                        and present[t]["status"] == "resolved"
                        and not present[t]["unverified"]
                        and present[t]["kind"] == "missing_primary"
                        and present[t]["primary_count"] > 0
                    )
                    or (t not in present and _rechecked(conn, report, against, t, previous[t])),
                ),
            }
            for t in sorted(previous.keys() | present.keys())
        ]
    return value


def _rechecked(conn, report, base, topic, finding):
    """A topic that vanished is resolved only when this report did not find it at all (hidden findings count as
    found) and looked again at every page where it was found.

    A model finding needs each such page reviewed again with every check (not reused, skipped or uncertain) and a
    changed cited record: a model may name the same problem in other words. A structural finding reads only the
    pinned metadata and its topic names only its records: each such page went through the structural pass again
    and its records are still in the snapshot, so its cause is gone."""
    atoms = sorted({s["atom"] for s in finding["evidence"]})
    if not atoms:
        return False
    structural = bool(finding.get("structural"))
    passed = ["reviewed", "reused"] if structural else ["reviewed"]
    return bool(conn.execute(
        """
        SELECT EXISTS (SELECT FROM catalyst_finding WHERE report=%s AND topic=%s)
           AND NOT EXISTS (SELECT FROM catalyst_finding f WHERE f.report=%s AND f.topic=%s AND NOT EXISTS (
                 SELECT FROM catalyst_revision_unit u WHERE u.report=%s AND u.atom=f.unit AND u.outcome=ANY(%s)))
           AND NOT EXISTS (SELECT FROM catalyst_finding WHERE report=%s AND topic=%s)
           AND CASE WHEN %s THEN
                 (SELECT count(*) FROM catalyst_snapshot_item WHERE report=%s AND atom=ANY(%s::uuid[])) = %s
               ELSE EXISTS (SELECT FROM catalyst_snapshot_item n JOIN catalyst_snapshot_item o
                  ON o.report=%s AND o.atom=n.atom
                  WHERE n.report=%s AND n.atom=ANY(%s::uuid[]) AND n.input_hash<>o.input_hash) END
        """,
        (base, topic, base, topic, report, passed, report, topic, structural, report, atoms, len(atoms),
         base, report, atoms),
    ).fetchone()[0])


def selected_finding(conn, owner, report, topic):
    """Resolve the same reviewed evidence for both 07's offer and its decision."""
    report = report_id(str(report))
    if not isinstance(topic, str) or len(topic) != 64:
        raise Refused("finding_unavailable", 404)
    with conn.transaction():
        row = conn.execute(
            "SELECT selection FROM catalyst_report WHERE id=%s AND owner=%s AND job IS NOT NULL FOR SHARE",
            (report, owner),
        ).fetchone()
        if not row:
            raise Refused("finding_unavailable", 404)
        chosen = row[0]
        atoms = None if chosen["atoms"] is None else frozenset(UUID(a) for a in chosen["atoms"])
        selection = scope.Selection(frozenset(UUID(c) for c in chosen["crystals"]), atoms)
        with scope.operation(conn, owner.partition("/")[2], selection=selection) as epoch:
            conn.execute(
                "SELECT epoch FROM catalyst_policy_epoch WHERE owner=%s FOR SHARE", (owner.partition("/")[2],)
            )
            slices = {
                str(a): p
                for a, p in conn.execute(
                    "SELECT atom,fragments FROM catalyst_snapshot_item WHERE report=%s AND fragments<>'[]'",
                    (report,),
                )
            }
            row = conn.execute(
                "WITH current_inputs AS (" + snapshot.metadata_sql(snapshot.readable(conn, owner)) + ") "
                "SELECT f.unit,f.body FROM catalyst_finding f WHERE f.report=%s AND f.topic=%s AND "
                + runtime.visible_unit("f.report", "f.unit")
                + " AND NOT EXISTS (SELECT FROM catalyst_report_dependency dep "
                "LEFT JOIN current_inputs live ON live.atom=dep.input_id WHERE dep.report=f.report AND dep.unit=f.unit "
                "AND dep.version IS DISTINCT FROM live.input_hash) "
                # link_crystals is outside input_hash: a placement also needs the same links per crystal as pinned
                "AND NOT (f.body->>'kind'='placement' AND EXISTS (SELECT FROM catalyst_snapshot_item pin "
                "LEFT JOIN current_inputs live ON live.atom=pin.atom WHERE pin.report=f.report AND pin.atom=f.unit "
                "AND pin.metadata->'link_crystals' IS DISTINCT FROM live.meta->'link_crystals')) "
                "ORDER BY f.unit LIMIT 1",
                (Jsonb(slices), Jsonb(slices), report, topic),
            ).fetchone()
            if not row or row[1]["unverified"] or not row[1]["evidence"]:
                raise Refused("finding_unavailable", 404)
            try:
                permitted = visibility.clean(conn, row[1]) == row[1]
            except cloud_scope.OutsideGrant:
                permitted = False
            if not permitted:
                raise Refused("finding_unavailable", 404)
            return {
                "finding": row[1],
                "fingerprint": jobs.digest([str(report), topic, str(row[0]), epoch, row[1]]),
            }


def decline(conn, owner, report, body):
    """Fold or unfold one finding of the owner's report. A decline writes no record and starts no work."""
    if not isinstance(body, dict) or set(body) != {"topic", "declined"} or type(body["declined"]) is not bool:
        raise Refused("invalid_action")
    topic = body["topic"]
    if not isinstance(topic, str) or len(topic) != 64:
        raise Refused("finding_unavailable", 404)
    # only a finding the owner can see today: the projection applies the same filter
    if not any(f["topic"] == topic for f in projection(conn, owner, report)["findings"]):
        raise Refused("finding_unavailable", 404)
    (declined,) = conn.execute(
        "UPDATE catalyst_report SET declined=CASE WHEN %s THEN array_append(array_remove(declined,%s),%s) "
        "ELSE array_remove(declined,%s) END WHERE id=%s AND owner=%s RETURNING declined",
        (body["declined"], topic, topic, topic, report, owner),
    ).fetchone()
    return {"topic": topic, "declined": topic in declined}


def delete(conn, owner, report):
    row = conn.execute(
        "SELECT j.id,j.state FROM catalyst_report r JOIN catalyst_job j ON j.id=r.job "
        "WHERE r.owner=%s AND r.id=%s FOR UPDATE OF j,r",
        (owner, report),
    ).fetchone()
    if not row:
        raise Refused("not_found", 404)
    if row[1] not in jobs.TERMINAL:
        raise Refused("revision_active", 409)
    conn.execute("DELETE FROM catalyst_report WHERE id=%s", (report,))
    conn.execute("UPDATE catalyst_step SET response=NULL,result=NULL WHERE job=%s", (row[0],))
    return {"deleted": True}
