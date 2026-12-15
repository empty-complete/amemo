"""Автоматическое объединение явных дубликатов (план 2026-12-15-amemo-duplicates, решение 7): каждое условие а–з
своим тестом. Обход — duplicates.scan; по умолчанию настройка auto_merge включена."""
import pytest
from psycopg.types.json import Jsonb

from amemo import crystals, db, duplicates, lookup, merges, records
from amemo.maintenance import runs
from merge_support import OWNER, PERSON, checked_pair, edit, link, put as put_any, status



def put(kb, body, agent="model:cowork", crystal=None, status="auto_verified"):
    """Запись модели, уже прошедшая автопроверку: только такие объединяет модель (C1 рецензии)."""
    return put_any(kb, body, agent=agent, crystal=crystal, status=status)

@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def merged(kb) -> int:
    return kb.execute("SELECT count(*) FROM record_merge WHERE undone_at IS NULL").fetchone()[0]


def queued(kb) -> int:
    return kb.execute("SELECT count(*) FROM review_item WHERE reason = 'duplicate' "
                      "AND state IN ('queued', 'claimed')").fetchone()[0]


def test_owner_pair_is_merged_and_can_be_undone(kb):
    a, b = checked_pair(kb)
    for x in (a, b):                                      # ревизия 2 — миграция в атомы, тоже модель
        body = lookup.get(kb, "atom", x)
        edit(kb, x, {k: body[k] for k in ("kind", "label", "key", "summary_plain")} | {"tags": ["люди"]},
             agent="model:amemo-migration")
    out = duplicates.scan(kb)
    assert out["pairs"] == 1 and len(out["merged"]) == 1 and out["queued"] == []
    [m] = out["merged"]
    assert (m["survivor"], m["retired"]) == (f"atm:{a}", f"atm:{b}")
    assert status(kb, b) == "superseded"
    text = lookup.get(kb, "atom", a)["summary_plain"]["ru"]
    assert "Главный инженер проекта." in text and "Подписал акт приёмки." in text
    row = kb.execute("SELECT auto, rule, agent FROM record_merge WHERE id = %s", (m["id"],)).fetchone()
    assert row == (True, "same_name", "model:catalyst")
    reason = kb.execute("SELECT c.reason FROM record_merge m JOIN changeset c ON c.id = m.changeset_id "
                        "WHERE m.id = %s", (m["id"],)).fetchone()[0]
    assert reason == f"Catalyst merged an obvious duplicate: atm:{b} into atm:{a}"
    merges.undo(kb, m["id"], agent=PERSON)
    assert status(kb, b) == "auto_verified"


def test_a_setting_off_only_queues(kb):
    checked_pair(kb)
    runs.set_flags(kb, auto_merge=False)
    out = duplicates.scan(kb)
    assert out["merged"] == [] and len(out["queued"]) == 1 and merged(kb) == 0


def test_a_team_server_never_merges(kb):
    checked_pair(kb)
    kb.execute("INSERT INTO meta (key, value) VALUES ('team', %s)", (Jsonb({"since": "2026-12-15T00:00:00Z"}),))
    assert duplicates.auto_setting(kb) is False
    out = duplicates.scan(kb, auto=True)
    assert out["merged"] == [] and len(out["queued"]) == 1


def test_b_other_crystal_is_not_a_pair(kb):
    put(kb, dict(OWNER))
    work = crystals.create(kb, "Работа", agent=PERSON)["id"]
    put(kb, dict(OWNER), crystal=work)
    assert duplicates.scan(kb) == {"pairs": 0, "merged": [], "queued": [], "skipped": 0}


def test_c_other_kind_or_a_note_is_not_a_pair(kb):
    put(kb, dict(OWNER))
    put(kb, {"kind": "organization", "label": {"ru": "Пальчиковский В.В."}})
    put(kb, {"kind": "note", "label": {"ru": "Совещание"}, "body": {"ru": "Сроки."}})
    put(kb, {"kind": "note", "label": {"ru": "Совещание"}, "body": {"ru": "Бюджет."}})
    assert duplicates.scan(kb)["pairs"] == 0


def test_d_initials_only_queue(kb):
    put(kb, dict(OWNER))
    put(kb, {"kind": "person", "label": {"ru": "В. В. Пальчиковский"}})
    out = duplicates.scan(kb)
    assert out["merged"] == [] and [q["rule"] for q in out["queued"]] == ["initials"]


def test_e_record_edited_by_a_person_is_not_merged(kb):
    a, b = checked_pair(kb)
    edit(kb, b, {**OWNER, "summary_plain": {"ru": "Подписал акт приёмки 12 мая."}}, agent=PERSON)
    out = duplicates.scan(kb)
    assert out["merged"] == [] and len(out["queued"]) == 1


def test_e_record_created_by_a_person_is_not_merged(kb):
    put(kb, dict(OWNER))
    put(kb, dict(OWNER), agent=PERSON)
    assert duplicates.scan(kb)["merged"] == []


def test_e_record_verified_by_a_person_is_not_merged(kb):
    a, b = checked_pair(kb)
    records.set_status(kb, "atom", a, "verified", agent=PERSON)
    assert duplicates.scan(kb)["merged"] == []


def test_f_pending_revision_blocks(kb):
    a, b = checked_pair(kb)
    records.commit(kb, [records.Item("atom", {**OWNER, "summary_plain": {"ru": "Иное."}}, b, review_state="pending")],
                   agent="model:other")
    assert duplicates.scan(kb)["merged"] == []


def test_g_distinct_pair_is_skipped(kb):
    a, b = checked_pair(kb)
    duplicates.mark_distinct(kb, a, b, agent=PERSON, reason="Father and son.")
    assert duplicates.scan(kb) == {"pairs": 0, "merged": [], "queued": [], "skipped": 0}


def test_g_undone_pair_is_not_merged_again(kb):
    a, b = checked_pair(kb)
    [m] = duplicates.scan(kb)["merged"]
    merges.undo(kb, m["id"], agent=PERSON)
    out = duplicates.scan(kb)
    assert out["merged"] == [] and len(out["queued"]) == 1


def test_h_contradicting_numbers_queue(kb):
    put(kb, {**OWNER, "summary_plain": {"ru": "Родился в 1961 году."}})
    put(kb, {**OWNER, "summary_plain": {"ru": "Родился в 1958 году."}})
    assert duplicates.scan(kb)["merged"] == []


def test_h_same_numbers_do_not_block(kb):
    put(kb, {**OWNER, "summary_plain": {"ru": "Родился в 1961 году."}})
    put(kb, {**OWNER, "summary_plain": {"ru": "С 1961 года, инженер."}})
    assert len(duplicates.scan(kb)["merged"]) == 1


def test_h_contradicts_link_queues(kb):
    a, b = checked_pair(kb)
    link(kb, "contradicts", a, b)
    assert duplicates.contradiction(kb, a, b) == "contradicts"
    assert duplicates.scan(kb)["merged"] == []


def test_two_notes_with_one_title_are_not_found(kb):
    put(kb, {"kind": "note", "label": {"ru": "Итоги недели"}, "body": {"ru": "А."}})
    put(kb, {"kind": "note", "label": {"ru": "Итоги недели"}, "body": {"ru": "Б."}})
    assert duplicates.pairs(kb) == []


def test_scan_is_idempotent(kb):
    put(kb, dict(OWNER))
    put(kb, {"kind": "person", "label": {"ru": "Пальчиковский"}})
    first = duplicates.scan(kb)
    second = duplicates.scan(kb)
    assert len(first["queued"]) == 1 and second["queued"] == [] and second["skipped"] == 1
    assert queued(kb) == 1


# --- C1 рецензии: модель не обходит проверку человеком ---

def _item(kb, record_id, reason):
    from amemo import review
    rev = kb.execute("SELECT id FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()[0]
    kb.execute("INSERT INTO agent (id) VALUES ('model:cowork') ON CONFLICT DO NOTHING")
    return review.insert_item(kb, "atom", record_id, rev, reason, changeset_id=None, details={}, agent="model:cowork",
                              at=kb.execute("SELECT now()").fetchone()[0])["id"]


def _open(kb, record_id):
    return [r for (r,) in kb.execute("SELECT reason FROM review_item WHERE record_id = %s "
                                     "AND state IN ('queued', 'claimed') ORDER BY reason", (record_id,))]


def test_c1_a_record_waiting_for_a_person_is_not_merged(kb):
    put(kb, dict(OWNER))
    b = put(kb, dict(OWNER), status="needs_review")
    _item(kb, b, "high_risk")
    out = duplicates.scan(kb, auto=True)
    assert out["merged"] == [] and status(kb, b) == "needs_review"
    assert "high_risk" in _open(kb, b)


def test_c1_a_draft_is_not_merged(kb):
    put(kb, dict(OWNER))
    b = put(kb, dict(OWNER), status="draft")
    assert duplicates.scan(kb, auto=True)["merged"] == [] and status(kb, b) == "draft"


def test_c1_an_open_item_of_any_reason_blocks_a_model_merge(kb):
    a, b = checked_pair(kb)
    item = _item(kb, a, "audit")
    with pytest.raises(merges.MergeError) as e:
        merges.merge(kb, a, b, agent="model:catalyst", auto=True, rule="same_name")
    assert e.value.code == "merge_not_clear" and e.value.why == "review_item"
    assert kb.execute("SELECT state FROM review_item WHERE id = %s", (item,)).fetchone()[0] == "queued"
    assert status(kb, b) == "auto_verified"


def test_c1_a_model_merge_never_raises_the_survivor_status(kb):
    a, b = checked_pair(kb)
    records.set_status(kb, "atom", a, "verified", agent="model:verifier")
    done = merges.merge(kb, a, b, agent="model:catalyst", auto=True, rule="same_name")
    assert status(kb, a) == "auto_verified"
    merges.undo(kb, done["id"], agent=PERSON)
    assert status(kb, a) == "verified" and status(kb, b) == "auto_verified"
