"""Миграция 0036, часть 1: ключ уникален внутри кристалла, одно содержимое файла — у двух объектов, причина
divergence (план 2026-12-14-amemo-crystal-sync, задача 1)."""
import pytest

from amemo import crystals, db, lookup, objects, records
from amemo.ids import uuid7
from amemo.records import Item, RecordError, commit

AGENT = "model:claude"
PERSON = "person:ann"


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def doc(key: str, label: str = "Документ") -> dict:
    return {"kind": "document", "key": key, "label": {"ru": label}}


def test_same_key_lives_in_two_crystals_and_resolution_prefers_the_crystal(kb):
    team = crystals.create(kb, "Команда", agent=PERSON)["id"]
    main = commit(kb, [Item("atom", doc("kb14", "Личная"))], agent=AGENT).revisions[0].record_id
    other = commit(kb, [Item("atom", doc("kb14", "Командная"))], agent=AGENT, crystal=team).revisions[0].record_id
    assert main != other
    assert records.resolve(kb, "atm:kb14")[1] == main
    assert records.resolve(kb, "atm:kb14", team)[1] == other
    assert lookup.by_key(kb, "atom", "kb14") == f"atm:{main}"
    assert lookup.by_key(kb, "atom", "kb14", team) == f"atm:{other}"


def test_a_link_by_key_resolves_inside_the_crystal_of_the_batch(kb):
    team = crystals.create(kb, "Команда", agent=PERSON)["id"]
    commit(kb, [Item("atom", doc("kb14", "Личная"))], agent=AGENT)
    made = commit(kb, [Item("atom", {**doc("kb14", "Командная"), "ref": "@a"}),
                       Item("atom", {**doc("kb15", "Другая"), "ref": "@b"})], agent=AGENT, crystal=team)
    team_kb14 = made.revisions[0].record_id
    linked = commit(kb, [], [{"rel": "see_also", "src": "atm:kb15", "dst": "atm:kb14"}], agent=AGENT, crystal=team)
    dst = kb.execute("SELECT dst_atom FROM link WHERE id = %s", (linked.links[0],)).fetchone()[0]
    assert dst == team_kb14


def test_key_is_still_unique_inside_one_crystal(kb):
    commit(kb, [Item("atom", doc("kb14"))], agent=AGENT)
    with pytest.raises(RecordError, match="already taken by another record in this crystal"):
        commit(kb, [Item("atom", doc("kb14", "Другая"))], agent=AGENT)


def test_upload_of_known_content_returns_the_existing_object(kb, store, tmp_path):
    f = tmp_path / "a.txt"
    f.write_text("одно содержимое", encoding="utf-8")
    g = tmp_path / "b.txt"
    g.write_text("одно содержимое", encoding="utf-8")
    first = objects.ingest(kb, store, tmp_path, "a.txt", agent=AGENT)
    again = objects.ingest(kb, store, tmp_path, "b.txt", agent=AGENT)
    assert again.object_id == first.object_id and not again.created
    assert kb.execute("SELECT count(*) FROM object_version WHERE digest = %s", (first.digest,)).fetchone()[0] == 1


def test_two_objects_may_share_content_and_the_text_stays_for_the_other(kb):
    """Второй объект с тем же digest (так его вставляет применение порции) допустим; текст файла — по содержимому:
    удаление одного объекта (как sync.purge — только при отсутствии версий с этим digest) текст не трогает."""
    digest = "sha256:" + "cd" * 32
    ids = [uuid7(), uuid7()]
    for object_id in ids:
        kb.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'file', 'a.pdf', now())",
                   (object_id,))
        kb.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                   "VALUES (%s, 'file', 1, %s, 1, now())", (object_id, digest))
    kb.execute("INSERT INTO object_text (digest, page, text) VALUES (%s, 1, 'страница')", (digest,))
    with kb.transaction():                      # как sync.purge: триггеры неизменяемости — только на эту транзакцию
        for table in ("object", "object_version"):
            kb.execute(f"ALTER TABLE {table} DISABLE TRIGGER USER")
        kb.execute("DELETE FROM object_version WHERE object_id = %s", (ids[0],))
        kb.execute("DELETE FROM object WHERE id = %s", (ids[0],))
        kb.execute("SELECT set_config('amemo.text_forget', 'on', true)")      # текст — не кэш (0070)
        kb.execute("DELETE FROM object_text t WHERE NOT EXISTS (SELECT 1 FROM object_version v "
                   "WHERE v.digest = t.digest)")
        for table in ("object", "object_version"):
            kb.execute(f"ALTER TABLE {table} ENABLE TRIGGER USER")
    assert kb.execute("SELECT text FROM object_text WHERE digest = %s AND page = 1", (digest,)).fetchone() == \
        ("страница",)


def test_divergence_is_a_review_reason(kb):
    from amemo import model_v1, review
    assert "divergence" in review.REASONS
    assert model_v1.ReviewReason("divergence")
    rev = commit(kb, [Item("atom", doc("kb14"))], agent=AGENT).revisions[0]
    item = review.insert_item(kb, "atom", rev.record_id, rev.revision_id, "divergence", changeset_id=None,
                              details={}, agent=AGENT, at=kb.execute("SELECT now()").fetchone()[0])
    assert item["reason"] == "divergence"
