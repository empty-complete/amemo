"""The reader of 0.1.0a18 and a bundle with signatures (net-11, part 8; «Прежние клиент и сервер»): the bundle stays
amem.bundle/3, keys.jsonl is one more listed part, and the field signatures of a revision is one the old reader does
not read. The code of the tag v0.1.0a18 (git archive, as tools/upgrade_check.py takes a release) runs in its own
process: it inspects the bundle without remarks and takes every row of atoms.jsonl. A bundle with a card
(amem.bundle/4) is refused there with one clear line that names the format. No database."""
import json
import subprocess
import sys
import tarfile
import uuid
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path

import pytest

from amemo import __version__, bundle, canon, keys
from amemo.ids import uuid7

ROOT = Path(__file__).resolve().parents[1]
TAG = "v0.1.0a18"


def unpacked(tag: str, out: Path) -> Path:
    """The package amemo of a tag: for another process, never imported into this one."""
    try:
        made = subprocess.run(["git", "-C", str(ROOT), "archive", "--format=tar", tag, "amemo"], check=True,
                              capture_output=True)
    except (OSError, subprocess.CalledProcessError) as e:
        pytest.fail(f"the code of {tag} is not here (a checkout with tags is needed: fetch-depth 0): {e}")
    with tarfile.open(fileobj=BytesIO(made.stdout)) as tar:
        tar.extractall(out, filter="data")
    return out


@pytest.fixture(scope="module")
def a18(tmp_path_factory) -> Path:
    return unpacked(TAG, tmp_path_factory.mktemp("tag") / "a18")


def _signed_bundle(folder: Path, fmt: str = bundle.FORMAT, *, kind: str = "document") -> None:
    """A bundle as export writes it for one signed record: the shown revision with signatures, keys.jsonl."""
    person, computer = keys.derive(bytes(range(16)), "identity"), keys.derive(bytes(range(1, 33)), "computer")
    uid, record = str(uuid.uuid4()), str(uuid.uuid4())
    payload = {"kind": kind, "label": {"ru": "Подписанная запись"}}
    text = keys.sign_claim(computer, {"what": "text", "at": "2026-12-26T10:00:00Z", "as": "author", "uid": uid,
                                      "id": person.id(), "key": computer.id(), "record": record, "base": None,
                                      "text": "vk1-test"})
    row = {"id": record, "key": None, "kind": kind, "status": "draft", "author": None,
           "author_person": {"uid": uid, "name": "Анна"},
           "revision": {"id": str(uuid.uuid4()), "n": 1, "schema_version": 1, "payload": payload,
                        "content_hash": canon.content_hash(payload), "agent": "person:anna",
                        "person": {"uid": uid, "name": "Анна"}, "recorded_at": "2026-12-26T10:00:00+00:00",
                        "review_state": "none",
                        "signatures": [{**text, "first_seen": "2026-12-26T10:00:01Z"}]}}
    statements = [keys.sign_claim(computer, {"what": "person", "at": "2026-12-26T09:00:00Z", "uid": uid,
                                             "id": person.id(), "key": computer.id()}),
                  keys.sign_claim(person, {"what": "computer", "at": "2026-12-26T09:00:00Z", "id": person.id(),
                                           "key": computer.id()})]
    key_row = {"uid": uid, "keys": {"ids": [{"id": person.id()}], "statements": statements,
                                    "public": {person.id(): keys.b64url(person.public()),
                                               computer.id(): keys.b64url(computer.public())}}}
    folder.mkdir()
    rows = {name: [] for name in (*bundle.PARTS, *bundle.DERIVED_PARTS)}
    rows["atoms.jsonl"], rows[bundle.KEYS_PART] = [row], [key_row]
    for name, items in rows.items():
        bundle._write_jsonl(folder / name, items)
    manifest = {"format": fmt, "created_at": datetime.now(timezone.utc).isoformat(), "base_id": str(uuid7()),
                "agent": "person:anna", "amem_version": __version__, "selection": bundle.Selection().as_json(),
                "packs": [], "counts": {"atoms": 1, "links": 0, "objects": 0, "sources": 0, "concepts": 0,
                                        "splits": 0, "molecules": 0},
                "parts": {name: bundle._sha256(folder / name) for name in bundle._files(folder)},
                "with_files": False, "with_history": False, "with_packs": False}
    (folder / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")


READ = """
import json, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import amemo
from amemo import bundle
assert amemo.__file__.startswith(sys.argv[1]), amemo.__file__
folder = Path(sys.argv[2])
try:
    seen = bundle.inspect(folder)
except bundle.BundleError as e:
    print(json.dumps({"refused": str(e)}))
    raise SystemExit(0)
rows = bundle._read_jsonl(folder, "atoms.jsonl")
taken = [str(bundle._check_row("atom", row, "atoms.jsonl")) for row in rows]
print(json.dumps({"version": amemo.__version__, "ok": seen["ok"], "damaged": seen["damaged"],
                  "unexpected": seen["unexpected"], "taken": taken}))
"""


def _read_with_a18(code: Path, tmp_path: Path, folder: Path) -> dict:
    done = subprocess.run([sys.executable, "-c", READ, str(code), str(folder)], capture_output=True, text=True,
                          cwd=tmp_path, timeout=120)
    assert done.returncode == 0, done.stderr[-3000:]
    return json.loads(done.stdout.strip().splitlines()[-1])


def test_the_reader_of_a18_takes_a_bundle_with_signatures(a18, tmp_path):
    folder = tmp_path / "signed"
    _signed_bundle(folder)
    assert bundle.inspect(folder)["ok"]                            # this code writes and reads it as well
    got = _read_with_a18(a18, tmp_path, folder)
    record = json.loads((folder / "atoms.jsonl").read_text(encoding="utf-8"))["id"]
    assert got == {"version": "0.1.0a18", "ok": True, "damaged": [], "unexpected": [], "taken": [record]}


def test_the_reader_of_a18_refuses_a_bundle_with_a_card_with_one_line_naming_the_format(a18, tmp_path):
    folder = tmp_path / "card"
    _signed_bundle(folder, bundle.FORMAT_CARDS)
    got = _read_with_a18(a18, tmp_path, folder)
    assert "amem.bundle/4" in got["refused"] and "amem.bundle/3" in got["refused"]
