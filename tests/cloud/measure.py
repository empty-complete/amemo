"""Memory and time of a command: python3 tests/cloud/measure.py NAME -- COMMAND…

Samples every half second the memory in use on the machine (MemTotal − MemAvailable) and the resident memory of the
processes of the build (node, python, pip — the steps of a docker build run as processes of this machine). Writes
NAME.json to CLOUD_WORK and a row for the job summary.
"""
import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path


def used_mb() -> int:
    info = {}
    for line in Path("/proc/meminfo").read_text().splitlines():
        key, value = line.split(":", 1)
        info[key] = int(value.split()[0])
    return (info["MemTotal"] - info["MemAvailable"]) // 1024


def rss_by_name() -> dict[str, int]:
    """Resident memory in MB summed by process name (comm), every process of the machine (run as root)."""
    out: dict[str, int] = {}
    for d in Path("/proc").iterdir():
        if not d.name.isdigit():
            continue
        try:
            name = (d / "comm").read_text().strip()
            rss = next(int(line.split()[1]) for line in (d / "status").read_text().splitlines()
                       if line.startswith("VmRSS:"))
        except (OSError, StopIteration, ValueError):
            continue
        out[name] = out.get(name, 0) + rss // 1024
    return out


def group(by_name: dict[str, int]) -> dict[str, int]:
    """The web build (node, npm, esbuild; vite's node process is named MainThread) and the Python install."""
    out = {"node": 0, "python": 0}
    for name, mb in by_name.items():
        if name.startswith(("node", "npm", "esbuild", "MainThread")):
            out["node"] += mb
        elif name.startswith(("python", "pip")):
            out["python"] += mb
    return out


def main(argv: list[str]) -> int:
    name, command = argv[0], argv[argv.index("--") + 1:]
    base = used_mb()
    peak = {"machine": 0, "node": 0, "python": 0}
    top: dict[str, int] = {}
    done = threading.Event()

    def sample():
        while not done.is_set():
            peak["machine"] = max(peak["machine"], used_mb() - base)
            by_name = rss_by_name()
            for key, value in group(by_name).items():
                peak[key] = max(peak[key], value)
            for name, mb in by_name.items():
                top[name] = max(top.get(name, 0), mb)
            time.sleep(0.5)
    t = threading.Thread(target=sample, daemon=True)
    started = time.monotonic()
    t.start()
    code = subprocess.call(command)
    done.set()
    t.join()
    seconds = round(time.monotonic() - started)
    result = {"name": name, "seconds": seconds, "exit": code, "baseline_mb": base, "peak_above_baseline_mb":
              peak["machine"], "peak_node_mb": peak["node"], "peak_python_mb": peak["python"],
              "largest_processes_mb": dict(sorted(top.items(), key=lambda kv: -kv[1])[:8])}
    work = Path(os.environ.get("CLOUD_WORK", "/tmp/amemo-cloud"))
    work.mkdir(parents=True, exist_ok=True)
    (work / f"{name}.json").write_text(json.dumps(result, indent=1))
    print(json.dumps(result))
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a") as f:
            f.write(f"- {name}: {seconds} s, memory above the idle machine {peak['machine']} MB at peak "
                    f"(node {peak['node']} MB, python {peak['python']} MB)\n")
    return code


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
