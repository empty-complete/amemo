"""Ошибки службы в application/problem+json (RFC 9457) по таблице разд. 3.2 спецификации подпроекта 4.

Тело: type, title, status, detail, code и, где есть, расширения (issues, changeset_id и warnings у check_rejected;
by и at у review_closed; missing…); расширение не заменяет пять основных полей. Исключения библиотеки — наследники
ValueError, поэтому перевод идёт от частного к общему одной цепочкой (to_problem): отказ проверки (api.CheckRejected)
и RecordNotFound раньше RecordError (api.Missing — подборки нет — тоже 404; api.Ambiguous — текст указал не на
одну запись — 409 ambiguous с candidates: путей с текстом вместо ссылки у службы нет, перевод — для CLI и MCP),
коды ReviewError, FolderError, CrystalError, MigrationError, MineError, TaskError, ObjectError и UpdateError (409 с кодом отказа обновления) раньше «прочего», EmbeddingError (503) раньше прочего ValueError —
последней ступени перед 500: так библиотека отвечает на неверный ввод, и ответ — 400 с её сообщением.
Необработанная ошибка — 500 internal: подробности уходят в журнал службы (logger amemo.service), в ответе их нет.
Недоступная база — 503 без строки соединения: в тексте ошибки psycopg бывают адрес и порт сервера; значение,
которое база не приняла (psycopg.DataError), — 400 тоже без её текста. Хранилище копий без корня (том не подключён) — 503
store_unavailable, копии версии нет — 404; путь на диске — только в журнале. Тяжёлый запрос, который база оборвала
по statement_timeout (psycopg.errors.QueryCanceled — подкласс OperationalError, поэтому раньше него), — 503 timeout;
подборки владельца сверх предела места (api.QuotaExceeded) — 507 quota_exceeded.
У каждого ответа-ошибки — X-Content-Type-Options: nosniff.
"""
from __future__ import annotations

import json
import logging
import re
from collections.abc import Mapping
from datetime import datetime

import psycopg
from starlette.exceptions import HTTPException
from starlette.requests import Request
from starlette.responses import JSONResponse

from .. import api, binding, bundle, cloud_scope, db, embed, graph_roles, link_review, mine, names, objects, records, \
    review, rights, sync, sync_docs, tasks, team, updates, vocab
from .. import private
from .. import remote as remote_mod
from ..canon import CanonError
from ..check import CheckError
from ..crystals import CrystalError
from ..merges import MergeError
from ..tags import TagError
from ..versions.errors import VersionError
from ..folders import FolderError
from ..migrate import MigrationError
from ..packs import PackError

MEDIA_TYPE = "application/problem+json"
log = logging.getLogger("amemo.service")

# заголовок — короткая фраза по-английски, как и подробность: их читают агенты и журналы. Экран показывает свой
# заголовок на языке интерфейса по code и статусу (веб — словарь error.*)
TITLES = {
    400: "Bad request", 401: "Sign-in required", 403: "Forbidden", 404: "Not found", 405: "Method not allowed",
    408: "The request body did not arrive", 409: "Conflict", 413: "Too much data", 415: "Unsupported media type",
    416: "The range is outside the file", 429: "Too many requests", 421: "Foreign service address", 422: "Rejected by the check",
    500: "Internal service error", 501: "Not done yet", 503: "The service is unavailable", 507: "No space left",
}
CODE_TITLES = {"read_only": "Read only", "snapshot_stale": "The graph changed", "review_closed": "Already resolved", "bad_origin": "Foreign request origin",
               "session_old": "This window is out of date", "check_rejected": "Rejected by the check",
               "folder_exists": "The folder already exists", "folder_not_empty": "The folder is not empty",
               "crystal_exists": "The crystal already exists", "crystal_retired": "The crystal was merged",
               "crystal_main": "The main crystal cannot be merged",
               "crystal_read_only": "This crystal is only read",
               "tag_exists": "The tag already exists", "tag_not_found": "No such tag",
               "tag_invalid": "The tag name is not allowed",
               "migration_invalid": "The notes cannot be migrated",
               "semantic_unavailable": "Semantic search is unavailable",
               "db_unavailable": "The database is unavailable",
               "store_unavailable": "The file store is unavailable", "timeout": "The request took too long",
               "body_timeout": "The request body did not arrive", "quota_exceeded": "No space left for bundles",
               "bundle_empty": "No record matches the selection",
               "bundle_blocked": "Records refer to private or rejected ones",
               "ambiguous": "Ambiguous", "template_exists": "The kind code is taken",
               "template_in_use": "The kind has records", "template_invalid": "The kind did not pass the check",
               "kind_changed": "The kind was changed meanwhile", "kind_missing": "The crystal has no such kind",
               "ontology_changed": "The kinds of the crystal changed meanwhile",
               "task_closed": "The task is already closed", "task_claimed": "Another agent holds the task",
               "update_unsupported": "Updated elsewhere", "backup_required": "A backup is required",
               "no_update": "No updates", "update_busy": "An update is already being installed",
               "auto_update_off": "Automatic updates are switched off in the settings",
               "invitation_invalid": "The invitation is not valid", "identity_taken": "The id is already here",
               "identity_remote": "A cloud crystal knows you under another id",
               "crystal_service": "Catalyst's memory crystal takes no ordinary records",
               "binding_exists": "The folder is bound to another crystal",
               "binding_invalid": "The binding file cannot be read",
               "folder_missing": "No such folder", "not_a_repository": "Not a git repository",
               "identity_mismatch": "The invitation is for another person",
               "hidden_character": "The name has a hidden character",
               "last_admin": "The last administrator stays", "off_in_team": "Off on a team server",
               "too_many_requests": "Too many attempts", "team_restart": "Restart the service",
               "not_initialised": "Not a team server",
               "model_taken": "Another member's model name", "team_remote": "Change it through the team server",
               "needs_connection": "A connection to the team server is needed",
               "unsent_records": "Records are not sent", "unsent_links": "Links are not sent",
               "confirm_required": "Confirmation is required", "chain_required": "The records refer to personal records",
               "cursor_unknown": "The change log is not the one this copy follows", "not_team": "Not a team server"}
RESERVED = frozenset({"type", "title", "status", "code", "detail"})       # расширения их не заменяют
REVIEW = {"closed": (409, "review_closed"), "forbidden": (403, "review_forbidden"),
          "claimed": (403, "review_forbidden"), "stale": (400, "review_bad"), "bad_outcome": (400, "review_bad"),
          "invalid": (400, "review_bad"), "not_found": (404, "not_found"), "merge_places": (409, "merge_places"),
          "version_moved": (409, "version_moved"), "private_mark": (409, "private_mark"),
          "merge_invalid": (422, "merge_invalid")}
FOLDER = {"exists": (409, "folder_exists"), "not_empty": (409, "folder_not_empty"),
          "not_found": (404, "folder_not_found")}
CRYSTAL = {"destination": (409, "system_destination"), "exists": (409, "crystal_exists"), "not_found": (404, "crystal_not_found"),
           "retired": (409, "crystal_retired"), "main": (409, "crystal_main"), "invalid": (422, "crystal_invalid"),
           "service": (409, "crystal_service"), "version_there": (409, "version_there"),
           "kind_missing": (409, "kind_missing")}
TAG = {"not_found": (404, "tag_not_found"), "exists": (409, "tag_exists"), "invalid": (422, "tag_invalid"),
       "unwritable": (409, "tag_unwritable"),
       "team": (409, "team_remote"), "moved": (409, "version_moved"), "pending": (409, "version_waits")}   # tags.tidy
MINE = {"exists": (409, "template_exists"), "in_use": (409, "template_in_use"), "invalid": (422, "template_invalid"),
        "not_found": (404, "not_found"), "forbidden": (403, "forbidden"), "changed": (409, "kind_changed"),
        "ontology_changed": (409, "ontology_changed")}
OBJECT = {"too_large": (413, "too_large"), "not_found": (404, "not_found"), "invalid": (400, "bad_request"),
          "not_sent": (404, "not_sent"), "not_downloaded": (409, "not_downloaded"),
          "path_taken": (409, "object_path_taken"), "docs_unavailable": (503, "docs_unavailable"),
          "too_long": (400, "too_long"), "not_readable": (422, "not_readable")}
TASK = {"not_found": (404, "not_found"), "closed": (409, "task_closed"), "claimed": (409, "task_claimed"),
        "forbidden": (403, "forbidden"), "invalid": (400, "bad_request")}
MIGRATION = {"not_found": (404, "not_found"), "too_large": (413, "too_large"), "invalid": (422, "migration_invalid"),
             "empty": (422, "migration_empty"), "path": (422, "path_invalid"), "no_folder": (404, "folder_not_found")}
HTTP = {404: "not_found", 405: "method_not_allowed"}
RIGHT = re.compile(r"amemo_right: ([0-9a-f-]{36})")
# предел остановил поиск переехавшего файла (api.CopyMissing.cut) — то же, что расширение cut: у ответа HEAD нет тела
CUT = {"X-Amemo-Cut": "1"}


class Problem(Exception):
    """Ответ-ошибка, которую бросает сам слой службы: разбор запроса, 501, отказ проверки с issues."""

    def __init__(self, status: int, code: str, detail: str | None = None, *, headers: dict | None = None, **extra):
        super().__init__(detail or code)
        self.status, self.code, self.detail, self.headers, self.extra = status, code, detail, headers, extra


def body(status: int, code: str, detail: str | None = None, *, extra: Mapping | None = None) -> dict:
    """Тело problem+json: пять основных полей и расширения. Его же печатает CLI с --json при ошибке."""
    out = {"type": "about:blank", "title": CODE_TITLES.get(code) or TITLES.get(status, "Ошибка"), "status": status,
           "code": code}
    if detail:
        out["detail"] = detail
    # расширения — только то, что переводится в JSON: в деталях BundleError бывают произвольные значения
    extensions = {str(k): v for k, v in (extra or {}).items() if str(k) not in RESERVED}
    out.update(json.loads(json.dumps(extensions, ensure_ascii=False, default=str)))
    return out


def response(status: int, code: str, detail: str | None = None, *, headers: dict | None = None,
             extra: Mapping | None = None) -> JSONResponse:
    return JSONResponse(body(status, code, detail, extra=extra), status_code=status,
                        headers={"X-Content-Type-Options": "nosniff", **(headers or {})}, media_type=MEDIA_TYPE)


def to_problem(exc: BaseException) -> Problem:
    """Исключение → Problem по таблице разд. 3.2; порядок проверок — от частного к общему."""
    message = str(exc)
    if isinstance(exc, Problem):
        return exc
    if isinstance(exc, api.CheckRejected):
        return Problem(422, "check_rejected", message, issues=exc.issues, changeset_id=exc.changeset_id,
                       warnings=exc.warnings)
    if isinstance(exc, api.ReceiptConflict):
        return Problem(409, "client_key_reused", message)
    if isinstance(exc, api.Forbidden):
        return Problem(403, "forbidden", message, **({"reason": exc.reason} if exc.reason else {}))
    if isinstance(exc, rights.CrystalReadOnly):
        return Problem(403, "crystal_read_only", message, **exc.extra)
    if isinstance(exc, api.RunCredentialRequired):
        return Problem(401, "run_credential_required", message)
    if isinstance(exc, api.Conflict):
        return Problem(409, exc.code, message)
    if isinstance(exc, api.Rejected):
        # the codes of the broken rules (note_rules): the screen names them in its own language
        return Problem(422, exc.code, message, **({"rules": exc.rules} if exc.rules else {}))
    if isinstance(exc, link_review.LinkReviewError):            # typed status and code of the review store
        return Problem(exc.status, exc.code, message)
    if isinstance(exc, api.ReadOnly):
        return Problem(403, "read_only", message)
    if isinstance(exc, api.Ambiguous):
        return Problem(409, "ambiguous", message, candidates=exc.candidates)
    if isinstance(exc, graph_roles.SnapshotMismatch):
        return Problem(409, "snapshot_stale", f"{message}: read /graph/roles again")
    if isinstance(exc, (records.RecordNotFound, api.Missing)):
        return Problem(404, "not_found", message)
    if isinstance(exc, cloud_scope.OutsideGrant):       # the answer is about what this agent does not see
        return Problem(404, "not_found", "no such record")
    if isinstance(exc, review.ReviewError):
        status, code = REVIEW.get(exc.code, (400, "review_bad"))
        if exc.code == "closed":
            at = exc.at.isoformat() if isinstance(exc.at, datetime) else None
            who = f"resolved by {exc.by}" if exc.by else "closed without a decision"
            return Problem(status, code, f"{message} ({who}{', ' + at if at else ''})", by=exc.by, at=at)
        # the review's own code rides along where the HTTP code is shared (review_bad, review_forbidden): a member's
        # amemo that forwarded the decision names the true cause (decision 11 of the review of PR 259)
        extra = {**exc.extra, **({"review": exc.code} if code in ("review_bad", "review_forbidden")
                                 and "review" not in exc.extra else {})}
        return Problem(status, code, message, **extra)
    if isinstance(exc, FolderError):
        status, code = FOLDER.get(exc.code, (422, "folder_invalid"))
        return Problem(status, code, message)
    if isinstance(exc, MergeError):
        return Problem(exc.status, exc.code, message, **({"why": exc.why} if exc.why else {}),
                       **({"conflicts": exc.conflicts} if exc.conflicts else {}))
    if isinstance(exc, binding.Conflict):
        return Problem(409, exc.code, message, **({"bound_to": exc.bound_to} if exc.bound_to else {}))
    if isinstance(exc, CrystalError):
        status, code = CRYSTAL.get(exc.code, (422, "crystal_invalid"))
        return Problem(status, code, message, **exc.extra)
    if isinstance(exc, TagError):
        status, code = TAG.get(exc.code, (422, "tag_invalid"))
        return Problem(status, code, message, **({"target": exc.target} if exc.target else {}))
    if isinstance(exc, MigrationError):
        status, code = MIGRATION.get(exc.code, (422, "migration_invalid"))
        return Problem(status, code, message)
    if isinstance(exc, mine.MineError):
        status, code = MINE.get(exc.code, (422, "template_invalid"))
        return Problem(status, code, message, **({"issues": exc.issues} if exc.issues else {}))
    if isinstance(exc, tasks.TaskError):
        status, code = TASK.get(exc.code, (400, "bad_request"))
        return Problem(status, code, message)
    if isinstance(exc, sync.SyncError) and exc.status == 401:
        # 401 чужого сервера — строка в окне или у кристалла, не вход в своё amemo (web client.ts просит токен на
        # любой 401): у сервера отозван токен этого компьютера
        return Problem(409, "access_revoked", message)
    if isinstance(exc, remote_mod.RemoteError) and exc.status == 401:
        # сервер по ссылке (прокси с паролем, чужая служба) просит вход: для этого окна — не сервер amemo
        return Problem(409, "bad_answer", message)
    if isinstance(exc, (sync.SyncError, sync_docs.SyncError)):
        # fields of the server's problem (places, whole_removes, base, main, proposal, issues …) reach the person
        # through their own amemo (server-9)
        extra = {k: v for k, v in (getattr(exc, "extra", None) or {}).items() if k not in RESERVED and k != "headers"}
        return Problem(exc.status, exc.code, message, **extra)
    if isinstance(exc, VersionError):
        return Problem(exc.status, exc.code, message, **exc.extra)
    if isinstance(exc, psycopg.errors.RaiseException) and message.startswith("amemo_sync:"):
        # сторож копии командного кристалла (0036): запись, которую знает сервер, меняют через сервер
        return Problem(409, "team_remote", message.removeprefix("amemo_sync:").strip().split("\n")[0])
    if isinstance(exc, psycopg.errors.RaiseException) and (closed := RIGHT.match(message)):
        # the guard of the rights (0096): a write that forgot to ask rights.require gets the same words
        return Problem(403, "crystal_read_only", rights.sentence(closed[1]), crystal={"id": closed[1], "name": None})
    if isinstance(exc, team.TeamError):        # и remote.RemoteError — его наследник; extra — identity_taken reason
        return Problem(exc.status, exc.code, message, **exc.extra)
    if isinstance(exc, updates.UpdateError):
        return Problem(400 if exc.code == "bad_request" else 409, exc.code, message, **exc.extra)
    if isinstance(exc, bundle.BundleError):
        problem = Problem(422, exc.code or "bundle_invalid", message)
        problem.extra = dict(exc.details)        # ключи деталей — любые, в том числе detail и headers
        return problem
    if isinstance(exc, api.CopyMissing) and exc.cut:
        return Problem(404, "not_found", message, headers=CUT, cut=True)
    if isinstance(exc, objects.ObjectError):
        status, code = OBJECT.get(exc.code, (400, "bad_request"))
        return Problem(status, code, message)
    if isinstance(exc, (api.BadRequest, records.RecordError)):  # code — предел, до которого доходит человек (too_long)
        return Problem(400, exc.code or "bad_request", message)
    if isinstance(exc, names.NotPlain):         # код знака и его место — только в журнале службы
        log.info("a text refused: %s", message)
        return Problem(400, "hidden_character", "the text has a hidden character")
    if isinstance(exc, (CheckError, db.BaseNameError, vocab.VocabError, CanonError, PackError)):
        return Problem(400, "bad_request", message)
    if isinstance(exc, embed.EmbeddingError):
        return Problem(503, "semantic_unavailable", f"semantic search is unavailable: {message}")
    if isinstance(exc, api.StoreUnavailable):
        return Problem(503, "store_unavailable", message)
    if isinstance(exc, api.QuotaExceeded):
        return Problem(507, "quota_exceeded", message)
    if isinstance(exc, psycopg.errors.QueryCanceled):
        return Problem(503, "timeout", "the database query did not fit in the time allowed: narrow it (a smaller "
                       "limit or depth, a filter by project or statuses) or try again later")
    if isinstance(exc, psycopg.OperationalError):
        return Problem(503, "db_unavailable", "the database is unavailable — check that PostgreSQL is running and "
                       "AMEMO_DSN is right")
    if isinstance(exc, psycopg.DataError):
        return Problem(400, "bad_request", "the database does not accept a parameter value (for example a NUL "
                       "character in a string)")
    if isinstance(exc, HTTPException):
        code = HTTP.get(exc.status_code, f"http_{exc.status_code}")
        return Problem(exc.status_code, code, None, headers=exc.headers)
    if isinstance(exc, ValueError):          # последняя ступень перед 500: неверный ввод, который пропустила служба
        return Problem(400, "bad_request", message)
    return Problem(500, "internal", "internal service error; the details are in the service log")


REFUSED = "the request was refused"             # in place of words that name what the agent does not see


def cleaned(conn, scope, problem: Problem) -> Problem:
    """The refusal without what the agent does not see: detail and the extensions go through cloud_scope.clean strictly
    (a string that names it is dropped whole); what still names it leaves a common sentence. Nothing to drop — the same
    problem."""
    try:
        detail = cloud_scope.clean(conn, scope, {"detail": problem.detail}, strict=True).get("detail")
        extra = cloud_scope.clean(conn, scope, dict(problem.extra or {}), strict=True)
    except cloud_scope.OutsideGrant:
        detail, extra = None, {}
    if detail == problem.detail and extra == dict(problem.extra or {}):
        return problem
    if detail is None and problem.detail is not None:
        detail = REFUSED
    for name in ("issues", "warnings"):     # the contract wants a message in each
        for issue in extra[name] if isinstance(extra.get(name), list) else ():
            if isinstance(issue, dict) and "code" in issue:
                issue.setdefault("message", REFUSED)
    out = Problem(problem.status, problem.code, detail, headers=problem.headers)
    out.extra = extra                       # the keys of the details are any, as in to_problem
    return out


def _log_detail(code: str, detail: str) -> str:
    # Первое замечание проверки может цитировать запись, а неоднозначный запрос — искомый текст.
    if code == "check_rejected":
        count = re.search(r"\berrors: \d+", detail)
        return count.group() if count else "batch rejected"
    if code == "ambiguous":
        return "multiple matches"
    return " ".join(detail.splitlines())


async def handle(request: Request, exc: Exception) -> JSONResponse:
    problem = to_problem(exc)
    if 400 <= problem.status < 500 and problem.detail:
        # Без тела запроса, адреса и расширений ответа (в них бывают тексты записей).
        detail = _log_detail(problem.code, private.strip(problem.detail))
        log.info("%s %s: %s", problem.status, problem.code, REFUSED if private.secret_like(detail) else detail)
    if problem.code == "db_unavailable":
        log.warning("%s %s: the database is unavailable: %s", request.method, request.url.path, exc)
    elif problem.code == "timeout":
        log.warning("%s %s: the database query was cut by statement_timeout", request.method, request.url.path)
    elif isinstance(exc, (api.StoreUnavailable, api.CopyMissing)):
        log.warning("%s %s: %s (%s)", request.method, request.url.path, exc, exc.where)
    elif problem.status >= 500 and problem is not exc and problem.code == "internal":
        log.error("%s %s: unhandled error", request.method, request.url.path, exc_info=exc)
    return response(problem.status, problem.code, problem.detail, headers=problem.headers, extra=problem.extra)


# классы, которые ловит ExceptionMiddleware (поиск по MRO исключения); Exception — последний рубеж
# (ServerErrorMiddleware): он отвечает 500 и передаёт исключение серверу дальше
HANDLED = (Problem, api.CheckRejected, api.Ambiguous, api.Forbidden, api.ReadOnly, api.Missing, api.BadRequest,
           rights.CrystalReadOnly, api.RunCredentialRequired, api.Conflict, binding.Conflict,
           link_review.LinkReviewError, records.RecordError, review.ReviewError, FolderError, TagError,
           MigrationError, mine.MineError, tasks.TaskError, bundle.BundleError,
           updates.UpdateError, team.TeamError, sync.SyncError, sync_docs.SyncError,
           objects.ObjectError, CheckError, VersionError,
           db.BaseNameError, vocab.VocabError, CanonError, PackError, embed.EmbeddingError, api.StoreUnavailable,
           cloud_scope.OutsideGrant, api.QuotaExceeded, psycopg.OperationalError, psycopg.DataError, HTTPException,
           ValueError, Exception)
HANDLERS = {cls: handle for cls in HANDLED}
