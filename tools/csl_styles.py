"""Файлы стилей CSL из коробки (литература 8.7, lit-23a): из официального хранилища citation-style-language/styles
по закреплённому коммиту, без изменений, в amemo/packs/csl/styles/.

  python tools/csl_styles.py           скачать файлы и сверить их с суммами ниже
  python tools/csl_styles.py --check   только сверить файлы пакета (без сети)
  python tools/csl_styles.py --index <папка>   собрать указатель amemo/packs/csl/index.json (литература 8.7, lit-25)
      из распакованного архива того же коммита (codeload.github.com/citation-style-language/styles/tar.gz/<COMMIT>):
      имя, название, дата, родитель зависимого стиля и прежние имена (renamed-styles.json). Без сети.

Один запрос на файл, только raw.githubusercontent.com. Новый коммит — новые суммы здесь и строка в NOTICE.txt.
"""
from __future__ import annotations

import hashlib
import sys
import urllib.request
from pathlib import Path

COMMIT = "1e61de0bff2a0a9903a6ec5c52781396c51c8846"      # прочитан 26 декабря 2026 года
REPO = "https://raw.githubusercontent.com/citation-style-language/styles"
FILES = {
    "elsevier-with-titles.csl": "392ae4204ad19d6538437492889c899bede1f5935ef58c3ab0beebb247d16dd4",
    "elsevier-harvard.csl": "71e5cbd5906f4c1a03f0772a3d8b014ac06fe3f87a848397b94c66139003568c",
    "apa.csl": "3917def5fc951b104d64216c3373096042368b9704ba269ca83c14ebaba889fc",
    "ieee.csl": "c8f17757889a834a38165e791994e9f0b79e228fc909c797876b6ca6f6138737",
    "nlm-citation-sequence.csl": "492f7935df42054b33d515f7275122f419780df990ea35925dcbbff0fecf1137",
    "chicago-author-date.csl": "002fade78d7e4fe9d42936a16b43a8066b097013f6255df40b1bfba6631eff9b",
}
# текст CC BY-SA 3.0 Unported (https://creativecommons.org/licenses/by-sa/3.0/legalcode.txt)
LICENSE_SHA256 = "3f941b3b89cf7b8370ceb83cc76d2120d471b58735d8ca60238a751a48d7f72f"
STYLES = Path(__file__).resolve().parent.parent / "amemo" / "packs" / "csl" / "styles"
MAX = 1 << 20


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def check(folder: Path = STYLES) -> list[str]:
    """Расхождения файлов пакета с закреплённым коммитом: пустой список — всё на месте."""
    bad = [f"{name}: missing or changed" for name, want in FILES.items()
           if not (folder / name).is_file() or sha256((folder / name).read_bytes()) != want]
    if not (folder / "LICENSE").is_file() or sha256((folder / "LICENSE").read_bytes()) != LICENSE_SHA256:
        bad.append("LICENSE: missing or changed")
    extra = {p.name for p in folder.glob("*.csl")} - set(FILES)
    bad += [f"{name}: not pinned" for name in sorted(extra)]
    return bad


def fetch(name: str) -> bytes:
    url = f"{REPO}/{COMMIT}/{name}"

    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):
            return None
    with urllib.request.build_opener(NoRedirect).open(url, timeout=30) as answer:
        data = answer.read(MAX + 1)
    if len(data) > MAX:
        raise SystemExit(f"{name}: larger than 1 MB")
    return data


INDEX = STYLES.parent / "index.json"
CSL_NS = "{http://purl.org/net/xbiblio/csl}"


def _meta(path: Path) -> tuple[str, str, str]:
    """(название, дата, родитель) файла стиля: разбор без сети и без сущностей."""
    from lxml import etree
    parser = etree.XMLParser(resolve_entities=False, no_network=True, load_dtd=False)
    info = etree.parse(str(path), parser).getroot().find(f"{CSL_NS}info")
    title = (info.findtext(f"{CSL_NS}title") or "").strip() if info is not None else ""
    updated = (info.findtext(f"{CSL_NS}updated") or "")[:10] if info is not None else ""
    parent = ""
    for link in (info.findall(f"{CSL_NS}link") if info is not None else []):
        if link.get("rel") == "independent-parent":
            parent = (link.get("href") or "").rstrip("/").rsplit("/", 1)[-1]
    return title, updated, parent


def index(root: Path) -> dict:
    """Указатель: styles — [имя, название, дата, родитель или ""] по имени; renamed — прежнее имя → нынешнее."""
    import json
    rows = []
    for path in sorted(root.glob("*.csl")) + sorted((root / "dependent").glob("*.csl")):
        title, updated, parent = _meta(path)
        rows.append([path.stem, title, updated, parent])
    renamed_file = root / "renamed-styles.json"
    renamed = json.loads(renamed_file.read_text(encoding="utf-8")) if renamed_file.is_file() else {}
    return {"commit": COMMIT, "styles": sorted(rows), "renamed": dict(sorted(renamed.items()))}


def main(argv: list[str]) -> int:
    if "--index" in argv:
        import json
        built = index(Path(argv[argv.index("--index") + 1]))
        INDEX.write_text(json.dumps(built, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
        print(f"{len(built['styles'])} styles, {len(built['renamed'])} old names → {INDEX}")
        return 0
    if "--check" not in argv:
        STYLES.mkdir(parents=True, exist_ok=True)
        for name, want in FILES.items():
            data = fetch(name)
            if sha256(data) != want:
                raise SystemExit(f"{name}: the file at {COMMIT[:12]} is not the pinned one")
            (STYLES / name).write_bytes(data)
    bad = check()
    for line in bad:
        print(line)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
