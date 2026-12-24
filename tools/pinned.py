"""Установка amemo с версиями и хэшами зависимостей из одного файла (constraints/amemo-release.txt, loss-4c).

    python pinned.py install LOCK [--find-links DIR] [--pip-option OPT] REQ...
    python pinned.py pick DIR VERSION CHECKOUT     the file of VERSION in DIR, or nothing

Файл принадлежит своей версии: VERSION копии (CHECKOUT) — DIR/amemo-release.txt этой копии; другая выпущенная версия
(CI ставит последнюю на PyPI) — DIR/amemo-<VERSION>.txt, если его положили (из метки v<VERSION>), иначе ничего:
у 0.1.0a18 файла нет, её зависимости не закреплены.

Файл LOCK делает выпуск (python tools/release.py constraints): все сторонние зависимости amemo[web,embed], amemo-web
и amemo-gate под Python 3.12 Linux и Windows — `имя==версия ; маркер` и `--hash=sha256:…`. Им пользуются цель release
Dockerfile и tools/runtime.py (комплект для Windows), он приложен к релизу.

Почему не `pip install -c LOCK`: хэш в файле ограничений включает у pip режим проверки хэшей для всех требований
(документация pip, «Hash-checking mode … may not work well in combination with constraints»), а у amemo, amemo-web и
amemo-gate хэшей в файле нет (их колёса собирает тот же выпуск; в комплекте Windows — колёса ветки). Поэтому три шага:

1. pip выбирает пакеты сам (`--dry-run --report`), но только из версий LOCK (ограничения без хэшей);
2. сторонние пакеты ставятся `--require-hashes --no-deps` из выбранных строк LOCK с их хэшами; пакета нет в LOCK или
   версия другая — отказ;
3. свои пакеты (amemo, amemo-web, amemo-gate) — `--no-deps` тем, что выбрал pip (файл колеса или имя==версия), затем
   `pip check`.

Только стандартная библиотека: скрипт работает до установки amemo, интерпретатором, в который ставит.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import unquote, urlsplit
from urllib.request import url2pathname

OWN = frozenset({"amemo", "amemo-web", "amemo-gate"})
_NAME = re.compile(r"^([A-Za-z0-9][A-Za-z0-9._-]*)==([^\s;\\]+)\s*(?:;\s*([^\\]+?))?\s*\\?\s*$")
_HASH = re.compile(r"--hash=(sha256:[0-9a-f]{64})")


def normalize(name: str) -> str:
    """Имя пакета по PEP 503: регистр и «-_.» не различаются."""
    return re.sub(r"[-_.]+", "-", name).lower()


def parse(text: str) -> list[dict]:
    """Строки LOCK: [{name, version, marker, hashes}]; продолжения строк (\\) и комментарии разбираются. Строка без
    хэша, с дополнениями (имя[extra]) или не `имя==версия` — ValueError."""
    entries: list[dict] = []
    logical, current = [], ""
    for raw in text.splitlines():
        line = raw.split(" #", 1)[0].rstrip() if not raw.lstrip().startswith("#") else ""
        if not line.strip():
            if current:
                logical.append(current)
                current = ""
            continue
        current = f"{current} {line.strip()}" if current else line.strip()
        if not line.endswith("\\"):
            logical.append(current)
            current = ""
    if current:
        logical.append(current)
    for line in logical:
        head = line.split(" --hash=", 1)[0].strip().rstrip("\\").strip()
        if "[" in head.split(";")[0]:
            raise ValueError(f"a constraint has extras: {head}")
        found = _NAME.match(head)
        if not found:
            raise ValueError(f"not name==version: {head}")
        hashes = _HASH.findall(line)
        if not hashes:
            raise ValueError(f"no --hash for {head}")
        entries.append({"name": normalize(found.group(1)), "version": found.group(2),
                        "marker": (found.group(3) or "").strip() or None, "hashes": hashes})
    return entries


def versions_only(entries: list[dict]) -> str:
    """Ограничения для выбора pip: те же версии и маркеры, без хэшей."""
    return "".join(f"{e['name']}=={e['version']}" + (f" ; {e['marker']}" if e["marker"] else "") + "\n"
                   for e in entries)


def select(entries: list[dict], report: dict) -> tuple[str, list[str]]:
    """Отчёт pip --dry-run --report → (файл требований сторонних пакетов с хэшами, свои пакеты для --no-deps).
    Сторонний пакет, которого нет в LOCK этой версии, — ValueError."""
    pinned: dict[tuple[str, str], list[str]] = {}
    for e in entries:
        pinned.setdefault((e["name"], e["version"]), []).extend(e["hashes"])
    lines, own, missing = [], [], []
    for item in report.get("install", []):
        meta = item.get("metadata") or {}
        name, version = normalize(meta.get("name", "")), meta.get("version", "")
        if name in OWN:
            url = (item.get("download_info") or {}).get("url", "")
            parts = urlsplit(url)
            own.append(url2pathname(unquote(parts.path)) if parts.scheme == "file" else f"{name}=={version}")
            continue
        hashes = pinned.get((name, version))
        if not hashes:
            missing.append(f"{name}=={version}")
            continue
        lines.append(f"{name}=={version} " + " ".join(f"--hash={h}" for h in sorted(set(hashes))) + "\n")
    if missing:
        raise ValueError("not in the constraints file: " + ", ".join(sorted(missing)))
    return "".join(sorted(lines)), own


def _isolated() -> bool:
    return bool(sys.flags.isolated)


def _pip(*args: str) -> None:
    """pip этим же интерпретатором; запущен изолированно (-I, как tools/runtime.py) — и pip тоже: пакеты из
    пользовательского site-packages и PYTHONPATH не считаются установленными."""
    subprocess.run([sys.executable, *(["-I"] if _isolated() else []), "-m", "pip", *args], check=True)


def install(lock: Path, requirements: list[str], *, find_links: list[str], options: list[str]) -> None:
    entries = parse(lock.read_text(encoding="utf-8"))
    links = [x for d in find_links for x in ("--find-links", d)]
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        (work / "versions.txt").write_text(versions_only(entries), encoding="utf-8")
        _pip("install", "--dry-run", "--ignore-installed", "--quiet", "--report", str(work / "report.json"),
             "-c", str(work / "versions.txt"), *links, *options, *requirements)
        report = json.loads((work / "report.json").read_text(encoding="utf-8"))
        pins, own = select(entries, report)
        (work / "pinned.txt").write_text(pins, encoding="utf-8")
        if pins:
            _pip("install", "--require-hashes", "--no-deps", "--ignore-installed", "-r", str(work / "pinned.txt"),
                 *options)
        if own:
            _pip("install", "--no-deps", *links, *options, *own)
    _pip("check")


def _header_version(path: Path) -> str | None:
    first = path.read_text(encoding="utf-8").splitlines()[:1]
    found = re.match(r"^# amemo (\S+):", first[0]) if first else None
    return found.group(1) if found else None


def pick(folder: Path, version: str, checkout: str) -> Path | None:
    """Файл ограничений, который принадлежит версии version (см. начало модуля), или None."""
    own = folder / "amemo-release.txt"
    if version == checkout:
        return own
    other = folder / f"amemo-{version}.txt"
    if other.is_file() and _header_version(other) == version:
        return other
    return None


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="pinned.py")
    sub = ap.add_subparsers(dest="command", required=True)
    i = sub.add_parser("install")
    i.add_argument("lock", type=Path)
    i.add_argument("--find-links", action="append", default=[])
    i.add_argument("--pip-option", action="append", default=[], help="passed to every pip install, e.g. --quiet")
    i.add_argument("requirements", nargs="+")
    p = sub.add_parser("pick")
    p.add_argument("folder", type=Path)
    p.add_argument("version")
    p.add_argument("checkout")
    args = ap.parse_args(argv)
    if args.command == "pick":
        found = pick(args.folder, args.version, args.checkout)
        if found is not None:
            print(found)
        return 0
    try:
        install(args.lock, args.requirements, find_links=args.find_links, options=args.pip_option)
    except ValueError as e:
        sys.exit(f"{args.lock}: {e}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
