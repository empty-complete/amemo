import uuid

import pytest

from amemo import api, crystals, db, records, team, visibility
from amemo.catalyst import destinations

OWNER = "person:ann"


def test_personal_upgrade_preserves_existing_names_notes_and_main(pg, migrations_before):
    with migrations_before("0046_catalyst_memory.sql"):
        db.prepare(pg)
        legacy = crystals.create(pg, "От агентов", agent=OWNER)["id"]
        db.set_base_name(pg, "Моя библиотека")
        old = records.commit(pg, [records.Item("atom", {"kind": "note", "label": {"ru": "Старая запись"}})],
                             agent=OWNER).revisions[0].record_id
    db.prepare(pg, owner=OWNER)
    roles = destinations.assignments(pg, OWNER)
    assert len(set(roles.values())) == 3 and set(roles) == set(destinations.NAMES)
    assert uuid.UUID(legacy) not in roles.values() and crystals.main_id(pg) not in roles.values()
    assert crystals.get(pg, roles["agent_inbox"])["name"] == "От агентов (2)"
    crystals.rename(pg, roles["agent_inbox"], "Ассистенты", agent=OWNER)
    db.prepare(pg, owner=OWNER)
    assert destinations.assignments(pg, OWNER) == roles
    assert crystals.get(pg, crystals.main_id(pg))["name"] == "Моя библиотека"
    assert pg.execute("SELECT crystal FROM atom WHERE id=%s", (old,)).fetchone()[0] == crystals.main_id(pg)
    with pytest.raises(crystals.CrystalError, match="system destination"):
        crystals.merge(pg, roles["agent_inbox"], legacy, agent=OWNER)


def test_router_uses_grant_and_never_redirects_an_explicit_or_bound_target(pg):
    db.prepare(pg, owner=OWNER)
    new = [{"target": "atom", "payload": {}}]
    roles = destinations.assignments(pg, OWNER)
    project = crystals.main_id(pg)
    with visibility.using([roles["agent_inbox"], project]):
        assert destinations.for_submit(pg, new, None, external=True, owner=OWNER) == roles["agent_inbox"]
        assert destinations.for_submit(pg, new, None, bound=project, external=True, owner=OWNER) == project
        assert destinations.for_submit(pg, new, str(project), bound=roles["inbox"], external=True, owner=OWNER) == project
        with pytest.raises(api.Forbidden):
            destinations.for_submit(pg, new, str(roles["inbox"]), bound=project, external=True, owner=OWNER)
        with pytest.raises(api.Forbidden):
            destinations.for_submit(pg, new, None, bound=roles["inbox"], external=True, owner=OWNER)
    with visibility.using([]), pytest.raises(api.Forbidden):
        destinations.for_submit(pg, new, None, external=True, owner=OWNER)
    assert destinations.for_submit(pg, new, None, external=False, owner=OWNER) == roles["inbox"]
    assert destinations.for_submit(pg, [{"record_id": str(project)}], None, external=False, owner=OWNER) is None


def test_team_prepare_and_submit_keep_team_placement(pg):
    db.prepare(pg)
    team.init(pg)
    db.prepare(pg, owner=OWNER)
    assert not destinations.assignments(pg, OWNER)
    assert destinations.for_submit(pg, [{"target": "atom"}], None, external=True, owner=OWNER) is None


def test_owner_sees_and_changes_the_three_destinations(serve, pg):
    client = serve()
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"})
    url = "/api/v1/catalyst/destinations"
    listed = client.get(url)
    assert listed.status_code == 200, listed.text
    rows = listed.json()["destinations"]
    assert [r["purpose"] for r in rows] == ["inbox", "agent_inbox", "catalyst"] and all(r["name"] for r in rows)
    by = {r["purpose"]: r["crystal"] for r in rows}
    shown = {c["id"]: c.get("purpose") for c in client.get("/api/v1/crystals").json()["crystals"]}
    assert all(shown[crystal] == purpose for purpose, crystal in by.items())
    project = crystals.create(pg, "Проект", agent=OWNER)["id"]
    changed = client.put(url, json={"purpose": "inbox", "crystal": project})
    assert changed.status_code == 200, changed.text
    assert {r["purpose"]: r["crystal"] for r in changed.json()["destinations"]}["inbox"] == project
    taken = client.put(url, json={"purpose": "agent_inbox", "crystal": project})
    assert taken.status_code == 409 and taken.json()["code"] == "destination_taken"
    assert client.put(url, json={"purpose": "elsewhere", "crystal": project}).status_code == 400
    assert client.put(url, json={"purpose": "inbox"}).status_code == 400


def test_catalyst_memory_moves_only_to_an_empty_crystal_and_takes_its_memory(serve, pg):
    client = serve()
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"})
    url, memory = "/api/v1/catalyst/destinations", "/api/v1/catalyst/memory"
    noted = client.post(memory, json={"text": "Answer briefly, in Russian."})
    assert noted.status_code == 200, noted.text
    item, = client.get(memory).json()["items"]
    old = {r["purpose"]: r["crystal"] for r in client.get(url).json()["destinations"]}["catalyst"]
    main = str(crystals.main_id(pg))
    refused = client.put(url, json={"purpose": "catalyst", "crystal": main})
    assert refused.status_code == 409 and refused.json()["code"] == "catalyst_memory_crystal"
    busy = crystals.create(pg, "С записями", agent=OWNER)["id"]
    note = records.commit(pg, [records.Item("atom", {"kind": "note", "label": {"en": "Ordinary"}})],
                          agent=OWNER).revisions[0].record_id
    crystals.move(pg, busy, [f"atm:{note}"], agent=OWNER)
    refused = client.put(url, json={"purpose": "catalyst", "crystal": busy})
    assert refused.status_code == 409 and refused.json()["code"] == "catalyst_memory_crystal"
    empty = crystals.create(pg, "Память", agent=OWNER)["id"]
    moved = client.put(url, json={"purpose": "catalyst", "crystal": empty})
    assert moved.status_code == 200, moved.text
    assert {r["purpose"]: r["crystal"] for r in moved.json()["destinations"]}["catalyst"] == empty
    assert not pg.execute("SELECT 1 FROM atom WHERE crystal=%s", (old,)).fetchone()
    after, = client.get(memory).json()["items"]
    assert after["ref"] == item["ref"]
    atom = item["ref"].removeprefix("atm:")
    assert str(pg.execute("SELECT crystal FROM atom WHERE id=%s", (atom,)).fetchone()[0]) == empty
    forgot = client.post(f"{memory}/{atom}", json={"action": "forget", "revision": after["revision"]})
    assert forgot.status_code == 200, forgot.text
    assert client.get(memory).json()["items"] == []
    bad = client.put(url, json={"purpose": ["inbox"], "crystal": empty})
    assert bad.status_code == 400
