"""Личный ключ в своём amemo: сделать, сохранить файлом, 12 слов, ввести, новый (net-5; спецификация
2026-12-24-amemo-person-keys-design, «Адреса», «Своя служба»).

Все адреса — только человек в своём приложении (session.person_only); на сервере команды выключены (access.HTTP,
LOC). Адреса с секретом требуют `window` — одноразовое значение POST /identity/window (10 минут, одно действие) — и
отвечают `Cache-Control: no-store`. Агент, модель, токен и `amemo mcp` получают 403 на каждом из них.
"""
from __future__ import annotations

import hmac
import json

from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from .. import card_step, identity, keyfile
from . import problems, session
from .app import API, connection
from .http_v1 import _body
from .server import loopback

NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache"}
# moved — «Подписать» новый адрес (net-17); link — «Добавить компьютер» (net-10, http_sync.pair_link); card — «Готово»
# своей визитки (a20, http_people.sign); owner — подпись под сменой владельца (a20, http_about.crystal_owner_sign)
PURPOSES = ("save", "words", "enter", "new", "revoke", "mine", "moved", "link", "card", "owner")


def _windows(request: Request) -> keyfile.Windows:
    state = request.app.state
    if getattr(state, "key_windows", None) is None:
        state.key_windows = keyfile.Windows()
    return state.key_windows


def _person(request: Request, what: str, *, door: bool = True) -> None:
    """Человек своего приложения (session.person_only) — и служба, до которой не дотянуться из сети без входа. Служба
    без токенов на адресе не этой машины (--no-auth) отдаёт cookie любому, кто дошёл до порта: адреса с секретом там
    закрыты (403 local_only). Граница общего компьютера — значение двери из папки ключей (keyfile.door) в заголовке
    X-Amemo-Door: его читает приложение amemo того же пользователя системы; одна cookie — 403 door."""
    session.person_only(request, what)
    settings = request.app.state.settings
    if settings.tokens is None and not loopback(settings.host):
        raise problems.Problem(403, "local_only", f"{what} is done only in amemo that listens on this computer alone")
    if door and not _door_ok(request):
        raise problems.Problem(403, "door", f"{what} is done only in the amemo app of this computer's user")


def signs(request: Request, what: str) -> bool:
    """Подпишет ли служба ключом по просьбе этой страницы: условия _person ответом, а не отказом (a20)."""
    try:
        _person(request, what)
    except problems.Problem:
        return False
    return True


def _door_ok(request: Request) -> bool:
    """Заголовок X-Amemo-Door совпал со значением двери (keyfile.door)."""
    settings = request.app.state.settings
    given = request.headers.get("x-amemo-door") or ""
    try:
        expected = keyfile.door(settings.state)
    except keyfile.KeyfileError as e:
        raise _problem(e) from None
    return hmac.compare_digest(given.encode(), expected.encode())


def _problem(e: keyfile.KeyfileError) -> problems.Problem:
    return problems.Problem(e.status, e.code, str(e), **e.extra)


def _window(request: Request, body: dict, purpose: str) -> dict:
    """Данные открытого окна; нет, истекло или для другого действия — 403 window."""
    try:
        return _windows(request).get(body.get("window"), purpose)
    except keyfile.KeyfileError as e:
        raise _problem(e) from None


async def _run(request: Request, what: str, operation, *, door: bool = True):
    """operation(conn, state, agent, uid, name) в пуле потоков; отказ keyfile — problem+json с его кодом."""
    _person(request, what, door=door)
    agent = request.app.state.settings.agent
    state = request.app.state.settings.state

    def run():
        with connection(request) as conn:
            uid = identity.ensure(conn, agent)
            name = (identity.find(conn, agent) or {}).get("name")
            try:
                return operation(conn, state, agent, uid, name)
            except keyfile.KeyfileError as e:
                raise _problem(e) from None
            except OSError as e:                    # диск полон, папка только для чтения: «не работает», не 500
                raise _problem(keyfile._cannot("written", e)) from None
    return await run_in_threadpool(run)


def _whole(conn, agent: str, result: dict) -> dict:
    """Ответ по схеме Identity: uid, name и agent человека поверх полей ключа (и у `identity` ответа «Ввести»)."""
    if "case" in result:                       # ответ «Ввести»: name в нём — имя из файла, не трогаем
        if "identity" not in result:
            return result
        return {**result, "identity": {**identity.show(conn, agent), **result["identity"]}}
    return {**identity.show(conn, agent), **result}


def fields(conn, agent: str, state) -> dict:
    """Новые поля GET /identity (http_v1.get_identity): id, key, was, waiting, computers, asks."""
    uid = identity.ensure(conn, agent)
    try:
        return keyfile.view(conn, state, uid)
    except keyfile.KeyfileError:
        return {"id": None, "shown": None, "key": {"state": "no_work", "saved": None}, "was": [], "waiting": [],
                "computers": [], "asks": [], "personal": 0}


def step_key(request: Request, key: str) -> str:
    """Состояние ключа для первого шага (card_step): в службе, открытой в сеть без входа, ключ не сделать (_person)."""
    settings = request.app.state.settings
    return card_step.NO_KEY if key == "none" and settings.tokens is None and not loopback(settings.host) else key


async def open_window(request: Request) -> JSONResponse:
    # окно «Отозвать» открывается и без двери: закрыть доступ можно без секрета (keys-4, браузер)
    _person(request, "opening a key window", door=False)
    body = await _body(request)
    purpose = body.get("for")
    if purpose != "revoke":
        _person(request, "opening a key window")
    if purpose not in PURPOSES:
        raise problems.Problem(400, "bad_request", f"for: one of {', '.join(PURPOSES)}")
    return JSONResponse({"window": _windows(request).open(purpose)}, headers=NO_STORE)


async def make(request: Request) -> JSONResponse:
    """«Сделать»: ключ человека из `none`. A server already names an id of this person (the key is on another
    computer): 409 key_elsewhere, unless the body says {"anyway": true} («Сделать новый», everything is lost) —
    a second id would bar the real one at the server (repairs-net-1). The body is optional."""
    from .. import people

    empty = request.headers.get("content-length", "0").strip() == "0" and "transfer-encoding" not in request.headers
    body = {} if empty else await _body(request)
    anyway = body.get("anyway") is True

    def run(c, s, a, u, n):
        elsewhere = people.key_elsewhere(c, str(u))
        if not anyway and elsewhere:
            raise problems.Problem(409, "key_elsewhere", "the key of this person is on another computer: enter it")
        return _whole(c, a, keyfile.make(c, s, u, by="replace" if elsewhere else "here"))
    result = await _run(request, "making a private key", run)
    return JSONResponse(result, headers=NO_STORE)


async def take(request: Request) -> JSONResponse:
    """«Ваш id сделан на «Ноутбуке». Это вы?» — «Да» (person_keys.answer): {crystal, id, yes: true}. id — тот, что
    стоял в вопросе: если сервер назвал уже другой, ответ 409 changed и ничего не записано."""
    _person(request, "answering about your id")
    body = await _body(request)
    if body.get("yes") is not True:
        raise problems.Problem(400, "bad_request", "yes: true is required")

    def operation(conn, state, agent, uid, name):
        from .. import person_keys
        try:
            person_keys.answer(conn, state, uid, body.get("crystal"), body.get("id"))
        except person_keys.KeysRefused as e:
            raise problems.Problem(e.status, e.code, str(e)) from None
        return _whole(conn, agent, keyfile.view(conn, state, uid))
    return JSONResponse(await _run(request, "answering about your id", operation), headers=NO_STORE)


async def save(request: Request) -> Response:
    """Документ файла ключа; ничего не меняет. Документ остаётся в окне до /identity/saved."""
    _person(request, "saving the private key")
    body = await _body(request)
    data = _window(request, body, "save")
    document = await _run(request, "saving the private key",
                          lambda c, s, a, u, n: keyfile.save_document(c, s, u, n, body.get("password")))
    data["document"] = document
    name = keyfile.file_name(document["id"])
    return Response(json.dumps(document, ensure_ascii=False, indent=1).encode("utf-8") + b"\n",
                    media_type="application/json",
                    headers={**NO_STORE, "Content-Disposition": f'attachment; filename="{name}"'})


async def saved(request: Request) -> JSONResponse:
    """Пароль из «Ещё раз» открывает документ окна; id сверен — person.json `locked`. Тратит окно."""
    _person(request, "saving the private key")
    body = await _body(request)
    windows = _windows(request)
    data = _window(request, body, "save")
    document = data.get("document")
    if document is None:
        raise problems.Problem(409, "not_saved", "save the file first")
    result = await _run(request, "saving the private key",
                        lambda c, s, a, u, n: _whole(c, a, keyfile.saved(c, s, u, document, body.get("password"))))
    windows.spend(body["window"])
    return JSONResponse(result, headers=NO_STORE)


async def words(request: Request) -> JSONResponse:
    """12 слов у `locked` по паролю; номера трёх для проверки остаются в окне."""
    _person(request, "showing the 12 words")
    body = await _body(request)
    data = _window(request, body, "words")
    opener = body.get("opener") if isinstance(body.get("opener"), dict) else {}
    result = await _run(request, "showing the 12 words", lambda c, s, a, u, n: keyfile.words(s, opener.get("password")))
    data["expected"] = keyfile.asked_words(result)     # только три спрошенных слова, не все 12
    return JSONResponse(result, headers=NO_STORE)


async def words_check(request: Request) -> JSONResponse:
    _person(request, "checking the 12 words")
    body = await _body(request)
    data = _window(request, body, "words")
    if "expected" not in data:
        raise problems.Problem(409, "not_saved", "show the words first")
    try:
        result = keyfile.check_words(data["expected"], body.get("words"))
    except keyfile.KeyfileError as e:
        raise _problem(e) from None
    if result["ok"]:
        _windows(request).spend(body["window"])         # слова проверены: и три слова уходят из памяти
    return JSONResponse(result, headers=NO_STORE)


async def enter(request: Request) -> JSONResponse:
    """Что найдено (ничего не пишет) или, с yes, записать. Запись тратит окно. «Нашёлся прежний ключ» подписывает
    визитки: в кристалл «кратко» они уходят этим же нажатием, как у «Показать» (http_people._sent)."""
    from .. import people_net

    _person(request, "entering a private key")
    body = await _body(request)
    windows = _windows(request)
    _window(request, body, "enter")
    yes = body.get("yes") is True

    def run(c, s, a, u, n):
        out = _whole(c, a, keyfile.enter(c, s, a, u, body.get("opener"), own=body.get("own"), yes=yes,
                                         without=body.get("without") is True, quiet=body.get("quiet") is True))
        if out.get("done") and out.get("case") == "before":
            people_net.send_in_brief(c)
        return out
    result = await _run(request, "entering a private key", run)
    if yes:
        windows.spend(body["window"])
    return JSONResponse(result, headers=NO_STORE)


async def new(request: Request) -> JSONResponse:
    """«Новый ключ»: keyfile.renew. Тратит окно."""
    _person(request, "making a new private key")
    body = await _body(request)
    windows = _windows(request)
    _window(request, body, "new")
    stolen = body.get("stolen") is True
    result = await _run(request, "making a new private key",
                        lambda c, s, a, u, n: _whole(c, a, keyfile.renew(c, s, u, stolen)))
    windows.spend(body["window"])
    return JSONResponse(result, headers=NO_STORE)


def _secret(state, opener, *, required: bool):
    """Секрет своего ключа на одно действие (keyfile.opened): у `open` opener не нужен; нет opener у `locked` —
    None, если required ложно («Без пароля закроется только доступ.»)."""
    from .. import keyfile as kf
    doc = kf.read(state)
    person = (doc or {}).get("person")
    if person is None:
        if required:
            raise kf.KeyfileError("no_key", "there is no key here")
        return None
    if person["state"] != "open" and not isinstance(opener, dict) and not required:
        return None
    return kf.opened(state, opener)


async def revoke_computer(request: Request) -> JSONResponse:
    """«Отозвать»: {window, opener?} — доступ закрывается сразу на всех подключённых серверах; с секретом ещё и
    cancel. Тратит окно. Без двери (браузер без кода) — только доступ: секрет не открывается, opener требует двери."""
    _person(request, "revoking a computer", door=False)
    body = await _body(request)
    if "crystals" in body:                     # выбор части был в 0.1.0a19: не закрывать молча больше, чем просили
        raise problems.Problem(400, "bad_request", "crystals: access is closed on every connected server")
    door = _door_ok(request)
    if not door and isinstance(body.get("opener"), dict):
        _person(request, "revoking a computer")
    windows = _windows(request)
    _window(request, body, "revoke")
    key = request.path_params["key"]

    def operation(conn, state, agent, uid, name):
        from .. import person_keys
        secret = _secret(state, body.get("opener"), required=False) if door else None
        try:
            return person_keys.revoke(conn, state, uid, key, secret=secret)
        except person_keys.KeysRefused as e:
            raise problems.Problem(e.status, e.code, str(e)) from None
    result = await _run(request, "revoking a computer", operation, door=False)
    windows.spend(body["window"])
    return JSONResponse(result, headers=NO_STORE)


async def mine_computer(request: Request) -> JSONResponse:
    """«Ноутбук ваш?»: {window, yes, opener?} — «Да» подписывает computer; «Нет» ничего не пишет (окно открывает
    «Отозвать»). Тратит окно."""
    _person(request, "confirming a computer")
    body = await _body(request)
    windows = _windows(request)
    _window(request, body, "mine")
    if body.get("yes") is not True:
        windows.spend(body["window"])
        return JSONResponse({"vouched": False}, headers=NO_STORE)
    key = request.path_params["key"]

    def operation(conn, state, agent, uid, name):
        from .. import person_keys
        secret = _secret(state, body.get("opener"), required=True)
        try:
            return person_keys.vouch(conn, state, uid, key, secret)
        except person_keys.KeysRefused as e:
            raise problems.Problem(e.status, e.code, str(e)) from None
    result = await _run(request, "confirming a computer", operation)
    windows.spend(body["window"])
    return JSONResponse(result, headers=NO_STORE)


ROUTES = [
    Route(f"{API}/identity/window", open_window, methods=["POST"]),
    Route(f"{API}/identity/make", make, methods=["POST"]),
    Route(f"{API}/identity/id", take, methods=["POST"]),
    Route(f"{API}/identity/save", save, methods=["POST"]),
    Route(f"{API}/identity/saved", saved, methods=["POST"]),
    Route(f"{API}/identity/words", words, methods=["POST"]),
    Route(f"{API}/identity/words/check", words_check, methods=["POST"]),
    Route(f"{API}/identity/enter", enter, methods=["POST"]),
    Route(f"{API}/identity/new", new, methods=["POST"]),
    Route(f"{API}/identity/computers/{{key}}/revoke", revoke_computer, methods=["POST"]),
    Route(f"{API}/identity/computers/{{key}}/mine", mine_computer, methods=["POST"]),
]
