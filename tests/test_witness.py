"""The witness of a check in the exchange (literature 10.6; plan part lit-30a): «I checked this quote against this
file» leaves with the record or after it, is kept by the server and reaches every member. П10.2 and П10.24 with the
service, П10.12, П10.21–П10.24, П10.32; a refused witness never refuses the record. The tests run only in CI."""
from amemo import sync, witness
from amemo.ids import uuid7
from sync_support import doc
from test_files_optional import cite, objects_sent, publish
from test_service_write import V1
from test_sync_server import body
from test_team_service import auth

pytest_plugins = ["test_team_service", "sync_support"]

QUOTE = "Опора выдержала нагрузку."


def checked(member) -> None:
    """The own check of the author found the quote on page 3 (as amemo's check writes it)."""
    member.conn.execute("UPDATE source SET verdict = 'ok', page = 3, checked_at = now() WHERE quote = %s "
                        "AND verdict IS NULL", (QUOTE,))


def wire_of(server, record):
    return server.execute("SELECT r.id FROM atom_revision r WHERE r.atom_id = %s ORDER BY n DESC LIMIT 1",
                          (record,)).fetchone()[0]


def witnesses_sent(member) -> list[dict]:
    return [w for s in member.transport.sent if s["path"].endswith("/sync/push")
            for u in s["json"]["units"] for w in u.get("witnesses") or []]


def test_p10_2_the_check_of_the_author_reaches_the_server_and_the_other_member(two):
    a, b, server = two["a"], two["b"], two["server"]
    checked(a)
    record, version = cite(a)
    checked(a)
    publish(a, record)
    checked(a)
    a.exchange()
    [sent] = witnesses_sent(a)
    claim = sent["claim"]                              # no keys in this test: it goes without a signature
    assert claim["verdict"] == "ok" and claim["page"] == 3 and claim["digest"] == version.digest
    assert claim["quote"] == witness.quote_hash(QUOTE) and QUOTE not in str(sent)   # the quote itself stays home
    wire = wire_of(server, record)
    assert server.execute("SELECT person::text, verdict, page, fits FROM source_witness WHERE revision_wire = %s",
                          (wire,)).fetchall() == [(str(a.uid), "ok", 3, "unsigned")]
    b.exchange()
    assert b.conn.execute("SELECT verdict, page, fits FROM source_witness WHERE revision_wire = %s",
                          (wire,)).fetchall() == [("ok", 3, "unsigned")]
    shown = witness.best(b.conn, wire, 0)
    assert shown["verdict"] == "ok" and shown["page"] == 3


def test_the_check_of_the_author_under_a_former_id_stays_the_check_of_the_author(two):
    """The id was changed and the crystal connected again: the record comes under the present id (sync._Apply._now),
    its check under the former one. Both ids identify the author of the record."""
    from amemo import cloud_file
    a, b, server = two["a"], two["b"], two["server"]
    record, _ = cite(a)
    checked(a)
    publish(a, record)
    checked(a)
    a.exchange()
    b.conn.execute("INSERT INTO person_was (uid) VALUES (%s)", (a.uid,))
    b.exchange()
    local, author = b.conn.execute(
        "SELECT r.id, c.person::text FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
        "WHERE coalesce(r.origin, r.id) = %s", (wire_of(server, record),)).fetchone()
    assert author == b.uid and b.conn.execute("SELECT person::text FROM source_witness").fetchall() == [(a.uid,)]
    assert cloud_file.witnesses(b.conn, local)[0]["by"] == "author"
    b.conn.execute("DELETE FROM person_was")
    assert cloud_file.witnesses(b.conn, local)[0]["by"] == "member"


def test_p10_24_p10_32_a_late_check_goes_alone_and_reaches_a_member_who_exchanged_before(two):
    a, b, server = two["a"], two["b"], two["server"]
    record, version = cite(a)
    publish(a, record)
    a.exchange()
    b.exchange()
    wire = wire_of(server, record)
    local = b.conn.execute("SELECT id FROM atom_revision WHERE coalesce(origin, id) = %s", (wire,)).fetchone()[0]
    # the own check of B with the file it got (as witness.recheck of lit-30b writes it)
    b.conn.execute("INSERT INTO source_witness (revision_wire, position, person, verdict, page, digest, quote_hash, "
                   "checked_at, fits) VALUES (%s, 0, %s, 'moved', 1, %s, %s, now(), 'unsigned')",
                   (wire, b.uid, version.digest, witness.quote_hash(QUOTE)))
    witness.queue(b.conn, sync.get(b.conn, "team"), [local], agent=b.agent)
    b.exchange()
    [unit] = [u for s in b.transport.sent if s["path"].endswith("/sync/push") for u in s["json"]["units"]]
    assert unit["records"] == [] and len(unit["witnesses"]) == 1
    assert b.conn.execute("SELECT state FROM sync_outbox WHERE witnesses <> '{}'").fetchone() == ("accepted",)
    assert server.execute("SELECT verdict FROM source_witness WHERE revision_wire = %s", (wire,)).fetchall() == \
        [("moved",)]
    a.exchange()                                        # the journal row of the witness brings the old revision again
    assert a.conn.execute("SELECT verdict FROM source_witness WHERE revision_wire = %s", (wire,)).fetchall() == \
        [("moved",)]


def unit_with(witnesses):
    rec = {"id": str(uuid7()), "revision": str(uuid7()), "n": 1, "payload": doc("Без файла")}
    return {"id": str(uuid7()), "records": [rec], "links": [], "witnesses": witnesses}, rec


def test_p10_21_a_witness_that_fits_nothing_is_refused_and_the_record_is_accepted(two):
    http, world, server = two["http"], two["world"], two["server"]
    bad = {"claim": {"record": str(uuid7()), "text": "vk1:x", "source": "0", "digest": "sha256:" + "ab" * 32,
                     "quote": "sha256:" + "cd" * 32, "verdict": "ok", "at": "2026-12-26T00:00:00Z"}}
    unit, rec = unit_with([bad, {"claim": {"verdict": "ok"}}])
    got = http.post(f"{V1}/sync/push", json={**body(server, unit), "features": ["cards", "files_optional"]},
                    headers=auth(world, "member")).json()["units"][0]
    assert got["state"] == "accepted" and got["witnesses"] == ["refused", "refused"]
    assert server.execute("SELECT count(*) FROM atom WHERE id = %s", (rec["id"],)).fetchone() == (1,)


def test_p10_22_more_witnesses_than_the_limit_are_413(two):
    from amemo import limits
    http, world, server = two["http"], two["world"], two["server"]
    unit, _ = unit_with([{"claim": {}}] * (limits.WITNESSES_UNIT + 1))
    got = http.post(f"{V1}/sync/push", json=body(server, unit), headers=auth(world, "member"))
    assert got.status_code == 413 and got.json()["code"] == "too_large"


def test_p10_23_a_model_token_keeps_no_witness(two):
    a, http, world, server = two["a"], two["http"], two["world"], two["server"]
    record, _ = cite(a)
    checked(a)
    publish(a, record)
    checked(a)
    a.exchange()
    [sent] = witnesses_sent(a)
    unit = {"id": str(uuid7()), "records": [], "links": [], "witnesses": [sent]}
    # the document stayed with A, so the crystal answers only programs that know a version without its file
    got = http.post(f"{V1}/sync/push", json={**body(server, unit), "features": ["cards", "files_optional"]},
                    headers={**auth(world, "member"), "X-Amemo-Agent": "model:bot"}).json()["units"][0]
    assert got["witnesses"] == ["refused"]


def test_p10_12_witnesses_go_down_only_to_a_client_that_named_files_optional(two):
    a, http, world = two["a"], two["http"], two["world"]
    record, _ = cite(a)
    checked(a)
    publish(a, record)
    checked(a)
    a.exchange()

    def page(features):
        params = {"features": features} if features else {}
        return http.get(f"{V1}/sync/changes", params=params, headers=auth(world, "reader")).json()

    # the document stayed with A: a program that does not know a version without its file is asked to update instead
    assert "documents" not in page(None) and "witnesses" not in str(page(None))
    assert "documents" not in page("cards") and "witnesses" not in str(page("cards"))
    revisions = [d for d in page("cards,files_optional")["documents"] if d["type"] == "revision"]
    assert [len(d.get("witnesses") or []) for d in revisions] == [1]


def test_a_record_without_a_check_carries_no_witness(two):
    a = two["a"]
    record, _ = cite(a)
    publish(a, record)
    a.exchange()
    assert witnesses_sent(a) == [] and objects_sent(a)
