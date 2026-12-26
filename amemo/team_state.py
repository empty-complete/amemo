"""«Кто приглашает» у подключённого кристалла («Доступ», «Кто приглашает», «Строка состояния»).

GET /sync/state сервера несёт pass_on, а администратору — team: {joined, name, asks}: номер последней строки журнала
«вошёл по приглашению не-администратора» и имя вошедшего. Каждый обмен кладёт это в meta team_state:<кристалл>, а
GET /crystals отдаёт в remote.team: приложение показывает точку «Новый участник» и помнит, какой номер видело.
Прежний сервер полей не шлёт — строки нет, точки нет.
"""
from __future__ import annotations

import psycopg
from psycopg.types.json import Jsonb


def _key(crystal) -> str:
    return f"team_state:{crystal}"


def remember(conn: psycopg.Connection, crystal, state: dict) -> None:
    """Записать pass_on и team.joined из состояния сервера; только когда изменились (обмен без новостей не пишет)."""
    if "pass_on" not in state:
        return
    team = state.get("team") if isinstance(state.get("team"), dict) else {}
    joined = team.get("joined")
    name = team.get("name")
    value = {"pass_on": state.get("pass_on") is True,
             "joined": joined if isinstance(joined, int) and not isinstance(joined, bool) else None,
             "name": name[:200] if isinstance(name, str) else None}
    asks = team.get("asks")                         # net-14: администратору — сколько заявок ждут ответа
    if isinstance(asks, int) and not isinstance(asks, bool) and asks >= 0:
        value["asks"] = asks
    ids = state.get("team_ids")                    # net-6: администратору — сколько id ждут его
    if isinstance(ids, dict) and isinstance(ids.get("waiting"), int):
        value["ids"] = {"waiting": ids["waiting"], "last": ids.get("last") if isinstance(ids.get("last"), str) else None,
                        "name": ids["name"][:200] if isinstance(ids.get("name"), str) else None}
    row = conn.execute("SELECT value FROM meta WHERE key = %s", (_key(crystal),)).fetchone()
    if row is None or row[0] != value:
        conn.execute("INSERT INTO meta (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE SET value = "
                     "EXCLUDED.value", (_key(crystal), Jsonb(value)))


def read(conn: psycopg.Connection, crystal) -> dict | None:
    """{pass_on, joined, name} последнего обмена или None (прежний сервер, обмена ещё не было)."""
    row = conn.execute("SELECT value FROM meta WHERE key = %s", (_key(crystal),)).fetchone()
    return row[0] if row else None
