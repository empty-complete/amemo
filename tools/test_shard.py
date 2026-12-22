"""Test files of one part of the suite: python tools/test_shard.py 2 4 prints the files of part 2 of 4.

CI runs the parts at the same time, each on its own runner with its own database (.github/workflows/ci.yml). A file is
never split, so fixtures and order inside a file stay as they are. The largest files go first, each to the lightest
part; file size follows the measured run time closely enough (19 minutes for the longest of 4 parts, 72 for the whole
suite). Every file is in exactly one part: tests/test_shards.py.
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def files(root: Path = ROOT) -> dict[str, int]:
    """Every test file pytest collects from tests/, with its size."""
    return {p.relative_to(root).as_posix(): p.stat().st_size for p in sorted((root / "tests").rglob("test_*.py"))}


def split(sizes: dict[str, int], parts: int) -> list[list[str]]:
    bins: list[tuple[int, int, list[str]]] = [(0, i, []) for i in range(parts)]
    for name in sorted(sizes, key=lambda n: (-sizes[n], n)):
        total, i, names = min(bins)
        bins[i] = (total + sizes[name], i, names + [name])
    return [sorted(names) for _, _, names in bins]


def main(argv: list[str]) -> int:
    part, parts = int(argv[0]), int(argv[1])
    if not 1 <= part <= parts:
        raise SystemExit(f"part {part} of {parts}: no such part")
    names = split(files(), parts)[part - 1]
    if not names:
        raise SystemExit(f"part {part} of {parts} has no test files")
    print("\n".join(names))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
