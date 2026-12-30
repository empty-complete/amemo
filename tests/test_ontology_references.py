import json
import shutil

import psycopg
import pytest
from psycopg.types.json import Jsonb

from amemo import crystals, db, forms, records, team_kinds, vocab
from amemo.ontology import exchange, registry
from amemo.ontology.lock import digest, encode
from test_crystal_ontology import OWNER, install, local_request


def test_empty_registry_upgrades_and_internal_keys_stay_private(pg, migrations_before):
    with migrations_before("0054_ontology_references.sql"):
        db.migrate(pg)
        assert not pg.execute("SELECT digest FROM ontology_snapshot").fetchall()
    db.prepare(pg)
    home = crystals.main_id(pg)
    state = install(pg, home, local_request(False))
    internal, = pg.execute("SELECT internal FROM ontology_code WHERE snapshot=%s AND code='trial'",
                           (state["digest"],)).fetchone()
    assert internal.startswith("@snapshot/")
    assert not pg.execute("SELECT code FROM concept WHERE starts_with(code,'@snapshot/')").fetchall()
    assert internal not in {row["code"] for row in forms.views(pg, crystal=home, library=True)}
    public = [row["code"] for row in vocab.entries(pg, "kind", crystal=home)]
    assert "trial" in public and internal not in public
    team_kinds.store(pg, home, public, agent=None)
    assert team_kinds.as_state(pg, home)["allowed"] == public
    with pytest.raises(team_kinds.KindsError):
        team_kinds.store(pg, home, [internal], agent=None)
    assert internal not in json.dumps(exchange.package(pg, home))
    with pytest.raises(records.RecordError):
        records.commit(pg, [records.Item("atom", {"kind": internal, "label": {"en": "Hidden key"}})], agent=OWNER)


def test_upgrade_keeps_public_and_versioned_foreign_keys(pg, migrations_before):
    migration = "0051_crystal_ontology.sql"
    source = db.SQL_DIR / migration
    with migrations_before(migration):
        db.prepare(pg)
        home = crystals.main_id(pg)
        legacy = records.commit(pg, [records.Item("atom", {"kind": "note", "label": {"en": "Legacy"}})],
                                agent=OWNER).revisions[0]
        shutil.copyfile(source, db.SQL_DIR / migration)
        db.migrate(pg)

        # Reproduce the persisted layout of 0051 before installing 0054.
        request = local_request(False)
        pin = json.loads(request["lock"])
        raw = request["artifact"].encode()
        checksum = pin["ontology"]["sha256"]
        pg.execute("INSERT INTO ontology_snapshot VALUES (%s,%s,'{}')", (checksum, raw))
        keys = {}
        for concept in json.loads(raw)["concepts"]:
            scheme, code = concept["scheme"], concept["code"]
            keys[code] = internal = "@snapshot/" + digest(encode(concept))
            pg.execute("INSERT INTO concept VALUES (%s,%s,%s,'@snapshot',now())",
                       (scheme, internal, Jsonb({**concept, "code": internal})))
            pg.execute("INSERT INTO ontology_code VALUES (%s,%s,%s,%s,%s,'ontology')",
                       (checksum, scheme, code, internal, Jsonb(concept)))
        pg.execute("INSERT INTO crystal_ontology VALUES (%s,%s,1,%s)", (home, checksum, Jsonb(pin)))
        made = records.commit(pg, [records.Item("atom", {"ref": "@a", "kind": "trial", "label": {"en": "Trial"}}),
                                   records.Item("atom", {"ref": "@b", "kind": "hypothesis", "label": {"en": "H"}})],
                              [{"rel": "examines", "src": "@a", "dst": "@b"}], agent=OWNER)
    db.prepare(pg)
    # «Объект» and «Формула» join the schema, everything else in it is as it was
    now, was = (registry.document(pg, sha) for sha in (registry.state(pg, home)["digest"], checksum))
    assert registry.covers(now, was) and now["templates"] == was["templates"]
    assert {c["code"] for c in now["concepts"]} - {c["code"] for c in was["concepts"]} == {"object", "formula"}
    assert pg.execute("SELECT kind_reference,library_kind FROM atom WHERE id=%s", (legacy.record_id,)).fetchone() == (
        "note", "note")
    trial = made.revisions[0]
    assert pg.execute("SELECT kind_reference,library_kind FROM atom WHERE id=%s", (trial.record_id,)).fetchone() == (
        keys["trial"], None)
    assert pg.execute("SELECT rel_reference,library_rel FROM link WHERE id=%s", (made.links[0],)).fetchone() == (
        keys["examines"], None)
    assert pg.execute("SELECT content_hash FROM atom_revision WHERE id=%s", (trial.revision_id,)).fetchone() == (
        trial.content_hash,)
    with pytest.raises(psycopg.errors.ForeignKeyViolation):
        pg.execute("DELETE FROM concept WHERE scheme='kind' AND code='note'")
    with pytest.raises(psycopg.errors.ForeignKeyViolation):
        pg.execute("DELETE FROM ontology_reference WHERE scheme='kind' AND internal=%s", (keys["trial"],))
    with pytest.raises(psycopg.errors.ForeignKeyViolation):
        pg.execute("DELETE FROM ontology_reference WHERE scheme='rel' AND internal=%s", (keys["examines"],))
    records.retire_link(pg, made.links[0], agent=OWNER, reason="retire after upgrade")
