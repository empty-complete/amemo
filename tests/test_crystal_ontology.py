import json
from pathlib import Path

import pytest

from amemo import api, crystals, db, forms, records
from amemo.check import Proposal, level1
from amemo.check.report import Report
from amemo.ontology import changes, registry
from amemo.ontology.lock import encode, make_lock
from check_support import atom

OWNER = "person:ann"


def local_request(required=True):
    doc = json.loads((Path(__file__).with_name("fixtures") / "ontology" / "research.json").read_bytes())
    doc["templates"][0]["fields"][0]["required"] = required
    doc["concepts"][0]["label"]["en"] = "Required tags" if required else "Optional tags"
    raw = encode(doc)
    pin = make_lock(doc, raw, {"kind": "local", "path": "ontology.json"})
    return {"lock": encode(pin).decode(), "artifact": raw.decode()}


def install(conn, crystal, request):
    p = changes.preview(conn, crystal, request, owner=OWNER)
    assert not p["conflicts"], p
    return changes.apply(conn, crystal, p["preview"], owner=OWNER)


def test_two_forks_validate_and_render_independently(pg):
    db.prepare(pg)
    left = crystals.main_id(pg)
    right = crystals.create(pg, "Lab", agent=OWNER)["id"]
    pins = [install(pg, c, local_request(required)) for c, required in ((left, True), (right, False))]
    with pg.transaction():
        for home, required in ((left, True), (right, False)):
            [view] = forms.views(pg, crystal=home, code="trial")
            assert next(f["required"] for f in view["form"] if f["path"] == "tags") is required
            report = Report()
            level1.check(pg, [Proposal("atom", atom("@one", kind="trial"))], [], report, crystal=home)
            assert report.has_violations() is required
    db.prepare(pg)
    assert [registry.state(pg, c)["digest"] for c in (left, right)] == [p["digest"] for p in pins]
    revision = records.commit(
        pg, [records.Item("atom", {"kind": "trial", "label": {"en": "test"}})], agent=OWNER, crystal=right
    ).revisions[0]
    assert pg.execute(
        "SELECT snapshot FROM revision_ontology WHERE revision=%s", (revision.revision_id,)
    ).fetchone() == (pins[1]["digest"],)


def test_bad_bytes_and_stale_preview_never_switch(pg):
    db.prepare(pg)
    home = crystals.main_id(pg)
    before = registry.state(pg, home)
    request = local_request()
    with pytest.raises(ValueError):
        changes.preview(pg, home, {**request, "artifact": request["artifact"] + " "}, owner=OWNER)
    p = changes.preview(pg, home, request, owner=OWNER)
    records.commit(pg, [records.Item("atom", {"kind": "note", "label": {"en": "created after preview"}})], agent=OWNER)
    with pytest.raises(api.Conflict):
        changes.apply(pg, home, p["preview"], owner=OWNER)
    assert registry.state(pg, home) == before


def test_rollback_checks_new_records_and_token_is_one_use(pg):
    db.prepare(pg)
    home = crystals.main_id(pg)
    before = registry.state(pg, home)
    p = changes.preview(pg, home, local_request(), owner=OWNER)
    with pytest.raises(api.Conflict):
        changes.apply(pg, home, p["preview"], owner="person:other")
    after = changes.apply(pg, home, p["preview"], owner=OWNER)
    with pytest.raises(api.Conflict):
        changes.apply(pg, home, p["preview"], owner=OWNER)
    records.commit(pg, [records.Item("atom", {"kind": "trial", "label": {"en": "new trial"}})], agent=OWNER)
    refused = changes.preview(pg, home, {"rollback": before["digest"]}, owner=OWNER)
    assert not refused["preview"] and "kind.trial" in refused["conflicts"]
    assert registry.state(pg, home) == after


def test_required_edge_allows_draft_and_blocks_completion(pg):
    db.prepare(pg)
    home = crystals.main_id(pg)
    doc = json.loads(local_request(False)["artifact"])
    doc["templates"][0]["links"]["required"][0]["severity"] = "violation"
    raw = encode(doc)
    pin = make_lock(doc, raw, {"kind": "local", "path": "ontology.json"})
    install(pg, home, {"lock": encode(pin).decode(), "artifact": raw.decode()})
    trial = records.commit(pg, [records.Item("atom", {"kind": "trial", "label": {"en": "Trial"}})], agent=OWNER)
    uid = trial.revisions[0].record_id
    with pytest.raises(records.RecordError, match="examines"):
        records.set_status(pg, "atom", uid, "verified", agent=OWNER)
    hypothesis = records.commit(pg, [records.Item("atom", {"kind": "hypothesis", "label": {"en": "H"}})], agent=OWNER)
    records.commit(pg, [], [{"rel": "examines", "src": f"atm:{uid}", "dst": f"atm:{hypothesis.revisions[0].record_id}"}],
                   agent=OWNER)
    records.set_status(pg, "atom", uid, "verified", agent=OWNER)
    assert pg.execute("SELECT status FROM atom WHERE id=%s", (uid,)).fetchone() == ("verified",)
