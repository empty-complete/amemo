"""Карточка в обмене с облачным кристаллом (литература 10.5, 5.7; lit-14a; П4.5, П4.13, П5.29, П10.8 и П10.34 —
службой). Тесты идут только в CI."""
from psycopg.types.json import Jsonb

import cards_support
from amemo import sync, sync_docs
from amemo.ids import uuid7
from sync_support import outgoing
from test_service_write import V1
from test_sync_server import body as push_body, record
from test_team_service import auth

pytest_plugins = ["test_team_service", "sync_support"]

ABSTRACT = "Аннотация, которая остаётся дома"


def card_payload(label="Нагрузки", **bib) -> dict:
    return {"kind": "document", "label": {"ru": label}, "bib": {**cards_support.SAMPLES["report"], **bib}}


def card_record(**bib) -> dict:
    return {**record("Отчёт"), "payload": card_payload(**bib)}


def push(client, world, kb, *records_, role="member", features=("cards",), headers=None):
    payload = push_body(kb, {"id": str(uuid7()), "reason": None, "records": list(records_), "links": []})
    if features is not None:
        payload["features"] = list(features)
    return client.post(f"{V1}/sync/push", json=payload, headers={**auth(world, role), **(headers or {})})


def status(kb, record_id) -> str:
    return kb.execute("SELECT status FROM atom WHERE id = %s", (record_id,)).fetchone()[0]


# --- П4.13 ---

def test_p4_13_the_state_of_a_new_server_names_cards_beside_the_other_features_without_repeats(server_, world, kb):
    client = server_()
    features = client.get(f"{V1}/sync/state", params={"features": "cards"}, headers=auth(world, "reader")).json()[
        "features"]
    assert "cards" in features and len(features) == len(set(features))


# --- П5.29 ---

def test_p5_29_a_checked_card_arrives_verified_a_draft_as_a_draft_and_checked_is_refused_elsewhere(server_, world, kb):
    client = server_()
    checked, draft = {**card_record(), "checked": True}, card_record(title="Черновик")
    answer = push(client, world, kb, checked, draft)
    assert answer.status_code == 200 and answer.json()["units"][0]["state"] == "accepted", answer.text
    assert status(kb, checked["id"]) == "verified" and status(kb, draft["id"]) == "auto_verified"
    plain = {**record("Не карточка"), "checked": True}
    refused = push(client, world, kb, plain)
    assert refused.status_code == 400 and refused.json()["code"] == "bad_request"
    by_ai = push(client, world, kb, {**card_record(title="От ИИ"), "checked": True},
                 headers={"X-Amemo-Agent": "model:bot"})
    assert by_ai.status_code == 400 and by_ai.json()["code"] == "bad_request"


# --- знак «стоп» (10.5): службой ---

def test_the_first_card_stops_a_client_that_did_not_name_cards_and_the_others_go_on(server_, world, kb):
    client = server_()
    old = {"headers": auth(world, "member")}
    assert client.get(f"{V1}/sync/state", **old).json()["format"] == "amem.sync/1"   # без карточек — как сегодня
    assert push(client, world, kb, record("Без карточки"), features=None).json()["units"][0]["state"] == "accepted"
    assert push(client, world, kb, card_record()).json()["units"][0]["state"] == "accepted"
    assert client.get(f"{V1}/sync/state", **old).json() == {"format": "amem.sync/2", "needs": ["cards"]}
    assert client.get(f"{V1}/sync/changes", **old).json()["format"] == "amem.sync/2"
    late = push(client, world, kb, record("Старый клиент"), features=None)
    assert late.status_code == 409 and late.json()["code"] == "client_too_old"
    named = client.get(f"{V1}/sync/state", params={"features": "cards"}, **old).json()
    assert named["format"] == "amem.sync/1"
    assert client.get(f"{V1}/sync/changes", params={"features": "cards"}, **old).json()["format"] == "amem.sync/1"


# --- П4.5 и вид для отправки на проводе ---

def test_p4_5_no_local_table_of_the_card_and_no_home_field_leaves_with_the_exchange(two):
    a = two["a"]
    made = a.write(card_payload(abstract=ABSTRACT, note="заметка дома"))
    card_id = made["records"][0]["record_id"]
    a.conn.execute("INSERT INTO card_raw (id, atom_id, format, body) VALUES (%s, %s, 'ris', 'TY  - RPRT RAW-ENTRY')",
                   (uuid7(), card_id))
    a.conn.execute("INSERT INTO card_proposal (id, atom_id, origin, fields) VALUES (%s, %s, 'agent', %s)",
                   (uuid7(), card_id, Jsonb({"title": {"value": "OFFERED-TITLE", "origin": "agent"}})))
    a.exchange()
    sent = outgoing(a)
    for secret in (ABSTRACT, "заметка дома", "RAW-ENTRY", "OFFERED-TITLE", "card_raw", "card_proposal"):
        assert secret not in sent
    there = two["server"].execute("SELECT payload FROM atom_current WHERE atom_id = %s", (card_id,)).fetchone()[0]
    assert there["bib"]["title"] == cards_support.SAMPLES["report"]["title"] and "abstract" not in there["bib"]


# --- П10.8 службой: новый клиент, старый сервер ---

def test_p10_8_a_new_client_sends_no_card_to_a_server_without_cards(two, monkeypatch):
    a = two["a"]
    monkeypatch.setattr(sync_docs, "FEATURES", tuple(f for f in sync_docs.FEATURES if f != "cards"))
    made = a.write(card_payload())
    a.exchange()
    card_id = made["records"][0]["record_id"]
    assert two["server"].execute("SELECT 1 FROM atom WHERE id = %s", (card_id,)).fetchone() is None
    reason = a.conn.execute("SELECT reason FROM sync_outbox WHERE %s = ANY(records)", (card_id,)).fetchone()[0]
    assert reason["issues"][0]["code"] == "server_too_old"


# --- П10.34 службой: после обновления обмен идёт сам ---

def test_p10_34_a_member_stopped_by_the_stop_sign_gets_the_card_after_the_update_without_a_click(two):
    a, b = two["a"], two["b"]
    made = b.write(card_payload())
    b.exchange()
    a.conn.execute("UPDATE remote SET sync_state = 'format_newer' WHERE name = 'team'")
    a.conn.execute("DELETE FROM meta WHERE key = %s", (sync.FEATURES_KEY,))        # как у базы 0.1.0a18
    assert sync.after_update(a.conn) == 1 and sync.after_update(a.conn) == 0
    assert sync.get(a.conn, "team").state is None
    a.exchange()
    card_id = made["records"][0]["record_id"]
    assert a.conn.execute("SELECT payload->'bib'->>'title' FROM atom_current WHERE atom_id = %s",
                          (card_id,)).fetchone()[0] == cards_support.SAMPLES["report"]["title"]
