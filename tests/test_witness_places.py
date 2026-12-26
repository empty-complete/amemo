"""Where the witness of a check is read (literature 7.5, 6.9; plan part lit-30b): a record without its file keeps the
author's status where it used to fall into review, and the own check of a member does not get lost. П7.5 (import,
review stats), П7.6 (the own check in a copy of a cloud crystal). The tests run only in CI."""
import json
import uuid

from amemo import bundle, db, moved, objects, records, review, sync, witness
from amemo.records import Item
from test_files_optional import TEXT, cite, publish
from test_service_write import MD, QUOTE

pytest_plugins = ["test_team_service", "sync_support"]

PERSON = "person:ann"
CHECKER = uuid.UUID("01900000-0000-7000-8000-0000000000c1")


def witnessed_record(conn, store, docs):
    """A verified fact citing a file, its source checked, and a witness of the check under its revision."""
    version = objects.ingest(conn, store, docs, MD, agent=PERSON)
    made = records.commit(conn, [Item("atom", {"kind": "fact", "label": {"ru": "Кронштейн на анкере"},
                                               "summary_plain": {"ru": "Кронштейн держится на анкере."},
                                               "sources": [{"object": f"obj:{version.object_id}",
                                                            "object_version": 1, "digest": version.digest,
                                                            "quote": QUOTE}]})], agent=PERSON).revisions[0]
    conn.execute("UPDATE source SET verdict = 'ok', page = 1, checked_at = now() WHERE atom_revision_id = %s",
                 (made.revision_id,))
    records.set_status(conn, "atom", made.record_id, "verified", agent=PERSON, reason="test")
    conn.execute("INSERT INTO source_witness (revision_wire, position, person, verdict, page, digest, quote_hash, "
                 "checked_at, fits) VALUES (%s, 0, %s, 'ok', 1, %s, %s, now(), 'unsigned')",
                 (made.revision_id, CHECKER, version.digest, witness.quote_hash(QUOTE)))
    return made, version


def test_p7_5_a_bundle_carries_the_witness_and_the_import_keeps_the_status_without_the_file(pg, pg2, store, store2,
                                                                                             docs, tmp_path):
    db.prepare(pg)
    made, version = witnessed_record(pg, store, docs)
    folder = tmp_path / "with-witness"
    bundle.export(pg, store=store, folder=folder, selection=bundle.Selection(refs=(f"atm:{made.record_id}",)),
                  agent=PERSON)
    assert json.loads((folder / "manifest.json").read_text(encoding="utf-8"))["format"] == "amem.bundle/4"
    [row] = [json.loads(line) for line in (folder / "atoms.jsonl").read_text(encoding="utf-8").splitlines()]
    [item] = row["revision"]["witnesses"]
    assert item["claim"]["quote"] == witness.quote_hash(QUOTE) and QUOTE not in json.dumps(item, ensure_ascii=False)
    db.prepare(pg2)
    bundle.import_(pg2, store2, folder, agent=PERSON)                  # the file itself is not in the bundle
    status, revision = pg2.execute("SELECT a.status, r.id FROM atom a JOIN atom_revision r ON r.atom_id = a.id "
                                   "WHERE a.kind = 'fact' ORDER BY r.n DESC LIMIT 1").fetchone()
    assert status != "needs_review"
    assert pg2.execute("SELECT count(*) FROM review_item WHERE reason = 'imported'").fetchone() == (0,)
    assert pg2.execute("SELECT verdict FROM source WHERE atom_revision_id = %s", (revision,)).fetchone() == \
        ("no_file",)
    assert pg2.execute("SELECT person, verdict FROM source_witness WHERE revision_wire = %s",
                       (revision,)).fetchall() == [(CHECKER, "ok")]


def test_p7_5_a_bundle_without_a_witness_stays_format_3_and_the_import_asks_as_before(pg, pg2, store, store2, docs,
                                                                                      tmp_path):
    db.prepare(pg)
    made, _ = witnessed_record(pg, store, docs)
    pg.execute("DELETE FROM source_witness")
    folder = tmp_path / "plain"
    bundle.export(pg, store=store, folder=folder, selection=bundle.Selection(refs=(f"atm:{made.record_id}",)),
                  agent=PERSON)
    assert json.loads((folder / "manifest.json").read_text(encoding="utf-8"))["format"] == "amem.bundle/3"
    db.prepare(pg2)
    bundle.import_(pg2, store2, folder, agent=PERSON)
    assert pg2.execute("SELECT status FROM atom WHERE kind = 'fact'").fetchone() == ("needs_review",)


def test_p7_5_review_stats_count_a_file_not_here_with_and_without_a_witness(pg, store, docs):
    db.prepare(pg)
    made, _ = witnessed_record(pg, store, docs)
    pg.execute("UPDATE source SET verdict = 'no_file', page = NULL, checked_at = now() WHERE atom_revision_id = %s",
               (made.revision_id,))
    sources = review.stats(pg)["sources"]
    assert sources["no_file_witnessed"] == 1 and sources["no_file"] == 0


def test_p7_6_the_own_check_in_a_cloud_copy_is_a_witness_row_and_goes_alone(two):
    a, b, server = two["a"], two["b"], two["server"]
    record, version = cite(a)
    publish(a, record, files={version.digest: False})            # the file stays with A (lit-29)
    a.exchange()
    b.exchange()
    local = b.conn.execute("SELECT object_id FROM object_version WHERE digest = %s", (version.digest,)).fetchone()[0]
    path = b.docs / "протокол.md"
    path.write_text(TEXT, encoding="utf-8")                      # B finds the same file and points to it
    moved.bind(b.conn, b.store, local, 1, path, agent=b.agent)
    [(verdict, person)] = b.conn.execute("SELECT verdict, person::text FROM source_witness").fetchall()
    assert verdict in witness.FOUND and person == str(b.uid)
    # source.verdict of the copy stays the server's
    assert b.conn.execute("SELECT state FROM sync_outbox WHERE witnesses <> '{}'").fetchone() == ("unsent",)
    b.exchange()
    assert server.execute("SELECT person::text FROM source_witness").fetchall() == [(str(b.uid),)]
    assert sync.get(b.conn, "team").state != "conflict"


def test_read8_live_witness_4_an_unchecked_witness_of_a_keyed_person_counts_nowhere(pg, store, docs):
    """A witness whose signature nobody could tie to the person, of a person whose key is known here, is not shown
    and does not count (literature 10.6). Without a known key the server's word still stands."""
    from amemo import cloud_file
    from amemo.maintenance import verify
    db.prepare(pg)
    made, _ = witnessed_record(pg, store, docs)
    pg.execute("UPDATE source SET verdict = 'no_file', page = NULL, checked_at = now() WHERE atom_revision_id = %s",
               (made.revision_id,))
    # a signature is there and nobody could check it («unsigned» is the row without one)
    pg.execute("UPDATE source_witness SET fits = 'unchecked', signed = '{}', sig = '\\x00'")
    assert review.stats(pg)["sources"]["no_file_witnessed"] == 1          # no key of the checker here: it stands
    pg.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, %s, 'checker-id', 'bound', "
               "'server')", (CHECKER, uuid.uuid4()))
    assert review.stats(pg)["sources"]["no_file_witnessed"] == 0
    assert cloud_file.witnesses(pg, made.revision_id) == {}
    assert not verify._witnessed(pg, made.revision_id, 0)
