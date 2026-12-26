"""Every collected test ran exactly once: python tools/check_ran.py part.txt ran.txt.

CI runs the files of one part in two steps (pytest -n auto -m "not serial", then pytest -m serial) and each step
appends the ids of the tests it started to ran.txt (AMEMO_TEST_RAN, tests/conftest.py). This compares that list with
the ids pytest collects from the same files without -m: a test that no step ran, or one that ran twice, fails the job.
"""
import subprocess
import sys
from collections import Counter


def collected(files: list[str]) -> list[str]:
    out = subprocess.run([sys.executable, "-m", "pytest", "--collect-only", "-q", "-p", "no:cacheprovider", *files],
                         capture_output=True, text=True, check=True).stdout
    return [line for line in out.splitlines() if "::" in line and not line.startswith(" ")]


def main(argv: list[str]) -> int:
    part, ran_path = argv
    files = open(part, encoding="utf-8").read().split()
    want = collected(files)
    ran = Counter(open(ran_path, encoding="utf-8").read().split("\n")) - Counter({"": 10**9})
    missing = sorted(set(want) - set(ran))
    extra = sorted(set(ran) - set(want))
    twice = sorted(name for name, n in ran.items() if n > 1)
    print(f"collected {len(want)}, ran {sum(ran.values())} ({len(ran)} distinct)")
    for title, names in (("not run", missing), ("not collected", extra), ("ran more than once", twice)):
        for name in names:
            print(f"{title}: {name}")
    return 1 if missing or extra or twice or len(want) != len(set(want)) else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
