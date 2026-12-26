"""Стили списков (литература 8.4 и 8.7): одна функция render для окна «Список» и для инструмента.

Девять стилей из коробки: шесть файлов CSL в amemo/packs/csl/styles и три редакции своего форматтера ГОСТ. Стиль
gost-… печатает amemo/cite/gost.py, остальные — amemo/cite/csl.py. Ответ один и тот же: строка (текст, HTML,
LaTeX) и пометки. Пометки (no_year, draft, translit) видны в окне и в скопированный текст не попадают: в тексте строки их нет.

Таблица bib_style (0075): строка стиля из коробки появляется, когда его убрали или когда им сделали список;
added — стиль человека, с тем же id закрывает стиль из коробки. Последний выбор — самый поздний used_at среди
стилей таблицы; его нет — «Elsevier», нет и его — первый стиль таблицы. Убранный или незнакомый стиль —
StyleUnknown (style_unknown) со списком имён: молча другой стиль не ставится.
"""
from __future__ import annotations

from dataclasses import dataclass
from importlib.resources import files
from typing import Callable

from . import csl, gost, translit
from .rich import Rich, thebibliography

DEFAULT = "elsevier-with-titles"


@dataclass(frozen=True)
class Style:
    id: str
    name: str                    # имя на экране (у ГОСТ одно для двух языков, у «Elsevier, автор и год» — свои)
    name_en: str
    updated: str                 # дата файла или правил форматтера, ГГГГ-ММ-ДД
    file: str | None = None      # файл CSL в пакете; у ГОСТ — None
    purpose: str | None = None   # назначение ГОСТ: list, thesis, article (подпись — в словаре окна)
    sorts: bool = False          # стиль сортирует сам: выбора порядка в окне нет
    own_locale: bool = False     # у файла свой default-locale: выбора языка в окне нет


SHIPPED: tuple[Style, ...] = (
    Style("elsevier-with-titles", "Elsevier", "Elsevier", "2019-10-15", "elsevier-with-titles.csl",
          own_locale=True),
    Style("elsevier-harvard", "Elsevier, автор и год", "Elsevier, author–date", "2014-03-04",
          "elsevier-harvard.csl", sorts=True, own_locale=True),
    Style("apa", "APA 7", "APA 7", "2026-02-07", "apa.csl", sorts=True),
    Style("ieee", "IEEE", "IEEE", "2024-03-27", "ieee.csl"),
    Style("nlm-citation-sequence", "Vancouver", "Vancouver", "2026-01-07", "nlm-citation-sequence.csl"),
    Style("chicago-author-date", "Chicago 18", "Chicago 18", "2025-02-09", "chicago-author-date.csl", sorts=True),
    Style("gost-2018", "ГОСТ Р 7.0.100-2018", "GOST R 7.0.100-2018", gost.RULES_DATE, purpose="list"),
    Style("gost-2003", "ГОСТ 7.1-2003", "GOST 7.1-2003", gost.RULES_DATE, purpose="thesis"),
    Style("gost-2008", "ГОСТ Р 7.0.5-2008", "GOST R 7.0.5-2008", gost.RULES_DATE, purpose="article"),
)
BY_ID = {s.id: s for s in SHIPPED}
ALIASES = {"vancouver": "nlm-citation-sequence"}       # прежние имена файлов хранилища CSL


class StyleUnknown(Exception):
    """Стиля нет среди стилей таблицы: убран или незнаком. names — имена, которые есть."""
    code = "style_unknown"

    def __init__(self, style: str, names: list[str]):
        super().__init__(f"style {style!r} is not in the table of styles: {', '.join(names)}")
        self.style, self.names = style, names


StyleBroken = csl.StyleBroken


def path(style: Style):
    return files("amemo").joinpath(f"packs/csl/styles/{style.file}")


def _rows(conn) -> list[tuple]:
    if conn is None:
        return []
    return conn.execute("SELECT id, origin, name, updated, body, removed_at, used_at, locale FROM bib_style").fetchall()


def choices(conn=None) -> list[dict]:
    """Стили таблицы по порядку: из коробки (кроме убранных), потом добавленные человеком."""
    rows = _rows(conn)
    removed = {r[0] for r in rows if r[1] == "shipped" and r[5] is not None}
    added = {r[0]: r for r in rows if r[1] == "added" and r[5] is None}
    out = []
    for s in SHIPPED:
        if s.id in added or s.id in removed:
            continue
        out.append({"id": s.id, "origin": "shipped", "name": s.name, "name_en": s.name_en, "updated": s.updated,
                    "purpose": s.purpose, "sorts": s.sorts, "own_locale": s.own_locale})
    for style_id, r in sorted(added.items(), key=lambda kv: (kv[1][2] or kv[0]).casefold()):
        out.append({"id": style_id, "origin": "added", "name": r[2] or style_id, "name_en": r[2] or style_id,
                    "updated": r[3].isoformat() if r[3] else None, "purpose": None,
                    "sorts": _sorts(r[4]), "own_locale": bool(r[7] or csl.default_locale(r[4] or ""))})
    return out


def _sorts(body: str | None) -> bool:
    if not body:
        return False
    tail = body[body.find("<bibliography"):] if "<bibliography" in body else ""
    return "<sort" in tail


def last(conn=None) -> str:
    """Стиль, с которым открывается окно: последний выбор, иначе «Elsevier», иначе первый стиль таблицы."""
    table = choices(conn)
    ids = [c["id"] for c in table]
    used = sorted((r for r in _rows(conn) if r[6] is not None and r[0] in ids), key=lambda r: r[6], reverse=True)
    if used:
        return used[0][0]
    return DEFAULT if DEFAULT in ids else ids[0]


def use(conn, style_id: str) -> None:
    """Стилем сделан список: used_at — сейчас (строка стиля из коробки появляется при первом списке)."""
    style_id = ALIASES.get(style_id, style_id)
    found = next((c for c in choices(conn) if c["id"] == style_id), None)
    if found is None:
        raise StyleUnknown(style_id, [c["id"] for c in choices(conn)])
    conn.execute("INSERT INTO bib_style (id, origin, name, updated, used_at) VALUES (%s, %s, %s, %s, now()) "
                 "ON CONFLICT (id, origin) DO UPDATE SET used_at = now()",
                 (style_id, found["origin"], found["name"], found["updated"]))


def _marks(card: dict) -> list[str]:
    bib = card.get("bib") or {}
    marks = [] if gost.year(bib.get("issued")) else ["no_year"]
    if card.get("status") == "draft":
        marks.append("draft")
    return marks


def render(cards: list[dict], style: str, *, order: str = "cited", lang: str = "en", latin: bool = False, conn=None,
           added: dict | None = None, progress: Callable[[int], None] | None = None) -> dict:
    """Список карточек стилем style. cards — [{id, bib, bib_en?, key?, status?}] в порядке цитирования; order — cited
    или alpha (у стиля, который сортирует сам, не действует); lang — en или ru, язык слов стиля CSL без своего языка
    (стили ГОСТ берут язык каждой карточки); latin — «Латиницей» (только стиль CSL, раздел 8.5). added — стиль
    человека {id, body, sorts}, когда таблицы нет (отдельный процесс, amemo/cite/worker.py); progress(n) — сколько
    строк готово. Ответ: {style, sorts, cyrillic, lines: [{id, text, html, latex, marks}], latex}."""
    style = ALIASES.get(style, style)
    table = {c["id"]: c for c in choices(conn)}
    if added:
        table[added["id"]] = {"id": added["id"], "origin": "added", "sorts": bool(added.get("sorts"))}
    if style not in table:
        raise StyleUnknown(style, list(table))
    picked = table[style]
    by_id = {str(c["id"]): c for c in cards}
    gost_style = style.startswith("gost-") and picked["origin"] == "shipped"
    cyrillic = any(translit.cyrillic_card(c.get("bib") or {}) for c in cards)
    extra: dict[str, str] = {}
    machine: set[str] = set()
    if gost_style:
        ordered = gost.order(cards, order, style) if order == "alpha" else list(cards)
        lines = []
        for c in ordered:
            lines.append((str(c["id"]), gost.line(c["bib"], style)))
            if progress and len(lines) % 100 == 0:
                progress(len(lines))
    else:
        entries = []
        for c in cards:
            bib = c["bib"]
            if latin:
                bib, by_machine, note = translit.romanize(bib, c.get("bib_en"))
                if by_machine:
                    machine.add(str(c["id"]))
                if note:
                    extra[str(c["id"])] = note
            entries.append((str(c["id"]), bib))
        if order == "alpha" and not picked["sorts"]:
            entries.sort(key=lambda e: gost.sort_key(_sort_text(e[1])))
        if added:
            source, own = added["body"].encode("utf-8"), bool(csl.default_locale(added["body"]))
        elif picked["origin"] == "shipped":
            source, own = str(path(BY_ID[style])), BY_ID[style].own_locale
        else:
            body = next(r[4] for r in _rows(conn) if r[0] == style and r[1] == "added")
            source, own = body.encode("utf-8"), bool(csl.default_locale(body))
        locale = None if own else ("ru-RU" if lang == "ru" else "en-US")
        lines = csl.render(entries, source, style_id=style, locale=locale)
        lines = [(key, _with_note(r, extra[key]) if key in extra else r) for key, r in lines]
    if progress:
        progress(len(lines))
    keyed = [(_key(by_id[key]), r) for key, r in lines]
    return {"style": style, "sorts": picked["sorts"], "cyrillic": cyrillic,
            "lines": [{"id": key, "text": r.text(), "html": r.html(), "latex": r.latex(),
                       "marks": _marks(by_id[key]) + (["translit"] if key in machine else [])} for key, r in lines],
            "latex": thebibliography(keyed)}


def _with_note(line: Rich, note: str) -> Rich:
    """«(In Russ.)» в конце строки, после точки стиля."""
    out = Rich(list(line.parts))
    return out.add(f" ({note})" if out.text().rstrip().endswith(".") else f". ({note})")


def _key(card: dict) -> str:
    """Метка карточки для \\bibitem; карточка без метки (старше lit-22) — метка по правилу, без записи в базу."""
    from . import citekeys
    bib = card.get("bib") or {}
    return str(card.get("key") or bib.get("citation-key") or citekeys.make(bib, set()))


def _sort_text(bib: dict) -> str:
    for person in bib.get("author") or bib.get("editor") or []:
        if isinstance(person, dict) and (person.get("family") or person.get("literal")):
            return str(person.get("family") or person.get("literal"))
    return str(bib.get("title") or "")
