"""The live cloud check: python3 tests/cloud/run.py prepare | main | upgrade (README.md in this folder).

prepare — .env.team and the test Caddyfile in the checkout (before the documented build); main — amemo init && amemo
team init, up, then the scenarios s*.py in order and the version scenarios v*.py (each part runs even when one
before it failed); versions — p*.py (5000 records), m*.py (an older client), r*.py (the server rebuilt, last);
walk — w*.py, the random walk of three computers for the seeds of CLOUD_WALK_SEEDS; older-server — o*.py, this
client with a server built from CLOUD_OLD_REPO; upgrade — the same from a checkout of 0.1.0a18, then u*.py;
release — the release target (built before with CLOUD_TARGET=release) only up to a healthy service.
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
                         teardown=finished)
    if what == "versions":                                   # 5000 records, an older client, the server rebuilt
        venvs = {"branch": Path(os.environ["CLOUD_VENV"]), "old": Path(os.environ["CLOUD_VENV_OLD"])}
        return live.main(scenarios("p") + scenarios("m") + scenarios("r"),
                         setup=lambda: started(live.Server(), venvs), teardown=finished)
    if what == "walk":                                       # the random walk, one seed per job (CLOUD_WALK_SEEDS)
        venvs = {"branch": Path(os.environ["CLOUD_VENV"])}
        return live.main(scenarios("w"), setup=lambda: started(live.Server(), venvs), teardown=finished)
    if what == "older-server":                               # this client with a server of the older main
        repo = Path(os.environ["CLOUD_OLD_REPO"])
        venvs = {"branch": Path(os.environ["CLOUD_VENV"])}

        def older():
            server = live.Server(repo)
            server.prepare()
            with live.step("the older main: its own documented build"):
                server.build()
            return started(server, venvs)
        return live.main(scenarios("o"), setup=older, teardown=finished)
    if what == "upgrade":
        repo = Path(os.environ["CLOUD_A18_REPO"])
        venvs = {"a18": Path(os.environ["CLOUD_VENV_A18"]), "a18q": Path(os.environ["CLOUD_VENV_A18Q"])}

        def setup():
            server = live.Server(repo)
            server.prepare()
            with live.step("0.1.0a18: the documented build of the release"):
                server.build()
            return started(server, venvs)
        return live.main(scenarios("u"), setup=setup)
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
