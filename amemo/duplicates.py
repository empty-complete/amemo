"""Дубликаты записей (спецификация 2026-12-15-amemo-duplicates-design, план 2026-12-15-amemo-duplicates):
кандидаты по названию, пары во всём кристалле, автоматическое объединение явных дубликатов и решение «это разные».

Дубликат — две действующие записи одного вида и одного кристалла, вид которых называет вещь (vocab.naming), совпавшие
по признакам 1–3 (amemo/names.py). Кандидаты ищутся по таблице record_name (ключи названий текущих ревизий) одним
запросом по индексу, затем признак проверяется по телам. Командная копия (remote.crystal) не трогается: её меняет
только сервер команды.
"""
from __future__ import annotations

import uuid

import psycopg

from . import lang, names, vocab

LIVE = ("draft", "needs_review", "auto_verified", "verified")
ROWS_MAX = 500          # строк кандидатов из индекса на одно тело, не больше: частое имя не замедляет запись


def _keys(payload: dict, naming: str) -> list[str]:
    """Ключи поиска: названия целиком; у людей ещё и слова (признак 3)."""
    return sorted(k for k in names.keys(payload) if naming == "person" or k.startswith("n:"))


def candidates(conn: psycopg.Connection, payload: dict, *, crystal=None, exclude=(), of=None, limit: int = 10,
               lang_: str | None = None) -> list[dict]:
    """Действующие записи того же вида в кристалле crystal (None — основной), совпавшие с телом по признакам 1–3:
    [{ref, record_id, label, kind, rule, revision}] от сильного признака к слабому. Вид не называет вещь — [].
    exclude — id записей, которые не предлагать (сама запись, записи пачки); of — id записи, для которой ищут: пары
    с ней из distinct_pair не предлагаются."""
    kind = payload.get("kind") if isinstance(payload, dict) else None
    naming = vocab.naming(conn, kind) if isinstance(kind, str) else "none"
    if naming == "none":
        return []
    keys = _keys(payload, naming)
    if not keys:
        return []
    rows = conn.execute(
        "SELECT a.id, c.payload, c.n FROM atom a JOIN atom_current c ON c.atom_id = a.id "
        "WHERE a.id IN (SELECT k.record_id FROM record_name k WHERE k.key = ANY(%s)) "
        "AND a.kind = %s AND a.status = ANY(%s) AND a.crystal = coalesce(%s, amemo_main_crystal()) "
        "AND NOT a.id = ANY(%s::uuid[]) "
        "AND NOT EXISTS (SELECT 1 FROM distinct_pair d WHERE (d.a, d.b) = (least(a.id, %s::uuid), greatest(a.id, %s::uuid))) "
        "ORDER BY a.id LIMIT %s",
        (keys, kind, list(LIVE), crystal, [str(x) for x in exclude], of, of, ROWS_MAX)).fetchall()
    out = []
    for record_id, body, n in rows:
        rule = names.rule(payload, body, naming)
        if rule is not None:
            out.append({"ref": f"atm:{record_id}", "record_id": record_id,
                        "label": lang.pick(body.get("label"), lang_), "kind": kind, "rule": rule, "revision": n})
    out.sort(key=lambda c: (names.RULES.index(c["rule"]), str(c["record_id"])))
    return out[:limit]


def ordered(a, b) -> tuple[uuid.UUID, uuid.UUID]:
    """Пара по возрастанию id — так она лежит в distinct_pair."""
    x, y = uuid.UUID(str(a)), uuid.UUID(str(b))
    return (x, y) if x < y else (y, x)


def distinct(conn: psycopg.Connection, a, b) -> bool:
    """Пара объявлена разными вещами (агентом при записи или человеком в очереди)."""
    lo, hi = ordered(a, b)
    return conn.execute("SELECT 1 FROM distinct_pair WHERE a = %s AND b = %s", (lo, hi)).fetchone() is not None


def team_copy(conn: psycopg.Connection, crystal) -> bool:
    """Кристалл — своя копия командного: менять его может только сервер команды."""
    return conn.execute("SELECT 1 FROM remote WHERE crystal = %s", (crystal,)).fetchone() is not None
