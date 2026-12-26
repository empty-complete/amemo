"""Карточки в облачном кристалле (литература, lit-32; спецификация 2026-12-24-amemo-literature-design, 10.8, 10.9).

meet — одна работа с двух компьютеров: своя карточка и карточка местной копии облачного кристалла с тем же ключом
работы (раздел 5.8) становятся парой version_pair; карточка не отправляется, ссылка edition уходит с id облачной
(sync_ids.held уже знает пару). Пару ставит предпросмотр публикации («Уже есть в облаке: 1») и ответ сервера
card_exists при отправке.

same, changed, newer, clash — пара карточек сравнивается по полям в виде для отправки (cards.wire): смена
происхождения, новая метка, местная аннотация — не отличие. Отличие, сделанное машиной, не даёт вопроса: сводка
кристалла считает строки «Документы: N изменено» (своя ушла вперёд), «Документы: N новее» (облачная ушла вперёд),
«Нужно посмотреть: N» (обе стороны изменили одно поле по-разному). Изменённые с обеих сторон разные поля
объединяются по полям (merged) и идут в «изменено»."""
from __future__ import annotations

import uuid
from collections.abc import Iterable

from . import card_pairs, cards

BLOCKS = ("bib", "bib_en")


def _wire(payload: dict | None) -> dict:
    """Поля карточки, которые сравниваются: bib и bib_en в виде для отправки, без bib_by и метки."""
    if not isinstance(payload, dict):
        return {}
    body = cards.wire(payload)
    return {name: dict(body.get(name) or {}) for name in BLOCKS}


def is_card(payload: dict | None) -> bool:
    return isinstance(payload, dict) and cards.is_card(payload.get("kind"), payload)


def same(a: dict | None, b: dict | None) -> bool:
    """Две карточки не отличаются в виде для отправки."""
    return _wire(a) == _wire(b)


def _fields(body: dict) -> dict[tuple[str, str], object]:
    return {(block, name): value for block in BLOCKS for name, value in (body.get(block) or {}).items()}


def diff(base: dict | None, body: dict | None) -> dict[tuple[str, str], object]:
    """Поля (блок, имя), которые body изменил против base: новое значение (None — поле убрано)."""
    old, new = _fields(_wire(base)), _fields(_wire(body))
    return {key: new.get(key) for key in old.keys() | new.keys() if old.get(key) != new.get(key)}


def classify(base: dict | None, own: dict | None, cloud: dict | None) -> str:
    """same, changed (ушла вперёд своя или обе по разным полям), newer (ушла вперёд облачная) или clash (обе изменили
    одно поле по-разному). Без увиденного текста основой служит облачный: своя отличается — changed."""
    if same(own, cloud):
        return "same"
    if base is None:
        return "changed"
    mine, theirs = diff(base, own), diff(base, cloud)
    if not theirs:
        return "changed"
    if not mine:
        return "newer"
    if any(key in theirs and theirs[key] != value for key, value in mine.items()):
        return "clash"
    return "changed"


def merged(base: dict | None, own: dict, cloud: dict) -> dict:
    """Своя карточка с полями, которые изменила облачная (своих изменений у этих полей нет): объединение по полям.
    clash сюда не попадает — его решает человек."""
    body = {**own, **{block: dict(own.get(block) or {}) for block in BLOCKS if block in own or block in cloud}}
    for (block, name), value in diff(base, cloud).items():
        if (block, name) in diff(base, own):
            continue
        if value is None:
            body.get(block, {}).pop(name, None)
        else:
            body.setdefault(block, {})[name] = value
    return {k: v for k, v in body.items() if not (k == "bib_en" and not v)}


def counts(rows: Iterable[tuple[dict | None, dict | None, dict | None]]) -> dict[str, int]:
    """Строки сводки по парам (base, own, cloud): {changed, newer, clash}."""
    out = {"changed": 0, "newer": 0, "clash": 0}
    for base, own, cloud in rows:
        what = classify(base, own, cloud)
        if what in out:
            out[what] += 1
    return out


# --- одна работа с двух компьютеров ---

def same_work(a: dict, b: dict) -> bool:
    """Две карточки (card_pairs._card) — одна работа: общий ключ работы (DOI, arXiv, ISBN двух книг, обозначение
    с годом, патент с кодом вида), тот же тип и согласное название. Доверие ключа и файлы не нужны: у карточки
    облачного кристалла происхождения машины нет (10.3), а файлы двух компьютеров разные."""
    ka = {(k, v) for k, v, _ in a["keys"]}
    kb = {(k, v) for k, v, _ in b["keys"]}
    work = [(k, v) for k, v in ka & kb if k in card_pairs.WORK_KEYS and card_pairs._work_key(k, v, a, b)]
    return bool(work) and card_pairs.types_agree(a["bib"], b["bib"]) and card_pairs.titles_agree(a, b)


def find(conn, crystal, card) -> uuid.UUID | None:
    """Карточка местной копии кристалла crystal, которая та же работа, что своя карточка card; иначе None."""
    me = card_pairs._card(conn, uuid.UUID(str(card)))
    if me is None:
        return None
    rows = conn.execute(
        "SELECT DISTINCT k2.atom_id FROM card_key k1 JOIN card_key k2 ON k2.kind = k1.kind AND k2.value = k1.value "
        "JOIN atom a ON a.id = k2.atom_id WHERE k1.atom_id = %s AND a.crystal = %s AND k2.atom_id <> k1.atom_id "
        "ORDER BY 1", (me["id"], uuid.UUID(str(crystal)))).fetchall()
    for (other_id,) in rows:
        other = card_pairs._card(conn, other_id)
        if other is not None and same_work(me, other):
            return other_id
    return None


def meet(conn, crystal, card, cloud=None) -> uuid.UUID | None:
    """Пара своей карточки с карточкой кристалла: названной (cloud — id ответа card_exists, уже в местной копии) или
    найденной по ключам. Человек сказал «Это разные» — пары нет. Вернуть id облачной карточки или None."""
    from .versions import store

    crystal, card = uuid.UUID(str(crystal)), uuid.UUID(str(card))
    other = uuid.UUID(str(cloud)) if cloud is not None else find(conn, crystal, card)
    if other is None:
        return None
    row = conn.execute("SELECT coalesce(origin, id) FROM atom WHERE id = %s AND crystal = %s",
                       (other, crystal)).fetchone()
    if row is None:
        return None
    pair = conn.execute("SELECT cloud, different FROM version_pair WHERE mine = %s AND crystal = %s",
                        (card, crystal)).fetchone()
    if pair is not None and pair[1] is not None:
        return None
    if pair is not None and pair[0] is not None:
        return pair[0]
    store.make_pair(conn, card, crystal, row[0], other, "publish")
    return other
