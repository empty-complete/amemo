"""Что видит вызов (ревью PR 202, N1–N2): облачный чат видит только записи кристаллов своей выдачи и не видит
скрытые записи (scope.visibility = private).

using(crystals) — на время облачного вызова инструмента MCP (amemo/service/mcp.py, _scoped). Пока он действует,
sql(alias) даёт условие на строку atom под этим именем, и его добавляют запросы, которые находят записи: разрешение
ссылки и ключа (records.resolve), каналы поиска и похожих (search._crystal_condition — лексические и векторный,
до ранжирования и предела), кандидаты проверки дублей (check/level4, duplicates.candidates). Запись вне выдачи
для такого вызова не существует: тот же ответ «нет записи», то же число находок. Вне using условие — TRUE, и
локальные вызовы не меняются.
"""
from __future__ import annotations

import contextlib
import uuid
from collections.abc import Iterable, Iterator
from contextvars import ContextVar

_crystals: ContextVar[frozenset[uuid.UUID] | None] = ContextVar("amemo_visible_crystals", default=None)
# записи, которые облачная правка возвращает в свою запись (cloud_scope.keep_hidden): проверка пакета должна их
# найти, хотя чату они не видны; только на время этого вызова и только эти id
_atoms: ContextVar[frozenset[uuid.UUID] | None] = ContextVar("amemo_visible_atoms", default=None)
_kept: ContextVar[frozenset[str]] = ContextVar("amemo_kept_records", default=frozenset())


def current() -> frozenset[uuid.UUID] | None:
    """Кристаллы, которые видит вызов; None — ограничения нет (локальный вызов)."""
    return _crystals.get()


def current_atoms() -> frozenset[uuid.UUID] | None:
    return _atoms.get()


@contextlib.contextmanager
def using(crystals: Iterable[uuid.UUID], *, atoms: Iterable[uuid.UUID] | None = None) -> Iterator[frozenset[uuid.UUID]]:
    allowed = frozenset(uuid.UUID(str(c)) for c in crystals)
    if current() is not None:
        allowed = allowed.intersection(current())
    chosen = _atoms.get()
    if atoms is not None:
        ids = frozenset(uuid.UUID(str(i)) for i in atoms)
        chosen = ids if chosen is None else chosen.intersection(ids)
    selection = _atoms.set(chosen)
    token, kept = _crystals.set(allowed), _kept.set(frozenset())
    try:
        yield allowed
    finally:
        _atoms.reset(selection)
        _kept.reset(kept)
        _crystals.reset(token)


def keep(ids) -> None:
    """Разрешить на остаток вызова записи ids, которые облачная правка возвращает туда, где они уже стояли."""
    if _crystals.get() is not None:
        _kept.set(_kept.get() | frozenset(str(uuid.UUID(str(i))) for i in ids))


def sql(alias: str, *, preserving=False) -> str:
    """Условие SQL «запись alias (строка atom) видна вызову»: кристалл из выдачи и не скрытая. Без ограничения —
    TRUE. UUID кристаллов вставляются литералом (только из uuid.UUID): без параметров, в запросах обоих стилей.
    В тексте нет знака процента — psycopg не примет его за параметр."""
    allowed = _crystals.get()
    if allowed is None:
        return "TRUE"
    if not alias.replace("_", "").isalnum():
        raise ValueError(f"bad alias {alias!r}")
    listed = ",".join(str(uuid.UUID(str(c))) for c in sorted(allowed, key=str))
    seen = (f"({alias}.crystal = ANY('{{{listed}}}'::uuid[]) AND NOT EXISTS (SELECT 1 FROM atom_current vis_c "
            f"WHERE vis_c.atom_id = {alias}.id AND vis_c.payload #>> '{{scope,visibility}}' = 'private'))")
    seen = (f"({seen} AND NOT EXISTS (SELECT 1 FROM catalyst_agent_excluded vis_ex "
            f"WHERE vis_ex.atom={alias}.id))")
    atoms = _atoms.get()
    if atoms is not None:
        ids = ",".join(str(a) for a in sorted(atoms))
        seen = f"({seen} AND {alias}.id = ANY('{{{ids}}}'::uuid[]))"
    kept = _kept.get() if preserving else ()
    if not kept:
        return seen
    return f"({seen} OR {alias}.id = ANY('{{{','.join(sorted(kept))}}}'::uuid[]))"


def record_sql(column: str) -> str:
    """Predicate for a trusted SQL expression naming an atom ID."""
    if current() is None:
        return "TRUE"
    return f"EXISTS (SELECT 1 FROM atom vis_a WHERE vis_a.id = {column} AND {sql('vis_a')})"


def edge_sql(src: str, dst: str) -> str:
    return f"({record_sql(src)} AND {record_sql(dst)})"


def object_sql(column: str) -> str:
    """A document is delegated through a citation in a visible current revision."""
    if current() is None:
        return "TRUE"
    return (f"EXISTS (SELECT 1 FROM source vis_s JOIN atom_current vis_r ON vis_r.id=vis_s.atom_revision_id "
            f"JOIN atom vis_a ON vis_a.id=vis_r.atom_id WHERE vis_s.object_id={column} AND {sql('vis_a')})")


def all_sql(array: str) -> str:
    """Every dependency is visible. The array expression is supplied by application code."""
    if current() is None:
        return "TRUE"
    return (f"({array} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM unnest({array}) AS dep(id) "
            f"WHERE NOT {record_sql('dep.id')}))")
