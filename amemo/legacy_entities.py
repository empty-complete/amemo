"""Тела бывших объектов в форме атома (спецификация objects-as-atoms, разд. 3.2).

Миграция 0029 переносит ревизии сущностей в atom_revision как есть (amem.entity/1). upgrade() пишет каждой записи,
у которой текущая ревизия — amem.entity/1, одну служебную ревизию с тем же содержанием в форме атома: entity_class →
kind, ent: → atm: в полях-ссылках; точный текст автора (revision_verbatim) переносится. Пишет агент
model:amemo-migration в активности вида migration; статус, папка и решение проверки не меняются, пунктов очереди нет.

Запись, у которой ревизия, ждущая проверки (pending), не старше текущей, не трогается: её решает человек.
records.decide после решения вызывает upgrade_one, и служебная ревизия пишется с того, что стало текущим.
Идемпотентно: db.prepare вызывает при каждом старте.

Служебная ревизия меняет только форму: автор её текста — автор ревизии под ней (authorship.service_sql), а итог сверки
каждой цитаты — у последней прежней ревизии с тем же источником (QUOTE_STATE): файл, место и слова в ней те же.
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

# Итог сверки строки source s: свой, а у служебной ревизии и у ревизий над ней, записанных без сверки, — прежний.
# Столбцы QUOTE_STATE читают вместе с QUOTE_JOIN; у строки без своего итога пусты все четыре (0002, CHECK).
QUOTE_STATE = ", ".join(f"coalesce(s.{c}, was.{c}) AS {c}" for c in ("verdict", "page", "anchor", "checked_at"))
QUOTE_JOIN = (
    "LEFT JOIN LATERAL (SELECT w_s.verdict, w_s.page, w_s.anchor, w_s.checked_at FROM atom_revision w_r "
    "JOIN atom_revision w_m ON w_m.atom_id = w_r.atom_id AND w_m.n <= w_r.n "
    f"JOIN changeset w_c ON w_c.id = w_m.changeset_id AND w_c.agent = '{MIGRATION_AGENT}' "
    "JOIN atom_revision w_o ON w_o.atom_id = w_r.atom_id AND w_o.n < w_m.n "
    "JOIN source w_s ON w_s.atom_revision_id = w_o.id "
    "WHERE s.verdict IS NULL AND w_r.id = s.atom_revision_id AND w_s.verdict IS NOT NULL "
    "AND w_s.object_id = s.object_id AND w_s.object_version = s.object_version "
    "AND w_s.quote IS NOT DISTINCT FROM s.quote AND w_s.selectors IS NOT DISTINCT FROM s.selectors "
    "ORDER BY w_o.n DESC, w_s.position = s.position DESC LIMIT 1) was ON true ")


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
