"""U1 and H6 recovery scenarios on a restored PostgreSQL database."""
import os
from pathlib import Path

import psycopg
import pytest
from starlette.testclient import TestClient

from amemo import api, backup, db, derived, drafts, enrichment, folders, profile, recipes, records, search
from amemo import service, settings
from test_backup_restore import projection
from test_capture_drafts import ID1, UNICODE, person
from test_enrichment import OWNER, TEXT, edit, link, linker, note, parts, split
from test_profile_card import PACKS, _entity, _field, _param
from test_updates import NEXT, Pip, make, saved, sql_folder, state_env


def test_failed_upgrade_restores_pending_split_and_delivers_device_draft_once(pgdb, tmp_path, monkeypatch):
    source, restored = pgdb(), pgdb()
    state = tmp_path / "state"
    with db.connect(source) as conn:
        db.prepare(conn)
        parent = note(conn, "parent", TEXT)
        edit(conn, parent, TEXT + " Cafe\u0301")
        neighbor = note(conn, "neighbor", "Наблюдения за покрытием")
        link(conn, "see_also", parent, neighbor)
        proposal_id = split(conn, linker(conn), parent)["id"]
        proposal = enrichment.proposal(conn, proposal_id)
        assert proposal["state"] == "pending" and len(proposal["body"]["parts"]) == 2
        history, links = api.history(conn, parent), api.links(conn, parent)
        base = conn.execute("SELECT value FROM meta WHERE key = 'base_id'").fetchone()[0]
    drafts.save(state, {"id": ID1, "text": UNICODE, "slot": "ru"}, vault=base)

    # The candidate passes its rehearsal. A fault at real startup occurs after the first migration committed.
    candidate = sql_folder(tmp_path, **{
        "9998_candidate": "CREATE TABLE upgrade_in_progress AS SELECT id FROM enrich_proposal",
        "9999_final": "SELECT 1 / CASE WHEN current_setting('amemo.test_fault', true) = 'on' THEN 0 ELSE 1 END",
    })
    with monkeypatch.context() as patch:
        patch.setattr(db, "SQL_DIR", candidate)
        with db.connect(source) as conn:
            migrations = db.rehearse(conn)
            assert migrations == ["9998_candidate.sql", "9999_final.sql"]
        updater = make(tmp_path, pip=Pip(report={"version": NEXT, "ui": True, "migrations": migrations}),
                       env={"AMEMO_DSN": source}, backup=None)
        updater.check()
        assert updater.install()["state"] == "ready"
        manifest = saved(updater)["installed"]["backup"]
        assert Path(manifest).is_file()
        with db.connect(source) as conn:
            conn.execute("SET amemo.test_fault = 'on'")
            with pytest.raises(psycopg.errors.DivisionByZero):
                db.prepare(conn)
            assert str(conn.execute("SELECT id FROM upgrade_in_progress").fetchone()[0]) == proposal["id"]

    # The previous code refuses the partially migrated database and reports the pre-upgrade backup on restart.
    with db.connect(source) as conn, pytest.raises(db.MigrationError, match="older than the base"):
        db.prepare(conn)
    previous = make(tmp_path, env={"AMEMO_DSN": source})
    previous.startup()
    status = previous.status()
    assert status["state"] == "failed" and manifest in status["message"]
    assert backup.restore(manifest, restored)["base_id"] == base
    [pending] = drafts.load_all(state, vault=base)
    assert (pending["id"], pending["text"], pending["state"]) == (ID1, UNICODE, "pending")

    environ = state_env(tmp_path, AMEMO_DSN=restored, AMEMO_DATA=str(tmp_path / "objects"), AMEMO_BACKEND="none")
    for _ in range(2):
        app = service.create_app(settings.load(environ), update_loop=False, embed_loop=False)
        with TestClient(app, base_url="http://127.0.0.1:8767") as client, db.connect(restored) as conn:
            person(client)
            assert client.get(f"/api/v1/records/{parent}").json()["payload"]["body"]["ru"] == TEXT + " Cafe\u0301"
            assert client.get(f"/api/v1/records/{parent}/history").json() == history
            assert client.get(f"/api/v1/records/{parent}/links").json() == links
            assert enrichment.proposal(conn, proposal["id"]) == proposal
            assert not derived.splits(conn, parent)["as_parent"]
            assert client.get("/api/v1/drafts").json()["drafts"] == []
            receipt, = conn.execute("SELECT response FROM submit_receipt WHERE client_key = %s",
                                    (drafts.key(ID1, UNICODE),)).fetchone()
            ref = receipt["records"][0]["ref"]
            assert client.get(f"/api/v1/records/{ref}").json()["payload"]["body"]["ru"] == UNICODE
            assert conn.execute("SELECT count(*) FROM atom").fetchone()[0] == 3


def test_rebuild_after_restore_preserves_search_folders_properties_and_edges(pgdb, tmp_path, monkeypatch):
    source, restored = pgdb(), pgdb()
    monkeypatch.setenv("AMEMO_PACKS", os.pathsep.join(str(PACKS / name) for name in ("quantities", "ontology")))
    folder = "Испытания"

    def visible(conn):
        found = recipes.exact_fact(conn, "покрытия", agent=OWNER, target="atom", log=False)
        return {"search": [item["ref"] for item in found["items"]], "projection": projection(conn),
                "folder": api.record_list(conn, folder=folder), "card": profile.card(conn, device),
                "links": api.links(conn, parent), "splits": derived.splits(conn, parent),
                "classification": enrichment.kind_state(conn, parent)}

    with db.connect(source) as conn:
        db.prepare(conn)
        device = _entity(conn, "Стенд", "device")
        mass = _param(conn, device, "mass", 12, "kg")
        parent = note(conn, "parent", TEXT)
        edit(conn, parent, TEXT + " Сравнение провести утром.")
        enrichment.kind_set(conn, parent, "question", revision=2, agent=OWNER)
        link(conn, "see_also", parent, mass)
        folders.create(conn, folder, agent=OWNER)
        folders.move(conn, parent, folder, agent=OWNER)
        operation = derived.split_apply(conn, parent, parts(conn, parent), revision=3, agent=OWNER)
        derived.split_undo(conn, operation["op_id"], agent=OWNER)
        before = visible(conn)
        assert parent in before["search"] and before["folder"]["items"][0]["ref"] == parent
        assert _field(before["card"], "mass")["atoms"] == [mass]
        assert [edge["other"]["ref"] for edge in before["links"]] == [mass]
        assert before["splits"]["as_parent"][0]["state"] == "undone"

    manifest = backup.create(source, tmp_path / "backup")["manifest"]
    backup.restore(manifest, restored)
    with db.connect(restored) as conn:
        assert visible(conn) == before
        conn.execute("DELETE FROM search_document")
        conn.execute("DELETE FROM atom_property")
        assert _field(profile.card(conn, device), "mass")["state"] == "missing"
        for _ in range(2):
            records.rebuild_projections(conn)
            search.rebuild_search(conn)
            assert visible(conn) == before
