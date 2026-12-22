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
from dataclasses import dataclass

@dataclass
class Revocation:
    closed: bool = False


_revocation: ContextVar[Revocation | None] = ContextVar("amemo_visibility_revocation", default=None)


_crystals: ContextVar[frozenset[uuid.UUID] | None] = ContextVar("amemo_visible_crystals", default=None)
# записи, которые облачная правка возвращает в свою запись (cloud_scope.keep_hidden): проверка пакета должна их
# найти, хотя чату они не видны; только на время этого вызова и только эти id
_atoms: ContextVar[frozenset[uuid.UUID] | None] = ContextVar("amemo_visible_atoms", default=None)
_kept: ContextVar[frozenset[str]] = ContextVar("amemo_kept_records", default=frozenset())


def current() -> frozenset[uuid.UUID] | None:
    """Кристаллы, которые видит вызов; None — ограничения нет (локальный вызов)."""
    flag = _revocation.get()
    return frozenset() if flag and flag.closed else _crystals.get()


def current_atoms() -> frozenset[uuid.UUID] | None:
    flag = _revocation.get()
    return frozenset() if flag and flag.closed else _atoms.get()


@contextlib.contextmanager
def using(crystals: Iterable[uuid.UUID], *, atoms: Iterable[uuid.UUID] | None = None,
          revocation: Revocation | None = None) -> Iterator[frozenset[uuid.UUID]]:
    allowed = frozenset(uuid.UUID(str(c)) for c in crystals)
    if current() is not None:
        allowed = allowed.intersection(current())
    chosen = _atoms.get()
    if atoms is not None:
        ids = frozenset(uuid.UUID(str(i)) for i in atoms)
        chosen = ids if chosen is None else chosen.intersection(ids)
    barrier = _revocation.set(_revocation.get() or revocation)
    selection = _atoms.set(chosen)
    token, kept = _crystals.set(allowed), _kept.set(frozenset())
    try:
        yield allowed
    finally:
        _revocation.reset(barrier)
        _atoms.reset(selection)
        _kept.reset(kept)
        _crystals.reset(token)


def keep(ids) -> None:
    """Разрешить на остаток вызова записи ids, которые облачная правка возвращает туда, где они уже стояли."""
    if _crystals.get() is not None:
        _kept.set(_kept.get() | frozenset(str(uuid.UUID(str(i))) for i in ids))


def sql(alias: str, *, preserving: bool = False) -> str:
    """Условие SQL «запись alias (строка atom) видна вызову»: кристалл из выдачи и не скрытая. Без ограничения —
    TRUE. UUID кристаллов вставляются литералом (только из uuid.UUID): без параметров, в запросах обоих стилей.
    В тексте нет знака процента — psycopg не примет его за параметр.

    preserving=True допустим только при восстановлении ссылки по исходному UUID.
    Поиск по ключу, проверка имён и поиск дубликатов остаются в пределах выдачи."""
    allowed = current()
    if allowed == frozenset():
        return "FALSE"
    if allowed is None:
        return "TRUE"
    if not alias.replace("_", "").isalnum():
        raise ValueError(f"bad alias {alias!r}")
    seen = _direct_sql(alias, allowed)
    head = (f"SELECT vis_d.atom_id FROM atom_current vis_r JOIN atom_derived vis_d "
            f"ON vis_d.revision_id=vis_r.id WHERE vis_r.atom_id={alias}.id")
    seen = f"({seen} AND {_inputs_sql(head, allowed)})"
    kept = _kept.get() if preserving else ()
    if not kept:
        return seen
    return f"({seen} OR {alias}.id = ANY('{{{','.join(sorted(kept))}}}'::uuid[]))"


def _inputs_sql(first, allowed):
    # Legacy derived_from identifies an atom, without pinning its revision. Check every possible input version.
    return (f"NOT EXISTS (WITH RECURSIVE vis_deps(id) AS ({first} UNION "
            "SELECT vis_d.atom_id FROM vis_deps vis_p JOIN atom_revision vis_r ON vis_r.atom_id=vis_p.id "
            "JOIN atom_derived vis_d ON vis_d.revision_id=vis_r.id) "
            "SELECT 1 FROM vis_deps vis_p LEFT JOIN atom vis_parent ON vis_parent.id=vis_p.id "
            f"WHERE vis_parent.id IS NULL OR NOT {_direct_sql('vis_parent', allowed)} OR EXISTS "
            "(SELECT 1 FROM atom_revision vis_old WHERE vis_old.atom_id=vis_p.id "
            "AND NOT amemo_catalyst_public(vis_old.payload)))")


def unselected_sql(alias: str, crystals: Iterable[uuid.UUID]) -> str:
    """Like sql(alias), over every record of the given crystals (all the reader's policy lets it read), not only the
    selected records and crystals; a closed revocation still sees nothing."""
    allowed = frozenset() if current() == frozenset() else frozenset(uuid.UUID(str(c)) for c in crystals)
    atoms, granted = _atoms.set(None), _crystals.set(allowed)
    try:
        return sql(alias)
    finally:
        _atoms.reset(atoms)
        _crystals.reset(granted)


def revision_sql(alias):
    allowed = current()
    if allowed is None:
        return "TRUE"
    if not allowed:
        return "FALSE"
    first = f"SELECT vis_d.atom_id FROM atom_derived vis_d WHERE vis_d.revision_id={alias}.id"
    return f"({payload_sql(f'{alias}.payload')} AND {_inputs_sql(first, allowed)})"


def _direct_sql(alias, allowed):
    listed = ",".join(str(uuid.UUID(str(c))) for c in sorted(allowed, key=str))
    seen = (f"({alias}.crystal = ANY('{{{listed}}}'::uuid[]) AND NOT EXISTS (SELECT 1 FROM atom_current vis_c "
            f"WHERE vis_c.atom_id = {alias}.id AND NOT {payload_sql('vis_c.payload')}) "
            f"AND NOT EXISTS (SELECT 1 FROM catalyst_agent_excluded vis_ex WHERE vis_ex.atom={alias}.id))")
    atoms = _atoms.get()
    if atoms is not None:
        ids = ",".join(str(a) for a in sorted(atoms))
        seen = f"({seen} AND {alias}.id = ANY('{{{ids}}}'::uuid[]))"
    return seen


def record_sql(column: str) -> str:
    """Predicate for a trusted SQL expression naming an atom ID."""
    if current() is None:
        return "TRUE"
    return f"EXISTS (SELECT 1 FROM atom vis_a WHERE vis_a.id = {column} AND {sql('vis_a')})"


def edge_sql(src: str, dst: str) -> str:
    return f"({record_sql(src)} AND {record_sql(dst)})"


def object_sql(column: str, version: str | None = None) -> str:
    """Documents are delegated through a visible citation or pinned attachment, at the named version."""
    if current() is None:
        return "TRUE"
    revision = "" if version is None else f" AND vis_s.object_version={version}"
    attachment = "jsonb_build_object('object', 'obj:' || " + column + "::text"
    if version is not None:
        attachment += f", 'object_version', {version}"
    attachment += ")"
    return (f"(EXISTS (SELECT 1 FROM source vis_s JOIN atom_current vis_r ON vis_r.id=vis_s.atom_revision_id "
            f"JOIN atom vis_a ON vis_a.id=vis_r.atom_id WHERE vis_s.object_id={column}{revision} AND {sql('vis_a')}) "
            "OR EXISTS (SELECT 1 FROM atom_current vis_r JOIN atom vis_a ON vis_a.id=vis_r.atom_id "
            f"WHERE vis_r.payload->'attachments' @> jsonb_build_array({attachment}) AND {sql('vis_a')}))")


def all_sql(array: str) -> str:
    """Every dependency is visible. The array expression is supplied by application code."""
    if current() is None:
        return "TRUE"
    return (f"({array} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM unnest({array}) AS dep(id) "
            f"WHERE NOT {record_sql('dep.id')}))")


def payload_sql(column: str) -> str:
    """Also check the specific historical revision that would leave the vault."""
    if current() is None:
        return "TRUE"
    return f"amemo_catalyst_public({column})"


def clean(conn, value):
    """Project structured references embedded in otherwise visible records or metadata."""
    if current() is None:
        return value
    from . import cloud_scope
    return cloud_scope.clean(conn, cloud_scope.Scope(current()), value)
