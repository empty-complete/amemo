"""Как карточка заполняется (литература, раздел 5.6; lit-15): from_file — шаг 0, из самого файла; create_all —
«Создать» для файлов без карточки; check — «Верно»."""
from __future__ import annotations

CREATE_STEP = 500


def create_all(conn, store, *, agent: str, limit: int = CREATE_STEP) -> dict:
    raise NotImplementedError


def check(conn, store, cards: list[str], *, agent: str) -> dict:
    raise NotImplementedError
