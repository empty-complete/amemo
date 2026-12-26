"""A person imports a bundle of own records into the server and then connects.

The server knows the person's uid as the author of the imported records, so an ordinary invitation refuses it
(identity_taken, reason known) and its code stays valid; an author invitation (amemo team invite --author UID)
admits it: the person becomes a member, the records keep their author, the access log says «joined as the author of
N imported records». Then the record versions (docs/superpowers/specs/2026-12-23-amemo-record-versions-design.md):
each own record imported on the server and then connected is one record in the list, the search and the map, it is
paired with its cloud copy by id («одинаковые» in the summary), and nothing own changed by connecting.
"""
import versions
from live import WORK, check, log, step, unique


def own_now(d) -> str:
    """The current revision of each own record of D, as one text to compare."""
    return d.sql("SELECT a.id, r.id FROM atom a JOIN atom_revision r ON r.atom_id = a.id AND r.n = "
                 f"(SELECT max(n) FROM atom_revision x WHERE x.atom_id = a.id) WHERE a.crystal = '{d.personal}' "
                 "ORDER BY 1")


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
        before = own_now(d)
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
    with step("own records imported, then connected: one record each, paired, nothing own changed"):
        d.exchange()
        for label in labels:
            for where in ("list", "search", "map"):
                n = versions.count_in(d, label, where)
                check(n == 1, f"«{label}» is {n} records in the {where} after importing and connecting", n)
        s = versions.summary(d)
        check(s["counts"]["same"] >= len(labels), "the imported records are not «одинаковые» in the summary", s)
        for ref in refs:
            check(versions.pair_of(d, ref), "an own record is not paired with its imported cloud copy", ref)
            check(d.sql(f"SELECT crystal FROM atom WHERE id = '{ref.removeprefix('atm:')}'").strip() == d.personal,
                  "an own record left the own crystal on connecting", ref)
        after = own_now(d)
        check(before == after, "connecting changed an own record", {"before": before[:300], "after": after[:300]})
        world.report.append(f"- bundle import, then connect: joined as the author of {joined} imported records; "
                            f"each one record in list, search and map, paired «одинаковые»; nothing own changed")
