"""Вход по ключу (net-10; «Доступ», «Вход по ключу», «Доказательство», «Копии»; «Личность» 5).

Сервер. `POST /api/v1/join {proof, device}` без кода: участник, чей id здесь `bound`, входит с компьютера, который
этот id заверил, и получает новый токен устройства. Доказательство подписано ключом компьютера для этого сервера
(`public_url`), этого кристалла и этой минуты (`nonce` один раз, часы в пределах 5 минут). Вход по ключу никого не
делает участником, исключённого не возвращает, компьютер, закрытый с другого (`closed`), не пускает. Сервер,
восстановленный из копии, держит вход (`meta.team.held`), пока администратор не нажал «Впустить» (`amemo team admit`,
`POST /api/v1/team/admit`).

Доказательство рядом с кодом (`by_code`): `POST /join {code, proof}` и `POST /asks {proof}`. Вызов — сам код, в
заявке ещё секрет ссылки и минута. Доказательство само никого не впускает: оно говорит, что uid назвал тот, чей id
здесь принят (`accepted`); решают приглашение (team._admits) и администратор («Заявки»).

Своя служба. Доказательство собирается здесь из своих утверждений (`person_keys.own_statements`) и подписи ключа
компьютера; секрета в нём нет. Адрес берётся только из запомненного подключения, `crystal.mirror` или ссылки
`amemo-add:` и файла ключа, введённых в последние 10 минут (`offer`, только в памяти); адрес из запроса страницы —
400 `address_unknown`, запроса наружу нет. Сервер без отметки `join_key` доказательства не получает.
"""
from __future__ import annotations

import json
import logging
import secrets
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone

import psycopg
from psycopg.types.json import Jsonb

from . import db, keys, team

log = logging.getLogger("amemo.key_join")

FEATURE = "join_key"
MAX_PROOF = 32 * 1024            # байт JSON доказательства
NONCE_WINDOW = timedelta(minutes=10)
CLOCK = timedelta(minutes=5)
OFFER_SECONDS = 600              # «введённых сейчас»: файл ключа или ссылка помнятся 10 минут
REFUSED = "the key does not let this computer in here: a link from the administrator is needed"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(at: datetime) -> str:
    return at.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def _at(text) -> datetime | None:
    if not isinstance(text, str):
        return None
    try:
        at = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    return at if at.tzinfo is not None else None


def same_server(a, b) -> bool:
    """Адрес из доказательства — адрес этого сервера: схема и хост без регистра, без косой черты в конце."""
    if not isinstance(a, str) or not isinstance(b, str):
        return False
    return a.strip().rstrip("/").lower() == b.strip().rstrip("/").lower()


# --- сервер: держать вход после восстановления ---

def held(conn: psycopg.Connection) -> dict | None:
    """{at, copied_at}, пока сервер, восстановленный из копии, ждёт «Впустить»; иначе None."""
    if conn.execute("SELECT to_regclass('meta')").fetchone()[0] is None:
        return None
    row = conn.execute("SELECT value->'held' FROM meta WHERE key = 'team'").fetchone()
    value = row[0] if row else None
    return value if isinstance(value, dict) else None


def hold(conn: psycopg.Connection, copied_at=None) -> bool:
    """Восстановление сервера команды (backup._quiesce): вход по ключу закрыт до «Впустить». True — сервер команды."""
    if conn.execute("SELECT to_regclass('meta')").fetchone()[0] is None:
        return False
    value = {"at": _iso(_now()), "copied_at": copied_at if isinstance(copied_at, str) else None}
    return conn.execute("UPDATE meta SET value = value || %s WHERE key = 'team'",
                        (Jsonb({"held": value}),)).rowcount > 0


def admit(conn: psycopg.Connection, *, actor: uuid.UUID | None, address: str | None = None,
          token: uuid.UUID | None = None) -> dict:
    """«Впустить» (amemo team admit, POST /api/v1/team/admit): участники снова входят по ключу. Повтор — как есть."""
    db.require_autocommit(conn)
    with conn.transaction():
        team._require(conn)
        team._lock(conn)
        if actor is not None:
            team._still(conn, actor, token, admin=True)
        was = held(conn)
        if was is None:
            return {"held": None}
        conn.execute("UPDATE meta SET value = value - 'held' WHERE key = 'team'")
        team._log(conn, "admit", actor=actor, address=address, detail={"copied_at": was.get("copied_at")})
    return {"held": None}


# --- сервер: вход по ключу ---

def _invalid(message: str, **extra) -> team.TeamError:
    return team.TeamError(f"the proof is not accepted: {message}", code="proof_invalid", extra=extra)


def _refused() -> team.TeamError:
    return team.TeamError(REFUSED, code="key_refused")


def _size(proof) -> int:
    try:
        return len(json.dumps(proof, ensure_ascii=False, separators=(",", ":")).encode())
    except (TypeError, ValueError):
        return MAX_PROOF + 1


def _statement(conn, statements, what: str, id_: str, key: str) -> dict | None:
    """Присланная оболочка what (computer, cancel) этого id об этом ключе, подпись которой сошлась; иначе None."""
    from . import person_keys

    for env in statements:
        said = keys.parse_signed(env.get("signed")) if isinstance(env, dict) else None
        if said is not None and (said.get("what"), said.get("id"), said.get("key")) == (what, id_, key) \
                and person_keys.checked(conn, env, what) is not None:
            return env
    return None


def join(conn: psycopg.Connection, proof, *, device=None, server: str | None, address: str | None = None) -> dict:
    """Вход по ключу: новый токен устройства участника. server — public_url этого сервера (без него доказательство
    не сходится ни с чем). Отказы: 413 too_large; 400 proof_invalid (подпись, адрес, кристалл, nonce, часы —
    `reason: clock` и `server_time`); 403 key_refused — одинаковый на любое условие о человеке; 409 restored — только
    когда всё прочее сошлось."""
    from . import person_keys, sync_docs

    db.require_autocommit(conn)
    if _size(proof) > MAX_PROOF:
        raise team.TeamError("the proof is larger than 32 KB", code="too_large")
    if not isinstance(proof, dict) or not isinstance(proof.get("join"), dict):
        raise _invalid("proof.join is required")
    device = team._device(device)
    statements = proof.get("keys") if isinstance(proof.get("keys"), list) else []
    with conn.transaction():
        team._require(conn)
        team._lock(conn)
        try:
            person_keys.keep_public(conn, proof.get("public"))
        except person_keys.KeysRefused as e:
            raise _invalid(str(e)) from None
        envelope = proof["join"]
        claim = keys.parse_signed(envelope.get("signed"))
        if claim is None or claim.get("what") != "join" or not keys.valid_id(claim.get("key")):
            raise _invalid("not a join claim")
        public = person_keys.public(conn, claim["key"])
        if public is None or keys.check(envelope, "join", public) != keys.FITS or "nonce" not in claim:
            raise _invalid("the signature or the fields do not fit")
        crystal = sync_docs.team_crystal(conn)
        if not server or not same_server(claim.get("server"), server):
            raise _invalid("signed for another server")
        if claim.get("crystal") != str(crystal):
            raise _invalid("signed for another crystal")
        at = _at(claim.get("at"))
        now = _now()
        if at is None or abs(now - at) > CLOCK:
            raise _invalid("the clock of the computer is off", reason="clock", server_time=_iso(now))
        nonce = claim["nonce"]
        if not 8 <= len(nonce) <= 200 or conn.execute(
                "SELECT 1 FROM access_log WHERE action = 'join_key' AND detail->>'nonce' = %s AND at > now() - %s",
                (nonce, NONCE_WINDOW)).fetchone():
            raise _invalid("this proof was used already")
        try:
            uid = uuid.UUID(claim.get("uid"))
        except (TypeError, ValueError):
            raise _invalid("uid") from None
        id_, key = claim.get("id"), claim["key"]
        # присланные отзывы — до решения: отозванный ключ не входит даже своим последним доказательством. Отзыв id
        # или ключа, которых этот сервер у этого uid не знает (прежний id до «Новый ключ»), решения не меняет и
        # пропускается (read-7 keys-people-2)
        for env in statements:
            if isinstance(env, dict) and (keys.parse_signed(env.get("signed")) or {}).get("what") == "cancel":
                try:
                    person_keys.apply_cancel(conn, uid, env)
                except person_keys.KeysRefused:
                    continue
        member = conn.execute("SELECT m.role, p.name, p.agent FROM member m JOIN person p ON p.uid = m.person "
                              "WHERE m.person = %s AND m.removed_at IS NULL", (uid,)).fetchone()
        if member is None or not keys.valid_id(id_):
            raise _refused()
        if conn.execute("SELECT 1 FROM person_key WHERE person = %s AND crystal = %s AND id = %s AND state = 'bound'",
                        (uid, crystal, id_)).fetchone() is None:
            raise _refused()
        if conn.execute("SELECT 1 FROM computer_key WHERE id = %s AND key = %s AND cancelled IS NOT NULL",
                        (id_, key)).fetchone():
            raise _refused()
        if not person_keys.vouched(conn, id_, key):
            # утверждение computer этого id может прийти в самом доказательстве (второй компьютер ещё не был здесь)
            vouch = _statement(conn, statements, "computer", id_, key)
            if vouch is None:
                raise _refused()
            try:
                person_keys._computer(conn, uid, id_, key, label=device, computer_env=vouch)
            except person_keys.KeysRefused:
                raise _refused() from None
        last = conn.execute("SELECT closed FROM access_token WHERE person = %s AND key = %s "
                            "ORDER BY created_at DESC LIMIT 1", (uid, key)).fetchone()
        if last is not None and last[0]:
            raise _refused()
        if held(conn) is not None:
            raise team.TeamError("the server was restored from a copy and waits for the administrator",
                                 code="restored")
        revoked = conn.execute("UPDATE access_token SET revoked_at = now() WHERE person = %s AND key = %s "
                               "AND revoked_at IS NULL", (uid, key)).rowcount
        token, tid = team._issue(conn, uid, device)
        conn.execute("UPDATE access_token SET key = %s WHERE id = %s", (key, tid))
        team._log(conn, "join_key", actor=uid, person=uid, address=address,
                  detail={"nonce": nonce, "token": str(tid), "device": device, "revoked": revoked})
        role, name, agent = member
    return {"token": token, "token_id": str(tid), "key": "bound",
            "member": {"uid": str(uid), "name": name, "agent": agent, "role": role}, "crystal": team.crystal(conn)}


# --- сервер: доказательство рядом с кодом приглашения и в заявке ---

def key_sets() -> list[str]:
    """Наборы, которые этот сервер прочтёт в `proof` рядом с кодом: их называют предпросмотр обычного приглашения и
    страница по ссылке. Без этой отметки (прежний сервер) клиент поля proof не шлёт."""
    from . import keyfile

    return [keys.SET] if keyfile.works() else []


def accepted(conn: psycopg.Connection, uid: uuid.UUID, crystal, id_: str, key: str) -> bool:
    """id принят здесь у этого uid сейчас: `bound` или `replaced`, не из подборки; его компьютер key не отозван и не
    закрыт с другого."""
    if conn.execute("SELECT 1 FROM person_key WHERE person = %s AND crystal = %s AND id = %s "
                    "AND state IN ('bound', 'replaced') AND by <> 'import'", (uid, crystal, id_)).fetchone() is None:
        return False
    if conn.execute("SELECT 1 FROM computer_key WHERE id = %s AND key = %s AND cancelled IS NOT NULL",
                    (id_, key)).fetchone():
        return False
    last = conn.execute("SELECT closed FROM access_token WHERE person = %s AND key = %s "
                        "ORDER BY created_at DESC LIMIT 1", (uid, key)).fetchone()
    return last is None or not last[0]


def by_code(conn: psycopg.Connection, proof, *, server: str | None, code_hash: str,
            link_hash: str | None = None) -> dict | None:
    """Кто подписал вход по коду (`POST /join {code, proof}`) или заявку (`POST /asks`, link_hash — хэш секрета
    ссылки): {uid, id, proved, accepted, join}. proved — компьютер, подписавший вход, заверен этим id: id его, а не
    чужой, который он назвал; accepted — и id принят здесь у этого uid (функция accepted). None — доказательства нет
    или прочесть его нельзя (набор незнаком, у сервера нет public_url): тогда всё идёт как без него. Подпись не сошлась,
    другой сервер, кристалл, код или ссылка — 400 proof_invalid; у заявки сверяется и время, у входа вызов — сам код.
    Ничего не записывает: ключи чужого человека в базе не остаются. Вызывать в транзакции."""
    from . import person_keys, sync_docs

    if proof is None:
        return None
    if _size(proof) > MAX_PROOF:
        raise team.TeamError("the proof is larger than 32 KB", code="too_large")
    if not isinstance(proof, dict) or not isinstance(proof.get("join"), dict):
        raise _invalid("proof.join is required")
    envelope = proof["join"]
    claim = keys.parse_signed(envelope.get("signed"))
    if claim is None or claim.get("what") != "join":
        raise _invalid("not a join claim")
    if not server or claim.get("set") != keys.SET:
        return None
    id_, key = claim.get("id"), claim.get("key")
    if not keys.valid_id(id_) or not keys.valid_id(key):
        raise _invalid("not a join claim")
    statements = proof.get("keys") if isinstance(proof.get("keys"), list) else []
    with conn.transaction(force_rollback=True):
        try:
            person_keys.keep_public(conn, proof.get("public"))
        except person_keys.KeysRefused as e:
            raise _invalid(str(e)) from None
        public = person_keys.public(conn, key)
        if public is None or keys.check(envelope, "join", public) != keys.FITS:
            raise _invalid("the signature or the fields do not fit")
        crystal = sync_docs.team_crystal(conn)
        if not same_server(claim.get("server"), server):
            raise _invalid("signed for another server")
        if claim.get("crystal") != str(crystal):
            raise _invalid("signed for another crystal")
        if claim.get("code") != code_hash or claim.get("link") != link_hash:
            raise _invalid("signed for another code or link")
        if link_hash is not None:
            at, now = _at(claim.get("at")), _now()
            if at is None or abs(now - at) > CLOCK:
                raise _invalid("the clock of the computer is off", reason="clock", server_time=_iso(now))
        try:
            uid = uuid.UUID(claim.get("uid"))
        except (TypeError, ValueError):
            raise _invalid("uid") from None
        proved = (_statement(conn, statements, "cancel", id_, key) is None
                  and (person_keys.vouched(conn, id_, key)
                       or _statement(conn, statements, "computer", id_, key) is not None))
        fits = proved and accepted(conn, uid, crystal, id_, key)
    return {"uid": uid, "id": id_, "proved": proved, "accepted": fits,
            "join": json.dumps({"signed": envelope["signed"], "sig": envelope["sig"]})}


def still_accepted(conn: psycopg.Connection, uid, person_id, kept) -> bool:
    """Заявка с проверенной подписью (access_ask.person_id и proof): принят ли её id здесь и сейчас."""
    from . import sync_docs

    if uid is None or person_id is None or not kept:
        return False
    claim = keys.parse_signed(json.loads(kept).get("signed")) or {}
    return claim.get("id") == person_id and accepted(conn, uid, sync_docs.team_crystal(conn), person_id,
                                                     claim.get("key"))


# --- своя служба: адреса, введённые сейчас ---

_OFFERS: dict[tuple[str, str], tuple[float, str]] = {}
_OFFERS_LOCK = threading.Lock()
_clock = time.monotonic


def offer(pairs, *, uid: str) -> None:
    """Файл ключа или ссылка `amemo-add:` введены сейчас: пары (адрес, кристалл) годятся для входа по ключу 10 минут.
    Только в памяти: позже файл или ссылку вводят ещё раз."""
    from . import remote

    until = _clock() + OFFER_SECONDS
    with _OFFERS_LOCK:
        for url, crystal in pairs:
            try:
                _OFFERS[(remote.base_url(url), str(uuid.UUID(str(crystal))))] = (until, str(uid))
            except (remote.RemoteError, ValueError):
                continue


def offered(url: str, crystal) -> str | None:
    """uid ссылки или файла, если пара введена в последние 10 минут; иначе None."""
    from . import remote

    try:
        pair = (remote.base_url(url), str(uuid.UUID(str(crystal))))
    except (remote.RemoteError, ValueError):
        return None
    with _OFFERS_LOCK:
        got = _OFFERS.get(pair)
        if got is None:
            return None
        if got[0] < _clock():
            _OFFERS.pop(pair, None)
            return None
        return got[1]


def _mirror_url(conn, crystal) -> str | None:
    row = conn.execute("SELECT mirror->>'url' FROM crystal WHERE id::text = %s AND mirror IS NOT NULL",
                       (str(crystal),)).fetchone()
    return row[0] if row and row[0] else None


def address_of(conn: psycopg.Connection, crystal) -> str:
    """Адрес кристалла этой базы для входа по ключу: запомненное подключение или crystal.mirror."""
    from . import remote

    row = conn.execute("SELECT url FROM remote WHERE crystal::text = %s AND url <> ''", (str(crystal),)).fetchone()
    url = row[0] if row else _mirror_url(conn, crystal)
    if not url:
        raise remote.RemoteError("no address of this crystal is known here", code="address_unknown", status=400)
    return remote.base_url(url)


def checked_address(conn: psycopg.Connection, url, crystal) -> str:
    """Адрес из запроса страницы годится, только если его назвали файл ключа или ссылка, введённые сейчас, или
    crystal.mirror; иначе 400 address_unknown — и ни одного запроса наружу."""
    from . import remote

    if not isinstance(url, str) or not isinstance(crystal, str):
        raise remote.RemoteError("url and crystal are required", code="bad_request", status=400)
    try:
        wanted = remote.base_url(url)
    except remote.RemoteError:
        raise remote.RemoteError("this address is not known here", code="address_unknown", status=400) from None
    mirror = _mirror_url(conn, crystal)
    if offered(wanted, crystal) is None and not (mirror and same_server(remote.base_url(mirror), wanted)):
        raise remote.RemoteError("this address was not given by a key file, a link or a copy here",
                                 code="address_unknown", status=400)
    return wanted


# --- своя служба: доказательство и вход ---

def proof(conn: psycopg.Connection, state, uid: uuid.UUID, *, server: str, crystal, code: str | None = None,
          link: str | None = None) -> dict:
    """Доказательство для server и crystal: свои утверждения (person, computer, отзывы), открытые ключи и join с
    новым nonce, подписанный ключом этого компьютера. Секрета нет ни в одном поле. С code (вход по приглашению,
    заявка по ссылке link) вместо nonce — их хэши, а утверждения — только об этом компьютере: до 32 КБ при любом
    числе компьютеров."""
    from . import keyfile, person_keys, remote

    items, public = person_keys.own_statements(conn, state, uid)
    doc = keyfile.read(state)
    if not items or doc is None:
        raise remote.RemoteError("there is no own key on this computer", code="no_key", status=409)
    person = keys.parse_signed(items[0]["signed"]) or {}
    computer = keys.derive(keyfile._bytes(doc["computer"]["secret"], keyfile.COMPUTER_SECRET), "computer")
    claim = {"what": "join", "at": _iso(_now()), "server": server, "crystal": str(crystal), "uid": str(uid),
             "id": person.get("id"), "key": computer.id()}
    if code is None:
        claim["nonce"] = secrets.token_urlsafe(18)
    else:
        claim["code"] = team.digest(code)
        if link is not None:
            claim["link"] = team.digest(link)
        items = [e for e in items if (said := keys.parse_signed(e["signed"]) or {}).get("what") in
                 ("person", "computer") and said.get("key") == claim["key"]]
        public = {k: v for k, v in public.items() if k in (claim["id"], claim["key"])}
    return {"join": keys.sign_claim(computer, claim), "keys": items, "public": public}


UNREAD = ("proof_invalid", "too_large")      # отказ о самом доказательстве: запрос повторяют один раз без него


def reads(answer: dict) -> bool:
    """Сервер прочтёт proof рядом с кодом: его предпросмотр или страница по ссылке называют наш набор (key_sets)."""
    sets = answer.get("key_sets")
    return isinstance(sets, list) and keys.SET in sets


def proof_by_code(conn: psycopg.Connection, agent: str, *, server: str, crystal, code: str,
                  link: str | None = None) -> dict | None:
    """Доказательство рядом с кодом приглашения или в заявке — серверу, который его прочтёт (reads). None — ключа
    здесь нет или он не работает: вход и заявка идут без него, как прежде; о здешнем ключе ещё никто не знает, а
    ключ этого человека — на другом компьютере (keyfile.loose): второй id серверу не называется. Нового ключа не
    делает."""
    from . import identity, keyfile, people, person_keys

    state = person_keys.HOME[0]
    if state is None or not crystal or not keyfile.works():
        return None
    try:
        uid = uuid.UUID(identity.show(conn, agent)["uid"])
        with conn.transaction():
            if keyfile.loose(conn) is not None and people.key_elsewhere(conn, str(uid)):
                return None
            return proof(conn, state, uid, server=server, crystal=crystal, code=code, link=link)
    except (ValueError, keyfile.KeyfileError, OSError) as e:     # RemoteError и KeysRefused — тоже ValueError
        log.info("no proof beside the code: %s", type(e).__name__)
        return None


def _server_can(conn, url: str, crystal, opener) -> bool:
    """Сервер знает вход по ключу: отметка join_key последнего обмена с этим же адресом, иначе предпросмотр без кода
    (переехавший кристалл: отметки прежнего сервера о новом ничего не говорят)."""
    from . import remote

    row = conn.execute("SELECT m.value FROM meta m JOIN remote r ON r.crystal::text = %s AND r.url = %s "
                       "WHERE m.key = %s", (str(crystal), url, f"versions_features:{crystal}")).fetchone()
    if row and isinstance(row[0], list) and FEATURE in row[0]:
        return True
    try:
        seen = remote._request("POST", f"{url}/api/v1/join/preview", body={"key": True}, opener=opener)
    except remote.RemoteError as e:
        if e.code in ("unreachable", "bad_answer") or e.status >= 500:
            raise
        return False
    return FEATURE in (seen.get("features") or []) and keys.SET in (seen.get("key_sets") or [])


def connect(conn: psycopg.Connection, url: str, crystal, *, agent: str, device: str | None = None,
            opener=None, moved: bool = False, brief: bool = False) -> dict:
    """Войти по ключу на url в crystal и запомнить подключение (remote._store: копия того же кристалла подключается
    снова). url уже проверен вызывающим (address_of, checked_address или проверенное утверждение переезда — тогда
    moved: копия прежнего адреса переходит на новый, remote.taken сверяет адрес с утверждением ещё раз). brief —
    кристалл хранится «кратко» и таким остаётся."""
    from . import identity, keyfile, person_keys, remote

    state = person_keys.HOME[0]
    if state is None or not keyfile.works():
        raise remote.RemoteError("there is no own key on this computer", code="no_key", status=409)
    me = identity.show(conn, agent)
    uid = uuid.UUID(me["uid"])
    if not _server_can(conn, url, crystal, opener):
        raise remote.RemoteError("the server does not know the login by key: a link from the administrator is needed",
                                 code="key_refused", status=403)
    asked_device = remote._device(device)
    waits = list(remote.RETRY_WAITS)
    while True:
        with conn.transaction():
            body = {"proof": proof(conn, state, uid, server=url, crystal=crystal), "device": asked_device}
        try:
            made = remote._request("POST", f"{url}/api/v1/join", body=body, opener=opener)
            if isinstance(made.get("token"), str) and made["token"]:
                break
            failed = remote.RemoteError("the answer of the server has no token", code="unreachable", status=503)
        except remote.RemoteError as e:
            if not remote._broken(e):
                raise
            failed = e
        if not waits:                         # ответ потерян: следующий вход по ключу — с новым nonce, без нажатия
            raise failed
        remote._sleep(waits.pop(0))
    named = (made.get("crystal") or {}).get("id")
    said = (made.get("member") or {}).get("uid")
    try:
        if named != str(crystal) or (said is not None and str(said) != str(uid)):
            raise remote.RemoteError("the server answered for another crystal or person", code="bad_answer",
                                     status=502)
        stored = remote._store(conn, url, made, None, moved, agent=agent, brief=brief)
    except Exception:
        if not conn.autocommit:
            conn.rollback()
        try:
            remote._request("DELETE", f"{url}/api/v1/team/tokens/{made.get('token_id')}", token=made.get("token"),
                            opener=opener)
        except remote.RemoteError:
            pass
        raise
    stored["member_name"] = (made.get("member") or {}).get("name")
    return stored


# --- своя служба: что вышло у входа по ключу (строка кристалла) ---

def note(conn: psycopg.Connection, crystal, outcome: str) -> None:
    """restored — «Сервер восстановлен, ждёт администратора.»; closed — «Доступ закрыт», новых попыток нет."""
    conn.execute("INSERT INTO meta (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE SET value = "
                 "EXCLUDED.value", (f"key_join:{crystal}", Jsonb({"state": outcome, "at": _iso(_now())})))


def forget(conn: psycopg.Connection, crystal, name: str | None = None) -> None:
    """The crystal is connected again (a link or the login by key: remote._store): the note «Доступ закрыт» or «Сервер
    восстановлен» and the paused tries go, so a later 401 tries the key again (read-7 keys-people-3)."""
    conn.execute("DELETE FROM meta WHERE key = %s", (f"key_join:{crystal}",))
    if name is not None:
        _TRIES.pop(name, None)


def noted(conn: psycopg.Connection, crystal) -> str | None:
    row = conn.execute("SELECT value->>'state' FROM meta WHERE key = %s", (f"key_join:{crystal}",)).fetchone()
    return row[0] if row else None


# --- своя служба: 401 на подключённом кристалле ---

RESTORED_EVERY, RESTORED_LATER, DAY = 300.0, 3600.0, 86400.0
_TRIES: dict[str, tuple[float, float]] = {}      # имя подключения → (первая неудача, следующая попытка), monotonic


def retry_revoked(conn: psycopg.Connection, now: float, *, connect_one=None) -> list[str]:
    """Фоновый обмен (sync.exchange_all): токен подключённого кристалла отвергнут (401, sync_state revoked) — одна
    попытка входа по ключу сразу; сервер восстановлен (restored) — раз в 5 минут, после суток раз в час; отказ 403 —
    «Доступ закрыт», новых попыток нет. Кристалл «кратко» в фоне не спрашивают: его впускает нажатие «Подключить».
    Возвращает имена вошедших снова."""
    from . import keyfile, remote

    if keyfile._own(conn) is None:
        return []
    rows = conn.execute("SELECT r.name, r.crystal, r.url, p.agent FROM remote r JOIN person p ON p.uid = r.member "
                        "WHERE r.sync AND r.sync_state = 'revoked' AND r.crystal IS NOT NULL AND r.url <> '' "
                        "AND p.agent IS NOT NULL ORDER BY r.name").fetchall()
    back = []
    for name, crystal, url, agent in rows:
        first, due = _TRIES.get(name, (now, now))
        if now < due or noted(conn, crystal) == "closed":
            continue
        try:
            (connect_one or connect)(conn, remote.base_url(url), crystal, agent=agent)
            _TRIES.pop(name, None)
            back.append(name)
        except remote.RemoteError as e:
            if e.code == "restored":
                note(conn, crystal, "restored")
                _TRIES[name] = (first, now + (RESTORED_EVERY if now - first < DAY else RESTORED_LATER))
            elif e.code in ("unreachable", "bad_answer") or e.status >= 500:
                _TRIES[name] = (first, now + RESTORED_EVERY)
            else:                                     # 403 и всё прочее: ждёт человека, ссылка нужна
                if e.code == "key_refused":
                    note(conn, crystal, "closed")
                _TRIES[name] = (first, float("inf"))
        except Exception as e:                        # noqa: BLE001 — другие кристаллы пробуют дальше
            log.info("key join of %s: %s: %s", name, type(e).__name__, e)
            _TRIES[name] = (first, now + RESTORED_EVERY)
    return back
