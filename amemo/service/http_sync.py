"""HTTP синхронизации командного кристалла (план 2026-12-14-amemo-crystal-sync, разделы (a) и (e)).

Сервер команды: GET /sync/state, GET /sync/changes (читатель), GET /sync/objects/{digest} (читатель — файл источника
или вложения ревизии командного кристалла), PUT /sync/objects/{digest} и POST /sync/push (участник). Кто вправе —
таблица access.HTTP (session.Guard, до обработчика); человек пакета push — владелец токена, модель — по
X-Amemo-Agent, как у POST /submit. Вне режима команды эти пути отвечают 404 not_team.

Свой amemo: POST /crystals/{id}/sync и POST /crystals/{id}/publish (задачи 11–12) — на сервере команды выключены.
"""
from __future__ import annotations

import json
import logging
import re

from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse, Response
from starlette.routing import Route

from .. import api, sync_docs
from . import problems, session
from .app import API, connection
from .http_v1 import _call, _stream

log = logging.getLogger("amemo.service.sync")
PUSH_LIMIT = 16 << 20          # байт тела push
PUSH_TOTAL = 600.0             # с на всё тело push
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")


def _problem(e: sync_docs.SyncError) -> problems.Problem:
    return problems.Problem(e.status, e.code, str(e))


def _team(request: Request):
    if not request.app.state.team:
        raise problems.Problem(404, "not_team", "this service is not a team server: synchronisation is served only "
                                                "by a team server (amemo team init)")
    principal = getattr(request.state, "team", None)
    if principal is None:
        raise problems.Problem(401, "auth_required", "sign-in is required")
    return principal


async def _sync_call(request: Request, operation):
    try:
        return await _call(request, operation)
    except sync_docs.SyncError as e:
        raise _problem(e) from None


def _int(request: Request, name: str, default: int) -> int:
    raw = request.query_params.get(name)
    if raw is None:
        return default
    if not raw.isascii() or not raw.isdigit() or len(raw) > 18:
        raise problems.Problem(400, "bad_request", f"{name}: a whole number from 0 is required")
    return int(raw)


async def sync_state(request: Request) -> JSONResponse:
    principal = _team(request)
    # name рядом с role: второй компьютер того же человека узнаёт новое имя («Доступ», «Имя»); keys_mark — расклад
    # ключей этого человека (net-6); features — умения клиента (литература 10.5): клиент без нужного кристаллу
    # умения получает знак «стоп»
    features = request.query_params.get("features")
    return JSONResponse(await _sync_call(request, lambda conn: sync_docs.state(conn, principal.role,
                                                                                principal.name, features,
                                                                                person=principal.person)))


async def sync_keys(request: Request) -> JSONResponse:
    """GET /api/v1/sync/keys: свои id, компьютеры, утверждения и открытые ключи (net-6)."""
    principal = _team(request)
    from .. import person_keys
    return JSONResponse(await _sync_call(request, lambda conn: person_keys.mine(
        conn, principal.person, sync_docs.team_crystal(conn), principal.token_id)),
        headers={"Cache-Control": "no-store"})


async def sync_keys_put(request: Request) -> JSONResponse:
    """PUT /api/v1/sync/keys {statements, public, stolen?}: предъявить id, компьютеры, отзывы и замены (net-6)."""
    principal = _team(request)
    from .. import person_keys
    from .http_v1 import _body
    body = await _body(request)

    def run(conn):
        try:
            return person_keys.put(conn, principal, body, crystal=sync_docs.team_crystal(conn))
        except person_keys.KeysRefused as e:
            raise problems.Problem(e.status, e.code, str(e)) from None
    return JSONResponse(await _sync_call(request, run), headers={"Cache-Control": "no-store"})


async def sync_changes(request: Request) -> JSONResponse:
    _team(request)
    after = _int(request, "after", 0)
    limit = _int(request, "limit", sync_docs.LIMIT_DEFAULT)
    mark = request.query_params.get("mark")
    features = request.query_params.get("features")
    return JSONResponse(await _sync_call(request, lambda conn: sync_docs.changes(conn, after=after, mark=mark,
                                                                                  limit=limit, features=features)))


def _file_of(conn, store, digest: str):
    """Версия файла с этим содержимым, которую ревизия командного кристалла называет источником или вложением:
    картинка заметки источника не имеет."""
    team = sync_docs.team_crystal(conn)
    row = conn.execute(
        "SELECT v.object_id, v.n FROM object_version v JOIN source s ON s.object_id = v.object_id "
        "AND s.object_version = v.n JOIN atom_revision r ON r.id = s.atom_revision_id JOIN atom a ON a.id = r.atom_id "
        "WHERE v.digest = %s AND a.crystal = %s ORDER BY v.object_id, v.n LIMIT 1", (digest, team)).fetchone()
    if row is None:
        row = conn.execute(
            "SELECT v.object_id, v.n FROM object_version v WHERE v.digest = %s AND EXISTS (SELECT 1 "
            "FROM atom_revision r JOIN atom a ON a.id = r.atom_id WHERE a.crystal = %s AND r.payload->'attachments' @> "
            "jsonb_build_array(jsonb_build_object('object', 'obj:' || v.object_id::text, 'object_version', v.n))) "
            "ORDER BY v.object_id, v.n LIMIT 1", (digest, team)).fetchone()
    if row is None:
        raise sync_docs.SyncError("no file of the cloud crystal has this content", code="not_found", status=404)
    # a version sent without its bytes, or whose bytes were taken back (lit-29, literature 10.7): no store error
    if not sync_docs.stored(conn, sync_docs.team_crystal(conn), digest):
        raise sync_docs.SyncError("the file of this record was not sent to the server", code="not_sent", status=404)
    from .. import objects
    try:
        return objects.locate(conn, store, row[0], row[1])  # на сервере команды — только копии
    except objects.NotHere:
        # a version found nowhere (not copied at team init): 404 as the other readers; a broken store stays 500
        raise sync_docs.SyncError("the server does not hold this file", code="not_found", status=404) from None


async def sync_object(request: Request) -> FileResponse:
    _team(request)
    digest = request.path_params["digest"]
    if not DIGEST.fullmatch(digest):
        raise problems.Problem(400, "bad_request", "digest: sha256:<64 hex> is required")
    store = request.app.state.store
    path = await _sync_call(request, lambda conn: _file_of(conn, store, digest))
    return FileResponse(path, media_type="application/octet-stream")


async def sync_upload(request: Request) -> JSONResponse:
    """Файл участника для push: потоком во временный файл (в памяти — только текущий кусок), с пределом размера;
    затем сверка sha256. Присланное и не взятое push удаляется через сутки (sync_docs.sweep_uploads)."""
    principal = _team(request)
    digest = request.path_params["digest"]
    if not DIGEST.fullmatch(digest):
        raise problems.Problem(400, "bad_request", "digest: sha256:<64 hex> is required")
    state_dir = request.app.state.settings.state
    from starlette.concurrency import run_in_threadpool
    out, tmp = await run_in_threadpool(sync_docs.stage_open, state_dir, digest, principal.person)
    size = 0
    try:
        with out:
            async for chunk in _stream(request, total=PUSH_TOTAL):
                size += len(chunk)
                if size > sync_docs.UPLOAD_MAX:
                    raise problems.Problem(413, "too_large", f"the file is larger than {sync_docs.UPLOAD_MAX} bytes")
                out.write(chunk)
    except BaseException:
        import os
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise
    try:
        await run_in_threadpool(sync_docs.stage_finish, state_dir, digest, tmp, principal.person)
    except sync_docs.SyncError as e:
        raise _problem(e) from None
    return JSONResponse({"digest": digest, "stored": True})


async def sync_take_back(request: Request) -> JSONResponse:
    """«Забрать файл» (lit-31): отправитель или администратор; только человек (access.HTTP: Rule.person)."""
    principal = _team(request)
    digest = request.path_params["digest"]
    if not DIGEST.fullmatch(digest):
        raise problems.Problem(400, "bad_request", "digest: sha256:<64 hex> is required")
    store = request.app.state.store
    return JSONResponse(await _sync_call(request, lambda conn: sync_docs.take_back(
        conn, store, digest, person=principal.person, role=principal.role)))


async def crystal_take_back(request: Request) -> JSONResponse:
    """«Забрать файл» из своего amemo (lit-31): запрос уходит серверу облачного кристалла от имени человека."""
    session.person_only(request, "taking a file back from a cloud crystal")
    digest = request.path_params["digest"]
    if not DIGEST.fullmatch(digest):
        raise problems.Problem(400, "bad_request", "digest: sha256:<64 hex> is required")
    store = request.app.state.store
    return JSONResponse(await _call(request, lambda conn: api.crystal_take_back(
        conn, request.path_params["id"], digest, store=store)))


async def sync_push(request: Request) -> JSONResponse:
    principal = _team(request)
    chunks, size = [], 0
    async for chunk in _stream(request, total=PUSH_TOTAL):
        size += len(chunk)
        if size > PUSH_LIMIT:
            raise problems.Problem(413, "too_large", f"a push body is up to {PUSH_LIMIT} bytes: send fewer units")
        chunks.append(chunk)
    try:
        body = json.loads(b"".join(chunks) or b"null")
    except ValueError:
        raise problems.Problem(400, "bad_request", "the body is not JSON") from None
    state = request.app.state
    from .app import provider
    agent = request.state.agent
    result = await _sync_call(request, lambda conn: sync_docs.push(
        conn, state.store, state.settings.docs, state.settings.state, body, agent=agent, person=principal.person,
        provider=provider(request), token=principal.token_id))
    from .http_live import poke
    poke(request.app)                               # look goes out to the streams at once («Сейчас»)
    return JSONResponse(result)


async def crystal_sync(request: Request) -> JSONResponse:
    from .http_v1 import _body
    body = await _body(request)
    if body.get("action") != "now":                 # обменяться сейчас может и модель; остальное — только человек
        session.person_only(request, "turning synchronisation on or off and sending records again")
    store = request.app.state.store
    return JSONResponse(await _call(request, lambda conn: api.crystal_sync(
        conn, request.path_params["id"], agent=request.state.agent, action=body.get("action"),
        confirm=body.get("confirm", False), move_to=body.get("move_to"), store=store, refs=body.get("refs"),
        home=body.get("home", True))))


async def crystal_publish(request: Request) -> JSONResponse:
    session.person_only(request, "publishing records into a cloud crystal")
    from .http_v1 import _body
    body = await _body(request)
    store = request.app.state.store
    return JSONResponse(await _call(request, lambda conn: api.crystal_publish(
        conn, request.path_params["id"], agent=request.state.agent, refs=body.get("refs"),
        with_links=body.get("with_links", False), digest=body.get("digest"), store=store,
        mark=body.get("mark", True), files=body.get("files"))))


async def personal_copy(request: Request) -> JSONResponse:
    """Личная копия записи облачного кристалла (G16): только человек своего приложения; на сервере команды выключено."""
    session.person_only(request, "making a personal copy")
    from .http_v1 import _body
    body = await _body(request)
    state = request.app.state
    return JSONResponse(await _call(request, lambda conn: api.personal_copy(
        conn, state.store, state.settings.docs, request.path_params["ref"], agent=request.state.agent,
        crystal=body.get("crystal"))))


async def remote_preview(request: Request) -> JSONResponse:
    """Что даст приглашение сервера, не тратя код. Код — только в теле, в ответе его нет; в журнал он не пишется."""
    session.person_only(request, "connecting a cloud crystal")
    from .http_v1 import _body
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.remote_preview(
        conn, agent=request.state.agent, url=body.get("url"), code=body.get("code"), moved=body.get("moved", False))),
        headers={"Cache-Control": "no-store"})


def _first_exchange(app, name: str) -> None:
    """Первый обмен после подключения — в своём потоке: запрос «Подключить» не ждёт, пока придут все записи; ход
    обмена виден в GET /crystals (busy, число записей)."""
    from .. import sync
    try:
        with app.state.pool.connection() as conn:
            sync.exchange(conn, name, store=app.state.store)
    except Exception as e:                           # noqa: BLE001 — состояние связи уже записано обменом
        log.info("first exchange of %s: %s: %s", name, type(e).__name__, e)
    finally:
        sync.BUSY.discard(name)


async def remote_connect(request: Request) -> JSONResponse:
    """Подключить командный кристалл: принять приглашение, завести кристалл и начать первый обмен в фоне."""
    session.person_only(request, "connecting a cloud crystal")
    import threading

    from .. import sync
    from .http_v1 import _body
    body = await _body(request)
    made = await _call(request, lambda conn: api.remote_connect(
        conn, agent=request.state.agent, url=body.get("url"), code=body.get("code"), label=body.get("label"),
        moved=body.get("moved", False), rebuilt=body.get("rebuilt"), name=body.get("name"),
        everywhere=body.get("everywhere", False), member=body.get("member"), keep=body.get("keep", "full")))
    if made.get("keep") == "brief":                  # «кратко»: no copy, no first exchange (net-9)
        return JSONResponse(made, status_code=201)
    sync.BUSY.add(made["name"])
    threading.Thread(target=_first_exchange, args=(request.app, made["name"]), daemon=True,
                     name=f"amemo-first-exchange-{made['name']}").start()
    return JSONResponse(made, status_code=201)


def _start_first(app, name: str) -> None:
    import threading

    from .. import sync
    sync.BUSY.add(name)
    threading.Thread(target=_first_exchange, args=(app, name), daemon=True,
                     name=f"amemo-first-exchange-{name}").start()


async def remote_key(request: Request) -> JSONResponse:
    """«Подключить» у кристалла этой базы (net-10): вход по ключу по запомненному адресу или crystal.mirror. Адреса
    из тела здесь нет: {moved: true} — «Перейти», адрес берётся из проверенного утверждения переезда (about.moved)."""
    session.person_only(request, "connecting a cloud crystal")
    from .http_v1 import _body
    moved = False
    if request.headers.get("content-length", "").strip() not in ("", "0"):
        moved = (await _body(request)).get("moved", False)
    made = await _call(request, lambda conn: api.remote_key(conn, request.path_params["id"],
                                                            agent=request.state.agent, moved=moved))
    if made.get("keep") != "brief":                  # «кратко» stays without a copy at the new address too (net-9)
        _start_first(request.app, made["name"])
    return JSONResponse(made, status_code=201)


async def remotes_key(request: Request) -> JSONResponse:
    """«Подключить» у кристалла, которого здесь нет (net-10): адрес — только из файла ключа или ссылки, введённых
    сейчас, или из crystal.mirror; другой — 400 address_unknown, запроса наружу нет."""
    session.person_only(request, "connecting a cloud crystal")
    from .http_v1 import _body
    body = await _body(request)
    made = await _call(request, lambda conn: api.remotes_key(conn, body.get("url"), body.get("crystal"),
                                                             agent=request.state.agent))
    if made.get("keep") != "brief":
        _start_first(request.app, made["name"])
    return JSONResponse(made, status_code=201)


async def pair_link(request: Request) -> JSONResponse:
    """«Добавить компьютер» (net-10): {window, opener?} → one link for every connected crystal; the answer is not kept
    (no-store). The link opens every cloud crystal of this person for a day, so a key that is saved (locked) or is on
    another computer (absent) has to be opened first. The secret itself is not used and not in the link."""
    from .. import identity, keyfile, pair
    from . import http_identity
    from .http_v1 import _body
    http_identity._person(request, "adding a computer")
    body = await _body(request)
    http_identity._window(request, body, "link")
    agent, state = request.state.agent, request.app.state.settings.state

    def run(conn):
        try:
            if keyfile.settle(conn, state, identity.ensure(conn, agent))["state"] in ("locked", "absent"):
                keyfile.opened(state, body.get("opener"))
        except keyfile.KeyfileError as e:
            raise http_identity._problem(e) from None
        return pair.make(conn, agent=agent)
    made = await _call(request, run)
    http_identity._windows(request).spend(body["window"])
    return JSONResponse(made, headers={"Cache-Control": "no-store"})


async def remote_pair(request: Request) -> JSONResponse:
    """The second computer: every crystal of the link in turn, a row for each; the first exchanges start in the
    background."""
    session.person_only(request, "connecting a cloud crystal")
    import threading

    from .. import pair, sync
    from .http_v1 import _body
    body = await _body(request)
    agent = request.state.agent

    def run(conn):
        return pair.connect(conn, body.get("link"), agent=agent)
    done = await _call(request, run)
    for name in done.pop("remotes", []):
        sync.BUSY.add(name)
        threading.Thread(target=_first_exchange, args=(request.app, name), daemon=True,
                         name=f"amemo-first-exchange-{name}").start()
    return JSONResponse(done, headers={"Cache-Control": "no-store"})


async def remote_finish(request: Request) -> JSONResponse:
    """Завершить незавершённое подключение и начать первый обмен в фоне."""
    session.person_only(request, "connecting a cloud crystal")
    import threading

    from .. import sync
    from .http_v1 import _body
    body = await _body(request)
    done = await _call(request, lambda conn: api.remote_finish(conn, body.get("name"), agent=request.state.agent))
    if done.get("keep") == "brief":                  # «кратко»: no copy, no first exchange (far-5)
        return JSONResponse(done)
    sync.BUSY.add(done["name"])
    threading.Thread(target=_first_exchange, args=(request.app, done["name"]), daemon=True,
                     name=f"amemo-first-exchange-{done['name']}").start()
    return JSONResponse(done)


async def remote_disconnect(request: Request) -> JSONResponse:
    session.person_only(request, "disconnecting a cloud crystal")
    return JSONResponse(await _call(request, lambda conn: api.remote_disconnect(
        conn, request.path_params["id"], agent=request.state.agent)))


async def crystal_sync_plan(request: Request) -> JSONResponse:
    return JSONResponse(await _call(request, lambda conn: api.crystal_sync_plan(
        conn, request.path_params["id"], action=request.query_params.get("action"))))


async def crystal_sync_records(request: Request) -> JSONResponse:
    return JSONResponse(await _call(request, lambda conn: api.crystal_sync_records(conn, request.path_params["id"])))


async def crystal_publish_preview(request: Request) -> JSONResponse:
    from .http_v1 import _body
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.crystal_publish_preview(
        conn, request.path_params["id"], refs=body.get("refs"), files=body.get("files"))))


def _team_proxy(path: str):
    """Обработчик раздела «Команда» подключённого кристалла: тот же путь сервера /api/v1/team/<path>."""
    async def handler(request: Request) -> Response:
        session.person_only(request, "managing a team")
        from .http_v1 import _body
        body = await _body(request) if request.method in ("POST", "PATCH", "PUT") else None
        tail = path.format(**request.path_params)
        out = await _call(request, lambda conn: api.remote_team(
            conn, request.path_params["id"], agent=request.state.agent, method=request.method, path=tail, body=body,
            query=dict(request.query_params)))
        if out is None:
            return Response(status_code=204)
        made = request.method == "POST" and tail in ("invitations", "tokens")
        return JSONResponse(out, status_code=201 if made else 200, headers={"Cache-Control": "no-store"})
    return handler


TEAM = f"{API}/crystals/{{id}}/team"

ROUTES = [
    Route(f"{API}/remotes/preview", remote_preview, methods=["POST"]),
    Route(f"{API}/remotes", remote_connect, methods=["POST"]),
    Route(f"{API}/remotes/finish", remote_finish, methods=["POST"]),
    Route(f"{API}/remotes/pair", remote_pair, methods=["POST"]),
    Route(f"{API}/remotes/key", remotes_key, methods=["POST"]),
    Route(f"{API}/crystals/{{id}}/remote/key", remote_key, methods=["POST"]),
    Route(f"{API}/identity/computers/link", pair_link, methods=["POST"]),
    Route(f"{API}/crystals/{{id}}/remote", remote_disconnect, methods=["DELETE"]),
    Route(f"{API}/crystals/{{id}}/sync/plan", crystal_sync_plan, methods=["GET"]),
    Route(f"{API}/crystals/{{id}}/sync/records", crystal_sync_records, methods=["GET"]),
    Route(f"{API}/crystals/{{id}}/publish/preview", crystal_publish_preview, methods=["POST"]),
    Route(f"{TEAM}/members", _team_proxy("members"), methods=["GET"]),
    Route(f"{TEAM}/members/{{uid}}", _team_proxy("members/{uid}"), methods=["PATCH", "DELETE"]),
    Route(f"{TEAM}/invitations", _team_proxy("invitations"), methods=["GET", "POST"]),
    Route(f"{TEAM}/invitations/{{iid}}", _team_proxy("invitations/{iid}"), methods=["DELETE"]),
    Route(f"{TEAM}/tokens", _team_proxy("tokens"), methods=["GET", "POST"]),
    Route(f"{TEAM}/tokens/revoke", _team_proxy("tokens/revoke"), methods=["POST"]),
    Route(f"{TEAM}/ids", _team_proxy("ids"), methods=["GET"]),
    Route(f"{TEAM}/ids/{{uid}}", _team_proxy("ids/{uid}"), methods=["POST"]),
    Route(f"{TEAM}/settings", _team_proxy("settings"), methods=["GET", "PUT"]),
    Route(f"{TEAM}/admit", _team_proxy("admit"), methods=["POST"]),
    Route(f"{TEAM}/tokens/{{tid}}", _team_proxy("tokens/{tid}"), methods=["DELETE"]),
    Route(f"{TEAM}/log", _team_proxy("log"), methods=["GET"]),
    Route(f"{TEAM}/authors", _team_proxy("authors"), methods=["GET"]),
    Route(f"{TEAM}/me", _team_proxy("me"), methods=["PUT"]),
    Route(f"{TEAM}/asks", _team_proxy("asks"), methods=["GET"]),
    Route(f"{TEAM}/asks/{{aid}}", _team_proxy("asks/{aid}"), methods=["POST"]),
    Route(f"{TEAM}/people", _team_proxy("people"), methods=["GET", "PUT"]),
    Route(f"{TEAM}/people/{{card}}", _team_proxy("people/{card}"), methods=["DELETE", "PUT"]),
    Route(f"{API}/sync/state", sync_state, methods=["GET"]),
    Route(f"{API}/sync/keys", sync_keys, methods=["GET"]),
    Route(f"{API}/sync/keys", sync_keys_put, methods=["PUT"]),
    Route(f"{API}/sync/changes", sync_changes, methods=["GET"]),
    Route(f"{API}/sync/objects/{{digest}}", sync_object, methods=["GET"]),
    Route(f"{API}/sync/objects/{{digest}}", sync_upload, methods=["PUT"]),
    Route(f"{API}/sync/objects/{{digest}}", sync_take_back, methods=["DELETE"]),
    Route(f"{API}/crystals/{{id}}/files/{{digest}}", crystal_take_back, methods=["DELETE"]),
    Route(f"{API}/sync/push", sync_push, methods=["POST"]),
    Route(f"{API}/crystals/{{id}}/sync", crystal_sync, methods=["POST"]),
    Route(f"{API}/crystals/{{id}}/publish", crystal_publish, methods=["POST"]),
    Route(f"{API}/records/{{ref}}/personal-copy", personal_copy, methods=["POST"]),
]

__all__ = ["ROUTES", "connection"]
