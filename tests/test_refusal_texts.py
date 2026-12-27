"""Every code the service answers with 409 or 403 has a text in both languages of the screen (error.code.* in
web/src/i18n), so a refusal never reads as «Уже решено: <English>» (audit errors-409-english). The codes are read
from the source: the status tables of problems.py, Problem(409|403, code), and the exceptions that carry a code with
those statuses. A new code without a text fails here. The same for 404 and 422 and for the refusals of a merge: their
text stands in error.code or in the dictionary of the feature that shows them."""
import ast
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TEAM = {"not_initialised", "invitation_invalid", "identity_taken", "identity_mismatch", "last_admin", "forbidden",
        "used", "owner", "key_refused", "restored"}   # team.TeamError.STATUS with 409 or 403


def _codes() -> dict[str, str]:
    from amemo import team
    assert TEAM == {c for c, s in team.TeamError.STATUS.items() if s in (403, 409)}
    found: dict[str, str] = {}
    for path in sorted((ROOT / "amemo").rglob("*.py")):
        rel = path.relative_to(ROOT).as_posix()
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Tuple) and len(node.elts) == 2 \
                    and all(isinstance(e, ast.Constant) for e in node.elts) \
                    and node.elts[0].value in (403, 409) and isinstance(node.elts[1].value, str):
                found.setdefault(node.elts[1].value, rel)
            if not isinstance(node, ast.Call):
                continue
            f = node.func
            name = f.attr if isinstance(f, ast.Attribute) else f.id if isinstance(f, ast.Name) else ""
            kw = {k.arg: k.value.value for k in node.keywords if isinstance(k.value, ast.Constant)}
            args = [a.value for a in node.args if isinstance(a, ast.Constant)]
            code = kw.get("code")
            if name in ("Problem", "Refusal") and len(args) >= 2 and args[0] in (403, 409):
                code = args[1]
            elif name == "SyncError" and code:
                code = code if kw.get("status", 409 if rel == "amemo/sync.py" else 400) in (403, 409) else None
            elif name == "FarError" and code:
                code = code if kw.get("status", 400) in (403, 409) else None
            elif name == "VersionError" and code:
                code = code if kw.get("status", 409) in (403, 409) else None
            elif name == "RemoteError" and code:
                code = code if kw.get("status", 400) in (403, 409) else None
            elif name == "Conflict" and code:
                code = code if rel in ("amemo/api.py", "amemo/binding.py") else None
            elif name == "TeamError" and code:
                code = code if code in TEAM else None
            elif name == "UpdateError" and args and args[0] != "bad_request":
                code = args[0]
            else:
                code = None
            if isinstance(code, str):
                found.setdefault(code, rel)
    return found


CODE = re.compile(r"[a-z][a-z0-9_]*")
# no screen meets these: the pages build the list's parameters themselves, and lessons are written by a background run
OFF_SCREEN = {"invalid_cursor", "invalid_filter", "invalid_limit", "lesson_rules", "lesson_limit"}


def _content_codes() -> dict[str, str]:
    """Codes with 404 and 422: a call or a pair of a status table that holds the status and a word of a code, and the
    exceptions that carry one of them by themselves (api.Rejected, merges.MergeError)."""
    found: dict[str, str] = {}
    for path in sorted((ROOT / "amemo").rglob("*.py")):
        rel = path.relative_to(ROOT).as_posix()
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Tuple) and len(node.elts) == 2:
                parts, name = node.elts, ""
            elif isinstance(node, ast.Call):
                parts = node.args + [k.value for k in node.keywords if k.arg in ("code", "status")]
                name = node.func.attr if isinstance(node.func, ast.Attribute) else getattr(node.func, "id", "")
            else:
                continue
            values = [p.value for p in parts if isinstance(p, ast.Constant)]
            own = name == "Rejected" or (name == "MergeError" and rel in ("amemo/merges.py", "amemo/api.py"))
            if own or any(type(v) is int and v in (404, 422) for v in values):
                for value in values:
                    if isinstance(value, str) and CODE.fullmatch(value):
                        found.setdefault(value, rel)
    return found


def _texts(tree) -> set[str]:
    out: set[str] = set()
    for key, value in tree.items():
        out |= _texts(value) if isinstance(value, dict) else {key} if value else set()
    return out


def test_every_404_and_422_code_a_screen_can_meet_has_a_text():
    codes = _content_codes()
    assert {"migration_invalid", "crystal_not_found", "identifier_invalid", "merge_not_undoable"} <= set(codes)
    for lang in ("ru", "en"):
        known: set[str] = set()
        for file in (ROOT / "web/src").rglob(f"{lang}.json"):
            known |= _texts(json.loads(file.read_text(encoding="utf-8")))
        missing = sorted(f"{c} ({where})" for c, where in codes.items() if c not in known | OFF_SCREEN)
        assert not missing, f"no text in {lang} for: {missing}"


def test_a_wrong_export_file_and_a_crystal_that_is_gone_are_whole_sentences():
    """problemText of web/src/api/errors.ts adds the English detail to a text without a full stop."""
    for lang in ("ru", "en"):
        texts = json.loads((ROOT / "web/src/i18n" / f"{lang}.json").read_text(encoding="utf-8"))["error"]["code"]
        for code in ("migration_invalid", "crystal_not_found", "crystal_invalid", "not_team", "identifier_invalid",
                     "folder_not_found", "path_invalid"):
            assert texts[code].endswith("."), f"{lang}: {code}"


def test_every_refusal_code_has_a_text_in_both_languages():
    codes = _codes()
    assert {"team_remote", "needs_connection", "system_destination", "forbidden"} <= set(codes)
    for lang in ("ru", "en"):
        texts = json.loads((ROOT / "web/src/i18n" / f"{lang}.json").read_text(encoding="utf-8"))["error"]["code"]
        missing = sorted(f"{c} ({where})" for c, where in codes.items() if not texts.get(c))
        assert not missing, f"no error.code text in {lang}.json for: {missing}"
