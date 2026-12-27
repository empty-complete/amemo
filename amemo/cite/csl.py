"""Форматтер CSL поверх citeproc-py (литература 8.7): строки списка из карточек по файлу стиля .csl.

Свои шаги после citeproc-py:
- номер строки отделён пробелом: «[1] A. Smith…», а не «[1]A. Smith…» (citeproc-py склеивает колонку номера);
- у стилей с американскими кавычками (IEEE, Chicago) запятая и точка встают внутрь кавычек: «“Title,”»;
- обозначение стандарта, закона и патента: если в готовой строке нет обозначения карточки, она печатается заново с
  названием «СП 20.13330.2016 Нагрузки и воздействия» — по одному названию стандарт не найти.
Ошибка citeproc-py, пустая строка или нечитаемый файл — StyleBroken: «Стиль не подошёл.», остальные стили работают.
"""
from __future__ import annotations

import io
import json
import re
import unicodedata
import warnings
from html.parser import HTMLParser

from .rich import Rich

US_QUOTES = ("ieee", "chicago-author-date")
DESIGNATED = ("standard", "legislation", "patent")
_URL = re.compile(r"(?:https?://|www\.)[^\s<>\"“”]+")


class StyleBroken(Exception):
    """Стиль не печатает: файл не читается, citeproc-py упал или дал пустую строку."""
    code = "style_broken"


def default_locale(body: bytes | str) -> str | None:
    head = body[:4096].decode("utf-8", "replace") if isinstance(body, bytes) else body[:4096]
    m = re.search(r'default-locale="([A-Za-z]{2,3}(?:-[A-Za-z0-9]+)?)"', head)
    return m.group(1) if m else None


class _ToRich(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out, self.stack = Rich(), []

    def handle_starttag(self, tag, attrs):
        self.stack.append(tag)

    def handle_endtag(self, tag):
        if tag in self.stack:
            del self.stack[len(self.stack) - 1 - self.stack[::-1].index(tag):]

    def handle_data(self, data):
        style = "b" if "b" in self.stack else "i" if "i" in self.stack else ""
        pos = 0
        for m in _URL.finditer(data) if not style else ():
            url = m.group(0).rstrip(".,;")
            self.out.add(data[pos:m.start()]).add(url, "url")
            pos = m.start() + len(url)
        self.out.add(data[pos:], style)


def to_rich(markup: str) -> Rich:
    parser = _ToRich()
    parser.feed(markup)
    parser.close()
    return parser.out


_GENITIVE = {"январь": "января", "февраль": "февраля", "март": "марта", "апрель": "апреля", "май": "мая",
             "июнь": "июня", "июль": "июля", "август": "августа", "сентябрь": "сентября", "октябрь": "октября",
             "ноябрь": "ноября", "декабрь": "декабря"}
_MONTHS = r"[A-Za-zА-Яа-яЁё]{3,5}\.?"


def _once(markup: str) -> str:
    """Карточка без имён: стиль ставит название на место автора, а citeproc-py не убирает его из дальнейшей строки
    (правило cs:substitute для макросов) — второе такое же начало строки уходит вместе со знаком после него."""
    for end in range(len(markup), 5, -1):
        if end < len(markup) and markup[end] not in " .,;:<":
            continue
        head = markup[:end].rstrip(" .,;:")
        if len(head) < 6:
            break
        again = markup.find(head, end)
        if again > 0:
            tail = re.match(r"[.,;:]?\s*", markup[again + len(head):]).group(0)
            rest = markup[again + len(head) + len(tail):]
            out = (markup[:again] + rest).rstrip()
            return out + "." if not rest and tail.startswith(".") and not out.endswith((".", "”")) else out
    return markup


def _fix(markup: str, style_id: str, *, names: bool = True, locale: str | None = None) -> str:
    markup = markup.strip()
    markup = re.sub(r"^(\[\d+\]|\d+\.)(?=\S)", r"\1 ", markup)
    if not names:
        markup = _once(markup)
    if style_id in US_QUOTES:
        markup = re.sub(r"”([,.])", r"\1”", markup)
    if style_id == "ieee":                      # у стандарта место печатается с точкой перед запятой даты
        markup = re.sub(r"(\b[A-ZА-ЯЁ][\w-]{3,})\.,", r"\1,", markup)
    if (locale or "").startswith("ru"):          # месяц после числа — в родительном падеже: «24 декабря»
        markup = re.sub(r"(\d{1,2}) (" + "|".join(_GENITIVE) + r")\b", lambda m: f"{m.group(1)} {_GENITIVE[m.group(2)]}",
                        markup)
    if style_id == "nlm-citation-sequence":
        # citeproc-py теряет разделитель дат из раздела locale стиля и подпись числа страниц книги
        markup = re.sub(rf"(?<=[\s\[])(\d{{4}})({_MONTHS})(\d{{1,2}})?(?=[;:.\]\s]|$)",
                        lambda m: " ".join(x for x in m.groups() if x), markup)
        markup = re.sub(r"(; \d{4}\. )(\d+)\.$", r"\1\2 " + ("с." if (locale or "").startswith("ru") else "p."),
                        markup)
    return markup


def _norm(text: str) -> str:
    return re.sub(r"\s+", "", text).casefold()


DATES = ("issued", "accessed", "original-date", "event-date", "submitted", "available-date")


def _render(entries: list[tuple[str, dict]], style_source, locale: str | None, style_id: str) -> list[tuple[str, str]]:
    from citeproc import Citation, CitationItem, CitationStylesBibliography, CitationStylesStyle, formatter
    from citeproc.source.json import CiteProcJSON
    ids = [f"c{i}" for i in range(len(entries))]
    items = json.loads(json.dumps([{**bib, "id": key} for key, (_, bib) in zip(ids, entries)], ensure_ascii=False))
    from . import gost
    for item in items:
        item.setdefault("type", "document")
        for name in DATES:                      # a date typed by hand ({raw: «2020 г.»}) as date-parts
            value = item.get(name)
            if isinstance(value, dict) and not value.get("date-parts") and not value.get("literal"):
                parts = gost.date_parts(value)
                if parts:
                    item[name] = parts
                else:
                    item.pop(name)
        if not item.get("language") and any("CYRILLIC" in unicodedata.name(ch, "") for ch in str(item.get("title"))):
            item["language"] = "ru"             # заглавные буквы английских названий — не для русских
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        source = io.BytesIO(style_source) if isinstance(style_source, bytes) else style_source
        style = CitationStylesStyle(source, locale=locale, validate=False)
        if not style.has_bibliography():
            raise StyleBroken("the style has no bibliography")
        bibliography = CitationStylesBibliography(style, CiteProcJSON(items), formatter.html)
        for key in ids:
            bibliography.register(Citation([CitationItem(key)]))
        bibliography.sort()
        rendered = [str(x) for x in bibliography.bibliography()]
        order = list(bibliography.keys)
    back = dict(zip(ids, (e[0] for e in entries)))
    named = {k: bool(e[1].get("author") or e[1].get("editor")) for k, e in zip(ids, entries)}
    if len(rendered) != len(order) or any(not _norm(to_rich(x).text()) for x in rendered):
        raise StyleBroken("the style printed an empty line")
    return [(back[k], _fix(x, style_id, names=named[k], locale=locale)) for k, x in zip(order, rendered)]


def render(entries: list[tuple[str, dict]], style_source, *, style_id: str = "", locale: str | None = None) \
        -> list[tuple[str, Rich]]:
    """Строки списка: [(id карточки, строка)] в порядке стиля (стиль без сортировки — в порядке entries).
    style_source — путь к файлу .csl или байты файла; locale — язык стиля без своего default-locale."""
    if not entries:                 # only files without a card of a work are cited: an empty list, not a broken style
        return []
    try:
        first = _render(entries, style_source, locale, style_id)
        texts = {key: to_rich(markup).text() for key, markup in first}
        fixed, changed = [], False
        for key, bib in entries:
            number = str(bib.get("number") or "").strip()
            if bib.get("type") in DESIGNATED and number and _norm(number) not in _norm(texts.get(key, "")):
                bib, changed = {**bib, "title": f"{number} {str(bib.get('title') or '').strip()}".strip()}, True
            fixed.append((key, bib))
        out = _render(fixed, style_source, locale, style_id) if changed else first
    except StyleBroken:
        raise
    except Exception as e:          # citeproc-py и lxml падают по-разному на чужих файлах: стиль не подошёл
        raise StyleBroken(f"{type(e).__name__}: {e}") from e
    return [(key, to_rich(markup)) for key, markup in out]

