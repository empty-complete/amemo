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


def pick(style: str, ids) -> str:
    """The id that prints: a style of the table under this id first (a person's own vancouver.csl), the alias only
    for an old name that the table does not hold."""
    return style if style in ids else ALIASES.get(style, style)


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
    return conn.execute("SELECT id, origin, name, updated, body, removed_at, used_at, locale, parent "
                        "FROM bib_style").fetchall()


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
                    "sorts": _sorts(_parent_body(rows, r[8]) if r[8] else r[4]),
                    "own_locale": bool(r[7] or csl.default_locale(r[4] or ""))})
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


def _mark(conn, found: dict, column: str) -> None:
    """column (used_at или removed_at) — сейчас. У добавленного стиля строка с файлом уже есть, и новой без файла
    CHECK не пропустит ещё до ON CONFLICT; у стиля из коробки строка появляется здесь."""
    if found["origin"] == "added":
        conn.execute(f"UPDATE bib_style SET {column} = now() WHERE id = %s AND origin = 'added'", (found["id"],))
        return
    conn.execute(f"INSERT INTO bib_style (id, origin, name, updated, {column}) VALUES (%s, 'shipped', %s, %s, now()) "
                 f"ON CONFLICT (id, origin) DO UPDATE SET {column} = now()",
                 (found["id"], found["name"], found["updated"]))


def use(conn, style_id: str) -> None:
    """Стилем сделан список: used_at — сейчас (строка стиля из коробки появляется при первом списке)."""
    table = choices(conn)
    style_id = pick(style_id, {c["id"] for c in table})
    found = next((c for c in table if c["id"] == style_id), None)
    if found is None:
        raise StyleUnknown(style_id, [c["id"] for c in choices(conn)])
    _mark(conn, found, "used_at")


# --- таблица «Стили» (литература 8.7, lit-25): убрать, вернуть, вернуть исходные, добавить ---

class StyleRefused(Exception):
    """Отказ таблицы: style_last (последний стиль не убрать), style_known (такой файл уже есть), style_replace (другой
    файл с тем же именем — нужен replace), style_parent (родителя нет; parent — его имя)."""

    def __init__(self, code: str, message: str, **details):
        super().__init__(message)
        self.code, self.details = code, details


def _parent_body(rows, parent: str | None) -> str | None:
    """Файл родителя зависимого стиля: добавленный (и убранный тоже), иначе из коробки, иначе по прежнему имени."""
    if not parent:
        return None
    own = {r[0]: r[4] for r in rows if r[1] == "added" and r[4]}
    if parent in own:                                   # the person's own file under this id comes before an alias
        return own[parent]
    parent = _renamed().get(parent, ALIASES.get(parent, parent))
    if parent in own:
        return own[parent]
    shipped = BY_ID.get(parent)
    if shipped and shipped.file:
        return path(shipped).read_text(encoding="utf-8")
    return None


def has_parent(conn, parent: str) -> bool:
    """Родитель зависимого стиля есть: добавлен (хоть и убран) или в коробке."""
    return _parent_body(_rows(conn), parent) is not None


def _renamed() -> dict[str, str]:
    import json
    return json.loads(files("amemo").joinpath("packs/csl/index.json").read_text(encoding="utf-8"))["renamed"]


def source_of(conn, style_id: str) -> dict:
    """{id, body, locale} для печати добавленного стиля: зависимый печатает файл родителя со своим языком."""
    rows = _rows(conn)
    row = next((r for r in rows if r[0] == style_id and r[1] == "added" and r[4]), None)
    if row is None:
        raise StyleUnknown(style_id, [c["id"] for c in choices(conn)])
    body = _parent_body(rows, row[8]) if row[8] else row[4]
    if body is None:
        raise StyleBroken(f"needs the style {row[8]}")
    # prints: the style whose file prints, so the corrections after citeproc-py (csl._fix) follow the parent
    prints = _renamed().get(row[8], ALIASES.get(row[8], row[8])) if row[8] else style_id
    return {"id": style_id, "body": body, "locale": row[7] or csl.default_locale(row[4]), "prints": prints}


def remove(conn, style_id: str) -> dict:
    """«Убрать»: строки в таблице больше нет; последний стиль не убрать."""
    table = choices(conn)
    found = next((c for c in table if c["id"] == style_id), None)
    if found is None:
        raise StyleUnknown(style_id, [c["id"] for c in table])
    if len(table) == 1:
        raise StyleRefused("style_last", "the last style stays")
    _mark(conn, found, "removed_at")
    return found


def undo(conn, style_id: str) -> None:
    """«Вернуть» после «Стиль убран.»: последний убранный стиль с этим именем снова в таблице."""
    row = conn.execute("SELECT origin FROM bib_style WHERE id = %s AND removed_at IS NOT NULL "
                       "ORDER BY removed_at DESC LIMIT 1", (style_id,)).fetchone()
    if row is None:
        raise StyleUnknown(style_id, [c["id"] for c in choices(conn)])
    conn.execute("UPDATE bib_style SET removed_at = NULL WHERE id = %s AND origin = %s", (style_id, row[0]))


def restore(conn) -> None:
    """«Вернуть исходные»: все убранные стили из коробки снова в таблице; добавленные человеком не трогаются."""
    conn.execute("UPDATE bib_style SET removed_at = NULL WHERE origin = 'shipped' AND removed_at IS NOT NULL")


def add(conn, data: bytes, *, replace: bool = False, timeout: float | None = None) -> dict:
    """«Из файла» и «Скачать»: файл проходит пять шагов (style_file.check) и встаёт в таблицу под своим именем.
    Тот же файл уже есть — style_known; другой файл с тем же именем — style_replace, пока не replace; зависимый без
    родителя — style_parent. Ответ — строка таблицы."""
    from . import style_file
    found = style_file.read(data)
    rows = _rows(conn)
    same = next((r for r in rows if r[0] == found.id and r[1] == "added"), None)
    if same is not None and same[5] is None:
        old_hash = conn.execute("SELECT file_hash FROM bib_style WHERE id = %s AND origin = 'added'",
                                (found.id,)).fetchone()[0]
        if old_hash == found.file_hash:
            raise StyleRefused("style_known", "this style is here already", style=found.id)
        if not replace:
            raise StyleRefused("style_replace", "another file with this name is here", style=found.id)
    parent_body = _parent_body(rows, found.parent) if found.parent else None
    if found.parent and parent_body is None:
        raise StyleRefused("style_parent", f"needs the style {found.parent}", parent=found.parent,
                           name=_title(found.parent))
    style_file.check(data, parent_body=parent_body, **({"timeout": timeout} if timeout else {}))
    # the row and its first reading together: a row the table cannot read back is never committed
    with conn.transaction():
        conn.execute(
            "INSERT INTO bib_style (id, origin, name, updated, body, file_hash, parent, locale, added_at) "
            "VALUES (%s, 'added', %s, %s, %s, %s, %s, %s, now()) ON CONFLICT (id, origin) DO UPDATE SET name = "
            "EXCLUDED.name, updated = EXCLUDED.updated, body = EXCLUDED.body, file_hash = EXCLUDED.file_hash, "
            "parent = EXCLUDED.parent, locale = EXCLUDED.locale, added_at = now(), removed_at = NULL",
            (found.id, found.title, found.updated, found.body, found.file_hash, found.parent, found.locale))
        return next(c for c in choices(conn) if c["id"] == found.id)


def _title(style_id: str) -> str:
    """Название стиля по указателю («Nature») или само имя."""
    from . import style_fetch
    row = style_fetch.entry(style_id)
    return row["title"] if row else style_id


def example(conn, choice: dict, language: str) -> str:
    """Образец в настройках. Чужой файл, как при добавлении, печатает в отдельном процессе."""
    style = choice["id"]
    ru = language == "ru"
    bib = {"type": "article-journal", "language": language, "issued": {"date-parts": [[2020]]},
           "author": [{"family": "Иванов" if ru else "Ivanov", "given": "А. В." if ru else "A. V."}],
           "title": "Изгиб стекла" if ru else "Bending glass", "page": "34-40", "issue": "3",
           "container-title": "Стекло" if ru else "Glass"}
    cards = [{"id": "sample", "bib": bib}]
    try:
        if choice["origin"] == "added":
            from . import worker
            out = worker.run_now({"cards": cards, "style": style, "order": "cited", "language": language,
                                  "added": source_of(conn, style)}, timeout=3)
        else:
            out = render(cards, style, lang=language)
        return out["lines"][0]["text"] if out["lines"] else ""
    except StyleBroken:
        return ""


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
    table = {c["id"]: c for c in choices(conn)}
    if added:
        table[added["id"]] = {"id": added["id"], "origin": "added", "sorts": bool(added.get("sorts"))}
    style = pick(style, table)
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
        if not added and picked["origin"] == "added":
            added = source_of(conn, style)
        if added:
            source = added["body"].encode("utf-8")
            own = added.get("locale") or csl.default_locale(added["body"])
        else:
            source, own = str(path(BY_ID[style])), BY_ID[style].own_locale
        # a dependent style prints by its parent's file with its own default-locale
        locale = (own if isinstance(own, str) else None) if own else ("ru-RU" if lang == "ru" else "en-US")
        prints = (added or {}).get("prints") or style
        lines = csl.render(entries, source, style_id=ALIASES.get(prints, prints), locale=locale)
        lines = [(key, _with_note(r, extra[key]) if key in extra else r) for key, r in lines]
    if progress:
        progress(len(lines))
    # one \bibitem for each name the article used for a card
    keyed = [(name, r) for key, r in lines for name in _names(by_id[key])]
    return {"style": style, "sorts": picked["sorts"], "cyrillic": cyrillic,
            "lines": [{"id": key, "text": r.text(), "html": r.html(), "latex": r.latex(),
                       "marks": _marks(by_id[key]) + (["translit"] if key in machine else [])} for key, r in lines],
            "latex": thebibliography(keyed)}


def _with_note(line: Rich, note: str) -> Rich:
    """«(In Russ.)» в конце строки, после точки стиля."""
    out = Rich(list(line.parts))
    return out.add(f" ({note})" if out.text().rstrip().endswith(".") else f". ({note})")


def _names(card: dict) -> list[str]:
    from . import citekeys
    first = _key(card)
    return [first, *dict.fromkeys(k for k in card.get("keys") or () if citekeys.valid(k) and k != first)]


def _key(card: dict) -> str:
    """Метка карточки для \\bibitem; карточка без метки (старше lit-22) — метка по правилу, без записи в базу."""
    from . import citekeys
    bib = card.get("bib") or {}
    for key in (card.get("key"), bib.get("citation-key")):
        if citekeys.valid(key):         # a label of a received body is not trusted: \bibitem{x} \input{…} stays out
            return str(key)
    return citekeys.make(bib, set())


def _sort_text(bib: dict) -> str:
    for person in bib.get("author") or bib.get("editor") or []:
        if isinstance(person, dict) and (person.get("family") or person.get("literal")):
            return str(person.get("family") or person.get("literal"))
    return str(bib.get("title") or "")
