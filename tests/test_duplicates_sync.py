"""Объединение в командном кристалле доходит до каждого участника (план 2026-12-15-amemo-duplicates, задача 12):
на сервере — обычные синхронизируемые изменения (ревизия, статус, связи, пакет), формат обмена тот же."""
import uuid

import pytest

from amemo import api, duplicates, merges, records

pytest_plugins = ["test_team_service", "sync_support"]

PERSON = {"kind": "person", "label": {"ru": "Пальчиковский В.В."}}


def status(conn, record_id) -> str:
    return conn.execute("SELECT status FROM atom WHERE id = %s", (record_id,)).fetchone()[0]


def redirect(conn, record_id):
    return records.merged_into(conn, record_id)


def test_a_merge_on_the_team_server_reaches_every_member(two):
    a, b, server = two["a"], two["b"], two["server"]
    first = uuid.UUID(a.write({**PERSON, "summary_plain": {"ru": "Главный инженер."}})["records"][0]["record_id"])
    second = uuid.UUID(a.write({**PERSON, "summary_plain": {"ru": "Подписал акт."}})["records"][0]["record_id"])
    a.exchange()
    b.exchange()
    assert status(b.conn, second) == "verified"
    # объединение — из своего amemo участника: записи командной копии объединяет сервер
    done = api.merge_records(a.conn, survivor=f"atm:{first}", retired=f"atm:{second}", agent=a.agent, store=a.store)
    assert status(server, second) == "superseded" and redirect(server, second) == first
    assert status(a.conn, second) == "superseded"                    # копия догнала сразу
    b.exchange()
    assert status(b.conn, second) == "superseded" and redirect(b.conn, second) == first
    assert records.resolve(b.conn, f"atm:{second}", follow_merge=True) == ("atom", first)
    text = b.conn.execute("SELECT payload->'summary_plain'->>'ru' FROM atom_current WHERE atom_id = %s",
                          (first,)).fetchone()[0]
    assert text == "Главный инженер.\n\nПодписал акт."
    # отмена — тоже на сервере, и тоже доходит
    undone = a.transport.request("POST", f"/api/v1/merges/{done['id']}/undo", json_body={})
    assert undone.status == 200, undone.body
    b.exchange()
    assert status(b.conn, second) != "superseded" and redirect(b.conn, second) is None


def test_a_team_copy_is_not_merged_locally_nor_scanned(two):
    a = two["a"]
    first = uuid.UUID(a.write(dict(PERSON))["records"][0]["record_id"])
    second = uuid.UUID(a.write(dict(PERSON))["records"][0]["record_id"])
    a.exchange()
    with pytest.raises(merges.MergeError) as e:
        merges.merge(a.conn, first, second, agent=a.agent)
    assert e.value.code == "merge_in_team_copy"
    assert duplicates.scan(a.conn)["pairs"] == 0


def test_m2_a_member_sees_the_merge_on_the_copy_and_undoes_it_from_the_device(two):
    a, b, server = two["a"], two["b"], two["server"]
    first = uuid.UUID(a.write({**PERSON, "summary_plain": {"ru": "Главный инженер."}})["records"][0]["record_id"])
    second = uuid.UUID(a.write({**PERSON, "summary_plain": {"ru": "Подписал акт."}})["records"][0]["record_id"])
    a.exchange()
    api.merge_records(a.conn, survivor=f"atm:{first}", retired=f"atm:{second}", agent=a.agent, store=a.store)
    b.exchange()
    # на копии строк record_merge нет, но полоса видна по связи, и агенту запись ведёт на остающуюся
    view = api.record(b.conn, f"atm:{second}")
    assert view["merge"]["into"]["ref"] == f"atm:{first}" and view["merge"]["into"]["id"] is None
    assert api.record_for_agent(b.conn, f"atm:{second}")["ref"] == f"atm:{first}"
    # отмена с устройства участника, который объединял, — на сервере
    api.merge_undo_record(a.conn, f"atm:{second}", agent=a.agent, store=a.store)
    assert status(server, second) != "superseded" and status(a.conn, second) != "superseded"
    b.exchange()
    assert status(b.conn, second) != "superseded"
