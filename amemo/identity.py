"""Человек кристалла (спецификация 2026-12-13-amemo-person-identity-design): постоянный uid, имя для показа,
локальное имя person:… и человек каждого пакета изменений.

person — строка на человека: uid — UUIDv7 из amemo/ids.py, рождается в первом кристалле человека, в другой кристалл
переносится подборкой или amemo identity adopt; name — имя для показа (по умолчанию — часть агента после «person:»);
agent — как человек называется в этом кристалле (NULL — известен только по перенесённым записям). agent.id —
локальное имя, а не идентификатор: он не меняется.

changeset.person (for_changeset) — человек, который сделал изменение, или владелец, для которого его сделала модель:
- агент person:… — он сам; строка person создаётся при его первой записи, вместе со строкой agent;
- модель — владелец вызова (current), если он задан. Его ставит using(): служба на время запроса (локальная служба —
  Settings.agent; запрос по токену общей службы или ключу прогона — без владельца), /mcp и amemo mcp — на время
  вызова инструмента, CLI — на время команды;
- агенты самой программы (SERVICE_PREFIX: публикация связей, обогащение, импорт машинных связей, миграции, папки
  новой базы) и пакеты задачи-миграции — NULL, как и модель без владельца.

upgrade(conn) — часть db.prepare: строка person каждому агенту person:… без неё и changeset.person пакетам людей, где
он пуст; повторный вызов ничего не меняет. Пакеты моделей, записанные до миграции 0031, остаются без человека: кто
был владельцем на момент записи, из базы не узнать.
"""
from __future__ import annotations

import contextlib
import logging
import re
import uuid
from collections.abc import Iterable, Iterator
from contextvars import ContextVar

import psycopg

from .ids import uuid7

log = logging.getLogger(__name__)

PERSON_PREFIX = "person:"
SERVICE_PREFIX = "model:amemo-"          # агенты самой программы: их пакеты — без человека
MEMBER_MODEL = "model:member."           # программа участника без своего имени на сервере: …<имя участника>
NAME_MAX = 200                           # знаков в имени для показа
AGENT_MAX = 200                          # знаков в имени агента: длиннее копия кристалла не примет (sync._agent_row)
# имя программы на сервере: за именем — точка и имя участника; в имени сайта (oauth.agent_for) есть точка адреса
_AT_SERVER = re.compile(r"(model:cloud-.*?-[0-9a-f]{4}|model:(?!cloud-).*?)\.[a-z].*")

_owner: ContextVar[str | None] = ContextVar("amemo_owner", default=None)


class IdentityError(ValueError):
    """Неверное имя или uid (code bad_request), uid уже принадлежит другому человеку этого кристалла
    (identity_taken) или подключённый облачный кристалл знает человека под другим uid (identity_remote; crystals —
    их имена)."""

    def __init__(self, message: str, *, code: str = "bad_request", crystals: list[str] | None = None):
        super().__init__(message)
        self.code = code
        self.crystals = crystals or []


def current() -> str | None:
    """Владелец вызова (using): для него пишет модель; None — не задан."""
    return _owner.get()


@contextlib.contextmanager
def using(owner: str | None) -> Iterator[str | None]:
    """Владелец вызова на время блока: person:… — модель пишет для него; None — ни для кого."""
    if owner is not None and not owner.startswith(PERSON_PREFIX):
        raise ValueError(f"the owner {owner!r} is not person:<name>")
    token = _owner.set(owner)
    try:
        yield owner
    finally:
        _owner.reset(token)


def on_server(agent: str, member: str) -> str:
    """Имя программы на сервере команды: model:claude-code участника person:anna — model:claude-code.anna. Имена
    участников на сервере разные, поэтому и имена их программ не совпадают (захваты и проверка своего привязаны к
    имени). Агенты самой программы пишут там Каталистом участника: их собственных имён сервер не принимает."""
    from .authorship import KEEPER_AGENT

    if agent.startswith(SERVICE_PREFIX):
        agent = KEEPER_AGENT
    tail = "." + member.removeprefix(PERSON_PREFIX)
    return agent if agent.endswith(tail) else (agent + tail)[:AGENT_MAX]


def at_home(agent: str, member: str | None = None) -> str:
    """Имя программы без участника (на экране — web/src/ui/format.ts, programOf): model:claude-code.anna →
    model:claude-code; номер версии в имени (model:gpt-5.2) остаётся, имя человека — как есть. member — имя этого
    человека на сервере (sync.known_member): снимается только оно; без него участник — всё после первой точки с
    буквой, а у сайта — после первой точки за его номером (model:cloud-claude.ai-00dd)."""
    if member is not None and agent.startswith("model:"):
        return agent.removesuffix("." + member.removeprefix(PERSON_PREFIX))
    found = _AT_SERVER.fullmatch(agent)
    return found[1] if found else agent


def default_name(agent: str) -> str:
    """Имя для показа по умолчанию: person:anna → anna."""
    return agent.removeprefix(PERSON_PREFIX)


def ensure(conn: psycopg.Connection, agent: str) -> uuid.UUID:
    """uid человека agent (person:…); нет строки — она создаётся (и строка agent) с новым uid."""
    if not agent.startswith(PERSON_PREFIX):
        raise ValueError(f"{agent!r} is not person:<name>")
    conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (agent,))
    conn.execute("INSERT INTO person (uid, name, agent) VALUES (%s, %s, %s) ON CONFLICT (agent) DO NOTHING",
                 (uuid7(), default_name(agent), agent))
    return conn.execute("SELECT uid FROM person WHERE agent = %s", (agent,)).fetchone()[0]


def for_changeset(conn: psycopg.Connection, agent: str, activity=None) -> uuid.UUID | None:
    """Человек пакета агента agent в задаче activity: человек — он сам, модель — владелец вызова; агент программы,
    задача-миграция и модель без владельца — None. Строка person при нужде создаётся."""
    if agent.startswith(PERSON_PREFIX):
        return ensure(conn, agent)
    owner = current()
    if owner is None or agent.startswith(SERVICE_PREFIX):
        return None
    if activity is not None and conn.execute("SELECT kind FROM activity WHERE id = %s",
                                             (activity,)).fetchone() == ("migration",):
        return None
    return ensure(conn, owner)


def _view(uid, name) -> dict | None:
    return {"uid": str(uid), "name": name} if uid is not None else None


def find(conn: psycopg.Connection, agent: str | None) -> dict | None:
    """{uid, name} человека agent в этом кристалле или None — он здесь ещё не писал. Ничего не создаёт."""
    if not agent:
        return None
    row = conn.execute("SELECT uid, name FROM person WHERE agent = %s", (agent,)).fetchone()
    return _view(*row) if row else None


def of_changesets(conn: psycopg.Connection, ids: Iterable) -> dict[str, dict | None]:
    """Человек пакетов по id (ключ — id строкой): {uid, name} или None."""
    wanted = [str(i) for i in dict.fromkeys(ids) if i is not None]
    if not wanted:
        return {}
    rows = conn.execute("SELECT cs.id, p.uid, p.name FROM changeset cs LEFT JOIN person p ON p.uid = cs.person "
                        "WHERE cs.id = ANY(%s::uuid[])", (wanted,)).fetchall()
    return {str(cs): _view(uid, name) for cs, uid, name in rows}


def upgrade(conn: psycopg.Connection) -> None:
    """Данные до 0031 (db.prepare): строка person каждому агенту-человеку без неё и changeset.person пакетам людей,
    где он пуст. Пакеты моделей не трогаются. Повтор ничего не меняет."""
    if conn.execute("SELECT to_regclass('person')").fetchone()[0] is None:
        return                         # база до 0031 (подготовка частью миграций — тесты миграций): людей ещё нет
    with conn.transaction():
        for (agent,) in conn.execute("SELECT a.id FROM agent a WHERE starts_with(a.id, 'person:') AND NOT EXISTS "
                                     "(SELECT 1 FROM person p WHERE p.agent = a.id) ORDER BY a.id").fetchall():
            ensure(conn, agent)
        conn.execute("UPDATE changeset cs SET person = p.uid FROM person p "
                     "WHERE p.agent = cs.agent AND cs.person IS NULL")


def show(conn: psycopg.Connection, agent: str) -> dict:
    """{uid, name, agent} человека agent в этом кристалле; строки ещё нет — она создаётся (uid рождается здесь)."""
    with conn.transaction():
        uid = ensure(conn, agent)
        name = conn.execute("SELECT name FROM person WHERE uid = %s", (uid,)).fetchone()[0]
    return {"uid": str(uid), "name": name, "agent": agent}


def rename(conn: psycopg.Connection, agent: str, name, *, everywhere: bool = False) -> dict:
    """Имя для показа человека agent: непустое, без управляющих знаков, не длиннее NAME_MAX; пробелы по краям
    отбрасываются. everywhere — строка «Имя изменится везде.» была на экране: новое имя уходит на каждый
    подключённый сервер с отметкой name (meta name_sent, «Доступ», «Имя»); без него — только здесь."""
    text = name.strip() if isinstance(name, str) else ""
    if not text or len(text) > NAME_MAX:
        raise IdentityError(f"the name {name!r}: 1 to {NAME_MAX} printable characters are required")
    from . import names

    try:
        names.plain(text)                     # новое имя — по правилу «Имена»: оно уходит и на серверы
    except names.NotPlain as e:
        log.info("a name refused: %s", e)     # код знака — только в журнале; на экране «Уберите скрытый знак.»
        raise IdentityError("the name has a hidden character", code="hidden_character") from None
    if not isinstance(everywhere, bool):
        raise IdentityError("everywhere: true or false")
    with conn.transaction():
        uid = ensure(conn, agent)
        before = conn.execute("SELECT name FROM person WHERE uid = %s FOR UPDATE", (uid,)).fetchone()[0]
        conn.execute("UPDATE person SET name = %s WHERE uid = %s", (text, uid))
        if before != text:
            held = name_sent(conn)
            held["everywhere"] = everywhere
            if everywhere:                    # каждому серверу — со следующим обменом, именно это имя
                held["pending"] = {str(r): text for (r,) in conn.execute("SELECT id FROM remote")}
            _keep_name_sent(conn, held)
    return show(conn, agent)


NAME_SENT = "name_sent"


def name_sent(conn: psycopg.Connection) -> dict:
    """meta name_sent: everywhere — было ли оно у последней смены имени; pending — {id подключения: имя}, которым это
    имя ещё не ушло (то, что подтвердили строкой «Имя изменится везде.»; имя, сменённое потом без неё, остаётся
    здесь); прежний вид — список id, их имя — нынешнее (None); servers — какое имя у каждого сервера было последним
    (отправлено или взято из его состояния)."""
    row = conn.execute("SELECT value FROM meta WHERE key = %s", (NAME_SENT,)).fetchone()
    held = row[0] if row and isinstance(row[0], dict) else {}
    waiting = held.get("pending") or {}
    pending = ({str(r): n if isinstance(n, str) else None for r, n in waiting.items()} if isinstance(waiting, dict)
               else {str(r): None for r in waiting})
    return {"everywhere": bool(held.get("everywhere")), "pending": pending,
            "servers": dict(held.get("servers") or {})}


def _keep_name_sent(conn: psycopg.Connection, held: dict) -> None:
    from psycopg.types.json import Jsonb

    conn.execute("INSERT INTO meta (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE SET value = "
                 "EXCLUDED.value", (NAME_SENT, Jsonb(held)))


def server_name(conn: psycopg.Connection, remote_id, name: str | None, *, send: bool = False) -> None:
    """Запомнить имя этого человека на сервере remote_id (после входа или отправки); send — оно другое, чем имя
    Профиля, и должно уйти первым обменом (имя из поля окна, а сервер ответил своим)."""
    with conn.transaction():
        held = name_sent(conn)
        if name is not None:
            held["servers"][str(remote_id)] = name
        if send and str(remote_id) not in held["pending"]:
            mine = conn.execute("SELECT p.name FROM remote r JOIN person p ON p.uid = r.member WHERE r.id = %s",
                                (remote_id,)).fetchone()
            held["pending"][str(remote_id)] = mine[0] if mine else None
        _keep_name_sent(conn, held)


def _references(conn) -> list[tuple[str, str]]:
    """(таблица, колонка) всех внешних ключей на person (uid): changeset.person, crystal_log.person и таблицы
    сервера команды — по каталогу, чтобы новая ссылка не потерялась."""
    return [(table, column) for table, column in conn.execute(
        "SELECT c.conrelid::regclass::text, a.attname FROM pg_constraint c "
        "JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey) "
        "WHERE c.contype = 'f' AND c.confrelid = 'person'::regclass ORDER BY 1, 2").fetchall()]


def _remote_conflicts(conn, new: uuid.UUID) -> list[str]:
    """Подключённые облачные кристаллы (не отключённые), где этот человек — участник под другим uid: после adopt их
    записи пришли бы под старым uid и стали бы чужими."""
    if conn.execute("SELECT to_regclass('remote')").fetchone()[0] is None:
        return []
    rows = conn.execute("SELECT coalesce(crystal_name, name) FROM remote WHERE member IS NOT NULL AND member <> %s "
                        "AND coalesce(sync_state, '') <> 'detached' ORDER BY 1", (new,)).fetchall()
    return [r[0] for r in rows]


def may_adopt(conn: psycopg.Connection, agent: str, uid) -> None:
    """Те же отказы, что у adopt (identity_taken, identity_remote), ничего не меняя: окно приглашения устройства
    (remote.add) спрашивает до того, как код потрачен."""
    with conn.transaction():
        _may_adopt(conn, agent, uid)


def _may_adopt(conn: psycopg.Connection, agent: str, uid) -> tuple[uuid.UUID, uuid.UUID, tuple | None]:
    try:
        new = uuid.UUID(str(uid).strip())
    except ValueError:
        raise IdentityError(f"{uid!r} is not a UUID") from None
    mine = ensure(conn, agent)
    if mine == new:
        return mine, new, None
    row = conn.execute("SELECT agent FROM person WHERE uid = %s FOR UPDATE", (new,)).fetchone()
    if row is not None and row[0] is not None:
        raise IdentityError(f"the id {new} already belongs to {row[0]} in this crystal", code="identity_taken")
    remotes = _remote_conflicts(conn, new)
    if remotes:
        raise IdentityError(f"the connected cloud crystals {', '.join(remotes)} know this person under another "
                            "id: disconnect them, change the id, then connect again by a new invitation",
                            code="identity_remote", crystals=remotes)
    return mine, new, row


def adopt(conn: psycopg.Connection, agent: str, uid) -> dict:
    """uid человека agent — тот, что у него уже есть в другом кристалле; ссылки пакетов обновляются сами
    (ON UPDATE CASCADE). uid, известный здесь только по перенесённым или полученным из облачного кристалла записям
    (строка без агента), — это и есть он: все ссылки на ту строку (каждый внешний ключ на person) переходят на его
    строку, та строка уступает место, отметки «прочитано» соединяются (остаётся более поздняя). uid другого
    человека этого кристалла — IdentityError identity_taken; подключённый облачный кристалл, где он участник под
    другим uid, — identity_remote (сначала отключить его, затем подключить заново по приглашению)."""
    with conn.transaction():
        mine, new, row = _may_adopt(conn, agent, uid)
        if mine == new:
            return show(conn, agent)
        if row is not None:
            for table, column in _references(conn):
                conn.execute(f'UPDATE {table} SET "{column}" = %s WHERE "{column}" = %s', (mine, new))
            conn.execute("DELETE FROM person WHERE uid = %s", (new,))
        conn.execute("UPDATE person SET uid = %s WHERE uid = %s", (new, mine))
        _move_read_marks(conn, mine, new)
        _move_needs(conn, mine, new)
        _move_keys(conn, mine, new)
        from . import people
        people.moved(conn, mine, new)           # «Имя у меня» и решения о людях идут за uid (net-4)
    return show(conn, agent)


def _move_keys(conn, old: uuid.UUID, new: uuid.UUID) -> None:
    """Ключи человека (person_key, 0061, без внешнего ключа на person) идут за его uid; строка, которая у нового uid
    уже есть, остаётся одна. Новый uid больше не «другой», прежний — «другой» (person_was), в транзакции adopt:
    каким бы путём adopt ни позвали (окно, amemo identity adopt, POST /identity/adopt)."""
    if conn.execute("SELECT to_regclass('person_key')").fetchone()[0] is None:
        return
    conn.execute("DELETE FROM person_key o USING person_key n WHERE o.person = %s AND n.person = %s "
                 "AND o.crystal IS NOT DISTINCT FROM n.crystal AND o.id = n.id", (old, new))
    conn.execute("UPDATE person_key SET person = %s WHERE person = %s", (new, old))
    conn.execute("DELETE FROM person_was WHERE uid = %s", (new,))
    conn.execute("INSERT INTO person_was (uid, crystal) VALUES (%s, NULL) ON CONFLICT DO NOTHING", (old,))


def _move_read_marks(conn, old: uuid.UUID, new: uuid.UUID) -> None:
    """Отметки «прочитано» (read_mark, без внешнего ключа) прежнего uid — к новому; где есть обе, остаётся более
    поздняя."""
    if conn.execute("SELECT to_regclass('read_mark')").fetchone()[0] is None:
        return
    conn.execute("INSERT INTO read_mark (crystal, person, seq, at) SELECT crystal, %s, seq, at FROM read_mark "
                 "WHERE person = %s ON CONFLICT (crystal, person) DO UPDATE SET "
                 "seq = greatest(read_mark.seq, EXCLUDED.seq), "
                 "at = CASE WHEN read_mark.at IS NULL THEN EXCLUDED.at WHEN EXCLUDED.at IS NULL THEN read_mark.at "
                 "ELSE greatest(read_mark.at, EXCLUDED.at) END", (new, old))
    conn.execute("DELETE FROM read_mark WHERE person = %s", (old,))


def _move_needs(conn, old: uuid.UUID, new: uuid.UUID) -> None:
    """Отметки и ответы «Нового» (0094, без внешнего ключа) идут за uid: отложенное не спрашивается снова, ответ можно
    вернуть и после смены id."""
    if conn.execute("SELECT to_regclass('need_mark')").fetchone()[0] is None:
        return
    conn.execute("INSERT INTO need_mark (person, key, seen_at, later_until, times) "
                 "SELECT %s, key, seen_at, later_until, times FROM need_mark WHERE person = %s "
                 "ON CONFLICT (person, key) DO NOTHING", (new, old))
    conn.execute("DELETE FROM need_mark WHERE person = %s", (old,))
    conn.execute("UPDATE need_answer SET person = %s WHERE person = %s", (new, old))


def register(conn: psycopg.Connection, people: Iterable[dict | None]) -> None:
    """Люди перенесённых записей ({uid, name}): новый uid — строкой без агента; известный uid не трогается."""
    known: dict[str, str | None] = {}
    for p in people:
        if p:
            known.setdefault(str(p["uid"]), p.get("name"))
    for uid, name in sorted(known.items()):
        conn.execute("INSERT INTO person (uid, name) VALUES (%s, %s) ON CONFLICT (uid) DO NOTHING", (uid, name))
