"""Построители для тестов объединения записей (план 2026-12-15-amemo-duplicates, задачи 6–10)."""
import uuid

from amemo import records

MODEL, PERSON = "model:cowork", "person:owner"
OWNER = {"kind": "person", "label": {"ru": "Пальчиковский В.В."}}


def put(pg, body, agent=MODEL, crystal=None, status=None) -> uuid.UUID:
    item = records.Item("atom", body, status=status)
    return records.commit(pg, [item], agent=agent, crystal=crystal).revisions[0].record_id


def edit(pg, record_id, body, agent=MODEL) -> int:
    return records.commit(pg, [records.Item("atom", body, record_id)], agent=agent).revisions[0].n


def link(pg, rel, src, dst, agent=MODEL) -> uuid.UUID:
    return records.commit(pg, [], [{"rel": rel, "src": f"atm:{src}", "dst": f"atm:{dst}"}], agent=agent).links[0]


def status(pg, record_id) -> str:
    return pg.execute("SELECT status FROM atom WHERE id = %s", (record_id,)).fetchone()[0]


def retired_at(pg, link_id):
    return pg.execute("SELECT retired_at FROM link WHERE id = %s", (link_id,)).fetchone()[0]


def active_links(pg, record_id) -> list[tuple]:
    return sorted(pg.execute("SELECT rel, src_atom, dst_atom FROM link WHERE retired_at IS NULL "
                             "AND (src_atom = %s OR dst_atom = %s)", (record_id, record_id)).fetchall())


def owner_pair(pg):
    """Случай владельца: два человека с одним названием, разными ключами и разными верными описаниями."""
    a = put(pg, {**OWNER, "key": "palchikovsky_vv", "summary_plain": {"ru": "Главный инженер проекта."}})
    b = put(pg, {**OWNER, "key": "palchikovsky", "summary_plain": {"ru": "Подписал акт приёмки."}})
    return a, b


def checked_pair(pg, status="auto_verified"):
    """Случай владельца, но обе записи уже прошли автопроверку: только такие объединяет модель (C1 рецензии)."""
    a = put(pg, {**OWNER, "key": "palchikovsky_vv", "summary_plain": {"ru": "Главный инженер проекта."}}, status=status)
    b = put(pg, {**OWNER, "key": "palchikovsky", "summary_plain": {"ru": "Подписал акт приёмки."}}, status=status)
    return a, b
