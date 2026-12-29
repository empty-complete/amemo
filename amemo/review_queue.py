"""Cursor-based operator queue. Items, totals and filter choices use the same review revisions.

An open item stands in the tab of its lane (review.lane_sql): a question of the person, or a record Catalyst compares
with its source. A quiet item waits in neither, nor does a pair of doubles he reads. A named reason (the filter, the
link after an import or a search for duplicates) shows the person every item of it, whatever its lane; who=all shows
everything."""
from __future__ import annotations

from . import lookup, review


def page(conn, *, states, reason, who, doc, about, query, limit, cursor, owner, crystal=None, folder=None):
    """Страница очереди. crystal — только записи этого кристалла, folder — этой папки и вложенных (спецификация
    2026-12-15, раздел 2). Пятый элемент ответа — число пунктов по причинам при тех же фильтрах (группы экрана)."""
    after = lookup._after(cursor)
    params = {"states": states, "open": list(review.OPEN), "reason": reason, "model": sorted(review.MODEL_REASONS),
              "double": review.DOUBLE, "retired": list(review.CLOSING_STATUSES), "crystal": crystal, "folder": folder,
              "doc": doc, "about": about, "query": query, "who": who, "owner": owner,
              "after": after[0] if after else None, "id": after[1] if after else None, "limit": limit + 1}
    totals, docs, abouts, reasons, ids = conn.execute("""
        WITH candidates AS (
            SELECT ri.id, ri.created_at, ri.reason,
                   CASE WHEN ri.state = ANY(%(open)s) THEN """ + review.lane_sql(copies=True) + """
                        WHEN ri.reason = ANY(%(model)s) THEN 'catalyst' ELSE 'person' END AS lane,
                   coalesce(src.object_id::text, '-') AS doc,
                   CASE WHEN %(owner)s THEN coalesce(ar.payload->'about','[]'::jsonb)
                        ELSE coalesce((SELECT jsonb_agg(a.ref) FROM jsonb_array_elements_text(ar.payload->'about') a(ref)
                            WHERE NOT EXISTS (SELECT FROM atom_current hidden
                                WHERE ('atm:' || hidden.atom_id::text = a.ref OR 'ent:' || hidden.atom_id::text = a.ref)
                                  AND hidden.payload #>> '{scope,visibility}' = 'private')), '[]'::jsonb) END AS about
            FROM review_item ri
            LEFT JOIN atom_revision ar ON ar.id = ri.atom_revision_id
            LEFT JOIN atom_current ac ON ac.atom_id = ri.record_id
            LEFT JOIN atom rec ON rec.id = ri.record_id
            LEFT JOIN LATERAL (
                SELECT s.object_id FROM source s
                WHERE s.atom_revision_id = ri.atom_revision_id
                ORDER BY s.position LIMIT 1
            ) src ON true
            WHERE ri.state = ANY(%(states)s) AND (%(reason)s::text IS NULL OR ri.reason=%(reason)s)
              AND (ri.reason <> %(double)s OR ri.state <> ALL(%(open)s)
                   OR coalesce(ar.payload->>'kind', '') NOT IN ('document', 'edition')
                   OR (""" + review.CARD_PAIR + """))
              AND (%(crystal)s::uuid IS NULL OR rec.crystal = %(crystal)s)
              AND (%(folder)s::text IS NULL OR rec.folder = %(folder)s
                   OR starts_with(rec.folder, %(folder)s || '/'))
              AND (%(owner)s OR (ar.payload #>> '{scope,visibility}') IS DISTINCT FROM 'private'
                            AND (ac.payload #>> '{scope,visibility}') IS DISTINCT FROM 'private')
              AND (%(query)s = ''
                   OR strpos(lower(ar.payload->'label'->>'ru'), lower(%(query)s)) > 0
                   OR strpos(lower(ar.payload->'label'->>'en'), lower(%(query)s)) > 0
                   OR strpos('atm:' || ri.record_id::text, lower(%(query)s)) > 0)
        ), placed AS (
            SELECT *, lane = 'catalyst' AND reason <> %(double)s AS model,
                      lane = 'person' OR %(reason)s::text IS NOT NULL AS person
            FROM candidates
        ), scope AS (
            SELECT *, (%(doc)s::text IS NULL OR doc=%(doc)s) AS doc_match,
                      (%(about)s::text IS NULL OR about ? %(about)s) AS about_match,
                      (%(who)s='all' OR (%(who)s='model' AND model) OR (%(who)s='person' AND person)) AS tab_match
            FROM placed
        ), filtered AS (
            SELECT * FROM scope WHERE doc_match AND about_match
        ), documents AS (
            SELECT doc, count(*) AS n FROM scope WHERE tab_match AND about_match GROUP BY doc
        ), entities AS (
            SELECT ref, count(*) AS n FROM scope CROSS JOIN LATERAL
                (SELECT DISTINCT jsonb_array_elements_text(about) AS ref) a
            WHERE tab_match AND doc_match GROUP BY ref
        )
        SELECT (SELECT jsonb_build_object('person', count(*) FILTER (WHERE person),
                                          'model', count(*) FILTER (WHERE model),
                                          'total', count(*) FILTER (WHERE tab_match)) FROM filtered),
               (SELECT coalesce(jsonb_agg(jsonb_build_object('key',doc,'name',coalesce(o.original_name,o.url,doc),
                       'count',n) ORDER BY n DESC, doc),'[]') FROM documents LEFT JOIN object o ON o.id::text=doc),
               (SELECT coalesce(jsonb_agg(jsonb_build_object('key',ref,'count',n) ORDER BY n DESC,ref),'[]') FROM entities),
               (SELECT coalesce(jsonb_agg(jsonb_build_object('key',reason,'count',n) ORDER BY n DESC, reason),'[]')
                  FROM (SELECT reason, count(*) AS n FROM filtered WHERE tab_match GROUP BY reason) r),
               ARRAY(SELECT id FROM filtered WHERE tab_match AND (%(after)s::timestamptz IS NULL
                     OR (created_at,id) < (%(after)s,%(id)s::uuid)) ORDER BY created_at DESC,id DESC LIMIT %(limit)s)
        """, params).fetchone()
    rows = [review._row(r) for r in conn.execute(
        review._ITEM + " WHERE ri.id = ANY(%s::uuid[]) ORDER BY ri.created_at DESC,ri.id DESC", (ids[:limit],)
    )] if ids else []
    next_cursor = lookup._cursor(rows[-1]["created_at"], rows[-1]["id"]) if len(ids) > limit else None
    return rows, next_cursor, totals, docs, abouts, reasons
