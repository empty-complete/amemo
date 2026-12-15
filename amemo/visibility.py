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
_kept: ContextVar[frozenset[str]] = ContextVar("amemo_kept_records", default=frozenset())


def current() -> frozenset[uuid.UUID] | None:
    """Кристаллы, которые видит вызов; None — ограничения нет (локальный вызов)."""
    return _crystals.get()


@contextlib.contextmanager
def using(crystals: Iterable[uuid.UUID]) -> Iterator[frozenset[uuid.UUID]]:
    allowed = frozenset(uuid.UUID(str(c)) for c in crystals)
    token, kept = _crystals.set(allowed), _kept.set(frozenset())
    try:
        yield allowed
    finally:
        _kept.reset(kept)
        _crystals.reset(token)


def keep(ids) -> None:
    """Разрешить на остаток вызова записи ids, которые облачная правка возвращает туда, где они уже стояли."""
    if _crystals.get() is not None:
        _kept.set(_kept.get() | frozenset(str(uuid.UUID(str(i))) for i in ids))


def sql(alias: str, *, kept: bool = False) -> str:
    """Условие SQL «запись alias (строка atom) видна вызову»: кристалл из выдачи и не скрытая. Без ограничения —
    TRUE. UUID кристаллов вставляются литералом (только из uuid.UUID): без параметров, в запросах обоих стилей.
    В тексте нет знака процента — psycopg не примет его за параметр.

    kept=True — ещё и записи, которые облачная правка возвращает на место (keep). Только для разрешения ссылки по
    UUID (records.resolve): кандидаты проверки дублей, поиск, «Новое» и прочее их не видят — иначе проверка имени
    отвечала бы, есть ли скрытая запись с таким названием (повтор ревью R4-1)."""
    allowed = _crystals.get()
    if allowed is None:
        return "TRUE"
    if not alias.replace("_", "").isalnum():
        raise ValueError(f"bad alias {alias!r}")
    listed = ",".join(str(uuid.UUID(str(c))) for c in sorted(allowed, key=str))
    seen = (f"({alias}.crystal = ANY('{{{listed}}}'::uuid[]) AND NOT EXISTS (SELECT 1 FROM atom_current vis_c "
            f"WHERE vis_c.atom_id = {alias}.id AND vis_c.payload #>> '{{scope,visibility}}' = 'private'))")
    kept = _kept.get() if kept else frozenset()
    if not kept:
        return seen
    return f"({seen} OR {alias}.id = ANY('{{{','.join(sorted(kept))}}}'::uuid[]))"
