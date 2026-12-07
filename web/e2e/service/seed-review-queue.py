"""A completed queue with revision-pinned sources and a rare row after 501 items, in the service test database."""
import json
import os
import uuid

from amemo import db, records
from amemo.ids import uuid7
from amemo.records import Item


def seed(conn):
    owner = "person:e2e"
    prefix = f"Проверка {uuid.uuid4().hex[:12]}"
    old_label = f"{prefix} на старом стенде"
    source = conn.execute("SELECT payload->'sources'->0 FROM atom_current WHERE "
                          "payload->'sources'->0 IS NOT NULL LIMIT 1").fetchone()[0]
    device = records.commit(conn, [Item("entity", {"entity_class": "document", "label": {"ru": prefix}})],
                            agent=owner).revisions[0]
    about = f"ent:{device.record_id}"
    body = {"kind": "note", "basis": "author", "label": {"ru": old_label}, "body": {"ru": "Первая редакция."},
            "about": [about], "sources": [source]}
    rare, common = records.commit(conn, [Item("atom", body), Item("atom", {
        "kind": "note", "basis": "author", "label": {"ru": f"{prefix} обычная запись"},
        "body": {"ru": "Плановая проверка."}})], agent=owner).revisions
    records.commit(conn, [Item("atom", {**body, "label": {"ru": f"{prefix} после правки"}, "about": [], "sources": [],
                                        "body": {"ru": "Вторая редакция."}}, record_id=rare.record_id)], agent=owner)
    rare_item = uuid7()
    for rev, ids, reason, age in [(common, [uuid7() for _ in range(501)], "audit", 0),
                                  (rare, [rare_item], "calibration", 1)]:
        # Items are created queued and then closed: the queue trigger allows no other way to reach done.
        conn.execute("INSERT INTO review_item(id,target,record_id,atom_revision_id,reason,state,created_at,"
                     "created_by) SELECT id,'atom',%s,%s,%s,'queued',now()-(%s * interval '1 day'),%s "
                     "FROM unnest(%s::uuid[]) AS u(id)", (rev.record_id, rev.revision_id, reason, age, owner, ids))
        conn.execute("UPDATE review_item SET state='done', closed_at=now() WHERE id = ANY(%s::uuid[])", (ids,))
    return {"prefix": prefix, "label": old_label, "id": str(rare_item), "about": about,
            "object": source["object"].removeprefix("obj:")}


if __name__ == "__main__":
    with db.connect(os.environ["AMEMO_DSN"]) as conn:
        print(json.dumps(seed(conn)))
