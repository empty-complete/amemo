"""The live cloud check: python3 tests/cloud/run.py prepare | main | upgrade (README.md in this folder).

prepare — .env.team and the test Caddyfile in the checkout (before the documented build); main — amemo init && amemo
team init, up, then the scenarios s*.py in order; upgrade — the same from a checkout of 0.1.0a18, then u*.py.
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
    world = live.World(server, venvs)
    world.notes["admin_link"] = link
    return world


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
    if what == "main":
        venvs = {"branch": Path(os.environ["CLOUD_VENV"])}
        return live.main(scenarios("s"), setup=lambda: started(live.Server(), venvs), teardown=stats)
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
    raise SystemExit(f"unknown: {what}")


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
