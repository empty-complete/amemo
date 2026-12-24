"""A person imports a bundle of own records into the server and then connects.

The server knows the person's uid as the author of the imported records, so an ordinary invitation refuses it
(identity_taken, reason known) and its code stays valid; an author invitation (amemo team invite --author UID)
admits it: the person becomes a member, the records keep their author, the access log says «joined as the author of
N imported records». Where the own records end up afterwards is the state that will change:

STATE THAT WILL CHANGE: docs/superpowers/specs/2026-12-23-amemo-record-versions-design.md gives a record one identity
across the own and the cloud crystal. Until then this scenario writes down what happens and checks only that nothing
is lost; when the record versions land, replace the observations with the assertions of that design.
"""
from live import WORK, check, log, step, unique


def run(world):
    server = world.server
    d = world.member("dana", "Дана")
    labels = [unique("Своя запись"), unique("Ещё своя")]
    with step("D writes records in the own crystal and exports them as a bundle"):
        refs = [d.write(label, crystal=d.personal) for label in labels]
        bundle = WORK / "dana.zip"
        bundle.unlink(missing_ok=True)
        args = ["export", str(bundle)]
        for ref in refs:
            args += ["--ref", ref]
        d.cli(*args)
        check(bundle.is_file(), "amemo export made no bundle")
    with step("the operator imports the bundle into the server"):
        server.run("cp", str(bundle), "amemo:/var/lib/amemo/state/dana.zip")
        out = server.amemo("import", "/var/lib/amemo/state/dana.zip", "--apply")
        log(out.stdout)
        on_server = [server.sql(f"SELECT count(DISTINCT a.id) FROM atom a JOIN atom_revision r ON r.atom_id = a.id "
                                f"WHERE r.payload->'label'->>'ru' = '{label}'").strip() for label in labels]
        check(all(n == "1" for n in on_server), "the imported records are not on the server once each", on_server)
    with step("an ordinary invitation refuses D's uid, the author is listed, an author invitation admits it"):
        from live import HTTPError
        ordinary = server.invite(role="member")
        try:
            d.connect(ordinary)
            refused = None
        except HTTPError as e:
            refused = e
        check(refused is not None and refused.status == 409 and refused.code == "identity_taken"
              and isinstance(refused.body, dict) and refused.body.get("reason") == "known",
              "an ordinary invitation did not refuse the uid of an author with identity_taken (known)",
              refused and refused.body)
        used = server.sql("SELECT count(*) FROM invitation WHERE used_at IS NOT NULL").strip()
        listed = server.amemo("team", "members").stdout
        log(listed)
        d.connect(server.invite(role="member", author=d.uid))
        check(server.sql("SELECT count(*) FROM invitation WHERE used_at IS NOT NULL").strip() == str(int(used) + 1),
              "the refused ordinary code was used up, or the author invitation was not used")
        joined = server.sql(f"SELECT detail->>'as_author' FROM access_log WHERE action = 'join' "
                            f"AND person = '{d.uid}'").strip()
        check(joined.isdigit() and int(joined) >= len(labels),
              "the access log does not say D joined as the author of the imported records", joined)
        role = server.sql(f"SELECT role FROM member WHERE person = '{d.uid}' AND removed_at IS NULL").strip()
        check(role == "member", "D is not a member under the own uid", role)
        keys = ", ".join(f"'{r}'" for r in refs)
        authors = server.sql("SELECT string_agg(DISTINCT value, ',') FROM changeset c, "
                             "jsonb_each_text(c.check_report->'author_persons') WHERE c.check_report->>'format' = "
                             f"'amem.import/1' AND key IN ({keys})").strip()
        check(authors == d.uid, "the import does not name D as the author of the records", authors)
    with step("D writes into the cloud crystal: the record reaches the server under D's uid"):
        later = unique("Запись после входа")
        d.write(later)
        d.exchange()
        person = server.sql("SELECT DISTINCT c.person FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
                            f"WHERE r.payload->'label'->>'ru' = '{later}'").strip()
        check(person == d.uid, "a record of D reached the server under another person", person)
    with step("what happens to the own records today (state that will change)"):
        observed = {label: {"own": d.count(label, d.personal), "cloud": d.count(label)} for label in labels}
        log(f"observed: {observed}")
        same_ids = all(d.sql(f"SELECT crystal FROM atom WHERE id = '{r.removeprefix('atm:')}'").strip()
                       == d.personal for r in refs)
        world.report.append(f"- bundle import, then connect: joined as the author of {joined} imported records; "
                            f"records (state that will change) {observed}; the own records keep their ids in the "
                            f"own crystal: {bool(same_ids)}")
        check(all(v["own"] >= 1 or v["cloud"] >= 1 for v in observed.values()),
              "after importing a bundle and connecting, a record of D is in neither crystal", observed)
