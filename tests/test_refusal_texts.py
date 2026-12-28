"""Every code the service answers with 409 or 403 has a text in both languages of the screen (error.code.* in
web/src/i18n), so a refusal never reads as «Уже решено: <English>» (audit errors-409-english). The codes are read
from the source: the status tables of problems.py, Problem(409|403, code), and the exceptions that carry a code with
those statuses. A new code without a text fails here. The same for 400, 404 and 422: their text stands in error.code or
in the dictionary of the feature that shows them (READ_BY)."""
import ast
import json
import re
import uuid
from dataclasses import replace
from pathlib import Path

import pytest

from amemo import about, api, binding, exchange, far, names, review_batch, team
from amemo.agents import accounts, chat
from amemo.service import access, problems

ROOT = Path(__file__).resolve().parents[1]
TEAM = {"not_initialised", "invitation_invalid", "identity_taken", "identity_mismatch", "last_admin", "forbidden",
        "used", "owner", "key_refused", "restored"}   # team.TeamError.STATUS with 409 or 403


def _codes() -> dict[str, str]:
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
            elif name in ("VersionError", "NeedError") and code:
                code = code if kw.get("status", 409) in (403, 409) else None
            elif name == "RemoteError" and code:
                code = code if kw.get("status", 400) in (403, 409) else None
            elif name == "Conflict" and code:
                code = code if rel in ("amemo/api.py", "amemo/binding.py") else None
            elif name == "TeamError" and code:
                code = code if code in TEAM else None
            elif name == "JobError" and len(node.args) == 2 and isinstance(node.args[1], ast.Constant):
                code = node.args[1].value                   # a third argument is another status than its own 409
            elif name == "UpdateError" and args and args[0] != "bad_request":
                code = args[0]
            else:
                code = None
            if isinstance(code, str):
                found.setdefault(code, rel)
    return found


CODE = re.compile(r"[a-z][a-z0-9_]*")
# exceptions that carry the code of the answer by themselves, with a status of their own
CARRY = {"Rejected", "BadRequest", "RecordError", "AboutError", "AskError", "PeopleError", "FarError", "IdentityError",
         "RemoteError", "ListError", "ExchangeError", "PairError", "CardsRefused", "TeamError", "KeysRefused",
         "MergeError", "BundleError", "NeedError"}
# texts that the screen of the feature reads by itself, not through error.code: dictionary, path in it, codes
READ_BY = (
    # CatalystTexts adds these to error.code with the screens of Catalyst
    ("features/chat/dialogue-i18n", "codes", {
        "attachment_unavailable", "finding_unavailable", "invalid_key", "invalid_team_request", "note_limit",
        "note_rules", "remote_unavailable", "source_step_unavailable", "source_unavailable", "unsupported_document",
        "use_save_copy", "write_validation_failed"}),
    ("features/chat/file-i18n", "chat.file", {
        "file_gone", "file_no_images", "file_scoped", "no_text", "page_too_long", "private_only"}),
    ("features/chat/i18n", "chat.errors", {"no_grouping", "no_thread", "private_message"}),
    ("features/people/i18n", "people.card", {"about_too_long", "site_too_long", "link_too_long", "shown"}),
    ("features/settings/identity/i18n", "identity", {
        "not_file", "update", "word_wrong", "words_wrong", "wrong_password"}),
    ("features/team/i18n", "team.error", {"connect_failed"}),
    ("features/versions/i18n", "versions.error", {"choice_missing", "template_check"}),
    ("i18n", "speech.errors", {
        "speech_audio_invalid", "speech_model_closed", "speech_model_english", "speech_model_file", "speech_model_id",
        "speech_model_incompatible", "speech_model_many", "speech_model_none", "speech_page_missing",
        "speech_settings_invalid"}),
)
# no screen meets these: the pages build the parameters of a list, of the graph and of a choice themselves; lessons are
# written by a background run; live, sync and Zotero answer their own code, not a person
OFF_SCREEN = {"bad_change", "bad_limit", "bad_message", "format", "invalid_cursor", "invalid_filter", "invalid_limit",
              "lesson_limit", "lesson_rules", "missing", "not_atom", "unknown_choice"}


def _content_codes() -> dict[str, str]:
    """Codes with 400, 404 and 422: a call or a pair of a status table that holds the status and a word of a code, and
    the exceptions that carry one (CARRY). The pages of cloud access (_page) speak by their own words."""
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
            if name in ("_page", "getattr"):
                continue
            # «a if … else b» chooses one of two codes
            parts = [q for p in parts for q in ((p.body, p.orelse) if isinstance(p, ast.IfExp) else (p,))]
            values = [p.value for p in parts if isinstance(p, ast.Constant)]
            if name in CARRY or any(type(v) is int and v in (400, 404, 422) for v in values):
                for value in values:
                    if isinstance(value, str) and CODE.fullmatch(value):
                        found.setdefault(value, rel)
    return found


def _texts(lang: str, where: str = "i18n", path: str = "error.code") -> dict[str, str]:
    tree = json.loads((ROOT / "web/src" / where / f"{lang}.json").read_text(encoding="utf-8"))
    for key in path.split("."):
        tree = tree[key]
    return {k: v for k, v in tree.items() if isinstance(v, str) and v}


def test_every_400_404_and_422_code_a_screen_can_meet_has_a_text_where_the_screen_reads_it():
    codes = _content_codes()
    assert {"migration_invalid", "crystal_not_found", "identifier_invalid", "merge_not_undoable", "bad_request",
            "too_long", "too_many_chosen", "hidden_character"} <= set(codes)
    for lang in ("ru", "en"):
        known = set(_texts(lang)) | OFF_SCREEN
        for where, path, read in READ_BY:
            here = _texts(lang, where, path)
            assert not read - set(here), f"no text in {lang} at {where} {path} for: {sorted(read - set(here))}"
            known |= read
        missing = sorted(f"{c} ({where})" for c, where in codes.items() if c not in known)
        assert not missing, f"no text in {lang} for: {missing}"


def test_own_model_refusals_have_a_text_in_both_languages():
    for lang in ("ru", "en"):
        assert {"own_key_invalid", "own_name_invalid", "own_key_refused", "own_no_model", "own_silent",
                "own_not_checked"} <= set(_texts(lang))
        assert {"own_key_refused", "own_no_model", "own_silent", "address_private"} <= set(
            _texts(lang, "features/chat/i18n", "chat.errors"))


def test_spoken_refusals_and_usage_have_words_in_both_languages():
    for lang in ("ru", "en"):
        assert {"agent_not_connected", "agent_changed", "runs_limit", "usage_limit", "private_text", "spoken_too_long",
                "catalyst_denied", "record_read_only", "not_found", "stopped"} <= set(_texts(lang))
        assert "purpose_spoken" in _texts(lang, "features/keeper/i18n", "keeper")


def test_a_text_that_stands_alone_is_a_sentence_and_one_before_a_detail_is_not():
    """problemText of web/src/api/errors.ts puts the detail of the service after the texts of DETAILED only."""
    source = (ROOT / "web/src/api/errors.ts").read_text(encoding="utf-8")
    detailed = set(re.findall(r'"([a-z_]+)"', source.split("const DETAILED = new Set([")[1].split("])")[0]))
    assert "bundle_invalid" in detailed and "bad_request" not in detailed
    for lang in ("ru", "en"):
        texts = _texts(lang)
        assert not detailed - set(texts)
        wrong = {c: t for c, t in texts.items() if (t[-1] in ".!?…") == (c in detailed)}
        assert not wrong, f"{lang}: {wrong}"


def test_every_refusal_code_has_a_text_in_both_languages():
    codes = _codes()
    assert {"team_remote", "needs_connection", "system_destination", "forbidden"} <= set(codes)
    for lang in ("ru", "en"):
        texts = _texts(lang)
        missing = sorted(f"{c} ({where})" for c, where in codes.items() if c not in texts)
        assert not missing, f"no error.code text in {lang}.json for: {missing}"


class _Full:
    """A connection where every count says that the place is taken."""

    def execute(self, *_args):
        return self

    def fetchone(self):
        return (exchange.MAX_FILES,)


PAIR = {"item": "0193b7c2-0000-7000-8000-00000000f001", "recommendation": "0193b7c2-0000-7000-8000-00000000f002"}


@pytest.mark.parametrize("call, code", [
    (lambda: api._chosen(["atm:x"] * (api.MOVE_LIMIT + 1)), "too_many_chosen"),
    (lambda: review_batch.apply(None, [PAIR] * 501, agent="person:anna"), "too_many_chosen"),
    (lambda: exchange.remember(_Full(), Path(), {"all": True}, "bibtex"), "export_full"),
    (lambda: chat.rename_thread(None, "anna", "main", "x", "x" * 121), "too_long"),
    (lambda: accounts.add(None, "openai", "x" * (accounts.LABEL_MAX + 1), "sk-0123456789"), "too_long"),
    (lambda: accounts.add(None, "openai", "work", "sk"), "invalid_key"),
    (lambda: far.search(None, "x" * 2001, agent="person:anna"), "too_long"),
    (lambda: about.put(None, "x" * (about.ABOUT_MAX + 1), [], actor=None), "too_long"),
])
def test_a_limit_a_person_reaches_has_its_own_code(call, code):
    """bad_request says only that amemo did not understand: a limit names itself (error.code.*)."""
    with pytest.raises(Exception) as e:
        call()
    assert e.value.code == code


def test_a_hidden_character_is_named_without_its_number():
    with pytest.raises(names.NotPlain) as e:
        names.plain("Анна\u200b")
    problem = problems.to_problem(e.value)
    assert (problem.status, problem.code) == (400, "hidden_character") and "200B" not in problem.detail


class _Rows:
    """A connection whose queries answer with these rows, one after another; then with none."""

    def __init__(self, *rows):
        self.rows = list(rows)

    def execute(self, *_args):
        return self

    def fetchone(self):
        return self.rows.pop(0) if self.rows else None


MEMBER = team.Principal(token_id=uuid.uuid4(), person=uuid.uuid4(), agent="person:boris", name="Boris", role="member")


def test_a_refusal_by_role_is_told_from_one_to_a_model():
    """Both have the code forbidden, the one 0.1.0a19 knows; reason tells the screen that a person was refused."""
    rule = access.HTTP[("POST", "/api/v1/folders")]
    assert access.decide(rule, MEMBER, model=False, what="x").extra == {"reason": "role"}
    to_model = access.decide(rule, replace(MEMBER, role="admin"), model=True, what="x")
    assert (to_model.code, to_model.extra) == ("forbidden", {})
    for own in (access.own_changeset, access.own_proposal, access.own_merge, access.own_merge_record):
        assert own(_Rows(), MEMBER, uuid.uuid4()).extra == {"reason": "role"}
    assert team.TeamError("x", code="forbidden").extra == {"reason": "role"}


@pytest.mark.parametrize("role, state, reason", [("reader", "ok", "role"), ("member", "revoked", "access")])
def test_a_cloud_crystal_that_takes_no_records_says_why(role, state, reason):
    refused = binding.refusal(_Rows(("remote",), (role, state)), uuid.uuid4())
    problem = problems.to_problem(refused)
    assert (problem.status, problem.code, problem.extra) == (403, "forbidden", {"reason": reason})
