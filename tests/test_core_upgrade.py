"""A crystal of this release under a later core: a new core version and a changed built-in template.

The active schema, its history, going back, the exchange with a server and an uploaded older built-in schema keep
working; a schema of a later core stops with the existing message.

A core that changed words alone (a patch version, packs.SAME_CODES) is named by the release whose codes it repeats: an
amemo of that release takes its schemas and bundles."""

import dataclasses
from types import SimpleNamespace

import pytest
from psycopg.types.json import Jsonb

from amemo import crystals, db, ids, packs, sync, vocab
from amemo.ontology import artifact, exchange, registry
from amemo.ontology.lock import ARTIFACT_LIMIT, decode, encode, make_lock
from test_builtin_schemas import apply_builtin, person, record, submit


def later_release(monkeypatch, version="9.0.0"):
    """What the next release changes: the core version and the words of one built-in template."""
    bumped = dataclasses.replace(artifact.core(), version=version)
    monkeypatch.setattr(artifact, "core", lambda: bumped)
    words = dict(artifact.BUILTIN_WORDS)
    words["experiment"] = {**words["experiment"], "definition": {"ru": "Опыт и его итог.", "en": "A test."}}
    monkeypatch.setattr(artifact, "BUILTIN_WORDS", words)


def lock_of(pg, home):
    return pg.execute("SELECT lock FROM crystal_ontology WHERE crystal=%s", (home,)).fetchone()[0]


def test_crystal_of_this_release_opens_under_a_later_core(serve, pg, monkeypatch):
    client = person(serve())
    home = str(crystals.main_id(pg))
    root = f"/api/v1/crystals/{home}/ontology"
    apply_builtin(client, home, "research")
    first = registry.state(pg, home)
    old_lock, old_raw = lock_of(pg, home), registry.cached(pg, first["digest"])
    hypothesis = submit(client, [record("hypothesis", "Клей держит на морозе")], crystal=home)["records"][0]["ref"]

    later_release(monkeypatch)
    assert artifact.builtin("research")[1] != old_raw
    # the active schema opens: its kinds keep their names and records of them are written and linked
    names = {r["code"]: r["label"] for r in client.get("/api/v1/vocab/kind", params={"crystal": home}).json()}
    assert names["experiment"]["ru"] == "Опыт"
    submit(client, [record("experiment", "Опыт при −20 °C")], [{"src": "@n0", "dst": hypothesis, "rel": "tests_hypothesis"}], crystal=home)
    # the stored snapshot is trusted by its digest, and its built-in bytes of the earlier release still verify
    artifact.verify(encode(old_lock), old_raw)
    assert not artifact.ours(old_lock, old_raw)
    # the new built-in template is applied, then the crystal goes back to the earlier one
    apply_builtin(client, home, "research")
    back = client.post(root + "/preview", json={"rollback": first["digest"]})
    assert back.status_code == 200, back.text
    applied = client.post(root + "/apply", json={"preview": back.json()["preview"]})
    assert applied.status_code == 200, applied.text
    now = lock_of(pg, home)["ontology"]
    # an earlier built-in schema comes back as a foreign one, never as ours
    assert now["sha256"] == first["digest"] and now["source"]["kind"] == "local"
    # the exchange package with its history is accepted the way a server takes it
    exchange.verify_package(pg, exchange.package(pg, home))
    state = client.get(root)
    assert state.status_code == 200, state.text


def test_uploaded_older_builtin_is_a_foreign_schema(serve, pg, monkeypatch):
    client = person(serve())
    home = str(crystals.main_id(pg))
    lock, raw = artifact.builtin("project")
    later_release(monkeypatch)
    preview = client.post(
        f"/api/v1/crystals/{home}/ontology/preview", json={"lock": encode(lock).decode(), "artifact": raw.decode()}
    )
    assert preview.status_code == 200, preview.text
    applied = client.post(f"/api/v1/crystals/{home}/ontology/apply", json={"preview": preview.json()["preview"]})
    assert applied.status_code == 200, applied.text
    assert lock_of(pg, home)["ontology"]["source"] == {"kind": "local", "path": "ontology.json"}


def test_schema_of_a_later_core_stops_with_its_message(monkeypatch):
    lock, raw = artifact.builtin("research")
    bumped = dataclasses.replace(artifact.core(), version="1.0.0")
    monkeypatch.setattr(artifact, "core", lambda: bumped)
    with pytest.raises(ValueError, match="incompatible ontology"):
        artifact.verify(encode(lock), raw)


def test_a_core_of_new_words_is_named_by_the_release_it_repeats(monkeypatch):
    core = artifact.core()
    major, minor, patch = core.version.split(".")
    if patch != "0":                                # a patch without its row is a forgotten older side
        assert ("core", core.version) in packs.SAME_CODES
    version, digest = packs.SAME_CODES.get(("core", core.version), (core.version, core.digest))
    assert version.split(".")[:2] == [major, minor]
    assert packs.as_released({"name": "core", "version": core.version, "digest": core.digest, "requires": {}}) == {
        "name": "core", "version": version, "digest": digest, "requires": {}}
    team = {"name": "team", "version": "1.0.0", "digest": "0" * 64}
    assert packs.as_released(team) == team
    for name in ("core", "research", "project"):
        lock, raw = artifact.builtin(name)
        assert lock["ontology"]["core"] == lock["ontology"]["version"] == version
        artifact.verify(encode(lock), raw)
        with monkeypatch.context() as m:
            m.setattr(artifact, "core", lambda: dataclasses.replace(core, version=version, digest=digest))
            assert artifact.builtin(name) == (lock, raw)


def test_a_relation_of_the_core_may_differ_in_words_between_crystals():
    [now] = [c.model_dump(mode="json", exclude_none=True) for c in artifact.core().concepts
             if (c.scheme, c.code) == ("rel", "part_of")]
    before = {**now, "definition": {"ru": "A — часть B."}}
    assert registry.same_relation("part_of", now, before)
    assert not registry.same_relation("part_of", now, {**before, "pairs": ["entity>entity"]})
    assert not registry.same_relation("part_of", now, None)
    own = {"scheme": "rel", "code": "holds", "label": {"ru": "держит"}, "pairs": ["atom>atom"]}
    assert registry.same_relation("holds", own, dict(own))
    assert not registry.same_relation("holds", own, {**own, "label": {"ru": "крепит"}})


def test_a_pinned_crystal_shows_the_words_of_the_core_loaded_now(pg):
    """The snapshot of a crystal never changes; its codes are read with the words the present core gives them."""
    db.prepare(pg)
    before = {code: data for code, data, _ in vocab.rows(pg, "rel")}
    pg.execute("UPDATE concept SET data = data || %s WHERE scheme = 'rel' AND code = 'part_of'",
               (Jsonb({"definition": {"ru": "Новые слова."}, "pairs": ["none>none"]}),))
    after = {code: data for code, data, _ in vocab.rows(pg, "rel")}
    assert after.pop("part_of") == {**before.pop("part_of"), "definition": {"ru": "Новые слова."}}
    assert after == before


def test_a_server_of_a_later_core_says_update_amemo_and_the_update_brings_the_exchange_back(pg, monkeypatch):
    """The crystal is not said to have changed its schema: there is nothing to take before the update."""
    db.prepare(pg)
    home = crystals.main_id(pg)
    pkg = exchange.package(pg, home)
    doc = {**decode(pkg["artifacts"][pkg["digest"]].encode(), ARTIFACT_LIMIT), "core": "9.0.0"}
    raw = encode(doc)
    lock = make_lock(doc, raw, {"kind": "local", "path": "ontology.json"})
    digest = lock["ontology"]["sha256"]
    later = {**pkg, "digest": digest, "lock": lock, "artifacts": {digest: raw.decode()}}
    remote = SimpleNamespace(id=ids.uuid7(), crystal=home)
    with pytest.raises(sync.SyncError) as refused:
        exchange.receive(pg, remote, later)
    assert (refused.value.state, refused.value.code) == ("format_newer", "format_newer")
    with pytest.raises(sync.SyncError) as refused:
        exchange.receive(pg, remote, {**pkg, "generation": "x"})             # damaged, and not of a later core
    assert refused.value.code == "ontology_changed"
    lab = ids.uuid7()
    pg.execute("INSERT INTO crystal (id, name) VALUES (%s, 'lab')", (lab,))
    pg.execute("INSERT INTO remote (id, name, url, token, crystal, role, state, sync_state) VALUES "
               "(%s, 'lab', 'https://lab.example', 't', %s, 'member', 'connected', 'format_newer')", (remote.id, lab))
    sync.after_update(pg)
    pg.execute("UPDATE remote SET sync_state = 'format_newer'")
    assert sync.after_update(pg) == 0                                    # the same amemo: it stays stopped
    later_release(monkeypatch)
    assert sync.after_update(pg) == 1 and sync.after_update(pg) == 0
    exchange.receive(pg, remote, later)
    assert registry.state(pg, home)["digest"] == digest
