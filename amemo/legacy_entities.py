"""Тела бывших объектов в форме атома (спецификация objects-as-atoms, разд. 3.2).

Миграция 0029 переносит ревизии сущностей в atom_revision как есть (amem.entity/1). upgrade() пишет каждой записи,
у которой текущая ревизия — amem.entity/1, одну служебную ревизию с тем же содержанием в форме атома: entity_class →
kind, ent: → atm: в полях-ссылках; точный текст автора (revision_verbatim) переносится. Пишет агент
model:amemo-migration в активности вида migration; статус, папка и решение проверки не меняются, пунктов очереди нет.

Запись, у которой ревизия, ждущая проверки (pending), не старше текущей, не трогается: её решает человек.
records.decide после решения вызывает upgrade_one, и служебная ревизия пишется с того, что стало текущим.
Идемпотентно: db.prepare вызывает при каждом старте.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

import psycopg

from .ids import uuid7

MIGRATION_AGENT = "model:amemo-migration"
REASON = "0029: the object became an atom"
LEGACY_SCHEMA = "amem.entity/1"
REF_PATHS = ("about[]", "scope.project", "edition_of", "sources[].edition")
BATCH = 200


def _atm(ref):
    return f"atm:{ref[4:]}" if isinstance(ref, str) and ref.startswith("ent:") else ref


def _swap(node, parts: list[str]):
    name, each = parts[0].removesuffix("[]"), parts[0].endswith("[]")
    if not isinstance(node, dict) or node.get(name) is None:
        return node
    value, out = node[name], dict(node)
    if len(parts) == 1:
        out[name] = [_atm(v) for v in value] if each and isinstance(value, list) else _atm(value)
    elif each and isinstance(value, list):
        out[name] = [_swap(v, parts[1:]) for v in value]
    else:
        out[name] = _swap(value, parts[1:])
    return out


def as_atom_payload(payload: dict) -> dict:
    """Тело сущности (или атома со ссылками ent:) → тело атома: entity_class → kind, ent: → atm:; вход не меняется."""
    if not isinstance(payload, dict):
        return payload
    body = {k: v for k, v in payload.items() if k != "entity_class"}
    if "entity_class" in payload and "kind" not in payload:
        body["kind"] = payload["entity_class"]
    for path in REF_PATHS:
        body = _swap(body, path.split("."))
    return body


def legacy_ids(conn: psycopg.Connection) -> list[uuid.UUID]:
    """Записи с текущей ревизией amem.entity/1, кроме тех, чью ждущую проверки ревизию ещё решает человек."""
    return [r[0] for r in conn.execute(
        "SELECT c.atom_id FROM atom_current c WHERE c.schema_version = %s AND NOT EXISTS ("
        "SELECT 1 FROM atom_revision p WHERE p.atom_id = c.atom_id AND p.review_state = 'pending' AND p.n >= c.n) "
        "ORDER BY c.atom_id", (LEGACY_SCHEMA,))]


def _activity(conn) -> uuid.UUID:
    activity = uuid7()
    conn.execute("INSERT INTO activity (id, kind, label, started_at) VALUES (%s, 'migration', %s, %s)",
                 (activity, REASON, datetime.now(timezone.utc)))
    return activity


def _write(conn, record_ids, activity) -> int:
    from . import records, verbatim
    rows = conn.execute(
        "SELECT c.atom_id, c.id, c.payload FROM atom_current c WHERE c.atom_id = ANY(%s) AND c.schema_version = %s "
        "AND NOT EXISTS (SELECT 1 FROM atom_revision p WHERE p.atom_id = c.atom_id AND p.review_state = 'pending' "
        "AND p.n >= c.n) ORDER BY c.atom_id", (list(record_ids), LEGACY_SCHEMA)).fetchall()
    if rows:
        items = [records.Item("atom", as_atom_payload(verbatim.overlay(conn, "atom", rev, payload)), record_id=rid)
                 for rid, rev, payload in rows]
        records.commit(conn, items, agent=MIGRATION_AGENT, activity=activity, reason=REASON)
    return len(rows)


def upgrade(conn: psycopg.Connection) -> int:
    """Служебные ревизии всем записям с текущей ревизией amem.entity/1; число таких записей. Каждая пачка — своя
    транзакция (records.commit): сбой между пачками оставляет записи, которые подберёт следующий запуск."""
    ids = legacy_ids(conn)
    if ids:
        activity = _activity(conn)
        for start in range(0, len(ids), BATCH):
            _write(conn, ids[start:start + BATCH], activity)
    return len(ids)


def upgrade_one(conn: psycopg.Connection, record_id: uuid.UUID) -> int:
    """Служебная ревизия одной записи, если её текущая ревизия — amem.entity/1 (records.decide); 1 — записана."""
    if not legacy_ids_of(conn, [record_id]):
        return 0
    return _write(conn, [record_id], _activity(conn))


def legacy_ids_of(conn: psycopg.Connection, record_ids) -> list[uuid.UUID]:
    return [r[0] for r in conn.execute(
        "SELECT c.atom_id FROM atom_current c WHERE c.atom_id = ANY(%s) AND c.schema_version = %s AND NOT EXISTS ("
        "SELECT 1 FROM atom_revision p WHERE p.atom_id = c.atom_id AND p.review_state = 'pending' AND p.n >= c.n)",
        (list(record_ids), LEGACY_SCHEMA))]
