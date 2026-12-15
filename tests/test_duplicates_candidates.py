"""Кандидаты дубликатов по названию (план 2026-12-15-amemo-duplicates, задача 4): тот же вид, тот же кристалл,
только действующие записи и только виды, которые называют вещь."""
from amemo import crystals, db, duplicates, records


def put(pg, label, kind="person", agent="model:cowork", key=None, crystal=None):
    body = {"kind": kind, "label": {"ru": label}, **({"key": key} if key else {})}
    return records.commit(pg, [records.Item("atom", body)], agent=agent, crystal=crystal).revisions[0].record_id


def found(pg, label, kind="person", **kw):
    return [(c["record_id"], c["rule"]) for c in duplicates.candidates(pg, {"kind": kind, "label": {"ru": label}}, **kw)]


def test_same_kind_same_crystal_live_only(pg):
    db.prepare(pg)
    a = put(pg, "Пальчиковский В.В.", key="palchikovsky_vv")
    put(pg, "Пальчиковский В.В.", kind="organization")
    assert found(pg, "В. В. Пальчиковский") == [(a, "initials")]
    assert found(pg, "пальчиковский в.в.") == [(a, "same_name")]
    records.set_status(pg, "atom", a, "deprecated", agent="person:o")
    assert found(pg, "Пальчиковский В.В.") == []


def test_other_crystal_is_not_a_candidate(pg):
    db.prepare(pg)
    other = crystals.create(pg, "Работа", agent="person:o")["id"]
    put(pg, "Иванов И.И.", crystal=other)
    assert found(pg, "Иванов И.И.") == []
    assert len(found(pg, "Иванов И.И.", crystal=other)) == 1


def test_note_has_no_candidates(pg):
    db.prepare(pg)
    put(pg, "Совещание", kind="note")
    assert found(pg, "Совещание", kind="note") == []


def test_thing_is_found_by_its_other_name(pg):
    db.prepare(pg)
    rid = records.commit(pg, [records.Item("atom", {"kind": "document", "label": {"ru": "Свод правил 20.13330"},
                                                    "aliases": ["СП 20.13330"]})],
                         agent="model:t").revisions[0].record_id
    assert found(pg, "СП 20.13330", kind="document") == [(rid, "other_name")]
    assert found(pg, "Свод правил", kind="document") == []           # слова у вещей не ищутся


def test_excluded_and_strongest_first(pg):
    db.prepare(pg)
    a = put(pg, "Пальчиковский")
    b = put(pg, "Пальчиковский В.В.")
    assert found(pg, "Пальчиковский В.В.") == [(b, "same_name"), (a, "initials")]
    assert found(pg, "Пальчиковский В.В.", exclude=[b]) == [(a, "initials")]
