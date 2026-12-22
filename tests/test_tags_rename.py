"""Переименование и объединение тега во всех записях личных кристаллов (amemo/tags.py, rename) на настоящей базе.
Спецификация 2026-12-21-amemo-tag-management-design, разделы «Правила имён», «Как это пишется», «Записи, которые не
меняются»."""
import threading
import unicodedata
import uuid

import pytest
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from amemo import check, crystals, db, records, review, tags, verbatim
from amemo.check import Proposal
from amemo.ids import uuid7
from check_support import CHECK_PACK, PDF, atom, source_pdf
from conftest import app_connect

PERSON = "person:ann"
MODEL = "model:writer"
STATUSES = ("draft", "needs_review", "auto_verified", "verified", "rejected", "deprecated", "superseded")


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_PACKS", str(CHECK_PACK))
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setattr(review, "AUDIT_RATE", 0.0)
    db.prepare(pg)
    return pg


def note(text: str, tagged, **extra) -> dict:
    return {"kind": "note", "label": {"ru": text}, "summary_plain": {"ru": text}, "tags": list(tagged), **extra}


def put(kb, *bodies, agent=MODEL, status=None, crystal=None) -> list[uuid.UUID]:
    done = records.commit(kb, [records.Item("atom", b, status=status) for b in bodies], agent=agent, crystal=crystal)
    return [r.record_id for r in done.revisions]


def many(kb, n: int, tag: str) -> list[uuid.UUID]:
    return put(kb, *[note(f"{tag} {i}", [tag]) for i in range(n)])


def head(kb, record_id) -> tuple[int, dict]:
    return kb.execute("SELECT n, payload FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()


def revisions(kb) -> int:
    return kb.execute("SELECT count(*) FROM atom_revision").fetchone()[0]


def tag_changesets(kb) -> list[tuple]:
    return kb.execute("SELECT agent, reason, check_report FROM changeset "
                      "WHERE check_report->>'format' = 'amem.tags/1' ORDER BY created_at, id").fetchall()


def test_rename_writes_one_revision_per_record(kb):
    ids = many(kb, 3, "yfxer")
    got = tags.rename(kb, "yfxer", "научка", agent=PERSON)
    assert got == {"from": "yfxer", "to": "научка", "merged": False, "changed": 3, "links_retired": 0, "skipped": []}
    for record_id in ids:
        n, payload = head(kb, record_id)
        assert n == 2 and payload["tags"] == ["научка"]
        assert kb.execute("SELECT payload->'tags' FROM atom_revision WHERE atom_id = %s AND n = 1",
                          (record_id,)).fetchone()[0] == ["yfxer"]
    assert tag_changesets(kb) == [(PERSON, "tag rename: #yfxer → #научка",
                                   {"format": "amem.tags/1", "from": "yfxer", "to": "научка"})]


def test_merge_into_a_tag_that_exists_ends(kb):
    old = many(kb, 450, "yfxer")
    kept = many(kb, 300, "научка")
    both = put(kb, note("обе метки", ["научка", "yfxer"]))[0]
    before = revisions(kb)
    got = tags.rename(kb, "yfxer", "научка", agent=PERSON, merge=True)
    assert got["changed"] == 451 and got["merged"] is True and got["to"] == "научка"
    assert revisions(kb) == before + 451
    assert len(tag_changesets(kb)) == 3                                   # пачки по 200
    assert kb.execute("SELECT count(*) FROM atom_current WHERE payload->'tags' @> '[\"yfxer\"]'").fetchone()[0] == 0
    assert all(head(kb, r)[0] == 1 for r in kept)
    assert all(head(kb, r)[1]["tags"] == ["научка"] for r in old[:3])
    assert head(kb, both)[1]["tags"] == ["научка"]


def test_merge_needs_the_target_the_person_saw(kb):
    many(kb, 2, "yfxer")
    many(kb, 3, "Научка")
    before = revisions(kb)
    with pytest.raises(tags.TagError) as e:
        tags.rename(kb, "yfxer", "научка", agent=PERSON)
    assert e.value.code == "exists" and e.value.target == {"tag": "Научка", "count": 3, "change": 2, "stay": 0}
    with pytest.raises(tags.TagError) as e:
        tags.rename(kb, "yfxer", "научка", agent=PERSON, merge=True)        # подтверждена не та цель
    assert e.value.code == "exists"
    assert revisions(kb) == before
    got = tags.rename(kb, "yfxer", "Научка", agent=PERSON, merge=True)
    assert got["merged"] is True and got["to"] == "Научка" and got["changed"] == 2


def test_target_is_the_exact_tag_or_the_most_used_twin(kb):
    many(kb, 1, "yfxer")
    many(kb, 2, "Научка")
    many(kb, 5, "НАУЧКА")
    with pytest.raises(tags.TagError) as e:
        tags.rename(kb, "yfxer", "научка", agent=PERSON)
    assert e.value.target == {"tag": "НАУЧКА", "count": 5, "change": 1, "stay": 0}
    with pytest.raises(tags.TagError) as e:
        tags.rename(kb, "yfxer", "Научка", agent=PERSON)
    assert e.value.target == {"tag": "Научка", "count": 2, "change": 1, "stay": 0}
    tags.rename(kb, "yfxer", "Научка", agent=PERSON, merge=True)
    counts = tags._counts(kb)
    assert counts["Научка"] == 3 and counts["НАУЧКА"] == 5


def test_the_tag_itself_is_never_its_own_target(kb):
    many(kb, 3, "наука")
    many(kb, 1, "НАУКА")
    with pytest.raises(tags.TagError) as e:
        tags.rename(kb, "наука", "Наука", agent=PERSON)
    assert e.value.code == "exists" and e.value.target == {"tag": "НАУКА", "count": 1, "change": 3, "stay": 0}


def test_existing_target_may_break_the_name_rule(kb):
    many(kb, 1, "a")
    many(kb, 1, "b")
    many(kb, 1, "проект/кампус")
    many(kb, 1, "два слова")
    assert tags.rename(kb, "a", "проект/кампус", agent=PERSON, merge=True)["changed"] == 1
    with pytest.raises(tags.TagError) as e:            # the text would read «#два слова» as #два
        tags.rename(kb, "b", "#два слова", agent=PERSON, merge=True)
    assert e.value.code == "unwritable" and e.value.target["tag"] == "два слова"
    assert tags.rename(kb, "два слова", "два_слова", agent=PERSON)["changed"] == 1   # renamed first, it is a target
    assert tags.rename(kb, "b", "два_слова", agent=PERSON, merge=True)["changed"] == 1
    many(kb, 1, "c")
    with pytest.raises(tags.TagError) as e:
        tags.rename(kb, "c", "a/b", agent=PERSON)
    assert e.value.code == "invalid"


def test_case_only_rename_and_same_name(kb):
    [r] = many(kb, 1, "наука")
    assert tags.rename(kb, "наука", "Наука", agent=PERSON)["changed"] == 1
    assert head(kb, r)[1]["tags"] == ["Наука"]
    before = revisions(kb)
    got = tags.rename(kb, "Наука", " #Наука ", agent=PERSON)
    assert got["changed"] == 0 and got["merged"] is False and revisions(kb) == before


def test_unknown_tag(kb):
    with pytest.raises(tags.TagError) as e:
        tags.rename(kb, "нет", "да", agent=PERSON)
    assert e.value.code == "not_found"


def test_only_a_person(kb):
    many(kb, 1, "a")
    with pytest.raises(PermissionError):
        tags.rename(kb, "a", "b", agent=MODEL)


def test_status_stays_for_every_status(kb):
    ids = {s: put(kb, note(f"запись {s}", ["yfxer"]), status=s)[0] for s in STATUSES}
    logged = kb.execute("SELECT count(*) FROM status_log").fetchone()[0]
    assert tags.rename(kb, "yfxer", "научка", agent=PERSON)["changed"] == len(STATUSES)
    for s, record_id in ids.items():
        assert kb.execute("SELECT status FROM atom WHERE id = %s", (record_id,)).fetchone()[0] == s
    assert kb.execute("SELECT count(*) FROM status_log").fetchone()[0] == logged


def test_open_review_items_move_with_their_time(kb):
    [r] = put(kb, note("черновик модели", ["yfxer"]))
    old = kb.execute("SELECT id FROM atom_current WHERE atom_id = %s", (r,)).fetchone()[0]
    cs = kb.execute("SELECT changeset_id FROM atom_current WHERE atom_id = %s", (r,)).fetchone()[0]
    with kb.transaction():
        for reason in ("semantic", "warning"):
            review.insert_item(kb, "atom", r, old, reason, changeset_id=cs, details={"why": reason}, agent=MODEL,
                               at=records._now())
    before = kb.execute("SELECT reason, details, changeset_id, created_by, created_at FROM review_item "
                        "WHERE record_id = %s ORDER BY reason", (r,)).fetchall()
    tags.rename(kb, "yfxer", "научка", agent=PERSON)
    new = kb.execute("SELECT id FROM atom_current WHERE atom_id = %s", (r,)).fetchone()[0]
    moved = kb.execute("SELECT reason, details, changeset_id, created_by, created_at FROM review_item "
                       "WHERE record_id = %s AND atom_revision_id = %s AND state = 'queued' ORDER BY reason",
                       (r, new)).fetchall()
    assert moved == before
    assert {s for (s,) in kb.execute("SELECT state FROM review_item WHERE atom_revision_id = %s", (old,))} == \
        {"obsolete"}
    assert kb.execute("SELECT count(*) FROM review_item WHERE record_id = %s", (r,)).fetchone()[0] == 4


def test_source_verdicts_and_the_vector_are_copied(kb, store, docs):
    page = "Ветровой район II: w0 = 0,30 кПа"
    body = atom("@a", label={"ru": "Нормативное ветровое давление района II"}, tags=["yfxer"],
                sources=[source_pdf(PDF, 2, page)])
    done = check.submit(kb, store, docs, [Proposal("atom", body)], agent=MODEL)
    [rec] = done.records
    r, old = rec["record_id"], rec["revision_id"]
    model = uuid7()
    kb.execute("INSERT INTO embedding_model (id, name, version, dims, backend, active, created_at) "
               "VALUES (%s, 'test', '1', 3, 'test', false, now())", (model,))
    kb.execute("INSERT INTO embedding (target, revision_id, model_id, dims, text_hash, vec, created_at) "
               "VALUES ('atom', %s, %s, 3, 'h1', '[1,2,3]'::halfvec, now())", (old, model))
    tags.rename(kb, "yfxer", "научка", agent=PERSON)
    new = kb.execute("SELECT id FROM atom_current WHERE atom_id = %s", (r,)).fetchone()[0]
    assert new != old
    columns = "SELECT verdict, page, anchor, checked_at FROM source WHERE atom_revision_id = %s ORDER BY position"
    was = kb.execute(columns, (old,)).fetchall()
    assert was[0][0] == "ok" and kb.execute(columns, (new,)).fetchall() == was
    assert kb.execute("SELECT text_hash, vec::text FROM embedding WHERE revision_id = %s", (new,)).fetchone() == \
        ("h1", "[1,2,3]")


def test_skipped_records_are_left_alone_and_counted(kb, monkeypatch):
    plain = many(kb, 2, "yfxer")
    [waiting] = many(kb, 1, "yfxer")
    records.commit(kb, [records.Item("atom", note("правка модели", ["yfxer", "x"]), waiting, review_state="pending")],
                   agent=MODEL)
    [broken] = many(kb, 1, "yfxer")
    [shared] = many(kb, 1, "yfxer")
    work = crystals.create(kb, "Команда", agent=PERSON)["id"]
    crystals.move(kb, work, [f"atm:{shared}"], agent=PERSON)
    kb.execute("INSERT INTO remote (id, name, url, token, token_id, crystal, crystal_name, role, member, state) "
               "VALUES (%s, 'team', 'http://127.0.0.1:8767', 'amt_x', %s, %s, 'Команда', 'member', %s, "
               "'connected')", (uuid7(), uuid7(), work, uuid7()))
    real = records._prepare_body

    def failing(conn, plan, refs):
        if plan.record_id == broken:
            raise records.RecordError("broken on purpose")
        return real(conn, plan, refs)

    monkeypatch.setattr(records, "_prepare_body", failing)
    counts = {r: head(kb, r)[0] for r in (waiting, broken, shared)}
    got = tags.rename(kb, "yfxer", "научка", agent=PERSON)
    assert got["changed"] == 2
    assert got["skipped"] == [{"why": "invalid", "count": 1}, {"why": "pending", "count": 1},
                              {"why": "team", "count": 1, "crystal": "Команда", "crystal_id": str(work)}]
    assert {r: head(kb, r)[0] for r in counts} == counts
    assert all(head(kb, r)[1]["tags"] == ["научка"] for r in plain)
    assert len(tag_changesets(kb)) == 1


def test_codes_and_aliases_with_the_same_string_stay(kb):
    [r] = put(kb, note("марка", ["yfxer"], codes=["yfxer"], aliases=["yfxer"]))
    tags.rename(kb, "yfxer", "научка", agent=PERSON)
    payload = head(kb, r)[1]
    assert (payload["tags"], payload["codes"], payload["aliases"]) == (["научка"], ["yfxer"], ["yfxer"])


def test_exact_text_survives(kb):
    label = unicodedata.normalize("NFD", "Всё про ёлку")
    [r] = put(kb, note(label, ["yfxer", unicodedata.normalize("NFD", "ёлка")]))
    tags.rename(kb, "yfxer", "научка", agent=PERSON)
    rev, payload = kb.execute("SELECT id, payload FROM atom_current WHERE atom_id = %s", (r,)).fetchone()
    exact = verbatim.overlay(kb, "atom", rev, payload)
    assert exact["label"]["ru"] == label and exact["tags"][1] == unicodedata.normalize("NFD", "ёлка")
    assert exact["tags"][0] == "научка"


def test_two_renames_run_one_after_another(kb):
    many(kb, 30, "yfxer")
    params = conninfo_to_dict(kb.info.dsn)
    params["password"] = kb.info.password
    dsn = make_conninfo(**params)
    results, errors = [], []

    def run(to):
        with app_connect(dsn, autocommit=True) as conn:
            try:
                results.append(tags.rename(conn, "yfxer", to, agent=PERSON))
            except tags.TagError as e:
                errors.append(e.code)

    threads = [threading.Thread(target=run, args=(to,)) for to in ("one", "two")]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert len(results) == 1 and results[0]["changed"] == 30 and errors == ["not_found"]


def test_the_merge_question_counts_what_changes_and_what_stays(kb):
    """409 exists: change — the records the merge rewrites (every status), stay — those it leaves (a pending edit)."""
    put(kb, *[note(f"a {s}", ["a"]) for s in STATUSES[:2]])
    put(kb, note("a rejected", ["a"]), status="rejected")
    many(kb, 1, "b")
    with pytest.raises(tags.TagError) as e:
        tags.rename(kb, "a", "b", agent=PERSON)
    assert e.value.target == {"tag": "b", "count": 1, "change": 3, "stay": 0}
