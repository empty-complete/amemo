"""After migration 0029 no code reads the tables and columns it removed (objects-as-atoms design, section 3.1)."""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
GONE = re.compile(r"\b(entity_revision|entity_current|src_entity|dst_entity|entity_revision_id|entity_class_scheme)\b"
                  r"|\b(FROM|JOIN|INTO|UPDATE)\s+entity\b|\bab\.entity_id\b")
# legacy_entities reads the legacy schema label; backup counts the old tables of a dump taken before 0029
ALLOWED = {"amemo/legacy_entities.py", "amemo/backup.py", "amemo/model_v1.py"}


def test_no_code_reads_removed_entity_tables():
    hits = []
    for path in sorted((ROOT / "amemo").rglob("*.py")):
        rel = path.relative_to(ROOT).as_posix()
        if rel in ALLOWED:
            continue
        for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if GONE.search(line):
                hits.append(f"{rel}:{n}: {line.strip()}")
    assert hits == []
