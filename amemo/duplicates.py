"""Дубликаты записей (спецификация 2026-12-15-amemo-duplicates-design, план 2026-12-15-amemo-duplicates):
кандидаты по названию, пары во всём кристалле, автоматическое объединение явных дубликатов и решение «это разные».

Дубликат — две действующие записи одного вида и одного кристалла, вид которых называет вещь (vocab.naming), совпавшие
по признакам 1–3 (amemo/names.py). Кандидаты ищутся по таблице record_name (ключи названий текущих ревизий) одним
запросом по индексу, затем признак проверяется по телам. Командная копия (remote.crystal) не трогается: её меняет
только сервер команды.
"""
from __future__ import annotations

import json
import re
import uuid

import psycopg

from . import lang, names, vocab
from .ids import uuid7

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
    kind = payload.get("kind") if isinstance(payload, dict) else None
    naming = vocab.naming(conn, kind) if isinstance(kind, str) else "none"
    if naming == "none":
        return []
    keys = _keys(payload, naming)
    if not keys or conn.execute("SELECT to_regclass('distinct_pair')").fetchone()[0] is None:
        return []                         # база до 0039: названий для поиска ещё нет
    rows = conn.execute(
        "SELECT a.id, c.payload, c.n FROM atom a JOIN atom_current c ON c.atom_id = a.id "
        "WHERE a.id IN (SELECT k.record_id FROM record_name k WHERE k.key = ANY(%s)) "
        "AND a.kind = %s AND a.status = ANY(%s) AND a.crystal = coalesce(%s, amemo_main_crystal()) "
        "AND NOT a.id = ANY(%s::uuid[]) "
        "AND NOT EXISTS (SELECT 1 FROM distinct_pair d WHERE (d.a, d.b) = (least(a.id, %s::uuid), greatest(a.id, %s::uuid))) "
        "ORDER BY a.id LIMIT %s",
        (keys, kind, list(LIVE), crystal, [str(x) for x in exclude], of, of, ROWS_MAX)).fetchall()
    out = []
    for record_id, body, n in rows:
        rule = names.rule(payload, body, naming)
        if rule is not None:
            out.append({"ref": f"atm:{record_id}", "record_id": record_id,
                        "label": lang.pick(body.get("label"), lang_), "kind": kind, "rule": rule, "revision": n})
    out.sort(key=lambda c: (names.RULES.index(c["rule"]), str(c["record_id"])))
    return out[:limit]


def ordered(a, b) -> tuple[uuid.UUID, uuid.UUID]:
    """Пара по возрастанию id — так она лежит в distinct_pair."""
    x, y = uuid.UUID(str(a)), uuid.UUID(str(b))
    return (x, y) if x < y else (y, x)


def distinct(conn: psycopg.Connection, a, b) -> bool:
    """Пара объявлена разными вещами (агентом при записи или человеком в очереди)."""
    lo, hi = ordered(a, b)
    return conn.execute("SELECT 1 FROM distinct_pair WHERE a = %s AND b = %s", (lo, hi)).fetchone() is not None


def team_copy(conn: psycopg.Connection, crystal) -> bool:
    """Кристалл — своя копия командного: менять его может только сервер команды."""
    return conn.execute("SELECT 1 FROM remote WHERE crystal = %s", (crystal,)).fetchone() is not None


# --- очередь: пары и «это разные» ---

REASON_MAX = 500


def queue_pair(conn: psycopg.Connection, older, newer, rule: str, *, agent: str, why: str | None = None, at=None):
    """Пункт duplicate на более новой записи пары (план, решение 8): details {pair, rule, why?, same, differs}. Вызывается
    в транзакции, где newer заблокирована, а агент записан. Ответ — пункт или None (такой открытый уже есть)."""
    from . import merges, review
    cur_new = conn.execute("SELECT id, payload FROM atom_current WHERE atom_id = %s", (newer,)).fetchone()
    cur_old = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (older,)).fetchone()
    if cur_new is None or cur_old is None:
        return None
    same, differs = merges.compare(cur_old[0], cur_new[1])
    details = {"pair": f"atm:{older}", "rule": rule, "same": same, "differs": differs, **({"why": why} if why else {})}
    when = at or conn.execute("SELECT now()").fetchone()[0]
    return review.insert_item(conn, "atom", newer, cur_new[0], "duplicate", changeset_id=None, details=details,
                              agent=agent, at=when)


def mark_distinct(conn: psycopg.Connection, a, b, *, agent: str, reason: str | None = None, review_item=None) -> dict:
    """«Это разные»: пара больше не предлагается ни проверкой, ни обходом, ни подсказкой (distinct_pair). Пункт, из
    которого решили, — done; другие открытые пункты duplicate этой пары — тоже done."""
    from . import records, review
    records._require_autocommit(conn)
    x, y = ordered(records.as_uuid(a, "a"), records.as_uuid(b, "b"))
    if x == y:
        raise records.RecordError("a record is not a different thing from itself")
    text = (reason or "").strip() or "marked different in review"
    if not 3 <= len(text) <= REASON_MAX:
        raise records.RecordError(f"reason: from 3 to {REASON_MAX} characters")
    with conn.transaction():
        records._ensure_agent(conn, agent)
        last = records._lock_many(conn, [("atom", x), ("atom", y)])
        at = max(records._now(), last)
        conn.execute("INSERT INTO distinct_pair (id, a, b, reason, agent, created_at) VALUES (%s, %s, %s, %s, %s, %s) "
                     "ON CONFLICT (a, b) DO NOTHING", (uuid7(), x, y, text, agent, at))
        if review_item is not None:
            conn.execute("UPDATE review_item SET state = 'done', closed_at = %s, claimed_by = NULL, "
                         "claimed_until = NULL WHERE id = %s AND reason = 'duplicate' AND state = ANY(%s)",
                         (at, records.as_uuid(review_item, "review_item"), list(review.OPEN)))
        conn.execute("UPDATE review_item SET state = 'done', closed_at = %s, claimed_by = NULL, claimed_until = NULL "
                     "WHERE reason = 'duplicate' AND state = ANY(%s) AND ((record_id = %s AND details->>'pair' = %s) "
                     "OR (record_id = %s AND details->>'pair' = %s))",
                     (at, list(review.OPEN), x, f"atm:{y}", y, f"atm:{x}"))
    return {"a": f"atm:{x}", "b": f"atm:{y}", "reason": text}


# --- обход: пары во всём кристалле и автоматическое объединение ---

CATALYST = "model:catalyst"
_NUMBER = re.compile(r"\d+(?:[.,]\d+)?")
TEXTS = ("label", "summary_plain", "body", "description")
SINGLE = ("edition_of", "valid_from", "valid_to")


def naming_kinds(conn: psycopg.Connection) -> dict[str, str]:
    """Виды, которые называют вещь: {код: thing | person}."""
    out = {}
    for (code,) in conn.execute("SELECT code FROM concept WHERE scheme = 'kind' ORDER BY code"):
        naming = vocab.naming(conn, code)
        if naming != "none":
            out[code] = naming
    return out


def pairs(conn: psycopg.Connection) -> list[dict]:
    """Пары действующих записей одного вида и кристалла (не командной копии), совпавшие по признакам 1–3:
    [{older, newer, kind, rule}] — older раньше создана (затем меньший id). Пары из distinct_pair не выдаются."""
    kinds = naming_kinds(conn)
    if not kinds:
        return []
    people = [k for k, v in kinds.items() if v == "person"]
    rows = conn.execute(
        "SELECT DISTINCT k1.record_id, k2.record_id FROM record_name k1 "
        "JOIN record_name k2 ON k2.key = k1.key AND k2.record_id > k1.record_id "
        "JOIN atom a1 ON a1.id = k1.record_id JOIN atom a2 ON a2.id = k2.record_id "
        "WHERE a1.kind = a2.kind AND a1.crystal = a2.crystal AND a1.kind = ANY(%(kinds)s) "
        "AND a1.status = ANY(%(live)s) AND a2.status = ANY(%(live)s) "
        "AND (k1.key LIKE 'n:%%' OR a1.kind = ANY(%(people)s)) "
        "AND NOT EXISTS (SELECT 1 FROM remote r WHERE r.crystal = a1.crystal) "
        "AND NOT EXISTS (SELECT 1 FROM distinct_pair d WHERE d.a = k1.record_id AND d.b = k2.record_id) "
        "ORDER BY 1, 2", {"kinds": list(kinds), "live": list(LIVE), "people": people}).fetchall()
    out = []
    for x, y in rows:
        info = {r[0]: r for r in conn.execute(
            "SELECT a.id, a.kind, a.created_at, c.payload FROM atom a JOIN atom_current c ON c.atom_id = a.id "
            "WHERE a.id = ANY(%s::uuid[])", ([str(x), str(y)],))}
        if len(info) < 2:
            continue
        rule = names.rule(info[x][3], info[y][3], kinds[info[x][1]])
        if rule is None:
            continue
        older, newer = sorted((x, y), key=lambda i: (info[i][2], str(i)))
        out.append({"older": older, "newer": newer, "kind": info[x][1], "rule": rule})
    return out


def _touched_by_person(conn, record_id) -> bool:
    """Запись создал, правил или проверял человек (условие д): любая ревизия или решение проверки не модели, смена
    статуса не моделью. Перенос в папку текст не меняет и не мешает. Статус verified от проверяющей модели — не
    касание человека."""
    return conn.execute(
        "SELECT EXISTS (SELECT 1 FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
        "  WHERE r.atom_id = %(id)s AND (c.agent NOT LIKE 'model:%%' OR coalesce(r.reviewed_by, 'model:') "
        "  NOT LIKE 'model:%%')) "
        "OR EXISTS (SELECT 1 FROM status_log s WHERE s.record_id = %(id)s AND s.agent NOT LIKE 'model:%%')",
        {"id": record_id}).fetchone()[0]


def _numbers(payload: dict) -> set[str]:
    texts = []
    for field in TEXTS:
        value = payload.get(field)
        texts += [v for v in value.values() if isinstance(v, str)] if isinstance(value, dict) else []
    return {n.replace(",", ".") for t in texts for n in _NUMBER.findall(t)}


def contradiction(conn, a, b) -> str | None:
    """Почему тексты пары, возможно, противоречат (условие з): contradicts, values, field, numbers; None — нет."""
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
    na, nb = _numbers(pa), _numbers(pb)
    if na and nb and not (na <= nb or nb <= na):
        return "numbers"
    return None


def auto_blocker(conn: psycopg.Connection, pair: dict) -> str | None:
    """Почему пару нельзя объединить автоматически (план, решение 7, условия г–з); None — можно. Условия а–в
    проверяет scan (настройка, сервер команды, кристалл, вид)."""
    a, b = pair["older"], pair["newer"]
    if pair["rule"] != "same_name":
        return "rule"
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
    if distinct(conn, a, b):
        return "distinct"
    if conn.execute("SELECT 1 FROM record_merge WHERE undone_at IS NOT NULL AND ((survivor = %s AND retired = %s) "
                    "OR (survivor = %s AND retired = %s))", (a, b, b, a)).fetchone():
        return "undone"
    return contradiction(conn, a, b)


def auto_setting(conn: psycopg.Connection) -> bool:
    """«Каталист объединяет явные дубликаты» (условие а): настройка обслуживания; на сервере команды — никогда."""
    from . import team
    if team.initialised(conn):
        return False
    row = conn.execute("SELECT auto_merge FROM maintenance_state WHERE id = 1").fetchone()
    return True if row is None else bool(row[0])


def _open_item(conn, older, newer) -> bool:
    return conn.execute("SELECT 1 FROM review_item WHERE reason = 'duplicate' AND state IN ('queued', 'claimed') "
                        "AND ((record_id = %s AND details->>'pair' = %s) OR (record_id = %s AND details->>'pair' = %s))",
                        (newer, f"atm:{older}", older, f"atm:{newer}")).fetchone() is not None


def scan(conn: psycopg.Connection, *, agent: str = CATALYST, auto: bool | None = None) -> dict:
    """Обход (план, раздел 10): пары признаков 1–3; явные дубликаты объединяются (auto, по умолчанию — настройка),
    остальные встают в очередь пунктами duplicate. Ответ: pairs, merged [{id, survivor, retired}], queued
    [{id, record, pair, rule}], skipped (пара уже в очереди или запись занята)."""
    from . import merges, records
    records._require_autocommit(conn)
    # явное auto=True (команда владельца) не обходит сервер команды; auto=None — настройка
    auto = auto_setting(conn) if auto is None else (auto and not _team(conn))
    found = pairs(conn)
    out = {"pairs": len(found), "merged": [], "queued": [], "skipped": 0}
    gone: set = set()
    for pair in found:
        older, newer = pair["older"], pair["newer"]
        if older in gone or newer in gone:
            continue
        if auto and auto_blocker(conn, pair) is None:
            try:
                done = merges.merge(conn, older, newer, agent=agent, auto=True, rule="same_name")
            except merges.MergeError:
                done = None                   # под блокировкой пара оказалась не явной — её только предлагают
            if done is not None:
                gone.add(newer)
                out["merged"].append({"id": done["id"], "survivor": done["survivor"], "retired": done["retired"]})
                continue
        if _open_item(conn, older, newer):
            out["skipped"] += 1
            continue
        with conn.transaction():
            records._ensure_agent(conn, agent)
            records._lock(conn, "atom", newer)
            item = queue_pair(conn, older, newer, pair["rule"], agent=agent)
        if item is None:
            out["skipped"] += 1
        else:
            out["queued"].append({"id": str(item["id"]), "record": f"atm:{newer}", "pair": f"atm:{older}",
                                  "rule": pair["rule"]})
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
    Объединяет только человек. Ответ: {item: id | None} — None, такой открытый пункт уже есть."""
    from . import records
    records._require_autocommit(conn)
    x, y = (records.resolve(conn, ref)[1] for ref in (a, b))
    if x == y:
        raise ProposeError("a record is not a duplicate of itself", code="same")
    text = why.strip() if isinstance(why, str) else ""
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
    if vocab.naming(conn, kind_x) == "none":
        raise ProposeError(f"a {kind_x} does not name a thing: notes about the same subject are not duplicates",
                           code="names_nothing")
    if team_copy(conn, home_x):
        raise ProposeError("the records belong to a connected team crystal", code="team_copy")
    if distinct(conn, x, y):
        raise ProposeError("the owner said these are different", code="distinct")
    older, newer = sorted((x, y), key=lambda i: (rows[i][4], str(i)))
    with conn.transaction():
        records._ensure_agent(conn, agent)
        records._lock(conn, "atom", newer)
        item = queue_pair(conn, older, newer, "meaning", agent=agent, why=text)
    return {"item": str(item["id"]) if item else None, "record": f"atm:{newer}", "pair": f"atm:{older}"}
