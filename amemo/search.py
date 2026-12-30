"""Поисковая проекция: нормализация марок и детерминированный текст текущей ревизии.

Содержимое источников и технические ссылки сюда не копируются. Веса A–D сохраняются отдельно,
чтобы PostgreSQL мог ранжировать подпись выше пояснения, а пояснение — выше контекста.

Языки (amemo.lang): слоты ru и языконезависимый текст (содержимое, aliases, марки) индексируются конфигурацией
russian, слоты en — english; запрос идёт на обеих (lang.tsquery). Документ эмбеддинга — по весам сначала ru, затем
en: у записи без en он тот же, что до появления слота en в индексе, и векторы не пересчитываются. Фрагмент находки
строится из текста на языке выдачи (shown_text). PROJECTION — версия проекции: db.prepare перестраивает поиск
базы, у которой meta.search_projection меньше (ensure_projection).

Вместе с поиском строятся названия записи для поиска дубликатов (record_name, amemo/names.py: keys): кандидаты
одного вида находятся одним запросом по индексу.
"""
from __future__ import annotations

import re
import unicodedata
import uuid
from dataclasses import dataclass
from typing import Literal

import psycopg
from psycopg.types.json import Jsonb

from . import authorship, lang as lang_, names, sources, textform, visibility

SEARCH_TEXT_VERSION = 1
UNICODE_CASE_PROJECTION = 3          # с этой версии FTS приводит текст к нижнему регистру до разбора
RECORD_NAME_PROJECTION = 5           # с этой версии проекция пишет и названия записей (record_name, дубликаты)
PROJECTION = RECORD_NAME_PROJECTION
PROJECTION_LOCK = 0x616D656D00000005  # pg_advisory_xact_lock перестройки при старте: «amemo» + 5 (1–4 заняты)
SHOWN_SKIP = ("property", "quantity_kind", "unit")     # ключи величины: в фрагмент находки не идут
Target = Literal["atom"]          # запись одна — атом; "entity" принимается как устаревшее имя (до 0.3.0)
_UUID = re.compile(r"(?:atm:|ent:|obj:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)


@dataclass(frozen=True)
class SearchText:
    weighted: dict[str, tuple[str, ...]]     # конфигурация russian: слоты ru и языконезависимый текст
    document: str
    codes: tuple[str, ...]
    english: dict[str, tuple[str, ...]]      # конфигурация english: слоты en (без фрагментов, что уже в weighted)


def normalize_code(value: str) -> str:
    """Марка для точного и префиксного поиска; дефис между буквами, в отличие от цитат, сохраняется."""
    if not isinstance(value, str) or not value.strip():
        raise ValueError("a code must be a non-empty string")
    # sources.normalize склеивает переносы слов. Сначала ставим вокруг тире пробелы:
    # для normalize это уже не перенос, а после нормализации пробелы вокруг марочных знаков убираем.
    protected = "".join(" - " if unicodedata.category(ch) == "Pd" or ch == "−" else ch
                        for ch in unicodedata.normalize("NFC", value))
    normalized, _ = sources.normalize(protected)
    normalized = re.sub(r"\s*-\s*", "-", normalized)
    normalized = re.sub(r"\s*\.\s*", ".", normalized)
    normalized = re.sub(r"\s+", " ", normalized).strip()
    if not normalized:
        raise ValueError("a code must be a non-empty string")
    return normalized


def _slot(value, slot: str) -> list[str]:
    if isinstance(value, dict) and isinstance(value.get(slot), str):
        return [value[slot]]
    return []


def _content_strings(value, shown: bool = False, lang: str | None = None) -> list[str]:
    """Строки содержимого в стабильном порядке; порядок списков значим, порядок JSON-ключей — нет.
    shown — текст на одном языке: у вложенного LangString (только ключи ru, en) — один слот по lang.pick; коды
    словаря и единица без своего числа (SHOWN_SKIP) — не слова для чтения."""
    if isinstance(value, str):
        return [] if _UUID.fullmatch(value) else [value]
    if isinstance(value, dict):
        if shown and value and set(value) <= set(lang_.LANGS):
            text = lang_.pick(value, lang)
            return [text] if text else []
        out = []
        for key in sorted(value):
            if not (shown and key in SHOWN_SKIP):
                out.extend(_content_strings(value[key], shown, lang))
        return out
    if isinstance(value, list):
        out = []
        for item in value:
            out.extend(_content_strings(item, shown, lang))
        return out
    return []


def _parts(payload: dict, target: Target, text) -> tuple[list[str], list[str], list[str], list[str]]:
    """LangString-поля тела по весам A–D; text(LangString) → строки одного слота или выбранного языка. Одинаково для
    любой записи: пустое поле ничего не добавляет. Порядок — как у whole_text: когда слова старой записи переходят из
    description в пустой body, документ поиска остаётся буква в букву тем же (вектор не пересчитывается), а вес слов
    поднимается с C до B."""
    a = text(payload.get("label"))
    b = text(payload.get("summary_plain")) + [textform.link_words(t) for t in text(payload.get("body"))]
    c = [textform.link_words(t) for t in text(payload.get("description"))]
    return a, b, c, text(payload.get("retrieval_context"))


def _fragments(values) -> tuple[str, ...]:
    out = []
    seen = set()
    for value in values:
        if not isinstance(value, str):
            continue
        text = unicodedata.normalize("NFC", value).strip()
        if text and text not in seen:
            seen.add(text)
            out.append(text)
    return tuple(out)


def search_text(payload: dict, target: Target) -> SearchText:
    """Тело ревизии → взвешенные части, плоский документ для эмбеддинга и нормализованные марки."""
    if target not in ("atom", "entity"):
        raise ValueError(f"unknown record target {target!r}")
    a, b, c, d = _parts(payload, target, lambda value: _slot(value, "ru"))
    c = c + _content_strings(payload.get("content", {}))
    raw_codes = payload.get("codes") or []
    # aliases в спецификации идут перед марками; порядок частей D фиксируем независимо от порядка полей.
    d = list(payload.get("aliases") or []) + list(raw_codes) + d
    weighted = {weight: _fragments(parts) for weight, parts in zip("ABCD", (a, b, c, d))}
    english = {weight: tuple(f for f in _fragments(parts) if f not in weighted[weight])
               for weight, parts in zip("ABCD", _parts(payload, target, lambda value: _slot(value, "en")))}
    document = " ".join(fragment for weight in "ABCD" for fragment in (*weighted[weight], *english[weight]))
    codes = tuple(sorted({normalize_code(code) for code in raw_codes if isinstance(code, str) and code.strip()}))
    return SearchText(weighted, document, codes, english)


def shown_text(payload: dict, target: Target, lang: str | None = None) -> str:
    """Текст записи на одном языке — каждое LangString-поле одним слотом по lang.pick(…, lang); порядок — как у
    документа search_text, без кодов словаря (SHOWN_SKIP) и без марок и синонимов, которые в тексте уже есть (без учёта
    регистра). Из него строится фрагмент находки."""
    if target not in ("atom", "entity"):
        raise ValueError(f"unknown record target {target!r}")

    def text(value) -> list[str]:
        picked = lang_.pick(value, lang) if isinstance(value, dict) else None
        return [picked] if picked else []

    a, b, c, d = _parts(payload, target, text)
    c = c + _content_strings(payload.get("content", {}), shown=True, lang=lang)
    said = " ".join([*a, *b, *c]).casefold()
    d = [name for name in [*(payload.get("aliases") or []), *(payload.get("codes") or [])] if isinstance(name, str)
         and not re.search(rf"(?<!\w){re.escape(name.casefold())}(?!\w)", said)] + d
    return " ".join(fragment for parts in (a, b, c, d) for fragment in _fragments(parts))


# --- текст записи ---

# Виды, чей шаблон сам называет description: у отклонения body — «что не так», description — «решили», это два разных
# поля. У остальных видов description — старое место того же текста. Держит tests/test_main_text.py; то же в вебе —
# web/src/ui/textOf.ts.
OWN_DESCRIPTION = frozenset({"deviation"})
# Названия этих двух полей — те же, что на странице записи (teamwork.deviation.* в web/src/i18n).
PART_NAMES = {"ru": {"body": "Что не так", "description": "Решили"},
              "en": {"body": "What is wrong", "description": "Decided"}}
_BREAK = re.compile(r"\n(?:[^\S\n]*\n)+")        # пустые строки между абзацами
_BLOCK = re.compile(r"\s*(?:[#>|`$]|[-*+]\s|\d+[.)]\s)")        # начало списка, таблицы, цитаты — с новой строки


def own_description(payload: dict) -> bool:
    """body и description у этой записи — два поля со своими названиями, а не один текст в двух местах."""
    return payload.get("kind") in OWN_DESCRIPTION


# правка оформления (amemo/textform.py) меняет вид тире, убирает невидимые знаки и пробел перед запятой, а не слова
_DASHES = re.compile(r"[-–—−]+")
_LOOSE = re.compile(r"[\ufeff\u00ad\u200b\u2060]|(?<!\s)\s+(?=[,;!?.](?:\s|$))")


def _paragraphs(text: str) -> list[str]:
    return [" ".join(_DASHES.sub("-", _LOOSE.sub("", part.strip().removesuffix("…"))).split()).removesuffix(".")
            for part in _BREAK.split(text.strip())]


def same_text(a: str, b: str) -> bool:
    """Те же слова: оформление, последняя точка и многоточие не считаются."""
    return _paragraphs(a) == _paragraphs(b)


def _holds(text: str, part: str) -> bool:
    """В тексте уже есть все абзацы part подряд."""
    whole, own = _paragraphs(text), _paragraphs(part)
    return any(whole[i:i + len(own)] == own for i in range(len(whole) - len(own) + 1))


def shares(text: str, part: str) -> bool:
    """В тексте есть хотя бы один абзац из part."""
    return not {p for p in _paragraphs(part) if p}.isdisjoint(_paragraphs(text))


def text_fields(payload: dict, language: str | None = None) -> tuple[str, ...]:
    """Поля, из которых складывается текст записи на языке language (lang.pick), по порядку: body, description или
    оба. Одно, когда другого нет или его слова в нём уже есть; у вида со своим description заполненные — оба."""
    body, other = (lang_.pick(payload.get(field), language) or "" for field in ("body", "description"))
    if not other.strip():
        return ("body",) if body.strip() else ()
    if not body.strip():
        return ("description",)
    if not own_description(payload):
        if _holds(body, other):
            return ("body",)
        if _holds(other, body):
            return ("description",)
    return ("body", "description")


def whole_text(payload: dict, language: str | None = None) -> str:
    """Слова записи на языке language, ничего не пропуская: поля text_fields через пустую строку; «» — текста нет."""
    return "\n\n".join(lang_.pick(payload[field], language) or "" for field in text_fields(payload, language))


def main_text(payload: dict, language: str | None = None) -> str:
    """Текст записи для чтения рядом с её названием: whole_text без первого абзаца, если он повторяет название.
    У вида со своим description каждое поле названо: «Что не так: …», «Решили: …»."""
    if own_description(payload):
        names = PART_NAMES[lang_.order(language)[0]]
        parts: list[str] = []
        for field in text_fields(payload, language):
            text = lang_.pick(payload[field], language) or ""
            parts.append(f"{names[field]}:" + ("\n\n" if _BLOCK.match(text) else " ") + text.strip("\n"))
        return "\n\n".join(parts)
    text = whole_text(payload, language)
    title = lang_.pick(payload.get("label"), language) or ""
    first, *rest = _BREAK.split(text.lstrip(), maxsplit=1)
    if not title.strip() or not same_text(first, title):
        return text
    return rest[0] if rest and rest[0].strip() else ""


def one_text(payload: dict) -> dict:
    """Тело записи, у которой слова из description перешли в body: в каждом слоте — то, что на этом языке видел
    читатель (whole_text). Так пишет правка человека; description больше нет. Вид со своим description — как есть."""
    words = lang_.texts(payload.get("description"))
    if own_description(payload) or not words:
        return payload
    body: dict[str, str] = {}
    for slot, _ in (*lang_.texts(payload.get("body")), *words):
        if slot not in body and (text := whole_text(payload, slot)) not in body.values():
            body[slot] = text
    return {**{k: v for k, v in payload.items() if k != "description"}, "body": body}


def _name_keys(conn: psycopg.Connection, payload: dict, crystal=None, known: dict | None = None) -> set[str]:
    """Ключи record_name (M4 рецензии): только у видов, которые называют вещь; слова имени — только у людей.
    known — the naming of a (kind, crystal) already asked in this call (refresh_records): asked once."""
    from . import cards, vocab
    kind = payload.get("kind") or payload.get("entity_class")
    if cards.is_card(kind, payload):
        return set()               # карточка не сталкивается по названию: две «Нагрузки и воздействия» (5.7, П5.10)
    if not isinstance(kind, str):
        naming = "none"
    elif known is not None and (kind, crystal) in known:
        naming = known[(kind, crystal)]
    else:
        naming = vocab.naming(conn, kind, crystal=crystal)
        if known is not None:
            known[(kind, crystal)] = naming
    if naming == "none":
        return set()
    return {k for k in names.keys(payload) if naming == "person" or k.startswith("n:")}


def _has_record_name(conn: psycopg.Connection) -> bool:
    """Есть ли таблица record_name (0042): база, подготовленная до неё (миграция ещё не применена), пишет поиск без
    названий — их построит перестройка после миграции (PROJECTION)."""
    return conn.execute("SELECT to_regclass('record_name')").fetchone()[0] is not None


def refresh_record(conn: psycopg.Connection, target: Target, record_id) -> None:
    """Проекция одной записи из её текущей ревизии; вызывается в транзакции записи и при перестройке."""
    refresh_records(conn, target, [record_id])


def refresh_records(conn: psycopg.Connection, target: Target, record_ids) -> None:
    """The search projection of several records from their current revisions, the same rows as refresh_record of
    each: what they need is read once for all of them (current revisions, withdrawn memory, crystals, the naming of
    each kind), so a page of a first read waits for the database a few times, not several times a record."""
    if target not in ("atom", "entity"):
        raise ValueError(f"unknown record target {target!r}")
    target = "atom"
    ids = list(dict.fromkeys(record_ids))
    if not ids:
        return
    with conn.transaction():
        # the crystal of a record is needed only for its names; a base before 0032 has no such column yet
        names_ = _has_record_name(conn)
        current = {r[0]: r[1:] for r in conn.execute(
            f"SELECT c.atom_id, c.id, c.payload, c.content_hash, c.recorded_at, {'a.crystal' if names_ else 'NULL'} "
            "FROM atom_current c JOIN atom a ON a.id = c.atom_id WHERE c.atom_id = ANY(%s)", (ids,)).fetchall()}
        # Personal memory has its own partition-aware retrieval. Rebuilding the generic search index must
        # never resurrect entries removed on consent withdrawal. Older schema versions have no registry.
        if current and conn.execute("SELECT to_regclass('catalyst_memory_item')").fetchone()[0]:
            for (atom,) in conn.execute("SELECT atom FROM catalyst_memory_item WHERE atom = ANY(%s)",
                                        (list(current),)).fetchall():
                current.pop(atom, None)
        if names_:
            conn.execute("DELETE FROM record_name WHERE record_id = ANY(%s)", (ids,))
        conn.execute("DELETE FROM search_code WHERE target = %s AND record_id = ANY(%s)", (target, ids))
        gone = [i for i in ids if i not in current]
        if gone:
            conn.execute("DELETE FROM search_document WHERE target = %s AND record_id = ANY(%s)", (target, gone))
        codes, keys, naming = [], [], {}
        for record_id in ids:
            if record_id not in current:
                continue
            revision_id, payload, content_hash, recorded_at, crystal = current[record_id]
            text = search_text(payload, target)
            # конфигурация FTS → части по весам; ключ параметра — «конфигурация_вес», имена только из кода
            configs = {lang_.FTS["ru"]: text.weighted, lang_.FTS["en"]: text.english}
            parts = {}
            vectors = []
            for config, weighted in configs.items():
                for weight in "ABCD":
                    name = f"{config}_{weight.lower()}"
                    parts[name] = " ".join(weighted[weight])
                    part = lang_.tsvector(config, f"%({name})s")
                    vectors.append(f"setweight({part}, '{weight}')")
            vector = " || ".join(vectors)
            params = {"target": target, "record_id": record_id, "revision_id": revision_id,
                      "content_hash": content_hash, "document": text.document, "codes": list(text.codes),
                      "updated_at": recorded_at, **parts}
            conn.execute(
                f"INSERT INTO search_document (target, record_id, revision_id, content_hash, document, search_vector, "
                f"codes, updated_at) VALUES (%(target)s, %(record_id)s, %(revision_id)s, %(content_hash)s, "
                f"%(document)s, {vector}, %(codes)s, %(updated_at)s) ON CONFLICT (target, record_id) DO UPDATE SET "
                "revision_id = EXCLUDED.revision_id, content_hash = EXCLUDED.content_hash, "
                "document = EXCLUDED.document, search_vector = EXCLUDED.search_vector, codes = EXCLUDED.codes, "
                "updated_at = EXCLUDED.updated_at", params)
            codes += [(target, record_id, code) for code in text.codes]
            if names_:
                keys += [(record_id, key) for key in sorted(_name_keys(conn, payload, crystal, naming))]
        with conn.cursor() as cur:
            if codes:
                cur.executemany("INSERT INTO search_code (target, record_id, code) VALUES (%s, %s, %s)", codes)
            if keys:
                cur.executemany("INSERT INTO record_name (record_id, key) VALUES (%s, %s) ON CONFLICT DO NOTHING",
                                keys)


def projection_version(conn: psycopg.Connection) -> int:
    """Версия поисковой проекции в базе; без метки — самая старая."""
    row = conn.execute("SELECT value FROM meta WHERE key = 'search_projection'").fetchone()
    return row[0] if row is not None and isinstance(row[0], int) else 0


def ensure_projection(conn: psycopg.Connection) -> bool:
    """Перестроить поиск, если версия проекции в базе (meta.search_projection) меньше PROJECTION; True — перестроен.
    Под рекомендательной блокировкой транзакции: две службы, стартующие разом, не строят проекцию вдвоём."""
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (PROJECTION_LOCK,))
        if projection_version(conn) >= PROJECTION:
            return False
        rebuild_search(conn)
        conn.execute("INSERT INTO meta (key, value) VALUES ('search_projection', %s) "
                     "ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", (Jsonb(PROJECTION),))
    return True


def rebuild_search(conn: psycopg.Connection) -> int:
    """Полностью перестроить производный поиск из текущих ревизий; исходные записи не меняются."""
    with conn.transaction():
        rows = [("atom", row[0]) for row in conn.execute(
            "SELECT atom_id FROM atom_current ORDER BY atom_id").fetchall()]
        conn.execute("DELETE FROM search_code")
        conn.execute("DELETE FROM search_document")
        if _has_record_name(conn):
            conn.execute("DELETE FROM record_name")
        for target, record_id in rows:
            refresh_record(conn, target, record_id)
        return len(rows)


_CHANNEL_LIMIT = 50
# rows a channel reads when the records of all crystals may hold two versions of one record (amemo/versions): the
# versions are folded after the channel (recipes._response) and the channel is cut to _CHANNEL_LIMIT records then, so
# an uploaded base is searched as deep as one copy (view-r4-channel-limit-halves)
_CHANNEL_READ_VERSIONS = 2 * _CHANNEL_LIMIT


def _channel_limit(conn: psycopg.Connection, crystal) -> int:
    """Rows a channel reads: _CHANNEL_LIMIT, or _CHANNEL_READ_VERSIONS in many crystals when a record has a version
    in a cloud crystal. One crystal holds one version of a record; several may hold two."""
    if crystal is not None and (isinstance(crystal, (str, uuid.UUID)) or len(crystal) == 1):
        return _CHANNEL_LIMIT
    paired = conn.execute("SELECT EXISTS (SELECT 1 FROM version_pair WHERE different IS NULL "
                          "AND cloud IS NOT NULL)").fetchone()[0]
    return _CHANNEL_READ_VERSIONS if paired else _CHANNEL_LIMIT
_REF_PREFIX = {"atom": "atm"}
_TARGETS = ("atom", "entity")                       # entity — устаревшее имя атома вида семьи object (до 0.3.0)
# виды семьи object — бывшие классы сущностей: ими отвечает устаревший target=entity
from .vocab import OBJECT_CODES_FOR_RECORD
_DEFAULT_STATUSES = ("draft", "needs_review", "auto_verified", "verified")
_STATUSES = _DEFAULT_STATUSES + ("rejected", "deprecated", "superseded")


def _codes(value, name: str) -> tuple[str, ...] | None:
    """Фильтр kind (или устаревший entity_class — то же, что kind): одно значение строкой или несколько последовательностью; повторы убираются.
    None и пустой набор — без фильтра (как у lookup.list_records)."""
    if value is None:
        return None
    if isinstance(value, str):
        values = (value,)
    else:
        try:
            values = tuple(value)
        except TypeError:
            raise ValueError(f"{name} {value!r}: a code or a sequence of codes is required") from None
    for v in values:
        if not isinstance(v, str) or not v:
            raise ValueError(f"{name}: the code {v!r} — a non-empty string is required")
    return tuple(dict.fromkeys(values)) or None


def _channel_targets(target, kinds, classes) -> tuple[Target, ...]:
    """Виды записей канала: запись одна — атом. target entity (устаревший) — атомы видов семьи object."""
    if target is not None and target not in _TARGETS:
        raise ValueError(f"unknown record target {target!r}")
    return ("atom",)


def _kind_conditions(table: str, kinds, classes, conditions: list[str], params: dict, target=None,
                     cards: bool | None = None) -> None:
    """Условие вида атома: kind и устаревший entity_class сливаются в один отбор kind; устаревший target entity —
    виды семьи object. cards — карточки документов: None — только при виде document (или по доверенному ключу),
    False — никогда (проверка одинаковых записей, литература 5.7)."""
    merged = tuple(dict.fromkeys((kinds or ()) + (classes or ()))) or None
    if merged is not None:
        conditions.append("rec.kind = ANY(%(kinds)s)")
        params["kinds"] = list(merged)
    if target == "entity":
        conditions.append(f"rec.kind IN {OBJECT_CODES_FOR_RECORD}")
    if cards is False or merged is None or "document" not in merged:
        # карточка — не ответ обычного поиска (литература 5.7): только по виду document или по доверенному ключу
        known = " OR " + _CARD_KEY_MATCH if "card_keys" in params and cards is not False else ""
        conditions.append(f"(rec.kind <> 'document' OR NOT {_CARD_REVISION}{known})")


# ревизия находки — карточка (cards.is_card: вид document и блок bib); rec.kind уже document
_CARD_REVISION = "EXISTS (SELECT 1 FROM atom_revision cr WHERE cr.id = d.revision_id AND cr.payload ? 'bib')"
# запрос равен доверенному ключу карточки (card_key, литература 5.7 и 5.8)
_CARD_KEY_MATCH = ("EXISTS (SELECT 1 FROM card_key ck WHERE ck.atom_id = d.record_id AND ck.trusted "
                   "AND ck.kind || ':' || ck.value = ANY(%(card_keys)s))")


def _card_keys(conn: psycopg.Connection, query: str, params: dict) -> None:
    """Ключи карточки, которым может быть равен запрос, — в params["card_keys"]; базе без card_key (до 0071) — нет."""
    from . import cards
    found = [f"{kind}:{value}" for kind, value in cards.query_keys(query)]
    if found and conn.execute("SELECT to_regclass('card_key')").fetchone()[0] is not None:
        params["card_keys"] = found


SCOPE_DEPTH = 3                    # уровней part_of вниз от объекта: здание → система → изделие → деталь


def object_scope(conn: psycopg.Connection, entity_id) -> list:
    """Запись и её части (связи part_of к ней, вниз до SCOPE_DEPTH уровней): «в пределах объекта» — это записи
    о нём самом и о том, из чего он состоит; объект — любой атом. Приём omnigraph — обход графа внутри поиска.
    Записи, объединённые с ним (merged_into), — тоже он: тела ревизий о них не переписываются."""
    from .versions import view as versions_view
    # its versions in cloud crystals are the same record (amemo/versions): a colleague's record about the cloud row
    # is about it too
    rows = conn.execute(
        f"WITH RECURSIVE scope(id, depth) AS (SELECT %(root)s::uuid, 0 WHERE {visibility.record_sql('%(root)s::uuid')} UNION "
        f"SELECT v.id, 0 FROM {versions_view.same_record_sql('%(root)s::uuid')} v(id) "
        f"WHERE {visibility.record_sql('%(root)s::uuid')} UNION "
        "SELECT m.src_atom, 0 FROM link m WHERE m.rel = 'merged_into' AND m.dst_atom = %(root)s "
        f"AND m.retired_at IS NULL AND {visibility.edge_sql('m.src_atom', 'm.dst_atom')} UNION "
        "SELECT l.src_atom, s.depth + 1 FROM link l JOIN scope s ON l.dst_atom = s.id "
        f"WHERE l.rel = 'part_of' AND l.retired_at IS NULL AND {visibility.record_sql('l.src_atom')} AND s.depth < %(depth)s) "
        "SELECT DISTINCT id FROM scope", {"root": entity_id, "depth": SCOPE_DEPTH}).fetchall()
    return [row[0] for row in rows]


def _scope_conditions(table: str, scope, conditions: list[str], params: dict) -> None:
    """Условие «в пределах объекта» (scope — id записей из object_scope): атом, текущая ревизия которого о
    какой-то из них, или сама такая запись. None — без фильтра."""
    if scope is None:
        return
    params["scope"] = list(scope)
    conditions.append("(EXISTS (SELECT 1 FROM atom_about ab WHERE ab.revision_id = d.revision_id "
                      "AND ab.about_id = ANY(%(scope)s::uuid[])) OR d.record_id = ANY(%(scope)s::uuid[]))")


def _channel_statuses(statuses) -> tuple[str, ...]:
    if statuses is None:
        return _DEFAULT_STATUSES
    if isinstance(statuses, str):
        raise ValueError("statuses must be a sequence of statuses, not a string")
    values = tuple(dict.fromkeys(statuses))
    unknown = set(values) - set(_STATUSES)
    if unknown:
        raise ValueError(f"unknown statuses: {', '.join(sorted(unknown))}")
    return values


def _like_prefix(value: str) -> str:
    """Префикс LIKE: специальные символы запроса остаются обычными символами марки."""
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def _crystal_condition(crystal, conditions: list[str], params: dict) -> None:
    """Только записи кристалла crystal или любого из нескольких (amemo.crystals) — в самом канале, до ранжирования;
    None — все."""
    if crystal is not None:
        params["crystal"] = [crystal] if isinstance(crystal, (str, uuid.UUID)) else list(crystal)
        conditions.append("rec.crystal = ANY(%(crystal)s::uuid[])")
    from . import visibility
    if visibility.current() is not None:          # облачный вызов: только выданные кристаллы, без скрытых
        conditions.append(visibility.sql("rec"))


def _revision_conditions(tags, since, conditions: list[str], params: dict) -> None:
    """tags — на текущей ревизии стоят все эти теги (как отбор списка записей); since — изменена не раньше."""
    if tags:
        params["tags"] = Jsonb(list(tags))
        conditions.append("EXISTS (SELECT 1 FROM atom_revision tr WHERE tr.id = d.revision_id "
                          "AND tr.payload->'tags' @> %(tags)s)")
    if since is not None:
        params["since"] = since
        conditions.append("d.updated_at >= %(since)s")


def _lexical_channel(conn: psycopg.Connection, query: str, channel: str, *, target=None,
                     kind=None, entity_class=None, statuses=None, exclude=None, scope=None,
                     author=None, owner=None, crystal=None, tags=None, since=None) -> list[dict]:
    if not isinstance(query, str):
        raise ValueError("the query must be a string")
    kinds, classes = _codes(kind, "kind"), _codes(entity_class, "entity_class")
    if not query.strip():
        return []
    targets = _channel_targets(target, kinds, classes)
    allowed_statuses = _channel_statuses(statuses)
    if not targets or not allowed_statuses:
        return []
    params = {"query": normalize_code(query) if channel != "fts" else unicodedata.normalize("NFC", query),
              "statuses": list(allowed_statuses)}
    if channel == "code_prefix":
        params["prefix"] = _like_prefix(params["query"])
    if exclude is not None:
        if exclude[0] not in _TARGETS:
            raise ValueError(f"unknown record target {exclude[0]!r}")
        # one record, or several: similar leaves out the record and its versions in cloud crystals (amemo/versions)
        params["exclude_record_ids"] = [str(i) for i in exclude[1]] if isinstance(exclude[1], (list, tuple, set)) \
            else [str(exclude[1])]

    if channel == "code_exact":
        _card_keys(conn, query, params)
    selects = []
    for current_target in targets:
        table = current_target                             # только из закрытого _REF_PREFIX
        conditions = [f"d.target = %(target_{table})s", "rec.status = ANY(%(statuses)s)"]
        params[f"target_{table}"] = table
        if exclude is not None:
            conditions.append("d.record_id <> ALL(%(exclude_record_ids)s::uuid[])")
        _kind_conditions(table, kinds, classes, conditions, params, target)
        _scope_conditions(table, scope, conditions, params)
        authorship.scope_condition(conn, table, "d.record_id", author, owner, conditions, params)
        _crystal_condition(crystal, conditions, params)
        _revision_conditions(tags, since, conditions, params)
        if channel == "code_exact":
            source_rank = "NULL::float"
            known = " OR " + _CARD_KEY_MATCH if "card_keys" in params else ""
            conditions.append("(EXISTS (SELECT 1 FROM search_code c WHERE c.target = d.target "
                              f"AND c.record_id = d.record_id AND c.code = %(query)s){known})")
        elif channel == "code_prefix":
            source_rank = "NULL::float"
            conditions.append("EXISTS (SELECT 1 FROM search_code c WHERE c.target = d.target "
                              "AND c.record_id = d.record_id AND c.code LIKE %(prefix)s ESCAPE '\\')")
            # Даже если у записи есть более длинная марка, точное совпадение получает вес только в code_exact.
            conditions.append("NOT EXISTS (SELECT 1 FROM search_code c WHERE c.target = d.target "
                              "AND c.record_id = d.record_id AND c.code = %(query)s)")
        elif channel == "fts":
            source_rank = f"ts_rank_cd(d.search_vector, {lang_.tsquery('%(query)s')})"
            conditions.append(f"d.search_vector @@ {lang_.tsquery('%(query)s')}")
        else:
            raise ValueError(f"unknown lexical channel {channel!r}")
        selects.append(f"SELECT d.target, d.record_id, d.revision_id, {source_rank} AS source_rank "
                       f"FROM search_document d JOIN {table} rec ON rec.id = d.record_id "
                       f"WHERE {' AND '.join(conditions)}")
    order = "source_rank DESC, target, record_id" if channel == "fts" else "target, record_id"
    rows = conn.execute(f"SELECT * FROM ({' UNION ALL '.join(selects)}) found "
                        f"ORDER BY {order} LIMIT {_channel_limit(conn, crystal)}", params).fetchall()
    return [{"target": row[0], "record_id": str(row[1]), "revision_id": str(row[2]),
             "ref": f"{_REF_PREFIX[row[0]]}:{row[1]}", "rank": rank, "source_rank": row[3]}
            for rank, row in enumerate(rows, 1)]


def _code_exact(conn: psycopg.Connection, query: str, **filters) -> list[dict]:
    return _lexical_channel(conn, query, "code_exact", **filters)


def _code_prefix(conn: psycopg.Connection, query: str, **filters) -> list[dict]:
    return _lexical_channel(conn, query, "code_prefix", **filters)


def _fts(conn: psycopg.Connection, query: str, **filters) -> list[dict]:
    return _lexical_channel(conn, query, "fts", **filters)


FUZZY_CANDIDATES = 5               # марок-соседей, у которых ищутся записи, не больше
FUZZY_MIN = 4                      # знаков в марке: у короткой одна правка — уже другая марка


def _edits(a: str, b: str, limit: int) -> int:
    """Число правок от a до b (вставка, удаление, замена, перестановка соседних знаков); больше limit — limit + 1."""
    if abs(len(a) - len(b)) > limit:
        return limit + 1
    previous2, previous = None, list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        row = [i] + [0] * len(b)
        for j, cb in enumerate(b, 1):
            row[j] = min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (ca != cb))
            if previous2 is not None and i > 1 and j > 1 and ca == b[j - 2] and a[i - 2] == cb:
                row[j] = min(row[j], previous2[j - 2] + 1)
        if min(row) > limit:
            return limit + 1
        previous2, previous = previous, row
    return previous[-1]


def _code_fuzzy(conn: psycopg.Connection, query: str, **filters) -> list[dict] | None:
    """Запасной ход марки с опечаткой (приём omnigraph — fuzzy): марка запроса не нашлась ни целиком, ни по
    началу — ищутся записи с марками, до которых одна правка (у марки от 8 знаков — две): «F50.105» найдёт
    «F50.0105». Только для запроса-марки: с цифрой и не короче FUZZY_MIN. None — ход неприменим."""
    try:
        code = normalize_code(query)
    except ValueError:
        return None
    if len(code) < FUZZY_MIN or " " in code or not any(ch.isdigit() for ch in code):
        return None
    limit = 2 if len(code) >= 8 else 1
    folded = code.casefold()
    from . import visibility
    # облачный вызов: марки чужих кристаллов и скрытых записей не занимают места кандидатов (повтор ревью NEW-5)
    seen = ("TRUE" if visibility.current() is None else
            f"EXISTS (SELECT 1 FROM atom rec WHERE rec.id = search_code.record_id AND {visibility.sql('rec')})")
    rows = conn.execute("SELECT DISTINCT code FROM search_code WHERE abs(length(code) - %(n)s) <= %(limit)s "
                        f"AND lower(left(code, 1)) = %(first)s AND {seen}",
                        {"n": len(code), "limit": limit, "first": folded[:1]}).fetchall()
    near = sorted((d, c) for (c,) in rows
                  if c.casefold() != folded and (d := _edits(folded, c.casefold(), limit)) <= limit)
    found: dict[str, dict] = {}
    for _, candidate in near[:FUZZY_CANDIDATES]:
        for row in _lexical_channel(conn, candidate, "code_exact", **filters):
            found.setdefault(row["ref"], row)
    return [{**row, "rank": rank} for rank, row in enumerate(found.values(), 1)]


ANY_WORDS = 32                     # слов запроса в запасном ходе: длинный вопрос не становится сотней условий


def any_words(query: str) -> str | None:
    """Запрос «любое из слов» для websearch_to_tsquery: слова через or. Меньше двух слов — None: запасной ход ничего
    не добавит к обычному. Кавычки вокруг слова и минус перед ним — операторы websearch — убираются."""
    words: list[str] = []
    for word in query.split():
        word = word.strip("\"'").lstrip("-")
        if word and word.lower() != "or" and word not in words:
            words.append(word)
    return " or ".join(words[:ANY_WORDS]) if len(words) > 1 else None


def _fts_any(conn: psycopg.Connection, query: str, **filters) -> list[dict] | None:
    """Запасной ход полнотекстового канала: записи, где есть хотя бы одно слово запроса; выше — те, где слов больше
    и они ближе друг к другу (ts_rank_cd). None — запрос из одного слова: ход неприменим."""
    loose = any_words(query) if isinstance(query, str) else None
    return None if loose is None else _lexical_channel(conn, loose, "fts", **filters)


# Тот же preimage, что в embed.text_hash, но вычисляемый в SQL до отсечения топ-50.
_FRESH_TEXT_HASH = (
    "e.text_hash = %(hash_prefix)s || encode(sha256("
    "convert_to('amemo-search-text', 'UTF8') || decode('00', 'hex') || "
    "convert_to(%(text_version)s, 'UTF8') || decode('00', 'hex') || "
    "convert_to(d.document, 'UTF8')), 'hex')"
)


def _active_model(conn: psycopg.Connection):
    return conn.execute(
        "SELECT id, name, version, dims, backend, active, created_at FROM embedding_model "
        "WHERE active").fetchone()


def _hash_params() -> dict:
    return {"hash_prefix": f"sha256-s{SEARCH_TEXT_VERSION}:", "text_version": str(SEARCH_TEXT_VERSION)}


def _current_embedding(conn: psycopg.Connection, target: Target, record_id, model_id):
    """Свежий вектор именно текущей ревизии и активной модели; старую ревизию не подставлять."""
    if target not in _TARGETS:
        raise ValueError(f"unknown record target {target!r}")
    from pgvector.psycopg import register_vector
    register_vector(conn)
    table = target = "atom"
    return conn.execute(
        f"SELECT e.vec FROM search_document d JOIN {table}_current r ON r.id = d.revision_id "
        f"AND r.{table}_id = d.record_id JOIN embedding e ON e.target = d.target "
        f"AND e.revision_id = d.revision_id JOIN embedding_model m ON m.id = e.model_id AND m.active "
        f"WHERE d.target = %(target)s AND d.record_id = %(record_id)s AND m.id = %(model_id)s "
        f"AND e.dims = m.dims AND {_FRESH_TEXT_HASH}",
        {"target": target, "record_id": record_id, "model_id": model_id, **_hash_params()}).fetchone()


def _vector(conn: psycopg.Connection, vector, model_id, *, target=None, kind=None,
            entity_class=None, statuses=None, exclude=None, scope=None, author=None, owner=None,
            crystal=None, tags=None, since=None, cards: bool | None = None) -> list[dict]:
    """Топ-50 по фактическому cosine distance среди свежих векторов активной модели."""
    kinds, classes = _codes(kind, "kind"), _codes(entity_class, "entity_class")
    targets = _channel_targets(target, kinds, classes)
    allowed_statuses = _channel_statuses(statuses)
    if not targets or not allowed_statuses:
        return []
    from pgvector import HalfVector
    from pgvector.psycopg import register_vector
    register_vector(conn)
    params = {"query_vector": vector if isinstance(vector, HalfVector) else HalfVector(vector),
              "model_id": model_id, "statuses": list(allowed_statuses), **_hash_params()}
    if exclude is not None:
        if exclude[0] not in _TARGETS:
            raise ValueError(f"unknown record target {exclude[0]!r}")
        # one record, or several: similar leaves out the record and its versions in cloud crystals (amemo/versions)
        params["exclude_record_ids"] = [str(i) for i in exclude[1]] if isinstance(exclude[1], (list, tuple, set)) \
            else [str(exclude[1])]

    selects = []
    for current_target in targets:
        table = current_target
        conditions = [
            f"d.target = %(target_{table})s", "rec.status = ANY(%(statuses)s)",
            "m.id = %(model_id)s AND m.active", "e.dims = m.dims", _FRESH_TEXT_HASH,
        ]
        params[f"target_{table}"] = table
        if exclude is not None:
            conditions.append("d.record_id <> ALL(%(exclude_record_ids)s::uuid[])")
        _kind_conditions(table, kinds, classes, conditions, params, target, cards)
        _scope_conditions(table, scope, conditions, params)
        authorship.scope_condition(conn, table, "d.record_id", author, owner, conditions, params)
        _crystal_condition(crystal, conditions, params)
        _revision_conditions(tags, since, conditions, params)
        selects.append(
            f"SELECT d.target, d.record_id, d.revision_id, e.vec <=> %(query_vector)s AS source_rank "
            f"FROM search_document d JOIN {table} rec ON rec.id = d.record_id "
            f"JOIN {table}_current r ON r.id = d.revision_id AND r.{table}_id = d.record_id "
            f"JOIN embedding e ON e.target = d.target AND e.revision_id = d.revision_id "
            f"JOIN embedding_model m ON m.id = e.model_id WHERE {' AND '.join(conditions)}")

    # Все вызовы имеют хотя бы фильтр статуса. Iterative scan не даёт HNSW остановиться
    # на первых неподходящих векторах; окончательный порядок задаёт фактическое distance.
    with conn.transaction():
        conn.execute("SET LOCAL hnsw.iterative_scan = 'strict_order'")
        rows = conn.execute(
            f"SELECT * FROM ({' UNION ALL '.join(selects)}) found "
            f"ORDER BY source_rank ASC, target, record_id LIMIT {_channel_limit(conn, crystal)}", params).fetchall()
    return [{"target": row[0], "record_id": str(row[1]), "revision_id": str(row[2]),
             "ref": f"{_REF_PREFIX[row[0]]}:{row[1]}", "rank": rank, "source_rank": float(row[3])}
            for rank, row in enumerate(rows, 1)]


RANKING_V1 = {
    "version": "rrf-v1",
    "k": 60,
    "recipes": {
        "exact_fact": {"code_exact": 4, "code_prefix": 2, "fts": 1, "vector": 0.25},
        "similar": {"vector": 2, "fts": 0.5},
    },
    # каналы, которые включаются, только когда основной ничего не дал: fts_any — «любое из слов» при пустом fts
    "fallbacks": {"fts_any": 0.25, "code_fuzzy": 1},
}


def _rrf(channels: dict[str, list[dict] | None], weights: dict[str, float], *, limit: int = 10,
         exact_fact: bool = False, durations_ms: dict[str, float] | None = None,
         usefulness: dict[str, float] | None = None) -> dict:
    """Слить каналы по RRF, затем применить полезность и только после этого отсортировать."""
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
        raise ValueError("limit must be an integer from 1 to 100")

    used_channels = [channel for channel in weights if channels.get(channel) is not None]
    skipped_channels = [channel for channel in weights if channels.get(channel) is None]
    exact_refs = {row["ref"] for row in channels.get("code_exact") or []}
    merged = {}
    for channel, weight in weights.items():
        rows = channels.get(channel)
        if rows is None:
            continue
        for row in rows:
            ref = row["ref"]
            # Точная марка получает только вклад code_exact, даже при искусственно продублированном входе.
            if channel == "code_prefix" and ref in exact_refs:
                continue
            hit = merged.setdefault(ref, {
                "target": row["target"], "record_id": row["record_id"],
                "revision_id": row["revision_id"], "ref": ref, "score": 0.0, "matches": [],
            })
            rank = row["rank"]
            hit["score"] += weight / (RANKING_V1["k"] + rank)
            hit["matches"].append({"channel": channel, "rank": rank, "source_rank": row["source_rank"]})

    if usefulness:
        for hit in merged.values():
            hit["score"] *= usefulness.get(hit["ref"], 1)
    ordered = sorted(merged.values(), key=lambda hit: (
        0 if exact_fact and hit["ref"] in exact_refs else 1, -hit["score"], hit["ref"]))
    timings = durations_ms or {}
    return {
        "hits": ordered[:limit],
        "ranking_version": RANKING_V1["version"],
        "used_channels": used_channels,
        "skipped_channels": skipped_channels,
        "candidate_count": len(merged),
        "durations_ms": {channel: timings[channel] for channel in weights if channel in timings},
    }


def _snippet(document: str, limit: int = 240) -> str:
    if len(document) <= limit:
        return document
    return document[:limit].rsplit(" ", 1)[0] + "…"


def _enrich(conn: psycopg.Connection, candidates: list[dict], *, include_record=False,
            lang: str | None = None) -> list[dict]:
    """Добавить к внутренним кандидатам только публичные поля карточки; очки здесь не раскрываются.
    label — LangString ревизии целиком, snippet — из текста на языке lang с заменой (shown_text)."""
    if not candidates:
        return []
    grouped = {}
    for candidate in candidates:
        if candidate["target"] not in _TARGETS:
            raise ValueError(f"unknown record target {candidate['target']!r}")
        grouped.setdefault("atom", []).append(candidate["record_id"])
    rows = {}
    for target, record_ids in grouped.items():
        result = conn.execute(
            f"SELECT d.target, d.record_id, d.document, r.n, r.review_state, rec.status, r.payload "
            f"FROM search_document d JOIN {target} rec ON rec.id = d.record_id "
            f"JOIN {target}_current r ON r.id = d.revision_id "
            # and r.{target}_id: without it the view reads and sorts the revisions of the whole base
            f"WHERE d.target = %(target)s AND d.record_id = ANY(%(ids)s::uuid[]) "
            f"AND r.{target}_id = ANY(%(ids)s::uuid[]) AND {visibility.sql('rec')}",
            {"target": target, "ids": record_ids}).fetchall()
        rows.update({(row[0], str(row[1])): row for row in result})

    if include_record:
        from . import lookup                       # records → search: импорт только по требованию
    cards = []
    for candidate in candidates:
        target, record_id = candidate["target"], candidate["record_id"]
        row = rows.get((target, record_id))
        if row is None:
            if visibility.current() is not None:
                continue
            raise ValueError(f"the search projection of {candidate['ref']} is not found")
        card = {"ref": candidate["ref"], "revision": row[3], "label": row[6].get("label"),
                "snippet": _snippet(shown_text(row[6], target, lang)), "status": row[5], "review_state": row[4]}
        if include_record:
            card["record"] = lookup.get(conn, target, record_id)
        cards.append(card)
    return visibility.clean(conn, cards)
