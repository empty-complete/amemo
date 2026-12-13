"""Локальные кристаллы (спецификация 2026-12-13-amemo-crystals-design): кристалл — пометка записи (atom.crystal),
а не отдельная база.

Основной кристалл — id = base_id из meta. Его создаёт миграция 0032 (у базы уже есть base_id) или ensure_main
в db.prepare (новая база: base_id рождается после миграций, а id выдаёт только amemo/ids.py). Атом, для которого
кристалл не указан, попадает в основной: значение по умолчанию колонки — SQL-функция amemo_main_crystal().
"""
from __future__ import annotations

import uuid

import psycopg

MAIN_NAME = "Основной"
NAME_MAX = 80


class CrystalError(ValueError):
    """Неверное имя или действие с кристаллом. code: invalid, exists, not_found, retired, main."""

    def __init__(self, message: str, *, code: str):
        super().__init__(message)
        self.code = code


def main_id(conn: psycopg.Connection) -> uuid.UUID | None:
    """id основного кристалла — base_id базы; None — у базы ещё нет base_id."""
    row = conn.execute("SELECT value #>> '{}' FROM meta WHERE key = 'base_id'").fetchone()
    return uuid.UUID(row[0]) if row else None


def ensure_main(conn: psycopg.Connection) -> None:
    """Основной кристалл базы, у которой base_id появился после миграции 0032 (новая база, db.prepare). Уже есть
    или база ещё до 0032 — ничего. Строки журнала нет: кристалл создал не человек."""
    if conn.execute("SELECT to_regclass('crystal')").fetchone()[0] is None:
        return
    conn.execute(
        "INSERT INTO crystal (id, name) SELECT (m.value #>> '{}')::uuid, "
        "coalesce(nullif(btrim(left(n.value #>> '{}', %(max)s)), ''), %(name)s) "
        "FROM meta m LEFT JOIN meta n ON n.key = 'base_name' WHERE m.key = 'base_id' "
        "ON CONFLICT (id) DO NOTHING", {"max": NAME_MAX, "name": MAIN_NAME})
