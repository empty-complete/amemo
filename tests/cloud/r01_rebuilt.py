"""Version 4: the server was restored from a backup, then rebuilt from a bundle. Runs last: it replaces the server.

Backup: the connection goes on; what the server lost is a line «есть только у вас»; the pairs and answers hold.
Bundle: one question when connecting, «это тот же кристалл, созданный заново?»; yes — the pairs move by record id,
earlier answers hold (kept by version key). (The check: «Asked: 1».)
"""
from live import check, log, sh, step, unique
from versions import body_lines, edit_note, graph, keep, other, own, part, strip, wire_id, write_note


def three(label: str) -> list[str]:
    return [f"{label}: раз", f"{label}: два", f"{label}: три"]


def scenario_4(world):
    def run(w):
        server = world.server
        a, b = w.member("v4a", "Антон"), w.member("v4b", "Божена")
        x, y = unique("Узел до копии"), unique("Узел с ответом")
        with step("4: Божена keeps own versions of two cloud notes and answers «Оставить мою» on one"):
            xa, ya = write_note(a, x, three(x)), write_note(a, y, three(y))
            a.exchange()
            b.exchange()
            xm, ym = own(b, xa), own(b, ya)
            edit_note(a, ya, lines=three(y) + ["от Антона"])
            a.exchange()
            b.exchange()
            keep(b, ym)
        with step("4: a snapshot; then Антон edits x, Божена receives it; the server is restored from the copy"):
            path = server.snapshot()
            edit_note(a, xa, lines=[f"{x}: после копии"] + three(x)[1:])
            a.exchange()
            b.exchange()
            server.restore(path)
        with step("4: the connection goes on: «есть только у вас» for what the server lost; pairs and answer hold"):
            b.exchange(ok=(200, 401, 403, 409, 503))
            log(f"after the restore: {b.remote().get('state')}: {b.remote().get('error')}")
            b.request("DELETE", f"/api/v1/crystals/{b.team_id}/remote", ok=(200, 204, 401, 403, 409, 503))
            b.connect(server.invite(member=b.uid))                # «Backup: reconnect» (the check)
            b.exchange()
            w.look(b)
            g = graph(b, xm)
            check(any(n.get("only_yours") for n in g["nodes"] if n["line"] != g["versions"][0]["id"]),
                  "the cloud revision the server lost is not shown as «есть только у вас»", g["nodes"][:6])
            check((other(b, ym) or {}).get("kept"), "the answer «Оставить мою» did not hold after the restore",
                  strip(b, ym))
            check(body_lines(b, xm) == three(x), "my own text changed after the restore")
            check(b.remote().get("lost"), "the crystal does not count what only Божена has", b.remote())
        with step("4: «Отправить снова» — one button for all: the server has the lost revision again"):
            b.request("POST", f"/api/v1/crystals/{b.team_id}/sync", {"action": "resend_lost"})
            b.exchange()
            g = graph(b, xm)
            check(not any(n.get("only_yours") for n in g["nodes"] if n["line"] != g["versions"][0]["id"]),
                  "after sending again the cloud line is still «есть только у вас»", g["nodes"][:6])
            check(not b.remote().get("lost"), "after sending again something is still only Божена's", b.remote())
            kept = server.sql("SELECT r.payload->'body'->>'ru' FROM atom_revision r WHERE r.atom_id = "
                              f"'{wire_id(b, xa).removeprefix('atm:')}' ORDER BY r.n DESC LIMIT 1")
            check(f"{x}: после копии" in kept, "the server does not have the lost revision again", kept)
        with step("4: the server is created again from a bundle of its crystal: one question, the pairs move"):
            server.amemo("export", "/var/lib/amemo/backups/v4.zip")
            server.run("stop", "amemo", "caddy")
            server.run("rm", "-f", "amemo")
            sh("docker", "volume", "rm", "amemo-team-objects")
            server.run("exec", "-T", "db", "dropdb", "-U", "amemo", "amemo")
            server.run("exec", "-T", "db", "createdb", "-U", "amemo", "amemo")
            world.notes["admin_link"] = server.init()
            server.up()
            server.amemo("import", "/var/lib/amemo/backups/v4.zip", "--apply")
            link = server.invite(role="member")
            from live import LINK
            url, code = LINK.fullmatch(link).groups()
            b.request("DELETE", f"/api/v1/crystals/{b.team_id}/remote")
            seen = b.post("/api/v1/remotes/preview", {"url": url, "code": code})
            log(f"preview: {seen}")
            check(seen.get("rebuilt"), "connecting to the rebuilt server does not ask «тот же кристалл, созданный "
                  "заново?»", seen)
            made = b.post("/api/v1/remotes", {"url": url, "code": code, "label": seen.get("label"), "rebuilt": True})
            b.team_id = made["crystal"]["id"]
            b.idle()
            b.exchange()
            w.look(b)
            check(other(b, xm), "after «тот же кристалл» my own version has no pair with the rebuilt crystal",
                  strip(b, xm))
            check((other(b, ym) or {}).get("kept"), "the earlier answer did not hold on the rebuilt crystal",
                  strip(b, ym))
    part(world, "4", "the server was rebuilt from a backup or a bundle",
         {"v4b": {"asked": 2, "review": 0}, "v4a": {"asked": 0, "review": 0}}, run)


def run(world):
    scenario_4(world)
