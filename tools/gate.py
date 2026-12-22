"""Build the amemo-gate helper (gate/main.go) for every platform, pin and check its checksums, make its wheels.

    python tools/gate.py build            gate/dist/<os>-<arch>/amemo-gate[.exe] and gate/dist/THIRD_PARTY_NOTICES.txt
    python tools/gate.py pin              write their SHA-256 to amemo/service/gate.sha256.json (after a change in gate/)
    python tools/gate.py check            the built files must match the pinned checksums (CI: the build is reproducible)
    python tools/gate.py wheels OUT       one platform wheel of amemo-gate per binary and one without (any) into OUT
    python tools/gate.py installed        the amemo-gate installed in this Python runs and is the pinned binary

The build is reproducible: CGO off, -trimpath, no VCS stamp, empty build id, the Go toolchain pinned in gate/go.mod.
So the checksums pinned in the repository are the trust root: amemo refuses to run a binary that differs from them.
"""
from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GATE = ROOT / "gate"
DIST = GATE / "dist"
PINNED = ROOT / "amemo" / "service" / "gate.sha256.json"
NOTICES = DIST / "THIRD_PARTY_NOTICES.txt"
# Go os/arch → wheel platform tag. Go 1.27 needs macOS 13 Ventura or later
# (older macOS gets the wheel without a binary); the Linux binaries are static, so they suit both
# glibc (manylinux2014) and musl (musllinux_1_1).
TARGETS = {
    ("linux", "amd64"): "manylinux2014_x86_64.musllinux_1_1_x86_64",
    ("linux", "arm64"): "manylinux2014_aarch64.musllinux_1_1_aarch64",
    ("darwin", "amd64"): "macosx_13_0_x86_64",
    ("darwin", "arm64"): "macosx_13_0_arm64",
    ("windows", "amd64"): "win_amd64",
    ("windows", "arm64"): "win_arm64",
}
FLAGS = ["-trimpath", "-buildvcs=false", "-ldflags=-s -w -buildid="]


def path_of(goos: str, goarch: str) -> Path:
    return DIST / f"{goos}-{goarch}" / ("amemo-gate.exe" if goos == "windows" else "amemo-gate")


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _env(goos: str, goarch: str) -> dict[str, str]:
    return {**os.environ, "CGO_ENABLED": "0", "GOOS": goos, "GOARCH": goarch, "GOFLAGS": "-mod=readonly"}


def build() -> None:
    for goos, goarch in TARGETS:
        out = path_of(goos, goarch)
        out.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["go", "build", *FLAGS, "-o", str(out), "."], cwd=GATE, env=_env(goos, goarch), check=True)
        print(f"{goos}-{goarch}  {sha256(out)}  {out.stat().st_size} bytes")
    notices()


def licence_files(folder: Path) -> list[Path]:
    """Licence texts of a module: LICENSE*, COPYING*, NOTICE*, PATENTS*, but not Go sources such as license_test.go."""
    return [p for p in sorted(folder.iterdir()) if p.is_file() and p.suffix != ".go"
            and p.name.upper().startswith(("LICENSE", "LICENCE", "COPYING", "NOTICE", "PATENTS"))]


def notices() -> None:
    """Licences of every Go module linked into any of the binaries, and of Go itself."""
    modules: dict[str, str] = {}
    for goos, goarch in TARGETS:
        listed = subprocess.run(["go", "list", "-deps", "-f", "{{with .Module}}{{.Path}}\t{{.Dir}}{{end}}", "."],
                                cwd=GATE, env=_env(goos, goarch), check=True, capture_output=True, text=True).stdout
        for line in listed.splitlines():
            if "\t" in line:
                name, folder = line.split("\t", 1)
                if folder:
                    modules[name] = folder
    goroot = subprocess.run(["go", "env", "GOROOT"], cwd=GATE, check=True, capture_output=True, text=True).stdout
    parts = ["Third-party notices for amemo-gate.\n\namemo-gate links the Go modules below. Each notice is "
             "reproduced as its module ships it.\n"]
    entries = [("Go (standard library and runtime)", Path(goroot.strip()))]
    entries += [(name, Path(folder)) for name, folder in sorted(modules.items())
                if name != "github.com/empty-complete/amemo/gate"]
    for name, folder in entries:
        texts = licence_files(folder)
        if not texts:
            raise SystemExit(f"no licence file in module {name} ({folder})")
        for text in texts:
            parts.append(f"\n{'=' * 78}\n{name} — {text.name}\n{'=' * 78}\n\n{text.read_text(errors='replace')}")
    NOTICES.write_text("".join(parts), encoding="utf-8")
    print(f"notices: {len(entries)} modules → {NOTICES}")


def pin() -> None:
    data = {"version": "1", **{f"{o}-{a}": sha256(path_of(o, a)) for o, a in TARGETS}}
    PINNED.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    print(f"pinned → {PINNED}")


def check() -> int:
    pinned = json.loads(PINNED.read_text(encoding="utf-8"))
    bad = [f"{o}-{a}: built {sha256(path_of(o, a))}, pinned {pinned.get(f'{o}-{a}')}"
           for o, a in TARGETS if pinned.get(f"{o}-{a}") != sha256(path_of(o, a))]
    for line in bad:
        print(line, file=sys.stderr)
    if bad:
        print("the helper changed: run `python tools/gate.py build && python tools/gate.py pin` with the Go toolchain "
              "from gate/go.mod and commit amemo/service/gate.sha256.json", file=sys.stderr)
        return 1
    print("every binary matches its pinned checksum")
    return 0


FALLBACK = "py3-none-any"   # the wheel without a binary: amemo[web] installs everywhere, the helper only where it runs


def wheels(out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    subprocess.run([sys.executable, "-m", "build", "--wheel", "-o", str(out), str(GATE / "python")],
                   env={**os.environ, "AMEMO_GATE_FALLBACK": "1"}, check=True)
    for (goos, goarch), platform in TARGETS.items():
        env = {**os.environ, "AMEMO_GATE_BINARY": str(path_of(goos, goarch)), "AMEMO_GATE_TAG": f"py3-none-{platform}",
               "AMEMO_GATE_NOTICES": str(NOTICES), "AMEMO_GATE_TARGET": f"{goos}-{goarch}"}
        subprocess.run([sys.executable, "-m", "build", "--wheel", "-o", str(out), str(GATE / "python")], env=env,
                       check=True)


def installed() -> int:
    import platform

    import amemo_gate

    path = amemo_gate.binary()
    key = amemo_gate.target() or {"linux": "linux", "darwin": "darwin", "win32": "windows"}[sys.platform] + "-" + \
        {"x86_64": "amd64", "amd64": "amd64", "aarch64": "arm64", "arm64": "arm64"}[platform.machine().lower()]
    pinned = json.loads(PINNED.read_text(encoding="utf-8"))[key]
    if path is None or not os.access(path, os.X_OK) or sha256(path) != pinned:
        print(f"{key}: {path} is missing, not executable or not the pinned binary", file=sys.stderr)
        return 1
    version = subprocess.run([str(path), "--version"], check=True, capture_output=True, text=True).stdout.strip()
    print(f"{key}: {path} is the pinned binary ({version})")
    return 0


def main(argv: list[str]) -> int:
    if argv[:1] == ["build"]:
        build()
    elif argv[:1] == ["pin"]:
        pin()
    elif argv[:1] == ["check"]:
        return check()
    elif argv[:1] == ["installed"]:
        return installed()
    elif argv[:1] == ["wheels"] and len(argv) == 2:
        wheels(Path(argv[1]))
    else:
        print(__doc__, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
