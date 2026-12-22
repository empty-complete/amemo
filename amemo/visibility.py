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
    # NULL for a missing (outer-joined) row, as the row-wise predicate gave
    seen = f"(CASE WHEN {alias}.id IS NULL THEN NULL ELSE {alias}.id IN ({visible_atoms_sql(allowed)}) END)"
    kept = _kept.get() if preserving else ()
    if not kept:
        return seen
    return f"({seen} OR {alias}.id = ANY('{{{','.join(sorted(kept))}}}'::uuid[]))"


def visible_atoms_sql(allowed) -> str:
    """SELECT of the ids of every record the call sees: the records of _direct_set_sql none of whose current inputs
    is tainted. An uncorrelated subquery, so the set is computed once per statement, not once per row; the row-wise
    form it replaces is kept in tests/test_visibility_sets.py, which compares the two."""
    return (f"SELECT vis_va.id FROM ({_direct_set_sql(allowed)}) vis_va WHERE NOT EXISTS "
            "(SELECT 1 FROM atom_derived vis_vd WHERE vis_vd.revision_id=vis_va.current "
            f"AND vis_vd.atom_id IN ({tainted_inputs_sql(allowed)}))")


def _direct_set_sql(allowed) -> str:
    """SELECT id, current of the records the call may see by themselves: a crystal of the call, no non-public
    current revision, not excluded, within the selected records. current is NULL for a record without a current
    revision. The current revisions come from one pass (DISTINCT ON, as the view atom_current): a correlated lookup
    of the view made the planner sort every revision once per record."""
    listed = ",".join(str(uuid.UUID(str(c))) for c in sorted(allowed, key=str))
    atoms = _atoms.get()
    chosen = "" if atoms is None else \
        f"AND vis_da.id = ANY('{{{','.join(str(a) for a in sorted(atoms))}}}'::uuid[]) "
    return ("SELECT vis_da.id, vis_dc.id AS current FROM atom vis_da LEFT JOIN "
            "(SELECT DISTINCT ON (atom_id) atom_id, id, payload FROM atom_revision WHERE review_state <> 'declined' "
            "ORDER BY atom_id, (review_state = 'pending'), n DESC) vis_dc ON vis_dc.atom_id = vis_da.id "
            f"WHERE vis_da.crystal = ANY('{{{listed}}}'::uuid[]) {chosen}"
            f"AND (vis_dc.id IS NULL OR {payload_sql('vis_dc.payload')}) "
            "AND NOT EXISTS (SELECT 1 FROM catalyst_agent_excluded vis_ex WHERE vis_ex.atom = vis_da.id)")


def tainted_inputs_sql(allowed) -> str:
    """SELECT of the inputs (atom_derived.atom_id) that hide whatever derives from them. Legacy derived_from names an
    atom without pinning its revision, so every version counts: an input is tainted when it is missing, is not in
    _direct_set_sql or has any non-public revision, and so is an input any revision of which derives from a tainted one."""
    return ("WITH RECURSIVE vis_bad(id) AS (SELECT vis_t.atom_id FROM (SELECT DISTINCT atom_id FROM atom_derived) vis_t "
            f"WHERE vis_t.atom_id NOT IN (SELECT vis_ok.id FROM ({_direct_set_sql(allowed)}) vis_ok) OR EXISTS "
            "(SELECT 1 FROM atom_revision vis_old WHERE vis_old.atom_id=vis_t.atom_id "
            "AND NOT amemo_catalyst_public(vis_old.payload)) "
            "UNION SELECT vis_br.atom_id FROM vis_bad JOIN atom_derived vis_bd ON vis_bd.atom_id=vis_bad.id "
            "JOIN atom_revision vis_br ON vis_br.id=vis_bd.revision_id) SELECT vis_bad.id FROM vis_bad")


def revision_sql(alias):
    allowed = current()
    if allowed is None:
        return "TRUE"
    if not allowed:
        return "FALSE"
    return (f"({payload_sql(f'{alias}.payload')} AND NOT EXISTS (SELECT 1 FROM atom_derived vis_d "
            f"WHERE vis_d.revision_id={alias}.id AND vis_d.atom_id IN ({tainted_inputs_sql(allowed)})))")


def record_sql(column: str) -> str:
    """Predicate for a trusted SQL expression naming an atom ID."""
    allowed = current()
    if allowed is None:
        return "TRUE"
    if not allowed:
        return "FALSE"
    return f"coalesce({column} IN ({visible_atoms_sql(allowed)}), FALSE)"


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
