"""Версии и хэши зависимостей выпуска (loss-4c): constraints/amemo-release.txt, tools/pinned.py, tools/release.py.

Файл разбирается (продолжения строк, маркеры, комментарии), у каждой строки есть хэш, дополнений в нём нет; выбор pip
превращается в установку с хэшами из файла, а свои пакеты — в установку без зависимостей; пакет, которого нет в файле,
— отказ. И файл действительно используется: цель release Dockerfile, tools/runtime.py, проверка и вложение в
release.yml."""
import importlib.util
import re
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]


def _module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


pinned = _module("amemo_pinned_test", ROOT / "tools" / "pinned.py")
release = _module("amemo_release_test", ROOT / "tools" / "release.py")

H1, H2, H3 = ("sha256:" + c * 64 for c in "abc")
LOCK = f"""# amemo 9.9.9: header
anyio==4.16.0 \\
    --hash={H1} \\
    --hash={H2}
    # via
    #   -r amemo.in
win32-setctime==1.2.1 ; sys_platform == 'win32' \\
    --hash={H3}
    # via loguru
Psycopg_Binary==3.2.9 --hash={H1}
"""


def test_the_lock_is_parsed_with_markers_and_hashes():
    entries = pinned.parse(LOCK)
    assert entries == [
        {"name": "anyio", "version": "4.16.0", "marker": None, "hashes": [H1, H2]},
        {"name": "win32-setctime", "version": "1.2.1", "marker": "sys_platform == 'win32'", "hashes": [H3]},
        {"name": "psycopg-binary", "version": "3.2.9", "marker": None, "hashes": [H1]},
    ]
    assert pinned.versions_only(entries) == ("anyio==4.16.0\nwin32-setctime==1.2.1 ; sys_platform == 'win32'\n"
                                             "psycopg-binary==3.2.9\n")


@pytest.mark.parametrize("text, wrong", [
    ("anyio==4.16.0\n", "no --hash"),
    (f"psycopg[binary]==3.2.9 --hash={H1}\n", "extras"),
    (f"anyio>=4 --hash={H1}\n", "name==version"),
])
def test_a_line_without_a_hash_a_range_or_extras_is_refused(text, wrong):
    with pytest.raises(ValueError, match=re.escape(wrong)):
        pinned.parse(text)


def _item(name, version, url="https://files.example/x.whl"):
    return {"metadata": {"name": name, "version": version}, "download_info": {"url": url}}


def test_the_choice_of_pip_becomes_hashed_lines_and_own_packages_without_dependencies():
    entries = pinned.parse(LOCK)
    report = {"install": [_item("anyio", "4.16.0"), _item("Psycopg-Binary", "3.2.9"),
                          _item("amemo", "0.1.0a18", "file:///tmp/wheels/amemo-0.1.0a18-py3-none-any.whl"),
                          _item("amemo_web", "0.1.0a18"), _item("amemo-gate", "0.1.0a18")]}
    lines, own = pinned.select(entries, report)
    assert lines == (f"anyio==4.16.0 --hash={H1} --hash={H2}\npsycopg-binary==3.2.9 --hash={H1}\n")
    assert own == [str(Path("/tmp/wheels/amemo-0.1.0a18-py3-none-any.whl")), "amemo-web==0.1.0a18",
                   "amemo-gate==0.1.0a18"]


def test_a_package_or_a_version_not_in_the_lock_is_refused():
    entries = pinned.parse(LOCK)
    with pytest.raises(ValueError, match="anyio==4.17.0, left-pad==1.0"):
        pinned.select(entries, {"install": [_item("anyio", "4.17.0"), _item("left-pad", "1.0")]})


def test_the_committed_file_names_this_version_and_covers_every_dependency():
    """Тот же разбор, что у установки, и та же проверка, что у release.yml: каждая строка с хэшем, своих пакетов нет,
    каждая зависимость amemo[web,embed], amemo-web и amemo-gate закреплена подходящей версией."""
    version = release._version_of(ROOT / "amemo" / "__init__.py")
    release.check_constraints(version)
    names = {e["name"] for e in pinned.parse(release.CONSTRAINTS.read_text(encoding="utf-8"))}
    assert {"starlette", "psycopg", "fastembed", "faster-whisper"} <= names
    assert not names & set(release.OWN)


def _stage(dockerfile: str, name: str) -> str:
    found = re.search(rf"^FROM \S+ AS {name}\n(.*?)(?=^FROM |\Z)", dockerfile, re.M | re.S)
    assert found, name
    return found.group(1)


def test_the_release_target_of_the_image_installs_through_the_lock():
    stage = _stage((ROOT / "Dockerfile").read_text(encoding="utf-8"), "release")
    assert "COPY constraints/amemo-release.txt " in stage and "COPY tools/pinned.py " in stage
    installs = [line for line in stage.splitlines() if "pip install" in line or "pinned.py install" in line]
    assert installs and all("pinned.py install /src/amemo-release.txt" in line for line in installs), installs


def test_the_windows_runtime_installs_through_the_lock():
    text = (ROOT / "tools" / "runtime.py").read_text(encoding="utf-8")
    assert 'CONSTRAINTS = ROOT / "constraints" / "amemo-release.txt"' in text
    calls = re.findall(r'subprocess\.run\(\[str\(exe\), "-I", (.*?)\]', text, re.S)
    installs = [c for c in calls if "install" in c]
    assert installs and all('"pinned.py"' in c and "str(CONSTRAINTS)" in c and '"-m", "pip"' not in c
                            for c in installs), installs


def test_the_release_checks_and_attaches_the_lock():
    workflow = yaml.safe_load((ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8"))
    build = "\n".join(str(s.get("run", "")) for s in workflow["jobs"]["build"]["steps"])
    assert "tools/release.py constraints --check" in build
    publish = "\n".join(str(s.get("run", "")) for s in workflow["jobs"]["github-release"]["steps"])
    assert 'cp constraints/amemo-release.txt "assets/amemo-constraints-$VERSION.txt"' in publish
    assert "gh release create \"$TAG\" dist/* assets/*" in publish
