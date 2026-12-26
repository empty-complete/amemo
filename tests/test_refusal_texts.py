"""Every code the service answers with 409 or 403 has a text in both languages of the screen (error.code.* in
web/src/i18n), so a refusal never reads as «Уже решено: <English>» (audit errors-409-english). The codes are read
from the source: the status tables of problems.py, Problem(409|403, code), and the exceptions that carry a code with
those statuses. A new code without a text fails here."""
import ast
import json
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


def test_every_refusal_code_has_a_text_in_both_languages():
    codes = _codes()
    assert {"team_remote", "needs_connection", "system_destination", "forbidden"} <= set(codes)
    for lang in ("ru", "en"):
        texts = json.loads((ROOT / "web/src/i18n" / f"{lang}.json").read_text(encoding="utf-8"))["error"]["code"]
        missing = sorted(f"{c} ({where})" for c, where in codes.items() if not texts.get(c))
        assert not missing, f"no error.code text in {lang}.json for: {missing}"
