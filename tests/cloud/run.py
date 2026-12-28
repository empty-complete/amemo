"""The live cloud check: python3 tests/cloud/run.py prepare | main | upgrade (README.md in this folder).

prepare — .env.team and the test Caddyfile in the checkout (before the documented build); main — amemo init && amemo
team init, up, then the scenarios s*.py in order and the version scenarios v*.py (each part runs even when one
before it failed); versions — m*.py (a released client), p*.py (5000 records), r*.py (the server rebuilt, last);
walk — w*.py, the random walk of three computers for the seeds of CLOUD_WALK_SEEDS; older-server — o*.py, this
client with a server built from CLOUD_OLD_REPO; upgrade — the scenario u* for the release in FROM;
release — the release target (built before with CLOUD_TARGET=release) only up to a healthy service;
small FIRST-LAST — the release target built from the wheels of the branch (AMEMO_WHEELS=1, the job cloud-small) at
1 GB: the image names «wheels», every migration of the checkout is applied, then the scenarios of the range (s01-s09
in order, the first failure stops them; s10-s29 and l* each on its own people, all run and the end names those that
failed); the greatest anon of the server together over 800 MiB fails the job;
load NAME — small for one load scenario (l01_exchange), the same checks.
"""
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import live  # noqa: E402

HERE = Path(__file__).parent


def scenarios(prefix: str) -> list[str]:
    only = os.environ.get("CLOUD_ONLY")                       # a comma list of scenario names, for a quick rerun
    names = sorted(p.stem for p in HERE.glob(f"{prefix}[0-9][0-9]_*.py"))
    return [n for n in names if not only or n in only.split(",")]


ANON_LIMIT = 800 << 20                                         # of 1 GB the system of a real server takes its part
ORDERED = ("s0",)                                             # s01-s09 depend on one another: the first failure stops


def pick(first: str, last: str | None = None) -> list[str]:
    """Scenario names from first to last by their number (s10-s29: «s10» and «s29»; one name: only it)."""
    last = last or first
    prefix = first[0]
    names = scenarios(prefix)
    low, high = int(first[1:3]), int(last[1:3])
    return [n for n in names if low <= int(n[1:3]) <= high]


def wheels_server(venvs: dict) -> live.World:
    """The release target from the wheels of the branch, as an operator builds it before a tag (docs/team-server.md,
    «Before a release»): the image says «wheels», and the base has every migration of this checkout."""
    server = live.Server()
    world = started(server, venvs)
    with live.step("the image holds the wheels of this branch and the base every migration of the checkout"):
        written = server.run("exec", "-T", "amemo", "cat", "/usr/share/amemo/version").stdout.strip()
        live.check(written.endswith(" wheels"), "the image does not say it holds the wheels of the branch", written)
        applied = set(server.sql("SELECT name FROM schema_migrations").split())
        files = {p.name for p in (live.ROOT / "amemo" / "sql").glob("[0-9][0-9][0-9][0-9]_*.sql")}
        live.check(applied == files, "the base of the server does not have exactly the migrations of the checkout",
                   {"missing": sorted(files - applied), "extra": sorted(applied - files)})
        world.report.append(f"- image: {written}; {len(applied)} migrations applied, as many as the checkout has")
    return world


def small_finished(world: live.World) -> int:
    """The greatest memory of every container for the summary; over 800 MiB of anon together fails the job."""
    world.server.peak()
    rows, ok = world.server.peak_report(ANON_LIMIT)
    world.report += rows
    if not ok:
        live.log(f"::error title=memory::{rows[-1].lstrip('- ')}")
    return finished(world) + (0 if ok else 1)


def started(server: live.Server, venvs: dict) -> live.World:
    with live.step("amemo init && amemo team init — the first administrator invitation"):
        link = server.init()
    with live.step("up -d --wait — Caddy answers over HTTPS"):
        server.up()
    with live.step("the three containers run within 1 GB together"):
        limits = server.limits()
    world = live.World(server, venvs)
    world.report.append("- memory limits: " + ", ".join(f"{k} {v >> 20} MiB" for k, v in sorted(limits.items()))
                        + f" (together {sum(limits.values()) >> 20} MiB)")
    world.notes["admin_link"] = link
    return world


def finished(world: live.World) -> int:
    """Memory of the containers, and the table of the version scenarios: the number of those that failed."""
    import versions

    stats(world)
    return versions.report(world)


def stats(world: live.World) -> None:
    rows = world.server.stats()
    world.report.append("\n| container | memory | CPU |\n|---|---|---|")
    world.report += [f"| {r.get('Name')} | {r.get('MemUsage')} | {r.get('CPUPerc')} |" for r in rows]
    (live.WORK / "stats.json").write_text(json.dumps(rows, indent=1))


def main(argv: list[str]) -> int:
    what = argv[0] if argv else "main"
    if what == "prepare":
        live.Server(Path(argv[1]) if len(argv) > 1 else live.ROOT).prepare()
        return 0
    if what == "main":                                       # the scenarios s*, then the versions v* (part 6)
        venvs = {"branch": Path(os.environ["CLOUD_VENV"])}
        return live.main(scenarios("s") + scenarios("v"), setup=lambda: started(live.Server(), venvs),
                         teardown=finished, go_on=True, chains=(*ORDERED, "v"))
    if what == "versions":                                   # the released client joins before the large import
        venvs = {"branch": Path(os.environ["CLOUD_VENV"]), "old": Path(os.environ["CLOUD_VENV_OLD"])}
        return live.main(scenarios("m") + scenarios("p") + scenarios("r"),
                         setup=lambda: started(live.Server(), venvs), teardown=finished)
    if what == "walk":                                       # the random walk, one seed per job (CLOUD_WALK_SEEDS)
        venvs = {"branch": Path(os.environ["CLOUD_VENV"])}
        return live.main(scenarios("w"), setup=lambda: started(live.Server(), venvs), teardown=finished)
    if what == "older-server":                               # this client with the released server
        repo = Path(os.environ["CLOUD_OLD_REPO"])
        venvs = {"branch": Path(os.environ["CLOUD_VENV"])}

        def older():
            server = live.Server(repo)
            server.prepare()
            with live.step("the release tag: its own documented build"):
                server.build()
            return started(server, venvs)
        return live.main(scenarios("o"), setup=older, teardown=finished)
    if what == "upgrade":
        release = os.environ["FROM"]
        selected = {"0.1.0a18": "u01_from_a18", "0.1.0a19": "u02_from_a19"}[release]
        live.check(selected in scenarios("u"), f"missing upgrade scenario for {release}: {selected}")
        repo = Path(os.environ["CLOUD_UPGRADE_REPO"])
        venvs = {"first": Path(os.environ["CLOUD_VENV_FIRST"]), "second": Path(os.environ["CLOUD_VENV_SECOND"])}

        def setup():
            server = live.Server(repo)
            server.prepare()
            with live.step(f"{release}: the documented build of the release"):
                server.build()
            return started(server, venvs)
        return live.main([selected], setup=setup)
    if what in ("small", "load"):                             # the release image from the wheels, 1 GB
        venvs = {"branch": Path(os.environ["CLOUD_VENV"])}
        live.check(len(argv) == 2, "small FIRST-LAST or load NAME")
        chosen = pick(*argv[1].split("-"))
        if not chosen:                                       # a range with no scenario yet: the image and memory
            live.log(f"no scenario in {argv[1]} yet: only the image, the migrations and the memory are checked")
        go_on = not argv[1].startswith(ORDERED)
        return live.main(chosen, setup=lambda: wheels_server(venvs), teardown=small_finished, go_on=go_on)
    if what == "release":
        return live.main([], setup=released, teardown=stats)
    raise SystemExit(f"unknown: {what}")


def released() -> live.World:
    """The release target (docker-compose.team.yml by default) built with the last amemo on PyPI: only up to a
    healthy service over HTTPS, and the image names the version it installed."""
    server = live.Server()
    world = started(server, {})
    wanted = os.environ["CLOUD_AMEMO_VERSION"]
    with live.step("the image wrote down the version it installed from PyPI"):
        written = server.run("exec", "-T", "amemo", "cat", "/usr/share/amemo/version").stdout.strip()
        live.check(written == f"{wanted} pypi", "the image does not name the released version", written)
        ui = live.sh("curl", "-fsSL", "--cacert", str(server.ca), "-o", "/dev/null", "-w", "%{http_code}",
                     f"{live.URL}/ui", quiet=True).stdout
        live.check(ui == "200", "the web interface of the released package is not served", ui)
        world.report.append(f"- release target: amemo {wanted} from PyPI, healthy over HTTPS, /ui answers")
    return world


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
