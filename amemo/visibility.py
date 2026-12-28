"""Что видит вызов (ревью PR 202, N1–N2): облачный чат видит только записи кристаллов своей выдачи и не видит
скрытые записи (scope.visibility = private).

using(crystals) — на время облачного вызова инструмента MCP (amemo/service/mcp.py, _scoped). Пока он действует,
sql(alias) даёт условие на строку atom под этим именем, и его добавляют запросы, которые находят записи: разрешение
ссылки и ключа (records.resolve), каналы поиска и похожих (search._crystal_condition — лексические и векторный,
до ранжирования и предела), кандидаты проверки дублей (check/level4, duplicates.candidates). Запись вне выдачи
для такого вызова не существует: тот же ответ «нет записи», то же число находок. Вне using условие — TRUE.

Тем же правилом ограничены инструменты агента этого компьютера (catalyst/scope.operation), его хуки
(agents/hooks.seen), его команды CLI (cli/context.connect) и его запросы к HTTP (service/app.connection): им видны
кристаллы, которые человек открыл агенту (amemo/rights.py). Страница amemo и команды самого человека — без него.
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
# файлы, которые принёс сам вызов (own_files)
_files: ContextVar[frozenset[uuid.UUID]] = ContextVar("amemo_own_files", default=frozenset())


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


@contextlib.contextmanager
def whole() -> Iterator[None]:
    """Обмен с сервером, начатый внутри вызова агента (rights.exchanging): он ничей и видит всё, иначе пришедшая запись
    закрытого агенту кристалла сочлась бы ошибкой."""
    barrier, crystals = _revocation.set(None), _crystals.set(None)
    atoms, kept = _atoms.set(None), _kept.set(frozenset())
    try:
        yield
    finally:
        _kept.reset(kept)
        _atoms.reset(atoms)
        _crystals.reset(crystals)
        _revocation.reset(barrier)


@contextlib.contextmanager
def own_files(ids: Iterable) -> Iterator[None]:
    """Файлы ids принёс сам вызов: он их видит, хотя их ещё не цитирует ни одна запись (api.object_upload)."""
    token = _files.set(_files.get() | frozenset(uuid.UUID(str(i)) for i in ids))
    try:
        yield
    finally:
        _files.reset(token)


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
    # NULL for a missing (outer-joined) row, as before
    seen = f"(CASE WHEN {alias}.id IS NULL THEN NULL ELSE {_row_sql(alias, allowed)} END)"
    kept = _kept.get() if preserving else ()
    if not kept:
        return seen
    return f"({seen} OR {alias}.id = ANY('{{{','.join(sorted(kept))}}}'::uuid[]))"


# --- the rule ---------------------------------------------------------------------------------------------------
# A record is seen when it is in a crystal of the call (and within the selected records, and not excluded Catalyst
# memory), its current revision, if any, is public, and no input of that revision is tainted. An input is tainted
# when it is missing, not seen by itself, has any non-public revision (legacy derived_from names an atom without
# pinning its revision, so every version counts), or any revision of it has a tainted input.
#
# Each row is checked by itself: the current revision is a scalar subquery (ORDER BY ... LIMIT 1, the choice of the
# view atom_current) that is always looked up through the index (atom_id, n); the view, once joined, made the planner
# read every revision for one record. Only the tainted inputs are a set, computed once per statement: they are few
# (the records that occur in atom_derived), each tested by its own id.

def _direct_row_sql(alias, allowed, derived=""):
    """The record alias is seen by itself; derived is a further condition on its current revision vis_c."""
    listed = ",".join(str(uuid.UUID(str(c))) for c in sorted(allowed, key=str))
    atoms = _atoms.get()
    chosen = "" if atoms is None else \
        f"AND {alias}.id = ANY('{{{','.join(str(a) for a in sorted(atoms))}}}'::uuid[]) "
    return (f"({alias}.crystal = ANY('{{{listed}}}'::uuid[]) {chosen}"
            f"AND NOT EXISTS (SELECT 1 FROM catalyst_agent_excluded vis_ex WHERE vis_ex.atom = {alias}.id) "
            f"AND coalesce((SELECT {payload_sql('vis_c.payload')}{derived} FROM (SELECT vis_n.id, vis_n.payload "
            f"FROM atom_revision vis_n WHERE vis_n.atom_id = {alias}.id AND vis_n.review_state <> 'declined' "
            "ORDER BY (vis_n.review_state = 'pending'), vis_n.n DESC LIMIT 1) vis_c), TRUE))")


def _row_sql(alias, allowed):
    return _direct_row_sql(alias, allowed, " AND NOT EXISTS (SELECT 1 FROM atom_derived vis_vd "
                           f"WHERE vis_vd.revision_id = vis_c.id AND vis_vd.atom_id IN ({tainted_inputs_sql(allowed)}))")


def tainted_inputs_sql(allowed) -> str:
    """SELECT of the tainted inputs (atom_derived.atom_id). Each input is checked by its id in scalar subqueries:
    an EXISTS here was planned as a hashed set of every revision and every record of the crystal."""
    return ("WITH RECURSIVE vis_bad(id) AS (SELECT vis_t.atom_id FROM (SELECT DISTINCT atom_id FROM atom_derived) vis_t "
            f"WHERE NOT coalesce((SELECT {_direct_row_sql('vis_ok', allowed)} FROM atom vis_ok "
            "WHERE vis_ok.id = vis_t.atom_id), FALSE) "
            "OR coalesce((SELECT TRUE FROM atom_revision vis_old WHERE vis_old.atom_id = vis_t.atom_id "
            "AND NOT amemo_catalyst_public(vis_old.payload) LIMIT 1), FALSE) "
            "UNION SELECT vis_br.atom_id FROM vis_bad JOIN atom_derived vis_bd ON vis_bd.atom_id=vis_bad.id "
            "JOIN atom_revision vis_br ON vis_br.id=vis_bd.revision_id) SELECT vis_bad.id FROM vis_bad")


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
    return (f"({payload_sql(f'{alias}.payload')} AND NOT EXISTS (SELECT 1 FROM atom_derived vis_d "
            f"WHERE vis_d.revision_id={alias}.id AND vis_d.atom_id IN ({tainted_inputs_sql(allowed)})))")


def record_sql(column: str) -> str:
    """Predicate for a trusted SQL expression naming an atom ID."""
    allowed = current()
    if allowed is None:
        return "TRUE"
    if not allowed:
        return "FALSE"
    return f"coalesce((SELECT {_row_sql('vis_a', allowed)} FROM atom vis_a WHERE vis_a.id = {column}), FALSE)"


def current_sql(atom: str) -> str:
    """SQL: the id of the current revision of the record {atom}, by the index (atom_id, n): the choice of the view
    atom_current, which a join reads whole."""
    return (f"(SELECT cu.id FROM atom_revision cu WHERE cu.atom_id = {atom} AND cu.review_state <> 'declined' "
            "ORDER BY (cu.review_state = 'pending'), cu.n DESC LIMIT 1)")


def edge_sql(src: str, dst: str) -> str:
    return f"({record_sql(src)} AND {record_sql(dst)})"


def object_sql(column: str, version: str | None = None) -> str:
    """Documents are delegated through a visible citation or pinned attachment, at the named version. Asked for every
    file of a list: the attachment is looked up through its index (0081), which the view atom_current would not use."""
    if current() is None:
        return "TRUE"
    revision = "" if version is None else f" AND vis_s.object_version={version}"
    attachment = "jsonb_build_object('object', 'obj:' || " + column + "::text"
    if version is not None:
        attachment += f", 'object_version', {version}"
    attachment += ")"
    own = "".join(f" OR {column} = '{file}'::uuid" for file in sorted(_files.get()))
    newest = f"vis_r.id = {current_sql('vis_r.atom_id')} AND {sql('vis_a')}"
    return (f"(EXISTS (SELECT 1 FROM source vis_s JOIN atom_revision vis_r ON vis_r.id=vis_s.atom_revision_id "
            f"JOIN atom vis_a ON vis_a.id=vis_r.atom_id WHERE vis_s.object_id={column}{revision} AND {newest}) "
            "OR EXISTS (SELECT 1 FROM atom_revision vis_r JOIN atom vis_a ON vis_a.id=vis_r.atom_id "
            f"WHERE vis_r.payload->'attachments' @> jsonb_build_array({attachment}) AND {newest}){own})")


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
