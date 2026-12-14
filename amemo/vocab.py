"""Словарь базы для интерфейсов: коды схемы с подписями и семья вида атома (спецификация подпроекта 4, разд. 1.2).

Семья вида (Concept.family) делит виды атомов надвое: source — знание из документа (факт, параметр, термин,
требование; в доменных пакетах — норма, формула), work — знание из работы (решение, урок, методика, вопрос,
заметка), object — именованный предмет (проект, документ, редакция, …: бывшие классы сущностей, спецификация
objects-as-atoms). По ней интерфейс группирует виды и раскрашивает граф; ни одна проверка по ней не ветвится. Вид без
family — work: вид пакета, не разметившего свои виды, не выдаётся за источник.

Как вид называет вещь (Concept.naming, спецификация 2026-12-15-amemo-duplicates-design): thing — одно название —
одна вещь, person — ещё и фамилия с совместимыми инициалами, none — записи вида с одним названием могут говорить разное
(заметки, факты, решения). Без поля — thing у семьи object, иначе none: старые словари и свои виды работают без правки.

Читается таблица concept — то, что загрузил db.load_vocab (пакеты и служебные перечни схемы).
"""
from __future__ import annotations

import psycopg

FAMILIES = ("source", "work", "object")
DEFAULT_FAMILY = "work"
NAMINGS = ("thing", "person", "none")


class VocabError(ValueError):
    """Нет такого кода в словаре."""


def family(conn: psycopg.Connection, kind: str) -> str:
    """Семья вида атома: source, work или object (вид без family — work). Нет такого вида — VocabError."""
    row = conn.execute("SELECT data->>'family' FROM concept WHERE scheme = 'kind' AND code = %s", (kind,)).fetchone()
    if row is None:
        raise VocabError(f"atom kind {kind!r}: not in the kind vocabulary")
    return row[0] or DEFAULT_FAMILY


def naming(conn: psycopg.Connection, kind: str) -> str:
    """Как вид называет вещь: thing, person или none. Нет такого вида — none: поиск дубликатов не спорит со словарём."""
    row = conn.execute("SELECT data->>'naming', data->>'family' FROM concept WHERE scheme = 'kind' AND code = %s",
                       (kind,)).fetchone()
    if row is None:
        return "none"
    if row[0] in NAMINGS:
        return row[0]
    return "thing" if row[1] == "object" else "none"


def families(conn: psycopg.Connection) -> dict[str, str]:
    """Семьи всех видов атомов одним запросом: {код вида: source | work | object}."""
    rows = conn.execute("SELECT code, data->>'family' FROM concept WHERE scheme = 'kind' ORDER BY code").fetchall()
    return {code: value or DEFAULT_FAMILY for code, value in rows}


def object_kinds(conn: psycopg.Connection) -> list[str]:
    """Коды видов семьи object — бывших классов сущностей: ими отвечают устаревшие target=entity и entity_class."""
    return [code for (code,) in conn.execute(
        "SELECT code FROM concept WHERE scheme = 'kind' AND data->>'family' = 'object' ORDER BY code")]


def entries(conn: psycopg.Connection, scheme: str) -> list[dict]:
    """Понятия схемы по коду: code, label (ru, en), definition (или None), pack — откуда понятие (имя пакета,
    schema — служебный перечень схемы, agent — добавил агент), broader (или None); у вида атома ещё family и naming,
    у величины (scheme property) — unit: единица UCUM по умолчанию из словаря или None.
    Схема без понятий — пустой список. Устаревшая схема entity_class (до 0.3.0) — виды семьи object в прежней форме."""
    if scheme == "entity_class":
        rows = conn.execute("SELECT code, data, origin FROM concept WHERE scheme = 'kind' "
                            "AND data->>'family' = 'object' ORDER BY code").fetchall()
    else:
        rows = conn.execute("SELECT code, data, origin FROM concept WHERE scheme = %s ORDER BY code",
                            (scheme,)).fetchall()
    aliases: dict[str, list] = {}
    if scheme == "kind":                 # reviewed aliases (migration 0022, amemo/enrichment.py): lookup names only
        for alias, kind, label in conn.execute("SELECT alias, kind, label FROM kind_alias WHERE retired_at IS NULL "
                                               "ORDER BY alias"):
            aliases.setdefault(kind, []).append({"code": alias, "label": label})
    out = []
    for code, data, origin in rows:
        entry = {"code": code, "label": data["label"], "definition": data.get("definition"), "pack": origin,
                 "broader": data.get("broader")}
        if scheme == "kind":
            entry["family"] = data.get("family") or DEFAULT_FAMILY
            naming_ = data.get("naming")
            entry["naming"] = naming_ if naming_ in NAMINGS else ("thing" if entry["family"] == "object" else "none")
            entry["aliases"] = aliases.get(code, [])
        elif scheme == "property":
            entry["unit"] = data.get("unit")
        out.append(entry)
    return out
