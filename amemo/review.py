"""Очередь проверки (спецификация подпроекта 3, разд. 7.2–7.5 и 8): постановка пунктов, устаревание, выборка аудита,
захват с арендой, решение с вердиктом и последствиями, ручная постановка, список и один пункт (item).

Пункт ставится в транзакции записи, когда запись уже заблокирована; открытый пункт на (ревизия, причина) один —
повтор не плодит дубликатов (индекс review_item_open).

Порядок блокировок — общий с записью (разд. 7.5): агент → запись (FOR NO KEY UPDATE) → пункты очереди.
claim записи не блокирует: берёт пункты FOR UPDATE SKIP LOCKED и меняет только их. resolve узнаёт запись
по пункту без блокировки, блокирует запись и только затем пункт — поэтому с submit по той же записи не встаёт
в тупик. Новая версия объекта (on_new_version) ставит пункты под исключительной блокировкой объектов, которую
пакеты берут разделяемой раньше записей (разд. 7.5).

Кому пункт (lane_sql): person — вопрос человеку, catalyst — Каталист сравнит запись с источником, quiet — сравнить не с
чем или некому, пункт ждёт молча. Дорожка вычисляется, а не хранится: пришёл файл — пункт перешёл сам.
"""
from __future__ import annotations

import hashlib
import re
import unicodedata
import uuid
from collections.abc import Sequence
from datetime import datetime, timedelta, timezone
from difflib import SequenceMatcher

import psycopg
from psycopg.types.json import Jsonb

from . import authorship, cards, records, team_kinds, verbatim, visibility, witness
from .catalyst import credits
from .legacy_entities import QUOTE_JOIN, QUOTE_STATE, as_atom_payload
from .maintenance import access
from .ids import uuid7
from .records import as_target

AUDIT_RATE = 0.02                      # постоянная доля аудита записей, перешедших в auto_verified (разд. 7.4)
OPEN = ("queued", "claimed")
STATES = ("queued", "claimed", "done", "obsolete")
CLOSING_STATUSES = ("rejected", "deprecated", "superseded")    # у такой записи открытых пунктов не остаётся
RETIRED = ("deprecated", "superseded")                          # выведенные из оборота: решение статус не меняет

REASONS = ("semantic", "warning", "high_risk", "semantic_doubt", "edit", "source_changed", "audit", "calibration",
           "imported", "divergence", "duplicate")
MODEL_REASONS = frozenset({"semantic"})                         # модели решают только смысл (уровень 5)
# что сравнивает с источником Каталист — и только в своём запуске проверки (keeper_run), другим программам закрыто
KEEPER_REASONS = frozenset({"semantic", "warning", "high_risk", "source_changed", "imported"})
DOUBLE = "duplicate"                                            # пару он читает отдельным запуском (duplicates)
HUMAN_REASONS = frozenset(REASONS)                              # человек — всё, semantic тоже
MANUAL_REASONS = ("calibration", "audit")                       # что человек ставит вручную (разд. 8.6)
MODEL_OUTCOMES = frozenset({"confirmed", "partial", "refuted", "uncertain"})
HUMAN_OUTCOMES = frozenset({"confirmed", "refuted"})            # решение человека — итоговое: да или нет
SEMANTIC_MIN_CONFIDENCE = 0.8                                   # ниже — не решено: запись остаётся черновиком
MATCHED = ("ok", "moved")                                       # сверка нашла цитату источника в самом файле
# «всегда к человеку» из поставки: у решения — ядра до 2.2.2, у отклонения — пакет team (вопрос — только departs_sql)
SHIPPED_ALWAYS = ("decision", "deviation")
# details.made — пункт поставила сама программа, хотя агент в нём человек: он нажал другое (копия, своя версия,
# «Вернуть»). Пункты 0.1.0a19 этого поля не несут, их видно по заметке
MADE = "made"
MADE_NOTE = "^(A personal copy|An own version) of atm:"
LEASE = timedelta(minutes=15)


class ReviewError(ValueError):
    """Неверное действие с очередью: нет прав, недопустимый исход, пункт закрыт, захвачен другим или устарел.

    code — для служб (HTTP, MCP, CLI), сообщение — для человека:
    - closed — пункт уже закрыт; by — кто решил (агент вердикта, None у устаревшего), at — когда закрыт;
    - forbidden — у агента нет права на это действие;
    - bad_outcome — исход или уверенность недопустимы для агента;
    - stale — ревизия пункта больше не та, о которой спрашивали: пункт закрыт obsolete;
    - claimed — пункт держит другой агент;
    - not_found — нет пункта или записи;
    - invalid — неверный аргумент;
    - merge_places, version_moved, private_mark, merge_invalid — принятие версии: места спора, основная версия ушла
      вперёд после показа, метка <private> в объединённом тексте, объединённый текст не прошёл проверку;
    - merge_places — принять предложение нельзя одним нажатием: обе стороны изменили одно место после базы;
      extra — места (places), что ушло бы при «Взять целиком» (whole_removes), ничего не записано."""

    CODES = ("closed", "forbidden", "bad_outcome", "stale", "claimed", "not_found", "invalid", "merge_places",
             "version_moved", "private_mark", "merge_invalid")

    def __init__(self, message: str, *, code: str, by: str | None = None, at: datetime | None = None,
                 extra: dict | None = None):
        super().__init__(message)
        self.code = code
        self.by = by
        self.at = at
        self.extra = extra or {}


def in_audit(revision_id: uuid.UUID, rate: float) -> bool:
    """Детерминированная выборка: первые 8 байт sha256("amemo-audit" ‖ revision_id) как доля от 2⁶⁴ меньше rate.
    Одна и та же ревизия всегда попадает или не попадает в выборку — повтор пакета её не меняет."""
    digest = hashlib.sha256(b"amemo-audit" + revision_id.bytes).digest()
    return int.from_bytes(digest[:8], "big") / 2**64 < rate


def audited(conn, revision_id: uuid.UUID) -> bool:
    """Попала ли ревизия в выборку аудита. Выборка — работа второй модели: пока человек её не включил, аудита нет."""
    from . import link_review
    return in_audit(revision_id, AUDIT_RATE) and link_review.require_independent(conn)


def insert_item(conn, target: str, record_id: uuid.UUID, revision_id: uuid.UUID, reason: str, *,
                changeset_id: uuid.UUID | None, details: dict, agent: str, at: datetime) -> dict | None:
    """Поставить пункт в очередь; словарь пункта (id, reason, record_id) или None, если такой открытый пункт
    у ревизии уже есть. Вызывается в транзакции, где запись уже заблокирована, а агент уже записан."""
    target = as_target(target)
    row = conn.execute(
        f"INSERT INTO review_item (id, target, record_id, {target}_revision_id, reason, state, changeset_id, details, "
        "created_at, created_by) VALUES (%s, %s, %s, %s, %s, 'queued', %s, %s, %s, %s) "
        "ON CONFLICT DO NOTHING RETURNING id",
        (uuid7(), target, record_id, revision_id, reason, changeset_id, Jsonb(details), at, agent)).fetchone()
    if row is None:
        return None
    return {"id": row[0], "reason": reason, "record_id": record_id}


def close_stale(conn, target: str, record_id: uuid.UUID, *, at: datetime) -> int:
    """Закрыть (obsolete) открытые пункты записи, чья ревизия больше не та, о которой спрашивают (разд. 7.3):
    ревизия не текущая и не ждёт решения; ждёт решения, но старше текущей; запись выведена из работы
    (rejected, deprecated, superseded). Число закрытых пунктов. Запись должна быть заблокирована."""
    target = as_target(target)
    cur = conn.execute(f"SELECT c.id, c.n, r.status FROM {target} r LEFT JOIN {target}_current c "
                       f"ON c.{target}_id = r.id WHERE r.id = %s", (record_id,)).fetchone()
    if cur is None:
        return 0
    current_id, current_n, status = cur
    retired = status in CLOSING_STATUSES
    return conn.execute(
        f"UPDATE review_item i SET state = 'obsolete', closed_at = %(at)s FROM {target}_revision v "
        f"WHERE {visible_item('i')} AND v.id = i.{target}_revision_id AND i.record_id = %(id)s AND i.state = ANY(%(open)s) "
        "AND (%(retired)s OR (v.id IS DISTINCT FROM %(cur)s "
        "     AND (v.review_state <> 'pending' OR v.n < coalesce(%(n)s, 0)) "
        # расхождение не закрывается само, пока правка ждёт решения: иначе следующая правка молча сняла бы вопрос
        "     AND NOT (i.reason = 'divergence' AND v.review_state = 'pending')))",
        {"at": at, "id": record_id, "open": list(OPEN), "retired": retired, "cur": current_id,
         "n": current_n}).rowcount


def sure_sql(answer: str) -> str:
    """SQL-условие: ответ (строка verification) — ответ, а не «не решено»: его дал человек или уверенная программа.
    _apply пишет неуверенный как uncertain, а 0.1.0a19 писала и «подтверждено», и «опровергнуто» с любой
    уверенностью."""
    return f"({answer}.method = 'human' OR {answer}.confidence >= {SEMANTIC_MIN_CONFIDENCE})"


# The decision concerns a file version, even if a different file of this record changes later.
_UNANSWERED = (
    "NOT EXISTS (SELECT 1 FROM review_item past JOIN verification answer ON answer.review_item_id = past.id "
    "WHERE past.record_id = {record} AND past.reason = 'source_changed' AND past.state = 'done' "
    f"AND {sure_sql('answer')} AND (answer.method = 'human' OR answer.outcome = 'confirmed') "
    "AND (EXISTS (SELECT 1 FROM doc_quote_answer aq "
    "WHERE aq.answer = answer.id AND aq.object_id = s.object_id AND aq.version = {version}) "
    "OR (NOT EXISTS (SELECT 1 FROM doc_quote_answer stored WHERE stored.answer = answer.id) "
    "AND past.details->'objects' @> "
    "jsonb_build_array(jsonb_build_object('object', 'obj:' || s.object_id::text, 'to', {version})))) "
    "AND NOT EXISTS (SELECT 1 FROM review_item again WHERE again.record_id = past.record_id "
    "AND again.details->>'undo_of' = answer.id::text))")

# One revision can cite several files, including one that changed after the question was opened.
_CHANGED = (
    "FROM source s "
    "JOIN LATERAL (SELECT n, digest FROM object_version v WHERE v.object_id = s.object_id "
    "ORDER BY v.n DESC LIMIT 1) newest ON true "
    "JOIN object_version cited ON cited.object_id = s.object_id AND cited.n = s.object_version "
    "LEFT JOIN object_text_equal a ON a.digest = cited.digest "
    "LEFT JOIN object_text_equal b ON b.digest = newest.digest "
    "LEFT JOIN doc_quote_location l ON l.source_id = s.id AND l.version = newest.n "
    "WHERE s.atom_revision_id = ri.atom_revision_id AND s.object_version < newest.n "
    "AND coalesce(a.same_as, cited.digest) IS DISTINCT FROM coalesce(b.same_as, newest.digest) "
    "AND nullif(btrim(s.quote), '') IS NOT NULL AND l.source_id IS NULL AND "
    + _UNANSWERED.format(record="ri.record_id", version="newest.n"))
CHANGED_FILES = "SELECT DISTINCT s.object_id " + _CHANGED


def source_changed_details(rows) -> dict:
    """details пункта source_changed — одна форма у submit и у новой версии объекта (разд. 8.8):
    {"objects": [{"object": "obj:…", "from": [старые версии по возрастанию], "to": n}]}. rows — (object_id,
    старые версии, n). to — последняя версия на момент постановки: тело пункта неизменяемо, более новая версия
    при открытом пункте его не меняет."""
    return {"objects": [{"object": f"obj:{oid}", "from": list(old), "to": n} for oid, old, n in rows]}


def _version_text(conn, object_id, n: int):
    """Хранимый текст версии n (sources.DocText) или None: он ещё не прочитан, забыт или его у файла нет."""
    from . import objects, page_text, sources
    row = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s", (object_id, n)).fetchone()
    if row is None or row[0] is None or page_text.forgotten(conn, row[0]):
        return None
    pages = dict(conn.execute("SELECT page, text FROM object_text WHERE digest = %s AND page > 0",
                              (row[0],)).fetchall())
    total, read = objects._facts_pages(conn, row[0])
    if not pages or len(pages) != (total or max(pages)) or max(pages) != len(pages):
        return None
    if read is not None and not pages.keys() <= set(read):
        return None
    return sources.DocText.of([pages[i] for i in range(1, len(pages) + 1)])


def cited_page(source: dict) -> int | None:
    if source.get("verdict") in MATCHED and source.get("page"):
        return source["page"]
    for selector in source.get("selectors") or []:
        if selector.get("type") == "page" and str(selector.get("value")).isdigit():
            return int(selector["value"])
    return source.get("page") if "verdict" not in source else None


def quote_page(old: list[str], new: list[str], text: str, page: int | None) -> int | None:
    """На своей странице достаточно целой цитаты (для короткой — в обоих текстах). Иначе нужен
    однозначный перенос страницы или одно новое место цитаты, не прежнее повторение."""
    from . import sources

    if not new or not text:
        return None
    text = unicodedata.normalize("NFC", text)
    left = r"(?<!\w)" if text[0].isalnum() else ""
    right = r"(?!\w)" if text[-1].isalnum() else ""
    if text[0].isdigit():
        left += r"(?<!\d[.,/])(?<![+−–‒—‐‑﹣－-])"
        if re.match(r"\d{3}(?!\d)", text):
            left += r"(?<!\d )"
    if text[-1].isdigit():
        right += r"(?![.,/]\d)"
        if re.search(r"(?<!\d)[+−–‒—‐‑﹣－-]?\d{1,3}(?: \d{3})*$", text):
            right += r"(?! \d{3}(?!\d))"
    pattern = re.compile(left + re.escape(text) + right)

    def holds(line):
        return pattern.search(unicodedata.normalize("NFC", line))

    if page and 0 < page <= len(new) and holds(new[page - 1]):
        if len(text) >= sources.MIN_QUOTE or (page <= len(old) and holds(old[page - 1])):
            return page
    if not old:
        return None
    before = {i for i, t in enumerate(old, 1) if holds(t)}
    after = {i for i, t in enumerate(new, 1) if holds(t)}
    if not before or not after:
        return None
    if page is None:
        return min(after) if len(after) >= len(before) else None
    if page not in before:
        return None
    # Вставка или удаление целых страниц сдвигает и саму цитату, и её повторы.
    same = {i: i for i in before}
    if len(old) != len(new):
        if len(after) < len(before) and old.count(old[page - 1]) > 1:
            return None  # Неясно, какой из одинаковых листов исчез.
        same = {}
        for _, a, b, c, d in SequenceMatcher(None, old, new, autojunk=False).get_opcodes():
            if b - a == d - c:
                same.update((i, i + c - a) for i in range(a + 1, b + 1) if i in before)
    if same.get(page) in after:
        return same[page]
    occupied = {same.get(i, i) for i in before}
    free = after - occupied
    return next(iter(free)) if len(free) == 1 else None


def exact_pages(conn, object_id, doc, cited: list[dict], texts: dict) -> dict[int, int]:
    """Общая проверка для очереди, окна и места цитаты на странице записи."""
    from . import sources
    if doc is None:
        return {}
    new = [t for t, _ in doc.norm]
    found = {}
    for source in cited:
        key = object_id, source["object_version"]
        if key not in texts:
            texts[key] = _version_text(conn, *key)
        old = texts[key]
        text = sources.normalize(unicodedata.normalize("NFC", source.get("quote") or ""))[0]
        page = quote_page([t for t, _ in old.norm] if old else [], new, text, cited_page(source))
        if page is not None:
            found[source["position"]] = page
    return found


def _stands(conn, doc, revision_id: uuid.UUID, object_id, n: int, texts: dict) -> bool:
    """Все цитаты стоят в новом тексте. Новую страницу запоминаем отдельно от исходной версии записи."""
    rows = conn.execute(
        "SELECT s.id, s.position, s.quote, coalesce(s.page, was.page), coalesce(s.verdict, was.verdict), "
        f"s.selectors, s.object_version FROM source s {QUOTE_JOIN}"
        "WHERE s.atom_revision_id = %s AND s.object_id = %s "
        "AND s.object_version < %s AND nullif(btrim(s.quote), '') IS NOT NULL ORDER BY s.position",
        (revision_id, object_id, n)).fetchall()
    cited = [{"position": pos, "quote": quote, "page": page, "verdict": verdict,
              "selectors": selectors, "object_version": version}
             for _, pos, quote, page, verdict, selectors, version in rows]
    found = exact_pages(conn, object_id, doc, cited, texts)
    for key, pos, *_ in rows:
        if pos in found:
            conn.execute("INSERT INTO doc_quote_location (source_id, version, page) VALUES (%s, %s, %s) "
                         "ON CONFLICT (source_id) DO UPDATE SET version = excluded.version, page = excluded.page "
                         "WHERE doc_quote_location.version <= excluded.version", (key, n, found[pos]))
    return len(found) == len(rows)


def settle_changed(conn, object_id: uuid.UUID, n: int) -> int:
    """Закрыть (obsolete) открытые source_changed записей, цитирующих версии старше n, чей вопрос отпал: цитаты стоят в
    новом тексте (_stale_sources). Число закрытых. Копию облачного кристалла ведёт её сервер."""
    closed, texts = 0, {}
    for item_id, revision_id in conn.execute(
            "SELECT ri.id, ri.atom_revision_id FROM review_item ri JOIN atom a ON a.id = ri.record_id "
            "WHERE ri.reason = 'source_changed' AND ri.state = ANY(%s) AND EXISTS (SELECT 1 FROM source s "
            "WHERE s.atom_revision_id = ri.atom_revision_id AND s.object_id = %s AND s.object_version < %s) "
            f"AND {access.own_sql('a')}", (list(OPEN), object_id, n)).fetchall():
        if not _stale_sources(conn, "atom", revision_id, texts):
            closed += conn.execute("UPDATE review_item SET state = 'obsolete', closed_at = now() WHERE id = %s "
                                   "AND state = ANY(%s)", (item_id, list(OPEN))).rowcount
    return closed


def on_new_version(conn, object_id: uuid.UUID, n: int, *, agent: str, at: datetime) -> list[dict]:
    """Новая версия n объекта (разд. 8.8): пункт source_changed каждой текущей и ждущей решения ревизии атома
    (в том числе бывшего объекта) со ссылкой на версию меньше n. Ждущая правка, принятая позже, иначе осталась бы со ссылкой на старую
    версию без пересмотра; ждущая правка старше текущей — уже не вопрос (разд. 7.3), её нет.

    Решается по каждой записи: чьи цитаты стоят в тексте новой версии (_stands), той и спрашивать не о чем. Текст
    ещё не прочитан — пункт ставится, а прочитают — закроется (moved.arrived, settle_changed).

    Записи rejected, deprecated, superseded пропускаются, как и источники без цитат.
    details — source_changed_details. Открытый
    пункт ревизии не дублируется (ON CONFLICT): его вопрос — «файл изменился», и он ещё не решён. Вызывается
    из objects.ingest в его транзакции, под исключительной блокировкой объектов, агент уже записан: пакеты
    (разделяемая блокировка) не идут параллельно, ревизию со ссылкой на старую версию, не видимую здесь, пакет
    ставит сам (разд. 7.5, шаг 6). Записи не блокируются: что изменится мимо, закроется лениво при захвате."""
    out: list[dict] = []
    rows = conn.execute(
        "SELECT v.atom_id, v.id, array_agg(DISTINCT s.object_version ORDER BY s.object_version) "
        "FROM source s JOIN atom_revision v ON v.id = s.atom_revision_id "
        "JOIN atom r ON r.id = v.atom_id "
        "LEFT JOIN atom_current c ON c.atom_id = r.id "
        "WHERE s.object_id = %(obj)s AND s.object_version < %(n)s AND NOT r.status = ANY(%(closing)s) "
        "AND (v.id = c.id OR (v.review_state = 'pending' AND v.n > coalesce(c.n, 0))) "
        # a record of a crystal synchronised with a server cites the server's file: a new version of the file here
        # is not that file, and the review of the server's records is the server's (the guard refuses it here)
        "AND NOT EXISTS (SELECT 1 FROM remote rm WHERE rm.crystal = r.crystal AND rm.sync) "
        "AND nullif(btrim(s.quote), '') IS NOT NULL "
        "GROUP BY v.atom_id, v.id ORDER BY v.id",
        {"obj": object_id, "n": n, "closing": list(CLOSING_STATUSES)}).fetchall()
    standing, texts = [], {}
    doc = _version_text(conn, object_id, n) if rows else None
    for record_id, revision_id, old in rows:
        if _stands(conn, doc, revision_id, object_id, n, texts):
            standing.append(revision_id)
            continue
        item = insert_item(conn, "atom", record_id, revision_id, "source_changed", changeset_id=None,
                           details=source_changed_details([(object_id, old, n)]),
                           agent=agent, at=at)
        if item is not None:
            out.append(item)
    if standing:
        conn.execute("UPDATE review_item ri SET state = 'obsolete', closed_at = %s "
                     "WHERE ri.reason = 'source_changed' AND ri.state = ANY(%s) AND ri.atom_revision_id = ANY(%s) "
                     "AND NOT EXISTS (" + CHANGED_FILES + ")", (at, list(OPEN), standing))
    return out


# --- общее ---

_ITEM = ("SELECT ri.id, 'atom', ri.record_id, ri.atom_revision_id, ri.reason, "
         "ri.state, ri.changeset_id, ri.details, ri.created_at, ri.created_by, ri.claimed_by, ri.claimed_until, "
         "ri.closed_at, cs.agent FROM review_item ri LEFT JOIN changeset cs ON cs.id = ri.changeset_id")
_FIELDS = ("id", "target", "record_id", "revision_id", "reason", "state", "changeset_id", "details", "created_at",
           "created_by", "claimed_by", "claimed_until", "closed_at", "author")


def _row(row) -> dict:
    item = dict(zip(_FIELDS, row))
    item["ref"] = f"atm:{item['record_id']}"
    return item


def _now(now: datetime | None) -> datetime:
    if now is None:
        return datetime.now(timezone.utc)
    if now.tzinfo is None or now.utcoffset() is None:
        raise ReviewError(f"now {now!r}: a time with a time zone is required (a datetime with tzinfo)", code="invalid")
    return now


def _kind(agent: str) -> str:
    """person: — человек, model: — модель; метод вердикта выводится отсюда, а не передаётся."""
    if agent.startswith("person:"):
        return "human"
    if agent.startswith("model:"):
        return "llm_judge"
    raise ReviewError(f"agent {agent!r}: person:<name> or model:<name> is required", code="invalid")


def _require_autocommit(conn: psycopg.Connection) -> None:
    if not conn.autocommit:
        raise ReviewError("queue: a connection with autocommit=True is required (db.connect): otherwise the decision "
                          "is not committed",
                          code="invalid")


def _allowed(agent: str) -> frozenset[str]:
    return HUMAN_REASONS if _kind(agent) == "human" else MODEL_REASONS


def _stale(conn, item: dict) -> bool:
    """Ревизия пункта больше не та, о которой спрашивают (разд. 7.3) — правило close_stale для одного пункта."""
    t = item["target"]
    status, current_id, current_n, n, review_state = conn.execute(
        f"SELECT r.status, c.id, c.n, v.n, v.review_state FROM {t} r JOIN {t}_revision v ON v.id = %(rev)s "
        f"LEFT JOIN {t}_current c ON c.{t}_id = r.id WHERE r.id = %(rec)s",
        {"rev": item["revision_id"], "rec": item["record_id"]}).fetchone()
    if status in CLOSING_STATUSES:
        return True
    if item["reason"] == "divergence" and review_state == "pending":
        return False
    return item["revision_id"] != current_id and (review_state != "pending" or n < (current_n or 0))


def _close(conn, item_id: uuid.UUID, state: str, at: datetime) -> None:
    conn.execute("UPDATE review_item SET state = %s, closed_at = %s WHERE id = %s", (state, at, item_id))


def _body(conn, item: dict) -> dict:
    """Тело ревизии и источники с итогами сверки — то, что проверяющему нужно для решения."""
    t = item["target"]
    n, payload, review_state = conn.execute(f"SELECT n, payload, review_state FROM {t}_revision WHERE id = %s",
                                            (item["revision_id"],)).fetchone()
    sources = conn.execute(
        f"SELECT s.position, s.object_id, s.object_version, s.selectors, s.quote, s.role, {QUOTE_STATE} "
        f"FROM source s {QUOTE_JOIN}WHERE s.{t}_revision_id = %s ORDER BY s.position",
        (item["revision_id"],)).fetchall()
    keys = ("position", "object", "object_version", "selectors", "quote", "role", "verdict", "page", "anchor",
            "checked_at")
    return {"n": n, "payload": payload, "review_state": review_state,
            "sources": [{**dict(zip(keys, s)), "object": f"obj:{s[1]}"} for s in sources]}


# --- захват ---

def visible_item(alias="ri") -> str:
    return (f"({visibility.record_sql(alias + '.record_id')} AND {access.revision_sql(alias + '.atom_revision_id', alias + '.record_id')} "
            f"AND {access.references_sql(alias + '.details')})")


def lane_sql(ri: str = "ri", *, copies: bool = False) -> str:
    """SQL-выражение: дорожка открытого пункта ri (строка review_item) — person, catalyst или quiet.

    person — открытый вопрос человеку: чужая правка, расхождение, ждущая загрузка, противоречие, опровергнутый текст
    человека (чужой помечается молча: refutation_sql), отклонение от записи человека, «всегда» его собственного шаблона,
    отложенное себе им самим (enqueue; выборка аудита из пакета или от модели и пункт, который программа поставила за
    него, — quiet). catalyst — чужую запись можно сравнить: у неё есть цитата, которую нашли в файле (сверка или
    свидетель), а у source_changed — ещё и текст новейшей версии файла. Остальное — quiet: своё Каталист не проверяет,
    закрытое владельцем и карточки не трогает, а пока открыт source_changed, подтвердить запись по прежней версии файла
    нельзя (verify.unverifiable). Пара повторов (duplicate) — тоже его: её ставит поиск, и только ту, что можно
    объединить (duplicates.judge_blocker); пункт проверки пачки (с changeset_id) — quiet.

    О копии облачного кристалла спрашивает его сервер, поэтому здесь она quiet; copies — считать вопросами и их
    (экран очереди, где такой пункт решают). Кристалл, который программе только читать (rights), вопросов человека не
    меняет, а сравнивать его записи ей нечего. Самая дорогая проверка — автор — последняя."""
    here = "" if copies else f"WHEN NOT {access.own_sql('la')} THEN 'quiet' "
    own_always = ("EXISTS (SELECT 1 FROM jsonb_array_elements_text("
                  f"CASE jsonb_typeof({ri}.details->'risk') WHEN 'array' THEN {ri}.details->'risk' END) lk(risk) "
                  "WHERE split_part(lk.risk, ':', 1) = 'template' AND split_part(lk.risk, ':', 3) = 'always' "
                  f"AND split_part(lk.risk, ':', 2) NOT IN {SHIPPED_ALWAYS!r})")
    newest = ("EXISTS (SELECT 1 FROM object_version lv JOIN object_text lt ON lt.digest = lv.digest "
              "WHERE lv.object_id = s.object_id AND lv.n > s.object_version AND lt.page > 0 AND lt.text <> '' "
              "AND NOT EXISTS (SELECT 1 FROM object_version ln WHERE ln.object_id = lv.object_id AND ln.n > lv.n))")
    seen = ("EXISTS (SELECT 1 FROM source_witness w WHERE w.revision_wire = coalesce(rv.origin, rv.id) "
            f"AND w.position = s.position AND w.verdict IN {witness.FOUND!r} AND {witness.counted('w')})")
    comparable = (f"EXISTS (SELECT 1 FROM source s {QUOTE_JOIN}WHERE s.atom_revision_id = rv.id "
                  f"AND s.quote IS NOT NULL AND (coalesce(s.verdict, was.verdict) IN {MATCHED!r} "
                  f"OR (coalesce(s.verdict, was.verdict) = 'no_file' AND {seen})) "
                  f"AND ({ri}.reason <> 'source_changed' OR {newest}))")
    # Каталист участника на сервере команды — тоже Каталист: своего текста он не сравнивает и там
    own_text = (f"EXISTS (SELECT 1 FROM changeset lc WHERE lc.id = {ri}.changeset_id "
                f"AND {authorship.keeper_sql('lc.agent')}) "
                f"OR {authorship.keeper_sql(authorship.origin_sql('atom', 'la.id'))} "
                f"OR {authorship.keeper_sql(credits.writer_sql('rv.id', revision=True))}")
    # выборка аудита после вердикта (_apply) помнит его; спрошенная заново («Вернуть»), она записана человеком
    by_hand = (f"{ri}.reason IN {MANUAL_REASONS!r} AND {ri}.changeset_id IS NULL "
               f"AND starts_with({ri}.created_by, 'person:') AND NOT {ri}.details ?| array['verification', '{MADE}'] "
               f"AND NOT coalesce({ri}.details->>'note', '') ~ '{MADE_NOTE}'")
    return (
        f"(SELECT CASE {here}"
        f"WHEN {ri}.reason IN ('edit', 'divergence') OR ({by_hand}) THEN 'person' "
        f"WHEN {ri}.reason = 'imported' AND rv.review_state = 'pending' THEN 'person' "
        f"WHEN {ri}.reason = 'semantic_doubt' THEN "
        f"CASE WHEN {ri}.details->>'outcome' = 'refuted' THEN 'person' ELSE 'quiet' END "
        f"WHEN {ri}.reason = 'high_risk' AND ({ri}.details->'risk' ? 'conflict' OR {own_always} "
        f"OR (la.kind = '{team_kinds.DEVIATION}' AND {team_kinds.departs_sql('la.id')})) THEN 'person' "
        f"WHEN NOT {access.writable_sql('la')} THEN 'quiet' "
        f"WHEN la.kind = '{team_kinds.DEVIATION}' OR rv.review_state = 'pending' "
        f"OR {ri}.reason IN ('audit', 'calibration') OR {ri}.details ? 'undo_of' THEN 'quiet' "
        "WHEN rv.payload #>> '{scope,visibility}' = 'private' OR (la.kind = 'document' AND rv.payload ? 'bib') "
        # пункт прежней ревизии: он уже устарел и закроется при захвате (_stale)
        "OR EXISTS (SELECT 1 FROM atom_revision lr WHERE lr.atom_id = la.id AND lr.n > rv.n "
        "AND lr.review_state IN ('none', 'accepted')) THEN 'quiet' "
        f"WHEN {ri}.reason = '{DOUBLE}' THEN CASE WHEN {ri}.changeset_id IS NULL THEN 'catalyst' ELSE 'quiet' END "
        f"WHEN {ri}.reason <> 'source_changed' AND EXISTS (SELECT 1 FROM review_item lo WHERE lo.record_id = la.id "
        "AND lo.reason = 'source_changed' AND lo.state IN ('queued', 'claimed')) THEN 'quiet' "
        f"WHEN NOT {comparable} THEN 'quiet' WHEN {own_text} THEN 'quiet' ELSE 'catalyst' END "
        f"FROM atom la JOIN atom_revision rv ON rv.atom_id = la.id "
        f"WHERE la.id = {ri}.record_id AND rv.id = {ri}.atom_revision_id)")


def _answer_sql(record: str, n: str, column: str) -> str:
    """SQL-выражение: column последнего ответа (rf) «подтверждено» или «опровергнуто» о самом тексте записи (её ревизия
    с номером n) или NULL. Переименованный тег, новое оформление и текст, возвращённый слово в слово, — тот же текст
    (authorship.same_text_sql). Не в счёт неуверенный ответ, ответ о паре повторов и снятый (undo_of; anew_of — список
    снятых у пункта, по которому запись сравнят заново: maintenance.old_queue)."""
    return (f"(SELECT {column} FROM verification rf "
            "JOIN review_item ro ON ro.id = rf.review_item_id JOIN atom_revision rr ON rr.id = ro.atom_revision_id "
            f"WHERE ro.record_id = {record} AND ro.reason <> '{DOUBLE}' AND rf.outcome IN ('confirmed', 'refuted') "
            f"AND {sure_sql('rf')} "
            f"AND {authorship.same_text_sql(record, n, 'rr.n')} "
            "AND NOT EXISTS (SELECT 1 FROM review_item ru WHERE ru.record_id = ro.record_id "
            "AND (ru.details->>'undo_of' = rf.id::text OR ru.details->'anew_of' ? rf.id::text)) "
            "ORDER BY rf.created_at DESC, rf.id DESC LIMIT 1)")


def refutation_sql(record: str, n: str) -> str:
    """SQL-выражение: пометка «документ говорит другое» у текста записи (её ревизия с номером n) — место источника
    {source, quote} — или NULL. Стоит, пока последний ответ об этом тексте (_answer_sql) — опровержение с найденной
    цитатой; новый текст её снимает. Снимает её и решение человека, которое записано только в журнале статусов: верной
    он назвал эту запись в вопросе о другой (needs._choose); «Вернуть» её возвращает. record и n — выражения из
    кода."""
    return _answer_sql(record, n, "CASE WHEN rf.outcome = 'refuted' AND coalesce(rf.place->>'quote', '') <> '' "
                                  "AND NOT rf.place ? 'unverified' AND NOT coalesce((SELECT rs.status = 'verified' "
                                  "AND rs.reason <> 'review:undo' AND rs.changed_at >= rf.created_at "
                                  "FROM status_log rs WHERE rs.record_id = ro.record_id "
                                  "AND starts_with(rs.agent, 'person:') AND starts_with(rs.reason, 'review:') "
                                  "ORDER BY rs.changed_at DESC, rs.id DESC LIMIT 1), false) THEN rf.place END")


def proof_sql(record: str, n: str) -> str:
    """SQL-выражение: на чём стоит текст записи (её ревизия с номером n) — 'compared' (последний ответ о нём — модель
    сравнила его с источником и подтвердила), 'person' (его написал человек: сам собой такой текст не сравнивается) или
    NULL. Статус auto_verified переживает правку, поэтому «сравнено с источником» говорят по этому ответу, а не по
    статусу (agents.hooks, anthology). Слова программы, которые человек только вернул, отменив объединение или ответ,
    его словами не становятся: автор — тот, кто подписан под текстом (credits). record и n — выражения из кода."""
    agreed = _answer_sql(record, n, "rf.outcome = 'confirmed' AND rf.method = 'llm_judge'")
    writer = (f"(SELECT {credits.writer_sql('pr.id', revision=True)} FROM atom_revision pr "
              f"WHERE pr.atom_id = {record} AND pr.n = {n})")
    return f"(CASE WHEN {agreed} THEN 'compared' WHEN starts_with({writer}, 'person:') THEN 'person' END)"


def refutations(conn, revisions: Sequence) -> dict[uuid.UUID, tuple[int, str]]:
    """Помеченные из этих ревизий (refutation_sql): ревизия → (номер источника, слова документа, что говорят другое)."""
    return {revision: (place.get("source"), place["quote"]) for revision, place in conn.execute(
        f"SELECT v.id, {refutation_sql('v.atom_id', 'v.n')} FROM atom_revision v WHERE v.id = ANY(%s::uuid[])",
        (list(revisions),)).fetchall() if place is not None}


def lane(conn, item_id: uuid.UUID) -> str | None:
    """Дорожка одного пункта (lane_sql)."""
    row = conn.execute(f"SELECT {lane_sql()} FROM review_item ri WHERE ri.id = %s", (item_id,)).fetchone()
    return row[0] if row else None


def claim(conn: psycopg.Connection, *, agent: str, reasons: Sequence[str] | None = None, limit: int = 1,
          lease: timedelta = LEASE, now: datetime | None = None, run_id: uuid.UUID | None = None,
          item: uuid.UUID | str | None = None) -> list[dict]:
    """Захватить самые старые пункты, которые агент вправе решать (разд. 8.4): queued или с истёкшей арендой.

    Модель получает только semantic и не свой: модель не подтверждает свой же текст — ни пакет, который написала, ни
    запись, исходный автор которой она сама (Каталист не проверяет свои заметки, даже правленные потом другими);
    человек свои пункты получает (разд. 8.2). На сервере команды модель не получает и текст другой программы того же
    человека (_person_here). reasons — список причин из ReviewReason; недоступные агенту просто не выдаются. FOR UPDATE
    SKIP LOCKED: параллельные проверяющие не берут один пункт и не ждут друг друга. Записи не блокируются. Устаревший
    пункт закрывается obsolete и не выдаётся — вместо него берётся следующий. Пункт подключённого облачного кристалла
    не выдаётся никому: захват меняет строку, а её меняет только сервер; человек решает такой пункт на своём экране.

    run_id — запуск проверки Каталиста (keeper_run): он берёт все KEEPER_REASONS, но только с дорожки catalyst. Пары
    повторов получает только запуск, который назвал их сам, и свои записи в них тоже его: он их не подтверждает.
    item — только этот пункт («Перепроверить» одной записи)."""
    _require_autocommit(conn)
    if run_id is not None and not keeper_run(conn, agent, run_id):
        raise ReviewError("claim: this is not a verifier run of Catalyst", code="forbidden")
    allowed = KEEPER_REASONS if run_id is not None else _allowed(agent)
    if reasons is not None:
        if not isinstance(reasons, (list, tuple, set, frozenset)):
            raise ReviewError(f"claim: reasons {reasons!r} — a list of reasons is required, not a string",
                              code="invalid")
        unknown = sorted(set(reasons) - set(REASONS))
        if unknown:
            raise ReviewError(f"claim: unknown reasons {', '.join(map(str, unknown))}; "
                              f"allowed are {', '.join(REASONS)}", code="invalid")
        if run_id is not None and DOUBLE in reasons:
            allowed |= {DOUBLE}
    wanted = sorted(allowed if reasons is None else allowed & set(reasons))
    if limit < 1:
        raise ReviewError(f"claim: limit {limit} — at least 1 is required", code="invalid")
    now = _now(now)
    if not wanted:
        return []
    out: list[dict] = []
    person = _person_here(conn, agent)
    judges = f"%(model)s AND ri.reason <> '{DOUBLE}'"
    with conn.transaction():
        records._ensure_agent(conn, agent)
        while len(out) < limit:
            rows = conn.execute(
                f"{_ITEM} WHERE (ri.state = 'queued' OR (ri.state = 'claimed' AND ri.claimed_until < %(now)s)) "
                f"AND {visible_item()} AND ri.reason = ANY(%(reasons)s) "
                "AND NOT (ri.reason = 'semantic' AND %(model)s AND cs.agent IS NOT DISTINCT FROM %(agent)s) "
                # модель не проверяет и запись, которую написала сама (исходный автор — ревизия 1), даже правленную
                f"AND NOT ({judges} AND {authorship.origin_sql('atom', 'ri.record_id')} "
                "IS NOT DISTINCT FROM %(agent)s) "
                f"AND NOT ({judges} AND {credits.writer_sql('ri.atom_revision_id', revision=True)} "
                "IS NOT DISTINCT FROM %(agent)s) "
                + (f"AND NOT {_program_of_sql('ri.record_id', 'ri.atom_revision_id')} " if person else "") +
                f"AND NOT ri.id = ANY(%(taken)s) AND {access.writable_record_sql('ri.record_id')} "
                "AND (%(item)s::uuid IS NULL OR ri.id = %(item)s) "
                + (f"AND {lane_sql()} = 'catalyst' " if run_id is not None else "") +
                "ORDER BY ri.created_at, ri.id LIMIT %(limit)s FOR UPDATE OF ri SKIP LOCKED",
                {"now": now, "reasons": wanted, "agent": agent, "model": _kind(agent) == "llm_judge",
                 "taken": [o["id"] for o in out], "limit": limit - len(out), "item": item, "person": person}).fetchall()
            if not rows:
                break
            for row in rows:
                got = _row(row)
                if _stale(conn, got):
                    _close(conn, got["id"], "obsolete", now)
                    continue
                until = now + lease
                conn.execute("UPDATE review_item SET state = 'claimed', claimed_by = %s, claimed_until = %s "
                             "WHERE id = %s", (agent, until, got["id"]))
                out.append({**got, "state": "claimed", "claimed_by": agent, "claimed_until": until,
                            **_body(conn, got)})
    return out


def _person_here(conn, agent: str) -> uuid.UUID | None:
    """Чья программа спрашивает на сервере команды (identity.current): там сравнивают люди друг у друга, и второе имя
    программы того же человека ей не помогает. None — свой amemo или человек не известен: решают имена."""
    from . import identity, team
    if _kind(agent) != "llm_judge" or not team.initialised(conn):
        return None
    found = identity.find(conn, identity.current())
    return uuid.UUID(found["uid"]) if found else None


def _program_of_sql(record: str, revision: str) -> str:
    """SQL-условие: текст этой ревизии написала программа человека %(person)s."""
    n = f"(SELECT pr.n FROM atom_revision pr WHERE pr.id = {revision})"
    return (f"EXISTS (SELECT 1 FROM changeset pc WHERE pc.id = {authorship.text_changeset_sql(record, n)} "
            "AND starts_with(pc.agent, 'model:') AND pc.person = %(person)s)")


def release(conn: psycopg.Connection, item_id: uuid.UUID | str, *, agent: str) -> None:
    """Вернуть захваченный пункт в queued; вернуть может только тот, кто его держит."""
    _require_autocommit(conn)
    item_id = _id(item_id)
    with conn.transaction():
        row = conn.execute(f"SELECT state, claimed_by, closed_at FROM review_item ri WHERE id = %s AND {visible_item()} FOR UPDATE",
                           (item_id,)).fetchone()
        if row is None:
            raise ReviewError(f"no queue item {item_id}", code="not_found")
        if row[0] != "claimed" or row[1] != agent:
            message = f"item {item_id}: it is not held by {agent} (state {row[0]}, claimed by {row[1]})"
            if row[0] in ("done", "obsolete"):
                raise _closed(conn, message, item_id, row[2])
            raise ReviewError(message, code="claimed" if row[0] == "claimed" else "invalid")
        conn.execute("UPDATE review_item SET state = 'queued', claimed_by = NULL, claimed_until = NULL WHERE id = %s",
                     (item_id,))


def _id(value) -> uuid.UUID:
    try:
        return records.as_uuid(value, "item_id")
    except records.RecordError as e:
        raise ReviewError(str(e), code="invalid") from e


def _closed(conn, message: str, item_id: uuid.UUID, closed_at: datetime | None) -> ReviewError:
    """Ошибка закрытого пункта: кто решил (агент последнего вердикта; у устаревшего его нет) и когда закрыт."""
    row = conn.execute("SELECT agent FROM verification WHERE review_item_id = %s ORDER BY created_at DESC, id DESC "
                       "LIMIT 1", (item_id,)).fetchone()
    return ReviewError(message, code="closed", by=row[0] if row else None, at=closed_at)


def _record_error(message: str, e: records.RecordError) -> ReviewError:
    return ReviewError(message, code="not_found" if isinstance(e, records.RecordNotFound) else "invalid")


# --- решение ---

def check_shown_files(files: list[dict]) -> None:
    """В окне бывает несколько цитат одного файла, но только одна его версия."""
    if not isinstance(files, list) or not files:
        raise ReviewError("shown_files: a nonempty list of file versions is required", code="invalid")
    seen = set()
    for file in files:
        if (not isinstance(file, dict) or set(file) != {"object", "version"}
                or not isinstance(file["object"], str) or type(file["version"]) is not int
                or not 1 <= file["version"] <= 2147483647):
            raise ReviewError("shown_files: expected {object: UUID, version: positive integer}", code="invalid")
        try:
            oid = uuid.UUID(file["object"])
        except ValueError:
            raise ReviewError("shown_files: a file UUID is required", code="invalid") from None
        if oid in seen or str(oid) != file["object"].lower():
            raise ReviewError("shown_files: expected distinct file UUIDs", code="invalid")
        seen.add(oid)


def resolve(conn: psycopg.Connection, item_id: uuid.UUID | str, outcome: str, *, agent: str,
            confidence: float | None = None, note: str | None = None, now: datetime | None = None,
            run_id: uuid.UUID | None = None, model: str | None = None,
            place: dict | None = None, choices: dict | None = None, whole: bool = False,
            shown: dict | None = None, shown_files: list[dict] | None = None) -> dict:
    """Решить пункт (разд. 8.5): вердикт, закрытие done, последствия по причине и исходу.

    run_id, model, place — кто проверял и по какому месту источника (проход Каталиста, maintenance.verify):
    запуск, модель и {source, quote} пишутся в verification и видны в истории записи. Модель записи не отклоняет и не
    проверяет за человека (_apply): опровергнутый текст человека (на сервере команды — любой) уходит ему пунктом
    semantic_doubt, текст программы помечается молча (refutation_sql), сомнение не спрашивает никого.

    Принять расхождение (divergence, confirmed) — объединить, а не заменить (_take_divergent): choices — выбор в
    спорных местах ({путь места: own | cloud | both | {"write": значение}}), whole — «Взять целиком»: текст
    предложения целиком, с тем, что из текущего уйдёт (ответ merge_places называет это заранее).
    """
    if shown_files is not None:
        check_shown_files(shown_files)
    if choices is not None and not isinstance(choices, dict):
        raise ReviewError("choices: an object {place: own | cloud | both | {write: value}} is required",
                          code="invalid")
    if not isinstance(whole, bool):
        raise ReviewError("whole: true or false", code="invalid")
    if shown is not None and (not isinstance(shown, dict) or not {"main", "proposal"} <= set(shown)
                              or set(shown) - {"main", "proposal", "digest"}
                              or not all(isinstance(v, str) for v in shown.values())):
        raise ReviewError("shown: {main, proposal, digest} — the ids of the revisions that were shown and, with "
                          "choices, the digest of the places", code="invalid")
    _require_autocommit(conn)
    item_id = _id(item_id)
    method = _kind(agent)
    outcomes = HUMAN_OUTCOMES if method == "human" else MODEL_OUTCOMES
    if outcome not in outcomes:
        raise ReviewError(f"the outcome {outcome!r} is not available to a "
                          f"{'person' if method == 'human' else 'model'}: "
                          f"allowed are {', '.join(sorted(outcomes))}", code="bad_outcome")
    if method == "llm_judge" and confidence is None:
        raise ReviewError("a decision of a model carries a confidence: confidence from 0 to 1 is required",
                          code="bad_outcome")
    if confidence is not None and not 0 <= confidence <= 1:
        raise ReviewError(f"confidence {confidence}: a share from 0 to 1 is required", code="bad_outcome")
    if place is not None and not isinstance(place, dict):
        raise ReviewError("place: an object {source, quote} is required", code="invalid")
    now = _now(now)
    head = conn.execute(f"SELECT target, record_id, details FROM review_item ri WHERE id = %s AND {visible_item()}",
                        (item_id,)).fetchone()
    if head is None:
        raise ReviewError(f"no queue item {item_id}", code="not_found")
    target, record_id, details = head
    try:
        with conn.transaction():
            records._ensure_agent(conn, agent)
            if shown_files is not None:
                from . import objects
                conn.execute("SELECT pg_advisory_xact_lock_shared(%s)", (objects.OBJECTS_LOCK,))
            if double := _double(details):               # принятая правка объединит обе: блокировки — по порядку id
                records._lock_many(conn, [(target, x) for x in sorted([record_id, double])])
            last = records._lock(conn, target, record_id)
            at = max(now, last)
            row = conn.execute(f"{_ITEM} WHERE ri.id = %s AND {visible_item()} FOR UPDATE OF ri", (item_id,)).fetchone()
            if row is None:
                raise ReviewError("no such queue item", code="not_found")
            item = _row(row)
            # порядок: закрыт ли → устарел ли (закрыть, даже если решающий не вправе) → аренда и права
            if item["state"] in ("done", "obsolete"):
                raise _closed(conn, f"the item {item_id} is already closed ({item['state']})", item_id,
                              item["closed_at"])
            stale = _stale(conn, item)
            if stale:
                _close(conn, item_id, "obsolete", at)     # закрытие фиксируется: ошибка — уже после транзакции
            else:
                _check(conn, item, agent, method, now, run_id)
                result = _apply(conn, item, outcome, method, agent=agent, confidence=confidence, note=note, at=at,
                                run_id=run_id, model=model, place=place, choices=choices, whole=whole,
                                shown=shown, shown_files=shown_files)
    except records.RecordError as e:
        raise _record_error(f"item {item_id}: {e}", e) from e
    if stale:
        raise ReviewError(f"the item {item_id} is stale: its revision is no longer the one that was asked about — "
                          "the item is closed as obsolete", code="stale")
    return result


def keeper_run(conn, agent: str, run_id) -> bool:
    """Идёт ли речь о запуске проверки самого Каталиста. Вердикты применяются, когда запуск уже закрыт (done), поэтому
    годится и он; прерванный запуск не годится."""
    return run_id is not None and agent == authorship.KEEPER_AGENT and conn.execute(
        "SELECT 1 FROM maintenance_run WHERE id = %s AND role = 'verifier' AND state IN ('running', 'done')",
        (run_id,)).fetchone() is not None


def _check(conn, item: dict, agent: str, method: str, now: datetime, run_id=None) -> None:
    """Перепроверка под блокировкой: аренда и права на причину (закрытый и устаревший отсеяны раньше)."""
    if item["state"] == "claimed" and item["claimed_by"] != agent and item["claimed_until"] >= now:
        raise ReviewError(f"the item {item['id']} is claimed by {item['claimed_by']} until {item['claimed_until']}",
                          code="claimed")
    if item["reason"] == "duplicate":
        raise ReviewError(f"the item {item['id']} is a duplicate pair: merge the records (POST /merges) or mark them "
                          "different (POST /duplicates/distinct)", code="invalid")
    keeper = keeper_run(conn, agent, run_id)
    if item["reason"] not in (KEEPER_REASONS if keeper else _allowed(agent)):
        raise ReviewError(f"only a person (person:) resolves the item {item['id']} ({item['reason']})",
                          code="forbidden")
    if method == "llm_judge" and item["author"] == agent:
        raise ReviewError(f"item {item['id']}: the model is the author of the batch and does not confirm its own text",
                          code="forbidden")
    if method == "llm_judge" and conn.execute(
            f"SELECT %(agent)s IS NOT DISTINCT FROM {authorship.origin_sql(item['target'], '%(record)s')} "
            f"OR %(agent)s IS NOT DISTINCT FROM {credits.writer_sql('%(revision)s', revision=True)}",
            {"agent": agent, "record": item["record_id"], "revision": item["revision_id"]}).fetchone()[0]:
        raise ReviewError(f"item {item['id']}: the model is the author of the record and does not verify its own text",
                          code="forbidden")
    person = _person_here(conn, agent)
    if person and conn.execute(f"SELECT {_program_of_sql('%(record)s', '%(revision)s')}",
                               {"record": item["record_id"], "revision": item["revision_id"],
                                "person": person}).fetchone()[0]:
        raise ReviewError(f"item {item['id']}: a program of the same person wrote this text", code="forbidden")
    if keeper and lane(conn, item["id"]) != "catalyst":
        raise ReviewError(f"item {item['id']}: Catalyst has nothing to compare here, or the question is a person's",
                          code="forbidden")


def _review_state(conn, target: str, revision_id: uuid.UUID) -> str:
    return conn.execute(f"SELECT review_state FROM {target}_revision WHERE id = %s", (revision_id,)).fetchone()[0]


def _apply(conn, item: dict, outcome: str, method: str, *, agent: str, confidence, note, at: datetime,
           run_id=None, model=None, place=None, choices=None, whole=False, shown=None, shown_files=None) -> dict:
    t, record_id, revision_id, reason = item["target"], item["record_id"], item["revision_id"], item["reason"]
    verification_id = uuid7()
    if method == "llm_judge" and outcome in ("confirmed", "refuted") and confidence < SEMANTIC_MIN_CONFIDENCE:
        outcome = "uncertain"                        # неуверенный ответ — не ответ: в истории «не решено»
    conn.execute("INSERT INTO verification (id, review_item_id, method, outcome, confidence, agent, note, created_at, "
                 "run_id, model, place) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                 (verification_id, item["id"], method, outcome, confidence, agent, note, at, run_id, model,
                  Jsonb(place) if place is not None else None))
    if shown_files is not None:
        if method != "human" or reason != "source_changed":
            raise ReviewError("shown_files: only for a person's answer about changed files", code="invalid")
        # Между показом и ответом могла прийти ещё одна версия. Запоминаем только показанные.
        recorded = conn.execute(
            "INSERT INTO doc_quote_answer (answer, object_id, version) "
            "SELECT %s, v.object_id, v.n FROM jsonb_to_recordset(%s) AS shown(object uuid, version integer) "
            "JOIN object_version v ON v.object_id = shown.object AND v.n = shown.version "
            "WHERE EXISTS (SELECT 1 FROM source s WHERE s.atom_revision_id = %s AND s.object_id = v.object_id "
            "AND s.object_version < v.n AND nullif(btrim(s.quote), '') IS NOT NULL)",
            (verification_id, Jsonb(shown_files), revision_id)).rowcount
        if recorded != len(shown_files):
            raise ReviewError("shown_files: expected newer versions of the cited files", code="invalid")
    elif method == "human" and reason == "source_changed":
        # The immutable item names only the files that had changed when it was queued.
        conn.execute("INSERT INTO doc_quote_answer (answer, object_id, version) "
                     "SELECT %s, x.object_id, x.n FROM review_item ri CROSS JOIN LATERAL "
                     "(SELECT DISTINCT s.object_id, newest.n " + _CHANGED + ") x WHERE ri.id = %s",
                     (verification_id, item["id"]))
    _close(conn, item["id"], "done", at)
    status = conn.execute(f"SELECT status FROM {t} WHERE id = %s", (record_id,)).fetchone()[0]
    new: list[dict] = []

    def put(why: str, details: dict) -> None:
        added = insert_item(conn, t, record_id, revision_id, why, changeset_id=item["changeset_id"],
                            details=details, agent=agent, at=at)
        if added is not None:
            new.append(added)

    def set_status(value: str) -> None:
        records.set_status_locked(conn, t, record_id, value, agent=agent, reason=f"review:{reason}", at=at)

    final, joins = False, None                       # joins — (номер прежнего текста, вопросы об обеих карточках)
    if method == "llm_judge":
        # программа сравнила запись с источником: «сравнено» — подтверждённой, «спорно» — опровергнутой, остальное
        # остаётся черновиком. Об опровергнутом спрашивают, только если это слова человека или статус поставил он (на
        # сервере команды — всегда); чужая запись остаётся, как есть, с пометкой (refutation_sql), и сомнение её не
        # снимает. «Проверено» и «отклонено» ставит только человек, и статус, который поставил он, программа не меняет
        by_hand = _persons_status(conn, item, status)
        if _review_state(conn, t, revision_id) != "pending":
            if outcome == "refuted":
                from . import team
                asks = by_hand or authorship.is_persons(conn, record_id, status) or team.initialised(conn)
                if status != "verified":
                    set_status("needs_review")
                if asks:
                    put("semantic_doubt", {**item["details"], "verification": str(verification_id),
                                           "outcome": outcome, "confidence": confidence, "note": note})
            elif (status != "verified" and not by_hand and not _asked(conn, record_id)
                    and (outcome == "confirmed" or not refutations(conn, [revision_id]))):
                set_status("auto_verified" if outcome == "confirmed" else "draft")
                if outcome == "confirmed" and status != "auto_verified" and audited(conn, revision_id):
                    put("audit", {"verification": str(verification_id)})
    elif reason == "divergence":
        # расхождение и предложенная версия (спецификация версий записи, «Ветки на сервере»): «принять» —
        # объединить с нынешней основной версией (merge3), «отклонить» — declined, это и есть «Оставить веткой»;
        # все тексты остаются в истории
        if _review_state(conn, t, revision_id) == "pending":
            if outcome == "confirmed":
                _take_divergent(conn, t, record_id, revision_id, agent=agent, item=item, at=at, choices=choices,
                                whole=whole, shown=shown)
            else:
                records.decide(conn, t, revision_id, False, agent=agent)
            final = True
    elif reason == "edit" or (reason == "imported" and _review_state(conn, t, revision_id) == "pending"):
        # о правке решает состояние ревизии, а не статус записи: pending бывает и у записи человека не в verified
        # (спецификация 3c, разд. 5); статус записи решение не меняет. Расхождение с подборкой (imported у ждущей
        # ревизии) решается так же: подтверждение делает чужую ревизию текущей
        if _review_state(conn, t, revision_id) == "pending":
            # records.decide — в нашей транзакции: его transaction() становится точкой сохранения
            if outcome == "confirmed" and (double := _double(item["details"])):
                from . import merges
                [was] = conn.execute("SELECT n FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()
                joins = was, merges._open_items(conn, record_id, double)
            records.decide(conn, t, revision_id, outcome == "confirmed", agent=agent)
            final = True
    elif _review_state(conn, t, revision_id) == "pending":
        # ждущая правка проверенной записи: о самой правке решает пункт edit. Подтверждение по другой причине —
        # только вердикт; опровержение отклоняет эту правку, статус записи не меняется, её пункт edit устаревает
        if outcome == "refuted":
            records.decide(conn, t, revision_id, False, agent=agent)
            close_stale(conn, t, record_id, at=at)
    elif status not in RETIRED:
        set_status("verified" if outcome == "confirmed" else "rejected")
        if outcome == "confirmed" and t == "atom" and status != "verified":
            # принятое человеком отклонение выводит исходную запись из оборота от его имени — только при переходе в
            # verified (аудит уже принятого ничего не выводит); модель сюда не доходит
            team_kinds.supersede(conn, record_id, agent=agent, at=at)
        final = True
    if final:
        # итоговое решение человека: остальные вопросы об этой ревизии сняты, кроме source_changed — новую версию
        # файла решавший не видел, это отдельный вопрос (разд. 7.3); затем — устаревшее по записи. Новое оформление
        # тех же слов (tags.lay_out) не отвечает ни на какой другой вопрос
        conn.execute("UPDATE review_item SET state = 'obsolete', closed_at = %s WHERE state = ANY(%s) "
                     f"AND {t}_revision_id = %s AND id <> %s AND reason <> 'source_changed' AND NOT %s",
                     (at, list(OPEN), revision_id, item["id"], "tidied" in item["details"]))
        close_stale(conn, t, record_id, at=at)
    if shown_files is not None and outcome == "confirmed":
        if stale := _stale_sources(conn, t, revision_id):
            put("source_changed", source_changed_details(stale))
    merged = _join(conn, item, *joins, agent=agent) if joins else None
    status = conn.execute(f"SELECT status FROM {t} WHERE id = %s", (record_id,)).fetchone()[0]
    return {"verification_id": verification_id, "status": status, "queued": new,
            **({"merge": merged} if merged else {})}


def _double(details: dict | None) -> uuid.UUID | None:
    """Вторая карточка правки, в которой Каталист предложил общий текст двух (merges.offer); None — обычная правка."""
    try:
        return uuid.UUID(str((details or {}).get("double")).removeprefix("atm:"))
    except ValueError:
        return None


def _join(conn, item: dict, was: int, asked: list[dict], *, agent: str) -> str | None:
    """Человек принял общий текст двух карточек: они объединяются в этой же транзакции, и отмена объединения вернёт и
    текст с номером was, и вторую карточку, и вопросы об обеих, что были до ответа (asked). Если с тех пор этому что-то
    помешало, принята только правка. Ответ — id объединения."""
    from . import merges
    try:
        return merges.merge(conn, item["record_id"], _double(item["details"]), agent=agent,
                            rule=item["details"].get("rule"), accepted=was, asked=asked)["id"]
    except merges.MergeError:
        return None


def _persons_status(conn, item: dict, status: str) -> bool:
    """Статус needs_review или auto_verified поставил человек своей рукой. Пункт imported не в счёт: статус записи
    подборки ставит её загрузка от имени того, кто загрузил."""
    if status == "draft" or item["reason"] == "imported":
        return False
    row = conn.execute("SELECT agent FROM status_log WHERE record_id = %s ORDER BY changed_at DESC, id DESC LIMIT 1",
                       (item["record_id"],)).fetchone()
    return row is not None and row[0].startswith("person:")


def _asked(conn, record_id: uuid.UUID) -> bool:
    """О записи есть открытый вопрос человеку (решённый пункт к этому времени закрыт)."""
    return conn.execute(f"SELECT EXISTS (SELECT 1 FROM review_item ri WHERE ri.record_id = %s AND ri.state = ANY(%s) "
                        f"AND {lane_sql()} = 'person')", (record_id, list(OPEN))).fetchone()[0]


def _wire(conn, t: str, revision_id) -> str:
    """Id ревизии, как его знают все копии (coalesce(origin, id), план версий, решение 1)."""
    row = conn.execute(f"SELECT coalesce(origin, id) FROM {t}_revision WHERE id = %s", (revision_id,)).fetchone()
    return str(row[0] if row else revision_id)


def _by_wire(conn, t: str, record_id: uuid.UUID, wire) -> tuple | None:
    """(id, payload, review_state, n) ревизии записи по её общему id; у копии свой id может отличаться, и пункт,
    пришедший с обменом, называет базу им (sync._details)."""
    try:
        wire = uuid.UUID(str(wire))
    except ValueError:
        return None
    return conn.execute(f"SELECT id, payload, review_state, n FROM {t}_revision WHERE {t}_id = %(record)s "
                        "AND (coalesce(origin, id) = %(wire)s OR id = %(wire)s) "
                        "ORDER BY coalesce(origin, id) <> %(wire)s, n LIMIT 1",
                        {"record": record_id, "wire": wire}).fetchone()


def _steps(conn, t: str, record_id: uuid.UUID, details: dict) -> tuple[list[tuple], bool]:
    """Ревизии (id, payload, review_state, n, details их пункта), от которых сделано предложение, ближайшая первой, и
    доказано ли начало: от его базы (base_revision_id, у прежнего расхождения — номер base_revision) вверх по базам
    предложений, пока ревизия сама — предложение (принятое предложение, которое ни одно объединение не называет вторым
    родителем, было основной версией само — на нём остановка). Базы нет в истории — цепочка обрывается, начало не
    доказано."""
    steps, seen = [], set()
    while True:
        if details.get("base_revision_id"):
            row = _by_wire(conn, t, record_id, details["base_revision_id"])
        elif isinstance(details.get("base_revision"), int) and not isinstance(details.get("base_revision"), bool):
            row = conn.execute(f"SELECT id, payload, review_state, n FROM {t}_revision WHERE {t}_id = %s AND n = %s",
                               (record_id, details["base_revision"])).fetchone()
        else:
            row = None
        if row is None:
            return steps, False
        steps.append((*row, {}))
        if row[2] == "none" or row[0] in seen:
            return steps, True
        if row[2] == "accepted" and not conn.execute(
                f"SELECT 1 FROM {t}_revision m, {t}_revision r WHERE r.id = %s AND m.{t}_id = r.{t}_id "
                "AND m.parents[2] = coalesce(r.origin, r.id)", (row[0],)).fetchone():
            # an accepted proposal that no merge names as its second parent became the main version itself (accepted
            # before merges were written separately): the main line went through it, so it is the base (fixes-server-3)
            return steps, True
        seen.add(row[0])
        up = conn.execute(
            f"SELECT details FROM review_item WHERE {t}_revision_id = %s AND reason = 'divergence' "
            "ORDER BY created_at, id LIMIT 1", (row[0],)).fetchone()
        if up is None or not (up[0] or {}).get("base_revision_id") and not isinstance(
                (up[0] or {}).get("base_revision"), int):
            return steps, True
        details = up[0]
        steps[-1] = (*row, details)


def _whole(details: dict, text: dict, before: dict | None) -> dict:
    """Текст предложения целиком; before — текст, от которого оно сделано. Карточку документа присылают без полей,
    которые остаются дома (cards.wire): аннотации или заметки в присланной версии нет не потому, что её убрали.
    card_whole — правка от прежней ревизии записана с такими полями (check._reasons): чего в ней нет, то убрано;
    без этой пометки её записал сервер 0.1.0a19, и она тоже могла прийти без них."""
    if before is None or details.get("card_whole") is True:
        return text
    return cards.keep_home(before, text) if details.get("proposal") is True else cards.filled(before, text)


def _texts(conn, t: str, record_id: uuid.UUID, details: dict) -> tuple[list[dict], bool]:
    """Точные тексты шагов предложения (_steps), ближайший первым, и доказано ли начало."""
    steps, proven = _steps(conn, t, record_id, details)
    texts: list[dict] = []
    for revision_id, payload, _, _, asked in reversed(steps):
        text = verbatim.overlay(conn, t, revision_id, payload)
        texts.insert(0, _whole(asked, text, texts[0] if texts else None))
    return texts, proven


def _is_one_of(conn, main: dict, texts: list[dict]) -> bool:
    """Нынешний текст кристалла (main) — один из этих. Сравнивается содержание (version_key): служебная ревизия и
    равная правка — не новый текст, возврат к чужому прежнему — новый. Карточка — вся (whole): аннотацию или заметку
    мог написать человек прямо на сервере."""
    from .versions import store as versions_store
    main, texts = as_atom_payload(main), [as_atom_payload(text) for text in texts]
    keys = versions_store.Keys(conn)
    keys.prepare([main, *texts])
    return keys.key(main, whole=True) in {keys.key(text, whole=True) for text in texts}


def nothing_since(conn, record_id: uuid.UUID, details: dict, main: dict, proposal: dict | None = None) -> bool:
    """После начала предложения никто не писал другого: нынешний текст кристалла (main) — один из тех, от которых оно
    сделано, или само предложение. Тогда принять его — ничего не потерять, иначе тексты объединяет человек."""
    texts, _ = _texts(conn, "atom", record_id, details)
    if proposal is not None:
        texts.append(_whole(details, proposal, texts[0] if texts else None))
    return _is_one_of(conn, main, texts)


def merge_sides(conn, t: str, record_id: uuid.UUID, details: dict, main: dict,
                proposal: dict) -> tuple[dict | None, dict]:
    """(точка отсчёта, предложение целиком) — с чем объединяется нынешняя основная версия (main; оба текста точные).
    Отсчёт — ревизия основной линии, от которой сделан первый шаг ветки (решение server-1): иначе продолженная ветка
    потеряла бы прежние шаги — основная версия их не держала, и merge3 счёл бы их убранными. Основная версия сама —
    один из шагов (прежний шаг уже принят) — отсчёт от неё: места, которые ветка с тех пор поменяла ещё раз, никто
    другой не трогал, и спора в них нет. None — общего прошлого не доказано."""
    texts, proven = _texts(conn, t, record_id, details)
    base = main if _is_one_of(conn, main, texts) else texts[-1] if proven else None
    return base, _whole(details, proposal, texts[0] if texts else None)


_OWN_FIELDS = ("key", "provenance", "confidence")     # always those of the main version (versions.merge RULES)


def _clean_choices(choices: dict) -> dict:
    """Текст, который человек написал сам в месте спора, — как любая правка: метка <private> вырезается (вторая
    линия после api.review_resolve; копия облачного кристалла пересылает уже вырезанное). Тип написанного по месту
    проверяет versions.merge (bad_choice)."""
    from . import private
    out = {}
    for path, pick in choices.items():
        if isinstance(pick, dict) and set(pick) == {"write"} and isinstance(pick["write"], str):
            pick = {"write": private.strip(pick["write"])}
        out[path] = pick
    return out


def _renamed(conn, record_id, details: dict) -> list[tuple[str, str]]:
    """Tag renames of this record on the server after the revision the proposal was made from (versions part 3):
    merge3 replays them, so a renamed tag is not a change of every line that carries it."""
    from .versions import store as versions_store
    return versions_store.renames_after(conn, record_id, details.get("base_revision_id"))


def _details_of(conn, revision_id) -> dict:
    row = conn.execute("SELECT details FROM review_item WHERE atom_revision_id = %s ORDER BY created_at DESC LIMIT 1",
                       (revision_id,)).fetchone()
    return (row[0] if row else None) or {}


def _moved_extra(conn, t, record_id, revision_id, base, own, exact, current_id) -> dict:
    """Что показать снова, когда основная версия ушла вперёд: места и «Взять целиком» против новой основной и id
    обоих показываемых текстов."""
    from .versions import merge as versions_merge
    try:
        result = versions_merge.merge3(base, own, exact,
                                       renames_own=_renamed(conn, record_id, _details_of(conn, revision_id)))
        places, digest = versions_merge.places_json(result), result.digest
    except versions_merge.MergeError:
        places, digest = [], None
    return {"places": places, "whole_removes": _removes(own, exact), "base": base is not None, "digest": digest,
            "main": _wire(conn, t, current_id), "proposal": _wire(conn, t, revision_id)}


def _removes(own: dict, exact: dict) -> list[str]:
    return sorted(k for k in {*own, *exact} if k not in ("ref", *_OWN_FIELDS) and own.get(k) != exact.get(k))


def _stale_sources(conn, t: str, revision_id: uuid.UUID, texts: dict | None = None) -> list[tuple]:
    """Источники ревизии на устаревших версиях файлов — строки для source_changed_details (и check._reasons).
    Версия с тем же текстом, что у новейшей (object_text_equal, 6.6), не устарела: вопроса нет (moved-select-5). Нет
    его и у файла, в чьём новейшем тексте стоят все цитаты ревизии (_stands). Источники без цитат не
    спрашиваются. Новые страницы неизменных цитат сохраняются. texts — уже прочитанные тексты новейших версий:
    один документ — одно чтение."""
    texts = {} if texts is None else texts
    root = "coalesce((SELECT e.same_as FROM object_text_equal e WHERE e.digest = {v}.digest), {v}.digest)"
    rows = conn.execute(
        "SELECT s.object_id, array_agg(DISTINCT s.object_version ORDER BY s.object_version), latest.n FROM source s "
        "CROSS JOIN LATERAL (SELECT max(n) AS n FROM object_version v WHERE v.object_id = s.object_id) latest "
        "JOIN object_version sv ON sv.object_id = s.object_id AND sv.n = s.object_version "
        "JOIN object_version lv ON lv.object_id = s.object_id AND lv.n = latest.n "
        f"JOIN {t}_revision r ON r.id = s.{t}_revision_id JOIN {t} a ON a.id = r.{t}_id "
        f"WHERE s.{t}_revision_id = %s AND s.object_version < latest.n "
        "AND nullif(btrim(s.quote), '') IS NOT NULL "
        f"AND {root.format(v='sv')} IS DISTINCT FROM {root.format(v='lv')} "
        "AND " + _UNANSWERED.format(record="a.id", version="latest.n")
        + " GROUP BY s.object_id, latest.n ORDER BY s.object_id", (revision_id,)).fetchall()
    for object_id, _, n in rows:
        if (object_id, n) not in texts:
            texts[object_id, n] = _version_text(conn, object_id, n)
    return [r for r in rows if not _stands(conn, texts[r[0], r[2]], revision_id, r[0], r[2], texts)]


def _carry(conn, t: str, record_id: uuid.UUID, main_id, proposal_id, merged_id, *, agent: str, at) -> None:
    """Открытые вопросы об основной версии не снимаются объединением (решение server-11): тот же вопрос (причина и
    details) переходит на объединённую ревизию, прежний пункт закрыт. source_changed ставится заново по источникам
    объединённой ревизии: она может цитировать прежнюю версию файла с любой стороны. Итоги сверки неизменённых
    источников переходят от родителей."""
    rows = conn.execute(
        f"SELECT id, reason, details, changeset_id FROM review_item WHERE {t}_revision_id = %s AND state = ANY(%s) "
        "AND reason NOT IN ('divergence', 'source_changed') ORDER BY created_at, id",
        (main_id, list(OPEN))).fetchall()
    for item_id, reason, details, changeset_id in rows:
        _close(conn, item_id, "obsolete", at)
        insert_item(conn, t, record_id, merged_id, reason, changeset_id=changeset_id,
                    details={**(details or {}), "carried_from": str(item_id)}, agent=agent, at=at)
    stale = _stale_sources(conn, t, merged_id)
    if stale:
        insert_item(conn, t, record_id, merged_id, "source_changed", changeset_id=None,
                    details=source_changed_details(stale), agent=agent, at=at)
    conn.execute(
        "UPDATE source m SET verdict = p.verdict, page = p.page, anchor = p.anchor, checked_at = p.checked_at "
        "FROM (SELECT DISTINCT ON (object_id, object_version, quote, selectors::text) object_id, object_version, "
        "quote, selectors, verdict, page, anchor, checked_at FROM source WHERE atom_revision_id = ANY(%s) "
        "AND verdict IS NOT NULL ORDER BY object_id, object_version, quote, selectors::text, checked_at DESC) p "
        "WHERE m.atom_revision_id = %s AND m.verdict IS NULL AND p.object_id = m.object_id "
        "AND p.object_version = m.object_version AND p.quote IS NOT DISTINCT FROM m.quote "
        "AND p.selectors::text IS NOT DISTINCT FROM m.selectors::text", ([main_id, proposal_id], merged_id))


def _take_divergent(conn, t: str, record_id: uuid.UUID, revision_id: uuid.UUID, *, agent: str, item: dict,
                    at: datetime, choices: dict | None = None, whole: bool = False,
                    shown: dict | None = None) -> None:
    """Принять расходящуюся правку или предложенную версию — объединить её с текущей основной версией, а не
    заменить.

    merge3(точка отсчёта ветки, текущая, правка): текущая — «своя» сторона сервера (ключ, происхождение, уверенность и
    видимость остаются её), правка — «облачная». shown — id показанных человеку текстов {main, proposal}: выбор мест
    и «Взять целиком» без них не принимаются, другие — 409 version_moved с новыми местами, ничего не записано
    (server-2). Прежний клиент (outcome без shown) объединяет, только если основная версия та, с которой пункт
    показан (details.current_revision_id), и спорных мест нет. Объединённый текст проходит ту же проверку, что любая
    правка (уровень 1 и виды кристалла); отказ ничего не меняет (server-5). Ревизия объединения пишется раньше
    решения: предложение не становится текущим даже на миг (server-13); её родители — [основная, предложение]
    (server-12), подпись — принявшего, кроме случая, когда текст равен предложению (server-6). Пункт закрывает
    вызывающий."""
    from .versions import merge as versions_merge

    proposal = conn.execute(f"SELECT payload, content_hash FROM {t}_revision WHERE id = %s",
                            (revision_id,)).fetchone()
    current = conn.execute(f"SELECT id, payload, n FROM {t}_current WHERE {t}_id = %s", (record_id,)).fetchone()
    exact = verbatim.overlay(conn, t, revision_id, proposal[0])
    if current is None:
        records.decide(conn, t, revision_id, True, agent=agent)
        return
    details = item.get("details") or {}
    own = verbatim.overlay(conn, t, current[0], current[1])
    base, exact = merge_sides(conn, t, record_id, details, own, exact)
    if shown is not None:
        moved = (str(shown.get("main")) != _wire(conn, t, current[0])
                 or str(shown.get("proposal")) != _wire(conn, t, revision_id))
    elif choices or whole:
        raise ReviewError("choices and whole name the texts that were shown: shown {main, proposal} is required",
                          code="invalid")
    elif details.get("current_revision_id"):
        moved = str(details["current_revision_id"]) != _wire(conn, t, current[0])
    elif isinstance(details.get("current_revision"), int):
        moved = details["current_revision"] != current[2]
    else:
        moved = False
    if moved:
        raise ReviewError("the main version changed after these texts were shown: look at the places again — "
                          "nothing is written", code="version_moved",
                          extra=_moved_extra(conn, t, record_id, revision_id, base, own, exact, current[0]))
    if whole:
        merged = versions_merge.take_whole(own, exact)
    else:
        try:
            # tags renamed in this crystal since the proposal's base are not a change of every line (versions part 3)
            renamed = _renamed(conn, record_id, item.get("details") or {})
            result = versions_merge.merge3(base, own, exact, choices=_clean_choices(choices) if choices else None,
                                           renames_own=renamed)
            # what was shown comes back: the digest of the places (this queue) or the result digest of the versions
            # preview (the text that will be written, decision 5 of the review of PR 259); choices need one of them
            digest = (shown or {}).get("digest")
            if (choices or digest is not None) and digest not in (result.digest, versions_merge.result_digest(
                    result.body, _wire(conn, t, current[0]), _wire(conn, t, revision_id))):
                raise versions_merge.MergeError("the versions changed since the places were shown",
                                                code="version_moved")
            if result.unused:
                raise versions_merge.MergeError(f"choices for no place: {', '.join(result.unused)}",
                                                code="unknown_choice")
        except versions_merge.MergeError as e:
            if e.code == "version_moved":
                raise ReviewError("the texts changed after the places were shown: look at them again — nothing is "
                                  "written", code="version_moved",
                                  extra=_moved_extra(conn, t, record_id, revision_id, base, own, exact,
                                                     current[0])) from e
            raise ReviewError(str(e), code="invalid") from e
        if not result.done:
            raise ReviewError(
                f"both changed the same place since the base ({len(result.places)}): choose in each place, or take "
                "the proposal whole — nothing is written", code="merge_places",
                extra={"places": versions_merge.places_json(result), "whole_removes": _removes(own, exact),
                       "base": base is not None, "digest": result.digest, "main": _wire(conn, t, current[0]),
                       "proposal": _wire(conn, t, revision_id)})
        merged = result.body
    merged.pop("ref", None)
    from . import private
    if private.marked_fields(merged):
        raise ReviewError("the merged text holds a <private> mark: it would go to every member — remove the private "
                          "part first; nothing is written", code="private_mark")
    from .check import validate
    issues = validate(conn, t, record_id, merged, agent=agent)
    if issues:
        raise ReviewError("the merged text does not pass the check: " + "; ".join(
            f"{i['code']}: {i['message']}" for i in issues[:3]) + " — nothing is written", code="merge_invalid",
            extra={"issues": issues})
    main_id = current[0]
    made = records.commit(
        conn, [records.Item(t, merged, record_id, checkpoint=True,
                            parents=[uuid.UUID(_wire(conn, t, main_id)), uuid.UUID(_wire(conn, t, revision_id))])],
        agent=agent, reason=f"merge: the version of revision {item['revision_id']} is merged with the main one")
    merged_id = made.revisions[0].revision_id
    records.decide(conn, t, revision_id, True, agent=agent)
    if made.revisions[0].content_hash == proposal[1]:
        credits.copy(conn, merged_id, revision_id)       # the text is the proposal's own: its writer signs it
    _carry(conn, t, record_id, main_id, revision_id, merged_id, agent=agent, at=at)


def reopen(conn, t: str, record_id: uuid.UUID, proposal_wire, *, agent: str, at: datetime,
           changeset_id: uuid.UUID, reason: str = "undo of an accept: the version waits again",
           question: str = "divergence") -> uuid.UUID | None:
    """Отмена принятия (records.revert ревизии объединения): предложение снова ждёт решения (server-3). Решённую
    ревизию не открыть заново, поэтому её точный текст пишется новой ждущей ревизией (подпись — автора предложения,
    родитель — она сама) с тем же вопросом (пакет пункта — прежний, автор в нём — он же); основная версия при этом уже
    возвращена к тексту до принятия. Отмена отказа (take_back) — то же, основная версия не меняется. Предложения нет —
    None. Вызывается в транзакции отмены, запись заблокирована.
    question — по какой причине спрошено: divergence, а у «Вернуть» ответа «Нового» (needs.undo) также edit и imported;
    так же снова ждёт и нерешённая правка, над которой встал прежний текст."""
    row = _by_wire(conn, t, record_id, proposal_wire)
    if row is None:
        return None
    asked = conn.execute(f"SELECT details, changeset_id FROM review_item WHERE {t}_revision_id = %s AND reason = %s "
                         "ORDER BY created_at DESC, id DESC LIMIT 1", (row[0], question)).fetchone()
    if asked is None:
        return None
    body = verbatim.overlay(conn, t, row[0], row[1])
    plan = records._Planned(records.Item(t, body, record_id, review_state="pending", checkpoint=True,
                                         parents=[uuid.UUID(_wire(conn, t, row[0]))]),
                            record_id, f"{records.PREFIX[t]}:{record_id}", new=False)
    records._prepare_body(conn, plan, {})
    made = records._write_revision(conn, plan, changeset_id, agent, reason, at)
    credits.copy(conn, made.revision_id, row[0])
    now = conn.execute(f"SELECT id, n FROM {t}_current WHERE {t}_id = %s", (record_id,)).fetchone()
    insert_item(conn, t, record_id, made.revision_id, question, changeset_id=asked[1] or changeset_id,
                details={**(asked[0] or {}), "current_revision_id": _wire(conn, t, now[0]),
                         "current_revision": now[1], "reopened_from": _wire(conn, t, row[0])}, agent=agent, at=at)
    return made.revision_id


def take_back(conn: psycopg.Connection, item_id: uuid.UUID | str, *, agent: str,
              now: datetime | None = None) -> uuid.UUID:
    """Отменить отказ («Не принимать»): предложение снова ждёт решения. Только человек. Решённую ревизию не открыть
    заново, поэтому её текст ждёт новой ревизией (reopen), и вопрос о нём — новый пункт: его id и возвращается, с ним
    отказ и отмена повторяются сколько угодно раз. Второе нажатие по тому же пункту находит уже открытый вопрос и
    ничего не пишет. Принятое отменяется пакетом (records.revert), отозванное автором не возвращается: closed. Автор уже
    прислал новое предложение с того же компьютера — оно и ждёт: stale."""
    _require_autocommit(conn)
    item_id = _id(item_id)
    if _kind(agent) != "human":
        raise ReviewError("only a person takes back a decision about a version", code="forbidden")
    now = _now(now)
    head = conn.execute(f"SELECT record_id FROM review_item ri WHERE id = %s AND {visible_item()}",
                        (item_id,)).fetchone()
    if head is None:
        raise ReviewError(f"no queue item {item_id}", code="not_found")
    record_id = head[0]
    with conn.transaction():
        records._ensure_agent(conn, agent)
        at = max(now, records._lock(conn, "atom", record_id))
        item = _row(conn.execute(f"{_ITEM} WHERE ri.id = %s", (item_id,)).fetchone())
        if item["reason"] != "divergence":
            raise ReviewError(f"the item {item_id} is not a proposed version", code="invalid")
        while True:                                  # the question that stands now: each undo asked it anew
            wire = _wire(conn, "atom", item["revision_id"])
            again = conn.execute(f"{_ITEM} WHERE ri.record_id = %s AND ri.reason = 'divergence' "
                                 "AND ri.details->>'reopened_from' = %s ORDER BY ri.created_at DESC, ri.id DESC "
                                 "LIMIT 1", (record_id, wire)).fetchone()
            if again is None:
                break
            item = _row(again)
        if item["state"] in OPEN:
            return item["id"]
        if item["state"] != "done" or _review_state(conn, "atom", item["revision_id"]) != "declined":
            raise _closed(conn, f"the item {item_id} was not declined ({item['state']})", item["id"], item["closed_at"])
        status = conn.execute("SELECT status FROM atom WHERE id = %s", (record_id,)).fetchone()[0]
        if status in CLOSING_STATUSES:
            raise ReviewError(f"a record with the status {status} asks no questions", code="stale")
        # one waiting version for a person and a computer: a newer one of the same line stands in place of this one
        details = item["details"] or {}
        if conn.execute(
                "SELECT 1 FROM review_item ri WHERE ri.record_id = %(record)s AND ri.reason = 'divergence' "
                "AND ri.state = ANY(%(open)s) AND ri.details->>'proposal' = 'true' "
                "AND ri.details->>'person' = %(person)s AND (ri.details->>'device' = %(device)s "
                "OR ri.details->>'installation' = %(installation)s) LIMIT 1",
                {"record": record_id, "open": list(OPEN), "person": details.get("person"),
                 "device": details.get("device"), "installation": details.get("installation")}).fetchone():
            raise ReviewError("the author has sent a newer version since: it waits instead", code="stale")
        reason = "undo of a decline: the version waits again"
        cs = records.new_changeset(conn, agent=agent, reason=reason, at=at)
        made = reopen(conn, "atom", record_id, wire, agent=agent, at=at, changeset_id=cs, reason=reason)
        return conn.execute("SELECT id FROM review_item WHERE atom_revision_id = %s AND reason = 'divergence'",
                            (made,)).fetchone()[0]


# --- предложения версий: отозвать своё ---

def withdraw(conn: psycopg.Connection, item_id: uuid.UUID | str, *, agent: str, person: uuid.UUID | str | None,
             admin: bool = False, now: datetime | None = None) -> dict:
    """Отозвать ждущее предложение версии (пункт divergence с details.proposal): автор — своё, администратор —
    любое; только человек. Пункт закрывается без решения (obsolete), ревизия остаётся точкой ветки (declined):
    её текст виден всем, как и прежде, — скрыть ветку нельзя, её копии уже на других компьютерах."""
    _require_autocommit(conn)
    item_id = _id(item_id)
    if _kind(agent) != "human":
        raise ReviewError("only a person withdraws a version", code="forbidden")
    now = _now(now)
    head = conn.execute(f"SELECT record_id FROM review_item ri WHERE id = %s AND {visible_item()}",
                        (item_id,)).fetchone()
    if head is None:
        raise ReviewError(f"no queue item {item_id}", code="not_found")
    with conn.transaction():
        records._ensure_agent(conn, agent)
        last = records._lock(conn, "atom", head[0])
        at = max(now, last)
        row = conn.execute(f"{_ITEM} WHERE ri.id = %s FOR UPDATE OF ri", (item_id,)).fetchone()
        item = _row(row)
        details = item["details"] or {}
        if item["reason"] != "divergence" or details.get("proposal") is not True:
            raise ReviewError(f"the item {item_id} is not a proposed version", code="invalid")
        if item["state"] not in OPEN:
            raise _closed(conn, f"the item {item_id} is already closed ({item['state']})", item_id,
                          item["closed_at"])
        if not admin and (person is None or details.get("person") != str(person)):
            raise ReviewError("a member withdraws only their own version; an administrator withdraws any",
                              code="forbidden")
        _close(conn, item_id, "obsolete", at)
        if _review_state(conn, "atom", item["revision_id"]) == "pending":
            records.decide(conn, "atom", item["revision_id"], False, agent=agent)
    return {"id": str(item_id), "revision_id": str(item["revision_id"]), "state": "withdrawn"}


# --- ручная постановка и список ---

def _record(conn, ref: str) -> tuple[str, uuid.UUID]:
    """ref (atm:/ent:<UUID> или ключ) → (вид, id); ошибки ссылки — ReviewError."""
    try:
        prefix = ref.split(":", 1)[0]
        if prefix not in records.TARGET:
            raise ReviewError(f"ref {ref!r}: a reference atm:… or ent:… is required", code="invalid")
        return records.resolve(conn, ref)
    except records.RecordError as e:
        raise _record_error(str(e), e) from e
    except AttributeError as e:
        raise ReviewError(f"ref {ref!r}: a string atm:… or ent:… is required", code="invalid") from e


def enqueue(conn: psycopg.Connection, ref: str, reason: str, *, agent: str, note: str | None = None,
            made: str | None = None) -> uuid.UUID:
    """Поставить пункт на текущую ревизию записи вручную (разд. 8.6): calibration или audit, только person:.
    Открытый пункт той же причины не дублируется — возвращается его id. Но пункт, который ждёт молча (его поставила
    программа), вопрос самого человека заменяет.

    made — пункт ставит программа, а не человек: copy — личная копия, own — своя версия. Он никого не спрашивает."""
    _require_autocommit(conn)
    if reason not in MANUAL_REASONS:
        raise ReviewError(f"only {', '.join(MANUAL_REASONS)} are enqueued by hand, not {reason!r}", code="invalid")
    if _kind(agent) != "human":
        raise ReviewError(f"only a person (person:) enqueues an item by hand, not {agent}", code="forbidden")
    target, record_id = _record(conn, ref)
    with conn.transaction():
        records._ensure_agent(conn, agent)
        last = records._lock(conn, target, record_id)
        at = max(datetime.now(timezone.utc), last)
        status = conn.execute(f"SELECT status FROM {target} WHERE id = %s", (record_id,)).fetchone()[0]
        if status in CLOSING_STATUSES:
            raise ReviewError(f"{ref}: a record with the status {status} is not enqueued", code="invalid")
        current = conn.execute(f"SELECT id FROM {target}_current WHERE {target}_id = %s", (record_id,)).fetchone()
        if current is None:
            raise ReviewError(f"{ref}: the record has no current revision", code="invalid")
        details = {**({"note": note} if note else {}), **({MADE: made} if made else {})}

        def put() -> dict | None:
            return insert_item(conn, target, record_id, current[0], reason, changeset_id=None, details=details,
                               agent=agent, at=at)
        item = put()
        if item is not None:
            return item["id"]
        there, waits = conn.execute(
            f"SELECT ri.id, ri.state = 'queued' AND {lane_sql(copies=True)} <> 'person' FROM review_item ri "
            f"WHERE ri.{target}_revision_id = %s AND ri.reason = %s AND ri.state = ANY(%s)",
            (current[0], reason, list(OPEN))).fetchone()
        if made is not None or not waits:
            return there
        _close(conn, there, "obsolete", at)
        return put()["id"]


def _record_id(conn, record) -> uuid.UUID:
    """id записи для фильтра items: ссылка atm:/ent: (UUID или ключ) или UUID; ключ без приставки — подсказка."""
    if isinstance(record, str) and ":" in record:
        return _record(conn, record)[1]
    try:
        return records.as_uuid(record, "record")
    except records.RecordError as e:
        raise ReviewError(f"items: record {record!r} — a reference atm:… or ent:… is required (a UUID or a key, for "
                          "example "
                          f"atm:{record}) or the UUID of a record", code="invalid") from e


def item(conn: psycopg.Connection, item_id: uuid.UUID | str) -> dict:
    """Один пункт очереди — в форме строки items (и с revision_id: ревизия, о которой спрашивают); экран пункта
    берёт его отсюда. Нет такого пункта — ReviewError not_found, неверный id — invalid."""
    item_id = _id(item_id)
    row = conn.execute(f"{_ITEM} WHERE ri.id = %s AND {visible_item()}", (item_id,)).fetchone()
    if row is None:
        raise ReviewError(f"no queue item {item_id}", code="not_found")
    return _row(row)


def items(conn: psycopg.Connection, *, state: str | None = None, reason: str | None = None,
          record: str | uuid.UUID | None = None, limit: int = 100) -> list[dict]:
    """Пункты очереди для интерфейсов — по времени постановки; record — ref (atm:/ent:<UUID или ключ>) или UUID
    записи. Неизвестные state и reason, limit меньше 1, неверная ссылка — ReviewError."""
    if state is not None and state not in STATES:
        raise ReviewError(f"items: state {state!r} — allowed are {', '.join(STATES)}", code="invalid")
    if reason is not None and reason not in REASONS:
        raise ReviewError(f"items: reason {reason!r} — allowed are {', '.join(REASONS)}", code="invalid")
    if isinstance(limit, bool) or not isinstance(limit, int) or limit < 1:
        raise ReviewError(f"items: limit {limit!r} — an integer from 1 is required", code="invalid")
    where, params = [visible_item()], {"limit": limit}
    if state is not None:
        where.append("ri.state = %(state)s")
        params["state"] = state
    if reason is not None:
        where.append("ri.reason = %(reason)s")
        params["reason"] = reason
    if record is not None:
        where.append("ri.record_id = %(record)s")
        params["record"] = _record_id(conn, record)
    sql = f"{_ITEM}{' WHERE ' + ' AND '.join(where) if where else ''} ORDER BY ri.created_at, ri.id LIMIT %(limit)s"
    return [_row(r) for r in conn.execute(sql, params).fetchall()]


# --- метрики (разд. 8.7) ---

STATUSES = ("draft", "needs_review", "auto_verified", "verified", "rejected", "deprecated", "superseded")
VERDICTS = ("ok", "moved", "fuzzy", "by_locator", "unresolved", "not_found", "no_file", "no_text", "external", "error")


def stats(conn: psycopg.Connection, *, days: int = 7, now: datetime | None = None) -> dict:
    """Метрики очереди и проверки (разд. 8.7) одним словарём, который сериализуется в JSON.

    Окно days считается назад от now и относится только к done и changesets (closed_at и created_at в (now-days, now]);
    verifier — проверяющая модель: last_at — её последнее решение (не позже now), decided — решений за окно;
    остальные разделы — на now, audit — за всё время. error_codes считает замечания violation (а не пакеты):
    пакет с двумя одинаковыми замечаниями даёт 2.
    queue: claimed — аренда действует, expired — истекла (claimed_until < now), эти два числа не пересекаются.
    Пустые разделы — нули и None (нет данных для времени или возраста), а не пропуски: так проще читать."""
    now = _now(now)
    since = now - timedelta(days=days)
    q = conn.execute(
        "SELECT reason, count(*) FILTER (WHERE state = 'queued'), "
        "count(*) FILTER (WHERE state = 'claimed' AND claimed_until >= %(now)s), "
        "count(*) FILTER (WHERE state = 'claimed' AND claimed_until < %(now)s), "
        "extract(epoch FROM %(now)s - min(created_at) FILTER (WHERE state = 'queued'))::float8 "
        f"FROM review_item ri WHERE {visible_item()} AND state = ANY(%(open)s) GROUP BY reason", {"now": now, "open": list(OPEN)}).fetchall()
    queue = {r: {"queued": 0, "claimed": 0, "expired": 0, "oldest_queued_age_s": None} for r in REASONS}
    for reason, queued, claimed, expired, age in q:
        queue[reason] = {"queued": queued, "claimed": claimed, "expired": expired, "oldest_queued_age_s": age}

    done = {r: {"count": 0, "median_s": None} for r in REASONS}
    for reason, n, median in conn.execute(
            "SELECT reason, count(*), percentile_cont(0.5) WITHIN GROUP "
            "(ORDER BY extract(epoch FROM closed_at - created_at))::float8 FROM review_item ri "
            f"WHERE {visible_item()} AND state = 'done' AND closed_at > %s AND closed_at <= %s GROUP BY reason", (since, now)):
        done[reason] = {"count": n, "median_s": median}
    obsolete = conn.execute(f"SELECT count(*) FROM review_item ri WHERE {visible_item()} AND state = 'obsolete' "
                            "AND closed_at > %s AND closed_at <= %s", (since, now)).fetchone()[0]

    # A rejected package has no committed revision proving that it belongs to a delegated selection.
    package = "TRUE" if visibility.current() is None else (
        "EXISTS (SELECT 1 FROM atom_revision ar WHERE ar.changeset_id=c.id) AND NOT EXISTS "
        "(SELECT 1 FROM atom_revision ar WHERE ar.changeset_id=c.id AND NOT "
        f"({visibility.record_sql('ar.atom_id')} AND {access.revision_sql('ar.id')})) AND NOT EXISTS "
        f"(SELECT 1 FROM link l WHERE l.changeset_id=c.id AND NOT {visibility.edge_sql('l.src_atom','l.dst_atom')})")
    states = dict(conn.execute(f"SELECT state, count(*) FROM changeset c WHERE {package} AND created_at > %s AND created_at <= %s "
                               "GROUP BY state", (since, now)).fetchall())
    codes = conn.execute(
        "SELECT i->>'code', count(*) FROM changeset c, jsonb_array_elements(c.check_report->'issues') i "
        f"WHERE {package} AND c.state = 'rejected' AND c.created_at > %s AND c.created_at <= %s AND i->>'severity' = 'violation' "
        "GROUP BY 1 ORDER BY 2 DESC, 1", (since, now)).fetchall()

    counts = dict(conn.execute(f"SELECT status, count(*) FROM atom a WHERE {visibility.sql('a')} GROUP BY status").fetchall())
    records_by = {"atoms": {s: counts.get(s, 0) for s in STATUSES}}

    # a file not here counts twice (lit-30b): no_file without a witness of a check, no_file_witnessed with one
    verdicts = dict(conn.execute(
        "SELECT CASE WHEN coalesce(s.verdict, was.verdict) = 'no_file' AND EXISTS (SELECT 1 FROM source_witness w "
        "JOIN atom_revision r ON r.id = s.atom_revision_id WHERE w.revision_wire = coalesce(r.origin, r.id) "
        f"AND w.position = s.position AND {witness.counted('w')}) "
        "THEN 'no_file_witnessed' ELSE coalesce(s.verdict, was.verdict, 'unchecked') END, count(*) "
        f"FROM source s {QUOTE_JOIN}"
        f"WHERE s.atom_revision_id IN (SELECT id FROM atom_current ac WHERE {visibility.record_sql('ac.atom_id')}) "
        "GROUP BY 1").fetchall())

    # автор пакета: у пунктов, поставленных вручную, нет пакета — берём пакет самой ревизии
    audit = {a: {"decided": n, "refuted": r} for a, n, r in conn.execute(
        "SELECT cs.agent, count(*), count(*) FILTER (WHERE v.outcome = 'refuted') "
        "FROM verification v JOIN review_item ri ON ri.id = v.review_item_id "
        "LEFT JOIN atom_revision ar ON ar.id = ri.atom_revision_id "
        "JOIN changeset cs ON cs.id = coalesce(ri.changeset_id, ar.changeset_id) "
        f"WHERE {visible_item()} AND ri.reason = 'audit' GROUP BY cs.agent ORDER BY cs.agent")}

    # проверяющая модель: когда решала последний раз и сколько решила за окно
    last, decided = conn.execute(
        "SELECT max(created_at), count(*) FILTER (WHERE created_at > %s AND created_at <= %s) "
        "FROM verification v WHERE method = 'llm_judge' AND created_at <= %s "
        f"AND EXISTS (SELECT 1 FROM review_item ri WHERE ri.id=v.review_item_id AND {visible_item()})",
        (since, now, now)).fetchone()

    return {
        "now": now.isoformat(), "days": days,
        "queue": queue,
        "verifier": {"last_at": last.isoformat() if last else None, "decided": decided},
        "done": {"by_reason": done, "obsolete": obsolete},
        "changesets": {"approved": states.get("approved", 0), "rejected": states.get("rejected", 0),
                       "error_codes": {code: n for code, n in codes}},
        "records": records_by,
        "sources": {v: verdicts.get(v, 0) for v in (*VERDICTS, "no_file_witnessed", "unchecked")},
        "audit": audit,
    }
