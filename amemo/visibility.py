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


def sql(alias: str, *, preserving: bool = False, whole: bool = False) -> str:
    """Условие SQL «запись alias (строка atom) видна вызову»: кристалл из выдачи и не скрытая. Без ограничения —
    TRUE. UUID кристаллов вставляются литералом (только из uuid.UUID): без параметров, в запросах обоих стилей.
    В тексте нет знака процента — psycopg не примет его за параметр.

    whole=False — the row-wise form: cheap when the statement names one or a few records by id (resolve, get,
    opening one record). whole=True — the set form for scans and counts: the visible records are computed once per
    statement. Both decide the same (tests/test_visibility_sets.py compares them with the rule as it was).

    preserving=True допустим только при восстановлении ссылки по исходному UUID.
    Поиск по ключу, проверка имён и поиск дубликатов остаются в пределах выдачи."""
    allowed = current()
    if allowed == frozenset():
        return "FALSE"
    if allowed is None:
        return "TRUE"
    if not alias.replace("_", "").isalnum():
        raise ValueError(f"bad alias {alias!r}")
    if whole:
        # NULL for a missing (outer-joined) row, as the row-wise form gives
        seen = f"(CASE WHEN {alias}.id IS NULL THEN NULL ELSE {alias}.id IN ({visible_atoms_sql(allowed)}) END)"
    else:
        head = f"SELECT vis_d.atom_id FROM atom_derived vis_d WHERE vis_d.revision_id={_current_sql(alias + '.id', 'id')}"
        seen = f"({_direct_sql(alias, allowed)} AND {_inputs_sql(head, allowed)})"
    kept = _kept.get() if preserving else ()
    if not kept:
        return seen
    return f"({seen} OR {alias}.id = ANY('{{{','.join(sorted(kept))}}}'::uuid[]))"


# --- the rule, shared by both forms ---------------------------------------------------------------------------
# A record is seen by itself when _own_rule holds (a crystal of the call, within the selected records, not excluded
# Catalyst memory) and its current revision, if any, is public. Its current revision's inputs must not be tainted:
# an input is tainted when it is missing, not seen by itself, has any non-public revision (legacy derived_from names
# an atom without pinning its revision, so every version counts), or any revision of it has a tainted input.

def _own_rule(alias, allowed):
    listed = ",".join(str(uuid.UUID(str(c))) for c in sorted(allowed, key=str))
    rule = (f"{alias}.crystal = ANY('{{{listed}}}'::uuid[]) "
            f"AND NOT EXISTS (SELECT 1 FROM catalyst_agent_excluded vis_ex WHERE vis_ex.atom = {alias}.id)")
    atoms = _atoms.get()
    if atoms is not None:
        rule += f" AND {alias}.id = ANY('{{{','.join(str(a) for a in sorted(atoms))}}}'::uuid[])"
    return rule


def _private_revision(atom):
    return (f"EXISTS (SELECT 1 FROM atom_revision vis_old WHERE vis_old.atom_id={atom} "
            "AND NOT amemo_catalyst_public(vis_old.payload))")


# the row-wise form: correlated lookups by the record's id

def _current_sql(atom, column):
    """The column of the current revision of atom (as the view atom_current chooses it), or NULL. A scalar subquery
    is always looked up by the id: the view, once joined, made the planner read every revision for one record."""
    return (f"(SELECT vis_cr.{column} FROM atom_revision vis_cr WHERE vis_cr.atom_id = {atom} "
            "AND vis_cr.review_state <> 'declined' ORDER BY (vis_cr.review_state = 'pending'), vis_cr.n DESC LIMIT 1)")


def _direct_sql(alias, allowed):
    public = payload_sql(_current_sql(alias + ".id", "payload"))
    # no current revision counts as public, as NOT EXISTS over the view gave
    return f"({_own_rule(alias, allowed)} AND coalesce({public}, TRUE))"


def _inputs_sql(first, allowed):
    """No input reachable from `first` (a SELECT of atom ids) is tainted."""
    return (f"NOT EXISTS (WITH RECURSIVE vis_deps(id) AS ({first} UNION "
            "SELECT vis_d.atom_id FROM vis_deps vis_p JOIN atom_revision vis_r ON vis_r.atom_id=vis_p.id "
            "JOIN atom_derived vis_d ON vis_d.revision_id=vis_r.id) "
            "SELECT 1 FROM vis_deps vis_p LEFT JOIN atom vis_parent ON vis_parent.id=vis_p.id "
            f"WHERE vis_parent.id IS NULL OR NOT {_direct_sql('vis_parent', allowed)} "
            f"OR {_private_revision('vis_p.id')})")


# the set form: uncorrelated subqueries, computed once per statement

def visible_atoms_sql(allowed) -> str:
    """SELECT of the ids of every record the call sees."""
    return (f"SELECT vis_va.id FROM ({_direct_set_sql(allowed)}) vis_va WHERE NOT EXISTS "
            "(SELECT 1 FROM atom_derived vis_vd WHERE vis_vd.revision_id=vis_va.current "
            f"AND vis_vd.atom_id IN ({tainted_inputs_sql(allowed)}))")


def _direct_set_sql(allowed) -> str:
    """SELECT id, current of the records seen by themselves; current is NULL for a record without a current revision.
    The current revisions come from one pass (DISTINCT ON, as the view atom_current): a correlated lookup of the view
    made the planner sort every revision once per record."""
    return ("SELECT vis_da.id, vis_dc.id AS current FROM atom vis_da LEFT JOIN "
            "(SELECT DISTINCT ON (atom_id) atom_id, id, payload FROM atom_revision WHERE review_state <> 'declined' "
            "ORDER BY atom_id, (review_state = 'pending'), n DESC) vis_dc ON vis_dc.atom_id = vis_da.id "
            f"WHERE {_own_rule('vis_da', allowed)} AND (vis_dc.id IS NULL OR {payload_sql('vis_dc.payload')})")


def tainted_inputs_sql(allowed) -> str:
    """SELECT of the tainted inputs (atom_derived.atom_id)."""
    return ("WITH RECURSIVE vis_bad(id) AS (SELECT vis_t.atom_id FROM (SELECT DISTINCT atom_id FROM atom_derived) vis_t "
            f"WHERE vis_t.atom_id NOT IN (SELECT vis_ok.id FROM ({_direct_set_sql(allowed)}) vis_ok) "
            f"OR {_private_revision('vis_t.atom_id')} "
            "UNION SELECT vis_br.atom_id FROM vis_bad JOIN atom_derived vis_bd ON vis_bd.atom_id=vis_bad.id "
            "JOIN atom_revision vis_br ON vis_br.id=vis_bd.revision_id) SELECT vis_bad.id FROM vis_bad")


def revision_sql(alias, *, whole: bool = False):
    allowed = current()
    if allowed is None:
        return "TRUE"
    if not allowed:
        return "FALSE"
    if whole:
        return (f"({payload_sql(f'{alias}.payload')} AND NOT EXISTS (SELECT 1 FROM atom_derived vis_d "
                f"WHERE vis_d.revision_id={alias}.id AND vis_d.atom_id IN ({tainted_inputs_sql(allowed)})))")
    first = f"SELECT vis_d.atom_id FROM atom_derived vis_d WHERE vis_d.revision_id={alias}.id"
    return f"({payload_sql(f'{alias}.payload')} AND {_inputs_sql(first, allowed)})"


def record_sql(column: str, *, whole: bool = False) -> str:
    """Predicate for a trusted SQL expression naming an atom ID."""
    allowed = current()
    if allowed is None:
        return "TRUE"
    if not allowed:
        return "FALSE"
    if whole:
        return f"coalesce({column} IN ({visible_atoms_sql(allowed)}), FALSE)"
    return f"EXISTS (SELECT 1 FROM atom vis_a WHERE vis_a.id = {column} AND {sql('vis_a')})"


def edge_sql(src: str, dst: str, *, whole: bool = False) -> str:
    return f"({record_sql(src, whole=whole)} AND {record_sql(dst, whole=whole)})"


def object_sql(column: str, version: str | None = None, *, whole: bool = False) -> str:
    """Documents are delegated through a visible citation or pinned attachment, at the named version."""
    if current() is None:
        return "TRUE"
    revision = "" if version is None else f" AND vis_s.object_version={version}"
    attachment = "jsonb_build_object('object', 'obj:' || " + column + "::text"
    if version is not None:
        attachment += f", 'object_version', {version}"
    attachment += ")"
    seen = sql("vis_a", whole=whole)
    return (f"(EXISTS (SELECT 1 FROM source vis_s JOIN atom_current vis_r ON vis_r.id=vis_s.atom_revision_id "
            f"JOIN atom vis_a ON vis_a.id=vis_r.atom_id WHERE vis_s.object_id={column}{revision} AND {seen}) "
            "OR EXISTS (SELECT 1 FROM atom_current vis_r JOIN atom vis_a ON vis_a.id=vis_r.atom_id "
            f"WHERE vis_r.payload->'attachments' @> jsonb_build_array({attachment}) AND {seen}))")


def all_sql(array: str, *, whole: bool = False) -> str:
    """Every dependency is visible. The array expression is supplied by application code."""
    if current() is None:
        return "TRUE"
    return (f"({array} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM unnest({array}) AS dep(id) "
            f"WHERE NOT {record_sql('dep.id', whole=whole)}))")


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
