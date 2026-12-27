"""Mixed versions, one side: a client of the older main (4b915f6d, CLOUD_VENV_OLD) with this server.

The older client exchanges as before; versions of this build (an own version, a proposal) do not double or lose a
record in its copy; what it writes reaches the others.

An amemo reads the ontology of an earlier core, not of a later one: then its exchange stops with «update amemo»
(tests/test_core_upgrade.py), and there is nothing to cross here. 4b915f6d has core 2.1.0 and this build 2.2.x; no
release before 0.1.0a19 exchanges at all, so from the next release on OLD is the tag of the last one. A core that
changed words alone is named by the release it repeats (packs.SAME_CODES), so the version a schema names is compared."""
from live import check, log, sh, step, unique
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
         {"*": {"asked": 2, "review": 1}}, run)


def core(python) -> str:
    # from its own folder: in the checkout Python would import the amemo of the checkout
    return sh(python, "-c", "from amemo.ontology import artifact as a; print(a.builtin('core')[0]['ontology']['core'])",
              cwd=python.parent).stdout.strip()


def run(world):
    theirs, ours = (core(world.venvs[v] / "bin" / "python") for v in ("old", "branch"))
    if theirs != ours:
        log(f"mixed 1 is left out: the older client has core {theirs}, this server {ours}")
        world.report.append(f"- mixed 1 left out: the older client has core {theirs}, this server {ours}")
        return
    scenario_older_client(world)
