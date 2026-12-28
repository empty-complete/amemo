"""Групповое принятие рекомендаций Каталиста и его отмена (спецификация 2026-12-15-amemo-catalyst-review-design,
раздел 2; план того же дня, Р5).

Рекомендация (catalyst_verdict, kind recommendation, published) сама ничего не меняет. Человек принимает «уверенные»
одной кнопкой: сначала видит список (preview), потом подтверждает именно эти пункты (apply) — каждый проверяется
заново и решается обычным review.resolve от его имени. Пакет помнит статус записи до и после и пункты, которые решение
попутно закрыло, — отмена (undo) возвращает статус и ставит пункты заново на ту же ревизию, с той же рекомендацией.
Вердикты не удаляются: в истории видно и решение, и отмену.

Так же лежит и порция прохода Каталиста (maintenance.verify, run_id): её составляет он сам, а отменяет человек тем же
undo.

Не принимаются группой: semantic (его проверяет Каталист), high_risk (ошибка дорого стоит — спецификация), edit,
imported, divergence (решают ревизию, а не статус; их отмена небезопасна), audit и calibration (они проверяют
вердикты, в том числе вердикты самого Каталиста: только по одному, человеком) и пункты ждущей ревизии.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime, timezone

from . import api, authorship, lang, private, records, review
from .ids import uuid7

NOT_BATCH = ("semantic", "high_risk", "edit", "imported", "divergence", "audit", "calibration", "duplicate")
RETIRED = ("rejected", "deprecated", "superseded")
NOTE = "Catalyst's recommendation accepted as a group"

# действующая рекомендация пункта: последняя опубликованная на ту же ревизию
_REC = ("(SELECT v.recommend, v.sure, v.reason, v.decided_at, v.run_id, v.id, v.place FROM catalyst_verdict v "
        "WHERE v.review_item_id = ri.id AND v.kind = 'recommendation' AND v.state = 'published' "
        "AND v.revision_id = ri.atom_revision_id ORDER BY v.created_at DESC, v.id DESC LIMIT 1)")
_ELIGIBLE = (
    "FROM review_item ri JOIN atom a ON a.id = ri.record_id JOIN atom_revision ar ON ar.id = ri.atom_revision_id "
    f"CROSS JOIN LATERAL {_REC} rec "
    "WHERE ri.state = 'queued' AND ri.reason <> ALL(%(not_batch)s) AND ar.review_state <> 'pending' "
    "AND a.status <> ALL(%(retired)s) AND rec.sure "
    # пункты, поставленные проходом Каталиста (его сомнения и опровержения), решает человек по одному
    f"AND NOT {authorship.keeper_sql('ri.created_by')} "
    # копия командного кристалла: решения о ней идут через сервер команды, не групповым действием здесь
    "AND NOT EXISTS (SELECT 1 FROM remote tr WHERE tr.crystal = a.crystal) "
    "AND (%(crystal)s::uuid IS NULL OR a.crystal = %(crystal)s) "
    "AND (%(folder)s::text IS NULL OR a.folder = %(folder)s OR starts_with(a.folder, %(folder)s || '/')) "
    "AND (%(reason)s::text IS NULL OR ri.reason = %(reason)s) "
    "AND (%(ids)s::uuid[] IS NULL OR ri.id = ANY(%(ids)s::uuid[]))")


def _params(*, reason=None, crystal=None, folder=None, ids=None) -> dict:
    return {"not_batch": list(NOT_BATCH), "retired": list(RETIRED), "reason": reason, "crystal": crystal,
            "folder": folder, "ids": ids}


def recommendations(conn, item_ids) -> dict[str, dict]:
    """Действующие рекомендации пунктов: id → {recommend, sure, reason, at}."""
    ids = [str(i) for i in item_ids]
    if not ids:
        return {}
    rows = conn.execute(f"SELECT ri.id, rec.recommend, rec.sure, rec.reason, rec.decided_at, rec.place "
                        f"FROM review_item ri CROSS JOIN LATERAL {_REC} rec WHERE ri.id = ANY(%s::uuid[])",
                        (ids,)).fetchall()
    return {str(r[0]): {"recommend": r[1], "sure": r[2], "reason": r[3], "at": r[4].isoformat() if r[4] else None,
                        "quote": (r[5] or {}).get("quote")} for r in rows}


def counts(conn, *, crystal=None, folder=None) -> dict[str, int]:
    """Сколько пунктов каждой причины можно принять группой."""
    return dict(conn.execute(f"SELECT ri.reason, count(*) {_ELIGIBLE} GROUP BY ri.reason",
                             _params(crystal=crystal, folder=folder)).fetchall())


def preview(conn, *, reason=None, crystal=None, folder=None) -> dict:
    """Список для подтверждения: пункты, которые apply примет, с названиями записей."""
    if reason is not None and reason not in review.REASONS:
        raise api.BadRequest(f"reason: one of {', '.join(review.REASONS)}")
    rows = conn.execute(
        f"SELECT ri.id, ri.record_id, ri.reason, rec.recommend, rec.reason, ar.payload->'label', rec.id {_ELIGIBLE} "
        "ORDER BY ri.created_at, ri.id", _params(reason=reason, crystal=crystal, folder=folder)).fetchall()
    items = [{"item": str(r[0]), "ref": f"atm:{r[1]}", "reason": r[2], "recommend": r[3], "why": r[4],
              "label": private.strip(lang.pick(r[5]) or "").strip() or f"atm:{r[1]}", "recommendation": str(r[6])}
             for r in rows]
    return {"items": items, "count": len(items)}


def _person(agent: str) -> None:
    if not isinstance(agent, str) or not agent.startswith("person:"):
        raise api.Forbidden(f"only a person (person:) accepts Catalyst's recommendations, not {agent}")


def _open_on(conn, revision_id) -> set[str]:
    return {str(r[0]) for r in conn.execute("SELECT id FROM review_item WHERE atom_revision_id = %s "
                                            "AND state IN ('queued', 'claimed')", (revision_id,))}


def apply(conn, items, *, agent: str, reason: str | None = None) -> dict:
    """Принять рекомендации, которые показал preview: items — [{item, recommendation}] с id показанной рекомендации.
    Если хоть одна из них с тех пор сменилась (обход опубликовал новую), не применяется ничего: api.Conflict
    recommendation_changed — человек решает по тому, что видел, и «принять» не становится «отклонить». Каждый пункт
    проверяется заново; не подходящий — в skipped с кодом. Ответ: {batch, applied: [{item, ref, status}], skipped}."""
    _person(agent)
    if (not isinstance(items, list) or not items
            or not all(isinstance(i, dict) and isinstance(i.get("item"), str)
                       and isinstance(i.get("recommendation"), str) for i in items)):
        raise api.BadRequest("items: a list of 1-500 {item, recommendation} pairs from the preview")
    if len(items) > 500:
        raise api.BadRequest("items: at most 500 pairs at once", code="too_many_chosen")
    try:
        shown = {str(uuid.UUID(i["item"])): str(uuid.UUID(i["recommendation"])) for i in items}
    except ValueError:
        raise api.BadRequest("items: item and recommendation ids (UUID) from the preview") from None
    wanted = list(shown)
    ok = {str(r[0]): r for r in conn.execute(
        f"SELECT ri.id, ri.record_id, ri.atom_revision_id, rec.recommend, rec.id {_ELIGIBLE}",
        _params(ids=wanted)).fetchall()}
    changed = [i for i, rec in shown.items() if i in ok and str(ok[i][4]) != rec]
    if changed:
        raise api.Conflict(f"Catalyst's advice changed since the list was shown for {len(changed)} item(s); "
                           "open the list again", code="recommendation_changed")
    batch = uuid7()
    with conn.transaction():
        records._ensure_agent(conn, agent)
        conn.execute("INSERT INTO review_batch (id, agent, reason) VALUES (%s, %s, %s)", (batch, agent, reason))
    applied, skipped = [], []
    for item in wanted:
        row = ok.get(item)
        if row is None:
            skipped.append({"item": item, "code": "not_eligible"})
            continue
        _, record_id, revision_id, recommend, _rec = row
        before = conn.execute("SELECT status FROM atom WHERE id = %s", (record_id,)).fetchone()[0]
        open_before = _open_on(conn, revision_id) - {item}
        try:
            out = review.resolve(conn, item, "confirmed" if recommend == "accept" else "refuted", agent=agent,
                                 note=NOTE)
        except review.ReviewError as e:
            skipped.append({"item": item, "code": e.code})
            continue
        closed = sorted(open_before - _open_on(conn, revision_id))
        conn.execute("INSERT INTO review_batch_item (batch_id, review_item_id, verification_id, record_id, "
                     "status_before, status_after, closed_items) VALUES (%s, %s, %s, %s, %s, %s, %s::uuid[])",
                     (batch, item, out["verification_id"], record_id, before, out["status"], closed))
        applied.append({"item": item, "ref": f"atm:{record_id}", "status": out["status"]})
    return {"batch": str(batch), "applied": applied, "skipped": skipped}


def changed_since(conn, record_id, status: str, revision_id, at: datetime | None) -> bool:
    """Менялась ли запись после решения: статус не тот, что оно оставило (status), сменился позже at или текст уже не
    тот, что в ревизии revision_id (authorship.text_stands)."""
    now, changed_at = conn.execute("SELECT status, status_changed_at FROM atom WHERE id = %s",
                                   (record_id,)).fetchone()
    n = conn.execute("SELECT n FROM atom_revision WHERE id = %s", (revision_id,)).fetchone()[0]
    return now != status or bool(changed_at and at and changed_at > at) \
        or not authorship.text_stands(conn, record_id, n)


@dataclass(frozen=True)
class Decided:
    """Решение, которое отменяют: вердикт, когда он поставлен, его пункт и статус записи до и после него."""
    verification: uuid.UUID
    at: datetime
    item: uuid.UUID
    revision: uuid.UUID
    before: str
    after: str
    closed: list


def decided(conn, batch, record=None) -> dict[uuid.UUID, list[Decided]]:
    """Решения пакета по записям, у каждой — по порядку времени; снятое раньше по одному сюда не попадает."""
    out: dict[uuid.UUID, list[Decided]] = {}
    for record_id, *one in conn.execute(
            "SELECT b.record_id, v.id, v.created_at, b.review_item_id, ri.atom_revision_id, b.status_before, "
            "b.status_after, b.closed_items FROM review_batch_item b JOIN review_item ri ON ri.id = b.review_item_id "
            "JOIN verification v ON v.id = b.verification_id WHERE b.batch_id = %s "
            "AND (%s::uuid IS NULL OR b.record_id = %s) AND NOT EXISTS (SELECT 1 FROM review_item u "
            "WHERE u.record_id = b.record_id AND u.details->>'undo_of' = v.id::text) ORDER BY v.created_at, v.id",
            (batch, record, record)).fetchall():
        out.setdefault(record_id, []).append(Decided(*one))
    return out


def _confirmed_since(conn, record_id, those: list[Decided]) -> bool:
    """Запись подтвердили ещё раз позже этих решений («Перепроверить», другая порция), и то решение не снято: статус
    стоит уже на нём."""
    return conn.execute(
        "SELECT 1 FROM verification v JOIN review_item ri ON ri.id = v.review_item_id WHERE ri.record_id = %s "
        f"AND v.outcome = 'confirmed' AND {review.sure_sql('v')} AND v.created_at > %s AND v.id <> ALL(%s::uuid[]) "
        "AND NOT EXISTS "
        "(SELECT 1 FROM review_item u WHERE u.record_id = ri.record_id AND u.details->>'undo_of' = v.id::text) LIMIT 1",
        (record_id, those[-1].at, [d.verification for d in those])).fetchone() is not None


def _make_room(conn, revision_id, reason: str, at: datetime) -> None:
    """Закрыть открытый пункт о том же, на его место встанет тихий (undo_of): второй открытый с той же причиной база не
    примет, и решение осталось бы неснятым. Он там после «Перепроверить» без ответа или после отмены другого вердикта;
    закрытый помнит свой undo_of. Вопрос человеку остаётся."""
    row = conn.execute("SELECT id FROM review_item WHERE atom_revision_id = %s AND reason = %s AND state = ANY(%s)",
                       (revision_id, reason, list(review.OPEN))).fetchone()
    if row is not None and review.lane(conn, row[0]) != "person":
        review._close(conn, row[0], "obsolete", at)


def take_back(conn, record_id, those: list[Decided], *, agent: str) -> dict[uuid.UUID, uuid.UUID] | None:
    """Снять решения с одной записи, в транзакции вызывающего: статус — какой был до первого, вопросы, которые решения
    задали сами, закрыты, решённое и попутно закрытое спрашивается заново (undo_of) о нынешнем тексте. Решения одной
    записи снимаются вместе: второе застало статус, который оставило первое. Ответ — прежний пункт → новый; None —
    запись с тех пор меняли, подтвердили ещё раз или на вопрос решения уже ответил человек: она остаётся, как есть."""
    records._ensure_agent(conn, agent)
    last = records._lock(conn, "atom", record_id)
    ids, end = [str(d.verification) for d in those], those[-1]
    answered = conn.execute("SELECT 1 FROM review_item WHERE record_id = %s AND state = 'done' "
                            "AND details->>'verification' = ANY(%s) LIMIT 1", (record_id, ids)).fetchone()
    if (answered or changed_since(conn, record_id, end.after, end.revision, end.at)
            or _confirmed_since(conn, record_id, those)):
        return None
    at = max(datetime.now(timezone.utc), last)
    conn.execute("UPDATE review_item SET state = 'obsolete', closed_at = %s WHERE record_id = %s AND state = ANY(%s) "
                 "AND details->>'verification' = ANY(%s)", (at, record_id, list(review.OPEN), ids))
    records.set_status_locked(conn, "atom", record_id, those[0].before, agent=agent, reason="review:undo", at=at)
    # пункты ставятся на нынешнюю ревизию: переименование тега правкой не считается
    text = conn.execute("SELECT id FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()[0]
    again: dict[uuid.UUID, uuid.UUID] = {}
    for one in those:
        old = [one.item, *(one.closed or [])]
        asked = {r[0]: r[1:] for r in conn.execute("SELECT id, reason, details, changeset_id FROM review_item "
                                                   "WHERE id = ANY(%s::uuid[])", (old,)).fetchall()}
        for item in old:
            if item not in asked:
                continue
            reason, details, changeset = asked[item]
            if item == one.item:
                _make_room(conn, text, reason, at)
            made = review.insert_item(conn, "atom", record_id, text, reason, changeset_id=changeset,
                                      details={**(details or {}), "undo_of": str(one.verification)}, agent=agent, at=at)
            if made:
                again[item] = made["id"]
        if one.item in again:
            conn.execute("UPDATE review_batch_item SET reopened_item = %s WHERE verification_id = %s",
                         (again[one.item], one.verification))
    return again


def _advise_again(conn, item, again) -> None:
    """Та же рекомендация на новом пункте: человек видит её снова."""
    conn.execute(
        "INSERT INTO catalyst_verdict (id, run_id, review_item_id, revision_id, kind, recommend, sure, reason, place, "
        "state, decided_at) SELECT %s, v.run_id, n.id, n.atom_revision_id, v.kind, v.recommend, v.sure, v.reason, "
        "v.place, 'published', now() FROM catalyst_verdict v JOIN review_item n ON n.id = %s "
        "WHERE v.review_item_id = %s AND v.kind = 'recommendation' AND v.state = 'published' "
        "ORDER BY v.created_at DESC LIMIT 1", (uuid7(), again, item))


def undo(conn, batch_id, *, agent: str) -> dict:
    """Отменить групповое решение человека или порцию прохода Каталиста (maintenance.verify): вернуть статусы записей,
    которые с тех пор не менялись, и поставить их пункты заново. Изменённая остаётся, как есть, и названа.
    Ответ: {batch, undone: [{item, ref, reopened}], skipped: [{item, ref, code}]}."""
    _person(agent)
    try:
        batch = uuid.UUID(str(batch_id))
    except ValueError:
        raise api.BadRequest(f"batch {batch_id!r}: a UUID is required") from None
    row = conn.execute("SELECT undone_at FROM review_batch WHERE id = %s", (batch,)).fetchone()
    if row is None:
        raise api.Missing(f"no group decision {batch}")
    if row[0] is not None:
        raise api.Conflict(f"the group decision {batch} is already undone", code="already_undone")
    undone, skipped = [], []
    for record_id, those in decided(conn, batch).items():
        try:
            with conn.transaction():
                again = take_back(conn, record_id, those, agent=agent)
                for one in those if again else ():
                    if one.item in again:
                        _advise_again(conn, one.item, again[one.item])
        except records.RecordError:            # прежний статус записи больше не подходит
            again = None
        for one in those:
            who = {"item": str(one.item), "ref": f"atm:{record_id}"}
            if again is None:
                skipped.append({**who, "code": "changed_since"})
            else:
                made = [again[i] for i in (one.item, *(one.closed or [])) if i in again]
                undone.append({**who, "reopened": [str(i) for i in made]})
    conn.execute("UPDATE review_batch SET undone_at = now() WHERE id = %s", (batch,))
    return {"batch": str(batch), "undone": undone, "skipped": skipped}
