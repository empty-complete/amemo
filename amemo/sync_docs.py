"""Сервер команды: журнал изменений и документы формата amem.sync/1 (план 2026-12-14-amemo-crystal-sync,
разделы (a) и (b)).

Журнал sync_log пишут отложенные триггеры миграции 0036 при фиксации, под блокировкой SYNC_LOCK: номер, меньший
уже видимого, принадлежит зафиксированной и видимой или откаченной транзакции. read_log читает строки «после N»
одним снимком (REPEATABLE READ); порция может разрезать транзакцию сервера — её документы замкнуты сами.

changes строит по строкам журнала документы из текущего состояния сервера — в том же снимке. Порция замкнута:
всё, на что ссылаются её документы (записи ревизий, пакеты, люди, объекты источников, ревизии пунктов), в ней
есть, даже если их строки журнала были раньше. В порцию попадают только записи командного кристалла (основной
кристалл сервера); связь, конец которой вне него, не отдаётся.

push (задача 6) — новые записи и связи участника: check.submit от имени владельца токена с id участника.
"""
from __future__ import annotations

import json
import logging
import uuid
from dataclasses import dataclass

from . import authorship, cards, copies, limits
from .catalyst import credits
from .legacy_entities import QUOTE_JOIN, QUOTE_STATE

import psycopg

FORMAT = "amem.sync/1"
# возможности сервера сверх amem.sync/1 — необязательное поле features в GET /sync/state (спецификация версий записи):
# новый клиент без нужной возможности не отправляет и говорит «обновите сервер», старый клиент поле не читает
# merge — принять значит объединить, выбор мест и «Взять целиком» несут id показанных текстов (shown); без неё новый
# клиент не пересылает принятие: прежний сервер заменил бы основную версию предложением целиком
# name — PUT /api/v1/team/me и имя этого человека в состоянии («Доступ», «Имя»)
# live — канал «сейчас» GET/POST /api/v1/live и GET /api/v1/live/editing («Сейчас», «Канал»); поле together у ревизии
# together — один текст двоих: room.* в POST /api/v1/live и together {room, version} у предложения POST /submit
# («Общий текст», «Запись общего текста»); объявлена последней, когда запись общего текста работает целиком
# cards — тела карточек документов (bib, bib_en, bib_by) и поле checked у карточки в push (литература 10.5);
# keys — GET и PUT /sync/keys, поле keys у документа person, key_sets и keys_mark в состоянии (net-6)
# people — визитки: GET и PUT /people/cards, DELETE /people/cards/me, номер people в состоянии (net-12)
FEATURES = ("propose", "withdraw", "branches", "merge", "name", "agent_token", "pass_on", "keys",
            "same", "about", "neighbours", "cards", "signatures", "live", "together", "people", "ask",
            "files_optional", "join_key", "together_alone", "reopen", "batch_text_links", "card_home", "catalyst")
# batch_text_links — POST /submit resolves [[@name|words]] alongside @name in about
# card_home — a card edit from a copy keeps the fields a card never sends (cards.filled: abstract, note, a closed
# address, …) unless home_removed of the proposal or of the pushed record names them (literature 10.3); a client that
# named it also gets the signatures of a revision whose text here holds such fields (they sign the wire form)
# catalyst — Catalyst of a member (model:keeper.anna) changes a word or the kind of a record and leaves its basis
# «author» as it was, a new kind keeps the author of the text, and he takes back the links he made. A client leaves the
# texts and the old links to a person where a server does not name it (0.1.0a19)
# reopen — a decision «do not accept» about a proposed version is taken back: answer reopen of
# POST /records/{ref}/versions/proposals/{id}, the version waits again
# together_alone — a shared text saved alone names the room version it was taken from (room, room_version): the server
# writes the frozen text and merges the revision into the room from that version (read-8 live-witness-2)
# files_optional — a file version without bytes ({n, digest, size, pages, stored: false}) in push, pages and stored of
# a version in the changes to a client that named it, 404 not_sent for its bytes (literature 10.5, 10.7; lit-29)
# join_key — вход по ключу: POST /join {proof} без кода, POST /team/admit, held в /team/settings (net-10)
# ask — заявки на доступ: POST /asks, /asks/look, /asks/withdraw без входа, GET и POST /team/asks (net-14)
# signatures — подпись текста у записи push и у предложения /submit, signatures документа ревизии (net-11)
# знак «стоп» (литература 10.5): клиенту, который не назвал умения, нужного кристаллу (sync_need), состояние и порция
# отвечают этим форматом — клиент 0.1.0a18 говорит «обновите amemo» и ждёт; клиенту a19 — всегда FORMAT
STOP_FORMAT = "amem.sync/2"
NEEDS = ("cards", "files_optional")      # умения из sync_need, которые сервер умеет требовать сам
SYNC_LOCK = 0x616D656D00000007          # ключ pg_advisory_xact_lock журнала: «amemo» + 7 (0036_crystal_sync.sql)
LIMIT_DEFAULT, LIMIT_MAX = 500, 1000   # строк журнала в порции
LOG_TAIL = 50                           # строк журналов статуса и папок в документе записи
REPORT_MAX = 256 * 1024                 # отчёт проверки пакета больше — null
ORDER = ("person", "changeset", "object", "folder", "record", "revision", "link", "review")


class SyncError(ValueError):
    """Ошибка обмена для службы: code — cursor_unknown (409), bad_request (400), not_team (404), conflict (409)."""

    def __init__(self, message: str, *, code: str, status: int = 400):
        super().__init__(message)
        self.code = code
        self.status = status


@dataclass
class LogRow:
    seq: int
    tx: str
    mark: uuid.UUID
    kind: str
    ref: uuid.UUID


def team_crystal(conn: psycopg.Connection) -> uuid.UUID:
    """Командный кристалл сервера — основной кристалл базы (team.crystal)."""
    from . import crystals

    main = crystals.main_id(conn)
    if main is None:
        raise SyncError("the base has no id yet", code="not_team", status=404)
    return main


def _rows(conn, sql: str, params) -> list[LogRow]:
    return [LogRow(r[0], str(r[1]), r[2], r[3], r[4]) for r in conn.execute(sql, params).fetchall()]


def read_log(conn: psycopg.Connection, after: int, limit: int = LIMIT_DEFAULT) -> tuple[list[LogRow], bool]:
    """Строки журнала с номером больше after по порядку, не больше limit. Вызывать в транзакции со снимком (changes).
    Вернуть строки и more."""
    rows = _rows(conn, "SELECT seq, tx, mark, kind, ref FROM sync_log WHERE seq > %s ORDER BY seq LIMIT %s",
                 (after, limit))
    # транзакция сервера может разойтись по порциям: документы порции замкнуты сами (build), а предел порции задаёт
    # клиент — иначе одна большая транзакция (импорт) дала бы порцию, которую не примет ни один участник
    end = rows[-1].seq if rows else after
    more = conn.execute("SELECT EXISTS (SELECT 1 FROM sync_log WHERE seq > %s)", (end,)).fetchone()[0]
    return rows, more


def last(conn: psycopg.Connection) -> tuple[int, uuid.UUID | None]:
    row = conn.execute("SELECT seq, mark FROM sync_log ORDER BY seq DESC LIMIT 1").fetchone()
    return (row[0], row[1]) if row else (0, None)


def client_features(value) -> frozenset[str]:
    """Умения клиента: параметр features (через запятую) или список в теле push; клиент a18 не называет ничего."""
    if isinstance(value, str):
        value = value.split(",")
    if not isinstance(value, (list, tuple)):
        return frozenset()
    return frozenset(v.strip() for v in value if isinstance(v, str) and v.strip())


def missing_needs(conn: psycopg.Connection, crystal: uuid.UUID, features) -> list[str]:
    """Умения, которые кристалл требует (sync_need) и которых клиент не назвал; база до 0071 не требует ничего."""
    if conn.execute("SELECT to_regclass('sync_need')").fetchone()[0] is None:
        return []
    named = client_features(features)
    return [r[0] for r in conn.execute("SELECT need FROM sync_need WHERE crystal = %s ORDER BY need", (crystal,))
            if r[0] not in named]


def _stop(missing: list[str]) -> dict:
    return {"format": STOP_FORMAT, "needs": missing}


def require_need(conn: psycopg.Connection, crystal: uuid.UUID, need: str) -> None:
    """Первая отправка, которая приносит карточку, пишет строку sync_need в своей транзакции (литература 10.5)."""
    conn.execute("INSERT INTO sync_need (crystal, need) VALUES (%s, %s) ON CONFLICT DO NOTHING", (crystal, need))


def state(conn: psycopg.Connection, role: str | None, name: str | None = None, features=None, *,
          person=None) -> dict:
    """GET /sync/state. features — умения клиента (литература 10.5): не названо нужного кристаллу — знак «стоп»."""
    seq, mark = last(conn)
    crystal = team_crystal(conn)
    missing = missing_needs(conn, crystal, features)
    if missing:
        return _stop(missing)
    # kinds — необязательное поле amem.sync/1 (план 2026-12-14-amemo-team-work, решение c): разрешённые и личные виды
    # командного кристалла. Прежний клиент его не читает и работает как раньше; формат не меняется
    from . import team_kinds
    from .ontology import exchange
    return {"ontology": exchange.package(conn, crystal), "format": FORMAT, "base": str(crystal), "crystal": str(crystal), "last": seq,
            "mark": str(mark) if mark else None, "role": role, "name": name,
            "kinds": team_kinds.as_state(conn, crystal), "features": list(FEATURES), **_team_state(conn, role),
            **_keys_state(conn, crystal, role, person), **_about_state(conn), **_people_state(conn)}


def _people_state(conn: psycopg.Connection) -> dict:
    """Номер people: последнее значение people_seq — клиент читает список, только когда он больше прочитанного."""
    from . import people_net
    return people_net.server_state(conn)


def _keys_state(conn: psycopg.Connection, crystal, role: str | None, person) -> dict:
    """key_sets (наборы подписи, которыми клиент может подписывать), keys_mark этого человека; администратору —
    team.ids (сколько id ждут его). Сервер без таблиц 0061 — ничего: клиент тогда ключей не шлёт."""
    from . import keys, person_keys
    if conn.execute("SELECT to_regclass('person_key')").fetchone()[0] is None:
        return {}
    out: dict = {"key_sets": [keys.SET]}
    if person is not None:
        out["keys_mark"] = person_keys.server_mark(conn, person, crystal)
    if role == "admin":
        out["team_ids"] = person_keys.waiting_count(conn, crystal)
    return out


def _team_state(conn: psycopg.Connection, role: str | None) -> dict:
    """«Кто приглашает» в состоянии: pass_on всем; администратору — team.joined, номер последней строки журнала
    «вошёл по приглашению не-администратора», и имя вошедшего (точка «Новый участник»), и team.asks — сколько
    заявок ждут ответа (точка «Заявки: N»)."""
    from . import team
    if not team.initialised(conn):
        return {}
    out: dict = {"pass_on": team.pass_on(conn)}
    if role == "admin":
        out["team"] = team.joined(conn)
        if conn.execute("SELECT to_regclass('access_ask')").fetchone()[0] is not None:
            from . import asks
            out["team"]["asks"] = asks.waiting_count(conn)       # net-14: the point «Заявки: N»
    return out


class ServerTooOld(SyncError):
    """Сервер не умеет нужного (нет возможности в features его GET /sync/state): действие не выполняется, и человек
    видит одну понятную строку — обновить сервер."""


def require_feature(state: dict, feature: str) -> None:
    """Новый клиент со старым сервером: возможность feature должна быть в features состояния сервера, иначе отказ
    server_too_old (409) — версия не уходит туда, где сервер её не поймёт или сделает основной молча."""
    if feature not in (state.get("features") or []):
        raise ServerTooOld(f"the server of this cloud crystal is older and cannot take this ({feature}): ask its "
                           "administrator to update amemo there", code="server_too_old", status=409)


def changes(conn: psycopg.Connection, *, after: int = 0, mark: str | None = None,
            limit: int = LIMIT_DEFAULT, features=None) -> dict:
    """Порция amem.sync/1 после отметки after (mark — отпечаток строки after). Одним снимком: журнал и документы
    согласованы. Строки after нет или отпечаток другой — SyncError cursor_unknown (журнал не тот: сервер
    восстановлен из копии или пересоздан)."""
    if not isinstance(after, int) or isinstance(after, bool) or after < 0:
        raise SyncError("after: a whole number from 0 is required", code="bad_request")
    if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= LIMIT_MAX:
        raise SyncError(f"limit: from 1 to {LIMIT_MAX}", code="bad_request")
    with conn.transaction():
        conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        crystal = team_crystal(conn)
        missing = missing_needs(conn, crystal, features)
        if missing:
            return _stop(missing)
        if after > 0:
            row = conn.execute("SELECT mark FROM sync_log WHERE seq = %s", (after,)).fetchone()
            if row is None or str(row[0]) != str(mark or ""):
                raise SyncError(f"the change log of this server has no position {after} with this mark: the server "
                                "was restored from a backup or rebuilt — connect the crystal again",
                                code="cursor_unknown", status=409)
        rows, more = read_log(conn, after, limit)
        refs: dict[str, set[uuid.UUID]] = {}
        for r in rows:
            refs.setdefault(r.kind, set()).add(r.ref)
        from .ontology import exchange
        ontology = exchange.package(conn, crystal)
        documents = build(conn, crystal, refs, client_features(features))
        # last — optional: where the journal ends in this snapshot, so a client shows how far its first read is
        journal_end = last(conn)[0]
    end = rows[-1] if rows else None
    return {"format": FORMAT, "base": str(crystal), "crystal": str(crystal), "after": after,
            "next": end.seq if end else after, "mark": str(end.mark) if end else mark, "more": more,
            "documents": documents, "ontology": ontology, "last": journal_end}


# --- документы ---

def _iso(value):
    return value.isoformat() if value is not None else None


def _s(value):
    return str(value) if value is not None else None


def _ids(values) -> list[uuid.UUID]:
    return sorted({v for v in values if v is not None})


def _attached(payload: dict) -> set[uuid.UUID]:
    """The files a revision names as attachments (pictures of a note)."""
    return {uuid.UUID(a["object"][4:]) for a in payload.get("attachments") or []
            if isinstance(a, dict) and isinstance(a.get("object"), str) and a["object"].startswith("obj:")}


def build(conn: psycopg.Connection, crystal: uuid.UUID, refs: dict[str, set], features=frozenset()) -> list[dict]:
    """Документы для указателей журнала refs (вид → id) с замыканием ссылок, в порядке ORDER."""
    atoms: set[uuid.UUID] = set(refs.get("atom", ()))
    revisions: set[uuid.UUID] = set(refs.get("revision", ()))
    # ревизии пунктов и связи — сначала найти, чтобы знать их записи
    reviews = _review_rows(conn, _ids(refs.get("review", ())))
    revisions |= {r["revision"] for r in reviews}
    rev_rows = _revision_rows(conn, _ids(revisions))
    atoms |= {r["record"] for r in rev_rows}
    links = _link_rows(conn, _ids(refs.get("link", ())))
    for link in links:
        atoms |= {link["src"], link["dst"]}
    inside = {r[0] for r in conn.execute("SELECT id FROM atom WHERE id = ANY(%s) AND crystal = %s",
                                         (_ids(atoms), crystal)).fetchall()}
    rev_rows = [r for r in rev_rows if r["record"] in inside]
    kept_revisions = {r["id"] for r in rev_rows}
    witness_people: set = set()
    if "files_optional" in features:                 # witnesses of a revision go only to a client that named it
        from . import witness
        given = witness.of_revisions(conn, kept_revisions)
        for r in rev_rows:
            if r["id"] in given:
                r["witnesses"] = given[r["id"]]
        witness_people = witness.people(conn, kept_revisions)
    if "card_home" not in features:
        # a signature covers the wire form of a card: an older copy checks it over the whole stored text and would
        # mark a right one «Автор не подтверждён»
        for r in rev_rows:
            if "signatures" in r and cards.home(r["payload"]):
                del r["signatures"]
    reviews = [r for r in reviews if r["revision"] in kept_revisions]
    links = [link for link in links if link["src"] in inside and link["dst"] in inside]
    records = _record_rows(conn, _ids(inside))
    # a file belongs to the crystal when a revision of its records names it as a source or as an attachment: the
    # picture of a note has no source, and without its document a member's copy sets the whole text aside
    objects_ = {r[0] for r in conn.execute(
        "SELECT o.id FROM unnest(%s::uuid[]) AS o(id) WHERE EXISTS (SELECT 1 FROM source s JOIN atom_revision r "
        "ON r.id = s.atom_revision_id JOIN atom a ON a.id = r.atom_id WHERE s.object_id = o.id AND a.crystal = %s) "
        "OR EXISTS (SELECT 1 FROM atom_revision r JOIN atom a ON a.id = r.atom_id WHERE a.crystal = %s AND "
        "r.payload->'attachments' @> jsonb_build_array(jsonb_build_object('object', 'obj:' || o.id::text)))",
        (_ids(refs.get("object", ())), crystal, crystal)).fetchall()}
    for r in rev_rows:
        objects_ |= {uuid.UUID(s["object_id"]) for s in r["sources"]} | _attached(r["payload"])
    changesets = {r["changeset"] for r in rev_rows} | {r["changeset"] for r in links} \
        | {r["retired_by"] for r in links} | {r["changeset"] for r in reviews}
    cs_rows = _changeset_rows(conn, _ids(changesets))
    agents = {c["agent"] for c in cs_rows} | {r["reviewed_by"] for r in rev_rows} | {x["agent"] for x in links}
    for rec in records:
        agents |= {s["agent"] for s in rec["status_log"]} | {s["agent"] for s in rec["folder_log"]}
    for r in reviews:
        agents |= {r["created_by"], r["claimed_by"]} | ({r["verification"]["agent"]} if r["verification"] else set())
    # люди — только те, на кого ссылаются документы порции (авторы пакетов, агенты журналов и пунктов): не все,
    # кого знает сервер
    people = {c["person"] for c in cs_rows} | witness_people
    # строка журнала о человеке без других изменений (ключи, имя) доходит сама: люди и из refs["person"], у кого в
    # кристалле есть пакет
    named = _ids(refs.get("person", ()))
    if named:
        people |= {r[0] for r in conn.execute(
            "SELECT DISTINCT c.person FROM changeset c WHERE c.person = ANY(%s) AND EXISTS (SELECT 1 FROM "
            "atom_revision r JOIN atom a ON a.id = r.atom_id WHERE r.changeset_id = c.id AND a.crystal = %s)",
            (named, crystal)).fetchall()}
    person_rows = _person_rows(conn, _ids(people), sorted(a for a in agents if a and a.startswith("person:")),
                               crystal=crystal, journal=set(named))
    folders = sorted({rec["folder"] for rec in records if rec["folder"]})
    _scrub_candidates(conn, crystal, [c.get("check_report") for c in cs_rows] + [r.get("details") for r in reviews])
    docs = (person_rows + cs_rows + _object_rows(conn, _ids(objects_), features, crystal)
            + _folder_rows(conn, folders) + records + rev_rows + links + reviews)
    for d in docs:
        for key, value in list(d.items()):
            if isinstance(value, uuid.UUID):
                d[key] = str(value)
    rank = {t: i for i, t in enumerate(ORDER)}
    return sorted(docs, key=lambda d: rank[d["type"]])


_ANY_REF = __import__("re").compile(r"\b(?:atm|ent):([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-"
                                   r"[0-9a-fA-F]{12})\b")
OTHER = "a record of another crystal"


def _scrub_candidates(conn, crystal: uuid.UUID, blobs: list) -> None:
    """Отчёты проверки и пункты очереди для участников — без записей других кристаллов сервера: кандидаты уровней
    3–4 (дубли, противоречия) только из командного кристалла, а в любой строке (тексты замечаний, details) ссылка
    atm:/ent: на запись другого кристалла заменяется словами «a record of another crystal». Меняет blobs на месте."""
    found: list[list] = []
    texts: list[tuple] = []                  # (контейнер, ключ) строк со ссылками

    def walk(node):
        if isinstance(node, dict):
            for key, value in node.items():
                if key == "candidates" and isinstance(value, list):
                    found.append(value)
                if isinstance(value, str) and _ANY_REF.search(value):
                    texts.append((node, key))
                else:
                    walk(value)
        elif isinstance(node, list):
            for i, value in enumerate(node):
                if isinstance(value, str) and _ANY_REF.search(value):
                    texts.append((node, i))
                else:
                    walk(value)

    for blob in blobs:
        walk(blob)
    refs = {c.get("ref", "")[4:] for lst in found for c in lst if isinstance(c, dict) and isinstance(c.get("ref"), str)
            and c["ref"].startswith(("atm:", "ent:"))}
    for holder, key in texts:
        refs |= {m.group(1) for m in _ANY_REF.finditer(holder[key])}
    ids = []
    for r in refs:
        try:
            ids.append(uuid.UUID(r))
        except ValueError:
            continue
    inside = {str(r[0]) for r in conn.execute("SELECT id FROM atom WHERE id = ANY(%s) AND crystal = %s",
                                              (ids, crystal)).fetchall()}
    for lst in found:
        lst[:] = [c for c in lst if isinstance(c, dict) and isinstance(c.get("ref"), str)
                  and c["ref"][:4] in ("atm:", "ent:") and c["ref"][4:].lower() in inside]
    for holder, key in texts:
        holder[key] = _ANY_REF.sub(lambda m: m.group(0) if m.group(1).lower() in inside else OTHER, holder[key])


def _person_rows(conn, uids: list, agents: list[str], *, crystal=None, journal: set | None = None) -> list[dict]:
    rows = conn.execute("SELECT uid, name, agent FROM person WHERE uid = ANY(%s) OR agent = ANY(%s) ORDER BY uid",
                        (uids, agents)).fetchall()
    docs = [{"type": "person", "uid": r[0], "name": r[1], "agent": r[2]} for r in rows]
    # поле keys едет, только когда строка журнала — сам человек: документы людей при записях остаются прежними
    if journal and crystal is not None and conn.execute("SELECT to_regclass('person_key')").fetchone()[0]:
        from . import person_keys
        for d in docs:
            if d["uid"] in journal:
                field = person_keys.person_doc_keys(conn, d["uid"], crystal)
                if field is not None:
                    d["keys"] = field
    return docs


def _changeset_rows(conn, ids: list) -> list[dict]:
    """Packages of a page. What Catalyst did at the words of a note (authorship.REQUEST_REPORT) is told to nobody else:
    folders and names of its owner. For a member it is an ordinary version of his."""
    rows = conn.execute("SELECT id, agent, person, reason, state, created_at, "
                        f"CASE WHEN NOT {authorship.requested_sql('changeset')} THEN check_report END, "
                        "octet_length(check_report::text) FROM changeset WHERE id = ANY(%s) ORDER BY id",
                        (ids,)).fetchall()
    return [{"type": "changeset", "id": r[0], "agent": r[1], "person": r[2], "reason": r[3], "state": r[4],
             "created_at": _iso(r[5]), "check_report": r[6] if (r[7] or 0) <= REPORT_MAX else None} for r in rows]


def stored(conn, crystal, digest: str) -> bool:
    """The server holds the bytes of this file (lit-29): no row of sync_file says they were never sent or taken
    back. A file of a base before 0072 has no row: its bytes came with it."""
    if conn.execute("SELECT to_regclass('sync_file')").fetchone()[0] is None:
        return True
    return conn.execute("SELECT 1 FROM sync_file WHERE crystal = %s AND digest = %s AND (sent_by IS NULL OR "
                        "removed_at IS NOT NULL)", (crystal, digest)).fetchone() is None


def _object_rows(conn, ids: list, features=frozenset(), crystal=None) -> list[dict]:
    """Objects of a page; to a client that named files_optional each file version also says how many pages it has
    and whether the server holds its bytes (stored). A client a18 gets neither (literature 10.5, П10.26)."""
    rows = conn.execute("SELECT id, kind, original_name, media_type, format_puid, url, retrieved_at, created_at "
                        "FROM object WHERE id = ANY(%s) ORDER BY id", (ids,)).fetchall()
    versions: dict = {}
    optional = "files_optional" in features
    for v in conn.execute("SELECT v.object_id, v.n, v.digest, v.size, v.recorded_at, f.pages, "
                          "(sf.digest IS NULL OR (sf.sent_by IS NOT NULL AND sf.removed_at IS NULL)) "
                          "FROM object_version v LEFT JOIN object_facts f ON f.digest = v.digest "
                          "LEFT JOIN sync_file sf ON sf.crystal = %s AND sf.digest = v.digest "
                          "WHERE v.object_id = ANY(%s) ORDER BY v.object_id, v.n", (crystal, ids)).fetchall():
        version = {"n": v[1], "digest": v[2], "size": v[3], "recorded_at": _iso(v[4])}
        if optional and v[2]:
            version |= {"pages": v[5], "stored": bool(v[6])}
        versions.setdefault(v[0], []).append(version)
    return [{"type": "object", "id": r[0], "kind": r[1], "original_name": r[2], "media_type": r[3],
             "format_puid": r[4], "url": r[5], "retrieved_at": _iso(r[6]), "created_at": _iso(r[7]),
             "versions": versions.get(r[0], [])} for r in rows]


def _folder_rows(conn, paths: list[str]) -> list[dict]:
    rows = conn.execute("SELECT path, created_at FROM folder WHERE path = ANY(%s) ORDER BY path", (paths,)).fetchall()
    return [{"type": "folder", "path": r[0], "created_at": _iso(r[1])} for r in rows]


def _about_state(conn) -> dict:
    """«about»: 16 characters of the hash of the crystal page (net-8); changed — the client reads the page again."""
    from . import about
    found = about.state_hash(conn)
    return {"about": found} if found else {}


def _record_rows(conn, ids: list) -> list[dict]:
    rows = conn.execute("SELECT id, crystal, kind, status, status_changed_at, created_at, folder, same FROM atom "
                        "WHERE id = ANY(%s) ORDER BY id", (ids,)).fetchall()
    status: dict = {}
    for s in conn.execute(
            "SELECT record_id, id, status, agent, reason, changed_at FROM (SELECT *, row_number() OVER "
            "(PARTITION BY record_id ORDER BY changed_at DESC, id DESC) AS k FROM status_log "
            "WHERE record_id = ANY(%s)) t WHERE k <= %s ORDER BY record_id, changed_at, id", (ids, LOG_TAIL)):
        status.setdefault(s[0], []).append({"id": str(s[1]), "status": s[2], "agent": s[3], "reason": s[4],
                                            "changed_at": _iso(s[5])})
    moves: dict = {}
    for s in conn.execute(
            "SELECT record_id, id, folder_from, folder_to, agent, changed_at FROM (SELECT *, row_number() OVER "
            "(PARTITION BY record_id ORDER BY changed_at DESC, id DESC) AS k FROM folder_log "
            "WHERE record_id = ANY(%s)) t WHERE k <= %s ORDER BY record_id, changed_at, id", (ids, LOG_TAIL)):
        moves.setdefault(s[0], []).append({"id": str(s[1]), "folder_from": s[2], "folder_to": s[3],
                                           "agent": s[4], "changed_at": _iso(s[5])})
    return [{"type": "record", "id": r[0], "crystal": r[1], "kind": r[2], "status": r[3],
             "status_changed_at": _iso(r[4]), "created_at": _iso(r[5]), "folder": r[6],
             "status_log": status.get(r[0], []), "folder_log": moves.get(r[0], []),
             **({"same": list(r[7])} if r[7] else {})} for r in rows]


def _revision_rows(conn, ids: list) -> list[dict]:
    rows = conn.execute(
        "SELECT r.id, r.atom_id, r.n, r.schema_version, r.payload, r.content_hash, r.changeset_id, r.valid_from, "
        "r.valid_to, r.recorded_at, r.review_state, r.reviewed_by, r.reviewed_at, v.strings FROM atom_revision r "
        "LEFT JOIN revision_verbatim v ON v.revision_id = r.id WHERE r.id = ANY(%s) ORDER BY r.id", (ids,)).fetchall()
    sources: dict = {}
    payload_sources = {r[0]:r[4].get("sources") or [] for r in rows}
    for s in conn.execute(
            "SELECT s.atom_revision_id, s.id, s.position, s.object_id, s.object_version, s.selectors, s.quote, "
            f"s.edition_id, s.role, {QUOTE_STATE} FROM source s {QUOTE_JOIN}"
            "WHERE s.atom_revision_id = ANY(%s) ORDER BY s.atom_revision_id, s.position", (ids,)):
        pins = payload_sources[s[0]]
        citation = pins[s[2]] if s[2] < len(pins) else {}
        sources.setdefault(s[0], []).append({
            **{k:citation[k] for k in ("prefix","suffix","identifier") if k in citation},
            "id": str(s[1]), "position": s[2], "object_id": str(s[3]), "object_version": s[4], "selectors": s[5],
            "quote": s[6], "edition_id": _s(s[7]), "role": s[8], "verdict": s[9], "page": s[10], "anchor": s[11],
            "checked_at": _iso(s[12])})
    signatures = credits.revisions(conn, [r[0] for r in rows])
    pins = dict(conn.execute("SELECT revision::text,snapshot FROM revision_ontology WHERE revision=ANY(%s)", (ids,)))
    branches = _branches(conn, ids)
    # net-11: подписи текста ревизии; без подписей поля нет (прежний клиент лишнего поля не читает)
    from . import text_signatures
    signed = text_signatures.of_revisions(conn, ids)
    return [{"type": "revision", "ontology": pins.get(str(r[0])), "credit": signatures[str(r[0])], "id": r[0], "record": r[1], "n": r[2], "schema_version": r[3], "payload": r[4],
             "content_hash": r[5], "changeset": r[6], "valid_from": _iso(r[7]), "valid_to": _iso(r[8]),
             "recorded_at": _iso(r[9]), "review_state": r[10], "reviewed_by": r[11], "reviewed_at": _iso(r[12]),
             "verbatim": r[13], "sources": sources.get(r[0], []), **branches.get(r[0], {}),
             **({"signatures": signed[r[0]]} if r[0] in signed else {})} for r in rows]


def _branches(conn, ids: list) -> dict:
    """Необязательные поля parents и branch документа ревизии (features: branches). parents — из столбца ревизии
    (0059): у предложенной версии — ревизия, от которой она начата, у объединения при принятии — [основная до
    объединения, предложение] (ромб графа, server-12); у предложения, записанного до столбца, — база из details его
    пункта. branch — автор и устройство предложения (details пункта). Прежний клиент лишние поля документа не
    читает; обычная ревизия их не несёт."""
    out: dict = {}
    for revision, parents in conn.execute(
            "SELECT id, parents FROM atom_revision WHERE id = ANY(%s) AND parents IS NOT NULL "
            "AND cardinality(parents) > 0", (ids,)).fetchall():
        out[revision] = {"parents": [str(p) for p in parents]}
    # together (0065, «Сейчас», «Данные»): who saved a shared text with whom; only a revision that has it carries it
    for revision, together in conn.execute(
            "SELECT id, together FROM atom_revision WHERE id = ANY(%s) AND together IS NOT NULL", (ids,)).fetchall():
        out.setdefault(revision, {})["together"] = together
    for revision, details in conn.execute(
            "SELECT DISTINCT ON (atom_revision_id) atom_revision_id, details FROM review_item "
            "WHERE atom_revision_id = ANY(%s) AND reason = 'divergence' AND details->>'proposal' = 'true' "
            "ORDER BY atom_revision_id, created_at, id", (ids,)).fetchall():
        doc = out.setdefault(revision, {"parents": [details["base_revision_id"]]})
        doc["branch"] = {"person": details.get("person"), "device": details.get("device"),
                         "device_name": details.get("device_name")}
    return out


def _link_rows(conn, ids: list) -> list[dict]:
    rows = conn.execute("SELECT id, rel, src_atom, dst_atom, note, qualifiers, confidence, changeset_id, agent, "
                        "created_at, retired_at, retired_by FROM link WHERE id = ANY(%s) ORDER BY id",
                        (ids,)).fetchall()
    return [{"type": "link", "id": r[0], "rel": r[1], "src": r[2], "dst": r[3], "note": r[4], "qualifiers": r[5],
             "confidence": r[6], "changeset": r[7], "agent": r[8], "created_at": _iso(r[9]),
             "retired_at": _iso(r[10]), "retired_by": r[11]} for r in rows]


def _review_rows(conn, ids: list) -> list[dict]:
    rows = conn.execute(
        "SELECT i.id, i.record_id, i.atom_revision_id, i.reason, i.state, i.changeset_id, i.details, i.created_at, "
        "i.created_by, i.claimed_by, i.claimed_until, i.closed_at, v.id, v.method, v.outcome, v.confidence, "
        "v.agent, v.note, v.created_at FROM review_item i LEFT JOIN verification v ON v.review_item_id = i.id "
        "WHERE i.id = ANY(%s) ORDER BY i.id", (ids,)).fetchall()
    return [{"type": "review", "id": r[0], "record": r[1], "revision": r[2], "reason": r[3], "state": r[4],
             "changeset": r[5], "details": r[6], "created_at": _iso(r[7]), "created_by": r[8], "claimed_by": r[9],
             "claimed_until": _iso(r[10]), "closed_at": _iso(r[11]),
             "verification": None if r[12] is None else {
                 "id": str(r[12]), "method": r[13], "outcome": r[14], "confidence": r[15], "agent": r[16],
                 "note": r[17], "created_at": _iso(r[18])}} for r in rows]


# --- push: новые записи и связи участника ---

UNITS_MAX, RECORDS_MAX, LINKS_MAX, OBJECTS_MAX = 50, 200, 500, 200
UPLOAD_MAX = 256 * 1024 * 1024
UPLOADS = "sync-uploads"                 # папка присланных файлов в AMEMO_STATE сервера; объект из файла — при push


def _uuid(value, what: str) -> uuid.UUID:
    try:
        out = uuid.UUID(str(value))
    except (ValueError, TypeError, AttributeError):
        raise SyncError(f"{what}: a UUID is required", code="bad_request") from None
    from .records import UUID7
    if not UUID7.fullmatch(str(out)):
        raise SyncError(f"{what}: a UUIDv7 is required", code="bad_request")
    return out


ID_SINCE = 1704067200000                 # мс: 2024-01-01 — раньше UUIDv7 записей amemo не бывало
from . import numbering                   # noqa: E402 — общие пределы номеров ревизий
STAGED_AGE = 24 * 3600                   # с: присланный файл без push удаляется через сутки


def _fresh(value, what: str) -> uuid.UUID:
    """id, который участник задаёт сам: UUIDv7 со временем не раньше 2024 года и не позже суток вперёд — иначе
    придуманный id (00000000-0000-7000-…) перехватывал бы поиск «наименьший id» у других участников."""
    import time
    out = _uuid(value, what)
    ms = out.int >> 80
    if ms < ID_SINCE or ms > time.time() * 1000 + 86_400_000:
        raise SyncError(f"{what}: the time inside the UUIDv7 is not plausible", code="bad_request")
    return out


def _atm(value, what: str) -> uuid.UUID:
    if not isinstance(value, str) or not value.startswith("atm:"):
        raise SyncError(f"{what}: atm:<UUID> is required", code="bad_request")
    return _uuid(value[4:], what)


def _check_unit(unit) -> dict:
    """Форма единицы push; лишние поля — ошибка (статус, человек, решения проверки не передаются)."""
    if not isinstance(unit, dict):
        raise SyncError("units[]: an object is required", code="bad_request")
    extra = set(unit) - {"id", "reason", "records", "links", "objects", "witnesses"}
    if extra:
        raise SyncError(f"units[]: fields that a push does not carry: {', '.join(sorted(extra))}", code="bad_request")
    out = {"id": _fresh(unit.get("id"), "units[].id"), "reason": unit.get("reason")}
    if out["reason"] is not None and (not isinstance(out["reason"], str) or len(out["reason"]) > 2000):
        raise SyncError("units[].reason: a string up to 2000 characters", code="bad_request")
    records_, links_, objects_ = unit.get("records") or [], unit.get("links") or [], unit.get("objects") or []
    if not isinstance(records_, list) or not isinstance(links_, list) or not isinstance(objects_, list) \
            or len(records_) > RECORDS_MAX or len(links_) > LINKS_MAX or len(objects_) > OBJECTS_MAX:
        raise SyncError(f"units[]: records up to {RECORDS_MAX}, links up to {LINKS_MAX}, objects up to "
                        f"{OBJECTS_MAX}", code="bad_request")
    witnesses_ = unit.get("witnesses") or []
    if not isinstance(witnesses_, list) or not all(isinstance(w, dict) for w in witnesses_):
        raise SyncError("units[].witnesses: a list of witnesses", code="bad_request")
    if len(witnesses_) > limits.WITNESSES_UNIT or any(len(json.dumps(w)) > limits.WITNESS_BYTES for w in witnesses_):
        raise SyncError(f"units[].witnesses: up to {limits.WITNESSES_UNIT}, each up to {limits.WITNESS_BYTES} bytes",
                        code="too_large", status=413)
    out["witnesses"] = witnesses_
    # a unit may carry witnesses alone: a late check of a member (literature 10.6, lit-30a)
    if not records_ and not links_ and not witnesses_:
        raise SyncError("units[]: nothing to send", code="bad_request")
    out["records"] = []
    for r in records_:
        if not isinstance(r, dict) or set(r) - {"id", "revision", "n", "payload", "base", "propose", "parent", "same",
                                                 "checked", "signature", "home_removed"} \
                or not isinstance(r.get("payload"), dict) or not isinstance(r.get("n"), int) \
                or isinstance(r.get("n"), bool) or r["n"] < 1 \
                or (r.get("base") is not None and (not isinstance(r["base"], int) or isinstance(r["base"], bool)
                                                   or not 1 <= r["base"] < r["n"])):
            # предел номера — не здесь: новая запись — numbering.NEW_N_MAX (отказ единицы revision_too_high), правка —
            # records._write_revision (следующий номер, не больше numbering.N_MAX: отказ revision_limit)
            raise SyncError("units[].records[]: {id, revision, n (from 1), payload, base?} is required",
                            code="bad_request")
        # propose (FEATURES: propose) — версия ждёт решения участника при любой базе; parent — id ревизии сервера,
        # от которой она начата (номер у двух историй может совпасть, id — нет). Прежний сервер такие поля отвергает
        # целиком (bad_request), и версия не становится основной молча
        propose = r.get("propose")
        if propose is not None and (propose is not True or r.get("base") is not None or r.get("parent") is None):
            raise SyncError("units[].records[]: propose is true, with parent (the server's revision id) and "
                            "without base", code="bad_request")
        if r.get("parent") is not None and propose is None:
            raise SyncError("units[].records[]: parent goes only with propose", code="bad_request")
        # same (FEATURES: same, net-2) — marks of the records a new record is made of; only with a new record
        try:
            from .versions.family import valid_marks
            marks = valid_marks(r.get("same"), "units[].records[].same")
        except Exception as e:          # VersionError: the form of the unit
            raise SyncError(str(e), code="bad_request") from None
        if marks is not None and (r.get("base") is not None or propose is not None):
            raise SyncError("units[].records[]: same goes only with a new record", code="bad_request")
        # home_removed (FEATURES: card_home) — names of the fields a card never sends that its person removed; only
        # with base: a new card and a proposed version bring nothing to remove them from
        removed = r.get("home_removed")
        if removed is not None and (r.get("base") is None or not cards.home_names(removed)):
            raise SyncError("units[].records[]: home_removed is a list of field names and goes only with base",
                            code="bad_request")
        # checked (FEATURES: cards) — человек отметил свою карточку «Верно» (литература 5.7): только у тела с bib
        checked = r.get("checked")
        if checked is not None and (checked is not True or not cards.is_card(r["payload"].get("kind"), r["payload"])):
            raise SyncError("units[].records[]: checked is true and only on a document card (a body with bib)",
                            code="bad_request")
        out["records"].append({"id": _fresh(r["id"], "records[].id"), "revision": _fresh(r["revision"],
                               "records[].revision"), "n": r["n"], "payload": r["payload"], "base": r.get("base"),
                               "same": marks, "home_removed": removed,
                               "propose": propose is True, "checked": checked is True,
                               "parent": _uuid(r["parent"], "records[].parent") if propose else None,
                               # net-11: подпись текста; её форма не отвергает единицу — только подпись (refused)
                               "signature": r.get("signature") if isinstance(r.get("signature"), dict) else None})
    out["links"] = []
    for link in links_:
        if not isinstance(link, dict) or set(link) - {"id", "rel", "src", "dst", "note", "qualifiers", "confidence"} \
                or not isinstance(link.get("rel"), str):
            raise SyncError("units[].links[]: {id, rel, src, dst, note?, qualifiers?, confidence?}", code="bad_request")
        out["links"].append({**link, "id": _fresh(link.get("id"), "links[].id")})
    out["objects"] = []
    for o in objects_:
        if not isinstance(o, dict) or set(o) - {"id", "kind", "original_name", "media_type", "url", "retrieved_at",
                                                "versions"} or o.get("kind") not in ("file", "web", "message"):
            raise SyncError("units[].objects[]: {id, kind, original_name, media_type, url, retrieved_at, versions}",
                            code="bad_request")
        for v in o.get("versions") or []:
            digest = v.get("digest") if isinstance(v, dict) else None
            if not isinstance(v, dict) or not isinstance(v.get("n"), int) or \
                    (digest is not None and (not isinstance(digest, str) or not DIGEST.fullmatch(digest))):
                raise SyncError("units[].objects[].versions[]: {n, digest: sha256:<64 hex> or null}",
                                code="bad_request")
            # files_optional (lit-29): pages a whole number, stored true or false, and a version without bytes names
            # its size
            pages, kept = v.get("pages"), v.get("stored", True)
            if (pages is not None and (not isinstance(pages, int) or isinstance(pages, bool) or pages < 0)) \
                    or not isinstance(kept, bool) or (kept is False and (
                        digest is None or not isinstance(v.get("size"), int) or isinstance(v.get("size"), bool)
                        or v["size"] < 0)):
                raise SyncError("units[].objects[].versions[]: pages a whole number, stored true or false; a version "
                                "with stored false has its digest and size", code="bad_request")
        out["objects"].append({**o, "id": _fresh(o.get("id"), "objects[].id")})
    return out


CARD_REASON = "document cards"          # reason of a unit of «Отправить» for own cards (card_sync), since 0.1.0a19


def _with_home(conn, record: dict, reason) -> dict:
    """The body of a pushed edit (base) with the fields a card never sends, from the text of revision base
    (cards.filled). home_removed tells that the sender knows about them; own cards sent by 0.1.0a19 are known by the
    reason of the unit. Any other unit without home_removed is a lost revision 0.1.0a19 sends again under its own id
    (sync.resend_lost): it would not know that revision again with more text in it, so the unit is refused, and the
    client then sends the same text as an edit (POST /submit), which keeps the fields."""
    payload = record["payload"]
    if not cards.is_card(payload.get("kind"), payload):
        return payload
    row = conn.execute("SELECT id, payload FROM atom_revision WHERE atom_id = %s AND n = %s",
                       (record["id"], record["base"])).fetchone()
    if row is None:
        return payload                   # no such revision: the check refuses the edit
    if record["home_removed"] is None and reason != CARD_REASON:
        lost = cards.home_lost(row[1], payload)
        if lost:
            raise SyncError(f"the card {record['id']} has fields that are not sent ({', '.join(lost)}) and this unit "
                            "does not say what becomes of them: send its text as an edit", code="card_home")
        return payload
    from . import verbatim
    return cards.filled(verbatim.overlay(conn, "atom", *row), payload, record["home_removed"] or ())


def _refs_in(payload) -> list[str]:
    """Ссылки тела на записи в любой форме (atm:, ent:) — как их разрешит records.commit; ключи — отказ: push несёт
    канонические тела с UUID."""
    from .records import _body_refs
    out = []
    for ref in _body_refs(payload):
        prefix, _, rest = ref.partition(":")
        if prefix in ("atm", "ent"):
            out.append(f"atm:{rest}")
    return out


def _rewrite(payload: dict, names: dict[str, str]) -> dict:
    """Ссылки atm:<id> на записи этой же единицы → их @имена: уровень 1 проверки знает их по пачке, а records.commit
    даёт им id из Preset — тело и его хэш выходят те же, что у участника."""
    from . import canon
    body = {k: v for k, v in payload.items() if k != "ref"}

    def walk(node, parts):
        name, each = parts[0].removesuffix("[]"), parts[0].endswith("[]")
        if not isinstance(node, dict) or node.get(name) is None:
            return
        if len(parts) == 1:
            if each and isinstance(node[name], list):
                node[name] = [names.get(v, v) if isinstance(v, str) else v for v in node[name]]
            elif isinstance(node[name], str):
                node[name] = names.get(node[name], node[name])
            if each and isinstance(node[name], list):
                node[name] = [names.get("atm:" + v[4:], v) if isinstance(v, str) and v.startswith("ent:") else v
                              for v in node[name]]
            elif isinstance(node[name], str) and node[name].startswith("ent:"):
                node[name] = names.get("atm:" + node[name][4:], node[name])
            return
        if each and isinstance(node[name], list):
            node[name] = [{**e} if isinstance(e, dict) else e for e in node[name]]
            for e in node[name]:
                walk(e, parts[1:])
        elif isinstance(node[name], dict):
            node[name] = {**node[name]}
            walk(node[name], parts[1:])

    for path in canon.ref_fields("atom"):
        walk(body, path.split("."))
    return body


def _held_by_mark(conn, crystal, records_: list[dict]) -> list[str]:
    """version_there (net-2): the new records of a unit that the crystal already holds by a mark — a record whose
    mark is named in same, a record that names one of the same marks, or a record that names the mark of the new
    record's id. One pass over the ids of the crystal, only when the unit carries marks."""
    from .versions.family import MARK_SQL, mark
    wanted = [(r["id"], r["same"]) for r in records_ if r.get("same") and r["base"] is None and not r["propose"]]
    if not wanted:
        return []
    out = []
    for rid, marks in wanted:
        row = conn.execute(
            f"SELECT 1 FROM atom a WHERE a.crystal = %s AND a.id <> %s AND ({MARK_SQL.format(a='a')} = ANY(%s::text[]) "
            "OR a.same && %s::text[] OR %s = ANY(a.same)) LIMIT 1", (crystal, rid, marks, marks, mark(rid))).fetchone()
        if row is not None:
            out.append(f"atm:{rid}")
    return out


def _report(code: str, message: str, **details) -> dict:
    return {"schema": "amem.check/1", "issues": [{"level": 1, "severity": "violation", "code": code, "ref": "",
                                                  "message": message, **({"details": details} if details else {})}]}


def _answer(conn, unit_id: uuid.UUID, *, replayed: bool) -> dict:
    """Ответ единицы. records — записанные ревизии с номером n (у предложения номер даёт сервер, server-8) и
    предложенные версии, равные основной: same = "main", revision — основная ревизия, новой нет (server-7); по
    отчёту пакета, поэтому и при повторе."""
    state, report = conn.execute("SELECT state, check_report FROM changeset WHERE id = %s", (unit_id,)).fetchone()
    rows = conn.execute("SELECT a.id, r.id, a.status, r.review_state, r.n FROM atom_revision r "
                        "JOIN atom a ON a.id = r.atom_id WHERE r.changeset_id = %s ORDER BY a.id", (unit_id,)).fetchall()
    out = [{"id": str(a), "revision": str(r), "status": s, "review_state": rs, "n": n} for a, r, s, rs, n in rows]
    if state == "approved":
        for planned in (report or {}).get("records") or []:
            if planned.get("same") == "main" and planned.get("record_id"):
                row = conn.execute("SELECT a.status, r.n FROM atom a JOIN atom_revision r ON r.id = %s "
                                   "WHERE a.id = %s", (planned["revision_id"], planned["record_id"])).fetchone()
                out.append({"id": planned["record_id"], "revision": planned["revision_id"],
                            "status": row[0] if row else None, "review_state": "none", "n": row[1] if row else None,
                            "same": "main"})
    return {"id": str(unit_id), "state": "accepted" if state == "approved" else "rejected", "replayed": replayed,
            "report": report if state == "rejected" else None, "records": out}


DIGEST = __import__("re").compile(r"sha256:[0-9a-f]{64}")
INSTALLATION = DIGEST


def _staged(state_dir, digest: str, person):
    """Путь присланного файла: своя папка у каждого участника (uid), имя — хэш содержимого. Два участника с одним
    файлом не делят копию: push одного не удаляет файл, который ждёт push другого. digest — только sha256:<64 hex>."""
    from pathlib import Path
    if not isinstance(digest, str) or not DIGEST.fullmatch(digest):
        raise SyncError("digest: sha256:<64 hex> is required", code="bad_request")
    return Path(state_dir) / UPLOADS / str(uuid.UUID(str(person))) / digest.removeprefix("sha256:")


def sweep_uploads(state_dir, *, age: float = STAGED_AGE, now: float | None = None) -> int:
    """Удалить присланные файлы и недописанные части старше age секунд (их не взял ни один push)."""
    import time
    from pathlib import Path
    root = Path(state_dir) / UPLOADS
    now = time.time() if now is None else now
    removed = 0
    if not root.is_dir():
        return 0
    for path in root.rglob("*"):
        try:
            if path.is_file() and now - path.stat().st_mtime > age:
                path.unlink()
                removed += 1
        except OSError:
            continue
    return removed


def stage_open(state_dir, digest: str, person):
    """Начать приём файла: (открытый временный файл, его путь). Его дописывает служба потоком, проверяет stage_finish."""
    import tempfile
    target = _staged(state_dir, digest, person)
    target.parent.mkdir(parents=True, exist_ok=True)
    sweep_uploads(state_dir)
    fd, tmp = tempfile.mkstemp(dir=target.parent, prefix=".part-")
    import os
    return os.fdopen(fd, "wb"), tmp


def stage_finish(state_dir, digest: str, tmp: str, person) -> None:
    """Сверить sha256 дописанного файла и положить его под digest; не тот — удалить, SyncError."""
    import hashlib
    import os
    target = _staged(state_dir, digest, person)
    try:
        h = hashlib.sha256()
        with open(tmp, "rb") as f:
            for chunk in iter(lambda: f.read(1 << 20), b""):
                h.update(chunk)
        if "sha256:" + h.hexdigest() != digest:
            raise SyncError("the content does not match its digest", code="digest_mismatch", status=400)
        os.replace(tmp, target)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def stage_upload(state_dir, digest: str, stream, person) -> None:
    """Файл участника целиком (итератор кусков): во временный файл, с пределом размера и сверкой sha256."""
    out, tmp = stage_open(state_dir, digest, person)
    size = 0
    try:
        with out:
            for chunk in stream:
                size += len(chunk)
                if size > UPLOAD_MAX:
                    raise SyncError(f"the file is larger than {UPLOAD_MAX} bytes", code="too_large", status=413)
                out.write(chunk)
    except BaseException:
        import os
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise
    stage_finish(state_dir, digest, tmp, person)


def _ensure_objects(conn, store, state_dir, objects_: list[dict], wanted: set[tuple[uuid.UUID, int]], *,
                    agent: str, person, crystal=None) -> tuple[str | None, list]:
    """Объекты источников единицы — с id участника. Версия уже есть — сверка digest. Объекта нет — он создаётся
    (у файла — из присланного файла, со сверкой хэша при записи в хранилище). К существующему объекту новые версии не
    добавляются: участник не переписывает чужой объект. Вернуть (код отказа или None, использованные присланные
    файлы — их удаляют после фиксации)."""
    from . import objects as objects_mod

    given = {o["id"]: o for o in objects_}
    objects_mod._lock(conn)
    # корень хранилища — как у objects.ingest: создаётся, только пока у базы не было копий (had_copies; иначе пустая
    # папка — это неподключённый том)
    objects_mod.init_store(conn, store)
    used = []
    created: set = set()
    for object_id, n in sorted(wanted):
        version = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                               (object_id, n)).fetchone()
        o = given.get(object_id)
        want = next((v for v in (o or {}).get("versions") or [] if isinstance(v, dict) and v.get("n") == n), None)
        if version is not None:
            if want is not None and want.get("digest") != version[0]:
                return "object_conflict", used
            if (want is None or want.get("stored") is not False) and _late_bytes(
                    conn, store, state_dir, object_id, n, version[0], person, crystal, agent,
                    again=want is not None and want.get("stored") is True):
                used.append(_staged(state_dir, version[0], person))
            continue
        if o is None or want is None:
            return "object_missing", used
        exists = conn.execute("SELECT kind FROM object WHERE id = %s", (object_id,)).fetchone()
        if exists is not None and object_id not in created:
            return "object_conflict", used
        if exists is None:
            try:
                with conn.transaction():
                    conn.execute(
                        "INSERT INTO object (id, kind, original_name, media_type, url, retrieved_at, created_at) "
                        "VALUES (%s, %s, %s, %s, %s, %s, now())",
                        (object_id, o["kind"], o.get("original_name"), o.get("media_type"), o.get("url"),
                         o.get("retrieved_at")))
            except psycopg.Error:
                return "object_conflict", used
            created.add(object_id)
        kind = exists[0] if exists else o["kind"]
        digest = want.get("digest")
        if kind == "file":
            if not isinstance(digest, str) or not DIGEST.fullmatch(digest):
                return "object_missing", used
            _facts(conn, digest, want.get("pages"))
            if want.get("stored") is False:
                # a file version without its bytes (lit-29): the record arrives, the file stays with its author.
                # sync_file says so (sent_by NULL: never sent), and the crystal now needs files_optional of its
                # clients: a client a18 reads «обновите amemo» instead of asking for bytes that are not here
                conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                             "VALUES (%s, 'file', %s, %s, %s, now())", (object_id, n, digest, want["size"]))
                if crystal is not None and not _held_unnamed(conn, store, crystal, digest):
                    conn.execute("INSERT INTO sync_file (crystal, digest, sent_by) VALUES (%s, %s, NULL) "
                                 "ON CONFLICT (crystal, digest) DO NOTHING", (crystal, digest))
                    require_need(conn, crystal, "files_optional")
                continue
            path = _staged(state_dir, digest, person)
            if not path.is_file():
                return "file_missing", used
            head = store.head(object_id)
            # the store may already hold this number from a unit that was refused or died before its commit (the
            # rows rolled back, the store did not): the same bytes are taken as they are; only a store ahead of n
            # with other bytes under n is a conflict (second reading r2-sync-1)
            held = head >= n and store.version_digest(object_id, n) == digest
            if object_id in created and head > n and not held:
                return "object_conflict", used
            conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                         "VALUES (%s, 'file', %s, %s, %s, now())", (object_id, n, digest, path.stat().st_size))
            if held and head > n:
                used.append(path)
                _sent_file(conn, crystal, digest, person)
                continue
            if object_id in created:
                # a record that cites version 2 of a file whose version 1 never left the person's computer: the store
                # keeps versions in a row, so the same file stands under the missing numbers (stored once, no row
                # names them) and version n follows (review paths-4)
                kept = copies.add_in_row(conn, store, object_id, n, path, o.get("original_name") or "file",
                                         digest, user=agent, message=f"amemo sync: obj:{object_id}", origin="fetched")
            else:
                kept = False
            if not kept:
                copies.add(conn, store, object_id, n, path, o.get("original_name") or "file", digest, user=agent,
                           message=f"amemo sync: obj:{object_id}", origin="fetched")
            used.append(path)
            _sent_file(conn, crystal, digest, person)
        else:
            conn.execute("INSERT INTO object_version (object_id, kind, n, recorded_at) VALUES (%s, %s, %s, now())",
                         (object_id, kind, n))
    return None, used


def _late_bytes(conn, store, state_dir, object_id, n: int, digest, person, crystal, agent: str, *,
                again: bool = False) -> bool:
    """Bytes that come for a version sent without them before (sync_file: no sender, not taken back), with another
    record that cites it: kept now, so the file reaches the members after all (reading copies-send-4). again — the
    unit names the version with stored exactly true (a tick): a file taken back is then sent again (read-9
    files-import-2); a client 0.1.0a18 names no stored and uploads every file, so its plain edit brings nothing back.
    True when the staged file was used."""
    if crystal is None or not isinstance(digest, str) or not DIGEST.fullmatch(digest):
        return False
    if conn.execute("SELECT 1 FROM sync_file WHERE crystal = %s AND digest = %s AND (sent_by IS NULL AND removed_at "
                    "IS NULL OR %s AND removed_at IS NOT NULL)", (crystal, digest, again)).fetchone() is None:
        return False
    path = _staged(state_dir, digest, person)
    if not path.is_file():
        return False
    if copies.where(conn, store, digest) is None:
        name = conn.execute("SELECT original_name FROM object WHERE id = %s", (object_id,)).fetchone()
        name = (name[0] if name else None) or "file"
        message = f"amemo sync: obj:{object_id}"
        if not copies.add_in_row(conn, store, object_id, n, path, name, digest, user=agent, message=message,
                                 origin="fetched"):
            if store.version_digest(object_id, n) != digest:
                return False                     # another file stands under n in the store: nothing is overwritten
            copies.add(conn, store, object_id, n, path, name, digest, user=agent, message=message, origin="fetched")
    _sent_file(conn, crystal, digest, person)
    return True


def _held_unnamed(conn, store, crystal, digest: str) -> bool:
    """The bytes of a file sent before 0072 are here and no row of sync_file names them: a version without bytes
    under another object id must not mark them as never sent and take them from every member (reading copies-send-3).
    True when there is no row, a record of this crystal cites a version with this digest, and the store holds it."""
    if conn.execute("SELECT 1 FROM sync_file WHERE crystal = %s AND digest = %s", (crystal, digest)).fetchone():
        return False
    if conn.execute("SELECT 1 FROM object_version v JOIN source s ON s.object_id = v.object_id AND s.object_version = "
                    "v.n JOIN atom_revision r ON r.id = s.atom_revision_id JOIN atom a ON a.id = r.atom_id "
                    "WHERE v.digest = %s AND a.crystal = %s LIMIT 1", (digest, crystal)).fetchone() is None:
        return False
    return copies.where(conn, store, digest) is not None


def _facts(conn, digest: str, pages) -> None:
    """The number of pages a member named for a file (files_optional): kept once, as this server knows it."""
    if isinstance(pages, int) and not isinstance(pages, bool) and pages >= 0:
        conn.execute("INSERT INTO object_facts (digest, pages) VALUES (%s, %s) ON CONFLICT (digest) DO NOTHING",
                     (digest, pages))


def _sent_file(conn, crystal, digest: str, person) -> None:
    """Who sent the bytes of a file to the crystal (sync_file, literature 10.7); bytes that come for a file sent
    without them before make it stored."""
    if crystal is None:
        return
    row = conn.execute("SELECT 1 FROM sync_file WHERE crystal = %s AND digest = %s", (crystal, digest)).fetchone()
    if row is None and conn.execute("SELECT count(DISTINCT object_id) > 1 FROM object_version WHERE digest = %s",
                                    (digest,)).fetchone()[0]:
        # the same bytes came earlier under another object, before 0072 (no row): the newcomer is not named the
        # sender of the older file (read-7 files-lists-1); take_back finds the sender of each object by its records
        return
    # a file taken back and sent again is stored again (read-7 files-lists-1)
    conn.execute("INSERT INTO sync_file (crystal, digest, sent_by) VALUES (%s, %s, %s) ON CONFLICT (crystal, digest) "
                 "DO UPDATE SET sent_by = EXCLUDED.sent_by, sent_at = now(), removed_by = NULL, removed_at = NULL "
                 "WHERE sync_file.sent_by IS NULL OR sync_file.removed_at IS NOT NULL", (crystal, digest, person))


def _objects_of(conn, digest: str) -> list:
    return [r[0] for r in conn.execute("SELECT DISTINCT object_id FROM object_version WHERE digest = %s ORDER BY "
                                       "object_id", (digest,)).fetchall()]


def _senders(conn, digest: str) -> dict:
    """Who brought each object that holds this digest: the person of the first record citing it (a source or an
    attachment). An object no record cites has no sender here."""
    return dict(conn.execute(
        "SELECT DISTINCT ON (v.object_id) v.object_id, c.person FROM object_version v "
        "JOIN atom_revision r ON EXISTS (SELECT 1 FROM source s WHERE s.atom_revision_id = r.id AND s.object_id = "
        "v.object_id) OR r.payload->'attachments' @> jsonb_build_array(jsonb_build_object('object', 'obj:' || "
        "v.object_id::text)) JOIN changeset c ON c.id = r.changeset_id "
        "WHERE v.digest = %s AND c.person IS NOT NULL ORDER BY v.object_id, r.recorded_at, r.id", (digest,)).fetchall())


def _holds(conn, store, object_id, digest: str) -> bool:
    """The store holds the bytes of this digest for the object (a copy under the object or in the digest layout)."""
    from . import objects
    if store is None:
        return False
    return any(objects._copy_file(store, object_id, n, digest) is not None for (n,) in conn.execute(
        "SELECT n FROM object_version WHERE object_id = %s AND digest = %s", (object_id, digest)).fetchall())


def take_back(conn: psycopg.Connection, store, digest: str, *, person, role: str | None) -> dict:
    """DELETE /sync/objects/{digest} — «Забрать файл» (lit-31, литература 10.7): отправитель байт или администратор
    убирает байты файла с сервера. Записи и свидетельства остаются; версия файла остаётся без байт (stored false), и
    журнал обмена (триггер sync_file) несёт это участникам. Копию, которую держит участник, это не убирает. Файл без
    отметки, кто его прислал (до 0072), забирает только администратор. Ответ: {digest, taken}."""
    crystal = team_crystal(conn)
    with conn.transaction():
        row = conn.execute("SELECT sent_by, removed_at FROM sync_file WHERE crystal = %s AND digest = %s FOR UPDATE",
                           (crystal, digest)).fetchone()
        if row is not None and row[0] is None:
            raise SyncError("the file of this record was not sent to the server", code="not_sent", status=404)
        known = conn.execute("SELECT 1 FROM object_version WHERE digest = %s", (digest,)).fetchone()
        if row is None and known is None:
            raise SyncError("no file of the team crystal has this content", code="not_found", status=404)
        # the taking back is of a sending, not of a fingerprint (read-7 files-lists-1): a member takes back the
        # objects they brought; the same file another member sent stays for everybody
        senders = _senders(conn, digest)
        admin = role == "admin"
        mine = {o for o, who in senders.items() if who == person}
        if row is not None and row[0] == person:
            mine |= {o for o in _objects_of(conn, digest) if o not in senders}
        if not admin and not mine:
            raise SyncError("only the person who sent the file or an administrator takes it back", code="not_yours",
                            status=403)
        drop_from = set(_objects_of(conn, digest)) if admin else mine
        # only an object whose bytes the store really holds keeps the file: a member who cited the same file
        # without its tick has a version and no bytes (read-9 files-import-0)
        others = sorted((o for o in _objects_of(conn, digest)
                         if o not in drop_from and _holds(conn, store, o, digest)), key=str)
        if others:
            # another person's object still holds the bytes: they stay, and that person is now the sender
            heir = senders.get(others[0])
            if heir is None:                       # its sender is unknown (before 0072): no row, as then
                conn.execute("DELETE FROM sync_file WHERE crystal = %s AND digest = %s", (crystal, digest))
            else:
                conn.execute("INSERT INTO sync_file (crystal, digest, sent_by) VALUES (%s, %s, %s) ON CONFLICT (crystal, "
                             "digest) DO UPDATE SET sent_by = EXCLUDED.sent_by, removed_by = NULL, removed_at = NULL",
                             (crystal, digest, heir))
        elif row is None:
            conn.execute("INSERT INTO sync_file (crystal, digest, sent_by, removed_by, removed_at) "
                         "VALUES (%s, %s, NULL, %s, now())", (crystal, digest, person))
        elif row[1] is None:
            conn.execute("UPDATE sync_file SET removed_by = %s, removed_at = now() WHERE crystal = %s AND digest = %s",
                         (person, crystal, digest))
        if not others:
            # the text of its pages goes with the file: page text never stays on the server for others (read-7
            # files-lists-2, literature 10.2)
            conn.execute("SELECT set_config('amemo.text_forget', 'on', true)")
            conn.execute("DELETE FROM object_text WHERE digest = %s", (digest,))
            conn.execute("SELECT set_config('amemo.text_forget', 'off', true)")
        # the bytes go with an object whose every version with bytes is taken back or never sent; a repeated
        # taking back still drops bytes that lie in the store
        drop = [r[0] for r in conn.execute(
            "SELECT DISTINCT v.object_id FROM object_version v WHERE v.digest = %(d)s AND v.object_id = ANY(%(m)s) "
            "AND NOT EXISTS (SELECT 1 FROM "
            "object_version o WHERE o.object_id = v.object_id AND o.digest IS NOT NULL AND o.digest <> %(d)s AND "
            "NOT EXISTS (SELECT 1 FROM sync_file f WHERE f.crystal = %(c)s AND f.digest = o.digest AND "
            "(f.sent_by IS NULL OR f.removed_at IS NOT NULL)))",
            {"d": digest, "c": crystal, "m": sorted(drop_from, key=str)}).fetchall()]
    dropped = []
    for object_id in drop:
        try:
            store.drop(object_id)
            dropped.append(object_id)
        except Exception:                          # noqa: BLE001 — the bytes stay unread: stored() says not_sent
            log.warning("take back: the bytes of %s stay in the store", object_id, exc_info=True)
    _forget_dropped(conn, store, dropped)
    return {"digest": digest, "taken": True}


def _forget_dropped(conn, store, dropped: list) -> None:
    """The rows of object_copy of the objects whose bytes were dropped go, as in copies.forget: a row left behind made
    every later full snapshot demand the copy (reading files-lists-3). A digest found in another object of the store
    is noted there."""
    if not dropped or conn.execute("SELECT to_regclass('object_copy')").fetchone()[0] is None:
        return
    from . import objects
    with conn.transaction():
        objects._lock(conn)
        digests = [r[0] for r in conn.execute(
            "DELETE FROM object_copy WHERE layout = 'object' AND object_id = ANY(%s) RETURNING digest",
            (dropped,)).fetchall()]
        for d in digests:
            got = copies.where(conn, store, d)
            if got is not None:
                copies._note(conn, d, got[0], got[1] if got[0] == "object" else None, got[2], "before", None)


log = logging.getLogger(__name__)


class _Undo(Exception):
    """Единица отклонена после того, как её объекты уже вставлены: откатить их вместе с пакетом-отказом."""

    def __init__(self, report: dict):
        super().__init__("undo")
        self.report = report


def push(conn: psycopg.Connection, store, docs, state_dir, body, *, agent: str, person: uuid.UUID,
         provider=None, token: uuid.UUID | None = None) -> dict:
    """POST /sync/push: единицы по порядку, каждая — в своей транзакции. Человек — владелец токена (agent и person
    задаёт служба по входу и X-Amemo-Agent), кристалл — командный. Единица с id уже записанного пакета этого
    человека — его прежний ответ (replayed); пакет другого человека — отказ id_taken.

    Запись с propose — предложение версии (check.Proposal.propose): ветка подписана человеком и устройством —
    токеном token (его имя — из access_token)."""
    from . import check, records

    device = None
    if token is not None:
        row = conn.execute("SELECT device FROM access_token WHERE id = %s", (token,)).fetchone()
        device = row[0] if row else None

    if not isinstance(body, dict) or body.get("format") != FORMAT:
        raise SyncError(f"format: {FORMAT} is required", code="format", status=400)
    crystal = team_crystal(conn)
    # знак «стоп» (литература 10.5): клиент, который не назвал умения, нужного кристаллу, ничего не отправляет
    if missing_needs(conn, crystal, body.get("features")):
        raise SyncError("this cloud crystal holds document cards that this amemo cannot read: update amemo",
                        code="client_too_old", status=409)
    if str(body.get("crystal")) != str(crystal) or str(body.get("base")) != str(crystal):
        raise SyncError("crystal and base must name the team crystal of this server", code="bad_request")
    # installation — a stable id the computer keeps across invitations (sync.installation): the same computer stays
    # one branch after it disconnects and joins again (server-15). Optional; an older client does not send it
    installation = body.get("installation")
    if installation is not None and (not isinstance(installation, str) or not INSTALLATION.fullmatch(installation)):
        raise SyncError("installation: sha256:<64 hex> is required", code="bad_request")
    units = body.get("units")
    if not isinstance(units, list) or not 1 <= len(units) <= UNITS_MAX:
        raise SyncError(f"units: from 1 to {UNITS_MAX}", code="bad_request")
    checked = [_check_unit(u) for u in units]
    if sum(len(u["witnesses"]) for u in checked) > limits.WITNESSES_PUSH:
        raise SyncError(f"witnesses: up to {limits.WITNESSES_PUSH} in one push", code="too_large", status=413)
    if any(r["checked"] for u in checked for r in u["records"]) and not agent.startswith("person:"):
        raise SyncError("units[].records[].checked: only a person marks a card as right", code="bad_request")
    sweep_uploads(state_dir)
    out = []
    for unit in checked:
        uid = unit["id"]
        with conn.transaction():
            from .ontology import exchange
            exchange.require_match(conn, crystal, body.get("ontology"))
            conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 7))", (str(uid),))
            row = conn.execute("SELECT person FROM changeset WHERE id = %s", (uid,)).fetchone()
            if row is not None:
                if row[0] != person:
                    out.append({"id": str(uid), "state": "rejected", "replayed": False, "records": [],
                                "report": _report("id_taken", "this batch id belongs to another batch")})
                    continue
                out.append(_answer(conn, uid, replayed=True))
                continue
            if not unit["records"] and not unit["links"]:
                # the third road (lit-30a): witnesses alone, no batch of records; each is answered
                out.append({"id": str(uid), "state": "accepted", "replayed": False, "report": None, "records": [],
                            "witnesses": _keep_witnesses(conn, unit["witnesses"], person=person, agent=agent,
                                                         crystal=crystal)})
                continue
            # base — ревизия, которую участник отправляет снова после восстановления сервера: правка существующей
            # записи от этой ревизии сервера, со своим id и номером (если сервер с тех пор не ушёл вперёд)
            names = {f"atm:{r['id']}": f"@s{i}" for i, r in enumerate(unit["records"])
                     if r["base"] is None and not r["propose"]}
            siblings = {r["id"] for r in unit["records"] if r["base"] is None and not r["propose"]}
            outside: set[uuid.UUID] = set()
            proposals, wanted = [], set()
            try:
                for i, r in enumerate(unit["records"]):
                    if r["base"] is None and not r["propose"] and r["n"] > numbering.NEW_N_MAX:
                        raise SyncError(f"the record {r['id']} is new and its revision {r['n']} is above "
                                        f"{numbering.NEW_N_MAX}: a new record is sent with at most revision {numbering.NEW_N_MAX} — copy "
                                        "its text into a new record", code="revision_too_high")
                    if r["base"] is not None or r["propose"]:
                        outside.add(r["id"])            # правка — только записи командного кристалла
                    for ref in _refs_in(r["payload"]):
                        target = _atm(ref, "payload reference")
                        if target not in siblings:
                            outside.add(target)
                    for s in list(r["payload"].get("sources") or []) + list(r["payload"].get("attachments") or []):
                        if isinstance(s, dict) and isinstance(s.get("object"), str):
                            wanted.add((_uuid(s["object"].removeprefix("obj:"), "sources[].object"),
                                        s.get("object_version")))
                    if r["propose"]:
                        proposals.append(check.Proposal("atom", _rewrite(r["payload"], names), record_id=r["id"],
                                                        propose={"base": r["parent"], "person": str(person),
                                                                 "device": str(token) if token else None,
                                                                 "device_name": device,
                                                                 "installation": installation}))
                    elif r["base"] is not None:
                        proposals.append(check.Proposal("atom", _rewrite(_with_home(conn, r, unit["reason"]), names),
                                                        record_id=r["id"], base_revision=r["base"]))
                    else:
                        proposals.append(check.Proposal("atom", {**_rewrite(r["payload"], names), "ref": f"@s{i}"}))
                links, link_ids = [], {}
                for link in unit["links"]:
                    src, dst = _atm(link.get("src"), "links[].src"), _atm(link.get("dst"), "links[].dst")
                    outside |= {x for x in (src, dst) if x not in siblings}
                    links.append({k: v for k, v in link.items() if k != "id"}
                                 | {"src": names.get(link["src"], link["src"]),
                                    "dst": names.get(link["dst"], link["dst"])})
                    link_ids[(link["rel"], src, dst)] = link["id"]
            except SyncError as e:
                given = records.Preset(changeset=uid)
                with records.preset(given):
                    records.reject(conn, agent=agent, check_report=_report(
                        e.code if e.code != "bad_request" else "bad_unit", str(e)))
                out.append(_answer(conn, uid, replayed=False))
                continue
            foreign = conn.execute("SELECT count(*) FROM unnest(%s::uuid[]) x WHERE NOT EXISTS "
                                   "(SELECT 1 FROM atom a WHERE a.id = x AND a.crystal = %s)",
                                   (sorted(outside), crystal)).fetchone()[0]
            given = records.Preset(
                changeset=uid, records={f"@s{i}": r["id"] for i, r in enumerate(unit["records"])},
                # a proposal is numbered by the server under the lock of the record: two sent at the same moment
                # both arrive (server-8); the answer carries the number given
                revisions={r["id"]: (r["revision"], None if r["propose"] else r["n"]) for r in unit["records"]},
                links=link_ids)
            used: list = []
            kept: dict[str, str] = {}
            witnessed: list[str] = []
            try:
                with conn.transaction(), records.preset(given):    # точка сохранения: отказ откатывает и объекты
                    if foreign:
                        raise _Undo(_report("cross_crystal", "a team record refers to a record outside the team "
                                                             "crystal (publish it first)"))
                    if wanted:
                        code, used = _ensure_objects(conn, store, state_dir, unit["objects"],
                                                     {(o, n) for o, n in wanted if isinstance(n, int)}, agent=agent,
                                                     person=person, crystal=crystal)
                        if code:
                            raise _Undo(_report(code, "the files of the sources are missing or differ: send them "
                                                      "first"))
                    there = _held_by_mark(conn, crystal, unit["records"])
                    if there:
                        raise _Undo(_report("version_there", "the crystal already holds these records: send a version "
                                                             "instead", there=there))
                    same_work = _card_exists(conn, crystal, unit["records"])
                    if same_work:
                        raise _Undo(_report("card_exists", "the crystal already holds a card of this work: cite it "
                                                           "instead of sending a second one", **same_work))
                    if proposals:
                        result = check.submit(conn, store, docs, proposals, links, agent=agent, reason=unit["reason"],
                                              provider=provider, on_semantic_error="skip", crystal=crystal,
                                              received=True)      # правило 6: полученное тело не дописывается
                        if result.state == "rejected":
                            raise _Undo(result.report)
                        for record in unit["records"]:
                            if record["base"] is None and not record["propose"] and record["n"] > 1:
                                credits.save(conn, record["revision"], {"writer": None})
                            if record.get("same"):     # written with the new row and never changed after
                                conn.execute("UPDATE atom SET same = %s WHERE id = %s AND same IS NULL",
                                             (record["same"], record["id"]))
                        _card_status(conn, unit["records"], agent=agent)
                        kept = _keep_signatures(conn, unit["records"], person=person, agent=agent,
                                                crystal=crystal)
                        witnessed = _keep_witnesses(conn, unit["witnesses"], person=person, agent=agent,
                                                    crystal=crystal)
                    else:
                        _links_only(conn, links, agent=agent, reason=unit["reason"], crystal=crystal)
            except _Undo as undo:
                used, kept, witnessed = [], {}, []
                with records.preset(given):
                    records.reject(conn, agent=agent, check_report=undo.report, reason=unit["reason"])
            answer = _answer(conn, uid, replayed=False)
            if kept:
                answer["signatures"] = kept
            if witnessed:
                answer["witnesses"] = witnessed
            out.append(answer)
            for path in used:                    # файл стал объектом: присланная копия больше не нужна
                try:
                    path.unlink()
                except OSError:
                    pass
    return {"format": FORMAT, "units": out}


def _keep_witnesses(conn, items: list, *, person, agent: str, crystal) -> list[str]:
    """lit-30a: witnesses of a unit, each kept or refused in order; the records are written in any case. A unit
    sent under a model's name (a record a program wrote) still carries the person's signed checks: those go to
    witness.take, which wants a fitting signature of the token's person; an unsigned one is refused there
    (read-7 witness-programs-3)."""
    from . import witness
    model = not agent.startswith("person:")
    return [witness.REFUSED if model and not (isinstance(item, dict) and "signed" in item)
            else witness.take(conn, item, person=person, crystal=crystal) for item in items]


def _keep_signatures(conn, records_: list[dict], *, person, agent: str, crystal) -> dict[str, str]:
    """net-11: подписи записанных ревизий единицы — в той же транзакции; revision → kept | refused. Текст записан
    в любом случае. Ключ версии считается над тем, что сервер сохранил. Основа: у предложения — parent, у правки
    с base — ревизия сервера с этим номером, иначе null."""
    from . import text_signatures

    out: dict[str, str] = {}
    for record in records_:
        envelope = record.get("signature")
        if envelope is None:
            continue
        row = conn.execute("SELECT r.id, r.payload FROM atom_revision r WHERE r.atom_id = %s AND r.id = %s",
                           (record["id"], record["revision"])).fetchone()
        if row is None:                                 # равна основной (same main) — новой ревизии нет
            continue
        base = record["parent"] if record["propose"] else None
        if base is None and record["base"] is not None:
            got = conn.execute("SELECT id FROM atom_revision WHERE atom_id = %s AND n = %s",
                               (record["id"], record["base"])).fetchone()
            base = got[0] if got else None
        out[str(row[0])] = text_signatures.keep(conn, row[0], envelope, record=record["id"], base=base,
                                                wire_body=row[1], person=person, crystal=crystal,
                                                agent_token=not agent.startswith("person:"))
    return out


def _card_exists(conn, crystal, records_: list[dict]) -> dict | None:
    """lit-32 (литература 10.8): новая карточка работы, карточку которой кристалл уже держит, не пишется; ответ
    card_exists называет обе: record — присланная, card — та, что есть. Это не отказ записи: клиент ставит пару, и
    единица уходит снова без второй карточки. Две разные работы сами в одну не сводятся (card_sync.same_work)."""
    from . import card_sync
    for r in records_:
        if r["base"] is not None or r["propose"] or not cards.is_card(r["payload"].get("kind"), r["payload"]):
            continue
        other = card_sync.find_body(conn, crystal, r["payload"])
        if other is not None and other != r["id"]:
            wire = conn.execute("SELECT coalesce(origin, id) FROM atom WHERE id = %s", (other,)).fetchone()[0]
            return {"record": str(r["id"]), "card": str(wire)}
    return None


def _card_status(conn, records_: list[dict], *, agent: str) -> None:
    """Статус карточек единицы ставит сервер (литература 5.7): с checked — verified, без него — auto_verified, то есть
    черновик. Первая карточка в кристалле пишет строку sync_need: клиенту без умения cards — знак «стоп»."""
    from datetime import datetime, timezone

    from . import records
    crystal = None
    for r in records_:
        if r["propose"] or not cards.is_card(r["payload"].get("kind"), r["payload"]):
            continue
        if crystal is None:
            crystal = team_crystal(conn)
            require_need(conn, crystal, "cards")
        current = conn.execute("SELECT c.id FROM atom_current c WHERE c.atom_id = %s", (r["id"],)).fetchone()
        if current is None or current[0] != r["revision"]:
            continue                                   # ревизия не стала текущей: статус записи не её
        records.set_status_locked(conn, "atom", r["id"], "verified" if r["checked"] else "auto_verified",
                                  agent=agent, reason=None, at=datetime.now(timezone.utc))


def _links_only(conn, links: list[dict], *, agent: str, reason, crystal) -> None:
    """Единица только из связей (новые связи между уже известными записями): проверка формы связи — records.commit
    (вид связи, пара концов, неповторимость); ошибка — отклонённый пакет с причиной."""
    from . import records

    try:
        with conn.transaction():
            records.commit(conn, [], links, agent=agent, reason=reason, crystal=crystal)
    except records.RecordError as e:
        raise _Undo(_report("record_error", str(e))) from None
