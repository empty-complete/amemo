"""Черновик модели, у которого переименовали тег, уходит в командный кристалл записью модели (спецификация
2026-12-21-amemo-tag-management-design, «Служебная ревизия», «Синхронизация и командные кристаллы»)."""
import uuid

from amemo import api, sync, tags

pytest_plugins = ["test_team_service", "sync_support"]

AUTHOR = "model:writer"


def status(conn, record_id) -> str:
    return conn.execute("SELECT status FROM atom WHERE id = %s", (record_id,)).fetchone()[0]


def test_renamed_model_draft_is_published_as_the_model_record(two):
    a, server = two["a"], two["server"]
    body = {"kind": "note", "label": {"ru": "Черновик модели"}, "body": {"ru": "#yfxer черновик модели"},
            "summary_plain": {"ru": "Черновик модели."}, "basis": "assumed", "tags": ["yfxer"]}
    done = api.submit(a.conn, a.store, a.docs, agent=AUTHOR, proposals=[{"target": "atom", "payload": body}],
                      crystal=str(a.personal))
    record_id = uuid.UUID(done["records"][0]["record_id"])
    tags.rename(a.conn, "yfxer", "научка", agent=a.agent)
    assert a.conn.execute("SELECT n FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()[0] == 2
    sync.publish(a.conn, "team", [f"atm:{record_id}"], with_links=False, agent=a.agent)
    sync.queue_units(a.conn, sync.get(a.conn, "team"))           # the exchange queues them; here — to look first
    assert a.conn.execute("SELECT agent FROM sync_outbox WHERE %s = ANY(records)", (record_id,)).fetchone()[0] == \
        AUTHOR
    a.exchange()
    agent, payload = server.execute("SELECT cs.agent, c.payload FROM atom_current c JOIN changeset cs "
                                    "ON cs.id = c.changeset_id WHERE c.atom_id = %s", (record_id,)).fetchone()
    assert agent == AUTHOR and payload["tags"] == ["научка"]
    assert status(server, record_id) != "verified"
