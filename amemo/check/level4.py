"""Уровень 4 автопроверки — дубли (спецификация подпроекта 3, разд. 6).

Кандидаты — текущие записи базы того же вида атома в рабочих статусах, кроме самой записи и
записей, которые правит эта же пачка (их новые тела сравниваются внутри пачки). Каналы:
- текст: лексемы подписи через «или» — до CANDIDATES кандидатов, схожесть — token_sort_ratio нормализованных
  подписей — лучшая пара среди подписей и aliases (у бывшего объекта, как прежде у сущности, они есть);
- вектор: вектор поискового документа тела против свежих векторов активной модели, схожесть = 1 − cosine distance.
Внутри пачки записи сравниваются попарно, текстом: дубль отмечается у более поздней.

Первым идёт канал имён (спецификация 2026-12-15-amemo-duplicates-design, план 2026-12-15-amemo-duplicates, решение 3):
запись вида, который называет вещь (vocab.naming), с тем же названием, что у действующей записи того же вида и
кристалла (признаки 1–3, amemo/names.py; кандидаты — duplicates.candidates по record_name), — same_thing. Новая запись
агента при same_thing="refuse" — violation (пакет отклонён, векторный канал не считается); иначе, и у правки, —
warning. Записи, объявленные другой вещью (distinct_from), и пары из distinct_pair не предлагаются; объявление —
info с declared. Записи видов, которые вещь не называют, запросов канала имён не делают. Новую запись агента сверяют со
всеми своими кристаллами, которые он видит (_homes): карточка той же вещи часто живёт в другом.

Итог по кандидату: duplicate (warning) — выше порога дубля в любом канале, related (info) — выше порога связи,
не больше RELATED. Подсказка дубля одна для всех записей — merge (спецификация objects-as-atoms, разд. 2.6). Без вектора работает только текст, причина — в возвращаемом degraded. База только читается;
журнал выдачи (retrieval) не пишется — это не поиск пользователя.
"""
from __future__ import annotations

import functools
import os
import re
import uuid

from rapidfuzz import fuzz

from .. import cards, duplicates, embed, lang, names, records, recipes, rights, search, visibility, vocab
from ..records import PREFIX
from .level1 import CODE_FIELD, Batch, Prepared
from .report import Report

LEVEL = 4
DUP_TEXT = 90
DUP_VECTOR = 0.92
REL_TEXT = 60
REL_VECTOR = 0.80
CANDIDATES = 20
RELATED = 5
LIVE = ("draft", "needs_review", "auto_verified", "verified")
SUGGEST = {"atom": "merge"}
_PUNCT = re.compile(r"[^\w\s]+")
_SPACE = re.compile(r"\s+")

# Текстовые кандидаты: лексемы подписи по конфигурациям всех языков (amemo.lang.FTS: индекс ведёт слоты ru и en
# разными стеммерами) — запрос «любое из слов» (simple, без повторного разбора).
# Имена таблицы и столбца кода — только из CODE_FIELD; self — NULL у новой записи, поэтому IS DISTINCT FROM.
# Сначала выбираются кандидаты, потом читаются тела — только их: слово подписи бывает у половины базы.
_LEXEMES = " || ".join(lang.tsvector(config, "%(label)s") for config in dict.fromkeys(lang.FTS.values()))
_TEXT_SQL = """
WITH q AS (SELECT to_tsquery('simple', string_agg(quote_literal(l), ' | ')) AS query
             FROM unnest(tsvector_to_array(""" + _LEXEMES + """)) l),
top AS MATERIALIZED (
SELECT d.record_id, ts_rank_cd(d.search_vector, q.query) AS score
  FROM q, search_document d
  JOIN {t} a ON a.id = d.record_id
 WHERE q.query IS NOT NULL AND d.target = '{t}' AND a.{code} = %(code)s
   AND a.status = ANY(%(statuses)s) AND a.id IS DISTINCT FROM %(self)s
   AND d.search_vector @@ q.query AND {vis}
 ORDER BY score DESC, d.record_id LIMIT {limit})
SELECT top.record_id, c.payload FROM top JOIN {present} c ON true ORDER BY top.score DESC, top.record_id
"""


def check(conn, batch: Batch, report: Report, *, provider=None,
          on_semantic_error: str = "raise", same_thing: str = "warn", crystal=None) -> list[dict]:
    """Уровень 4 над пачкой: замечания — в report; результат — degraded (пусто, если вектор работал).

    EmbeddingError явного провайдера уходит наружу (on_semantic_error="raise"): его выбрал вызывающий, и молча
    ослаблять проверку нельзя. При "skip" (служба: provider один на запуск, а модель базы могли сменить) векторный
    канал пропускается с причиной provider_error в degraded, как у неявного провайдера, — текст работает."""
    check_semantic_error(on_semantic_error)
    if same_thing not in SAME_THING_MODES:
        raise ValueError(f"same_thing {same_thing!r}: allowed values are {', '.join(SAME_THING_MODES)}")
    # карточки встречаются только по своим ключам (cards.keys, 5.8): каналы названий, текста и векторов их не видят,
    # и «Нагрузки и воздействия» двух сводов правил не сталкиваются (5.7)
    items = [it for it in batch.items if it.ok and it.target in CODE_FIELD
             and not (it.target == "atom" and cards.is_card(it.code, it.payload))]
    edited = {(it.target, it.record_id) for it in items if it.record_id is not None}
    if _names_channel(conn, items, report, mode=same_thing, crystal=crystal):
        return []                     # пакет отклонён по названию: эмбеддинг не нужен
    found: dict[str, dict[str, dict]] = {it.label: {} for it in items}      # метка → ref → кандидат
    for item in items:
        for record_id, payload in _text_rows(conn, item):
            if (item.target, record_id) not in edited:
                _offer(found[item.label], f"{PREFIX[item.target]}:{record_id}", "text", _text_score(item, payload))
    degraded = _vector_channel(conn, items, edited, found, provider,
                               raise_errors=on_semantic_error == "raise")
    for j, item in enumerate(items):
        for other in items[:j]:
            if other.target == item.target and other.code == item.code:
                _offer(found[item.label], other.label, "text", _text_score(item, other.payload))
    for item in items:
        _report(report, item, found[item.label])
    return degraded


# --- имена (признаки 1–3) ---

SAME_THING_MODES = ("warn", "refuse")
WHY = {"same_name": "same name", "other_name": "one name is another name of the other",
       "initials": "same surname with compatible initials"}


def _home(conn, item: Prepared, crystal) -> object:
    """Кристалл записи: у правки — её, у новой — кристалл пакета (None — основной)."""
    if item.record_id is not None:
        row = conn.execute("SELECT crystal FROM atom WHERE id = %s", (item.record_id,)).fetchone()
        return row[0] if row else None
    return crystal


def _declared(conn, item: Prepared, labels: set[str], crystal) -> dict[str, str]:
    """distinct_from записи → {atm:<UUID> или @имя пачки: причина}; ссылка, которой нет, — нарушение schema."""
    out: dict[str, str] = {}
    for j, entry in enumerate(item.distinct_from):
        ref = entry["ref"]
        if ref in labels:
            out[ref] = entry["reason"]
            continue
        try:
            _, record_id = records.resolve(conn, ref, crystal)
        except records.RecordError as e:
            raise _BadDeclaration(f"{item.label}: distinct_from[{j}].ref", str(e)) from None
        out[f"{PREFIX[item.target]}:{record_id}"] = entry["reason"]
    return out


class _BadDeclaration(Exception):
    def __init__(self, where: str, message: str):
        super().__init__(message)
        self.where = where


def _homes(conn, home, *, refuse: bool) -> list:
    """Кристаллы, где искать ту же вещь. У новой записи агента — её кристалл и остальные свои, которые он видит; копии
    облачных не смотрят: своё знание повисло бы на доступе, который может кончиться. Иначе (правка, запись человека,
    загрузка, сервер команды, запись в облачный кристалл) — только её кристалл."""
    from .. import crystals, team
    if not refuse or team.initialised(conn):
        return [home]
    own = [r[0] for r in conn.execute(
        "SELECT c.id FROM crystal c WHERE c.retired_at IS NULL "
        "AND NOT EXISTS (SELECT 1 FROM remote r WHERE r.crystal = c.id) ORDER BY c.created_at, c.id").fetchall()]
    here, seen = crystals.main_id(conn) if home is None else crystals.as_id(home), visibility.current()
    return [home, *(c for c in own if c != here and (seen is None or c in seen))] if here in own else [home]


def _message(kind: str, found: list[dict], *, refuse: bool, closed: frozenset = frozenset()) -> str:
    """Текст замечания same_thing: для агента — что сделать (план, решение 3; проверяется дословно в тестах). closed —
    найденные в кристаллах, куда этот агент не пишет: на такую можно только сослаться."""
    named = "; ".join(f'{c["ref"]} "{c["label"]}" ({WHY[c["rule"]]})' for c in found)
    if not refuse:
        return f"Looks like the same {kind} as {named}: a candidate for a merge."
    first = found[0]
    if first.get("revision") is None:            # запись этой же пачки
        fix = f'write one proposal for one thing instead of two (keep {first["ref"]})'
    elif first["ref"] in closed:
        fix = f'refer to {first["ref"]} in about or a link'
    else:
        fix = (f'add what is new to {first["ref"]} (an edit with "record_id": "{first["ref"]}" and '
               f'"base_revision": {first["revision"]}) or refer to it in about or a link')
    return (f"Not written: this {kind} has the same name as {named}. Do not create a second record of one thing: "
            f"{fix}. If it is a different {kind}, submit this proposal again with "
            f'"distinct_from": [{{"ref": "{first["ref"]}", "reason": "<how they differ>"}}].')


def _names_channel(conn, items: list[Prepared], report: Report, *, mode: str, crystal) -> bool:
    """Канал имён над пачкой; True — есть нарушение (пакет будет отклонён)."""
    refused = False
    earlier: list[tuple[Prepared, object, str]] = []
    in_batch = [it.record_id for it in items if it.record_id is not None]
    labels = {it.label for it in items}
    allowed = rights.writable()                          # None — без ограничений
    for item in items:
        home = _home(conn, item, crystal)
        naming = vocab.naming(conn, item.code, crystal=home) if item.code else "none"
        if naming == "none":
            if item.distinct_from:
                report.add(LEVEL, "violation", "schema", f"{item.label}: distinct_from",
                           f"Does not match the schema: a {item.code} names no thing, so distinct_from does not apply")
                refused = True
            continue
        try:
            declared = _declared(conn, item, labels, home)
        except _BadDeclaration as e:
            report.add(LEVEL, "violation", "schema", e.where, f"Does not match the schema: {e}", msg=str(e))
            refused = True
            continue
        refuse = mode == "refuse" and item.record_id is None
        found, closed, truncated = [], set(), False
        for where in _homes(conn, home, refuse=refuse):
            more, cut = duplicates.search_candidates(conn, item.payload, crystal=where, exclude=in_batch,
                                                     of=item.record_id)
            found += more
            truncated = truncated or cut
            if where != home and allowed is not None and where not in allowed:
                closed.update(c["ref"] for c in more)
        if truncated:
            report.add(LEVEL, "info", "same_thing", item.label,
                       f"Names with the same surname were checked up to {duplicates.ROWS_MAX} records; records with "
                       "the same full name were all checked.", truncated=True)
        for other, other_home, _ in earlier:
            rule = names.rule(item.payload, other.payload, naming) if other.code == item.code \
                and other_home == home else None
            if rule is not None:
                found.append({"ref": other.label, "record_id": other.record_id,
                              "label": lang.pick(other.payload.get("label")), "kind": item.code, "rule": rule,
                              "revision": None})
        earlier.append((item, home, naming))
        public = [{k: c[k] for k in ("ref", "label", "rule", "revision")} for c in found]
        said = [c for c in public if c["ref"] in declared]
        open_ = [c for c in public if c["ref"] not in declared]
        stray = sorted(set(declared) - {c["ref"] for c in public})
        if stray:                    # объявлять можно только запись, которую проверка назвала той же вещью (H3)
            report.add(LEVEL, "violation", "schema", f"{item.label}: distinct_from",
                       "Does not match the schema: " + ", ".join(stray) + " is not a record this proposal would "
                       "repeat; declare only a record that the check names as the same thing")
            refused = True
        item.distinct_ok = [{"ref": c["ref"], "reason": declared[c["ref"]]} for c in said]
        if said:
            report.add(LEVEL, "info", "same_thing", item.label,
                       f"Declared a different {item.code} from " + ", ".join(c["ref"] for c in said) + ".",
                       candidates=said, declared=[{"ref": c["ref"], "reason": declared[c["ref"]]} for c in said])
        if open_:
            report.add(LEVEL, "violation" if refuse else "warning", "same_thing", item.label,
                       _message(item.code, open_, refuse=refuse, closed=frozenset(closed)), candidates=open_)
            refused = refused or refuse
    return refused


# --- текст ---

def _normalize(text: str) -> str:
    text = _PUNCT.sub(" ", text.lower().replace("ё", "е"))
    return _SPACE.sub(" ", text).strip()


def _names(payload: dict, target: str) -> list[str]:
    """Подписи на всех языках и aliases; нормализованные, без пустых."""
    label = payload.get("label")
    names = [v for v in label.values() if isinstance(v, str)] if isinstance(label, dict) else []
    names += [a for a in payload.get("aliases") or [] if isinstance(a, str)]
    return [n for n in map(_normalize, names) if n]


def _text_score(item: Prepared, payload: dict) -> float:
    mine, theirs = _names(item.payload, item.target), _names(payload, item.target)
    return max((fuzz.token_sort_ratio(a, b) for a in mine for b in theirs), default=0.0)


def _text_rows(conn, item: Prepared) -> list[tuple]:
    words = " ".join(_names(item.payload, item.target))
    if not words:
        return []
    from .. import visibility
    sql = _TEXT_SQL.format(t=item.target, code=CODE_FIELD[item.target], limit=CANDIDATES,
                           vis=visibility.sql("a"), present=records.present_sql("top.record_id"))
    return conn.execute(sql, {"label": words, "code": item.code, "statuses": list(LIVE),
                              "self": item.record_id}).fetchall()


# --- вектор ---

def check_semantic_error(value: str) -> None:
    if value not in recipes.SEMANTIC_ERRORS:
        raise ValueError(f"on_semantic_error {value!r}: allowed values are {', '.join(recipes.SEMANTIC_ERRORS)}")


@functools.cache
def _implicit():
    """Неявный провайдер — один на процесс: модель не загружается заново на каждый пакет."""
    return embed.get_provider()


def _switched_off() -> bool:
    """Смысловой поиск выключен сейчас: AMEMO_BACKEND, затем backend в amemo.toml — выключатель «Смысловой поиск» в
    настройках приложения (C19); проверяется при каждом вызове, мимо кэша."""
    chosen = os.environ.get("AMEMO_BACKEND", "").strip().lower() or embed._configured_backend()
    return chosen == "none"


def _provider(explicit):
    if explicit is not None:
        return embed.get_provider(explicit)
    if _switched_off():
        return None                           # выключенный поиск не держит модель и не считает векторов
    return _implicit()


def _vector_channel(conn, items: list[Prepared], edited: set, found: dict, explicit, *,
                    raise_errors: bool = True) -> list[dict]:
    model = search._active_model(conn)
    if model is None:
        return _degraded("no_active_model")
    documents = [search.search_text(it.payload, it.target).document for it in items]
    try:
        selected = _provider(explicit)
        if selected is None:
            return _degraded("backend_disabled")
        recipes._check_query_provider(model, selected)
        wanted = [d for d in documents if d]
        vectors = iter(selected.embed(wanted))
    except embed.EmbeddingError:
        if explicit is not None and raise_errors:
            raise
        return _degraded("provider_error")
    for item, document in zip(items, documents):
        if not document:
            continue
        vector = next(vectors)
        filters = {"kind": item.code, "cards": False}     # карточка не пара по смыслу (литература 5.7)
        exclude = (item.target, item.record_id) if item.record_id is not None else None
        for row in search._vector(conn, vector, model[0], target=item.target, statuses=LIVE,
                                  exclude=exclude, **filters)[:CANDIDATES]:
            if (item.target, uuid.UUID(row["record_id"])) not in edited:
                _offer(found[item.label], row["ref"], "vector", 1.0 - row["source_rank"])
    return []


def _degraded(reason: str) -> list[dict]:
    return [{"level": LEVEL, "channel": "vector", "reason": reason}]


# --- итог ---

def _verdict(channel: str, score: float) -> str | None:
    dup, rel = (DUP_TEXT, REL_TEXT) if channel == "text" else (DUP_VECTOR, REL_VECTOR)
    return "duplicate" if score >= dup else "related" if score >= rel else None


def _offer(found: dict[str, dict], ref: str, channel: str, score: float) -> None:
    """Кандидат с итогом; из двух каналов остаётся более сильный итог (при равном — первый пришедший)."""
    verdict = _verdict(channel, score)
    if verdict is None:
        return
    current = found.get(ref)
    if current is None or (current["verdict"], verdict) == ("related", "duplicate"):
        found[ref] = {"ref": ref, "channel": channel, "score": round(float(score), 4), "verdict": verdict}


def _strength(cand: dict) -> float:
    """Общая шкала для порядка: текст в долях от 100, вектор как есть."""
    return cand["score"] / 100 if cand["channel"] == "text" else cand["score"]


def _report(report: Report, item: Prepared, found: dict[str, dict]) -> None:
    ordered = sorted(found.values(), key=lambda c: (-_strength(c), c["ref"]))
    dup = [{**_public(c), "suggest": SUGGEST[item.target]} for c in ordered if c["verdict"] == "duplicate"]
    rel = [_public(c) for c in ordered if c["verdict"] == "related"][:RELATED]
    if dup:
        report.add(LEVEL, "warning", "duplicate", item.label,
                   "Looks like " + ", ".join(c["ref"] for c in dup)
                   + ": a candidate for a merge.",
                   candidates=dup)
    if rel:
        report.add(LEVEL, "info", "related", item.label,
                   "Similar records below the duplicate threshold: " + ", ".join(c["ref"] for c in rel) + ".",
                   candidates=rel)


def _public(cand: dict) -> dict:
    return {k: cand[k] for k in ("ref", "channel", "score")}
