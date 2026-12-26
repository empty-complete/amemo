"""The version of amemo in a Docker image (Dockerfile), written down in /usr/share/amemo/version.

    python image_version.py checkout DIR    prints the version of the checkout (DIR/__init__.py), nothing else
    python image_version.py sources         after pip install of the checkout: writes «<version> sources»
    python image_version.py release DIR [--older-ok]
                                            after pip install of amemo[web]==<version> from PyPI: writes
                                            «<version> pypi», says in one line which version was installed and, when
                                            the checkout DIR is not that release, warns that the image holds the
                                            released package and names the target that builds the sources

    python image_version.py wheel DIR NAME  prints the one wheel NAME-*-py3-none-any.whl in DIR (amemo, amemo_web)
    python image_version.py wheels DIR      after pip install of the wheels of the branch (AMEMO_WHEELS=1): writes
                                            «<version> wheels»; stops when one .py or .sql file of the checkout DIR
                                            is not in the installed package byte for byte, or when the package has a
                                            migration the checkout lacks

A checkout ahead of its release builds the release it names, with a warning, unless the checkout has migrations the
package lacks: a server that followed these sources already has them, and the older package would refuse its base
(«the code is older than the base») and restart in a loop. Then the build stops and names the release tag and the
target web. --older-ok (the Dockerfile passes it when AMEMO_VERSION names the version, as CI does) skips the stop.
The comparison needs no git: every .py and .sql file of the checkout must be in the installed package, byte for byte.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

RECORD = Path("/usr/share/amemo/version")


def checkout_version(folder: Path) -> str:
    found = re.search(r'^__version__ = "([^"]+)"$', (folder / "__init__.py").read_text(encoding="utf-8"), re.M)
    if not found:
        sys.exit(f"{folder}/__init__.py: no line __version__ = \"…\"")
    return found.group(1)


def installed() -> tuple[str, Path]:
    import amemo

    return amemo.__version__, Path(amemo.__file__).parent


def differences(checkout: Path, package: Path) -> list[str]:
    """Files of the checkout that the installed package lacks or holds otherwise (.py and .sql: the code)."""
    out = []
    for path in sorted(checkout.rglob("*")):
        if path.suffix not in (".py", ".sql") or "__pycache__" in path.parts:
            continue
        rel = path.relative_to(checkout)
        other = package / rel
        if not other.is_file() or other.read_bytes() != path.read_bytes():
            out.append(rel.as_posix())
    return out


def missing_migrations(checkout: Path, package: Path) -> list[str]:
    """Migrations (sql/*.sql) of the checkout that the installed package does not have."""
    return sorted(p.name for p in (checkout / "sql").glob("*.sql") if not (package / "sql" / p.name).is_file())


def extra_migrations(checkout: Path, package: Path) -> list[str]:
    """Migrations of the installed package that the checkout does not have."""
    return sorted(p.name for p in (package / "sql").glob("*.sql") if not (checkout / "sql" / p.name).is_file())


def wheel(folder: Path, name: str) -> Path:
    found = sorted(folder.glob(f"{name}-*-py3-none-any.whl"))
    if len(found) != 1:
        sys.exit(f"{folder}: one wheel {name}-*-py3-none-any.whl is needed (the artifact of the job cloud-wheels), "
                 f"found {[p.name for p in found]}")
    return found[0]


def wheels(checkout: Path) -> int:
    """The image holds the wheels of the branch: the same code as the checkout, or the build stops."""
    version, package = installed()
    changed, extra = differences(checkout, package), extra_migrations(checkout, package)
    if changed or extra:
        print(f"ERROR: the wheels in deploy/wheels are not this checkout: {len(changed)} files differ (for example "
              f"{', '.join(changed[:3]) or '-'}), migrations only in the wheel: {', '.join(extra) or '-'}. Put the "
              f"wheels built from this very commit there (the artifact cloud-wheels of its run).", file=sys.stderr)
        return 1
    write(f"{version} wheels")
    print(f"amemo {version} installed from the wheels of this branch")
    return 0


def write(line: str) -> None:
    RECORD.parent.mkdir(parents=True, exist_ok=True)
    RECORD.write_text(line + "\n", encoding="utf-8")


def main(argv: list[str]) -> int:
    if len(argv) == 2 and argv[0] == "checkout":
        print(checkout_version(Path(argv[1])))
        return 0
    if argv == ["sources"]:
        version, _ = installed()
        write(f"{version} sources")
        print(f"amemo {version} installed from the sources of this checkout")
        return 0
    if len(argv) == 3 and argv[0] == "wheel":
        print(wheel(Path(argv[1]), argv[2]))
        return 0
    if len(argv) == 2 and argv[0] == "wheels":
        return wheels(Path(argv[1]))
    if argv[:1] == ["release"] and len(argv) in (2, 3) and argv[2:] in ([], ["--older-ok"]):
        version, package = installed()
        newer = missing_migrations(Path(argv[1]), package)
        if newer and len(argv) == 2:
            print(f"ERROR: this checkout has migrations that amemo {version} from PyPI lacks ({', '.join(newer[:3])}"
                  f"{', …' if len(newer) > 3 else ''}). A server built from these sources already has them, and "
                  f"the released package would refuse its base and restart in a loop. Check out a release tag "
                  f"newer than these sources (git fetch --depth 1 origin tag vX && git checkout vX, see the "
                  f"releases page and docs/team-server.md, Updating), or build these sources with the target web "
                  f"(docker compose ... build with target: web).", file=sys.stderr)
            return 1
        write(f"{version} pypi")
        print(f"amemo {version} installed from PyPI (release v{version})")
        changed = differences(Path(argv[1]), package)
        if changed:
            print(f"WARNING: this checkout is not the release v{version}: {len(changed)} files differ (for example "
                  f"{', '.join(changed[:3])}). The image holds the released amemo {version} from PyPI, not these "
                  f"sources. To run the sources, build the target web (docker build --target web), as CI does; to "
                  f"run a release, check out its tag (docs/team-server.md).")
        return 0
    sys.exit(__doc__)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
