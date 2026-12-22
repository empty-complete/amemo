"""The parts of the suite that CI runs at the same time hold every test file exactly once."""
import ast
import importlib.util
import re
from collections import defaultdict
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


def _modules() -> dict[str, ast.Module]:
    return {p.stem: ast.parse(p.read_text(encoding="utf-8")) for p in (ROOT / "tests").glob("*.py")}


def _plugins(module: ast.Module) -> list[str]:
    for node in module.body:
        if isinstance(node, ast.Assign) and ast.unparse(node.targets[0]) == "pytest_plugins":
            return ast.literal_eval(node.value)
    return []


def _fixtures(module: ast.Module) -> dict[str, ast.FunctionDef]:
    found = {}
    for node in module.body:
        for mark in getattr(node, "decorator_list", []):
            call = mark if isinstance(mark, ast.Call) else None
            if ast.unparse(call.func if call else mark) == "pytest.fixture":
                given = [ast.literal_eval(k.value) for k in call.keywords if k.arg == "name"] if call else []
                found[given[0] if given else node.name] = node
    return found


def _reachable(modules: dict[str, ast.Module], name: str, seen: set[str]) -> set[str]:
    """Names a test file can use as fixtures: its own, imported or assigned ones and those of its plugins."""
    if name in seen:
        return set()
    seen.add(name)
    names = set(_fixtures(modules[name]))
    for node in modules[name].body:
        if isinstance(node, ast.ImportFrom):
            names |= {alias.asname or alias.name for alias in node.names}
        elif isinstance(node, ast.Assign):
            names |= {n.id for target in node.targets for n in ast.walk(target) if isinstance(n, ast.Name)}
    return names.union(*(_reachable(modules, plugin, seen) for plugin in _plugins(modules[name])))


def test_shared_fixture_names_are_unique():
    """A module in pytest_plugins gives its fixtures to the whole run, and of two with one name the last registered
    wins: which one that is depends on the files of the part."""
    modules = _modules()
    homes = defaultdict(set)
    for name in {plugin for module in modules.values() for plugin in _plugins(module)}:
        for fixture in _fixtures(modules[name]):
            homes[fixture].add(name)
    assert {f: sorted(names) for f, names in homes.items() if len(names) > 1} == {}


def test_every_file_declares_the_shared_fixtures_it_uses():
    """A fixture that only another file brings in is missing when that file runs in another part."""
    modules = _modules()
    shared = {f for name in {p for m in modules.values() for p in _plugins(m)} for f in _fixtures(modules[name])}
    missing = []
    for name, module in modules.items():
        if not name.startswith("test_"):
            continue
        reachable = _reachable(modules, name, set()) | set(_fixtures(modules["conftest"]))
        tests = [n for n in module.body if isinstance(n, ast.FunctionDef) and n.name.startswith("test_")]
        for node in [*tests, *_fixtures(module).values()]:
            given = " ".join(ast.unparse(mark) for mark in node.decorator_list)       # names from parametrize
            missing += [f"{name}.{node.name}: {a.arg}" for a in node.args.args
                        if a.arg in shared - reachable and not re.search(rf"\b{a.arg}\b", given)]
    assert missing == []
