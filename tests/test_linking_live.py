"""Live linker quality on the labelled fixture: real Claude Code / Codex clients and paid models, opt-in only.

Never runs in CI. Start it by hand in an isolated test schema, with the clients signed in:

    AMEMO_LIVE_LINKING=1 AMEMO_MAINTAIN_LINKER=claude-code:claude-opus-5-5 \\
    AMEMO_MAINTAIN_REVIEWER=codex:gpt-5.5-codex python3 -m pytest tests/test_linking_live.py -s

Record the printed scores, the client versions and the model IDs with the change that relies on them.
The thresholds (precision 0.9, recall 0.6) are the starting values from the linking policy.
"""
import json
import os
import shutil
import sys
from pathlib import Path

import pytest
import yaml

from amemo import db, records
from amemo.maintenance import quality, runner
from amemo.records import Item

pytestmark = pytest.mark.skipif(os.environ.get("AMEMO_LIVE_LINKING") != "1",
                                reason="opt-in: set AMEMO_LIVE_LINKING=1 with signed-in agent clients")
FIXTURE = yaml.safe_load((Path(__file__).parent / "fixtures/linking/semantic_pairs.yaml").read_text(encoding="utf-8"))
OWNER = "person:owner"


def test_live_linker_meets_thresholds(pg, dsn, tmp_path):
    db.prepare(pg)
    for atom in FIXTURE["atoms"].values():
        agent = "model:fixture-ai" if atom["author"] == "ai" else OWNER
        records.commit(pg, [Item("atom", {"kind": "fact", "label": {"ru": atom["text"]}})], agent=agent)
    bin_ = tmp_path / "bin"
    bin_.mkdir()
    amemo = bin_ / "amemo"
    amemo.write_text(f'#!/bin/sh\nexec "{sys.executable}" -m amemo.cli "$@"\n')
    amemo.chmod(0o755)
    env = {**os.environ, "AMEMO_DSN": dsn, "AMEMO_AGENT": OWNER, "AMEMO_BACKEND": "none",
           "AMEMO_DATA": str(tmp_path / "objects"), "AMEMO_MAINTAIN_WINDOW_LAG": "0",
           "PATH": f"{bin_}{os.pathsep}{os.environ.get('PATH', '')}"}
    assert shutil.which("amemo", path=env["PATH"])
    out = runner.run_once(pg, env)
    s = quality.score(FIXTURE, quality.from_db(pg, FIXTURE))
    report = {"run": {role: out.get(role) for role in ("linker", "reviewer")}, "precision": s.precision,
              "recall": s.recall, "correct": s.correct, "false_positive": s.false_positive, "missed": s.missed,
              "false_on_abstain": s.false_on_abstain, "recall_by_rel": s.recall_by_rel,
              "cross_topic_recall": s.cross_topic_recall}
    print(json.dumps(report, indent=2, ensure_ascii=False, default=str))
    assert s.passes(min_precision=0.9, min_recall=0.6), report
