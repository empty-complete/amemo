"""Строки страницы «Документы» (литература, lit-15; спецификация, разделы 4.7, 6.11, 12, 14).

Строка — карточка (запись вида document с bib), старая запись вида document без bib или файл, у которого нет
держателя, по имени файла. rows — одна страница одним запросом, фильтр, поиск и курсор; card — карточка по id;
types — семнадцать типов; remove — «Убрать»."""
from __future__ import annotations


class Cited(Exception):
    """«Убрать»: записи цитируют выбранное — ничего не убрано. records — сколько текущих записей."""

    def __init__(self, records: int):
        super().__init__(f"records: {records}")
        self.records = records


def types() -> dict:
    raise NotImplementedError


def rows(conn, store, *, filter_="all", q="", cursor=None, limit=None) -> dict:
    raise NotImplementedError


def card(conn, store, oid) -> dict | None:
    return None


def remove(conn, ids: list[str], *, agent: str) -> dict:
    raise NotImplementedError
