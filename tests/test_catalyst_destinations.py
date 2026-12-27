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
        with pytest.raises(api.Missing):                # closed to it: the same words as for a crystal that is not here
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


def test_catalyst_memory_stays_in_its_crystal(serve, pg):
    """Moving the memory would change what every earlier chat and unfinished job may read: refused, nothing moves."""
    client = serve()
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"})
    url = "/api/v1/catalyst/destinations"
    before = client.get(url).json()
    empty = crystals.create(pg, "Память", agent=OWNER)["id"]
    refused = client.put(url, json={"purpose": "catalyst", "crystal": empty})
    assert refused.status_code == 409 and refused.json()["code"] == "catalyst_memory_fixed"
    assert refused.json()["detail"] == "catalyst memory fixed"
    assert client.get(url).json() == before
    bad = client.put(url, json={"purpose": ["inbox"], "crystal": empty})
    assert bad.status_code == 400
    taken = client.put(url, json={"purpose": "inbox", "crystal": {r["purpose"]: r["crystal"]
                                  for r in before["destinations"]}["agent_inbox"]})
    assert taken.status_code == 409 and taken.json()["detail"] == "destination taken"
