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
import secrets
import unicodedata
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

import psycopg
from psycopg.types.json import Jsonb

from . import crystals, db, identity, settings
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


class TeamError(ValueError):
    """Неверное действие с командой; code и status — для служб (problem+json), сообщение — для человека."""

    STATUS = {"not_initialised": 409, "invitation_invalid": 403, "identity_taken": 409, "identity_mismatch": 409,
              "last_admin": 409, "not_found": 404, "bad_request": 400, "forbidden": 403, "used": 409,
              "service_person": 409}

    def __init__(self, message: str, *, code: str):
        super().__init__(message)
        self.code = code
        self.status = self.STATUS.get(code, 400)


@dataclass(frozen=True)
class Principal:
    """Кто вошёл по токену: токен, человек (uid), его агент в кристалле, имя и роль."""
    token_id: uuid.UUID
    person: uuid.UUID
    agent: str
    name: str | None
    role: str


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
    if not text or len(text) > identity.NAME_MAX or not text.isprintable():
        raise TeamError(f"the name: 1 to {identity.NAME_MAX} printable characters are required", code="bad_request")
    return text


def _device(value) -> str:
    text = value.strip() if isinstance(value, str) else ""
    if not text:
        return "device"
    if len(text) > DEVICE_MAX or not text.isprintable():
        raise TeamError(f"the device name: up to {DEVICE_MAX} printable characters", code="bad_request")
    return text


def _log(conn, action: str, *, actor=None, person=None, address=None, detail=None) -> None:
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


def _invite(conn, *, role, member, expires: timedelta | None, actor) -> dict:
    code = new_code()
    span = expires or (timedelta(hours=DEVICE_HOURS) if member is not None else timedelta(days=INVITE_DAYS))
    iid = uuid7()
    row = conn.execute(
        "INSERT INTO invitation (id, hash, role, member, created_by, expires_at) "
        "VALUES (%s, %s, %s, %s, %s, now() + %s) RETURNING created_at, expires_at",
        (iid, digest(code), role, member, actor, span)).fetchone()
    return {"id": str(iid), "code": code, "role": role, "member": str(member) if member else None,
            "created_at": row[0].isoformat(), "expires_at": row[1].isoformat()}


def _service_person(person, agent: str, *, joining: bool) -> TeamError:
    """Человек, от имени которого работает служба (Settings.agent), не может стать участником: при следующем запуске
    служба откажется стартовать (service/app.py, owner_clash). Сначала другой AMEMO_AGENT и перезапуск."""
    then = ("the code is kept: an administrator of the server sets AMEMO_AGENT to another person:<name> and "
            "restarts the service, then join again") if joining else (
        "set AMEMO_AGENT of the service to another person:<name> and restart it first, then make the invitation "
        "(docs/team-server.md, First administrator)")
    return TeamError(f"the id {person} is the person this server runs as ({agent}); as a member it would stop the "
                     f"server from starting: {then}", code="service_person")


def invite(conn: psycopg.Connection, *, role=None, member=None, days=None, hours=None, actor: uuid.UUID | None = None,
           address: str | None = None, reserved: frozenset[str] = frozenset()) -> dict:
    """Новое приглашение: обычное (role) или устройства (member — uid участника). Код — в ответе один раз. Кто
    вправе — решает вызывающий (access.may_invite, CLI сервера — оператор).

    Приглашение устройства для исключённого участника возвращает его (readmit): при входе removed_at снимается,
    роль — role (по умолчанию та, что была), имя обновляется, в журнале — join_device с detail.readmitted. Его
    делает только администратор или CLI сервера; роль хранится в строке журнала приглашения (detail.readmit).

    member — человек этой базы, который не участник (личная база, ставшая сервером, — её владелец), и actor None
    (только CLI сервера): обычное приглашение с ролью role (по умолчанию admin), по которому войдёт только этот uid
    (detail.person строки invite); в ответе — person. reserved — агенты службы (Settings.agent): их человека так не
    пригласить (service_person)."""
    db.require_autocommit(conn)
    if member is None and role is None:
        raise TeamError("exactly one of role (a new person) and member (another device of a member) is required",
                        code="bad_request")
    role = _role(role) if role is not None else None
    member = _uid(member, "member") if member is not None else None
    span = _expires(days, hours)
    with conn.transaction():
        _require(conn)
        _lock(conn)
        readmit = own = None
        if member is not None:
            held = conn.execute("SELECT role, removed_at IS NOT NULL FROM member WHERE person = %s",
                                (member,)).fetchone()
            if held is None and actor is None and _own_person(conn, member):
                # человек этой базы (личная база стала сервером): строки member у него нет, приглашение устройства
                # (invitation.member ссылается на member) невозможно — обычное приглашение, привязанное к его uid
                agent = conn.execute("SELECT agent FROM person WHERE uid = %s", (member,)).fetchone()[0]
                if agent in reserved:
                    raise _service_person(member, agent, joining=False)
                own, member, role = member, None, role or "admin"
            elif held is None:
                raise TeamError(f"no member {member}", code="not_found")
            elif held[1]:                             # исключён: приглашение его вернёт
                if actor is not None and _member_role(conn, actor) != "admin":
                    raise TeamError("only an administrator readmits a removed member", code="forbidden")
                readmit = role or held[0]
            elif role is not None:
                raise TeamError(f"{member} is a member: a device invitation keeps the role; change it with role",
                                code="bad_request")
        made = _invite(conn, role=None if member is not None else role, member=member, expires=span, actor=actor)
        if member is None:
            detail = {"invitation": made["id"], "role": role}
            if own is not None:                       # только CLI сервера: человек этой базы входит под своим uid
                detail["person"] = made["person"] = str(own)
            _log(conn, "invite", actor=actor, person=own, address=address, detail=detail)
        else:
            action = "device_invite" if actor == member else "device_invite_for_member"
            detail = {"invitation": made["id"]}
            if readmit:
                detail["readmit"] = readmit
                made["readmit"] = readmit
            _log(conn, action, actor=actor, person=member, address=address, detail=detail)
    return made


def _own_person(conn, person: uuid.UUID) -> bool:
    """person — человек этой базы, который не участник: у него есть агент (личная база, ставшая сервером, — её
    владелец; identity.ensure), строки member нет. Его впускает только CLI сервера (invite с actor None): обычное
    приглашение, привязанное к его uid (detail.person строки invite в журнале). Веб этого не предлагает."""
    return conn.execute("SELECT 1 FROM person p WHERE p.uid = %s AND p.agent IS NOT NULL AND NOT EXISTS "
                        "(SELECT 1 FROM member m WHERE m.person = p.uid)", (person,)).fetchone() is not None


def _bound_person(conn, invitation) -> uuid.UUID | None:
    """uid, к которому CLI сервера привязал обычное приглашение (detail.person строки invite), или None."""
    row = conn.execute("SELECT detail->>'person' FROM access_log WHERE action = 'invite' "
                       "AND detail->>'invitation' = %s ORDER BY id DESC LIMIT 1", (str(invitation),)).fetchone()
    return uuid.UUID(row[0]) if row and row[0] else None


def _member_role(conn, person) -> str | None:
    row = conn.execute("SELECT role FROM member WHERE person = %s AND removed_at IS NULL", (person,)).fetchone()
    return row[0] if row else None


def _readmit_role(conn, invitation) -> str | None:
    """Роль, с которой приглашение устройства возвращает исключённого участника (detail.readmit), или None."""
    row = conn.execute("SELECT detail->>'readmit' FROM access_log WHERE action = 'device_invite_for_member' "
                       "AND detail->>'invitation' = %s ORDER BY id DESC LIMIT 1", (str(invitation),)).fetchone()
    return row[0] if row else None


def _invitation_view(row) -> dict:
    iid, role, member, created_by, created_at, expires_at, used_at, used_by = row
    return {"id": str(iid), "role": role, "member": str(member) if member else None,
            "created_by": str(created_by) if created_by else None, "created_at": created_at.isoformat(),
            "expires_at": expires_at.isoformat(), "used_at": used_at.isoformat() if used_at else None,
            "used_by": str(used_by) if used_by else None}


INVITATION_COLUMNS = "id, role, member, created_by, created_at, expires_at, used_at, used_by"


def invitations(conn: psycopg.Connection) -> dict:
    """Все приглашения, новые первыми; кодов и хэшей в ответе нет."""
    _require(conn)
    rows = conn.execute(f"SELECT {INVITATION_COLUMNS} FROM invitation ORDER BY created_at DESC, id DESC").fetchall()
    return {"invitations": [_invitation_view(r) for r in rows]}


def delete_invitation(conn: psycopg.Connection, invitation_id, *, actor: uuid.UUID | None,
                      address: str | None = None) -> None:
    """Удалить неиспользованное приглашение; использованное остаётся (кем принят — история)."""
    db.require_autocommit(conn)
    iid = _uid(invitation_id, "invitation")
    with conn.transaction():
        _require(conn)
        row = conn.execute("SELECT used_at FROM invitation WHERE id = %s FOR UPDATE", (iid,)).fetchone()
        if row is None:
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


def _issue(conn, person: uuid.UUID, device: str) -> tuple[str, uuid.UUID]:
    token = new_secret(TOKEN_PREFIX)
    tid = uuid7()
    conn.execute("INSERT INTO access_token (id, hash, person, device) VALUES (%s, %s, %s, %s)",
                 (tid, digest(token), person, device))
    return token, tid


def crystal(conn: psycopg.Connection) -> dict:
    """Командный кристалл сервера — основной кристалл базы: {id, name}."""
    main = crystals.main_id(conn)
    row = conn.execute("SELECT name FROM crystal WHERE id = %s", (main,)).fetchone() if main else None
    return {"id": str(main) if main else None, "name": row[0] if row else db.base_name(conn)}


def join(conn: psycopg.Connection, code, *, name=None, uid=None, device=None, address: str | None = None,
         reserved: frozenset[str] = frozenset(), log_refused: bool = True) -> dict:
    """Принять приглашение: участник (новый или тот же — у приглашения устройства) и токен этого устройства.
    Токен — в ответе один раз. Неверный, неизвестный, истёкший и использованный код — один ответ invitation_invalid
    (и строка join_refused в журнале); присланный uid, который в кристалле уже есть, — identity_taken, только при
    верном коде, и код при этом не тратится. Исключение — uid, который сервер знает только как автора перенесённых
    или полученных обменом записей (_author_only): человек становится участником под ним, записи сохраняют автора,
    в журнале — join с detail.as_author."""
    db.require_autocommit(conn)
    wanted = digest(code)
    device = _device(device)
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
            if member is not None:
                result = _join_device(conn, member, uid, device, name=name, readmit=_readmit_role(conn, iid))
            else:
                result = _join_new(conn, role, name, uid, device, created_by, reserved,
                                   own=_bound_person(conn, iid) if created_by is None else None)
            person = uuid.UUID(result["member"]["uid"])
            authored = result.pop("as_author", None)
            before = result.pop("as_author_name", None)
            readmitted = result.pop("readmitted", None)
            own = result.pop("own", None)
            conn.execute("UPDATE invitation SET used_at = now(), used_by = %s WHERE id = %s", (person, iid))
            detail = {"invitation": str(iid), "token": result["token_id"], "device": device}
            if authored is not None:                  # «вошёл как автор N перенесённых записей, раньше: Ольга»
                detail["as_author"] = authored
                detail["as_author_name"] = before
            if readmitted is not None:                # исключённый участник вернулся
                detail["readmitted"] = readmitted
            if own:                                   # человек этой базы вошёл под своим uid (CLI сервера)
                detail["own_person"] = True
            _log(conn, "join_device" if member is not None else "join", actor=person, person=person,
                 address=address, detail=detail)
    except TeamError as e:
        if e.code == "invitation_invalid" and log_refused:     # служба пишет отказы сама, сводкой (access)
            log_refusal(conn, "join_refused", address=address)
        raise
    return {**result, "crystal": crystal(conn)}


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
            return {"crystal": crystal(conn), "role": held[1][0], "device": row[2] is not None,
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
    return {"crystal": seen, "role": role, "device": member is not None,
            "expires_at": expires_at.isoformat(), "format": "amem.sync/1", "records": sample}


PREVIEW_RECORDS = 200          # record ids in the invitation preview (team.preview → amemo.remote.rebuilt)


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
    return row[0] == "admin" or (role is None and member == created_by)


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
    return {"token": token, "token_id": str(tid),
            "member": {"uid": str(person), "name": held[1], "agent": held[2], "role": held[0]}}


def _repeatable(conn, invitation, used_by, uid, device: str | None):
    """Можно ли повторить вход по использованному коду (ничего не меняет): uid тот же, что вошёл, с того же
    устройства, выданный тогда токен не отозван и ни разу не использован, участник не исключён. Да — (id того
    токена, (роль, имя, агент)), иначе None."""
    if uid in (None, "") or used_by is None or device is None:
        return None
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


def _join_new(conn, role: str, name, uid, device: str, invited_by, reserved: frozenset[str], *,
              own: uuid.UUID | None = None) -> dict:
    name = _name(name)
    authored = None                                   # человек известен только как автор: сколько его записей
    if own is not None:
        # приглашение CLI сервера для человека этой базы: входит только он, под своим uid и со своим агентом —
        # записи, которые он писал до сервера, остаются его
        if uid in (None, "") or _uid(uid) != own:
            raise TeamError("this invitation is for another person", code="identity_mismatch")
        held = conn.execute("SELECT agent FROM person WHERE uid = %s FOR UPDATE", (own,)).fetchone()
        if held is None or held[0] is None or not _own_person(conn, own):
            raise TeamError(INVALID, code="invitation_invalid")
        if held[0] in reserved:                       # код не тратится: транзакция откатывается
            raise _service_person(own, held[0], joining=True)
        conn.execute("UPDATE person SET name = %s WHERE uid = %s", (name, own))
        conn.execute("INSERT INTO member (person, role, invited_by) VALUES (%s, %s, NULL)", (own, role))
        token, tid = _issue(conn, own, device)
        return {"token": token, "token_id": str(tid), "own": True,
                "member": {"uid": str(own), "name": name, "agent": held[0], "role": role}}
    if uid not in (None, ""):
        person = _uid(uid)
        known = conn.execute("SELECT agent FROM person WHERE uid = %s FOR UPDATE", (person,)).fetchone()
        if known is not None:
            authored = _author_only(conn, person, known[0])
            if authored is None:
                raise TeamError(f"the id {person} is already taken in this crystal (a member, a removed member or "
                                "the person of this server): another device of a member joins with a device "
                                "invitation, and an administrator readmits a removed member with a device "
                                "invitation for this id (docs/team-server.md, Invitations)", code="identity_taken")
    else:
        person = uuid7()                              # человек пришёл без идентификатора (браузер): выдаёт сервер
    before = conn.execute("SELECT name FROM person WHERE uid = %s", (person,)).fetchone() if authored is not None \
        else None
    agent = _free_agent(conn, name, reserved)
    conn.execute("INSERT INTO agent (id) VALUES (%s)", (agent,))
    if authored is None:
        conn.execute("INSERT INTO person (uid, name, agent) VALUES (%s, %s, %s)", (person, name, agent))
    else:                                             # записи сохраняют автора: строка человека та же
        conn.execute("UPDATE person SET name = %s, agent = %s WHERE uid = %s", (name, agent, person))
    conn.execute("INSERT INTO member (person, role, invited_by) VALUES (%s, %s, %s)", (person, role, invited_by))
    token, tid = _issue(conn, person, device)
    return {"token": token, "token_id": str(tid), "as_author": authored, "as_author_name": before[0] if before else None,
            "member": {"uid": str(person), "name": name, "agent": agent, "role": role}}


def _author_only(conn, person: uuid.UUID, agent) -> int | None:
    """uid, который сервер знает только как автора (из переноса или обмена): у него нет своего агента, он никогда не
    был участником, у него не было токена и приглашения — число его записей; иначе None.
    Такой uid человек может занять обычным приглашением: его перенесённые записи остаются за ним."""
    if agent is not None:                             # человек этой службы (вход в приложение), не только автор
        return None
    if conn.execute("SELECT 1 FROM member WHERE person = %(p)s UNION ALL "
                    "SELECT 1 FROM invitation WHERE used_by = %(p)s OR created_by = %(p)s OR member = %(p)s UNION ALL "
                    "SELECT 1 FROM access_log WHERE person = %(p)s OR actor = %(p)s LIMIT 1",
                    {"p": person}).fetchone() is not None:
        return None
    from . import authorship                         # автор переноса — в отчёте импорта, автор обмена — в changeset

    # каждый отчёт импорта разворачивается один раз (а не на каждую запись): тысячи записей — доли секунды
    return conn.execute(
        "SELECT count(*) FROM (SELECT e.key FROM changeset c, jsonb_each_text(c.check_report->'author_persons') e "
        f"WHERE c.check_report->>'format' = '{authorship.IMPORT_REPORT}' AND e.value = %(t)s UNION "
        "SELECT 'atm:' || r.atom_id FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
        "WHERE c.person = %(p)s) x", {"p": person, "t": str(person)}).fetchone()[0]


# --- вход по токену ---

def authenticate(conn: psycopg.Connection, token) -> Principal | None:
    """Участник по токену: токен не отозван, участник не исключён; иначе None. Сверка — по хэшу, без раннего
    выхода на сравнении. last_used_at отмечается не чаще LAST_USED_EVERY."""
    wanted = digest(token)
    row = conn.execute(
        "SELECT t.id, t.hash, t.last_used_at IS NULL OR t.last_used_at < now() - %s, m.person, m.role, p.agent, "
        "p.name FROM access_token t JOIN member m ON m.person = t.person JOIN person p ON p.uid = m.person "
        "WHERE t.hash = %s AND t.revoked_at IS NULL AND m.removed_at IS NULL",
        (LAST_USED_EVERY, wanted)).fetchone()
    if row is None or not hmac.compare_digest(row[1], wanted) or row[5] is None:
        return None
    if row[2]:
        conn.execute("UPDATE access_token SET last_used_at = now() WHERE id = %s", (row[0],))
    return Principal(token_id=row[0], person=row[3], agent=row[5], name=row[6], role=row[4])


# --- участники ---

def members(conn: psycopg.Connection) -> dict:
    """Участники (и исключённые) с числом действующих токенов; as_author — сколько записей было у человека, когда он
    вошёл под uid, известным серверу только как автор (иначе None), as_author_name — имя, с которым эти записи
    пришли (его заменило имя вошедшего)."""
    _require(conn)
    rows = conn.execute(
        "SELECT m.person, p.name, p.agent, m.role, m.joined_at, m.invited_by, m.removed_at, m.removed_by, "
        "(SELECT count(*) FROM access_token t WHERE t.person = m.person AND t.revoked_at IS NULL), "
        "(SELECT (l.detail->>'as_author')::int FROM access_log l WHERE l.action = 'join' AND l.person = m.person "
        "AND l.detail ? 'as_author' ORDER BY l.id LIMIT 1), "
        "(SELECT l.detail->>'as_author_name' FROM access_log l WHERE l.action = 'join' AND l.person = m.person "
        "AND l.detail ? 'as_author' ORDER BY l.id LIMIT 1) "
        "FROM member m JOIN person p ON p.uid = m.person ORDER BY m.joined_at, m.person").fetchall()
    return {"members": [{"uid": str(r[0]), "name": r[1], "agent": r[2], "role": r[3], "joined_at": r[4].isoformat(),
                         "invited_by": str(r[5]) if r[5] else None,
                         "removed_at": r[6].isoformat() if r[6] else None,
                         "removed_by": str(r[7]) if r[7] else None, "tokens": r[8], "as_author": r[9],
                         "as_author_name": r[10]} for r in rows]}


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


def set_role(conn: psycopg.Connection, uid, role, *, actor: uuid.UUID | None, address: str | None = None) -> dict:
    """Новая роль участника; последнего администратора не понизить (last_admin)."""
    db.require_autocommit(conn)
    person, role = _uid(uid), _role(role)
    with conn.transaction():
        _require(conn)
        _lock(conn)
        before = _active(conn, person)
        if before == "admin" and role != "admin" and _other_admins(conn, person) == 0:
            raise TeamError("the last administrator cannot be demoted: make another member an administrator first",
                            code="last_admin")
        conn.execute("UPDATE member SET role = %s WHERE person = %s", (role, person))
        expired = _expire_issued(conn, person, keep_own_devices=True) if before == "admin" and role != "admin" else 0
        _log(conn, "role_change", actor=actor, person=person, address=address,
             detail={"from": before, "to": role, "invitations_expired": expired})
    return member(conn, person)


def remove(conn: psycopg.Connection, uid, *, actor: uuid.UUID | None, address: str | None = None) -> dict:
    """Исключить участника: его токены отзываются, ждущие приглашения его устройств удаляются, записи остаются.
    Последнего администратора не исключить (last_admin)."""
    db.require_autocommit(conn)
    person = _uid(uid)
    with conn.transaction():
        _require(conn)
        _lock(conn)
        role = _active(conn, person)
        if role == "admin" and _other_admins(conn, person) == 0:
            raise TeamError("the last administrator cannot be removed: make another member an administrator first",
                            code="last_admin")
        conn.execute("UPDATE member SET removed_at = now(), removed_by = %s WHERE person = %s", (actor, person))
        revoked = conn.execute("UPDATE access_token SET revoked_at = now(), revoked_by = %s "
                               "WHERE person = %s AND revoked_at IS NULL", (actor, person)).rowcount
        conn.execute("DELETE FROM invitation WHERE member = %s AND used_at IS NULL", (person,))
        expired = _expire_issued(conn, person, keep_own_devices=False)
        _log(conn, "member_remove", actor=actor, person=person, address=address,
             detail={"role": role, "tokens_revoked": revoked, "invitations_expired": expired})
    return member(conn, person)


# --- токены устройств ---

def _token_view(row) -> dict:
    tid, person, device, created_at, last_used_at, revoked_at = row
    return {"id": str(tid), "person": str(person), "device": device, "created_at": created_at.isoformat(),
            "last_used_at": last_used_at.isoformat() if last_used_at else None,
            "revoked_at": revoked_at.isoformat() if revoked_at else None}


def tokens(conn: psycopg.Connection, *, person=None) -> dict:
    """Токены устройств (одного человека или все) и ждущие приглашения устройств: участник видит и те, что для него
    создал администратор."""
    _require(conn)
    where, params = ("WHERE person = %s", (_uid(person),)) if person is not None else ("", ())
    rows = conn.execute("SELECT id, person, device, created_at, last_used_at, revoked_at FROM access_token "
                        f"{where} ORDER BY created_at DESC, id DESC", params).fetchall()
    where = "AND member = %s" if person is not None else ""
    pending = conn.execute(f"SELECT {INVITATION_COLUMNS} FROM invitation WHERE member IS NOT NULL "
                           f"AND used_at IS NULL AND expires_at > now() {where} ORDER BY created_at DESC",
                           params).fetchall()
    return {"tokens": [_token_view(r) for r in rows], "device_invitations": [_invitation_view(r) for r in pending]}


def token_owner(conn: psycopg.Connection, token_id) -> uuid.UUID:
    """Чей токен (uid человека); нет такого — not_found."""
    row = conn.execute("SELECT person FROM access_token WHERE id = %s", (_uid(token_id, "token"),)).fetchone()
    if row is None:
        raise TeamError(f"no token {token_id}", code="not_found")
    return row[0]


def revoke_token(conn: psycopg.Connection, token_id, *, actor: uuid.UUID | None, address: str | None = None) -> dict:
    """Отозвать токен; уже отозванный — как есть. Кто вправе — решает вызывающий (access.may_revoke)."""
    db.require_autocommit(conn)
    tid = _uid(token_id, "token")
    with conn.transaction():
        _require(conn)
        row = conn.execute("UPDATE access_token SET revoked_at = now(), revoked_by = %s "
                           "WHERE id = %s AND revoked_at IS NULL RETURNING person", (actor, tid)).fetchone()
        if row is not None:
            _log(conn, "token_revoke", actor=actor, person=row[0], address=address, detail={"token": str(tid)})
        found = conn.execute("SELECT id, person, device, created_at, last_used_at, revoked_at FROM access_token "
                             "WHERE id = %s", (tid,)).fetchone()
    if found is None:
        raise TeamError(f"no token {tid}", code="not_found")
    return _token_view(found)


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
