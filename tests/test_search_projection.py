"""Поисковая проекция меняется атомарно с текущей ревизией и полностью перестраивается."""
import pytest

from amemo import db, lookup, records, search
from amemo.records import Item

AGENT = "model:claude"
HUMAN = "person:filipp"


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def entity(**extra):
    """Объект — атом предустановленного вида project."""
    return {"ref": "@project", "kind": "project", "key": "project",
            "label": {"ru": "Проект"}, "codes": ["ПР-1"], **extra}


def atom(**extra):
    return {"ref": "@fact", "kind": "fact", "key": "fact",
            "label": {"ru": "Ветровое давление"}, "summary_plain": {"ru": "Нормативное значение"},
            "codes": ["Вн-45", "Z50.0214"], "about": ["@project"], **extra}


def base(kb):
    return records.commit(kb, [Item("atom", entity()), Item("atom", atom())], agent=AGENT)


def projection(kb, key="fact"):
    """Проекция записи с ключом key (по умолчанию — атом fact)."""
    return kb.execute(
        "SELECT d.record_id, d.revision_id, d.content_hash, d.document, d.codes, d.updated_at "
        "FROM search_document d JOIN atom a ON a.id = d.record_id WHERE a.key = %s", (key,)).fetchone()


def test_commit_projects_atom_and_object(kb):
    result = base(kb)
    for item, key in zip(result.revisions, ("project", "fact")):
        row = projection(kb, key)
        assert str(row[0]) == str(item.record_id)
        assert str(row[1]) == str(item.revision_id)
        assert row[2] == item.content_hash
    atom_row = projection(kb)
    assert "Ветровое давление" in atom_row[3]
    assert atom_row[4] == ["z50.0214", "вн-45"]
    assert {r[0] for r in kb.execute("SELECT code FROM search_code WHERE record_id = %s",
                                     (atom_row[0],))} == set(atom_row[4])
    assert kb.execute("SELECT search_vector @@ to_tsquery('russian', 'ветрового') "
                      "FROM search_document WHERE record_id = %s", (atom_row[0],)).fetchone()[0]
    assert projection(kb, "project")[4] == ["пр-1"]
    assert {r[0] for r in kb.execute("SELECT DISTINCT target FROM search_document")} == {"atom"}


def test_pending_does_not_replace_current_until_accepted(kb):
    result = base(kb)
    record_id = result.revisions[1].record_id
    changed = {key: value for key, value in atom().items() if key != "ref"}
    changed.update(label={"ru": "Снеговая нагрузка"}, codes=["СН-1"], about=["atm:project"])
    pending = records.commit(kb, [Item("atom", changed, record_id=record_id, review_state="pending")], agent=AGENT)
    assert projection(kb)[0:2] == (record_id, result.revisions[1].revision_id)
    assert "Ветровое давление" in projection(kb)[3]
    records.decide(kb, "atom", pending.revisions[0].revision_id, True, agent=HUMAN)
    assert projection(kb)[0:2] == (record_id, pending.revisions[0].revision_id)
    assert "Снеговая нагрузка" in projection(kb)[3]
    assert projection(kb)[4] == ["сн-1"]


def test_declined_revision_keeps_previous_projection(kb):
    result = base(kb)
    record_id = result.revisions[1].record_id
    changed = {key: value for key, value in atom().items() if key != "ref"}
    changed.update(label={"ru": "Отклонённый текст"}, about=["ent:project"])         # ent: — псевдоним atm:
    pending = records.commit(kb, [Item("atom", changed, record_id=record_id, review_state="pending")], agent=AGENT)
    records.decide(kb, "atom", pending.revisions[0].revision_id, False, agent=HUMAN)
    assert projection(kb)[1] == result.revisions[1].revision_id
    assert projection(kb)[3].startswith("Ветровое давление")


def test_declined_new_record_leaves_no_search_projection(kb):
    pending = records.commit(kb, [Item("atom", atom(about=[]), review_state="pending")], agent=AGENT)
    assert projection(kb) is not None
    records.decide(kb, "atom", pending.revisions[0].revision_id, False, agent=HUMAN)
    assert projection(kb) is None
    assert kb.execute("SELECT count(*) FROM search_code").fetchone()[0] == 0
    assert lookup.history(kb, "atom", pending.revisions[0].record_id)[0]["n"] == 1


def test_status_change_does_not_rewrite_revision_projection(kb):
    result = base(kb)
    before = projection(kb)
    records.set_status(kb, "atom", result.revisions[1].record_id, "verified", agent=HUMAN)
    assert projection(kb) == before
    assert lookup.get(kb, "atom", result.revisions[1].record_id)["status"] == "verified"


def snapshot(kb):
    return kb.execute(
        "SELECT target, record_id, revision_id, content_hash, document, search_vector, codes, updated_at "
        "FROM search_document ORDER BY target, record_id").fetchall()


def test_rebuild_restores_exact_projection_and_is_idempotent(kb):
    base(kb)
    expected = snapshot(kb)
    revisions = kb.execute("SELECT count(*) FROM atom_revision").fetchone()[0]
    kb.execute("UPDATE search_document SET document = 'испорчено' WHERE target = 'atom'")
    kb.execute("DELETE FROM search_code WHERE record_id = (SELECT id FROM atom WHERE key = 'project')")
    assert search.rebuild_search(kb) == 2
    assert snapshot(kb) == expected
    assert search.rebuild_search(kb) == 2
    assert snapshot(kb) == expected
    assert kb.execute("SELECT count(*) FROM atom_revision").fetchone()[0] == revisions


def test_projection_failure_rolls_back_whole_changeset(kb, monkeypatch):
    def broken(*args, **kwargs):
        raise RuntimeError("проекция сломана")

    monkeypatch.setattr(search, "refresh_record", broken)
    with pytest.raises(RuntimeError, match="проекция сломана"):
        base(kb)
    assert kb.execute("SELECT count(*) FROM changeset").fetchone()[0] == 0
    assert kb.execute("SELECT count(*) FROM atom").fetchone()[0] == 0
    assert kb.execute("SELECT count(*) FROM search_document").fetchone()[0] == 0


def test_rejected_changeset_has_no_projection(kb):
    records.reject(kb, agent=AGENT, check_report={"level": 1})
    assert kb.execute("SELECT count(*) FROM search_document").fetchone()[0] == 0
