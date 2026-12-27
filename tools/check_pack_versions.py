"""Пакеты, которые поставляет amemo (amemo/packs/*), против тех же пакетов в последнем выпуске (метка v*).

То, что пакет пишет в базу (packs.pack_digest: pack.yaml, vocab/*.yaml, templates/*.yaml), изменилось, а version в
pack.yaml — та же: каждая база, куда этот пакет уже загружен, откажется его загружать («pack core 2.0.0: already
loaded with other content — raise the version»), и обновление у пользователей откатится. Тексты skills/ на это
не влияют. Пакет, в котором поменялись только слова, называет в packs.SAME_CODES выпуск с теми же кодами: версия и
дайджест там должны быть из метки, иначе прежний amemo откажется от подборок и схем. Нужна история меток
(actions/checkout с fetch-depth: 0).

  python tools/check_pack_versions.py [--tag v0.1.0a16]

Код выхода 1 — список пакетов и что сделать.
"""
from __future__ import annotations

import argparse
import io
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from amemo import packs  # noqa: E402


def latest_tag() -> str:
    from packaging.version import InvalidVersion, Version

    tags = []
    for tag in subprocess.run(["git", "tag", "--list", "v*", "--merged", "HEAD"], cwd=ROOT, check=True,
                              capture_output=True, text=True).stdout.split():
        try:
            tags.append((Version(tag[1:]), tag))
        except InvalidVersion:
            continue
    if not tags:
        raise SystemExit("no release tags v* in the history: fetch them (actions/checkout with fetch-depth: 0)")
    return max(tags)[1]


def released(tag: str, folder: Path) -> Path:
    """amemo/packs выпуска tag — в folder (git archive)."""
    archive = subprocess.run(["git", "archive", "--format=tar", tag, "amemo/packs"], cwd=ROOT, check=True,
                             capture_output=True).stdout
    with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
        tar.extractall(folder, filter="data")
    return folder / "amemo" / "packs"


def problems(now: Path, then: Path, tag: str) -> list[str]:
    """Пакеты из now, у которых содержимое для базы не то, что в then, при той же версии или SAME_CODES называет не то,
    что выпущено в then."""
    out = []
    for path in sorted(p for p in now.iterdir() if (p / "pack.yaml").is_file()):
        old = then / path.name
        if not (old / "pack.yaml").is_file():
            continue                                    # новый пакет: в базах пользователей его ещё нет
        pack, before = packs.load_pack(path), packs.load_pack(old)
        if pack.version == before.version and pack.digest != before.digest:
            files = [{f.relative_to(d).as_posix(): f.read_bytes() for f in packs.pack_files(d)} for d in (path, old)]
            changed = sorted(k for k in files[0].keys() | files[1].keys() if files[0].get(k) != files[1].get(k))
            out.append(f"pack {pack.name} {pack.version}: {', '.join(changed)} changed since {tag}, the version "
                       f"did not. Raise version in {path.relative_to(ROOT).as_posix()}/pack.yaml (see "
                       f"amemo/packs/README.md): bases with {pack.name} {pack.version} would refuse the new content "
                       f"and the update would roll back")
        named = packs.SAME_CODES.get((pack.name, pack.version))
        # the release may itself repeat the codes of an earlier one: then that one is named
        known = packs.SAME_CODES.get((before.name, before.version), (before.version, before.digest))
        if named is not None and named != known:
            out.append(f"pack {pack.name} {pack.version}: packs.SAME_CODES names {named[0]} with digest {named[1]}, "
                       f"but the release {tag} is {known[0]} with digest {known[1]}. Correct the row in "
                       f"amemo/packs.py: an older amemo would refuse the bundles and schemas of this one")
    return out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--tag", help="release to compare with (default: the latest v* tag in the history)")
    args = parser.parse_args(argv)
    tag = args.tag or latest_tag()
    with tempfile.TemporaryDirectory() as tmp:
        found = problems(ROOT / "amemo" / "packs", released(tag, Path(tmp)), tag)
    for line in found:
        print(line, file=sys.stderr)
    if not found:
        print(f"packs: the content for the base matches {tag}, or the version was raised")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
