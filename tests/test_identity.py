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


def test_adopt_takes_an_id_whose_changesets_are_already_here(kb):
    """Аудит C1: uid пришёл с записями (облачный кристалл, подборка) и на него уже ссылаются пакеты — adopt
    переводит ссылки на строку человека, а не падает на внешнем ключе."""
    theirs = write(kb, "Запись с другой машины", "person:carl")
    known = kb.execute("SELECT uid FROM person WHERE agent = 'person:carl'").fetchone()[0]
    kb.execute("UPDATE person SET agent = NULL WHERE uid = %s", (known,))       # известен только по записям
    mine = write(kb, "Своя запись", ANN)
    assert identity.adopt(kb, ANN, str(known))["uid"] == str(known)
    assert person_of(kb, theirs) == known and person_of(kb, mine) == known
    assert kb.execute("SELECT agent FROM person WHERE uid = %s", (known,)).fetchone()[0] == ANN
    assert kb.execute("SELECT count(*) FROM person WHERE agent = %s OR uid = %s", (ANN, known)).fetchone()[0] == 1


def test_adopt_keeps_the_later_read_mark(kb):
    """Аудит M5: отметка «прочитано» переходит к новому uid; из двух остаётся более поздняя."""
    write(kb, "Запись", ANN)
    crystal = kb.execute("SELECT id FROM crystal ORDER BY created_at LIMIT 1").fetchone()[0]
    mine = identity.find(kb, ANN)["uid"]
    other = ids.uuid7()
    kb.execute("INSERT INTO read_mark (crystal, person, seq, at) VALUES (%s, %s, 0, now()), "
               "(%s, %s, 0, now() - interval '3 days')", (crystal, mine, crystal, other))
    identity.adopt(kb, ANN, str(other))
    rows = kb.execute("SELECT person, at > now() - interval '1 day' FROM read_mark WHERE crystal = %s",
                      (crystal,)).fetchall()
    assert rows == [(other, True)]


def test_adopt_takes_the_marks_and_answers_of_the_news_page_along(kb):
    """«Новое» (0094): what was put off under the old uid does not ask again under the new one; an answer can go back."""
    write(kb, "Запись", ANN)
    mine, other = identity.find(kb, ANN)["uid"], ids.uuid7()
    kb.execute("INSERT INTO need_mark (person, key, later_until, times) VALUES (%s, 'key:a', now(), 2), "
               "(%s, 'key:b', now(), 1), (%s, 'key:b', now(), 3)", (mine, mine, other))
    kb.execute("INSERT INTO need_answer (id, person, key, kind, answer) VALUES (%s, %s, 'file:a', 'file', 'right')",
               (ids.uuid7(), mine))
    identity.adopt(kb, ANN, str(other))
    assert kb.execute("SELECT person, key, times FROM need_mark ORDER BY key").fetchall() == \
        [(other, "key:a", 2), (other, "key:b", 3)]
    assert kb.execute("SELECT person FROM need_answer").fetchall() == [(other,)]


def test_adopt_is_refused_while_a_cloud_crystal_knows_the_person_under_another_id(kb):
    """Аудит C2: облачный кристалл знает человека под uid A — adopt другого uid отказывает и называет кристалл;
    uid A — можно."""
    write(kb, "Запись", ANN)
    member = ids.uuid7()
    kb.execute("INSERT INTO remote (id, name, url, token, crystal_name, member) "
               "VALUES (%s, 'team', 'https://team.example.org', 't', 'Проект', %s)", (ids.uuid7(), member))
    with pytest.raises(identity.IdentityError) as e:
        identity.adopt(kb, ANN, str(ids.uuid7()))
    assert e.value.code == "identity_remote" and e.value.crystals == ["Проект"]
    assert identity.adopt(kb, ANN, str(member))["uid"] == str(member)


def test_a_record_of_this_device_shows_the_name_the_person_has_now(kb):
    """Аудит C5: подпись записи, полученной из облачного кристалла, хранит копию имени; у человека этого
    устройства показывается его нынешнее имя, у других людей — копия."""
    from amemo.catalyst import credits

    cs = write(kb, "Своя запись из облачного кристалла", ANN)
    theirs = write(kb, "Чужая запись", "person:carl")
    uid = identity.find(kb, ANN)["uid"]
    carl = kb.execute("SELECT uid FROM person WHERE agent = 'person:carl'").fetchone()[0]
    kb.execute("UPDATE person SET agent = NULL WHERE uid = %s", (carl,))
    rev = kb.execute("SELECT id FROM atom_revision WHERE changeset_id = %s", (cs,)).fetchone()[0]
    other = kb.execute("SELECT id FROM atom_revision WHERE changeset_id = %s", (theirs,)).fetchone()[0]
    credits.save(kb, rev, {"writer": ANN, "person": {"uid": uid, "name": "ann"}})
    credits.save(kb, other, {"writer": "person:carl", "person": {"uid": str(carl), "name": "carl"}})
    identity.rename(kb, ANN, "Анна")
    shown = credits.revisions(kb, [rev, other])
    assert shown[str(rev)]["person"] == {"uid": uid, "name": "Анна"}
    assert shown[str(other)]["person"] == {"uid": str(carl), "name": "carl"}
