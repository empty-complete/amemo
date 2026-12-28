"""Use the same persisted grant as the runner when testing a store with explicit model evidence."""
import contextlib

import pytest
from psycopg.types.json import Jsonb

from ontology_support import activate_library

from amemo import crystals, enrichment, mine
from amemo.ids import uuid7
from amemo.maintenance import access, runs


def run_id(conn, role):
    return runs.start(conn, role=role, client="claude-code", requested=None, interval_end=None)


def cloud(conn, *refs) -> str:
    """Put the records refs into a crystal connected to a server: only the exchange changes them now (0036). Before
    the runs and proposals of the test: a new connection ends every earlier delegation."""
    crystal = crystals.create(conn, "Команда", agent="person:owner")["id"]
    crystals.move(conn, crystal, list(refs), agent="person:owner")
    conn.execute("INSERT INTO remote (id, name, url, token, token_id, crystal, crystal_name, role, member, state) "
                 "VALUES (%s, 'team', 'http://127.0.0.1:1', 'amt_x', %s, %s, 'Команда', 'member', %s, 'connected')",
                 (uuid7(), uuid7(), crystal, uuid7()))
    return crystal


@contextlib.contextmanager
def before_the_rule():
    """The proposals and queues of 0.1.0a19, which did not ask whose record it is (amemo/maintenance/access.py)."""
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(access, "start_sql", lambda _src, _dst: "true")
        for name in ("writable_record_sql", "work_record_sql", "text_record_sql"):
            patch.setattr(access, name, lambda _record: "true")
        yield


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
