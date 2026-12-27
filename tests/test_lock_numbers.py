"""One number of pg_advisory_lock for one thing: with a shared number a backup waits for a pass of the vectors (a20)."""
import re
from pathlib import Path

import amemo

LOCK = re.compile(r"^(\w*LOCK\w*) = (0x[0-9A-Fa-f]+)", re.M)


def test_every_lock_of_the_base_has_its_own_number():
    root = Path(amemo.__file__).parent
    found = [(int(number, 16), f"{file.relative_to(root).as_posix()}: {name}") for file in sorted(root.rglob("*.py"))
             for name, number in LOCK.findall(file.read_text(encoding="utf-8"))]
    taken: dict[int, list[str]] = {}
    for number, name in found:
        taken.setdefault(number, []).append(name)
    assert len(found) >= 13 and {n: names for n, names in taken.items() if len(names) > 1} == {}
