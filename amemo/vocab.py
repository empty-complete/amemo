"""Словарь базы для интерфейсов: коды схемы с подписями и семья вида атома (спецификация подпроекта 4, разд. 1.2).

Семья вида (Concept.family) делит виды атомов надвое: source — знание из документа (факт, параметр, термин,
требование; в доменных пакетах — норма, формула), work — знание из работы (решение, урок, методика, вопрос,
заметка), object — именованный предмет (проект, документ, редакция, …: бывшие классы сущностей, спецификация
objects-as-atoms). По ней интерфейс раскрашивает граф. Семья object ещё решает: как вид называет вещь, если naming
не задан (ниже), какой шаблон берёт вид без своего (object, check/templates.py), какие виды облачный кристалл
принимает всегда и какие записи отклонение не выводит из оборота (team_kinds.py). Вид без family — work: вид пакета,
не разметившего свои виды, не выдаётся за источник.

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
OBJECT_CODES_FOR_RECORD = ("(SELECT c.code FROM crystal_ontology o JOIN ontology_code c ON c.snapshot=o.snapshot "
                           "WHERE o.crystal=rec.crystal AND c.scheme='kind' AND c.body->>'family'='object')")


class VocabError(ValueError):
    """Нет такого кода в словаре."""


def _kind(conn, kind, crystal):
    from .ontology import registry
    if registry.available(conn):
        return registry.concept(conn, crystal, "kind", kind)
    return conn.execute("SELECT data FROM concept WHERE scheme='kind' AND code=%s", (kind,)).fetchone()


def known_kind(conn: psycopg.Connection, kind: str) -> bool:
    """A kind of the library or of the schema of a crystal: «Объект» and «Формула» are only in the second."""
    from .ontology import registry
    if conn.execute("SELECT 1 FROM concept WHERE scheme='kind' AND code=%s", (kind,)).fetchone():
        return True
    return registry.available(conn) and conn.execute(
        "SELECT 1 FROM crystal_ontology o JOIN ontology_code c ON c.snapshot=o.snapshot "
        "WHERE c.scheme='kind' AND c.code=%s LIMIT 1", (kind,)).fetchone() is not None


def family(conn: psycopg.Connection, kind: str, *, crystal=None) -> str:
    row = _kind(conn, kind, crystal)
    if row is None:
        raise VocabError(f"atom kind {kind!r}: not in the kind vocabulary")
    return row[0].get("family") or DEFAULT_FAMILY


def naming(conn: psycopg.Connection, kind: str, *, crystal=None) -> str:
    row = _kind(conn, kind, crystal)
    if not row:
        return "none"
    data = row[0]
    if data.get("naming") in NAMINGS:
        return data["naming"]
    return "thing" if data.get("family") == "object" else "none"


def families(conn: psycopg.Connection, *, crystal=None) -> dict[str, str]:
    return {code: data.get("family") or DEFAULT_FAMILY for code, data, _ in rows(conn, "kind", crystal)}


def object_kinds(conn: psycopg.Connection, *, crystal=None) -> list[str]:
    return [code for code, family in families(conn, crystal=crystal).items() if family == "object"]


def rows(conn, scheme, crystal=None):
    from .ontology import registry
    if registry.available(conn):
        # a crystal keeps the core it was pinned with; the words of its codes are the ones of the core loaded now
        return conn.execute("SELECT c.code,c.body||jsonb_strip_nulls(jsonb_build_object('label',w.data->'label',"
                            "'definition',w.data->'definition','inverse_label',w.data->'inverse_label')),c.origin "
                            "FROM ontology_code c JOIN crystal_ontology o ON o.snapshot=c.snapshot "
                            "LEFT JOIN concept w ON c.origin='core' AND w.origin='core' AND w.scheme=c.scheme "
                            "AND w.code=c.code WHERE o.crystal=coalesce(%s,amemo_main_crystal()) "
                            "AND c.scheme=%s ORDER BY c.code", (crystal, scheme)).fetchall()
    return conn.execute("SELECT code,data,origin FROM concept WHERE scheme=%s ORDER BY code", (scheme,)).fetchall()


def entries(conn: psycopg.Connection, scheme: str, *, crystal=None) -> list[dict]:
    """Понятия схемы по коду: code, label (ru, en), definition (или None), pack — откуда понятие (имя пакета,
    schema — служебный перечень схемы, agent — добавил агент), broader (или None); у вида атома ещё family и naming,
    у величины (scheme property) — unit: единица UCUM по умолчанию из словаря или None, у связи (scheme rel) —
    inverse_label: подпись с другого конца или None.
    Схема без понятий — пустой список. Устаревшая схема entity_class (до 0.3.0) — виды семьи object в прежней форме."""
    values = rows(conn, "kind" if scheme == "entity_class" else scheme, crystal)
    if scheme == "entity_class":
        values = [r for r in values if r[1].get("family") == "object"]
    aliases: dict[str, list] = {}
    if scheme == "kind":                 # reviewed aliases (migration 0022, amemo/enrichment.py): lookup names only
        for alias, kind, label in conn.execute("SELECT alias, kind, label FROM kind_alias WHERE retired_at IS NULL "
                                               "ORDER BY alias"):
            aliases.setdefault(kind, []).append({"code": alias, "label": label})
    out = []
    for code, data, origin in values:
        entry = {"code": code, "label": data["label"], "definition": data.get("definition"), "pack": origin,
                 "broader": data.get("broader")}
        if scheme == "kind":
            entry["family"] = data.get("family") or DEFAULT_FAMILY
            naming_ = data.get("naming")
            entry["naming"] = naming_ if naming_ in NAMINGS else ("thing" if entry["family"] == "object" else "none")
            entry["aliases"] = aliases.get(code, [])
        elif scheme == "property":
            entry["unit"] = data.get("unit")
        elif scheme == "rel":
            entry["inverse_label"] = data.get("inverse_label")
        out.append(entry)
    return out
