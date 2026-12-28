"""«В сети» в базе (lit-28): карточки, первая страница, работа lookup, «Принять» и «Отозванные».

plan — строки «что уйдёт» для набора карточек, без сети. one — «Искать» на одной карточке: запрос сразу, итог —
законченная работа lookup с одной строкой. start — «Искать» на наборе: работа со счётом и «Стоп», один шаг — одна
карточка, темп lookup.PACER. results — итоги работы. apply — «Верно» и «Принять»: выбранные кандидаты пишутся
одной ревизией на карточку с происхождением service (5.4); поле человека и любое поле проверенной карточки — только
предложение (П5.3); в карточку облачного кристалла машина не пишет никогда. retractions — «Проверить» в
«Отозванных»: список скачивается, DOI сверяются здесь же.

Итоги работы лежат в её курсоре (doc_job.cursor): {"i": следующая карточка, "results": [...]}. Без нажатия ни одна
функция модуля сети не зовёт: plan и results сети не касаются вовсе (П2.3)."""
from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone
from pathlib import Path

from psycopg.types.json import Jsonb

from ... import cards, check, doc_jobs, records, visibility
from ...check import Proposal
from ...ids import uuid7
from . import PACER, changes, http_get, look, plan as plan_bibs
from . import retractions as rw

KIND = "lookup"
MAX_CARDS = 500
GET = http_get                 # тесты подменяют на записанные ответы
log = logging.getLogger(__name__)


class Refusal(Exception):
    def __init__(self, code: str, status: int = 422, **extra):
        super().__init__(code)
        self.code, self.status, self.extra = code, status, extra


def _uuid(value) -> uuid.UUID:
    try:
        return uuid.UUID(str(value))
    except ValueError:
        raise Refusal("invalid_request") from None


def _cards(conn, ids: list) -> dict[uuid.UUID, tuple]:
    """id → (номер ревизии, тело, статус, облачная ли): видимые текущие карточки. Чужой или пропавший id — not_found."""
    wanted = [_uuid(i) for i in ids]
    rows = conn.execute(
        "SELECT a.id, r.n, r.payload, a.status, EXISTS (SELECT 1 FROM remote rm WHERE rm.crystal = a.crystal) "
        "FROM atom a JOIN atom_current r ON r.atom_id = a.id WHERE a.id = ANY(%s) AND a.kind = 'document' "
        "AND r.payload ? 'bib' AND a.status <> ALL(%s) AND " + visibility.sql("a"),
        (wanted, list(cards.RETIRED))).fetchall()
    found = {row[0]: tuple(row[1:]) for row in rows}
    if len(found) != len(set(wanted)):
        raise Refusal("not_found", 404)
    return found


def facts(conn, payload: dict) -> tuple[str | None, int | None]:
    """(текст первой страницы, число страниц) собственного файла карточки, каким он лежит сейчас (cards.present); без
    файла или текста — None."""
    for src in payload.get("sources") or []:
        ref = src.get("object")
        if not (isinstance(ref, str) and ref.startswith("obj:")) or src.get("quote"):
            continue
        n, digest = cards.present(conn, ref[4:], src.get("object_version"))
        if n is None:
            continue
        pages = (conn.execute("SELECT pages FROM object_facts WHERE digest = %s", (digest,)).fetchone() or (None,))[0]
        text = conn.execute("SELECT text FROM object_text WHERE digest = %s AND page = 1", (digest,)).fetchone()
        if pages is None:
            pages = conn.execute("SELECT max(page) FROM object_text WHERE digest = %s", (digest,)).fetchone()[0]
        return (text[0] if text and text[0].strip() else None), pages
    return None, None


def plan(conn, ids: list) -> dict:
    """POST /documents/lookup без «Искать»: по строке на получателя."""
    found = _cards(conn, ids)
    return {"recipients": plan_bibs([p.get("bib") or {} for _, p, _, _ in found.values()]),
            "cards": len(found)}


def _one(conn, atom_id: uuid.UUID, payload: dict, *, get=None, pacer=None) -> dict:
    bib = payload.get("bib") or {}
    first, pages = facts(conn, payload)
    label = payload.get("label") if isinstance(payload.get("label"), dict) else {}
    try:
        got = look(bib, first_page=first, pages=pages, title_by=(payload.get("bib_by") or {}).get("title"),
                   get=get or GET, pacer=pacer)
    except Exception:                                   # noqa: BLE001 — неразборчивый ответ: «Ничего не нашлось»
        log.info("lookup of a card failed", exc_info=True)
        got = {"state": "nothing", "to": None, "candidates": []}
    return {"card": str(atom_id), "label": label, **got}


def _ok(result: dict) -> bool:
    return result["state"] in ("found", "nothing")


def one(conn, card, *, by: str, get=None, pacer=None) -> dict:
    """«Искать» на одной карточке: один запрос сейчас; итог — законченная работа с одной строкой."""
    atom_id = _uuid(card)
    _, payload, _, _ = _cards(conn, [atom_id])[atom_id]
    result = _one(conn, atom_id, payload, get=get, pacer=pacer)
    job_id, now = uuid7(), datetime.now(timezone.utc)
    conn.execute("INSERT INTO doc_job (id, kind, state, total, done, failed, cursor, params, by, started_at, "
                 "finished_at) VALUES (%s, %s, 'done', 1, %s, %s, %s, %s, %s, %s, %s)",
                 (job_id, KIND, int(_ok(result)), int(not _ok(result)), Jsonb({"i": 1, "results": [result]}),
                  Jsonb({"cards": [str(atom_id)]}), by, now, now))
    return results(conn, job_id)


def start(conn, ids: list, *, by: str) -> dict:
    """«Искать» на наборе: работа со счётом и «Стоп»."""
    if not ids or len(ids) > MAX_CARDS:
        raise Refusal("invalid_request")
    found = _cards(conn, ids)
    order = [str(_uuid(i)) for i in dict.fromkeys(ids) if _uuid(i) in found]
    job = doc_jobs.start(conn, KIND, params={"cards": order}, total=len(order), by=by)
    return results(conn, job["id"])


def step(conn, ctx, params: dict, cursor) -> tuple[object, bool | None]:
    """Шаг работы lookup: одна карточка. Исключение не выходит наружу: курсор — словарь итогов."""
    cursor = cursor if isinstance(cursor, dict) else {"i": 0, "results": []}
    ids = params.get("cards") or []
    i = int(cursor.get("i") or 0)
    if i >= len(ids):
        return cursor, None
    every = [row[0] for row in conn.execute("SELECT id FROM crystal")]
    with visibility.using(every):
        try:
            atom_id = _uuid(ids[i])
            _, payload, _, _ = _cards(conn, [atom_id])[atom_id]
            result = _one(conn, atom_id, payload)
        except Refusal:
            result = {"card": str(ids[i]), "label": {}, "state": "nothing", "to": None, "candidates": []}
    return {"i": i + 1, "results": [*(cursor.get("results") or []), result]}, _ok(result)


doc_jobs.register(KIND, step)


def _job(conn, job_id) -> tuple[dict, dict]:
    row = conn.execute("SELECT cursor FROM doc_job WHERE id = %s AND kind = %s", (_uuid(job_id), KIND)).fetchone()
    if row is None:
        raise Refusal("not_found", 404)
    return doc_jobs._row(conn, _uuid(job_id)), (row[0] if isinstance(row[0], dict) else {})


def results(conn, job_id) -> dict:
    """Итоги работы lookup: счёт и строки по карточкам (уже сделанные). The cards dealt with at an earlier «Принять»
    of the set come without a sure match (read-11 live-documents-3): a match the person unticked is never ticked again;
    the rows stay and can be ticked by hand."""
    job, cursor = _job(conn, job_id)
    row = conn.execute("SELECT params->'dealt' FROM doc_job WHERE id = %s", (_uuid(job_id),)).fetchone()
    dealt = set(row[0]) if row and isinstance(row[0], list) else set()
    rows = [r if not isinstance(r, dict) or r.get("card") not in dealt else
            {**r, "candidates": [{**c, "sure": False} for c in r.get("candidates") or []]}
            for r in cursor.get("results") or []]
    return {"job": job, "results": rows}


def close(conn, job_id) -> dict:
    """«Убрать» (documents-pages-3): a look up that is not running leaves the bar of «Документы»; its answers stay."""
    _job(conn, job_id)
    conn.execute("UPDATE doc_job SET params = coalesce(params, '{}'::jsonb) || '{\"closed\": true}'::jsonb "
                 "WHERE id = %s AND kind = %s AND state <> 'running'", (_uuid(job_id), KIND))
    return results(conn, job_id)


# --- запись ---

def write(conn, store, atom_id: uuid.UUID, patch: dict, en_patch: dict, *, origin: str, agent: str) -> dict:
    """Заплатка машины одной ревизией (5.4): пустое поле и поле слабее — записываются; поле человека и любое поле
    проверенной карточки — предложение. bib_en заполняется только в пустых полях. Облачная карточка — ничего."""
    from ... import card_proposals
    n, payload, status, remote = _cards(conn, [atom_id])[atom_id]
    if remote:
        return {"written": [], "proposal": None, "skipped": True}
    bib, by = payload.get("bib") or {}, payload.get("bib_by") or {}
    verified = status == "verified"
    new_bib, _, offers = cards.patch(bib, by, patch, origin, verified=verified)
    en = dict(payload.get("bib_en") or {})
    en_written = [] if verified else [k for k, v in en_patch.items() if en.get(k) in (None, "", [], {}) and v]
    for name in en_written:
        en[name] = en_patch[name]
    written = [name for name in patch if new_bib.get(name) != bib.get(name)]
    if written or en_written:
        body = {**{k: v for k, v in payload.items() if k != "bib_by"}, "bib": new_bib,
                **({"bib_en": en} if en else {})}
        result = check.submit(conn, store, None, [Proposal("atom", body, atom_id, base_revision=n)], agent=agent,
                              origins={name: origin for name in written})
        if result.state != "approved":
            raise Refusal("card_rejected")
    pid = None
    if offers:
        with conn.transaction():
            pid = card_proposals.offer(conn, atom_id, offers, origin)
    return {"written": written + [f"bib_en.{k}" for k in en_written], "proposal": str(pid) if pid else None,
            "skipped": False}


def apply(conn, store, job_id, picks: list, *, agent: str, shown: int | None = None) -> dict:
    """POST /documents/lookup/apply: «Верно» на одной карточке и «Принять» на списке с галочками. shown — how many rows
    of the set the window had at the press: only those are dealt with (None — all the answers of the set)."""
    job, cursor = _job(conn, job_id)
    by_card = {r["card"]: r for r in cursor.get("results") or [] if isinstance(r, dict)}
    chosen: dict[str, dict] = {}
    for pick in picks:
        if not isinstance(pick, dict) or set(pick) != {"card", "candidate"} or type(pick["candidate"]) is not int:
            raise Refusal("invalid_request")
        card = str(_uuid(pick["card"]))
        found = by_card.get(card)
        if found is None or not 0 <= pick["candidate"] < len(found.get("candidates") or []):
            raise Refusal("not_found", 404)
        chosen[card] = found["candidates"][pick["candidate"]]
    written = proposals = skipped = 0
    done, refused, reached = [], [], set()
    for card, candidate in chosen.items():
        # each card by itself (documents-pages-7): a card joined meanwhile leads to the one that stays, and a card that
        # is gone or refused is counted and named; only «Верно» on one card answers with its refusal
        atom_id = records.follow(conn, uuid.UUID(card))
        if atom_id in reached:
            skipped += 1
            continue
        reached.add(atom_id)
        try:
            _, payload, _, _ = _cards(conn, [atom_id])[atom_id]
            _, pages = facts(conn, payload)
            patch, en_patch = changes(payload.get("bib") or {}, candidate, pages)
            got = write(conn, store, atom_id, patch, en_patch, origin="service", agent=agent)
        except Refusal:
            if len(chosen) == 1:
                raise
            skipped += 1
            refused.append(card)
            continue
        written += bool(got["written"])
        proposals += bool(got["proposal"])
        skipped += got["skipped"]
        if got["written"] or got["proposal"]:
            done.append(card)
    # «Принять» on a set that has ended: its row leaves the bar (documents-pages-3); a stopped set keeps «Продолжить»
    # for the cards not asked yet (documents-lookup-2)
    if (job.get("total") or 0) > 1 and job["state"] in ("done", "failed") and not refused:
        close(conn, job_id)
    elif (job.get("total") or 0) > 1:
        # the set stays (stopped, or a card refused): the answers shown at this press are dealt with, accepted or
        # unticked as wrong, and never come ticked again (read-11 live-documents-3); a refused card may be tried again.
        # In params, as close() does: a step still running writes its cursor, never these
        # (a step that was on its way at «Стоп» may add a row the window has not shown: it is not dealt with, live-11)
        seen = {r["card"] for r in (cursor.get("results") or [])[:shown] if isinstance(r, dict)}
        dealt = [card for card in by_card if card in seen and card not in refused]
        conn.execute("UPDATE doc_job SET params = jsonb_set(coalesce(params, '{}'::jsonb), '{dealt}', "
                     "(SELECT coalesce(jsonb_agg(DISTINCT x), '[]'::jsonb) FROM jsonb_array_elements("
                     "coalesce(params->'dealt', '[]'::jsonb) || %s::jsonb) AS v(x))) WHERE id = %s AND kind = %s",
                     (Jsonb(dealt), _uuid(job_id), KIND))
    return {"written": written, "proposals": proposals, "skipped": skipped, "cards": done, "refused": refused}


# --- «Отозванные» ---

def _dois(conn) -> dict[uuid.UUID, tuple[str, str | None, bool]]:
    rows = conn.execute(
        "SELECT a.id, r.payload->'bib'->>'DOI', r.payload->'bib'->>'status', "
        "EXISTS (SELECT 1 FROM remote rm WHERE rm.crystal = a.crystal) FROM atom a "
        "JOIN atom_current r ON r.atom_id = a.id WHERE a.kind = 'document' AND r.payload ? 'bib' "
        "AND coalesce(r.payload->'bib'->>'DOI', '') <> '' AND a.status <> ALL(%s) AND " + visibility.sql("a"),
        (list(cards.RETIRED),)).fetchall()
    return {row[0]: (row[1], row[2], row[3]) for row in rows}


def _to_check(dois: dict) -> dict:
    """Карточки, которые проверка может изменить: свои (не облачного кристалла) и ещё не отозванные."""
    return {k: v for k, v in dois.items() if not v[2] and v[1] != "retracted"}


def check_retractions(conn, store, state: Path, *, agent: str, get=None, via: str | None = None,
                      pacer=None) -> dict:
    """«Проверить»: скачать список (только по этому нажатию), сохранить на компьютере, сверить все DOI здесь же.
    Отозванная карточка получает bib.status retracted (происхождение service; поле человека — предложение).
    Список не скачался — отказ несёт dois: сколько DOI уйдёт в Crossref по запасной дороге. via=crossref — эта
    дорога: DOI своих неотозванных карточек уходят в Crossref пачками (только по этому нажатию)."""
    dois = _dois(conn)
    if via == "crossref":
        send = _to_check(dois)
        by_doi: dict[str, list] = {}
        for key, value in send.items():
            if (doi := cards.doi(value[0])):
                by_doi.setdefault(doi, []).append(key)
        try:
            found = rw.crossref_retracted(sorted(by_doi), get or GET, lambda: (pacer or PACER).wait("title"))
        except rw.Unavailable as e:
            raise Refusal("lookup_" + e.state, 503) from None
        hits = [key for doi in sorted(found) for key in by_doi[doi]]
        meta = {"source": rw.CROSSREF, "fetched": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    else:
        try:
            rows = rw.download(get)
        except rw.Unavailable as e:
            raise Refusal("lookup_" + e.state, 503,
                          dois=len({cards.doi(v[0]) for v in _to_check(dois).values()} - {None})) from None
        meta = rw.save(state, rows)
        hits = list(rw.retracted({k: v[0] for k, v in dois.items()}, rows))
    written = proposals = 0
    retained = {key for key, (_, status, _) in dois.items() if status == "retracted"} - set(hits)
    if via != "crossref" and retained:
        # Происхождение service бывает и у Crossref. Снять можно только свою отметку на той же версии.
        marked = conn.execute(
            "SELECT r.atom_id, r.n FROM doc_list_retraction m JOIN atom_current r "
            "ON r.id = m.revision AND r.atom_id = m.card WHERE m.card = ANY(%s)", (list(retained),)).fetchall()
        for key, version in marked:
            try:
                n, payload, state_now, remote = _cards(conn, [key])[key]
                bib = payload.get("bib") or {}
                if n != version or remote or state_now == "verified" or bib.get("DOI") != dois[key][0]:
                    continue
                body = {k: v for k, v in payload.items() if k != "bib_by"}
                body["bib"] = {k: v for k, v in bib.items() if k != "status"}
                with conn.transaction():
                    proposal = Proposal("atom", body, key, base_revision=n)
                    result = check.submit(conn, store, None, [proposal], agent=agent)
                    if result.state != "approved":
                        raise Refusal("card_rejected")
                    conn.execute("DELETE FROM doc_list_retraction WHERE card = %s", (key,))
                retained.remove(key)
                written += 1
            except Refusal:
                log.info("could not remove a retraction mark", exc_info=True)
    for atom_id in hits:
        _, status, remote = dois[atom_id]
        if remote or status == "retracted":
            continue
        try:
            with conn.transaction():
                got = write(conn, store, atom_id, {"status": "retracted"}, {}, origin="service", agent=agent)
                if via != "crossref" and "status" in got["written"]:
                    conn.execute("INSERT INTO doc_list_retraction (card, revision) "
                                 "SELECT atom_id, id FROM atom_current WHERE atom_id = %s "
                                 "ON CONFLICT (card) DO UPDATE SET revision = excluded.revision", (atom_id,))
            written += bool(got["written"])
            proposals += bool(got["proposal"])
        except Refusal:
            log.info("could not write a retraction mark", exc_info=True)
    shown = [str(k) for k in [*hits, *sorted(retained)]]
    return {"checked": len(dois), "retracted": shown, "written": written, "proposals": proposals,
            "source": meta["source"], "fetched": meta["fetched"]}
