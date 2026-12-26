"""Предложения карточки (литература, раздел 5.10; lit-15): open_, accept, decline, stale."""
from __future__ import annotations


def open_(conn, card) -> dict:
    raise NotImplementedError


def accept(conn, store, items: list, *, agent: str) -> dict:
    raise NotImplementedError


def decline(conn, ids: list[str], *, agent: str) -> dict:
    raise NotImplementedError
