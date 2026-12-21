"""Use the same persisted grant as the runner when testing a store with explicit model evidence."""
from psycopg.types.json import Jsonb

from ontology_support import activate_library

from amemo import enrichment, mine
from amemo.ids import uuid7
from amemo.maintenance import runs


def run_id(conn, role):
    return runs.start(conn, role=role, client="claude-code", requested=None, interval_end=None)


def historical_definition(conn, body, *, proposer=None, reviewer=None, applied=False):
    """Persist the same registry/proposal state an older release could leave across an upgrade."""
    pid, alias_id = uuid7(), uuid7()
    code = body["code"]
    inputs = [{"kind": body.get("alias_of", code), "version": enrichment._kind_version(conn, code)[1]}]
    with conn.transaction():
        result = None
        if applied and "alias_of" in body:
            result = {"alias": code, "alias_id": str(alias_id), "kind": body["alias_of"], "label": body["label"]}
        elif applied:
            previous = conn.execute("SELECT c.data, t.version, t.body FROM concept c JOIN template_active a "
                                    "ON a.code=c.code JOIN template t ON t.code=c.code AND t.version=a.version "
                                    "WHERE c.scheme='kind' AND c.code=%s", (code,)).fetchone()
            mine.put(conn, code, body["draft"], agent="person:owner")
            activate_library(conn)
            result = {"code": code, "version": enrichment._kind_version(conn, code)[1],
                      "previous": dict(zip(("concept", "version", "template"), previous)) if previous else None}
        conn.execute("INSERT INTO enrich_proposal(id,op,proposer_run_id,inputs,atoms,body,digest,state,result,decided_at) "
                     "VALUES (%s,'define',%s,%s,'{}',%s,%s,%s,%s,CASE WHEN %s THEN now() END)",
                     (pid, proposer or uuid7(), Jsonb(inputs), Jsonb(body), pid.hex * 2,
                      "applied" if applied else "pending", Jsonb(result) if result else None, applied))
        if applied and "alias_of" in body:
            conn.execute("INSERT INTO kind_alias(id,alias,kind,label,proposal_id,created_at) VALUES (%s,%s,%s,%s,%s,now())",
                         (alias_id, code, body["alias_of"], Jsonb(body["label"]), pid))
        if reviewer:
            conn.execute("INSERT INTO enrich_review(id,proposal_id,reviewer_run_id,verdict,reason) "
                         "VALUES (%s,%s,%s,'accept','accepted before upgrade')", (uuid7(), pid, reviewer))
    return enrichment.proposal(conn, pid)
