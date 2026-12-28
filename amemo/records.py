"""Запись схемы v1: пакеты изменений, ревизии атомов, связи, статусы, решения проверки.

Запись одна — атом (спецификация objects-as-atoms): бывшая сущность — атом предустановленного вида семьи object
с тем же UUID; ссылка ent: — постоянный псевдоним atm:, новые ревизии пишут только atm:. Item с устаревшим target
entity переводится в атом (legacy_entities.as_atom_payload).

Сюда приходят данные, уже проверенные моделями model_v1 (строгий JSON) и с источниками, разрешёнными
в объекты (amemo/objects.resolve_sources). Здесь:
- @имена и ключи (atm:sp20_13330) заменяются на UUID, проверяются вид ссылки и существование цели;
- у источника проверяется версия объекта и её digest; источники ревизии раскладываются в таблицу source;
- ревизия атома раскладывается в проекции atom_about, atom_derived и atom_property (величины content.values);
  rebuild_projections строит их заново по всем ревизиям;
- тело приводится к канонической форме и хэшируется (amemo/canon.py);
- тело, совпадающее с текущей ревизией, новой ревизии не даёт; совпадающее с последней ждущей проверки (новее
  текущей) — тоже, если и новое ждёт проверки: принятое без проверки должно стать текущим;
- всё в одной транзакции: ошибка — и в базе ничего не появилось.

Порядок внутри commit:
1. id новым записям — заранее, чтобы @имена работали в любом порядке; с keep_ids (подборки) новая запись может
   прийти и со своим record_id;
2. автор — до блокировок, как во всех функциях записи: иначе первый пакет нового автора мог бы встать в тупик
   с его же решением проверки по той же записи;
3. существующие записи блокируются (FOR NO KEY UPDATE) по возрастанию id: два писателя одной записи идут по очереди,
   а два пакета с общими записями не встают в тупик; ссылки других пакетов на заблокированную запись не ждут —
   кроме случая, когда пакет меняет её key: такое обновление блокирует запись так же, как FOR UPDATE;
4. одно время на весь пакет — после блокировок и не раньше последнего изменения этих записей: «на момент» не увидит
   половину пакета, даже если часы ушли назад;
5. строки новых записей — до ревизий: ссылка @имя на запись дальше в пачке проходит внешние ключи;
6. все ссылки пачки — в ревизиях и связях — разрешаются до записи ревизий: ключи (atm:sp20_13330) ищутся по состоянию
   базы до пачки, на записи этой же пачки ссылаются @имена;
7. ревизии, затем связи — в одном порядке для всех пакетов (вид связи, концы), а не в порядке пачки: два пакета
   с общими связями в разном порядке не встают в тупик на уникальном индексе.
Пакет без новых ревизий и связей тоже записывается — это след попытки.
Ошибка называет место: @имя записи, её id или items[i]; у связи — links[i]; дальше — путь поля.

Решения проверки (статус, review_state) принимает вызывающий код — автопроверка этапа 3.
Чтение по ссылке (lookup, recipes, profile, folders) разбирает её через resolve: atm:/ent: с UUID или ключом;
нет записи — RecordNotFound.
Соединение — только в режиме autocommit (db.connect): без него транзакции становятся точками сохранения и запись
не фиксируется.
"""
from __future__ import annotations

import contextlib
import contextvars
import json
import re
import uuid
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from typing import Literal

import psycopg
from psycopg.types.json import Jsonb
from psycopg.types.range import Range

from .catalyst import credits
from . import attachments, authorship, canon, cards, identity, numbering, search, verbatim
from .cite import citekeys
from .ids import uuid7

Target = Literal["atom"]
TextRefs = dict[tuple[str, str], list[tuple[int, str, str]]]  # (поле, язык) → (начало, адрес, @имя или облачный id)
PREFIX = {"atom": "atm", "entity": "atm"}          # entity — устаревшее имя той же записи (до 0.3.0)
TARGET = {"atm": "atom", "ent": "atom"}            # ent: — постоянный псевдоним atm:
SCHEMA_VERSION = {"atom": "amem.atom/1"}
UUID7 = re.compile(canon.UUID7)
# ссылка на чтение: UUID в обычной записи (любой версии и регистра) или ключ по шаблону поля key схемы v1;
# в ключе нет «-», поэтому одна строка не может быть и тем и другим
_ANY_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.IGNORECASE)
_KEY = re.compile(r"[a-z0-9][a-z0-9_.]*")


class RecordError(ValueError):
    """Запись не принята. code — у отказа, до которого человек доходит на экране: у кода есть свои слова
    (error.code.*); без кода у службы — 400 bad_request."""

    def __init__(self, message: str = "", *, code: str | None = None):
        super().__init__(message)
        self.code = code


class PersonalFile(RecordError):
    """A record of a cloud crystal cites a file this crystal does not have: an own file never leaves by itself."""


class RecordNotFound(RecordError, LookupError):
    """Ссылка верная, но такой записи нет. LookupError — как у «не нашлось» в Python; profile.card прежде
    бросал его на неизвестную сущность, и такие обработчики продолжают работать."""


@dataclass
class Item:
    """Предложенная ревизия: новая запись (record_id нет) или новая ревизия существующей.

    status: у новой записи — её статус (по умолчанию draft); у существующей — новый статус, если задан,
    ставится в той же транзакции, что и ревизия."""
    target: Target
    payload: dict
    record_id: uuid.UUID | None = None
    status: str | None = None
    review_state: Literal["none", "pending"] = "none"
    checkpoint: bool = False
    restore_revision: int | None = None
    # a proposed version (records of versions, server): only an equal current revision makes a new one needless —
    # an equal waiting proposal of another person is not this person's version
    proposal: bool = False
    parents: list[uuid.UUID] | None = None      # atom_revision.parents (0059): wire ids of the revisions it comes from
    together: dict | None = None                # atom_revision.together (0065): a revision of a shared text
    text_refs: TextRefs = field(default_factory=dict)      # только новые ссылки, написанные программой

    def __post_init__(self):
        if self.target == "entity":                # устаревший target: объект — атом вида семьи object
            from . import legacy_entities
            self.target = "atom"
            self.payload = legacy_entities.as_atom_payload(self.payload)


@dataclass
class Revision:
    target: Target
    record_id: uuid.UUID
    revision_id: uuid.UUID
    n: int
    content_hash: str
    created: bool          # False — тело совпало с текущей или ждущей проверки ревизией, новой не появилось


@dataclass
class Committed:
    changeset_id: uuid.UUID
    revisions: list[Revision] = field(default_factory=list)
    links: list[uuid.UUID] = field(default_factory=list)
    refs: dict[str, str] = field(default_factory=dict)        # @имя → atm:/ent: UUID


@dataclass
class _Planned:
    item: Item
    record_id: uuid.UUID
    label: str                         # как назвать запись в ошибке
    new: bool = True                   # строки записи ещё нет: её вставляет commit
    body: dict | None = None
    content_hash: str | None = None
    verbatim: dict = field(default_factory=dict)   # exact strings NFC changed (amemo.verbatim), by body path
    crystal: uuid.UUID | None = None   # кристалл записи: в нём сначала ищутся ключи ссылок тела (resolve)


def _now() -> datetime:
    return datetime.now(timezone.utc)


@dataclass(frozen=True)
class Preset:
    """id, заданные участником, для push синхронизации (amemo.sync_docs.push): пакет, новые записи по @имени,
    их ревизии (id и номер) и связи по (вид, начало, конец). Только для новых записей и связей; занятый id —
    RecordError, ничего не перезаписывается. Вне push не задан — id выдаёт uuid7."""
    changeset: uuid.UUID
    records: dict[str, uuid.UUID] = field(default_factory=dict)                 # @имя → id записи
    revisions: dict[uuid.UUID, tuple[uuid.UUID, int]] = field(default_factory=dict)   # id записи → (id ревизии, n)
    links: dict[tuple[str, uuid.UUID, uuid.UUID], uuid.UUID] = field(default_factory=dict)


_PRESET: contextvars.ContextVar[Preset | None] = contextvars.ContextVar("amemo_preset", default=None)


@contextlib.contextmanager
def preset(value: Preset) -> Iterator[Preset]:
    """Записи внутри блока получают id из value (push синхронизации)."""
    token = _PRESET.set(value)
    try:
        yield value
    finally:
        _PRESET.reset(token)


def _taken(conn, table: str, value: uuid.UUID, what: str) -> uuid.UUID:
    if not UUID7.fullmatch(str(value)):
        raise RecordError(f"the {what} id {value} is not a UUIDv7")
    if conn.execute(f"SELECT 1 FROM {table} WHERE id = %s", (value,)).fetchone() is not None:
        raise RecordError(f"id_taken: the {what} id {value} is already taken")
    return value


def check_target(target: str) -> None:
    """Вид записи — из закрытого набора: он подставляется в имена таблиц SQL. Запись одна — atom."""
    if target != "atom":
        raise RecordError(f"unknown record target {target!r}: atom is required")


def as_target(target: str) -> Target:
    """Вид записи из вызова: устаревший entity — тот же atom (до 0.3.0); другое — RecordError."""
    if target in ("atom", "entity"):
        return "atom"
    raise RecordError(f"unknown record target {target!r}: atom is required")


def as_uuid(value: uuid.UUID | str, what: str = "id") -> uuid.UUID:
    """id из вызова → UUID; не UUID — RecordError, а не ошибка базы."""
    if isinstance(value, uuid.UUID):
        return value
    try:
        return uuid.UUID(str(value))
    except ValueError as e:
        raise RecordError(f"{what} {value!r}: not a UUID") from e


def _require_autocommit(conn: psycopg.Connection) -> None:
    if not conn.autocommit:
        raise RecordError("a connection with autocommit=True is required (db.connect): otherwise the write is not "
                          "committed")


def _ensure_agent(conn: psycopg.Connection, agent: str) -> None:
    """Строка агента и его человека (amemo.identity: он сам или владелец, для которого пишет модель) — до блокировок
    записей: первый пакет нового человека не встанет в тупик с его же решением проверки."""
    conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (agent,))
    identity.for_changeset(conn, agent)


def _new_changeset(conn, *, agent, activity, reason, state, check_report, at) -> uuid.UUID:
    if activity is not None and conn.execute("SELECT 1 FROM activity WHERE id = %s", (activity,)).fetchone() is None:
        raise RecordError(f"no such activity {activity}")
    person = identity.for_changeset(conn, agent, activity)       # человек пакета — только здесь
    given = _PRESET.get()
    cs = _taken(conn, "changeset", given.changeset, "changeset") if given is not None else uuid7()
    # Only the issuing transaction may bind a service step to text written by this operation.
    conn.execute("INSERT INTO changeset (id, agent, activity, reason, state, check_report, created_at, person) "
                 "VALUES (%s, %s, %s, %s, %s, %s, %s, %s) "
                 "RETURNING set_config('amemo.writing_changeset', id::text, true)",
                 (cs, agent, activity, reason, state, Jsonb(check_report) if check_report is not None else None, at,
                  person))
    return cs


def new_changeset(conn, *, agent: str, reason: str | None, at: datetime | None = None) -> uuid.UUID:
    """Пакет изменений без ревизий (approved) в уже открытой транзакции вызывающего — для строк, которые ссылаются
    на пакет, когда записей в нём нет (история подборки в import_history)."""
    _ensure_agent(conn, agent)
    return _new_changeset(conn, agent=agent, activity=None, reason=reason, state="approved", check_report=None,
                          at=at or _now())


def present_sql(atom: str) -> str:
    """SQL: действующая ревизия одной записи (то же, что atom_current) — для запроса о немногих записях:
    JOIN {present_sql('a.id')} c ON true. Соединение с самим представлением читает и сортирует ревизии всей базы:
    условие на другую таблицу внутрь него не попадает. atom — выражение SQL из кода, не из запроса."""
    return (f"LATERAL (SELECT r.id, r.n, r.origin, r.payload FROM atom_revision r WHERE r.atom_id = {atom} "
            "AND r.review_state <> 'declined' ORDER BY (r.review_state = 'pending'), r.n DESC LIMIT 1)")


def in_use_sql(atom: str) -> str:
    """SQL: запись в обороте — не убрана, не отклонена и не заменена другой. Только такие считают папки, кристаллы,
    виды, теги и карта. atom — таблица atom или её псевдоним в запросе."""
    return f"{atom}.status NOT IN ('rejected', 'deprecated', 'superseded')"


def library_row_sql(atom: str) -> str:
    """SQL: запись — строка библиотеки. Карточка документа ею не бывает (литература 5.7): она живёт в «Документах».
    Одно условие у списка записей и у чисел папок, иначе число рядом с папкой не то, что в ней видно."""
    from . import visibility

    return (f"({atom}.kind <> 'document' OR NOT EXISTS (SELECT 1 FROM atom_revision kc "
            f"WHERE kc.id = {visibility.current_sql(f'{atom}.id')} AND kc.payload ? 'bib'))")


def _last_change_sql(target: Target) -> str:
    """Время последнего изменения записей вида target из массива %(ids)s: статус, ревизия, решение проверки,
    перенос в папку (folder_log, amemo/folders.py). Новое изменение — не раньше его."""
    return (f"SELECT greatest(max(r.status_changed_at), "
            f"(SELECT max(greatest(recorded_at, reviewed_at)) FROM {target}_revision "
            f"WHERE {target}_id = ANY(%(ids)s::uuid[])), "
            "(SELECT max(changed_at) FROM folder_log WHERE record_id = ANY(%(ids)s::uuid[]))) "
            f"FROM {target} r WHERE r.id = ANY(%(ids)s::uuid[])")


def _lock(conn, target: Target, record_id: uuid.UUID) -> datetime:
    """Заблокировать запись до конца транзакции; вернуть время её последнего изменения — новое не раньше его."""
    if conn.execute(f"SELECT 1 FROM {target} WHERE id = %s FOR NO KEY UPDATE", (record_id,)).fetchone() is None:
        raise RecordError(f"{PREFIX[target]}:{record_id}: no such record")
    # отдельным запросом, после блокировки: он видит и то, что записал писатель, которого ждали
    return conn.execute(_last_change_sql(target), {"ids": [record_id]}).fetchone()[0]


def _lock_many(conn, pairs: Sequence[tuple[Target, uuid.UUID]]) -> datetime | None:
    """Как _lock для многих записей: блокировки — одним проходом конвейера (pipeline), в порядке pairs, затем время
    последнего изменения среди них (None — записей нет). Порядок задаёт вызывающий — по возрастанию id, как в commit:
    тогда с пакетами по тем же записям тупика нет."""
    if not pairs:
        return None
    with conn.pipeline():
        locked = [conn.execute(f"SELECT 1 FROM {target} WHERE id = %s FOR NO KEY UPDATE", (record_id,))
                  for target, record_id in pairs]
    for (target, record_id), cur in zip(pairs, locked):
        if cur.fetchone() is None:
            raise RecordError(f"{PREFIX[target]}:{record_id}: no such record")
    return conn.execute(_last_change_sql("atom"), {"ids": [record_id for _, record_id in pairs]}).fetchone()[0]


def parse_ref(ref) -> tuple[Target, uuid.UUID | None, str | None]:
    """atm:/ent: с UUID или ключом → ("atom", UUID, None) или ("atom", None, ключ), без обращения к базе.

    Не такая ссылка (@имя, obj:, пустое или чужое после «:», не строка) — RecordError."""
    prefix, _, rest = ref.partition(":") if isinstance(ref, str) else ("", "", "")
    if prefix in TARGET:
        if _ANY_UUID.fullmatch(rest):
            return TARGET[prefix], uuid.UUID(rest), None
        if _KEY.fullmatch(rest):
            return TARGET[prefix], None, rest
    raise RecordError(f"ref {ref!r}: a reference atm:<UUID or key> or ent:<UUID or key> is required")


# порядок поиска по ключу после кристалла ссылки и основного: сначала личные кристаллы, копии командных — последними:
# участник, задавший своей записи придуманный id, не перехватит ключ личной записи (план синхронизации, M4)
def _team_last(conn) -> str:
    if conn.execute("SELECT to_regclass('sync_known')").fetchone()[0] is None:      # база до 0036
        return "true"
    return "(crystal IN (SELECT r.crystal FROM remote r WHERE r.crystal IS NOT NULL)) IS TRUE"


REDIRECT_HOPS = 8          # переадресаций merged_into подряд, не больше (цепочек не бывает: защита от цикла)


def merged_into(conn: psycopg.Connection, record_id) -> uuid.UUID | None:
    """Запись, с которой объединена эта (действующая связь merged_into, amemo/merges.py); не объединена или уже не
    заменена — None."""
    from . import visibility

    row = conn.execute("SELECT l.dst_atom FROM link l JOIN atom a ON a.id = l.src_atom AND a.status = 'superseded' "
                       f"WHERE {visibility.edge_sql('l.src_atom', 'l.dst_atom')} AND l.rel = 'merged_into' AND l.src_atom = %s AND l.retired_at IS NULL "
                       "ORDER BY l.created_at DESC LIMIT 1", (record_id,)).fetchone()
    return None if row is None else row[0]


def follow(conn: psycopg.Connection, record_id: uuid.UUID) -> uuid.UUID:
    """Конец переадресации: объединённая запись ведёт на остающуюся (спецификация дубликатов)."""
    for _ in range(REDIRECT_HOPS):
        nxt = merged_into(conn, record_id)
        if nxt is None:
            return record_id
        record_id = nxt
    return record_id


def follow_many(conn: psycopg.Connection, ids) -> dict[uuid.UUID, uuid.UUID]:
    """follow для многих записей: запрос на шаг переадресации, а не на запись. {id: конец переадресации}."""
    from . import visibility

    ends = {i: i for i in ids}
    asked = list(ends)
    for _ in range(REDIRECT_HOPS):
        if not asked:
            break
        moved = dict(conn.execute(
            "SELECT DISTINCT ON (l.src_atom) l.src_atom, l.dst_atom FROM link l JOIN atom a ON a.id = l.src_atom "
            f"AND a.status = 'superseded' WHERE {visibility.edge_sql('l.src_atom', 'l.dst_atom')} "
            "AND l.rel = 'merged_into' AND l.src_atom = ANY(%s) AND l.retired_at IS NULL "
            "ORDER BY l.src_atom, l.created_at DESC", (asked,)).fetchall())
        ends = {i: moved.get(at, at) for i, at in ends.items()}
        asked = list(set(moved.values()))
    return ends


def resolve(conn: psycopg.Connection, ref: str, crystal: uuid.UUID | None = None, *,
            follow_merge: bool = False, preserving: bool = False) -> tuple[Target, uuid.UUID]:
    """atm:/ent: с UUID или ключом → ("atom", UUID записи); ent: — постоянный псевдоним atm: (спецификация
    objects-as-atoms, разд. 2.4). Записи нет — RecordNotFound, не та ссылка — RecordError. Ключ ищется в проекции
    текущей ревизии (atom.key): старый ключ записи не находится.

    Ключ уникален внутри кристалла (миграция 0036): одинаковый ключ в двух кристаллах находится сначала в кристалле
    crystal (кристалл ссылающейся записи), затем в основном, затем в личных, затем в копиях командных кристаллов,
    при равенстве — запись с наименьшим id.

    follow_merge — ключ или id объединённой записи ведёт на остающуюся (merged_into, amemo/merges.py): так
    разрешаются ссылки новых тел и концы новых связей; страница записи и её история зовут без него."""
    _, record_id, key = parse_ref(ref)
    from . import visibility

    seen = visibility.sql("atom", preserving=preserving and record_id is not None)
    if record_id is not None:
        row = conn.execute(f"SELECT id FROM atom WHERE id = %s AND {seen}", (record_id,)).fetchone()
    else:
        row = conn.execute(f"SELECT id FROM atom WHERE key = %s AND {seen} ORDER BY crystal = %s IS TRUE DESC, "
                           f"crystal = amemo_main_crystal() IS TRUE DESC, {_team_last(conn)}, id LIMIT 1",
                           (key, crystal)).fetchone()
    if row is None:
        raise RecordNotFound(f"{ref}: no such record" if record_id is not None
                             else f"{ref}: no record with the key {key}")
    return "atom", (follow(conn, row[0]) if follow_merge else row[0])


def resolve_many(conn: psycopg.Connection, refs: Sequence[str]) -> dict[str, uuid.UUID]:
    """resolve(follow_merge=True) для многих ссылок: запрос на UUID, запрос на ключи и follow_many. {ссылка: запись};
    ссылки, записи которой нет, в ответе нет, не та ссылка — RecordError."""
    from . import visibility

    asked = {ref: parse_ref(ref)[1:] for ref in refs}
    ids = list({i for i, _ in asked.values() if i is not None})
    keys = list({k for _, k in asked.values() if k is not None})
    seen = visibility.sql("atom")
    there = {r[0] for r in conn.execute(f"SELECT id FROM atom WHERE id = ANY(%s) AND {seen}", (ids,))} if ids else set()
    # the order of resolve: the main crystal, the own ones, the copies of team crystals, the least id
    named = dict(conn.execute(
        f"SELECT DISTINCT ON (key) key, id FROM atom WHERE key = ANY(%s) AND {seen} ORDER BY key, "
        f"crystal = amemo_main_crystal() IS TRUE DESC, {_team_last(conn)}, id", (keys,)).fetchall()) if keys else {}
    ends = follow_many(conn, there | set(named.values()))
    found = {ref: i if i is not None else named.get(k) for ref, (i, k) in asked.items()}
    return {ref: ends[i] for ref, i in found.items() if i in ends}


def resolve_ref(conn: psycopg.Connection, ref: str, refs: dict[str, str], crystal: uuid.UUID | None = None) -> str:
    """@имя, ключ или UUID → каноническая ссылка atm:<UUID> (и для ent:); цель должна существовать.

    obj: — объект должен быть в базе (amemo/objects.py); версию и digest проверяет запись ревизии."""
    if ref.startswith("@"):
        if ref not in refs:
            raise RecordError(f"{ref}: the batch has no record with this ref")
        return refs[ref]
    prefix, rest = ref.split(":", 1)
    if prefix == "obj":
        if not UUID7.fullmatch(rest) or conn.execute("SELECT 1 FROM object WHERE id = %s", (rest,)).fetchone() is None:
            raise RecordError(f"{ref}: no such object")
        return ref
    # ссылки пишутся ровно как названы: переадресация объединённой записи — только при чтении (M1 рецензии), поэтому
    # отмена объединения и восстановление записи ничего в телах не оставляют переписанным
    target, record_id = resolve(conn, ref, crystal, preserving=True)
    return f"{PREFIX[target]}:{record_id}"


def _resolve_payload(conn, target: Target, payload: dict, refs: dict[str, str], crystal=None, *,
                     text_refs: TextRefs | None = None) -> dict:
    body = {**payload}
    for path in canon.ref_fields(target):
        _replace(conn, body, path.split("."), refs, "", crystal)
    for (key, slot), links in (text_refs or {}).items():
        text = payload[key][slot]
        parts, last = [], 0
        for at, ref, address in links:
            if at < last or not text.startswith(ref, at):
                raise RecordError(f"{key}.{slot}: the text changed after checking {ref}")
            parts.extend((text[last:at], resolve_ref(conn, address, refs, crystal)))
            last = at + len(ref)
        body[key] = {**body[key], slot: "".join(parts) + text[last:]}
    return body


def _replace(conn, node, parts, refs, where, crystal=None):
    name, each = parts[0].removesuffix("[]"), parts[0].endswith("[]")
    if not isinstance(node, dict) or node.get(name) is None:
        return
    here = f"{where}.{name}" if where else name
    if len(parts) == 1:
        values = node[name] if each and isinstance(node[name], list) else None
        try:
            if values is not None:
                resolved = []
                for i, ref in enumerate(values):
                    here = f"{where}.{name}[{i}]" if where else f"{name}[{i}]"
                    resolved.append(resolve_ref(conn, ref, refs, crystal))
                node[name] = resolved
            else:
                node[name] = resolve_ref(conn, node[name], refs, crystal)
        except RecordError as e:
            raise RecordError(f"{here}: {e}") from e
        return
    if each:
        node[name] = [{**element} for element in node[name]]
        for i, element in enumerate(node[name]):
            _replace(conn, element, parts[1:], refs, f"{here}[{i}]", crystal)
    else:
        node[name] = {**node[name]}
        _replace(conn, node[name], parts[1:], refs, here, crystal)


def _ids(body: dict, path: str) -> list[str]:
    """UUID из поля-ссылки, без повторов и в исходном порядке."""
    return list(dict.fromkeys(ref.split(":", 1)[1] for _, ref in canon.values_at(body, path)))


def _check_new_id(conn, target: Target, record_id: uuid.UUID, label: str) -> None:
    """Заданный id новой записи — UUIDv7, как у CHECK таблиц."""
    if not UUID7.fullmatch(str(record_id)):
        raise RecordError(f"{label}: the id of a new record is not a UUIDv7")


def _lock_crystal(conn, crystal: uuid.UUID) -> None:
    """Кристалл новых записей пакета — действующий и под FOR SHARE до конца транзакции: вливание его ждёт
    (amemo.crystals); нет — CrystalError not_found, влит — retired."""
    from . import crystals
    crystals.require_active(conn, crystal, lock="FOR SHARE")


def _insert_record(conn, item: Item, record_id: uuid.UUID, agent: str, at: datetime,
                   crystal: uuid.UUID | None = None) -> None:
    """Строка новой записи; crystal None — основной кристалл (значение по умолчанию колонки, 0032): колонка
    пишется только при явном кристалле, поэтому запись работает и на базе до 0032."""
    target = item.target
    status = item.status or "draft"
    columns, values = ["id", "kind", "status", "created_at", "status_changed_at"], [
        record_id, item.payload["kind"], status, at, at]
    if crystal is not None:
        columns.append("crystal")
        values.append(crystal)
    cur = conn.execute(f"INSERT INTO atom ({', '.join(columns)}) VALUES ({', '.join(['%s'] * len(values))}) "
                       "ON CONFLICT (id) DO NOTHING", values)
    if cur.rowcount == 0:
        # только при keep_ids: запись с этим id создал соседний писатель после проверки — повтор её увидит
        raise RecordError(f"{PREFIX[target]}:{record_id}: a record with this id appeared at the same time — send the "
                          "batch again")
    _log_status(conn, target, record_id, status, agent, None, at)


def _prepare_body(conn, plan: _Planned, refs: dict) -> None:
    """Ссылки тела → UUID, каноническая форма, хэш; ошибка — с меткой записи."""
    target = plan.item.target
    try:
        resolved = _resolve_payload(conn, target, plan.item.payload, refs, plan.crystal, text_refs=plan.item.text_refs)
        resolved = _to_versions_there(conn, resolved, plan.crystal)
        resolved = attachments.pin(conn, resolved)
        body = canon.canonical(resolved, target)
        plan.content_hash = canon.content_hash(body)
        plan.verbatim = verbatim.collect(resolved, body)
    except attachments.AttachmentError as e:
        raise RecordError(f"{plan.label}: attachments[{e.position}]: {e}") from e
    except (canon.CanonError, RecordError) as e:
        raise RecordError(f"{plan.label}: {e}") from e
    if body.get("valid_from") and body.get("valid_to") and body["valid_from"] > body["valid_to"]:
        raise RecordError(f"{plan.label}: valid_from {body['valid_from']} is later than valid_to {body['valid_to']}")
    if f"atm:{plan.record_id}" in body.get("derived_from", []):
        raise RecordError(f"{plan.label}: derived_from: an atom cannot be derived from itself")
    _check_sources(conn, body, plan.label)
    _check_closed(conn, body, plan.crystal, plan.label)
    plan.body = body


TEAM_PAYLOAD_MAX = 1 << 20      # байт тела записи командного кристалла: больше участник не примет (sync.PAYLOAD_MAX)


_REF_ID = re.compile(r"(atm|ent):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})")


def _to_versions_there(conn, payload, crystal: uuid.UUID | None):
    """A body written into a copy of a cloud crystal that names an own record whose version is in that crystal (a
    row there with the same wire id, coalesce(origin, id)) names that row instead: the reference stays inside the
    crystal, as _check_closed requires, and leaves with the record's wire id. Only whole reference values are
    replaced, never words of a text."""
    if _closed(conn, crystal) is None or _closed(conn, crystal)[0] != "client":
        return payload
    from . import crystals
    home = crystal or crystals.main_id(conn)
    found: set[uuid.UUID] = set()

    def collect(value):
        if isinstance(value, str):
            m = _REF_ID.fullmatch(value)
            if m:
                found.add(uuid.UUID(m.group(2)))
        elif isinstance(value, list):
            for v in value:
                collect(v)
        elif isinstance(value, dict):
            for v in value.values():
                collect(v)
    collect(payload)
    if not found:
        return payload
    # the rule of sync_ids.held: the same wire id, or a pair with a cloud row of another id (version_pair, not marked
    # different). An own card joined into another one is that card now (cards.not_copy): its pair holds the card it
    # was joined into, first in the list so that a pair of the card itself wins (read-10 exchange-cards-1)
    there = {str(a): str(t) for a, t, _ in conn.execute(
        "SELECT l.dst_atom, c.id, 0 FROM version_pair p JOIN atom c ON c.id = p.cloud AND c.crystal = %(h)s "
        "JOIN atom j ON j.id = p.mine AND j.status = 'superseded' JOIN link l ON l.src_atom = p.mine "
        "AND l.rel = 'merged_into' AND l.retired_at IS NULL WHERE p.crystal = %(h)s AND p.different IS NULL "
        "AND l.dst_atom = ANY(%(ids)s) "
        "UNION ALL SELECT p.mine, c.id, 1 FROM version_pair p JOIN atom c ON c.id = p.cloud AND c.crystal = %(h)s "
        "WHERE p.crystal = %(h)s AND p.different IS NULL AND p.mine = ANY(%(ids)s) "
        "UNION ALL SELECT a.id, t.id, 1 FROM atom a JOIN atom t ON t.crystal = %(h)s AND coalesce(t.origin, t.id) = "
        "coalesce(a.origin, a.id) WHERE a.id = ANY(%(ids)s) AND a.crystal <> %(h)s ORDER BY 3",
        {"h": home, "ids": list(found)}).fetchall()}
    if not there:
        return payload

    def swap(value):
        if isinstance(value, str):
            m = _REF_ID.fullmatch(value)
            return f"{m.group(1)}:{there[m.group(2)]}" if m and m.group(2) in there else value
        if isinstance(value, list):
            return [swap(v) for v in value]
        if isinstance(value, dict):
            return {k: swap(v) for k, v in value.items()}
        return value
    return swap(payload)


def _closed(conn, crystal: uuid.UUID | None) -> tuple[str, uuid.UUID | None] | None:
    """Закрыт ли кристалл записи для ссылок наружу: ("client", id подключения) — копия командного кристалла в своём
    amemo; ("server", None) — командный (основной) кристалл сервера команды; None — личный кристалл."""
    if conn.execute("SELECT to_regclass('sync_object')").fetchone()[0] is None:
        return None
    from . import crystals, team
    home = crystal or crystals.main_id(conn)
    row = conn.execute("SELECT id FROM remote WHERE crystal = %s", (home,)).fetchone()
    if row is not None:
        return "client", row[0]
    if home == crystals.main_id(conn) and team.initialised(conn):
        return "server", None
    return None


def _body_refs(body: dict) -> list[str]:
    out = [ref for path in canon.ref_fields("atom") for _, ref in canon.values_at(body, path) if isinstance(ref, str)]
    out += [a["object"] for a in body.get("attachments") or [] if isinstance(a, dict) and isinstance(a.get("object"), str)]
    return out


def _attached_elsewhere(conn, body: dict, ref: str, home: uuid.UUID) -> bool:
    """A record of another crystal attaches this file, and the body names a version no record of home names yet: the
    server would give its bytes to the members of home. A version home already has stays in its records."""
    attach = "r.payload->'attachments' @> %s::jsonb"
    if conn.execute(f"SELECT 1 FROM atom_revision r JOIN atom a ON a.id = r.atom_id WHERE {attach} AND a.crystal <> %s "
                    "LIMIT 1", (json.dumps([{"object": ref}]), home)).fetchone() is None:
        return False
    named = [a for a in [*(body.get("sources") or []), *(body.get("attachments") or [])]
             if isinstance(a, dict) and a.get("object") == ref]
    return any(conn.execute(
        f"SELECT 1 FROM atom_revision r JOIN atom a ON a.id = r.atom_id WHERE {attach} AND a.crystal = %s UNION ALL "
        "SELECT 1 FROM source s JOIN atom_revision r ON r.id = s.atom_revision_id JOIN atom a ON a.id = r.atom_id "
        "WHERE s.object_id = %s AND s.object_version = %s AND a.crystal = %s LIMIT 1",
        (json.dumps([{"object": ref, "object_version": a.get("object_version")}]), home, ref[4:],
         a.get("object_version"), home)).fetchone() is None for a in named)


def _check_closed(conn, body: dict, crystal: uuid.UUID | None, label: str) -> None:
    """Запись командного кристалла ссылается только внутрь него (спецификация синхронизации, «Связи между
    кристаллами»): записи (about, derived_from, edition_of, проект, редакция источника) — того же кристалла; объекты
    источников и вложений — в копии участника только объекты копии (sync_object), на сервере — не объекты, на которые
    ссылаются записи других кристаллов. На сервере тело — не больше TEAM_PAYLOAD_MAX."""
    scope = _closed(conn, crystal)
    if scope is None:
        return
    from . import crystals
    home = crystal or crystals.main_id(conn)
    for ref in _body_refs(body):
        prefix, _, rest = ref.partition(":")
        if prefix in ("atm", "ent"):
            row = conn.execute("SELECT crystal FROM atom WHERE id = %s", (rest,)).fetchone()
            if row is None or row[0] != home:
                raise RecordError(f"{label}: cross_crystal: {ref} is not a record of this team crystal — publish it "
                                  "into the team crystal first")
        elif prefix == "obj":
            if scope[0] == "client":
                owned = conn.execute("SELECT 1 FROM sync_object WHERE object_id = %s AND remote = %s",
                                     (rest, scope[1])).fetchone()
                if owned is None:
                    raise PersonalFile(f"{label}: {ref} is a personal file: cite the file by its path so that the team "
                                       "crystal gets its own copy")
            elif conn.execute(
                    "SELECT 1 FROM source s JOIN atom_revision r ON r.id = s.atom_revision_id JOIN atom a "
                    "ON a.id = r.atom_id WHERE s.object_id = %s AND a.crystal <> %s LIMIT 1", (rest, home)).fetchone():
                raise RecordError(f"{label}: cross_crystal: {ref} is a file of another crystal of this server")
            elif _attached_elsewhere(conn, body, ref, home):
                raise RecordError(f"{label}: cross_crystal: {ref} is attached in another crystal of this server")
    if scope[0] == "server":
        if len(json.dumps(body, ensure_ascii=False).encode()) > TEAM_PAYLOAD_MAX:
            raise RecordError(f"{label}: the body is larger than {TEAM_PAYLOAD_MAX} bytes — members could not take it")


def _check_sources(conn, body: dict, label: str) -> None:
    """Источник ведёт на существующую версию объекта, и digest тот же, что у версии: у файла — хэш его копии,
    у страницы сайта и переписки digest нет."""
    for i, source in enumerate(body.get("sources", [])):
        object_id, n = source["object"].split(":", 1)[1], source["object_version"]
        row = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                           (object_id, n)).fetchone()
        if row is None:
            raise RecordError(f"{label}: sources[{i}]: the object {source['object']} has no version {n}")
        if source.get("digest") != row[0]:
            raise RecordError(f"{label}: sources[{i}]: digest {source.get('digest') or 'not given'} does not match "
                              f"version {n} of the object ({row[0] or 'no file — a digest is not needed'})")


def _unchanged(conn, plan: _Planned) -> tuple[uuid.UUID, int] | None:
    """Ревизия с тем же телом, после которой новая не нужна: текущая или последняя ждущая проверки, новее текущей.

    Ждущая проверки годится, только если и новое тело ждёт проверки: принятое без проверки должно стать текущим."""
    t = plan.item.target
    rows = conn.execute(
        f"(SELECT id, n, content_hash, review_state FROM {t}_current WHERE {t}_id = %(id)s) UNION ALL "
        f"(SELECT id, n, content_hash, review_state FROM {t}_revision WHERE {t}_id = %(id)s AND NOT %(only)s "
        f"AND review_state = 'pending' AND n > coalesce((SELECT n FROM {t}_current WHERE {t}_id = %(id)s), 0) "
        "ORDER BY n DESC LIMIT 1)", {"id": plan.record_id, "only": plan.item.proposal}).fetchall()
    for revision_id, n, existing_hash, state in rows:
        if existing_hash == plan.content_hash and (state != "pending" or plan.item.review_state == "pending"):
            # the same words in other code points (NFD typed again as NFC, or the reverse) are a new revision:
            # otherwise the author's exact text would silently become the earlier one
            if verbatim.load(conn, t, [revision_id]).get(revision_id, {}) == plan.verbatim:
                return revision_id, n
    return None


def body_hash(conn, item: Item) -> tuple[str, dict]:
    """(content_hash, verbatim) of the body item would write to its existing record, without writing: the same
    references, pins and canonical form as commit. Errors — RecordError, as from commit."""
    plan = _Planned(item, as_uuid(item.record_id), item.payload.get("ref") or f"{PREFIX[item.target]}:{item.record_id}",
                    new=False)
    plan.crystal = conn.execute("SELECT crystal FROM atom WHERE id = %s", (plan.record_id,)).fetchone()[0]
    _prepare_body(conn, plan, {})
    return plan.content_hash, plan.verbatim


def _project_atom(conn, revision_id: uuid.UUID, body: dict) -> None:
    """Разложить ревизию атома в проекции: about, derived_from и величины content.values[].property.

    ON CONFLICT — чтобы rebuild_projections мог дописать недостающее поверх уже записанного: строки atom_about
    и atom_derived защищены триггерами от удаления, и стереть их перед перестройкой нельзя."""
    for about_id in _ids(body, "about[]"):
        conn.execute("INSERT INTO atom_about (revision_id, about_id) VALUES (%s, %s) ON CONFLICT DO NOTHING",
                     (revision_id, about_id))
    for atom_id in _ids(body, "derived_from[]"):
        conn.execute("INSERT INTO atom_derived (revision_id, atom_id) VALUES (%s, %s) ON CONFLICT DO NOTHING",
                     (revision_id, atom_id))
    for prop in sorted({v["property"] for v in (body.get("content") or {}).get("values") or []}):
        conn.execute("INSERT INTO atom_property (revision_id, property) VALUES (%s, %s) ON CONFLICT DO NOTHING",
                     (revision_id, prop))


def rebuild_projections(conn: psycopg.Connection) -> int:
    """Перестроить проекции по всем ревизиям атомов; идемпотентно, тела ревизий не меняются.

    atom_property — производная (как поиск, search.rebuild_search): стирается и строится заново.
    atom_about и atom_derived защищены от удаления — в них только дописываются недостающие строки.
    Возвращает число просмотренных ревизий."""
    _require_autocommit(conn)
    with conn.transaction():
        conn.execute("DELETE FROM atom_property")
        rows = conn.execute("SELECT id, payload FROM atom_revision ORDER BY id").fetchall()
        for revision_id, body in rows:
            _project_atom(conn, revision_id, body)
        # card_key — выведена из текущих ревизий, как поиск: стирается и строится заново (П4.4)
        conn.execute("DELETE FROM card_key")
        for atom_id, kind, body in conn.execute(
                "SELECT c.atom_id, a.kind, c.payload FROM atom_current c JOIN atom a ON a.id = c.atom_id "
                "WHERE a.kind = 'document' AND c.payload ? 'bib'").fetchall():
            cards.refresh_keys(conn, atom_id, kind, body)
            citekeys.sync(conn, atom_id, body)
        return len(rows)


def _write_revision(conn, plan: _Planned, cs: uuid.UUID, agent: str, reason: str | None, at: datetime, *,
                    links: bool = True) -> Revision:
    """links False — the caller reconciles the machine links of the record itself (a tag rename first carries the
    proposals whose quote still stands, amemo/tags.py)."""
    item, record_id, body, content_hash = plan.item, plan.record_id, plan.body, plan.content_hash
    target = item.target
    if not plan.new and item.status is not None:
        set_status_locked(conn, target, record_id, item.status, agent=agent, reason=reason, at=at, pending_body=True)
    same = None if item.checkpoint else _unchanged(conn, plan)
    if same is not None:
        return Revision(target, record_id, same[0], same[1], content_hash, created=False)
    n = conn.execute(f"SELECT coalesce(max(n), 0) + 1 FROM {target}_revision WHERE {target}_id = %s",
                     (record_id,)).fetchone()[0]
    revision_id = uuid7()
    given = _PRESET.get()
    if given is not None and record_id in given.revisions:
        wanted_n = given.revisions[record_id][1]
        if wanted_n is None:            # a proposed version: the server numbers it under the lock of the record
            wanted_n = n
        if not plan.new and wanted_n != n:
            # своя ревизия существующей записи (отправка снова после восстановления сервера) — только с номером,
            # которого сервер ждёт: ни одна ревизия не переписывается, номера не перескакивают
            raise RecordError(f"revision_number: {plan.label}: revision {wanted_n} is not the next one on this "
                              f"server ({n})")
        revision_id, n = given.revisions[record_id][0], wanted_n
        _taken(conn, f"{target}_revision", revision_id, "revision")
        if not isinstance(n, int) or isinstance(n, bool) or n < 1:
            raise RecordError(f"{plan.label}: the revision number must be a whole number from 1")
    if n > numbering.N_MAX:
        raise RecordError(f"revision_limit: {plan.label}: the record reached its last revision number "
                          f"({numbering.N_MAX}) and is not edited further — copy its text into a new record")
    # parents (versions of one record, 0059): only when given, so a write without them reads as before
    # together (a shared text, 0065): the same, only for a revision written from a room
    extra_cols, extra_vals = [], []
    if item.parents:
        extra_cols.append("parents")
        extra_vals.append(list(item.parents))
    if item.together and target == "atom":
        extra_cols.append("together")
        extra_vals.append(Jsonb(item.together))
    conn.execute(
        f"INSERT INTO {target}_revision (id, {target}_id, n, schema_version, payload, content_hash, changeset_id, "
        "valid_from, valid_to, recorded_at, review_state" + "".join(f", {c}" for c in extra_cols) +
        ") VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s" + ", %s" * len(extra_cols) + ")",
        (revision_id, record_id, n, SCHEMA_VERSION[target], Jsonb(body), content_hash, cs,
         body.get("valid_from"), body.get("valid_to"), at, item.review_state, *extra_vals))
    if item.restore_revision is not None:
        source = conn.execute("SELECT id, content_hash FROM atom_revision WHERE atom_id = %s AND n = %s",
                              (record_id, item.restore_revision)).fetchone()
        if not source or source[1] != content_hash or plan.verbatim != verbatim.load(conn, target, [source[0]]).get(source[0], {}):
            raise RecordError(f"{plan.label}: restoring requires an exact copy of the selected revision")
        credits.copy(conn, revision_id, source[0], restored=True)
    verbatim.store(conn, target, revision_id, plan.verbatim)
    _project_atom(conn, revision_id, body)
    for position, source in enumerate(body.get("sources", [])):
        conn.execute(
            "INSERT INTO source (id, atom_revision_id, position, object_id, object_version, "
            "selectors, quote, edition_id, role) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)",
            (uuid7(), revision_id, position,
             source["object"].split(":", 1)[1], source["object_version"],
             Jsonb(source["selectors"]) if source.get("selectors") else None, source.get("quote"),
             source["edition"].split(":", 1)[1] if source.get("edition") else None, source.get("role")))
    try:
        _refresh(conn, target, record_id)
        search.refresh_record(conn, target, record_id)
    except RecordError as e:
        raise RecordError(f"{plan.label}: {e}") from e
    if not plan.new and links:
        _hide_outdated_links(conn, target, record_id)
    return Revision(target, record_id, revision_id, n, content_hash, created=True)


def _hide_outdated_links(conn, target: Target, record_id: uuid.UUID) -> None:
    """In the writer's own transaction, after an atom's current revision or status may have changed: a published
    machine link pinned to an older revision (or to a replaced atom) is retired at once and its decision becomes
    stale (link_review.reconcile), so no read path shows it until a new review. Those of an atom put away or refuted
    only rest (link_review.shown_sql). Manual links are never touched."""
    from . import link_review
    link_review.reconcile(conn, atoms=[record_id])


def _refresh(conn, target: Target, record_id: uuid.UUID) -> None:
    """Проекция текущей ревизии в записи: key, вид; редакция и её срок действия — у любого атома с edition_of (по
    свойствам тела, а не по коду вида; без valid_from срок пуст, как прежде у редакции без даты). Текущей ревизии нет
    (новая запись отклонена) — ключ и срок редакции освобождаются."""
    _refresh_many(conn, target, [record_id])


def _refresh_many(conn, target: Target, record_ids) -> None:
    """_refresh of several records, the same rows: their current bodies are read with one statement (a page of a
    first read), the writes go one a record."""
    ids = list(dict.fromkeys(record_ids))
    if not ids:
        return
    bodies = dict(conn.execute("SELECT atom_id, payload FROM atom_current WHERE atom_id = ANY(%s)",
                               (ids,)).fetchall())
    conn.execute("DELETE FROM edition WHERE atom_id = ANY(%s)", (ids,))
    for record_id in ids:
        body = bodies.get(record_id)
        if body is None:
            conn.execute("UPDATE atom SET key = NULL WHERE id = %s", (record_id,))
            conn.execute("DELETE FROM card_key WHERE atom_id = %s", (record_id,))
            continue
        kind = body.get("kind") or body.get("entity_class")      # текущая ревизия до служебной — amem.entity/1
        cards.refresh_keys(conn, record_id, kind, body)           # ключи карточки строятся с ревизией (4.6)
        if cards.is_card(kind, body):
            citekeys.sync(conn, record_id, body)                  # имена карточки только добавляются (8.3)
        try:
            conn.execute("UPDATE atom SET key = %s, kind = %s WHERE id = %s", (body.get("key"), kind, record_id))
            if body.get("edition_of"):
                edition_of = body["edition_of"].split(":", 1)[1]
                if edition_of == str(record_id):
                    raise RecordError("an edition cannot be an edition of itself")
                start, end = body.get("valid_from"), body.get("valid_to")
                valid = Range(date.fromisoformat(start), date.fromisoformat(end) if end else None, "[]") \
                    if start else None
                conn.execute("INSERT INTO edition (atom_id, edition_of, valid) VALUES (%s, %s, %s)",
                             (record_id, edition_of, valid))
        except psycopg.errors.UniqueViolation as e:
            raise RecordError(f"the key {body.get('key')!r} is already taken by another record in this crystal",
                              code="key_taken") from e
        except psycopg.errors.ExclusionViolation as e:
            raise RecordError("the validity period overlaps another edition of the same document",
                              code="edition_overlap") from e


def _log_status(conn, target, record_id, status, agent, reason, at) -> None:
    conn.execute("INSERT INTO status_log (id, target, record_id, status, agent, reason, changed_at) "
                 "VALUES (%s, %s, %s, %s, %s, %s, %s)", (uuid7(), target, record_id, status, agent, reason, at))


def _node(ref: str) -> tuple[str, str]:
    prefix, rest = ref.split(":", 1)
    return TARGET[prefix], rest


@dataclass
class _LinkPlan:
    payload: dict
    src_kind: str
    src: str
    dst_kind: str
    dst: str
    ends: list[tuple[str, str]]        # у симметричной — оба направления


def _plan_link(conn, payload: dict, refs: dict, label: str, crystal=None) -> _LinkPlan:
    """Концы связи → UUID, проверка вида связи и пары концов; ошибка — с меткой links[i]. Ключи концов ищутся
    сначала в кристалле пакета crystal."""
    rel = payload["rel"]
    try:
        try:
            src_kind, src = _node(resolve_ref(conn, payload["src"], refs, crystal))
            dst_kind, dst = _node(resolve_ref(conn, payload["dst"], refs, crystal))
        except RecordError as e:
            raise RecordError(f"link {rel}: {e}") from e
        from .ontology import registry
        if registry.available(conn):
            source_home, = conn.execute("SELECT crystal FROM atom WHERE id=%s", (src,)).fetchone()
            dest_home, = conn.execute("SELECT crystal FROM atom WHERE id=%s", (dst,)).fetchone()
            concept = registry.concept(conn, source_home, "rel", rel)
            if source_home != dest_home:
                other = registry.concept(conn, dest_home, "rel", rel)
                if not registry.same_relation(rel, concept and concept[0], other and other[0]):
                    raise RecordError(f"link {rel}: endpoint ontologies disagree")
        else:
            concept = conn.execute("SELECT data FROM concept WHERE scheme='rel' AND code=%s", (rel,)).fetchone()
        if concept is None:
            raise RecordError(f"unknown link type {rel!r}")
        if concept[0].get("via_field"):
            raise RecordError(f"the link {rel} is set by the atom field {concept[0]['via_field']}, not by a link")
        pairs = concept[0].get("pairs", [])
        if f"{src_kind}>{dst_kind}" not in pairs:
            raise RecordError(f"link {rel}: {src_kind} → {dst_kind} is not allowed (allowed: {', '.join(pairs)})")
        if src == dst:
            raise RecordError(f"link {rel}: a record cannot point to itself")
        homes = conn.execute("SELECT crystal FROM atom WHERE id = ANY(%s::uuid[]) ORDER BY id = %s::uuid DESC",
                             ([src, dst], src)).fetchall()
        if len(homes) == 2 and homes[0][0] != homes[1][0] and _closed(conn, homes[0][0]) is not None:
            # the record of the team crystal is src (first); the other end is named, so the editor offers to publish
            # it instead of only failing
            raise RecordError(f"link {rel}: cross_crystal: atm:{dst} — a record of a team crystal cannot link to a "
                              "record of another crystal; publish it into the team crystal first")
    except RecordError as e:
        raise RecordError(f"{label}: {e}") from e
    ends = [(src, dst)] + ([(dst, src)] if concept[0].get("symmetric") else [])
    return _LinkPlan(payload, src_kind, src, dst_kind, dst, ends)


def _link_id(conn, payload: dict, keep_id: bool, label: str) -> uuid.UUID:
    """id новой связи: свой, или — с keep_ids — id связи из подборки (UUIDv7, не занятый другой связью)."""
    if not keep_id or payload.get("id") is None:
        return uuid7()
    link_id = as_uuid(payload["id"], f"{label}.id")
    if not UUID7.fullmatch(str(link_id)):
        raise RecordError(f"{label}: the id of the link is not a UUIDv7")
    if conn.execute("SELECT 1 FROM link WHERE id = %s", (link_id,)).fetchone() is not None:
        raise RecordError(f"{label}: the link id {link_id} is already taken")
    return link_id


def _write_link(conn, plan: _LinkPlan, cs: uuid.UUID, agent: str, at: datetime, keep_id: bool = False,
                label: str = "") -> uuid.UUID:
    payload, rel = plan.payload, plan.payload["rel"]
    existing = _active_link(conn, rel, plan.ends)
    if existing is not None:
        return existing
    given = _PRESET.get()
    key = (rel, uuid.UUID(str(plan.src)), uuid.UUID(str(plan.dst)))
    if given is not None and key in given.links:
        link_id = _taken(conn, "link", given.links[key], "link")
    else:
        link_id = _link_id(conn, payload, keep_id, label)
    try:
        with conn.transaction():             # точка сохранения: одновременный дубль не обрывает весь пакет
            conn.execute(
                "INSERT INTO link (id, rel, src_atom, dst_atom, note, qualifiers, confidence, "
                "changeset_id, agent, created_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                (link_id, rel, plan.src, plan.dst,
                 Jsonb(payload["note"]) if payload.get("note") else None,
                 Jsonb(payload["qualifiers"]) if payload.get("qualifiers") else None,
                 payload.get("confidence"), cs, agent, at))
    except psycopg.errors.UniqueViolation:
        existing = _active_link(conn, rel, plan.ends)     # такую же связь только что записал соседний писатель
        if existing is None:
            raise
        return existing
    return link_id


def _active_link(conn, rel: str, ends: list[tuple[str, str]]) -> uuid.UUID | None:
    for a, b in ends:
        row = conn.execute("SELECT id FROM link WHERE rel = %s AND src_atom = %s AND dst_atom = %s "
                           "AND retired_at IS NULL", (rel, a, b)).fetchone()
        if row is not None:
            return row[0]
    return None


def commit(conn: psycopg.Connection, items: Sequence[Item], links: Sequence[dict] = (), *, agent: str,
           activity: uuid.UUID | None = None, reason: str | None = None, check_report: dict | None = None,
           keep_ids: bool = False, crystal: uuid.UUID | str | None = None) -> Committed:
    """Записать принятый пакет изменений целиком или не записать ничего (порядок — в описании модуля).

    keep_ids — для подборок из другой базы: record_id, которого здесь нет, — новая запись с этим id (UUIDv7), а не
    ошибка; новая связь с полем id — связь с этим id. Без него record_id —
    только существующая запись, а id связи не читается.

    crystal — кристалл новых записей пакета (amemo.crystals); None — основной. Правка существующей записи её не
    переносит."""
    _require_autocommit(conn)
    if crystal is not None:
        from . import crystals
        crystal = crystals.as_id(crystal)
    if not items and not links:
        raise RecordError("the batch is empty")
    refs: dict[str, str] = {}
    planned: list[_Planned] = []
    for i, item in enumerate(items):
        check_target(item.target)
        ref = item.payload.get("ref")
        new = item.record_id is None
        if not new:
            record_id = as_uuid(item.record_id, f"items[{i}].record_id")
            label = ref or f"{PREFIX[item.target]}:{record_id}"
            from . import visibility
            # облачный вызов: правка записи вне выдачи — как правка несуществующей (visibility, повтор ревью NEW-1)
            if conn.execute(f"SELECT 1 FROM atom WHERE id = %s AND {visibility.sql('atom')}",
                            (record_id,)).fetchone() is None:
                if not keep_ids or visibility.current() is not None:
                    raise RecordError(f"{label}: no such record")
                _check_new_id(conn, item.target, record_id, label)
                new = True
        else:
            given = _PRESET.get()
            if given is not None and ref in given.records:
                record_id = given.records[ref]
                if not UUID7.fullmatch(str(record_id)):
                    raise RecordError(f"{ref}: the id of a new record is not a UUIDv7")
                if conn.execute("SELECT 1 FROM atom WHERE id = %s", (record_id,)).fetchone() is not None:
                    raise RecordError(f"id_taken: {ref}: the record id {record_id} is already taken")
            else:
                record_id = uuid7()
            label = ref or f"items[{i}]"
        if ref:
            if ref in refs:
                raise RecordError(f"{ref}: twice in one batch")
            refs[ref] = f"{PREFIX[item.target]}:{record_id}"
        code = item.payload.get("kind")
        from .ontology import registry
        if registry.available(conn):
            home = crystal if new else conn.execute("SELECT crystal FROM atom WHERE id=%s", (record_id,)).fetchone()[0]
            known = registry.concept(conn, home, "kind", code)
        else:
            known = conn.execute("SELECT 1 FROM concept WHERE scheme='kind' AND code=%s", (code,)).fetchone()
        if code is not None and known is None:
            raise RecordError(f"{label}: kind {code!r}: the loaded packs have no such code")
        planned.append(_Planned(item, record_id, label, new))
    created = [p.record_id for p in planned if p.new]
    if len(set(created)) < len(created):
        raise RecordError("a new record with the same id twice in one batch")
    return _commit_planned(conn, planned, links, refs, created, agent=agent, activity=activity, reason=reason,
                           check_report=check_report, keep_ids=keep_ids, crystal=crystal)


def _commit_planned(conn, planned: list[_Planned], links, refs: dict, created: list, *, agent: str, activity,
                    reason, check_report, keep_ids: bool, crystal) -> Committed:
    """Транзакция commit (шаги 2–7 описания модуля) над уже спланированной пачкой."""
    with conn.transaction():
        _ensure_agent(conn, agent)
        if crystal is not None and created:
            _lock_crystal(conn, crystal)              # до записей: вливание берёт кристалл, затем его записи
        existing = sorted({(p.item.target, p.record_id) for p in planned if not p.new},
                          key=lambda pair: pair[1])
        marks = [_lock(conn, target, record_id) for target, record_id in existing]
        at = max([_now(), *marks])                   # часы — после блокировок: ожидание чужой записи не в счёт
        cs = _new_changeset(conn, agent=agent, activity=activity, reason=reason, state="approved",
                            check_report=check_report, at=at)
        result = Committed(cs, refs=refs)
        for p in planned:
            if p.new:
                _insert_record(conn, p.item, p.record_id, agent, at, crystal)
        for p in planned:
            p.crystal = crystal if p.new else conn.execute("SELECT crystal FROM atom WHERE id = %s",
                                                           (p.record_id,)).fetchone()[0]
            _prepare_body(conn, p, refs)
        home = crystal or (planned[0].crystal if planned else None)
        link_plans = [_plan_link(conn, payload, refs, f"links[{i}]", home) for i, payload in enumerate(links)]
        for p in planned:
            result.revisions.append(_write_revision(conn, p, cs, agent, reason, at))
        order = sorted(range(len(link_plans)), key=lambda i: (link_plans[i].payload["rel"], min(link_plans[i].ends)))
        written = {i: _write_link(conn, link_plans[i], cs, agent, at, keep_ids, f"links[{i}]")
                   for i in order}
        from .check.level1 import require_completion_links
        for plan in planned:
            if plan.item.status in ("verified", "auto_verified"):
                require_completion_links(conn, plan.record_id)
        result.links = [written[i] for i in range(len(link_plans))]          # id — в порядке пачки
    return result


def reject(conn: psycopg.Connection, *, agent: str, check_report: dict, activity: uuid.UUID | None = None,
           reason: str | None = None) -> uuid.UUID:
    """Отклонённый пакет: записей не появляется, сам пакет хранится для статистики ошибок."""
    _require_autocommit(conn)
    with conn.transaction():
        _ensure_agent(conn, agent)
        return _new_changeset(conn, agent=agent, activity=activity, reason=reason, state="rejected",
                              check_report=check_report, at=_now())


def set_status_locked(conn, target: Target, record_id: uuid.UUID, status: str, *, agent: str, reason: str | None,
                      at: datetime, pending_body=False) -> None:
    """Сменить статус записи, уже заблокированной в текущей транзакции; тот же статус — ничего не делает."""
    current = conn.execute(f"SELECT status FROM {target} WHERE id = %s", (record_id,)).fetchone()
    if current is None:
        raise RecordError(f"{PREFIX[target]}:{record_id}: no such record")
    if current[0] == status:
        return
    if status in ("verified", "auto_verified") and not pending_body:
        from .check.level1 import require_completion_links
        require_completion_links(conn, record_id)
    conn.execute(f"UPDATE {target} SET status = %s, status_changed_at = %s WHERE id = %s", (status, at, record_id))
    _log_status(conn, target, record_id, status, agent, reason, at)
    _hide_outdated_links(conn, target, record_id)  # a replaced atom keeps no machine link on the map
    if current[0] == "superseded":
        _end_redirect(conn, record_id, agent=agent, at=at)


def _end_redirect(conn, record_id: uuid.UUID, *, agent: str, at: datetime) -> None:
    """Запись снова не заменена: её переадресация merged_into выводится из оборота отдельным пакетом (M1 рецензии) —
    иначе обращения к живой записи вели бы на другую, а встречное объединение дало бы цикл."""
    live = [r[0] for r in conn.execute("SELECT id FROM link WHERE rel = 'merged_into' AND src_atom = %s "
                                       "AND retired_at IS NULL", (record_id,))]
    if not live:
        return
    cs = _new_changeset(conn, agent=agent, activity=None, reason=f"atm:{record_id} is no longer superseded: its "
                        "merge redirect ends", state="approved", check_report=None, at=at)
    conn.execute("UPDATE link SET retired_at = greatest(%s, created_at), retired_by = %s WHERE id = ANY(%s::uuid[])",
                 (at, cs, live))


def set_status(conn: psycopg.Connection, target: Target, record_id: uuid.UUID, status: str, *, agent: str,
               reason: str | None = None) -> None:
    _require_autocommit(conn)
    target = as_target(target)
    record_id = as_uuid(record_id, "record_id")
    with conn.transaction():
        _ensure_agent(conn, agent)
        last = _lock(conn, target, record_id)
        at = max(_now(), last)
        set_status_locked(conn, target, record_id, status, agent=agent, reason=reason, at=at)


def decide(conn: psycopg.Connection, target: Target, revision_id: uuid.UUID, accept: bool, *, agent: str) -> None:
    """Решение человека по ревизии, ждущей проверки. Принятая становится текущей, если после неё нет более новой
    действующей ревизии; отклонённая текущей не бывает. Бывший объект, чья текущая ревизия после решения — amem.entity/1,
    в той же транзакции получает служебную ревизию формы атома (legacy_entities, спецификация objects-as-atoms, разд. 3.2)."""
    from . import legacy_entities

    _require_autocommit(conn)
    target = as_target(target)
    revision_id = as_uuid(revision_id, "revision_id")
    with conn.transaction():
        _ensure_agent(conn, agent)
        row = conn.execute(f"SELECT {target}_id, payload, content_hash FROM {target}_revision WHERE id = %s",
                           (revision_id,)).fetchone()
        if row is None:
            raise RecordError(f"no revision {revision_id}")
        if accept and canon.content_hash(row[1]) != row[2]:
            raise RecordError(f"the stored proposal for revision {revision_id} differs from its content hash")
        record_id = row[0]
        # как у писателей: проекция считается после чужой записи; решение не раньше записи, даже если часы ушли назад
        last = _lock(conn, target, record_id)
        at = max(_now(), last)
        # принятое новое оформление (tags.lay_out) — те же слова, что и у текста, с которого его сняли (details.tidied):
        # пока этот текст действует, всё, что на нём держалось, переходит к новому
        laid = conn.execute(
            "SELECT o.id, o.n, o.payload FROM atom_revision w "
            "JOIN review_item i ON i.record_id = w.atom_id AND i.atom_revision_id = w.id "
            f"JOIN {present_sql('w.atom_id')} c ON c.n < w.n "
            "JOIN atom_revision o ON o.id = c.id AND o.content_hash = i.details->>'tidied' "
            "WHERE w.id = %s LIMIT 1", (revision_id,)).fetchone() if accept and target == "atom" else None
        try:
            conn.execute(f"UPDATE {target}_revision SET review_state = %s, reviewed_by = %s, reviewed_at = %s "
                         "WHERE id = %s", ("accepted" if accept else "declined", agent, at, revision_id))
        except psycopg.errors.RaiseException as e:
            if str(e).startswith("amemo_right:"):
                raise                                 # an agent that only reads this crystal (0096)
            raise RecordError(f"the revision {revision_id} is not waiting for review — it is already decided") from e
        try:
            _refresh(conn, target, record_id)
            search.refresh_record(conn, target, record_id)
        except RecordError as e:
            raise RecordError(f"{PREFIX[target]}:{record_id}: {e}") from e
        if laid is not None:
            from . import carried
            carried.follow(conn, record_id, laid, revision_id, at)
        _hide_outdated_links(conn, target, record_id)
        legacy_entities.upgrade_one(conn, record_id)


REVERTED_STATUS = "deprecated"          # запись, которую создал отменённый пакет, выводится из оборота


def revert(conn: psycopg.Connection, changeset_id, *, agent: str, reason: str | None = None) -> dict:
    """Отменить принятый пакет изменений целиком — одним новым пакетом (приём ветки omnigraph: работу агента
    выбрасывают разом, а не по записи). История не стирается: всё, что сделала отмена, — новые ревизии, смены
    статуса и вывод связей от её имени.

    По каждой ревизии пакета:
    - запись создана пакетом — выводится из оборота (REVERTED_STATUS);
    - пакет её правил — новой ревизией возвращается тело прежней действующей ревизии, и статус — тот, что был до
      пакета;
    - ревизия пакета ждёт проверки — отклоняется (текущей она и не была);
    - запись после пакета правили ещё (его ревизия уже не текущая) — не трогается, попадает в skipped:
      отмена не затирает чужую позднейшую правку. У пакета просьб (authorship.REQUEST_REPORT) при такой записи
      остаются и связи, поставленные от неё.
    Связи, созданные пакетом и ещё действующие, выводятся из оборота. Что вернула отмена прежней отмены этого же пакета
    (way_back.undo) — тоже его: пакет отменяется ещё раз. Ответ: changeset_id отмены, reverted,
    retired, restored, declined, skipped [{ref, why}], links — число выведенных связей."""
    from . import legacy_entities, review

    _require_autocommit(conn)
    cs = as_uuid(changeset_id, "changeset_id")
    with conn.transaction():
        _ensure_agent(conn, agent)
        row = conn.execute("SELECT state, created_at, report_format FROM changeset WHERE id = %s",
                           (cs,)).fetchone()
        if row is None:
            raise RecordNotFound(f"no changeset {cs}")
        if row[0] != "approved":
            raise RecordError(f"the changeset {cs} was rejected by the check: it wrote nothing to revert")
        if row[2] == authorship.TAG_REPORT:
            # a general revert would reset the status of each record and close its review items
            raise RecordError(f"the changeset {cs} is a tag rename: rename the tag back in Settings instead",
                              code="tag_rename")
        if row[2] == authorship.FORM_REPORT:
            raise RecordError(f"the changeset {cs} only tidied the layout: restore the version before it on the page "
                              "of the record instead", code="layout_tidied")
        made_at = row[1]
        back = put_back(conn, cs)
        revisions = [("atom", *r) for r in conn.execute(
            "SELECT r.atom_id, r.id, r.n, r.review_state FROM atom_revision r WHERE r.changeset_id = %(cs)s "
            # its edit that was asked about again (needs._record_back): the item keeps the batch
            "OR (r.changeset_id = ANY(%(back)s::uuid[]) AND r.review_state IN ('pending', 'accepted') AND EXISTS "
            "(SELECT 1 FROM review_item i WHERE i.atom_revision_id = r.id AND i.changeset_id = %(cs)s))",
            {"cs": cs, "back": back}).fetchall()]
        asked = {r[1] for r in revisions if r[4] in ("pending", "accepted")}
        newest = {r[1]: r[2] for r in sorted(revisions, key=lambda r: r[3]) if r[4] in ("none", "accepted")}
        pairs = sorted({(t, record_id) for t, record_id, *_ in revisions}, key=lambda pair: pair[1])
        last = _lock_many(conn, pairs)                 # порядок блокировок — как у commit: по id записи
        at = max(_now(), last) if last is not None else _now()
        why = reason or f"revert of {cs}"
        new_cs = _new_changeset(conn, agent=agent, activity=None, reason=why, state="approved", check_report=None,
                                at=at)
        out = {"changeset_id": str(new_cs), "reverted": str(cs), "retired": [], "restored": [], "declined": [],
               "skipped": [], "links": 0}
        touched = []
        whole: list[uuid.UUID] = []                    # записи, которые остаются целиком, со связями пакета
        for t, record_id, revision_id, n, state in sorted(revisions, key=lambda r: (str(r[1]), r[3])):
            ref = f"{PREFIX[t]}:{record_id}"
            if state == "declined":
                if record_id not in asked:             # иначе о ней спросили снова: та ревизия — ниже
                    out["skipped"].append({"ref": ref, "why": "declined"})
                continue
            if state == "pending":
                conn.execute(f"UPDATE {t}_revision SET review_state = 'declined', reviewed_by = %s, reviewed_at = %s "
                             "WHERE id = %s", (agent, at, revision_id))
                out["declined"].append(ref)
                touched.append((t, record_id))
                continue
            # a later tag rename or a tidied layout is not a new text: the revision of the batch still holds it
            current = authorship.text_head(conn, record_id)
            if current is None or (current[0] != revision_id and not (newest[record_id] == revision_id
                                                                       and _written_by(conn, current[0], back))):
                out["skipped"].append({"ref": ref, "why": "changed_later"})
                if row[2] == authorship.REQUEST_REPORT:
                    whole.append(record_id)
                continue
            status = conn.execute(f"SELECT status FROM {t} WHERE id = %s", (record_id,)).fetchone()[0]
            # a merge (accepting a proposed version) has two parents, the main version before it and the proposal:
            # undoing it brings back that main text, and the proposal waits again (review.reopen)
            parents = conn.execute(f"SELECT parents FROM {t}_revision WHERE id = %s", (revision_id,)).fetchone()[0]
            merge = parents if parents and len(parents) == 2 else None
            if merge is not None:
                previous = conn.execute(
                    f"SELECT payload, id FROM {t}_revision WHERE {t}_id = %s AND coalesce(origin, id) = %s "
                    "ORDER BY n LIMIT 1", (record_id, merge[0])).fetchone()
                merge = merge if previous is not None else None
            if merge is None:
                previous = conn.execute(
                    f"SELECT payload, id FROM {t}_revision WHERE {t}_id = %s AND n < %s "
                    "AND review_state IN ('none', 'accepted') ORDER BY n DESC LIMIT 1", (record_id, n)).fetchone()
            if previous is None:                       # запись создана этим пакетом
                if status in ("deprecated", "superseded"):
                    out["skipped"].append({"ref": ref, "why": "retired"})
                    continue
                set_status_locked(conn, t, record_id, REVERTED_STATUS, agent=agent, reason=why, at=at)
                out["retired"].append(ref)
            else:
                restored = verbatim.overlay(conn, t, previous[1], previous[0])   # the exact text comes back too
                restored = legacy_entities.as_atom_payload(restored)            # тело бывшего объекта — в форме атома
                plan = _Planned(Item(t, restored, record_id, checkpoint=True), record_id, ref, new=False)
                _prepare_body(conn, plan, {})
                made = _write_revision(conn, plan, new_cs, agent, why, at)
                credits.copy(conn, made.revision_id, previous[1], restored=True)
                before = conn.execute(
                    "SELECT status FROM status_log WHERE record_id = %s AND changed_at < %s "
                    "ORDER BY changed_at DESC, id DESC LIMIT 1", (record_id, made_at)).fetchone()
                if before is not None and before[0] != status:
                    set_status_locked(conn, t, record_id, before[0], agent=agent, reason=why, at=at)
                out["restored"].append(ref)
                if merge is not None and review.reopen(conn, t, record_id, merge[1], agent=agent, at=at,
                                                       changeset_id=new_cs) is not None:
                    out.setdefault("reopened", []).append(ref)
            touched.append((t, record_id))
        for t, record_id in touched:
            _refresh(conn, t, record_id)
            search.refresh_record(conn, t, record_id)
            review.close_stale(conn, t, record_id, at=at)
            _hide_outdated_links(conn, t, record_id)
        batches = [cs, *back]
        _lock_published(conn, "SELECT id FROM link WHERE changeset_id = ANY(%s::uuid[]) AND retired_at IS NULL",
                        (batches,))
        retired = [r[0] for r in conn.execute(
            "UPDATE link SET retired_at = greatest(%s, created_at), retired_by = %s "
            "WHERE changeset_id = ANY(%s::uuid[]) AND retired_at IS NULL AND src_atom <> ALL(%s::uuid[]) RETURNING id",
            (at, new_cs, batches, whole)).fetchall()]
        _unpublish(conn, retired, "reverted", at)
        out["links"] = len(retired)
    return out


def put_back(conn, cs: uuid.UUID) -> list[uuid.UUID]:
    """The changesets in which the reverting of the batch cs was undone (authorship.back_report)."""
    return [r[0] for r in conn.execute("SELECT id FROM changeset WHERE report_format = %s "
                                       "AND check_report->>'of' = %s", (authorship.BACK_REPORT, str(cs))).fetchall()]


def _written_by(conn, revision_id: uuid.UUID, batches: list[uuid.UUID]) -> bool:
    return conn.execute("SELECT changeset_id = ANY(%s::uuid[]) FROM atom_revision WHERE id = %s",
                        (batches, revision_id)).fetchone()[0]


def _lock_published(conn, links_sql: str, params) -> None:
    """Lock the review proposals of these links before the links themselves: the order link_review uses
    (proposal, then link), so a concurrent reconcile or verdict cannot deadlock with this retirement."""
    conn.execute(f"SELECT id FROM link_proposal WHERE link_id IN ({links_sql}) ORDER BY id FOR UPDATE", params)


def _unpublish(conn, link_ids, why: str, at: datetime) -> None:
    """A published review decision whose link was retired by an ordinary operation (revert, retire_link) is no
    longer published: state stale with the reason (reverted, retired), like link_review's own 'replaced'. The link
    id and the applied review stay as history; an owner veto (withdrawn) is a different state and is not set here."""
    if link_ids:
        conn.execute("UPDATE link_proposal SET state = 'stale', pending_reason = %s, claimed_by = NULL, "
                     "claimed_until = NULL, decided_at = greatest(%s, created_at) "
                     "WHERE link_id = ANY(%s::uuid[]) AND state = 'published'", (why, at, list(link_ids)))


def retire_link(conn: psycopg.Connection, link_id: uuid.UUID, *, agent: str, reason: str) -> uuid.UUID:
    """Вывести связь из оборота отдельным пакетом изменений; сама связь остаётся в истории."""
    _require_autocommit(conn)
    link_id = as_uuid(link_id, "link_id")
    with conn.transaction():
        _ensure_agent(conn, agent)
        _lock_published(conn, "SELECT %s::uuid", (link_id,))
        row = conn.execute("SELECT created_at FROM link WHERE id = %s AND retired_at IS NULL FOR UPDATE",
                           (link_id,)).fetchone()
        if row is None:
            raise RecordError(f"no link {link_id}, or it is already retired")
        at = max(_now(), row[0])
        cs = _new_changeset(conn, agent=agent, activity=None, reason=reason, state="approved", check_report=None, at=at)
        conn.execute("UPDATE link SET retired_at = %s, retired_by = %s WHERE id = %s", (at, cs, link_id))
        _unpublish(conn, [link_id], "retired", at)
    return cs
