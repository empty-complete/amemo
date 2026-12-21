"""Every refusal and state code a Catalyst route can return has a Russian and an English text in the UI."""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BUNDLE = ROOT / "web/src/features/chat/dialogue-i18n"
ROUTES = ("http_catalyst_jobs.py", "http_catalyst_memory.py", "http_catalyst_policy.py", "http_catalyst_team.py",
          "http_dialogue.py", "http_research.py", "http_revision.py", "http_ontology.py", "http_documents.py")
# step reasons and job waits that are not raised as Refused
STATES = {"executor_failed", "busy", "waiting_budget", "waiting_user", "unconfirmed_dispatch",
          "bundle_ontology_mismatch"}


def server_codes():
    files = [*ROOT.joinpath("amemo").rglob("*.py")]
    codes = set(STATES)
    for path in files:
        text = path.read_text(encoding="utf-8")
        codes |= set(re.findall(r'Refused\("([a-z_]+)"', text))
        if path.parent.name in ("catalyst", "ontology", "revision", "team") or path.name in ROUTES:
            codes |= set(re.findall(r'code="([a-z]+_[a-z_]+)"', text))
            codes |= set(re.findall(r'Problem\(\d+, "([a-z_]+)"', text))
    return codes


def test_every_catalyst_code_has_both_texts():
    codes = server_codes()
    assert {"connection_required", "adapter_unavailable", "ontology_changed", "configure_ontology",
            "team_changed"} <= codes
    for language in ("en", "ru"):
        texts = json.loads((BUNDLE / f"{language}.json").read_text(encoding="utf-8"))["codes"]
        missing = sorted(codes - texts.keys())
        assert not missing, f"{language}: no text for {missing}"
        assert all(isinstance(v, str) and v.strip() for v in texts.values())


def test_russian_texts_are_russian():
    ru = json.loads((BUNDLE / "ru.json").read_text(encoding="utf-8"))["codes"]
    assert all(re.search("[а-яё]", text, re.I) for text in ru.values())
