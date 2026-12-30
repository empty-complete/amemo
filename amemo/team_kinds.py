"""Виды записей кристалла (спецификация 2026-12-14-amemo-team-work-design, план того же дня, решения c, d и g).

Разрешённые виды. Строка crystal_kinds задаёт список кристалла; строки нет — у командного кристалла (любой кристалл
сервера команды и подключённая копия в своём amemo) действует умолчание DEFAULT_ALLOWED, у личного ограничений нет.
Виды семьи object (человек, место, документ, проект…) список не ограничивает: они разрешены всегда.
Список проверяется у новых записей и у правки, которая меняет вид: правка старой записи того же вида проходит, иначе
сужение списка запрещало бы чинить записи. Замечание kind_not_allowed (violation): пакет отклоняется проверкой.

Личные виды. personal — виды, которые модель не пишет в командный кристалл (по умолчанию person — запись о
человеке): ни новую запись, ни правку. Человек вправе. Замечание personal_kind. Умолчание
DEFAULT_PERSONAL из списка не убирается.

Проверка одна и та же на сервере (push, POST /submit, MCP) и на устройстве (api.submit в копию без сети), поэтому
устройство отказывает сразу и той же причиной, а не только при отправке.

Отклонение (вид deviation, пакет team) выводит из оборота исходную запись — supersede — только когда отклонение
стало проверенным (verified), и от имени того, кто его таким сделал: человек записал его сам (check._write) или
подтвердил пункт проверки (review._apply). Модель отклонение не принимает: пункт решает только человек. Вопросом
(needs_review) отклонение модели становится, когда исходную запись написал или подтвердил человек (departs_sql);
отклонение программы от решения программы никого не спрашивает: обе записи остаются. Копия командного кристалла не
выводит ничего — это делает сервер, копия получает статус обменом.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime

import psycopg

from . import authorship

DEFAULT_ALLOWED = ("decision", "deviation", "question", "note")
DEFAULT_PERSONAL = ("person",)
DEVIATION = "deviation"
KINDS_MAX = 200
RETIRED = ("rejected", "deprecated", "superseded")
REASON = "superseded by deviation atm:"      # причина в status_log: по ней видно, что это отклонение уже выводило


class KindsError(ValueError):
    """Неверный список видов: неизвестный вид, пустой список, не тот тип. code — bad_request."""

    code = "bad_request"


class KindsChanged(ValueError):
    """Список изменили после того, как его прочитал тот, кто меняет (другой администратор): 409 kinds_changed."""

    code = "kinds_changed"


UNSET = object()      # store без версии: прежние вызовы (CLI, MCP) пишут список, не сверяя его


@dataclass(frozen=True)
class Rules:
    allowed: tuple[str, ...] | None          # None — по виду не ограничено
    personal: tuple[str, ...]
    team: bool                     # командный кристалл: правило личных видов действует
    stored: bool                   # список задан (строка crystal_kinds), а не умолчание
    upgraded_at: object = None     # список выставлен обновлением (видно администратору; льготы нет)


def _has_table(conn: psycopg.Connection, name: str) -> bool:
    return conn.execute("SELECT to_regclass(%s)", (name,)).fetchone()[0] is not None


def is_team(conn: psycopg.Connection, crystal: uuid.UUID) -> bool:
    """Командный ли кристалл: на сервере команды — любой его кристалл; в своём amemo — подключённая копия."""
    from . import team

    if team.initialised(conn):
        return True
    if not _has_table(conn, "remote"):
        return False
    return conn.execute("SELECT 1 FROM remote WHERE crystal = %s", (crystal,)).fetchone() is not None


def effective(conn: psycopg.Connection, crystal: uuid.UUID | None) -> Rules | None:
    """Действующие правила видов кристалла; None — ограничений нет (личный кристалл без списка)."""
    from . import crystals

    crystal = crystal or crystals.main_id(conn)
    if crystal is None or not _has_table(conn, "crystal_kinds"):
        return None
    team = is_team(conn, crystal)
    row = conn.execute("SELECT allowed, personal, upgraded_at FROM crystal_kinds WHERE crystal = %s",
                       (crystal,)).fetchone()
    if row is not None:
        return Rules(tuple(row[0]), tuple(dict.fromkeys([*DEFAULT_PERSONAL, *row[1]])), team, True, row[2])
    if team:
        from . import team as team_
        if not team_.initialised(conn):
            # копия на устройстве, сервер списка не прислал (прежний выпуск): по виду не ограничивать — решает
            # сервер; правило личных видов для модели остаётся
            return Rules(None, DEFAULT_PERSONAL, True, False)
        return Rules(DEFAULT_ALLOWED, DEFAULT_PERSONAL, True, False)
    return None


def view(conn: psycopg.Connection, crystal: uuid.UUID, *, counts: bool = False) -> dict:
    """KindsList: разрешённые и личные виды кристалла и задан ли список (иначе — умолчание или без ограничений).
    counts — число записей по видам (окно «Виды записей»): count по всему кристаллу, только когда его просят."""
    from . import records
    rules = effective(conn, crystal)
    row = conn.execute("SELECT changed_at, upgraded_at, server_version FROM crystal_kinds WHERE crystal = %s",
                       (crystal,)).fetchone()
    # версия, с которой сверяется правка: у копии подключённого кристалла — выданная сервером, как есть
    copy = _has_table(conn, "remote") and conn.execute("SELECT 1 FROM remote WHERE crystal = %s",
                                                       (crystal,)).fetchone() is not None
    version = (row[2] if row else None) if copy else (row[0].isoformat() if row else None)
    allowed = rules.allowed if rules else None
    return {"crystal": str(crystal), "restricted": allowed is not None, "stored": bool(rules and rules.stored),
            "allowed": list(allowed) if allowed is not None else None,
            "personal": list(rules.personal) if rules else [], "team": bool(rules and rules.team),
            "changed_at": version,
            "upgraded_at": row[1].isoformat() if row and row[1] else None,
            "defaults": {"allowed": list(DEFAULT_ALLOWED), "personal": list(DEFAULT_PERSONAL)},
            **({"counts": dict(conn.execute("SELECT kind, count(*) FROM atom WHERE crystal = %s "
                                            f"AND {records.in_use_sql('atom')} GROUP BY kind", (crystal,)).fetchall())}
               if counts else {})}


def _codes(conn: psycopg.Connection, crystal, value, what: str, *, empty: bool) -> list[str]:
    if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
        raise KindsError(f"{what}: a list of kind codes is required")
    codes = list(dict.fromkeys(v.strip() for v in value))
    if not codes and not empty:
        raise KindsError(f"{what}: at least one kind is required")
    if len(codes) > KINDS_MAX:
        raise KindsError(f"{what}: at most {KINDS_MAX} kinds")
    from . import vocab
    known = {c for c, _, _ in vocab.rows(conn, "kind", crystal)}
    unknown = [c for c in codes if c not in known]
    if unknown:
        raise KindsError(f"{what}: {', '.join(unknown)} — not kinds of this base; an administrator chooses among the "
                         "installed kinds (GET /vocab/kind)")
    return codes


def _same_version(seen, current: datetime | None) -> bool:
    """Версия, которую видел меняющий (строка changed_at ответа; null — списка нет), та же, что сейчас: сравниваются
    моменты, а не строки — одна и та же метка в другом часовом поясе записывается иначе."""
    if not seen:
        return current is None
    try:
        moment = datetime.fromisoformat(str(seen))
    except ValueError:
        return False
    return current is not None and moment.tzinfo is not None and moment == current


def store(conn: psycopg.Connection, crystal: uuid.UUID, allowed, personal=None, *, agent: str | None,
          changed_at=UNSET) -> dict:
    """Задать список кристалла (права — у вызывающего). personal всегда содержит DEFAULT_PERSONAL. changed_at —
    версия, которую видел меняющий (changed_at ответа GET; null — список по умолчанию): другая — KindsChanged, и
    два администратора не перезаписывают друг друга."""
    if changed_at is not UNSET:
        row = conn.execute("SELECT changed_at FROM crystal_kinds WHERE crystal = %s FOR UPDATE",
                           (crystal,)).fetchone()
        current = row[0] if row and row[0] else None
        if not _same_version(changed_at, current):
            raise KindsChanged("the kinds of this crystal changed after you read them; read them again "
                               "(GET /crystals/{id}/kinds) and repeat the change")
    allowed = _codes(conn, crystal, allowed, "allowed", empty=False)
    personal = list(dict.fromkeys([*DEFAULT_PERSONAL, *_codes(conn, crystal, personal or [], "personal", empty=True)]))
    conn.execute("INSERT INTO crystal_kinds (crystal, allowed, personal, changed_at, changed_by) "
                 "VALUES (%s, %s, %s, now(), %s) ON CONFLICT (crystal) DO UPDATE SET allowed = EXCLUDED.allowed, "
                 "personal = EXCLUDED.personal, changed_at = EXCLUDED.changed_at, changed_by = EXCLUDED.changed_by",
                 (crystal, allowed, personal, agent))
    return view(conn, crystal)


def as_state(conn: psycopg.Connection, crystal: uuid.UUID) -> dict:
    """Поле kinds ответа GET /sync/state (amem.sync/1): действующий список командного кристалла сервера."""
    rules = effective(conn, crystal) or Rules(DEFAULT_ALLOWED, DEFAULT_PERSONAL, True, False)
    if rules.allowed is None:
        rules = Rules(DEFAULT_ALLOWED, rules.personal, True, False)
    row = conn.execute("SELECT changed_at FROM crystal_kinds WHERE crystal = %s", (crystal,)).fetchone()
    return {"allowed": list(rules.allowed), "personal": list(rules.personal),
            "changed_at": row[0].isoformat() if row else None}


def from_state(conn: psycopg.Connection, crystal: uuid.UUID, kinds) -> None:
    """Список из GET /sync/state — в строку копии. Виды, которых в этой базе нет, остаются в списке как коды: запись
    такого вида здесь и так не пройдёт уровень 1 (неизвестный код). Неверное поле — не трогать (прежний список)."""
    if not isinstance(kinds, dict):
        return
    allowed, personal = kinds.get("allowed"), kinds.get("personal")
    if not isinstance(allowed, list) or not allowed or not isinstance(personal, list):
        return
    if not all(isinstance(v, str) and 0 < len(v) <= 64 for v in [*allowed, *personal]):
        return
    allowed, personal = allowed[:KINDS_MAX], list(dict.fromkeys([*DEFAULT_PERSONAL, *personal[:KINDS_MAX]]))
    # версия списка — та же, что на сервере: правка с устройства сверяется с ней (store, changed_at)
    try:
        at = datetime.fromisoformat(str(kinds.get("changed_at"))) if kinds.get("changed_at") else None
    except ValueError:
        at = None
    # server_version — changed_at сервера как есть (null — у сервера списка нет): с ним сверяется правка с устройства
    version = kinds.get("changed_at") if isinstance(kinds.get("changed_at"), str) else None
    conn.execute("INSERT INTO crystal_kinds (crystal, allowed, personal, changed_at, server_version) "
                 "VALUES (%s, %s, %s, coalesce(%s, now()), %s) "
                 "ON CONFLICT (crystal) DO UPDATE SET allowed = EXCLUDED.allowed, personal = EXCLUDED.personal, "
                 "changed_at = EXCLUDED.changed_at, server_version = EXCLUDED.server_version "
                 "WHERE crystal_kinds.allowed IS DISTINCT FROM EXCLUDED.allowed "
                 "OR crystal_kinds.personal IS DISTINCT FROM EXCLUDED.personal "
                 "OR crystal_kinds.server_version IS DISTINCT FROM EXCLUDED.server_version",
                 (crystal, allowed, personal, at, version))


def adopt_version(conn: psycopg.Connection, crystal: uuid.UUID, kinds) -> str | None:
    """Копия без версии сервера (обновилась до 0045 и ещё не обменивалась): список kinds из GET /sync/state — в её
    строку (from_state). Версия сервера возвращается, только если копия показывала тот же список: тогда первая
    правка идёт с ней и не получает ложного 409 kinds_changed. Список другой — None: отказ сервера будет честным,
    а копия уже показывает новый список."""
    if not isinstance(kinds, dict) or not isinstance(kinds.get("changed_at"), str):
        return None
    allowed, personal = kinds.get("allowed"), kinds.get("personal")
    row = conn.execute("SELECT allowed, personal FROM crystal_kinds WHERE crystal = %s", (crystal,)).fetchone()
    same = (row is not None and isinstance(allowed, list) and isinstance(personal, list)
            and list(row[0] or []) == allowed[:KINDS_MAX]
            and list(row[1] or []) == list(dict.fromkeys([*DEFAULT_PERSONAL, *personal[:KINDS_MAX]])))
    from_state(conn, crystal, kinds)
    return kinds["changed_at"] if same else None


def _object(conn: psycopg.Connection, kind: str, crystal: uuid.UUID | None, cache: dict) -> bool:
    """Вид семьи object (человек, место, документ, проект…) списком не ограничен: такие записи — узлы, к которым
    относятся записи работы, и в облачном кристалле они разрешены всегда. Семья — по онтологии кристалла записи,
    как у проверки записи (vocab.family с crystal), а не по общему словарю: копия получает виды сервера с ней."""
    from . import vocab

    key = ("family", crystal, kind)
    if key not in cache:
        try:
            cache[key] = vocab.family(conn, kind, crystal=crystal) == "object"
        except vocab.VocabError:
            cache[key] = False
    return cache[key]


def refusals(conn: psycopg.Connection, kinds: list[tuple[str, str, uuid.UUID | None]], *, crystal: uuid.UUID | None,
             agent: str, families: dict[str, str | None] | None = None) -> list[tuple[str, str, str, dict]]:
    """Замечания (код, где, текст, подробности) для записей пачки kinds = [(метка, вид, id правимой записи)].
    families — семьи видов из онтологии, которая ещё не установлена (переименование вида в предпросмотре): вид
    из неё берёт семью оттуда, а не из онтологии кристалла."""
    out = []
    cache: dict = {}
    families = families or {}
    for label, kind, record_id in kinds:
        old_kind = None
        home = crystal
        if record_id is not None:
            row = conn.execute("SELECT crystal, kind FROM atom WHERE id = %s", (record_id,)).fetchone()
            if row is None:
                continue                              # нет записи — откажет запись пакета
            home, old_kind = row
        if home not in cache:
            cache[home] = effective(conn, home)
        rules = cache[home]
        if rules is None or not kind:
            continue
        if ((record_id is None or kind != old_kind) and rules.allowed is not None and kind not in rules.allowed
                and not (families[kind] == "object" if kind in families else _object(conn, kind, home, cache))):
            out.append(("kind_not_allowed", label,
                        f"The kind {kind} is not allowed in this crystal; allowed: {', '.join(rules.allowed)}. Its "
                        "administrator chooses the kinds", {"kind": kind, "allowed": list(rules.allowed)}))
        elif rules.team and not agent.startswith("person:") and kind in rules.personal:
            out.append(("personal_kind", label,
                        f"Records of kind {kind} stay in the personal crystal: a model does not write them into a "
                        "cloud crystal", {"kind": kind, "personal": list(rules.personal)}))
    return out


def check(conn: psycopg.Connection, batch, report, *, crystal: uuid.UUID | None, agent: str) -> None:
    """Уровень 1 автопроверки: замечания kind_not_allowed и personal_kind в отчёт пакета (check.submit) и «было»
    отклонения (supersede_refusals)."""
    items = [(item.label, item.code, item.record_id) for item in batch.items if item.target == "atom"]
    for code, where, message, details in refusals(conn, items, crystal=crystal, agent=agent):
        report.add(1, "violation", code, where, message, **details)
    for code, where, message, details in supersede_refusals(conn, batch, crystal=crystal):
        report.add(1, "violation", code, where, message, **details)


def _end(conn, batch, ref, crystal: uuid.UUID | None) -> tuple[str | None, uuid.UUID | None, str | None] | None:
    """Конец связи пачки: (вид, кристалл, статус). Запись пачки — в кристалле пачки (без него — в основном), статус
    новой записи — None; запись базы — её кристалл и статус. Не разобрать — None (откажет уровень 1)."""
    if not isinstance(ref, str):
        return None
    for item in batch.items:
        if item.label == ref and item.target == "atom":
            if item.record_id is None:
                return item.code, crystal, None
            ref = f"atm:{item.record_id}"
            break
    if not ref.startswith("atm:"):
        return None
    try:
        atom = uuid.UUID(ref[4:])
    except ValueError:
        return None
    row = conn.execute("SELECT kind, crystal, status FROM atom WHERE id = %s", (atom,)).fetchone()
    return (row[0], row[1], row[2]) if row else None


def supersede_refusals(conn: psycopg.Connection, batch, *, crystal: uuid.UUID | None) -> list[tuple]:
    """«Было» отклонения (связь supersedes из записи вида deviation): та же запись кристалла, что и отклонение, и ещё
    в обороте. Иначе отклонение записалось бы, но ничего не заменило (supersede берёт цели только своего кристалла и
    пропускает выведенные) — человек считал бы запись заменённой. cross_crystal и already_replaced — нарушения."""
    if crystal is None:
        crystal = conn.execute("SELECT amemo_main_crystal()").fetchone()[0]
    out = []
    for i, link in enumerate(batch.links):
        if not isinstance(link, dict) or link.get("rel") != "supersedes":
            continue
        src, dst = _end(conn, batch, link.get("src"), crystal), _end(conn, batch, link.get("dst"), crystal)
        if src is None or dst is None or src[0] != DEVIATION:
            continue
        where = f"links[{i}]"
        if dst[1] != src[1]:
            out.append(("cross_crystal", where,
                        "A deviation and the record it replaces must be in the same crystal: write the deviation "
                        "into the crystal of that record", {"dst": link.get("dst")}))
        elif dst[2] in RETIRED:
            out.append(("already_replaced", where,
                        f"The record {link.get('dst')} is already {dst[2]}: write the deviation for the record that "
                        "replaced it", {"dst": link.get("dst"), "status": dst[2]}))
    return out


# --- отклонение ---

def thing_sql(alias: str) -> str:
    """SQL: запись alias (строка atom) — вид семьи object: человек, проект, документ, «Объект»; отклонение её не
    выводит. Семью знает словарь или схема кристалла записи: «Объект» и «Формула» есть только во второй."""
    return (f"(EXISTS (SELECT 1 FROM concept tk WHERE tk.scheme = 'kind' AND tk.code = {alias}.kind "
            f"AND tk.data->>'family' = 'object') OR EXISTS (SELECT 1 FROM crystal_ontology ts JOIN ontology_code tc "
            f"ON tc.snapshot = ts.snapshot WHERE ts.crystal = {alias}.crystal AND tc.scheme = 'kind' "
            f"AND tc.code = {alias}.kind AND tc.body->>'family' = 'object'))")


def _persons_sql(alias: str) -> str:
    """SQL: запись alias (строка atom) написал или подтвердил человек, и отклонение её выведет (supersede): она ещё в
    обороте и не вид-объект. Иначе решать нечего."""
    writer = f"coalesce({authorship.text_agent_sql('pc.atom_id', 'pc.n')}, pcs.agent)"
    return (f"({alias}.status NOT IN {RETIRED!r} AND NOT {thing_sql(alias)} "
            f"AND ({alias}.status = 'verified' OR EXISTS (SELECT 1 FROM atom_current pc JOIN changeset pcs "
            f"ON pcs.id = pc.changeset_id WHERE pc.atom_id = {alias}.id AND starts_with({writer}, 'person:'))))")


def departs_sql(atom: str) -> str:
    """SQL: отклонение atom выводит (действующая связь supersedes) запись своего кристалла, которую написал или
    подтвердил человек."""
    return ("EXISTS (SELECT 1 FROM link dl JOIN atom ds ON ds.id = dl.src_atom JOIN atom da ON da.id = dl.dst_atom "
            f"AND da.crystal = ds.crystal WHERE dl.src_atom = {atom} AND dl.rel = 'supersedes' "
            f"AND dl.retired_at IS NULL AND {_persons_sql('da')})")


def departures(conn: psycopg.Connection, batch) -> set[str]:
    """Метки отклонений пачки программы, чьё «было» написал или подтвердил человек: departs_sql до записи связей.
    Новая запись той же пачки — текст самой программы."""
    from . import records

    def atom(ref) -> uuid.UUID | None:
        for item in batch.items:
            if item.label == ref and item.target == "atom":
                return item.record_id
        try:
            return records.resolve(conn, ref)[1] if isinstance(ref, str) else None
        except records.RecordError:
            return None

    out = set()
    for item in batch.items:
        if item.target != "atom" or item.code != DEVIATION:
            continue
        here = (item.label, f"atm:{item.record_id}")
        was = [one for link in batch.links if isinstance(link, dict) and link.get("rel") == "supersedes"
               and link.get("src") in here and (one := atom(link.get("dst"))) is not None]
        if conn.execute(f"SELECT {departs_sql('%(id)s::uuid')} OR EXISTS (SELECT 1 FROM atom a "
                        f"WHERE a.id = ANY(%(was)s::uuid[]) AND {_persons_sql('a')})",
                        {"id": item.record_id, "was": was}).fetchone()[0]:
            out.add(item.label)
    return out


def supersede(conn: psycopg.Connection, deviation: uuid.UUID, *, agent: str, at: datetime) -> list[uuid.UUID]:
    """Принятое отклонение выводит из оборота записи, на которые указывает его «было» (действующие связи supersedes
    в момент принятия — их и видел принимающий): того же кристалла, не виды-объекты (документ остаётся документом),
    ещё в обороте и не выводившиеся этим отклонением раньше (возвращённую человеком запись оно не трогает). Статус
    ставит agent — человек, сделавший отклонение проверенным. Вызывающий зовёт только при переходе в verified
    (check._write, review._apply). В копии командного кристалла — ничего (это делает сервер). Ответ — выведенные."""
    from . import records

    row = conn.execute("SELECT crystal, kind, status FROM atom WHERE id = %s", (deviation,)).fetchone()
    if row is None or row[1] != DEVIATION or row[2] != "verified" or not agent.startswith("person:"):
        return []
    crystal = row[0]
    if _has_table(conn, "remote") and conn.execute("SELECT 1 FROM remote WHERE crystal = %s",
                                                   (crystal,)).fetchone() is not None:
        return []
    targets = [r[0] for r in conn.execute(
        "SELECT a.id FROM link l JOIN atom a ON a.id = l.dst_atom "
        "WHERE l.src_atom = %s AND l.rel = 'supersedes' AND l.retired_at IS NULL AND a.id <> %s "
        f"AND a.crystal = %s AND a.status <> ALL(%s) AND NOT {thing_sql('a')} "
        "ORDER BY a.id", (deviation, deviation, crystal, list(RETIRED))).fetchall()]
    done = []
    reason = f"{REASON}{deviation}"
    for target in targets:
        last = records._lock(conn, "atom", target)
        status = conn.execute("SELECT status FROM atom WHERE id = %s", (target,)).fetchone()[0]
        if status in RETIRED:
            continue
        # запись, которую это отклонение уже выводило, а человек вернул, этим отклонением больше не выводится
        if conn.execute("SELECT 1 FROM status_log WHERE record_id = %s AND reason = %s", (target, reason)).fetchone():
            continue
        records.set_status_locked(conn, "atom", target, "superseded", agent=agent, reason=reason,
                                  at=max(at, last) if last else at)
        done.append(target)
    return done
