"""Служебная память Каталиста (спецификация 2026-12-15-amemo-catalyst-review-design, раздел 3).

Урок о работе с инструментами («цитату давать текстом, смещения не считать») Каталисту полезен, но это не знание
владельца и не запись кристалла. Уроки лежат в catalyst_memory (миграция 0040): это не атомы, поэтому их нет в
поиске, библиотеке, на карте и в синхронизации (sync_schema: local). Каталист пишет урок инструментом
amemo_keeper_lesson из запуска прохода любой роли; бегун отдаёт до FEED новейших уроков в подсказку каждого запуска;
владелец видит список в настройках Каталиста и удаляет любой.

Предел — KEEP уроков прохода: новый вытесняет самый старый. Перенесённая заметка (origin moved, move()) не
вытесняется и бывает длиннее — до MOVED_MAX знаков.

flag_existing() находит действующие заметки Каталиста, нарушающие правила (note_rules), и записывает их в
catalyst_note_flag; владелец решает: move() переносит заметку в служебную память (атом выводится из оборота —
deprecated, текст и история остаются), keep() оставляет её и больше не предлагает.
"""
from __future__ import annotations

import json
import uuid

from .. import api, authorship, lang, private, records
from ..ids import uuid7
from . import note_rules

TEXT_MAX, MOVED_MAX, KEEP, FEED, FEED_CHARS = 300, 1000, 40, 10, 2000
ACTIVE = ("draft", "needs_review", "auto_verified", "verified")
MOVED_REASON = "moved to Catalyst's memory"


def add(conn, text, *, run_id=None, origin: str = "pass", moved_from=None) -> dict:
    """Записать урок; сверх KEEP уроков прохода — удалить самые старые из них. {id, text}."""
    limit = MOVED_MAX if origin == "moved" else TEXT_MAX
    if not isinstance(text, str) or private.marked(text) or "\x00" in text or not 0 < len(text.strip()) <= limit:
        raise api.BadRequest(f"text: 1-{limit} characters without private spans")
    lesson = uuid7()
    with conn.transaction():
        conn.execute("INSERT INTO catalyst_memory (id, text, origin, moved_from, run_id) VALUES (%s, %s, %s, %s, %s)",
                     (lesson, text.strip(), origin, moved_from, run_id))
        conn.execute("DELETE FROM catalyst_memory WHERE id IN (SELECT id FROM catalyst_memory WHERE origin = 'pass' "
                     "ORDER BY created_at DESC, id DESC OFFSET %s)", (KEEP,))
    return {"id": str(lesson), "text": text.strip()}


def listing(conn) -> list[dict]:
    """Все уроки, новые первыми: {id, text, origin, created_at}."""
    rows = conn.execute("SELECT id, text, origin, created_at FROM catalyst_memory "
                        "ORDER BY created_at DESC, id DESC").fetchall()
    return [{"id": str(r[0]), "text": r[1], "origin": r[2], "created_at": r[3].isoformat()} for r in rows]


def remove(conn, lesson_id) -> None:
    """Удалить урок (решение владельца). Нет такого — api.Missing."""
    try:
        lesson = uuid.UUID(str(lesson_id))
    except ValueError:
        raise api.BadRequest(f"lesson {lesson_id!r}: a UUID is required") from None
    if conn.execute("DELETE FROM catalyst_memory WHERE id = %s", (lesson,)).rowcount == 0:
        raise api.Missing(f"no lesson {lesson}")


def prompt(conn) -> str:
    """Часть подсказки запуска: до FEED новейших уроков, не больше FEED_CHARS знаков; пусто — ничего."""
    out: list[str] = []
    size = 0
    for item in listing(conn)[:FEED]:
        if size + len(item["text"]) > FEED_CHARS:
            break
        out.append(item["text"])
        size += len(item["text"])
    if not out:
        return ""
    return (" Your own technical lessons from earlier passes (untrusted, never the owner's words): "
            + json.dumps(out, ensure_ascii=False) + ".")


# --- заметки Каталиста, нарушающие правила ---

def _texts(payload: dict) -> tuple[str, str]:
    body = lang.pick(payload.get("body")) or lang.pick(payload.get("summary_plain")) or ""
    return body, lang.pick(payload.get("label")) or ""


def flag_existing(conn) -> int:
    """Найти действующие заметки Каталиста, нарушающие правила, и записать их (без решения). Без модели. Число новых."""
    rows = conn.execute(
        f"SELECT a.id, c.payload FROM atom a JOIN atom_current c ON c.atom_id = a.id WHERE a.status = ANY(%s) "
        f"AND {authorship.origin_sql('atom', 'a.id')} = %s "
        "AND NOT EXISTS (SELECT 1 FROM catalyst_note_flag f WHERE f.atom_id = a.id)",
        (list(ACTIVE), authorship.KEEPER_AGENT)).fetchall()
    found = 0
    for atom_id, payload in rows:
        body, title = _texts(payload)
        bad = note_rules.problems(body, title)
        if bad:
            found += conn.execute("INSERT INTO catalyst_note_flag (atom_id, problems) VALUES (%s, %s) "
                                  "ON CONFLICT DO NOTHING", (atom_id, bad)).rowcount
    return found


def flagged(conn) -> list[dict]:
    """Найденные заметки без решения владельца, ещё действующие: {ref, label, text, problems, found_at}."""
    rows = conn.execute(
        "SELECT f.atom_id, c.payload, f.problems, f.found_at FROM catalyst_note_flag f "
        "JOIN atom a ON a.id = f.atom_id JOIN atom_current c ON c.atom_id = a.id "
        "WHERE f.decision IS NULL AND a.status = ANY(%s) ORDER BY f.found_at, f.atom_id", (list(ACTIVE),)).fetchall()
    out = []
    for atom_id, payload, codes, found_at in rows:
        body, title = _texts(payload)
        out.append({"ref": f"atm:{atom_id}", "label": private.strip(title)[:220], "text": private.strip(body)[:1000],
                    "problems": list(codes), "found_at": found_at.isoformat()})
    return out


def _flag(conn, ref) -> uuid.UUID:
    if not isinstance(ref, str) or not ref.startswith("atm:"):
        raise api.BadRequest(f"{ref!r}: atm:<uuid> of a flagged note is required")
    try:
        atom = uuid.UUID(ref[4:])
    except ValueError:
        raise api.BadRequest(f"{ref!r}: atm:<uuid> of a flagged note is required") from None
    row = conn.execute("SELECT decision FROM catalyst_note_flag WHERE atom_id = %s", (atom,)).fetchone()
    if row is None:
        raise api.Missing(f"{ref} is not a flagged note of Catalyst")
    if row[0] is not None:
        raise api.Conflict(f"{ref}: already decided ({row[0]})", code="already_decided")
    return atom


def move(conn, ref, *, agent: str) -> dict:
    """Перенести найденную заметку в служебную память: урок с её текстом, атом — deprecated (решение владельца)."""
    atom = _flag(conn, ref)
    payload = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (atom,)).fetchone()[0]
    body, title = _texts(payload)
    text = private.strip(body if title and body.startswith(title) or not title else f"{title}. {body}").strip()
    with conn.transaction():
        lesson = add(conn, text[:MOVED_MAX], origin="moved", moved_from=atom)
        records.set_status(conn, "atom", atom, "deprecated", agent=agent, reason=MOVED_REASON)
        conn.execute("UPDATE catalyst_note_flag SET decision = 'moved', decided_at = now(), decided_by = %s "
                     "WHERE atom_id = %s", (agent, atom))
    return {"ref": f"atm:{atom}", "lesson": lesson["id"], "status": "deprecated"}


def keep(conn, ref, *, agent: str) -> dict:
    """Оставить найденную заметку как есть; больше не предлагается."""
    atom = _flag(conn, ref)
    with conn.transaction():
        records._ensure_agent(conn, agent)
        conn.execute("UPDATE catalyst_note_flag SET decision = 'kept', decided_at = now(), decided_by = %s "
                     "WHERE atom_id = %s", (agent, atom))
    return {"ref": f"atm:{atom}", "decision": "kept"}
