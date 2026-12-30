"""Операции в форме ответов HTTP-контракта v1 (docs/api/http-v1.openapi.yaml) — без Starlette.

Их зовут служба HTTP (amemo/service/http_v1.py), MCP и CLI, поэтому три входа не расходятся. Операция получает
соединение (autocommit, как db.connect), хранилище объектов или каталог бэкапов, агента и простые аргументы — числа
и флаги можно строками, как они приходят в запросе, — и отдаёт словарь, готовый к JSON, в форме схемы контракта.

Параметры проверяются по контракту (пределы, перечисления, формат) до вызова библиотеки: неверный — BadRequest
(400 у службы). Строка со знаком NUL (\\x00) отвергается в любом параметре: PostgreSQL такие строки не хранит
и не сравнивает, а ответ «база не приняла» хуже, чем ответ о самом параметре. Пустой список фильтра (kind, status,
entity_class, rels) — «без фильтра», как параметр, которого в запросе нет; пустой range листа — окно по умолчанию
библиотеки. Текст поиска проходит private.strip до поиска и журнала выдачи.

Подписи записей — lookup.labels одним запросом на ответ (label — подпись показанной ревизии на языке вызова,
amemo.lang.current(), с заменой на другой слот); запись,
которой нет, подписывается своей ссылкой. Записи называются atm:<UUID>, объекты — голым UUID, как id
в ObjectView: так их и передаёт интерфейс в /objects/{id} и в about=obj:<id>.

Объект — атом предустановленного вида семьи object (спецификация objects-as-atoms): вход принимает ent: как
постоянный псевдоним atm:, ответы пишут только atm:. Устаревшие фильтры (до 0.3.0): target=entity — виды семьи
object, entity_class — то же, что kind; поле target ответа всегда atom.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import os
import re
import shutil
import time
import unicodedata
import uuid
import zipfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from .catalyst import credits
from . import __version__, authorship, backup, bundle, check, db, folders, forms, lang, lookup, mine, objects, \
    private, profile, recipes, records, review, rights, tasks, usefulness, vocab
from . import attachments, crystals, duplicates, identity, legacy_entities, link_review, merges, migrate, news, \
    notes_md, team, tags, verbatim, visibility
from . import card_pairs, cards, cloud_file
from .migrate import evernote as migrate_evernote, notion as migrate_notion, obsidian as migrate_obsidian, \
    writer as migrate_writer
from .anthology import count as anthology_count, default_title as default_anthology_title, export as anthology_export
from .check import level1
from .ids import uuid7
from .model_v1 import Status
from .ocfl_store import ObjectStore, StoreError

STATUSES = tuple(s.value for s in Status)
TARGETS = ("atom", "entity")       # entity — устаревший фильтр (до 0.3.0): атомы видов семьи object
WHO = recipes.WHO
REVIEW_OPEN = ("queued", "claimed")
GRAPH_LIMIT_MAX = 1000              # limit у /graph — до 1000 узлов (по умолчанию recipes.GRAPH_LIMIT = 300)
ANCESTORS_DEPTH = 32                # цепочка part_of длиннее — обрывается (циклы обрываются по посещённым)
# файлы версий, которые браузер показывает сам; остальное отдаётся на скачивание (application/octet-stream)
INLINE_TYPES = frozenset({"application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp", "text/plain"})
_REF = re.compile(r"(atm|ent):.+")
VERSION_MAX = 2**31 - 1             # номер версии — integer базы
STORE_MARK = "0=ocfl_1.1"           # отметка корня OCFL (amemo/ocfl_store.py): без неё хранилище не подключено
_INT = re.compile(r"[+-]?[0-9]+")


class BadRequest(ValueError):
    """Параметр операции вне контракта: предел, перечисление, формат. У службы — 400 bad_request; предел, до которого
    доходит человек на экране, — 400 с кодом (too_long, too_many_chosen, …): у кода есть свои слова (error.code.*)."""

    def __init__(self, message: str, *, code: str = "bad_request"):
        super().__init__(message)
        self.code = code


class Rejected(BadRequest):
    """422 with a code: the input is well formed but breaks a content rule (note_rules, reason_placeholder, …)."""

    def __init__(self, message: str, *, code: str, rules: list[str] | None = None):
        super().__init__(message, code=code)
        self.rules = rules


class Conflict(Exception):
    """409 with a code: the request is valid, but the state of the base does not allow it now (cursor_stale, …)."""

    def __init__(self, message: str, *, code: str = "conflict"):
        super().__init__(message)
        self.code = code


class Forbidden(Exception):
    """Действие не по праву агента: структуру папок (создать, удалить, переименовать) меняет только человек.
    У службы — 403 forbidden; reason — почему нельзя и человеку: role (в облачном кристалле он только читает) или
    access (связь с кристаллом закрыта)."""

    def __init__(self, message: str = "", *, reason: str | None = None):
        super().__init__(message)
        self.reason = reason


class CheckRejected(ValueError):
    """Пакет submit отклонён автопроверкой (Submitted.state == "rejected"): записей нет, отказ записан в changeset.
    issues — замечания в форме CheckIssue (ref и path), warnings — предупреждения службы (private_removed,
    secret_like). У службы — 422 check_rejected; CLI — код 5."""

    def __init__(self, message: str, *, changeset_id: str, issues: list[dict], warnings: list[dict]):
        super().__init__(message)
        self.changeset_id, self.issues, self.warnings = changeset_id, issues, warnings


class ReceiptConflict(ValueError):
    """submit: client_key is already used by another body or another agent. The service answers 409
    client_key_reused."""


CLIENT_KEY = re.compile(r"[A-Za-z0-9:_.-]{8,200}")


class ReadOnly(Exception):
    """Запись по входу только для чтения (токен без write): настоящий импорт подборки. У службы — 403 read_only."""


class Missing(LookupError):
    """Подборки или загрузки нет: не было, срок хранения истёк или она чужая (чужая неотличима от несуществующей).
    У службы — 404 not_found."""


class Ambiguous(ValueError):
    """Текст вместо ссылки указал не на одну запись: явного лидера нет (pick). candidates — RefLabel со статусом.
    CLI — код 3 со списком кандидатов; у службы такого пути нет (там ссылки), перевод — 409 ambiguous."""

    def __init__(self, message: str, *, candidates: list[dict]):
        super().__init__(message)
        self.candidates = candidates


class QuotaExceeded(Exception):
    """Подборки и загрузки владельца заняли бы в папке состояния больше предела (AMEMO_STATE_QUOTA). У службы —
    507 quota_exceeded."""


class StoreUnavailable(RuntimeError):
    """Хранилище копий не подключено: в его корне нет отметки OCFL (том данных не смонтирован, AMEMO_DATA не тот).
    У службы — 503 store_unavailable; where — место на диске, только для журнала службы."""

    def __init__(self, message: str, *, where: str):
        super().__init__(message)
        self.where = where


class CopyMissing(objects.ObjectError):
    """Корень хранилища на месте, а копии версии нет (файл удалён вручную, инвентарь не сходится). У службы — 404
    not_found и предупреждение в журнал: это порча хранилища, а не ошибка запроса; where — только для журнала. cut —
    предел остановил поиск переехавшего файла (moved.relocate): искали не везде."""

    def __init__(self, message: str, *, where: str, cut: bool = False):
        super().__init__(message, code="not_found")
        self.where = where
        self.cut = cut


# --- разбор параметров ---

def _str(value, name: str) -> str | None:
    """Строковый параметр: None — нет его; не строка или строка с NUL — BadRequest."""
    if value is None:
        return None
    if not isinstance(value, str):
        raise BadRequest(f"{name} {value!r}: a string is required")
    if "\x00" in value:
        raise BadRequest(f"{name}: a NUL character (\\x00) is not allowed in a string")
    return value


def _int(value, name: str, *, low: int, high: int | None = None, default: int | None = None) -> int | None:
    """Целое из аргумента или строки запроса; None — default. Вне [low, high] — BadRequest."""
    if value is None or value == "":
        return default
    if isinstance(value, str) and _INT.fullmatch(_str(value, name).strip()):
        value = int(value)
    if isinstance(value, bool) or not isinstance(value, int):
        raise BadRequest(f"{name} {value!r}: an integer is required")
    if value < low or (high is not None and value > high):
        bounds = f"from {low} to {high}" if high is not None else f"from {low}"
        raise BadRequest(f"{name} {value}: an integer {bounds} is required")
    return value


def _bool(value, name: str, *, default: bool) -> bool:
    if value is None or value == "":
        return default
    if isinstance(value, bool):
        return value
    if isinstance(value, str) and _str(value, name).strip().lower() in ("true", "false", "1", "0"):
        return value.strip().lower() in ("true", "1")
    raise BadRequest(f"{name} {value!r}: true or false is required")


def _chosen(refs) -> list:
    """Записи, выбранные для одного действия: непустой список, не больше MOVE_LIMIT."""
    if not isinstance(refs, list) or not refs:
        raise BadRequest("refs: a non-empty list of references is required")
    if len(refs) > MOVE_LIMIT:
        raise BadRequest(f"refs: at most {MOVE_LIMIT} references at once", code="too_many_chosen")
    return refs


def _enum(value, name: str, allowed, *, default: str | None = None) -> str | None:
    if value is None or value == "":
        return default
    if _str(value, name) not in allowed:
        raise BadRequest(f"{name} {value!r}: allowed are {', '.join(allowed)}")
    return value


def _kind_codes(conn, values) -> list[str] | None:
    """A kind filter: reviewed aliases resolve to their kinds (amemo/enrichment.py, kind_alias)."""
    from . import enrichment

    return enrichment.resolve_kinds(conn, _codes(values, "kind"))


def _atm(ref):
    """ent:… → atm:… (постоянный псевдоним, спецификация objects-as-atoms, разд. 2.4); остальное — как есть."""
    return f"atm:{ref[4:]}" if isinstance(ref, str) and ref.startswith("ent:") else ref


NO_KIND = "-"                       # код вида, которого не бывает: пустое пересечение фильтров ничего не находит


def _record_kinds(conn, target=None, kind=None, entity_class=None) -> list[str] | None:
    """Фильтр видов записей: kind (с псевдонимами вида) и устаревшие entity_class (то же, что kind) и target=entity
    (только виды семьи object); None — без фильтра."""
    target = _enum(target, "target", TARGETS)
    kinds = _kind_codes(conn, kind)
    classes = _codes(entity_class, "entity_class")
    if classes:
        kinds = list(dict.fromkeys([*(kinds or []), *classes]))
    if target == "entity":
        objects = vocab.object_kinds(conn)
        kinds = [k for k in kinds if k in objects] if kinds else objects
        kinds = kinds or [NO_KIND]
    return kinds


def _codes(values, name: str) -> list[str] | None:
    """Набор кодов фильтра: строка — один код; пустой набор — без фильтра (None)."""
    if values is None:
        return None
    if isinstance(values, str):
        values = [values]
    try:
        items = list(values)
    except TypeError:
        raise BadRequest(f"{name}: a list of codes is required") from None
    for item in items:
        if not isinstance(item, str) or not item.strip():
            raise BadRequest(f"{name}: the code {item!r} — a non-empty string is required")
        _str(item, name)
    return list(dict.fromkeys(items)) or None


def _statuses(values) -> list[str] | None:
    statuses = _codes(values, "status")
    unknown = sorted(set(statuses or ()) - set(STATUSES))
    if unknown:
        raise BadRequest(f"status: unknown statuses {', '.join(unknown)}; allowed are {', '.join(STATUSES)}")
    return statuses


def _ref(value, name: str = "ref") -> str:
    if not isinstance(value, str) or not _REF.fullmatch(_str(value, name)):
        raise BadRequest(f"{name} {value!r}: a reference atm:<UUID or key> or ent:<UUID or key> is required")
    return value


def _moment(value, name: str) -> datetime | None:
    """Время ISO 8601 с часовым поясом; без пояса база прочла бы его в поясе сеанса."""
    if value is None or value == "":
        return None
    moment = value
    if isinstance(value, str):
        _str(value, name)
        # «+03:00» в строке запроса без %2B приходит как « 03:00»: «+» там — пробел
        text = re.sub(r"([Tt ][0-9:.,]+) ([0-9]{2}(?::?[0-9]{2})?)$", r"\1+\2", value.strip())
        try:
            moment = datetime.fromisoformat(text)
        except ValueError:
            raise BadRequest(f"{name} {value!r}: an ISO 8601 time is required, for example "
                             "2026-11-07T09:00:00Z") from None
    if not isinstance(moment, datetime) or moment.tzinfo is None or moment.utcoffset() is None:
        raise BadRequest(f"{name} {value!r}: a time with a time zone is required (…Z or …+03:00)")
    return moment


def _text(value) -> str | None:
    """Подпись из LangString на языке вызова (amemo.lang.current()) с заменой на другой слот; строка — как есть."""
    return lang.pick(value, lang.current())


def _iso(value) -> str | None:
    return value.isoformat() if isinstance(value, datetime) else value


def _object_id(value) -> uuid.UUID:
    """id объекта из пути запроса: UUID или obj:<UUID>."""
    if isinstance(value, uuid.UUID):
        return value
    if not isinstance(value, str) or "\x00" in value:
        raise BadRequest(f"id {value!r}: the UUID of an object is required")
    try:
        return uuid.UUID(value[4:] if value.startswith("obj:") else value)
    except ValueError:
        raise BadRequest(f"id {value!r}: the UUID of an object is required (or obj:<UUID>)") from None


# --- подписи ---

def _labels(conn: psycopg.Connection, refs, *, end: bool = False, merged: bool = False) -> dict[str, dict]:
    """RefLabel для ссылок (atm:/ent:) одним запросом: ref (ent: — как atm:), label, kind. Ключ ответа — ссылка
    как пришла. end — LinkedRecord: и статус, теги, первая величина, merged у объединённой; у записи, которой вызов не
    видит, — только ссылка."""
    refs = list(dict.fromkeys(r for r in refs if isinstance(r, str)))
    found = lookup.labels(conn, list(dict.fromkeys(_atm(r) for r in refs)), lang=lang.current(),
                          more=end) if refs else {}
    out = {}
    for ref in refs:
        info = found.get(_atm(ref))
        label = {"ref": _atm(ref), "label": (info or {}).get("label") or _atm(ref)}
        code = (info or {}).get("kind") or (info or {}).get("entity_class")
        if code:
            label["kind"] = code
        if end and info:
            label |= {key: info[key] for key in ("status", "tags", "value") if key in info}
        if (end or merged) and info and info.get("merged_into"):
            label["merged"] = True
        out[ref] = label
    return out


def _kind_or_class(label: dict | None) -> str | None:
    return (label or {}).get("kind") or (label or {}).get("entity_class")


# --- сессия ---

def session(conn: psycopg.Connection, *, agent: str, can_write: bool, provider=None, owner: str | None = None) -> dict:
    """Session: кто вошёл, какая база, есть ли смысловой поиск; person — человек базы owner (amemo.identity), None —
    он здесь ещё не писал."""
    base = conn.execute("SELECT value FROM meta WHERE key = 'base_id'").fetchone()
    return {"agent": agent, "base": base[0] if base else None, "base_name": _base_name(conn),
            "amem_version": __version__, "semantic": recipes.availability(conn, provider)["semantic"],
            "can_write": can_write, "person": identity.find(conn, owner)}


def _base_name(conn: psycopg.Connection) -> str | None:
    """Имя базы — это имя её основного кристалла: агенту, которому он закрыт, оно не называется."""
    seen = visibility.current()
    return None if seen is not None and crystals.main_id(conn) not in seen else db.base_name(conn)


# --- поиск ---

def _crystal(conn: psycopg.Connection, value) -> uuid.UUID | None:
    """Crystal filter or place of new records (amemo.crystals): None and an empty string — none (every crystal,
    or the main one for writing); not a UUID — BadRequest; no such crystal — CrystalError not_found (404), and the same
    for a crystal closed to this agent (amemo.visibility)."""
    if value is None or value == "":
        return None
    if isinstance(value, uuid.UUID):
        crystal_id = value
    else:
        try:
            crystal_id = uuid.UUID((_str(value, "crystal") or "").strip())
        except ValueError:
            raise BadRequest(f"crystal {value!r}: the UUID of a crystal is required (GET /crystals)") from None
    seen = visibility.current()
    if (seen is not None and crystal_id not in seen) or \
            conn.execute("SELECT 1 FROM crystal WHERE id = %s", (crystal_id,)).fetchone() is None:
        raise crystals.CrystalError(f"no crystal {crystal_id}", code="not_found")
    return crystal_id


def _crystals(conn: psycopg.Connection, values) -> list[uuid.UUID] | None:
    """Crystal filter of a search: one crystal or several (a record of any of them); nothing named — None, all."""
    if values is None or isinstance(values, (str, uuid.UUID)):
        values = [values]
    return [found for value in values if (found := _crystal(conn, value)) is not None] or None


def _tags(values) -> list[str] | None:
    """Tag filter: a record has every tag named, exactly as written (the list of records does the same)."""
    named = [values] if values is None or isinstance(values, str) else list(values)
    return sorted({unicodedata.normalize("NFC", tag) for tag in named if _str(tag, "tag")}) or None


def _author(value, name: str = "author") -> str:
    """Whose records: the written form of a filter of one or several authors (authorship.check_scope)."""
    try:
        return authorship.check_scope(value, name)
    except ValueError as e:
        raise BadRequest(str(e)) from None


def thought_suggestions(conn: psycopg.Connection, text, crystal=None) -> list[dict]:
    """Recent thoughts, or lexical matches for a draft. Read only: no retrieval, journal or embedding call.
    crystal — only thoughts of this crystal (amemo.crystals); None — every crystal. Each thought names its crystal."""
    if not isinstance(text, str) or "\x00" in text or len(text) > 512:
        raise BadRequest("text: a string of up to 512 characters without NUL is required")
    crystal_id = _crystal(conn, crystal)
    # Private drafts stay with their editor. Also honor tags when called by another client.
    if private.strip(text) != text:
        return []
    title = "coalesce(" + ", ".join(lang.sql(f"r.payload->'{field}'", lang.current())
                                     for field in ("label", "summary_plain", "body")) + ", '')"
    join, match, rank, params = "", "", "", {}
    if text.strip():
        # A thought is prose. Its punctuation is literal and a partial overlap remains a match.
        words = list(dict.fromkeys(re.findall(r"[^\W_]+", unicodedata.normalize("NFC", text))))[-32:]
        if not words:
            return []
        params["words"] = " or ".join(words)
        join = (" JOIN search_document d ON d.target = 'atom' AND d.revision_id = r.id "
                f"CROSS JOIN (SELECT {lang.tsquery('%(words)s')} AS terms) q")
        match = " AND d.search_vector @@ q.terms"
        rank = "ts_rank_cd(d.search_vector, q.terms) DESC, "
    if crystal_id is not None:
        params["crystal"] = crystal_id
        match += " AND a.crystal = %(crystal)s"
    from . import visibility
    memory = authorship.memory_sql("a.id", owner=None, active=False, params=params)
    match += f" AND NOT ({memory}) AND {visibility.sql('a')}"
    sql = (f"SELECT a.id, {title}, r.recorded_at, c.id, c.name FROM atom a JOIN atom_current r ON r.atom_id = a.id "
           f"JOIN crystal c ON c.id = a.crystal{join} "
           "WHERE a.status IN ('draft', 'needs_review', 'auto_verified', 'verified') "
           "AND coalesce(r.payload->'scope'->>'visibility', '') <> 'private'"
           f"{match} {{only}}ORDER BY {rank}r.recorded_at DESC, a.id DESC LIMIT %(take)s")
    rows = conn.execute(sql.replace("{only}", ""), {**params, "take": 3 if crystal_id is not None else 3 * FOLD_WIDER}
                        ).fetchall()
    if crystal_id is None:
        # all crystals: a record and its cloud version are one thought (view-r4-suggestions-twice) — each row is
        # replaced by the version it is shown as when that one passes the same conditions, so the thought is the own
        # one even when every cloud row is newer than every own row (a base uploaded as a bundle:
        # r4v-suggest-only-cloud-rows)
        rows = _shown_rows(conn, rows, lambda only: conn.execute(
            sql.replace("{only}", "AND a.id = ANY(%(only)s::uuid[]) AND r.atom_id = ANY(%(only)s::uuid[]) "),
            {**params, "only": only, "take": len(only)}
        ).fetchall())[:3]
    return [{"ref": f"atm:{record_id}", "title": (private.strip(label).strip().splitlines() or [""])[0][:220],
             "recorded_at": _iso(at), "crystal": {"id": str(place), "name": place_name}}
            for record_id, label, at, place, place_name in rows]


def search(conn: psycopg.Connection, q, *, agent: str, kind=None, status=None, entity_class=None, target=None,
           limit=None, provider=None, activity: uuid.UUID | None = None, about=None, author=None,
           owner: str | None = None, crystal=None, tag=None, since=None, quiet: bool = False,
           coverage: bool = False) -> dict:
    """SearchResult рецепта exact_fact; выдача пишется в retrieval от имени agent (activity — задача сессии MCP:
    находки этой выдачи сессия потом отмечает helpful). Если provider не может посчитать вектор запроса, смысловой
    канал пропускается (semantic: unavailable, причина в channels.reasons.vector), а не валит поиск: марки
    и полнотекстовый канал отвечают и так.

    author — whose records to search (authorship: one or several authors), relative to owner (the person of the base);
    the scope is applied inside every channel before ranking, the limit and candidate_count. Each hit has its author
    class.
    crystal — only records of this crystal or of any of several (amemo.crystals), the same way; None — every crystal.
    tag — only records with every tag named; since — only records changed at this moment or later.
    coverage — count embedding_coverage, a query over the whole base; else it is None."""
    if _str(q, "q") is None:
        raise BadRequest("q: the text of the query is required")
    scope = _author(author)
    result = recipes.exact_fact(
        conn, private.strip(q), agent=agent, activity=activity,
        limit=_int(limit, "limit", low=1, high=100, default=10),
        kind=_record_kinds(conn, target, kind, entity_class), statuses=_statuses(status), provider=provider,
        on_semantic_error="skip", lang=lang.current(), about=_object(conn, about), author=scope, owner=owner,
        crystal=_crystals(conn, crystal), tags=_tags(tag), since=_moment(since, "since"), coverage=coverage,
        log=not quiet)       # quiet (net-9): a search of a crystal in brief writes no retrieval
    return _derived_groups(conn, _search_result(conn, result, owner, text=private.strip(q)))


def _derived_groups(conn: psycopg.Connection, found: dict) -> dict:
    """Fold an original and its parts (an applied split, amemo.derived) into one group of the result, after scope,
    statuses and the limit: a part whose parent is also a hit gets part_of, the parent gets parts in rank order.
    Both ends must already be hits, so a parent or sibling outside the result is never named; items stay a flat
    ranked list, and a client that ignores the two fields sees the same result as before."""
    atoms = [h["ref"].split(":", 1)[1] for h in found["items"] if h["ref"].startswith("atm:")]
    if len(atoms) < 2:
        return found
    pairs = conn.execute(
        "SELECT p.atom_id::text, o.parent_atom::text FROM derived_part p JOIN derived_op o ON o.id = p.op_id "
        "WHERE o.state = 'applied' AND p.atom_id = ANY(%(ids)s::uuid[]) AND o.parent_atom = ANY(%(ids)s::uuid[])",
        {"ids": atoms}).fetchall()
    parent_of = {f"atm:{child}": f"atm:{parent}" for child, parent in pairs}
    hits = {h["ref"]: h for h in found["items"]}
    for hit in found["items"]:
        parent = parent_of.get(hit["ref"])
        if parent:
            hit["part_of"] = parent
            hits[parent].setdefault("parts", []).append(hit["ref"])
    return found


def _object(conn: psycopg.Connection, about) -> uuid.UUID | None:
    """Фильтр «в пределах записи»: ссылка atm:/ent:<UUID или ключ> → id записи; нет — 404."""
    if _str(about, "about") is None or not about.strip():
        return None
    try:
        _, record_id = records.resolve(conn, about.strip())
    except records.RecordNotFound:
        raise
    except records.RecordError as e:
        raise BadRequest(f"about {about!r}: a record atm:<UUID or key> is required ({e})") from None
    return record_id


def similar(conn: psycopg.Connection, *, agent: str, ref=None, q=None, limit=None, provider=None,
            activity: uuid.UUID | None = None, author=None, owner: str | None = None, crystal=None) -> dict:
    """SearchResult рецепта similar — по ссылке на запись (ref) или по тексту (q), ровно одно из двух. Без вектора
    запроса похожие по тексту ищет полнотекстовый канал (semantic: unavailable), как у search."""
    if (ref in (None, "")) == (q in (None, "")):
        raise BadRequest("similar: exactly one of ref (atm:/ent:) or q (text) is required")
    scope = _author(author)
    crystal = _crystal(conn, crystal)
    if ref not in (None, ""):
        query = _ref(ref)
    else:
        query = private.strip(_str(q, "q"))
        if query.startswith(("atm:", "ent:")):
            raise BadRequest("q: records similar to a record are searched by ref, not by the text atm:/ent:")
    result = recipes.similar(conn, query, agent=agent, activity=activity,
                             limit=_int(limit, "limit", low=1, high=100, default=10), provider=provider,
                             on_semantic_error="skip", lang=lang.current(), author=scope, owner=owner,
                             crystal=crystal)
    # the other version of the same record is left out by the recipe itself, before the limit (amemo/versions)
    return _search_result(conn, result, owner)


def _search_result(conn: psycopg.Connection, result: dict, owner: str | None = None, *, text: str = "") -> dict:
    """text — искомые слова: у находки, чьё название их не держит, есть место в тексте (find.py)."""
    from . import find as find_
    items = result["items"]
    text = " ".join(unicodedata.normalize("NFC", text).split())[:find_.TEXT_MAX]
    words = find_._patterns(text, False)
    labels = _labels(conn, [item["ref"] for item in items], merged=True)
    places = crystals.of_records(conn, [item["ref"] for item in items])
    about, revision_ids, bodies = _search_revisions(conn, items)
    signatures = credits.revisions(conn, revision_ids.values())
    about_labels = _labels(conn, [ref for refs in about.values() for ref in refs])
    hits = []
    for item in items:
        label = labels[item["ref"]]
        hit = {"ref": item["ref"], "revision": item["revision"], "label": _text(item["label"]) or label["label"],
               "snippet": item["snippet"], "status": item["status"], "review_state": item["review_state"]}
        if "kind" in label:
            hit["kind"] = label["kind"]
        if label.get("merged"):
            hit["merged"] = True
        hit["about"] = [about_labels[ref] for ref in about.get(item["ref"], [])]
        hit["credit"] = signatures[revision_ids[item["ref"]]]
        hit["author"] = authorship.classify_credit(hit["credit"], owner)
        if item["ref"] in places:
            hit["crystal"] = places[item["ref"]]
        if item["ref"] in bodies:
            recorded_at, payload = bodies[item["ref"]]
            hit |= {"recorded_at": _iso(recorded_at), **lookup.first_value(payload)}
            if text and (place := find_._place(payload, hit["label"] or "", text, words)) is not None:
                hit["place"] = visibility.clean(conn, place)
        hit["score"] = item["score"]
        hit["matches"] = [{"channel": m["channel"], "rank": m["rank"], "source_rank": m["source_rank"]}
                          for m in item["matches"]]
        hits.append(hit)
    from .versions import view as versions_view
    hits = versions_view.fold_search(conn, hits)       # one record per pair; marks of a newer or apart version
    coverage = result["embedding_coverage"]          # {total, covered, …} активной модели → доля; пустая база — 1
    if isinstance(coverage, dict):
        coverage = coverage["covered"] / coverage["total"] if coverage["total"] else 1.0
    return {"recipe": result["recipe"], "ranking_version": result["ranking_version"], "channels": result["channels"],
            "semantic": result["semantic"], "candidate_count": result["candidate_count"],
            "embedding_coverage": coverage, "items": hits,
            "retrieval_id": str(result["retrieval_id"]) if result["retrieval_id"] is not None else None}


def _search_revisions(conn: psycopg.Connection, items: list[dict]) -> tuple[dict, dict, dict]:
    """По ссылке находки: about ревизии — ссылки atm: по порядку тела (старые тела хранят ent: — тот же адрес), id
    ревизии, время и тело."""
    atoms = [(item["ref"].split(":", 1)[1], item["revision"]) for item in items if item["ref"].startswith("atm:")]
    if not atoms:
        return {}, {}, {}
    rows = conn.execute(
        "SELECT r.atom_id, r.payload, r.id, r.recorded_at FROM atom_revision r "
        "JOIN unnest(%s::uuid[], %s::int[]) AS q(id, n) ON r.atom_id = q.id AND r.n = q.n",
        ([a for a, _ in atoms], [n for _, n in atoms])).fetchall()
    return ({f"atm:{atom}": [_atm(ref) for ref in (payload.get("about") or []) if isinstance(ref, str)]
             for atom, payload, _, _ in rows},
            {f"atm:{atom}": str(revision) for atom, _, revision, _ in rows},
            {f"atm:{atom}": (at, payload) for atom, payload, _, at in rows})


HELPFUL_MAX = 100                   # ссылок в одной отметке, не больше: выдача — до 100 находок


def helpful(conn: psycopg.Connection, retrieval_id, refs, *, agent: str, activity: uuid.UUID | None,
            issued_to: str | None = None) -> dict:
    """Отметить атомы выдачи, которые помогли (usefulness.mark_helpful): только выдачи той же задачи сессии —
    находки другой сессии (или выдачи без сессии, как у HTTP и CLI) не отмечаются, чужая выдача — Forbidden.

    issued_to — у клиента без сессии (MCP 2026-07-28): начало метки его задач. Тогда сверяется сама выдача — её агент
    и метка её задачи, — а отметка пишется в задачу выдачи: задача такого клиента режется по простою, а retrieval_id
    доказывает, что выдача его. {retrieval_id, marked}."""
    try:
        rid = uuid.UUID(_str(retrieval_id, "retrieval_id") or "")
    except ValueError:
        raise BadRequest(f"retrieval_id {retrieval_id!r}: the UUID of a result from a search answer is "
                         "required") from None
    if isinstance(refs, str) or not isinstance(refs, list) or not refs:
        raise BadRequest("refs: a non-empty list of atm: references from this result is required")
    if len(refs) > HELPFUL_MAX:
        raise BadRequest(f"refs: at most {HELPFUL_MAX} references at once")
    for ref in refs:
        if not isinstance(ref, str) or not ref.startswith("atm:"):
            raise BadRequest(f"refs: {ref!r} — only atoms (atm:<UUID>) of the result can be marked helpful")
        _ref(ref, "refs")
    row = conn.execute("SELECT r.activity, r.agent, a.label FROM retrieval r LEFT JOIN activity a ON a.id = r.activity "
                       "WHERE r.id = %s", (rid,)).fetchone()
    if row is None:
        raise BadRequest(f"retrieval_id {rid}: no such result — take retrieval_id from a search answer")
    found, found_agent, label = row
    if issued_to is not None:
        if found is None or found_agent != agent or not (label or "").startswith(issued_to):
            raise Forbidden(f"retrieval_id {rid}: the result is not from this session — only hits of your own "
                            f"search can be marked (the same login and agent)")
        activity = found
    elif activity is None or found != activity:
        raise Forbidden(f"retrieval_id {rid}: the result is not from this session — only hits of a search "
                        f"of your own session can be marked")
    try:
        usefulness.mark_helpful(conn, rid, refs, agent=agent, activity=activity)
    except ValueError as e:                  # атом не из этой выдачи, ссылка не UUID
        raise BadRequest(f"refs: {e}") from None
    return {"retrieval_id": str(rid), "marked": list(dict.fromkeys(refs))}


# --- папки и списки ---

def folder_tree(conn: psycopg.Connection, *, crystal=None, author=None, owner: str | None = None) -> dict:
    """FolderTree: реестр папок со счётчиками по вложенности; crystal — дерево одного кристалла, author — счётчики
    по автору текущей ревизии relative to owner (amemo.authorship), keeper — заметки Каталиста отдельно."""
    return folders.tree(conn, crystal=_crystal(conn, crystal), author=_author(author), owner=owner)


def record_counts(conn: psycopg.Connection, *, by=None, q=None, **filters) -> dict:
    """Числа у значений фильтров. Параметры страницы принимаются, но числа относятся ко всему списку."""
    fields = list(dict.fromkeys(part.strip() for value in _codes(by, "by") or () for part in value.split(",")))
    if not fields or set(fields) - lookup.COUNT_FIELDS.keys():
        raise BadRequest(f"by: one or more of {', '.join(lookup.COUNT_FIELDS)}")
    return record_list(conn, **filters, count_by=fields, count_query=(_str(q, "q") or "").strip() or None)


def record_list(conn: psycopg.Connection, *, folder=None, kind=None, status=None, tag=None, about=None, limit=None,
                cursor=None, nested=None, target=None, author=None, owner: str | None = None, crystal=None,
                versions=None, project=None, subject=None, writer=None, since=None, until=None, words=None,
                count_by: list[str] | None = None, count_query: str | None = None) -> dict:
    """RecordList: сводки под фильтром. subject — прямое упоминание, project — всё дерево проекта.
    writer — один или несколько авторов внутри области author: имя, unknown — автор неизвестен, или группа
    (authorship.AUTHORS)."""
    for name, value in (("folder", folder), ("about", about), ("cursor", cursor), ("words", words)):
        _str(value, name)
    writers = _codes(writer, "writer")
    for value in writers or ():
        if value not in ("unknown", *authorship.AUTHORS) and not authorship.WRITER.fullmatch(value):
            raise BadRequest(f"writer: person:…, model:…, unknown or {', '.join(authorship.AUTHORS)} is required")
    filters = {"folder": folder or None, "kinds": _record_kinds(conn, target, kind), "statuses": _statuses(status),
               "tag": _tags(tag), "about": about or None, "nested": _bool(nested, "nested", default=True),
               "projects": [_atm(_ref(p, "project")) for p in _codes(project, "project") or ()] or None,
               "subjects": [_atm(_ref(a, "subject")) for a in _codes(subject, "subject") or ()] or None,
               "author": _author(author), "writers": writers, "since": _moment(since, "since"),
               "until": _moment(until, "until"), "words": (words or "").strip() or None}
    places = _crystals(conn, crystal)
    if count_by:
        filters["count_by"] = count_by
        filters["count_query"] = count_query
        if target == "entity" and "kind" in count_by:
            filters["count_kinds"] = _record_kinds(conn, target)
    if versions is not None:
        if not places or len(places) != 1:
            raise BadRequest("versions: give one cloud crystal (crystal=…)")
        return _version_list(conn, versions, crystal=places[0], limit=limit, cursor=cursor, owner=owner,
                             filters=filters)
    page = lookup.list_records(conn, **filters, limit=_int(limit, "limit", low=1, high=lookup.LIST_LIMIT, default=50),
                               cursor=None if count_by else cursor or None, lang=lang.current(), owner=owner,
                               crystal=places, with_credit=True, with_kinds=True)
    if count_by:
        return page
    items = [{**item, "author": authorship.classify_credit(item["credit"], owner)}
             for item in _summaries(conn, page["items"])]
    from .versions import view as versions_view
    marks = versions_view.other_versions(conn, [item["ref"] for item in items])
    for item in items:
        if item["ref"] in marks:
            item["other_version"] = marks[item["ref"]]
    return {**page, "items": items}


def _version_list(conn: psycopg.Connection, row, *, crystal=None, limit=None, cursor=None,
                  owner: str | None = None, filters: dict | None = None) -> dict:
    """The records of one row of the summary of a cloud crystal (GET /records?versions=…&crystal=…): own records
    whose version there is newer, mine newer, differs only in sets, needs a look, or was kept."""
    from .versions import store as versions_store
    from .versions import view as versions_view
    rows = ("newer", "mine_newer", "sets_only", "look", "kept", "equal")
    if row not in rows:
        raise BadRequest(f"versions: one of {', '.join(rows)}")
    cid, _ = versions_store.require_cloud(conn, crystal)
    take = _int(limit, "limit", low=1, high=lookup.LIST_LIMIT, default=50)
    keys = versions_view.row_keys(conn, cid, row)
    filters = {k: v for k, v in (filters or {}).items() if v not in (None, [], "") and (k, v) != ("author", "all")}
    if filters.get("count_by"):
        return lookup.list_records(conn, ids=[i for _, i in keys], owner=owner, lang=lang.current(), **filters)
    if filters and filters != {"nested": True} and keys:
        # the rows hold own records (personal crystals): the cloud crystal is no filter of theirs
        allowed = _filtered_ids(conn, [i for _, i in keys], filters, owner=owner)
        keys = [k for k in keys if str(k[1]) in allowed]
    order = [(str(at.isoformat()) if at is not None else "", str(i)) for at, i in keys]
    start = 0
    if cursor not in (None, ""):
        # the cursor is the last record shown (its time and id), not a position: records that left the row while the
        # person scrolled (updated) shift nothing, and none is skipped
        try:
            text = base64.urlsafe_b64decode(str(cursor) + "=" * (-len(str(cursor)) % 4)).decode()
            last = tuple(text.split("|", 1))
            if len(last) != 2:
                raise ValueError(cursor)
        except ValueError:
            raise BadRequest(f"cursor {cursor!r}: next_cursor of the previous page is required") from None
        start = next((n for n, k in enumerate(order) if (k[0], k[1]) < last), len(order))
    refs = [f"atm:{i}" for _, i in keys]
    page = refs[start:start + take]
    more = start + take < len(refs)
    following = base64.urlsafe_b64encode("|".join(order[start + take - 1]).encode()).decode().rstrip("=") \
        if more else None
    items = []
    for ref in page:
        summary = lookup.summary(conn, ref, lang=lang.current())
        items.append(summary)
    items = _summaries(conn, items)
    marks = versions_view.other_versions(conn, [item["ref"] for item in items])
    for item in items:
        if item["ref"] in marks:
            item["other_version"] = marks[item["ref"]]
    return {"items": items, "next_cursor": following, "total": len(refs)}


def _filtered_ids(conn: psycopg.Connection, ids: list, filters: dict, *, owner) -> set[str]:
    """The ids among ids that pass the ordinary filters of the list (lookup.list_records, all pages)."""
    out: set[str] = set()
    after = None
    while True:
        page = lookup.list_records(conn, ids=ids, limit=lookup.LIST_LIMIT, cursor=after, owner=owner,
                                   lang=lang.current(), **filters)
        out.update(item["ref"].split(":", 1)[1] for item in page["items"])
        after = page["next_cursor"]
        if after is None:
            return out


def _summaries(conn: psycopg.Connection, items: list[dict]) -> list[dict]:
    """RecordSummary из сводок lookup: about — RefLabel одним запросом; запись без подписи — своей ссылкой."""
    labels = _labels(conn, [ref for item in items for ref in item["about"]])
    return [{**item, "ref": _atm(item["ref"]), "target": "atom", "label": item["label"] or _atm(item["ref"]),
             "about": [labels[ref] for ref in item["about"] if isinstance(ref, str)]} for item in items]


# --- запись ---

def record(conn: psycopg.Connection, ref, *, revision=None, agent: str | None = None) -> dict:
    """RecordView: показанная ревизия записи (текущая; у записи, чьи ревизии все отклонены, — последняя), источники,
    открытые пункты очереди и полезность. revision — показать эту ревизию (сравнение, «Вернуть эту ревизию»):
    тело, источники, автор и время — её; статус, папка и пункты — записи. Такой ревизии нет — RecordNotFound."""
    n = _int(revision, "revision", low=1)
    target, record_id = records.resolve(conn, _ref(ref))          # нет записи — RecordNotFound (404)
    t = target
    current = lookup.get(conn, target, record_id)
    with conn.cursor(row_factory=dict_row) as cur:
        if n is not None:
            found = [r for r in lookup.history(conn, target, record_id) if r["n"] == n]
            if not found:
                raise records.RecordNotFound(f"{ref}: no revision {n}")
            shown = found[0] | cur.execute(f"SELECT status, folder FROM {t} WHERE id = %s", (record_id,)).fetchone()
            shown["recorded_at"] = shown["recorded_at"].isoformat()
            changeset = shown["changeset_id"]
        elif current is not None:
            shown = cur.execute(f"SELECT id, n, payload FROM {t}_revision WHERE {t}_id = %s AND n = %s",
                                (record_id, current["revision"])).fetchone()
            shown |= {"review_state": current["review_state"], "recorded_at": current["recorded_at"],
                      "agent": current["agent"], "status": current["status"], "folder": current["folder"]}
            changeset = current["changeset"]
        else:
            # текущей ревизии нет (все отклонены): список записей и подписи показывают последнюю — и здесь она
            shown = lookup.history(conn, target, record_id)[-1]
            shown |= cur.execute(f"SELECT status, folder FROM {t} WHERE id = %s", (record_id,)).fetchone()
            shown["recorded_at"] = shown["recorded_at"].isoformat()
            changeset = shown["changeset_id"]
    # the author's exact code points (amemo.verbatim): the editor gets them back and the next revision keeps them
    # and a body written before 0029 reads in the form of today, as in the history and in «Версии»
    payload = legacy_entities.as_atom_payload(verbatim.overlay(conn, target, shown["id"], shown["payload"]))
    canonical = f"atm:{record_id}"
    about = [_atm(r) for r in payload.get("about") or [] if isinstance(r, str)]
    chain = _ancestors(conn, about[0] if about else canonical)
    items = [row for state in REVIEW_OPEN for row in review.items(conn, state=state, record=canonical, limit=500)]
    labels = _labels(conn, [canonical, *about, *chain])
    try:
        score = usefulness.score(conn, record_id)
    except ValueError:                           # отметка из будущего (часы ушли назад) — польза не считается
        score = None
    merge = merges.of_record(conn, record_id)
    merge_labels = _labels(conn, [m["ref"] for m in ([merge["into"]] if merge["into"] else []) + merge["merged"]])
    for m in ([merge["into"]] if merge["into"] else []) + merge["merged"]:
        m["label"] = merge_labels.get(m["ref"], {}).get("label")
    return {
        "ref": canonical, "target": target, "revision": shown["n"], "revision_id": str(shown["id"]), "payload": payload, "status": shown["status"],
        "review_state": shown["review_state"], "recorded_at": shown["recorded_at"], "agent": shown["agent"],
        "person": identity.of_changesets(conn, [changeset]).get(str(changeset)),
        "credit": credits.revisions(conn, [shown["id"]])[str(shown["id"])],
        **_signature_check(conn, shown["id"]),
        "crystal": crystals.of_records(conn, [canonical]).get(canonical),
        "folder": shown["folder"], "about": [labels[r] for r in about], "ancestors": [labels[r] for r in chain],
        "sources": _sources(conn, target, shown["id"], current=n is None),
        "attachments": attachments.views(conn, payload.get("attachments") or []),
        "open_items": [_review_item(row, labels) for row in sorted(items, key=lambda r: (r["created_at"], r["id"]))],
        "usefulness": score,
        # объединения (спецификация дубликатов): into — с какой записью объединена эта (полоса «Объединена с»),
        # merged — что объединено в неё; undoable — можно ли отменить сейчас
        "merge": merge,
        # отметки «это разные» (утверждение модели или решение человека); человек может снять любую (H3 рецензии)
        "distinct": duplicates.marks_of(conn, record_id),
    } | _away_at(conn, record_id) | _versions_of(conn, record_id, agent) \
        | (_notes_of(conn, record_id, payload) if n is None and (agent or "").startswith("person:") else {}) \
        | (_helped(conn, record_id) if (agent or "").startswith("person:") else {})


def _helped(conn: psycopg.Connection, record_id: uuid.UUID) -> dict:
    """{"helped": true}: Catalyst put the first text of this record together in a talk, and the person pressed
    «Записать» (amemo/agents/chat_note.py). For the person alone, on the computer where it was written."""
    row = conn.execute("SELECT 1 FROM atom_revision r JOIN written_here w ON w.changeset = r.changeset_id "
                       "WHERE r.atom_id = %s AND r.n = 1 AND w.helped", (record_id,)).fetchone()
    return {"helped": True} if row else {}


def _away_at(conn: psycopg.Connection, record_id: uuid.UUID) -> dict:
    """{"away_at": …} у убранной записи (в том числе отклонённой проверкой); у объединённой — merge."""
    row = conn.execute("SELECT status_changed_at FROM atom WHERE id = %s AND status IN ('deprecated', 'rejected')",
                       (record_id,)).fetchone()
    return {"away_at": _iso(row[0])} if row else {}


def _notes_of(conn: psycopg.Connection, record_id: uuid.UUID, payload: dict) -> dict:
    """{"catalyst": NoteLine, "marks": [NoteMark]}: what Catalyst did at the words of this note, what he left, and
    what he asks (amemo/catalyst/marks.py). For the person alone: no program is told, and on a server there is none."""
    from .catalyst import marks
    line, open_ = marks.line(conn, record_id, payload), marks.shown(conn, record_id, payload)
    if line is None and not open_:
        return {}
    refs = [act.get("to") for act in (line or {}).get("acts", []) if act["do"] in ("link", "person")]
    refs += [ref for mark in open_ for ref in mark.get("options", [])]
    names = _labels(conn, refs)
    out: dict = {"marks": [{**mark, "options": _told_apart(conn, [names[r] for r in mark["options"]])}
                           if "options" in mark else mark for mark in open_]}
    if line is not None:
        acts = [_note_act(conn, act, names) for act in line["acts"]]
        out["catalyst"] = {**line, "acts": [act for act in acts if act]}
    return out


def _note_act(conn, act: dict, names: dict) -> dict | None:
    do, to = act["do"], act.get("to")
    if do in ("link", "person"):
        return {"do": do, "ref": names[to]["ref"], "label": names[to]["label"], "sure": act["sure"]}
    if do == "kind":
        label = next((lang.pick(e["label"]) for e in vocab.entries(conn, "kind") if e["code"] == to), None)
    elif do == "crystal":
        row = conn.execute("SELECT name FROM crystal WHERE id = %s", (to,)).fetchone()
        label = row and row[0]
    else:
        label = to.rsplit("/", 1)[-1] if do == "folder" else act.get("name")
    return {"do": do, "label": label or act.get("name") or to or ""}


def _told_apart(conn, options: list[dict]) -> list[dict]:
    """People with one name: each with its folder, or with what it is about."""
    same = {o["label"] for i, o in enumerate(options) if any(o["label"] == p["label"] for p in options[:i])}
    out = []
    for option in options:
        hint = None
        if option["label"] in same:
            row = conn.execute(f"SELECT a.folder, c.payload->'about'->>0 FROM atom a JOIN "
                               f"{records.present_sql('a.id')} c ON true WHERE a.id = %s",
                               (option["ref"].split(":", 1)[1],)).fetchone()
            folder, about = row or (None, None)
            hint = folder.rsplit("/", 1)[-1] if folder else about and _labels(conn, [about])[about]["label"]
        out.append({**option, **({"hint": hint} if hint else {})})
    return out


def _versions_of(conn: psycopg.Connection, record_id: uuid.UUID, agent: str | None) -> dict:
    """version_count — the rows of «Версии» — and, when the record has a version this call may read, versions:
    RecordVersions; a model or an agent sees it but can do nothing with it (every can is false)."""
    from .versions import view as versions_view
    found, count = versions_view.of_record(conn, record_id, agent=agent)
    if found is None:
        return {"version_count": count}
    if not str(agent or "").startswith("person:"):
        found = {**found, "can": {k: False for k in found["can"]}, "send_off": None}
        found.pop("exposes", None)
    return {"version_count": count, "versions": found}


def record_for_agent(conn: psycopg.Connection, ref) -> dict:
    """RecordView для агента: объединённая запись ведёт на остающуюся (redirected_from — какую спросили)."""
    view = record(conn, ref)
    into = view["merge"]["into"]
    if into is None:
        return view
    return {**record(conn, into["ref"]), "redirected_from": view["ref"]}


def _ancestors(conn: psycopg.Connection, ref: str | None) -> list[str]:
    """Цепочка part_of записи вверх, от корня, без неё самой; у нескольких родителей — первый по id."""
    ref = _atm(ref)
    if ref is None or not ref.startswith("atm:"):
        return []
    try:
        current = uuid.UUID(ref[4:])
    except ValueError:
        return []
    from . import visibility
    seen, chain = {current}, []
    for _ in range(ANCESTORS_DEPTH):
        row = conn.execute("SELECT dst_atom FROM link WHERE rel = 'part_of' AND src_atom = %s "
                           f"AND {visibility.edge_sql('link.src_atom','link.dst_atom')} AND retired_at IS NULL ORDER BY dst_atom LIMIT 1", (current,)).fetchone()
        if row is None or row[0] in seen:
            break
        current = row[0]
        seen.add(current)
        chain.append(f"atm:{current}")
    return chain[::-1]


def _held(conn: psycopg.Connection, rows: list[dict]) -> dict[tuple[str, int], str]:
    """On the server of a cloud crystal: (object, version) of the sources → digest of the file whose bytes it holds,
    the address of GET /sync/objects/{digest}. A reader who keeps the crystal in brief opens the file by it (net-9)."""
    if not rows or not team.initialised(conn):
        return {}
    from . import sync_docs
    cited = {(row["object"].split(":", 1)[1], row["object_version"]) for row in rows}
    crystal = sync_docs.team_crystal(conn)
    return {(str(oid), n): digest for oid, n, digest in conn.execute(
        "SELECT object_id, n, digest FROM object_version WHERE object_id = ANY(%s::uuid[]) AND digest IS NOT NULL",
        (sorted({oid for oid, _ in cited}),)).fetchall()
        if (str(oid), n) in cited and sync_docs.stored(conn, crystal, digest)}


def _sources(conn: psycopg.Connection, target: str, revision_id, *, current=False) -> list[dict]:
    """SourceView источников ревизии: объект (голый UUID), его имя, вид и тип, место, роль, итог сверки (или null);
    на сервере облачного кристалла — и digest файла, который он держит (_held)."""
    rows = lookup.revision_sources(conn, target, revision_id)
    if current and rows:
        places = {pos: (version, page) for pos, version, page in conn.execute(
            "SELECT s.position, l.version, l.page FROM source s JOIN doc_quote_location l ON l.source_id = s.id "
            "WHERE s.atom_revision_id = %s AND l.version = (SELECT max(v.n) FROM object_version v "
            "WHERE v.object_id = s.object_id)", (revision_id,))}
        for row in rows:
            if row["position"] in places:
                version, page = places[row["position"]]
                if review.cited_page(row) == page:
                    continue
                row.update(object_version=version, page=page, anchor=row["quote"], verdict="moved")
                row["selectors"] = [{**s, "value": str(page)} if s["type"] == "page" else s
                                    for s in row.get("selectors") or []]
                row.pop("prefix", None)
                row.pop("suffix", None)
    ids = list(dict.fromkeys(row["object"].split(":", 1)[1] for row in rows))
    known = {}
    if ids:
        with conn.cursor(row_factory=dict_row) as cur:
            known = {str(o["id"]): o for o in cur.execute(
                "SELECT id, kind, original_name, url, media_type FROM object WHERE id = ANY(%s::uuid[])", (ids,))}
    out = []
    checked = cloud_file.witnesses(conn, revision_id) if rows else {}
    disputed = review.refutations(conn, [records.as_uuid(revision_id, "revision")]) if rows else {}
    at, words = next(iter(disputed.values()), (None, None))
    held = _held(conn, rows)
    for i, row in enumerate(rows):
        object_id = row["object"].split(":", 1)[1]
        obj = known.get(object_id, {})
        view = {"object": object_id}
        if (seen := checked.get(row.get("position", i))) is not None:
            view["witness"] = seen                 # «Сверено у автора», «Анна, 21 декабря» (lit-31)
        if obj.get("original_name") or obj.get("url"):
            view["object_name"] = obj.get("original_name") or obj.get("url")
        if obj.get("kind"):
            view["object_kind"] = obj["kind"]
        if obj.get("media_type"):
            view["media_type"] = obj["media_type"]
        view |= {"object_version": row["object_version"], "selectors": row.get("selectors") or []}
        if (digest := held.get((object_id, row["object_version"]))) is not None:
            view["digest"] = digest
        for key in ("quote", "role", "page", "anchor", "edition", "checked_at", "prefix", "suffix", "identifier"):
            if key in row:
                view[key] = row[key]
        view["verdict"] = row.get("verdict")
        if row.get("position", i) == at and (said := private.strip(words)):
            view["refuted"] = said                 # what the document says instead (review.refutation_sql)
        out.append(view)
    return out


def _item_context(conn: psycopg.Connection, rows: list[dict]) -> tuple[dict, dict, dict]:
    """Документ и объекты пунктов очереди пакетом на весь список (часть J веб-UI): id пункта → первый источник ревизии
    {object, object_name} и id пункта → about атома (ссылки atm: по порядку тела). Без запроса на каждый пункт."""
    by_target: dict[str, list] = {}
    for row in rows:
        by_target.setdefault(row["target"], []).append(row["revision_id"])
    first: dict = {}
    for target, revisions in by_target.items():
        for rid, srcs in lookup.revisions_sources(conn, target, revisions).items():
            if srcs:
                first[rid] = srcs[0]["object"].split(":", 1)[1]
    names = {}
    if first:
        names = {str(oid): name for oid, name in conn.execute(
            "SELECT id, coalesce(original_name, url) FROM object WHERE id = ANY(%s::uuid[])",
            (list(set(first.values())),)).fetchall()}
    about, pinned = {}, {}
    revisions = [rid for revs in by_target.values() for rid in revs]
    if revisions:
        for rid, label, code, refs in conn.execute(
                "SELECT id, payload->'label', coalesce(payload->>'kind', payload->>'entity_class'), payload->'about' "
                "FROM atom_revision WHERE id = ANY(%s::uuid[])", (revisions,)):
            pinned[rid] = {"label": lang.pick(label, lang.current()), "kind": code}
            about[rid] = [_atm(ref) for ref in (refs or []) if isinstance(ref, str)]
    sources, abouts = {}, {}
    for row in rows:
        oid = first.get(row["revision_id"])
        sources[row["id"]] = {"object": oid, "object_name": names.get(oid) or oid} if oid else None
        abouts[row["id"]] = about.get(row["revision_id"], [])
    return sources, abouts, pinned


def _review_item(row: dict, labels: dict[str, dict], source: dict | None = None,
                 about: list[str] | None = None, *, pinned=None) -> dict:
    """ReviewItem из строки review.items: подпись и вид записи, время — ISO 8601; source и about — у списка очереди."""
    label = pinned or labels.get(row["ref"])
    item = {"id": str(row["id"]), "ref": _atm(row["ref"])}
    if label is not None:
        item["label"] = label["label"] or _atm(row["ref"])
        if _kind_or_class(label):
            item["kind_or_class"] = _kind_or_class(label)
    item |= {"reason": row["reason"], "state": row["state"], "details": row["details"],
             "created_at": _iso(row["created_at"]), "created_by": row["created_by"], "author": row["author"],
             "claimed_by": row["claimed_by"], "claimed_until": _iso(row["claimed_until"]),
             "closed_at": _iso(row["closed_at"])}
    if about is not None:
        item["source"] = source
        item["about"] = [{"ref": ref, "label": labels.get(ref, {}).get("label", ref)} for ref in about]
    return item


def history(conn: psycopg.Connection, ref) -> dict:
    """ChangesResult по записи: все её события по времени."""
    return _changes(conn, recipes.what_changed(conn, ref=_ref(ref)))


def changes(conn: psycopg.Connection, *, since=None, until=None, who=None, limit=None, crystal=None,
            principal: team.Principal | None = None) -> dict:
    """ChangesResult по базе за [since, until): самые новые limit событий, по времени; crystal — только события
    записей этого кристалла (у связи — оба конца)."""
    since, until = _moment(since, "since"), _moment(until, "until")
    if since is not None and until is not None and since >= until:
        raise BadRequest("since must be strictly earlier than until")
    return _changes(conn, recipes.what_changed(conn, since=since, until=until,
                                               who=_enum(who, "who", WHO, default="all"),
                                               limit=_int(limit, "limit", low=1, high=500, default=100),
                                               crystal=_crystal(conn, crystal)), principal=principal)


HIDDEN_EVENT_FIELDS = ("content_hash", "previous_content_hash")      # служебные хэши тела — не для экрана


def _feed_places(conn: psycopg.Connection, events: list[dict], principal: team.Principal | None) -> None:
    """Подпись кристалла у видимой записи. Возврат пакета целиком предлагаем лишь там, где он показан целиком."""
    refs = {e["ref"][4:] for e in events if e.get("ref", "").startswith(("atm:", "ent:"))}
    if not refs:
        return
    places = {record: {"id": crystal, "name": name} for record, crystal, name in conn.execute(
        "SELECT a.id::text, c.id::text, c.name FROM atom a JOIN crystal c ON c.id = a.crystal "
        f"WHERE a.id = ANY(%s::uuid[]) AND {visibility.sql('a')}", (list(refs),))}
    seen = {e["id"] for e in events if e["type"] == "revision"}
    batches = {e["changeset"] for e in events if e["type"] == "revision" and e.get("changeset")}
    # Лимит, срок или права могли отсечь часть записей. Не выдаём ни их число, ни ссылки.
    # Как в own_changeset и _changeset_remote: у пакета только один сервер, включая связи.
    whole = {str(cs) for cs, in conn.execute(
        "SELECT x.changeset_id FROM ("
        "SELECT changeset_id, id AS revision, atom_id FROM atom_revision WHERE changeset_id = ANY(%(batches)s::uuid[]) "
        "UNION ALL SELECT changeset_id, NULL, src_atom FROM link WHERE changeset_id = ANY(%(batches)s::uuid[])) x "
        "JOIN changeset cs ON cs.id = x.changeset_id JOIN atom a ON a.id = x.atom_id "
        "LEFT JOIN remote r ON r.crystal = a.crystal WHERE %(all)s OR cs.person = %(person)s::uuid "
        "GROUP BY x.changeset_id HAVING bool_and(x.revision IS NULL OR x.revision = ANY(%(seen)s::uuid[])) "
        "AND (count(r.id) = 0 OR count(DISTINCT a.crystal) = 1) AND bool_and(r.id IS NULL OR "
        "coalesce(r.role = 'admin' OR (r.role = 'member' AND r.member = cs.person), false))",
        {"batches": list(batches), "seen": list(seen), "all": principal is None or principal.role == "admin",
         "person": principal.person if principal and principal.role == "member" else None})} if batches else set()
    for event in events:
        if place := places.get(event.get("ref", "")[4:]):
            event["crystal"] = place
        if event["type"] == "revision" and event.get("changeset"):
            event["whole_batch"] = event["changeset"] in whole


def _changes(conn: psycopg.Connection, result: dict, *, principal: team.Principal | None = None) -> dict:
    """События what_changed с подписью записи. У событий связи ref — запись истории (по базе — начало связи)."""
    events = []
    for event in result["events"]:
        event = {k: v for k, v in event.items() if k not in HIDDEN_EVENT_FIELDS}
        if "ref" not in event and "src" in event:
            event["ref"] = result["ref"] or event["src"]
        events.append(event)
    if result["ref"] is None:
        _feed_places(conn, events, principal)
    labels = _labels(conn, [event["ref"] for event in events if "ref" in event])
    signatures = credits.revisions(conn, [e["id"] for e in events if e["type"] == "revision"])
    # a revision of a shared text: «Борис, вместе: Анна» (atom_revision.together, 0065); names as the server set them.
    # One the writer alone typed names nobody
    together = dict(conn.execute(
        "SELECT id::text, together FROM atom_revision WHERE (together->'with' <> '[]' OR together->'more' = 'true') "
        "AND id = ANY(%s::uuid[])",
        ([e["id"] for e in events if e["type"] == "revision"],)).fetchall()) if events else {}
    # the batches that merged two records: the feed names them so, and the revert of one undoes the whole merge
    joined = {str(cs) for cs in merges.of_batches(conn, {e["changeset"] for e in events if e.get("changeset")})}
    for event in events:
        if event.get("changeset") in joined:
            event["merge"] = True
        if event["type"] == "revision":
            event["credit"] = signatures[event["id"]]
            if str(event["id"]) in together:
                event["together"] = together[str(event["id"])]
        if event.get("ref") in labels:
            event["label"] = labels[event["ref"]]["label"]
    return {"ref": result["ref"], "since": result["since"], "until": result["until"], "events": events}


def _cloud_links(conn: psycopg.Connection, link_ids) -> set:
    """Links of connected crystals the server has: link_withdraw refuses them (cloud_link), so the screen offers no
    withdrawal. A link not sent yet is still the person's own, and what their Catalyst put there they take back."""
    if not link_ids or conn.execute("SELECT to_regclass('sync_known')").fetchone()[0] is None:
        return set()
    return {str(r[0]) for r in conn.execute(
        "SELECT l.id FROM link l JOIN atom a ON a.id = l.src_atom JOIN remote r ON r.crystal = a.crystal "
        "JOIN sync_known k ON k.ref = l.id JOIN changeset c ON c.id = l.changeset_id "
        f"WHERE l.id = ANY(%s::uuid[]) AND NOT {link_review.catalysts_sql()}", (list(link_ids),)).fetchall()}


def links(conn: psycopg.Connection, ref, *, ends: bool = True) -> list[dict]:
    """LinkView[]: действующие связи записи с подписью другого конца; cloud — связь есть на облачном сервере. ends —
    другой конец со статусом, тегами и величиной (LinkedRecord): строкам страницы не нужен запрос на каждую связь."""
    _, record_id = records.resolve(conn, _ref(ref))
    own = f"atm:{record_id}"
    rows = lookup.links(conn, record_id)
    labels = _labels(conn, [row["dst"] if row["src"] == own else row["src"] for row in rows], end=ends)
    classes = {str(k): v for k, v in link_review.review_classes(conn, [row["id"] for row in rows]).items()}
    cloud = _cloud_links(conn, [row["id"] for row in rows])
    out = []
    for row in rows:
        out_going = row["src"] == own
        out.append({"id": row["id"], "rel": row["rel"], "direction": "out" if out_going else "in",
                    "other": labels[row["dst"] if out_going else row["src"]], "note": row.get("note"),
                    "confidence": row.get("confidence"), "agent": row["agent"], "created_at": row["created_at"],
                    "review_class": classes.get(row["id"], "unknown"),
                    **({"cloud": True} if row["id"] in cloud else {})})
    return out


REPLACEMENTS_MAX = 6                # шагов цепочки замен в каждую сторону


def replacements(conn: psycopg.Connection, ref) -> dict:
    """Цепочка замен записи одним ответом (страница записи): по действующим связям supersedes назад — что она
    заменила, вперёд — чем заменена; до REPLACEMENTS_MAX шагов в каждую сторону, без петель. Шаг — RefLabel, кто
    записал связь и когда; before — от самой ранней записи к этой."""
    from . import visibility
    _, record_id = records.resolve(conn, _ref(ref))

    def step(atom, forward: bool):
        mine, other = ("dst_atom", "src_atom") if forward else ("src_atom", "dst_atom")
        return conn.execute(f"SELECT {other}, agent, created_at FROM link WHERE {mine} = %s AND rel = 'supersedes' "
                            f"AND {visibility.edge_sql('link.src_atom', 'link.dst_atom')} "
                            "AND retired_at IS NULL ORDER BY created_at, id LIMIT 1", (atom,)).fetchone()

    seen, sides = {record_id}, {"before": [], "after": []}
    for side, forward in (("before", False), ("after", True)):
        current = record_id
        for _ in range(REPLACEMENTS_MAX):
            row = step(current, forward)
            if row is None or row[0] in seen:
                break
            seen.add(row[0])
            sides[side].append(row)
            current = row[0]
    sides["before"].reverse()
    labels = _labels(conn, [f"atm:{r[0]}" for r in sides["before"] + sides["after"]])
    shown = {side: [{**labels[f"atm:{r[0]}"], "agent": r[1], "at": r[2].isoformat()} for r in rows]
             for side, rows in sides.items()}
    return {"ref": f"atm:{record_id}", **shown}


TIMELINE_EVENTS = 10                # событий истории в timeline по умолчанию (последние)


def timeline(conn: psycopg.Connection, ref, *, limit=None) -> dict:
    """Timeline — шаг 2 поиска «что вокруг находки»: запись (RefLabel, статус, папка), последние limit событий её
    истории (по времени, как в ChangesResult) и действующие связи с подписью другого конца (LinkView)."""
    limit = _int(limit, "limit", low=1, high=500, default=TIMELINE_EVENTS)
    target, record_id = records.resolve(conn, _ref(ref))
    own = f"{records.PREFIX[target]}:{record_id}"
    status, folder = conn.execute(f"SELECT status, folder FROM {target} WHERE id = %s", (record_id,)).fetchone()
    events = history(conn, own)["events"]
    return {"record": {**_labels(conn, [own])[own], "status": status, "folder": folder},
            "events": events[-limit:], "total_events": len(events), "links": links(conn, own, ends=False)}


# rows read for a short list in all crystals: a record with versions is one entry, folded after the query and cut
FOLD_WIDER = 3
PICK_CANDIDATES = 10                # кандидатов в ответе неоднозначного pick


def pick(conn: psycopg.Connection, text, *, target=None) -> str:
    """Одна запись по ссылке или по тексту: ссылка atm:/ent: — каноническая ссылка (нет записи — RecordNotFound);
    текст — лексические каналы без записи выдачи (марка целиком, начало марки, полнотекстовый). Явный лидер —
    единственное совпадение марки целиком, а без него — единственная находка канала (сначала полнотекстового,
    затем начала марки). Иначе Ambiguous с кандидатами; ничего — RecordNotFound с подсказкой найти запись."""
    from . import search as search_

    text = _str(text, "ref")
    if not text or not text.strip():
        raise BadRequest("ref: a reference atm:/ent: or a text to find the record is required")
    if _REF.fullmatch(text):
        _, record_id = records.resolve(conn, text)
        return f"atm:{record_id}"
    query = private.strip(text).strip()
    # target=entity (устаревшее: так искали объект для карточки) — среди видов семьи object
    filters = {"target": None, "kind": _record_kinds(conn, target), "entity_class": None, "statuses": None}
    channels = [search_._code_exact(conn, query, **filters), search_._fts(conn, query, **filters),
                search_._code_prefix(conn, query, **filters)]
    # a record and its version in a cloud crystal are one record: the cloud row steps back for its own version in
    # the same channel (amemo/versions), so a shared code or title still names one record
    from .versions import view as versions_view
    refs = [versions_view.fold_refs(conn, list(dict.fromkeys(row["ref"] for row in rows))) for rows in channels]
    exact, fts, prefix = refs
    if len(exact) == 1:
        return exact[0]
    if not exact:
        for found in (fts, prefix):
            if len(found) == 1 and not (found is prefix and fts):
                return found[0]
    candidates = list(dict.fromkeys(exact + fts + prefix))
    if not candidates:
        raise records.RecordNotFound(f"no records for the text {query[:80]!r} — find the record with a search "
                                     f"(amemo search, amemo_search) and pass its atm:/ent: reference")
    labels = lookup.labels(conn, candidates[:PICK_CANDIDATES], lang=lang.current())
    shown = []
    for ref in candidates[:PICK_CANDIDATES]:
        info = labels.get(ref) or {}
        shown.append({"ref": ref, "label": info.get("label") or ref,
                      **{key: info[key] for key in ("kind", "status") if info.get(key)}})
    # канал отдаёт не больше search._CHANNEL_LIMIT строк: на пределе настоящих совпадений может быть больше
    at_limit = any(len(rows) >= search_._CHANNEL_LIMIT for rows in channels)
    count = f"at least {len(candidates)}" if at_limit else str(len(candidates))
    raise Ambiguous(f"records found for the text {query[:80]!r}: {count}, no clear leader — choose a reference",
                    candidates=shown)


# --- карточка и граф ---

def properties(conn: psycopg.Connection, ref, *, ancestors=None) -> dict:
    """PropertyCard (amem.card/2, GET /records/{ref}/properties): свойства любой записи по профилю её вида
    (profile.card); поля профиля с подписями величин; предки свёрнуты в RefLabel, от корня."""
    full = profile.card(conn, _ref(ref), ancestors=_bool(ancestors, "ancestors", default=True))
    labels = {code: _text(data.get("label")) for code, data in conn.execute(
        "SELECT code, data FROM concept WHERE scheme = 'property' AND code = ANY(%s)",
        ([f["property"] for f in full["fields"]],)).fetchall()}
    fields = []
    for field in full["fields"]:
        field = {**field, **{key: _text(field.get(key)) for key in ("ask", "hint", "when")}}
        if labels.get(field["property"]):
            field["label"] = labels[field["property"]]
        fields.append(field)

    def record(view: dict) -> dict:
        return {"ref": view["ref"], "label": _text(view["label"]) or view["ref"], "kind": view["kind"]}

    return {**full, "record": record(full["record"]), "fields": fields,
            "ancestors": [record(parent["record"]) for parent in reversed(full["ancestors"])]}


def card(conn: psycopg.Connection, ref, *, ancestors=None) -> dict:
    """Card (amem.card/1, устаревший GET /entities/{ref}/card до 0.3.0): то же, что properties, в прежней форме —
    запись в поле entity, вид ещё и в entity_class."""
    out = properties(conn, ref, ancestors=ancestors)

    def entity(view: dict) -> dict:
        return {**view, "entity_class": view["kind"]}

    return {**{k: v for k, v in out.items() if k != "record"}, "format": profile.FORMAT_V1,
            "entity": entity(out["record"]), "ancestors": [entity(a) for a in out["ancestors"]]}


def graph(conn: psycopg.Connection, ref=None, *, depth=None, limit=None, project=None, rels=None,
          status=None, tag=None, kind=None, folder=None, owner: str | None = None, crystal=None, author=None) -> dict:
    """GraphResult. С ref — узлы recipes.around_entity до depth шагов (не больше limit, ближние раньше дальних)
    и все текущие рёбра между ними с учётом rels. Без ref — recipes.overview: обзор базы по degree, project —
    атомы проекта и связанные с ними сущности. limit="all" — полный обзор, включая изолированные узлы.
    total — узлов без предела; при числовом пределе truncated — total > limit; у узла degree и pending.

    project — только для обзора: с ref он проверяется, но окрестность не сужает (небо шлёт его и при выбранном
    центре); depth без ref — так же. tag (все сразу), kind и folder — фильтры обзора (небо на главной), как у списка
    записей; с ref они проверяются, но окрестность не сужают. crystal — только узлы этого кристалла и в обзоре, и в
    окрестности (сама запись ref — всегда): ребро к атому другого кристалла тогда не видно."""
    depth = _int(depth, "depth", low=1, high=3, default=1)
    if limit == "all":
        if ref not in (None, ""):
            raise BadRequest("limit=all is only available for an overview without ref")
        limit = None
    else:
        limit = _int(limit, "limit", low=1, high=GRAPH_LIMIT_MAX, default=recipes.GRAPH_LIMIT)
    project = _ref(project, "project") if project not in (None, "") else None
    rels, statuses = _codes(rels, "rels"), _statuses(status)
    tags = [tag] if tag is None or isinstance(tag, str) else list(tag) if isinstance(tag, (list, tuple)) else [tag]
    for value in tags:
        _str(value, "tag")
    kinds, folder = _codes(kind, "kind"), _str(folder, "folder")
    if folder not in (None, "", folders.NO_FOLDER):
        folder = folders.check(folder)
    crystal = _crystal(conn, crystal)
    scope = _author(author)
    if ref is None or ref == "":
        # предел — в самом запросе: степень, порядок и обрезка считаются в базе
        found = recipes.overview(conn, limit=limit, project=project, statuses=statuses, rels=rels,
                                 tags=[t for t in tags if t], kinds=kinds, folder=folder or None, crystal=crystal,
                                 author=scope, owner=owner)
        start = None
    else:
        # предел — в самом обходе: граф глубины 3 не обходится целиком ради ближних узлов
        found = recipes.around_entity(conn, _ref(ref), depth=depth, rels=rels, statuses=statuses, limit=limit,
                                      crystal=crystal, author=scope, owner=owner)
        start = found["start"]
    nodes = found["nodes"]
    kept = {node["ref"] for node in nodes}
    map_edges = found["edges"]
    if start is not None:
        # Окрестность задаёт узлы и расстояния. Карте также нужны параллельные и поперечные связи.
        # All crystals: the links of the nodes' versions too, drawn from the nodes (amemo/versions); one crystal: its
        # own lines only (view-r5-one-crystal-foreign-lines)
        map_edges = (recipes._version_edges(conn, kept, frozenset(rels) if rels else None) if crystal is None
                     else recipes._graph_edges(conn, kept, frozenset(rels) if rels else None, inner=True))
    shown_before = len(nodes)
    nodes, map_edges, kept = _fold_versions(conn, nodes, map_edges, start)
    folded = shown_before - len(nodes)          # a record and its cloud version are one node and count once
    if limit is None and (len(kept) != found["total"] - folded or found["truncated"]):
        raise RuntimeError("full graph overview did not return every ranked node")
    labels = _labels(conn, kept)
    signatures = credits.current(conn, kept)
    places = crystals.of_records(conn, kept)
    families = {c: vocab.families(conn, crystal=c) for c in {place["id"] for place in places.values()}}
    out_nodes = []
    for node in nodes:
        code = node.get("kind") or node.get("entity_class")
        family = families.get(places.get(node["ref"], {}).get("id"), {}).get(code, vocab.DEFAULT_FAMILY)
        out_nodes.append({"ref": node["ref"], "label": labels[node["ref"]]["label"], "kind_or_class": code,
                          "family": family, "status": node["status"],
                          **({"depth": node["depth"]} if "depth" in node else {}),
                          "pending": node["pending"], "degree": node["degree"],
                          "credit": signatures[node["ref"]],
                          "author": authorship.classify_credit(signatures[node["ref"]], owner),
                          **({"crystal": places[node["ref"]]} if node["ref"] in places else {})})
    edges = [{"src": edge["src"], "dst": edge["dst"], "rel": edge["rel"], "confidence": edge["confidence"]}
             for edge in map_edges if edge["src"] in kept and edge["dst"] in kept]
    return {"ref": start, "nodes": out_nodes, "edges": edges, "truncated": found["truncated"],
            "total": found["total"] - folded}


def _fold_versions(conn: psycopg.Connection, nodes: list[dict], edges: list[dict], start: str | None):
    """One record on the map (amemo/versions): a cloud row whose own version is on the map too is left out, and its
    links are drawn from the own one."""
    from .versions import view as versions_view
    ids = {}
    for node in nodes:
        try:
            ids[uuid.UUID(node["ref"].split(":", 1)[1])] = node["ref"]
        except (ValueError, IndexError):
            pass
    folded = versions_view.stepping_back(conn, ids)
    if not folded:
        return nodes, edges, {node["ref"] for node in nodes}
    into = {f"atm:{c}": f"atm:{m}" for c, m in folded.items()}
    into.pop(start, None)                       # the record the map is about stays itself
    nodes = [node for node in nodes if node["ref"] not in into]
    seen, out = set(), []
    for edge in edges:
        src, dst = into.get(edge["src"], edge["src"]), into.get(edge["dst"], edge["dst"])
        key = (src, dst, edge["rel"])
        if src == dst or key in seen:
            continue
        seen.add(key)
        out.append({**edge, "src": src, "dst": dst})
    return nodes, out, {node["ref"] for node in nodes}


def graph_roles(conn: psycopg.Connection, *, scope=None, owner: str | None, status=None) -> dict:
    """GraphRoles: compact summary of atom roles (recipes.graph_roles) in the scope (authorship: one or several authors)
    relative to owner, with atom labels. Read in the caller's snapshot; witnesses of a bridge — graph_bridge."""
    scope = _author(scope, "scope")
    found = recipes.graph_roles(conn, scope=scope, owner=owner, statuses=_statuses(status))
    found.pop("recipe")
    labels = _labels(conn, [node["ref"] for node in found["nodes"]])
    found["nodes"] = [{**node, "label": labels[node["ref"]]["label"]} for node in found["nodes"]]
    return found


def graph_bridge(conn: psycopg.Connection, ref, *, scope=None, owner: str | None, status=None,
                 snapshot=None) -> dict:
    """GraphBridgeDetail: witnesses of one bridge on the same projection as graph_roles, with labels of every atom
    it names. Missing (404) — ref is outside the scope or not a bridge; graph_roles.SnapshotMismatch (409) — the
    scope changed since the summary with that snapshot."""
    ref = _ref(ref)
    scope = _author(scope, "scope")
    snapshot = _str(snapshot, "snapshot") or None
    found = recipes.graph_bridge(conn, ref, scope=scope, owner=owner, statuses=_statuses(status), snapshot=snapshot)
    if found is None:
        raise Missing(f"{ref} is not a bridge between cyclic groups in scope {scope}")
    named = {ref} | {atom for group in found["groups"] for atom in group["atoms"]}
    labels = _labels(conn, named)
    return {**found, "labels": {key: labels[key]["label"] for key in sorted(named)}}


# --- объекты ---

def object_view(conn: psycopg.Connection, object_id, store: ObjectStore | None = None) -> dict:
    """ObjectView: объект, версии с числом цитат, отметка, цитаты текущих ревизий, страницы и листы. С хранилищем
    у версии файла есть state: copy, in_place, not_downloaded или not_found (objects.file_state)."""
    oid = _object_id(object_id)
    view = lookup.object_view(conn, oid)
    if view is None:
        raise objects.ObjectError(f"obj:{oid}: no such object", code="not_found")
    return _object_card(conn, view, store)


def _object_card(conn: psycopg.Connection, view: dict, store: ObjectStore | None = None) -> dict:
    """lookup.object_view → ObjectView контракта: подписи цитирующих записей, число цитат у версий; с хранилищем —
    состояние файла у каждой версии с digest (размер, потом отпечаток; см. objects.locate)."""
    labels = _labels(conn, [c["record"] for c in view["cited_by"]])
    citations = [{**c, "record": labels[c["record"]]} for c in view["cited_by"]]
    counts: dict[int, int] = {}
    for c in citations:
        counts[c["version"]] = counts.get(c["version"], 0) + 1
    versions = [{"n": v["n"], "digest": v.get("digest"), "size": v.get("size"), "recorded_at": v["recorded_at"],
                 "cited_by": counts.get(v["n"], 0)} for v in view["versions"]]
    extra = {}
    if store is not None and view.get("kind") == "file":
        for v in versions:
            if v["digest"]:
                v["state"] = objects.file_state(conn, store, view["id"], v["n"])
        extra["agents"] = objects.agents_allowed(conn, objects.object_uuid(view["id"]))   # «Для агентов» (lit-6)
        last_digest = versions[-1]["digest"] if versions else None
        if not team.initialised(conn) and (cloud := cloud_file.view(conn, view["id"], last_digest)) is not None:
            # a file of a cloud crystal (lit-31): not here — «В облачном кристалле» while the server holds it
            for v in versions:
                if v.get("state") == "not_found" and cloud["stored"]:
                    v["state"] = "in_cloud"
            numbers = set(cloud_file.taken(conn, view["id"]))
            # «Автор забрал файл: N» only to a member who keeps a copy of such a version
            cloud["taken"] = sum(1 for v in versions if v["n"] in numbers and v.get("state") == "copy")
            extra["cloud"] = cloud
        if versions and versions[-1].get("state") == "not_found":
            from . import moved     # the last version is lost: a version put back at its path stands for the file
            if (back := moved.put_back(conn, objects.object_uuid(view["id"]), versions[-1]["n"])) is not None:
                extra["back"] = back
        # карточки файла с диапазоном part: «Страницы» блока файла и карточка черновика «В запись» (lit-19); cloud —
        # карточка облачного кристалла: диапазон и файл ей отсюда не дать (cards_fill._card), кнопок у неё нет
        held = cards.file_cards(conn, objects.object_uuid(view["id"]))
        names = _labels(conn, [c["id"] for c in held])
        theirs = {f"atm:{r[0]}" for r in conn.execute(
            "SELECT a.id FROM atom a WHERE a.id = ANY(%s::uuid[]) AND EXISTS (SELECT 1 FROM remote rm "
            "WHERE rm.crystal = a.crystal)", ([c["id"][4:] for c in held],)).fetchall()} if held else set()
        extra["cards"] = [{"id": c["id"], "label": names[c["id"]]["label"], "part": c["part"],
                           "short": cards.short(c["payload"]["bib"], lang.current() or "ru"),
                           **({"cloud": True} if c["id"] in theirs else {})} for c in held]
        last = versions[-1]["n"] if versions else None
        if last is not None and conn.execute("SELECT to_regclass('zotero_item')").fetchone()[0] is not None:
            from .zotero import files as zotero_files
            if (where := zotero_files.where(conn, objects.object_uuid(view["id"]), last)) is not None:
                extra["zotero"] = where                     # «В Zotero» и «В корзине Zotero.» (lit-35)
    return {**view, **extra, "media_type": view.get("media_type"), "url": view.get("url"),
            "logical_paths": view.get("logical_paths", []), "versions": versions, "cited_by": citations}


@dataclass(frozen=True)
class Content:
    """Файл версии для раздачи: путь копии в хранилище, тип, имя и как отдавать."""
    path: Path
    media_type: str
    filename: str | None
    inline: bool          # тип из белого списка — как есть; иначе application/octet-stream на скачивание


def _store_failure(conn, store: ObjectStore, oid: uuid.UUID, n: int, error, *, cut: bool = False) -> Exception:
    """Почему файла нет: у базы были копии, а корня хранилища нет — StoreUnavailable (503); иначе — CopyMissing
    (404): ни копии, ни файла с этим содержимым в папке документов."""
    root = Path(store.root)
    if not (root / STORE_MARK).is_file() and objects.had_copies(conn, store):
        return StoreUnavailable("the file store is not connected: AMEMO_DATA has no OCFL root — check that the data "
                                "volume is mounted", where=f"{root}: no {STORE_MARK}")
    return CopyMissing(f"obj:{oid}: version {n} is not here — no copy in the store and no file with its content in "
                       f"the documents folder", where=str(error), cut=cut)


def _copy(conn, store: ObjectStore, oid: uuid.UUID, n: int, *, online: bool = False) -> Path:
    """Файл версии (objects.locate): копия — обычный файл внутри папки объекта (инвентарь не уводит наружу), иначе
    файл папки документов с тем же размером и отпечатком. Нет байтов версии — файл другой версии с тем же текстом
    (same_text.kin, 6.6: выделение сохранено в PDF), раньше поиска по папкам: только для показа. online — открывает
    человек: файл, который облачный диск держит только в сети, тоже читается."""
    from . import same_text

    cut: list = []
    try:
        others = same_text.kin(conn, oid, n)
        if others:
            for m in (n, *others):
                found, how = objects._find(conn, store, oid, m, ask_zotero=True, online=online)
                if found is not None and (online or how != "not_downloaded"):
                    return found
        return objects.locate(conn, store, oid, n, online=online, cut=cut)
    except (StoreError, OSError) as e:
        raise _store_failure(conn, store, oid, n, e, cut=bool(cut)) from e


def _check_object_version(conn, oid, version):
    from . import visibility
    if team.initialised(conn):
        # a file taken back or never sent: no bytes, no text of its pages and no sheet for anybody (read-7
        # files-lists-2); one check for every version, also when the store could not drop the bytes
        from . import sync_docs
        row = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                           (oid, version)).fetchone()
        if row is not None and row[0] and not sync_docs.stored(conn, sync_docs.team_crystal(conn), row[0]):
            raise objects.ObjectError("the file was taken back or never sent to the server", code="not_sent")

    if visibility.current() is not None and not conn.execute(
        "SELECT 1 FROM object_version v WHERE v.object_id=%s AND v.n=%s "
        f"AND {visibility.object_sql('v.object_id', 'v.n')}", (oid, version)).fetchone():
        raise objects.ObjectError("no such document version", code="not_found")


def object_content(conn: psycopg.Connection, store: ObjectStore, object_id, n, *, online: bool = False,
                   now: bool = False) -> Content:
    """Файл версии n: копия в хранилище или файл на месте (objects.locate). Нет объекта, версии или копии (сайт,
    переписка) — ObjectError not_found; копии нет в хранилище — CopyMissing (404) или StoreUnavailable (503).
    online — как у _copy. now — вложение заметки, а не цитата: документ лежит на месте и мог измениться там после
    записи; байтов версии n нет нигде — открывается последняя версия того же файла. Человеку (online) файл,
    изменённый на своём месте, без now записывается новой версией, но вместо версии n не отдаётся, если его текст
    другой: цитата взята не из него."""
    oid = _object_id(object_id)
    n = _int(n, "n", low=1, high=VERSION_MAX)
    _check_object_version(conn, oid, n)
    row = conn.execute("SELECT o.original_name, o.media_type, v.digest FROM object o "
                       "JOIN object_version v ON v.object_id = o.id WHERE o.id = %s AND v.n = %s", (oid, n)).fetchone()
    if row is None:
        raise objects.ObjectError(f"obj:{oid}: no such object or version {n}", code="not_found")
    name, media_type, digest = row
    if digest is None:
        raise objects.ObjectError(f"obj:{oid}: version {n} has no file (a web page or a message)",
                                  code="not_found")
    try:
        path = _copy(conn, store, oid, n, online=online)
    except CopyMissing:
        # on a server a reader's GET reads no file of the owner's disk anew
        if not (now or online) or team.initialised(conn):
            raise
        from . import moved, same_text
        moved.look_again(conn, store, agent="person:local", only=oid)
        if not now:
            # the source of a quote: the page learns that the file changed at its place without «Проверить файлы»;
            # other bytes stand for the version only when the text is the same (6.6). They may be here though the look
            # counted no new version: known bytes got their place back, or a look beside this one wrote the version
            if all(objects.file_state(conn, store, oid, m) == "not_found" for m in same_text.kin(conn, oid, n)):
                raise
            return object_content(conn, store, object_id, n)
        last = conn.execute("SELECT max(n) FROM object_version WHERE object_id = %s AND digest IS NOT NULL",
                            (oid,)).fetchone()[0]
        if last == n:
            raise
        return object_content(conn, store, object_id, last, online=online)
    media = (media_type or "").partition(";")[0].strip().lower()
    inline = media in INLINE_TYPES
    return Content(path, media if inline else "application/octet-stream", name, inline)


def object_text(conn: psycopg.Connection, store: ObjectStore, object_id, n, *, page=None) -> dict:
    """Текст версии по страницам ({pages}); у файла без текста и у версии без файла — пустой список.
    page — одна страница (с 1); нет такой — ObjectError not_found. Текст из кэша отдаётся и без копии в хранилище."""
    oid, n = _object_id(object_id), _int(n, "n", low=1, high=VERSION_MAX)
    _check_object_version(conn, oid, n)
    page = _int(page, "page", low=1)
    try:
        pages = objects.text(conn, store, oid, n) or []
    except (StoreError, OSError) as e:          # копии нет или она не читается — не кэшируем и не 500
        raise _store_failure(conn, store, oid, n, e) from e
    if page is not None:
        if page > len(pages):
            raise objects.ObjectError(f"obj:{oid}: version {n} has no page {page} (pages: {len(pages)})",
                                      code="not_found")
        pages = [pages[page - 1]]
    return {"pages": pages}


def object_sheet(conn: psycopg.Connection, store: ObjectStore, object_id, n, *, name, cell_range=None) -> dict:
    """Ячейки листа xlsx: {name, range, rows}; пустой range — окно по умолчанию (A1:L40 по данным)."""
    oid, n = _object_id(object_id), _int(n, "n", low=1, high=VERSION_MAX)
    _check_object_version(conn, oid, n)
    if not _str(name, "name"):
        raise BadRequest("name: the name of a sheet is required")
    _str(cell_range, "range")
    try:
        return objects.sheet(conn, store, oid, n, name, cell_range or None)
    except (StoreError, OSError) as e:
        raise _store_failure(conn, store, oid, n, e) from e


def _document(conn: psycopg.Connection, path) -> tuple[str, str | None]:
    """Путь в папке документов или ссылка obj:<UUID> → (как спросили, obj:<UUID> или None — объекта ещё нет)."""
    path = _str(path, "path")
    if not path or not path.strip():
        raise BadRequest("path: the path of a document from the root of the documents folder is required (or "
                         "obj:<UUID>)")
    if path.startswith("obj:"):
        oid = _object_id(path)
        from . import visibility
        found = conn.execute(f"SELECT 1 FROM object o WHERE id = %s AND {visibility.object_sql('o.id')}",
                             (oid,)).fetchone()
        return path, f"obj:{oid}" if found else None
    return path, lookup.object_by_path(conn, path)


def object_status(conn: psycopg.Connection, path) -> dict:
    """Что из документа атомизировано: {path, object, status, note?, agent?, changed_at?, cited_by}. Документа нет
    в базе (его ещё не цитировали и не отмечали) — object и status null: это ответ, а не ошибка."""
    from . import visibility
    path, ref = _document(conn, path)
    out = {"path": path, "object": ref, "status": None, "cited_by": 0}
    if ref is not None:
        mark = lookup.object_status(conn, ref)
        if mark is not None:
            out |= {**mark, "changed_at": _iso(mark["changed_at"])}
        elif visibility.current() is not None:
            # Only the enum is safe to project. An older free-form note may refer to other crystals.
            row = conn.execute("SELECT m.status FROM object_status m WHERE m.object_id=%s AND "
                               + visibility.object_sql("m.object_id") + " ORDER BY m.changed_at DESC, m.id DESC LIMIT 1",
                               (_object_id(ref),)).fetchone()
            if row:
                out["status"] = row[0]
        view = lookup.object_view(conn, ref)
        out["cited_by"] = len(view["cited_by"]) if view else 0
    return out


OBJECT_SEARCH_LIMIT = 20               # объектов на страницу поиска по умолчанию (контракт: 1–100)


def object_search(conn: psycopg.Connection, *, q=None, limit=None, cursor=None, file_type=None) -> dict:
    """{items: ObjectView[], next_cursor}: объекты по части имени или пути без учёта регистра (lookup.object_search);
    пустой q — последние объекты; file_type — только файлы одного рода (lookup.FILE_TYPES)."""
    page = lookup.object_search(conn, _str(q, "q"), cursor=_str(cursor, "cursor"), file_type=_str(file_type, "type"),
                                limit=_int(limit, "limit", low=1, high=lookup.OBJECT_LIMIT,
                                           default=OBJECT_SEARCH_LIMIT))
    return {"items": [_object_card(conn, v) for v in page["items"]], "next_cursor": page["next_cursor"]}


def object_upload_begin(docs: Path | None) -> Path:
    """Временный файл загрузки в корне папки документов (.amemo-upload-<id>.part): служба пишет туда тело потоком,
    затем object_upload кладёт его по пути — в той же файловой системе. Нет папки документов — ObjectError
    docs_unavailable (503) до чтения тела."""
    return objects.docs_root(docs) / f".amemo-upload-{uuid7()}.part"


PART_STALE = 3600.0      # с; временный файл загрузки без записи дольше часа — брошен (служба упала посреди загрузки)


def object_upload_sweep(docs: Path | None, *, older_than: float = PART_STALE) -> int:
    """Убрать брошенные временные файлы загрузки (.amemo-upload-*.part) в корне папки документов: их оставляет
    служба, упавшая посреди загрузки. Файл, в который пишут сейчас, свежий (mtime) — его не трогаем. Вернуть число
    удалённых; нет папки документов — 0."""
    if docs is None or not Path(docs).is_dir():
        return 0
    edge = time.time() - older_than
    removed = 0
    for part in Path(docs).glob(".amemo-upload-*.part"):
        try:
            if part.is_file() and not part.is_symlink() and part.stat().st_mtime < edge:
                part.unlink()
                removed += 1
        except FileNotFoundError:
            continue
    return removed


def object_upload(conn: psycopg.Connection, store: ObjectStore, docs: Path | None, part: Path, *, filename=None,
                  path=None, agent: str) -> tuple[dict, bool]:
    """Загруженный файл (part) — в папку документов по path или Загрузки/<filename> и в базу (objects.upload):
    (ObjectView, True — файл записан сейчас: 201; False — тот же файл уже лежал: 200). Другой файл по пути —
    ObjectError path_taken (409); путь с «..», абсолютный — 400. part удаляется в любом случае."""
    try:
        key = objects.upload_path(_str(path, "path"), _str(filename, "filename"))
    except BaseException:
        Path(part).unlink(missing_ok=True)
        raise
    version, created = objects.upload(conn, store, docs, part, key, agent=agent)
    with visibility.own_files([version.object_id]):
        return {**object_view(conn, version.object_id), "uploaded_version": version.n}, created


def object_mark(conn: psycopg.Connection, store: ObjectStore, docs: Path | None, path, status, *, agent: str,
                note=None) -> dict:
    """Отметить, что из документа атомизировано (objects.mark: parsed, partial, skipped). Документа ещё нет в базе —
    он принимается из папки документов (objects.ingest: файл отмечен на месте, без копии), как источник при submit.
    Ответ — object_status после отметки."""
    from . import visibility
    statuses = tuple(sorted(objects.STATUSES))
    status = _enum(status, "status", statuses)
    if status is None:
        raise BadRequest(f"status: one of {', '.join(statuses)} is required")
    path, ref = _document(conn, path)
    if ref is None:
        if visibility.current() is not None:
            # A hidden path must never be treated as permission to ingest it again.
            raise Missing("no such document")
        if path.startswith("obj:"):
            raise objects.ObjectError(f"{path}: no such object", code="not_found")
        if docs is None:
            raise BadRequest(f"{path}: the document is not in the crystal and the documents folder is not set "
                             "(AMEMO_DOCS)")
        objects.require_accepted(conn, path)          # сервер команды: только уже принятый файл
        since = datetime.now(timezone.utc)
        ref = f"obj:{objects.ingest(conn, store, docs, path, agent=agent).object_id}"
        from . import cards_fill
        cards_fill.quoted(conn, store, [path], since, agent=agent)      # у нового файла сразу есть карточка
    cleaned = _note(note)
    objects.mark(conn, ref, status, agent=agent, note=cleaned)
    if visibility.current() is not None:
        # Acknowledge only this caller's own write. Other free-form marks have no source scope.
        return object_status(conn, ref) | {"path": path, "status": status, "agent": agent,
                                          **({"note": cleaned} if cleaned else {})}
    return object_status(conn, ref) | {"path": path}


# --- словарь, база, бэкапы ---

def _schema_crystal(conn, value):
    """Чей словарь: названный кристалл; агенту без имени — единственный, что он видит, иначе основной, если он его
    видит."""
    allowed = visibility.current()
    if allowed is not None:
        if not value:
            value = next(iter(allowed)) if len(allowed) == 1 else crystals.main_id(conn)
        if str(value) not in {str(uid) for uid in allowed}:
            raise Forbidden("select an authorized crystal")
    return _crystal(conn, value)


def vocab_entries(conn: psycopg.Connection, scheme, *, crystal=None, templates=False) -> list[dict]:
    """VocabEntry[] схемы словаря (kind, entity_class, property, rel, …); неизвестная схема — пустой список.
    templates — for an agent: each kind also has `start` and `properties` (forms.templates_of)."""
    if not _str(scheme, "scheme"):
        raise BadRequest("scheme: the name of a vocabulary scheme is required")
    crystal = _schema_crystal(conn, crystal)
    entries = vocab.entries(conn, scheme, crystal=crystal)
    if templates and scheme == "kind":
        filled = forms.templates_of(conn, crystal=crystal)
        entries = [{**entry, **filled.get(entry["code"], {})} for entry in entries]
    return entries


TAGS_LIMIT = 50


TAG_ORDERS = ("frequent", "recent")


def tag_counts(conn: psycopg.Connection, *, q=None, limit=None, order=None, crystal=None, all=None) -> list[dict]:
    """TagCount[] — теги, которые стоят на текущих ревизиях живых атомов (без отклонённых, выведенных из оборота
    и заменённых при слиянии — их нет на карте и в подсказках), с числом записей: для подсказок в окне записи, в поле
    тегов и в фильтрах. q — начало тега без учёта регистра; crystal — только записи этого кристалла (как карта).
    order: frequent (по умолчанию) — сначала частые, затем по алфавиту; recent — сначала теги последних записей,
    чтобы новый тег был виден сразу. all=true — все теги по имени (раздел «Теги» настроек, tags.rename); q, limit
    и order с ним не передаются. При all=true documents — сколько из них карточек документов, если они есть."""
    whole = _bool(all, "all", default=False)
    if whole and any(v not in (None, "") for v in (q, limit, order)):
        raise BadRequest("all: q, limit and order are not passed with all=true")
    q = _str(q, "q")
    limit = None if whole else _int(limit, "limit", low=1, high=200, default=TAGS_LIMIT)
    order = _enum(order, "order", TAG_ORDERS, default="frequent")
    crystal = _crystal(conn, crystal)
    prefix = unicodedata.normalize("NFC", q.strip().lstrip("#")) if q else ""
    like = prefix.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
    # all crystals: a record and its cloud version count once — the cloud row counts as its own version when that
    # one steps it back (versions.view.shown_as_sql), so a tag on both versions or only on one counts the record once
    from . import visibility
    from .versions import view as versions_view
    count = "count(DISTINCT c.atom_id)" if crystal is not None else f"count(DISTINCT {versions_view.shown_as_sql('r')})"
    cards = f"{count} FILTER (WHERE NOT {records.library_row_sql('r')})" if whole else "0"
    rank = "t" if whole else "max(c.recorded_at) DESC, t" if order == "recent" else f"{count} DESC, t"
    rows = conn.execute(
        f"SELECT t, {count}, {cards} FROM atom r JOIN atom_current c ON c.atom_id = r.id, "
        "jsonb_array_elements_text(coalesce(c.payload->'tags', '[]')) t "
        "WHERE r.status NOT IN ('rejected', 'deprecated', 'superseded') "
        # a call limited to some crystals counts only the records it may read (exposure-r4-4: a hidden own record
        # neither counts nor folds)
        f"AND (%s::uuid IS NULL OR r.crystal = %s::uuid) AND {visibility.sql('r')} "
        f"AND {lang.unicode_lower('t')} LIKE {lang.unicode_lower('%s')} "
        f"GROUP BY t ORDER BY {rank} LIMIT %s", (crystal, crystal, like, limit)).fetchall()
    return [{"tag": t, "count": n, **({"documents": d} if d else {})} for t, n, d in rows]


def tags_rename(conn: psycopg.Connection, source, to, *, agent: str, merge=None) -> dict:
    """TagRenameResult: the tag source renamed to to, or merged into the tag that already has that name, in every
    record of the personal crystals (amemo/tags.py). Only a person."""
    if not isinstance(agent, str) or not agent.startswith("person:"):
        raise Forbidden(f"only a person (person:) renames a tag, not {agent}")
    for name, value in (("from", source), ("to", to)):
        if not isinstance(value, str) or not value:
            raise BadRequest(f"{name}: the tag name is required")
    return tags.rename(conn, source, to, agent=agent, merge=_bool(merge, "merge", default=False))


def record_tidy(conn: psycopg.Connection, ref, n, *, agent: str) -> dict:
    """{ref, revision, changed}: the layout of the text of one record tidied (tags.tidy); n — the revision the person
    saw. Only a person."""
    if not isinstance(agent, str) or not agent.startswith("person:"):
        raise Forbidden(f"only a person (person:) tidies a text, not {agent}")
    seen = _int(n, "n", low=1)
    if seen is None:
        raise BadRequest("n: the number of the revision is required")
    _, record_id = records.resolve(conn, _atm(_str(ref, "ref")))
    revision, changed = tags.tidy(conn, record_id, seen, agent=agent)
    return {"ref": f"atm:{record_id}", "revision": revision, "changed": changed}


SUGGEST_LIMIT = 8


def suggest(conn: psycopg.Connection, *, q=None, target=None, kind=None, limit=None, crystal=None) -> list[dict]:
    """Подсказки при наборе (@объект, [[запись, поле «О чём»): записи, в названии которых есть q — часть слова,
    без учёта регистра; сначала названия, которые с q начинаются, затем недавние. Пустой q — последние изменённые.
    target — устаревший фильтр (до 0.3.0): entity — только виды семьи object. kind — только записи этого вида (@
    ищет людей среди людей, а не среди всех записей). crystal — только записи этого кристалла (связь остаётся в
    одном кристалле). Отклонённые и выведенные из оборота не предлагаются."""
    q = _str(q, "q")
    crystal = _crystal(conn, crystal)
    kinds = _record_kinds(conn, target if target not in (None, "") else None, kind if kind not in (None, "") else None)
    limit = _int(limit, "limit", low=1, high=50, default=SUGGEST_LIMIT)
    text = unicodedata.normalize("NFC", (q or "").strip().lstrip("@#["))
    esc = text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    sql = ("SELECT id, target, kind_or_class, label FROM ("
           "SELECT r.id, 'atom' AS target, r.kind AS kind_or_class, "
           "coalesce(c.payload->'label'->>%(lang)s, c.payload->'label'->>'ru', c.payload->'label'->>'en') AS label, "
           "c.recorded_at AS at FROM atom r JOIN atom_current c ON c.atom_id = r.id "
           f"WHERE r.status NOT IN ('rejected', 'deprecated', 'superseded') AND {visibility.sql('r')} {{only}}"
           "AND (%(kinds)s::text[] IS NULL OR r.kind = ANY(%(kinds)s::text[])) "
           "AND (%(crystal)s::uuid IS NULL OR r.crystal = %(crystal)s::uuid)) x "
           f"WHERE {lang.unicode_lower('label')} LIKE {lang.unicode_lower('%(any)s')} "
           f"ORDER BY {lang.unicode_lower('label')} LIKE {lang.unicode_lower('%(start)s')} DESC, at DESC, id "
           "LIMIT %(limit)s")
    params = {"lang": lang.current() or "ru", "any": f"%{esc}%", "start": f"{esc}%", "kinds": kinds,
              "crystal": crystal}
    rows = conn.execute(sql.replace("{only}", ""), {**params, "limit": limit * FOLD_WIDER}).fetchall()
    # a record and its cloud version are one suggestion (view-r4-suggestions-twice): each row is replaced by the
    # version it is shown as when that one passes the same conditions (text, kind), so a pick names the own record
    # even when every cloud row is newer than every own row (r4v-suggest-only-cloud-rows)
    rows = _shown_rows(conn, rows, lambda only: conn.execute(
        sql.replace("{only}", "AND r.id = ANY(%(only)s::uuid[]) AND c.atom_id = ANY(%(only)s::uuid[]) "),
        {**params, "only": only, "limit": len(only)}
    ).fetchall())[:limit]
    return [{"ref": f"atm:{i}", "target": t, "kind_or_class": k, "label": label or f"atm:{i}"}
            for i, t, k, label in rows]


def _shown_rows(conn: psycopg.Connection, rows: list, read, seen: set | None = None) -> list:
    """rows (first column the record id) with each row replaced by the version it is shown as in «Все кристаллы»
    (versions.view.shown_as) when read(ids) — the same query for those ids — returns that version, i.e. it passes
    the same conditions; else the row stays itself. Order kept, repeats removed by the record shown. seen — the
    records shown already, when one answer is made of several queries (amemo/find.py)."""
    from .versions import view as versions_view
    shown = versions_view.shown_as(conn, [r[0] for r in rows])
    passing = {r[0]: r for r in read(sorted(set(shown.values())))} if shown else {}
    out, seen = [], set() if seen is None else seen
    for row in rows:
        # repeats go by the record a row is shown as: two cloud versions of one record whose own row does not pass
        # are one suggestion (view-r6-suggest-two-cloud-versions-twice)
        key = shown.get(row[0], row[0])
        row = passing.get(key, row)
        if key not in seen:
            seen.add(key)
            out.append(row)
    return out


def templates(conn: psycopg.Connection, *, target=None, crystal=None, library=False) -> list[dict]:
    """TemplateView[] — форма каждого вида атома (amemo/forms.py); target entity (устаревшее) — виды семьи object."""
    from . import visibility
    if library and visibility.current() is not None:
        raise Forbidden("the installed library requires local access")
    return forms.views(conn, target=_enum(target, "target", TARGETS), crystal=_schema_crystal(conn, crystal), library=library)


def template_put(conn: psycopg.Connection, code, draft, *, agent: str) -> dict:
    """TemplateView своего вида после правки по черновику (TemplateDraft); правит только человек (403 forbidden).
    Занятый пакетом из файла код — MineError exists (409), черновик не по проверке — invalid (422 с issues)."""
    _person_only(agent, "edits own kinds")
    code = _str(code, "code")
    if not isinstance(draft, dict):
        raise BadRequest("body: a TemplateDraft object is expected")
    return mine.put(conn, code, draft, agent=agent)


def template_page(conn: psycopg.Connection, code, body, *, agent: str) -> dict:
    """TemplateView of a kind out of the box after the person changed its starting text or their own properties of it
    (amemo/kind_pages.py). An own kind — MineError exists (409), a stale stamp — changed (409)."""
    from . import kind_pages

    _person_only(agent, "changes kinds")
    return kind_pages.put(conn, _str(code, "code"), body, agent=agent)


def template_delete(conn: psycopg.Connection, code, *, agent: str) -> None:
    """Удалить свой вид; есть записи этого вида — MineError in_use (409), своего вида нет — not_found (404)."""
    _person_only(agent, "deletes own kinds")
    mine.delete(conn, _str(code, "code"), agent=agent)


def base(conn: psycopg.Connection, *, crystal=None, owner: str | None = None) -> dict:
    """Base: id и имя базы, загруженные пакеты (последняя версия каждого), счётчики и очередь: review_open — вопросы
    человеку о записях, to_compare — сколько записей Каталисту осталось сравнить с источником (review.lane_sql). Это то
    же число, что «Осталось сравнить» обхода (verify.open_count): без пар повторов, без взятых запуском и, если назван
    человек базы (owner), без кристаллов, в которые он не дал Каталисту писать.
    crystal — счётчики и пункты очереди одного кристалла, и имя — его имя (страница «О кристалле»); без него —
    все кристаллы под именем базы. Документ входит в кристалл, когда на него ссылается или прикрепляет его запись
    кристалла; связь — когда оба её конца в кристалле.
    counts.atoms — итог библиотеки без карточек документов и личных заметок Каталиста.
    Во всей базе версии одной записи считаются один раз."""
    from . import visibility

    crystal = _crystal(conn, crystal)
    row = conn.execute("SELECT value FROM meta WHERE key = 'base_id'").fetchone()
    mine = "(%(c)s::uuid IS NULL OR {}.crystal = %(c)s::uuid)"
    of = "(%(c)s::uuid IS NULL OR EXISTS (SELECT 1 FROM atom x WHERE x.id = {} AND x.crystal = %(c)s::uuid))"
    cited = ("(%(c)s::uuid IS NULL OR EXISTS (SELECT 1 FROM source s JOIN atom_current r ON r.id = s.atom_revision_id "
             "JOIN atom x ON x.id = r.atom_id WHERE s.object_id = o.id AND x.crystal = %(c)s::uuid) "
             "OR EXISTS (SELECT 1 FROM atom_current r JOIN atom x ON x.id = r.atom_id WHERE x.crystal = %(c)s::uuid "
             "AND r.payload->'attachments' @> jsonb_build_array(jsonb_build_object('object', 'obj:' || o.id::text))))")
    writes = None if owner is None else [str(c) for c in rights.of(conn, owner).writable]
    params = {"c": crystal}
    chosen, once, _ = folders.count_conditions(conn, crystal=crystal, scope="library", owner=owner, params=params)
    with conn.cursor(row_factory=dict_row) as cur:
        packs = cur.execute("SELECT DISTINCT ON (name) name, version, digest FROM pack "
                            "ORDER BY name, loaded_at DESC, version DESC").fetchall()
        counts = cur.execute(
            f"SELECT (SELECT count(*) FROM atom a WHERE {visibility.sql('a')} AND {mine.format('a')} "
            f"AND {chosen} AND {once}) AS atoms, "
            f"(SELECT count(*) FROM object o WHERE {visibility.object_sql('o.id')} AND {cited}) AS objects, "
            f"(SELECT count(*) FROM link l WHERE retired_at IS NULL AND {link_review.shown_sql()} "
            f"AND {visibility.edge_sql('l.src_atom', 'l.dst_atom')} "
            f"AND {of.format('l.src_atom')} AND {of.format('l.dst_atom')}) AS links", params).fetchone()
        queue = cur.execute(
            "SELECT count(*) FILTER (WHERE lane = 'person') AS review_open, "
            "count(*) FILTER (WHERE lane = 'catalyst' AND reason <> %(double)s AND free "
            "AND (%(writes)s::uuid[] IS NULL OR crystal = ANY(%(writes)s::uuid[]))) AS to_compare "
            f"FROM (SELECT {review.lane_sql()} AS lane, ri.reason, i.crystal, "
            "ri.state = 'queued' OR ri.claimed_until < now() AS free "
            "FROM review_item ri JOIN atom i ON i.id = ri.record_id WHERE ri.state = ANY(%(open)s) "
            f"AND {visibility.record_sql('ri.record_id')} AND {mine.format('i')}) q",
            {"c": crystal, "open": list(REVIEW_OPEN), "writes": writes, "double": review.DOUBLE}).fetchone()
    name = _base_name(conn)
    if crystal is not None:
        name = conn.execute("SELECT name FROM crystal WHERE id = %s", (crystal,)).fetchone()[0]
    return {"base_id": row[0] if row else None, "name": name, "amem_version": __version__,
            "packs": packs, "counts": counts, **queue}


def base_rename(conn: psycopg.Connection, name, *, agent: str) -> dict:
    """Base после смены имени базы (db.set_base_name); имя меняет только человек, как и структуру папок."""
    if not isinstance(agent, str) or not agent.startswith("person:"):
        raise Forbidden(f"only a person (person:) changes the name of the crystal, not {agent}: everyone who works "
                        f"with the crystal sees the name")
    name = _str(name, "name")
    main = crystals.main_id(conn)
    if main is not None and conn.execute("SELECT 1 FROM crystal WHERE id = %s", (main,)).fetchone() is not None:
        # одно имя у базы и основного кристалла: переименование основного пишет и meta.base_name, и журнал
        try:
            value = crystals.clean_name(name, "crystal name")
        except ValueError as e:
            raise db.BaseNameError(str(e)) from None
        crystals.rename(conn, main, value, agent=agent)
    else:
        db.set_base_name(conn, name)
    return base(conn)


def backup_list(backup_dir: Path) -> list[dict]:
    """Backup[]: готовые копии — дампы (kind dump: имя, время, размер) и снимки (kind snapshot: имя, время; размера
    у папки нет) по времени; пути на диске наружу не отдаются."""
    dumps = [{"name": b["name"], "created_at": b["created_at"], "size": b["size"], "kind": "dump"}
             for b in backup.backups(Path(backup_dir))]
    shots = [{"name": s["name"], "created_at": s["created_at"], "kind": "snapshot"}
             for s in backup.snapshots(Path(backup_dir))]
    return sorted(dumps + shots, key=lambda b: (b["created_at"] or "", b["name"]))


# --- запись: кто вправе ---

def _person_only(agent: str, what: str) -> None:
    """Структуру папок меняет человек; модель раскладывает записи (перенос записи — порядок, а не утверждение)."""
    if not isinstance(agent, str) or not agent.startswith("person:"):
        raise Forbidden(f"only a person (person:) {what}, not {agent}: a model moves records between folders "
                        f"(PATCH /records/{{ref}}/folder, amemo_move)")


# --- папки ---

def _folder_path(value, name: str) -> str:
    """Путь папки из тела или пути запроса: строка без NUL; правила пути проверяет folders.check (422)."""
    if value is None:
        raise BadRequest(f"{name}: a folder path is required")
    return _str(value, name)


def folder_create(conn: psycopg.Connection, path, *, agent: str) -> dict:
    """Folder: новая пустая папка в реестре (с родителями); уже есть — FolderError exists (409)."""
    _person_only(agent, "creates folders")
    made = folders.create(conn, _folder_path(path, "path"), agent=agent)
    return {"path": made["path"], "name": made["name"], "count": 0, "children": []}


def folder_delete(conn: psycopg.Connection, path, *, agent: str) -> None:
    """Удалить пустую папку; с записями или вложенными — FolderError not_empty (409), нет такой — not_found (404)."""
    _person_only(agent, "deletes folders")
    folders.delete(conn, _folder_path(path, "path"))


def folder_rename(conn: psycopg.Connection, path, new_path, *, agent: str) -> dict:
    """FolderRenamed: папка с вложенными и записями — на новый путь; занятый путь — FolderError exists (409)."""
    _person_only(agent, "renames folders")
    old = _folder_path(path, "path")
    if conn.execute("SELECT to_regclass('sync_known')").fetchone()[0] is not None:
        held = conn.execute(
            "SELECT r.name FROM atom a JOIN remote r ON r.crystal = a.crystal WHERE a.folder = %(p)s "
            "OR starts_with(a.folder, %(p)s || '/') LIMIT 1", {"p": folders.check(old)}).fetchone()
        if held is not None:
            # the folders of a cloud crystal are the server's: renaming here would leave its records behind
            raise Conflict(f"the folder {old!r} holds records of the cloud crystal {held[0]!r}: its folders are "
                           "renamed on the server", code="cloud_folder")
    return folders.rename(conn, _folder_path(path, "path"), _folder_path(new_path, "path (the new path)"),
                          agent=agent)


def _cloud_records(conn: psycopg.Connection, record_ids) -> dict:
    """Records of connected crystals among record_ids: id → (remote, known). known — the server has the record
    (sync_known): an action on it goes to the server (sync.forward); an unsent one is written here under
    sync.local_writes, as an edit of an unsent record is (audit cloud-record-actions-local)."""
    if not record_ids or conn.execute("SELECT to_regclass('sync_known')").fetchone()[0] is None:
        return {}
    from . import sync
    rows = conn.execute(
        "SELECT a.id, a.crystal, EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = a.id) FROM atom a "
        "JOIN remote r ON r.crystal = a.crystal WHERE a.id = ANY(%s::uuid[])", (list(record_ids),)).fetchall()
    remotes: dict = {}
    out = {}
    for record_id, crystal, known in rows:
        if crystal not in remotes:
            remotes[crystal] = sync.by_crystal(conn, crystal)
        out[record_id] = (remotes[crystal], known)
    return out


def _cloud_folder_allowed(conn: psycopg.Connection, remote, folder, create: bool = True) -> None:
    """A cloud crystal's folders are the server's: a member files into a folder the crystal has (its records lie
    there, or lay there and the folder is empty now); only an administrator makes new ones
    (access.may_create_folders). create=False — nobody does: the folder is not named by the person now, it is the
    setting «Папка для новых записей», and its name must not appear on the server by itself (read-18
    people-records-2). So only records of this very crystal that a page of the server has brought count
    (sync_known.seq): one that has not come back yet may still stand in the folder of a personal crystal, as
    0.1.0a19 left it, and of the journal of folders only what is later than the publishing."""
    if folder is None or (create and remote.role == "admin"):
        return
    path = folders.check(folder)
    has = conn.execute(
        "SELECT EXISTS (SELECT 1 FROM atom a JOIN sync_known k ON k.ref = a.id AND k.seq IS NOT NULL "
        "WHERE a.crystal = %(c)s AND (a.folder = %(p)s OR starts_with(a.folder, %(p)s || '/'))) "
        "OR EXISTS (SELECT 1 FROM folder_log l JOIN atom a ON a.id = l.record_id AND a.crystal = %(c)s "
        "JOIN sync_known k ON k.ref = a.id AND k.seq IS NOT NULL "
        "WHERE (l.folder_to = %(p)s OR starts_with(l.folder_to, %(p)s || '/')) AND NOT EXISTS (SELECT 1 FROM "
        "crystal_log m WHERE m.atom_id = a.id AND m.action = 'move' AND m.crystal = %(c)s AND m.at >= l.changed_at))",
        {"c": remote.crystal, "p": path}).fetchone()[0]
    if not has:
        raise folders.FolderError(f"no folder {path!r} in the cloud crystal {remote.name!r}: a new folder there is "
                                  "made by its administrator", code="not_found")


def _move_folder(conn: psycopg.Connection, refs: list[str], folder, *, agent: str, may_create: bool,
                 store=None, create: bool = True) -> list[dict]:
    """Move records into folder, split by crystal: records the server knows — on the server (POST /records/move),
    then the copy catches up; unsent records of a connected crystal — here under sync.local_writes; the rest — here.
    Every server call goes first: without a connection nothing changes here. Each answer row says where it went
    (done: server | here)."""
    from . import sync
    resolved = [(ref, records.resolve(conn, ref)[1]) for ref in refs]
    rights.require_records(conn, [rid for _, rid in resolved])
    cloud = _cloud_records(conn, [rid for _, rid in resolved])
    plain = [ref for ref, rid in resolved if rid not in cloud]
    if plain and folder is not None and not (isinstance(agent, str) and agent.startswith("person:") and may_create) \
            and not folders.exists(conn, folder):
        raise folders.FolderError(f"no folder {folders.check(folder)!r}: records move only to existing folders "
                                  f"here, a new one is created by a person who may change the folder structure",
                                  code="not_found")
    by_remote: dict = {}
    for ref, rid in resolved:
        if rid in cloud:
            remote, known = cloud[rid]
            by_remote.setdefault(remote.id, (remote, [], []))[1 if known else 2].append(f"atm:{rid}")
    for remote, _, _ in by_remote.values():
        _cloud_folder_allowed(conn, remote, folder, create)
    done: dict = {}
    for remote, known, _ in by_remote.values():
        if known:
            answer = sync.forward(conn, remote, "POST", "/api/v1/records/move", {"refs": known, "folder": folder},
                                  agent=agent)
            # accepted, but no page has come yet: the folder given before the acceptance would still be sent by
            # sync._send_folders and undo this move on the server
            with sync.applying(conn, remote.crystal):
                conn.execute("UPDATE atom a SET folder = %s WHERE a.id = ANY(%s::uuid[]) AND EXISTS (SELECT 1 FROM "
                             "sync_known k WHERE k.ref = a.id AND k.remote = %s AND k.kind = 'atom' "
                             "AND k.seq IS NULL)", (None if folder is None else folders.check(folder),
                                                    [ref[4:] for ref in known], remote.id))
            _catch_up(conn, remote, store)
            for row in answer.get("moved") or []:
                done[row.get("ref")] = {**row, "done": "server"}
    for remote, _, unsent in by_remote.values():
        if unsent:
            with sync.local_writes(conn, remote):
                for row in folders.move_many(conn, unsent, folder, agent=agent):
                    done[row["ref"]] = {**row, "done": "here"}
    if plain:
        for row in folders.move_many(conn, plain, folder, agent=agent):
            done[row["ref"]] = {**row, "done": "here"}
    out = []
    for ref, rid in dict.fromkeys(resolved):
        key = f"atm:{rid}"
        out.append(done.get(key) or done.get(ref) or {"ref": key, "from": None, "to": folder, "moved": False,
                                                       "done": "server"})
    return out


def record_folder(conn: psycopg.Connection, ref, folder, *, agent: str, may_create: bool = True,
                  store=None) -> dict:
    """RecordSummary записи после переноса в папку folder (None — без папки); ревизии перенос не создаёт.
    Переносить вправе и модель: это порядок одной базы (спецификация 4, разд. 1.1), — но только в уже
    существующую папку: новые папки (move добавляет путь и родителей в реестр) создаёт человек, и только если ему можно
    менять структуру папок (may_create; на сервере команды — администратору, access.may_create_folders).
    Запись облачного кристалла, которую знает сервер, переносит сервер (нужна связь); неотправленная — здесь."""
    ref, folder = _ref(ref), _str(folder, "folder")
    moved = _move_folder(conn, [ref], folder, agent=agent, may_create=may_create, store=store)[0]
    return _summaries(conn, [lookup.summary(conn, moved["ref"], lang=lang.current())])[0]


MOVE_LIMIT = 2000                   # записей в одном переносе списком


def records_folder(conn: psycopg.Connection, refs, folder, *, agent: str, may_create: bool = True,
                   store=None, create: bool = True) -> dict:
    """Перенос списком (выбор в списке записей): все записи refs — в папку folder (None — без папки). Права — как у
    record_folder. Записи облачного кристалла, которые знает сервер, переносит сервер, остальные — одной транзакцией
    здесь. Ответ: moved — по записи {ref, from, to, moved, done: server | here}, count — сколько переехало; from
    нужен отмене: вернуть каждую запись в её прежнюю папку. create=False — в облачном кристалле только в папку, которая
    там есть (_cloud_folder_allowed)."""
    refs, folder = [_ref(r) for r in _chosen(refs)], _str(folder, "folder")
    moved = _move_folder(conn, refs, folder, agent=agent, may_create=may_create, store=store, create=create)
    return {"moved": moved, "count": sum(1 for m in moved if m["moved"])}


def records_away(conn: psycopg.Connection, refs, *, agent: str) -> dict:
    """«Убрать» записи (amemo/away.py): RecordsAway — done и skipped с причиной, каждая запись сама по себе."""
    from . import away
    _merge_person(agent, "puts records away")
    return away.put_away(conn, [_str(r, "refs") or "" for r in _chosen(refs)], agent=agent)


def records_back(conn: psycopg.Connection, refs, *, agent: str, store: ObjectStore | None = None) -> dict:
    """«Вернуть» убранные записи: RecordsAway; объединённая отделяется, как у merge_undo_record. store — файлы: чей
    файл тем временем изменился, та запись сверяется с его новым текстом."""
    from . import away
    _merge_person(agent, "brings records back")
    return away.bring_back(conn, [_str(r, "refs") or "" for r in _chosen(refs)], agent=agent, store=store)


# --- кристаллы ---

def _person_crystals(agent: str, what: str) -> None:
    """Кристаллы меняет только человек (спецификация: все действия — владелец); модель их не создаёт и не вливает."""
    if not isinstance(agent, str) or not agent.startswith("person:"):
        raise Forbidden(f"only a person (person:) {what}, not {agent}")


def crystal_list(conn: psycopg.Connection) -> dict:
    """CrystalList: действующие кристаллы, основной первым; читает любой. У подключённого командного кристалла —
    remote: имя подключения, адрес, роль, синхронизация, состояние связи, неотправленные, отклонённые,
    расхождения (sync.summary); у остальных — null. unread — непрочитанное «Новое» человека этого вызова
    (identity.current: человек службы или участник сервера команды); у подключённого — из кэша последнего обмена
    (remote.news), без сети; неизвестно — null. Агенту — только кристаллы, которые он видит, и у каждого access:
    read | read_write (amemo.rights); человеку этого поля нет. atoms — видимые записи в обороте без карточек
    документов, как в библиотеке. Полное число строк для вливания (atoms_all) доступно только без ограничений."""
    listed = crystals.listing(conn)
    if visibility.current() is not None:                  # an agent: the crystals it sees, and only their open records
        seen = dict(conn.execute(
            f"SELECT a.crystal::text, count(*) FROM atom a WHERE {visibility.sql('a')} "
            f"AND {records.in_use_sql('a')} AND {records.library_row_sql('a')} GROUP BY a.crystal").fetchall())
        listed = [c for c in listed if uuid.UUID(c["id"]) in visibility.current()]
        for c in listed:
            c["atoms"] = seen.get(c["id"], 0)
            c.pop("atoms_all", None)
    from .catalyst import destinations
    owner = identity.current()
    roles = ({str(crystal): purpose for purpose, crystal in destinations.assignments(conn, owner).items()}
             if owner and not team.initialised(conn) else {})
    synced = conn.execute("SELECT to_regclass('sync_known')").fetchone()[0] is not None
    reader = _reader(conn, identity.current())
    for c in listed:
        if c["id"] in roles:
            c["purpose"] = roles[c["id"]]
        c["unread"] = None
        c.update(rights.access(c["id"]))                  # only for an agent: what it may do there
        if synced:
            from . import sync
            c["remote"] = sync.summary(conn, c["id"])
            if c["remote"] is not None:
                from . import about as about_
                # «Кристалл переехал» (net-17): only a statement checked by the remembered id of the owner
                # one bad page of one server must not take the list of every crystal away (read-6 live-moved-6)
                try:
                    with conn.transaction():
                        c["remote"]["moved"] = about_.moved(conn, c["id"])
                except Exception as e:                       # noqa: BLE001 — that crystal shows no move
                    logging.getLogger("amemo.about").warning("the move of %s is not read: %s: %s", c["id"],
                                                             type(e).__name__, e)
                    c["remote"]["moved"] = None
                cached = conn.execute("SELECT news FROM remote WHERE crystal = %s AND sync_state IS DISTINCT FROM "
                                      "'revoked' AND sync_state IS DISTINCT FROM 'detached'", (c["id"],)).fetchone()
                unread = (cached[0] or {}).get("unread") if cached else None
                c["unread"] = unread if isinstance(unread, int) else None
                continue
        if conn.execute("SELECT to_regclass('read_mark')").fetchone()[0] is not None:
            c["unread"] = news.count(conn, uuid.UUID(str(c["id"])), person=reader)
    unfinished = []
    if synced and visibility.current() is None:  # no local crystal to check against the caller's grants
        # подключения, у которых кристалл здесь ещё не заведён (вход удался, первая настройка — нет): видны, чтобы
        # их можно было завершить (POST /remotes/finish), а не висели молча
        unfinished = [{"name": n, "url": u, "crystal_name": cn, "error": err} for n, u, cn, err in conn.execute(
            "SELECT r.name, r.url, r.crystal_name, r.sync_error FROM remote r WHERE r.token <> '' AND (r.crystal IS "
            "NULL OR NOT EXISTS (SELECT 1 FROM crystal c WHERE c.id = r.crystal)) ORDER BY r.name").fetchall()]
    return {"crystals": listed, "unfinished": unfinished}


def _reader(conn: psycopg.Connection, agent: str | None) -> uuid.UUID | None:
    """uid человека, для которого «Новое»: человек агента (модель пишет и читает от имени своего человека)."""
    if not agent:
        return None
    row = conn.execute("SELECT uid FROM person WHERE agent = %s", (agent,)).fetchone()
    return row[0] if row else None


def crystal_news(conn: psycopg.Connection, crystal_id, *, owner: str | None, agent: str, everything=False,
                 topic=None, limit=None) -> dict:
    """News: «Новое» кристалла после отметки человека owner (news.events) — только чтение, отметка не двигается.
    Подключённый командный кристалл — ответ сервера (отметка там, одна на все устройства); нет связи — SyncError
    needs_connection."""
    from . import sync

    crystal = _crystal(conn, crystal_id)
    if crystal is None:
        raise BadRequest("crystal: the UUID of a crystal is required (GET /crystals)")
    everything = _bool(everything, "all", default=False)
    limit = _int(limit, "limit", low=1, high=news.LIMIT_MAX)
    remote = sync.by_crystal(conn, crystal) if conn.execute("SELECT to_regclass('sync_known')").fetchone()[0] \
        else None
    if remote is not None and not remote.sync:
        # kept in brief or disconnected: never asked in the background (spec, rule 7) — the kept news or nothing
        # (far-6)
        row = conn.execute("SELECT news FROM remote WHERE id = %s", (remote.id,)).fetchone()
        kept: dict = row[0] if row and isinstance(row[0], dict) else {}
        return {"crystal": str(crystal), "all": everything, "topic": topic, "unread": kept.get("unread", 0),
                "unread_all": kept.get("unread", 0), "events": kept.get("events") or [],
                "cursor": kept.get("cursor") or "", "mark": None}
    if remote is not None:
        params = {"all": "true" if everything else "false", **({"topic": topic} if topic else {}),
                  **({"limit": limit} if limit is not None else {})}
        try:
            return sync.forward(conn, remote, "GET", f"/api/v1/crystals/{crystal}/news", None, agent=agent,
                                params=params)
        except sync.SyncError as e:
            # без связи — последнее полученное (кэш обмена, remote.news) с пометкой offline: экран «Новое»
            # показывает его и строку «Нет связи»; кэша нет — прежняя ошибка
            cached = conn.execute("SELECT news FROM remote WHERE id = %s", (remote.id,)).fetchone()
            if e.code != "needs_connection" or not cached or not isinstance(cached[0], dict):
                raise
            news_cache = cached[0]
            return {"crystal": str(crystal), "all": False, "topic": None, "unread": news_cache.get("unread", 0),
                    "unread_all": news_cache.get("unread", 0),
                    "events": news_cache.get("events") or [], "cursor": news_cache.get("cursor") or "", "mark": None,
                    "offline": True, "fetched_at": news_cache.get("fetched_at")}
    try:
        return news.events(conn, crystal, person=_reader(conn, owner), everything=everything, topic=topic,
                           limit=limit)
    except news.NewsError as e:
        raise BadRequest(str(e)) from None


def crystal_read(conn: psycopg.Connection, crystal_id, *, owner: str | None, agent: str, up_to=None) -> dict:
    """Отметить «Новое» прочитанным до up_to (cursor ответа news) — только человек: сводка агента и чтение моделью
    отметку не двигают. Подключённый командный кристалл — на сервере (кэш remote.news обновляется сразу)."""
    from . import sync

    _person_crystals(agent, "marks the news as read")
    crystal = _crystal(conn, crystal_id)
    if crystal is None:
        raise BadRequest("crystal: the UUID of a crystal is required (GET /crystals)")
    remote = sync.by_crystal(conn, crystal) if conn.execute("SELECT to_regclass('sync_known')").fetchone()[0] \
        else None
    if remote is not None and not remote.sync:
        return {"crystal": str(crystal), "mark": None}        # nothing is asked of a crystal in brief (far-6)
    if remote is not None:
        result = sync.forward(conn, remote, "POST", f"/api/v1/crystals/{crystal}/read",
                              {} if up_to is None else {"up_to": up_to}, agent=agent)
        sync.refresh_news(conn, remote)
        return result
    person = _reader(conn, owner) or identity.ensure(conn, owner or agent)
    try:
        return news.read(conn, crystal, person=person, up_to=up_to)
    except news.NewsError as e:
        raise BadRequest(str(e)) from None


def crystal_sync(conn: psycopg.Connection, crystal_id, *, agent: str, action, confirm=False, move_to=None,
                 store=None, refs=None, home=True) -> dict:
    """Синхронизация подключённого кристалла: now — обменяться сейчас; enable — включить (копия скачивается);
    disable — выключить и удалить копию (только с confirm; неотправленные — в личный кристалл move_to; home — записи,
    опубликованные из личного кристалла, возвращаются туда со всей историей);
    resend — отправить снова отклонённые записи refs (новой единицей) и обменяться; resend_lost — отправить снова
    ревизии, которых у сервера больше нет (sync.resend_lost); adopt_ontology — после остановки ontology_changed
    взять схему сервера (sync.adopt_ontology)."""
    from . import sync

    if action not in ("now", "enable", "disable", "resend", "resend_lost", "adopt_ontology"):
        raise BadRequest("action: now, enable, disable, resend, resend_lost or adopt_ontology")
    if action == "adopt_ontology":
        _person_crystals(agent, "takes the server's ontology")
        return sync.adopt_ontology(conn, _remote_of(conn, crystal_id).name, store=store)
    if action == "resend":
        _person_crystals(agent, "sends records again")
        _chosen(refs)
        remote = _remote_of(conn, crystal_id)
        for ref in refs:
            sync.resend(conn, remote.name, records.resolve(conn, _ref(ref, "refs"), remote.crystal)[1])
        return sync.exchange(conn, remote.name, store=store)
    if action == "resend_lost":
        _person_crystals(agent, "sends lost revisions again")
        return sync.resend_lost(conn, _remote_of(conn, crystal_id).name, agent=agent, store=store)
    if action != "now":
        _person_crystals(agent, "turns synchronisation on and off")
    remote = _remote_of(conn, crystal_id)
    if action == "enable":
        from . import far
        done = sync.enable(conn, remote.name, store=store)
        far.forget(conn, remote.crystal)                 # read in full: the opened pages of «кратко» are not needed
        return done
    if action == "disable":
        if not isinstance(confirm, bool) or not isinstance(home, bool):
            raise BadRequest("confirm, home: true or false")
        return sync.disable(conn, remote.name, confirm=confirm, move_to=move_to or None, agent=agent, home=home)
    return sync.exchange(conn, remote.name, store=store)


def _remote_of(conn: psycopg.Connection, crystal_id):
    from . import sync

    remote = sync.by_crystal(conn, _crystal(conn, crystal_id))
    if remote is None:                                # another window disconnected it
        raise BadRequest("this crystal is not connected to a team server", code="nothing_connected")
    return remote


def _address_code(url, code) -> tuple[str, str]:
    url, code = _str(url, "url"), _str(code, "code")
    if not url or not url.strip():
        raise BadRequest("url: the address of the team server is required")
    if not code or not code.strip() or len(code) > 512:
        raise BadRequest("code: the invitation code is required")
    return url, code


def remote_preview(conn: psycopg.Connection, *, agent: str, url, code, moved=False) -> dict:
    """«Подключить кристалл», шаг 1: что даст приглашение (remote.preview) — код не тратится. Только человек."""
    from . import remote

    _person_crystals(agent, "connects a cloud crystal")
    url, code = _address_code(url, code)
    if not isinstance(moved, bool):
        raise BadRequest("moved: true or false")
    return remote.preview(conn, url, code, agent=agent, moved=moved)


def remote_connect(conn: psycopg.Connection, *, agent: str, url, code, label=None, moved=False,
                   rebuilt=None, name=None, everywhere=False, member=None, keep=None) -> dict:
    """«Подключить кристалл», шаг 2: принять приглашение (remote.add) под именем label здесь и завести кристалл в
    своей базе (sync.attach). Записи приносит первый обмен — служба начинает его сразу (busy в GET /crystals).
    Кристалл уже подключён — already_connected (409), код при этом не тратится: проверка идёт предпросмотром.

    name — поле «Имя» окна: с ним входят, и оно становится именем Профиля; everywhere — под полем была строка «Имя
    изменится везде.», новое имя уходит и на другие серверы. Сервер ответил другим именем (приглашение устройства
    имени не меняет) — имя из поля уходит первым обменом («Доступ», «Имя»).

    keep — «Хранить целиком» (on: full, off: brief; net-9): brief keeps no copy (remote.sync = false, no first
    exchange); the page of the crystal is read once and the key is presented, as part of this click. None — nobody
    chose (a link of another computer, an accepted request): a crystal kept in brief here stays so, a new one is kept
    in full."""
    from . import crystals, far, identity, remote, sync

    _person_crystals(agent, "connects a cloud crystal")
    if keep not in (None, "full", "brief"):
        raise BadRequest("keep: full or brief")
    url, code = _address_code(url, code)
    if not isinstance(moved, bool):
        raise BadRequest("moved: true or false")
    if rebuilt is not None and not isinstance(rebuilt, bool):
        raise BadRequest("rebuilt: true, false or null")
    if not isinstance(everywhere, bool):
        raise BadRequest("everywhere: true or false")
    if name is not None:
        name = _str(name, "name").strip()
        if not name or len(name) > identity.NAME_MAX:
            raise BadRequest(f"name: 1 to {identity.NAME_MAX} printable characters are required",
                             code="too_long" if name else "bad_request")
        team._plain(name)
    seen = remote.preview(conn, url, code, agent=agent, moved=moved)
    if seen["connected"]:
        raise remote.RemoteError(f"the crystal {seen['crystal']['name']!r} is connected here already",
                                 code="already_connected", status=409)
    kept = conn.execute(f"SELECT 1 FROM remote r WHERE r.crystal::text = %s AND {far.BRIEF}",
                        (str(seen["crystal"]["id"]),)).fetchone() is not None
    keep = keep or ("brief" if kept else "full")
    if keep == "brief" and not kept and seen["detached"] and conn.execute(
            "SELECT EXISTS (SELECT 1 FROM atom WHERE crystal::text = %s)", (str(seen["crystal"]["id"]),)).fetchone()[0]:
        # an old copy with records is here: «кратко» would only clear the flag, and the copy would go stale with its
        # unsent records; connected in full first, «Хранить кратко» asks where they go (far-5). The code is not spent
        raise remote.RemoteError("this crystal has a copy here: connect it in full, then keep it in brief",
                                 code="copy_here", status=409)
    label = crystals.check_name(_str(label, "label").strip()) if label not in (None, "") else seen["label"]
    if not seen["detached"]:
        crystals._free(conn, label)
    # the window showed «Вы там: …» for a device invitation of another id: pressing «Подключить» is the yes — for that
    # uid only (member); a fresh check that names another one is refused before the code is spent
    named = seen["member"].get("uid") if isinstance(seen.get("member"), dict) else None
    try:
        made = remote.add(conn, url, code, agent=agent, previewed=seen, moved=moved, rebuilt=rebuilt,
                          person_name=name, adopt=isinstance(member, str) and member == named)
    except remote.RemoteError as e:
        if e.code == "identity_taken" and e.extra.get("asked") is True:     # net-14: kept here as a request
            from . import asks
            asks.mine_refused(conn, url=url, crystal=seen["crystal"].get("id"), name=seen["crystal"].get("name"),
                              code=code)
        raise
    if keep == "brief":
        # the flags hold the choice from the start: an unfinished connection is never copied by the background (far-5).
        # complete = false tells «кратко» from a connection of 0.1.0a18, whose row got sync = false from the update
        conn.execute("UPDATE remote SET sync = false, complete = false WHERE name = %s", (made["name"],))
    if name is not None:
        if name != identity.show(conn, agent)["name"]:
            identity.rename(conn, agent, name, everywhere=everywhere)
        there = made.get("member_name")
        rid = conn.execute("SELECT id FROM remote WHERE name = %s", (made["name"],)).fetchone()[0]
        identity.server_name(conn, rid, there or name, send=bool(there) and there != name)
    # код потрачен, подключение записано: дальше любая ошибка оставляет его видимо незавершённым (GET /crystals,
    # unfinished), его завершает POST /remotes/finish или фоновый обмен — не молчаливая половина
    try:
        if not seen["detached"]:
            conn.execute("UPDATE remote SET crystal_name = %s WHERE name = %s", (label, made["name"]))
        sync.attach(conn, made["name"], brief=keep == "brief")
    except Exception as e:                                   # noqa: BLE001 — любая: подключение остаётся видимым
        _unfinished(conn, made["name"], e)
    if keep == "brief":
        try:
            crystal_about_fresh(conn, made["crystal"], agent=agent)
        except Exception as e:                               # noqa: BLE001 — the page is read again by «Обновить»
            logging.getLogger("amemo.far").info("the page of %s is not read: %s: %s", made["name"],
                                                type(e).__name__, e)
    return {"name": made["name"], "crystal": {"id": made["crystal"], "name": label}, "role": made["role"],
            "keep": keep}


def remote_key(conn: psycopg.Connection, crystal_id, *, agent: str, url: str | None = None, moved=False) -> dict:
    """«Подключить» у кристалла этой базы без подключения (net-10): вход по ключу по запомненному адресу или
    crystal.mirror. url — только адрес, уже проверенный вызывающим, никогда не адрес из запроса страницы. moved —
    «Перейти» (net-17): адрес берётся из утверждения переезда, проверенного по запомненному id владельца
    (about.moved: со своего сервера или вставленный человеком и подтверждённый утверждением); нет такого — 400
    address_unknown, запроса наружу нет. Отказ сервера оставляет пометку для строки кристалла («Доступ закрыт»,
    «Сервер восстановлен»); у moved — нет: там остаётся код приглашения."""
    from . import about, key_join, remote

    _person_crystals(agent, "connects a cloud crystal")
    if not isinstance(moved, bool):
        raise BadRequest("moved: true or false")
    crystal = _uuid_param(crystal_id, "crystal")
    if moved:
        found = about.moved(conn, crystal)
        if not found:
            raise remote.RemoteError("no checked statement of a new address is here", code="address_unknown",
                                     status=400)
        return _key_connect(conn, found["url"], crystal, agent=agent, moved=True)
    where = remote.base_url(url) if url is not None else key_join.address_of(conn, crystal)
    return _key_connect(conn, where, crystal, agent=agent)


def remotes_key(conn: psycopg.Connection, url, crystal, *, agent: str) -> dict:
    """«Подключить» у кристалла, которого в этой базе ещё нет (net-10): адрес — только из файла ключа или ссылки
    amemo-add:, введённых в последние 10 минут, или из crystal.mirror; другой — 400 address_unknown без запроса
    наружу."""
    from . import key_join

    _person_crystals(agent, "connects a cloud crystal")
    where = key_join.checked_address(conn, url, crystal)
    return _key_connect(conn, where, _uuid_param(crystal, "crystal"), agent=agent)


def _key_connect(conn: psycopg.Connection, url: str, crystal: uuid.UUID, *, agent: str, moved: bool = False) -> dict:
    from . import far, key_join, remote, sync

    # «Перейти» and «Подключить» by key change the address or the token, not the choice «Хранить кратко» (net-9): no
    # copy starts by itself
    brief = conn.execute(f"SELECT 1 FROM remote r WHERE r.crystal = %s AND {far.BRIEF}",
                         (crystal,)).fetchone() is not None
    try:
        made = key_join.connect(conn, url, crystal, agent=agent, moved=moved, brief=brief)
    except remote.RemoteError as e:
        if e.code in ("restored", "key_refused") and not moved:
            key_join.note(conn, crystal, "restored" if e.code == "restored" else "closed")
        raise
    try:
        if conn.execute("SELECT base IS NULL FROM remote WHERE name = %s", (made["name"],)).fetchone()[0]:
            # a crystal new here takes a free name, as «Подключить кристалл» does
            conn.execute("UPDATE remote SET crystal_name = %s WHERE name = %s",
                         (remote.free_label(conn, made.get("crystal_name") or made["name"]), made["name"]))
        sync.attach(conn, made["name"], brief=brief)
    except Exception as e:                                   # noqa: BLE001 — подключение остаётся видимым
        _unfinished(conn, made["name"], e)
    return {"name": made["name"], "crystal": {"id": made["crystal"], "name": made.get("crystal_name")},
            "role": made["role"], "keep": "brief" if brief else "full"}


def _unfinished(conn: psycopg.Connection, name: str, e: Exception):
    """Подключение записано, кристалл здесь не заведён: состояние conflict с причиной, отказ connect_unfinished."""
    from . import remote, sync

    if not conn.autocommit:
        conn.rollback()
    reason = str(e) if isinstance(e, (sync.SyncError, remote.RemoteError)) else type(e).__name__
    row = conn.execute("SELECT id FROM remote WHERE name = %s", (name,)).fetchone()
    if row is not None:
        sync.set_state(conn, row[0], "conflict", f"the connection is not finished: {reason}")
    if getattr(e, "code", None) == "server_old":
        raise remote.RemoteError(f"{reason}. The connection is kept and shown as unfinished: finish it after the "
                                 "update, nothing was sent", code="server_old", status=409) from e
    raise remote.RemoteError(f"the server accepted the invitation, but the crystal is not set up here yet ({reason}). "
                             "The connection is kept and shown as unfinished: finish it, nothing was sent",
                             code="connect_unfinished", status=409) from e


def remote_finish(conn: psycopg.Connection, name, *, agent: str) -> dict:
    """Завершить незавершённое подключение (кристалл здесь не заведён): тот же sync.attach, без кода приглашения."""
    from . import sync

    _person_crystals(agent, "connects a cloud crystal")
    name = _str(name, "name")
    remote_ = sync.get(conn, name or "")
    if remote_.base is not None and conn.execute("SELECT 1 FROM crystal WHERE id = %s",
                                                 (remote_.crystal,)).fetchone():
        return {"name": name, "crystal": {"id": str(remote_.crystal), "name": _crystal_name(conn, remote_.crystal)},
                "keep": "full" if remote_.sync else "brief"}
    # chosen in the window, held by the flags (far-5); a connection made by 0.1.0a18 never chose and is kept in full
    chosen = conn.execute("SELECT NOT sync AND NOT complete FROM remote WHERE id = %s", (remote_.id,)).fetchone()[0]
    keep = "brief" if chosen else "full"
    try:
        crystal = sync.attach(conn, name, brief=keep == "brief")
    except Exception as e:                                   # noqa: BLE001 — то же: остаётся видимо незавершённым
        _unfinished(conn, name, e)
    return {"name": name, "crystal": {"id": str(crystal), "name": _crystal_name(conn, crystal)}, "keep": keep}


def _crystal_name(conn, crystal_id) -> str:
    row = conn.execute("SELECT name FROM crystal WHERE id = %s", (crystal_id,)).fetchone()
    return row[0] if row else ""


def remote_disconnect(conn: psycopg.Connection, crystal_id, *, agent: str) -> dict:
    """Отключить командный кристалл (remote.remove): токен этого устройства отзывается на сервере; копия, если есть,
    остаётся и читается (detached) — ничего не удаляется. Только человек."""
    from . import remote

    from . import far
    _person_crystals(agent, "disconnects a cloud crystal")
    gone = _remote_of(conn, crystal_id)
    out = remote.remove(conn, gone.name)
    far.forget(conn, gone.crystal)                       # страницы для чтения; сами записи остаются на сервере
    return out


def crystal_sync_plan(conn: psycopg.Connection, crystal_id, *, action) -> dict:
    """Что сделает выключение синхронизации или отключение — для окна подтверждения (sync.plan), без изменений."""
    from . import sync

    return sync.plan(conn, _remote_of(conn, crystal_id).name, _str(action, "action") or "")


def crystal_sync_records(conn: psycopg.Connection, crystal_id) -> dict:
    """Записи подключённого кристалла не в обычном состоянии (sync.record_states)."""
    from . import sync

    return {"records": sync.record_states(conn, _remote_of(conn, crystal_id).crystal)}


def crystal_publish_preview(conn: psycopg.Connection, crystal_id, *, refs, files=None) -> dict:
    """Что тянет за собой публикация (sync.publish_preview), без изменений. files — галочки «Отправить»
    (lit-31): {отпечаток: да или нет}."""
    from . import sync

    _chosen(refs)
    _files_choice(files)
    return sync.publish_preview(conn, _remote_of(conn, crystal_id).name, [_ref(r, "refs") for r in refs],
                                files=files)


def crystal_take_back(conn: psycopg.Connection, crystal_id, digest: str, *, store: ObjectStore | None = None) -> dict:
    """«Забрать файл» (sync.take_back): байты уходят с сервера облачного кристалла."""
    from . import sync
    return sync.take_back(conn, _remote_of(conn, crystal_id).name, digest, store=store)


def _files_choice(files) -> None:
    if files is not None and (not isinstance(files, dict) or not all(
            isinstance(k, str) and isinstance(v, bool) for k, v in files.items())):
        raise BadRequest("files: {sha256:<64 hex>: true or false}")


TEAM_PATHS_BASE = {("GET", "members"), ("PATCH", "members/"), ("DELETE", "members/"), ("GET", "invitations"),
              ("POST", "invitations"), ("DELETE", "invitations/"), ("GET", "tokens"), ("DELETE", "tokens/"),
              ("GET", "log"), ("GET", "authors"), ("PUT", "me")}
# «Токены» и «Кто приглашает» (net-3): токен для AI, отзыв списком, настройка «Приглашают»
TEAM_INVITE_PATHS = {("POST", "tokens"), ("POST", "tokens/revoke"), ("GET", "settings"), ("PUT", "settings")}
TEAM_NAMED = {"tokens/revoke"}                   # пути с именем, а не UUID, во второй части
# «Новые id» (net-6): администратор принимает и отклоняет id участников
TEAM_KEY_PATHS = {("GET", "ids"), ("POST", "ids/")}
# «Люди» (net-12): администратор убирает визитку с сервера и закрывает id, открывает снова; хвост — id из 43 знаков
TEAM_PEOPLE_PATHS = {("DELETE", "people/"), ("PUT", "people/"), ("GET", "people"), ("PUT", "people")}
TEAM_ASK_PATHS = {("GET", "asks"), ("POST", "asks/")}                 # «Заявки» (net-14)
TEAM_ADMIT_PATHS = {("POST", "admit")}                                 # «Впустить» после копии (net-10)
TEAM_PATHS = TEAM_PATHS_BASE | TEAM_INVITE_PATHS | TEAM_KEY_PATHS | TEAM_PEOPLE_PATHS | TEAM_ASK_PATHS | \
    TEAM_ADMIT_PATHS


def remote_team(conn: psycopg.Connection, crystal_id, *, agent: str, method: str, path: str, body=None,
                query: dict | None = None):
    """Раздел «Команда» подключённого кристалла в своём amemo: запрос к /api/v1/team/<path> сервера токеном этого
    устройства (sync.forward). Права решает сервер по своей таблице ролей; здесь — только человек и только пути
    раздела «Команда». Ответ сервера возвращается как есть."""
    from urllib.parse import quote, urlencode

    from . import sync

    _person_crystals(agent, "manages a team")
    head, _, tail = path.partition("/")
    named = path in TEAM_NAMED and (method, path) in TEAM_PATHS
    if not named and (method, head + ("/" if tail else "")) not in TEAM_PATHS:
        raise BadRequest(f"{method} team/{path}: not a team route")
    if tail and head == "people":
        from . import people
        if not people.ID.match(tail):
            raise BadRequest(f"{method} team/{path}: the id must be 43 characters")
    elif tail and not named:
        # участник, приглашение и токен называются UUID: «.», «..» и всё прочее сюда не попадает
        try:
            tail = str(uuid.UUID(tail))
        except ValueError:
            raise BadRequest(f"{method} team/{path}: the id must be a UUID") from None
    remote = _remote_of(conn, crystal_id)
    target = f"/api/v1/team/{head}" + (f"/{quote(tail, safe='')}" if tail else "")
    query = {k: v for k, v in (query or {}).items() if k in ("all", "limit", "before", "chain")
             and v not in (None, "")}
    if query:
        target += "?" + urlencode(query)
    if not remote.sync:
        from . import far
        far.bring(conn, remote)                 # «кратко»: what waits for this server goes before the request
    try:
        return sync.forward(conn, remote, method, target, body, agent=agent)
    except sync.SyncError as e:
        if e.status == 401:
            # отказ во входе на сервере — отозванный токен этого устройства, а не вход в свою службу: 401 здесь
            # просил бы войти в свой amemo. Состояние подключения — revoked сразу, не со следующим обменом
            sync.set_state(conn, remote.id, "revoked", "the team server refused the token of this device")
            raise sync.SyncError(f"the team server refused the token of this device: {e}", state="revoked",
                                 code="access_revoked", status=409) from None
        raise


ABOUT_PATHS = {("PUT", "about"), ("GET", "about/links"), ("POST", "about/links"), ("DELETE", "about/links/"),
               ("PUT", "about/owner"), ("PUT", "about/moved"), ("POST", "neighbours"), ("DELETE", "neighbours/")}


def crystal_about_forward(conn: psycopg.Connection, crystal_id, *, agent: str, method: str, path: str, body=None,
                          keep: bool = False):
    """An administrator's change of the page of a connected crystal (net-8): the same path of its server, with the
    token of this computer; the server decides the rights. A changed page is kept here at once. keep — «Оставить»
    when a link with waiting requests closes (net-14): its requests stay."""
    from . import about, sync

    _person_crystals(agent, "changes the page of a crystal")
    head, tail = path, ""
    for named in ("about/links/", "neighbours/"):
        if path.startswith(named):
            head, tail = named[:-1], path[len(named):]
    if (method, f"{head}/" if tail else head) not in ABOUT_PATHS:
        raise BadRequest(f"{method} {path}: not a route of the crystal page")
    if tail:
        try:
            tail = str(uuid.UUID(tail))
        except ValueError:
            raise BadRequest(f"{method} {path}: the id must be a UUID") from None
    remote = _remote_of(conn, crystal_id)
    target = f"/api/v1/{head}" + (f"/{tail}" if tail else "")
    if keep and method == "DELETE" and head == "about/links":
        target += "?keep=1"
    if not remote.sync:
        from . import far
        far.bring(conn, remote)                 # «кратко»: what waits for this server goes before the request
    out = sync.forward(conn, remote, method, target, body, agent=agent)
    if method == "PUT" and isinstance(out, dict) and "hash" in out:
        about.store(conn, remote.crystal, out)
        return {**about.kept(conn, remote.crystal), "kept": False}
    return out


def crystal_owner_to(conn: psycopg.Connection, crystal_id, uid, *, agent: str) -> dict:
    """«Назначить владельцем»: {to} — the id the change is signed for, the one this amemo already knows
    (about.owner_to); None — the change goes without a signature, as before. With new — the id of this person came
    from the server in place of a known one and is not proven here: nothing is signed for it, and the window says so.
    The server's list names another id than the one known here: 409 changed. An older server names none and keeps no
    signed changes: None."""
    from . import about

    _person_crystals(agent, "changes the owner of a crystal")
    to, new = about.owner_to(conn, crystal_id, uid)
    if to is None and new is None:
        return {"to": None}
    listed = remote_team(conn, crystal_id, agent=agent, method="GET", path="members")
    row = next((m for m in listed.get("members") or [] if m.get("uid") == str(uid)), {})
    if "id" not in row:
        return {"to": None}
    if row["id"] != (to or new):
        raise about.AboutError("the server names another id of this person", code="changed", status=409)
    return {"to": to} if to else {"to": None, "new": new}


def crystal_owner_sign(conn: psycopg.Connection, crystal_id, uid, *, agent: str, to, secret: bytes) -> dict:
    """The change of the owner signed with the private key of this amemo (about.owner_step), or the signature of a
    change made before without one. to — the id the person saw before the press: when it is not the one known here
    any more, nothing is signed."""
    from . import about

    crystal_about_fresh(conn, crystal_id, agent=agent)     # the last steps and the last statement the server has
    if to is None or crystal_owner_to(conn, crystal_id, uid, agent=agent)["to"] != to:
        raise about.AboutError("the id of the new owner is not the one shown", code="changed", status=409)
    step = about.owner_step(conn, crystal_id, to, secret)
    return crystal_about_forward(conn, crystal_id, agent=agent, method="PUT", path="about/owner",
                                 body={"uid": str(uid), "handover": step})


def crystal_about_fresh(conn: psycopg.Connection, crystal_id, *, agent: str) -> dict:
    """«Обновить»: the page of a connected crystal from its server, kept in remote.about. A server without about —
    the page built from the copy; no connection — the kept page with no_connection."""
    from . import about, sync

    _person_crystals(agent, "reads the page of a crystal")
    remote = _remote_of(conn, crystal_id)
    here = about.kept(conn, remote.crystal)
    brief = here["brief"]
    if brief:
        from . import far
        far.bring(conn, remote, now=True)       # the key and what waits there go with this press (keys-access-2)

    def failed(e: sync.SyncError) -> dict:
        if e.status in (401, 403) or e.state == "revoked":
            return {**here, "closed": True}
        return {**here, "no_connection": True}
    if brief and conn.execute("SELECT 1 FROM meta WHERE key = %s",
                              (f"versions_features:{remote.crystal}",)).fetchone() is None:
        # kept in brief, no exchange ever read the state of the server: this click reads it once (far-0)
        try:
            state = sync.server_state(sync.transport_for(conn, remote.name))
        except sync.SyncError as e:
            if e.code != "server_old":
                return failed(e)
            state = {}
        sync.remember_features(conn, remote.crystal, state)
    if not sync.server_has(conn, remote.crystal, "about"):
        if not brief:
            return here
        # a server without about: the topics of a crystal in brief are the frequent tags of the server
        try:
            tags = sync.forward(conn, remote, "GET", "/api/v1/tags", None, agent=agent,
                                params={"limit": about.TOPICS_MAX})
        except sync.SyncError as e:
            return failed(e)
        topics = [{"name": t["tag"], "tag": t["tag"], "n": t.get("count")} for t in tags or []
                  if isinstance(t, dict) and isinstance(t.get("tag"), str)][:about.TOPICS_MAX]
        return {**here, "topics": topics, "kept": False}
    try:
        page = sync.forward(conn, remote, "GET", "/api/v1/about", None, agent=agent)
    except sync.SyncError as e:
        return failed(e)
    about.store(conn, remote.crystal, page)
    return {**about.kept(conn, remote.crystal), "kept": False}


def _about_link(link) -> tuple[str, str]:
    """https://<address>/about#<code> → (the address, the code)."""
    from urllib.parse import urlsplit
    if not isinstance(link, str) or len(link) > 400 or "#" not in link:
        raise BadRequest("link: https://<address>/about#<code> is required", code="bad_link")
    url, code = link.split("#", 1)
    parts = urlsplit(url)
    if parts.scheme != "https" or not parts.netloc or parts.path.rstrip("/") not in ("/about", ""):
        raise BadRequest("link: https://<address>/about#<code> is required", code="bad_link")
    return f"https://{parts.netloc}", code


def about_look(link) -> dict:
    """The page behind a pasted crystal link, read through remote.outside(): https only, no token, small answers."""
    from . import remote as remote_
    base, code = _about_link(link)
    page = remote_.outside("POST", f"{base}/api/v1/about/look", {"link": code})
    if not isinstance(page, dict):
        raise BadRequest("the server did not answer with a page", code="bad_answer")
    return {**page, "url": base, "link": link}


def about_neighbour_look(conn: psycopg.Connection, crystal_id, neighbour_id, *, agent: str) -> dict:
    """The page of a neighbour as a person with its link sees it: the neighbour's own server is asked directly; the
    server that introduced it is asked only for the list of neighbours. Nothing is kept."""
    _person_crystals(agent, "looks at a neighbour")
    stored = conn.execute("SELECT r.about FROM remote r WHERE r.crystal = %s", (uuid.UUID(str(crystal_id)),)).fetchone()
    for n in ((stored or [None])[0] or {}).get("neighbours") or []:
        if n.get("id") == str(neighbour_id):
            return about_look(n["link"] if "#" in n["link"] else f"{n['url']}/about#{n['link']}")
    raise Missing("no such neighbour on the kept page: refresh the page first")


def crystal_publish(conn: psycopg.Connection, crystal_id, *, agent: str, refs, with_links=False,
                    digest=None, store: ObjectStore | None = None, mark=True, files=None) -> dict:
    """Опубликовать личные записи в подключённый командный кристалл (sync.publish): только человек — агент не
    публикует сам, а показывает список и спрашивает. digest предпросмотра обязателен."""
    from . import sync

    _person_crystals(agent, "publishes records into a cloud crystal")
    _chosen(refs)
    if not isinstance(with_links, bool):
        raise BadRequest("with_links: true or false")
    if digest is not None and not isinstance(digest, str):
        raise BadRequest("digest: the digest of the publish preview (a string)")
    if not isinstance(mark, bool):
        raise BadRequest("mark: true or false")
    _files_choice(files)
    # a missing digest is refused by sync.publish (409 version_moved): the click carries what the person saw
    remote = _remote_of(conn, crystal_id)
    return sync.publish(conn, remote.name, [_ref(r, "refs") for r in refs], with_links=with_links, agent=agent,
                        digest=digest, store=store, mark=mark, files=files)


# ключ уникален в кристалле: у копии свой (спецификация синхронизации, «Ключ записи»); confidence заполняет только
# модель — у записи человека её нет (C6)
COPY_DROPS = ("key", "confidence")
COPY_FALLBACK_KIND = "note"     # вид копии, когда вид оригинала требует связи, которой у копии быть не может (C7)


def _copy_body(conn: psycopg.Connection, payload: dict, target: uuid.UUID) -> tuple[dict, str | None]:
    """Тело личной копии и вид, на который пришлось заменить вид оригинала (или None). Убирается то, что проверка
    у новой записи человека отклоняет: ключ, confidence модели (C6), поля происхождения импорта (C9; «выведено из»
    и так называет оригинал). Вида нет в онтологии личного кристалла — Conflict copy_kind_missing одной фразой (M4).
    Вид требует связи, которую копия не несёт (отклонение: «было» — запись облачного кристалла, а связь между
    кристаллами отклонению нельзя) — копия становится заметкой (C7)."""
    from .check.level1 import Report, _Level1

    body = {k: v for k, v in payload.items() if k not in COPY_DROPS}
    provenance = body.get("provenance")
    if isinstance(provenance, dict):
        kept = {k: v for k, v in provenance.items() if k not in authorship.ORIGIN_FIELDS}
        if kept:
            body["provenance"] = kept
        else:
            body.pop("provenance")
    kind = body.get("kind")
    run = _Level1(conn, Report(), None, target)
    if kind not in run.vocab["kind"]:
        name = crystals.get(conn, target)["name"]
        raise Conflict(f"the crystal «{name}» has no kind {kind!r}: add this kind there to copy the record",
                       code="copy_kind_missing")
    needs = [req for req in run.rules("atom", kind).required_links
             if (req.get("severity") or "violation") == "violation"
             and not (req["rel"] in run.via and body.get(run.via[req["rel"]]))]
    if any(req["rel"] != "derived_from" for req in needs):     # «выведено из» копия несёт всегда
        body["kind"] = COPY_FALLBACK_KIND
        # заметке нужны пояснение «простыми словами» и источник или основание, которых у вида оригинала могло не
        # быть (у отклонения нет ни источника, ни основания): пояснение — название (description — часть текста,
        # страница покажет его под body), основание — слово человека, сделавшего копию; оригинал назван в «выведено из»
        if not body.get("summary_plain"):
            body["summary_plain"] = body.get("label")
        if not body.get("sources") and not body.get("basis"):
            body["basis"] = "author"
        return body, COPY_FALLBACK_KIND
    return body, None


def personal_copy(conn: psycopg.Connection, store: ObjectStore, docs: Path | None, ref, *, agent: str,
                  crystal=None) -> dict:
    """Личная копия записи облачного кристалла (G16; спецификация 2026-12-14-amemo-crystal-sync-design, «Вернуть запись
    из командного кристалла в личный нельзя … Можно сделать личную копию»): новая запись в личном кристалле (crystal;
    по умолчанию основной) с тем же текстом и ссылкой «выведено из» на исходную; связь из личной записи на командную
    хранится только у себя. Повтор возвращает уже сделанную копию (created: false). Только человек."""
    from . import sync

    _person_crystals(agent, "makes a personal copy")
    _, origin = records.resolve(conn, _ref(ref, "ref"))
    home = conn.execute("SELECT a.crystal, c.payload, a.status FROM atom a JOIN atom_current c ON c.atom_id = a.id "
                        "WHERE a.id = %s", (origin,)).fetchone()
    if home is None:
        raise Missing(f"no record atm:{origin}")
    if home[2] not in duplicates.LIVE:
        # отклонённую, устаревшую или заменённую запись не копируют: копия вернула бы её текст в поиск (C8)
        raise Conflict(f"atm:{origin} is {home[2]}: only a live record is copied", code="copy_not_live")
    if sync.by_crystal(conn, home[0]) is None:
        raise Conflict("only a record of a cloud crystal is copied: this one is already personal",
                       code="not_cloud")
    target = _crystal(conn, crystal) or crystals.main_id(conn)
    if target is None or sync.by_crystal(conn, target) is not None:
        raise Conflict("a personal copy goes into a personal crystal, not a cloud one", code="cloud_target")
    crystals.require_active(conn, target)
    if conn.execute("SELECT 1 FROM catalyst_destination WHERE crystal = %s AND purpose = 'catalyst'",
                    (target,)).fetchone():
        # в кристалл памяти Каталиста записи пишет только его действие памяти, как и при POST /submit (M3)
        raise Conflict("a personal copy does not go into the Catalyst memory crystal: choose another crystal",
                       code="cloud_target")
    source = f"atm:{origin}"
    payload, fallback = _copy_body(conn, home[1], target)
    verified = home[2] == "verified"
    with conn.transaction():
        # одна копия на оригинал и кристалл: два одновременных запроса не делают двух копий (M18)
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 17))", (f"{source} {target}",))
        # копию узнают по пакету, которым её записали («personal copy of atm:…»), а не по названию: переименованная
        # копия остаётся той же, своя заметка с тем же названием копией не считается (M2)
        found = conn.execute("SELECT a.id, a.status FROM atom a JOIN atom_revision r ON r.atom_id = a.id AND r.n = 1 "
                             "JOIN changeset cs ON cs.id = r.changeset_id WHERE a.crystal = %s AND a.status = ANY(%s) "
                             "AND cs.reason = %s ORDER BY a.id LIMIT 1",
                             (target, list(duplicates.LIVE), f"personal copy of {source}")).fetchone()
        if found:
            return {"ref": f"atm:{found[0]}", "origin": source, "crystal": str(target), "created": False,
                    "kind": payload["kind"], "kind_changed": fallback is not None, "status": found[1]}
        payload["derived_from"] = [source] + [r for r in payload.get("derived_from") or [] if r != source]
        # копия не повышает статус: непроверенная запись облака сразу пишется записью на проверке, с пунктом
        # очереди в той же транзакции (C8, M18); проверенная остаётся проверенной. Автор оригинала виден по
        # «выведено из». Цитаты сверил сервер: здесь несовпадение — только предупреждение (M19)
        _files_arrived(conn, store, source, payload)
        rejected = None
        try:
            done = submit(conn, store, docs, agent=agent, proposals=[{"target": "atom", "payload": payload}],
                          crystal=str(target), reason=f"personal copy of {source}",
                          person_status="verified" if verified else "needs_review", quotes="soft")
        except CheckRejected as e:
            rejected = e                     # отклонённый пакет остаётся в журнале, как у обычной записи
        except StoreError as e:
            raise Conflict(f"the file cited by {source} is not on this device yet: wait for the exchange with the "
                           f"server and copy again ({e})", code="copy_file_missing") from None
        else:
            made = done["records"][0]["ref"]
            if not verified:
                review.enqueue(conn, made, "audit", agent=agent, made="copy",
                               note=f"A personal copy of {source}: the original is {home[2]}, not verified")
    if rejected is not None:
        raise rejected
    return {"ref": made, "origin": source, "crystal": str(target), "created": True,
            "kind": payload["kind"], "kind_changed": fallback is not None,
            "status": "verified" if verified else "needs_review"}


def _files_arrived(conn, store: ObjectStore, source: str, payload: dict) -> None:
    """Файл, который обмен ещё должен принести (объект пришёл с сервера), без копии и без прочитанного текста —
    копия ждёт обмена, как в 0.1.0a18 (рецензия lost-12, readers-13). Прочитанный текст — и без файла можно. Файл,
    которого обмен не принесёт (документ источника, lit-31; файл без байтов на сервере, lit-29), не ждут: цитата
    получает вердикт «нет файла» (copies-files-2)."""
    from . import sync
    for src in payload.get("sources") or []:
        ref, n = src.get("object"), src.get("object_version")
        if not isinstance(ref, str) or not ref.startswith("obj:") or not isinstance(n, int):
            continue
        oid = objects.object_uuid(ref)
        if not sync.brings(conn, oid, n):
            continue
        row = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s", (oid, n)).fetchone()
        if conn.execute("SELECT 1 FROM object_text WHERE digest = %s LIMIT 1", (row[0],)).fetchone() is not None:
            continue
        if objects.file_state(conn, store, oid, n) == "not_found":
            raise Conflict(f"the file cited by {source} is not on this device yet: wait for the exchange with the "
                           "server and copy again", code="copy_file_missing")


def crystal_kinds(conn: psycopg.Connection, crystal_id, *, counts=False) -> dict:
    """KindsList кристалла: разрешённые и личные виды (team_kinds.view). У подключённой копии — список, пришедший с
    синхронизацией. Права — у маршрута (на сервере команды — администратор)."""
    from . import team_kinds

    crystal = _crystal(conn, crystal_id)
    if crystal is None:
        raise BadRequest("crystal: the UUID of a crystal is required (GET /crystals)")
    return team_kinds.view(conn, crystal, counts=_bool(counts, "counts", default=False))


def crystal_kinds_set(conn: psycopg.Connection, crystal_id, *, allowed, personal=None, agent: str,
                      changed_at=None, versioned: bool = False) -> dict:
    """Задать разрешённые и личные виды кристалла (только человек; на сервере команды — администратор, его таблица
    прав). У подключённой копии список меняет сервер: запрос уходит туда от владельца токена, копия берёт ответ сразу
    (обмен принесёт то же). personal всегда содержит личные виды по умолчанию."""
    from . import sync, team_kinds

    _person_crystals(agent, "chooses the kinds of a crystal")
    crystal = _crystal(conn, crystal_id)
    if crystal is None:
        raise BadRequest("crystal: the UUID of a crystal is required (GET /crystals)")
    crystals.require_active(conn, crystal)
    remote = sync.by_crystal(conn, crystal) if conn.execute("SELECT to_regclass('sync_known')").fetchone()[0] \
        else None
    if remote is not None:
        if versioned and not changed_at and team_kinds.view(conn, crystal)["changed_at"] is None:
            # копия ещё не знает версии сервера (после обновления не было обмена) или у сервера списка нет: версию —
            # с сервера, если человек видел тот же список (ревью PR 204, P3-a)
            state = sync.forward(conn, remote, "GET", "/api/v1/sync/state", None, agent=agent,
                                 params={"features": ",".join(sync.CLIENT_FEATURES)})
            changed_at = team_kinds.adopt_version(conn, crystal, state.get("kinds") if isinstance(state, dict)
                                                  else None)
        body = {"allowed": allowed, **({"personal": personal} if personal is not None else {}),
                **({"changed_at": changed_at} if versioned else {})}
        result = sync.forward(conn, remote, "PUT", f"/api/v1/crystals/{crystal}/kinds", body, agent=agent)
        team_kinds.from_state(conn, crystal, result)
        return team_kinds.view(conn, crystal)
    try:
        return team_kinds.store(conn, crystal, allowed, personal, agent=agent,
                                **({"changed_at": changed_at} if versioned else {}))
    except team_kinds.KindsError as e:
        raise BadRequest(str(e)) from None
    except team_kinds.KindsChanged as e:
        raise Conflict(str(e), code=e.code) from None


def crystal_create(conn: psycopg.Connection, name, *, agent: str) -> dict:
    """Crystal: новый кристалл; имя занято — CrystalError exists (409)."""
    _person_crystals(agent, "creates crystals")
    if not isinstance(name, str):
        raise BadRequest("name: the name of the crystal is required")
    return crystals.create(conn, name, agent=agent)


def crystal_rename(conn: psycopg.Connection, crystal_id, name, *, agent: str) -> dict:
    """Crystal после переименования (и основного); влитый — CrystalError retired (409)."""
    _person_crystals(agent, "renames crystals")
    if not isinstance(name, str):
        raise BadRequest("name: the new name of the crystal is required")
    return crystals.rename(conn, crystal_id, name, agent=agent)


def crystal_move(conn: psycopg.Connection, crystal_id, refs, *, agent: str) -> dict:
    """CrystalMoved: записи refs — в кристалл одной транзакцией; moved — по записи {ref, from, to, moved}, count —
    сколько переехало."""
    _person_crystals(agent, "moves records between crystals")
    refs = [_ref(r, "refs") for r in _chosen(refs)]
    target = _crystal(conn, crystal_id)
    cloud = _cloud_records(conn, [records.resolve(conn, r)[1] for r in refs])
    if cloud or (target is not None and conn.execute("SELECT to_regclass('sync_known')").fetchone()[0] is not None
                 and conn.execute("SELECT 1 FROM remote WHERE crystal = %s", (target,)).fetchone()):
        from . import sync
        if sync.by_crystal(conn, target) is not None:
            raise Conflict("a record goes into a cloud crystal by publishing, not by moving", code="publish_instead")
        known = [f"atm:{rid}" for rid, (_, k) in cloud.items() if k]
        if known:
            raise Conflict(f"{known[0]} is on the server already: make a personal copy of it instead",
                           code="cloud_known")
        # records the server never accepted (unsent, refused, or left after access was revoked) are the person's own
        # text: taking them out is always possible (audit move-out-of-cloud-rejected; the guard's own promise)
        with sync.local_writes(conn):
            moved = crystals.move(conn, target, refs, agent=agent)
            sync.withdraw(conn, moved)
        return {"moved": moved, "count": sum(1 for m in moved if m["moved"])}
    moved = crystals.move(conn, crystal_id, refs, agent=agent)
    return {"moved": moved, "count": sum(1 for m in moved if m["moved"])}


def crystal_merge(conn: psycopg.Connection, crystal_id, into, *, agent: str) -> dict:
    """CrystalMerged: все записи кристалла — в into, сам он закрыт; основной — CrystalError main (409)."""
    _person_crystals(agent, "merges crystals")
    if not isinstance(into, str):
        raise BadRequest("into: the id of the crystal to merge into is required")
    return crystals.merge(conn, crystal_id, into, agent=agent)


# --- дубликаты и объединение (спецификация 2026-12-15-amemo-duplicates-design) ---

CANDIDATES_MAX = 10                 # похожих записей под полем записи, не больше


def _merge_person(agent: str, what: str) -> None:
    """Объединяет, отменяет и решает «это разные» человек; модель — только Каталист своим обходом (duplicates.scan)."""
    if not isinstance(agent, str) or not agent.startswith("person:"):
        raise Forbidden(f"only a person (person:) {what}, not {agent}")


def duplicates_candidates(conn: psycopg.Connection, *, kind, label, aliases=None, crystal=None, exclude=None,
                          lang=None) -> dict:
    """Действующие записи того же вида и кристалла с тем же названием (признаки 1–3) — подсказка под полем записи:
    {items: [{ref, label, kind, rule}]}. Вид, который вещь не называет, — пусто."""
    kind, label = _str(kind, "kind"), _str(label, "label")
    if not kind or not label:
        raise BadRequest("kind and label are required")
    names_ = [_str(a, "aliases") for a in (aliases or [])] if isinstance(aliases, list) else []
    payload = {"kind": kind, "label": {"ru": label}, **({"aliases": [a for a in names_ if a]} if names_ else {})}
    skip = [records.resolve(conn, _atm(_str(exclude, "exclude")))[1]] if exclude else []
    named = _crystal(conn, crystal)
    # no crystal named («Все кристаллы»): every crystal the caller sees, each with the naming of its own kind; a new
    # record lands in «Входящие» while its namesake often lives elsewhere
    seen = visibility.current()
    homes = [named] if named is not None else [
        c["id"] for c in crystals.listing(conn) if seen is None or crystals.as_id(c["id"]) in seen]
    found, refs = [], set()
    for home in homes:
        for c in duplicates.candidates(conn, payload, crystal=home, exclude=skip, of=skip[0] if skip else None,
                                       limit=CANDIDATES_MAX, lang_=lang):
            if c["ref"] not in refs:
                refs.add(c["ref"])
                found.append(c)
    from .names import RULES
    found.sort(key=lambda c: (RULES.index(c["rule"]), str(c["record_id"])))
    return {"items": [{k: c[k] for k in ("ref", "label", "kind", "rule")} for c in found[:CANDIDATES_MAX]]}


def merge_preview(conn: psycopg.Connection, survivor, retired) -> dict:
    """MergeProposal: предложенный объединённый текст, что совпало и что различается; ничего не пишет."""
    return merges.proposal(conn, _atm(_str(survivor, "survivor")), _atm(_str(retired, "retired")))


def _team_copy_remote(conn: psycopg.Connection, ref: str):
    """Подключение командного кристалла, копии которого принадлежит запись ref (или None): её меняет только сервер."""
    if conn.execute("SELECT to_regclass('sync_known')").fetchone()[0] is None:
        return None
    from . import sync
    _, record_id = records.resolve(conn, ref)
    row = conn.execute("SELECT crystal FROM atom WHERE id = %s", (record_id,)).fetchone()
    return sync.by_crystal(conn, row[0]) if row else None


def _one_crystal(conn: psycopg.Connection, x: str, y: str) -> None:
    """A pair is merged or marked different only inside one crystal: an own record and a cloud one are two versions
    (version_pair), never duplicates to merge here or on the server (review exchange-7)."""
    rows = conn.execute("SELECT DISTINCT crystal FROM atom WHERE id = ANY(%s::uuid[])",
                        ([records.resolve(conn, x)[1], records.resolve(conn, y)[1]],)).fetchall()
    if len(rows) > 1:
        raise Conflict("the two records are in different crystals: they are not duplicates of one crystal",
                       code="different_crystals")


def merge_records(conn: psycopg.Connection, *, survivor, retired, text=None, review_item=None, agent: str,
                  store=None, choices=None) -> dict:
    """Объединить две записи одного вида (человек): retired становится заменённой, survivor получает объединённый
    текст (text — правка человека: label, aliases, summary_plain, body). Записи подключённого командного кристалла
    объединяет сервер команды (нужна связь); копия догоняет сразу."""
    _merge_person(agent, "merges records")
    if text is not None and not isinstance(text, dict):
        raise BadRequest("text: an object {label, aliases, summary_plain, body} is required")
    survivor, retired = _atm(_str(survivor, "survivor")), _atm(_str(retired, "retired"))
    if not survivor or not retired:
        raise BadRequest("survivor and retired are required")
    _one_crystal(conn, survivor, retired)
    remote = _team_copy_remote(conn, survivor)
    if remote is not None:
        from . import sync
        body = {"survivor": survivor, "retired": retired, **({"text": text} if text is not None else {}),
                **({"choices": choices} if choices is not None else {}),
                **({"review_item": str(review_item)} if review_item is not None else {})}
        result = sync.forward(conn, remote, "POST", "/api/v1/merges", body, agent=agent)
        _catch_up(conn, remote, store)
        return result
    item = _item_id(review_item) if review_item is not None else None
    if choices is not None and not (isinstance(choices, dict) and all(v in ("survivor", "retired")
                                                                   for v in choices.values())):
        raise BadRequest('choices: an object {field: "survivor" | "retired"} is required')
    return merges.merge(conn, survivor, retired, agent=agent, text=text, review_item=item, choices=choices)


def merge_undo(conn: psycopg.Connection, merge_id, *, agent: str) -> dict:
    """Отменить объединение (человек): позднейшие правки остающейся записи остаются."""
    _merge_person(agent, "undoes a merge")
    return merges.undo(conn, _str(merge_id, "id"), agent=agent)


def merge_undo_record(conn: psycopg.Connection, ref, *, agent: str, store=None) -> dict:
    """Отменить объединение, в котором запись ref — вторая (заменённая). Запись подключённого командного кристалла —
    отменяет сервер команды (нужна связь); копия догоняет сразу (M2 рецензии)."""
    _merge_person(agent, "undoes a merge")
    retired = _atm(_str(ref, "ref"))
    remote = _team_copy_remote(conn, retired)
    if remote is not None:
        from . import sync
        result = sync.forward(conn, remote, "POST", f"/api/v1/records/{retired}/merge/undo", {}, agent=agent)
        _catch_up(conn, remote, store)
        return result
    _, record_id = records.resolve(conn, retired)
    return merges.undo(conn, merges.live_merge_of(conn, record_id), agent=agent)


def card_editions(conn: psycopg.Connection, *, a, b, review_item=None, agent: str, store=None,
                  choices=None, survivor=None) -> dict:
    """«Другая редакция» (литература 5.9, lit-21): две карточки одной работы с разным текстом файлов — по записи-
    редакции на файл под старшей карточкой; младшая объединяется со старшей. Только человек, свой кристалл.
    survivor — карточка, которая остаётся, как её показало окно выбора: choices названы по ней (read-9
    live-screens-2: окно и сервер упорядочивали пару по-разному); без него — старшая по created_at."""
    from . import card_pairs
    _merge_person(agent, "makes editions of one work")
    x = records.resolve(conn, _atm(_str(a, "a")))[1]
    y = records.resolve(conn, _atm(_str(b, "b")))[1]
    _one_crystal(conn, f"atm:{x}", f"atm:{y}")
    if _team_copy_remote(conn, f"atm:{x}") is not None:
        raise Conflict("a connected cloud crystal decides its pairs on the team server", code="team_remote")
    older, newer = (r[0] for r in conn.execute(
        "SELECT id FROM atom WHERE id = ANY(%s::uuid[]) ORDER BY created_at, id", ([str(x), str(y)],)))
    if survivor is not None:
        kept = records.resolve(conn, _atm(_str(survivor, "survivor")))[1]
        if str(kept) not in (str(x), str(y)):
            raise BadRequest(f"survivor {survivor!r}: one of the two cards is required")
        older, newer = (x, y) if str(kept) == str(x) else (y, x)
    try:
        if choices is not None and (not isinstance(choices, dict) or not all(
                isinstance(k, str) and v in ("survivor", "retired") for k, v in choices.items())):
            raise merges.MergeError("choices: {field: survivor | retired}", code="merge_text")
        done = card_pairs.edition(conn, store, older, newer, agent=agent, choices=choices)
    except merges.MergeError as e:
        raise Conflict(str(e), code=e.code) from None
    return {"a": f"atm:{older}", "b": f"atm:{newer}", "reason": "another edition", **done}


def mark_distinct(conn: psycopg.Connection, *, a, b, reason=None, review_item=None, agent: str, store=None) -> dict:
    """«Это разные» (человек): пара больше не предлагается. Пару подключённого командного кристалла запоминает
    сервер команды."""
    _merge_person(agent, "marks records different")
    _one_crystal(conn, _atm(_str(a, "a")) or "", _atm(_str(b, "b")) or "")
    remote = _team_copy_remote(conn, _atm(_str(a, "a")) or "")
    if remote is not None:
        from . import sync
        body = {"a": a, "b": b, **({"reason": reason} if reason is not None else {}),
                **({"review_item": str(review_item)} if review_item is not None else {})}
        result = sync.forward(conn, remote, "POST", "/api/v1/duplicates/distinct", body, agent=agent)
        _catch_up(conn, remote, store)
        return result
    item = _item_id(review_item) if review_item is not None else None
    x = records.resolve(conn, _atm(_str(a, "a")))[1]
    y = records.resolve(conn, _atm(_str(b, "b")))[1]
    return duplicates.mark_distinct(conn, x, y, agent=agent, reason=_note(reason), review_item=item)


def duplicates_clear(conn: psycopg.Connection, *, lang=None) -> dict:
    """Группа явных пар очереди (H1 рецензии): {items: [{item, survivor, retired}]}."""
    return {"items": duplicates.clear_group(conn, lang_=lang)}


def duplicates_merge_clear(conn: psycopg.Connection, *, agent: str, items=None) -> dict:
    """Объединить явные пары группы одним действием человека; каждую можно отменить по отдельности."""
    _merge_person(agent, "merges clear pairs")
    if not isinstance(items, list) or not all(isinstance(i, dict) and isinstance(i.get("item"), str)
                                               and isinstance(i.get("version"), str) for i in items):
        raise BadRequest("items: the list of pairs that was shown is required: [{item, version}] from GET "
                         "/duplicates/clear")
    try:
        return duplicates.merge_clear(conn, agent=agent, items=items)
    except duplicates.ClearChanged as e:
        raise Conflict(f"{e}: {', '.join(e.items)}", code="clear_changed") from None


def withdraw_distinct(conn: psycopg.Connection, mark_id, *, agent: str) -> dict:
    """Снять отметку «это разные» (человек): пара снова предлагается."""
    _merge_person(agent, "withdraws a mark that two records differ")
    return duplicates.withdraw_distinct(conn, _str(mark_id, "id"), agent=agent)


def duplicates_scan(conn: psycopg.Connection, *, agent: str, merge: bool = True) -> dict:
    """Обход дубликатов по команде владельца: явные пары объединяются, если это включено и это не сервер команды;
    остальные отмечаются для Каталиста (на сервере команды — пункты очереди)."""
    _merge_person(agent, "starts the duplicate scan")
    return duplicates.scan(conn, auto=None if merge else False)


# --- очередь проверки ---

REVIEW_LIMIT = 500                  # пунктов в ответе списка, не больше
STATS_DAYS = 36500                  # окно метрик, дней: дальше начало окна уходит за пределы дат
OUTCOMES = tuple(sorted(review.HUMAN_OUTCOMES | review.MODEL_OUTCOMES))
COMPARED = ("edit", "imported", "divergence")     # у пункта этих причин — текущая и предложенная ревизии


def _item_id(value) -> uuid.UUID:
    if isinstance(value, uuid.UUID):
        return value
    try:
        return uuid.UUID(_str(value, "id") or "")
    except ValueError:
        raise BadRequest(f"id {value!r}: the UUID of a queue item is required") from None


def review_items(conn: psycopg.Connection, *, state=None, reason=None, record=None, limit=None) -> list[dict]:
    """ReviewItem[] по времени постановки: фильтры state, reason и record (atm:/ent: с UUID или ключом, UUID)."""
    record = _str(record, "record") or None
    if record is not None and not _REF.fullmatch(record):
        try:
            uuid.UUID(record)
        except ValueError:
            raise BadRequest(f"record {record!r}: a reference atm:/ent: (a UUID or a key) or the UUID of a record is "
                             "required") from None
    rows = review.items(conn, state=_enum(state, "state", review.STATES),
                        reason=_enum(reason, "reason", review.REASONS), record=record,
                        limit=_int(limit, "limit", low=1, high=REVIEW_LIMIT, default=100))
    return _review_rows(conn, rows)


def review_queue_page(conn, *, state=None, reason=None, who=None, object_ref=None, about=None, query=None,
                      limit=None, cursor=None, owner=False, crystal=None, folder=None):
    """Страница очереди проверки. crystal, folder — фильтры записи; у каждого пункта — действующая рекомендация
    Каталиста (или null); facets.reasons — пункты по причинам, batch — сколько в каждой причине можно принять
    группой (review_batch)."""
    from . import review_batch, review_queue

    state = _enum(state, "state", ("open", "done"), default="open")
    tab = _enum(who, "who", ("person", "model", "all"), default="person" if state == "open" else "all")
    crystal_id = _crystal(conn, crystal)
    place = _str(folder, "folder") or None
    rows, following, counts, docs, abouts, reasons = review_queue.page(
        conn, states=list(review.OPEN) if state == "open" else ["done"], reason=_enum(reason, "reason", review.REASONS),
        who=tab, doc=_str(object_ref, "object") or None, about=_str(about, "about") or None,
        query=(_str(query, "q") or "").strip(), limit=_int(limit, "limit", low=1, high=REVIEW_LIMIT, default=50),
        cursor=cursor, owner=owner, crystal=crystal_id, folder=place)
    labels = _labels(conn, [item["key"] for item in abouts])
    for item in abouts:
        item["name"] = labels[item["key"]]["label"]
    items = _review_rows(conn, rows, hide_private_about=not owner)
    recs = review_batch.recommendations(conn, [i["id"] for i in items])
    for item in items:
        item["recommendation"] = recs.get(str(item["id"]))
    batch = review_batch.counts(conn, crystal=crystal_id, folder=place) if state == "open" else {}
    return {"items": items, "next_cursor": following, "counts": counts,
            "facets": {"docs": docs, "about": abouts, "reasons": [{**r, "batch": batch.get(r["key"], 0)}
                                                                   for r in reasons]}}


def _review_rows(conn, rows, *, hide_private_about=False):
    sources, abouts, pinned = _item_context(conn, rows)
    refs = {ref for related in abouts.values() for ref in related}
    if hide_private_about and refs:
        hidden = {ref for ref, in conn.execute(
            "SELECT 'atm:' || atom_id::text FROM atom_current WHERE 'atm:' || atom_id::text = ANY(%s) "
            "AND payload #>> '{scope,visibility}' = 'private'", (list(refs),))}
        abouts = {key: [ref for ref in related if ref not in hidden] for key, related in abouts.items()}
    labels = _labels(conn, [ref for refs in abouts.values() for ref in refs])
    return [_review_item(row, labels, sources[row["id"]], abouts[row["id"]], pinned=pinned[row["revision_id"]])
            for row in rows]


def _outside_program(conn: psycopg.Connection, agent: str) -> bool:
    """Программа в своём amemo человека: записи здесь сравнивает Каталист (maintenance.verify зовёт review прямо), а
    подтверждает только он и сам человек. Имени программы не верят: одна и та же приходит и под вторым."""
    return agent.startswith("model:") and not team.initialised(conn)


def review_claim(conn: psycopg.Connection, *, agent: str, reasons=None, limit=None) -> list[dict]:
    """Захватить самые старые пункты, которые агент вправе решать (review.claim; модель — только semantic, не свой
    пакет и только на сервере команды: _outside_program): ReviewItem и то, что нужно для решения, — revision (номер
    ревизии пункта), payload и sources с итогами сверки. Пусто — решать нечего."""
    reasons, limit = _codes(reasons, "reason"), _int(limit, "limit", low=1, high=REVIEW_LIMIT, default=1)
    if _outside_program(conn, agent):
        return []
    rows = review.claim(conn, agent=agent, reasons=reasons, limit=limit)
    labels = _labels(conn, [row["ref"] for row in rows])
    return [{**_review_item(row, labels), "revision": row["n"], "payload": row["payload"],
             "sources": _jsonable(row["sources"])} for row in rows]


def review_release(conn: psycopg.Connection, item_id, *, agent: str) -> dict:
    """Вернуть захваченный пункт в очередь (review.release): вернуть может только тот, кто его держит; {id, state}."""
    iid = _item_id(item_id)
    review.release(conn, iid, agent=agent)
    return {"id": str(iid), "state": "queued"}


def _revision(conn: psycopg.Connection, target: str, revision_id) -> dict:
    with conn.cursor(row_factory=dict_row) as cur:
        row = cur.execute(f"SELECT r.n, r.payload, r.review_state, r.recorded_at, cs.agent FROM {target}_revision r "
                          f"JOIN changeset cs ON cs.id = r.changeset_id WHERE r.id = %s", (revision_id,)).fetchone()
    return {"revision": row["n"], "payload": verbatim.overlay(conn, target, revision_id, row["payload"]), "review_state": row["review_state"],
            "recorded_at": row["recorded_at"].isoformat(), "agent": row["agent"],
            "credit": credits.revisions(conn, [revision_id])[str(revision_id)]}


def _verification(conn, item_id) -> dict | None:
    """Кто решил пункт: агент, итог, уверенность, пояснение и — у прохода Каталиста — модель и место источника."""
    row = conn.execute("SELECT agent, method, outcome, confidence, note, model, place, created_at, id "
                       "FROM verification WHERE review_item_id = %s", (item_id,)).fetchone()
    if row is None:
        return None
    return {"id": str(row[8]), "agent": row[0], "method": row[1], "outcome": row[2], "confidence": row[3], "note": row[4],
            "model": row[5], "place": row[6], "at": _iso(row[7])}


def review_item(conn: psycopg.Connection, item_id, *, owner=True) -> dict:
    """ReviewItemView: пункт, его запись (RecordView) и что сравнивать. У edit и imported — current (текущая ревизия
    записи, null — текущей нет) и proposed (ревизия пункта, с changes — отличиями от текущей, пути RFC 6901);
    у source_changed — versions: объекты с прежними версиями (from) и новой (to)."""
    row = review.item(conn, _item_id(item_id))
    t = "atom"
    pinned = _revision(conn, t, row["revision_id"])
    payload = pinned["payload"]
    if not owner:
        current_private = conn.execute(f"SELECT 1 FROM {t}_current WHERE {t}_id=%s "
                                       "AND payload #>> '{scope,visibility}' = 'private'", (row["record_id"],)).fetchone()
        if current_private or (payload.get("scope") or {}).get("visibility") == "private":
            raise Missing("this review item is unavailable")
    item = _review_item(row, {}, pinned={"label": lang.pick(payload.get("label"), lang.current()),
                                         "kind": payload.get("kind") or payload.get("entity_class")})
    from . import review_batch

    item["recommendation"] = review_batch.recommendations(conn, [row["id"]]).get(str(row["id"]))
    view = {"item": item, "record": record(conn, row["ref"], revision=None if row["reason"] in COMPARED
                                          else pinned["revision"]),
            "current": None, "proposed": None, "versions": None, "pair": None,
            "verification": _verification(conn, row["id"])}
    if row["reason"] == "duplicate":
        view["pair"] = _duplicate_pair(conn, row)
    if row["reason"] in COMPARED:
        current = conn.execute(f"SELECT id FROM {t}_current WHERE {t}_id = %s", (row["record_id"],)).fetchone()
        view["current"] = _revision(conn, t, current[0]) if current else None
        view["proposed"] = {**pinned, **_signature_check(conn, row["revision_id"])}   # the one mark at the name
        if (row["details"] or {}).get("reopened_from") and row["author"]:
            view["proposed"]["agent"] = row["author"]       # it waits again: its author's, not who took the answer back
        if view["current"] is not None:
            view["proposed"]["changes"] = recipes.diff(view["current"]["payload"], view["proposed"]["payload"])
    elif row["reason"] == "source_changed":
        changed = [o for o in (row["details"] or {}).get("objects", []) if isinstance(o, dict)]
        ids = [str(o["object"]).removeprefix("obj:") for o in changed if o.get("object")]
        names = dict(conn.execute("SELECT id::text, coalesce(original_name, url) FROM object "
                                  "WHERE id = ANY(%s::uuid[])", (ids,)).fetchall()) if ids else {}
        objects_ = []
        for o in changed:
            object_id = str(o.get("object", "")).removeprefix("obj:")
            entry = {"object": object_id}
            if names.get(object_id):
                entry["object_name"] = names[object_id]
            objects_.append({**entry, "from": o.get("from", []), "to": o.get("to")})
        view["versions"] = {"objects": objects_}
        if owner:
            cited = lookup.revision_sources(conn, t, row["revision_id"])
            files = [{"object": str(oid)} for oid, in conn.execute(
                "SELECT x.object_id FROM review_item ri CROSS JOIN LATERAL (" + review.CHANGED_FILES
                + ") x WHERE ri.id = %s ORDER BY x.object_id", (row["id"],))]
            view["changed_quotes"] = _changed_quotes(conn, files, cited)
    return view


_QUOTED_NUMBER = r"[+−–‒—‐‑﹣－-]?(?:\d{1,3}(?:[ \u00a0\u202f\u2009]\d{3})+|\d+)(?:[.,/]\d+)?(?:[eE][+−-]?\d+)?"


def _changed_quotes(conn, changed, cited):
    """Что стало с цитатами на страницах файла. Только текст, уже прочитанный на этом компьютере."""
    from . import sources

    out = []
    for obj in changed:
        oid = obj["object"]
        latest = conn.execute("SELECT n, digest FROM object_version WHERE object_id = %s ORDER BY n DESC LIMIT 1",
                              (oid,)).fetchone()
        if not latest:
            continue
        n, digest = latest
        doc = review._version_text(conn, oid, n)
        previous = [{**s, "position": s.get("position", i)} for i, s in enumerate(cited)
                    if s["object"].removeprefix("obj:") == oid and s["object_version"] < n and s.get("quote")]
        texts = {}
        found = review.exact_pages(conn, oid, doc, previous, texts)
        for source in previous:
            if source["position"] in found:
                continue
            quote = source["quote"]
            page = review.cited_page(source)
            old = texts.get((oid, source["object_version"]))
            match = sources.find_quote(doc, quote, page) if old and doc else None
            if match and (match.verdict != "fuzzy" or (page and match.page != page)):
                match = None  # Повтор или часть другого числа не заменяют изменившуюся цитату.
            anchor = (match.anchor or None) if match else None
            if not anchor and old and doc and page and re.fullmatch(_QUOTED_NUMBER, quote):
                anchor = _changed_number(old, doc, page, quote)
            out.append({"object": oid, "version": n, "digest": digest, "quote": quote,
                        "position": source["position"], "page": (match.page if match else None) or page,
                        "anchor": anchor})
    return out


def _changed_number(old, new, page: int, quote: str) -> str | None:
    """Короткое число: только единственная строка с теми же словами до и после него."""
    if not 1 <= page <= min(len(old.pages), len(new.pages)):
        return None
    text = old.pages[page - 1]
    if text.count(quote) != 1:
        return None
    line = next(line for line in text.splitlines() if quote in line)
    left, right = line.split(quote)
    if not (left + right).strip():
        return None
    pattern = re.compile(re.escape(left) + f"({_QUOTED_NUMBER})" + re.escape(right))
    hits = [hit.group(1) for line in new.pages[page - 1].splitlines() if (hit := pattern.fullmatch(line))]
    return hits[0] if len(hits) == 1 else None


def _duplicate_pair(conn: psycopg.Connection, row: dict) -> dict | None:
    """Пара пункта duplicate: другая запись (RecordView), признак, что совпало и что различается, предложенный текст
    (остаётся более старая запись — та, что в details.pair)."""
    details = row["details"] or {}
    other = details.get("pair")
    if not isinstance(other, str):
        return None
    try:
        proposal = merges.proposal(conn, other, row["ref"])
    except merges.MergeError:
        proposal = None
    return {"other": record(conn, other), "rule": details.get("rule", "same_name"),
            **({"why": details["why"]} if details.get("why") else {}),
            "same": details.get("same", proposal["same"] if proposal else []),
            "differs": details.get("differs", proposal["differs"] if proposal else []), "proposal": proposal,
            **_pair_files(conn, row["ref"], other)}


def _pair_files(conn: psycopg.Connection, ref: str, other: str) -> dict:
    """lit-21: how the files of two cards differ, from the text already read; {} for records without files."""
    payloads = []
    for r in (other, ref):
        if not str(r).startswith("atm:"):
            return {}
        row = conn.execute("SELECT r.payload FROM atom a JOIN atom_current r ON r.atom_id = a.id WHERE a.id = %s "
                           "AND a.kind = 'document'", (records.as_uuid(r.removeprefix("atm:"), "ref"),)).fetchone()
        if row is None:
            return {}
        payloads.append(row[0])
    files = card_pairs.pair_files(conn, *payloads)
    return {"files": files} if files else {}


def _number(value, name: str, *, low: float, high: float) -> float | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not low <= value <= high:
        raise BadRequest(f"{name} {value!r}: a number from {low:g} to {high:g} is required")
    return float(value)


def _note(note) -> str | None:
    """Пояснение решения или пункта: скрытое в <private> вырезается (в ответе предупреждений нет — так и в
    контракте); пустое — None."""
    note = _str(note, "note")
    return (private.strip(note) or None) if note is not None else None


def revert_changeset(conn: psycopg.Connection, changeset_id, *, agent: str, reason=None, store=None) -> dict:
    """Отменить пакет изменений целиком (records.revert); вправе только человек. На сервере Каталист участника снимает
    и сам — но только связи, которые он там поставил (_own_links). Ответ — RevertResult контракта; undoable — отмену
    можно отменить (way_back.undo)."""
    from . import way_back
    if not isinstance(agent, str) or not agent.startswith(("person:", authorship.KEEPER_THERE)):
        raise Forbidden(f"only a person (person:) reverts a batch, not {agent}")
    if isinstance(changeset_id, uuid.UUID):
        cs = changeset_id
    else:
        try:
            cs = uuid.UUID(_str(changeset_id, "id") or "")
        except ValueError:
            raise BadRequest(f"id {changeset_id!r}: the UUID of a changeset is required") from None
    if not agent.startswith("person:") and not _own_links(conn, cs, agent):
        raise Forbidden(f"only a person (person:) reverts a batch; {agent} takes back its own links alone")
    merge = merges.of_batches(conn, [cs]).get(cs)
    if merge is not None:
        return _revert_merge(conn, cs, merge, agent=agent, store=store)
    remote = _changeset_remote(conn, cs)
    if remote is not None:
        from . import sync
        remote, known = remote
        if known:
            if _came_with(conn, cs):
                raise Conflict(f"the former text of a record of the batch {cs} is not on the server: restore it in the "
                               "record itself", code="former_text_here")
            # a batch the server has: the server reverts it and keeps the way back, the copy catches up
            undoable = True
            for unit in sync.batches_there(conn, remote, cs):
                result = sync.forward(conn, remote, "POST", f"/api/v1/changesets/{unit}/revert",
                                      {**({"reason": reason} if reason is not None else {})}, agent=agent)
                undoable = undoable and result.get("undoable") is True         # a server of 0.1.0a19 says nothing
            # A cloud revert has no local undo journal. Keep the server's receipt for a saved edit in the talk.
            if undoable and result.get("restored"):
                conn.execute("UPDATE catalyst_text_proposal SET receipt=receipt||jsonb_build_object("
                             "'remote_undo',%s::text) WHERE receipt->>'changeset'=%s AND plan->>'mode'='edit'",
                             (result["changeset_id"], str(cs)))
            _catch_up(conn, remote, store)
            return {**result, "undoable": undoable}
        with sync.local_writes(conn, remote):
            return way_back.revert(conn, cs, lambda: records.revert(conn, cs, agent=agent, reason=_note(reason)),
                                   agent=agent)
    why = conn.execute("SELECT reason, report_format FROM changeset WHERE id = %s", (cs,)).fetchone()
    if why is not None and why[1] == authorship.REQUEST_REPORT:
        # what Catalyst did at the words of a note: folder, crystal, kind and marks go back with the text
        from .catalyst import requests_write
        return requests_write.revert(conn, cs, agent=agent, reason=_note(reason))
    if why is not None and (why[0] or "").startswith("versions"):
        # an action about versions: its answers go back with its text, in one transaction (actions-14)
        from .versions import actions as versions_actions
        return versions_actions.revert_changeset(conn, cs, agent=agent, reason=_note(reason))
    return way_back.revert(conn, cs, lambda: records.revert(conn, cs, agent=agent, reason=_note(reason)), agent=agent)


def _own_links(conn: psycopg.Connection, cs: uuid.UUID, agent: str) -> bool:
    """Пакет этого же агента, в котором одни связи: ни одной записи его отмена не меняет."""
    return conn.execute("SELECT EXISTS (SELECT 1 FROM changeset c WHERE c.id = %(cs)s AND c.agent = %(agent)s) "
                        "AND NOT EXISTS (SELECT 1 FROM atom_revision r WHERE r.changeset_id = %(cs)s)",
                        {"cs": cs, "agent": agent}).fetchone()[0]


def _revert_merge(conn: psycopg.Connection, cs: uuid.UUID, merge: dict, *, agent: str, store=None) -> dict:
    """Пакет объединил две записи: отменяется всё объединение (merges.undo) — вторая запись снова действует, её связи
    возвращаются; отмена по ревизиям и связям пакета (records.revert) сделала бы только половину. Запись облачного
    кристалла — то же делает его сервер, он же хранит обратный путь. Ответ — RevertResult."""
    from . import way_back
    ref = f"atm:{merge['retired']}"
    remote = _team_copy_remote(conn, ref)
    if remote is not None or merge["id"] is None:
        if remote is None:                            # копия без подключения: объединение было на сервере
            raise merges.MergeError(f"{ref} was merged on a server this amemo is not connected to",
                                    code="merge_not_found")
        from . import sync
        result = sync.forward(conn, remote, "POST", f"/api/v1/changesets/{cs}/revert", {}, agent=agent)
        _catch_up(conn, remote, store)
        return {"undoable": False, **result}          # сервер 0.1.0a19 обратного пути не хранит
    live = merges.standing(conn, merge["id"])         # оно само или сделанное ещё раз после отмены
    if live is None:
        raise merges.MergeError(f"cannot undo: {merges.UNDO_WHY['already_undone']}", code="merge_not_undoable",
                                why="already_undone")
    with conn.transaction():
        undone = merges.undo(conn, live, agent=agent)
        kept = way_back.keep(conn, cs, {"merge": str(live), "ref": ref}, agent=agent) \
            if merges.may_repeat(conn, live) else None
        links = conn.execute("SELECT count(*) FROM link WHERE changeset_id = (SELECT changeset_id FROM record_merge "
                             "WHERE id = %s) AND retired_by = %s", (live, undone["changeset_id"])).fetchone()[0]
    return {"changeset_id": str(undone["changeset_id"]), "reverted": str(cs), "retired": [],
            "restored": [undone["retired"], undone["survivor"]], "declined": [], "skipped": [], "links": links,
            "undoable": kept is not None}


def _changeset_remote(conn: psycopg.Connection, cs: uuid.UUID):
    """(remote, known) when the batch cs wrote into a connected crystal: known — the server has one of its
    revisions or links (sync_known), so the server reverts it; else it is unsent and reverts here."""
    if conn.execute("SELECT to_regclass('sync_known')").fetchone()[0] is None:
        return None
    # each crystal the batch wrote into: is it connected, does the server know one of its revisions or links, and
    # its records and links the server knows (a record by its id: a revision replaced before sending never leaves)
    rows = conn.execute(
        "SELECT a.crystal, bool_or(rm.id IS NOT NULL), bool_or(EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = x.ref)), "
        "bool_or(EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = x.mark)), "
        "bool_and(EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = x.mark)) FROM ("
        "SELECT r.atom_id AS atom, r.id AS ref, r.atom_id AS mark FROM atom_revision r WHERE r.changeset_id = %(cs)s "
        "UNION ALL SELECT l.src_atom, l.id, l.id FROM link l WHERE l.changeset_id = %(cs)s) x "
        "JOIN atom a ON a.id = x.atom LEFT JOIN remote rm ON rm.crystal = a.crystal GROUP BY a.crystal",
        {"cs": cs}).fetchall()
    row = next((r for r in rows if r[1]), None)
    if row is None:
        return None
    if len(rows) > 1 or (row[3] and not row[4]):
        # the server would undo only its part, and the rest would stay live or leave later: all or nothing, as before
        raise Conflict(f"part of the batch {cs} is in a cloud crystal and part is not, or is not sent yet: "
                       "undo its records one by one", code="batch_mixed")
    from . import sync
    return sync.by_crystal(conn, row[0]), row[2]


def _came_with(conn: psycopg.Connection, cs: uuid.UUID) -> bool:
    """Запись, которую пакет cs здесь правил, пришла на сервер уже с этой правкой: прежний её текст есть только
    здесь. Для сервера она создана этим пакетом, и отмена там убрала бы её у всех целиком."""
    return conn.execute(
        "SELECT EXISTS (SELECT 1 FROM atom_revision r JOIN LATERAL (SELECT w.id FROM atom_revision w "
        "WHERE w.atom_id = r.atom_id AND w.n < r.n AND w.review_state IN ('none', 'accepted') "
        "ORDER BY w.n DESC LIMIT 1) was ON true WHERE r.changeset_id = %s AND r.review_state IN ('none', 'accepted') "
        "AND NOT EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = was.id AND k.confirmed))", (cs,)).fetchone()[0]


def _catch_up(conn: psycopg.Connection, remote, store) -> None:
    """После действия на сервере — сразу получить его итог в копию; сбой обмена не отменяет сделанное на сервере
    (состояние связи покажет причину, следующий обмен догонит). Полученное не зависит от прав того, кто действовал."""
    from . import sync
    try:
        with rights.exchanging(conn):
            sync.pull(conn, remote.name, sync.transport_for(conn, remote.name), store=store)
    except sync.SyncError:
        pass


def review_resolve(conn: psycopg.Connection, item_id, *, agent: str, outcome, note=None, confidence=None,
                   store=None, choices=None, whole=None, shown=None, shown_files=None) -> dict:
    """Решить пункт: verification_id, статус записи после решения и id новых пунктов (queued). Права — библиотека:
    человек решает всё (confirmed, refuted), модель — только на сервере команды (_outside_program), только semantic, не
    свой пакет и с уверенностью confidence.
    Пункт записи подключённого командного кристалла решается на сервере (нужна связь); копия догоняет сразу.

    Текст, написанный в месте спора (choices {write}), — как любая правка: <private>…</private> вырезается до
    пересылки и записи, о вырезанном и похожем на секрет — warnings (server-4). shown — id показанных текстов.
    Принятие расхождения пересылается, только если сервер умеет объединять (features: merge): прежний сервер
    заменил бы основную версию предложением целиком (server-10)."""
    iid = _item_id(item_id)
    warnings: list[dict] = []
    if choices is not None:
        if not isinstance(choices, dict):
            raise BadRequest("choices: an object {place: own | cloud | both | {write: value}} is required")
        removed: list[str] = []
        found: list = []
        choices = _scrub(choices, "choices", removed, strip=True, secrets=found)
        warnings = _private_removed("choices", removed) + _secret_like("choices", found)
    if conn.execute("SELECT to_regclass('sync_known')").fetchone()[0] is not None:
        from . import sync, sync_docs
        row = conn.execute("SELECT a.crystal, i.reason, a.id FROM review_item i JOIN atom a ON a.id = i.record_id "
                           f"WHERE i.id = %s AND {visibility.sql('a')}", (iid,)).fetchone()
        remote = sync.by_crystal(conn, row[0]) if row else None
        if row:
            rights.require_records(conn, [row[2]])        # an item of a record that is not seen: below, «no such item»
        if remote is not None:
            if row[1] == "divergence" and outcome == "confirmed":
                try:
                    sync_docs.require_feature(sync.features(conn, remote, agent=agent), "merge")
                except sync_docs.ServerTooOld as e:
                    raise sync.SyncError(str(e), code=e.code, status=409) from None
                # the waiting text of a card came without the fields a card never sends: an older server reads that
                # as their removal — from the text the edit began from, or from the main one it replaces whole
                waits, details = conn.execute("SELECT r.payload, i.details FROM review_item i JOIN atom_revision r "
                                              "ON r.id = i.atom_revision_id WHERE i.id = %s", (iid,)).fetchone()
                if cards.is_card(waits.get("kind"), waits):
                    details = details if isinstance(details, dict) else {}
                    began = None if whole or details.get("proposal") is True else details.get("base_revision")
                    number = sync._server_n(conn, row[2], began)[0] if type(began) is int else None
                    sync.require_card_home(conn, remote, cards.home_gone(
                        sync.home_there(conn, remote, row[2], number), waits), agent=agent)
            if shown_files is not None:
                review.check_shown_files(shown_files)
            body = {"outcome": outcome, **({"note": note} if note is not None else {}),
                    **({"confidence": confidence} if confidence is not None else {}),
                    **({"choices": choices} if choices is not None else {}),
                    **({"whole": whole} if whole is not None else {}),
                    **({"shown": shown} if shown is not None else {}),
                    **({"shown_files": shown_files} if shown_files is not None else {})}
            result = sync.forward(conn, remote, "POST", f"/api/v1/review/items/{iid}/resolve", body, agent=agent)
            _catch_up(conn, remote, store)
            return {**result, "warnings": warnings} if warnings else result
    if outcome in (None, ""):
        raise BadRequest(f"outcome: an outcome is required — {', '.join(OUTCOMES)}")
    if whole is not None and not isinstance(whole, bool):
        raise BadRequest("whole: true or false")
    if _outside_program(conn, agent):
        raise review.ReviewError("in the person's own amemo Catalyst compares records with their sources and the "
                                 "person confirms: a program decides nothing here", code="forbidden")
    result = review.resolve(conn, iid, _enum(outcome, "outcome", OUTCOMES), agent=agent,
                            confidence=_number(confidence, "confidence", low=0, high=1),
                            note=_note(note), choices=choices, whole=bool(whole), shown=shown, shown_files=shown_files)
    return {"verification_id": str(result["verification_id"]), "status": result["status"],
            "queued": [str(q["id"]) for q in result["queued"]], **({"warnings": warnings} if warnings else {})}


def review_withdraw(conn: psycopg.Connection, item_id, *, agent: str, person=None, admin: bool = True,
                    store=None) -> dict:
    """Отозвать ждущее предложение версии (review.withdraw): автор — своё, администратор — любое, только человек.
    Пункт записи подключённого облачного кристалла отзывается на сервере (нужна связь); копия догоняет сразу.
    На сервере person и admin даёт вход (служба), в своём amemo человек — владелец."""
    iid = _item_id(item_id)
    if not agent.startswith("person:"):
        raise review.ReviewError("only a person withdraws a version", code="forbidden")
    if conn.execute("SELECT to_regclass('sync_known')").fetchone()[0] is not None:
        from . import sync
        row = conn.execute("SELECT a.crystal FROM review_item i JOIN atom a ON a.id = i.record_id WHERE i.id = %s",
                           (iid,)).fetchone()
        remote = sync.by_crystal(conn, row[0]) if row else None
        if remote is not None:
            from . import sync_docs
            try:
                sync_docs.require_feature(sync.features(conn, remote, agent=agent), "withdraw")
            except sync_docs.ServerTooOld as e:
                raise sync.SyncError(str(e), code=e.code, status=409) from None
            result = sync.forward(conn, remote, "POST", f"/api/v1/review/items/{iid}/withdraw", {}, agent=agent)
            _catch_up(conn, remote, store)
            return result
    return review.withdraw(conn, iid, agent=agent, person=person, admin=admin)


def review_enqueue(conn: psycopg.Connection, *, agent: str, ref, reason, note=None, store=None) -> dict:
    """Поставить пункт audit или calibration на текущую ревизию записи (только человек); {item_id}. Запись облачного
    кристалла, которую знает сервер, ставит на проверку сервер (нужна связь), копия догоняет; неотправленную — здесь."""
    if reason in (None, ""):
        raise BadRequest(f"reason: a reason is required — {', '.join(review.MANUAL_REASONS)}")
    ref, reason, note = _ref(ref), _enum(reason, "reason", review.MANUAL_REASONS), _note(note)
    cloud = _cloud_records(conn, [records.resolve(conn, ref)[1]])
    if cloud:
        from . import sync
        ((remote, known),) = cloud.values()
        if known:
            result = sync.forward(conn, remote, "POST", "/api/v1/review/enqueue",
                                  {"ref": ref, "reason": reason, **({"note": note} if note else {})}, agent=agent)
            _catch_up(conn, remote, store)
            return result
        with sync.local_writes(conn, remote):
            return {"item_id": str(review.enqueue(conn, ref, reason, agent=agent, note=note))}
    item_id = review.enqueue(conn, ref, reason, agent=agent, note=note)
    return {"item_id": str(item_id)}


def review_stats(conn: psycopg.Connection, *, days=None) -> dict:
    """ReviewStats: review.stats за days дней; итоги сверки источников — verdicts (sources библиотеки)."""
    stats = review.stats(conn, days=_int(days, "days", low=1, high=STATS_DAYS, default=7))
    return {"now": stats["now"], "days": stats["days"], "queue": stats["queue"], "done": stats["done"],
            "changesets": stats["changesets"], "records": stats["records"], "verdicts": stats["sources"],
            "audit": stats["audit"]}


# --- задачи агентам ---

TASK_LIMIT = tasks.LIST_MAX         # задач в ответе списка по умолчанию: у GET /tasks нет limit
TASK_NOTE_MAX = 4000                # знаков в заметке задачи (столбец task.note — тот же предел)
TASK_RESULT_MAX = 64 << 10          # байт итога задачи в JSON: ссылки записей и короткая заметка


def task_view(task: dict, *, full: bool = False) -> dict:
    """TaskView контракта; full — ещё когда поставлена и закрыта и итог (ответы MCP: агенту они нужны, вебу
    контракт их не обещает)."""
    view = {"id": str(task["id"]), "kind": task["kind"], "object": str(task["object_id"]),
            "version": task["version"], "note": task["note"], "state": task["state"],
            "created_by": task["created_by"], "claimed_by": task["claimed_by"],
            "claimed_until": _iso(task["claimed_until"])}
    if full:
        view.update(created_at=_iso(task["created_at"]), done_at=_iso(task["done_at"]), result=task["result"])
    return view


def _task_id(value) -> uuid.UUID:
    if isinstance(value, uuid.UUID):
        return value
    try:
        return uuid.UUID(_str(value, "task_id") or "")
    except ValueError:
        raise BadRequest(f"task_id {value!r}: the UUID of a task is required") from None


def task_create(conn: psycopg.Connection, *, agent: str, kind, object, version, note=None) -> tuple[dict, bool]:
    """Поставить задачу ({task_id}, создана ли): незакрытая задача на ту же версию уже есть — её id. Ставят человек
    и модель; объект — UUID или obj:<UUID>, версия — её номер."""
    if kind in (None, ""):
        raise BadRequest(f"kind: a task kind is required — {', '.join(tasks.KINDS)}")
    kind = _enum(kind, "kind", tasks.KINDS)
    if object in (None, ""):
        raise BadRequest("object: the id of an object is required")
    if version is None:
        raise BadRequest("version: the version number of the object is required")
    note = _note(note)
    if note is not None and len(note) > TASK_NOTE_MAX:
        raise BadRequest(f"note: over {TASK_NOTE_MAX} characters", code="too_long")
    task, created = tasks.create(conn, kind, _object_id(object), _int(version, "version", low=1, high=VERSION_MAX),
                                 agent=agent, note=note)
    return {"task_id": str(task["id"])}, created


def task_list(conn: psycopg.Connection, *, state=None, object=None, limit=None, agent: str | None = None,
              full: bool = False) -> list[dict]:
    """TaskView[] от новых к старым: фильтры state (без него — только незакрытые) и object; agent — свободные и
    взятые им (amemo_tasks)."""
    object = _str(object, "object") or None
    rows = tasks.list_(conn, state=_enum(state, "state", tasks.STATES),
                       object_id=_object_id(object) if object is not None else None, agent=agent,
                       limit=_int(limit, "limit", low=1, high=tasks.LIST_MAX, default=TASK_LIMIT))
    return [task_view(row, full=full) for row in rows]


def task_claim(conn: psycopg.Connection, task_id=None, *, agent: str, kind=None) -> dict | None:
    """Взять задачу (только модель): названную или самую старую свободную; None — свободных нет."""
    task = tasks.claim(conn, None if task_id in (None, "") else _task_id(task_id), agent=agent,
                       kind=_enum(kind, "kind", tasks.KINDS))
    return task_view(task, full=True) if task is not None else None


def task_release(conn: psycopg.Connection, task_id, *, agent: str) -> dict:
    """Вернуть взятую задачу (только тот, кто держит)."""
    return task_view(tasks.release(conn, _task_id(task_id), agent=agent), full=True)


def task_done(conn: psycopg.Connection, task_id, *, agent: str, result=None) -> dict:
    """Закрыть взятую задачу с итогом result (объект JSON): {task, warnings}. <private> вырезается
    (private_removed), строка, похожая на секрет, записывается как есть с предупреждением secret_like — как у submit."""
    warnings: list[dict] = []
    if result is not None:
        if not isinstance(result, dict):
            raise BadRequest("result: a JSON object is required, for example {\"refs\": [\"atm:…\"], \"note\": \"…\"}")
        removed: list[str] = []
        found: list[tuple[str, list[str]]] = []
        result = _scrub(result, "result", removed, strip=True, secrets=found)
        if len(json.dumps(result, ensure_ascii=False).encode()) > TASK_RESULT_MAX:
            raise BadRequest(f"result: over {TASK_RESULT_MAX // 1024} KiB — keep the references of records and a short "
                             f"note")
        warnings = _private_removed("result", removed) + _secret_like("result", found)
    task = task_view(tasks.done(conn, _task_id(task_id), agent=agent, result=result), full=True)
    return {"task": task, "warnings": warnings}


def task_cancel(conn: psycopg.Connection, task_id, *, agent: str) -> dict:
    """Отменить незакрытую задачу: тот, кто поставил, или человек."""
    return task_view(tasks.cancel(conn, _task_id(task_id), agent=agent), full=True)


# --- submit ---

# --- semantic link review (amemo/link_review.py; plan docs/superpowers/plans/2026-12-04-amemo-link-review.md) ---

class RunCredentialRequired(Exception):
    """401: a link review operation needs a run principal from a verified one-run credential (session.Guard)."""


LINK_CLAIM_MAX = 20
LINK_CHANGES_MAX = 200
LINK_PROPOSALS_MAX = 200
LINK_PROPOSAL_STATES = ("pending", "published", "rejected", "stale", "withdrawn", "countered")


def _run(principal):
    """The run principal of the request, never a label: None (no amr_ credential) → 401. The role is checked by the
    store, which refuses strings, mappings and unknown roles."""
    if principal is None:
        raise RunCredentialRequired("this operation needs a one-run credential issued by the maintenance runner")
    return principal


def link_propose(conn: psycopg.Connection, *, principal, rel, src, dst, reason, rules_version,
                 dry_run=False) -> dict:
    """amemo_link_propose: a typed edge between two exact current revisions, for independent review; dry_run —
    the same checks, nothing written."""
    run = _run(principal)
    return link_review.propose(conn, principal=run, rel=rel, src=src, dst=dst, reason=reason,
                               rules_version=rules_version, dry_run=bool(dry_run))


def link_review_claim(conn: psycopg.Connection, *, principal, limit=None) -> dict:
    """amemo_link_review_claim: lease pending proposals to a reviewer run (never its own model's)."""
    run = _run(principal)
    limit = _int(limit, "limit", low=1, high=LINK_CLAIM_MAX, default=1)
    return {"items": link_review.claim(conn, principal=run, limit=limit)}


def link_review_resolve(conn: psycopg.Connection, proposal_id, *, principal, verdict, reason, counter=None) -> dict:
    """amemo_link_review_resolve: stage a verdict; it takes effect only when the runner seals both runs."""
    run = _run(principal)
    return link_review.resolve(conn, _uuid_param(proposal_id, "proposal"), principal=run, verdict=verdict,
                               reason=reason, counter=counter)


def link_review_release(conn: psycopg.Connection, proposal_id, *, principal) -> dict:
    run = _run(principal)
    return link_review.release(conn, _uuid_param(proposal_id, "proposal"), principal=run)


def link_changes(conn: psycopg.Connection, *, principal, cursor=None, limit=None) -> dict:
    """amemo_link_changes: the linker run pages through every changed or new atom of its window, isolates included;
    the server records the progress (amemo/maintenance/scan.py)."""
    run = _run(principal)
    from .maintenance import scan

    limit = _int(limit, "limit", low=1, high=LINK_CHANGES_MAX, default=50)
    return scan.changed(conn, run, cursor=_str(cursor, "cursor"), limit=limit)


def keeper_note(conn: psycopg.Connection, store, docs, *, principal, text, title=None, owner=None) -> dict:
    """amemo_keeper_note: the keeper (a linker run) saves one short note of its own — a conclusion, an agreement with
    the owner or an observation — as a new atom authored by the keeper (agents.memory). Refused (409
    keeper_writes_off) while the owner turned it off; it never edits a record."""
    run = _run(principal)
    if getattr(run, "role", None) != "linker":
        raise Forbidden("only Catalyst's own run saves Catalyst notes")
    from .agents import memory

    return memory.write(conn, store, docs, text, title=title, run_id=run.run_id, owner=owner)


def keeper_lesson(conn: psycopg.Connection, *, principal, text) -> dict:
    """amemo_keeper_lesson: Каталист (запуск прохода любой роли) записывает технический урок в служебную память
    (agents.lessons) — не заметку и не запись кристалла."""
    run = _run(principal)
    # запуск проверки читает чужой текст записей и источников больше всех: уроков он не пишет
    if getattr(run, "role", None) not in ("linker", "reviewer"):
        raise Forbidden("only a linker or reviewer run of Catalyst's pass saves its lessons")
    from .agents import lessons

    return lessons.add(conn, text, run_id=run.run_id)


def verify_queue(conn: psycopg.Connection, *, principal) -> dict:
    """amemo_verify_queue: порция запуска проверки (maintenance.verify)."""
    from .maintenance import verify

    return verify.queue(conn, principal=principal)


def verify_record(conn: psycopg.Connection, *, principal, item, outcome, confidence, reason, place=None) -> dict:
    """amemo_verify_record: вердикт Каталиста по пункту порции; применяется после конца запуска."""
    from .maintenance import verify

    return verify.record(conn, principal=principal, item=item, outcome=outcome, confidence=confidence,
                         reason=reason, place=place)


def verify_portion(conn: psycopg.Connection, *, principal, verdicts) -> dict:
    """amemo_verify_portion: вердикты всей порции одним вызовом; применяются после конца запуска."""
    from .maintenance import verify

    return verify.portion(conn, principal=principal, verdicts=verdicts)


# --- autonomous enrichment (amemo/enrichment.py): classification, verified splits and named groups ---

ENRICH_QUEUE_MAX = 20


def enrich_propose(conn: psycopg.Connection, *, principal, op, body) -> dict:
    """amemo_enrich_propose: one batch (classify, split or group) pinned to its input revisions, for review."""
    from . import enrichment

    return enrichment.propose(conn, principal=_run(principal), op=op, body=body)


def duplicate_propose(conn: psycopg.Connection, *, principal, a, b, why) -> dict:
    """amemo_duplicate_propose: a pair of records of one thing found by meaning (sign 4) — a mark for another run of
    Catalyst, which reads both and decides (maintenance/doubles.py); linker runs only. Nothing is merged here."""
    run = _run(principal)
    if getattr(run, "role", None) != "linker":
        raise Forbidden(f"this operation needs a linker run, not a {getattr(run, 'role', None)} run")
    try:
        from .maintenance import runs
        with runs.run_operation(conn, run.run_id):
            return duplicates.propose(conn, _atm(_str(a, "a")), _atm(_str(b, "b")), why)
    except duplicates.ProposeError as e:
        raise Conflict(str(e), code=f"duplicate_{e.code}") from None


def enrich_queue(conn: psycopg.Connection, *, principal, limit=None) -> dict:
    """amemo_enrich_queue: pending batches a reviewer run may judge, with every pinned revision text."""
    from . import enrichment

    limit = _int(limit, "limit", low=1, high=ENRICH_QUEUE_MAX, default=5)
    return {"items": enrichment.queue(conn, principal=_run(principal), limit=limit)}


def enrich_review(conn: psycopg.Connection, proposal_id, *, principal, verdict, reason) -> dict:
    """amemo_enrich_review: stage a verdict; the batch is applied whole only when the runner seals both runs."""
    from . import enrichment

    return enrichment.review(conn, _uuid_param(proposal_id, "proposal"), principal=_run(principal), verdict=verdict,
                             reason=reason)


def _uuid_param(value, name: str) -> uuid.UUID:
    try:
        return uuid.UUID(str(value))
    except ValueError as e:
        raise BadRequest(f"{name} {value!r}: not a UUID") from e


def _readable(conn, principal):
    return lambda atom: link_review.can_read(conn, principal, atom)


def link_proposals(conn: psycopg.Connection, *, principal=None, atom=None, state=None, limit=None) -> dict:
    """History of link proposals, newest first, scoped before the total: a proposal is listed only when the reader
    may read both atoms, so a hidden atom leaks neither through items nor through total."""
    limit = _int(limit, "limit", low=1, high=LINK_PROPOSALS_MAX, default=50)
    state = _enum(state, "state", LINK_PROPOSAL_STATES)
    atom_id = records.resolve(conn, _ref(atom, "atom"))[1] if atom not in (None, "") else None
    where, params = [link_review.visible_proposal()], {}
    if atom_id is not None:
        where.append("(src_atom = %(atom)s OR dst_atom = %(atom)s)")
        params["atom"] = atom_id
    if state is not None:
        where.append("state = %(state)s")
        params["state"] = state
    rows = conn.execute(f"SELECT id FROM link_proposal p WHERE {' AND '.join(where)} ORDER BY id DESC",
                        params).fetchall()
    readable = _readable(conn, principal)
    views = [v for v in (link_review.proposal_view(conn, pid, readable=readable) for (pid,) in rows) if v is not None]
    return {"items": views[:limit], "total": len(views)}


def link_proposal(conn: psycopg.Connection, proposal_id, *, principal=None) -> dict:
    view = link_review.proposal_view(conn, _uuid_param(proposal_id, "proposal"),
                                     readable=_readable(conn, principal))
    if view is None:
        raise Missing(f"no link proposal {proposal_id}")       # an unreadable proposal is reported as absent
    return view


def link_vetoes(conn: psycopg.Connection, *, principal=None, atom=None, active=None) -> dict:
    """Owner withdrawals, newest first: active ones can be restored. Scoped like proposals (both atoms readable)."""
    active = _bool(active, "active", default=True)
    atom_id = records.resolve(conn, _ref(atom, "atom"))[1] if atom not in (None, "") else None
    rows = conn.execute(
        "SELECT id, rel, a_atom, b_atom, owner, reason, created_at, lifted_at, lifted_by FROM link_veto "
        "WHERE (lifted_at IS NULL) = %(active)s AND (%(atom)s::uuid IS NULL OR %(atom)s IN (a_atom, b_atom)) "
        "ORDER BY created_at DESC, id DESC", {"active": active, "atom": atom_id}).fetchall()
    readable = _readable(conn, principal)
    items = [{"veto_id": str(r[0]), "rel": r[1], "src": f"atm:{r[2]}", "dst": f"atm:{r[3]}", "owner": r[4],
              "reason": r[5], "created_at": r[6].isoformat(), "lifted_at": r[7].isoformat() if r[7] else None,
              "lifted_by": r[8]} for r in rows if readable(r[2]) and readable(r[3])]
    return {"items": items, "total": len(items)}


def _owner(agent: str, can_write: bool, owner: str, what: str) -> None:
    """Only the authenticated owner with write permission: a model, a read-only token or another named person is
    refused (spec: owner withdrawal and restoration are the owner's decisions)."""
    if not (isinstance(agent, str) and agent.startswith("person:") and can_write and agent == owner):
        raise Forbidden(f"only the owner ({owner}) with write access {what}, not {agent}")


def is_owner(agent: str, can_write: bool, owner: str) -> bool:
    return isinstance(agent, str) and agent.startswith("person:") and bool(can_write) and agent == owner


def link_withdraw(conn: psycopg.Connection, link_id, *, agent: str, can_write: bool, owner: str, reason) -> dict:
    """Owner withdrawal of a link («Убрать связь»): retired now, blocked from republication until restored. The
    relation (rel and permanent ids) comes from the link row; only semantic links between atoms are withdrawn."""
    _owner(agent, can_write, owner, "withdraws a link")
    lid = _uuid_param(link_id, "link")
    row = conn.execute("SELECT rel, src_atom, dst_atom FROM link WHERE id = %s", (lid,)).fetchone()
    if row is None:
        raise Missing(f"no link {lid}")
    rel, src, dst = row
    if src is None or dst is None or rel not in link_review.SEMANTIC_RELS:
        raise BadRequest(f"the link {lid} is not a semantic link between atoms: retire it with its own operation")
    remote = None
    if conn.execute("SELECT to_regclass('sync_known')").fetchone()[0] is not None:
        from . import sync
        remote = sync.by_crystal(conn, conn.execute("SELECT crystal FROM atom WHERE id = %s", (src,)).fetchone()[0])
        if remote is not None and link_review.end_there(conn, lid, agent=agent, reason=_note(reason) or "withdrawn"):
            # what the person's Catalyst put into the cloud crystal: taken back there, and not proposed again here
            return link_review.withdraw(conn, owner=agent, rel=rel, src=f"atm:{src}", dst=f"atm:{dst}", reason=reason)
        if remote is not None and conn.execute("SELECT 1 FROM sync_known WHERE ref = %s", (lid,)).fetchone():
            # the cloud server keeps no owner's withdrawals (access: links/{id}/withdraw is off there): a link it has
            # stays; the screen does not offer this (links: cloud), and a call says why instead of a guard's sentence
            raise Conflict(f"the link {lid} is on the cloud server: links there are not withdrawn",
                           code="cloud_link")
    if remote is not None:
        # a link of a connected crystal that the server does not know yet (published without a connection): taking
        # it back is an own local write, like editing an unsent record (fixes-storage-8); the guard still refuses it
        # when the record left without an answer or is known to the server
        from . import sync
        with sync.local_writes(conn, remote):
            return link_review.withdraw(conn, owner=agent, rel=rel, src=f"atm:{src}", dst=f"atm:{dst}", reason=reason)
    return link_review.withdraw(conn, owner=agent, rel=rel, src=f"atm:{src}", dst=f"atm:{dst}", reason=reason)


def link_restore(conn: psycopg.Connection, veto_id, *, agent: str, can_write: bool, owner: str) -> dict:
    """Lift an owner withdrawal. Nothing is republished by itself: a new review or a manual link is needed."""
    _owner(agent, can_write, owner, "restores a withdrawn link")
    vid = _uuid_param(veto_id, "veto")
    row = conn.execute("SELECT rel, a_atom, b_atom, lifted_at FROM link_veto WHERE id = %s", (vid,)).fetchone()
    if row is None:
        raise Missing(f"no withdrawal {vid}")
    if row[3] is not None or not link_review.restore(conn, owner=agent, rel=row[0], src=f"atm:{row[1]}",
                                                         dst=f"atm:{row[2]}"):
        raise Conflict(f"the withdrawal {vid} is already restored", code="not_withdrawn")
    return {"veto_id": str(vid), "restored": True}


BODY_DEPTH = 64                     # вложенность тела записи, не больше: тело атома — единицы уровней
PRIVATE_REMOVED = "private_removed"
SECRET_LIKE = "secret_like"           # строка похожа на секрет (private.secret_like): предупреждение, не отказ


def _scrub(value, where: str, removed: list[str], *, strip: bool, path: str = "", depth: int = 0,
           secrets: list[tuple[str, list[str]]] | None = None):
    """Копия значения JSON: строки — после private.strip (strip), путь изменённой — в removed; путь строки, похожей
    на секрет (private.secret_like по оставшемуся тексту), и виды — в secrets. NUL в строке или ключе, метка <private>
    в ключе и вложенность глубже BODY_DEPTH — BadRequest (до проверки и базы)."""
    if depth > BODY_DEPTH:
        raise BadRequest(f"{where}: nested deeper than {BODY_DEPTH} levels")
    place = f"{where}.{path}" if path else where
    if isinstance(value, str):
        out = private.strip(value) if strip else value
        if out != value:
            removed.append(path)
        if "\x00" in out:
            raise BadRequest(f"{place}: a NUL character (\\x00) is not allowed in a string")
        if secrets is not None and (kinds := private.secret_like(out)):
            secrets.append((path, kinds))
        return out
    if isinstance(value, dict):
        out = {}
        for key, item in value.items():
            if "\x00" in key:
                raise BadRequest(f"{place}: a NUL character (\\x00) is not allowed in a field name")
            if private.marked(key):              # сам ключ в ответ не попадает: в нём и есть скрытое
                raise BadRequest(f"{place}: a field name with the <private> mark is not allowed — what is hidden in a "
                                 "field name "
                                 f"cannot be cut out; remove the mark from the name")
            out[key] = _scrub(item, where, removed, strip=strip, path=f"{path}.{key}" if path else key,
                              depth=depth + 1, secrets=secrets)
        return out
    if isinstance(value, list):
        return [_scrub(item, where, removed, strip=strip, path=f"{path}[{i}]", depth=depth + 1, secrets=secrets)
                for i, item in enumerate(value)]
    return value


def _private_removed(ref: str, paths: list[str]) -> list[dict]:
    return [{"code": PRIVATE_REMOVED, "severity": "warning", "ref": ref, "path": path,
             "message": "What was hidden in <private>…</private> is cut out: it did not get into the "
                        "revision"} for path in paths]


SECRET_KINDS = {"aws_access_key": "AWS key", "github_token": "GitHub token", "api_key": "API key (sk-…)",
                "slack_token": "Slack token", "google_api_key": "Google API key", "stripe_key": "Stripe key",
                "amemo_token": "amemo token", "private_key": "PEM private key", "jwt": "JWT token",
                "url_password": "a password in a connection string", "password": "password"}


def _secret_like(ref: str, found: list[tuple[str, list[str]]]) -> list[dict]:
    """Предупреждения secret_like: поле, похожее на секрет, и вид; самого значения в ответе нет."""
    return [{"code": SECRET_LIKE, "severity": "warning", "ref": ref, "path": path,
             "message": f"Looks like a secret ({', '.join(SECRET_KINDS.get(k, k) for k in kinds)}): the value is "
                        "written "
                        f"as it is — if it is a secret, fix the record; the mark "
                        f"<private>…</private> hides a value when writing"} for path, kinds in found]


def _proposal_label(label: str) -> str:
    """Метка предложения для ответа службы: @имя как есть; items[i] проверки — proposals[i], как в теле /submit."""
    return "proposals" + label.removeprefix("items") if re.fullmatch(r"items\[[0-9]+\]", label) else label


def _issue(issue: dict) -> dict:
    """CheckIssue из замечания отчёта amem.check/1: where «@a: sources[0].quote» → ref «@a» и path
    «sources[0].quote»; у замечания о записи целиком path — пустая строка; items[i] — proposals[i]."""
    ref, _, path = issue["where"].partition(": ")
    return {"code": issue["code"], "severity": issue["severity"], "message": issue["message"],
            "ref": _proposal_label(ref), "path": path}


def _no_forged_origin(payload, record_id, where: str) -> None:
    """Origin fields of provenance on a new record are written only by bundle import: a client that sends them
    would claim someone else's authorship (amemo.authorship). An edit may carry the fields it read."""
    if record_id not in (None, "") or not isinstance(payload, dict):
        return
    provenance = payload.get("provenance")
    if isinstance(provenance, dict) and any(field in provenance for field in authorship.ORIGIN_FIELDS):
        raise BadRequest(f"{where}.payload.provenance: {', '.join(authorship.ORIGIN_FIELDS)} are set only by a "
                         "bundle import, not by a new record")


def _links_home(conn: psycopg.Connection, links) -> uuid.UUID | None:
    """The connected crystal of a batch of links alone that names none (a link brought back from «Отменить»): the one
    where every record they start at lies. None — no such crystal, or an end is not here: the batch goes on as it
    came."""
    from . import sync

    if not isinstance(links, list) or conn.execute("SELECT to_regclass('sync_known')").fetchone()[0] is None:
        return None
    homes = set()
    for link in links:
        try:
            _, src = records.resolve(conn, link.get("src") if isinstance(link, dict) else None)
        except records.RecordError:
            return None
        homes.add(conn.execute("SELECT crystal FROM atom WHERE id = %s", (src,)).fetchone()[0])
    home = homes.pop() if len(homes) == 1 else None
    return home if home is not None and sync.by_crystal(conn, home) is not None else None


def _sync_route(conn: psycopg.Connection, crystal, proposals, links):
    """Куда идёт пачка, если она пишет в подключённый командный кристалл (спецификация синхронизации, «Отправка
    изменений»): (remote, True) — правка записи, которую знает сервер: пачка уходит на сервер; (remote, False) —
    только новые записи или правки неотправленных: локально, как «не отправлено»; None — не командный кристалл.
    Пачка пишет в один кристалл: командный вперемешку с другим — BadRequest. Связь из командной записи на запись
    другого кристалла — BadRequest до отправки (её отверг бы и сервер)."""
    from . import sync

    if conn.execute("SELECT to_regclass('sync_known')").fetchone()[0] is None or \
            conn.execute("SELECT 1 FROM remote WHERE crystal IS NOT NULL LIMIT 1").fetchone() is None:
        return None
    homes: set = set()
    forward = False
    if crystal is not None:
        homes.add(crystal)
    for proposal in proposals if isinstance(proposals, list) else []:
        record_id = proposal.get("record_id") if isinstance(proposal, dict) else None
        if record_id is None:
            homes.add(crystal or crystals.main_id(conn))
            continue
        try:
            row = conn.execute("SELECT a.crystal, EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = a.id) FROM atom a "
                               "WHERE a.id = %s", (uuid.UUID(str(record_id)),)).fetchone()
        except ValueError:
            continue
        if row is not None:
            homes.add(row[0])
            forward = forward or row[1]
    remotes = {h: sync.by_crystal(conn, h) for h in homes}
    team_homes = [h for h, r in remotes.items() if r is not None]
    if not team_homes:
        return None
    if len(homes) > 1:
        raise BadRequest("a batch writes into one crystal: a cloud crystal cannot be written together with another")
    remote = remotes[team_homes[0]]
    # links alone go to the server only when it knows both ends of every link; a link from a record not sent yet
    # stays here and leaves with the next exchange
    known = not proposals and isinstance(links, list) and bool(links)
    for i, link in enumerate(links if isinstance(links, list) else []):
        for end in ("dst", "src"):
            ref = link.get(end) if isinstance(link, dict) else None
            if not isinstance(ref, str) or not ref.startswith(("atm:", "ent:")):
                known = False
                continue
            try:
                _, target = records.resolve(conn, ref, remote.crystal)
            except records.RecordError:
                known = False
                continue
            home = conn.execute("SELECT crystal FROM atom WHERE id = %s", (target,)).fetchone()[0]
            if home != remote.crystal:
                raise BadRequest(f"links[{i}].{end}: a record of a cloud crystal cannot link to a record of another "
                                 "crystal — publish that record into the cloud crystal first",
                                 code="different_crystals")
            if known and not conn.execute("SELECT 1 FROM sync_known WHERE ref = %s", (target,)).fetchone():
                known = False
    # links alone between records the server knows: the server writes them, like an edit of such a record
    return remote, forward or known


def submit(conn: psycopg.Connection, store: ObjectStore, docs: Path | None, *, agent: str, proposals, links=None,
           reason=None, activity: uuid.UUID | None = None, provider=None, client_key=None, crystal=None,
           routed: bool = False, inferred_destination: bool = False, person_status: str = "verified",
           quotes: str = "strict", typed: bool = False, signer: uuid.UUID | None = None,
           together: dict | None = None, room_base: bool = False, outside: bool = False, tidy: bool = False,
           from_copy: bool = False, pasted=None) -> dict:
    """submit with an optional client_key (capture idempotency, migration 0016): the first accepted batch under
    the key stores its response; a repeat with the same agent and body returns it with replayed: true and writes
    nothing; the same key with another body or agent — ReceiptConflict. Concurrent repeats wait on an advisory
    lock of the key. A rejected batch stores no receipt (its rejected changeset is still kept).

    crystal — the crystal of the new records of the batch (amemo.crystals); None — the main one. It is checked
    before the batch: no such crystal — CrystalError not_found, a merged one — retired.

    net-11: `signature` of a proposal is taken out before anything else (a repeat must be the same request, and a
    signature differs every time) and kept on the revision it signs (text_signatures.keep; signer — the person of
    the token on a team server). typed — the person typed the texts in the editor of their own service
    (http_v1.submit after session.person_only, drafts.deliver): the batch is marked written_here author, and an edit
    of a cloud record leaves signed as author. pasted — with typed: the places of the pieces that were pasted into the
    text, [[from, to], …] in characters; they are kept with that mark (text_signatures.written) and change nothing else.

    room_base — a shared text (http_live.save): base_revision was set by its room, not by the request, so the receipt
    leaves it out (and an atm: before record_id): a repeat of the request is the same batch.

    outside — set by an entrance for programs (the tool amemo_submit, POST /submit, amemo submit): how a program
    wrote its records is checked too (check/writing.py). A caller inside the service leaves it off. An edit sent on
    to a team server is checked there, by its own entrance.

    tidy — set by the same entrances, for Catalyst's own runs too: the layout of a text a program wrote is tidied
    (textform.py), never a person's. A signed text stays letter for letter, so an edit sent on to a team server is
    tidied here, before it is signed.

    from_copy — the request came from a member's copy (session.from_copy): a card edit keeps the fields a copy never
    sends (_whole_card)."""
    signatures, proposals = _take_signatures(proposals)
    pasted = _pasted(pasted)
    tidy = tidy and not signatures
    crystal = _crystal(conn, crystal)
    from . import cloud_scope, visibility
    if visibility.current() is not None:
        allowed = visibility.current()
        if crystal is not None and crystal not in allowed:
            raise Missing("no such crystal")
        for proposal in proposals if isinstance(proposals, list) else ():
            if not isinstance(proposal, dict):
                continue
            rid = proposal.get("record_id")
            if rid is None:
                if visibility.current_atoms() is not None:
                    raise Forbidden("the destination is outside the delegated scope")
                if (crystal or crystals.main_id(conn)) not in allowed:
                    raise rights.shut_place()
            else:
                records.resolve(conn, f"atm:{rid}")
        # облачный вызов: правка видимой записи не теряет ссылок на скрытые записи, которых чат не видел (NEW-8)
        proposals = cloud_scope.keep_hidden(conn, proposals)
    if crystal is None and proposals == [] and not routed:
        crystal = _links_home(conn, links)
    if crystal is not None:
        crystals.require_active(conn, crystal)
        # подключённый командный кристалл с ролью reader или отозванной связью: запись отказывает здесь, а не только
        # при отправке на сервер — привязка проекта и явный crystal не пишут туда, где человек только читает
        from . import binding
        why = binding.refusal(conn, crystal)
        if why is not None:
            raise why
    if not routed:
        _may_write(conn, crystal, proposals, links)
    route = None if routed else _sync_route(conn, crystal, proposals, links)
    if route is not None:
        from . import sync
        remote, forward = route
        if forward:
            from . import textform
            addresses = {}
            # путь источника — файл этого устройства: сервер прочёл бы под этим путём свой файл. Правка записи,
            # которая уже на сервере, ссылается на файлы командного кристалла (obj:); новый файл — с новой записью
            for i, proposal in enumerate(proposals):
                payload = proposal.get("payload") if isinstance(proposal, dict) else None
                # человек сошлётся и на свою личную запись: его текст из-за ссылки не возвращается, как и здесь
                if isinstance(payload, dict) and not agent.startswith("person:") and \
                        (refs := list(textform.links(payload))):
                    added = cloud_scope.added_links(conn, proposal, refs)
                    if targets := [link for link in added if not link.ref.startswith("@")]:
                        addresses[i] = targets
                    if any(link.ref.startswith("@") for link in added) and \
                            not sync.server_has(conn, remote.crystal, "batch_text_links"):
                        raise BadRequest("This server needs the record first. Create it in this crystal, "
                                         "then link it by its atm: id.")
                for j, source in enumerate((payload or {}).get("sources") or []):
                    if isinstance(source, dict) and source.get("path") and not source.get("object"):
                        raise BadRequest(f"proposals[{i}].payload.sources[{j}]: an edit of a record already on the team "
                                         "server cites files of the cloud crystal (obj:), not a path on this device — "
                                         "a new file goes with a new record", code="source_new_file")
                # a card leaves in its wire form (cards.wire): a field typed now that the form would cut is refused,
                # never dropped in silence (cards-page-2). Typed now — not in the text the edit began from
                if isinstance(payload, dict) and proposal.get("record_id") and \
                        cards.is_card(payload.get("kind"), payload):
                    lost = cards.cut(payload, sync.card_text(conn, proposal))
                    if lost:
                        raise Rejected(f"proposals[{i}].payload.bib: these fields never leave this computer for a "
                                       f"cloud crystal: {', '.join(lost)}", code="card_home_field")
            if addresses:
                # До подстановки серверных id: у записи должна быть версия в этом кристалле.
                cloud_scope.check_text_links(conn, proposals, addresses, crystal=remote.crystal, agent=agent)
            if tidy and not agent.startswith("person:"):
                proposals = _tidy_texts(conn, proposals)
            # правка записи, которая уже на сервере: только со связью, ответ — сервера; копия догоняет сразу
            # a shared text (spec «Сейчас», «Запись общего текста»): together {room, version} goes to the server as
            # it is (the base is the room's, not renumbered); the field room — a text written together, now saved
            # alone — never leaves this computer. Either one means: no signature of the person
            shared_text = any(isinstance(p, dict) and ("room" in p or "together" in p) for p in proposals)
            # a text saved alone that names its frozen room version goes with room and room_version to a server
            # that takes them (together_alone, read-8 live-witness-2); an older server gets neither
            alone_ok = getattr(remote, "crystal", None) is not None and sync.server_has(conn, remote.crystal,
                                                                                    "together_alone")
            proposals = [{k: v for k, v in p.items()
                          if not (k == "room_version" or k == "room") or (alone_ok and "room_version" in p)}
                         if isinstance(p, dict) else p for p in proposals]
            # words of others that the server lost go first, as theirs: the person signs only what they wrote themselves
            alone = shared_text or not agent.startswith("person:") or \
                sync.lost_first(conn, remote, proposals, agent=agent)
            proposals = sync.card_edits(conn, remote, proposals, agent=agent)
            body = {"proposals": sync.server_numbers(conn, proposals), "links": links or [], "reason": reason,
                    **({"client_key": client_key} if client_key else {})}
            sign_as = None if shared_text else \
                "author" if typed and alone else "agent" if agent.startswith("model:") else "sender"
            # before the request: the exchange beside may bring the new text of a card before its answer is read
            noted = sync.own_home_left(conn, remote, proposals, agent=agent) if agent.startswith("person:") else []
            result = None
            try:
                result = sync.forward(conn, remote, "POST", "/api/v1/submit", body, agent=agent, sign_as=sign_as)
            finally:
                sync.own_home_saved(conn, noted, result)
            # sent from here, also a shared text (not signed): the copy that comes back is still this person's
            if isinstance(result, dict) and result.get("changeset_id"):
                from . import text_signatures
                text_signatures.written(conn, _state_id(result["changeset_id"]), "sent", pasted if typed else None)
            _catch_up(conn, remote, store)
            return result
        with sync.local_writes(conn, remote):
            return submit(conn, store, docs, agent=agent, proposals=proposals, links=links, reason=reason,
                          activity=activity, provider=provider, client_key=client_key, crystal=crystal, routed=True, inferred_destination=inferred_destination,
                          person_status=person_status, quotes=quotes, typed=typed, outside=outside, tidy=tidy,
                          pasted=pasted)
    since = datetime.now(timezone.utc)
    if client_key is None:
        try:
            result = _submit(conn, store, docs, agent=agent, proposals=proposals, links=links, reason=reason,
                             activity=activity, provider=provider, crystal=crystal, person_status=person_status,
                             quotes=quotes, together=together, room_base=room_base, outside=outside, tidy=tidy,
                             from_copy=from_copy)
            _after_submit(conn, result, signatures, typed=typed, agent=agent, signer=signer, crystal=crystal,
                          pasted=pasted)
        except CheckRejected:
            _quoted_files(conn, store, proposals, since, agent=agent)
            raise
        _quoted_files(conn, store, proposals, since, agent=agent)
        return result
    if not isinstance(client_key, str) or not CLIENT_KEY.fullmatch(client_key):
        raise BadRequest("client_key: 8-200 characters of A-Z, a-z, 0-9, ':', '_', '.', '-' are required")
    # the crystal is part of the batch only when given: digests of receipts written before it stay the same
    asked = [{**{k: v for k, v in p.items() if k != "base_revision"},
              "record_id": str(p.get("record_id")).split(":")[-1]} if isinstance(p, dict) else p
             for p in proposals] if room_base else proposals
    digest = hashlib.sha256(json.dumps({"proposals": asked, "links": links or [], "reason": reason,
                                        **({"crystal": str(crystal)} if crystal is not None and not inferred_destination else {})},
                                       sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()
    rejected = None
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 16))", (client_key,))
        row = conn.execute("SELECT agent, digest, response FROM submit_receipt WHERE client_key = %s",
                           (client_key,)).fetchone()
        if row is not None:
            if (row[0], row[1]) != (agent, digest):
                raise ReceiptConflict(f"client_key {client_key!r} was already used for another batch")
            return {**row[2], "replayed": True}
        try:
            result = _submit(conn, store, docs, agent=agent, proposals=proposals, links=links, reason=reason,
                             activity=activity, provider=provider, crystal=crystal, person_status=person_status,
                             quotes=quotes, together=together, room_base=room_base, outside=outside, tidy=tidy,
                             from_copy=from_copy)
            _after_submit(conn, result, signatures, typed=typed, agent=agent, signer=signer, crystal=crystal,
                          pasted=pasted)
        except CheckRejected as e:
            rejected = e
        else:
            conn.execute("INSERT INTO submit_receipt (client_key, agent, digest, response) VALUES (%s, %s, %s, %s)",
                         (client_key, agent, digest, Jsonb(result)))
    _quoted_files(conn, store, proposals, since, agent=agent)
    if rejected is not None:
        raise rejected
    return result


def _tidy_texts(conn, proposals: list) -> list:
    """Edits of a program with the layout of their texts tidied, as the check does it for a record written here."""
    from . import cards, textform
    out = []
    for p in proposals:
        payload, base = (p.get("payload"), p.get("base_revision")) if isinstance(p, dict) else (None, None)
        if isinstance(payload, dict) and type(base) is int and not cards.is_card(payload.get("kind"), payload):
            row = conn.execute("SELECT id, payload FROM atom_revision WHERE atom_id = %s AND n = %s",
                               (_state_id(p.get("record_id")), base)).fetchone()
            if row is not None:
                p = {**p, "payload": textform.tidied(payload, verbatim.overlay(conn, "atom", *row))[0]}
        out.append(p)
    return out


def _may_write(conn, crystal: uuid.UUID | None, proposals, links) -> None:
    """The rights of an agent over a whole batch before anything of it is written (rights.require): the records it
    edits, the crystal of its new records, the records its links start at, and the far end of a link that changes it
    («supersedes»). One closed crystal refuses the batch. The person has no such limit."""
    if rights.writable() is None:
        return
    asked = [p for p in proposals if isinstance(p, dict)] if isinstance(proposals, list) else []
    changed = [str(p["record_id"]) for p in asked if p.get("record_id") is not None]
    for link in links if isinstance(links, list) else ():
        if isinstance(link, dict):
            changed += [str(link.get("src")), *([str(link.get("dst"))] if link.get("rel") == "supersedes" else [])]
    found = []
    for ref in changed:
        try:
            found.append(records.resolve(conn, ref if ref.startswith(("atm:", "ent:")) else f"atm:{ref}", crystal,
                                         follow_merge=True)[1])
        except records.RecordError:
            continue                      # a record of this batch or a wrong reference: the check answers in its words
    rights.require_records(conn, found)
    if any(p.get("record_id") is None for p in asked):
        rights.require(conn, [crystal or crystals.main_id(conn)])


def _quoted_files(conn, store, proposals: list, since: datetime, *, agent: str) -> None:
    """A file this batch brought into amemo by its path has a card at once (cards_fill.quoted), also when the check
    rejected the batch: the file is in amemo already."""
    from . import cards_fill
    paths = []
    for proposal in proposals:
        payload = proposal.get("payload") if isinstance(proposal, dict) else None
        listed = payload.get("sources") if isinstance(payload, dict) else None
        paths += [s["path"] for s in (listed if isinstance(listed, list) else ())
                  if isinstance(s, dict) and isinstance(s.get("path"), str) and not s.get("object")]
    cards_fill.quoted(conn, store, paths, since, agent=agent)


def _signature_check(conn, revision) -> dict:
    """net-11: {"check": {mark, why, date}} у автора показанной ревизии, когда пометка есть; иначе ничего."""
    from . import text_signatures
    got = text_signatures.check(conn, revision)
    return {"check": got} if got is not None else {}


def _take_signatures(proposals):
    """(signatures, proposals): `signature` of each proposal taken out, by its record_id; the proposals without it.
    A body that is not a list stays as it is (the check refuses it)."""
    if not isinstance(proposals, list):
        return {}, proposals
    signatures: dict[str, tuple[dict, object]] = {}
    out = []
    for p in proposals:
        if isinstance(p, dict) and "signature" in p:
            if isinstance(p.get("record_id"), str) and isinstance(p["signature"], dict):
                signatures[p["record_id"]] = (p["signature"], p.get("base_revision"))
            p = {k: v for k, v in p.items() if k != "signature"}
        out.append(p)
    return signatures, out


PASTED_MAX = 200                    # places of pasted text in one batch, no more


def _pasted(value) -> list | None:
    if value in (None, []):
        return None
    if not isinstance(value, list) or len(value) > PASTED_MAX or not all(
            isinstance(p, list) and len(p) == 2 and all(type(x) is int for x in p) and 0 <= p[0] < p[1]
            for p in value):
        raise BadRequest(f"pasted: at most {PASTED_MAX} places [from, to] of the text are required")
    return value


def _after_submit(conn, result: dict, signatures: dict, *, typed: bool, agent: str, signer, crystal,
                  pasted=None) -> None:
    """net-11, in the transaction of the batch: written_here author for a batch the person typed; signatures that
    came with an edit kept on the revisions written (kept or refused in result['signatures'])."""
    from . import text_signatures
    changeset = _state_id(result.get("changeset_id"))
    if typed and changeset:
        text_signatures.written(conn, changeset, "author", pasted)
    if not signatures:
        return
    answers: dict[str, str] = {}
    for rec in result.get("records") or []:
        given = signatures.get(rec.get("record_id"))
        if given is None:
            continue
        envelope, base_n = given
        row = conn.execute("SELECT payload FROM atom_revision WHERE id = %s", (rec["revision_id"],)).fetchone()
        if row is None:
            continue
        # base — the revision the edit was made from (base_revision is its number here)
        got = conn.execute("SELECT id FROM atom_revision WHERE atom_id = %s AND n = %s",
                           (rec["record_id"], base_n)).fetchone() \
            if type(base_n) is int else None
        base = got[0] if got else None
        answers[rec["revision_id"]] = text_signatures.keep(
            conn, uuid.UUID(rec["revision_id"]), envelope, record=rec["record_id"], base=base, wire_body=row[0],
            person=signer, crystal=crystal, agent_token=not agent.startswith("person:"))
    if answers:
        result["signatures"] = answers


CREDIT_INPUT_FIELDS = frozenset({"credit", "writer", "role", "writer_role", "evidence", "observed_model",
                                 "effort", "run_id", "restored_from"})


def _submit(conn: psycopg.Connection, store: ObjectStore, docs: Path | None, *, agent: str, proposals, links=None,
            reason=None, activity: uuid.UUID | None = None, provider=None,
            crystal: uuid.UUID | None = None, person_status: str = "verified", quotes: str = "strict",
            together: dict | None = None, room_base: bool = False, outside: bool = False, tidy: bool = False,
            from_copy: bool = False) -> dict:
    """Submitted: check.submit пакета от агента сессии (агент в теле не принимается — его здесь и нет).

    proposals — [{target, payload, record_id?, base_revision?, distinct_from?}], links — тела связей, reason — причина
    пакета. distinct_from — [{ref, reason}]: «это другая вещь» (спецификация дубликатов); агент-модель без него не
    создаёт запись вещи с названием действующей записи того же вида (same_thing, отказ 422). Строки тел и reason
    проходят private.strip до проверки: вырезанное не попадает в ревизию, о каждом поле — предупреждение
    private_removed в warnings (ref — @имя записи или proposals[i], links[i]; path — путь поля). Строка, похожая
    на секрет (private.secret_like), записывается как есть, с предупреждением secret_like без значения. Отказ
    проверки — CheckRejected (422) с issues; ошибка провайдера эмбеддингов только ослабляет уровень 4 (degraded
    отчёта)."""
    links = [] if links is None else links
    if not isinstance(links, list):
        raise BadRequest("links: a list of link bodies is required")
    # a batch of links alone links existing records (a decision answers a question)
    if not isinstance(proposals, list) or not (proposals or links):
        raise BadRequest("proposals: a non-empty list of proposals [{target, payload, record_id?}] is required")
    warnings: list[dict] = []
    names: set[str] = set()
    items = []
    for i, proposal in enumerate(proposals):
        where = f"proposals[{i}]"
        if not isinstance(proposal, dict):
            raise BadRequest(f"{where}: an object {{target, payload, record_id?}} is required")
        payload, target = proposal.get("payload"), _str(proposal.get("target"), f"{where}.target")
        _no_forged_origin(payload, proposal.get("record_id"), where)
        ref = payload.get("ref") if isinstance(payload, dict) else None
        named = isinstance(ref, str) and level1.NAME.fullmatch(ref) is not None
        label = ref if named and ref not in names else f"proposals[{i}]"   # @имя — по правилу уровня 1 проверки
        if named and target in TARGETS:
            names.add(ref)
        removed: list[str] = []
        found: list[tuple[str, list[str]]] = []
        payload = _scrub(payload, f"{where}.payload", removed, strip=True, secrets=found)
        warnings += _private_removed(label, removed) + _secret_like(label, found)
        record_id = _scrub(proposal.get("record_id"), f"{where}.record_id", [], strip=False)
        base = _int(proposal.get("base_revision"), f"{where}.base_revision", low=1)
        if base is not None and record_id is None:
            raise BadRequest(f"{where}.base_revision: only an edit (with record_id) starts from a revision")
        restore = _int(proposal.get("restore_revision"), f"{where}.restore_revision", low=1)
        if restore is not None and (base is None or not agent.startswith("person:")):
            raise BadRequest(f"{where}.restore_revision: restoring requires a person and base_revision")
        if CREDIT_INPUT_FIELDS.intersection(proposal):
            raise BadRequest(f"{where}: the service assigns revision credit")
        home_removed = proposal.get("home_removed")
        if home_removed is not None and not cards.home_names(home_removed):
            raise BadRequest(f"{where}.home_removed: a list of field names is required")
        if from_copy and base is not None and agent.startswith("person:"):
            payload = _whole_card(conn, payload, record_id, base, restore, home_removed or ())
        distinct = proposal.get("distinct_from")
        if distinct is not None:
            removed = []
            distinct = _scrub(distinct, f"{where}.distinct_from", removed, strip=True, secrets=[])
            warnings += _private_removed(label, removed)
        items.append(check.Proposal(target=target, payload=payload, record_id=record_id, base_revision=base,
                                    distinct_from=distinct, restore_revision=restore,
                                    together=(together or {}).get(len(items))))
    bodies = []
    for i, link in enumerate(links):
        removed, found = [], []
        bodies.append(_scrub(link, f"links[{i}]", removed, strip=True, secrets=found))
        warnings += _private_removed(f"links[{i}]", removed) + _secret_like(f"links[{i}]", found)
    if _str(reason, "reason") is not None:
        cleaned = private.strip(reason)
        if cleaned != reason:
            warnings += _private_removed("", ["reason"])
        if kinds := private.secret_like(cleaned):
            warnings += _secret_like("", [("reason", kinds)])
        reason = cleaned or None
    # сервер команды: правка от устаревшей ревизии — расхождение, а не отказ (спецификация синхронизации)
    # a shared text is written from its room's base only, whether or not another's letters are in it (room_base):
    # stale is a refusal (409 room_moved, http_v1.submit), not a divergence
    on_stale = "diverge" if team.initialised(conn) and together is None and not room_base else "reject"
    # агент-модель не создаёт вторую запись той же вещи (спецификация дубликатов): отказ same_thing; человек — подсказка
    same_thing = "refuse" if agent.startswith("model:") else "warn"
    result = check.submit(conn, store, docs, items, bodies, agent=agent, activity=activity, reason=reason,
                          provider=provider, on_semantic_error="skip", crystal=crystal, on_stale=on_stale,
                          same_thing=same_thing, person_status=person_status, quotes=quotes, outside=outside,
                          tidy=tidy)
    if result.state == "rejected":
        issues = [_issue(issue) for issue in result.report["issues"]]
        errors = [issue for issue in issues if issue["severity"] == "violation"]
        first = errors[0] if errors else None
        message = f"the automatic check rejected the batch, errors: {len(errors)}"
        if first is not None:
            message += f"; first: {first['ref']}{': ' + first['path'] if first['path'] else ''}: {first['message']}"
        raise CheckRejected(message, changeset_id=str(result.changeset_id), issues=issues, warnings=warnings)
    written = []
    for rec in result.records:
        ref = f"atm:{rec['record_id']}"
        written.append({"label": _proposal_label(rec["label"]), "ref": ref, "target": "atom",
                        "record_id": str(rec["record_id"]), "revision_id": str(rec["revision_id"]),
                        "created": rec["created"], "status": rec["status"], "review_state": rec["review_state"]})
    queued = [{"id": str(q["id"]), "reason": q["reason"], "label": _proposal_label(q["label"]),
               "ref": f"atm:{q['record_id']}",
               "record_id": str(q["record_id"])} for q in result.queued]
    return {"changeset_id": str(result.changeset_id), "complete": result.complete, "records": written,
            "queued": queued, "report": _report(result.report), "warnings": warnings}


def _whole_card(conn, payload, record_id, base: int, restore: int | None, removed):
    """Правка карточки, которую человек прислал из своей копии: поля, которых копия не шлёт, — из текста ревизии, от
    которой он начал (cards.filled), кроме названных в home_removed. Возврат прежней ревизии — её текст, как он был.
    Программам это не нужно: их правка карточки — заплатка (check._card_patches), лишнего она не стирает."""
    if not isinstance(payload, dict) or not cards.is_card(payload.get("kind"), payload):
        return payload
    row = conn.execute("SELECT id, payload FROM atom_revision WHERE atom_id = %s AND n = %s",
                       (_state_id(str(record_id).split(":")[-1]), restore or base)).fetchone()
    if row is None:
        return payload
    return cards.filled(verbatim.overlay(conn, "atom", *row), payload, () if restore else removed)


def _report(report: dict) -> dict:
    """Отчёт amem.check/1 для ответа: метки items[i] в where замечаний и в label записей — proposals[i], как в
    records, queued и 422 (в changeset.check_report отчёт остаётся как записан)."""
    def where(text: str) -> str:
        head, sep, rest = text.partition(": ")
        return _proposal_label(head) + sep + rest
    out = dict(report)
    out["issues"] = [{**issue, "where": where(issue["where"])} for issue in report.get("issues", [])]
    if "records" in report:
        out["records"] = [{**rec, "label": _proposal_label(rec["label"])} for rec in report["records"]]
    return out


# --- подборки (AMEMO_STATE/bundles, AMEMO_STATE/uploads) ---
#
# Экспорт и загрузка лежат в папке состояния службы: <state>/bundles/<id>/ (bundle.zip, у антологии report.html)
# и <state>/uploads/<id>/bundle (распакованная один раз загрузка); id — UUIDv7, по нему ищется только своя
# папка. meta.json пишется последним: папка без него — недописанная и не видна. В meta.json — владелец (кто сделал или загрузил: агент локальной
# службы или токен общей), время создания и имя файла для скачивания. Чужая подборка отвечает так же, как
# несуществующая (Missing, 404), — о чужом не сообщается даже то, что оно есть.
#
# Срок хранения — BUNDLE_TTL (24 часа) от создания. Старое удаляет sweep: служба зовёт его при запуске и раз в час,
# а обращение к просроченной подборке удаляет её сразу (Missing) — срок не зависит от того, успел ли пройти sweep.
# Часы — _now(): время создания пишется по ним же, и тесты подменяют их. Отрицательный возраст (часы ушли назад)
# не считается просрочкой.
#
# Предел места (quota, AMEMO_STATE_QUOTA) — на владельца: его живые подборки и загрузки вместе (state_usage). Экспорт
# и загрузка, после которых занятое превысило бы предел, удаляют сделанное и отвечают QuotaExceeded (507); служба
# ещё и обрывает приём загрузки, как только файл перерос остаток (upload_room). Одновременные запросы одного
# владельца могут вместе ненадолго перешагнуть предел — он защищает диск от накопления, а не от гонки.

BUNDLE_TTL = 24 * 3600              # с; подборка и загрузка живут сутки
BUNDLES, UPLOADS = "bundles", "uploads"
BUNDLE_FILE, REPORT_FILE, META_FILE = "bundle.zip", "report.html", "meta.json"
UPLOAD_DIR = "bundle"               # распакованная загрузка: inspect и import_ читают её без второй распаковки
TITLE_MAX = 200                     # знаков в заголовке антологии
FILENAME_MAX = 100                  # знаков в имени файла для скачивания (без .zip)
SELECTION_FIELDS = ("crystals", "tags", "tags_mode", "project", "projects", "kinds", "entity_classes", "refs",
                    "authors", "statuses", "since", "include_private")
_PART = re.compile(r"\.[0-9a-f-]{36}\.part")       # недокачанная загрузка: .<id>.part


def _now() -> float:
    return time.time()


def _jsonable(value):
    """Выдача библиотеки (UUID, datetime в глубине) — в типы JSON."""
    return json.loads(json.dumps(value, ensure_ascii=False, default=str))


def _state_id(value) -> str | None:
    """Канонический id подборки или загрузки; не UUID — None (ответ «нет такой», а не разбор чужого пути)."""
    if not isinstance(value, str) or "\x00" in value:
        return None
    try:
        return str(uuid.UUID(value))
    except ValueError:
        return None


def _read_meta(folder: Path) -> dict | None:
    try:
        meta = json.loads((folder / META_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return meta if isinstance(meta, dict) else None


def _write_meta(folder: Path, meta: dict) -> None:
    """meta.json — последним и целиком (через временный файл): папка без него не видна."""
    part = folder / f".{META_FILE}.part"
    part.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    part.replace(folder / META_FILE)


def _expired(created, now: float) -> bool:
    return isinstance(created, (int, float)) and now - created > BUNDLE_TTL


def _remove(path: Path) -> None:
    if path.is_symlink() or not path.is_dir():
        path.unlink(missing_ok=True)
    else:
        shutil.rmtree(path, ignore_errors=True)


def _stored(state: Path, kind: str, value, owner: str) -> tuple[Path, dict]:
    """Папка своей подборки (kind=BUNDLES) или загрузки (UPLOADS) и её meta; нет, чужая, просрочена — Missing."""
    what = "bundle" if kind == BUNDLES else "upload"
    missing = Missing(f"the {what} {str(value)[:80]!r} is gone: it is kept for a day, make it again")
    bid = _state_id(value)
    if bid is None:
        raise missing
    folder = Path(state) / kind / bid
    if folder.is_symlink() or not folder.is_dir():
        raise missing
    meta = _read_meta(folder)
    if meta is None or not isinstance(meta.get("owner"), str) \
            or not hmac.compare_digest(meta["owner"].encode(), owner.encode()):
        raise missing
    if _expired(meta.get("created_at"), _now()):
        _remove(folder)
        raise missing
    return folder, meta


def _size(path: Path) -> int:
    """Байт в обычных файлах папки (без перехода по ссылкам); исчезнувшее по ходу — не считается."""
    total = 0
    for top, _, files in os.walk(path, followlinks=False):
        for name in files:
            try:
                total += os.lstat(os.path.join(top, name)).st_size
            except OSError:
                pass
    return total


def state_usage(state: Path, owner: str) -> int:
    """Сколько байт заняли живые подборки и загрузки владельца в <state>/bundles и <state>/uploads."""
    now, total = _now(), 0
    for kind in (BUNDLES, UPLOADS):
        try:
            entries = list((Path(state) / kind).iterdir())
        except OSError:
            continue
        for entry in entries:
            if _state_id(entry.name) != entry.name or entry.is_symlink() or not entry.is_dir():
                continue
            meta = _read_meta(entry)
            if meta is None or meta.get("owner") != owner or _expired(meta.get("created_at"), now):
                continue
            total += _size(entry)
    return total


def _mib(size: int) -> str:
    return f"{size / (1 << 30):.1f} GiB" if size >= 1 << 30 else f"{size / (1 << 20):.1f} MiB"


def quota_exceeded(used: int, quota: int, what: str) -> QuotaExceeded:
    return QuotaExceeded(f"{what}: bundles and uploads of this login would take more than the limit of {_mib(quota)} "
                         f"({_mib(used)} is already taken); old ones are removed in a day — wait, narrow the selection "
                         f"or raise AMEMO_STATE_QUOTA")


def upload_room(state: Path, owner: str, quota: int | None) -> int | None:
    """Сколько байт ещё можно загрузить владельцу (None — предела нет); места нет — QuotaExceeded."""
    if quota is None:
        return None
    used = state_usage(state, owner)
    if used >= quota:
        raise quota_exceeded(used, quota, "bundle upload")
    return quota - used


def _within_quota(state: Path, owner: str, quota: int | None, folder: Path, what: str) -> None:
    """Новая папка folder (ещё без meta, в state_usage не входит) вместе с прочими — в пределе, иначе
    QuotaExceeded (папку удаляет вызывающий)."""
    if quota is None:
        return
    used = state_usage(state, owner)
    if used + _size(folder) > quota:
        raise quota_exceeded(used, quota, what)


def bundle_sweep(state: Path) -> int:
    """Удалить подборки и загрузки старше BUNDLE_TTL (и недописанные — по времени изменения); сколько удалено.
    Удаляются только свои имена (UUID, .<UUID>.part): чужие файлы в папке состояния не трогаются."""
    now, removed = _now(), 0
    for kind in (BUNDLES, UPLOADS):
        root = Path(state) / kind
        try:
            entries = list(root.iterdir())
        except OSError:
            continue
        for entry in entries:
            if _state_id(entry.name) != entry.name and not _PART.fullmatch(entry.name):
                continue
            meta = None if entry.is_symlink() or not entry.is_dir() else _read_meta(entry)
            created = (meta or {}).get("created_at")
            if not isinstance(created, (int, float)):
                try:
                    created = entry.lstat().st_mtime
                except OSError:
                    continue
            if _expired(created, now):
                _remove(entry)
                removed += 1
    return removed


def _selection(conn: psycopg.Connection, value) -> bundle.Selection:
    """bundle.Selection из тела запроса (схема Selection): {} — вся база; неизвестное поле — BadRequest (опечатка
    в условии иначе тихо выгрузила бы всё)."""
    if value is None:
        raise BadRequest("selection: a selection object is required ({} — the whole crystal)")
    if not isinstance(value, dict):
        raise BadRequest(f"selection: an object is required, not {type(value).__name__}")
    unknown = sorted(set(value) - set(SELECTION_FIELDS))
    if unknown:
        raise BadRequest(f"selection: unknown fields {', '.join(map(str, unknown))}; allowed are "
                         f"{', '.join(SELECTION_FIELDS)}")
    project = _str(value.get("project"), "selection.project")
    if project is not None:
        project = _atm(_ref(project, "selection.project"))
    lists = {name: tuple(_codes(value.get(name), f"selection.{name}") or ())
             for name in ("crystals", "tags", "projects", "kinds", "entity_classes", "refs", "authors")}
    for ref in lists["refs"]:
        _ref(ref, "selection.refs")
    lists["crystals"] = tuple(str(_crystal(conn, crystal)) for crystal in lists["crystals"])
    lists["projects"] = tuple(_atm(_ref(ref, "selection.projects")) for ref in lists["projects"])
    _author(lists["authors"], "selection.authors")
    statuses = _codes(value.get("statuses"), "selection.statuses")
    unknown = sorted(set(statuses or ()) - set(STATUSES))
    if unknown:
        raise BadRequest(f"selection.statuses: unknown statuses {', '.join(unknown)}")
    return bundle.Selection(**lists, project=project, statuses=tuple(statuses or bundle.DEFAULT_STATUSES),
                            tags_mode=_enum(value.get("tags_mode"), "selection.tags_mode", ("any", "all")) or "any",
                            since=_moment(value.get("since"), "selection.since"),
                            include_private=_bool(value.get("include_private"), "selection.include_private",
                                                  default=False))


def _filename(title: str | None, bid: str) -> str:
    """Имя zip для скачивания: заголовок антологии без знаков, опасных в имени файла, иначе amemo-<id>."""
    name = unicodedata.normalize("NFC", title or "")
    name = "".join(ch if ch.isalnum() or ch in " -_.()" else "_" for ch in name)
    name = re.sub(r"_+", "_", re.sub(r"\s+", " ", name)).strip(" ._")[:FILENAME_MAX].strip(" ._")
    return f"{name or 'amemo-' + bid}.zip"


def bundle_export(conn: psycopg.Connection, store: ObjectStore, state: Path, *, agent: str, owner: str,
                  selection, with_files=None, with_packs=None, anthology=None, title=None, notes_format=None,
                  notes_lang=None, quota: int | None = None, crystal=None, person: str | None = None,
                  leave_out=None) -> dict:
    """Подборка в <state>/bundles/<id>: bundle.export по selection или, с anthology, антология (anthology.export,
    title — заголовок отчёта). Ответ — id, summary (counts, packs по именам, with_files, with_packs, selection,
    created_at, warnings; missing_files, missing_names и left — чего в файле нет, bundle.told) и has_report; ссылки на
    скачивание и отчёт добавляет служба. Отказ библиотеки — BundleError. owner — чья папка состояния, person — чьи
    записи «mine» в selection.authors. leave_out — оставить дома записи, которые ведут к личным или отклонённым.
    quota — предел места владельца (байт): подборка сверх него удаляется, QuotaExceeded. notes_format «markdown» —
    заметки .md по папкам и файлы источников под исходными именами (notes_md), notes_lang — их язык."""
    sel = _selection(conn, selection)
    leave_out = _bool(leave_out, "leave_out", default=False)
    fmt = _str(notes_format, "format") or "bundle"
    if crystal is not None:
        crystal = _crystal(conn, crystal)
        if not crystal or selection or fmt != "bundle" or anthology or leave_out:
            raise BadRequest("select one crystal without filters for its full export")
        with_files = True
    if fmt not in ("bundle", "markdown"):
        raise BadRequest(f"format {fmt!r}: bundle or markdown is required")
    md_lang = _str(notes_lang, "lang") or "ru"
    if md_lang not in notes_md.DIRS:
        raise BadRequest(f"lang {md_lang!r}: {' or '.join(notes_md.DIRS)} is required")
    files = _bool(with_files, "with_files", default=False)
    packs_ = _bool(with_packs, "with_packs", default=False)
    is_anthology = _bool(anthology, "anthology", default=False)
    title = _str(title, "title")
    if title is not None and len(title) > TITLE_MAX:
        raise BadRequest(f"title: longer than {TITLE_MAX} characters", code="too_long")
    if is_anthology and packs_:
        raise BadRequest("with_packs: an anthology does not copy packs — the receiver needs the same packs")
    if fmt == "markdown" and (is_anthology or packs_):
        raise BadRequest("format markdown: notes go without an anthology and without packs")
    if quota is not None and (used := state_usage(state, owner)) >= quota:
        raise quota_exceeded(used, quota, "bundle export")
    bid = str(uuid7())
    folder = Path(state) / BUNDLES / bid
    folder.mkdir(parents=True)
    try:
        if fmt == "markdown":
            manifest = notes_md.export(conn, store=store, out=folder / BUNDLE_FILE, selection=sel, agent=agent,
                                       with_files=files, lang=md_lang, owner=person, leave_out=leave_out) \
                | {"packs": [], "with_packs": False}
        elif is_anthology:
            title = title or default_anthology_title()
            made = anthology_export(conn, store=store, folder=folder / BUNDLE_FILE, agent=agent, selection=sel,
                                    with_files=files, title=title, owner=person, leave_out=leave_out)
            manifest = made["manifest"]
            (folder / REPORT_FILE).write_text(made["report"], encoding="utf-8")
        else:
            manifest = bundle.export(conn, store=store, folder=folder / BUNDLE_FILE, selection=sel, agent=agent,
                                     with_files=files, with_packs=packs_, crystal=crystal, owner=person,
                                     leave_out=leave_out)
        summary = _jsonable({"format": manifest["format"], "created_at": manifest["created_at"],
                             "counts": manifest["counts"], "packs": [p["name"] for p in manifest["packs"]],
                             "with_files": manifest["with_files"], "with_packs": manifest["with_packs"],
                             "selection": manifest["selection"], "anthology": is_anthology,
                             **{name: manifest[name] for name in ("warnings", "missing_files", "missing_names", "left")
                                if manifest.get(name)}})
        _within_quota(state, owner, quota, folder, "bundle export")
        _write_meta(folder, {"owner": owner, "created_at": _now(), "anthology": is_anthology,
                             "filename": _filename(title or ("amemo-notes" if fmt == "markdown" else None), bid)})
    except BaseException:
        _remove(folder)
        raise
    return {"id": bid, "summary": summary, "has_report": is_anthology}


def bundle_count(conn: psycopg.Connection, *, selection, anthology=None, person: str | None = None,
                 private: bool = False) -> dict:
    """Что взял бы bundle_export по тому же отбору, без файла (bundle.count, anthology.count): records, outdated,
    private. private=False — спрашивает не владелец базы: о личных записях ответ молчит (null)."""
    sel = _selection(conn, selection)
    count = anthology_count if _bool(anthology, "anthology", default=False) else bundle.count
    found = count(conn, sel, owner=person, private=private)
    return {**found, "private": found["private"] if private else None}


@dataclass(frozen=True)
class BundleFile:
    """Файл своей подборки для раздачи: путь и имя для скачивания."""
    path: Path
    filename: str


def bundle_download(state: Path, bundle_id, *, owner: str) -> BundleFile:
    """zip своей подборки; нет, чужая, просрочена — Missing (404)."""
    folder, meta = _stored(state, BUNDLES, bundle_id, owner)
    return BundleFile(folder / BUNDLE_FILE, meta.get("filename") or f"amemo-{folder.name}.zip")


def bundle_report(state: Path, bundle_id, *, owner: str) -> Path:
    """HTML-отчёт своей антологии; у обычной подборки отчёта нет — Missing (404)."""
    folder, _ = _stored(state, BUNDLES, bundle_id, owner)
    report = folder / REPORT_FILE
    if report.is_symlink() or not report.is_file():
        raise Missing(f"the bundle {folder.name} has no report: only an anthology has one (anthology: true)")
    return report


def upload_begin(state: Path) -> tuple[str, Path]:
    """id новой загрузки и временный файл для неё в <state>/uploads (.<id>.part): служба пишет туда тело потоком."""
    bid = str(uuid7())
    root = Path(state) / UPLOADS
    root.mkdir(parents=True, exist_ok=True)
    return bid, root / f".{bid}.part"


def upload_finish(state: Path, upload_id: str, part: Path, *, owner: str, quota: int | None = None,
                  filename: str | None = None) -> dict:
    """Принять докачанный файл загрузки: распаковать один раз в <state>/uploads/<id>/bundle (bundle.unpack — те же
    проверки архива), zip удалить, bundle.inspect по папке и записать владельца; import_ потом идёт по той же папке.
    Не подборка (не zip, нет манифеста, вредный архив) — BundleError (422), и загрузка удаляется. Распакованная
    загрузка сверх предела места владельца (quota) — QuotaExceeded, и она тоже удаляется. Заметки Markdown — один
    .md (filename) или zip без манифеста с .md внутри (хранилище Obsidian, выгрузка notes_md): отчёт notes_md.inspect,
    import_ потом вливает их как заметки. Выгрузки для переноса (POST /migrations): один .enex (filename) — файл в
    папке загрузки как есть; zip с .enex или с частями .zip выгрузки Notion — отчёт _export_report."""
    folder = Path(state) / UPLOADS / upload_id
    try:
        folder.mkdir()
        if filename and filename.lower().endswith(".md") and not zipfile.is_zipfile(part):
            root = folder / UPLOAD_DIR
            root.mkdir()
            os.replace(part, root / (notes_md._safe(Path(filename).stem, "заметка") + ".md"))
        elif filename and filename.lower().endswith(".enex") and not zipfile.is_zipfile(part):
            root = folder / UPLOAD_DIR
            root.mkdir()
            os.replace(part, root / (notes_md._safe(Path(filename).stem, "Evernote") + ".enex"))
        else:
            root = bundle.unpack(part, folder / UPLOAD_DIR)
            Path(part).unlink()
        _within_quota(state, owner, quota, folder, "bundle upload")
        report = _ontology_report(root) or (notes_md.inspect(root) if notes_md.is_notes(root) else
                                            _export_report(root) or bundle.inspect(migrate.unpacked_root(root)[0]))
        _write_meta(folder, {"owner": owner, "created_at": _now(), "filename": filename})
    except BaseException:
        _remove(folder)
        Path(part).unlink(missing_ok=True)
        raise
    return {"upload_id": upload_id, "report": _jsonable(report)}


def _ontology_report(root: Path) -> dict | None:
    """Отчёт загрузки чистого шаблона онтологии (crystal.lock и схема, без манифеста); иначе None. Читает его
    POST /crystals/{id}/ontology/preview с полем upload."""
    from .ontology.lock import LOCK_LIMIT, parse_lock

    root = migrate.unpacked_root(root)[0]
    lock = root / "crystal.lock"
    if (root / "manifest.json").exists() or not lock.is_file() or lock.is_symlink() or lock.stat().st_size > LOCK_LIMIT:
        return None
    try:
        parse_lock(lock.read_bytes())
    except (ValueError, KeyError, TypeError):
        return None            # a file of another program with the same name
    if any(f.name.casefold() != "readme.md" for f in root.rglob("*.md")):
        return None            # notes beside a schema stay notes
    files = sum(1 for f in root.rglob("*") if f.is_file())
    return {"format": "ontology", "counts": {"files": files}, "ok": True, "damaged": [], "unexpected": []}


def ontology_upload(state: Path, upload_id, owner: str) -> tuple[str, str]:
    """crystal.lock и схема из своей загрузки (шаблон или полная копия, распакованные bundle.unpack); загрузка
    после чтения удаляется."""
    from .ontology import portable

    folder, _ = _stored(state, UPLOADS, upload_id, owner)
    try:
        return portable.from_folder(folder / UPLOAD_DIR)
    finally:
        _remove(folder)


def _export_report(root: Path) -> dict | None:
    """Отчёт загрузки выгрузки другой программы (не подборки): блокноты Evernote (.enex) или части выгрузки Notion
    (.zip наверху); иначе None — тогда это должна быть подборка."""
    if (root / "manifest.json").is_file():
        return None
    top, _ = migrate.unpacked_root(root)
    enex = [f for f in top.rglob("*.enex") if f.is_file() and not f.is_symlink()]
    parts = [f for f in top.iterdir() if f.suffix.lower() == ".zip" and f.is_file() and not f.is_symlink()]
    if not enex and not parts:
        return None
    return {"format": "enex" if enex else "parts", "counts": {"files": len(enex or parts)}, "ok": True,
            "damaged": [], "unexpected": []}


def bundle_import(conn: psycopg.Connection, store: ObjectStore, state: Path, upload_id, *, agent: str, owner: str,
                  trust=None, dry_run=None, can_write: bool = True, docs: Path | None = None, crystal=None) -> dict:
    """Imported: bundle.import_ своей загрузки. dry_run по умолчанию — да (план без записи). Настоящий импорт
    вливает только человек: он решает, чему из чужой базы верить; модель смотрит план (dry_run) — Forbidden (403).
    Вход только для чтения (can_write=False) смотрит план, настоящий импорт — ReadOnly (403 read_only).
    crystal — кристалл новых записей (и заметок Markdown); None — основной."""
    dry = _bool(dry_run, "dry_run", default=True)
    crystal = _crystal(conn, crystal)
    if crystal is not None:
        crystals.require_active(conn, crystal)
        _not_service(conn, crystal)
    trust = _enum(trust, "trust", bundle.TRUST, default="keep")
    if not dry and not can_write:
        raise ReadOnly(f"the login {agent} is read-only: a trial import is available (dry_run: true)")
    if not dry and not (isinstance(agent, str) and agent.startswith("person:")):
        raise Forbidden(f"only a person (person:) merges a bundle into the crystal, not {agent}: a model can run "
                        f"a trial import (dry_run: true)")
    folder, meta = _stored(state, UPLOADS, upload_id, owner)
    if notes_md.is_notes(folder / UPLOAD_DIR):
        return _jsonable(notes_md.import_(conn, store, docs, folder / UPLOAD_DIR, agent=agent, dry_run=dry,
                                          crystal=crystal))
    result = bundle.import_(conn, store, migrate.unpacked_root(folder / UPLOAD_DIR)[0], agent=agent, trust=trust,
                            dry_run=dry, crystal=crystal, name=meta.get("filename"))
    out = {"changeset_id": str(result.changeset_id) if result.changeset_id is not None else None,
           "counts": result.counts, "queued": result.queued, "warnings": result.warnings,
           "collisions": result.collisions, "complete": result.complete}
    if result.report is not None:                 # отчёта уровня 1 нет — поля нет (в контракте он объект)
        out["report"] = result.report
    return _jsonable(out)


# --- перенос из других программ (amemo.migrate, спецификация 2026-12-13-amemo-migration-obsidian-design) ---

MIGRATION_SOURCES = ("obsidian", "notion", "evernote")
MIGRATION_UPLOADS = 100             # загрузок .enex в одном переносе Evernote
WORK_DIR = "work"                   # рабочая папка источника в папке загрузки: части Notion, ресурсы Evernote


def _migration_work(state: Path, owner: str, key: str) -> Path:
    """Рабочая папка чтения папки по пути: служебная загрузка владельца (живёт сутки, как загрузка; убирает sweep).
    id — из владельца и пути, так что повторный просмотр той же папки её переиспользует."""
    wid = str(uuid.uuid5(uuid.NAMESPACE_URL, f"amemo-migration\x00{owner}\x00{key}"))
    folder = Path(state) / UPLOADS / wid
    try:
        _stored(state, UPLOADS, wid, owner)
    except Missing:
        _remove(folder)
        folder.mkdir(parents=True)
        _write_meta(folder, {"owner": owner, "created_at": _now()})
    return folder / WORK_DIR


def _read_kind(kind: str, roots: list[Path], work: Path, *, name: str | None = None) -> migrate.Source:
    """Прочитать источник kind: Obsidian и Notion — одна папка (Notion — ещё и .zip выгрузки у CLI), Evernote —
    файлы .enex и папки с ними."""
    if kind == "evernote":
        return migrate_evernote.read(roots, work, name=name)
    root = roots[0]
    if kind == "notion":
        if root.is_file():                                  # CLI: amemo migrate notion export.zip
            dest = work / "zip"
            shutil.rmtree(dest, ignore_errors=True)
            work.mkdir(parents=True, exist_ok=True)
            try:
                bundle.unpack(root, dest)
            except bundle.BundleError as e:
                raise migrate.MigrationError(str(e), code="too_large" if "limit" in str(e) else "invalid") from None
            top, folder = migrate.unpacked_root(dest)
            return migrate_notion.read(top, work, name=folder or root.stem)
        return migrate_notion.read(root, work, name=name or root.name)
    return migrate_obsidian.read(root, name=name)


def _local_paths(paths) -> list[Path]:
    """Пути CLI: абсолютные, существующие; иначе MigrationError."""
    if not isinstance(paths, list) or not paths:
        raise BadRequest("paths: one or more files or folders are required")
    out = []
    for p in paths:
        if not isinstance(p, str) or not p.strip() or "\x00" in p:
            raise BadRequest("paths: a file or folder path is required")
        path = Path(p.strip()).expanduser()
        if not path.is_absolute():
            raise migrate.MigrationError(f"{p}: an absolute path is required")
        if not path.exists():
            raise migrate.MigrationError(f"{p}: no such file or folder", code="not_found")
        out.append(path.resolve())
    return out


def _migration_source(state: Path, *, source, path, upload_id, owner: str, local_owner: bool, paths=None,
                      work: Path | None = None) -> migrate.Source:
    """Прочитать источник source (obsidian по умолчанию, notion, evernote): папку на этой машине (path), загрузку
    (upload_id, как у подборок; у Evernote — и список загрузок .enex) или пути CLI (paths, с временной work).
    Папку по пути читает только владелец локальной службы (local_owner): у службы на сервере и у модели — 403."""
    kind = _enum(source, "source", MIGRATION_SOURCES, default="obsidian")
    if paths is not None:
        if not local_owner or work is None:
            raise Forbidden("files are read by their paths only by the command line on this machine")
        return _read_kind(kind, _local_paths(paths), Path(work))
    if (path is None) == (upload_id is None):
        raise BadRequest("exactly one of path (a folder on this machine) and upload_id (POST /bundles/inspect) is "
                         "required")
    if path is not None:
        if not local_owner:
            raise Forbidden("a folder is read by its path only for the owner of the local service: upload the "
                            "export instead (POST /bundles/inspect, then upload_id)")
        root = migrate.folder_root(_str(path, "path"))
        if kind == "obsidian":
            return migrate_obsidian.read(root, in_place=True)
        return _read_kind(kind, [root], _migration_work(state, owner, f"{kind}:{root}"))
    ids = upload_id if isinstance(upload_id, list) else [upload_id]
    if not ids or len(ids) > MIGRATION_UPLOADS or (len(ids) > 1 and kind != "evernote"):
        raise BadRequest(f"upload_id: one upload, or for evernote a list of 1–{MIGRATION_UPLOADS} uploads",
                         code="too_many_chosen" if len(ids) > MIGRATION_UPLOADS else "bad_request")
    folders = [_stored(state, UPLOADS, i, owner)[0] for i in ids]
    if kind == "evernote":
        return _read_kind(kind, [f / UPLOAD_DIR for f in folders], folders[0] / WORK_DIR)
    root, top = migrate.unpacked_root(folders[0] / UPLOAD_DIR)
    if kind == "notion":                                    # папка загрузки «bundle» — не имя выгрузки
        return migrate_notion.read(root, folders[0] / WORK_DIR, name=top)
    return migrate_obsidian.read(root, name=top or "Obsidian")


def migration_inspect(conn: psycopg.Connection, state: Path, *, agent: str, owner: str, local_owner: bool,
                      source=None, path=None, upload_id=None, paths=None, work: Path | None = None,
                      crystal=None) -> dict:
    """MigrationPreview: что перенос заберёт и что не сможет; в базу ничего не пишет. crystal — повторный перенос в
    действующий кристалл: into — новые, изменённые, без изменений и пропавшие из источника."""
    crystal_id = _crystal(conn, crystal)
    if crystal_id is not None:
        crystals.require_active(conn, crystal_id)
        _not_service(conn, crystal_id)
    read = _migration_source(state, source=source, path=path, upload_id=upload_id, owner=owner,
                             local_owner=local_owner, paths=paths, work=work)
    return _jsonable(migrate_writer.preview(conn, read, agent=agent, crystal=crystal_id))


def _not_service(conn: psycopg.Connection, crystal_id) -> None:
    """Кристалл памяти Каталиста принимает только память (destinations.for_submit): перенос и импорт — туда нет."""
    from . import binding

    if binding.service_crystal(conn, crystal_id):
        raise crystals.CrystalError("Catalyst's memory crystal takes no imported records", code="service")


def _migration_target(conn: psycopg.Connection, *, agent: str, can_write: bool, name, crystal) -> dict:
    """Кристалл переноса: новый с именем name или действующий crystal (повторный перенос) — {id, name}. Переносит
    только человек с правом записи."""
    _person_crystals(agent, "migrates notes into a crystal")
    if not can_write:
        raise ReadOnly(f"the login {agent} is read-only")
    if (name is None) == (crystal is None):
        raise BadRequest("exactly one of name (a new crystal) and crystal (an existing one) is required")
    if crystal is not None:
        crystal_id = _crystal(conn, crystal)
        crystals.require_active(conn, crystal_id)
        _not_service(conn, crystal_id)
        made = crystals.get(conn, crystal_id)
    else:
        made = crystals.create(conn, _str(name, "name") or "", agent=agent)
    return {"id": made["id"], "name": made["name"], "existing": crystal is not None}


def migration_start(conn: psycopg.Connection, runs, state: Path, *, agent: str, owner: str, local_owner: bool,
                    can_write: bool = True, source=None, path=None, upload_id=None, name=None, crystal=None,
                    overwrite=None, again_of=None, replace_other=None) -> dict:
    """Migration: источник читается сразу (ошибка — ответом), кристалл создаётся, перенос идёт в фоне (runs).
    overwrite — взять текст источника и для записей, правленных в amemo (writer.write). again_of — продолжение
    своего запуска: его выбор (был ли кристалл до него, overwrite) переходит к новому, если не задан заново."""
    if overwrite is not None and not isinstance(overwrite, bool):
        raise BadRequest("overwrite: true or false")
    if replace_other is not None and not isinstance(replace_other, bool):
        raise BadRequest("replace_other: true or false")
    before = runs.get(again_of, owner=owner) if isinstance(again_of, str) and again_of else None
    if again_of and before is None:
        raise Missing(f"no migration {str(again_of)[:80]!r} to continue")
    read = _migration_source(state, source=source, path=path, upload_id=upload_id, owner=owner,
                             local_owner=local_owner)
    target = _migration_target(conn, agent=agent, can_write=can_write, name=name, crystal=crystal)
    existing = target.pop("existing")
    previous: int | None = 0
    if before is not None:
        existing = bool(before.get("existing"))
        if (before["state"] in ("interrupted", "failed") and before["crystal"]["id"] == target["id"]
                and before["source"] == read.kind):
            previous = before["progress"].get("brought")
            if not existing and before["state"] == "failed":  # часть пачки могла записаться до ошибки
                previous = None
        if overwrite is None:
            overwrite = bool(before.get("overwrite"))
        if replace_other is None:
            replace_other = bool(before.get("replace_other"))
    return runs.start(read, crystal=target, agent=agent, owner=owner, existing=existing, overwrite=bool(overwrite),
                      replace_other=bool(replace_other), previous=previous)


def migration_get(runs, run_id, *, owner: str) -> dict:
    found = runs.get(run_id, owner=owner)
    if found is None:
        raise Missing(f"no migration {str(run_id)[:80]!r}")
    return _jsonable(found)


def migration_stop(runs, run_id, *, owner: str) -> dict:
    """Ask an own running migration to stop between steps: it ends as interrupted, and a new run into the same
    crystal continues it. A finished one is left as it is; another's or unknown — Missing."""
    found = runs.stop(run_id, owner=owner)
    if found is None:
        raise Missing(f"no migration {str(run_id)[:80]!r}")
    return _jsonable(found)


def migration_run(conn: psycopg.Connection, store: ObjectStore, docs: Path | None, *, agent: str, path=None,
                  name=None, crystal=None, source=None, paths=None, work: Path | None = None,
                  overwrite: bool = False, replace_other: bool = False) -> dict:
    """Перенос с этой машины сразу, без фона (CLI amemo migrate): папка path (Obsidian) или файлы и папки paths с
    рабочей папкой work (Notion, Evernote); ответ — итоговый отчёт writer.write."""
    read = _migration_source(Path("."), source=source, path=path, upload_id=None, owner=agent, local_owner=True,
                             paths=paths, work=work)
    target = _migration_target(conn, agent=agent, can_write=True, name=name, crystal=crystal)
    return _jsonable(migrate_writer.write(conn, store, docs, read, crystal=target["id"], agent=agent,
                                          overwrite=overwrite, replace_other=replace_other))
