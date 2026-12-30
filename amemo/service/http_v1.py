"""Пути HTTP v1 (docs/api/http-v1.openapi.yaml): тонкий слой над amemo/api.py.

Обработчик разбирает путь и строку запроса, берёт соединение из пула службы (app.connection) и зовёт операцию api;
ошибки переводит amemo/service/problems.py. Обработчики синхронные: Starlette зовёт их в пуле потоков, и psycopg
не держит цикл событий. Многозначные параметры — повтором (?kind=fact&kind=term), как style: form, explode: true
в контракте; отсутствующий параметр — пустой список, api читает его как «без фильтра».

Файл версии отдаётся FileCopy (FileResponse; Range → 206, неверный Range — problem+json 400, вне файла — 416): типы
из белого списка api.INLINE_TYPES — как есть, остальные — application/octet-stream с Content-Disposition: attachment;
всегда X-Content-Type-Options: nosniff и Content-Security-Policy: sandbox — файл из базы не исполняется как страница
службы.

Пути записи (очередь, submit, папки) читают тело в цикле событий — потоком, с отсечкой на BODY_LIMIT (413 too_large:
Content-Length — только быстрый отказ, ему не верят, chunked ограничен так же; <private> и проверки идут по всему
тексту, и без предела большое тело — отказ в обслуживании), разбирают JSON (не объект, NaN, слишком глубокая
вложенность — 400) и зовут операцию api в пуле потоков. Агент записи — только из сессии (request.state.agent): поле
агента в теле не читается. Маршруты папок — {path:path}: Starlette сопоставляет уже раскодированный путь, и папка
«a/b», пришедшая как a%2Fb, иначе в {path} не попала бы.

Подборки (/bundles/*) лежат в AMEMO_STATE (api.bundle_export и соседи: владелец, срок хранения — там же). Экспорт —
bundle.export или, с anthology: true, anthology.export; zip отдаётся на скачивание (attachment, FILE_HEADERS), отчёт
антологии — inline в песочнице без скриптов (REPORT_HEADERS). /bundles/inspect принимает multipart/form-data
(Origin обязателен — session.Guard): поле file пишется потоком (python-multipart) во временный файл
AMEMO_STATE/uploads/.<id>.part с отсечкой на UPLOAD_LIMIT (413 too_large, недокачанное удаляется), остальное
в форме — не больше FORM_LIMIT; затем bundle.inspect без базы. Владелец подборки — session.owner (токен или агент).
POST /objects (загрузка файла, разд. 6a.4) идёт тем же разбором: поле file — во временный файл в корне AMEMO_DOCS
(.amemo-upload-<id>.part), поле path — путь в папке документов; затем api.object_upload кладёт файл по пути и принимает
его (objects.upload). Квота AMEMO_STATE_QUOTA не тратится: файл ложится в папку документов, а не в состояние службы.

Медленное тело: следующий кусок тела записи и загрузки служба ждёт не дольше BODY_IDLE, а JSON-тело целиком — не
дольше BODY_TOTAL; дальше — 408 body_timeout (загрузку ограничивает только BODY_IDLE: большой файл по медленной
сети законно идёт долго). Тяжёлые чтения (/graph — обзор неба и окрестность) идут в транзакции с SET LOCAL
statement_timeout = HEAVY_TIMEOUT_MS: превышение база обрывает сама, ответ — 503 timeout, соединение возвращается
в пул без следа настройки. Подборки и загрузки владельца ограничены AMEMO_STATE_QUOTA (api.state_usage): сверх —
507 quota_exceeded, приём загрузки обрывается, как только файл перерос остаток.

Явный поиск (/search, /similar) пишет строку в журнал запросов (amemo/journal.py, AMEMO_QUERY_LOG): ошибка файла
поиск не роняет.

Обновления (/updates, amemo/updates.py): статус и проверка — любому с правом чтения, переключатель и установка — только
человеку с правом записи; установка идёт в фоне (202), отказы, известные заранее, — 409 с кодом.

Контракт служба отдаёт по /api/v1/openapi.json — копию из пакета (amemo/service/http-v1.openapi.yaml).
"""
from __future__ import annotations

import contextlib
import functools
import hashlib
import importlib.resources
import json
import os
import re
import time
import uuid
from email.utils import formatdate
from pathlib import Path
from urllib.parse import quote

import anyio
import python_multipart
import yaml
from python_multipart.exceptions import MultipartParseError
from python_multipart.multipart import parse_options_header
from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.datastructures import Headers
from starlette.responses import FileResponse, JSONResponse, Response, StreamingResponse
from starlette.routing import Route

from .. import api, binding, bundle, drafts, journal, keyfile, objects, private, rights
from ..catalyst import destinations, marks
from . import access, problems, session, timing, ui
from .app import API, connection, provider

CONTRACT = "http-v1.openapi.yaml"
FILE_HEADERS = {"X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox"}
BODY_LIMIT = 1 << 20          # байт JSON-тела записи: пакет submit — сотни атомов; больше — 413 too_large
UPLOAD_LIMIT = bundle.MAX_UNPACKED      # байт файла подборки в /bundles/inspect (4 ГиБ); больше — 413 too_large
FORM_LIMIT = 64 << 10         # байт заголовков и прочих полей формы /bundles/inspect вместе — сверх файла
BODY_IDLE = 30.0              # с без новых байт тела записи или загрузки — 408 body_timeout
BODY_TOTAL = 120.0            # с на всё JSON-тело записи (до 1 МиБ — с запасом и для медленной сети)
# Устаревшие псевдонимы бывших сущностей (спецификация objects-as-atoms, разд. 4.4) отвечают с этими заголовками
# до выпуска 0.3.0: target=entity, entity_class, /entities/{ref}/card, /vocab/entity_class.
SUNSET = "Thu, 01 Apr 2027 00:00:00 GMT"
DEPRECATED = {"Deprecation": "true", "Sunset": SUNSET}
HEAVY_TIMEOUT_MS = 15_000     # statement_timeout тяжёлых чтений (/graph); дольше — 503 timeout
# отчёт антологии открывается в новой вкладке как документ без своего источника (sandbox без allow-scripts):
# скрипты не идут, запросы к службе и cookie ему недоступны; стили — встроенные, картинки — только data:
REPORT_HEADERS = {"X-Content-Type-Options": "nosniff", "Content-Disposition": "inline",
                  "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:",
                  "Referrer-Policy": "no-referrer"}


MAX_RANGES = 100              # частей Range больше — отдаётся весь файл (как у Starlette FileResponse)


def _ranges(scope, headers, size: int) -> list[tuple[int, int]] | None:
    """Диапазоны запроса [start, end) по правилам Starlette FileResponse (тот же разбор, что и у неё, — проверяется
    до неё, без переопределения её закрытых методов): None — Range нет, он не для GET/HEAD или If-Range не совпал
    (весь файл); [] — частей больше MAX_RANGES (весь файл). Неверный Range — problem+json 400, вне файла — 416."""
    request = Headers(scope=scope)
    http_range, if_range = request.get("range"), request.get("if-range")
    if http_range is None or scope["type"] != "http" or scope["method"].upper() not in ("GET", "HEAD"):
        return None
    if if_range is not None and (if_range.startswith("W/") or if_range not in (headers.get("last-modified"),
                                                                                headers.get("etag"))):
        return None

    def bad(why: str):
        return problems.Problem(400, "bad_request", f"the Range header {http_range[:80]!r}: {why}",
                                headers=FILE_HEADERS)

    units, sep, spec = http_range.partition("=")
    if not sep:
        raise bad("Malformed range header.")
    if units.strip().lower() != "bytes":
        raise bad("Only support bytes range")
    if spec.count(",") + 1 > MAX_RANGES:
        return []
    found: list[tuple[int, int]] = []
    for part in spec.split(","):
        start_s, dash, end_s = part.strip().partition("-")
        start_s, end_s = start_s.strip(), end_s.strip()
        if not dash or not (start_s or end_s):
            continue                                        # пустая или без «-» часть не считается (как у Starlette)
        try:
            start = int(start_s) if start_s else max(size - int(end_s), 0)
            end = int(end_s) + 1 if start_s and end_s and int(end_s) < size else size
        except ValueError:
            continue
        found.append((start, end))
    if not found:
        raise bad("Range header: range must be requested")
    if any(not 0 <= start < size for start, _ in found):
        raise problems.Problem(416, "range_not_satisfiable", f"the range {http_range[:80]!r} is outside the file "
                               f"({size} bytes)", headers={**FILE_HEADERS, "Content-Range": f"bytes */{size}"})
    if any(start >= end for start, end in found):
        raise bad("Range header: start must be less than end")
    found.sort()
    merged = [found[0]]
    for start, end in found[1:]:
        if start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    return merged


class FileCopy(FileResponse):
    """FileResponse, у которого неверный или невыполнимый Range — problem+json (400, 416 с Content-Range), а не
    text/plain: Range проверяет _ranges до отдачи, сам файл и верные диапазоны отдаёт Starlette (только открытый API:
    закрытые методы FileResponse меняются от версии к версии)."""

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] == "http" and self.status_code == 200 and "range" in Headers(scope=scope):
            try:
                found = await anyio.to_thread.run_sync(os.stat, self.path)
            except OSError:
                found = None                                # нет файла — ответит сама FileResponse
            if found is not None:
                self.set_stat_headers(self.stat_result or found)
                _ranges(scope, self.headers, (self.stat_result or found).st_size)
        await super().__call__(scope, receive, send)


def _q(request: Request, name: str) -> str | None:
    return request.query_params.get(name)


def _many(request: Request, name: str) -> list[str]:
    """Значения многозначного параметра; пустые (?status=) — как отсутствующие: пустой фильтр — без фильтра."""
    return [value for value in request.query_params.getlist(name) if value != ""]


def _owner(request: Request) -> str:
    """The person of this base (settings.agent): «Mine» is relative to them, whoever asks (amemo.authorship). On a
    team server — the signed-in member: «mine» are their records."""
    member = getattr(request.state, "team", None)
    return member.agent if member is not None else request.app.state.settings.agent


def get_session(request: Request) -> JSONResponse:
    if session.grant(request):
        # a Windows app that found this service running took the word of its commands away (service.rs, child_args):
        # the page asks this before all else, so the word stands again before a frame can open
        with contextlib.suppress(keyfile.KeyfileError):
            keyfile.desktop_word(request.app.state.settings.state)
    member = getattr(request.state, "team", None)       # сервер команды: участник, его человек и роль
    with connection(request) as conn:
        out = api.session(conn, agent=request.state.agent, can_write=request.state.can_write,
                          provider=provider(request),
                          owner=member.agent if member is not None else request.app.state.settings.agent)
    # the owner may withdraw and restore links; the UI shows those actions only to the owner (never on a team server)
    owner = member is None and api.is_owner(request.state.agent, request.state.can_write,
                                            request.app.state.settings.agent)
    # a team server: what the role table refuses this member, so that the UI leaves it out instead of failing
    off = access.off_features(member, model=not request.state.agent.startswith("person:")) \
        if member is not None else []
    return JSONResponse({**out, "owner": owner, "role": member.role if member is not None else None, "off": off,
                         # the person of the local service: a migration may read a folder on this machine by path
                         "local": _local_owner(request),
                         # where a page with scripts opens beside the interface of this address (http_run)
                         "run_port": ui.run_port(request)})


# --- человек этой базы (amemo.identity; спецификация 2026-12-13-amemo-person-identity-design) ---

def get_identity(request: Request) -> JSONResponse:
    """Человек службы: uid, имя для показа и агент (строки ещё нет — она создаётся, как у amemo identity). Только
    человек в своей сессии приложения; на сервере команды выключено (access.HTTP)."""
    session.person_only(request, "showing the identity of the crystal")
    owner = request.app.state.settings.agent
    from .. import card_step
    from .http_identity import fields, step_key         # личный ключ (net-5): id, key, was — рядом с именем и uid

    state = request.app.state.settings.state

    def whole(conn, identity) -> dict:
        key = fields(conn, owner, state)
        step = card_step.now(state, step_key(request, key["key"]["state"]))
        return {**identity.show(conn, owner), **key, "card_step": step}
    return JSONResponse(_identity(request, whole))


async def rename_identity(request: Request) -> JSONResponse:
    """Имя для показа человека службы — то, которым подписаны его записи (person.name). Только человек в приложении:
    модель, сменившая имя, переписала бы авторство владельца."""
    session.person_only(request, "renaming the person of the crystal")
    body = await _body(request)
    owner = request.app.state.settings.agent
    everywhere = body.get("everywhere", False)

    def rename(conn, identity):
        made = identity.rename(conn, owner, body.get("name"), everywhere=everywhere)
        if everywhere is True:                # кристаллам без обмена — сразу («Доступ», «Имя»)
            from .. import sync
            sync.send_name_now(conn)
        return made
    return JSONResponse(await run_in_threadpool(_identity, request, rename))


async def adopt_identity(request: Request) -> JSONResponse:
    """«Это я на другой машине» (amemo identity adopt): uid человека службы — тот, что у него уже есть в другом
    кристалле; ссылки пакетов обновляются сами. uid другого человека этого кристалла — 409 identity_taken. Только
    человек в приложении: модель, сменившая uid, переписала бы авторство владельца."""
    session.person_only(request, "adopting the id of another crystal")
    body = await _body(request)
    owner = request.app.state.settings.agent
    return JSONResponse(await run_in_threadpool(
        _identity, request, lambda conn, identity: identity.adopt(conn, owner, body.get("uid"))))


def _identity(request: Request, operation) -> dict:
    """operation(conn, amemo.identity) с переводом отказа: identity_taken и identity_remote (с именами облачных
    кристаллов в crystals) — 409, прочее — 400."""
    from .. import identity

    with connection(request) as conn:
        try:
            return operation(conn, identity)
        except identity.IdentityError as e:
            if e.code == "identity_remote":
                raise problems.Problem(409, e.code, str(e), crystals=e.crystals) from None
            raise problems.Problem(409 if e.code == "identity_taken" else 400, e.code, str(e)) from None


def _journal(request: Request, result: dict, query: str, started: float) -> None:
    """Строка журнала запросов о явном поиске (amemo/journal.py): текст после private.strip, без находок."""
    state = request.app.state
    journal.record(state.settings.query_log, recipe=result["recipe"], query=private.strip(query),
                   agent=request.state.agent, base_id=state.base_id, count=len(result["items"]),
                   duration_ms=(time.monotonic() - started) * 1000, retrieval_id=result["retrieval_id"])


def _row_questions(request: Request, conn, result: dict) -> None:
    """«Есть вопрос» у записи в списке и в поиске видит только человек."""
    if not request.state.agent.startswith("person:"):
        return
    ids = [uuid.UUID(item["ref"].split(":", 1)[1]) for item in result["items"]]
    asking = marks.asking(conn, ids)
    result["items"] = [{**item, "asks": True} if ref in asking else item
                       for item, ref in zip(result["items"], ids, strict=True)]


def search(request: Request) -> JSONResponse:
    started, q = time.monotonic(), _q(request, "q")
    quiet = request.query_params.get("quiet") == "1"
    with connection(request) as conn:
        result = api.search(conn, q, agent=request.state.agent, kind=_many(request, "kind"),
                            status=_many(request, "status"), entity_class=_many(request, "entity_class"),
                            target=_q(request, "target"), limit=_q(request, "limit"), provider=provider(request),
                            about=_q(request, "about"), author=_many(request, "author"), owner=_owner(request),
                            crystal=_many(request, "crystal"), tag=_many(request, "tag"),
                            since=_q(request, "since"), quiet=quiet,
                            coverage=request.query_params.get("coverage") == "1")
        _people_names(request, conn, [(hit.get("credit") or {}).get("person") for hit in result["items"]])
        _row_questions(request, conn, result)
    if not quiet:                       # quiet=1 (net-9): no retrieval row, no line of the query journal
        _journal(request, result, q, started)
    return JSONResponse(result, headers=_deprecated(request))


def _people_names(request: Request, conn, persons: list) -> None:
    """Только человеку своего приложения: номер у тёзок и «Имя у меня» рядом с именем (net-4, people.decorate).
    Модели, агенту, токену и серверу команды имя — как сегодня."""
    if request.app.state.team or not getattr(request.state, "cookie_person", False) \
            or request.headers.get("x-amemo-agent") is not None:
        return
    from .. import people
    people.decorate(conn, persons)


def _deprecated(request: Request) -> dict | None:
    """Заголовки Deprecation и Sunset, если запрос пользуется устаревшим target=entity или entity_class."""
    if request.query_params.get("target") == "entity" or "entity_class" in request.query_params:
        return DEPRECATED
    return None


def similar(request: Request) -> JSONResponse:
    started, ref, q = time.monotonic(), _q(request, "ref"), _q(request, "q")
    with connection(request) as conn:
        result = api.similar(conn, agent=request.state.agent, ref=ref, q=q, limit=_q(request, "limit"),
                             provider=provider(request), author=_many(request, "author"), owner=_owner(request),
                             crystal=_q(request, "crystal"))
    _journal(request, result, ref or q, started)
    return JSONResponse(result)


async def thought_suggestions(request: Request) -> JSONResponse:
    body = await _body(request)
    rows = await _call(request, lambda conn: api.thought_suggestions(conn, body.get("text"),
                                                                     body.get("crystal")))
    return JSONResponse(rows, headers={"Cache-Control": "no-store"})


def get_folders(request: Request) -> JSONResponse:
    with connection(request) as conn:
        return JSONResponse(api.folder_tree(conn, crystal=_q(request, "crystal"), author=_many(request, "author"),
                                            owner=_owner(request)))


def _list_filters(request: Request) -> dict:
    return {**{k: _many(request, k) for k in ("kind", "status", "tag", "author", "crystal", "project", "subject",
                                              "writer")},
            **{k: _q(request, k) for k in ("target", "folder", "about", "limit", "cursor", "nested", "versions",
                                           "since", "until", "words")},
            "owner": _owner(request)}


def record_counts(request: Request) -> JSONResponse:
    with connection(request) as conn:
        result = api.record_counts(conn, by=_many(request, "by"), q=_q(request, "q"), **_list_filters(request))
        return JSONResponse(result, headers=_deprecated(request))


def list_records(request: Request) -> JSONResponse:
    with connection(request) as conn:
        result = api.record_list(conn, **_list_filters(request))
        _people_names(request, conn, [(item.get("credit") or {}).get("person") for item in result.get("items") or []])
        _row_questions(request, conn, result)
        return JSONResponse(result, headers=_deprecated(request))


def get_record(request: Request) -> JSONResponse:
    with connection(request) as conn:
        result = api.record(conn, request.path_params["ref"], revision=_q(request, "revision"),
                            agent=request.state.agent)
        _people_names(request, conn, [(result.get("credit") or {}).get("person")])
        return JSONResponse(result)


def get_history(request: Request) -> JSONResponse:
    with connection(request) as conn:
        return JSONResponse(api.history(conn, request.path_params["ref"]))


def get_links(request: Request) -> JSONResponse:
    with connection(request) as conn:
        return JSONResponse(api.links(conn, request.path_params["ref"]))


def get_replacements(request: Request) -> JSONResponse:
    with connection(request) as conn:
        return JSONResponse(api.replacements(conn, request.path_params["ref"]))


def get_properties(request: Request) -> JSONResponse:
    with connection(request) as conn:
        return JSONResponse(api.properties(conn, request.path_params["ref"], ancestors=_q(request, "ancestors")))


def get_card(request: Request) -> JSONResponse:
    """Устарело (до 0.3.0): то же, что GET /records/{ref}/properties, в форме amem.card/1."""
    with connection(request) as conn:
        return JSONResponse(api.card(conn, request.path_params["ref"], ancestors=_q(request, "ancestors")),
                            headers=DEPRECATED)


@contextlib.contextmanager
def _heavy(request: Request, *, snapshot: bool = False):
    """Соединение в транзакции с SET LOCAL statement_timeout: предел действует только до её конца."""
    with connection(request) as conn, conn.transaction():
        if snapshot:
            conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        conn.execute(f"SET LOCAL statement_timeout = {int(HEAVY_TIMEOUT_MS)}")
        yield conn


def get_graph(request: Request) -> JSONResponse:
    ref, limit = _q(request, "ref"), _q(request, "limit")
    with _heavy(request, snapshot=bool(ref) or limit == "all") as conn:
        return JSONResponse(api.graph(conn, ref, depth=_q(request, "depth"), limit=limit,
                                      project=_q(request, "project"), rels=_many(request, "rels"),
                                      status=_many(request, "status"), tag=_many(request, "tag"),
                                      kind=_many(request, "kind"), folder=_q(request, "folder"),
                                      owner=_owner(request), author=_many(request, "author"),
                                      crystal=_q(request, "crystal")))


def get_graph_roles(request: Request) -> JSONResponse:
    with _heavy(request, snapshot=True) as conn:
        return JSONResponse(api.graph_roles(conn, scope=_many(request, "scope"), owner=_owner(request),
                                            status=_many(request, "status")))


def get_graph_bridge(request: Request) -> JSONResponse:
    with _heavy(request, snapshot=True) as conn:
        return JSONResponse(api.graph_bridge(conn, _q(request, "ref"), scope=_many(request, "scope"),
                                             owner=_owner(request), status=_many(request, "status"),
                                             snapshot=_q(request, "snapshot")))


def get_changes(request: Request) -> JSONResponse:
    with connection(request) as conn:
        result = api.changes(conn, since=_q(request, "since"), until=_q(request, "until"),
                             who=_q(request, "who"), limit=_q(request, "limit"), crystal=_q(request, "crystal"),
                             principal=getattr(request.state, "team", None))
        _people_names(request, conn, [e.get("person") for e in result.get("events") or []])
        return JSONResponse(result)


def get_object(request: Request) -> JSONResponse:
    with connection(request) as conn:
        return JSONResponse(api.object_view(conn, request.path_params["id"], request.app.state.store))


def _person_file(request: Request, conn) -> None:
    """Правило 4 раздела 6.2 литературы (lit-6): файл, который человек добавил не из папки документов, без галочки
    «Для агентов» — содержимое, текст и лист только человеку с его cookie; модель получает 403 person_required."""
    if not request.app.state.team and not getattr(request.state, "cookie_person", False) \
            and objects.person_only(conn, request.path_params["id"]):
        raise problems.Problem(403, "person_required", "this file was added by the person from their own folder: "
                               "programs read it only after the box «For agents» is ticked")


# a file of a cloud crystal that is not here answers in a plain line, not with an error page (lit-31): it opens in a
# tab of its own
CLOUD_LINES = {"taken": {"ru": "Файл убран из облака.", "en": "The file was removed from the cloud."},
               "not_sent": {"ru": "Файла нет в облачном кристалле.", "en": "The file is not in the cloud crystal."},
               "away": {"ru": "Файл в облачном кристалле. Нажмите «Открыть».",
                        "en": "The file is in the cloud crystal. Press Open."}}
LOST_LINE = {"ru": "Файл не найден.", "en": "File not found."}
CUT_LINE = {"ru": "Искали не везде.", "en": "Not every folder was searched."}


def _line(request: Request, words: dict[str, str], cut: bool) -> Response:
    """Строка вместо файла; cut — предел остановил поиск переехавшего файла на этом компьютере."""
    from .. import lang
    language = lang.current() or ("ru" if request.headers.get("accept-language", "").startswith("ru") else "en")
    text = f"{words[language]} {CUT_LINE[language]}" if cut else words[language]
    return Response(text, status_code=404, media_type="text/plain; charset=utf-8",
                    headers={**FILE_HEADERS, **(problems.CUT if cut else {})})


def _lost_line(request: Request, error: Exception) -> Response | None:
    """Потерянный файл во вкладке браузера — тоже строка; программам и странице — problem+json."""
    if not isinstance(error, api.CopyMissing) or "text/html" not in request.headers.get("accept", ""):
        return None
    return _line(request, LOST_LINE, error.cut)


def _cloud_line(request: Request, conn, error: Exception | None) -> Response | None:
    from .. import cloud_file
    try:
        oid = objects.object_uuid(request.path_params["id"])
        n = int(request.path_params["n"])
    except (ValueError, TypeError):
        return None
    row = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s", (oid, n)).fetchone()
    cloud = cloud_file.view(conn, oid, row[0]) if row and row[0] else None
    if cloud is None:
        return None
    if cloud["stored"]:
        return _line(request, CLOUD_LINES["away"], False)
    return _line(request, CLOUD_LINES[cloud_file.absence(conn, oid, n)],
                 isinstance(error, api.CopyMissing) and error.cut)


def get_object_content(request: Request) -> FileResponse | Response:
    with connection(request) as conn:
        _person_file(request, conn)
        # a file that a cloud drive keeps only online («Не скачан») is read, and so downloaded, only for the person
        person = getattr(request.state, "cookie_person", False) and request.headers.get("x-amemo-agent") is None
        try:
            content = api.object_content(conn, request.app.state.store, request.path_params["id"],
                                         request.path_params["n"], online=person, now=_q(request, "now") == "1")
        except (api.CopyMissing, api.StoreUnavailable) as e:
            line = None if request.app.state.team else _cloud_line(request, conn, e)
            if line is None and person:
                line = _lost_line(request, e)
            if line is None:
                raise
            return line
    return FileCopy(content.path, media_type=content.media_type, headers=FILE_HEADERS, filename=content.filename,
                    content_disposition_type="inline" if content.inline else "attachment")


def get_object_text(request: Request) -> JSONResponse:
    with connection(request) as conn:
        _person_file(request, conn)
        return JSONResponse(api.object_text(conn, request.app.state.store, request.path_params["id"],
                                            request.path_params["n"], page=_q(request, "page")))


def get_object_sheet(request: Request) -> JSONResponse:
    with connection(request) as conn:
        _person_file(request, conn)
        return JSONResponse(api.object_sheet(conn, request.app.state.store, request.path_params["id"],
                                             request.path_params["n"], name=_q(request, "name"),
                                             cell_range=_q(request, "range")))


def get_vocab(request: Request) -> JSONResponse:
    with connection(request) as conn:
        scheme = request.path_params["scheme"]
        return JSONResponse(api.vocab_entries(conn, scheme, crystal=_q(request, "crystal")),
                            headers=DEPRECATED if scheme == "entity_class" else None)


def get_tags(request: Request) -> JSONResponse:
    with connection(request) as conn:
        return JSONResponse(api.tag_counts(conn, q=_q(request, "q"), limit=_q(request, "limit"),
                                           order=_q(request, "order"), crystal=_q(request, "crystal"),
                                           all=_q(request, "all")))


async def rename_tag(request: Request) -> JSONResponse:
    """Переименовать или объединить тег во всех записях личных кристаллов (amemo/tags.py): только человек в своей
    сессии приложения (session.person_only)."""
    session.person_only(request, "renaming a tag")
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.tags_rename(
        conn, body.get("from"), body.get("to"), agent=request.state.agent, merge=body.get("merge"))))


async def tidy_record(request: Request) -> JSONResponse:
    """Поправить оформление текста записи (amemo/textform.py): только человек в своей сессии приложения."""
    session.person_only(request, "tidying a text")
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.record_tidy(
        conn, request.path_params["ref"], body.get("n"), agent=request.state.agent)))


def get_suggest(request: Request) -> JSONResponse:
    with connection(request) as conn:
        return JSONResponse(api.suggest(conn, q=_q(request, "q"), target=_q(request, "target"),
                                        kind=_q(request, "kind"), limit=_q(request, "limit"),
                                        crystal=_q(request, "crystal")))


def get_templates(request: Request) -> JSONResponse:
    with connection(request) as conn:
        return JSONResponse(api.templates(conn, target=_q(request, "target"), crystal=_q(request, "crystal"),
                                          library=_q(request, "view") == "library"), headers=_deprecated(request))


async def put_my_template(request: Request) -> JSONResponse:
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.template_put(
        conn, request.path_params["code"], body, agent=request.state.agent)))


async def put_template_page(request: Request) -> JSONResponse:
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.template_page(
        conn, request.path_params["code"], body, agent=request.state.agent)))


def delete_my_template(request: Request) -> Response:
    with connection(request) as conn:
        api.template_delete(conn, request.path_params["code"], agent=request.state.agent)
    return Response(status_code=204)


def get_base(request: Request) -> JSONResponse:
    with connection(request) as conn:
        # Catalyst works for the person of an own amemo; on a team server nobody's choice narrows the number
        owner = None if getattr(request.state, "team", None) is not None else request.app.state.settings.agent
        return JSONResponse(api.base(conn, crystal=_q(request, "crystal"), owner=owner))


def get_backups(request: Request) -> JSONResponse:
    return JSONResponse(api.backup_list(request.app.state.settings.backups))


# --- запись: тело и вызов операции ---

def _too_large() -> problems.Problem:
    return problems.Problem(413, "too_large",
                            f"the request body is over {BODY_LIMIT // 1024} KiB: split the batch into parts")


def _constant(name: str):
    raise ValueError(f"{name} is not a JSON number")


def _body_timeout(detail: str) -> problems.Problem:
    return problems.Problem(408, "body_timeout", detail, headers={"Connection": "close"})


async def _stream(request: Request, *, total: float | None = None):
    """Куски тела запроса: следующий ждём не дольше BODY_IDLE, всё тело — не дольше total (None — без общего
    предела); иначе 408 body_timeout. Медленный клиент не держит соединение и разобранное тело сколько угодно."""
    deadline = None if total is None else time.monotonic() + total
    chunks = request.stream().__aiter__()
    while True:
        wait = BODY_IDLE if deadline is None else min(BODY_IDLE, deadline - time.monotonic())
        with anyio.move_on_after(max(wait, 0.0)) as waiting:
            try:
                chunk = await chunks.__anext__()
            except StopAsyncIteration:
                return
        if waiting.cancelled_caught:
            if deadline is not None and time.monotonic() >= deadline:
                raise _body_timeout(f"the request body did not arrive in full within {total:g} s")
            raise _body_timeout(f"the request body does not arrive: {BODY_IDLE:g} s without new data")
        yield chunk


async def _body(request: Request) -> dict:
    """JSON-объект тела записи; читается потоком до BODY_LIMIT байт, дальше — 413 (не дочитывая)."""
    length = request.headers.get("content-length", "").strip()
    if length.isascii() and length.isdigit() and (len(length) > 18 or int(length) > BODY_LIMIT):
        raise _too_large()                        # быстрый отказ; сам счёт — ниже, по пришедшим байтам
    chunks, size = [], 0
    async for chunk in _stream(request, total=BODY_TOTAL):
        size += len(chunk)
        if size > BODY_LIMIT:
            raise _too_large()
        chunks.append(chunk)
    raw = b"".join(chunks)
    if not raw.strip():
        raise problems.Problem(400, "bad_request", "a request body is required — a JSON object")
    try:
        body = json.loads(raw, parse_constant=_constant)
    except RecursionError:
        raise problems.Problem(400, "bad_request", "the JSON body is nested too deep") from None
    except ValueError as e:                       # и UnicodeDecodeError
        raise problems.Problem(400, "bad_request", f"the body is not JSON: {e}") from None
    if not isinstance(body, dict):
        raise problems.Problem(400, "bad_request", f"the body is not a JSON object but {type(body).__name__}")
    return body


async def _call(request: Request, operation):
    """operation(conn) в пуле потоков с соединением из пула службы: библиотека синхронная."""
    def run():
        with connection(request) as conn, timing.phase("operation"):
            return operation(conn)
    return await run_in_threadpool(run)


async def _change(request: Request, operation):
    """_call для операции, которая меняет записи: у программы права читаются заново и держатся до её конца
    (rights.held)."""
    def run(conn):
        with rights.held(conn, request.app.state.settings.agent):
            return operation(conn)
    return await _call(request, run)


# --- semantic link review: run-credential operations, scoped history, owner withdrawal ---

def _run_principal(request: Request):
    """Only session.Guard sets it, from a verified one-run credential; headers and body never do."""
    return getattr(request.state, "run_principal", None)


async def propose_link(request: Request) -> JSONResponse:
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.link_propose(
        conn, principal=_run_principal(request), rel=body.get("rel"), src=body.get("src"), dst=body.get("dst"),
        reason=body.get("reason"), rules_version=body.get("rules_version"), dry_run=body.get("dry_run") is True)))


async def claim_link_reviews(request: Request) -> JSONResponse:
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.link_review_claim(
        conn, principal=_run_principal(request), limit=body.get("limit"))))


async def resolve_link_proposal(request: Request) -> JSONResponse:
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.link_review_resolve(
        conn, request.path_params["id"], principal=_run_principal(request), verdict=body.get("verdict"),
        reason=body.get("reason"), counter=body.get("counter"))))


async def release_link_proposal(request: Request) -> JSONResponse:
    return JSONResponse(await _call(request, lambda conn: api.link_review_release(
        conn, request.path_params["id"], principal=_run_principal(request))))


async def get_link_changes(request: Request) -> JSONResponse:
    return JSONResponse(await _call(request, lambda conn: api.link_changes(
        conn, principal=_run_principal(request), cursor=_q(request, "cursor"), limit=_q(request, "limit"))))


async def list_link_proposals(request: Request) -> JSONResponse:
    return JSONResponse(await _call(request, lambda conn: api.link_proposals(
        conn, principal=_run_principal(request), atom=_q(request, "atom"), state=_q(request, "state"),
        limit=_q(request, "limit"))))


async def get_link_proposal(request: Request) -> JSONResponse:
    return JSONResponse(await _call(request, lambda conn: api.link_proposal(
        conn, request.path_params["id"], principal=_run_principal(request))))


async def withdraw_link(request: Request) -> JSONResponse:
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.link_withdraw(
        conn, request.path_params["id"], agent=request.state.agent, can_write=request.state.can_write,
        owner=request.app.state.settings.agent, reason=body.get("reason"))))


async def restore_link_veto(request: Request) -> JSONResponse:
    return JSONResponse(await _call(request, lambda conn: api.link_restore(
        conn, request.path_params["id"], agent=request.state.agent, can_write=request.state.can_write,
        owner=request.app.state.settings.agent)))


async def list_link_vetoes(request: Request) -> JSONResponse:
    return JSONResponse(await _call(request, lambda conn: api.link_vetoes(
        conn, principal=_run_principal(request), atom=_q(request, "atom"), active=_q(request, "active"))))


# --- очередь проверки ---

def list_review_items(request: Request) -> JSONResponse:
    with connection(request) as conn:
        return JSONResponse(api.review_items(conn, state=_q(request, "state"), reason=_q(request, "reason"),
                                             record=_q(request, "record"), limit=_q(request, "limit")))


def _review_owner(request: Request) -> bool:
    return request.state.agent == request.app.state.settings.agent and not getattr(request.state, "run_principal", None)


def list_review_queue(request: Request) -> JSONResponse:
    with _heavy(request, snapshot=True) as conn:
        return JSONResponse(api.review_queue_page(
            conn, state=_q(request, "state"), reason=_q(request, "reason"), who=_q(request, "who"),
            object_ref=_q(request, "object"), about=_q(request, "about"), query=_q(request, "q"),
            limit=_q(request, "limit"), cursor=_q(request, "cursor"),
            owner=_review_owner(request), crystal=_q(request, "crystal"), folder=_q(request, "folder")))


def preview_review_batch(request: Request) -> JSONResponse:
    """Что примет «Принять уверенные»: пункты с уверенной рекомендацией Каталиста (review_batch.preview)."""
    from .. import review_batch

    with connection(request) as conn:
        return JSONResponse(review_batch.preview(
            conn, reason=_q(request, "reason"), crystal=api._crystal(conn, _q(request, "crystal")),
            folder=_q(request, "folder") or None))


def _person_only(request: Request, what: str) -> None:
    """Только человек в своей сессии приложения (session.person_only: cookie, без заголовка агента и токена)."""
    from . import session

    session.person_only(request, what)


async def apply_review_batch(request: Request) -> JSONResponse:
    from .. import review_batch

    _person_only(request, "accepting Catalyst's advice as a group")
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: review_batch.apply(
        conn, body.get("items"), agent=request.state.agent, reason=body.get("reason"))))


async def undo_review_batch(request: Request) -> JSONResponse:
    from .. import review_batch

    _person_only(request, "undoing a group decision")
    return JSONResponse(await _call(request, lambda conn: review_batch.undo(
        conn, request.path_params["id"], agent=request.state.agent)))


def get_review_item(request: Request) -> JSONResponse:
    with _heavy(request, snapshot=True) as conn:
        return JSONResponse(api.review_item(conn, request.path_params["id"], owner=_review_owner(request)))


async def resolve_review_item(request: Request) -> JSONResponse:
    body = await _body(request)

    def run(conn):
        # расхождение командной записи на своём устройстве решает только человек приложения (person_only): решение
        # уходит на сервер команды его токеном
        if not request.app.state.team and conn.execute(
                "SELECT 1 FROM review_item WHERE id::text = %s AND reason = 'divergence'",
                (str(request.path_params["id"]),)).fetchone():
            session.person_only(request, "resolving a divergence")
        return api.review_resolve(conn, request.path_params["id"], agent=request.state.agent,
                                  outcome=body.get("outcome"), note=body.get("note"),
                                  confidence=body.get("confidence"), store=request.app.state.store,
                                  choices=body.get("choices"), whole=body.get("whole"), shown=body.get("shown"),
                                  shown_files=body.get("shown_files"))
    return JSONResponse(await _change(request, run))


async def withdraw_review_item(request: Request) -> JSONResponse:
    """Отозвать своё ждущее предложение версии: только человек (person_only; на сервере команды — Rule person и
    own_proposal), автор — своё, администратор — любое."""
    if not request.app.state.team:          # сервер команды: человек — по таблице ролей (Rule person)
        session.person_only(request, "withdrawing a version")
    principal = getattr(request.state, "team", None)

    def run(conn):
        return api.review_withdraw(conn, request.path_params["id"], agent=request.state.agent,
                                   person=principal.person if principal is not None else None,
                                   admin=principal is None or principal.role == "admin",
                                   store=request.app.state.store)
    return JSONResponse(await _call(request, run))


async def revert_changeset(request: Request) -> JSONResponse:
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.revert_changeset(
        conn, request.path_params["id"], agent=request.state.agent, reason=body.get("reason"),
        store=request.app.state.store)))


# --- дубликаты и объединение (спецификация 2026-12-15-amemo-duplicates-design) ---

def duplicate_candidates(request: Request) -> JSONResponse:
    with connection(request) as conn:
        return JSONResponse(api.duplicates_candidates(
            conn, kind=_q(request, "kind"), label=_q(request, "label"),
            aliases=request.query_params.getlist("alias") or None, crystal=_q(request, "crystal"),
            exclude=_q(request, "exclude"), lang=_q(request, "lang")))


def clear_duplicates(request: Request) -> JSONResponse:
    with connection(request) as conn:
        return JSONResponse(api.duplicates_clear(conn, lang=_q(request, "lang")))


def _person_of_the_app(request: Request, what: str) -> None:
    """Своя служба: группа явных пар, отмена объединения и снятие «это разные» — только человек приложения
    (session.person_only, PR #188). На сервере команды то же решают правила access (участник-человек, своё
    объединение), а person_only там отказывает всем — поэтому только у своей службы."""
    if not request.app.state.team:
        session.person_only(request, what)


async def merge_clear_duplicates(request: Request) -> JSONResponse:
    _person_of_the_app(request, "merging the clear pairs")
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.duplicates_merge_clear(
        conn, agent=request.state.agent, items=body.get("items"))))


async def scan_duplicates(request: Request) -> JSONResponse:
    """Найти дубликаты по кнопке в очереди проверки: тот же обход, что `amemo duplicates scan` и Каталист."""
    _person_of_the_app(request, "starting the duplicate scan")
    return JSONResponse(await _call(request, lambda conn: api.duplicates_scan(conn, agent=request.state.agent)))


# --- документы, поиск и распознавание сканов (G25, amemo/doc_settings.py) ---

async def document_settings(request: Request) -> JSONResponse:
    """GET — что действует; PUT — записать в amemo.toml (только человек своего приложения). Папка документов и
    выключатель смыслового поиска действуют сразу, распознавание — со следующего скана."""
    from .. import doc_settings

    state = request.app.state
    if request.method == "PUT":
        session.person_only(request, "changing the documents, search and recognition settings")
        body = await _body(request)
        state.doc_asked = turn = getattr(state, "doc_asked", 0) + 1
        def run():
            # недостающие языки — до блокировки (загрузка долгая); само изменение — под LOCK и к настройкам, какие
            # они сейчас: параллельное сохранение из другого окна не теряется (M6). Пока языки качались, человек мог
            # выбрать другое: ключ, записанный более поздним запросом, остаётся за ним
            doc_settings.fetch(state.settings, body)
            with doc_settings.LOCK:
                written = state.doc_written = getattr(state, "doc_written", {})
                fresh = {k: v for k, v in body.items() if written.get(k, 0) < turn}
                if body and not fresh:
                    return
                state.settings = doc_settings.change(state.settings, fresh)
                written.update(dict.fromkeys(fresh, turn))
                state.store.docs = state.settings.docs      # objects.locate ищет файлы без копии уже в новой папке
        try:
            await run_in_threadpool(run)
        except doc_settings.DocSettingsError as e:
            raise problems.Problem(e.status, e.code, str(e), **e.extra) from None
        if "semantic" in body:
            state.provider_chosen = False         # выбрать provider заново: смысловой канал включили или выключили
            wake = getattr(state, "embed_wake", None)
            if body["semantic"] and wake is not None:
                wake.set()                        # досчитать вектора записей, сделанных без поиска, сразу (M8)
    return JSONResponse(await _call(request, lambda conn: doc_settings_view(state, conn, request)),
                        headers={"Cache-Control": "no-store"})


async def download_search_model(request: Request) -> JSONResponse:
    """«Скачать» модель смыслового поиска (G25b): загрузка в фоне по нажатию человека своего приложения; ответ — тот
    же DocumentSettings, search.download показывает, сколько уже скачано."""
    from .. import model_download

    state = request.app.state
    session.person_only(request, "downloading the semantic search model")

    def ready():
        state.provider_chosen = False               # выбрать provider заново: у модели теперь есть файлы

    model_download.start(state.pool.connection, on_ready=ready)
    return JSONResponse(await _call(request, lambda conn: doc_settings_view(state, conn, request)), status_code=202,
                        headers={"Cache-Control": "no-store"})


def doc_settings_view(state, conn, request: Request) -> dict:
    from .. import doc_settings

    return doc_settings.view(conn, state.settings, provider=provider(request), kept=getattr(state, "embed_kept", None),
                             store=state.store)


def merge_preview(request: Request) -> JSONResponse:
    with connection(request) as conn:
        return JSONResponse(api.merge_preview(conn, _q(request, "survivor"), _q(request, "retired")))


async def merge_records(request: Request) -> JSONResponse:
    body = await _body(request)
    done = await _call(request, lambda conn: api.merge_records(
        conn, survivor=body.get("survivor"), retired=body.get("retired"), text=body.get("text"),
        review_item=body.get("review_item"), agent=request.state.agent, store=request.app.state.store,
        choices=body.get("choices")))
    return JSONResponse(done, status_code=201)


async def undo_merge(request: Request) -> JSONResponse:
    _person_of_the_app(request, "undoing a merge")
    return JSONResponse(await _call(request, lambda conn: api.merge_undo(
        conn, request.path_params["id"], agent=request.state.agent)))


async def mark_distinct(request: Request) -> JSONResponse:
    body = await _body(request)
    if body.get("answer") == "edition":                  # «Другая редакция» (литература 5.9, lit-21)
        _person_of_the_app(request, "making two cards editions of one work")
        return JSONResponse(await _call(request, lambda conn: api.card_editions(
            conn, a=body.get("a"), b=body.get("b"), review_item=body.get("review_item"),
            agent=request.state.agent, store=request.app.state.store, choices=body.get("choices"),
            survivor=body.get("survivor"))), status_code=201)
    done = await _call(request, lambda conn: api.mark_distinct(
        conn, a=body.get("a"), b=body.get("b"), reason=body.get("reason"), review_item=body.get("review_item"),
        agent=request.state.agent, store=request.app.state.store))
    return JSONResponse(done, status_code=201)


async def undo_merge_of_record(request: Request) -> JSONResponse:
    _person_of_the_app(request, "undoing a merge")
    return JSONResponse(await _call(request, lambda conn: api.merge_undo_record(
        conn, request.path_params["ref"], agent=request.state.agent, store=request.app.state.store)))


async def withdraw_distinct(request: Request) -> JSONResponse:
    _person_of_the_app(request, "withdrawing a mark that two records differ")
    return JSONResponse(await _call(request, lambda conn: api.withdraw_distinct(
        conn, request.path_params["id"], agent=request.state.agent)))


async def enqueue_review(request: Request) -> JSONResponse:
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.review_enqueue(
        conn, agent=request.state.agent, ref=body.get("ref"), reason=body.get("reason"), note=body.get("note"),
        store=request.app.state.store)))


def get_review_stats(request: Request) -> JSONResponse:
    with connection(request) as conn:
        return JSONResponse(api.review_stats(conn, days=_q(request, "days")))


# --- задачи агентам ---

def list_tasks(request: Request) -> JSONResponse:
    with connection(request) as conn:
        return JSONResponse(api.task_list(conn, state=_q(request, "state"), object=_q(request, "object")))


async def create_task(request: Request) -> JSONResponse:
    """Поставить задачу (человек или модель; токен только для чтения — 403 у session.Guard): 202 и task_id, и при
    повторе — тот же id незакрытой задачи."""
    body = await _body(request)
    made, _ = await _call(request, lambda conn: api.task_create(
        conn, agent=request.state.agent, kind=body.get("kind"), object=body.get("object"),
        version=body.get("version"), note=body.get("note")))
    return JSONResponse(made, status_code=202)


# --- submit ---

def _typed(request: Request, proposals) -> bool:
    """net-11, строка 1 таблицы «Чья подпись у текста»: человек своей службы набрал тексты в редакторе — запрос
    проходит session.person_only, и в каждом предложении есть текст и нет restore_revision, room и together."""
    try:
        session.person_only(request, "typing")
    except problems.Problem:
        return False
    return isinstance(proposals, list) and bool(proposals) and all(
        isinstance(p, dict) and isinstance(p.get("payload"), dict) and p["payload"]
        and not any(k in p for k in ("restore_revision", "room", "together")) for p in proposals)


async def submit(request: Request) -> JSONResponse:
    body = await _body(request)
    if api.CREDIT_INPUT_FIELDS.intersection(body):
        raise problems.Problem(400, "bad_request", "the service assigns revision credit")
    state = request.app.state
    room, shared = None, False
    if state.team and await run_in_threadpool(_replayed, request, body.get("client_key")):
        given = body.get("proposals")                  # the receipt answers; the room is not asked again
        shared = isinstance(given, list) and any(isinstance(p, dict) and "together" in p for p in given)
        if shared:                                     # as save rewrote them; a plain batch repeats as it came
            body["proposals"] = [{k: v for k, v in p.items() if k not in ("together", "room", "room_version")}
                                 if isinstance(p, dict) else p for p in given]
    elif state.team:
        from .http_live import save
        room = save(request, body)                 # a shared text: the room's checks, the proposal rewritten
        shared = room is not None
        if room is not None and room[3]:
            rid = body["proposals"][0]["record_id"]
            return JSONResponse({"records": [{"ref": f"atm:{rid}", "record_id": rid, "same": "main"}],
                                 "same": "main"})
    if room is None:
        return JSONResponse(await _write(request, body, None, shared))
    from .http_live import moved, release
    try:
        return JSONResponse(await _write(request, body, room, shared))
    except api.CheckRejected as e:
        if not any(issue["code"] == "revision_stale" for issue in e.issues):
            raise
        # another revision came while this one was being written (read-15 live-server-0): nothing is written, the
        # room takes that revision in, and the app freezes its text again
        await moved(request, room)
        raise problems.Problem(409, "room_moved", "the record was changed meanwhile: freeze and write again") from None
    finally:
        release(room)


# 0.1.0a19 sends no `resent`: the reason alone, always in these words, tells a revision the server lost from an edit
_LOST_REASON = re.compile(r"sent again after the server lost revision [0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")


def _resent(body: dict) -> bool:
    """A revision this server lost and gets again (sync.resend_lost): an exchange, not a new text of a program."""
    if body.get("resent") is True:
        return True
    reason, proposals = body.get("reason"), body.get("proposals")
    if not isinstance(reason, str) or not _LOST_REASON.fullmatch(reason):
        return False
    return isinstance(proposals, list) and len(proposals) == 1 and isinstance(proposals[0], dict) \
        and None not in (proposals[0].get("record_id"), proposals[0].get("base_revision"))


async def _write(request: Request, body: dict, room, shared: bool) -> dict:
    """The write of POST /submit; room — what http_live.save gave for a shared text."""
    state, team = request.app.state, getattr(request.state, "team", None)
    together = {0: room[2]} if room is not None and room[2] else None
    fresh = not (state.team and _resent(body))                         # a new text: the entrance for programs
    result = await _change(request, lambda conn: api.submit(
        conn, state.store, state.settings.docs, agent=request.state.agent, proposals=body.get("proposals"),
        links=body.get("links"), reason=body.get("reason"), provider=provider(request), together=together,
        room_base=shared, client_key=body.get("client_key"), inferred_destination=body.get("crystal") is None,
        typed=_typed(request, body.get("proposals")), signer=getattr(team, "person", None),
        pasted=body.get("pasted"),
        outside=fresh, tidy=fresh and room is None,                    # a shared text keeps the letters of its room
        from_copy=session.from_copy(request),
        crystal=destinations.for_submit(
            conn, body.get("proposals"), body.get("crystal"), owner=state.settings.agent,
            external=not request.state.cookie_person or request.state.agent != state.settings.agent)))
    if request.state.agent.startswith("person:") and any(r.get("ref", "").startswith("atm:") for r in result["records"]):
        state.capture_work.wake.set()
    if room is not None and not result.get("replayed"):
        from .http_live import saved
        await saved(request, room, result)
    if state.team:                                  # look goes out to the streams of the channel at once («Сейчас»)
        from .http_live import poke
        poke(request.app)
    return result


def _replayed(request: Request, client_key) -> bool:
    """A repeat of a batch already written under this client_key: api.submit answers it from the receipt, the room
    is not asked again (it may have moved on since)."""
    if not isinstance(client_key, str) or not api.CLIENT_KEY.fullmatch(client_key):
        return False
    with request.app.state.pool.connection() as conn:
        return conn.execute("SELECT 1 FROM submit_receipt WHERE client_key = %s", (client_key,)).fetchone() is not None


# --- drafts on the device (plan 2026-12-04-amemo-offline-capture; format in amemo/drafts.py) ---

def _drafts_owner(request: Request) -> Path:
    """Drafts belong to the person of the local service: the model and the shared service (tokens) get 403."""
    settings = request.app.state.settings
    if getattr(request.state, "token", None) is not None or request.state.agent != settings.agent:
        raise problems.Problem(403, "forbidden", "drafts on the device belong to the person of the local service")
    return settings.state


def _draft_error(e: Exception) -> problems.Problem:
    if isinstance(e, drafts.NotYours):
        return problems.Problem(404, "not_found", "no such draft of this crystal")
    if isinstance(e, drafts.PrivateDraft):
        return problems.Problem(422, "private_draft", str(e))
    if isinstance(e, drafts.Changed):
        return problems.Problem(409, "draft_changed", str(e))
    return problems.Problem(400, "bad_request", str(e))


def list_drafts(request: Request) -> JSONResponse:
    """Every draft on the device with its state. Text goes out only for this vault's drafts without a private span;
    a private original, another vault's draft and an unbound one go out as metadata (recovered in the native shell,
    where the original stays)."""
    state = _drafts_owner(request)
    return JSONResponse({"drafts": drafts.public_listing(state, vault=request.app.state.base_id)})


async def save_draft(request: Request) -> JSONResponse:
    state = _drafts_owner(request)
    body = await _body(request)
    try:
        saved = await run_in_threadpool(lambda: drafts.save(state, {**body, "id": request.path_params["id"]},
                                                           vault=request.app.state.base_id))
    except (ValueError, drafts.NotYours) as e:
        raise _draft_error(e) from None
    return JSONResponse({"id": saved["id"], "saved": "device", "updated": saved["updated"]})


async def deliver_drafts(request: Request) -> JSONResponse:
    """The delivery of the service's start once more: a page asks for it when it loads, for what the start screen or a
    lost response left on the device since then. skip: the drafts its browser still holds stay with it."""
    state, app = _drafts_owner(request), request.app.state
    body = await _body(request) if await request.body() else {}
    skip = body.get("skip") or []
    if not isinstance(skip, list) or not all(isinstance(id_, str) for id_ in skip):
        raise problems.Problem(400, "bad_request", "skip: a list of draft ids is required")
    report = await _call(request, lambda conn: drafts.deliver(
        conn, app.store, app.settings.docs, state, agent=app.settings.agent, vault=app.base_id, skip=frozenset(skip)))
    if report["delivered"]:
        app.capture_work.wake.set()
    return JSONResponse(report)


def delete_draft(request: Request) -> Response:
    try:
        drafts.remove_owned(_drafts_owner(request), request.path_params["id"], vault=request.app.state.base_id,
                            file=_q(request, "file"), updated=_q(request, "updated"))
    except (ValueError, drafts.NotYours) as e:
        raise _draft_error(e) from None
    return Response(status_code=204)


# --- кристаллы ---

def get_crystals(request: Request) -> JSONResponse:
    with connection(request) as conn:
        return JSONResponse(api.crystal_list(conn))


async def create_crystal(request: Request) -> JSONResponse:
    body = await _body(request)
    made = await _call(request, lambda conn: api.crystal_create(conn, body.get("name"), agent=request.state.agent))
    return JSONResponse(made, status_code=201)


async def rename_crystal(request: Request) -> JSONResponse:
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.crystal_rename(
        conn, request.path_params["id"], body.get("name"), agent=request.state.agent)))


async def crystal_defaults(request: Request) -> JSONResponse:
    """POST /crystals/defaults {lang}: the language of the screen is known; the default names of the person's own
    crystals follow it (crystals.default_names). Only the person of this amemo."""
    from .. import crystals as crystals_
    session.person_only(request, "naming the own crystals")
    body = await _body(request)
    owner = request.state.agent
    return JSONResponse({"renamed": await _call(request, lambda conn: crystals_.default_names(
        conn, body.get("lang"), owner))})


async def move_to_crystal(request: Request) -> JSONResponse:
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.crystal_move(
        conn, request.path_params["id"], body.get("refs"), agent=request.state.agent)))


async def merge_crystal(request: Request) -> JSONResponse:
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.crystal_merge(
        conn, request.path_params["id"], body.get("into"), agent=request.state.agent)))


async def get_crystal_kinds(request: Request) -> JSONResponse:
    return JSONResponse(await _call(request, lambda conn: api.crystal_kinds(conn, request.path_params["id"],
                                                                           counts=_q(request, "counts"))))


async def put_crystal_kinds(request: Request) -> JSONResponse:
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.crystal_kinds_set(
        conn, request.path_params["id"], allowed=body.get("allowed"), personal=body.get("personal"),
        agent=request.state.agent, changed_at=body.get("changed_at"), versioned="changed_at" in body)))


def get_crystal_news(request: Request) -> JSONResponse:
    with connection(request) as conn:
        result = api.crystal_news(conn, request.path_params["id"], owner=_owner(request),
                                  agent=request.state.agent, everything=_q(request, "all"),
                                  topic=_q(request, "topic"), limit=_q(request, "limit"))
        _people_names(request, conn, [e.get("by") for e in result.get("events") or [] if isinstance(e, dict)])
        return JSONResponse(result)


async def post_crystal_read(request: Request) -> JSONResponse:
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.crystal_read(
        conn, request.path_params["id"], owner=_owner(request), agent=request.state.agent, up_to=body.get("up_to"))))


def get_projects(request: Request) -> JSONResponse:
    with connection(request) as conn:
        return JSONResponse(binding.listing(conn))


async def decide_project(request: Request) -> JSONResponse:
    """Доверять, отклонить или отозвать привязку проекта — только человек, вошедший в приложение (cookie сессии):
    запрос без неё или с X-Amemo-Agent — 403; на сервере команды маршрут выключен (access.HTTP)."""
    session.person_only(request, "confirming a project")
    body = await _body(request)
    root, crystal = body.get("root"), body.get("crystal")
    if not isinstance(root, str) or not root or len(root) > 4096:
        raise api.BadRequest("root: the repository root from GET /projects is required")
    try:
        crystal_id = uuid.UUID(str(crystal))
    except ValueError:
        raise api.BadRequest("crystal: the UUID of a crystal is required") from None
    decided = await _call(request, lambda conn: binding.decide(
        conn, root, crystal_id, body.get("decision"), agent=request.state.agent))
    _forget_sessions(request, decided["root"])
    return JSONResponse(decided)


def _forget_sessions(request: Request, root: str) -> None:
    """Открытые сессии агентов в этой папке забывают привязку, которую запомнила служба: следующая запись без
    crystal идёт, как без привязки, пока хук начала сессии не прочтёт её заново."""
    endpoint = getattr(request.app.state, "mcp", None)
    if endpoint is not None:
        endpoint.runtime.forget(root)


async def bind_project(request: Request) -> JSONResponse:
    """Привязать папку-репозиторий к кристаллу из приложения (amemo project bind): файл .amemo.toml пишется на машине
    службы — только человек своей локальной службы (cookie сессии, без токенов); на сервере команды выключено."""
    session.person_only(request, "binding a project")
    if not _local_owner(request):
        raise api.Forbidden("a folder on this computer is bound only by the person of the local service")
    body = await _body(request)
    bound = await _call(request, lambda conn: binding.bind(
        conn, body.get("path"), body.get("crystal"), agent=request.state.agent, force=body.get("force") is True))
    _forget_sessions(request, bound["root"])
    return JSONResponse(bound)


async def unbind_project(request: Request) -> JSONResponse:
    """Отвязать проект: доверие снимается, файл .amemo.toml этого кристалла удаляется — как bind, только человек
    своей локальной службы."""
    session.person_only(request, "unbinding a project")
    if not _local_owner(request):
        raise api.Forbidden("a folder on this computer is unbound only by the person of the local service")
    body = await _body(request)
    gone = await _call(request, lambda conn: binding.unbind(
        conn, body.get("root"), body.get("crystal"), agent=request.state.agent))
    _forget_sessions(request, gone["root"])
    return JSONResponse(gone)


# --- папки ---

async def create_folder(request: Request) -> JSONResponse:
    body = await _body(request)
    made = await _call(request, lambda conn: api.folder_create(conn, body.get("path"), agent=request.state.agent))
    return JSONResponse(made, status_code=201)


def delete_folder(request: Request) -> Response:
    with connection(request) as conn:
        api.folder_delete(conn, request.path_params["path"], agent=request.state.agent)
    return Response(status_code=204)


async def rename_folder(request: Request) -> JSONResponse:
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.folder_rename(
        conn, request.path_params["path"], body.get("path"), agent=request.state.agent)))


async def move_record(request: Request) -> JSONResponse:
    body = await _body(request)
    if "folder" not in body:
        raise problems.Problem(400, "bad_request",
                               "body: the field folder is required — a folder path or null (no folder)")
    may_create = access.may_create_folders(getattr(request.state, "team", None))
    return JSONResponse(await _change(request, lambda conn: api.record_folder(
        conn, request.path_params["ref"], body["folder"], agent=request.state.agent, may_create=may_create,
        store=request.app.state.store)))


async def move_records(request: Request) -> JSONResponse:
    body = await _body(request)
    if "folder" not in body or "refs" not in body:
        raise problems.Problem(400, "bad_request",
                               "body: refs (a list of references) and folder (a folder path or null) are required")
    may_create = access.may_create_folders(getattr(request.state, "team", None))
    return JSONResponse(await _change(request, lambda conn: api.records_folder(
        conn, body["refs"], body["folder"], agent=request.state.agent, may_create=may_create,
        store=request.app.state.store, create=body.get("create") is not False)))


async def put_records_away(request: Request) -> JSONResponse:
    session.person_only(request, "putting records away")
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.records_away(
        conn, body.get("refs"), agent=request.state.agent)))


async def bring_records_back(request: Request) -> JSONResponse:
    session.person_only(request, "bringing records back")
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.records_back(
        conn, body.get("refs"), agent=request.state.agent, store=request.app.state.store)))


# --- подборки ---

def _bundle_links(made: dict) -> dict:
    bid = made["id"]
    return {"id": bid, "summary": made["summary"], "download": f"{API}/bundles/{bid}/download",
            "report": f"{API}/bundles/{bid}/report" if made["has_report"] else None}


async def export_bundle(request: Request) -> JSONResponse:
    body = await _body(request)
    if body.get('crystal') is not None:
        session.person_only(request, 'exporting a complete crystal')
    state = request.app.state
    made = await _call(request, lambda conn: api.bundle_export(
        conn, state.store, state.settings.state, agent=request.state.agent, owner=session.owner(request),
        selection=body.get("selection"), with_files=body.get("with_files"), with_packs=body.get("with_packs"),
        anthology=body.get("anthology"), title=body.get("title"), notes_format=body.get("format"),
        notes_lang=body.get("lang"), quota=state.settings.state_quota, crystal=body.get('crystal'),
        person=_owner(request), leave_out=body.get("leave_out")))
    return JSONResponse(_bundle_links(made))


async def count_bundle(request: Request) -> JSONResponse:
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.bundle_count(
        conn, selection=body.get("selection"), anthology=body.get("anthology"), person=_owner(request),
        private=_review_owner(request))))


class HeldFile(StreamingResponse):
    """Файл, открытый до ответа: очистка по сроку, удалившая его между проверкой и отдачей, ответ не обрывает
    (открытый файл читается и после удаления), а удалённый до открытия — 404 (_hold), а не 500. Отдаётся потоком из
    того же открытого файла (StreamingResponse — открытый API Starlette): весь (200), один диапазон (206 с
    Content-Range) или, при нескольких, весь файл (200 — RFC 9110 разрешает Range не выполнять); неверный Range —
    problem+json, как у FileCopy. HEAD — только заголовки."""

    chunk_size = 64 * 1024

    def __init__(self, handle, *, media_type: str, headers=None, filename: str | None = None,
                 content_disposition_type: str = "attachment"):
        self._handle = handle
        self._stat = os.fstat(handle.fileno())
        self._part: tuple[int, int] = (0, self._stat.st_size)
        super().__init__(self._chunks(), media_type=media_type, headers=headers)
        if filename is not None:
            quoted = quote(filename)
            self.headers.setdefault("content-disposition", f'{content_disposition_type}; filename="{filename}"'
                                    if quoted == filename else
                                    f"{content_disposition_type}; filename*=utf-8''{quoted}")
        mtime, size = self._stat.st_mtime, self._stat.st_size
        self.headers.setdefault("accept-ranges", "bytes")
        self.headers.setdefault("last-modified", formatdate(mtime, usegmt=True))
        self.headers.setdefault("etag", '"' + hashlib.md5(f"{mtime}-{size}".encode(), usedforsecurity=False)
                                .hexdigest() + '"')

    def _read(self, at: int, n: int) -> bytes:
        self._handle.seek(at)
        return self._handle.read(n)

    async def _chunks(self):
        at, end = self._part
        while at < end:
            chunk = await anyio.to_thread.run_sync(self._read, at, min(self.chunk_size, end - at))
            if not chunk:
                raise RuntimeError("the held file is shorter than expected")
            at += len(chunk)
            yield chunk

    async def __call__(self, scope, receive, send) -> None:
        try:
            size = self._stat.st_size
            found = _ranges(scope, self.headers, size) if scope["type"] == "http" else None
            if found is not None and len(found) == 1:
                start, end = self._part = found[0]
                self.status_code = 206
                self.headers["content-range"] = f"bytes {start}-{end - 1}/{size}"
            self.headers["content-length"] = str(self._part[1] - self._part[0])
            if scope["type"] == "http" and scope["method"].upper() == "HEAD":
                self._part = (0, 0)
            await super().__call__(scope, receive, send)
        finally:
            self._handle.close()


def _hold(path: Path, what: str):
    try:
        return open(path, "rb")
    except (FileNotFoundError, NotADirectoryError, IsADirectoryError):
        raise api.Missing(f"the {what} is gone: it is kept for a day, make it again") from None


def download_bundle(request: Request) -> FileResponse:
    found = api.bundle_download(request.app.state.settings.state, request.path_params["id"],
                                owner=session.owner(request))
    return HeldFile(_hold(found.path, "bundle"), media_type="application/zip", headers=FILE_HEADERS,
                    filename=found.filename, content_disposition_type="attachment")


def bundle_report(request: Request) -> FileResponse:
    path = api.bundle_report(request.app.state.settings.state, request.path_params["id"],
                             owner=session.owner(request))
    return HeldFile(_hold(path, "report"), media_type="text/html; charset=utf-8", headers=REPORT_HEADERS)


class _Upload:
    """Приёмник multipart/form-data загрузки (/bundles/inspect, POST /objects): поле file — потоком в файл на диске,
    прочие поля и заголовки частей — не больше FORM_LIMIT байт вместе (текст полей из keep сохраняется в fields);
    файл больше UPLOAD_LIMIT — 413, не дочитывая. filename — имя файла из заголовка части file."""

    def __init__(self, path: Path, room: int | None = None, quota: int | None = None, *, what: str = "bundle",
                 hint: str = "one field file with the bundle zip is required", keep: tuple[bytes, ...] = (),
                 limit: int | None = None):
        self.limit = UPLOAD_LIMIT if limit is None else limit
        self.path, self.out, self.keep = path, None, keep
        self.room, self.quota = room, quota        # остаток места владельца (AMEMO_STATE_QUOTA) и сам предел
        self.what, self.hint = what, hint
        self.size = self.form = 0
        self.field = self.header = b""
        self.disposition = b""
        self.name: bytes | None = None
        self.fields: dict[bytes, bytes] = {}
        self.filename: bytes | None = None
        self.in_file = self.got_file = self.file_done = self.ended = False

    def callbacks(self) -> dict:
        return {"on_part_begin": self.part_begin, "on_header_field": self.header_field,
                "on_header_value": self.header_value, "on_header_end": self.header_end,
                "on_headers_finished": self.headers_finished, "on_part_data": self.part_data,
                "on_part_end": self.part_end, "on_end": self.end}

    def _count_form(self, n: int) -> None:
        self.form += n
        if self.form > FORM_LIMIT:
            raise problems.Problem(413, "too_large",
                                   f"the fields of the upload form are over {FORM_LIMIT // 1024} KiB: {self.hint}")

    def part_begin(self) -> None:
        self.disposition, self.in_file, self.name = b"", False, None

    def header_field(self, data: bytes, start: int, end: int) -> None:
        self._count_form(end - start)
        self.field += data[start:end]

    def header_value(self, data: bytes, start: int, end: int) -> None:
        self._count_form(end - start)
        self.header += data[start:end]

    def header_end(self) -> None:
        if self.field.lower() == b"content-disposition":
            self.disposition = self.header
        self.field = self.header = b""

    def headers_finished(self) -> None:
        _, options = parse_options_header(self.disposition)
        name = options.get(b"name")
        if name != b"file":
            if name in self.keep:                 # прочие поля читаются (в пределе FORM_LIMIT) и не нужны
                if name in self.fields:
                    raise problems.Problem(400, "bad_request",
                                           f"{self.what} upload: the field {name.decode()} must be single")
                self.name, self.fields[name] = name, b""
            return
        if self.got_file:
            raise problems.Problem(400, "bad_request", f"{self.what} upload: the field file must be single")
        self.got_file = self.in_file = True
        self.filename = options.get(b"filename")
        self.out = open(self.path, "xb")

    def part_data(self, data: bytes, start: int, end: int) -> None:
        if not self.in_file:
            self._count_form(end - start)
            if self.name is not None:
                self.fields[self.name] += data[start:end]
            return
        self.size += end - start
        if self.size > self.limit:
            raise _upload_too_large(self.what, self.limit)
        if self.room is not None and self.size > self.room:
            raise api.quota_exceeded(self.quota - self.room, self.quota, f"{self.what} upload")
        self.out.write(data[start:end])

    def part_end(self) -> None:
        self.name = None
        if self.in_file:
            self.out.close()
            self.in_file, self.file_done = False, True

    def end(self) -> None:
        self.ended = True

    def close(self) -> None:
        if self.out is not None:
            self.out.close()

    def text(self, name: bytes) -> str | None:
        """Текст поля формы (UTF-8) или None — поля не было."""
        raw = self.fields.get(name)
        if raw is None:
            return None
        try:
            return raw.decode("utf-8")
        except UnicodeDecodeError:
            raise problems.Problem(400, "bad_request", f"{self.what} upload: the field {name.decode()} is not UTF-8") \
                from None


def _upload_too_large(what: str = "bundle", limit: int | None = None) -> problems.Problem:
    if limit is None:
        limit = UPLOAD_LIMIT
    if what == "bundle":
        return problems.Problem(413, "too_large", f"the bundle file is over {UPLOAD_LIMIT // (1 << 20)} MiB — "
                                f"the limit for unpacking a bundle")
    return problems.Problem(413, "too_large", f"the file is over {limit // (1 << 20)} MiB — the upload limit")


def _boundary(request: Request, what: str, limit: int | None = None) -> bytes:
    """boundary multipart и быстрый отказ по Content-Length (сам счёт — по пришедшим байтам, в _receive)."""
    _, params = parse_options_header(request.headers.get("content-type"))
    boundary = params.get(b"boundary")
    if not boundary:
        raise problems.Problem(400, "bad_request", f"{what} upload: Content-Type has no boundary")
    limit = UPLOAD_LIMIT if limit is None else limit
    length = request.headers.get("content-length", "").strip()
    if length.isascii() and length.isdigit() and (len(length) > 18 or int(length) > limit + FORM_LIMIT):
        raise _upload_too_large(what, limit)
    return boundary


async def _receive(request: Request, boundary: bytes, upload: _Upload) -> None:
    """Тело multipart — в upload потоком; при любой ошибке недокачанный файл удаляется."""
    parser = python_multipart.MultipartParser(boundary, upload.callbacks())
    total = 0
    try:
        try:
            async for chunk in _stream(request):
                await run_in_threadpool(parser.write, chunk)     # запись на диск — не в цикле событий
                if upload.ended:
                    break                         # после финального boundary тело дальше не читается
                # все байты тела до конца формы: пустые части и преамбула — тоже; проверка после разбора куска,
                # чтобы хвост за финальным boundary в том же куске не считался (кусок — не больше буфера сервера)
                total += len(chunk)
                if total > upload.limit + FORM_LIMIT:
                    raise _upload_too_large(upload.what, upload.limit)
            parser.finalize()
        except MultipartParseError as e:
            if upload.what == "chat":
                raise problems.Problem(400, "bad_request", "invalid chat upload") from None
            raise problems.Problem(400, "bad_request", f"{upload.what} upload: the body is not multipart/form-data: "
                                   f"{e}") from None
        finally:
            upload.close()
        if not upload.got_file:
            raise problems.Problem(400, "bad_request", f"{upload.what} upload: {upload.hint}")
        if not (upload.file_done and upload.ended):
            raise problems.Problem(400, "bad_request",
                                   f"{upload.what} upload: the body was cut before the end of the file")
    except BaseException:
        upload.path.unlink(missing_ok=True)
        raise


async def inspect_bundle(request: Request) -> JSONResponse:
    """Загрузка подборки (Origin обязателен — проверяет session.Guard): файл — потоком во временный файл
    в AMEMO_STATE/uploads, сверх UPLOAD_LIMIT — 413 и недокачанное удаляется; затем bundle.inspect без базы.
    Заметки Markdown (.md или zip хранилища Obsidian) — тем же путём: отчёт notes_md.inspect."""
    boundary = _boundary(request, "bundle")
    settings = request.app.state.settings
    state, quota, owner = settings.state, settings.state_quota, session.owner(request)
    room = await run_in_threadpool(api.upload_room, state, owner, quota)
    upload_id, part = await run_in_threadpool(api.upload_begin, state)
    upload = _Upload(part, room, quota)
    await _receive(request, boundary, upload)
    name = (upload.filename or b"").decode("utf-8", "replace") or None
    return JSONResponse(await run_in_threadpool(lambda: api.upload_finish(state, upload_id, part, owner=owner,
                                                                          quota=quota, filename=name)))


async def upload_object(request: Request) -> JSONResponse:
    """Загрузка файла в папку документов (Origin обязателен — session.Guard; разд. 6a.4): поле file — потоком во
    временный файл в корне AMEMO_DOCS (тот же предел UPLOAD_LIMIT, квота AMEMO_STATE_QUOTA не тратится), поле path —
    путь в папке документов (иначе Загрузки/<имя>); затем api.object_upload: 201 — записан, 200 — уже лежал."""
    boundary = _boundary(request, "file")
    docs = request.app.state.settings.docs
    part = await run_in_threadpool(api.object_upload_begin, docs)
    upload = _Upload(part, what="file", keep=(b"path",),
                     hint="the field file with the file is required (and, if needed, path — a path in the "
                          "documents folder)")
    await _receive(request, boundary, upload)
    try:
        filename, path = (upload.filename or b"").decode("utf-8", "replace") or None, upload.text(b"path")
    except BaseException:
        part.unlink(missing_ok=True)
        raise

    def run() -> tuple[dict, bool]:
        try:
            with connection(request) as conn:
                return api.object_upload(conn, request.app.state.store, docs, part, filename=filename, path=path,
                                         agent=request.state.agent)
        finally:
            part.unlink(missing_ok=True)          # база недоступна — object_upload не звался, part не убран

    view, created = await run_in_threadpool(run)
    return JSONResponse(view, status_code=201 if created else 200)


def list_objects(request: Request) -> JSONResponse:
    with connection(request) as conn:
        return JSONResponse(api.object_search(conn, q=_q(request, "q"), limit=_q(request, "limit"),
                                              cursor=_q(request, "cursor"), file_type=_q(request, "type")))


async def import_bundle(request: Request) -> JSONResponse:
    body = await _body(request)
    state = request.app.state
    return JSONResponse(await _call(request, lambda conn: api.bundle_import(
        conn, state.store, state.settings.state, body.get("upload_id"), agent=request.state.agent,
        owner=session.owner(request), trust=body.get("trust"), dry_run=body.get("dry_run"),
        can_write=request.state.can_write, docs=state.settings.docs, crystal=body.get("crystal"))))


# --- перенос из других программ (amemo.migrate) ---

def _local_owner(request: Request) -> bool:
    """Папку на этой машине читает только владелец локальной службы: без файла токенов, без токена, человек службы
    (как черновики на устройстве)."""
    settings = request.app.state.settings
    return settings.tokens is None and getattr(request.state, "token", None) is None \
        and request.state.agent == settings.agent


async def inspect_migration(request: Request) -> JSONResponse:
    body = await _body(request)
    state = request.app.state
    return JSONResponse(await _call(request, lambda conn: api.migration_inspect(
        conn, state.settings.state, agent=request.state.agent, owner=session.owner(request),
        local_owner=_local_owner(request), source=body.get("source"), path=body.get("path"),
        upload_id=body.get("upload_id"), crystal=body.get("crystal"))))


async def start_migration(request: Request) -> JSONResponse:
    body = await _body(request)
    state = request.app.state
    started = await _call(request, lambda conn: api.migration_start(
        conn, state.migrations, state.settings.state, agent=request.state.agent, owner=session.owner(request),
        local_owner=_local_owner(request), can_write=request.state.can_write, source=body.get("source"),
        path=body.get("path"), upload_id=body.get("upload_id"), name=body.get("name"), crystal=body.get("crystal"),
        overwrite=body.get("overwrite"), again_of=body.get("again_of"), replace_other=body.get("replace_other")))
    return JSONResponse(started, status_code=202)


def get_migration(request: Request) -> JSONResponse:
    return JSONResponse(api.migration_get(request.app.state.migrations, request.path_params["id"],
                                          owner=session.owner(request)))


def stop_migration(request: Request) -> JSONResponse:
    return JSONResponse(api.migration_stop(request.app.state.migrations, request.path_params["id"],
                                           owner=session.owner(request)))


# --- обновления (amemo/updates.py) ---

def _person_writer(request: Request, what: str) -> None:
    """Обновлением управляет только человек с правом записи: модель — 403 forbidden (токен только для чтения
    session.Guard отвергает раньше — 403 read_only)."""
    if not request.state.agent.startswith("person:"):
        raise api.Forbidden(f"only a person (person:) {what}, not {request.state.agent}")
    if not request.state.can_write:
        raise api.ReadOnly(f"the login {request.state.agent} is read-only")


def get_updates(request: Request) -> JSONResponse:
    return JSONResponse(request.app.state.updates.status())


async def put_updates(request: Request) -> JSONResponse:
    _person_writer(request, "switches automatic updates on and off")
    body = await _body(request)
    if not isinstance(body.get("auto"), bool) or set(body) != {"auto"}:
        raise problems.Problem(400, "bad_request", "body: only the field auto is required — true or false")
    return JSONResponse(await run_in_threadpool(request.app.state.updates.set_auto, body["auto"]))


def check_updates(request: Request) -> JSONResponse:
    return JSONResponse(request.app.state.updates.check(manual=True))


def install_update(request: Request) -> JSONResponse:
    _person_writer(request, "installs an update")
    return JSONResponse(request.app.state.updates.start_install(), status_code=202)


def restart_update(request: Request) -> JSONResponse:
    _person_writer(request, "restarts after an update")
    return JSONResponse(request.app.state.updates.request_restart())


async def retry_update(request: Request) -> JSONResponse:
    _person_writer(request, "tries a rolled back update again")
    return JSONResponse(await run_in_threadpool(request.app.state.updates.retry))


@functools.cache
def contract() -> dict:
    """Контракт из пакета как JSON-объект (YAML читается один раз)."""
    return yaml.safe_load(importlib.resources.files(__package__).joinpath(CONTRACT).read_text(encoding="utf-8"))


def get_openapi(request: Request) -> JSONResponse:
    return JSONResponse(contract())


ROUTES = [
    Route(f"{API}/session", get_session, methods=["GET"]),
    Route(f"{API}/identity", get_identity, methods=["GET"]),
    Route(f"{API}/identity", rename_identity, methods=["PATCH"]),
    Route(f"{API}/identity/adopt", adopt_identity, methods=["POST"]),
    Route(f"{API}/search", search, methods=["GET"]),
    Route(f"{API}/thought-suggestions", thought_suggestions, methods=["POST"]),
    Route(f"{API}/similar", similar, methods=["GET"]),
    Route(f"{API}/crystals", get_crystals, methods=["GET"]),
    Route(f"{API}/crystals", create_crystal, methods=["POST"]),
    Route(f"{API}/crystals/defaults", crystal_defaults, methods=["POST"]),
    Route(f"{API}/crystals/{{id}}", rename_crystal, methods=["PATCH"]),
    Route(f"{API}/crystals/{{id}}/atoms", move_to_crystal, methods=["POST"]),
    Route(f"{API}/crystals/{{id}}/merge", merge_crystal, methods=["POST"]),
    Route(f"{API}/crystals/{{id}}/kinds", get_crystal_kinds, methods=["GET"]),
    Route(f"{API}/crystals/{{id}}/kinds", put_crystal_kinds, methods=["PUT"]),
    Route(f"{API}/crystals/{{id}}/news", get_crystal_news, methods=["GET"]),
    Route(f"{API}/crystals/{{id}}/read", post_crystal_read, methods=["POST"]),
    Route(f"{API}/projects", get_projects, methods=["GET"]),
    Route(f"{API}/projects/decide", decide_project, methods=["POST"]),
    Route(f"{API}/projects/bind", bind_project, methods=["POST"]),
    Route(f"{API}/projects/unbind", unbind_project, methods=["POST"]),
    Route(f"{API}/folders", get_folders, methods=["GET"]),
    Route(f"{API}/folders", create_folder, methods=["POST"]),
    Route(f"{API}/folders/{{path:path}}", delete_folder, methods=["DELETE"]),
    Route(f"{API}/folders/{{path:path}}", rename_folder, methods=["PATCH"]),
    Route(f"{API}/records", list_records, methods=["GET"]),
    Route(f"{API}/records/counts", record_counts, methods=["GET"]),
    Route(f"{API}/records/move", move_records, methods=["POST"]),
    Route(f"{API}/records/away", put_records_away, methods=["POST"]),
    Route(f"{API}/records/back", bring_records_back, methods=["POST"]),
    Route(f"{API}/records/{{ref}}", get_record, methods=["GET"]),
    Route(f"{API}/records/{{ref}}/history", get_history, methods=["GET"]),
    Route(f"{API}/records/{{ref}}/links", get_links, methods=["GET"]),
    Route(f"{API}/records/{{ref}}/replacements", get_replacements, methods=["GET"]),
    Route(f"{API}/link-proposals", list_link_proposals, methods=["GET"]),
    Route(f"{API}/link-proposals", propose_link, methods=["POST"]),
    Route(f"{API}/link-proposals/{{id}}", get_link_proposal, methods=["GET"]),
    Route(f"{API}/link-proposals/{{id}}/resolve", resolve_link_proposal, methods=["POST"]),
    Route(f"{API}/link-proposals/{{id}}/release", release_link_proposal, methods=["POST"]),
    Route(f"{API}/link-reviews/claim", claim_link_reviews, methods=["POST"]),
    Route(f"{API}/link-changes", get_link_changes, methods=["GET"]),
    Route(f"{API}/links/{{id}}/withdraw", withdraw_link, methods=["POST"]),
    Route(f"{API}/link-vetoes", list_link_vetoes, methods=["GET"]),
    Route(f"{API}/link-vetoes/{{id}}/restore", restore_link_veto, methods=["POST"]),
    Route(f"{API}/records/{{ref}}/folder", move_record, methods=["PATCH"]),
    Route(f"{API}/records/{{ref}}/properties", get_properties, methods=["GET"]),
    Route(f"{API}/entities/{{ref}}/card", get_card, methods=["GET"]),
    Route(f"{API}/graph", get_graph, methods=["GET"]),
    Route(f"{API}/graph/roles", get_graph_roles, methods=["GET"]),
    Route(f"{API}/graph/roles/bridge", get_graph_bridge, methods=["GET"]),
    Route(f"{API}/changes", get_changes, methods=["GET"]),
    Route(f"{API}/objects", list_objects, methods=["GET"]),
    Route(f"{API}/objects", upload_object, methods=["POST"]),
    Route(f"{API}/objects/{{id}}", get_object, methods=["GET"]),
    Route(f"{API}/objects/{{id}}/versions/{{n}}/content", get_object_content, methods=["GET"]),
    Route(f"{API}/objects/{{id}}/versions/{{n}}/text", get_object_text, methods=["GET"]),
    Route(f"{API}/objects/{{id}}/versions/{{n}}/sheet", get_object_sheet, methods=["GET"]),
    Route(f"{API}/review/queue", list_review_queue, methods=["GET"]),
    Route(f"{API}/review/items", list_review_items, methods=["GET"]),
    Route(f"{API}/review/items/{{id}}", get_review_item, methods=["GET"]),
    Route(f"{API}/review/items/{{id}}/resolve", resolve_review_item, methods=["POST"]),
    Route(f"{API}/review/items/{{id}}/withdraw", withdraw_review_item, methods=["POST"]),
    Route(f"{API}/review/batch", preview_review_batch, methods=["GET"]),
    Route(f"{API}/review/batch", apply_review_batch, methods=["POST"]),
    Route(f"{API}/review/batch/{{id}}/undo", undo_review_batch, methods=["POST"]),
    Route(f"{API}/review/enqueue", enqueue_review, methods=["POST"]),
    Route(f"{API}/changesets/{{id}}/revert", revert_changeset, methods=["POST"]),
    Route(f"{API}/duplicates/candidates", duplicate_candidates, methods=["GET"]),
    Route(f"{API}/duplicates/distinct", mark_distinct, methods=["POST"]),
    Route(f"{API}/duplicates/distinct/{{id}}/withdraw", withdraw_distinct, methods=["POST"]),
    Route(f"{API}/duplicates/clear", clear_duplicates, methods=["GET"]),
    Route(f"{API}/duplicates/clear/merge", merge_clear_duplicates, methods=["POST"]),
    Route(f"{API}/duplicates/scan", scan_duplicates, methods=["POST"]),
    Route(f"{API}/settings/documents", document_settings, methods=["GET", "PUT"]),
    Route(f"{API}/settings/documents/model", download_search_model, methods=["POST"]),
    Route(f"{API}/merges/preview", merge_preview, methods=["GET"]),
    Route(f"{API}/merges", merge_records, methods=["POST"]),
    Route(f"{API}/merges/{{id}}/undo", undo_merge, methods=["POST"]),
    Route(f"{API}/records/{{ref}}/merge/undo", undo_merge_of_record, methods=["POST"]),
    Route(f"{API}/records/{{ref}}/tidy", tidy_record, methods=["POST"]),
    Route(f"{API}/review/stats", get_review_stats, methods=["GET"]),
    Route(f"{API}/tasks", list_tasks, methods=["GET"]),
    Route(f"{API}/tasks", create_task, methods=["POST"]),
    Route(f"{API}/submit", submit, methods=["POST"]),
    Route(f"{API}/drafts", list_drafts, methods=["GET"]),
    Route(f"{API}/drafts/deliver", deliver_drafts, methods=["POST"]),
    Route(f"{API}/drafts/{{id}}", save_draft, methods=["PUT"]),
    Route(f"{API}/drafts/{{id}}", delete_draft, methods=["DELETE"]),
    Route(f"{API}/vocab/{{scheme}}", get_vocab, methods=["GET"]),
    Route(f"{API}/tags", get_tags, methods=["GET"]),
    Route(f"{API}/tags/rename", rename_tag, methods=["POST"]),
    Route(f"{API}/suggest", get_suggest, methods=["GET"]),
    Route(f"{API}/templates", get_templates, methods=["GET"]),
    Route(f"{API}/templates/{{code}}/page", put_template_page, methods=["PUT"]),
    Route(f"{API}/packs/mine/templates/{{code}}", put_my_template, methods=["PUT"]),
    Route(f"{API}/packs/mine/templates/{{code}}", delete_my_template, methods=["DELETE"]),
    Route(f"{API}/base", get_base, methods=["GET"]),
    Route(f"{API}/backups", get_backups, methods=["GET"]),
    Route(f"{API}/updates", get_updates, methods=["GET"]),
    Route(f"{API}/updates", put_updates, methods=["PUT"]),
    Route(f"{API}/updates/check", check_updates, methods=["POST"]),
    Route(f"{API}/updates/install", install_update, methods=["POST"]),
    Route(f"{API}/updates/restart", restart_update, methods=["POST"]),
    Route(f"{API}/updates/retry", retry_update, methods=["POST"]),
    Route(f"{API}/bundles/export", export_bundle, methods=["POST"]),
    Route(f"{API}/bundles/count", count_bundle, methods=["POST"]),
    Route(f"{API}/bundles/inspect", inspect_bundle, methods=["POST"]),
    Route(f"{API}/bundles/import", import_bundle, methods=["POST"]),
    Route(f"{API}/bundles/{{id}}/download", download_bundle, methods=["GET"]),
    Route(f"{API}/bundles/{{id}}/report", bundle_report, methods=["GET"]),
    Route(f"{API}/migrations/inspect", inspect_migration, methods=["POST"]),
    Route(f"{API}/migrations", start_migration, methods=["POST"]),
    Route(f"{API}/migrations/{{id}}", get_migration, methods=["GET"]),
    Route(f"{API}/migrations/{{id}}/stop", stop_migration, methods=["POST"]),
    Route(f"{API}/openapi.json", get_openapi, methods=["GET"]),
]
