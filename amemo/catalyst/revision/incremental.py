"""Build the bounded input index, then invalidate both old and new reverse dependencies."""


def dependencies(conn, report, selected, unreadable=()):
    # A record the Catalyst may not read when the snapshot is made (unreadable) is never a neighbour: it is left
    # out of the topic buckets and of the edge ends. Each unit keeps itself, so such a record skips only itself.
    unreadable = list(unreadable)
    conn.execute(
        "INSERT INTO catalyst_revision_topic SELECT DISTINCT report,t,crystal,atom FROM "
        "catalyst_snapshot_item i CROSS JOIN LATERAL unnest(i.topics || %s::text[]) t WHERE report=%s "
        "AND NOT (i.atom=ANY(%s::uuid[]))",
        (["selection"] if selected["atoms"] is not None else [], report, unreadable),
    )
    # fresh statistics after the bulk inserts of the snapshot and topics: the planner otherwise reads the tables as
    # nearly empty and nests the topic probes over thousands of rows
    conn.execute("ANALYZE catalyst_snapshot_item, catalyst_revision_topic")
    # Three indexed probes per topic. Large topic buckets and explicit selections
    # never materialize the Cartesian product. Prefer neighbours across crystals.
    conn.execute(
        """
        INSERT INTO catalyst_report_dependency(report,unit,input_id,version)
        SELECT i.report,i.atom,n.atom,c.input_hash FROM catalyst_snapshot_item i CROSS JOIN LATERAL (
          SELECT cid AS atom FROM (
            SELECT i.atom AS cid,0 AS priority
            UNION ALL
            SELECT end_atom,1 FROM (
              SELECT CASE WHEN e->>'src'=i.atom::text THEN (e->>'dst')::uuid ELSE (e->>'src')::uuid END end_atom
              FROM jsonb_array_elements(i.metadata->'edges') e) ends WHERE NOT (end_atom=ANY(%s::uuid[]))
            UNION ALL
            SELECT other.atom,other.priority FROM unnest(i.topics || %s::text[]) t CROSS JOIN LATERAL (
              (SELECT atom,2 priority FROM catalyst_revision_topic WHERE report=i.report AND topic=t
                AND crystal<i.crystal ORDER BY crystal,atom LIMIT 4)
              UNION ALL
              (SELECT atom,2 FROM catalyst_revision_topic WHERE report=i.report AND topic=t
                AND crystal>i.crystal ORDER BY crystal,atom LIMIT 4)
              UNION ALL
              (SELECT atom,3 FROM catalyst_revision_topic WHERE report=i.report AND topic=t
                AND crystal=i.crystal ORDER BY atom LIMIT 4)
            ) other
          ) candidates GROUP BY cid ORDER BY min(priority),cid LIMIT 4
        ) n JOIN catalyst_snapshot_item c ON c.report=i.report AND c.atom=n.atom WHERE i.report=%s
    """,
        (unreadable, ["selection"] if selected["atoms"] is not None else [], report),
    )


def reuse(conn, report, baseline):
    # A new claim in an existing bucket reopens the prior theme, even if it falls
    # beyond the bounded neighbour list. Old edges cover deletions and moves.
    from .runtime import visible_unit

    conn.execute(
        f"""
        WITH RECURSIVE old AS (SELECT * FROM catalyst_snapshot_item WHERE report=%s),
        fresh AS (SELECT * FROM catalyst_snapshot_item WHERE report=%s),
        delta AS (SELECT coalesce(n.atom,o.atom) atom,coalesce(n.topics,'{{}}')||coalesce(o.topics,'{{}}') topics
                  FROM fresh n FULL JOIN old o USING(atom) WHERE n.input_hash IS DISTINCT FROM o.input_hash),
        changed_topics AS (SELECT DISTINCT unnest(topics) topic FROM delta),
        roots AS (SELECT atom FROM delta UNION
                  SELECT t.atom FROM catalyst_revision_topic t JOIN changed_topics USING(topic)
                  WHERE t.report IN (%s,%s) UNION
                  SELECT coalesce(n.unit,o.unit) FROM
                   (SELECT * FROM catalyst_report_dependency WHERE report=%s) n FULL JOIN
                   (SELECT * FROM catalyst_report_dependency WHERE report=%s) o USING(unit,input_id)
                  WHERE n.version IS DISTINCT FROM o.version),
        changed(atom) AS (SELECT atom FROM roots UNION SELECT d.unit FROM changed c JOIN
                          catalyst_report_dependency d ON c.atom=d.input_id AND d.report IN (%s,%s))
        INSERT INTO catalyst_revision_unit(report,atom,outcome,checks)
        SELECT %s,u.atom,'reused',u.checks FROM catalyst_revision_unit u JOIN fresh fresh_item USING(atom)
        WHERE u.report=%s AND {visible_unit("fresh_item.report", "fresh_item.atom")} AND u.outcome IN ('reviewed','reused') AND NOT EXISTS
              (SELECT FROM changed c WHERE c.atom=u.atom)
    """,
        (baseline, report, baseline, report, report, baseline, report, baseline, report, baseline),
    )
    # Model findings of a reused page are copied; structural ones are made again below from today's snapshot and
    # decisions (a pair marked as different since then is no longer a duplicate).
    conn.execute(
        "INSERT INTO catalyst_finding SELECT %s,f.unit,f.topic,f.body FROM catalyst_finding f "
        "JOIN catalyst_revision_unit u ON u.report=%s AND u.atom=f.unit AND u.outcome='reused' "
        "WHERE f.report=%s AND NOT coalesce((f.body->>'structural')::boolean,false)",
        (report, report, baseline),
    )
    from .runtime import carry_declines, store, structural

    reused = [str(a) for (a,) in conn.execute(
        "SELECT atom FROM catalyst_revision_unit WHERE report=%s AND outcome='reused' ORDER BY atom", (report,))]
    for unit, values in structural(conn, report, reused).items():
        store(conn, report, unit, values, carry=False)
    carry_declines(conn, report)
    # The reused pages keep the baseline's same-model note even if the baseline report is deleted later.
    if conn.execute("SELECT 1 FROM catalyst_revision_unit WHERE report=%s AND outcome='reused' LIMIT 1",
                    (report,)).fetchone():
        from .reports import _independent
        prior, = conn.execute("SELECT job FROM catalyst_report WHERE id=%s", (baseline,)).fetchone()
        if not _independent(conn, baseline, prior):
            conn.execute("UPDATE catalyst_report SET reused_same_model=true WHERE id=%s", (report,))
