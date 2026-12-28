"""Pin metadata in one short repeatable-read transaction. Never invoke retrieval or maintenance."""

from dataclasses import asdict

from psycopg.types.json import Jsonb

from ... import visibility, witness
from ...ids import uuid7
from ...legacy_entities import QUOTE_JOIN
from .. import jobs, tariffs
from ..dispatch import Refused
from . import scope


def preview(conn, registry, owner, body):
    from .passes import method

    with conn.transaction():
        conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        prior = None
        if set(body) == {"prior", "mode"}:
            prior = scope.report_id(body["prior"])
            old = conn.execute(
                "SELECT selection,language FROM catalyst_report WHERE owner=%s AND id=%s AND job IS NOT NULL",
                (owner, prior),
            ).fetchone()
            if not old:
                raise Refused("not_found", 404)
            body = {"scope": old[0], "language": old[1], "mode": body["mode"], "sources": []}
        selected = scope.selection(conn, owner, body)
        with registry.boundary(conn, owner, {"scope": selected}) as epoch:
            sources = body["sources"]
            if selected["atoms"] is not None:
                if any(not isinstance(s, dict) or s.get("atom") not in selected["atoms"] for s in sources):
                    raise Refused("invalid_selection")
                intersection = [
                    str(a)
                    for (a,) in conn.execute(
                        "SELECT a.id FROM atom a JOIN atom_current r ON r.atom_id=a.id WHERE "
                        + visibility.sql("a")
                        + " ORDER BY a.id"
                    )
                ]
                if not intersection:
                    raise Refused("empty_selection")
                selected = {**selected, "atoms": intersection}
                sources = [s for s in sources if s["atom"] in intersection]
            parts = scope.fragments(conn, selected, sources)
            if prior:
                # The same offsets in an edited paragraph might point to a different
                # claim. Ask for a new selection instead of moving a fragment.
                for aid, rev, current, slices in conn.execute(
                    "SELECT i.atom,i.revision,r.id,i.fragments FROM catalyst_snapshot_item i "
                    "LEFT JOIN atom_current r ON r.atom_id=i.atom WHERE i.report=%s AND i.fragments<>'[]'",
                    (prior,),
                ):
                    if rev != current:
                        raise Refused("selection_changed", 409)
                    parts[str(aid)] = slices
            settings = jobs.resources.settings(conn, owner)
            choices = [asdict(c) for c in tariffs.candidates(conn)]
            fingerprint = method(conn, owner, registry, settings, choices)
            # Revision IDs are inputs, not part of scope identity. A changed
            # paragraph with the same offsets must be checked again.
            key = jobs.digest(
                [
                    selected,
                    body["language"],
                    {
                        a: [{k: v for k, v in p.items() if k != "revision"} for p in slices]
                        for a, slices in parts.items()
                    },
                ]
            )
            baseline = conn.execute(
                "SELECT r.id FROM catalyst_report r JOIN catalyst_job j ON j.id=r.job "
                "WHERE r.owner=%s AND r.scope_key=%s AND r.epoch=%s AND r.method=%s "
                "AND j.state='completed' ORDER BY r.finished_at DESC LIMIT 1",
                (owner, key, epoch, fingerprint),
            ).fetchone()
            rid = uuid7()
            conn.execute(
                "DELETE FROM catalyst_report WHERE owner=%s AND job IS NULL "
                "AND created_at<now()-interval '15 minutes'",
                (owner,),
            )
            conn.execute(
                "INSERT INTO catalyst_report(id,owner,selection,scope_key,epoch,mode,language,method,baseline) "
                "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                (
                    rid,
                    owner,
                    Jsonb(selected),
                    key,
                    epoch,
                    body["mode"],
                    body["language"],
                    fingerprint,
                    baseline[0] if baseline else None,
                ),
            )
            pin(conn, rid, parts, readable(conn, owner))
            count = conn.execute(
                "SELECT count(*) FROM catalyst_snapshot_item WHERE report=%s", (rid,)
            ).fetchone()[0]
            if not count:
                raise Refused("empty_selection")
            names = [
                name
                for (name,) in conn.execute(
                    "SELECT name FROM crystal WHERE id=ANY(%s::uuid[]) ORDER BY lower(name),id",
                    (selected["crystals"],),
                )
            ]
            # pages already reviewed by an unfinished revision of this scope are not paid for again (runtime.bind);
            # only when no page changed: a change also sends its neighbours to a model again, which cannot be counted
            # here, and the «до» of the offer is never exceeded
            left = count - resumable(conn, rid)
            daily = jobs.resources.background_runs(settings)
            out = {
                "crystal_names": names,
                "report": str(rid),
                "scope": selected,
                "atoms": count,
                "mode": body["mode"],
                "max_calls": left * 7,
                "max_cost": left * 7 * max(c["cost"] for c in choices),
            }
            # more runs than a day of the subscription holds: about how many days («Около 6 дней»); only when every
            # connection is a sign-in, the one kind of connection the runs of a day hold back (resources.available)
            if daily and left * 7 > daily and all(c["client"] in jobs.resources.SIGNIN for c in choices):
                out["days"] = -(-left * 7 // daily)
            return out


def unfinished(conn, report):
    """The newest revision of the same scope, method and policy that ended before its end (a deadline, a stop, a
    failure) and is newer than the completed baseline, whose reviewed pages a repeat takes. One rule per mode: a full
    repeat continues only a full revision that stopped before its last page (a page of it has no unit); an
    incremental one takes an unfinished incremental revision (its units already hold the baseline's pages), or any
    unfinished one when there is no completed baseline. A comparison keeps using completed reports only."""
    row = conn.execute(
        "SELECT o.id FROM catalyst_report r JOIN catalyst_report o ON o.owner=r.owner AND o.scope_key=r.scope_key "
        "AND o.epoch=r.epoch AND o.method=r.method AND o.id<>r.id JOIN catalyst_job j ON j.id=o.job "
        "LEFT JOIN catalyst_report b ON b.id=r.baseline "
        "WHERE r.id=%s AND j.state IN ('partial','failed','cancelled') "
        "AND (b.id IS NULL OR o.created_at>b.created_at) "
        "AND CASE WHEN r.mode='full' THEN o.mode='full' AND EXISTS (SELECT FROM catalyst_snapshot_item i "
        "WHERE i.report=o.id AND NOT EXISTS (SELECT FROM catalyst_revision_unit u WHERE u.report=i.report "
        "AND u.atom=i.atom)) ELSE b.id IS NULL OR o.mode='incremental' END "
        "ORDER BY o.created_at DESC LIMIT 1",
        (report,),
    ).fetchone()
    return row[0] if row else None


def resumable(conn, report):
    """How many pages of a new revision an unfinished one already reviewed with the same input; 0 when a page of
    either snapshot is missing in the other or has another input (runtime.bind then reads more than its own pages)."""
    prior = unfinished(conn, report)
    if prior is None:
        return 0
    if conn.execute(
        "SELECT 1 FROM (SELECT atom,input_hash FROM catalyst_snapshot_item WHERE report=%s) n "
        "FULL JOIN (SELECT atom,input_hash FROM catalyst_snapshot_item WHERE report=%s) o ON o.atom=n.atom "
        "WHERE n.atom IS NULL OR o.atom IS NULL OR n.input_hash IS DISTINCT FROM o.input_hash LIMIT 1",
        (report, prior),
    ).fetchone():
        return 0
    return conn.execute(
        "SELECT count(*) FROM catalyst_revision_unit u JOIN catalyst_snapshot_item o ON o.report=u.report "
        "AND o.atom=u.atom JOIN catalyst_snapshot_item n ON n.report=%s AND n.atom=u.atom "
        "AND n.input_hash=o.input_hash WHERE u.report=%s AND u.outcome IN ('reviewed','reused')",
        (report, prior),
    ).fetchone()[0]


def readable(conn, owner):
    """Every crystal the owner's policy lets Catalyst read, not only the ones this revision selected."""
    from .. import scope as policy

    modes, _ = policy.policy_for(conn, owner.partition("/")[2])
    return frozenset(c for c, mode in modes.items() if mode in ("service", "read"))


def pin(conn, rid, parts, crystals):
    conn.execute(
        "INSERT INTO catalyst_snapshot_item(report,atom,revision,crystal,schema_id,generation,input_hash,"
        "topics,metadata,fragments) SELECT %s,q.* FROM (" + metadata_sql(crystals) + ") q",
        (rid, Jsonb(parts), Jsonb(parts)),
    )


def metadata_sql(crystals):
    # The same projection checks freshness when 07 consumes a report finding.
    from ... import link_review
    return f"""
        WITH visible AS MATERIALIZED (
          SELECT a.id,a.crystal,a.kind,a.status,r.id AS revision,r.content_hash,nullif(r.payload->'tags','null') tags,
                 nullif(r.payload->'attachments','null') attachments,
                 ARRAY(SELECT 'lex:'||md5(word) FROM unnest(tsvector_to_array(
                   ts_filter(sd.search_vector, ARRAY['A','B']::"char"[]))) word
                   WHERE word ~ '^[[:alpha:]]{{4,}}$' ORDER BY length(word) DESC,word LIMIT 8) lexemes,
                 md5(nullif(lower(trim(coalesce(r.payload->'label'->>'en',r.payload->'label'->>'ru'))),'')) label_key,
                 -- an empty body (only blank strings) is no text to be a duplicate of
                 CASE WHEN NOT (%s::jsonb ? a.id::text) AND jsonb_typeof(r.payload->'body')='object'
                      AND EXISTS (SELECT FROM jsonb_each(r.payload->'body') b
                                  WHERE jsonb_typeof(b.value)='string' AND btrim(b.value #>> '{{}}')<>'')
                      THEN md5((r.payload->'body')::text) END body_key,
                 o.snapshot,o.generation,coalesce(%s::jsonb->a.id::text,'[]') AS fragments,
                 EXISTS (SELECT FROM ontology_code oc WHERE oc.snapshot=o.snapshot
                         AND oc.scheme=a.kind_scheme AND oc.code=a.kind) AS kind_known
          FROM atom a JOIN atom_current r ON r.atom_id=a.id JOIN crystal_ontology o ON o.crystal=a.crystal
          LEFT JOIN search_document sd ON sd.target='atom' AND sd.record_id=a.id AND sd.revision_id=r.id
          -- a document card is no page of a revision (literature 5.7)
          WHERE {visibility.sql("a")} AND NOT (a.kind='document' AND r.payload ? 'bib')
        ), endpoints AS (
          SELECT l.id::text,l.src_atom,l.dst_atom,l.rel,src.crystal<>dst.crystal AS crosses,
                 coalesce(oc.body->'pairs' ? 'atom>atom',oc.body IS NOT NULL) AS valid
          FROM link l JOIN visible src ON src.id=l.src_atom JOIN visible dst ON dst.id=l.dst_atom
          LEFT JOIN ontology_code oc ON oc.snapshot=src.snapshot AND oc.scheme=l.rel_scheme AND oc.code=l.rel
          WHERE l.retired_at IS NULL AND {link_review.shown_sql()} AND src.fragments='[]' AND dst.fragments='[]'
          UNION ALL
          SELECT concat(dep.rel,':',src.revision,':',dst.id),src.id,dst.id,dep.rel,
                 src.crystal<>dst.crystal,true
          FROM visible src CROSS JOIN LATERAL (
            SELECT 'about' AS rel,about_id AS target FROM atom_about WHERE revision_id=src.revision
            UNION ALL SELECT 'derived_from',atom_id FROM atom_derived WHERE revision_id=src.revision
          ) dep JOIN visible dst ON dst.id=dep.target WHERE src.fragments='[]' AND dst.fragments='[]'
        ), edges AS (
          SELECT end_id,jsonb_agg(jsonb_build_object('id',id,'src',src_atom,'dst',dst_atom,'rel',rel,
                    'valid',valid,'cross_crystal',crosses) ORDER BY id) data
          FROM endpoints CROSS JOIN LATERAL unnest(ARRAY[src_atom,dst_atom]) end_id GROUP BY end_id
        ), pairs AS (
          -- every link a record has, both ways, as (record, far end): plain links, and what a current revision is
          -- about or derived from
          SELECT l.src_atom id,l.dst_atom far_id FROM link l JOIN visible v ON v.id=l.src_atom
          WHERE l.retired_at IS NULL AND {link_review.shown_sql()}
          UNION ALL SELECT l.dst_atom,l.src_atom FROM link l JOIN visible v ON v.id=l.dst_atom
          WHERE l.retired_at IS NULL AND {link_review.shown_sql()}
          UNION ALL SELECT v.id,x.target FROM visible v JOIN (
            SELECT revision_id,about_id target FROM atom_about UNION ALL SELECT revision_id,atom_id FROM atom_derived
          ) x ON x.revision_id=v.revision
          UNION ALL SELECT x.target,cur.atom_id FROM (
            SELECT revision_id,about_id target FROM atom_about UNION ALL SELECT revision_id,atom_id FROM atom_derived
          ) x JOIN atom_current cur ON cur.id=x.revision_id JOIN visible v ON v.id=x.target
        ), reach AS (
          -- links of each record per crystal of the far end, over every record the reader may see in any crystal
          -- its policy allows
          SELECT id,jsonb_object_agg(crystal,n) data FROM (
            SELECT p.id,far.crystal::text crystal,count(*) n FROM pairs p
            JOIN visible v ON v.id=p.id AND v.fragments='[]' JOIN atom far ON far.id=p.far_id
            WHERE far.id<>p.id AND {visibility.unselected_sql("far", crystals)} GROUP BY p.id,far.crystal
          ) k GROUP BY id
        ), inputs AS (
          SELECT v.*, CASE WHEN fragments='[]' THEN jsonb_build_object(
            'kind',kind,'kind_known',kind_known,'status',status,'edges',coalesce(edges.data,'[]'),
            'body_key',v.body_key,'link_crystals',coalesce(reach.data,'{{}}'::jsonb),
            'provenance_missing',docs.data IS NULL,
            'unconfirmed_sources',EXISTS(SELECT FROM jsonb_array_elements(docs.data) d
                                        WHERE d->>'verdict' IN ('fuzzy','not_found','no_file','unresolved','error')
                                        -- a file not here with a witness of a check is not unconfirmed (lit-30b)
                                        AND NOT (d->>'verdict'='no_file' AND coalesce((d->>'witnessed')::boolean,false))),
            'documents',coalesce(docs.data,'[]') || coalesce(attached.data,'[]'::jsonb)) ELSE '{{}}'::jsonb END AS meta,
            CASE WHEN fragments='[]' THEN array_remove(ARRAY[
              'label:'||label_key,'body:'||body_key] || lexemes ||
              ARRAY(SELECT 'tag:'||md5(lower(t)) FROM jsonb_array_elements_text(tags) t) ||
              ARRAY(SELECT 'doc:'||(d->>'object') FROM jsonb_array_elements(docs.data) d),NULL)
              ELSE ARRAY[]::text[] END AS topics
          FROM visible v
          LEFT JOIN edges ON edges.end_id=v.id
          LEFT JOIN reach ON reach.id=v.id
          LEFT JOIN LATERAL (
            SELECT jsonb_agg(jsonb_build_object('object',s.object_id,'edition',s.object_version,'id',s.id,
                   'role',s.role,'verdict',coalesce(s.verdict,was.verdict),'page',coalesce(s.page,was.page),
                   'digest',ov.digest,
                   'quote_hash',encode(sha256(convert_to(s.quote,'UTF8')),'hex'),
                   'witnessed',EXISTS(SELECT FROM source_witness w JOIN atom_revision wr ON wr.id=s.atom_revision_id
                                      WHERE w.revision_wire=coalesce(wr.origin,wr.id) AND w.position=s.position
                                      AND {witness.counted("w")}),
                   'latest',(SELECT max(n) FROM object_version WHERE object_id=s.object_id)) ORDER BY s.position) data
            FROM source s JOIN object_version ov ON (ov.object_id,ov.n)=(s.object_id,s.object_version)
            {QUOTE_JOIN}WHERE s.atom_revision_id=v.revision
          ) docs ON v.fragments='[]'
          LEFT JOIN LATERAL (
            SELECT jsonb_agg(jsonb_build_object('object',ov.object_id,'edition',ov.n,'digest',ov.digest,
                'role','attachment','verdict',null,'quote_hash',null,'latest',
                (SELECT max(n) FROM object_version WHERE object_id=ov.object_id)) ORDER BY ov.object_id,ov.n) data
            FROM jsonb_array_elements(v.attachments) entry
            JOIN object_version ov ON 'obj:'||ov.object_id::text=entry->>'object' AND ov.n=(entry->>'object_version')::int
          ) attached ON v.fragments='[]'
        )
        SELECT id atom,revision,crystal,snapshot,generation,
               -- link_crystals stays out: no model reads it, and the structural pass of reused pages runs again
               encode(sha256(convert_to(jsonb_build_array(revision,content_hash,crystal,snapshot,generation,
                   meta-'link_crystals',topics,fragments)::text,'UTF8')),'hex') input_hash,topics,meta,fragments FROM inputs
    """
