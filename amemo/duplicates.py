"""Дубликаты записей (спецификация 2026-12-15-amemo-duplicates-design, план 2026-12-15-amemo-duplicates):
кандидаты по названию, пары во всём кристалле, объединение явных дубликатов без модели и решение «это разные».
Остальные пары обход и связыватель отмечают пунктом duplicate, а решает о них Каталист — но только о таких, которые
служба и сама дала бы объединить (judge_blocker, a20 «маркеры»).

Дубликат — две действующие записи одного вида и одного кристалла, вид которых называет вещь (vocab.naming), совпавшие
по признакам 1–3 (amemo/names.py). Кандидаты ищутся по таблице record_name (ключи названий текущих ревизий) одним
запросом по индексу, затем признак проверяется по телам. Командная копия (remote.crystal) не трогается: её меняет
только сервер команды.
"""
from __future__ import annotations

import hashlib
import json
import logging
import re
import time
import uuid

import psycopg
from psycopg.types.json import Jsonb

from . import authorship, cards, lang, names, search, visibility, vocab
from .ids import uuid7
from .maintenance import access

log = logging.getLogger(__name__)
LIVE = ("draft", "needs_review", "auto_verified", "verified")
ROWS_MAX = 500          # строк кандидатов из индекса на одно тело, не больше: частое имя не замедляет запись


def _keys(payload: dict, naming: str) -> list[str]:
    """Ключи поиска: названия целиком; у людей ещё и слова (признак 3)."""
    return sorted(k for k in names.keys(payload) if naming == "person" or k.startswith("n:"))


def candidates(conn: psycopg.Connection, payload: dict, *, crystal=None, exclude=(), of=None, limit: int = 10,
               lang_: str | None = None) -> list[dict]:
    """Действующие записи того же вида в кристалле crystal (None — основной), совпавшие с телом по признакам 1–3:
    [{ref, record_id, label, kind, rule, revision}] от сильного признака к слабому. Вид не называет вещь — [].
    exclude — id записей, которые не предлагать (сама запись, записи пачки); of — id записи, для которой ищут: пары
    с ней из distinct_pair не предлагаются."""
    return search_candidates(conn, payload, crystal=crystal, exclude=exclude, of=of, limit=limit, lang_=lang_)[0]


def search_candidates(conn: psycopg.Connection, payload: dict, *, crystal=None, exclude=(), of=None, limit: int = 10,
                      lang_: str | None = None) -> tuple[list[dict], bool]:
    """candidates и признак truncated (M4 рецензии): названия целиком (признаки 1–2) проверяются все, без предела;
    слова имени (признак 3) — до ROWS_MAX записей, и тогда truncated = True: частое имя не замедляет запись, но и
    не проходит молча."""
    from . import records
    kind = payload.get("kind") if isinstance(payload, dict) else None
    naming = vocab.naming(conn, kind, crystal=crystal) if isinstance(kind, str) else "none"
    if naming == "none":
        return [], False
    keys = _keys(payload, naming)
    if not keys or conn.execute("SELECT to_regclass('distinct_pair')").fetchone()[0] is None:
        return [], False                  # база до 0042: названий для поиска ещё нет
    # сначала — какие это записи, по ключам названий; тело читается только у них (records.present_sql)
    sql = ("WITH named AS MATERIALIZED (SELECT a.id FROM atom a "
           "WHERE a.id IN (SELECT k.record_id FROM record_name k WHERE k.key = ANY(%s)) "
           "AND a.kind = %s AND a.status = ANY(%s) AND a.crystal = coalesce(%s, amemo_main_crystal()) "
           "AND NOT a.id = ANY(%s::uuid[]) AND " + visibility.sql("a") + " "
           "AND NOT EXISTS (SELECT 1 FROM distinct_pair d WHERE d.withdrawn_at IS NULL "
           "  AND (d.a, d.b) = (least(a.id, %s::uuid), greatest(a.id, %s::uuid))) "
           # a version of the same record (amemo/versions) is that record, not a duplicate of it
           "AND NOT EXISTS (SELECT 1 FROM version_pair vp WHERE vp.different IS NULL "
           "  AND ((vp.mine = a.id AND vp.cloud = %s::uuid) OR (vp.cloud = a.id AND vp.mine = %s::uuid)))) "
           f"SELECT named.id, c.payload, c.n FROM named JOIN {records.present_sql('named.id')} c ON true "
           f"WHERE {access.references_sql('c.payload')} ORDER BY named.id")
    base = (kind, list(LIVE), crystal, [str(x) for x in exclude], of, of, of, of)
    rows = conn.execute(sql, ([k for k in keys if k.startswith("n:")], *base)).fetchall()
    seen = {r[0] for r in rows}
    truncated = False
    words = [k for k in keys if k.startswith("w:")]
    if words:
        more = conn.execute(sql + " LIMIT %s", (words, *base, ROWS_MAX + 1)).fetchall()
        truncated = len(more) > ROWS_MAX
        rows += [r for r in more[:ROWS_MAX] if r[0] not in seen]
    out = []
    for record_id, body, n in rows:
        rule = names.rule(payload, body, naming)
        if rule is not None:
            out.append({"ref": f"atm:{record_id}", "record_id": record_id,
                        "label": lang.pick(body.get("label"), lang_), "kind": kind, "rule": rule, "revision": n})
    out.sort(key=lambda c: (names.RULES.index(c["rule"]), str(c["record_id"])))
    return out[:limit], truncated


def ordered(a, b) -> tuple[uuid.UUID, uuid.UUID]:
    """Пара по возрастанию id — так она лежит в distinct_pair."""
    x, y = uuid.UUID(str(a)), uuid.UUID(str(b))
    return (x, y) if x < y else (y, x)


def distinct_mark(conn: psycopg.Connection, a, b) -> dict | None:
    """Действующая отметка «это разные» пары: {id, agent, reason, by_person} или None."""
    lo, hi = ordered(a, b)
    row = conn.execute("SELECT id, agent, reason FROM distinct_pair WHERE a = %s AND b = %s AND withdrawn_at IS NULL",
                       (lo, hi)).fetchone()
    return None if row is None else {"id": str(row[0]), "agent": row[1], "reason": row[2],
                                     "by_person": row[1].startswith("person:")}


def decided_distinct(conn: psycopg.Connection, a, b) -> bool:
    """Человек решил, что пара — разные вещи (окончательно, пока он сам не снимет отметку)."""
    mark = distinct_mark(conn, a, b)
    return mark is not None and mark["by_person"]


def distinct(conn: psycopg.Connection, a, b) -> bool:
    """Пара объявлена разными вещами (агентом при записи или человеком в очереди)."""
    lo, hi = ordered(a, b)
    return conn.execute("SELECT 1 FROM distinct_pair WHERE a = %s AND b = %s AND withdrawn_at IS NULL",
                        (lo, hi)).fetchone() is not None


def team_copy(conn: psycopg.Connection, crystal) -> bool:
    """Кристалл — своя копия командного: менять его может только сервер команды."""
    return conn.execute("SELECT 1 FROM remote WHERE crystal = %s", (crystal,)).fetchone() is not None


# --- очередь: пары и «это разные» ---

REASON_MAX = 500


def queue_pair(conn: psycopg.Connection, older, newer, rule: str, *, agent: str, why: str | None = None, at=None,
               claim: dict | None = None):
    """Пункт duplicate на более новой записи пары (план, решение 8): details {pair, rule, why?, same, differs}. Вызывается
    в транзакции, где newer заблокирована, а агент записан. Ответ — пункт или None (такой открытый уже есть)."""
    from . import merges, review
    cur_new = conn.execute(f"SELECT c.id, c.payload FROM atom_current c WHERE c.atom_id=%s AND "
                           f"{visibility.record_sql('c.atom_id')} AND {access.references_sql('c.payload')}", (newer,)).fetchone()
    cur_old = conn.execute(f"SELECT c.payload FROM atom_current c WHERE c.atom_id=%s AND "
                           f"{visibility.record_sql('c.atom_id')} AND {access.references_sql('c.payload')}", (older,)).fetchone()
    if cur_new is None or cur_old is None:
        return None
    same, differs = merges.compare(cur_old[0], cur_new[1])
    unclear = clear_blocker(conn, older, newer) if rule != "meaning" else "rule"
    details = {"pair": f"atm:{older}", "rule": rule, "same": same, "differs": differs, "clear": unclear is None,
               **({"not_clear": unclear} if unclear else {}), **({"why": why} if why else {}),
               **({"claim": claim} if claim else {})}
    when = at or conn.execute("SELECT now()").fetchone()[0]
    item = review.insert_item(conn, "atom", newer, cur_new[0], "duplicate", changeset_id=None, details=details,
                              agent=agent, at=when)
    return None if item is None else {**item, "clear": unclear is None}


def mark_distinct(conn: psycopg.Connection, a, b, *, agent: str, reason: str | None = None, review_item=None) -> dict:
    """«Это разные»: пара больше не предлагается ни проверкой, ни обходом, ни подсказкой (distinct_pair). Пункт, из
    которого решили, — done; другие открытые пункты duplicate этой пары — тоже done."""
    from . import records, review
    records._require_autocommit(conn)
    x, y = ordered(records.as_uuid(a, "a"), records.as_uuid(b, "b"))
    if x == y:
        raise records.RecordError("a record is not a different thing from itself")
    text = (reason or "").strip() or "marked different in review"
    if not access.permits_value(conn, text):
        raise records.RecordNotFound("no such record")
    if not 3 <= len(text) <= REASON_MAX:
        raise records.RecordError(f"reason: from 3 to {REASON_MAX} characters",
                                  code="too_long" if len(text) > REASON_MAX else None)
    with conn.transaction():
        records._ensure_agent(conn, agent)
        last = records._lock_many(conn, [("atom", x), ("atom", y)])
        if not conn.execute(f"SELECT 1 FROM atom a, atom b WHERE a.id=%s AND b.id=%s AND "
                            f"{visibility.sql('a')} AND {visibility.sql('b')}", (x, y)).fetchone():
            raise records.RecordNotFound("no such record")
        at = max(records._now(), last)
        if agent.startswith("person:"):      # решение человека заменяет утверждение модели
            conn.execute("UPDATE distinct_pair SET withdrawn_at = %s, withdrawn_by = %s WHERE a = %s AND b = %s "
                         "AND withdrawn_at IS NULL AND agent NOT LIKE 'person:%%'", (at, agent, x, y))
        made = conn.execute(
            "INSERT INTO distinct_pair (id, a, b, reason, agent, created_at) VALUES (%s, %s, %s, %s, %s, %s) "
            "ON CONFLICT (a, b) WHERE withdrawn_at IS NULL DO NOTHING RETURNING id",
            (uuid7(), x, y, text, agent, at)).fetchone()
        if review_item is not None:
            conn.execute("UPDATE review_item ri SET state = 'done', closed_at = %s, claimed_by = NULL, "
                         f"claimed_until = NULL WHERE {review.visible_item()} AND id = %s AND reason = 'duplicate' AND state = ANY(%s) "
                         "AND ((record_id=%s AND details->>'pair'=%s) OR (record_id=%s AND details->>'pair'=%s))",
                         (at, records.as_uuid(review_item, "review_item"), list(review.OPEN), x, f"atm:{y}", y, f"atm:{x}"))
        conn.execute("UPDATE review_item ri SET state = 'done', closed_at = %s, claimed_by = NULL, claimed_until = NULL "
                     f"WHERE {review.visible_item()} AND reason = 'duplicate' AND state = ANY(%s) AND ((record_id = %s AND details->>'pair' = %s) "
                     "OR (record_id = %s AND details->>'pair' = %s))",
                     (at, list(review.OPEN), x, f"atm:{y}", y, f"atm:{x}"))
    return {"a": f"atm:{x}", "b": f"atm:{y}", "reason": text, **({"id": str(made[0])} if made else {})}


# --- обход: пары во всём кристалле и автоматическое объединение ---

CATALYST = "model:amemo-catalyst"      # агент самой программы (identity.SERVICE_PREFIX): клиент им не назовётся
_NUMBER = re.compile(r"\d+(?:[.,]\d+)?")
_UUID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
TEXTS = ("label", "summary_plain", "body", "description")
SINGLE = ("edition_of", "valid_from", "valid_to")


PAIRS_MAX = 2000         # пар за один обход, не больше; дальше — следующим обходом, и обход об этом говорит


SEARCH_SECONDS = 20.0    # поиск пар — не дольше; дальше он говорит, что проверена часть записей (D1)
SEARCH_BATCH = 2000      # кандидатов из курсора за раз: признак проверяется пачками


POSITION_KEY = "duplicates_position"     # meta: последняя проверенная пара кандидатов прерванного поиска (E1)


ANSWERED = "7 days"      # пару, о которой Каталист уже ответил, спрашивают снова не раньше (и только о новом тексте)


def _item_sql(lo: str, hi: str) -> str:
    """SQL: строка review_item i — пункт duplicate пары lo < hi, с какой бы стороны он ни стоял."""
    return (f"i.reason = 'duplicate' AND ((i.record_id = {hi} AND i.details->>'pair' = 'atm:' || {lo}) "
            f"OR (i.record_id = {lo} AND i.details->>'pair' = 'atm:' || {hi}))")


def _taken_back_sql(lo: str, hi: str, since: str) -> str:
    """SQL: «это разные» пары сняли позже since — пара снова открыта."""
    return (f"EXISTS (SELECT 1 FROM distinct_pair t WHERE t.a = {lo} AND t.b = {hi} AND t.withdrawn_at > {since} "
            f"AND t.withdrawn_by LIKE 'person:%%')")


def _asked_sql(lo: str, hi: str, answered: str = "recent") -> str:
    """SQL: о паре lo < hi сейчас не спрашивают — человек сказал «это разные», её пункт открыт или на него ответили.
    answered — какие ответы считать: recent — не старше ANSWERED (обход и propose), all — любой (сервер команды), none —
    никакой (разговор: человек находит любую пару)."""
    done = {"recent": f"i.state = 'done' AND i.closed_at > now() - interval '{ANSWERED}' "
                      f"AND NOT {_taken_back_sql(lo, hi, 'i.closed_at')}",
            "all": "i.state = 'done'", "none": "FALSE"}[answered]
    return (f"(EXISTS (SELECT 1 FROM distinct_pair d WHERE d.a = {lo} AND d.b = {hi} AND d.withdrawn_at IS NULL "
            f"AND d.agent LIKE 'person:%%') OR EXISTS (SELECT 1 FROM review_item i WHERE {_item_sql(lo, hi)} "
            f"AND (i.state IN ('queued', 'claimed') OR ({done}))))")


def _nothing_new(conn, a, b) -> bool:
    """О паре уже ответили, и ни у одной из двух с тех пор нет нового текста. Переименованный тег и новое оформление —
    не новый текст (authorship.text_revision_sql); принятая позже правка нова с того часа, как её приняли."""
    lo, hi = ordered(a, b)
    return conn.execute(
        f"SELECT EXISTS (SELECT 1 FROM review_item i WHERE {_item_sql('%(lo)s::uuid', '%(hi)s::uuid')} "
        "AND i.state = 'done' AND i.closed_at >= (SELECT max(greatest(t.recorded_at, t.reviewed_at)) "
        "FROM atom_current c JOIN atom_revision t ON t.id = "
        f"coalesce({authorship.text_revision_sql('c.atom_id', 'c.n')}, c.id) "
        "WHERE c.atom_id = ANY(ARRAY[%(lo)s::uuid, %(hi)s::uuid])) "
        f"AND NOT {_taken_back_sql('%(lo)s::uuid', '%(hi)s::uuid', 'i.closed_at')})",
        {"lo": lo, "hi": hi}).fetchone()[0]


def settled(conn, a, b) -> bool:
    """Пара решена, и её пока не поднимает ни обход, ни связыватель: ответ человека, свежий ответ или ответ об этих
    же текстах."""
    lo, hi = ordered(a, b)
    return conn.execute(f"SELECT {_asked_sql('%(lo)s::uuid', '%(hi)s::uuid')}",
                        {"lo": lo, "hi": hi}).fetchone()[0] or _nothing_new(conn, a, b)


def _candidates_sql(part: str | None = None, answered: str = "recent") -> str:
    """Кандидаты в пары — записи одного вида и кристалла с общим ключом имени, по порядку id: один запрос на весь
    поиск, читается курсором на сервере (D1: страницы с LIMIT повторяли бы соединение целиком). part — продолжение
    прерванного поиска (E1): after — после пары %(a)s, %(b)s. answered — см. _asked_sql."""
    bound = {None: "", "after": "AND (k1.record_id, k2.record_id) > (%(a)s::uuid, %(b)s::uuid) "}[part]
    return (
        "SELECT DISTINCT k1.record_id, k2.record_id FROM atom a1 "
        "JOIN record_name k1 ON k1.record_id = a1.id "
        "JOIN record_name k2 ON k2.key = k1.key AND k2.record_id > k1.record_id "
        "JOIN atom a2 ON a2.id = k2.record_id AND a2.kind = a1.kind AND a2.crystal = a1.crystal "
        "WHERE a1.status = ANY(%(live)s) AND a2.status = ANY(%(live)s) "
        f"AND {visibility.sql('a1')} AND {visibility.sql('a2')} "
        f"AND {access.revision_sql('(SELECT v.id FROM atom_current v WHERE v.atom_id=a1.id)')} "
        f"AND {access.revision_sql('(SELECT v.id FROM atom_current v WHERE v.atom_id=a2.id)')} "
        f"AND {access.writable_sql('a1')} "
        f"AND NOT {_asked_sql('k1.record_id', 'k2.record_id', answered)} "
        + bound + "ORDER BY 1, 2")


def _ruled(conn: psycopg.Connection, rows, namings: dict) -> list[dict]:
    """Пачка кандидатов → пары, совпавшие по признакам 1–3; namings — способ называния по (вид, кристалл), один
    запрос на вид и кристалл за весь поиск."""
    ids = sorted({str(x) for row in rows for x in row})
    info = {r[0]: r for r in conn.execute(
        "SELECT a.id, a.kind, a.created_at, c.payload, a.crystal FROM atom a JOIN atom_current c ON c.atom_id = a.id "
        # условие — на столбец atom_current: на a.id внутрь представления не попало бы, и читались бы ревизии всей базы
        f"WHERE c.atom_id = ANY(%s::uuid[]) AND {visibility.sql('a')} AND {access.references_sql('c.payload')}",
        (ids,))} if ids else {}
    out = []
    for x, y in rows:
        if x not in info or y not in info:
            continue
        if cards.is_card(info[x][1], info[x][3]) or cards.is_card(info[y][1], info[y][3]):
            continue               # карточки встречаются только по своим ключам (литература 5.7, 5.8)
        key = (info[x][1], info[x][4])
        if key not in namings:
            namings[key] = vocab.naming(conn, key[0], crystal=key[1])
        if namings[key] == "none":
            continue
        rule = names.rule(info[x][3], info[y][3], namings[key])
        if rule is None:
            continue
        older, newer = sorted((x, y), key=lambda i: (info[i][2], str(i)))
        out.append({"older": older, "newer": newer, "kind": info[x][1], "rule": rule, "at": (x, y),
                    "bodies": (info[older][3], info[newer][3], namings[key])})
    return out


def _position_key() -> str:
    """Своё место у каждого взгляда на записи: кнопка видит все кристаллы, обход Каталиста — только те, что ему
    открыты для обслуживания. Обход, который видит меньше, не сдвигает и не стирает место кнопки (и наоборот)."""
    crystals, atoms = visibility.current(), visibility.current_atoms()
    if crystals is None and atoms is None:
        return POSITION_KEY
    seen = ",".join(sorted(str(c) for c in crystals or ())) + "|" + (
        "*" if atoms is None else ",".join(sorted(str(a) for a in atoms)))
    return f"{POSITION_KEY}:{hashlib.sha256(seen.encode()).hexdigest()[:16]}"


def _position(conn) -> tuple[str, str] | None:
    row = conn.execute("SELECT value FROM meta WHERE key = %s", (_position_key(),)).fetchone()
    after = (row[0] or {}).get("after") if row else None
    return (str(after[0]), str(after[1])) if isinstance(after, list) and len(after) == 2 else None


def _keep_position(conn, after) -> None:
    """after — последняя проверенная пара; None — место забыто: следующий поиск начнёт круг."""
    if after is None:
        conn.execute("DELETE FROM meta WHERE key = %s", (_position_key(),))
    else:
        conn.execute("INSERT INTO meta (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE "
                     "SET value = EXCLUDED.value", (_position_key(), Jsonb({"after": [str(x) for x in after]})))


def find(conn: psycopg.Connection, *, want: int = PAIRS_MAX, accept=None, seconds: float | None = None,
         resume: bool = False, answered: str = "recent") -> tuple[list[dict], bool]:
    """Пары действующих записей одного вида и кристалла (не командной копии), совпавшие по признакам 1–3, о которых
    сейчас можно спросить (_asked_sql; answered — какие отвеченные пары пропускать): [{older, newer, kind, rule}] —
    older раньше создана (затем меньший id). Один и тот же поиск у кнопки «Найти дубликаты» (scan) и у чата (D0):
    кандидаты читаются по порядку одним запросом, признак проверяется пачками, пока не наберётся want пар (accept —
    свой отбор вызывающего: ему в паре видны и оба тела, bodies) или кандидаты не кончатся. Срок смотрят после каждой
    пары, которую отбирал вызывающий.

    Ответ — (пары, cut): cut — поиск прерван по времени (seconds), и часть записей не проверена; тогда нельзя
    говорить, что дубликатов нет.

    resume — продолжить круг прерванного поиска (E1): круг начинается с первой пары кандидатов, прерванный поиск
    запоминает последнюю проверенную пару, следующий читает только после неё. Дошедший до конца списка закончил круг:
    место забывается, и cut — False, хотя начало круга проверили прошлые поиски (записи, изменённые за это время,
    проверит следующий круг). Набравший want пар место не трогает: найденные пары уже в очереди и из кандидатов
    выпали. Место — своё у каждого взгляда на записи (_position_key)."""
    seconds = SEARCH_SECONDS if seconds is None else seconds
    started = time.monotonic()
    out: list[dict] = []
    namings: dict = {}
    cut = False
    last = None                                   # последняя пара кандидатов, у которой признак проверен
    after = _position(conn) if resume else None
    parts = [("after", after)] if after else [(None, None)]
    finished = False                              # кандидаты кончились: круг пройден
    try:
        with conn.transaction():
            # запрос с сортировкой тоже не дольше срока: отмена — та же «проверена часть записей». Внутри чужой
            # транзакции это точка сохранения: прежний срок возвращается в конце
            before = conn.execute("SELECT current_setting('statement_timeout')").fetchone()[0]
            conn.execute("SELECT set_config('statement_timeout', %s, true)", (str(int(seconds * 1000)),))
            for part, mark in parts:
                with conn.cursor(name=f"amemo_pairs_{uuid.uuid4().hex}") as cursor:
                    cursor.execute(_candidates_sql(part, answered), {
                        "live": list(LIVE), "a": mark and mark[0], "b": mark and mark[1]})
                    while len(out) < want:
                        rows = cursor.fetchmany(SEARCH_BATCH)
                        if not rows:
                            finished = True
                            break
                        for pair in _ruled(conn, rows, namings):
                            taken = accept is None or accept(pair)
                            last = pair.pop("at")
                            pair.pop("bodies")
                            if taken:
                                out.append(pair)
                            if len(out) == want:
                                break
                            if last != rows[-1] and time.monotonic() - started > seconds:
                                cut = True
                                break
                        if cut or len(out) >= want:
                            break
                        last = rows[-1]
                        if time.monotonic() - started > seconds:
                            cut = True
                            break
                if cut or len(out) >= want:
                    break
            conn.execute("SELECT set_config('statement_timeout', %s, true)", (before,))
    except psycopg.errors.QueryCanceled:
        cut = True
    if resume:
        if finished and not cut:
            _keep_position(conn, None)
        elif cut and last is not None:            # отменён до первой пачки — место прежнее
            _keep_position(conn, last)
    return out, cut


def pairs(conn: psycopg.Connection, *, limit: int = PAIRS_MAX) -> list[dict]:
    """Не больше limit пар (find); прерванный по времени поиск отдаёт то, что успел найти."""
    return find(conn, want=limit)[0]


def _touched_by_person(conn, record_id) -> bool:
    """Запись создал, правил или проверял человек (D4 перепроверки: и запись, перенесённая программой, —
    model:amemo-migration и подобные, — первый автор которой не модель-клиент, считается записью человека)."""
    if _program_first(conn, record_id):
        return True
    return _person_hands(conn, record_id)


def _program_first(conn, record_id) -> bool:
    """Первую ревизию записал агент самой программы (identity.SERVICE_PREFIX) — перенос данных человека."""
    from .identity import SERVICE_PREFIX
    row = conn.execute("SELECT c.agent FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
                       "WHERE r.atom_id = %s ORDER BY r.n LIMIT 1", (record_id,)).fetchone()
    return row is not None and row[0].startswith(SERVICE_PREFIX)


def _person_hands(conn, record_id) -> bool:
    """Запись создал, правил или проверял человек (условие д): любая ревизия или решение проверки не модели, смена
    статуса не моделью. Перенос в папку текст не меняет и не мешает. Статус verified от проверяющей модели — не
    касание человека."""
    return conn.execute(
        "SELECT EXISTS (SELECT 1 FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
        "  WHERE r.atom_id = %(id)s AND ((c.agent NOT LIKE 'model:%%' "
        f"  AND NOT {authorship.relabelled_sql('c')}) OR coalesce(r.reviewed_by, 'model:') "
        "  NOT LIKE 'model:%%')) "
        "OR EXISTS (SELECT 1 FROM status_log s WHERE s.record_id = %(id)s AND s.agent NOT LIKE 'model:%%')",
        {"id": record_id}).fetchone()[0]


def _numbers(payload: dict) -> set[str]:
    texts = []
    for field in TEXTS:
        value = payload.get(field)
        texts += [v for v in value.values() if isinstance(v, str)] if isinstance(value, dict) else []
    return {n.replace(",", ".") for t in texts for n in _NUMBER.findall(t)}


def contradiction(conn, a, b, *, numbers: bool = True) -> str | None:
    """Почему тексты пары, возможно, противоречат (условие з): contradicts, values, field, numbers; None — нет.
    numbers=False — без чисел в словах: что они значат, решает тот, кто читает обе записи."""
    if conn.execute("SELECT 1 FROM link WHERE rel = 'contradicts' AND retired_at IS NULL AND ((src_atom = %s AND "
                    "dst_atom = %s) OR (src_atom = %s AND dst_atom = %s))", (a, b, b, a)).fetchone():
        return "contradicts"
    pa, pb = (conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (x,)).fetchone()[0] for x in (a, b))

    def values(p):
        out: dict[str, set] = {}
        for v in (p.get("content") or {}).get("values") or []:
            if isinstance(v, dict) and isinstance(v.get("property"), str):
                out.setdefault(v["property"], set()).add(json.dumps({k: x for k, x in v.items() if k != "qualifiers"},
                                                                    sort_keys=True, ensure_ascii=False))
        return out
    va, vb = values(pa), values(pb)
    if any(va[p] != vb[p] for p in set(va) & set(vb)):
        return "values"
    if any(pa.get(f) is not None and pb.get(f) is not None and pa[f] != pb[f] for f in SINGLE):
        return "field"
    na, nb = (_numbers(pa), _numbers(pb)) if numbers else (set(), set())
    if na and nb and not (na <= nb or nb <= na):
        return "numbers"
    return None


def auto_blocker(conn: psycopg.Connection, pair: dict) -> str | None:
    """Почему пару нельзя объединить автоматически (план, решение 7, условия г–з); None — можно. Условия а–в
    проверяет scan (настройка, сервер команды, кристалл, вид)."""
    a, b = pair["older"], pair["newer"]
    if pair["rule"] != "same_name":
        return "rule"
    unclear = clear_blocker(conn, a, b)
    if unclear is not None:
        return unclear
    if _touched_by_person(conn, a) or _touched_by_person(conn, b):
        return "person"
    statuses = [s for (s,) in conn.execute("SELECT status FROM atom WHERE id = ANY(%s::uuid[])", ([str(a), str(b)],))]
    if any(s not in ("auto_verified", "verified") for s in statuses):
        return "unchecked"                   # черновик или ждёт человека: модель только предлагает (C1)
    if conn.execute("SELECT 1 FROM review_item WHERE record_id = ANY(%s::uuid[]) AND state IN ('queued', 'claimed')",
                    ([str(a), str(b)],)).fetchone():
        return "review_item"
    if conn.execute("SELECT 1 FROM atom_revision WHERE atom_id = ANY(%s::uuid[]) AND review_state = 'pending'",
                    ([str(a), str(b)],)).fetchone():
        return "pending"
    if distinct(conn, a, b) or _parted(conn, a, b) == "person":
        return "distinct"                    # слово человека держится и между карточками, что вошли в эти две
    if conn.execute("SELECT 1 FROM record_merge WHERE undone_at IS NOT NULL AND ((survivor = %s AND retired = %s) "
                    "OR (survivor = %s AND retired = %s))", (a, b, b, a)).fetchone():
        return "undone"
    return contradiction(conn, a, b)


# --- явная пара (H1 рецензии): узкое определение для группового действия и для настройки Каталиста ---

def strict_labels(payload: dict) -> set[str]:
    """Названия, сравниваемые для явной пары: только обрезка краёв и регистр; знаки и цифры остаются («C++» ≠ «C#»)."""
    label = payload.get("label")
    values = label.values() if isinstance(label, dict) else []
    return {v.strip().casefold() for v in values if isinstance(v, str) and v.strip()}


def _digests(payload: dict) -> set[str]:
    return {f.get("digest") or f"{f.get('object')}@{f.get('object_version')}"
            for f in payload.get("attachments") or [] if isinstance(f, dict)}


def _person_record_sql() -> str:
    """Запись, которую человек создал или проверил: первая ревизия — человека, или решение проверки человека, или
    статус verified, поставленный человеком."""
    return ("(EXISTS (SELECT 1 FROM atom_revision r1 JOIN changeset c1 ON c1.id = r1.changeset_id "
            "  WHERE r1.atom_id = src.id AND r1.n = 1 AND c1.agent LIKE 'person:%%') "
            " OR EXISTS (SELECT 1 FROM atom_revision r2 WHERE r2.atom_id = src.id AND r2.reviewed_by LIKE 'person:%%') "
            " OR (src.status = 'verified' AND EXISTS (SELECT 1 FROM status_log s WHERE s.record_id = src.id "
            "     AND s.status = 'verified' AND s.agent LIKE 'person:%%')))")


def _citers(conn, record_id) -> set:
    """Записи человека, которые ссылаются на эту: действующей связью от себя или в «о чём» текущей ревизии."""
    rows = conn.execute(
        f"SELECT src.id FROM atom src WHERE {visibility.sql('src')} AND src.id <> %(id)s AND src.status <> ALL(%(gone)s) AND ("
        "  EXISTS (SELECT 1 FROM link l WHERE l.src_atom = src.id AND l.dst_atom = %(id)s AND l.retired_at IS NULL "
        "          AND l.rel <> 'merged_into')"
        "  OR EXISTS (SELECT 1 FROM atom_current c JOIN atom_about ab ON ab.revision_id = c.id "
        "             WHERE c.atom_id = src.id AND ab.about_id = %(id)s)) AND " + _person_record_sql(),
        {"id": record_id, "gone": ["rejected", "deprecated", "superseded"]}).fetchall()
    return {r[0] for r in rows}


FOLDER_NOT_ENOUGH = ("document", "edition")    # у документов и людей одна папка — не свидетельство (D1 перепроверки)


def _evidence(conn, a, b, pa: dict, pb: dict, *, folder_counts: bool = True) -> bool:
    """Общее независимое свидетельство: одна папка (не у документов и людей), общая цель «о чём», общий источник или
    прямая связь same_as (E1: другие прямые связи свидетельством не считаются — см. _linked_otherwise)."""
    folders = conn.execute("SELECT folder FROM atom WHERE id = ANY(%s::uuid[])", ([str(a), str(b)],)).fetchall()
    if folder_counts and len(folders) == 2 and folders[0][0] and folders[0][0] == folders[1][0]:
        return True
    if set(pa.get("about") or []) & set(pb.get("about") or []):
        return True
    objs = lambda p: {s.get("object") for s in p.get("sources") or [] if isinstance(s, dict)}  # noqa: E731
    if (objs(pa) & objs(pb)) - {None}:
        return True
    return conn.execute("SELECT 1 FROM link WHERE retired_at IS NULL AND rel = 'same_as' AND ((src_atom = %s AND "
                        "dst_atom = %s) OR (src_atom = %s AND dst_atom = %s))", (a, b, b, a)).fetchone() is not None


def _linked_otherwise(conn, a, b) -> str | None:
    """Прямая связь между записями пары любого вида, кроме same_as и merged_into: кто-то связал их как две разные вещи
    (версии документа — supersedes, однофамильцы — see_also), значит пара не явная и предлагается только по одной
    (E1 второй перепроверки). contradicts называет своя проверка (contradiction:contradicts). Ответ — вид связи."""
    row = conn.execute("SELECT rel FROM link WHERE retired_at IS NULL AND rel NOT IN ('same_as', 'merged_into', 'contradicts') AND "
                       "((src_atom = %s AND dst_atom = %s) OR (src_atom = %s AND dst_atom = %s)) ORDER BY rel LIMIT 1",
                       (a, b, b, a)).fetchone()
    return row[0] if row else None


def _source_objects(payload: dict) -> set[str]:
    """Объекты-файлы, на которые запись ссылается: источники, вложения и obj: в «о чём»."""
    out = {s.get("object") for s in payload.get("sources") or [] if isinstance(s, dict)}
    out |= {f.get("object") for f in payload.get("attachments") or [] if isinstance(f, dict)}
    out |= {r for r in payload.get("about") or [] if isinstance(r, str) and r.startswith("obj:")}
    return out - {None}


def payload_blocker(pa: dict, pb: dict, naming: str) -> str | None:
    """Условия явной пары, видные по двум телам: название (только обрезка и регистр), коды и файлы, где они есть у
    обеих, у человека — полное имя из двух слов и больше."""
    common = strict_labels(pa) & strict_labels(pb)
    if not common:
        return "label"
    xa, xb = pa.get("external_ids") or {}, pb.get("external_ids") or {}
    if isinstance(xa, dict) and isinstance(xb, dict) and any(xa[k] != xb[k] for k in set(xa) & set(xb)):
        return "external_ids"           # один ключ (ИНН, ОГРН, DOI) с разными значениями — разные вещи
    ca, cb = set(pa.get("codes") or []), set(pb.get("codes") or [])
    if ca and cb and ca != cb:
        return "codes"
    da, db = _digests(pa), _digests(pb)
    if da and db and da != db:
        return "files"
    # разные источники-файлы и разные «о чём», где бы они ни были записаны, — разные вещи (D1 перепроверки)
    sa, sb = _source_objects(pa), _source_objects(pb)
    if sa and sb and sa != sb:
        return "sources"
    aa, ab = set(pa.get("about") or []), set(pb.get("about") or [])
    if aa and ab and aa != ab:
        return "about"
    if naming == "person" and not any(len(x.split()) >= 2 for x in common):
        return "name_words"
    return None


def _org_links(conn, record_id, *, hidden: bool = False) -> set:
    """Куда человек входит (действующие связи part_of от него): организация, отдел, проект. hidden — и те, что вызову не
    видны: для решения, а не для ответа."""
    seen = "TRUE" if hidden else visibility.record_sql("link.dst_atom")
    return {r[0] for r in conn.execute("SELECT dst_atom FROM link WHERE rel = 'part_of' AND src_atom = %s "
                                       f"AND retired_at IS NULL AND {seen}", (record_id,))}


def clear_blocker(conn: psycopg.Connection, older, newer) -> str | None:
    """Почему пара не явная (H1 рецензии); None — явная: её можно объединить групповым действием человека, а при
    включённой настройке — и Каталисту (тогда ещё и условия C1). Причины: kind, crystal, label, codes, files,
    name_words, evidence, cited, distinct, undone, contradiction:<что>."""
    rows = {r[0]: r for r in conn.execute(
        "SELECT a.id, a.kind, a.crystal, c.payload FROM atom a JOIN atom_current c ON c.atom_id = a.id "
        # на c.atom_id, а не на a.id — см. _ruled
        f"WHERE c.atom_id = ANY(%s::uuid[]) AND {visibility.sql('a')} AND {access.references_sql('c.payload')}",
        ([str(older), str(newer)],))}
    if len(rows) < 2:
        return "missing"
    (_, ka, ha, pa), (_, kb, hb, pb) = rows[older], rows[newer]
    if ka != kb:
        return "kind"
    if ha != hb:
        return "crystal"
    why = payload_blocker(pa, pb, vocab.naming(conn, ka, crystal=ha))
    if why is not None:
        return why
    from . import merges
    conflicts = merges.plan(pa, pb, f"atm:{older}", f"atm:{newer}")["conflicts"]
    if conflicts:
        return f"conflict:{conflicts[0]['field']}"
    naming = vocab.naming(conn, ka, crystal=ha)
    linked = _linked_otherwise(conn, older, newer)
    if linked:
        return f"linked:{linked}"
    if not _evidence(conn, older, newer, pa, pb, folder_counts=naming != "person" and ka not in FOLDER_NOT_ENOUGH):
        return "evidence"
    if naming == "person" and _org_links(conn, older) and _org_links(conn, newer) \
            and _org_links(conn, older) != _org_links(conn, newer):
        return "organization"           # у людей разные организации (связи part_of) — разные люди
    if _citers(conn, older) != _citers(conn, newer):
        return "cited"
    if distinct(conn, older, newer):
        return "distinct"
    if conn.execute("SELECT 1 FROM record_merge WHERE undone_at IS NOT NULL AND ((survivor = %s AND retired = %s) "
                    "OR (survivor = %s AND retired = %s))", (older, newer, newer, older)).fetchone():
        return "undone"
    why = contradiction(conn, older, newer)
    return f"contradiction:{why}" if why else None


# --- пара для Каталиста: что служба должна видеть кроме его слова и что запрещает объединение ---

def _about(conn, *payloads) -> list[set[str]]:
    """«О чём» каждого тела, без файлов; запись, вошедшая в другую, — та, что осталась."""
    refs = [{r.split(":", 1)[-1] for r in p.get("about") or [] if isinstance(r, str) and not r.startswith("obj:")}
            for p in payloads]
    leads = dict(conn.execute("SELECT src_atom::text, dst_atom::text FROM link WHERE rel = 'merged_into' "
                              "AND retired_at IS NULL AND src_atom = ANY(%s::uuid[])",
                              ([r for r in set().union(*refs) if _UUID.fullmatch(r)],)).fetchall()) if any(refs) else {}
    return [{leads.get(r, r) for r in found} for found in refs]


def _needs(pa: dict, pb: dict, naming: str, rule: str) -> str | None:
    """Что нужно кроме ответа «одно и то же», по названиям двух тел: nothing — ничего, common — общий факт, strong —
    сильный (_fact); None — названия больше не сходятся."""
    by = names.rule(pa, pb, naming)
    if by is None:
        return {"person": "strong", "thing": "common"}.get(naming) if rule == "meaning" else None
    if naming == "thing":
        return "nothing" if strict_labels(pa) & strict_labels(pb) else "common"
    la, lb = names.labels(pa), names.labels(pb)
    if by == "initials":
        met = [(x, y) for x in la for y in lb if names.same_person(x, y)]
    elif by == "other_name":
        met = [(x, x) for x in set(la) & set(names.aliases(pb)) | set(lb) & set(names.aliases(pa))]
    else:
        met = [(x, x) for x in set(la) & set(lb)]

    def words(name: str) -> tuple[int, int]:
        split = name.split()
        return len(split), sum(len(w) >= 2 for w in split)

    if by == "same_name" and any(n >= 3 and whole == n for n, whole in (words(x) for x, _ in met)):
        return "nothing"                      # фамилия, имя и отчество целиком
    enough = [all(whole >= 2 or (whole and n >= 3) for n, whole in (words(x), words(y))) for x, y in met]
    return "common" if any(enough) else "strong"          # фамилия с одним инициалом или одна — мало


def _fact(conn, rows: tuple, about: list[set], orgs: list[set]) -> str | None:
    """Самый сильный общий факт двух карточек, который видит служба: strong — один код или номер, связь same_as или одно
    и то же процитированное место; common — один файл, одно «о чём», одно место работы; None — нет."""
    (a, ra, pa), (b, rb, pb) = rows
    xa, xb = (p.get("external_ids") if isinstance(p.get("external_ids"), dict) else {} for p in (pa, pb))
    if any(xa[k] == xb[k] for k in set(xa) & set(xb)) or set(pa.get("codes") or []) & set(pb.get("codes") or []):
        return "strong"
    if conn.execute(
            "SELECT EXISTS (SELECT 1 FROM link WHERE retired_at IS NULL AND rel = 'same_as' "
            "AND (src_atom, dst_atom) IN ((%(a)s, %(b)s), (%(b)s, %(a)s))) "
            "OR EXISTS (SELECT 1 FROM source x JOIN source y ON y.object_id = x.object_id AND y.quote = x.quote "
            "AND y.page IS NOT DISTINCT FROM x.page WHERE x.atom_revision_id = %(ra)s AND y.atom_revision_id = %(rb)s "
            "AND x.quote <> '')", {"a": a, "b": b, "ra": ra, "rb": rb}).fetchone()[0]:
        return "strong"
    return "common" if _source_objects(pa) & _source_objects(pb) or about[0] & about[1] or orgs[0] & orgs[1] else None


def _unfit(pa: dict, pb: dict, naming: str, rule: str, kind: str) -> str | None:
    """Чем два тела уже не пара для Каталиста: первая, дешёвая часть judge_blocker, без запросов."""
    from . import merges
    if cards.is_card(kind, pa) or cards.is_card(kind, pb):
        return "card"                         # карточки документов — «Порядок в документах» (card_pairs)
    if any((p.get("scope") or {}).get("visibility") == "private" for p in (pa, pb)):
        return "private"
    if _needs(pa, pb, naming, rule) is None:
        return "label"
    if naming == "person" and any(names.unlike(x, y) for x in names.labels(pa) + names.aliases(pa)
                                  for y in names.labels(pb) + names.aliases(pb)):
        return "names"
    conflicts = merges.plan(pa, pb, "", "", merges.SURENESS)["conflicts"]
    if conflicts:
        return f"conflict:{conflicts[0]['field']}"
    ca, cb = set(pa.get("codes") or []), set(pb.get("codes") or [])
    if ca and cb and not ca & cb:
        return "codes"
    fa, fb = _source_objects(pa), _source_objects(pb)
    if naming == "thing" and fa and fb and not fa & fb:
        return "files"
    return None


def _family(conn, record_id) -> list[str]:
    """Карточка и всё, что действующими объединениями вошло в неё, видно это вызову или нет (одного шага довольно:
    объединение переносит прежние merged_into)."""
    return [str(record_id), *(str(r[0]) for r in conn.execute(
        "SELECT src_atom FROM link WHERE rel = 'merged_into' AND dst_atom = %s AND retired_at IS NULL", (record_id,)))]


def _parted(conn, a, b) -> str | None:
    """Кто развёл две семьи карточек: person — человек («это разные» или отменённое объединение любых двух из них),
    program — только программа или Каталист; None — никто."""
    found = [r[0] for r in conn.execute(
        "SELECT agent LIKE 'person:%%' FROM distinct_pair WHERE withdrawn_at IS NULL "
        "AND ((a = ANY(%(x)s::uuid[]) AND b = ANY(%(y)s::uuid[])) "
        "OR (a = ANY(%(y)s::uuid[]) AND b = ANY(%(x)s::uuid[]))) "
        "UNION ALL SELECT true FROM record_merge WHERE undone_at IS NOT NULL "
        "AND ((survivor = ANY(%(x)s::uuid[]) AND retired = ANY(%(y)s::uuid[])) "
        "OR (survivor = ANY(%(y)s::uuid[]) AND retired = ANY(%(x)s::uuid[])))",
        {"x": _family(conn, a), "y": _family(conn, b)})]
    return None if not found else "person" if any(found) else "program"


def stays(conn: psycopg.Connection, older, newer, pa: dict, pb: dict) -> tuple[uuid.UUID, uuid.UUID]:
    """(остаётся, уходит): остаётся та, которую писал, правил или проверял человек; затем та, у которой есть версия в
    облачном кристалле; та, чей текст держит целые абзацы другой; с более полным названием; старшая."""
    from . import merges
    versions = _with_versions(conn, older, newer)

    def rank(record, mine: dict, theirs: dict) -> tuple:
        name = max(((sum(len(w) >= 2 for w in x.split()), len(x.split()), len(x)) for x in names.labels(mine)),
                   default=(0, 0, 0))
        return _touched_by_person(conn, record), record in versions, merges.holds_text(mine, theirs), name
    return (newer, older) if rank(newer, pb, pa) > rank(older, pa, pb) else (older, newer)


def _with_versions(conn, *ids) -> set:
    """Те из записей, у которых есть версия в облачном кристалле (amemo/versions)."""
    return {r[0] for r in conn.execute("SELECT mine FROM version_pair WHERE mine = ANY(%s::uuid[]) "
                                       "AND different IS NULL", ([str(x) for x in ids],))}


def _meeting_links(conn, survivor, retired) -> bool:
    """Одинаковые связи двух карточек, обе не машинные, с разными словами: одни из них объединение потеряло бы."""
    from .link_review import PUBLISHER
    symmetric = {r[0] for r in conn.execute(
        "SELECT code FROM concept WHERE scheme = 'rel' AND (data->>'symmetric')::boolean IS TRUE")}
    said: dict = {survivor: {}, retired: {}}
    for rel, src, dst, note, qualifiers in conn.execute(
            "SELECT rel, src_atom, dst_atom, note, qualifiers FROM link WHERE retired_at IS NULL AND agent <> %s "
            "AND (src_atom = ANY(%s::uuid[]) OR dst_atom = ANY(%s::uuid[]))",
            (PUBLISHER, [str(survivor), str(retired)], [str(survivor), str(retired)])):
        for card, other, side in ((src, dst, "to"), (dst, src, "from")):
            if card in said:
                said[card][rel, other, None if rel in symmetric else side] = [note, qualifiers]
    return any(words != [None, None] and said[survivor].get(key, words) != words
               for key, words in said[retired].items())


def _waits_for_person(conn, *ids) -> bool:
    """У карточки есть вопрос человеку или текст, который ждёт его решения."""
    from . import review
    return conn.execute(
        "SELECT EXISTS (SELECT 1 FROM atom_revision w JOIN atom_current c ON c.atom_id = w.atom_id "
        "WHERE w.atom_id = ANY(%(ids)s::uuid[]) AND w.review_state = 'pending' AND w.n > c.n) "
        "OR EXISTS (SELECT 1 FROM review_item ri WHERE ri.record_id = ANY(%(ids)s::uuid[]) "
        f"AND ri.state IN ('queued', 'claimed') AND ri.reason <> 'duplicate' AND {review.lane_sql()} = 'person')",
        {"ids": [str(x) for x in ids]}).fetchone()[0]


def _declined(conn, older, newer) -> bool:
    """Человек уже отказался от общего текста этих двух карточек (merges.offer), и слова его карточки с тех пор те
    же."""
    for card, other in ((older, newer), (newer, older)):
        text = authorship.text_head(conn, card)
        if text is not None and conn.execute(
                "SELECT EXISTS (SELECT 1 FROM review_item ri JOIN atom_revision w ON w.id = ri.atom_revision_id "
                "WHERE ri.record_id = %s AND ri.reason = 'edit' AND ri.details->>'double' = ANY(%s) "
                "AND w.review_state = 'declined' AND w.n > %s)",
                (card, [f"atm:{x}" for x in _family(conn, other)], text[1])).fetchone()[0]:
            return True
    return False


def _hidden_on(conn, survivor, retired) -> bool:
    """На уходящей карточке висит связь, которой этот вызов не видит, или у пары есть невидимый ему пункт проверки."""
    from . import review
    if visibility.current() is None:
        return False
    return conn.execute(
        "SELECT EXISTS (SELECT 1 FROM link l WHERE l.retired_at IS NULL AND %(b)s IN (l.src_atom, l.dst_atom) "
        f"AND NOT ({visibility.edge_sql('l.src_atom', 'l.dst_atom')} AND {access.references_sql('l.qualifiers')} "
        f"AND {access.references_sql('l.note')})) OR EXISTS (SELECT 1 FROM review_item ri "
        "WHERE ri.state IN ('queued', 'claimed') AND (ri.record_id = ANY(%(ids)s::uuid[]) "
        f"OR ri.details->>'pair' = ANY(%(refs)s)) AND NOT {review.visible_item()})",
        {"b": retired, "ids": [str(survivor), str(retired)],
         "refs": [f"atm:{survivor}", f"atm:{retired}"]}).fetchone()[0]


def judge_blocker(conn: psycopg.Connection, older, newer, rule: str, *, bodies: tuple | None = None) -> str | None:
    """Почему пару нельзя дать Каталисту и объединить по его слову; None — можно, если он ответит «одно и то же». Одно
    правило на три места: обход (accept у find), предложение связывателя и merges.merge под блокировкой. Сначала два
    тела (bodies — уже прочитанные обходом: (старшей, новой, как вид называет вещь)), затем запросы.

    Два человека одного документа бывают однофамильцами, поэтому одного его слова мало: чем слабее сходятся названия,
    тем более сильный общий факт должна видеть служба (_needs, _fact). А слово человека, противоречие и всё, чего
    Каталист не видит или не вправе менять, запрещает объединение, что бы он ни ответил. Скрытое считается, но названо
    только словом hidden."""
    if bodies is not None and (why := _unfit(*bodies, rule, "")):
        return why
    if _team(conn):
        return "team"
    rows = {r[0]: r for r in conn.execute(
        f"SELECT a.id, c.id, c.payload, a.kind, a.crystal, a.status, {access.writable_sql('a')}, "
        "amemo_catalyst_public(c.payload) FROM atom a "
        f"JOIN atom_current c ON c.atom_id = a.id WHERE c.atom_id = ANY(%s::uuid[]) AND {visibility.sql('a')} "
        f"AND {access.references_sql('c.payload')}", ([str(older), str(newer)],))}
    if len(rows) < 2:
        return "missing"
    a, b = rows[older], rows[newer]
    (pa, kind), pb = a[2:4], b[2]
    for why, same in (("kind", a[3] == b[3]), ("crystal", a[4] == b[4]), ("read_only", a[6] and b[6]),
                      ("status", a[5] in LIVE and b[5] in LIVE), ("private", a[7] and b[7])):
        if not same:
            return why
    naming = vocab.naming(conn, kind, crystal=a[4])
    if naming == "none":
        return "kind"
    if (why := _unfit(pa, pb, naming, rule, kind)) is not None:
        return why
    about = _about(conn, pa, pb)
    if str(newer) in about[0] or str(older) in about[1]:
        return "linked:about"
    if naming == "thing" and about[0] and about[1] and not about[0] & about[1]:
        return "about"
    if linked := _linked_otherwise(conn, older, newer):
        return f"linked:{linked}"
    if why := contradiction(conn, older, newer, numbers=False):
        return f"contradiction:{why}"
    parted = _parted(conn, older, newer)
    if parted == "person":
        return "person"
    orgs = [_org_links(conn, x, hidden=True) if naming == "person" else set() for x in (older, newer)]
    if orgs[0] and orgs[1] and not orgs[0] & orgs[1]:
        shown = _org_links(conn, older) | _org_links(conn, newer)
        return "organization" if orgs[0] | orgs[1] == shown else "hidden"
    survivor, retired = stays(conn, older, newer, pa, pb)
    if retired in _with_versions(conn, retired):
        return "versions"
    if _hidden_on(conn, survivor, retired):
        return "hidden"
    if _waits_for_person(conn, older, newer):
        return "waits"
    if _declined(conn, older, newer):
        return "declined"
    if _meeting_links(conn, survivor, retired):
        return "link_words"
    need = "strong" if parted else _needs(pa, pb, naming, rule)
    fact = _fact(conn, ((older, a[1], pa), (newer, b[1], pb)), about, orgs)
    if need == "strong" and fact != "strong":
        return "strong_fact"
    if need == "common" and fact is None:
        # равные названия двух карточек без источников: ничего и не могло бы их ни связать, ни развести
        alike = names.rule(pa, pb, naming) == "same_name" and not (pa.get("sources") or pb.get("sources"))
        if not alike or (about[0] and about[1]):
            return "fact"
    return None


def auto_setting(conn: psycopg.Connection) -> bool:
    """«Объединять явные повторы» (условие а): настройка обслуживания; на сервере команды — никогда."""
    from . import team
    if team.initialised(conn):
        return False
    row = conn.execute("SELECT auto_merge FROM maintenance_state WHERE id = 1").fetchone()
    return False if row is None else bool(row[0])


def _open_item(conn, older, newer) -> bool:
    lo, hi = ordered(older, newer)
    return conn.execute(f"SELECT EXISTS (SELECT 1 FROM review_item i WHERE {_item_sql('%(lo)s::uuid', '%(hi)s::uuid')} "
                        "AND i.state IN ('queued', 'claimed'))", {"lo": lo, "hi": hi}).fetchone()[0]


def _claim(conn, older, newer) -> dict | None:
    """Утверждение программы или Каталиста «это разные», которое стоит у пары: Каталист читает его причину."""
    mark = distinct_mark(conn, older, newer)
    return {k: mark[k] for k in ("id", "agent", "reason")} if mark else None


def _own_trouble(conn, what: str, call):
    """call() для одной пары: её сбой — её собственный и поиска не кончает (None). Срок запроса и обрыв связи общие."""
    try:
        with conn.transaction():
            return call()
    except psycopg.errors.QueryCanceled:
        raise
    except Exception:                         # noqa: BLE001 — остальные пары идут дальше
        if conn.closed:
            raise
        log.exception("a pair of duplicates: %s failed", what)
        return None


def _close_unfit(conn, at) -> None:
    """Закрыть (obsolete) открытые пункты обхода и связывателя, чью пару Каталисту уже не дать: одна открытая строка
    ревизии заслоняла бы остальные пары её карточки. Пункты проверки пакета (changeset_id) и карточек документов — не
    его."""
    from . import review
    for item, newer, kind, body, pair, rule in conn.execute(
            "SELECT ri.id, ri.record_id, a.kind, c.payload, ri.details->>'pair', ri.details->>'rule' "
            "FROM review_item ri JOIN atom a ON a.id = ri.record_id LEFT JOIN atom_current c ON c.atom_id = a.id "
            "WHERE ri.reason = 'duplicate' AND ri.state = ANY(%s) AND ri.changeset_id IS NULL "
            f"AND {review.visible_item()} ORDER BY ri.created_at, ri.id", (list(review.OPEN),)).fetchall():
        older = str(pair or "").removeprefix("atm:")
        if cards.is_card(kind, body):
            continue

        def close(item=item, newer=newer, older=older, rule=rule):
            if not _UUID.fullmatch(older) or judge_blocker(conn, uuid.UUID(older), newer, rule) is not None:
                conn.execute("UPDATE review_item SET state = 'obsolete', closed_at = greatest(%s, created_at), "
                             "claimed_by = NULL, claimed_until = NULL WHERE id = %s AND state = ANY(%s)",
                             (at, item, list(review.OPEN)))
        _own_trouble(conn, "the look at an open item", close)


def scan(conn: psycopg.Connection, *, agent: str = CATALYST, auto: bool | None = None, check=None,
         merged: list | None = None) -> dict:
    """Обход (план, раздел 10; a20 «маркеры»): сначала закрываются пункты пар, которые Каталисту уже не дать, затем —
    пары признаков 1–3. Явные дубликаты объединяются (auto, по умолчанию — настройка); остальные, о которых можно
    спросить (judge_blocker) и ещё не отвечено (settled), получают пункт duplicate — его читает Каталист. Ответ:
    pairs, merged [{id, survivor, retired}], queued [{id, record, pair, rule}], skipped (пункт не поставлен). На
    сервере команды Каталиста нет: там, как прежде, пункт получает каждая ещё не предложенная пара.

    Каждая пара — своей транзакцией. check — вызывается в ней до записи: его исключение кончает обход, а записанное
    раньше остаётся. merged — список вызывающего, куда идут объединённые: по нему видно, что обход успел до отказа."""
    from . import merges, records
    records._require_autocommit(conn)
    team = _team(conn)
    # явное auto=True (команда владельца) не обходит сервер команды; auto=None — настройка, и выключенная посреди
    # обхода она действует со следующей пары
    by_setting = auto is None
    auto = auto_setting(conn) if by_setting else (auto and not team)
    if not team:
        _close_unfit(conn, records._now())
    place = _position(conn)

    def fits(pair: dict) -> bool:
        older, newer = pair["older"], pair["newer"]
        if judge_blocker(conn, older, newer, pair["rule"], bodies=pair["bodies"]) is not None \
                and not (auto and auto_blocker(conn, pair) is None):
            return False
        return not _nothing_new(conn, older, newer)

    found, cut = find(conn, want=PAIRS_MAX + 1, resume=True, answered="all" if team else "recent",
                      accept=None if team else lambda pair: _own_trouble(conn, "the look at it", lambda: fits(pair)))
    # есть ещё пары или проверена только часть записей (D0): человеку — «найдите снова», а не «дубликатов нет»
    stopped = len(found) > PAIRS_MAX or cut
    found = found[:PAIRS_MAX]
    out = {"pairs": len(found), "merged": [] if merged is None else merged, "queued": [], "clear": 0, "skipped": 0,
           "stopped": stopped}
    gone: set = set()

    def join(pair: dict) -> dict | None:
        try:
            return merges.merge(conn, pair["older"], pair["newer"], agent=agent, auto=True, rule="same_name")
        except merges.MergeError:
            return None                       # под блокировкой пара оказалась не явной

    def queue(pair: dict) -> dict | None:
        older, newer = pair["older"], pair["newer"]
        records._ensure_agent(conn, agent)
        records._lock_many(conn, [("atom", x) for x in sorted([older, newer])])
        if not team and judge_blocker(conn, older, newer, pair["rule"]) is not None:
            return None                       # ждала только как явная
        return queue_pair(conn, older, newer, pair["rule"], agent=agent, claim=_claim(conn, older, newer))

    def write(what: str, call):
        if check is None:
            return _own_trouble(conn, what, call)
        with conn.transaction():
            check()
            return _own_trouble(conn, what, call)

    def settle(pair: dict) -> None:
        older, newer = pair["older"], pair["newer"]
        if older in gone or newer in gone:
            return
        if auto and (not by_setting or auto_setting(conn)) and _own_trouble(
                conn, "the look at it", lambda: auto_blocker(conn, pair) or "clear") == "clear":
            done = write("the merge", lambda: join(pair))
            if done is not None:
                gone.add(newer)
                out["merged"].append({"id": done["id"], "survivor": done["survivor"], "retired": done["retired"]})
                return
        item = write("the item", lambda: queue(pair))
        if item is None:
            out["skipped"] += 1
        else:
            out["queued"].append({"id": str(item["id"]), "record": f"atm:{newer}", "pair": f"atm:{older}",
                                  "rule": pair["rule"], "clear": item["clear"]})
            out["clear"] += item["clear"]

    try:
        for pair in found:
            settle(pair)
    except Exception:
        if not conn.closed:
            _keep_position(conn, place)           # оставшиеся пары найдёт следующий поиск, и когда круг был кончен
        raise
    return out


def _team(conn) -> bool:
    from . import team
    return team.initialised(conn)


# --- признак 4: пара по смыслу от Каталиста ---

WHY_MIN, WHY_MAX = 10, 300


class ProposeError(ValueError):
    """Пару нельзя предложить: code — not_found, not_live, other_kind, other_crystal, names_nothing, team_copy,
    distinct, same, why."""

    def __init__(self, message: str, *, code: str):
        super().__init__(message)
        self.code = code


def propose(conn: psycopg.Connection, a, b, why: str, *, agent: str = CATALYST) -> dict:
    """Пара по смыслу (признак 4), в которой Каталист уверен: пункт duplicate с rule meaning и его фразой why.
    Решает Каталист в другом прогоне. Ответ: {item: id | None} — None: такой пункт уже открыт, или службе не видно
    того, без чего пару не дать (judge_blocker)."""
    from . import records
    records._require_autocommit(conn)
    x, y = (records.resolve(conn, ref)[1] for ref in (a, b))
    if x == y:
        raise ProposeError("a record is not a duplicate of itself", code="same")
    text = why.strip() if isinstance(why, str) else ""
    if not access.permits_value(conn, text):
        raise ProposeError("a proposal input is unavailable", code="not_found")
    if not WHY_MIN <= len(text) <= WHY_MAX:
        raise ProposeError(f"why: one sentence of {WHY_MIN} to {WHY_MAX} characters", code="why")
    rows = {r[0]: r for r in conn.execute("SELECT id, kind, crystal, status, created_at FROM atom "
                                          "WHERE id = ANY(%s::uuid[])", ([str(x), str(y)],))}
    if len(rows) < 2:
        raise ProposeError("no such record", code="not_found")
    (_, kind_x, home_x, status_x, _), (_, kind_y, home_y, status_y, _) = rows[x], rows[y]
    if status_x not in LIVE or status_y not in LIVE:
        raise ProposeError("both records must be live", code="not_live")
    if kind_x != kind_y:
        raise ProposeError(f"a {kind_x} and a {kind_y} are not one thing: only records of one kind", code="other_kind")
    if home_x != home_y:
        raise ProposeError("the records are in different crystals", code="other_crystal")
    if vocab.naming(conn, kind_x, crystal=home_x) == "none":
        raise ProposeError(f"a {kind_x} does not name a thing: notes about the same subject are not duplicates",
                           code="names_nothing")
    if team_copy(conn, home_x):
        raise ProposeError("the records belong to a connected cloud crystal", code="team_copy")
    older, newer = sorted((x, y), key=lambda i: (rows[i][4], str(i)))
    with conn.transaction():
        records._ensure_agent(conn, agent)
        records._lock_many(conn, [("atom", x) for x in sorted([older, newer])])
        item = None
        if not _open_item(conn, older, newer):
            if settled(conn, older, newer):
                raise ProposeError("this pair is decided already and neither text is new", code="distinct")
            if judge_blocker(conn, older, newer, "meaning") is None:
                item = queue_pair(conn, older, newer, "meaning", agent=agent, why=text,
                                  claim=_claim(conn, older, newer))
    return {"item": str(item["id"]) if item else None, "record": f"atm:{newer}", "pair": f"atm:{older}"}


# --- группа явных пар в очереди: одно действие человека ---

def clear_group(conn: psycopg.Connection, *, lang_: str | None = None) -> list[dict]:
    """Открытые пункты duplicate явных пар (проверено заново сейчас): [{item, survivor, retired}] — survivor и retired
    как {ref, label}; остаётся старшая (details.pair)."""
    rows = conn.execute("SELECT i.id, i.record_id, i.details->>'pair' FROM review_item i WHERE i.reason = 'duplicate' "
                        f"AND {visibility.record_sql('i.record_id')} AND {access.references_sql('i.details')} "
                        "AND i.state IN ('queued', 'claimed') AND (i.details->>'clear')::boolean IS TRUE "
                        "ORDER BY i.created_at, i.id").fetchall()
    out = []
    for item_id, newer, pair in rows:
        older = uuid.UUID(pair.split(":", 1)[1]) if isinstance(pair, str) and pair.startswith("atm:") else None
        if older is None or clear_blocker(conn, older, newer) is not None:
            continue
        cur = {r[0]: r for r in conn.execute(
            "SELECT c.atom_id, c.payload, c.id, a.kind, a.folder, a.created_at FROM atom_current c "
            "JOIN atom a ON a.id = c.atom_id WHERE c.atom_id = ANY(%s::uuid[])", ([str(older), str(newer)],))}

        def side(record_id):
            """Чем записи пары различаются на взгляд (D2 перепроверки): вид, первая строка описания, папка, когда
            создана, сколько источников."""
            _, body, _, kind, folder, made = cur[record_id]
            text = lang.pick(body.get("summary_plain"), lang_) or search.main_text(body, lang_)
            return {"ref": f"atm:{record_id}", "label": lang.pick(body.get("label"), lang_), "kind": kind,
                    "first_line": text.strip().splitlines()[0][:200] if text.strip() else None, "folder": folder,
                    "created_at": made.isoformat(), "sources": len(body.get("sources") or [])}
        out.append({"item": str(item_id), "survivor": side(older), "retired": side(newer),
                    # отпечаток пары: пункт и текущие ревизии обеих — изменилось что-то, и отпечаток другой (D5)
                    "version": _fingerprint([str(item_id), str(cur[older][2]), str(cur[newer][2]),
                                             str(cur[older][4]), str(cur[newer][4])])})
    return out


def _fingerprint(parts: list[str]) -> str:
    import hashlib
    return hashlib.sha256("\x00".join(parts).encode()).hexdigest()[:24]


class ClearChanged(ValueError):
    """Группа изменилась с тех пор, как её показали (D5 перепроверки): ничего не объединено."""

    def __init__(self, message: str, *, items: list[str]):
        super().__init__(message)
        self.items = items


def merge_clear(conn: psycopg.Connection, *, agent: str, items: list[dict]) -> dict:
    """Объединить ровно те явные пары, что человек видел (D5 перепроверки): items — [{item, version}] из clear_group.
    Пустой список — ничего. Пара, которой больше нет в группе или чей отпечаток другой, — отказ ClearChanged до любого
    объединения. Каждая пара — своё объединение со своей отменой. Ответ: merged [{id, survivor, retired, item}],
    skipped [{item, why}] — пары, которые объединение не приняло (например, нужен выбор значения)."""
    from . import merges
    out: dict = {"merged": [], "skipped": []}
    if not items:
        return out
    now = {e["item"]: e for e in clear_group(conn)}
    changed = [str(i.get("item")) for i in items
               if str(i.get("item")) not in now or now[str(i.get("item"))]["version"] != i.get("version")]
    if changed:
        raise ClearChanged("the clear pairs changed since they were shown: look at the group again", items=changed)
    for wanted in items:
        entry = now[str(wanted["item"])]
        try:
            done = merges.merge(conn, entry["survivor"]["ref"], entry["retired"]["ref"], agent=agent,
                                review_item=entry["item"], rule="same_name")
        except merges.MergeError as e:
            out["skipped"].append({"item": entry["item"], "why": e.code})
            continue
        out["merged"].append({"id": done["id"], "survivor": done["survivor"], "retired": done["retired"],
                              "item": entry["item"]})
    return out


def withdraw_distinct(conn: psycopg.Connection, mark_id, *, agent: str) -> dict:
    """Снять отметку «это разные» (человек): пара снова предлагается. Строка остаётся в истории."""
    from . import records
    records._require_autocommit(conn)
    if not agent.startswith("person:"):
        raise records.RecordError(f"only a person withdraws a mark that two records differ, not {agent}")
    with conn.transaction():
        records._ensure_agent(conn, agent)
        row = conn.execute("UPDATE distinct_pair SET withdrawn_at = now(), withdrawn_by = %s WHERE id = %s "
                           f"AND withdrawn_at IS NULL AND {visibility.edge_sql('distinct_pair.a', 'distinct_pair.b')} RETURNING a, b", (agent, records.as_uuid(mark_id, "id"))).fetchone()
        if row is not None:
            from . import card_pairs
            card_pairs.reoffer(conn, *row, agent=agent)
    if row is None:
        raise records.RecordNotFound(f"no live mark {mark_id}")
    return {"id": str(mark_id), "a": f"atm:{row[0]}", "b": f"atm:{row[1]}"}


def marks_of(conn: psycopg.Connection, record_id, *, lang_: str | None = None) -> list[dict]:
    """Действующие отметки «это разные» записи для её страницы: [{id, other: {ref, label}, reason, agent,
    by_person}]."""
    rid = uuid.UUID(str(record_id))
    rows = conn.execute(
        "SELECT d.id, CASE WHEN d.a = %(id)s THEN d.b ELSE d.a END, d.reason, d.agent FROM distinct_pair d "
        f"WHERE (d.a = %(id)s OR d.b = %(id)s) AND {visibility.edge_sql('d.a', 'd.b')} "
        "AND d.withdrawn_at IS NULL ORDER BY d.created_at", {"id": rid}).fetchall()
    out = []
    for mark_id, other, reason, agent in rows:
        label = conn.execute("SELECT payload->'label' FROM atom_current WHERE atom_id = %s", (other,)).fetchone()
        out.append({"id": str(mark_id), "other": {"ref": f"atm:{other}", "label": lang.pick(label[0], lang_) if label
                                                   else None},
                    "reason": reason, "agent": agent, "by_person": agent.startswith("person:")})
    return out
