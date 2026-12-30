"""Стоит ли цитата в новой версии документа — одно правило на все дороги (очередь, окно, место на странице записи).

Вопрос человеку или Каталисту нужен только тогда, когда цитату уже нельзя подтвердить; изменённое значение без вопроса
не проходит. Чтобы не принять за него соседнее повторение, сначала ищем саму страницу, потом цитату на ней:
  1. Страница не изменилась (та же или перенесена целиком) — цитата стоит, какой бы короткой она ни была.
  2. Страница изменилась, но узнаётся: у неё в новой версии одна самая похожая, и сама она самая похожая на ту. Цитата
     стоит, когда есть там целым словом или числом.
  3. Длинная цитата (от sources.MIN_QUOTE знаков) могла уйти на другую страницу. Прежние повторения должны стоять на
     своих местах; тогда одно новое место — её. Страница с тем же номером годится, если свою не узнать.
  4. Во всех других случаях — вопрос. Без прежнего текста подтверждается только длинная цитата на том же номере.
Без номера страницы так стоять должно каждое место, где цитата была.
Вырезанную из слова или числа цитату («10 мм» из «5–10 мм») ищем вместе с тем, от чего она отрезана."""
from __future__ import annotations

import re
import unicodedata
from collections import defaultdict
from functools import lru_cache

from . import sources

ALIKE = 0.5                     # меньше половины общих слов — это уже другая страница


def _whole(text: str) -> re.Pattern:
    """Цитата целиком: не часть слова, числа с дробью, со знаком или с разрядами."""
    left = r"(?<!\w)" if text[0].isalnum() else ""
    right = r"(?!\w)" if text[-1].isalnum() else ""
    if text[0].isdigit():
        left += r"(?<!\d[.,/])(?<![+−–‒—‐‑﹣－-])"
        if re.match(r"\d{3}(?!\d)", text):
            left += r"(?<!\d )"
    if text[-1].isdigit():
        right += r"(?![.,/]\d)"
        if re.search(r"(?<!\d)[+−–‒—‐‑﹣－-]?\d{1,3}(?: \d{3})*$", text):
            right += r"(?! \d{3}(?!\d))"
    return re.compile(left + re.escape(text) + right)


def _uncut(text: str, line: str) -> str:
    """Цитата вместе с остатком слова или числа, от которого её отрезали."""
    if _whole(text).search(line):
        return text
    i = line.index(text)
    j = i + len(text)

    def word_start(k):
        while k and not line[k - 1].isspace():
            k -= 1
        return k

    i = word_start(i)
    while j < len(line) and not line[j].isspace():
        j += 1
    if re.match(r"\d{3}(?!\d)", line[i:]) and (group := re.search(r"\d{1,3}(?: \d{3})* $", line[:i])):
        i = word_start(group.start())
    if line[j - 1].isdigit() and (group := re.match(r"(?: \d{3}(?!\d))+", line[j:])):
        j += group.end()
    return line[i:j]


class _Pages:
    """Страницы двух версий и куда перешла каждая из прежних."""

    def __init__(self, old: tuple[str, ...], new: tuple[str, ...]):
        self.old, self.new = old, new
        self.was, self.now = defaultdict(list), defaultdict(list)
        for pages, at in ((old, self.was), (new, self.now)):
            for n, line in enumerate(pages, 1):
                at[line].append(n)
        self.changed = {n: set(t.split()) for t, ns in self.was.items() if t not in self.now for n in ns}
        self.fresh = {n: set(t.split()) for t, ns in self.now.items() if t not in self.was for n in ns}
        self.known: dict[int, int | None] = {}

    def moved(self, page: int) -> int | None:
        if page not in self.known:
            self.known[page] = self._moved(page)
        return self.known[page]

    def _moved(self, page):
        same = self.now.get(self.old[page - 1])
        if same:
            copies = self.was[self.old[page - 1]]
            # Одинаковых листов стало меньше: неясно, какой из них изменился.
            return same[copies.index(page)] if len(same) >= len(copies) else None
        if len(self.old) == len(self.new) == 1:
            return 1
        found = self._nearest(self.changed[page], self.fresh)
        return found if found and self._nearest(self.fresh[found], self.changed) == page else None

    @staticmethod
    def _nearest(words: set[str], pages: dict[int, set[str]]) -> int | None:
        best, at = 0.0, None
        for n, other in pages.items():
            alike = 2 * len(words & other) / (len(words) + len(other) or 1)
            if alike > best:
                best, at = alike, n
            elif alike == best:
                at = None
        return at if best >= ALIKE else None


@lru_cache(maxsize=4)
def _pages(old: tuple[str, ...], new: tuple[str, ...]) -> _Pages:
    return _Pages(old, new)


def quote_page(old: list[str], new: list[str], text: str, page: int | None) -> int | None:
    """Страница новой версии, где стоит цитата, или None, когда о ней надо спросить (правило — в начале модуля)."""
    if not new or not text:
        return None
    text = unicodedata.normalize("NFC", text)
    pages = _pages(*(tuple(unicodedata.normalize("NFC", line) for line in lines) for lines in (old, new)))
    whole = _whole(text)
    if page is None:
        held = ([n for n, line in enumerate(pages.old, 1) if whole.search(line)]
                or [n for n, line in enumerate(pages.old, 1) if text in line])
        places = [_place(pages, text, n) for n in held]
        return min(places) if places and None not in places else None
    if page < 1:
        return None
    if page > len(pages.old) or text not in pages.old[page - 1]:
        long = len(text) >= sources.MIN_QUOTE and page <= len(pages.new)
        return page if long and whole.search(pages.new[page - 1]) else None
    return _place(pages, text, page)


def _place(pages: _Pages, text: str, page: int) -> int | None:
    line = pages.old[page - 1]
    if page <= len(pages.new) and pages.new[page - 1] == line:
        return page
    to = pages.moved(page)
    if to and pages.new[to - 1] == line:
        return to
    whole = _whole(_uncut(text, line))
    if to and whole.search(pages.new[to - 1]):
        return to
    if len(text) < sources.MIN_QUOTE:
        return None
    others = {pages.moved(n) for n, t in enumerate(pages.old, 1) if n != page and whole.search(t)}
    after = {n for n, t in enumerate(pages.new, 1) if whole.search(t)}
    if not others <= after:
        return None
    free = after - others
    if to is None and page in free:
        return page
    return free.pop() if len(free) == 1 else None
