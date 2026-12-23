"""Versions of one record, third review round (versions-review-3.md, fixes-storage-*, fixes-server-3 and -5, and three
points of the coordinator): every test fails without its fix."""
import uuid

import pytest

from amemo import bundle, sync
from sync_support import doc, publish

pytest_plugins = ["test_team_service", "sync_support"]


def rid(result) -> uuid.UUID:
    return uuid.UUID(str(result["records"][0]["record_id"]))


def own(member, label, **extra):
    return rid(member.write(doc(label, **extra), crystal=None))


def labels(conn, record_id) -> list[str]:
    return [r[0] for r in conn.execute("SELECT payload->'label'->>'ru' FROM atom_revision WHERE atom_id = %s "
                                       "ORDER BY n", (record_id,)).fetchall()]


def crystal_of(conn, record_id):
    row = conn.execute("SELECT crystal::text FROM atom WHERE id = %s", (record_id,)).fetchone()
    return row[0] if row else None


# --- fixes-storage-1 ---

def test_turning_off_after_an_own_bundle_was_imported_beside_a_published_record_keeps_both(two, tmp_path):
    b = two["b"]
    p = own(b, "Опубликую")
    folder = tmp_path / "own"
    bundle.export(b.conn, store=b.store, folder=folder, selection=bundle.Selection(refs=(f"atm:{p}",)),
                  agent=b.agent)
    publish(b, [p])
    b.exchange()
    b.write(records=[(p, 1, doc("Правка в облаке"))])
    b.exchange()
    assert bundle.import_(b.conn, b.store, folder, agent=b.agent).counts["created"] == 1
    imported = b.conn.execute("SELECT id FROM atom WHERE origin = %s", (p,)).fetchone()[0]
    assert crystal_of(b.conn, imported) == b.personal
    assert sync.plan(b.conn, "team", "disable")["twins"] == 1
    done = sync.disable(b.conn, "team", confirm=True, agent=b.agent)
    assert done["home"] == 1 and any(str(imported) in n for n in done.get("notes", []))
    assert crystal_of(b.conn, p) == b.personal and crystal_of(b.conn, imported) == b.personal
    assert labels(b.conn, p)[-1] == "Правка в облаке" and labels(b.conn, imported) == ["Опубликую"]
    assert b.conn.execute("SELECT origin FROM atom WHERE id = %s", (imported,)).fetchone()[0] is None
