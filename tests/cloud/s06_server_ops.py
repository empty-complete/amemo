"""The server is restarted, updated and restored from its backup by the documented ways; the members go on."""
import re

from live import HTTPError, check, log, step, unique, wait


def round_trip(world, what: str) -> None:
    a, b = world.members["alex"], world.members["bella"]
    label = unique(f"После: {what}")
    ref = a.write(label)
    a.exchange()
    b.exchange()
    check(b.has(ref), f"after {what} a record of A does not reach B", {"alex": a.remote(), "bella": b.remote()})


def run(world):
    a, b, server = world.members["alex"], world.members["bella"], world.server
    with step("restart: the members go on without anything to do"):
        server.run("restart")
        server.up()
        round_trip(world, "a restart")
    with step("update as in «Updating»: build, backup, up"):
        server.build()
        server.amemo("backup", "create")
        server.up()
        round_trip(world, "an update")
    kept = unique("До копии")
    with step("a backup the restore will use"):
        kept_ref = a.write(kept)
        a.exchange()
        b.exchange()
        out = server.amemo("backup", "create").stdout
        listed = server.amemo("backup", "list").stdout
        name = listed.strip().splitlines()[-1].split()[0]
        log(f"backup: {out.strip()} / {name}")
    later = unique("После копии")
    with step("a record written after the copy"):
        later_ref = a.write(later)
        a.exchange()
        b.exchange()
    with step("restore as in «Restoring a backup»"):
        server.run("stop", "amemo", "caddy")
        server.run("exec", "-T", "db", "dropdb", "-U", "amemo", "amemo")
        server.run("exec", "-T", "db", "createdb", "-U", "amemo", "amemo")
        done = server.run("run", "--rm", "amemo", "amemo", "backup", "restore", f"/var/lib/amemo/backups/{name}.json")
        printed = done.stdout + done.stderr
        check(a.uid in printed, "amemo backup restore did not list the members of the copy", printed)
        server.up()
    with step("the members are told plainly what to do"):
        for m in (a, b):
            m.exchange(ok=(200, 401, 403, 409))
            remote = m.remote()
            log(f"{m.name}: {remote['state']}: {remote['error']}")
            check(remote["state"] in ("revoked", "history_changed", "other_server"),
                  f"after a restore the device of {m.name} goes on as if nothing happened", remote)
            check(remote["error"] or remote["state"] == "revoked", f"{m.name} is not told what happened", remote)
        world.report.append(f"- after a restore: Alex `{a.remote()['state']}`, Bella `{b.remote()['state']}`")
    with step("device invitations as amemo backup restore says; the members connect again, nothing doubles"):
        for m in (a, b):
            link = server.invite(member=m.remote()["member"] or m.uid)
            try:
                m.connect(link)
                how = "connected again over the kept copy"
            except HTTPError as e:
                log(f"{m.name}: connecting again over the copy: {e}")
                check(e.code in ("already_connected", "crystal_taken"), f"{m.name} cannot connect again after a "
                      "restore and is not told why", e.body)
                m.request("DELETE", f"/api/v1/crystals/{m.team_id}/remote")
                m.connect(link)
                how = f"had to disconnect first ({e.code})"
            world.report.append(f"- {m.name} after the restore: {how}")
            m.exchange()
            wait(f"the copy of {m.name} is in order after the restore",
                 lambda m=m: m.remote()["state"] in ("in_sync", "partial"), timeout=60)
            check(m.count(kept) == 1, f"{m.name} has the record from before the copy not exactly once",
                  m.count(kept))
            check(m.count(later) == 1, f"{m.name} lost or doubled the record written after the copy",
                  m.count(later))
        world.report.append(f"- the record written after the copy: Alex state `{a.remote()['state']}`, "
                            f"lost {a.remote()['lost']}")
        world.notes["kept"] = kept_ref
        world.notes["later"] = later_ref
        assert re.match(r"atm:", kept_ref)
