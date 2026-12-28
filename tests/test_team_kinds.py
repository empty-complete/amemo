"""Виды командного кристалла (план 2026-12-14-amemo-team-work, решения b–d и g): пакет team и шаблон отклонения,
разрешённые и личные виды, вывод исходной записи из оборота принятым отклонением."""
import json
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from amemo import api, db, packs, records as records_, review, sync, team, team_kinds, visibility

pytest_plugins = ["test_team_service", "sync_support"]

V1 = "/api/v1"
PERSON = "person:ann"
MODEL = "model:claude-code"


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    monkeypatch.setattr(review, "AUDIT_RATE", 0.0)
    db.prepare(pg)
    return pg


def text(value: str) -> dict:
    return {"ru": value}


def decision(label="Кронштейн крепим анкером М10", **extra) -> dict:
    return {"ref": "@d", "kind": "decision", "label": text(label), "summary_plain": text("Решили крепить анкером."),
            "basis": "author", **extra}


def deviation(target: str, **extra) -> dict:
    body = {"ref": "@x", "kind": "deviation", "label": text("Анкер М10 заменили на М12"),
            "summary_plain": text("Крепление усилили."), "body": text("М10 не держит нагрузку стены из газобетона."),
            "description": text("Поставили анкер М12 с химической капсулой."), "about": [target], "basis": "author"}
    body.update(extra)
    return {k: v for k, v in body.items() if v is not None}


def write(conn, store, docs, *payloads, agent=PERSON, links=None, crystal=None) -> dict:
    return api.submit(conn, store, docs, agent=agent, proposals=[{"target": "atom", "payload": p} for p in payloads],
                      links=links, crystal=crystal)


def ref(result, i=0) -> str:
    return f"atm:{result['records'][i]['record_id']}"


def status(conn, atm: str) -> str:
    return conn.execute("SELECT status FROM atom WHERE id = %s", (uuid.UUID(atm[4:]),)).fetchone()[0]


def supersedes(target: str) -> list[dict]:
    return [{"rel": "supersedes", "src": "@x", "dst": target}]


# --- пакет team ---

def test_the_team_pack_is_shipped_and_loaded(kb):
    assert [packs.manifest_name(p) for p in packs.discover()[:2]] == ["core", "team"]
    assert kb.execute("SELECT origin FROM concept WHERE scheme = 'kind' AND code = 'deviation'").fetchone() == ("team",)
    assert kb.execute("SELECT version FROM template_active WHERE code = 'deviation'").fetchone() == ("1.0.1",)


@pytest.mark.parametrize("missing, code", [("body", "template"), ("description", "template"), ("about", "template"),
                                           ("link", "link_required")])
def test_a_deviation_without_a_part_is_refused(kb, store, docs, missing, code):
    original = ref(write(kb, store, docs, decision()))
    payload = deviation(original, **({missing: None} if missing != "link" else {}))
    with pytest.raises(api.CheckRejected) as e:
        write(kb, store, docs, payload, links=None if missing == "link" else supersedes(original))
    codes = [i["code"] for i in e.value.issues]
    assert code in codes, e.value.issues
    if code == "template":                       # замечание называет пустое поле
        assert any(i["code"] == "template" and missing in str(i) for i in e.value.issues), e.value.issues
    assert kb.execute("SELECT count(*) FROM atom WHERE kind = 'deviation'").fetchone()[0] == 0


def test_a_complete_deviation_is_written(kb, store, docs):
    original = ref(write(kb, store, docs, decision()))
    made = write(kb, store, docs, deviation(original), links=supersedes(original))
    assert made["records"][0]["status"] == "verified"


# --- разрешённые и личные виды: сервер команды ---



def person_record(label="Анна предпочитает утренние созвоны") -> dict:
    return {"ref": "@p", "kind": "person", "label": text(label), "summary_plain": text("Сведения о человеке.")}


def node(label="Узел крепления фасада") -> dict:
    return {"ref": "@n", "kind": "document", "label": text(label), "summary_plain": text("Узел проекта.")}


def fact(label="Анкер М10 держит 3 кН") -> dict:
    """Вид не из умолчания и не семьи object: его ограничивает список."""
    return {"ref": "@f", "kind": "fact", "label": text(label), "summary_plain": text("Факт."), "basis": "author"}


def server_batch(*payloads) -> dict:
    return {"proposals": [{"target": "atom", "payload": p} for p in payloads]}


def codes(response) -> list[str]:
    return [i["code"] for i in response.json().get("issues", [])]


def default_kinds(conn) -> None:
    """Список кристалла — умолчание (фикстура world разрешает все виды для прежних тестов)."""
    conn.execute("DELETE FROM crystal_kinds")


def test_a_kind_outside_the_list_is_refused_on_the_server(server_, world, kb):
    from test_team_service import auth
    default_kinds(kb)
    client = server_()
    response = client.post(f"{V1}/submit", json=server_batch(fact()), headers=auth(world, "member"))
    assert response.status_code == 422 and "kind_not_allowed" in codes(response), response.json()
    note = {"ref": "@o", "kind": "note", "label": text("Созвон перенесли"), "summary_plain": text("Перенос."),
            "body": text("Созвон по фасаду — в четверг."), "basis": "author"}
    assert client.post(f"{V1}/submit", json=server_batch(note), headers=auth(world, "member")).status_code == 200


def test_object_kinds_are_always_allowed_in_a_cloud_crystal(server_, world, kb):
    """Список видов не касается семьи object: человек, место и документ пишутся и при умолчании списка, а модель
    всё так же не пишет запись о человеке (личный вид)."""
    from test_team_service import auth
    default_kinds(kb)
    client = server_()
    place = {"ref": "@l", "kind": "place", "label": text("Площадка у метеостанции"), "summary_plain": text("Место.")}
    for payload in (node(), person_record(), place):
        response = client.post(f"{V1}/submit", json=server_batch(payload), headers=auth(world, "member"))
        assert response.status_code == 200, response.json()
    by_model = client.post(f"{V1}/submit", json=server_batch(person_record("Борис работает по вторникам")),
                           headers=auth(world, "member", **{"X-Amemo-Agent": "model:helper"}))
    assert by_model.status_code == 422 and codes(by_model) == ["personal_kind"], by_model.json()


def test_an_object_kind_known_only_to_the_crystal_ontology_is_allowed(kb, monkeypatch):
    """The family comes from the record's crystal ontology, as the write check reads kinds, not from the global
    vocabulary: a copy gets the server's own object kinds with that ontology."""
    from amemo import vocab
    team.init(kb)
    crystal = uuid.UUID(team.crystal(kb)["id"])
    team_kinds.store(kb, crystal, ["decision", "note"], [], agent=None)
    asked = []

    def family(conn, kind, *, crystal=None):
        asked.append((kind, crystal))
        if kind == "rig" and crystal is not None:
            return "object"                           # only the crystal's ontology has it
        raise vocab.VocabError(kind)

    monkeypatch.setattr(vocab, "family", family)
    assert team_kinds.refusals(kb, [("@r", "rig", None)], crystal=crystal, agent="person:anna") == []
    assert ("rig", crystal) in asked
    found = team_kinds.refusals(kb, [("@w", "weighing", None)], crystal=crystal, agent="person:anna")
    assert [code for code, *_ in found] == ["kind_not_allowed"]


def test_a_model_cannot_write_a_person_record_into_a_team_crystal_on_the_server(server_, world, kb):
    from test_team_service import auth
    team_crystal = kb.execute("SELECT amemo_main_crystal()").fetchone()[0]
    team_kinds.store(kb, team_crystal, [*team_kinds.DEFAULT_ALLOWED, "person"], [], agent=None)
    client = server_()
    by_model = client.post(f"{V1}/submit", json=server_batch(person_record()),
                           headers=auth(world, "member", **{"X-Amemo-Agent": "model:helper"}))
    assert by_model.status_code == 422 and "personal_kind" in codes(by_model), by_model.json()
    by_person = client.post(f"{V1}/submit", json=server_batch(person_record()), headers=auth(world, "member"))
    assert by_person.status_code == 200, by_person.json()


def test_the_list_can_not_lose_the_default_personal_kind(kb):
    main = kb.execute("SELECT amemo_main_crystal()").fetchone()[0]
    got = team_kinds.store(kb, main, ["note", "decision"], [], agent="person:ann")
    assert got["personal"] == ["person"] and got["allowed"] == ["note", "decision"]
    with pytest.raises(team_kinds.KindsError):
        team_kinds.store(kb, main, ["no_such_kind"], [], agent="person:ann")
    with pytest.raises(team_kinds.KindsError):
        team_kinds.store(kb, main, [], [], agent="person:ann")


def test_a_personal_crystal_is_not_restricted(kb, store, docs):
    assert team_kinds.effective(kb, None) is None
    assert write(kb, store, docs, node(), agent=MODEL)["records"][0]["status"]
    assert write(kb, store, docs, person_record(), agent=MODEL)["records"][0]["status"]


# --- устройство участника: тот же отказ без сети ---

def test_the_device_gets_the_list_with_sync_and_refuses_offline(two):
    a, server = two["a"], two["server"]
    default_kinds(server)
    a.exchange()
    assert a.conn.execute("SELECT allowed FROM crystal_kinds WHERE crystal = %s", (a.crystal,)).fetchone()[0] == \
        list(team_kinds.DEFAULT_ALLOWED)
    a.transport.cut = True
    with pytest.raises(api.CheckRejected) as e:
        a.write(fact())
    assert "kind_not_allowed" in [i["code"] for i in e.value.issues]


def test_a_model_on_the_device_cannot_put_a_person_record_into_the_team_copy(two):
    a, server = two["a"], two["server"]
    team_crystal = server.execute("SELECT amemo_main_crystal()").fetchone()[0]
    team_kinds.store(server, team_crystal, [*team_kinds.DEFAULT_ALLOWED, "person"], [], agent=None)
    a.exchange()
    a.transport.cut = True
    with pytest.raises(api.CheckRejected) as e:
        api.submit(a.conn, a.store, a.docs, agent=MODEL, proposals=[{"target": "atom", "payload": person_record()}],
                   crystal=str(a.crystal))
    assert "personal_kind" in [i["code"] for i in e.value.issues]
    # в личный кристалл та же запись модели идёт
    made = api.submit(a.conn, a.store, a.docs, agent=MODEL, proposals=[{"target": "atom", "payload": person_record()}])
    assert made["records"][0]["status"]


# --- отклонение выводит исходную запись из оборота (решение g) ---

def test_a_deviation_by_a_person_supersedes_the_original(kb, store, docs):
    original = ref(write(kb, store, docs, decision()))
    made = write(kb, store, docs, deviation(original), links=supersedes(original))
    assert status(kb, original) == "superseded"
    row = kb.execute("SELECT agent, reason FROM status_log WHERE record_id = %s AND status = 'superseded'",
                     (uuid.UUID(original[4:]),)).fetchone()
    assert row == (PERSON, f"superseded by deviation {ref(made)}")
    # «Виды записей»: число записей кристалла по видам, без выведенной из оборота
    main = kb.execute("SELECT amemo_main_crystal()").fetchone()[0]
    counts = api.crystal_kinds(kb, main, counts="true")["counts"]
    assert "decision" not in counts and counts["deviation"] == 1
    # без ?counts — без подсчёта: поле записи спрашивает список видов на каждой новой записи
    assert "counts" not in api.crystal_kinds(kb, main)


def test_the_chain_of_replacements_comes_in_one_answer(kb, store, docs):
    first = ref(write(kb, store, docs, decision("Анкер М10")))
    second = ref(write(kb, store, docs, deviation(first), links=supersedes(first)))
    third = ref(write(kb, store, docs, deviation(second, label=text("М12 заменили на М16")),
                      links=supersedes(second)))
    middle = api.replacements(kb, second)
    assert [s["ref"] for s in middle["before"]] == [first] and [s["ref"] for s in middle["after"]] == [third]
    assert middle["after"][0]["agent"] == PERSON and middle["after"][0]["at"]
    assert [s["ref"] for s in api.replacements(kb, first)["after"]] == [second, third]
    assert [s["ref"] for s in api.replacements(kb, third)["before"]] == [first, second]
    main = kb.execute("SELECT amemo_main_crystal()").fetchone()[0]
    # Neither direction may disclose or traverse the unselected intermediate record.
    with visibility.using([main], atoms=[uuid.UUID(first[4:]), uuid.UUID(third[4:])]):
        assert api.replacements(kb, first)["after"] == []
        assert api.replacements(kb, third)["before"] == []
    with visibility.using([main], atoms=[uuid.UUID(first[4:]), uuid.UUID(second[4:])]):
        assert [s["ref"] for s in api.replacements(kb, first)["after"]] == [second]


def test_a_deviation_by_a_model_waits_for_a_person(kb, store, docs):
    original = ref(write(kb, store, docs, decision()))
    made = write(kb, store, docs, deviation(original, basis="assumed"), agent=MODEL, links=supersedes(original))
    assert made["records"][0]["status"] == "needs_review" and status(kb, original) == "verified"
    item = kb.execute("SELECT id FROM review_item WHERE record_id = %s AND reason = 'high_risk'",
                      (uuid.UUID(ref(made)[4:]),)).fetchone()[0]
    with pytest.raises(review.ReviewError):
        api.review_resolve(kb, item, agent="model:other", outcome="confirmed", confidence=0.99)
    assert status(kb, original) == "verified"
    api.review_resolve(kb, item, agent=PERSON, outcome="confirmed")
    assert status(kb, ref(made)) == "verified" and status(kb, original) == "superseded"
    assert kb.execute("SELECT agent FROM status_log WHERE record_id = %s AND status = 'superseded'",
                      (uuid.UUID(original[4:]),)).fetchone()[0] == PERSON


def test_a_deviation_from_what_a_program_decided_asks_nobody(kb, store, docs):
    original = ref(write(kb, store, docs, decision(basis="assumed"), agent=MODEL))
    made = write(kb, store, docs, deviation(original, basis="assumed"), agent=MODEL, links=supersedes(original))
    record = uuid.UUID(ref(made)[4:])
    assert status(kb, ref(made)) == "draft" and status(kb, original) == "draft"       # обе остаются в обороте
    [item] = kb.execute("SELECT id FROM review_item WHERE record_id = %s", (record,)).fetchone()
    assert review.lane(kb, item) == "quiet"
    records_.set_status(kb, "atom", uuid.UUID(original[4:]), "verified", agent=PERSON)
    assert review.lane(kb, item) == "person"                        # человек подтвердил решение — вопрос появился


def test_a_refuted_deviation_leaves_the_original(kb, store, docs):
    original = ref(write(kb, store, docs, decision()))
    made = write(kb, store, docs, deviation(original, basis="assumed"), agent=MODEL, links=supersedes(original))
    item = kb.execute("SELECT id FROM review_item WHERE record_id = %s AND reason = 'high_risk'",
                      (uuid.UUID(ref(made)[4:]),)).fetchone()[0]
    api.review_resolve(kb, item, agent=PERSON, outcome="refuted")
    assert status(kb, original) == "verified"


@pytest.mark.parametrize("kind", ["document", "object"])            # «Объект» есть только в схеме кристалла
def test_a_thing_is_not_superseded(kb, store, docs, kind):
    thing = ref(write(kb, store, docs, {**node(), "kind": kind}))
    write(kb, store, docs, deviation(thing), links=supersedes(thing))
    assert status(kb, thing) != "superseded"


# --- маршруты видов: только администратор; участник — через сервер ---

def test_only_an_administrator_reads_and_sets_the_kinds(server_, world, kb):
    from test_team_service import auth
    client = server_()
    crystal = kb.execute("SELECT amemo_main_crystal()").fetchone()[0]
    url = f"{V1}/crystals/{crystal}/kinds"
    body = {"allowed": ["decision", "deviation", "question", "note", "project"], "personal": []}
    for role in ("member", "reader"):
        assert client.get(url, headers=auth(world, role)).status_code == 403
        assert client.put(url, json=body, headers=auth(world, role)).status_code == 403
    model = auth(world, "admin", **{"X-Amemo-Agent": "model:helper"})
    assert client.put(url, json=body, headers=model).status_code == 403
    done = client.put(url, json=body, headers=auth(world, "admin"))
    assert done.status_code == 200 and done.json()["allowed"] == body["allowed"]
    assert done.json()["personal"] == ["person"] and done.json()["stored"] is True
    assert client.get(url, headers=auth(world, "admin")).json()["allowed"] == body["allowed"]
    wrong = client.put(url, json={"allowed": ["nonsense"]}, headers=auth(world, "admin"))
    assert wrong.status_code == 400
    state = client.get(f"{V1}/sync/state", headers=auth(world, "reader")).json()
    assert state["format"] == "amem.sync/1" and state["kinds"]["allowed"] == body["allowed"]


def test_two_administrators_do_not_overwrite_each_others_kinds(server_, world, kb):
    from test_team_service import auth
    client = server_()
    crystal = kb.execute("SELECT amemo_main_crystal()").fetchone()[0]
    url = f"{V1}/crystals/{crystal}/kinds"
    admin = auth(world, "admin")
    seen = client.get(url, headers=admin).json()
    first = client.put(url, json={"allowed": ["decision", "deviation", "note"], "changed_at": seen["changed_at"]},
                       headers=admin)
    assert first.status_code == 200
    # второй администратор начал со старой версии: его список не перезаписывает первый
    late = client.put(url, json={"allowed": ["decision", "question"], "changed_at": seen["changed_at"]},
                      headers=admin)
    assert late.status_code == 409 and late.json()["code"] == "kinds_changed"
    assert client.get(url, headers=admin).json()["allowed"] == ["decision", "deviation", "note"]
    again = client.put(url, json={"allowed": ["decision", "question"], "changed_at": first.json()["changed_at"]},
                       headers=admin)
    assert again.status_code == 200 and again.json()["allowed"] == ["decision", "question"]


def test_a_member_device_cannot_change_the_kinds_of_the_team_crystal(two):
    a = two["a"]
    with pytest.raises(sync.SyncError) as e:
        api.crystal_kinds_set(a.conn, a.crystal, allowed=["note"], agent=a.agent)
    assert e.value.status == 403
    assert api.crystal_kinds(a.conn, a.crystal)["allowed"] != ["note"]


def test_an_admin_changes_the_kinds_from_a_copy_in_another_time_zone(two):
    # версия, с которой сверяется правка, — выданная сервером как есть: ни часовой пояс сессии копии, ни её now()
    # при пустом списке сервера не дают ложного 409 kinds_changed
    a, server = two["a"], two["server"]
    team.set_role(server, uuid.UUID(a.uid), "admin", actor=uuid.UUID(two["world"]["admin"]["uid"]))
    # у сервера списка нет (свежий кристалл): засеянную строку убрать, копия получает null обменом
    server.execute("DELETE FROM crystal_kinds WHERE crystal = %s", (uuid.UUID(team.crystal(server)["id"]),))
    a.exchange()
    a.conn.execute("SET TIME ZONE 'Asia/Yekaterinburg'")
    server.execute("SET TIME ZONE 'UTC'")
    seen = api.crystal_kinds(a.conn, a.crystal)
    assert seen["changed_at"] is None                    # у сервера списка ещё нет
    first = api.crystal_kinds_set(a.conn, a.crystal, allowed=["decision", "deviation", "note"], agent=a.agent,
                                  changed_at=seen["changed_at"], versioned=True)
    assert first["allowed"] == ["decision", "deviation", "note"] and first["changed_at"]
    a.exchange()
    again = api.crystal_kinds(a.conn, a.crystal)
    assert again["changed_at"] == first["changed_at"]   # копия хранит версию сервера без изменений
    second = api.crystal_kinds_set(a.conn, a.crystal, allowed=["decision", "question"], agent=a.agent,
                                   changed_at=again["changed_at"], versioned=True)
    assert second["allowed"] == ["decision", "question"]
    # та же метка в другом часовом поясе — та же версия
    shifted = datetime.fromisoformat(second["changed_at"]).astimezone(timezone(timedelta(hours=5))).isoformat()
    assert team_kinds._same_version(shifted, datetime.fromisoformat(second["changed_at"]))


def test_an_upgraded_copy_without_a_version_makes_its_first_change(two):
    # P3-a ревью PR 204: копия, обновлённая до 0045, ещё не знает версии сервера (обмена не было). Первая правка не
    # получает ложного 409; если же список правда изменил другой администратор — отказ, и копия уже знает новый список
    a, server = two["a"], two["server"]
    team.set_role(server, uuid.UUID(a.uid), "admin", actor=uuid.UUID(two["world"]["admin"]["uid"]))
    a.exchange()
    crystal = uuid.UUID(str(a.crystal))
    a.conn.execute("UPDATE crystal_kinds SET server_version = NULL WHERE crystal = %s", (crystal,))
    seen = api.crystal_kinds(a.conn, a.crystal)
    assert seen["changed_at"] is None and seen["allowed"]
    first = api.crystal_kinds_set(a.conn, a.crystal, allowed=["decision", "deviation", "note"], agent=a.agent,
                                  changed_at=seen["changed_at"], versioned=True)
    assert first["allowed"] == ["decision", "deviation", "note"] and first["changed_at"]
    # снова без версии, а сервер тем временем изменил другой администратор
    a.conn.execute("UPDATE crystal_kinds SET server_version = NULL WHERE crystal = %s", (crystal,))
    team_kinds.store(server, uuid.UUID(str(team.crystal(server)["id"])), ["decision", "question"], [], agent=None)
    with pytest.raises(sync.SyncError) as refused:
        api.crystal_kinds_set(a.conn, a.crystal, allowed=["decision", "note"], agent=a.agent, changed_at=None,
                              versioned=True)
    assert refused.value.code == "kinds_changed"
    again = api.crystal_kinds(a.conn, a.crystal)
    assert again["allowed"] == ["decision", "question"] and again["changed_at"]


def test_an_older_client_ignores_the_kinds_field(two):
    """Прежний клиент читает из /sync/state только format, base и role: лишнее поле его обмен не ломает (здесь —
    сервер без поля: у копии остаётся прежний список, обмен идёт)."""
    a = two["a"]
    before = api.crystal_kinds(a.conn, a.crystal)["allowed"]

    def without_kinds(method, path, answer):
        if path.endswith("/sync/state"):
            body = answer.json()
            body.pop("kinds", None)
            return sync.Answer(answer.status, json.dumps(body).encode(), answer.content_type)
        return answer
    a.transport.rewrite = without_kinds
    a.exchange()
    assert api.crystal_kinds(a.conn, a.crystal)["allowed"] == before


def test_a_model_never_writes_a_person_record_into_the_team_crystal_through_mcp(server_, world, kb):
    from test_team_service import _call_tool, _mcp_session, auth
    team_kinds.store(kb, team.crystal(kb)["id"], [*team_kinds.DEFAULT_ALLOWED, "person"], [], agent=None)
    client = server_()
    headers = auth(world, "member")
    sid = _mcp_session(client, headers)
    payload = {"ref": "@p", "kind": "person", "label": text("Анна любит утренние созвоны"),
               "summary_plain": text("О человеке.")}
    done = _call_tool(client, headers, sid, "amemo_submit", {"proposals": [{"target": "atom", "payload": payload}]})
    result = done.json()["result"]
    assert result.get("isError") and "personal_kind" in result["content"][0]["text"], result


# --- H1 проверки PR #185: отклонение выводит из оборота один раз — при переходе в verified ---

def _late_link(kb, store, docs, deviation_ref: str, target: str) -> None:
    """Модель добавляет к уже принятому отклонению новую связь supersedes (вместе со своей заметкой)."""
    note = {"ref": "@n", "kind": "note", "label": text("Заметка модели"), "summary_plain": text("Заметка."),
            "body": text("Текст."), "basis": "assumed"}
    write(kb, store, docs, note, agent=MODEL, links=[{"rel": "supersedes", "src": deviation_ref, "dst": target}])


def _edit(kb, store, docs, deviation_ref: str, original: str) -> None:
    write_edit = deviation(original, label=text("Анкер М10 заменили на М12 (опечатка исправлена)"))
    write_edit.pop("ref")
    api.submit(kb, store, docs, agent=PERSON, proposals=[{"target": "atom", "record_id": deviation_ref[4:],
                                                           "base_revision": 1, "payload": write_edit}])


def test_a_later_link_does_not_supersede_when_a_person_edits_the_deviation(kb, store, docs):
    x = ref(write(kb, store, docs, decision("X")))
    y = ref(write(kb, store, docs, decision("Y", ref="@y")))
    d = ref(write(kb, store, docs, deviation(x), links=supersedes(x)))
    assert status(kb, x) == "superseded"
    _late_link(kb, store, docs, d, y)
    _edit(kb, store, docs, d, x)
    assert status(kb, y) == "verified"


def test_confirming_an_audit_item_on_an_accepted_deviation_does_not_supersede(kb, store, docs):
    x = ref(write(kb, store, docs, decision("X")))
    y = ref(write(kb, store, docs, decision("Y", ref="@y")))
    d = ref(write(kb, store, docs, deviation(x), links=supersedes(x)))
    _late_link(kb, store, docs, d, y)
    item = api.review_enqueue(kb, agent=PERSON, ref=d, reason="audit")["item_id"]
    api.review_resolve(kb, item, agent=PERSON, outcome="confirmed")
    assert status(kb, y) == "verified"


def test_a_restored_record_stays_restored(kb, store, docs):
    x = ref(write(kb, store, docs, decision("X")))
    d = ref(write(kb, store, docs, deviation(x), links=supersedes(x)))
    assert status(kb, x) == "superseded"
    records_.set_status(kb, "atom", uuid.UUID(x[4:]), "verified", agent=PERSON, reason="restored by a person")
    _edit(kb, store, docs, d, x)
    assert status(kb, x) == "verified"


# --- H2: обновление не сужает виды существующего сервера; устройство без списка от сервера не ограничено ---

def test_an_existing_team_server_keeps_its_kinds_after_the_upgrade(pg, migrations_before, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    with migrations_before("0038_team_work.sql"):
        db.prepare(pg)
        team.init(pg)
        records_.commit(pg, [records_.Item("atom", {"kind": "fact", "label": text("Ветровой район II")}),
                             records_.Item("atom", {"kind": "document", "label": text("СП 20")})],
                        agent="person:anna")
    db.prepare(pg)
    crystal = uuid.UUID(team.crystal(pg)["id"])
    allowed = team_kinds.effective(pg, crystal).allowed
    assert set(allowed) == {*team_kinds.DEFAULT_ALLOWED, "fact", "document"}
    shown = team_kinds.view(pg, crystal)
    assert shown["stored"] and shown["upgraded_at"] is not None          # администратор видит список обновления


def test_team_init_on_a_base_with_records_keeps_their_kinds(kb, store, docs):
    write(kb, store, docs, node())
    team.init(kb)
    crystal = uuid.UUID(team.crystal(kb)["id"])
    assert "document" in team_kinds.effective(kb, crystal).allowed


def test_a_queued_record_of_a_kind_not_allowed_is_rejected_and_stays_with_its_author(two):
    """N1: льготы по времени записи нет (время id задаёт устройство и подделывается). Обновление уже разрешило виды,
    что были в кристалле; запись вида вне списка отклоняется с причиной и остаётся у автора: правится и выносится."""
    from amemo import crystals
    a, server = two["a"], two["server"]
    crystal = server.execute("SELECT amemo_main_crystal()").fetchone()[0]
    queued = ref(a.write(fact("Записано до обновления сервера")))
    server.execute("UPDATE crystal_kinds SET allowed = %s, upgraded_at = now() + interval '1 hour' "
                   "WHERE crystal = %s", (list(team_kinds.DEFAULT_ALLOWED), crystal))
    a.exchange()
    record_id = uuid.UUID(queued[4:])
    assert server.execute("SELECT 1 FROM atom WHERE id = %s", (record_id,)).fetchone() is None
    state, reason = a.conn.execute("SELECT state, reason FROM sync_outbox WHERE %s = ANY(records)",
                                   (record_id,)).fetchone()
    assert state == "rejected" and "kind_not_allowed" in str(reason)
    edited = {k: v for k, v in fact("Исправлено у автора").items() if k != "ref"}
    a.write(records=[(record_id, 1, edited)])                                           # правится у автора
    with sync.local_writes(a.conn):                                                     # и выносится в личный
        crystals.move(a.conn, a.personal, [queued], agent=a.agent)
    assert a.conn.execute("SELECT crystal::text FROM atom WHERE id = %s", (record_id,)).fetchone()[0] == a.personal


def test_a_forged_old_record_id_does_not_bypass_the_kinds(kb):
    """N1: новая запись push с id из 2023 года (UUIDv7 со старым временем) отклоняется за вид как любая другая."""
    team.init(kb)
    crystal = uuid.UUID(team.crystal(kb)["id"])
    team_kinds.store(kb, crystal, ["decision", "note"], [], agent=None)
    kb.execute("UPDATE crystal_kinds SET upgraded_at = now() WHERE crystal = %s", (crystal,))
    old = uuid.UUID("01890000-0000-7000-8000-000000000001")
    with records_.preset(records_.Preset(changeset=uuid.UUID("01890000-0000-7000-8000-000000000002"),
                                         records={"@s0": old})):
        found = team_kinds.refusals(kb, [("@s0", "fact", None)], crystal=crystal, agent="person:anna")
    assert [code for code, *_ in found] == ["kind_not_allowed"]


def _without_kinds(method, path, answer):
    """Прежний сервер: в /sync/state нет поля kinds."""
    if path.endswith("/sync/state"):
        body = answer.json()
        body.pop("kinds", None)
        return sync.Answer(answer.status, json.dumps(body).encode(), answer.content_type)
    return answer


def test_a_device_with_an_older_server_does_not_restrict_by_kind(two):
    a, server = two["a"], two["server"]
    a.transport.rewrite = _without_kinds
    a.conn.execute("DELETE FROM crystal_kinds WHERE crystal = %s", (a.crystal,))
    a.exchange()
    made = ref(a.write({"ref": "@f", "kind": "fact", "label": text("Факт с прежним сервером"),
                        "summary_plain": text("Факт."), "basis": "author"}))
    a.exchange()
    assert server.execute("SELECT 1 FROM atom WHERE id = %s", (uuid.UUID(made[4:]),)).fetchone()
    assert api.crystal_kinds(a.conn, a.crystal)["restricted"] is False


# --- M2: пакет team уступает пакету пользователя с тем же именем или с видом deviation ---

def _pack(folder, name: str, version: str, kinds: list[str]):
    (folder / "vocab").mkdir(parents=True)
    (folder / "pack.yaml").write_text(f"name: {name}\nversion: {version}\n", encoding="utf-8")
    concepts = "".join(f"- code: {k}\n  label:\n    ru: {k}\n    en: {k}\n" for k in kinds)
    (folder / "vocab" / "kind.yaml").write_text(f"scheme: kind\nconcepts:\n{concepts}", encoding="utf-8")
    return folder


def test_a_user_pack_with_the_kind_deviation_still_prepares(pg, monkeypatch, tmp_path):
    own = _pack(tmp_path / "ours", "ours", "1.0.0", ["deviation", "visit"])
    monkeypatch.setenv("AMEMO_PACKS", str(own))
    db.prepare(pg)
    assert pg.execute("SELECT origin FROM concept WHERE scheme = 'kind' AND code = 'deviation'").fetchone() == ("ours",)
    assert pg.execute("SELECT count(*) FROM pack WHERE name = 'team'").fetchone()[0] == 0


def test_an_installed_pack_named_team_is_used_instead_of_the_shipped_one(pg, monkeypatch, tmp_path):
    _pack(packs.installed_root() / "team", "team", "9.0.0", ["retro"])
    db.prepare(pg)
    assert pg.execute("SELECT version FROM pack WHERE name = 'team'").fetchall() == [("9.0.0",)]
    assert pg.execute("SELECT origin FROM concept WHERE scheme = 'kind' AND code = 'retro'").fetchone() == ("team",)


# --- M3: связь уходит в ту единицу push, где её начало ---

def test_a_long_batch_with_a_deviation_is_accepted_on_push(two):
    a, server = two["a"], two["server"]
    original = ref(a.write(decision("Кронштейн М10")))
    a.exchange()
    many = [{**node(f"Узел {i}"), "ref": f"@n{i}"} for i in range(sync.PUSH_RECORDS + 1)]
    made = a.write(*many, deviation(original), links=supersedes(original))
    a.exchange()
    deviation_id = uuid.UUID(made["records"][-1]["record_id"])
    assert server.execute("SELECT status FROM atom WHERE id = %s", (deviation_id,)).fetchone() == ("verified",)
    assert server.execute("SELECT status FROM atom WHERE id = %s", (uuid.UUID(original[4:]),)).fetchone() == \
        ("superseded",)
    assert a.conn.execute("SELECT count(*) FROM sync_outbox WHERE state = 'rejected'").fetchone()[0] == 0


# --- правила без теста из проверки PR #185 ---

def test_a_deviation_into_another_crystal_than_its_original_is_refused(kb, store, docs):
    # иначе отклонение записалось бы, но запись осталась бы в обороте: человек считал бы её заменённой
    original = ref(write(kb, store, docs, decision("В основном кристалле")))
    other = api.crystal_create(kb, "Проект", agent=PERSON)["id"]
    with pytest.raises(api.CheckRejected) as e:
        write(kb, store, docs, deviation(original), links=supersedes(original), crystal=other)
    assert "cross_crystal" in [i["code"] for i in e.value.issues]
    assert status(kb, original) == "verified"
    assert kb.execute("SELECT count(*) FROM atom WHERE kind = 'deviation'").fetchone()[0] == 0


def test_a_deviation_of_an_already_replaced_record_is_refused(kb, store, docs):
    original = ref(write(kb, store, docs, decision()))
    write(kb, store, docs, deviation(original), links=supersedes(original))
    assert status(kb, original) == "superseded"
    with pytest.raises(api.CheckRejected) as e:
        write(kb, store, docs, deviation(original, label=text("Ещё одна замена")), links=supersedes(original))
    issue = next(i for i in e.value.issues if i["code"] == "already_replaced")
    assert "already superseded" in issue["message"]


def test_a_model_cannot_accept_a_deviation_over_http(server_, world, kb):
    from test_team_service import auth
    client = server_()
    original = client.post(f"{V1}/submit", json=server_batch(decision()), headers=auth(world, "member")).json()
    target = original["records"][0]["ref"]
    made = client.post(f"{V1}/submit", json=server_batch(deviation(target, basis="assumed")) | {
        "links": supersedes(target)}, headers=auth(world, "member", **{"X-Amemo-Agent": "model:helper"})).json()
    assert made["records"][0]["status"] == "needs_review", made
    item = kb.execute("SELECT id FROM review_item WHERE record_id = %s AND reason = 'high_risk'",
                      (uuid.UUID(str(made["records"][0]["record_id"])),)).fetchone()[0]
    refused = client.post(f"{V1}/review/items/{item}/resolve", json={"outcome": "confirmed", "confidence": 0.99},
                          headers=auth(world, "admin", **{"X-Amemo-Agent": "model:boss"}))
    assert refused.status_code == 403, refused.json()
    assert status(kb, target) == "verified"


# --- N3: отклонение без сети к решению, которое тоже ещё не отправлено ---

def test_an_offline_deviation_of_an_offline_decision_is_accepted(two):
    a, server = two["a"], two["server"]
    a.transport.cut = True
    original = ref(a.write(decision("Анкер М10 — без сети")))
    made = a.write(deviation(original), links=supersedes(original))
    a.transport.cut = False
    a.exchange()
    assert a.conn.execute("SELECT count(*) FROM sync_outbox WHERE state = 'rejected'").fetchone()[0] == 0
    assert server.execute("SELECT status FROM atom WHERE id = %s",
                          (uuid.UUID(original[4:]),)).fetchone() == ("superseded",)
    assert server.execute("SELECT status FROM atom WHERE id = %s",
                          (uuid.UUID(str(made["records"][0]["record_id"])),)).fetchone() == ("verified",)


def test_a_unit_that_depends_on_a_rejected_one_is_not_sent_and_says_why(two):
    a, server = two["a"], two["server"]
    crystal = server.execute("SELECT amemo_main_crystal()").fetchone()[0]
    server.execute("UPDATE crystal_kinds SET allowed = %s WHERE crystal = %s", (list(team_kinds.DEFAULT_ALLOWED),
                                                                                crystal))
    a.transport.cut = True
    target = ref(a.write(fact("Факт, который сервер не примет")))
    made = a.write(deviation(target), links=supersedes(target))
    a.transport.cut = False
    a.transport.rewrite = _without_kinds              # список видов устройства не меняется — отказывает сервер
    a.exchange()
    deviation_id = uuid.UUID(str(made["records"][0]["record_id"]))
    state, reason = a.conn.execute("SELECT state, reason FROM sync_outbox WHERE %s = ANY(records)",
                                   (deviation_id,)).fetchone()
    assert state == "unsent" and reason["issues"][0]["code"] == "depends_on_rejected", reason
    assert server.execute("SELECT 1 FROM atom WHERE id = %s", (deviation_id,)).fetchone() is None
