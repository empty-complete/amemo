"""The server is restarted, updated and restored from its backup by the documented ways; the members go on."""
import re

from live import HTTPError, check, log, sh, step, unique, wait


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
        files = server.sql("SELECT count(*) FROM object_version WHERE digest IS NOT NULL").strip()
        check(files not in ("", "0"), "the server holds no file before the copy (s01 uploads one)", files)
        printed = server.amemo("backup", "create", "--snapshot").stdout   # the text the operator reads
        found = re.search(r"amemo backup restore (\S+)", printed)
        check(found, "amemo backup create --snapshot does not print the path the restore takes", printed)
        path = found.group(1)
        check(path.startswith("/var/lib/amemo/backups/"), "the snapshot is not in the backups volume", printed)
        listed = server.amemo("backup", "list").stdout
        check(f"snapshot {path}" in listed, "amemo backup list does not show the snapshot", listed)
        log(f"snapshot: {path}, files: {files}")
    later = unique("После копии")
    with step("a record written after the copy"):
        later_ref = a.write(later)
        a.exchange()
        b.exchange()
    with step("restore with files as in «Restoring a backup»: the objects volume is a mount point"):
        server.run("stop", "amemo", "caddy")
        server.run("rm", "-f", "amemo")
        sh("docker", "volume", "rm", "amemo-team-objects")
        server.run("exec", "-T", "db", "dropdb", "-U", "amemo", "amemo")
        server.run("exec", "-T", "db", "createdb", "-U", "amemo", "amemo")
        done = server.run("run", "--rm", "amemo", "amemo", "backup", "restore", path)
        printed = done.stdout + done.stderr
        check(a.uid in printed, "amemo backup restore did not list the members of the copy", printed)
        server.up()
        after = server.sql("SELECT count(*) FROM object_version WHERE digest IS NOT NULL").strip()
        check(after == files, "the files of the copy did not come back", {"before": files, "after": after})
        listed = server.run("exec", "-T", "amemo", "sh", "-c", "ls -A /var/lib/amemo/objects").stdout.split()
        check(not [n for n in listed if n.endswith(".tmp")], "the restore left a temporary folder", listed)
        world.report.append(f"- restore of a snapshot with {after} file versions into the objects volume: ok")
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
        # the administrator has checked the members: the login by key is open again (docs, «Restoring a backup»)
        server.amemo("team", "admit")
        world.report.append(f"- the record written after the copy: Alex state `{a.remote()['state']}`, "
                            f"lost {a.remote()['lost']}")
        world.notes["kept"] = kept_ref
        world.notes["later"] = later_ref
        assert re.match(r"atm:", kept_ref)
