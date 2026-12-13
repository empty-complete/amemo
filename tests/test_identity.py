"""Человек кристалла и человек каждого пакета (спецификация 2026-12-13-amemo-person-identity-design)."""
import uuid

import pytest

from amemo import db, identity, ids, records
from amemo.records import Item

ANN, BOB, MODEL = "person:ann", "person:bob", "model:writer"


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def write(conn, text, agent, **kw):
    payload = {"kind": "fact", "label": {"ru": text}, "summary_plain": {"ru": text}}
    return records.commit(conn, [Item("atom", payload)], agent=agent, **kw).changeset_id


def person_of(conn, cs):
    return conn.execute("SELECT person FROM changeset WHERE id = %s", (cs,)).fetchone()[0]


def test_a_person_gets_a_permanent_id_on_the_first_write(kb):
    cs = write(kb, "Анкер М10", ANN)
    uid, name, agent = kb.execute("SELECT uid, name, agent FROM person").fetchone()
    assert (name, agent) == ("ann", ANN) and uid.version == 7
    assert person_of(kb, cs) == uid
    assert person_of(kb, write(kb, "Анкер М12", ANN)) == uid                     # тот же человек — тот же uid


def test_a_model_writes_for_the_owner_of_the_call(kb):
    with identity.using(ANN):
        cs = write(kb, "Шаг 300 мм", MODEL)
    assert person_of(kb, cs) == uuid.UUID(identity.find(kb, ANN)["uid"])
    assert person_of(kb, write(kb, "Шаг 400 мм", MODEL)) is None                    # без владельца — неизвестен


def test_service_agents_and_migrations_have_no_person(kb):
    with identity.using(ANN):
        assert person_of(kb, write(kb, "Связь", "model:amemo-bundle-import")) is None
        activity = ids.uuid7()
        kb.execute("INSERT INTO activity (id, kind, started_at) VALUES (%s, 'migration', now())", (activity,))
        assert person_of(kb, write(kb, "Миграция", MODEL, activity=activity)) is None
        assert person_of(kb, write(kb, "Человек", BOB)) is not None                  # человек — всегда он сам


def test_owner_must_be_a_person():
    with pytest.raises(ValueError, match="person:"):
        with identity.using(MODEL):
            pass


def test_prepare_fills_people_and_changesets_once(kb):
    """Пакеты, записанные до 0031: строка person каждому агенту-человеку, changeset.person его пакетам; у пакетов
    моделей человек остаётся неизвестен; повторная подготовка ничего не меняет."""
    kb.execute("INSERT INTO agent (id) VALUES ('person:old'), ('model:old') ON CONFLICT DO NOTHING")
    old, model = ids.uuid7(), ids.uuid7()
    for cs, agent in ((old, "person:old"), (model, "model:old")):
        kb.execute("INSERT INTO changeset (id, agent, state, created_at) VALUES (%s, %s, 'approved', now())",
                   (cs, agent))
    db.prepare(kb)
    uid, name = kb.execute("SELECT uid, name FROM person WHERE agent = 'person:old'").fetchone()
    assert name == "old" and person_of(kb, old) == uid and person_of(kb, model) is None
    snapshot = (kb.execute("SELECT * FROM person ORDER BY uid").fetchall(),
                kb.execute("SELECT id, person FROM changeset ORDER BY id").fetchall())
    db.prepare(kb)
    assert (kb.execute("SELECT * FROM person ORDER BY uid").fetchall(),
            kb.execute("SELECT id, person FROM changeset ORDER BY id").fetchall()) == snapshot


def test_show_rename_and_adopt(kb):
    cs = write(kb, "Анкер М10", ANN)
    shown = identity.show(kb, ANN)
    assert shown["name"] == "ann" and shown["agent"] == ANN
    assert identity.rename(kb, ANN, "  Анна  ")["name"] == "Анна"
    other = str(ids.uuid7())
    assert identity.adopt(kb, ANN, other) == {"uid": other, "name": "Анна", "agent": ANN}
    assert person_of(kb, cs) == uuid.UUID(other)                                  # ссылки пакетов — каскадом
    assert identity.adopt(kb, ANN, other)["uid"] == other                          # повтор ничего не меняет


def test_adopt_refuses_an_id_of_another_person(kb):
    write(kb, "Анкер", BOB)
    taken = identity.find(kb, BOB)["uid"]
    with pytest.raises(identity.IdentityError, match="belongs to person:bob") as e:
        identity.adopt(kb, ANN, taken)
    assert e.value.code == "identity_taken"
    with pytest.raises(identity.IdentityError, match="not a UUID"):
        identity.adopt(kb, ANN, "anna")
    with pytest.raises(identity.IdentityError, match="name"):
        identity.rename(kb, ANN, "   ")


def test_adopt_takes_the_id_known_from_moved_records(kb):
    """Анна уже приходила сюда подборкой со своей машины: её uid известен без агента — adopt его и берёт."""
    known = str(ids.uuid7())
    identity.register(kb, [{"uid": known, "name": "Анна"}])
    assert identity.adopt(kb, ANN, known)["uid"] == known
    assert kb.execute("SELECT count(*) FROM person WHERE uid = %s", (known,)).fetchone()[0] == 1
