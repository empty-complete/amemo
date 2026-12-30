"""Командный кристалл (спецификация 2026-12-13-amemo-team-crystal-service-design): режим команды, участники и роли,
приглашения, токены устройств, журнал доступа.

Один сервер — один командный кристалл: участник сервера — участник этого кристалла, права проверяются один раз, на
входе (amemo/service/access.py решает, кто что может; здесь — данные и их правила целостности).

Секреты. Токен — «amt_» и 256 случайных бит (secrets.token_urlsafe(32)), код приглашения — 256 случайных бит
шестнадцатеричными знаками (64 знака: не начинается с «-», и его можно передать аргументом командной строки). Оба
показываются один раз; в базе — только sha256 (settings.token_hash). Найденная по хэшу строка сверяется ещё раз
hmac.compare_digest. Ни токен, ни код, ни заголовок Authorization не пишутся в журнал службы и в access_log.

Режим команды — строка meta 'team' ({since}), её пишет init и ничто её не снимает. init создаёт первое приглашение
администратора и показывает его один раз; повторный init нового приглашения не создаёт, пока есть неиспользованное
и не истёкшее приглашение администратора или действующий администратор, — он сообщает состояние.

Приглашение. Обычное (role) создаёт нового человека: присланный uid, которого в этом кристалле ещё нет, или новый
uid, выданный здесь (из браузера). Присланный uid, который в кристалле уже есть, — отказ identity_taken (только с
верным кодом; код при этом не тратится). Приглашение устройства (member) — второе устройство уже принятого участника:
участник тот же, роль его, новый токен; срок по умолчанию — сутки. Неверный, неизвестный, истёкший и использованный
код неотличимы: один код ошибки и одно сообщение (TeamError invitation_invalid), время выравнивает служба.

Приглашение действует, только пока его создатель вправе его выдать: исключение или понижение администратора делает
его неиспользованные приглашения истёкшими, а join при использовании ещё раз сверяет создателя (_issuer_may).

Последний администратор не исключается и не понижается: все изменения состава идут под одной транзакционной
рекомендательной блокировкой (_lock), поэтому две одновременные попытки не обходят проверку.
"""
from __future__ import annotations

import hmac
import logging
import secrets
import unicodedata
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

import psycopg
from psycopg.types.json import Jsonb

from . import crystals, db, identity, limits, settings
from .ids import uuid7

ROLES = ("reader", "member", "admin")
TOKEN_PREFIX = "amt_"
INVITE_DAYS = 7               # срок обычного приглашения по умолчанию
DEVICE_HOURS = 24             # срок приглашения устройства по умолчанию
MAX_DAYS = 30                 # дольше приглашение не живёт
DEVICE_MAX = 200              # знаков в названии устройства
LAST_USED_EVERY = timedelta(seconds=60)    # отметка last_used_at — не чаще: запись на каждый запрос не нужна
LOCK_KEY = 0x616D656D6F7465           # «amemote»: блокировка изменений состава команды
LOG_LIMIT = 200
INVALID = "the invitation code is not valid"
REJOIN_WINDOW = timedelta(minutes=15)  # повтор входа тем же кодом: ответ не дошёл (тайм-аут клиента)
NAME_CHANGES = 5                       # смен имени в сутки (PUT /api/v1/team/me)
AUTHORS_MAX = 200                      # авторов без участия в ответе GET /api/v1/team/authors

# действия журнала доступа: проверку таблицы заменяет этот список (0062). Прежние двенадцать, затем «Доступ»;
# «Личность» и «Люди» дописывают свои. Отказы у двери новых имён не получают: join_refused с detail.what
ACTIONS = ("team_init", "invite", "device_invite", "device_invite_for_member", "invitation_delete", "join",
           "join_device", "join_refused", "token_revoke", "role_change", "member_remove", "sign_in_refused",
           "ask", "ask_answer", "ask_reopen", "join_key", "admit", "name_change", "pass_on_change", "token_agent",
           "key_add", "key_replace", "key_accept", "key_refuse", "key_cancel",
           "people_close", "people_open", "people_brought",
           # страница кристалла, ссылки, соседи и владелец («Кристаллы», net-8)
           "about_change", "link_create", "link_close", "neighbour_add", "neighbour_remove", "owner_change",
           # новый адрес, подписанный владельцем (net-17); подпись прежнего владельца под прошедшей сменой (a20)
           "moved_put", "owner_sign")


class TeamError(ValueError):
    """Неверное действие с командой; code и status — для служб (problem+json), сообщение — для человека."""

    STATUS = {"not_initialised": 409, "invitation_invalid": 403, "identity_taken": 409, "identity_mismatch": 409,
              "last_admin": 409, "not_found": 404, "bad_request": 400, "forbidden": 403, "used": 409,
              "owner": 409, "too_many": 429, "hidden_character": 400,
              # вход по ключу (net-10, amemo/key_join.py)
              "key_refused": 403, "restored": 409, "too_large": 413, "proof_invalid": 400}

    def __init__(self, message: str, *, code: str, extra: dict | None = None):
        super().__init__(message)
        self.code = code
        self.status = self.STATUS.get(code, 400)
        # поля тела отказа сверх code и detail (identity_taken: reason); forbidden здесь — всегда о роли, и метка
        # та же, что у таблицы ролей (service/access.py)
        self.extra = {**({"reason": "role"} if code == "forbidden" else {}), **(extra or {})}
        self.person: uuid.UUID | None = None  # identity_taken: the known uid, never in the answer (net-14)


@dataclass(frozen=True)
class Principal:
    """Кто вошёл по токену: токен, человек (uid), его агент в кристалле, имя и роль."""
    token_id: uuid.UUID
    person: uuid.UUID
    agent: str
    name: str | None
    role: str
    agent_token: bool = False           # токен агента: любой запрос — модель, строки Rule.person — 403


def rank(role: str | None) -> int:
    return ROLES.index(role) + 1 if role in ROLES else 0


def new_secret(prefix: str = "") -> str:
    """256 случайных бит в base64url (43 знака), с приставкой."""
    return prefix + secrets.token_urlsafe(32)


def new_code() -> str:
    """Код приглашения: 256 случайных бит, 64 шестнадцатеричных знака. Не base64url: код из «-…» аргумент командной
    строки принял бы за ключ."""
    return secrets.token_hex(32)


def digest(secret) -> str:
    """sha256 секрета (как в файле токенов); не строка — хэш пустой строки: время ответа то же."""
    return settings.token_hash(secret if isinstance(secret, str) else "")


def _lock(conn: psycopg.Connection) -> None:
    conn.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK_KEY,))


def _uid(value, what: str = "uid") -> uuid.UUID:
    try:
        return value if isinstance(value, uuid.UUID) else uuid.UUID(str(value).strip())
    except (ValueError, AttributeError):
        raise TeamError(f"{what} {value!r}: a UUID is required", code="bad_request") from None


def _role(value) -> str:
    if value not in ROLES:
        raise TeamError(f"role {value!r}: one of {', '.join(ROLES)} is required", code="bad_request")
    return value


def _name(value) -> str:
    text = unicodedata.normalize("NFC", value).strip() if isinstance(value, str) else ""
    if not text or len(text) > identity.NAME_MAX:
        raise TeamError(f"the name: 1 to {identity.NAME_MAX} printable characters are required", code="bad_request")
    _plain(text)
    return text


def _plain(text: str) -> None:
    """Новое имя по правилу names.plain. Отказ — hidden_character одной строкой без кода знака («Уберите скрытый
    знак.»): код знака и его место — только в журнале службы."""
    from . import names

    try:
        names.plain(text)
    except names.NotPlain as e:
        logging.getLogger(__name__).info("a name refused: %s", e)
        raise TeamError("the name has a hidden character", code="hidden_character") from None


def _device(value) -> str:
    text = value.strip() if isinstance(value, str) else ""
    if not text:
        return "device"
    if len(text) > DEVICE_MAX or not text.isprintable():
        raise TeamError(f"the device name: up to {DEVICE_MAX} printable characters", code="bad_request")
    return text


def _log(conn, action: str, *, actor=None, person=None, address=None, detail=None) -> None:
    """Строка журнала доступа — только с действием из ACTIONS: проверка таблицы знает лишь его вид (0062)."""
    if action not in ACTIONS:
        raise ValueError(f"access_log: the action {action!r} is not in team.ACTIONS")
    conn.execute("INSERT INTO access_log (action, actor, person, address, detail) VALUES (%s, %s, %s, %s, %s)",
                 (action, actor, person, address, Jsonb(detail) if detail is not None else None))


def log_refusal(conn: psycopg.Connection, action: str, *, address: str | None, detail: dict | None = None) -> None:
    """Отказ во входе или в приглашении — в журнал доступа, своей транзакцией. Секретов в detail нет."""
    with conn.transaction():
        _log(conn, action, address=address, detail=detail)


# --- режим команды ---

def initialised(conn: psycopg.Connection) -> bool:
    """Режим команды включён (amemo team init)? База без таблицы участников (до 0033) — нет."""
    if conn.execute("SELECT to_regclass('member')").fetchone()[0] is None:
        return False
    return conn.execute("SELECT 1 FROM meta WHERE key = 'team'").fetchone() is not None


def _require(conn) -> None:
    if not initialised(conn):
        raise TeamError("team mode is not initialised: run amemo team init on the server", code="not_initialised")


def state(conn: psycopg.Connection) -> dict:
    """Состояние режима: включён ли, с какого времени, сколько администраторов и ждущих приглашений администратора."""
    on = initialised(conn)
    if not on:
        return {"team": False, "since": None, "admins": 0, "admin_invitations": 0, "members": 0}
    since = conn.execute("SELECT value #>> '{since}' FROM meta WHERE key = 'team'").fetchone()[0]
    admins, members = conn.execute("SELECT count(*) FILTER (WHERE role = 'admin'), count(*) FROM member "
                                   "WHERE removed_at IS NULL").fetchone()
    pending = conn.execute("SELECT count(*) FROM invitation WHERE role = 'admin' AND used_at IS NULL "
                           "AND expires_at > now()").fetchone()[0]
    return {"team": True, "since": since, "admins": admins, "admin_invitations": pending, "members": members}


def init(conn: psycopg.Connection, *, days: int | None = None, store=None, agent: str = "person:admin") -> dict:
    """Включить режим команды и создать первое приглашение администратора (код — в ответе, один раз). Режим уже
    включён и есть действующий администратор или ждущее приглашение администратора — ничего нового: состояние.
    store — хранилище с папкой документов: до включения файлы на месте копируются в него (сервер отдаёт участникам
    копии); not_copied в ответе — версии, которые скопировать не удалось."""
    db.require_autocommit(conn)
    fresh = False
    not_copied: list[dict] = []
    if store is not None and not initialised(conn):
        from . import objects
        not_copied = objects.copy_in_place(conn, store, agent=agent)
    with conn.transaction():
        _lock(conn)
        if not initialised(conn):
            conn.execute("INSERT INTO meta (key, value) VALUES ('team', %s)",
                         (Jsonb({"since": datetime.now(timezone.utc).isoformat(timespec="seconds")}),))
            _log(conn, "team_init")
            fresh = True
    if fresh and conn.execute("SELECT to_regproc('amemo_sync_backfill')").fetchone()[0] is not None:
        # записи, которые уже были в базе, — в журнал синхронизации (0036), отдельной транзакцией после того, как
        # режим команды зафиксирован: запись, зафиксированная в это время, журналирует себя сама (триггер уже видит
        # meta.team), а не теряется между снимком заполнения и фиксацией режима. Повтор строки журнала безвреден
        with conn.transaction():
            conn.execute("SELECT amemo_sync_backfill()")
    if fresh and conn.execute("SELECT to_regproc('amemo_seed_crystal_kinds')").fetchone()[0] is not None:
        # база с записями становится сервером команды: её кристаллы принимают и виды, что в них уже есть (0038)
        with conn.transaction():
            conn.execute("SELECT amemo_seed_crystal_kinds()")
    with conn.transaction():
        _lock(conn)
        now = state(conn)
        if now["admins"] or now["admin_invitations"]:
            return {**now, "created": False, "not_copied": not_copied}
        made = _invite(conn, role="admin", member=None, expires=_expires(days, None), actor=None)
    return {**state(conn), "created": True, "invitation": made, "not_copied": not_copied}


# --- приглашения ---

def _expires(days, hours) -> timedelta:
    if days is not None and hours is not None:
        raise TeamError("either days or hours, not both", code="bad_request")
    try:
        span = timedelta(hours=int(hours)) if hours is not None else timedelta(days=int(days)) if days is not None \
            else None
    except (TypeError, ValueError):
        raise TeamError("the invitation lifetime is an integer", code="bad_request") from None
    if span is not None and not timedelta(hours=1) <= span <= timedelta(days=MAX_DAYS):
        raise TeamError(f"the invitation lifetime: from 1 hour to {MAX_DAYS} days", code="bad_request")
    return span


def _invite(conn, *, role, member, expires: timedelta | None, actor, author=None, by_token=None) -> dict:
    code = new_code()
    span = expires or (timedelta(hours=DEVICE_HOURS) if member is not None else timedelta(days=INVITE_DAYS))
    iid = uuid7()
    # author и by_token — только когда они есть: init на сервере, чья база ещё до 0062, пишет одни старые столбцы
    extra = {k: v for k, v in (("author", author), ("by_token", by_token)) if v is not None}
    names = "".join(f", {n}" for n in extra)
    marks = ", %s" * len(extra)
    row = conn.execute(
        f"INSERT INTO invitation (id, hash, role, member, created_by, expires_at{names}) "
        f"VALUES (%s, %s, %s, %s, %s, now() + %s{marks}) RETURNING created_at, expires_at",
        (iid, digest(code), role, member, actor, span, *extra.values())).fetchone()
    return {"id": str(iid), "code": code, "role": role, "member": str(member) if member else None,
            "author": str(author) if author else None,
            "created_at": row[0].isoformat(), "expires_at": row[1].isoformat()}


def invite(conn: psycopg.Connection, *, role=None, member=None, author=None, days=None, hours=None,
           actor: uuid.UUID | None = None, address: str | None = None, token: uuid.UUID | None = None,
           close=None) -> dict:
    """Новое приглашение: обычное (role) или устройства (member — uid участника). Код — в ответе один раз. Кто
    вправе — решает вызывающий (access.may_invite, CLI сервера — оператор).

    author — uid, который это обычное приглашение впускает под собой («Кто: Анна · 412 записей», amemo team invite
    --author): автор записей, человек сервера или исключённый участник («Вернуть»). Ставит его только администратор
    или командная строка; действующему участнику — нет (у него приглашение устройства).

    Приглашение устройства для исключённого участника возвращает его (readmit): при входе removed_at снимается,
    роль — role (по умолчанию та, что была), имя обновляется, в журнале — join_device с detail.readmitted. Его
    делает только администратор или CLI сервера; роль хранится в строке журнала приглашения (detail.readmit).

    token — токен, которым создано (invitation.by_token: его отзыв удалит неиспользованное приглашение). Нового
    человека приглашает администратор, а при «Приглашают: все» (pass_on) — любой участник с ролью не выше своей и не
    больше limits.OPEN_INVITATIONS неиспользованных. close — токены участника, которые приглашение устройства от
    администратора закрывает сразу («Закрыть прежние»)."""
    db.require_autocommit(conn)
    if member is None and role is None:
        raise TeamError("exactly one of role (a new person) and member (another device of a member) is required",
                        code="bad_request")
    if member is not None and author is not None:
        raise TeamError("author belongs to an ordinary invitation, not to a device invitation", code="bad_request")
    role = _role(role) if role is not None else None
    member = _uid(member, "member") if member is not None else None
    author = _uid(author, "author") if author is not None else None
    span = _expires(days, hours)
    closing = [_uid(t, "token") for t in (close or [])]
    if closing and member is None:
        raise TeamError("close belongs to a device invitation", code="bad_request")
    with conn.transaction():
        _require(conn)
        _lock(conn)
        readmit = None
        mine = _still(conn, actor, token)
        if role is not None and member is None and mine != "admin":
            _may_pass_on(conn, actor, mine, role)
        if closing and mine != "admin":
            raise TeamError("only an administrator closes the earlier computers of a member", code="forbidden")
        if author is not None:
            if actor is not None and _member_role(conn, actor) != "admin":
                raise TeamError("only an administrator says who an invitation is for", code="forbidden")
            known = uid_state(conn, author)
            if known == "unknown":
                raise TeamError(f"no person {author} in this crystal", code="not_found")
            if known == "member":
                raise TeamError(f"{author} is a member: another computer joins with a device invitation",
                                code="bad_request")
        if member is not None:
            held = conn.execute("SELECT role, removed_at IS NOT NULL FROM member WHERE person = %s",
                                (member,)).fetchone()
            if held is None:
                raise TeamError(f"no member {member}", code="not_found")
            if held[1]:                               # исключён: приглашение его вернёт
                if actor is not None and _member_role(conn, actor) != "admin":
                    raise TeamError("only an administrator readmits a removed member", code="forbidden")
                readmit = role or held[0]
            elif role is not None:
                raise TeamError(f"{member} is a member: a device invitation keeps the role; change it with role",
                                code="bad_request")
        # закрыть прежние до нового приглашения: их коды удаляются, а новое (by_token — токен запроса, может быть
        # среди закрытых, когда администратор закрывает свои) остаётся
        shut = _close(conn, member, closing, actor=actor) if closing else None
        made = _invite(conn, role=None if member is not None else role, member=member, expires=span, actor=actor,
                       author=author, by_token=token)
        if shut is not None:
            made["closed"], made["invitations_deleted"] = shut
        if member is None:
            detail = {"invitation": made["id"], "role": role}
            if author is not None:
                detail["author"] = str(author)
            _log(conn, "invite", actor=actor, person=author, address=address, detail=detail)
        else:
            action = "device_invite" if actor == member else "device_invite_for_member"
            detail = {"invitation": made["id"]}
            if closing:
                detail["closed"] = made["closed"]
                detail["invitations_deleted"] = made["invitations_deleted"]
            if readmit:
                detail["readmit"] = readmit
                made["readmit"] = readmit
            _log(conn, action, actor=actor, person=member, address=address, detail=detail)
    return made


def _may_pass_on(conn, actor: uuid.UUID, mine: str | None, role: str) -> None:
    """Участник, не администратор, приглашает нового человека («Кто приглашает»): только при «Приглашают: все», роль
    не выше своей, неиспользованных приглашений меньше limits.OPEN_INVITATIONS."""
    if mine is None or not pass_on(conn):
        raise TeamError("only an administrator invites people here (Who invites: administrators)", code="forbidden")
    if rank(role) > rank(mine):
        raise TeamError(f"an invitation gives at most your own role ({mine})", code="forbidden")
    open_ = conn.execute("SELECT count(*) FROM invitation WHERE created_by = %s AND used_at IS NULL "
                         "AND expires_at > now()", (actor,)).fetchone()[0]
    if open_ >= limits.OPEN_INVITATIONS:
        raise TeamError(f"you have {open_} unused invitations: delete one first", code="too_many")


def _close(conn, member: uuid.UUID, tokens: list[uuid.UUID], *, actor) -> tuple[list[str], int]:
    """Закрыть названные токены участника сразу (closed: вход по ключу их не вернёт) — как «Отозвать»: коды, выданные
    с них, удаляются (_drop_issued); чужой токен — bad_request. Ответ — закрытые id и число удалённых приглашений."""
    held = {r[0] for r in conn.execute("SELECT id FROM access_token WHERE id = ANY(%s) AND person = %s",
                                       (tokens, member)).fetchall()}
    if held != set(tokens):
        raise TeamError("close names only tokens of this member", code="bad_request")
    rows = conn.execute("UPDATE access_token SET revoked_at = now(), revoked_by = %s, closed = true "
                        "WHERE id = ANY(%s) AND person = %s AND revoked_at IS NULL RETURNING id",
                        (actor, tokens, member)).fetchall()
    return [str(r[0]) for r in rows], _drop_issued(conn, tokens, {member})


# --- «Кто приглашает»: настройка meta.team.pass_on ---

def pass_on(conn: psycopg.Connection) -> bool:
    """«Приглашают: все»? По умолчанию нет: приглашают администраторы."""
    row = conn.execute("SELECT value->>'pass_on' FROM meta WHERE key = 'team'").fetchone()
    return bool(row and row[0] == "true")


def team_settings(conn: psycopg.Connection, *, admin: bool = False) -> dict:
    """«Приглашают»; администратору ещё held — сервер восстановлен из копии и ждёт «Впустить» (net-10)."""
    _require(conn)
    out: dict = {"pass_on": pass_on(conn)}
    if admin:
        from . import key_join
        out["held"] = key_join.held(conn)
    return out


def set_pass_on(conn: psycopg.Connection, on, *, actor: uuid.UUID | None, address: str | None = None,
                token: uuid.UUID | None = None) -> dict:
    """Сменить «Приглашают»; выключение гасит неиспользованные приглашения новых людей от не-администраторов."""
    if not isinstance(on, bool):
        raise TeamError("pass_on: true or false is required", code="bad_request")
    db.require_autocommit(conn)
    with conn.transaction():
        _require(conn)
        _lock(conn)
        _still(conn, actor, token, admin=True)
        before = pass_on(conn)
        if before == on:
            return {"pass_on": on}
        conn.execute("UPDATE meta SET value = value || %s WHERE key = 'team'", (Jsonb({"pass_on": on}),))
        expired = 0
        if not on:
            expired = conn.execute(
                "UPDATE invitation i SET expires_at = greatest(now(), i.created_at + interval '1 microsecond') "
                "FROM member m WHERE m.person = i.created_by AND m.role <> 'admin' AND i.member IS NULL "
                "AND i.used_at IS NULL AND i.expires_at > now()").rowcount
        _log(conn, "pass_on_change", actor=actor, address=address,
             detail={"from": before, "to": on, "invitations_expired": expired})
    return {"pass_on": on}


def joined(conn: psycopg.Connection) -> dict:
    """{joined, name}: номер последней строки журнала «вошёл по приглашению не-администратора» и имя вошедшего
    (точка «Новый участник»; приложение помнит, какой номер видело). Таких нет — joined None."""
    row = conn.execute("SELECT l.id, p.name FROM access_log l LEFT JOIN person p ON p.uid = l.person "
                       "WHERE l.action = 'join' AND l.detail->>'passed_on' = 'true' "
                       "ORDER BY l.id DESC LIMIT 1").fetchone()
    return {"joined": row[0] if row else None, "name": row[1] if row else None}


def _bound_person(conn, invitation) -> uuid.UUID | None:
    """uid, к которому CLI сервера привязал обычное приглашение до 0062 (detail.person строки invite), или None:
    такие приглашения действуют до своего срока, как invitation.author."""
    row = conn.execute("SELECT detail->>'person' FROM access_log WHERE action = 'invite' "
                       "AND detail->>'invitation' = %s ORDER BY id DESC LIMIT 1", (str(invitation),)).fetchone()
    return uuid.UUID(row[0]) if row and row[0] else None


def _member_role(conn, person) -> str | None:
    row = conn.execute("SELECT role FROM member WHERE person = %s AND removed_at IS NULL", (person,)).fetchone()
    return row[0] if row else None


def _still(conn, actor: uuid.UUID | None, token: uuid.UUID | None, *, admin: bool = False) -> str | None:
    """После _lock: токен запроса ещё не отозван, а роль того, кто спросил, осталась (запрос мог ждать своего тела,
    пока токен отзывали, а человека понижали или исключали). Роль — или None для исключённого; без actor — оператор
    сервера (admin)."""
    if token is not None and conn.execute("SELECT 1 FROM access_token WHERE id = %s AND revoked_at IS NULL",
                                          (token,)).fetchone() is None:
        raise TeamError("the token of this request has been revoked", code="forbidden")
    mine = _member_role(conn, actor) if actor is not None else "admin"
    if admin and mine != "admin":
        raise TeamError("only an administrator does this", code="forbidden")
    return mine


def _drop_issued(conn, tokens: list[uuid.UUID], closed_people) -> int:
    """Закрытые токены не оставляют кода («Отзыв»): неиспользованные приглашения, созданные этими токенами, и — у
    людей, чей токен закрыл другой, — приглашения своих устройств, созданные до обновления (by_token пуст, fix-3).
    Одно правило для «Отозвать» и «Закрыть прежние»."""
    deleted = conn.execute("DELETE FROM invitation WHERE by_token = ANY(%s) AND used_at IS NULL",
                           (tokens,)).rowcount
    for person in closed_people:
        deleted += conn.execute("DELETE FROM invitation WHERE by_token IS NULL AND used_at IS NULL "
                                "AND member = %(p)s AND created_by = %(p)s", {"p": person}).rowcount
    return deleted


def _readmit_role(conn, invitation) -> str | None:
    """Роль, с которой приглашение устройства возвращает исключённого участника (detail.readmit), или None."""
    row = conn.execute("SELECT detail->>'readmit' FROM access_log WHERE action = 'device_invite_for_member' "
                       "AND detail->>'invitation' = %s ORDER BY id DESC LIMIT 1", (str(invitation),)).fetchone()
    return row[0] if row else None


def _invitation_view(row) -> dict:
    iid, role, member, created_by, created_at, expires_at, used_at, used_by, author = row
    return {"id": str(iid), "role": role, "member": str(member) if member else None,
            "author": str(author) if author else None,
            "created_by": str(created_by) if created_by else None, "created_at": created_at.isoformat(),
            "expires_at": expires_at.isoformat(), "used_at": used_at.isoformat() if used_at else None,
            "used_by": str(used_by) if used_by else None}


INVITATION_COLUMNS = "id, role, member, created_by, created_at, expires_at, used_at, used_by, author"


def invitations(conn: psycopg.Connection, *, creator: uuid.UUID | None = None) -> dict:
    """Приглашения, новые первыми; кодов и хэшей в ответе нет. creator — только созданные им (участник, не
    администратор, видит свои)."""
    _require(conn)
    where, params = ("WHERE created_by = %s", (creator,)) if creator is not None else ("", ())
    rows = conn.execute(f"SELECT {INVITATION_COLUMNS} FROM invitation {where} ORDER BY created_at DESC, id DESC",
                        params).fetchall()
    return {"invitations": [_invitation_view(r) for r in rows]}


def delete_invitation(conn: psycopg.Connection, invitation_id, *, actor: uuid.UUID | None,
                      address: str | None = None, creator: uuid.UUID | None = None) -> None:
    """Удалить неиспользованное приглашение; использованное остаётся (кем принят — история). creator — удалить
    можно только созданное им (участник, не администратор); чужое — not_found, как несуществующее."""
    db.require_autocommit(conn)
    iid = _uid(invitation_id, "invitation")
    with conn.transaction():
        _require(conn)
        row = conn.execute("SELECT used_at, created_by FROM invitation WHERE id = %s FOR UPDATE", (iid,)).fetchone()
        if row is None or (creator is not None and row[1] != creator):
            raise TeamError(f"no invitation {iid}", code="not_found")
        if row[0] is not None:
            raise TeamError(f"the invitation {iid} is already used: it stays as history", code="used")
        conn.execute("DELETE FROM invitation WHERE id = %s", (iid,))
        _log(conn, "invitation_delete", actor=actor, address=address, detail={"invitation": str(iid)})


# --- вход по приглашению ---

def _free_agent(conn, name: str, reserved: frozenset[str]) -> str:
    """Свободное имя агента person:… для нового участника: из имени (латиница), иначе person:member; не занятое
    в базе и не из reserved (человек службы — Settings.agent: его права владельца участнику не достаются)."""
    slug = settings.agent_name(name)
    base = "person:" + (slug if slug != settings.FALLBACK_NAME else "member")
    n = 1
    while True:
        agent = base if n == 1 else f"{base}-{n}"
        if agent not in reserved and conn.execute("SELECT 1 FROM agent WHERE id = %s", (agent,)).fetchone() is None:
            return agent
        n += 1


def _issue(conn, person: uuid.UUID, device: str, *, agent: bool = False) -> tuple[str, uuid.UUID]:
    token = new_secret(TOKEN_PREFIX)
    tid = uuid7()
    conn.execute("INSERT INTO access_token (id, hash, person, device, agent) VALUES (%s, %s, %s, %s, %s)",
                 (tid, digest(token), person, device, agent))
    return token, tid


def crystal(conn: psycopg.Connection) -> dict:
    """Командный кристалл сервера — основной кристалл базы: {id, name}."""
    main = crystals.main_id(conn)
    row = conn.execute("SELECT name FROM crystal WHERE id = %s", (main,)).fetchone() if main else None
    return {"id": str(main) if main else None, "name": row[0] if row else db.base_name(conn)}


def join(conn: psycopg.Connection, code, *, name=None, uid=None, device=None, address: str | None = None,
         reserved: frozenset[str] = frozenset(), log_refused: bool = True, proof=None,
         server: str | None = None) -> dict:
    """Принять приглашение: участник (новый или тот же — у приглашения устройства) и токен этого устройства.
    Токен — в ответе один раз. Неверный, неизвестный, истёкший и использованный код — один ответ invitation_invalid
    (и строка join_refused в журнале); присланный uid, который в кристалле уже есть, — identity_taken, только при
    верном коде, и код при этом не тратится. Автора записей, человека сервера и исключённого впускает только
    приглашение для этого uid (_admits, «Доступ», «Состояния uid»): записи сохраняют автора, в журнале — join с
    detail.as_author.

    proof — доказательство рядом с кодом обычного приглашения (key_join.by_code; server — public_url): uid подписан
    id, который здесь принят. Неверное — 400 proof_invalid, код цел; без него вход идёт как прежде."""
    db.require_autocommit(conn)
    wanted = digest(code)
    device = _device(device)
    signed = shown = None
    try:
        with conn.transaction():
            _lock(conn)
            row = conn.execute("SELECT id, hash, role, member, created_by, (used_at IS NULL AND expires_at > now()), "
                               "used_by, used_at > now() - %s FROM invitation WHERE hash = %s FOR UPDATE",
                               (REJOIN_WINDOW, wanted)).fetchone() if initialised(conn) else None
            if row is not None and hmac.compare_digest(row[1], wanted) and not row[5] and row[7]:
                again = _join_again(conn, row[0], row[6], uid, device)
                if again is not None:                 # тот же человек повторяет вход: прежний ответ не дошёл
                    _log(conn, "join_device" if row[3] is not None else "join", actor=row[6], person=row[6],
                         address=address, detail={"invitation": str(row[0]), "token": again["token_id"],
                                                  "device": device, "repeated": True})
                    return {**again, "crystal": crystal(conn)}
            if row is None or not hmac.compare_digest(row[1], wanted) or not row[5]:
                raise TeamError(INVALID, code="invitation_invalid")
            iid, _, role, member, created_by = row[:5]
            if not _issuer_may(conn, created_by, role, member):
                raise TeamError(INVALID, code="invitation_invalid")
            passed_on = member is None and created_by is not None and _member_role(conn, created_by) != "admin"
            if passed_on:
                _joins_today(conn, created_by)
            if member is not None:
                result = _join_device(conn, member, uid, device, name=name, readmit=_readmit_role(conn, iid))
            else:
                shown = _signed(conn, proof, uid, server, wanted)
                signed = shown if shown is not None and shown["accepted"] else None
                result = _join_new(conn, iid, role, name, uid, device, created_by, reserved, signed)
            person = uuid.UUID(result["member"]["uid"])
            authored = result.pop("as_author", None)
            before = result.pop("as_author_name", None)
            readmitted = result.pop("readmitted", None)
            conn.execute("UPDATE invitation SET used_at = now(), used_by = %s WHERE id = %s", (person, iid))
            # a refused join of another uid waited by this code (net-14): the code is spent, the request closes
            conn.execute("UPDATE access_ask SET state = 'closed', answered_at = now(), proof = NULL "
                         "WHERE code_hash = %s AND state = 'waiting'", (wanted,))
            conn.execute("UPDATE access_token SET invitation = %s WHERE id = %s", (iid, result["token_id"]))
            detail = {"invitation": str(iid), "token": result["token_id"], "device": device}
            if authored is not None:                  # «вошёл как автор N перенесённых записей, раньше: Ольга»
                detail["as_author"] = authored
                detail["as_author_name"] = before
            if readmitted is not None:                # исключённый участник вернулся
                detail["readmitted"] = readmitted
            if signed is not None and (authored is not None or readmitted is not None):    # подписал этим id
                detail["id"] = signed["id"]
            if passed_on:                             # точка «Новый участник» администратору
                detail["passed_on"] = True
            _log(conn, "join_device" if member is not None else "join", actor=person, person=person,
                 address=address, detail=detail)
    except TeamError as e:
        if e.code == "invitation_invalid" and log_refused:     # служба пишет отказы сама, сводкой (access)
            log_refusal(conn, "join_refused", address=address)
        if e.code == "identity_taken" and e.extra.get("reason") == "known" and e.person is not None:
            from . import asks                      # net-14: the refusal waits for the administrator as a request
            if asks.from_refusal(conn, wanted, e.person, name, shown):
                e.extra["asked"] = True
        raise
    return {**result, "crystal": crystal(conn)}


def _signed(conn, proof, uid, server: str | None, code_hash: str) -> dict | None:
    """Чей id подписал этот вход (key_join.by_code; accepted — принят ли он здесь) или None. Подписан другой uid —
    proof_invalid."""
    from . import key_join

    signed = key_join.by_code(conn, proof, server=server, code_hash=code_hash)
    if signed is None:
        return None
    if uid in (None, "") or _uid(uid) != signed["uid"]:
        raise key_join._invalid("signed for another person")
    return signed


def preview(conn: psycopg.Connection, code, *, uid=None, device=None) -> dict:
    """Что даст приглашение, не тратя его: кристалл, роль (у приглашения устройства — роль участника), приглашение ли
    это устройства, до какого времени оно действует, формат обмена и версия amemo сервера. Так человек видит, куда он
    подключается, до того как сервер выдаст токен. Неверный, неизвестный, истёкший, использованный код и код, который
    создатель больше не вправе выдать, — тот же invitation_invalid, что у join.

    Исключение — повтор входа (как у join, _join_again): код использован в пределах REJOIN_WINDOW тем же uid с того же
    устройства, а выданный тогда токен ни разу не использован. Тогда ответ — роль участника и repeat: true, и клиент
    (amemo remote add, «Подключить кристалл») может послать тот же код ещё раз."""
    # имя устройства — до кода, как у join: неверное — 400 для любого кода, и по нему не отличить недавно
    # использованный код от неверного
    device = _device(device) if device not in (None, "") else None
    wanted = digest(code)
    row = conn.execute("SELECT hash, role, member, created_by, expires_at, (used_at IS NULL AND expires_at > now()), "
                       "id, used_by, used_at > now() - %s FROM invitation WHERE hash = %s",
                       (REJOIN_WINDOW, wanted)).fetchone() if initialised(conn) else None
    if row is not None and hmac.compare_digest(row[0], wanted) and not row[5] and row[8]:
        held = _repeatable(conn, row[6], row[7], uid, device)
        if held is not None:
            seen = crystal(conn)
            return {"crystal": seen, "role": held[1][0], "device": row[2] is not None,
                    "record_count": crystals.get(conn, seen["id"])["atoms"] if seen["id"] else 0,
                    "expires_at": row[4].isoformat(), "format": "amem.sync/1", "repeat": True}
    if row is None or not hmac.compare_digest(row[0], wanted) or not row[5] or not _issuer_may(conn, row[3], row[1],
                                                                                                    row[2]):
        raise TeamError(INVALID, code="invitation_invalid")
    _, role, member, _, expires_at = row[:5]
    if member is not None:
        held = conn.execute("SELECT role FROM member WHERE person = %s AND removed_at IS NULL", (member,)).fetchone()
        readmit = None if held else conn.execute(
            "SELECT l.detail->>'readmit' FROM invitation i JOIN access_log l ON l.action = 'device_invite_for_member' "
            "AND l.detail->>'invitation' = i.id::text WHERE i.hash = %s", (wanted,)).fetchone()
        if held is None and not (readmit and readmit[0]):   # участника исключили после приглашения
            raise TeamError(INVALID, code="invitation_invalid")
        role = held[0] if held else readmit[0]
    # версии amemo сервера здесь нет: держателю кода она не нужна, а знающему её легче целиться в известную ошибку
    seen = crystal(conn)
    # a sample of record ids (no text): the device sees whether this crystal was rebuilt from a bundle of a crystal
    # it keeps a copy of (amemo.remote.rebuilt) and asks the person before anything is decided
    sample = [str(r[0]) for r in conn.execute(
        "SELECT id FROM atom WHERE crystal = %s ORDER BY md5(id::text) LIMIT %s",
        (seen["id"], PREVIEW_RECORDS)).fetchall()] if seen["id"] else []
    answer = {"crystal": seen, "role": role, "device": member is not None,
              "record_count": crystals.get(conn, seen["id"])["atoms"] if seen["id"] else 0,
              "expires_at": expires_at.isoformat(), "format": "amem.sync/1", "records": sample}
    if member is not None:                    # «Вы там: Анна» — видит только держатель кода
        name = conn.execute("SELECT name FROM person WHERE uid = %s", (member,)).fetchone()
        answer["member"] = {"uid": str(member), "name": name[0] if name else None}
    if member is None and uid not in (None, ""):
        # «Вы автор 412 записей»: этот код впустит uid под собой; иначе ничего — держатель кода не узнаёт об uid
        try:
            person = _uid(uid)
        except TeamError:
            person = None
        if person is not None and uid_state(conn, person) in ("author", "service") \
                and _admits(conn, row[6], row[3], person):
            answer["you"] = {"author": _authored(conn, person)}
    if member is None:                        # доказательство рядом с кодом: какие подписи сервер прочтёт
        from . import key_join
        answer["key_sets"] = key_join.key_sets()
    answer["people"] = True                   # визитки (net-12): окно подключения показывает «Показать Pass Card»
    return answer


PREVIEW_RECORDS = 200          # record ids in the invitation preview (team.preview → amemo.remote.rebuilt)


def _joins_today(conn, created_by: uuid.UUID) -> None:
    """Вошедших по приглашениям одного не-администратора за сутки — не больше limits.JOINS_A_DAY; шестому
    429 too_many, код цел (транзакция входа откатывается)."""
    n, first = conn.execute(
        "SELECT count(*), ceil(extract(epoch FROM min(used_at) + interval '24 hours' - now())) FROM invitation "
        "WHERE created_by = %s AND member IS NULL AND used_at > now() - interval '24 hours'",
        (created_by,)).fetchone()
    if n >= limits.JOINS_A_DAY:
        # Retry-After — до того, как первый из этих входов выйдет из суток («Попробуйте завтра.» — больше часа)
        raise TeamError("too many people joined by this member's invitations today: try again tomorrow",
                        code="too_many", extra={"retry_after": max(1, int(first or 1))})


def _issuer_may(conn, created_by, role, member) -> bool:
    """Может ли создатель приглашения выдать его сейчас: приглашение CLI (created_by NULL) — да; иначе создатель —
    действующий участник, и обычное приглашение или приглашение устройства другого человека — только если он
    по-прежнему администратор; своё устройство приглашает любой участник. Так приглашение исключённого или
    пониженного администратора не действует, даже если строка пережила исключение (восстановление копии)."""
    if created_by is None:
        return True
    row = conn.execute("SELECT role FROM member WHERE person = %s AND removed_at IS NULL", (created_by,)).fetchone()
    if row is None:
        return False
    if row[0] == "admin" or (role is None and member == created_by):
        return True
    # «Приглашают: все»: новый человек от участника — пока настройка включена и роль не выше его нынешней
    return member is None and role is not None and pass_on(conn) and rank(role) <= rank(row[0])


def _expire_issued(conn, person: uuid.UUID, *, keep_own_devices: bool) -> int:
    """Неиспользованные приглашения, созданные человеком person, — истёкшие; keep_own_devices — кроме приглашений его
    собственных устройств (пониженный администратор остаётся участником и может звать свои устройства)."""
    own = "AND NOT (role IS NULL AND member = %(p)s)" if keep_own_devices else ""
    return conn.execute(
        "UPDATE invitation SET expires_at = greatest(now(), created_at + interval '1 microsecond') "
        f"WHERE created_by = %(p)s AND used_at IS NULL AND expires_at > now() {own}", {"p": person}).rowcount


def _join_device(conn, member: uuid.UUID, uid, device: str, *, name=None, readmit: str | None = None) -> dict:
    """Второе устройство участника; readmit — приглашение возвращает исключённого участника с этой ролью."""
    row = conn.execute("SELECT m.role, p.name, p.agent, m.removed_at IS NOT NULL FROM member m "
                       "JOIN person p ON p.uid = m.person WHERE m.person = %s", (member,)).fetchone()
    if row is None or (row[3] and readmit is None):   # участника исключили после приглашения
        raise TeamError(INVALID, code="invitation_invalid")
    if uid not in (None, "") and _uid(uid) != member:
        raise TeamError("this invitation is for another device of a different person", code="identity_mismatch")
    role, shown, readmitted = row[0], row[1], None
    if row[3]:
        role, readmitted = readmit, {"role": readmit, "name_before": row[1]}
        if name not in (None, ""):
            shown = _name(name)
        conn.execute("UPDATE member SET removed_at = NULL, removed_by = NULL, role = %s WHERE person = %s",
                     (role, member))
        conn.execute("UPDATE person SET name = %s WHERE uid = %s", (shown, member))
    token, tid = _issue(conn, member, device)
    return {"token": token, "token_id": str(tid), "readmitted": readmitted,
            "member": {"uid": str(member), "name": shown, "agent": row[2], "role": role}}


def _join_again(conn, invitation, used_by, uid, device: str) -> dict | None:
    """Повтор входа тем же кодом в пределах REJOIN_WINDOW тем же uid и устройством, когда выданный тогда токен ни
    разу не использован: клиент не дождался ответа (тайм-аут), а вход уже записан. Прежний токен отзывается,
    выдаётся новый. Иначе None — обычный отказ invitation_invalid."""
    found = _repeatable(conn, invitation, used_by, uid, device)
    if found is None:
        return None
    first, held = found
    person = used_by
    unused = conn.execute("UPDATE access_token SET revoked_at = now(), revoked_by = %s WHERE id = %s "
                          "AND last_used_at IS NULL AND revoked_at IS NULL", (person, first)).rowcount
    if not unused:
        return None
    token, tid = _issue(conn, person, device)
    conn.execute("UPDATE access_token SET invitation = %s WHERE id = %s", (invitation, tid))
    return {"token": token, "token_id": str(tid),
            "member": {"uid": str(person), "name": held[1], "agent": held[2], "role": held[0]}}


def _repeatable(conn, invitation, used_by, uid, device: str | None):
    """Можно ли повторить вход по использованному коду (ничего не меняет): uid тот же, что вошёл, с того же
    устройства, выданный тогда токен не отозван и ни разу не использован, участник не исключён. Да — (id того
    токена, (роль, имя, агент)), иначе None."""
    if used_by is None or device is None:
        return None
    if uid in (None, ""):                             # браузер: uid выдал сервер, повтор узнаётся по коду и устройству
        person = used_by
    else:
        try:
            person = _uid(uid)
        except TeamError:
            return None
    if person != used_by:
        return None
    first = conn.execute("SELECT detail->>'token' FROM access_log WHERE action IN ('join', 'join_device') "
                         "AND detail->>'invitation' = %s AND detail->>'device' = %s ORDER BY id DESC LIMIT 1",
                         (str(invitation), device)).fetchone()
    if first is None or first[0] is None:
        return None
    if conn.execute("SELECT 1 FROM access_token WHERE id = %s AND last_used_at IS NULL AND revoked_at IS NULL",
                    (first[0],)).fetchone() is None:
        return None
    held = conn.execute("SELECT m.role, p.name, p.agent FROM member m JOIN person p ON p.uid = m.person "
                        "WHERE m.person = %s AND m.removed_at IS NULL", (person,)).fetchone()
    return (first[0], held) if held is not None else None


def _join_new(conn, invitation, role: str, name, uid, device: str, invited_by, reserved: frozenset[str],
              signed: dict | None = None) -> dict:
    """Обычное приглашение («Доступ», «Состояния uid»): uid не прислан (браузер) — сервер выдаёт новый; не знает —
    новый участник; автор, человек сервера, исключённый — только если приглашение его впускает (_admits): автор и
    человек сервера становятся участником под своим uid (агент — свободный, не агент службы), исключённый
    возвращается той же строкой member с ролью приглашения; иначе и участнику — 409 identity_taken, код цел.
    signed — вход подписан id, который здесь принят у этого uid (_signed)."""
    name = _name(name)
    # an invitation made by «Принять» on a request: the member gets the name the administrator accepted, not the one
    # the joining amemo sends (its Profile name, asks-pair-1)
    accepted = conn.execute("SELECT a.name, a.person_id FROM invitation i JOIN access_ask a ON a.id = i.ask "
                            "WHERE i.id = %s", (invitation,)).fetchone()
    if accepted is not None and accepted[0]:
        name = _name(accepted[0])
    # администратор принял подписанную заявку: кодом входит только тот, кто подпишет вход тем же id, а не всякий, кто
    # знает код и uid
    if accepted is not None and accepted[1] is not None and accepted[1] != (signed or {}).get("id"):
        from . import key_join
        raise key_join._invalid("the request was signed by an id: the join must be signed by the same one",
                                reason="other_id")
    # приглашение для uid (author, или detail.person до 0062) берёт только этот uid: браузер без uid и чужой uid —
    # identity_mismatch, код цел; иначе его держатель вошёл бы под новым uid и сжёг приглашение автора
    bound = conn.execute("SELECT author FROM invitation WHERE id = %s", (invitation,)).fetchone()[0]
    if bound is None and invited_by is None:
        bound = _bound_person(conn, invitation)
    if bound is not None and (uid in (None, "") or _uid(uid) != bound):
        raise TeamError("this invitation is for another person: join from the amemo that has their id",
                        code="identity_mismatch")
    if uid in (None, ""):
        person, known = uuid7(), "unknown"          # человек пришёл без идентификатора (браузер): выдаёт сервер
    else:
        person = _uid(uid)
        conn.execute("SELECT 1 FROM person WHERE uid = %s FOR UPDATE", (person,))
        known = uid_state(conn, person)
    if known == "member":
        raise _taken(person, "member")
    if known != "unknown" and not _admits(conn, invitation, invited_by, person, removed=known == "removed",
                                          signed=signed is not None):
        raise _taken(person, "known")
    if known == "removed":                            # «Вернуть»: та же строка member, роль приглашения
        before = conn.execute("SELECT p.name, p.agent FROM person p WHERE p.uid = %s", (person,)).fetchone()
        conn.execute("UPDATE member SET removed_at = NULL, removed_by = NULL, role = %s WHERE person = %s",
                     (role, person))
        conn.execute("UPDATE person SET name = %s WHERE uid = %s", (name, person))
        token, tid = _issue(conn, person, device)
        return {"token": token, "token_id": str(tid), "readmitted": {"role": role, "name_before": before[0]},
                "member": {"uid": str(person), "name": name, "agent": before[1], "role": role}}
    authored = before = None
    if known == "unknown":
        agent = _free_agent(conn, name, reserved)
        conn.execute("INSERT INTO agent (id) VALUES (%s)", (agent,))
        conn.execute("INSERT INTO person (uid, name, agent) VALUES (%s, %s, %s)", (person, name, agent))
    else:                                             # записи сохраняют автора: строка человека та же
        before, agent = conn.execute("SELECT name, agent FROM person WHERE uid = %s", (person,)).fetchone()
        authored = _authored(conn, person)
        if agent is None or agent in reserved:        # автор без агента; агент службы участнику не достаётся
            agent = _free_agent(conn, name, reserved)
            conn.execute("INSERT INTO agent (id) VALUES (%s)", (agent,))
        conn.execute("UPDATE person SET name = %s, agent = %s WHERE uid = %s", (name, agent, person))
    conn.execute("INSERT INTO member (person, role, invited_by) VALUES (%s, %s, %s)", (person, role, invited_by))
    from . import news
    news.first_mark(conn, person)
    token, tid = _issue(conn, person, device)
    return {"token": token, "token_id": str(tid), "as_author": authored, "as_author_name": before,
            "member": {"uid": str(person), "name": name, "agent": agent, "role": role}}


def uid_state(conn: psycopg.Connection, uid) -> str:
    """Что сервер знает об uid («Доступ», «Состояния uid»), только по person и member: unknown — не знает; author —
    только автор записей (person без агента, member нет); service — человек сервера (агент есть, member нет);
    removed — исключённый участник; member — действующий участник."""
    person = _uid(uid)
    row = conn.execute("SELECT p.agent, m.person IS NOT NULL, m.removed_at IS NOT NULL FROM person p "
                       "LEFT JOIN member m ON m.person = p.uid WHERE p.uid = %s", (person,)).fetchone()
    if row is None:
        return "unknown"
    if row[1]:
        return "removed" if row[2] else "member"
    return "service" if row[0] is not None else "author"


def _authored(conn, person: uuid.UUID) -> int:
    """Сколько записей у uid: автор переноса (отчёт импорта) и автор ревизий (changeset)."""
    from . import authorship                         # автор переноса — в отчёте импорта, автор обмена — в changeset

    # каждый отчёт импорта разворачивается один раз (а не на каждую запись): тысячи записей — доли секунды
    return conn.execute(
        "SELECT count(*) FROM (SELECT e.key FROM changeset c, jsonb_each_text(c.check_report->'author_persons') e "
        f"WHERE c.report_format = '{authorship.IMPORT_REPORT}' AND e.value = %(t)s UNION "
        "SELECT 'atm:' || r.atom_id FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
        "WHERE c.person = %(p)s) x", {"p": person, "t": str(person)}).fetchone()[0]


def _taken(person, reason: str) -> TeamError:
    """409 identity_taken: reason member — участник (своё amemo пробует вход по ключу); known — автор, исключённый
    или человек сервера, которого это приглашение не впускает. Числа записей и прежнего имени в отказе нет."""
    then = ("another computer of a member joins with a device invitation" if reason == "member" else
            "an administrator makes an invitation for this id (Who) or readmits a removed member")
    e = TeamError(f"the id {person} is already known in this crystal: {then} (docs/team-server.md, Invitations)",
                  code="identity_taken", extra={"reason": reason})
    e.person = person                                 # not in the answer: join() turns the refusal into a request
    return e


def _admits(conn, invitation, created_by, person: uuid.UUID, *, removed: bool = False, signed: bool = False) -> bool:
    """Впускает ли обычное приглашение uid, который сервер знает: author приглашения — этот uid; для автора и
    человека сервера ещё приглашение, привязанное до 0062 (detail.person строки invite), и приглашение командной
    строки, пока действующих участников нет (первый администратор после переноса своих записей). signed — вход
    подписан id, который здесь принят у этого uid: автора и человека сервера впускает любое обычное приглашение,
    исключённого — только приглашение администратора (или командной строки), сделанное после исключения. Приглашение
    из заявки впускает известный uid, только когда администратор ответил о нём (author)."""
    row = conn.execute("SELECT author, ask FROM invitation WHERE id = %s", (invitation,)).fetchone()
    if row and row[0] == person:
        return True
    signed = signed and row is not None and row[1] is None
    if removed:
        return signed and (created_by is None or _member_role(conn, created_by) == "admin") and conn.execute(
            "SELECT 1 FROM invitation i JOIN member m ON m.person = %s WHERE i.id = %s AND i.created_at > m.removed_at",
            (person, invitation)).fetchone() is not None
    if signed:
        return True
    if created_by is None and _bound_person(conn, invitation) == person:
        return True
    return created_by is None and conn.execute(
        "SELECT 1 FROM member WHERE removed_at IS NULL LIMIT 1").fetchone() is None


def owner(conn: psycopg.Connection):
    """Владелец кристалла сервера (crystal_about.owner, «Кристаллы»); таблицы ещё нет — None, и отказа owner нет."""
    if conn.execute("SELECT to_regclass('crystal_about')").fetchone()[0] is None:
        return None
    main = crystals.main_id(conn)
    row = conn.execute("SELECT owner FROM crystal_about WHERE crystal = %s", (main,)).fetchone() if main else None
    return row[0] if row else None


# --- вход по токену ---

def authenticate(conn: psycopg.Connection, token) -> Principal | None:
    """Участник по токену: токен не отозван, участник не исключён; иначе None. Сверка — по хэшу, без раннего
    выхода на сравнении. last_used_at отмечается не чаще LAST_USED_EVERY."""
    wanted = digest(token)
    row = conn.execute(
        "SELECT t.id, t.hash, t.last_used_at IS NULL OR t.last_used_at < now() - %s, m.person, m.role, p.agent, "
        "p.name, t.agent FROM access_token t JOIN member m ON m.person = t.person JOIN person p ON p.uid = m.person "
        "WHERE t.hash = %s AND t.revoked_at IS NULL AND m.removed_at IS NULL",
        (LAST_USED_EVERY, wanted)).fetchone()
    if row is None or not hmac.compare_digest(row[1], wanted) or row[5] is None:
        return None
    if row[2]:
        conn.execute("UPDATE access_token SET last_used_at = now() WHERE id = %s", (row[0],))
    return Principal(token_id=row[0], person=row[3], agent=row[5], name=row[6], role=row[4], agent_token=row[7])


# --- участники ---

def members(conn: psycopg.Connection, *, viewer: uuid.UUID | None = None) -> dict:
    """Участники (и исключённые) с числом действующих токенов; as_author — сколько записей было у человека, когда он
    вошёл под uid, известным серверу только как автор (иначе None), as_author_name — имя, с которым эти записи
    пришли (его заменило имя вошедшего). viewer — участник, не администратор: он сам и приглашённые им.
    invited_by_name — имя пригласившего («приглашение: Борис»). id — принятый сервером id человека: перед подписью
    смены владельца его сверяют с тем, что известен своему amemo (api.crystal_owner_to)."""
    _require(conn)
    where = "WHERE m.person = %(v)s OR m.invited_by = %(v)s" if viewer is not None else ""
    rows = conn.execute(
        "SELECT m.person, p.name, p.agent, m.role, m.joined_at, m.invited_by, m.removed_at, m.removed_by, "
        "(SELECT count(*) FROM access_token t WHERE t.person = m.person AND t.revoked_at IS NULL), "
        "(SELECT (l.detail->>'as_author')::int FROM access_log l WHERE l.action = 'join' AND l.person = m.person "
        "AND l.detail ? 'as_author' ORDER BY l.id LIMIT 1), "
        "(SELECT l.detail->>'as_author_name' FROM access_log l WHERE l.action = 'join' AND l.person = m.person "
        "AND l.detail ? 'as_author' ORDER BY l.id LIMIT 1), "
        "(SELECT q.name FROM person q WHERE q.uid = m.invited_by), "
        "(SELECT k.id FROM person_key k WHERE k.person = m.person AND k.crystal = %(c)s AND k.state = 'bound') "
        f"FROM member m JOIN person p ON p.uid = m.person {where} ORDER BY m.joined_at, m.person",
        {"v": viewer, "c": crystals.main_id(conn)}).fetchall()
    return {"members": [{"uid": str(r[0]), "name": r[1], "agent": r[2], "role": r[3], "joined_at": r[4].isoformat(),
                         "invited_by": str(r[5]) if r[5] else None,
                         "removed_at": r[6].isoformat() if r[6] else None,
                         "removed_by": str(r[7]) if r[7] else None, "tokens": r[8], "as_author": r[9],
                         "as_author_name": r[10], "invited_by_name": r[11], "id": r[12]} for r in rows]}


def member(conn: psycopg.Connection, uid) -> dict:
    person = _uid(uid)
    found = [m for m in members(conn)["members"] if m["uid"] == str(person)]
    if not found:
        raise TeamError(f"no member {person}", code="not_found")
    return found[0]


def _active(conn, person: uuid.UUID) -> str:
    row = conn.execute("SELECT role FROM member WHERE person = %s AND removed_at IS NULL FOR UPDATE",
                       (person,)).fetchone()
    if row is None:
        raise TeamError(f"no member {person}", code="not_found")
    return row[0]


def _other_admins(conn, person: uuid.UUID) -> int:
    return conn.execute("SELECT count(*) FROM member WHERE role = 'admin' AND removed_at IS NULL AND person <> %s",
                        (person,)).fetchone()[0]


def set_role(conn: psycopg.Connection, uid, role, *, actor: uuid.UUID | None, address: str | None = None,
             token: uuid.UUID | None = None) -> dict:
    """Новая роль участника; последнего администратора не понизить (last_admin)."""
    db.require_autocommit(conn)
    person, role = _uid(uid), _role(role)
    with conn.transaction():
        _require(conn)
        _lock(conn)
        _still(conn, actor, token, admin=True)
        before = _active(conn, person)
        if role != "admin" and owner(conn) == person:
            raise TeamError("the owner of the crystal cannot be demoted: make someone else the owner first",
                            code="owner")
        if before == "admin" and role != "admin" and _other_admins(conn, person) == 0:
            raise TeamError("the last administrator cannot be demoted: make another member an administrator first",
                            code="last_admin")
        conn.execute("UPDATE member SET role = %s WHERE person = %s", (role, person))
        expired = _expire_issued(conn, person, keep_own_devices=True) if before == "admin" and role != "admin" else 0
        _log(conn, "role_change", actor=actor, person=person, address=address,
             detail={"from": before, "to": role, "invitations_expired": expired})
    return member(conn, person)


def chain(conn: psycopg.Connection, uid) -> list[dict]:
    """«Вошли за 7 дней»: кто вошёл через этого человека и дальше по цепочке (member.invited_by) не раньше
    limits.CHAIN_DAYS дней назад; администраторы не входят, и дальше них цепочка не идёт. Вошедшие раньше не берутся,
    но цепочка через них идёт: их приглашённые за 7 дней — тоже. Через уже исключённых она тоже идёт (их самих в
    ответе нет)."""
    person = _uid(uid)
    rows = conn.execute(
        "WITH RECURSIVE down AS ("
        " SELECT m.person, m.joined_at, m.removed_at FROM member m WHERE m.invited_by = %(p)s AND m.role <> 'admin' "
        " AND m.person <> %(p)s"
        " UNION SELECT m.person, m.joined_at, m.removed_at FROM member m JOIN down d ON m.invited_by = d.person "
        " WHERE m.role <> 'admin' AND m.person <> %(p)s) "
        "SELECT d.person, p.name FROM down d JOIN person p ON p.uid = d.person "
        "WHERE d.joined_at > now() - %(days)s AND d.removed_at IS NULL ORDER BY d.joined_at, d.person",
        {"p": person, "days": timedelta(days=limits.CHAIN_DAYS)}).fetchall()
    return [{"uid": str(r[0]), "name": r[1]} for r in rows]


def _remove_one(conn, person: uuid.UUID, *, actor, address, by: uuid.UUID | None = None) -> None:
    role = _active(conn, person)
    if owner(conn) == person:
        raise TeamError("the owner of the crystal cannot be removed: make someone else the owner first", code="owner")
    if role == "admin" and _other_admins(conn, person) == 0:
        raise TeamError("the last administrator cannot be removed: make another member an administrator first",
                        code="last_admin")
    conn.execute("UPDATE member SET removed_at = now(), removed_by = %s WHERE person = %s", (actor, person))
    revoked = conn.execute("UPDATE access_token SET revoked_at = now(), revoked_by = %s "
                           "WHERE person = %s AND revoked_at IS NULL", (actor, person)).rowcount
    # всякий неиспользованный код, что впустил бы этот uid (устройства, приглашения автора), чей бы он ни был:
    # вернуть исключённого может только «Вернуть», сделанное после исключения
    conn.execute("DELETE FROM invitation WHERE (member = %(p)s OR author = %(p)s) AND used_at IS NULL", {"p": person})
    expired = _expire_issued(conn, person, keep_own_devices=False)
    from . import people                              # визитка и полка исключённого — в той же транзакции
    people.left(conn, person)
    detail = {"role": role, "tokens_revoked": revoked, "invitations_expired": expired}
    if by is not None:                                # вместе с тем, через кого вошёл («Вошли за 7 дней»)
        detail["chain_of"] = str(by)
    _log(conn, "member_remove", actor=actor, person=person, address=address, detail=detail)


def remove(conn: psycopg.Connection, uid, *, actor: uuid.UUID | None, address: str | None = None,
           with_chain: bool = False, token: uuid.UUID | None = None) -> dict:
    """Исключить участника: его токены отзываются, ждущие приглашения его устройств удаляются, записи остаются.
    Последнего администратора не исключить (last_admin), владельца — тоже (owner). with_chain — вместе с вошедшими
    через него за 7 дней (chain), одной транзакцией; ответ получает chain — их uid."""
    db.require_autocommit(conn)
    person = _uid(uid)
    with conn.transaction():
        _require(conn)
        _lock(conn)
        _still(conn, actor, token, admin=True)
        taken = chain(conn, person) if with_chain else []
        _remove_one(conn, person, actor=actor, address=address)
        for other in taken:
            _remove_one(conn, uuid.UUID(other["uid"]), actor=actor, address=address, by=person)
    out = member(conn, person)
    if with_chain:
        out["chain"] = [m["uid"] for m in taken]
    return out


def authors(conn: psycopg.Connection) -> dict:
    """Авторы без участия («Кто» в окне приглашения): uid, которые сервер знает как авторов записей или как людей
    сервера, но не участники; с числом записей, больше записей — выше, не больше AUTHORS_MAX."""
    from . import authorship

    _require(conn)
    # одним запросом, как _authored: автор переноса (отчёт импорта) и автор ревизий (changeset)
    rows = conn.execute(
        "SELECT p.uid, p.name, count(*) FROM (SELECT e.value AS person, e.key AS rec FROM changeset c, "
        "jsonb_each_text(c.check_report->'author_persons') e "
        f"WHERE c.report_format = '{authorship.IMPORT_REPORT}' UNION "
        "SELECT c.person::text, 'atm:' || r.atom_id FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
        "WHERE c.person IS NOT NULL) x JOIN person p ON p.uid::text = x.person "
        "WHERE NOT EXISTS (SELECT 1 FROM member m WHERE m.person = p.uid) "
        "GROUP BY p.uid, p.name ORDER BY count(*) DESC, p.name, p.uid LIMIT %s", (AUTHORS_MAX,)).fetchall()
    return {"authors": [{"uid": str(uid), "name": name, "records": n} for uid, name, n in rows]}


def set_name(conn: psycopg.Connection, person: uuid.UUID, name, *, address: str | None = None) -> dict:
    """Новое имя участника на сервере (PUT /api/v1/team/me): правило names.plain, не чаще NAME_CHANGES раз в сутки,
    журнал name_change. Изменение строки person доходит до копий обычным обменом. То же имя — ничего не меняется."""
    db.require_autocommit(conn)
    text = unicodedata.normalize("NFC", name).strip() if isinstance(name, str) else ""
    _plain(text)
    if not text or len(text) > identity.NAME_MAX:
        raise TeamError(f"the name: 1 to {identity.NAME_MAX} characters are required", code="bad_request")
    with conn.transaction():
        _require(conn)
        role = _active(conn, person)
        before = conn.execute("SELECT name FROM person WHERE uid = %s FOR UPDATE", (person,)).fetchone()[0]
        if before != text:
            done = conn.execute("SELECT count(*) FROM access_log WHERE action = 'name_change' AND person = %s "
                                "AND at > now() - interval '1 day'", (person,)).fetchone()[0]
            if done >= NAME_CHANGES:
                raise TeamError(f"the name changes at most {NAME_CHANGES} times a day: try tomorrow",
                                code="too_many")
            conn.execute("UPDATE person SET name = %s WHERE uid = %s", (text, person))
            _log(conn, "name_change", actor=person, person=person, address=address,
                 detail={"from": before, "to": text})
    return {"uid": str(person), "name": text, "role": role}


# --- токены устройств ---

TOKEN_COLUMNS = ("t.id, t.person, t.device, t.created_at, t.last_used_at, t.revoked_at, "
                 "(SELECT i.by_token FROM invitation i WHERE i.id = t.invitation), t.key, t.agent, t.closed")


def _token_view(row) -> dict:
    tid, person, device, created_at, last_used_at, revoked_at, via, key, agent, closed = row
    return {"id": str(tid), "person": str(person), "device": device, "created_at": created_at.isoformat(),
            "last_used_at": last_used_at.isoformat() if last_used_at else None,
            "revoked_at": revoked_at.isoformat() if revoked_at else None,
            "via": str(via) if via else None, "key": key, "agent": agent, "closed": closed}


def tokens(conn: psycopg.Connection, *, person=None, current=None) -> dict:
    """Токены устройств (одного человека или все) и ждущие приглашения устройств: участник видит и те, что для него
    создал администратор. via — токен, от которого пошёл этот (создал приглашение, по которому вошли); current —
    токен, которым спросили: у него current true («Выйти» закрывает его, окно «Отозвать» его не предлагает)."""
    _require(conn)
    where, params = ("WHERE t.person = %s", (_uid(person),)) if person is not None else ("", ())
    rows = conn.execute(f"SELECT {TOKEN_COLUMNS} FROM access_token t {where} "
                        "ORDER BY t.created_at DESC, t.id DESC", params).fetchall()
    where = "AND member = %s" if person is not None else ""
    pending = conn.execute(f"SELECT {INVITATION_COLUMNS} FROM invitation WHERE member IS NOT NULL "
                           f"AND used_at IS NULL AND expires_at > now() {where} ORDER BY created_at DESC",
                           params).fetchall()
    return {"tokens": [{**_token_view(r), "current": current is not None and r[0] == current} for r in rows],
            "device_invitations": [_invitation_view(r) for r in pending]}


def token_owner(conn: psycopg.Connection, token_id) -> uuid.UUID:
    """Чей токен (uid человека); нет такого — not_found."""
    row = conn.execute("SELECT person FROM access_token WHERE id = %s", (_uid(token_id, "token"),)).fetchone()
    if row is None:
        raise TeamError(f"no token {token_id}", code="not_found")
    return row[0]


def revoke_tokens(conn: psycopg.Connection, token_ids, *, actor: uuid.UUID | None, actor_token: uuid.UUID | None = None,
                  address: str | None = None) -> dict:
    """Отозвать названные токены одним запросом («Доступ», «Токены»): closed — отозван другим токеном или
    администратором (вход по ключу его не вернёт); неиспользованные приглашения, созданные этими токенами, удаляются.
    Приглашения своих устройств, созданные до обновления (by_token пуст), удаляются все, когда токен человека отзывает
    другой (fix-3). Кто вправе — решает вызывающий (access.may_revoke для каждого владельца)."""
    if not isinstance(token_ids, list) or not token_ids or len(token_ids) > 200:
        raise TeamError("tokens: a list of 1 to 200 token ids is required", code="bad_request")
    ids = list(dict.fromkeys(_uid(t, "token") for t in token_ids))
    db.require_autocommit(conn)
    with conn.transaction():
        _require(conn)
        _lock(conn)                           # то же, что у приглашений и токенов: ничего не проскочит между ними
        found = {r[0]: r[1] for r in conn.execute("SELECT id, person FROM access_token WHERE id = ANY(%s)",
                                                 (ids,)).fetchall()}
        missing = [str(t) for t in ids if t not in found]
        if missing:
            raise TeamError(f"no token {missing[0]}", code="not_found")
        _still(conn, actor, actor_token, admin=any(p != actor for p in found.values()))
        # без своего токена (оператор сервера, вызов из кода) каждый отозванный — closed
        revoked = conn.execute(
            "UPDATE access_token SET revoked_at = now(), revoked_by = %s, closed = (id IS DISTINCT FROM %s::uuid) "
            "WHERE id = ANY(%s) AND revoked_at IS NULL RETURNING id, person, closed",
            (actor, actor_token, ids)).fetchall()
        deleted = _drop_issued(conn, ids, {p for _, p, closed in revoked if closed})
        for tid, person, closed in revoked:
            _log(conn, "token_revoke", actor=actor, person=person, address=address,
                 detail={"token": str(tid), "closed": closed})
        rows = conn.execute(f"SELECT {TOKEN_COLUMNS} FROM access_token t WHERE t.id = ANY(%s) "
                            "ORDER BY t.created_at, t.id", (ids,)).fetchall()
    return {"tokens": [_token_view(r) for r in rows], "invitations_deleted": deleted}


def revoke_token(conn: psycopg.Connection, token_id, *, actor: uuid.UUID | None, address: str | None = None,
                 actor_token: uuid.UUID | None = None) -> dict:
    """Отозвать один токен (DELETE /team/tokens/{id}): то же, что revoke_tokens; уже отозванный — как есть."""
    return revoke_tokens(conn, [str(_uid(token_id, "token"))], actor=actor, actor_token=actor_token,
                         address=address)["tokens"][0]


def agent_token(conn: psycopg.Connection, person: uuid.UUID, name, *, token: uuid.UUID | None,
                address: str | None = None) -> dict:
    """«Токен для агента»: отдельный токен агента человека (access_token.agent), один раз в ответе; не больше
    limits.AGENT_TOKENS действующих. Записывается как вход по приглашению своего устройства, созданному и
    использованному в этом же запросе: via у него — токен, которым его взяли; окно «Отозвать» предлагает его вместе
    с тем токеном (сервер сам по via ничего не закрывает)."""
    label = _name(name)
    if len(label) > 60:
        raise TeamError("name: at most 60 characters", code="too_long")
    db.require_autocommit(conn)
    with conn.transaction():
        _require(conn)
        _lock(conn)
        _still(conn, None, token)
        _active(conn, person)
        held = conn.execute("SELECT count(*) FROM access_token WHERE person = %s AND agent AND revoked_at IS NULL",
                            (person,)).fetchone()[0]
        if held >= limits.AGENT_TOKENS:
            raise TeamError(f"you have {held} tokens for agents: revoke one first", code="too_many")
        made = _invite(conn, role=None, member=person, expires=timedelta(minutes=1), actor=person, by_token=token)
        secret, tid = _issue(conn, person, f"Agent · {label}", agent=True)
        conn.execute("UPDATE invitation SET used_at = now(), used_by = %s WHERE id = %s", (person, made["id"]))
        conn.execute("UPDATE access_token SET invitation = %s WHERE id = %s", (made["id"], tid))
        _log(conn, "token_agent", actor=person, person=person, address=address,
             detail={"token": str(tid), "name": label, "invitation": made["id"]})
    return {"token": secret, "token_id": str(tid), "name": label, "device": f"Agent · {label}"}


# --- журнал доступа ---

def access_log(conn: psycopg.Connection, *, limit=None, before=None) -> dict:
    """Журнал доступа, новые первыми; before — id строки, с которой продолжить."""
    _require(conn)
    try:
        limit = LOG_LIMIT if limit in (None, "") else int(limit)
        before = None if before in (None, "") else int(before)
    except (TypeError, ValueError):
        raise TeamError("limit and before are integers", code="bad_request") from None
    if not 1 <= limit <= 1000:
        raise TeamError("limit: from 1 to 1000", code="bad_request")
    rows = conn.execute("SELECT id, at, action, actor, person, address, detail FROM access_log "
                        "WHERE %s::bigint IS NULL OR id < %s ORDER BY id DESC LIMIT %s",
                        (before, before, limit)).fetchall()
    return {"entries": [{"id": r[0], "at": r[1].isoformat(), "action": r[2], "actor": str(r[3]) if r[3] else None,
                         "person": str(r[4]) if r[4] else None, "address": r[5], "detail": r[6]} for r in rows]}


def claim_model(conn: psycopg.Connection, person: uuid.UUID, agent: str) -> uuid.UUID:
    """Чьё явное имя модели agent: первый участник, который им воспользовался, — и есть владелец (member_model).
    Возвращает uid владельца; не совпал с person — имя занято другим участником."""
    with conn.transaction():
        conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (agent,))
        conn.execute("INSERT INTO member_model (agent, person) VALUES (%s, %s) ON CONFLICT (agent) DO NOTHING",
                     (agent, person))
        return conn.execute("SELECT person FROM member_model WHERE agent = %s", (agent,)).fetchone()[0]


def owns_model(conn: psycopg.Connection, person: uuid.UUID, agent: str) -> bool:
    """Пользовался ли участник именем модели agent (member_model)."""
    return conn.execute("SELECT 1 FROM member_model WHERE agent = %s AND person = %s", (agent, person)
                        ).fetchone() is not None


REFUSALS = ("sign_in_refused", "join_refused")
REFUSAL_DAYS = 30             # строки отказов старше — удаляются
REFUSAL_KEEP = 20_000         # и не больше стольких последних строк отказов


def prune_refusals(conn: psycopg.Connection, *, days: int = REFUSAL_DAYS, keep: int = REFUSAL_KEEP) -> int:
    """Удалить строки отказов старше days дней и сверх keep последних. Строки входов, приглашений, ролей,
    исключений и токенов не удаляются никогда (их охраняет триггер журнала, миграция 0034)."""
    if conn.execute("SELECT to_regclass('access_log')").fetchone()[0] is None:
        return 0
    with conn.transaction():
        return conn.execute(
            "DELETE FROM access_log WHERE action = ANY(%(r)s) AND (at < now() - make_interval(days => %(d)s) OR id < "
            "coalesce((SELECT id FROM access_log WHERE action = ANY(%(r)s) ORDER BY id DESC OFFSET %(k)s LIMIT 1), 0))",
            {"r": list(REFUSALS), "d": days, "k": max(keep - 1, 0)}).rowcount


def owner_clash(conn: psycopg.Connection, agent: str) -> bool:
    """Агент человека службы (Settings.agent) — агент участника? Тогда служба не стартует: права владельца
    локальной службы участнику не достаются."""
    if not initialised(conn):
        return False
    return conn.execute("SELECT 1 FROM member m JOIN person p ON p.uid = m.person WHERE p.agent = %s",
                        (agent,)).fetchone() is not None
