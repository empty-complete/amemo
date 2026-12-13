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
import uuid
from collections.abc import Iterable, Iterator
from contextvars import ContextVar

import psycopg

from .ids import uuid7

PERSON_PREFIX = "person:"
SERVICE_PREFIX = "model:amemo-"          # агенты самой программы: их пакеты — без человека

_owner: ContextVar[str | None] = ContextVar("amemo_owner", default=None)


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
    with conn.transaction():
        for (agent,) in conn.execute("SELECT a.id FROM agent a WHERE starts_with(a.id, 'person:') AND NOT EXISTS "
                                     "(SELECT 1 FROM person p WHERE p.agent = a.id) ORDER BY a.id").fetchall():
            ensure(conn, agent)
        conn.execute("UPDATE changeset cs SET person = p.uid FROM person p "
                     "WHERE p.agent = cs.agent AND cs.person IS NULL")
