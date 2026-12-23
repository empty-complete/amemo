"""A person imports a bundle of own records into the server and then connects (today's behaviour, it will change).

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
    with step("D connects; what happens to the own records today"):
        try:
            d.connect(server.invite(role="member"))
            connected = "connected"
        except Exception as e:                                  # noqa: BLE001 — today's behaviour is written down
            connected = f"refused: {e}"
        log(f"D: {connected}")
        observed = {label: {"own": d.count(label, d.personal),
                            "cloud": d.count(label) if d.team_id else None} for label in labels}
        log(f"observed: {observed}")
        same_ids = d.team_id and all(d.sql(f"SELECT crystal FROM atom WHERE id = '{r.removeprefix('atm:')}'").strip()
                                       == d.personal for r in refs)
        world.report.append(f"- bundle import, then connect (state that will change): {connected}; records "
                            f"{observed}; the own records keep their ids in the own crystal: {bool(same_ids)}")
        check(all(v["own"] >= 1 or (v["cloud"] or 0) >= 1 for v in observed.values()),
              "after importing a bundle and connecting, a record of D is in neither crystal", observed)
