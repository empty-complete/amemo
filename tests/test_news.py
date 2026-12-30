"""«Новое» и отметка «прочитано» (план 2026-12-14-amemo-team-work, решение e): события других людей и их моделей
видны, свои — нет; чтение отметку не двигает, «прочитано» — двигает, одна отметка на все устройства человека; тема
отбирает события; модель отметку не двигает."""
import uuid

import pytest

from amemo import api, db, news, records, review, sync, team

pytest_plugins = ["test_team_service", "sync_support"]

V1 = "/api/v1"


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setattr(review, "AUDIT_RATE", 0.0)
    db.prepare(pg)
    return pg


def text(value: str) -> dict:
    return {"ru": value}


def record(kind: str, label: str, ref: str = "@r", **extra) -> dict:
    return {"ref": ref, "kind": kind, "label": text(label), "summary_plain": text(label), "basis": "author",
            **({"body": text(label)} if kind == "note" else {}), **extra}


def bearer(member) -> dict:
    return {"Authorization": f"Bearer {member.transport.token}"}


def server_news(two, member, **params) -> dict:
    crystal = team.crystal(two["server"])["id"]
    response = two["http"].get(f"{V1}/crystals/{crystal}/news", params=params, headers=bearer(member))
    assert response.status_code == 200, response.json()
    return response.json()


def refs(answer) -> list[tuple[str, str]]:
    return [(e["event"], e["ref"]) for e in answer["events"]]


def made(result) -> str:
    return f"atm:{result['records'][0]['record_id']}"


def test_an_event_of_another_member_is_new_and_mine_is_not(two):
    a, b = two["a"], two["b"]
    theirs = made(b.write(record("decision", "Фасад крепим на анкеры М12")))
    mine = made(a.write(record("decision", "Окна — ПВХ профиль 70 мм", "@w")))
    a.exchange(), b.exchange()
    for_a, for_b = server_news(two, a), server_news(two, b)
    assert ("created", theirs) in refs(for_a) and ("created", mine) not in refs(for_a)
    assert ("created", mine) in refs(for_b) and ("created", theirs) not in refs(for_b)
    event = next(e for e in for_a["events"] if e["ref"] == theirs)
    assert event["kind"] == "decision" and event["by"]["uid"] == b.uid and event["label"] == "Фасад крепим на анкеры М12"
    # с устройства — тот же ответ сервера
    via_device = api.crystal_news(a.conn, a.crystal, owner=a.agent, agent=a.agent)
    assert refs(via_device) == refs(for_a)


def test_my_model_is_mine_and_another_model_is_new(two):
    a, b = two["a"], two["b"]
    model = api.submit(a.conn, a.store, a.docs, agent="model:claude-code", crystal=str(a.crystal),
                       proposals=[{"target": "atom", "payload": record("question", "Какой шаг анкеров?", basis="assumed")}])
    a.exchange()
    asked = made(model)
    assert ("created", asked) not in refs(server_news(two, a))
    assert ("created", asked) in refs(server_news(two, b))


def test_reading_news_does_not_move_the_mark_and_read_moves_it_for_every_device(two):
    a, b, server = two["a"], two["b"], two["server"]
    theirs = made(b.write(record("decision", "Утеплитель — минвата 150 мм")))
    b.exchange()
    first = server_news(two, a)
    assert server_news(two, a)["unread"] == first["unread"] >= 1            # чтение отметку не двигает
    api.crystal_news(a.conn, a.crystal, owner=a.agent, agent="model:claude-code")
    assert server_news(two, a)["unread"] == first["unread"]
    # второе устройство того же человека
    device = team.join(server, team.invite(server, member=a.uid)["code"], uid=a.uid, device="alex-phone")
    phone = {"Authorization": f"Bearer {device['token']}"}
    crystal = team.crystal(server)["id"]
    assert two["http"].get(f"{V1}/crystals/{crystal}/news", headers=phone).json()["unread"] == first["unread"]
    # модель «прочитано» не ставит
    by_model = two["http"].post(f"{V1}/crystals/{crystal}/read", json={"up_to": first["cursor"]},
                                headers={**phone, "X-Amemo-Agent": "model:helper"})
    assert by_model.status_code == 403
    api.crystal_read(a.conn, a.crystal, owner=a.agent, agent=a.agent, up_to=first["cursor"])
    assert ("created", theirs) not in refs(two["http"].get(f"{V1}/crystals/{crystal}/news", headers=phone).json())
    assert server_news(two, a)["unread"] == 0
    # отметка только вперёд
    two["http"].post(f"{V1}/crystals/{crystal}/read", json={"up_to": "0"}, headers=phone)
    assert server_news(two, a)["unread"] == 0
    # и счётчик GET /crystals устройства — из кэша, обновлённого после «прочитано»
    listed = {c["id"]: c for c in api.crystal_list(a.conn)["crystals"]}
    assert listed[str(a.crystal)]["unread"] == 0


def test_a_topic_selects_the_events_and_notes_need_all(two):
    a, b = two["a"], two["b"]
    facade = made(b.write(record("decision", "Фасадные кассеты из алюминия")))
    roof = made(b.write(record("decision", "Кровля мембранная", "@k")))
    note = made(b.write(record("note", "Созвон по фасаду перенесли", "@n")))
    b.exchange()
    picked = refs(server_news(two, a, topic="кровля"))
    assert ("created", roof) in picked and ("created", facade) not in picked
    assert ("created", note) not in refs(server_news(two, a))
    assert ("created", note) in refs(server_news(two, a, all="true"))


def test_a_superseded_record_and_a_closed_question_are_news(two):
    a, b = two["a"], two["b"]
    original = made(a.write(record("decision", "Анкер М10")))
    question = made(a.write(record("question", "Чем крепить кронштейн?", "@q")))
    a.exchange(), b.exchange()
    deviation = {"ref": "@x", "kind": "deviation", "label": text("М10 заменили на М12"),
                 "summary_plain": text("Крепление усилили."), "body": text("М10 не держит газобетон."),
                 "description": text("Поставили М12 с химической капсулой."), "about": [original], "basis": "author"}
    answer = record("decision", "Кронштейн — на М12", "@d")
    b.write(deviation, answer, links=[{"rel": "supersedes", "src": "@x", "dst": original},
                                      {"rel": "answers", "src": "@d", "dst": question}])
    b.exchange()
    assert b.conn.execute("SELECT state, reason FROM sync_outbox WHERE state <> 'accepted'").fetchall() == []
    seen = refs(server_news(two, a))
    assert ("superseded", original) in seen and ("question_closed", question) in seen
    assert any(event == "created" and kind_ref != original for event, kind_ref in seen)
    # вторая строка (экран «Новое»): что заменено, чем заменено, каким решением закрыт вопрос
    events = {(e["event"], e["kind"]): e for e in server_news(two, a)["events"]}
    made_deviation = events[("created", "deviation")]
    assert made_deviation["related"] == {"ref": original, "label": "Анкер М10"}
    assert events[("superseded", "decision")]["related"] == {"ref": made_deviation["ref"],
                                                              "label": "М10 заменили на М12"}
    closed = events[("question_closed", "question")]["related"]
    assert closed["label"] == "Кронштейн — на М12"
    assert events[("created", "decision")]["related"] is None


def test_without_a_connection_the_news_is_the_last_exchange(two):
    a, b = two["a"], two["b"]
    theirs = made(b.write(record("decision", "Кровля — мембрана ПВХ")))
    b.exchange(), a.exchange()
    a.transport.cut = True
    answer = api.crystal_news(a.conn, a.crystal, owner=a.agent, agent=a.agent)
    assert answer["offline"] is True and answer["fetched_at"]
    assert ("created", theirs) in refs(answer) and answer["unread"] >= 1
    # кэша нет — прежняя ошибка
    a.conn.execute("UPDATE remote SET news = NULL")
    with pytest.raises(sync.SyncError):
        api.crystal_news(a.conn, a.crystal, owner=a.agent, agent=a.agent)


def test_a_reader_sees_the_news_and_never_another_crystal(two, world):
    from test_team_service import auth
    b, server = two["b"], two["server"]
    theirs = made(b.write(record("decision", "Леса — рамные")))
    b.exchange()
    other = api.crystal_create(server, "Черновики админа", agent="person:admin")
    api.submit(server, b.store, None, agent="person:admin", crystal=other["id"],
               proposals=[{"target": "atom", "payload": record("decision", "Скрытое решение")}])
    crystal = team.crystal(server)["id"]
    answer = two["http"].get(f"{V1}/crystals/{crystal}/news", headers=auth(world, "reader")).json()
    assert ("created", theirs) in refs(answer)
    assert all("Скрытое" not in (e["label"] or "") for e in answer["events"])


def test_what_was_written_before_joining_is_not_news(two, world):
    from test_team_service import auth
    b, server = two["b"], two["server"]
    before = made(b.write(record("decision", "Опоры — стальные")))
    b.exchange()
    late = team.join(server, team.invite(server, role="reader")["code"], name="Тимур")
    after = made(b.write(record("decision", "Опоры красим дважды", "@w")))
    b.exchange()
    crystal = team.crystal(server)["id"]
    answer = two["http"].get(f"{V1}/crystals/{crystal}/news",
                             headers=auth({"late": {"token": late["token"]}}, "late")).json()
    assert refs(answer) == [("created", after)] and before != after


# --- личный кристалл: своя база, отметка по времени ---

def test_news_of_a_personal_crystal_on_this_device(kb, store, docs):
    main = kb.execute("SELECT amemo_main_crystal()").fetchone()[0]
    me = "person:ann"
    other = api.submit(kb, store, docs, agent="person:boris",
                       proposals=[{"target": "atom", "payload": record("decision", "Импорт: решение Бориса")}])
    api.submit(kb, store, docs, agent=me, proposals=[{"target": "atom", "payload": record("decision", "Моё")}])
    found = api.crystal_news(kb, main, owner=me, agent=me)
    assert refs(found) == [("created", made(other))]
    # «прочитано» закрыло бы и заметку, которой «важное» не показало: unread_all считает все виды
    api.submit(kb, store, docs, agent="person:boris",
               proposals=[{"target": "atom", "payload": record("note", "Импорт: заметка Бориса")}])
    found = api.crystal_news(kb, main, owner=me, agent=me)
    assert (found["unread"], found["unread_all"]) == (1, 2)
    assert api.crystal_news(kb, main, owner=me, agent=me, everything=True)["unread_all"] == 2
    assert api.crystal_news(kb, main, owner=me, agent=me)["unread"] == 1          # не двигает
    with pytest.raises(api.Forbidden):
        api.crystal_read(kb, main, owner=me, agent="model:claude-code")
    api.crystal_read(kb, main, owner=me, agent=me, up_to=found["cursor"])
    assert api.crystal_news(kb, main, owner=me, agent=me)["unread"] == 0
    listed = {c["id"]: c for c in api.crystal_list(kb)["crystals"]}
    assert listed[str(main)]["unread"] is not None


def test_a_record_of_an_unknown_author_is_not_news_in_an_own_amemo(kb, store, docs):
    """Служба, программа без владельца, запись до 0031: в своём amemo это не чужие люди."""
    main = kb.execute("SELECT amemo_main_crystal()").fetchone()[0]
    me = "person:ann"
    api.submit(kb, store, docs, agent=me, proposals=[{"target": "atom", "payload": record("decision", "Моё")}])
    for agent in ("model:amemo-care", "model:claude-code"):
        records.commit(kb, [records.Item("atom", record("decision", f"Решение {agent}"))], agent=agent)
    assert kb.execute("SELECT count(*) FROM changeset WHERE person IS NULL AND agent LIKE 'model:%'").fetchone() == (2,)
    found = api.crystal_news(kb, main, owner=me, agent=me, everything=True)
    assert (found["unread_all"], refs(found)) == (0, [])


def test_limits_of_the_news_arguments(kb):
    main = kb.execute("SELECT amemo_main_crystal()").fetchone()[0]
    with pytest.raises(api.BadRequest):
        api.crystal_news(kb, main, owner=None, agent="person:ann", limit="0")
    with pytest.raises(api.BadRequest):
        api.crystal_news(kb, main, owner=None, agent="person:ann", topic="x" * (news.TOPIC_MAX + 1))
    assert uuid.UUID(api.crystal_news(kb, main, owner=None, agent="person:ann")["crystal"]) == main


def test_a_revoked_member_keeps_no_news_cache(two):
    a, b, server = two["a"], two["b"], two["server"]
    b.write(record("decision", "Решение до исключения"))
    b.exchange(), a.exchange()
    assert a.conn.execute("SELECT news FROM remote").fetchone()[0]["unread"] >= 1
    team.remove(server, uuid.UUID(a.uid), actor=uuid.UUID(two["world"]["admin"]["uid"]))
    with pytest.raises(Exception):
        a.exchange()
    assert a.conn.execute("SELECT sync_state, news FROM remote").fetchone() == ("revoked", None)
    listed = {c["id"]: c for c in api.crystal_list(a.conn)["crystals"]}
    assert listed[str(a.crystal)]["unread"] is None


def test_news_reads_the_events_once(kb, store, docs, monkeypatch):
    # «важное» и unread_all — из одного прохода: счётчик GET /crystals зовёт events для каждого кристалла
    main = kb.execute("SELECT amemo_main_crystal()").fetchone()[0]
    api.submit(kb, store, docs, agent="person:boris",
               proposals=[{"target": "atom", "payload": record("decision", "Решение Бориса")}])
    api.submit(kb, store, docs, agent="person:boris",
               proposals=[{"target": "atom", "payload": record("note", "Заметка Бориса", "@n")}])
    calls = []
    real = news._queries
    monkeypatch.setattr(news, "_queries", lambda *a: calls.append(a) or real(*a))
    found = api.crystal_news(kb, main, owner="person:ann", agent="person:ann")
    assert len(calls) == 1
    assert (found["unread"], found["unread_all"]) == (1, 2)


class Rows:
    """Соединение, которое считает строки, пришедшие из базы."""

    def __init__(self, conn):
        self.conn = conn
        self.rows = 0

    def execute(self, *args, **kwargs):
        cursor, outer = self.conn.execute(*args, **kwargs), self

        class Counted:
            def fetchall(self):
                found = cursor.fetchall()
                outer.rows += len(found)
                return found

            def fetchone(self):
                found = cursor.fetchone()
                outer.rows += found is not None
                return found

            def __getattr__(self, name):
                return getattr(cursor, name)

        return Counted()

    def __getattr__(self, name):
        return getattr(self.conn, name)


def test_the_counter_does_not_read_own_records_and_notes(kb, store, docs):
    # счётчик GET /crystals: свои записи и заметки отбрасывает и считает SQL, в Python приходит одно число
    main = kb.execute("SELECT amemo_main_crystal()").fetchone()[0]
    me = "person:ann"
    api.submit(kb, store, docs, agent=me, proposals=[
        {"target": "atom", "payload": record("note", f"Моя заметка {i}", f"@m{i}")} for i in range(30)])
    api.submit(kb, store, docs, agent=me, proposals=[{"target": "atom", "payload": record("decision", "Моё решение")}])
    api.submit(kb, store, docs, agent="person:boris", proposals=[
        {"target": "atom", "payload": record("note", f"Заметка Бориса {i}", f"@b{i}")} for i in range(30)])
    api.submit(kb, store, docs, agent="person:boris",
               proposals=[{"target": "atom", "payload": record("decision", "Решение Бориса")}])
    reader = api._reader(kb, me)
    assert reader is not None
    spy = Rows(kb)
    assert news.count(spy, main, person=reader) == 1
    assert spy.rows < 10
    # и «Новое» приносит не больше limit строк событий, а числа — те же
    spy = Rows(kb)
    found = news.events(spy, main, person=reader, limit=1)
    assert (found["unread"], found["unread_all"], len(found["events"])) == (1, 31, 1)
    assert spy.rows < 15
    # сводке хука заметки не нужны: их не читают и не считают
    brief = news.events(kb, main, person=reader, limit=1, notes=False)
    assert (brief["unread"], brief["unread_all"], brief["events"]) == (1, 1, found["events"])
