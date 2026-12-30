"""Именованные поисковые рецепты: компактная выдача без скрытого выбора ответа.

Каждый успешный поиск пишет retrieval с происхождением, если вызов не попросил обратного (log=False — подсказки
хука, служебные запросы: отметить пользу такой выдачи нельзя, её нет в журнале). Семантический канал либо
действительно выполняется активной моделью, либо явно пропускается с причиной; FTS остаётся доступен.
"""
from __future__ import annotations

import importlib.util
import re
import time
import unicodedata
import uuid
from datetime import datetime

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from . import authorship, embed, graph_roles as roles_, legacy_entities, link_review, records, search, usefulness, visibility


def _availability(conn: psycopg.Connection, provider):
    model = search._active_model(conn)
    if model is None:
        return None, None, "no_active_model"
    selected = embed.get_provider(provider)
    if selected is None:
        return model, None, "backend_disabled"
    return model, selected, None


def _check_query_provider(model, provider: embed.EmbeddingProvider) -> None:
    expected = (model[1], model[2], model[4], model[3])
    actual = (getattr(provider, "name", None), getattr(provider, "version", None),
              getattr(provider, "backend", None), getattr(provider, "dims", None))
    if actual != expected:
        raise embed.EmbeddingError(
            f"the provider does not match the active model: expected {expected!r}, got {actual!r}")


def availability(conn: psycopg.Connection, provider: embed.EmbeddingProvider | None = None) -> dict:
    """Пойдёт ли смысловой канал у exact_fact и similar по тексту: {"semantic": "used" | "unavailable", "reason"}.

    reason у unavailable: no_active_model — в базе нет активной модели; backend_disabled — AMEMO_BACKEND=none;
    backend_unknown — неизвестный AMEMO_BACKEND; provider_mismatch — provider не той модели, что активна в базе
    (поиск по тексту тогда отвечает EmbeddingError); fastembed_missing — модель fastembed, а пакета нет. У used
    reason — None. Вектора не считаются: проверка дешёвая, служба зовёт её на каждый /session."""
    try:
        model, selected, reason = _availability(conn, provider)
    except embed.EmbeddingError:
        return {"semantic": "unavailable", "reason": "backend_unknown"}
    if selected is None:
        return {"semantic": "unavailable", "reason": reason}
    try:
        _check_query_provider(model, selected)
    except embed.EmbeddingError:
        return {"semantic": "unavailable", "reason": "provider_mismatch"}
    if selected.backend == "fastembed" and importlib.util.find_spec("fastembed") is None:
        return {"semantic": "unavailable", "reason": "fastembed_missing"}
    return {"semantic": "used", "reason": None}


SEMANTIC_ERRORS = ("raise", "skip")


def _select(conn: psycopg.Connection, provider, on_error: str):
    """_availability с выбором реакции на ошибку provider: raise — EmbeddingError наружу, skip — причина пропуска."""
    if on_error not in SEMANTIC_ERRORS:
        raise ValueError(f"on_semantic_error {on_error!r}: allowed are {', '.join(SEMANTIC_ERRORS)}")
    try:
        return _availability(conn, provider)
    except embed.EmbeddingError:
        if on_error == "raise":
            raise
        return search._active_model(conn), None, "backend_unknown"


def _query_vector(model, provider: embed.EmbeddingProvider, query: str, on_error: str):
    """Вектор запроса активной моделью → (вектор, None); при skip ошибка provider — (None, причина):
    provider_mismatch — provider не той модели, fastembed_missing — нет пакета fastembed, embedding_failed — прочий
    отказ модели (нет файлов в кэше, сбой счёта)."""
    try:
        _check_query_provider(model, provider)
    except embed.EmbeddingError:
        if on_error == "raise":
            raise
        return None, "provider_mismatch"
    try:
        return provider.embed([query])[0], None
    except embed.EmbeddingError:
        if on_error == "raise":
            raise
        missing = provider.backend == "fastembed" and importlib.util.find_spec("fastembed") is None
        return None, "fastembed_missing" if missing else "embedding_failed"


def _timed(channel, function, durations):
    started = time.perf_counter()
    rows = function()
    durations[channel] = (time.perf_counter() - started) * 1000
    return rows


def _response(conn: psycopg.Connection, recipe: str, channels: dict, *, query: str, agent: str,
              activity, limit: int, include_record: bool, semantic: str, reasons: dict, model,
              durations_ms: dict, useful: bool, log: bool, now, lang: str | None = None,
              weights: dict | None = None, coverage: bool = False) -> dict:
    from .versions import view as versions_view
    channels = versions_view.fold_channels(conn, channels)    # one record per pair of versions, before the limit
    # a channel read deeper when versions fold (search._channel_limit) holds _CHANNEL_LIMIT records again
    channels = {name: None if rows is None else rows[:search._CHANNEL_LIMIT] for name, rows in channels.items()}
    candidates = [row for rows in channels.values() if rows is not None for row in rows]
    multipliers = usefulness.multipliers(conn, candidates, now=now) if useful else None
    ranked = search._rrf(channels, weights or search.RANKING_V1["recipes"][recipe], limit=limit,
                         exact_fact=recipe == "exact_fact", durations_ms=durations_ms,
                         usefulness=multipliers)
    cards = search._enrich(conn, ranked["hits"], include_record=include_record, lang=lang)
    hits = {hit["ref"]: hit for hit in ranked["hits"]}
    items = [{**card, "score": hits[card["ref"]]["score"], "matches": hits[card["ref"]]["matches"]}
             for card in cards]
    retrieval_id = usefulness.record_retrieval(
        conn, agent=agent, activity=activity, recipe=recipe, query=query,
        ranking_version=ranked["ranking_version"], hits=ranked["hits"], now=now) if log else None
    return {
        "recipe": recipe,
        "ranking_version": ranked["ranking_version"],
        "channels": {
            "used": ranked["used_channels"],
            "skipped": ranked["skipped_channels"],
            "reasons": reasons,
            "durations_ms": ranked["durations_ms"],
        },
        "semantic": semantic,
        "candidate_count": ranked["candidate_count"],
        "embedding_coverage": embed.embedding_coverage(conn, model[0]) if coverage and model is not None else None,
        "items": items,
        "retrieval_id": retrieval_id,
    }


def _history_moment(value, name: str):
    if value is not None and (not isinstance(value, datetime) or value.tzinfo is None or value.utcoffset() is None):
        raise records.RecordError(f"{name} {value!r}: a time with a time zone is required (a datetime with tzinfo)")
    return value


def _history_ref(conn: psycopg.Connection, ref: str | None):
    """Проверить ref (UUID или ключ) даже для пустого интервала: отсутствующая запись — не пустая история,
    а RecordNotFound."""
    if ref is None:
        return None, None, None
    target, record_id = records.resolve(conn, ref)
    return target, record_id, f"{records.PREFIX[target]}:{record_id}"


def _history_interval(column: str, since, until) -> str:
    """Полуоткрытый интервал [since, until); имя столбца выбирает только код ниже."""
    clauses = []
    if since is not None:
        clauses.append(f"{column} >= %(since)s")
    if until is not None:
        clauses.append(f"{column} < %(until)s")
    return " AND ".join(clauses) or "TRUE"


def _json_equal(before, after) -> bool:
    """Сравнение JSON без питоновского True == 1; int и float остаются JSON-числами."""
    if isinstance(before, bool) or isinstance(after, bool):
        return type(before) is type(after) and before == after
    if isinstance(before, (int, float)) and isinstance(after, (int, float)):
        return before == after
    if type(before) is not type(after):
        return False
    if isinstance(before, dict):
        return before.keys() == after.keys() and all(_json_equal(before[key], after[key]) for key in before)
    if isinstance(before, list):
        return len(before) == len(after) and all(_json_equal(a, b) for a, b in zip(before, after))
    return before == after


def diff(before, after) -> list[dict]:
    """Рекурсивный diff JSON: RFC 6901-пути; массив — одно значение, отсутствующая сторона опущена.
    Им же служба сравнивает текущую и предложенную ревизии у пункта очереди (edit, imported)."""
    changes = []

    def walk(old, new, path):
        if isinstance(old, dict) and isinstance(new, dict):
            for key in sorted(old.keys() | new.keys()):
                child = f"{path}/{key.replace('~', '~0').replace('/', '~1')}"
                if key not in old:
                    changes.append({"path": child, "after": new[key]})
                elif key not in new:
                    changes.append({"path": child, "before": old[key]})
                else:
                    walk(old[key], new[key], child)
            return
        if not _json_equal(old, new):
            change = {"path": path, "before": old, "after": new}
            changes.append(change)

    walk(before, after, "")
    changes.sort(key=lambda change: change["path"])
    return changes


WHO = ("all", "person", "model")


def _history_limit(limit) -> int | None:
    if limit is None:
        return None
    if isinstance(limit, bool) or not isinstance(limit, int) or limit < 1:
        raise records.RecordError(f"limit {limit!r}: an integer from 1 or None is required")
    return limit


def _history_who(column: str, who: str) -> str:
    """Отбор по автору события — приставке агента (person: или model:); имя столбца выбирает только код ниже."""
    return "TRUE" if who == "all" else f"starts_with({column}, %(who)s)"


# человек пакета cs (amemo.identity) — {uid, name} или NULL; у события поле person — только когда он известен
_PERSON = "(SELECT jsonb_build_object('uid', pp.uid, 'name', pp.name) FROM person pp WHERE pp.uid = cs.person)"


def _person(row: dict) -> dict:
    return {"person": row["person"]} if row.get("person") else {}


# the reasons a versions action writes: «versions: take …», «versions run <id>: update from crystal …», and their
# undo «undo of …» (amemo/versions/actions.py)
_VERSIONS_REASON = re.compile(r"^(undo of )?versions\b")


def _status_reason(reason: str | None) -> str | None:
    """The reason of a status change as this call may read it. Taking or merging a cloud version, a bulk run and the
    undo of either write a reason that names a revision or a crystal: a call limited to some crystals gets only the
    neutral «update» — not «versions», which only these actions write (exposure-r4-3) —, so a chat without the cloud
    crystal learns nothing of another version (amemo/versions/view.py: a hidden version leaves no trace)."""
    if visibility.current() is not None and isinstance(reason, str) and _VERSIONS_REASON.match(reason):
        return "update"
    return reason


def what_changed(conn: psycopg.Connection, *, ref: str | None = None,
                 since: datetime | None = None, until: datetime | None = None,
                 limit: int | None = None, who: str = "all", crystal=None) -> dict:
    """События записи (ref — atm:/ent: с UUID или ключом) или всей базы за [since, until), без поиска и журнала
    retrieval. Порядок — по времени, затем по виду события и id.

    У каждого события agent — кто его сделал: у ревизии и новой связи — автор пакета, у решения о ревизии —
    решивший, у выведенной связи — автор пакета, который её вывел, у статуса и папки — сменивший их.
    who — person, model или all: события людей, моделей или все. limit — только самые новые limit событий (порядок
    тот же), None — все. Каждый источник событий читает не больше limit самых новых: иначе ради одной страницы
    читалась бы и сравнивалась вся история базы. crystal — только события записей этого кристалла
    (amemo.crystals), у связи — оба её конца; None — все кристаллы."""
    since = _history_moment(since, "since")
    until = _history_moment(until, "until")
    if since is not None and until is not None and since >= until:
        raise records.RecordError("since must be strictly earlier than until")
    if not isinstance(who, str) or who not in WHO:
        raise records.RecordError(f"who {who!r}: allowed are {', '.join(WHO)}")
    limit = _history_limit(limit)
    target, record_id, normalized_ref = _history_ref(conn, ref)
    params = {"since": since, "until": until, "record_id": record_id, "target": target, "limit": limit,
              "who": f"{who}:", "crystal": crystal}
    timed_events = []

    def in_crystal(column: str) -> str:
        """Условие «запись column — в кристалле crystal» (пусто без фильтра)."""
        seen = f"AND {visibility.record_sql(column)} " if visibility.current() is not None else ""
        if crystal is None:
            return seen
        return seen + f"AND EXISTS (SELECT 1 FROM atom x WHERE x.id = {column} AND x.crystal = %(crystal)s) "

    def add(kind, event_id, at, **fields):
        timed_events.append((at, {"type": kind, "id": str(event_id), "at": at.isoformat(), **fields}))

    with conn.cursor(row_factory=dict_row) as cur:
        scope = "AND r.atom_id = %(record_id)s" if target is not None else \
            "AND NOT EXISTS (SELECT 1 FROM activity m WHERE m.id = cs.activity AND m.kind = 'migration')"
        # сначала limit новых ревизий, потом их предшественницы: тела старых ревизий не читаются. Лента всей базы не
        # показывает служебные ревизии миграций (legacy_entities), история записи — показывает
        rows = cur.execute(
            "SELECT r.*, p.payload AS previous_payload, p.content_hash AS previous_content_hash, "
            "p.schema_version AS previous_schema FROM ("
            "SELECT r.id, r.atom_id AS record_id, r.n, r.payload, r.content_hash, r.valid_from, r.valid_to, "
            f"r.recorded_at, r.changeset_id, cs.agent, {_PERSON} AS person "
            "FROM atom_revision r JOIN changeset cs ON cs.id = r.changeset_id "
            f"WHERE {_history_interval('r.recorded_at', since, until)} AND {_history_who('cs.agent', who)} "
            f"AND {visibility.revision_sql('r')} {scope} {in_crystal('r.atom_id')}ORDER BY r.recorded_at DESC, r.id DESC LIMIT %(limit)s) r "
            f"LEFT JOIN atom_revision p ON p.atom_id = r.record_id AND p.n = r.n - 1 AND {visibility.revision_sql('p')}", params).fetchall()
        for row in rows:
            previous = row["previous_payload"]
            if previous is not None and row["previous_schema"] == legacy_entities.LEGACY_SCHEMA:
                previous = legacy_entities.as_atom_payload(previous)     # тело бывшего объекта — в форме атома
            add("revision", row["id"], row["recorded_at"], ref=f"atm:{row['record_id']}",
                revision=row["n"], agent=row["agent"], recorded_at=row["recorded_at"].isoformat(),
                changeset=str(row["changeset_id"]), **_person(row),
                previous_content_hash=row["previous_content_hash"], content_hash=row["content_hash"],
                valid_from=row["valid_from"].isoformat() if row["valid_from"] else None,
                valid_to=row["valid_to"].isoformat() if row["valid_to"] else None,
                changes=diff(previous if previous is not None else {}, row["payload"]))
        scope = "AND r.atom_id = %(record_id)s" if target is not None else ""
        rows = cur.execute(
            "SELECT r.id, r.atom_id AS record_id, r.n, r.review_state, r.reviewed_by, r.reviewed_at "
            "FROM atom_revision r WHERE r.reviewed_at IS NOT NULL "
            f"AND {_history_interval('r.reviewed_at', since, until)} AND {_history_who('r.reviewed_by', who)} "
            f"AND {visibility.revision_sql('r')} {scope} {in_crystal('r.atom_id')}ORDER BY r.reviewed_at DESC, r.id DESC LIMIT %(limit)s",
            params).fetchall()
        for row in rows:
            add("review", row["id"], row["reviewed_at"], ref=f"atm:{row['record_id']}",
                revision=row["n"], agent=row["reviewed_by"], review_state=row["review_state"],
                reviewed_at=row["reviewed_at"].isoformat(), reviewed_by=row["reviewed_by"])

        changed_at = _history_interval("changed_at", since, until)
        scope = "AND record_id = %(record_id)s" if target is not None else ""
        rows = cur.execute(
            "SELECT id, target, record_id, status, agent, reason, changed_at, "
            "(SELECT p.status FROM status_log p WHERE p.record_id = status_log.record_id "
            "AND (p.changed_at, p.id) < (status_log.changed_at, status_log.id) "
            "ORDER BY p.changed_at DESC, p.id DESC LIMIT 1) AS previous FROM status_log "
            f"WHERE {changed_at} AND {_history_who('agent', who)} {scope} {in_crystal('status_log.record_id')}"
            "ORDER BY changed_at DESC, id DESC LIMIT %(limit)s", params).fetchall()
        for row in rows:
            add("status", row["id"], row["changed_at"],
                ref=f"atm:{row['record_id']}", status=row["status"],
                **({"returned": True} if row["previous"] in ("deprecated", "rejected", "superseded")
                   and row["status"] not in ("deprecated", "rejected", "superseded") else {}),
                changed_at=row["changed_at"].isoformat(), agent=row["agent"], reason=_status_reason(row["reason"]))

        # переносы по папкам (amemo/folders.py): from / to — путь или None («без папки»)
        rows = cur.execute(
            f"SELECT id, target, record_id, folder_from, folder_to, agent, changed_at FROM folder_log "
            f"WHERE {changed_at} AND {_history_who('agent', who)} {scope} {in_crystal('folder_log.record_id')}"
            "ORDER BY changed_at DESC, id DESC LIMIT %(limit)s", params).fetchall()
        for row in rows:
            add("folder", row["id"], row["changed_at"],
                ref=f"atm:{row['record_id']}",
                changed_at=row["changed_at"].isoformat(), agent=row["agent"],
                **{"from": row["folder_from"], "to": row["folder_to"]})

        scope = "AND (l.src_atom = %(record_id)s OR l.dst_atom = %(record_id)s)" if target is not None else ""
        scope += f" {in_crystal('l.src_atom')}{in_crystal('l.dst_atom')}"          # связь — оба конца в кристалле
        ends = "l.id, l.rel, l.src_atom, l.dst_atom"
        created = cur.execute(
            f"SELECT {ends}, l.created_at AS at, l.agent, l.changeset_id, "
            f"{_PERSON.replace('cs.person', '(SELECT lc.person FROM changeset lc WHERE lc.id = l.changeset_id)')} "
            "AS person FROM link l "
            f"WHERE {_history_interval('l.created_at', since, until)} AND {_history_who('l.agent', who)} {scope} "
            "ORDER BY l.created_at DESC, l.id DESC LIMIT %(limit)s", params).fetchall()
        # вывел связь пакет retired_by — его автор, не автор связи
        retired = cur.execute(
            f"SELECT {ends}, l.retired_at AS at, rc.agent, {_PERSON.replace('cs.person', 'rc.person')} AS person "
            "FROM link l JOIN changeset rc ON rc.id = l.retired_by "
            f"WHERE l.retired_at IS NOT NULL AND {_history_interval('l.retired_at', since, until)} "
            f"AND {_history_who('rc.agent', who)} {scope} "
            "ORDER BY l.retired_at DESC, l.id DESC LIMIT %(limit)s", params).fetchall()
        for kind, rows, moment in (("link_created", created, "created_at"), ("link_retired", retired, "retired_at")):
            for row in rows:
                src, dst = f"atm:{row['src_atom']}", f"atm:{row['dst_atom']}"
                made = {"changeset": str(row["changeset_id"])} if kind == "link_created" else {}
                add(kind, row["id"], row["at"], rel=row["rel"], src=src, dst=dst, agent=row["agent"],
                    **{moment: row["at"].isoformat()}, **made, **_person(row))

    timed_events.sort(key=lambda item: (item[0], item[1]["type"], item[1]["id"]))
    if limit is not None:
        timed_events = timed_events[-limit:]
    return {
        "recipe": "what_changed", "ref": normalized_ref,
        "since": since.isoformat() if since else None, "until": until.isoformat() if until else None,
        "events": [event for _, event in timed_events], "retrieval_id": None,
    }


def exact_fact(conn: psycopg.Connection, query: str, *, agent: str, activity=None,
               limit: int = 10, target=None, kind=None, entity_class=None, statuses=None,
               include_record: bool = False, provider: embed.EmbeddingProvider | None = None,
               usefulness: bool = True, log: bool = True, now=None, on_semantic_error: str = "raise",
               lang: str | None = None, about=None, author=None, owner=None, crystal=None, tags=None,
               since=None, coverage: bool = False) -> dict:
    """Найти марку или формулировку всеми четырьмя каналами, не выбирая один «лучший» ответ.

    author — one or several authors relative to owner (amemo.authorship): a condition inside every channel, so it
    applies before ranking and the limit. crystal — id кристалла или нескольких (amemo.crystals): так же внутри каждого
    канала; None — все кристаллы. tags — на записи стоят все эти теги; since — изменена не раньше этого времени.

    about — id записи: искать в пределах объекта — записи о нём и о его частях (search.object_scope).
    Марка не нашлась ни целиком, ни по началу — запасной канал code_fuzzy (марки на одну-две правки).

    kind — код строкой или несколько кодов (search._codes); устаревший entity_class — то же, что kind (до 0.3.0);
    log=False — выдача не пишется
    в retrieval, retrieval_id равен None. on_semantic_error — что делать, если provider не может посчитать вектор
    запроса (не та модель, нет fastembed, сбой модели, неизвестный AMEMO_BACKEND): raise — EmbeddingError, skip —
    смысловой канал пропускается с причиной в channels.reasons.vector, остальные каналы отвечают как обычно.
    lang — язык фрагмента находки (amemo.lang; None — ru, затем en); на поиск он не влияет: запрос идёт по всем
    слотам. coverage — посчитать embedding_coverage (доля записей с вектором, запрос по всей базе); иначе None.

    Запасной ход: полнотекстовый канал требует все слова запроса сразу, и длинный вопрос часто не находит ничего.
    Когда fts пуст, а слов в запросе больше одного, канал fts_any ищет записи хотя бы с одним из слов
    (search._fts_any). Он появляется в channels.used, только если что-то нашёл: без находок ответ прежний."""
    filters = {"target": target, "kind": search._codes(kind, "kind"),
               "entity_class": search._codes(entity_class, "entity_class"), "statuses": statuses,
               "scope": search.object_scope(conn, about) if about is not None else None,
               "author": authorship.check_scope(author), "owner": owner, "crystal": crystal, "tags": tags,
               "since": since}
    durations = {}
    channels = {
        "code_exact": _timed("code_exact", lambda: search._code_exact(conn, query, **filters), durations),
        "code_prefix": _timed("code_prefix", lambda: search._code_prefix(conn, query, **filters), durations),
        "fts": _timed("fts", lambda: search._fts(conn, query, **filters), durations),
        "vector": None,
    }
    weights = search.RANKING_V1["recipes"]["exact_fact"]
    if not channels["code_exact"] and not channels["code_prefix"]:
        fuzzy = _timed("code_fuzzy", lambda: search._code_fuzzy(conn, query, **filters), durations)
        if fuzzy:
            channels["code_fuzzy"] = fuzzy
            weights = {**weights, "code_fuzzy": search.RANKING_V1["fallbacks"]["code_fuzzy"]}
    if not channels["fts"]:
        loose = _timed("fts_any", lambda: search._fts_any(conn, query, **filters), durations)
        if loose:
            channels["fts_any"] = loose
            weights = {**weights, "fts_any": search.RANKING_V1["fallbacks"]["fts_any"]}
    model, selected, reason = _select(conn, provider, on_semantic_error)
    if selected is not None and not query.strip():
        reason = "empty_query"
    if selected is not None and reason is None:
        vector, reason = _query_vector(model, selected, query, on_semantic_error)
        if vector is not None:
            channels["vector"] = _timed(
                "vector", lambda: search._vector(conn, vector, model[0], **filters), durations)
    reasons = {"vector": reason} if reason is not None else {}
    return _response(conn, "exact_fact", channels, query=query, agent=agent, activity=activity,
                     limit=limit, include_record=include_record,
                     semantic="used" if channels["vector"] is not None else "unavailable",
                     reasons=reasons, model=model, durations_ms=durations, useful=usefulness, log=log, now=now,
                     lang=lang, weights=weights, coverage=coverage)


def _source_document(conn: psycopg.Connection, ref: str):
    """Запись-образец similar (atm:/ent: с UUID или ключом) и поисковый документ её текущей ревизии."""
    target, record_id = records.resolve(conn, ref)
    table = target
    row = conn.execute(
        f"SELECT rec.id, r.id, d.document FROM {table} rec "
        f"LEFT JOIN {table}_current r ON r.{table}_id = rec.id "
        f"LEFT JOIN search_document d ON d.target = %(target)s AND d.record_id = rec.id "
        f"AND d.revision_id = r.id "
        f"WHERE rec.id = %(record_id)s",
        {"target": target, "record_id": record_id}).fetchone()
    if row is None:
        raise records.RecordNotFound(f"{ref}: no such record")
    if row[1] is None:
        raise records.RecordError(f"{ref}: the record has no current revision")
    if row[2] is None:
        raise records.RecordError(f"{ref}: no search document of the current revision")
    return target, record_id, row[2]


def similar(conn: psycopg.Connection, query: str, *, agent: str, activity=None,
            limit: int = 10, target=None, kind=None, entity_class=None, statuses=None,
            include_record: bool = False, provider: embed.EmbeddingProvider | None = None,
            usefulness: bool = True, log: bool = True, now=None, on_semantic_error: str = "raise",
            lang: str | None = None, author=None, owner=None, crystal=None) -> dict:
    """Найти похожие записи по тексту либо по atm:/ent: ссылке (UUID или ключ) на существующую запись.

    Фильтры, log, on_semantic_error и lang — как у exact_fact: при skip похожие по тексту ищет один канал fts."""
    if not isinstance(query, str):
        raise ValueError("the query must be a string")
    kind, entity_class = search._codes(kind, "kind"), search._codes(entity_class, "entity_class")
    source = None
    fts_query = query
    if query.startswith(("atm:", "ent:")):
        source = _source_document(conn, query)
        source_target, source_id, fts_query = source
        # the other version of the same record is that record, not a similar one (amemo/versions): left out in the
        # channels, before the limit
        from .versions import view as versions_view
        paired = [r[0] for r in conn.execute(versions_view.same_record_sql("%(id)s::uuid")[1:-1],
                                             {"id": source_id})]
        exclude = (source_target, [source_id, *paired])
    else:
        exclude = None
    filters = {"target": target, "kind": kind, "entity_class": entity_class,
               "statuses": statuses, "exclude": exclude, "author": authorship.check_scope(author), "owner": owner,
               "crystal": crystal}
    durations = {}
    channels = {"vector": None, "fts": None}
    model, selected, reason = _select(conn, provider, on_semantic_error)
    if selected is not None and not fts_query.strip():
        reason = "empty_query"
    if selected is not None and reason is None:
        if source is None:
            vector, reason = _query_vector(model, selected, query, on_semantic_error)
        else:
            stored = search._current_embedding(conn, source[0], source[1], model[0])
            if stored is None:
                reason = "source_embedding_missing"
                vector = None
            else:
                vector = stored[0]
        if vector is not None:
            channels["vector"] = _timed(
                "vector", lambda: search._vector(conn, vector, model[0], **filters), durations)
    channels["fts"] = _timed("fts", lambda: search._fts(conn, fts_query, **filters), durations)
    reasons = {"vector": reason} if reason is not None else {}
    return _response(conn, "similar", channels, query=query, agent=agent, activity=activity,
                     limit=limit, include_record=include_record,
                     semantic="used" if channels["vector"] is not None else "unavailable",
                     reasons=reasons, model=model, durations_ms=durations, useful=usefulness, log=log, now=now,
                     lang=lang)


GRAPH_LIMIT = 300                    # узлов графа по умолчанию (around_entity, overview); контракт /graph — до 1000
_GRAPH_STRUCTURAL = {"about", "derived_from"}
_GRAPH_ROLE_RANK = {"primary": 0, "secondary": 1, "derived": 2}


def _graph_node_rows(conn: psycopg.Connection, refs) -> dict:
    refs = list(refs)
    if not refs:
        return {}
    ids = [ref.split(":", 1)[1] for ref in refs]
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(
            "SELECT rec.id, rec.key, rec.kind, rec.status, rec.crystal, r.id AS revision_id, r.n AS revision, "
            "coalesce(k.body->>'family', 'work') AS family, "
            "rec.kind = 'document' AND r.payload ? 'bib' AS card FROM atom rec "
            "JOIN atom_current r ON r.atom_id = rec.id "
            "LEFT JOIN crystal_ontology o ON o.crystal=rec.crystal LEFT JOIN ontology_code k ON k.snapshot=o.snapshot AND k.scheme='kind' AND k.code=rec.kind "
            f"WHERE {visibility.sql('rec')} AND rec.id = ANY(%(ids)s::uuid[]) AND r.atom_id = ANY(%(ids)s::uuid[])",
            {"ids": ids}).fetchall()
    nodes = {}
    for row in rows:
        ref = f"atm:{row['id']}"
        nodes[ref] = {
            "ref": ref, "target": "atom", "key": row["key"], "kind": row["kind"],
            "status": row["status"], "revision": row["revision"], "_revision_id": row["revision_id"],
            "_family": row["family"], "_crystal": row["crystal"], "_card": row["card"],
        }
    return nodes


def _graph_rels(conn: psycopg.Connection, rels) -> frozenset[str] | None:
    """Набор видов связей для обхода: None — все; иначе коды словаря rel (about и derived_from — тоже)."""
    if rels is None:
        return None
    if isinstance(rels, str) or not hasattr(rels, "__iter__"):
        raise records.RecordError("rels must be a set of link types, not a string")
    items = list(rels)
    if not all(isinstance(value, str) for value in items):
        raise records.RecordError("rels: link types are code strings")
    values = frozenset(items)
    if not values:
        raise records.RecordError("rels: an empty set of link types")
    known = {row[0] for row in conn.execute("SELECT code FROM concept WHERE scheme = 'rel'")}
    unknown = values - known
    if unknown:
        raise records.RecordError(f"rels: unknown link types {', '.join(sorted(unknown))}")
    return values


def _graph_edges(conn: psycopg.Connection, frontier, rels: frozenset[str] | None, *, inner: bool = False) -> list[dict]:
    """Активные link и структурные ребра только текущих ревизий, прилегающие к frontier; inner — только рёбра,
    оба конца которых во frontier (обзор: рёбра между вернувшимися узлами)."""
    ids = [ref.split(":", 1)[1] for ref in frontier]
    join = "AND" if inner else "OR"
    link_rels = None if rels is None else sorted(rels - _GRAPH_STRUCTURAL)
    params = {"ids": ids, "rels": link_rels}
    edges = []
    with conn.cursor(row_factory=dict_row) as cur:
        if link_rels is None or link_rels:
            condition = "AND l.rel = ANY(%(rels)s)" if link_rels is not None else ""
            rows = cur.execute(
                "SELECT l.id, l.rel, l.src_atom AS src, l.dst_atom AS dst, "
                "l.qualifiers, l.confidence, l.changeset_id, l.agent, l.created_at FROM link l "
                f"WHERE {visibility.edge_sql('l.src_atom', 'l.dst_atom')} AND l.retired_at IS NULL "
                f"AND {link_review.shown_sql()} AND (l.src_atom = ANY(%(ids)s::uuid[]) "
                f"{join} l.dst_atom = ANY(%(ids)s::uuid[])) {condition} ORDER BY l.id",
                params).fetchall()
            for row in rows:
                edges.append({
                    "id": str(row["id"]), "rel": row["rel"],
                    "src": f"atm:{row['src']}", "dst": f"atm:{row['dst']}",
                    "changeset": str(row["changeset_id"]), "agent": row["agent"],
                    "created_at": row["created_at"].isoformat(), "confidence": row["confidence"],
                    **({"qualifiers": row["qualifiers"]} if row["qualifiers"] is not None else {}),
                })
        for field in sorted(_GRAPH_STRUCTURAL if rels is None else _GRAPH_STRUCTURAL & rels):
            table, other = _GRAPH_FIELD_TABLES[field]
            # исходящие (поле атома из frontier) и входящие (поле другого атома ведёт во frontier); условие
            # на atom_id без OR — его PostgreSQL подставляет внутрь atom_current, а не читает все ревизии
            select = (f"SELECT r.atom_id, f.{other} AS other_id, r.id AS revision_id, r.changeset_id, cs.agent, "
                      f"r.recorded_at AS created_at FROM atom_current r JOIN {table} f ON f.revision_id = r.id "
                      f"JOIN changeset cs ON cs.id = r.changeset_id AND {visibility.edge_sql('r.atom_id', f'f.{other}')} ")
            if inner:
                query = (f"{select} WHERE r.atom_id = ANY(%(ids)s::uuid[]) AND f.{other} = ANY(%(ids)s::uuid[]) "
                         "ORDER BY revision_id, other_id")
            else:
                query = (f"{select} WHERE r.atom_id = ANY(%(ids)s::uuid[]) UNION "
                         f"{select} WHERE f.{other} = ANY(%(ids)s::uuid[]) AND r.atom_id = ANY(ARRAY("
                         f"SELECT ar.atom_id FROM {table} g JOIN atom_revision ar ON ar.id = g.revision_id "
                         f"WHERE g.{other} = ANY(%(ids)s::uuid[]))) "
                         "ORDER BY revision_id, other_id")
            rows = cur.execute(query, params).fetchall()
            for row in rows:
                edges.append({
                    "id": f"{field}:{row['revision_id']}:{row['other_id']}", "rel": field,
                    "src": f"atm:{row['atom_id']}", "dst": f"atm:{row['other_id']}",
                    "changeset": str(row["changeset_id"]), "agent": row["agent"],
                    "created_at": row["created_at"].isoformat(), "confidence": None,
                })
    return edges


def _ref_ids(refs) -> dict[uuid.UUID, str]:
    ids = {}
    for ref in refs:
        try:
            ids[uuid.UUID(ref.split(":", 1)[1])] = ref
        except (ValueError, IndexError):
            pass
    return ids


def _version_edges(conn: psycopg.Connection, refs, rels: frozenset[str] | None, others: dict | None = None
                   ) -> list[dict]:
    """Edges between the given nodes (inner, as _graph_edges) with the links of their other versions too
    (amemo/versions: versions_of, or others when the caller has it): a link that ends on a cloud row folded into a
    node is drawn from that node, and a link both versions have is drawn once, the node's own first
    (view-r4-map-loses-cloud-links)."""
    from .versions import view as versions_view
    ids = _ref_ids(refs)
    others = versions_view.versions_of(conn, ids) if others is None else others
    if not others:
        return _graph_edges(conn, list(refs), rels, inner=True)
    into = {f"atm:{v}": ids[n] for v, n in others.items()}
    edges = _graph_edges(conn, [*refs, *into], rels, inner=True)
    edges.sort(key=lambda e: (e["src"] in into or e["dst"] in into))      # stable: the nodes' own links first
    seen, out = set(), []
    for edge in edges:
        src, dst = into.get(edge["src"], edge["src"]), into.get(edge["dst"], edge["dst"])
        key = (src, dst, edge["rel"])
        if src == dst or key in seen:
            continue
        seen.add(key)
        out.append({**edge, "src": src, "dst": dst})
    return out


def _version_map(conn: psycopg.Connection, refs, others: dict, ids: dict | None = None) -> tuple[list[dict], dict]:
    """_version_edges (every kind of link) and _version_degrees from one read of the links of the nodes and their
    versions: the lines are those with both ends among them, the degree of a node with versions counts all of its
    distinct (direction, far end, rel) as _version_degrees does."""
    from .versions import view as versions_view
    ids = _ref_ids(refs) if ids is None else ids
    into = {f"atm:{v}": ids[n] for v, n in others.items()}
    owner = {**{r: r for r in refs}, **into}
    edges = _graph_edges(conn, list(owner), None)
    outside = {e[k] for e in edges for k in ("src", "dst")} - set(owner)
    far = {f"atm:{a}": f"atm:{b}" for a, b in versions_view.shown_as(
        conn, {uuid.UUID(x.split(":", 1)[1]) for x in outside}).items()} if outside and others else {}
    with_versions = {ids[n] for n in others.values()}
    found: dict[str, set] = {r: set() for r in with_versions}
    inner = []
    for edge in edges:
        src, dst = edge["src"], edge["dst"]
        if src in owner and dst in owner:
            inner.append(edge)
        for near, other, direction in ((src, dst, "out"), (dst, src, "in")):
            node = owner.get(near)
            if node in found:
                end = owner.get(other) or far.get(other, other)
                if end != node:
                    found[node].add((direction, end, edge["rel"]))
    inner.sort(key=lambda e: (e["src"] in into or e["dst"] in into))      # stable: the nodes' own links first
    seen, out = set(), []
    for edge in inner:
        src, dst = owner[edge["src"]], owner[edge["dst"]]
        key = (src, dst, edge["rel"])
        if src == dst or key in seen:
            continue
        seen.add(key)
        out.append({**edge, "src": src, "dst": dst})
    uid = {ref: i for i, ref in ids.items()}
    return out, {uid[node]: len(links) for node, links in found.items()}


def _version_degrees(conn: psycopg.Connection, others: dict) -> dict:
    """degree (UUID → number) of the nodes that have other versions (others: version → node, versions_of): the
    distinct (direction, far end, rel) of the links of all its versions, a far end folded as the lines are (a
    version of a node is that node, a cloud row stands as shown_as) — so the number equals the links drawn and
    listed (view-r5-degree-does-not-fit-lines). Nodes without versions keep the degree counted in SQL."""
    from .versions import view as versions_view
    if not others:
        return {}
    nodes = set(others.values())
    owner = {**{i: i for i in nodes}, **others}
    edges = _graph_edges(conn, [f"atm:{i}" for i in owner], None)
    ends = {uuid.UUID(e[k][4:]) for e in edges for k in ("src", "dst")} - set(owner)
    far = versions_view.shown_as(conn, ends)
    found: dict = {node: set() for node in nodes}
    for edge in edges:
        src, dst = uuid.UUID(edge["src"][4:]), uuid.UUID(edge["dst"][4:])
        for near, other, direction in ((src, dst, "out"), (dst, src, "in")):
            if near not in owner:
                continue
            node = owner[near]
            end = owner.get(other) or far.get(other, other)
            if end != node:
                found[node].add((direction, end, edge["rel"]))
    return {node: len(links) for node, links in found.items()}


# структурные поля: таблица и столбец второго конца — атома, о котором говорит (about, упоминание) или из которого
# выведен (derived_from) атом
_GRAPH_FIELD_TABLES = {"about": ("atom_about", "about_id"), "derived_from": ("atom_derived", "atom_id")}


def _graph_adjacent_sql(rels: frozenset[str] | None, *, ids: str = "%(ids)s::uuid[]") -> str:
    """Строки (near, far) — текущие рёбра, у которых конец near в массиве ids (параметр %(ids)s или подзапрос
    ARRAY(…) — выражение из кода, не из запроса): действующие link (с %(rels)s, если набор видов задан) и поля
    about/derived_from текущих ревизий. Ребро с обоими концами в ids — две строки, по одной на конец: так степень
    считает его у обоих. Таблицы и столбцы — из _GRAPH_FIELD_TABLES."""
    link_rels = None if rels is None else rels - _GRAPH_STRUCTURAL
    parts = []
    if link_rels is None or link_rels:
        condition = " AND l.rel = ANY(%(rels)s)" if link_rels is not None else ""
        for near, far in (("src", "dst"), ("dst", "src")):
            parts.append(f"SELECT l.{near}_atom AS near, l.{far}_atom AS far FROM link l WHERE l.retired_at IS NULL "
                         f"AND {link_review.shown_sql()} AND l.{near}_atom = ANY({ids}){condition}")
    for field in sorted(_GRAPH_STRUCTURAL if rels is None else _GRAPH_STRUCTURAL & rels):
        table, other = _GRAPH_FIELD_TABLES[field]
        joined = f"FROM atom_current r JOIN {table} f ON f.revision_id = r.id"
        parts.append(f"SELECT r.atom_id AS near, f.{other} AS far {joined} WHERE r.atom_id = ANY({ids})")
        # входящие: условие на atom_id без OR — PostgreSQL подставляет его внутрь atom_current (см. _graph_edges)
        parts.append(f"SELECT f.{other} AS near, r.atom_id AS far {joined} WHERE f.{other} = ANY({ids}) "
                     f"AND r.atom_id = ANY(ARRAY(SELECT ar.atom_id FROM {table} g JOIN atom_revision ar "
                     f"ON ar.id = g.revision_id WHERE g.{other} = ANY({ids})))")
    edges = " UNION ALL ".join(parts) or "SELECT NULL::uuid AS near, NULL::uuid AS far WHERE false"
    if visibility.current() is None:
        return edges
    return f"SELECT e.near, e.far FROM ({edges}) e WHERE {visibility.edge_sql('e.near', 'e.far')}"


def _graph_marks(conn: psycopg.Connection, nodes: dict, degrees: dict | None = None) -> None:
    """degree — число текущих связей узла во всей базе (входящих и исходящих, с любыми соседями), одним агрегатом
    (degrees — уже посчитанные, UUID → число); pending — у записи есть открытый пункт очереди проверки (queued или
    claimed), одним запросом."""
    ids = [ref.split(":", 1)[1] for ref in nodes]
    if not ids:
        return
    if degrees is None:
        degrees = dict(conn.execute(f"SELECT near, count(*) FROM ({_graph_adjacent_sql(None)}) e GROUP BY near",
                                    {"ids": ids}).fetchall())
    pending = {row[0] for row in conn.execute(
        "SELECT DISTINCT record_id FROM review_item WHERE record_id = ANY(%s::uuid[]) "
        "AND state IN ('queued', 'claimed')", (ids,))}
    for ref, node in nodes.items():
        record_id = uuid.UUID(ref.split(":", 1)[1])
        node["degree"] = degrees.get(record_id, 0)
        node["pending"] = record_id in pending


def _graph_neighbours(conn: psycopg.Connection, frontier, rels: frozenset[str] | None, statuses,
                      crystal=None) -> set[str]:
    """Соседи frontier по текущим рёбрам, у которых есть текущая ревизия и статус из statuses (и кристалл crystal,
    если задан), — только ссылки: счёт узлов за пределом обхода (total) без путей и подписей."""
    ids = [ref.split(":", 1)[1] for ref in frontier]
    if not ids:
        return set()
    rows = conn.execute(
        f"WITH n AS (SELECT DISTINCT far AS id FROM ({_graph_adjacent_sql(rels)}) e) "
        "SELECT 'atm', a.id FROM atom a JOIN n ON n.id = a.id WHERE a.status = ANY(%(statuses)s) "
        + ("AND a.crystal = %(crystal)s " if crystal is not None else "") +
        "AND NOT (a.kind = 'document' AND EXISTS (SELECT 1 FROM atom_current k WHERE k.atom_id = a.id "
        "AND k.payload ? 'bib')) "
        "AND EXISTS (SELECT 1 FROM atom_revision r WHERE r.atom_id = a.id AND r.review_state <> 'declined')",
        {"ids": ids, "rels": None if rels is None else sorted(rels - _GRAPH_STRUCTURAL),
         "statuses": list(statuses), "crystal": crystal}).fetchall()
    return {f"{prefix}:{record_id}" for prefix, record_id in rows}


def _graph_source_roles(conn: psycopg.Connection, nodes: dict) -> dict:
    revision_ids = [node["_revision_id"] for node in nodes.values() if node["target"] == "atom"]
    roles = {ref: [] for ref, node in nodes.items() if node["target"] == "atom"}
    if not revision_ids:
        return roles
    rows = conn.execute("SELECT atom_revision_id, role FROM source WHERE atom_revision_id = ANY(%s::uuid[]) "
                        "ORDER BY atom_revision_id, position", (revision_ids,)).fetchall()
    by_revision = {node["_revision_id"]: ref for ref, node in nodes.items() if node["target"] == "atom"}
    for revision_id, role in rows:
        roles[by_revision[revision_id]].append(role)
    return roles


def _path_confidence(path: dict, edges: dict):
    scored = [edges[edge_id] for edge_id in path["edges"] if edges[edge_id]["rel"] not in _GRAPH_STRUCTURAL]
    if not scored or any(edge["confidence"] is None for edge in scored):
        return None
    return min(edge["confidence"] for edge in scored)


def _path_evidence_role(path: dict, nodes: dict, roles: dict):
    weakest = None
    for ref in path["nodes"]:
        if nodes[ref].get("_family") == "object":
            continue                     # именованный предмет (проект, документ…) — не утверждение, доказательства нет
        atom_roles = roles[ref]
        if not atom_roles or any(role not in _GRAPH_ROLE_RANK for role in atom_roles):
            return None
        rank = max(_GRAPH_ROLE_RANK[role] for role in atom_roles)
        weakest = rank if weakest is None else max(weakest, rank)
    if weakest is None:
        return None
    return next(role for role, rank in _GRAPH_ROLE_RANK.items() if rank == weakest)


def _author_refs(conn, refs, author, owner):
    if not refs or author in (None, "all"):
        return refs
    params = {"ids": [ref[4:] for ref in refs]}
    where = ["a.id = ANY(%(ids)s::uuid[])"]
    authorship.scope_condition(conn, "atom", "a.id", author, owner, where, params)
    return {f"atm:{row[0]}" for row in conn.execute(
        f"SELECT a.id FROM atom a WHERE {' AND '.join(where)}", params)}


def around_entity(conn: psycopg.Connection, ref: str, *, depth: int = 1, rels=None, statuses=None,
                  limit: int | None = GRAPH_LIMIT, crystal=None, author=None, owner=None) -> dict:
    """Кратчайшие пути от записи (ref — atm:/ent: с UUID или ключом) по link/about/derived_from; узел посещается
    один раз.

    rels — набор видов связей (about и derived_from — тоже), statuses — статусы соседей, как у других рецептов.
    При равной длине путь выбирается по последовательности id рёбер, затем по ref; рёбра вне дерева кратчайших
    путей (параллельные связи, связи между уже найденными узлами) не возвращаются.

    limit — сколько узлов (вместе с начальным) найти, не больше: обход останавливается на нём, ближние узлы —
    раньше дальних, в том же порядке, что без предела; truncated — были узлы сверх предела. None — без предела.
    total — сколько узлов было бы без предела: за пределом обход досчитывает только ссылки соседей, без путей.
    У узла degree — число его текущих связей во всей базе, pending — открытый пункт очереди проверки.
    crystal — обход не заходит в соседей другого кристалла (amemo.crystals); сама запись ref показывается всегда.
    Карточка документа (вид document с bib) — не узел карты (литература 5.7): соседом не бывает, только ref."""
    if isinstance(depth, bool) or not isinstance(depth, int) or not 1 <= depth <= 3:
        raise records.RecordError("depth must be an integer from 1 to 3")
    if limit is not None and (isinstance(limit, bool) or not isinstance(limit, int) or limit < 1):
        raise records.RecordError(f"limit {limit!r}: an integer from 1 or None is required")
    _, _, start = _history_ref(conn, ref)
    allowed_statuses = search._channel_statuses(statuses)
    rels = _graph_rels(conn, rels)
    nodes = _graph_node_rows(conn, [start])
    if start not in nodes:
        raise records.RecordError(f"{start}: the record has no current revision")
    if not _author_refs(conn, {start}, author, owner):
        return {"recipe": "around_entity", "start": start, "depth": depth, "nodes": [], "edges": [],
                "paths": [], "truncated": False, "total": 0, "retrieval_id": None}
    nodes[start]["depth"] = 0
    paths = {start: {"nodes": [start], "edges": []}}
    result_edges = []
    visited = {start}
    frontier = [start]
    truncated = False

    from .versions import view as versions_view
    absorbed: set[str] = set()          # other versions of the nodes found: they are those nodes (amemo/versions)
    for level in range(1, depth + 1):
        # each node with its versions: their links are its links, drawn from it, and a far end goes through its own
        # fold (a cloud row whose own version stands for it is that version) before the limit and the total
        # (view-r4-around-misses-cloud-links); one crystal only: its rows as they are
        into = {} if crystal is not None else {f"atm:{v}": f"atm:{n}" for v, n in versions_view.versions_of(
            conn, [uuid.UUID(ref.split(":", 1)[1]) for ref in frontier]).items() if f"atm:{v}" not in visited}
        adjacent = _graph_edges(conn, [*frontier, *into], rels)
        if crystal is None:
            far = {f"atm:{a}": f"atm:{b}" for a, b in versions_view.shown_as(conn, {
                uuid.UUID(edge[end].split(":", 1)[1]) for edge in adjacent for end in ("src", "dst")
                if edge[end] not in into and edge[end] not in visited}).items()}
            # a far end folds into its own version only when that one passes the same status and author filter, as
            # folded_sql does in lists; else the cloud row stays the neighbour (view-r5-around-filter-drops-cloud)
            passing = {ref for ref, info in _graph_node_rows(conn, set(far.values())).items()
                       if info["status"] in allowed_statuses}
            passing = _author_refs(conn, passing, author, owner) if passing else passing
            far = {a: b for a, b in far.items() if b in passing}
            folded_edges, seen_edges = [], set()
            for edge in adjacent:
                src = into.get(edge["src"]) or far.get(edge["src"], edge["src"])
                dst = into.get(edge["dst"]) or far.get(edge["dst"], edge["dst"])
                # an end that is a version of a node found before is that node: already visited
                if src == dst or (src, dst, edge["rel"]) in seen_edges or src in absorbed or dst in absorbed:
                    continue
                seen_edges.add((src, dst, edge["rel"]))
                folded_edges.append({**edge, "src": src, "dst": dst})
            adjacent = folded_edges
            absorbed |= set(into)
        candidate_refs = {edge[end] for edge in adjacent for end in ("src", "dst")} - visited
        candidates_info = _graph_node_rows(conn, _author_refs(conn, candidate_refs, author, owner))
        frontier_set = set(frontier)
        candidates = []
        for edge in adjacent:
            for current, neighbor, direction in ((edge["src"], edge["dst"], "forward"),
                                                 (edge["dst"], edge["src"], "reverse")):
                if current not in frontier_set or neighbor in visited:
                    continue
                info = candidates_info.get(neighbor)
                if info is None or info["_card"] or info["status"] not in allowed_statuses:
                    continue
                if crystal is not None and info["_crystal"] != crystal:
                    continue
                path_key = (*paths[current]["edges"], edge["id"])
                candidates.append((path_key, neighbor, current, edge, direction, info))
        candidates.sort(key=lambda item: (item[0], item[1], item[2]))
        level_refs = {item[1] for item in candidates}
        next_frontier = []
        for _, neighbor, current, edge, direction, info in candidates:
            if neighbor in visited:
                continue
            if limit is not None and len(nodes) >= limit:
                truncated = True                     # узел сверх предела: обход дальше не идёт
                break
            info["depth"] = level
            nodes[neighbor] = info
            oriented = {**edge, "from": current, "to": neighbor, "direction": direction}
            result_edges.append(oriented)
            paths[neighbor] = {"nodes": [*paths[current]["nodes"], neighbor],
                               "edges": [*paths[current]["edges"], edge["id"]]}
            visited.add(neighbor)
            next_frontier.append(neighbor)
        frontier = next_frontier
        if truncated:
            seen = visited | level_refs
            reached = level_refs
            for _ in range(level + 1, depth + 1):
                reached = _graph_neighbours(conn, reached, rels, allowed_statuses, crystal) - seen
                reached = _author_refs(conn, reached, author, owner)
                seen |= reached
            total = len(seen)
            break
        if not frontier:
            break
    if not truncated:
        total = len(nodes)

    _graph_marks(conn, nodes)
    if crystal is None:
        # a node with versions counts the links of all of them, as its lines (view-r5-degree-does-not-fit-lines)
        ids = _ref_ids(nodes)
        for record_id, degree in _version_degrees(conn, versions_view.versions_of(conn, ids)).items():
            nodes[ids[record_id]]["degree"] = degree
    edge_by_id = {edge["id"]: edge for edge in result_edges}
    roles = _graph_source_roles(conn, nodes)
    public_paths = []
    for ref, path in paths.items():
        if ref == start:
            continue
        public_paths.append({**path, "confidence": _path_confidence(path, edge_by_id),
                             "evidence_role": _path_evidence_role(path, nodes, roles)})
    return {
        "recipe": "around_entity", "start": start, "depth": depth,
        "nodes": [{key: value for key, value in node.items() if not key.startswith("_")}
                  for node in nodes.values()],
        "edges": result_edges, "paths": public_paths, "truncated": truncated, "total": total, "retrieval_id": None,
    }


# Степень всех узлов базы — один агрегат по концам текущих рёбер: действующие link и поля about/derived_from текущих
# ревизий (то же, что _graph_adjacent_sql для набора узлов). Ребро даёт по единице обоим концам.
_OVERVIEW_DEGREE = (
    "cur AS MATERIALIZED (SELECT id, atom_id FROM atom_current), "
    "degree AS (SELECT id, count(*) AS n FROM ("
    f"SELECT l.src_atom AS id FROM link l WHERE l.retired_at IS NULL AND {link_review.shown_sql()} "
    f"UNION ALL SELECT l.dst_atom FROM link l WHERE l.retired_at IS NULL AND {link_review.shown_sql()} "
    "UNION ALL SELECT c.atom_id FROM cur c JOIN atom_about f ON f.revision_id = c.id "
    "UNION ALL SELECT f.about_id FROM cur c JOIN atom_about f ON f.revision_id = c.id "
    "UNION ALL SELECT c.atom_id FROM cur c JOIN atom_derived f ON f.revision_id = c.id "
    "UNION ALL SELECT f.atom_id FROM cur c JOIN atom_derived f ON f.revision_id = c.id) e GROUP BY id)")
# Узлы обзора: записи с текущей ревизией и статусом из набора. С проектом — атомы со статусом из набора, у текущей
# ревизии которых scope.project — этот проект (atm: или прежний ent: того же UUID; кандидаты — по индексу 0010,
# текущая ли ревизия — по cur), и записи на другом конце текущего ребра хотя бы одного такого атома (смежность — по
# индексам рёбер, как в обходе), с текущей ревизией и статусом из набора.
_PROJECT_MEMBERS = (
    "project_atoms AS MATERIALIZED (SELECT r.atom_id AS id FROM atom_revision r JOIN atom a ON a.id = r.atom_id "
    "WHERE r.payload->'scope'->>'project' = ANY(%(project)s::text[]) AND r.id IN (SELECT id FROM cur) "
    "AND a.status = ANY(%(statuses)s)), "
    "project_near AS (SELECT far AS id FROM ("
    + _graph_adjacent_sql(None, ids="ARRAY(SELECT id FROM project_atoms)") + ") e), ")
# Карточка документа — не узел карты (литература 5.7; то же правило, что NOT_CARD в maintenance/scan.py): она живёт в
# «Документах». Тело ревизии (c — cur или atom_current) читается только у вида document.
_NOT_CARD = "NOT (a.kind = 'document' AND (SELECT k.payload ? 'bib' FROM atom_revision k WHERE k.id = c.id))"
_OVERVIEW_NODES = {
    False: (
        # cur — одна строка на атом: соединение, а не IN, — PostgreSQL 16 иначе идёт по индексу atom 50 тыс. раз
        "nodes AS (SELECT 'atm' AS prefix, a.id, a.created_at FROM atom a JOIN cur c ON c.atom_id = a.id "
        f"WHERE a.status = ANY(%(statuses)s) AND {_NOT_CARD})"),
    True: _PROJECT_MEMBERS + (
        "nodes AS (SELECT 'atm' AS prefix, a.id, a.created_at FROM atom a JOIN cur c ON c.atom_id = a.id "
        f"WHERE a.status = ANY(%(statuses)s) AND {_NOT_CARD} AND (a.id IN (SELECT id FROM project_atoms) "
        "OR a.id IN (SELECT id FROM project_near)))"),
}


# Узлы обзора с фильтрами (карта на главной: «только тег наука и вид факт»): записи с текущей ревизией и статусом из
# набора, у которых все теги %(tags)s, вид из %(kinds)s и папка %(folder)s (с вложенными). Пустой фильтр — без условия.
# cards — и карточки документов: только когда спрошен вид document, как в библиотеке.
def _overview_filtered(tags: bool, kinds: bool, folder: str | None, *, project: bool, crystal: bool = False,
                       authors=(), cards: bool = False) -> str:
    where = ["x.status = ANY(%(statuses)s)", *authors]
    if not cards:
        where.append("NOT (x.kind = 'document' AND r.payload ? 'bib')")
    if crystal:
        where.append("x.crystal = %(crystal)s")
    if kinds:
        where.append("x.kind = ANY(%(kinds)s::text[])")
    if folder == "-":                                           # «-» — без папки, как в списке записей
        where.append("x.folder IS NULL")
    elif folder:
        where.append("(x.folder = %(folder)s OR starts_with(x.folder, %(folder)s || '/'))")
    if tags:
        where.append("r.payload->'tags' @> %(tags)s")
    sql = ""
    if project:
        sql = _PROJECT_MEMBERS
        where.append("(x.id IN (SELECT id FROM project_atoms) OR x.id IN (SELECT id FROM project_near))")
    return sql + ("nodes AS (SELECT 'atm' AS prefix, x.id, x.created_at FROM atom x JOIN cur c ON c.atom_id = x.id "
                  f"JOIN atom_revision r ON r.id = c.id WHERE {' AND '.join(where)})")


# Отбор обзора: ranked — все узлы под фильтром по degree (при равенстве новые первыми) с номером и total; хабы —
# первые %(hubs)s; near — соседи хабов по текущим рёбрам (тем же, что считает degree). Предел заполняется по очереди:
# хабы, их соседи по degree, остальные по degree — иначе top-N по degree на базе с хабами — почти одни
# предметы-хабы (проекты, документы), и линий между ними нет.
_OVERVIEW_PICK = (
    "ranked AS MATERIALIZED (SELECT n.prefix, n.id, coalesce(d.n, 0) AS degree, row_number() OVER ("
    "ORDER BY coalesce(d.n, 0) DESC, n.created_at DESC, n.id DESC) AS rank, count(*) OVER () AS total "
    "FROM nodes n LEFT JOIN degree d ON d.id = n.id), "
    "hubs AS MATERIALIZED (SELECT id FROM ranked WHERE rank <= %(hubs)s), "
    "near AS (SELECT DISTINCT far AS id FROM (" + _graph_adjacent_sql(None, ids="ARRAY(SELECT id FROM hubs)") + ") e) "
    "SELECT r.prefix, r.id, r.degree, r.total, r.rank FROM ranked r "
    "ORDER BY CASE WHEN r.rank <= %(hubs)s THEN 0 WHEN r.id IN (SELECT id FROM near) THEN 1 ELSE 2 END, r.rank "
    "LIMIT %(limit)s")
# The same pick in all crystals (amemo/versions): the neighbours of a hub are those of its versions too, and a cloud
# row among them names its own row, which is the node (view-r4-map-loses-cloud-links)
_OVERVIEW_PICK_VERSIONS = _OVERVIEW_PICK.replace(
    "near AS (SELECT DISTINCT far AS id FROM (" + _graph_adjacent_sql(None, ids="ARRAY(SELECT id FROM hubs)") + ") e) ",
    "hub_ids AS MATERIALIZED (SELECT id FROM hubs UNION SELECT p.cloud FROM version_pair p JOIN hubs h ON h.id = p.mine "
    "WHERE p.different IS NULL AND p.cloud IS NOT NULL UNION SELECT p.mine FROM version_pair p JOIN hubs h "
    "ON h.id = p.cloud WHERE p.different IS NULL), "
    "near_ends AS MATERIALIZED (SELECT DISTINCT far AS id FROM ("
    + _graph_adjacent_sql(None, ids="ARRAY(SELECT id FROM hub_ids)") + ") e), "
    "near AS (SELECT id FROM near_ends UNION SELECT p.mine FROM near_ends n JOIN version_pair p ON p.cloud = n.id "
    "AND p.different IS NULL) ")
# and a node ranks by the most links of any of its versions, so a record whose cloud version has the links is not
# left out by the limit (view-r5-rank-by-own-degree); its shown degree is counted after the pick (_version_degrees)
_OVERVIEW_PICK_VERSIONS = _OVERVIEW_PICK_VERSIONS.replace(
    "ranked AS MATERIALIZED (SELECT n.prefix, n.id, coalesce(d.n, 0) AS degree, row_number() OVER ("
    "ORDER BY coalesce(d.n, 0) DESC, n.created_at DESC, n.id DESC) AS rank, count(*) OVER () AS total "
    "FROM nodes n LEFT JOIN degree d ON d.id = n.id), ",
    "vdegree AS MATERIALIZED (SELECT p.mine AS id, max(d.n) AS n FROM version_pair p JOIN degree d ON d.id = p.cloud "
    "WHERE p.different IS NULL GROUP BY p.mine), "
    "ranked AS MATERIALIZED (SELECT n.prefix, n.id, greatest(coalesce(d.n, 0), coalesce(v.n, 0)) AS degree, "
    "row_number() OVER (ORDER BY greatest(coalesce(d.n, 0), coalesce(v.n, 0)) DESC, n.created_at DESC, n.id DESC) "
    "AS rank, count(*) OVER () AS total FROM nodes n LEFT JOIN degree d ON d.id = n.id LEFT JOIN vdegree v "
    "ON v.id = n.id), ")
assert _OVERVIEW_PICK_VERSIONS != _OVERVIEW_PICK and "vdegree" in _OVERVIEW_PICK_VERSIONS


def overview(conn: psycopg.Connection, *, limit: int | None = GRAPH_LIMIT, project: str | None = None,
             statuses=None, rels=None, tags=None, kinds=None, folder: str | None = None, crystal=None,
             author=None, owner=None) -> dict:
    """Обзор базы без начальной записи (карта на главной): текущие записи, не больше limit узлов (None —
    все). Отбор: хабы — limit // 4 узлов (не меньше одного) с наибольшим degree, затем их соседи по текущим рёбрам
    по degree, оставшиеся места — прочие узлы по degree; при равенстве degree — новые первыми (время создания записи,
    затем id). Так в выдаче есть и линии, а не одни хабы без связей между собой. Порядок выдачи — по degree тем же
    правилом.

    degree — число текущих связей узла во всей базе (входящих и исходящих, в том числе к узлам вне фильтра и вне
    выдачи), pending — открытый пункт очереди проверки. Рёбра — только между вернувшимися узлами. total — сколько
    узлов было бы без предела (с тем же project и статусами), truncated — total > limit. project — atm:/ent:<UUID
    или ключ> любой записи: атомы с scope.project этой записи и записи, связанные хотя бы с одним из них (всё — под
    фильтром статусов). statuses — как у других рецептов, ко всем шагам отбора; rels — виды рёбер выдачи (как
    у around_entity), на отбор узлов и степень не влияют. tags (все сразу), kinds (виды атомов) и folder (с
    вложенными) сужают узлы, как фильтры списка записей. В полном обзоре эти фильтры сужают и проект. При числовом
    limit проект сохраняет свой отбор. crystal — только узлы этого кристалла (amemo.crystals), при любом пределе;
    рёбра к атомам других кристаллов тогда не видны (рёбра — только между вернувшимися узлами). Карточки документов
    (вид document с bib) — не узлы и не входят в total (литература 5.7), пока в kinds нет вида document.

    Отбор — один запрос: степень агрегатом по всем рёбрам, номер по degree и total — оконными функциями, соседи
    хабов — по индексам рёбер, предел — в базе; в Python приходят только вернувшиеся узлы."""
    if limit is not None and (isinstance(limit, bool) or not isinstance(limit, int) or limit < 1):
        raise records.RecordError(f"limit {limit!r}: an integer from 1 or None is required")
    allowed_statuses = search._channel_statuses(statuses)
    rels = _graph_rels(conn, rels)
    project_ref = None
    if project is not None:
        if not isinstance(project, str):
            raise records.RecordError("project must be a reference atm:<UUID or key>")
        _, _, project_ref = _history_ref(conn, project)
    tags = sorted({unicodedata.normalize("NFC", t) for t in (tags or ()) if isinstance(t, str) and t})
    kinds = sorted({k for k in (kinds or ()) if isinstance(k, str) and k})
    folder = folder or None
    narrow = project_ref is None or limit is None                 # tag/kind/folder: проект с пределом — свой отбор
    authors, author_params = [], {}
    authorship.scope_condition(conn, "atom", "x.id", author, owner, authors, author_params)
    filtered = authors or crystal is not None or (narrow and bool(tags or kinds or folder))
    nodes_sql = (_overview_filtered(narrow and bool(tags), narrow and bool(kinds), folder if narrow else None,
                                    project=project_ref is not None, crystal=crystal is not None, authors=authors,
                                    cards=narrow and "document" in kinds) if filtered
                 else _OVERVIEW_NODES[project_ref is not None])
    if crystal is None:
        # all crystals: a record and its version in a cloud crystal are one node, chosen before the limit and the
        # total — the cloud row steps back when its own version is a node under the same filters (amemo/versions)
        from .versions import view as versions_view
        head, _, rest = nodes_sql.rpartition("nodes AS (")
        nodes_sql = (f"{head}nodes_all AS MATERIALIZED ({rest}, nodes AS (SELECT n.* FROM nodes_all n WHERE "
                     f"{versions_view.folded_sql('n', 'vpo.id IN (SELECT id FROM nodes_all)')})")
    degree_sql = _OVERVIEW_DEGREE
    if visibility.current() is not None:
        # All overview CTEs (degrees, project members, hubs and neighbours) share these relations.
        degree_sql = (f"visible AS MATERIALIZED (SELECT a.id FROM atom a WHERE {visibility.sql('a')}), "
                      "link AS (SELECT l.* FROM link l JOIN visible s ON s.id=l.src_atom JOIN visible d ON d.id=l.dst_atom), "
                      "atom_about AS (SELECT f.* FROM atom_about f JOIN visible v ON v.id=f.about_id), "
                      "atom_derived AS (SELECT f.* FROM atom_derived f JOIN visible v ON v.id=f.atom_id), "
                      "atom_current AS (SELECT r.* FROM atom_current r JOIN visible v ON v.id=r.atom_id), "
                      + degree_sql)
    rows = conn.execute(
        f"WITH {degree_sql}, {nodes_sql}, {_OVERVIEW_PICK if crystal is not None else _OVERVIEW_PICK_VERSIONS}",
        {"statuses": list(allowed_statuses),
         "project": [project_ref, "ent:" + project_ref[4:]] if project_ref else None, "limit": limit,
         "hubs": max(1, limit // 4) if limit is not None else 0, "tags": Jsonb(tags), "kinds": kinds,
         "folder": folder, "crystal": crystal, **author_params}, prepare=False).fetchall()
    rows.sort(key=lambda row: row[4])                             # выдача — по degree, как номер в ranked
    total = rows[0][3] if rows else 0
    refs = [f"{prefix}:{record_id}" for prefix, record_id, *_ in rows]
    found = _graph_node_rows(conn, refs)
    nodes = {ref: found[ref] for ref in refs if ref in found}
    if crystal is None and nodes:
        # all crystals: a node is a record with its versions — its degree and lines count their links too, once;
        # the versions are read once, and only nodes that have some are counted again (view-r5-full-map-not-measured)
        from .versions import view as versions_view
        ids = {record_id: f"{prefix}:{record_id}" for prefix, record_id, *_ in rows
               if prefix == "atm" and f"{prefix}:{record_id}" in nodes}      # the ids as the rows hold them
        others = versions_view.versions_of(conn, ids)
        degrees = {record_id: degree for _, record_id, degree, *_ in rows}
        if rels is None and others:
            # every kind of link drawn: one read of the links of the nodes and their versions gives both the lines
            # and the degree (the full map of the home page reads its 40 000 nodes once, not twice)
            edges, again = _version_map(conn, list(nodes), others, ids)
            degrees.update(again)
        else:
            degrees.update(_version_degrees(conn, others))
            edges = _version_edges(conn, list(nodes), rels, others)
        _graph_marks(conn, nodes, degrees)
    else:
        _graph_marks(conn, nodes, {record_id: degree for _, record_id, degree, *_ in rows})
        edges = _graph_edges(conn, list(nodes), rels, inner=True) if nodes else []
    return {
        "recipe": "overview", "project": project_ref,
        "nodes": [{key: value for key, value in node.items() if not key.startswith("_")} for node in nodes.values()],
        "edges": edges, "truncated": limit is not None and total > limit, "total": total, "retrieval_id": None,
    }


# --- roles of atoms (rules graph-roles/1, docs/superpowers/plans/2026-12-04-amemo-graph-roles.md) ---

def _role_projection(conn: psycopg.Connection, scope, owner: str | None, statuses):
    """Nodes, counted pairs and unreviewed pairs of the scope, read in the caller's snapshot.

    Nodes — every atom with a current revision and an allowed status (isolates too), filtered by current revision writer
    (amemo.authorship) before anything is counted; a document card is not a node, as on the map. Pairs — active links of
    the five semantic rels with both ends among the nodes. The link-review store decides each link's class: manual and
    accepted count, any other class (an old machine link without a review record) is kept apart and never treated as
    verified."""
    scope = authorship.check_scope(scope)
    conditions = ["a.status = ANY(%(statuses)s)", _NOT_CARD]      # the same nodes as on the map
    params: dict = {"statuses": list(search._channel_statuses(statuses))}
    authorship.scope_condition(conn, "atom", "a.id", scope, owner, conditions, params)
    from . import visibility
    conditions.append(visibility.sql("a"))     # облачный вызов: скрытые записи не входят в расчёт ролей (NEW-5)
    # a record and its cloud version are one node, as on the map: the cloud row steps back when its own one is a
    # node under the same conditions, and the links of both count once, from the node (view-r4-roles-count-twice)
    from .versions import view as versions_view
    own = ["vpo.status = ANY(%(statuses)s)", "EXISTS (SELECT 1 FROM atom_current vpc WHERE vpc.atom_id = vpo.id)"]
    authorship.scope_condition(conn, "atom", "vpo.id", scope, owner, own, params)
    conditions.append(versions_view.folded_sql("a", " AND ".join(own)))
    ids = [row[0] for row in conn.execute(
        "SELECT a.id FROM atom a JOIN atom_current c ON c.atom_id = a.id "
        f"WHERE {' AND '.join(conditions)} ORDER BY a.id", params).fetchall()]
    into = versions_view.versions_of(conn, ids)
    ends = [*ids, *into]
    rows = conn.execute(
        "SELECT l.id, l.src_atom, l.dst_atom, l.rel FROM link l WHERE l.retired_at IS NULL AND l.rel = ANY(%(rels)s) "
        f"AND {link_review.shown_sql()} "
        "AND l.src_atom = ANY(%(ids)s::uuid[]) AND l.dst_atom = ANY(%(ids)s::uuid[]) ORDER BY l.id",
        {"rels": list(roles_.SEMANTIC_RELS), "ids": ends}).fetchall() if ids else []
    classes = {str(key): value for key, value in
               link_review.review_classes(conn, [row[0] for row in rows]).items()} if rows else {}
    found: dict[tuple, bool] = {}               # (src, dst, rel) of the nodes → confirmed in any version
    for link_id, src, dst, rel in rows:
        key = (into.get(src, src), into.get(dst, dst), rel)
        if key[0] != key[1]:
            found[key] = found.get(key, False) or classes.get(str(link_id)) in ("manual", "accepted", "reviewed")
    accepted, unreviewed = [], []
    for (src, dst, _), confirmed in found.items():
        (accepted if confirmed else unreviewed).append((f"atm:{src}", f"atm:{dst}"))
    return scope, [f"atm:{i}" for i in ids], accepted, unreviewed


def graph_roles(conn: psycopg.Connection, *, scope="all", owner: str | None, statuses=None) -> dict:
    """Compact summary of atom roles in the scope (amemo.authorship, relative to owner) on the connection's snapshot:
    graph_roles.compute plus recipe and scope. No ref or count outside the scope reaches the answer."""
    scope, nodes, accepted, unreviewed = _role_projection(conn, scope, owner, statuses)
    return {"recipe": "graph_roles", "scope": scope, **roles_.compute(nodes, accepted, unreviewed)}


def graph_bridge(conn: psycopg.Connection, ref: str, *, scope="all", owner: str | None, statuses=None,
                 snapshot: str | None = None) -> dict | None:
    """Witnesses of one bridge on the same projection as graph_roles: None — ref is outside the scope or is not a
    bridge; graph_roles.SnapshotMismatch — the scope changed since the summary with that snapshot."""
    scope, nodes, accepted, unreviewed = _role_projection(conn, scope, owner, statuses)
    found = roles_.bridge_detail(nodes, accepted, unreviewed, ref=ref, snapshot=snapshot)
    return None if found is None else {"scope": scope, **found}
