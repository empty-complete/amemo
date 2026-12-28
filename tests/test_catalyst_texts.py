"""Every refusal and state code a Catalyst route can return has a Russian and an English text in the UI."""
import ast
import json
import re
from pathlib import Path

from amemo.catalyst.adapters import REFUSED_TURN

ROOT = Path(__file__).resolve().parents[1]
BUNDLE = ROOT / "web/src/features/chat/dialogue-i18n"
ROUTES = ("http_catalyst_jobs.py", "http_catalyst_memory.py", "http_catalyst_policy.py", "http_catalyst_team.py",
          "http_dialogue.py", "http_research.py", "http_revision.py", "http_ontology.py", "http_documents.py")
# step reasons and job waits that are not raised as Refused
STATES = {"executor_failed", "busy", "waiting_budget", "waiting_user", "unconfirmed_dispatch",
          "bundle_ontology_mismatch", "independence_unprovable", "independence_unavailable", "independence_codex",
          "job_deadline", *REFUSED_TURN}


# modules a Catalyst route reaches outside the Catalyst folders (the memory routes write through agents.memory)
REACHED = ("agents/memory.py",)
# routes of documents and of the backup raise the same Refused, but their screens read error.code of the app
# (test_refusal_texts.py)
APP_TEXTS = ("http_add.py", "http_cards.py", "http_card_files.py", "document_list.py", "cards_fill.py",
             "card_proposals.py", "http_copies.py", "http_held.py", "http_lookup.py", "http_page_text.py",
             "http_requests.py", "http_zotero.py", "http_fill.py", "document_tool.py", "file_requests.py",
             "autobackup.py", "first_restore.py")
# modules of the Catalyst folder whose answers are shown by the page of a record: the same error.code of the app
OF_THE_RECORD = ("catalyst/marks.py",)
CODE = re.compile(r"[a-z]+(?:_[a-z]+)*")


def _strings(node, names):
    """The codes an expression can give: a literal, both arms of a conditional, a module constant."""
    if isinstance(node, ast.Constant) and isinstance(node.value, str) and CODE.fullmatch(node.value):
        yield node.value
    elif isinstance(node, ast.IfExp):
        yield from _strings(node.body, names)
        yield from _strings(node.orelse, names)
    elif isinstance(node, ast.BoolOp):
        for value in node.values:
            yield from _strings(value, names)
    elif isinstance(node, ast.Name) and node.id in names and CODE.fullmatch(names[node.id]):
        yield names[node.id]


def server_codes():
    codes = set(STATES)
    for path in ROOT.joinpath("amemo").rglob("*.py"):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        names = {t.id: n.value.value for n in tree.body if isinstance(n, ast.Assign)
                 and isinstance(n.value, ast.Constant) and isinstance(n.value.value, str)
                 for t in n.targets if isinstance(t, ast.Name)}
        relative = path.relative_to(ROOT / "amemo").as_posix()
        scoped = relative not in OF_THE_RECORD and (
            path.parent.name in ("catalyst", "ontology", "revision", "team") or path.name in ROUTES
            or relative in REACHED)
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            name = getattr(node.func, "attr", None) or getattr(node.func, "id", None)
            if name == "Refused" and node.args and path.name not in APP_TEXTS:
                codes |= set(_strings(node.args[0], names))
            if scoped and name != "NeedError":               # «Каталист сделал» speaks by error.code of the app
                for keyword in node.keywords:
                    if keyword.arg == "code":
                        codes |= {c for c in _strings(keyword.value, names) if "_" in c}
                if name == "Problem" and len(node.args) > 1:
                    codes |= set(_strings(node.args[1], names))
    return codes


def test_every_catalyst_code_has_both_texts():
    codes = server_codes()
    assert {"connection_required", "adapter_unavailable", "ontology_changed", "configure_ontology",
            "team_changed", "remote_refused", "keeper_writes_off", "note_rules"} <= codes
    for language in ("en", "ru"):
        texts = json.loads((BUNDLE / f"{language}.json").read_text(encoding="utf-8"))["codes"]
        missing = sorted(codes - texts.keys())
        assert not missing, f"{language}: no text for {missing}"
        assert all(isinstance(v, str) and v.strip() for v in texts.values())


def test_russian_texts_are_russian():
    ru = json.loads((BUNDLE / "ru.json").read_text(encoding="utf-8"))["codes"]
    assert all(re.search("[а-яё]", text, re.I) for text in ru.values())


def test_a_missing_github_sign_in_also_points_to_a_mistyped_address():
    """Without a token GitHub answers 404 both for a private repository and for a wrong public address."""
    for language, word in (("ru", "адрес"), ("en", "address")):
        codes = json.loads((BUNDLE / f"{language}.json").read_text(encoding="utf-8"))["codes"]
        for code in ("github_signin_required", "github_cli_missing"):
            assert word in codes[code] and "gh auth login" in codes[code]
