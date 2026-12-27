"""Локальные кристаллы (спецификация 2026-12-13-amemo-crystals-design): кристалл — пометка записи (atom.crystal),
а не отдельная база.

Основной кристалл — id = base_id из meta. Его создаёт миграция 0032 (у базы уже есть base_id) или ensure_main
в db.prepare (новая база: base_id рождается после миграций, а id выдаёт только amemo/ids.py). Атом, для которого
кристалл не указан, попадает в основной: значение по умолчанию колонки — SQL-функция amemo_main_crystal().

Кристалл — свойство записи, как папка: перенос не создаёт ревизию, каждое действие — строка журнала crystal_log
(только добавление; person — человек действия, amemo.identity). Удаления нет: пустой кристалл вливают в другой;
основной не вливается. Имя — по тому же правилу, что имя базы (clean_name: NFC, 1–80 знаков, без невидимых
знаков); среди действующих не повторяется без учёта регистра — это сверяет Python (str.casefold) под блокировкой
имён: lower() в базе зависит от локали кластера.

У основного кристалла и базы одно имя: переименование основного пишет и meta.base_name, а db.set_base_name
(amemo base --name) переименовывает основной кристалл — оба через set_main_name. Если после обновления до 0032
имена разошлись, при старте они не сводятся: общим станет имя следующего переименования.

Права проверяет api: все действия — только человек, как структура папок.

Блокировки:
1. агент и его человек — до блокировок (records._ensure_agent);
2. имена — рекомендательная блокировка CRYSTALS_LOCK у создания и переименования;
3. строки кристаллов — FOR UPDATE у вливания (оба, по возрастанию id), FOR SHARE у переноса и у создания записи
   в кристалле (records.commit): запись не ляжет в кристалл, который в этот миг вливают;
4. записи — records._lock_many по возрастанию id; время — после блокировок и не раньше последнего изменения записи.
Соединение — только в режиме autocommit (db.connect). Ответы — словари, совместимые с JSON.
"""
from __future__ import annotations

import unicodedata
import uuid
from collections.abc import Iterable
from datetime import datetime, timezone

import psycopg
from psycopg.types.json import Jsonb

from . import folders, identity, records
from .ids import uuid7

MAIN_NAME = "Основной"
# names a personal crystal gets by itself, in both languages of the screen: the main one and the three destinations
# (catalyst/destinations.NAMES). default_names turns one into the other while the person has not renamed it
DEFAULT_NAMES = {"main": {"ru": MAIN_NAME, "en": "Main"},
                 "inbox": {"ru": "Входящие", "en": "Inbox"},
                 "agent_inbox": {"ru": "От AI", "en": "From AI"},
                 "catalyst": {"ru": "Каталист", "en": "Catalyst"}}
NAME_MAX = 80
CRYSTALS_LOCK = 0x616D656D00000006  # ключ pg_advisory_xact_lock имён кристаллов: «amemo» + 6


class CrystalError(ValueError):
    """Неверное имя или действие с кристаллом. code: invalid, exists, not_found, retired, main."""

    def __init__(self, message: str, *, code: str):
        super().__init__(message)
        self.code = code


def main_id(conn: psycopg.Connection) -> uuid.UUID | None:
    """id основного кристалла — base_id базы; None — у базы ещё нет base_id."""
    row = conn.execute("SELECT value #>> '{}' FROM meta WHERE key = 'base_id'").fetchone()
    return uuid.UUID(row[0]) if row else None


def ensure_main(conn: psycopg.Connection) -> None:
    """Основной кристалл базы, у которой base_id появился после миграции 0032 (новая база, db.prepare). Уже есть
    или база ещё до 0032 — ничего. Строки журнала нет: кристалл создал не человек."""
    if conn.execute("SELECT to_regclass('crystal')").fetchone()[0] is None:
        return
    conn.execute(
        "INSERT INTO crystal (id, name) SELECT (m.value #>> '{}')::uuid, "
        "coalesce(nullif(btrim(left(n.value #>> '{}', %(max)s)), ''), %(name)s) "
        "FROM meta m LEFT JOIN meta n ON n.key = 'base_name' WHERE m.key = 'base_id' "
        "ON CONFLICT (id) DO NOTHING", {"max": NAME_MAX, "name": MAIN_NAME})


def default_names(conn: psycopg.Connection, lang, owner: str | None = None) -> list[dict]:
    """The language of the screen is known (start, the choice in Settings): a personal crystal whose name is still the
    default one of the other language (the main one, the three destinations of owner; «Входящие (2)» too) takes the
    name of this language. A name the person changed stays; a name taken by another crystal stays; a cloud copy is
    never touched. No line in the journal of the person's changes: the person did not rename anything. Answer: the
    renamed ones, [{id, from, to}]."""
    import re

    from . import team
    if lang not in ("ru", "en"):
        raise CrystalError("lang: ru or en", code="invalid")
    if conn.execute("SELECT to_regclass('crystal')").fetchone()[0] is None or team.initialised(conn):
        return []
    other = "en" if lang == "ru" else "ru"
    targets: list[tuple[uuid.UUID, str]] = []
    main = main_id(conn)
    if main is not None:
        targets.append((main, "main"))
    if owner and conn.execute("SELECT to_regclass('catalyst_destination')").fetchone()[0] is not None:
        targets += [(r[1], r[0]) for r in conn.execute(
            "SELECT purpose, crystal FROM catalyst_destination WHERE owner = %s ORDER BY purpose", (owner,)).fetchall()
            if r[0] in DEFAULT_NAMES]
    renamed: list[dict] = []
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (CRYSTALS_LOCK,))
        for cid, purpose in targets:
            row = conn.execute("SELECT name FROM crystal WHERE id = %s AND retired_at IS NULL AND mirror IS NULL",
                               (cid,)).fetchone()
            if row is None:
                continue
            if conn.execute("SELECT 1 FROM crystal_log WHERE crystal = %s AND action = 'rename' LIMIT 1",
                            (cid,)).fetchone():
                continue                    # the person named it, even with a default word (read-6 live-moved-7)
            found = re.fullmatch(re.escape(DEFAULT_NAMES[purpose][other]) + r"( \(\d{1,4}\))?", row[0])
            if found is None:
                continue
            new = DEFAULT_NAMES[purpose][lang] + (found.group(1) or "")
            if conn.execute("SELECT 1 FROM crystal WHERE lower(name) = lower(%s) AND id <> %s AND retired_at IS NULL",
                            (new, cid)).fetchone():
                continue
            conn.execute("UPDATE crystal SET name = %s WHERE id = %s", (new, cid))
            renamed.append({"id": str(cid), "from": row[0], "to": new})
    return renamed


def _now() -> datetime:
    return datetime.now(timezone.utc)


def clean_name(name, what: str) -> str:
    """Общее правило имени кристалла и базы: NFC, без пробелов по краям, 1–NAME_MAX знаков, без управляющих
    и невидимых знаков (как сегмент папки). Нарушение — ValueError с сообщением «what: …»."""
    if not isinstance(name, str):
        raise ValueError(f"{what} {name!r}: a string is required")
    value = unicodedata.normalize("NFC", name).strip()
    if not value:
        raise ValueError(f"{what}: empty")
    if len(value) > NAME_MAX:
        raise ValueError(f"{what}: {len(value)} characters, up to {NAME_MAX} are allowed")
    bad = next((ch for ch in value if ch not in folders._ALLOWED and unicodedata.category(ch) in folders._FORBIDDEN),
               None)
    if bad is not None:
        raise ValueError(f"{what}: an invisible or control character U+{ord(bad):04X}")
    return value


def check_name(name) -> str:
    """Имя кристалла по clean_name; неверное — CrystalError с кодом invalid."""
    try:
        return clean_name(name, "crystal name")
    except ValueError as e:
        raise CrystalError(str(e), code="invalid") from None


def set_main_name(conn: psycopg.Connection, name: str) -> str | None:
    """Одно имя основного кристалла и базы, в транзакции вызывающего: под CRYSTALS_LOCK — проверка, что имя не
    занято другим действующим кристаллом (exists), строка основного кристалла и meta.base_name. Вернуть прежнее
    имя основного кристалла (None — его ещё нет: база до 0032 или без base_id). name — уже по clean_name."""
    conn.execute("SELECT pg_advisory_xact_lock(%s)", (CRYSTALS_LOCK,))
    old = None
    if conn.execute("SELECT to_regclass('crystal')").fetchone()[0] is not None:
        main = main_id(conn)
        row = conn.execute("SELECT name FROM crystal WHERE id = %s FOR UPDATE", (main,)).fetchone() if main else None
        if row is not None:
            old = row[0]
            _free(conn, name, but=main)
            if old != name:
                conn.execute("UPDATE crystal SET name = %s WHERE id = %s", (name, main))
    conn.execute("INSERT INTO meta (key, value) VALUES ('base_name', %s) "
                 "ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", (Jsonb(name),))
    return old


def as_id(value, what: str = "crystal") -> uuid.UUID:
    """id кристалла из UUID или строки; иначе CrystalError с кодом invalid."""
    if isinstance(value, uuid.UUID):
        return value
    if isinstance(value, str):
        try:
            return uuid.UUID(value.strip())
        except ValueError:
            pass
    raise CrystalError(f"{what} {value!r}: the UUID of a crystal is required", code="invalid")


_VIEW = ("SELECT c.id, c.name, c.created_at, c.id = amemo_main_crystal() AS main, "
         "(SELECT count(*) FROM atom a WHERE a.crystal = c.id) AS atoms FROM crystal c")


def _view(row) -> dict:
    crystal_id, name, created_at, main, atoms = row
    return {"id": str(crystal_id), "name": name, "main": bool(main), "atoms": atoms,
            "created_at": created_at.isoformat()}


def listing(conn: psycopg.Connection) -> list[dict]:
    """Действующие кристаллы {id, name, main, atoms, created_at}: основной первым, затем по имени."""
    rows = conn.execute(_VIEW + " WHERE c.retired_at IS NULL ORDER BY main DESC, lower(c.name), c.id").fetchall()
    return [_view(row) for row in rows]


def get(conn: psycopg.Connection, crystal_id) -> dict:
    """Кристалл (и влитый) {id, name, main, atoms, created_at}; нет — CrystalError с кодом not_found."""
    crystal_id = as_id(crystal_id)
    row = conn.execute(_VIEW + " WHERE c.id = %s", (crystal_id,)).fetchone()
    if row is None:
        raise CrystalError(f"no crystal {crystal_id}", code="not_found")
    return _view(row)


def require_active(conn: psycopg.Connection, crystal_id, *, lock: str = "") -> str:
    """Имя действующего кристалла; нет — not_found, влит — retired. lock — «FOR SHARE» или «FOR UPDATE» строки."""
    crystal_id = as_id(crystal_id)
    row = conn.execute(f"SELECT name, retired_at, merged_into FROM crystal WHERE id = %s {lock}",
                       (crystal_id,)).fetchone()
    if row is None:
        raise CrystalError(f"no crystal {crystal_id}", code="not_found")
    if row[1] is not None:
        raise CrystalError(f"the crystal {row[0]!r} was merged into {row[2]} — it takes no records", code="retired")
    return row[0]


def _actor(conn: psycopg.Connection, agent: str) -> uuid.UUID | None:
    """Строка агента и человек действия (он сам у человека) — до блокировок."""
    records._ensure_agent(conn, agent)
    return identity.for_changeset(conn, agent)


def _free(conn: psycopg.Connection, name: str, *, but: uuid.UUID | None = None) -> None:
    """Имя не занято другим действующим кристаллом без учёта регистра (под CRYSTALS_LOCK); занято — exists."""
    key = name.casefold()
    for other_id, other in conn.execute("SELECT id, name FROM crystal WHERE retired_at IS NULL").fetchall():
        if other_id != but and other.casefold() == key:
            raise CrystalError(f"a crystal named {other!r} already exists", code="exists")


def _log(conn, action: str, *, agent: str, person, crystal: uuid.UUID, at: datetime, source=None,
         detail: dict | None = None) -> None:
    conn.execute("INSERT INTO crystal_log (at, agent, person, action, crystal, source, detail) "
                 "VALUES (%s, %s, %s, %s, %s, %s, %s)",
                 (at, agent, person, action, crystal, source, Jsonb(detail) if detail is not None else None))


def _log_moves(conn, moves: list[tuple[uuid.UUID, uuid.UUID]], *, agent: str, person, crystal: uuid.UUID,
               at: datetime) -> None:
    """По строке move на атом одним запросом: moves — (атом, откуда), по возрастанию id атома."""
    conn.execute("INSERT INTO crystal_log (at, agent, person, action, crystal, source, atom_id) "
                 "SELECT %s, %s, %s, 'move', %s, u.source, u.atom "
                 "FROM unnest(%s::uuid[], %s::uuid[]) WITH ORDINALITY AS u(atom, source, n) ORDER BY u.n",
                 (at, agent, person, crystal, [a for a, _ in moves], [s for _, s in moves]))


def create(conn: psycopg.Connection, name, *, agent: str) -> dict:
    """Новый кристалл с именем name; имя среди действующих занято — exists."""
    records._require_autocommit(conn)
    name = check_name(name)
    with conn.transaction():
        person = _actor(conn, agent)
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (CRYSTALS_LOCK,))
        _free(conn, name)
        crystal_id, at = uuid7(), _now()
        conn.execute("INSERT INTO crystal (id, name, created_at) VALUES (%s, %s, %s)", (crystal_id, name, at))
        _log(conn, "create", agent=agent, person=person, crystal=crystal_id, at=at, detail={"name": name})
    return get(conn, crystal_id)


def rename(conn: psycopg.Connection, crystal_id, name, *, agent: str) -> dict:
    """Переименовать действующий кристалл; то же имя — ничего не меняется. Основной — вместе с именем базы
    (set_main_name): meta.base_name получает это имя, даже если сам кристалл уже так назывался."""
    records._require_autocommit(conn)
    crystal_id, name = as_id(crystal_id), check_name(name)
    with conn.transaction():
        person = _actor(conn, agent)
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (CRYSTALS_LOCK,))
        old = require_active(conn, crystal_id, lock="FOR UPDATE")
        if crystal_id == main_id(conn):
            set_main_name(conn, name)
        elif old != name:
            _free(conn, name, but=crystal_id)
            conn.execute("UPDATE crystal SET name = %s WHERE id = %s", (name, crystal_id))
        if old != name:
            _log(conn, "rename", agent=agent, person=person, crystal=crystal_id, at=_now(),
                 detail={"from": old, "to": name})
    return get(conn, crystal_id)


def move(conn: psycopg.Connection, crystal_id, refs: list[str], *, agent: str) -> list[dict]:
    """Атомы refs — в действующий кристалл одной транзакцией, без новой ревизии; по строке журнала на перенесённый
    атом. Ответ — по записи на ссылку, в порядке refs, без повторов: {ref, from, to, moved}."""
    records._require_autocommit(conn)
    crystal_id = as_id(crystal_id)
    resolved = [records.resolve(conn, ref) for ref in refs]                 # нет записи — RecordNotFound
    unique = sorted(set(resolved), key=lambda pair: pair[1])               # по id, как в commit: без тупиков
    with conn.transaction():
        person = _actor(conn, agent)
        require_active(conn, crystal_id, lock="FOR SHARE")
        last = records._lock_many(conn, unique)
        at = max(_now(), last) if last else _now()
        before = dict(conn.execute("SELECT id, crystal FROM atom WHERE id = ANY(%s::uuid[])",
                                   ([record_id for _, record_id in unique],)).fetchall())
        moving = [(record_id, before[record_id]) for _, record_id in unique if before[record_id] != crystal_id]
        _refuse_versions(conn, [record_id for record_id, _ in moving], crystal_id)
        if moving:
            conn.execute("UPDATE atom SET crystal = %s WHERE id = ANY(%s::uuid[])",
                         (crystal_id, [record_id for record_id, _ in moving]))
            _log_moves(conn, moving, agent=agent, person=person, crystal=crystal_id, at=at)
    return [{"ref": f"atm:{record_id}", "from": str(before[record_id]), "to": str(crystal_id),
             "moved": before[record_id] != crystal_id} for _, record_id in dict.fromkeys(resolved)]


def _refuse_versions(conn: psycopg.Connection, atoms: list, crystal_id) -> None:
    """A crystal holds one version of a record (0059: unique crystal and coalesce(origin, id)): a record whose version
    is already there is not moved in — a normal refusal instead of a broken unique index."""
    clash = conn.execute(
        "SELECT a.id FROM atom a WHERE a.id = ANY(%s::uuid[]) AND (EXISTS (SELECT 1 FROM atom b WHERE b.crystal = %s "
        "AND b.id <> a.id AND coalesce(b.origin, b.id) = coalesce(a.origin, a.id)) OR EXISTS (SELECT 1 FROM "
        "version_pair p JOIN atom c ON c.id = p.cloud AND c.crystal = %s WHERE p.mine = a.id AND p.crystal = %s "
        "AND p.different IS NULL)) ORDER BY a.id LIMIT 5",
        (list(atoms), crystal_id, crystal_id, crystal_id)).fetchall()
    if clash:
        raise CrystalError("the crystal already has a version of " + ", ".join(f"atm:{r[0]}" for r in clash)
                           + ": compare the versions instead of moving", code="version_there")


def merge(conn: psycopg.Connection, crystal_id, into, *, agent: str) -> dict:
    """Влить кристалл в другой одной транзакцией: все его атомы — в into (по строке move на атом), сам он получает
    retired_at и merged_into, одна строка merge. Основной не вливается (main), в себя — invalid, влитый — retired.
    Ответ: {from, into (кристалл), atoms}."""
    records._require_autocommit(conn)
    source, target = as_id(crystal_id), as_id(into, "into")
    if source == target:
        raise CrystalError("a crystal cannot be merged into itself", code="invalid")
    with conn.transaction():
        person = _actor(conn, agent)
        if source == main_id(conn):
            raise CrystalError("the main crystal cannot be merged into another", code="main")
        for one in sorted((source, target)):
            require_active(conn, one, lock="FOR UPDATE")
        if conn.execute("SELECT 1 FROM catalyst_destination WHERE crystal=%s", (source,)).fetchone():
            raise CrystalError("reassign the system destination before merging this crystal", code="destination")
        atoms = [row[0] for row in conn.execute("SELECT id FROM atom WHERE crystal = %s ORDER BY id", (source,))]
        last = records._lock_many(conn, [("atom", record_id) for record_id in atoms])
        at = max(_now(), last) if last else _now()
        _refuse_versions(conn, atoms, target)
        if atoms:
            conn.execute("UPDATE atom SET crystal = %s WHERE id = ANY(%s::uuid[])", (target, atoms))
            _log_moves(conn, [(record_id, source) for record_id in atoms], agent=agent, person=person,
                       crystal=target, at=at)
        conn.execute("UPDATE crystal SET retired_at = %s, merged_into = %s WHERE id = %s", (at, target, source))
        _log(conn, "merge", agent=agent, person=person, crystal=target, source=source, at=at,
             detail={"atoms": len(atoms)})
    return {"from": str(source), "into": get(conn, target), "atoms": len(atoms)}


def of_records(conn: psycopg.Connection, refs: Iterable[str]) -> dict[str, dict]:
    """Кристалл записей atm: — {id, name} по ссылке (ключ — ссылка как дана) одним запросом; ссылки без записи
    и не atm:<UUID> в ответе нет."""
    wanted: dict[str, list[str]] = {}
    for ref in refs:
        if isinstance(ref, str) and ref.startswith("atm:"):
            try:
                wanted.setdefault(str(uuid.UUID(ref[4:])), []).append(ref)
            except ValueError:
                continue
    if not wanted:
        return {}
    rows = conn.execute("SELECT a.id, c.id, c.name FROM atom a JOIN crystal c ON c.id = a.crystal "
                        "WHERE a.id = ANY(%s::uuid[])", (list(wanted),)).fetchall()
    return {ref: {"id": str(crystal_id), "name": name} for atom_id, crystal_id, name in rows
            for ref in wanted[str(atom_id)]}
