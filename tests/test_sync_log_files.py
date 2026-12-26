"""П4.17 (0072, lit-29): on a server a new witness writes a journal row of kind revision for its revision, and a row
of sync_file written or changed writes a row of kind object for each object with a version of that digest — a member
who exchanged earlier sees a late check and a taken file. The tests run only in CI."""
from test_files_optional import cite, publish

pytest_plugins = ["test_team_service", "sync_support"]


def rows(server, kind, ref) -> int:
    return server.execute("SELECT count(*) FROM sync_log WHERE kind = %s AND ref = %s", (kind, ref)).fetchone()[0]


def test_p4_17_a_witness_and_a_taken_file_write_rows_of_the_journal(two):
    a, server = two["a"], two["server"]
    record, version = cite(a)
    publish(a, record)
    a.exchange()
    revision, obj = server.execute(
        "SELECT r.id, s.object_id FROM atom_revision r JOIN source s ON s.atom_revision_id = r.id "
        "WHERE r.atom_id = %s", (record,)).fetchone()
    before_revision, before_object = rows(server, "revision", revision), rows(server, "object", obj)
    with server.transaction():
        server.execute("INSERT INTO source_witness (revision_wire, position, person, verdict, checked_at, fits) "
                       "VALUES (%s, 0, %s, 'verified', now(), 'unsigned')", (revision, a.uid))
    assert rows(server, "revision", revision) == before_revision + 1
    with server.transaction():
        server.execute("UPDATE sync_file SET removed_at = now(), removed_by = %s WHERE digest = %s",
                       (a.uid, version.digest))
    assert rows(server, "object", obj) == before_object + 1
