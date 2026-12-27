"""Групповое принятие рекомендаций Каталиста и его отмена (спецификация 2026-12-15-amemo-catalyst-review-design,
раздел 2; план того же дня, Р5).

Рекомендация (catalyst_verdict, kind recommendation, published) сама ничего не меняет. Человек принимает «уверенные»
одной кнопкой: сначала видит список (preview), потом подтверждает именно эти пункты (apply) — каждый проверяется
заново и решается обычным review.resolve от его имени. Пакет помнит статус записи до и после и пункты, которые решение
попутно закрыло, — отмена (undo) возвращает статус и ставит пункты заново на ту же ревизию, с той же рекомендацией.
Вердикты не удаляются: в истории видно и решение, и отмену.

Не принимаются группой: semantic (его проверяет Каталист), high_risk (ошибка дорого стоит — спецификация), edit,
imported, divergence (решают ревизию, а не статус; их отмена небезопасна), audit и calibration (они проверяют
вердикты, в том числе вердикты самого Каталиста: только по одному, человеком) и пункты ждущей ревизии.
"""
from __future__ import annotations

import uuid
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
    "AND ri.created_by <> 'model:keeper' "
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
    ревизии revision_id. A tag rename, before the decision or after it, is not a change of the record: the text
    revision under the current head must be the text revision under the one that was decided."""
    now, changed_at = conn.execute("SELECT status, status_changed_at FROM atom WHERE id = %s",
                                   (record_id,)).fetchone()
    text = authorship.text_head(conn, record_id)
    decided = conn.execute(f"SELECT {authorship.text_revision_sql('r.atom_id', 'r.n')} FROM atom_revision r "
                           "WHERE r.id = %s", (revision_id,)).fetchone()
    return now != status or bool(changed_at and at and changed_at > at) or text is None or decided is None \
        or text[0] != decided[0]


def undo(conn, batch_id, *, agent: str) -> dict:
    """Отменить групповое решение: вернуть статусы записей, которые с тех пор не менялись, и поставить их пункты
    заново. Ответ: {batch, undone: [{item, ref, reopened}], skipped: [{item, code}]}."""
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
    rows = conn.execute(
        "SELECT b.review_item_id, b.verification_id, b.record_id, b.status_before, b.status_after, b.closed_items, "
        "ri.reason, ri.atom_revision_id, ri.details, ri.changeset_id, v.created_at "
        "FROM review_batch_item b JOIN review_item ri ON ri.id = b.review_item_id "
        "JOIN verification v ON v.id = b.verification_id WHERE b.batch_id = %s ORDER BY ri.created_at, ri.id",
        (batch,)).fetchall()
    undone, skipped = [], []
    for item, verification, record_id, before, after, closed, reason, revision_id, details, changeset, at in rows:
        with conn.transaction():
            records._ensure_agent(conn, agent)
            last = records._lock(conn, "atom", record_id)
            now = max(datetime.now(timezone.utc), last)
            current = conn.execute("SELECT id FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()
            if changed_since(conn, record_id, after, revision_id, at):
                skipped.append({"item": str(item), "code": "changed_since"})
                continue
            revision_id = current[0]                        # the items come back on the current revision
            records.set_status_locked(conn, "atom", record_id, before, agent=agent, reason="review:undo", at=now)
            again = review.insert_item(conn, "atom", record_id, revision_id, reason, changeset_id=changeset,
                                       details={**(details or {}), "undo_of": str(verification)}, agent=agent, at=now)
            reopened = [again["id"]] if again else []
            for old in closed or []:
                o = conn.execute("SELECT reason, details, changeset_id FROM review_item WHERE id = %s",
                                 (old,)).fetchone()
                extra = review.insert_item(conn, "atom", record_id, revision_id, o[0], changeset_id=o[2],
                                           details={**(o[1] or {}), "undo_of": str(verification)}, agent=agent, at=now)
                if extra:
                    reopened.append(extra["id"])
            if again:
                # та же рекомендация на новом пункте: человек видит её снова
                conn.execute(
                    "INSERT INTO catalyst_verdict (id, run_id, review_item_id, revision_id, kind, recommend, sure, "
                    "reason, place, state, decided_at) SELECT %s, run_id, %s, revision_id, kind, recommend, sure, "
                    "reason, place, 'published', now() FROM catalyst_verdict WHERE review_item_id = %s "
                    "AND kind = 'recommendation' AND state = 'published' ORDER BY created_at DESC LIMIT 1",
                    (uuid7(), again["id"], item))
                conn.execute("UPDATE catalyst_verdict SET revision_id = %s WHERE review_item_id = %s",
                             (revision_id, again["id"]))
                conn.execute("UPDATE review_batch_item SET reopened_item = %s WHERE batch_id = %s "
                             "AND review_item_id = %s", (again["id"], batch, item))
            undone.append({"item": str(item), "ref": f"atm:{record_id}", "reopened": [str(i) for i in reopened]})
    conn.execute("UPDATE review_batch SET undone_at = now() WHERE id = %s", (batch,))
    return {"batch": str(batch), "undone": undone, "skipped": skipped}
