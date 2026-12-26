"""Проверка файла стиля до таблицы «Стили» (литература 8.7, lit-25): пять шагов, любой не прошёл — StyleBroken
(«Стиль не подошёл.»), и ничего не записано.

1. Не больше 1 МБ.
2. Любое объявление DOCTYPE — отказ; разбор без сети, без DTD и без сущностей.
3. Корень — style в пространстве имён CSL, version 1.0, есть название и id. Независимый стиль — с разделом
   bibliography; зависимый — со ссылкой independent-parent (печатает родитель). CSL-M и CSL 0.8 не подходят.
4. Макросы не ссылаются по кругу.
5. Пробный список: пять карточек набора amemo (cite/trial.json), отдельным процессом, не дольше TRIAL секунд.
   Ошибка, пустые строки или остановка — отказ. Зависимый стиль пробуется на файле родителя.

Адреса внутри файла никогда не открываются. Предела на число узлов нет: раздувание останавливает время шага 5.
"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from datetime import date
from importlib.resources import files

from .csl import StyleBroken

MAX = 1 << 20
TRIAL = 10.0
NS = "http://purl.org/net/xbiblio/csl"
_Q = "{" + NS + "}"
_DOCTYPE = re.compile(rb"<!\s*DOCTYPE", re.IGNORECASE)


@dataclass
class Checked:
    id: str
    title: str
    updated: str | None
    parent: str | None           # id родителя зависимого стиля
    locale: str | None           # default-locale файла
    authors: list[str]
    body: str
    file_hash: str


def _parse(data: bytes):
    from lxml import etree
    if len(data) > MAX:
        raise StyleBroken("the file is larger than 1 MB")
    if _DOCTYPE.search(data):
        raise StyleBroken("a DOCTYPE declaration")
    parser = etree.XMLParser(resolve_entities=False, no_network=True, load_dtd=False, dtd_validation=False,
                             huge_tree=False, remove_comments=True)
    try:
        return etree.fromstring(data, parser)
    except etree.XMLSyntaxError as e:
        raise StyleBroken(f"not XML: {e}") from None


def _cycle(root) -> str | None:
    """Имя макроса, который ведёт по кругу, или None."""
    calls: dict[str, set[str]] = {}
    for macro in root.iter(f"{_Q}macro"):
        name = macro.get("name") or ""
        calls[name] = {el.get("macro") for el in macro.iter() if el is not macro and el.get("macro")}
    state: dict[str, int] = {}

    def visit(name: str) -> str | None:
        if state.get(name) == 1:
            return name
        if state.get(name) == 2 or name not in calls:
            return None
        state[name] = 1
        for nxt in calls[name]:
            if (found := visit(nxt)) is not None:
                return found
        state[name] = 2
        return None
    for name in calls:
        if (found := visit(name)) is not None:
            return found
    return None


def _date(text: str) -> str | None:
    """The date of <updated> when it is one: «infinity» or a year 20022 would be stored by PostgreSQL and then
    break every read of the table; such a date is dropped, the style is still good."""
    try:
        return date.fromisoformat(text).isoformat()
    except ValueError:
        return None


def read(data: bytes) -> Checked:
    """Шаги 1–4: что это за стиль. Без пробного списка."""
    root = _parse(data)
    if root.tag != f"{_Q}style" or root.get("version") != "1.0":
        raise StyleBroken("not a CSL 1.0 style")
    info = root.find(f"{_Q}info")
    title = (info.findtext(f"{_Q}title") or "").strip() if info is not None else ""
    ident = (info.findtext(f"{_Q}id") or "").strip() if info is not None else ""
    if not title or not ident:
        raise StyleBroken("a style without a title or an id")
    parent = None
    for link in info.findall(f"{_Q}link"):
        if link.get("rel") == "independent-parent":
            parent = _short(link.get("href") or "")
    if parent is None and root.find(f"{_Q}bibliography") is None:
        raise StyleBroken("a style without a bibliography")
    if (looped := _cycle(root)) is not None:
        raise StyleBroken(f"the macro {looped!r} calls itself")
    authors = [(a.findtext(f"{_Q}name") or "").strip() for a in info.findall(f"{_Q}author")]
    updated = _date((info.findtext(f"{_Q}updated") or "").strip()[:10])
    return Checked(id=_short(ident), title=title, updated=updated, parent=parent, locale=root.get("default-locale"),
                   authors=[a for a in authors if a], body=data.decode("utf-8"),
                   file_hash=hashlib.sha256(data).hexdigest())


def _short(url: str) -> str:
    """http://www.zotero.org/styles/nature → nature; имя без адреса остаётся собой."""
    return url.rstrip("/").rsplit("/", 1)[-1].removesuffix(".csl")


def trial_cards() -> list[dict]:
    data = json.loads(files("amemo").joinpath("cite/trial.json").read_text(encoding="utf-8"))
    return [{"id": f"t{i}", "bib": bib} for i, bib in enumerate(data["cards"])]


def check(data: bytes, *, parent_body: str | None = None, timeout: float = TRIAL) -> Checked:
    """Все пять шагов. parent_body — файл родителя зависимого стиля (его ищет вызывающий: таблица, коробка)."""
    from . import worker
    found = read(data)
    body = parent_body if found.parent else found.body
    if body is None:
        raise StyleBroken(f"needs the style {found.parent}")
    payload = {"cards": trial_cards(), "style": found.id, "order": "cited", "language": "en",
               "added": {"id": found.id, "body": body, "locale": found.locale}}
    worker.run_now(payload, timeout=timeout)
    return found
