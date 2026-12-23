"""Mixed versions, one side: a client of the older main (4b915f6d, CLOUD_VENV_OLD) with this server.

The older client exchanges as before; versions of this build (an own version, a proposal) do not double or lose a
record in its copy; what it writes reaches the others."""
from live import check, step, unique
from versions import body_lines, count_in, edit_note, own, part, send, write_note


def scenario_older_client(world):
    def run(w):
        old = w.member("m1o", "Олег", venv="old")
        new = w.member("m1n", "Нина")
        label, theirs = unique("Запись для старого"), unique("Запись старого клиента")
        with step("older client: records cross both ways"):
            cloud = write_note(new, label, [f"{label}: раз", f"{label}: два"])
            new.exchange()
            old.exchange()
            check(old.has(cloud), "the older client does not get a record of this build", cloud)
            ref = write_note(old, theirs, [f"{theirs}: текст"])
            old.exchange()
            new.exchange()
            check(new.has(ref), "a record of the older client does not reach this build", ref)
        with step("older client: Нина keeps an own version and proposes it; the older copy stays one record"):
            mine = own(new, cloud)
            edit_note(new, mine, lines=[f"{label}: раз", f"{label}: два от Нины"])
            send(new, mine)
            old.exchange()
            check(count_in(old, label, "list") == 1, "the older client shows the record twice after a proposal")
            check(body_lines(old, cloud) == [f"{label}: раз", f"{label}: два"], "a proposal changed the main text "
                  "for the older client")
            remote = old.remote()
            check(remote.get("state") not in ("conflict", "stopped"), "the older client's exchange stopped", remote)
        with step("older client: Олег edits the main text; Нина sees it newer, nothing lost"):
            edit_note(old, cloud, lines=[f"{label}: раз от Олега", f"{label}: два"])
            old.exchange()
            new.exchange()
            w.look(new)
            v = new.get(f"/api/v1/records/{mine}")["versions"]
            got = v["other"]
            # while her proposal waits the strip says «ваша версия ждёт решения» (suggested_mine); the newer main is
            # still there to take or merge
            check(got and got["state"] in ("apart_clean", "apart_same", "newer", "suggested_mine")
                  and (v.get("can", {}).get("merge") or v.get("can", {}).get("update")), "Нина does not see the "
                  "older client's edit as a newer cloud text", v)
    part(world, "mixed 1", "an older client with the new server",
         {"*": {"summary": 1, "strip": 1, "review": 1}}, run)


def run(world):
    scenario_older_client(world)
