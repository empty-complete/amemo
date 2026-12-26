"""Подготовка релиза на PyPI (.github/workflows/release.yml).

    python tools/release.py versions [--tag vX.Y.Z]   версии amemo, amemo-web и amemo-gate совпадают, amemo[web] закреплён ровно
                                                      на ней, метка релиза (если дана) её называет; печатает версию
    python tools/release.py readme REF                README.md для страницы PyPI: относительные ссылки и картинки
                                                      ведут на GitHub в состоянии REF (метка или коммит); строка
                                                      копирайта — без «© …»: имя автора остаётся только на GitHub
    python tools/release.py team-docs [VERSION]       docs/team-server.md: метка релиза в командах (git clone --branch,
                                                      git checkout) и строка сборки — VERSION (по умолчанию версия
                                                      amemo) и образ в docker-compose.team.yml; versions проверяет,
                                                      что документ и образ называют версию amemo
    python tools/release.py semver [VERSION]          версия amemo (PEP 440) в semver для приложения Tauri:
                                                      0.1.0a1 → 0.1.0-alpha.1, 1.2.0rc2 → 1.2.0-rc.2
    python tools/release.py constraints [--check] [--version V]
                                                      constraints/amemo-release.txt: версии и хэши всех сторонних
                                                      зависимостей amemo[web,embed] под Python 3.12 (Linux и
                                                      Windows), их читает tools/pinned.py (цель release Dockerfile,
                                                      tools/runtime.py); делается перед меткой выпуска (нужен uv),
                                                      --check — файл назван версией и покрывает зависимости
    python tools/release.py latest --setup EXE --url URL [--version V] [--notes TEXT] [--out FILE]
                                                      latest.json для updater приложения (спецификация приложения
                                                      для Windows, п. 3): версия semver, подпись EXE.sig, адрес
                                                      установщика; печатает в stdout или пишет в FILE
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import tomllib
from datetime import datetime, timezone
from pathlib import Path

from packaging.version import Version

ROOT = Path(__file__).resolve().parent.parent
REPO = "https://github.com/empty-complete/amemo"
RAW = "https://raw.githubusercontent.com/empty-complete/amemo"

_VERSION = re.compile(r'^__version__ = "([^"]+)"$', re.M)
_LOCAL = r"(?!https?:|#|mailto:|data:)"                       # ссылка внутри репозитория
_ATTR = re.compile(rf'\b(src|srcset|href)="{_LOCAL}([^"]+)"')
_MD = re.compile(rf"(!?)\[([^\]]*)\]\({_LOCAL}([^)\s]+)\)")
_COPYRIGHT = re.compile(r"\s*©[^\n]*")


def _version_of(path: Path) -> str:
    found = _VERSION.search(path.read_text(encoding="utf-8"))
    if not found:
        sys.exit(f"{path.relative_to(ROOT)}: нет строки __version__ = \"…\"")
    return found.group(1)


def versions(tag: str | None) -> str:
    core = _version_of(ROOT / "amemo" / "__init__.py")
    web = _version_of(ROOT / "web" / "python" / "amemo_web" / "__init__.py")
    pyproject = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    extra = pyproject["project"]["optional-dependencies"]["web"]
    problems = []
    if str(Version(core)) != core:
        problems.append(f"версия {core} не в канонической форме PEP 440 ({Version(core)})")
    if web != core:
        problems.append(f"amemo {core}, amemo-web {web}: версии должны совпадать")
    gate = _version_of(ROOT / "gate" / "python" / "amemo_gate" / "__init__.py")
    if gate != core:
        problems.append(f"amemo {core}, amemo-gate {gate}: версии должны совпадать")
    pins = [entry.split(";")[0].strip() for entry in extra]
    if pins != [f"amemo-web=={core}", f"amemo-gate=={core}"]:
        problems.append(f"amemo[web] = {pins}, нужно [\"amemo-web=={core}\", \"amemo-gate=={core}\"]")
    named = team_docs_version(TEAM_DOCS.read_text(encoding="utf-8"))
    if named != core:
        problems.append(f"docs/team-server.md называет v{named}, а версия {core}: python tools/release.py team-docs")
    image = team_image_version(TEAM_COMPOSE.read_text(encoding="utf-8"))
    if image != core:
        problems.append(f"docker-compose.team.yml называет образ {image}, а версия {core}: python tools/release.py team-docs")
    if tag is not None and tag != f"v{core}":
        problems.append(f"метка {tag}, а версия {core}: нужна метка v{core}")
    if problems:
        sys.exit("\n".join(problems))
    return core


CONSTRAINTS = ROOT / "constraints" / "amemo-release.txt"
_CONSTRAINTS_HEAD = re.compile(r"^# amemo (\S+): ", re.M)
OWN = ("amemo", "amemo-web", "amemo-gate")


def _pinned():
    import importlib.util

    spec = importlib.util.spec_from_file_location("amemo_pinned", ROOT / "tools" / "pinned.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def dependencies() -> list[str]:
    """Сторонние зависимости, которые ставит amemo[web,embed]: amemo, его дополнение embed, amemo-web, amemo-gate."""
    def project(path: Path) -> dict:
        return tomllib.loads(path.read_text(encoding="utf-8"))["project"]
    core = project(ROOT / "pyproject.toml")
    found = list(core["dependencies"]) + list(core["optional-dependencies"]["embed"])
    for path in (ROOT / "web" / "python" / "pyproject.toml", ROOT / "gate" / "python" / "pyproject.toml"):
        found += list(project(path).get("dependencies", []))
    from packaging.requirements import Requirement

    pinned = _pinned()
    return [r for r in found if pinned.normalize(Requirement(r).name) not in OWN]


def constraints_text(version: str, compiled: str) -> str:
    return (f"# amemo {version}: versions and hashes of every third-party dependency of amemo[web,embed]\n"
            "# (Python 3.12, Linux and Windows). Made at release time by python tools/release.py constraints\n"
            "# (uv pip compile --universal --generate-hashes); read by tools/pinned.py in the release target of the\n"
            "# Dockerfile and in tools/runtime.py. Attached to the release as amemo-constraints-<version>.txt.\n"
            + compiled)


def make_constraints(version: str) -> None:
    import shutil
    import subprocess
    import tempfile

    uv = shutil.which("uv")
    if uv is None:
        sys.exit("uv is needed: pip install uv")
    with tempfile.TemporaryDirectory() as tmp:
        wanted = Path(tmp) / "amemo.in"
        wanted.write_text("\n".join(dependencies()) + "\n", encoding="utf-8")
        out = Path(tmp) / "out.txt"
        subprocess.run([uv, "pip", "compile", "--no-config", "--universal", "--generate-hashes",
                        "--python-version", "3.12", "--no-header", "--index-url", "https://pypi.org/simple",
                        "-o", str(out), str(wanted)], check=True)
        compiled = out.read_text(encoding="utf-8").replace(str(wanted), "amemo.in")
    CONSTRAINTS.parent.mkdir(exist_ok=True)
    CONSTRAINTS.write_text(constraints_text(version, compiled), encoding="utf-8")
    check_constraints(version)


def check_constraints(version: str) -> None:
    """Файл выпуска назван версией version, у каждой строки есть хэш, своих пакетов в нём нет, и каждая зависимость
    закреплена версией, которая ей подходит."""
    from packaging.requirements import Requirement

    if not CONSTRAINTS.is_file():
        sys.exit(f"нет {CONSTRAINTS.relative_to(ROOT)}: python tools/release.py constraints")
    text = CONSTRAINTS.read_text(encoding="utf-8")
    pinned = _pinned()
    problems = []
    head = _CONSTRAINTS_HEAD.search(text)
    if head is None or head.group(1) != version:
        problems.append(f"{CONSTRAINTS.relative_to(ROOT)} сделан для {head and head.group(1)}, а версия {version}: "
                        "python tools/release.py constraints")
    try:
        entries = pinned.parse(text)
    except ValueError as e:
        sys.exit(f"{CONSTRAINTS.relative_to(ROOT)}: {e}")
    held: dict[str, list[str]] = {}
    for e in entries:
        held.setdefault(e["name"], []).append(e["version"])
    for name in OWN:
        if name in held:
            problems.append(f"{name} не закрепляется в файле выпуска: его колёса делает сам выпуск")
    for wanted in dependencies():
        req = Requirement(wanted)
        name = pinned.normalize(req.name)
        if not any(req.specifier.contains(v, prereleases=True) for v in held.get(name, [])):
            problems.append(f"{wanted}: нет подходящей версии в {CONSTRAINTS.relative_to(ROOT)}")
    if problems:
        sys.exit("\n".join(problems))


TEAM_DOCS = ROOT / "docs" / "team-server.md"
_TEAM_TAG = re.compile(r"--branch v(\d+\.\d+\.\d+(?:(?:a|b|rc)\d+)?)\b")


def team_docs_version(text: str) -> str | None:
    """Версия, которую называет docs/team-server.md (git clone --depth 1 --branch vX)."""
    found = _TEAM_TAG.search(text)
    return found.group(1) if found else None


TEAM_COMPOSE = ROOT / "docker-compose.team.yml"
_TEAM_IMAGE = re.compile(r"^    image: ghcr\.io/[\w.-]+/amemo:(\S+)$", re.M)


def team_image_version(text: str) -> str | None:
    """Версия готового образа, которую называет docker-compose.team.yml (image: ghcr.io/<владелец>/amemo:<версия>)."""
    found = _TEAM_IMAGE.search(text)
    return found.group(1) if found else None


def team_image(text: str, version: str) -> str:
    """docker-compose.team.yml с готовым образом версии version."""
    if team_image_version(text) is None:
        sys.exit(f"{TEAM_COMPOSE.relative_to(ROOT)}: нет строки image: ghcr.io/<владелец>/amemo:<версия>")
    return _TEAM_IMAGE.sub(lambda m: m.group(0).removesuffix(m.group(1)) + version, text, count=1)


def team_docs(text: str, version: str) -> str:
    """docs/team-server.md с версией version во всех местах, где стоит прежняя (команды и строка сборки)."""
    old = team_docs_version(text)
    if old is None:
        sys.exit(f"{TEAM_DOCS.relative_to(ROOT)}: нет команды git clone --depth 1 --branch vX.Y.Z")
    return re.sub(rf"(?<![\d.]){re.escape(old)}(?!\d)", version, text)


def _absolute(target: str, ref: str, *, image: bool) -> str:
    target = target.removeprefix("./")
    return f"{RAW}/{ref}/{target}" if image else f"{REPO}/blob/{ref}/{target}"


def pypi_readme(text: str, ref: str) -> str:
    """Относительные ссылки README → адреса GitHub, «© …» до конца строки убирается; блоки кода не трогаются."""
    out, fenced = [], False
    for line in text.splitlines(keepends=True):
        if line.lstrip().startswith("```"):
            fenced = not fenced
        elif not fenced:
            line = _ATTR.sub(lambda m: f'{m[1]}="{_absolute(m[2], ref, image=m[1] != "href")}"', line)
            line = _MD.sub(lambda m: f"{m[1]}[{m[2]}]({_absolute(m[3], ref, image=bool(m[1]))})", line)
            line = _COPYRIGHT.sub("", line)
        out.append(line)
    return "".join(out)


_PRE = {"a": "alpha", "b": "beta", "rc": "rc"}


def semver(version: str) -> str:
    """Semver из версии PEP 440: Tauri и его updater принимают только semver. Пост- и dev-версии и локальная часть
    в выпуски amemo не попадают — ошибка, а не молчаливая потеря."""
    v = Version(version)
    if v.epoch or v.post is not None or v.dev is not None or v.local is not None or len(v.release) > 3:
        sys.exit(f"версия {version}: для приложения нужна X.Y.Z с необязательной a/b/rc")
    core = ".".join(str(n) for n in (list(v.release) + [0, 0])[:3])
    return f"{core}-{_PRE[v.pre[0]]}.{v.pre[1]}" if v.pre else core


UPDATER_TARGET = "windows-x86_64"         # платформа updater Tauri для установщика NSIS x64


def latest(setup: Path, url: str, version: str, notes: str = "", now: datetime | None = None) -> dict:
    """Статичный манифест updater Tauri (https://v2.tauri.app/plugin/updater/, «Static JSON File»): version (semver),
    notes, pub_date (RFC 3339), platforms.<цель>.{signature, url}; подпись — содержимое файла EXE.sig, который пишет
    `tauri build` с createUpdaterArtifacts."""
    signature = Path(f"{setup}.sig")
    if not signature.is_file():
        sys.exit(f"нет подписи {signature}: установщик собран без ключа подписи обновлений")
    if not url.startswith(("https://", "http://")):
        sys.exit(f"--url {url}: нужен адрес http(s) установщика")
    stamp = (now or datetime.now(timezone.utc)).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    return {"version": semver(version), "notes": notes, "pub_date": stamp,
            "platforms": {UPDATER_TARGET: {"signature": signature.read_text(encoding="utf-8").strip(), "url": url}}}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="tools/release.py")
    sub = ap.add_subparsers(dest="command", required=True)
    v = sub.add_parser("versions")
    v.add_argument("--tag")
    r = sub.add_parser("readme")
    r.add_argument("ref")
    d = sub.add_parser("team-docs")
    d.add_argument("version", nargs="?")
    s = sub.add_parser("semver")
    s.add_argument("version", nargs="?")
    c = sub.add_parser("constraints")
    c.add_argument("--check", action="store_true")
    c.add_argument("--version")
    j = sub.add_parser("latest")
    j.add_argument("--setup", type=Path, required=True)
    j.add_argument("--url", required=True)
    j.add_argument("--version")
    j.add_argument("--notes", default="")
    j.add_argument("--out", type=Path)
    args = ap.parse_args(argv)
    if args.command == "versions":
        print(versions(args.tag))
    elif args.command == "team-docs":
        version = args.version or _version_of(ROOT / "amemo" / "__init__.py")
        TEAM_DOCS.write_text(team_docs(TEAM_DOCS.read_text(encoding="utf-8"), version), encoding="utf-8")
        TEAM_COMPOSE.write_text(team_image(TEAM_COMPOSE.read_text(encoding="utf-8"), version), encoding="utf-8")
        print(f"{TEAM_DOCS.relative_to(ROOT)}, {TEAM_COMPOSE.relative_to(ROOT)}: v{version}")
    elif args.command == "semver":
        print(semver(args.version or _version_of(ROOT / "amemo" / "__init__.py")))
    elif args.command == "constraints":
        version = args.version or _version_of(ROOT / "amemo" / "__init__.py")
        if args.check:
            check_constraints(version)
        else:
            make_constraints(version)
        print(f"{CONSTRAINTS.relative_to(ROOT)}: amemo {version}")
    elif args.command == "latest":
        data = latest(args.setup, args.url, args.version or _version_of(ROOT / "amemo" / "__init__.py"), args.notes)
        text = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
        if args.out:
            args.out.write_text(text, encoding="utf-8")
        else:
            sys.stdout.write(text)
    else:
        path = ROOT / "README.md"
        path.write_text(pypi_readme(path.read_text(encoding="utf-8"), args.ref), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
