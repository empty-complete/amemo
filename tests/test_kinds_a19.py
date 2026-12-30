"""What this release writes about kinds and 0.1.0a19 reads: members and servers of 0.1.0a19 stay in the field. The code
of the tag v0.1.0a19 runs in its own process, as in test_bundle_a18_reader.py. No database."""
import json
import subprocess
import sys

import yaml

from amemo import bundle, forms, mine
from amemo.model_v1 import Concept
from amemo.ontology import artifact, exchange, own
from amemo.ontology.lock import digest, encode, make_lock
from test_bundle_a18_reader import _signed_bundle, unpacked

TAG = "v0.1.0a19"
START = {"ru": "## Ход осмотра\n\n## Что дальше", "en": "## Walk"}

READ = """
import json, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import amemo
from amemo import bundle, mine, packs
from amemo.ontology import artifact
from amemo.ontology.lock import digest, encode
assert amemo.__file__.startswith(sys.argv[1]), amemo.__file__
root = Path(sys.argv[2])
schema = artifact.verify((root / "crystal.lock").read_bytes(), (root / "ontology.json").read_bytes())
packs._check_templates([artifact.core(), packs.load_pack(root / "mine")])
[(concept, template)] = mine.read_pack(root / "mine")
seen = bundle.inspect(root / "bundle")
[row] = bundle._read_jsonl(root / "bundle", "atoms.jsonl")
print(json.dumps({
    "version": amemo.__version__, "digest": digest(encode(schema)),
    "kinds": [c["code"] for c in schema["concepts"] if c["scheme"] == "kind"],
    "own": [concept.code, template.model_dump(mode="json", exclude_none=True)],
    "bundle": [seen["ok"], seen["damaged"], seen["unexpected"], str(bundle._check_row("atom", row, "atoms.jsonl")),
               row["revision"]["payload"]["kind"]]}))
"""


def walk() -> tuple[dict, dict, dict]:
    """An own kind with a starting text, as a save writes it: its concept, its template and the property it names."""
    label, line = {"ru": "Обход"}, "qualifiers[property=what_found]"
    template = {"code": "walk", "version": "1.0.0", "target": "atom", "applies_to": "walk",
                "fields": [{"path": "qualifiers"}],
                "ui": {"body": "wanted", "widgets": ["sources"],
                       "fields": [{"path": line, "label": {"ru": "Что нашли"}, "type": "text"}]}}
    core = {t.code: t.model_dump(mode="json", exclude_none=True) for t in artifact.core().templates}
    return ({"scheme": "kind", "code": "walk", "family": "work", "label": label},
            forms.with_start(template, START, core),
            {"scheme": "property", "code": "what_found", "label": {"ru": "Что нашли"}})


def test_a19_reads_a_starting_text_and_the_kinds_out_of_the_box(tmp_path, monkeypatch):
    code, root = unpacked(TAG, tmp_path / "a19"), tmp_path / "written"
    root.mkdir()
    concept, template, prop = walk()
    assert forms.start_of(template) == START

    # the schema of a crystal: an upgraded base keeps the core its schema was written for
    core = str(yaml.safe_load((code / "amemo" / "packs" / "core" / "pack.yaml").read_text(encoding="utf-8"))["version"])
    doc = {"format": "amemo.ontology/1", "id": "local", "version": core, "core": core,
           "concepts": [dict(c) for c in artifact.BOX_KINDS], "templates": []}
    doc = own._with(doc, own.Kind(concept, template, (prop,)), concept, template)
    raw = encode(doc)
    (root / "ontology.json").write_bytes(raw)
    (root / "crystal.lock").write_bytes(encode(make_lock(doc, raw, own.FILE)))
    # the own kinds that travel with a bundle
    pack = mine._make_pack("0.0.1", [Concept.model_validate_json(encode(c), strict=True) for c in (concept, prop)],
                           [template])
    monkeypatch.setattr(mine, "as_pack", lambda _conn: pack)
    mine.write_pack(None, root / "mine")
    # and a record of a kind that 0.1.0a19 does not know
    _signed_bundle(root / "bundle", kind="formula")
    assert bundle.inspect(root / "bundle")["ok"]

    done = subprocess.run([sys.executable, "-c", READ, str(code), str(root)], capture_output=True, text=True,
                          cwd=tmp_path, timeout=120)
    assert done.returncode == 0, done.stderr[-3000:]
    got = json.loads(done.stdout.strip().splitlines()[-1])
    record = json.loads((root / "bundle" / "atoms.jsonl").read_text(encoding="utf-8"))["id"]
    assert got == {"version": "0.1.0a19", "digest": digest(raw), "kinds": ["object", "formula", "walk"],
                   "own": ["walk", template], "bundle": [True, [], [], record, "formula"]}


def test_the_schemas_a19_gave_its_crystals_are_known(tmp_path):
    """A client of 0.1.0a19 names no schema when it sends a lost version again; a team server keeps the schema it had
    after an update, with the team pack of that release."""
    code = unpacked(TAG, tmp_path / "a19")
    ask = ("import json, sys; sys.path.insert(0, sys.argv[1]); from amemo.ontology import exchange; "
           "assert exchange.__file__.startswith(sys.argv[1]); print(json.dumps(sorted(exchange._legacy_pins())))")
    done = subprocess.run([sys.executable, "-c", ask, str(code)], capture_output=True, text=True, cwd=tmp_path,
                          timeout=120)
    assert done.returncode == 0, done.stderr[-3000:]
    a19 = set(json.loads(done.stdout.strip().splitlines()[-1]))
    assert len(a19) == 2 and a19 <= exchange._legacy_pins()
