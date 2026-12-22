"""The parts of the suite that CI runs at the same time hold every test file exactly once."""
import importlib.util
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
_spec = importlib.util.spec_from_file_location("test_shard", ROOT / "tools" / "test_shard.py")
test_shard = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(test_shard)


def test_every_test_file_is_in_exactly_one_part():
    sizes = test_shard.files()
    assert "tests/test_shards.py" in sizes and len(sizes) > 200
    for parts in (1, 3, 4):
        split = test_shard.split(sizes, parts)
        assert len(split) == parts and all(split)
        assert sorted(name for part in split for name in part) == sorted(sizes)
        assert split == test_shard.split(dict(reversed(list(sizes.items()))), parts)      # the same on every runner


def test_ci_runs_every_part():
    text = (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")
    parts = [int(n) for n in re.search(r"part: \[([\d, ]+)\]", text).group(1).split(",")]
    of = {int(n) for n in re.findall(r"test_shard\.py \"\$PART\" (\d+)", text)}
    assert of == {len(parts)} and parts == list(range(1, len(parts) + 1))
